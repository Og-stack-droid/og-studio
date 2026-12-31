'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
  path = require('path');
const H = require('./helpers');
const { Client, raw, db, sec } = H;

let admin, hoodie;
before(async () => {
  await H.start();
  admin = await H.adminLogin();
  hoodie = (await new Client().get('/api/products/mono-tee')).json;
});
after(async () => {
  await H.stop();
});

const SENSITIVE = /scrypt\$|SECRET|require\(['"]|BEGIN [A-Z ]*PRIVATE|pass_hash|node:sqlite/;

describe('Security headers & information leakage', () => {
  for (const p of ['/', '/shop/', '/api/config', '/og-hq', '/nope']) {
    it(`hardened headers on ${p}`, async () => {
      const r = await new Client().get(p);
      const csp = r.headers['content-security-policy'];
      assert.ok(
        csp && csp.includes("default-src 'none'") && csp.includes("frame-ancestors 'none'"),
        'CSP missing'
      );
      assert.ok(
        !/unsafe-inline|unsafe-eval|\*/.test(csp),
        'CSP must not allow unsafe-inline/eval/wildcards'
      );
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.equal(r.headers['x-frame-options'], 'DENY');
      assert.equal(r.headers['x-powered-by'], undefined);
      assert.equal(r.headers['cross-origin-opener-policy'], 'same-origin');
      assert.ok(r.headers['referrer-policy']);
      assert.ok(r.headers['permissions-policy']);
    });
  }
  it('unknown paths return a real 404 and never reflect the URL (no reflected XSS)', async () => {
    const r = await raw('GET', '/%3Cscript%3Ealert(1)%3C/script%3E');
    assert.ok([400, 404].includes(r.status));
    assert.ok(!r.text.includes('alert(1)'));
  });
  it('API errors never leak stack traces or file paths', async () => {
    const c = new Client();
    for (const r of [
      await c.get('/api/nope'),
      await c.post('/api/auth/login', { email: 1 }),
      await c.get('/api/products/%E0%A4%A'),
      await c.req('POST', '/api/auth/login', { body: '{bad', ctype: 'application/json' }),
    ]) {
      assert.ok(!/\n\s+at |\/home\/|node_modules|\.js:\d+/.test(r.text), r.text);
      assert.ok(r.status >= 400 && r.status < 500, 'expected 4xx, got ' + r.status);
    }
  });
  it('the secret admin path and password never appear in any public file', async () => {
    const roots = [path.join(H.cfg.PUBLIC)];
    const bad = [];
    (function walk(d) {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, f.name);
        if (f.isDirectory()) {
          walk(full);
          continue;
        }
        if (/\.(js|html|css|json|webmanifest|svg|txt)$/.test(f.name)) {
          const t = fs.readFileSync(full, 'utf8');
          if (t.includes('Ogaga2008') || t.includes('og-hq') || t.includes('ADMIN_PATH'))
            bad.push(full);
        }
      }
    })(roots[0]);
    assert.deepEqual(bad, []);
  });
  it('admin page is not discoverable from the public site', async () => {
    for (const p of [
      '/admin',
      '/admin/',
      '/admin/index.html',
      '/administrator',
      '/wp-admin',
      '/dashboard',
      '/shop/admin',
      '/_a/index.html',
      '/_a/',
      '/og-hq/',
      '/OG-HQ',
    ]) {
      const r = await new Client().get(p);
      assert.ok(
        (!r.text.includes('Control room') && r.status !== 200) || p === '/og-hq/',
        `${p} -> ${r.status}`
      );
    }
    const home = (await new Client().get('/')).text + (await new Client().get('/shop/')).text;
    assert.ok(!/admin/i.test(home));
    assert.equal((await new Client().get('/og-hq')).status, 200);
    assert.match((await new Client().get('/og-hq')).headers['x-robots-tag'], /noindex/);
  });
});

describe('SQL injection', () => {
  const PAYLOADS = [
    "' OR 1=1 --",
    "'; DROP TABLE users; --",
    '" OR ""="',
    '1 UNION SELECT pass_hash,2,3 FROM admins--',
    "x' OR '1'='1",
    '%',
    '_',
    "') OR ('1'='1",
  ];
  it('product search / filters are injection-proof and LIKE wildcards are escaped', async () => {
    const all = (await new Client().get('/api/products?limit=48')).json.total;
    for (const p of PAYLOADS) {
      const r = await new Client().get(
        '/api/products?q=' +
          encodeURIComponent(p) +
          '&category=' +
          encodeURIComponent(p) +
          '&sort=' +
          encodeURIComponent(p)
      );
      assert.equal(r.status, 200, p);
      assert.ok(!SENSITIVE.test(r.text));
      if (p === '%' || p === '_') assert.equal(r.json.items.length, 0, 'wildcard must be literal');
    }
    assert.equal((await new Client().get('/api/products?limit=48')).json.total, all);
  });
  it('login / register / track / slug params cannot be injected', async () => {
    const c = new Client();
    for (const p of PAYLOADS) {
      const r = await c.post('/api/auth/login', { email: `${p}@x.com`, password: p });
      assert.ok([401, 422].includes(r.status), `login ${p} -> ${r.status}`);
      assert.equal((await new Client().get('/api/products/' + encodeURIComponent(p))).status, 404);
      const t = await new Client().post('/api/orders/track', { code: p, email: 'a@b.com' });
      assert.ok([404, 422].includes(t.status));
    }
    assert.equal(
      (
        await new Client().post('/api/auth/login', {
          email: { $ne: null },
          password: { $ne: null },
        })
      ).status,
      422,
      'NoSQL-style object payload'
    );
  });
  it('admin sort / id parameters cannot be injected and tables survive', async () => {
    for (const p of PAYLOADS) {
      for (const ep of ['products', 'users', 'orders', 'inventory']) {
        const r = await admin.get(
          `/api/admin/${ep}?sort=${encodeURIComponent(p)}&q=${encodeURIComponent(p)}&dir=${encodeURIComponent(p)}`
        );
        assert.equal(r.status, 200, `${ep} ${p}`);
      }
    }
    assert.equal((await admin.get('/api/admin/products/1%20OR%201=1')).status, 422);
    assert.equal((await admin.get('/api/admin/users/1;DROP%20TABLE%20users')).status, 422);
    assert.equal((await admin.get('/api/admin/users')).status, 200, 'users table still exists');
    assert.ok(db.get('SELECT COUNT(*) n FROM admins').n >= 1);
  });
  it('SQL metacharacters in stored data are inert', async () => {
    const r = await new Client().post('/api/contact', {
      name: 'Robert Tables',
      email: 'bobby@tables.com',
      message: "Little Bobby Tables'); DROP TABLE users;--",
    });
    assert.equal(r.status, 201);
    assert.equal(
      (
        await new Client().post('/api/contact', {
          name: "Robert'); DROP TABLE messages;--",
          email: 'bobby@tables.com',
          message: 'hello there friend',
        })
      ).status,
      422,
      'symbols in names refused'
    );
    assert.ok(db.get('SELECT COUNT(*) n FROM messages').n >= 1);
  });
});

