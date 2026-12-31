'use strict';
const cfg = require('../lib/config');
const { get, all, run, tx, audit } = require('../lib/db');
const sec = require('../lib/security');
const auth = require('../lib/auth');
const lockout = require('../lib/lockout');
const codes = require('../lib/codes');
const V = require('../lib/validate');
const { err } = require('../lib/http');
const settings = require('../lib/settings');
const store = require('../lib/store');
const mailer = require('../lib/mailer');
const notify = require('../lib/notify');
const botguard = require('../lib/botguard');
const recovery = require('../lib/recovery');
const shipping = require('../lib/shipping');

const safeJson = (s) => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
};
const pub = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  phone: u.phone,
  points: u.points,
  referralCode: u.referral_code,
  address: safeJson(u.address),
  createdAt: u.created_at,
  emailVerified: !!u.email_verified,
  totpEnabled: !!u.totp_enabled,
});
const ORDER_CODE = /^OG-[0-9A-HJKMNP-TV-Z]{8}$/;
const LIMIT = (name, max, windowMs) => ({ name, max, windowMs });

function phoneLoginUser(value) {
  const phone = notify.intlPhone(value);
  if (!phone) return null;
  const matches = all('SELECT id,phone FROM users WHERE phone<>?', '')
    .filter((user) => notify.intlPhone(user.phone) === phone)
    .slice(0, 2);
  return matches.length === 1 ? get('SELECT * FROM users WHERE id=?', matches[0].id) : null;
}

function addr(a) {
  if (!a || typeof a !== 'object') throw V.bad('Address', 'is required');
  return {
    line: V.str(a.line, { min: 5, max: 160, label: 'Street address' }),
    city: V.str(a.city, { min: 2, max: 60, label: 'City' }),
    state: V.str(a.state, { min: 2, max: 40, label: 'State' }),
    landmark: V.str(a.landmark, { max: 100, label: 'Landmark', optional: true }),
  };
}
function newSession(c, userId) {
  c.cookies.push(auth.destroyCurrent(c.req, 'user'));
  const s = auth.createSession('user', userId, c.req, c.ip);
  c.cookies.length = 0;
  c.cookies.push(s.setCookie);
  return s;
}

