// Rooms: everyone streams the same public preview, the host owns the song
// list and one start timestamp, and every client derives the round and the
// phase from its own clock. No audio is relayed and no state is polled.

import { AudioKit } from './audio.js';
import { setGround, groundOf, setOpen, barCount, fitResults } from './theme.js';
import { Room, randomCode, randomId } from './rooms.js';

const CONFIG = {
  songsPerRun: 5,
  minClipMs: 250,          // where every song starts: a quarter second
  maxClipMs: 30000,
  stepMs: 100,
  presetsMs: [250, 1000, 3000],
  basePoints: 3500,
  topPoints: 11800,
  penaltyPerWrong: 500,
  curve: 1.55,
  roundMs: 30000,
  countdownMs: 3000,
  guessMs: 20000,
  lobbyMs: 6000,           // lead-in for a random match, which starts by itself
  startLeadMs: 2000,       // lead-in once the host presses Start
};

// same names as the solo page
const GENRE_LABELS = {
  pop: 'Pop', hiphop: 'Hip-hop', alt: 'Alternative', rock: 'Rock',
  dance: 'Dance', rnb: 'R&B', country: 'Country', other: 'Other',
  bollywood: 'Bollywood', metal: 'Metal', latin: 'Latin', classical: 'Classical',
  'indian-pop': 'Indian Pop', pakistani: 'Pakistani',
};

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const fmt = (n) => Math.round(n).toLocaleString('en-US');

// Each player picks where their own clip starts and how much one press adds.
// The value curve anchors on that start, so a shorter start is not worth more,
// it is just harder to name.
const clipStart = () => S.clipStart || CONFIG.minClipMs;
const clipStep = () => S.clipStep || 250;
const spanOf = (min) => Math.log(CONFIG.maxClipMs / min);
const toSlider = (ms) => Math.log(clamp(ms, clipStart(), CONFIG.maxClipMs) / clipStart()) / spanOf(clipStart());
const snap = (ms) => clamp(Math.round(ms / CONFIG.stepMs) * CONFIG.stepMs, clipStart(), CONFIG.maxClipMs);
const worthOf = (ms) => {
  const s = toSlider(ms);
  return Math.max(CONFIG.basePoints, Math.round(CONFIG.basePoints + (CONFIG.topPoints - CONFIG.basePoints) * Math.pow(1 - s, CONFIG.curve)));
};
const label = (ms) => (ms < 1000 ? (ms / 1000).toFixed(2) + 's' : ms < 10000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms / 1000) + 's');

// ---- matching, mirrors the matcher in app.js -------------------------------
const normalize = (s) =>
  (s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const coreTitle = (t) =>
  normalize((t || '').replace(/\s*[\(\[]\s*(?:feat|ft|with|from)[^)\]]*[\)\]]/gi, ' ').replace(/\s*[\(\[][^)\]]*[\)\]]/g, ' ').replace(/\s+-\s+.*$/, ' '));
const leadArtist = (a) => normalize((a || '').split(/\s*(?:,|&|\bfeat\b|\bft\b|\bx\b|\bwith\b)\s*/i)[0]);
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

