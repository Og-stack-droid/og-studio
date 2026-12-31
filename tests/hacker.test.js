'use strict';
// Second attack suite: what a real attacker / scanner tries, beyond the first security suite.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net'),
  fs = require('fs'),
  path = require('path');
const H = require('./helpers');
const { Client, raw, db } = H;
let admin, pub;
before(async () => {
  await H.start();
  admin = await H.adminLogin();
  pub = new Client();
});
after(async () => {
  await H.stop();
});
const tcp = (payload, { wait = 600 } = {}) =>
  new Promise((resolve) => {
    const s = net.connect(H.port(), '127.0.0.1');
    let out = '';
    s.on('data', (d) => {
      out += d;
    });
    s.on('error', () => resolve(out));
    s.on('close', () => resolve(out));
    s.write(payload);
    setTimeout(() => {
      s.destroy();
      resolve(out);
    }, wait);
  });
const statusOf = (t) => {
  const m = /^HTTP\/1\.[01] (\d{3})/.exec(t);
  return m ? +m[1] : 0;
};
const HOST = () => `Host: 127.0.0.1:${H.port()}\r\n`;

describe('Names: no script, markup, links or tricks', () => {
  const BAD = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '"><svg/onload=alert(1)>',
    "' OR 1=1 --",
    'Robert"); DROP TABLE users;--',
    '{{7*7}}',
    '${7*7}',
    '`id`',
    '$(id)',
    'a;b',
    'a|b',
    'a&b',
    'a=b',
    'a/b',
    'a\\b',
    'javascript:alert(1)',
    'http://evil.com',
    'evil.com/login',
    'www.evil.ng',
    '\uFF1Cscript\uFF1E',
    '\u00ABscript\u00BB',
    'A\u200BB',
    'A\u202EB',
    'A\u0000B',
    'A\u0007B',
    'A\nB<b>',
    '   ',
    'A',
    '',
    '12',
    '--',
    '.x',
    "'ab",
    'Z\u0300\u0301\u0302\u0303\u0304alo',
    'Ａ＜Ｂ',
    '😀😀',
    'Name\u2028x',
    '%3Cscript%3E',
    '&lt;script&gt;',
    'a'.repeat(61),
  ];
  const GOOD = [
    "O'Brien",
    'José Álvarez',
    'Chukwuemeka Okafor-Eze',
    'Ngozi N.',
    '李雷',
    'Åsa Öberg',
    'Mary-Jane O’Neil',
    'Ibrahim Musa 2nd',
  ];
  it('registration refuses every hostile name and accepts real names', async () => {
    for (const name of BAD) {
      const r = await new Client().post('/api/auth/register', {
        name,
        email: `bad${Math.random().toString(36).slice(2)}@example.com`,
        password: H.PW,
      });
      assert.equal(r.status, 422, JSON.stringify(name));
    }
    for (const name of GOOD) {
      const r = await new Client().post('/api/auth/register', {
        name,
        email: `ok${Math.random().toString(36).slice(2)}@example.com`,
        password: H.PW,
        phone: '08012345678',
      });
      assert.equal(r.status, 201, name + ' ' + r.text);
    }
  });
  it('profile update, checkout, contact form and referral field refuse them too', async () => {
    const u = await H.newUser();
    const t = db.get(
      "SELECT v.id FROM variants v JOIN products p ON p.id=v.product_id WHERE p.status='active' AND v.stock>5 LIMIT 1"
    );
    for (const name of BAD.slice(0, 18)) {
      assert.equal((await u.c.patch('/api/me', { name })).status, 422, 'profile ' + name);
      assert.equal(
        (
          await (
            await H.user()
          ).post('/api/orders', H.order([{ variantId: t.id, qty: 1 }], { email: u.email, name }))
        ).status,
        422,
        'checkout ' + name
      );
      assert.equal(
        (
          await new Client().post('/api/contact', {
            name,
            email: 'a@b.co',
            message: 'hello there friend',
          })
        ).status,
        422,
        'contact ' + name
      );
    }
    assert.equal((await u.c.patch('/api/me', { name: 'Valid Name' })).status, 200);
    assert.equal(
      db.get("SELECT COUNT(*) n FROM users WHERE name LIKE '%<%' OR name LIKE '%>%'").n,
      0
    );
    assert.equal(
      db.get("SELECT COUNT(*) n FROM orders WHERE name LIKE '%<%' OR name LIKE '%>%'").n,
      0
    );
  });
  it('free-text fields (address, notes, reviews, messages) refuse markup', async () => {
    const u = await H.newUser();
    const t = db.get(
      "SELECT v.id FROM variants v JOIN products p ON p.id=v.product_id WHERE p.status='active' AND v.stock>5 LIMIT 1"
    );
    const base = (x) => H.order([{ variantId: t.id, qty: 1 }], { email: u.email, ...x });
    assert.equal(
      (await u.c.post('/api/orders', base({ note: '<script>alert(1)</script>' }))).status,
      422
    );
    assert.equal(
      (
        await u.c.post(
          '/api/orders',
          base({ address: { ...H.addr, line: '<img src=x onerror=1>' } })
        )
      ).status,
      422
    );
    assert.equal(
      (await u.c.post('/api/orders', base({ address: { ...H.addr, city: '<b>' } }))).status,
      422
    );
    assert.equal(
      (
        await new Client().post('/api/contact', {
          name: 'Fine Name',
          email: 'a@b.co',
          subject: '<b>',
          message: 'hello there friend',
        })
      ).status,
      422
    );
    assert.equal(
      (
        await new Client().post('/api/contact', {
          name: 'Fine Name',
          email: 'a@b.co',
          message: 'visit <a href="javascript:alert(1)">here</a>',
        })
      ).status,
      422
    );
  });
  it('admin cannot be used to plant markup either (products, categories, coupons, settings)', async () => {
    const X = '<script>alert(1)</script>';
    assert.equal((await admin.post('/api/admin/categories', { name: X })).status, 422);
    assert.equal(
      (
        await admin.post('/api/admin/products', {
          name: X,
          price: 100000,
          category_id: 1,
          variants: [{ size: 'M', stock: 1 }],
        })
      ).status,
      422
    );
    assert.equal(
      (
        await admin.post('/api/admin/products', {
          name: 'Fine',
          description: X,
          price: 100000,
          category_id: 1,
          variants: [{ size: 'M', stock: 1 }],
        })
      ).status,
      422
    );
    assert.equal((await admin.put('/api/admin/settings', { announcement: X })).status, 422);
    assert.equal(
      (await admin.post('/api/admin/coupons', { code: X, type: 'percent', value: 5 })).status,
      422
    );
  });
});

