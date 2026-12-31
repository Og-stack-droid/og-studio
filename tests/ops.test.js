'use strict';
// The owner's tools: the sales report, backups (download, second copy, restore) and the legal pages.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const H = require('./helpers');
const { Client, db, cfg } = H;
const jobs = require('../lib/jobs');

let admin;
before(async () => {
  await H.start();
  admin = await H.adminLogin();
});
after(async () => {
  await H.stop();
});

const mkOrder = (userId, code, total, status, at, items) => {
  const o = db.run(
    `INSERT INTO orders(code,user_id,email,name,phone,address,subtotal,total,payment_method,payment_status,status,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    code,
    userId,
    'r@example.com',
    'R',
    '0803',
    'x',
    total,
    total,
    'cod',
    status === 'delivered' ? 'paid' : 'unpaid',
    status,
    at,
    at
  );
  for (const [name, price, qty] of items)
    db.run(
      'INSERT INTO order_items(order_id,name,unit_price,qty) VALUES(?,?,?,?)',
      o.lastInsertRowid,
      name,
      price,
      qty
    );
};

describe('Sales report', () => {
  it('adds up the right orders, ignores cancelled ones, and compares with the period before', async () => {
    const u = await H.newUser();
    const now = Date.now();
    const day = 864e5;
    mkOrder(u.id, 'R-1', 500000, 'delivered', now - 1 * day, [['Void Hoodie', 250000, 2]]);
    mkOrder(u.id, 'R-2', 300000, 'pending', now - 2 * day, [['Void Tee', 300000, 1]]);
    mkOrder(u.id, 'R-3', 900000, 'cancelled', now - 2 * day, [['Void Tee', 900000, 1]]);
    mkOrder(u.id, 'R-4', 100000, 'delivered', now - 40 * day, [['Old Cap', 100000, 1]]);
    const r = await admin.get('/api/admin/report?days=30');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.revenue, 800000);
    assert.equal(r.json.orders, 2);
    assert.equal(r.json.avgOrder, 400000);
    assert.equal(r.json.itemsSold, 3);
    assert.equal(r.json.collected, 500000, 'only the delivered (paid) order is money received');
    assert.equal(r.json.previous.revenue, 100000);
    assert.equal(r.json.topProducts[0].name, 'Void Hoodie');
    assert.equal(r.json.series.length, 30);
    assert.equal(
      r.json.series.reduce((a, d) => a + d.revenue, 0),
      800000
    );
    assert.ok(r.json.statuses.some((s) => s.status === 'cancelled'));
    assert.equal((await admin.get('/api/admin/report?days=7')).json.series.length, 7);
    assert.equal((await admin.get('/api/admin/report?days=365')).json.series.length, 53);
    assert.equal(
      (await admin.get('/api/admin/report?days=abc')).json.days,
      30,
      'odd input falls back to 30'
    );
  });

  it('is closed to visitors and to staff, open to managers', async () => {
    assert.equal((await new Client().get('/api/admin/report')).status, 401);
    const make = async (username, role) => {
      await admin.post('/api/admin/staff', { username, role, password: 'Another-Str0ng-Pass!' });
      const c = new Client();
      await c.post('/api/admin/login', { username, password: 'Another-Str0ng-Pass!' });
      return c;
    };
    assert.equal((await (await make('repstaff', 'staff')).get('/api/admin/report')).status, 403);
    assert.equal((await (await make('repmgr', 'manager')).get('/api/admin/report')).status, 200);
  });
});

describe('Backups', () => {
  it('"back up now" makes an extra checked snapshot every time', async () => {
    const a = await admin.post('/api/admin/backups/run', {});
    assert.equal(a.status, 200, a.text);
    const list = await admin.get('/api/admin/backups');
    assert.equal(list.status, 200);
    assert.ok(list.json.files.length >= 1);
    assert.equal(list.json.copy.dir, '');
  });

  it('copies the newest backup and the photos to a second folder, and checks the copy', async () => {
    const to = fs.mkdtempSync(path.join(os.tmpdir(), 'og-second-'));
    fs.mkdirSync(cfg.UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(path.join(cfg.UPLOAD_DIR, 'photo-test.txt'), 'x');
    cfg.BACKUP_COPY_DIR = to;
    try {
      jobs.backup({ fresh: true });
      const st = jobs.copyOut();
      assert.equal(st.ok, true, st.error);
      const dbs = fs.readdirSync(to).filter((f) => jobs.SNAP.test(f));
      assert.ok(dbs.length >= 1);
      const c = new DatabaseSync(path.join(to, dbs[dbs.length - 1]), { readOnly: true });
      assert.ok(c.prepare('SELECT COUNT(*) n FROM users').get().n >= 1);
      c.close();
      assert.ok(fs.existsSync(path.join(to, 'uploads', 'photo-test.txt')));
      // asking again does not duplicate or fail
      assert.equal(jobs.copyOut().ok, true);
      // the folder can never be the store's own data folder
      cfg.BACKUP_COPY_DIR = path.resolve(cfg.DATA_DIR);
      assert.equal(jobs.copyOut().ok, false);
      // a folder that cannot be made is reported, not thrown
      cfg.BACKUP_COPY_DIR = path.join(to, dbs[0], 'nope');
      const bad = jobs.copyOut();
      assert.equal(bad.ok, false);
      assert.ok(bad.error);
    } finally {
      cfg.BACKUP_COPY_DIR = '';
      fs.rmSync(to, { recursive: true, force: true });
      fs.rmSync(path.join(cfg.UPLOAD_DIR, 'photo-test.txt'), { force: true });
    }
  });

  it('download needs the admin password, works once, and gives a database that opens', async () => {
    const bad = await admin.post('/api/admin/backups/download', { password: 'wrong-password-1' });
    assert.equal(bad.status, 403);
    assert.equal((await new Client().post('/api/admin/backups/download', {})).status, 401);
    const ok = await admin.post('/api/admin/backups/download', {
      password: H.cfg.ADMIN_PASSWORD || 'Ogaga2008#',
    });
    assert.equal(ok.status, 200, ok.text);
    const t = ok.json.token;
    assert.match(t, /^[0-9a-f]{48}$/);
    // a wrong or guessed link finds nothing
    const other = await admin.get('/api/admin/backups/file?t=' + t.slice(0, -1) + '0');
    assert.equal(other.status, 404);
    const f = await admin.get('/api/admin/backups/file?t=' + t);
    assert.equal(f.status, 200);
    assert.match(f.headers['content-disposition'], /og-backup-\d{4}-\d{2}-\d{2}\.db\.gz/);
    const file = path.join(os.tmpdir(), 'og-dl-test-' + process.pid + '.db');
    fs.writeFileSync(file, zlib.gunzipSync(f.buf));
    const d = new DatabaseSync(file, { readOnly: true });
    assert.equal(d.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.ok(d.prepare('SELECT COUNT(*) n FROM users').get().n >= 1);
    d.close();
    fs.rmSync(file, { force: true });
    assert.equal(
      (await admin.get('/api/admin/backups/file?t=' + t)).status,
      404,
      'a link works only once'
    );
    assert.ok(db.get("SELECT 1 x FROM audit_log WHERE action='backup_download'"));
  });

  it('managers and staff cannot list, run or download backups', async () => {
    const c = new Client();
    await admin.post('/api/admin/staff', {
      username: 'bkmgr',
      role: 'manager',
      password: 'Another-Str0ng-Pass!',
    });
    await c.post('/api/admin/login', { username: 'bkmgr', password: 'Another-Str0ng-Pass!' });
    for (const [m, p] of [
      ['GET', '/api/admin/backups'],
      ['POST', '/api/admin/backups/run'],
      ['POST', '/api/admin/backups/download'],
    ])
      assert.equal(
        (await c.req(m, p, { json: m === 'POST' ? {} : undefined })).status,
        403,
        m + ' ' + p
      );
  });

  it('restore puts a backup back, keeps the old database, and refuses a bad file', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'og-restore-'));
    const snap = path.join(tmp, 'snap.db');
    const mk = (file, n) => {
      const x = new DatabaseSync(file);
      x.exec('CREATE TABLE users(id INTEGER); CREATE TABLE orders(id INTEGER)');
      for (let i = 0; i < n; i++) x.exec('INSERT INTO users VALUES(' + i + ')');
      x.close();
    };
    mk(snap, 3);
    mk(path.join(tmp, 'og.db'), 1);
    const run = (file) =>
      spawnSync(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', 'scripts/restore.js', file],
        {
          cwd: path.join(__dirname, '..'),
          env: { ...process.env, DATA_DIR: tmp, NODE_ENV: 'test' },
          encoding: 'utf8',
        }
      );
    fs.writeFileSync(path.join(tmp, 'junk.db'), 'not a database at all');
    const bad = run(path.join(tmp, 'junk.db'));
    assert.notEqual(bad.status, 0);
    assert.equal(
      new DatabaseSync(path.join(tmp, 'og.db')).prepare('SELECT COUNT(*) n FROM users').get().n,
      1,
      'bad file changes nothing'
    );
    const good = run(snap);
    assert.equal(good.status, 0, good.stderr + good.stdout);
    const live = new DatabaseSync(path.join(tmp, 'og.db'));
    assert.equal(live.prepare('SELECT COUNT(*) n FROM users').get().n, 3);
    live.close();
    assert.ok(fs.readdirSync(tmp).some((f) => f.startsWith('og-before-restore-')));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('Legal pages', () => {
  it('terms, privacy and returns open for signed-out visitors and are in the shop script', async () => {
    for (const p of ['terms', 'privacy', 'returns']) {
      const r = await new Client().get('/shop/' + p);
      assert.equal(r.status, 200, p);
      assert.match(r.headers['content-type'], /text\/html/);
    }
    const js = fs.readFileSync(path.join(__dirname, '../public/shop/views-c.js'), 'utf8');
    for (const p of ['/terms', '/privacy', '/returns']) assert.ok(js.includes("'" + p + "'"), p);
    const core = fs.readFileSync(path.join(__dirname, '../public/shop/core.js'), 'utf8');
    assert.match(core, /login\|register\|forgot\|reset\|terms\|privacy\|returns/);
  });
});

describe('Email over HTTPS (for hosts that block SMTP)', () => {
  it('sends through the Brevo API with the key in a header, and records failures without leaking the key', async () => {
    const mailer = require('../lib/mailer');
    const realFetch = global.fetch;
    const calls = [];
    cfg.BREVO_API_KEY = 'test-key-123';
    cfg.MAIL_FROM = 'OG Studio <shop@example.com>';
    try {
      global.fetch = async (url, o) => {
        calls.push({ url, o });
        return { ok: true, text: async () => '' };
      };
      assert.equal(mailer.queue('buyer@example.com', 'Code: 123456', 'Your code is 123456'), true);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
      assert.equal(calls[0].o.headers['api-key'], 'test-key-123');
      const sent = JSON.parse(calls[0].o.body);
      assert.deepEqual(sent.sender, { name: 'OG Studio', email: 'shop@example.com' });
      assert.deepEqual(sent.to, [{ email: 'buyer@example.com' }]);
      assert.equal(sent.textContent, 'Your code is 123456');
      assert.equal(db.get("SELECT sent FROM outbox WHERE to_addr='buyer@example.com'").sent, 1);

      global.fetch = async () => ({
        ok: false,
        status: 401,
        text: async () => '{"message":"Key not found"}',
      });
      mailer.queue('other@example.com', 'Code: 654321', 'x');
      await new Promise((r) => setTimeout(r, 50));
      const row = db.get("SELECT sent, error FROM outbox WHERE to_addr='other@example.com'");
      assert.equal(row.sent, 0);
      assert.match(row.error, /Brevo 401/);
      assert.ok(!row.error.includes('test-key-123'));
    } finally {
      global.fetch = realFetch;
      cfg.BREVO_API_KEY = '';
    }
  });
});
