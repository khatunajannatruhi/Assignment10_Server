const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { connectDB, isConfiguredUri } = require('./config/db');
const { isStripeConfigured } = require('./config/stripe');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const publicRoutes = require('./routes/public.routes');
const usersRoutes = require('./routes/users.routes');
const uploadRoutes = require('./routes/upload.routes');
const notificationsRoutes = require('./routes/notifications.routes');
const aiRoutes = require('./routes/ai.routes');
const customerRoutes = require('./routes/customer.routes');
const operatorRoutes = require('./routes/operator.routes');
const paymentRoutes = require('./routes/payment.routes');
const adminRoutes = require('./routes/admin.routes');

const app = express();
app.set('trust proxy', 1);

const configuredClient = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.replace(/\/+$/, '')
  : null;

const allowedOrigins = new Set(
  ['http://localhost:3000', 'http://127.0.0.1:3000', configuredClient].filter(Boolean)
);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const clean = origin.replace(/\/+$/, '');
      if (
        allowedOrigins.has(clean) ||
        /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(clean) ||
        clean.includes('localhost')
      ) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} is not allowed by CORS`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Stripe-Signature'],
  })
);

// Raw body for Stripe Webhook BEFORE express.json()
app.post(
  '/api/payments/webhook',
  express.raw({ type: 'application/json' }),
  paymentRoutes.stripeWebhookHandler
);

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

app.get('/', (_req, res) => {
  res.json({
    name: 'EcoSort API — Smart Waste Collection & Recycling Platform',
    status: 'online',
    version: '1.0.0',
    health: '/api/health',
  });
});

app.get('/api/health', async (_req, res) => {
  const configured = isConfiguredUri(process.env.MONGODB_URI);
  let connected = false;
  let dbMessage = configured ? 'disconnected' : 'MONGODB_URI placeholder detected';

  if (configured) {
    try {
      const conn = await connectDB();
      await conn.connection.db.command({ ping: 1 });
      connected = true;
      dbMessage = 'connected';
    } catch (err) {
      dbMessage = err.message;
    }
  }

  const cloudConfigured = Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET &&
      !process.env.CLOUDINARY_CLOUD_NAME.includes('your_cloudinary') &&
      !process.env.CLOUDINARY_CLOUD_NAME.includes('replace_with')
  );

  const geminiConfigured = Boolean(
    process.env.GEMINI_API_KEY &&
      !process.env.GEMINI_API_KEY.includes('your_gemini') &&
      !process.env.GEMINI_API_KEY.includes('replace_with')
  );

  res.status(connected || !configured ? 200 : 503).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    database: { configured, connected, message: dbMessage },
    integrations: {
      stripeConfigured: isStripeConfigured(),
      cloudinaryConfigured: cloudConfigured,
      geminiConfigured,
    },
  });
});

app.use('/api', publicRoutes);
app.use('/api', usersRoutes);
app.use('/api', uploadRoutes);
app.use('/api', notificationsRoutes);
app.use('/api', aiRoutes);
app.use('/api', customerRoutes);
app.use('/api', operatorRoutes);
app.use('/api', paymentRoutes);
app.use('/api', adminRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