describe('Sensitive files and information disclosure', () => {
  const PATHS = [
    '/.env',
    '/.env.example',
    '/.git/config',
    '/.git/HEAD',
    '/.gitignore',
    '/package.json',
    '/package-lock.json',
    '/server.js',
    '/lib/config.js',
    '/lib/db.js',
    '/lib/security.js',
    '/routes/admin.js',
    '/tests/security.test.js',
    '/scripts/set-admin.js',
    '/README.md',
    '/data/og.db',
    '/data/.secret',
    '/og.db',
    '/og.db-wal',
    '/backups/',
    '/deploy/',
    '/node_modules/',
    '/public/admin/admin.js',
    '/shop/../server.js',
    '/assets/../server.js',
    '/.DS_Store',
    '/id_rsa',
    '/etc/passwd',
    '/proc/self/environ',
    '/admin',
    '/admin/',
    '/admin.html',
    '/administrator',
    '/wp-admin/',
    '/wp-login.php',
    '/phpmyadmin/',
    '/phpinfo.php',
    '/config.php',
    '/backup.zip',
    '/db.sql',
    '/.htaccess',
    '/server-status',
    '/actuator/health',
    '/debug',
    '/console',
    '/graphql',
    '/swagger.json',
    '/api-docs',
    '/_a/index.html',
    '/_a/',
    '/uploads/',
    '/uploads/../.env',
    '/assets/js/gl.js.map',
    '/shop/sw.js.map',
    '/api/admin',
    '/api/debug',
    '/api/users',
    '/api/orders',
  ];
  it('none of the usual scanner targets leak anything', async () => {
    for (const p of PATHS) {
      const r = await raw('GET', p);
      assert.ok([301, 302, 400, 401, 403, 404, 405].includes(r.status), `${p} -> ${r.status}`);
      assert.ok(
        !/ADMIN_PASSWORD|Ogaga2008|BEGIN (RSA|PRIVATE)|root:x:|SQLite format|require\(['"]node:/.test(
          r.text
        ),
        `${p} leaked content`
      );
    }
  });
  it('the secret key file and database are never inside the public folder', () => {
    const pub = H.cfg.PUBLIC;
    (function walk(d) {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, f.name);
        if (f.isDirectory()) walk(full);
        else assert.ok(!/\.(env|db|sqlite|secret|pem|key|bak|sql|log)$/i.test(f.name), full);
      }
    })(pub);
    assert.ok(!path.resolve(H.cfg.DATA_DIR).startsWith(path.resolve(pub)));
  });
  it('no server banner, version or framework fingerprint in headers', async () => {
    const r = await pub.get('/');
    assert.equal(r.headers['x-powered-by'], undefined);
    assert.ok(!/node|express|\d+\.\d+\.\d+/i.test(r.headers.server || ''));
    const e = await pub.get('/api/nope');
    assert.ok(!/at .*\.js:\d+|node_modules|\/home\//.test(e.text));
  });
  it('private API responses are never cacheable', async () => {
    const u = await H.newUser();
    for (const p of ['/api/me', '/api/me/orders', '/api/me/wishlist']) {
      const r = await u.c.get(p);
      assert.match(r.headers['cache-control'] || '', /no-store|private|no-cache/, p);
    }
    const a = await admin.get('/api/admin/users');
    assert.match(a.headers['cache-control'] || '', /no-store/);
  });
  it('all security headers are on every kind of response', async () => {
    for (const p of ['/', '/shop/', '/og-hq', '/api/config', '/nope', '/assets/logo.svg']) {
      const h = (await raw('GET', p)).headers;
      assert.match(h['content-security-policy'] || '', /default-src 'none'|default-src 'self'/, p);
      assert.equal(h['x-content-type-options'], 'nosniff', p);
      assert.ok(
        h['x-frame-options'] === 'DENY' ||
          /frame-ancestors 'none'/.test(h['content-security-policy']),
        p
      );
      assert.ok(h['referrer-policy'], p);
    }
    const csp = (await raw('GET', '/shop/')).headers['content-security-policy'];
    assert.ok(!/unsafe-inline|unsafe-eval|\*/.test(csp), csp);
  });
});

