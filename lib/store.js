'use strict';
// The shop's own rules: prices, cart, orders, stock. Money is always whole kobo (1 naira = 100 kobo).
// Prices, stock, discounts and totals are always worked out here on the server, never trusted from the browser.
const { get, all, run, tx, like } = require('./db');
const settings = require('./settings');
const sec = require('./security');
const { err } = require('./http');
const V = require('./validate');

const jarr = (s) => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const naira = (k) => '₦' + (k / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 });

function priceOf(p, s, now = Date.now()) {
  let pct = 0;
  if (
    p.discount_pct > 0 &&
    (!p.sale_starts || p.sale_starts <= now) &&
    (!p.sale_ends || p.sale_ends > now)
  )
    pct = p.discount_pct;
  const g = settings.globalSale(s, now);
  if (g && !p.exclude_global) pct = Math.max(pct, g.pct);
  const price = pct ? Math.round((p.price * (100 - pct)) / 10000) * 100 : p.price;
  const original = pct ? p.price : p.compare_at > p.price ? p.compare_at : 0;
  return { price, original, pct: original > price ? Math.round((1 - price / original) * 100) : 0 };
}

const CARD_SQL = `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
 (SELECT COALESCE(SUM(v.stock),0) FROM variants v WHERE v.product_id=p.id) AS stock,
 (SELECT ROUND(AVG(r.rating),1) FROM reviews r WHERE r.product_id=p.id AND r.status='approved') AS rating,
 (SELECT COUNT(*) FROM reviews r WHERE r.product_id=p.id AND r.status='approved') AS rating_count
 FROM products p LEFT JOIN categories c ON c.id=p.category_id`;

function card(p, s = settings.getAll(), now = Date.now()) {
  const imgs = jarr(p.images);
  const pr = priceOf(p, s, now);
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    category: p.category_name || '',
    categorySlug: p.category_slug || '',
    price: pr.price,
    original: pr.original,
    pct: pr.pct,
    image: imgs[0] || '',
    image2: imgs[1] || '',
    soldOut: p.stock <= 0,
    lowStock: p.stock > 0 && p.stock <= 5,
    isNew: now - p.created_at < 14 * 864e5,
    featured: !!p.featured,
    dropAt: p.drop_at > now ? p.drop_at : 0,
    rating: p.rating || 0,
    ratingCount: p.rating_count || 0,
  };
}

const SORTS = {
  featured: 'p.featured DESC, p.created_at DESC',
  new: 'p.created_at DESC',
  price_asc: 'p.price ASC',
  price_desc: 'p.price DESC',
  popular: 'p.sold DESC, p.views DESC',
  rating: 'COALESCE(rating,0) DESC, rating_count DESC',
};

function listProducts(q) {
  const s = settings.getAll();
  const now = Date.now();
  const where = ["p.status='active'"];
  const params = [];
  if (q.q) {
    where.push(
      "(p.name LIKE ? ESCAPE '\\' OR p.tags LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')"
    );
    const l = like(q.q);
    params.push(l, l, l);
  }
  if (q.category) {
    where.push('c.slug=?');
    params.push(q.category);
  }
  if (q.min) {
    where.push('p.price>=?');
    params.push(q.min);
  }
  if (q.max) {
    where.push('p.price<=?');
    params.push(q.max);
  }
  if (q.featured) where.push('p.featured=1');
  if (q.drop) {
    where.push('p.drop_at>?');
    params.push(now);
  }
  if (q.sale) {
    const g = settings.globalSale(s, now);
    where.push(
      `((p.discount_pct>0 AND (p.sale_starts=0 OR p.sale_starts<=?) AND (p.sale_ends=0 OR p.sale_ends>?)) OR p.compare_at>p.price${g ? ' OR p.exclude_global=0' : ''})`
    );
    params.push(now, now);
  }
  if (q.instock)
    where.push('(SELECT COALESCE(SUM(v.stock),0) FROM variants v WHERE v.product_id=p.id)>0');
  const W = where.join(' AND ');
  const total = get(
    `SELECT COUNT(*) n FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE ${W}`,
    ...params
  ).n;
  const limit = Math.min(48, Math.max(1, q.limit || 12));
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(1, q.page || 1), pages);
  const order = Object.prototype.hasOwnProperty.call(SORTS, q.sort)
    ? SORTS[q.sort]
    : SORTS.featured;
  const rows = all(
    `${CARD_SQL} WHERE ${W} ORDER BY ${order}, p.id DESC LIMIT ? OFFSET ?`,
    ...params,
    limit,
    (page - 1) * limit
  );
  return { items: rows.map((r) => card(r, s, now)), total, page, pages };
}

