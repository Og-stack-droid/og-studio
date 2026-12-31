'use strict';
// First start: creates the admin account from ADMIN_PASSWORD and, if wanted, the demo products.
const cfg = require('./config');
const { get, run, tx } = require('./db');
const sec = require('./security');

const CATS = ['Outerwear', 'Tops', 'Bottoms', 'Accessories', 'Footwear'];
// price in kobo. [name, cat, priceNaira, imgIdx, description, sizes, discount, featured, tags, dropInDays]
const DEMO = [
  [
    'Void Hoodie',
    'Outerwear',
    48000,
    1,
    'Heavyweight 480gsm brushed fleece. Boxy fit, dropped shoulder, embroidered OG mark.',
    'S,M,L,XL',
    0,
    1,
    'hoodie,heavyweight',
    0,
  ],
  [
    'Mono Tee',
    'Tops',
    18000,
    2,
    'Combed 240gsm cotton jersey with a clean, structured neckline. Built to hold its shape.',
    'S,M,L,XL',
    15,
    1,
    'tee,essential',
    0,
  ],
  [
    'Signal Cap',
    'Accessories',
    12000,
    3,
    'Six-panel unstructured cap in washed cotton twill. Tonal OG embroidery.',
    'One size',
    0,
    0,
    'cap',
    0,
  ],
  [
    'Carry Tote',
    'Accessories',
    26000,
    4,
    'Waxed canvas tote with a bonded interior pocket and reinforced handles.',
    'One size',
    0,
    0,
    'bag',
    0,
  ],
  [
    'Slate Trousers',
    'Bottoms',
    38000,
    5,
    'Relaxed tapered trousers in a crisp cotton-nylon blend. Hidden zip pocket.',
    '30,32,34,36',
    0,
    1,
    'trousers',
    0,
  ],
  [
    'Axis Runner',
    'Footwear',
    85000,
    6,
    'Low-profile leather runner on a cushioned monochrome sole.',
    '40,41,42,43,44',
    20,
    1,
    'sneaker,shoe',
    0,
  ],
  [
    'Halo Ring',
    'Accessories',
    22000,
    7,
    'Polished stainless steel ring. Hypoallergenic, waterproof, never tarnishes.',
    '7,8,9,10',
    0,
    0,
    'ring,steel',
    0,
  ],
  [
    'Shell Jacket',
    'Outerwear',
    95000,
    8,
    'Water-resistant technical shell with taped seams and a packable hood.',
    'S,M,L,XL',
    0,
    1,
    'jacket,waterproof',
    0,
  ],
  [
    'Chrono 01',
    'Accessories',
    120000,
    9,
    'Minimal quartz watch. Sapphire-coated glass, matte steel case, 5ATM.',
    'One size',
    10,
    0,
    'watch',
    0,
  ],
  [
    'Pair of Socks',
    'Accessories',
    6000,
    10,
    'Three-pack of cushioned ribbed socks in black and white.',
    'One size',
    0,
    0,
    'socks,basics',
    0,
  ],
  [
    'Fold Scarf',
    'Accessories',
    15000,
    11,
    'Double-faced brushed wool scarf, black on one side, white on the other.',
    'One size',
    0,
    0,
    'scarf,wool',
    0,
  ],
  [
    'Eclipse Hoodie (Drop)',
    'Outerwear',
    62000,
    12,
    'Limited run. Reversible-tone heavyweight hoodie. Numbered tag inside.',
    'S,M,L,XL',
    0,
    0,
    'limited,drop',
    6,
  ],
];