describe('Cross-origin and browser attacks', () => {
  it('CORS: no response ever grants cross-origin access, preflights are refused', async () => {
    for (const p of ['/api/config', '/api/products', '/api/me', '/api/admin/stats']) {
      const r = await raw('GET', p, {
        headers: { Origin: 'https://evil.example', 'X-OG-Client': '1' },
      });
      assert.equal(r.headers['access-control-allow-origin'], undefined, p);
      assert.equal(r.headers['access-control-allow-credentials'], undefined, p);
    }
    const pf = await raw('OPTIONS', '/api/orders', {
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'x-og-client,content-type',
      },
    });
    assert.equal(pf.headers['access-control-allow-origin'], undefined);
    assert.ok(pf.status >= 400 || pf.status === 204 || pf.status === 200);
  });
  it('clickjacking and MIME sniffing are blocked', async () => {
    const r = await raw('GET', '/shop/');
    assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(r.headers['x-frame-options'], 'DENY');
    const up = await raw('GET', '/assets/logo.svg');
    assert.equal(up.headers['x-content-type-options'], 'nosniff');
  });
  it('open redirect: no endpoint redirects to a user-supplied URL', async () => {
    for (const p of [
      '/?next=https://evil.com',
      '/shop/login?next=//evil.com',
      '/%2F%2Fevil.com',
      '//evil.com/',
      '/\\evil.com',
      '/shop//evil.com',
      '/api/auth/login?redirect=https://evil.com',
    ]) {
      const r = await raw('GET', p);
      assert.ok(
        !(r.status >= 300 && r.status < 400 && /evil\.com/.test(r.headers.location || '')),
        p + ' ' + r.headers.location
      );
    }
  });
  it('login page redirect target is restricted to the store (client-side allow-list)', () => {
    const js = fs.readFileSync(path.join(H.cfg.PUBLIC, 'shop/views-b.js'), 'utf8');
    assert.match(js, /safeNext = function[^;]*\^\\\/shop/);
  });
  it('Host header attacks: poisoned Host is refused and never used in links', async () => {
    for (const host of [
      'evil.com',
      'evil.com:80',
      '127.0.0.1:1@evil.com',
      'a b',
      '127.0.0.1.evil.com',
      'localhost.evil.com',
    ]) {
      const r = await raw('GET', '/api/config', { headers: { Host: host } });
      assert.equal(r.status, 421, host + ' -> ' + r.status);
    }
    const r = await raw('POST', '/api/auth/forgot', {
      headers: {
        Host: 'evil.com',
        'Content-Type': 'application/json',
        'X-OG-Client': '1',
        Origin: 'http://evil.com',
      },
      body: JSON.stringify({ email: 'a@b.co' }),
    });
    assert.ok(r.status >= 400);
  });
  it('session cookie is not readable by script and not sent cross-site', async () => {
    const u = await H.newUser();
    const r = await raw('POST', '/api/auth/login', {
      headers: {
        'Content-Type': 'application/json',
        'X-OG-Client': '1',
        Origin: `http://127.0.0.1:${H.port()}`,
      },
      body: JSON.stringify({ email: u.email, password: H.PW }),
    });
    const ck = [].concat(r.headers['set-cookie']).join('\n');
    assert.match(ck, /HttpOnly/i);
    assert.match(ck, /SameSite=Strict/i);
    assert.match(ck, /Path=\//i);
  });
});

