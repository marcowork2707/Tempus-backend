const express = require('express');
const multer = require('multer');
const router = express.Router();

const {
  getPublicCenters,
  getAllCenters,
  getCenterById,
  createCenter,
  updateCenter,
  updateChecklistTemplates,
  deleteCenter,
  getCenterUsers,
  addUserToCenter,
  updateUserCenterRole,
  removeUserFromCenter,
  getWaitlistTariffTypes,
  createWaitlistTariffType,
  deleteWaitlistTariffType,
  getCenterWaitlistEntries,
  getCenterWaitlistHistory,
  createCenterWaitlistEntry,
  updateCenterWaitlistEntry,
  deleteCenterWaitlistEntry,
  getCenterExtraIncentives,
  createCenterExtraIncentive,
  deleteCenterExtraIncentive,
  getCenterRecurringIncentiveRules,
  createCenterRecurringIncentiveRule,
  updateCenterRecurringIncentiveRule,
  deleteCenterRecurringIncentiveRule,
  applyRecurringIncentivesForMonth,
  getCenterPayroll,
  getCenterMonthlyOvertimeSummary,
  upsertCenterPayrollEntry,
  deleteCenterPayrollEntry,
  getCenterOvertimeBank,
  settleCenterOvertimeMonth,
  undoCenterOvertimeSettlement,
  getCenterExpensesSummary,
  previewCenterExpenseProration,
  createCenterExpense,
  importCenterIncomeCsv,
  updateCenterExpense,
  deleteCenterExpense,
  getCenterRecurringExpenseConcepts,
  createCenterRecurringExpenseConcept,
  updateCenterRecurringExpenseConcept,
  deleteCenterRecurringExpenseConcept,
  toggleExpenseChecked,
  getCenterExpenseTypes,
  addExpenseType,
  updateExpenseType,
  deleteExpenseType,
  getCenterExpenseCategories,
  addExpenseCategory,
  updateExpenseCategory,
  deleteExpenseCategory,
  getCenterWeeklyPlanning,
  createCenterWeeklyPlanning,
  getCenterDashboardReview,
  upsertCenterDashboardReview,
  getCenterShifts,
  createShift,
  updateShift,
  deleteShift,
  getWorkerShifts,
  assignWorkerShift,
  deleteWorkerShift,
  getCenterChecklists,
  // Shift patterns
  getShiftPatterns,
  createShiftPattern,
  updateShiftPattern,
  deleteShiftPattern,
  upsertShiftOverride,
  deleteShiftOverride,
  swapShiftDay,
  getShiftCalendar,
  getCenterActivityDates,
  getVacationRequests,
  createVacationRequest,
  reviewVacationRequest,
  deleteVacationRequest,
  getVacationConflictRules,
  createVacationConflictRule,
  deleteVacationConflictRule,
  getBalanceRange,
  getCenterKpiObjectives,
  upsertCenterKpiObjectives,
  getCenterTariffGroups,
  createCenterTariffGroup,
  updateCenterTariffGroup,
  deleteCenterTariffGroup,
  addCenterTariffItem,
  updateCenterTariffItem,
  deleteCenterTariffItem,
  deleteAllCenterIncomesByMonth,
} = require('../controllers/centerController');

const {
  listStaffDocuments,
  uploadStaffDocument,
  downloadStaffDocument,
  deleteStaffDocument,
} = require('../controllers/staffDocumentController');
const {
  listCandidates,
  createCandidate,
  updateCandidate,
  deleteCandidate,
  uploadCandidateCv,
  downloadCandidateCv,
  deleteCandidateCv,
  getHiringTemplate,
  saveHiringTemplate,
  resetHiringTemplate,
} = require('../controllers/hiringController');
const ErrorHandler = require('../utils/errorHandler');

const { isAuthenticatedUser, authorizeRoles } = require('../middleware/auth');

// Documentos de personal: memoryStorage (filesystem efimero en Railway), se persisten en Mongo.
const STAFF_DOC_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
];
const STAFF_DOC_EXTENSIONS = /\.(pdf|docx|txt)$/i;
const STAFF_DOC_TYPE_ERROR = 'Solo se admiten PDF, DOCX o TXT';

const staffDocUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    // Algunos navegadores envian un mimetype generico: aceptamos tambien por extension.
    const name = Buffer.from(file.originalname || '', 'latin1').toString('utf8');
    const okMime = STAFF_DOC_MIME_TYPES.includes(file.mimetype);
    const genericMime = !file.mimetype || file.mimetype === 'application/octet-stream';
    if (okMime || (genericMime && STAFF_DOC_EXTENSIONS.test(name))) return cb(null, true);
    return cb(new ErrorHandler(STAFF_DOC_TYPE_ERROR, 400));
  },
}).single('file');

