// Songless — a small, hackable clone.
// Everything tunable is in CONFIG. The catalogue is songs.json.
// No build step, no framework: open index.html through a static server.

const CONFIG = {
  songsPerRun: 5,
  minClipMs: 100,          // where every song starts
  maxClipMs: 30000,        // full preview
  stepMs: 100,             // unlock granularity
  presetsMs: [100, 500, 1000, 3000],
  basePoints: 3500,        // what a song is worth with the whole clip open
  topPoints: 10000,        // what it is worth at 0.1s
  penaltyPerWrong: 500,    // a wrong guess, the song continues
  curve: 1.55,             // how fast the value falls as the clip grows
  waveformBars: 160,
  recentMemory: 30,        // don't re-deal these
};

const STORE = {
  best: 'songless:best',
  recent: 'songless:recent',
  settings: 'songless:settings',
};

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const fmt = (n) => Math.round(n).toLocaleString('en-US');

// ---------- the score curve -------------------------------------------------
// Slider position s in [0,1] maps logarithmically onto 0.1s .. 30s, the same
// way hearing works: 0.1s to 1s takes as much of the bar as 3s to 30s.
const LOG_SPAN = Math.log(CONFIG.maxClipMs / CONFIG.minClipMs);

const toSlider = (ms) =>
  Math.log(clamp(ms, CONFIG.minClipMs, CONFIG.maxClipMs) / CONFIG.minClipMs) / LOG_SPAN;
const fromSlider = (s) =>
  CONFIG.minClipMs * Math.exp(clamp(s, 0, 1) * LOG_SPAN);
const snap = (ms) =>
  clamp(Math.round(ms / CONFIG.stepMs) * CONFIG.stepMs, CONFIG.minClipMs, CONFIG.maxClipMs);

const worthOf = (ms) => {
  const s = toSlider(ms);
  const value = CONFIG.basePoints + (CONFIG.topPoints - CONFIG.basePoints) * Math.pow(1 - s, CONFIG.curve);
  return Math.max(CONFIG.basePoints, Math.round(value));
};

const label = (ms) =>
  ms < 1000 ? (ms / 1000).toFixed(2) + 's'
  : ms < 10000 ? (ms / 1000).toFixed(1) + 's'
  : Math.round(ms / 1000) + 's';

// ---------- answer matching -------------------------------------------------
const normalize = (s) =>
  (s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// Drop "(feat. X)", "[Remastered 2011]" and " - Radio Edit" tails.
const coreTitle = (t) =>
  normalize(
    (t || '')
      .replace(/\s*[\(\[]\s*(?:feat|ft|with|from)[^)\]]*[\)\]]/gi, ' ')
      .replace(/\s*[\(\[][^)\]]*[\)\]]/g, ' ')
      .replace(/\s+-\s+.*$/, ' ')
  );

const leadArtist = (a) =>
  normalize((a || '').split(/\s*(?:,|&|\bfeat\b|\bft\b|\bx\b|\bwith\b)\s*/i)[0]);

const startsAtWord = (hay, needle) => {
  if (!needle) return false;
  if (hay.startsWith(needle)) return true;
  let i = hay.indexOf(' ');
  while (i !== -1) {
    if (hay.startsWith(needle, i + 1)) return true;
    i = hay.indexOf(' ', i + 1);
  }
  return false;
};

function scoreSong(song, q) {
  if (!q) return 0;
  const title = normalize(song.title);
  const core = coreTitle(song.title);
  const artist = normalize(song.artist);
  const lead = leadArtist(song.artist);

  if (title === q || core === q) return 1200;
  if (title.startsWith(q) || core.startsWith(q)) return 1000;
  if (startsAtWord(title, q) || startsAtWord(core, q)) return 820;
  if (artist === q || lead === q) return 760;
  if (artist.startsWith(q) || lead.startsWith(q)) return 700;
  if (startsAtWord(artist, q) || startsAtWord(lead, q)) return 640;
  if (title.includes(q) || core.includes(q)) return 520;
  if (artist.includes(q)) return 460;
  return 0;
}

