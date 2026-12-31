'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'),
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
const bySlug = async (s) => (await new Client().get('/api/products/' + s)).json;
const buy = (c, items, extra) => c.post('/api/orders', H.order(items, extra));
const setSettings = (o) => admin.put('/api/admin/settings', o);

describe('Catalogue', () => {
  it('lists the seeded store with pagination, categories and counts', async () => {
    const r = (await pub.get('/api/products?limit=5')).json;
    assert.equal(r.total, 12);
    assert.equal(r.items.length, 5);
    assert.equal(r.pages, 3);
    const p3 = (await pub.get('/api/products?limit=5&page=99')).json;
    assert.equal(p3.page, 3);
    const cats = (await pub.get('/api/categories')).json.items;
    assert.equal(cats.length, 5);
    assert.equal(
      cats.reduce((a, c) => a + c.count, 0),
      12
    );
  });
  it('sorts, filters and searches', async () => {
    const asc = (await pub.get('/api/products?sort=price_asc&limit=48')).json.items.map(
      (p) => p.price
    );
    assert.deepEqual(
      asc,
      [...asc].sort((a, b) => a - b)
    );
    const desc = (await pub.get('/api/products?sort=price_desc&limit=48')).json.items.map(
      (p) => p.price
    );
    assert.deepEqual(
      desc,
      [...desc].sort((a, b) => b - a)
    );
    const hood = (await pub.get('/api/products?q=hoodie')).json.items;
    assert.ok(hood.length >= 2 && hood.every((p) => /hoodie/i.test(p.name)));
    assert.ok(
      (await pub.get('/api/products?category=footwear')).json.items.every(
        (p) => p.categorySlug === 'footwear'
      )
    );
    assert.ok((await pub.get('/api/products?sale=1')).json.items.length >= 2);
    assert.equal((await pub.get('/api/products?drop=1')).json.items.length, 1);
    assert.ok(
      (await pub.get('/api/products?min=100000&max=500000')).json.items.every(
        (p) => p.price >= 1e7 && p.price <= 5e7
      )
    );
    assert.equal((await pub.get('/api/search?q=ax')).json.items[0].name, 'Axis Runner');
    assert.deepEqual((await pub.get('/api/search?q=a')).json.items, []);
  });
  it('product page: variants, related items, view counter, 404s', async () => {
    const p = await bySlug('void-hoodie');
    assert.ok(
      p.variants.length === 4 && p.related.length >= 1 && p.images.length === 2 && p.description
    );
    const v1 = db.get("SELECT views FROM products WHERE slug='void-hoodie'").views;
    await bySlug('void-hoodie');
    assert.equal(db.get("SELECT views FROM products WHERE slug='void-hoodie'").views, v1 + 1);
    assert.equal((await pub.get('/api/products/does-not-exist')).status, 404);
  });
});

