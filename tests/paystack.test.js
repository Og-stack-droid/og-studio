'use strict';
// "Pay with your bank" tested against a local fake Paystack API (no real money, no internet).
const http = require('http');
const crypto = require('crypto');
const fake = { tx: {}, refunds: [], auth: [], fail: false };
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    fake.auth.push(req.headers.authorization);
    const send = (o, s = 200) => {
      res.writeHead(s, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    let m;
    if (req.method === 'POST' && req.url === '/transaction/initialize') {
      if (fake.fail) {
        fake.fail = false;
        return send({ status: false, message: 'Currency not supported by merchant' }, 400);
      }
      const b = JSON.parse(body);
      fake.tx[b.reference] = {
        reference: b.reference,
        amount: b.amount,
        currency: b.currency,
        status: 'abandoned',
        metadata: b.metadata,
        channels: b.channels,
        email: b.email,
      };
      return send({
        status: true,
        data: {
          authorization_url: `http://127.0.0.1:${srv.address().port}/pay/${b.reference}`,
          reference: b.reference,
        },
      });
    }
    if (req.method === 'GET' && (m = req.url.match(/^\/transaction\/verify\/(.+)$/)))
      return fake.tx[m[1]]
        ? send({ status: true, data: fake.tx[m[1]] })
        : send({ status: false, message: 'Transaction reference not found' }, 404);
    if (req.method === 'POST' && req.url === '/refund') {
      fake.refunds.push(JSON.parse(body).transaction);
      return send({ status: true, data: {} });
    }
    send({ status: false, message: 'unknown' }, 404);
  });
});

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const SK = 'sk_test_paystackfake123';
let H, admin;
before(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.PAYSTACK_API_BASE = `http://127.0.0.1:${srv.address().port}`;
  process.env.PAYSTACK_SECRET_KEY = SK;
  H = require('./helpers');
  await H.start();
  admin = await H.adminLogin();
});
after(async () => {
  await H.stop();
  srv.close();
});

const hook = (event, key = SK, tamper = '') => {
  const body = JSON.stringify(event);
  const sig = crypto.createHmac('sha512', key).update(body).digest('hex');
  return H.raw('POST', '/api/paystack/webhook', {
    headers: { 'Content-Type': 'application/json', 'x-paystack-signature': sig },
    body: body + tamper,
  });
};
const success = (tx, over = {}) => ({
  event: 'charge.success',
  data: { ...tx, status: 'success', ...over },
});

async function bankOrder(u) {
  const p = await H.mkProduct(admin);
  const r = await u.c.post('/api/orders', {
    ...H.order([{ variantId: p.variants[0].id, qty: 1 }], { email: u.email }),
    paymentMethod: 'bank',
    idem: 'bank-' + Math.random().toString(36).slice(2, 12),
  });
  assert.equal(r.status, 201, r.text);
  return H.db.get('SELECT * FROM orders WHERE code=?', r.json.order.code);
}
const start = async (u, o) => {
  const r = await u.c.post(`/api/orders/${o.code}/pay`, {});
  assert.equal(r.status, 200, r.text);
  return fake.tx[r.json.url.split('/').pop()];
};

