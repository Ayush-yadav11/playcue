/* Motion for PlayCue.

   1. The loader, on every refresh: a ball of square pixels breaks apart and the
      pixels are drawn into a lotus, petals opening in order from the middle out
      around a bright core, held open for a beat, then the site opens underneath.
      It draws on its own canvas over the page, takes no taps, is capped at two
      seconds with a hard timeout, and is skipped under reduced motion.

   2. The small gamified beats: a pixel burst when a song is named, a red shake
      when a guess is wrong, a score that ticks up in place. All of it moves
      transform, opacity or canvas pixels, never layout, so it stays smooth on
      a mid-range phone. */
(function () {
  'use strict';

  var reduce = false;
  try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  /* the whole sequence, and the hard stop after it */
  var LOADER_MS = 1960;
  var LOADER_HARD_MS = 2000;

  if (!reduce) {
    try { intro(); } catch (e) { /* the site is already underneath */ }
  }

  function intro() {
    if (!document.body) return;
    var host = document.createElement('div');
    host.id = 'intro';
    host.setAttribute('aria-hidden', 'true');
    /* no pointer events: even while it plays, the page below answers taps */
    host.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:9999;background:#0a0a0b;overflow:hidden;opacity:1;pointer-events:none;';
    var cv = document.createElement('canvas');
    cv.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;display:block;';
    host.appendChild(cv);
    document.body.appendChild(host);

    var ctx = cv.getContext('2d', { alpha: false });
    if (!ctx) { host.remove(); return; }

    var done = false;
    var raf = 0;
    var stop = setTimeout(finish, LOADER_HARD_MS);

    function finish() {
      if (done) return;
      done = true;
      clearTimeout(stop);
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      host.style.transition = 'opacity 200ms ease';
      host.style.opacity = '0';
      setTimeout(function () {
        if (host.parentNode) host.parentNode.removeChild(host);
        document.dispatchEvent(new CustomEvent('playcue:loader-done'));
      }, 220);
    }

    var W = 0, H = 0, dpr = 1, cx = 0, cy = 0, R = 90, LOT = 120;
    var N = 0;
    var ball = null;     // x, y on the ball
    var burst = null;    // where a pixel flies when the ball lets go
    var dust = null;     // where it starts
    var pxSize = null;
    var petal = null;    // which petal a pixel belongs to, -1 for the core
    var along = null;    // 0 at the base of the petal, 1 at its point
    var across = null;   // -1 to 1 across the petal
    var bright = null;   // edge pixels read brighter than the inside
    var tone = null;     // 1 = orange

    var PETALS = 7;
    var COS = [];
    var SIN = [];
    var SPREAD = 0.27;   // radians between petals

    function build() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth;
      H = window.innerHeight;
      cv.width = Math.max(1, Math.round(W * dpr));
      cv.height = Math.max(1, Math.round(H * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx = W / 2;
      cy = H / 2;
      R = Math.min(W, H) * 0.15;
      LOT = Math.min(W, H) * 0.30;

      N = W < 480 ? 980 : 1300;
      ball = new Float32Array(N * 2);
      burst = new Float32Array(N * 2);
      dust = new Float32Array(N * 2);
      pxSize = new Float32Array(N);
      petal = new Int8Array(N);
      along = new Float32Array(N);
      across = new Float32Array(N);
      bright = new Float32Array(N);
      tone = new Uint8Array(N);

      for (var p = 0; p < PETALS; p++) {
        var a = (p - (PETALS - 1) / 2) * SPREAD;
        COS[p] = Math.cos(a);
        SIN[p] = Math.sin(a);
      }

      var coreN = Math.round(N * 0.11);
      for (var i = 0; i < N; i++) {
        var o = i * 2;

        /* the ball: a solid volume, so the middle reads as bright mass */
        var y = 1 - (i / (N - 1)) * 2;
        var r = Math.sqrt(Math.max(0, 1 - y * y));
        var phi = i * 2.39996323;
        var rf = Math.pow(Math.random(), 0.45);
        ball[o] = Math.cos(phi) * r * rf;
        ball[o + 1] = y * rf;

        /* the dust it starts as, well outside the ball */
        var a2 = Math.random() * Math.PI * 2;
        var rad = (0.9 + Math.random() * 1.5) * R * 1.8;
        dust[o] = cx + Math.cos(a2) * rad * 1.25;
        dust[o + 1] = cy + Math.sin(a2) * rad * 0.75;

        /* the burst: out and up, then it is caught by a petal */
        var b = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
        var sp = R * (0.5 + Math.random() * 0.85);
        burst[o] = cx + ball[o] * R + Math.cos(b) * sp;
        burst[o + 1] = cy + ball[o + 1] * R + Math.sin(b) * sp;

        pxSize[i] = 1.6 + Math.random() * 1.8;
        tone[i] = i % 13 === 0 ? 1 : 0;

        if (i < coreN) {
          /* the bright heart of the flower */
          petal[i] = -1;
          var ca = Math.random() * Math.PI * 2;
          var cr = Math.sqrt(Math.random());
          along[i] = Math.cos(ca) * cr;
          across[i] = Math.sin(ca) * cr;
          bright[i] = 1;
        } else {
          /* a petal: a pointed leaf, filled, with a brighter edge */
          var pi = (i - coreN) % PETALS;
          petal[i] = pi;
          var t = ((i * 2654435761) % 1000) / 1000;
          var pick = ((i * 7919) % 100) / 100;
          if (pick < 0.55) {
            /* the outline: what makes a petal a petal rather than a spray */
            along[i] = t;
            across[i] = (i & 1) ? 1 : -1;
            bright[i] = 1;
          } else {
            /* the inside, dim enough that the outline wins */
            along[i] = t;
            across[i] = (Math.random() * 2 - 1) * 0.92;
            bright[i] = 0.34 + 0.20 * (1 - Math.abs(across[i]));
          }
        }
      }
    }

    function resize() { build(); }
    resize();
    window.addEventListener('resize', resize);

    /* the beats, in milliseconds */
    var T_GATHER = 380;   // dust into the ball
    var T_HOLD = 540;     // the ball breathes
    var T_BREAK = 760;    // it lets go
    var T_OPEN = 780;     // the petals begin, centre first
    var OPEN_STEP = 62;   // each pair of petals starts this much later
    var OPEN_TRAVEL = 430;
    var T_FADE = 1800;    // the open flower is held until here
    var PETAL_LEN = 0.0;

    var SIN256 = new Float32Array(256);
    for (var q = 0; q < 256; q++) SIN256[q] = Math.sin((q / 256) * Math.PI * 2);

    function ease(x) { return 1 - Math.pow(1 - x, 3); }
    function clamp(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
    function lerp(a, b, t) { return a + (b - a) * t; }

    /* the clock starts at the first painted frame, so a slow first paint
       cannot eat the animation; the hard stop above still ends it at two
       seconds whatever happens */
    var t0 = 0;
    var faded = false;

    function frame(now) {
      if (done) return;
      if (!t0) t0 = now;
      var t = now - t0;
      if (t >= LOADER_MS) { finish(); return; }

      if (t >= T_FADE && !faded) {
        faded = true;
        host.style.transition = 'opacity 200ms ease';
        host.style.opacity = '0.001';
      }

      ctx.fillStyle = '#0a0a0b';
      ctx.fillRect(0, 0, W, H);

      var g = ease(clamp(t / T_GATHER));
      var brk = ease(clamp((t - T_HOLD) / (T_BREAK - T_HOLD)));
      var ti = (t * 0.9) | 0;
      var baseY = cy + LOT * 0.40;
      var petalLen = LOT * 1.22;
      var petalWide = LOT * 0.21;

      /* the heart of the flower, drawn under the pixels so they read as
         sitting in light */
      if (t > T_OPEN) {
        var glowIn = clamp((t - T_OPEN) / OPEN_TRAVEL);
        var gl = ctx.createRadialGradient(cx, baseY - LOT * 0.06, 0, cx, baseY - LOT * 0.06, LOT * 0.30);
        gl.addColorStop(0, 'rgba(255,255,255,' + (0.22 * glowIn).toFixed(3) + ')');
        gl.addColorStop(0.5, 'rgba(255,255,255,' + (0.06 * glowIn).toFixed(3) + ')');
        gl.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = gl;
        ctx.fillRect(cx - LOT * 0.3, baseY - LOT * 0.36, LOT * 0.6, LOT * 0.6);
      }

      /* five brightness steps per colour: a few fillStyle changes a frame
         instead of one per pixel */
      var buckets = [[], [], [], [], [], [], [], [], [], []];

      for (var i = 0; i < N; i++) {
        var o = i * 2;
        var px, py, op = 1;

        if (t < T_BREAK) {
          /* dust gathers into the ball, which then ripples */
          var ripple = 1 + 0.045 * SIN256[(i + ti) & 255] * (1 - g * 0.4);
          px = lerp(dust[o], cx + ball[o] * R * ripple, g);
          py = lerp(dust[o + 1], cy + ball[o + 1] * R * ripple, g);
        } else {
          var p = petal[i];
          var tx, ty;
          if (p < 0) {
            /* the core */
            op = ease(clamp((t - T_OPEN) / OPEN_TRAVEL));
            tx = cx + along[i] * LOT * 0.15;
            ty = baseY - LOT * 0.06 + across[i] * LOT * 0.10;
          } else {
            /* the petals open in order, the middle pair first */
            op = ease(clamp((t - (T_OPEN + Math.abs(p - (PETALS - 1) / 2) * OPEN_STEP)) / OPEN_TRAVEL));
            var tt = along[i];
            var width = Math.sin(Math.PI * Math.pow(tt, 0.8));
            var lx = across[i] * width * petalWide;
            var ly = -tt * petalLen;
            var scale = 0.30 + 0.70 * op;
            tx = cx + (lx * COS[p] - ly * SIN[p]) * scale;
            ty = baseY + (lx * SIN[p] + ly * COS[p]) * scale;
          }
          var bx = lerp(cx + ball[o] * R, burst[o], brk);
          var by = lerp(cy + ball[o + 1] * R, burst[o + 1], brk);
          px = lerp(bx, tx, op);
          py = lerp(by, ty, op);
        }

        var alpha = bright[i] * op;
        if (t < T_GATHER) alpha *= 0.25 + 0.75 * g;
        if (t > T_FADE) alpha *= clamp(1 - (t - T_FADE) / (LOADER_MS - T_FADE));

        var bk = (alpha * 5) | 0;
        if (bk > 4) bk = 4;
        if (bk < 1) continue;
        buckets[bk * 2 + tone[i]].push(px | 0, py | 0, pxSize[i]);
      }

      for (var k = 0; k < 10; k++) {
        var arr = buckets[k];
        if (!arr.length) continue;
        var a3 = (((k >> 1) + 1) / 5).toFixed(2);
        ctx.fillStyle = (k & 1) ? 'rgba(255,106,31,' + a3 + ')' : 'rgba(244,244,245,' + a3 + ')';
        for (var j = 0; j < arr.length; j += 3) {
          var s2 = arr[j + 2];
          ctx.fillRect(arr[j], arr[j + 1], s2, s2);
        }
      }

      raf = requestAnimationFrame(frame);
    }

    raf = requestAnimationFrame(frame);
  }

  /* ---------- the small gamified beats ---------- */

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
    else fn();
  }

  ready(function () {
    try { meteors(); } catch (e) {}
    try { wireScore(); } catch (e) {}
    try { wireReveal(); } catch (e) {}
    try { wireEnd(); } catch (e) {}
  });

  function calm() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }

  /* two faint streaks on long slow paths, built here so the CSS animations run
     on the compositor and cost nothing per frame */
  function meteors() {
    if (calm() || !document.body) return;
    var wrap = document.createElement('div');
    wrap.className = 'meteors';
    wrap.setAttribute('aria-hidden', 'true');
    var a = document.createElement('i');
    a.className = 'meteor a';
    var b = document.createElement('i');
    b.className = 'meteor b';
    wrap.appendChild(a);
    wrap.appendChild(b);
    document.body.insertBefore(wrap, document.body.firstChild);
  }

  function wireScore() {
    var total = document.getElementById('total');
    var line = document.getElementById('scoreLine');
    if (!total || !line || !window.MutationObserver) return;
    var last = total.textContent;
    var timer = 0;
    new MutationObserver(function () {
      var now = total.textContent;
      if (now === last) return;
      last = now;
      line.classList.remove('bump');
      void line.offsetWidth;
      line.classList.add('bump');
      clearTimeout(timer);
      timer = setTimeout(function () { line.classList.remove('bump'); }, 520);
    }).observe(total, { childList: true, characterData: true, subtree: true });
  }

  function wireReveal() {
    var stage = document.getElementById('stage-reveal');
    var badge = document.getElementById('revealBadge');
    if (!stage || !badge || !window.MutationObserver) return;
    var wasHidden = stage.classList.contains('hidden');
    new MutationObserver(function () {
      var hidden = stage.classList.contains('hidden');
      if (hidden === wasHidden) return;
      wasHidden = hidden;
      if (hidden) return;
      if ((badge.textContent || '').trim() === 'Named it') pop(document.getElementById('revealPoints'), 90, 900);
    }).observe(stage, { attributes: true, attributeFilter: ['class'] });
  }

  function wireEnd() {
    var end = document.getElementById('screen-end');
    if (!end || !window.MutationObserver) return;
    var wasHidden = end.classList.contains('hidden');
    new MutationObserver(function () {
      var hidden = end.classList.contains('hidden');
      if (hidden === wasHidden) return;
      wasHidden = hidden;
      if (hidden) return;
      pop(document.querySelector('.final') || end, 200, 1300);
    }).observe(end, { attributes: true, attributeFilter: ['class'] });
  }

  function pop(target, count, life) {
    if (!target || calm()) return;
    var r = target.getBoundingClientRect();
    var W = window.innerWidth, H = window.innerHeight;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var cv = document.createElement('canvas');
    cv.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;z-index:60;pointer-events:none;';
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    var ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    document.body.appendChild(cv);

    var ox = r.left + r.width / 2;
    var oy = r.top + r.height / 2;
    var parts = [];
    var tone = ['#ffffff', '#ffffff', '#d8d8d8', '#9a9a9a'];
    for (var i = 0; i < count; i++) {
      var a = -Math.PI / 2 + (Math.random() - 0.5) * 2.9;
      var sp = 2.0 + Math.random() * 4.2;
      parts.push({
        x: ox + (Math.random() - 0.5) * r.width * 0.6,
        y: oy + (Math.random() - 0.5) * 8,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 1.4,
        s: 3 + Math.round(Math.random() * 3),
        c: tone[i % tone.length]
      });
    }
    var start = performance.now();
    var LIFE = life || 900;
    function tick(now) {
      var p = (now - start) / LIFE;
      if (p >= 1) {
        if (cv.parentNode) cv.parentNode.removeChild(cv);
        return;
      }
      ctx.clearRect(0, 0, W, H);
      ctx.globalAlpha = (1 - p) * (1 - p);
      for (var j = 0; j < parts.length; j++) {
        var q = parts[j];
        q.x += q.vx;
        q.y += q.vy;
        q.vy += 0.3;
        q.vx *= 0.995;
        ctx.fillStyle = q.c;
        ctx.fillRect(q.x | 0, q.y | 0, q.s, q.s);
      }
      ctx.globalAlpha = 1;
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
    setTimeout(function () { if (cv.parentNode) cv.parentNode.removeChild(cv); }, LIFE + 400);
  }
})();
