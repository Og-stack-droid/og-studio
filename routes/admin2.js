'use strict';
// Admin pages for staff roles, shipping zones, returns, abandoned carts, the journal, gift codes and alerts.
const { get, all, run, tx, like, audit } = require('../lib/db');
const sec = require('../lib/security');
const auth = require('../lib/auth');
const V = require('../lib/validate');
const { err } = require('../lib/http');
const store = require('../lib/store');
const mailer = require('../lib/mailer');
const shipping = require('../lib/shipping');
const roles = require('../lib/roles');
const recovery = require('../lib/recovery');
const jobs = require('../lib/jobs');
const cfg = require('../lib/config');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const A = (c) => ({ admin: true, ...c });
const log = (c, action, detail) => audit(c.admin.username, action, detail, c.ip);
const paging = (c, def = 25) => {
  const page = Math.max(1, parseInt(c.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(c.query.limit, 10) || def));
  return { page, limit, offset: (page - 1) * limit };
};
const wrap = (rows, total, p) => ({
  items: rows,
  total,
  page: p.page,
  pages: Math.max(1, Math.ceil(total / p.limit)),
});
const id = (c, label) => V.int(c.params.id, { min: 1, label });

// One-time download links for a backup file: the password is checked first, the link works once, for two minutes,
// and only for the admin who asked.
const downloads = new Map();
function snapshotGz() {
  const dest = path.join(os.tmpdir(), 'og-dl-' + crypto.randomBytes(6).toString('hex') + '.db');
  try {
    require('../lib/db').db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    return zlib.gzipSync(fs.readFileSync(dest));
  } finally {
    fs.rmSync(dest, { force: true });
  }
}

