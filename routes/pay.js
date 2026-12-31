'use strict';
// Online payment with Paystack. The amount always comes from our own order, never from the browser.
const cfg = require('../lib/config');
const { get, run, audit } = require('../lib/db');
const { err } = require('../lib/http');
const paystack = require('../lib/paystack');
const store = require('../lib/store');
const monitor = require('../lib/monitor');

const ORDER_CODE = /^OG-[A-Z0-9]{8}$/;
const LIMIT = (name, max, windowMs) => ({ name, max, windowMs });

function baseUrl(c) {
  if (cfg.SITE_URL) return cfg.SITE_URL.replace(/\/+$/, '');
  const o = c.req.headers.origin;
  if (o && /^https?:\/\/[A-Za-z0-9.:-]+$/.test(o)) return o;
  throw err(500, 'config', 'SITE_URL is not set');
}
const safeUrl = (u) => {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || (process.env.NODE_ENV === 'test' && x.protocol === 'http:');
  } catch {
    return false;
  }
};

function markPaid(order) {
  const r = run(
    "UPDATE orders SET payment_status='paid', updated_at=? WHERE id=? AND payment_status='unpaid'",
    Date.now(),
    order.id
  );
  if (r.changes === 1) {
    run(
      'INSERT INTO order_events(order_id,status,note,at) VALUES (?,?,?,?)',
      order.id,
      order.status,
      'Paid online',
      Date.now()
    );
    if (order.status === 'pending') store.setStatus(order.id, 'confirmed', 'Paid online');
  }
}

// A Paystack transaction counts only when it succeeded, belongs to this order, and matches amount + currency.
function settle(o, t) {
  if (t.status !== 'success') return;
  const ref = String(t.reference || '');
  if (!ref.startsWith(o.code + '-')) return;
  if (t.amount !== o.total || String(t.currency).toUpperCase() !== 'NGN') {
    monitor.event(
      'payment_mismatch',
      `${o.code}: got ${t.amount} ${t.currency}, expected ${o.total}`
    );
    return;
  }
  if (o.status === 'cancelled' || o.status === 'returned') {
    monitor.event('paid_cancelled_order', o.code);
    paystack.refund(ref).catch((e) => monitor.event('refund_failed', `${o.code}: ${e.message}`));
    return;
  }
  markPaid(o);
}

module.exports = (r) => {
  // Start (or resume) payment for one of the signed-in customer's own orders.
  r.post('/api/orders/:code/pay', { user: true, limit: LIMIT('pay', 20, 3600e3) }, async (c) => {
    if (!ORDER_CODE.test(c.params.code)) throw err(404, 'not_found', 'Order not found');
    const o = get('SELECT * FROM orders WHERE code=? AND user_id=?', c.params.code, c.user.id);
    if (!o || o.payment_method !== 'bank') throw err(404, 'not_found', 'Order not found');
    if (!paystack.enabled())
      throw err(503, 'payment_unavailable', 'Online payment is not available right now.');
    if (o.payment_status !== 'unpaid' || o.status !== 'pending')
      throw err(409, 'not_payable', 'This order does not need payment.');
    // A fresh reference per attempt. If the last one was already paid, say so.
    try {
      let attempt = o.pay_attempt;
      if (o.pay_ref) {
        const t = await paystack.verify(o.pay_ref).catch(() => null);
        if (t && t.status === 'success') return { paid: true };
        attempt += 1;
      }
      const t = await paystack.initialize(
        { code: o.code, total: o.total, attempt },
        { baseUrl: baseUrl(c), email: o.email }
      );
      if (!t.authorization_url || !safeUrl(t.authorization_url))
        throw new Error('Paystack returned no payment page');
      run('UPDATE orders SET pay_ref=?, pay_attempt=? WHERE id=?', t.reference, attempt, o.id);
      return { url: t.authorization_url };
    } catch (e) {
      if (e.status) throw e;
      monitor.event('payment_error', e.message);
      console.error('  [paystack] Could not start payment for ' + o.code + ': ' + e.message);
      // Paystack's own messages describe setup problems (account, key, channel) and are safe to show.
      const why =
        e.provider && e.provider.message
          ? ' Paystack says: ' + String(e.provider.message).slice(0, 200)
          : '';
      throw err(502, 'payment_unavailable', 'We could not start the bank payment.' + why);
    }
  });

  // The customer came back from Paystack: ask Paystack (server to server) whether this order was really paid.
  r.post(
    '/api/orders/:code/confirm-payment',
    { user: true, limit: LIMIT('payconfirm', 60, 3600e3) },
    async (c) => {
      if (!ORDER_CODE.test(c.params.code)) throw err(404, 'not_found', 'Order not found');
      const o = get('SELECT * FROM orders WHERE code=? AND user_id=?', c.params.code, c.user.id);
      if (!o || o.payment_method !== 'bank') throw err(404, 'not_found', 'Order not found');
      if (o.payment_status === 'unpaid' && o.pay_ref && o.status === 'pending') {
        try {
          settle(o, await paystack.verify(o.pay_ref));
        } catch (e) {
          monitor.event('payment_error', e.message);
        }
      }
      const n = get('SELECT status, payment_status FROM orders WHERE id=?', o.id);
      return { status: n.status, paymentStatus: n.payment_status };
    }
  );

  // Paystack calls this. The HMAC signature is the proof; no cookies or CSRF token.
  r.post(
    '/api/paystack/webhook',
    {
      noSession: true,
      raw: true,
      webhook: true,
      maxBytes: 262144,
      limit: LIMIT('pswh', 300, 60000),
    },
    (c) => {
      const ev = paystack.verifyWebhook(c.raw, c.req.headers['x-paystack-signature']);
      if (!ev || !ev.data || typeof ev.event !== 'string') {
        audit('paystack', 'webhook_rejected', '', c.ip);
        throw err(400, 'bad_signature', 'Invalid signature');
      }
      if (ev.event === 'charge.success') {
        const t = ev.data;
        const code = String((t.metadata && t.metadata.order_code) || '');
        const o = ORDER_CODE.test(code)
          ? get("SELECT * FROM orders WHERE code=? AND payment_method='bank'", code)
          : null;
        if (o && o.payment_status === 'unpaid') settle(o, t);
      }
      return { received: true };
    }
  );
};
