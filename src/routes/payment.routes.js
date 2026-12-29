const express = require('express');
const { connectDB } = require('../config/db');
const { getStripe } = require('../config/stripe');
const { REQUEST_STATUS, PAYMENT_STATUS } = require('../config/constants');
const { verifyJWT, verifyRole } = require('../middleware/auth');
const CollectionRequest = require('../models/CollectionRequest');
const Transaction = require('../models/Transaction');
const { createNotification, notifyAdmins } = require('../utils/notifications');
const { isValidObjectId, roundMoney } = require('../utils/helpers');

const router = express.Router();

function getClientUrl() {
  return (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

async function finalizePaidPayment({ requestId, session }) {
  const existingPaidTx = await Transaction.findOne({
    requestId,
    status: PAYMENT_STATUS.PAID,
  });
  if (existingPaidTx) {
    return existingPaidTx;
  }

  const paidAt = new Date();
  const txId = session.payment_intent ? String(session.payment_intent) : session.id;

  const updatedTx = await Transaction.findOneAndUpdate(
    { stripeSessionId: session.id, status: { $ne: PAYMENT_STATUS.PAID } },
    {
      $set: {
        status: PAYMENT_STATUS.PAID,
        stripePaymentIntentId: session.payment_intent ? String(session.payment_intent) : null,
        transactionId: txId,
        paidAt,
      },
    },
    { new: true }
  );

  const updatedReq = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      paymentStatus: { $ne: PAYMENT_STATUS.PAID },
    },
    {
      $set: {
        paymentStatus: PAYMENT_STATUS.PAID,
        status: REQUEST_STATUS.PAID,
      },
      $push: {
        statusHistory: {
          status: REQUEST_STATUS.PAID,
          note: `Payment verified via Stripe (${txId}).`,
          changedByRole: 'system',
          changedAt: paidAt,
        },
      },
    },
    { new: true }
  );

  if (updatedReq) {
    const notifications = [
      createNotification({
        userId: updatedReq.customerId,
        title: 'Payment Confirmed',
        message: `Payment of $${updatedReq.finalFee.toFixed(2)} for ${updatedReq.requestNumber} succeeded.`,
        type: 'success',
        requestId: updatedReq._id,
      }),
      notifyAdmins({
        title: 'Payment Received',
        message: `Customer paid $${updatedReq.finalFee.toFixed(2)} for ${updatedReq.requestNumber}.`,
        type: 'success',
        requestId: updatedReq._id,
      }),
    ];
    if (updatedReq.assignedOperatorId) {
      notifications.push(
        createNotification({
          userId: updatedReq.assignedOperatorId,
          title: 'Ready for Recycling Sorting',
          message: `Payment completed for ${updatedReq.requestNumber}. You can now record waste sorting & recycling.`,
          type: 'info',
          requestId: updatedReq._id,
        })
      );
    }
    await Promise.all(notifications);
  }

  return updatedTx;
}

// Stripe Webhook Handler (Raw body BEFORE express.json)
async function stripeWebhookHandler(req, res) {
  const stripe = getStripe();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!stripe || !secret || secret.includes('replace_with') || secret.includes('your_stripe')) {
    return res.status(503).json({ message: 'Stripe webhook is not configured.' });
  }

  const sig = req.headers['stripe-signature'];
  if (!sig) return res.status(400).send('Missing stripe-signature');

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, secret);
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    await connectDB();

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const requestId = session.metadata?.requestId;
      if (requestId && session.payment_status === 'paid') {
        await finalizePaidPayment({ requestId, session });
      }
    } else if (event.type === 'checkout.session.expired') {
      const session = event.data.object;
      await Transaction.updateOne(
        { stripeSessionId: session.id, status: PAYMENT_STATUS.PENDING },
        { $set: { status: 'CANCELLED' } }
      );
      if (session.metadata?.requestId) {
        await CollectionRequest.updateOne(
          { _id: session.metadata.requestId, paymentStatus: PAYMENT_STATUS.PENDING },
          { $set: { paymentStatus: PAYMENT_STATUS.UNPAID } }
        );
      }
    } else if (event.type === 'payment_intent.payment_failed') {
      const pi = event.data.object;
      await Transaction.updateMany(
        { stripePaymentIntentId: pi.id, status: PAYMENT_STATUS.PENDING },
        { $set: { status: PAYMENT_STATUS.FAILED } }
      );
    }

    return res.json({ received: true });
  } catch (err) {
    console.error('Webhook processing error:', err);
    return res.status(500).json({ message: 'Webhook error' });
  }
}

