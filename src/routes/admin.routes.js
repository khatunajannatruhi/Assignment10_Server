const express = require('express');
const mongoose = require('mongoose');
const { connectDB } = require('../config/db');
const { verifyJWT, verifyRole } = require('../middleware/auth');
const {
  REQUEST_STATUS,
  PAYMENT_STATUS,
  CANCELLABLE_STATUSES,
  REASSIGNABLE_STATUSES,
} = require('../config/constants');
const User = require('../models/User');
const WasteCategory = require('../models/WasteCategory');
const ServiceArea = require('../models/ServiceArea');
const RecyclingCenter = require('../models/RecyclingCenter');
const CollectionRequest = require('../models/CollectionRequest');
const Transaction = require('../models/Transaction');
const { createNotification } = require('../utils/notifications');
const {
  escapeRegex,
  hashPasswordScrypt,
  isValidObjectId,
  roundMoney,
  roundWeight,
  sanitizeUser,
  slugify,
} = require('../utils/helpers');

const router = express.Router();

router.use('/admin', verifyJWT, verifyRole('admin'));

// ============ A. Overview & Challenge 3 Advanced MongoDB Aggregations ============
router.get('/admin/overview', async (_req, res, next) => {
  try {
    await connectDB();

    const [
      totalCustomers,
      totalOperators,
      totalCollectionRequests,
      pendingRequests,
      scheduledPickups,
      completedRequests,
      wasteTotalsAgg,
      revenueTotalAgg,
      wasteByCategoryAgg,
      monthlyRequestsAgg,
      monthlyRevenueAgg,
      areaStatsAgg,
      recyclingCentersAgg,
      statusDistAgg,
    ] = await Promise.all([
      User.countDocuments({ role: 'customer' }),
      User.countDocuments({ role: 'operator' }),
      CollectionRequest.countDocuments({}),
      CollectionRequest.countDocuments({ status: REQUEST_STATUS.REQUESTED }),
      CollectionRequest.countDocuments({ status: REQUEST_STATUS.SCHEDULED }),
      CollectionRequest.countDocuments({ status: REQUEST_STATUS.COMPLETED }),
      CollectionRequest.aggregate([
        { $unwind: '$items' },
        {
          $group: {
            _id: null,
            totalCollectedKg: { $sum: '$items.actualWeight' },
            totalRecycledKg: { $sum: '$items.recyclableWeight' },
            totalNonRecycledKg: { $sum: '$items.nonRecyclableWeight' },
          },
        },
      ]),
      Transaction.aggregate([
        { $match: { status: PAYMENT_STATUS.PAID } },
        { $group: { _id: null, totalRevenue: { $sum: '$amount' } } },
      ]),
      // Total collected & recycled waste by category
      CollectionRequest.aggregate([
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.categoryName',
            collectedKg: { $sum: '$items.actualWeight' },
            recycledKg: { $sum: '$items.recyclableWeight' },
            nonRecycledKg: { $sum: '$items.nonRecyclableWeight' },
          },
        },
        { $sort: { collectedKg: -1 } },
      ]),
      // Monthly collection requests & weight
      CollectionRequest.aggregate([
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
            requests: { $sum: 1 },
            totalWeightKg: { $sum: { $sum: '$items.actualWeight' } },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: 12 },
      ]),
      // Monthly revenue
      Transaction.aggregate([
        { $match: { status: PAYMENT_STATUS.PAID } },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m', date: { $ifNull: ['$paidAt', '$createdAt'] } },
            },
            revenue: { $sum: '$amount' },
            transactions: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: 12 },
      ]),
      // Area-wise collection statistics
      CollectionRequest.aggregate([
        {
          $group: {
            _id: { areaName: '$areaName', city: '$city' },
            requests: { $sum: 1 },
            collectedKg: { $sum: { $sum: '$items.actualWeight' } },
            revenue: {
              $sum: {
                $cond: [{ $eq: ['$paymentStatus', 'PAID'] }, '$finalFee', 0],
              },
            },
          },
        },
        { $sort: { requests: -1 } },
      ]),
      // Recycling center performance
      CollectionRequest.aggregate([
        { $unwind: '$items' },
        { $match: { 'items.recyclingCenterName': { $ne: '' } } },
        {
          $group: {
            _id: '$items.recyclingCenterName',
            processedBatches: { $sum: 1 },
            recycledKg: { $sum: '$items.recyclableWeight' },
            nonRecycledKg: { $sum: '$items.nonRecyclableWeight' },
          },
        },
        { $sort: { recycledKg: -1 } },
      ]),
      // Request status distribution
      CollectionRequest.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
    ]);

    return res.json({
      stats: {
        totalCustomers,
        totalOperators,
        totalCollectionRequests,
        pendingRequests,
        scheduledPickups,
        completedRequests,
        totalWasteCollectedKg: roundWeight(wasteTotalsAgg[0]?.totalCollectedKg || 0),
        totalRecycledWasteKg: roundWeight(wasteTotalsAgg[0]?.totalRecycledKg || 0),
        totalNonRecycledWasteKg: roundWeight(wasteTotalsAgg[0]?.totalNonRecycledKg || 0),
        totalRevenue: roundMoney(revenueTotalAgg[0]?.totalRevenue || 0),
      },
      charts: {
        wasteByCategory: wasteByCategoryAgg.map((c) => ({
          category: c._id,
          collectedKg: roundWeight(c.collectedKg),
          recycledKg: roundWeight(c.recycledKg),
          nonRecycledKg: roundWeight(c.nonRecycledKg),
        })),
        recycledVsNonRecycled: [
          { name: 'Recycled (kg)', value: roundWeight(wasteTotalsAgg[0]?.totalRecycledKg || 0) },
          { name: 'Non-Recycled (kg)', value: roundWeight(wasteTotalsAgg[0]?.totalNonRecycledKg || 0) },
        ],
        monthlyCollections: monthlyRequestsAgg.map((m) => ({
          month: m._id,
          requests: m.requests,
          totalWeightKg: roundWeight(m.totalWeightKg),
        })),
        monthlyRevenue: monthlyRevenueAgg.map((m) => ({
          month: m._id,
          revenue: roundMoney(m.revenue),
          transactions: m.transactions,
        })),
        statusDistribution: statusDistAgg.map((s) => ({
          status: s._id,
          count: s.count,
        })),
        areaStats: areaStatsAgg.map((a) => ({
          areaName: a._id.areaName,
          city: a._id.city,
          requests: a.requests,
          collectedKg: roundWeight(a.collectedKg),
          revenue: roundMoney(a.revenue),
        })),
        recyclingCenterPerformance: recyclingCentersAgg.map((rc) => ({
          centerName: rc._id,
          processedBatches: rc.processedBatches,
          recycledKg: roundWeight(rc.recycledKg),
          nonRecycledKg: roundWeight(rc.nonRecycledKg),
        })),
      },
    });
  } catch (err) {
    return next(err);
  }
});

