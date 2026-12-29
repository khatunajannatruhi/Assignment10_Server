require('dotenv').config();
const mongoose = require('mongoose');
const { connectDB, closeDB } = require('../src/config/db');
const { REQUEST_STATUS, PAYMENT_STATUS, PROCESSING_STATUS } = require('../src/config/constants');
const WasteCategory = require('../src/models/WasteCategory');
const ServiceArea = require('../src/models/ServiceArea');
const RecyclingCenter = require('../src/models/RecyclingCenter');
const CollectionRequest = require('../src/models/CollectionRequest');
const Transaction = require('../src/models/Transaction');
const { hashPasswordScrypt, slugify } = require('../src/utils/helpers');

const CATEGORIES = [
  {
    name: 'Plastic & Polymers',
    description:
      'Clean household and commercial plastics sorted by resin code, washed, shredded, and reprocessed into reusable pellets.',
    image:
      'https://images.unsplash.com/photo-1532996122724-e3c354a0b15b?auto=format&fit=crop&q=80&w=1000',
    acceptedExamples: ['PET Water Bottles', 'HDPE Milk Jugs', 'Food Containers', 'Packaging Film'],
    pricePerKg: 1.5,
    isActive: true,
  },
  {
    name: 'Paper & Cardboard',
    description:
      'Dry office paper, corrugated shipping boxes, newspapers, and magazines baled cleanly for pulp recovery.',
    image:
      'https://images.unsplash.com/photo-1589939705384-5185137a7f0f?auto=format&fit=crop&q=80&w=1000',
    acceptedExamples: ['Corrugated Boxes', 'Office Paper', 'Newspapers', 'Paperboard Cartons'],
    pricePerKg: 1.0,
    isActive: true,
  },
  {
    name: 'Glass & Bottles',
    description:
      'Clear, green, and amber glass bottles separated safely by color and crushed into cullet for zero-waste remelting.',
    image:
      'https://images.unsplash.com/photo-1550989460-0adf9ea622e2?auto=format&fit=crop&q=80&w=1000',
    acceptedExamples: ['Beverage Bottles', 'Food Jars', 'Cosmetic Glass', 'Glass Containers'],
    pricePerKg: 1.25,
    isActive: true,
  },
  {
    name: 'Metals & Cans',
    description:
      'Aluminum beverage cans, tin food containers, and household scrap metal compacted and smelted cleanly.',
    image:
      'https://images.unsplash.com/photo-1567393528677-d6adae7d4a0a?auto=format&fit=crop&q=80&w=1000',
    acceptedExamples: ['Aluminum Cans', 'Steel Tin Cans', 'Copper Wire', 'Clean Metal Scrap'],
    pricePerKg: 2.25,
    isActive: true,
  },
  {
    name: 'E-Waste & Electronics',
    description:
      'Certified dismantling of obsolete electronics to safely recover precious metals and prevent toxic landfill leaching.',
    image:
      'https://images.unsplash.com/photo-1550009158-9ebf69173e03?auto=format&fit=crop&q=80&w=1000',
    acceptedExamples: ['Old Laptops', 'Smartphones', 'Cables & Chargers', 'Circuit Boards'],
    pricePerKg: 4.5,
    isActive: true,
  },
  {
    name: 'Organic & Compostable',
    description:
      'Kitchen food scraps and garden trimmings converted into nutrient-rich organic compost for urban greening.',
    image:
      'https://images.unsplash.com/photo-1542601906990-b4d3fb778b09?auto=format&fit=crop&q=80&w=1000',
    acceptedExamples: ['Fruit & Veg Peels', 'Coffee Grounds', 'Garden Leaves', 'Food Scraps'],
    pricePerKg: 0.85,
    isActive: true,
  },
];

const AREAS = [
  {
    areaName: 'Gulshan 2',
    city: 'Dhaka',
    description: 'Daily residential and corporate smart waste collection zone.',
    isActive: true,
  },
  {
    areaName: 'Banani',
    city: 'Dhaka',
    description: 'Commercial hub and apartment pickup coverage.',
    isActive: true,
  },
  {
    areaName: 'Dhanmondi',
    city: 'Dhaka',
    description: 'Scheduled household sorting and doorstep collection.',
    isActive: true,
  },
  {
    areaName: 'Uttara Sector 7',
    city: 'Dhaka',
    description: 'Green residential sector pickup coverage.',
    isActive: true,
  },
  {
    areaName: 'Agrabad',
    city: 'Chattogram',
    description: 'Port city commercial & industrial recyclables pickup.',
    isActive: true,
  },
];

