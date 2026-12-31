'use strict';
// Five wrong passwords lock an account for 15 minutes. More than 50 wrong passwords in total lock it
// for 2 days, and every further wrong password adds a day.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { Client, db } = H;
const lockout = require('../lib/lockout');

before(async () => {
  await H.start();
});
after(async () => {
  await H.stop();
});

const MIN = 60e3;
const DAY = 86400e3;
const row = (email) =>
  db.get('SELECT failed_logins, fail_total, locked_until FROM users WHERE email=?', email);
const left = (email) => row(email).locked_until - Date.now();
const wrong = (c, email, n = 'nope') =>
  c.post('/api/auth/login', { email, password: 'wrong-' + n });
const near = (a, b) => Math.abs(a - b) < 10e3;

describe('Locking an account after wrong passwords', () => {
  it('four wrong passwords do not lock it, the fifth locks it for 15 minutes', async () => {
    const u = await H.newUser();
    const c = new Client();
    for (let i = 0; i < 4; i++) assert.equal((await wrong(c, u.email, i)).status, 401);
    assert.equal(left(u.email) > 0, false, 'not locked yet');
    const r = await wrong(c, u.email, 5);
    assert.equal(r.status, 429);
    assert.equal(r.json.error, 'locked');
    assert.match(r.json.message, /locked for 15 minutes/);
    assert.ok(near(left(u.email), 15 * MIN));
    assert.ok(r.json.retryAfter > 14 * 60, 'the page gets the seconds left for its countdown');
  });

  it('while it is locked even the right password is refused, and the lock grows by 15 minutes', async () => {
    const u = await H.newUser();
    const c = new Client();
    for (let i = 0; i < 5; i++) await wrong(c, u.email, i);
    const before = left(u.email);
    const r = await c.post('/api/auth/login', { email: u.email, password: H.PW });
    assert.equal(r.status, 429);
    assert.ok(near(left(u.email) - before, 15 * MIN), 'the lock is 15 minutes longer');
    assert.ok(Number(r.headers['retry-after']) > 29 * 60);
  });

  it('when the 15 minutes end the customer gets five fresh tries, and the right password works', async () => {
    const u = await H.newUser();
    const c = new Client();
    for (let i = 0; i < 5; i++) await wrong(c, u.email, i);
    db.run('UPDATE users SET locked_until=? WHERE email=?', Date.now() - 1000, u.email);
    for (let i = 0; i < 4; i++) assert.equal((await wrong(c, u.email, 'b' + i)).status, 401);
    assert.equal((await c.post('/api/auth/login', { email: u.email, password: H.PW })).status, 200);
    assert.deepEqual({ ...row(u.email) }, { failed_logins: 0, fail_total: 0, locked_until: 0 });
  });

  it('the wrong passwords keep adding up across locks: the 51st locks for 2 days', async () => {
    const u = await H.newUser();
    const c = new Client();
    db.run('UPDATE users SET fail_total=49 WHERE email=?', u.email);
    assert.equal((await wrong(c, u.email, 'fifty')).status, 401, '50th: still the normal rule');
    assert.equal(row(u.email).fail_total, 50);
    const r = await wrong(c, u.email, 'fifty-one');
    assert.equal(r.status, 429);
    assert.match(r.json.message, /locked for 2 days/);
    assert.match(r.json.message, /Forgot password/);
    assert.ok(near(left(u.email), 2 * DAY));
  });

  it('every further wrong password adds a day, and a lock never passes 30 days', async () => {
    const u = await H.newUser();
    const c = new Client();
    db.run(
      'UPDATE users SET fail_total=51, failed_logins=1, locked_until=? WHERE email=?',
      Date.now() - 1,
      u.email
    );
    assert.equal((await wrong(c, u.email, 'a')).status, 429);
    assert.ok(near(left(u.email), 3 * DAY), '52nd: 3 days');
    db.run('UPDATE users SET locked_until=? WHERE email=?', Date.now() - 1, u.email);
    assert.equal((await wrong(c, u.email, 'b')).status, 429);
    assert.ok(near(left(u.email), 4 * DAY), '53rd: 4 days');
    // an attempt that reaches the server during a day-long lock adds a day too
    await wrong(c, u.email, 'c');
    assert.ok(near(left(u.email), 5 * DAY));
    db.run(
      'UPDATE users SET fail_total=400, locked_until=? WHERE email=?',
      Date.now() - 1,
      u.email
    );
    await wrong(c, u.email, 'd');
    assert.ok(left(u.email) <= 30 * DAY + 10e3);
  });

  it('resetting the password with the emailed code unlocks even a 2-day lock', async () => {
    const u = await H.newUser();
    const c = new Client();
    db.run(
      'UPDATE users SET fail_total=60, failed_logins=3, locked_until=? WHERE email=?',
      Date.now() + 2 * DAY,
      u.email
    );
    assert.equal((await c.post('/api/auth/login', { email: u.email, password: H.PW })).status, 429);
    await c.post('/api/auth/forgot', { email: u.email });
    const mail = db.get('SELECT body FROM outbox WHERE to_addr=? ORDER BY id DESC', u.email);
    const code = mail.body.match(/\b(\d{6})\b/)[1];
    const v = await c.post('/api/auth/forgot/verify', { email: u.email, code });
    assert.equal(v.status, 200);
    const done = await c.post('/api/auth/reset', {
      ticket: v.json.ticket,
      password: 'Fresh-Start-Pass7',
    });
    assert.equal(done.status, 200);
    assert.deepEqual({ ...row(u.email) }, { failed_logins: 0, fail_total: 0, locked_until: 0 });
    assert.equal(
      (await c.post('/api/auth/login', { email: u.email, password: 'Fresh-Start-Pass7' })).status,
      200
    );
  });

  it('a successful sign-in resets every counter', async () => {
    const u = await H.newUser();
    const c = new Client();
    for (let i = 0; i < 3; i++) await wrong(c, u.email, i);
    assert.equal((await c.post('/api/auth/login', { email: u.email, password: H.PW })).status, 200);
    assert.deepEqual({ ...row(u.email) }, { failed_logins: 0, fail_total: 0, locked_until: 0 });
  });

  it('admin accounts are never locked for more than a day, so the owner cannot be locked out for days', () => {
    const a = db.get('SELECT id FROM admins LIMIT 1');
    const ms = lockout.fail('admins', {
      id: a.id,
      failed_logins: 4,
      fail_total: 900,
      locked_until: 0,
    });
    assert.ok(ms > 0 && ms <= 15 * MIN + 10e3);
    const more = lockout.pausedFor('admins', {
      id: a.id,
      locked_until: Date.now() + 23.9 * 3600e3,
    });
    assert.ok(more <= DAY);
    H.resetAdmin();
  });

  it('unknown emails behave the same as far as the status code goes and nothing is created', async () => {
    const c = new Client();
    const r = await wrong(c, 'ghost-nobody@example.com');
    assert.equal(r.status, 401);
    assert.equal(
      db.get('SELECT 1 x FROM users WHERE email=?', 'ghost-nobody@example.com'),
      undefined
    );
  });
});