// ============ B. Manage Waste Categories (CRUD) ============
router.get('/admin/categories', async (_req, res, next) => {
  try {
    await connectDB();
    const categories = await WasteCategory.find({}).sort({ createdAt: -1 }).lean();
    return res.json({ categories });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/categories', async (req, res, next) => {
  try {
    const {
      name,
      description,
      image,
      acceptedExamples = [],
      pricePerKg,
      isActive = true,
    } = req.body || {};

    if (!name || String(name).trim().length < 2) {
      return res.status(400).json({ message: 'Category name is required.' });
    }
    if (!description || String(description).trim().length < 10) {
      return res.status(400).json({ message: 'Description must be at least 10 characters.' });
    }
    if (!image || !String(image).trim().startsWith('http')) {
      return res.status(400).json({ message: 'A valid category image URL is required.' });
    }
    const price = Number(pricePerKg);
    if (!Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ message: 'Price per kg must be a positive number.' });
    }

    await connectDB();
    const examplesList = Array.isArray(acceptedExamples)
      ? acceptedExamples.map((e) => String(e).trim()).filter(Boolean)
      : String(acceptedExamples)
          .split(',')
          .map((e) => e.trim())
          .filter(Boolean);

    const created = await WasteCategory.create({
      name: String(name).trim(),
      slug: slugify(name),
      description: String(description).trim(),
      image: String(image).trim(),
      acceptedExamples: examplesList,
      pricePerKg: roundMoney(price),
      isActive: Boolean(isActive),
    });

    return res.status(201).json({ message: 'Waste category created.', category: created });
  } catch (err) {
    return next(err);
  }
});