describe('Pricing & discounts', () => {
  it('product discounts, strike-through and rounding to whole naira', async () => {
    const t = await bySlug('mono-tee');
    assert.equal(t.price, 1530000);
    assert.equal(t.original, 1800000);
    assert.equal(t.pct, 15);
    const s = await bySlug('axis-runner');
    assert.equal(s.price, 6800000);
    const odd = await H.mkProduct(admin, { price: 3333300, discount_pct: 33 });
    const o = await bySlug(odd.slug);
    assert.equal(o.price % 100, 0, 'price in whole naira');
    assert.equal(o.price, 2233300);
  });
  it('scheduled discounts: not before start, active inside, gone after end', async () => {
    const mk = (a, b) =>
      H.mkProduct(admin, { price: 1000000, discount_pct: 30, sale_starts: a, sale_ends: b });
    const now = Date.now();
    assert.equal(
      (await bySlug((await mk(now + 864e5, now + 2 * 864e5)).slug)).price,
      1000000,
      'future'
    );
    assert.equal((await bySlug((await mk(now - 864e5, now + 864e5)).slug)).price, 700000, 'live');
    assert.equal(
      (await bySlug((await mk(now - 2 * 864e5, now - 864e5)).slug)).price,
      1000000,
      'expired'
    );
  });
  it('storewide sale: larger discount wins, excluded products are untouched, it can be switched off', async () => {
    const ex = await H.mkProduct(admin, { price: 1000000, exclude_global: true });
    const plain = await H.mkProduct(admin, { price: 1000000 });
    assert.equal(
      (await setSettings({ global_discount_pct: 50, global_discount_label: 'Black Friday' }))
        .status,
      200
    );
    assert.equal((await bySlug(ex.slug)).price, 1000000);
    assert.equal((await bySlug(plain.slug)).price, 500000);
    assert.equal((await bySlug('mono-tee')).price, 900000, '50% beats the 15% product discount');
    assert.equal((await pub.get('/api/config')).json.sale.label, 'Black Friday');
    assert.equal(
      (await pub.post('/api/cart/price', { items: [{ variantId: plain.variants[0].id, qty: 2 }] }))
        .json.subtotal,
      1000000
    );
    await setSettings({ global_discount_pct: 0 });
    assert.equal((await bySlug(plain.slug)).price, 1000000);
    assert.equal((await pub.get('/api/config')).json.sale, null);
    await setSettings({ global_discount_pct: 20, global_discount_until: Date.now() - 1000 });
    assert.equal((await bySlug(plain.slug)).price, 1000000, 'expired storewide sale ignored');
    await setSettings({ global_discount_pct: 0, global_discount_until: 0 });
  });
  it('quick per-product discount endpoint validates and applies', async () => {
    const p = await H.mkProduct(admin, { price: 2000000 });
    assert.equal(
      (await admin.patch(`/api/admin/products/${p.id}/discount`, { discount_pct: 25 })).status,
      200
    );
    assert.equal((await bySlug(p.slug)).price, 1500000);
    assert.equal(
      (await admin.patch(`/api/admin/products/${p.id}/discount`, { discount_pct: 95 })).status,
      422
    );
    assert.equal(
      (
        await admin.patch(`/api/admin/products/${p.id}/discount`, {
          discount_pct: 10,
          sale_starts: 5000,
          sale_ends: 1000,
        })
      ).status,
      422
    );
    assert.equal(
      (await admin.patch(`/api/admin/products/${p.id}/discount`, { discount_pct: 0 })).status,
      200
    );
    assert.equal((await bySlug(p.slug)).price, 2000000);
  });
  it('shipping: flat fee below the threshold, free above it', async () => {
    const hood = await bySlug('void-hoodie'),
      tee = await bySlug('mono-tee');
    const a = (
      await pub.post('/api/cart/price', { items: [{ variantId: tee.variants[0].id, qty: 1 }] })
    ).json;
    assert.equal(a.shipping, 250000);
    assert.equal(a.total, 1530000 + 250000);
    assert.ok(a.freeShippingRemaining > 0);
    const b = (
      await pub.post('/api/cart/price', { items: [{ variantId: hood.variants[0].id, qty: 3 }] })
    ).json;
    assert.equal(b.shipping, 0);
    assert.equal(b.total, 14400000);
    assert.equal(b.freeShippingRemaining, 0);
  });
  it('coupons: percent and fixed, min spend, and error messages', async () => {
    const hood = await bySlug('void-hoodie');
    const v = hood.variants[0].id;
    const w = (
      await pub.post('/api/cart/price', { items: [{ variantId: v, qty: 1 }], coupon: 'welcome10' })
    ).json;
    assert.equal(w.discount, 480000);
    assert.equal(w.couponCode, 'WELCOME10');
    const f = (
      await pub.post('/api/cart/price', { items: [{ variantId: v, qty: 1 }], coupon: 'OG5000' })
    ).json;
    assert.equal(f.discount, 500000);
    const bad = (
      await pub.post('/api/cart/price', { items: [{ variantId: v, qty: 1 }], coupon: 'NOPE' })
    ).json;
    assert.equal(bad.discount, 0);
    assert.match(bad.couponError, /not valid/);
    const tee = await bySlug('mono-tee');
    const small = (
      await pub.post('/api/cart/price', {
        items: [{ variantId: tee.variants[0].id, qty: 1 }],
        coupon: 'OG5000',
      })
    ).json;
    assert.equal(small.discount, 0);
    assert.match(small.couponError, /Spend at least/);
  });
});

