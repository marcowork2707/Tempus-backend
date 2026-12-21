const Center = require('../models/Center');
const CenterKpiObjectives = require('../models/CenterKpiObjectives');
const UserCenterRole = require('../models/UserCenterRole');
const Role = require('../models/Role');
const Shift = require('../models/Shift');
const WorkerShift = require('../models/WorkerShift');
const ShiftPattern = require('../models/ShiftPattern');
const ShiftOverride = require('../models/ShiftOverride');
const VacationRequest = require('../models/VacationRequest');
const VacationConflictRule = require('../models/VacationConflictRule');
const ExtraIncentive = require('../models/ExtraIncentive');
const RecurringIncentiveRule = require('../models/RecurringIncentiveRule');
const PayrollEntry = require('../models/PayrollEntry');
const OvertimeSettlement = require('../models/OvertimeSettlement');
const CenterExpense = require('../models/CenterExpense');
const RecurringExpenseConcept = require('../models/RecurringExpenseConcept');
const CenterTariffGroup = require('../models/CenterTariffGroup');
const WeeklyPlanning = require('../models/WeeklyPlanning');
const CenterDashboardReview = require('../models/CenterDashboardReview');
const AimHarderClientMonthlySnapshot = require('../models/AimHarderClientMonthlySnapshot');
const AttendanceAbsenceSnapshot = require('../models/AttendanceAbsenceSnapshot');
const CenterWaitlistEntry = require('../models/CenterWaitlistEntry');
const WaitlistTariffType = require('../models/WaitlistTariffType');
const TimeEntry = require('../models/TimeEntry');
const Checklist = require('../models/Checklist');
const mongoose = require('mongoose');
const ErrorHandler = require('../utils/errorHandler');
const catchAsyncErrors = require('../utils/catchAsyncErrors');
const { buildPlanningMessage } = require('../services/weeklyPlanningService');
const { getStoredOccupancy } = require('../services/aimharderService');

const normalizeWaitlistTariffName = (value = '') => String(value)
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .trim()
  .toLowerCase();

const hasResolvedUser = (record) => Boolean(record?.user && record.user._id);

// Para cada usuario: sus asignaciones activas, cuál es la principal y los centros a sumar.
// Regla: un solo centro → ese es el principal; varios → el marcado isPrimaryCenter
// (si ninguno está marcado, ninguno computa y se avisa en el resumen).
const _buildUserCenterScopes = async (userIds) => {
  const scopes = new Map();
  if (!userIds || userIds.length === 0) return scopes;
  // Las asignaciones de un trabajador dado de baja (inactivas con fecha de fin) siguen
  // contando para su historial: centro principal, consolidación de horas y nóminas.
  const roles = await UserCenterRole.find({
    user: { $in: userIds },
    $or: [{ active: true }, { endDate: { $ne: null } }],
  })
    .populate('center', 'name');
  const seen = new Map();
  for (const r of roles) {
    if (!r.center?._id) continue;
    const key = String(r.user);
    if (!seen.has(key)) seen.set(key, new Map());
    const byCenter = seen.get(key);
    const cid = String(r.center._id);
    const prev = byCenter.get(cid);
    byCenter.set(cid, { id: cid, name: r.center.name, isPrimary: Boolean(r.isPrimaryCenter) || Boolean(prev?.isPrimary) });
  }
  for (const [key, byCenter] of seen) {
    const list = Array.from(byCenter.values());
    const primary = list.length === 1 ? list[0] : list.find((c) => c.isPrimary) || null;
    scopes.set(key, {
      centerIds: list.map((c) => c.id),
      primaryCenterId: primary ? primary.id : null,
      primaryCenterName: primary ? primary.name : null,
      allCenters: list.map((c) => ({ id: c.id, name: c.name })),
    });
  }
  return scopes;
};
const OVERTIME_AGGREGATION_MODES = ['net', 'positive_only'];
const DASHBOARD_REVIEW_ALLOWED_STATUSES = ['pending', 'ok', 'fail'];
const DASHBOARD_REVIEW_MONTH_RESTRICTIONS = {
  'back-office::mr-septiembre': [9],
  'back-office::mr-enero': [1],
  'eventos::recurrencia-objetivo': [12],
  'promociones::recurrencia-objetivo': [12],
  'instalaciones::inversion-anual': [12],
};

const DASHBOARD_REVIEW_TEMPLATE = [
  {
    key: 'revision-clases',
    title: 'REVISION DE CLASES',
    items: [
      { key: 'nota_revision_clases', label: 'Resultado mensual de revision de clases' },
    ],
  },
  {
    key: 'personal',
    title: 'PERSONAL',
    items: [
      { key: 'formacion', label: 'Formación' },
      { key: 'implicacion-responsabilidad', label: 'Implicación y Responsabilidad' },
      { key: 'desarrollo-cultura-crecimiento', label: 'Desarrollo y cultura de crecimiento' },
      { key: 'bonificacion-trimestre', label: 'Bonificación trimestre' },
    ],
  },
  {
    key: 'online',
    title: 'ONLINE',
    items: [
      { key: 'resenas-google', label: 'Reseñas' },
      { key: 'stories-por-dia', label: 'Frecuencia mínima stories/día' },
      { key: 'publicaciones-por-mes', label: 'Frecuencia mínima publicaciones/mes' },
    ],
  },
  {
    key: 'back-office',
    title: 'BACK OFFICE',
    items: [
      { key: 'tareas-diarias', label: 'Tareas Diarias' },
      { key: 'pagos-ult-dia', label: 'Pagos Ult. Dia' },
      { key: 'mr-septiembre', label: 'Mr Septiembre' },
      { key: 'mr-enero', label: 'Mr Enero' },
      { key: '14-days-historico', label: '14 Days Histórico' },
    ],
  },
  {
    key: 'eventos',
    title: 'EVENTOS',
    items: [
      { key: 'recurrencia-objetivo', label: 'Recurrencia objetivo' },
      { key: 'comunicacion-difusion', label: 'Comunicación y difusión' },
      { key: 'fotos', label: 'Fotos' },
    ],
  },
  {
    key: 'promociones',
    title: 'PROMOCIONES',
    items: [
      { key: 'recurrencia-objetivo', label: 'Recurrencia objetivo' },
    ],
  },
  {
    key: 'instalaciones',
    title: 'INSTALACIONES',
    items: [
      { key: 'limpieza-orden', label: 'Limpieza y orden' },
      { key: 'inversion-anual', label: 'Inversión anual' },
      { key: 'coherencia-estetica', label: 'Coherencia estética' },
    ],
  },
  {
    key: 'kpis',
    title: 'KPIS',
    items: [
      { key: 'tarifas-activas', label: 'Tarifas Activas' },
      { key: 'altas', label: 'Altas' },
      { key: 'altas-bajas-plus', label: 'Altas-Bajas (+)' },
      { key: 'faltas-asistencia-menor-40', label: 'Faltas de asistencia' },
    ],
  },
];

const buildDefaultDashboardReviewSections = () =>
  DASHBOARD_REVIEW_TEMPLATE.map((section) => ({
    key: section.key,
    title: section.title,
    items: section.items.map((item) => ({
      key: item.key,
      label: item.label,
      status: 'pending',
      comment: '',
      subItems: [],
    })),
  }));

const normalizeDashboardReviewValue = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const normalizeScheduledChecklistTasks = (tasks = []) => tasks
  .map((task) => ({
    key: String(task?.key || '').trim(),
    label: String(task?.label || '').trim(),
    daysOfWeek: Array.isArray(task?.daysOfWeek)
      ? task.daysOfWeek
        .map((day) => Number(day))
        .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
      : [],
  }))
  .filter((task) => task.key && task.label)
  .map((task) => ({
    ...task,
    daysOfWeek: Array.from(new Set(task.daysOfWeek)).sort((a, b) => a - b),
  }));

const normalizeDashboardReviewSubItems = (incomingSubItems) => {
  if (!Array.isArray(incomingSubItems)) return [];

  const seenKeys = new Set();
  const normalized = [];

  for (const subItem of incomingSubItems) {
    if (!subItem || typeof subItem !== 'object') continue;

    const key = String(subItem.key || '').trim();
    const label = String(subItem.label || '').trim();
    if (!key || !label || seenKeys.has(key)) continue;

    const candidateStatus = String(subItem.status || 'pending').trim().toLowerCase();
    const status = DASHBOARD_REVIEW_ALLOWED_STATUSES.includes(candidateStatus)
      ? candidateStatus
      : 'pending';
    const comment = typeof subItem.comment === 'string' ? subItem.comment.trim().slice(0, 1200) : '';
    const value = normalizeDashboardReviewValue(subItem.value);

    const nestedSubItems = normalizeDashboardReviewSubItems(subItem.subItems);

    normalized.push({
      key,
      label,
      status: nestedSubItems.length > 0 ? 'pending' : status,
      comment: nestedSubItems.length > 0 ? '' : comment,
      value: nestedSubItems.length > 0 ? null : value,
      subItems: nestedSubItems,
    });
    seenKeys.add(key);
  }

  return normalized;
};

const resetDashboardReviewSubItemsProgress = (subItems = []) => {
  return (Array.isArray(subItems) ? subItems : []).map((subItem) => ({
    ...subItem,
    status: 'pending',
    value: null,
    subItems: resetDashboardReviewSubItemsProgress(subItem.subItems),
  }));
};

const resetDashboardReviewProgress = (sections = []) => {
  return (Array.isArray(sections) ? sections : []).map((section) => ({
    ...section,
    items: (Array.isArray(section.items) ? section.items : []).map((item) => ({
      ...item,
      status: 'pending',
      value: null,
      subItems: resetDashboardReviewSubItemsProgress(item.subItems),
    })),
  }));
};

const getNextMonth = (month) => {
  const [year, monthIndex] = String(month).split('-').map(Number);
  if (!year || !monthIndex) return null;
  if (monthIndex === 12) return `${year + 1}-01`;
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
};

const readObjectiveMonthlyValue = (objectivesMap, key, monthIndex) => {
  const monthly = objectivesMap[key];
  if (!Array.isArray(monthly)) return null;
  const value = monthly[monthIndex];
  if (value === null || value === undefined || Number.isNaN(Number(value))) return null;
  return Number(value);
};

const evaluateKpiAgainstObjective = ({
  actual,
  objective,
  comparator,
  fallbackObjective = null,
}) => {
  const safeActual = Number.isFinite(Number(actual)) ? Number(actual) : 0;
  const target = objective ?? fallbackObjective;

  if (target === null || target === undefined || Number.isNaN(Number(target))) {
    return {
      status: 'pending',
      comment: `Actual: ${safeActual}`,
      objective: null,
      actual: safeActual,
    };
  }

  const safeTarget = Number(target);
  const passed = comparator === 'lte' ? safeActual <= safeTarget : safeActual >= safeTarget;
  const objectiveLabel = comparator === 'lte' ? 'Objetivo máximo' : 'Objetivo';

  return {
    status: passed ? 'ok' : 'fail',
    comment: `Actual: ${safeActual} · ${objectiveLabel}: ${safeTarget}`,
    objective: safeTarget,
    actual: safeActual,
  };
};

const getCenterKpiObjectivesMap = async (centerId, year) => {
  const objectiveDoc = await CenterKpiObjectives.findOne({ center: centerId, year })
    .select('objectives')
    .lean();

  const objectivesMap = {};
  for (const objective of objectiveDoc?.objectives || []) {
    if (!objective?.key) continue;
    objectivesMap[objective.key] = objective.monthly;
  }

  return objectivesMap;
};

const getDashboardOnlineObjectives = (objectivesMap, monthIndex) => ({
  resenasGoogle: readObjectiveMonthlyValue(objectivesMap, 'online_resenas', monthIndex),
  storiesPorDia: readObjectiveMonthlyValue(objectivesMap, 'online_stories_min_dia', monthIndex),
  publicacionesPorMes: readObjectiveMonthlyValue(objectivesMap, 'online_publicaciones_min_mes', monthIndex),
});

const getDashboardReviewApplicableMonths = (sectionKey, itemKey) => {
  const restrictedMonths = DASHBOARD_REVIEW_MONTH_RESTRICTIONS[`${sectionKey}::${itemKey}`];
  return Array.isArray(restrictedMonths) ? restrictedMonths : null;
};

const isDashboardReviewMarkableForMonth = (sectionKey, itemKey, monthNumber) => {
  const restrictedMonths = getDashboardReviewApplicableMonths(sectionKey, itemKey);
  if (!restrictedMonths) return true;
  return restrictedMonths.includes(monthNumber);
};

const computeDashboardReviewSummary = (sections = [], monthNumber, options = {}) => {
  const classReviewObjective = normalizeDashboardReviewValue(options.classReviewObjective);
  const leafNodes = [];

  const collectLeafNodes = (nodes = [], sectionKey, itemKey) => {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      const nested = Array.isArray(node.subItems) ? node.subItems : [];
      if (nested.length > 0) {
        collectLeafNodes(nested, sectionKey, itemKey);
      } else {
        leafNodes.push({
          sectionKey,
          itemKey,
          status: node.status,
          value: normalizeDashboardReviewValue(node.value),
        });
      }
    }
  };

  for (const section of Array.isArray(sections) ? sections : []) {
    for (const item of Array.isArray(section.items) ? section.items : []) {
      const subItems = Array.isArray(item.subItems) ? item.subItems : [];
      if (subItems.length > 0) {
        collectLeafNodes(subItems, section.key, item.key);
      } else {
        leafNodes.push({
          sectionKey: section.key,
          itemKey: item.key,
          status: item.status,
          value: normalizeDashboardReviewValue(item.value),
        });
      }
    }
  }

  let markableItems = 0;
  let tickCount = 0;
  let failCount = 0;
  let pendingCount = 0;
  let scoredItems = 0;
  let earnedPoints = 0;

  for (const leaf of leafNodes) {
    if (!isDashboardReviewMarkableForMonth(leaf.sectionKey, leaf.itemKey, monthNumber)) continue;
    markableItems += 1;

    if (leaf.status === 'ok') tickCount += 1;
    else if (leaf.status === 'fail') failCount += 1;
    else {
      pendingCount += 1;
      continue;
    }

    let points = leaf.status === 'ok' ? 1 : 0;
    if (
      leaf.sectionKey === 'revision-clases'
      && leaf.itemKey === 'nota_revision_clases'
      && classReviewObjective !== null
      && classReviewObjective > 0
      && leaf.value !== null
    ) {
      points = Math.max(0, Math.min(1, leaf.value / classReviewObjective));
    }

    scoredItems += 1;
    earnedPoints += points;
  }

  const score = scoredItems > 0
    ? Number(((earnedPoints / scoredItems) * 10).toFixed(2))
    : null;

  return {
    markableItems,
    tickCount,
    failCount,
    pendingCount,
    score,
  };
};

const evaluateDashboardOnlineItems = (sections = [], onlineObjectives) => {
  const objectiveByItemKey = {
    'resenas-google': onlineObjectives?.resenasGoogle ?? null,
    'stories-por-dia': onlineObjectives?.storiesPorDia ?? null,
    'publicaciones-por-mes': onlineObjectives?.publicacionesPorMes ?? null,
  };

  return sections.map((section) => {
    if (section.key !== 'online') return section;

    return {
      ...section,
      items: (section.items || []).map((item) => {
        const objective = objectiveByItemKey[item.key];
        if (objective === undefined) return item;
        if (Array.isArray(item.subItems) && item.subItems.length > 0) return item;

        const value = normalizeDashboardReviewValue(item.value);
        if (value === null || objective === null) {
          return {
            ...item,
            value,
            status: 'pending',
          };
        }

        return {
          ...item,
          value,
          status: value >= objective ? 'ok' : 'fail',
        };
      }),
    };
  });
};

const computeDashboardKpiAutoEvaluation = async ({ centerId, month }) => {
  const monthIndex = Number(month.split('-')[1]) - 1;
  const year = Number(month.split('-')[0]);
  const nextMonth = getNextMonth(month);
  const startDate = `${month}-01`;

  const [snapshot, absenceSnapshots, objectivesMap] = await Promise.all([
    AimHarderClientMonthlySnapshot.findOne({ center: centerId, month })
      .select('activeClientsCount activeClients activeTariffSummary newSignups newSignupsManual monthlyCancellations monthlyCancellationsManual')
      .lean(),
    nextMonth
      ? AttendanceAbsenceSnapshot.find({
        center: centerId,
        date: { $gte: startDate, $lt: `${nextMonth}-01` },
      })
        .select('absences')
        .lean()
      : Promise.resolve([]),
    getCenterKpiObjectivesMap(centerId, year),
  ]);

  const snapshotActiveClientsCount = Number(snapshot?.activeClientsCount);
  const activeClientsLength = Array.isArray(snapshot?.activeClients) ? snapshot.activeClients.length : null;
  const activeTariffSummaryCount = Array.isArray(snapshot?.activeTariffSummary)
    ? snapshot.activeTariffSummary.reduce((total, row) => total + Number(row?.count || 0), 0)
    : null;

  const tarifasActivas = Number.isFinite(snapshotActiveClientsCount)
    ? snapshotActiveClientsCount
    : Number.isFinite(Number(activeClientsLength))
      ? Number(activeClientsLength)
      : Number.isFinite(Number(activeTariffSummaryCount))
        ? Number(activeTariffSummaryCount)
        : 0;
  const altas = Number(
    snapshot?.newSignupsManual ?? snapshot?.newSignups ?? 0
  );
  const bajas = Number(
    snapshot?.monthlyCancellationsManual ?? snapshot?.monthlyCancellations ?? 0
  );
  const altasBajasPlus = altas - bajas;
  const faltasAsistencia = (absenceSnapshots || []).reduce(
    (total, current) => total + (Array.isArray(current.absences) ? current.absences.length : 0),
    0
  );

  return {
    tarifasActivas: evaluateKpiAgainstObjective({
      actual: tarifasActivas,
      objective: readObjectiveMonthlyValue(objectivesMap, 'tarifas_activas', monthIndex),
      comparator: 'gte',
    }),
    altas: evaluateKpiAgainstObjective({
      actual: altas,
      objective: readObjectiveMonthlyValue(objectivesMap, 'nuevas_altas', monthIndex),
      comparator: 'gte',
    }),
    altasBajasPlus: evaluateKpiAgainstObjective({
      actual: altasBajasPlus,
      objective: readObjectiveMonthlyValue(objectivesMap, 'altas_bajas_plus', monthIndex),
      comparator: 'gte',
      fallbackObjective: 1,
    }),
    faltasAsistencia: evaluateKpiAgainstObjective({
      actual: faltasAsistencia,
      objective: readObjectiveMonthlyValue(objectivesMap, 'faltas_asistencia', monthIndex),
      comparator: 'lte',
      fallbackObjective: 40,
    }),
  };
};

const applyDashboardKpiAutoEvaluation = (sections = [], kpiAuto = null) => {
  if (!kpiAuto) return sections;

  const byItemKey = {
    'tarifas-activas': kpiAuto.tarifasActivas,
    altas: kpiAuto.altas,
    'altas-bajas-plus': kpiAuto.altasBajasPlus,
    'faltas-asistencia-menor-40': kpiAuto.faltasAsistencia,
  };

  return sections.map((section) => {
    if (section.key !== 'kpis') return section;

    return {
      ...section,
      items: (section.items || []).map((item) => {
        const evaluation = byItemKey[item.key];
        if (!evaluation) return item;
        if (Array.isArray(item.subItems) && item.subItems.length > 0) return item;

        return {
          ...item,
          status: evaluation.status,
          comment: item.comment?.trim() ? item.comment : evaluation.comment,
        };
      }),
    };
  });
};

const computeSectionRecurrenciaYearToDate = async (
  centerId,
  year,
  currentMonth,
  sectionsForCurrentMonth,
  sectionKey
) => {
  const section = (sectionsForCurrentMonth || []).find((s) => s.key === sectionKey);
  const recurrenciaItem = (section?.items || []).find((i) => i.key === 'recurrencia-objetivo');
  const currentValue = Number(recurrenciaItem?.value ?? 0);

  const previousReviews = await CenterDashboardReview.find({
    center: centerId,
    month: { $gte: `${year}-01`, $lt: currentMonth },
  })
    .select('sections')
    .lean();

  let previousTotal = 0;
  for (const review of previousReviews) {
    const previousSection = (review.sections || []).find((s) => s.key === sectionKey);
    const ri = (previousSection?.items || []).find((i) => i.key === 'recurrencia-objetivo');
    previousTotal += Number(ri?.value ?? 0);
  }

  return { total: previousTotal + currentValue, previousTotal, currentValue };
};

const applySectionRecurrenciaEvaluation = (sections, sectionKey, ytd, objective, monthNumber) => {
  const isDecember = monthNumber === 12;

  return sections.map((section) => {
    if (section.key !== sectionKey) return section;

    return {
      ...section,
      items: (section.items || []).map((item) => {
        if (item.key !== 'recurrencia-objetivo') return item;
        if (Array.isArray(item.subItems) && item.subItems.length > 0) return item;

        if (isDecember && objective !== null) {
          return { ...item, status: ytd.total >= objective ? 'ok' : 'fail' };
        }
        return { ...item, status: 'pending' };
      }),
    };
  });
};

const stripDiacritics = (value) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase();

const buildMonthDateRange = (month) => {
  const [year, monthIndex] = String(month).split('-').map(Number);
  const start = new Date(year, monthIndex - 1, 1);
  start.setHours(0, 0, 0, 0);
  const end = new Date(year, monthIndex, 0);
  end.setHours(0, 0, 0, 0);
  return { start, end, year, monthIndex };
};

const computeInstalacionesCleaningAuto = async (centerId, month) => {
  // Do NOT use .lean() here: lean() skips Mongoose schema defaults, so centers
  // created before cleaningTasks was added to the schema would return undefined.
  const center = await Center.findById(centerId)
    .select('checklistTemplates.cleaningTasks');

  const rawTasks = center?.checklistTemplates?.cleaningTasks;
  const cleaningTasks = Array.isArray(rawTasks) && rawTasks.length > 0
    ? rawTasks.map((t) => ({
      key: String(t.key || ''),
      label: String(t.label || ''),
      daysOfWeek: Array.isArray(t.daysOfWeek) ? t.daysOfWeek.map(Number) : [],
    }))
    : [];

  if (cleaningTasks.length === 0) {
    return {
      status: 'pending',
      comment: 'No hay tareas de limpieza configuradas para este centro.',
      subItems: [],
    };
  }

  const { start: monthStart, end: monthEnd } = buildMonthDateRange(month);
  const today = startOfDayLocal(new Date());
  const effectiveEnd = monthEnd < today ? monthEnd : today;

  const checklists = effectiveEnd < monthStart
    ? []
    : await Checklist.find({
      center: centerId,
      type: 'cleaning',
      date: { $gte: monthStart, $lte: effectiveEnd },
    })
      .select('date items')
      .lean();

  const checklistsByDate = new Map();
  for (const checklist of checklists) {
    const dateKey = formatLocalDateKey(checklist.date);
    const list = checklistsByDate.get(dateKey) || [];
    list.push(checklist);
    checklistsByDate.set(dateKey, list);
  }

  const subItems = cleaningTasks.map((task) => {
    const taskKey = String(task.key || '').trim();
    const taskLabel = String(task.label || taskKey || 'Tarea').trim();
    const normalizedTaskKey = stripDiacritics(taskKey);
    const normalizedTaskLabel = stripDiacritics(taskLabel);
    const daysOfWeek = Array.isArray(task.daysOfWeek) ? task.daysOfWeek : [];

    let expectedDays = 0;
    let completedDays = 0;

    let cursor = new Date(monthStart);
    while (cursor <= effectiveEnd) {
      const shouldRunThatDay = daysOfWeek.length > 0 ? daysOfWeek.includes(cursor.getDay()) : true;
      if (shouldRunThatDay) {
        expectedDays += 1;
        const dateKey = formatLocalDateKey(cursor);
        const dayChecklists = checklistsByDate.get(dateKey) || [];

        const doneThatDay = dayChecklists.some((checklist) =>
          (checklist.items || []).some((item) => {
            const normalizedItemLabel = stripDiacritics(item.label || '');
            const isSameTask = normalizedItemLabel === normalizedTaskLabel
              || normalizedItemLabel === normalizedTaskKey;
            return isSameTask && Boolean(item.done);
          })
        );

        if (doneThatDay) completedDays += 1;
      }
      cursor.setDate(cursor.getDate() + 1);
    }

    const missingDays = Math.max(0, expectedDays - completedDays);
    const subStatus = expectedDays === 0 ? 'pending' : missingDays === 0 ? 'ok' : 'fail';
    const comment = expectedDays === 0
      ? 'Sin días programados'
      : missingDays === 0
        ? `${completedDays}/${expectedDays} días completados`
        : `${completedDays}/${expectedDays} — faltan ${missingDays} ${missingDays === 1 ? 'día' : 'días'}`;

    return {
      key: taskKey || stripDiacritics(taskLabel).replace(/[^a-z0-9]+/g, '-'),
      label: taskLabel,
      status: subStatus,
      comment,
      value: null,
      subItems: [],
    };
  });

  const hasFailures = subItems.some((subItem) => subItem.status === 'fail');
  const hasAtLeastOneExpectedDay = subItems.some((subItem) => subItem.status !== 'pending');
  const totalMisses = subItems.reduce((total, subItem) => {
    if (subItem.status !== 'fail') return total;
    const match = String(subItem.comment || '').match(/faltan\s+(\d+)/i);
    return total + (match ? Number(match[1]) : 0);
  }, 0);

  return {
    status: hasFailures ? 'fail' : hasAtLeastOneExpectedDay ? 'ok' : 'pending',
    comment: hasFailures
      ? `Faltan tareas de limpieza en ${totalMisses} ${totalMisses === 1 ? 'ocasión' : 'ocasiones'} durante el mes.`
      : hasAtLeastOneExpectedDay
        ? 'Todas las tareas de limpieza se han completado durante el mes.'
        : 'Sin días programados para tareas de limpieza en este mes.',
    subItems,
  };
};

const isInvestmentExpense = (expense) => {
  if (!expense || expense.entryType === 'income') return false;
  const normalizedType = stripDiacritics(normalizeExpenseType(expense.expenseType));
  const normalizedCategory = stripDiacritics(expense.category || '');
  return normalizedType.includes('inversion') || normalizedCategory.includes('inversion');
};

// ?excludeInvestment=1 en las pantallas de contabilidad: se quitan los gastos de inversión
// de la vista y de todos los totales (gastos, por tipo/categoría, beneficio).
const wantsInvestmentExcluded = (query) => ['1', 'true', 'yes'].includes(String(query?.excludeInvestment || '').toLowerCase());
const withoutInvestment = (expenses, exclude) => (exclude ? expenses.filter((expense) => !isInvestmentExpense(expense)) : expenses);

const computeInstalacionesInvestmentYearToDate = async (centerId, month) => {
  const { year } = buildMonthDateRange(month);
  const expenses = await CenterExpense.find({
    center: centerId,
    month: { $gte: `${year}-01`, $lte: month },
    entryType: { $ne: 'income' },
  })
    .select('month amount expenseType category entryType')
    .lean();

  let total = 0;
  let currentValue = 0;

  for (const expense of expenses) {
    if (!isInvestmentExpense(expense)) continue;
    const amount = Number(expense.amount || 0);
    total += amount;
    if (expense.month === month) {
      currentValue += amount;
    }
  }

  return {
    total: Number(total.toFixed(2)),
    previousTotal: Number((total - currentValue).toFixed(2)),
    currentValue: Number(currentValue.toFixed(2)),
  };
};

const applyInstalacionesAutoEvaluation = (sections = [], payload = {}) => {
  const { investmentYTD, investmentObjective, monthNumber } = payload;
  const isDecember = monthNumber === 12;

  return sections.map((section) => {
    if (section.key !== 'instalaciones') return section;

    return {
      ...section,
      items: (section.items || []).map((item) => {
        if (item.key === 'inversion-anual') {
          const total = Number(investmentYTD?.total || 0);
          const objective = investmentObjective;
          const status = isDecember && objective !== null && objective !== undefined
            ? (total >= objective ? 'ok' : 'fail')
            : 'pending';
          const remaining = objective != null ? Math.max(0, Number(objective) - total) : null;

          return {
            ...item,
            status,
            comment: objective == null
              ? `Acumulado anual: ${total.toFixed(2)} € · Objetivo sin definir`
              : `Acumulado anual: ${total.toFixed(2)} € · Objetivo: ${Number(objective).toFixed(2)} € · Restante: ${remaining.toFixed(2)} €`,
            value: Number(total.toFixed(2)),
          };
        }

        return item;
      }),
    };
  });
};

