'use strict';
// Six-digit codes sent by email: confirming a new account and resetting a forgotten password.
//   - A code works for one purpose, for one customer, once.
//   - It runs out after 15 minutes (confirm) or 10 minutes (reset).
//   - Five wrong guesses cancel it, so a stranger cannot try all million numbers.
//   - Asking for a new code cancels the old one, and you can only ask once a minute.
//   - The database keeps a keyed hash of the code, never the code itself.
const crypto = require('crypto');
const cfg = require('./config');
const sec = require('./security');
const { get, run } = require('./db');
const mailer = require('./mailer');
const notify = require('./notify');
const settings = require('./settings');
const { err } = require('./http');

const MAX_TRIES = 5;
const COOLDOWN = 60e3;
const KINDS = {
  verify: {
    ttl: 15 * 60e3,
    subject: 'Your confirmation code',
    line: 'Use this code to confirm your email address.',
  },
  reset: {
    ttl: 10 * 60e3,
    subject: 'Your password reset code',
    line: 'Use this code to reset your password.',
  },
};

const digest = (userId, kind, code) =>
  crypto.createHmac('sha256', cfg.SECRET).update(`${kind}:${userId}:${code}`).digest('hex');

// Makes a fresh code and emails it. Verification codes also use configured phone channels.
// Returns false (and sends nothing) if one went out under a minute ago.
async function send(user, kind, opts = {}) {
  const k = KINDS[kind];
  if (!k) throw new Error('unknown kind');
  const now = Date.now();
  const last = get(
    'SELECT created_at FROM auth_codes WHERE user_id=? AND kind=? ORDER BY id DESC LIMIT 1',
    user.id,
    kind
  );
  if (last && now - last.created_at < COOLDOWN) {
    if (opts.strict)
      throw err(429, 'too_soon', 'Please wait a minute before asking for another code.', {
        retryAfter: Math.ceil((COOLDOWN - (now - last.created_at)) / 1000),
      });
    return false;
  }
  run('UPDATE auth_codes SET used=1 WHERE user_id=? AND kind=? AND used=0', user.id, kind);
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  run(
    'INSERT INTO auth_codes(user_id,kind,hash,expires_at,created_at) VALUES (?,?,?,?,?)',
    user.id,
    kind,
    digest(user.id, kind, code),
    now + k.ttl,
    now
  );
  const store = settings.getAll().store_name;
  mailer.queue(
    user.email,
    `${k.subject}: ${code}`,
    `${k.line}\n\n    ${code}\n\nThis code works for ${k.ttl / 60e3} minutes. ` +
      `Never share it with anyone. ${store} will never ask you for it.\n\n` +
      'If you did not ask for this, you can ignore this email.'
  );
  if (kind === 'verify' && user.phone) {
    await notify.authCode(
      user.phone,
      `${store} verification code: ${code}. It expires in 15 minutes. Never share this code.`
    );
  }
  // While you are testing on your own computer there is no mail server yet, so show the code here.
  if (!cfg.SMTP_URL && !cfg.BREVO_API_KEY && !['production', 'test'].includes(process.env.NODE_ENV))
    console.log(
      `  [mail] ${kind} code for ${user.email}: ${code}  (shown only because no email service is set)`
    );
  return true;
}

// Is this the right code? A wrong one uses up one of the five tries.
function check(userId, kind, input) {
  const now = Date.now();
  const row = get(
    'SELECT * FROM auth_codes WHERE user_id=? AND kind=? AND used=0 AND expires_at>? ORDER BY id DESC LIMIT 1',
    userId,
    kind,
    now
  );
  if (!row) return false;
  const typed = String(input == null ? '' : input).replace(/\s+/g, '');
  const good = /^\d{6}$/.test(typed) && sec.safeEqual(digest(userId, kind, typed), row.hash);
  if (good) {
    run('UPDATE auth_codes SET used=1 WHERE id=?', row.id);
    return true;
  }
  const tries = row.tries + 1;
  run(
    'UPDATE auth_codes SET tries=?, used=? WHERE id=?',
    tries,
    tries >= MAX_TRIES ? 1 : 0,
    row.id
  );
  return false;
}

function cancelAll(userId) {
  run('UPDATE auth_codes SET used=1 WHERE user_id=? AND used=0', userId);
}

module.exports = { send, check, cancelAll, MAX_TRIES, COOLDOWN };
