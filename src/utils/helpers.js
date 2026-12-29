const crypto = require('crypto');
const mongoose = require('mongoose');

function escapeRegex(str = '') {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isValidObjectId(id) {
  return Boolean(id && mongoose.Types.ObjectId.isValid(String(id)));
}

function toIdString(id) {
  if (!id) return null;
  return typeof id === 'string' ? id : id.toString();
}

function slugify(text = '') {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function generateRequestNumber() {
  const year = new Date().getFullYear();
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ECO-${year}-${rand}`;
}

function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(String(password).normalize('NFKC'), salt, 64, {
    N: 16384,
    r: 16,
    p: 1,
    maxmem: 128 * 16384 * 16 * 2,
  });
  return `${salt}:${key.toString('hex')}`;
}

function sanitizeUser(user, { includePrivate = true } = {}) {
  if (!user) return null;
  const obj = typeof user.toObject === 'function' ? user.toObject() : user;
  const base = {
    id: toIdString(obj._id || obj.id),
    name: obj.name || '',
    image: obj.image || '',
    role: obj.role || 'customer',
    isActive: obj.isActive !== false,
    address: obj.address || '',
    city: obj.city || '',
    createdAt: obj.createdAt || null,
  };
  if (includePrivate) {
    base.email = obj.email || '';
    base.phone = obj.phone || '';
    base.updatedAt = obj.updatedAt || null;
  }
  return base;
}

function roundMoney(num) {
  return Math.round(Number(num || 0) * 100) / 100;
}

function roundWeight(num) {
  return Math.round(Number(num || 0) * 100) / 100;
}

module.exports = {
  escapeRegex,
  isValidObjectId,
  toIdString,
  slugify,
  generateRequestNumber,
  hashPasswordScrypt,
  sanitizeUser,
  roundMoney,
  roundWeight,
};