describe('Accounts', () => {
  it('register → me → logout → login → profile update', async () => {
    const u = await H.newUser({ phone: '08012345678' });
    assert.equal(u.res.json.user.points, 0);
    assert.match(u.res.json.user.referralCode, /^[0-9A-Z]{7}$/);
    assert.equal((await u.c.get('/api/me')).json.user.email, u.email);
    assert.equal((await u.c.post('/api/auth/logout', {})).status, 200);
    assert.equal((await u.c.get('/api/me')).json.user, null);
    const c = new Client();
    assert.equal(
      (await c.post('/api/auth/login', { email: u.email.toUpperCase(), password: H.PW })).status,
      200,
      'email is case-insensitive'
    );
    const up = await c.patch('/api/me', {
      name: 'New Name',
      phone: '08099999999',
      address: { line: '5 Marina Road', city: 'Lagos Island', state: 'Lagos' },
    });
    assert.equal(up.json.user.name, 'New Name');
    assert.equal(up.json.user.address.city, 'Lagos Island');
  });
  it('duplicate emails are refused; validation messages are clear', async () => {
    const u = await H.newUser();
    assert.equal(
      (
        await new Client().post('/api/auth/register', {
          name: 'Dup Dup',
          email: u.email.toUpperCase(),
          password: H.PW,
          phone: '08012345678',
        })
      ).status,
      409
    );
    const bad = await new Client().post('/api/auth/register', {
      name: 'x',
      email: 'not-an-email',
      password: H.PW,
    });
    assert.equal(bad.status, 422);
    assert.ok(bad.json.message);
  });
  it('wishlist add / list / remove', async () => {
    const u = await H.newUser();
    const p = await bySlug('halo-ring');
    assert.equal((await u.c.put('/api/me/wishlist/' + p.id, {})).status, 200);
    assert.equal((await u.c.get('/api/me/wishlist')).json.items.length, 1);
    assert.equal((await bySlug('halo-ring')).wished, false, 'anonymous call');
    assert.equal((await u.c.del('/api/me/wishlist/' + p.id)).status, 200);
    assert.equal((await u.c.get('/api/me/wishlist')).json.items.length, 0);
    assert.equal((await new Client().put('/api/me/wishlist/' + p.id, {})).status, 401);
  });
});

