// The realtime layer, behind one module so it can be swapped for another
// service later. Nothing outside this file knows it is Supabase.
//
// Transport: a raw WebSocket to Supabase Realtime speaking the Phoenix
// channel protocol. No SDK, no build step, no dependency.
//
// A room is one broadcast channel named room:<CODE>. The host is the only
// source of truth for the song list and the round clock; everyone else mirrors
// it. Audio is never relayed: each player streams the same public preview and
// the clock keeps them in step.

const SUPABASE_URL = 'https://nxufimenvkraxjwaxxdx.supabase.co';
const SUPABASE_KEY = 'sb_publishable_FMaVi6b-LX1dnIU5JOq3DQ_PdPadmMx';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const randomCode = (length = 4) =>
  Array.from({ length }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');

export const randomId = () =>
  Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export class Room {
  constructor({ code, playerId, name, onEvent, onPlayers, onStatus }) {
    this.code = code;
    this.playerId = playerId;
    this.name = name;
    this.onEvent = onEvent || (() => {});
    this.onPlayers = onPlayers || (() => {});
    this.onStatus = onStatus || (() => {});
    this.topic = 'realtime:room:' + code;
    this.ref = 0;
    this.joined = false;
    this.ws = null;
    this.heartbeat = null;
    this.players = new Map();
  }

  connect() {
    const wsUrl = SUPABASE_URL.replace('https', 'wss') +
      '/realtime/v1/websocket?apikey=' + encodeURIComponent(SUPABASE_KEY) + '&vsn=1.0.0';
    this.onStatus('connecting');
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      this.send('phx_join', {
        config: {
          broadcast: { self: true, ack: false },
          presence: { key: this.playerId, name: this.name },
          postgres_changes: [],
        },
      });
      this.heartbeat = setInterval(() => this.send('heartbeat', {}, 'phoenix'), 25000);
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_) {
        return;
      }
      if (msg.topic === 'phoenix') return;

      if (msg.event === 'phx_reply') {
        if (msg.payload && msg.payload.status === 'ok' && !this.joined) {
          this.joined = true;
          this.onStatus('joined');
        } else if (msg.payload && msg.payload.status === 'error') {
          this.onStatus('error');
        }
        return;
      }

      // This Realtime server does not deliver presence_state or presence_diff
      // for these channels, so the roster is kept by the app over broadcasts
      // (see the hello/here messages in room.js).

      if (msg.event === 'broadcast') {
        // Supabase wraps app messages as { type, payload }. Reading `.event`
        // here silently drops every message, which is exactly what happened.
        const inner = msg.payload || {};
        this.onEvent(inner.type || inner.event, inner.payload || {});
      }
    };

    ws.onclose = () => {
      this.joined = false;
      this.onStatus('closed');
      clearInterval(this.heartbeat);
    };

    ws.onerror = () => this.onStatus('error');
  }

  emitPlayers() {
    const list = [];
    for (const [key, value] of this.players) {
      const meta = (value && value.metas && value.metas[0]) || {};
      list.push({ id: key, name: meta.name || 'Player' });
    }
    this.onPlayers(list);
  }

  send(event, payload, topic) {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(
      JSON.stringify({
        topic: topic || this.topic,
        event,
        payload: payload || {},
        ref: String(++this.ref),
      })
    );
  }

  broadcast(type, payload) {
    this.send('broadcast', { type, payload: payload || {} });
  }

  leave() {
    clearInterval(this.heartbeat);
    if (this.ws) {
      try {
        this.ws.close();
      } catch (_) {}
      this.ws = null;
    }
    this.players.clear();
    this.onPlayers([]);
  }
}