describe('XSS & content injection', () => {
  const XSS = '<script>alert(1)</script><img src=x onerror=alert(1)>';
  it('stored payloads are returned as inert JSON with nosniff', async () => {
    const c = await new Client().post('/api/contact', {
      name: XSS,
      email: 'x@example.com',
      subject: XSS,
      message: XSS + XSS,
    });
    assert.equal(c.status, 422, 'markup is refused at the door');
    const r = await admin.get('/api/admin/messages');
    assert.match(r.headers['content-type'], /^application\/json/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.ok(
      !r.json.items.some((m) => /<script/i.test(m.body) || /<script/i.test(m.name)),
      'nothing with markup was stored'
    );
  });
  it('front-end code never uses innerHTML / eval / document.write', () => {
    const files = [];
    (function walk(d) {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, f.name);
        if (f.isDirectory()) walk(full);
        else if (full.endsWith('.js')) files.push(full);
      }
    })(H.cfg.PUBLIC);
    for (const f of files) {
      const t = fs.readFileSync(f, 'utf8');
      assert.ok(
        !/\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write|\beval\(|new Function\(/.test(
          t
        ),
        `${f} uses a dangerous sink`
      );
    }
  });
  it('no inline <script> or inline event handlers in any HTML page', () => {
    for (const f of ['index.html', 'shop/index.html', 'admin/index.html', '404.html']) {
      const t = fs.readFileSync(path.join(H.cfg.PUBLIC, f), 'utf8');
      assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(t), f + ' has inline script');
      assert.ok(
        !/\son[a-z]+\s*=/i.test(t.replace(/<noscript>[\s\S]*?<\/noscript>/g, '')),
        f + ' has inline handler'
      );
      assert.ok(!/\sstyle\s*=/.test(t), f + ' has inline style');
    }
  });
  it('control / bidi override / null characters are rejected in user text', async () => {
    for (const bad of ['evil\u202Etxt.exe', 'nul\u0000byte', 'line\u2028sep']) {
      assert.equal(
        (
          await new Client().post('/api/contact', {
            name: bad,
            email: 'a@b.com',
            message: 'hello world 123',
          })
        ).status,
        422,
        JSON.stringify(bad)
      );
    }
  });
  it('email/header injection via CRLF is rejected', async () => {
    assert.equal(
      (await new Client().post('/api/subscribe', { email: 'a@b.com\r\nBcc: victim@x.com' })).status,
      422
    );
    assert.equal(
      (
        await new Client().post('/api/auth/register', {
          name: 'x y',
          email: 'a@b.com\nBcc: v@x.com',
          password: H.PW,
        })
      ).status,
      422
    );
    await new Client().post('/api/contact', {
      name: 'Mal Lory',
      email: 'm@l.com',
      subject: 'Hi\r\nBcc: victim@x.com',
      message: 'header injection attempt',
    });
    const m = (await admin.get('/api/admin/messages')).json.items.find(
      (x) => x.name === 'Mal Lory'
    );
    assert.ok(m && !/[\r\n]/.test(m.subject));
  });
});

describe('CSRF & request origin', () => {
  it('rejects state-changing requests without the custom client header', async () => {
    assert.equal(
      (await new Client().post('/api/subscribe', { email: 'a@b.com' }, { noClient: true })).status,
      403
    );
  });
  it('rejects cross-origin / null-origin / referer-mismatched requests', async () => {
    const c = new Client();
    for (const o of ['https://evil.example', 'null', 'http://127.0.0.1.evil.com'])
      assert.equal(
        (await c.post('/api/subscribe', { email: 'a@b.com' }, { origin: o })).status,
        403,
        o
      );
    assert.equal(
      (
        await c.post(
          '/api/subscribe',
          { email: 'a@b.com' },
          { origin: null, headers: { Referer: 'https://evil.example/page' } }
        )
      ).status,
      403
    );
    assert.equal(
      (
        await c.post(
          '/api/subscribe',
          { email: 'a@b.com' },
          { headers: { 'Sec-Fetch-Site': 'cross-site' } }
        )
      ).status,
      403
    );
  });
  it('form-style (text/plain, urlencoded) cross-site posts are blocked', async () => {
    const c = new Client();
    assert.equal(
      (
        await c.req('POST', '/api/subscribe', {
          body: 'email=a@b.com',
          ctype: 'application/x-www-form-urlencoded',
        })
      ).status,
      415
    );
    assert.equal(
      (await c.req('POST', '/api/subscribe', { body: '{"email":"a@b.com"}', ctype: 'text/plain' }))
        .status,
      415
    );
  });
  it('authenticated actions need a valid CSRF token (user)', async () => {
    const u = await H.newUser();
    assert.equal(
      (await u.c.patch('/api/me', { name: 'Hacked Name' }, { noCsrf: true })).status,
      403
    );
    assert.equal(
      (await u.c.patch('/api/me', { name: 'Hacked Name' }, { csrf: 'A'.repeat(32) })).status,
      403
    );
    assert.equal((await u.c.patch('/api/me', { name: 'Fine Name' })).status, 200);
  });
  it('authenticated actions need a valid CSRF token (admin)', async () => {
    assert.equal(
      (await admin.post('/api/admin/categories', { name: 'Evil' }, { noCsrf: true })).status,
      403
    );
    assert.equal(
      (await admin.post('/api/admin/categories', { name: 'Evil' }, { csrf: 'x'.repeat(30) }))
        .status,
      403
    );
    assert.equal(
      (
        await admin.post(
          '/api/admin/categories',
          { name: 'Evil' },
          { origin: 'https://evil.example' }
        )
      ).status,
      403
    );
  });
  it('cookies are HttpOnly + SameSite=Strict and tokens are stored hashed', async () => {
    const c = new Client();
    const email = `cookie${Date.now()}@example.com`;
    const r = await c.post('/api/auth/register', {
      name: 'Cookie Test',
      email,
      password: H.PW,
      phone: '08012345678',
    });
    const sc = [].concat(r.headers['set-cookie']).join(';');
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Strict/);
    assert.match(sc, /Path=\//);
    const token = c.jar.og_session;
    assert.ok(token && token.length >= 40);
    assert.equal(
      db.get('SELECT 1 x FROM sessions WHERE id=?', token),
      undefined,
      'raw token must not be a DB key'
    );
    assert.ok(db.get('SELECT 1 x FROM sessions WHERE id=?', sec.sha256(token)));
  });
});