const shuffle = (list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

// ---- state -----------------------------------------------------------------
const S = {
  catalogue: [],
  playlists: [],
  playlist: null,
  poolName: 'All songs',
  clipStart: 250,
  clipStep: 250,
  room: null,
  code: '',
  playerId: randomId(),
  name: '',
  isHost: false,
  songs: [],
  pool: null,              // what the answer box searches; null is the catalogue
  poolSlug: null,
  poolSongs: null,
  autoStart: false,
  startAt: 0,
  index: -1,
  phase: '',
  players: [],
  seen: new Map(),
  scores: new Map(),
  roundPoints: new Map(),
  current: null,
  candidates: [],
  activeCandidate: -1,
  ticker: null,
  heartbeat: null,
  finished: false,
};

// ---- boot ------------------------------------------------------------------
async function boot() {
  try {
    const res = await fetch('songs.json', { cache: 'no-cache' });
    const data = await res.json();
    S.catalogue = (Array.isArray(data) ? data : data.songs || []).filter((s) => s && s.title && s.preview);
  } catch (_) {
    $('lobbyMsg').textContent = 'Could not load songs.json.';
    return;
  }
  await loadPlaylists();
  renderPoolChips();

  const saved = localStorage.getItem('songless:name');
  if (saved) $('nameInput').value = saved;
  // typing should replace the remembered name, not append to it
  $('nameInput').addEventListener('focus', (e) => e.target.select());

  $('createBtn').addEventListener('click', () => startRoom(randomCode()));
  $('joinBtn').addEventListener('click', () => {
    const code = $('codeInput').value.trim().toUpperCase();
    if (code.length < 3) {
      $('lobbyMsg').textContent = 'That code looks short.';
      return;
    }
    startRoom(code, false);
  });
  $('randomBtn').addEventListener('click', startRandom);
  $('againBtn').addEventListener('click', () => location.reload());

  const params = new URLSearchParams(location.search);
  const code = (params.get('room') || '').toUpperCase();
  if (code) {
    $('codeInput').value = code;
    $('lobbyMsg').textContent = 'Tap "Join with a code" to enter room ' + code + '.';
  }
  wire();
}

async function loadPlaylists() {
  try {
    const res = await fetch('playlists/index.json', { cache: 'no-cache' });
    if (!res.ok) return;
    const data = await res.json();
    S.playlists = (Array.isArray(data) ? data : data.playlists || []).filter((p) => p && p.slug);
  } catch (_) {
    S.playlists = [];
  }
}

const IMPORTS_KEY = 'songless:imports';

function localImports() {
  try {
    const rows = JSON.parse(localStorage.getItem(IMPORTS_KEY) || '[]');
    return Array.isArray(rows) ? rows.filter((r) => r && r.slug && Array.isArray(r.songs)) : [];
  } catch (_) {
    return [];
  }
}

async function playlistSongs(slug) {
  const mine = localImports().find((r) => r.slug === slug);
  if (mine) return mine.songs.filter((s) => s && s.title && s.preview);
  try {
    const res = await fetch('playlists/' + slug + '.json', { cache: 'no-cache' });
    if (!res.ok) return [];
    const data = await res.json();
    return (Array.isArray(data) ? data : data.songs || []).filter((s) => s && s.title && s.preview);
  } catch (_) {
    return [];
  }
}

function renderPoolChips() {
  const box = $('poolChips');
  box.innerHTML = '';
  const add = (label, slug) => {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.textContent = label;
    btn.setAttribute('aria-pressed', String(S.playlist === slug));
    btn.addEventListener('click', () => {
      S.playlist = slug;
      S.poolName = slug ? label.replace(/\s*\(\d+\)$/, '') : 'English';
      renderPoolChips();
    });
    box.appendChild(btn);
  };
  // Same labelling as the solo panel: a whole-language pool is named by its
  // language, anything else keeps its name behind the language.
  const lang = { english: 'English', hindi: 'Hindi' };
  add((lang.english) + ' (' + S.catalogue.length + ')', null);
  for (const list of S.playlists) {
    const label = list.whole
      ? (lang[list.language] || 'English')
      : (lang[list.language] || 'English') + ' · ' + list.name;
    add(label + (list.count ? ' (' + list.count + ')' : ''), list.slug);
  }
  // playlists this device imported, so a host can deal a room from one. The
  // songs travel inside the room state, so guests need nothing stored locally.
  for (const row of localImports()) add('This device · ' + row.name + ' (' + row.songs.length + ')', row.slug);
}

function playerName() {
  const typed = ($('nameInput').value || '').trim().slice(0, 14);
  const name = typed || 'Player ' + S.playerId.slice(0, 3).toUpperCase();
  localStorage.setItem('songless:name', name);
  return name;
}

// ---- random match ----------------------------------------------------------
// A shared lobby channel. Everyone looking broadcasts "looking"; the first
// other id you hear is your partner. Both sides compute the same room code
// from the two ids, so no one has to hand anything over, and the smaller id
// hosts so exactly one side deals the songs.
let lobby = null;
let lobbyTimer = null;
let matched = false;

function pairCode(a, b) {
  let h = 2166136261;
  for (const ch of a + b) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  h >>>= 0;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += alphabet[h % alphabet.length];
    h = Math.floor(h / alphabet.length);
  }
  return 'M' + out;
}

function startRandom() {
  S.name = playerName();
  matched = false;
  $('lobbyMsg').textContent = 'Looking for someone to play…';
  $('createBtn').disabled = true;
  $('joinBtn').disabled = true;
  $('randomBtn').disabled = true;

  lobby = new Room({
    code: 'lobby',
    playerId: S.playerId,
    name: S.name,
    onEvent: (type, payload) => {
      if (type !== 'looking' || matched) return;
      if (!payload.playerId || payload.playerId === S.playerId) return;
      // Answer before pairing: the other side may have started looking before
      // we joined and never heard our first broadcast. Without this only the
      // later arrival pairs and the first one is left waiting.
      if (lobby) lobby.broadcast('looking', { playerId: S.playerId, name: S.name });
      matched = true;
      const ids = [S.playerId, payload.playerId].sort();
      const code = pairCode(ids[0], ids[1]);
      clearInterval(lobbyTimer);
      if (lobby) lobby.leave();
      lobby = null;
      $('lobbyMsg').textContent = '';
      startRoom(code, ids[0] === S.playerId, true);
    },
    onStatus: (status) => {
      if (status !== 'joined' || !lobby) return;
      const say = () => lobby && lobby.broadcast('looking', { playerId: S.playerId, name: S.name });
      say();
      lobbyTimer = setInterval(say, 2500);
    },
  });
  lobby.connect();

  setTimeout(() => {
    if (matched) return;
    clearInterval(lobbyTimer);
    if (lobby) lobby.leave();
    lobby = null;
    $('lobbyMsg').textContent = 'Nobody else is waiting right now. Try again, or share a room code.';
    $('createBtn').disabled = false;
    $('joinBtn').disabled = false;
    $('randomBtn').disabled = false;
  }, 30000);
}