function productDetail(slug, user) {
  const s = settings.getAll();
  const now = Date.now();
  const p = get(`${CARD_SQL} WHERE p.slug=? AND p.status='active'`, slug);
  if (!p) return null;
  run('UPDATE products SET views=views+1 WHERE id=?', p.id);
  const variants = all(
    'SELECT id,size,color,stock FROM variants WHERE product_id=? ORDER BY id',
    p.id
  ).map((v) => ({ id: v.id, size: v.size, color: v.color, stock: Math.min(v.stock, 10) }));
  const reviews = all(
    `SELECT r.id,r.rating,r.title,r.body,r.created_at,u.name FROM reviews r JOIN users u ON u.id=r.user_id
    WHERE r.product_id=? AND r.status='approved' ORDER BY r.created_at DESC LIMIT 30`,
    p.id
  ).map((r) => {
    const parts = String(r.name).split(' ');
    return {
      id: r.id,
      rating: r.rating,
      title: r.title,
      body: r.body,
      at: r.created_at,
      author: parts[0] + (parts[1] ? ' ' + parts[1][0] + '.' : ''),
    };
  });
  let related = all(
    `${CARD_SQL} WHERE p.status='active' AND p.id!=? AND p.category_id IS ? ORDER BY p.sold DESC LIMIT 4`,
    p.id,
    p.category_id
  );
  if (related.length < 4)
    related = related
      .concat(
        all(
          `${CARD_SQL} WHERE p.status='active' AND p.id!=? ORDER BY p.featured DESC, p.sold DESC LIMIT 8`,
          p.id
        ).filter((r) => !related.some((x) => x.id === r.id))
      )
      .slice(0, 4);
  const c = card(p, s, now);
  const sizeGuide = p.category_id
    ? (get('SELECT size_guide g FROM categories WHERE id=?', p.category_id) || {}).g || ''
    : '';
  let canReview = false,
    mine = null,
    wished = false;
  if (user) {
    canReview = !!get(
      `SELECT 1 x FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.user_id=? AND i.product_id=? AND o.status='delivered' LIMIT 1`,
      user.id,
      p.id
    );
    mine = get('SELECT id FROM reviews WHERE product_id=? AND user_id=?', p.id, user.id)
      ? true
      : null;
    wished = !!get('SELECT 1 x FROM wishlist WHERE user_id=? AND product_id=?', user.id, p.id);
  }
  return {
    ...c,
    sizeGuide,
    description: p.description,
    images: jarr(p.images),
    tags: jarr(p.tags),
    variants,
    reviews,
    related: related.map((r) => card(r, s, now)),
    canReview,
    reviewed: !!mine,
    wished,
    totalStock: Math.min(p.stock, 99),
  };
}

// Cart
function normaliseItems(input) {
  const list = V.arr(input, { max: 40, label: 'Bag' });
  const merged = new Map();
  for (const it of list) {
    if (!it || typeof it !== 'object') throw V.bad('Bag', 'has an invalid item');
    const id = V.int(it.variantId, { min: 1, max: 2 ** 40, label: 'Item' });
    const qty = V.int(it.qty, { min: 1, max: 20, label: 'Quantity' });
    merged.set(id, Math.min(20, (merged.get(id) || 0) + qty));
  }
  return [...merged].map(([variantId, qty]) => ({ variantId, qty }));
}