describe('Authentication & authorization', () => {
  const ADMIN_GET = [
    'stats',
    'overview',
    'products',
    'users',
    'orders',
    'coupons',
    'settings',
    'audit',
    'outbox',
    'inventory',
    'messages',
    'subscribers',
    'reviews',
    'categories',
    'export/users',
    'export/orders',
    'me',
  ];
  it('every admin endpoint refuses anonymous callers', async () => {
    for (const e of ADMIN_GET) {
      const r = await new Client().get('/api/admin/' + e);
      assert.equal(r.status, 401, e);
      assert.ok(!SENSITIVE.test(r.text));
    }
    const c = new Client();
    for (const [m, p] of [
      ['POST', '/api/admin/products'],
      ['PUT', '/api/admin/products/1'],
      ['DELETE', '/api/admin/products/1'],
      ['PATCH', '/api/admin/users/1'],
      ['POST', '/api/admin/users/1/points'],
      ['PUT', '/api/admin/settings'],
      ['PATCH', '/api/admin/orders/1/status'],
      ['POST', '/api/admin/upload'],
      ['DELETE', '/api/admin/users/1'],
    ]) {
      const r = await c.req(m, p, { json: {} });
      assert.equal(r.status, 401, m + ' ' + p);
    }
  });
  it('a normal customer session grants no admin access', async () => {
    const u = await H.newUser();
    for (const e of ['stats', 'users', 'orders', 'settings'])
      assert.equal((await u.c.get('/api/admin/' + e)).status, 401, e);
    // forging the admin cookie name with the user token must not work either
    const forged = new Client();
    forged.jar.og_admin = u.c.jar.og_session;
    assert.equal((await forged.get('/api/admin/stats')).status, 401);
    // and an admin token must not act as a customer
    const f2 = new Client();
    f2.jar.og_session = admin.jar.og_admin;
    assert.equal((await f2.get('/api/me')).json.user, null);
  });
  it('forged / malformed / oversized session cookies are ignored', async () => {
    for (const v of [
      'admin',
      '1',
      "' OR 1=1--",
      'A'.repeat(5000),
      '../../etc/passwd',
      'null',
      '{"admin":true}',
    ]) {
      const c = new Client();
      c.jar.og_admin = v;
      c.jar.og_session = v;
      assert.equal((await c.get('/api/admin/stats')).status, 401);
      assert.equal((await c.get('/api/me')).json.user, null);
    }
  });
  it('admin sessions are bound to the browser: a stolen cookie on another User-Agent fails and the token is revoked', async () => {
    const victim = await H.adminLogin();
    const thief = new Client(victim.ip, 'Totally-Different-Browser/1.0');
    thief.jar = { ...victim.jar };
    assert.equal((await thief.get('/api/admin/stats')).status, 401);
    assert.equal(
      (await victim.get('/api/admin/stats')).status,
      401,
      'token is burned once misuse is detected'
    );
  });
  it('login rotates the session id (no fixation) and logout kills it server-side', async () => {
    const u = await H.newUser();
    const old = u.c.jar.og_session;
    const again = new Client(u.c.ip);
    again.jar.og_session = 'a'.repeat(43);
    const r = await again.post('/api/auth/login', { email: u.email, password: H.PW });
    assert.equal(r.status, 200);
    assert.notEqual(again.jar.og_session, 'a'.repeat(43));
    assert.notEqual(again.jar.og_session, old);
    const saved = again.jar.og_session;
    await again.post('/api/auth/logout', {});
    const replay = new Client();
    replay.jar.og_session = saved;
    assert.equal((await replay.get('/api/me')).json.user, null, 'replayed token must be dead');
  });
  it('wrong credentials: identical response for unknown user and wrong password (no enumeration)', async () => {
    const u = await H.newUser();
    const c = new Client();
    const a = await c.post('/api/auth/login', { email: u.email, password: 'wrong-password-1' });
    const b = await c.post('/api/auth/login', {
      email: 'ghost@nowhere.com',
      password: 'wrong-password-1',
    });
    assert.equal(a.status, b.status);
    assert.equal(a.json.message, b.json.message);
    const f1 = await new Client().post('/api/auth/forgot', { email: u.email });
    const f2 = await new Client().post('/api/auth/forgot', { email: 'ghost@nowhere.com' });
    // Forgot-password is deliberately open about unknown emails: the customer is told to sign up.
    assert.equal(f1.status, 200);
    assert.equal(f2.status, 404);
    assert.equal(f2.json.error, 'no_account');
    assert.equal(f2.json.message, 'Please create an account');
  });
  it('account lockout after repeated failures (even the right password is refused while locked)', async () => {
    const u = await H.newUser();
    const c = new Client();
    for (let i = 0; i < 4; i++)
      assert.equal(
        (await c.post('/api/auth/login', { email: u.email, password: 'bad-guess-' + i })).status,
        401
      );
    const fifth = await c.post('/api/auth/login', { email: u.email, password: 'bad-guess-4' });
    assert.equal(fifth.status, 429, 'the 5th wrong password pauses the account');
    const locked = await c.post('/api/auth/login', { email: u.email, password: H.PW });
    assert.equal(locked.status, 429);
    assert.ok(locked.headers['retry-after']);
  });
  it('per-IP rate limit on login returns 429', async () => {
    const c = new Client();
    let last;
    for (let i = 0; i < 14; i++)
      last = await c.post('/api/auth/login', {
        email: `nobody${i}@x.com`,
        password: 'whatever123',
      });
    assert.equal(last.status, 429);
  });
  it('X-Forwarded-For spoofing cannot dodge rate limits (only the trusted hop counts)', async () => {
    const real = H.nextIp();
    let last;
    for (let i = 0; i < 14; i++)
      last = await raw('POST', '/api/auth/login', {
        ip: `6.6.${i}.${i}, ${real}`,
        headers: {
          'Content-Type': 'application/json',
          'X-OG-Client': '1',
          Origin: `http://127.0.0.1:${H.port()}`,
        },
        body: JSON.stringify({ email: `n${i}@x.com`, password: 'abcdefgh1' }),
      });
    assert.equal(last.status, 429);
  });
  it('weak passwords are rejected; passwords are stored as salted scrypt, never plaintext', async () => {
    const c = new Client();
    for (const pw of [
      'password',
      '12345678',
      'short1',
      'onlyletters',
      '1234567890123',
      'a'.repeat(200) + '1',
    ])
      assert.equal(
        (
          await c.post('/api/auth/register', {
            name: 'Weak One',
            email: `w${Math.random().toString(36).slice(2)}@x.com`,
            password: pw,
            phone: '08012345678',
          })
        ).status,
        422,
        pw
      );
    const u = await H.newUser();
    const row = db.get('SELECT pass_hash FROM users WHERE email=?', u.email);
    assert.match(row.pass_hash, /^scrypt\$15\$8\$1\$/);
    assert.ok(!row.pass_hash.includes(H.PW));
    const a = db.get('SELECT pass_hash FROM admins LIMIT 1');
    assert.ok(!a.pass_hash.includes('Ogaga2008'));
  });
  it('mass assignment: privileged fields in the body are ignored', async () => {
    const u = await H.newUser({
      points: 99999,
      status: 'banned',
      role: 'admin',
      is_admin: true,
      id: 1,
      referral_code: 'HACK',
    });
    assert.equal(u.res.json.user.points, 0);
    const row = db.get('SELECT status, points, referral_code FROM users WHERE email=?', u.email);
    assert.equal(row.status, 'active');
    assert.equal(row.points, 0);
    assert.notEqual(row.referral_code, 'HACK');
    await u.c.patch('/api/me', {
      name: 'Still Me',
      points: 5000,
      status: 'banned',
      email: 'taken@over.com',
    });
    const after = db.get('SELECT status, points, email FROM users WHERE id=?', u.id);
    assert.equal(after.points, 0);
    assert.equal(after.status, 'active');
    assert.equal(after.email, u.email);
  });
  it('responses never expose password hashes or internal secrets', async () => {
    const u = await H.newUser();
    for (const r of [
      u.res,
      await u.c.get('/api/me'),
      await admin.get('/api/admin/users'),
      await admin.get('/api/admin/users/' + u.id),
      await admin.get('/api/admin/settings'),
      await admin.get('/api/admin/me'),
    ])
      assert.ok(!/pass_hash|scrypt\$|totp_secret/.test(r.text));
  });
  it('IDOR: customers cannot read or cancel other customers’ orders', async () => {
    const a = await H.newUser(),
      b = await H.newUser();
    const v = hoodie.variants[0].id;
    const o = (
      await a.c.post('/api/orders', H.order([{ variantId: v, qty: 1 }], { email: a.email }))
    ).json.order;
    assert.equal((await b.c.post('/api/orders/cancel', { code: o.code })).status, 404);
    assert.equal(
      (await b.c.post('/api/orders/track', { code: o.code, email: b.email })).status,
      404
    );
    assert.equal(
      (await new Client().post('/api/orders/track', { code: o.code, email: 'attacker@evil.com' }))
        .status,
      404
    );
    assert.equal((await b.c.get('/api/me/orders')).json.items.length, 0);
    assert.equal(
      (await a.c.post('/api/orders/track', { code: o.code, email: a.email })).status,
      200
    );
    assert.equal((await new Client().get('/api/orders/' + o.code)).status, 404);
    // order codes are unguessable
    assert.match(o.code, /^OG-[0-9A-Z]{8}$/);
  });
  it('banning a customer kills their live session immediately', async () => {
    const u = await H.newUser();
    assert.ok((await u.c.get('/api/me')).json.user);
    assert.equal((await admin.patch('/api/admin/users/' + u.id, { status: 'banned' })).status, 200);
    assert.equal((await u.c.get('/api/me')).json.user, null);
    assert.equal(
      (await new Client().post('/api/auth/login', { email: u.email, password: H.PW })).status,
      403
    );
  });
  it('password change signs out every other device', async () => {
    const u = await H.newUser();
    const other = new Client();
    await other.post('/api/auth/login', { email: u.email, password: H.PW });
    assert.ok((await other.get('/api/me')).json.user);
    assert.equal(
      (await u.c.post('/api/me/password', { current: H.PW, password: 'Another-Str0ng-One' }))
        .status,
      200
    );
    assert.equal((await other.get('/api/me')).json.user, null);
    assert.ok((await u.c.get('/api/me')).json.user, 'current device stays signed in');
    assert.equal(
      (await u.c.post('/api/me/password', { current: 'wrong', password: 'Third-Str0ng-One1' }))
        .status,
      403
    );
  });
  it('password reset by emailed code: single-use, hashed at rest, ignores a forged Host header', async () => {
    const u = await H.newUser();
    assert.equal(
      (
        await new Client().req('POST', '/api/auth/forgot', {
          json: { email: u.email },
          headers: { Host: 'evil.example', Origin: 'http://evil.example' },
        })
      ).status,
      421,
      'unknown Host refused outright'
    );
    const r = await new Client().req('POST', '/api/auth/forgot', {
      json: { email: u.email },
      headers: { 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(r.status, 200);
    const mail = db.get('SELECT body FROM outbox WHERE to_addr=? ORDER BY id DESC', u.email);
    assert.ok(mail && !/evil\.example/.test(mail.body), 'poisoned Host must not reach the email');
    const code = mail.body.match(/\b(\d{6})\b/)[1];
    assert.equal(
      db.get('SELECT 1 x FROM auth_codes WHERE hash=?', code),
      undefined,
      'the code itself is not stored'
    );
    const v = await new Client().post('/api/auth/forgot/verify', { email: u.email, code });
    assert.equal(v.status, 200);
    const ticket = v.json.ticket;
    assert.equal(
      db.get('SELECT 1 x FROM reset_tokens WHERE id=?', ticket),
      undefined,
      'ticket stored hashed'
    );
    assert.equal(
      (await new Client().post('/api/auth/reset', { ticket, password: 'Brand-New-Pass1' })).status,
      200
    );
    assert.equal(
      (await new Client().post('/api/auth/reset', { ticket, password: 'Hijack-Pass-123' })).status,
      400,
      'reuse must fail'
    );
    assert.equal(
      (await new Client().post('/api/auth/forgot/verify', { email: u.email, code })).status,
      400,
      'the code cannot be used twice'
    );
    assert.equal(
      (
        await new Client().post('/api/auth/reset', {
          ticket: 'x'.repeat(43),
          password: 'Hijack-Pass-123',
        })
      ).status,
      400
    );
  });
  it('admin 2FA (TOTP): required at login, wrong/replayed codes fail', async () => {
    const a = await H.adminLogin();
    const s = (await a.post('/api/admin/2fa/setup', {})).json;
    const step = Math.floor(Date.now() / 30000),
      code = (n) => sec.hotp(sec.b32dec(s.secret), step + n);
    assert.equal((await a.post('/api/admin/2fa/enable', { code: '000000' })).status, 422);
    assert.equal((await a.post('/api/admin/2fa/enable', { code: code(0) })).status, 200);
    const c = new Client();
    const need = await c.post('/api/admin/login', {
      username: 'adminname',
      password: 'Ogaga2008#',
    });
    assert.equal(need.json.needs2fa, true);
    assert.equal(c.jar.og_admin, undefined, 'no session before the second factor');
    assert.equal(
      (
        await c.post('/api/admin/login', {
          username: 'adminname',
          password: 'Ogaga2008#',
          code: '123456',
        })
      ).status,
      401
    );
    const ok = await c.post('/api/admin/login', {
      username: 'adminname',
      password: 'Ogaga2008#',
      code: code(1),
    });
    assert.equal(ok.status, 200);
    assert.equal(
      (
        await new Client().post('/api/admin/login', {
          username: 'adminname',
          password: 'Ogaga2008#',
          code: code(1),
        })
      ).status,
      401,
      'replayed code rejected'
    );
    assert.notEqual(
      db.get('SELECT totp_secret FROM admins LIMIT 1').totp_secret,
      s.secret,
      'secret encrypted at rest'
    );
    H.resetAdmin();
    admin = await H.adminLogin();
  });
  it('admin brute force is throttled and locked', async () => {
    const c = new Client();
    let lastStatus;
    for (let i = 0; i < 6; i++)
      lastStatus = (
        await c.post('/api/admin/login', { username: 'adminname', password: 'guess-' + i })
      ).status;
    assert.equal(lastStatus, 429);
    assert.equal(
      (
        await new Client().post('/api/admin/login', {
          username: 'adminname',
          password: 'Ogaga2008#',
        })
      ).status,
      429,
      'real password refused while locked'
    );
    assert.ok(
      db.get("SELECT 1 x FROM audit_log WHERE action='admin_login_failed'"),
      'failed attempts audited'
    );
    H.resetAdmin();
    admin = await H.adminLogin();
  });
});

describe('Price, stock & business-logic tampering', () => {
  it('client-supplied prices / totals / discounts are ignored', async () => {
    const v = hoodie.variants[0].id;
    const r = await (
      await H.user()
    ).post('/api/orders', {
      ...H.order([{ variantId: v, qty: 1, price: 1, unit: 1, unit_price: 1 }]),
      total: 1,
      subtotal: 1,
      discount: 999999,
      shipping: 0,
      price: 1,
    });
    assert.equal(r.status, 201);
    const dbo = db.get('SELECT * FROM orders WHERE code=?', r.json.order.code);
    assert.ok(
      dbo.total >= 1530000,
      'total must be the real price (₦15,300) + delivery: ' + dbo.total
    );
    assert.equal(dbo.total, 1530000 + 250000);
  });
  it('invalid quantities are rejected', async () => {
    const v = hoodie.variants[0].id;
    for (const qty of [
      0,
      -1,
      -999,
      1.5,
      21,
      1e9,
      '1; DROP TABLE orders',
      'abc',
      null,
      [],
      {},
      true,
      NaN,
      Infinity,
      2 ** 53,
    ]) {
      const r = await (await H.user()).post('/api/orders', H.order([{ variantId: v, qty }]));
      assert.ok(r.status >= 400 && r.status < 500, `qty=${String(qty)} -> ${r.status}`);
    }
    assert.equal((await (await H.user()).post('/api/orders', H.order([]))).status, 422);
    assert.equal(
      (
        await (
          await H.user()
        ).post('/api/orders', H.order(Array.from({ length: 41 }, () => ({ variantId: v, qty: 1 }))))
      ).status,
      422
    );
    assert.equal((await (await H.user()).post('/api/orders', H.order('nope'))).status, 422);
  });
  it('cannot order drafts, archived or not-yet-dropped products, or unknown variants', async () => {
    const draft = await H.mkProduct(admin, { status: 'draft' });
    const future = await H.mkProduct(admin, { status: 'active', drop_at: Date.now() + 864e5 });
    const c = await H.user();
    for (const p of [draft, future])
      assert.equal(
        (await c.post('/api/orders', H.order([{ variantId: p.variants[0].id, qty: 1 }]))).status,
        409
      );
    assert.equal(
      (await c.post('/api/orders', H.order([{ variantId: 99999999, qty: 1 }]))).status,
      409
    );
    assert.equal(
      (await c.get('/api/products/' + draft.slug)).status,
      404,
      'drafts invisible to the public'
    );
    assert.equal(
      (await new Client().post('/api/orders', H.order([{ variantId: 1, qty: 1 }]))).status,
      401,
      'anonymous order refused'
    );
  });
  it('cannot buy more than stock; stock can never go negative', async () => {
    const p = await H.mkProduct(admin, { variants: [{ size: 'M', color: '', sku: '', stock: 2 }] });
    const r = await (
      await H.user()
    ).post('/api/orders', H.order([{ variantId: p.variants[0].id, qty: 3 }]));
    assert.equal(r.status, 409);
    assert.equal(db.get('SELECT stock FROM variants WHERE id=?', p.variants[0].id).stock, 2);
    assert.throws(
      () => db.run('UPDATE variants SET stock=-1 WHERE id=?', p.variants[0].id),
      /CHECK/
    );
  });
  it('RACE: 12 simultaneous buyers of the last unit → exactly one order succeeds', async () => {
    const p = await H.mkProduct(admin, { variants: [{ size: 'M', color: '', sku: '', stock: 1 }] });
    const rs = await Promise.all(
      Array.from({ length: 12 }, async (_, i) =>
        (await H.user()).post(
          '/api/orders',
          H.order([{ variantId: p.variants[0].id, qty: 1 }], { email: `race${i}@x.com` })
        )
      )
    );
    assert.equal(rs.filter((r) => r.status === 201).length, 1);
    assert.equal(rs.filter((r) => r.status === 409).length, 11);
    assert.equal(db.get('SELECT stock FROM variants WHERE id=?', p.variants[0].id).stock, 0);
    assert.equal(db.get('SELECT sold FROM products WHERE id=?', p.id).sold, 1);
  });
  it('RACE: single-use coupon cannot be redeemed twice concurrently', async () => {
    const code = 'ONCE' + Date.now().toString(36).toUpperCase();
    assert.equal(
      (
        await admin.post('/api/admin/coupons', {
          code,
          type: 'percent',
          value: 10,
          max_uses: 1,
          one_per_customer: false,
        })
      ).status,
      201
    );
    const p = await H.mkProduct(admin, {
      variants: [{ size: 'M', color: '', sku: '', stock: 50 }],
    });
    const rs = await Promise.all(
      Array.from({ length: 8 }, async (_, i) =>
        (await H.user()).post(
          '/api/orders',
          H.order([{ variantId: p.variants[0].id, qty: 1 }], {
            email: `cp${i}@x.com`,
            coupon: code,
          })
        )
      )
    );
    assert.equal(rs.filter((r) => r.status === 201).length, 1);
    assert.equal(db.get('SELECT uses FROM coupons WHERE code=?', code).uses, 1);
  });
  it('RACE: loyalty points cannot be double-spent', async () => {
    const u = await H.newUser();
    await admin.post(`/api/admin/users/${u.id}/points`, { delta: 1000, reason: 'test grant' });
    const p = await H.mkProduct(admin, {
      price: 50000000,
      variants: [{ size: 'M', color: '', sku: '', stock: 50 }],
    });
    const rs = await Promise.all(
      Array.from({ length: 6 }, () =>
        u.c.post(
          '/api/orders',
          H.order([{ variantId: p.variants[0].id, qty: 1 }], { email: u.email, usePoints: true })
        )
      )
    );
    const ok = rs.filter((r) => r.status === 201).length;
    const row = db.get('SELECT points FROM users WHERE id=?', u.id);
    const spent = db.get(
      'SELECT COALESCE(SUM(points_used),0) n FROM orders WHERE user_id=?',
      u.id
    ).n;
    assert.ok(row.points >= 0, 'balance never negative');
    assert.equal(row.points + spent, 1000);
    assert.ok(ok >= 1);
  });
  it('coupon rules hold: expired, inactive, min-spend, one-per-customer', async () => {
    const mk = (o) => admin.post('/api/admin/coupons', { type: 'percent', value: 10, ...o });
    const t = Date.now().toString(36).toUpperCase();
    await mk({ code: 'EXP' + t, expires_at: Date.now() - 1000 });
    await mk({ code: 'OFF' + t, active: false });
    await mk({ code: 'MIN' + t, min_spend: 99999900 });
    await mk({ code: 'ONE' + t, one_per_customer: true });
    const v = hoodie.variants[0].id;
    for (const c of ['EXP', 'OFF', 'MIN'])
      assert.equal(
        (
          await (
            await H.user()
          ).post('/api/orders', H.order([{ variantId: v, qty: 1 }], { coupon: c + t }))
        ).status,
        422,
        c
      );
    const mail = `loyal${t}@x.com`;
    const oc = await H.user();
    assert.equal(
      (
        await oc.post(
          '/api/orders',
          H.order([{ variantId: v, qty: 1 }], { coupon: 'ONE' + t, email: mail })
        )
      ).status,
      201
    );
    assert.equal(
      (
        await oc.post(
          '/api/orders',
          H.order([{ variantId: v, qty: 1 }], { coupon: 'one' + t, email: mail })
        )
      ).status,
      422,
      'case-insensitive reuse blocked'
    );
  });
  it('order state machine: no illegal transitions, no double-restock, no double points', async () => {
    const u = await H.newUser();
    const p = await H.mkProduct(admin, { variants: [{ size: 'M', color: '', sku: '', stock: 5 }] });
    const o = (
      await u.c.post(
        '/api/orders',
        H.order([{ variantId: p.variants[0].id, qty: 2 }], { email: u.email })
      )
    ).json.order;
    const id = db.get('SELECT id FROM orders WHERE code=?', o.code).id;
    assert.equal(db.get('SELECT stock FROM variants WHERE id=?', p.variants[0].id).stock, 3);
    assert.equal(
      (await admin.patch(`/api/admin/orders/${id}/status`, { status: 'delivered' })).status,
      409,
      'pending → delivered is illegal'
    );
    assert.equal(
      (await admin.patch(`/api/admin/orders/${id}/status`, { status: 'cancelled' })).status,
      200
    );
    assert.equal(db.get('SELECT stock FROM variants WHERE id=?', p.variants[0].id).stock, 5);
    assert.equal(
      (await admin.patch(`/api/admin/orders/${id}/status`, { status: 'cancelled' })).status,
      409,
      'second cancel refused'
    );
    assert.equal(
      (await admin.patch(`/api/admin/orders/${id}/status`, { status: 'shipped' })).status,
      409
    );
    assert.equal(
      db.get('SELECT stock FROM variants WHERE id=?', p.variants[0].id).stock,
      5,
      'stock restored exactly once'
    );
    assert.equal(
      (await admin.patch(`/api/admin/orders/${id}/payment`, { payment_status: 'paid' })).status,
      409,
      'cancelled order cannot be marked paid'
    );
    assert.equal(
      (await admin.patch(`/api/admin/orders/${id}/status`, { status: 'hacked' })).status,
      422
    );
  });
  it('customers can only cancel pending orders', async () => {
    const u = await H.newUser();
    const p = await H.mkProduct(admin);
    const o = (
      await u.c.post(
        '/api/orders',
        H.order([{ variantId: p.variants[0].id, qty: 1 }], { email: u.email })
      )
    ).json.order;
    const id = db.get('SELECT id FROM orders WHERE code=?', o.code).id;
    await admin.patch(`/api/admin/orders/${id}/status`, { status: 'confirmed' });
    assert.equal((await u.c.post('/api/orders/cancel', { code: o.code })).status, 409);
  });
  it('admin-only numeric fields are bounded (no overflow / negative prices)', async () => {
    for (const price of [-100, 0, 1e15, 'free', null, 99.5, NaN]) {
      const r = await admin.post('/api/admin/products', {
        name: 'Bad Price',
        price,
        status: 'draft',
        variants: [{ size: 'M', stock: 1 }],
      });
      assert.equal(r.status, 422, String(price));
    }
    assert.equal(
      (
        await admin.post('/api/admin/products', {
          name: 'Bad Disc',
          price: 100000,
          discount_pct: 95,
          variants: [{ size: 'M', stock: 1 }],
        })
      ).status,
      422
    );
    assert.equal(
      (
        await admin.post('/api/admin/products', {
          name: 'Bad Stock',
          price: 100000,
          variants: [{ size: 'M', stock: -5 }],
        })
      ).status,
      422
    );
  });
});

describe('Uploads', () => {
  const up = (buf, type, c = admin) =>
    c.req('POST', '/api/admin/upload', { body: buf, ctype: type });
  it('requires an admin session', async () => {
    assert.equal((await up(H.PNG, 'image/png', new Client())).status, 401);
    const u = await H.newUser();
    assert.equal((await up(H.PNG, 'image/png', u.c)).status, 401);
  });
  it('accepts a real image and serves it safely', async () => {
    const r = await up(H.PNG, 'image/png');
    assert.equal(r.status, 201);
    assert.match(r.json.path, /^\/uploads\/[a-f0-9]{28}\.png$/);
    const g = await new Client().get(r.json.path);
    assert.equal(g.status, 200);
    assert.equal(g.headers['content-type'], 'image/png');
    assert.equal(g.headers['x-content-type-options'], 'nosniff');
    assert.match(g.headers['content-security-policy'], /sandbox/);
  });
  it('rejects SVG, HTML, PHP, scripts, polyglots, spoofed types and empty files', async () => {
    const cases = [
      [
        'svg',
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'.padEnd(80, ' ')
        ),
        'image/svg+xml',
      ],
      ['html', Buffer.from('<html><script>alert(1)</script></html>'.padEnd(80, ' ')), 'text/html'],
      [
        'php as png',
        Buffer.concat([H.PNG, Buffer.from('<?php system($_GET["c"]); ?>')]),
        'image/png',
      ],
      [
        'script in png',
        Buffer.concat([H.PNG, Buffer.from('<script>alert(1)</script>')]),
        'image/png',
      ],
      ['gif polyglot', Buffer.from('GIF89a<script>alert(1)</script>'.padEnd(80, ' ')), 'image/gif'],
      ['exe', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)]), 'image/png'],
      ['type mismatch', H.PNG, 'image/jpeg'],
      ['no type', H.PNG, 'application/octet-stream'],
    ];
    for (const [n, buf, type] of cases)
      assert.ok([415, 422].includes((await up(buf, type)).status), n);
    assert.equal((await up(Buffer.alloc(0), 'image/png')).status, 422);
    assert.equal((await up(Buffer.alloc(10), 'image/png')).status, 422);
  });
  it('rejects oversized uploads before buffering them', async () => {
    assert.equal(
      (await up(Buffer.concat([H.PNG, Buffer.alloc(7 * 1024 * 1024)]), 'image/png')).status,
      413
    );
  });
  it('product image paths cannot point outside the allowed folders', async () => {
    for (const img of [
      '/uploads/../../etc/passwd',
      'https://evil.example/x.png',
      'javascript:alert(1)',
      '//evil.example/x.png',
      '/uploads/a.svg\0.png',
      '/shop/app.js',
      'data:image/png;base64,AAAA',
      '/uploads/' + 'a'.repeat(200),
    ]) {
      assert.equal(
        (
          await admin.post('/api/admin/products', {
            name: 'Img Test',
            price: 100000,
            status: 'draft',
            images: [img],
            variants: [{ size: 'M', stock: 1 }],
          })
        ).status,
        422,
        img
      );
    }
  });
});

