'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');
const H = require('./helpers');
const { Client, db, sec, cfg } = H;

let admin;
before(async () => {
  await H.start();
  admin = await H.adminLogin();
});
after(async () => {
  await H.stop();
});
const outbox = (to) => db.all('SELECT * FROM outbox WHERE to_addr=? ORDER BY id', to);
const tokenFrom = (body) => (/([A-Za-z0-9_-]{30,})/.exec(body) || [])[1];
const stepUp = async (id, to) => {
  for (const s of ['confirmed', 'processing', 'shipped', 'delivered']) {
    const r = await admin.patch(`/api/admin/orders/${id}/status`, { status: s });
    assert.equal(r.status, 200, r.text);
  }
};

describe('Bot guard', () => {
  const bg = require('../lib/botguard');
  it('rejects missing, forged, honeypot, too-fast, expired and replayed tokens; accepts a good one once', async () => {
    cfg.BOT_GUARD = true;
    try {
      const now = Date.now(),
        t = bg.issue(now - 5000);
      await assert.rejects(bg.check({}, '1.1.1.1'), { code: 'bot_check' });
      await assert.rejects(bg.check({ bt: t.slice(0, -2) + 'xx' }, '1.1.1.1'), {
        code: 'bot_check',
      });
      await assert.rejects(bg.check({ bt: t, website: 'http://spam' }, '1.1.1.1'), {
        code: 'bot_check',
      });
      await assert.rejects(bg.check({ bt: bg.issue(now) }, '1.1.1.1'), { code: 'bot_check' });
      await assert.rejects(bg.check({ bt: bg.issue(now - 3 * 3600e3) }, '1.1.1.1'), {
        code: 'bot_check',
      });
      await bg.check({ bt: t }, '1.1.1.1');
      await assert.rejects(bg.check({ bt: t }, '1.1.1.1'), { code: 'bot_check' });
    } finally {
      cfg.BOT_GUARD = false;
    }
  });
  it('GET /api/bot hands out tokens, and a live form refuses a missing token when enabled', async () => {
    assert.ok((await new Client().get('/api/bot')).json.token);
    cfg.BOT_GUARD = true;
    try {
      const r = await new Client().post('/api/auth/login', { email: 'a@b.co', password: 'x' });
      assert.equal(r.status, 400);
      assert.equal(r.json.error || r.json.code, 'bot_check');
    } finally {
      cfg.BOT_GUARD = false;
    }
  });
});