// Customer creates Stripe Checkout Session for an AWAITING_PAYMENT request
router.post(
  '/payments/create-checkout-session',
  verifyJWT,
  verifyRole('customer'),
  async (req, res, next) => {
    try {
      const stripe = getStripe();
      if (!stripe) {
        return res.status(503).json({
          message: 'Stripe payment gateway is not configured on the server.',
        });
      }

      const { requestId } = req.body || {};
      if (!requestId || !isValidObjectId(requestId)) {
        return res.status(400).json({ message: 'Valid collection request ID is required.' });
      }

      await connectDB();
      const doc = await CollectionRequest.findById(requestId);
      if (!doc) {
        return res.status(404).json({ message: 'Collection request not found.' });
      }
      if (doc.customerId !== req.user.id) {
        return res.status(403).json({ message: 'You can only pay for your own collection requests.' });
      }
      if (doc.paymentStatus === PAYMENT_STATUS.PAID || doc.status === REQUEST_STATUS.PAID || doc.status === REQUEST_STATUS.COMPLETED) {
        return res.status(409).json({
          message: 'This collection request has already been paid.',
          code: 'ALREADY_PAID',
        });
      }
      if (doc.status !== REQUEST_STATUS.AWAITING_PAYMENT || doc.finalFee <= 0) {
        return res.status(400).json({
          message: 'Payment is only available after waste collection and final fee calculation.',
        });
      }

      // Challenge 4: Double check no PAID transaction already exists
      const alreadyPaid = await Transaction.findOne({
        requestId: doc._id.toString(),
        status: PAYMENT_STATUS.PAID,
      }).lean();
      if (alreadyPaid) {
        return res.status(409).json({ message: 'Payment already verified for this request.' });
      }

      const amountCents = Math.max(50, Math.round(roundMoney(doc.finalFee) * 100));
      const clientUrl = getClientUrl();

      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        payment_method_types: ['card'],
        customer_email: req.user.email,
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: `EcoSort Waste Collection (${doc.requestNumber})`,
                description: `Verified collection fee for ${doc.items.length} waste categories in ${doc.areaName}, ${doc.city}.`,
              },
              unit_amount: amountCents,
            },
            quantity: 1,
          },
        ],
        metadata: {
          requestId: doc._id.toString(),
          requestNumber: doc.requestNumber,
          customerId: req.user.id,
        },
        success_url: `${clientUrl}/dashboard/payment/success?session_id={CHECKOUT_SESSION_ID}&request_id=${doc._id.toString()}`,
        cancel_url: `${clientUrl}/dashboard/payment/cancel?request_id=${doc._id.toString()}&session_id={CHECKOUT_SESSION_ID}`,
      });

      await Transaction.create({
        requestId: doc._id.toString(),
        requestNumber: doc.requestNumber,
        customerId: req.user.id,
        amount: roundMoney(doc.finalFee),
        currency: 'USD',
        paymentMethod: 'Stripe',
        stripeSessionId: session.id,
        status: PAYMENT_STATUS.PENDING,
      });

      doc.paymentStatus = PAYMENT_STATUS.PENDING;
      await doc.save();

      return res.status(201).json({
        url: session.url,
        sessionId: session.id,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// Server-side Stripe verification (called on Payment Success OR retry status check)
// Never trusts frontend parameters — always queries Stripe API directly!
router.post(
  '/payments/verify-session',
  verifyJWT,
  verifyRole('customer'),
  async (req, res, next) => {
    try {
      const stripe = getStripe();
      if (!stripe) {
        return res.status(503).json({ message: 'Stripe is not configured.' });
      }

      const { sessionId } = req.body || {};
      if (!sessionId || typeof sessionId !== 'string') {
        return res.status(400).json({ message: 'Stripe session ID is required.' });
      }

      await connectDB();
      const tx = await Transaction.findOne({ stripeSessionId: sessionId }).lean();
      if (!tx) {
        return res.status(404).json({ message: 'Transaction session not found.' });
      }
      if (tx.customerId !== req.user.id) {
        return res.status(403).json({ message: 'Forbidden: transaction belongs to another user.' });
      }

      // Already processed idempotently
      if (tx.status === PAYMENT_STATUS.PAID) {
        const reqDoc = await CollectionRequest.findById(tx.requestId).lean();
        return res.json({ verified: true, transaction: tx, request: reqDoc });
      }

      // Retrieve live status directly from Stripe API
      const session = await stripe.checkout.sessions.retrieve(sessionId);

      if (session.payment_status === 'paid' && session.status === 'complete') {
        const paidTx = await finalizePaidPayment({ requestId: tx.requestId, session });
        const reqDoc = await CollectionRequest.findById(tx.requestId).lean();
        return res.json({ verified: true, transaction: paidTx, request: reqDoc });
      }

      if (session.status === 'expired') {
        await Transaction.updateOne(
          { _id: tx._id, status: PAYMENT_STATUS.PENDING },
          { $set: { status: 'CANCELLED' } }
        );
        await CollectionRequest.updateOne(
          { _id: tx.requestId, paymentStatus: PAYMENT_STATUS.PENDING },
          { $set: { paymentStatus: PAYMENT_STATUS.FAILED } }
        );
        return res.status(400).json({
          verified: false,
          message: 'Payment session expired or failed. You can retry payment anytime.',
        });
      }

      return res.json({
        verified: false,
        status: session.payment_status,
        message: 'Payment has not been completed yet.',
      });
    } catch (err) {
      return next(err);
    }
  }
);

// Mark abandoned/cancelled checkout back to UNPAID/FAILED so customer can cleanly retry
router.post(
  '/payments/mark-cancelled',
  verifyJWT,
  verifyRole('customer'),
  async (req, res, next) => {
    try {
      const { sessionId, requestId } = req.body || {};
      await connectDB();

      if (sessionId) {
        await Transaction.updateOne(
          { stripeSessionId: sessionId, customerId: req.user.id, status: PAYMENT_STATUS.PENDING },
          { $set: { status: 'CANCELLED' } }
        );
      }
      if (requestId && isValidObjectId(requestId)) {
        await CollectionRequest.updateOne(
          {
            _id: requestId,
            customerId: req.user.id,
            paymentStatus: PAYMENT_STATUS.PENDING,
          },
          { $set: { paymentStatus: PAYMENT_STATUS.FAILED } }
        );
      }

      return res.json({ message: 'Payment cancelled. You can retry payment anytime.' });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
module.exports.stripeWebhookHandler = stripeWebhookHandler;
