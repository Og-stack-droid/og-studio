'use strict';
const cfg = require('./config');

class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
const err = (status, code, message, extra) => new HttpError(status, code, message, extra);

function normIp(ip) {
  ip = String(ip || '').replace(/^::ffff:/, '');
  return ip.slice(0, 64) || '0.0.0.0';
}
function getIp(req) {
  const remote = normIp(req.socket && req.socket.remoteAddress);
  if (!cfg.TRUST_PROXY) return remote;
  const xff = String(req.headers['x-forwarded-for'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // trust only the last N proxies we operate; everything to the left is attacker-controlled
  const idx = xff.length - cfg.TRUST_PROXY;
  return idx >= 0 ? normIp(xff[idx]) : remote;
}
function isHttps(req) {
  if (req.socket && req.socket.encrypted) return true;
  return (
    cfg.TRUST_PROXY > 0 &&
    String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim() === 'https'
  );
}

function parseCookies(h) {
  const out = Object.create(null);
  if (!h || h.length > 4096) return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    let v = part.slice(i + 1).trim();
    try {
      v = decodeURIComponent(v);
    } catch {
      /* keep raw */
    }
    if (!(k in out)) out[k] = v;
  }
  return out;
}
function cookie(name, value, { maxAge, httpOnly = true } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=/; SameSite=Strict`;
  if (httpOnly) c += '; HttpOnly';
  if (cfg.COOKIE_SECURE) c += '; Secure';
  if (maxAge !== undefined) c += `; Max-Age=${Math.floor(maxAge / 1000)}`;
  return c;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = parseInt(req.headers['content-length'] || '0', 10);
    if (declared > limit) return reject(err(413, 'too_large', 'Request body too large'));
    let size = 0;
    const chunks = [];
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        chunks.length = 0;
        return reject(err(413, 'too_large', 'Request body too large'));
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (e) => {
      if (!done) {
        done = true;
        reject(e);
      }
    });
    req.on('aborted', () => {
      if (!done) {
        done = true;
        reject(err(400, 'aborted', 'Request aborted'));
      }
    });
  });
}
function parseJson(buf) {
  if (!buf.length) return {};
  let v;
  try {
    v = JSON.parse(buf.toString('utf8'));
  } catch {
    throw err(400, 'bad_json', 'Malformed JSON');
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v))
    throw err(400, 'bad_json', 'Body must be a JSON object');
  return v;
}

function sendJson(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(res.req && res.req.method === 'HEAD' ? undefined : body);
}

module.exports = {
  HttpError,
  err,
  getIp,
  isHttps,
  parseCookies,
  cookie,
  readBody,
  parseJson,
  sendJson,
};
