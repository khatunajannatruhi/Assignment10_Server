const express = require('express');
const { connectDB } = require('../config/db');
const { verifyJWT, verifyRole } = require('../middleware/auth');
const {
  REQUEST_STATUS,
  PAYMENT_STATUS,
  CANCELLABLE_STATUSES,
  TIME_SLOTS,
} = require('../config/constants');
const WasteCategory = require('../models/WasteCategory');
const ServiceArea = require('../models/ServiceArea');
const CollectionRequest = require('../models/CollectionRequest');
const Transaction = require('../models/Transaction');
const { createNotification, notifyAdmins } = require('../utils/notifications');
const {
  escapeRegex,
  generateRequestNumber,
  isValidObjectId,
  roundMoney,
  roundWeight,
} = require('../utils/helpers');

const router = express.Router();

router.use('/customer', verifyJWT, verifyRole('customer'));

// Customer Dashboard Overview (calculated strictly from logged-in customer's own records)
router.get('/customer/overview', async (req, res, next) => {
  try {
    await connectDB();
    const customerId = req.user.id;

    const [
      totalRequests,
      pendingRequests,
      scheduledPickups,
      completedCollections,
      wasteAgg,
      paidAgg,
      recentRequests,
      statusAgg,
    ] = await Promise.all([
      CollectionRequest.countDocuments({ customerId }),
      CollectionRequest.countDocuments({
        customerId,
        status: { $in: [REQUEST_STATUS.REQUESTED, REQUEST_STATUS.APPROVED] },
      }),
      CollectionRequest.countDocuments({ customerId, status: REQUEST_STATUS.SCHEDULED }),
      CollectionRequest.countDocuments({ customerId, status: REQUEST_STATUS.COMPLETED }),
      CollectionRequest.aggregate([
        { $match: { customerId } },
        { $unwind: '$items' },
        { $group: { _id: null, totalWeight: { $sum: '$items.actualWeight' } } },
      ]),
      Transaction.aggregate([
        { $match: { customerId, status: PAYMENT_STATUS.PAID } },
        { $group: { _id: null, totalPaid: { $sum: '$amount' } } },
      ]),
      CollectionRequest.find({ customerId }).sort({ createdAt: -1 }).limit(5).lean(),
      CollectionRequest.aggregate([
        { $match: { customerId } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);

    return res.json({
      stats: {
        totalRequests,
        pendingRequests,
        scheduledPickups,
        completedCollections,
        totalWasteCollectedKg: roundWeight(wasteAgg[0]?.totalWeight || 0),
        totalAmountPaid: roundMoney(paidAgg[0]?.totalPaid || 0),
      },
      recentRequests,
      statusBreakdown: statusAgg.map((s) => ({ status: s._id, count: s.count })),
    });
  } catch (err) {
    return next(err);
  }
});

// Create New Waste Collection Request (Multi-category, locked Admin pricing, active area verified)
router.post('/customer/requests', async (req, res, next) => {
  try {
    await connectDB();
    const {
      items,
      areaId,
      pickupAddress,
      preferredDate,
      preferredTimeSlot,
      instructions = '',
    } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: 'Please select at least one waste category.' });
    }
    if (!areaId || !isValidObjectId(areaId)) {
      return res.status(400).json({ message: 'Please select a valid service area.' });
    }
    if (!pickupAddress || String(pickupAddress).trim().length < 5) {
      return res.status(400).json({ message: 'Pickup address must be at least 5 characters.' });
    }
    if (!preferredDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(preferredDate))) {
      return res.status(400).json({ message: 'Preferred pickup date must be in YYYY-MM-DD format.' });
    }
    const selDate = new Date(`${preferredDate}T00:00:00Z`);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    if (Number.isNaN(selDate.getTime()) || selDate < today) {
      return res.status(400).json({ message: 'Preferred pickup date cannot be in the past.' });
    }
    if (!TIME_SLOTS.includes(preferredTimeSlot)) {
      return res.status(400).json({ message: 'Please choose a valid pickup time slot.' });
    }

    const area = await ServiceArea.findOne({ _id: areaId, isActive: true }).lean();
    if (!area) {
      return res.status(400).json({ message: 'Selected service area is inactive or unavailable.' });
    }

    const categoryIds = items.map((i) => i?.categoryId).filter((id) => isValidObjectId(id));
    if (categoryIds.length !== items.length) {
      return res.status(400).json({ message: 'One or more selected categories are invalid.' });
    }

    const activeCats = await WasteCategory.find({
      _id: { $in: categoryIds },
      isActive: true,
    }).lean();
    const catMap = new Map(activeCats.map((c) => [c._id.toString(), c]));

    const builtItems = [];
    let estimatedFee = 0;

    for (const rawItem of items) {
      const cat = catMap.get(String(rawItem.categoryId));
      if (!cat) {
        return res.status(400).json({
          message: 'One or more selected waste categories are inactive or no longer exist.',
        });
      }
      const est = Number(rawItem.estimatedWeight);
      if (!Number.isFinite(est) || est < 0.5 || est > 10000) {
        return res.status(400).json({
          message: `Estimated weight for ${cat.name} must be between 0.5 kg and 10,000 kg.`,
        });
      }
      const wasteImage =
        typeof rawItem.wasteImage === 'string' && rawItem.wasteImage.trim().startsWith('http')
          ? rawItem.wasteImage.trim()
          : '';
      const estRounded = roundWeight(est);
      estimatedFee += estRounded * cat.pricePerKg;

      builtItems.push({
        categoryId: cat._id.toString(),
        categoryName: cat.name,
        unitPricePerKg: cat.pricePerKg,
        estimatedWeight: estRounded,
        description: String(rawItem.description || '').trim().slice(0, 400),
        wasteImage,
        actualWeight: 0,
        recyclableWeight: 0,
        nonRecyclableWeight: 0,
        processingStatus: 'PENDING',
      });
    }

    const requestNumber = generateRequestNumber();
    const created = await CollectionRequest.create({
      requestNumber,
      customerId: req.user.id,
      customerSnapshot: {
        name: req.user.name,
        email: req.user.email,
        phone: req.user.phone || '',
      },
      items: builtItems,
      areaId: area._id.toString(),
      areaName: area.areaName,
      city: area.city,
      pickupAddress: String(pickupAddress).trim().slice(0, 300),
      preferredDate,
      preferredTimeSlot,
      instructions: String(instructions).trim().slice(0, 600),
      estimatedFee: roundMoney(estimatedFee),
      finalFee: 0,
      status: REQUEST_STATUS.REQUESTED,
      paymentStatus: PAYMENT_STATUS.UNPAID,
      statusHistory: [
        {
          status: REQUEST_STATUS.REQUESTED,
          note: 'Collection request submitted by customer.',
          changedByRole: 'customer',
        },
      ],
    });

    await notifyAdmins({
      title: 'New Collection Request',
      message: `${req.user.name} submitted request ${requestNumber} (${area.areaName}, ${area.city}).`,
      type: 'info',
      requestId: created._id,
    });

    return res.status(201).json({
      message: 'Waste collection request submitted successfully!',
      request: created,
    });
  } catch (err) {
    return next(err);
  }
});