function evalCoupon(codeRaw, subtotal, email, strict, now) {
  const code = typeof codeRaw === 'string' ? codeRaw.trim().toUpperCase().slice(0, 40) : '';
  if (!code) return { coupon: null, discount: 0 };
  const c = get('SELECT * FROM coupons WHERE code=?', code);
  let reason = null;
  if (!c || !c.active) reason = 'That code is not valid';
  else if (c.expires_at && c.expires_at <= now) reason = 'That code has expired';
  else if (c.max_uses && c.uses >= c.max_uses) reason = 'That code has been fully redeemed';
  else if (subtotal < c.min_spend) reason = `Spend at least ${naira(c.min_spend)} to use this code`;
  else if (
    c.one_per_customer &&
    email &&
    get(
      "SELECT 1 x FROM orders WHERE coupon_code=? AND email=? AND status NOT IN ('cancelled','returned')",
      c.code,
      email
    )
  )
    reason = 'You have already used this code';
  if (reason) {
    if (strict) throw err(422, 'coupon', reason);
    return { coupon: null, discount: 0, error: reason };
  }
  const raw = c.type === 'percent' ? Math.round((subtotal * c.value) / 10000) * 100 : c.value;
  return { coupon: c, discount: Math.min(raw, subtotal) };
}

function priceCart(input, { user = null, email = '', strict = false } = {}) {
  const s = settings.getAll();
  const now = Date.now();
  const ship = require('./shipping').quote(
    input.state,
    input.shipMethod === 'pickup' ? 'pickup' : 'delivery'
  );
  if (!ship) throw err(422, 'ship', 'Pickup is not available right now');
  const items = normaliseItems(input.items);
  const lines = [];
  const removed = [];
  for (const it of items) {
    const r = get(
      `SELECT v.id AS vid, v.size, v.color, v.stock, p.* FROM variants v JOIN products p ON p.id=v.product_id WHERE v.id=?`,
      it.variantId
    );
    if (!r || r.status !== 'active') {
      if (strict) throw err(409, 'cart_changed', 'An item in your bag is no longer available');
      removed.push({ variantId: it.variantId, reason: 'unavailable' });
      continue;
    }
    if (r.drop_at > now) {
      if (strict) throw err(409, 'cart_changed', `${r.name} has not dropped yet`);
      removed.push({ variantId: it.variantId, reason: 'not_live' });
      continue;
    }
    const pr = priceOf(r, s, now);
    let qty = it.qty,
      problem = null;
    if (r.stock < qty) {
      if (strict)
        throw err(
          409,
          'stock',
          r.stock <= 0
            ? `${r.name}${r.size ? ' (' + r.size + ')' : ''} is sold out`
            : `Only ${r.stock} left of ${r.name}${r.size ? ' (' + r.size + ')' : ''}`
        );
      problem = r.stock <= 0 ? 'soldout' : 'limited';
      qty = Math.max(0, r.stock);
    }
    lines.push({
      variantId: r.vid,
      productId: r.id,
      slug: r.slug,
      name: r.name,
      size: r.size,
      color: r.color,
      image: jarr(r.images)[0] || '',
      unit: pr.price,
      original: pr.original,
      qty,
      requested: it.qty,
      stock: Math.min(r.stock, 10),
      line: pr.price * qty,
      problem,
    });
  }
  const live = lines.filter((l) => l.qty > 0);
  const subtotal = live.reduce((a, l) => a + l.line, 0);
  const cp = evalCoupon(input.coupon, subtotal, email, strict, now);
  const afterCoupon = subtotal - cp.discount;
  let pointsUsed = 0;
  if (input.usePoints && user && s.points_enabled && afterCoupon > 0)
    pointsUsed = Math.min(user.points, Math.floor((afterCoupon * 0.5) / 100));
  const pointsDiscount = pointsUsed * 100;
  const net = afterCoupon - pointsDiscount;
  const shipping =
    live.length === 0 || ship.method === 'pickup'
      ? 0
      : s.free_shipping_over > 0 && net >= s.free_shipping_over
        ? 0
        : ship.fee;
  return {
    lines,
    removed,
    subtotal,
    discount: cp.discount,
    couponCode: cp.coupon ? cp.coupon.code : '',
    couponError: cp.error || '',
    pointsUsed,
    pointsDiscount,
    shipping,
    total: net + shipping,
    shipMethod: ship.method,
    shipEta: ship.eta,
    shipState: ship.state,
    pointsEarned: s.points_enabled && user ? Math.floor(net / 10000) : 0,
    freeShippingRemaining:
      s.free_shipping_over > 0 && live.length ? Math.max(0, s.free_shipping_over - net) : 0,
    maxPoints:
      user && s.points_enabled
        ? Math.min(user.points, Math.floor(((subtotal - cp.discount) * 0.5) / 100))
        : 0,
  };
}