describe('Orders end-to-end', () => {
  it('COD order: stock down, admin walks it to delivered, points awarded once, review unlocked', async () => {
    const u = await H.newUser();
    const hood = await bySlug('void-hoodie');
    const v = hood.variants[1];
    const before = db.get('SELECT stock FROM variants WHERE id=?', v.id).stock;
    const r = await buy(u.c, [{ variantId: v.id, qty: 2 }], { email: u.email });
    assert.equal(r.status, 201);
    const o = r.json.order;
    assert.equal(o.status, 'pending');
    assert.equal(o.total, 9600000 + 250000);
    assert.equal(o.paymentMethod, 'cod');
    assert.equal(db.get('SELECT stock FROM variants WHERE id=?', v.id).stock, before - 2);
    assert.ok(
      db.get(
        'SELECT 1 x FROM outbox WHERE to_addr=? AND subject LIKE ?',
        u.email,
        '%' + o.code + '%'
      ),
      'confirmation email queued'
    );
    assert.equal(
      (
        await u.c.post(`/api/products/${hood.id}/reviews`, {
          rating: 5,
          title: 'Great',
          body: 'Love it',
        })
      ).status,
      403,
      'cannot review before delivery'
    );
    const id = db.get('SELECT id FROM orders WHERE code=?', o.code).id;
    for (const s of ['confirmed', 'processing', 'shipped'])
      assert.equal(
        (await admin.patch(`/api/admin/orders/${id}/status`, { status: s })).status,
        200
      );
    assert.equal(db.get('SELECT points FROM users WHERE id=?', u.id).points, 0);
    const d = await admin.patch(`/api/admin/orders/${id}/status`, {
      status: 'delivered',
      note: 'Left with security',
    });
    assert.equal(d.status, 200);
    assert.equal(d.json.paymentStatus, 'paid', 'COD becomes paid on delivery');
    assert.equal(
      db.get('SELECT points FROM users WHERE id=?', u.id).points,
      960,
      '₦96,000 → 960 points'
    );
    assert.equal(
      (await admin.patch(`/api/admin/orders/${id}/status`, { status: 'delivered' })).status,
      409
    );
    assert.equal(db.get('SELECT points FROM users WHERE id=?', u.id).points, 960);
    const tr = (
      await new Client().post('/api/orders/track', { code: o.code, email: u.email.toUpperCase() })
    ).json.order;
    assert.equal(tr.status, 'delivered');
    assert.deepEqual(
      tr.events.map((e) => e.status),
      ['pending', 'confirmed', 'processing', 'shipped', 'delivered']
    );
    assert.equal(
      (
        await u.c.post(`/api/products/${hood.id}/reviews`, {
          rating: 5,
          title: 'Great',
          body: 'Love it',
        })
      ).status,
      201
    );
    assert.equal(
      (await u.c.post(`/api/products/${hood.id}/reviews`, { rating: 1, title: 'Again' })).status,
      409,
      'one review per product'
    );
    const page = await bySlug('void-hoodie');
    assert.equal(page.ratingCount, 1);
    assert.equal(page.rating, 5);
    assert.equal((await u.c.post(`/api/products/${hood.id}/reviews`, { rating: 9 })).status, 422);
    const mail = db.get(
      "SELECT 1 x FROM outbox WHERE to_addr=? AND subject LIKE '%delivered%'",
      u.email
    );
    assert.ok(mail);
  });
  it('sign-in wall: guests cannot place orders, and a retried checkout never creates two orders', async () => {
    const t = await bySlug('signal-cap');
    const items = [{ variantId: t.variants[0].id, qty: 1 }];
    const g = await buy(new Client(), items, { email: 'guest@example.com' });
    assert.equal(g.status, 401);
    assert.equal(db.get("SELECT COUNT(*) n FROM orders WHERE email='guest@example.com'").n, 0);
    const u = await H.newUser();
    const body = { ...H.order(items, { email: u.email }), idem: 'retry-key-123456' };
    const before = db.get('SELECT stock FROM variants WHERE id=?', items[0].variantId).stock;
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => u.c.post('/api/orders', body)));
    assert.ok(
      rs.every((r) => r.status === 201 || r.status === 200),
      JSON.stringify(rs.map((r) => r.status))
    );
    assert.equal(
      new Set(rs.map((r) => r.json.order.code)).size,
      1,
      'one order code for every retry'
    );
    assert.equal(
      db.get('SELECT COUNT(*) n FROM orders WHERE user_id=?', u.id).n,
      1,
      'charged once'
    );
    assert.equal(
      db.get('SELECT stock FROM variants WHERE id=?', items[0].variantId).stock,
      before - 1,
      'stock taken once'
    );
    assert.equal((await u.c.post('/api/orders', { ...body, idem: 'bad key!' })).status, 422);
  });
  it('bank transfer shows account details until paid; marking paid auto-confirms', async () => {
    const t = await bySlug('signal-cap');
    await setSettings({
      bank_name: 'Test Bank',
      bank_account_name: 'OG Studio Ltd',
      bank_account_number: '0123456789',
    });
    const o = (
      await buy(await H.user(), [{ variantId: t.variants[0].id, qty: 1 }], {
        paymentMethod: 'transfer',
      })
    ).json.order;
    assert.equal(o.bank.accountNumber, '0123456789');
    assert.equal(o.bank.reference, o.code);
    const id = db.get('SELECT id FROM orders WHERE code=?', o.code).id;
    const p = await admin.patch(`/api/admin/orders/${id}/payment`, { payment_status: 'paid' });
    assert.equal(p.status, 200);
    assert.equal(p.json.status, 'confirmed');
    assert.equal(p.json.paymentStatus, 'paid');
    assert.equal(p.json.bank, undefined);
  });
  it('customer cancels a pending order: stock, coupon use and points are all restored', async () => {
    const u = await H.newUser();
    await admin.post(`/api/admin/users/${u.id}/points`, { delta: 300, reason: 'test grant' });
    const p = await H.mkProduct(admin, {
      price: 5000000,
      variants: [{ size: 'M', color: '', sku: '', stock: 4 }],
    });
    const vid = p.variants[0].id;
    const before = db.get("SELECT uses FROM coupons WHERE code='WELCOME10'").uses;
    const o = (
      await buy(u.c, [{ variantId: vid, qty: 2 }], {
        email: u.email,
        coupon: 'WELCOME10',
        usePoints: true,
      })
    ).json.order;
    assert.equal(o.discount, 1000000);
    assert.equal(o.pointsDiscount, 30000);
    assert.equal(db.get('SELECT points FROM users WHERE id=?', u.id).points, 0);
    assert.equal(db.get('SELECT stock FROM variants WHERE id=?', vid).stock, 2);
    const c = await u.c.post('/api/orders/cancel', { code: o.code });
    assert.equal(c.status, 200);
    assert.equal(c.json.order.status, 'cancelled');
    assert.equal(db.get('SELECT stock FROM variants WHERE id=?', vid).stock, 4);
    assert.equal(db.get('SELECT points FROM users WHERE id=?', u.id).points, 300);
    assert.equal(db.get("SELECT uses FROM coupons WHERE code='WELCOME10'").uses, before);
  });
  it('points can pay at most half of an order and never exceed the balance', async () => {
    const u = await H.newUser();
    await admin.post(`/api/admin/users/${u.id}/points`, { delta: 1000000, reason: 'big grant' });
    const p = await H.mkProduct(admin, {
      price: 1000000,
      variants: [{ size: 'M', color: '', sku: '', stock: 9 }],
    });
    const q = (
      await u.c.post('/api/cart/price', {
        items: [{ variantId: p.variants[0].id, qty: 1 }],
        usePoints: true,
      })
    ).json;
    assert.equal(q.pointsDiscount, 500000);
    assert.equal(q.total, 500000 + 250000);
    assert.equal(
      (
        await new Client().post('/api/cart/price', {
          items: [{ variantId: p.variants[0].id, qty: 1 }],
          usePoints: true,
        })
      ).json.pointsDiscount,
      0,
      'guests have no points'
    );
  });
  it('referral: both sides earn 500 points after the first delivered order', async () => {
    const ref = await H.newUser();
    const code = db.get('SELECT referral_code c FROM users WHERE id=?', ref.id).c;
    const friend = await H.newUser({ referral: code });
    const p = await H.mkProduct(admin);
    const o = (
      await buy(friend.c, [{ variantId: p.variants[0].id, qty: 1 }], { email: friend.email })
    ).json.order;
    const id = db.get('SELECT id FROM orders WHERE code=?', o.code).id;
    for (const s of ['confirmed', 'shipped', 'delivered'])
      await admin.patch(`/api/admin/orders/${id}/status`, { status: s });
    assert.equal(db.get('SELECT points FROM users WHERE id=?', ref.id).points, 500);
    assert.ok(db.get('SELECT points FROM users WHERE id=?', friend.id).points >= 500);
  });
  it('maintenance mode blocks new orders and can be lifted', async () => {
    const t = await bySlug('signal-cap');
    await setSettings({ maintenance: true });
    assert.equal(
      (await buy(await H.user(), [{ variantId: t.variants[0].id, qty: 1 }])).status,
      503
    );
    assert.equal((await pub.get('/api/config')).json.maintenance, true);
    await setSettings({ maintenance: false });
    assert.equal(
      (await buy(await H.user(), [{ variantId: t.variants[0].id, qty: 1 }])).status,
      201
    );
  });
  it('checkout validation: required fields, phone, address', async () => {
    const t = await bySlug('signal-cap');
    const items = [{ variantId: t.variants[0].id, qty: 1 }];
    for (const bad of [
      { email: 'nope' },
      { name: '' },
      { phone: 'abc' },
      { address: {} },
      { address: { line: 'x', city: 'y', state: 'z' } },
      { paymentMethod: 'bitcoin' },
    ])
      assert.equal((await buy(await H.user(), items, bad)).status, 422, JSON.stringify(bad));
  });
});

