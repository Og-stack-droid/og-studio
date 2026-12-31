/* OG Studio shop — core: DOM helper, API client, state, router, cart. No innerHTML anywhere: all text is inserted as text nodes. */
(function () {
  'use strict';
  var OG = (window.OG = {
    cfg: null,
    user: null,
    csrf: '',
    routes: [],
    cart: [],
    wish: new Set(),
    views: {},
    ui: {},
  });

  // Safe DOM builder
  var PROPS = {
    value: 1,
    checked: 1,
    disabled: 1,
    selected: 1,
    hidden: 1,
    required: 1,
    readOnly: 1,
    multiple: 1,
    open: 1,
  };
  OG.h = function h(tag, props) {
    var el = document.createElement(tag);
    if (props)
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v == null || v === false) return;
        if (k === 'class') el.className = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function')
          el.addEventListener(k.slice(2), v);
        else if (PROPS[k]) el[k] = v;
        else el.setAttribute(k, v === true ? '' : String(v));
      });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  };
  function append(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c))
      return c.forEach(function (x) {
        append(el, x);
      });
    el.appendChild(c && c.nodeType ? c : document.createTextNode(String(c)));
  }
  var h = OG.h;
  OG.clear = function (el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  };
  OG.$ = function (s, r) {
    return (r || document).querySelector(s);
  };
  OG.svg = function (path, vb) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', vb || '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    path.split('|').forEach(function (d) {
      var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      s.appendChild(p);
    });
    return s;
  };
  var ICON = {
    search: 'M11 4a7 7 0 100 14 7 7 0 000-14z|M21 21l-4.3-4.3',
    bag: 'M5 8h14l-1 12H6L5 8z|M9 8V6a3 3 0 016 0v2',
    user: 'M12 12a4 4 0 100-8 4 4 0 000 8z|M4 21a8 8 0 0116 0',
    heart: 'M12 20s-7-4.6-7-10a4 4 0 017-2.5A4 4 0 0119 10c0 5.4-7 10-7 10z',
    menu: 'M4 7h16|M4 17h16',
    close: 'M6 6l12 12|M18 6L6 18',
    sun: 'M12 8a4 4 0 100 8 4 4 0 000-8z|M12 2v2|M12 20v2|M2 12h2|M20 12h2|M5 5l1.4 1.4|M17.6 17.6L19 19|M5 19l1.4-1.4|M17.6 6.4L19 5',
  };
  OG.icon = function (n) {
    return OG.svg(ICON[n]);
  };

  // Formatting
  OG.money = function (k) {
    return '₦' + (Math.round(k) / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 });
  };
  OG.date = function (t) {
    return new Date(t).toLocaleString('en-NG', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };
  OG.stars = function (n) {
    var r = Math.round(n);
    return '★★★★★'.slice(0, r) + '☆☆☆☆☆'.slice(0, 5 - r);
  };
  OG.label = function (o) {
    return [o.size, o.color].filter(Boolean).join(' · ') || 'Standard';
  };

  // Toast
  OG.toast = function (msg, bad) {
    var t = h('div', { class: 'toast' + (bad ? ' bad' : '') }, msg);
    var box = OG.$('#toasts');
    box.appendChild(t);
    setTimeout(function () {
      t.remove();
    }, 3200);
    while (box.children.length > 3) box.firstChild.remove();
  };

  // API
  // Bot protection: public forms carry a one-time token fetched in advance (so a real person is never "too fast").
  var BOT = /^\/(auth\/(register|login|forgot)|subscribe|notify|contact)$/,
    botTok = null,
    botAt = 0;
  function botPrefetch() {
    return fetch('/api/bot', { credentials: 'same-origin', headers: { 'X-OG-Client': '1' } })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        botTok = j.token;
        botAt = Date.now();
      })
      .catch(function () {
        botTok = null;
      });
  }
  OG.botPrefetch = botPrefetch;
  botPrefetch();
  OG.api = function (path, opt) {
    opt = opt || {};
    if (BOT.test(path) && opt.method === 'POST' && opt.body && !opt._bot) {
      var go = function () {
        var t = botTok;
        botTok = null;
        var o = Object.assign({}, opt, {
          _bot: 1,
          body: Object.assign({}, opt.body, { bt: t, website: '' }),
        });
        return rawApi(path, o).then(
          function (r) {
            botPrefetch();
            return r;
          },
          function (e) {
            botPrefetch();
            throw e;
          }
        );
      };
      if (botTok && Date.now() - botAt > 1500) return go();
      return (botTok ? Promise.resolve() : botPrefetch())
        .then(function () {
          return new Promise(function (res) {
            setTimeout(res, Math.max(0, 1500 - (Date.now() - botAt)));
          });
        })
        .then(go);
    }
    return rawApi(path, opt);
  };
  function rawApi(path, opt) {
    opt = opt || {};
    var method = opt.method || 'GET';
    var headers = { 'X-OG-Client': '1' };
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      if (OG.csrf) headers['X-CSRF-Token'] = OG.csrf;
    }
    var ctl = window.AbortController ? new AbortController() : null,
      timer = ctl
        ? setTimeout(function () {
            ctl.abort();
          }, 25000)
        : null;
    return fetch('/api' + path, {
      method: method,
      headers: headers,
      credentials: 'same-origin',
      signal: ctl ? ctl.signal : undefined,
      body: opt.body ? JSON.stringify(opt.body) : undefined,
    })
      .catch(function () {
        if (timer) clearTimeout(timer);
        var e = new Error(
          method === 'GET'
            ? 'You appear to be offline.'
            : 'Connection problem. Nothing was lost: check your connection and tap the button again. You will not be charged twice.'
        );
        e.offline = true;
        throw e;
      })
      .then(function (r) {
        if (timer) clearTimeout(timer);
        return r;
      })
      .then(function (r) {
        return r
          .json()
          .catch(function () {
            return {};
          })
          .then(function (j) {
            if (!r.ok) {
              var e = new Error(j.message || 'Something went wrong');
              e.status = r.status;
              e.data = j;
              if (r.status === 401 && OG.user && !/auth\//.test(path)) {
                setUser(null, '');
              }
              throw e;
            }
            return j;
          });
      });
  }
  function setUser(u, csrf) {
    var changed = (u && u.id) !== (OG.user && OG.user.id);
    OG.user = u;
    OG.csrf = csrf || '';
    if (changed && navigator.serviceWorker && navigator.serviceWorker.controller)
      navigator.serviceWorker.controller.postMessage('clear-private');
    OG.ui.header && OG.ui.header();
  }
  OG.setUser = setUser;
  OG.loadWish = function () {
    OG.wish = new Set();
    if (!OG.user) return Promise.resolve();
    return OG.api('/me/wishlist')
      .then(function (r) {
        r.items.forEach(function (p) {
          OG.wish.add(p.id);
        });
      })
      .catch(function () {});
  };
  OG.toggleWish = function (id, btn) {
    if (!OG.user) {
      OG.toast('Sign in to save favourites');
      return OG.go('/login?next=' + encodeURIComponent(location.pathname + location.search));
    }
    var on = OG.wish.has(id);
    return OG.api('/me/wishlist/' + id, { method: on ? 'DELETE' : 'PUT' })
      .then(function () {
        if (on) OG.wish.delete(id);
        else OG.wish.add(id);
        if (btn) btn.classList.toggle('on', !on);
        OG.ui.header();
        OG.toast(on ? 'Removed from favourites' : 'Saved to favourites');
      })
      .catch(function (e) {
        OG.toast(e.message, true);
      });
  };

  // Cart (display snapshot in localStorage; server re-prices everything)
  function lsGet(k, d) {
    try {
      var v = JSON.parse(localStorage.getItem(k));
      return v == null ? d : v;
    } catch (e) {
      return d;
    }
  }
  function lsSet(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch (e) {
      /* private mode */
    }
  }
  OG.ls = { get: lsGet, set: lsSet };
  OG.cart = lsGet('og_cart', [])
    .filter(function (i) {
      return i && Number.isInteger(i.variantId) && Number.isInteger(i.qty) && i.qty > 0;
    })
    .slice(0, 40);
  var syncT = null;
  OG.saveCart = function () {
    lsSet('og_cart', OG.cart);
    OG.ui.header && OG.ui.header();
    if (OG.user) {
      clearTimeout(syncT);
      syncT = setTimeout(function () {
        OG.api('/me/cart', {
          method: 'PUT',
          body: {
            items: OG.cart.map(function (i) {
              return { variantId: i.variantId, qty: i.qty };
            }),
          },
        }).catch(function () {});
      }, 1500);
    }
  };
  // after sign-in: if this device's bag is empty, bring back the saved bag (the server re-prices everything)
  OG.restoreCart = function () {
    if (OG.cart.length) return OG.saveCart();
    OG.api('/me/cart')
      .then(function (r) {
        if (r.items && r.items.length) {
          OG.cart = r.items.map(function (i) {
            return { variantId: i.variantId, qty: i.qty, name: 'Item', label: '' };
          });
          OG.price()
            .then(function () {
              OG.render();
            })
            .catch(function () {
              OG.cart = [];
              lsSet('og_cart', []);
            });
        }
      })
      .catch(function () {});
  };
  OG.cartCount = function () {
    return OG.cart.reduce(function (a, i) {
      return a + i.qty;
    }, 0);
  };
  OG.addToCart = function (item) {
    var f = OG.cart.filter(function (i) {
      return i.variantId === item.variantId;
    })[0];
    if (f) f.qty = Math.min(20, f.qty + item.qty);
    else OG.cart.push(item);
    Object.assign(f || {}, {
      name: item.name,
      image: item.image,
      label: item.label,
      slug: item.slug,
      unit: item.unit,
    });
    OG.saveCart();
  };
  OG.setQty = function (vid, q) {
    OG.cart = OG.cart
      .map(function (i) {
        if (i.variantId === vid) i.qty = Math.max(0, Math.min(20, q));
        return i;
      })
      .filter(function (i) {
        return i.qty > 0;
      });
    OG.saveCart();
  };
  OG.clearCart = function () {
    OG.cart = [];
    OG.saveCart();
  };
  // An order waiting for an online payment keeps the bag as it is. The bag is emptied only once that
  // order is really paid, and only if the bag still holds exactly what was ordered.
  var PENDING = 'og_pending_pay';
  function cartSig() {
    return OG.cart
      .map(function (i) {
        return i.variantId + ':' + i.qty;
      })
      .sort()
      .join(',');
  }
  OG.holdCartUntilPaid = function (code) {
    lsSet(PENDING, { code: code, sig: cartSig() });
  };
  OG.cartPaid = function (code) {
    var p = lsGet(PENDING, null);
    if (!p || p.code !== code) return;
    lsSet(PENDING, null);
    if (cartSig() === p.sig) {
      OG.clearCart();
      lsSet('og_checkout_draft', null);
      if (OG.ui && OG.ui.header) OG.ui.header();
    }
  };
  // On every visit: if the order we were waiting on was paid meanwhile, empty the bag; if it was cancelled, stop waiting.
  OG.checkPendingPayment = function () {
    var p = lsGet(PENDING, null);
    if (!p || !OG.user) return;
    OG.api('/me/orders')
      .then(function (r) {
        var o = (r.items || []).filter(function (x) {
          return x.code === p.code;
        })[0];
        if (!o) return;
        if (o.paymentStatus === 'paid') OG.cartPaid(p.code);
        else if (o.status === 'cancelled') lsSet(PENDING, null);
      })
      .catch(function () {});
  };
  OG.price = function (extra) {
    var body = Object.assign(
      {
        items: OG.cart.map(function (i) {
          return { variantId: i.variantId, qty: i.qty };
        }),
      },
      extra || {}
    );
    return OG.api('/cart/price', { method: 'POST', body: body }).then(function (p) {
      // sync snapshot with server truth: drop removed lines, clamp quantities
      var keep = {};
      p.lines.forEach(function (l) {
        keep[l.variantId] = l;
      });
      OG.cart = OG.cart
        .filter(function (i) {
          return keep[i.variantId] && keep[i.variantId].qty > 0;
        })
        .map(function (i) {
          var l = keep[i.variantId];
          return {
            variantId: i.variantId,
            qty: l.qty,
            name: l.name,
            image: l.image,
            label: OG.label(l),
            slug: l.slug,
            unit: l.unit,
          };
        });
      OG.saveCart();
      return p;
    });
  };

  // Recently viewed
  OG.recent = function () {
    return lsGet('og_recent', []);
  };
  OG.pushRecent = function (p) {
    var r = OG.recent().filter(function (x) {
      return x.id !== p.id;
    });
    r.unshift({
      id: p.id,
      slug: p.slug,
      name: p.name,
      price: p.price,
      image: p.image,
      category: p.category,
    });
    lsSet('og_recent', r.slice(0, 10));
  };

  // Router
  OG.route = function (pattern, fn) {
    var keys = [];
    var rx = new RegExp(
      '^' +
        pattern.replace(/:([a-z]+)/g, function (_, k) {
          keys.push(k);
          return '([^/]+)';
        }) +
        '/?$'
    );
    OG.routes.push({ rx: rx, keys: keys, fn: fn });
  };
  OG.go = function (path, replace) {
    var url = '/shop' + (path === '/' ? '' : path);
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    return OG.render();
  };
  var rendering = 0;
  OG.render = function () {
    var path = location.pathname.replace(/^\/shop/, '').replace(/\/$/, '') || '/';
    var q = new URLSearchParams(location.search),
      app = OG.$('#app'),
      my = ++rendering;
    // Sign-in wall: the store is members-only, and only for people who have confirmed their email.
    // Visitors can reach the account pages; a new customer who has not typed their code can reach only /verify.
    var open = /^\/(login|register|forgot|reset|terms|privacy|returns)$/.test(path);
    var unconfirmed = !!OG.user && !OG.user.emailVerified;
    document.body.classList.toggle('gated', !OG.user || unconfirmed);
    if (unconfirmed && path !== '/verify') {
      var wanted = path !== '/' && !open ? location.pathname + location.search : '';
      history.replaceState(
        null,
        '',
        '/shop/verify' + (wanted ? '?next=' + encodeURIComponent(wanted) : '')
      );
      path = '/verify';
      q = new URLSearchParams(location.search);
    } else if (!OG.user && (!open || path === '/verify')) {
      history.replaceState(
        null,
        '',
        '/shop/login?next=' + encodeURIComponent(location.pathname + location.search)
      );
      path = '/login';
      q = new URLSearchParams(location.search);
    }
    for (var i = 0; i < OG.routes.length; i++) {
      var m = OG.routes[i].rx.exec(path);
      if (!m) continue;
      var params = {};
      OG.routes[i].keys.forEach(function (k, j) {
        params[k] = decodeURIComponent(m[j + 1]);
      });
      document.title = 'OG Studio — Store';
      window.scrollTo(0, 0);
      var res;
      try {
        res = OG.routes[i].fn(params, q);
      } catch (e) {
        console.error(e);
        res = null;
      }
      return Promise.resolve(res)
        .then(function (node) {
          if (my !== rendering) return;
          OG.clear(app);
          if (node) {
            node.classList.add('view');
            app.appendChild(node);
          }
          app.focus({ preventScroll: true });
          OG.ui.navMark();
        })
        .catch(function (e) {
          if (my !== rendering) return;
          OG.clear(app);
          app.appendChild(OG.errorView(e));
        });
    }
    OG.clear(app);
    app.appendChild(OG.notFound());
    return Promise.resolve();
  };
  OG.notFound = function () {
    return h(
      'div',
      { class: 'wrap view empty' },
      h('h3', null, 'Page not found'),
      h('p', null, 'That page does not exist.'),
      h('br'),
      h('a', { class: 'btn', href: '/shop/', 'data-link': '' }, 'Back to the store')
    );
  };
  OG.errorView = function (e) {
    return h(
      'div',
      { class: 'wrap view empty' },
      h('h3', null, e && e.offline ? 'You are offline' : 'Something went wrong'),
      h('p', null, e && e.message ? e.message : 'Please try again.'),
      h('br'),
      h(
        'button',
        {
          class: 'btn',
          onclick: function () {
            OG.render();
          },
        },
        'Try again'
      )
    );
  };
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[data-link]');
    if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    var u = new URL(a.href, location.origin);
    if (u.origin !== location.origin || u.pathname.indexOf('/shop') !== 0) return;
    e.preventDefault();
    OG.closeAll();
    history.pushState(null, '', u.pathname + u.search);
    OG.render();
  });
  window.addEventListener('popstate', function () {
    OG.closeAll();
    OG.render();
  });
  OG.link = function (href, cls, kids) {
    return h(
      'a',
      { href: '/shop' + (href === '/' ? '' : href), class: cls || null, 'data-link': '' },
      kids
    );
  };

  // Overlays
  OG.closeAll = function () {
    ['drawer', 'modal', 'palette'].forEach(function (id) {
      var el = OG.$('#' + id);
      el.hidden = true;
      OG.clear(el);
    });
    document.body.style.overflow = '';
  };
  OG.openOverlay = function (id, content, onKey) {
    var el = OG.$('#' + id);
    OG.clear(el);
    el.appendChild(content);
    el.hidden = false;
    document.body.style.overflow = 'hidden';
    el.onclick = function (e) {
      if (e.target === el) OG.closeAll();
    };
    var f = el.querySelector('input,button,select,textarea,a');
    if (f)
      setTimeout(function () {
        f.focus();
      }, 30);
  };
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') OG.closeAll();
  });

  // Helper widgets
  OG.field = function (label, input, err) {
    return h('label', { class: 'field' }, h('span', null, label), input, err || null);
  };
  OG.busy = function (btn, on) {
    btn.disabled = on;
    btn.classList.toggle('load', on);
  };
  OG.countdown = function (ts, onDone) {
    var el = h('div', { class: 'cd' }, '--');
    var iv;
    function tick() {
      var s = Math.max(0, Math.floor((ts - Date.now()) / 1000));
      if (!el.isConnected && iv) {
        clearInterval(iv);
        return;
      }
      var d = Math.floor(s / 86400),
        hr = Math.floor((s % 86400) / 3600),
        m = Math.floor((s % 3600) / 60),
        sec = s % 60,
        p = function (n) {
          return ('0' + n).slice(-2);
        };
      el.textContent = (d ? d + 'd ' : '') + p(hr) + ':' + p(m) + ':' + p(sec);
      if (!s) {
        clearInterval(iv);
        onDone && onDone();
      }
    }
    tick();
    iv = setInterval(tick, 1000);
    return el;
  };
})();
