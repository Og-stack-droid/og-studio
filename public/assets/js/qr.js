/* Minimal QR code generator (byte mode, error correction M, versions 1-10). Draws to a <canvas>. No dependencies. */
(function (root) {
  'use strict';
  var ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
    BLK = [0, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5];
  function raw(v) {
    var r = (16 * v + 128) * v + 64;
    if (v >= 2) {
      var n = Math.floor(v / 7) + 2;
      r -= (25 * n - 10) * n - 55;
      if (v >= 7) r -= 36;
    }
    return r;
  }
  function gmul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }
  function rs(data, d) {
    var div = [];
    for (var i = 0; i < d; i++) div.push(0);
    div[d - 1] = 1;
    var root = 1;
    for (i = 0; i < d; i++) {
      for (var j = 0; j < d; j++) {
        div[j] = gmul(div[j], root);
        if (j + 1 < d) div[j] ^= div[j + 1];
      }
      root = gmul(root, 2);
    }
    var res = div.map(function () {
      return 0;
    });
    data.forEach(function (b) {
      var f = b ^ res.shift();
      res.push(0);
      div.forEach(function (c, k) {
        res[k] ^= gmul(c, f);
      });
    });
    return res;
  }
  function utf8(s) {
    return Array.prototype.slice.call(new TextEncoder().encode(s));
  }
  function make(text) {
    var bytes = utf8(text),
      v,
      cap;
    for (v = 1; v <= 10; v++) {
      cap = Math.floor(raw(v) / 8) - ECC[v] * BLK[v];
      if (4 + (v < 10 ? 8 : 16) + 8 * bytes.length <= cap * 8) break;
    }
    if (v > 10) throw new Error('Text too long for QR');
    var bits = [];
    function put(val, n) {
      for (var i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }
    put(4, 4);
    put(bytes.length, v < 10 ? 8 : 16);
    bytes.forEach(function (b) {
      put(b, 8);
    });
    put(0, Math.min(4, cap * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    for (var pad = 0xec; bits.length < cap * 8; pad ^= 0xec ^ 0x11) put(pad, 8);
    var data = [];
    for (var i = 0; i < bits.length; i += 8) {
      var x = 0;
      for (var k = 0; k < 8; k++) x = (x << 1) | bits[i + k];
      data.push(x);
    }
    // error correction + interleave
    var nb = BLK[v],
      el = ECC[v],
      rc = Math.floor(raw(v) / 8),
      ns = nb - (rc % nb),
      sl = Math.floor(rc / nb),
      blocks = [],
      p = 0;
    for (i = 0; i < nb; i++) {
      var dat = data.slice(p, p + sl - el + (i < ns ? 0 : 1));
      p += dat.length;
      var e = rs(dat, el);
      if (i < ns) dat.push(0);
      blocks.push(dat.concat(e));
    }
    var all = [];
    for (i = 0; i < blocks[0].length; i++)
      blocks.forEach(function (b, j) {
        if (i !== sl - el || j >= ns) all.push(b[i]);
      });
    // matrix
    var size = v * 4 + 17,
      m = [],
      fn = [];
    for (i = 0; i < size; i++) {
      m.push(new Array(size).fill(false));
      fn.push(new Array(size).fill(false));
    }
    function setF(x, y, c) {
      m[y][x] = c;
      fn[y][x] = true;
    }
    for (i = 0; i < size; i++) {
      setF(6, i, i % 2 === 0);
      setF(i, 6, i % 2 === 0);
    }
    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++)
        for (var dx = -4; dx <= 4; dx++) {
          var xx = cx + dx,
            yy = cy + dy;
          if (xx >= 0 && xx < size && yy >= 0 && yy < size) {
            var d = Math.max(Math.abs(dx), Math.abs(dy));
            setF(xx, yy, d !== 2 && d !== 4);
          }
        }
    }
    finder(3, 3);
    finder(size - 4, 3);
    finder(3, size - 4);
    var ap = [];
    if (v > 1) {
      var na = Math.floor(v / 7) + 2,
        step = Math.ceil((v * 4 + 4) / (na * 2 - 2)) * 2;
      ap = [6];
      for (var pos = size - 7; ap.length < na; pos -= step) ap.splice(1, 0, pos);
    }
    ap.forEach(function (a, ia) {
      ap.forEach(function (b, ib) {
        if (
          (ia === 0 && ib === 0) ||
          (ia === 0 && ib === ap.length - 1) ||
          (ia === ap.length - 1 && ib === 0)
        )
          return;
        for (var dy = -2; dy <= 2; dy++)
          for (var dx = -2; dx <= 2; dx++)
            setF(b + dx, a + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });
    function fmt(mask) {
      var d = mask,
        r = d;
      for (var q = 0; q < 10; q++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      var b = ((d << 10) | r) ^ 0x5412;
      function g(n) {
        return ((b >>> n) & 1) !== 0;
      }
      for (var q2 = 0; q2 <= 5; q2++) setF(8, q2, g(q2));
      setF(8, 7, g(6));
      setF(8, 8, g(7));
      setF(7, 8, g(8));
      for (q2 = 9; q2 < 15; q2++) setF(14 - q2, 8, g(q2));
      for (q2 = 0; q2 < 8; q2++) setF(size - 1 - q2, 8, g(q2));
      for (q2 = 8; q2 < 15; q2++) setF(8, size - 15 + q2, g(q2));
      setF(8, size - 8, true);
    }
    fmt(0);
    if (v >= 7) {
      var r2 = v;
      for (i = 0; i < 12; i++) r2 = (r2 << 1) ^ ((r2 >>> 11) * 0x1f25);
      var vb = (v << 12) | r2;
      for (i = 0; i < 18; i++) {
        var c = ((vb >>> i) & 1) !== 0,
          a = size - 11 + (i % 3),
          bb = Math.floor(i / 3);
        setF(a, bb, c);
        setF(bb, a, c);
      }
    }
    var idx = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++)
        for (var j = 0; j < 2; j++) {
          var x = right - j,
            y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
          if (!fn[y][x] && idx < all.length * 8) {
            m[y][x] = ((all[idx >>> 3] >>> (7 - (idx & 7))) & 1) !== 0;
            idx++;
          }
        }
    }
    var MASK = [
      function (x, y) {
        return (x + y) % 2 === 0;
      },
      function (x, y) {
        return y % 2 === 0;
      },
      function (x) {
        return x % 3 === 0;
      },
      function (x, y) {
        return (x + y) % 3 === 0;
      },
      function (x, y) {
        return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
      },
      function (x, y) {
        return ((x * y) % 2) + ((x * y) % 3) === 0;
      },
      function (x, y) {
        return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      },
      function (x, y) {
        return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
      },
    ];
    function apply(k) {
      for (var y = 0; y < size; y++)
        for (var x = 0; x < size; x++) if (!fn[y][x] && MASK[k](x, y)) m[y][x] = !m[y][x];
    }
    function penalty() {
      var s = 0,
        dark = 0,
        y,
        x,
        run;
      for (y = 0; y < size; y++) {
        run = 1;
        for (x = 1; x < size; x++) {
          if (m[y][x] === m[y][x - 1]) {
            run++;
            if (run === 5) s += 3;
            else if (run > 5) s++;
          } else run = 1;
        }
      }
      for (x = 0; x < size; x++) {
        run = 1;
        for (y = 1; y < size; y++) {
          if (m[y][x] === m[y - 1][x]) {
            run++;
            if (run === 5) s += 3;
            else if (run > 5) s++;
          } else run = 1;
        }
      }
      for (y = 0; y < size - 1; y++)
        for (x = 0; x < size - 1; x++)
          if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1])
            s += 3;
      for (y = 0; y < size; y++) for (x = 0; x < size; x++) if (m[y][x]) dark++;
      return s + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
    }
    var best = 0,
      bp = Infinity;
    for (var mk = 0; mk < 8; mk++) {
      apply(mk);
      fmt(mk);
      var pe = penalty();
      if (pe < bp) {
        bp = pe;
        best = mk;
      }
      apply(mk);
    }
    apply(best);
    fmt(best);
    return m;
  }
  root.OGQR = {
    matrix: make,
    canvas: function (text, scale) {
      var m = make(text),
        s = scale || 5,
        q = 4,
        n = m.length,
        c = document.createElement('canvas');
      c.width = c.height = (n + q * 2) * s;
      var g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = '#000';
      for (var y = 0; y < n; y++)
        for (var x = 0; x < n; x++) if (m[y][x]) g.fillRect((x + q) * s, (y + q) * s, s, s);
      c.setAttribute('role', 'img');
      c.setAttribute('aria-label', 'QR code to scan with your authenticator app');
      c.className = 'qr';
      return c;
    },
  };
  if (typeof module !== 'undefined') module.exports = root.OGQR;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
