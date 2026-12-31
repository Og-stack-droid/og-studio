'use strict';
// Every request goes through here: find the route, apply the rate limits, check the origin and the CSRF token, check who is signed in, read the body, then call the handler.
const cfg = require('./config');
const sec = require('./security');
const auth = require('./auth');
const { err, HttpError, readBody, parseJson, sendJson, getIp } = require('./http');

class Router {
  constructor() {
    this.routes = [];
  }
  add(method, pattern, opts, handler) {
    if (typeof opts === 'function') {
      handler = opts;
      opts = {};
    }
    this.routes.push({ method, segs: pattern.split('/').filter(Boolean), opts, handler });
  }
  get(p, o, h) {
    this.add('GET', p, o, h);
  }
  post(p, o, h) {
    this.add('POST', p, o, h);
  }
  put(p, o, h) {
    this.add('PUT', p, o, h);
  }
  patch(p, o, h) {
    this.add('PATCH', p, o, h);
  }
  delete(p, o, h) {
    this.add('DELETE', p, o, h);
  }
  match(method, pathname) {
    const parts = pathname.split('/').filter(Boolean);
    let pathHit = false;
    for (const r of this.routes) {
      if (r.segs.length !== parts.length) continue;
      const params = Object.create(null);
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        if (r.segs[i][0] === ':') {
          let v = parts[i];
          try {
            v = decodeURIComponent(v);
          } catch {
            ok = false;
            break;
          }
          if (v.length > 120) {
            ok = false;
            break;
          }
          params[r.segs[i].slice(1)] = v;
        } else if (r.segs[i] !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      pathHit = true;
      if (r.method === method || (method === 'HEAD' && r.method === 'GET'))
        return { route: r, params };
    }
    return { route: null, pathHit };
  }
}
const router = new Router();

function sameOrigin(req) {
  const host = req.headers.host;
  const sfs = req.headers['sec-fetch-site'];
  if (sfs && !['same-origin', 'none'].includes(sfs)) return false;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (origin === 'null') return false;
    let o;
    try {
      o = new URL(origin);
    } catch {
      return false;
    }
    if (o.host !== host) return false;
  } else {
    // No Origin: only acceptable for non-browser clients; browsers always send Origin on cross-site POST.
    const ref = req.headers.referer;
    if (ref) {
      try {
        if (new URL(ref).host !== host) return false;
      } catch {
        return false;
      }
    }
  }
  return true;
}

const qs = (url) => {
  const o = Object.create(null);
  for (const [k, v] of url.searchParams) if (!(k in o)) o[k] = String(v).slice(0, 200);
  return o;
};

async function handle(req, res, url) {
  const ip = getIp(req);
  const method = req.method;
  if (method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET, POST, PUT, PATCH, DELETE', 'Cache-Control': 'no-store' });
    return res.end();
  }
  const { route, params, pathHit } = router.match(method, url.pathname);
  if (!route)
    throw pathHit
      ? err(405, 'method_not_allowed', 'Method not allowed')
      : err(404, 'not_found', 'Not found');
  const opts = route.opts;

  const g = sec.hit('api:' + ip, 400, 60000);
  if (!g.ok) {
    require('./monitor').event('rate_limited', 'global limit ' + ip);
    throw err(429, 'rate_limited', 'Too many requests. Slow down.', { retryAfter: g.retryAfter });
  }
  if (opts.limit) {
    const l = sec.hit(`${opts.limit.name}:${ip}`, opts.limit.max, opts.limit.windowMs);
    if (!l.ok) {
      require('./monitor').event('rate_limited', `${opts.limit.name} ${ip}`);
      throw err(429, 'rate_limited', 'Too many attempts. Please try again later.', {
        retryAfter: l.retryAfter,
      });
    }
  }

  const mutating = method !== 'GET' && method !== 'HEAD';
  if (mutating && !opts.webhook && !sameOrigin(req))
    throw err(403, 'bad_origin', 'Cross-origin request blocked');

  const ctx = {
    req,
    res,
    ip,
    url,
    params,
    query: qs(url),
    body: {},
    raw: null,
    user: null,
    admin: null,
    session: null,
    status: 200,
    cookies: [],
  };
  const kind = opts.admin || opts.adminLogin ? 'admin' : 'user';
  const s = opts.noSession ? null : auth.loadSession(req, kind);
  if (s) {
    ctx.session = s.session;
    if (kind === 'admin') ctx.admin = s.subject;
    else ctx.user = s.subject;
  }
  if ((opts.admin || opts.user) && !s) throw err(401, 'unauthorized', 'Please sign in');
  // Until the email address is confirmed, an account can only confirm it (or sign out).
  if (opts.user && !ctx.user.email_verified && !opts.unverifiedOk)
    throw err(403, 'unverified', 'Please confirm your email address first.');
  if (opts.admin && !require('./roles').allowed(ctx.admin.role, method, url.pathname))
    throw err(403, 'forbidden', 'Your role does not allow that action');

  if (mutating) {
    if (!opts.webhook && req.headers['x-og-client'] !== '1')
      throw err(403, 'csrf', 'Missing client header');
    if (!opts.webhook && s && !sec.safeEqual(req.headers['x-csrf-token'] || '', s.session.csrf)) {
      // Authenticated routes demand a valid token. Public routes just treat a tokenless call as an anonymous guest.
      if (opts.user || opts.admin) throw err(403, 'csrf', 'Invalid CSRF token');
      ctx.user = null;
      ctx.session = null;
    }
    if (opts.raw) {
      const ct = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      ctx.contentType = ct;
      ctx.raw = await readBody(req, opts.maxBytes || cfg.MAX_UPLOAD_BYTES);
    } else {
      const ct = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const buf = await readBody(
        req,
        opts.maxBytes || (opts.admin ? cfg.MAX_ADMIN_JSON_BYTES : cfg.MAX_JSON_BYTES)
      );
      if (buf.length && ct !== 'application/json')
        throw err(415, 'unsupported_media_type', 'Content-Type must be application/json');
      ctx.body = parseJson(buf);
    }
  }

  const out = await route.handler(ctx);
  if (ctx.cookies.length) res.setHeader('Set-Cookie', ctx.cookies);
  if (out && out.__raw) {
    res.writeHead(200, {
      'Content-Type': out.type,
      'Content-Disposition': `attachment; filename="${out.filename}"`,
      'Content-Length': Buffer.byteLength(out.body),
      'Cache-Control': 'no-store',
    });
    return res.end(out.body);
  }
  sendJson(res, ctx.status, out === undefined ? { ok: true } : out, ctx.headers || {});
}

function errorBody(e) {
  if (e instanceof HttpError) {
    const body = { error: e.code, message: e.message };
    if (e.extra) Object.assign(body, e.extra);
    return { status: e.status, body };
  }
  return null;
}

module.exports = { router, handle, errorBody };
