const mongoose = require('mongoose');
const HiringCandidate = require('../models/HiringCandidate');
const ErrorHandler = require('../utils/errorHandler');
const catchAsyncErrors = require('../utils/catchAsyncErrors');

const STATUSES = ['pendiente', 'entrevistado', 'finalista', 'descartado', 'contratado'];
const SCORE_KEYS = ['technical', 'explain', 'correct', 'adapt', 'communication', 'group', 'fit'];
const KEY_RE = /^[a-zA-Z0-9_-]{1,64}$/;

const toPlainMap = (value) => {
  if (!value) return {};
  if (value instanceof Map) return Object.fromEntries(value);
  return { ...value };
};

const toCandidate = (doc) => ({
  _id: doc._id,
  name: doc.name,
  phone: doc.phone || '',
  email: doc.email || '',
  position: doc.position || 'Coach',
  status: doc.status,
  interviewDate: doc.interviewDate || null,
  answers: toPlainMap(doc.answers),
  checks: toPlainMap(doc.checks),
  scores: toPlainMap(doc.scores),
  requirements: {
    availability: Boolean(doc.requirements?.availability),
    qualification: Boolean(doc.requirements?.qualification),
    safety: Boolean(doc.requirements?.safety),
  },
  observations: doc.observations || '',
  cv: doc.cv?.originalName
    ? { originalName: doc.cv.originalName, mimeType: doc.cv.mimeType, size: doc.cv.size, uploadedAt: doc.cv.uploadedAt }
    : null,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

const assertValidIds = (ids, next) => {
  if (!ids.every((id) => mongoose.Types.ObjectId.isValid(id))) {
    next(new ErrorHandler('Identificador no valido', 400));
    return false;
  }
  return true;
};

const cleanStringMap = (input, maxLength) => {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const [key, value] of Object.entries(input)) {
    if (!KEY_RE.test(key)) continue;
    const text = String(value ?? '').slice(0, maxLength);
    if (text.trim()) out[key] = text;
  }
  return out;
};

const cleanBoolMap = (input) => {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const [key, value] of Object.entries(input)) {
    if (KEY_RE.test(key) && value === true) out[key] = true;
  }
  return out;
};

const cleanScores = (input) => {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const key of SCORE_KEYS) {
    const n = Number(input[key]);
    if (Number.isInteger(n) && n >= 1 && n <= 5) out[key] = n;
  }
  return out;
};

// Solo se aplican los campos presentes en el body.
const buildUpdate = (body) => {
  const update = {};
  if (body.name !== undefined) update.name = String(body.name || '').trim();
  if (body.phone !== undefined) update.phone = String(body.phone || '').trim();
  if (body.email !== undefined) update.email = String(body.email || '').trim();
  if (body.position !== undefined) update.position = String(body.position || '').trim() || 'Coach';
  if (body.status !== undefined && STATUSES.includes(body.status)) update.status = body.status;
  if (body.interviewDate !== undefined) {
    const date = body.interviewDate ? new Date(body.interviewDate) : null;
    update.interviewDate = date && !Number.isNaN(date.getTime()) ? date : null;
  }
  if (body.answers !== undefined) update.answers = cleanStringMap(body.answers, 5000);
  if (body.checks !== undefined) update.checks = cleanBoolMap(body.checks);
  if (body.scores !== undefined) update.scores = cleanScores(body.scores);
  if (body.requirements !== undefined) {
    update.requirements = {
      availability: body.requirements?.availability === true,
      qualification: body.requirements?.qualification === true,
      safety: body.requirements?.safety === true,
    };
  }
  if (body.observations !== undefined) update.observations = String(body.observations || '').slice(0, 20000);
  return update;
};

exports.listCandidates = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId } = req.params;
  if (!assertValidIds([centerId], next)) return;
  const candidates = await HiringCandidate.find({ center: centerId }).sort({ createdAt: -1 }).lean();
  res.status(200).json({ success: true, candidates: candidates.map(toCandidate) });
});

exports.createCandidate = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId } = req.params;
  if (!assertValidIds([centerId], next)) return;
  const update = buildUpdate(req.body || {});
  if (!update.name) return next(new ErrorHandler('El nombre del candidato es obligatorio', 400));
  const userId = req.user._id || req.user.id;
  const doc = await HiringCandidate.create({ ...update, center: centerId, createdBy: userId, updatedBy: userId });
  res.status(201).json({ success: true, candidate: toCandidate(doc.toObject()) });
});

exports.updateCandidate = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId, candidateId } = req.params;
  if (!assertValidIds([centerId, candidateId], next)) return;
  const update = buildUpdate(req.body || {});
  if (update.name !== undefined && !update.name) {
    return next(new ErrorHandler('El nombre del candidato es obligatorio', 400));
  }
  update.updatedBy = req.user._id || req.user.id;
  const doc = await HiringCandidate.findOneAndUpdate(
    { _id: candidateId, center: centerId },
    { $set: update },
    { new: true, runValidators: true }
  ).lean();
  if (!doc) return next(new ErrorHandler('Candidato no encontrado', 404));
  res.status(200).json({ success: true, candidate: toCandidate(doc) });
});

exports.deleteCandidate = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId, candidateId } = req.params;
  if (!assertValidIds([centerId, candidateId], next)) return;
  const deleted = await HiringCandidate.findOneAndDelete({ _id: candidateId, center: centerId });
  if (!deleted) return next(new ErrorHandler('Candidato no encontrado', 404));
  res.status(200).json({ success: true, message: 'Candidato eliminado' });
});