module.exports = function register(r) {
  // Backups (owner only, enforced in lib/roles)
  r.get('/api/admin/backups', A({}), () => {
    const dir = path.join(cfg.ROOT, 'backups');
    const files = fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((f) => jobs.SNAP.test(f))
          .sort()
          .reverse()
          .slice(0, 30)
          .map((f) => {
            const st = fs.statSync(path.join(dir, f));
            return { name: f, size: st.size, at: Math.round(st.mtimeMs) };
          })
      : [];
    return { files, keep: cfg.BACKUP_KEEP, copy: jobs.copyStatus() };
  });
  r.post(
    '/api/admin/backups/run',
    A({ limit: { name: 'bkrun', max: 12, windowMs: 3600e3 } }),
    (c) => {
      const file = jobs.backup({ fresh: true });
      const copy = jobs.copyOut();
      log(c, 'backup_run', file ? path.basename(file) : 'already exists');
      return { ok: true, file: file ? path.basename(file) : null, copy };
    }
  );
  r.post(
    '/api/admin/backups/download',
    A({ limit: { name: 'bkdl', max: 6, windowMs: 3600e3 } }),
    async (c) => {
      const a = get('SELECT * FROM admins WHERE id=?', c.admin.id);
      if (
        typeof c.body.password !== 'string' ||
        !(await sec.verifyPassword(c.body.password, a.pass_hash))
      )
        throw err(403, 'invalid_credentials', 'Incorrect password');
      if (a.totp_enabled && !recovery.verifySecond('admins', a, c.body.code).ok)
        throw err(422, 'invalid_code', 'That two-step code is not correct');
      const body = snapshotGz();
      const token = crypto.randomBytes(24).toString('hex');
      downloads.set(token, { adminId: a.id, body, until: Date.now() + 120e3 });
      setTimeout(() => downloads.delete(token), 125e3).unref();
      log(c, 'backup_download', Math.round(body.length / 1024) + ' KB');
      return { ok: true, token };
    }
  );
  r.get(
    '/api/admin/backups/file',
    A({ limit: { name: 'bkfile', max: 12, windowMs: 3600e3 } }),
    (c) => {
      const t = typeof c.query.t === 'string' ? c.query.t : '';
      const d = downloads.get(t);
      downloads.delete(t);
      if (!d || d.until < Date.now() || d.adminId !== c.admin.id)
        throw err(404, 'not_found', 'This download link has expired. Start the download again.');
      return {
        __raw: true,
        type: 'application/gzip',
        filename: `og-backup-${new Date().toISOString().slice(0, 10)}.db.gz`,
        body: d.body,
      };
    }
  );

  // Sales report: one call returns everything the report page shows for the chosen number of days.
  // Cancelled and returned orders never count as sales (the same rule the dashboard uses).
  r.get('/api/admin/report', A({}), (c) => {
    const days = [7, 30, 90, 365].includes(parseInt(c.query.days, 10))
      ? parseInt(c.query.days, 10)
      : 30;
    const DAY = 864e5;
    const off = 3600e3; // Africa/Lagos is UTC+1
    const today = Math.floor((Date.now() + off) / DAY) * DAY - off;
    const from = today - (days - 1) * DAY;
    const to = today + DAY;
    const prevFrom = from - days * DAY;
    const sum = (a, b) =>
      get(
        `SELECT COALESCE(SUM(total),0) revenue, COUNT(*) orders, COALESCE(SUM(shipping),0) shipping,
          COALESCE(SUM(discount+points_discount),0) discounts FROM orders WHERE status NOT IN ('cancelled','returned') AND created_at>=? AND created_at<?`,
        a,
        b
      );
    const now = sum(from, to);
    const before = sum(prevFrom, from);
    const collected = get(
      `SELECT COALESCE(SUM(total),0) n FROM orders WHERE status NOT IN ('cancelled','returned') AND payment_status='paid' AND created_at>=? AND created_at<?`,
      from,
      to
    ).n;
    const items = get(
      `SELECT COALESCE(SUM(i.qty),0) n FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status NOT IN ('cancelled','returned') AND o.created_at>=? AND o.created_at<?`,
      from,
      to
    ).n;
    const buyers = all(
      `SELECT user_id FROM orders WHERE status NOT IN ('cancelled','returned') AND user_id IS NOT NULL AND created_at>=? AND created_at<? GROUP BY user_id`,
      from,
      to
    );
    let repeat = 0;
    for (const b of buyers)
      if (
        get(
          `SELECT COUNT(*) n FROM orders WHERE status NOT IN ('cancelled','returned') AND user_id=?`,
          b.user_id
        ).n >= 2
      )
        repeat++;
    // One bar per day up to 90 days, one per week for a year.
    const step = days <= 90 ? 1 : 7;
    const series = [];
    for (let s = from; s < to; s += step * DAY)
      series.push({ day: s, ...sum(s, Math.min(s + step * DAY, to)) });
    const range = [from, to];
    return {
      days,
      from,
      to: to - 1,
      step,
      revenue: now.revenue,
      orders: now.orders,
      avgOrder: now.orders ? Math.round(now.revenue / now.orders) : 0,
      itemsSold: items,
      shipping: now.shipping,
      discounts: now.discounts,
      collected,
      previous: { revenue: before.revenue, orders: before.orders },
      newCustomers: get(
        'SELECT COUNT(*) n FROM users WHERE created_at>=? AND created_at<?',
        ...range
      ).n,
      buyers: buyers.length,
      repeatBuyers: repeat,
      series,
      topProducts: all(
        `SELECT i.name, SUM(i.qty) qty, SUM(i.qty*i.unit_price) revenue FROM order_items i JOIN orders o ON o.id=i.order_id
         WHERE o.status NOT IN ('cancelled','returned') AND o.created_at>=? AND o.created_at<? GROUP BY i.name ORDER BY revenue DESC LIMIT 8`,
        ...range
      ),
      categories: all(
        `SELECT COALESCE(c.name,'Other') name, SUM(i.qty) qty, SUM(i.qty*i.unit_price) revenue FROM order_items i
         JOIN orders o ON o.id=i.order_id LEFT JOIN products p ON p.id=i.product_id LEFT JOIN categories c ON c.id=p.category_id
         WHERE o.status NOT IN ('cancelled','returned') AND o.created_at>=? AND o.created_at<? GROUP BY c.id ORDER BY revenue DESC LIMIT 6`,
        ...range
      ),
      payment: all(
        `SELECT payment_method method, COUNT(*) orders, COALESCE(SUM(total),0) revenue FROM orders
         WHERE status NOT IN ('cancelled','returned') AND created_at>=? AND created_at<? GROUP BY payment_method ORDER BY revenue DESC`,
        ...range
      ),
      statuses: all(
        'SELECT status, COUNT(*) orders FROM orders WHERE created_at>=? AND created_at<? GROUP BY status ORDER BY orders DESC',
        ...range
      ),
      topCustomers: all(
        `SELECT u.id, u.name, u.email, COUNT(*) orders, SUM(o.total) spent FROM orders o JOIN users u ON u.id=o.user_id
         WHERE o.status NOT IN ('cancelled','returned') AND o.created_at>=? AND o.created_at<? GROUP BY u.id ORDER BY spent DESC LIMIT 5`,
        ...range
      ),
      lowStock: all(
        "SELECT p.id pid, p.name, v.size, v.color, v.stock FROM variants v JOIN products p ON p.id=v.product_id WHERE v.stock<=5 AND p.status='active' ORDER BY v.stock, p.name LIMIT 10"
      ),
      coupons: all(
        `SELECT coupon_code code, COUNT(*) orders, SUM(discount) discount FROM orders
         WHERE status NOT IN ('cancelled','returned') AND coupon_code!='' AND created_at>=? AND created_at<? GROUP BY coupon_code ORDER BY orders DESC LIMIT 5`,
        ...range
      ),
    };
  });

  // Staff accounts (owner only, enforced in lib/roles)
  r.get('/api/admin/staff', A({}), () => ({
    items: all(
      'SELECT id,username,email,role,totp_enabled,last_login,created_at FROM admins ORDER BY id'
    ),
    roles: roles.ROLES,
  }));
  r.post(
    '/api/admin/staff',
    A({ limit: { name: 'staff', max: 20, windowMs: 3600e3 } }),
    async (c) => {
      const username = V.str(c.body.username, {
        min: 3,
        max: 30,
        label: 'Username',
        pattern: /^[a-z0-9][a-z0-9._-]*$/,
        patternMsg: 'use lowercase letters, numbers, . _ -',
      });
      const role = V.oneOf(c.body.role, roles.ROLES, 'Role');
      const email = c.body.email ? V.email(c.body.email) : '';
      const pw = typeof c.body.password === 'string' ? c.body.password : '';
      const problem = sec.passwordProblem(pw, username);
      if (problem) throw V.bad('Password', problem);
      if (get('SELECT 1 x FROM admins WHERE username=?', username))
        throw err(409, 'duplicate', 'That username is taken');
      const hash = await sec.hashPassword(pw);
      const newId = Number(
        run(
          'INSERT INTO admins(username,pass_hash,role,email,created_at) VALUES (?,?,?,?,?)',
          username,
          hash,
          role,
          email,
          Date.now()
        ).lastInsertRowid
      );
      log(c, 'staff_created', `${username} (${role})`);
      c.status = 201;
      return get(
        'SELECT id,username,email,role,totp_enabled,created_at FROM admins WHERE id=?',
        newId
      );
    }
  );
  r.patch('/api/admin/staff/:id', A({}), async (c) => {
    const sid = id(c, 'Staff');
    const a = get('SELECT * FROM admins WHERE id=?', sid);
    if (!a) throw err(404, 'not_found', 'Not found');
    if (c.body.role !== undefined) {
      const role = V.oneOf(c.body.role, roles.ROLES, 'Role');
      if (
        a.role === 'owner' &&
        role !== 'owner' &&
        get("SELECT COUNT(*) n FROM admins WHERE role='owner'").n <= 1
      )
        throw err(409, 'last_owner', 'There must always be at least one owner');
      run('UPDATE admins SET role=? WHERE id=?', role, sid);
      auth.destroyAll('admin', sid);
    }
    if (c.body.password !== undefined) {
      const problem = sec.passwordProblem(String(c.body.password), a.username);
      if (problem) throw V.bad('Password', problem);
      run(
        'UPDATE admins SET pass_hash=?, failed_logins=0, locked_until=0 WHERE id=?',
        await sec.hashPassword(String(c.body.password)),
        sid
      );
      auth.destroyAll('admin', sid);
    }
    log(c, 'staff_updated', a.username);
    return get('SELECT id,username,email,role,totp_enabled FROM admins WHERE id=?', sid);
  });
  r.delete('/api/admin/staff/:id', A({}), (c) => {
    const sid = id(c, 'Staff');
    const a = get('SELECT * FROM admins WHERE id=?', sid);
    if (!a) throw err(404, 'not_found', 'Not found');
    if (sid === c.admin.id) throw err(409, 'self', 'You cannot delete your own account');
    if (a.role === 'owner' && get("SELECT COUNT(*) n FROM admins WHERE role='owner'").n <= 1)
      throw err(409, 'last_owner', 'There must always be at least one owner');
    auth.destroyAll('admin', sid);
    run('DELETE FROM admins WHERE id=?', sid);
    log(c, 'staff_deleted', a.username);
    return { ok: true };
  });

  // Shipping zones
  r.get('/api/admin/ship-zones', A({}), () => ({ items: shipping.list() }));
  r.post('/api/admin/ship-zones', A({}), (c) => {
    const state = V.str(c.body.state, { min: 2, max: 40, label: 'State' });
    const d = zoneInput(c.body);
    try {
      const zid = Number(
        run(
          'INSERT INTO shipping_zones(state,fee,eta_min,eta_max,active) VALUES (?,?,?,?,?)',
          state,
          d.fee,
          d.eta_min,
          d.eta_max,
          d.active
        ).lastInsertRowid
      );
      log(c, 'zone_created', state);
      c.status = 201;
      return get('SELECT * FROM shipping_zones WHERE id=?', zid);
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message)))
        throw err(409, 'duplicate', 'That state already has a rate');
      throw e;
    }
  });
  r.put('/api/admin/ship-zones/:id', A({}), (c) => {
    const zid = id(c, 'Zone');
    const d = zoneInput(c.body);
    run(
      'UPDATE shipping_zones SET fee=?,eta_min=?,eta_max=?,active=? WHERE id=?',
      d.fee,
      d.eta_min,
      d.eta_max,
      d.active,
      zid
    );
    log(c, 'zone_updated', '#' + zid);
    return get('SELECT * FROM shipping_zones WHERE id=?', zid);
  });
  r.delete('/api/admin/ship-zones/:id', A({}), (c) => {
    run('DELETE FROM shipping_zones WHERE id=?', id(c, 'Zone'));
    return { ok: true };
  });
  function zoneInput(b) {
    const eta_min = V.int(b.eta_min, { min: 0, max: 30, label: 'Min days' });
    const eta_max = V.int(b.eta_max, { min: 0, max: 60, label: 'Max days' });
    if (eta_max < eta_min) throw V.bad('Max days', 'must be at least the minimum');
    return {
      fee: V.int(b.fee, { min: 0, max: 1e9, label: 'Fee' }),
      eta_min,
      eta_max,
      active: V.bool(b.active) ? 1 : 0,
    };
  }

  // Returns
  const RET_FLOW = {
    requested: ['approved', 'rejected'],
    approved: ['received', 'rejected'],
    received: ['refunded'],
    rejected: [],
    refunded: [],
  };
  r.get('/api/admin/returns', A({}), (c) => {
    const p = paging(c);
    const st = Object.keys(RET_FLOW).includes(c.query.status) ? c.query.status : '';
    const where = st ? 'WHERE r.status=?' : '';
    const par = st ? [st] : [];
    const total = get(`SELECT COUNT(*) n FROM returns r ${where}`, ...par).n;
    return wrap(
      all(
        `SELECT r.id,r.order_id,r.reason,r.details,r.status,r.admin_note,r.created_at,o.code,o.name,o.email,o.total FROM returns r JOIN orders o ON o.id=r.order_id ${where} ORDER BY r.id DESC LIMIT ? OFFSET ?`,
        ...par,
        p.limit,
        p.offset
      ),
      total,
      p
    );
  });
  r.patch('/api/admin/returns/:id', A({}), (c) => {
    const rid = id(c, 'Return');
    const row = get('SELECT * FROM returns WHERE id=?', rid);
    if (!row) throw err(404, 'not_found', 'Return not found');
    const status = V.oneOf(c.body.status, Object.keys(RET_FLOW), 'Status');
    const note = V.str(c.body.admin_note, { max: 300, label: 'Note', optional: true });
    if (!RET_FLOW[row.status].includes(status))
      throw err(409, 'bad_transition', `A ${row.status} return cannot become ${status}`);
    tx(() => {
      run(
        'UPDATE returns SET status=?, admin_note=?, updated_at=? WHERE id=?',
        status,
        note,
        Date.now(),
        rid
      );
      if (status === 'refunded') {
        const o = get('SELECT * FROM orders WHERE id=?', row.order_id);
        if (store.FLOW[o.status] && store.FLOW[o.status].includes('returned'))
          store.setStatus(o.id, 'returned', 'Return refunded');
        run(
          "UPDATE orders SET payment_status='refunded' WHERE id=? AND payment_status='paid'",
          o.id
        );
      }
    });
    const o = get('SELECT * FROM orders WHERE id=?', row.order_id);
    log(c, 'return_' + status, o.code);
    const msg = {
      approved:
        'Your return has been approved. Please send the item back or hand it to our courier. We will confirm when it arrives.',
      rejected: 'Unfortunately we could not approve this return.',
      received: 'We have received your return and are checking it.',
      refunded: 'Your return is complete and your refund has been issued.',
    }[status];
    mailer.queue(
      o.email,
      `Your return for ${o.code}: ${status}`,
      `Hi ${o.name.split(' ')[0]},\n\n${msg}${note ? `\n\nNote: ${note}` : ''}\n\n— OG Studio`
    );
    return get('SELECT * FROM returns WHERE id=?', rid);
  });

  // Abandoned carts
  r.get('/api/admin/carts', A({}), (c) => {
    const p = paging(c);
    const total = get('SELECT COUNT(*) n FROM carts').n;
    const rows = all(
      'SELECT c.user_id,c.items,c.updated_at,c.reminders,u.name,u.email FROM carts c JOIN users u ON u.id=c.user_id ORDER BY c.updated_at DESC LIMIT ? OFFSET ?',
      p.limit,
      p.offset
    ).map((x) => {
      let items = [];
      try {
        items = JSON.parse(x.items);
      } catch {
        /* */
      }
      let value = 0,
        count = 0;
      try {
        const pc = store.priceCart({ items }, {});
        value = pc.subtotal;
        count = pc.lines.reduce((a, l) => a + l.qty, 0);
      } catch {
        /* */
      }
      return {
        userId: x.user_id,
        name: x.name,
        email: x.email,
        updatedAt: x.updated_at,
        reminders: x.reminders,
        value,
        count,
      };
    });
    return wrap(rows, total, p);
  });

  // Journal
  const postInput = (b) => ({
    title: V.str(b.title, { min: 3, max: 120, label: 'Title' }),
    summary: V.str(b.summary, { max: 240, label: 'Summary', optional: true }),
    body: V.str(b.body, { max: 20000, multiline: true, label: 'Body', optional: true }),
    status: V.oneOf(b.status || 'draft', ['draft', 'published'], 'Status'),
  });
  r.get('/api/admin/posts', A({}), (c) => {
    const p = paging(c);
    return wrap(
      all(
        'SELECT id,slug,title,summary,status,created_at,updated_at FROM posts ORDER BY id DESC LIMIT ? OFFSET ?',
        p.limit,
        p.offset
      ),
      get('SELECT COUNT(*) n FROM posts').n,
      p
    );
  });
  r.get('/api/admin/posts/:id', A({}), (c) => {
    const row = get('SELECT * FROM posts WHERE id=?', id(c, 'Post'));
    if (!row) throw err(404, 'not_found', 'Not found');
    return row;
  });
  r.post('/api/admin/posts', A({}), (c) => {
    const d = postInput(c.body);
    let slug = V.slugify(d.title) || 'post';
    if (get('SELECT 1 x FROM posts WHERE slug=?', slug))
      slug +=
        '-' +
        sec
          .token(3)
          .slice(0, 4)
          .toLowerCase()
          .replace(/[^a-z0-9]/g, 'x');
    const now = Date.now();
    const pid = Number(
      run(
        'INSERT INTO posts(slug,title,summary,body,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
        slug,
        d.title,
        d.summary,
        d.body,
        d.status,
        now,
        now
      ).lastInsertRowid
    );
    log(c, 'post_created', d.title);
    c.status = 201;
    return get('SELECT * FROM posts WHERE id=?', pid);
  });
  r.put('/api/admin/posts/:id', A({}), (c) => {
    const pid = id(c, 'Post');
    const d = postInput(c.body);
    run(
      'UPDATE posts SET title=?,summary=?,body=?,status=?,updated_at=? WHERE id=?',
      d.title,
      d.summary,
      d.body,
      d.status,
      Date.now(),
      pid
    );
    log(c, 'post_updated', d.title);
    return get('SELECT * FROM posts WHERE id=?', pid);
  });
  r.delete('/api/admin/posts/:id', A({}), (c) => {
    run('DELETE FROM posts WHERE id=?', id(c, 'Post'));
    return { ok: true };
  });

  // Gift codes (single-use fixed-value coupons)
  r.post('/api/admin/giftcodes', A({ limit: { name: 'gift', max: 20, windowMs: 3600e3 } }), (c) => {
    const value = V.int(c.body.value, { min: 10000, max: 1e9, label: 'Value' });
    const count = V.int(c.body.count, { min: 1, max: 50, label: 'How many' });
    const days =
      V.int(c.body.expires_days, { min: 0, max: 730, label: 'Valid for (days)', optional: true }) ||
      0;
    const now = Date.now();
    const codes = [];
    tx(() => {
      for (let i = 0; i < count; i++) {
        const code = 'GIFT-' + sec.code(8, '').replace(/(.{4})(.{4})/, '$1-$2');
        run(
          "INSERT INTO coupons(code,type,value,min_spend,max_uses,expires_at,one_per_customer,active,created_at) VALUES (?, 'fixed', ?, 0, 1, ?, 0, 1, ?)",
          code,
          value,
          days ? now + days * 864e5 : 0,
          now
        );
        codes.push(code);
      }
    });
    log(c, 'giftcodes_created', `${count} x ${value}`);
    c.status = 201;
    return { codes };
  });

  // Customers: manual verification
  r.post('/api/admin/users/:id/verify', A({}), (c) => {
    const uid = id(c, 'User');
    run('UPDATE users SET email_verified=1 WHERE id=?', uid);
    log(c, 'user_verified', '#' + uid);
    return { ok: true };
  });

  // Security alerts
  r.get('/api/admin/alerts', A({}), () => {
    const since = Date.now() - 864e5;
    return {
      items: all('SELECT id,kind,detail,at FROM alerts ORDER BY id DESC LIMIT 100'),
      last24h: all('SELECT kind, COUNT(*) n FROM alerts WHERE at>? GROUP BY kind', since),
    };
  });
};
