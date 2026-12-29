const express = require('express');
const { connectDB } = require('../config/db');
const WasteCategory = require('../models/WasteCategory');
const ServiceArea = require('../models/ServiceArea');
const RecyclingCenter = require('../models/RecyclingCenter');
const CollectionRequest = require('../models/CollectionRequest');
const { REQUEST_STATUS } = require('../config/constants');

const router = express.Router();

// Public: Active waste categories (used by Home, Services, Waste Categories & Request Pickup)
router.get('/categories', async (_req, res, next) => {
  try {
    await connectDB();
    const categories = await WasteCategory.find({ isActive: true }).sort({ createdAt: 1 }).lean();
    return res.json({ categories });
  } catch (err) {
    return next(err);
  }
});

// Public: Active service areas (used in Request Pickup)
router.get('/areas', async (_req, res, next) => {
  try {
    await connectDB();
    const areas = await ServiceArea.find({ isActive: true }).sort({ city: 1, areaName: 1 }).lean();
    return res.json({ areas });
  } catch (err) {
    return next(err);
  }
});

// Public: Active recycling centers
router.get('/centers', async (_req, res, next) => {
  try {
    await connectDB();
    const centers = await RecyclingCenter.find({ isActive: true }).sort({ name: 1 }).lean();
    return res.json({ centers });
  } catch (err) {
    return next(err);
  }
});

// Public: High-level aggregate environmental impact metrics for homepage
router.get('/impact', async (_req, res, next) => {
  try {
    await connectDB();
    const [completedCount, totals] = await Promise.all([
      CollectionRequest.countDocuments({ status: REQUEST_STATUS.COMPLETED }),
      CollectionRequest.aggregate([
        { $unwind: '$items' },
        {
          $group: {
            _id: null,
            totalCollectedKg: { $sum: '$items.actualWeight' },
            totalRecycledKg: { $sum: '$items.recyclableWeight' },
          },
        },
      ]),
    ]);

    return res.json({
      completedCollections: completedCount,
      totalCollectedKg: Math.round((totals[0]?.totalCollectedKg || 0) * 100) / 100,
      totalRecycledKg: Math.round((totals[0]?.totalRecycledKg || 0) * 100) / 100,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
