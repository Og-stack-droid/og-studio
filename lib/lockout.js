'use strict';
// Pausing accounts after wrong passwords.
//
// Customers:
//   - 5 wrong passwords in a row lock the account for 15 minutes. The sign-in box is switched off meanwhile.
//   - After a lock ends they get a fresh 5 tries, but the total of wrong passwords keeps counting.
//   - More than 50 wrong passwords in total: the account is locked for 2 days. Every further wrong
//     password adds one more day (never more than 30 days).
//   - A correct sign-in, or a password reset with the emailed code, clears everything.
//   - Anything that still reaches the server during a lock only makes the lock longer
//     (15 minutes, or a day once the long locks have started).
//
// Admins only get the 15-minute locks (never longer than a day), so nobody can lock the owner out of
// the shop for days.
const { run } = require('./db');

const TRIES = 5;
const STEP = 15 * 60e3;
const DAY = 86400e3;
const SHORT_CAP = DAY;
const LONG_AFTER = 50;
const LONG_CAP = 30 * DAY;
const TABLES = new Set(['users', 'admins']);

function check(table) {
  if (!TABLES.has(table)) throw new Error('bad table');
}
const inLongMode = (table, row) => table === 'users' && (row.fail_total || 0) > LONG_AFTER;

// Is this account locked right now? If so, the attempt makes the lock longer. Returns the time left in ms.
function pausedFor(table, row, now = Date.now()) {
  check(table);
  if (!row || !(row.locked_until > now)) return 0;
  const longMode = inLongMode(table, row);
  const until = Math.min(
    row.locked_until + (longMode ? DAY : STEP),
    now + (longMode ? LONG_CAP : SHORT_CAP)
  );
  run(`UPDATE ${table} SET locked_until=? WHERE id=?`, until, row.id);
  return until - now;
}

// Same check without changing anything, for showing the countdown.
function timeLeft(row, now = Date.now()) {
  return row && row.locked_until > now ? row.locked_until - now : 0;
}

// One wrong password (or wrong two-step code). Returns the new lock in ms, or 0 if there is none yet.
function fail(table, row, now = Date.now()) {
  check(table);
  const cycle = row.locked_until && row.locked_until <= now ? 0 : row.failed_logins;
  const count = cycle + 1;
  const total = (table === 'users' ? row.fail_total || 0 : 0) + 1;
  let until = 0;
  if (table === 'users' && total > LONG_AFTER) {
    const days = 2 + (total - LONG_AFTER - 1);
    until = now + Math.min(days * DAY, LONG_CAP);
  } else if (count >= TRIES) {
    until = now + STEP;
  }
  if (table === 'users')
    run(
      'UPDATE users SET failed_logins=?, fail_total=?, locked_until=? WHERE id=?',
      count,
      total,
      until,
      row.id
    );
  else run('UPDATE admins SET failed_logins=?, locked_until=? WHERE id=?', count, until, row.id);
  return until ? until - now : 0;
}

function words(ms) {
  if (ms >= 36 * 3600e3) {
    const d = Math.ceil(ms / DAY);
    return d === 1 ? '1 day' : `${d} days`;
  }
  if (ms >= 90 * 60e3) {
    const h = Math.ceil(ms / 3600e3);
    return `${h} hours`;
  }
  const m = Math.max(1, Math.ceil(ms / 60e3));
  return m === 1 ? '1 minute' : `${m} minutes`;
}

function message(ms, table = 'users') {
  const long = ms >= DAY && table === 'users';
  return (
    `Too many wrong passwords. This account is locked for ${words(ms)}.` +
    (long
      ? ' You can unlock it sooner by choosing "Forgot password" and using the code we email you.'
      : ' You cannot try again until the time is up.')
  );
}

module.exports = {
  pausedFor,
  timeLeft,
  fail,
  message,
  words,
  TRIES,
  STEP,
  DAY,
  LONG_AFTER,
  LONG_CAP,
};