const normalizeDashboardReviewSections = (incomingSections) => {
  const sections = Array.isArray(incomingSections) ? incomingSections : [];
  const incomingBySectionKey = new Map();

  for (const section of sections) {
    if (!section || typeof section !== 'object') continue;
    const key = String(section.key || '').trim();
    if (!key) continue;
    incomingBySectionKey.set(key, section);
  }

  return DASHBOARD_REVIEW_TEMPLATE.map((sectionTemplate) => {
    const incomingSection = incomingBySectionKey.get(sectionTemplate.key);
    const incomingItems = Array.isArray(incomingSection?.items) ? incomingSection.items : [];
    const incomingByItemKey = new Map();

    for (const item of incomingItems) {
      if (!item || typeof item !== 'object') continue;
      const key = String(item.key || '').trim();
      if (!key) continue;
      incomingByItemKey.set(key, item);
    }

    return {
      key: sectionTemplate.key,
      title: sectionTemplate.title,
      items: sectionTemplate.items.map((itemTemplate) => {
        const incomingItem = incomingByItemKey.get(itemTemplate.key);
        const isManualCleaningItem = sectionTemplate.key === 'instalaciones' && itemTemplate.key === 'limpieza-orden';
        const normalizedSubItems = isManualCleaningItem
          ? []
          : normalizeDashboardReviewSubItems(incomingItem?.subItems);
        const candidateStatus = String(incomingItem?.status || 'pending').trim().toLowerCase();
        const status = DASHBOARD_REVIEW_ALLOWED_STATUSES.includes(candidateStatus)
          ? candidateStatus
          : 'pending';
        const comment = typeof incomingItem?.comment === 'string' ? incomingItem.comment.trim().slice(0, 1200) : '';
        const value = normalizeDashboardReviewValue(incomingItem?.value);

        return {
          key: itemTemplate.key,
          label: itemTemplate.label,
          // If an item has subItems, status/comment belongs to each subItem, not the parent.
          status: normalizedSubItems.length > 0 ? 'pending' : status,
          comment: normalizedSubItems.length > 0 ? '' : comment,
          value: normalizedSubItems.length > 0 ? null : value,
          subItems: normalizedSubItems,
        };
      }),
    };
  });
};

const startOfDayLocal = (date) => {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value;
};

const endOfDayLocal = (date) => {
  const value = startOfDayLocal(date);
  value.setDate(value.getDate() + 1);
  return value;
};

const formatLocalDateKey = (date) => {
  const value = startOfDayLocal(date);
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getStartOfIsoWeek = (date) => {
  const value = startOfDayLocal(date);
  const day = value.getDay();
  value.setDate(value.getDate() + (day === 0 ? -6 : 1 - day));
  return value;
};

const addDaysLocal = (date, days) => {
  const value = new Date(date);
  value.setDate(value.getDate() + days);
  return value;
};

const formatMinutesForLabel = (minutes) => {
  const safeMinutes = Math.abs(Math.round(minutes || 0));
  const hours = Math.floor(safeMinutes / 60);
  const restMinutes = safeMinutes % 60;
  return `${hours}h ${restMinutes}m`;
};

const timeToMinutes = (timeString) => {
  if (!timeString) return 0;
  const [hours, minutes] = String(timeString).split(':').map(Number);
  return (hours * 60) + minutes;
};

const getDurationFromTimes = (startTime, endTime) => {
  if (!startTime || !endTime) return 0;
  return Math.max(0, timeToMinutes(endTime) - timeToMinutes(startTime));
};

const getMinutesFromSegments = (segments = []) =>
  segments.reduce((total, segment) => total + getDurationFromTimes(segment.startTime, segment.endTime), 0);

const getOccurrenceMinutes = (occurrence) => {
  if (!occurrence || occurrence.isOff) return 0;
  if (Array.isArray(occurrence.timeSegments) && occurrence.timeSegments.length > 0) {
    return getMinutesFromSegments(occurrence.timeSegments);
  }
  return getDurationFromTimes(occurrence.startTime, occurrence.endTime);
};

const isCreditedOffDayOverride = (override) => {
  if (!override) return false;

  const reasonType = String(override.reasonType || '').toLowerCase();
  if (reasonType === 'vacation' || reasonType === 'holiday') return true;

  if (!override.isOff) return false;

  const labelAndNotes = `${override.label || ''} ${override.notes || ''}`.toLowerCase();
  return labelAndNotes.includes('festivo') || labelAndNotes.includes('vacacion');
};

const buildOffDayCreditMap = ({ baseOccurrences, overrides }) => {
  const baseMinutesByKey = new Map();
  for (const occurrence of baseOccurrences) {
    const key = `${occurrence.userId}|${occurrence.date}`;
    baseMinutesByKey.set(key, (baseMinutesByKey.get(key) || 0) + getOccurrenceMinutes(occurrence));
  }

  const vacationMinutesByKey = new Map();
  for (const override of overrides) {
    if (!override.user?._id) continue;
    if (!isCreditedOffDayOverride(override)) continue;
    const key = `${override.user._id.toString()}|${formatLocalDateKey(override.date)}`;
    vacationMinutesByKey.set(key, baseMinutesByKey.get(key) || 0);
  }

  return vacationMinutesByKey;
};

const parseMonthRange = (month) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) {
    throw new ErrorHandler('month must be YYYY-MM', 400);
  }

  const [yearString, monthString] = month.split('-');
  const year = Number(yearString);
  const monthIndex = Number(monthString) - 1;
  const monthStart = new Date(year, monthIndex, 1);
  const monthEnd = new Date(year, monthIndex + 1, 0);
  return { monthStart, monthEnd };
};

const toYearMonth = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
};

const normalizeEffectiveMonth = (value) => {
  if (!value) return null;
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(normalized)) return null;
  return normalized;
};

const getEffectiveWeeklyContractHours = (assignment, month) => {
  const targetMonth = normalizeEffectiveMonth(month);
  if (!targetMonth) {
    return assignment.weeklyContractHours === undefined ? null : assignment.weeklyContractHours;
  }

  const history = Array.isArray(assignment.weeklyContractHoursHistory)
    ? assignment.weeklyContractHoursHistory
    : [];

  const applicableEntries = history
    .filter((entry) => normalizeEffectiveMonth(entry.effectiveMonth) && entry.effectiveMonth <= targetMonth)
    .sort((left, right) => left.effectiveMonth.localeCompare(right.effectiveMonth));

  if (applicableEntries.length > 0) {
    const latest = applicableEntries[applicableEntries.length - 1];
    return latest.weeklyContractHours === undefined ? null : latest.weeklyContractHours;
  }

  return assignment.weeklyContractHours === undefined ? null : assignment.weeklyContractHours;
};

// Horas extra MENSUALES (modelo RRHH). Por cada semana:
//   teórica = jornada semanal (contrato) × (días de trabajo exigibles / días de
//             trabajo de esa semana según su patrón).
// - "días de trabajo de la semana" = días que le tocan por su patrón (denominador).
// - "días exigibles" = esos días, MENOS vacaciones/festivos/no laborables, y solo
//   dentro del mes y hasta hoy (numerador).
// Así: semana normal completa = su jornada; un festivo o día de vacaciones reduce
// la teórica en la parte proporcional de ese día; una semana entera de vacaciones
// = 0. Los turnos extra (fuera de su patrón) no suben la teórica → cuentan como
// horas extra cuando se trabajan.
const buildWeeklyOvertimeSummaries = ({ month, assignments, entries, aggregationMode, baseWorkingDatesByUser = new Set(), offDatesByUser = new Set(), todayCutoff = null }) => {
  const { monthStart, monthEnd } = parseMonthRange(month);
  const rangeStart = getStartOfIsoWeek(monthStart);
  const rangeEnd = addDaysLocal(getStartOfIsoWeek(monthEnd), 6);

  // Fin efectivo: en el mes en curso, hasta hoy; en meses cerrados, fin de mes.
  const cutoff = todayCutoff && startOfDayLocal(todayCutoff) < monthEnd
    ? startOfDayLocal(todayCutoff)
    : monthEnd;
  // Si el mes es futuro (hoy < inicio de mes), no cuenta nada todavía.
  const effectiveMonthEnd = cutoff < monthStart ? null : cutoff;

  const entriesByUser = new Map();
  for (const entry of entries) {
    if (!entry.user?._id) continue;
    const userId = entry.user._id.toString();
    if (!entriesByUser.has(userId)) entriesByUser.set(userId, []);
    entriesByUser.get(userId).push(entry);
  }

  const summaries = assignments.map((assignment) => {
    const userId = assignment.user._id.toString();
    const effectiveWeeklyContractHoursRaw = getEffectiveWeeklyContractHours(assignment, month);
    const effectiveWeeklyContractHours = Number(effectiveWeeklyContractHoursRaw);
    const weeklyContractMinutes = Number.isFinite(effectiveWeeklyContractHours) && effectiveWeeklyContractHours > 0
      ? Math.round(effectiveWeeklyContractHours * 60)
      : 0;
    const userEntries = entriesByUser.get(userId) || [];
    const isBaseWorking = (date) => baseWorkingDatesByUser.has(`${userId}|${formatLocalDateKey(date)}`);
    const isOffDay = (date) => offDatesByUser.has(`${userId}|${formatLocalDateKey(date)}`);

    const weeks = [];
    let cursor = new Date(rangeStart);
    while (cursor <= rangeEnd) {
      const weekStart = new Date(cursor);
      const weekEnd = addDaysLocal(weekStart, 6);
      const intersectsMonth = weekEnd >= monthStart && weekStart <= monthEnd;

      if (intersectsMonth) {
        // Denominador: días de trabajo de la semana COMPLETA según su patrón.
        let workingDaysFull = 0;
        for (let d = new Date(weekStart); d <= weekEnd; d = addDaysLocal(d, 1)) {
          if (isBaseWorking(d)) workingDaysFull += 1;
        }

        let workedMinutes = 0;
        // Numerador: días de trabajo exigibles = días de patrón, sin vacaciones/
        // festivos, dentro del mes y ya transcurridos.
        let expectedDaysCounted = 0;
        if (effectiveMonthEnd) {
          const spanStart = weekStart < monthStart ? monthStart : weekStart;
          const spanEnd = weekEnd < effectiveMonthEnd ? weekEnd : effectiveMonthEnd;
          for (let d = new Date(spanStart); d <= spanEnd; d = addDaysLocal(d, 1)) {
            if (isBaseWorking(d) && !isOffDay(d)) expectedDaysCounted += 1;
          }
          workedMinutes = userEntries.reduce((total, entry) => {
            const entryDate = startOfDayLocal(entry.date);
            if (entryDate < spanStart || entryDate > spanEnd) return total;
            return total + Number(entry.duration || 0);
          }, 0);
        }

        // Teórica = jornada semanal × (días exigibles / días de trabajo de la semana).
        // Festivo/vacación reducen el numerador; semana entera de vacaciones → 0.
        const theoreticalMinutes = workingDaysFull > 0
          ? Math.round(weeklyContractMinutes * (expectedDaysCounted / workingDaysFull))
          : 0;
        const deltaMinutes = workedMinutes - theoreticalMinutes;
        const countedExtraMinutes = aggregationMode === 'net'
          ? deltaMinutes
          : Math.max(0, deltaMinutes);

        // Etiquetas recortadas al mes: nunca mostrar días de meses adyacentes.
        const displayStart = weekStart < monthStart ? monthStart : weekStart;
        const displayEnd = weekEnd > monthEnd ? monthEnd : weekEnd;

        weeks.push({
          weekStart: formatLocalDateKey(displayStart),
          weekEnd: formatLocalDateKey(displayEnd),
          workedMinutes,
          theoreticalMinutes,
          deltaMinutes,
          countedExtraMinutes,
          workedLabel: formatMinutesForLabel(workedMinutes),
          theoreticalLabel: formatMinutesForLabel(theoreticalMinutes),
          deltaLabel: `${deltaMinutes > 0 ? '+' : deltaMinutes < 0 ? '-' : ''}${formatMinutesForLabel(deltaMinutes)}`,
          countedExtraLabel: `${countedExtraMinutes > 0 ? '+' : countedExtraMinutes < 0 ? '-' : ''}${formatMinutesForLabel(countedExtraMinutes)}`,
        });
      }

      cursor = addDaysLocal(cursor, 7);
    }

    const totalWorkedMinutes = weeks.reduce((total, week) => total + week.workedMinutes, 0);
    const totalTheoreticalMinutes = weeks.reduce((total, week) => total + week.theoreticalMinutes, 0);
    const totalExtraMinutes = weeks.reduce((total, week) => total + week.countedExtraMinutes, 0);
    const totalDeltaMinutes = weeks.reduce((total, week) => total + week.deltaMinutes, 0);

    return {
      user: {
        _id: assignment.user._id,
        name: assignment.user.name,
        email: assignment.user.email,
      },
      weeklyContractHours: Number.isFinite(effectiveWeeklyContractHours) && effectiveWeeklyContractHours > 0
        ? Number(effectiveWeeklyContractHours.toFixed(2))
        : null,
      weeklyContractMinutes,
      // Falta configuración si no hay jornada de contrato definida.
      configurationMissing: weeklyContractMinutes <= 0,
      totalWorkedMinutes,
      totalTheoreticalMinutes,
      totalExtraMinutes,
      totalDeltaMinutes,
      totalWorkedLabel: formatMinutesForLabel(totalWorkedMinutes),
      totalTheoreticalLabel: formatMinutesForLabel(totalTheoreticalMinutes),
      totalExtraLabel: `${totalExtraMinutes > 0 ? '+' : totalExtraMinutes < 0 ? '-' : ''}${formatMinutesForLabel(totalExtraMinutes)}`,
      totalDeltaLabel: `${totalDeltaMinutes > 0 ? '+' : totalDeltaMinutes < 0 ? '-' : ''}${formatMinutesForLabel(totalDeltaMinutes)}`,
      weeks,
    };
  });

  return summaries.sort((left, right) => left.user.name.localeCompare(right.user.name, 'es'));
};

// Gathers fichajes + jornada + créditos de vacaciones para un mes y devuelve los
// resúmenes de horas extra por trabajador (coach). Reutilizado por el endpoint de
// resumen y por la bolsa de horas extra. Lanza ErrorHandler si falta centro o rol.
const gatherMonthlyOvertimeSummaries = async ({ centerId, month, userId }) => {
  const center = await Center.findById(centerId);
  if (!center) throw new ErrorHandler('Center not found', 404);

  const { monthStart, monthEnd } = parseMonthRange(month);
  const queryStart = getStartOfIsoWeek(monthStart);
  const queryEnd = addDaysLocal(getStartOfIsoWeek(monthEnd), 6);
  const coachRole = await Role.findOne({ name: 'coach' });
  if (!coachRole) throw new ErrorHandler('Coach role not found', 404);

  // También quien se dio de baja durante (o después de) este periodo: sus horas hasta ese día cuentan.
  const assignmentFilter = {
    center: centerId,
    role: coachRole._id,
    $or: [{ active: true }, { active: false, endDate: { $gte: queryStart } }],
  };
  if (userId) assignmentFilter.user = userId;

  const assignments = await UserCenterRole.find(assignmentFilter)
    .populate('user', 'name email active')
    .populate('role', 'name');

  const resolvedAssignments = assignments.filter((assignment) => Boolean(assignment.user?._id));
  const scopes = await _buildUserCenterScopes(resolvedAssignments.map((a) => a.user._id));
  const thisCenterId = String(centerId);

  // Si el trabajador tiene varios centros y este no es el principal, no computa aquí.
  const validAssignments = [];
  const externalSummaries = [];
  for (const assignment of resolvedAssignments) {
    const scope = scopes.get(String(assignment.user._id));
    if (scope && scope.centerIds.length > 1 && scope.primaryCenterId !== thisCenterId) {
      externalSummaries.push({
        user: { _id: assignment.user._id, name: assignment.user.name, email: assignment.user.email },
        computedInCenter: scope.primaryCenterId
          ? { id: scope.primaryCenterId, name: scope.primaryCenterName }
          : null,
      });
    } else {
      validAssignments.push(assignment);
    }
  }

  const userIds = validAssignments.map((assignment) => assignment.user._id);
  const allCenterIdsInvolved = Array.from(new Set(
    userIds.flatMap((id) => scopes.get(String(id))?.centerIds || [thisCenterId])
  ));
  // Un registro cuenta solo si su centro está entre los centros del usuario.
  const belongsToUserScope = (record) => {
    const uid = String(record.user?._id || record.user);
    const scope = scopes.get(uid);
    const cids = scope ? scope.centerIds : [thisCenterId];
    return cids.includes(String(record.center?._id || record.center));
  };

  const entriesRaw = userIds.length === 0
    ? []
    : await TimeEntry.find({
        center: { $in: allCenterIdsInvolved },
        user: { $in: userIds },
        date: {
          $gte: queryStart,
          $lt: endOfDayLocal(queryEnd),
        },
        status: 'completed',
      })
        .populate('user', 'name email')
        .sort({ date: 1, entryTime: 1 });
  const entries = entriesRaw.filter(belongsToUserScope);

  const [patternsRaw, vacationOverridesRaw] = userIds.length === 0
    ? [[], []]
    : await Promise.all([
        ShiftPattern.find({ center: { $in: allCenterIdsInvolved }, user: { $in: userIds }, active: true })
          .populate('user', 'name email')
          .populate('shift', 'name startTime endTime'),
        ShiftOverride.find({
          center: { $in: allCenterIdsInvolved },
          user: { $in: userIds },
          date: {
            $gte: queryStart,
            $lte: queryEnd,
          },
        }).populate('user', 'name email'),
      ]);
  const patterns = patternsRaw.filter(belongsToUserScope);
  const vacationOverrides = vacationOverridesRaw.filter(belongsToUserScope);

  // Días de trabajo BASE del trabajador = ocurrencias de sus PATRONES sin aplicar
  // ausencias. Es la jornada que le tocaría esa semana y el denominador del
  // prorrateo del contrato. No incluye turnos extra puntuales (overrides), que se
  // convierten en horas extra si los trabaja.
  const baseOccurrences = computeOccurrences(patterns.filter(hasResolvedUser), queryStart, queryEnd);
  const baseWorkingDatesByUser = new Set();
  for (const occ of baseOccurrences) {
    if (getMinutesFromSegments(occ.timeSegments || []) <= 0) continue;
    baseWorkingDatesByUser.add(`${occ.userId}|${occ.date}`);
  }
  // Días NO laborables oficiales (vacaciones, festivos o marcados no laborables):
  // reducen la jornada teórica de la semana, como en RRHH.
  // Con varios centros, un día solo es no laborable si no trabaja en NINGUNO: quitarle el
  // turno en un centro porque ese día va al otro no reduce su jornada de contrato.
  const patternCenterById = new Map(patterns.map((p) => [String(p._id), String(p.center?._id || p.center)]));
  const offCentersByKey = new Map();
  const workCentersByKey = new Map();
  const addTo = (map, key, centerKey) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(centerKey);
  };
  for (const override of vacationOverrides) {
    if (!override.user?._id) continue;
    const key = `${override.user._id.toString()}|${formatLocalDateKey(override.date)}`;
    addTo(override.isOff ? offCentersByKey : workCentersByKey, key, String(override.center?._id || override.center));
  }
  for (const occ of baseOccurrences) {
    if (getMinutesFromSegments(occ.timeSegments || []) <= 0) continue;
    const centerKey = patternCenterById.get(String(occ.patternId));
    if (centerKey) addTo(workCentersByKey, `${occ.userId}|${occ.date}`, centerKey);
  }
  const offDatesByUser = new Set();
  for (const [key, offCenters] of offCentersByKey) {
    const workCenters = workCentersByKey.get(key) || new Set();
    const worksElsewhere = [...workCenters].some((c) => !offCenters.has(c));
    if (!worksElsewhere) offDatesByUser.add(key);
  }

  const aggregationMode = center.overtimeSettings?.monthlyAggregationMode || 'positive_only';
  const summaries = buildWeeklyOvertimeSummaries({
    month,
    assignments: validAssignments,
    entries,
    aggregationMode,
    baseWorkingDatesByUser,
    offDatesByUser,
    todayCutoff: startOfDayLocal(new Date()),
  });

  for (const summary of summaries) {
    const scope = scopes.get(String(summary.user?._id || summary.user?.id));
    if (scope && scope.centerIds.length > 1) summary.includedCenters = scope.allCenters;
  }

  return { center, coachRole, aggregationMode, summaries, externalSummaries };
};

// Public centers list for registration flow
exports.getPublicCenters = catchAsyncErrors(async (req, res, next) => {
  const centers = await Center.find({ active: true }).sort({ name: 1 });

  res.status(200).json({
    success: true,
    count: centers.length,
    centers,
  });
});

// Get Centers (all for admins, assigned for others)
exports.getAllCenters = catchAsyncErrors(async (req, res, next) => {
  let centers;

  if (req.user.role === 'admin') {
    // Admin sees all centers
    centers = await Center.find();
  } else {
    // Non-admins see only their assigned centers
    const userCenterRoles = await UserCenterRole.find({ user: req.user.id }).populate('center');
    centers = userCenterRoles.map((ucr) => ucr.center);
  }

  res.status(200).json({
    success: true,
    count: centers.length,
    centers,
  });
});

// Get Center by ID
exports.getCenterById = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);

  if (!center) {
    return next(new ErrorHandler('Center not found', 404));
  }

  res.status(200).json({
    success: true,
    center,
  });
});

// Create Center (Admin only)
exports.createCenter = catchAsyncErrors(async (req, res, next) => {
  const { name, type, address, phone, email, aimharderKey } = req.body;

  if (!name || !type) {
    return next(new ErrorHandler('Please provide name and type', 400));
  }

  const center = await Center.create({
    name,
    type,
    address,
    phone,
    email,
    aimharderKey,
  });

  res.status(201).json({
    success: true,
    message: 'Center created successfully',
    center,
  });
});

// Update Center (Admin only)
exports.updateCenter = catchAsyncErrors(async (req, res, next) => {
  const { name, type, address, phone, email, active, aimharderKey, overtimeSettings } = req.body;

  let center = await Center.findById(req.params.id);

  if (!center) {
    return next(new ErrorHandler('Center not found', 404));
  }

  if (name) center.name = name;
  if (type) center.type = type;
  if (address) center.address = address;
  if (phone) center.phone = phone;
  if (email) center.email = email;
  if (aimharderKey !== undefined) center.aimharderKey = aimharderKey;
  if (active !== undefined) center.active = active;
  if (overtimeSettings && typeof overtimeSettings === 'object') {
    const nextAggregationMode = overtimeSettings.monthlyAggregationMode;
    if (nextAggregationMode !== undefined) {
      if (!OVERTIME_AGGREGATION_MODES.includes(nextAggregationMode)) {
        return next(new ErrorHandler('Invalid overtime monthlyAggregationMode', 400));
      }
      center.overtimeSettings = {
        ...(center.overtimeSettings || {}),
        monthlyAggregationMode: nextAggregationMode,
      };
    }
  }

  await center.save();

  res.status(200).json({
    success: true,
    message: 'Center updated successfully',
    center,
  });
});

// Update Checklist Templates (Admin only)
exports.updateChecklistTemplates = catchAsyncErrors(async (req, res, next) => {
  const { openingTasks, openingEarlyTasks, closingTasks, dailyTaskKeys, cleaningTasks, generalCleaningTasks, commentTaskKeys } = req.body;

  let center = await Center.findById(req.params.id);

  if (!center) {
    return next(new ErrorHandler('Center not found', 404));
  }

  if (openingTasks && Array.isArray(openingTasks)) {
    center.checklistTemplates.opening = openingTasks;
  }

  if (Array.isArray(openingEarlyTasks)) {
    center.checklistTemplates.openingEarly = openingEarlyTasks
      .map((t) => String(t || '').trim())
      .filter(Boolean);
  }

  if (closingTasks && Array.isArray(closingTasks)) {
    center.checklistTemplates.closing = closingTasks;
  }

  if (dailyTaskKeys && Array.isArray(dailyTaskKeys)) {
    center.checklistTemplates.dailyTaskKeys = dailyTaskKeys
      .map((key) => String(key || '').trim())
      .filter(Boolean);
  }

  if (Array.isArray(commentTaskKeys)) {
    center.checklistTemplates.commentTaskKeys = Array.from(
      new Set(commentTaskKeys.map((key) => String(key || '').trim()).filter(Boolean))
    );
  }

  if (Array.isArray(cleaningTasks)) {
    center.checklistTemplates.cleaningTasks = normalizeScheduledChecklistTasks(cleaningTasks);
  }

  if (Array.isArray(generalCleaningTasks)) {
    center.checklistTemplates.generalCleaningTasks = normalizeScheduledChecklistTasks(generalCleaningTasks);
  }

  await center.save();

  res.status(200).json({
    success: true,
    message: 'Checklist templates updated successfully',
    center,
  });
});

// Delete Center (Admin only)
exports.deleteCenter = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);

  if (!center) {
    return next(new ErrorHandler('Center not found', 404));
  }

  await Center.findByIdAndDelete(req.params.id);

  res.status(200).json({
    success: true,
    message: 'Center deleted successfully',
  });
});

// ─── STAFF MANAGEMENT ───────────────────────────────────────────────────────

const upsertWeeklyContractHoursHistoryEntry = ({ assignment, effectiveMonth, weeklyContractHours, updatedBy }) => {
  const normalizedMonth = normalizeEffectiveMonth(effectiveMonth);
  if (!normalizedMonth) {
    throw new ErrorHandler('weeklyContractHoursEffectiveMonth must be YYYY-MM', 400);
  }

  if (!Array.isArray(assignment.weeklyContractHoursHistory)) {
    assignment.weeklyContractHoursHistory = [];
  }

  const existingIndex = assignment.weeklyContractHoursHistory.findIndex(
    (entry) => entry.effectiveMonth === normalizedMonth
  );

  const nextEntry = {
    effectiveMonth: normalizedMonth,
    weeklyContractHours,
    updatedBy: updatedBy || null,
    updatedAt: new Date(),
  };

  if (existingIndex >= 0) {
    assignment.weeklyContractHoursHistory[existingIndex] = nextEntry;
  } else {
    assignment.weeklyContractHoursHistory.push(nextEntry);
  }

  assignment.weeklyContractHoursHistory = assignment.weeklyContractHoursHistory
    .slice()
    .sort((left, right) => left.effectiveMonth.localeCompare(right.effectiveMonth));
};

const seedLegacyWeeklyContractHistory = (assignment) => {
  if (!assignment) return;
  if (Array.isArray(assignment.weeklyContractHoursHistory) && assignment.weeklyContractHoursHistory.length > 0) {
    return;
  }

  if (assignment.weeklyContractHours === null || assignment.weeklyContractHours === undefined) {
    return;
  }

  const createdAt = assignment.createdAt ? new Date(assignment.createdAt) : new Date();
  const seedMonth = toYearMonth(createdAt);

  assignment.weeklyContractHoursHistory = [
    {
      effectiveMonth: seedMonth,
      weeklyContractHours: Number(assignment.weeklyContractHours),
      updatedBy: null,
      updatedAt: createdAt,
    },
  ];
};

// Traspasa al centro principal la jornada de contrato y la bolsa de horas extra
// de las demás asignaciones del trabajador. Idempotente: re-ejecutarla no duplica nada
// (las bolsas de origen quedan a 0 y el mes liquidado se iguala).
const _consolidateWorkerIntoPrimary = async (userId, primaryCenterId) => {
  const assignments = await UserCenterRole.find({ user: userId, active: true });
  const primary = assignments.find((a) => String(a.center) === String(primaryCenterId));
  if (!primary) return { mergedHistoryEntries: 0, movedBankMinutes: 0 };
  const others = assignments.filter((a) => String(a._id) !== String(primary._id));
  if (others.length === 0) return { mergedHistoryEntries: 0, movedBankMinutes: 0 };

  // Historial de jornada: unión por mes; si el mes ya existe en el principal, gana el del principal.
  const primaryHistory = Array.isArray(primary.weeklyContractHoursHistory) ? primary.weeklyContractHoursHistory : [];
  const knownMonths = new Set(primaryHistory.map((e) => e.effectiveMonth));
  const merged = primaryHistory.map((e) => (e.toObject ? e.toObject() : e));
  let mergedHistoryEntries = 0;
  for (const other of others) {
    const history = Array.isArray(other.weeklyContractHoursHistory) ? other.weeklyContractHoursHistory : [];
    for (const entry of history) {
      if (!entry.effectiveMonth || knownMonths.has(entry.effectiveMonth)) continue;
      knownMonths.add(entry.effectiveMonth);
      merged.push(entry.toObject ? entry.toObject() : { ...entry });
      mergedHistoryEntries += 1;
    }
  }
  if (mergedHistoryEntries > 0) {
    primary.weeklyContractHoursHistory = merged.sort((l, r) => l.effectiveMonth.localeCompare(r.effectiveMonth));
  }
  if (primary.weeklyContractHours === null || primary.weeklyContractHours === undefined || mergedHistoryEntries > 0) {
    const effective = getEffectiveWeeklyContractHours(primary, toYearMonth(new Date()));
    if (effective !== undefined && effective !== null) primary.weeklyContractHours = effective;
  }

  // Bolsa de horas extra: todo al principal.
  let movedBankMinutes = 0;
  for (const other of others) {
    movedBankMinutes += Number(other.overtimeBankMinutes || 0);
    other.overtimeBankMinutes = 0;
  }
  primary.overtimeBankMinutes = Number(primary.overtimeBankMinutes || 0) + movedBankMinutes;

  const latestMonth = [primary, ...others]
    .map((a) => a.overtimeBankUpdatedMonth)
    .filter(Boolean)
    .sort()
    .pop() || null;
  if (latestMonth) {
    for (const a of [primary, ...others]) a.overtimeBankUpdatedMonth = latestMonth;
  }

  await Promise.all([primary, ...others].map((a) => a.save()));
  return { mergedHistoryEntries, movedBankMinutes };
};

