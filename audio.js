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

  peaks(song, count = 160) {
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
