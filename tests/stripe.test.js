'use strict';
// Card payments tested against a local fake Stripe API (no real money, no internet).
const http = require('http');
const crypto = require('crypto');
const fake = { sessions: {}, refunds: [], n: 0, expired: [], auth: [] };
const fakeSrv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    fake.auth.push(req.headers.authorization);
    const send = (o, s = 200) => {
      res.writeHead(s, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    const p = new URL(req.url, 'http://x');
    if (req.method === 'POST' && p.pathname === '/v1/checkout/sessions' && fake.failNext) {
      fake.failNext = false;
      return send({ error: { message: 'Invalid currency: ngn' } }, 400);
    }
    if (req.method === 'POST' && p.pathname === '/v1/checkout/sessions') {
      const q = new URLSearchParams(body);
      const id = 'cs_test_' + ++fake.n;
      fake.sessions[id] = {
        id,
        url: `http://127.0.0.1:${fakeSrv.address().port}/pay/${id}`,
        status: 'open',
        payment_status: 'unpaid',
        amount: q.get('line_items[0][price_data][unit_amount]'),
        currency: q.get('line_items[0][price_data][currency]'),
        ref: q.get('client_reference_id'),
        client_reference_id: q.get('client_reference_id'),
        amount_total: Number(q.get('line_items[0][price_data][unit_amount]')),
        payment_intent: 'pi_' + id,
        form: q,
      };
      return send(fake.sessions[id]);
    }
    let m;
    if (req.method === 'GET' && (m = p.pathname.match(/^\/v1\/checkout\/sessions\/(.+)$/)))
      return fake.sessions[m[1]]
        ? send(fake.sessions[m[1]])
        : send({ error: { message: 'no such session' } }, 404);
    if (
      req.method === 'POST' &&
      (m = p.pathname.match(/^\/v1\/checkout\/sessions\/(.+)\/expire$/))
    ) {
      fake.expired.push(m[1]);
      if (fake.sessions[m[1]]) fake.sessions[m[1]].status = 'expired';
      return send({ id: m[1], status: 'expired' });
    }
    if (req.method === 'POST' && p.pathname === '/v1/refunds') {
      fake.refunds.push(new URLSearchParams(body).get('payment_intent'));
      return send({ id: 're_1' });
    }
    send({ error: { message: 'unknown' } }, 404);
  });
});

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const WH = 'whsec_testsecret1234567890';
let H, admin;
before(async () => {
  await new Promise((r) => fakeSrv.listen(0, '127.0.0.1', r));
  process.env.STRIPE_API_BASE = `http://127.0.0.1:${fakeSrv.address().port}`;
  process.env.STRIPE_SECRET_KEY = 'sk_test_abc123';
  process.env.STRIPE_WEBHOOK_SECRET = WH;
  process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_abc123';
  H = require('./helpers');
  await H.start();
  admin = await H.adminLogin();
});
after(async () => {
  await H.stop();
  fakeSrv.close();
});

const sign = (payload, { t = Math.floor(Date.now() / 1000), secret = WH } = {}) =>
  `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`;
const hook = (event, opts) => {
  const body = JSON.stringify(event);
  return H.raw('POST', '/api/stripe/webhook', {
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sign(body, opts) },
    body,
  });
};
let evn = 0;
const completed = (o, s, over = {}) => ({
  id: 'evt_' + ++evn,
  type: 'checkout.session.completed',
  data: {
    object: {
      id: s.id,
      client_reference_id: o.code,
      payment_status: 'paid',
      amount_total: o.total,
      currency: 'ngn',
      payment_intent: 'pi_' + o.code,
      ...over,
    },
  },
});

async function cardOrder(u, qty = 1) {
  const p = await H.mkProduct(admin);
  const vid = p.variants[0].id;
  const r = await u.c.post('/api/orders', {
    ...H.order([{ variantId: vid, qty }], { email: u.email }),
    paymentMethod: 'card',
    idem: 'card-' + Math.random().toString(36).slice(2, 12),
  });
  assert.equal(r.status, 201, r.text);
  const row = H.db.get('SELECT * FROM orders WHERE code=?', r.json.order.code);
  return { o: row, vid };
}

