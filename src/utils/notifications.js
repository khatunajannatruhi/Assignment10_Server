const Notification = require('../models/Notification');
const User = require('../models/User');
const { toIdString } = require('./helpers');

async function createNotification({ userId, title, message, type = 'info', requestId = null }) {
  if (!userId) return null;
  try {
    return await Notification.create({
      userId: toIdString(userId),
      title,
      message,
      type,
      requestId: requestId ? toIdString(requestId) : null,
      isRead: false,
    });
  } catch (err) {
    console.warn('Notification create warning:', err.message);
    return null;
  }
}

async function notifyAdmins({ title, message, type = 'info', requestId = null }) {
  try {
    const admins = await User.find({ role: 'admin', isActive: { $ne: false } })
      .select('_id')
      .lean();
    if (admins.length === 0) return;
    await Notification.insertMany(
      admins.map((a) => ({
        userId: a._id.toString(),
        title,
        message,
        type,
        requestId: requestId ? toIdString(requestId) : null,
        isRead: false,
      }))
    );
  } catch (err) {
    console.warn('Admin notification warning:', err.message);
  }
}

module.exports = {
  createNotification,
  notifyAdmins,
};
