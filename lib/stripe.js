'use strict';
// Stripe Checkout (hosted page) with no SDK. Card details never touch this server.
const crypto = require('crypto');
const cfg = require('./config');

// The secret key is enough: payments are confirmed by asking Stripe directly when the customer returns.
// A webhook secret adds a second path that also catches customers who close the tab after paying.
const enabled = () => !!cfg.STRIPE_SECRET_KEY;

// Stripe wants form-encoded bodies with bracket syntax for nesting.
function encode(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v === undefined || v === null) continue;
    if (typeof v === 'object') encode(v, key, out);
    else out.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(v)));
  }
  return out;
}

async function call(method, path, params, idemKey) {
  if (!cfg.STRIPE_SECRET_KEY) throw new Error('Stripe is not configured');
  const headers = {
    Authorization: 'Bearer ' + cfg.STRIPE_SECRET_KEY,
    'Content-Type': 'application/x-www-form-urlencoded',
    'Stripe-Version': '2024-06-20',
  };
  if (idemKey) headers['Idempotency-Key'] = idemKey;
  const res = await fetch(cfg.STRIPE_API_BASE + path, {
    method,
    headers,
    body: method === 'GET' ? undefined : encode(params || {}).join('&'),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error((data.error && data.error.message) || 'Stripe error ' + res.status);
    e.stripe = data.error || {};
    throw e;
  }
  return data;
}

// One hosted payment page per order. Amount is always taken from our database, never from the browser.
async function createCheckout(order, { baseUrl, email }) {
  const params = {
    mode: 'payment',
    client_reference_id: order.code,
    customer_email: email,
    success_url: `${baseUrl}/shop/confirmation?paid=1`,
    cancel_url: `${baseUrl}/shop/confirmation?cancelled=1`,
    expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
    metadata: { order_code: order.code },
    payment_intent_data: {
      metadata: { order_code: order.code },
      description: 'Order ' + order.code,
    },
    line_items: {
      0: {
        quantity: 1,
        price_data: {
          currency: cfg.STRIPE_CURRENCY,
          unit_amount: order.total,
          product_data: { name: 'Order ' + order.code },
        },
      },
    },
  };
  return call(
    'POST',
    '/v1/checkout/sessions',
    params,
    `checkout-${order.code}-${order.attempt || 0}`
  );
}
const getSession = (id) => call('GET', '/v1/checkout/sessions/' + encodeURIComponent(id));
const expireSession = (id) =>
  call('POST', `/v1/checkout/sessions/${encodeURIComponent(id)}/expire`, {});
const refund = (paymentIntent, code) =>
  call(
    'POST',
    '/v1/refunds',
    { payment_intent: paymentIntent, metadata: { order_code: code } },
    `refund-${code}`
  );

// Verify the Stripe-Signature header: HMAC-SHA256 of "<timestamp>.<raw body>", 5 minute tolerance, constant-time compare.
function verifyWebhook(raw, header, now = Date.now()) {
  if (!cfg.STRIPE_WEBHOOK_SECRET || !header || !Buffer.isBuffer(raw)) return null;
  let t = 0;
  const sigs = [];
  for (const part of String(header).split(',')) {
    const [k, v] = part.split('=');
    if (k === 't') t = parseInt(v, 10);
    else if (k === 'v1' && /^[0-9a-f]{64}$/.test(v || '')) sigs.push(v);
  }
  if (!t || !sigs.length || Math.abs(now / 1000 - t) > 300) return null;
  const expected = crypto
    .createHmac('sha256', cfg.STRIPE_WEBHOOK_SECRET)
    .update(`${t}.`)
    .update(raw)
    .digest();
  const ok = sigs.some((s) => crypto.timingSafeEqual(Buffer.from(s, 'hex'), expected));
  if (!ok) return null;
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
}
module.exports = {
  enabled,
  createCheckout,
  getSession,
  expireSession,
  refund,
  verifyWebhook,
  encode,
};