// ---- joining ---------------------------------------------------------------
// A room someone made waits for them to press Start, so there is time to share
// the code. A random match has nobody to wait for and starts by itself.
function startRoom(code, asHost = true, autoStart = false) {
  S.code = code;
  S.name = playerName();
  S.isHost = asHost;
  S.autoStart = autoStart;
  $('screen-lobby').classList.add('hidden');
  $('screen-room').classList.remove('hidden');
  $('roomCode').textContent = code;
  $('players').innerHTML = '';
  $('board').innerHTML = '';
  $('phaseLabel').textContent = 'Connecting';
  $('roundLabel').textContent = '';
  $('gameCard').classList.add('hidden');

  S.room = new Room({
    code,
    playerId: S.playerId,
    name: S.name,
    onEvent: handleEvent,
    onPlayers: () => {},
    onStatus: (status) => {
      // leaving a finished room is not a lost connection
      if (S.finished) return;
      $('statusPill').textContent =
        status === 'joined' ? 'Live'
        : status === 'connecting' ? 'Connecting'
        : status === 'closed' ? 'Disconnected'
        : 'Connection problem';
      if (status !== 'joined') return;
      touch(S.playerId, S.name);
      if (S.isHost) {
        if (S.autoStart) hostStart(CONFIG.lobbyMs);
        S.room.broadcast('here', { playerId: S.playerId, name: S.name });
      } else {
        S.room.broadcast('hello', { playerId: S.playerId, name: S.name });
        S.room.broadcast('here', { playerId: S.playerId, name: S.name });
      }
      renderWaiting();
    },
  });
  S.room.connect();
  S.ticker = setInterval(tick, 200);
  S.heartbeat = setInterval(() => {
    if (S.room) S.room.broadcast('here', { playerId: S.playerId, name: S.name });
    prune();
  }, 8000);
}

// what the room shows between joining and the first song being dealt
function renderWaiting() {
  if (S.songs.length) return;
  const canStart = S.isHost && !S.autoStart;
  $('startBtn').classList.toggle('hidden', !canStart);
  $('phaseLabel').textContent = canStart ? 'Share the code' : 'Waiting';
  $('roundLabel').textContent = canStart
    ? 'Then press start'
    : S.autoStart ? 'Starting in a moment' : 'The host starts the game';
}

async function hostStart(leadMs) {
  let base = S.catalogue;
  if (S.playlist) {
    const list = await playlistSongs(S.playlist);
    if (list.length >= CONFIG.songsPerRun) {
      base = list;
      // Guests can load a published playlist themselves. An imported one lives
      // only on this device, so its titles have to travel with the room.
      if (S.playlists.some((p) => p.slug === S.playlist)) S.poolSlug = S.playlist;
      else S.poolSongs = list.map((s) => ({ id: s.id, title: s.title, artist: s.artist, year: s.year }));
    }
  }
  if (S.playlist && base !== S.catalogue) {
    // a playlist has no difficulty order, so deal at random
    S.songs = shuffle([...base]).slice(0, CONFIG.songsPerRun);
    S.startAt = Date.now() + leadMs;
    publishState();
    return;
  }
  const pool = [...base].sort((a, b) => (b.popularity ?? 50) - (a.popularity ?? 50));
  const bands = CONFIG.songsPerRun;
  const per = Math.ceil(pool.length / bands);
  const picked = [];
  for (let i = 0; i < bands; i++) {
    const band = pool.slice(i * per, (i + 1) * per);
    const from = band.length ? band : pool;
    const choice = from[Math.floor(Math.random() * from.length)];
    if (choice && !picked.some((p) => p.id === choice.id)) picked.push(choice);
  }
  S.songs = picked.slice(0, bands);
  S.startAt = Date.now() + leadMs;
  publishState();
}

function publishState() {
  S.room.broadcast('state', {
    songs: S.songs.map((s) => ({ id: s.id, title: s.title, artist: s.artist, year: s.year, genre: s.genre, artwork: s.artwork, preview: s.preview })),
    startAt: S.startAt,
    hostNow: Date.now(),
    hostId: S.playerId,
    poolName: S.poolName,
    poolSlug: S.poolSlug,
    poolSongs: S.poolSongs,
    clipStart: clipStart(),
    clipStep: clipStep(),
  });
}

// The answer box has to search the pool the room is playing from, on every
// device. The dealt songs are always in it, so no round is unwinnable even if
// the playlist fails to load here.
async function loadPool(slug, songs) {
  if (!slug && !songs) {
    S.pool = null;
    return;
  }
  const list = songs || (await playlistSongs(slug));
  const base = list.length ? list : S.catalogue;
  const known = new Set(base.map((s) => s.id));
  S.pool = [...base, ...S.songs.filter((s) => !known.has(s.id))];
}

function touch(id, name) {
  if (!id) return;
  S.seen.set(id, { name: name || 'Player', at: Date.now() });
  S.players = [...S.seen.entries()].map(([pid, v]) => ({ id: pid, name: v.name }));
  renderPlayers();
  renderBoard();
}

