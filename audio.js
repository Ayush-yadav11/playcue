// Audio engine, shared by the solo game and rooms.
// One decoded AudioBuffer per track, cached, played through a gain node.

export const AudioKit = {
  ctx: null,
  buffers: new Map(),
  pending: new Map(),
  node: null,
  window: null,
  startedAt: 0,
  playing: false,
  shape: null,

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

  // Bar heights for the waveform, 0 to 1. Mastered songs peak near full volume
  // almost everywhere, so peaks draw a solid block. Average loudness, stretched
  // between the song's own quiet and loud parts, shows its shape.
  peaks(song, count = 160) {
    const buffer = this.buffers.get(song.id);
    if (!buffer) return null;
    // asked for on every frame while a clip plays, so work it out once
    const last = this.shape;
    if (last && last.id === song.id && last.count === count) return last.bars;
    const data = buffer.getChannelData(0);
    const bars = new Float32Array(count);
    const stride = Math.max(1, Math.floor(data.length / count));
    for (let i = 0; i < count; i++) {
      let sum = 0;
      for (let j = i * stride; j < (i + 1) * stride; j++) sum += (data[j] || 0) ** 2;
      bars[i] = Math.sqrt(sum / stride);
    }
    const sorted = Float32Array.from(bars).sort();
    const quiet = sorted[Math.floor(count * 0.05)];
    const range = sorted[count - 1] - quiet;
    for (let i = 0; i < count; i++) {
      bars[i] = range > 0 ? 0.12 + 0.88 * Math.max(0, (bars[i] - quiet) / range) : 0.12;
    }
    this.shape = { id: song.id, count, bars };
    return bars;
  },

  play(song, fromMs, toMs, onEnd) {
    this.stop();
    const ctx = this.init();
    const buffer = this.buffers.get(song.id);
    if (!buffer) return false;
    const durMs = buffer.duration * 1000;
    const safeFrom = toMs - fromMs < 60 ? 0 : fromMs;
    const start = Math.min(Math.max(safeFrom, 0), Math.max(0, durMs - 60));
    const end = Math.min(Math.max(toMs, start + 60), durMs);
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