const CENTERS = [
  {
    name: 'GreenLoop Polymer & Paper Hub',
    location: 'Tejgaon Industrial Area, Dhaka',
    acceptedTypes: ['Plastic & Polymers', 'Paper & Cardboard'],
    isActive: true,
  },
  {
    name: 'Bengal Eco Smelting & Glass Works',
    location: 'Gazipur Eco Park',
    acceptedTypes: ['Glass & Bottles', 'Metals & Cans'],
    isActive: true,
  },
  {
    name: 'CircularTech E-Waste & Compost Facility',
    location: 'Savar Green Zone',
    acceptedTypes: ['E-Waste & Electronics', 'Organic & Compostable'],
    isActive: true,
  },
];

async function upsertUser(db, userData, password) {
  const usersCol = db.collection('users');
  const accountCol = db.collection('account');
  const email = userData.email.toLowerCase();
  let user = await usersCol.findOne({ email });
  const now = new Date();

  if (!user) {
    const newId = new mongoose.Types.ObjectId();
    user = {
      _id: newId,
      name: userData.name,
      email,
      phone: userData.phone,
      image: userData.image || '',
      role: userData.role,
      isActive: true,
      address: userData.address || '',
      city: userData.city || 'Dhaka',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    };
    await usersCol.insertOne(user);
  }

  const uidStr = user._id.toString();
  const hasAcc = await accountCol.findOne({
    userId: { $in: [user._id, uidStr] },
    providerId: 'credential',
  });
  if (!hasAcc && password) {
    await accountCol.insertOne({
      _id: new mongoose.Types.ObjectId(),
      accountId: uidStr,
      providerId: 'credential',
      userId: user._id,
      password: hashPasswordScrypt(password),
      createdAt: now,
      updatedAt: now,
    });
  }

  return user;
}