// Traduce los errores de multer a 400 con mensaje en espanol.
const handleStaffDocUpload = (req, res, next) => {
  staffDocUpload(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'El archivo supera los 10 MB' : STAFF_DOC_TYPE_ERROR;
      return next(new ErrorHandler(message, 400));
    }
    return next(err);
  });
};

// CV de candidatos: igual que los documentos de personal, pero admite también .doc e imágenes.
const CV_MIME_TYPES = [
  ...STAFF_DOC_MIME_TYPES,
  'application/msword',
  'image/jpeg',
  'image/png',
];
const CV_EXTENSIONS = /\.(pdf|docx?|txt|jpe?g|png)$/i;
const CV_TYPE_ERROR = 'Solo se admiten PDF, Word, TXT, JPG o PNG';

const cvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const name = Buffer.from(file.originalname || '', 'latin1').toString('utf8');
    const okMime = CV_MIME_TYPES.includes(file.mimetype);
    const genericMime = !file.mimetype || file.mimetype === 'application/octet-stream';
    if (okMime || (genericMime && CV_EXTENSIONS.test(name))) return cb(null, true);
    return cb(new ErrorHandler(CV_TYPE_ERROR, 400));
  },
}).single('file');

const handleCvUpload = (req, res, next) => {
  cvUpload(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? 'El archivo supera los 10 MB' : CV_TYPE_ERROR;
      return next(new ErrorHandler(message, 400));
    }
    return next(err);
  });
};

// Public route used by register form
router.get('/public', getPublicCenters);

// Protected routes
router.use(isAuthenticatedUser);

// Get all centers (admin sees all, others see assigned)
router.get('/', getAllCenters);

// Get center by ID
router.get('/:id', getCenterById);

// Create center (admin only)
router.post('/', authorizeRoles('admin'), createCenter);

// Update center (admin only)
router.put('/:id', authorizeRoles('admin'), updateCenter);

// Update checklist templates (admin only)
router.put('/:id/checklist-templates', authorizeRoles('admin'), updateChecklistTemplates);

// Delete center (admin only)
router.delete('/:id', authorizeRoles('admin'), deleteCenter);