describe('Card payments (Stripe Checkout)', () => {
  it('card shows as available, and the secret key is never exposed', async () => {
    const cfg = (await new H.Client().get('/api/config')).json;
    assert.equal(cfg.card_enabled, true);
    assert.ok(!JSON.stringify(cfg).includes('sk_test'));
  });
  it('creates one payment page per order, resumes it, and takes the amount from the database', async () => {
    const u = await H.newUser();
    const { o } = await cardOrder(u);
    const a = await u.c.post(`/api/orders/${o.code}/pay`, {});
    assert.equal(a.status, 200, a.text);
    assert.match(a.json.url, /^http:\/\/127\.0\.0\.1:\d+\/pay\/cs_test_\d+$/);
    const s = fake.sessions[a.json.url.split('/').pop()];
    assert.equal(s.amount, String(o.total));
    assert.equal(s.currency, 'ngn');
    assert.equal(s.ref, o.code);
    assert.equal(fake.auth.at(-1), 'Bearer sk_test_abc123');
    const b = await u.c.post(`/api/orders/${o.code}/pay`, {});
    assert.equal(b.json.url, a.json.url, 'same open session reused');
    s.status = 'expired';
    const c2 = await u.c.post(`/api/orders/${o.code}/pay`, {});
    assert.notEqual(c2.json.url, a.json.url, 'new session after expiry');
  });
  it('another customer cannot pay for your order; cash orders have no card page; guests are refused', async () => {
    const u = await H.newUser(),
      v = await H.newUser();
    const { o } = await cardOrder(u);
    assert.equal((await v.c.post(`/api/orders/${o.code}/pay`, {})).status, 404);
    assert.equal((await new H.Client().post(`/api/orders/${o.code}/pay`, {})).status, 401);
    const p = await H.mkProduct(admin);
    const cod = await u.c.post('/api/orders', {
      ...H.order([{ variantId: p.variants[0].id, qty: 1 }], { email: u.email }),
      idem: 'cod-pay-test-1',
    });
    assert.equal((await u.c.post(`/api/orders/${cod.json.order.code}/pay`, {})).status, 404);
  });
  it('webhook: rejects bad, missing, wrong-secret and stale signatures', async () => {
    const body = JSON.stringify({ id: 'evt_x', type: 'ping', data: { object: {} } });
    const go = (sig) =>
      H.raw('POST', '/api/stripe/webhook', {
        headers: {
          'Content-Type': 'application/json',
          ...(sig ? { 'Stripe-Signature': sig } : {}),
        },
        body,
      });
    assert.equal((await go(null)).status, 400);
    assert.equal((await go('t=1,v1=' + 'a'.repeat(64))).status, 400);
    assert.equal((await go(sign(body, { secret: 'whsec_other' }))).status, 400);
    assert.equal(
      (await go(sign(body, { t: Math.floor(Date.now() / 1000) - 3600 }))).status,
      400,
      'replay of an old signed request'
    );
    assert.equal((await go(sign(body + ' '))).status, 400, 'body tampered after signing');
    assert.equal((await go(sign(body))).status, 200);
    assert.equal((await H.raw('GET', '/api/stripe/webhook')).status >= 400, true);
  });
  it('webhook: a paid session marks the order paid and confirmed, exactly once', async () => {
    const u = await H.newUser();
    const { o } = await cardOrder(u);
    const pay = await u.c.post(`/api/orders/${o.code}/pay`, {});
    const s = fake.sessions[pay.json.url.split('/').pop()];
    const ev = completed(o, s);
    assert.equal((await hook(ev)).status, 200);
    const row = H.db.get('SELECT * FROM orders WHERE id=?', o.id);
    assert.equal(row.payment_status, 'paid');
    assert.equal(row.status, 'confirmed');
    assert.equal(row.stripe_pi, 'pi_' + o.code);
    const n = H.db.get('SELECT COUNT(*) n FROM order_events WHERE order_id=?', o.id).n;
    assert.equal((await hook(ev)).json.duplicate, true);
    assert.equal(
      H.db.get('SELECT COUNT(*) n FROM order_events WHERE order_id=?', o.id).n,
      n,
      'replayed event changes nothing'
    );
  });
  it('webhook: wrong amount or currency never marks an order paid', async () => {
    const u = await H.newUser();
    const { o } = await cardOrder(u);
    const s = { id: 'cs_x' };
    await hook(completed(o, s, { amount_total: 100 }));
    await hook(completed(o, s, { currency: 'usd' }));
    await hook(completed(o, s, { payment_status: 'unpaid' }));
    assert.equal(H.db.get('SELECT payment_status p FROM orders WHERE id=?', o.id).p, 'unpaid');
    assert.ok(H.db.get("SELECT 1 x FROM alerts WHERE kind='payment_mismatch'"));
  });
  it('webhook: unknown orders and cash orders are ignored safely', async () => {
    const u = await H.newUser();
    const p = await H.mkProduct(admin);
    const cod = await u.c.post('/api/orders', {
      ...H.order([{ variantId: p.variants[0].id, qty: 1 }], { email: u.email }),
      idem: 'cod-wh-test-01',
    });
    const row = H.db.get('SELECT * FROM orders WHERE code=?', cod.json.order.code);
    assert.equal((await hook(completed(row, { id: 'cs_y' }))).status, 200);
    assert.equal(H.db.get('SELECT payment_status p FROM orders WHERE id=?', row.id).p, 'unpaid');
    assert.equal(
      (await hook(completed({ code: 'OG-ZZZZZZZZ', total: 1 }, { id: 'cs_z' }))).status,
      200
    );
  });
  it('expired session cancels the order and returns the stock; an old session cannot cancel a newer attempt', async () => {
    const u = await H.newUser();
    const { o, vid } = await cardOrder(u);
    const before = H.db.get('SELECT stock s FROM variants WHERE id=?', vid).s;
    const pay1 = await u.c.post(`/api/orders/${o.code}/pay`, {});
    const s1 = fake.sessions[pay1.json.url.split('/').pop()];
    s1.status = 'expired';
    const pay2 = await u.c.post(`/api/orders/${o.code}/pay`, {});
    const s2 = fake.sessions[pay2.json.url.split('/').pop()];
    await hook({
      id: 'evt_e1_' + evn++,
      type: 'checkout.session.expired',
      data: { object: { id: s1.id, client_reference_id: o.code } },
    });
    assert.equal(H.db.get('SELECT status s FROM orders WHERE id=?', o.id).s, 'pending');
    await hook({
      id: 'evt_e2_' + evn++,
      type: 'checkout.session.expired',
      data: { object: { id: s2.id, client_reference_id: o.code } },
    });
    assert.equal(H.db.get('SELECT status s FROM orders WHERE id=?', o.id).s, 'cancelled');
    assert.equal(H.db.get('SELECT stock s FROM variants WHERE id=?', vid).s, before + 1);
  });
  it('payment arriving for an already-cancelled order is refunded automatically', async () => {
    const u = await H.newUser();
    const { o } = await cardOrder(u);
    assert.equal(
      (await u.c.post('/api/orders/cancel', { code: o.code, email: u.email })).status,
      200
    );
    fake.refunds.length = 0;
    await hook(completed({ ...o }, { id: 'cs_late' }, { payment_intent: 'pi_late_1' }));
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(fake.refunds, ['pi_late_1']);
    assert.equal(H.db.get('SELECT payment_status p FROM orders WHERE id=?', o.id).p, 'unpaid');
  });
  it('cancelling a paid card order refunds it through Stripe', async () => {
    const u = await H.newUser();
    const { o } = await cardOrder(u);
    const pay = await u.c.post(`/api/orders/${o.code}/pay`, {});
    await hook(completed(o, fake.sessions[pay.json.url.split('/').pop()]));
    fake.refunds.length = 0;
    assert.equal(
      (await admin.patch(`/api/admin/orders/${o.id}/status`, { status: 'cancelled' })).status,
      200
    );
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(fake.refunds, ['pi_' + o.code]);
    assert.equal(H.db.get('SELECT payment_status p FROM orders WHERE id=?', o.id).p, 'refunded');
  });
  it('unpaid card orders older than 2 hours are cancelled by the housekeeping job', async () => {
    const u = await H.newUser();
    const { o, vid } = await cardOrder(u);
    const jobs = require('../lib/jobs');
    assert.equal(
      jobs.expireCardOrders(Date.now()),
      0 +
        H.db.get(
          "SELECT COUNT(*) n FROM orders WHERE payment_method='card' AND payment_status='unpaid' AND status='pending' AND created_at<?",
          Date.now() - 7200e3
        ).n
    );
    H.db.run('UPDATE orders SET created_at=? WHERE id=?', Date.now() - 3 * 3600e3, o.id);
    assert.ok(jobs.expireCardOrders(Date.now()) >= 1);
    assert.equal(H.db.get('SELECT status s FROM orders WHERE id=?', o.id).s, 'cancelled');
  });
});