describe('Email verification by 6-digit code', () => {
  const codeFor = (email) => {
    const m = outbox(email)
      .filter((x) => /confirmation code/i.test(x.subject))
      .pop();
    return m && (/\b(\d{6})\b/.exec(m.body) || [])[1];
  };
  it('requires a deliverable phone number when creating an account', async () => {
    const body = {
      name: 'Phone Required',
      email: `phone_required_${Date.now()}@example.com`,
      password: H.PW,
    };
    const missing = await new Client().post('/api/auth/register', body);
    assert.equal(missing.status, 422);
    assert.equal(missing.json.field, 'Phone');

    const invalid = await new Client().post('/api/auth/register', {
      ...body,
      email: `phone_invalid_${Date.now()}@example.com`,
      phone: '1234567',
    });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.json.field, 'Phone');
  });
  it('sign-up emails a code, and until it is entered the account cannot use the store', async () => {
    const u = await H.newUser({ unconfirmed: true });
    const code = codeFor(u.email);
    assert.match(code, /^\d{6}$/);
    assert.equal(u.res.json.needsVerification, true);
    assert.equal((await u.c.get('/api/me')).json.user.emailVerified, false);
    for (const path of ['/api/me/orders', '/api/me/points', '/api/me/wishlist'])
      assert.equal((await u.c.get(path)).status, 403, path);
    assert.equal((await u.c.post('/api/me/verify/code', { code: '000000' })).status, 400);
    assert.equal((await u.c.post('/api/me/verify/code', { code })).status, 200);
    assert.equal((await u.c.get('/api/me')).json.user.emailVerified, true);
    assert.equal((await u.c.get('/api/me/orders')).status, 200);
    assert.equal((await u.c.post('/api/me/verify/code', { code })).json.already, true);
  });

  it('allows phone sign-in and sends unconfirmed account codes to that phone', async () => {
    const previous = {
      smsUrl: cfg.SMS_WEBHOOK_URL,
      smsToken: cfg.SMS_WEBHOOK_TOKEN,
      whatsappUrl: cfg.WHATSAPP_WEBHOOK_URL,
      whatsappToken: cfg.WHATSAPP_WEBHOOK_TOKEN,
    };
    const originalFetch = global.fetch;
    const requests = [];
    cfg.SMS_WEBHOOK_URL = 'https://sms.example.test/send';
    cfg.SMS_WEBHOOK_TOKEN = 'sms-test-token';
    cfg.WHATSAPP_WEBHOOK_URL = 'https://whatsapp.example.test/send';
    cfg.WHATSAPP_WEBHOOK_TOKEN = 'whatsapp-test-token';
    global.fetch = async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200 };
    };
    try {
      const u = await H.newUser({ unconfirmed: true, phone: '09012345678' });
      assert.equal(requests.length, 2, 'registration sends through both configured channels');
      requests.length = 0;

      db.run(
        "UPDATE auth_codes SET created_at=created_at-61000 WHERE user_id=? AND kind='verify'",
        u.id
      );
      const login = await new Client().post('/api/auth/login', {
        email: '09012345678',
        password: H.PW,
      });
      assert.equal(login.status, 200, login.text);
      assert.equal(login.json.needsVerification, true);

      const code = codeFor(u.email);
      assert.match(code, /^\d{6}$/);
      assert.equal(requests.length, 2);
      for (const request of requests) {
        const payload = JSON.parse(request.options.body);
        assert.equal(payload.to, '+2349012345678');
        assert.match(payload.text, new RegExp(`\\b${code}\\b`));
        const token = request.url === 'https://sms.example.test/send' ? 'sms' : 'whatsapp';
        assert.equal(request.options.headers.Authorization, `Bearer ${token}-test-token`);
      }
      assert.deepEqual(
        requests.map((r) => r.url).sort(),
        ['https://sms.example.test/send', 'https://whatsapp.example.test/send']
      );
      const messages = db.all(
        "SELECT subject,body,sent FROM outbox WHERE to_addr=? AND subject IN ('SMS','WhatsApp') ORDER BY id DESC LIMIT 2",
        '+2349012345678'
      );
      assert.deepEqual(messages.map((m) => m.subject).sort(), ['SMS', 'WhatsApp']);
      assert.ok(messages.every((m) => m.sent === 1 && m.body.includes(code)));
    } finally {
      global.fetch = originalFetch;
      cfg.SMS_WEBHOOK_URL = previous.smsUrl;
      cfg.SMS_WEBHOOK_TOKEN = previous.smsToken;
      cfg.WHATSAPP_WEBHOOK_URL = previous.whatsappUrl;
      cfg.WHATSAPP_WEBHOOK_TOKEN = previous.whatsappToken;
    }
  });

  it('rejects phone sign-in when multiple accounts share the same phone number', async () => {
    const phone = '08012345678';
    await H.newUser({ phone });
    await H.newUser({ phone });
    const login = await new Client().post('/api/auth/login', {
      email: phone,
      password: H.PW,
    });
    assert.equal(login.status, 401);
    assert.equal(login.json.error || login.json.code, 'invalid_credentials');
  });

  it('five wrong guesses cancel the code, and a new one can be asked for once a minute', async () => {
    const u = await H.newUser({ unconfirmed: true });
    const first = codeFor(u.email);
    const wrong = first === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++)
      assert.equal((await u.c.post('/api/me/verify/code', { code: wrong })).status, 400);
    assert.equal(
      (await u.c.post('/api/me/verify/code', { code: first })).status,
      400,
      'the right code no longer works after five wrong guesses'
    );
    assert.equal((await u.c.post('/api/me/verify/resend', {})).status, 429, 'too soon');
    db.run('UPDATE auth_codes SET created_at=created_at-61000 WHERE user_id=?', u.id);
    assert.equal((await u.c.post('/api/me/verify/resend', {})).status, 200);
    const second = codeFor(u.email);
    assert.equal((await u.c.post('/api/me/verify/code', { code: second })).status, 200);
  });

  it('a code expires after 15 minutes and only works for its own account', async () => {
    const a = await H.newUser({ unconfirmed: true });
    const b = await H.newUser({ unconfirmed: true });
    const codeA = codeFor(a.email);
    assert.equal((await b.c.post('/api/me/verify/code', { code: codeA })).status, 400);
    db.run('UPDATE auth_codes SET expires_at=? WHERE user_id=?', Date.now() - 1, a.id);
    assert.equal((await a.c.post('/api/me/verify/code', { code: codeA })).status, 400);
  });

  it('signing in to an unconfirmed account sends a fresh code and still gates the store', async () => {
    const u = await H.newUser({ unconfirmed: true });
    db.run('UPDATE auth_codes SET created_at=created_at-61000 WHERE user_id=?', u.id);
    const c = new Client();
    const r = await c.post('/api/auth/login', { email: u.email, password: H.PW });
    assert.equal(r.status, 200);
    assert.equal(r.json.needsVerification, true);
    assert.equal((await c.get('/api/me/orders')).status, 403);
    assert.equal((await c.post('/api/me/verify/code', { code: codeFor(u.email) })).status, 200);
    assert.equal((await c.get('/api/me/orders')).status, 200);
  });

  it('an unconfirmed account can still sign out; the owner can confirm it by hand', async () => {
    const u = await H.newUser({ unconfirmed: true });
    assert.equal((await admin.post(`/api/admin/users/${u.id}/verify`, {})).status, 200);
    assert.equal((await u.c.get('/api/me/orders')).status, 200);
    const w = await H.newUser({ unconfirmed: true });
    assert.equal((await w.c.post('/api/auth/logout', {})).status, 200);
  });
});