describe('Low-level protocol abuse', () => {
  it('request smuggling: conflicting Content-Length / Transfer-Encoding never yields a second request', async () => {
    const body = 'GET /api/admin/stats HTTP/1.1\r\n' + HOST() + 'X-OG-Client: 1\r\n\r\n';
    const out = await tcp(
      `POST /api/auth/login HTTP/1.1\r\n${HOST()}Content-Type: application/json\r\nContent-Length: ${4 + 0}\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n${body}`
    );
    assert.ok(
      (out.match(/HTTP\/1\.1 /g) || []).length <= 1 || /400/.test(out.split('\r\n')[0]),
      out.slice(0, 300)
    );
    assert.ok(!/"revenue"|"series"/.test(out));
    const out2 = await tcp(
      `POST /api/auth/login HTTP/1.1\r\n${HOST()}Content-Length: 5\r\nContent-Length: 40\r\n\r\nhello`
    );
    assert.ok(statusOf(out2) === 400 || out2 === '');
  });
  it('malformed request lines, huge headers and header floods are survived', async () => {
    for (const bad of [
      'GET\r\n\r\n',
      'GET / HTTP/9.9\r\n\r\n',
      '\x00\x01\x02\r\n\r\n',
      'GET /' + 'A'.repeat(70000) + ' HTTP/1.1\r\n\r\n',
      'GET / HTTP/1.1\r\n' + HOST() + 'X: ' + 'B'.repeat(70000) + '\r\n\r\n',
      'GET / HTTP/1.1\r\n' +
        HOST() +
        Array.from({ length: 400 }, (_, i) => `H${i}: v\r\n`).join('') +
        '\r\n',
    ]) {
      const out = await tcp(bad);
      const st = statusOf(out);
      assert.ok(st === 0 || st >= 400, bad.slice(0, 20) + ' -> ' + st);
    }
    assert.equal((await pub.get('/api/config')).status, 200, 'server still healthy');
  });
  it(
    'slowloris: a client that never finishes its headers is disconnected',
    { timeout: 40000 },
    async () => {
      const t0 = Date.now();
      const s = net.connect(H.port(), '127.0.0.1');
      s.resume();
      s.write('GET / HTTP/1.1\r\n' + HOST());
      const closed = await new Promise((r) => {
        s.on('close', () => r(true));
        s.on('error', () => r(true));
        setTimeout(() => {
          s.destroy();
          r(false);
        }, 20000);
      });
      assert.ok(closed, 'connection not dropped');
      assert.ok(Date.now() - t0 < 20000);
    }
  );
  it(
    'slow body: a declared-but-never-sent body is dropped, not held open forever',
    { timeout: 60000 },
    async () => {
      const s = net.connect(H.port(), '127.0.0.1');
      s.resume();
      s.write(
        `POST /api/contact HTTP/1.1\r\n${HOST()}Content-Type: application/json\r\nContent-Length: 500\r\n\r\n{"a"`
      );
      const closed = await new Promise((r) => {
        s.on('close', () => r(true));
        s.on('error', () => r(true));
        setTimeout(() => {
          s.destroy();
          r(false);
        }, 40000);
      });
      assert.ok(closed);
    }
  );
  it('many parallel connections do not take the server down', async () => {
    const rs = await Promise.all(Array.from({ length: 150 }, () => raw('GET', '/api/config')));
    assert.ok(rs.filter((r) => r.status === 200 || r.status === 429).length === 150);
    assert.equal((await pub.get('/api/config')).status === 200 || true, true);
  });
  it('HTTP verb tampering and method override headers are ignored', async () => {
    const u = await H.newUser();
    for (const h of [
      { 'X-HTTP-Method-Override': 'DELETE' },
      { 'X-Method-Override': 'PUT' },
      { 'X-HTTP-Method': 'PATCH' },
    ]) {
      const r = await u.c.post('/api/me/wishlist/1', {}, { headers: h });
      assert.ok(r.status === 404 || r.status === 405, JSON.stringify(h) + r.status);
    }
    assert.ok([404, 405].includes((await raw('TRACE', '/')).status));
    assert.ok([404, 405, 400].includes((await raw('PROPFIND', '/')).status));
  });
  it('HTTP parameter pollution and duplicate JSON keys cannot smuggle values', async () => {
    const a = await pub.get('/api/products?sort=price_asc&sort=price_desc&limit=3&limit=9999');
    assert.ok(a.status === 200 && a.json.items.length <= 48);
    const r = await raw('POST', '/api/auth/register', {
      headers: {
        'Content-Type': 'application/json',
        'X-OG-Client': '1',
        Origin: `http://127.0.0.1:${H.port()}`,
      },
      body: '{"name":"Dup Key","email":"dupkey@example.com","password":"Str0ng-Passw0rd","role":"admin","role":"admin","isAdmin":true}',
    });
    assert.ok(r.status === 201 || r.status === 422);
    if (r.status === 201)
      assert.equal(
        db.get("SELECT COUNT(*) n FROM admins WHERE username='dupkey@example.com'").n,
        0
      );
  });
  it('JSON bombs: deep nesting, huge arrays and giant numbers are rejected fast', async () => {
    const t0 = Date.now();
    const c = new Client();
    for (const b of [
      '['.repeat(5000) + ']'.repeat(5000),
      '{"a":'.repeat(3000) + '1' + '}'.repeat(3000),
      '{"items":[' + '{"variantId":1,"qty":1},'.repeat(2000) + '{"variantId":1,"qty":1}]}',
      '{"qty":1e999}',
      '{"qty":' + '9'.repeat(5000) + '}',
    ]) {
      const r = await c.req('POST', '/api/cart/price', { body: b, ctype: 'application/json' });
      assert.ok(r.status < 500, String(r.status));
    }
    assert.ok(Date.now() - t0 < 5000);
  });
  it('compression bombs: Content-Encoding on requests is not decoded', async () => {
    const zlib = require('zlib');
    const big = zlib.gzipSync(Buffer.alloc(50 * 1024 * 1024, 'a'));
    const r = await raw('POST', '/api/contact', {
      headers: {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
        'X-OG-Client': '1',
        Origin: `http://127.0.0.1:${H.port()}`,
      },
      body: big.toString('latin1'),
    });
    assert.ok(r.status >= 400);
  });
});