describe('When Stripe refuses', () => {
  it('shows the customer the reason instead of failing silently', async () => {
    const u = await H.newUser();
    const { o } = await cardOrder(u);
    fake.failNext = true;
    const r = await u.c.post(`/api/orders/${o.code}/pay`, {});
    assert.equal(r.status, 502);
    assert.match(r.json.message, /Invalid currency: ngn/);
    assert.equal((await u.c.post(`/api/orders/${o.code}/pay`, {})).status, 200, 'can retry');
  });
});

describe('Confirming a payment without the webhook', () => {
  it('asks Stripe, and only marks the order paid when Stripe says paid and the amount matches', async () => {
    const u = await H.newUser(),
      v = await H.newUser();
    const { o } = await cardOrder(u);
    const pay = await u.c.post(`/api/orders/${o.code}/pay`, {});
    const s = fake.sessions[pay.json.url.split('/').pop()];
    assert.equal(
      (await u.c.post(`/api/orders/${o.code}/confirm-payment`, {})).json.paymentStatus,
      'unpaid',
      'customer says paid, Stripe says not'
    );
    assert.equal((await v.c.post(`/api/orders/${o.code}/confirm-payment`, {})).status, 404);
    s.payment_status = 'paid';
    s.amount_total = 5;
    assert.equal(
      (await u.c.post(`/api/orders/${o.code}/confirm-payment`, {})).json.paymentStatus,
      'unpaid',
      'wrong amount refused'
    );
    s.amount_total = o.total;
    const r = await u.c.post(`/api/orders/${o.code}/confirm-payment`, {});
    assert.equal(r.json.paymentStatus, 'paid');
    assert.equal(r.json.status, 'confirmed');
    assert.equal(
      (await u.c.post(`/api/orders/${o.code}/confirm-payment`, {})).json.paymentStatus,
      'paid'
    );
  });
});

