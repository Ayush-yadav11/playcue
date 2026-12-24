/* Pixel sprites for PlayCue.

   One pixel-art figure per game moment, drawn in the same square-pixel
   language as the intro: 3px cells, white/grey ink with one orange accent.
   Each one sweeps across the screen once, left to right (or right to left
   where the shape points that way), in under half a second.

   Rules it keeps:
   - never blocks a tap: the canvas takes no pointer events and lives above
     the page, not in it
   - never delays the next action: the pass is 420ms and a hard stop removes
     it at 560ms whatever happens
   - nothing at all under prefers-reduced-motion
   - it draws into one small pre-rendered canvas per frame, so a frame is a
     single drawImage instead of a few hundred fillRects

   States: waiting, listening, searching, correct, wrong, skip, end. */
(function () {
  'use strict';

  var INK = '#f4f4f5';
  var MID = '#a7a7ae';
  var DIM = '#55555c';
  var ORANGE = '#ff6a1f';
  var ORANGE_DIM = '#8f3a10';

  var CELL = 4;        // css px per art pixel
  var SWEEP_MS = 420;  // the pass across the screen
  var HARD_MS = 560;   // nothing lives longer than this
  var FRAME_MS = 90;   // sprite frame rate

  /* ---------- the art ----------
     '#' ink  '+' mid  '-' dim  'o' orange  'p' deep orange  '.' nothing */

  var ART = {
    /* a cassette, loaded and waiting for you to press play */
    waiting: [
      '..##############..',
      '.#++++++++++++++#.',
      '.#++##++++++##++#.',
      '.#++#o#++++#o#++#.',
      '.#++#o#++++#o#++#.',
      '.#++##++++++##++#.',
      '.#++++++++++++++#.',
      '.#oooooooooooooo#.',
      '.#++++++++++++++#.',
      '..##############..',
      '....#........#....',
      '..................'
    ],

    /* headphones, the clip is in your ears */
    listening: [
      '.....########.....',
      '....##......##....',
      '...##........##...',
      '..##..........##..',
      '..##..........##..',
      '.##............##.',
      '.##............##.',
      '.####........####.',
      '.####........####.',
      '.####........####.',
      '.####........####.',
      '..................',
      '..................',
      '..................'
    ],

    /* a magnifier over the pool, the app is looking for what you typed */
    searching: [
      '....#####.........',
      '..##.....##.......',
      '.#.........#......',
      '.#.........#......',
      '#...oo......#.....',
      '#...oo......#.....',
      '#...o.......#.....',
      '.#.........#......',
      '.#.........##.....',
      '..##.....##.##....',
      '....#####...###...',
      '.............###..',
      '..............###.',
      '...............###',
      '..................'
    ],

    /* a check, drawn in two steps */
    correct: [
      '..............###.',
      '.............###..',
      '............###...',
      '...........###....',
      '..##......###.....',
      '..###....###......',
      '...###..###.......',
      '....######........',
      '.....####.........',
      '......##..........',
      '..................',
      '..................'
    ],
    correct2: [
      '....o.........o...',
      '.............###..',
      '............###...',
      '...........###....',
      '..##......###.....',
      '..###....###......',
      'o..###..###.......',
      '....######........',
      '.....####.........',
      '......##.......o..',
      '..................',
      '..................'
    ],

    /* a cross, and it does not sit still */
    wrong: [
      '..##........##....',
      '..###......###....',
      '...###....###.....',
      '....###..###......',
      '.....######.......',
      '......####........',
      '.....######.......',
      '....###..###......',
      '...###....###.....',
      '..###......###....',
      '..##........##....',
      '..................'
    ],

    /* double chevrons: past this one */
    skip: [
      '..................',
      '....#......#......',
      '....##.....##.....',
      '....###....###....',
      '....####...####...',
      '....#####..#####..',
      '....####...####...',
      '....###....###....',
      '....##.....##.....',
      '....#......#......',
      '..................',
      '..................'
    ],

    /* the finish flag, the run is done */
    end: [
      '..#...............',
      '..#oooooooo.......',
      '..#ooooooooo......',
      '..#oooooooo.......',
      '..#...............',
      '..#...............',
      '..#...............',
      '..#...............',
      '..#...............',
      '..#...............',
      '.###..............',
      '..................'
    ],
    end2: [
      '..#...............',
      '..#ooooooooo......',
      '..#oooooooooo.....',
      '..#ooooooooo......',
      '..#...............',
      '..#...............',
      '..#...............',
      '..#...............',
      '..#...............',
      '..#...............',
      '.###..............',
      '..................'
    ],
    end3: [
      '..#...............',
      '..#oooooooo.......',
      '..#ooooooooo......',
      '..#oooooooo.......',
      '..#...............',
      '..#...............',
      '..#...............',
      '..#...............',
      '..#...............',
      '..#...............',
      '.###..............',
      '..................'
    ]
  };

  /* what each moment looks like: its frames, and which way it travels.
     1 = left to right, -1 = right to left. */
  var SPEC = {
    waiting: { frames: ['waiting'], dir: 1, dim: 0.92, y: 0.30 },
    listening: { frames: ['listening'], dir: 1, bob: 1, dim: 1, y: 0.30 },
    searching: { frames: ['searching'], dir: 1, slide: 1, dim: 0.95, y: 0.34 },
    correct: { frames: ['correct', 'correct2'], dir: 1, dim: 1, y: 0.56 },
    wrong: { frames: ['wrong'], dir: -1, jitter: 1, dim: 0.9, y: 0.30 },
    skip: { frames: ['skip'], dir: 1, slide: 3, dim: 0.85, y: 0.34 },
    end: { frames: ['end', 'end2', 'end3'], dir: -1, dim: 1, y: 0.44 }
  };

  function calm() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }

  function ink(ch) {
    if (ch === '#') return INK;
    if (ch === '+') return MID;
    if (ch === '-') return DIM;
    if (ch === 'o') return ORANGE;
    if (ch === 'p') return ORANGE_DIM;
    return null;
  }

  /* one art grid into a canvas at the current device pixel ratio */
  function paint(rows, cell, dpr, alpha) {
    var w = 0;
    for (var i = 0; i < rows.length; i++) w = Math.max(w, rows[i].length);
    var h = rows.length;
    var cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w * cell * dpr));
    cv.height = Math.max(1, Math.round(h * cell * dpr));
    var c = cv.getContext('2d');
    if (!c) return null;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (var y = 0; y < h; y++) {
      var row = rows[y];
      for (var x = 0; x < row.length; x++) {
        var col = ink(row.charAt(x));
        if (!col) continue;
        c.globalAlpha = alpha;
        c.fillStyle = col;
        c.fillRect(x * cell, y * cell, cell, cell);
      }
    }
    return { cv: cv, w: w * cell, h: h * cell, cols: w, rows: h };
  }

  var built = {};

  function framesFor(name) {
    var spec = SPEC[name];
    if (!spec) return null;
    if (built[name]) return built[name];
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var cell = Math.round(CELL * Math.max(1, Math.min(1.6, window.innerWidth / 390)) * 1);
    cell = Math.max(2, cell);
    var out = [];
    for (var i = 0; i < spec.frames.length; i++) {
      var p = paint(ART[spec.frames[i]], cell, dpr, spec.dim || 1);
      if (p) out.push(p);
    }
    built[name] = out;
    return out;
  }

  var active = null;

  function stop() {
    if (!active) return;
    var a = active;
    active = null;
    clearTimeout(a.hard);
    cancelAnimationFrame(a.raf);
    if (a.host && a.host.parentNode) a.host.parentNode.removeChild(a.host);
  }

  /* the pass: one figure, across the screen once */
  function play(name) {
    if (calm()) return false;
    if (!document.body) return false;
    var frames = framesFor(name);
    if (!frames || !frames.length) return false;
    var spec = SPEC[name];

    stop();

    var W = window.innerWidth;
    var H = window.innerHeight;
    var f0 = frames[0];
    var dpr = Math.min(window.devicePixelRatio || 1, 2);

    var host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;z-index:9000;pointer-events:none;overflow:hidden;';
    var cv = document.createElement('canvas');
    cv.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;display:block;pointer-events:none;';
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    var ctx = cv.getContext('2d');
    if (!ctx) return false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    host.appendChild(cv);
    document.body.appendChild(host);

    /* the line it travels on: a shallow arc, high enough to sit over the
       stage and clear of the guess field */
    var baseY = Math.round(H * (spec.y || 0.30));
    var arc = Math.round(Math.min(26, H * 0.035));
    var pad = f0.w + 24;
    var from = spec.dir < 0 ? W + pad : -pad;
    var to = spec.dir < 0 ? -pad : W + pad;

    var a = { host: host, raf: 0, hard: 0 };
    active = a;
    a.hard = setTimeout(stop, HARD_MS);

    var t0 = 0;
    function frame(now) {
      if (!t0) t0 = now;
      var t = now - t0;
      if (t >= SWEEP_MS) { stop(); return; }
      var p = t / SWEEP_MS;
      var e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; // ease in-out
      var x = from + (to - from) * e;
      var y = baseY - Math.sin(Math.PI * p) * arc;

      /* the figure's own two or three frames, plus its small business */
      var fi = Math.floor(t / FRAME_MS) % frames.length;
      var f = frames[fi];
      var dx = 0, dy = 0;
      if (spec.jitter) dx = [0, 1, -1, 0][Math.floor(t / 70) % 4];
      if (spec.slide) dx = -spec.slide + (fi * spec.slide);
      if (spec.bob) dy = Math.round(Math.sin(t / 90) * 1.5);

      /* fade at both ends so nothing pops in or out */
      var alpha = 1;
      if (p < 0.10) alpha = p / 0.10;
      else if (p > 0.86) alpha = Math.max(0, (1 - p) / 0.14);

      ctx.clearRect(0, 0, W, H);
      var sx = Math.round(x) + dx;
      var sy = Math.round(y - f.h / 2) + dy;
      var hx = sx + f.w / 2;
      var hy = sy + f.h / 2;
      var hr = Math.max(f.w, f.h) * 0.95;
      var halo = ctx.createRadialGradient(hx, hy, 0, hx, hy, hr);
      halo.addColorStop(0, 'rgba(10,10,11,0.86)');
      halo.addColorStop(0.58, 'rgba(10,10,11,0.62)');
      halo.addColorStop(1, 'rgba(10,10,11,0)');
      ctx.globalAlpha = alpha;
      ctx.fillStyle = halo;
      ctx.fillRect(hx - hr, hy - hr, hr * 2, hr * 2);
      ctx.drawImage(f.cv, sx, sy, f.w, f.h);
      ctx.globalAlpha = 1;
      a.raf = requestAnimationFrame(frame);
    }
    a.raf = requestAnimationFrame(frame);
    return true;
  }

  window.PlayCueSprites = { play: play, stop: stop, states: Object.keys(SPEC), art: ART, spec: SPEC };
})();