// List Customer's Collection Requests with search, status filter, sort & pagination
router.get('/customer/requests', async (req, res, next) => {
  try {
    await connectDB();
    const { search = '', status = 'all', sort = 'newest', page = '1', limit = '10' } = req.query;

    const filter = { customerId: req.user.id };
    if (status && status !== 'all' && Object.values(REQUEST_STATUS).includes(status)) {
      filter.status = status;
    }
    if (search && String(search).trim()) {
      const rx = { $regex: escapeRegex(String(search).trim()), $options: 'i' };
      filter.$or = [{ requestNumber: rx }, { areaName: rx }, { city: rx }];
    }

    const sortStage = sort === 'oldest' ? { createdAt: 1 } : { createdAt: -1 };
    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const safeLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 10));

    const [requests, total] = await Promise.all([
      CollectionRequest.find(filter)
        .sort(sortStage)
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

// Single Request Details (strict ownership)
router.get('/customer/requests/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid collection request ID.' });
    }
    await connectDB();
    const doc = await CollectionRequest.findById(id).lean();
    if (!doc) {
      return res.status(404).json({ message: 'Collection request not found.' });
    }
    if (doc.customerId !== req.user.id) {
      return res.status(403).json({ message: 'You can only view your own collection requests.' });
    }

    const transactions = await Transaction.find({ requestId: doc._id.toString() })
      .sort({ createdAt: -1 })
      .lean();

    return res.json({ request: doc, transactions });
  } catch (err) {
    return next(err);
  }
});

// Customer cancels request only while REQUESTED, APPROVED, or SCHEDULED
router.patch('/customer/requests/:id/cancel', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid collection request ID.' });
    }
    await connectDB();
    const doc = await CollectionRequest.findById(id);
    if (!doc) {
      return res.status(404).json({ message: 'Collection request not found.' });
    }
    if (doc.customerId !== req.user.id) {
      return res.status(403).json({ message: 'You can only cancel your own requests.' });
    }
    if (!CANCELLABLE_STATUSES.includes(doc.status)) {
      return res.status(400).json({
        message: `Requests cannot be cancelled once collection has started (current status: ${doc.status}).`,
      });
    }

    doc.status = REQUEST_STATUS.CANCELLED;
    doc.statusHistory.push({
      status: REQUEST_STATUS.CANCELLED,
      note: 'Cancelled by customer prior to collection.',
      changedByRole: 'customer',
    });
    await doc.save();

    if (doc.assignedOperatorId) {
      await createNotification({
        userId: doc.assignedOperatorId,
        title: 'Pickup Cancelled',
        message: `Customer cancelled request ${doc.requestNumber}.`,
        type: 'warning',
        requestId: doc._id,
      });
    }

    return res.json({ message: 'Collection request cancelled.', request: doc });
  } catch (err) {
    return next(err);
  }
});

// Customer Payment History
router.get('/customer/payments', async (req, res, next) => {
  try {
    await connectDB();
    const transactions = await Transaction.find({ customerId: req.user.id })
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ transactions });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