describe('Upgrading an existing database', () => {
  it('widens the payment-method check in place without losing rows, and only once', () => {
    const { DatabaseSync } = require('node:sqlite');
    const { allowCardPayments } = require('../lib/db');
    // Newer Node builds open SQLite in defensive mode, which forbids editing sqlite_master: the migration must not need it.
    let d;
    try {
      d = new DatabaseSync(':memory:', { defensive: true });
    } catch {
      d = new DatabaseSync(':memory:');
    }
    d.exec('PRAGMA foreign_keys=ON');
    d.exec(`CREATE TABLE orders(id INTEGER PRIMARY KEY, code TEXT, payment_method TEXT NOT NULL CHECK(payment_method IN ('cod','transfer')));
      CREATE TABLE order_items(id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders(id));
      CREATE UNIQUE INDEX orders_code ON orders(code);
      INSERT INTO orders(code,payment_method) VALUES ('A','cod'); INSERT INTO order_items(order_id) VALUES (1);`);
    assert.throws(() => d.exec("INSERT INTO orders(code,payment_method) VALUES ('B','card')"));
    assert.equal(allowCardPayments(d), true);
    d.exec("INSERT INTO orders(code,payment_method) VALUES ('B','card')");
    assert.throws(() => d.exec("INSERT INTO orders(code,payment_method) VALUES ('C','bitcoin')"));
    assert.equal(d.prepare('SELECT COUNT(*) n FROM orders').get().n, 2);
    assert.equal(d.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(d.prepare('SELECT COUNT(*) n FROM order_items').get().n, 1);
    assert.throws(
      () => d.exec("INSERT INTO orders(code,payment_method) VALUES ('A','cod')"),
      /UNIQUE/
    );
    assert.equal(d.prepare('PRAGMA foreign_key_check').all().length, 0);
    d.exec("INSERT INTO orders(code,payment_method) VALUES ('E','bank')");
    assert.equal(allowCardPayments(d), false);
  });
});
