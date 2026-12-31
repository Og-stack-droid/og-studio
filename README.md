# OG Studio

Full-stack store + 3D portfolio + hidden admin. Zero npm dependencies. Needs **Node 22.13+**.

## Run
    npm start            # http://localhost:3000
    npm test             # 130 tests (94 attack/security, 36 functional)

| Part | URL |
|---|---|
| Portfolio (WebGL 3D) | `/` |
| Store (installable PWA, black & white) | `/shop/` |
| Admin (hidden, not linked anywhere) | `/og-hq` (change with `ADMIN_PATH`) |

Admin login: username `adminname`, password from `.env` (`ADMIN_PASSWORD`).
**After the first boot, delete the `ADMIN_PASSWORD` line from `.env`**, then change the password and enable 2FA in Admin > Security.
Lost access: `npm run set-admin` / `npm run unlock-admin`.

## Members-only store
Visitors must sign up or sign in before they can see the store; orders are refused by the API for anyone not signed in. Checkout carries an idempotency key, so a double-tap, a lost connection or two tabs can never place or charge an order twice. Checkout details are saved on the device until the order succeeds.

Browser scenario tests (needs Playwright + a running server): start the server with `TRUST_PROXY=1 PORT=3111 ADMIN_PASSWORD=... node server.js`, then `BASE=http://localhost:3111 ADMIN_PW=... npm run test:e2e`. They cover: bad connection, big text, lost save, dark mode, double charge, Back button, long names, rotation, script in a name.

## Admin
Dashboard, store table + editable inventory, product upload (drag-drop, variants), discounts (storewide sale, per-product scheduled, coupons), orders, customers table, categories, reviews, messages, subscribers, outbox, audit log, settings, CSV export.

## Security
scrypt passwords, hashed server-side sessions, HttpOnly SameSite=Strict cookies, CSRF + Origin checks, strict CSP (no inline JS), rate limits and lockouts, admin 2FA (TOTP), prepared SQL only, upload sniffing, traversal-safe static serving, audit log, integer-kobo money, transactional stock/coupon/points handling.

## Production
Serve over HTTPS via a reverse proxy, set `NODE_ENV=production` and `TRUST_PROXY=1`. Back up with `npm run backup`. No online payment gateway: Cash on delivery and bank transfer only. Demo product images are generated placeholders: replace them from the admin.

## Attack testing
`npm test` runs 176 tests: 94 first-wave attacks, 46 more hacker-style tests (`tests/hacker.test.js`: scanner paths, CORS, Host/request-smuggling, slowloris, JSON/compression bombs, session-cookie tampering, timing, credential stuffing, upload tricks, source scanning) and 36 functional tests. Names may only contain letters, numbers, spaces and `. , ' -`; `<` and `>` are refused in all text fields. Set `ALLOWED_HOSTS` in production.

## v3 additions
- **Emails & alerts**: order status emails, owner alerts (new orders, returns, security) to `onakposehaogaga@gmail.com`. Set `SMTP_URL` and `SITE_URL` in `.env` so they really send. A phone number is required at sign-up for SMS/WhatsApp verification; customers can sign in with their email or saved phone number. Verification codes also go to that saved phone when the SMS and/or WhatsApp webhook is configured: set `SMS_WEBHOOK_URL`/`SMS_WEBHOOK_TOKEN` and/or `WHATSAPP_WEBHOOK_URL`/`WHATSAPP_WEBHOOK_TOKEN`. Each HTTPS webhook receives `POST {to, text}` with an optional Bearer token. WhatsApp delivery requires a WhatsApp Business provider; the admin click-to-chat link remains separate.
- **Email verification**, optional customer **2FA**, **sign out everywhere**.
- **Shipping by state**, store pickup, ETA at checkout. Edit under Admin → Shipping zones.
- **Returns**, invoices & packing slips (order dialog → Print), WhatsApp click-to-chat, abandoned-cart reminders, size guides, Journal (blog), gift codes.
- **Admin roles**: owner / manager / staff (Admin → Team & roles).
- **Bot guard**, monitoring alerts, nightly backups (`backups/`, `BACKUP_KEEP`), `/api/health`.
- **Deploy**: see `deploy/` (Dockerfile, Caddyfile for HTTPS, systemd unit, off-site backup script). Always set `ALLOWED_HOSTS`, `TRUST_PROXY=1` and serve over HTTPS.
- Online payment goes through Paystack only (see below).

## Pay with your bank (Paystack)
1. Create a Paystack account (paystack.com), then copy the **secret key** (the live key, not the test key, for real money) into `PAYSTACK_SECRET_KEY=` in `.env`.
2. In Paystack: Settings > API Keys & Webhooks, set the webhook URL to `https://YOUR-DOMAIN/api/paystack/webhook`.
3. Set `SITE_URL=https://YOUR-DOMAIN`.
4. At checkout customers choose **Pay with your bank**. They are sent to Paystack's page, where they can transfer from any Nigerian bank app (including microfinance banks), use a USSD code, or pay by card. Paystack settles the money into the bank account you set in your Paystack dashboard (Settings > Payout account).
The order is marked paid only when Paystack confirms the exact amount (signed webhook or a direct check when the customer returns). Unpaid orders are cancelled after 2 hours; cancelling a paid order refunds it through Paystack.

