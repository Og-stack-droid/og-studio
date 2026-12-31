'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const lockout = require('../lib/lockout');
const cfg = require('../lib/config');
const { get, all, run, tx, like, audit } = require('../lib/db');
const sec = require('../lib/security');
const auth = require('../lib/auth');
const V = require('../lib/validate');
const { err } = require('../lib/http');
const settings = require('../lib/settings');
const store = require('../lib/store');
const mailer = require('../lib/mailer');
const recovery = require('../lib/recovery');

const LIMIT = (name, max, windowMs) => ({ name, max, windowMs });
const A = (c) => ({ admin: true, ...c });
const log = (c, action, detail) => audit(c.admin.username, action, detail, c.ip);

function paging(c, def = 25) {
  const page = Math.max(1, parseInt(c.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(c.query.limit, 10) || def));
  return { page, limit, offset: (page - 1) * limit };
}
const pick = (m, k, d) => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : d);
const dir = (c) => (c.query.dir === 'asc' ? 'ASC' : 'DESC');
const q = (c) =>
  String(c.query.q || '')
    .trim()
    .slice(0, 80);
const page = (rows, total, p) => ({
  items: rows,
  total,
  page: p.page,
  pages: Math.max(1, Math.ceil(total / p.limit)),
});

// Product input
function parseProduct(b) {
  const price = V.int(b.price, { min: 100, max: 1e10, label: 'Price' });
  const compare = V.int(b.compare_at, {
    min: 0,
    max: 1e10,
    label: 'Compare-at price',
    optional: true,
  });
  if (compare && compare <= price) throw V.bad('Compare-at price', 'must be higher than the price');
  const starts = V.ts(b.sale_starts, 'Sale start');
  const ends = V.ts(b.sale_ends, 'Sale end');
  if (starts && ends && ends <= starts) throw V.bad('Sale end', 'must be after the sale start');
  const pct = V.int(b.discount_pct, { min: 0, max: 90, label: 'Discount %', optional: true });
  const catId =
    b.category_id === null || b.category_id === '' || b.category_id === undefined
      ? null
      : V.int(b.category_id, { min: 1, label: 'Category' });
  if (catId && !get('SELECT 1 x FROM categories WHERE id=?', catId))
    throw V.bad('Category', 'does not exist');
  const images = [
    ...new Set(V.arr(b.images, { max: 8, label: 'Images' }).map((i) => V.imgPath(i))),
  ];
  const tags = [
    ...new Set(
      V.arr(b.tags, { max: 10, label: 'Tags' })
        .map((t) => V.str(t, { max: 24, label: 'Tag' }).toLowerCase())
        .filter(Boolean)
    ),
  ];
  const seen = new Set();
  const variants = V.arr(b.variants, { max: 60, label: 'Variants' }).map((v) => {
    if (!v || typeof v !== 'object') throw V.bad('Variant', 'is invalid');
    const o = {
      id: v.id ? V.int(v.id, { min: 1, label: 'Variant id' }) : 0,
      size: V.str(v.size, { max: 20, label: 'Size', optional: true }),
      color: V.str(v.color, { max: 24, label: 'Colour', optional: true }),
      sku: V.str(v.sku, { max: 40, label: 'SKU', optional: true }),
      stock: V.int(v.stock, { min: 0, max: 100000, label: 'Stock' }),
    };
    const key = o.size.toLowerCase() + '|' + o.color.toLowerCase();
    if (seen.has(key)) throw V.bad('Variants', 'must have unique size/colour combinations');
    seen.add(key);
    return o;
  });
  if (!variants.length)
    throw V.bad(
      'Variants',
      'need at least one entry (use size "One size" if the product has none)'
    );
  return {
    name: V.str(b.name, { min: 2, max: 120, label: 'Name' }),
    description: V.str(b.description, {
      max: 4000,
      multiline: true,
      label: 'Description',
      optional: true,
    }),
    category_id: catId,
    price,
    compare_at: compare,
    discount_pct: pct,
    sale_starts: starts,
    sale_ends: ends,
    exclude_global: V.bool(b.exclude_global) ? 1 : 0,
    status: V.oneOf(b.status, ['draft', 'active', 'archived'], 'Status', 'draft'),
    featured: V.bool(b.featured) ? 1 : 0,
    drop_at: V.ts(b.drop_at, 'Drop date'),
    images,
    tags,
    variants,
  };
}
function uniqueSlug(name, exceptId = 0) {
  const base = V.slugify(name);
  let slug = base;
  let i = 2;
  while (get('SELECT 1 x FROM products WHERE slug=? AND id!=?', slug, exceptId))
    slug = `${base}-${i++}`;
  return slug;
}
function notifyBackInStock(pid) {
  const p = get('SELECT name, slug FROM products WHERE id=?', pid);
  if (!p) return;
  const subs = all("SELECT id, email FROM subscribers WHERE kind='notify' AND product_id=?", pid);
  for (const s of subs) {
    mailer.queue(
      s.email,
      `${p.name} is back in stock`,
      `Good news — ${p.name} is available again.\n${cfg.SITE_URL ? cfg.SITE_URL.replace(/\/$/, '') : ''}/shop/product/${p.slug}\n\nMove fast, it may sell out again.`
    );
    run('DELETE FROM subscribers WHERE id=?', s.id);
  }
}
const totalStock = (pid) =>
  get('SELECT COALESCE(SUM(stock),0) n FROM variants WHERE product_id=?', pid).n;

function productFull(id) {
  const p = get('SELECT * FROM products WHERE id=?', id);
  if (!p) return null;
  return {
    ...p,
    images: store.jarr(p.images),
    tags: store.jarr(p.tags),
    variants: all(
      'SELECT id,size,color,sku,stock FROM variants WHERE product_id=? ORDER BY id',
      id
    ),
  };
}

