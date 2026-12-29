const mongoose = require('mongoose');

const wasteCategorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { type: String, required: true, trim: true },
    image: { type: String, required: true, trim: true },
    acceptedExamples: { type: [String], default: [] },
    pricePerKg: { type: Number, required: true, min: 0.01 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

wasteCategorySchema.index({ isActive: 1, name: 1 });

module.exports =
  mongoose.models.WasteCategory || mongoose.model('WasteCategory', wasteCategorySchema);
