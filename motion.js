/* Motion for PlayCue.

   1. The loader, on every refresh: a ball of square pixels breaks apart and the
      pixels gather into a lotus, then the site opens underneath. It draws on its
      own canvas over the page, takes no taps, is capped at about two seconds
      with a hard timeout, and is skipped entirely under reduced motion.

   2. The small gamified beats: a pixel burst when a song is named, a red shake
      when a guess is wrong, a score that ticks up in place. All of it moves
      transform, opacity or canvas pixels, never layout, so it stays smooth on
      a mid-range phone. */
(function () {
  'use strict';

  var reduce = false;
  try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  /* the whole sequence, and the hard stop after it */
  var LOADER_MS = 1900;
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
      host.style.transition = 'opacity 220ms ease';
      host.style.opacity = '0';
      setTimeout(function () {
        if (host.parentNode) host.parentNode.removeChild(host);
        document.dispatchEvent(new CustomEvent('playcue:loader-done'));
      }, 240);
    }

    var W = 0, H = 0, dpr = 1, cx = 0, cy = 0, R = 90, LOT = 120;
    var N = 0;
    var ball = null;    // x, y on the ball
    var burst = null;   // where each pixel flies when the ball lets go
    var lotus = null;   // where each pixel settles
    var dust = null;    // where it starts
    var pxSize = null;
    var tone = null;    // 1 = orange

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
      LOT = Math.min(W, H) * 0.34;

      N = W < 480 ? 900 : 1200;
      ball = new Float32Array(N * 2);
      burst = new Float32Array(N * 2);
      lotus = new Float32Array(N * 2);
      dust = new Float32Array(N * 2);
      pxSize = new Float32Array(N);
      tone = new Uint8Array(N);

      var petals = 7;
      var petalLen = LOT * 1.12;
      var petalWide = LOT * 0.46;
      var baseY = cy + LOT * 0.34;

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
        var a = Math.random() * Math.PI * 2;
        var rad = (0.9 + Math.random() * 1.5) * R * 1.8;
        dust[o] = cx + Math.cos(a) * rad * 1.25;
        dust[o + 1] = cy + Math.sin(a) * rad * 0.75;

        /* the burst: out and a little up, then it is caught by the lotus */
        var b = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
        var sp = R * (0.5 + Math.random() * 0.85);
        burst[o] = cx + ball[o] * R + Math.cos(b) * sp;
        burst[o + 1] = cy + ball[o + 1] * R + Math.sin(b) * sp;

        /* the lotus: seven petals fanning up out of one base, and a core */
        if (i % 9 === 0) {
          var ca = Math.random() * Math.PI * 2;
          var cr = Math.sqrt(Math.random()) * LOT * 0.13;
          lotus[o] = cx + Math.cos(ca) * cr;
          lotus[o + 1] = baseY - LOT * 0.06 + Math.sin(ca) * cr * 0.55;
        } else {
          var p = i % petals;
          var t = ((i * 2654435761) % 1000) / 1000;
          var ang = (p - (petals - 1) / 2) * 0.32;
          var lx = Math.sin(Math.PI * t) * petalWide * (1 - 0.28 * t) * (Math.random() * 0.5 + 0.75);
          var ly = -t * petalLen * (0.74 + 0.26 * Math.cos(ang));
          var ca2 = Math.cos(ang), sa2 = Math.sin(ang);
          lotus[o] = cx + lx * ca2 - ly * sa2;
          lotus[o + 1] = baseY + lx * sa2 + ly * ca2;
        }

        pxSize[i] = 1.6 + Math.random() * 1.9;
        tone[i] = i % 11 === 0 ? 1 : 0;
      }
    }

    function resize() { build(); }
    resize();
    window.addEventListener('resize', resize);

    var T_GATHER = 380;
    var T_HOLD = 560;
    var T_BREAK = 830;
    var T_LOTUS = 1500;
    var T_FADE = 1700;

    var SIN = new Float32Array(256);
    for (var q = 0; q < 256; q++) SIN[q] = Math.sin((q / 256) * Math.PI * 2);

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
        host.style.transition = 'opacity 240ms ease';
        host.style.opacity = '0.001';
      }

      ctx.fillStyle = '#0a0a0b';
      ctx.fillRect(0, 0, W, H);

      var g = ease(clamp(t / T_GATHER));
      var brk = ease(clamp((t - T_HOLD) / (T_BREAK - T_HOLD)));
      var lot = clamp((t - T_BREAK) / (T_LOTUS - T_BREAK));
      var ti = (t * 0.9) | 0;

      /* five brightness steps per colour: a few fillStyle changes a frame
         instead of one per pixel */
      var buckets = [[], [], [], [], [], [], [], [], [], []];
      for (var i = 0; i < N; i++) {
        var o = i * 2;
        var px, py;

        if (t < T_BREAK) {
          /* dust gathers into the ball, which then ripples */
          var ripple = 1 + 0.045 * SIN[(i + ti) & 255] * (1 - g * 0.4);
          px = lerp(dust[o], cx + ball[o] * R * ripple, g);
          py = lerp(dust[o + 1], cy + ball[o + 1] * R * ripple, g);
        } else if (t < T_LOTUS) {
          /* the ball lets go, then the pixels are pulled into the flower */
          var st = clamp(lot * 1.35 - ((i % 97) / 97) * 0.35);
          var e = ease(st);
          var bx2 = lerp(cx + ball[o] * R, burst[o], brk);
          var by2 = lerp(cy + ball[o + 1] * R, burst[o + 1], brk);
          px = lerp(bx2, lotus[o], e);
          py = lerp(by2, lotus[o + 1], e);
        } else {
          /* the lotus, breathing once before it goes */
          var breathe = 1 + 0.02 * Math.sin((t - T_LOTUS) / 220);
          px = cx + (lotus[o] - cx) * breathe;
          py = cy + (lotus[o + 1] - cy) * breathe;
        }

        var alpha = 1;
        if (t < T_GATHER) alpha = 0.25 + 0.75 * g;
        if (t > T_LOTUS) alpha = clamp(1 - (t - T_LOTUS) / (LOADER_MS - T_LOTUS));

        var bk = (alpha * 5) | 0;
        if (bk > 4) bk = 4;
        if (bk < 1) continue;
        buckets[bk * 2 + tone[i]].push(px | 0, py | 0, pxSize[i]);
      }

      for (var k = 0; k < 10; k++) {
        var arr = buckets[k];
        if (!arr.length) continue;
        var a2 = (((k >> 1) + 1) / 5).toFixed(2);
        ctx.fillStyle = (k & 1) ? 'rgba(255,106,31,' + a2 + ')' : 'rgba(244,244,245,' + a2 + ')';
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
