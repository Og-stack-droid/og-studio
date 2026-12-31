'use strict';
const { all, run, get } = require('./db');

// type: s=string, i=integer, b=boolean ; money values are integer kobo (1 naira = 100 kobo)
const DEFS = {
  store_name: { t: 's', d: 'OG Studio', max: 60 },
  tagline: { t: 's', d: 'Built different. Worn quietly.', max: 120 },
  currency: { t: 's', d: 'NGN', max: 3 },
  announcement: {
    t: 's',
    d: 'Free delivery over ₦100,000 · Use code WELCOME10 for 10% off your first order',
    max: 200,
  },
  shipping_fee: { t: 'i', d: 250000, min: 0, max: 100000000 },
  free_shipping_over: { t: 'i', d: 10000000, min: 0, max: 1000000000 },
  global_discount_pct: { t: 'i', d: 0, min: 0, max: 90 },
  global_discount_label: { t: 's', d: 'Storewide sale', max: 40 },
  global_discount_until: { t: 'i', d: 0, min: 0, max: 4102444800000 },
  maintenance: { t: 'b', d: 0 },
  points_enabled: { t: 'b', d: 1 },
  contact_email: { t: 's', d: 'onakposehaogaga@gmail.com', max: 120 },
  contact_phone: { t: 's', d: '09020998255', max: 24 },
  whatsapp: { t: 's', d: '2349020998255', max: 24 },
  owner_alert_email: { t: 's', d: 'onakposehaogaga@gmail.com', max: 120 },
  notify_owner_orders: { t: 'b', d: 1 },
  require_verified: { t: 'b', d: 0 },
  pickup_enabled: { t: 'b', d: 1 },
  pickup_address: {
    t: 's',
    d: 'Collect from our studio. Exact address is sent once your order is ready.',
    max: 200,
  },
  return_window_days: { t: 'i', d: 14, min: 0, max: 90 },
  cart_reminders: { t: 'b', d: 1 },
  instagram: { t: 's', d: '', max: 60 },
  bank_name: { t: 's', d: 'Your Bank', max: 60 },
  bank_account_name: { t: 's', d: 'OG Studio', max: 80 },
  bank_account_number: { t: 's', d: '0000000000', max: 20 },
};
let cached = null;

function getAll() {
  if (cached) return cached;
  const out = {};
  for (const [k, def] of Object.entries(DEFS)) out[k] = def.d;
  for (const r of all('SELECT key, value FROM settings')) {
    const def = DEFS[r.key];
    if (!def) continue;
    try {
      const v = JSON.parse(r.value);
      if ((def.t === 's' && typeof v === 'string') || (def.t !== 's' && Number.isInteger(v)))
        out[r.key] = v;
    } catch {
      /* default */
    }
  }
  cached = Object.freeze(out);
  return cached;
}
function set(key, value) {
  if (!DEFS[key]) return false;
  run(
    'INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    key,
    JSON.stringify(value)
  );
  cached = null;
  return true;
}
function globalSale(s = getAll(), now = Date.now()) {
  const on =
    s.global_discount_pct > 0 && (!s.global_discount_until || s.global_discount_until > now);
  return on
    ? { pct: s.global_discount_pct, label: s.global_discount_label, until: s.global_discount_until }
    : null;
}
function publicConfig() {
  const s = getAll();
  return {
    store_name: s.store_name,
    tagline: s.tagline,
    currency: s.currency,
    announcement: s.announcement,
    shipping_fee: s.shipping_fee,
    free_shipping_over: s.free_shipping_over,
    maintenance: !!s.maintenance,
    points_enabled: !!s.points_enabled,
    contact_email: s.contact_email,
    contact_phone: s.contact_phone,
    whatsapp: s.whatsapp,
    pickup_enabled: !!s.pickup_enabled,
    pickup_address: s.pickup_address,
    return_window_days: s.return_window_days,
    require_verified: !!s.require_verified,
    bank_enabled: require('./paystack').enabled(),
    instagram: s.instagram,
    sale: globalSale(s),
  };
}
const dirty = () => {
  cached = null;
};
module.exports = { DEFS, getAll, set, globalSale, publicConfig, dirty, get };
