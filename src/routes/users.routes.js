const express = require('express');
const { connectDB } = require('../config/db');
const { verifyJWT } = require('../middleware/auth');
const User = require('../models/User');
const { sanitizeUser } = require('../utils/helpers');

const router = express.Router();

router.get('/users/me', verifyJWT, async (req, res, next) => {
  try {
    await connectDB();
    const fresh = await User.findById(req.user.id).lean();
    return res.json({ user: sanitizeUser(fresh || req.user.raw) });
  } catch (err) {
    return next(err);
  }
});

// Strictly allows updating name, phone, image, address, city — NEVER role or isActive
router.patch('/users/me', verifyJWT, async (req, res, next) => {
  try {
    const body = req.body || {};
    const updates = {};

    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (name.length < 2 || name.length > 80) {
        return res.status(400).json({ message: 'Full name must be between 2 and 80 characters.' });
      }
      updates.name = name;
    }

    if (body.phone !== undefined) {
      const phone = String(body.phone).trim();
      if (phone.length > 30) {
        return res.status(400).json({ message: 'Phone number is too long.' });
      }
      updates.phone = phone;
    }

    if (body.image !== undefined) {
      const image = String(body.image).trim();
      if (image && !image.startsWith('http://') && !image.startsWith('https://')) {
        return res.status(400).json({ message: 'Image must be a valid HTTP(S) URL.' });
      }
      updates.image = image;
    }

    if (body.address !== undefined) {
      updates.address = String(body.address).trim().slice(0, 200);
    }

    if (body.city !== undefined) {
      updates.city = String(body.city).trim().slice(0, 80);
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ message: 'No valid profile fields provided.' });
    }

    await connectDB();
    const updated = await User.findByIdAndUpdate(
      req.user.id,
      { $set: updates },
      { new: true }
    ).lean();

    return res.json({
      message: 'Profile updated successfully.',
      user: sanitizeUser(updated),
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
