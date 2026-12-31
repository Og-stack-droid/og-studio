'use strict';
// Starts the store. Checks the Node version and the port first so problems show up as plain messages.
{
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 13)) {
    console.error(
      `\n  OG Studio needs Node.js 22.13 or newer. You have ${process.versions.node}.\n  Download the LTS version from https://nodejs.org, then run "npm start" again.\n`
    );
    process.exit(1);
  }
}
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const cfg = require('./lib/config');
const { getIp, isHttps } = require('./lib/http');
const { handle, router, errorBody } = require('./lib/api');
const { audit } = require('./lib/db');
require('./routes/shop')(router);
require('./routes/admin')(router);
require('./routes/extra')(router);
require('./routes/pay')(router);
require('./routes/admin2')(router);
require('./lib/seed').run();
require('./lib/shipping').seed();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};
const COMPRESSIBLE = new Set([
  '.html',
  '.css',
  '.js',
  '.json',
  '.webmanifest',
  '.svg',
  '.txt',
  '.xml',
]);

// Strict CSP: only same-origin scripts/styles/images/fonts. No inline script, no eval, no third parties.
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  ...(cfg.COOKIE_SECURE ? ['upgrade-insecure-requests'] : []),
].join('; ');

function secHeaders(res, req) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()'
  );
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  if (cfg.COOKIE_SECURE)
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  res.removeHeader('X-Powered-By');
}

function plain(res, status, text, extra = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(res.req && res.req.method === 'HEAD' ? undefined : text);
}

// Resolve a URL path to a file strictly inside `root`. Rejects traversal, dotfiles, NUL, symlink escapes.
function resolveSafe(root, rel) {
  if (rel.includes('\0') || rel.includes('\\')) return null;
  const segs = rel.split('/').filter(Boolean);
  if (segs.some((s) => s === '..' || s === '.' || s.startsWith('.'))) return null;
  const full = path.resolve(root, ...segs);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  try {
    const real = fs.realpathSync(full);
    if (real !== root && !real.startsWith(fs.realpathSync(root) + path.sep)) return null;
    return real;
  } catch {
    return null;
  }
}

const etagCache = new Map();
function sendFile(
  req,
  res,
  file,
  { cache = 'public, max-age=300', immutable = false, extra = {}, status = 200 } = {}
) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return plain(res, 404, 'Not found');
  }
  if (!st.isFile()) return plain(res, 404, 'Not found');
  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext];
  if (!type) return plain(res, 404, 'Not found');
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': type,
    ETag: etag,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : cache,
    Vary: 'Accept-Encoding',
    ...extra,
  };
  if (status === 200 && req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const wantsGzip =
    COMPRESSIBLE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && st.size > 800;
  if (req.method === 'HEAD') {
    res.writeHead(status, headers);
    return res.end();
  }
  if (wantsGzip && st.size < 2e6) {
    const key = file + etag;
    let gz = etagCache.get(key);
    if (!gz) {
      gz = zlib.gzipSync(fs.readFileSync(file), { level: 9 });
      etagCache.set(key, gz);
      if (etagCache.size > 200) etagCache.delete(etagCache.keys().next().value);
    }
    res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
    return res.end(gz);
  }
  res.writeHead(status, { ...headers, 'Content-Length': st.size });
  fs.createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res);
}

const PAGE = (...p) => path.join(cfg.PUBLIC, ...p);
const NOCACHE = 'no-cache';

function route(req, res) {
  const method = req.method;
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method))
    return plain(res, 405, 'Method not allowed', { Allow: 'GET, HEAD, POST, PUT, PATCH, DELETE' });
  if (req.url.length > 2048) return plain(res, 414, 'URI too long');
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return plain(res, 400, 'Bad request');
  }
  let pathname = url.pathname;
  if (/%2e|%2f|%5c|%00/i.test(req.url.split('?')[0])) return plain(res, 400, 'Bad request'); // encoded traversal tricks
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);

  if (pathname.startsWith('/api/')) {
    return handle(req, res, url).catch((e) => fail(req, res, e));
  }
  if (method !== 'GET' && method !== 'HEAD')
    return plain(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });

  // Hidden admin: only reachable at the secret path. /admin and friends do not exist publicly.
  if (pathname === cfg.ADMIN_PATH) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    return sendFile(req, res, PAGE('admin', 'index.html'), { cache: 'no-store' });
  }
  if (pathname.startsWith('/_a/')) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const f = resolveSafe(PAGE('admin'), pathname.slice(4));
    return f && !f.endsWith('index.html')
      ? sendFile(req, res, f, { cache: NOCACHE })
      : plain(res, 404, 'Not found');
  }

  if (pathname === '/') return sendFile(req, res, PAGE('index.html'), { cache: NOCACHE });
  if (pathname === '/shop' || pathname.startsWith('/shop/')) {
    const sub = pathname.slice(5);
    if (/\.[a-z0-9]{1,12}$/i.test(sub)) {
      // static asset of the shop app
      const f = resolveSafe(PAGE('shop'), sub);
      if (!f) return plain(res, 404, 'Not found');
      const extra =
        sub === '/sw.js' ? { 'Service-Worker-Allowed': '/shop/', 'Cache-Control': 'no-cache' } : {};
      return sendFile(req, res, f, { cache: NOCACHE, extra });
    }
    // SPA fallback, but only for real storefront routes; anything else is a true 404 (the shell still renders "page not found").
    const known =
      /^(|\/products|\/product\/[a-z0-9-]{1,120}|\/cart|\/checkout|\/confirmation|\/track|\/login|\/register|\/forgot|\/reset|\/verify|\/journal|\/journal\/[a-z0-9-]{1,120}|\/account|\/help|\/terms|\/privacy|\/returns)$/.test(
        sub
      );
    return sendFile(req, res, PAGE('shop', 'index.html'), {
      cache: NOCACHE,
      status: known ? 200 : 404,
    });
  }
  if (pathname.startsWith('/uploads/')) {
    const f = resolveSafe(cfg.UPLOAD_DIR, pathname.slice(9));
    return f
      ? sendFile(req, res, f, {
          immutable: true,
          extra: {
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Content-Disposition': 'inline',
          },
        })
      : plain(res, 404, 'Not found');
  }
  if (pathname === '/robots.txt')
    return plain(res, 200, `User-agent: *\nAllow: /\nDisallow: /api/\n`, {
      'Cache-Control': 'public, max-age=3600',
    });

  // everything else: static files from /public (assets, portfolio files). Admin + shop dirs are not reachable this way.
  const f = resolveSafe(PAGE(), pathname);
  if (
    f &&
    !f.startsWith(PAGE('admin')) &&
    !f.startsWith(PAGE('shop')) &&
    !/\.(map|env|db|sqlite|log|md)$/i.test(f)
  ) {
    const immutable = pathname.startsWith('/assets/fonts/');
    return sendFile(req, res, f, {
      cache: immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    });
  }
  res.setHeader('Cache-Control', 'no-store');
  return sendFile(req, res, PAGE('404.html'), { cache: 'no-store', status: 404 });
}

