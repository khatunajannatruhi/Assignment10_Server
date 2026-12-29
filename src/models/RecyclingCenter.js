const mongoose = require('mongoose');

const recyclingCenterSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    location: { type: String, required: true, trim: true },
    acceptedTypes: { type: [String], default: [] },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports =
  mongoose.models.RecyclingCenter || mongoose.model('RecyclingCenter', recyclingCenterSchema);