// Si el trabajador tiene varios centros, devuelve su ámbito (centros y principal); si no, null.
const _getMultiCenterScope = async (userId) => {
  if (!userId) return null;
  const scope = (await _buildUserCenterScopes([userId])).get(String(userId));
  return scope && scope.centerIds.length > 1 ? scope : null;
};

// Get all users assigned to a center
exports.getCenterUsers = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  // Por defecto solo el personal en activo; ?includeFormer=true añade a los dados de baja.
  const includeFormer = String(req.query.includeFormer || '') === 'true';
  const assignments = await UserCenterRole.find(
    includeFormer ? { center: req.params.id } : { center: req.params.id, active: { $ne: false } }
  )
    .populate('user', 'name email active deactivatedAt')
    .populate('role', 'name');

  const scopes = await _buildUserCenterScopes(
    assignments.filter((a) => a.user?._id).map((a) => a.user._id)
  );
  const assignmentsWithCenters = assignments.map((a) => {
    const obj = a.toObject();
    const scope = a.user?._id ? scopes.get(String(a.user._id)) : null;
    obj.otherCenters = scope
      ? scope.allCenters
          .filter((c) => c.id !== String(req.params.id))
          .map((c) => ({ ...c, isPrimaryCenter: c.id === scope.primaryCenterId }))
      : [];
    return obj;
  });

  res.status(200).json({ success: true, assignments: assignmentsWithCenters });
});

// Assign a user to a center with a role
exports.addUserToCenter = catchAsyncErrors(async (req, res, next) => {
  const { userId, roleName, weeklyContractHours, weeklyContractHoursEffectiveMonth } = req.body;

  if (!userId || !roleName) {
    return next(new ErrorHandler('userId and roleName are required', 400));
  }

  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  let role = await Role.findOne({ name: roleName });
  if (!role && roleName === 'limpieza') {
    role = await Role.create({
      name: 'limpieza',
      description: 'Limpieza - Completes cleaning tasks and check-in/out',
      permissions: ['view_own_tasks', 'complete_tasks', 'view_checklist', 'check_in_out'],
    });
  }
  if (!role) return next(new ErrorHandler(`Role '${roleName}' not found`, 404));

  const existing = await UserCenterRole.findOne({ user: userId, center: req.params.id });
  if (existing) return next(new ErrorHandler('User is already assigned to this center', 400));

  const parsedWeeklyContractHours = weeklyContractHours === undefined || weeklyContractHours === null || weeklyContractHours === ''
    ? null
    : Number(weeklyContractHours);

  if (parsedWeeklyContractHours !== null && (!Number.isFinite(parsedWeeklyContractHours) || parsedWeeklyContractHours < 0)) {
    return next(new ErrorHandler('weeklyContractHours must be a valid number >= 0', 400));
  }

  const normalizedEffectiveMonth = weeklyContractHoursEffectiveMonth === undefined
    || weeklyContractHoursEffectiveMonth === null
    || weeklyContractHoursEffectiveMonth === ''
    ? null
    : normalizeEffectiveMonth(weeklyContractHoursEffectiveMonth);

  if (weeklyContractHoursEffectiveMonth !== undefined && weeklyContractHoursEffectiveMonth !== null && weeklyContractHoursEffectiveMonth !== '' && !normalizedEffectiveMonth) {
    return next(new ErrorHandler('weeklyContractHoursEffectiveMonth must be YYYY-MM', 400));
  }

  const assignment = await UserCenterRole.create({
    user: userId,
    center: req.params.id,
    role: role._id,
    weeklyContractHours: parsedWeeklyContractHours === null ? null : Number(parsedWeeklyContractHours.toFixed(2)),
    weeklyContractHoursHistory: parsedWeeklyContractHours === null
      ? []
      : [
        {
          effectiveMonth: normalizedEffectiveMonth || toYearMonth(new Date()),
          weeklyContractHours: Number(parsedWeeklyContractHours.toFixed(2)),
          updatedBy: req.user?._id || req.user?.id || null,
          updatedAt: new Date(),
        },
      ],
  });

  const populated = await assignment.populate([
    { path: 'user', select: 'name email active' },
    { path: 'role', select: 'name' },
  ]);

  res.status(201).json({ success: true, assignment: populated });
});

// Update user's role in a center
exports.updateUserCenterRole = catchAsyncErrors(async (req, res, next) => {
  const { roleName, weeklyContractHours, weeklyContractHoursEffectiveMonth, isPrimaryCenter } = req.body;
  if (roleName === undefined && weeklyContractHours === undefined && isPrimaryCenter === undefined) {
    return next(new ErrorHandler('Provide roleName, weeklyContractHours or isPrimaryCenter', 400));
  }

  const assignment = await UserCenterRole.findOne({ user: req.params.userId, center: req.params.id });
  if (!assignment) return next(new ErrorHandler('Assignment not found', 404));

  if (roleName !== undefined) {
    let role = await Role.findOne({ name: roleName });
    if (!role && roleName === 'limpieza') {
      role = await Role.create({
        name: 'limpieza',
        description: 'Limpieza - Completes cleaning tasks and check-in/out',
        permissions: ['view_own_tasks', 'complete_tasks', 'view_checklist', 'check_in_out'],
      });
    }
    if (!role) return next(new ErrorHandler(`Role '${roleName}' not found`, 404));
    assignment.role = role._id;
  }

  if (weeklyContractHours !== undefined) {
    seedLegacyWeeklyContractHistory(assignment);

    const normalizedEffectiveMonth = weeklyContractHoursEffectiveMonth === undefined
      || weeklyContractHoursEffectiveMonth === null
      || weeklyContractHoursEffectiveMonth === ''
      ? null
      : normalizeEffectiveMonth(weeklyContractHoursEffectiveMonth);

    if (weeklyContractHoursEffectiveMonth !== undefined && weeklyContractHoursEffectiveMonth !== null && weeklyContractHoursEffectiveMonth !== '' && !normalizedEffectiveMonth) {
      return next(new ErrorHandler('weeklyContractHoursEffectiveMonth must be YYYY-MM', 400));
    }

    const effectiveMonth = normalizedEffectiveMonth || toYearMonth(new Date());

    if (weeklyContractHours === null || weeklyContractHours === '') {
      upsertWeeklyContractHoursHistoryEntry({
        assignment,
        effectiveMonth,
        weeklyContractHours: null,
        updatedBy: req.user?._id || req.user?.id || null,
      });
    } else {
      const parsedWeeklyContractHours = Number(weeklyContractHours);
      if (!Number.isFinite(parsedWeeklyContractHours) || parsedWeeklyContractHours < 0) {
        return next(new ErrorHandler('weeklyContractHours must be a valid number >= 0', 400));
      }

      upsertWeeklyContractHoursHistoryEntry({
        assignment,
        effectiveMonth,
        weeklyContractHours: Number(parsedWeeklyContractHours.toFixed(2)),
        updatedBy: req.user?._id || req.user?.id || null,
      });
    }

    const currentMonth = toYearMonth(new Date());
    const effectiveCurrentHours = getEffectiveWeeklyContractHours(assignment, currentMonth);
    assignment.weeklyContractHours = effectiveCurrentHours === undefined ? null : effectiveCurrentHours;
  }

  if (isPrimaryCenter !== undefined) {
    assignment.isPrimaryCenter = Boolean(isPrimaryCenter);
    if (assignment.isPrimaryCenter) {
      // Solo un centro principal por trabajador.
      await UserCenterRole.updateMany(
        { user: assignment.user, center: { $ne: assignment.center }, active: true },
        { $set: { isPrimaryCenter: false } }
      );
    }
  }

  await assignment.save();

  let consolidation;
  if (isPrimaryCenter !== undefined && assignment.isPrimaryCenter) {
    consolidation = await _consolidateWorkerIntoPrimary(assignment.user, assignment.center);
  }

  const populatedAssignment = await UserCenterRole.findById(assignment._id)
    .populate('user', 'name email active')
    .populate('role', 'name');

  res.status(200).json({ success: true, assignment: populatedAssignment, consolidation });
});

exports.getCenterMonthlyOvertimeSummary = catchAsyncErrors(async (req, res, next) => {
  const { month, userId } = req.query;
  if (!month) {
    return next(new ErrorHandler('month query param is required', 400));
  }

  const { aggregationMode, summaries, externalSummaries } = await gatherMonthlyOvertimeSummaries({
    centerId: req.params.id,
    month,
    userId,
  });

  res.status(200).json({
    success: true,
    month,
    aggregationMode,
    summaries,
    externalSummaries,
  });
});

// Remove a user from a center
exports.removeUserFromCenter = catchAsyncErrors(async (req, res, next) => {
  const deleted = await UserCenterRole.findOneAndDelete({
    user: req.params.userId,
    center: req.params.id,
  });

  if (!deleted) return next(new ErrorHandler('Assignment not found', 404));

  res.status(200).json({ success: true, message: 'User removed from center' });
});

// ─── Waiting list (Clientes) ────────────────────────────────────────────────

exports.getWaitlistTariffTypes = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const tariffTypes = await WaitlistTariffType.find({ center: req.params.id })
    .sort({ name: 1 })
    .lean();

  res.status(200).json({ success: true, tariffTypes });
});

exports.createWaitlistTariffType = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!rawName) {
    return next(new ErrorHandler('name is required', 400));
  }

  const normalizedName = normalizeWaitlistTariffName(rawName);
  const existing = await WaitlistTariffType.findOne({ center: req.params.id, normalizedName });
  if (existing) {
    return next(new ErrorHandler('Tariff type already exists for this center', 400));
  }

  let parsedPrice = null;
  if (req.body?.price !== undefined && req.body?.price !== null && req.body?.price !== '') {
    parsedPrice = Number(req.body.price);
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      return next(new ErrorHandler('price must be a valid number >= 0', 400));
    }
    parsedPrice = Number(parsedPrice.toFixed(2));
  }

  const tariffType = await WaitlistTariffType.create({
    center: req.params.id,
    name: rawName,
    normalizedName,
    price: parsedPrice,
    active: true,
  });

  res.status(201).json({ success: true, tariffType });
});

exports.deleteWaitlistTariffType = catchAsyncErrors(async (req, res, next) => {
  const tariffType = await WaitlistTariffType.findOne({ _id: req.params.typeId, center: req.params.id });
  if (!tariffType) {
    return next(new ErrorHandler('Tariff type not found', 404));
  }

  await WaitlistTariffType.findByIdAndDelete(tariffType._id);
  await CenterWaitlistEntry.updateMany(
    { center: req.params.id, tariffType: tariffType._id },
    {
      $set: {
        tariffType: null,
        tariffTypeLabel: '',
      },
    }
  );

  res.status(200).json({ success: true, message: 'Tariff type deleted' });
});

function getCurrentMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function isValidMonthKey(value) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || ''));
}

function isValidDateKey(value) {
  return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(String(value || ''));
}

function monthFromDateKey(dateValue) {
  return String(dateValue || '').slice(0, 7);
}

function getMonthDateRange(monthKey) {
  const [yearRaw, monthRaw] = String(monthKey || '').split('-');
  const year = Number(yearRaw);
  const month = Number(monthRaw);

  if (!year || !month) {
    return null;
  }

  const monthIndex = month - 1;
  const start = new Date(year, monthIndex, 1);
  const end = new Date(year, monthIndex + 1, 0);

  const toDateKey = (dateValue) => {
    const y = dateValue.getFullYear();
    const m = String(dateValue.getMonth() + 1).padStart(2, '0');
    const d = String(dateValue.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  return {
    startDate: toDateKey(start),
    endDate: toDateKey(end),
  };
}

function avg(values = []) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  return values.reduce((acc, value) => acc + Number(value || 0), 0) / values.length;
}

async function rollOverWaitingEntriesToCurrentMonth(centerId) {
  const currentMonth = getCurrentMonthKey();
  const result = await CenterWaitlistEntry.updateMany(
    {
      center: centerId,
      $and: [
        { $or: [{ status: 'waiting' }, { status: { $exists: false } }] },
        { $or: [{ startDate: '' }, { startDate: null }, { startDate: { $exists: false } }] },
        { $or: [{ queueMonth: { $lt: currentMonth } }, { queueMonth: { $exists: false } }, { queueMonth: '' }, { queueMonth: null }] },
      ],
    },
    {
      $set: {
        status: 'waiting',
        queueMonth: currentMonth,
      },
    }
  );

  return Number(result.modifiedCount || 0);
}

exports.getCenterWaitlistEntries = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const requestedMonth = typeof req.query?.month === 'string' && req.query.month.trim()
    ? req.query.month.trim()
    : getCurrentMonthKey();

  if (!isValidMonthKey(requestedMonth)) {
    return next(new ErrorHandler('month must be in format YYYY-MM', 400));
  }

  const rolledOverCount = await rollOverWaitingEntriesToCurrentMonth(req.params.id);

  const entries = await CenterWaitlistEntry.find({
    center: req.params.id,
    status: 'waiting',
    queueMonth: requestedMonth,
  })
    .populate('tariffType', 'name price active')
    .sort({ signupDate: -1, createdAt: -1 });

  res.status(200).json({ success: true, month: requestedMonth, rolledOverCount, entries });
});

exports.getCenterWaitlistHistory = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const requestedMonth = typeof req.query?.month === 'string' && req.query.month.trim()
    ? req.query.month.trim()
    : '';

  if (requestedMonth && !isValidMonthKey(requestedMonth)) {
    return next(new ErrorHandler('month must be in format YYYY-MM', 400));
  }

  const filter = {
    center: req.params.id,
    status: 'started',
  };

  if (requestedMonth) {
    filter.startedMonth = requestedMonth;
  }

  const entries = await CenterWaitlistEntry.find(filter)
    .populate('tariffType', 'name price active')
    .sort({ startedMonth: -1, startDate: -1, createdAt: -1 });

  res.status(200).json({ success: true, month: requestedMonth || null, entries });
});

exports.createCenterWaitlistEntry = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const firstName = typeof req.body?.firstName === 'string' ? req.body.firstName.trim() : '';
  const lastName = typeof req.body?.lastName === 'string' ? req.body.lastName.trim() : '';
  const signupDate = typeof req.body?.signupDate === 'string' ? req.body.signupDate.trim() : '';

  if (!firstName || !lastName || !signupDate) {
    return next(new ErrorHandler('firstName, lastName and signupDate are required', 400));
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(signupDate)) {
    return next(new ErrorHandler('signupDate must be in format YYYY-MM-DD', 400));
  }

  const queueMonth = typeof req.body?.queueMonth === 'string' && req.body.queueMonth.trim()
    ? req.body.queueMonth.trim()
    : getCurrentMonthKey();
  if (!isValidMonthKey(queueMonth)) {
    return next(new ErrorHandler('queueMonth must be in format YYYY-MM', 400));
  }

  const startDate = typeof req.body?.startDate === 'string' ? req.body.startDate.trim() : '';
  if (startDate && !isValidDateKey(startDate)) {
    return next(new ErrorHandler('startDate must be in format YYYY-MM-DD', 400));
  }

  const isStarted = Boolean(startDate);

  let tariffTypeId = null;
  let tariffTypeLabel = '';
  if (req.body?.tariffTypeId) {
    const tariffType = await WaitlistTariffType.findOne({ _id: req.body.tariffTypeId, center: req.params.id });
    if (!tariffType) {
      return next(new ErrorHandler('tariffTypeId does not exist for this center', 400));
    }
    tariffTypeId = tariffType._id;
    tariffTypeLabel = tariffType.name;
  }

  const entry = await CenterWaitlistEntry.create({
    center: req.params.id,
    firstName,
    lastName,
    phone: typeof req.body?.phone === 'string' ? req.body.phone.trim() : '',
    email: typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '',
    tariffType: tariffTypeId,
    tariffTypeLabel,
    paidWaitlist: Boolean(req.body?.paidWaitlist),
    signupDate,
    queueMonth,
    startDate,
    startedMonth: isStarted ? monthFromDateKey(startDate) : '',
    status: isStarted ? 'started' : 'waiting',
    notes: typeof req.body?.notes === 'string' ? req.body.notes.trim() : '',
    createdBy: req.user?.id || null,
    updatedBy: req.user?.id || null,
  });

  const populated = await CenterWaitlistEntry.findById(entry._id).populate('tariffType', 'name price active');
  res.status(201).json({ success: true, entry: populated });
});

exports.updateCenterWaitlistEntry = catchAsyncErrors(async (req, res, next) => {
  const entry = await CenterWaitlistEntry.findOne({ _id: req.params.entryId, center: req.params.id });
  if (!entry) {
    return next(new ErrorHandler('Waitlist entry not found', 404));
  }

  if (req.body?.firstName !== undefined) {
    const value = String(req.body.firstName || '').trim();
    if (!value) return next(new ErrorHandler('firstName cannot be empty', 400));
    entry.firstName = value;
  }

  if (req.body?.lastName !== undefined) {
    const value = String(req.body.lastName || '').trim();
    if (!value) return next(new ErrorHandler('lastName cannot be empty', 400));
    entry.lastName = value;
  }

  if (req.body?.phone !== undefined) {
    entry.phone = String(req.body.phone || '').trim();
  }

  if (req.body?.email !== undefined) {
    entry.email = String(req.body.email || '').trim().toLowerCase();
  }

  if (req.body?.signupDate !== undefined) {
    const value = String(req.body.signupDate || '').trim();
    if (!isValidDateKey(value)) {
      return next(new ErrorHandler('signupDate must be in format YYYY-MM-DD', 400));
    }
    entry.signupDate = value;
  }

  if (req.body?.queueMonth !== undefined) {
    const value = String(req.body.queueMonth || '').trim();
    if (!isValidMonthKey(value)) {
      return next(new ErrorHandler('queueMonth must be in format YYYY-MM', 400));
    }
    entry.queueMonth = value;
  }

  if (req.body?.startDate !== undefined) {
    const value = String(req.body.startDate || '').trim();
    if (!value) {
      entry.startDate = '';
      entry.startedMonth = '';
      entry.status = 'waiting';
      if (!entry.queueMonth) {
        entry.queueMonth = getCurrentMonthKey();
      }
    } else {
      if (!isValidDateKey(value)) {
        return next(new ErrorHandler('startDate must be in format YYYY-MM-DD', 400));
      }
      entry.startDate = value;
      entry.startedMonth = monthFromDateKey(value);
      entry.status = 'started';
    }
  }

  if (req.body?.notes !== undefined) {
    entry.notes = String(req.body.notes || '').trim();
  }

  if (req.body?.paidWaitlist !== undefined) {
    entry.paidWaitlist = Boolean(req.body.paidWaitlist);
  }

  if (req.body?.tariffTypeId !== undefined) {
    if (!req.body.tariffTypeId) {
      entry.tariffType = null;
      entry.tariffTypeLabel = '';
    } else {
      const tariffType = await WaitlistTariffType.findOne({ _id: req.body.tariffTypeId, center: req.params.id });
      if (!tariffType) {
        return next(new ErrorHandler('tariffTypeId does not exist for this center', 400));
      }
      entry.tariffType = tariffType._id;
      entry.tariffTypeLabel = tariffType.name;
    }
  }

  entry.updatedBy = req.user?.id || null;
  await entry.save();

  const populated = await CenterWaitlistEntry.findById(entry._id).populate('tariffType', 'name price active');
  res.status(200).json({ success: true, entry: populated });
});

exports.deleteCenterWaitlistEntry = catchAsyncErrors(async (req, res, next) => {
  const deleted = await CenterWaitlistEntry.findOneAndDelete({ _id: req.params.entryId, center: req.params.id });
  if (!deleted) {
    return next(new ErrorHandler('Waitlist entry not found', 404));
  }

  res.status(200).json({ success: true, message: 'Waitlist entry deleted' });
});

exports.getCenterExtraIncentives = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const month = typeof req.query.month === 'string' ? req.query.month : '';
  const year = typeof req.query.year === 'string' ? req.query.year : '';
  const userId = typeof req.query.userId === 'string' ? req.query.userId : '';

  const filter = { center: req.params.id };
  const listScope = await _getMultiCenterScope(userId);
  if (listScope) filter.center = { $in: listScope.centerIds };
  if (month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return next(new ErrorHandler('month must be in format YYYY-MM', 400));
    }
    filter.month = month;
  } else if (year) {
    if (!/^\d{4}$/.test(year)) {
      return next(new ErrorHandler('year must be in format YYYY', 400));
    }
    filter.month = new RegExp(`^${year}-`);
  } else {
    return next(new ErrorHandler('Provide month (YYYY-MM) or year (YYYY)', 400));
  }

  if (userId) filter.user = userId;

  const incentives = await ExtraIncentive.find(filter)
    .populate('user', 'name email active')
    .populate('createdBy', 'name email')
    .populate('center', 'name')
    .sort({ month: -1, createdAt: -1 });

  res.status(200).json({
    success: true,
    incentives: incentives
      .filter((incentive) => Boolean(incentive.user))
      .map((incentive) => ({ ...incentive.toObject(), center: incentive.center?._id ?? incentive.center, centerName: incentive.center?.name })),
  });
});

exports.createCenterExtraIncentive = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { userId, month, concept, amount } = req.body;

  if (!userId || !month || !concept || amount === undefined) {
    return next(new ErrorHandler('userId, month, concept and amount are required', 400));
  }

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return next(new ErrorHandler('month must be in format YYYY-MM', 400));
  }

  const parsedAmount = Number(amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return next(new ErrorHandler('amount must be a number greater than 0', 400));
  }

  const assignment = await UserCenterRole.findOne({
    center: req.params.id,
    user: userId,
    active: true,
  });

  if (!assignment) {
    return next(new ErrorHandler('User is not assigned to this center', 400));
  }

  const createScope = await _getMultiCenterScope(userId);
  const targetCenterId = createScope?.primaryCenterId || req.params.id;

  const incentive = await ExtraIncentive.create({
    center: targetCenterId,
    user: userId,
    month,
    concept: String(concept).trim(),
    amount: Number(parsedAmount.toFixed(2)),
    createdBy: req.user.id,
  });

  const populated = await ExtraIncentive.findById(incentive._id)
    .populate('user', 'name email active')
    .populate('createdBy', 'name email');

  res.status(201).json({ success: true, incentive: populated });
});

// Un registro de nómina/incentivo de una persona con varios centros se puede
// borrar desde cualquiera de sus centros (se leen consolidados, así que el
// admin lo ve y debe poder actuar aunque el documento viva en el otro centro).
const _findDeletableByPerson = async (Model, docId, centerId) => {
  const doc = await Model.findById(docId);
  if (!doc) return null;
  if (String(doc.center) === String(centerId)) return doc;
  const scope = await _getMultiCenterScope(doc.user);
  if (scope && scope.centerIds.includes(String(centerId)) && scope.centerIds.includes(String(doc.center))) return doc;
  return null;
};

exports.deleteCenterExtraIncentive = catchAsyncErrors(async (req, res, next) => {
  const incentive = await _findDeletableByPerson(ExtraIncentive, req.params.incentiveId, req.params.id);
  if (!incentive) return next(new ErrorHandler('Extra incentive not found', 404));
  await ExtraIncentive.deleteOne({ _id: incentive._id });

  res.status(200).json({ success: true, message: 'Extra incentive deleted' });
});

exports.getCenterRecurringIncentiveRules = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const rules = await RecurringIncentiveRule.find({ center: req.params.id })
    .populate('user', 'name email active')
    .populate('createdBy', 'name email')
    .sort({ active: -1, createdAt: -1 });

  res.status(200).json({
    success: true,
    rules: rules.filter((rule) => Boolean(rule.user)),
  });
});

exports.createCenterRecurringIncentiveRule = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { userId, concept, amount, startMonth, endMonth, active } = req.body;

  if (!userId || !concept || amount === undefined || !startMonth) {
    return next(new ErrorHandler('userId, concept, amount and startMonth are required', 400));
  }

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth)) {
    return next(new ErrorHandler('startMonth must be in format YYYY-MM', 400));
  }
  if (endMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(endMonth)) {
    return next(new ErrorHandler('endMonth must be in format YYYY-MM', 400));
  }

  const parsedAmount = Number(amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return next(new ErrorHandler('amount must be a number greater than 0', 400));
  }

  const assignment = await UserCenterRole.findOne({
    center: req.params.id,
    user: userId,
    active: true,
  });
  if (!assignment) {
    return next(new ErrorHandler('User is not assigned to this center', 400));
  }

  const ruleScope = await _getMultiCenterScope(userId);
  const ruleTargetCenterId = ruleScope?.primaryCenterId || req.params.id;

  const rule = await RecurringIncentiveRule.create({
    center: ruleTargetCenterId,
    user: userId,
    concept: String(concept).trim(),
    amount: Number(parsedAmount.toFixed(2)),
    startMonth,
    endMonth: endMonth || undefined,
    active: active !== false,
    createdBy: req.user.id,
  });

  const populated = await RecurringIncentiveRule.findById(rule._id)
    .populate('user', 'name email active')
    .populate('createdBy', 'name email');

  res.status(201).json({ success: true, rule: populated });
});

exports.updateCenterRecurringIncentiveRule = catchAsyncErrors(async (req, res, next) => {
  const rule = await RecurringIncentiveRule.findOne({
    _id: req.params.ruleId,
    center: req.params.id,
  });
  if (!rule) return next(new ErrorHandler('Recurring incentive rule not found', 404));

  const { concept, amount, startMonth, endMonth, active } = req.body;

  if (concept !== undefined) rule.concept = String(concept).trim();
  if (amount !== undefined) {
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return next(new ErrorHandler('amount must be a number greater than 0', 400));
    }
    rule.amount = Number(parsed.toFixed(2));
  }
  if (startMonth !== undefined) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth)) {
      return next(new ErrorHandler('startMonth must be in format YYYY-MM', 400));
    }
    rule.startMonth = startMonth;
  }
  if (endMonth !== undefined) {
    if (endMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(endMonth)) {
      return next(new ErrorHandler('endMonth must be in format YYYY-MM', 400));
    }
    rule.endMonth = endMonth || undefined;
  }
  if (active !== undefined) rule.active = !!active;

  await rule.save();

  const populated = await RecurringIncentiveRule.findById(rule._id)
    .populate('user', 'name email active')
    .populate('createdBy', 'name email');

  res.status(200).json({ success: true, rule: populated });
});

exports.deleteCenterRecurringIncentiveRule = catchAsyncErrors(async (req, res, next) => {
  const deleted = await RecurringIncentiveRule.findOneAndDelete({
    _id: req.params.ruleId,
    center: req.params.id,
  });

  if (!deleted) return next(new ErrorHandler('Recurring incentive rule not found', 404));

  res.status(200).json({ success: true, message: 'Recurring incentive rule deleted' });
});

function monthInRange(month, startMonth, endMonth) {
  if (month < startMonth) return false;
  if (endMonth && month > endMonth) return false;
  return true;
}

function assertMonthFormat(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) {
    throw new ErrorHandler('month must be in format YYYY-MM', 400);
  }
}

function assertDateFormat(date) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date || '')) {
    throw new ErrorHandler('date must be in format YYYY-MM-DD', 400);
  }
}

function monthFromDate(date) {
  return String(date).slice(0, 7);
}

