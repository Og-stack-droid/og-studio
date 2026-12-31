/* Shop views B: cart, checkout, tracking, account, auth, help, command palette */
(function () {
  'use strict';
  var OG = window.OG,
    h = OG.h;
  var opts = { coupon: '', usePoints: false };
  var STATES = [
    'Abia',
    'Adamawa',
    'Akwa Ibom',
    'Anambra',
    'Bauchi',
    'Bayelsa',
    'Benue',
    'Borno',
    'Cross River',
    'Delta',
    'Ebonyi',
    'Edo',
    'Ekiti',
    'Enugu',
    'FCT Abuja',
    'Gombe',
    'Imo',
    'Jigawa',
    'Kaduna',
    'Kano',
    'Katsina',
    'Kebbi',
    'Kogi',
    'Kwara',
    'Lagos',
    'Nasarawa',
    'Niger',
    'Ogun',
    'Ondo',
    'Osun',
    'Oyo',
    'Plateau',
    'Rivers',
    'Sokoto',
    'Taraba',
    'Yobe',
    'Zamfara',
  ];
  var safeNext = function (n) {
    return typeof n === 'string' &&
      /^\/shop(\/[A-Za-z0-9\-_/?=&%.]*)?$/.test(n) &&
      n.indexOf('//') < 0
      ? n.slice(5) || '/'
      : '/';
  };
  var STATUS = {
    pending: 'Pending',
    confirmed: 'Confirmed',
    processing: 'Preparing',
    shipped: 'On the way',
    delivered: 'Delivered',
    cancelled: 'Cancelled',
    returned: 'Returned',
  };

  // Cart lines + totals
  function lineView(l, editable, onChange) {
    var q = h('b', null, l.qty);
    return h(
      'div',
      { class: 'line' },
      h(
        'a',
        { href: '/shop/product/' + l.slug, 'data-link': '' },
        h('img', { src: l.image, alt: l.name, width: 96, height: 120 })
      ),
      h(
        'div',
        null,
        h('div', { class: 't' }, l.name),
        h('div', { class: 'm' }, OG.label(l)),
        editable
          ? h(
              'div',
              { class: 'qty' },
              h(
                'button',
                {
                  'aria-label': 'Decrease',
                  onclick: function () {
                    OG.setQty(l.variantId, l.qty - 1);
                    onChange();
                  },
                },
                '−'
              ),
              q,
              h(
                'button',
                {
                  'aria-label': 'Increase',
                  disabled: l.qty >= Math.min(10, l.stock || 10),
                  onclick: function () {
                    OG.setQty(l.variantId, l.qty + 1);
                    onChange();
                  },
                },
                '+'
              )
            )
          : h('span', { class: 'muted' }, 'Qty ' + l.qty),
        l.problem === 'limited'
          ? h('div', { class: 'warn' }, 'Only ' + l.qty + ' available — quantity adjusted')
          : null
      ),
      h(
        'div',
        { class: 'price' },
        l.original > l.unit ? h('s', null, OG.money(l.original * l.qty)) : null,
        h('div', null, OG.money(l.line)),
        editable
          ? h(
              'button',
              {
                class: 'link muted',
                onclick: function () {
                  OG.setQty(l.variantId, 0);
                  onChange();
                },
              },
              'Remove'
            )
          : null
      )
    );
  }
  function totals(p, withBtn) {
    var rows = [['Subtotal', OG.money(p.subtotal)]];
    if (p.discount) rows.push(['Code ' + p.couponCode, '−' + OG.money(p.discount)]);
    if (p.pointsDiscount)
      rows.push(['Points (' + p.pointsUsed + ')', '−' + OG.money(p.pointsDiscount)]);
    rows.push(['Delivery', p.shipping ? OG.money(p.shipping) : 'Free']);
    var box = h('div');
    rows.forEach(function (r) {
      box.appendChild(h('div', { class: 'r' }, h('span', null, r[0]), h('span', null, r[1])));
    });
    box.appendChild(
      h('div', { class: 'r tot' }, h('span', null, 'Total'), h('span', null, OG.money(p.total)))
    );
    return box;
  }
  function freeShip(p) {
    var t = OG.cfg.free_shipping_over;
    if (!t) return null;
    var got = Math.min(100, Math.round((1 - p.freeShippingRemaining / t) * 100));
    var bar = h('div', { class: 'prog' }, h('i'));
    bar.firstChild.style.width = got + '%';
    return h(
      'div',
      null,
      h(
        'div',
        { class: 'muted' },
        p.freeShippingRemaining
          ? 'Add ' + OG.money(p.freeShippingRemaining) + ' for free delivery'
          : 'You unlocked free delivery ✓'
      ),
      bar
    );
  }

  // Drawer
  OG.openDrawer = function () {
    var body = h('div', { class: 'body' }),
      foot = h('footer');
    var panel = h(
      'div',
      { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Shopping bag' },
      h(
        'header',
        null,
        h('h3', { class: 'h3' }, 'Your bag'),
        h('button', { class: 'ib', 'aria-label': 'Close', onclick: OG.closeAll }, OG.icon('close'))
      ),
      body,
      foot
    );
    OG.openOverlay('drawer', panel);
    function draw() {
      OG.clear(body);
      OG.clear(foot);
      if (!OG.cart.length) {
        body.appendChild(
          h(
            'div',
            { class: 'empty' },
            h('h3', null, 'Bag is empty'),
            h('p', null, 'Nothing here yet.'),
            h('br'),
            OG.link('/products', 'btn', 'Start shopping')
          )
        );
        return;
      }
      body.appendChild(h('div', { class: 'skeleton' }));
      body.firstChild.style.aspectRatio = '3/1';
      OG.price({ coupon: opts.coupon })
        .then(function (p) {
          OG.clear(body);
          if (!p.lines.length) return draw();
          body.appendChild(h('div', null, freeShip(p)));
          body.firstChild.style.paddingTop = '16px';
          p.lines.forEach(function (l) {
            body.appendChild(lineView(l, true, draw));
          });
          foot.appendChild(
            h(
              'div',
              { class: 'r' },
              h('span', null, 'Subtotal'),
              h('b', null, OG.money(p.subtotal))
            )
          );
          foot.firstChild.style.cssText =
            'display:flex;justify-content:space-between;margin-bottom:12px';
          foot.appendChild(
            h(
              'div',
              { class: 'row' },
              OG.link('/cart', 'btn ghost', 'View bag'),
              OG.link('/checkout', 'btn', 'Checkout')
            )
          );
        })
        .catch(function (e) {
          OG.clear(body);
          body.appendChild(h('p', { class: 'err' }, e.message));
        });
    }
    draw();
  };

  // Cart page
  OG.route('/cart', function () {
    var root = h('div', { class: 'wrap' }),
      left = h('div'),
      right = h('div');
    root.appendChild(h('div', null, h('h1', { class: 'h1' }, 'Your bag')));
    root.firstChild.style.paddingTop = '36px';
    root.appendChild(h('div', { class: 'two' }, left, right));
    function draw() {
      OG.clear(left);
      OG.clear(right);
      if (!OG.cart.length) {
        left.appendChild(
          h(
            'div',
            { class: 'empty' },
            h('h3', null, 'Bag is empty'),
            h('p', null, 'Add something you love.'),
            h('br'),
            OG.link('/products', 'btn', 'Browse the store')
          )
        );
        return;
      }
      OG.price({ coupon: opts.coupon, usePoints: opts.usePoints })
        .then(function (p) {
          OG.clear(left);
          OG.clear(right);
          if (!p.lines.length) return draw();
          left.appendChild(freeShip(p));
          p.lines.forEach(function (l) {
            left.appendChild(lineView(l, true, draw));
          });
          var code = h('input', {
              class: 'inp',
              placeholder: 'Discount code',
              value: opts.coupon,
              maxlength: 40,
              'aria-label': 'Discount code',
            }),
            cerr = h(
              'div',
              { class: p.couponError ? 'err' : 'muted' },
              p.couponError || (p.couponCode ? 'Code applied ✓' : '')
            );
          var sum = h(
            'div',
            { class: 'sum' },
            h('h3', { class: 'h3' }, 'Summary'),
            totals(p),
            h('br'),
            h(
              'form',
              {
                class: 'row',
                onsubmit: function (e) {
                  e.preventDefault();
                  opts.coupon = code.value.trim();
                  draw();
                },
              },
              code,
              h('button', { class: 'btn ghost' }, 'Apply')
            ),
            cerr
          );
          sum.querySelector('form').lastChild.style.flex = '0 0 auto';
          if (OG.user && OG.cfg.points_enabled && OG.user.points > 0)
            sum.appendChild(
              h(
                'label',
                { class: 'pay' },
                h('input', {
                  type: 'checkbox',
                  checked: opts.usePoints,
                  onchange: function (e) {
                    opts.usePoints = e.target.checked;
                    draw();
                  },
                }),
                h(
                  'span',
                  null,
                  'Use my points (' +
                    OG.user.points +
                    ' available, up to ' +
                    p.maxPoints +
                    ' on this order)'
                )
              )
            );
          else if (!OG.user && OG.cfg.points_enabled)
            sum.appendChild(
              h(
                'p',
                { class: 'muted' },
                OG.link('/login?next=%2Fshop%2Fcart', 'link', 'Sign in'),
                ' to earn ' + Math.floor(p.total / 10000) + ' points on this order.'
              )
            );
          sum.appendChild(h('br'));
          sum.appendChild(OG.link('/checkout', 'btn block', 'Checkout'));
          right.appendChild(sum);
        })
        .catch(function (e) {
          OG.clear(left);
          left.appendChild(OG.errorView(e));
        });
    }
    draw();
    return root;
  });

  // Checkout
  OG.route('/checkout', function () {
    if (!OG.cart.length) return (OG.go('/cart', true), null);
    var u = OG.user || {},
      a = u.address || {},
      root = h('div', { class: 'wrap' }),
      left = h('form', { novalidate: true }),
      right = h('div'),
      pay = OG.cfg && OG.cfg.bank_enabled ? 'bank' : 'cod',
      ship = 'delivery',
      shipBox = h('div'),
      addrBox = h('div'),
      errBox = h('div', { class: 'err', role: 'alert' });
    var f = {
      email: h('input', {
        class: 'inp',
        type: 'email',
        autocomplete: 'email',
        value: u.email || '',
        maxlength: 254,
        required: true,
      }),
      name: h('input', {
        class: 'inp',
        autocomplete: 'name',
        value: u.name || '',
        maxlength: 80,
        required: true,
      }),
      phone: h('input', {
        class: 'inp',
        type: 'tel',
        autocomplete: 'tel',
        value: u.phone || '',
        maxlength: 20,
        required: true,
      }),
      line: h('input', {
        class: 'inp',
        autocomplete: 'street-address',
        value: a.line || '',
        maxlength: 160,
        required: true,
      }),
      city: h('input', {
        class: 'inp',
        autocomplete: 'address-level2',
        value: a.city || '',
        maxlength: 60,
        required: true,
      }),
      state: h(
        'select',
        { class: 'inp', autocomplete: 'address-level1' },
        h('option', { value: '' }, 'Select state'),
        STATES.map(function (s) {
          return h('option', { value: s, selected: s === a.state }, s);
        })
      ),
      landmark: h('input', { class: 'inp', value: a.landmark || '', maxlength: 100 }),
      note: h('textarea', {
        class: 'inp',
        maxlength: 300,
        placeholder: 'Delivery instructions (optional)',
      }),
    };
    function payOpt(v, t, d) {
      var r = h('input', {
        type: 'radio',
        name: 'pay',
        value: v,
        checked: v === pay,
        onchange: function () {
          pay = v;
          Array.prototype.forEach.call(left.querySelectorAll('.pay'), function (x) {
            x.classList.toggle('on', x.firstChild.value === pay);
          });
        },
      });
      return h(
        'label',
        { class: 'pay' + (v === pay ? ' on' : '') },
        r,
        h('span', null, h('b', null, t), h('br'), h('span', { class: 'muted' }, d))
      );
    }
    left.appendChild(h('h3', { class: 'h3' }, 'Contact'));
    left.appendChild(h('br'));
    left.appendChild(OG.field('Email', f.email));
    left.appendChild(
      h('div', { class: 'grid2' }, OG.field('Full name', f.name), OG.field('Phone', f.phone))
    );
    left.appendChild(h('br'));
    left.appendChild(h('h3', { class: 'h3' }, 'Delivery'));
    left.appendChild(h('br'));
    left.appendChild(shipBox);
    addrBox.appendChild(OG.field('Street address', f.line));
    addrBox.appendChild(
      h('div', { class: 'grid2' }, OG.field('City', f.city), OG.field('State', f.state))
    );
    addrBox.appendChild(OG.field('Landmark (optional)', f.landmark));
    left.appendChild(addrBox);
    left.appendChild(OG.field('Note', f.note));
    OG.api('/shipping')
      .then(function (z) {
        if (!z.pickup) return;
        function opt(v, t, d) {
          var r = h('input', {
            type: 'radio',
            name: 'ship',
            value: v,
            checked: v === ship,
            onchange: function () {
              ship = v;
              addrBox.hidden = v === 'pickup';
              Array.prototype.forEach.call(shipBox.querySelectorAll('.pay'), function (x) {
                x.classList.toggle('on', x.firstChild.value === ship);
              });
              keep();
              reprice();
            },
          });
          return h(
            'label',
            { class: 'pay' + (v === ship ? ' on' : '') },
            r,
            h('span', null, h('b', null, t), h('br'), h('span', { class: 'muted' }, d))
          );
        }
        shipBox.appendChild(
          opt('delivery', 'Delivery to my address', 'Fee and arrival time depend on your state.')
        );
        shipBox.appendChild(opt('pickup', 'Pick up from the studio', z.pickupAddress));
        shipBox.appendChild(h('br'));
      })
      .catch(function () {});
    left.appendChild(h('br'));
    left.appendChild(h('h3', { class: 'h3' }, 'Payment'));
    left.appendChild(h('br'));
    if (OG.cfg && OG.cfg.bank_enabled)
      left.appendChild(
        payOpt(
          'bank',
          'Pay with your bank',
          'You are taken to a secure page to transfer from any Nigerian bank (including microfinance banks), by USSD or card.'
        )
      );
    left.appendChild(
      payOpt('cod', 'Pay on delivery', 'Pay cash or transfer to the rider when your order arrives.')
    );
    left.appendChild(
      payOpt('transfer', 'Bank transfer', 'We show you our account details after checkout.')
    );
    var DRAFT = 'og_checkout_draft',
      IDEM = 'og_idem',
      saved = OG.ls.get(DRAFT, null) || {};
    ['name', 'phone', 'line', 'city', 'landmark', 'note'].forEach(function (k) {
      if (saved[k]) f[k].value = saved[k];
    });
    if (saved.state) f.state.value = saved.state;
    if (saved.ship === 'pickup') {
      ship = 'pickup';
      addrBox.hidden = true;
      setTimeout(function () {
        var r = left.querySelector('input[value=pickup]');
        if (r) {
          r.checked = true;
          r.dispatchEvent(new Event('change'));
        }
      }, 400);
    }
    if (saved.pay === 'transfer') {
      pay = 'transfer';
      setTimeout(function () {
        var r = left.querySelector('input[value=transfer]');
        if (r) {
          r.checked = true;
          r.dispatchEvent(new Event('change'));
        }
      }, 0);
    }
    function keep() {
      OG.ls.set(DRAFT, {
        name: f.name.value,
        phone: f.phone.value,
        line: f.line.value,
        city: f.city.value,
        landmark: f.landmark.value,
        note: f.note.value,
        state: f.state.value,
        pay: pay,
        ship: ship,
      });
    }
    left.addEventListener('input', keep);
    left.addEventListener('change', keep);
    function mk() {
      var k = (
        window.crypto && crypto.randomUUID
          ? crypto.randomUUID()
          : String(Date.now()) + Math.random().toString(36).slice(2)
      ).replace(/[^A-Za-z0-9_-]/g, '');
      OG.ls.set(IDEM, k);
      return k;
    }
    var idem = OG.ls.get(IDEM, null) || mk();
    var sending = false;
    var submit = h('button', { class: 'btn block', type: 'submit' }, 'Place order');
    left.appendChild(errBox);
    left.appendChild(h('br'));
    left.appendChild(submit);
    root.appendChild(h('div', null, h('h1', { class: 'h1' }, 'Checkout')));
    root.firstChild.style.paddingTop = '36px';
    root.appendChild(h('div', { class: 'two' }, left, right));
    function reprice() {
      OG.price({
        coupon: opts.coupon,
        usePoints: opts.usePoints,
        state: f.state.value,
        shipMethod: ship,
      })
        .then(function (p) {
          OG.clear(right);
          var s = h('div', { class: 'sum' }, h('h3', { class: 'h3' }, 'Order summary'));
          p.lines.forEach(function (l) {
            s.appendChild(
              h(
                'div',
                { class: 'r' },
                h('span', null, l.name + ' · ' + OG.label(l) + ' × ' + l.qty),
                h('span', null, OG.money(l.line))
              )
            );
          });
          s.appendChild(h('br'));
          s.appendChild(totals(p));
          s.appendChild(
            h(
              'p',
              { class: 'muted' },
              (p.shipMethod === 'pickup' ? 'Pickup: ' : 'Arrives in about ') +
                p.shipEta +
                (p.shipMethod === 'pickup' || p.shipState ? '' : '')
            )
          );
          if (p.pointsEarned)
            s.appendChild(
              h('p', { class: 'muted' }, 'You will earn ' + p.pointsEarned + ' points on delivery.')
            );
          right.appendChild(s);
        })
        .catch(function (e) {
          OG.clear(right);
          right.appendChild(h('p', { class: 'err' }, e.message));
        });
    }
    f.state.addEventListener('change', reprice);
    reprice();
    left.addEventListener('submit', function (e) {
      e.preventDefault();
      errBox.textContent = '';
      if (sending) return;
      var need =
        ship === 'pickup' ? ['email', 'name', 'phone'] : ['email', 'name', 'phone', 'line', 'city'];
      for (var i = 0; i < need.length; i++)
        if (!f[need[i]].value.trim()) {
          errBox.textContent = 'Please complete all required fields.';
          f[need[i]].focus();
          return;
        }
      if (ship !== 'pickup' && !f.state.value) {
        errBox.textContent = 'Please choose your state.';
        return;
      }
      OG.busy(submit, true);
      sending = true;
      keep();
      OG.api('/orders', {
        method: 'POST',
        body: {
          idem: idem,
          items: OG.cart.map(function (i) {
            return { variantId: i.variantId, qty: i.qty };
          }),
          coupon: opts.coupon,
          usePoints: opts.usePoints,
          email: f.email.value,
          name: f.name.value,
          phone: f.phone.value,
          paymentMethod: pay,
          shipMethod: ship,
          note: f.note.value,
          address:
            ship === 'pickup'
              ? {}
              : {
                  line: f.line.value,
                  city: f.city.value,
                  state: f.state.value,
                  landmark: f.landmark.value,
                },
        },
      })
        .then(function (r) {
          sending = false;
          OG.lastOrder = r.order;
          OG.ls.set('og_last_order', r.order);
          OG.ls.set(IDEM, null);
          // Online payment still to come: keep the bag until the money has really arrived.
          if (r.order.paymentMethod === 'bank' && r.order.paymentStatus === 'unpaid') {
            OG.holdCartUntilPaid(r.order.code);
          } else {
            OG.ls.set(DRAFT, null);
            OG.clearCart();
          }
          opts.coupon = '';
          opts.usePoints = false;
          if (OG.user)
            OG.api('/me').then(function (m) {
              if (m.user) OG.setUser(m.user, m.csrf);
            });
          if (r.order.paymentMethod === 'bank' && r.order.paymentStatus === 'unpaid') {
            OG.api('/orders/' + encodeURIComponent(r.order.code) + '/pay', {
              method: 'POST',
              body: {},
            })
              .then(function (p) {
                if (p.url) window.location.href = p.url;
                else OG.go('/confirmation');
              })
              .catch(function (pe) {
                OG.payError = pe.message;
                OG.go('/confirmation');
              });
            return;
          }
          OG.go('/confirmation');
        })
        .catch(function (er) {
          sending = false;
          OG.busy(submit, false);
          if (er.status && er.status !== 401) {
            idem = mk();
          }
          errBox.textContent = er.message;
          if (er.status === 409) OG.price({ coupon: opts.coupon }).catch(function () {});
        });
    });
    return root;
  });

  function timeline(o) {
    return h(
      'ul',
      { class: 'tl' },
      o.events
        .slice()
        .reverse()
        .map(function (e) {
          return h(
            'li',
            null,
            h('b', null, STATUS[e.status] || e.status),
            e.note ? ' — ' + e.note : '',
            h('small', null, OG.date(e.at))
          );
        })
    );
  }
  function bankBox(o) {
    return o.bank
      ? h(
          'div',
          { class: 'bank' },
          h('p', { class: 'muted' }, 'Transfer exactly ' + OG.money(o.total) + ' to:'),
          h('br'),
          h(
            'dl',
            null,
            h('dt', null, 'Bank'),
            h('dd', null, o.bank.bank),
            h('dt', null, 'Account name'),
            h('dd', null, o.bank.accountName),
            h('dt', null, 'Account number'),
            h('dd', null, o.bank.accountNumber),
            h('dt', null, 'Payment reference'),
            h('dd', null, o.bank.reference)
          )
        )
      : null;
  }
  function cardBox(o, q, heads) {
    var box = h('div');
    if (o.paymentMethod !== 'bank') return box;
    function draw(cur) {
      OG.clear(box);
      if (heads) {
        var done = cur.paymentStatus === 'paid';
        heads.eyebrow.textContent = done
          ? 'Payment received'
          : cur.status === 'cancelled'
            ? 'Order cancelled'
            : q.get('paid')
              ? 'Confirming payment'
              : 'Payment needed';
        heads.title.textContent = done
          ? 'Thank you.'
          : q.get('paid')
            ? 'One moment…'
            : 'Almost there.';
      }
      if (cur.paymentStatus === 'paid') {
        OG.cartPaid(cur.code);
        box.appendChild(h('p', { class: 'ok' }, 'Payment received. Thank you!'));
      } else if (cur.status === 'cancelled') {
        box.appendChild(h('p', { class: 'err' }, 'This order was cancelled.'));
      } else {
        box.appendChild(
          h(
            'p',
            { class: 'muted' },
            q.get('paid')
              ? 'Confirming your payment…'
              : 'Your order is held for 2 hours while you pay.'
          )
        );
        if (!q.get('paid'))
          box.appendChild(
            h(
              'button',
              {
                class: 'btn block',
                type: 'button',
                onclick: function (e) {
                  OG.busy(e.currentTarget, true);
                  OG.api('/orders/' + encodeURIComponent(cur.code) + '/pay', {
                    method: 'POST',
                    body: {},
                  })
                    .then(function (p) {
                      if (p.url) window.location.href = p.url;
                      else OG.render();
                    })
                    .catch(function (er) {
                      OG.busy(e.currentTarget, false);
                      OG.toast(er.message, true);
                    });
                },
              },
              'Pay now with your bank'
            )
          );
      }
    }
    draw(o);
    if (OG.payError) {
      box.appendChild(h('p', { class: 'err', role: 'alert' }, OG.payError));
      OG.payError = '';
    }
    if (q.get('paid') && OG.user) {
      var tries = 0;
      (function poll() {
        OG.api('/orders/' + encodeURIComponent(o.code) + '/confirm-payment', {
          method: 'POST',
          body: {},
        })
          .then(function () {
            return OG.api('/me/orders');
          })
          .then(function (r) {
            var cur = (r.items || []).filter(function (x) {
              return x.code === o.code;
            })[0];
            if (cur) draw(cur);
            if (cur && cur.paymentStatus !== 'paid' && ++tries < 12) setTimeout(poll, 2500);
          })
          .catch(function () {});
      })();
    }
    return box;
  }
  OG.route('/confirmation', function (_, q) {
    var o = OG.lastOrder || OG.ls.get('og_last_order', null);
    if (!o) return (OG.go('/', true), null);
    var online = o.paymentMethod === 'bank';
    var eyebrow = h('div', { class: 'eyebrow' }, 'Order confirmed'),
      title = h('h1', null, 'Thank you.');
    return h(
      'div',
      { class: 'wrap' },
      h(
        'div',
        { class: 'auth' },
        eyebrow,
        title,
        h('p', { class: 'muted' }, 'Your order code is'),
        h('div', { class: 'pts' }, o.code),
        h(
          'p',
          { class: 'muted' },
          'We sent the details to ' + o.email + '. Keep this code to track your order.'
        ),
        bankBox(o),
        cardBox(o, q, online ? { eyebrow: eyebrow, title: title } : null),
        h(
          'div',
          { class: 'row' },
          OG.link('/track?code=' + o.code, 'btn ghost', 'Track order'),
          OG.link('/products', 'btn', 'Keep shopping')
        )
      )
    );
  });

  // Track
  OG.route('/track', function (_, q) {
    var code = h('input', {
        class: 'inp',
        placeholder: 'OG-XXXXXXXX',
        value: q.get('code') || '',
        maxlength: 20,
        autocapitalize: 'characters',
      }),
      email = h('input', {
        class: 'inp',
        type: 'email',
        value: OG.user ? OG.user.email : '',
        maxlength: 254,
      }),
      err = h('div', { class: 'err' }),
      out = h('div'),
      iv = null;
    var btn = h('button', { class: 'btn block' }, 'Track');
    function run() {
      err.textContent = '';
      OG.busy(btn, true);
      OG.api('/orders/track', { method: 'POST', body: { code: code.value, email: email.value } })
        .then(function (r) {
          show(r.order);
        })
        .catch(function (e) {
          OG.clear(out);
          err.textContent = e.message;
        })
        .then(function () {
          OG.busy(btn, false);
        });
    }
    function show(o) {
      OG.clear(out);
      out.appendChild(
        h(
          'div',
          { class: 'card' },
          h('span', { class: 'status' }, STATUS[o.status]),
          h('h3', { class: 'h2' }, o.code),
          h(
            'p',
            { class: 'muted' },
            'Placed ' +
              OG.date(o.createdAt) +
              ' · ' +
              OG.money(o.total) +
              ' · ' +
              (o.paymentMethod === 'cod'
                ? 'Pay on delivery'
                : o.paymentMethod === 'bank'
                  ? 'Bank (online)'
                  : 'Bank transfer') +
              ' (' +
              o.paymentStatus +
              ')'
          ),
          timeline(o),
          bankBox(o),
          o.items.map(function (i) {
            return h('div', { class: 'r' }, i.name + ' (' + OG.label(i) + ') × ' + i.qty);
          }),
          o.status === 'pending'
            ? h(
                'div',
                null,
                h('br'),
                h(
                  'button',
                  {
                    class: 'btn ghost sm',
                    onclick: function () {
                      if (confirm('Cancel this order?'))
                        OG.api('/orders/cancel', {
                          method: 'POST',
                          body: { code: o.code, email: email.value },
                        })
                          .then(function (r) {
                            show(r.order);
                            OG.toast('Order cancelled');
                          })
                          .catch(function (e) {
                            OG.toast(e.message, true);
                          });
                    },
                  },
                  'Cancel order'
                )
              )
            : null
        )
      );
      clearInterval(iv);
      if (['delivered', 'cancelled', 'returned'].indexOf(o.status) < 0)
        iv = setInterval(function () {
          if (!out.isConnected) return clearInterval(iv);
          OG.api('/orders/track', {
            method: 'POST',
            body: { code: code.value, email: email.value },
          })
            .then(function (r) {
              if (r.order.status !== o.status) show(r.order);
            })
            .catch(function () {});
        }, 20000);
    }
    btn.addEventListener('click', run);
    var form = h(
      'form',
      {
        class: 'auth',
        onsubmit: function (e) {
          e.preventDefault();
          run();
        },
      },
      h('h1', null, 'Track order'),
      OG.field('Order code', code),
      OG.field('Email used at checkout', email),
      err,
      btn,
      h('br'),
      h('br'),
      out
    );
    if (q.get('code') && email.value) run();
    return h('div', { class: 'wrap' }, form);
  });

  // Auth
  // Builds one account form. The page it returns also carries .form, .btn and .err so a caller can lock it.
  function authPage(title, fields, submitLabel, onSubmit, footer) {
    var err = h('div', { class: 'err', role: 'alert' }),
      btn = h('button', { class: 'btn block', type: 'submit' }, submitLabel);
    var form = h(
      'form',
      {
        class: 'auth',
        novalidate: true,
        onsubmit: function (e) {
          e.preventDefault();
          if (page.hold) return;
          err.textContent = '';
          OG.busy(btn, true);
          Promise.resolve(onSubmit())
            .catch(function (x) {
              err.textContent = x.message;
            })
            .then(function () {
              OG.busy(btn, false);
              if (page.hold) btn.disabled = true;
            });
        },
      },
      h('h1', null, title),
      fields,
      err,
      btn,
      h('br'),
      h('br'),
      footer
    );
    var page = h('div', { class: 'wrap' }, form);
    page.form = form;
    page.btn = btn;
    page.err = err;
    return page;
  }
  function afterAuth(r, next) {
    OG.setUser(r.user, r.csrf);
    // A new account (or an old one that never confirmed) has to type the verification code first.
    if (!r.user.emailVerified) {
      OG.toast('We sent you a 6-digit verification code');
      OG.go(
        '/verify' + (next && next !== '/' ? '?next=' + encodeURIComponent('/shop' + next) : ''),
        true
      );
      return;
    }
    OG.restoreCart && OG.restoreCart();
    OG.loadWish().then(function () {
      OG.ui.header();
    });
    OG.toast('Welcome, ' + r.user.name.split(' ')[0]);
    OG.go(next || '/', true);
  }

  // Six digits only, and a bigger, spaced-out box for them.
  function codeBox(onFull) {
    var box = h('input', {
      class: 'inp code-input',
      inputmode: 'numeric',
      autocomplete: 'one-time-code',
      maxlength: 6,
      placeholder: '000000',
      'aria-label': '6-digit code',
    });
    box.addEventListener('input', function () {
      box.value = box.value.replace(/\D/g, '').slice(0, 6);
      if (box.value.length === 6 && onFull) onFull();
    });
    return box;
  }

  // "Send a new code" link that waits a minute between sends.
  function resendLink(send) {
    var left = 60,
      timer;
    var btn = h('button', { class: 'link', type: 'button' }, '');
    function paint() {
      btn.disabled = left > 0;
      btn.textContent = left > 0 ? 'Send a new code in ' + left + 's' : 'Send me a new code';
    }
    function tick() {
      if (!btn.isConnected) return clearInterval(timer);
      if (left > 0) left--;
      paint();
      if (left <= 0) clearInterval(timer);
    }
    btn.onclick = function () {
      btn.disabled = true;
      send()
        .then(function () {
          OG.toast('A new code is on its way');
          left = 60;
          paint();
          clearInterval(timer);
          timer = setInterval(tick, 1000);
        })
        .catch(function (e) {
          OG.toast(e.message, true);
          left = (e.data && e.data.retryAfter) || 0;
          paint();
          clearInterval(timer);
          timer = setInterval(tick, 1000);
        });
    };
    paint();
    timer = setInterval(tick, 1000);
    return btn;
  }

  // 83 -> "01:23", 90000 -> "1 day 01:00:00"
  function clock(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000)),
      d = Math.floor(s / 86400);
    var pad = function (n) {
      return (n < 10 ? '0' : '') + n;
    };
    s %= 86400;
    var hh = Math.floor(s / 3600),
      mm = Math.floor((s % 3600) / 60),
      ss = s % 60;
    return (
      (d ? d + (d === 1 ? ' day ' : ' days ') : '') +
      (d || hh ? pad(hh) + ':' : '') +
      pad(mm) +
      ':' +
      pad(ss)
    );
  }

  OG.route('/login', function (_, q) {
    if (OG.user) return (OG.go('/account', true), null);
    var em = h('input', {
        class: 'inp',
        type: 'text',
        autocomplete: 'username',
        maxlength: 254,
        placeholder: 'Email or phone number',
      }),
      pw = h('input', {
        class: 'inp',
        type: 'password',
        autocomplete: 'current-password',
        maxlength: 128,
      });
    var code = h('input', {
        class: 'inp',
        autocomplete: 'one-time-code',
        maxlength: 12,
        placeholder: '123456',
      }),
      codeF = OG.field('Authenticator code, or a recovery code if you lost your phone', code);
    codeF.hidden = true;

    // The lock panel replaces the password box while an account is locked. The server is what really
    // enforces the lock; this just stops people typing into a box that cannot work.
    var lockBox = h('div', { class: 'lockbox', role: 'status' }),
      lockClock = h('div', { class: 'lock-clock' }),
      lockNote = h('p', { class: 'muted' }),
      resetLink = h('p', null, OG.link('/forgot', 'link', 'Reset it now with an email code')),
      pwField = OG.field('Password', pw);
    lockBox.hidden = true;
    lockBox.appendChild(h('b', null, 'This account is locked'));
    lockBox.appendChild(lockClock);
    lockBox.appendChild(lockNote);
    lockBox.appendChild(resetLink);

    var page;
    var timer = null,
      until = 0;
    function locks() {
      return OG.ls.get('og_locks', {}) || {};
    }
    function remember(email, ts) {
      var all = locks(),
        now = Date.now();
      Object.keys(all).forEach(function (k) {
        if (all[k] <= now) delete all[k];
      });
      if (ts) all[email.toLowerCase()] = ts;
      OG.ls.set('og_locks', all);
    }
    function unlock() {
      clearInterval(timer);
      timer = null;
      until = 0;
      page.hold = false;
      lockBox.hidden = true;
      pwField.hidden = false;
      pw.disabled = false;
      page.btn.disabled = false;
    }
    function lock(ts, message) {
      until = ts;
      page.hold = true;
      pw.value = '';
      pw.disabled = true;
      pwField.hidden = true;
      page.btn.disabled = true;
      lockBox.hidden = false;
      lockNote.textContent =
        ts - Date.now() > 86400e3
          ? 'Too many wrong passwords. You can wait, or unlock it now with a code we email you.'
          : 'Too many wrong passwords. You can try again when the time is up.';
      if (message) page.err.textContent = '';
      clearInterval(timer);
      function tick() {
        var left = until - Date.now();
        if (!lockBox.isConnected) return clearInterval(timer);
        if (left <= 0) return unlock();
        lockClock.textContent = clock(left);
      }
      tick();
      timer = setInterval(tick, 1000);
    }
    // Typing a different email or phone unlocks the box for that identifier.
    function sync() {
      var ts = locks()[em.value.trim().toLowerCase()] || 0;
      if (ts > Date.now()) lock(ts);
      else if (until) unlock();
    }
    em.addEventListener('input', sync);
    em.addEventListener('change', sync);

    page = authPage(
      'Sign in',
      [
        h('p', { class: 'muted' }, 'Sign in to start shopping at OG Studio.'),
        h('br'),
        OG.field('Email or phone', em),
        pwField,
        lockBox,
        codeF,
      ],
      'Sign in',
      function () {
        return OG.api('/auth/login', {
          method: 'POST',
          body: { email: em.value, password: pw.value, code: code.value },
        })
          .then(function (r) {
            if (r.needs2fa) {
              codeF.hidden = false;
              code.focus();
              throw new Error('Enter the 6-digit code from your authenticator app.');
            }
            remember(em.value, 0);
            afterAuth(r, safeNext(q.get('next')));
          })
          .catch(function (e) {
            if (e.status === 429 && e.data && e.data.error === 'locked' && e.data.retryAfter) {
              var ts = Date.now() + e.data.retryAfter * 1000;
              remember(em.value, ts);
              lock(ts, true);
              e.message = '';
            }
            throw e;
          });
      },
      h(
        'p',
        { class: 'muted' },
        OG.link('/forgot', 'link', 'Forgot password?'),
        ' · New here? ',
        OG.link(
          '/register' + (q.get('next') ? '?next=' + encodeURIComponent(q.get('next')) : ''),
          'link',
          'Create account'
        )
      )
    );
    return page;
  });
  OG.route('/register', function (_, q) {
    var f = {
      name: h('input', { class: 'inp', autocomplete: 'name', maxlength: 60 }),
      email: h('input', { class: 'inp', type: 'email', autocomplete: 'email', maxlength: 254 }),
      phone: h('input', {
        class: 'inp',
        type: 'tel',
        autocomplete: 'tel',
        maxlength: 20,
        required: true,
      }),
      pw: h('input', {
        class: 'inp',
        type: 'password',
        autocomplete: 'new-password',
        maxlength: 128,
      }),
      ref: h('input', { class: 'inp', maxlength: 16, value: (q.get('ref') || '').toUpperCase() }),
    };
    return authPage(
      'Create account',
      [
        h('p', { class: 'muted' }, 'Create a free account to browse, order and earn points.'),
        h(
          'p',
          { class: 'muted' },
          'By creating an account you agree to our ',
          OG.link('/terms', 'link', 'Terms'),
          ' and ',
          OG.link('/privacy', 'link', 'Privacy policy'),
          '.'
        ),
        h('br'),
        OG.field('Full name', f.name),
        OG.field('Email', f.email),
        OG.field('Phone (required for verification)', f.phone),
        OG.field('Password (8+ characters, letters and numbers)', f.pw),
        OG.field('Referral code (optional)', f.ref),
      ],
      'Create account',
      function () {
        return OG.api('/auth/register', {
          method: 'POST',
          body: {
            name: f.name.value,
            email: f.email.value,
            phone: f.phone.value,
            password: f.pw.value,
            referral: f.ref.value,
          },
        }).then(function (r) {
          afterAuth(r, safeNext(q.get('next')));
        });
      },
      h(
        'p',
        { class: 'muted' },
        'Already have an account? ',
        OG.link(
          '/login' + (q.get('next') ? '?next=' + encodeURIComponent(q.get('next')) : ''),
          'link',
          'Sign in'
        )
      )
    );
  });

  // Typing the 6-digit code sent when signing up.
  OG.route('/verify', function () {
    if (!OG.user) return (OG.go('/login', true), null);
    if (OG.user.emailVerified) return (OG.go('/', true), null);
    var page;
    var code = codeBox(function () {
      page.form.requestSubmit();
    });
    page = authPage(
      'Confirm your email',
      [
        h(
          'p',
          { class: 'muted' },
          'We sent a 6-digit code to your email and, if phone delivery is enabled, your account phone.'
        ),
        h('p', { class: 'c-key-email' }, OG.user.email),
        h('p', { class: 'muted' }, 'Type it below. It works for 15 minutes.'),
        h('br'),
        OG.field('Confirmation code', code),
      ],
      'Confirm',
      function () {
        return OG.api('/me/verify/code', { method: 'POST', body: { code: code.value } }).then(
          function () {
            OG.user.emailVerified = true;
            OG.restoreCart && OG.restoreCart();
            OG.loadWish().then(function () {
              OG.ui.header();
            });
            OG.toast('Email confirmed. Welcome, ' + OG.user.name.split(' ')[0]);
            OG.go(safeNext(new URLSearchParams(location.search).get('next')) || '/', true);
          }
        );
      },
      h(
        'div',
        null,
        resendLink(function () {
          return OG.api('/me/verify/resend', { method: 'POST', body: {} });
        }),
        h(
          'p',
          { class: 'muted' },
          'Wrong email address? ',
          h(
            'button',
            {
              class: 'link',
              type: 'button',
              onclick: function () {
                OG.api('/auth/logout', { method: 'POST', body: {} }).then(function () {
                  OG.setUser(null, '');
                  OG.go('/register', true);
                });
              },
            },
            'Start again'
          )
        )
      )
    );
    code.focus();
    return page;
  });

  // Forgot password: email -> code from the email -> new password.
  OG.route('/forgot', function () {
    var root = h('div'),
      email = '';
    function show(page) {
      OG.clear(root);
      root.appendChild(page);
    }
    function stepEmail() {
      var em = h('input', { class: 'inp', type: 'email', autocomplete: 'email', maxlength: 254 });
      show(
        authPage(
          'Reset password',
          [
            h('p', { class: 'muted' }, 'Enter your email and we will send you a 6-digit code.'),
            h('br'),
            OG.field('Email', em),
          ],
          'Send code',
          function () {
            return OG.api('/auth/forgot', { method: 'POST', body: { email: em.value } }).then(
              function () {
                email = em.value.trim();
                stepCode();
              }
            );
          },
          h(
            'p',
            { class: 'muted' },
            OG.link('/login', 'link', 'Back to sign in'),
            ' · New here? ',
            OG.link('/register', 'link', 'Create account')
          )
        )
      );
    }
    function stepCode() {
      var page;
      var code = codeBox(function () {
        page.form.requestSubmit();
      });
      page = authPage(
        'Enter the code',
        [
          h('p', { class: 'muted' }, 'We sent a 6-digit code to'),
          h('p', { class: 'c-key-email' }, email),
          h('p', { class: 'muted' }, 'It works for 10 minutes.'),
          h('br'),
          OG.field('Code from the email', code),
        ],
        'Continue',
        function () {
          return OG.api('/auth/forgot/verify', {
            method: 'POST',
            body: { email: email, code: code.value },
          }).then(function (r) {
            stepPassword(r.ticket);
          });
        },
        h(
          'div',
          null,
          resendLink(function () {
            return OG.api('/auth/forgot', { method: 'POST', body: { email: email } });
          }),
          h(
            'p',
            { class: 'muted' },
            h(
              'button',
              { class: 'link', type: 'button', onclick: stepEmail },
              'Use a different email'
            )
          )
        )
      );
      show(page);
      code.focus();
    }
    function stepPassword(ticket) {
      var pw = h('input', {
          class: 'inp',
          type: 'password',
          autocomplete: 'new-password',
          maxlength: 128,
        }),
        again = h('input', {
          class: 'inp',
          type: 'password',
          autocomplete: 'new-password',
          maxlength: 128,
        });
      show(
        authPage(
          'Choose a new password',
          [
            h('p', { class: 'muted' }, 'The code was right. Now pick a new password.'),
            h('br'),
            OG.field('New password (8+ characters, letters and numbers)', pw),
            OG.field('Type it again', again),
          ],
          'Update password',
          function () {
            if (pw.value !== again.value) throw new Error('The two passwords are not the same.');
            return OG.api('/auth/reset', {
              method: 'POST',
              body: { ticket: ticket, password: pw.value },
            }).then(function () {
              OG.toast('Password updated. Sign in with your new password.');
              OG.go('/login', true);
            });
          },
          null
        )
      );
    }
    stepEmail();
    return root;
  });
  // A reset code or link that the shop owner made for a customer (Admin > Customers > Create password reset code).
  OG.route('/reset', function (_, q) {
    var tk = h('input', {
        class: 'inp',
        value: q.get('token') || '',
        maxlength: 80,
        autocomplete: 'off',
      }),
      pw = h('input', {
        class: 'inp',
        type: 'password',
        autocomplete: 'new-password',
        maxlength: 128,
      });
    if (q.get('token')) history.replaceState(null, '', '/shop/reset');
    return authPage(
      'New password',
      [
        h('p', { class: 'muted' }, 'Use the code the shop sent you.'),
        h('br'),
        OG.field('Code from the shop', tk),
        OG.field('New password', pw),
      ],
      'Update password',
      function () {
        return OG.api('/auth/reset', {
          method: 'POST',
          body: { token: tk.value.trim(), password: pw.value },
        }).then(function () {
          OG.toast('Password updated. Please sign in.');
          OG.go('/login', true);
        });
      },
      OG.link('/forgot', 'link', 'I have an emailed code instead')
    );
  });

  // Account
  OG.route('/account', function (_, q) {
    if (!OG.user) return (OG.go('/login?next=%2Fshop%2Faccount', true), null);
    var tab = q.get('tab') || 'orders',
      root = h('div', { class: 'wrap' }),
      body = h('div');
    var tabs = h(
      'div',
      { class: 'tabs', role: 'tablist' },
      ['orders', 'points', 'wishlist', 'returns', 'profile', 'security'].map(function (t) {
        return h(
          'button',
          {
            class: t === tab ? 'on' : '',
            role: 'tab',
            onclick: function () {
              OG.go('/account?tab=' + t, true);
            },
          },
          t === 'wishlist' ? 'Favourites' : t
        );
      })
    );
    root.appendChild(
      h(
        'div',
        null,
        h('div', { class: 'eyebrow' }, 'Account'),
        h('h1', { class: 'h1' }, 'Hi, ' + OG.user.name.split(' ')[0])
      )
    );
    root.firstChild.style.paddingTop = '36px';
    root.appendChild(tabs);
    root.appendChild(body);
    root.appendChild(h('div', { class: 'sp' }));
    if (OG.acct && OG.acct[tab]) OG.acct[tab](body);
    if (tab === 'orders')
      OG.api('/me/orders')
        .then(function (r) {
          if (!r.items.length)
            return body.appendChild(
              h(
                'div',
                { class: 'empty' },
                h('h3', null, 'No orders yet'),
                OG.link('/products', 'btn', 'Start shopping')
              )
            );
          r.items.forEach(function (o) {
            body.appendChild(
              h(
                'div',
                { class: 'card' },
                h(
                  'div',
                  { class: 'row' },
                  h(
                    'div',
                    null,
                    h('b', null, o.code),
                    h('div', { class: 'muted' }, OG.date(o.createdAt))
                  ),
                  h(
                    'div',
                    null,
                    h('span', { class: 'status' }, STATUS[o.status]),
                    h('div', { class: 'price' }, OG.money(o.total))
                  )
                ),
                h('br'),
                o.items.map(function (i) {
                  return h('div', { class: 'muted' }, i.name + ' (' + OG.label(i) + ') × ' + i.qty);
                }),
                timeline(o),
                bankBox(o),
                o.status === 'pending'
                  ? h(
                      'button',
                      {
                        class: 'btn ghost sm',
                        onclick: function () {
                          if (confirm('Cancel this order?'))
                            OG.api('/orders/cancel', { method: 'POST', body: { code: o.code } })
                              .then(function () {
                                OG.toast('Order cancelled');
                                OG.render();
                              })
                              .catch(function (e) {
                                OG.toast(e.message, true);
                              });
                        },
                      },
                      'Cancel order'
                    )
                  : null
              )
            );
          });
        })
        .catch(function (e) {
          body.appendChild(OG.errorView(e));
        });
    if (tab === 'points')
      OG.api('/me/points').then(function (r) {
        var link = location.origin + '/shop/register?ref=' + OG.user.referralCode;
        body.appendChild(
          h(
            'div',
            { class: 'card' },
            h('div', { class: 'eyebrow' }, 'Your points'),
            h('div', { class: 'pts' }, r.points),
            h(
              'p',
              { class: 'muted' },
              'Worth ' +
                OG.money(r.points * 100) +
                '. Earn 1 point per ₦100 spent, redeem up to 50% of an order.'
            )
          )
        );
        body.appendChild(
          h(
            'div',
            { class: 'card' },
            h('h3', { class: 'h3' }, 'Refer a friend'),
            h(
              'p',
              { class: 'muted' },
              'You both get 500 points after their first delivered order.'
            ),
            h('br'),
            h(
              'div',
              { class: 'row' },
              h('input', {
                class: 'inp',
                readOnly: true,
                value: link,
                'aria-label': 'Referral link',
              }),
              h(
                'button',
                {
                  class: 'btn',
                  onclick: function () {
                    if (navigator.clipboard)
                      navigator.clipboard.writeText(link).then(function () {
                        OG.toast('Link copied');
                      });
                  },
                },
                'Copy'
              )
            )
          )
        );
        r.ledger.forEach(function (l) {
          body.appendChild(
            h(
              'div',
              { class: 'line' },
              h('div', null, l.reason, h('div', { class: 'muted' }, OG.date(l.at))),
              h('span'),
              h('b', null, (l.delta > 0 ? '+' : '') + l.delta)
            )
          );
        });
        body.querySelectorAll('.line').forEach(function (n) {
          n.style.gridTemplateColumns = '1fr auto auto';
        });
      });
    if (tab === 'wishlist')
      OG.api('/me/wishlist').then(function (r) {
        if (!r.items.length)
          return body.appendChild(
            h(
              'div',
              { class: 'empty' },
              h('h3', null, 'No favourites yet'),
              h('p', null, 'Tap the heart on any product.')
            )
          );
        var g = h('div', { class: 'pgrid' });
        r.items.forEach(function (p) {
          g.appendChild(OG.card(p));
        });
        body.appendChild(g);
      });
    if (tab === 'profile') {
      var u = OG.user,
        a = u.address || {},
        n = h('input', { class: 'inp', value: u.name, maxlength: 60 }),
        ph = h('input', { class: 'inp', type: 'tel', value: u.phone, maxlength: 20 }),
        line = h('input', { class: 'inp', value: a.line || '', maxlength: 160 }),
        city = h('input', { class: 'inp', value: a.city || '', maxlength: 60 }),
        st = h(
          'select',
          { class: 'inp' },
          h('option', { value: '' }, 'State'),
          STATES.map(function (s) {
            return h('option', { value: s, selected: s === a.state }, s);
          })
        ),
        perr = h('div', { class: 'err' });
      body.appendChild(
        h(
          'form',
          {
            class: 'card',
            onsubmit: function (e) {
              e.preventDefault();
              var ad =
                line.value || city.value || st.value
                  ? {
                      line: line.value,
                      city: city.value,
                      state: st.value,
                      landmark: a.landmark || '',
                    }
                  : {};
              OG.api('/me', {
                method: 'PATCH',
                body: { name: n.value, phone: ph.value, address: ad },
              })
                .then(function (r) {
                  OG.user = Object.assign(OG.user, r.user);
                  OG.toast('Saved');
                  OG.ui.header();
                })
                .catch(function (x) {
                  perr.textContent = x.message;
                });
            },
          },
          h('h3', { class: 'h3' }, 'Details'),
          h('br'),
          OG.field('Name', n),
          OG.field('Phone', ph),
          OG.field('Address', line),
          h('div', { class: 'grid2' }, OG.field('City', city), OG.field('State', st)),
          perr,
          h('button', { class: 'btn' }, 'Save')
        )
      );
      var cur = h('input', {
          class: 'inp',
          type: 'password',
          autocomplete: 'current-password',
          maxlength: 128,
        }),
        nw = h('input', {
          class: 'inp',
          type: 'password',
          autocomplete: 'new-password',
          maxlength: 128,
        }),
        werr = h('div', { class: 'err' });
      body.appendChild(
        h(
          'form',
          {
            class: 'card',
            onsubmit: function (e) {
              e.preventDefault();
              OG.api('/me/password', {
                method: 'POST',
                body: { current: cur.value, password: nw.value },
              })
                .then(function (r) {
                  OG.csrf = r.csrf;
                  cur.value = nw.value = '';
                  werr.textContent = '';
                  OG.toast('Password changed. Other devices were signed out.');
                })
                .catch(function (x) {
                  werr.textContent = x.message;
                });
            },
          },
          h('h3', { class: 'h3' }, 'Password'),
          h('br'),
          OG.field('Current password', cur),
          OG.field('New password', nw),
          werr,
          h('button', { class: 'btn ghost' }, 'Change password')
        )
      );
      body.appendChild(
        h(
          'button',
          {
            class: 'btn ghost',
            onclick: function () {
              OG.api('/auth/logout', { method: 'POST' }).then(function () {
                OG.setUser(null, '');
                OG.wish = new Set();
                OG.toast('Signed out');
                OG.go('/', true);
              });
            },
          },
          'Sign out'
        )
      );
    }
    return root;
  });

  // Help
  OG.route('/help', function () {
    var n = h('input', { class: 'inp', maxlength: 80, value: OG.user ? OG.user.name : '' }),
      em = h('input', {
        class: 'inp',
        type: 'email',
        maxlength: 254,
        value: OG.user ? OG.user.email : '',
      }),
      sub = h('input', { class: 'inp', maxlength: 120 }),
      msg = h('textarea', { class: 'inp', maxlength: 2000, rows: 5 }),
      err = h('div', { class: 'err' });
    var faq = [
      ['How long is delivery?', 'Most orders arrive in 1–5 working days depending on your state.'],
      [
        'Can I pay on delivery?',
        'Yes. Choose "Pay on delivery" at checkout, or pay by bank transfer using the details shown after you order.',
      ],
      [
        'How do points work?',
        'You earn 1 point per ₦100 once an order is delivered. 1 point is worth ₦1 and you can cover up to half of an order with points.',
      ],
      [
        'Can I return an item?',
        'Unworn items with tags can be returned within ' +
          (OG.cfg.return_window_days || 14) +
          ' days of delivery. Contact us with your order code, or read the returns page.',
      ],
      [
        'Can I cancel an order?',
        'Orders that are still pending can be cancelled from your account or the Track page. After that, contact us.',
      ],
    ];
    return h(
      'div',
      { class: 'wrap' },
      h(
        'div',
        { class: 'two' },
        h(
          'div',
          null,
          h('h1', { class: 'h1' }, 'Help'),
          h('br'),
          h(
            'div',
            { class: 'acc' },
            faq.map(function (f) {
              return h('details', null, h('summary', null, f[0]), h('p', null, f[1]));
            })
          )
        ),
        h(
          'form',
          {
            class: 'card',
            onsubmit: function (e) {
              e.preventDefault();
              OG.api('/contact', {
                method: 'POST',
                body: { name: n.value, email: em.value, subject: sub.value, message: msg.value },
              })
                .then(function () {
                  OG.toast('Message sent. We will reply soon.');
                  msg.value = sub.value = '';
                  err.textContent = '';
                })
                .catch(function (x) {
                  err.textContent = x.message;
                });
            },
          },
          h('h3', { class: 'h3' }, 'Contact us'),
          h('br'),
          OG.field('Name', n),
          OG.field('Email', em),
          OG.field('Subject', sub),
          OG.field('Message', msg),
          err,
          h('button', { class: 'btn' }, 'Send')
        )
      )
    );
  });

  // Command palette (Ctrl/⌘ K or /)
  OG.openPalette = function () {
    var inp = h('input', {
        placeholder: 'Search products…',
        'aria-label': 'Search products',
        autocomplete: 'off',
        maxlength: 60,
      }),
      res = h('div', { class: 'res', role: 'listbox' }),
      sel = -1,
      timer = null,
      seq = 0;
    function links() {
      return Array.prototype.slice.call(res.querySelectorAll('a'));
    }
    function mark() {
      links().forEach(function (a, i) {
        a.classList.toggle('on', i === sel);
      });
    }
    function quick() {
      OG.clear(res);
      [
        ['New arrivals', '/products?sort=new'],
        ['Sale', '/products?sale=1'],
        ['Upcoming drops', '/products?drop=1'],
        ['Track an order', '/track'],
        ['My account', '/account'],
      ].forEach(function (q) {
        res.appendChild(OG.link(q[1], null, h('span', null, q[0])));
      });
    }
    quick();
    inp.addEventListener('input', function () {
      clearTimeout(timer);
      var v = inp.value.trim();
      if (v.length < 2) {
        sel = -1;
        return quick();
      }
      timer = setTimeout(function () {
        var my = ++seq;
        OG.api('/search?q=' + encodeURIComponent(v))
          .then(function (r) {
            if (my !== seq) return;
            OG.clear(res);
            sel = -1;
            if (!r.items.length)
              return res.appendChild(h('div', { class: 'hint' }, 'No matches for “' + v + '”.'));
            r.items.forEach(function (p) {
              res.appendChild(
                OG.link('/product/' + p.slug, null, [
                  h('img', { src: p.image, alt: '' }),
                  h(
                    'div',
                    null,
                    h('div', null, p.name),
                    h('div', { class: 'muted' }, OG.money(p.price))
                  ),
                ])
              );
            });
            res.appendChild(
              OG.link(
                '/products?q=' + encodeURIComponent(v),
                null,
                h('span', null, 'See all results for “' + v + '” →')
              )
            );
          })
          .catch(function () {});
      }, 140);
    });
    inp.addEventListener('keydown', function (e) {
      var l = links();
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        sel = Math.min(l.length - 1, sel + 1);
        mark();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        sel = Math.max(0, sel - 1);
        mark();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (l[sel]) l[sel].click();
        else if (inp.value.trim()) {
          OG.closeAll();
          OG.go('/products?q=' + encodeURIComponent(inp.value.trim()));
        }
      }
    });
    OG.openOverlay(
      'palette',
      h(
        'div',
        { class: 'box', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search' },
        inp,
        res,
        h('div', { class: 'hint' }, '↑ ↓ to navigate · Enter to open · Esc to close')
      )
    );
  };
})();