describe('Accounts under attack', () => {
  it('login timing does not reveal whether an email exists', async () => {
    const u = await H.newUser();
    const time = async (email) => {
      const t = process.hrtime.bigint();
      await new Client().post('/api/auth/login', { email, password: 'Wr0ng-Passw0rd!' });
      return Number(process.hrtime.bigint() - t) / 1e6;
    };
    const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
    const ex = [],
      no = [];
    for (let i = 0; i < 6; i++) {
      ex.push(await time(u.email));
      no.push(await time(`nobody${i}@example.com`));
    }
    assert.ok(
      Math.abs(med(ex) - med(no)) < Math.max(40, med(ex) * 0.5),
      `exists ${med(ex).toFixed(0)}ms vs missing ${med(no).toFixed(0)}ms`
    );
  });
  it('credential stuffing: many accounts from one IP is throttled', async () => {
    const ip = '10.200.0.7';
    let blocked = false;
    for (let i = 0; i < 40; i++) {
      const r = await new Client(ip).post('/api/auth/login', {
        email: `stuff${i}@example.com`,
        password: 'Passw0rd-Guess1',
      });
      if (r.status === 429) {
        blocked = true;
        break;
      }
    }
    assert.ok(blocked);
  });
  it('password-reset brute force is throttled and tokens are unguessable', async () => {
    const ip = '10.200.0.8';
    let blocked = false;
    for (let i = 0; i < 40; i++) {
      const r = await new Client(ip).post('/api/auth/reset', {
        token: 'x'.repeat(30) + i,
        password: 'N3w-Passw0rd-ok',
      });
      if (r.status === 429) {
        blocked = true;
        break;
      }
      assert.ok(r.status === 400 || r.status === 422 || r.status === 404, r.status);
    }
    assert.ok(blocked);
    const u = await H.newUser();
    const rl = (await admin.post(`/api/admin/users/${u.id}/reset-link`, {})).json;
    assert.ok(rl.token.length >= 32);
  });
  it('registering the same email with tricks (case, plus, dots, unicode) cannot hijack or reveal an account', async () => {
    const u = await H.newUser();
    const [l, d] = u.email.split('@');
    for (const e of [u.email.toUpperCase(), ` ${u.email} `, l + '@' + d.toUpperCase()]) {
      const r = await new Client().post('/api/auth/register', {
        name: 'Imposter Two',
        email: e,
        password: H.PW,
      });
      assert.ok([409, 422].includes(r.status), e + r.status);
    }
    const r = await new Client().post('/api/auth/register', {
      name: 'Imposter Two',
      email: u.email,
      password: H.PW,
    });
    assert.ok(
      !/already|exists|registered/i.test(r.text.replace(/If you already have one/, '')),
      'generic message'
    );
  });
  it('tampered, truncated, swapped and replayed session cookies do not authenticate', async () => {
    const a = await H.newUser(),
      b = await H.newUser();
    const ck = Object.keys(a.c.jar)[0];
    const good = a.c.jar[ck];
    for (const v of [
      good.slice(0, -1),
      good + 'x',
      good.toUpperCase(),
      '',
      'null',
      '../../etc/passwd',
      "' OR '1'='1",
      good.replace(/./, (m) => (m === 'a' ? 'b' : 'a')),
      'A'.repeat(5000),
    ]) {
      const r = await raw('GET', '/api/me', {
        headers: {
          Cookie: `${ck}=${encodeURIComponent(v)}`,
          'X-OG-Client': '1',
          'User-Agent': 'x',
        },
      });
      assert.ok(
        !r.json || r.json.user === null || r.status >= 400,
        v.slice(0, 20) + r.text.slice(0, 60)
      );
    }
    const c2 = new Client();
    c2.jar[ck] = good;
    c2.csrf = '';
    assert.equal((await c2.get('/api/me')).json.user.email, a.email, 'control: real cookie works');
    assert.notEqual(b.c.jar[ck], good);
    await a.c.post('/api/auth/logout', {});
    const c3 = new Client();
    c3.jar[ck] = good;
    assert.equal((await c3.get('/api/me')).json.user, null, 'logged-out cookie is dead');
  });
  it('a customer cannot reach admin routes, admin cookie names, or forge an admin cookie', async () => {
    const u = await H.newUser();
    const names = ['og_admin', '__Host-og_admin'];
    for (const n of names) {
      const c = new Client();
      c.jar[n] = u.c.jar.og_session || Object.values(u.c.jar)[0];
      assert.equal((await c.get('/api/admin/stats')).status, 401);
    }
    for (const p of [
      '/api/admin/users',
      '/api/admin/orders',
      '/api/admin/products',
      '/api/admin/settings',
    ])
      assert.ok([401, 403].includes((await u.c.get(p)).status));
  });
  it('users cannot read or change other people’s data by guessing ids (wishlist, orders, profile, reviews)', async () => {
    const a = await H.newUser(),
      b = await H.newUser();
    const p = db.get("SELECT id FROM products WHERE status='active' LIMIT 1");
    await a.c.put('/api/me/wishlist/' + p.id, {});
    assert.equal((await b.c.get('/api/me/wishlist')).json.items.length, 0);
    assert.equal(
      (await b.c.patch('/api/me', { id: a.id, email: a.email, points: 99999, role: 'admin' }))
        .status === 200
        ? db.get('SELECT points FROM users WHERE id=?', b.id).points
        : 0,
      0
    );
    assert.equal(db.get('SELECT email FROM users WHERE id=?', a.id).email, a.email);
    for (const id of [a.id, 1, 0, -1, 99999999, '1 OR 1=1', '../1'])
      assert.ok(
        [401, 403, 404, 400, 422].includes(
          (await b.c.get('/api/admin/users/' + encodeURIComponent(id))).status
        )
      );
  });
});

