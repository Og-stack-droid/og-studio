'use strict';
// Messages to customers and to the owner. Email always, SMS through an optional webhook, and WhatsApp as a click-to-chat link in the admin (no business account needed).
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

function sms(to, text) {
  const n = intlPhone(to);
  if (!n) return false;
  run(
    'INSERT INTO outbox(at,to_addr,subject,body) VALUES (?,?,?,?)',
    Date.now(),
    '+' + n,
    'SMS',
    text.slice(0, 480)
  );
  if (cfg.SMS_WEBHOOK_URL) {
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.SMS_WEBHOOK_TOKEN) headers.Authorization = 'Bearer ' + cfg.SMS_WEBHOOK_TOKEN;
    fetch(cfg.SMS_WEBHOOK_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ to: '+' + n, text: text.slice(0, 480) }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => {});
  }
  return true;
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
module.exports = { sms, orderStatus, newOrderOwner, waLink, intlPhone };
