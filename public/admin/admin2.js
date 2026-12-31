/* OG Studio admin — team, shipping, returns, carts, journal, alerts, gift codes, policies, invoices. Pure DOM (no innerHTML). */
(function () {
  'use strict';
  var O = window.OGA;
  if (!O) return;
  var h = O.h,
    api = O.api,
    page = O.page,
    inp = O.inp,
    fld = O.fld,
    select = O.select,
    pill = O.pill,
    money = O.money,
    dt = O.dt,
    toast = O.toast,
    modal = O.modal,
    closeModal = O.closeModal,
    confirmBox = O.confirmBox,
    dataTable = O.dataTable,
    clear = O.clear;
  var HIDE = {
    staff: [
      'report',
      'backups',
      'team',
      'policies',
      'shipzones',
      'audit',
      'emails',
      'settings',
      'giftcodes',
      'journal',
      'sizeguides',
      'alerts',
      'discounts',
      'subscribers',
    ],
    manager: ['backups', 'team', 'audit', 'emails', 'settings', 'policies'],
  };
  O.hide = function (key) {
    var r = (O.A.admin && O.A.admin.role) || 'owner';
    return (HIDE[r] || []).indexOf(key) > -1;
  };

  var NAV = O.NAV,
    i;
  function addTo(group, items) {
    var idx = -1;
    NAV.forEach(function (n, k) {
      if (!n[1] && n[0] === group) idx = k;
    });
    var at = idx + 1;
    while (at < NAV.length && NAV[at][1]) at++;
    NAV.splice.apply(NAV, [at, 0].concat(items));
  }
  addTo('Overview', [['Sales report', 'report']]);
  addTo('Sales', [
    ['Returns', 'returns'],
    ['Abandoned carts', 'carts'],
  ]);
  addTo('Catalogue', [
    ['Size guides', 'sizeguides'],
    ['Gift codes', 'giftcodes'],
  ]);
  addTo('Inbox', [['Journal', 'journal']]);
  addTo('System', [
    ['Backups', 'backups'],
    ['Shipping zones', 'shipzones'],
    ['Notifications & policies', 'policies'],
    ['Team & roles', 'team'],
    ['Alerts', 'alerts'],
  ]);

  function intl(p) {
    var d = String(p || '').replace(/\D/g, '');
    if (d.charAt(0) === '0') d = '234' + d.slice(1);
    return d;
  }

  // Team
  O.ROUTES.team = function () {
    var m = page('Team & roles'),
      box = h('div');
    m.appendChild(
      h(
        'p',
        { class: 'mut' },
        'Owner: everything. Manager: products, orders, customers, discounts (no settings, team or audit). Staff: view, and update order status and messages only.'
      )
    );
    var u = inp('', { placeholder: 'username', maxlength: 30, autocomplete: 'off' }),
      em = inp('', { placeholder: 'email (optional)', type: 'email' }),
      pw = inp('', {
        type: 'password',
        placeholder: 'temporary password (12+ chars)',
        autocomplete: 'new-password',
      }),
      role = select(['staff', 'manager', 'owner'], 'staff');
    m.appendChild(
      h(
        'form',
        {
          class: 'card',
          onsubmit: function (e) {
            e.preventDefault();
            api('/staff', {
              method: 'POST',
              body: { username: u.value, email: em.value, password: pw.value, role: role.value },
            })
              .then(function () {
                u.value = pw.value = em.value = '';
                toast('Team member added');
                load();
              })
              .catch(function (x) {
                toast(x.message, true);
              });
          },
        },
        h('h3', null, 'Add a team member'),
        h('div', { class: 'g3' }, fld('Username', u), fld('Email', em), fld('Password', pw)),
        fld('Role', role),
        h('button', { class: 'btn' }, 'Add')
      )
    );
    m.appendChild(box);
    function load() {
      api('/staff')
        .then(function (r) {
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
                    ['User', 'Role', '2FA', 'Last sign-in', ''].map(function (t) {
                      return h('th', null, t);
                    })
                  )
                ),
                h(
                  'tbody',
                  null,
                  r.items.map(function (a) {
                    var rs = select(r.roles, a.role, function (e) {
                      api('/staff/' + a.id, { method: 'PATCH', body: { role: e.target.value } })
                        .then(function () {
                          toast('Role updated');
                          load();
                        })
                        .catch(function (x) {
                          toast(x.message, true);
                          load();
                        });
                    });
                    return h(
                      'tr',
                      null,
                      h(
                        'td',
                        null,
                        h('b', null, a.username),
                        h('div', { class: 'mut' }, a.email || '')
                      ),
                      h('td', null, rs),
                      h('td', null, pill(a.totp_enabled ? 'On' : 'Off', !!a.totp_enabled)),
                      h('td', null, dt(a.last_login)),
                      h(
                        'td',
                        null,
                        h(
                          'button',
                          {
                            class: 'btn danger sm',
                            onclick: function () {
                              confirmBox('Remove ' + a.username + '?', function () {
                                api('/staff/' + a.id, { method: 'DELETE' })
                                  .then(function () {
                                    toast('Removed');
                                    load();
                                  })
                                  .catch(function (x) {
                                    toast(x.message, true);
                                  });
                              });
                            },
                          },
                          'Remove'
                        )
                      )
                    );
                  })
                )
              )
            )
          );
        })
        .catch(function (e) {
          clear(box);
          box.appendChild(h('p', { class: 'err' }, e.message));
        });
    }
    load();
  };

  // Shipping zones
  O.ROUTES.shipzones = function () {
    var m = page('Shipping zones'),
      box = h('div');
    m.appendChild(
      h(
        'p',
        { class: 'mut' },
        'Delivery fee and arrival time by state. Fees in naira. Orders over the free-shipping threshold (Settings) ship free.'
      )
    );
    m.appendChild(box);
    function load() {
      api('/ship-zones')
        .then(function (r) {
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
                    ['State', 'Fee (₦)', 'Days min', 'Days max', 'Active', ''].map(function (t) {
                      return h('th', null, t);
                    })
                  )
                ),
                h(
                  'tbody',
                  null,
                  r.items.map(function (z) {
                    var f = inp(z.fee / 100, { type: 'number', min: 0, class: 'inp stk' }),
                      a = inp(z.eta_min, { type: 'number', min: 0, max: 30, class: 'inp stk' }),
                      b = inp(z.eta_max, { type: 'number', min: 0, max: 60, class: 'inp stk' }),
                      on = h('input', { type: 'checkbox', checked: !!z.active });
                    return h(
                      'tr',
                      null,
                      h('td', null, h('b', null, z.state)),
                      h('td', null, f),
                      h('td', null, a),
                      h('td', null, b),
                      h('td', null, on),
                      h(
                        'td',
                        null,
                        h(
                          'button',
                          {
                            class: 'btn sm',
                            onclick: function () {
                              api('/ship-zones/' + z.id, {
                                method: 'PUT',
                                body: {
                                  fee: Math.round(Number(f.value) * 100),
                                  eta_min: parseInt(a.value, 10),
                                  eta_max: parseInt(b.value, 10),
                                  active: on.checked,
                                },
                              })
                                .then(function () {
                                  toast(z.state + ' saved');
                                })
                                .catch(function (x) {
                                  toast(x.message, true);
                                });
                            },
                          },
                          'Save'
                        )
                      )
                    );
                  })
                )
              )
            )
          );
        })
        .catch(function (e) {
          clear(box);
          box.appendChild(h('p', { class: 'err' }, e.message));
        });
    }
    load();
  };

  // Returns
  var RS = ['requested', 'approved', 'rejected', 'received', 'refunded'];
  O.ROUTES.returns = function () {
    var m = page('Returns');
    m.appendChild(
      dataTable({
        endpoint: '/returns',
        search: false,
        filters: [{ key: 'status', opts: [['', 'All']].concat(RS) }],
        onRow: function (r, reload) {
          var note = inp(r.admin_note || '', { maxlength: 300, placeholder: 'Note to customer' }),
            err = h('div', { class: 'err' });
          modal(
            'Return · ' + r.code,
            h(
              'div',
              null,
              h('p', null, h('b', null, r.name), ' · ', r.email),
              h('p', null, 'Reason: ' + r.reason),
              r.details ? h('p', { class: 'mut' }, r.details) : null,
              h('p', null, pill(r.status, r.status === 'refunded')),
              fld('Note', note),
              err,
              RS.filter(function (s) {
                return s !== r.status;
              }).map(function (s) {
                return h(
                  'span',
                  null,
                  h(
                    'button',
                    {
                      class: 'btn sm',
                      onclick: function () {
                        api('/returns/' + r.id, {
                          method: 'PATCH',
                          body: { status: s, admin_note: note.value },
                        })
                          .then(function () {
                            toast('Return ' + s);
                            closeModal();
                            reload();
                          })
                          .catch(function (x) {
                            err.textContent = x.message;
                          });
                      },
                    },
                    s
                  ),
                  ' '
                );
              })
            ),
            true
          );
        },
        cols: [
          {
            label: 'Order',
            render: function (r) {
              return h('b', null, r.code);
            },
          },
          {
            label: 'Customer',
            render: function (r) {
              return h('div', null, r.name, h('div', { class: 'mut' }, r.email));
            },
          },
          { label: 'Reason', key: 'reason' },
          {
            label: 'Total',
            num: true,
            render: function (r) {
              return money(r.total);
            },
          },
          {
            label: 'Status',
            render: function (r) {
              return pill(r.status, r.status === 'refunded');
            },
          },
          {
            label: 'Requested',
            render: function (r) {
              return dt(r.created_at);
            },
          },
        ],
      })
    );
  };

  // Abandoned carts
  O.ROUTES.carts = function () {
    var m = page('Abandoned carts');
    m.appendChild(
      h(
        'p',
        { class: 'mut' },
        'Bags saved by signed-in customers. A reminder email goes out after about 3 hours, and a last one after 2 days (switch it off under Notifications & policies).'
      )
    );
    m.appendChild(
      dataTable({
        endpoint: '/carts',
        search: false,
        cols: [
          {
            label: 'Customer',
            render: function (r) {
              return h('div', null, h('b', null, r.name), h('div', { class: 'mut' }, r.email));
            },
          },
          { label: 'Items', num: true, key: 'count' },
          {
            label: 'Value',
            num: true,
            render: function (r) {
              return money(r.value);
            },
          },
          { label: 'Reminders sent', num: true, key: 'reminders' },
          {
            label: 'Last change',
            render: function (r) {
              return dt(r.updatedAt);
            },
          },
        ],
      })
    );
  };

  // Sales report
  var reportDays = 30;
  function mini(heads, rows, empty) {
    if (!rows.length) return h('p', { class: 'mut' }, empty || 'Nothing in this period yet.');
    return h(
      'div',
      { class: 'tw mini' },
      h(
        'table',
        null,
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            heads.map(function (x) {
              return h('th', { class: x[1] ? 'num' : '' }, x[0]);
            })
          )
        ),
        h(
          'tbody',
          null,
          rows.map(function (r) {
            return h(
              'tr',
              null,
              r.map(function (v, i) {
                return h('td', { class: heads[i][1] ? 'num' : '' }, v);
              })
            );
          })
        )
      )
    );
  }
  function change(now, before) {
    if (!before) return now ? 'First sales in this period' : 'No sales before either';
    var p = Math.round(((now - before) / before) * 100);
    return (p >= 0 ? '▲ ' : '▼ ') + Math.abs(p) + '% vs the period before';
  }
  O.ROUTES.report = function () {
    var m = page('Sales report');
    var bar = h('div', { class: 'row' });
    [7, 30, 90, 365].forEach(function (d) {
      bar.appendChild(
        h(
          'button',
          {
            class: 'btn sm ' + (d === reportDays ? '' : 'ghost'),
            onclick: function () {
              reportDays = d;
              O.ROUTES.report();
            },
          },
          d === 365 ? 'Last year' : 'Last ' + d + ' days'
        )
      );
      bar.appendChild(document.createTextNode(' '));
    });
    m.appendChild(bar);
    api('/report?days=' + reportDays)
      .then(function (r) {
        var pct = function (a, b) {
          return b ? Math.round((a / b) * 100) + '%' : '0%';
        };
        m.appendChild(
          h(
            'div',
            { class: 'kpis' },
            [
              ['Sales', money(r.revenue), change(r.revenue, r.previous.revenue)],
              ['Orders', r.orders, change(r.orders, r.previous.orders)],
              ['Average order', money(r.avgOrder), r.itemsSold + ' items sold'],
              ['Money received', money(r.collected), 'orders already paid'],
              ['New customers', r.newCustomers, 'signed up in this period'],
              [
                'Buyers who came back',
                pct(r.repeatBuyers, r.buyers),
                r.repeatBuyers + ' of ' + r.buyers + ' buyers',
              ],
            ].map(function (k) {
              return h(
                'div',
                { class: 'kpi' },
                h('span', null, k[0]),
                h('b', null, k[1]),
                h('small', null, k[2])
              );
            })
          )
        );
        var max = Math.max.apply(
          null,
          r.series
            .map(function (d) {
              return d.revenue;
            })
            .concat([1])
        );
        var chart = h(
          'div',
          { class: 'chart' },
          r.series.map(function (d) {
            var b = h('div', {
              class: d.revenue ? '' : 'z',
              'data-tip':
                new Date(d.day).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }) +
                (r.step > 1 ? ' (week)' : '') +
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
        m.appendChild(
          h(
            'div',
            { class: 'card' },
            h('h3', null, r.step > 1 ? 'Sales per week' : 'Sales per day'),
            chart
          )
        );
        m.appendChild(
          h(
            'div',
            { class: 'cols' },
            h(
              'div',
              null,
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Best-selling products'),
                mini(
                  [['Product'], ['Sold', 1], ['Sales', 1]],
                  r.topProducts.map(function (t) {
                    return [t.name, t.qty, money(t.revenue)];
                  })
                )
              ),
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Best customers'),
                mini(
                  [['Customer'], ['Orders', 1], ['Spent', 1]],
                  r.topCustomers.map(function (t) {
                    return [
                      h('div', null, h('b', null, t.name), h('div', { class: 'mut' }, t.email)),
                      t.orders,
                      money(t.spent),
                    ];
                  })
                )
              ),
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Running low on stock'),
                mini(
                  [['Product'], ['Left', 1]],
                  r.lowStock.map(function (t) {
                    return [
                      t.name +
                        (t.size || t.color ? ' · ' + [t.size, t.color].join(' ').trim() : ''),
                      t.stock,
                    ];
                  }),
                  'Every product has plenty of stock.'
                )
              )
            ),
            h(
              'div',
              null,
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'By category'),
                mini(
                  [['Category'], ['Sales', 1]],
                  r.categories.map(function (t) {
                    return [t.name, money(t.revenue)];
                  })
                )
              ),
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'How people paid'),
                mini(
                  [['Method'], ['Orders', 1], ['Sales', 1]],
                  r.payment.map(function (t) {
                    return [
                      {
                        cod: 'Pay on delivery',
                        transfer: 'Bank transfer',
                        bank: 'Pay with your bank',
                        card: 'Card',
                      }[t.method] || t.method,
                      t.orders,
                      money(t.revenue),
                    ];
                  })
                )
              ),
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Order status'),
                mini(
                  [['Status'], ['Orders', 1]],
                  r.statuses.map(function (t) {
                    return [t.status, t.orders];
                  })
                )
              ),
              h(
                'div',
                { class: 'card' },
                h('h3', null, 'Discounts given'),
                h('p', null, money(r.discounts) + ' in coupons and points'),
                mini(
                  [['Coupon'], ['Orders', 1], ['Taken off', 1]],
                  r.coupons.map(function (t) {
                    return [t.code, t.orders, money(t.discount)];
                  }),
                  'No coupons used.'
                )
              )
            )
          )
        );
      })
      .catch(function (e) {
        m.appendChild(h('p', { class: 'err' }, e.message));
      });
  };

  // Backups
  O.ROUTES.backups = function () {
    var m = page('Backups');
    api('/backups')
      .then(function (r) {
        var kb = function (n) {
          return n > 1048576
            ? (n / 1048576).toFixed(1) + ' MB'
            : Math.max(1, Math.round(n / 1024)) + ' KB';
        };
        var c = r.copy;
        m.appendChild(
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'Second copy'),
            c.dir
              ? h(
                  'p',
                  null,
                  c.ok === null
                    ? 'Copying to ' +
                        c.dir +
                        ' happens with the next nightly backup, or press Back up now.'
                    : c.ok
                      ? 'Last copied to ' + c.dir + ' on ' + dt(c.at) + ' (' + c.file + ').'
                      : 'The last copy FAILED: ' + c.error
                )
              : h(
                  'p',
                  null,
                  'Not switched on. Add BACKUP_COPY_DIR=full\\path\\to\\a\\folder to your .env file (a Google Drive, OneDrive or Dropbox folder, or a USB drive) and restart the store. Every night the store then puts a checked copy of the database and photos there.'
                )
          )
        );
        var msg = h('p', { class: 'mut' });
        var pw = inp('', { type: 'password', autocomplete: 'current-password' });
        var code = inp('', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code' });
        m.appendChild(
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'Back up now'),
            h(
              'p',
              { class: 'mut' },
              'Makes a new checked copy of the database on this computer' +
                (c.dir ? ' and in your second-copy folder.' : '.') +
                ' The last ' +
                r.keep +
                ' are kept.'
            ),
            h(
              'button',
              {
                class: 'btn',
                onclick: function () {
                  api('/backups/run', { method: 'POST', body: {} })
                    .then(function () {
                      toast('Backup made');
                      O.ROUTES.backups();
                    })
                    .catch(function (e) {
                      toast(e.message, true);
                    });
                },
              },
              'Back up now'
            )
          )
        );
        m.appendChild(
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'Download a backup to keep somewhere else'),
            h(
              'p',
              { class: 'mut' },
              'Saves a compressed copy of everything (orders, customers, products) to the device you are using. Keep it on a phone, a USB drive or private cloud storage, and do not share it: it contains customer details.'
            ),
            fld('Password', pw),
            fld('Two-step code (only if you use one)', code),
            h(
              'button',
              {
                class: 'btn',
                onclick: function () {
                  msg.textContent = '';
                  api('/backups/download', {
                    method: 'POST',
                    body: { password: pw.value, code: code.value },
                  })
                    .then(function (x) {
                      pw.value = '';
                      code.value = '';
                      location.href = '/api/admin/backups/file?t=' + encodeURIComponent(x.token);
                    })
                    .catch(function (e) {
                      msg.textContent = e.message;
                      msg.className = 'err';
                    });
                },
              },
              'Download backup'
            ),
            msg
          )
        );
        m.appendChild(
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'Backups on this computer'),
            r.files.length
              ? h(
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
                        h('th', null, 'File'),
                        h('th', null, 'Made'),
                        h('th', { class: 'num' }, 'Size')
                      )
                    ),
                    h(
                      'tbody',
                      null,
                      r.files.map(function (f) {
                        return h(
                          'tr',
                          null,
                          h('td', null, f.name),
                          h('td', null, dt(f.at)),
                          h('td', { class: 'num' }, kb(f.size))
                        );
                      })
                    )
                  )
                )
              : h(
                  'p',
                  { class: 'mut' },
                  'None yet. The first one is made shortly after the store starts.'
                )
          )
        );
      })
      .catch(function (e) {
        m.appendChild(h('p', { class: 'err' }, e.message));
      });
  };

  // Journal
  O.ROUTES.journal = function () {
    var m = page(
      'Journal',
      h(
        'button',
        {
          class: 'btn',
          onclick: function () {
            edit(null);
          },
        },
        'New post'
      )
    );
    var t = dataTable({
      endpoint: '/posts',
      search: false,
      onRow: function (r) {
        edit(r.id);
      },
      cols: [
        {
          label: 'Title',
          render: function (r) {
            return h('b', null, r.title);
          },
        },
        {
          label: 'Status',
          render: function (r) {
            return pill(r.status, r.status === 'published');
          },
        },
        {
          label: 'Updated',
          render: function (r) {
            return dt(r.updated_at);
          },
        },
      ],
    });
    m.appendChild(t);
    function edit(pid) {
      (pid
        ? api('/posts/' + pid)
        : Promise.resolve({ title: '', summary: '', body: '', status: 'draft' })
      )
        .then(function (p) {
          var ti = inp(p.title, { maxlength: 120 }),
            su = inp(p.summary, { maxlength: 240 }),
            bo = h('textarea', { class: 'inp', rows: 12, maxlength: 20000 }, p.body),
            st = select(['draft', 'published'], p.status),
            err = h('div', { class: 'err' });
          bo.value = p.body;
          modal(
            pid ? 'Edit post' : 'New post',
            h(
              'form',
              {
                onsubmit: function (e) {
                  e.preventDefault();
                  api(pid ? '/posts/' + pid : '/posts', {
                    method: pid ? 'PUT' : 'POST',
                    body: { title: ti.value, summary: su.value, body: bo.value, status: st.value },
                  })
                    .then(function () {
                      toast('Saved');
                      closeModal();
                      t.reload();
                    })
                    .catch(function (x) {
                      err.textContent = x.message;
                    });
                },
              },
              fld('Title', ti),
              fld('Summary', su),
              fld('Body (plain text; blank line = new paragraph)', bo),
              fld('Status', st),
              err,
              h('button', { class: 'btn' }, 'Save'),
              ' ',
              pid
                ? h(
                    'button',
                    {
                      type: 'button',
                      class: 'btn danger',
                      onclick: function () {
                        confirmBox('Delete this post?', function () {
                          api('/posts/' + pid, { method: 'DELETE' }).then(function () {
                            closeModal();
                            t.reload();
                          });
                        });
                      },
                    },
                    'Delete'
                  )
                : null
            )
          );
        })
        .catch(function (e) {
          toast(e.message, true);
        });
    }
  };

  // Size guides
  O.ROUTES.sizeguides = function () {
    var m = page('Size guides'),
      box = h('div');
    m.appendChild(
      h(
        'p',
        { class: 'mut' },
        'Shown as a “Size guide” button on every product in the category. Plain text, one line per row, e.g. “M — chest 104cm, length 70cm”.'
      )
    );
    m.appendChild(box);
    api('/categories')
      .then(function (r) {
        r.items.forEach(function (c) {
          var ta = h('textarea', { class: 'inp', rows: 5, maxlength: 1200 });
          ta.value = c.size_guide || '';
          box.appendChild(
            h(
              'div',
              { class: 'card' },
              h('h3', null, c.name),
              ta,
              h('br'),
              h(
                'button',
                {
                  class: 'btn sm',
                  onclick: function () {
                    api('/categories/' + c.id, {
                      method: 'PUT',
                      body: { name: c.name, sort: c.sort, size_guide: ta.value },
                    })
                      .then(function () {
                        toast('Saved');
                      })
                      .catch(function (x) {
                        toast(x.message, true);
                      });
                  },
                },
                'Save'
              )
            )
          );
        });
      })
      .catch(function (e) {
        box.appendChild(h('p', { class: 'err' }, e.message));
      });
  };

  // Gift codes
  O.ROUTES.giftcodes = function () {
    var m = page('Gift codes'),
      val = inp('5000', { type: 'number', min: 100 }),
      cnt = inp('1', { type: 'number', min: 1, max: 50 }),
      days = inp('365', { type: 'number', min: 0 }),
      out = h('div');
    m.appendChild(
      h(
        'div',
        { class: 'card' },
        h(
          'p',
          { class: 'mut' },
          'Single-use codes worth a fixed amount. Customers enter them in the coupon box at checkout.'
        ),
        h(
          'div',
          { class: 'g3' },
          fld('Value (₦)', val),
          fld('How many', cnt),
          fld('Valid for (days, 0 = forever)', days)
        ),
        h(
          'button',
          {
            class: 'btn',
            onclick: function () {
              api('/giftcodes', {
                method: 'POST',
                body: {
                  value: Math.round(Number(val.value) * 100),
                  count: parseInt(cnt.value, 10),
                  expires_days: parseInt(days.value, 10) || 0,
                },
              })
                .then(function (r) {
                  clear(out);
                  r.codes.forEach(function (c) {
                    out.appendChild(h('div', null, h('code', null, c)));
                  });
                  toast('Codes created');
                })
                .catch(function (x) {
                  toast(x.message, true);
                });
            },
          },
          'Generate'
        ),
        out
      )
    );
  };

  // Alerts
  O.ROUTES.alerts = function () {
    var m = page('Alerts'),
      box = h('div');
    m.appendChild(
      h(
        'p',
        { class: 'mut' },
        'Suspicious activity and errors. The owner email is also notified (at most once per kind every 30 minutes).'
      )
    );
    m.appendChild(box);
    api('/alerts')
      .then(function (r) {
        box.appendChild(
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'Last 24 hours'),
            r.last24h.length
              ? r.last24h.map(function (x) {
                  return h('div', null, h('b', null, x.kind), ' × ' + x.n);
                })
              : h('span', { class: 'mut' }, 'All quiet.')
          )
        );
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
                h('tr', null, h('th', null, 'When'), h('th', null, 'Kind'), h('th', null, 'Detail'))
              ),
              h(
                'tbody',
                null,
                r.items.map(function (a) {
                  return h(
                    'tr',
                    null,
                    h('td', null, dt(a.at)),
                    h('td', null, h('b', null, a.kind)),
                    h('td', null, a.detail)
                  );
                })
              )
            )
          )
        );
      })
      .catch(function (e) {
        box.appendChild(h('p', { class: 'err' }, e.message));
      });
  };

  // Notifications & policies
  O.ROUTES.policies = function () {
    var m = page('Notifications & policies');
    var T = [
        ['contact_email', 'Store contact email'],
        ['contact_phone', 'Store phone'],
        ['whatsapp', 'WhatsApp number (international, digits only)'],
        ['owner_alert_email', 'Owner alert email (new orders, returns, security alerts)'],
        ['pickup_address', 'Pickup instructions / address'],
      ],
      B = [
        ['notify_owner_orders', 'Email me every new order'],
        ['pickup_enabled', 'Offer store pickup'],
        ['require_verified', 'Require a confirmed email before ordering'],
        ['cart_reminders', 'Send abandoned-cart reminders'],
      ];
    api('/settings').then(function (r) {
      var s = r.settings,
        f = {},
        c = {},
        rw = inp(s.return_window_days, { type: 'number', min: 0, max: 90 });
      m.appendChild(
        h(
          'form',
          {
            onsubmit: function (e) {
              e.preventDefault();
              var body = { return_window_days: parseInt(rw.value, 10) || 0 };
              T.forEach(function (k) {
                body[k[0]] = f[k[0]].value;
              });
              B.forEach(function (k) {
                body[k[0]] = c[k[0]].checked;
              });
              api('/settings', { method: 'PUT', body: body })
                .then(function () {
                  toast('Saved');
                })
                .catch(function (x) {
                  toast(x.message, true);
                });
            },
          },
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'Contact & alerts'),
            T.map(function (k) {
              f[k[0]] = inp(s[k[0]], { maxlength: 200 });
              return fld(k[1], f[k[0]]);
            })
          ),
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'Switches'),
            B.map(function (k) {
              c[k[0]] = h('input', { type: 'checkbox', checked: !!s[k[0]] });
              return h('label', { class: 'fld' }, c[k[0]], ' ' + k[1]);
            }),
            fld('Return window (days after delivery, 0 = no returns)', rw)
          ),
          h('button', { class: 'btn' }, 'Save')
        )
      );
    });
  };

  // Order dialog extras: WhatsApp, invoice, packing slip
  function printDoc(o, slip) {
    var el = document.getElementById('print');
    if (!el) {
      el = h('div', { id: 'print' });
      document.body.appendChild(el);
    }
    clear(el);
    var a = o.address || {};
    el.appendChild(h('h1', null, slip ? 'Packing slip' : 'Invoice'));
    el.appendChild(h('p', null, 'OG Studio · ' + o.code + ' · ' + dt(o.createdAt)));
    el.appendChild(
      h(
        'p',
        null,
        o.name,
        h('br'),
        o.phone,
        h('br'),
        o.shipMethod === 'pickup'
          ? 'Store pickup'
          : [a.line, a.landmark, a.city, a.state].filter(Boolean).join(', ')
      )
    );
    el.appendChild(
      h(
        'table',
        null,
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', null, 'Item'),
            h('th', null, 'Qty'),
            slip ? null : h('th', null, 'Price')
          )
        ),
        h(
          'tbody',
          null,
          o.items.map(function (i) {
            return h(
              'tr',
              null,
              h('td', null, i.name + ' ' + [i.size, i.color].filter(Boolean).join(' · ')),
              h('td', null, i.qty),
              slip ? null : h('td', null, money(i.unit * i.qty))
            );
          })
        )
      )
    );
    if (!slip) {
      el.appendChild(
        h('p', null, 'Subtotal ' + money(o.subtotal) + ' · Shipping ' + money(o.shipping || 0))
      );
      el.appendChild(h('h2', null, 'Total ' + money(o.total)));
      el.appendChild(h('p', null, o.paymentMethod === 'cod' ? 'Pay on delivery' : 'Bank transfer'));
      if (o.note) el.appendChild(h('p', null, 'Note: ' + o.note));
    } else if (o.note) el.appendChild(h('p', null, 'Customer note: ' + o.note));
    el.appendChild(h('p', null, 'Thank you for shopping with OG Studio.'));
    window.print();
  }
  O.orderExtras = function (o) {
    var wa = intl(o.phone),
      msg =
        'Hello ' +
        String(o.name).split(' ')[0] +
        ', this is OG Studio about your order ' +
        o.code +
        '.';
    return h(
      'div',
      { class: 'card' },
      h('h3', null, 'Fulfilment'),
      h(
        'p',
        { class: 'mut' },
        (o.shipMethod === 'pickup' ? 'Store pickup' : 'Delivery') +
          (o.shipEta ? ' · ' + o.shipEta : '')
      ),
      h(
        'button',
        {
          class: 'btn ghost sm',
          onclick: function () {
            printDoc(o, false);
          },
        },
        'Print invoice'
      ),
      ' ',
      h(
        'button',
        {
          class: 'btn ghost sm',
          onclick: function () {
            printDoc(o, true);
          },
        },
        'Print packing slip'
      ),
      ' ',
      /^\d{10,15}$/.test(wa)
        ? h(
            'a',
            {
              class: 'btn ghost sm',
              target: '_blank',
              rel: 'noopener noreferrer',
              href: 'https://wa.me/' + wa + '?text=' + encodeURIComponent(msg),
            },
            'WhatsApp customer'
          )
        : null
    );
  };
  O.userExtras = function (u, id) {
    return h(
      'div',
      { class: 'card' },
      h('h3', null, 'Email & security'),
      h(
        'p',
        null,
        pill(u.email_verified ? 'Email confirmed' : 'Email not confirmed', !!u.email_verified),
        ' ',
        pill(u.totp_enabled ? '2FA on' : '2FA off', !!u.totp_enabled)
      ),
      u.locked_until > Date.now()
        ? h(
            'p',
            null,
            pill('Locked until ' + dt(u.locked_until), false),
            ' ',
            h(
              'button',
              {
                class: 'btn ghost sm',
                onclick: function () {
                  api('/users/' + id + '/unlock', { method: 'POST' })
                    .then(function () {
                      toast('Account unlocked');
                      closeModal();
                    })
                    .catch(function (x) {
                      toast(x.message, true);
                    });
                },
              },
              'Unlock now'
            )
          )
        : null,
      u.totp_enabled
        ? h(
            'button',
            {
              class: 'btn ghost sm',
              onclick: function () {
                confirmBox(
                  'Only do this after you have confirmed it really is this customer (for example by phone). Their 2FA will be switched off and they will be signed out everywhere.',
                  function () {
                    api('/users/' + id + '/reset-2fa', { method: 'POST' })
                      .then(function () {
                        toast('2FA turned off for this customer');
                        closeModal();
                      })
                      .catch(function (x) {
                        toast(x.message, true);
                      });
                  },
                  'Turn off their 2FA'
                );
              },
            },
            'Lost phone: reset 2FA'
          )
        : null,
      ' ',
      u.email_verified
        ? null
        : h(
            'button',
            {
              class: 'btn ghost sm',
              onclick: function () {
                api('/users/' + id + '/verify', { method: 'POST' })
                  .then(function () {
                    toast('Marked as confirmed');
                    closeModal();
                  })
                  .catch(function (x) {
                    toast(x.message, true);
                  });
              },
            },
            'Mark as confirmed'
          )
    );
  };
})();
