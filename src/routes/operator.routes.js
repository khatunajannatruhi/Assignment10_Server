const express = require('express');
const { connectDB } = require('../config/db');
const { verifyJWT, verifyRole } = require('../middleware/auth');
const {
  REQUEST_STATUS,
  PAYMENT_STATUS,
  PROCESSING_STATUS,
  TIME_SLOTS,
} = require('../config/constants');
const CollectionRequest = require('../models/CollectionRequest');
const RecyclingCenter = require('../models/RecyclingCenter');
const { createNotification, notifyAdmins } = require('../utils/notifications');
const {
  escapeRegex,
  isValidObjectId,
  roundMoney,
  roundWeight,
} = require('../utils/helpers');

const router = express.Router();

router.use('/operator', verifyJWT, verifyRole('operator'));

// Operator Dashboard Overview + MongoDB Aggregation Charts
router.get('/operator/overview', async (req, res, next) => {
  try {
    await connectDB();
    const operatorId = req.user.id;

    const [
      totalAssigned,
      newAssigned,
      scheduledPickups,
      collectedRequests,
      completedRequests,
      categoryDistAgg,
      weightAgg,
      statusAgg,
      recentAssigned,
    ] = await Promise.all([
      CollectionRequest.countDocuments({ assignedOperatorId: operatorId }),
      CollectionRequest.countDocuments({
        assignedOperatorId: operatorId,
        status: REQUEST_STATUS.APPROVED,
      }),
      CollectionRequest.countDocuments({
        assignedOperatorId: operatorId,
        status: REQUEST_STATUS.SCHEDULED,
      }),
      CollectionRequest.countDocuments({
        assignedOperatorId: operatorId,
        status: {
          $in: [
            REQUEST_STATUS.COLLECTED,
            REQUEST_STATUS.AWAITING_PAYMENT,
            REQUEST_STATUS.PAID,
          ],
        },
      }),
      CollectionRequest.countDocuments({
        assignedOperatorId: operatorId,
        status: REQUEST_STATUS.COMPLETED,
      }),
      CollectionRequest.aggregate([
        { $match: { assignedOperatorId: operatorId } },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.categoryName',
            collectedKg: { $sum: '$items.actualWeight' },
            recycledKg: { $sum: '$items.recyclableWeight' },
          },
        },
        { $sort: { collectedKg: -1 } },
      ]),
      CollectionRequest.aggregate([
        { $match: { assignedOperatorId: operatorId } },
        { $unwind: '$items' },
        {
          $group: {
            _id: null,
            totalCollectedKg: { $sum: '$items.actualWeight' },
            totalRecycledKg: { $sum: '$items.recyclableWeight' },
          },
        },
      ]),
      CollectionRequest.aggregate([
        { $match: { assignedOperatorId: operatorId } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      CollectionRequest.find({ assignedOperatorId: operatorId })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
    ]);

    return res.json({
      stats: {
        totalAssigned,
        newAssigned,
        scheduledPickups,
        collectedRequests,
        completedRequests,
        totalCollectedKg: roundWeight(weightAgg[0]?.totalCollectedKg || 0),
        totalRecycledKg: roundWeight(weightAgg[0]?.totalRecycledKg || 0),
      },
      categoryDistribution: categoryDistAgg.map((c) => ({
        category: c._id,
        collectedKg: roundWeight(c.collectedKg),
        recycledKg: roundWeight(c.recycledKg),
      })),
      statusDistribution: statusAgg.map((s) => ({ status: s._id, count: s.count })),
      recentAssigned,
    });
  } catch (err) {
    return next(err);
  }
});

// List Requests strictly assigned to the logged-in Operator (Search + Filter + Pagination)
router.get('/operator/requests', async (req, res, next) => {
  try {
    await connectDB();
    const { search = '', status = 'all', page = '1', limit = '10' } = req.query;
    const filter = { assignedOperatorId: req.user.id };

    if (status && status !== 'all' && Object.values(REQUEST_STATUS).includes(status)) {
      filter.status = status;
    }
    if (search && String(search).trim()) {
      const rx = { $regex: escapeRegex(String(search).trim()), $options: 'i' };
      filter.$or = [
        { requestNumber: rx },
        { 'customerSnapshot.name': rx },
        { pickupAddress: rx },
        { areaName: rx },
      ];
    }

    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const safeLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 10));

    const [requests, total] = await Promise.all([
      CollectionRequest.find(filter)
        .sort({ createdAt: -1 })
        .skip((safePage - 1) * safeLimit)
        .limit(safeLimit)
        .lean(),
      CollectionRequest.countDocuments(filter),
    ]);

    return res.json({
      requests,
      pagination: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      },
    });
  } catch (err) {
    return next(err);
  }
});

// Single Assigned Request Details (strict ownership check)
router.get('/operator/requests/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid request ID.' });
    }
    await connectDB();
    const doc = await CollectionRequest.findById(id).lean();
    if (!doc) {
      return res.status(404).json({ message: 'Collection request not found.' });
    }
    if (doc.assignedOperatorId !== req.user.id) {
      return res.status(403).json({
        message: 'Access denied: this request is not assigned to you.',
      });
    }
    return res.json({ request: doc });
  } catch (err) {
    return next(err);
  }
});