router.patch('/admin/categories/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid category ID.' });

    await connectDB();
    const updates = {};
    const body = req.body || {};

    if (body.name !== undefined) {
      updates.name = String(body.name).trim();
      updates.slug = slugify(updates.name);
    }
    if (body.description !== undefined) updates.description = String(body.description).trim();
    if (body.image !== undefined) updates.image = String(body.image).trim();
    if (body.pricePerKg !== undefined) {
      const p = Number(body.pricePerKg);
      if (!Number.isFinite(p) || p <= 0) {
        return res.status(400).json({ message: 'Price per kg must be positive.' });
      }
      updates.pricePerKg = roundMoney(p);
    }
    if (body.isActive !== undefined) updates.isActive = Boolean(body.isActive);
    if (body.acceptedExamples !== undefined) {
      updates.acceptedExamples = Array.isArray(body.acceptedExamples)
        ? body.acceptedExamples.map((e) => String(e).trim()).filter(Boolean)
        : String(body.acceptedExamples)
            .split(',')
            .map((e) => e.trim())
            .filter(Boolean);
    }

    const updated = await WasteCategory.findByIdAndUpdate(id, { $set: updates }, { new: true }).lean();
    if (!updated) return res.status(404).json({ message: 'Waste category not found.' });

    return res.json({ message: 'Category updated.', category: updated });
  } catch (err) {
    return next(err);
  }
});

router.delete('/admin/categories/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid category ID.' });

    await connectDB();
    const used = await CollectionRequest.exists({ 'items.categoryId': id });
    if (used) {
      const deactivated = await WasteCategory.findByIdAndUpdate(
        id,
        { $set: { isActive: false } },
        { new: true }
      ).lean();
      return res.json({
        message: 'Category is used in existing collection records, so it was deactivated instead of deleted.',
        deactivated: true,
        category: deactivated,
      });
    }

    const deleted = await WasteCategory.findByIdAndDelete(id).lean();
    if (!deleted) return res.status(404).json({ message: 'Category not found.' });

    return res.json({ message: 'Waste category deleted.', deleted: true });
  } catch (err) {
    return next(err);
  }
});

// ============ C. Manage Operators (CRUD) ============
router.get('/admin/operators', async (req, res, next) => {
  try {
    await connectDB();
    const { search = '' } = req.query;
    const filter = { role: 'operator' };
    if (search && String(search).trim()) {
      const rx = { $regex: escapeRegex(String(search).trim()), $options: 'i' };
      filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
    }

    const [operators, statsAgg] = await Promise.all([
      User.find(filter).sort({ createdAt: -1 }).lean(),
      CollectionRequest.aggregate([
        { $match: { assignedOperatorId: { $ne: null } } },
        {
          $group: {
            _id: '$assignedOperatorId',
            totalAssigned: { $sum: 1 },
            completed: {
              $sum: { $cond: [{ $eq: ['$status', REQUEST_STATUS.COMPLETED] }, 1, 0] },
            },
            totalCollectedKg: { $sum: { $sum: '$items.actualWeight' } },
          },
        },
      ]),
    ]);

    const statMap = new Map(statsAgg.map((s) => [s._id, s]));
    const enriched = operators.map((op) => {
      const st = statMap.get(op._id.toString()) || {
        totalAssigned: 0,
        completed: 0,
        totalCollectedKg: 0,
      };
      return {
        ...sanitizeUser(op),
        stats: {
          totalAssigned: st.totalAssigned,
          completed: st.completed,
          totalCollectedKg: roundWeight(st.totalCollectedKg),
        },
      };
    });

    return res.json({ operators: enriched });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/operators', async (req, res, next) => {
  try {
    const { name, email, phone, password } = req.body || {};
    if (!name || String(name).trim().length < 2) {
      return res.status(400).json({ message: 'Full name is required.' });
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ message: 'Valid email is required.' });
    }
    if (!phone || String(phone).trim().length < 6) {
      return res.status(400).json({ message: 'Valid phone number is required.' });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ message: 'Temporary password must be at least 6 characters.' });
    }

    await connectDB();
    const existing = await User.findOne({ email: cleanEmail });
    if (existing) {
      return res.status(409).json({ message: 'An account with this email already exists.' });
    }

    const now = new Date();
    const newId = new mongoose.Types.ObjectId();
    const userDoc = {
      _id: newId,
      name: String(name).trim(),
      email: cleanEmail,
      phone: String(phone).trim(),
      image: '',
      role: 'operator',
      isActive: true,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    };

    const db = mongoose.connection.db;
    await db.collection('users').insertOne(userDoc);
    await db.collection('account').insertOne({
      _id: new mongoose.Types.ObjectId(),
      accountId: newId.toString(),
      providerId: 'credential',
      userId: newId,
      password: hashPasswordScrypt(password),
      createdAt: now,
      updatedAt: now,
    });

    return res.status(201).json({
      message: 'Operator account created successfully.',
      operator: sanitizeUser(userDoc),
    });
  } catch (err) {
    return next(err);
  }
});

