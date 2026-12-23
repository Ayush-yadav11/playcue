/* Motion for Songless.

   1. The intro: a ball of square pixels gathers out of dust on a black field,
      holds while its surface ripples like a waveform, then lets go into the
      home screen. Roughly two seconds, no tap needed, skipped on a second visit
      in the same tab. The overlay is created here, so if this file never loads
      the page is simply there: nothing can be blocked by it.

   2. The small gamified beats: a pixel burst when a song is named, a red shake
      when a guess is wrong, a score that ticks up in place. All of it moves
      transform, opacity or canvas pixels, never layout, so it stays smooth on
      a mid-range phone. */
(function () {
  'use strict';

  var reduce = false;
  try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
  var seen = false;
  try { seen = sessionStorage.getItem('songless:intro') === '1'; } catch (e) {}

  if (!seen && !reduce) {
    try { sessionStorage.setItem('songless:intro', '1'); } catch (e) {}
    try { intro(); } catch (e) { /* the home screen is already underneath */ }
  }

  function intro() {
    if (!document.body) return;
    var host = document.createElement('div');
    host.id = 'intro';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:9999;background:#050507;overflow:hidden;opacity:1;';
    var cv = document.createElement('canvas');
    cv.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;display:block;';
    host.appendChild(cv);
    document.body.appendChild(host);
    var ctx = cv.getContext('2d', { alpha: false });
    if (!ctx) { host.remove(); return; }

    var W = 0, H = 0, dpr = 1, cx = 0, cy = 0, R = 120;
    function size() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth;
      H = window.innerHeight;
      cv.width = Math.max(1, Math.round(W * dpr));
      cv.height = Math.max(1, Math.round(H * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx = W / 2;
      cy = H / 2;
      R = Math.min(W, H) * 0.25;
    }
    size();
    window.addEventListener('resize', size);

    var glow = null;
    function makeGlow() {
      glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 2.6);
      glow.addColorStop(0, 'rgba(180,180,255,0.16)');
      glow.addColorStop(0.45, 'rgba(140,140,255,0.06)');
      glow.addColorStop(1, 'rgba(0,0,0,0)');
    }
    makeGlow();
    window.addEventListener('resize', makeGlow);

    /* one flat array of particles: x, y, z on the unit sphere, then the dust
       offset it starts from, its pixel size, brightness and ripple phase */
    var N = W < 480 ? 2400 : 3400;
    var P = new Float32Array(N * 8);
    for (var i = 0; i < N; i++) {
      var y = 1 - (i / (N - 1)) * 2;
      var r = Math.sqrt(Math.max(0, 1 - y * y));
      var phi = i * 2.39996323;
      var o = i * 8;
      /* a solid ball, not a shell: the radius runs through the volume so the
         middle of the sphere reads as bright mass the way the reference does */
      var rf = Math.pow(Math.random(), 0.45);
      P[o] = Math.cos(phi) * r * rf;
      P[o + 1] = y * rf;
      P[o + 2] = Math.sin(phi) * r * rf;
      var a = Math.random() * Math.PI * 2;
      var rad = (0.85 + Math.random() * 1.6) * R * 1.6;
      P[o + 3] = Math.cos(a) * rad * 1.3;
      P[o + 4] = Math.sin(a) * rad * 0.7;
      P[o + 5] = 1.7 + Math.random() * 2.4;
      P[o + 6] = 0.45 + Math.random() * 0.55;
      P[o + 7] = (Math.random() * 256) | 0;
    }

    /* one sine table for the surface ripple: a per-particle Math.sin would be
       two thousand trig calls a frame, which is what stutters on a slow phone */
    var SIN = new Float32Array(256);
    for (var q = 0; q < 256; q++) SIN[q] = Math.sin((q / 256) * Math.PI * 2);

    /* pixels are drawn in ten brightness buckets, so the frame sets its fill
       colour ten times instead of once per particle: the difference between a
       smooth ball and a stuttering one on a slow phone */
    var BUCKETS = 10;
    var bX = new Float32Array(BUCKETS * N);
    var bY = new Float32Array(BUCKETS * N);
    var bS = new Float32Array(BUCKETS * N);
    var bN = new Int32Array(BUCKETS);

    var DUR = 2050;
    var t0 = performance.now();
    var done = false;
    var raf = 0;
    var failsafe = setTimeout(finish, DUR + 1500);

    function ease(x) { return 1 - Math.pow(1 - x, 3); }

    function frame(now) {
      if (done) return;
      var t = (now - t0) / DUR;
      if (t > 1) t = 1;
      var g = ease(Math.min(1, t / 0.32));
      var d = ease(Math.max(0, (t - 0.80) / 0.20));
      var ti = (t * 1150) | 0;
      var spin = t * 1.15;
      var cosY = Math.cos(spin), sinY = Math.sin(spin);
      var cosX = Math.cos(0.34), sinX = Math.sin(0.34);

      ctx.fillStyle = '#050507';
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = g * (1 - d);
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;

      bN.fill(0);
      for (var i = 0; i < N; i++) {
        var o = i * 8;
        var x1 = P[o] * cosY - P[o + 2] * sinY;
        var z1 = P[o] * sinY + P[o + 2] * cosY;
        var y1 = P[o + 1] * cosX - z1 * sinX;
        var z2 = P[o + 1] * sinX + z1 * cosX;
        var rr = R * (1 + 0.055 * SIN[(P[o + 7] + ti) & 255]);
        var sx = x1 * rr, sy = y1 * rr;
        var px = cx + sx * g + P[o + 3] * (1 - g) + sx * d * 2.4;
        var py = cy + sy * g + P[o + 4] * (1 - g) + sy * d * 2.4;
        var depth = (z2 + 1) / 2;
        var alpha = P[o + 6] * (0.3 + 0.7 * depth) * (1 - d);
        if (alpha <= 0.02) continue;
        var s = Math.max(1, Math.round(P[o + 5] * (0.72 + 0.5 * depth)));
        var bk = (alpha * BUCKETS) | 0;
        if (bk >= BUCKETS) bk = BUCKETS - 1;
        var at = bk * N + bN[bk];
        bX[at] = px | 0;
        bY[at] = py | 0;
        bS[at] = s;
        bN[bk]++;
      }
      for (var bk2 = 0; bk2 < BUCKETS; bk2++) {
        var n = bN[bk2];
        if (!n) continue;
        ctx.fillStyle = 'rgba(255,255,255,' + ((bk2 + 0.5) / BUCKETS).toFixed(3) + ')';
        var base = bk2 * N;
        for (var j = 0; j < n; j++) {
          var k2 = base + j;
          ctx.fillRect(bX[k2], bY[k2], bS[k2], bS[k2]);
        }
      }

      /* a handful of pixels circling the ball, the loading tell */
      for (var k = 0; k < 18; k++) {
        var a2 = t * 5.2 + k * 0.349;
        var rr2 = R * (1.5 + 0.06 * Math.sin(t * 4 + k));
        var oa = (0.5 + 0.5 * Math.sin(a2)) * (1 - d) * 0.85;
        if (oa <= 0.02) continue;
        ctx.fillStyle = 'rgba(255,255,255,' + oa.toFixed(3) + ')';
        ctx.fillRect((cx + Math.cos(a2) * rr2 * g) | 0, (cy + Math.sin(a2) * rr2 * 0.34 * g) | 0, 2, 2);
      }

      if (t < 1) raf = requestAnimationFrame(frame);
      else finish();
    }

    function finish() {
      if (done) return;
      done = true;
      clearTimeout(failsafe);
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', size);
      host.style.transition = 'opacity 280ms ease';
      host.style.opacity = '0';
      setTimeout(function () {
        if (host.parentNode) host.parentNode.removeChild(host);
        document.dispatchEvent(new CustomEvent('songless:intro-done'));
      }, 300);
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
