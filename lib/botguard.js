'use strict';
// Keeps simple bots out of the forms without any outside service: a signed one-time token that expires, plus a hidden field a real person never fills in.
const crypto = require('crypto');
const cfg = require('./config');

const { err } = require('./http');
const monitor = require('./monitor');
const KEY = crypto
  .createHash('sha256')
  .update('botguard|' + (cfg.SECRET || cfg.DATA_DIR))
  .digest();
const used = new Map();
const sign = (p) => crypto.createHmac('sha256', KEY).update(p).digest('base64url').slice(0, 32);
function issue(now = Date.now()) {
  const p = `${now.toString(36)}.${crypto.randomBytes(9).toString('base64url')}`;
  return `${p}.${sign(p)}`;
}
async function check(body, ip, { now = Date.now(), minAge = 1200, maxAge = 2 * 3600e3 } = {}) {
  if (!cfg.BOT_GUARD) return;
  const fail = (why) => {
    monitor.event('bot_blocked', `${why} from ${ip}`);
    throw err(
      400,
      'bot_check',
      'We could not verify this request. Please wait a moment and try again.'
    );
  };
  if (body && body.website) fail('honeypot');
  const t = body && typeof body.bt === 'string' ? body.bt : '';
  const m = /^([a-z0-9]+)\.([A-Za-z0-9_-]{12})\.([A-Za-z0-9_-]{32})$/.exec(t);
  if (!m || !crypto.timingSafeEqual(Buffer.from(sign(`${m[1]}.${m[2]}`)), Buffer.from(m[3])))
    fail('bad token');
  const age = now - parseInt(m[1], 36);
  if (age < minAge) fail('too fast');
  if (age > maxAge) fail('expired');
  if (used.has(t)) fail('replayed');
  used.set(t, now + maxAge);
  if (used.size > 50000) for (const [k, v] of used) if (v < now) used.delete(k);
}
module.exports = { issue, check };
