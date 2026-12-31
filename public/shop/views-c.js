/* OG Studio — verification, two-factor, returns, journal, size guide. All DOM via h(); never innerHTML. */
(function () {
  'use strict';
  var OG = window.OG,
    h = OG.h;

  OG.sizeGuide = function (text) {
    var box = h('div', { class: 'box' }, h('h3', { class: 'h2' }, 'Size guide'));
    String(text)
      .split(/\n+/)
      .forEach(function (l) {
        if (l.trim()) box.appendChild(h('p', null, l));
      });
    box.appendChild(h('br'));
    box.appendChild(h('button', { class: 'btn ghost', onclick: OG.closeAll }, 'Close'));
    OG.openOverlay('modal', box);
  };

  // Account tabs
  OG.acct = OG.acct || {};
  function showCodes(box, codes, done) {
    OG.clear(box);
    box.appendChild(h('b', null, 'Save your recovery codes'));
    box.appendChild(
      h(
        'p',
        { class: 'muted' },
        'If you lose your phone, each code lets you sign in once. They are shown only now. Print them or keep them in a password manager, not on the same phone.'
      )
    );
    box.appendChild(h('pre', { class: 'c-key' }, codes.join('\n')));
    box.appendChild(
      h(
        'button',
        {
          class: 'btn sm',
          onclick: function () {
            if (navigator.clipboard)
              navigator.clipboard
                .writeText(codes.join('\n'))
                .then(function () {
                  OG.toast('Copied');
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
          class: 'btn sm ghost',
          onclick: function () {
            window.print();
          },
        },
        'Print'
      )
    );
    box.appendChild(document.createTextNode(' '));
    box.appendChild(h('button', { class: 'btn sm', onclick: done }, 'I have saved them'));
  }
  OG.acct.security = function (body) {
    var u = OG.user;
    body.appendChild(
      h(
        'div',
        { class: 'card' },
        h('b', null, 'Email'),
        h(
          'p',
          { class: 'muted' },
          u.email + (u.emailVerified ? ' — confirmed' : ' — not confirmed yet')
        ),
        u.emailVerified
          ? null
          : h(
              'button',
              {
                class: 'btn sm',
                onclick: function () {
                  OG.api('/me/verify/resend', { method: 'POST', body: {} })
                    .then(function () {
                      OG.toast('Email sent');
                    })
                    .catch(function (e) {
                      OG.toast(e.message, true);
                    });
                },
              },
              'Resend confirmation'
            )
      )
    );
    var box = h('div', { class: 'card' });
    body.appendChild(box);
    function draw() {
      OG.clear(box);
      box.appendChild(h('b', null, 'Two-step sign-in'));
      var err = h('div', { class: 'err', role: 'alert' });
      if (!OG.user.totpEnabled) {
        box.appendChild(
          h(
            'p',
            { class: 'muted' },
            'Add a code from an authenticator app (Google Authenticator, 1Password, Authy) for extra protection.'
          )
        );
        box.appendChild(
          h(
            'button',
            {
              class: 'btn sm',
              onclick: function () {
                OG.api('/me/2fa/setup', { method: 'POST', body: {} })
                  .then(function (r) {
                    OG.clear(box);
                    var code = h('input', {
                      class: 'inp',
                      inputmode: 'numeric',
                      maxlength: 7,
                      autocomplete: 'one-time-code',
                    });
                    box.appendChild(h('b', null, 'Set up'));
                    box.appendChild(
                      h(
                        'p',
                        { class: 'muted' },
                        'Open your authenticator app, tap + and scan this code:'
                      )
                    );
                    if (window.OGQR && r.uri) {
                      box.appendChild(OGQR.canvas(r.uri, 5));
                      box.appendChild(
                        h(
                          'p',
                          null,
                          h('a', { href: r.uri }, 'On your phone? Tap here to add it automatically')
                        )
                      );
                    }
                    box.appendChild(
                      h(
                        'p',
                        { class: 'muted' },
                        'Can’t scan? Choose “enter a setup key” and type this key:'
                      )
                    );
                    box.appendChild(h('code', { class: 'c-key' }, r.secret));
                    box.appendChild(OG.field('6-digit code', code));
                    box.appendChild(err);
                    box.appendChild(
                      h(
                        'button',
                        {
                          class: 'btn sm',
                          onclick: function () {
                            OG.api('/me/2fa/enable', { method: 'POST', body: { code: code.value } })
                              .then(function (r2) {
                                OG.user.totpEnabled = true;
                                OG.toast('Two-step sign-in is on');
                                showCodes(box, r2.recoveryCodes || [], draw);
                              })
                              .catch(function (e) {
                                err.textContent = e.message;
                              });
                          },
                        },
                        'Turn on'
                      )
                    );
                  })
                  .catch(function (e) {
                    OG.toast(e.message, true);
                  });
              },
            },
            'Set up'
          )
        );
      } else {
        var pw = h('input', {
            class: 'inp',
            type: 'password',
            autocomplete: 'current-password',
            maxlength: 128,
          }),
          code = h('input', { class: 'inp', maxlength: 12, autocomplete: 'off' });
        box.appendChild(
          h(
            'p',
            { class: 'muted' },
            'On. To turn it off, or to get new recovery codes, enter your password. To turn it off you also need a current code or a recovery code.'
          )
        );
        box.appendChild(OG.field('Password', pw));
        box.appendChild(OG.field('Code (app or recovery)', code));
        box.appendChild(err);
        box.appendChild(
          h(
            'button',
            {
              class: 'btn sm',
              onclick: function () {
                OG.api('/me/2fa/recovery', { method: 'POST', body: { password: pw.value } })
                  .then(function (r3) {
                    showCodes(box, r3.recoveryCodes, draw);
                  })
                  .catch(function (e) {
                    err.textContent = e.message;
                  });
              },
            },
            'New recovery codes'
          )
        );
        box.appendChild(document.createTextNode(' '));
        box.appendChild(
          h(
            'button',
            {
              class: 'btn sm ghost',
              onclick: function () {
                OG.api('/me/2fa/disable', {
                  method: 'POST',
                  body: { password: pw.value, code: code.value },
                })
                  .then(function () {
                    OG.user.totpEnabled = false;
                    OG.toast('Turned off');
                    draw();
                  })
                  .catch(function (e) {
                    err.textContent = e.message;
                  });
              },
            },
            'Turn off'
          )
        );
      }
    }
    draw();
    body.appendChild(
      h(
        'div',
        { class: 'card' },
        h('b', null, 'Sign out everywhere'),
        h('p', { class: 'muted' }, 'Ends your session on every device, including this one.'),
        h(
          'button',
          {
            class: 'btn sm ghost',
            onclick: function () {
              OG.api('/me/logout-all', { method: 'POST', body: {} })
                .then(function () {
                  OG.setUser(null, '');
                  OG.ls.set('og_cart', []);
                  OG.cart = [];
                  OG.go('/login', true);
                })
                .catch(function (e) {
                  OG.toast(e.message, true);
                });
            },
          },
          'Sign out everywhere'
        )
      )
    );
  };

  OG.acct.returns = function (body) {
    var list = h('div'),
      form = h('div');
    body.appendChild(form);
    body.appendChild(list);
    Promise.all([OG.api('/me/returns'), OG.api('/me/orders'), OG.api('/returns/reasons')])
      .then(function (a) {
        var rs = a[0].items,
          orders = a[1].items.filter(function (o) {
            return o.status === 'delivered';
          }),
          reasons = a[2].reasons;
        if (orders.length) {
          var oc = h(
              'select',
              { class: 'inp' },
              orders.map(function (o) {
                return h('option', { value: o.code }, o.code);
              })
            ),
            rc = h(
              'select',
              { class: 'inp' },
              reasons.map(function (r) {
                return h('option', { value: r.key }, r.label);
              })
            );
          var d = h('textarea', { class: 'inp', maxlength: 500, rows: 3 }),
            err = h('div', { class: 'err', role: 'alert' });
          form.appendChild(
            h(
              'div',
              { class: 'card' },
              h('b', null, 'Request a return'),
              OG.field('Order', oc),
              OG.field('Reason', rc),
              OG.field('Details (optional)', d),
              err,
              h(
                'button',
                {
                  class: 'btn sm',
                  onclick: function () {
                    OG.api('/me/returns', {
                      method: 'POST',
                      body: { code: oc.value, reason: rc.value, details: d.value },
                    })
                      .then(function () {
                        OG.toast('Return requested');
                        OG.render();
                      })
                      .catch(function (e) {
                        err.textContent = e.message;
                      });
                  },
                },
                'Send request'
              )
            )
          );
        } else
          form.appendChild(
            h('p', { class: 'muted' }, 'Returns can be requested for delivered orders.')
          );
        rs.forEach(function (r) {
          list.appendChild(
            h(
              'div',
              { class: 'card' },
              h(
                'div',
                { class: 'row c-between' },
                h('b', null, r.code),
                h('span', { class: 'muted' }, r.status)
              ),
              h('div', { class: 'muted' }, r.reasonLabel),
              r.admin_note ? h('p', null, r.admin_note) : null
            )
          );
        });
      })
      .catch(function (e) {
        body.appendChild(OG.errorView(e));
      });
  };

  // Journal
  OG.route('/journal', function () {
    var root = h(
        'div',
        { class: 'wrap' },
        h('div', { class: 'eyebrow c-pt' }, 'Journal'),
        h('h1', { class: 'h1' }, 'Notes from the studio')
      ),
      list = h('div');
    root.appendChild(list);
    OG.api('/posts')
      .then(function (r) {
        if (!r.items.length) list.appendChild(h('p', { class: 'muted' }, 'Nothing published yet.'));
        r.items.forEach(function (p) {
          list.appendChild(
            h(
              'a',
              { class: 'card c-block', href: '/shop/journal/' + p.slug, 'data-link': '' },
              h('b', null, p.title),
              h('div', { class: 'muted' }, OG.date(p.created_at)),
              h('p', null, p.summary)
            )
          );
        });
      })
      .catch(function (e) {
        list.appendChild(OG.errorView(e));
      });
    return root;
  });
  OG.route('/journal/:slug', function (p) {
    var root = h('div', { class: 'wrap' }),
      art = h('article', { class: 'c-art' });
    root.appendChild(art);
    return OG.api('/posts/' + encodeURIComponent(p.slug)).then(function (x) {
      document.title = x.title + ' — OG Studio';
      art.appendChild(h('h1', { class: 'h1' }, x.title));
      art.appendChild(h('div', { class: 'muted' }, OG.date(x.created_at)));
      String(x.body)
        .split(/\n{2,}/)
        .forEach(function (para) {
          if (para.trim()) art.appendChild(h('p', { class: 'c-para' }, para.trim()));
        });
      art.appendChild(OG.link('/journal', 'btn ghost', 'All posts'));
      return root;
    });
  });

  // Terms, privacy and returns. Plain-English defaults: have a lawyer read them before you rely on them.
  var UPDATED = 'December 2026';
  function legalPage(title, intro, sections) {
    return function () {
      var c = OG.cfg || {},
        name = c.store_name || 'our store',
        root = h(
          'div',
          { class: 'wrap legal' },
          h('div', { class: 'eyebrow c-pt' }, 'Legal'),
          h('h1', { class: 'h1' }, title),
          h('p', { class: 'muted' }, 'Last updated ' + UPDATED)
        );
      document.title = title + ' — ' + name;
      root.appendChild(h('p', null, intro(c, name)));
      sections(c, name).forEach(function (sec) {
        root.appendChild(h('h2', null, sec[0]));
        sec.slice(1).forEach(function (para) {
          if (Array.isArray(para))
            root.appendChild(
              h(
                'ul',
                null,
                para.map(function (li) {
                  return h('li', null, li);
                })
              )
            );
          else root.appendChild(h('p', null, para));
        });
      });
      var reach = [c.contact_email, c.contact_phone].filter(Boolean).join(' · ');
      root.appendChild(h('h2', null, 'Contact us'));
      root.appendChild(
        h('p', null, 'Questions about this page? ' + (reach ? 'Reach us at ' + reach + ' or ' : ''))
      );
      root.lastChild.appendChild(OG.link('/help', 'link', 'use the contact form'));
      root.lastChild.appendChild(document.createTextNode('.'));
      return root;
    };
  }
  var days = function (c) {
    return c.return_window_days || 14;
  };
  OG.route(
    '/terms',
    legalPage(
      'Terms of use',
      function (c, n) {
        return (
          'These terms cover your use of ' +
          n +
          ' and anything you buy from us. By creating an account or placing an order you agree to them.'
        );
      },
      function (c, n) {
        return [
          [
            'Your account',
            'You must give true details and keep your password private. You are responsible for what happens on your account. Tell us at once if you think someone else has used it. We may suspend an account that is used to cheat, abuse the store or break the law.',
          ],
          [
            'Orders and prices',
            'Prices are in naira and include no hidden charges: delivery is shown before you pay. An order is a request to buy. It becomes a sale when we confirm it. We may cancel an order, with a full refund of anything you paid, if an item is out of stock or a price was shown wrongly.',
          ],
          [
            'Paying',
            [
              'Pay with your bank: you are sent to Paystack to pay by bank transfer, USSD or card. We never see or store your card or bank login details.',
              'Pay on delivery: you pay the rider in cash or by transfer when the order arrives.',
              'Bank transfer: you send the money to the account shown after you order, and we confirm the payment before we ship.',
              'Unpaid online orders are cancelled automatically after about two hours.',
            ],
          ],
          [
            'Delivery',
            'We deliver to the states and addresses offered at checkout. Delivery times shown are estimates, not promises, and can change with weather, traffic or courier delays. You must give a correct address and phone number, and be reachable on the day.',
          ],
          [
            'Returns and refunds',
            [
              'You can return many items within ' +
                days(c) +
                ' days. The details are on the returns page.',
            ],
          ],
          [
            'Points, coupons and gift codes',
            'Points, coupons and gift codes have no cash value and cannot be sold or transferred. Each has its own rules, which are shown when you use it. We can cancel any that were gained by abusing the store.',
          ],
          [
            'Using the store properly',
            "Do not try to break, overload or probe the store, collect other customers' data, or use bots. Do not put harmful code in any form. We log security events and may report serious abuse to the authorities.",
          ],
          [
            'Our responsibility',
            'We take care with every order, but we are not responsible for losses we could not reasonably foresee, or for delays outside our control. Nothing here limits your rights under Nigerian consumer law, or our liability where the law does not allow us to limit it.',
          ],
          [
            'Changes',
            'We may update these terms. The date at the top shows when they last changed, and using the store after a change means you accept it.',
          ],
          [
            'Governing law',
            'These terms are governed by the laws of the Federal Republic of Nigeria.',
          ],
        ];
      }
    )
  );
  OG.route(
    '/privacy',
    legalPage(
      'Privacy policy',
      function (c, n) {
        return (
          n +
          ' respects your privacy. This page explains what we collect, why, and the choices you have, in line with the Nigeria Data Protection Act.'
        );
      },
      function (c, n) {
        return [
          [
            'What we collect',
            [
              'Your name, email, phone number and delivery address, and your password (stored only in scrambled form, never as text).',
              'Your orders, bag, favourites, points and messages to us.',
              'Technical details such as your IP address and browser, used to keep the store safe.',
              'Your card or bank details are NOT collected by us. Paystack handles them.',
            ],
          ],
          [
            'Why we use it',
            [
              'To run your account, take and deliver your orders and give refunds.',
              'To send the emails you need: sign-up and password codes, order updates and receipts. Marketing email goes only to people who joined the list, and every one can leave it.',
              'To protect the store and customers from fraud and attacks, and to meet legal and accounting duties.',
            ],
          ],
          [
            'Who else sees it',
            [
              'Paystack, to take your payment.',
              'Our email provider, to deliver messages.',
              'Delivery couriers, who get the name, phone and address needed to reach you.',
              'Authorities, only where the law requires it.',
              'We do not sell your data.',
            ],
          ],
          [
            'Cookies and saved data',
            'We use only what the store needs: a sign-in cookie, and saved settings in your browser such as your bag and light or dark theme. We do not run advertising trackers.',
          ],
          [
            'How long we keep it',
            'We keep your account while it is open. Order records are kept as long as accounting and tax rules require. Security logs and old email codes are deleted after a short time.',
          ],
          [
            'How we protect it',
            'Passwords are hashed, sign-in is protected against guessing, accounts lock after repeated wrong passwords, optional two-step sign-in is available, and the database is backed up regularly. No system is perfect, so tell us quickly if you notice anything wrong.',
          ],
          [
            'Your rights',
            [
              'See the information we hold about you.',
              'Correct anything that is wrong.',
              'Ask us to delete your account and data, except records we must keep by law.',
              'Object to marketing at any time, or withdraw consent.',
              'Complain to the Nigeria Data Protection Commission if you think we handled your data badly.',
            ],
          ],
          [
            'Children',
            'The store is not meant for children under 18, and we do not knowingly collect their data.',
          ],
          ['Changes', 'If we change this policy we will update the date at the top.'],
        ];
      }
    )
  );
  OG.route(
    '/returns',
    legalPage(
      'Returns and refunds',
      function (c, n) {
        return (
          'If something is not right, we want to fix it. This is how returns, cancellations and refunds work at ' +
          n +
          '.'
        );
      },
      function (c, n) {
        return [
          [
            'Cancelling an order',
            'You can cancel an order yourself while it is still pending, from your account or the Track page. After that, contact us and we will do our best, but an order that has shipped cannot be cancelled.',
          ],
          [
            'Returning an item',
            [
              'You have ' + days(c) + ' days from delivery to ask for a return.',
              'Items must be unworn, unwashed, with tags and in their original packaging.',
              'Underwear, gift codes and items made specially for you cannot be returned unless they arrive faulty.',
              'Start a return from your account or contact us with your order code.',
            ],
          ],
          [
            'Wrong, damaged or faulty items',
            'If your item arrives damaged, faulty or is not what you ordered, tell us as soon as you can with your order code and a photo. We will replace it or refund you, including delivery, at no cost to you.',
          ],
          [
            'How refunds are paid',
            [
              'Orders paid through Paystack are refunded to the way you paid.',
              'Orders paid on delivery or by bank transfer are refunded to a bank account you give us.',
              'We refund once we have received and checked the item. Your bank may take a few more working days to show it.',
              'Delivery fees are refunded only when the return is our fault.',
            ],
          ],
          [
            'Points and coupons',
            'Points you spent on a returned order are given back, and points earned from it are taken off. A coupon used on a returned order is not reissued unless the return is our fault.',
          ],
        ];
      }
    )
  );
})();
