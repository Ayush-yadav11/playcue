// Songless — a small, hackable clone.
//
// Shared pieces live in their own modules: audio.js (the AudioKit engine) and
// rooms.js (the realtime layer, used by room.html).
// Everything tunable is in CONFIG. The catalogue is songs.json.
// No build step, no framework: open index.html through a static server.

const CONFIG = {
  songsPerRun: 5,
  minClipMs: 250,          // where every song starts: a quarter second
  maxClipMs: 30000,        // full preview
  stepMs: 100,             // unlock granularity
  stepPressMs: 250,        // what one press of the step control adds
  presetsMs: [250, 1000, 3000],
  basePoints: 3500,        // what a song is worth with the whole clip open
  topPoints: 11800,        // what it is worth at the starting clip
  penaltyPerWrong: 500,    // a wrong guess, the song continues
  curve: 1.55,             // how fast the value falls as the clip grows
  recentMemory: 30,        // don't re-deal these
};

const STORE = {
  best: 'songless:best',
  recent: 'songless:recent',
  settings: 'songless:settings',
  plays: 'songless:plays',
};

// Scores go to Supabase through two security-definer functions: submit_score
// checks the run and the name, leaderboard hands back the best score per player.
const BOARD = {
  url: 'https://nxufimenvkraxjwaxxdx.supabase.co',
  key: 'sb_publishable_FMaVi6b-LX1dnIU5JOq3DQ_PdPadmMx',
  device: 'playcue:device',
  name: 'playcue:name',
  limit: 10,
};

import { AudioKit } from './audio.js';
import { setGround, groundOf, setOpen, barCount, fitResults } from './theme.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const fmt = (n) => Math.round(n).toLocaleString('en-US');

// ---------- the score curve -------------------------------------------------
// where this run's clip starts: the setup screen sets it, the room has its own
const floorMs = () => state.startClip || CONFIG.minClipMs;
const snap = (ms) =>
  clamp(Math.round(ms / CONFIG.stepMs) * CONFIG.stepMs, floorMs(), CONFIG.maxClipMs);