function addMonthsToMonthKey(month, delta) {
  const [year, monthIndex] = String(month).split('-').map(Number);
  if (!year || !monthIndex) return month;
  const date = new Date(year, monthIndex - 1 + Number(delta || 0), 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function splitAmountInCents(amount, parts) {
  const safeParts = Math.max(1, Number(parts || 1));
  const totalCents = Math.round(Number(amount || 0) * 100);
  const base = Math.floor(totalCents / safeParts);
  let remainder = totalCents - (base * safeParts);

  const cents = Array.from({ length: safeParts }, () => base);
  let idx = 0;
  while (remainder > 0) {
    cents[idx] += 1;
    remainder -= 1;
    idx = (idx + 1) % safeParts;
  }

  return cents.map((value) => Number((value / 100).toFixed(2)));
}

function buildWeightedDistribution(totalAmount, weightedTargets) {
  const total = Number(totalAmount || 0);
  if (!Number.isFinite(total) || total <= 0) return [];

  const candidates = (Array.isArray(weightedTargets) ? weightedTargets : [])
    .map((target) => ({
      centerId: String(target.centerId || ''),
      weight: Number(target.weight || 0),
    }))
    .filter((target) => Boolean(target.centerId));

  if (!candidates.length) return [];

  const totalWeight = candidates.reduce((acc, target) => acc + (target.weight > 0 ? target.weight : 0), 0);
  const normalized = totalWeight > 0
    ? candidates.map((target) => ({ ...target, ratio: target.weight / totalWeight }))
    : candidates.map((target) => ({ ...target, ratio: 1 / candidates.length }));

  const totalCents = Math.round(total * 100);
  const provisional = normalized.map((target) => {
    const exactCents = target.ratio * totalCents;
    const roundedCents = Math.floor(exactCents);
    return {
      centerId: target.centerId,
      roundedCents,
      remainder: exactCents - roundedCents,
    };
  });

  let assigned = provisional.reduce((acc, target) => acc + target.roundedCents, 0);
  let remaining = totalCents - assigned;

  provisional.sort((a, b) => b.remainder - a.remainder);
  let cursor = 0;
  while (remaining > 0 && provisional.length > 0) {
    provisional[cursor].roundedCents += 1;
    remaining -= 1;
    cursor = (cursor + 1) % provisional.length;
  }

  return provisional.map((target) => ({
    centerId: target.centerId,
    amount: Number((target.roundedCents / 100).toFixed(2)),
  }));
}

function getExpenseProrationKind({ concept, expenseType, entryType }) {
  if (entryType === 'income') return null;
  const haystack = `${String(concept || '')} ${String(expenseType || '')}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  if (/\btgss\b/.test(haystack) || /(\bcot\b|\bcot\.)/.test(haystack)) {
    return 'tgss';
  }
  // IVA, MOD 111 y en general cualquier gasto de tipo/categoría "Impuestos" se
  // prorratean igual: repartidos entre meses y ponderados por facturación o por
  // sueldos (la base la elige el usuario; MOD 111 sugiere sueldos).
  if (
    /\biva\b/.test(haystack)
    || /\bimpuestos?\b/.test(haystack)
    || /\b(mod|modelo)\s*\.?\s*111\b/.test(haystack)
  ) {
    return 'iva';
  }

  return null;
}

function isProratableExpenseEntry({ concept, expenseType, entryType }) {
  return Boolean(getExpenseProrationKind({ concept, expenseType, entryType }));
}

function getPreviousMonths(month, count = 3) {
  const safeCount = Math.max(1, Number(count || 1));
  const months = [];
  for (let idx = 1; idx <= safeCount; idx += 1) {
    months.push(addMonthsToMonthKey(month, -idx));
  }
  return months;
}

async function getCenterBillingWeights({ sourceCenterId, sourceMonth, monthsBack = 3 }) {
  const previousMonths = getPreviousMonths(sourceMonth, monthsBack);

  const [centers, incomeByCenter] = await Promise.all([
    Center.find({ active: { $ne: false } }).select('_id name').lean(),
    CenterExpense.aggregate([
      {
        $match: {
          month: { $in: previousMonths },
          entryType: 'income',
        },
      },
      {
        $group: {
          _id: '$center',
          totalIncome: { $sum: '$amount' },
        },
      },
    ]),
  ]);

  const centerMap = new Map((centers || []).map((center) => [String(center._id), center]));
  if (!centerMap.has(String(sourceCenterId))) {
    const sourceCenter = await Center.findById(sourceCenterId).select('_id name').lean();
    if (sourceCenter?._id) {
      centerMap.set(String(sourceCenter._id), sourceCenter);
    }
  }

  const incomeMap = new Map(
    (incomeByCenter || []).map((row) => [String(row._id), Number(row.totalIncome || 0)])
  );

  return Array.from(centerMap.entries()).map(([centerId, center]) => ({
    centerId,
    centerName: center?.name || 'Centro',
    weight: incomeMap.get(centerId) || 0,
  }));
}

// Pesos por sueldos. Por defecto mira los últimos `monthsBack` meses (3), igual
// que el reparto por facturación, para no depender de un mes puntual.
// Con monthsBack = 0 se usa solo el mes de origen (caso TGSS COT).
async function getCenterSalaryWeights({ sourceCenterId, sourceMonth, monthsBack = 3 }) {
  const salaryMonths = monthsBack > 0
    ? getPreviousMonths(sourceMonth, monthsBack)
    : [sourceMonth];

  const [centers, payrollRows, incentiveRows] = await Promise.all([
    Center.find({ active: { $ne: false } }).select('_id name').lean(),
    PayrollEntry.aggregate([
      {
        $match: {
          month: { $in: salaryMonths },
        },
      },
      {
        $group: {
          _id: '$center',
          totalSalary: { $sum: '$netSalary' },
        },
      },
    ]),
    ExtraIncentive.aggregate([
      {
        $match: {
          month: { $in: salaryMonths },
        },
      },
      {
        $group: {
          _id: '$center',
          totalIncentive: { $sum: '$amount' },
        },
      },
    ]),
  ]);

  const centerMap = new Map((centers || []).map((center) => [String(center._id), center]));
  if (!centerMap.has(String(sourceCenterId))) {
    const sourceCenter = await Center.findById(sourceCenterId).select('_id name').lean();
    if (sourceCenter?._id) {
      centerMap.set(String(sourceCenter._id), sourceCenter);
    }
  }

  const payrollMap = new Map((payrollRows || []).map((row) => [String(row._id), Number(row.totalSalary || 0)]));
  const incentiveMap = new Map((incentiveRows || []).map((row) => [String(row._id), Number(row.totalIncentive || 0)]));

  return Array.from(centerMap.entries()).map(([centerId, center]) => ({
    centerId,
    centerName: center?.name || 'Centro',
    weight: Number(((payrollMap.get(centerId) || 0) + (incentiveMap.get(centerId) || 0)).toFixed(2)),
  }));
}

async function buildExpenseProrationPlan({
  sourceCenterId,
  date,
  amount,
  monthsAhead = 3,
  redistributeAcrossCenters = true,
  prorationKind = 'iva',
  // 'billing' = reparto por facturación · 'salary' = reparto por sueldos.
  // TGSS siempre por sueldos; el resto (IVA, Impuestos, MOD 111) es elegible.
  weightBasis = null,
}) {
  const sourceMonth = monthFromDate(date);
  const isTgss = prorationKind === 'tgss';
  const effectiveWeightBasis = isTgss
    ? 'salary'
    : (weightBasis === 'salary' ? 'salary' : 'billing');
  const safeMonthsAhead = isTgss
    ? 1
    : Math.max(1, Math.min(24, Number(monthsAhead || 1)));
  const distributionMonths = isTgss
    ? [sourceMonth]
    : Array.from({ length: safeMonthsAhead }, (_, idx) => addMonthsToMonthKey(sourceMonth, idx));

  let weightedTargets = [{
    centerId: String(sourceCenterId),
    centerName: 'Centro actual',
    weight: 1,
  }];

  if (redistributeAcrossCenters) {
    weightedTargets = effectiveWeightBasis === 'salary'
      // TGSS COT corresponde a los sueldos de ese mes concreto; el resto
      // (MOD 111, impuestos) se pondera con los últimos 3 meses de sueldos.
      ? await getCenterSalaryWeights({ sourceCenterId, sourceMonth, monthsBack: isTgss ? 0 : 3 })
      : await getCenterBillingWeights({ sourceCenterId, sourceMonth, monthsBack: 3 });
  }

  const centerSplit = buildWeightedDistribution(amount, weightedTargets);
  const centerSplitMap = new Map(centerSplit.map((item) => [String(item.centerId), Number(item.amount || 0)]));

  const totalAmount = Number(Number(amount || 0).toFixed(2));
  const centerAllocations = weightedTargets
    .map((target) => {
      const centerAmount = centerSplitMap.get(String(target.centerId)) || 0;
      if (centerAmount <= 0) return null;

      const monthSplit = splitAmountInCents(centerAmount, distributionMonths.length);
      const months = distributionMonths.map((monthKey, idx) => ({
        month: monthKey,
        amount: Number(monthSplit[idx] || 0),
      }));

      return {
        centerId: String(target.centerId),
        centerName: target.centerName || 'Centro',
        billingWeight: Number(Number(target.weight || 0).toFixed(2)),
        weightPercentage: totalAmount > 0
          ? Number(((centerAmount / totalAmount) * 100).toFixed(2))
          : 0,
        totalAmount: Number(centerAmount.toFixed(2)),
        months,
      };
    })
    .filter(Boolean);

  return {
    prorationKind,
    weightBasis: effectiveWeightBasis,
    sourceMonth,
    distributionMonths,
    monthsAhead: safeMonthsAhead,
    redistributeAcrossCenters: Boolean(redistributeAcrossCenters),
    centerAllocations,
    totalAmount,
  };
}

async function createProratedExpenses({
  sourceCenterId,
  userId,
  date,
  concept,
  category,
  expenseType,
  amount,
  comment,
  paymentMethod,
  supplier,
  notes,
  monthsAhead,
  redistributeAcrossCenters,
  prorationKind,
  weightBasis = null,
}) {
  const plan = await buildExpenseProrationPlan({
    sourceCenterId,
    date,
    amount,
    monthsAhead,
    redistributeAcrossCenters,
    prorationKind,
    weightBasis,
  });

  // Si el reparto es por sueldos, se marca como tgss_weight aunque el origen
  // sea un impuesto (MOD 111), para reflejar la base real del prorrateo.
  const prorationMode = plan.weightBasis === 'salary' ? 'tgss_weight' : 'iva';
  const prorationGroupKey = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  const docsToInsert = [];
  for (const centerAllocation of plan.centerAllocations) {
    for (const monthAllocation of centerAllocation.months) {
      const monthAmount = Number(monthAllocation.amount || 0);
      if (monthAmount <= 0) continue;

      docsToInsert.push({
        center: centerAllocation.centerId,
        date: `${monthAllocation.month}-01`,
        month: monthAllocation.month,
        concept,
        category,
        expenseType,
        entryType: 'expense',
        incomeCategory: '',
        amount: monthAmount,
        comment,
        paymentMethod,
        supplier,
        notes,
        prorationMode,
        prorationGroupKey,
        recurringConcept: null,
        createdBy: userId,
        updatedBy: userId,
      });
    }
  }

  if (!docsToInsert.length) {
    return { expenses: [], plan };
  }

  const expenses = await CenterExpense.insertMany(docsToInsert);
  return { expenses, plan };
}

function normalizeExpenseType(value) {
  const normalized = String(value || '').trim();
  if (!normalized) return 'Otros';

  const lowered = normalized.toLowerCase();
  if (lowered === 'fixed' || lowered === 'gastos fijos' || lowered === 'gasto fijo') {
    return 'Gasto fijo';
  }
  if (lowered === 'sueldo' || lowered === 'sueldos' || lowered === 'payroll') {
    return 'Sueldos';
  }

  return normalized;
}

async function buildSalaryExpensesForMonth({ centerId, month }) {
  const [payrollEntries, incentives] = await Promise.all([
    PayrollEntry.find({ center: centerId, month })
      .populate('user', 'name email active')
      .sort({ createdAt: 1 }),
    ExtraIncentive.find({ center: centerId, month })
      .populate('user', 'name email active')
      .sort({ createdAt: 1 }),
  ]);

  const payrollByUser = new Map();
  for (const entry of payrollEntries.filter((record) => Boolean(record.user))) {
    const userId = String(entry.user._id);
    payrollByUser.set(userId, {
      entry,
      user: entry.user,
      amount: Number(entry.netSalary ?? entry.variableAmount ?? 0),
    });
  }

  const incentivesByUser = new Map();
  for (const incentive of incentives.filter((record) => Boolean(record.user))) {
    const userId = String(incentive.user._id);
    const current = incentivesByUser.get(userId) || {
      user: incentive.user,
      amount: 0,
      concepts: [],
    };
    current.amount += Number(incentive.amount || 0);
    if (incentive.concept) current.concepts.push(String(incentive.concept));
    incentivesByUser.set(userId, current);
  }

  const userIds = new Set([
    ...payrollByUser.keys(),
    ...incentivesByUser.keys(),
  ]);

  const rows = [];
  for (const userId of userIds) {
    const payroll = payrollByUser.get(userId);
    const incentive = incentivesByUser.get(userId);
    const user = payroll?.user || incentive?.user;
    if (!user) continue;

    const payrollAmount = Number(payroll?.amount || 0);
    const incentiveAmount = Number(incentive?.amount || 0);
    const totalAmount = payrollAmount + incentiveAmount;

    if (totalAmount <= 0) continue;

    const conceptParts = [];
    if (payrollAmount > 0) conceptParts.push('Sueldo');
    if (incentiveAmount > 0) conceptParts.push('Incentivos');

    rows.push({
      _id: `salary-${userId}-${month}`,
      sourceType: 'salary',
      payrollEntryId: payroll?.entry?._id || null,
      month,
      date: `${month}-01`,
      category: 'Sueldos',
      concept: `${conceptParts.join(' + ')} ${user.name}`.trim(),
      amount: Number(totalAmount.toFixed(2)),
      netSalary: Number(totalAmount.toFixed(2)),
      payrollAmount: Number(payrollAmount.toFixed(2)),
      incentiveAmount: Number(incentiveAmount.toFixed(2)),
      notes: payroll?.entry?.notes || '',
      user,
      createdAt: payroll?.entry?.createdAt,
    });
  }

  return rows.sort((a, b) => String(a.user?.name || '').localeCompare(String(b.user?.name || ''), 'es'));
}

async function syncRecurringExpensesForMonth({ centerId, month, userId }) {
  const recurringConcepts = await RecurringExpenseConcept.find({
    center: centerId,
    active: true,
  })
    .select('_id concept category expenseType comment paymentMethod supplier notes')
    .sort({ createdAt: 1 });

  if (!recurringConcepts.length) return;

  const recurringIds = recurringConcepts.map((concept) => concept._id);
  const alreadyCreated = await CenterExpense.find({
    center: centerId,
    month,
    recurringConcept: { $in: recurringIds },
  }).select('recurringConcept');

  const existingByRecurringId = new Set(alreadyCreated.map((item) => String(item.recurringConcept)));
  const missing = recurringConcepts.filter((concept) => !existingByRecurringId.has(String(concept._id)));

  if (!missing.length) return;

  await CenterExpense.insertMany(
    missing.map((concept) => ({
      center: centerId,
      date: `${month}-01`,
      month,
      concept: concept.concept,
      category: concept.category || 'General',
      expenseType: normalizeExpenseType(concept.expenseType),
      amount: 0,
      comment: concept.comment || '',
      paymentMethod: concept.paymentMethod || '',
      supplier: concept.supplier || '',
      notes: concept.notes || '',
      recurringConcept: concept._id,
      createdBy: userId,
      updatedBy: userId,
    }))
  );
}

function getWeekRangeFromDate(dateStr) {
  const start = getStartOfIsoWeek(dateStr);
  const end = addDaysLocal(start, 6);
  return {
    weekStart: formatLocalDateKey(start),
    weekEnd: formatLocalDateKey(end),
  };
}

function getSunday10LocalDateFromWeekStart(weekStart) {
  const start = startOfDayLocal(weekStart);
  const sunday = addDaysLocal(start, 6);
  sunday.setHours(10, 0, 0, 0);
  return sunday;
}

function parseDataUrlImage(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^data:(image\/(png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    throw new ErrorHandler('imageDataUrl must be a valid base64 data URL (png/jpeg/webp)', 400);
  }

  const mimeType = match[1];
  const base64Content = String(match[3] || '').replace(/\s+/g, '');
  const bytes = Buffer.byteLength(base64Content, 'base64');
  if (bytes <= 0) {
    throw new ErrorHandler('imageDataUrl has no content', 400);
  }
  if (bytes > 5 * 1024 * 1024) {
    throw new ErrorHandler('imageDataUrl exceeds max size of 5MB', 400);
  }

  return {
    normalizedDataUrl: `data:${mimeType};base64,${base64Content}`,
    mimeType,
  };
}

function buildExpensesSummary({ manualExpenses, salaryExpenses }) {
  const incomeEntries = manualExpenses.filter((i) => i.entryType === 'income');
  const expenseEntries = manualExpenses.filter((i) => i.entryType !== 'income');

  const incomeTotal = incomeEntries.reduce((total, item) => total + Number(item.amount || 0), 0);
  const manualExpenseTotal = expenseEntries.reduce((total, item) => total + Number(item.amount || 0), 0);
  const salaryTotal = salaryExpenses.reduce((total, item) => total + Number(item.amount || 0), 0);
  const totalExpenses = manualExpenseTotal + salaryTotal;
  const manualTotal = manualExpenseTotal; // kept for backwards compat (only expense entries)
  const total = totalExpenses;
  const profit = incomeTotal - totalExpenses;

  const byCategoryMap = new Map();
  for (const item of expenseEntries) {
    const category = item.category || 'General';
    const current = byCategoryMap.get(category) || { category, amount: 0, count: 0 };
    current.amount += Number(item.amount || 0);
    current.count += 1;
    byCategoryMap.set(category, current);
  }

  const byCategory = Array.from(byCategoryMap.values())
    .map((row) => ({
      ...row,
      percentage: manualTotal > 0 ? Number(((row.amount / manualTotal) * 100).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  const byTypeMap = new Map();
  for (const item of expenseEntries) {
    const type = normalizeExpenseType(item.expenseType);
    const current = byTypeMap.get(type) || { type, amount: 0, count: 0 };
    current.amount += Number(item.amount || 0);
    current.count += 1;
    byTypeMap.set(type, current);
  }
  if (salaryTotal > 0) {
    // SUMA (no sobrescribe): si además hay gastos manuales tipados "Sueldos",
    // antes se perdían al machacar la entrada del mapa.
    const currentSalary = byTypeMap.get('Sueldos') || { type: 'Sueldos', amount: 0, count: 0 };
    byTypeMap.set('Sueldos', {
      type: 'Sueldos',
      amount: currentSalary.amount + salaryTotal,
      count: currentSalary.count + salaryExpenses.length,
    });
  }

  const byType = Array.from(byTypeMap.values())
    .map((row) => ({
      ...row,
      percentage: total > 0 ? Number(((row.amount / total) * 100).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  const byIncomeCategoryMap = new Map();
  for (const item of incomeEntries) {
    const cat = item.incomeCategory || item.category || 'Ingreso';
    const existing = byIncomeCategoryMap.get(cat) || { category: cat, amount: 0, count: 0, items: new Map() };
    existing.amount += Number(item.amount || 0);
    existing.count += 1;
    const itemName = item.incomeItem || null;
    if (itemName) {
      const itemEntry = existing.items.get(itemName) || { item: itemName, amount: 0, count: 0 };
      itemEntry.amount += Number(item.amount || 0);
      itemEntry.count += 1;
      existing.items.set(itemName, itemEntry);
    }
    byIncomeCategoryMap.set(cat, existing);
  }
  const byIncomeCategory = Array.from(byIncomeCategoryMap.values())
    .map((row) => ({
      category: row.category,
      amount: Number(row.amount.toFixed(2)),
      count: row.count,
      percentage: incomeTotal > 0 ? Number(((row.amount / incomeTotal) * 100).toFixed(2)) : 0,
      items: Array.from(row.items.values()).map((it) => ({
        ...it,
        amount: Number(it.amount.toFixed(2)),
        percentage: row.amount > 0 ? Number(((it.amount / row.amount) * 100).toFixed(2)) : 0,
      })).sort((a, b) => b.amount - a.amount),
    }))
    .sort((a, b) => b.amount - a.amount);

  return {
    manualTotal: Number(manualTotal.toFixed(2)),
    salaryTotal: Number(salaryTotal.toFixed(2)),
    total: Number(total.toFixed(2)),
    incomeTotal: Number(incomeTotal.toFixed(2)),
    incomeCount: incomeEntries.length,
    profit: Number(profit.toFixed(2)),
    manualCount: expenseEntries.length,
    salaryCount: salaryExpenses.length,
    averageManualExpense: expenseEntries.length > 0 ? Number((manualTotal / expenseEntries.length).toFixed(2)) : 0,
    byCategory,
    byType,
    byIncomeCategory,
  };
}

function normalizeIncomeAmount(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : NaN;
  }

  const raw = String(value || '').trim();
  if (!raw) return NaN;
  const normalized = raw
    .replace(/"/g, '')
    .replace(/€/g, '')
    .replace(/\s+/g, '')
    .replace(/\./g, '')
    .replace(',', '.');
  return Number(normalized);
}

function parseSpanishDateToIso(value) {
  const text = String(value || '').trim();
  if (!text) return null;

  const directMatch = text.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (directMatch) {
    const [, dd, mm, yyyy] = directMatch;
    return `${yyyy}-${mm}-${dd}`;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }

  return null;
}

function inferIncomePaymentMethod(statusValue) {
  const text = String(statusValue || '').toLowerCase();
  return text.includes('efectivo') ? 'Efectivo' : 'Banco';
}

function inferIncomeCategory(conceptValue) {
  const concept = String(conceptValue || '').trim();
  const normalized = concept
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const tariffMatch = normalized.match(/\b(starter|iron|silver|gold|premium|unlimited|basic)\b/i);
  if (tariffMatch) {
    return `Tarifa - ${String(tariffMatch[1] || '').toUpperCase()}`;
  }

  if (normalized.includes('clases/mes') || normalized.includes('tarifa')) {
    return 'Tarifa - Otras';
  }

  if (normalized.includes('camiseta') || normalized.includes('sudadera') || normalized.includes('merch')) {
    return 'Merchandising';
  }

  if (normalized.includes('credito extra') || normalized.includes('credito')) {
    return 'Credito extra';
  }

  return 'Otros ingresos';
}

exports.applyRecurringIncentivesForMonth = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { month } = req.body;
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return next(new ErrorHandler('month is required in format YYYY-MM', 400));
  }

  const rules = await RecurringIncentiveRule.find({ center: req.params.id, active: true });
  const applicable = rules.filter((rule) => monthInRange(month, rule.startMonth, rule.endMonth));

  let createdCount = 0;
  for (const rule of applicable) {
    const exists = await ExtraIncentive.findOne({
      center: req.params.id,
      user: rule.user,
      month,
      concept: rule.concept,
      amount: rule.amount,
    });
    if (exists) continue;

    await ExtraIncentive.create({
      center: req.params.id,
      user: rule.user,
      month,
      concept: rule.concept,
      amount: rule.amount,
      createdBy: req.user.id,
    });
    createdCount += 1;
  }

  res.status(200).json({ success: true, createdCount, totalRules: applicable.length });
});

exports.getCenterPayroll = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const filter = { center: req.params.id };
  if (typeof req.query.userId === 'string' && req.query.userId) {
    filter.user = req.query.userId;
    const payrollScope = await _getMultiCenterScope(req.query.userId);
    if (payrollScope) filter.center = { $in: payrollScope.centerIds };
  }
  if (typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year)) {
    filter.month = new RegExp(`^${req.query.year}-`);
  }

  const entries = await PayrollEntry.find(filter)
    .populate('user', 'name email active')
    .populate('createdBy', 'name email')
    .populate('center', 'name')
    .sort({ month: 1, createdAt: -1 });

  const safeEntries = entries
    .filter((entry) => Boolean(entry.user))
    .map((entry) => ({ ...entry.toObject(), center: entry.center?._id ?? entry.center, centerName: entry.center?.name }));
  const totalsByUser = {};
  for (const entry of safeEntries) {
    const userId = entry.user._id.toString();
    const gross = Number(entry.grossSalary ?? entry.baseAmount ?? 0);
    const net = Number(entry.netSalary ?? entry.variableAmount ?? 0);
    const total = gross + net;
    if (!totalsByUser[userId]) {
      totalsByUser[userId] = { userId, userName: entry.user.name, total: 0, count: 0 };
    }
    totalsByUser[userId].total += total;
    totalsByUser[userId].count += 1;
  }

  res.status(200).json({
    success: true,
    entries: safeEntries,
    totalsByUser: Object.values(totalsByUser).sort((a, b) => b.total - a.total),
  });
});

exports.upsertCenterPayrollEntry = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { userId, month, grossSalary, netSalary, baseAmount, variableAmount, notes } = req.body;
  const hasGross = grossSalary !== undefined || baseAmount !== undefined;
  if (!userId || !month || !hasGross) {
    return next(new ErrorHandler('userId, month and grossSalary are required', 400));
  }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return next(new ErrorHandler('month must be in format YYYY-MM', 400));
  }

  const parsedGross = Number(grossSalary ?? baseAmount);
  const parsedNet = netSalary === undefined
    ? (variableAmount === undefined ? parsedGross : Number(variableAmount))
    : Number(netSalary);

  if (!Number.isFinite(parsedGross) || parsedGross < 0) {
    return next(new ErrorHandler('grossSalary must be a valid number >= 0', 400));
  }
  if (!Number.isFinite(parsedNet) || parsedNet < 0) {
    return next(new ErrorHandler('netSalary must be a valid number >= 0', 400));
  }

  // Quien está de baja admite nóminas hasta el mes de su baja (para cerrar su último sueldo)
  const assignment = await UserCenterRole.findOne({
    center: req.params.id,
    user: userId,
    $or: [{ active: true }, { endDate: { $gte: new Date(`${month}-01T00:00:00.000Z`) } }],
  });
  if (!assignment) {
    return next(new ErrorHandler('User is not assigned to this center', 400));
  }

  // Con varios centros la nómina vive en el principal y nunca se duplica el mes:
  // si ya existe en cualquiera de sus centros se actualiza ese documento.
  const payrollScope = await _getMultiCenterScope(userId);
  let payrollTargetCenterId = req.params.id;
  let payrollQuery = { center: req.params.id, user: userId, month };
  if (payrollScope) {
    if (payrollScope.primaryCenterId) payrollTargetCenterId = payrollScope.primaryCenterId;
    const existingEntry = await PayrollEntry.findOne({ user: userId, month, center: { $in: payrollScope.centerIds } })
      .select('_id center');
    if (existingEntry) {
      payrollQuery = { _id: existingEntry._id };
      payrollTargetCenterId = existingEntry.center;
    } else {
      payrollQuery = { center: payrollTargetCenterId, user: userId, month };
    }
  }

  const entry = await PayrollEntry.findOneAndUpdate(
    payrollQuery,
    {
      center: payrollTargetCenterId,
      user: userId,
      month,
      grossSalary: Number(parsedGross.toFixed(2)),
      netSalary: Number(parsedNet.toFixed(2)),
      // Keep legacy fields synchronized
      baseAmount: Number(parsedGross.toFixed(2)),
      variableAmount: Number(parsedNet.toFixed(2)),
      notes: notes ? String(notes).trim() : undefined,
      createdBy: req.user.id,
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  )
    .populate('user', 'name email active')
    .populate('createdBy', 'name email');

  res.status(200).json({ success: true, entry });
});

exports.deleteCenterPayrollEntry = catchAsyncErrors(async (req, res, next) => {
  const deleted = await _findDeletableByPerson(PayrollEntry, req.params.entryId, req.params.id);
  if (!deleted) return next(new ErrorHandler('Payroll entry not found', 404));
  await PayrollEntry.deleteOne({ _id: deleted._id });

  res.status(200).json({ success: true, message: 'Payroll entry deleted' });
});

// ─── Bolsa de horas extra ───────────────────────────────────────────────────

const formatSignedMinutesLabel = (minutes) => {
  const value = Math.round(minutes || 0);
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${formatMinutesForLabel(value)}`;
};

const deriveSettlementDecision = ({ generatedMinutes, paidMinutes }) => {
  const banked = generatedMinutes - paidMinutes;
  if (paidMinutes > 0 && banked > 0) return 'mixed';
  if (paidMinutes > 0) return 'paid';
  if (generatedMinutes < 0) return 'debt';
  return 'banked';
};

// El saldo de la bolsa vive en la asignación de coach del trabajador en el centro.
const findCoachAssignment = async (centerId, userId) => {
  const coachRole = await Role.findOne({ name: 'coach' });
  if (!coachRole) throw new ErrorHandler('Coach role not found', 404);
  return UserCenterRole.findOne({
    center: centerId,
    user: userId,
    role: coachRole._id,
    $or: [{ active: true }, { endDate: { $ne: null } }], // la bolsa de quien está de baja se puede liquidar
  });
};

// Saldo real de la bolsa de un trabajador multicentro: el principal más lo que haya
// quedado en las demás asignaciones (p. ej. deuda liquidada en otro centro antes de
// marcar el principal). Así nunca se pierde un saldo por estar en otra asignación.
const _loadOvertimeBankState = async (assignment, bankScope) => {
  const others = bankScope && bankScope.centerIds.length > 1
    ? await UserCenterRole.find({
      _id: { $ne: assignment._id },
      user: assignment.user,
      role: assignment.role,
      center: { $in: bankScope.centerIds },
    })
    : [];
  const leftovers = others.filter((a) => Math.round(Number(a.overtimeBankMinutes || 0)) !== 0);
  const balanceMinutes = Math.round(Number(assignment.overtimeBankMinutes || 0))
    + leftovers.reduce((sum, a) => sum + Math.round(Number(a.overtimeBankMinutes || 0)), 0);
  const lastSettledMonth = [assignment, ...others]
    .map((a) => a.overtimeBankUpdatedMonth)
    .filter(Boolean)
    .sort()
    .pop() || null;
  return { balanceMinutes, lastSettledMonth, leftovers };
};

exports.getCenterOvertimeBank = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { userId } = req.query;
  if (!userId) return next(new ErrorHandler('userId query param is required', 400));
  const month = typeof req.query.month === 'string' && req.query.month
    ? req.query.month
    : new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return next(new ErrorHandler('month must be in format YYYY-MM', 400));
  }

  const assignment = await findCoachAssignment(req.params.id, userId);
  if (!assignment) return next(new ErrorHandler('User is not assigned to this center as coach', 400));

  const bankScope = (await _buildUserCenterScopes([userId])).get(String(userId));
  if (bankScope && bankScope.centerIds.length > 1 && bankScope.primaryCenterId !== String(req.params.id)) {
    return next(new ErrorHandler('Las horas extra de este trabajador se gestionan en su centro principal', 400));
  }

  const { balanceMinutes, lastSettledMonth } = await _loadOvertimeBankState(assignment, bankScope);

  // Neto real del mes seleccionado (desde fichajes), con signo.
  const { summaries } = await gatherMonthlyOvertimeSummaries({ centerId: req.params.id, month, userId });
  const summary = summaries[0] || null;
  const generatedMinutes = summary ? Math.round(Number(summary.totalDeltaMinutes || 0)) : 0;

  const existing = await OvertimeSettlement.findOne({ center: req.params.id, user: userId, month });
  const historyCenters = bankScope && bankScope.centerIds.length > 1 ? bankScope.centerIds : [req.params.id];
  const historyDocs = await OvertimeSettlement.find({ center: { $in: historyCenters }, user: userId })
    .populate('createdBy', 'name email')
    .populate('center', 'name')
    .sort({ month: 1 });
  const history = historyDocs.map((h) => ({ ...h.toObject(), center: h.center?._id ?? h.center, centerName: h.center?.name }));

  let status;
  let canSettle = false;
  let canUndo = false;
  if (existing) {
    status = 'settled';
    canUndo = lastSettledMonth === month; // solo la última liquidación es reversible
  } else if (lastSettledMonth && month <= lastSettledMonth) {
    status = 'locked_past'; // hay un mes posterior ya liquidado; este quedó fuera de la cadena
  } else {
    status = 'pending';
    canSettle = true;
  }

  // Proyección de cómo quedaría si se liquidase ahora con el saldo actual.
  const projectedAvailableMinutes = balanceMinutes + generatedMinutes;
  const payableMinutes = Math.max(0, projectedAvailableMinutes);
  const amortizedMinutes = balanceMinutes < 0 && generatedMinutes > 0
    ? Math.min(generatedMinutes, -balanceMinutes)
    : 0;

  res.status(200).json({
    success: true,
    month,
    balanceMinutes,
    balanceLabel: formatSignedMinutesLabel(balanceMinutes),
    lastSettledMonth,
    generatedMinutes,
    generatedLabel: formatSignedMinutesLabel(generatedMinutes),
    workedLabel: summary?.totalWorkedLabel || '0h 0m',
    theoreticalLabel: summary?.totalTheoreticalLabel || '0h 0m',
    configurationMissing: summary ? Boolean(summary.configurationMissing) : true,
    projectedAvailableMinutes,
    payableMinutes,
    payableLabel: formatMinutesForLabel(payableMinutes),
    amortizedMinutes,
    amortizedLabel: formatMinutesForLabel(amortizedMinutes),
    status,
    canSettle,
    canUndo,
    settlement: existing || null,
    history,
  });
});