function findCandidates(query, limit = 6) {
  const q = normalize(query);
  if (q.length < 2) return [];
  return state.catalogue
    .map((song) => ({ song, score: scoreSong(song, q) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || b.song.popularity - a.song.popularity)
    .slice(0, limit);
}

// ---------- audio -----------------------------------------------------------
const AudioKit = {
  ctx: null,
  buffers: new Map(),
  pending: new Map(),
  node: null,
  window: null,
  startedAt: 0,
  playing: false,

  init() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },

  async load(song) {
    if (this.buffers.has(song.id)) return this.buffers.get(song.id);
    if (this.pending.has(song.id)) return this.pending.get(song.id);
    const job = (async () => {
      const res = await fetch(song.preview, { mode: 'cors' });
      if (!res.ok) throw new Error('preview ' + res.status);
      const bytes = await res.arrayBuffer();
      const buffer = await this.init().decodeAudioData(bytes);
      this.buffers.set(song.id, buffer);
      return buffer;
    })();
    this.pending.set(song.id, job);
    try {
      return await job;
    } finally {
      this.pending.delete(song.id);
    }
  },

  prefetch(song) {
    if (!song || this.buffers.has(song.id) || this.pending.has(song.id)) return;
    this.load(song).catch(() => {});
  },

  durationMs(song) {
    const buffer = this.buffers.get(song.id);
    return buffer ? buffer.duration * 1000 : CONFIG.maxClipMs;
  },

  peaks(song, count = CONFIG.waveformBars) {
    const buffer = this.buffers.get(song.id);
    if (!buffer) return null;
    const data = buffer.getChannelData(0);
    const out = new Float32Array(count);
    const stride = Math.max(1, Math.floor(data.length / count));
    let max = 0;
    for (let i = 0; i < count; i++) {
      let peak = 0;
      const start = i * stride;
      for (let j = 0; j < stride; j += 2) {
        const v = Math.abs(data[start + j] || 0);
        if (v > peak) peak = v;
      }
      out[i] = peak;
      if (peak > max) max = peak;
    }
    if (max > 0) for (let i = 0; i < count; i++) out[i] = Math.pow(out[i] / max, 0.72);
    return out;
  },

  play(song, fromMs, toMs, onEnd) {
    this.stop();
    const ctx = this.init();
    const buffer = this.buffers.get(song.id);
    if (!buffer) return false;
    const durMs = buffer.duration * 1000;
    const safeFrom = toMs - fromMs < 60 ? 0 : fromMs;
    const start = clamp(safeFrom, 0, Math.max(0, durMs - 60));
    const end = clamp(toMs, start + 60, durMs);
    if (end <= start) return false;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = 1;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(0, start / 1000, (end - start) / 1000);

    this.node = src;
    this.window = { start, end };
    this.startedAt = ctx.currentTime;
    this.playing = true;
    src.onended = () => {
      if (this.node === src) {
        this.node = null;
        this.playing = false;
      }
      if (onEnd) onEnd();
    };
    return true;
  },

  stop() {
    if (this.node) {
      try {
        this.node.onended = null;
        this.node.stop();
      } catch (_) {}
      this.node = null;
    }
    this.playing = false;
  },

  positionMs() {
    if (!this.playing || !this.node) return null;
    return this.window.start + (this.ctx.currentTime - this.startedAt) * 1000;
  },
};

// ---------- state -----------------------------------------------------------
const state = {
  catalogue: [],
  playlists: [],
  playlist: null,
  playlistSongs: new Map(),
  pool: [],
  run: null,
  current: null,
  candidates: [],
  activeCandidate: -1,
  filters: { genres: [], eras: [] },
};

const loadJSON = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch (_) {
    return fallback;
  }
};
const saveJSON = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
};

const ERA_BUCKETS = [
  { label: '80s', from: 1980, to: 1989 },
  { label: '90s', from: 1990, to: 1999 },
  { label: '00s', from: 2000, to: 2009 },
  { label: '10s', from: 2010, to: 2019 },
  { label: '20s', from: 2020, to: 2029 },
];

const GENRE_LABELS = {
  pop: 'Pop', hiphop: 'Hip-hop', alt: 'Alternative', rock: 'Rock',
  dance: 'Dance', rnb: 'R&B', country: 'Country', other: 'Other',
};

