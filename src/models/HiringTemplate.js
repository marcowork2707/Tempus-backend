const mongoose = require('mongoose');

// Guion de entrevista de contratación editable por centro (Personal → Contratación).
// Si un centro no tiene documento se usa el guion por defecto del frontend
// (tempus-frontend/lib/hiringInterview.ts). La estructura la valida hiringController.
const hiringTemplateSchema = new mongoose.Schema(
  {
    center: { type: mongoose.Schema.Types.ObjectId, ref: 'Center', required: true, unique: true },
    template: { type: mongoose.Schema.Types.Mixed, required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, minimize: false }
);

module.exports = mongoose.model('HiringTemplate', hiringTemplateSchema);
