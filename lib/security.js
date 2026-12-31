'use strict';
const crypto = require('crypto');
const { promisify } = require('util');
const cfg = require('./config');

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64, SCRYPT);
  return `scrypt$15$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(pw, stored) {
  try {
    const [alg, n, r, p, s, h] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const want = Buffer.from(h, 'base64');
    const got = await scrypt(pw, Buffer.from(s, 'base64'), want.length, {
      N: 1 << +n,
      r: +r,
      p: +p,
      maxmem: SCRYPT.maxmem,
    });
    return crypto.timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

// Used to burn the same CPU time when an account does not exist (blocks user enumeration by timing).
let DUMMY = null;
async function dummyVerify(pw) {
  if (!DUMMY) DUMMY = await hashPassword('dummy-password-for-timing');
  await verifyPassword(pw, DUMMY);
}

const COMMON = new Set([
  'password',
  'password1',
  'password123',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty123',
  'qwertyuiop',
  'iloveyou',
  'admin123',
  'welcome1',
  'letmein123',
  'abc12345',
  '11111111',
  '00000000',
  'ogstudio1',
  'ogstudio123',
]);
function passwordProblem(pw, email = '') {
  if (typeof pw !== 'string') return 'Password is required';
  if (pw.length < 8) return 'Password must be at least 8 characters';
  if (pw.length > 128) return 'Password must be at most 128 characters';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw))
    return 'Password needs at least one letter and one number';
  if (COMMON.has(pw.toLowerCase())) return 'That password is too common';
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 4 && pw.toLowerCase().includes(local))
    return 'Password must not contain your email name';
  return null;
}

const token = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function safeEqual(a, b) {
  const A = Buffer.from(String(a)),
    B = Buffer.from(String(b));
  if (A.length !== B.length) {
    crypto.timingSafeEqual(A, A);
    return false;
  }
  return crypto.timingSafeEqual(A, B);
}
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function code(len, prefix = '') {
  const b = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += CROCKFORD[b[i] % 32];
  return prefix + s;
}

// Rate limiting (fixed window, in memory; resets on restart which is fine for abuse control)
const buckets = new Map();
function hit(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset <= now) {
    b = { n: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  b.n++;
  return {
    ok: b.n <= max,
    remaining: Math.max(0, max - b.n),
    retryAfter: Math.ceil((b.reset - now) / 1000),
  };
}
function peek(key) {
  const b = buckets.get(key);
  return b && b.reset > Date.now() ? b.n : 0;
}
function clearKey(key) {
  buckets.delete(key);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
}, 60000).unref();

// Encryption at rest for small secrets (TOTP seeds). AES-256-GCM, key derived from SECRET.
const KEY = crypto.hkdfSync(
  'sha256',
  Buffer.from(cfg.SECRET),
  Buffer.alloc(0),
  'og-studio/seal/v1',
  32
);
function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(KEY), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function unseal(blob) {
  const b = Buffer.from(blob, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(KEY), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// TOTP (RFC 6238), compatible with Google Authenticator / Authy / 1Password
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32enc(buf) {
  let bits = 0,
    val = 0,
    out = '';
  for (const byte of buf) {
    val = (val << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32dec(str) {
  let bits = 0,
    val = 0;
  const out = [];
  for (const ch of str.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    val = (val << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
function hotp(secret, counter) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', secret).update(b).digest();
  const o = h[19] & 15;
  const n = (((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6;
  return String(n).padStart(6, '0');
}
function newTotpSecret() {
  return b32enc(crypto.randomBytes(20));
}
// returns the matched time-step counter (> lastCounter) or 0
function totpVerify(secretB32, codeStr, lastCounter = 0, now = Date.now()) {
  if (!/^\d{6}$/.test(String(codeStr))) return 0;
  const secret = b32dec(secretB32);
  const step = Math.floor(now / 30000);
  for (const w of [0, -1, 1]) {
    const c = step + w;
    if (c <= lastCounter) continue;
    if (safeEqual(hotp(secret, c), codeStr)) return c;
  }
  return 0;
}
const totpUri = (secret, user, issuer = 'OG Studio') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(user)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;

// CSV cells beginning with = + - @ are executed as formulas by spreadsheet apps ("CSV injection")
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const toCsv = (rows, cols) =>
  [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') +
  '\r\n';

module.exports = {
  hashPassword,
  verifyPassword,
  dummyVerify,
  passwordProblem,
  token,
  sha256,
  safeEqual,
  code,
  hit,
  peek,
  clearKey,
  seal,
  unseal,
  newTotpSecret,
  totpVerify,
  totpUri,
  hotp,
  b32dec,
  toCsv,
  csvCell,
};