async function seed() {
  const conn = await connectDB();
  const db = conn.connection.db;

  // 1. Admin, Operators, and Demo Customer
  const admin = await upsertUser(
    db,
    {
      name: process.env.ADMIN_NAME || 'EcoSort Administrator',
      email: process.env.ADMIN_EMAIL || 'admin@ecosort.com',
      phone: '+880 1700-100001',
      role: 'admin',
      image: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&q=80&w=300',
      city: 'Dhaka',
    },
    process.env.ADMIN_PASSWORD || 'Admin@12345'
  );

  const operator1 = await upsertUser(
    db,
    {
      name: 'Rafiq Hasan',
      email: process.env.OPERATOR_EMAIL || 'operator1@ecosort.com',
      phone: '+880 1711-220011',
      role: 'operator',
      image: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&q=80&w=300',
      city: 'Dhaka',
    },
    process.env.OPERATOR_PASSWORD || 'Operator@12345'
  );

  await upsertUser(
    db,
    {
      name: 'Nusrat Jahan',
      email: 'operator2@ecosort.com',
      phone: '+880 1711-220022',
      role: 'operator',
      image: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?auto=format&fit=crop&q=80&w=300',
      city: 'Chattogram',
    },
    process.env.OPERATOR_PASSWORD || 'Operator@12345'
  );

  const customer = await upsertUser(
    db,
    {
      name: 'Sadia Rahman',
      email: process.env.CUSTOMER_EMAIL || 'customer@ecosort.com',
      phone: '+880 1811-330033',
      role: 'customer',
      image: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&q=80&w=300',
      address: 'Road 71, House 14, Gulshan 2',
      city: 'Dhaka',
    },
    process.env.CUSTOMER_PASSWORD || 'Customer@12345'
  );

  console.log('Users seeded:', admin.email, operator1.email, customer.email);

  // 2. Categories
  const categoryDocs = [];
  for (const cat of CATEGORIES) {
    let existing = await WasteCategory.findOne({ name: cat.name });
    if (!existing) {
      existing = await WasteCategory.create({ ...cat, slug: slugify(cat.name) });
    }
    categoryDocs.push(existing);
  }
  console.log(`Waste categories ready: ${categoryDocs.length}`);

  // 3. Areas
  const areaDocs = [];
  for (const a of AREAS) {
    let existing = await ServiceArea.findOne({ areaName: a.areaName, city: a.city });
    if (!existing) {
      existing = await ServiceArea.create(a);
    }
    areaDocs.push(existing);
  }
  console.log(`Service areas ready: ${areaDocs.length}`);

  // 4. Recycling Centers
  const centerDocs = [];
  for (const c of CENTERS) {
    let existing = await RecyclingCenter.findOne({ name: c.name });
    if (!existing) {
      existing = await RecyclingCenter.create(c);
    }
    centerDocs.push(existing);
  }
  console.log(`Recycling centers ready: ${centerDocs.length}`);

  // 5. Historical Sample Collection Requests + Paid Transaction (idempotent)
  const existingReqCount = await CollectionRequest.countDocuments({});
  if (existingReqCount === 0) {
    const plastic = categoryDocs[0];
    const paper = categoryDocs[1];
    const metal = categoryDocs[3];
    const ewaste = categoryDocs[4];

    const lastMonth = new Date(Date.now() - 28 * 24 * 60 * 60 * 1000);
    const twoWeeksAgo = new Date(Date.now() - 12 * 24 * 60 * 60 * 1000);

    // Sample 1: Fully COMPLETED request (populates analytics, charts, payment history & recycling view)
    const completedReq = await CollectionRequest.create({
      requestNumber: 'ECO-2026-1001',
      customerId: customer._id.toString(),
      customerSnapshot: { name: customer.name, email: customer.email, phone: customer.phone },
      assignedOperatorId: operator1._id.toString(),
      operatorSnapshot: { name: operator1.name, email: operator1.email, phone: operator1.phone },
      items: [
        {
          categoryId: plastic._id.toString(),
          categoryName: plastic.name,
          unitPricePerKg: plastic.pricePerKg,
          estimatedWeight: 18,
          description: 'Sorted PET bottles and HDPE containers',
          actualWeight: 20,
          recyclableWeight: 16,
          nonRecyclableWeight: 4,
          recyclingCenterId: centerDocs[0]._id.toString(),
          recyclingCenterName: centerDocs[0].name,
          processingNotes: 'Cleanly baled PET & HDPE polymers.',
          processingStatus: PROCESSING_STATUS.PROCESSED,
        },
        {
          categoryId: paper._id.toString(),
          categoryName: paper.name,
          unitPricePerKg: paper.pricePerKg,
          estimatedWeight: 12,
          description: 'Clean corrugated office cartons',
          actualWeight: 14,
          recyclableWeight: 12.5,
          nonRecyclableWeight: 1.5,
          recyclingCenterId: centerDocs[0]._id.toString(),
          recyclingCenterName: centerDocs[0].name,
          processingNotes: 'Pulped clean cardboard sheets.',
          processingStatus: PROCESSING_STATUS.PROCESSED,
        },
      ],
      areaId: areaDocs[0]._id.toString(),
      areaName: areaDocs[0].areaName,
      city: areaDocs[0].city,
      pickupAddress: 'Road 71, House 14, Gulshan 2, Dhaka',
      preferredDate: lastMonth.toISOString().split('T')[0],
      preferredTimeSlot: '10:00 AM - 12:00 PM',
      confirmedPickupDate: lastMonth.toISOString().split('T')[0],
      confirmedTimeSlot: '10:00 AM - 12:00 PM',
      collectionDate: lastMonth,
      collectionNotes: 'Collected promptly from residential gate.',
      estimatedFee: 39,
      finalFee: 44, // 20*1.5 + 14*1.0 = 30 + 14 = 44
      status: REQUEST_STATUS.COMPLETED,
      paymentStatus: PAYMENT_STATUS.PAID,
      createdAt: lastMonth,
      updatedAt: lastMonth,
      statusHistory: [
        { status: REQUEST_STATUS.REQUESTED, note: 'Submitted by customer.', changedByRole: 'customer', changedAt: lastMonth },
        { status: REQUEST_STATUS.APPROVED, note: 'Approved and assigned to Rafiq Hasan.', changedByRole: 'admin', changedAt: lastMonth },
        { status: REQUEST_STATUS.SCHEDULED, note: 'Pickup scheduled.', changedByRole: 'operator', changedAt: lastMonth },
        { status: REQUEST_STATUS.COLLECTED, note: '34 kg collected.', changedByRole: 'operator', changedAt: lastMonth },
        { status: REQUEST_STATUS.AWAITING_PAYMENT, note: 'Final fee: $44.00', changedByRole: 'system', changedAt: lastMonth },
        { status: REQUEST_STATUS.PAID, note: 'Verified Stripe payment.', changedByRole: 'system', changedAt: lastMonth },
        { status: REQUEST_STATUS.COMPLETED, note: '28.5 kg recycled.', changedByRole: 'operator', changedAt: lastMonth },
      ],
    });

    await Transaction.create({
      requestId: completedReq._id.toString(),
      requestNumber: completedReq.requestNumber,
      customerId: customer._id.toString(),
      amount: 44,
      currency: 'USD',
      paymentMethod: 'Stripe',
      transactionId: 'pi_seed_ecosort_1001',
      stripeSessionId: 'cs_seed_ecosort_1001',
      status: PAYMENT_STATUS.PAID,
      paidAt: lastMonth,
      createdAt: lastMonth,
    });

    // Sample 2: AWAITING_PAYMENT so customer can immediately test Stripe "Pay Now"
    await CollectionRequest.create({
      requestNumber: 'ECO-2026-1002',
      customerId: customer._id.toString(),
      customerSnapshot: { name: customer.name, email: customer.email, phone: customer.phone },
      assignedOperatorId: operator1._id.toString(),
      operatorSnapshot: { name: operator1.name, email: operator1.email, phone: operator1.phone },
      items: [
        {
          categoryId: metal._id.toString(),
          categoryName: metal.name,
          unitPricePerKg: metal.pricePerKg,
          estimatedWeight: 8,
          description: 'Clean aluminum beverage cans and scrap metal',
          actualWeight: 10,
          processingStatus: PROCESSING_STATUS.PENDING,
        },
        {
          categoryId: ewaste._id.toString(),
          categoryName: ewaste.name,
          unitPricePerKg: ewaste.pricePerKg,
          estimatedWeight: 4,
          description: 'Decommissioned monitors and cables',
          actualWeight: 4,
          processingStatus: PROCESSING_STATUS.PENDING,
        },
      ],
      areaId: areaDocs[1]._id.toString(),
      areaName: areaDocs[1].areaName,
      city: areaDocs[1].city,
      pickupAddress: 'Road 11, Block F, Banani, Dhaka',
      preferredDate: twoWeeksAgo.toISOString().split('T')[0],
      preferredTimeSlot: '01:00 PM - 03:00 PM',
      confirmedPickupDate: twoWeeksAgo.toISOString().split('T')[0],
      confirmedTimeSlot: '01:00 PM - 03:00 PM',
      collectionDate: twoWeeksAgo,
      collectionNotes: 'Measured on calibrated scale at pickup.',
      estimatedFee: 36,
      finalFee: 40.5, // 10*2.25 + 4*4.5 = 22.5 + 18 = 40.5
      status: REQUEST_STATUS.AWAITING_PAYMENT,
      paymentStatus: PAYMENT_STATUS.UNPAID,
      createdAt: twoWeeksAgo,
      statusHistory: [
        { status: REQUEST_STATUS.REQUESTED, note: 'Submitted by customer.', changedByRole: 'customer', changedAt: twoWeeksAgo },
        { status: REQUEST_STATUS.APPROVED, note: 'Approved by admin.', changedByRole: 'admin', changedAt: twoWeeksAgo },
        { status: REQUEST_STATUS.SCHEDULED, note: 'Scheduled by operator.', changedByRole: 'operator', changedAt: twoWeeksAgo },
        { status: REQUEST_STATUS.COLLECTED, note: '14 kg collected.', changedByRole: 'operator', changedAt: twoWeeksAgo },
        { status: REQUEST_STATUS.AWAITING_PAYMENT, note: 'Final fee: $40.50 ready for payment.', changedByRole: 'system', changedAt: twoWeeksAgo },
      ],
    });

    // Sample 3: REQUESTED so Admin can test Approve & Assign Operator immediately
    await CollectionRequest.create({
      requestNumber: 'ECO-2026-1003',
      customerId: customer._id.toString(),
      customerSnapshot: { name: customer.name, email: customer.email, phone: customer.phone },
      items: [
        {
          categoryId: plastic._id.toString(),
          categoryName: plastic.name,
          unitPricePerKg: plastic.pricePerKg,
          estimatedWeight: 15,
          description: 'Clean household packaging plastics',
          processingStatus: PROCESSING_STATUS.PENDING,
        },
      ],
      areaId: areaDocs[2]._id.toString(),
      areaName: areaDocs[2].areaName,
      city: areaDocs[2].city,
      pickupAddress: 'House 28, Road 9/A, Dhanmondi, Dhaka',
      preferredDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      preferredTimeSlot: '10:00 AM - 12:00 PM',
      instructions: 'Call 15 minutes before arrival.',
      estimatedFee: 22.5,
      finalFee: 0,
      status: REQUEST_STATUS.REQUESTED,
      paymentStatus: PAYMENT_STATUS.UNPAID,
      statusHistory: [
        { status: REQUEST_STATUS.REQUESTED, note: 'Submitted by customer.', changedByRole: 'customer' },
      ],
    });

    console.log('Sample collection requests & transaction seeded.');
  }

  await closeDB();
  console.log('EcoSort database seed complete!');
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