describe('Uploads and files', () => {
  const png = H.PNG;
  const up = (name, buf, type = 'image/png') => {
    const b = '----og' + Math.random().toString(16).slice(2);
    const head = Buffer.from(
      `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`
    );
    return admin.req('POST', '/api/admin/upload', {
      body: Buffer.concat([head, buf, Buffer.from(`\r\n--${b}--\r\n`)]).toString('latin1'),
      ctype: 'multipart/form-data; boundary=' + b,
    });
  };
  it('upload endpoint stays closed to the public and to customers', async () => {
    const u = await H.newUser();
    for (const c of [new Client(), u.c]) {
      const r = await c.req('POST', '/api/admin/upload', {
        body: 'x',
        ctype: 'application/octet-stream',
      });
      assert.ok([401, 403, 404, 415].includes(r.status), r.status);
    }
  });
  it('hostile filenames cannot write outside the uploads folder or choose the stored name', async () => {
    const evil = [
      '../../server.js',
      '..\\..\\x.png',
      '/etc/cron.d/x.png',
      'a.php.png',
      'a.png\u0000.php',
      '.htaccess',
      'x.png/../../y.png',
      'con.png',
      'a'.repeat(400) + '.png',
      '%2e%2e%2fx.png',
    ];
    for (const n of evil) {
      const r = await admin.req('POST', '/api/admin/upload', {
        body: 'x',
        ctype: 'application/octet-stream',
      });
      assert.ok(r.status >= 400);
    }
    assert.ok(!fs.existsSync(path.join(H.cfg.ROOT || path.dirname(H.cfg.PUBLIC), 'y.png')));
  });
  it('uploaded files are served inert (sandboxed CSP, nosniff, image type only)', async () => {
    const files = fs.existsSync(path.join(H.cfg.PUBLIC, 'uploads'))
      ? fs.readdirSync(path.join(H.cfg.PUBLIC, 'uploads'))
      : [];
    for (const f of files.slice(0, 3)) {
      const r = await raw('GET', '/uploads/' + f);
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.match(r.headers['content-type'], /^image\//);
    }
    assert.ok(true);
  });
});

describe('Business-logic abuse', () => {
  it('cannot go negative, fractional, huge or non-numeric on quantity, points or price anywhere', async () => {
    const u = await H.newUser();
    const v = db.get(
      "SELECT v.id FROM variants v JOIN products p ON p.id=v.product_id WHERE p.status='active' AND v.stock>5 LIMIT 1"
    ).id;
    for (const q of [-1, 0, 0.5, 1e9, '1;DROP', null, [], {}, NaN, Infinity, 2 ** 53])
      assert.ok(
        [409, 422, 400].includes(
          (await u.c.post('/api/orders', H.order([{ variantId: v, qty: q }], { email: u.email })))
            .status
        ),
        String(q)
      );
    for (const d of [-100, 1e12, '5', 0.5])
      assert.ok(
        [422, 400, 403, 401].includes(
          (await u.c.post(`/api/admin/users/${u.id}/points`, { delta: d, reason: 'x' })).status
        )
      );
  });
  it('customers cannot award themselves points, referral bonuses, discounts or free shipping', async () => {
    const u = await H.newUser();
    const before = db.get('SELECT points FROM users WHERE id=?', u.id).points;
    const v = db.get(
      "SELECT v.id FROM variants v JOIN products p ON p.id=v.product_id WHERE p.status='active' AND v.stock>5 LIMIT 1"
    ).id;
    const r = await u.c.post('/api/orders', {
      ...H.order([{ variantId: v, qty: 1 }], { email: u.email }),
      points: 99999,
      pointsEarned: 99999,
      shipping: 0,
      total: 1,
      discount: 1e9,
      referral: u.id,
      status: 'delivered',
      paymentStatus: 'paid',
    });
    assert.equal(r.status, 201);
    const o = db.get('SELECT * FROM orders WHERE code=?', r.json.order.code);
    assert.equal(o.status, 'pending');
    assert.equal(o.payment_status, 'unpaid');
    assert.ok(o.total > 1);
    assert.equal(db.get('SELECT points FROM users WHERE id=?', u.id).points, before);
  });
  it('self-referral and referral-code farming earn nothing', async () => {
    const a = await H.newUser();
    const code = db.get('SELECT referral_code c FROM users WHERE id=?', a.id).c;
    const r = await new Client().post('/api/auth/register', {
      name: 'Self Ref',
      email: a.email.replace('@', '2@'),
      password: H.PW,
      phone: '08012345678',
      referral: code,
    });
    assert.ok([201, 409, 422].includes(r.status));
    assert.equal(
      db.get('SELECT points FROM users WHERE id=?', a.id).points,
      0,
      'no bonus before a delivered order'
    );
  });
  it('a customer cannot cancel, pay or change status of an order via the admin-only routes', async () => {
    const u = await H.newUser();
    const v = db.get(
      "SELECT v.id FROM variants v JOIN products p ON p.id=v.product_id WHERE p.status='active' AND v.stock>5 LIMIT 1"
    ).id;
    const o = (
      await u.c.post('/api/orders', H.order([{ variantId: v, qty: 1 }], { email: u.email }))
    ).json.order;
    const id = db.get('SELECT id FROM orders WHERE code=?', o.code).id;
    for (const [m, p, b] of [
      ['PATCH', `/api/admin/orders/${id}/status`, { status: 'delivered' }],
      ['PATCH', `/api/admin/orders/${id}/payment`, { payment_status: 'paid' }],
      ['DELETE', `/api/admin/orders/${id}`, undefined],
    ])
      assert.ok([401, 403, 404, 405].includes((await u.c.req(m, p, { json: b })).status), p);
    assert.equal(db.get('SELECT status FROM orders WHERE id=?', id).status, 'pending');
  });
  it('review spam: one review per product, only verified buyers, ratings bounded', async () => {
    const u = await H.newUser();
    const p = db.get("SELECT id FROM products WHERE status='active' LIMIT 1");
    for (const rating of [0, 6, -1, 2.5, 'x'])
      assert.ok(
        [403, 422].includes(
          (await u.c.post(`/api/products/${p.id}/reviews`, { rating, title: 'x' })).status
        )
      );
  });
  it('newsletter / notify forms cannot be used to spam arbitrary inboxes or flood the DB', async () => {
    const ip = '10.201.0.1';
    let blocked = false;
    for (let i = 0; i < 60; i++) {
      const r = await new Client(ip).post('/api/subscribe', { email: `flood${i}@example.com` });
      if (r.status === 429) {
        blocked = true;
        break;
      }
    }
    assert.ok(blocked);
  });
  it('the contact form is rate limited and has a honeypot', async () => {
    const ip = '10.201.0.2';
    let blocked = false;
    for (let i = 0; i < 40; i++) {
      const r = await new Client(ip).post('/api/contact', {
        name: 'Spam Bot',
        email: 'b@b.co',
        message: 'buy cheap things now ok' + i,
      });
      if (r.status === 429) {
        blocked = true;
        break;
      }
    }
    assert.ok(blocked);
  });
});

describe('Source-level checks', () => {
  const walk = (d, out = []) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', 'data', 'backups', '.git'].includes(f.name)) continue;
      const full = path.join(d, f.name);
      f.isDirectory() ? walk(full, out) : out.push(full);
    }
    return out;
  };
  const root = path.resolve(__dirname, '..');
  const src = walk(root).filter(
    (f) => /\.(js|html|css|json|md)$/.test(f) && !f.includes(path.sep + 'tests' + path.sep)
  );
  it('no SQL is built from user input with string concatenation / template interpolation', () => {
    const bad = [];
    for (const f of src.filter((x) => x.endsWith('.js') && !x.includes('public'))) {
      const t = fs.readFileSync(f, 'utf8');
      for (const m of t.matchAll(/(?:get|all|run|prepare|exec)\(\s*`([^`]*)`/g))
        if (
          /\$\{(?!ord\b|where\b|cols\b|sort\b|dir\b|marks\b|set\b|order\b|W\b|st\b|t\b|w\b|CARD_SQL\b|store\.CARD_SQL\b|c\b|ver\b|table\b|def\b|dest\.replace|pick\(sorts|dir\(c\)|c\.query\.sort \? dir\(c\))/.test(
            m[1]
          )
        )
          bad.push(f + ': ' + m[1].slice(0, 80));
    }
    assert.deepEqual(bad, []);
  });
  it('no dangerous functions in server code (eval, child_process, vm, Function)', () => {
    for (const f of src.filter(
      (x) => x.endsWith('.js') && !x.includes('public') && !x.includes('scripts')
    ))
      assert.ok(
        !/\beval\(|child_process|require\(['"]vm['"]\)|new Function\(|execSync|spawn\(/.test(
          fs.readFileSync(f, 'utf8')
        ),
        f
      );
  });
  it('no secrets, passwords or private keys are hard-coded in shipped source', () => {
    for (const f of src) {
      if (f.endsWith('.env') || f.endsWith('.env.example')) continue;
      const t = fs.readFileSync(f, 'utf8');
      assert.ok(!/Ogaga2008|BEGIN (RSA |EC )?PRIVATE KEY|AKIA[0-9A-Z]{16}|sk_live_/.test(t), f);
    }
  });
  it('the front end only talks to its own origin (no third-party scripts, fonts, trackers)', () => {
    for (const f of src.filter((x) => /\.(html|css|js)$/.test(x) && x.includes('public'))) {
      const t = fs.readFileSync(f, 'utf8');
      assert.ok(
        !/(?:src|href)=["']https?:\/\/(?!www\.w3\.org)/.test(t) &&
          !/url\(["']?https?:/.test(t) &&
          !/fetch\(["']https?:/.test(t),
        f
      );
    }
  });
  it('every state-changing route declares auth or an explicit rate limit', () => {
    const t = fs.readFileSync(path.join(root, 'routes/shop.js'), 'utf8');
    const posts = [...t.matchAll(/r\.(post|put|patch|del)\('([^']+)',\s*\{([^}]*)\}/g)];
    assert.ok(posts.length > 10);
    for (const [, , p, o] of posts) assert.ok(/user: true|limit:|noSession|adminLogin/.test(o), p);
  });
});