function prune() {
  const now = Date.now();
  let changed = false;
  for (const [id, v] of S.seen) {
    if (id !== S.playerId && now - v.at > 40000) {
      S.seen.delete(id);
      changed = true;
    }
  }
  if (changed) {
    S.players = [...S.seen.entries()].map(([pid, v]) => ({ id: pid, name: v.name }));
    renderPlayers();
    renderBoard();
  }
}

function handleEvent(type, payload) {
  if (type === 'hello') {
    touch(payload.playerId, payload.name);
    S.room.broadcast('here', { playerId: S.playerId, name: S.name });
    if (S.isHost && S.songs.length) publishState();
    return;
  }

  if (type === 'here') {
    touch(payload.playerId, payload.name);
    return;
  }

  if (type === 'state') {
    const skew = (payload.hostNow || Date.now()) - Date.now();
    S.songs = payload.songs || [];
    S.poolName = payload.poolName || 'All songs';
    loadPool(payload.poolSlug, payload.poolSongs);
    $('startBtn').classList.add('hidden');
    S.startAt = (payload.startAt || 0) - skew;
    S.isHost = payload.hostId === S.playerId;
    if (payload.clipStart) S.clipStart = payload.clipStart;
    if (payload.clipStep) S.clipStep = payload.clipStep;
    const startSel = $('clipStart');
    const stepSel = $('clipStep');
    if (startSel) startSel.value = String(clipStart());
    if (stepSel) stepSel.value = String(clipStep());
    if (S.lockSettings) S.lockSettings(!S.isHost);
    buildPresets();
    renderClip();
    AudioKit.prefetch(S.songs[0]);
    S.room.broadcast('here', { playerId: S.playerId, name: S.name });
    return;
  }

  if (type === 'guess') {
    const key = payload.playerId + ':' + payload.round;
    if (S.roundPoints.has(key)) return;
    S.roundPoints.set(key, payload.points || 0);
    S.scores.set(payload.playerId, (S.scores.get(payload.playerId) || 0) + (payload.points || 0));
    if (payload.name) touch(payload.playerId, payload.name);
    renderBoard();
    return;
  }
}

// ---- clock -----------------------------------------------------------------
const phaseOf = (inRound) =>
  inRound < CONFIG.countdownMs ? 'countdown' : inRound < CONFIG.countdownMs + CONFIG.guessMs ? 'guess' : 'reveal';

function tick() {
  if (!S.songs.length) return;
  const elapsed = Date.now() - S.startAt;

  if (elapsed < 0) {
    $('phaseBanner').dataset.phase = 'idle';
    $('phaseLabel').textContent = 'Get ready';
    $('roundLabel').textContent = 'First song starts in ' + Math.ceil(-elapsed / 1000) + 's';
    $('timerBar').style.width = '0%';
    return;
  }

  const index = Math.floor(elapsed / CONFIG.roundMs);
  if (index >= S.songs.length) {
    finish();
    return;
  }

  const inRound = elapsed - index * CONFIG.roundMs;
  const phase = phaseOf(inRound);

  if (index !== S.index) loadRound(index);

  if (phase !== S.phase) {
    if (S.phase === 'reveal') stopRevealAudio();
    S.phase = phase;
    // whoever named it is already on the reveal; do not restart their song
    if (phase === 'reveal' && !S.current.revealed) showReveal();
  }

  const total = phase === 'reveal' ? CONFIG.roundMs - CONFIG.countdownMs - CONFIG.guessMs : phase === 'guess' ? CONFIG.guessMs : CONFIG.countdownMs;
  const used = phase === 'reveal' ? inRound - CONFIG.countdownMs - CONFIG.guessMs : phase === 'guess' ? inRound - CONFIG.countdownMs : inRound;
  const left = Math.max(0, total - used);
  $('timerBar').style.width = Math.min(100, (left / total) * 100) + '%';
  $('phaseBanner').dataset.phase = phase;
  const secs = Math.ceil(left / 1000);
  const where = 'Song ' + (index + 1) + ' of ' + S.songs.length;
  if (phase === 'countdown') {
    $('phaseLabel').textContent = 'Get ready';
    $('roundLabel').textContent = where + ' · starts in ' + secs + 's';
  } else if (phase === 'guess') {
    $('phaseLabel').textContent = 'Guess now';
    $('roundLabel').textContent = where + ' · ' + secs + 's left';
  } else {
    $('phaseLabel').textContent = 'Time is up';
    $('roundLabel').textContent = where + ' · next in ' + secs + 's';
  }
}

function loadRound(index) {
  const song = S.songs[index];
  if (!song) return;
  S.index = index;
  setGround(groundOf(index));
  S.current = { song, unlockedMs: clipStart(), playheadMs: 0, wrong: [], revealed: false, points: 0 };
  S.candidates = [];
  S.activeCandidate = -1;
  stopRevealAudio();
  $('gameCard').classList.remove('hidden');
  $('stage-play').classList.remove('hidden');
  const waveBack = $('wave');
  const waveBox = document.querySelector('#stage-play .stage') || $('stage-play');
  if (waveBack && waveBox && waveBack.parentElement !== waveBox) waveBox.insertBefore(waveBack, $('waveHint'));
  $('stage-reveal').classList.add('hidden');
  $('guess').value = '';
  $('results').hidden = true;
  $('results').innerHTML = '';
  $('feedback').textContent = '';
  $('feedback').className = 'feedback';
  $('wrongs').innerHTML = '';
  $('playIcon').dataset.icon = 'play';
  $('playText').textContent = 'Play ' + label(clipStart());
  renderClip();
  AudioKit.prefetch(song);
  AudioKit.prefetch(S.songs[index + 1]);
}

