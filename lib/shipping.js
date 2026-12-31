'use strict';
// Delivery prices by Nigerian state, plus store pickup.
const { get, all, run } = require('./db');
const settings = require('./settings');

const ZONES = [
  // [state, naira, etaMin, etaMax]
  ['Lagos', 2500, 1, 2],
  ['Ogun', 3000, 1, 3],
  ['Oyo', 3000, 2, 3],
  ['Osun', 3000, 2, 3],
  ['Ondo', 3500, 2, 4],
  ['Ekiti', 3500, 2, 4],
  ['FCT', 3500, 2, 3],
  ['Edo', 3500, 2, 4],
  ['Delta', 4000, 2, 4],
  ['Anambra', 4000, 2, 4],
  ['Enugu', 4000, 2, 4],
  ['Rivers', 4000, 2, 4],
  ['Imo', 4000, 2, 4],
  ['Abia', 4000, 2, 4],
  ['Ebonyi', 4000, 3, 5],
  ['Bayelsa', 4500, 3, 5],
  ['Akwa Ibom', 4500, 3, 5],
  ['Cross River', 4500, 3, 5],
  ['Kwara', 4000, 2, 4],
  ['Kogi', 4000, 2, 4],
  ['Benue', 4500, 3, 5],
  ['Nasarawa', 4500, 3, 5],
  ['Niger', 4500, 3, 5],
  ['Plateau', 5000, 3, 5],
  ['Kaduna', 5000, 3, 5],
  ['Kano', 5000, 3, 5],
  ['Katsina', 5500, 3, 6],
  ['Bauchi', 5500, 3, 6],
  ['Gombe', 5500, 3, 6],
  ['Taraba', 5500, 4, 6],
  ['Adamawa', 5500, 4, 6],
  ['Borno', 6000, 4, 7],
  ['Yobe', 6000, 4, 7],
  ['Jigawa', 5500, 3, 6],
  ['Kebbi', 5500, 3, 6],
  ['Sokoto', 5500, 3, 6],
  ['Zamfara', 5500, 3, 6],
];
function seed() {
  if (get('SELECT 1 x FROM shipping_zones LIMIT 1')) return;
  for (const [s, n, a, b] of ZONES)
    run('INSERT INTO shipping_zones(state,fee,eta_min,eta_max) VALUES (?,?,?,?)', s, n * 100, a, b);
}
const norm = (st) =>
  String(st || '')
    .trim()
    .replace(/\s+state$/i, '')
    .replace(/^federal capital territory.*$/i, 'FCT')
    .replace(/^abuja$/i, 'FCT');
function quote(state, method) {
  const s = settings.getAll();
  if (method === 'pickup')
    return s.pickup_enabled
      ? { method: 'pickup', fee: 0, eta: 'Ready within 24 hours', state: 'Pickup' }
      : null;
  const z = state
    ? get('SELECT * FROM shipping_zones WHERE state=? AND active=1', norm(state))
    : null;
  if (z)
    return { method: 'delivery', fee: z.fee, eta: etaText(z.eta_min, z.eta_max), state: z.state };
  return { method: 'delivery', fee: s.shipping_fee, eta: '2-5 working days', state: norm(state) };
}
const etaText = (a, b) =>
  a === b ? `${a} working day${a > 1 ? 's' : ''}` : `${a}-${b} working days`;
const list = () =>
  all('SELECT id,state,fee,eta_min,eta_max,active FROM shipping_zones ORDER BY fee, state');
module.exports = { seed, quote, norm, list, etaText };