describe('Path traversal, static files & server hardening', () => {
  const PATHS = [
    '/../server.js',
    '/%2e%2e/server.js',
    '/%2e%2e%2fserver.js',
    '/assets/../../server.js',
    '/assets/%2e%2e/%2e%2e/.env',
    '/.env',
    '/.git/config',
    '/data/og.db',
    '/data/.secret',
    '/lib/db.js',
    '/routes/admin.js',
    '/package.json',
    '/tests/helpers.js',
    '/shop/../../.env',
    '/shop/%2e%2e/%2e%2e/.env',
    '/uploads/..%2f..%2fdata%2fog.db',
    '/uploads/../data/og.db',
    '/assets/fonts/..%5c..%5cserver.js',
    '/assets/logo.svg%00.png',
    '//etc/passwd',
    '/assets//..//..//server.js',
    '/_a/../../.env',
    '/_a/%2e%2e/index.html',
    '/assets/.hidden',
    '/assets/css/',
    '/..%252fserver.js',
    '/shop/.env',
    '/uploads/.secret',
  ];
  for (const p of PATHS)
    it(`blocks ${p}`, async () => {
      const r = await raw('GET', p);
      assert.ok([400, 403, 404, 301, 302].includes(r.status), `${p} -> ${r.status}`);
      assert.ok(!SENSITIVE.test(r.text), `${p} leaked content`);
    });
  it('rejects non-GET methods on static paths and unsupported verbs', async () => {
    assert.equal((await raw('POST', '/')).status, 405);
    assert.equal((await raw('PUT', '/shop/')).status, 405);
    assert.equal((await raw('TRACE', '/')).status, 405);
    assert.equal((await new Client().req('PUT', '/api/config', { json: {} })).status, 405);
  });
  it('overlong URLs / headers / bodies are refused', async () => {
    assert.equal((await raw('GET', '/' + 'a'.repeat(3000))).status, 414);
    const big = await new Client().req('POST', '/api/auth/login', {
      body: JSON.stringify({ email: 'a@b.com', password: 'x'.repeat(70000) }),
      ctype: 'application/json',
    });
    assert.equal(big.status, 413);
    const bigAdmin = await admin.req('POST', '/api/admin/categories', {
      body: JSON.stringify({ name: 'x'.repeat(300000) }),
      ctype: 'application/json',
    });
    assert.equal(bigAdmin.status, 413);
  });
  it('malformed JSON, arrays and wrong content-types are handled cleanly', async () => {
    const c = new Client();
    assert.equal(
      (await c.req('POST', '/api/subscribe', { body: '{"email":', ctype: 'application/json' }))
        .status,
      400
    );
    assert.equal(
      (await c.req('POST', '/api/subscribe', { body: '[1,2,3]', ctype: 'application/json' }))
        .status,
      400
    );
    assert.equal(
      (await c.req('POST', '/api/subscribe', { body: 'null', ctype: 'application/json' })).status,
      400
    );
    assert.equal(
      (await c.req('POST', '/api/subscribe', { body: '"str"', ctype: 'application/json' })).status,
      400
    );
  });
  it('prototype pollution payloads do nothing', async () => {
    const c = new Client();
    await c.req('POST', '/api/contact', {
      body: '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},"name":"Proto Test","email":"p@x.com","message":"prototype pollution test"}',
      ctype: 'application/json',
    });
    await c.req('POST', '/api/subscribe', {
      body: '{"__proto__":{"isAdmin":true},"email":"p@x.com"}',
      ctype: 'application/json',
    });
    assert.equal({}.polluted, undefined);
    assert.equal({}.isAdmin, undefined);
    assert.equal(
      (
        await new Client().get(
          '/api/admin/stats?__proto__[admin]=1&constructor[prototype][admin]=1'
        )
      ).status,
      401
    );
  });
  it('ReDoS-style and huge inputs return quickly', async () => {
    const t = Date.now();
    await new Client().post('/api/subscribe', { email: 'a'.repeat(100000) + '@x.com' });
    await new Client().post('/api/subscribe', {
      email: 'a.'.repeat(5000) + '@' + 'b.'.repeat(5000) + 'com',
    });
    await new Client().get('/api/products?q=' + 'a'.repeat(190));
    assert.ok(Date.now() - t < 2500, 'took ' + (Date.now() - t));
  });
  it('invalid percent-encoding / weird URLs never crash the server', async () => {
    for (const p of [
      '/%',
      '/%zz',
      '/api/products/%E0%A4%A',
      '/api/%00',
      '/shop/%C0%AE%C0%AE/',
      '/?a=%',
      '/api/products?q=%FF%FE',
    ]) {
      const r = await raw('GET', p);
      assert.ok(r.status < 500, `${p} -> ${r.status}`);
    }
    assert.equal((await new Client().get('/api/config')).status, 200, 'server still alive');
  });
  it('CSV exports neutralise spreadsheet formula injection', async () => {
    await H.mkProduct(admin, { name: '=HYPERLINK("http://evil.example","click")' });
    await H.mkProduct(admin, { name: '+cmd|calc!A1' });
    const r = await admin.get('/api/admin/export/products');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /text\/csv/);
    assert.match(r.headers['content-disposition'], /attachment/);
    assert.ok(r.text.includes("'=HYPERLINK") && r.text.includes("'+cmd"));
    assert.ok(!/(^|,)=HYPERLINK/m.test(r.text) && !/(^|,)\+cmd/m.test(r.text));
    assert.ok([400, 404].includes((await admin.get('/api/admin/export/..%2f..%2fetc')).status));
    assert.equal((await admin.get('/api/admin/export/constructor')).status, 404);
  });
  it('the audit log records sensitive admin actions', async () => {
    const r = await admin.get('/api/admin/audit?limit=100');
    const actions = new Set(r.json.items.map((i) => i.action));
    for (const a of ['admin_login', 'product_created', 'order_status', 'export'])
      assert.ok(actions.has(a), 'missing audit entry: ' + a);
  });
});
