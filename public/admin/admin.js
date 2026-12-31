/* OG Studio admin. Pure DOM construction (no innerHTML) so stored data can never execute as markup. */
(function () {
  'use strict';
  var A = { csrf: '', admin: null, route: null };
  var PROPS = { value: 1, checked: 1, disabled: 1, selected: 1, hidden: 1, readOnly: 1, open: 1 };
  function h(tag, props) {
    var el = document.createElement(tag);
    if (props)
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else if (PROPS[k]) el[k] = v;
        else el.setAttribute(k, v === true ? '' : String(v));
      });
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c))
      return c.forEach(function (x) {
        add(el, x);
      });
    el.appendChild(c && c.nodeType ? c : document.createTextNode(String(c)));
  }
  var $ = function (s) {
    return document.querySelector(s);
  };
  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }
  var money = function (k) {
    return '₦' + (k / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 });
  };
  var toKobo = function (v) {
    var n = Number(String(v).replace(/,/g, ''));
    return isFinite(n) ? Math.round(n * 100) : NaN;
  };
  var toNaira = function (k) {
    return k ? String(k / 100) : '';
  };
  var dt = function (t) {
    return t
      ? new Date(t).toLocaleString('en-NG', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '—';
  };
  var toLocalInput = function (t) {
    if (!t) return '';
    var d = new Date(t - new Date(t).getTimezoneOffset() * 60000);
    return d.toISOString().slice(0, 16);
  };
  var fromLocalInput = function (v) {
    return v ? new Date(v).getTime() : 0;
  };
  function toast(m, bad) {
    var t = h('div', { class: 'toast' + (bad ? ' bad' : '') }, m);
    $('#toasts').appendChild(t);
    setTimeout(function () {
      t.remove();
    }, 3500);
  }

  function api(path, o) {
    o = o || {};
    var m = o.method || 'GET',
      hd = { 'X-OG-Client': '1' };
    if (m !== 'GET') {
      hd['Content-Type'] = 'application/json';
      hd['X-CSRF-Token'] = A.csrf;
    }
    return fetch('/api/admin' + path, {
      method: m,
      headers: hd,
      credentials: 'same-origin',
      body: o.body ? JSON.stringify(o.body) : undefined,
    }).then(function (r) {
      return r
        .json()
        .catch(function () {
          return {};
        })
        .then(function (j) {
          if (!r.ok) {
            var e = new Error(j.message || 'Request failed');
            e.status = r.status;
            if (r.status === 401 && A.admin) {
              A.admin = null;
              showLogin('Session expired. Please sign in again.');
            }
            throw e;
          }
          return j;
        });
    });
  }
  function fld(label, input, note) {
    return h(
      'label',
      { class: 'fld' },
      h('span', null, label),
      input,
      note ? h('small', null, note) : null
    );
  }
  function inp(v, o) {
    return h('input', Object.assign({ class: 'inp', value: v == null ? '' : v }, o || {}));
  }
  function select(opts, val, onchange) {
    return h(
      'select',
      { class: 'inp', onchange: onchange },
      opts.map(function (o) {
        var a = Array.isArray(o) ? o : [o, o];
        return h('option', { value: a[0], selected: String(a[0]) === String(val) }, a[1]);
      })
    );
  }
  function pill(t, on, bad) {
    return h('span', { class: 'pill' + (on ? ' on' : '') + (bad ? ' bad' : '') }, t);
  }

  // Modal
  function modal(title, body, small) {
    var m = $('#modal');
    clear(m);
    m.hidden = false;
    document.body.style.overflow = 'hidden';
    m.appendChild(
      h(
        'div',
        { class: 'dlg' + (small ? ' sm' : ''), role: 'dialog', 'aria-modal': 'true' },
        h(
          'header',
          null,
          h('h2', null, title),
          h('button', { class: 'btn ghost sm', onclick: closeModal, 'aria-label': 'Close' }, '✕')
        ),
        body
      )
    );
    m.onclick = function (e) {
      if (e.target === m) closeModal();
    };
  }
  function closeModal() {
    var m = $('#modal');
    m.hidden = true;
    clear(m);
    document.body.style.overflow = '';
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeModal();
  });
  function confirmBox(msg, onYes, label) {
    modal(
      'Are you sure?',
      h(
        'div',
        null,
        h('p', null, msg),
        h('br'),
        h(
          'div',
          null,
          h(
            'button',
            {
              class: 'btn danger',
              onclick: function () {
                closeModal();
                onYes();
              },
            },
            label || 'Yes, continue'
          ),
          ' ',
          h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel')
        )
      ),
      true
    );
  }

  // Generic table
  function dataTable(cfg) {
    var st = { q: '', page: 1, sort: cfg.sort || '', dir: cfg.dir || 'desc', f: {} },
      wrap = h('div'),
      body = h('div'),
      bar = h('div', { class: 'bar' });
    var search =
      cfg.search === false
        ? null
        : inp('', {
            placeholder: cfg.placeholder || 'Search…',
            type: 'search',
            'aria-label': 'Search',
          });
    var tm;
    if (search)
      search.addEventListener('input', function () {
        clearTimeout(tm);
        tm = setTimeout(function () {
          st.q = search.value;
          st.page = 1;
          load();
        }, 250);
      });
    if (search) bar.appendChild(search);
    (cfg.filters || []).forEach(function (f) {
      bar.appendChild(
        select(f.opts, '', function (e) {
          st.f[f.key] = e.target.value;
          st.page = 1;
          load();
        })
      );
    });
    (cfg.actions || []).forEach(function (a) {
      bar.appendChild(a);
    });
    wrap.appendChild(bar);
    wrap.appendChild(body);
    function load() {
      var p = new URLSearchParams();
      p.set('page', st.page);
      p.set('limit', cfg.limit || 25);
      if (st.q) p.set('q', st.q);
      if (st.sort) {
        p.set('sort', st.sort);
        p.set('dir', st.dir);
      }
      Object.keys(st.f).forEach(function (k) {
        if (st.f[k]) p.set(k, st.f[k]);
      });
      api(cfg.endpoint + '?' + p)
        .then(function (r) {
          clear(body);
          cfg.last = r;
          var head = h(
            'tr',
            null,
            cfg.cols.map(function (c) {
              return h(
                'th',
                {
                  class: c.sort ? 's' : '',
                  onclick: c.sort
                    ? function () {
                        if (st.sort === c.sort) st.dir = st.dir === 'asc' ? 'desc' : 'asc';
                        else {
                          st.sort = c.sort;
                          st.dir = 'desc';
                        }
                        load();
                      }
                    : null,
                },
                c.label + (st.sort === c.sort && c.sort ? (st.dir === 'asc' ? ' ↑' : ' ↓') : '')
              );
            })
          );
          var rows = r.items.map(function (row) {
            return h(
              'tr',
              {
                class: cfg.onRow ? 'click' : '',
                onclick: cfg.onRow
                  ? function (e) {
                      if (e.target.closest('input,button,a,select')) return;
                      cfg.onRow(row, load);
                    }
                  : null,
              },
              cfg.cols.map(function (c) {
                return h(
                  'td',
                  { class: c.num ? 'num' : '' },
                  c.render ? c.render(row, load) : row[c.key]
                );
              })
            );
          });
          if (!rows.length)
            rows = [
              h('tr', null, h('td', { colspan: cfg.cols.length, class: 'mut' }, 'Nothing found.')),
            ];
          body.appendChild(
            h(
              'div',
              { class: 'tw' },
              h('table', null, h('thead', null, head), h('tbody', null, rows))
            )
          );
          body.appendChild(
            h(
              'div',
              { class: 'pager' },
              h('span', null, r.total + ' total · page ' + r.page + ' of ' + r.pages),
              h(
                'div',
                null,
                h(
                  'button',
                  {
                    class: 'btn ghost sm',
                    disabled: r.page <= 1,
                    onclick: function () {
                      st.page--;
                      load();
                    },
                  },
                  '← Prev'
                ),
                h(
                  'button',
                  {
                    class: 'btn ghost sm',
                    disabled: r.page >= r.pages,
                    onclick: function () {
                      st.page++;
                      load();
                    },
                  },
                  'Next →'
                )
              )
            )
          );
        })
        .catch(function (e) {
          clear(body);
          body.appendChild(h('p', { class: 'err' }, e.message));
        });
    }
    wrap.reload = load;
    load();
    return wrap;
  }

  // Login
  function showLogin(msg) {
    var root = clear($('#root')),
      u = inp('', { autocomplete: 'username', maxlength: 40 }),
      p = inp('', { type: 'password', autocomplete: 'current-password', maxlength: 128 }),
      code = inp('', { autocomplete: 'one-time-code', maxlength: 12, placeholder: '123456' }),
      codeF = fld('Authenticator code (or a recovery code)', code);
    codeF.hidden = true;
    var err = h('div', { class: 'err', role: 'alert' }, msg || ''),
      btn = h('button', { class: 'btn', type: 'submit' }, 'Sign in');
    btn.style.width = '100%';
    root.appendChild(
      h(
        'div',
        { class: 'login' },
        h(
          'form',
          {
            onsubmit: function (e) {
              e.preventDefault();
              err.textContent = '';
              btn.disabled = true;
              api('/login', {
                method: 'POST',
                body: { username: u.value, password: p.value, code: code.value },
              })
                .then(function (r) {
                  if (r.needs2fa) {
                    codeF.hidden = false;
                    code.focus();
                    err.textContent = 'Enter the 6-digit code from your authenticator app.';
                    return;
                  }
                  A.admin = r.admin;
                  A.csrf = r.csrf;
                  p.value = '';
                  boot();
                })
                .catch(function (x) {
                  err.textContent = x.message;
                })
                .then(function () {
                  btn.disabled = false;
                });
            },
          },
          h('img', { src: '/assets/logo.svg', alt: 'OG Studio' }),
          h('h1', null, 'Control room'),
          h('p', { class: 'sub' }, 'Authorised staff only. Activity is logged.'),
          fld('Username', u),
          fld('Password', p),
          codeF,
          err,
          btn
        )
      )
    );
    u.focus();
  }

  // Shell
  var NAV = [
    ['Overview', null],
    ['Dashboard', 'dashboard'],
    ['Store table', 'store'],
    ['Catalogue', null],
    ['Products', 'products'],
    ['Inventory', 'inventory'],
    ['Categories', 'categories'],
    ['Discounts & coupons', 'discounts'],
    ['Sales', null],
    ['Orders', 'orders'],
    ['Customers', 'customers'],
    ['Reviews', 'reviews'],
    ['Inbox', null],
    ['Messages', 'messages'],
    ['Subscribers', 'subscribers'],
    ['Emails sent', 'emails'],
    ['System', null],
    ['Settings', 'settings'],
    ['Security', 'security'],
    ['Audit log', 'audit'],
  ];
  function shell() {
    var root = clear($('#root')),
      side = h('aside', { class: 'side' }),
      main = h('main', { class: 'main', id: 'main' });
    side.appendChild(
      h('div', { class: 'brand' }, h('img', { src: '/assets/logo.svg', alt: '' }), 'OG CONTROL')
    );
    var nav = h('nav');
    NAV.forEach(function (n) {
      if (n[1] && window.OGA && OGA.hide && OGA.hide(n[1])) return;
      nav.appendChild(
        n[1]
          ? h(
              'a',
              {
                href: '#/' + n[1],
                'data-r': n[1],
                onclick: function () {
                  side.classList.remove('open');
                },
              },
              n[0]
            )
          : h('div', { class: 'grp' }, n[0])
      );
    });
    side.appendChild(nav);
    side.appendChild(h('div', { class: 'grp' }, A.admin.username));
    side.appendChild(
      h(
        'a',
        {
          href: '/shop/',
          target: '_blank',
          rel: 'noopener noreferrer',
          class: 'btn ghost sm',
        },
        'View store ↗'
      )
    );
    side.lastChild.style.cssText = 'margin:0 12px 8px;display:flex';
    side.appendChild(
      h(
        'button',
        {
          class: 'btn ghost sm',
          onclick: function () {
            api('/logout', { method: 'POST' })
              .catch(function () {})
              .then(function () {
                A.admin = null;
                A.csrf = '';
                showLogin('Signed out.');
              });
          },
        },
        'Sign out'
      )
    );
    side.lastChild.style.cssText = 'margin:0 12px;display:flex;width:calc(100% - 24px)';
    root.appendChild(h('div', { class: 'shell' }, side, main));
    A.side = side;
  }
  function page(title, actions) {
    var m = clear($('#main'));
    m.appendChild(
      h(
        'div',
        { class: 'top' },
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              class: 'btn ghost menu',
              'aria-label': 'Menu',
              onclick: function () {
                A.side.classList.toggle('open');
              },
            },
            '☰'
          ),
          ' ',
          h('h1', null, title)
        ),
        h('div', null, actions)
      )
    );
    return m;
  }
  var ROUTES = {};
  function router() {
    if (!A.admin) return;
    var r = (location.hash.replace(/^#\//, '') || 'dashboard').split('?')[0];
    if (!ROUTES[r]) r = 'dashboard';
    Array.prototype.forEach.call(document.querySelectorAll('.side nav a'), function (a) {
      a.classList.toggle('on', a.dataset.r === r);
    });
    try {
      ROUTES[r]();
    } catch (e) {
      console.error(e);
    }
  }
  window.addEventListener('hashchange', router);

  // Dashboard
  ROUTES.dashboard = function () {
    var m = page('Dashboard');
    api('/stats')
      .then(function (s) {
        m.appendChild(
          h(
            'div',
            { class: 'kpis' },
            [
              ['Today', s.today],
              ['Last 7 days', s.week],
              ['Last 30 days', s.month],
              ['All time', s.all],
            ].map(function (k) {
              return h(
                'div',
                { class: 'kpi' },
                h('span', null, k[0]),
                h('b', null, money(k[1].revenue)),
                h('small', null, k[1].orders + ' orders')
              );
            })
          )
        );
        m.appendChild(
          h(
            'div',
            { class: 'kpis' },
            [
              ['Pending orders', s.counts.pending, '#/orders'],
              ['Customers', s.counts.customers, '#/customers'],
              ['Live products', s.counts.products, '#/products'],
              ['Low stock', s.counts.lowStock, '#/inventory'],
              ['Unread messages', s.counts.messages, '#/messages'],
              ['Subscribers', s.counts.subscribers, '#/subscribers'],
            ].map(function (k) {
              return h(
                'a',
                { class: 'kpi', href: k[2] },
                h('span', null, k[0]),
                h('b', null, k[1])
              );
            })
          )
        );
        Array.prototype.forEach.call(m.querySelectorAll('a.kpi'), function (a) {
          a.style.textDecoration = 'none';
        });
        var max = Math.max.apply(
          null,
          s.series
            .map(function (d) {
              return d.revenue;
            })
            .concat([1])
        );
        var chart = h(
          'div',
          { class: 'chart' },
          s.series.map(function (d) {
            var b = h('div', {
              class: d.revenue ? '' : 'z',
              'data-tip':
                new Date(d.day).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }) +
                ' · ' +
                money(d.revenue) +
                ' · ' +
                d.orders +
                ' orders',
            });
            b.style.height = Math.max(2, (d.revenue / max) * 100) + '%';
            return b;
          })
        );
        var axis = h(
          'div',
          { class: 'axis' },
          s.series.map(function (d, i) {
            return h('span', null, i % 2 === 0 ? new Date(d.day).getDate() : '');
          })
        );
        m.appendChild(
          h(
            'div',
            { class: 'cols' },
            h(
              'div',
              null,
              h('div', { class: 'card' }, h('h3', null, 'Revenue · last 14 days'), chart, axis),
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Recent orders'),
                h(
                  'div',
                  { class: 'tw' },
                  h(
                    'table',
                    null,
                    h(
                      'tbody',
                      null,
                      s.recent.map(function (o) {
                        return h(
                          'tr',
                          {
                            class: 'click',
                            onclick: function () {
                              orderDialog(o.id);
                            },
                          },
                          h('td', null, o.code),
                          h('td', null, o.name),
                          h('td', { class: 'num' }, money(o.total)),
                          h('td', null, pill(o.status, o.status === 'pending')),
                          h('td', null, dt(o.created_at))
                        );
                      })
                    )
                  )
                )
              )
            ),
            h(
              'div',
              null,
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Low stock'),
                s.lowStock.length
                  ? s.lowStock.map(function (l) {
                      return h(
                        'div',
                        null,
                        h('b', null, l.name),
                        ' ',
                        h('span', { class: 'mut' }, [l.size, l.color].filter(Boolean).join(' · ')),
                        ' — ',
                        pill(String(l.stock) + ' left', false, l.stock === 0)
                      );
                    })
                  : h('p', { class: 'mut' }, 'All healthy.')
              ),
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Best sellers'),
                s.top.length
                  ? s.top.map(function (t) {
                      return h(
                        'div',
                        null,
                        h('b', null, t.name),
                        ' ',
                        h('span', { class: 'mut' }, t.qty + ' sold · ' + money(t.revenue))
                      );
                    })
                  : h('p', { class: 'mut' }, 'No sales yet.')
              )
            )
          )
        );
      })
      .catch(function (e) {
        m.appendChild(h('p', { class: 'err' }, e.message));
      });
  };

  // Store table: everything at a glance
  ROUTES.store = function () {
    var m = page(
      'Store table',
      ['users', 'orders', 'products', 'subscribers'].map(function (k) {
        return h(
          'a',
          { class: 'btn ghost sm', href: '/api/admin/export/' + k },
          'Export ' + k + ' CSV'
        );
      })
    );
    Array.prototype.forEach.call(m.querySelectorAll('.top a'), function (a) {
      a.style.marginLeft = '6px';
    });
    api('/overview').then(function (o) {
      var rows = [
        [
          'Products',
          o.products,
          o.activeProducts + ' live · ' + o.draftProducts + ' draft · ' + o.archived + ' archived',
          '#/products',
        ],
        ['Variants (sizes/colours)', o.variants, '', '#/inventory'],
        ['Units in stock', o.units, 'Stock value ' + money(o.stockValue), '#/inventory'],
        ['Categories', o.categories, '', '#/categories'],
        ['Coupons', o.coupons, '', '#/discounts'],
        ['Orders', o.orders, '', '#/orders'],
        ['Customers', o.customers, o.banned + ' banned', '#/customers'],
        ['Reviews', o.reviews, '', '#/reviews'],
        ['Subscribers', o.subscribers, '', '#/subscribers'],
        ['Messages', o.messages, '', '#/messages'],
        ['Emails sent', o.emails, '', '#/emails'],
      ];
      m.appendChild(
        h(
          'div',
          { class: 'tw' },
          h(
            'table',
            null,
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', null, 'Table'),
                h('th', { class: 'num' }, 'Records'),
                h('th', null, 'Detail'),
                h('th')
              )
            ),
            h(
              'tbody',
              null,
              rows.map(function (r) {
                return h(
                  'tr',
                  null,
                  h('td', null, h('b', null, r[0])),
                  h('td', { class: 'num' }, r[1]),
                  h('td', { class: 'mut' }, r[2]),
                  h('td', null, h('a', { href: r[3], class: 'btn ghost sm' }, 'Open →'))
                );
              })
            )
          )
        )
      );
      m.appendChild(h('br'));
      m.appendChild(
        h(
          'div',
          { class: 'card' },
          h('h3', null, 'Every product, variant and stock level'),
          h(
            'p',
            { class: 'mut' },
            'Edit stock directly below. Changes are saved instantly and logged.'
          ),
          h('br'),
          inventoryTable()
        )
      );
    });
  };

  // Products
  function stockInput(row) {
    var i = inp(row.stock, {
        type: 'number',
        min: 0,
        max: 100000,
        class: 'inp stk',
        'aria-label': 'Stock for ' + row.name,
      }),
      last = row.stock;
    i.addEventListener('change', function () {
      var v = parseInt(i.value, 10);
      if (!(v >= 0)) {
        i.value = last;
        return toast('Enter a valid number', true);
      }
      api('/variants/' + row.id, { method: 'PATCH', body: { stock: v } })
        .then(function () {
          last = v;
          toast('Stock updated');
        })
        .catch(function (e) {
          i.value = last;
          toast(e.message, true);
        });
    });
    return i;
  }
  function inventoryTable() {
    return dataTable({
      endpoint: '/inventory',
      limit: 15,
      placeholder: 'Search product, SKU, size…',
      sort: 'product',
      dir: 'asc',
      filters: [
        {
          key: 'low',
          opts: [
            ['', 'All stock'],
            ['1', 'Low stock (≤5)'],
          ],
        },
        {
          key: 'out',
          opts: [
            ['', 'Any'],
            ['1', 'Sold out'],
          ],
        },
      ],
      cols: [
        {
          label: '',
          render: function (r) {
            return r.image ? h('img', { src: r.image, alt: '' }) : '';
          },
        },
        {
          label: 'Product',
          sort: 'product',
          render: function (r) {
            return h('div', null, h('b', null, r.name), h('div', { class: 'mut' }, r.slug));
          },
        },
        {
          label: 'Option',
          render: function (r) {
            return [r.size, r.color].filter(Boolean).join(' · ') || '—';
          },
        },
        { label: 'SKU', sort: 'sku', key: 'sku' },
        {
          label: 'Price',
          sort: 'price',
          num: true,
          render: function (r) {
            return money(r.price);
          },
        },
        {
          label: 'Status',
          sort: 'status',
          render: function (r) {
            return pill(r.status, r.status === 'active');
          },
        },
        { label: 'Stock', sort: 'stock', num: true, render: stockInput },
      ],
    });
  }
  ROUTES.inventory = function () {
    var m = page('Inventory');
    m.appendChild(inventoryTable());
  };
  ROUTES.products = function () {
    var m = page(
      'Products',
      h(
        'button',
        {
          class: 'btn',
          onclick: function () {
            productDialog(null, function () {
              t.reload();
            });
          },
        },
        '+ New product'
      )
    );
    var t = dataTable({
      endpoint: '/products',
      sort: 'updated',
      placeholder: 'Search name or SKU…',
      filters: [
        {
          key: 'status',
          opts: [
            ['', 'All statuses'],
            ['active', 'Active'],
            ['draft', 'Draft'],
            ['archived', 'Archived'],
          ],
        },
      ],
      onRow: function (r, reload) {
        productDialog(r.id, reload);
      },
      cols: [
        {
          label: '',
          render: function (r) {
            return r.image ? h('img', { src: r.image, alt: '' }) : '';
          },
        },
        {
          label: 'Name',
          sort: 'name',
          render: function (r) {
            return h(
              'div',
              null,
              h('b', null, r.name),
              h('div', { class: 'mut' }, r.category || 'Uncategorised')
            );
          },
        },
        {
          label: 'Price',
          sort: 'price',
          num: true,
          render: function (r) {
            return r.effective < r.price
              ? h('span', null, h('s', { class: 'mut' }, money(r.price)), ' ', money(r.effective))
              : money(r.price);
          },
        },
        {
          label: 'Discount',
          render: function (r) {
            return r.discount_pct ? pill('-' + r.discount_pct + '%', true) : '—';
          },
        },
        {
          label: 'Stock',
          sort: 'stock',
          num: true,
          render: function (r) {
            return r.stock <= 0 ? pill('0', false, true) : r.stock;
          },
        },
        { label: 'Sold', sort: 'sold', num: true, key: 'sold' },
        { label: 'Views', sort: 'views', num: true, key: 'views' },
        {
          label: 'Status',
          sort: 'status',
          render: function (r) {
            return h(
              'span',
              null,
              pill(r.status, r.status === 'active'),
              r.featured ? ' ★' : '',
              r.drop_at > Date.now() ? ' ⏱' : ''
            );
          },
        },
        {
          label: 'Updated',
          sort: 'updated',
          render: function (r) {
            return dt(r.updated_at);
          },
        },
      ],
    });
    m.appendChild(t);
  };
  function productDialog(id, done) {
    (id
      ? api('/products/' + id)
      : Promise.resolve({
          name: '',
          description: '',
          category_id: null,
          price: 0,
          compare_at: 0,
          discount_pct: 0,
          sale_starts: 0,
          sale_ends: 0,
          exclude_global: 0,
          status: 'draft',
          featured: 0,
          drop_at: 0,
          images: [],
          tags: [],
          variants: [{ size: 'One size', color: '', sku: '', stock: 0 }],
        })
    )
      .then(function (p) {
        return api('/categories').then(function (c) {
          return [p, c.items];
        });
      })
      .then(function (r) {
        var p = r[0],
          cats = r[1],
          images = p.images.slice(),
          variants = p.variants.map(function (v) {
            return Object.assign({}, v);
          });
        var f = {
          name: inp(p.name, { maxlength: 120 }),
          desc: h('textarea', { class: 'inp', maxlength: 4000, rows: 5 }, p.description),
          cat: select(
            [['', 'Uncategorised']].concat(
              cats.map(function (c) {
                return [c.id, c.name];
              })
            ),
            p.category_id || '',
            null
          ),
          price: inp(toNaira(p.price), { inputmode: 'decimal', placeholder: '45000' }),
          compare: inp(toNaira(p.compare_at), { inputmode: 'decimal' }),
          pct: inp(p.discount_pct || '', { type: 'number', min: 0, max: 90, placeholder: '0' }),
          ss: inp(toLocalInput(p.sale_starts), { type: 'datetime-local' }),
          se: inp(toLocalInput(p.sale_ends), { type: 'datetime-local' }),
          ex: h('input', { type: 'checkbox', checked: !!p.exclude_global }),
          status: select(
            [
              ['draft', 'Draft (hidden)'],
              ['active', 'Active (live)'],
              ['archived', 'Archived'],
            ],
            p.status,
            null
          ),
          feat: h('input', { type: 'checkbox', checked: !!p.featured }),
          drop: inp(toLocalInput(p.drop_at), { type: 'datetime-local' }),
          tags: inp(p.tags.join(', '), { placeholder: 'hoodie, heavyweight' }),
        };
        var imgBox = h('div', { class: 'imgs' }),
          vBox = h('div'),
          err = h('div', { class: 'err', role: 'alert' });
        function drawImgs() {
          clear(imgBox);
          images.forEach(function (src, i) {
            imgBox.appendChild(
              h(
                'div',
                { class: 'im' },
                h('img', { src: src, alt: '' }),
                i === 0 ? h('i', null, 'Main') : null,
                h(
                  'button',
                  {
                    type: 'button',
                    'aria-label': 'Remove image',
                    onclick: function () {
                      images.splice(i, 1);
                      drawImgs();
                    },
                  },
                  '✕'
                ),
                i > 0
                  ? h(
                      'button',
                      {
                        type: 'button',
                        'aria-label': 'Make main',
                        onclick: function () {
                          images.unshift(images.splice(i, 1)[0]);
                          drawImgs();
                        },
                      },
                      '★'
                    )
                  : null
              )
            );
          });
          Array.prototype.forEach.call(imgBox.querySelectorAll('button+button'), function (b) {
            b.style.top = '30px';
          });
        }
        function upload(files) {
          Array.prototype.slice
            .call(files)
            .slice(0, 8)
            .forEach(function (file) {
              fetch('/api/admin/upload', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'X-OG-Client': '1', 'X-CSRF-Token': A.csrf, 'Content-Type': file.type },
                body: file,
              })
                .then(function (r) {
                  return r.json().then(function (j) {
                    if (!r.ok) throw new Error(j.message);
                    return j;
                  });
                })
                .then(function (j) {
                  if (images.length < 8) images.push(j.path);
                  drawImgs();
                })
                .catch(function (e) {
                  toast(file.name + ': ' + e.message, true);
                });
            });
        }
        var fileIn = h('input', {
          type: 'file',
          accept: 'image/png,image/jpeg,image/webp,image/gif',
          multiple: true,
          hidden: true,
          onchange: function () {
            upload(fileIn.files);
            fileIn.value = '';
          },
        });
        var drop = h(
          'div',
          {
            class: 'drop',
            tabindex: 0,
            role: 'button',
            onclick: function () {
              fileIn.click();
            },
            onkeydown: function (e) {
              if (e.key === 'Enter') fileIn.click();
            },
            ondragover: function (e) {
              e.preventDefault();
              drop.classList.add('over');
            },
            ondragleave: function () {
              drop.classList.remove('over');
            },
            ondrop: function (e) {
              e.preventDefault();
              drop.classList.remove('over');
              upload(e.dataTransfer.files);
            },
          },
          'Drop images here or click to upload (PNG, JPG, WebP, GIF · max 6 MB each)'
        );
        function drawVars() {
          clear(vBox);
          vBox.appendChild(h('div', { class: 'vrow mut' }, 'Size', 'Colour', 'SKU', 'Stock', ''));
          variants.forEach(function (v, i) {
            vBox.appendChild(
              h(
                'div',
                { class: 'vrow' },
                inp(v.size, {
                  maxlength: 20,
                  oninput: function (e) {
                    v.size = e.target.value;
                  },
                  'aria-label': 'Size',
                }),
                inp(v.color, {
                  maxlength: 24,
                  oninput: function (e) {
                    v.color = e.target.value;
                  },
                  'aria-label': 'Colour',
                }),
                inp(v.sku, {
                  maxlength: 40,
                  oninput: function (e) {
                    v.sku = e.target.value;
                  },
                  'aria-label': 'SKU',
                }),
                inp(v.stock, {
                  type: 'number',
                  min: 0,
                  oninput: function (e) {
                    v.stock = e.target.value;
                  },
                  'aria-label': 'Stock',
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn ghost sm',
                    'aria-label': 'Remove variant',
                    onclick: function () {
                      variants.splice(i, 1);
                      drawVars();
                    },
                  },
                  '✕'
                )
              )
            );
          });
          vBox.appendChild(
            h(
              'button',
              {
                type: 'button',
                class: 'btn ghost sm',
                onclick: function () {
                  variants.push({ size: '', color: '', sku: '', stock: 0 });
                  drawVars();
                },
              },
              '+ Add size / colour'
            )
          );
        }
        drawImgs();
        drawVars();
        var save = h(
          'button',
          { class: 'btn', type: 'submit' },
          id ? 'Save changes' : 'Create product'
        );
        var form = h(
          'form',
          {
            onsubmit: function (e) {
              e.preventDefault();
              err.textContent = '';
              var price = toKobo(f.price.value),
                cmp = f.compare.value ? toKobo(f.compare.value) : 0;
              if (!(price >= 100)) return (err.textContent = 'Enter a valid price in naira.');
              if (isNaN(cmp)) return (err.textContent = 'Compare-at price is not valid.');
              var body = {
                name: f.name.value,
                description: f.desc.value,
                category_id: f.cat.value ? parseInt(f.cat.value, 10) : null,
                price: price,
                compare_at: cmp,
                discount_pct: parseInt(f.pct.value, 10) || 0,
                sale_starts: fromLocalInput(f.ss.value),
                sale_ends: fromLocalInput(f.se.value),
                exclude_global: f.ex.checked,
                status: f.status.value,
                featured: f.feat.checked,
                drop_at: fromLocalInput(f.drop.value),
                images: images,
                tags: f.tags.value
                  .split(',')
                  .map(function (t) {
                    return t.trim();
                  })
                  .filter(Boolean),
                variants: variants.map(function (v) {
                  return {
                    id: v.id || 0,
                    size: v.size,
                    color: v.color,
                    sku: v.sku,
                    stock: parseInt(v.stock, 10) || 0,
                  };
                }),
              };
              save.disabled = true;
              api(id ? '/products/' + id : '/products', { method: id ? 'PUT' : 'POST', body: body })
                .then(function () {
                  toast(id ? 'Product saved' : 'Product created');
                  closeModal();
                  done && done();
                })
                .catch(function (x) {
                  err.textContent = x.message;
                })
                .then(function () {
                  save.disabled = false;
                });
            },
          },
          h('div', { class: 'g2' }, fld('Name', f.name), fld('Category', f.cat)),
          fld('Description', f.desc),
          h(
            'div',
            { class: 'g3' },
            fld('Price (₦)', f.price),
            fld('Compare-at price (₦)', f.compare, 'Shows a strikethrough "was" price'),
            fld('Discount %', f.pct, '0 – 90')
          ),
          h(
            'div',
            { class: 'g2' },
            fld('Discount starts', f.ss, 'Blank = immediately'),
            fld('Discount ends', f.se, 'Blank = no end')
          ),
          h('label', { class: 'fld' }, f.ex, ' Exclude from the storewide sale'),
          h(
            'div',
            { class: 'g3' },
            fld('Status', f.status),
            fld('Drop date', f.drop, 'Future date = countdown + notify-me'),
            fld('Tags', f.tags)
          ),
          h('label', { class: 'fld' }, f.feat, ' Featured on the homepage'),
          h('div', { class: 'fld' }, h('span', null, 'Images'), imgBox, drop, fileIn),
          h('div', { class: 'fld' }, h('span', null, 'Sizes, colours & stock'), vBox),
          err,
          h(
            'div',
            null,
            save,
            ' ',
            h('button', { type: 'button', class: 'btn ghost', onclick: closeModal }, 'Cancel'),
            ' ',
            id
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn danger',
                    onclick: function () {
                      confirmBox(
                        'Permanently delete "' + p.name + '"? Past orders keep their records.',
                        function () {
                          api('/products/' + id, { method: 'DELETE' })
                            .then(function () {
                              toast('Deleted');
                              done && done();
                            })
                            .catch(function (e) {
                              toast(e.message, true);
                            });
                        },
                        'Delete product'
                      );
                    },
                  },
                  'Delete'
                )
              : null
          )
        );
        modal(id ? 'Edit product' : 'New product', form);
      })
      .catch(function (e) {
        toast(e.message, true);
      });
  }

  // Categories
  ROUTES.categories = function () {
    var m = page('Categories'),
      box = h('div'),
      name = inp('', { placeholder: 'New category name', maxlength: 40 });
    function load() {
      api('/categories').then(function (r) {
        clear(box);
        box.appendChild(
          h(
            'div',
            { class: 'tw' },
            h(
              'table',
              null,
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, 'Name'),
                  h('th', { class: 'num' }, 'Products'),
                  h('th', { class: 'num' }, 'Order'),
                  h('th')
                )
              ),
              h(
                'tbody',
                null,
                r.items.map(function (c) {
                  var n = inp(c.name, { maxlength: 40 }),
                    s = inp(c.sort, { type: 'number', min: 0, max: 999, class: 'inp stk' });
                  return h(
                    'tr',
                    null,
                    h('td', null, n),
                    h('td', { class: 'num' }, c.products),
                    h('td', { class: 'num' }, s),
                    h(
                      'td',
                      { class: 'num' },
                      h(
                        'button',
                        {
                          class: 'btn sm',
                          onclick: function () {
                            api('/categories/' + c.id, {
                              method: 'PUT',
                              body: { name: n.value, sort: parseInt(s.value, 10) || 0 },
                            })
                              .then(function () {
                                toast('Saved');
                              })
                              .catch(function (e) {
                                toast(e.message, true);
                              });
                          },
                        },
                        'Save'
                      ),
                      ' ',
                      h(
                        'button',
                        {
                          class: 'btn danger sm',
                          onclick: function () {
                            confirmBox(
                              'Delete "' + c.name + '"? Its products become uncategorised.',
                              function () {
                                api('/categories/' + c.id, { method: 'DELETE' }).then(load);
                              }
                            );
                          },
                        },
                        'Delete'
                      )
                    )
                  );
                })
              )
            )
          )
        );
      });
    }
    m.appendChild(
      h(
        'form',
        {
          class: 'bar',
          onsubmit: function (e) {
            e.preventDefault();
            api('/categories', { method: 'POST', body: { name: name.value } })
              .then(function () {
                name.value = '';
                toast('Category added');
                load();
              })
              .catch(function (x) {
                toast(x.message, true);
              });
          },
        },
        name,
        h('button', { class: 'btn' }, 'Add')
      )
    );
    m.appendChild(box);
    load();
  };

  // Discounts & coupons
  ROUTES.discounts = function () {
    var m = page('Discounts & coupons');
    api('/settings').then(function (r) {
      var s = r.settings,
        pct = inp(s.global_discount_pct, { type: 'number', min: 0, max: 90 }),
        label = inp(s.global_discount_label, { maxlength: 40 }),
        until = inp(toLocalInput(s.global_discount_until), { type: 'datetime-local' });
      m.appendChild(
        h(
          'div',
          { class: 'card' },
          h('h3', null, 'Storewide sale'),
          h(
            'p',
            { class: 'mut' },
            'Applies to every product that is not excluded. A product’s own discount wins if it is bigger. Set 0 to switch off.'
          ),
          h('br'),
          h(
            'div',
            { class: 'g3' },
            fld('Discount %', pct),
            fld('Label', label),
            fld('Ends (optional)', until)
          ),
          h(
            'button',
            {
              class: 'btn',
              onclick: function () {
                api('/settings', {
                  method: 'PUT',
                  body: {
                    global_discount_pct: parseInt(pct.value, 10) || 0,
                    global_discount_label: label.value,
                    global_discount_until: fromLocalInput(until.value),
                  },
                })
                  .then(function () {
                    toast('Storewide sale updated');
                  })
                  .catch(function (e) {
                    toast(e.message, true);
                  });
              },
            },
            'Save sale'
          )
        )
      );
      m.appendChild(
        h(
          'div',
          { class: 'card' },
          h('h3', null, 'Per-product discounts'),
          h(
            'p',
            { class: 'mut' },
            'Set or clear a discount (and schedule) on any product. Click Save on the row.'
          ),
          h('br'),
          discountTable()
        )
      );
      m.appendChild(h('div', { class: 'card' }, h('h3', null, 'Coupon codes'), couponTable()));
    });
  };
  function discountTable() {
    return dataTable({
      endpoint: '/products',
      limit: 10,
      placeholder: 'Search products…',
      sort: 'name',
      dir: 'asc',
      cols: [
        {
          label: 'Product',
          render: function (r) {
            return h('b', null, r.name);
          },
        },
        {
          label: 'Price',
          num: true,
          render: function (r) {
            return money(r.price);
          },
        },
        {
          label: 'Discount %',
          render: function (r) {
            r._pct = inp(r.discount_pct || '', {
              type: 'number',
              min: 0,
              max: 90,
              class: 'inp stk',
              placeholder: '0',
              'aria-label': 'Discount percent',
            });
            return r._pct;
          },
        },
        {
          label: 'From',
          render: function (r) {
            r._ss = inp(toLocalInput(r.sale_starts), { type: 'datetime-local' });
            return r._ss;
          },
        },
        {
          label: 'Until',
          render: function (r) {
            r._se = inp(toLocalInput(r.sale_ends), { type: 'datetime-local' });
            return r._se;
          },
        },
        {
          label: '',
          render: function (r) {
            return h(
              'button',
              {
                class: 'btn sm',
                onclick: function () {
                  api('/products/' + r.id + '/discount', {
                    method: 'PATCH',
                    body: {
                      discount_pct: parseInt(r._pct.value, 10) || 0,
                      sale_starts: fromLocalInput(r._ss.value),
                      sale_ends: fromLocalInput(r._se.value),
                      compare_at: 0,
                      exclude_global: false,
                    },
                  })
                    .then(function () {
                      toast('Discount saved for ' + r.name);
                    })
                    .catch(function (e) {
                      toast(e.message, true);
                    });
                },
              },
              'Save'
            );
          },
        },
      ],
    });
  }
  function couponTable() {
    var t = dataTable({
      endpoint: '/coupons',
      search: false,
      cols: [
        {
          label: 'Code',
          render: function (r) {
            return h('b', null, r.code);
          },
        },
        {
          label: 'Value',
          render: function (r) {
            return r.type === 'percent' ? r.value + '%' : money(r.value);
          },
        },
        {
          label: 'Min spend',
          num: true,
          render: function (r) {
            return r.min_spend ? money(r.min_spend) : '—';
          },
        },
        {
          label: 'Used',
          num: true,
          render: function (r) {
            return r.uses + (r.max_uses ? ' / ' + r.max_uses : '');
          },
        },
        {
          label: 'Expires',
          render: function (r) {
            return r.expires_at ? dt(r.expires_at) : 'Never';
          },
        },
        {
          label: 'Status',
          render: function (r) {
            return pill(r.active ? 'Active' : 'Off', r.active);
          },
        },
      ],
      onRow: function (r, reload) {
        couponDialog(r, reload);
      },
      actions: [
        h(
          'button',
          {
            class: 'btn',
            onclick: function () {
              couponDialog(null, t.reload);
            },
          },
          '+ New coupon'
        ),
      ],
    });
    return t;
  }
  function couponDialog(c, done) {
    c = c || {
      code: '',
      type: 'percent',
      value: 10,
      min_spend: 0,
      max_uses: 0,
      expires_at: 0,
      one_per_customer: 1,
      active: 1,
    };
    var f = {
        code: inp(c.code, { maxlength: 24 }),
        type: select(
          [
            ['percent', 'Percent off'],
            ['fixed', 'Fixed amount (₦)'],
          ],
          c.type,
          null
        ),
        value: inp(c.type === 'fixed' ? c.value / 100 : c.value),
        min: inp(toNaira(c.min_spend)),
        max: inp(c.max_uses || '', { type: 'number', min: 0 }),
        exp: inp(toLocalInput(c.expires_at), { type: 'datetime-local' }),
        one: h('input', { type: 'checkbox', checked: !!c.one_per_customer }),
        act: h('input', { type: 'checkbox', checked: !!c.active }),
      },
      err = h('div', { class: 'err' });
    modal(
      c.id ? 'Edit coupon' : 'New coupon',
      h(
        'form',
        {
          onsubmit: function (e) {
            e.preventDefault();
            var fixed = f.type.value === 'fixed',
              val = fixed ? toKobo(f.value.value) : parseInt(f.value.value, 10),
              body = {
                code: f.code.value,
                type: f.type.value,
                value: val,
                min_spend: f.min.value ? toKobo(f.min.value) : 0,
                max_uses: parseInt(f.max.value, 10) || 0,
                expires_at: fromLocalInput(f.exp.value),
                one_per_customer: f.one.checked,
                active: f.act.checked,
              };
            api(c.id ? '/coupons/' + c.id : '/coupons', {
              method: c.id ? 'PUT' : 'POST',
              body: body,
            })
              .then(function () {
                toast('Coupon saved');
                closeModal();
                done && done();
              })
              .catch(function (x) {
                err.textContent = x.message;
              });
          },
        },
        h('div', { class: 'g2' }, fld('Code', f.code), fld('Type', f.type)),
        h('div', { class: 'g2' }, fld('Value (% or ₦)', f.value), fld('Minimum spend (₦)', f.min)),
        h(
          'div',
          { class: 'g2' },
          fld('Max total uses', f.max, '0 = unlimited'),
          fld('Expires', f.exp)
        ),
        h('label', { class: 'fld' }, f.one, ' One use per customer email'),
        h('label', { class: 'fld' }, f.act, ' Active'),
        err,
        h('button', { class: 'btn' }, 'Save'),
        ' ',
        c.id
          ? h(
              'button',
              {
                type: 'button',
                class: 'btn danger',
                onclick: function () {
                  api('/coupons/' + c.id, { method: 'DELETE' }).then(function () {
                    closeModal();
                    done && done();
                  });
                },
              },
              'Delete'
            )
          : null
      ),
      true
    );
  }

  // Orders
  var ST = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned'];
  ROUTES.orders = function () {
    var m = page(
      'Orders',
      h('a', { class: 'btn ghost sm', href: '/api/admin/export/orders' }, 'Export CSV')
    );
    m.appendChild(
      dataTable({
        endpoint: '/orders',
        sort: 'created',
        placeholder: 'Search code, name, email, phone…',
        filters: [
          { key: 'status', opts: [['', 'All statuses']].concat(ST) },
          { key: 'payment', opts: [['', 'Any payment'], 'unpaid', 'paid', 'refunded'] },
        ],
        onRow: function (r, reload) {
          orderDialog(r.id, reload);
        },
        cols: [
          {
            label: 'Order',
            key: 'code',
            render: function (r) {
              return h('b', null, r.code);
            },
          },
          {
            label: 'Customer',
            sort: 'name',
            render: function (r) {
              return h('div', null, r.name, h('div', { class: 'mut' }, r.email));
            },
          },
          { label: 'Items', num: true, key: 'items' },
          {
            label: 'Total',
            sort: 'total',
            num: true,
            render: function (r) {
              return money(r.total);
            },
          },
          {
            label: 'Payment',
            render: function (r) {
              return h(
                'span',
                null,
                r.payment_method === 'cod' ? 'COD' : 'Transfer',
                ' ',
                pill(r.payment_status, r.payment_status === 'paid')
              );
            },
          },
          {
            label: 'Status',
            sort: 'status',
            render: function (r) {
              return pill(r.status, r.status === 'pending', r.status === 'cancelled');
            },
          },
          {
            label: 'Placed',
            sort: 'created',
            render: function (r) {
              return dt(r.created_at);
            },
          },
        ],
      })
    );
  };
  function orderDialog(id, done) {
    api('/orders/' + id)
      .then(function (o) {
        var note = inp('', { placeholder: 'Note to customer (optional)', maxlength: 200 }),
          err = h('div', { class: 'err' });
        function act(status) {
          api('/orders/' + id + '/status', {
            method: 'PATCH',
            body: { status: status, note: note.value },
          })
            .then(function () {
              toast('Order ' + status);
              orderDialog(id, done);
              done && done();
            })
            .catch(function (e) {
              err.textContent = e.message;
            });
        }
        var a = o.address || {};
        modal(
          'Order ' + o.code,
          h(
            'div',
            null,
            window.OGA && OGA.orderExtras ? OGA.orderExtras(o) : null,
            h(
              'div',
              { class: 'g2' },
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Customer'),
                h('div', null, h('b', null, o.name)),
                h('div', null, o.email),
                h('div', null, o.phone),
                h('br'),
                h('div', { class: 'mut' }, [a.line, a.city, a.state].filter(Boolean).join(', ')),
                a.landmark ? h('div', { class: 'mut' }, 'Landmark: ' + a.landmark) : null,
                o.note ? h('p', null, h('i', null, '“' + o.note + '”')) : null,
                h('div', { class: 'mut' }, 'IP ' + o.ip)
              ),
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Payment'),
                h('div', null, o.paymentMethod === 'cod' ? 'Pay on delivery' : 'Bank transfer'),
                pill(o.paymentStatus, o.paymentStatus === 'paid'),
                h('br'),
                h('br'),
                h('div', null, 'Subtotal ' + money(o.subtotal)),
                o.discount ? h('div', null, 'Code ' + o.coupon + ' −' + money(o.discount)) : null,
                o.pointsDiscount ? h('div', null, 'Points −' + money(o.pointsDiscount)) : null,
                h('div', null, 'Delivery ' + money(o.shipping)),
                h('div', null, h('b', null, 'Total ' + money(o.total))),
                h('br'),
                o.paymentStatus !== 'paid' &&
                  ['pending', 'confirmed', 'processing', 'shipped', 'delivered'].indexOf(o.status) >
                    -1
                  ? h(
                      'button',
                      {
                        class: 'btn sm',
                        onclick: function () {
                          api('/orders/' + id + '/payment', {
                            method: 'PATCH',
                            body: { payment_status: 'paid' },
                          })
                            .then(function () {
                              toast('Marked as paid');
                              orderDialog(id, done);
                              done && done();
                            })
                            .catch(function (e) {
                              err.textContent = e.message;
                            });
                        },
                      },
                      'Mark as paid'
                    )
                  : null
              )
            ),
            h(
              'div',
              { class: 'card' },
              h('h3', null, 'Items'),
              o.items.map(function (i) {
                return h(
                  'div',
                  null,
                  i.qty + ' × ' + i.name + ' ',
                  h('span', { class: 'mut' }, [i.size, i.color].filter(Boolean).join(' · ')),
                  ' — ' + money(i.unit * i.qty)
                );
              })
            ),
            h(
              'div',
              { class: 'card' },
              h('h3', null, 'Status: ' + o.status),
              h(
                'ul',
                { class: 'tl' },
                o.events
                  .slice()
                  .reverse()
                  .map(function (e) {
                    return h(
                      'li',
                      null,
                      h('b', null, e.status),
                      e.note ? ' — ' + e.note : '',
                      h('div', { class: 'mut' }, dt(e.at))
                    );
                  })
              ),
              o.allowed.length
                ? h(
                    'div',
                    null,
                    note,
                    h('br'),
                    h('br'),
                    o.allowed.map(function (s) {
                      return h(
                        'span',
                        null,
                        h(
                          'button',
                          {
                            class:
                              'btn sm' + (s === 'cancelled' || s === 'returned' ? ' danger' : ''),
                            onclick: function () {
                              s === 'cancelled' || s === 'returned'
                                ? confirmBox(
                                    'Mark order as ' + s + '? Stock is restocked automatically.',
                                    function () {
                                      act(s);
                                    }
                                  )
                                : act(s);
                            },
                          },
                          'Mark ' + s
                        ),
                        ' '
                      );
                    })
                  )
                : h('p', { class: 'mut' }, 'This order is final.'),
              err
            )
          )
        );
      })
      .catch(function (e) {
        toast(e.message, true);
      });
  }

  // Customers
  ROUTES.customers = function () {
    var m = page(
      'Customers',
      h('a', { class: 'btn ghost sm', href: '/api/admin/export/users' }, 'Export CSV')
    );
    m.appendChild(
      dataTable({
        endpoint: '/users',
        sort: 'created',
        placeholder: 'Search name, email, phone…',
        filters: [{ key: 'status', opts: [['', 'All'], 'active', 'banned'] }],
        onRow: function (r, reload) {
          userDialog(r.id, reload);
        },
        cols: [
          {
            label: 'Name',
            sort: 'name',
            render: function (r) {
              return h('b', null, r.name);
            },
          },
          { label: 'Email', sort: 'email', key: 'email' },
          { label: 'Phone', key: 'phone' },
          { label: 'Orders', sort: 'orders', num: true, key: 'orders' },
          {
            label: 'Spent',
            sort: 'spent',
            num: true,
            render: function (r) {
              return money(r.spent);
            },
          },
          { label: 'Points', sort: 'points', num: true, key: 'points' },
          {
            label: 'Status',
            sort: 'status',
            render: function (r) {
              return pill(r.status, r.status === 'active', r.status === 'banned');
            },
          },
          {
            label: 'Joined',
            sort: 'created',
            render: function (r) {
              return dt(r.created_at);
            },
          },
          {
            label: 'Last login',
            sort: 'last_login',
            render: function (r) {
              return dt(r.last_login);
            },
          },
        ],
      })
    );
  };
  function userDialog(id, done) {
    api('/users/' + id)
      .then(function (u) {
        var a = u.address || {},
          delta = inp('', { type: 'number', placeholder: '+100 or -50' }),
          reason = inp('', { placeholder: 'Reason', maxlength: 100 }),
          out = h('div');
        modal(
          u.name,
          h(
            'div',
            null,
            window.OGA && OGA.userExtras ? OGA.userExtras(u, id) : null,
            h(
              'div',
              { class: 'g2' },
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Details'),
                h('div', null, u.email),
                h('div', null, u.phone || '—'),
                h(
                  'div',
                  { class: 'mut' },
                  [a.line, a.city, a.state].filter(Boolean).join(', ') || 'No address'
                ),
                h('br'),
                h('div', { class: 'mut' }, 'Joined ' + dt(u.created_at)),
                h('div', { class: 'mut' }, 'Last login ' + dt(u.last_login)),
                h(
                  'div',
                  { class: 'mut' },
                  'Active sessions: ' +
                    u.sessions +
                    ' · Favourites: ' +
                    u.wishlist +
                    ' · Reviews: ' +
                    u.reviews
                ),
                h('div', { class: 'mut' }, 'Referral code ' + u.referral_code),
                h('br'),
                pill(u.status, u.status === 'active', u.status === 'banned')
              ),
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Points: ' + u.points),
                h(
                  'form',
                  {
                    onsubmit: function (e) {
                      e.preventDefault();
                      api('/users/' + id + '/points', {
                        method: 'POST',
                        body: { delta: parseInt(delta.value, 10), reason: reason.value },
                      })
                        .then(function () {
                          toast('Points adjusted');
                          userDialog(id, done);
                          done && done();
                        })
                        .catch(function (x) {
                          toast(x.message, true);
                        });
                    },
                  },
                  delta,
                  h('br'),
                  h('br'),
                  reason,
                  h('br'),
                  h('br'),
                  h('button', { class: 'btn sm' }, 'Adjust points')
                )
              )
            ),
            h(
              'div',
              { class: 'card' },
              h('h3', null, 'Actions'),
              h(
                'button',
                {
                  class: 'btn ghost sm',
                  onclick: function () {
                    api('/users/' + id, {
                      method: 'PATCH',
                      body: { status: u.status === 'active' ? 'banned' : 'active' },
                    })
                      .then(function () {
                        toast(
                          u.status === 'active'
                            ? 'Customer banned and signed out'
                            : 'Customer reactivated'
                        );
                        closeModal();
                        done && done();
                      })
                      .catch(function (e) {
                        toast(e.message, true);
                      });
                  },
                },
                u.status === 'active' ? 'Ban customer' : 'Reactivate'
              ),
              ' ',
              h(
                'button',
                {
                  class: 'btn ghost sm',
                  onclick: function () {
                    api('/users/' + id + '/reset-link', { method: 'POST' })
                      .then(function (r) {
                        clear(out);
                        out.appendChild(
                          h(
                            'div',
                            null,
                            h(
                              'p',
                              { class: 'mut' },
                              'One-time code, valid 1 hour. Send it to the customer privately:'
                            ),
                            h('input', {
                              class: 'inp',
                              readOnly: true,
                              value: r.token,
                              onclick: function (e) {
                                e.target.select();
                              },
                            })
                          )
                        );
                      })
                      .catch(function (e) {
                        toast(e.message, true);
                      });
                  },
                },
                'Create password reset code'
              ),
              ' ',
              h(
                'button',
                {
                  class: 'btn danger sm',
                  onclick: function () {
                    confirmBox(
                      'Permanently delete ' +
                        u.email +
                        '? Their orders are kept without the account link.',
                      function () {
                        api('/users/' + id, { method: 'DELETE' }).then(function () {
                          toast('Customer deleted');
                          closeModal();
                          done && done();
                        });
                      },
                      'Delete customer'
                    );
                  },
                },
                'Delete'
              ),
              out
            ),
            h(
              'div',
              { class: 'card' },
              h('h3', null, 'Orders'),
              u.orders.length
                ? h(
                    'div',
                    { class: 'tw' },
                    h(
                      'table',
                      null,
                      h(
                        'tbody',
                        null,
                        u.orders.map(function (o) {
                          return h(
                            'tr',
                            {
                              class: 'click',
                              onclick: function () {
                                orderDialog(o.id);
                              },
                            },
                            h('td', null, o.code),
                            h('td', { class: 'num' }, money(o.total)),
                            h('td', null, pill(o.status)),
                            h('td', null, dt(o.created_at))
                          );
                        })
                      )
                    )
                  )
                : h('p', { class: 'mut' }, 'No orders.')
            )
          )
        );
      })
      .catch(function (e) {
        toast(e.message, true);
      });
  }

  // Reviews, messages, subscribers, emails, audit
  ROUTES.reviews = function () {
    var m = page('Reviews');
    m.appendChild(
      dataTable({
        endpoint: '/reviews',
        search: false,
        cols: [
          { label: 'Product', key: 'product' },
          { label: 'Author', key: 'author' },
          {
            label: 'Rating',
            render: function (r) {
              return '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating);
            },
          },
          {
            label: 'Review',
            render: function (r) {
              return h('div', null, h('b', null, r.title), h('div', { class: 'mut' }, r.body));
            },
          },
          {
            label: 'Status',
            render: function (r) {
              return pill(r.status, r.status === 'approved');
            },
          },
          {
            label: '',
            render: function (r, reload) {
              return h(
                'span',
                null,
                h(
                  'button',
                  {
                    class: 'btn ghost sm',
                    onclick: function () {
                      api('/reviews/' + r.id, {
                        method: 'PATCH',
                        body: { status: r.status === 'approved' ? 'hidden' : 'approved' },
                      }).then(reload);
                    },
                  },
                  r.status === 'approved' ? 'Hide' : 'Show'
                ),
                ' ',
                h(
                  'button',
                  {
                    class: 'btn danger sm',
                    onclick: function () {
                      api('/reviews/' + r.id, { method: 'DELETE' }).then(reload);
                    },
                  },
                  'Delete'
                )
              );
            },
          },
        ],
      })
    );
  };
  ROUTES.messages = function () {
    var m = page('Messages');
    m.appendChild(
      dataTable({
        endpoint: '/messages',
        search: false,
        cols: [
          {
            label: 'From',
            render: function (r) {
              return h('div', null, h('b', null, r.name), h('div', { class: 'mut' }, r.email));
            },
          },
          {
            label: 'Message',
            render: function (r) {
              return h('div', null, h('b', null, r.subject), h('div', null, r.body));
            },
          },
          {
            label: 'Received',
            render: function (r) {
              return dt(r.created_at);
            },
          },
          {
            label: '',
            render: function (r, reload) {
              return h(
                'span',
                null,
                h(
                  'a',
                  {
                    class: 'btn ghost sm',
                    href: 'mailto:' + encodeURIComponent(r.email).replace('%40', '@'),
                  },
                  'Reply'
                ),
                ' ',
                h(
                  'button',
                  {
                    class: 'btn ghost sm',
                    onclick: function () {
                      api('/messages/' + r.id, {
                        method: 'PATCH',
                        body: { handled: !r.handled },
                      }).then(reload);
                    },
                  },
                  r.handled ? 'Reopen' : 'Done'
                ),
                ' ',
                h(
                  'button',
                  {
                    class: 'btn danger sm',
                    onclick: function () {
                      api('/messages/' + r.id, { method: 'DELETE' }).then(reload);
                    },
                  },
                  '✕'
                )
              );
            },
          },
        ],
      })
    );
  };
  ROUTES.subscribers = function () {
    var m = page(
      'Subscribers',
      h('a', { class: 'btn ghost sm', href: '/api/admin/export/subscribers' }, 'Export CSV')
    );
    m.appendChild(
      dataTable({
        endpoint: '/subscribers',
        search: false,
        limit: 50,
        cols: [
          { label: 'Email', key: 'email' },
          {
            label: 'Type',
            render: function (r) {
              return r.kind === 'notify' ? 'Notify: ' + (r.product || '') : 'Newsletter';
            },
          },
          {
            label: 'Joined',
            render: function (r) {
              return dt(r.created_at);
            },
          },
          {
            label: '',
            render: function (r, reload) {
              return h(
                'button',
                {
                  class: 'btn danger sm',
                  onclick: function () {
                    api('/subscribers/' + r.id, { method: 'DELETE' }).then(reload);
                  },
                },
                'Remove'
              );
            },
          },
        ],
      })
    );
  };
  ROUTES.emails = function () {
    var m = page('Emails sent');
    m.appendChild(
      h(
        'p',
        { class: 'mut' },
        'Every email the store queues. Set BREVO_API_KEY (or SMTP_URL) to deliver them for real.'
      )
    );
    m.appendChild(h('br'));
    m.appendChild(
      dataTable({
        endpoint: '/outbox',
        search: false,
        cols: [
          { label: 'To', key: 'to_addr' },
          { label: 'Subject', key: 'subject' },
          {
            label: 'Delivery',
            render: function (r) {
              return r.sent
                ? pill('sent', true)
                : r.error
                  ? pill('failed', false, true)
                  : pill('logged');
            },
          },
          {
            label: 'When',
            render: function (r) {
              return dt(r.at);
            },
          },
        ],
      })
    );
  };
  ROUTES.audit = function () {
    var m = page('Audit log');
    m.appendChild(
      dataTable({
        endpoint: '/audit',
        search: false,
        limit: 50,
        cols: [
          {
            label: 'When',
            render: function (r) {
              return dt(r.at);
            },
          },
          { label: 'Actor', key: 'actor' },
          {
            label: 'Action',
            render: function (r) {
              return pill(r.action, false, /failed|error/.test(r.action));
            },
          },
          { label: 'Detail', key: 'detail' },
          { label: 'IP', key: 'ip' },
        ],
      })
    );
  };

  // Settings
  var SET = [
    [
      'Store',
      [
        ['store_name', 'Store name'],
        ['tagline', 'Tagline'],
        ['announcement', 'Announcement bar (top of store)'],
        ['contact_email', 'Contact email'],
        ['whatsapp', 'WhatsApp number'],
        ['instagram', 'Instagram handle'],
      ],
    ],
    [
      'Delivery (kobo: 100 = ₦1)',
      [
        ['shipping_fee', 'Delivery fee', 'money'],
        ['free_shipping_over', 'Free delivery over', 'money'],
      ],
    ],
    [
      'Bank transfer details',
      [
        ['bank_name', 'Bank'],
        ['bank_account_name', 'Account name'],
        ['bank_account_number', 'Account number'],
      ],
    ],
  ];
  ROUTES.settings = function () {
    var m = page('Settings');
    api('/settings').then(function (r) {
      var s = r.settings,
        fields = {},
        maint = h('input', { type: 'checkbox', checked: !!s.maintenance }),
        pts = h('input', { type: 'checkbox', checked: !!s.points_enabled });
      m.appendChild(
        h(
          'form',
          {
            onsubmit: function (e) {
              e.preventDefault();
              var body = { maintenance: maint.checked, points_enabled: pts.checked };
              Object.keys(fields).forEach(function (k) {
                body[k] = fields[k].money ? toKobo(fields[k].el.value) : fields[k].el.value;
              });
              api('/settings', { method: 'PUT', body: body })
                .then(function () {
                  toast('Settings saved');
                })
                .catch(function (x) {
                  toast(x.message, true);
                });
            },
          },
          SET.map(function (g) {
            return h(
              'div',
              { class: 'card' },
              h('h3', null, g[0]),
              g[1].map(function (k) {
                var el = inp(k[2] === 'money' ? s[k[0]] / 100 : s[k[0]], { maxlength: 200 });
                fields[k[0]] = { el: el, money: k[2] === 'money' };
                return fld(k[1] + (k[2] === 'money' ? ' (₦)' : ''), el);
              })
            );
          }),
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'Switches'),
            h('label', { class: 'fld' }, maint, ' Maintenance mode — blocks new orders'),
            h('label', { class: 'fld' }, pts, ' Loyalty points enabled')
          ),
          h('button', { class: 'btn' }, 'Save settings')
        )
      );
    });
  };

  // Security
  ROUTES.security = function () {
    var m = page('Security'),
      cur = inp('', { type: 'password', autocomplete: 'current-password' }),
      nw = inp('', { type: 'password', autocomplete: 'new-password' }),
      err = h('div', { class: 'err' });
    m.appendChild(
      h(
        'form',
        {
          class: 'card',
          onsubmit: function (e) {
            e.preventDefault();
            api('/password', { method: 'POST', body: { current: cur.value, password: nw.value } })
              .then(function (r) {
                A.csrf = r.csrf;
                cur.value = nw.value = '';
                err.textContent = '';
                toast('Password changed. Other sessions signed out.');
              })
              .catch(function (x) {
                err.textContent = x.message;
              });
          },
        },
        h('h3', null, 'Change password'),
        fld('Current password', cur),
        fld('New password (10+ characters)', nw),
        err,
        h('button', { class: 'btn' }, 'Update password')
      )
    );
    var box = h('div', { class: 'card' });
    m.appendChild(box);
    function draw() {
      clear(box);
      box.appendChild(h('h3', null, 'Two-factor authentication'));
      api('/me').then(function (r) {
        A.admin = r.admin;
        if (r.admin.totpEnabled) {
          var pw = inp('', { type: 'password' }),
            code = inp('', { maxlength: 12, autocomplete: 'off' });
          box.appendChild(
            h(
              'p',
              null,
              pill('Enabled', true),
              ' Your account needs an authenticator code (or a one-time recovery code) at sign-in.'
            )
          );
          box.appendChild(
            h(
              'button',
              {
                class: 'btn ghost sm',
                type: 'button',
                onclick: function () {
                  var pp = inp('', { type: 'password', autocomplete: 'current-password' });
                  modal(
                    'New recovery codes',
                    h(
                      'form',
                      {
                        onsubmit: function (e) {
                          e.preventDefault();
                          api('/2fa/recovery', { method: 'POST', body: { password: pp.value } })
                            .then(function (r3) {
                              closeModal();
                              OGA.showCodes(box, r3.recoveryCodes, draw);
                            })
                            .catch(function (x) {
                              toast(x.message, true);
                            });
                        },
                      },
                      h(
                        'p',
                        { class: 'mut' },
                        'This replaces your old codes. Enter your password to continue.'
                      ),
                      fld('Password', pp),
                      h('button', { class: 'btn' }, 'Create new codes')
                    ),
                    true
                  );
                },
              },
              'New recovery codes'
            )
          );
          box.appendChild(h('br'));
          box.appendChild(
            h(
              'form',
              {
                onsubmit: function (e) {
                  e.preventDefault();
                  api('/2fa/disable', {
                    method: 'POST',
                    body: { password: pw.value, code: code.value },
                  })
                    .then(function () {
                      toast('2FA disabled');
                      draw();
                    })
                    .catch(function (x) {
                      toast(x.message, true);
                    });
                },
              },
              fld('Password', pw),
              fld('Current code or recovery code', code),
              h('button', { class: 'btn danger' }, 'Disable 2FA')
            )
          );
          return;
        }
        box.appendChild(
          h(
            'p',
            { class: 'mut' },
            'Strongly recommended. Works with Google Authenticator, Authy, 1Password and similar.'
          )
        );
        box.appendChild(h('br'));
        box.appendChild(
          h(
            'button',
            {
              class: 'btn',
              onclick: function () {
                api('/2fa/setup', { method: 'POST' })
                  .then(function (s) {
                    clear(box);
                    box.appendChild(h('h3', null, 'Set up 2FA'));
                    var c = inp('', { inputmode: 'numeric', maxlength: 7, placeholder: '123456' });
                    box.appendChild(
                      h('p', null, 'Open your authenticator app, tap + and scan this code:')
                    );
                    if (window.OGQR && s.uri) {
                      box.appendChild(OGQR.canvas(s.uri, 5));
                      box.appendChild(
                        h(
                          'p',
                          null,
                          h('a', { href: s.uri }, 'On your phone? Tap here to add it automatically')
                        )
                      );
                    }
                    box.appendChild(
                      h('p', { class: 'mut' }, 'Can’t scan? Choose “Enter a setup key” and type:')
                    );
                    box.appendChild(
                      h('input', {
                        class: 'inp',
                        readOnly: true,
                        value: s.secret,
                        onclick: function (e) {
                          e.target.select();
                        },
                      })
                    );
                    box.appendChild(
                      h(
                        'p',
                        { class: 'mut' },
                        'Account: ' + A.admin.username + ' · Type: time-based · 6 digits'
                      )
                    );
                    box.appendChild(h('br'));
                    box.appendChild(
                      h(
                        'form',
                        {
                          onsubmit: function (e) {
                            e.preventDefault();
                            api('/2fa/enable', { method: 'POST', body: { code: c.value } })
                              .then(function (r2) {
                                toast('2FA enabled');
                                OGA.showCodes(box, r2.recoveryCodes || [], draw);
                              })
                              .catch(function (x) {
                                toast(x.message, true);
                              });
                          },
                        },
                        fld('Enter the 6-digit code to confirm', c),
                        h('button', { class: 'btn' }, 'Turn on 2FA')
                      )
                    );
                  })
                  .catch(function (x) {
                    toast(x.message, true);
                  });
              },
            },
            'Set up 2FA'
          )
        );
      });
    }
    draw();
  };

  function showCodes(box, codes, done) {
    clear(box);
    box.appendChild(h('h3', null, 'Save your recovery codes'));
    box.appendChild(
      h(
        'p',
        { class: 'mut' },
        'If you lose your phone, each code signs you in once. They are shown only now. Print them or store them in a password manager, not on the same phone.'
      )
    );
    box.appendChild(h('pre', { class: 'codes' }, codes.join('\n')));
    box.appendChild(
      h(
        'button',
        {
          class: 'btn ghost sm',
          onclick: function () {
            if (navigator.clipboard)
              navigator.clipboard
                .writeText(codes.join('\n'))
                .then(function () {
                  toast('Copied');
                })
                .catch(function () {});
          },
        },
        'Copy'
      )
    );
    box.appendChild(document.createTextNode(' '));
    box.appendChild(
      h(
        'button',
        {
          class: 'btn ghost sm',
          onclick: function () {
            window.print();
          },
        },
        'Print'
      )
    );
    box.appendChild(document.createTextNode(' '));
    box.appendChild(h('button', { class: 'btn', onclick: done }, 'I have saved them'));
  }
  window.OGA = {
    showCodes: showCodes,
    h: h,
    api: api,
    page: page,
    dataTable: dataTable,
    modal: modal,
    closeModal: closeModal,
    toast: toast,
    fld: fld,
    inp: inp,
    select: select,
    pill: pill,
    money: money,
    dt: dt,
    clear: clear,
    confirmBox: confirmBox,
    A: A,
    ROUTES: ROUTES,
    NAV: NAV,
  };
  // Boot
  function boot() {
    shell();
    if (!location.hash) location.hash = '#/dashboard';
    router();
  }
  api('/me')
    .then(function (r) {
      A.admin = r.admin;
      A.csrf = r.csrf;
      boot();
    })
    .catch(function () {
      showLogin();
    });
})();