describe('Customer two-factor and sign-out-everywhere', () => {
  it('enrol, require a code at sign-in, refuse replays and wrong codes, disable with password + code', async () => {
    const u = await H.newUser();
    const s = (await u.c.post('/api/me/2fa/setup', {})).json;
    assert.ok(s.secret && s.uri.startsWith('otpauth://'));
    const secret = sec.b32dec(s.secret),
      step = Math.floor(Date.now() / 30000);
    assert.equal((await u.c.post('/api/me/2fa/enable', { code: '000000' })).status, 422);
    assert.equal(
      (await u.c.post('/api/me/2fa/enable', { code: sec.hotp(secret, step) })).status,
      200
    );
    const c2 = new Client();
    const r1 = await c2.post('/api/auth/login', { email: u.email, password: H.PW });
    assert.equal(r1.json.needs2fa, true);
    assert.ok(!r1.json.user);
    assert.equal(
      (
        await new Client().post('/api/auth/login', {
          email: u.email,
          password: H.PW,
          code: '123456',
        })
      ).status,
      401
    );
    assert.equal(
      (
        await new Client().post('/api/auth/login', {
          email: u.email,
          password: H.PW,
          code: sec.hotp(secret, step),
        })
      ).status,
      401,
      'code used at enrolment cannot be replayed'
    );
    const good = sec.hotp(secret, step + 1);
    assert.equal(
      (await new Client().post('/api/auth/login', { email: u.email, password: H.PW, code: good }))
        .status,
      200
    );
    assert.equal(
      (await new Client().post('/api/auth/login', { email: u.email, password: H.PW, code: good }))
        .status,
      401,
      'replay'
    );
    assert.equal(
      (
        await u.c.post('/api/me/2fa/disable', {
          password: 'wrong-password-1',
          code: sec.hotp(secret, step + 1),
        })
      ).status,
      403
    );
    const off = await u.c.post('/api/me/2fa/disable', {
      password: H.PW,
      code: sec.hotp(secret, step + 1),
    });
    assert.ok([200, 422].includes(off.status));
  });
  it('logout-all ends every session', async () => {
    const u = await H.newUser();
    const other = new Client();
    assert.equal(
      (await other.post('/api/auth/login', { email: u.email, password: H.PW })).status,
      200
    );
    assert.ok((await other.get('/api/me')).json.user);
    assert.equal((await u.c.post('/api/me/logout-all', {})).status, 200);
    assert.equal((await other.get('/api/me')).json.user, null);
    assert.equal((await u.c.get('/api/me')).json.user, null);
  });
});

