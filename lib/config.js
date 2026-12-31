'use strict';
// All settings in one place. Real environment variables win, then the .env file (which never gets shared or committed).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');

function loadEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
      v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const fileEnv = loadEnvFile(path.join(ROOT, '.env'));
const env = (k, d) =>
  process.env[k] !== undefined ? process.env[k] : fileEnv[k] !== undefined ? fileEnv[k] : d;

const NODE_ENV = env('NODE_ENV', 'development');
const IS_PROD = NODE_ENV === 'production';
const DATA_DIR = path.resolve(env('DATA_DIR', path.join(ROOT, 'data')));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });

// Signing/encryption secret: env wins, otherwise generated once and persisted (0600).
let SECRET = env('SECRET', '');
if (!SECRET) {
  const f = path.join(DATA_DIR, '.secret');
  if (fs.existsSync(f)) SECRET = fs.readFileSync(f, 'utf8').trim();
  if (!SECRET || SECRET.length < 32) {
    SECRET = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(f, SECRET, { mode: 0o600 });
  }
}
if (SECRET.length < 32) throw new Error('SECRET must be at least 32 characters');

const ADMIN_PATH = env('ADMIN_PATH', '/og-hq');
if (
  !/^\/[a-z0-9][a-z0-9-]{3,39}$/.test(ADMIN_PATH) ||
  ['/api', '/shop', '/assets', '/uploads', '/admin'].includes(ADMIN_PATH)
) {
  throw new Error('ADMIN_PATH must look like /my-secret-path (4-40 chars, a-z 0-9 -)');
}

const cfg = {
  ROOT,
  PUBLIC: path.join(ROOT, 'public'),
  DATA_DIR,
  UPLOAD_DIR,
  NODE_ENV,
  IS_PROD,
  PORT: parseInt(env('PORT', '3000'), 10),
  HOST: env('HOST', '0.0.0.0'),
  // Number of reverse-proxy hops in front of the app (0 = none). Needed for correct client IPs.
  // Comma-separated hostnames this site answers to (e.g. shop.example.com,www.example.com). localhost is always allowed.
  ALLOWED_HOSTS: env('ALLOWED_HOSTS', '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean),
  TRUST_PROXY: Math.max(0, parseInt(env('TRUST_PROXY', '0'), 10) || 0),
  COOKIE_SECURE: env('COOKIE_SECURE', IS_PROD ? '1' : '0') === '1',
  TLS_KEY: env('TLS_KEY', ''),
  TLS_CERT: env('TLS_CERT', ''),
  SECRET,
  ADMIN_PATH,
  ADMIN_USERNAME: env('ADMIN_USERNAME', 'adminname'),
  ADMIN_PASSWORD: env('ADMIN_PASSWORD', ''),
  SEED_DEMO: env('SEED_DEMO', '1') === '1',
  SMTP_URL: env('SMTP_URL', ''), // smtps://user:pass@host:465  (optional)
  BREVO_API_KEY: env('BREVO_API_KEY', ''), // sends email over HTTPS (port 443), for hosts that block SMTP
  MAIL_FROM: env('MAIL_FROM', 'OG Studio <no-reply@og-studio.example>'),
  SITE_URL: env('SITE_URL', ''),
  // limits
  USER_SESSION_MS: 14 * 864e5,
  USER_IDLE_MS: 7 * 864e5,
  ADMIN_SESSION_MS: 8 * 36e5,
  ADMIN_IDLE_MS: 30 * 60e3,
  MAX_JSON_BYTES: 64 * 1024,
  MAX_ADMIN_JSON_BYTES: 256 * 1024,
  MAX_UPLOAD_BYTES: 6 * 1024 * 1024,
};
cfg.BOT_GUARD = env('BOT_GUARD', process.env.NODE_ENV === 'test' ? '0' : '1') === '1';
cfg.SMS_WEBHOOK_URL = /^https:\/\//.test(env('SMS_WEBHOOK_URL', ''))
  ? env('SMS_WEBHOOK_URL', '')
  : ''; // POSTs {to,text} as JSON; plug in Termii, Twilio, etc.
cfg.SMS_WEBHOOK_TOKEN = env('SMS_WEBHOOK_TOKEN', '');
cfg.WHATSAPP_WEBHOOK_URL = /^https:\/\//.test(env('WHATSAPP_WEBHOOK_URL', ''))
  ? env('WHATSAPP_WEBHOOK_URL', '')
  : '';
cfg.WHATSAPP_WEBHOOK_TOKEN = env('WHATSAPP_WEBHOOK_TOKEN', '');
cfg.BACKUP_KEEP = Math.max(1, parseInt(env('BACKUP_KEEP', '14'), 10) || 14);
// A second place for the nightly backup, for example a synced Google Drive / OneDrive folder or a USB drive.
// It has to be a full path (like C:\Users\you\Google Drive\og-backups), and it is never the store's own data folder.
cfg.BACKUP_COPY_DIR = require('path').isAbsolute(env('BACKUP_COPY_DIR', ''))
  ? require('path').resolve(env('BACKUP_COPY_DIR', ''))
  : '';
// Paystack (Nigerian bank transfer, USSD and cards). Secret key belongs in .env only.
cfg.PAYSTACK_PUBLIC_KEY = /^pk_(test|live)_[A-Za-z0-9]+$/.test(env('PAYSTACK_PUBLIC_KEY', ''))
  ? env('PAYSTACK_PUBLIC_KEY', '')
  : '';
cfg.PAYSTACK_SECRET_KEY = /^sk_(test|live)_[A-Za-z0-9]+$/.test(env('PAYSTACK_SECRET_KEY', ''))
  ? env('PAYSTACK_SECRET_KEY', '')
  : '';
cfg.PAYSTACK_API_BASE =
  process.env.NODE_ENV === 'test' &&
  /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.PAYSTACK_API_BASE || '')
    ? process.env.PAYSTACK_API_BASE
    : 'https://api.paystack.co';
cfg.COOKIE_PREFIX = cfg.COOKIE_SECURE ? '__Host-' : '';
module.exports = cfg;
