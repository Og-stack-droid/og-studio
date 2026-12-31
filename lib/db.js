'use strict';
// The database: SQLite, built into Node 22. Every query uses bound parameters, so user input never ends up inside SQL text.
// The only SQL pieces built by hand are fixed column names and placeholders.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const cfg = require('./config');

// Before anything in an existing database is touched (upgrades included), keep a safe copy of it.
// It only reads the database. It runs at most once a day, keeps the 7 newest copies and never blocks start-up.
function safetyCopy(file) {
  try {
    if (process.env.NODE_ENV === 'test' || !fs.existsSync(file) || fs.statSync(file).size === 0)
      return;
    const dir = path.join(cfg.ROOT, 'backups');
    const dest = path.join(dir, `before-start-${new Date().toISOString().slice(0, 10)}.db`);
    if (fs.existsSync(dest)) return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let src;
    try {
      src = new DatabaseSync(file, { readOnly: true });
    } catch (e) {
      src = new DatabaseSync(file);
    }
    src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    src.close();
    const old = fs
      .readdirSync(dir)
      .filter((f) => /^before-start-\d{4}-\d{2}-\d{2}\.db$/.test(f))
      .sort();
    for (const f of old.slice(0, Math.max(0, old.length - 7)))
      fs.rmSync(path.join(dir, f), { force: true });
  } catch (e) {
    console.error('  [backup] Could not make the start-up copy: ' + e.message);
  }
}
safetyCopy(path.join(cfg.DATA_DIR, 'og.db'));

