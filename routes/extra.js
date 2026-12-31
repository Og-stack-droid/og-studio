'use strict';
// Customer extras: email verification, two-step sign-in, returns, the saved cart, shipping prices, the journal and the health check.
const cfg = require('../lib/config');
const { get, all, run, tx, audit } = require('../lib/db');
const sec = require('../lib/security');
const auth = require('../lib/auth');
const V = require('../lib/validate');
const { err } = require('../lib/http');
const settings = require('../lib/settings');
const store = require('../lib/store');
const mailer = require('../lib/mailer');
const codes = require('../lib/codes');
const shipping = require('../lib/shipping');
const recovery = require('../lib/recovery');
const ORDER_CODE = /^OG-[0-9A-HJKMNP-TV-Z]{8}$/;
const LIMIT = (name, max, windowMs) => ({ name, max, windowMs });
const REASONS = {
  wrong_size: 'Wrong size or fit',
  defective: 'Damaged or faulty',
  not_as_described: 'Not as described',
  changed_mind: 'Changed my mind',
  other: 'Other',
};

module.exports = function register(r) {
  r.get('/api/health', { noSession: true }, (c) => {
    c.headers = { 'Cache-Control': 'no-store' };
    get('SELECT 1 x');
    return { ok: true };
  });
  r.get('/api/shipping', { noSession: true }, (c) => {
    c.headers = { 'Cache-Control': 'no-cache' };
    const s = settings.getAll();
    return {
      zones: shipping
        .list()
        .filter((z) => z.active)
        .map((z) => ({ state: z.state, fee: z.fee, eta: shipping.etaText(z.eta_min, z.eta_max) })),
      pickup: !!s.pickup_enabled,
      pickupAddress: s.pickup_address,
      freeOver: s.free_shipping_over,
      defaultFee: s.shipping_fee,
    };
  });

  // Confirming the email address with the 6-digit code
  r.post(
    '/api/me/verify/code',
    { user: true, unverifiedOk: true, limit: LIMIT('vcode', 15, 900e3) },
    (c) => {
      if (c.user.email_verified) return { ok: true, already: true };
      if (!codes.check(c.user.id, 'verify', c.body.code))
        throw err(400, 'invalid_code', 'That code is not correct, or it has expired.');
      run('UPDATE users SET email_verified=1 WHERE id=?', c.user.id);
      return { ok: true };
    }
  );
  r.post(
    '/api/me/verify/resend',
    { user: true, unverifiedOk: true, limit: LIMIT('vresend', 6, 3600e3) },
    async (c) => {
      if (c.user.email_verified) return { ok: true, already: true };
      await codes.send(c.user, 'verify', { strict: true });
      return { ok: true };
    }
  );

  // Customer two-factor + sign out everywhere
  r.post('/api/me/2fa/setup', { user: true, limit: LIMIT('c2fa', 10, 900e3) }, (c) => {
    if (c.user.totp_enabled) throw err(409, 'already', 'Two-factor authentication is already on');
    const secret = sec.newTotpSecret();
    run('UPDATE users SET totp_secret=? WHERE id=?', sec.seal(secret), c.user.id);
    return { secret, uri: sec.totpUri(secret, c.user.email) };
  });
  r.post('/api/me/2fa/enable', { user: true, limit: LIMIT('c2fa', 10, 900e3) }, (c) => {
    const u = get('SELECT * FROM users WHERE id=?', c.user.id);
    if (!u.totp_secret) throw err(409, 'no_setup', 'Start setup first');
    const counter = sec.totpVerify(
      sec.unseal(u.totp_secret),
      String(c.body.code || '').replace(/\s/g, ''),
      0
    );
    if (!counter) throw err(422, 'invalid_code', 'That code is not correct');
    run('UPDATE users SET totp_enabled=1, totp_last=? WHERE id=?', counter, u.id);
    audit(u.email, 'customer_2fa_enabled', '', c.ip);
    return { ok: true, recoveryCodes: recovery.generate('users', u.id) };
  });
  r.post('/api/me/2fa/disable', { user: true, limit: LIMIT('c2fa', 10, 900e3) }, async (c) => {
    const u = get('SELECT * FROM users WHERE id=?', c.user.id);
    if (
      typeof c.body.password !== 'string' ||
      !(await sec.verifyPassword(c.body.password, u.pass_hash))
    )
      throw err(403, 'invalid_credentials', 'Incorrect password');
    if (u.totp_enabled && !recovery.verifySecond('users', u, c.body.code).ok)
      throw err(422, 'invalid_code', 'That code is not correct');
    run("UPDATE users SET totp_enabled=0, totp_secret=NULL, recovery_codes='[]' WHERE id=?", u.id);
    audit(u.email, 'customer_2fa_disabled', '', c.ip);
    return { ok: true };
  });
  r.post('/api/me/2fa/recovery', { user: true, limit: LIMIT('c2fa', 10, 900e3) }, async (c) => {
    const u = get('SELECT * FROM users WHERE id=?', c.user.id);
    if (!u.totp_enabled) throw err(409, 'no_2fa', 'Turn on two-step sign-in first');
    if (
      typeof c.body.password !== 'string' ||
      !(await sec.verifyPassword(c.body.password, u.pass_hash))
    )
      throw err(403, 'invalid_credentials', 'Incorrect password');
    audit(u.email, 'recovery_codes_regenerated', '', c.ip);
    return { recoveryCodes: recovery.generate('users', u.id) };
  });
  r.post('/api/me/logout-all', { user: true, limit: LIMIT('logoutall', 10, 3600e3) }, (c) => {
    auth.destroyAll('user', c.user.id);
    c.cookies.push(auth.clearCookie('user'));
    return { ok: true };
  });

  // Returns
  r.get('/api/returns/reasons', { noSession: true }, () => ({
    reasons: Object.entries(REASONS).map(([key, label]) => ({ key, label })),
  }));
  r.post('/api/me/returns', { user: true, limit: LIMIT('return', 6, 3600e3) }, (c) => {
    const s = settings.getAll();
    const code = V.str(c.body.code, { min: 1, max: 20, label: 'Order code' }).toUpperCase();
    const o = ORDER_CODE.test(code)
      ? get('SELECT * FROM orders WHERE code=? AND user_id=?', code, c.user.id)
      : null;
    if (!o) throw err(404, 'not_found', 'We could not find that order');
    if (o.status !== 'delivered')
      throw err(409, 'not_delivered', 'Only delivered orders can be returned');
    const deliveredAt =
      (
        get(
          "SELECT at FROM order_events WHERE order_id=? AND status='delivered' ORDER BY id DESC",
          o.id
        ) || {}
      ).at || o.updated_at;
    if (!s.return_window_days || Date.now() - deliveredAt > s.return_window_days * 864e5)
      throw err(
        409,
        'window_closed',
        `Returns are accepted within ${s.return_window_days} days of delivery`
      );
    const reason = V.oneOf(c.body.reason, Object.keys(REASONS), 'Reason');
    const details = V.str(c.body.details, {
      max: 500,
      multiline: true,
      label: 'Details',
      optional: true,
    });
    const now = Date.now();
    try {
      const id = Number(
        run(
          'INSERT INTO returns(order_id,user_id,reason,details,created_at,updated_at) VALUES (?,?,?,?,?,?)',
          o.id,
          c.user.id,
          reason,
          details,
          now,
          now
        ).lastInsertRowid
      );
      run(
        'INSERT INTO order_events(order_id,status,note,at) VALUES (?,?,?,?)',
        o.id,
        'return_requested',
        REASONS[reason],
        now
      );
      const to = s.owner_alert_email;
      if (to)
        mailer.queue(
          to,
          `Return requested for ${o.code}`,
          `${o.name} asked to return order ${o.code}.\nReason: ${REASONS[reason]}\n${details}\n\nReview it under Returns in your admin panel.`
        );
      c.status = 201;
      return { id, status: 'requested' };
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message)))
        throw err(409, 'already', 'A return is already in progress for this order');
      throw e;
    }
  });
  r.get('/api/me/returns', { user: true }, (c) => ({
    items: all(
      'SELECT r.id,r.reason,r.details,r.status,r.admin_note,r.created_at,o.code FROM returns r JOIN orders o ON o.id=r.order_id WHERE r.user_id=? ORDER BY r.id DESC LIMIT 50',
      c.user.id
    ).map((x) => ({ ...x, reasonLabel: REASONS[x.reason] })),
  }));

  // Saved cart (powers abandoned-cart reminders and cross-device bags)
  r.put('/api/me/cart', { user: true, limit: LIMIT('cart', 120, 3600e3) }, (c) => {
    const items = Array.isArray(c.body.items)
      ? c.body.items.slice(0, 40).map((i) => ({
          variantId: V.int(i.variantId, { min: 1, max: 2 ** 40, label: 'Item' }),
          qty: V.int(i.qty, { min: 1, max: 20, label: 'Quantity' }),
        }))
      : [];
    if (!items.length) run('DELETE FROM carts WHERE user_id=?', c.user.id);
    else
      run(
        'INSERT INTO carts(user_id,items,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET items=excluded.items, updated_at=excluded.updated_at, reminders=0, reminded_at=0',
        c.user.id,
        JSON.stringify(items),
        Date.now()
      );
    return { ok: true };
  });
  r.get('/api/me/cart', { user: true }, (c) => {
    const row = get('SELECT items FROM carts WHERE user_id=?', c.user.id);
    let items = [];
    try {
      items = row ? JSON.parse(row.items) : [];
    } catch {
      /* empty */
    }
    return { items };
  });

  // Journal (blog)
  r.get('/api/posts', { noSession: true }, (c) => {
    c.headers = { 'Cache-Control': 'no-cache' };
    return {
      items: all(
        "SELECT slug,title,summary,created_at FROM posts WHERE status='published' ORDER BY created_at DESC LIMIT 50"
      ),
    };
  });
  r.get('/api/posts/:slug', { noSession: true }, (c) => {
    const p = /^[a-z0-9-]{1,120}$/.test(c.params.slug)
      ? get(
          "SELECT slug,title,summary,body,created_at FROM posts WHERE slug=? AND status='published'",
          c.params.slug
        )
      : null;
    if (!p) throw err(404, 'not_found', 'Post not found');
    return p;
  });
};