// ---- card ------------------------------------------------------------------
function buildPresets() {
  const box = $('presets');
  box.innerHTML = '';
  const start = clipStart();
  // same preset row as solo, plus the host's start if they set it higher
  const values = [...new Set([start, ...CONFIG.presetsMs])].filter((ms) => ms >= start).sort((a, b) => a - b);
  for (const ms of values) {
    const btn = document.createElement('button');
    btn.textContent = label(ms);
    btn.dataset.ms = String(ms);
    btn.addEventListener('click', () => setUnlock(Math.max(S.current.unlockedMs, ms)));
    box.appendChild(btn);
  }
}

function renderClip() {
  const cur = S.current;
  if (!cur) return;
  $('clipLabel').textContent = label(cur.unlockedMs);
  setOpen($('clipLabel'), cur.unlockedMs, CONFIG.minClipMs, CONFIG.maxClipMs);
  $('worth').textContent = fmt(Math.max(0, worthOf(cur.unlockedMs) - CONFIG.penaltyPerWrong * cur.wrong.length)) + ' pts';
  for (const btn of $('presets').children) {
    const ms = Number(btn.dataset.ms);
    const spent = ms < cur.unlockedMs;
    btn.classList.toggle('on', ms === cur.unlockedMs);
    btn.classList.toggle('spent', spent);
    btn.disabled = spent;
    btn.setAttribute('aria-disabled', String(spent));
  }
  if (!AudioKit.playing && $('playIcon').dataset.icon !== 'load') $('playText').textContent = 'Play ' + label(cur.unlockedMs);
  // the clip only ever widens, so say where it is rather than leaving the row
  // looking broken once every preset is behind you
  const hint = $('waveHint');
  hint.classList.toggle('hidden', cur.revealed);
  hint.textContent = cur.unlockedMs > clipStart()
    ? 'The clip only widens. You are at ' + label(cur.unlockedMs) + '.'
    : 'Drag the waveform to widen the clip';
  drawWave();
}

function setUnlock(ms) {
  if (!S.current || S.current.revealed) return;
  AudioKit.stop();
  S.current.unlockedMs = snap(ms);
  S.current.playheadMs = Math.min(S.current.playheadMs, S.current.unlockedMs);
  renderClip();
}

const seededPeaks = (id, count) => {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    h >>>= 0;
    out[i] = 0.16 + ((h % 1000) / 1000) * 0.18;
  }
  return out;
};

let rafId = 0;

function drawWave() {
  const canvas = $('wave');
  const cur = S.current;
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
  const buffer = AudioKit.buffers.get(cur.song.id);
  // the answer is out for the whole room in the reveal phase, not just for
  // whoever guessed it
  const revealed = (cur.revealed || S.phase === 'reveal') && buffer;
  const spanMs = revealed ? Math.round(buffer.duration * 1000) : CONFIG.maxClipMs;
  const unlockX = (cur.unlockedMs / spanMs) * w;
  const barW = Math.max(1.5, slot * 0.6);

  for (let i = 0; i < n; i++) {
    const x = i * slot + (slot - barW) / 2;
    const ph = Math.max(3, peaks[i] * (h - 8));
    const lit = revealed || i * slot + slot / 2 <= unlockX;
    g.fillStyle = lit ? litCol : dimCol;
    g.fillRect(x, (h - ph) / 2, barW, ph);
  }
  if (!revealed) {
    g.fillStyle = edgeCol;
    g.fillRect(unlockX - 1, 0, 2, h);
  }

  const posMs = AudioKit.playing ? AudioKit.positionMs() : cur.playheadMs;
  if (posMs != null && posMs > 0) {
    g.fillStyle = headCol;
    g.fillRect(clamp((posMs / CONFIG.maxClipMs) * w, 0, w) - 1, 0, 2, h);
  }
}

function animateWave() {
  cancelAnimationFrame(rafId);
  const step = () => {
    drawWave();
    const pos = AudioKit.playing ? AudioKit.positionMs() : 0;
    const frac = S.current ? clamp((pos || 0) / S.current.unlockedMs, 0, 1) : 0;
    $('play').style.setProperty('--play', frac.toFixed(3));
    if (AudioKit.playing) rafId = requestAnimationFrame(step);
    else {
      $('playIcon').dataset.icon = 'play';
      drawWave();
    }
  };
  rafId = requestAnimationFrame(step);
}