// ─── Staff ──────────────────────────────────────────────────────────────────
router.get('/:id/users', authorizeRoles('admin'), getCenterUsers);
router.post('/:id/users', authorizeRoles('admin'), addUserToCenter);
router.put('/:id/users/:userId', authorizeRoles('admin'), updateUserCenterRole);
router.delete('/:id/users/:userId', authorizeRoles('admin'), removeUserFromCenter);
router.get('/:id/users/:userId/documents', authorizeRoles('admin'), listStaffDocuments);
router.post('/:id/users/:userId/documents', authorizeRoles('admin'), handleStaffDocUpload, uploadStaffDocument);
router.get('/:id/users/:userId/documents/:docId/download', authorizeRoles('admin'), downloadStaffDocument);
router.delete('/:id/users/:userId/documents/:docId', authorizeRoles('admin'), deleteStaffDocument);
// Contratación (solo admins): candidatos, entrevista, valoración y CV.
router.get('/:id/hiring/template', authorizeRoles('admin'), getHiringTemplate);
router.put('/:id/hiring/template', authorizeRoles('admin'), saveHiringTemplate);
router.delete('/:id/hiring/template', authorizeRoles('admin'), resetHiringTemplate);
router.get('/:id/hiring/candidates', authorizeRoles('admin'), listCandidates);
router.post('/:id/hiring/candidates', authorizeRoles('admin'), createCandidate);
router.put('/:id/hiring/candidates/:candidateId', authorizeRoles('admin'), updateCandidate);
router.delete('/:id/hiring/candidates/:candidateId', authorizeRoles('admin'), deleteCandidate);
router.post('/:id/hiring/candidates/:candidateId/cv', authorizeRoles('admin'), handleCvUpload, uploadCandidateCv);
router.get('/:id/hiring/candidates/:candidateId/cv', authorizeRoles('admin'), downloadCandidateCv);
router.delete('/:id/hiring/candidates/:candidateId/cv', authorizeRoles('admin'), deleteCandidateCv);
router.get('/:id/waitlist/tariff-types', authorizeRoles('admin', 'encargado'), getWaitlistTariffTypes);
router.post('/:id/waitlist/tariff-types', authorizeRoles('admin', 'encargado'), createWaitlistTariffType);
router.delete('/:id/waitlist/tariff-types/:typeId', authorizeRoles('admin', 'encargado'), deleteWaitlistTariffType);
router.get('/:id/waitlist/entries', authorizeRoles('admin', 'encargado'), getCenterWaitlistEntries);
router.get('/:id/waitlist/history', authorizeRoles('admin', 'encargado'), getCenterWaitlistHistory);
router.post('/:id/waitlist/entries', authorizeRoles('admin', 'encargado'), createCenterWaitlistEntry);
router.put('/:id/waitlist/entries/:entryId', authorizeRoles('admin', 'encargado'), updateCenterWaitlistEntry);
router.delete('/:id/waitlist/entries/:entryId', authorizeRoles('admin', 'encargado'), deleteCenterWaitlistEntry);
router.get('/:id/extra-incentives', authorizeRoles('admin'), getCenterExtraIncentives);
router.post('/:id/extra-incentives', authorizeRoles('admin'), createCenterExtraIncentive);
router.delete('/:id/extra-incentives/:incentiveId', authorizeRoles('admin'), deleteCenterExtraIncentive);
router.get('/:id/recurring-incentive-rules', authorizeRoles('admin'), getCenterRecurringIncentiveRules);
router.post('/:id/recurring-incentive-rules', authorizeRoles('admin'), createCenterRecurringIncentiveRule);
router.put('/:id/recurring-incentive-rules/:ruleId', authorizeRoles('admin'), updateCenterRecurringIncentiveRule);
router.delete('/:id/recurring-incentive-rules/:ruleId', authorizeRoles('admin'), deleteCenterRecurringIncentiveRule);
router.post('/:id/recurring-incentives/apply', authorizeRoles('admin'), applyRecurringIncentivesForMonth);
router.get('/:id/payroll', authorizeRoles('admin'), getCenterPayroll);
router.get('/:id/overtime-summary', authorizeRoles('admin'), getCenterMonthlyOvertimeSummary);
router.post('/:id/payroll', authorizeRoles('admin'), upsertCenterPayrollEntry);
router.delete('/:id/payroll/:entryId', authorizeRoles('admin'), deleteCenterPayrollEntry);
router.get('/:id/overtime-bank', authorizeRoles('admin'), getCenterOvertimeBank);
router.post('/:id/overtime-bank/settle', authorizeRoles('admin'), settleCenterOvertimeMonth);
router.delete('/:id/overtime-bank/settle/:settlementId', authorizeRoles('admin'), undoCenterOvertimeSettlement);
router.get('/:id/expenses', authorizeRoles('admin'), getCenterExpensesSummary);
router.post('/:id/expenses/proration-preview', authorizeRoles('admin'), previewCenterExpenseProration);
router.get('/:id/balance-range', authorizeRoles('admin'), getBalanceRange);
router.get('/:id/recurring-expenses', authorizeRoles('admin'), getCenterRecurringExpenseConcepts);
router.post('/:id/recurring-expenses', authorizeRoles('admin'), createCenterRecurringExpenseConcept);
router.put('/:id/recurring-expenses/:conceptId', authorizeRoles('admin'), updateCenterRecurringExpenseConcept);
router.delete('/:id/recurring-expenses/:conceptId', authorizeRoles('admin'), deleteCenterRecurringExpenseConcept);
router.post('/:id/expenses', authorizeRoles('admin'), createCenterExpense);
router.post('/:id/expenses/import-income-csv', authorizeRoles('admin'), importCenterIncomeCsv);
router.delete('/:id/expenses/income/delete-by-month', authorizeRoles('admin'), deleteAllCenterIncomesByMonth);
router.put('/:id/expenses/:expenseId', authorizeRoles('admin'), updateCenterExpense);
router.patch('/:id/expenses/:expenseId/toggle-checked', authorizeRoles('admin'), toggleExpenseChecked);
router.delete('/:id/expenses/:expenseId', authorizeRoles('admin'), deleteCenterExpense);
router.get('/:id/expense-types', authorizeRoles('admin'), getCenterExpenseTypes);
router.post('/:id/expense-types', authorizeRoles('admin'), addExpenseType);
router.put('/:id/expense-types', authorizeRoles('admin'), updateExpenseType);
router.delete('/:id/expense-types', authorizeRoles('admin'), deleteExpenseType);
router.get('/:id/expense-categories', authorizeRoles('admin'), getCenterExpenseCategories);
router.post('/:id/expense-categories', authorizeRoles('admin'), addExpenseCategory);
router.put('/:id/expense-categories', authorizeRoles('admin'), updateExpenseCategory);
router.delete('/:id/expense-categories', authorizeRoles('admin'), deleteExpenseCategory);
router.get('/:id/weekly-planning', authorizeRoles('admin', 'encargado', 'coach'), getCenterWeeklyPlanning);
router.post('/:id/weekly-planning', authorizeRoles('admin', 'encargado', 'coach'), createCenterWeeklyPlanning);
router.get('/:id/dashboard-review', authorizeRoles('admin', 'encargado'), getCenterDashboardReview);
router.put('/:id/dashboard-review', authorizeRoles('admin', 'encargado'), upsertCenterDashboardReview);