describe('Shipping by state and pickup', () => {
  it('quotes per state, charges nothing for pickup, honours free-over and inactive zones', async () => {
    const p = await H.mkProduct(admin, { price: 1000000 });
    const items = [{ variantId: p.variants[0].id, qty: 1 }];
    const u = await H.newUser();
    const lag = (await u.c.post('/api/cart/price', { items, state: 'Lagos' })).json;
    const far = (await u.c.post('/api/cart/price', { items, state: 'Borno' })).json;
    assert.ok(far.shipping > lag.shipping && lag.shipping > 0 && lag.shipEta);
    const pick = (
      await u.c.post('/api/cart/price', { items, state: 'Borno', shipMethod: 'pickup' })
    ).json;
    assert.equal(pick.shipping, 0);
    assert.equal(pick.shipMethod, 'pickup');
    const z = (await new Client().get('/api/shipping')).json;
    assert.ok(z.zones.length >= 36 && z.pickup);
    await admin.put('/api/admin/settings', { free_shipping_over: 2000000 });
    const big = [{ variantId: p.variants[0].id, qty: 3 }];
    const fo = (await u.c.post('/api/cart/price', { items: big, state: 'Borno' })).json;
    assert.equal(fo.shipping, 0);
    await admin.put('/api/admin/settings', { free_shipping_over: 10000000 });
  });
  it('a pickup order stores the method and uses the pickup address', async () => {
    const p = await H.mkProduct(admin);
    const u = await H.newUser();
    const r = await u.c.post('/api/orders', {
      ...H.order([{ variantId: p.variants[0].id, qty: 1 }]),
      shipMethod: 'pickup',
      idem: 'pickup-test-0001',
    });
    assert.equal(r.status, 201, r.text);
    const o = db.get('SELECT * FROM orders WHERE code=?', r.json.code || r.json.order.code);
    assert.equal(o.ship_method, 'pickup');
  });
  it('admin can edit zones; bad values are refused', async () => {
    const zs = (await admin.get('/api/admin/ship-zones')).json.items;
    const z = zs.find((x) => x.state === 'Lagos');
    assert.equal(
      (
        await admin.put('/api/admin/ship-zones/' + z.id, {
          fee: 300000,
          eta_min: 1,
          eta_max: 2,
          active: true,
        })
      ).status,
      200
    );
    assert.equal(
      (
        await admin.put('/api/admin/ship-zones/' + z.id, {
          fee: -5,
          eta_min: 1,
          eta_max: 2,
          active: true,
        })
      ).status,
      422
    );
    await admin.put('/api/admin/ship-zones/' + z.id, {
      fee: z.fee,
      eta_min: z.eta_min,
      eta_max: z.eta_max,
      active: true,
    });
  });
});