async function togglePlay() {
  const cur = S.current;
  if (!cur || cur.revealed) return;
  if (AudioKit.playing) {
    AudioKit.stop();
    $('playText').textContent = 'Play ' + label(cur.unlockedMs);
    drawWave();
    return;
  }
  if (!AudioKit.buffers.has(cur.song.id)) {
    $('playIcon').dataset.icon = 'load';
    $('playText').textContent = 'Loading…';
    try {
      await AudioKit.load(cur.song);
    } catch (_) {
      $('playIcon').dataset.icon = 'play';
      $('playText').textContent = 'Play ' + label(cur.unlockedMs);
      $('feedback').className = 'feedback bad';
      $('feedback').textContent = 'That preview would not load.';
      return;
    }
    // the round may have moved on while it was loading
    if (S.current !== cur || cur.revealed || S.phase === 'reveal') return;
  }
  const from = cur.playheadMs;
  const to = cur.unlockedMs > from ? cur.unlockedMs : from + CONFIG.stepMs;
  if (AudioKit.play(cur.song, from, to, () => {
    $('playIcon').dataset.icon = 'play';
    $('playText').textContent = 'Play ' + label(cur.unlockedMs);
    drawWave();
  })) {
    $('playIcon').dataset.icon = 'stop';
    $('playText').textContent = 'Playing ' + label(to - from);
    animateWave();
  }
}