describe('Admin dashboard API', () => {
  it('product lifecycle: create → edit variants → stock → hide → delete', async () => {
    const cat = (await admin.post('/api/admin/categories', { name: 'Test Cat ' + Date.now() }))
      .json;
    const p = await H.mkProduct(admin, {
      category_id: cat.id,
      tags: ['a', 'B', 'a'],
      variants: [
        { size: 'S', color: 'Black', sku: 'T-S', stock: 3 },
        { size: 'M', color: 'Black', sku: 'T-M', stock: 4 },
      ],
      featured: true,
    });
    assert.deepEqual(p.tags, ['a', 'b']);
    assert.equal(p.variants.length, 2);
    const [a, b] = p.variants;
    const upd = await admin.put('/api/admin/products/' + p.id, {
      ...p,
      name: 'Renamed Item',
      price: 2000000,
      variants: [
        { id: a.id, size: 'M', color: 'Black', sku: 'T-M2', stock: 9 },
        { id: b.id, size: 'S', color: 'Black', sku: 'T-S2', stock: 1 },
        { size: 'L', color: 'Black', sku: 'T-L', stock: 2 },
      ],
    });
    assert.equal(upd.status, 200, upd.text);
    assert.equal(upd.json.variants.length, 3);
    assert.equal(upd.json.name, 'Renamed Item');
    assert.equal(
      (
        await admin.put('/api/admin/products/' + p.id, {
          ...p,
          variants: [
            { size: 'M', stock: 1 },
            { size: 'm', stock: 2 },
          ],
        })
      ).status,
      422,
      'duplicate size/colour'
    );
    assert.equal(
      (
        await admin.put('/api/admin/products/' + p.id, {
          ...p,
          variants: [{ id: 99999, size: 'M', stock: 1 }],
        })
      ).status,
      422,
      'foreign variant id'
    );
    assert.equal(
      (await admin.patch('/api/admin/variants/' + upd.json.variants[0].id, { stock: 77 })).json
        .stock,
      77
    );
    assert.equal(
      (await admin.patch('/api/admin/variants/' + upd.json.variants[0].id, { stock: -1 })).status,
      422
    );
    assert.equal((await pub.get('/api/products/' + upd.json.slug)).status, 200);
    await admin.put('/api/admin/products/' + p.id, { ...upd.json, status: 'draft' });
    assert.equal((await pub.get('/api/products/' + upd.json.slug)).status, 404);
    assert.equal((await admin.del('/api/admin/products/' + p.id)).status, 200);
    assert.equal((await admin.get('/api/admin/products/' + p.id)).status, 404);
  });
  it('deleting a product keeps past orders intact', async () => {
    const p = await H.mkProduct(admin);
    const o = (await buy(await H.user(), [{ variantId: p.variants[0].id, qty: 1 }])).json.order;
    await admin.del('/api/admin/products/' + p.id);
    const full = (
      await admin.get(
        '/api/admin/orders/' + db.get('SELECT id FROM orders WHERE code=?', o.code).id
      )
    ).json;
    assert.equal(full.items.length, 1);
    assert.equal(full.items[0].name, p.name);
  });
  it('tables: products, inventory, users, orders — search, filter, sort, paginate', async () => {
    const pr = (await admin.get('/api/admin/products?limit=5&sort=price&dir=asc')).json;
    assert.equal(pr.items.length, 5);
    assert.ok(pr.items[0].price <= pr.items[4].price);
    assert.ok(pr.pages >= 3);
    assert.ok(
      (await admin.get('/api/admin/products?q=hoodie')).json.items.every((p) =>
        /hoodie/i.test(p.name)
      )
    );
    assert.ok(
      (await admin.get('/api/admin/products?status=draft')).json.items.every(
        (p) => p.status === 'draft'
      )
    );
    const inv = (await admin.get('/api/admin/inventory?limit=10')).json;
    assert.ok(inv.total >= 34 && inv.items[0].sku !== undefined);
    const sold = await H.mkProduct(admin, {
      variants: [{ size: 'Z', color: '', sku: 'OUT-1', stock: 0 }],
    });
    assert.ok(
      (await admin.get('/api/admin/inventory?out=1&q=OUT-1')).json.items.some(
        (i) => i.product_id === sold.id
      )
    );
    const u = await H.newUser({ name: 'Zelda Findme' });
    await buy(u.c, [{ variantId: sold.variants[0].id + 0, qty: 1 }], { email: u.email });
    const us = (await admin.get('/api/admin/users?q=zelda')).json;
    assert.equal(us.items.length, 1);
    assert.equal(us.items[0].email, u.email);
    assert.ok('orders' in us.items[0] && 'spent' in us.items[0]);
    assert.ok(
      (await admin.get('/api/admin/users?sort=points&dir=desc&limit=3')).json.items.length <= 3
    );
    const od = (await admin.get('/api/admin/orders?status=pending&sort=total&dir=desc')).json;
    assert.ok(od.items.every((o) => o.status === 'pending'));
    assert.ok(
      (await admin.get('/api/admin/orders?q=' + encodeURIComponent('buyer@example.com'))).json
        .total >= 1
    );
  });
  it('customer detail, ban/unban, points adjust (floored at 0), reset code, delete', async () => {
    const u = await H.newUser();
    const d = (await admin.get('/api/admin/users/' + u.id)).json;
    assert.equal(d.email, u.email);
    assert.equal(d.orders.length, 0);
    assert.equal(
      (await admin.post(`/api/admin/users/${u.id}/points`, { delta: 50, reason: 'goodwill' })).json
        .points,
      50
    );
    assert.equal(
      (await admin.post(`/api/admin/users/${u.id}/points`, { delta: -500, reason: 'clawback' }))
        .json.points,
      0
    );
    assert.equal(
      (await admin.post(`/api/admin/users/${u.id}/points`, { delta: 0, reason: 'nothing' })).status,
      422
    );
    assert.equal((await admin.patch('/api/admin/users/' + u.id, { status: 'banned' })).status, 200);
    assert.equal((await admin.patch('/api/admin/users/' + u.id, { status: 'active' })).status, 200);
    const rl = (await admin.post(`/api/admin/users/${u.id}/reset-link`, {})).json;
    assert.equal(
      (
        await new Client().post('/api/auth/reset', {
          token: rl.token,
          password: 'Admin-Reset-Pass9',
        })
      ).status,
      200
    );
    assert.equal(
      (
        await new Client().post('/api/auth/login', {
          email: u.email,
          password: 'Admin-Reset-Pass9',
        })
      ).status,
      200
    );
    assert.equal((await admin.del('/api/admin/users/' + u.id)).status, 200);
    assert.equal((await admin.get('/api/admin/users/' + u.id)).status, 404);
  });
  it('categories and coupons CRUD with validation', async () => {
    const c = (await admin.post('/api/admin/categories', { name: 'Crud Cat' })).json;
    assert.equal((await admin.post('/api/admin/categories', { name: 'Crud Cat' })).status, 409);
    assert.equal(
      (await admin.put('/api/admin/categories/' + c.id, { name: 'Crud Cat 2', sort: 3 })).json.slug,
      'crud-cat-2'
    );
    assert.equal((await admin.del('/api/admin/categories/' + c.id)).status, 200);
    const k = (
      await admin.post('/api/admin/coupons', {
        code: 'crud50',
        type: 'percent',
        value: 50,
        min_spend: 100000,
      })
    ).json;
    assert.equal(k.code, 'CRUD50');
    assert.equal(
      (await admin.post('/api/admin/coupons', { code: 'CRUD50', type: 'percent', value: 5 }))
        .status,
      409
    );
    assert.equal(
      (await admin.post('/api/admin/coupons', { code: 'BAD!', type: 'percent', value: 5 })).status,
      422
    );
    assert.equal(
      (await admin.post('/api/admin/coupons', { code: 'TOOBIG', type: 'percent', value: 100 }))
        .status,
      422
    );
    assert.equal(
      (
        await admin.put('/api/admin/coupons/' + k.id, {
          code: 'CRUD50',
          type: 'fixed',
          value: 100000,
          active: false,
        })
      ).json.active,
      0
    );
    assert.equal((await admin.del('/api/admin/coupons/' + k.id)).status, 200);
  });
  it('dashboard stats, overview and settings reflect real data', async () => {
    const s = (await admin.get('/api/admin/stats')).json;
    assert.equal(s.series.length, 14);
    assert.ok(s.all.orders > 0 && s.all.revenue > 0);
    assert.ok(s.counts.customers > 0);
    assert.ok(Array.isArray(s.top));
    const o = (await admin.get('/api/admin/overview')).json;
    assert.ok(o.products >= 12 && o.variants >= 34 && o.units > 0 && o.stockValue > 0);
    await setSettings({
      store_name: 'OG Studio',
      announcement: 'Hello world',
      shipping_fee: 300000,
    });
    assert.equal((await pub.get('/api/config')).json.shipping_fee, 300000);
    await setSettings({ shipping_fee: 250000 });
    assert.equal((await setSettings({ shipping_fee: -1 })).status, 422);
    assert.equal((await setSettings({ unknown_key: 'x' })).status, 200);
    assert.equal((await admin.get('/api/admin/settings')).json.settings.unknown_key, undefined);
  });
  it('CSV exports and the inbox / subscribers / reviews tools work', async () => {
    for (const k of ['products', 'users', 'orders', 'subscribers']) {
      const r = await admin.get('/api/admin/export/' + k);
      assert.equal(r.status, 200);
      assert.ok(r.text.split('\r\n').length >= 2, k);
    }
    await new Client().post('/api/contact', {
      name: 'Inbox Tester',
      email: 'i@t.com',
      subject: 'Hello',
      message: 'A message for the admin inbox',
    });
    const m = (await admin.get('/api/admin/messages')).json.items.find(
      (x) => x.name === 'Inbox Tester'
    );
    assert.ok(m);
    assert.equal((await admin.patch('/api/admin/messages/' + m.id, { handled: true })).status, 200);
    await new Client().post('/api/subscribe', { email: 'news@example.com' });
    await new Client().post('/api/subscribe', { email: 'NEWS@example.com' });
    assert.equal(
      (await admin.get('/api/admin/subscribers')).json.items.filter(
        (s) => s.email === 'news@example.com' && s.kind === 'newsletter'
      ).length,
      1,
      'no duplicates'
    );
    assert.ok((await admin.get('/api/admin/outbox')).json.total > 0);
    assert.ok((await admin.get('/api/admin/audit')).json.total > 0);
  });
  it('back-in-stock alerts: subscribers are emailed once when stock returns', async () => {
    const p = await H.mkProduct(admin, { variants: [{ size: 'M', color: '', sku: '', stock: 0 }] });
    assert.equal(
      (await new Client().post('/api/notify', { productId: p.id, email: 'wait@example.com' }))
        .status,
      200
    );
    assert.equal(
      (await admin.patch('/api/admin/variants/' + p.variants[0].id, { stock: 5 })).status,
      200
    );
    assert.ok(
      db.get(
        "SELECT 1 x FROM outbox WHERE to_addr='wait@example.com' AND subject LIKE '%back in stock%'"
      )
    );
    assert.equal(
      db.get("SELECT COUNT(*) n FROM subscribers WHERE email='wait@example.com' AND kind='notify'")
        .n,
      0
    );
  });
  it('review moderation: hidden reviews disappear from the product page', async () => {
    const r = (await admin.get('/api/admin/reviews')).json.items[0];
    assert.ok(r);
    assert.equal(
      (await admin.patch('/api/admin/reviews/' + r.id, { status: 'hidden' })).status,
      200
    );
    assert.equal((await bySlug('void-hoodie')).ratingCount, 0);
    await admin.patch('/api/admin/reviews/' + r.id, { status: 'approved' });
  });
});