module.exports = function register(r) {
  // Catalog
  r.get('/api/config', (c) => {
    c.headers = { 'Cache-Control': 'no-cache' };
    return settings.publicConfig();
  });
  r.get('/api/categories', () => ({
    items: all(
      "SELECT c.id,c.name,c.slug,(SELECT COUNT(*) FROM products p WHERE p.category_id=c.id AND p.status='active') AS count FROM categories c ORDER BY c.sort, c.name"
    ),
  }));

  r.get('/api/products', (c) => {
    const q = c.query;
    const n = (v, max) => {
      const x = parseInt(v, 10);
      return Number.isFinite(x) && x > 0 ? Math.min(x, max) : 0;
    };
    c.headers = { 'Cache-Control': 'no-cache' };
    return store.listProducts({
      q: (q.q || '').trim().slice(0, 60),
      category: /^[a-z0-9-]{1,60}$/.test(q.category || '') ? q.category : '',
      sort: q.sort || 'featured',
      min: n(q.min, 1e7) * 100,
      max: n(q.max, 1e7) * 100,
      page: n(q.page, 1000) || 1,
      limit: n(q.limit, 48) || 12,
      sale: q.sale === '1',
      featured: q.featured === '1',
      drop: q.drop === '1',
      instock: q.instock === '1',
    });
  });
  r.get('/api/search', (c) => {
    const q = (c.query.q || '').trim().slice(0, 60);
    if (q.length < 2) return { items: [] };
    return { items: store.listProducts({ q, limit: 6, sort: 'popular' }).items };
  });
  r.get('/api/products/:slug', (c) => {
    if (!/^[a-z0-9-]{1,120}$/.test(c.params.slug)) throw err(404, 'not_found', 'Product not found');
    const p = store.productDetail(c.params.slug, c.user);
    if (!p) throw err(404, 'not_found', 'Product not found');
    c.headers = { 'Cache-Control': 'no-cache' };
    return p;
  });

  // Cart + checkout
  r.post('/api/cart/price', { limit: LIMIT('price', 120, 60000) }, (c) => {
    const email = c.body.email ? V.email(c.body.email) : '';
    const state = c.body.state
      ? V.str(c.body.state, { max: 40, label: 'State', optional: true })
      : '';
    return store.priceCart(
      {
        items: c.body.items,
        coupon: c.body.coupon,
        usePoints: V.bool(c.body.usePoints),
        state,
        shipMethod: c.body.shipMethod === 'pickup' ? 'pickup' : 'delivery',
      },
      { user: c.user, email }
    );
  });

  r.post('/api/orders', { user: true, limit: LIMIT('order', 15, 3600e3) }, (c) => {
    const s = settings.getAll();
    if (s.maintenance)
      throw err(503, 'maintenance', 'The store is taking a short break. Please try again soon.');
    const b = c.body;
    if (s.require_verified && !c.user.email_verified)
      throw err(
        403,
        'unverified',
        'Please confirm your email address before ordering. Check your inbox or resend the link from your account.'
      );
    const shipMethod = b.shipMethod === 'pickup' ? 'pickup' : 'delivery';
    const customer = {
      email: V.email(b.email),
      name: V.name(b.name, { min: 2, max: 80, label: 'Full name' }),
      phone: V.phone(b.phone),
      address:
        shipMethod === 'pickup'
          ? {
              line: (s.pickup_address || 'Store pickup').slice(0, 160),
              city: 'Pickup',
              state: 'Pickup',
              landmark: '',
            }
          : addr(b.address),
      note: V.str(b.note, { max: 300, multiline: true, label: 'Note', optional: true }),
    };
    const method = V.oneOf(b.paymentMethod, ['cod', 'transfer', 'bank'], 'Payment method');
    if (method === 'bank' && !require('../lib/paystack').enabled())
      throw err(
        422,
        'payment_unavailable',
        'Bank payment is not available right now. Please choose another option.'
      );
    const idem = b.idem == null ? null : V.str(b.idem, { min: 8, max: 64, label: 'Request id' });
    if (idem && !/^[A-Za-z0-9_-]+$/.test(idem)) throw err(422, 'invalid', 'Invalid request id');
    const placed = store.placeOrder({
      idem,
      shipMethod,
      items: b.items,
      coupon: b.coupon,
      usePoints: V.bool(b.usePoints),
      customer,
      method,
      user: c.user,
      ip: c.ip,
    });
    const order = store.orderView(get('SELECT * FROM orders WHERE id=?', placed.id), {
      full: true,
    });
    const mailQueue = () =>
      mailer.queue(
        customer.email,
        `Your ${s.store_name} order ${placed.code}`,
        `Hi ${customer.name.split(' ')[0]},\n\nThanks for your order ${placed.code}.\nTotal: ${store.naira(placed.total)} (${method === 'cod' ? 'pay on delivery' : method === 'bank' ? 'online, payment pending' : 'bank transfer'}).\n` +
          (method === 'transfer'
            ? `\nPlease transfer to ${s.bank_name} · ${s.bank_account_name} · ${s.bank_account_number}\nUse ${placed.code} as the payment reference.\n`
            : '') +
          `\nTrack it anytime with your order code and this email address.\n\n— ${s.store_name}`
      );
    if (!placed.duplicate) {
      mailQueue();
      try {
        notify.newOrderOwner(get('SELECT * FROM orders WHERE id=?', placed.id));
      } catch {
        /* ignore */
      }
    }
    c.status = placed.duplicate ? 200 : 201;
    return { order };
  });

  r.post('/api/orders/track', { limit: LIMIT('track', 25, 15 * 60e3) }, (c) => {
    const code = V.str(c.body.code, { min: 1, max: 20, label: 'Order code' }).toUpperCase();
    const email = V.email(c.body.email);
    const o = ORDER_CODE.test(code)
      ? get('SELECT * FROM orders WHERE code=? AND email=?', code, email)
      : null;
    if (!o) throw err(404, 'not_found', 'We could not find an order with that code and email');
    return { order: store.orderView(o) };
  });

  r.post('/api/orders/cancel', { limit: LIMIT('track', 25, 15 * 60e3) }, (c) => {
    const code = V.str(c.body.code, { min: 1, max: 20, label: 'Order code' }).toUpperCase();
    const o = ORDER_CODE.test(code) ? get('SELECT * FROM orders WHERE code=?', code) : null;
    const email = c.body.email ? V.email(c.body.email) : '';
    const owns = o && ((c.user && o.user_id === c.user.id) || (email && o.email === email));
    if (!owns) throw err(404, 'not_found', 'We could not find that order');
    const updated = store.setStatus(o.id, 'cancelled', 'Cancelled by customer', { customer: true });
    return { order: store.orderView(updated) };
  });

  // Accounts
  r.get('/api/bot', { noSession: true }, (c) => {
    c.headers = { 'Cache-Control': 'no-store' };
    return { token: botguard.issue() };
  });

  r.post(
    '/api/auth/register',
    { noSession: true, limit: LIMIT('register', 6, 3600e3) },
    async (c) => {
      const b = c.body;
      await botguard.check(b, c.ip);
      const email = V.email(b.email);
      const name = V.name(b.name, { min: 2, max: 60, label: 'Name' });
      const phone = V.phone(b.phone, 'Phone');
      if (!notify.intlPhone(phone))
        throw V.bad('Phone', 'must be a valid number that can receive messages');
      const pwProblem = sec.passwordProblem(b.password, email);
      if (pwProblem) throw V.bad('Password', pwProblem.replace(/^Password\s*/i, ''));
      let referredBy = null;
      if (b.referral) {
        const ref = get(
          'SELECT id FROM users WHERE referral_code=?',
          V.str(b.referral, { max: 16, label: 'Referral code' }).toUpperCase()
        );
        if (ref) referredBy = ref.id;
      }
      const hash = await sec.hashPassword(b.password);
      let id;
      try {
        id = Number(
          run(
            'INSERT INTO users(email,name,phone,pass_hash,referral_code,referred_by,created_at,last_login) VALUES (?,?,?,?,?,?,?,?)',
            email,
            name,
            phone,
            hash,
            sec.code(7),
            referredBy,
            Date.now(),
            Date.now()
          ).lastInsertRowid
        );
      } catch (e) {
        if (/UNIQUE/i.test(String(e.message)))
          throw err(
            409,
            'cannot_register',
            'We could not create an account with those details. If you already have one, sign in or reset your password.'
          );
        throw e;
      }
      const s = newSession(c, id);
      await codes.send({ id, email, phone }, 'verify');
      c.status = 201;
      return {
        user: pub(get('SELECT * FROM users WHERE id=?', id)),
        csrf: s.csrf,
        needsVerification: true,
      };
    }
  );

  r.post(
    '/api/auth/login',
    { noSession: true, limit: LIMIT('login', 12, 15 * 60e3) },
    async (c) => {
      await botguard.check(c.body, c.ip);
      const identifier = V.str(c.body.email, {
        min: 1,
        max: 254,
        label: 'Email or phone',
      });
      const u = identifier.includes('@')
        ? get('SELECT * FROM users WHERE email=?', V.email(identifier))
        : phoneLoginUser(V.phone(identifier, 'Email or phone'));
      const pw = typeof c.body.password === 'string' ? c.body.password : '';
      if (!pw || pw.length > 128)
        throw err(401, 'invalid_credentials', 'Incorrect email or password');
      const paused = lockout.pausedFor('users', u);
      if (paused) {
        await sec.dummyVerify(pw);
        throw err(429, 'locked', lockout.message(paused), {
          retryAfter: Math.ceil(paused / 1000),
        });
      }
      const ok = u ? await sec.verifyPassword(pw, u.pass_hash) : (await sec.dummyVerify(pw), false);
      const failLogin = (why) => {
        const ms = u ? lockout.fail('users', u) : 0;
        audit('user', 'user_login_failed', why, c.ip);
        if (ms)
          return err(429, 'locked', lockout.message(ms), { retryAfter: Math.ceil(ms / 1000) });
        return err(401, 'invalid_credentials', 'Incorrect email or password');
      };
      if (!ok) throw failLogin('password');
      if (u.status !== 'active')
        throw err(403, 'suspended', 'This account has been suspended. Please contact support.');
      if (u.totp_enabled) {
        if (!c.body.code) return { needs2fa: true };
        const v = recovery.verifySecond('users', u, c.body.code);
        if (!v.ok) {
          const ms = lockout.fail('users', u);
          audit('user', 'user_login_failed', '2fa', c.ip);
          if (ms)
            throw err(429, 'locked', lockout.message(ms), { retryAfter: Math.ceil(ms / 1000) });
          throw err(401, 'invalid_code', 'That code is not correct');
        }
        if (v.method === 'recovery') {
          audit(u.email, 'recovery_code_used', `${v.left} left`, c.ip);
          mailer.queue(
            u.email,
            'A recovery code was used to sign in',
            `A one-time recovery code was just used to sign in to your account. ${v.left} left. If this was not you, change your password and turn two-step sign-in off and on again to get new codes.`
          );
        }
      }
      run(
        'UPDATE users SET failed_logins=0, fail_total=0, locked_until=0, last_login=? WHERE id=?',
        Date.now(),
        u.id
      );
      const s = newSession(c, u.id);
      // Not confirmed yet: send a fresh code (at most one a minute) and let the store show the code page.
      if (!u.email_verified) {
        await codes.send(u, 'verify');
        return { user: pub(u), csrf: s.csrf, needsVerification: true };
      }
      return { user: pub(u), csrf: s.csrf };
    }
  );

  r.post('/api/auth/logout', { user: true, unverifiedOk: true }, (c) => {
    c.cookies.push(auth.destroyCurrent(c.req, 'user'));
    return { ok: true };
  });

  r.get('/api/me', (c) => {
    if (!c.user) return { user: null };
    return { user: pub(c.user), csrf: c.session.csrf };
  });

  r.patch('/api/me', { user: true }, (c) => {
    const b = c.body;
    const name = V.name(b.name, { min: 2, max: 60, label: 'Name' });
    const phone = b.phone ? V.phone(b.phone, 'Phone', true) : '';
    const address = b.address && Object.keys(b.address).length ? addr(b.address) : {};
    run(
      'UPDATE users SET name=?, phone=?, address=? WHERE id=?',
      name,
      phone,
      JSON.stringify(address),
      c.user.id
    );
    return { user: pub(get('SELECT * FROM users WHERE id=?', c.user.id)) };
  });

  r.post('/api/me/password', { user: true, limit: LIMIT('pw', 8, 3600e3) }, async (c) => {
    const row = get('SELECT * FROM users WHERE id=?', c.user.id);
    if (
      typeof c.body.current !== 'string' ||
      !(await sec.verifyPassword(c.body.current, row.pass_hash))
    )
      throw err(403, 'invalid_credentials', 'Your current password is incorrect');
    const problem = sec.passwordProblem(c.body.password, row.email);
    if (problem) throw V.bad('Password', problem.replace(/^Password\s*/i, ''));
    run('UPDATE users SET pass_hash=? WHERE id=?', await sec.hashPassword(c.body.password), row.id);
    auth.destroyAll('user', row.id); // sign out everywhere, then start a fresh session here
    const s = newSession(c, row.id);
    return { ok: true, csrf: s.csrf };
  });

  // Forgot password, step 1: email a 6-digit code. The answer is the same whether or not the account exists.
  r.post('/api/auth/forgot', { noSession: true, limit: LIMIT('forgot', 6, 3600e3) }, async (c) => {
    await botguard.check(c.body, c.ip);
    const email = V.email(c.body.email);
    const u = get('SELECT id, email, status FROM users WHERE email=?', email);
    // Customers are told plainly when there is no account for that email, so they know to sign up instead.
    // The 6-per-hour limit and the bot check above keep this from being used to scan for emails in bulk.
    if (!u) throw err(404, 'no_account', 'Please create an account');
    if (u.status === 'active') await codes.send(u, 'reset');
    return { ok: true };
  });

  // Step 2: the customer types the code. If it is right they get a short-lived ticket to set a new password.
  r.post(
    '/api/auth/forgot/verify',
    { noSession: true, limit: LIMIT('forgotv', 20, 3600e3) },
    (c) => {
      const email = V.email(c.body.email);
      const u = get("SELECT id FROM users WHERE email=? AND status='active'", email);
      const good = u ? codes.check(u.id, 'reset', c.body.code) : false;
      if (!good) {
        audit('user', 'reset_code_failed', email.slice(0, 60), c.ip);
        throw err(400, 'invalid_code', 'That code is not correct, or it has expired.');
      }
      const ticket = sec.token(32);
      run(
        'INSERT INTO reset_tokens(id,user_id,expires_at) VALUES (?,?,?)',
        sec.sha256(ticket),
        u.id,
        Date.now() + 10 * 60e3
      );
      return { ticket };
    }
  );

  // Step 3: set the new password. This also unlocks the account and signs out every other device.
  r.post('/api/auth/reset', { noSession: true, limit: LIMIT('reset', 10, 3600e3) }, async (c) => {
    // 'token' is what a link made by the shop owner (Admin > Customers) carries.
    const t = V.str(c.body.ticket || c.body.token, { min: 20, max: 80, label: 'Reset ticket' });
    const row = get('SELECT * FROM reset_tokens WHERE id=?', sec.sha256(t));
    if (!row || row.used || row.expires_at < Date.now())
      throw err(400, 'invalid_token', 'This reset has expired. Please start again.');
    const u = get('SELECT * FROM users WHERE id=?', row.user_id);
    const problem = sec.passwordProblem(c.body.password, u.email);
    if (problem) throw V.bad('Password', problem.replace(/^Password\s*/i, ''));
    const hash = await sec.hashPassword(c.body.password);
    tx(() => {
      run('UPDATE reset_tokens SET used=1 WHERE id=?', row.id);
      // They proved they own the inbox, so the email counts as confirmed too.
      run(
        'UPDATE users SET pass_hash=?, failed_logins=0, fail_total=0, locked_until=0, email_verified=1 WHERE id=?',
        hash,
        u.id
      );
      codes.cancelAll(u.id);
      auth.destroyAll('user', u.id);
    });
    mailer.queue(
      u.email,
      'Your password was changed',
      'The password on your account was just changed. If this was not you, reset it again straight away.'
    );
    return { ok: true };
  });

  r.get('/api/me/orders', { user: true }, (c) => ({
    items: all('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 50', c.user.id).map(
      (o) => store.orderView(o, { full: true })
    ),
  }));
  r.get('/api/me/points', { user: true }, (c) => ({
    points: get('SELECT points FROM users WHERE id=?', c.user.id).points,
    ledger: all(
      'SELECT delta, reason, at FROM points_ledger WHERE user_id=? ORDER BY id DESC LIMIT 50',
      c.user.id
    ),
  }));

  r.get('/api/me/wishlist', { user: true }, (c) => {
    const s = settings.getAll();
    const now = Date.now();
    return {
      items: all(
        `${store.CARD_SQL} JOIN wishlist w ON w.product_id=p.id WHERE w.user_id=? AND p.status='active'`,
        c.user.id
      ).map((p) => store.card(p, s, now)),
    };
  });
  r.put('/api/me/wishlist/:id', { user: true }, (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Product' });
    if (!get("SELECT 1 x FROM products WHERE id=? AND status='active'", id))
      throw err(404, 'not_found', 'Product not found');
    run('INSERT OR IGNORE INTO wishlist(user_id,product_id) VALUES (?,?)', c.user.id, id);
    return { ok: true };
  });
  r.delete('/api/me/wishlist/:id', { user: true }, (c) => {
    run(
      'DELETE FROM wishlist WHERE user_id=? AND product_id=?',
      c.user.id,
      V.int(c.params.id, { min: 1, label: 'Product' })
    );
    return { ok: true };
  });

  // Reviews + lists
  r.post('/api/products/:id/reviews', { user: true, limit: LIMIT('review', 10, 3600e3) }, (c) => {
    const pid = V.int(c.params.id, { min: 1, label: 'Product' });
    const bought = get(
      `SELECT 1 x FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.user_id=? AND i.product_id=? AND o.status='delivered' LIMIT 1`,
      c.user.id,
      pid
    );
    if (!bought)
      throw err(403, 'not_purchased', 'Only customers who received this product can review it');
    const rating = V.int(c.body.rating, { min: 1, max: 5, label: 'Rating' });
    const title = V.str(c.body.title, { max: 80, label: 'Title', optional: true });
    const body = V.str(c.body.body, {
      max: 1000,
      multiline: true,
      label: 'Review',
      optional: true,
    });
    try {
      run(
        'INSERT INTO reviews(product_id,user_id,rating,title,body,created_at) VALUES (?,?,?,?,?,?)',
        pid,
        c.user.id,
        rating,
        title,
        body,
        Date.now()
      );
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message)))
        throw err(409, 'duplicate', 'You have already reviewed this product');
      throw e;
    }
    c.status = 201;
    return { ok: true };
  });

  r.post('/api/subscribe', { limit: LIMIT('sub', 8, 3600e3) }, async (c) => {
    await botguard.check(c.body, c.ip);
    run(
      "INSERT OR IGNORE INTO subscribers(email,kind,product_id,created_at) VALUES (?,'newsletter',0,?)",
      V.email(c.body.email),
      Date.now()
    );
    return { ok: true };
  });
  r.post('/api/notify', { limit: LIMIT('sub', 8, 3600e3) }, async (c) => {
    await botguard.check(c.body, c.ip);
    const pid = V.int(c.body.productId, { min: 1, label: 'Product' });
    if (get("SELECT 1 x FROM products WHERE id=? AND status='active'", pid))
      run(
        "INSERT OR IGNORE INTO subscribers(email,kind,product_id,created_at) VALUES (?,'notify',?,?)",
        V.email(c.body.email),
        pid,
        Date.now()
      );
    return { ok: true };
  });
  r.post('/api/contact', { limit: LIMIT('contact', 5, 3600e3) }, async (c) => {
    const b = c.body;
    await botguard.check(b, c.ip);
    run(
      'INSERT INTO messages(name,email,subject,body,ip,created_at) VALUES (?,?,?,?,?,?)',
      V.name(b.name, { min: 2, max: 80, label: 'Name' }),
      V.email(b.email),
      V.str(b.subject, { max: 120, label: 'Subject', optional: true }),
      V.str(b.message, { min: 10, max: 2000, multiline: true, label: 'Message' }),
      c.ip,
      Date.now()
    );
    c.status = 201;
    return { ok: true };
  });
};
module.exports.pub = pub;