function fail(req, res, e) {
  if (res.headersSent) return res.destroy();
  const known = errorBody(e);
  if (known) {
    const extra = known.body.retryAfter ? { 'Retry-After': String(known.body.retryAfter) } : {};
    res.writeHead(known.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extra,
    });
    return res.end(JSON.stringify(known.body));
  }
  // Unknown error: log server-side with an id, never leak internals to the client.
  const id = Math.random().toString(36).slice(2, 10);
  console.error(`[${id}] ${req.method} ${req.url}`, e && e.stack ? e.stack : e);
  try {
    audit(
      'system',
      'server_error',
      `${id} ${req.method} ${String(req.url).split('?')[0]}`,
      getIp(req)
    );
  } catch {
    /* ignore */
  }
  res.writeHead(500, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(
    JSON.stringify({
      error: 'server_error',
      message: 'Something went wrong on our side.',
      reference: id,
    })
  );
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/;
function hostOk(req) {
  const raw = String(req.headers.host || '').toLowerCase();
  if (!raw || raw.length > 255 || /[^a-z0-9.\-:\[\]]/.test(raw)) return false; // empty / weird Host (e.g. user@evil.com, spaces)
  const name = raw.replace(/:\d{1,5}$/, '');
  if (LOCAL_HOST.test(name) || (/^\d{1,3}(\.\d{1,3}){3}$/.test(name) && !cfg.ALLOWED_HOSTS.length))
    return true;
  return cfg.ALLOWED_HOSTS.length ? cfg.ALLOWED_HOSTS.includes(name) : true; // no list configured: any well-formed name
}
function onRequest(req, res) {
  res.req = req;
  secHeaders(res, req);
  if (!hostOk(req)) {
    res.writeHead(421, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end('{"error":"bad_host","message":"Unknown host"}');
  }
  try {
    route(req, res);
  } catch (e) {
    fail(req, res, e);
  }
}

const server =
  cfg.TLS_KEY && cfg.TLS_CERT
    ? https.createServer(
        {
          key: fs.readFileSync(cfg.TLS_KEY),
          cert: fs.readFileSync(cfg.TLS_CERT),
          minVersion: 'TLSv1.2',
          connectionsCheckingInterval: 2000,
        },
        onRequest
      )
    : http.createServer({ connectionsCheckingInterval: 2000 }, onRequest);
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 60;
server.maxRequestsPerSocket = 500;
server.on('clientError', (e, sock) => {
  if (sock.writable) sock.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  else sock.destroy();
});

process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));
process.on('uncaughtException', (e) => console.error('uncaughtException', e));

function start(port = cfg.PORT, host = cfg.HOST) {
  if (cfg.NODE_ENV !== 'test') require('./lib/jobs').start();
  return new Promise((resolve) => {
    server.once('error', (e) => {
      if (e.code === 'EADDRINUSE') {
        console.error(
          `\n  Port ${port} is already in use (another copy may be running).\n  Close it, or choose another port: set PORT=3001 in the .env file.\n`
        );
        process.exit(1);
      }
      throw e;
    });
    server.listen(port, host, () => resolve(server));
  });
}
module.exports = { server, start };

if (require.main === module) {
  start().then(() => {
    const a = server.address();
    console.log(`\n  OG Studio running on http://localhost:${a.port}`);
    console.log(`  Portfolio  /`);
    console.log(`  Store      /shop`);
    console.log(`  Admin      ${cfg.ADMIN_PATH}   (hidden — not linked anywhere)\n`);
    if (!cfg.IS_PROD)
      console.log('  Dev mode. Set NODE_ENV=production behind HTTPS for secure cookies + HSTS.\n');
  });
  const stop = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