router.patch('/admin/operators/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid operator ID.' });

    await connectDB();
    const op = await User.findOne({ _id: id, role: 'operator' });
    if (!op) return res.status(404).json({ message: 'Operator not found.' });

    const { name, phone, isActive } = req.body || {};
    if (name !== undefined) op.name = String(name).trim();
    if (phone !== undefined) op.phone = String(phone).trim();
    if (isActive !== undefined) op.isActive = Boolean(isActive);
    await op.save();

    return res.json({ message: 'Operator updated.', operator: sanitizeUser(op) });
  } catch (err) {
    return next(err);
  }
});

router.delete('/admin/operators/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid operator ID.' });

    await connectDB();
    const hasRequests = await CollectionRequest.exists({ assignedOperatorId: id });
    if (hasRequests) {
      const op = await User.findOneAndUpdate(
        { _id: id, role: 'operator' },
        { $set: { isActive: false } },
        { new: true }
      ).lean();
      if (!op) return res.status(404).json({ message: 'Operator not found.' });
      return res.json({
        message: 'Operator has existing collection records, so the account was deactivated instead of deleted.',
        deactivated: true,
        operator: sanitizeUser(op),
      });
    }

    const deleted = await User.findOneAndDelete({ _id: id, role: 'operator' }).lean();
    if (!deleted) return res.status(404).json({ message: 'Operator not found.' });

    await mongoose.connection.db
      .collection('account')
      .deleteMany({ userId: { $in: [deleted._id, deleted._id.toString()] } });

    return res.json({ message: 'Unused operator account deleted.', deleted: true });
  } catch (err) {
    return next(err);
  }
});

// ============ D. Manage Collection Areas & Recycling Centers ============
router.get('/admin/areas', async (_req, res, next) => {
  try {
    await connectDB();
    const areas = await ServiceArea.find({}).sort({ city: 1, areaName: 1 }).lean();
    return res.json({ areas });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/areas', async (req, res, next) => {
  try {
    const { areaName, city, description = '', isActive = true } = req.body || {};
    if (!areaName || !city) {
      return res.status(400).json({ message: 'Area name and city are required.' });
    }
    await connectDB();
    const area = await ServiceArea.create({
      areaName: String(areaName).trim(),
      city: String(city).trim(),
      description: String(description).trim(),
      isActive: Boolean(isActive),
    });
    return res.status(201).json({ message: 'Service area created.', area });
  } catch (err) {
    return next(err);
  }
});

router.patch('/admin/areas/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid area ID.' });
    await connectDB();
    const updates = {};
    if (req.body.areaName !== undefined) updates.areaName = String(req.body.areaName).trim();
    if (req.body.city !== undefined) updates.city = String(req.body.city).trim();
    if (req.body.description !== undefined) updates.description = String(req.body.description).trim();
    if (req.body.isActive !== undefined) updates.isActive = Boolean(req.body.isActive);

    const area = await ServiceArea.findByIdAndUpdate(id, { $set: updates }, { new: true }).lean();
    if (!area) return res.status(404).json({ message: 'Service area not found.' });
    return res.json({ message: 'Service area updated.', area });
  } catch (err) {
    return next(err);
  }
});

router.delete('/admin/areas/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid area ID.' });
    await connectDB();
    const used = await CollectionRequest.exists({ areaId: id });
    if (used) {
      const area = await ServiceArea.findByIdAndUpdate(
        id,
        { $set: { isActive: false } },
        { new: true }
      ).lean();
      return res.json({
        message: 'Area has existing collection requests, so it was deactivated instead of deleted.',
        deactivated: true,
        area,
      });
    }
    const deleted = await ServiceArea.findByIdAndDelete(id).lean();
    if (!deleted) return res.status(404).json({ message: 'Service area not found.' });
    return res.json({ message: 'Service area deleted.', deleted: true });
  } catch (err) {
    return next(err);
  }
});

