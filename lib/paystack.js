'use strict';
// Paystack payments. The customer pays on Paystack's own page, with their bank, USSD or card.
const crypto = require('crypto');
const cfg = require('./config');

const enabled = () => !!cfg.PAYSTACK_SECRET_KEY;

async function call(method, path, body) {
  if (!cfg.PAYSTACK_SECRET_KEY) throw new Error('Paystack is not configured');
  const res = await fetch(cfg.PAYSTACK_API_BASE + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + cfg.PAYSTACK_SECRET_KEY,
      'Content-Type': 'application/json',
    },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === false) {
    const e = new Error(data.message || 'Paystack error ' + res.status);
    e.provider = { message: data.message || '' };
    throw e;
  }
  return data.data;
}

// The amount always comes from our database (kobo). Reference = order code + attempt number.
const initialize = (order, { baseUrl, email }) =>
  call('POST', '/transaction/initialize', {
    email,
    amount: order.total,
    currency: 'NGN',
    reference: `${order.code}-${order.attempt || 0}`,
    callback_url: `${baseUrl}/shop/confirmation?paid=1`,
    metadata: { order_code: order.code },
  });
const verify = (reference) => call('GET', '/transaction/verify/' + encodeURIComponent(reference));
const refund = (reference) => call('POST', '/refund', { transaction: reference });

// x-paystack-signature = HMAC-SHA512 of the raw body, keyed with the secret key.
function verifyWebhook(raw, header) {
  if (!cfg.PAYSTACK_SECRET_KEY || !Buffer.isBuffer(raw) || !/^[0-9a-f]{128}$/.test(header || ''))
    return null;
  const expected = crypto.createHmac('sha512', cfg.PAYSTACK_SECRET_KEY).update(raw).digest();
  if (!crypto.timingSafeEqual(Buffer.from(header, 'hex'), expected)) return null;
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
}
module.exports = { enabled, initialize, verify, refund, verifyWebhook };
