const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, default: '', trim: true },
    image: { type: String, default: '' },
    role: {
      type: String,
      enum: ['customer', 'operator', 'admin'],
      default: 'customer',
    },
    isActive: { type: Boolean, default: true },
    address: { type: String, default: '' },
    city: { type: String, default: '' },
    emailVerified: { type: Boolean, default: false },
  },
  {
    collection: 'users',
    timestamps: true,
    strict: false,
  }
);

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