// Step 2: Confirm Pickup Schedule -> status becomes SCHEDULED
router.patch('/operator/requests/:id/schedule', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { confirmedPickupDate, confirmedTimeSlot } = req.body || {};

    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid request ID.' });
    }
    if (!confirmedPickupDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(confirmedPickupDate))) {
      return res.status(400).json({ message: 'Confirmed pickup date must be in YYYY-MM-DD format.' });
    }
    if (!TIME_SLOTS.includes(confirmedTimeSlot)) {
      return res.status(400).json({ message: 'Please select a valid time slot.' });
    }

    await connectDB();
    const doc = await CollectionRequest.findById(id);
    if (!doc) {
      return res.status(404).json({ message: 'Collection request not found.' });
    }
    if (doc.assignedOperatorId !== req.user.id) {
      return res.status(403).json({ message: 'Forbidden: request belongs to another operator.' });
    }
    if (![REQUEST_STATUS.APPROVED, REQUEST_STATUS.SCHEDULED].includes(doc.status)) {
      return res.status(400).json({
        message: `Schedule can only be set for APPROVED or SCHEDULED requests (current: ${doc.status}).`,
      });
    }

    doc.confirmedPickupDate = confirmedPickupDate;
    doc.confirmedTimeSlot = confirmedTimeSlot;
    doc.status = REQUEST_STATUS.SCHEDULED;
    doc.statusHistory.push({
      status: REQUEST_STATUS.SCHEDULED,
      note: `Pickup scheduled for ${confirmedPickupDate} (${confirmedTimeSlot}).`,
      changedByRole: 'operator',
    });
    await doc.save();

    await createNotification({
      userId: doc.customerId,
      title: 'Pickup Scheduled',
      message: `Your pickup (${doc.requestNumber}) is scheduled for ${confirmedPickupDate} during ${confirmedTimeSlot}.`,
      type: 'info',
      requestId: doc._id,
    });

    return res.json({ message: 'Pickup schedule confirmed.', request: doc });
  } catch (err) {
    return next(err);
  }
});

// Step 3 & Final Fee Calculation:
// Records actual weights + proof -> marks COLLECTED in history -> computes Final Fee -> AWAITING_PAYMENT
router.patch('/operator/requests/:id/collect', async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      weights, // [{ categoryId, actualWeight }]
      collectionNotes = '',
      collectionProofImage = '',
      collectionDate,
    } = req.body || {};

    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid request ID.' });
    }
    if (!Array.isArray(weights) || weights.length === 0) {
      return res.status(400).json({ message: 'Actual collected weight for each category is required.' });
    }

    await connectDB();
    const doc = await CollectionRequest.findById(id);
    if (!doc) {
      return res.status(404).json({ message: 'Collection request not found.' });
    }
    if (doc.assignedOperatorId !== req.user.id) {
      return res.status(403).json({ message: 'Forbidden: request belongs to another operator.' });
    }
    if (doc.status !== REQUEST_STATUS.SCHEDULED) {
      return res.status(400).json({
        message: `Waste collection can only be recorded for SCHEDULED requests (current: ${doc.status}).`,
      });
    }

    const weightMap = new Map(weights.map((w) => [String(w.categoryId), Number(w.actualWeight)]));
    let finalFee = 0;

    for (const item of doc.items) {
      const actual = weightMap.get(String(item.categoryId));
      if (!Number.isFinite(actual) || actual <= 0 || actual > 50000) {
        return res.status(400).json({
          message: `Actual collected weight for ${item.categoryName} must be a positive number.`,
        });
      }
      const rounded = roundWeight(actual);
      item.actualWeight = rounded;
      // Backend calculates final fee strictly from locked category unit prices
      finalFee += rounded * item.unitPricePerKg;
    }

    const safeProof =
      typeof collectionProofImage === 'string' && collectionProofImage.trim().startsWith('http')
        ? collectionProofImage.trim()
        : '';

    const colDate = collectionDate ? new Date(collectionDate) : new Date();
    doc.collectionDate = Number.isNaN(colDate.getTime()) ? new Date() : colDate;
    doc.collectionNotes = String(collectionNotes).trim().slice(0, 600);
    doc.collectionProofImage = safeProof;
    doc.finalFee = roundMoney(finalFee);

    // Record COLLECTED milestone then advance to AWAITING_PAYMENT
    doc.statusHistory.push({
      status: REQUEST_STATUS.COLLECTED,
      note: 'Waste collected and actual weights recorded by operator.',
      changedByRole: 'operator',
    });
    doc.status = REQUEST_STATUS.AWAITING_PAYMENT;
    doc.statusHistory.push({
      status: REQUEST_STATUS.AWAITING_PAYMENT,
      note: `Final collection fee calculated: $${doc.finalFee.toFixed(2)}.`,
      changedByRole: 'system',
    });
    await doc.save();

    await createNotification({
      userId: doc.customerId,
      title: 'Waste Collected & Fee Ready',
      message: `Waste for ${doc.requestNumber} has been collected. Final fee is $${doc.finalFee.toFixed(2)} — ready for payment.`,
      type: 'success',
      requestId: doc._id,
    });

    return res.json({
      message: 'Waste collection recorded and final fee calculated.',
      request: doc,
    });
  } catch (err) {
    return next(err);
  }
});

