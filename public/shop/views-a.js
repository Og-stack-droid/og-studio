/* Shop views A: chrome (header/footer), home, listing, product page */
(function () {
  'use strict';
  var OG = window.OG,
    h = OG.h;

  // Chrome
  OG.ui.header = function () {
    var hd = OG.$('#hdr');
    if (!hd) return;
    OG.clear(hd);
    var cnt = OG.cartCount();
    hd.appendChild(
      OG.link('/', 'logo', [
        h('img', { src: '/assets/logo.svg', alt: '' }),
        h('span', null, 'OG STUDIO'),
      ])
    );
    hd.appendChild(
      h(
        'nav',
        { class: 'nav', 'aria-label': 'Main' },
        OG.link('/products', null, 'Shop'),
        OG.link('/products?sort=new', null, 'New'),
        OG.link('/products?sale=1', null, 'Sale'),
        OG.link('/products?drop=1', null, 'Drops'),
        OG.link('/track', null, 'Track order')
      )
    );
    hd.appendChild(
      h(
        'div',
        { class: 'tools' },
        h(
          'button',
          { class: 'srch', 'aria-label': 'Search', onclick: OG.openPalette },
          OG.icon('search'),
          h('span', null, 'Search'),
          h('span', { class: 'kbd' }, /Mac/.test(navigator.platform) ? '⌘K' : 'Ctrl K')
        ),
        h(
          'button',
          {
            class: 'ib',
            'aria-label': 'Invert colours',
            title: 'Invert colours',
            onclick: function () {
              OG.setTheme(!document.body.classList.contains('light'));
            },
          },
          OG.icon('sun')
        ),
        OG.link(OG.user ? '/account?tab=wishlist' : '/login', 'ib', [
          OG.icon('heart'),
          OG.wish.size ? h('span', { class: 'badge' }, OG.wish.size) : null,
        ]),
        OG.link(OG.user ? '/account' : '/login', 'ib', [OG.icon('user')]),
        h(
          'button',
          { class: 'ib', 'aria-label': 'Open bag, ' + cnt + ' items', onclick: OG.openDrawer },
          OG.icon('bag'),
          cnt ? h('span', { class: 'badge' }, cnt) : null
        )
      )
    );
    OG.ui.navMark();
  };
  OG.ui.navMark = function () {
    var cur = location.pathname + location.search;
    Array.prototype.forEach.call(document.querySelectorAll('.nav a'), function (a) {
      a.classList.toggle(
        'on',
        a.getAttribute('href') === cur ||
          (a.getAttribute('href') === '/shop/products' &&
            location.pathname === '/shop/products' &&
            !location.search)
      );
    });
  };
  OG.setTheme = function (light) {
    document.body.classList.toggle('light', light);
    OG.ls.set('og_light', light);
    var m = document.querySelector('meta[name=theme-color]');
    if (m) m.content = light ? '#ffffff' : '#000000';
  };
  OG.ui.footer = function () {
    var s = OG.cfg,
      f = OG.$('#ftr');
    OG.clear(f);
    var email = h('input', {
      class: 'inp',
      type: 'email',
      placeholder: 'Your email',
      'aria-label': 'Email',
      required: true,
      maxlength: 254,
    });
    var msg = h('div', { class: 'ok muted' });

    // Where to reach the shop. Only shows what the owner has filled in.
    var reach = h('ul', { class: 'reach' });
    if (s.contact_email)
      reach.appendChild(
        h('li', null, h('a', { href: 'mailto:' + s.contact_email }, s.contact_email))
      );
    if (s.contact_phone)
      reach.appendChild(
        h(
          'li',
          null,
          h('a', { href: 'tel:' + String(s.contact_phone).replace(/[^\d+]/g, '') }, s.contact_phone)
        )
      );

    f.appendChild(
      h(
        'div',
        { class: 'cols' },
        h(
          'div',
          null,
          h('div', { class: 'big' }, s.store_name),
          h('p', { class: 'muted' }, s.tagline),
          reach
        ),
        h(
          'div',
          null,
          h('h4', null, 'Shop'),
          h(
            'ul',
            null,
            h('li', null, OG.link('/products', null, 'All products')),
            h('li', null, OG.link('/products?sort=new', null, 'New arrivals')),
            h('li', null, OG.link('/products?sale=1', null, 'Sale')),
            h('li', null, OG.link('/products?drop=1', null, 'Upcoming drops'))
          )
        ),
        h(
          'div',
          null,
          h('h4', null, 'Help'),
          h(
            'ul',
            null,
            h('li', null, OG.link('/track', null, 'Track an order')),
            h('li', null, OG.link('/help', null, 'Contact & FAQ')),
            h('li', null, OG.link('/account', null, 'My account')),
            h('li', null, OG.link('/journal', null, 'Journal')),
            h('li', null, OG.link('/returns', null, 'Returns & refunds')),
            h('li', null, OG.link('/terms', null, 'Terms of use')),
            h('li', null, OG.link('/privacy', null, 'Privacy policy')),
            h('li', null, h('a', { href: '/' }, 'Studio portfolio'))
          )
        ),
        h(
          'div',
          null,
          h('h4', null, 'Stay in the loop'),
          h('p', { class: 'muted' }, 'Drops, restocks and the odd sale. Nothing else.'),
          h(
            'form',
            {
              class: 'news',
              onsubmit: function (e) {
                e.preventDefault();
                OG.api('/subscribe', { method: 'POST', body: { email: email.value } })
                  .then(function () {
                    msg.textContent = 'You are on the list.';
                    email.value = '';
                  })
                  .catch(function (er) {
                    msg.textContent = er.message;
                  });
              },
            },
            email,
            h('button', { class: 'btn', type: 'submit' }, 'Join')
          ),
          msg
        )
      )
    );
    f.appendChild(
      h(
        'div',
        { class: 'base' },
        h('span', null, '© ' + new Date().getFullYear() + ' ' + s.store_name),
        h('span', null, 'Pay online, on delivery or by bank transfer')
      )
    );
  };

  // Product card
  OG.card = function (p) {
    var heart = h(
      'button',
      {
        class: 'heart' + (OG.wish.has(p.id) ? ' on' : ''),
        'aria-label': 'Save to favourites',
        onclick: function (e) {
          e.preventDefault();
          e.stopPropagation();
          OG.toggleWish(p.id, heart);
        },
      },
      OG.icon('heart')
    );
    var tags = [];
    if (p.dropAt) tags.push(h('span', { class: 'tag' }, 'Drop'));
    else if (p.pct) tags.push(h('span', { class: 'tag' }, '-' + p.pct + '%'));
    else if (p.isNew) tags.push(h('span', { class: 'tag o' }, 'New'));
    if (p.lowStock) tags.push(h('span', { class: 'tag o' }, 'Low stock'));
    return h(
      'a',
      { class: 'pc', href: '/shop/product/' + p.slug, 'data-link': '' },
      h(
        'div',
        { class: 'im' },
        p.image
          ? h('img', { src: p.image, alt: p.name, loading: 'lazy', width: 800, height: 1000 })
          : null,
        p.image2
          ? h('img', { src: p.image2, alt: '', loading: 'lazy', width: 800, height: 1000 })
          : null,
        h('div', { class: 'tags' }, tags),
        heart,
        p.soldOut ? h('div', { class: 'sold' }, 'Sold out') : null
      ),
      h('div', { class: 'nm' }, h('span', null, p.name), OG.priceTag(p)),
      h('div', { class: 'ct' }, p.category)
    );
  };
  OG.priceTag = function (p) {
    return h(
      'span',
      { class: 'price' },
      p.original > p.price ? h('s', null, OG.money(p.original)) : null,
      OG.money(p.price)
    );
  };
  function skeletons(n) {
    var g = h('div', { class: 'pgrid' });
    for (var i = 0; i < n; i++) g.appendChild(h('div', { class: 'skeleton' }));
    return g;
  }

  // Home
  OG.route('/', function () {
    var root = h('div'),
      s = OG.cfg;

    // The right half of the hero shows the first featured piece once the products arrive.
    var figure = h('div', { class: 'hero-fig' });
    root.appendChild(
      h(
        'section',
        { class: 'hero' },
        h(
          'div',
          { class: 'hero-copy' },
          h('div', { class: 'eyebrow' }, 'Lagos · Season 26'),
          h('h1', null, 'Heavy fabrics, plain cuts, small runs.'),
          h(
            'p',
            null,
            'Hoodies, tees and trousers made to be worn for years. Black, white and grey, nothing loud.'
          ),
          h(
            'div',
            { class: 'cta' },
            OG.link('/products', 'btn', 'Shop all'),
            OG.link('/products?sale=1', 'btn ghost', 'View sale')
          )
        ),
        figure
      )
    );

    var index = h('nav', { class: 'cat-index', 'aria-label': 'Categories' });
    root.appendChild(index);

    var wrap = h('div', { class: 'wrap' });
    root.appendChild(wrap);
    var featured = h('div'),
      drops = h('div'),
      recent = h('div');
    wrap.appendChild(drops);
    wrap.appendChild(
      h(
        'div',
        { class: 'sec-h' },
        h('h2', { class: 'h2' }, 'This season'),
        OG.link('/products?featured=1', 'link', 'See everything →')
      )
    );
    wrap.appendChild(skeletons(4));
    var sk = wrap.lastChild;
    wrap.appendChild(featured);

    wrap.appendChild(
      h(
        'section',
        { class: 'note' },
        h('div', { class: 'eyebrow' }, 'A note from the studio'),
        h(
          'p',
          null,
          'We keep the range small on purpose. Fewer pieces means each one gets proper attention before it goes on sale.'
        )
      )
    );

    wrap.appendChild(
      h(
        'ul',
        { class: 'perks' },
        h(
          'li',
          null,
          h('b', null, 'Free delivery'),
          h('span', null, 'On orders over ' + OG.money(s.free_shipping_over))
        ),
        h(
          'li',
          null,
          h('b', null, 'Pay how you like'),
          h('span', null, 'Online, on delivery, or by bank transfer')
        ),
        h(
          'li',
          null,
          h('b', null, 'Earn points'),
          h('span', null, '1 point for every ₦100, spend them at checkout')
        ),
        h(
          'li',
          null,
          h('b', null, 'Track your order'),
          h('span', null, 'See where it is, step by step')
        )
      )
    );
    wrap.appendChild(recent);

    Promise.all([
      OG.api('/categories'),
      OG.api('/products?featured=1&limit=8'),
      OG.api('/products?drop=1&limit=4'),
    ])
      .then(function (r) {
        r[0].items
          .filter(function (c) {
            return c.count;
          })
          .forEach(function (c) {
            index.appendChild(
              OG.link('/products?category=' + c.slug, null, [
                c.name,
                h('sup', null, String(c.count)),
              ])
            );
          });
        sk.remove();

        var picks = r[1].items.slice();
        var lead = picks.length > 1 && picks[0].image ? picks.shift() : null;
        if (lead) {
          figure.appendChild(
            OG.link('/product/' + lead.slug, 'hero-card', [
              h('img', { src: lead.image, alt: lead.name, width: 800, height: 1000 }),
              h('span', { class: 'hero-cap' }, lead.name + ' · ' + OG.money(lead.price)),
            ])
          );
        } else {
          figure.remove();
        }
        var g = h('div', { class: 'pgrid feat' });
        picks.forEach(function (p) {
          g.appendChild(OG.card(p));
        });
        featured.appendChild(g);

        if (r[2].items.length) {
          var d = r[2].items[0];
          drops.appendChild(h('div', { class: 'sec-h' }, h('h2', { class: 'h2' }, 'Next drop')));
          drops.appendChild(
            h(
              'div',
              { class: 'drop-feature' },
              h(
                'div',
                { class: 'drop-copy' },
                h('div', { class: 'eyebrow' }, 'Limited · numbered'),
                h('h3', { class: 'h2' }, d.name),
                h('p', { class: 'muted' }, 'Drops in'),
                OG.countdown(d.dropAt, function () {
                  OG.render();
                }),
                OG.link('/product/' + d.slug, 'btn', 'Get notified')
              ),
              h('div', { class: 'drop-card' }, OG.card(d))
            )
          );
        }

        var rv = OG.recent();
        if (rv.length) {
          recent.appendChild(
            h('div', { class: 'sec-h' }, h('h2', { class: 'h2' }, 'Recently viewed'))
          );
          var st = h('div', { class: 'strip' });
          rv.forEach(function (p) {
            st.appendChild(
              OG.card(
                Object.assign(
                  {
                    original: 0,
                    pct: 0,
                    image2: '',
                    soldOut: false,
                    lowStock: false,
                    isNew: false,
                    dropAt: 0,
                  },
                  p
                )
              )
            );
          });
          recent.appendChild(st);
        }
      })
      .catch(function () {
        sk.remove();
        figure.remove();
        wrap.insertBefore(
          h('p', { class: 'muted' }, 'Could not load products right now.'),
          featured
        );
      });
    return root;
  });

  // Listing
  OG.route('/products', function (_, q) {
    var root = h('div', { class: 'wrap' }),
      grid = h('div'),
      pager = h('div', { class: 'pager' }),
      chips = h('div', { class: 'chips' });
    var state = {
      category: q.get('category') || '',
      sort: q.get('sort') || 'featured',
      q: q.get('q') || '',
      sale: q.get('sale') === '1',
      featured: q.get('featured') === '1',
      drop: q.get('drop') === '1',
      instock: q.get('instock') === '1',
      page: parseInt(q.get('page'), 10) || 1,
    };
    var title = state.sale
      ? 'Sale'
      : state.drop
        ? 'Drops'
        : state.featured
          ? 'Featured'
          : state.q
            ? 'Results: ' + state.q
            : state.sort === 'new'
              ? 'New in'
              : 'All products';
    root.appendChild(h('h1', { class: 'h1 page-title' }, title));
    var sel = h(
      'select',
      {
        class: 'inp',
        'aria-label': 'Sort',
        onchange: function () {
          state.sort = sel.value;
          state.page = 1;
          load();
        },
      },
      [
        ['featured', 'Featured'],
        ['new', 'Newest'],
        ['popular', 'Best selling'],
        ['price_asc', 'Price: low to high'],
        ['price_desc', 'Price: high to low'],
        ['rating', 'Top rated'],
      ].map(function (o) {
        return h('option', { value: o[0], selected: o[0] === state.sort }, o[1]);
      })
    );
    var stock = h(
      'label',
      { class: 'chip' + (state.instock ? ' on' : '') },
      h('input', {
        type: 'checkbox',
        checked: state.instock,
        class: 'sr',
        onchange: function (e) {
          state.instock = e.target.checked;
          stock.classList.toggle('on', state.instock);
          state.page = 1;
          load();
        },
      }),
      ' In stock'
    );
    stock.firstChild.style.cssText = 'position:absolute;opacity:0;pointer-events:none';
    root.appendChild(h('div', { class: 'bar' }, chips, h('div', { class: 'row' }, stock, sel)));
    root.lastChild.lastChild.style.cssText = 'flex:0;gap:10px;align-items:center';
    root.appendChild(grid);
    root.appendChild(pager);
    function drawChips(cats) {
      OG.clear(chips);
      chips.appendChild(
        h(
          'button',
          {
            class: 'chip' + (!state.category ? ' on' : ''),
            onclick: function () {
              state.category = '';
              state.page = 1;
              load();
            },
          },
          'All'
        )
      );
      cats.forEach(function (c) {
        chips.appendChild(
          h(
            'button',
            {
              class: 'chip' + (state.category === c.slug ? ' on' : ''),
              onclick: function () {
                state.category = c.slug;
                state.page = 1;
                load();
              },
            },
            c.name
          )
        );
      });
    }
    var cats = [];
    function load() {
      var p = new URLSearchParams();
      if (state.category) p.set('category', state.category);
      if (state.sort !== 'featured') p.set('sort', state.sort);
      if (state.q) p.set('q', state.q);
      if (state.sale) p.set('sale', 1);
      if (state.featured) p.set('featured', 1);
      if (state.drop) p.set('drop', 1);
      if (state.instock) p.set('instock', 1);
      if (state.page > 1) p.set('page', state.page);
      history.replaceState(null, '', '/shop/products' + (p.toString() ? '?' + p : ''));
      drawChips(cats);
      OG.clear(grid);
      grid.appendChild(skeletons(8));
      OG.clear(pager);
      var api = new URLSearchParams(p);
      api.set('limit', 12);
      return OG.api('/products?' + api)
        .then(function (r) {
          OG.clear(grid);
          if (!r.items.length) {
            grid.appendChild(
              h(
                'div',
                { class: 'empty' },
                h('h3', null, 'Nothing here yet'),
                h('p', null, 'Try another filter or search term.')
              )
            );
            return;
          }
          var g = h('div', { class: 'pgrid' });
          r.items.forEach(function (x) {
            g.appendChild(OG.card(x));
          });
          grid.appendChild(g);
          if (r.pages > 1) {
            pager.appendChild(
              h(
                'button',
                {
                  disabled: r.page <= 1,
                  'aria-label': 'Previous page',
                  onclick: function () {
                    state.page--;
                    load();
                    window.scrollTo(0, 0);
                  },
                },
                '←'
              )
            );
            for (var i = 1; i <= r.pages; i++)
              (function (n) {
                pager.appendChild(
                  h(
                    'button',
                    {
                      class: n === r.page ? 'on' : '',
                      onclick: function () {
                        state.page = n;
                        load();
                        window.scrollTo(0, 0);
                      },
                    },
                    n
                  )
                );
              })(i);
            pager.appendChild(
              h(
                'button',
                {
                  disabled: r.page >= r.pages,
                  'aria-label': 'Next page',
                  onclick: function () {
                    state.page++;
                    load();
                    window.scrollTo(0, 0);
                  },
                },
                '→'
              )
            );
          }
        })
        .catch(function (e) {
          OG.clear(grid);
          grid.appendChild(OG.errorView(e));
        });
    }
    OG.api('/categories')
      .then(function (r) {
        cats = r.items.filter(function (c) {
          return c.count;
        });
        drawChips(cats);
      })
      .catch(function () {});
    load();
    return root;
  });

  // Product page
  OG.route('/product/:slug', function (params) {
    return OG.api('/products/' + encodeURIComponent(params.slug)).then(function (p) {
      document.title = p.name + ' — OG Studio';
      OG.pushRecent(p);
      var root = h('div', { class: 'wrap' }),
        sel = null,
        qty = 1,
        imgs = p.images.length ? p.images : [p.image].filter(Boolean),
        cur = 0;
      var main = h(
        'div',
        { class: 'main' },
        h('img', { src: imgs[0] || '', alt: p.name, width: 800, height: 1000 })
      );
      main.addEventListener('pointermove', function (e) {
        var r = main.getBoundingClientRect(),
          im = main.firstChild;
        if (!main.classList.contains('z')) return;
        im.style.transformOrigin =
          ((e.clientX - r.left) / r.width) * 100 +
          '% ' +
          ((e.clientY - r.top) / r.height) * 100 +
          '%';
      });
      main.addEventListener('click', function () {
        main.classList.toggle('z');
      });
      main.addEventListener('pointerleave', function () {
        main.classList.remove('z');
      });
      var thumbs = h('div', { class: 'th' });
      imgs.forEach(function (src, i) {
        var b = h(
          'button',
          {
            class: i === 0 ? 'on' : '',
            'aria-label': 'Image ' + (i + 1),
            onclick: function () {
              cur = i;
              main.firstChild.src = src;
              Array.prototype.forEach.call(thumbs.children, function (c, j) {
                c.classList.toggle('on', j === i);
              });
            },
          },
          h('img', { src: src, alt: '', loading: 'lazy' })
        );
        thumbs.appendChild(b);
      });
      var err = h('div', { class: 'err', role: 'alert' });
      var optBox = h('div', { class: 'opts', role: 'radiogroup', 'aria-label': 'Choose size' });
      p.variants.forEach(function (v) {
        var b = h(
          'button',
          {
            class: 'opt',
            role: 'radio',
            'aria-checked': 'false',
            disabled: v.stock <= 0,
            title: v.stock <= 0 ? 'Sold out' : v.stock <= 5 ? 'Only ' + v.stock + ' left' : '',
            onclick: function () {
              sel = v;
              err.textContent = '';
              Array.prototype.forEach.call(optBox.children, function (c) {
                c.classList.remove('on');
                c.setAttribute('aria-checked', 'false');
              });
              b.classList.add('on');
              b.setAttribute('aria-checked', 'true');
              stockNote.textContent = v.stock <= 5 ? 'Only ' + v.stock + ' left' : '';
              qty = Math.min(qty, v.stock);
              qEl.textContent = qty;
            },
          },
          OG.label(v)
        );
        optBox.appendChild(b);
      });
      if (p.variants.length === 1 && p.variants[0].stock > 0)
        setTimeout(function () {
          optBox.firstChild.click();
        }, 0);
      var stockNote = h('span', { class: 'muted' }),
        qEl = h('b', null, '1');
      var qtyBox = h(
        'div',
        { class: 'qty' },
        h(
          'button',
          {
            'aria-label': 'Less',
            onclick: function () {
              qty = Math.max(1, qty - 1);
              qEl.textContent = qty;
            },
          },
          '−'
        ),
        qEl,
        h(
          'button',
          {
            'aria-label': 'More',
            onclick: function () {
              var max = sel ? Math.min(10, sel.stock) : 10;
              qty = Math.min(max, qty + 1);
              qEl.textContent = qty;
            },
          },
          '+'
        )
      );
      var heart = h(
        'button',
        {
          class: 'btn ghost heart-btn' + (p.wished ? ' on' : ''),
          'aria-label': 'Save to favourites',
          onclick: function () {
            OG.toggleWish(p.id).then(function () {
              heart.firstChild.style.fill = OG.wish.has(p.id) ? 'currentColor' : 'none';
            });
          },
        },
        OG.icon('heart')
      );
      heart.style.cssText = 'flex:0 0 52px;padding:0';
      heart.firstChild.style.cssText =
        'width:20px;height:20px;fill:' +
        (p.wished ? 'currentColor' : 'none') +
        ';stroke:currentColor;stroke-width:1.7';
      var add = h(
        'button',
        {
          class: 'btn',
          onclick: function () {
            if (!sel) {
              err.textContent = 'Please choose an option first.';
              optBox.scrollIntoView({ block: 'center', behavior: 'smooth' });
              return;
            }
            OG.addToCart({
              variantId: sel.id,
              qty: qty,
              name: p.name,
              image: p.image,
              label: OG.label(sel),
              slug: p.slug,
              unit: p.price,
            });
            OG.toast('Added to bag');
            OG.openDrawer();
          },
        },
        'Add to bag'
      );
      var buy = [];
      if (p.dropAt) {
        var em = h('input', {
          class: 'inp',
          type: 'email',
          placeholder: 'Email me when it drops',
          'aria-label': 'Email',
          maxlength: 254,
          value: OG.user ? OG.user.email : '',
        });
        buy.push(
          h(
            'div',
            { class: 'drop' },
            h('small', null, 'Drops in'),
            OG.countdown(p.dropAt, function () {
              OG.render();
            }),
            h('br'),
            h(
              'form',
              {
                class: 'row',
                onsubmit: function (e) {
                  e.preventDefault();
                  OG.api('/notify', { method: 'POST', body: { productId: p.id, email: em.value } })
                    .then(function () {
                      OG.toast('We will email you at launch');
                    })
                    .catch(function (x) {
                      OG.toast(x.message, true);
                    });
                },
              },
              em,
              h('button', { class: 'btn' }, 'Notify me')
            )
          )
        );
        buy[0].lastChild.lastChild.style.flex = '0 0 auto';
      } else if (p.soldOut) {
        var em2 = h('input', {
          class: 'inp',
          type: 'email',
          placeholder: 'Email when back in stock',
          'aria-label': 'Email',
          maxlength: 254,
          value: OG.user ? OG.user.email : '',
        });
        buy.push(
          h(
            'div',
            { class: 'drop' },
            h('small', null, 'Sold out'),
            h('br'),
            h(
              'form',
              {
                class: 'row',
                onsubmit: function (e) {
                  e.preventDefault();
                  OG.api('/notify', { method: 'POST', body: { productId: p.id, email: em2.value } })
                    .then(function () {
                      OG.toast('We will let you know');
                    })
                    .catch(function (x) {
                      OG.toast(x.message, true);
                    });
                },
              },
              em2,
              h('button', { class: 'btn' }, 'Notify me')
            )
          )
        );
        buy[0].lastChild.lastChild.style.flex = '0 0 auto';
      } else {
        buy.push(
          h('div', { class: 'eyebrow' }, 'Size / option'),
          optBox,
          err,
          h('div', { class: 'row' }, qtyBox, stockNote),
          h('div', { class: 'buyrow' }, add, heart)
        );
        buy[buy.length - 2].style.cssText = 'display:flex;align-items:center;gap:14px';
        if (p.sizeGuide)
          buy.push(
            h(
              'button',
              {
                class: 'link fit size-link',
                type: 'button',
                onclick: function () {
                  OG.sizeGuide(p.sizeGuide);
                },
              },
              'Size guide'
            )
          );
        var sizes = p.variants.filter(function (v) {
          return /^(XS|S|M|L|XL|XXL)$/.test(v.size);
        });
        if (sizes.length > 1)
          buy.push(
            h(
              'button',
              {
                class: 'link fit size-link',
                onclick: function () {
                  fitFinder(sizes, function (s) {
                    Array.prototype.forEach.call(optBox.children, function (c) {
                      if (c.textContent.indexOf(s) === 0 && !c.disabled) c.click();
                    });
                  });
                },
              },
              'Not sure about your size? Fit finder'
            )
          );
      }
      var info = h(
        'div',
        { class: 'info' },
        h('div', { class: 'eyebrow' }, p.category),
        h('h1', null, p.name),
        h(
          'div',
          { class: 'price' },
          OG.priceTag(p),
          p.pct ? h('span', { class: 'pct' }, '-' + p.pct + '%') : null
        ),
        p.ratingCount
          ? h(
              'div',
              { class: 'stars', 'aria-label': p.rating + ' out of 5' },
              OG.stars(p.rating),
              h('span', { class: 'muted' }, ' ' + p.rating + ' (' + p.ratingCount + ')')
            )
          : null,
        h('br'),
        buy,
        h(
          'div',
          { class: 'acc' },
          h(
            'details',
            { open: true },
            h('summary', null, 'Description'),
            h('p', null, p.description || 'No description yet.')
          ),
          h(
            'details',
            null,
            h('summary', null, 'Delivery & returns'),
            h(
              'p',
              null,
              'Delivery in 1–5 working days. Free over ' +
                OG.money(OG.cfg.free_shipping_over) +
                '. Pay on delivery or by bank transfer. Unworn items can be returned within 7 days.'
            )
          ),
          h(
            'details',
            null,
            h('summary', null, 'Share'),
            h(
              'p',
              null,
              h(
                'button',
                {
                  class: 'link',
                  onclick: function () {
                    var u = location.href;
                    if (navigator.share)
                      navigator.share({ title: p.name, url: u }).catch(function () {});
                    else if (navigator.clipboard)
                      navigator.clipboard.writeText(u).then(function () {
                        OG.toast('Link copied');
                      });
                  },
                },
                'Share or copy link'
              )
            )
          )
        )
      );
      info.querySelector('.acc p').style.whiteSpace = 'pre-line';
      root.appendChild(h('div', { class: 'pdp' }, h('div', { class: 'gal' }, thumbs, main), info));
      // reviews
      var rv = h('div');
      root.appendChild(h('div', { class: 'sec-h' }, h('h2', { class: 'h2' }, 'Reviews')));
      if (p.canReview && !p.reviewed) rv.appendChild(reviewForm(p));
      if (!p.reviews.length) rv.appendChild(h('p', { class: 'muted' }, 'No reviews yet.'));
      p.reviews.forEach(function (r) {
        rv.appendChild(
          h(
            'div',
            { class: 'review' },
            h('div', { class: 'stars' }, OG.stars(r.rating)),
            h('h4', null, r.title || ''),
            h('p', null, r.body),
            h(
              'small',
              { class: 'muted' },
              r.author +
                ' · ' +
                new Date(r.at).toLocaleDateString('en-NG', { month: 'short', year: 'numeric' })
            )
          )
        );
      });
      root.appendChild(rv);
      if (p.related.length) {
        root.appendChild(
          h('div', { class: 'sec-h' }, h('h2', { class: 'h2' }, 'You may also like'))
        );
        var g = h('div', { class: 'pgrid' });
        p.related.forEach(function (x) {
          g.appendChild(OG.card(x));
        });
        root.appendChild(g);
      }
      root.appendChild(h('div', { class: 'sp' }));
      return root;
    });
  });
  function reviewForm(p) {
    var rating = 5,
      t = h('input', { class: 'inp', maxlength: 80, placeholder: 'Title' }),
      b = h('textarea', { class: 'inp', maxlength: 1000, placeholder: 'How was it?' }),
      err = h('div', { class: 'err' });
    var stars = h('div', { class: 'stars' });
    stars.style.cssText = 'font-size:26px;cursor:pointer';
    function draw() {
      OG.clear(stars);
      for (var i = 1; i <= 5; i++)
        (function (n) {
          stars.appendChild(
            h(
              'span',
              {
                role: 'button',
                'aria-label': n + ' stars',
                tabindex: 0,
                onclick: function () {
                  rating = n;
                  draw();
                },
                onkeydown: function (e) {
                  if (e.key === 'Enter') {
                    rating = n;
                    draw();
                  }
                },
              },
              n <= rating ? '★' : '☆'
            )
          );
        })(i);
    }
    draw();
    return h(
      'form',
      {
        class: 'card',
        onsubmit: function (e) {
          e.preventDefault();
          OG.api('/products/' + p.id + '/reviews', {
            method: 'POST',
            body: { rating: rating, title: t.value, body: b.value },
          })
            .then(function () {
              OG.toast('Thanks for your review');
              OG.render();
            })
            .catch(function (x) {
              err.textContent = x.message;
            });
        },
      },
      h('h3', { class: 'h3' }, 'Write a review'),
      h('br'),
      stars,
      h('br'),
      t,
      h('br'),
      h('br'),
      b,
      err,
      h('br'),
      h('button', { class: 'btn' }, 'Post review')
    );
  }
  function fitFinder(sizes, pick) {
    var ht = h('input', {
        class: 'inp',
        type: 'number',
        min: 120,
        max: 230,
        placeholder: '175',
        'aria-label': 'Height in cm',
      }),
      wt = h('input', {
        class: 'inp',
        type: 'number',
        min: 30,
        max: 250,
        placeholder: '70',
        'aria-label': 'Weight in kg',
      });
    var fit = h(
      'select',
      { class: 'inp' },
      h('option', { value: '0' }, 'True to size'),
      h('option', { value: '1' }, 'Relaxed / oversized'),
      h('option', { value: '-1' }, 'Slim')
    );
    var out = h('div', { class: 'card', hidden: true }),
      order = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
    var box = h(
      'div',
      { class: 'box' },
      h('h3', { class: 'h2' }, 'Fit finder'),
      h('p', { class: 'muted' }, 'Quick estimate. Our pieces run boxy.'),
      h('br'),
      h('div', { class: 'grid2' }, OG.field('Height (cm)', ht), OG.field('Weight (kg)', wt)),
      OG.field('Preferred fit', fit),
      out,
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn',
            onclick: function () {
              var H = +ht.value,
                W = +wt.value;
              if (!H || !W || H < 120 || H > 230 || W < 30 || W > 250) {
                out.hidden = false;
                OG.clear(out);
                out.appendChild(h('span', { class: 'err' }, 'Enter your height and weight.'));
                return;
              }
              var bmi = W / Math.pow(H / 100, 2),
                idx = bmi < 19 ? 0 : bmi < 22 ? 1 : bmi < 25 ? 2 : bmi < 28 ? 3 : bmi < 32 ? 4 : 5;
              if (H > 185) idx += 1;
              if (H < 165) idx -= 1;
              idx += parseInt(fit.value, 10) * -1;
              var avail = sizes
                  .filter(function (s) {
                    return s.stock > 0;
                  })
                  .map(function (s) {
                    return s.size;
                  }),
                best = null,
                bd = 99;
              avail.forEach(function (s) {
                var d = Math.abs(order.indexOf(s) - Math.max(0, Math.min(5, idx + 1)));
                if (d < bd) {
                  bd = d;
                  best = s;
                }
              });
              out.hidden = false;
              OG.clear(out);
              if (!best) {
                out.appendChild(h('span', null, 'Sorry, nothing is in stock.'));
                return;
              }
              out.appendChild(h('div', { class: 'eyebrow' }, 'We suggest'));
              out.appendChild(h('div', { class: 'pts' }, best));
              out.appendChild(
                h(
                  'button',
                  {
                    class: 'btn sm',
                    onclick: function () {
                      pick(best);
                      OG.closeAll();
                    },
                  },
                  'Select ' + best
                )
              );
            },
          },
          'Find my size'
        ),
        h('button', { class: 'btn ghost', onclick: OG.closeAll }, 'Close')
      )
    );
    OG.openOverlay('modal', box);
  }
})();
