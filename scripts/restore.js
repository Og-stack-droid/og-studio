'use strict';
// Puts a backup back as the live database.  Usage:  node scripts/restore.js path/to/og-2026-12-23.db   (or the downloaded .db.gz)
// STOP THE STORE FIRST. Your current database is kept as data/og-before-restore-<time>.db, so nothing is lost.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');
const cfg = require('../lib/config');

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error(
    'Give the path of a backup file, for example:\n  node scripts/restore.js backups/og-2026-12-23.db'
  );
  process.exit(1);
}
const live = path.join(cfg.DATA_DIR, 'og.db');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const incoming = path.join(cfg.DATA_DIR, 'restore-check-' + stamp + '.db');
fs.mkdirSync(cfg.DATA_DIR, { recursive: true });

let bytes = fs.readFileSync(file);
if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = zlib.gunzipSync(bytes);
fs.writeFileSync(incoming, bytes);

// Make sure it is a sound copy of this store before it replaces anything.
try {
  const chk = new DatabaseSync(incoming, { readOnly: true });
  const ok = chk.prepare('PRAGMA integrity_check').get().integrity_check;
  const users = chk.prepare('SELECT COUNT(*) n FROM users').get().n;
  const orders = chk.prepare('SELECT COUNT(*) n FROM orders').get().n;
  chk.close();
  if (ok !== 'ok') throw new Error('the file failed its integrity check');
  console.log(`Backup looks good: ${users} customers, ${orders} orders.`);
} catch (e) {
  fs.rmSync(incoming, { force: true });
  console.error('This is not a usable backup, so nothing was changed: ' + e.message);
  process.exit(1);
}

if (fs.existsSync(live)) {
  const keep = path.join(cfg.DATA_DIR, 'og-before-restore-' + stamp + '.db');
  fs.renameSync(live, keep);
  console.log('Your current database was kept as ' + keep);
}
for (const ext of ['-wal', '-shm']) fs.rmSync(live + ext, { force: true });
fs.renameSync(incoming, live);
console.log('Done. Start the store again.');