describe('Unlocking from the admin', () => {
  it('the owner can lift a 2-day lock, and a signed-out visitor cannot', async () => {
    const u = await H.newUser();
    db.run('UPDATE users SET fail_total=60, locked_until=? WHERE id=?', Date.now() + 2 * DAY, u.id);
    const url = '/api/admin/users/' + u.id + '/unlock';
    assert.equal((await new Client().post(url, {})).status, 401);
    const admin = await H.adminLogin();
    assert.equal((await admin.post(url, {})).status, 200);
    const r = row(u.email);
    assert.deepEqual([r.failed_logins, r.fail_total, r.locked_until], [0, 0, 0]);
    const login = await new Client().post('/api/auth/login', {
      email: u.email,
      password: H.PW,
    });
    assert.equal(login.status, 200);
    const detail = await admin.get('/api/admin/users/' + u.id);
    assert.equal(detail.json.locked_until, 0);
  });
});

describe('Forgot password: who gets a code', () => {
  it('an email with no account is told to create one, and nothing is sent', async () => {
    const before = db.get('SELECT COUNT(*) n FROM outbox').n;
    const r = await new Client().post('/api/auth/forgot', { email: 'nobody-here@example.com' });
    assert.equal(r.status, 404);
    assert.equal(r.json.message, 'Please create an account');
    assert.equal(db.get('SELECT COUNT(*) n FROM outbox').n, before);
  });
  it('an existing account gets a 6-digit code by email', async () => {
    const u = await H.newUser();
    const r = await new Client().post('/api/auth/forgot', { email: u.email });
    assert.equal(r.status, 200);
    const m = db.get(
      'SELECT subject, to_addr FROM outbox WHERE to_addr=? ORDER BY id DESC LIMIT 1',
      u.email
    );
    assert.match(m.subject, /: \d{6}$/);
  });
});