// Image upload (magic-byte verified)
function sniff(buf) {
  if (
    buf.length > 12 &&
    buf[0] === 0x89 &&
    buf.toString('latin1', 1, 4) === 'PNG' &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  )
    return { type: 'image/png', ext: 'png' };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
    return { type: 'image/jpeg', ext: 'jpg' };
  if (buf.length > 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6)))
    return { type: 'image/gif', ext: 'gif' };
  if (
    buf.length > 12 &&
    buf.toString('latin1', 0, 4) === 'RIFF' &&
    buf.toString('latin1', 8, 12) === 'WEBP'
  )
    return { type: 'image/webp', ext: 'webp' };
  return null;
}

module.exports = function register(r) {
  // Session
  r.post(
    '/api/admin/login',
    { adminLogin: true, noSession: true, limit: LIMIT('alogin', 10, 15 * 60e3) },
    async (c) => {
      const username = V.str(c.body.username, { min: 1, max: 40, label: 'Username' });
      const pw = typeof c.body.password === 'string' ? c.body.password : '';
      const bad = () => err(401, 'invalid_credentials', 'Incorrect username or password');
      if (!pw || pw.length > 128) throw bad();
      const a = get('SELECT * FROM admins WHERE username=?', username);
      const paused = lockout.pausedFor('admins', a);
      if (paused) {
        await sec.dummyVerify(pw);
        throw err(429, 'locked', lockout.message(paused), {
          retryAfter: Math.ceil(paused / 1000),
        });
      }
      const ok = a ? await sec.verifyPassword(pw, a.pass_hash) : (await sec.dummyVerify(pw), false);
      const fail = (why) => {
        const ms = a ? lockout.fail('admins', a) : 0;
        audit(username.slice(0, 40), 'admin_login_failed', why, c.ip);
        if (ms)
          return err(429, 'locked', lockout.message(ms), { retryAfter: Math.ceil(ms / 1000) });
        return bad();
      };
      if (!ok) throw fail('password');
      if (a.totp_enabled) {
        if (!c.body.code) return { needs2fa: true };
        const v = recovery.verifySecond('admins', a, c.body.code);
        if (!v.ok) throw fail('2fa');
        if (v.method === 'recovery')
          log({ admin: a, ip: c.ip }, 'admin_recovery_code_used', `${v.left} left`);
      }
      run(
        'UPDATE admins SET failed_logins=0, locked_until=0, last_login=? WHERE id=?',
        Date.now(),
        a.id
      );
      c.cookies.push(auth.destroyCurrent(c.req, 'admin'));
      const s = auth.createSession('admin', a.id, c.req, c.ip);
      c.cookies.length = 0;
      c.cookies.push(s.setCookie);
      audit(a.username, 'admin_login', '', c.ip);
      return {
        admin: { username: a.username, role: a.role, totpEnabled: !!a.totp_enabled },
        csrf: s.csrf,
      };
    }
  );
  r.post('/api/admin/logout', A({}), (c) => {
    log(c, 'admin_logout');
    c.cookies.push(auth.destroyCurrent(c.req, 'admin'));
    return { ok: true };
  });
  r.get('/api/admin/me', A({}), (c) => ({
    admin: { username: c.admin.username, role: c.admin.role, totpEnabled: !!c.admin.totp_enabled },
    csrf: c.session.csrf,
  }));

  r.post('/api/admin/password', A({ limit: LIMIT('apw', 6, 3600e3) }), async (c) => {
    const row = get('SELECT * FROM admins WHERE id=?', c.admin.id);
    if (
      typeof c.body.current !== 'string' ||
      !(await sec.verifyPassword(c.body.current, row.pass_hash))
    )
      throw err(403, 'invalid_credentials', 'Your current password is incorrect');
    const pw = c.body.password;
    const problem = sec.passwordProblem(pw, row.username);
    if (problem) throw V.bad('Password', problem.replace(/^Password\s*/i, ''));
    if (pw.length < 10)
      throw V.bad('Password', 'must be at least 10 characters for the admin account');
    run('UPDATE admins SET pass_hash=? WHERE id=?', await sec.hashPassword(pw), row.id);
    auth.destroyAll('admin', row.id);
    const s = auth.createSession('admin', row.id, c.req, c.ip);
    c.cookies.push(s.setCookie);
    log(c, 'admin_password_changed');
    return { ok: true, csrf: s.csrf };
  });
  r.post('/api/admin/2fa/setup', A({}), (c) => {
    if (c.admin.totp_enabled) throw err(409, 'already', 'Two-factor authentication is already on');
    const secret = sec.newTotpSecret();
    run('UPDATE admins SET totp_secret=? WHERE id=?', sec.seal(secret), c.admin.id);
    return { secret, uri: sec.totpUri(secret, c.admin.username) };
  });
  r.post('/api/admin/2fa/enable', A({ limit: LIMIT('a2fa', 10, 900e3) }), (c) => {
    const a = get('SELECT * FROM admins WHERE id=?', c.admin.id);
    if (!a.totp_secret) throw err(409, 'no_setup', 'Start setup first');
    const counter = sec.totpVerify(
      sec.unseal(a.totp_secret),
      String(c.body.code || '').replace(/\s/g, ''),
      0
    );
    if (!counter) throw err(422, 'invalid_code', 'That code is not correct');
    run('UPDATE admins SET totp_enabled=1, totp_last=? WHERE id=?', counter, a.id);
    log(c, '2fa_enabled');
    return { ok: true, recoveryCodes: recovery.generate('admins', a.id) };
  });
  r.post('/api/admin/2fa/disable', A({ limit: LIMIT('a2fa', 10, 900e3) }), async (c) => {
    const a = get('SELECT * FROM admins WHERE id=?', c.admin.id);
    if (
      typeof c.body.password !== 'string' ||
      !(await sec.verifyPassword(c.body.password, a.pass_hash))
    )
      throw err(403, 'invalid_credentials', 'Incorrect password');
    if (a.totp_enabled && !recovery.verifySecond('admins', a, c.body.code).ok)
      throw err(422, 'invalid_code', 'That code is not correct');
    run("UPDATE admins SET totp_enabled=0, totp_secret=NULL, recovery_codes='[]' WHERE id=?", a.id);
    log(c, '2fa_disabled');
    return { ok: true };
  });

  r.post('/api/admin/2fa/recovery', A({ limit: LIMIT('a2fa', 10, 900e3) }), async (c) => {
    const a = get('SELECT * FROM admins WHERE id=?', c.admin.id);
    if (!a.totp_enabled) throw err(409, 'no_2fa', 'Turn on two-factor authentication first');
    if (
      typeof c.body.password !== 'string' ||
      !(await sec.verifyPassword(c.body.password, a.pass_hash))
    )
      throw err(403, 'invalid_credentials', 'Incorrect password');
    log(c, 'recovery_codes_regenerated');
    return { recoveryCodes: recovery.generate('admins', a.id) };
  });

  // Dashboard
  r.get('/api/admin/stats', A({}), () => {
    const now = Date.now();
    const day = 864e5;
    const off = 3600e3; // Africa/Lagos = UTC+1
    const todayStart = Math.floor((now + off) / day) * day - off;
    const sumSince = (t, u = Infinity) =>
      get(
        "SELECT COALESCE(SUM(total),0) revenue, COUNT(*) orders FROM orders WHERE status NOT IN ('cancelled','returned') AND created_at>=? AND created_at<?",
        t,
        u === Infinity ? 9e15 : u
      );
    const series = [];
    for (let i = 13; i >= 0; i--) {
      const s = todayStart - i * day;
      series.push({ day: s, ...sumSince(s, s + day) });
    }
    return {
      today: sumSince(todayStart),
      week: sumSince(todayStart - 6 * day),
      month: sumSince(todayStart - 29 * day),
      all: sumSince(0),
      series,
      counts: {
        pending: get("SELECT COUNT(*) n FROM orders WHERE status='pending'").n,
        customers: get('SELECT COUNT(*) n FROM users').n,
        products: get("SELECT COUNT(*) n FROM products WHERE status='active'").n,
        subscribers: get("SELECT COUNT(*) n FROM subscribers WHERE kind='newsletter'").n,
        messages: get('SELECT COUNT(*) n FROM messages WHERE handled=0').n,
        lowStock: get(
          "SELECT COUNT(*) n FROM variants v JOIN products p ON p.id=v.product_id WHERE v.stock<=5 AND p.status='active'"
        ).n,
      },
      lowStock: all(
        "SELECT p.id pid, p.name, v.size, v.color, v.stock FROM variants v JOIN products p ON p.id=v.product_id WHERE v.stock<=5 AND p.status='active' ORDER BY v.stock, p.name LIMIT 8"
      ),
      top: all(
        "SELECT i.name, SUM(i.qty) qty, SUM(i.qty*i.unit_price) revenue FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status NOT IN ('cancelled','returned') GROUP BY i.name ORDER BY qty DESC LIMIT 5"
      ),
      recent: all(
        'SELECT id, code, name, total, status, created_at FROM orders ORDER BY id DESC LIMIT 6'
      ),
    };
  });
  r.get('/api/admin/overview', A({}), () => {
    const n = (t, w = '') => get(`SELECT COUNT(*) n FROM ${t} ${w}`).n;
    return {
      products: n('products'),
      activeProducts: n('products', "WHERE status='active'"),
      draftProducts: n('products', "WHERE status='draft'"),
      archived: n('products', "WHERE status='archived'"),
      variants: n('variants'),
      units: get('SELECT COALESCE(SUM(stock),0) n FROM variants').n,
      stockValue: get(
        'SELECT COALESCE(SUM(v.stock*p.price),0) n FROM variants v JOIN products p ON p.id=v.product_id'
      ).n,
      categories: n('categories'),
      coupons: n('coupons'),
      orders: n('orders'),
      customers: n('users'),
      banned: n('users', "WHERE status='banned'"),
      reviews: n('reviews'),
      subscribers: n('subscribers'),
      messages: n('messages'),
      emails: n('outbox'),
    };
  });

  // Products
  r.get('/api/admin/products', A({}), (c) => {
    const p = paging(c, 25);
    const s = q(c);
    const where = ['1=1'];
    const params = [];
    if (s) {
      where.push(
        "(p.name LIKE ? ESCAPE '\\' OR p.slug LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM variants v WHERE v.product_id=p.id AND v.sku LIKE ? ESCAPE '\\'))"
      );
      const l = like(s);
      params.push(l, l, l);
    }
    if (['draft', 'active', 'archived'].includes(c.query.status)) {
      where.push('p.status=?');
      params.push(c.query.status);
    }
    if (c.query.category) {
      where.push('p.category_id=?');
      params.push(parseInt(c.query.category, 10) || 0);
    }
    const sorts = {
      name: 'p.name',
      price: 'p.price',
      stock: 'stock',
      sold: 'p.sold',
      views: 'p.views',
      created: 'p.created_at',
      updated: 'p.updated_at',
      status: 'p.status',
    };
    const order = pick(sorts, c.query.sort, 'p.updated_at');
    const W = where.join(' AND ');
    const total = get(`SELECT COUNT(*) n FROM products p WHERE ${W}`, ...params).n;
    const set = settings.getAll();
    const now = Date.now();
    const rows = all(
      `SELECT p.*, c.name AS category_name, (SELECT COALESCE(SUM(stock),0) FROM variants v WHERE v.product_id=p.id) AS stock,
      (SELECT COUNT(*) FROM variants v WHERE v.product_id=p.id) AS variant_count
      FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE ${W} ORDER BY ${order} ${dir(c)}, p.id DESC LIMIT ? OFFSET ?`,
      ...params,
      p.limit,
      p.offset
    ).map((x) => {
      const pr = store.priceOf(x, set, now);
      return {
        id: x.id,
        slug: x.slug,
        name: x.name,
        image: store.jarr(x.images)[0] || '',
        category: x.category_name || '',
        price: x.price,
        effective: pr.price,
        discount_pct: x.discount_pct,
        status: x.status,
        featured: !!x.featured,
        stock: x.stock,
        variants: x.variant_count,
        sold: x.sold,
        views: x.views,
        drop_at: x.drop_at,
        created_at: x.created_at,
        updated_at: x.updated_at,
      };
    });
    return page(rows, total, p);
  });
  r.get('/api/admin/products/:id', A({}), (c) => {
    const p = productFull(V.int(c.params.id, { min: 1, label: 'Product' }));
    if (!p) throw err(404, 'not_found', 'Product not found');
    return p;
  });
  r.post('/api/admin/products', A({}), (c) => {
    const d = parseProduct(c.body);
    const id = tx(() => {
      const now = Date.now();
      const pid = Number(
        run(
          `INSERT INTO products(slug,name,description,category_id,price,compare_at,discount_pct,sale_starts,sale_ends,exclude_global,status,featured,drop_at,images,tags,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          uniqueSlug(d.name),
          d.name,
          d.description,
          d.category_id,
          d.price,
          d.compare_at,
          d.discount_pct,
          d.sale_starts,
          d.sale_ends,
          d.exclude_global,
          d.status,
          d.featured,
          d.drop_at,
          JSON.stringify(d.images),
          JSON.stringify(d.tags),
          now,
          now
        ).lastInsertRowid
      );
      for (const v of d.variants)
        run(
          'INSERT INTO variants(product_id,size,color,sku,stock) VALUES (?,?,?,?,?)',
          pid,
          v.size,
          v.color,
          v.sku,
          v.stock
        );
      return pid;
    });
    log(c, 'product_created', `#${id} ${d.name}`);
    c.status = 201;
    return productFull(id);
  });
  r.put('/api/admin/products/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Product' });
    if (!get('SELECT 1 x FROM products WHERE id=?', id))
      throw err(404, 'not_found', 'Product not found');
    const d = parseProduct(c.body);
    const before = totalStock(id);
    try {
      tx(() => {
        run(
          `UPDATE products SET slug=?, name=?, description=?, category_id=?, price=?, compare_at=?, discount_pct=?, sale_starts=?, sale_ends=?, exclude_global=?, status=?, featured=?, drop_at=?, images=?, tags=?, updated_at=? WHERE id=?`,
          uniqueSlug(d.name, id),
          d.name,
          d.description,
          d.category_id,
          d.price,
          d.compare_at,
          d.discount_pct,
          d.sale_starts,
          d.sale_ends,
          d.exclude_global,
          d.status,
          d.featured,
          d.drop_at,
          JSON.stringify(d.images),
          JSON.stringify(d.tags),
          Date.now(),
          id
        );
        const keep = new Set(d.variants.filter((v) => v.id).map((v) => v.id));
        const mine = new Set(
          all('SELECT id FROM variants WHERE product_id=?', id).map((v) => v.id)
        );
        for (const vid of keep)
          if (!mine.has(vid))
            throw err(422, 'validation', 'Variant does not belong to this product');
        for (const vid of mine) if (!keep.has(vid)) run('DELETE FROM variants WHERE id=?', vid);
        for (const v of d.variants.filter((x) => x.id))
          run("UPDATE variants SET size='~'||id, color='~tmp' WHERE id=?", v.id);
        for (const v of d.variants.filter((x) => x.id))
          run(
            'UPDATE variants SET size=?, color=?, sku=?, stock=? WHERE id=?',
            v.size,
            v.color,
            v.sku,
            v.stock,
            v.id
          );
        for (const v of d.variants.filter((x) => !x.id))
          run(
            'INSERT INTO variants(product_id,size,color,sku,stock) VALUES (?,?,?,?,?)',
            id,
            v.size,
            v.color,
            v.sku,
            v.stock
          );
      });
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message)))
        throw err(409, 'duplicate', 'Duplicate size/colour combination');
      throw e;
    }
    if (before === 0 && totalStock(id) > 0 && d.status === 'active') notifyBackInStock(id);
    log(c, 'product_updated', `#${id} ${d.name}`);
    return productFull(id);
  });
  r.delete('/api/admin/products/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Product' });
    const p = get('SELECT name FROM products WHERE id=?', id);
    if (!p) throw err(404, 'not_found', 'Product not found');
    run('DELETE FROM products WHERE id=?', id);
    log(c, 'product_deleted', `#${id} ${p.name}`);
    return { ok: true };
  });
  r.patch('/api/admin/variants/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Variant' });
    const v = get(
      'SELECT v.*, p.name FROM variants v JOIN products p ON p.id=v.product_id WHERE v.id=?',
      id
    );
    if (!v) throw err(404, 'not_found', 'Variant not found');
    const stock = V.int(c.body.stock, { min: 0, max: 100000, label: 'Stock' });
    const before = totalStock(v.product_id);
    run('UPDATE variants SET stock=? WHERE id=?', stock, id);
    if (before === 0 && stock > 0) notifyBackInStock(v.product_id);
    log(c, 'stock_updated', `${v.name} ${v.size} ${v.color}: ${v.stock} -> ${stock}`);
    return { ok: true, stock };
  });
  r.post(
    '/api/admin/upload',
    A({ raw: true, maxBytes: cfg.MAX_UPLOAD_BYTES, limit: LIMIT('upload', 80, 3600e3) }),
    (c) => {
      const buf = c.raw;
      if (!buf || buf.length < 64) throw err(422, 'validation', 'The file is empty or too small');
      const kind = sniff(buf);
      if (!kind) throw err(415, 'bad_image', 'Only PNG, JPEG, WebP and GIF images are allowed');
      if (c.contentType !== kind.type)
        throw err(415, 'bad_image', 'File content does not match its declared type');
      if (/<\s*(script|html|svg|\?php)/i.test(buf.toString('latin1')))
        throw err(415, 'bad_image', 'This file contains disallowed content');
      const name = crypto.randomBytes(14).toString('hex') + '.' + kind.ext;
      fs.writeFileSync(path.join(cfg.UPLOAD_DIR, name), buf, { flag: 'wx', mode: 0o640 });
      log(c, 'image_uploaded', name);
      c.status = 201;
      return { path: '/uploads/' + name, size: buf.length };
    }
  );

  // Inventory (every variant in the store) + quick discounts
  r.get('/api/admin/inventory', A({}), (c) => {
    const p = paging(c, 50);
    const s = q(c);
    const l = like(s);
    const where = ['1=1'];
    const params = [];
    if (s) {
      where.push(
        "(pr.name LIKE ? ESCAPE '\\' OR v.sku LIKE ? ESCAPE '\\' OR v.size LIKE ? ESCAPE '\\' OR v.color LIKE ? ESCAPE '\\')"
      );
      params.push(l, l, l, l);
    }
    if (c.query.low === '1') where.push('v.stock<=5');
    if (c.query.out === '1') where.push('v.stock=0');
    const sorts = {
      product: 'pr.name',
      stock: 'v.stock',
      price: 'pr.price',
      sku: 'v.sku',
      status: 'pr.status',
    };
    const W = where.join(' AND ');
    const total = get(
      `SELECT COUNT(*) n FROM variants v JOIN products pr ON pr.id=v.product_id WHERE ${W}`,
      ...params
    ).n;
    const rows = all(
      `SELECT v.id, v.product_id, pr.name, pr.slug, pr.status, pr.price, pr.images, v.size, v.color, v.sku, v.stock
      FROM variants v JOIN products pr ON pr.id=v.product_id WHERE ${W} ORDER BY ${pick(sorts, c.query.sort, 'pr.name')} ${c.query.sort ? dir(c) : 'ASC'}, v.id LIMIT ? OFFSET ?`,
      ...params,
      p.limit,
      p.offset
    ).map((x) => ({ ...x, image: store.jarr(x.images)[0] || '', images: undefined }));
    return page(rows, total, p);
  });
  r.patch('/api/admin/products/:id/discount', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Product' });
    const p = get('SELECT * FROM products WHERE id=?', id);
    if (!p) throw err(404, 'not_found', 'Product not found');
    const b = c.body;
    const pct = V.int(b.discount_pct, { min: 0, max: 90, label: 'Discount %', optional: true });
    const starts = V.ts(b.sale_starts, 'Sale start');
    const ends = V.ts(b.sale_ends, 'Sale end');
    if (starts && ends && ends <= starts) throw V.bad('Sale end', 'must be after the sale start');
    const compare = V.int(b.compare_at, {
      min: 0,
      max: 1e10,
      label: 'Compare-at price',
      optional: true,
    });
    if (compare && compare <= p.price)
      throw V.bad('Compare-at price', 'must be higher than the price');
    run(
      'UPDATE products SET discount_pct=?, sale_starts=?, sale_ends=?, compare_at=?, exclude_global=?, updated_at=? WHERE id=?',
      pct,
      starts,
      ends,
      compare,
      V.bool(b.exclude_global) ? 1 : 0,
      Date.now(),
      id
    );
    log(c, 'product_discount', `#${id} ${p.name}: ${pct}%`);
    return { ok: true };
  });

  // Categories
  r.get('/api/admin/categories', A({}), () => ({
    items: all(
      'SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id=c.id) AS products FROM categories c ORDER BY sort, name'
    ),
  }));
  r.post('/api/admin/categories', A({}), (c) => {
    const name = V.str(c.body.name, { min: 2, max: 40, label: 'Name' });
    try {
      const id = Number(
        run(
          'INSERT INTO categories(name,slug,sort) VALUES (?,?,?)',
          name,
          V.slugify(name),
          V.int(c.body.sort, { min: 0, max: 999, optional: true, label: 'Order' })
        ).lastInsertRowid
      );
      log(c, 'category_created', name);
      c.status = 201;
      return get('SELECT * FROM categories WHERE id=?', id);
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message)))
        throw err(409, 'duplicate', 'That category already exists');
      throw e;
    }
  });
  r.put('/api/admin/categories/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Category' });
    const name = V.str(c.body.name, { min: 2, max: 40, label: 'Name' });
    try {
      run(
        'UPDATE categories SET name=?, slug=?, sort=?, size_guide=? WHERE id=?',
        name,
        V.slugify(name),
        V.int(c.body.sort, { min: 0, max: 999, optional: true, label: 'Order' }),
        c.body.size_guide === undefined
          ? (get('SELECT size_guide g FROM categories WHERE id=?', id) || {}).g || ''
          : V.str(c.body.size_guide, {
              max: 1200,
              multiline: true,
              label: 'Size guide',
              optional: true,
            }),
        id
      );
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message)))
        throw err(409, 'duplicate', 'That category already exists');
      throw e;
    }
    log(c, 'category_updated', name);
    return get('SELECT * FROM categories WHERE id=?', id);
  });
  r.delete('/api/admin/categories/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Category' });
    run('DELETE FROM categories WHERE id=?', id);
    log(c, 'category_deleted', '#' + id);
    return { ok: true };
  });

  // Customers
  r.get('/api/admin/users', A({}), (c) => {
    const p = paging(c, 25);
    const s = q(c);
    const l = like(s);
    const where = s
      ? "(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.phone LIKE ? ESCAPE '\\')"
      : '1=1';
    const params = s ? [l, l, l] : [];
    const st = ['active', 'banned'].includes(c.query.status) ? ' AND u.status=?' : '';
    if (st) params.push(c.query.status);
    const sorts = {
      name: 'u.name',
      email: 'u.email',
      points: 'u.points',
      created: 'u.created_at',
      last_login: 'u.last_login',
      orders: 'orders',
      spent: 'spent',
      status: 'u.status',
    };
    const total = get(`SELECT COUNT(*) n FROM users u WHERE ${where}${st}`, ...params).n;
    const rows = all(
      `SELECT u.id,u.name,u.email,u.phone,u.status,u.points,u.created_at,u.last_login,
      (SELECT COUNT(*) FROM orders o WHERE o.user_id=u.id) AS orders,
      (SELECT COALESCE(SUM(total),0) FROM orders o WHERE o.user_id=u.id AND o.status NOT IN ('cancelled','returned')) AS spent
      FROM users u WHERE ${where}${st} ORDER BY ${pick(sorts, c.query.sort, 'u.created_at')} ${dir(c)}, u.id DESC LIMIT ? OFFSET ?`,
      ...params,
      p.limit,
      p.offset
    );
    return page(rows, total, p);
  });
  r.get('/api/admin/users/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'User' });
    const u = get(
      'SELECT id,name,email,phone,status,points,address,referral_code,referred_by,created_at,last_login,failed_logins,fail_total,locked_until,email_verified,totp_enabled FROM users WHERE id=?',
      id
    );
    if (!u) throw err(404, 'not_found', 'Customer not found');
    let address = {};
    try {
      address = JSON.parse(u.address);
    } catch {
      /* */
    }
    return {
      ...u,
      address,
      orders: all(
        'SELECT id, code, total, status, payment_status, created_at FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 50',
        id
      ),
      ledger: all(
        'SELECT delta, reason, at FROM points_ledger WHERE user_id=? ORDER BY id DESC LIMIT 30',
        id
      ),
      sessions: get("SELECT COUNT(*) n FROM sessions WHERE kind='user' AND subject_id=?", id).n,
      wishlist: get('SELECT COUNT(*) n FROM wishlist WHERE user_id=?', id).n,
      reviews: get('SELECT COUNT(*) n FROM reviews WHERE user_id=?', id).n,
    };
  });
  r.patch('/api/admin/users/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'User' });
    const status = V.oneOf(c.body.status, ['active', 'banned'], 'Status');
    if (!get('SELECT 1 x FROM users WHERE id=?', id))
      throw err(404, 'not_found', 'Customer not found');
    run('UPDATE users SET status=? WHERE id=?', status, id);
    if (status === 'banned') auth.destroyAll('user', id);
    log(c, 'user_' + status, '#' + id);
    return { ok: true };
  });
  r.post('/api/admin/users/:id/points', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'User' });
    const delta = V.int(c.body.delta, { min: -1000000, max: 1000000, label: 'Points' });
    if (!delta) throw V.bad('Points', 'cannot be zero');
    const reason = V.str(c.body.reason, { min: 3, max: 100, label: 'Reason' });
    const u = get('SELECT points FROM users WHERE id=?', id);
    if (!u) throw err(404, 'not_found', 'Customer not found');
    const actual = Math.max(delta, -u.points);
    tx(() => {
      run('UPDATE users SET points=points+? WHERE id=?', actual, id);
      run(
        'INSERT INTO points_ledger(user_id,delta,reason,at) VALUES (?,?,?,?)',
        id,
        actual,
        'Admin: ' + reason,
        Date.now()
      );
    });
    log(c, 'points_adjusted', `#${id} ${actual}`);
    return { points: u.points + actual };
  });
  // Lets a customer back in after a lock (15 minutes or days) without waiting. They still need their password.
  r.post('/api/admin/users/:id/unlock', A({ limit: LIMIT('unlock', 60, 3600e3) }), (c) => {
    const uid = V.int(c.params.id, { min: 1, label: 'User' });
    const u = get('SELECT email FROM users WHERE id=?', uid);
    if (!u) throw err(404, 'not_found', 'Customer not found');
    run('UPDATE users SET failed_logins=0, fail_total=0, locked_until=0 WHERE id=?', uid);
    log(c, 'customer_unlocked', u.email);
    return { ok: true };
  });
  // Lost phone: after you have confirmed the customer's identity, switch off their 2FA so they can sign in and set it up again.
  r.post('/api/admin/users/:id/reset-2fa', A({ limit: LIMIT('reset2fa', 20, 3600e3) }), (c) => {
    const uid = V.int(c.params.id, { min: 1, label: 'User' });
    const u = get('SELECT * FROM users WHERE id=?', uid);
    if (!u) throw err(404, 'not_found', 'Customer not found');
    run("UPDATE users SET totp_enabled=0, totp_secret=NULL, recovery_codes='[]' WHERE id=?", uid);
    auth.destroyAll('user', uid);
    log(c, 'customer_2fa_reset', u.email);
    mailer.queue(
      u.email,
      'Two-step sign-in was turned off on your account',
      `Hi ${String(u.name).split(' ')[0]},\n\nOur team turned off two-step sign-in on your account after you asked for help. Sign in with your password, then set it up again under Account > Security.\n\nIf you did not ask for this, change your password straight away and contact us.`
    );
    return { ok: true };
  });
  r.post('/api/admin/users/:id/reset-link', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'User' });
    if (!get('SELECT 1 x FROM users WHERE id=?', id))
      throw err(404, 'not_found', 'Customer not found');
    const t = sec.token(32);
    run(
      'INSERT INTO reset_tokens(id,user_id,expires_at) VALUES (?,?,?)',
      sec.sha256(t),
      id,
      Date.now() + 3600e3
    );
    log(c, 'reset_link_created', '#' + id);
    return {
      token: t,
      link: cfg.SITE_URL
        ? `${cfg.SITE_URL.replace(/\/$/, '')}/shop/reset?token=${t}`
        : `/shop/reset?token=${t}`,
      expiresIn: 3600,
    };
  });
  r.delete('/api/admin/users/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'User' });
    const u = get('SELECT email FROM users WHERE id=?', id);
    if (!u) throw err(404, 'not_found', 'Customer not found');
    tx(() => {
      auth.destroyAll('user', id);
      run('DELETE FROM users WHERE id=?', id);
    });
    log(c, 'user_deleted', '#' + id);
    return { ok: true };
  });

  // Orders
  r.get('/api/admin/orders', A({}), (c) => {
    const p = paging(c, 25);
    const s = q(c);
    const l = like(s);
    const where = ['1=1'];
    const params = [];
    if (s) {
      where.push(
        "(o.code LIKE ? ESCAPE '\\' OR o.email LIKE ? ESCAPE '\\' OR o.name LIKE ? ESCAPE '\\' OR o.phone LIKE ? ESCAPE '\\')"
      );
      params.push(l, l, l, l);
    }
    if (Object.keys(store.FLOW).includes(c.query.status)) {
      where.push('o.status=?');
      params.push(c.query.status);
    }
    if (['unpaid', 'paid', 'refunded'].includes(c.query.payment)) {
      where.push('o.payment_status=?');
      params.push(c.query.payment);
    }
    const sorts = { created: 'o.created_at', total: 'o.total', status: 'o.status', name: 'o.name' };
    const W = where.join(' AND ');
    const total = get(`SELECT COUNT(*) n FROM orders o WHERE ${W}`, ...params).n;
    const rows = all(
      `SELECT o.id,o.code,o.name,o.email,o.phone,o.total,o.status,o.payment_method,o.payment_status,o.created_at,
      (SELECT COALESCE(SUM(qty),0) FROM order_items i WHERE i.order_id=o.id) AS items FROM orders o WHERE ${W}
      ORDER BY ${pick(sorts, c.query.sort, 'o.created_at')} ${dir(c)}, o.id DESC LIMIT ? OFFSET ?`,
      ...params,
      p.limit,
      p.offset
    );
    return page(rows, total, p);
  });
  r.get('/api/admin/orders/:id', A({}), (c) => {
    const o = get(
      'SELECT * FROM orders WHERE id=?',
      V.int(c.params.id, { min: 1, label: 'Order' })
    );
    if (!o) throw err(404, 'not_found', 'Order not found');
    return {
      ...store.orderView(o, { full: true }),
      id: o.id,
      userId: o.user_id,
      ip: o.ip,
      paymentMethod: o.payment_method,
      allowed: store.FLOW[o.status],
    };
  });
  r.patch('/api/admin/orders/:id/status', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Order' });
    const status = V.oneOf(c.body.status, Object.keys(store.FLOW), 'Status');
    const note = V.str(c.body.note, { max: 200, label: 'Note', optional: true });
    const o = store.setStatus(id, status, note);
    log(c, 'order_status', `${o.code} -> ${status}`);
    return { ...store.orderView(o, { full: true }), id: o.id, allowed: store.FLOW[o.status] };
  });
  r.patch('/api/admin/orders/:id/payment', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Order' });
    const ps = V.oneOf(c.body.payment_status, ['unpaid', 'paid', 'refunded'], 'Payment status');
    const o = get('SELECT * FROM orders WHERE id=?', id);
    if (!o) throw err(404, 'not_found', 'Order not found');
    if (['cancelled', 'returned'].includes(o.status) && ps === 'paid')
      throw err(409, 'bad_transition', 'A cancelled or returned order cannot be marked paid');
    run('UPDATE orders SET payment_status=?, updated_at=? WHERE id=?', ps, Date.now(), id);
    if (ps === 'paid' && o.status === 'pending')
      store.setStatus(id, 'confirmed', 'Payment received');
    log(c, 'order_payment', `${o.code} -> ${ps}`);
    const fresh = get('SELECT * FROM orders WHERE id=?', id);
    return { ...store.orderView(fresh, { full: true }), id, allowed: store.FLOW[fresh.status] };
  });

  // Coupons
  function parseCoupon(b) {
    const type = V.oneOf(b.type, ['percent', 'fixed'], 'Type');
    return {
      code: V.str(b.code, {
        min: 3,
        max: 24,
        label: 'Code',
        pattern: /^[A-Za-z0-9_-]+$/,
        patternMsg: 'may only contain letters, numbers, - and _',
      }).toUpperCase(),
      type,
      value:
        type === 'percent'
          ? V.int(b.value, { min: 1, max: 90, label: 'Percent' })
          : V.int(b.value, { min: 100, max: 1e10, label: 'Amount' }),
      min_spend: V.int(b.min_spend, { min: 0, max: 1e10, optional: true, label: 'Minimum spend' }),
      max_uses: V.int(b.max_uses, { min: 0, max: 1e7, optional: true, label: 'Max uses' }),
      expires_at: V.ts(b.expires_at, 'Expiry'),
      one_per_customer: V.bool(b.one_per_customer, true) ? 1 : 0,
      active: V.bool(b.active, true) ? 1 : 0,
    };
  }
  r.get('/api/admin/coupons', A({}), () => ({
    items: all('SELECT * FROM coupons ORDER BY id DESC'),
  }));
  r.post('/api/admin/coupons', A({}), (c) => {
    const d = parseCoupon(c.body);
    try {
      const id = Number(
        run(
          'INSERT INTO coupons(code,type,value,min_spend,max_uses,expires_at,one_per_customer,active,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          d.code,
          d.type,
          d.value,
          d.min_spend,
          d.max_uses,
          d.expires_at,
          d.one_per_customer,
          d.active,
          Date.now()
        ).lastInsertRowid
      );
      log(c, 'coupon_created', d.code);
      c.status = 201;
      return get('SELECT * FROM coupons WHERE id=?', id);
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message)))
        throw err(409, 'duplicate', 'That code already exists');
      throw e;
    }
  });
  r.put('/api/admin/coupons/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Coupon' });
    const d = parseCoupon(c.body);
    try {
      run(
        'UPDATE coupons SET code=?,type=?,value=?,min_spend=?,max_uses=?,expires_at=?,one_per_customer=?,active=? WHERE id=?',
        d.code,
        d.type,
        d.value,
        d.min_spend,
        d.max_uses,
        d.expires_at,
        d.one_per_customer,
        d.active,
        id
      );
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message)))
        throw err(409, 'duplicate', 'That code already exists');
      throw e;
    }
    log(c, 'coupon_updated', d.code);
    return get('SELECT * FROM coupons WHERE id=?', id);
  });
  r.delete('/api/admin/coupons/:id', A({}), (c) => {
    const id = V.int(c.params.id, { min: 1, label: 'Coupon' });
    run('DELETE FROM coupons WHERE id=?', id);
    log(c, 'coupon_deleted', '#' + id);
    return { ok: true };
  });

  // Settings
  r.get('/api/admin/settings', A({}), () => ({ settings: settings.getAll() }));
  r.put('/api/admin/settings', A({}), (c) => {
    const changed = [];
    for (const [k, def] of Object.entries(settings.DEFS)) {
      if (!(k in c.body)) continue;
      const v = c.body[k];
      let val;
      if (def.t === 's') val = V.str(v, { max: def.max, label: k, optional: true });
      else if (def.t === 'b') val = V.bool(v) ? 1 : 0;
      else val = V.int(v, { min: def.min, max: def.max, label: k });
      settings.set(k, val);
      changed.push(k);
    }
    log(c, 'settings_updated', changed.join(','));
    return { settings: settings.getAll() };
  });

  // Inbox, subscribers, reviews, logs
  r.get('/api/admin/messages', A({}), (c) => {
    const p = paging(c, 25);
    const total = get('SELECT COUNT(*) n FROM messages').n;
    return page(
      all(
        'SELECT id,name,email,subject,body,handled,created_at FROM messages ORDER BY handled, id DESC LIMIT ? OFFSET ?',
        p.limit,
        p.offset
      ),
      total,
      p
    );
  });
  r.patch('/api/admin/messages/:id', A({}), (c) => {
    run(
      'UPDATE messages SET handled=? WHERE id=?',
      V.bool(c.body.handled) ? 1 : 0,
      V.int(c.params.id, { min: 1, label: 'Message' })
    );
    return { ok: true };
  });
  r.delete('/api/admin/messages/:id', A({}), (c) => {
    run('DELETE FROM messages WHERE id=?', V.int(c.params.id, { min: 1, label: 'Message' }));
    return { ok: true };
  });
  r.get('/api/admin/subscribers', A({}), (c) => {
    const p = paging(c, 50);
    const total = get('SELECT COUNT(*) n FROM subscribers').n;
    return page(
      all(
        'SELECT s.id,s.email,s.kind,s.created_at,p.name AS product FROM subscribers s LEFT JOIN products p ON p.id=s.product_id ORDER BY s.id DESC LIMIT ? OFFSET ?',
        p.limit,
        p.offset
      ),
      total,
      p
    );
  });
  r.delete('/api/admin/subscribers/:id', A({}), (c) => {
    run('DELETE FROM subscribers WHERE id=?', V.int(c.params.id, { min: 1, label: 'Subscriber' }));
    return { ok: true };
  });
  r.get('/api/admin/reviews', A({}), (c) => {
    const p = paging(c, 25);
    const total = get('SELECT COUNT(*) n FROM reviews').n;
    return page(
      all(
        'SELECT r.id,r.rating,r.title,r.body,r.status,r.created_at,p.name AS product,u.name AS author FROM reviews r JOIN products p ON p.id=r.product_id JOIN users u ON u.id=r.user_id ORDER BY r.id DESC LIMIT ? OFFSET ?',
        p.limit,
        p.offset
      ),
      total,
      p
    );
  });
  r.patch('/api/admin/reviews/:id', A({}), (c) => {
    run(
      'UPDATE reviews SET status=? WHERE id=?',
      V.oneOf(c.body.status, ['approved', 'hidden'], 'Status'),
      V.int(c.params.id, { min: 1, label: 'Review' })
    );
    return { ok: true };
  });
  r.delete('/api/admin/reviews/:id', A({}), (c) => {
    run('DELETE FROM reviews WHERE id=?', V.int(c.params.id, { min: 1, label: 'Review' }));
    return { ok: true };
  });
  r.get('/api/admin/audit', A({}), (c) => {
    const p = paging(c, 50);
    const total = get('SELECT COUNT(*) n FROM audit_log').n;
    return page(
      all(
        'SELECT id,at,actor,action,detail,ip FROM audit_log ORDER BY id DESC LIMIT ? OFFSET ?',
        p.limit,
        p.offset
      ),
      total,
      p
    );
  });
  r.get('/api/admin/outbox', A({}), (c) => {
    const p = paging(c, 25);
    const total = get('SELECT COUNT(*) n FROM outbox').n;
    return page(
      all(
        'SELECT id,at,to_addr,subject,sent,error FROM outbox ORDER BY id DESC LIMIT ? OFFSET ?',
        p.limit,
        p.offset
      ),
      total,
      p
    );
  });

  // CSV exports (formula-injection safe)
  r.get('/api/admin/export/:kind', A({ limit: LIMIT('export', 30, 3600e3) }), (c) => {
    const kind = c.params.kind;
    const sets = {
      products: [
        'SELECT p.id,p.name,p.slug,c.name AS category,p.price/100.0 AS price,p.discount_pct,p.status,p.sold,p.views,(SELECT COALESCE(SUM(stock),0) FROM variants v WHERE v.product_id=p.id) AS stock FROM products p LEFT JOIN categories c ON c.id=p.category_id',
        [
          'id',
          'name',
          'slug',
          'category',
          'price',
          'discount_pct',
          'status',
          'sold',
          'views',
          'stock',
        ],
      ],
      users: [
        "SELECT id,name,email,phone,status,points,datetime(created_at/1000,'unixepoch') AS joined FROM users",
        ['id', 'name', 'email', 'phone', 'status', 'points', 'joined'],
      ],
      orders: [
        "SELECT code,name,email,phone,total/100.0 AS total,status,payment_method,payment_status,datetime(created_at/1000,'unixepoch') AS created FROM orders",
        [
          'code',
          'name',
          'email',
          'phone',
          'total',
          'status',
          'payment_method',
          'payment_status',
          'created',
        ],
      ],
      subscribers: [
        "SELECT email,kind,datetime(created_at/1000,'unixepoch') AS joined FROM subscribers",
        ['email', 'kind', 'joined'],
      ],
    };
    if (!Object.prototype.hasOwnProperty.call(sets, kind))
      throw err(404, 'not_found', 'Unknown export');
    const [sql, cols] = sets[kind];
    log(c, 'export', kind);
    return {
      __raw: true,
      type: 'text/csv; charset=utf-8',
      filename: `og-${kind}-${new Date().toISOString().slice(0, 10)}.csv`,
      body: '\ufeff' + sec.toCsv(all(sql + ' ORDER BY 1'), cols),
    };
  });
};