// Recycling Centers CRUD
router.get('/admin/centers', async (_req, res, next) => {
  try {
    await connectDB();
    const centers = await RecyclingCenter.find({}).sort({ name: 1 }).lean();
    return res.json({ centers });
  } catch (err) {
    return next(err);
  }
});

router.post('/admin/centers', async (req, res, next) => {
  try {
    const { name, location, acceptedTypes = [], isActive = true } = req.body || {};
    if (!name || !location) {
      return res.status(400).json({ message: 'Center name and location are required.' });
    }
    await connectDB();
    const center = await RecyclingCenter.create({
      name: String(name).trim(),
      location: String(location).trim(),
      acceptedTypes: Array.isArray(acceptedTypes)
        ? acceptedTypes
        : String(acceptedTypes)
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
      isActive: Boolean(isActive),
    });
    return res.status(201).json({ message: 'Recycling center created.', center });
  } catch (err) {
    return next(err);
  }
});

router.patch('/admin/centers/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid center ID.' });
    await connectDB();
    const updates = {};
    if (req.body.name !== undefined) updates.name = String(req.body.name).trim();
    if (req.body.location !== undefined) updates.location = String(req.body.location).trim();
    if (req.body.isActive !== undefined) updates.isActive = Boolean(req.body.isActive);
    const center = await RecyclingCenter.findByIdAndUpdate(id, { $set: updates }, { new: true }).lean();
    if (!center) return res.status(404).json({ message: 'Recycling center not found.' });
    return res.json({ message: 'Recycling center updated.', center });
  } catch (err) {
    return next(err);
  }
});

// ============ E. Manage Collection Requests ============
router.get('/admin/requests', async (req, res, next) => {
  try {
    await connectDB();
    const {
      search = '',
      status = 'all',
      paymentStatus = 'all',
      page = '1',
      limit = '10',
    } = req.query;

    const filter = {};
    if (status && status !== 'all' && Object.values(REQUEST_STATUS).includes(status)) {
      filter.status = status;
    }
    if (
      paymentStatus &&
      paymentStatus !== 'all' &&
      Object.values(PAYMENT_STATUS).includes(paymentStatus)
    ) {
      filter.paymentStatus = paymentStatus;
    }
    if (search && String(search).trim()) {
      const rx = { $regex: escapeRegex(String(search).trim()), $options: 'i' };
      filter.$or = [
        { requestNumber: rx },
        { 'customerSnapshot.name': rx },
        { 'customerSnapshot.email': rx },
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

router.get('/admin/requests/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid request ID.' });
    await connectDB();
    const doc = await CollectionRequest.findById(id).lean();
    if (!doc) return res.status(404).json({ message: 'Request not found.' });
    return res.json({ request: doc });
  } catch (err) {
    return next(err);
  }
});

// Approve & Assign Operator
router.patch('/admin/requests/:id/approve', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { operatorId } = req.body || {};

    if (!isValidObjectId(id) || !isValidObjectId(operatorId)) {
      return res.status(400).json({ message: 'Valid request ID and operator ID are required.' });
    }

    await connectDB();
    const [doc, operator] = await Promise.all([
      CollectionRequest.findById(id),
      User.findOne({ _id: operatorId, role: 'operator', isActive: { $ne: false } }).lean(),
    ]);

    if (!doc) return res.status(404).json({ message: 'Collection request not found.' });
    if (!operator) return res.status(400).json({ message: 'Selected operator is invalid or inactive.' });
    if (doc.status !== REQUEST_STATUS.REQUESTED) {
      return res.status(400).json({
        message: `Only REQUESTED requests can be approved (current: ${doc.status}).`,
      });
    }

    doc.assignedOperatorId = operator._id.toString();
    doc.operatorSnapshot = {
      name: operator.name,
      email: operator.email,
      phone: operator.phone || '',
    };
    doc.status = REQUEST_STATUS.APPROVED;
    doc.statusHistory.push({
      status: REQUEST_STATUS.APPROVED,
      note: `Approved and assigned to Operator ${operator.name}.`,
      changedByRole: 'admin',
    });
    await doc.save();

    await Promise.all([
      createNotification({
        userId: doc.customerId,
        title: 'Collection Request Approved',
        message: `Your request ${doc.requestNumber} was approved and assigned to ${operator.name}.`,
        type: 'success',
        requestId: doc._id,
      }),
      createNotification({
        userId: operator._id.toString(),
        title: 'New Assigned Collection',
        message: `You have been assigned request ${doc.requestNumber} in ${doc.areaName}, ${doc.city}.`,
        type: 'info',
        requestId: doc._id,
      }),
    ]);

    return res.json({ message: 'Request approved and operator assigned.', request: doc });
  } catch (err) {
    return next(err);
  }
});