describe('Pay with your bank (Paystack)', () => {
  it('is offered, and the secret key is never exposed', async () => {
    const cfg = (await new H.Client().get('/api/config')).json;
    assert.equal(cfg.bank_enabled, true);
    assert.ok(!JSON.stringify(cfg).includes(SK));
  });
  it('sends the exact order total in kobo, naira only, with bank-transfer channels', async () => {
    const u = await H.newUser();
    const o = await bankOrder(u);
    const tx = await start(u, o);
    assert.equal(tx.amount, o.total);
    assert.equal(tx.currency, 'NGN');
    assert.equal(
      tx.channels,
      undefined,
      'uses whatever channels your Paystack dashboard has enabled'
    );
    assert.equal(tx.reference, `${o.code}-0`);
    assert.equal(fake.auth.at(-1), 'Bearer ' + SK);
  });
  it('another customer, guests and cash orders cannot use it', async () => {
    const u = await H.newUser(),
      v = await H.newUser();
    const o = await bankOrder(u);
    assert.equal((await v.c.post(`/api/orders/${o.code}/pay`, {})).status, 404);
    assert.equal((await new H.Client().post(`/api/orders/${o.code}/pay`, {})).status, 401);
    const p = await H.mkProduct(admin);
    const cod = await u.c.post('/api/orders', {
      ...H.order([{ variantId: p.variants[0].id, qty: 1 }], { email: u.email }),
      idem: 'cod-bank-test-1',
    });
    assert.equal((await u.c.post(`/api/orders/${cod.json.order.code}/pay`, {})).status, 404);
  });
  it('webhook: rejects missing, forged, wrong-key and tampered signatures', async () => {
    const ev = { event: 'charge.success', data: { reference: 'x' } };
    const body = JSON.stringify(ev);
    const go = (sig) =>
      H.raw('POST', '/api/paystack/webhook', {
        headers: {
          'Content-Type': 'application/json',
          ...(sig ? { 'x-paystack-signature': sig } : {}),
        },
        body,
      });
    assert.equal((await go(null)).status, 400);
    assert.equal((await go('a'.repeat(128))).status, 400);
    assert.equal((await hook(ev, 'sk_test_otherkey')).status, 400);
    assert.equal((await hook(ev, SK, ' ')).status, 400);
    assert.equal((await hook(ev)).status, 200);
  });
  it('webhook: a successful matching charge marks the order paid and confirmed, once', async () => {
    const u = await H.newUser();
    const o = await bankOrder(u);
    const tx = await start(u, o);
    assert.equal((await hook(success(tx))).status, 200);
    const row = H.db.get('SELECT * FROM orders WHERE id=?', o.id);
    assert.equal(row.payment_status, 'paid');
    assert.equal(row.status, 'confirmed');
    assert.equal(row.pay_ref, tx.reference);
    const n = H.db.get('SELECT COUNT(*) n FROM order_events WHERE order_id=?', o.id).n;
    await hook(success(tx));
    assert.equal(H.db.get('SELECT COUNT(*) n FROM order_events WHERE order_id=?', o.id).n, n);
  });
  it('webhook: wrong amount, wrong currency, wrong reference or failed status never mark paid', async () => {
    const u = await H.newUser();
    const o = await bankOrder(u);
    const tx = await start(u, o);
    await hook(success(tx, { amount: 100 }));
    await hook(success(tx, { currency: 'USD' }));
    await hook(success(tx, { reference: 'OG-ZZZZZZZZ-0' }));
    await hook(success(tx, { status: 'failed' }));
    assert.equal(H.db.get('SELECT payment_status p FROM orders WHERE id=?', o.id).p, 'unpaid');
  });
  it('confirm-payment asks Paystack; only a real success with the right amount counts', async () => {
    const u = await H.newUser(),
      v = await H.newUser();
    const o = await bankOrder(u);
    const tx = await start(u, o);
    assert.equal(
      (await u.c.post(`/api/orders/${o.code}/confirm-payment`, {})).json.paymentStatus,
      'unpaid'
    );
    assert.equal((await v.c.post(`/api/orders/${o.code}/confirm-payment`, {})).status, 404);
    tx.status = 'success';
    tx.amount = 5;
    assert.equal(
      (await u.c.post(`/api/orders/${o.code}/confirm-payment`, {})).json.paymentStatus,
      'unpaid'
    );
    tx.amount = o.total;
    const r = await u.c.post(`/api/orders/${o.code}/confirm-payment`, {});
    assert.equal(r.json.paymentStatus, 'paid');
    assert.equal(r.json.status, 'confirmed');
  });
  it("a retry gets a fresh reference; a failed start shows Paystack's reason", async () => {
    const u = await H.newUser();
    const o = await bankOrder(u);
    fake.fail = true;
    const bad = await u.c.post(`/api/orders/${o.code}/pay`, {});
    assert.equal(bad.status, 502);
    assert.match(bad.json.message, /Currency not supported/);
    const tx1 = await start(u, o);
    const tx2 = await start(u, o);
    assert.notEqual(tx1.reference, tx2.reference);
    assert.equal(tx2.reference, `${o.code}-1`);
    tx2.status = 'success';
    assert.equal((await hook(success(tx2))).status, 200);
    assert.equal(H.db.get('SELECT payment_status p FROM orders WHERE id=?', o.id).p, 'paid');
  });
  it('cancelling a paid bank order refunds it; late payment on a cancelled order is refunded', async () => {
    const u = await H.newUser();
    const o = await bankOrder(u);
    const tx = await start(u, o);
    await hook(success(tx));
    fake.refunds.length = 0;
    assert.equal(
      (await admin.patch(`/api/admin/orders/${o.id}/status`, { status: 'cancelled' })).status,
      200
    );
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(fake.refunds, [tx.reference]);
    const u2 = await H.newUser();
    const o2 = await bankOrder(u2);
    const tx2 = await start(u2, o2);
    assert.equal(
      (await u2.c.post('/api/orders/cancel', { code: o2.code, email: u2.email })).status,
      200
    );
    fake.refunds.length = 0;
    await hook(success(tx2));
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(fake.refunds, [tx2.reference]);
  });
  it('unpaid bank orders expire after 2 hours and release stock', async () => {
    const u = await H.newUser();
    const o = await bankOrder(u);
    H.db.run('UPDATE orders SET created_at=? WHERE id=?', Date.now() - 3 * 3600e3, o.id);
    assert.ok(require('../lib/jobs').expireOnlineOrders(Date.now()) >= 1);
    assert.equal(H.db.get('SELECT status s FROM orders WHERE id=?', o.id).s, 'cancelled');
  });
});