## Backups and updating without touching your data

- **Nightly copy:** the store saves a copy of the database every night in `backups/` and keeps the newest 14.
- **Start-up copy:** every time the store starts, it first saves `backups/before-start-<date>.db` (once a day, newest 7 kept). This happens before any upgrade touches the database.
- **Copy on demand:** run `npm run backup`. It writes `backups/<date-time>/` with `og.db` and your `uploads/` photos, checks the copy, and never changes the live database.
- **Restore:** stop the store, replace `data/og.db` with the copy (and delete `data/og.db-wal` and `data/og.db-shm` if they exist), then start it again.
- **Updating the code:** copy the new files over the old ones, but keep your own `.env`, `data/` and `backups/` folders. The update zip never contains `data/` or `backups/`.
- Keep one copy somewhere else too (USB drive, cloud storage): a backup on the same machine does not survive a lost machine.

## Email codes

- **Sign-up:** the customer is emailed a 6-digit code and must type it before they can open the store. The code lasts 15 minutes, allows 5 tries, and a new one can be requested once a minute.
- **Forgot password:** they enter their email, receive a 6-digit code (valid 10 minutes), type it, and only then choose a new password. A reset by code also lifts any lock and signs them out everywhere.
- **If you deploy on Render, Railway or a similar host:** their free and hobby plans block SMTP (ports 25, 465 and 587), so the Gmail line above will time out there. Use the HTTPS option instead. Make a free Brevo account (300 emails a day), verify your sender address in it (Senders & IP), create an API key, then set these two variables in your host's dashboard (not in a file):
  `BREVO_API_KEY=your-key`
  `MAIL_FROM=OG Studio <the-address-you-verified@gmail.com>`
  Redeploy. Admin > Outbox shows the result of every email, with the error if one fails.
- **Getting the emails to real inboxes:** put one line in `.env`, for example for Gmail with an app password:
  `SMTP_URL=smtps://yourname%40gmail.com:your-app-password@smtp.gmail.com:465`
  (write `@` in the address as `%40`). Without it, every email is only saved in Admin > Outbox, and while testing on your own computer the code is printed in the terminal.

## Off-computer backups

The store already makes a checked backup every night in `backups/` on the same computer. A backup that lives next to the data is lost with the computer, so there are two ways to keep one somewhere else (Admin > Backups, owner only):

- **A second folder, automatic.** Add one line to `.env`, pointing at a folder that syncs to the cloud (Google Drive, OneDrive, Dropbox) or at a USB drive, and restart:
  `BACKUP_COPY_DIR=C:\Users\you\Google Drive\og-backups`
  Each night the store copies the newest backup and any new product photos there, checks the copy opens, and keeps the latest 14. If the copy fails (folder missing, disk full), you get an alert.
- **Download.** Admin > Backups > Download. You type your admin password (and two-step code if you use one) and get a compressed copy to keep on your phone or a USB drive. The file contains customer details, so keep it private.

To put a backup back: stop the store, then run `npm run restore -- backups/og-2026-12-23.db` (or the downloaded `.db.gz` file). It checks the file first, keeps your current database as `data/og-before-restore-<time>.db`, then swaps. Photos are in the `uploads` folder of the backup folder.

## Sales report

Admin > Sales report (owner and managers): sales, orders, average order, money actually received, new customers and how many buyers came back, a bar chart per day (per week for a year), best-selling products, categories, best customers, how people paid, order status mix, coupons used and what is running low. Cancelled and returned orders are not counted as sales.

## Legal pages

Terms of use, Privacy policy and Returns & refunds are at `/shop/terms`, `/shop/privacy` and `/shop/returns`. They are linked in the footer and at sign-up, and anyone can read them without signing in. The returns page uses the return window from Admin > Settings. They are plain-English starting points written for a Nigerian online store: have a lawyer read them, and edit the wording in `public/shop/views-c.js`, before you rely on them.

## Wrong passwords

- 5 wrong passwords in a row lock a customer for 15 minutes. During the lock the password box is switched off and a countdown shows. Trying again during a lock adds 15 more minutes.
- When a lock ends they get a fresh 5 tries, but the total of wrong passwords is still counted.
- After more than 50 wrong passwords in total the lock becomes 2 days, and every further wrong password adds one more day (never more than 30 days).
- A correct sign-in clears the count. Resetting the password with the emailed code unlocks at once. You can also unlock a customer yourself: Admin > Customers > open the customer > Unlock now.
- Admin accounts keep the 15-minute rule only (never longer than 24 hours), so you can never be locked out for days.