// ---- guessing ---------------------------------------------------------------
function onQuery() {
  const value = $('guess').value;
  const q = normalize(value);
  S.candidates = q.length < 2 ? [] : (S.pool || S.catalogue)
    .map((song) => ({ song, score: scoreSong(song, q) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || (b.song.popularity ?? 50) - (a.song.popularity ?? 50))
    .slice(0, 6);
  S.activeCandidate = S.candidates.length ? 0 : -1;
  $('feedback').textContent = value.trim() && !S.candidates.length ? 'Nothing in this pool matches that.' : '';
  $('feedback').className = 'feedback';
  renderCandidates();
}

function renderCandidates() {
  const list = $('results');
  list.innerHTML = '';
  if (!S.candidates.length) {
    list.hidden = true;
    return;
  }
  S.candidates.forEach((row, i) => {
    const li = document.createElement('li');
    li.className = i === S.activeCandidate ? 'active' : '';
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

function submitGuess(song) {
  const cur = S.current;
  if (!cur || cur.revealed) return;
  if (song.id !== cur.song.id) {
    cur.wrong.push(song);
    const chip = document.createElement('span');
    chip.className = 'wrong-chip';
    chip.textContent = song.title + ' · ' + song.artist;
    $('wrongs').appendChild(chip);
    $('guess').value = '';
    S.candidates = [];
    renderCandidates();
    $('feedback').className = 'feedback bad';
    $('feedback').textContent = 'Not it. −' + CONFIG.penaltyPerWrong + ' points, keep going.';
    renderClip();
    return;
  }

  const points = Math.max(0, worthOf(cur.unlockedMs) - CONFIG.penaltyPerWrong * cur.wrong.length);
  cur.revealed = true;
  cur.points = points;
  S.scores.set(S.playerId, (S.scores.get(S.playerId) || 0) + points);
  S.roundPoints.set(S.playerId + ':' + S.index, points);
  S.room.broadcast('guess', { playerId: S.playerId, name: S.name, round: S.index, points });
  renderBoard();
  showReveal();
}

// everyone in the room hears the answer when it lands, not just the guesser
async function playRevealSong(song) {
  if (!song || !song.preview) return false;
  try {
    await AudioKit.load(song);
  } catch (_) {
    if (!S.current || S.current.song !== song) return false;
    $('revealPlay').textContent = 'That preview would not load';
    return false;
  }
  // never play an answer into the next round
  if (S.finished || !S.current || S.current.song !== song) return false;
  const buffer = AudioKit.buffers.get(song.id);
  const fullMs = buffer ? Math.round(buffer.duration * 1000) : 30000;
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

function showReveal() {
  const cur = S.current;
  if (!cur) return;
  AudioKit.stop();
  $('stage-play').classList.add('hidden');
  $('stage-reveal').classList.remove('hidden');
  $('art').src = (cur.song.artwork || '').replace('300x300bb', '600x600bb');
  $('art').alt = cur.song.title;
  $('revealTitle').textContent = cur.song.title;
  $('revealArtist').textContent = cur.song.artist;
  $('revealYear').textContent = [cur.song.year, GENRE_LABELS[cur.song.genre] || cur.song.genre].filter(Boolean).join(' · ');
  $('revealBadge').textContent = cur.revealed ? 'Named it' : 'Missed it';
  $('revealPoints').innerHTML = cur.revealed
    ? '<b>+' + fmt(cur.points) + '</b> with ' + label(cur.unlockedMs) + ' open'
    : '<b>+0</b>';
  const wave = $('wave');
  if (wave && $('revealWave') && wave.parentElement !== $('revealWave')) $('revealWave').appendChild(wave);
  $('revealPlay').textContent = 'Stop';
  playRevealSong(cur.song);
}

// ---- players and scores ------------------------------------------------------
function renderPlayers() {
  const box = $('players');
  box.innerHTML = '';
  const count = $('playerCount');
  if (count) count.textContent = S.players.length ? '(' + S.players.length + ')' : '';
  for (const p of S.players) {
    const chip = document.createElement('span');
    chip.className = 'player' + (p.id === S.playerId ? ' me' : '');
    chip.textContent = p.name + (p.id === S.playerId ? ' (you)' : '');
    box.appendChild(chip);
  }
}

function renderBoard() {
  const rows = [...S.scores.entries()]
    .map(([id, pts]) => ({ name: (S.players.find((p) => p.id === id) || {}).name || (id === S.playerId ? S.name : 'Player'), pts }))
    .sort((a, b) => b.pts - a.pts);
  const box = $('board');
  box.innerHTML = '';
  for (const row of rows) {
    const li = document.createElement('li');
    const left = document.createElement('span');
    left.textContent = row.name;
    const right = document.createElement('span');
    right.className = 'pts';
    right.textContent = fmt(row.pts);
    li.append(left, right);
    box.appendChild(li);
  }
}

function finish() {
  if (S.finished) return;
  S.finished = true;
  $('statusPill').textContent = '';
  clearInterval(S.ticker);
  AudioKit.stop();
  $('screen-room').classList.add('hidden');
  $('screen-final').classList.remove('hidden');
  setGround(0);
  window.scrollTo(0, 0);
  const mine = S.scores.get(S.playerId) || 0;
  $('finalScore').textContent = fmt(mine);
  const rows = [...S.scores.entries()].sort((a, b) => b[1] - a[1]);
  const box = $('finalBoard');
  box.innerHTML = '';
  rows.forEach(([id, pts], i) => {
    const li = document.createElement('li');
    const left = document.createElement('span');
    left.textContent = (i + 1) + '. ' + ((S.players.find((p) => p.id === id) || {}).name || (id === S.playerId ? S.name : 'Player'));
    const right = document.createElement('span');
    right.className = 'pts';
    right.textContent = fmt(pts);
    li.append(left, right);
    box.appendChild(li);
  });
  $('finalHeadline').textContent = rows.length && rows[0][0] === S.playerId ? 'You won the room.' : 'Room over';
  stopRevealAudio();
  if (S.room) S.room.leave();
}

// ---- events ------------------------------------------------------------------
function wire() {
  buildPresets();
  const importBtn = $('importBtn');
  const importInput = $('importUrl');
  const importNote = $('importNote');
  async function importFromLink() {
    if (!importBtn || !importNote) return;
    const link = (importInput.value || '').trim();
    importNote.className = 'import-note';
    if (!/^https?:\/\//.test(link)) {
      importNote.className = 'import-note bad';
      importNote.textContent = 'Paste a Spotify or Apple Music playlist link.';
      return;
    }
    importBtn.disabled = true;
    importInput.disabled = true;
    const post = async (payload) => {
      const res = await fetch('https://nxufimenvkraxjwaxxdx.supabase.co/functions/v1/import-playlist', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: 'sb_publishable_FMaVi6b-LX1dnIU5JOq3DQ_PdPadmMx',
          Authorization: 'Bearer sb_publishable_FMaVi6b-LX1dnIU5JOq3DQ_PdPadmMx',
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || 'That import did not work.');
      return data;
    };
    try {
      importNote.textContent = 'Reading the playlist…';
      const parsed = await post({ op: 'parse', url: link });
      const tracks = parsed.tracks || [];
      importNote.textContent = 'Found ' + tracks.length + ' tracks. Matching 0 of ' + tracks.length + '.';

      const songs = [];
      const BATCH = 15;
      for (let i = 0; i < tracks.length; i += BATCH) {
        const got = await post({ op: 'match', tracks: tracks.slice(i, i + BATCH) });
        songs.push(...(got.songs || []));
        const done = Math.min(i + BATCH, tracks.length);
        importNote.textContent =
          'Matching ' + done + ' of ' + tracks.length + ' tracks… ' + songs.length + ' matched so far.';
      }
      if (songs.length < 5) {
        importNote.className = 'import-note bad';
        importNote.textContent = 'Only ' + songs.length + ' of ' + tracks.length + ' tracks had a preview, not enough for a round.';
        return;
      }
      const name = parsed.name || 'Imported playlist';
      const slug = (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'playlist') +
        '-' + Math.random().toString(36).slice(2, 6);
      const rows = localImports().filter((r) => r.slug !== slug);
      rows.unshift({ slug, name, added: Date.now(), songs });
      localStorage.setItem(IMPORTS_KEY, JSON.stringify(rows.slice(0, 8)));
      renderPoolChips();
      importNote.className = 'import-note good';
      importNote.textContent = 'Added "' + name + '": ' + songs.length + ' of ' + tracks.length + ' tracks. Pick it under Songs.';
      importInput.value = '';
    } catch (err) {
      importNote.className = 'import-note bad';
      importNote.textContent = (err && err.message) || 'Could not reach the importer. Check the link and try again.';
    } finally {
      importBtn.disabled = false;
      importInput.disabled = false;
    }
  }
  if (importBtn) importBtn.addEventListener('click', importFromLink);
  if (importInput) importInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') importFromLink(); });

  const fbSend = $('feedbackSend');
  const fbText = $('feedbackText');
  const fbNote = $('feedbackNote');
  if (fbSend) fbSend.addEventListener('click', async () => {
    const message = (fbText.value || '').trim();
    if (message.length < 3) { fbNote.className = 'import-note bad'; fbNote.textContent = 'Write a little more first.'; return; }
    fbSend.disabled = true;
    try {
      const res = await fetch('https://nxufimenvkraxjwaxxdx.supabase.co/rest/v1/feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: 'sb_publishable_FMaVi6b-LX1dnIU5JOq3DQ_PdPadmMx',
          Authorization: 'Bearer sb_publishable_FMaVi6b-LX1dnIU5JOq3DQ_PdPadmMx',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ message, page: 'room' }),
      });
      if (!res.ok) throw new Error(String(res.status));
      fbText.value = '';
      fbNote.className = 'import-note good';
      fbNote.textContent = 'Sent. Thank you.';
    } catch (_) {
      fbNote.className = 'import-note bad';
      fbNote.textContent = 'That did not send. Try again in a moment.';
    } finally {
      fbSend.disabled = false;
    }
  });

  $('startBtn').addEventListener('click', () => {
    $('startBtn').classList.add('hidden');
    hostStart(CONFIG.startLeadMs);
  });

  $('play').addEventListener('click', togglePlay);
  const syncStep = () => {
    const btn = $('extend');
    if (btn) btn.textContent = '+' + label(clipStep());
  };
  const startSel = $('clipStart');
  const stepSel = $('clipStep');
  if (startSel) startSel.addEventListener('change', () => {
    S.clipStart = Number(startSel.value) || 500;
    if (S.current && !S.current.revealed && S.current.unlockedMs < S.clipStart) {
      S.current.unlockedMs = S.clipStart;
      S.current.playheadMs = Math.min(S.current.playheadMs, S.clipStart);
    }
    buildPresets();
    renderClip();
    if (S.room && S.isHost && S.songs.length) publishState();
  });
  if (stepSel) stepSel.addEventListener('change', () => {
    S.clipStep = Number(stepSel.value) || 500;
    syncStep();
    if (S.room && S.isHost && S.songs.length) publishState();
  });
  syncStep();
  // the host owns these and they travel in the room state, so a guest sees the
  // host's values locked rather than being able to change their own
  const lockSettings = (locked) => {
    for (const el of [$('clipStart'), $('clipStep')]) {
      if (!el) continue;
      el.disabled = locked;
      el.title = locked ? 'The host sets this for the room' : '';
    }
    const note = $('clipLock');
    if (note) note.textContent = locked ? 'The host sets these for the room.' : 'You are the host, so these apply to everyone.';
  };
  S.lockSettings = lockSettings;
  lockSettings(false);

  $('extend').addEventListener('click', () => {
    if (!S.current) return;
    setUnlock(S.current.unlockedMs + clipStep());
  });
  $('guess').addEventListener('input', onQuery);
  const clearBtn = $('guessClear');
  if (clearBtn) {
    const syncClear = () => { clearBtn.hidden = !$('guess').value; };
    $('guess').addEventListener('input', syncClear);
    clearBtn.addEventListener('click', () => {
      $('guess').value = '';
      $('guess').dispatchEvent(new Event('input', { bubbles: true }));
      $('guess').focus();
    });
    syncClear();
  }

  $('guess').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const pick = S.candidates[S.activeCandidate] || S.candidates[0];
      if (pick) {
        e.preventDefault();
        submitGuess(pick.song);
      }
    }
  });
  $('copyInvite').addEventListener('click', async () => {
    const link = location.origin + location.pathname + '?room=' + S.code;
    const btn = $('copyInvite');
    try {
      await navigator.clipboard.writeText(link);
      btn.textContent = 'Copied';
    } catch (_) {
      btn.textContent = 'Copy failed';
    }
    setTimeout(() => (btn.textContent = 'Copy invite link'), 2200);
  });

  $('revealPlay').addEventListener('click', async () => {
    const cur = S.current;
    if (!cur) return;
    if (AudioKit.playing) {
      stopRevealAudio();
      return;
    }
    await playRevealSong(cur.song);
  });

  const canvas = $('wave');
  let dragging = false;
  const pointerMs = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 0, rect.width);
    // linear, because the waveform is drawn in real time: what you touch is
    // where the clip ends
    return Math.round(((x / rect.width) * CONFIG.maxClipMs) / CONFIG.stepMs) * CONFIG.stepMs;
  };
  const applyDrag = (ms) => {
    const cur = S.current;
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
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!S.current || S.current.revealed) return;
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    AudioKit.stop();
    applyDrag(pointerMs(e));
  });
  canvas.addEventListener('pointermove', (e) => dragging && applyDrag(pointerMs(e)));
  canvas.addEventListener('pointerup', () => (dragging = false));
  canvas.addEventListener('pointercancel', () => (dragging = false));
  window.addEventListener('resize', drawWave);
}

// handy in the console: SonglessRoom.code, .songs, .scores, .current
window.SonglessRoom = Object.assign({ AudioKit }, S);

boot();
