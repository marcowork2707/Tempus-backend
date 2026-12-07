const mongoose = require('mongoose');

// Candidatos de un proceso de contratación de un centro (solo admins).
// La entrevista se guarda como mapas flexibles (clave de pregunta -> nota / casilla)
// para poder retocar el guion en el frontend sin migraciones.
// El CV se guarda en MongoDB igual que StaffDocument (Railway no tiene disco persistente).
const hiringCandidateSchema = new mongoose.Schema(
  {
    center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    phone: { type: String, trim: true, default: '', maxlength: 40 },
    email: { type: String, trim: true, default: '', maxlength: 160 },
    position: { type: String, trim: true, default: 'Coach', maxlength: 120 },
    status: {
      type: String,
      enum: ['pendiente', 'entrevistado', 'finalista', 'descartado', 'contratado'],
      default: 'pendiente',
    },
    interviewDate: { type: Date, default: null },
    // Notas por pregunta del guion: { q1: '...', q9: '...' }
    answers: { type: Map, of: String, default: {} },
    // Casillas del guion (observaciones de la prueba práctica, señales de alerta…)
    checks: { type: Map, of: Boolean, default: {} },
    // Valoración 1-5 por criterio: { technical: 4, explain: 5, ... }
    scores: { type: Map, of: Number, default: {} },
    requirements: {
      availability: { type: Boolean, default: false },
      qualification: { type: Boolean, default: false },
      safety: { type: Boolean, default: false },
    },
    observations: { type: String, default: '', maxlength: 20000 },
    cv: {
      originalName: { type: String, default: '' },
      mimeType: { type: String, default: '' },
      size: { type: Number, default: 0 },
      uploadedAt: { type: Date, default: null },
      // select:false para que los listados no arrastren el binario.
      data: { type: Buffer, select: false },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

hiringCandidateSchema.index({ center: 1, createdAt: -1 });

module.exports = mongoose.model('HiringCandidate', hiringCandidateSchema);