// ─── Shift definitions ──────────────────────────────────────────────────────
router.get('/:id/shifts', authorizeRoles('admin'), getCenterShifts);
router.post('/:id/shifts', authorizeRoles('admin'), createShift);
router.put('/:id/shifts/:shiftId', authorizeRoles('admin'), updateShift);
router.delete('/:id/shifts/:shiftId', authorizeRoles('admin'), deleteShift);

// ─── Worker shift assignments ────────────────────────────────────────────────
router.get('/:id/worker-shifts', authorizeRoles('admin'), getWorkerShifts);
router.post('/:id/worker-shifts', authorizeRoles('admin'), assignWorkerShift);
router.delete('/:id/worker-shifts/:wsId', authorizeRoles('admin'), deleteWorkerShift);

// ─── Checklist review (admin) ────────────────────────────────────────────────
router.get('/:id/checklists', authorizeRoles('admin'), getCenterChecklists);

// ─── Shift patterns (recurring schedules) ────────────────────────────────────
// Read: any authenticated user (controller filters by role)
router.get('/:id/shift-patterns', getShiftPatterns);
router.get('/:id/shift-calendar', getShiftCalendar);
router.get('/:id/activity-dates', getCenterActivityDates);
// Write: admin only
router.post('/:id/shift-patterns', authorizeRoles('admin'), createShiftPattern);
router.put('/:id/shift-patterns/:patternId', authorizeRoles('admin'), updateShiftPattern);
router.delete('/:id/shift-patterns/:patternId', authorizeRoles('admin'), deleteShiftPattern);
router.post('/:id/shift-overrides', authorizeRoles('admin'), upsertShiftOverride);
router.delete('/:id/shift-overrides/:overrideId', authorizeRoles('admin'), deleteShiftOverride);
router.post('/:id/shift-swap', authorizeRoles('admin'), swapShiftDay);
router.get('/:id/vacation-requests', getVacationRequests);
router.post('/:id/vacation-requests', createVacationRequest);
router.patch('/:id/vacation-requests/:requestId', reviewVacationRequest);
router.delete('/:id/vacation-requests/:requestId', deleteVacationRequest);
router.get('/:id/vacation-conflicts', getVacationConflictRules);
router.post('/:id/vacation-conflicts', createVacationConflictRule);
router.delete('/:id/vacation-conflicts/:ruleId', deleteVacationConflictRule);

// ─── KPI Objectives ──────────────────────────────────────────────────────────
router.get('/:id/kpi-objectives', authorizeRoles('admin'), getCenterKpiObjectives);
router.put('/:id/kpi-objectives', authorizeRoles('admin'), upsertCenterKpiObjectives);

// ─── Tariff Groups & Items ────────────────────────────────────────────────────
router.get('/:id/tariff-groups', authorizeRoles('admin'), getCenterTariffGroups);
router.post('/:id/tariff-groups', authorizeRoles('admin'), createCenterTariffGroup);
router.put('/:id/tariff-groups/:groupId', authorizeRoles('admin'), updateCenterTariffGroup);
router.delete('/:id/tariff-groups/:groupId', authorizeRoles('admin'), deleteCenterTariffGroup);
router.post('/:id/tariff-groups/:groupId/items', authorizeRoles('admin'), addCenterTariffItem);
router.put('/:id/tariff-groups/:groupId/items/:itemId', authorizeRoles('admin'), updateCenterTariffItem);
router.delete('/:id/tariff-groups/:groupId/items/:itemId', authorizeRoles('admin'), deleteCenterTariffItem);

// ─── Bolsas de clase (capacidad) ──────────────────────────────────────────────
const { getClassPools, createClassPool, createClassPoolPreset, createTariffPreset, updateClassPool, deleteClassPool } = require('../controllers/classPoolController');
router.get('/:id/class-pools', authorizeRoles('admin'), getClassPools);
router.post('/:id/class-pools', authorizeRoles('admin'), createClassPool);
router.post('/:id/class-pools/preset', authorizeRoles('admin'), createClassPoolPreset);
router.post('/:id/tariff-groups/preset', authorizeRoles('admin'), createTariffPreset);
router.put('/:id/class-pools/:poolId', authorizeRoles('admin'), updateClassPool);
router.delete('/:id/class-pools/:poolId', authorizeRoles('admin'), deleteClassPool);

// ─── Class Reviews ───────────────────────────────────────────────────────────
router.use('/:id/class-reviews', require('./classReviewRoutes'));

module.exports = router;
