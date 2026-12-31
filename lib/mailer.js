'use strict';
// Emails. Every message is saved in the outbox table (you can see them in the admin) and then sent one of two ways:
// - BREVO_API_KEY: over HTTPS (port 443). Use this on hosts that block SMTP, such as free or hobby plans on Render and Railway.
// - SMTP_URL: over SMTP, like smtps://user:pass@host:465 or smtp://user:pass@host:587.
// If both are set, Brevo is used.
const net = require('net');
const tls = require('tls');
const cfg = require('./config');
const { run } = require('./db');

const SAFE_ADDR = /^[^\s<>\r\n"]{1,64}@[^\s<>\r\n"]{1,190}$/;
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const wrap76 = (s) => s.replace(/(.{76})/g, '$1\r\n');

function reader(sock) {
  let buf = '';
  let pending = null;
  const tryResolve = () => {
    if (!pending) return;
    const lines = buf.split('\r\n');
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\d{3} /.test(lines[i]) || /^\d{3}$/.test(lines[i])) {
        const text = lines.slice(0, i + 1).join('\r\n');
        buf = lines.slice(i + 1).join('\r\n');
        const p = pending;
        pending = null;
        p.resolve(text);
        return;
      }
    }
  };
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    tryResolve();
  });
  sock.on('error', (e) => {
    if (pending) {
      const p = pending;
      pending = null;
      p.reject(e);
    }
  });
  sock.on('close', () => {
    if (pending) {
      const p = pending;
      pending = null;
      p.reject(new Error('SMTP connection closed'));
    }
  });
  return {
    read: () =>
      new Promise((resolve, reject) => {
        pending = { resolve, reject };
        tryResolve();
      }),
    reset: () => {
      buf = '';
    },
  };
}

async function sendSmtp(to, subject, body) {
  const u = new URL(cfg.SMTP_URL);
  const implicit = u.protocol === 'smtps:';
  const port = Number(u.port) || (implicit ? 465 : 587);
  const host = u.hostname;
  let sock = implicit ? tls.connect({ host, port, servername: host }) : net.connect(port, host);
  sock.setTimeout(15000, () => sock.destroy(new Error('SMTP timeout')));
  let r = reader(sock);
  const expect = async (re, what) => {
    const t = await r.read();
    if (!re.test(t)) throw new Error(`SMTP ${what} failed: ${t.slice(0, 120)}`);
    return t;
  };
  const cmd = async (line, re, what) => {
    sock.write(line + '\r\n');
    return expect(re, what);
  };
  try {
    await expect(/^220/, 'greeting');
    let ehlo = await cmd('EHLO og-studio', /^250/, 'EHLO');
    if (!implicit && /STARTTLS/i.test(ehlo)) {
      await cmd('STARTTLS', /^220/, 'STARTTLS');
      sock.removeAllListeners('data');
      sock = tls.connect({ socket: sock, servername: host });
      sock.setTimeout(15000, () => sock.destroy(new Error('SMTP timeout')));
      r = reader(sock);
      ehlo = await cmd('EHLO og-studio', /^250/, 'EHLO');
    }
    if (u.username)
      await cmd(
        'AUTH PLAIN ' +
          b64(`\0${decodeURIComponent(u.username)}\0${decodeURIComponent(u.password)}`),
        /^235/,
        'AUTH'
      );
    const from = (cfg.MAIL_FROM.match(/<([^>]+)>/) || [null, cfg.MAIL_FROM])[1];
    await cmd(`MAIL FROM:<${from}>`, /^250/, 'MAIL FROM');
    await cmd(`RCPT TO:<${to}>`, /^25[01]/, 'RCPT TO');
    await cmd('DATA', /^354/, 'DATA');
    const head = [
      `From: ${cfg.MAIL_FROM}`,
      `To: <${to}>`,
      `Subject: =?UTF-8?B?${b64(subject)}?=`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
    ].join('\r\n');
    sock.write(head + '\r\n\r\n' + wrap76(b64(body)) + '\r\n.\r\n');
    await expect(/^250/, 'message');
    sock.write('QUIT\r\n');
  } finally {
    sock.destroy();
  }
}

async function sendBrevo(to, subject, body) {
  // MAIL_FROM looks like: OG Studio <you@gmail.com>. That address must be a verified sender in Brevo.
  const m = cfg.MAIL_FROM.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const sender = {
    name: (m && m[1].trim()) || 'OG Studio',
    email: m ? m[2] : cfg.MAIL_FROM.trim(),
  };
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': cfg.BREVO_API_KEY,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ sender, to: [{ email: to }], subject, textContent: body }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error('Brevo ' + r.status + ': ' + (await r.text()).slice(0, 140));
}

function queue(to, subject, body) {
  if (!SAFE_ADDR.test(to) || /[\r\n]/.test(subject)) return false; // header-injection guard
  const info = run(
    'INSERT INTO outbox(at,to_addr,subject,body) VALUES (?,?,?,?)',
    Date.now(),
    to,
    subject.slice(0, 200),
    body.slice(0, 8000)
  );
  if (cfg.BREVO_API_KEY || cfg.SMTP_URL) {
    const id = Number(info.lastInsertRowid);
    (cfg.BREVO_API_KEY ? sendBrevo : sendSmtp)(to, subject, body)
      .then(() => run('UPDATE outbox SET sent=1 WHERE id=?', id))
      .catch((e) =>
        run('UPDATE outbox SET error=? WHERE id=?', String(e.message).slice(0, 200), id)
      );
  }
  return true;
}

module.exports = { queue, sendSmtp, sendBrevo };