exports.settleCenterOvertimeMonth = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { userId, month, paidMinutes, notes } = req.body || {};
  if (!userId || !month) return next(new ErrorHandler('userId and month are required', 400));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return next(new ErrorHandler('month must be in format YYYY-MM', 400));
  }

  const assignment = await findCoachAssignment(req.params.id, userId);
  if (!assignment) return next(new ErrorHandler('User is not assigned to this center as coach', 400));

  const bankScope = (await _buildUserCenterScopes([userId])).get(String(userId));
  if (bankScope && bankScope.centerIds.length > 1 && bankScope.primaryCenterId !== String(req.params.id)) {
    return next(new ErrorHandler('Las horas extra de este trabajador se gestionan en su centro principal', 400));
  }

  const existing = await OvertimeSettlement.findOne({ center: req.params.id, user: userId, month });
  if (existing) return next(new ErrorHandler('Este mes ya está liquidado', 409));

  const bankState = await _loadOvertimeBankState(assignment, bankScope);
  const { lastSettledMonth } = bankState;
  if (lastSettledMonth && month <= lastSettledMonth) {
    return next(new ErrorHandler('Las liquidaciones deben hacerse en orden cronológico; ya hay un mes posterior o igual liquidado', 400));
  }

  const { summaries } = await gatherMonthlyOvertimeSummaries({ centerId: req.params.id, month, userId });
  const summary = summaries[0] || null;
  const generatedMinutes = summary ? Math.round(Number(summary.totalDeltaMinutes || 0)) : 0;

  const balanceBeforeMinutes = bankState.balanceMinutes;
  const available = balanceBeforeMinutes + generatedMinutes;
  const maxPayable = Math.max(0, available);

  const parsedPaid = Math.round(Number(paidMinutes ?? 0));
  if (!Number.isFinite(parsedPaid) || parsedPaid < 0) {
    return next(new ErrorHandler('paidMinutes must be a number >= 0', 400));
  }
  if (parsedPaid > maxPayable) {
    return next(new ErrorHandler(`No puedes pagar más de ${formatMinutesForLabel(maxPayable)} este mes`, 400));
  }

  const balanceAfterMinutes = balanceBeforeMinutes + generatedMinutes - parsedPaid;
  const amortizedMinutes = balanceBeforeMinutes < 0 && generatedMinutes > 0
    ? Math.min(generatedMinutes, -balanceBeforeMinutes)
    : 0;
  const bankedMinutes = generatedMinutes - parsedPaid;
  const decision = deriveSettlementDecision({ generatedMinutes, paidMinutes: parsedPaid });

  const created = await OvertimeSettlement.create({
    center: req.params.id,
    user: userId,
    month,
    generatedMinutes,
    balanceBeforeMinutes,
    amortizedMinutes,
    paidMinutes: parsedPaid,
    bankedMinutes,
    balanceAfterMinutes,
    decision,
    notes: notes ? String(notes).trim() : undefined,
    createdBy: req.user.id,
  });

  assignment.overtimeBankMinutes = balanceAfterMinutes;
  assignment.overtimeBankUpdatedMonth = month;
  await assignment.save();
  // El saldo de las otras asignaciones ya va incluido en balanceBefore: pasa al principal.
  await Promise.all(bankState.leftovers.map((a) => {
    a.overtimeBankMinutes = 0;
    return a.save();
  }));

  await created.populate('createdBy', 'name email');

  res.status(201).json({
    success: true,
    settlement: created,
    balanceMinutes: balanceAfterMinutes,
    balanceLabel: formatSignedMinutesLabel(balanceAfterMinutes),
  });
});

exports.undoCenterOvertimeSettlement = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const settlement = await OvertimeSettlement.findOne({ _id: req.params.settlementId, center: req.params.id });
  if (!settlement) return next(new ErrorHandler('Liquidación no encontrada', 404));

  // Solo se puede deshacer la última liquidación del trabajador (LIFO) para no
  // romper la cadena de saldos.
  const laterExists = await OvertimeSettlement.exists({
    center: req.params.id,
    user: settlement.user,
    month: { $gt: settlement.month },
  });
  if (laterExists) {
    return next(new ErrorHandler('Solo puedes deshacer la última liquidación; deshaz primero las posteriores', 400));
  }

  const assignment = await findCoachAssignment(req.params.id, settlement.user);
  // El mes liquidado inmediatamente anterior pasa a ser el nuevo "último".
  const previous = await OvertimeSettlement.findOne({
    center: req.params.id,
    user: settlement.user,
    month: { $lt: settlement.month },
  }).sort({ month: -1 });

  if (assignment) {
    assignment.overtimeBankMinutes = settlement.balanceBeforeMinutes;
    assignment.overtimeBankUpdatedMonth = previous ? previous.month : null;
    await assignment.save();
  }

  await settlement.deleteOne();

  res.status(200).json({
    success: true,
    message: 'Liquidación deshecha',
    balanceMinutes: settlement.balanceBeforeMinutes,
    balanceLabel: formatSignedMinutesLabel(settlement.balanceBeforeMinutes),
  });
});

exports.getCenterExpensesSummary = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const month = typeof req.query.month === 'string' && req.query.month
    ? req.query.month
    : new Date().toISOString().slice(0, 7);
  assertMonthFormat(month);

  await syncRecurringExpensesForMonth({
    centerId: req.params.id,
    month,
    userId: req.user.id,
  });

  const [manualExpenses, salaryExpenses] = await Promise.all([
    CenterExpense.find({ center: req.params.id, month })
      .populate('createdBy', 'name email')
      .populate('updatedBy', 'name email')
      .populate('recurringConcept', 'concept category expenseType active')
      .sort({ date: 1, createdAt: 1 }),
    buildSalaryExpensesForMonth({ centerId: req.params.id, month }),
  ]);
  const visibleManualExpenses = withoutInvestment(manualExpenses, wantsInvestmentExcluded(req.query));

  const summary = buildExpensesSummary({
    manualExpenses: visibleManualExpenses,
    salaryExpenses,
  });

  res.status(200).json({
    success: true,
    month,
    summary,
    manualExpenses: visibleManualExpenses,
    salaryExpenses,
  });
});

exports.previewCenterExpenseProration = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const {
    date,
    concept,
    expenseType,
    amount,
    entryType,
    prorationOptions,
  } = req.body || {};

  assertDateFormat(date);

  const parsedAmount = Number(amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return next(new ErrorHandler('amount must be a number greater than 0', 400));
  }

  const normalizedConcept = String(concept || '').trim();
  const normalizedExpenseType = normalizeExpenseType(expenseType);
  const normalizedEntryType = entryType === 'income' ? 'income' : 'expense';

  const prorationKind = getExpenseProrationKind({
    concept: normalizedConcept,
    expenseType: normalizedExpenseType,
    entryType: normalizedEntryType,
  });
  const eligible = Boolean(prorationKind);

  if (!eligible) {
    return res.status(200).json({
      success: true,
      eligible: false,
      reason: 'Este concepto no admite prorrateo (solo IVA o TGSS COT).',
    });
  }

  const requestedMonthsAhead = Number(prorationOptions?.monthsAhead);
  const monthsAhead = prorationKind === 'tgss'
    ? 1
    : (Number.isFinite(requestedMonthsAhead)
      ? Math.max(1, Math.min(24, Math.trunc(requestedMonthsAhead)))
      : 3);
  const redistributeAcrossCenters = prorationKind === 'tgss'
    ? true
    : (prorationOptions?.redistributeAcrossCenters !== false);

  const plan = await buildExpenseProrationPlan({
    sourceCenterId: req.params.id,
    date,
    amount: Number(parsedAmount.toFixed(2)),
    monthsAhead,
    redistributeAcrossCenters,
    prorationKind,
    weightBasis: prorationOptions?.weightBasis,
  });

  res.status(200).json({
    success: true,
    eligible: true,
    plan,
  });
});

exports.createCenterExpense = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const {
    date,
    concept,
    category,
    expenseType,
    amount,
    comment,
    paymentMethod,
    supplier,
    notes,
    recurringConceptId,
    entryType,
    incomeCategory,
    prorationOptions,
  } = req.body;

  assertDateFormat(date);
  if (!concept || !String(concept).trim()) {
    return next(new ErrorHandler('concept is required', 400));
  }

  const parsedAmount = Number(amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
    return next(new ErrorHandler('amount must be a number greater than or equal to 0', 400));
  }

  const normalizedConcept = String(concept).trim();
  const normalizedCategory = String(category || 'General').trim() || 'General';
  const normalizedExpenseType = normalizeExpenseType(expenseType);
  const normalizedEntryType = entryType === 'income' ? 'income' : 'expense';
  const normalizedComment = comment ? String(comment).trim() : '';
  const normalizedPaymentMethod = paymentMethod ? String(paymentMethod).trim() : '';
  const normalizedSupplier = supplier ? String(supplier).trim() : '';
  const normalizedNotes = notes ? String(notes).trim() : '';

  const prorationKind = getExpenseProrationKind({
    concept: normalizedConcept,
    expenseType: normalizedExpenseType,
    entryType: normalizedEntryType,
  });
  const proratable = Boolean(prorationKind);

  const shouldProrate = proratable
    && parsedAmount > 0
    && !recurringConceptId
    && (prorationOptions?.enabled !== false);

  if (shouldProrate) {
    const requestedMonthsAhead = Number(prorationOptions?.monthsAhead);
    const monthsAhead = prorationKind === 'tgss'
      ? 1
      : (Number.isFinite(requestedMonthsAhead)
        ? Math.max(1, Math.min(24, Math.trunc(requestedMonthsAhead)))
        : 3);
    const redistributeAcrossCenters = prorationKind === 'tgss'
      ? true
      : (prorationOptions?.redistributeAcrossCenters !== false);

    const { expenses: createdExpenses, plan } = await createProratedExpenses({
      sourceCenterId: req.params.id,
      userId: req.user.id,
      date,
      concept: normalizedConcept,
      category: normalizedCategory,
      expenseType: normalizedExpenseType,
      amount: Number(parsedAmount.toFixed(2)),
      comment: normalizedComment,
      paymentMethod: normalizedPaymentMethod,
      supplier: normalizedSupplier,
      notes: normalizedNotes,
      monthsAhead,
      redistributeAcrossCenters,
      prorationKind,
      weightBasis: prorationOptions?.weightBasis,
    });

    const createdIds = createdExpenses.map((expense) => expense._id);
    const populatedExpenses = await CenterExpense.find({ _id: { $in: createdIds } })
      .populate('createdBy', 'name email')
      .populate('updatedBy', 'name email')
      .populate('recurringConcept', 'concept category expenseType active')
      .sort({ center: 1, month: 1, date: 1, createdAt: 1 });

    const primaryExpense = populatedExpenses.find((expense) => String(expense.center) === String(req.params.id))
      || populatedExpenses[0]
      || null;

    return res.status(201).json({
      success: true,
      expense: primaryExpense,
      expenses: populatedExpenses,
      vatProrated: true,
      prorated: true,
      prorationPlan: plan,
      createdCount: populatedExpenses.length,
    });
  }

  let recurringConcept = null;
  if (recurringConceptId) {
    recurringConcept = await RecurringExpenseConcept.findOne({
      _id: recurringConceptId,
      center: req.params.id,
    }).select('_id');
    if (!recurringConcept) {
      return next(new ErrorHandler('Recurring concept not found for this center', 404));
    }
  }

  const expense = await CenterExpense.create({
    center: req.params.id,
    date,
    month: monthFromDate(date),
    concept: normalizedConcept,
    category: normalizedCategory,
    expenseType: normalizedExpenseType,
    entryType: normalizedEntryType,
    incomeCategory: incomeCategory ? String(incomeCategory).trim() : '',
    amount: Number(parsedAmount.toFixed(2)),
    comment: normalizedComment,
    paymentMethod: normalizedPaymentMethod,
    supplier: normalizedSupplier,
    notes: normalizedNotes,
    prorationMode: 'none',
    prorationGroupKey: '',
    recurringConcept: recurringConcept ? recurringConcept._id : null,
    createdBy: req.user.id,
    updatedBy: req.user.id,
  });

  const populated = await CenterExpense.findById(expense._id)
    .populate('createdBy', 'name email')
    .populate('updatedBy', 'name email')
    .populate('recurringConcept', 'concept category expenseType active');

  res.status(201).json({ success: true, expense: populated });
});

exports.updateCenterExpense = catchAsyncErrors(async (req, res, next) => {
  const expense = await CenterExpense.findOne({
    _id: req.params.expenseId,
    center: req.params.id,
  });
  if (!expense) return next(new ErrorHandler('Expense not found', 404));

  const { date, concept, category, expenseType, amount, comment, paymentMethod, supplier, notes, entryType, incomeCategory } = req.body;

  if (date !== undefined) {
    assertDateFormat(date);
    expense.date = date;
    expense.month = monthFromDate(date);
  }
  if (concept !== undefined) {
    const normalizedConcept = String(concept).trim();
    if (!normalizedConcept) return next(new ErrorHandler('concept cannot be empty', 400));
    expense.concept = normalizedConcept;
  }
  if (category !== undefined) {
    expense.category = String(category || 'General').trim() || 'General';
  }
  if (expenseType !== undefined) {
    expense.expenseType = normalizeExpenseType(expenseType);
  }
  if (entryType !== undefined) {
    expense.entryType = entryType === 'income' ? 'income' : 'expense';
  }
  if (incomeCategory !== undefined) {
    expense.incomeCategory = String(incomeCategory || '').trim();
  }
  if (amount !== undefined) {
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      return next(new ErrorHandler('amount must be a number greater than or equal to 0', 400));
    }
    expense.amount = Number(parsedAmount.toFixed(2));
  }
  if (comment !== undefined) expense.comment = String(comment || '').trim();
  if (paymentMethod !== undefined) expense.paymentMethod = String(paymentMethod || '').trim();
  if (supplier !== undefined) expense.supplier = String(supplier || '').trim();
  if (notes !== undefined) expense.notes = String(notes || '').trim();
  expense.updatedBy = req.user.id;

  await expense.save();

  const populated = await CenterExpense.findById(expense._id)
    .populate('createdBy', 'name email')
    .populate('updatedBy', 'name email')
    .populate('recurringConcept', 'concept category expenseType active');

  res.status(200).json({ success: true, expense: populated });
});

exports.importCenterIncomeCsv = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id name');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (!rows.length) {
    return next(new ErrorHandler('rows array is required', 400));
  }
  if (rows.length > 5000) {
    return next(new ErrorHandler('Too many rows. Maximum 5000 per import', 400));
  }

  // Load configured tariff groups for this center once
  const tariffGroups = await CenterTariffGroup.find({ center: req.params.id, active: true }).lean();

  // Build a flat lookup list: [{groupName, itemName, tokens}]
  const catalogEntries = [];
  for (const group of tariffGroups) {
    for (const item of (group.items || [])) {
      if (!item.active) continue;
      const terms = [item.name, ...(item.aliases || [])].filter(Boolean);
      const tokens = terms.map((t) =>
        t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ' ').trim()
      );
      catalogEntries.push({ groupName: group.name, itemName: item.name, tokens });
    }
  }

  function matchConcept(conceptRaw) {
    if (!catalogEntries.length) return { groupName: 'Otros ingresos', itemName: null };

    const normalized = conceptRaw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, ' ')
      .trim();

    let bestMatch = null;
    let bestLen = 0;

    for (const entry of catalogEntries) {
      for (const token of entry.tokens) {
        if (!token) continue;
        // Check if token appears as a word/substring in the concept
        if (normalized === token || normalized.includes(token)) {
          if (token.length > bestLen) {
            bestLen = token.length;
            bestMatch = entry;
          }
        }
      }
    }

    if (bestMatch) return { groupName: bestMatch.groupName, itemName: bestMatch.itemName };

    // Fallback to hardcoded rules when catalog is empty or nothing matched
    return { groupName: inferIncomeCategory(conceptRaw), itemName: null };
  }

  let createdCount = 0;
  let skippedCount = 0;
  let invalidCount = 0;
  const created = [];

  for (const row of rows) {
    const concept = String(row?.concept || '').trim();
    const parsedAmount = normalizeIncomeAmount(row?.amount);
    const isoDate = parseSpanishDateToIso(row?.date || row?.status || row?.statusRaw) || new Date().toISOString().slice(0, 10);

    if (!concept || !Number.isFinite(parsedAmount) || parsedAmount < 0 || !isValidDateKey(isoDate)) {
      invalidCount += 1;
      continue;
    }

    const amount = Number(parsedAmount.toFixed(2));
    const paymentMethod = inferIncomePaymentMethod(row?.status || row?.statusRaw || row?.paymentMethod);
    const { groupName: incomeCategory, itemName: incomeItem } = matchConcept(concept);

    const memberNameForDupe = row?.memberName ? String(row.memberName).trim() : '';
    const duplicate = await CenterExpense.findOne({
      center: req.params.id,
      date: isoDate,
      concept,
      amount,
      entryType: 'income',
      paymentMethod,
      comment: memberNameForDupe,
    }).select('_id');

    if (duplicate) {
      skippedCount += 1;
      continue;
    }

    const expense = await CenterExpense.create({
      center: req.params.id,
      date: isoDate,
      month: monthFromDate(isoDate),
      concept,
      category: 'Ingreso',
      expenseType: 'Ingreso',
      entryType: 'income',
      incomeCategory,
      incomeItem: incomeItem || '',
      amount,
      paymentMethod,
      supplier: row?.owner ? String(row.owner).trim() : '',
      comment: row?.memberName ? String(row.memberName).trim() : '',
      notes: row?.sourceLine ? String(row.sourceLine).trim().slice(0, 400) : '',
      createdBy: req.user.id,
      updatedBy: req.user.id,
    });

    created.push(expense);
    createdCount += 1;
  }

  const byIncomeCategoryMap = new Map();
  for (const row of created) {
    const category = row.incomeCategory || 'Otros ingresos';
    const current = byIncomeCategoryMap.get(category) || { category, amount: 0, count: 0 };
    current.amount += Number(row.amount || 0);
    current.count += 1;
    byIncomeCategoryMap.set(category, current);
  }

  const byIncomeCategory = Array.from(byIncomeCategoryMap.values())
    .map((row) => ({
      ...row,
      amount: Number(row.amount.toFixed(2)),
    }))
    .sort((a, b) => b.amount - a.amount);

  res.status(200).json({
    success: true,
    createdCount,
    skippedCount,
    invalidCount,
    totalProcessed: rows.length,
    byIncomeCategory,
  });
});

exports.deleteCenterExpense = catchAsyncErrors(async (req, res, next) => {
  const expense = await CenterExpense.findOne({
    _id: req.params.expenseId,
    center: req.params.id,
  });

  if (!expense) return next(new ErrorHandler('Expense not found', 404));

  const shouldDeleteRecurring = String(req.query.deleteRecurringConcept || '').toLowerCase() === 'true';
  let deletedFutureMonthsCount = 0;
  if (shouldDeleteRecurring && expense.recurringConcept) {
    await RecurringExpenseConcept.findOneAndUpdate(
      { _id: expense.recurringConcept, center: req.params.id },
      { active: false, updatedBy: req.user.id },
      { new: true }
    );

    const deleteFutureResult = await CenterExpense.deleteMany({
      center: req.params.id,
      recurringConcept: expense.recurringConcept,
      month: { $gt: expense.month },
    });
    deletedFutureMonthsCount = Number(deleteFutureResult?.deletedCount || 0);
  }

  await CenterExpense.findByIdAndDelete(expense._id);

  res.status(200).json({
    success: true,
    message:
      shouldDeleteRecurring && expense.recurringConcept
        ? `Expense deleted. Removed ${deletedFutureMonthsCount} linked entries from future months.`
        : 'Expense deleted',
  });
});

exports.getCenterWeeklyPlanning = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id name type active');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const date = typeof req.query.date === 'string' && req.query.date
    ? req.query.date
    : formatLocalDateKey(new Date());
  assertDateFormat(date);

  const { weekStart, weekEnd } = getWeekRangeFromDate(date);

  const planning = await WeeklyPlanning.findOne({
    center: req.params.id,
    weekStart,
  })
    .populate('uploadedBy', 'name email')
    .sort({ createdAt: -1 });

  const message = planning ? buildPlanningMessage(weekStart) : null;

  res.status(200).json({
    success: true,
    weekStart,
    weekEnd,
    planning,
    whatsappPreview: planning
      ? {
        message,
        scheduledFor: planning.scheduledFor,
        sentAt: planning.sentAt,
        lastSendError: planning.lastSendError || '',
      }
      : null,
  });
});

exports.createCenterWeeklyPlanning = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id name type active');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { date, imageDataUrl } = req.body;
  assertDateFormat(date);

  const sourceDate = new Date(`${date}T12:00:00`);
  if (sourceDate.getDay() !== 4) {
    return next(new ErrorHandler('Weekly planning upload is only enabled on Thursdays', 400));
  }

  const { normalizedDataUrl, mimeType } = parseDataUrlImage(imageDataUrl);
  const { weekStart, weekEnd } = getWeekRangeFromDate(date);

  const planning = await WeeklyPlanning.create({
    center: req.params.id,
    weekStart,
    weekEnd,
    imageDataUrl: normalizedDataUrl,
    imageMimeType: mimeType,
    uploadedBy: req.user.id,
    scheduledFor: getSunday10LocalDateFromWeekStart(weekStart),
    sentAt: null,
    sendAttempts: 0,
    lastSendError: '',
  });

  const populated = await WeeklyPlanning.findById(planning._id)
    .populate('uploadedBy', 'name email');

  res.status(201).json({ success: true, planning: populated });
});

exports.getCenterDashboardReview = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const month = typeof req.query.month === 'string' && req.query.month
    ? req.query.month
    : new Date().toISOString().slice(0, 7);

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return next(new ErrorHandler('month must be in format YYYY-MM', 400));
  }

  const review = await CenterDashboardReview.findOne({
    center: req.params.id,
    month,
  }).populate('updatedBy', 'name email');

  let normalizedSections = [];

  if (review) {
    normalizedSections = normalizeDashboardReviewSections(review.sections);
  } else {
    // If there's no review for the requested month, inherit structure from latest previous month.
    // This keeps subapartado changes for future months, while preserving historical months untouched.
    const previousReview = await CenterDashboardReview.findOne({
      center: req.params.id,
      month: { $lt: month },
    })
      .sort({ month: -1 })
      .select('sections')
      .lean();

    if (previousReview?.sections?.length) {
      normalizedSections = resetDashboardReviewProgress(
        normalizeDashboardReviewSections(previousReview.sections)
      );
    } else {
      normalizedSections = buildDefaultDashboardReviewSections();
    }
  }

  const monthIndex = Number(month.split('-')[1]) - 1;
  const year = Number(month.split('-')[0]);
  const objectivesMap = await getCenterKpiObjectivesMap(req.params.id, year);

  const kpiAuto = await computeDashboardKpiAutoEvaluation({
    centerId: req.params.id,
    month,
  });
  const onlineObjectives = getDashboardOnlineObjectives(objectivesMap, monthIndex);

  normalizedSections = applyDashboardKpiAutoEvaluation(normalizedSections, kpiAuto);
  normalizedSections = evaluateDashboardOnlineItems(normalizedSections, onlineObjectives);

  const monthNumber = monthIndex + 1;
  const eventosObjective = readObjectiveMonthlyValue(objectivesMap, 'eventos_anio', 0);
  const eventosYTD = await computeSectionRecurrenciaYearToDate(
    req.params.id,
    year,
    month,
    normalizedSections,
    'eventos'
  );
  normalizedSections = applySectionRecurrenciaEvaluation(
    normalizedSections,
    'eventos',
    eventosYTD,
    eventosObjective,
    monthNumber
  );

  const promocionesObjectiveRaw = readObjectiveMonthlyValue(objectivesMap, 'promociones_anio', 0);
  const promocionesObjective = promocionesObjectiveRaw ?? 3;
  const promocionesYTD = await computeSectionRecurrenciaYearToDate(
    req.params.id,
    year,
    month,
    normalizedSections,
    'promociones'
  );
  normalizedSections = applySectionRecurrenciaEvaluation(
    normalizedSections,
    'promociones',
    promocionesYTD,
    promocionesObjective,
    monthNumber
  );

  const inversionObjective = readObjectiveMonthlyValue(objectivesMap, 'inversion_anual', 0);
  const inversionYTD = await computeInstalacionesInvestmentYearToDate(req.params.id, month);
  normalizedSections = applyInstalacionesAutoEvaluation(normalizedSections, {
    investmentYTD: inversionYTD,
    investmentObjective: inversionObjective,
    monthNumber,
  });
  const classReviewObjective = readObjectiveMonthlyValue(objectivesMap, 'nota_revision_clases', monthIndex);
  const dashboardReviewObjective = readObjectiveMonthlyValue(objectivesMap, 'nota_cuadro_mandos', monthIndex);
  const dashboardSummary = computeDashboardReviewSummary(normalizedSections, monthNumber, {
    classReviewObjective,
  });

  res.status(200).json({
    success: true,
    month,
    kpiAuto,
    onlineObjectives,
    eventosYTD,
    eventosObjective,
    promocionesYTD,
    promocionesObjective,
    inversionYTD,
    inversionObjective,
    dashboardReviewObjective,
    dashboardSummary,
    review: {
      center: req.params.id,
      month,
      sections: normalizedSections,
      updatedBy: review?.updatedBy || null,
      updatedAt: review?.updatedAt || null,
    },
  });
});