// Reject Request (only before collection starts)
router.patch('/admin/requests/:id/reject', async (req, res, next) => {
  try {
    const { id } = req.params;
    const reason = String(req.body?.reason || '').trim();
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid request ID.' });
    if (reason.length < 5) {
      return res.status(400).json({ message: 'Please enter a clear rejection reason (at least 5 characters).' });
    }

    await connectDB();
    const doc = await CollectionRequest.findById(id);
    if (!doc) return res.status(404).json({ message: 'Collection request not found.' });
    if (!CANCELLABLE_STATUSES.includes(doc.status)) {
      return res.status(400).json({
        message: `Cannot reject a request after collection has started (current: ${doc.status}).`,
      });
    }

    doc.status = REQUEST_STATUS.REJECTED;
    doc.rejectionReason = reason;
    doc.statusHistory.push({
      status: REQUEST_STATUS.REJECTED,
      note: `Rejected by admin: ${reason}`,
      changedByRole: 'admin',
    });
    await doc.save();

    await createNotification({
      userId: doc.customerId,
      title: 'Request Rejected',
      message: `Your request ${doc.requestNumber} was rejected. Reason: ${reason}`,
      type: 'error',
      requestId: doc._id,
    });

    return res.json({ message: 'Collection request rejected.', request: doc });
  } catch (err) {
    return next(err);
  }
});

// Reassign Operator before collection starts
router.patch('/admin/requests/:id/reassign', async (req, res, next) => {
  try {
    const { id } = req.params;
    const { operatorId } = req.body || {};
    if (!isValidObjectId(id) || !isValidObjectId(operatorId)) {
      return res.status(400).json({ message: 'Valid request ID and operator ID are required.' });
    }

    await connectDB();
    const [doc, operator] = await Promise.all([
      CollectionRequest.findById(id),
      User.findOne({ _id: operatorId, role: 'operator', isActive: { $ne: false } }).lean(),
    ]);
    if (!doc) return res.status(404).json({ message: 'Collection request not found.' });
    if (!operator) return res.status(400).json({ message: 'Selected operator is invalid or inactive.' });
    if (!REASSIGNABLE_STATUSES.includes(doc.status)) {
      return res.status(400).json({
        message: `Operators can only be reassigned while APPROVED or SCHEDULED (current: ${doc.status}).`,
      });
    }

    doc.assignedOperatorId = operator._id.toString();
    doc.operatorSnapshot = {
      name: operator.name,
      email: operator.email,
      phone: operator.phone || '',
    };
    doc.statusHistory.push({
      status: doc.status,
      note: `Reassigned to Operator ${operator.name} by admin.`,
      changedByRole: 'admin',
    });
    await doc.save();

    await Promise.all([
      createNotification({
        userId: operator._id.toString(),
        title: 'Collection Reassigned to You',
        message: `Admin assigned request ${doc.requestNumber} to you.`,
        type: 'info',
        requestId: doc._id,
      }),
      createNotification({
        userId: doc.customerId,
        title: 'Operator Updated',
        message: `Your request ${doc.requestNumber} is now handled by ${operator.name}.`,
        type: 'info',
        requestId: doc._id,
      }),
    ]);

    return res.json({ message: 'Operator reassigned successfully.', request: doc });
  } catch (err) {
    return next(err);
  }
});

// Prevent deleting requests that contain collection or payment records
router.delete('/admin/requests/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return res.status(400).json({ message: 'Invalid request ID.' });

    await connectDB();
    const doc = await CollectionRequest.findById(id).lean();
    if (!doc) return res.status(404).json({ message: 'Request not found.' });

    const hasPayment = await Transaction.exists({ requestId: id });
    const hasCollectionData =
      doc.collectionDate ||
      doc.finalFee > 0 ||
      doc.items.some((i) => i.actualWeight > 0) ||
      !CANCELLABLE_STATUSES.includes(doc.status);

    if (hasPayment || hasCollectionData) {
      return res.status(400).json({
        message: 'Cannot delete a request that already contains collection or payment records.',
      });
    }

    await CollectionRequest.findByIdAndDelete(id);
    return res.json({ message: 'Unprocessed request deleted.' });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
