const mongoose = require('mongoose');

const serviceAreaSchema = new mongoose.Schema(
  {
    areaName: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

serviceAreaSchema.index({ areaName: 1, city: 1 }, { unique: true });

module.exports = mongoose.models.ServiceArea || mongoose.model('ServiceArea', serviceAreaSchema);