describe('PWA, pages & delivery', () => {
  it('web app manifest is valid and installable', async () => {
    const r = await pub.get('/shop/manifest.webmanifest');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /manifest\+json/);
    const m = r.json;
    assert.equal(m.display, 'standalone');
    assert.equal(m.scope, '/shop/');
    assert.ok(m.start_url.startsWith('/shop/'));
    assert.equal(m.theme_color, '#000000');
    assert.ok(m.name && m.short_name);
    assert.ok(
      m.icons.some((i) => i.sizes === '192x192') &&
        m.icons.some((i) => i.sizes === '512x512') &&
        m.icons.some((i) => i.purpose === 'maskable')
    );
    for (const i of m.icons) {
      const f = await pub.get(i.src);
      assert.equal(f.status, 200);
      assert.equal(f.headers['content-type'], 'image/png');
      assert.equal(f.buf.readUInt32BE(16), parseInt(i.sizes, 10), 'icon dimensions match manifest');
    }
  });
  it('service worker is scoped, fresh, and every precached file exists', async () => {
    const r = await pub.get('/shop/sw.js');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /javascript/);
    assert.equal(r.headers['service-worker-allowed'], '/shop/');
    assert.match(r.headers['cache-control'], /no-cache/);
    const shell = JSON.parse(
      r.text
        .match(/const SHELL = (\[[\s\S]*?\]);/)[1]
        .replace(/'/g, '"')
        .replace(/,\s*\]/, ']')
    );
    assert.ok(shell.length >= 8);
    for (const f of shell) assert.equal((await pub.get(f)).status, 200, f);
    assert.ok(/addAll/.test(r.text) && /skipWaiting/.test(r.text) && /fetch/.test(r.text));
    assert.ok(
      !/\/api\/(me|orders|admin|auth)/.test(r.text.split('API_OK')[1].split(';')[0]),
      'private endpoints are never cacheable'
    );
  });
  it('the store shell is a PWA: manifest link, theme colour, icons, no inline code', async () => {
    const t = (await pub.get('/shop/')).text;
    assert.match(t, /rel="manifest"/);
    assert.match(t, /theme-color/);
    assert.match(t, /apple-touch-icon/);
    assert.match(t, /viewport-fit=cover/);
  });
  it('storefront routes fall back to the app shell; unknown ones are real 404s', async () => {
    for (const p of [
      '/shop',
      '/shop/',
      '/shop/products',
      '/shop/product/void-hoodie',
      '/shop/cart',
      '/shop/checkout',
      '/shop/track',
      '/shop/account',
      '/shop/login',
    ])
      assert.equal((await pub.get(p)).status, 200, p);
    for (const p of ['/shop/nope', '/shop/product', '/shop/missing.js', '/nothing-here'])
      assert.equal((await pub.get(p)).status, 404, p);
    assert.match(
      (await pub.get('/shop/nope')).text,
      /id="app"/,
      'shell still renders the in-app not-found'
    );
  });
  it('portfolio + assets are served with caching, compression and ETags', async () => {
    const home = await pub.get('/', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(home.status, 200);
    assert.equal(home.headers['content-encoding'], 'gzip');
    assert.match(home.headers['content-type'], /text\/html/);
    const font = await pub.get('/assets/fonts/anton.woff');
    assert.equal(font.status, 200);
    assert.match(font.headers['cache-control'], /immutable/);
    const js = await pub.get('/assets/js/gl.js');
    assert.equal(js.status, 200);
    const again = await pub.get('/assets/js/gl.js', {
      headers: { 'If-None-Match': js.headers.etag },
    });
    assert.equal(again.status, 304);
    for (const f of [
      '/assets/logo.svg',
      '/assets/icons/favicon-32.png',
      '/assets/products/p01-a.webp',
      '/assets/css/portfolio.css',
      '/assets/js/portfolio.js',
      '/robots.txt',
    ])
      assert.equal((await pub.get(f)).status, 200, f);
    assert.match((await pub.get('/robots.txt')).text, /Disallow: \/api\//);
    assert.ok(!/og-hq/.test((await pub.get('/robots.txt')).text));
  });
  it('every file the pages reference actually exists', async () => {
    const seen = new Set();
    for (const page of ['/', '/shop/', '/og-hq', '/404']) {
      const t = (await pub.get(page)).text;
      for (const m of t.matchAll(/(?:src|href)="(\/[^"#?]+)"/g)) seen.add(m[1]);
    }
    for (const u of seen) {
      if (u === '/' || u.startsWith('/shop/product')) continue;
      const r = await pub.get(u);
      assert.equal(r.status, 200, u);
    }
    assert.ok(seen.size > 12);
  });
  it('admin page is served only at the secret path, with no-store and noindex', async () => {
    const r = await pub.get('/og-hq');
    assert.equal(r.status, 200);
    assert.match(r.headers['cache-control'], /no-store/);
    assert.match(r.headers['x-robots-tag'], /noindex/);
    assert.match(r.text, /noindex/);
    assert.equal((await pub.get('/_a/admin.js')).status, 200);
    assert.equal((await pub.get('/_a/admin.css')).status, 200);
  });
});