exports.uploadCandidateCv = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId, candidateId } = req.params;
  if (!assertValidIds([centerId, candidateId], next)) return;
  if (!req.file) return next(new ErrorHandler('Adjunta un archivo', 400));
  // Multer entrega el nombre en latin1; lo recodificamos a UTF-8 para conservar tildes y eñes.
  const originalName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const doc = await HiringCandidate.findOneAndUpdate(
    { _id: candidateId, center: centerId },
    {
      $set: {
        cv: {
          originalName,
          mimeType: req.file.mimetype,
          size: req.file.size,
          uploadedAt: new Date(),
          data: req.file.buffer,
        },
        updatedBy: req.user._id || req.user.id,
      },
    },
    { new: true }
  ).lean();
  if (!doc) return next(new ErrorHandler('Candidato no encontrado', 404));
  res.status(200).json({ success: true, candidate: toCandidate(doc) });
});

exports.downloadCandidateCv = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId, candidateId } = req.params;
  if (!assertValidIds([centerId, candidateId], next)) return;
  const doc = await HiringCandidate.findOne({ _id: candidateId, center: centerId }).select('+cv.data');
  if (!doc || !doc.cv?.data || !doc.cv.originalName) return next(new ErrorHandler('El candidato no tiene CV', 404));
  res.set({
    'Content-Type': doc.cv.mimeType || 'application/octet-stream',
    'Content-Length': doc.cv.data.length,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.cv.originalName)}`,
  });
  res.status(200).send(doc.cv.data);
});

exports.deleteCandidateCv = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId, candidateId } = req.params;
  if (!assertValidIds([centerId, candidateId], next)) return;
  const doc = await HiringCandidate.findOneAndUpdate(
    { _id: candidateId, center: centerId },
    { $unset: { cv: '' }, $set: { updatedBy: req.user._id || req.user.id } },
    { new: true }
  ).lean();
  if (!doc) return next(new ErrorHandler('Candidato no encontrado', 404));
  res.status(200).json({ success: true, candidate: toCandidate(doc) });
});

// ─── Guion de entrevista editable por centro ─────────────────────────────────
const HiringTemplate = require('../models/HiringTemplate');

const str = (value, max) => String(value ?? '').slice(0, max);
const safeId = (value, fallback) => (KEY_RE.test(String(value || '')) ? String(value) : fallback);
const arr = (value, max) => (Array.isArray(value) ? value.slice(0, max) : []);
let idSeq = 0;
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${(idSeq++).toString(36)}`;

const cleanCheck = (c) => ({ id: safeId(c?.id, newId('c')), text: str(c?.text, 1000).trim(), hint: str(c?.hint, 1000) });

const sanitizeTemplate = (input) => {
  if (!input || typeof input !== 'object' || !Array.isArray(input.blocks)) return null;
  const blocks = arr(input.blocks, 30).map((b) => {
    const block = {
      id: safeId(b?.id, newId('b')),
      title: str(b?.title, 300).trim() || 'Apartado',
      minutes: Math.max(0, Math.min(240, Math.round(Number(b?.minutes) || 0))),
      intro: arr(b?.intro, 30).map((p) => str(p, 4000)).filter((p) => p.trim()),
      script: str(b?.script, 6000),
      note: str(b?.note, 3000),
      questions: arr(b?.questions, 80)
        .map((q) => ({ id: safeId(q?.id, newId('q')), text: str(q?.text, 2000).trim(), hint: str(q?.hint, 2000) }))
        .filter((q) => q.text),
      checkGroups: arr(b?.checkGroups, 20).map((g) => ({
        id: safeId(g?.id, newId('g')),
        title: str(g?.title, 300),
        description: str(g?.description, 2000),
        checks: arr(g?.checks, 60).map(cleanCheck).filter((c) => c.text),
      })),
    };
    if (b?.coachTest && typeof b.coachTest === 'object') {
      block.coachTest = {
        title: str(b.coachTest.title, 300),
        format: str(b.coachTest.format, 300),
        exercises: arr(b.coachTest.exercises, 30)
          .map((e) => ({ name: str(e?.name, 300).trim(), focus: str(e?.focus, 1000) }))
          .filter((e) => e.name),
      };
    }
    return block;
  });
  return {
    blocks,
    redFlags: arr(input.redFlags, 60).map(cleanCheck).filter((c) => c.text),
    advice: arr(input.advice, 30).map((a) => str(a, 2000)).filter((a) => a.trim()),
  };
};

exports.getHiringTemplate = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId } = req.params;
  if (!assertValidIds([centerId], next)) return;
  const doc = await HiringTemplate.findOne({ center: centerId }).lean();
  res.status(200).json({ success: true, template: doc?.template || null, updatedAt: doc?.updatedAt || null });
});

exports.saveHiringTemplate = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId } = req.params;
  if (!assertValidIds([centerId], next)) return;
  const template = sanitizeTemplate(req.body?.template);
  if (!template) return next(new ErrorHandler('Guion no valido', 400));
  const doc = await HiringTemplate.findOneAndUpdate(
    { center: centerId },
    { $set: { template, updatedBy: req.user._id || req.user.id } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).lean();
  res.status(200).json({ success: true, template: doc.template, updatedAt: doc.updatedAt });
});

// Vuelve al guion por defecto (borra el personalizado del centro).
exports.resetHiringTemplate = catchAsyncErrors(async (req, res, next) => {
  const { id: centerId } = req.params;
  if (!assertValidIds([centerId], next)) return;
  await HiringTemplate.deleteOne({ center: centerId });
  res.status(200).json({ success: true, template: null });
});