exports.upsertCenterDashboardReview = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const month = typeof req.body.month === 'string' ? req.body.month : '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return next(new ErrorHandler('month is required in format YYYY-MM', 400));
  }

  let sections = normalizeDashboardReviewSections(req.body.sections);

  const monthIndex = Number(month.split('-')[1]) - 1;
  const year = Number(month.split('-')[0]);
  const objectivesMap = await getCenterKpiObjectivesMap(req.params.id, year);
  const onlineObjectives = getDashboardOnlineObjectives(objectivesMap, monthIndex);

  sections = evaluateDashboardOnlineItems(sections, onlineObjectives);

  const monthNumber = monthIndex + 1;
  const eventosObjective = readObjectiveMonthlyValue(objectivesMap, 'eventos_anio', 0);
  const eventosYTD = await computeSectionRecurrenciaYearToDate(
    req.params.id,
    year,
    month,
    sections,
    'eventos'
  );
  sections = applySectionRecurrenciaEvaluation(
    sections,
    'eventos',
    eventosYTD,
    eventosObjective,
    monthNumber
  );

  const promocionesObjectiveRaw = readObjectiveMonthlyValue(objectivesMap, 'promociones_anio', 0);
  const promocionesObjective = promocionesObjectiveRaw ?? 3;
  const promocionesYTD = await computeSectionRecurrenciaYearToDate(
    req.params.id,
    year,
    month,
    sections,
    'promociones'
  );
  sections = applySectionRecurrenciaEvaluation(
    sections,
    'promociones',
    promocionesYTD,
    promocionesObjective,
    monthNumber
  );

  const inversionObjective = readObjectiveMonthlyValue(objectivesMap, 'inversion_anual', 0);
  const inversionYTD = await computeInstalacionesInvestmentYearToDate(req.params.id, month);
  sections = applyInstalacionesAutoEvaluation(sections, {
    investmentYTD: inversionYTD,
    investmentObjective: inversionObjective,
    monthNumber,
  });
  const classReviewObjective = readObjectiveMonthlyValue(objectivesMap, 'nota_revision_clases', monthIndex);
  const dashboardReviewObjective = readObjectiveMonthlyValue(objectivesMap, 'nota_cuadro_mandos', monthIndex);
  const dashboardSummary = computeDashboardReviewSummary(sections, monthNumber, {
    classReviewObjective,
  });

  const review = await CenterDashboardReview.findOneAndUpdate(
    { center: req.params.id, month },
    {
      $set: {
        sections,
        updatedBy: req.user.id,
      },
      $setOnInsert: {
        createdBy: req.user.id,
      },
    },
    {
      new: true,
      upsert: true,
      setDefaultsOnInsert: true,
    }
  ).populate('updatedBy', 'name email');

  res.status(200).json({
    success: true,
    dashboardReviewObjective,
    dashboardSummary,
    review: {
      center: req.params.id,
      month,
      sections: normalizeDashboardReviewSections(review.sections),
      updatedBy: review.updatedBy || null,
      updatedAt: review.updatedAt || null,
    },
  });
});

// ─── SHIFT DEFINITIONS ──────────────────────────────────────────────────────

// Get shift definitions for a center
exports.getCenterShifts = catchAsyncErrors(async (req, res, next) => {
  const shifts = await Shift.find({ center: req.params.id }).sort('startTime');
  res.status(200).json({ success: true, shifts });
});

// Create a shift definition
exports.createShift = catchAsyncErrors(async (req, res, next) => {
  const { name, startTime, endTime } = req.body;

  if (!name || !startTime || !endTime) {
    return next(new ErrorHandler('name, startTime and endTime are required', 400));
  }

  const shift = await Shift.create({ center: req.params.id, name, startTime, endTime });
  res.status(201).json({ success: true, shift });
});

// Update a shift definition
exports.updateShift = catchAsyncErrors(async (req, res, next) => {
  const shift = await Shift.findOne({ _id: req.params.shiftId, center: req.params.id });
  if (!shift) return next(new ErrorHandler('Shift not found', 404));

  const { name, startTime, endTime, active } = req.body;
  if (name) shift.name = name;
  if (startTime) shift.startTime = startTime;
  if (endTime) shift.endTime = endTime;
  if (active !== undefined) shift.active = active;

  await shift.save();
  res.status(200).json({ success: true, shift });
});

// Delete a shift definition
exports.deleteShift = catchAsyncErrors(async (req, res, next) => {
  const shift = await Shift.findOne({ _id: req.params.shiftId, center: req.params.id });
  if (!shift) return next(new ErrorHandler('Shift not found', 404));

  await Shift.findByIdAndDelete(shift._id);
  res.status(200).json({ success: true, message: 'Shift deleted' });
});

// ─── WORKER SHIFT ASSIGNMENTS ────────────────────────────────────────────────

// Get worker-shift assignments for a center (with optional date range)
exports.getWorkerShifts = catchAsyncErrors(async (req, res, next) => {
  const filter = { center: req.params.id };

  if (req.query.date) {
    const d = new Date(req.query.date);
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    filter.date = { $gte: start, $lt: end };
  } else if (req.query.from || req.query.to) {
    filter.date = {};
    if (req.query.from) filter.date.$gte = new Date(req.query.from);
    if (req.query.to) filter.date.$lte = new Date(req.query.to);
  }

  const workerShifts = await WorkerShift.find(filter)
    .populate('user', 'name email')
    .populate('shift', 'name startTime endTime')
    .sort('date');

  res.status(200).json({
    success: true,
    workerShifts: workerShifts.filter((item) => item.user && item.shift),
  });
});

// Assign a worker to a shift on a date
exports.assignWorkerShift = catchAsyncErrors(async (req, res, next) => {
  const { userId, shiftId, date } = req.body;

  if (!userId || !shiftId || !date) {
    return next(new ErrorHandler('userId, shiftId and date are required', 400));
  }

  const shift = await Shift.findOne({ _id: shiftId, center: req.params.id });
  if (!shift) return next(new ErrorHandler('Shift not found for this center', 404));

  const dateOnly = new Date(new Date(date).toISOString().split('T')[0]);

  const existing = await WorkerShift.findOne({
    user: userId,
    center: req.params.id,
    shift: shiftId,
    date: dateOnly,
  });
  if (existing) return next(new ErrorHandler('Worker already assigned to this shift on that date', 400));

  const ws = await WorkerShift.create({
    user: userId,
    center: req.params.id,
    shift: shiftId,
    date: dateOnly,
  });

  const populated = await ws.populate([
    { path: 'user', select: 'name email' },
    { path: 'shift', select: 'name startTime endTime' },
  ]);

  res.status(201).json({ success: true, workerShift: populated });
});

// Remove a worker shift assignment
exports.deleteWorkerShift = catchAsyncErrors(async (req, res, next) => {
  const ws = await WorkerShift.findOne({ _id: req.params.wsId, center: req.params.id });
  if (!ws) return next(new ErrorHandler('Assignment not found', 404));

  await WorkerShift.findByIdAndDelete(ws._id);
  res.status(200).json({ success: true, message: 'Assignment removed' });
});

// ─── CHECKLIST REVIEW (admin) ────────────────────────────────────────────────

// Get all checklists for a center (admin overview)
exports.getCenterChecklists = catchAsyncErrors(async (req, res, next) => {
  const filter = { center: req.params.id };

  if (req.query.date) {
    const d = new Date(req.query.date);
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    filter.date = { $gte: start, $lt: end };
  } else if (req.query.from && req.query.to) {
    const startRaw = new Date(req.query.from);
    const endRaw = new Date(req.query.to);
    const start = new Date(startRaw.getFullYear(), startRaw.getMonth(), startRaw.getDate());
    const end = new Date(endRaw.getFullYear(), endRaw.getMonth(), endRaw.getDate());
    end.setDate(end.getDate() + 1);
    filter.date = { $gte: start, $lt: end };
  }

  if (req.query.status) filter.status = req.query.status;
  if (req.query.type) filter.type = req.query.type;

  const checklists = await Checklist.find(filter)
    .populate('assignedUser', 'name email')
    .populate('items.doneBy', 'name email')
    .sort('-date');

  res.status(200).json({ success: true, checklists });
});

async function _getRoleNameInCenter(userId, centerId) {
  const assignment = await UserCenterRole.findOne({
    user: userId,
    center: centerId,
    active: true,
  }).populate('role', 'name');

  return assignment?.role?.name || null;
}

function _canManageVacationRequests(roleName, globalRole) {
  return globalRole === 'admin' || roleName === 'admin' || roleName === 'encargado';
}

function _normalizeVacationAttributionYear(rawYear, fallbackDate) {
  const fallback = _startOfDay(fallbackDate).getFullYear();
  if (rawYear === undefined || rawYear === null || rawYear === '') {
    return fallback;
  }

  const parsed = Number(rawYear);
  if (!Number.isInteger(parsed) || parsed < 2000 || parsed > 2100) {
    throw new ErrorHandler('attributedYear must be an integer between 2000 and 2100', 400);
  }

  return parsed;
}

const VACATION_POLICY = {
  MIN_NOTICE_DAYS_OUTSIDE_SEASON: 30,
  SHORT_PERIOD_MAX_PER_YEAR: 3,
  SHORT_PERIOD_THRESHOLD_DAYS: 7,
  SUMMER_START_MONTH: 6,
  SUMMER_END_MONTH: 8,
  CHRISTMAS_START_DAY_DEC: 22,
  CHRISTMAS_END_DAY_JAN: 7,
};

function _isInsideSummerPeriod(date) {
  const month = _startOfDay(date).getMonth() + 1;
  return month >= VACATION_POLICY.SUMMER_START_MONTH && month <= VACATION_POLICY.SUMMER_END_MONTH;
}

function _isInsideChristmasPeriod(date) {
  const dayDate = _startOfDay(date);
  const month = dayDate.getMonth() + 1;
  const day = dayDate.getDate();
  return (
    (month === 12 && day >= VACATION_POLICY.CHRISTMAS_START_DAY_DEC)
    || (month === 1 && day <= VACATION_POLICY.CHRISTMAS_END_DAY_JAN)
  );
}

function _rangeEveryDayPasses(start, end, predicate) {
  let current = _startOfDay(start);
  const limit = _startOfDay(end);
  while (current <= limit) {
    if (!predicate(current)) return false;
    current.setDate(current.getDate() + 1);
  }
  return true;
}

function _rangeIncludesSeptember(start, end) {
  let current = _startOfDay(start);
  const limit = _startOfDay(end);
  while (current <= limit) {
    if ((current.getMonth() + 1) === 9) return true;
    current.setDate(current.getDate() + 1);
  }
  return false;
}

async function _getShortVacationPeriodCountForYear(centerId, userId, attributedYear, ignoreRequestId = null) {
  const filters = {
    center: centerId,
    user: userId,
    attributedYear,
    status: { $in: ['pending', 'approved'] },
  };

  if (ignoreRequestId) {
    filters._id = { $ne: ignoreRequestId };
  }

  const existingRequests = await VacationRequest.find(filters).select('startDate endDate');
  return existingRequests.reduce((count, request) => {
    const days = Math.floor((
      _startOfDay(request.endDate).getTime() - _startOfDay(request.startDate).getTime()
    ) / (24 * 60 * 60 * 1000)) + 1;
    return days < VACATION_POLICY.SHORT_PERIOD_THRESHOLD_DAYS ? count + 1 : count;
  }, 0);
}

async function _assertVacationPolicyRules(
  centerId,
  userId,
  start,
  end,
  attributedYear,
  ignoreRequestId = null,
  options = {}
) {
  const {
    skipSeptemberRule = false,
    skipNoticeOutsideSeasonRule = false,
    skipSummerLengthRules = false,
    skipShortPeriodLimitRule = false,
    // Fecha desde la que se mide la antelación. Al revisar una solicitud debe
    // ser la fecha en que se pidió: si no, aprobarla tarde la convertía en
    // "sin antelación" y el botón Aprobar fallaba aunque se pidiera meses antes.
    noticeReferenceDate = null,
  } = options;
  const violations = [];
  const days = Math.floor((_startOfDay(end).getTime() - _startOfDay(start).getTime()) / (24 * 60 * 60 * 1000)) + 1;

  if (!skipSeptemberRule && _rangeIncludesSeptember(start, end)) {
    violations.push('No se permiten vacaciones en septiembre.');
  }

  const entirelyInSummer = _rangeEveryDayPasses(start, end, _isInsideSummerPeriod);
  const entirelyInChristmas = _rangeEveryDayPasses(start, end, _isInsideChristmasPeriod);

  if (!skipNoticeOutsideSeasonRule && !entirelyInSummer && !entirelyInChristmas) {
    const today = _startOfDay(noticeReferenceDate ? new Date(noticeReferenceDate) : new Date());
    const minAllowedStart = _startOfDay(today);
    minAllowedStart.setDate(minAllowedStart.getDate() + VACATION_POLICY.MIN_NOTICE_DAYS_OUTSIDE_SEASON);
    if (_startOfDay(start) < minAllowedStart) {
      violations.push('Fuera de verano y Navidad, debes solicitar con al menos 1 mes de antelación.');
    }
  }

  if (entirelyInChristmas && days > 7) {
    violations.push('En Navidad, el máximo permitido es 1 semana consecutiva.');
  }

  if (!skipSummerLengthRules && entirelyInSummer) {
    if (days < 7) {
      violations.push('En verano, el mínimo obligatorio es 1 semana consecutiva.');
    }
    if (days > 14) {
      violations.push('En verano, el máximo permitido es 2 semanas consecutivas.');
    }
  }

  if (!skipShortPeriodLimitRule && days < VACATION_POLICY.SHORT_PERIOD_THRESHOLD_DAYS) {
    const shortPeriodsUsed = await _getShortVacationPeriodCountForYear(
      centerId,
      userId,
      attributedYear,
      ignoreRequestId
    );
    if (shortPeriodsUsed >= VACATION_POLICY.SHORT_PERIOD_MAX_PER_YEAR) {
      violations.push('Máximo permitido de 3 turnos anuales vacacionales inferiores a 7 días.');
    }
  }

  if (violations.length > 0) {
    throw new ErrorHandler(`Esta solicitud incumple las siguientes normas:\n- ${violations.join('\n- ')}`, 400);
  }
}

async function _assertVacationConflictRules(centerId, userId, start, end, ignoreRequestId = null, options = {}) {
  const { skipBlockedUserOverlapRule = false } = options;
  if (skipBlockedUserOverlapRule) return;

  const rules = await VacationConflictRule.find({
    center: centerId,
    blockedUser: userId,
    active: true,
  });

  if (rules.length === 0) return;

  const primaryUserIds = rules.map((rule) => rule.primaryUser);
  const overlapping = await VacationRequest.find({
    center: centerId,
    _id: ignoreRequestId ? { $ne: ignoreRequestId } : { $exists: true },
    user: { $in: primaryUserIds },
    status: 'approved',
    startDate: { $lte: end },
    endDate: { $gte: start },
  }).populate('user', 'name');

  if (overlapping.length > 0) {
    const conflictingUsers = [...new Set(overlapping.map((request) => request.user?.name).filter(Boolean))];
    throw new ErrorHandler(
      `No se puede aprobar o solicitar porque coincide con vacaciones aprobadas de ${conflictingUsers.join(', ')}`,
      400
    );
  }
}

async function _buildWorkingDaySetForUser(centerId, userId, from, to, ignoreVacationRequestId = null) {
  const fromDate = startOfDayLocal(from);
  const toDate = startOfDayLocal(to);

  const [patterns, rawOverrides] = await Promise.all([
    ShiftPattern.find({
      center: centerId,
      user: userId,
      active: true,
    })
      .populate('user', 'name email')
      .populate('shift', 'name startTime endTime'),
    ShiftOverride.find({
      center: centerId,
      user: userId,
      date: { $gte: fromDate, $lte: toDate },
    }).populate('user', 'name email'),
  ]);

  const overrides = ignoreVacationRequestId
    ? rawOverrides.filter((override) => (
        override.reasonType !== 'vacation'
        || String(override.vacationRequest || '') !== String(ignoreVacationRequestId)
      ))
    : rawOverrides;

  const occurrences = applyOverrides(
    computeOccurrences(patterns.filter(hasResolvedUser), fromDate, toDate),
    overrides.filter(hasResolvedUser)
  );

  const workingDays = new Set();
  for (const occurrence of occurrences) {
    if (!occurrence.isOff) {
      workingDays.add(occurrence.date);
    }
  }

  return workingDays;
}

async function _assertVacationRangeAlignedWithWorkCycle(centerId, userId, start, end, ignoreVacationRequestId = null) {
  const startDate = startOfDayLocal(start);
  const endDate = startOfDayLocal(end);
  const dayBeforeStart = addDaysLocal(startDate, -1);
  const dayAfterEnd = addDaysLocal(endDate, 1);

  const workingDays = await _buildWorkingDaySetForUser(
    centerId,
    userId,
    dayBeforeStart,
    dayAfterEnd,
    ignoreVacationRequestId
  );

  // If the worker has no planned shifts in this validation window,
  // do not block manual/admin vacation creation on cycle-alignment rules.
  if (workingDays.size === 0) {
    return;
  }

  const startKey = formatLocalDateKey(startDate);
  const dayAfterKey = formatLocalDateKey(dayAfterEnd);

  if (!workingDays.has(startKey)) {
    throw new ErrorHandler(
      'Las vacaciones deben empezar el primer día en el que la persona tendría turno de trabajo',
      400
    );
  }

  if (!workingDays.has(dayAfterKey)) {
    throw new ErrorHandler(
      'La fecha fin debe ser el último día antes de volver a trabajar (el día siguiente debe tener turno)',
      400
    );
  }
}

// Las vacaciones son de la persona, no del centro: se marcan en todos sus centros
// para que no le quede un turno vivo en otro centro esos días.
async function _syncApprovedVacationOverrides(centerId, request) {
  await ShiftOverride.deleteMany({
    user: request.user,
    vacationRequest: request._id,
  });

  const otherAssignments = await UserCenterRole.find({
    user: request.user,
    center: { $ne: centerId },
    active: true,
  }).select('center');
  const centerIds = [String(centerId), ...new Set(otherAssignments.map((a) => String(a.center)))];

  let current = new Date(_startOfDay(request.startDate));
  const end = _startOfDay(request.endDate);

  while (current <= end) {
    const dateOnly = _startOfDay(current);
    for (const targetCenterId of centerIds) await ShiftOverride.findOneAndUpdate(
      { center: targetCenterId, user: request.user, date: dateOnly },
      {
        center: targetCenterId,
        user: request.user,
        vacationRequest: request._id,
        date: dateOnly,
        label: 'Vacaciones',
        startTime: undefined,
        endTime: undefined,
        isOff: true,
        reasonType: 'vacation',
        notes: request.reason,
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    current.setDate(current.getDate() + 1);
  }
}

// Las solicitudes aprobadas antes de que _syncApprovedVacationOverrides marcase todos los
// centros solo tienen las vacaciones en el centro donde se pidieron. Aquí se rellenan los
// días que falten en los demás centros activos del trabajador (sin pisar nada existente).
// Solo desde noviembre de 2026: los meses anteriores pueden estar ya cerrados en nómina.
const CROSS_CENTER_VACATION_FROM = new Date('2026-11-01T00:00:00.000Z');

async function _fillCrossCenterVacationOverrides(centerId = null) {
  const assignmentFilter = { active: true };
  if (centerId) assignmentFilter.center = centerId;
  const assignments = await UserCenterRole.find(assignmentFilter).select('user center');
  const centersByUser = new Map();
  for (const assignment of assignments) {
    const key = String(assignment.user);
    if (!centersByUser.has(key)) centersByUser.set(key, new Set());
    centersByUser.get(key).add(String(assignment.center));
  }
  if (centersByUser.size === 0) return 0;

  const requests = await VacationRequest.find({
    user: { $in: [...centersByUser.keys()] },
    status: 'approved',
    endDate: { $gte: CROSS_CENTER_VACATION_FROM },
  });

  let created = 0;
  for (const request of requests) {
    const targetCenters = [...centersByUser.get(String(request.user))]
      .filter((targetCenterId) => targetCenterId !== String(request.center));
    for (const targetCenterId of targetCenters) {
      let current = new Date(_startOfDay(request.startDate));
      const end = _startOfDay(request.endDate);
      while (current <= end) {
        const dateOnly = _startOfDay(current);
        const result = await ShiftOverride.updateOne(
          { center: targetCenterId, user: request.user, date: dateOnly },
          {
            $setOnInsert: {
              center: targetCenterId,
              user: request.user,
              vacationRequest: request._id,
              date: dateOnly,
              label: 'Vacaciones',
              isOff: true,
              reasonType: 'vacation',
              notes: request.reason,
            },
          },
          { upsert: true }
        );
        created += result.upsertedCount || 0;
        current.setDate(current.getDate() + 1);
      }
    }
  }
  return created;
}

exports._fillCrossCenterVacationOverrides = _fillCrossCenterVacationOverrides;

async function _backfillVacationRequestsFromOverrides(centerId, reviewedByUserId = null) {
  const overrides = await ShiftOverride.find({
    center: centerId,
    reasonType: 'vacation',
  })
    .sort({ user: 1, date: 1 })
    .select('_id user date notes vacationRequest');

  if (overrides.length === 0) return;

  const existingRequests = await VacationRequest.find({
    center: centerId,
    status: { $in: ['pending', 'approved'] },
  })
    .sort({ startDate: 1 })
    .select('_id user startDate endDate attributedYear');

  const normalizeYearOps = [];
  for (const request of existingRequests) {
    if (!Number.isInteger(request.attributedYear)) {
      normalizeYearOps.push({
        updateOne: {
          filter: { _id: request._id },
          update: { $set: { attributedYear: _startOfDay(request.startDate).getFullYear() } },
        },
      });
      request.attributedYear = _startOfDay(request.startDate).getFullYear();
    }
  }

  if (normalizeYearOps.length > 0) {
    await VacationRequest.bulkWrite(normalizeYearOps);
  }

  const requestsById = new Map();
  const requestsByUser = new Map();

  for (const request of existingRequests) {
    const requestId = String(request._id);
    const userId = String(request.user);
    requestsById.set(requestId, request);
    const userRequests = requestsByUser.get(userId) || [];
    userRequests.push(request);
    requestsByUser.set(userId, userRequests);
  }

  // Copias de vacaciones pedidas en otro centro del trabajador: ya tienen su solicitud.
  const unknownRequestIds = [...new Set(overrides
    .map((o) => (o.vacationRequest ? String(o.vacationRequest) : null))
    .filter((id) => id && !requestsById.has(id)))];
  const foreignRequestIds = new Set(unknownRequestIds.length > 0
    ? (await VacationRequest.find({ _id: { $in: unknownRequestIds }, status: { $in: ['pending', 'approved'] } }).select('_id'))
      .map((r) => String(r._id))
    : []);

  const linkedOverrideOps = [];
  const pendingByUser = new Map();

  for (const override of overrides) {
    const userId = String(override.user);
    const dateValue = startOfDayLocal(override.date);
    const existingRequestId = override.vacationRequest ? String(override.vacationRequest) : null;
    if (existingRequestId && (requestsById.has(existingRequestId) || foreignRequestIds.has(existingRequestId))) {
      continue;
    }

    const coveringRequest = (requestsByUser.get(userId) || []).find((request) => (
      startOfDayLocal(request.startDate) <= dateValue && startOfDayLocal(request.endDate) >= dateValue
    ));

    if (coveringRequest) {
      linkedOverrideOps.push({
        updateOne: {
          filter: { _id: override._id },
          update: { $set: { vacationRequest: coveringRequest._id } },
        },
      });
      continue;
    }

    const userPending = pendingByUser.get(userId) || [];
    userPending.push(override);
    pendingByUser.set(userId, userPending);
  }

  if (linkedOverrideOps.length > 0) {
    await ShiftOverride.bulkWrite(linkedOverrideOps);
  }

  const createdLinkOps = [];

  for (const [userId, userOverrides] of pendingByUser.entries()) {
    if (userOverrides.length === 0) continue;

    userOverrides.sort((a, b) => startOfDayLocal(a.date) - startOfDayLocal(b.date));

    const ranges = [];
    let currentRange = null;

    for (const override of userOverrides) {
      const currentDate = startOfDayLocal(override.date);
      if (!currentRange) {
        currentRange = {
          startDate: currentDate,
          endDate: currentDate,
          notes: override.notes,
          overrideIds: [override._id],
        };
        continue;
      }

      const nextExpectedDate = addDaysLocal(currentRange.endDate, 1);
      if (formatLocalDateKey(currentDate) === formatLocalDateKey(nextExpectedDate)) {
        currentRange.endDate = currentDate;
        currentRange.overrideIds.push(override._id);
      } else {
        ranges.push(currentRange);
        currentRange = {
          startDate: currentDate,
          endDate: currentDate,
          notes: override.notes,
          overrideIds: [override._id],
        };
      }
    }

    if (currentRange) ranges.push(currentRange);

    for (const range of ranges) {
      const createdRequest = await VacationRequest.create({
        center: centerId,
        user: userId,
        startDate: startOfDayLocal(range.startDate),
        endDate: startOfDayLocal(range.endDate),
        attributedYear: startOfDayLocal(range.startDate).getFullYear(),
        reason: (range.notes || '').trim() || 'Vacaciones asignadas desde horario semanal',
        status: 'approved',
        reviewedBy: reviewedByUserId || null,
        reviewedAt: new Date(),
      });

      const userRequestList = requestsByUser.get(userId) || [];
      userRequestList.push(createdRequest);
      requestsByUser.set(userId, userRequestList);
      requestsById.set(String(createdRequest._id), createdRequest);

      for (const overrideId of range.overrideIds) {
        createdLinkOps.push({
          updateOne: {
            filter: { _id: overrideId },
            update: { $set: { vacationRequest: createdRequest._id } },
          },
        });
      }
    }
  }

  if (createdLinkOps.length > 0) {
    await ShiftOverride.bulkWrite(createdLinkOps);
  }
}

exports.getVacationRequests = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const roleName = await _getRoleNameInCenter(req.user.id, req.params.id);
  const canManage = _canManageVacationRequests(roleName, req.user.role);

  if (!roleName && req.user.role !== 'admin') {
    return next(new ErrorHandler('Unauthorized for this center', 403));
  }

  await _fillCrossCenterVacationOverrides(req.params.id);
  await _backfillVacationRequestsFromOverrides(
    req.params.id,
    canManage ? req.user.id : null
  );

  // Una persona tiene una sola solicitud aunque trabaje en varios centros: se muestran
  // también las pedidas desde otro centro por quien trabaja en este.
  const centerUserIds = await UserCenterRole.distinct('user', { center: req.params.id, active: true });
  const filter = {
    $or: [
      { center: req.params.id },
      { center: { $ne: req.params.id }, user: { $in: centerUserIds } },
    ],
  };
  if (canManage) {
    if (req.query.status) filter.status = req.query.status;
    if (req.query.userId) filter.user = req.query.userId;
  } else {
    filter.$and = [{
      $or: [
        { user: req.user.id },
        { user: { $ne: req.user.id }, status: 'approved' },
      ],
    }];
  }

  const requests = await VacationRequest.find(filter)
    .populate('user', 'name email')
    .populate('reviewedBy', 'name email')
    .sort({ createdAt: -1, startDate: -1 });

  res.status(200).json({
    success: true,
    requests: requests.filter((request) => request.user),
  });
});