// Recycling Management Queue (PAID or COMPLETED assigned requests)
router.get('/operator/recycling', async (req, res, next) => {
  try {
    await connectDB();
    const requests = await CollectionRequest.find({
      assignedOperatorId: req.user.id,
      status: { $in: [REQUEST_STATUS.PAID, REQUEST_STATUS.COMPLETED] },
    })
      .sort({ updatedAt: -1 })
      .lean();

    return res.json({ requests });
  } catch (err) {
    return next(err);
  }
});

// Record Sorting & Recycling per category after payment is verified (PAID -> COMPLETED)
router.patch('/operator/requests/:id/recycle', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { records, markCompleted = true } = req.body || {};
    // records: [{ categoryId, recyclableWeight, nonRecyclableWeight, recyclingCenterId, processingNotes }]

    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid request ID.' });
    }
    if (!Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ message: 'Recycling sorting records are required.' });
    }

    await connectDB();
    const doc = await CollectionRequest.findById(id);
    if (!doc) {
      return res.status(404).json({ message: 'Collection request not found.' });
    }
    if (doc.assignedOperatorId !== req.user.id) {
      return res.status(403).json({ message: 'Forbidden: request belongs to another operator.' });
    }
    if (doc.status !== REQUEST_STATUS.PAID || doc.paymentStatus !== PAYMENT_STATUS.PAID) {
      return res.status(400).json({
        message: 'Recycling processing can only be recorded after customer payment is verified (PAID).',
      });
    }

    const activeCenters = await RecyclingCenter.find({ isActive: true }).lean();
    const centerMap = new Map(activeCenters.map((c) => [c._id.toString(), c]));
    const recMap = new Map(records.map((r) => [String(r.categoryId), r]));

    for (const item of doc.items) {
      const rec = recMap.get(String(item.categoryId));
      if (!rec) continue;

      const recWeight = roundWeight(Number(rec.recyclableWeight));
      const nonRecWeight = roundWeight(Number(rec.nonRecyclableWeight));
      if (!Number.isFinite(recWeight) || recWeight < 0 || !Number.isFinite(nonRecWeight) || nonRecWeight < 0) {
        return res.status(400).json({
          message: `Weights for ${item.categoryName} must be zero or positive.`,
        });
      }

      // Challenge 4 & Section 5.2E Validation: Recyclable + Non-Recyclable == Actual Collected Weight
      const sum = roundWeight(recWeight + nonRecWeight);
      if (Math.abs(sum - item.actualWeight) > 0.01) {
        return res.status(400).json({
          message: `For ${item.categoryName}, Recyclable (${recWeight} kg) + Non-Recyclable (${nonRecWeight} kg) must equal Actual Collected Weight (${item.actualWeight} kg).`,
        });
      }

      let centerId = null;
      let centerName = '';
      if (rec.recyclingCenterId) {
        const center = centerMap.get(String(rec.recyclingCenterId));
        if (!center) {
          return res.status(400).json({ message: 'Selected recycling center is invalid or inactive.' });
        }
        centerId = center._id.toString();
        centerName = center.name;
      }

      item.recyclableWeight = recWeight;
      item.nonRecyclableWeight = nonRecWeight;
      item.recyclingCenterId = centerId;
      item.recyclingCenterName = centerName;
      item.processingNotes = String(rec.processingNotes || '').trim().slice(0, 400);
      item.processingStatus = PROCESSING_STATUS.PROCESSED;
    }

    const allProcessed = doc.items.every((it) => it.processingStatus === PROCESSING_STATUS.PROCESSED);
    if (markCompleted && !allProcessed) {
      return res.status(400).json({
        message: 'All waste categories in this request must be PROCESSED before completing.',
      });
    }

    if (markCompleted && allProcessed) {
      doc.status = REQUEST_STATUS.COMPLETED;
      doc.statusHistory.push({
        status: REQUEST_STATUS.COMPLETED,
        note: 'All waste sorted, processed, and recycled.',
        changedByRole: 'operator',
      });
    }

    await doc.save();

    if (doc.status === REQUEST_STATUS.COMPLETED) {
      await Promise.all([
        createNotification({
          userId: doc.customerId,
          title: 'Recycling Completed',
          message: `Waste from request ${doc.requestNumber} has been sorted and recycled. View the summary in your dashboard!`,
          type: 'success',
          requestId: doc._id,
        }),
        notifyAdmins({
          title: 'Collection Completed',
          message: `Operator ${req.user.name} completed recycling for ${doc.requestNumber}.`,
          type: 'success',
          requestId: doc._id,
        }),
      ]);
    }

    return res.json({
      message:
        doc.status === REQUEST_STATUS.COMPLETED
          ? 'Recycling recorded and request marked COMPLETED!'
          : 'Recycling quantities saved.',
      request: doc,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