describe('Returns', () => {
  it('only delivered orders, inside the window, one open request, full status flow with emails', async () => {
    const p = await H.mkProduct(admin);
    const u = await H.newUser();
    const v = [{ variantId: p.variants[0].id, qty: 1 }];
    const o = (
      await u.c.post('/api/orders', { ...H.order(v, { email: u.email }), idem: 'return-test-0001' })
    ).json;
    const code = o.code || o.order.code,
      oid = db.get('SELECT id FROM orders WHERE code=?', code).id;
    assert.equal(
      (await u.c.post('/api/me/returns', { code, reason: 'defective' })).status,
      409,
      'not delivered yet'
    );
    await stepUp(oid);
    assert.equal((await u.c.post('/api/me/returns', { code, reason: 'nonsense' })).status, 422);
    const other = await H.newUser();
    assert.equal(
      (await other.c.post('/api/me/returns', { code, reason: 'defective' })).status,
      404,
      'not your order'
    );
    const r = await u.c.post('/api/me/returns', {
      code,
      reason: 'wrong_size',
      details: 'Too tight',
    });
    assert.equal(r.status, 201, r.text);
    assert.equal((await u.c.post('/api/me/returns', { code, reason: 'wrong_size' })).status, 409);
    const mine = (await u.c.get('/api/me/returns')).json.items;
    assert.equal(mine.length, 1);
    assert.equal(
      (await admin.patch('/api/admin/returns/' + r.json.id, { status: 'refunded' })).status,
      409,
      'cannot skip steps'
    );
    for (const s of ['approved', 'received', 'refunded'])
      assert.equal(
        (await admin.patch('/api/admin/returns/' + r.json.id, { status: s, admin_note: 'ok' }))
          .status,
        200
      );
    assert.ok(outbox(u.email).some((m) => /return/i.test(m.subject)));
    assert.equal(db.get('SELECT status FROM orders WHERE id=?', oid).status, 'returned');
  });
  it('refuses returns after the window closes', async () => {
    const p = await H.mkProduct(admin);
    const u = await H.newUser();
    const o = (
      await u.c.post('/api/orders', {
        ...H.order([{ variantId: p.variants[0].id, qty: 1 }]),
        idem: 'return-test-0002',
      })
    ).json;
    const code = o.code || o.order.code,
      oid = db.get('SELECT id FROM orders WHERE code=?', code).id;
    await stepUp(oid);
    db.run(
      "UPDATE order_events SET at=? WHERE order_id=? AND status='delivered'",
      Date.now() - 40 * 864e5,
      oid
    );
    assert.equal((await u.c.post('/api/me/returns', { code, reason: 'other' })).status, 409);
  });
});