exports.createVacationRequest = catchAsyncErrors(async (req, res, next) => {
  const { startDate, endDate, reason, userId, attributedYear, allowRestrictionOverride } = req.body;
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const roleName = await _getRoleNameInCenter(req.user.id, req.params.id);
  const canManage = _canManageVacationRequests(roleName, req.user.role);
  const requesterCanSelfRequest = ['coach', 'limpieza', 'encargado'].includes(roleName);
  if (!canManage && !requesterCanSelfRequest) {
    return next(new ErrorHandler('Only workers and managers can request vacation from Mis turnos', 403));
  }

  const targetUserId = canManage && userId ? userId : req.user.id;
  const isAdminRequester = req.user.role === 'admin' || roleName === 'admin';
  const isManagedWorkerCreation = canManage && Boolean(userId);
  const canOverrideRestrictions = isManagedWorkerCreation && Boolean(allowRestrictionOverride);

  if (!startDate || !endDate || !reason?.trim()) {
    return next(new ErrorHandler('startDate, endDate and reason are required', 400));
  }

  const start = _startOfDay(startDate);
  const end = _startOfDay(endDate);
  if (end < start) {
    return next(new ErrorHandler('endDate cannot be earlier than startDate', 400));
  }

  const createAsApproved = canManage && Boolean(userId);
  const shouldBypassAdminWorkerCreationRules = isAdminRequester && Boolean(userId);

  if (!canOverrideRestrictions) {
    try {
      await _assertVacationRangeAlignedWithWorkCycle(req.params.id, targetUserId, start, end);

      await _assertVacationConflictRules(req.params.id, targetUserId, start, end, null, {
        skipBlockedUserOverlapRule: false,
      });

      await _assertVacationPolicyRules(
        req.params.id,
        targetUserId,
        start,
        end,
        _normalizeVacationAttributionYear(
          canManage ? attributedYear : undefined,
          start
        ),
        null,
        {
          skipSeptemberRule: false,
          skipNoticeOutsideSeasonRule: false,
          skipSummerLengthRules: false,
          skipShortPeriodLimitRule: false,
        }
      );
    } catch (validationErr) {
      if (isManagedWorkerCreation && validationErr instanceof ErrorHandler) {
        return res.status(409).json({
          success: false,
          requiresConfirmation: true,
          warningType: 'vacation_restriction',
          message: validationErr.message,
        });
      }
      throw validationErr;
    }
  }

  const overlapping = await VacationRequest.findOne({
    center: req.params.id,
    user: targetUserId,
    status: { $in: ['pending', 'approved'] },
    startDate: { $lte: end },
    endDate: { $gte: start },
  });

  if (overlapping) {
    return next(new ErrorHandler('You already have a vacation request overlapping those dates', 400));
  }

  const normalizedAttributedYear = _normalizeVacationAttributionYear(
    canManage ? attributedYear : undefined,
    start
  );

  if (!canOverrideRestrictions) {
    await _assertVacationPolicyRules(
      req.params.id,
      targetUserId,
      start,
      end,
      normalizedAttributedYear,
      null,
      {
        skipSeptemberRule: shouldBypassAdminWorkerCreationRules,
        skipNoticeOutsideSeasonRule: shouldBypassAdminWorkerCreationRules,
        skipSummerLengthRules: shouldBypassAdminWorkerCreationRules,
        skipShortPeriodLimitRule: shouldBypassAdminWorkerCreationRules,
      }
    );
  }

  const request = await VacationRequest.create({
    center: req.params.id,
    user: targetUserId,
    startDate: start,
    endDate: end,
    attributedYear: normalizedAttributedYear,
    reason: reason.trim(),
    status: createAsApproved ? 'approved' : 'pending',
    reviewedBy: createAsApproved ? req.user.id : null,
    reviewedAt: createAsApproved ? new Date() : null,
  });

  if (createAsApproved) {
    await _syncApprovedVacationOverrides(req.params.id, request);
  }

  const populated = await VacationRequest.findById(request._id)
    .populate('user', 'name email')
    .populate('reviewedBy', 'name email');

  res.status(201).json({
    success: true,
    request: populated,
    restrictionOverrideUsed: canOverrideRestrictions,
  });
});

// La solicitud puede haberse pedido desde otro centro de la misma persona: se acepta si es
// de este centro o si su trabajador está activo en él.
async function _findVacationRequestForCenter(requestId, centerId) {
  const request = await VacationRequest.findById(requestId);
  if (!request) return null;
  if (String(request.center) === String(centerId)) return request;
  const worksHere = await UserCenterRole.exists({ user: request.user, center: centerId, active: true });
  return worksHere ? request : null;
}

exports.reviewVacationRequest = catchAsyncErrors(async (req, res, next) => {
  const { status, reviewNotes, startDate, endDate, attributedYear } = req.body;
  const request = await _findVacationRequestForCenter(req.params.requestId, req.params.id);
  if (!request) return next(new ErrorHandler('Vacation request not found', 404));
  // Reglas y calendario del centro donde se pidió la solicitud.
  const requestCenterId = String(request.center);

  const roleName = await _getRoleNameInCenter(req.user.id, req.params.id);
  if (!_canManageVacationRequests(roleName, req.user.role)) {
    return next(new ErrorHandler('Unauthorized to review vacation requests', 403));
  }

  if (status && !['approved', 'denied'].includes(status)) {
    return next(new ErrorHandler('status must be approved or denied', 400));
  }

  const nextStartDate = startDate ? _startOfDay(startDate) : _startOfDay(request.startDate);
  const nextEndDate = endDate ? _startOfDay(endDate) : _startOfDay(request.endDate);

  if (nextEndDate < nextStartDate) {
    return next(new ErrorHandler('endDate cannot be earlier than startDate', 400));
  }

  // Un admin decide por encima de las normas de vacaciones (igual que al crearlas para
  // otro trabajador); solo se mantiene que no se solape con otra solicitud suya.
  const isAdminReviewer = req.user.role === 'admin' || roleName === 'admin';

  if (!isAdminReviewer) {
    await _assertVacationRangeAlignedWithWorkCycle(
      requestCenterId,
      request.user,
      nextStartDate,
      nextEndDate,
      request._id
    );
  }

  const overlapping = await VacationRequest.findOne({
    center: requestCenterId,
    user: request.user,
    _id: { $ne: request._id },
    status: { $in: ['pending', 'approved'] },
    startDate: { $lte: nextEndDate },
    endDate: { $gte: nextStartDate },
  });

  if (overlapping) {
    return next(new ErrorHandler('This user already has another vacation request overlapping those dates', 400));
  }

  const nextStatus = status || request.status;
  const nextAttributedYear = _normalizeVacationAttributionYear(attributedYear, nextStartDate);

  if (!isAdminReviewer) {
    if (nextStatus === 'approved') {
      await _assertVacationConflictRules(requestCenterId, request.user, nextStartDate, nextEndDate, request._id);
    }

    await _assertVacationPolicyRules(
      requestCenterId,
      request.user,
      nextStartDate,
      nextEndDate,
      nextAttributedYear,
      request._id,
      { noticeReferenceDate: request.createdAt }
    );
  }

  request.startDate = nextStartDate;
  request.endDate = nextEndDate;
  request.attributedYear = nextAttributedYear;
  request.status = nextStatus;
  if (reviewNotes !== undefined) {
    request.reviewNotes = reviewNotes || undefined;
  }
  request.reviewedBy = req.user.id;
  request.reviewedAt = new Date();

  await request.save();

  await ShiftOverride.deleteMany({
    user: request.user,
    vacationRequest: request._id,
  });

  if (nextStatus === 'approved') {
    await _syncApprovedVacationOverrides(requestCenterId, request);
  }

  const populated = await VacationRequest.findById(request._id)
    .populate('user', 'name email')
    .populate('reviewedBy', 'name email');

  res.status(200).json({ success: true, request: populated });
});

exports.deleteVacationRequest = catchAsyncErrors(async (req, res, next) => {
  const request = await _findVacationRequestForCenter(req.params.requestId, req.params.id);
  if (!request) return next(new ErrorHandler('Vacation request not found', 404));

  const roleName = await _getRoleNameInCenter(req.user.id, req.params.id);
  if (!_canManageVacationRequests(roleName, req.user.role)) {
    return next(new ErrorHandler('Unauthorized to delete vacation requests', 403));
  }

  await ShiftOverride.deleteMany({
    user: request.user,
    vacationRequest: request._id,
  });

  await VacationRequest.deleteOne({ _id: request._id });

  res.status(200).json({ success: true, message: 'Vacation request deleted' });
});

exports.getVacationConflictRules = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const roleName = await _getRoleNameInCenter(req.user.id, req.params.id);
  if (!_canManageVacationRequests(roleName, req.user.role)) {
    return next(new ErrorHandler('Unauthorized to manage vacation conflict rules', 403));
  }

  const rules = await VacationConflictRule.find({ center: req.params.id, active: true })
    .populate('primaryUser', 'name email')
    .populate('blockedUser', 'name email')
    .sort({ createdAt: -1 });

  res.status(200).json({
    success: true,
    rules: rules.filter((rule) => rule.primaryUser && rule.blockedUser),
  });
});

exports.createVacationConflictRule = catchAsyncErrors(async (req, res, next) => {
  const { primaryUserId, blockedUserId } = req.body;
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const roleName = await _getRoleNameInCenter(req.user.id, req.params.id);
  if (!_canManageVacationRequests(roleName, req.user.role)) {
    return next(new ErrorHandler('Unauthorized to manage vacation conflict rules', 403));
  }

  if (!primaryUserId || !blockedUserId) {
    return next(new ErrorHandler('primaryUserId and blockedUserId are required', 400));
  }
  if (primaryUserId === blockedUserId) {
    return next(new ErrorHandler('Select two different people', 400));
  }

  const rule = await VacationConflictRule.create({
    center: req.params.id,
    primaryUser: primaryUserId,
    blockedUser: blockedUserId,
  });

  const populated = await VacationConflictRule.findById(rule._id)
    .populate('primaryUser', 'name email')
    .populate('blockedUser', 'name email');

  res.status(201).json({ success: true, rule: populated });
});

exports.deleteVacationConflictRule = catchAsyncErrors(async (req, res, next) => {
  const roleName = await _getRoleNameInCenter(req.user.id, req.params.id);
  if (!_canManageVacationRequests(roleName, req.user.role)) {
    return next(new ErrorHandler('Unauthorized to manage vacation conflict rules', 403));
  }

  const rule = await VacationConflictRule.findOneAndDelete({ _id: req.params.ruleId, center: req.params.id });
  if (!rule) return next(new ErrorHandler('Vacation conflict rule not found', 404));

  res.status(200).json({ success: true, message: 'Vacation conflict rule deleted' });
});

// ─── SHIFT PATTERNS (recurring schedules) ────────────────────────────────────

function _startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}
function _formatLocalDate(date) {
  const d = _startOfDay(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function _getSegmentsForPattern(pattern, dayOfWeek) {
  const dayOverride = (pattern.dayTimeOverrides || []).find((override) => override.dayOfWeek === dayOfWeek);
  if (dayOverride?.segments?.length) return dayOverride.segments;
  if (dayOverride?.startTime && dayOverride?.endTime) {
    return [{ startTime: dayOverride.startTime, endTime: dayOverride.endTime }];
  }
  if (pattern.timeSegments?.length) return pattern.timeSegments;
  if (pattern.startTimeOverride && pattern.endTimeOverride) {
    return [{ startTime: pattern.startTimeOverride, endTime: pattern.endTimeOverride }];
  }
  if (pattern.shift?.startTime && pattern.shift?.endTime) {
    return [{ startTime: pattern.shift.startTime, endTime: pattern.shift.endTime }];
  }
  return [];
}

// Returns the Monday of the week containing `date`
function _startOfISOWeek(date) {
  const d = _startOfDay(date);
  const day = d.getDay(); // 0=Sun
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

/**
 * Compute all occurrences for an array of populated ShiftPattern documents
 * within the [from, to] date range (inclusive).
 */
function computeOccurrences(patterns, from, to) {
  const results = [];
  const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;

  const fromDay = _startOfDay(from);
  const toDay = _startOfDay(to);

  for (const pattern of patterns) {
    if (!pattern.active) continue;
    if (!pattern.user?._id) continue;

    const patStart = _startOfDay(pattern.startDate);
    const patEnd = pattern.endDate ? _startOfDay(pattern.endDate) : null;

    const effFrom = fromDay > patStart ? fromDay : patStart;
    const effTo = patEnd && patEnd < toDay ? patEnd : toDay;

    if (effFrom > effTo) continue;

    let current = new Date(effFrom);
    while (current <= effTo) {
      const dayOfWeek = current.getDay();

      if (pattern.daysOfWeek.includes(dayOfWeek)) {
        let applies = false;

        if (pattern.recurrence === 'once' || pattern.recurrence === 'weekly') {
          applies = true;
        } else if (pattern.recurrence === 'biweekly') {
          const weekDiff = Math.round(
            (_startOfISOWeek(current) - _startOfISOWeek(patStart)) / MS_PER_WEEK
          );
          applies = weekDiff % 2 === 0;
        } else if (pattern.recurrence === 'monthly') {
          const weekDiff = Math.round(
            (_startOfISOWeek(current) - _startOfISOWeek(patStart)) / MS_PER_WEEK
          );
          applies = weekDiff % 4 === 0;
        } else if (pattern.recurrence === 'custom_cycle') {
          const weekDiff = Math.round(
            (_startOfISOWeek(current) - _startOfISOWeek(patStart)) / MS_PER_WEEK
          );
          const cycleLength = pattern.cycleLengthWeeks || 1;
          const cycleWeek = ((weekDiff % cycleLength) + cycleLength) % cycleLength + 1;
          applies = (pattern.cycleWeeks || [1]).includes(cycleWeek);
        }

        if (applies) {
          const sh = pattern.shift;
          const usr = pattern.user;
          const segments = _getSegmentsForPattern(pattern, dayOfWeek);
          for (const segment of segments) {
            results.push({
              date: _formatLocalDate(current),
              userId: (usr._id || usr).toString(),
              userName: usr.name || '',
              userEmail: usr.email || '',
              patternId: pattern._id.toString(),
              shiftId: sh ? (sh._id || sh).toString() : '',
              shiftName: pattern.label || sh?.name || 'Turno',
              startTime: segment.startTime || '',
              endTime: segment.endTime || '',
              timeSegments: segments,
              recurrence: pattern.recurrence,
              cycleLengthWeeks: pattern.cycleLengthWeeks || 1,
              cycleWeeks: pattern.cycleWeeks || [1],
              dayTimeOverrides: pattern.dayTimeOverrides || [],
              label: pattern.label || sh?.name || 'Turno',
              notes: pattern.notes || '',
            });
          }
        }
      }

      current = new Date(current);
      current.setDate(current.getDate() + 1);
    }
  }

  results.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  return results;
}

function applyOverrides(baseOccurrences, overrides) {
  const byKey = new Map();

  for (const occurrence of baseOccurrences) {
    byKey.set(`${occurrence.userId}|${occurrence.date}`, occurrence);
  }

  for (const override of overrides) {
    if (!override.user?._id) continue;
    const date = _formatLocalDate(override.date);
    const userId = override.user._id.toString();
    const key = `${userId}|${date}`;
    byKey.delete(key);

    // 'cleared': el turno del patrón se elimina solo ese día. Suprime la
    // ocurrencia base y marca la celda como vacía (isCleared) — el frontend no
    // la pinta, pero conserva el overrideId para poder restaurar el patrón.
    if (override.reasonType === 'cleared') {
      byKey.set(key, {
        date,
        userId,
        userName: override.user.name,
        userEmail: override.user.email,
        patternId: '',
        shiftId: '',
        shiftName: '',
        startTime: '',
        endTime: '',
        timeSegments: [],
        recurrence: 'override',
        cycleLengthWeeks: 1,
        cycleWeeks: [1],
        dayTimeOverrides: [],
        label: '',
        notes: override.notes || '',
        isOverride: true,
        isOff: true,
        isCleared: true,
        reasonType: 'cleared',
        overrideId: override._id.toString(),
      });
      continue;
    }

    byKey.set(key, {
      date,
      userId,
      userName: override.user.name,
      userEmail: override.user.email,
      patternId: '',
      shiftId: '',
      shiftName: override.label || (override.isOff ? 'No laborable' : 'Turno'),
      startTime: override.isOff ? '' : override.startTime || '',
      endTime: override.isOff ? '' : override.endTime || '',
      timeSegments: override.isOff
        ? []
        : override.segments?.length
          ? override.segments
          : override.startTime && override.endTime
            ? [{ startTime: override.startTime, endTime: override.endTime }]
            : [],
      recurrence: 'override',
      cycleLengthWeeks: 1,
      cycleWeeks: [1],
      dayTimeOverrides: [],
      label: override.label || (override.isOff ? 'No laborable' : 'Turno'),
      notes: override.notes || '',
      isOverride: true,
      isOff: !!override.isOff,
      reasonType: override.reasonType || 'custom',
      overrideId: override._id.toString(),
    });
  }

  return Array.from(byKey.values()).sort((a, b) => a.date.localeCompare(b.date) || a.userName.localeCompare(b.userName));
}

// List shift patterns for a center
exports.getShiftPatterns = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const filter = { center: req.params.id };
  if (req.user.role !== 'admin') filter.user = req.user.id;

  const patterns = await ShiftPattern.find(filter)
    .populate('user', 'name email')
    .populate('shift', 'name startTime endTime')
    .sort('-createdAt');

  res.status(200).json({ success: true, patterns: patterns.filter(hasResolvedUser) });
});

// Create a shift pattern (admin only)
exports.createShiftPattern = catchAsyncErrors(async (req, res, next) => {
  const {
    userId, shiftId, label, daysOfWeek, recurrence, startDate, endDate,
    startTimeOverride, endTimeOverride, timeSegments, notes, cycleLengthWeeks, cycleWeeks, dayTimeOverrides,
  } = req.body;

  if (!userId || !daysOfWeek || !daysOfWeek.length || !startDate) {
    return next(new ErrorHandler('userId, daysOfWeek and startDate are required', 400));
  }

  if (endDate && _startOfDay(endDate) < _startOfDay(startDate)) {
    return next(new ErrorHandler('endDate cannot be earlier than startDate', 400));
  }

  if (recurrence === 'custom_cycle') {
    if (!cycleLengthWeeks || cycleLengthWeeks < 1) {
      return next(new ErrorHandler('cycleLengthWeeks is required for custom cycle patterns', 400));
    }

    if (!cycleWeeks || !cycleWeeks.length) {
      return next(new ErrorHandler('Select at least one cycle week for custom cycle patterns', 400));
    }
  }

  let shift = null;
  if (shiftId) {
    shift = await Shift.findOne({ _id: shiftId, center: req.params.id });
    if (!shift) return next(new ErrorHandler('Shift not found for this center', 404));
  }

  const pattern = await ShiftPattern.create({
    center: req.params.id,
    user: userId,
    shift: shift?._id,
    label: label || shift?.name || undefined,
    daysOfWeek,
    recurrence: recurrence || 'weekly',
    cycleLengthWeeks: recurrence === 'custom_cycle' ? cycleLengthWeeks : 1,
    cycleWeeks: recurrence === 'custom_cycle' ? cycleWeeks : [1],
    startDate: new Date(startDate),
    endDate: endDate ? new Date(endDate) : undefined,
    startTimeOverride: startTimeOverride || undefined,
    endTimeOverride: endTimeOverride || undefined,
    timeSegments: timeSegments || [],
    dayTimeOverrides: dayTimeOverrides || [],
    notes: notes || undefined,
  });

  const populated = await ShiftPattern.findById(pattern._id)
    .populate('user', 'name email')
    .populate('shift', 'name startTime endTime');

  res.status(201).json({ success: true, pattern: populated });
});

// Update a shift pattern (admin only)
exports.updateShiftPattern = catchAsyncErrors(async (req, res, next) => {
  const pattern = await ShiftPattern.findOne({ _id: req.params.patternId, center: req.params.id });
  if (!pattern) return next(new ErrorHandler('Pattern not found', 404));

  const nextStartDate = req.body.startDate !== undefined ? req.body.startDate : pattern.startDate;
  const nextEndDate = req.body.endDate !== undefined ? req.body.endDate : pattern.endDate;
  if (nextEndDate && _startOfDay(nextEndDate) < _startOfDay(nextStartDate)) {
    return next(new ErrorHandler('endDate cannot be earlier than startDate', 400));
  }

  const fields = [
    'daysOfWeek', 'recurrence', 'startDate', 'endDate',
    'startTimeOverride', 'endTimeOverride', 'timeSegments', 'notes', 'active',
    'cycleLengthWeeks', 'cycleWeeks', 'dayTimeOverrides',
  ];
  for (const key of fields) {
    if (req.body[key] !== undefined) {
      pattern[key] = key === 'startDate' || key === 'endDate'
        ? req.body[key] ? new Date(req.body[key]) : undefined
        : req.body[key];
    }
  }

  if (req.body.shiftId) {
    const shift = await Shift.findOne({ _id: req.body.shiftId, center: req.params.id });
    if (!shift) return next(new ErrorHandler('Shift not found for this center', 404));
    pattern.shift = shift._id;
    if (!req.body.label && !pattern.label) {
      pattern.label = shift.name;
    }
  } else if (req.body.shiftId === '' || req.body.shiftId === null) {
    pattern.shift = null;
  }

  if (req.body.label !== undefined) {
    pattern.label = req.body.label || undefined;
  }

  if (pattern.recurrence !== 'custom_cycle') {
    pattern.cycleLengthWeeks = 1;
    pattern.cycleWeeks = [1];
  }

  await pattern.save();

  const populated = await ShiftPattern.findById(pattern._id)
    .populate('user', 'name email')
    .populate('shift', 'name startTime endTime');

  res.status(200).json({ success: true, pattern: populated });
});

// Delete a shift pattern (admin only)
exports.deleteShiftPattern = catchAsyncErrors(async (req, res, next) => {
  const pattern = await ShiftPattern.findOne({ _id: req.params.patternId, center: req.params.id });
  if (!pattern) return next(new ErrorHandler('Pattern not found', 404));

  await ShiftPattern.findByIdAndDelete(pattern._id);
  res.status(200).json({ success: true, message: 'Pattern deleted' });
});

exports.upsertShiftOverride = catchAsyncErrors(async (req, res, next) => {
  const {
    userId,
    date,
    endDate,
    label,
    startTime,
    endTime,
    segments,
    isOff,
    notes,
    reasonType,
    vacationRequestId,
    attributedYear,
    allowRestrictionOverride,
  } = req.body;

  if (!userId || !date) {
    return next(new ErrorHandler('userId and date are required', 400));
  }

  const effectiveSegments = Array.isArray(segments)
    ? segments.filter((s) => s.startTime && s.endTime)
    : [];
  const effectiveStartTime = effectiveSegments.length > 0 ? effectiveSegments[0].startTime : startTime;
  const effectiveEndTime = effectiveSegments.length > 0 ? effectiveSegments[effectiveSegments.length - 1].endTime : endTime;

  const normalizedReasonType = ['custom', 'holiday', 'vacation', 'cleared'].includes(reasonType) ? reasonType : 'custom';
  const isCleared = normalizedReasonType === 'cleared';
  // 'cleared' siempre implica día sin turno (como un off, pero oculto en el calendario).
  const effectiveIsOff = !!isOff || isCleared;

  if (!effectiveIsOff && (!label || (!effectiveStartTime || !effectiveEndTime))) {
    return next(new ErrorHandler('label, startTime and endTime are required unless the day is marked off', 400));
  }

  if (normalizedReasonType === 'vacation' && !isOff) {
    return next(new ErrorHandler('Vacation overrides must be marked off', 400));
  }

  const start = _startOfDay(date);
  const end = endDate ? _startOfDay(endDate) : start;

  if (end < start) {
    return next(new ErrorHandler('endDate cannot be earlier than date', 400));
  }

  const savedOverrides = [];
  let linkedVacationRequest = null;

  if (normalizedReasonType === 'vacation') {
    const normalizedAttributedYear = (
      attributedYear !== undefined && attributedYear !== null && attributedYear !== ''
    )
      ? _normalizeVacationAttributionYear(attributedYear, start)
      : null;
    const effectiveAttributedYear = normalizedAttributedYear !== null
      ? normalizedAttributedYear
      : (vacationRequestId
        ? (await VacationRequest.findOne({ _id: vacationRequestId, center: req.params.id, user: userId }).select('attributedYear startDate'))?.attributedYear || start.getFullYear()
        : start.getFullYear());

    // El admin asigna vacaciones a mano: si no fuerza, validamos y, si alguna
    // norma se incumple, devolvemos 409 con el aviso (el frontend confirma y
    // reenvía con allowRestrictionOverride). Si fuerza, se saltan las normas.
    if (!allowRestrictionOverride) {
      try {
        await _assertVacationRangeAlignedWithWorkCycle(req.params.id, userId, start, end, vacationRequestId || null);
        await _assertVacationConflictRules(req.params.id, userId, start, end, vacationRequestId || null);
        await _assertVacationPolicyRules(
          req.params.id,
          userId,
          start,
          end,
          effectiveAttributedYear,
          vacationRequestId || null
        );
      } catch (validationErr) {
        if (validationErr instanceof ErrorHandler) {
          return res.status(409).json({
            success: false,
            requiresConfirmation: true,
            warningType: 'vacation_restriction',
            message: validationErr.message,
          });
        }
        throw validationErr;
      }
    }

    const overlapFilter = {
      center: req.params.id,
      user: userId,
      status: { $in: ['pending', 'approved'] },
      startDate: { $lte: end },
      endDate: { $gte: start },
    };

    if (vacationRequestId) {
      overlapFilter._id = { $ne: vacationRequestId };
    }

    const overlappingRequest = await VacationRequest.findOne(overlapFilter);
    if (overlappingRequest) {
      return next(new ErrorHandler('This user already has another vacation request overlapping those dates', 400));
    }

    if (vacationRequestId) {
      linkedVacationRequest = await VacationRequest.findOneAndUpdate(
        { _id: vacationRequestId, center: req.params.id, user: userId },
        {
          startDate: start,
          endDate: end,
          ...(normalizedAttributedYear !== null ? { attributedYear: normalizedAttributedYear } : {}),
          reason: notes?.trim() || 'Vacaciones asignadas manualmente',
          status: 'approved',
          reviewedBy: req.user.id,
          reviewedAt: new Date(),
        },
        { new: true }
      );
    }

    if (!linkedVacationRequest) {
      linkedVacationRequest = await VacationRequest.create({
        center: req.params.id,
        user: userId,
        startDate: start,
        endDate: end,
        attributedYear: normalizedAttributedYear !== null ? normalizedAttributedYear : start.getFullYear(),
        reason: notes?.trim() || 'Vacaciones asignadas manualmente',
        status: 'approved',
        reviewedBy: req.user.id,
        reviewedAt: new Date(),
      });
    }

    await ShiftOverride.deleteMany({
      center: req.params.id,
      user: userId,
      vacationRequest: linkedVacationRequest._id,
    });
  }

  let current = new Date(start);
  while (current <= end) {
    const dateOnly = _startOfDay(current);
    const override = await ShiftOverride.findOneAndUpdate(
      { center: req.params.id, user: userId, date: dateOnly },
      {
        center: req.params.id,
        user: userId,
        vacationRequest: normalizedReasonType === 'vacation' ? linkedVacationRequest?._id : undefined,
        date: dateOnly,
        label: label || (normalizedReasonType === 'vacation' ? 'Vacaciones' : normalizedReasonType === 'holiday' ? 'Festivo' : isCleared ? 'Sin turno' : undefined),
        startTime: effectiveIsOff ? undefined : effectiveStartTime,
        endTime: effectiveIsOff ? undefined : effectiveEndTime,
        segments: effectiveIsOff ? [] : effectiveSegments,
        isOff: effectiveIsOff,
        reasonType: normalizedReasonType,
        notes: notes || undefined,
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).populate('user', 'name email');
    savedOverrides.push(override);
    current.setDate(current.getDate() + 1);
  }

  res.status(200).json({ success: true, overrides: savedOverrides });
});

exports.deleteShiftOverride = catchAsyncErrors(async (req, res, next) => {
  const override = await ShiftOverride.findOneAndDelete({ _id: req.params.overrideId, center: req.params.id });
  if (!override) return next(new ErrorHandler('Override not found', 404));
  res.status(200).json({ success: true, message: 'Override deleted' });
});

// Intercambia el turno de dos trabajadores SOLO para un día concreto. Escribe
// dos overrides cruzados (A recibe el turno de B y viceversa) de forma atómica,
// sin tocar los patrones recurrentes. Bloquea si alguno tiene vacaciones,
// festivo o día no laborable ese día.
exports.swapShiftDay = catchAsyncErrors(async (req, res, next) => {
  const { date, userAId, userBId } = req.body || {};
  if (!date || !userAId || !userBId) {
    return next(new ErrorHandler('date, userAId and userBId are required', 400));
  }
  if (String(userAId) === String(userBId)) {
    return next(new ErrorHandler('Selecciona dos trabajadores distintos', 400));
  }

  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const day = _startOfDay(date);

  const assignments = await UserCenterRole.find({
    center: req.params.id,
    user: { $in: [userAId, userBId] },
    active: true,
  });
  const assignedIds = new Set(assignments.map((a) => a.user.toString()));
  if (!assignedIds.has(String(userAId)) || !assignedIds.has(String(userBId))) {
    return next(new ErrorHandler('Ambos trabajadores deben estar asignados al centro', 400));
  }

  // Turno efectivo de ese día para cada uno (patrón + overrides ya aplicados).
  const patterns = await ShiftPattern.find({
    center: req.params.id,
    active: true,
    user: { $in: [userAId, userBId] },
  })
    .populate('user', 'name email')
    .populate('shift', 'name startTime endTime');
  const overrides = await ShiftOverride.find({
    center: req.params.id,
    user: { $in: [userAId, userBId] },
    date: day,
  }).populate('user', 'name email');

  const occurrences = applyOverrides(
    computeOccurrences(patterns.filter(hasResolvedUser), day, day),
    overrides.filter(hasResolvedUser)
  );
  const occA = occurrences.find((o) => o.userId === String(userAId));
  const occB = occurrences.find((o) => o.userId === String(userBId));

  // Bloqueo de seguridad: nada de vacaciones / festivo / no laborable.
  const isBlocked = (occ) => occ && !occ.isCleared && (occ.isOff || occ.reasonType === 'vacation' || occ.reasonType === 'holiday');
  if (isBlocked(occA) || isBlocked(occB)) {
    return next(new ErrorHandler('No se puede intercambiar: alguno tiene vacaciones, festivo o día no laborable ese día', 400));
  }

  // Un turno "cleared" cuenta como sin turno.
  const effA = occA && !occA.isCleared ? occA : null;
  const effB = occB && !occB.isCleared ? occB : null;
  if (!effA && !effB) {
    return next(new ErrorHandler('No hay turnos que intercambiar ese día', 400));
  }

  // Construye el doc del override destino a partir de la ocurrencia origen
  // (o un 'cleared' si el origen no tiene turno).
  const buildDoc = (sourceOcc) => {
    if (!sourceOcc) {
      return { label: 'Sin turno', startTime: undefined, endTime: undefined, segments: [], isOff: true, reasonType: 'cleared', notes: undefined };
    }
    const segs = (sourceOcc.timeSegments && sourceOcc.timeSegments.length)
      ? sourceOcc.timeSegments.map((s) => ({ startTime: s.startTime, endTime: s.endTime }))
      : (sourceOcc.startTime && sourceOcc.endTime ? [{ startTime: sourceOcc.startTime, endTime: sourceOcc.endTime }] : []);
    return {
      label: sourceOcc.label || sourceOcc.shiftName || 'Turno',
      startTime: segs[0]?.startTime,
      endTime: segs[segs.length - 1]?.endTime,
      segments: segs,
      isOff: false,
      reasonType: 'custom',
      notes: sourceOcc.notes || undefined,
    };
  };

  const docForA = buildDoc(effB); // A recibe el turno de B
  const docForB = buildDoc(effA); // B recibe el turno de A

  const makeUpdate = (userId, doc) => ({
    center: req.params.id,
    user: userId,
    vacationRequest: undefined,
    date: day,
    label: doc.label,
    startTime: doc.startTime,
    endTime: doc.endTime,
    segments: doc.segments,
    isOff: doc.isOff,
    reasonType: doc.reasonType,
    notes: doc.notes,
  });

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await ShiftOverride.findOneAndUpdate(
        { center: req.params.id, user: userAId, date: day },
        makeUpdate(userAId, docForA),
        { new: true, upsert: true, setDefaultsOnInsert: true, session }
      );
      await ShiftOverride.findOneAndUpdate(
        { center: req.params.id, user: userBId, date: day },
        makeUpdate(userBId, docForB),
        { new: true, upsert: true, setDefaultsOnInsert: true, session }
      );
    });
  } finally {
    await session.endSession();
  }

  res.status(200).json({ success: true, message: 'Turnos intercambiados' });
});

