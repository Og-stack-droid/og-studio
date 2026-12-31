'use strict';
// Messages to customers and to the owner. SMS and WhatsApp delivery use optional HTTPS webhooks.
const cfg = require('./config');
const { run } = require('./db');
const mailer = require('./mailer');
const settings = require('./settings');

const intlPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  if (/^0\d{10}$/.test(d)) return '234' + d.slice(1);
  if (/^234\d{10}$/.test(d)) return d;
  return d.length >= 10 && d.length <= 15 ? d : '';
};
const waLink = (phone, text) => {
  const n = intlPhone(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : '';
};

async function sendChannel(channel, to, text, url, token, recordWhenUnconfigured = false) {
  const n = intlPhone(to);
  if (!n) return false;
  if (!url && !recordWhenUnconfigured) return false;
  const message = text.slice(0, 480);
  const row = run(
    'INSERT INTO outbox(at,to_addr,subject,body) VALUES (?,?,?,?)',
    Date.now(),
    '+' + n,
    channel,
    message
  );
  if (!url) return false;
  const id = Number(row.lastInsertRowid);
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ to: '+' + n, text: message }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`${channel} webhook returned HTTP ${response.status}`);
    run('UPDATE outbox SET sent=1,error=? WHERE id=?', '', id);
    return true;
  } catch (e) {
    const message = String(e.message || e).slice(0, 200);
    run('UPDATE outbox SET error=? WHERE id=?', message, id);
    console.error(`[notify] ${channel} delivery failed: ${message}`);
    return false;
  }
}

function sms(to, text) {
  if (!intlPhone(to)) return false;
  void sendChannel('SMS', to, text, cfg.SMS_WEBHOOK_URL, cfg.SMS_WEBHOOK_TOKEN, true).catch((e) =>
    console.error('[notify] SMS outbox failed:', e.message)
  );
  return true;
}

async function authCode(phone, text) {
  const [smsSent, whatsappSent] = await Promise.all([
    sendChannel('SMS', phone, text, cfg.SMS_WEBHOOK_URL, cfg.SMS_WEBHOOK_TOKEN),
    sendChannel(
      'WhatsApp',
      phone,
      text,
      cfg.WHATSAPP_WEBHOOK_URL,
      cfg.WHATSAPP_WEBHOOK_TOKEN
    ),
  ]);
  return { sms: smsSent, whatsapp: whatsappSent };
}

const COPY = {
  confirmed: ['is confirmed', 'We have confirmed your order and will start preparing it shortly.'],
  processing: ['is being prepared', 'We are packing your order now.'],
  shipped: ['is on its way', 'Your order has left us and is on its way to you.'],
  delivered: [
    'was delivered',
    'Your order has been delivered. We hope you love it. You can now leave a review on the product page.',
  ],
  cancelled: [
    'was cancelled',
    'Your order has been cancelled and any points or stock have been released. If you paid, we will refund you.',
  ],
  returned: ['was returned', 'We have received your return and your refund is being processed.'],
};
function orderStatus(o, status, note) {
  const c = COPY[status];
  if (!c) return;
  const s = settings.getAll();
  mailer.queue(
    o.email,
    `Your order ${o.code} ${c[0]}`,
    `Hi ${String(o.name).split(' ')[0]},\n\n${c[1]}${note ? `\n\nNote from us: ${note}` : ''}\n\nOrder: ${o.code}\nTotal: ₦${(o.total / 100).toLocaleString('en-NG')}\nTrack it any time with your order code and email.\n\nQuestions? ${s.contact_email}${s.contact_phone ? ' · ' + s.contact_phone : ''}\n\n— ${s.store_name}`
  );
  if ((status === 'shipped' || status === 'delivered') && o.phone)
    sms(o.phone, `${s.store_name}: order ${o.code} ${c[0]}.`);
}
function newOrderOwner(o) {
  const s = settings.getAll();
  if (!s.notify_owner_orders || !s.owner_alert_email) return;
  mailer.queue(
    s.owner_alert_email,
    `New order ${o.code} · ₦${(o.total / 100).toLocaleString('en-NG')}`,
    `New ${o.payment_method === 'cod' ? 'pay-on-delivery' : 'bank-transfer'} order ${o.code}\nCustomer: ${o.name} · ${o.phone} · ${o.email}\nTotal: ₦${(o.total / 100).toLocaleString('en-NG')}\nDelivery: ${o.ship_method === 'pickup' ? 'Pickup' : 'Delivery'}\n\nOpen your admin panel to process it.`
  );
}
module.exports = { sms, authCode, orderStatus, newOrderOwner, waLink, intlPhone };
