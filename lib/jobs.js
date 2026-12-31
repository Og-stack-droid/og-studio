'use strict';
// The small timed jobs: nightly backup, cart reminders, tidying old rows, and cancelling unpaid online orders.
const fs = require('fs'),
  path = require('path');
const cfg = require('./config');
const { db, get, all, run } = require('./db');
const settings = require('./settings');
const mailer = require('./mailer');
const store = require('./store');

const SNAP = /^og-\d{4}-\d{2}-\d{2}(-\d{6})?\.db$/;
function prune(dir) {
  const keep = fs
    .readdirSync(dir)
    .filter((f) => SNAP.test(f))
    .sort();
  for (const f of keep.slice(0, Math.max(0, keep.length - cfg.BACKUP_KEEP)))
    fs.rmSync(path.join(dir, f), { force: true });
}
// One consistent snapshot per day. { fresh: true } makes an extra one right now (the admin's "Back up now").
function backup({ fresh = false } = {}) {
  const now = new Date();
  const stamp =
    now.toISOString().slice(0, 10) +
    (fresh ? '-' + now.toISOString().slice(11, 19).replace(/:/g, '') : '');
  const dir = path.join(cfg.ROOT, 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dest = path.join(dir, `og-${stamp}.db`);
  if (fs.existsSync(dest)) return null;
  db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); // safe while the site is live
  prune(dir);
  return dest;
}

// Puts the newest snapshot, and any product photos it does not have yet, into BACKUP_COPY_DIR.
// It never touches the live database. A failure is remembered and the owner is alerted.
let lastCopy = { at: 0, ok: null, error: '', file: '' };
function copyOut() {
  const to = cfg.BACKUP_COPY_DIR;
  if (!to) return null;
  try {
    const from = path.join(cfg.ROOT, 'backups');
    const data = path.resolve(cfg.DATA_DIR);
    if (to === data || to.startsWith(data + path.sep) || to === path.resolve(from))
      throw new Error('BACKUP_COPY_DIR must be a different folder from the store itself');
    const newest = fs.existsSync(from)
      ? fs
          .readdirSync(from)
          .filter((f) => SNAP.test(f))
          .sort()
          .pop()
      : null;
    if (!newest) throw new Error('there is no backup to copy yet');
    fs.mkdirSync(to, { recursive: true });
    const target = path.join(to, newest);
    if (!fs.existsSync(target)) fs.copyFileSync(path.join(from, newest), target);
    // Check the copy opens and is sound before calling it a backup.
    const { DatabaseSync } = require('node:sqlite');
    const chk = new DatabaseSync(target, { readOnly: true });
    const verdict = chk.prepare('PRAGMA integrity_check').get().integrity_check;
    chk.close();
    if (verdict !== 'ok') throw new Error('the copied backup failed its check');
    if (fs.existsSync(cfg.UPLOAD_DIR))
      fs.cpSync(cfg.UPLOAD_DIR, path.join(to, 'uploads'), {
        recursive: true,
        force: false,
        errorOnExist: false,
      });
    prune(to);
    lastCopy = { at: Date.now(), ok: true, error: '', file: newest };
  } catch (e) {
    lastCopy = { at: Date.now(), ok: false, error: e.message, file: '' };
    require('./monitor').event('backup_copy_failed', e.message);
  }
  return lastCopy;
}
const copyStatus = () => ({ ...lastCopy, dir: cfg.BACKUP_COPY_DIR });

// First reminder after ~3h idle, second after ~48h, never more. Skipped if the customer ordered since.
function cartReminders(now = Date.now()) {
  const s = settings.getAll();
  if (!s.cart_reminders) return 0;
  let sent = 0;
  const rows = all(
    `SELECT c.*, u.email, u.name, u.status FROM carts c JOIN users u ON u.id=c.user_id
    WHERE (c.reminders=0 AND c.updated_at < ?) OR (c.reminders=1 AND c.reminded_at < ? AND c.updated_at < ?)`,
    now - 3 * 36e5,
    now - 45 * 36e5,
    now - 48 * 36e5
  );
  for (const c of rows) {
    if (c.status !== 'active') continue;
    if (get('SELECT 1 x FROM orders WHERE user_id=? AND created_at>?', c.user_id, c.updated_at)) {
      run('DELETE FROM carts WHERE user_id=?', c.user_id);
      continue;
    }
    let items = [];
    try {
      items = JSON.parse(c.items);
    } catch {
      /* */
    }
    let priced;
    try {
      priced = store.priceCart({ items }, {});
    } catch {
      continue;
    }
    const live = priced.lines.filter((l) => l.qty > 0);
    if (!live.length) {
      run('DELETE FROM carts WHERE user_id=?', c.user_id);
      continue;
    }
    const list = live
      .slice(0, 6)
      .map((l) => `• ${l.qty} × ${l.name}${l.size ? ' (' + l.size + ')' : ''}`)
      .join('\n');
    const link = cfg.SITE_URL
      ? `\n\nPick up where you left off: ${cfg.SITE_URL.replace(/\/$/, '')}/shop/cart`
      : '';
    mailer.queue(
      c.email,
      c.reminders
        ? 'Still thinking it over? Your bag is waiting'
        : 'You left something in your bag',
      `Hi ${String(c.name).split(' ')[0]},\n\nYou left these in your bag:\n${list}\n\nTotal ${store.naira(priced.subtotal)}. Stock is limited, so we cannot hold items for long.${link}\n\n— ${s.store_name}`
    );
    run('UPDATE carts SET reminders=reminders+1, reminded_at=? WHERE user_id=?', now, c.user_id);
    sent++;
  }
  return sent;
}

// Online orders nobody paid within 2 hours are cancelled so the stock goes back on the shelf.
function expireOnlineOrders(now = Date.now()) {
  let n = 0;
  for (const o of all(
    "SELECT id FROM orders WHERE payment_method='bank' AND payment_status='unpaid' AND status='pending' AND created_at<?",
    now - 2 * 36e5
  )) {
    try {
      store.setStatus(o.id, 'cancelled', 'Online payment was not completed');
      n++;
    } catch {
      /* already moved on */
    }
  }
  return n;
}
function housekeeping(now = Date.now()) {
  expireOnlineOrders(now);
  run('DELETE FROM sessions WHERE expires_at<?', now);
  run('DELETE FROM email_tokens WHERE expires_at<? OR used=1', now - 864e5);
  run('DELETE FROM auth_codes WHERE expires_at<?', now - 864e5);
  run('DELETE FROM mfa_pending WHERE expires_at<?', now);
  run('DELETE FROM alerts WHERE at<?', now - 30 * 864e5);
}

let timers = [];
function start() {
  const safe = (fn, name) => () => {
    try {
      fn();
    } catch (e) {
      console.error(`[jobs] ${name} failed:`, e.message);
    }
  };
  const t1 = setInterval(safe(cartReminders, 'cart reminders'), 10 * 60e3);
  const t2 = setInterval(
    safe(() => {
      housekeeping();
      backup();
      copyOut();
    }, 'housekeeping/backup'),
    6 * 36e5
  );
  timers = [t1, t2];
  timers.forEach((t) => t.unref());
  setTimeout(
    safe(() => {
      housekeeping();
      backup();
      copyOut();
    }, 'startup'),
    15000
  ).unref();
}
const stop = () => timers.forEach(clearInterval);
module.exports = {
  start,
  stop,
  backup,
  copyOut,
  copyStatus,
  SNAP,
  cartReminders,
  housekeeping,
  expireOnlineOrders,
};
