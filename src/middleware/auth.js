const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { connectDB } = require('../config/db');
const User = require('../models/User');
const { toIdString } = require('../utils/helpers');

function getJwtSecret() {
  return process.env.JWT_SECRET || process.env.BETTER_AUTH_SECRET || '';
}

function extractToken(req) {
  const auth = req.headers?.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const t = auth.slice(7).trim();
    if (t) return t;
  }
  if (req.cookies?.ecosort_token) return req.cookies.ecosort_token;
  return null;
}

async function verifyJWT(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({
        message: 'Authentication required. Please log in.',
        code: 'UNAUTHORIZED',
      });
    }

    const secret = getJwtSecret();
    if (!secret) {
      return res.status(500).json({ message: 'JWT configuration missing on server.' });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, secret);
    } catch (err) {
      return res.status(401).json({
        message:
          err.name === 'TokenExpiredError'
            ? 'Session expired. Please log in again.'
            : 'Invalid authentication token.',
        code: err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
      });
    }

    const userId = decoded?.sub || decoded?.userId || decoded?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Malformed token.', code: 'INVALID_TOKEN' });
    }

    await connectDB();

    let user = null;
    if (mongoose.Types.ObjectId.isValid(userId)) {
      user = await User.findById(userId).lean();
    }
    if (!user && decoded?.email) {
      user = await User.findOne({ email: String(decoded.email).toLowerCase() }).lean();
    }

    if (!user) {
      return res.status(401).json({ message: 'User account not found.', code: 'USER_NOT_FOUND' });
    }

    if (user.isActive === false) {
      return res.status(403).json({
        message: 'Your account has been deactivated by an administrator.',
        code: 'ACCOUNT_DEACTIVATED',
      });
    }

    req.user = {
      id: toIdString(user._id),
      email: user.email,
      name: user.name,
      phone: user.phone || '',
      image: user.image || '',
      role: user.role || 'customer',
      isActive: true,
      raw: user,
    };

    return next();
  } catch (err) {
    console.error('verifyJWT error:', err.message);
    return res.status(500).json({ message: 'Failed to verify authentication.' });
  }
}

function verifyRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required.', code: 'UNAUTHORIZED' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        message: `Access denied: requires ${allowedRoles.join(' or ')} permissions.`,
        code: 'FORBIDDEN',
      });
    }
    return next();
  };
}

module.exports = {
  getJwtSecret,
  verifyJWT,
  verifyRole,
};
