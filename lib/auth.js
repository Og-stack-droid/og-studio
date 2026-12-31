'use strict';
const cfg = require('./config');
const { get, run, all } = require('./db');
const sec = require('./security');
const { parseCookies, cookie } = require('./http');

const COOKIE = { user: cfg.COOKIE_PREFIX + 'og_session', admin: cfg.COOKIE_PREFIX + 'og_admin' };
const TOKEN_RE = /^[A-Za-z0-9_-]{30,80}$/;
const uaHash = (req) => sec.sha256(String(req.headers['user-agent'] || '')).slice(0, 24);

function createSession(kind, subjectId, req, ip) {
  const tok = sec.token(32);
  const now = Date.now();
  const life = kind === 'admin' ? cfg.ADMIN_SESSION_MS : cfg.USER_SESSION_MS;
  const csrf = sec.token(24);
  run(
    'INSERT INTO sessions(id,kind,subject_id,csrf,ua,ip,created_at,last_seen,expires_at) VALUES (?,?,?,?,?,?,?,?,?)',
    sec.sha256(tok),
    kind,
    subjectId,
    csrf,
    uaHash(req),
    ip,
    now,
    now,
    now + life
  );
  return { token: tok, csrf, setCookie: cookie(COOKIE[kind], tok, { maxAge: life }) };
}

function currentToken(req, kind) {
  const t = parseCookies(req.headers.cookie)[COOKIE[kind]];
  return typeof t === 'string' && TOKEN_RE.test(t) ? t : null;
}

// Returns { session, subject } or null. Expired / idle / banned / UA-mismatched sessions are destroyed.
function loadSession(req, kind) {
  const tok = currentToken(req, kind);
  if (!tok) return null;
  const id = sec.sha256(tok);
  const s = get('SELECT * FROM sessions WHERE id=? AND kind=?', id, kind);
  if (!s) return null;
  const now = Date.now();
  const idle = kind === 'admin' ? cfg.ADMIN_IDLE_MS : cfg.USER_IDLE_MS;
  if (
    s.expires_at <= now ||
    now - s.last_seen > idle ||
    (kind === 'admin' && s.ua !== uaHash(req))
  ) {
    run('DELETE FROM sessions WHERE id=?', id);
    return null;
  }
  const subject =
    kind === 'admin'
      ? get('SELECT id, username, role, totp_enabled FROM admins WHERE id=?', s.subject_id)
      : get(
          'SELECT id, email, name, phone, points, status, referral_code, address, created_at, email_verified, totp_enabled FROM users WHERE id=?',
          s.subject_id
        );
  if (!subject || (kind === 'user' && subject.status !== 'active')) {
    run('DELETE FROM sessions WHERE id=?', id);
    return null;
  }
  if (now - s.last_seen > 60000) run('UPDATE sessions SET last_seen=? WHERE id=?', now, id);
  return { session: s, subject };
}

function destroyCurrent(req, kind) {
  const tok = currentToken(req, kind);
  if (tok) run('DELETE FROM sessions WHERE id=?', sec.sha256(tok));
  return cookie(COOKIE[kind], '', { maxAge: 0 });
}
const destroyAll = (kind, subjectId) =>
  run('DELETE FROM sessions WHERE kind=? AND subject_id=?', kind, subjectId);
const clearCookie = (kind) => cookie(COOKIE[kind], '', { maxAge: 0 });

setInterval(() => {
  try {
    run('DELETE FROM sessions WHERE expires_at<?', Date.now());
    run('DELETE FROM reset_tokens WHERE expires_at<?', Date.now());
  } catch {
    /* ignore */
  }
}, 10 * 60e3).unref();

module.exports = {
  COOKIE,
  createSession,
  loadSession,
  destroyCurrent,
  destroyAll,
  clearCookie,
  currentToken,
  all,
};