// points depend on the clip length alone, measured on the absolute scale, so a
// run that starts wider pays less exactly as it always did
const worthOf = (ms) => {
  const s = Math.log(clamp(ms, CONFIG.minClipMs, CONFIG.maxClipMs) / CONFIG.minClipMs) /
    Math.log(CONFIG.maxClipMs / CONFIG.minClipMs);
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

// Only songs in the pool you are playing can be answered, so the suggestions
// come from the pool. A Bollywood round suggests Bollywood songs.
function findCandidates(query, limit = 5) {
  const q = normalize(query);
  if (q.length < 2) return [];
  const source = state.pool && state.pool.length ? state.pool : state.catalogue;
  return source
    .map((song) => ({ song, score: scoreSong(song, q) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || b.song.popularity - a.song.popularity)
    .slice(0, limit);
}

// ---------- state -----------------------------------------------------------
const state = {
  catalogue: [],
  playlists: [],
  playlist: null,
  playlistSongs: new Map(),
  pool: [],
  base: [],
  artistPool: [],
  artistsShown: 6,
  run: null,
  current: null,
  candidates: [],
  activeCandidate: -1,
  categories: [],
  filters: {
    genres: [],
    cats: [],
    artists: [],
    yearFrom: null,
    yearTo: null,
    hitsOnly: false,
    explicitOk: true,
  },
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

// A "hit" is a song with real chart-level reach. 700M Spotify streams is the
// floor the reference game uses; it keeps 200 of the 500 songs in the pool.
const HITS_STREAMS = 700000000;

let YEAR_MIN = 1980;
let YEAR_MAX = 2026;

const GENRE_LABELS = {
  pop: 'Pop', hiphop: 'Hip-hop', alt: 'Alternative', rock: 'Rock',
  dance: 'Dance', rnb: 'R&B', country: 'Country', other: 'Other',
  bollywood: 'Bollywood', metal: 'Metal', latin: 'Latin', classical: 'Classical',
  'indian-pop': 'Indian Pop', pakistani: 'Pakistani',
};

// ---------- pages ------------------------------------------------------------
// Four documents: home, daily, play, score. Each one is a real page, so back and
// forward are the browser's own and every view can be linked.
const PAGE = (document.body && document.body.dataset.page) || 'home';
const RUN_KEY = 'playcue:run';
const ROOT = PAGE === 'home' ? '' : '/';
const asset = (path) => ROOT + path;
const go = (path) => { location.assign(path); };
// bind only if the element is on this page
const on = (id, ...args) => { const el = $(id); if (el) el.addEventListener(...args); };

// ---------- boot ------------------------------------------------------------
async function boot() {
  if (PAGE !== 'score' && PAGE !== 'leaderboard') {
    try {
      const res = await fetch(asset('songs.json'), { cache: 'no-cache' });
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      state.catalogue = (Array.isArray(data) ? data : data.songs || []).filter(
        (s) => s && s.title && s.artist && s.preview
      );
    } catch (err) {
      const info = $('poolInfo');
      if (info) info.textContent = 'Could not load songs.json. Serve this folder over http (see the README).';
      const startBtn = $('start');
      if (startBtn) startBtn.disabled = true;
      return;
    }

    await loadPlaylists();
    await loadCategories();

    const years = state.catalogue.map((s) => s.year).filter((y) => y > 0);
    if (years.length) {
      YEAR_MIN = Math.min(...years);
      YEAR_MAX = Math.max(...years);
    }

    const stored = loadJSON(STORE.settings, {}) || {};
    state.filters = Object.assign(
      { genres: [], cats: [], artists: [], yearFrom: null, yearTo: null, hitsOnly: false, explicitOk: true },
      stored
    );
    state.filters.cats = Array.isArray(state.filters.cats) ? state.filters.cats : [];
    state.playlist = state.playlists.some((p) => p.slug === state.filters.playlist)
      ? state.filters.playlist
      : null;
    let sharedPool = new URLSearchParams(location.search).get('pool');
    if (sharedPool === 'all') sharedPool = ALL_POOL;
    if (sharedPool && (sharedPool === ALL_POOL || state.playlists.some((p) => p.slug === sharedPool))) {
      state.playlist = sharedPool;
      state.filters.playlist = sharedPool;
    }
    state.filters.genres = (state.filters.genres || []).filter((g) =>
      state.catalogue.some((s) => s.genre === g)
    );
    if (state.filters.yearFrom == null && state.filters.yearTo == null && Array.isArray(stored.eras) && stored.eras.length) {
      const picked = stored.eras.map((l) => ERA_BUCKETS.find((b) => b.label === l)).filter(Boolean);
      if (picked.length) {
        state.filters.yearFrom = Math.min(...picked.map((b) => b.from));
        state.filters.yearTo = Math.max(...picked.map((b) => b.to));
      }
    }
    if (state.filters.yearFrom != null) state.filters.yearFrom = Math.max(YEAR_MIN, Math.min(YEAR_MAX, state.filters.yearFrom));
    if (state.filters.yearTo != null) state.filters.yearTo = Math.max(YEAR_MIN, Math.min(YEAR_MAX, state.filters.yearTo));
    if (typeof state.filters.artist === 'string' && state.filters.artist) {
      state.filters.artists = [state.filters.artist];
    }
    delete state.filters.artist;
    state.filters.artists = (state.filters.artists || []).filter((a) =>
      state.catalogue.some((s) => artistKeyOf(s) === a)
    );

    const wanted = state.filters.playlist;
    if (wanted === ALL_POOL || state.playlists.some((p) => p.slug === wanted)) state.playlist = wanted;
  } else if (PAGE === 'leaderboard') {
    await loadPlaylists();
    let sharedPool = new URLSearchParams(location.search).get('pool');
    if (sharedPool === 'all') sharedPool = ALL_POOL;
    if (sharedPool && (sharedPool === ALL_POOL || state.playlists.some((p) => p.slug === sharedPool))) {
      state.playlist = sharedPool;
    }
  }

  const bestEl = $('bestScore');
  if (bestEl) bestEl.textContent = fmt(loadJSON(STORE.best, 0));
  const stepBtn = $('extend');
  if (stepBtn) stepBtn.textContent = '+' + label(CONFIG.stepPressMs);

  wire();

  if (PAGE === 'home') {
    // a challenge link shared before the split pointed at the home page; send it
    // to the round page, which is where a challenge plays now
    if (new URLSearchParams(location.search).get('ch')) {
      location.replace('/play/' + location.search);
      return;
    }
    renderPayTable();
    wireOptions();
    loadImported();
    buildFilters();
    buildPlaylistChips();
    await ensurePlaylist(state.playlist);
    await refreshPool();
    loadDaily();
  } else if (PAGE === 'daily') {
    await loadDaily();
    renderDailyBoard();
  } else if (PAGE === 'play') {
    await startFromUrl();
  } else if (PAGE === 'score') {
    bootScore();
  } else if (PAGE === 'leaderboard') {
    loadBoardKey('pool');
  }
}

// the daily page's own board, under the card
async function renderDailyBoard() {
  return loadDailyBoard();
}

// /play/ reads what it was asked to play from the URL
async function startFromUrl() {
  const params = new URLSearchParams(location.search);
  const ch = params.get('ch');
  const daily = params.get('daily');
  if (ch) {
    const parsed = parseChallenge(location.search);
    if (parsed) {
      state.challenge = parsed;
      const head = $('challengeHead');
      if (head) {
        head.classList.remove('hidden');
        head.textContent = (parsed.name || 'A friend') + ' got ' + fmt(parsed.score) + ' on these five songs.';
      }
      startRun(true, parsed.songs, { challenge: true });
      return;
    }
  }
  if (daily) {
    const songs = await dailySet(daily);
    if (songs.length >= DAILY_SONGS) {
      startRun(true, songs, { daily });
      return;
    }
  }
  await ensurePlaylist(state.playlist);
  await refreshPool();
  startRun(true);
}

// /score/ draws the run handed over by the round
function bootScore() {
  let rec = null;
  try { rec = JSON.parse(sessionStorage.getItem(RUN_KEY) || 'null'); } catch (_) { rec = null; }
  if (!rec || !rec.results || !rec.results.length) {
    go('/');
    return;
  }
  renderScore(rec);
}

// the scoring rule, shown rather than explained
function renderPayTable() {
  const box = $('payRows');
  box.innerHTML = '';
  for (const ms of [...CONFIG.presetsMs, CONFIG.maxClipMs]) {
    const tr = document.createElement('tr');
    const hear = document.createElement('td');
    hear.textContent = label(ms);
    setOpen(hear, ms, CONFIG.minClipMs, CONFIG.maxClipMs);
    const pays = document.createElement('td');
    pays.textContent = fmt(worthOf(ms));
    tr.append(hear, pays);
    box.appendChild(tr);
  }
}

// ---------- playlists -------------------------------------------------------
async function loadPlaylists() {
  try {
    const res = await fetch(asset('playlists/index.json'), { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    state.playlists = (Array.isArray(data) ? data : data.playlists || []).filter((p) => p && p.slug);
  } catch (_) {
    state.playlists = [];
  }
}

// The category index is written by scripts/build_categories.py. It carries the
// name and the group of each category; the count shown on a chip is always
// worked out from the pool that is loaded, never taken from the file.
async function loadCategories() {
  try {
    const res = await fetch(asset('categories.json'), { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    state.categories = (data.categories || []).filter((c) => c && c.slug);
  } catch (_) {
    state.categories = [];
  }
}

// A category chip is only worth showing for the tags the Genres and Era
// controls cannot already reach, so genres and decades stay in their own rows.
const CAT_GROUPS = new Set(['core', 'theme']);
const catName = (slug) => (state.categories.find((c) => c.slug === slug) || {}).name || slug;

// Imported playlists stay on the device that imported them, in localStorage.
// They used to go into a shared table; that filled up and, worse, a playlist
// someone added on a phone turned up on their desktop. Only the parse runs on
// a server, because a browser cannot read Spotify or Apple cross-origin.
const IMPORTS_KEY = 'songless:imports';
const MAX_IMPORTS = 8;

const SUPA = {
  url: 'https://nxufimenvkraxjwaxxdx.supabase.co',
  key: 'sb_publishable_FMaVi6b-LX1dnIU5JOq3DQ_PdPadmMx',
};

const ALL_POOL = '__all';
const LANG_LABEL = { english: 'English', hindi: 'Hindi' };
const HINDI_GENRES = new Set(['bollywood', 'hindi', 'indian', 'filmi', 'ghazal', 'sufi', 'devotional']);
const DEVANAGARI = /[\u0900-\u097f]/;

// Which language a pool is in. Genre is the reliable signal from iTunes, and a
// Devanagari title or artist settles it on its own.
function languageOf(songs) {
  if (!songs || !songs.length) return 'english';
  let hindi = 0;
  for (const song of songs) {
    const g = String(song.genre || '').toLowerCase();
    if (HINDI_GENRES.has(g) || DEVANAGARI.test(song.title || '') || DEVANAGARI.test(song.artist || '')) hindi++;
  }
  return hindi / songs.length >= 0.5 ? 'hindi' : 'english';
}

// A whole-language pool is labelled by the language alone; a curated or
// imported playlist keeps its name behind the language so two pools of the
// same language stay tellable apart.
function poolLabel(list) {
  const lang = LANG_LABEL[list.language] || 'English';
  return list.whole ? lang : lang + ' · ' + list.name;
}

const cleanName = (n) =>
  String(n || 'Playlist')
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '')
    .replace(/\s*-\s*playlist\s*$/i, '')
    .trim() || 'Playlist';

function readImports() {
  try {
    const rows = JSON.parse(localStorage.getItem(IMPORTS_KEY) || '[]');
    return Array.isArray(rows) ? rows.filter((r) => r && r.slug && Array.isArray(r.songs)) : [];
  } catch (_) {
    return [];
  }
}

function writeImports(rows) {
  try {
    localStorage.setItem(IMPORTS_KEY, JSON.stringify(rows.slice(0, MAX_IMPORTS)));
  } catch (_) {}
}

function loadImported() {
  for (const row of readImports()) {
    const songs = (row.songs || []).filter((s) => s && s.title && s.preview);
    if (!songs.length) continue;
    state.playlistSongs.set(row.slug, songs);
    if (!state.playlists.some((p) => p.slug === row.slug)) {
      state.playlists.push({
        slug: row.slug,
        name: cleanName(row.name),
        count: songs.length,
        imported: true,
        language: row.language || languageOf(songs),
      });
    }
  }
}

function forgetImport(slug) {
  writeImports(readImports().filter((r) => r.slug !== slug));
  state.playlistSongs.delete(slug);
  state.playlists = state.playlists.filter((p) => p.slug !== slug);
  if (state.playlist === slug) state.playlist = null;
  persistFilters();
  buildPlaylistChips();
  refreshPool();
}

async function importPlaylist() {
  const input = $('importUrl');
  const note = $('importNote');
  const btn = $('importBtn');
  if (!input || !note || !btn) return;
  const link = (input.value || '').trim();
  note.className = 'import-note';
  if (!/^https?:\/\//.test(link)) {
    note.className = 'import-note bad';
    note.textContent = 'Paste a Spotify or Apple Music playlist link.';
    return;
  }
  btn.disabled = true;
  input.disabled = true;
  const post = async (payload) => {
    const res = await fetch(SUPA.url + '/functions/v1/import-playlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPA.key, Authorization: 'Bearer ' + SUPA.key },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || 'That import did not work.');
    return data;
  };
  try {
    note.className = 'import-note';
    note.textContent = 'Reading the playlist…';
    const parsed = await post({ op: 'parse', url: link });
    const tracks = parsed.tracks || [];
    note.textContent = 'Found ' + tracks.length + ' tracks. Matching 0 of ' + tracks.length + '.';

    // matching is the slow part, so report it track by track in batches
    const songs = [];
    const BATCH = 15;
    for (let i = 0; i < tracks.length; i += BATCH) {
      const got = await post({ op: 'match', tracks: tracks.slice(i, i + BATCH) });
      songs.push(...(got.songs || []));
      const done = Math.min(i + BATCH, tracks.length);
      note.textContent =
        'Matching ' + done + ' of ' + tracks.length + ' tracks… ' + songs.length + ' matched so far.';
    }

    if (songs.length < 5) {
      note.className = 'import-note bad';
      note.textContent = 'Only ' + songs.length + ' of ' + tracks.length + ' tracks had a preview, not enough for a round.';
      return;
    }

    const name = cleanName(parsed.name);
    const slug = (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'playlist') +
      '-' + Math.random().toString(36).slice(2, 6);
    const rows = readImports().filter((r) => r.slug !== slug);
    rows.unshift({
      slug,
      name,
      language: languageOf(songs),
      added: Date.now(),
      songs,
    });
    writeImports(rows);
    loadImported();
    buildPlaylistChips();
    const skipped = Math.max(0, tracks.length - songs.length);
    note.className = 'import-note good';
    note.textContent =
      'Added "' + name + '" to this device: ' + songs.length + ' of ' + tracks.length + ' tracks had a preview' +
      (skipped ? ', ' + skipped + ' skipped.' : '.');
    input.value = '';
    await selectPlaylist(slug);
  } catch (err) {
    note.className = 'import-note bad';
    note.textContent = (err && err.message) || 'Could not reach the importer. Check the link and try again.';
  } finally {
    btn.disabled = false;
    input.disabled = false;
  }
}

async function ensurePlaylist(slug) {
  if (!slug) return null;
  if (state.playlistSongs.has(slug)) return state.playlistSongs.get(slug);
  try {
    const res = await fetch(asset('playlists/' + slug + '.json'), { cache: 'no-cache' });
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
  if (!box || !block) return;
  box.innerHTML = '';
  if (!state.playlists.length) {
    block.classList.add('hidden');
    return;
  }
  block.classList.remove('hidden');

  // no count on this one: it is the union of every pool, and the exact number
  // is only known once the pools are loaded, so the line under the panel says it
  const every = document.createElement('button');
  every.className = 'chip';
  every.textContent = 'All songs';
  every.setAttribute('aria-pressed', String(state.playlist === ALL_POOL));
  every.addEventListener('click', () => selectPlaylist(ALL_POOL));
  box.appendChild(every);

  const pools = [
    { slug: null, name: 'Catalogue', language: 'english', whole: true, count: state.catalogue.length },
    ...state.playlists,
  ];
  const ordered = pools.sort((a, b) => {
    const rank = (p) => (p.slug === null ? 0 : p.whole ? 1 : 2);
    return rank(a) - rank(b) || (b.count || 0) - (a.count || 0);
  });

  for (const list of ordered) {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.textContent = poolLabel(list) + (list.count ? ' (' + fmt(list.count) + ')' : '');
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
const artistKeyOf = (song) => song.artist_key || song.artist;
const eraFromValue = () =>
  state.filters.yearFrom == null ? YEAR_MIN : Math.max(YEAR_MIN, Math.min(YEAR_MAX, state.filters.yearFrom));
const eraToValue = () =>
  state.filters.yearTo == null ? YEAR_MAX : Math.max(YEAR_MIN, Math.min(YEAR_MAX, state.filters.yearTo));
const eraLabel = () => {
  const a = eraFromValue();
  const b = eraToValue();
  return a === b ? String(a) : a + ' – ' + b;
};

function buildFilters() {
  renderGenres();
  renderArtists();
  syncOptions();
}

// Genre chips follow whatever pool is loaded, and disappear when the pool has
// only one genre to offer (a Bollywood or single-playlist pool).
function renderGenres() {
  const base = state.base || state.catalogue;
  renderCategories(base);
  const counts = new Map();
  for (const song of base) {
    const g = song.genre || 'other';
    counts.set(g, (counts.get(g) || 0) + 1);
  }
  const genres = [...counts.keys()]
    .filter((g) => counts.get(g) >= 5)
    .sort((a, b) => counts.get(b) - counts.get(a));

  const block = $('genreBlock');
  const box = $('genres');
  if (!block || !box) return;
  const show = genres.length > 1;
  block.classList.toggle('hidden', !show);
  box.innerHTML = '';
  if (!show) return;

  const chip = (label, count, pressed, onClick) => {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.setAttribute('aria-pressed', String(pressed));
    const name = document.createElement('span');
    name.textContent = label;
    const n = document.createElement('span');
    n.className = 'chip-count';
    n.textContent = count;
    btn.append(name, n);
    btn.addEventListener('click', onClick);
    box.appendChild(btn);
  };

  chip('All', base.length, state.filters.genres.length === 0, () => {
    state.filters.genres = [];
    persistFilters();
    buildFilters();
    refreshPool();
  });

  for (const g of genres) {
    chip(GENRE_LABELS[g] || g, counts.get(g), state.filters.genres.includes(g), () => {
      const on = state.filters.genres.includes(g);
      state.filters.genres = on
        ? state.filters.genres.filter((x) => x !== g)
        : [...state.filters.genres, g];
      persistFilters();
      buildFilters();
      refreshPool();
    });
  }
}

// Categories are the tags a song carries beyond its genre and year: Popular,
// Classics, New Hits, and whatever theme is added to the index next. Picking
// two narrows to songs in both, the way a filter is expected to behave.
function renderCategories(base) {
  const block = $('catBlock');
  const box = $('cats');
  if (!block || !box) return;
  const counts = new Map();
  for (const song of base) {
    for (const c of song.cats || []) counts.set(c, (counts.get(c) || 0) + 1);
  }
  const shown = state.categories
    .filter((c) => CAT_GROUPS.has(c.group) && counts.get(c.slug))
    .sort((a, b) => (a.group === b.group ? 0 : a.group === 'core' ? -1 : 1));

  box.innerHTML = '';
  block.classList.toggle('hidden', shown.length === 0);
  if (!shown.length) return;

  for (const cat of shown) {
    const on = state.filters.cats.includes(cat.slug);
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.setAttribute('aria-pressed', String(on));
    const name = document.createElement('span');
    name.textContent = cat.name;
    const n = document.createElement('span');
    n.className = 'chip-count';
    n.textContent = counts.get(cat.slug);
    btn.append(name, n);
    btn.addEventListener('click', () => {
      state.filters.cats = on
        ? state.filters.cats.filter((x) => x !== cat.slug)
        : [...state.filters.cats, cat.slug];
      persistFilters();
      buildFilters();
      refreshPool();
    });
    box.appendChild(btn);
  }
}

// Counts are for the pool with every filter applied except the artist itself,
// so selecting an artist never turns everyone else into "1".
function renderArtists() {
  const box = $('artistList');
  if (!box) return;
  const q = ($('artistSearch').value || '').trim().toLowerCase();
  const pool = state.artistPool || state.base || state.catalogue;

  const counts = new Map();
  for (const song of pool) {
    const key = artistKeyOf(song);
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const picked = state.filters.artists;
  const rows = [...counts.entries()]
    .filter(([name]) => !q || name.toLowerCase().includes(q))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  box.innerHTML = '';

  const row = (label, count, value, note) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(value === null ? picked.length === 0 : picked.includes(value)));
    const name = document.createElement('span');
    name.textContent = label;
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = note || count;
    btn.append(name, n);
    btn.addEventListener('click', () => {
      if (value === null) {
        state.filters.artists = [];
      } else if (state.filters.artists.includes(value)) {
        state.filters.artists = state.filters.artists.filter((a) => a !== value);
      } else {
        state.filters.artists = [...state.filters.artists, value];
      }
      persistFilters();
      buildFilters();
      refreshPool();
    });
    li.appendChild(btn);
    box.appendChild(li);
  };

  row('All artists', pool.length, null, pool.length);

  // every picked artist stays visible at the top, with its real count
  for (const name of picked) {
    if (counts.has(name)) row(name, counts.get(name), name);
  }

  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'artist-empty';
    li.textContent = 'No artist matches "' + ($('artistSearch').value || '').trim() + '".';
    box.appendChild(li);
  } else {
    // a short list that grows on request, not a scroller inside the page
    const rest = rows.filter(([name]) => !picked.includes(name));
    for (const [name, count] of rest.slice(0, state.artistsShown)) row(name, count, name);
    $('artistMore').hidden = rest.length <= state.artistsShown;
  }
  if (!rows.length) $('artistMore').hidden = true;
  const note = $('artistNote');
  if (note) {
    const total = counts.size;
    // the section label already says "Artists", so this is numbers only
    const base = q ? rows.length + ' of ' + total : String(total);
    note.textContent = picked.length ? picked.length + ' picked · ' + base : base;
  }
}

function syncOptions() {
  syncHomeBoardLink();
  const fromEl = $('eraFrom');
  const toEl = $('eraTo');
  if (!fromEl || !toEl) return;
  for (const el of [fromEl, toEl]) {
    el.min = String(YEAR_MIN);
    el.max = String(YEAR_MAX);
  }
  const a = eraFromValue();
  const b = eraToValue();
  fromEl.value = String(a);
  toEl.value = String(b);

  const span = YEAR_MAX - YEAR_MIN || 1;
  const fill = $('eraFill');
  fill.style.left = ((a - YEAR_MIN) / span) * 100 + '%';
  fill.style.width = ((b - a) / span) * 100 + '%';
  $('eraText').textContent = eraLabel();

  if (a === b && a === YEAR_MIN) {
    fromEl.style.zIndex = '4';
    toEl.style.zIndex = '5';
  } else if (a === b) {
    fromEl.style.zIndex = '5';
    toEl.style.zIndex = '4';
  } else {
    fromEl.style.zIndex = '4';
    toEl.style.zIndex = '4';
  }

  const base = state.base || state.catalogue;
  const hasStreams = base.some((song) => (song.streams || 0) > 0);
  const forget = $('forgetBtn');
  if (forget) {
    const picked = state.playlists.find((p) => p.slug === state.playlist);
    forget.classList.toggle('hidden', !(picked && picked.imported));
  }
  $('hitsOnly').parentElement.classList.toggle('hidden', !hasStreams);
  $('hitsOnly').setAttribute('aria-pressed', String(!!state.filters.hitsOnly && hasStreams));
  $('explicitOk').setAttribute('aria-pressed', String(state.filters.explicitOk !== false));
}

let poolTimer = 0;
const queuePool = () => {
  clearTimeout(poolTimer);
  poolTimer = setTimeout(refreshPool, 90);
};

function wireOptions() {
  const search = $('artistSearch');
  if (search) search.addEventListener('input', () => {
    state.artistsShown = 6;
    renderArtists();
  });
  on('artistMore', 'click', () => {
    state.artistsShown += 20;
    renderArtists();
  });

  const fromEl = $('eraFrom');
  const toEl = $('eraTo');
  const onEra = (which) => {
    let a = +fromEl.value;
    let b = +toEl.value;
    if (a > b) {
      if (which === 'from') { a = b; fromEl.value = String(b); }
      else { b = a; toEl.value = String(a); }
    }
    state.filters.yearFrom = a === YEAR_MIN ? null : a;
    state.filters.yearTo = b === YEAR_MAX ? null : b;
    syncOptions();
    persistFilters();
    queuePool();
  };
  if (fromEl) fromEl.addEventListener('input', () => onEra('from'));
  if (toEl) toEl.addEventListener('input', () => onEra('to'));

  const hits = $('hitsOnly');
  if (hits) hits.addEventListener('click', () => {
    state.filters.hitsOnly = !state.filters.hitsOnly;
    syncOptions();
    persistFilters();
    refreshPool();
  });

  const expl = $('explicitOk');
  if (expl) expl.addEventListener('click', () => {
    state.filters.explicitOk = state.filters.explicitOk === false;
    syncOptions();
    persistFilters();
    refreshPool();
  });
}

const persistFilters = () =>
  saveJSON(STORE.settings, {
    genres: state.filters.genres,
    cats: state.filters.cats,
    artists: state.filters.artists,
    yearFrom: state.filters.yearFrom,
    yearTo: state.filters.yearTo,
    hitsOnly: !!state.filters.hitsOnly,
    explicitOk: state.filters.explicitOk !== false,
    playlist: state.playlist,
  });

async function refreshPool() {
  let base = state.catalogue;
  if (state.playlist === ALL_POOL) {
    const seen = new Set();
    base = [];
    for (const song of state.catalogue) {
      if (seen.has(song.id)) continue;
      seen.add(song.id);
      base.push(song);
    }
    for (const list of state.playlists) {
      const songs = (await ensurePlaylist(list.slug)) || [];
      for (const song of songs) {
        if (seen.has(song.id)) continue;
        seen.add(song.id);
        base.push(song);
      }
    }
  } else if (state.playlist) {
    const songs = await ensurePlaylist(state.playlist);
    base = songs || [];
  }
  state.base = base;

  // a filter that the loaded pool cannot satisfy is dropped, not left to
  // silently empty the pool
  if (!$('genres') && !$('cats') && !$('artistList')) return;
  const present = new Set(base.map((song) => song.genre || 'other'));
  const kept = state.filters.genres.filter((g) => present.has(g));
  if (kept.length !== state.filters.genres.length) {
    state.filters.genres = kept;
    persistFilters();
  }
  const keptArtists = state.filters.artists.filter((a) => base.some((song) => artistKeyOf(song) === a));
  if (keptArtists.length !== state.filters.artists.length) {
    state.filters.artists = keptArtists;
    persistFilters();
  }
  const presentCats = new Set();
  for (const song of base) for (const c of song.cats || []) presentCats.add(c);
  const keptCats = state.filters.cats.filter((c) => presentCats.has(c));
  if (keptCats.length !== state.filters.cats.length) {
    state.filters.cats = keptCats;
    persistFilters();
  }
  if (state.filters.hitsOnly && !base.some((song) => (song.streams || 0) > 0)) {
    state.filters.hitsOnly = false;
    persistFilters();
  }

  const years = base.map((song) => song.year).filter((y) => y > 0);
  if (years.length) {
    YEAR_MIN = Math.min(...years);
    YEAR_MAX = Math.max(...years);
  }

  const from = eraFromValue();
  const to = eraToValue();
  const inEra = base.filter((song) => song.year >= from && song.year <= to);

  state.artistPool = inEra.filter((song) => {
    if (state.filters.hitsOnly && (song.streams || 0) < HITS_STREAMS) return false;
    if (state.filters.explicitOk === false && song.explicit) return false;
    if (state.filters.genres.length && !state.filters.genres.includes(song.genre || 'other')) return false;
    if (state.filters.cats.length && !state.filters.cats.every((c) => (song.cats || []).includes(c))) return false;
    return true;
  });

  state.pool = state.filters.artists.length
    ? state.artistPool.filter((song) => state.filters.artists.includes(artistKeyOf(song)))
    : state.artistPool;

  renderGenres();
  renderArtists();
  syncOptions();

  const parts = [];
  const list = state.playlists.find((p) => p.slug === state.playlist);
  if (state.playlist === ALL_POOL) parts.push('All songs');
  else if (list) parts.push(poolLabel(list));
  else parts.push('English');
  if (state.filters.artists.length) {
    parts.push(state.filters.artists.length === 1
      ? state.filters.artists[0]
      : state.filters.artists.length + ' artists');
  }
  if (state.filters.yearFrom != null || state.filters.yearTo != null) parts.push(eraLabel());
  if (state.filters.hitsOnly) parts.push('Hits only');
  if (state.filters.explicitOk === false) parts.push('Clean only');
  if (state.filters.genres.length) parts.push(state.filters.genres.map((g) => GENRE_LABELS[g] || g).join(', '));
  if (state.filters.cats.length) parts.push(state.filters.cats.map(catName).join(' + '));
  const summaryEl = $('optSummary');
  if (summaryEl) summaryEl.textContent = parts.join(' · ') || 'everything';

  const eraCount = $('eraCount');
  if (eraCount) eraCount.textContent = fmt(state.pool.length) + ' songs';
  // the footer says what is loaded, so it has to follow the chosen pool
  const countNote = $('countNote');
  if (countNote) {
    if (state.playlist === ALL_POOL) {
      countNote.textContent = fmt(base.length) + ' songs across every pool.';
    } else if (list) {
      countNote.textContent = list.whole
        ? fmt(base.length) + ' songs in the ' + (LANG_LABEL[list.language] || 'English') + ' pool.'
        : fmt(base.length) + ' songs in ' + list.name + '.';
    } else {
      countNote.textContent = fmt(base.length) + ' songs in the catalogue.';
    }
  }
  const explicitNote = $('explicitNote');
  if (explicitNote) {
    explicitNote.textContent = base.filter((song) => song.explicit).length + ' explicit';
  }

  // a two song pool still makes a run, it is just a short one
  const enough = state.pool.length >= 2;
  const startBtn = $('start');
  if (startBtn) startBtn.disabled = !enough;
  const where = state.playlist === ALL_POOL ? 'every pool' : list ? poolLabel(list) : 'the English catalogue';
  const info = $('poolInfo');
  if (info) info.textContent = enough
    ? fmt(state.pool.length) + ' songs in ' + where + (state.pool.length < CONFIG.songsPerRun ? ', a short run of ' + state.pool.length : '')
    : 'That pool has ' + state.pool.length + ' songs, pick a wider filter.';
}

// the home page's way into the board: the same link the score page offers after
// a post, pointed at the pool the player last picked
function syncHomeBoardLink() {
  const link = $('homeBoardLink');
  if (!link) return;
  const pool = poolNow();
  link.href = '/leaderboard/' + (pool === 'all' ? '' : '?pool=' + encodeURIComponent(pool));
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
// ---------- setup screen ------------------------------------------------------
// Everything about the round is chosen here before it starts: the pool (the same
// options the gear opens mid-run) and where the clip starts.
function mountOptions(host) {
  const body = $('optBody');
  // in the sheet the options go above the Apply bar
  if (body && host && body.parentElement !== host) host.insertBefore(body, host.querySelector('.sheet-foot'));
}

function renderClipStartNote() {
  const note = $('clipStartNote');
  if (!note) return;
  note.textContent = floorMs() === CONFIG.minClipMs
    ? 'Every song starts at ' + label(floorMs()) + ', worth the most.'
    : 'Starting at ' + label(floorMs()) + ' pays less than starting at ' + label(CONFIG.minClipMs) + '.';
}

function buildClipStartSeg() {
  const box = $('clipStartSeg');
  if (!box) return;
  box.innerHTML = '';
  for (const ms of CONFIG.presetsMs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label(ms);
    btn.dataset.ms = String(ms);
    setOpen(btn, ms, CONFIG.minClipMs, CONFIG.maxClipMs);
    const on = ms === floorMs();
    btn.className = 'chip';
    btn.setAttribute('aria-pressed', String(on));
    btn.addEventListener('click', () => {
      state.startClip = ms;
      buildClipStartSeg();
      renderClipStartNote();
    });
    box.appendChild(btn);
  }
}

// ---------- moving between pages ---------------------------------------------
// Home keeps its two views in one document (the start screen and the setup for a
// run); the round and the score are their own pages.
function showSetup() {
  if (PAGE !== 'home') { go('/'); return; }
  mountOptions($('setupOptsHost'));
  buildClipStartSeg();
  renderClipStartNote();
  document.body.dataset.screen = 'setup';
  setGround(0);
  window.scrollTo(0, 0);
  $('screen-start').classList.add('hidden');
  $('screen-setup').classList.remove('hidden');
  refreshPool();
}

function showStart() {
  if (PAGE !== 'home') { go('/'); return; }
  document.body.dataset.screen = 'start';
  setGround(0);
  window.scrollTo(0, 0);
  $('screen-setup').classList.add('hidden');
  $('screen-start').classList.remove('hidden');
  refreshPool();
}

// the setup is a choice of pool and clip length; the round itself lives at /play/
function beginRound() {
  if (PAGE !== 'home') return;
  const pool = state.playlist;
  go('/play/' + (pool ? '?pool=' + encodeURIComponent(pool) : ''));
}

function exitRun() {
  stopRevealAudio();
  AudioKit.stop();
  go('/');
}

function showGameScreen() {
  document.body.dataset.screen = 'game';
  setGround(groundOf(state.run.index));
}

function startRun(record, dealt, opts) {
  AudioKit.init(); // must happen inside the tap
  const songs = Array.isArray(dealt) && dealt.length ? dealt : dealRun();
  state.run = { songs, index: 0, total: 0, results: [] };
  if (opts && opts.daily) state.run.daily = opts.daily;
  if (opts && opts.challenge) state.run.challenge = true;
  state.boardKey = 'pool';
  const statsPanel = $('statsPanel');
  if (statsPanel) statsPanel.classList.add('hidden');
  // a narrow filter (one artist, a small playlist) can leave fewer than five
  // songs; the run is as long as the pool allows and the ceiling follows it
  showGameScreen();
  if ($('roundTotal')) $('roundTotal').textContent = ' / ' + songs.length;
  if ($('maxScore')) $('maxScore').textContent = ' / ' + fmt(songs.length * CONFIG.topPoints);
  if ($('total')) $('total').textContent = '0';
  loadRound();
}

function loadRound() {
  stopRevealAudio();
  const song = state.run.songs[state.run.index];
  state.current = { song, unlockedMs: floorMs(), playheadMs: 0, wrong: [], revealed: false };
  state.candidates = [];
  state.activeCandidate = -1;

  // the reveal borrows the waveform; put it back in the stage box here, so every
  // way into a round has it, including a new run after leaving on a reveal
  const wave = $('wave');
  const box = document.querySelector('#stage-play .stage');
  if (wave && box && wave.parentElement !== box) box.insertBefore(wave, $('waveHint'));

  $('stage-play').classList.remove('hidden');
  $('stage-reveal').classList.add('hidden');
  $('guess').value = '';
  $('guess').disabled = false;
  $('results').hidden = true;
  $('results').innerHTML = '';
  $('feedback').textContent = '';
  $('feedback').className = 'feedback';
  $('wrongs').innerHTML = '';
  $('playIcon').dataset.icon = 'play';
  $('playText').textContent = 'Play ' + label(floorMs());
  $('play').classList.remove('busy');
  $('roundNow').textContent = String(state.run.index + 1);

  setGround(groundOf(state.run.index));
  window.scrollTo(0, 0);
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

function renderClip() {
  const cur = state.current;
  $('clipLabel').textContent = label(cur.unlockedMs);
  setOpen($('clipLabel'), cur.unlockedMs, CONFIG.minClipMs, CONFIG.maxClipMs);
  const worth = Math.max(0, worthOf(cur.unlockedMs) - CONFIG.penaltyPerWrong * cur.wrong.length);
  $('worth').textContent = fmt(worth) + ' pts';
  for (const btn of $('presets').children) {
    const ms = Number(btn.dataset.ms);
    const spent = ms < cur.unlockedMs;
    btn.classList.toggle('on', ms === cur.unlockedMs);
    btn.classList.toggle('spent', spent);
    btn.disabled = spent;
    btn.setAttribute('aria-disabled', String(spent));
  }
  if (!AudioKit.playing && $('playIcon').dataset.icon !== 'load') $('playText').textContent = 'Play ' + label(cur.unlockedMs);
  // the clip only ever widens, so say where it is instead of leaving the row
  // looking broken once every preset is behind you
  const hint = $('waveHint');
  hint.classList.toggle('hidden', cur.revealed);
  hint.textContent = cur.unlockedMs > floorMs()
    ? 'The clip only widens. You are at ' + label(cur.unlockedMs) + '.'
    : 'Drag the waveform to widen the clip';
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
const seededPeaks = (id, count) => {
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

  // waveform colours come from the theme tokens, not a filter over the canvas
  const css = getComputedStyle(document.documentElement);
  const tok = (name, fallback) => (css.getPropertyValue(name) || '').trim() || fallback;
  const litCol = tok('--wave-lit', '#17112b');
  const dimCol = tok('--wave-dim', 'rgba(23,17,43,.24)');
  const edgeCol = tok('--wave-edge', '#17112b');
  const headCol = tok('--wave-head', '#17112b');

  const peaks = AudioKit.peaks(cur.song, barCount(w)) || seededPeaks(cur.song.id, barCount(w));
  const n = peaks.length;
  const slot = w / n;
  // after the reveal the waveform is the whole track, not the clip window
  const buffer = AudioKit.buffers.get(cur.song.id);
  const revealed = cur.revealed && buffer;
  const spanMs = revealed ? Math.round(buffer.duration * 1000) : CONFIG.maxClipMs;
  const unlockX = (cur.unlockedMs / spanMs) * w;
  const barW = Math.max(1.5, slot * 0.6);

  for (let i = 0; i < n; i++) {
    const x = i * slot + (slot - barW) / 2;
    const ph = Math.max(3, peaks[i] * (h - 8));
    const y = (h - ph) / 2;
    const lit = revealed || i * slot + slot / 2 <= unlockX;
    g.fillStyle = lit ? litCol : dimCol;
    g.fillRect(x, y, barW, ph);
  }

  // unlock boundary
  if (!revealed) {
    g.fillStyle = edgeCol;
    g.fillRect(unlockX - 1, 0, 2, h);
  }

  const posMs = AudioKit.playing ? AudioKit.positionMs() : cur.playheadMs;
  if (posMs != null && posMs > 0) {
    const px = (posMs / spanMs) * w;
    g.fillStyle = headCol;
    g.fillRect(clamp(px, 0, w) - 1, 0, 2, h);
  }
}

function animateWave() {
  cancelAnimationFrame(rafId);
  const tick = () => {
    drawWave();
    const cur = state.current;
    if (cur && AudioKit.playing) {
      const pos = AudioKit.positionMs();
      if (pos != null) {
        const frac = Math.max(0, Math.min(1, pos / Math.max(1, cur.unlockedMs)));
        $('play').style.setProperty('--play', frac.toFixed(3));
      }
    }
    if (AudioKit.playing) {
      rafId = requestAnimationFrame(tick);
    } else {
      $('playIcon').dataset.icon = 'play';
      $('play').classList.remove('busy');
      $('play').style.setProperty('--play', '0');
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
    $('playText').textContent = 'Play ' + label(cur.unlockedMs);
    drawWave();
    return;
  }

  if (!AudioKit.buffers.has(cur.song.id)) {
    $('play').classList.add('busy');
    $('playIcon').dataset.icon = 'load';
    $('playText').textContent = 'Loading…';
    try {
      await AudioKit.load(cur.song);
    } catch (err) {
      $('play').classList.remove('busy');
      $('playIcon').dataset.icon = 'play';
      $('playText').textContent = 'Play ' + label(cur.unlockedMs);
      $('feedback').className = 'feedback bad';
      $('feedback').textContent = 'That preview would not load. Skip and try the next one.';
      return;
    }
    // the song may have been skipped while it was loading
    if (state.current !== cur || cur.revealed) return;
    $('play').classList.remove('busy');
  }

  const from = cur.playheadMs;
  const to = cur.unlockedMs;
  const started = AudioKit.play(cur.song, from, to > from ? to : from + CONFIG.stepMs, () => {
    $('playIcon').dataset.icon = 'play';
    $('playText').textContent = 'Play ' + label(cur.unlockedMs);
    $('play').classList.remove('busy');
    drawWave();
  });
  if (started) {
    $('playIcon').dataset.icon = 'stop';
    $('playText').textContent = 'Playing ' + label(to - from);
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
  fitResults(list, $('guess'));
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
    $('feedback').textContent = 'Nothing in this pool matches that.';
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
// The reveal is the moment you finally hear what it was: the whole preview,
// from the top, on the same Apple audio the clip already streams.
async function playRevealSong(song) {
  try {
    await AudioKit.load(song);
  } catch (_) {
    if (!state.current || state.current.song !== song) return false;
    $('revealPlay').textContent = 'That preview would not load';
    return false;
  }
  // never play an answer into the next round
  if (!state.current || state.current.song !== song) return false;
  const buffer = AudioKit.buffers.get(song.id);
  const fullMs = buffer ? Math.round(buffer.duration * 1000) : CONFIG.maxClipMs;
  const started = AudioKit.play(song, 0, fullMs, () => {
    $('revealPlay').textContent = 'Play';
  });
  $('revealPlay').textContent = started ? 'Stop' : 'Play';
  // keep redrawing while the track runs, so the playhead actually travels
  if (started) animateWave();
  return started;
}

// The reveal owns the preview audio while it is on screen. Every way out of the
// reveal calls this one stop first, so a track never runs into the next round.
function stopRevealAudio() {
  if (AudioKit.playing) AudioKit.stop();
  const btn = $('revealPlay');
  if (btn) btn.textContent = 'Play';
}

function reveal(points, correct) {
  const cur = state.current;
  const song = cur.song;
  cur.revealed = true;
  AudioKit.stop();

  state.run.total += points;
  state.run.results.push({ song, points, correct, ms: cur.unlockedMs, wrong: cur.wrong.length });
  $('total').textContent = fmt(state.run.total);

  const recent = loadJSON(STORE.recent, []);
  saveJSON(STORE.recent, [song.id, ...recent.filter((id) => id !== song.id)].slice(0, CONFIG.recentMemory));

  $('stage-play').classList.add('hidden');
  $('stage-reveal').classList.remove('hidden');
  // the answer keeps the waveform, so the playhead can run through the track
  const wave = $('wave');
  if (wave && wave.parentElement !== $('revealWave')) $('revealWave').appendChild(wave);
  $('revealBadge').textContent = correct ? 'Named it' : 'Skipped';
  $('art').src = (song.artwork || '').replace('300x300bb', '600x600bb');
  $('art').alt = song.title;
  $('revealTitle').textContent = song.title;
  $('revealArtist').textContent = song.artist;
  $('revealYear').textContent = [song.year, GENRE_LABELS[song.genre] || song.genre].filter(Boolean).join(' · ');
  $('revealPoints').innerHTML = correct
    ? '<b>+' + fmt(points) + '</b> with ' + label(cur.unlockedMs) + ' open'
    : '<b>+0</b>';
  $('next').textContent = state.run.index + 1 >= state.run.songs.length ? 'See the score' : 'Next song';
  $('revealPlay').textContent = 'Stop';
  playRevealSong(song);

  AudioKit.prefetch(state.run.songs[state.run.index + 1]);
}

function nextRound() {
  stopRevealAudio();
  state.run.index += 1;
  if (state.run.index >= state.run.songs.length) {
    endRun();
  } else {
    loadRound();
  }
}

// the round is over: hand it to the score page rather than drawing it here
function endRun() {
  stopRevealAudio();
  AudioKit.stop();
  const run = state.run;
  const rec = {
    total: run.total,
    pool: poolNow(),
    daily: run.daily || null,
    challenge: run.challenge && state.challenge ? { ...state.challenge } : null,
    songs: run.songs.map((song) => ({
      id: song.id, title: song.title, artist: song.artist, year: song.year,
      genre: song.genre, artwork: song.artwork, preview: song.preview,
    })),
    results: run.results.map((row) => ({
      id: row.song && row.song.id, ms: row.ms, correct: !!row.correct,
      wrong: row.wrong || 0, points: row.points || 0,
    })),
    at: Date.now(),
  };
  try { sessionStorage.setItem(RUN_KEY, JSON.stringify(rec)); } catch (_) {}
  // replace, not assign: a finished round is not a page to come back to
  location.replace('/score/');
}

// the score page: rebuild the run it was handed, then draw it
function renderScore(rec) {
  const songs = rec.songs || [];
  const byId = new Map(songs.map((song) => [String(song.id), song]));
  state.run = {
    songs,
    total: rec.total || 0,
    daily: rec.daily || null,
    challenge: !!rec.challenge,
    results: (rec.results || []).map((row) => ({
      song: byId.get(String(row.id)) || { title: 'A song', artist: '' },
      ms: row.ms, correct: !!row.correct, wrong: row.wrong || 0, points: row.points || 0,
    })),
  };
  if (rec.challenge) state.challenge = rec.challenge;
  if (rec.pool && rec.pool !== 'all') state.playlist = rec.pool;

  const total = state.run.total;
  const best = loadJSON(STORE.best, 0);
  if (total > best) {
    saveJSON(STORE.best, total);
    $('bestScore').textContent = fmt(total);
  }

  document.body.dataset.screen = 'end';
  setGround(0);
  window.scrollTo(0, 0);
  $('finalScore').textContent = fmt(total);

  const max = (state.run.songs.length || CONFIG.songsPerRun) * CONFIG.topPoints;
  const pct = total / max;
  $('endHeadline').textContent =
    pct > 0.75 ? 'That was sharp.' : pct > 0.45 ? 'Solid run.' : pct > 0.15 ? 'Some of those landed.' : 'Rough one.';

  $('endNote').textContent = total > best ? 'New best.' : 'Best so far ' + fmt(Math.max(best, total)) + '.';

  const list = $('summary');
  list.innerHTML = '';
  state.run.results.forEach((row, i) => {
    // each row wears the colour its round was played on
    const li = document.createElement('li');
    li.className = 'bleed';
    li.dataset.ground = String(groundOf(i));
    const left = document.createElement('span');
    left.className = 'sum-song';
    const title = document.createElement('b');
    title.textContent = row.song.title;
    const by = document.createElement('span');
    by.textContent = row.song.artist + (row.correct ? ' · named with ' + label(row.ms) : ' · skipped');
    left.append(title, by);
    const right = document.createElement('span');
    right.className = 'sum-points';
    right.textContent = row.points ? '+' + fmt(row.points) : '0';
    li.append(left, right);
    list.appendChild(li);
  });

  recordPlays();
  renderDuel();
  setupBoard();
}

// ---------- daily ------------------------------------------------------------
// One fixed set of five songs a day, the same five in the same order for every
// player. Nothing is picked at runtime and no job runs: the day comes from the
// server and the deal is derived from it, so two devices that load hours apart
// still meet on the same songs. The day is Asia/Kolkata midnight on the server,
// so nobody's clock decides which daily they get.
const DAILY_SONGS = 5;

const dailyDateLabel = () => {
  const day = state.daily && state.daily.day;
  if (!day) return 'today';
  const parts = String(day).split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return parts[2] + ' ' + (months[parts[1] - 1] || '');
};

// FNV-1a over the day string, then mulberry32: small, seeded, and the same
// number on every browser
const dailyHash = (text) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const dailyRng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// every song the app can play, in a fixed order, so the day's set never depends
// on which pool happens to be selected
const dailySource = async () => {
  const seen = new Set();
  const all = [];
  const push = (song) => {
    if (!song || song.id == null || !song.preview || seen.has(song.id)) return;
    seen.add(song.id);
    all.push(song);
  };
  state.catalogue.forEach(push);
  for (const list of state.playlists) {
    for (const song of (await ensurePlaylist(list.slug)) || []) push(song);
  }
  return all.sort((a, b) => String(a.id).localeCompare(String(b.id)));
};

// five bands by popularity, one song from each, walked from a seeded offset: the
// same day gives the same five in the same order everywhere, and the draw is
// spread across the catalogue rather than clustered
const dailySet = async (day) => {
  const all = await dailySource();
  if (all.length < DAILY_SONGS) return [];
  const pool = [...all].sort(
    (a, b) => (b.popularity ?? 50) - (a.popularity ?? 50) || String(a.id).localeCompare(String(b.id))
  );
  const rng = dailyRng(dailyHash('playcue-daily|' + day));
  const per = Math.ceil(pool.length / DAILY_SONGS);
  const picked = [];
  for (let i = 0; i < DAILY_SONGS; i++) {
    const band = pool.slice(i * per, (i + 1) * per);
    const from = band.length ? band : pool;
    let idx = Math.floor(rng() * from.length) % from.length;
    let guard = 0;
    while (picked.some((p) => p.id === from[idx].id) && guard++ < from.length) idx = (idx + 1) % from.length;
    if (from[idx]) picked.push(from[idx]);
  }
  return picked;
};

const dailyNote = (text, bad) => {
  const note = $('dailyNote');
  if (!note) return;
  note.className = 'meta' + (bad ? ' bad' : text ? ' good' : '');
  note.textContent = text || '';
};

const renderDaily = () => {
  const line = $('dailyLine');
  const btn = $('daily');
  const dateEl = $('dailyDate');
  const board = $('dailyBoard');
  if (!line || !btn) return;
  if (dateEl) dateEl.textContent = dailyDateLabel();
  const st = state.daily;
  if (!st) {
    line.textContent = 'Five songs, the same for everyone. One try a day.';
    btn.textContent = "Play today's daily";
    btn.disabled = false;
    if (board) board.classList.add('hidden');
    return;
  }
  const streak = st.streak ? st.streak + '-day streak' : 'first day';
  if (st.played) {
    line.textContent = 'Played today · ' + fmt(st.score) + ' · ' + streak;
    btn.textContent = 'Played today';
    btn.disabled = true;
    loadDailyPreview();
  } else {
    line.textContent = 'Five songs, the same for everyone. One try a day · ' + streak;
    btn.textContent = "Play today's daily";
    btn.disabled = false;
    if (board) board.classList.add('hidden');
  }
};

// the played state shows today's board in the card, so the day is not a dead end
const loadDailyPreview = async () => {
  const board = $('dailyBoard');
  if (!board) return;
  board.classList.remove('hidden');
  board.innerHTML = '';
  try {
    const rows = await boardCall('daily_leaderboard', { p_limit: 5 });
    if (!Array.isArray(rows) || !rows.length) {
      const li = document.createElement('li');
      li.className = 'board-empty';
      li.textContent = 'No scores yet today.';
      board.appendChild(li);
      return;
    }
    rows.forEach((row) => {
      const li = document.createElement('li');
      li.className = 'board-row';
      const rank = document.createElement('span');
      rank.className = 'board-rank';
      rank.textContent = String(row.rank);
      const name = document.createElement('span');
      name.className = 'board-name';
      name.textContent = row.name;
      const clip = document.createElement('span');
      clip.className = 'board-clip';
      clip.textContent = label(row.clip_ms);
      const score = document.createElement('span');
      score.className = 'board-score';
      score.textContent = fmt(row.score);
      li.append(rank, name, clip, score);
      board.appendChild(li);
    });
  } catch (_) {
    const li = document.createElement('li');
    li.className = 'board-empty';
    li.textContent = 'The board is not answering right now.';
    board.appendChild(li);
  }
};

const loadDaily = async () => {
  try {
    state.daily = await boardCall('daily_status', { p_device: deviceId() });
  } catch (_) {
    state.daily = null;
  }
  renderDaily();
};

const startDaily = async () => {
  if (PAGE === 'home') { go('/daily/'); return; }
  dailyNote('');
  if (!state.daily) await loadDaily();
  const st = state.daily;
  if (!st) {
    dailyNote('The daily is not answering right now. Try again in a moment.', true);
    return;
  }
  if (st.played) return;
  go('/play/?daily=' + encodeURIComponent(st.day));
};

// what the end screen says after a daily post
const dailyLine = (out) => {
  const place = out.rank ? ' · #' + out.rank + " on today's daily" : '';
  const streak = out.streak > 1 ? ' · ' + out.streak + '-day streak' : ' · day one';
  return 'Posted as ' + out.name + place + streak;
};

// ---------- head to head -----------------------------------------------------
// A challenge link carries the five songs, so the friend deals exactly the same
// five in the same order, and the score to beat. It lands on /play/ with the
// challenger already named at the top.
const parseChallenge = (search) => {
  const params = new URLSearchParams(search || '');
  const ids = (params.get('ch') || '').split('.').filter(Boolean);
  if (ids.length < 2) return null;
  const byId = new Map(state.catalogue.map((song) => [String(song.id), song]));
  const songs = ids.map((id) => byId.get(String(id))).filter(Boolean);
  if (!songs.length) return null;
  const score = Math.max(0, parseInt(params.get('s'), 10) || 0);
  const name = (params.get('n') || '').trim().slice(0, 16);
  return { songs, score, name };
};

// the end screen duel: both scores, and who took it
const renderDuel = () => {
  const box = $('duel');
  if (!box) return;
  const ch = state.challenge;
  if (!state.run || !state.run.challenge || !ch) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const mine = state.run.total;
  const theirs = ch.score;
  const who = $('duelThemWho');
  if (who) who.textContent = ch.name || 'A friend';
  const you = $('duelYou');
  if (you) you.textContent = fmt(mine);
  const them = $('duelThem');
  if (them) them.textContent = fmt(theirs);
  const line = $('duelLine');
  if (!line) return;
  const gap = Math.abs(mine - theirs);
  if (mine === theirs) line.textContent = 'Dead level.';
  else if (mine > theirs) line.textContent = 'You take it by ' + fmt(gap) + '.';
  else line.textContent = (ch.name || 'They') + ' takes it by ' + fmt(gap) + '.';
};

// ---------- stats ------------------------------------------------------------
// Kept on the device, not on the server: it is the player's own record of what
// they have named, and it costs nobody a request. One entry per song played.
const STATS_SONGS_SHOWN = 8;
const STATS_MIN_ATTEMPTS = 5;

const recordPlays = () => {
  if (!state.run || !state.run.results.length) return;
  let log = loadJSON(STORE.plays, []);
  if (!Array.isArray(log)) log = [];
  const when = Date.now();
  for (const row of state.run.results) {
    const song = row.song || {};
    log.push({ id: song.id, title: song.title, d: eraOf(song), ok: !!row.correct, t: when });
  }
  if (log.length > 600) log = log.slice(log.length - 600);
  saveJSON(STORE.plays, log);
};

const computeStats = () => {
  let log = loadJSON(STORE.plays, []);
  if (!Array.isArray(log)) log = [];
  const named = new Map();
  const byDecade = new Map();
  let streak = 0;
  let best = 0;
  for (const play of log) {
    if (play.ok) {
      streak += 1;
      if (streak > best) best = streak;
      if (play.id != null) named.set(String(play.id), play.title || '');
    } else {
      streak = 0;
    }
    if (play.d) {
      const row = byDecade.get(play.d) || { ok: 0, n: 0 };
      row.n += 1;
      if (play.ok) row.ok += 1;
      byDecade.set(play.d, row);
    }
  }
  const decades = [...byDecade.entries()]
    .filter(([, row]) => row.n >= STATS_MIN_ATTEMPTS)
    .map(([key, row]) => ({ key, rate: row.ok / row.n, n: row.n }))
    .sort((a, b) => a.rate - b.rate);
  const played = [...named.keys()].reverse().map((id) => named.get(id));
  return { named: played, best, worst: decades[0] || null, plays: log.length };
};

const renderStats = () => {
  const panel = $('statsPanel');
  if (!panel) return;
  const st = computeStats();
  const nailed = $('statsNailed');
  const list = $('statsSongs');
  const streak = $('statsStreak');
  const decade = $('statsDecade');
  const note = $('statsNote');
  if (!st.plays) {
    if (nailed) nailed.textContent = 'No runs recorded yet.';
    if (list) list.innerHTML = '';
    if (streak) streak.textContent = '';
    if (decade) decade.textContent = '';
    if (note) note.textContent = 'Finish a run and this fills in.';
    return;
  }
  if (note) note.textContent = '';
  if (nailed) {
    nailed.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = String(st.named.length);
    nailed.append(b, document.createTextNode(st.named.length === 1 ? ' song named.' : ' songs named.'));
  }
  if (list) {
    list.innerHTML = '';
    st.named.slice(0, STATS_SONGS_SHOWN).forEach((title) => {
      const li = document.createElement('li');
      li.textContent = title || 'A song';
      list.appendChild(li);
    });
  }
  if (streak) {
    streak.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = String(st.best);
    streak.append(document.createTextNode('Best streak: '), b, document.createTextNode(st.best === 1 ? ' song in a row.' : ' songs in a row.'));
  }
  if (decade) {
    decade.innerHTML = '';
    const b = document.createElement('b');
    if (st.worst) {
      const row = BOARD_ERAS.find(([k]) => k === st.worst.key);
      b.textContent = 'the ' + (row ? row[1] : st.worst.key + 's');
      decade.append(document.createTextNode('Worst decade: '), b,
        document.createTextNode(' - ' + Math.round(st.worst.rate * 100) + '% named of ' + st.worst.n + '.'));
    } else {
      b.textContent = 'not yet';
      decade.append(document.createTextNode('Worst decade: '), b,
        document.createTextNode(' - play a few more songs and it will show.'));
    }
  }
};

const toggleStats = () => {
  const panel = $('statsPanel');
  const btn = $('stats');
  if (!panel || !btn) return;
  const open = panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !open);
  btn.setAttribute('aria-expanded', String(open));
  if (open) renderStats();
};

// ---------- boards -----------------------------------------------------------
// The pool board is what a run posts to. The decade and genre boards are views
// over the same rows, filtered by the years and genres the run dealt, so nothing
// is posted twice and no score lands on a board it was not played for.
//
// Only boards the catalogue can actually fill are shown: each of these carries
// at least fifty playable songs. Re-derive the lists if the catalogue grows.
const BOARD_ERAS = [
  ['1950', '50s'], ['1960', '60s'], ['1970', '70s'], ['1980', '80s'],
  ['1990', '90s'], ['2000', '00s'], ['2010', '10s'], ['2020', '20s'],
];
const BOARD_GENRES = [
  ['bollywood', 'Bollywood'], ['pop', 'Pop'], ['rock', 'Rock'], ['alt', 'Alt'],
  ['hiphop', 'Hip-hop'], ['country', 'Country'], ['dance', 'Dance'],
  ['rnb', 'R&B'], ['indian-pop', 'Indian pop'], ['pakistani', 'Pakistani'],
];

const eraOf = (song) => (song && song.year ? String(Math.floor(song.year / 10) * 10) : '');
const genreOf = (song) => String((song && song.genre) || '').toLowerCase();

// the board's own name: the page already says Top scores
const boardHeading = (key) => {
  if (!key || key === 'pool') {
    const name = poolName();
    return name === 'all songs' ? 'All songs' : name;
  }
  const [kind, val] = key.split(':');
  if (kind === 'era') {
    const row = BOARD_ERAS.find(([k]) => k === val);
    return 'the ' + (row ? row[1] : val + 's');
  }
  const row = BOARD_GENRES.find(([k]) => k === val);
  return row ? row[1] : val;
};

const renderBoardTabs = () => {
  const box = $('boardTabs');
  if (!box) return;
  // the daily has one board and no tabs; the leaderboard page always has them
  if (PAGE !== 'leaderboard' && (!state.run || state.run.daily)) {
    box.innerHTML = '';
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const key = state.boardKey || 'pool';
  box.innerHTML = '';
  const chip = (k, text) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = text;
    btn.setAttribute('aria-pressed', String(k === key));
    btn.addEventListener('click', () => loadBoardKey(k));
    box.appendChild(btn);
  };
  chip('pool', 'This pool');
  BOARD_ERAS.forEach(([k, text]) => chip('era:' + k, text));
  BOARD_GENRES.forEach(([k, text]) => chip('genre:' + k, text));
};

const loadBoardKey = async (key, mineKey) => {
  state.boardKey = key || 'pool';
  renderBoardTabs();
  if (state.boardKey === 'pool') return loadBoard(mineKey);
  const [kind, val] = state.boardKey.split(':');
  const fn = kind === 'era' ? 'board_era' : 'board_genre';
  try {
    const rows = await boardCall(fn, { p_key: val, p_limit: BOARD.limit });
    const list = Array.isArray(rows) ? rows : [];
    renderBoard(list, mineKey, boardHeading(state.boardKey));
    return list;
  } catch (_) {
    boardDown();
    return [];
  }
};

// ---------- leaderboard ------------------------------------------------------
const deviceId = () => {
  let id = null;
  try { id = localStorage.getItem(BOARD.device); } catch (_) {}
  if (!id) {
    const raw = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    id = raw.replace(/[^a-z0-9-]/gi, '').slice(0, 40);
    try { localStorage.setItem(BOARD.device, id); } catch (_) {}
  }
  return id;
};

const boardCall = async (fn, body) => {
  const res = await fetch(BOARD.url + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: BOARD.key,
      Authorization: 'Bearer ' + BOARD.key,
    },
    body: JSON.stringify(body || {}),
  });
  if (!res.ok) throw new Error('board ' + res.status);
  return res.json();
};

const poolNow = () => (state.playlist && state.playlist !== ALL_POOL ? state.playlist : 'all');

const poolName = () => {
  if (!state.playlist || state.playlist === ALL_POOL) return 'all songs';
  const row = state.playlists.find((p) => p.slug === state.playlist);
  return row ? row.name : state.playlist;
};

const postNote = (text, bad) => {
  const note = $('postNote');
  if (!note) return;
  note.className = 'meta' + (bad ? ' bad' : text ? ' good' : '');
  note.textContent = text || '';
};

// What the end screen says after a post. The rank is the player's standing on
// the board, which is their best run, not this one: a 0-point run by someone
// already on the board keeps their old rank, so say whose score that rank is.
const boardLine = (out) => {
  const rank = out.rank ? '#' + out.rank : '';
  const outside = !out.rank || out.rank > BOARD.limit;
  const star = out.flagged ? ' Words like that get starred.' : '';
  if (out.improved) {
    return 'Posted as ' + out.name + (rank ? ' · ' + rank : '') + '.'
      + (outside ? ' Not in the top ' + BOARD.limit + ' yet.' : '') + star;
  }
  return 'Posted. Your best is still ' + fmt(out.best) + (rank ? ' at ' + rank : '') + '.' + star;
};

const boardError = (code) => {
  switch (code) {
    case 'name_short': return 'Two letters at least.';
    case 'name_long': return 'Sixteen characters at most.';
    case 'rate_fast': return 'Just posted. Give it a few seconds.';
    case 'rate_hour': return 'That is a lot of scores in one hour. Try again later.';
    case 'score_bounds': return 'That score does not match the run, so it was not posted.';
    case 'device': return 'This browser would not say who it is. Try a private window off.';
    default: return 'The board did not take that. Try again in a moment.';
  }
};

const renderBoard = (rows, mineKey, heading) => {
  const list = $('boardList');
  const title = $('boardTitle');
  if (!list || !title) return;
  title.textContent = heading || 'Top scores · ' + poolName();
  list.innerHTML = '';
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'board-empty';
    li.textContent = 'No scores on this board yet. Yours can be the first.';
    list.appendChild(li);
    return;
  }
  rows.forEach((row) => {
    const li = document.createElement('li');
    li.className = 'board-row' + (mineKey && row.name_key === mineKey ? ' mine' : '');
    const rank = document.createElement('span');
    rank.className = 'board-rank';
    rank.textContent = String(row.rank);
    const name = document.createElement('span');
    name.className = 'board-name';
    name.textContent = row.name;
    const clip = document.createElement('span');
    clip.className = 'board-clip';
    clip.textContent = label(row.clip_ms);
    const score = document.createElement('span');
    score.className = 'board-score';
    score.textContent = fmt(row.score);
    li.append(rank, name, clip, score);
    list.appendChild(li);
  });
};

const loadBoard = async (mineKey) => {
  try {
    const rows = await boardCall('leaderboard', { p_pool: poolNow(), p_limit: BOARD.limit });
    const list = Array.isArray(rows) ? rows : [];
    renderBoard(list, mineKey, boardHeading('pool'));
    return list;
  } catch (_) {
    const list = $('boardList');
    if (list) {
      list.innerHTML = '';
      const li = document.createElement('li');
      li.className = 'board-empty';
      li.textContent = 'The board is not answering right now.';
      list.appendChild(li);
    }
    return [];
  }
};

const boardDown = () => {
  const list = $('boardList');
  if (!list) return;
  list.innerHTML = '';
  const li = document.createElement('li');
  li.className = 'board-empty';
  li.textContent = 'The board is not answering right now.';
  list.appendChild(li);
};

const loadDailyBoard = async (mineKey) => {
  const heading = "Today's daily · " + dailyDateLabel();
  try {
    const rows = await boardCall('daily_leaderboard', { p_limit: BOARD.limit });
    const list = Array.isArray(rows) ? rows : [];
    renderBoard(list, mineKey, heading);
    return list;
  } catch (_) {
    boardDown();
    return [];
  }
};

const setupBoard = () => {
  const input = $('playerName');
  const btn = $('postScore');
  if (!input || !btn) return;
  btn.disabled = false;
  btn.textContent = 'Post score';
  const shareBtn = $('share');
  if (shareBtn) shareBtn.textContent = 'Challenge a friend';
  let saved = '';
  try { saved = localStorage.getItem(BOARD.name) || ''; } catch (_) {}
  input.value = saved;
  postNote('');
  const link = $('boardLink');
  if (link) {
    const pool = poolNow();
    link.href = '/leaderboard/' + (pool === 'all' ? '' : '?pool=' + encodeURIComponent(pool));
    link.classList.add('hidden');
  }
  if ($('boardList')) loadBoardKey(state.boardKey || 'pool');
};

const postScore = async () => {
  const input = $('playerName');
  const btn = $('postScore');
  if (!input || !btn || !state.run) return;
  const name = (input.value || '').replace(/\s+/g, ' ').trim();
  if (name.replace(/[^\p{L}\p{N}]/gu, '').length < 2) {
    postNote('Two letters at least.', true);
    input.focus();
    return;
  }
  btn.disabled = true;
  postNote('Posting…');
  const mistakes = state.run.results.reduce((n, row) => n + (row.wrong || 0), 0);
  try {
    const out = state.run.daily
      ? await boardCall('submit_daily', {
          p_name: name,
          p_score: state.run.total,
          p_clip_ms: floorMs(),
          p_mistakes: mistakes,
          p_device: deviceId(),
        })
      : await boardCall('submit_score_boards', {
          p_name: name,
          p_score: state.run.total,
          p_clip_ms: floorMs(),
          p_mistakes: mistakes,
          p_songs: state.run.results.length,
          p_pool: poolNow(),
          p_device: deviceId(),
          p_eras: [...new Set(state.run.songs.map(eraOf).filter(Boolean))],
          p_genres: [...new Set(state.run.songs.map(genreOf).filter(Boolean))],
        });
    if (!out || !out.ok) {
      postNote(boardError(out && out.error), true);
      btn.disabled = false;
      return;
    }
    try { localStorage.setItem(BOARD.name, name); } catch (_) {}
    btn.textContent = 'Posted';
    const mine = out.name_key || null;
    if (state.run.daily) {
      postNote(dailyLine(out), false);
      state.daily = Object.assign({}, state.daily, {
        day: out.day || (state.daily && state.daily.day),
        played: true,
        score: out.score,
        streak: out.streak,
      });
      renderDaily();
      const dailyLink = $('boardLink');
      if (dailyLink) dailyLink.classList.remove('hidden');
    } else {
      postNote(boardLine(out), false);
      const boardLink = $('boardLink');
      if (boardLink) boardLink.classList.remove('hidden');
    }
  } catch (_) {
    postNote('The board is not answering right now. Your score still counts here.', true);
    btn.disabled = false;
  }
};

// ---------- share -----------------------------------------------------------
// The link carries the pool, so whoever opens it deals from the same songs and
// posts to the same board.
// The link is a duel: it carries the five songs just played, the score, and the
// name that was posted, so whoever opens it plays the same five and sees both
// scores side by side at the end.
const shareLink = () => {
  const base = location.origin + '/play/';
  const songs = (state.run && state.run.songs) || [];
  if (!songs.length) return base;
  const params = new URLSearchParams();
  params.set('ch', songs.map((song) => song.id).join('.'));
  params.set('s', String((state.run && state.run.total) || 0));
  let name = '';
  try { name = localStorage.getItem(BOARD.name) || ''; } catch (_) {}
  if (name) params.set('n', name);
  return base + '?' + params.toString();
};

const shareNote = (text, kind) => {
  const note = $('shareNote');
  if (!note) return;
  note.className = 'meta' + (kind ? ' ' + kind : '');
  note.textContent = text || '';
};

// when neither the share sheet nor the clipboard is available the link itself
// is the fallback: a plain tap target, not a sentence about one
const shareNoteLink = (url) => {
  const note = $('shareNote');
  if (!note) return;
  note.className = 'meta share-fallback';
  note.textContent = '';
  const a = document.createElement('a');
  a.href = url;
  a.textContent = url.replace(/^https?:\/\//, '');
  note.appendChild(a);
};

const shareRun = async () => {
  const score = state.run ? state.run.total : 0;
  const line = 'I got ' + fmt(score) + ' on PlayCue. Beat that.';
  const url = shareLink();
  shareNote('');
  if (navigator.share) {
    try {
      await navigator.share({ title: 'PlayCue', text: line, url });
      shareNote('Shared.', 'good');
      return;
    } catch (_) {
      // the sheet was dismissed or refused; fall through to the clipboard
    }
  }
  try {
    await navigator.clipboard.writeText(line + ' ' + url);
    shareNote('Link copied. Paste it anywhere.', 'good');
  } catch (_) {
    shareNoteLink(url);
  }
};

// ---------- events ----------------------------------------------------------
function wire() {
  on('start', 'click', showSetup);
  on('exitRun', 'click', exitRun);
  on('setupStart', 'click', beginRound);
  on('setupBack', 'click', showStart);
  on('again', 'click', () => { stopRevealAudio(); go('/'); });

  const forgetBtn = $('forgetBtn');
  if (forgetBtn) forgetBtn.addEventListener('click', () => { if (state.playlist) forgetImport(state.playlist); });

  const statsBtn = $('stats');
  if (statsBtn) statsBtn.addEventListener('click', toggleStats);
  const dailyBtn = $('daily');
  if (dailyBtn) dailyBtn.addEventListener('click', startDaily);
  const shareBtn = $('share');
  if (shareBtn) shareBtn.addEventListener('click', shareRun);
  const postBtn = $('postScore');
  if (postBtn) postBtn.addEventListener('click', postScore);
  const nameInput = $('playerName');
  if (nameInput) {
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); postScore(); }
    });
  }

  const importBtn = $('importBtn');
  if (importBtn) importBtn.addEventListener('click', importPlaylist);
  const importInput = $('importUrl');
  if (importInput) importInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') importPlaylist(); });

  on('play', 'click', togglePlay);
  on('extend', 'click', () => {
    if (!state.current) return;
    setUnlock(state.current.unlockedMs + CONFIG.stepPressMs);
  });
  on('skip', 'click', () => {
    if (!state.current || state.current.revealed) return;
    stopRevealAudio();
    reveal(0, false);
  });
  on('next', 'click', nextRound);

  on('revealPlay', 'click', async () => {
    const cur = state.current;
    if (!cur) return;
    if (AudioKit.playing) {
      stopRevealAudio();
      return;
    }
    await playRevealSong(cur.song);
  });

  on('guess', 'input', onQuery);
  const clearBtn = $('guessClear');
  if (clearBtn) {
    const syncClear = () => { clearBtn.hidden = !$('guess').value; };
    on('guess', 'input', syncClear);
    clearBtn.addEventListener('click', () => {
      $('guess').value = '';
      $('guess').dispatchEvent(new Event('input', { bubbles: true }));
      $('guess').focus();
    });
    syncClear();
  }

  on('guess', 'keydown', (e) => {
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
  if (canvas) {
  const pointerMs = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 0, rect.width);
    // linear, because the waveform is drawn in real time: what you touch is
    // where the clip ends
    return Math.round(((x / rect.width) * CONFIG.maxClipMs) / CONFIG.stepMs) * CONFIG.stepMs;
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
  }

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
    cur.unlockedMs = snap(ms);
    cur.playheadMs = Math.min(cur.playheadMs, cur.unlockedMs);
  } else {
    // a playhead on the edge has nothing left to play, so it starts over
    // rather than running past the clip
    cur.playheadMs = cur.unlockedMs - ms < CONFIG.stepMs ? 0 : ms;
  }
  renderClip();
}

// ---------- round options sheet --------------------------------------------
// The sheet is a dialog: Escape closes it, focus goes in on open and back to
// the button on close, and Tab stays inside while it is open.
function wireSheet() {
  const sheet = $('opts');
  const openBtn = $('optsBtn');
  const closeBtn = $('optsClose');
  const applyBtn = $('optsApply');
  if (!sheet || !openBtn) return;
  const panel = sheet.querySelector('.sheet-panel');
  const bodyHome = $('optBody').parentElement;
  let lastFocus = null;

  const isOpen = () => sheet.classList.contains('open');

  function open() {
    mountOptions(bodyHome);
    lastFocus = document.activeElement;
    sheet.hidden = false;
    requestAnimationFrame(() => sheet.classList.add('open'));
    openBtn.setAttribute('aria-expanded', 'true');
    const first = panel.querySelector('button, input, a[href]');
    if (first) first.focus({ preventScroll: true });
    document.body.style.overflow = 'hidden';
  }

  function close() {
    if (!isOpen()) return;
    sheet.classList.remove('open');
    openBtn.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
    const done = () => { sheet.hidden = true; };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) done();
    else setTimeout(done, 220);
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  openBtn.addEventListener('click', () => (isOpen() ? close() : open()));
  closeBtn && closeBtn.addEventListener('click', close);
  applyBtn && applyBtn.addEventListener('click', close);
  sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); });

  document.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'Tab') return;
    const items = [...panel.querySelectorAll('button, input, a[href], [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

// handy in the browser console: Songless.state.current.song, Songless.CONFIG, ...
window.Songless = { state, CONFIG, AudioKit, worthOf, dealRun };

wireSheet();
boot();
