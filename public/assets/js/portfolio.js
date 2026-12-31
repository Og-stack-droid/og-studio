(function () {
  'use strict';
  var $ = function (s, r) {
    return (r || document).querySelector(s);
  };
  var $$ = function (s, r) {
    return Array.prototype.slice.call((r || document).querySelectorAll(s));
  };
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var fine = window.matchMedia && matchMedia('(hover:hover) and (pointer:fine)').matches;
  document.getElementById('yr').textContent = new Date().getFullYear();

  // ---------- 3D scene
  var canvas = $('#gl'),
    gl = null;
  try {
    gl = window.OGGL ? window.OGGL(canvas) : null;
  } catch (e) {
    gl = null;
  }
  if (!gl) document.documentElement.classList.add('no-gl');

  var sections = $$('[data-morph]');
  function sectionState() {
    if (!gl) return;
    var mid = window.innerHeight * 0.5,
      cur = sections[0],
      next = null;
    for (var i = 0; i < sections.length; i++) {
      var r = sections[i].getBoundingClientRect();
      if (r.top <= mid) {
        cur = sections[i];
        next = sections[i + 1] || null;
      }
    }
    var a = cur.dataset,
      morph = parseFloat(a.morph),
      off = a.off.split(',').map(parseFloat),
      sc = parseFloat(a.scale);
    if (next) {
      var cr = cur.getBoundingClientRect(),
        nr = next.getBoundingClientRect();
      var t = Math.min(1, Math.max(0, (mid - cr.top) / Math.max(1, nr.top - cr.top)));
      t = t * t * (3 - 2 * t);
      var n = next.dataset,
        no = n.off.split(',').map(parseFloat);
      morph += (parseFloat(n.morph) - morph) * t;
      sc += (parseFloat(n.scale) - sc) * t;
      off = [off[0] + (no[0] - off[0]) * t, off[1] + (no[1] - off[1]) * t];
    }
    var narrow = window.innerWidth < 720;
    gl.set({ morph: morph, off: narrow ? [0, 0] : off, scale: narrow ? sc * 0.8 : sc });
  }

  // ---------- pointer
  var mx = 0,
    my = 0,
    cx = 0,
    cy = 0;
  window.addEventListener(
    'pointermove',
    function (e) {
      mx = e.clientX;
      my = e.clientY;
      if (gl)
        gl.set({
          mouse: [(e.clientX / innerWidth - 0.5) * 2, (e.clientY / innerHeight - 0.5) * 2],
        });
    },
    { passive: true }
  );
  window.addEventListener('pointerdown', function () {
    if (gl) gl.set({ pulse: 1 });
  });
  window.addEventListener('deviceorientation', function (e) {
    if (gl && e.gamma !== null && !fine)
      gl.set({
        mouse: [
          Math.max(-1, Math.min(1, e.gamma / 35)),
          Math.max(-1, Math.min(1, (e.beta - 45) / 35)),
        ],
      });
  });

  var cursor = $('#cursor');
  if (fine && !reduce) {
    cursor.classList.add('on');
    (function loop() {
      cx += (mx - cx) * 0.22;
      cy += (my - cy) * 0.22;
      cursor.style.transform = 'translate(' + cx + 'px,' + cy + 'px)';
      requestAnimationFrame(loop);
    })();
    document.addEventListener('pointerover', function (e) {
      cursor.classList.toggle('big', !!(e.target.closest && e.target.closest('a,button,[data-m]')));
    });
    // magnetic buttons
    $$('.btn,.pill').forEach(function (el) {
      el.addEventListener('pointermove', function (e) {
        var r = el.getBoundingClientRect();
        el.style.transform =
          'translate(' +
          (e.clientX - r.left - r.width / 2) * 0.25 +
          'px,' +
          (e.clientY - r.top - r.height / 2) * 0.35 +
          'px)';
      });
      el.addEventListener('pointerleave', function () {
        el.style.transform = '';
      });
    });
  }

  // ---------- 3D tilt cards
  if (fine && !reduce)
    $$('.tilt').forEach(function (el) {
      el.addEventListener('pointermove', function (e) {
        var r = el.getBoundingClientRect(),
          x = (e.clientX - r.left) / r.width - 0.5,
          y = (e.clientY - r.top) / r.height - 0.5;
        el.style.transform =
          'rotateY(' + x * 14 + 'deg) rotateX(' + -y * 14 + 'deg) translateZ(14px)';
      });
      el.addEventListener('pointerleave', function () {
        el.style.transform = '';
      });
    });

  // ---------- reveal on scroll, manifesto words, counters
  var io =
    'IntersectionObserver' in window
      ? new IntersectionObserver(
          function (es) {
            es.forEach(function (e) {
              if (e.isIntersecting) {
                e.target.classList.add('in');
                io.unobserve(e.target);
                if (e.target.dataset.count) count(e.target);
              }
            });
          },
          { threshold: 0.15 }
        )
      : null;
  $$('.reveal').forEach(function (el) {
    if (io) io.observe(el);
    else el.classList.add('in');
  });
  $$('.stats b').forEach(function (b) {
    if (io) io.observe(b);
    else b.textContent = b.dataset.count;
  });
  function count(el) {
    var to = +el.dataset.count,
      t0 = performance.now(),
      dur = 1800;
    (function step(now) {
      var p = Math.min(1, (now - t0) / dur);
      el.textContent = Math.round(to * (1 - Math.pow(1 - p, 4))).toLocaleString();
      if (p < 1) requestAnimationFrame(step);
    })(t0);
  }
  var man = $('#manifesto'),
    words = [];
  if (man) {
    var txt = man.textContent;
    man.textContent = '';
    txt.split(' ').forEach(function (w, i) {
      var s = document.createElement('span');
      s.className = 'w';
      s.textContent = w;
      man.appendChild(s);
      man.appendChild(document.createTextNode(' '));
      words.push(s);
    });
  }
  function manifesto() {
    if (!man) return;
    var r = man.getBoundingClientRect(),
      p = (innerHeight * 0.85 - r.top) / (r.height + innerHeight * 0.3);
    var n = Math.floor(Math.max(0, Math.min(1, p)) * words.length * 1.15);
    words.forEach(function (w, i) {
      w.classList.toggle('on', i < n);
    });
  }

  // ---------- nav
  var nav = $('#nav'),
    lastY = 0,
    burger = $('#burger'),
    navLinks = $('.nav nav');
  burger.addEventListener('click', function () {
    var o = navLinks.classList.toggle('open');
    burger.setAttribute('aria-expanded', o);
  });
  $$('.nav nav a').forEach(function (a) {
    a.addEventListener('click', function () {
      navLinks.classList.remove('open');
      burger.setAttribute('aria-expanded', 'false');
    });
  });
  var ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      ticking = false;
      var y = window.scrollY;
      nav.classList.toggle('solid', y > 40);
      nav.classList.toggle('hide', y > lastY && y > 400 && !navLinks.classList.contains('open'));
      lastY = y;
      sectionState();
      manifesto();
    });
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);

  // ---------- contact form
  var form = $('#contactForm'),
    msg = $('#formMsg'),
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
  botPrefetch();
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    msg.className = 'form-msg';
    if (form.website.value) {
      msg.textContent = 'Thanks — message sent.';
      return;
    } // honeypot
    if (!form.checkValidity()) {
      msg.className = 'form-msg err';
      msg.textContent = 'Please fill in every field correctly.';
      return;
    }
    var btn = form.querySelector('button');
    btn.disabled = true;
    msg.textContent = 'Sending…';
    (botTok ? Promise.resolve() : botPrefetch())
      .then(function () {
        return new Promise(function (res) {
          setTimeout(res, Math.max(0, 1500 - (Date.now() - botAt)));
        });
      })
      .then(function () {
        var t = botTok;
        botTok = null;
        return fetch('/api/contact', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-OG-Client': '1' },
          body: JSON.stringify({
            name: form.name.value,
            email: form.email.value,
            subject: 'Portfolio enquiry',
            message: form.message.value,
            bt: t,
            website: '',
          }),
        });
      })
      .then(function (r) {
        return r.json().then(function (j) {
          return { ok: r.ok, j: j };
        });
      })
      .then(function (x) {
        if (x.ok) {
          msg.textContent = 'Thanks — we will reply within a day.';
          form.reset();
        } else {
          msg.className = 'form-msg err';
          msg.textContent = x.j.message || 'Something went wrong.';
        }
      })
      .catch(function () {
        msg.className = 'form-msg err';
        msg.textContent = 'Network error. Please try again.';
      })
      .then(function () {
        btn.disabled = false;
        botPrefetch();
      });
  });

  // ---------- loader: real progress = fonts + first frames + key images
  var loader = $('#loader'),
    cnt = $('#ldCount'),
    bar = $('#ldBar'),
    shown = 0,
    target = 0,
    finished = false,
    minDone = false;
  setTimeout(function () {
    minDone = true;
  }, 1900);
  var jobs = 0,
    doneJobs = 0;
  function job(p) {
    jobs++;
    p.then(
      function () {
        doneJobs++;
        target = Math.max(target, Math.round((doneJobs / jobs) * 90));
      },
      function () {
        doneJobs++;
      }
    );
  }
  if (document.fonts && document.fonts.ready) job(document.fonts.ready);
  job(
    new Promise(function (r) {
      if (document.readyState === 'complete') r();
      else window.addEventListener('load', r);
    })
  );
  ['/assets/products/p01-a.webp', '/assets/products/p02-b.webp'].forEach(function (src) {
    job(
      new Promise(function (r) {
        var i = new Image();
        i.onload = i.onerror = r;
        i.src = src;
      })
    );
  });
  setTimeout(function () {
    target = 100;
  }, 4500); // never trap a visitor on slow connections
  (function tick() {
    var goal = minDone && doneJobs >= jobs ? 100 : Math.min(target, 96);
    shown += (goal - shown) * 0.08 + (goal > shown ? 0.4 : 0);
    if (shown > goal) shown = goal;
    var n = Math.round(shown);
    cnt.textContent = ('00' + n).slice(-3 + (n > 99 ? 1 : 0));
    bar.style.width = n + '%';
    if (n >= 100 && !finished) {
      finished = true;
      finish();
      return;
    }
    requestAnimationFrame(tick);
  })();
  function finish() {
    cnt.textContent = '100';
    bar.style.width = '100%';
    setTimeout(function () {
      loader.classList.add('done');
      document.body.classList.remove('is-loading');
      if (gl) {
        sectionState();
        gl.snap();
        gl.set({ pulse: 1 });
      }
      document.documentElement.classList.add('ready');
      $$('.hero .reveal').forEach(function (el, i) {
        setTimeout(
          function () {
            el.classList.add('in');
          },
          500 + i * 140
        );
      });
      setTimeout(function () {
        loader.classList.add('gone');
      }, 1300);
    }, 350);
  }
  sectionState();
  manifesto();
})();
