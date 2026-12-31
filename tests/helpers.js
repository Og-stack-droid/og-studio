'use strict';
// Test harness: boots the real server in-process on a random port with an isolated temp database.
const os = require('os'),
  fs = require('fs'),
  path = require('path'),
  http = require('http'),
  crypto = require('crypto');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-test-'));
Object.assign(process.env, {
  DATA_DIR: dir,
  NODE_ENV: 'test',
  ADMIN_USERNAME: 'adminname',
  ADMIN_PASSWORD: 'Ogaga2008#',
  ADMIN_PATH: '/og-hq',
  TRUST_PROXY: '1',
  ALLOWED_HOSTS: '127.0.0.1,localhost',
  SEED_DEMO: '1',
  SECRET: 'unit-test-secret-'.padEnd(64, 'x'),
  COOKIE_SECURE: '0',
});
const app = require('../server');
const db = require('../lib/db');
const sec = require('../lib/security');
const cfg = require('../lib/config');

let port = 0,
  ipn = 10;
const nextIp = () => {
  ipn++;
  return `10.${(ipn >> 16) & 255}.${(ipn >> 8) & 255}.${ipn & 255}`;
};
async function start() {
  const s = await app.start(0, '127.0.0.1');
  port = s.address().port;
  return port;
}
function stop() {
  return new Promise((r) => {
    app.server.close(() => r());
    app.server.closeAllConnections && app.server.closeAllConnections();
    setTimeout(r, 500);
  });
}

// Raw HTTP request. `path` is sent verbatim (no normalisation) so traversal payloads reach the server untouched.
function raw(method, p, { headers = {}, body, ip } = {}) {
  return new Promise((resolve, reject) => {
    const h = { Host: `127.0.0.1:${port}`, 'X-Forwarded-For': ip || nextIp(), ...headers };
    if (body !== undefined && h['Content-Length'] === undefined)
      h['Content-Length'] = Buffer.byteLength(body);
    const req = http.request(
      { host: '127.0.0.1', port, method, path: p, headers: h, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* not json */
          }
          resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

class Client {
  constructor(ip, ua = 'og-test-agent') {
    this.ip = ip || nextIp();
    this.ua = ua;
    this.jar = {};
    this.csrf = '';
  }
  cookieHeader() {
    return Object.entries(this.jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }
  async req(method, p, o = {}) {
    const headers = {
      'User-Agent': this.ua,
      Origin: `http://127.0.0.1:${port}`,
      ...(o.headers || {}),
    };
    if (!o.noClient) headers['X-OG-Client'] = '1';
    if (o.origin === null) delete headers.Origin;
    else if (o.origin) headers.Origin = o.origin;
    if (this.csrf && !o.noCsrf) headers['X-CSRF-Token'] = o.csrf || this.csrf;
    const ck = this.cookieHeader();
    if (ck && !o.noCookie) headers.Cookie = ck;
    let body;
    if (o.json !== undefined) {
      body = JSON.stringify(o.json);
      headers['Content-Type'] = o.ctype || 'application/json';
    } else if (o.body !== undefined) {
      body = o.body;
      if (o.ctype) headers['Content-Type'] = o.ctype;
    }
    const r = await raw(method, p, { headers, body, ip: this.ip });
    for (const sc of [].concat(r.headers['set-cookie'] || [])) {
      const [kv, ...attrs] = sc.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i),
        v = decodeURIComponent(kv.slice(i + 1));
      if (attrs.some((a) => /^\s*Max-Age=0/i.test(a))) delete this.jar[k];
      else this.jar[k] = v;
    }
    if (r.json && r.json.csrf) this.csrf = r.json.csrf;
    return r;
  }
  get(p, o) {
    return this.req('GET', p, o);
  }
  post(p, json, o = {}) {
    return this.req('POST', p, { json, ...o });
  }
  put(p, json, o = {}) {
    return this.req('PUT', p, { json, ...o });
  }
  patch(p, json, o = {}) {
    return this.req('PATCH', p, { json, ...o });
  }
  del(p, o) {
    return this.req('DELETE', p, o);
  }
}

const PW = 'Str0ng-Passw0rd';
let seq = 0;
async function newUser({ unconfirmed, phone, ...extra } = {}) {
  const c = new Client();
  seq++;
  const email = extra.email || `user${seq}_${crypto.randomBytes(3).toString('hex')}@example.com`;
  const r = await c.post('/api/auth/register', {
    name: 'Test User',
    email,
    password: PW,
    phone: phone === undefined ? `080${String(seq).padStart(8, '0')}` : phone,
    ...extra,
  });
  if (r.status !== 201) throw new Error('register failed: ' + r.text);
  // Most tests are not about the email code, so confirm the address straight away.
  // Pass { unconfirmed: true } to keep the account the way a brand-new customer would see it.
  if (!unconfirmed) db.run('UPDATE users SET email_verified=1 WHERE id=?', r.json.user.id);
  return { c, email, id: r.json.user.id, res: r };
}
async function adminLogin(code) {
  const c = new Client();
  const r = await c.post('/api/admin/login', {
    username: 'adminname',
    password: 'Ogaga2008#',
    code,
  });
  if (r.status !== 200 || !r.json.admin) throw new Error('admin login failed: ' + r.text);
  return c;
}
const resetAdmin = () =>
  db.run(
    'UPDATE admins SET failed_logins=0, locked_until=0, totp_enabled=0, totp_secret=NULL, totp_last=0'
  );

async function mkProduct(admin, over = {}) {
  const body = {
    name: 'Test Item ' + crypto.randomBytes(3).toString('hex'),
    description: 'x',
    price: 1000000,
    status: 'active',
    variants: [{ size: 'M', color: '', sku: '', stock: 10 }],
    ...over,
  };
  const r = await admin.post('/api/admin/products', body);
  if (r.status !== 201) throw new Error('mkProduct failed: ' + r.text);
  return r.json;
}
const addr = { line: '12 Allen Avenue', city: 'Ikeja', state: 'Lagos' };
const order = (items, extra = {}) => ({
  items,
  email: extra.email || 'buyer@example.com',
  name: 'Buyer Person',
  phone: '08031234567',
  address: addr,
  paymentMethod: 'cod',
  ...extra,
});

// Smallest valid PNG (1x1) padded with a tEXt-free tail so it is > 64 bytes.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);
const PNG_BIG = Buffer.concat([PNG, Buffer.alloc(40, 0)]);

module.exports = {
  user: async (x) => (await newUser(x)).c,
  start,
  stop,
  raw,
  Client,
  newUser,
  adminLogin,
  resetAdmin,
  mkProduct,
  order,
  addr,
  PW,
  db,
  sec,
  cfg,
  PNG: PNG_BIG,
  nextIp,
  port: () => port,
  dir,
};