const db = new DatabaseSync(path.join(cfg.DATA_DIR, 'og.db'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF;`);

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  pass_hash TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0 CHECK(points >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','banned')),
  referral_code TEXT UNIQUE,
  referred_by INTEGER,
  address TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  last_login INTEGER,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS admins(
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  totp_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_last INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  last_login INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('user','admin')),
  subject_id INTEGER NOT NULL,
  csrf TEXT NOT NULL,
  ua TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_subject ON sessions(kind, subject_id);
CREATE TABLE IF NOT EXISTS reset_tokens(
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS categories(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, slug TEXT NOT NULL UNIQUE, sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  price INTEGER NOT NULL CHECK(price >= 0),
  compare_at INTEGER NOT NULL DEFAULT 0 CHECK(compare_at >= 0),
  discount_pct INTEGER NOT NULL DEFAULT 0 CHECK(discount_pct BETWEEN 0 AND 90),
  sale_starts INTEGER NOT NULL DEFAULT 0,
  sale_ends INTEGER NOT NULL DEFAULT 0,
  exclude_global INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','archived')),
  featured INTEGER NOT NULL DEFAULT 0,
  drop_at INTEGER NOT NULL DEFAULT 0,
  images TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  sold INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS products_status ON products(status, category_id);
CREATE TABLE IF NOT EXISTS variants(
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  size TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  sku TEXT NOT NULL DEFAULT '',
  stock INTEGER NOT NULL DEFAULT 0 CHECK(stock >= 0),
  UNIQUE(product_id, size, color)
);
CREATE INDEX IF NOT EXISTS variants_product ON variants(product_id);
CREATE TABLE IF NOT EXISTS coupons(
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  type TEXT NOT NULL CHECK(type IN ('percent','fixed')),
  value INTEGER NOT NULL CHECK(value > 0),
  min_spend INTEGER NOT NULL DEFAULT 0,
  max_uses INTEGER NOT NULL DEFAULT 0,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL DEFAULT 0,
  one_per_customer INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  subtotal INTEGER NOT NULL,
  coupon_code TEXT NOT NULL DEFAULT '',
  discount INTEGER NOT NULL DEFAULT 0,
  points_used INTEGER NOT NULL DEFAULT 0,
  points_discount INTEGER NOT NULL DEFAULT 0,
  shipping INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  points_earned INTEGER NOT NULL DEFAULT 0,
  points_awarded INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL CHECK(payment_method IN ('cod','transfer','card','bank')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','paid','refunded')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','processing','shipped','delivered','cancelled','returned')),
  ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS orders_email ON orders(email);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status, created_at);
CREATE TABLE IF NOT EXISTS order_items(
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER, variant_id INTEGER,
  name TEXT NOT NULL, size TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '',
  unit_price INTEGER NOT NULL, qty INTEGER NOT NULL CHECK(qty > 0), image TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items(order_id);
CREATE TABLE IF NOT EXISTS order_events(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wishlist(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, product_id)
);
CREATE TABLE IF NOT EXISTS reviews(
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('approved','hidden')),
  created_at INTEGER NOT NULL,
  UNIQUE(product_id, user_id)
);
CREATE TABLE IF NOT EXISTS subscribers(
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL CHECK(kind IN ('newsletter','notify')),
  product_id INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(email, kind, product_id)
);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL, handled INTEGER NOT NULL DEFAULT 0, ip TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS points_ledger(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL, reason TEXT NOT NULL, order_id INTEGER, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS outbox(
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, to_addr TEXT NOT NULL, subject TEXT NOT NULL,
  body TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT ''
);
`);
// migration: idempotency key so a retried/double-clicked checkout can never create two orders
if (!db.prepare("SELECT 1 FROM pragma_table_info('orders') WHERE name='idem'").get())
  db.exec('ALTER TABLE orders ADD COLUMN idem TEXT');
db.exec(
  'CREATE UNIQUE INDEX IF NOT EXISTS orders_idem ON orders(user_id, idem) WHERE idem IS NOT NULL'
);

// V2 migrations (all idempotent)
const hasCol = (t, c) =>
  !!db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name=?`).get(c);
const addCol = (t, c, def) => {
  if (!hasCol(t, c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
};
addCol('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'fail_total', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'totp_secret', 'TEXT');
addCol('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'totp_last', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'recovery_codes', "TEXT NOT NULL DEFAULT '[]'");
addCol('admins', 'recovery_codes', "TEXT NOT NULL DEFAULT '[]'");
addCol('admins', 'role', "TEXT NOT NULL DEFAULT 'owner'");
addCol('admins', 'email', "TEXT NOT NULL DEFAULT ''");
// Older databases only allow cash/transfer. SQLite cannot edit a CHECK in place, so rebuild the orders table
// the official way (new table, copy rows, drop old, rename, recreate indexes) inside one transaction.
function allowBankPayments(handle) {
  const row = handle
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='orders'")
    .get();
  const old = row && /IN \('cod','transfer'(,'card')?\)/.exec(row.sql);
  if (!old) return false;
  const extras = handle
    .prepare(
      "SELECT sql FROM sqlite_master WHERE tbl_name='orders' AND type IN ('index','trigger') AND sql IS NOT NULL"
    )
    .all();
  const create = row.sql
    .replace(/^CREATE TABLE\s+["`]?orders["`]?/i, 'CREATE TABLE orders_new')
    .replace(old[0], "IN ('cod','transfer','card','bank')");
  handle.exec('PRAGMA foreign_keys=OFF');
  try {
    handle.exec('BEGIN');
    try {
      handle.exec('DROP TABLE IF EXISTS orders_new');
      handle.exec(create);
      handle.exec('INSERT INTO orders_new SELECT * FROM orders');
      handle.exec('DROP TABLE orders');
      handle.exec('ALTER TABLE orders_new RENAME TO orders');
      for (const x of extras) handle.exec(x.sql);
      if (handle.prepare('PRAGMA foreign_key_check').all().length)
        throw new Error('foreign key check failed');
      handle.exec('COMMIT');
    } catch (e) {
      handle.exec('ROLLBACK');
      throw e;
    }
  } finally {
    handle.exec('PRAGMA foreign_keys=ON');
  }
  return true;
}
allowBankPayments(db);
// The payment reference of the order's latest Paystack attempt. Older databases called it stripe_session.
{
  const cols = db
    .prepare('PRAGMA table_info(orders)')
    .all()
    .map((c) => c.name);
  if (cols.includes('stripe_session') && !cols.includes('pay_ref'))
    db.exec('ALTER TABLE orders RENAME COLUMN stripe_session TO pay_ref');
  if (cols.includes('stripe_pi')) db.exec('ALTER TABLE orders DROP COLUMN stripe_pi');
  db.exec('DROP TABLE IF EXISTS stripe_events');
}
addCol('orders', 'pay_ref', "TEXT NOT NULL DEFAULT ''");
addCol('orders', 'pay_attempt', 'INTEGER NOT NULL DEFAULT 0');
addCol('orders', 'ship_method', "TEXT NOT NULL DEFAULT 'delivery'");
addCol('orders', 'ship_eta', "TEXT NOT NULL DEFAULT ''");
addCol('categories', 'size_guide', "TEXT NOT NULL DEFAULT ''");
db.exec(`
CREATE TABLE IF NOT EXISTS email_tokens(
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS auth_codes(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('verify','reset')), hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_auth_codes_user ON auth_codes(user_id, kind);
CREATE TABLE IF NOT EXISTS mfa_pending(
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS shipping_zones(
  id INTEGER PRIMARY KEY, state TEXT NOT NULL UNIQUE COLLATE NOCASE, fee INTEGER NOT NULL CHECK(fee >= 0),
  eta_min INTEGER NOT NULL DEFAULT 1, eta_max INTEGER NOT NULL DEFAULT 3, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS returns(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id INTEGER, reason TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','approved','rejected','received','refunded')),
  admin_note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS returns_one_open ON returns(order_id) WHERE status IN ('requested','approved','received');
CREATE TABLE IF NOT EXISTS carts(
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, items TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL, reminders INTEGER NOT NULL DEFAULT 0, reminded_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS posts(
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, notified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS alerts_at ON alerts(at);
`);

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
}
// node:sqlite rejects undefined/boolean bindings; normalise so callers can't crash a query.
const norm = (p) =>
  p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
const get = (sql, ...p) => stmt(sql).get(...norm(p));
const all = (sql, ...p) => stmt(sql).all(...norm(p));
const run = (sql, ...p) => stmt(sql).run(...norm(p));

let depth = 0;
function tx(fn) {
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw e;
  } finally {
    depth--;
  }
}

const like = (s) => '%' + String(s).replace(/[\\%_]/g, '\\$&') + '%';

function audit(actor, action, detail = '', ip = '') {
  run(
    'INSERT INTO audit_log(at,actor,action,detail,ip) VALUES (?,?,?,?,?)',
    Date.now(),
    String(actor).slice(0, 60),
    String(action).slice(0, 60),
    String(detail).slice(0, 500),
    String(ip).slice(0, 60)
  );
  if (
    action === 'admin_login_failed' ||
    action === 'server_error' ||
    action === 'user_login_failed'
  ) {
    try {
      require('./monitor').event(action, `${actor} ${detail}`);
    } catch {
      /* ignore */
    }
  }
}

module.exports = { db, get, all, run, tx, like, audit, allowBankPayments };