// ---------- boot ------------------------------------------------------------
async function boot() {
  try {
    const res = await fetch('songs.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    state.catalogue = (Array.isArray(data) ? data : data.songs || []).filter(
      (s) => s && s.title && s.artist && s.preview
    );
  } catch (err) {
    $('poolInfo').textContent = 'Could not load songs.json. Serve this folder over http (see the README).';
    $('start').disabled = true;
    return;
  }

  await loadPlaylists();

  state.filters = loadJSON(STORE.settings, { genres: [], eras: [] });
  state.playlist = state.playlists.some((p) => p.slug === state.filters.playlist)
    ? state.filters.playlist
    : null;
  state.filters.genres = (state.filters.genres || []).filter((g) =>
    state.catalogue.some((s) => s.genre === g)
  );
  state.filters.eras = (state.filters.eras || []).filter((e) =>
    ERA_BUCKETS.some((b) => b.label === e)
  );

  $('bestScore').textContent = fmt(loadJSON(STORE.best, 0));
  $('countNote').textContent = fmt(state.catalogue.length) + ' songs in the catalogue.';
  buildFilters();
  buildPlaylistChips();
  await ensurePlaylist(state.playlist);
  await refreshPool();
  wire();
}

// ---------- playlists -------------------------------------------------------
async function loadPlaylists() {
  try {
    const res = await fetch('playlists/index.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    state.playlists = (Array.isArray(data) ? data : data.playlists || []).filter((p) => p && p.slug);
  } catch (_) {
    state.playlists = [];
  }
}

async function ensurePlaylist(slug) {
  if (!slug) return null;
  if (state.playlistSongs.has(slug)) return state.playlistSongs.get(slug);
  try {
    const res = await fetch('playlists/' + slug + '.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    const songs = (Array.isArray(data) ? data : data.songs || []).filter(
      (s) => s && s.title && s.preview
    );
    state.playlistSongs.set(slug, songs);
    return songs;
  } catch (_) {
    state.playlistSongs.set(slug, []);
    return [];
  }
}

function buildPlaylistChips() {
  const box = $('playlists');
  const block = $('playlistBlock');
  box.innerHTML = '';
  if (!state.playlists.length) {
    block.classList.add('hidden');
    return;
  }
  block.classList.remove('hidden');

  const all = document.createElement('button');
  all.className = 'chip';
  all.textContent = 'All songs';
  all.setAttribute('aria-pressed', String(!state.playlist));
  all.addEventListener('click', () => selectPlaylist(null));
  box.appendChild(all);

  for (const list of state.playlists) {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.textContent = list.name + (list.count ? ' (' + list.count + ')' : '');
    btn.setAttribute('aria-pressed', String(state.playlist === list.slug));
    btn.addEventListener('click', () => selectPlaylist(list.slug));
    box.appendChild(btn);
  }
}

async function selectPlaylist(slug) {
  state.playlist = slug;
  persistFilters();
  buildPlaylistChips();
  await ensurePlaylist(slug);
  await refreshPool();
}

// ---------- filters ---------------------------------------------------------
function buildFilters() {
  const counts = new Map();
  for (const song of state.catalogue) {
    const g = song.genre || 'other';
    counts.set(g, (counts.get(g) || 0) + 1);
  }
  const genres = [...counts.keys()]
    .filter((g) => counts.get(g) >= 5)
    .sort((a, b) => counts.get(b) - counts.get(a));

  const genreBox = $('genres');
  genreBox.innerHTML = '';
  const allBtn = document.createElement('button');
  allBtn.className = 'chip';
  allBtn.textContent = 'All';
  allBtn.setAttribute('aria-pressed', String(state.filters.genres.length === 0));
  allBtn.addEventListener('click', () => {
    state.filters.genres = [];
    persistFilters();
    buildFilters();
    refreshPool();
  });
  genreBox.appendChild(allBtn);

  for (const g of genres) {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.textContent = GENRE_LABELS[g] || g;
    btn.setAttribute('aria-pressed', String(state.filters.genres.includes(g)));
    btn.addEventListener('click', () => {
      const on = state.filters.genres.includes(g);
      state.filters.genres = on
        ? state.filters.genres.filter((x) => x !== g)
        : [...state.filters.genres, g];
      persistFilters();
      buildFilters();
      refreshPool();
    });
    genreBox.appendChild(btn);
  }

  const eraBox = $('eras');
  eraBox.innerHTML = '';
  const anyBtn = document.createElement('button');
  anyBtn.className = 'chip';
  anyBtn.textContent = 'Any';
  anyBtn.setAttribute('aria-pressed', String(state.filters.eras.length === 0));
  anyBtn.addEventListener('click', () => {
    state.filters.eras = [];
    persistFilters();
    buildFilters();
    refreshPool();
  });
  eraBox.appendChild(anyBtn);

  for (const bucket of ERA_BUCKETS) {
    if (!state.catalogue.some((s) => s.year >= bucket.from && s.year <= bucket.to)) continue;
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.textContent = bucket.label;
    btn.setAttribute('aria-pressed', String(state.filters.eras.includes(bucket.label)));
    btn.addEventListener('click', () => {
      const on = state.filters.eras.includes(bucket.label);
      state.filters.eras = on
        ? state.filters.eras.filter((x) => x !== bucket.label)
        : [...state.filters.eras, bucket.label];
      persistFilters();
      buildFilters();
      refreshPool();
    });
    eraBox.appendChild(btn);
  }
}

const persistFilters = () =>
  saveJSON(STORE.settings, {
    genres: state.filters.genres,
    eras: state.filters.eras,
    playlist: state.playlist,
  });

async function refreshPool() {
  let base = state.catalogue;
  if (state.playlist) {
    const songs = await ensurePlaylist(state.playlist);
    base = songs || [];
  }

  state.pool = base.filter((song) => {
    if (state.filters.genres.length && !state.filters.genres.includes(song.genre || 'other')) return false;
    if (state.filters.eras.length) {
      const hit = state.filters.eras.some((label) => {
        const bucket = ERA_BUCKETS.find((b) => b.label === label);
        return bucket && song.year >= bucket.from && song.year <= bucket.to;
      });
      if (!hit) return false;
    }
    return true;
  });

  const parts = [];
  const list = state.playlists.find((p) => p.slug === state.playlist);
  if (list) parts.push(list.name);
  if (state.filters.genres.length) parts.push(state.filters.genres.map((g) => GENRE_LABELS[g] || g).join(', '));
  if (state.filters.eras.length) parts.push(state.filters.eras.join(', '));
  $('optSummary').textContent = parts.join(' · ') || 'everything';

  const enough = state.pool.length >= CONFIG.songsPerRun;
  $('start').disabled = !enough;
  $('poolInfo').textContent = enough
    ? fmt(state.pool.length) + ' songs in ' + (list ? list.name : 'this pool')
    : 'That pool has ' + state.pool.length + ' songs, pick a wider filter.';
}

// ---------- dealing ---------------------------------------------------------
const shuffle = (list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

function dealRun() {
  const recent = new Set(loadJSON(STORE.recent, []));
  const fresh = state.pool.filter((s) => !recent.has(s.id));
  const source = fresh.length >= CONFIG.songsPerRun ? fresh : state.pool;
  const spreads = new Set(source.map((s) => s.popularity ?? 50));

  // A playlist has no meaningful difficulty order, so just shuffle it.
  if (spreads.size < 3 || source.length < CONFIG.songsPerRun * 3) {
    return shuffle(source).slice(0, CONFIG.songsPerRun);
  }

  const pool = [...source].sort((a, b) => (b.popularity ?? 50) - (a.popularity ?? 50));
  const bands = CONFIG.songsPerRun;
  const per = Math.ceil(pool.length / bands);
  const picked = [];

  for (let i = 0; i < bands; i++) {
    let band = pool.slice(i * per, (i + 1) * per);
    if (!band.length) band = pool;
    const bandFresh = band.filter((s) => !recent.has(s.id));
    const from = bandFresh.length ? bandFresh : band;
    const choice = from[Math.floor(Math.random() * from.length)];
    if (choice && !picked.some((p) => p.id === choice.id)) picked.push(choice);
  }

  // top up if a band collided or the pool is small
  let guard = 0;
  while (picked.length < bands && guard++ < 500) {
    const candidate = pool[Math.floor(Math.random() * pool.length)];
    if (candidate && !picked.some((p) => p.id === candidate.id)) picked.push(candidate);
  }
  return picked.slice(0, bands);
}

// ---------- run flow --------------------------------------------------------
function startRun() {
  AudioKit.init(); // must happen inside the tap
  const songs = dealRun();
  state.run = { songs, index: 0, total: 0, results: [] };
  $('screen-start').classList.add('hidden');
  $('screen-end').classList.add('hidden');
  $('screen-game').classList.remove('hidden');
  $('total').textContent = '0';
  loadRound();
}

function loadRound() {
  const song = state.run.songs[state.run.index];
  state.current = { song, unlockedMs: CONFIG.minClipMs, playheadMs: 0, wrong: [], revealed: false };
  state.candidates = [];
  state.activeCandidate = -1;

  $('stage-play').classList.remove('hidden');
  $('stage-reveal').classList.add('hidden');
  $('guess').value = '';
  $('guess').disabled = false;
  $('results').hidden = true;
  $('results').innerHTML = '';
  $('feedback').textContent = '';
  $('feedback').className = 'feedback';
  $('wrongs').innerHTML = '';
  $('playIcon').textContent = '▶';
  $('play').classList.remove('busy');

  renderDots();
  buildPresets();
  renderClip();
  AudioKit.prefetch(song);
  AudioKit.prefetch(state.run.songs[state.run.index + 1]);
}

function buildPresets() {
  const box = $('presets');
  box.innerHTML = '';
  for (const ms of CONFIG.presetsMs) {
    const btn = document.createElement('button');
    btn.textContent = label(ms);
    btn.dataset.ms = String(ms);
    btn.addEventListener('click', () => setUnlock(Math.max(state.current.unlockedMs, ms)));
    box.appendChild(btn);
  }
}

function renderDots() {
  const box = $('dots');
  box.innerHTML = '';
  for (let i = 0; i < state.run.songs.length; i++) {
    const dot = document.createElement('div');
    dot.className = 'dot' + (i < state.run.index ? ' done' : i === state.run.index ? ' now' : '');
    box.appendChild(dot);
  }
}

function renderClip() {
  const cur = state.current;
  $('clipLabel').textContent = label(cur.unlockedMs);
  const worth = Math.max(0, worthOf(cur.unlockedMs) - CONFIG.penaltyPerWrong * cur.wrong.length);
  $('worth').textContent = fmt(worth) + ' pts';
  for (const btn of $('presets').children) {
    btn.classList.toggle('on', Number(btn.dataset.ms) === cur.unlockedMs);
  }
  drawWave();
}

function setUnlock(ms) {
  const cur = state.current;
  if (!cur || cur.revealed) return;
  AudioKit.stop();
  cur.unlockedMs = snap(ms);
  cur.playheadMs = Math.min(cur.playheadMs, cur.unlockedMs);
  renderClip();
}

// ---------- waveform --------------------------------------------------------
const seededPeaks = (id, count = CONFIG.waveformBars) => {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5; h >>>= 0;
    out[i] = 0.16 + (h % 1000) / 1000 * 0.18;
  }
  return out;
};

let rafId = 0;

function drawWave() {
  const canvas = $('wave');
  const cur = state.current;
  if (!cur) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = rect.width;
  const h = rect.height;
  g.clearRect(0, 0, w, h);

  const peaks = AudioKit.peaks(cur.song) || seededPeaks(cur.song.id);
  const n = peaks.length;
  const slot = w / n;
  const unlockX = (cur.unlockedMs / CONFIG.maxClipMs) * w;
  const barW = Math.max(1.5, slot * 0.52);

  for (let i = 0; i < n; i++) {
    const x = i * slot + (slot - barW) / 2;
    const ph = Math.max(3, peaks[i] * (h - 14));
    const y = (h - ph) / 2;
    const lit = i * slot + slot / 2 <= unlockX;
    g.fillStyle = lit ? 'rgba(200,255,77,0.92)' : 'rgba(255,255,255,0.14)';
    g.fillRect(x, y, barW, ph);
  }

  // unlock boundary
  g.fillStyle = 'rgba(200,255,77,0.35)';
  g.fillRect(unlockX - 0.5, 0, 1, h);

  const posMs = AudioKit.playing ? AudioKit.positionMs() : cur.playheadMs;
  if (posMs != null && posMs > 0) {
    const px = (posMs / CONFIG.maxClipMs) * w;
    g.fillStyle = '#ffffff';
    g.fillRect(clamp(px, 0, w) - 1, 0, 2, h);
  }
}

function animateWave() {
  cancelAnimationFrame(rafId);
  const tick = () => {
    drawWave();
    if (AudioKit.playing) {
      rafId = requestAnimationFrame(tick);
    } else {
      $('playIcon').textContent = '▶';
      $('play').classList.remove('busy');
      drawWave();
    }
  };
  rafId = requestAnimationFrame(tick);
}

// ---------- playback --------------------------------------------------------
async function togglePlay() {
  const cur = state.current;
  if (!cur || cur.revealed) return;

  if (AudioKit.playing) {
    AudioKit.stop();
    drawWave();
    return;
  }

  if (!AudioKit.buffers.has(cur.song.id)) {
    $('play').classList.add('busy');
    $('playIcon').textContent = '···';
    try {
      await AudioKit.load(cur.song);
    } catch (err) {
      $('play').classList.remove('busy');
      $('playIcon').textContent = '▶';
      $('feedback').className = 'feedback bad';
      $('feedback').textContent = 'That preview would not load. Skip and try the next one.';
      return;
    }
    $('play').classList.remove('busy');
  }

  const from = cur.playheadMs;
  const to = cur.unlockedMs;
  const started = AudioKit.play(cur.song, from, to > from ? to : from + CONFIG.stepMs, () => {
    $('playIcon').textContent = '▶';
    $('play').classList.remove('busy');
    drawWave();
  });
  if (started) {
    $('playIcon').textContent = '■';
    animateWave();
  }
}

// ---------- guessing --------------------------------------------------------
function renderCandidates() {
  const list = $('results');
  list.innerHTML = '';
  if (!state.candidates.length) {
    list.hidden = true;
    return;
  }
  state.candidates.forEach((row, i) => {
    const li = document.createElement('li');
    li.className = i === state.activeCandidate ? 'active' : '';
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = row.song.title;
    const a = document.createElement('span');
    a.className = 'a';
    a.textContent = row.song.artist + ' · ' + row.song.year;
    li.append(t, a);
    li.addEventListener('click', () => submitGuess(row.song));
    list.appendChild(li);
  });
  list.hidden = false;
}

function onQuery() {
  const value = $('guess').value;
  state.candidates = findCandidates(value);
  state.activeCandidate = state.candidates.length ? 0 : -1;
  if (!value.trim()) {
    $('feedback').textContent = '';
    $('feedback').className = 'feedback';
  } else if (!state.candidates.length) {
    $('feedback').className = 'feedback';
    $('feedback').textContent = 'Nothing in the catalogue matches that.';
  } else {
    $('feedback').textContent = '';
    $('feedback').className = 'feedback';
  }
  renderCandidates();
}

function submitGuess(song) {
  const cur = state.current;
  if (!cur || cur.revealed) return;

  if (song.id === cur.song.id) {
    const points = Math.max(0, worthOf(cur.unlockedMs) - CONFIG.penaltyPerWrong * cur.wrong.length);
    reveal(points, true);
    return;
  }

  cur.wrong.push(song);
  const chip = document.createElement('span');
  chip.className = 'wrong-chip';
  chip.textContent = song.title + ' · ' + song.artist;
  $('wrongs').appendChild(chip);

  $('guess').classList.remove('shake');
  void $('guess').offsetWidth;
  $('guess').classList.add('shake');
  $('guess').value = '';
  state.candidates = [];
  renderCandidates();
  $('feedback').className = 'feedback bad';
  $('feedback').textContent =
    'Not it. −' + CONFIG.penaltyPerWrong + ' points, keep going.';
  renderClip();
}

// ---------- reveal ----------------------------------------------------------
function reveal(points, correct) {
  const cur = state.current;
  const song = cur.song;
  cur.revealed = true;
  AudioKit.stop();

  state.run.total += points;
  state.run.results.push({ song, points, correct });
  $('total').textContent = fmt(state.run.total);

  const recent = loadJSON(STORE.recent, []);
  saveJSON(STORE.recent, [song.id, ...recent.filter((id) => id !== song.id)].slice(0, CONFIG.recentMemory));

  $('stage-play').classList.add('hidden');
  $('stage-reveal').classList.remove('hidden');
  $('art').src = song.artwork || '';
  $('art').alt = song.title;
  $('revealTitle').textContent = song.title;
  $('revealArtist').textContent = song.artist;
  $('revealYear').textContent = [song.year, GENRE_LABELS[song.genre] || song.genre].filter(Boolean).join(' · ');
  $('revealPoints').innerHTML = correct
    ? 'Named it with ' + label(cur.unlockedMs) + ' open. <b>+' + fmt(points) + '</b>'
    : 'Skipped. <b>+0</b>';
  $('next').textContent = state.run.index + 1 >= state.run.songs.length ? 'See the score' : 'Next song';
  $('revealPlay').textContent = 'Play the clip';

  AudioKit.prefetch(state.run.songs[state.run.index + 1]);
}

function nextRound() {
  state.run.index += 1;
  if (state.run.index >= state.run.songs.length) {
    endRun();
  } else {
    loadRound();
  }
}

function endRun() {
  const total = state.run.total;
  const best = loadJSON(STORE.best, 0);
  if (total > best) {
    saveJSON(STORE.best, total);
    $('bestScore').textContent = fmt(total);
  }

  $('screen-game').classList.add('hidden');
  $('screen-end').classList.remove('hidden');
  $('finalScore').textContent = fmt(total);

  const max = CONFIG.songsPerRun * CONFIG.topPoints;
  const pct = total / max;
  $('endHeadline').textContent =
    pct > 0.75 ? 'That was sharp.' : pct > 0.45 ? 'Solid run.' : pct > 0.15 ? 'Some of those landed.' : 'Rough one.';

  $('endNote').textContent = total > best ? 'New best.' : 'Best so far ' + fmt(Math.max(best, total)) + '.';

  const list = $('summary');
  list.innerHTML = '';
  for (const row of state.run.results) {
    const li = document.createElement('li');
    const left = document.createElement('span');
    left.textContent = row.song.title + ' · ' + row.song.artist;
    const right = document.createElement('span');
    right.className = 'p' + (row.points ? '' : ' zero');
    right.textContent = row.points ? '+' + fmt(row.points) : '0';
    li.append(left, right);
    list.appendChild(li);
  }
}

// ---------- events ----------------------------------------------------------
function wire() {
  $('start').addEventListener('click', startRun);
  $('again').addEventListener('click', () => {
    $('screen-end').classList.add('hidden');
    $('screen-start').classList.remove('hidden');
    refreshPool();
  });

  $('play').addEventListener('click', togglePlay);
  $('extend').addEventListener('click', () => {
    if (!state.current) return;
    setUnlock(state.current.unlockedMs + 1000);
  });
  $('skip').addEventListener('click', () => {
    if (!state.current || state.current.revealed) return;
    reveal(0, false);
  });
  $('next').addEventListener('click', nextRound);

  $('revealPlay').addEventListener('click', async () => {
    const cur = state.current;
    if (!cur) return;
    if (AudioKit.playing) {
      AudioKit.stop();
      $('revealPlay').textContent = 'Play the clip';
      return;
    }
    try {
      await AudioKit.load(cur.song);
    } catch (_) {
      $('revealPlay').textContent = 'That preview would not load';
      return;
    }
    $('revealPlay').textContent = 'Stop';
    AudioKit.play(cur.song, 0, CONFIG.maxClipMs, () => {
      $('revealPlay').textContent = 'Play the clip';
    });
  });

  $('guess').addEventListener('input', onQuery);
  $('guess').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const pick = state.candidates[state.activeCandidate] || state.candidates[0];
      if (pick) {
        e.preventDefault();
        submitGuess(pick.song);
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!state.candidates.length) return;
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      state.activeCandidate =
        (state.activeCandidate + delta + state.candidates.length) % state.candidates.length;
      renderCandidates();
    }
  });

  // drag the waveform to move the playhead, or past the edge to unlock more
  const canvas = $('wave');
  let dragging = false;
  const pointerMs = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 0, rect.width);
    return snap(fromSlider(x / rect.width));
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!state.current || state.current.revealed) return;
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    AudioKit.stop();
    applyDrag(pointerMs(e));
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    applyDrag(pointerMs(e));
  });
  const endDrag = () => { dragging = false; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  window.addEventListener('resize', drawWave);
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && document.activeElement !== $('guess') && !$('screen-game').classList.contains('hidden')) {
      e.preventDefault();
      togglePlay();
    }
  });
}

function applyDrag(ms) {
  const cur = state.current;
  if (!cur) return;
  if (ms > cur.unlockedMs) {
    cur.unlockedMs = ms;
    cur.playheadMs = Math.min(cur.playheadMs, cur.unlockedMs);
  } else {
    cur.playheadMs = ms;
  }
  renderClip();
}

// handy in the browser console: Songless.state.current.song, Songless.CONFIG, ...
window.Songless = { state, CONFIG, AudioKit, worthOf, dealRun };

boot();
