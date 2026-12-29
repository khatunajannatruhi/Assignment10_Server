const mongoose = require('mongoose');
const { REQUEST_STATUS, PAYMENT_STATUS, PROCESSING_STATUS } = require('../config/constants');

const requestItemSchema = new mongoose.Schema(
  {
    categoryId: { type: String, required: true },
    categoryName: { type: String, required: true },
    unitPricePerKg: { type: Number, required: true, min: 0 },
    estimatedWeight: { type: Number, required: true, min: 0.1 },
    description: { type: String, default: '' },
    wasteImage: { type: String, default: '' },
    actualWeight: { type: Number, default: 0, min: 0 },
    recyclableWeight: { type: Number, default: 0, min: 0 },
    nonRecyclableWeight: { type: Number, default: 0, min: 0 },
    recyclingCenterId: { type: String, default: null },
    recyclingCenterName: { type: String, default: '' },
    processingNotes: { type: String, default: '' },
    processingStatus: {
      type: String,
      enum: Object.values(PROCESSING_STATUS),
      default: PROCESSING_STATUS.PENDING,
    },
  },
  { _id: true }
);

const statusHistorySchema = new mongoose.Schema(
  {
    status: { type: String, required: true },
    note: { type: String, default: '' },
    changedByRole: { type: String, default: 'system' },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const collectionRequestSchema = new mongoose.Schema(
  {
    requestNumber: { type: String, required: true, unique: true },
    customerId: { type: String, required: true, index: true },
    customerSnapshot: {
      name: { type: String, default: '' },
      email: { type: String, default: '' },
      phone: { type: String, default: '' },
    },
    assignedOperatorId: { type: String, default: null, index: true },
    operatorSnapshot: {
      name: { type: String, default: '' },
      email: { type: String, default: '' },
      phone: { type: String, default: '' },
    },
    items: { type: [requestItemSchema], required: true },
    areaId: { type: String, required: true },
    areaName: { type: String, required: true },
    city: { type: String, required: true },
    pickupAddress: { type: String, required: true },
    preferredDate: { type: String, required: true },
    preferredTimeSlot: { type: String, required: true },
    instructions: { type: String, default: '' },
    confirmedPickupDate: { type: String, default: '' },
    confirmedTimeSlot: { type: String, default: '' },
    collectionDate: { type: Date, default: null },
    collectionNotes: { type: String, default: '' },
    collectionProofImage: { type: String, default: '' },
    estimatedFee: { type: Number, required: true, min: 0 },
    finalFee: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: Object.values(REQUEST_STATUS),
      default: REQUEST_STATUS.REQUESTED,
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: Object.values(PAYMENT_STATUS),
      default: PAYMENT_STATUS.UNPAID,
      index: true,
    },
    rejectionReason: { type: String, default: '' },
    statusHistory: { type: [statusHistorySchema], default: [] },
  },
  { timestamps: true }
);

collectionRequestSchema.index({ createdAt: -1 });

module.exports =
  mongoose.models.CollectionRequest ||
  mongoose.model('CollectionRequest', collectionRequestSchema);
