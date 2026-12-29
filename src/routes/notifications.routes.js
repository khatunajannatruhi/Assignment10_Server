const express = require('express');
const { connectDB } = require('../config/db');
const { verifyJWT } = require('../middleware/auth');
const Notification = require('../models/Notification');
const { isValidObjectId } = require('../utils/helpers');

const router = express.Router();

router.use('/notifications', verifyJWT);

router.get('/notifications', async (req, res, next) => {
  try {
    await connectDB();
    const limit = Math.min(50, Math.max(5, parseInt(req.query.limit, 10) || 20));
    const [notifications, unreadCount] = await Promise.all([
      Notification.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(limit).lean(),
      Notification.countDocuments({ userId: req.user.id, isRead: false }),
    ]);

    return res.json({ notifications, unreadCount });
  } catch (err) {
    return next(err);
  }
});

router.patch('/notifications/read-all', async (req, res, next) => {
  try {
    await connectDB();
    await Notification.updateMany({ userId: req.user.id, isRead: false }, { $set: { isRead: true } });
    return res.json({ message: 'All notifications marked as read.' });
  } catch (err) {
    return next(err);
  }
});

router.patch('/notifications/:id/read', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: 'Invalid notification ID.' });
    }
    await connectDB();
    const notif = await Notification.findOneAndUpdate(
      { _id: id, userId: req.user.id },
      { $set: { isRead: true } },
      { new: true }
    ).lean();

    if (!notif) {
      return res.status(404).json({ message: 'Notification not found.' });
    }

    return res.json({ notification: notif });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