// Once the admin exists the plaintext password has done its job: remove it from .env automatically.
function scrubEnv() {
  if (process.env.NODE_ENV === 'test') return;
  try {
    const fs = require('fs'),
      path = require('path'),
      f = path.join(cfg.ROOT, '.env');
    if (!fs.existsSync(f)) return;
    const t = fs.readFileSync(f, 'utf8');
    if (!/^\s*ADMIN_PASSWORD\s*=/m.test(t)) return;
    fs.writeFileSync(
      f,
      t.replace(
        /^\s*ADMIN_PASSWORD\s*=.*$/m,
        '# ADMIN_PASSWORD removed automatically after first start. To reset: ADMIN_PASSWORD="new" npm run set-admin'
      ),
      { mode: 0o600 }
    );
    console.log('  [security] ADMIN_PASSWORD was removed from .env.');
  } catch (e) {
    console.warn(
      '  [security] Could not remove ADMIN_PASSWORD from .env: ' +
        e.message +
        ' (delete the line yourself)'
    );
  }
}
const GUIDES = {
  Outerwear:
    'S — chest 108cm, length 68cm\nM — chest 112cm, length 70cm\nL — chest 116cm, length 72cm\nXL — chest 120cm, length 74cm\nOur pieces run boxy. Between sizes, size down for a closer fit.',
  Tops: 'S — chest 104cm, length 69cm\nM — chest 108cm, length 71cm\nL — chest 112cm, length 73cm\nXL — chest 116cm, length 75cm\nBoxy fit. Size down for a closer fit.',
  Bottoms:
    'S — waist 76cm, inseam 78cm\nM — waist 82cm, inseam 79cm\nL — waist 88cm, inseam 80cm\nXL — waist 94cm, inseam 81cm',
  Footwear:
    'EU 40 — 25.5cm\nEU 41 — 26.3cm\nEU 42 — 27cm\nEU 43 — 27.8cm\nEU 44 — 28.5cm\nBetween sizes, size up.',
};
function run_() {
  tx(() => {
    if (!get('SELECT 1 x FROM admins LIMIT 1')) {
      const pw = cfg.ADMIN_PASSWORD;
      if (!pw) {
        console.warn(
          '\n  [setup] No admin account yet. Run:  ADMIN_PASSWORD="your-password" npm run set-admin\n'
        );
      } else {
        // hashing is async; do it synchronously once at first boot
        const crypto = require('crypto');
        const salt = crypto.randomBytes(16);
        const key = crypto.scryptSync(pw, salt, 64, {
          N: 1 << 15,
          r: 8,
          p: 1,
          maxmem: 128 * 1024 * 1024,
        });
        run(
          'INSERT INTO admins(username,pass_hash,created_at) VALUES (?,?,?)',
          cfg.ADMIN_USERNAME,
          `scrypt$15$8$1$${salt.toString('base64')}$${key.toString('base64')}`,
          Date.now()
        );
        console.log(`  [setup] Admin "${cfg.ADMIN_USERNAME}" created.`);
        setImmediate(scrubEnv);
      }
    } else if (cfg.ADMIN_PASSWORD) {
      console.warn('  [security] ADMIN_PASSWORD is still set. The admin already exists.');
      setImmediate(scrubEnv);
    }
    if (cfg.IS_PROD && (!cfg.ALLOWED_HOSTS || !cfg.ALLOWED_HOSTS.length || !cfg.SITE_URL))
      console.warn(
        '  [security] Production: set ALLOWED_HOSTS and SITE_URL in .env, TRUST_PROXY=1 behind your HTTPS proxy.'
      );
    if (
      !cfg.SEED_DEMO ||
      get('SELECT 1 x FROM products LIMIT 1') ||
      get('SELECT 1 x FROM categories LIMIT 1')
    )
      return;
    const now = Date.now();
    const cat = {};
    CATS.forEach((n, i) => {
      cat[n] = Number(
        run(
          'INSERT INTO categories(name,slug,sort,size_guide) VALUES (?,?,?,?)',
          n,
          n.toLowerCase(),
          i,
          GUIDES[n] || ''
        ).lastInsertRowid
      );
    });
    for (const [name, c, price, img, desc, sizes, disc, feat, tags, dropDays] of DEMO) {
      const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const n = String(img).padStart(2, '0');
      const pid = Number(
        run(
          `INSERT INTO products(slug,name,description,category_id,price,discount_pct,status,featured,drop_at,images,tags,sold,views,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?)`,
          slug,
          name,
          desc,
          cat[c],
          price * 100,
          disc,
          feat,
          dropDays ? now + dropDays * 864e5 : 0,
          JSON.stringify([`/assets/products/p${n}-a.webp`, `/assets/products/p${n}-b.webp`]),
          JSON.stringify(tags.split(',')),
          Math.floor(Math.random() * 40),
          Math.floor(Math.random() * 400),
          now - img * 864e5 * 3,
          now
        ).lastInsertRowid
      );
      for (const s of sizes.split(','))
        run(
          'INSERT INTO variants(product_id,size,color,sku,stock) VALUES (?,?,?,?,?)',
          pid,
          s,
          '',
          `OG-${n}-${s.replace(/\s/g, '')}`.toUpperCase(),
          dropDays ? 40 : 6 + Math.floor(Math.random() * 20)
        );
    }
    run(
      "INSERT INTO coupons(code,type,value,min_spend,one_per_customer,created_at) VALUES ('WELCOME10','percent',10,0,1,?)",
      now
    );
    run(
      "INSERT INTO coupons(code,type,value,min_spend,one_per_customer,created_at) VALUES ('OG5000','fixed',500000,3000000,1,?)",
      now
    );
    console.log('  [setup] Demo catalogue created.');
  });
}
module.exports = { run: run_ };