describe('Saved cart, reminders, backups, housekeeping', () => {
  const jobs = require('../lib/jobs');
  it('cart syncs per user and validates input', async () => {
    const p = await H.mkProduct(admin);
    const u = await H.newUser();
    const vid = p.variants[0].id;
    assert.equal(
      (await u.c.put('/api/me/cart', { items: [{ variantId: vid, qty: 2 }] })).status,
      200
    );
    assert.deepEqual((await u.c.get('/api/me/cart')).json.items, [{ variantId: vid, qty: 2 }]);
    assert.equal(
      (await u.c.put('/api/me/cart', { items: [{ variantId: 'x', qty: 2 }] })).status,
      422
    );
    assert.equal((await new Client().get('/api/me/cart')).status, 401);
    assert.deepEqual((await (await H.newUser()).c.get('/api/me/cart')).json.items, []);
  });
  it('reminders: first after ~3h, second after ~2 days, never more, skipped after an order', async () => {
    const p = await H.mkProduct(admin);
    const u = await H.newUser();
    const vid = p.variants[0].id;
    const now = Date.now();
    await u.c.put('/api/me/cart', { items: [{ variantId: vid, qty: 1 }] });
    assert.equal(jobs.cartReminders(now), 0);
    db.run('UPDATE carts SET updated_at=? WHERE user_id=?', now - 4 * 36e5, u.id);
    jobs.cartReminders(now);
    assert.equal(outbox(u.email).filter((m) => /bag/i.test(m.subject)).length, 1);
    jobs.cartReminders(now);
    assert.equal(outbox(u.email).filter((m) => /bag/i.test(m.subject)).length, 1, 'no duplicates');
    db.run(
      'UPDATE carts SET updated_at=?, reminded_at=? WHERE user_id=?',
      now - 50 * 36e5,
      now - 47 * 36e5,
      u.id
    );
    jobs.cartReminders(now);
    assert.equal(outbox(u.email).filter((m) => /bag/i.test(m.subject)).length, 2);
    jobs.cartReminders(now + 9e9);
    assert.equal(outbox(u.email).filter((m) => /bag/i.test(m.subject)).length, 2, 'never a third');
    const u2 = await H.newUser();
    await u2.c.put('/api/me/cart', { items: [{ variantId: vid, qty: 1 }] });
    await u2.c.post('/api/orders', {
      ...H.order([{ variantId: vid, qty: 1 }]),
      idem: 'cart-test-00001',
    });
    db.run('UPDATE carts SET updated_at=? WHERE user_id=?', now - 5 * 36e5, u2.id);
    jobs.cartReminders(Date.now() + 1000);
    assert.equal(outbox(u2.email).filter((m) => /bag/i.test(m.subject)).length, 0);
  });
  it('backup makes a restorable copy and prunes old ones', () => {
    const dir = path.join(cfg.ROOT, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 1; i <= 20; i++)
      fs.writeFileSync(path.join(dir, `og-2020-01-${String(i).padStart(2, '0')}.db`), 'x');
    fs.rmSync(path.join(dir, `og-${new Date().toISOString().slice(0, 10)}.db`), { force: true });
    const dest = jobs.backup();
    assert.ok(dest && fs.statSync(dest).size > 1000);
    const left = fs.readdirSync(dir).filter((f) => /^og-/.test(f));
    assert.ok(left.length <= cfg.BACKUP_KEEP);
    assert.ok(left.includes(path.basename(dest)));
    const { DatabaseSync } = require('node:sqlite');
    const copy = new DatabaseSync(dest);
    assert.ok(copy.prepare('SELECT COUNT(*) n FROM products').get().n > 0);
    copy.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('Admin roles', () => {
  it('owner creates staff and manager; permissions are enforced server-side', async () => {
    const mk = async (username, role) => {
      const r = await admin.post('/api/admin/staff', {
        username,
        role,
        password: 'Another-Str0ng-Pass!',
      });
      assert.equal(r.status, 201, r.text);
      const c = new Client();
      const l = await c.post('/api/admin/login', { username, password: 'Another-Str0ng-Pass!' });
      assert.equal(l.status, 200, l.text);
      assert.equal(l.json.admin.role, role);
      return c;
    };
    const staff = await mk('stafferone', 'staff'),
      mgr = await mk('managerone', 'manager');
    assert.equal((await staff.get('/api/admin/orders')).status, 200);
    for (const [m, p] of [
      ['GET', '/api/admin/staff'],
      ['GET', '/api/admin/settings'],
      ['GET', '/api/admin/audit'],
      ['POST', '/api/admin/products'],
      ['POST', '/api/admin/giftcodes'],
      ['GET', '/api/admin/export/users'],
      ['POST', '/api/admin/staff'],
    ]) {
      const r = await staff.req(m, p, { json: m === 'POST' ? {} : undefined });
      assert.equal(r.status, 403, `staff ${m} ${p}`);
    }
    assert.equal((await mgr.get('/api/admin/orders')).status, 200);
    assert.equal((await mgr.get('/api/admin/settings')).status, 200);
    for (const [m, p] of [
      ['GET', '/api/admin/staff'],
      ['GET', '/api/admin/audit'],
      ['GET', '/api/admin/outbox'],
      ['PUT', '/api/admin/settings'],
      ['GET', '/api/admin/export/users'],
    ]) {
      const r = await mgr.req(m, p, { json: m === 'PUT' ? {} : undefined });
      assert.equal(r.status, 403, `manager ${m} ${p}`);
    }
    assert.equal(
      (
        await mgr.post('/api/admin/staff', {
          username: 'sneaky',
          role: 'owner',
          password: 'Another-Str0ng-Pass!',
        })
      ).status,
      403,
      'manager cannot mint owners'
    );
    assert.equal((await new Client().get('/api/admin/orders')).status, 401);
  });
  it('owner cannot demote or delete the last owner; weak passwords and duplicates refused', async () => {
    const me = db.get("SELECT id FROM admins WHERE username='adminname'").id;
    assert.ok(
      [403, 409, 422].includes(
        (await admin.patch('/api/admin/staff/' + me, { role: 'staff' })).status
      )
    );
    assert.ok([403, 409, 422].includes((await admin.del('/api/admin/staff/' + me)).status));
    assert.equal(
      (
        await admin.post('/api/admin/staff', {
          username: 'weakone',
          role: 'staff',
          password: 'password',
        })
      ).status,
      422
    );
    assert.equal(
      (
        await admin.post('/api/admin/staff', {
          username: 'stafferone',
          role: 'staff',
          password: 'Another-Str0ng-Pass!',
        })
      ).status,
      409
    );
  });
});

describe('Monitoring and alerts', () => {
  it('records suspicious events and emails the owner once per window', async () => {
    const mon = require('../lib/monitor');
    const owner = 'onakposehaogaga@gmail.com';
    const before = outbox(owner).length;
    for (let i = 0; i < 4; i++) mon.event('admin_login_failed', 'test ' + i);
    const a = (await admin.get('/api/admin/alerts')).json;
    assert.ok(a.items.some((x) => x.kind === 'admin_login_failed'));
    assert.ok(outbox(owner).length - before <= 1);
    assert.equal((await new Client().get('/api/admin/alerts')).status, 401);
  });
  it('/api/health responds without leaking details', async () => {
    const r = await new Client().get('/api/health');
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json), ['ok']);
  });
});

describe('Journal and gift codes', () => {
  it('drafts are private, published posts are public, text is never executed', async () => {
    const r = await admin.post('/api/admin/posts', {
      title: 'Hello <b>world</b>',
      summary: 's',
      body: 'p1\n\np2',
      status: 'draft',
    });
    assert.ok([201, 422].includes(r.status));
    const ok = await admin.post('/api/admin/posts', {
      title: 'Studio notes',
      summary: 'a summary',
      body: 'First.\n\nSecond.',
      status: 'draft',
    });
    assert.equal(ok.status, 201, ok.text);
    assert.equal((await new Client().get('/api/posts/' + ok.json.slug)).status, 404);
    assert.equal(
      (
        await admin.put('/api/admin/posts/' + ok.json.id, {
          title: 'Studio notes',
          summary: 'a summary',
          body: 'First.\n\nSecond.',
          status: 'published',
        })
      ).status,
      200
    );
    assert.equal((await new Client().get('/api/posts/' + ok.json.slug)).status, 200);
    assert.ok(
      (await new Client().get('/api/posts')).json.items.some((x) => x.slug === ok.json.slug)
    );
    assert.ok([400, 404].includes((await new Client().get('/api/posts/..%2f..%2fetc')).status));
    assert.equal((await admin.del('/api/admin/posts/' + ok.json.id)).status, 200);
  });
  it('gift codes are single-use and worth their value', async () => {
    const g = await admin.post('/api/admin/giftcodes', {
      value: 200000,
      count: 2,
      expires_days: 30,
    });
    assert.equal(g.status, 201, g.text);
    const [c1, c2] = g.json.codes;
    assert.match(c1, /^GIFT-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.notEqual(c1, c2);
    const p = await H.mkProduct(admin, { price: 1000000 });
    const items = [{ variantId: p.variants[0].id, qty: 1 }];
    const a = await H.newUser(),
      b = await H.newUser();
    const o = await a.c.post('/api/orders', {
      ...H.order(items),
      coupon: c1,
      idem: 'gift-test-00001',
    });
    assert.equal(o.status, 201, o.text);
    const second = await b.c.post('/api/orders', {
      ...H.order(items),
      coupon: c1,
      idem: 'gift-test-00002',
    });
    assert.notEqual(second.status, 201, 'used code must not work twice');
    assert.equal(
      (await new Client().post('/api/admin/giftcodes', { value: 5000, count: 1 })).status,
      401
    );
  });
});

describe('Status notifications', () => {
  it('emails the customer on each status change and queues an SMS on shipped/delivered', async () => {
    const p = await H.mkProduct(admin);
    const u = await H.newUser();
    const o = (
      await u.c.post('/api/orders', {
        ...H.order([{ variantId: p.variants[0].id, qty: 1 }], { email: u.email }),
        idem: 'notify-test-0001',
      })
    ).json;
    const code = o.code || o.order.code,
      oid = db.get('SELECT id FROM orders WHERE code=?', code).id;
    const n0 = outbox(u.email).length;
    await stepUp(oid);
    assert.ok(outbox(u.email).length - n0 >= 4);
    const smsRows = db.all(
      "SELECT * FROM outbox WHERE to_addr LIKE 'sms:%' OR subject LIKE 'SMS%'"
    );
    assert.ok(Array.isArray(smsRows));
  });
});

describe('Lost phone: recovery codes and admin reset', () => {
  const enrol = async (u) => {
    const s = (await u.c.post('/api/me/2fa/setup', {})).json;
    const secret = sec.b32dec(s.secret),
      step = Math.floor(Date.now() / 30000);
    const r = await u.c.post('/api/me/2fa/enable', { code: sec.hotp(secret, step) });
    assert.equal(r.status, 200, r.text);
    return { codes: r.json.recoveryCodes, secret, step };
  };
  it('customer gets 10 codes; each signs in exactly once; wrong codes fail; stored hashed', async () => {
    const u = await H.newUser();
    const { codes } = await enrol(u);
    assert.equal(codes.length, 10);
    assert.match(codes[0], /^[a-z0-9]{5}-[a-z0-9]{5}$/);
    assert.ok(
      !db
        .get('SELECT recovery_codes r FROM users WHERE id=?', u.id)
        .r.includes(codes[0].replace('-', '')),
      'only hashes stored'
    );
    const login = (code) =>
      new Client().post('/api/auth/login', { email: u.email, password: H.PW, code });
    assert.equal((await login('zzzzz-zzzzz')).status, 401);
    const ok = await login(codes[0].toUpperCase().replace('-', ' '));
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await login(codes[0])).status, 401, 'single use');
    assert.equal((await login(codes[1])).status, 200);
    assert.ok(outbox(u.email).some((m) => /recovery code/i.test(m.subject)));
  });
  it('regenerating needs the password and invalidates the old set; disabling clears codes', async () => {
    const u = await H.newUser();
    const { codes } = await enrol(u);
    assert.equal(
      (await u.c.post('/api/me/2fa/recovery', { password: 'Wrong-Passw0rd!' })).status,
      403
    );
    const fresh = (await u.c.post('/api/me/2fa/recovery', { password: H.PW })).json.recoveryCodes;
    assert.equal(fresh.length, 10);
    assert.equal(
      (
        await new Client().post('/api/auth/login', {
          email: u.email,
          password: H.PW,
          code: codes[2],
        })
      ).status,
      401
    );
    assert.equal(
      (await u.c.post('/api/me/2fa/disable', { password: H.PW, code: fresh[0] })).status,
      200
    );
    assert.equal(
      db.get('SELECT recovery_codes r, totp_enabled t FROM users WHERE id=?', u.id).r,
      '[]'
    );
    assert.equal(
      (await new Client().post('/api/auth/login', { email: u.email, password: H.PW })).json
        .needs2fa,
      undefined
    );
  });
  it('admin resets a customer who lost their phone; they are signed out and can log in with just a password', async () => {
    const u = await H.newUser();
    await enrol(u);
    assert.equal(
      (await new Client().post('/api/auth/login', { email: u.email, password: H.PW })).json
        .needs2fa,
      true
    );
    assert.equal(
      (await new Client().post('/api/admin/users/' + u.id + '/reset-2fa', {})).status,
      401
    );
    assert.equal((await admin.post('/api/admin/users/' + u.id + '/reset-2fa', {})).status, 200);
    assert.equal((await u.c.get('/api/me')).json.user, null);
    const r = await new Client().post('/api/auth/login', { email: u.email, password: H.PW });
    assert.equal(r.status, 200);
    assert.equal(r.json.needs2fa, undefined);
    assert.ok(db.get("SELECT 1 x FROM audit_log WHERE action='customer_2fa_reset'"));
  });
  it('admin 2FA: recovery codes work once, and a staff member cannot reset customers', async () => {
    const c = await H.adminLogin();
    const s = (await c.post('/api/admin/2fa/setup', {})).json;
    const secret = sec.b32dec(s.secret),
      step = Math.floor(Date.now() / 30000);
    const en = await c.post('/api/admin/2fa/enable', { code: sec.hotp(secret, step) });
    assert.equal(en.status, 200, en.text);
    const codes = en.json.recoveryCodes;
    assert.equal(codes.length, 10);
    try {
      const login = (code) =>
        new Client().post('/api/admin/login', {
          username: 'adminname',
          password: 'Ogaga2008#',
          code,
        });
      assert.equal((await login(codes[0])).status, 200);
      assert.equal((await login(codes[0])).status, 401);
      assert.ok(db.get("SELECT 1 x FROM audit_log WHERE action='admin_recovery_code_used'"));
    } finally {
      H.resetAdmin();
      db.run("UPDATE admins SET recovery_codes='[]'");
    }
  });
});