// Calcula las ocurrencias de turnos de un centro (patrones + overrides) y las etiqueta con su centro
const _computeOccurrencesForCenter = async ({
  centerId,
  patternFilter,
  overrideFilter,
  fromDate,
  toDate,
  ignoreVacationRequestId,
}) => {
  const patterns = await ShiftPattern.find(patternFilter)
    .populate('user', 'name email')
    .populate('shift', 'name startTime endTime');

  let overrides = await ShiftOverride.find(overrideFilter).populate('user', 'name email');

  if (ignoreVacationRequestId) {
    overrides = overrides.filter((override) => {
      if (override.reasonType !== 'vacation') return true;
      return String(override.vacationRequest || '') !== String(ignoreVacationRequestId);
    });
  }

  const occurrences = applyOverrides(
    computeOccurrences(patterns.filter(hasResolvedUser), fromDate, toDate),
    overrides.filter(hasResolvedUser)
  );

  return occurrences.map((occurrence) => {
    const matchedOverride = overrides.find((override) => (
      String(override.user?._id || '') === String(occurrence.userId)
      && _formatLocalDate(override.date) === occurrence.date
      && occurrence.isOverride
    ));

    return {
      ...occurrence,
      vacationRequestId: matchedOverride?.vacationRequest ? String(matchedOverride.vacationRequest) : undefined,
      centerId: String(centerId),
    };
  });
};

// Get computed shift calendar for a center (admin: all workers; others: own only)
exports.getShiftCalendar = catchAsyncErrors(async (req, res, next) => {
  const { from, to, ignoreVacationRequestId, includeOtherCenters } = req.query;
  if (!from || !to) {
    return next(new ErrorHandler('from and to query params (YYYY-MM-DD) are required', 400));
  }

  // Limit range to 400 days to prevent abuse
  const fromDate = new Date(from);
  const toDate = new Date(to);
  const diffDays = (toDate - fromDate) / (24 * 60 * 60 * 1000);
  if (diffDays < 0 || diffDays > 400) {
    return next(new ErrorHandler('Date range must be between 0 and 400 days', 400));
  }

  const filter = { center: req.params.id, active: true };
  const roleName = req.user.role === 'admin' ? 'admin' : await _getRoleNameInCenter(req.user.id, req.params.id);
  const canReviewCenterCalendar = roleName === 'admin' || roleName === 'encargado';
  if (!canReviewCenterCalendar) filter.user = req.user.id;

  const overrideFilter = {
    center: req.params.id,
    date: { $gte: _startOfDay(fromDate), $lte: _startOfDay(toDate) },
  };
  if (roleName !== 'coach' && !canReviewCenterCalendar) overrideFilter.user = req.user.id;

  let occurrences = await _computeOccurrencesForCenter({
    centerId: req.params.id,
    patternFilter: filter,
    overrideFilter,
    fromDate,
    toDate,
    ignoreVacationRequestId,
  });

  if (roleName === 'coach') {
    occurrences = occurrences.filter((occ) => occ.userId === req.user.id || occ.reasonType === 'vacation');
  }

  if (includeOtherCenters === 'true') {
    // Usuarios cuyas ocurrencias se devuelven para este centro
    let userIds;
    if (canReviewCenterCalendar) {
      const centerAssignments = await UserCenterRole.find({ center: req.params.id, active: true }).select('user');
      userIds = centerAssignments.map((a) => a.user);
    } else {
      userIds = [req.user.id];
    }

    const otherAssignments = await UserCenterRole.find({
      user: { $in: userIds },
      center: { $ne: req.params.id },
      active: true,
    }).populate('center', 'name');

    // Agrupar por centro: { centerId -> { center, users } }
    const byCenter = new Map();
    otherAssignments.forEach((assignment) => {
      if (!assignment.center) return;
      const key = String(assignment.center._id);
      if (!byCenter.has(key)) byCenter.set(key, { center: assignment.center, users: [] });
      byCenter.get(key).users.push(assignment.user);
    });

    for (const [otherCenterId, { center, users }] of byCenter) {
      const otherOccurrences = await _computeOccurrencesForCenter({
        centerId: otherCenterId,
        patternFilter: { center: otherCenterId, user: { $in: users }, active: true },
        overrideFilter: {
          center: otherCenterId,
          user: { $in: users },
          date: { $gte: _startOfDay(fromDate), $lte: _startOfDay(toDate) },
        },
        fromDate,
        toDate,
        ignoreVacationRequestId,
      });
      otherOccurrences.forEach((occ) => {
        occurrences.push({ ...occ, otherCenter: { id: String(otherCenterId), name: center.name } });
      });
    }

    // Si la persona está de vacaciones ese día (en cualquier centro), se muestra un único
    // bloque de vacaciones (preferentemente el de este centro) y ningún turno.
    const vacationByUserDay = new Map();
    occurrences.forEach((occ) => {
      if (occ.reasonType !== 'vacation') return;
      const key = `${occ.userId}|${occ.date}`;
      const current = vacationByUserDay.get(key);
      if (!current || (current.otherCenter && !occ.otherCenter)) vacationByUserDay.set(key, occ);
    });
    if (vacationByUserDay.size > 0) {
      occurrences = occurrences.filter((occ) => {
        const kept = vacationByUserDay.get(`${occ.userId}|${occ.date}`);
        return !kept || kept === occ;
      });
    }
  }

  res.status(200).json({ success: true, occurrences });
});

// Días en los que alguien del centro tuvo turno de trabajo. Solo devuelve fechas (no quién
// ni a qué hora), así un coach puede saber cuál fue el último día con actividad del centro
// aunque su calendario solo le muestre sus propios turnos.
exports.getCenterActivityDates = catchAsyncErrors(async (req, res, next) => {
  const { from, to } = req.query;
  if (!from || !to) {
    return next(new ErrorHandler('from and to query params (YYYY-MM-DD) are required', 400));
  }
  const fromDate = new Date(from);
  const toDate = new Date(to);
  const diffDays = (toDate - fromDate) / (24 * 60 * 60 * 1000);
  if (!(diffDays >= 0 && diffDays <= 92)) {
    return next(new ErrorHandler('Date range must be between 0 and 92 days', 400));
  }

  if (req.user.role !== 'admin') {
    const roleName = await _getRoleNameInCenter(req.user.id, req.params.id);
    if (!roleName) return next(new ErrorHandler('Unauthorized', 403));
  }

  const occurrences = await _computeOccurrencesForCenter({
    centerId: req.params.id,
    patternFilter: { center: req.params.id, active: true },
    overrideFilter: {
      center: req.params.id,
      date: { $gte: _startOfDay(fromDate), $lte: _startOfDay(toDate) },
    },
    fromDate,
    toDate,
  });

  const dates = [...new Set(
    occurrences.filter((occ) => !occ.isOff && !occ.isCleared).map((occ) => occ.date)
  )].sort();

  res.status(200).json({ success: true, dates });
});

exports.getCenterRecurringExpenseConcepts = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const activeOnly = String(req.query.activeOnly || 'true') !== 'false';
  const filter = { center: req.params.id };
  if (activeOnly) filter.active = true;

  const concepts = await RecurringExpenseConcept.find(filter)
    .populate('createdBy', 'name email')
    .populate('updatedBy', 'name email')
    .sort({ createdAt: 1 });

  res.status(200).json({ success: true, concepts });
});

exports.createCenterRecurringExpenseConcept = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { concept, category, expenseType, comment, paymentMethod, supplier, notes, active } = req.body;

  if (!concept || !String(concept).trim()) {
    return next(new ErrorHandler('concept is required', 400));
  }

  const recurringConcept = await RecurringExpenseConcept.create({
    center: req.params.id,
    concept: String(concept).trim(),
    category: String(category || 'General').trim() || 'General',
    expenseType: normalizeExpenseType(expenseType || center.expenseTypes?.[0] || 'Gasto fijo'),
    comment: comment ? String(comment).trim() : '',
    paymentMethod: paymentMethod ? String(paymentMethod).trim() : '',
    supplier: supplier ? String(supplier).trim() : '',
    notes: notes ? String(notes).trim() : '',
    active: active !== undefined ? Boolean(active) : true,
    createdBy: req.user.id,
    updatedBy: req.user.id,
  });

  const populated = await RecurringExpenseConcept.findById(recurringConcept._id)
    .populate('createdBy', 'name email')
    .populate('updatedBy', 'name email');

  res.status(201).json({ success: true, concept: populated });
});

exports.updateCenterRecurringExpenseConcept = catchAsyncErrors(async (req, res, next) => {
  const concept = await RecurringExpenseConcept.findOne({
    _id: req.params.conceptId,
    center: req.params.id,
  });
  if (!concept) return next(new ErrorHandler('Recurring concept not found', 404));

  const { concept: conceptName, category, expenseType, comment, paymentMethod, supplier, notes, active } = req.body;

  if (conceptName !== undefined) {
    const normalizedConcept = String(conceptName).trim();
    if (!normalizedConcept) return next(new ErrorHandler('concept cannot be empty', 400));
    concept.concept = normalizedConcept;
  }
  if (category !== undefined) {
    concept.category = String(category || 'General').trim() || 'General';
  }
  if (expenseType !== undefined) {
    concept.expenseType = normalizeExpenseType(expenseType);
  }
  if (comment !== undefined) concept.comment = String(comment || '').trim();
  if (paymentMethod !== undefined) concept.paymentMethod = String(paymentMethod || '').trim();
  if (supplier !== undefined) concept.supplier = String(supplier || '').trim();
  if (notes !== undefined) concept.notes = String(notes || '').trim();
  if (active !== undefined) concept.active = Boolean(active);
  concept.updatedBy = req.user.id;

  await concept.save();

  const populated = await RecurringExpenseConcept.findById(concept._id)
    .populate('createdBy', 'name email')
    .populate('updatedBy', 'name email');

  res.status(200).json({ success: true, concept: populated });
});

exports.deleteCenterRecurringExpenseConcept = catchAsyncErrors(async (req, res, next) => {
  const concept = await RecurringExpenseConcept.findOne({
    _id: req.params.conceptId,
    center: req.params.id,
  });
  if (!concept) return next(new ErrorHandler('Recurring concept not found', 404));

  concept.active = false;
  concept.updatedBy = req.user.id;
  await concept.save();

  res.status(200).json({ success: true, message: 'Recurring concept deactivated' });
});

exports.toggleExpenseChecked = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const expense = await CenterExpense.findOne({
    _id: req.params.expenseId,
    center: req.params.id,
  });
  if (!expense) return next(new ErrorHandler('Expense not found', 404));

  expense.checked = !expense.checked;
  await expense.save();

  res.status(200).json({ success: true, expense });
});

exports.getCenterExpenseTypes = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('expenseTypes');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const [manualTypes, recurringTypes] = await Promise.all([
    CenterExpense.distinct('expenseType', { center: req.params.id }),
    RecurringExpenseConcept.distinct('expenseType', { center: req.params.id }),
  ]);

  const mergedTypes = [];
  const allSources = [
    ...(center.expenseTypes || []),
    ...(manualTypes || []),
    ...(recurringTypes || []),
  ];

  for (const rawType of allSources) {
    const canonicalType = normalizeExpenseType(rawType);
    if (!canonicalType) continue;
    if (!mergedTypes.includes(canonicalType)) mergedTypes.push(canonicalType);
  }

  if (!mergedTypes.includes('Sueldos')) mergedTypes.push('Sueldos');

  if (mergedTypes.length === 0) mergedTypes.push('Gasto fijo');

  const currentTypes = center.expenseTypes || [];
  const changed =
    currentTypes.length !== mergedTypes.length ||
    currentTypes.some((type, index) => type !== mergedTypes[index]);

  if (changed) {
    center.expenseTypes = mergedTypes;
    await center.save();
  }

  res.status(200).json({
    success: true,
    types: mergedTypes,
  });
});

exports.addExpenseType = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { type } = req.body;
  if (!type || !String(type).trim()) {
    return next(new ErrorHandler('Type is required', 400));
  }

  const typeTrimmed = String(type).trim();
  if (center.expenseTypes?.includes(typeTrimmed)) {
    return next(new ErrorHandler('Type already exists', 400));
  }

  if (!Array.isArray(center.expenseTypes)) center.expenseTypes = [];
  center.expenseTypes.push(typeTrimmed);
  await center.save();

  res.status(201).json({ success: true, types: center.expenseTypes });
});

exports.updateExpenseType = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { oldType, newType } = req.body;
  if (!oldType || !newType) {
    return next(new ErrorHandler('oldType and newType are required', 400));
  }

  const oldIndex = center.expenseTypes?.indexOf(oldType) ?? -1;
  if (oldIndex === -1) {
    return next(new ErrorHandler('Type not found', 404));
  }

  const newTypeTrimmed = String(newType).trim();
  if (!newTypeTrimmed) {
    return next(new ErrorHandler('newType cannot be empty', 400));
  }
  if (center.expenseTypes.includes(newTypeTrimmed) && newTypeTrimmed !== oldType) {
    return next(new ErrorHandler('New type already exists', 400));
  }

  center.expenseTypes[oldIndex] = newTypeTrimmed;

  await Promise.all([
    CenterExpense.updateMany(
      { center: req.params.id, expenseType: oldType },
      { expenseType: newTypeTrimmed }
    ),
    RecurringExpenseConcept.updateMany(
      { center: req.params.id, expenseType: oldType },
      { expenseType: newTypeTrimmed }
    ),
  ]);

  await center.save();

  res.status(200).json({ success: true, types: center.expenseTypes });
});

exports.deleteExpenseType = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { type } = req.body;
  if (!type) {
    return next(new ErrorHandler('Type is required', 400));
  }

  if (normalizeExpenseType(type) === 'Sueldos') {
    return next(new ErrorHandler('Sueldos type is mandatory and cannot be deleted', 400));
  }

  const index = center.expenseTypes?.indexOf(type) ?? -1;
  if (index === -1) {
    return next(new ErrorHandler('Type not found', 404));
  }

  center.expenseTypes.splice(index, 1);
  await center.save();

  const fallbackType = center.expenseTypes[0] || 'Otros';
  await Promise.all([
    CenterExpense.updateMany(
      { center: req.params.id, expenseType: type },
      { expenseType: fallbackType }
    ),
    RecurringExpenseConcept.updateMany(
      { center: req.params.id, expenseType: type },
      { expenseType: fallbackType }
    ),
  ]);

  res.status(200).json({ success: true, types: center.expenseTypes });
});

exports.getCenterExpenseCategories = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('expenseCategories');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  res.status(200).json({
    success: true,
    categories: center.expenseCategories || [],
  });
});

exports.addExpenseCategory = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { category } = req.body;
  if (!category || !String(category).trim()) {
    return next(new ErrorHandler('Category is required', 400));
  }

  const categoryTrimmed = String(category).trim();
  if (center.expenseCategories.includes(categoryTrimmed)) {
    return next(new ErrorHandler('Category already exists', 400));
  }

  center.expenseCategories.push(categoryTrimmed);
  await center.save();

  res.status(201).json({
    success: true,
    categories: center.expenseCategories,
  });
});

exports.updateExpenseCategory = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { oldCategory, newCategory } = req.body;
  if (!oldCategory || !newCategory) {
    return next(new ErrorHandler('oldCategory and newCategory are required', 400));
  }

  const oldIndex = center.expenseCategories.indexOf(oldCategory);
  if (oldIndex === -1) {
    return next(new ErrorHandler('Category not found', 404));
  }

  const newCategoryTrimmed = String(newCategory).trim();
  if (center.expenseCategories.includes(newCategoryTrimmed) && newCategoryTrimmed !== oldCategory) {
    return next(new ErrorHandler('New category already exists', 400));
  }

  center.expenseCategories[oldIndex] = newCategoryTrimmed;
  
  // Update all expenses with this category
  await CenterExpense.updateMany(
    { center: req.params.id, category: oldCategory },
    { category: newCategoryTrimmed }
  );

  await center.save();

  res.status(200).json({
    success: true,
    categories: center.expenseCategories,
  });
});

exports.deleteExpenseCategory = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { category } = req.body;
  if (!category) {
    return next(new ErrorHandler('Category is required', 400));
  }

  const index = center.expenseCategories.indexOf(category);
  if (index === -1) {
    return next(new ErrorHandler('Category not found', 404));
  }

  center.expenseCategories.splice(index, 1);
  await center.save();

  res.status(200).json({
    success: true,
    categories: center.expenseCategories,
  });
});

exports.getBalanceRange = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const fromMonth = typeof req.query.from === 'string' && req.query.from ? req.query.from : null;
  const toMonth = typeof req.query.to === 'string' && req.query.to ? req.query.to : null;

  if (!fromMonth || !toMonth) {
    return next(new ErrorHandler('from and to query params are required (YYYY-MM)', 400));
  }
  assertMonthFormat(fromMonth);
  assertMonthFormat(toMonth);

  if (fromMonth > toMonth) {
    return next(new ErrorHandler('from must be <= to', 400));
  }

  // Build list of months between from and to (inclusive)
  const months = [];
  let cursor = fromMonth;
  while (cursor <= toMonth) {
    months.push(cursor);
    const [y, m] = cursor.split('-').map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    cursor = next;
    if (months.length > 36) break; // safety cap
  }

  const excludeInvestment = wantsInvestmentExcluded(req.query);
  const monthlyData = await Promise.all(
    months.map(async (month) => {
      const [manualExpenses, salaryExpenses] = await Promise.all([
        CenterExpense.find({ center: req.params.id, month }).select(
          'concept amount expenseType entryType incomeCategory incomeItem category date'
        ),
        buildSalaryExpensesForMonth({ centerId: req.params.id, month }),
      ]);

      const summary = buildExpensesSummary({
        manualExpenses: withoutInvestment(manualExpenses, excludeInvestment),
        salaryExpenses,
      });
      return { month, ...summary };
    })
  );

  res.status(200).json({
    success: true,
    months,
    monthly: monthlyData,
  });
});

// ─── KPI Objectives ──────────────────────────────────────────────────────────

const ALLOWED_KPI_KEYS = [
  'facturacion',
  'costes',
  'beneficio_neto',
  'ticket_medio',
  'tarifas_activas',
  'nuevas_altas',
  'altas_bajas_plus',
  'bajas_mensuales',
  'retencion_socios',
  'faltas_asistencia',
  'capacidad_clases',
  'nota_cuadro_mandos',
  'nota_revision_clases',
  'eventos_anio',
  'promociones_anio',
  'inversion_anual',
  'online_resenas',
  'online_stories_min_dia',
  'online_publicaciones_min_mes',
];

exports.getCenterKpiObjectives = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const year = parseInt(req.query.year, 10);
  if (!year || year < 2000 || year > 2100) {
    return next(new ErrorHandler('Valid year query param is required', 400));
  }

  const doc = await CenterKpiObjectives.findOne({ center: req.params.id, year });

  // Return objectives or empty defaults for all allowed keys
  const objectivesMap = {};
  if (doc) {
    for (const obj of doc.objectives) {
      objectivesMap[obj.key] = obj.monthly;
    }
  }

  const objectives = ALLOWED_KPI_KEYS.map((key) => ({
    key,
    monthly: objectivesMap[key] ?? Array(12).fill(null),
  }));

  res.status(200).json({ success: true, year, objectives });
});

exports.upsertCenterKpiObjectives = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id);
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const year = parseInt(req.body.year, 10);
  if (!year || year < 2000 || year > 2100) {
    return next(new ErrorHandler('Valid year in body is required', 400));
  }

  const incoming = Array.isArray(req.body.objectives) ? req.body.objectives : [];

  // Validate and sanitise
  const objectives = ALLOWED_KPI_KEYS.map((key) => {
    const found = incoming.find((o) => o.key === key);
    const monthly = Array.isArray(found?.monthly) && found.monthly.length === 12
      ? found.monthly.map((v) => (v === null || v === undefined ? null : Number(v)))
      : Array(12).fill(null);
    return { key, monthly };
  });

  const doc = await CenterKpiObjectives.findOneAndUpdate(
    { center: req.params.id, year },
    { center: req.params.id, year, objectives },
    { upsert: true, new: true, runValidators: true }
  );

  res.status(200).json({ success: true, year, objectives: doc.objectives });
});

// ─── Tariff Groups ────────────────────────────────────────────────────────────

exports.getCenterTariffGroups = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const groups = await CenterTariffGroup.find({ center: req.params.id }).sort({ order: 1, name: 1 });
  res.status(200).json({ success: true, groups });
});

exports.createCenterTariffGroup = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const name = String(req.body?.name || '').trim();
  if (!name) return next(new ErrorHandler('name is required', 400));

  const count = await CenterTariffGroup.countDocuments({ center: req.params.id });

  const group = await CenterTariffGroup.create({
    center: req.params.id,
    name,
    order: count,
    active: true,
    items: [],
  });

  res.status(201).json({ success: true, group });
});

exports.updateCenterTariffGroup = catchAsyncErrors(async (req, res, next) => {
  const group = await CenterTariffGroup.findOne({ _id: req.params.groupId, center: req.params.id });
  if (!group) return next(new ErrorHandler('Tariff group not found', 404));

  if (req.body?.name !== undefined) {
    const name = String(req.body.name).trim();
    if (!name) return next(new ErrorHandler('name cannot be empty', 400));
    group.name = name;
  }
  if (req.body?.order !== undefined) group.order = Number(req.body.order);
  if (req.body?.active !== undefined) group.active = Boolean(req.body.active);

  await group.save();
  res.status(200).json({ success: true, group });
});

exports.deleteCenterTariffGroup = catchAsyncErrors(async (req, res, next) => {
  const deleted = await CenterTariffGroup.findOneAndDelete({ _id: req.params.groupId, center: req.params.id });
  if (!deleted) return next(new ErrorHandler('Tariff group not found', 404));
  res.status(200).json({ success: true, message: 'Group deleted' });
});

// Valida los campos de capacidad de una tarifa. Devuelve { error } o { values }.
function parseTariffCapacityFields(body = {}) {
  const values = {};
  if (body.classesPerMonth !== undefined) {
    if (body.classesPerMonth === null || body.classesPerMonth === '') {
      values.classesPerMonth = null;
    } else {
      const n = Number(body.classesPerMonth);
      if (!Number.isInteger(n) || n < 0) return { error: 'classesPerMonth debe ser un entero >= 0 o null' };
      values.classesPerMonth = n;
    }
  }
  for (const key of ['unlimited', 'excludeFromCapacity']) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== 'boolean') return { error: `${key} debe ser booleano` };
      values[key] = body[key];
    }
  }
  if (body.allowances !== undefined) {
    if (!Array.isArray(body.allowances)) return { error: 'allowances debe ser una lista' };
    const allowances = [];
    for (const raw of body.allowances) {
      const pools = Array.isArray(raw?.pools) ? [...new Set(raw.pools.map(String))] : [];
      if (pools.length === 0) return { error: 'Cada reparto necesita al menos una bolsa' };
      if (!pools.every((id) => mongoose.Types.ObjectId.isValid(id))) return { error: 'Bolsa no válida en un reparto' };
      const unlimited = raw.unlimited === true;
      let classesPerMonth = null;
      if (!unlimited) {
        const n = Number(raw.classesPerMonth);
        if (raw.classesPerMonth === null || raw.classesPerMonth === '' || raw.classesPerMonth === undefined || !Number.isInteger(n) || n < 0) {
          return { error: 'Cada reparto necesita clases/mes (entero >= 0) o ilimitada' };
        }
        classesPerMonth = n;
      }
      allowances.push({ pools, classesPerMonth, unlimited });
    }
    values.allowances = allowances;
  }
  return { values };
}

exports.addCenterTariffItem = catchAsyncErrors(async (req, res, next) => {
  const group = await CenterTariffGroup.findOne({ _id: req.params.groupId, center: req.params.id });
  if (!group) return next(new ErrorHandler('Tariff group not found', 404));

  const name = String(req.body?.name || '').trim();
  if (!name) return next(new ErrorHandler('item name is required', 400));

  const price = req.body?.price !== undefined ? Number(req.body.price) : null;
  const rawAliases = Array.isArray(req.body?.aliases) ? req.body.aliases : [];
  const aliases = rawAliases
    .map((a) => String(a).trim())
    .filter(Boolean);

  const capacity = parseTariffCapacityFields(req.body);
  if (capacity.error) return next(new ErrorHandler(capacity.error, 400));

  group.items.push({
    name,
    price: price !== null && Number.isFinite(price) ? price : null,
    aliases,
    active: true,
    ...capacity.values,
  });
  await group.save();
  res.status(200).json({ success: true, group });
});

exports.updateCenterTariffItem = catchAsyncErrors(async (req, res, next) => {
  const group = await CenterTariffGroup.findOne({ _id: req.params.groupId, center: req.params.id });
  if (!group) return next(new ErrorHandler('Tariff group not found', 404));

  const item = group.items.id(req.params.itemId);
  if (!item) return next(new ErrorHandler('Tariff item not found', 404));

  if (req.body?.name !== undefined) {
    const name = String(req.body.name).trim();
    if (!name) return next(new ErrorHandler('name cannot be empty', 400));
    item.name = name;
  }
  if (req.body?.price !== undefined) {
    const p = Number(req.body.price);
    item.price = Number.isFinite(p) ? p : null;
  }
  if (req.body?.aliases !== undefined) {
    item.aliases = Array.isArray(req.body.aliases)
      ? req.body.aliases.map((a) => String(a).trim()).filter(Boolean)
      : [];
  }
  if (req.body?.active !== undefined) item.active = Boolean(req.body.active);

  const capacity = parseTariffCapacityFields(req.body);
  if (capacity.error) return next(new ErrorHandler(capacity.error, 400));
  Object.assign(item, capacity.values);

  await group.save();
  res.status(200).json({ success: true, group });
});

exports.deleteCenterTariffItem = catchAsyncErrors(async (req, res, next) => {
  const group = await CenterTariffGroup.findOne({ _id: req.params.groupId, center: req.params.id });
  if (!group) return next(new ErrorHandler('Tariff group not found', 404));

  const item = group.items.id(req.params.itemId);
  if (!item) return next(new ErrorHandler('Tariff item not found', 404));

  item.deleteOne();
  await group.save();
  res.status(200).json({ success: true, group });
});

exports.deleteAllCenterIncomesByMonth = catchAsyncErrors(async (req, res, next) => {
  const center = await Center.findById(req.params.id).select('_id');
  if (!center) return next(new ErrorHandler('Center not found', 404));

  const { month } = req.query;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return next(new ErrorHandler('month query param required (format: YYYY-MM)', 400));
  }

  const result = await CenterExpense.deleteMany({
    center: req.params.id,
    month,
    entryType: 'income'
  });

  res.status(200).json({
    success: true,
    deletedCount: result.deletedCount
  });
});

exports._computeOccurrencesForCenter = _computeOccurrencesForCenter;