// Orders
function placeOrder({
  items,
  coupon,
  usePoints,
  customer,
  method,
  user,
  ip,
  idem,
  shipMethod = 'delivery',
}) {
  return tx(() => {
    if (!user)
      throw err(401, 'unauthorized', 'Please sign in or create an account to place an order');
    if (idem) {
      const dup = get(
        'SELECT id, code, total, payment_method FROM orders WHERE user_id=? AND idem=?',
        user.id,
        idem
      );
      if (dup)
        return {
          id: dup.id,
          code: dup.code,
          total: dup.total,
          method: dup.payment_method,
          duplicate: true,
        };
    }
    let u = null;
    if (user) {
      u = get('SELECT id, points, status FROM users WHERE id=?', user.id);
      if (!u || u.status !== 'active') throw err(401, 'unauthorized', 'Please sign in again');
    }
    const cart = priceCart(
      { items, coupon, usePoints, state: customer.address && customer.address.state, shipMethod },
      { user: u, email: customer.email, strict: true }
    );
    if (!cart.lines.length) throw err(422, 'empty', 'Your bag is empty');
    const now = Date.now();
    let code = '';
    for (let i = 0; i < 6; i++) {
      code = sec.code(8, 'OG-');
      if (!get('SELECT 1 x FROM orders WHERE code=?', code)) break;
    }
    const info = run(
      `INSERT INTO orders(code,user_id,email,name,phone,address,note,subtotal,coupon_code,discount,points_used,points_discount,shipping,total,points_earned,payment_method,ip,created_at,updated_at,idem,ship_method,ship_eta)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      code,
      u ? u.id : null,
      customer.email,
      customer.name,
      customer.phone,
      JSON.stringify(customer.address),
      customer.note,
      cart.subtotal,
      cart.couponCode,
      cart.discount,
      cart.pointsUsed,
      cart.pointsDiscount,
      cart.shipping,
      cart.total,
      cart.pointsEarned,
      method,
      ip,
      now,
      now,
      idem || null,
      cart.shipMethod,
      cart.shipEta
    );
    const oid = Number(info.lastInsertRowid);
    for (const l of cart.lines) {
      const r = run(
        'UPDATE variants SET stock=stock-? WHERE id=? AND stock>=?',
        l.qty,
        l.variantId,
        l.qty
      );
      if (r.changes !== 1) throw err(409, 'stock', `${l.name} just sold out`);
      run('UPDATE products SET sold=sold+? WHERE id=?', l.qty, l.productId);
      run(
        'INSERT INTO order_items(order_id,product_id,variant_id,name,size,color,unit_price,qty,image) VALUES (?,?,?,?,?,?,?,?,?)',
        oid,
        l.productId,
        l.variantId,
        l.name,
        l.size,
        l.color,
        l.unit,
        l.qty,
        l.image
      );
    }
    if (cart.couponCode) {
      const r = run(
        'UPDATE coupons SET uses=uses+1 WHERE code=? AND active=1 AND (max_uses=0 OR uses<max_uses)',
        cart.couponCode
      );
      if (r.changes !== 1) throw err(409, 'coupon', 'That code just ran out');
    }
    if (cart.pointsUsed) {
      const r = run(
        'UPDATE users SET points=points-? WHERE id=? AND points>=?',
        cart.pointsUsed,
        u.id,
        cart.pointsUsed
      );
      if (r.changes !== 1) throw err(409, 'points', 'Not enough points');
      run(
        'INSERT INTO points_ledger(user_id,delta,reason,order_id,at) VALUES (?,?,?,?,?)',
        u.id,
        -cart.pointsUsed,
        'Redeemed on order ' + code,
        oid,
        now
      );
    }
    run(
      'INSERT INTO order_events(order_id,status,note,at) VALUES (?,?,?,?)',
      oid,
      'pending',
      'Order placed',
      now
    );
    return { id: oid, code, total: cart.total, method };
  });
}

function itemsOf(orderId) {
  return all(
    'SELECT product_id AS productId, name, size, color, unit_price AS unit, qty, image FROM order_items WHERE order_id=?',
    orderId
  );
}
function orderView(o, { full = false } = {}) {
  let addr = {};
  try {
    addr = JSON.parse(o.address);
  } catch {
    /* */
  }
  const s = settings.getAll();
  const v = {
    code: o.code,
    status: o.status,
    paymentMethod: o.payment_method,
    paymentStatus: o.payment_status,
    createdAt: o.created_at,
    subtotal: o.subtotal,
    discount: o.discount,
    pointsDiscount: o.points_discount,
    shipping: o.shipping,
    shipMethod: o.ship_method,
    shipEta: o.ship_eta,
    total: o.total,
    coupon: o.coupon_code,
    pointsEarned: o.points_earned,
    name: o.name,
    city: addr.city || '',
    state: addr.state || '',
    items: itemsOf(o.id),
    events: all('SELECT status, note, at FROM order_events WHERE order_id=? ORDER BY id', o.id),
  };
  if (full) {
    v.address = addr;
    v.phone = o.phone;
    v.email = o.email;
    v.note = o.note;
  }
  if (
    o.payment_method === 'transfer' &&
    o.payment_status === 'unpaid' &&
    o.status !== 'cancelled'
  ) {
    v.bank = {
      bank: s.bank_name,
      accountName: s.bank_account_name,
      accountNumber: s.bank_account_number,
      reference: o.code,
    };
  }
  return v;
}

function restoreOrder(o, now) {
  for (const it of all('SELECT * FROM order_items WHERE order_id=?', o.id)) {
    if (it.variant_id) run('UPDATE variants SET stock=stock+? WHERE id=?', it.qty, it.variant_id);
    if (it.product_id)
      run('UPDATE products SET sold=MAX(0,sold-?) WHERE id=?', it.qty, it.product_id);
  }
  if (o.coupon_code) run('UPDATE coupons SET uses=MAX(0,uses-1) WHERE code=?', o.coupon_code);
  if (o.user_id) {
    if (o.points_used) {
      run('UPDATE users SET points=points+? WHERE id=?', o.points_used, o.user_id);
      run(
        'INSERT INTO points_ledger(user_id,delta,reason,order_id,at) VALUES (?,?,?,?,?)',
        o.user_id,
        o.points_used,
        'Refunded points: order ' + o.code,
        o.id,
        now
      );
    }
    if (o.points_awarded) {
      run('UPDATE users SET points=MAX(0,points-?) WHERE id=?', o.points_earned, o.user_id);
      run(
        'INSERT INTO points_ledger(user_id,delta,reason,order_id,at) VALUES (?,?,?,?,?)',
        o.user_id,
        -o.points_earned,
        'Points removed: order ' + o.code,
        o.id,
        now
      );
      run('UPDATE orders SET points_awarded=0 WHERE id=?', o.id);
    }
  }
}

const FLOW = {
  pending: ['confirmed', 'processing', 'cancelled'],
  confirmed: ['processing', 'shipped', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  shipped: ['delivered', 'returned'],
  delivered: ['returned'],
  cancelled: [],
  returned: [],
};
function setStatus(orderId, status, note, { customer = false } = {}) {
  return tx(() => {
    const o = get('SELECT * FROM orders WHERE id=?', orderId);
    if (!o) throw err(404, 'not_found', 'Order not found');
    if (!(FLOW[o.status] || []).includes(status))
      throw err(409, 'bad_transition', `An order that is ${o.status} cannot become ${status}`);
    if (customer && !(o.status === 'pending' && status === 'cancelled'))
      throw err(
        409,
        'bad_transition',
        'This order can no longer be cancelled online. Please contact us.'
      );
    const now = Date.now();
    if (status === 'cancelled' || status === 'returned') {
      restoreOrder(o, now);
      if (o.payment_status === 'paid')
        run("UPDATE orders SET payment_status='refunded' WHERE id=?", o.id);
      // Paid online orders: give the money back through Paystack too (after the transaction commits).
      if (o.payment_method === 'bank' && o.payment_status === 'paid' && o.pay_ref)
        setImmediate(() =>
          require('./paystack')
            .refund(o.pay_ref)
            .catch((e) => require('./monitor').event('refund_failed', `${o.code}: ${e.message}`))
        );
    }
    if (status === 'delivered') {
      if (o.payment_method === 'cod')
        run("UPDATE orders SET payment_status='paid' WHERE id=?", o.id);
      if (o.user_id && o.points_earned > 0 && !o.points_awarded) {
        run('UPDATE users SET points=points+? WHERE id=?', o.points_earned, o.user_id);
        run(
          'INSERT INTO points_ledger(user_id,delta,reason,order_id,at) VALUES (?,?,?,?,?)',
          o.user_id,
          o.points_earned,
          'Earned on order ' + o.code,
          o.id,
          now
        );
        run('UPDATE orders SET points_awarded=1 WHERE id=?', o.id);
      }
      if (o.user_id) {
        // referral: both sides get 500 points on the referee's first delivered order
        const u = get('SELECT referred_by FROM users WHERE id=?', o.user_id);
        if (
          u &&
          u.referred_by &&
          !get(
            "SELECT 1 x FROM points_ledger WHERE user_id=? AND reason='Referral welcome bonus'",
            o.user_id
          )
        ) {
          for (const [uid, why] of [
            [o.user_id, 'Referral welcome bonus'],
            [u.referred_by, 'Referral reward'],
          ]) {
            run('UPDATE users SET points=points+500 WHERE id=?', uid);
            run(
              'INSERT INTO points_ledger(user_id,delta,reason,order_id,at) VALUES (?,?,?,?,?)',
              uid,
              500,
              why,
              o.id,
              now
            );
          }
        }
      }
    }
    run('UPDATE orders SET status=?, updated_at=? WHERE id=?', status, now, o.id);
    run(
      'INSERT INTO order_events(order_id,status,note,at) VALUES (?,?,?,?)',
      o.id,
      status,
      note || '',
      now
    );
    const out = get('SELECT * FROM orders WHERE id=?', o.id);
    try {
      require('./notify').orderStatus(out, status, note);
    } catch {
      /* notifications never block an order */
    }
    return out;
  });
}

module.exports = {
  priceOf,
  card,
  CARD_SQL,
  listProducts,
  productDetail,
  priceCart,
  placeOrder,
  orderView,
  setStatus,
  itemsOf,
  jarr,
  naira,
  FLOW,
};
