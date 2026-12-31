(function () {
  'use strict';
  var OG = window.OG;
  OG.setTheme(!!OG.ls.get('og_light', false));
  document.addEventListener('keydown', function (e) {
    var t = e.target,
      typing = t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (!typing && e.key === '/')) {
      e.preventDefault();
      OG.openPalette();
    }
  });
  function setOffline() {
    OG.$('#offline').hidden = navigator.onLine;
  }
  window.addEventListener('online', function () {
    setOffline();
    OG.toast('Back online');
  });
  window.addEventListener('offline', setOffline);
  setOffline();

  // PWA install prompt (shown once, dismissible)
  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    if (OG.ls.get('og_install_dismissed', false)) return;
    setTimeout(function () {
      var bar = OG.h(
        'div',
        { class: 'install', role: 'dialog', 'aria-label': 'Install app' },
        OG.h('span', null, 'Install OG Studio for faster shopping'),
        OG.h(
          'button',
          {
            onclick: function () {
              bar.remove();
              deferred.prompt();
              deferred = null;
            },
          },
          'Install'
        ),
        OG.h(
          'button',
          {
            'aria-label': 'Dismiss',
            onclick: function () {
              OG.ls.set('og_install_dismissed', true);
              bar.remove();
            },
          },
          '✕'
        )
      );
      document.body.appendChild(bar);
    }, 8000);
  });
  window.addEventListener('appinstalled', function () {
    OG.toast('OG Studio installed');
  });

  if ('serviceWorker' in navigator)
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/shop/sw.js', { scope: '/shop/' }).catch(function () {});
    });

  Promise.all([
    OG.api('/config').catch(function () {
      return OG.ls.get('og_cfg', null);
    }),
    OG.api('/me').catch(function () {
      return { user: null };
    }),
  ])
    .then(function (r) {
      OG.cfg = r[0] || {
        store_name: 'OG Studio',
        tagline: '',
        announcement: '',
        shipping_fee: 0,
        free_shipping_over: 0,
        points_enabled: true,
        maintenance: false,
      };
      OG.ls.set('og_cfg', OG.cfg);
      if (r[1] && r[1].user) OG.setUser(r[1].user, r[1].csrf);
      OG.checkPendingPayment();
      if (OG.cfg.announcement) {
        var a = OG.$('#announce');
        a.textContent = OG.cfg.announcement;
        a.hidden = false;
      }
      return OG.loadWish();
    })
    .then(function () {
      OG.ui.header();
      OG.ui.footer();
      return OG.render();
    })
    .catch(function (e) {
      console.error(e);
    })
    .then(function () {
      setTimeout(function () {
        OG.$('#boot').classList.add('off');
      }, 450);
    });
  if (OG.cfg === null) OG.cfg = null;
})();
