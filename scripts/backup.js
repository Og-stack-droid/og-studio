'use strict';
// Makes a copy of the database and the uploaded product photos in ./backups/<date-time>/.
// It only READS the live database (VACUUM INTO writes a new file, never the original), it does not
// run any migration, and it is safe while the store is running.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const cfg = require('../lib/config');

const source = path.join(cfg.DATA_DIR, 'og.db');
if (!fs.existsSync(source)) {
  console.error('No database found at ' + source + '. Nothing to back up.');
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const folder = path.join(cfg.ROOT, 'backups', stamp);
fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
const dest = path.join(folder, 'og.db');

let src;
try {
  src = new DatabaseSync(source, { readOnly: true });
} catch (e) {
  src = new DatabaseSync(source);
}
src.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
src.close();

// Open the copy and check it is sound before saying it worked.
const check = new DatabaseSync(dest, { readOnly: true });
const verdict = check.prepare('PRAGMA integrity_check').get().integrity_check;
const rows = check.prepare('SELECT COUNT(*) n FROM users').get().n;
const orders = check.prepare('SELECT COUNT(*) n FROM orders').get().n;
check.close();
if (verdict !== 'ok') {
  console.error('The backup copy did not pass the integrity check: ' + verdict);
  process.exit(1);
}

if (fs.existsSync(cfg.UPLOAD_DIR))
  fs.cpSync(cfg.UPLOAD_DIR, path.join(folder, 'uploads'), { recursive: true });
console.log('Backup written to ' + folder);
console.log('  database: ok (' + rows + ' customers, ' + orders + ' orders)');
console.log('  Keep a copy somewhere else too, for example a USB drive or cloud storage.');
