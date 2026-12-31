'use strict';
// One-time recovery codes for customers and admins who turn on two-step sign-in and then lose their phone. Only a hash of each code is kept.
const crypto = require('crypto');
const { get, run } = require('./db');
const sec = require('./security');
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[\s-]/g, '');
const looksLikeRecovery = (s) => /^[a-z0-9]{10}$/.test(norm(s));
function generate(table, id, n = 10) {
  if (!['users', 'admins'].includes(table)) throw new Error('bad table');
  const codes = [];
  for (let i = 0; i < n; i++) {
    let c = '';
    const b = crypto.randomBytes(10);
    for (let k = 0; k < 10; k++) c += ALPHA[b[k] % ALPHA.length];
    codes.push(c.slice(0, 5) + '-' + c.slice(5));
  }
  run(
    `UPDATE ${table} SET recovery_codes=? WHERE id=?`,
    JSON.stringify(codes.map((c) => sec.sha256(norm(c)))),
    id
  );
  return codes;
}
function remaining(row) {
  try {
    return JSON.parse(row.recovery_codes || '[]').length;
  } catch {
    return 0;
  }
}
// Second factor check: authenticator code OR an unused recovery code (which is then burned).
function verifySecond(table, row, input) {
  if (!['users', 'admins'].includes(table)) throw new Error('bad table');
  const code = String(input || '').replace(/\s/g, '');
  if (/^\d{6}$/.test(code)) {
    const counter = sec.totpVerify(sec.unseal(row.totp_secret), code, row.totp_last);
    if (!counter) return { ok: false };
    run(`UPDATE ${table} SET totp_last=? WHERE id=?`, counter, row.id);
    return { ok: true, method: 'app' };
  }
  if (!looksLikeRecovery(code)) return { ok: false };
  const h = sec.sha256(norm(code));
  let list = [];
  try {
    list = JSON.parse(row.recovery_codes || '[]');
  } catch {
    /* */
  }
  const i = list.indexOf(h);
  if (i < 0) return { ok: false };
  list.splice(i, 1);
  run(`UPDATE ${table} SET recovery_codes=? WHERE id=?`, JSON.stringify(list), row.id);
  return { ok: true, method: 'recovery', left: list.length };
}
module.exports = { generate, verifySecond, remaining };
