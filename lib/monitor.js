'use strict';
// Watches for trouble. Counts odd events, shows them in the admin, and emails the owner when too many happen too fast.
// It sends at most a few emails so an attack cannot fill your inbox.
const { run } = require('./db');
const RULES = {
  admin_login_failed: { threshold: 3, windowMs: 10 * 60e3, label: 'Failed admin sign-ins' },
  user_login_failed: {
    threshold: 30,
    windowMs: 5 * 60e3,
    label: 'Burst of failed customer sign-ins (possible password guessing)',
  },
  backup_copy_failed: {
    threshold: 1,
    windowMs: 60e3,
    label:
      'The backup could not be copied to your backup folder: check that it exists and has space',
  },
  refund_failed: {
    threshold: 1,
    windowMs: 60e3,
    label: 'Refund failed: refund it by hand in the Paystack dashboard',
  },
  payment_mismatch: {
    threshold: 1,
    windowMs: 60e3,
    label: 'An online payment did not match its order total',
  },
  paid_cancelled_order: {
    threshold: 1,
    windowMs: 60e3,
    label: 'An online payment arrived for a cancelled order (auto-refund attempted)',
  },
  payment_error: { threshold: 3, windowMs: 10 * 60e3, label: 'Paystack is returning errors' },
  server_error: { threshold: 1, windowMs: 60e3, label: 'Server error' },
  rate_limited: {
    threshold: 80,
    windowMs: 5 * 60e3,
    label: 'Many requests blocked by rate limits (possible attack)',
  },
  bot_blocked: {
    threshold: 40,
    windowMs: 5 * 60e3,
    label: 'Many automated sign-up/contact attempts blocked',
  },
};
const hits = new Map(),
  lastRow = new Map(),
  lastMail = new Map();
function event(kind, detail = '') {
  const rule = RULES[kind];
  const now = Date.now();
  const arr = (hits.get(kind) || []).filter((t) => now - t < (rule ? rule.windowMs : 300e3));
  arr.push(now);
  hits.set(kind, arr);
  try {
    if (!(now - (lastRow.get(kind) || 0) < 60e3 && kind !== 'server_error')) {
      run(
        'INSERT INTO alerts(kind,detail,at) VALUES (?,?,?)',
        kind,
        `${String(detail).slice(0, 200)} (${arr.length} in window)`,
        now
      );
      lastRow.set(kind, now);
    }
    if (rule && arr.length >= rule.threshold && now - (lastMail.get(kind) || 0) > 30 * 60e3) {
      lastMail.set(kind, now);
      const to = require('./settings').getAll().owner_alert_email;
      if (to)
        require('./mailer').queue(
          to,
          `[OG Studio security] ${rule.label}`,
          `${rule.label}\n\n${arr.length} events in the last ${Math.round(rule.windowMs / 60e3)} minutes.\nLatest: ${String(detail).slice(0, 200)}\n\nReview the Security alerts and Audit log pages in your admin panel.`
        );
    }
  } catch {
    /* monitoring must never break a request */
  }
}
module.exports = { event, RULES };
