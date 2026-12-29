const Stripe = require('stripe');

let stripeInstance = null;

function getStripe() {
  if (stripeInstance) return stripeInstance;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || key.includes('your_stripe') || key.includes('replace_with')) {
    return null;
  }
  stripeInstance = new Stripe(key, {
    apiVersion: '2024-12-18.acacia',
  });
  return stripeInstance;
}

function isStripeConfigured() {
  return Boolean(getStripe());
}

module.exports = {
  getStripe,
  isStripeConfigured,
};
