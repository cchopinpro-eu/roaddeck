'use strict';
// RoadDeck - statut Discord (« rich presence ») par le protocole IPC local de Discord, en Node pur, sans webhook ni
// dépendance. Pack « discord » (server/modules.js) ; création de l'Application ID : docs/discord.md.
//
// Protocole : tube nommé \\?\pipe\discord-ipc-0 à -9 (Windows) ou socket $XDG_RUNTIME_DIR/discord-ipc-N (Linux, macOS).
// Trame = en-tête de 8 octets little-endian (op : uint32, longueur : uint32) suivi du JSON (UTF-8).
//   op 0 HANDSHAKE  { v: 1, client_id }              -> Discord répond op 1 { cmd: 'DISPATCH', evt: 'READY' }
//   op 1 FRAME      { cmd: 'SET_ACTIVITY', args: { pid, activity }, nonce }
//   op 2 CLOSE      (Discord ferme : ID refusé, etc.)
//   op 3 PING / op 4 PONG
// Discord absent : nouvel essai discret toutes les 30 s (une seule ligne au journal). Mises à jour au plus toutes les
// 15 s, et seulement quand l'activité change.

const net = require('net');
const path = require('path');
const crypto = require('crypto');

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };
const RETRY_MS = 30e3;
const MIN_UPDATE_MS = 15e3;
const TICK_MS = 5e3;

function encode(op, obj) {
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(8);
  head.writeUInt32LE(op, 0);
  head.writeUInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}
// Découpe un flux en trames ; renvoie { frames: [{op, data}], rest: Buffer }
function decode(buf) {
  const frames = [];
  let off = 0;
  while (buf.length - off >= 8) {
    const op = buf.readUInt32LE(off), len = buf.readUInt32LE(off + 4);
    if (len > 1 << 20) throw new Error('trame trop longue');
    if (buf.length - off - 8 < len) break;
    let data = null;
    try { data = JSON.parse(buf.slice(off + 8, off + 8 + len).toString('utf8')); } catch { data = null; }
    frames.push({ op, data });
    off += 8 + len;
  }
  return { frames, rest: buf.slice(off) };
}
function pipePath(i, base) {
  if (base) return `${base}${i}`;
  if (process.platform === 'win32') return `\\\\?\\pipe\\discord-ipc-${i}`;
  const dir = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || '/tmp';
  return path.join(dir, `discord-ipc-${i}`);
}

// ------------------------------------------------------------------ texte de l'activité
const euros = (v) => `${(Math.round((+v || 0) * 100) / 100).toFixed(2).replace('.', ',')} €`;
const cut = (s, n = 120) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// c : { state (état normalisé de l'appli : speedKmh, paused, mode, job, pos), vtc (vue VTC ou null), dest (nom de la
//       destination du guidage ou ''), road (nom de la route ou ''), city (ville proche ou '') }
// Renvoie { kind, details, state } ou null (rien à afficher : pas de jeu en cours).
function describe(c) {
  const s = c.state;
  if (!s) return null;
  const v = c.vtc;
  const speed = Math.round(s.speedKmh || 0);
  let kind, details;
  if (v && v.phase === 'ride' && v.ride) {
    const fare = (v.ride.clients || []).reduce((a, cl) => a + (+cl.price || 0), 0);
    kind = `vtc-ride-${v.ride.id}`;
    details = fare > 0 ? `En course VTC — ${euros(fare)}` : 'En course VTC';
  } else if (v && v.phase === 'pickup' && v.ride) {
    kind = `vtc-pickup-${v.ride.id}`;
    details = 'VTC — en route vers le client';
  } else if (s.job && s.job.active && s.job.dstCity) {
    kind = `job-${s.job.dstCity}`;
    details = `Livraison vers ${s.job.dstCity}`;
  } else if (v && v.on) {
    kind = 'vtc-online';
    details = 'VTC — en attente de course';
  } else if (c.dest) {
    kind = `dest-${c.dest}`;
    details = `En route vers ${c.dest}`;
  } else {
    kind = 'drive';
    details = c.road ? `Roule sur ${c.road}` : speed > 3 ? 'Sur la route' : 'À l’arrêt';
  }
  let state;
  if (s.paused) state = 'Jeu en pause';
  else if (c.city) state = speed > 3 ? `${c.city} · ${speed} km/h` : c.city;
  else state = speed > 3 ? `${speed} km/h` : 'À l’arrêt';
  return { kind, details: cut(details), state: cut(state) };
}

// ------------------------------------------------------------------ client IPC
class DiscordPresence {
  // o : { clientId(), enabled(), state(), vtc(), guidance, router, road(), log(), pipeBase, retryMs, minUpdateMs, tickMs,
  //       allowDemo }
  constructor(o = {}) {
    this.o = o;
    this.log = o.log || ((t) => console.log(t));
    this.retryMs = o.retryMs || RETRY_MS;
    this.minUpdateMs = o.minUpdateMs != null ? o.minUpdateMs : MIN_UPDATE_MS;
    this.tickMs = o.tickMs || TICK_MS;
    this.sock = null;
    this.ready = false;
    this.connecting = false;
    this.connectedId = '';
    this.buf = Buffer.alloc(0);
    this.timer = null;
    this.retryAt = 0;
    this.quietFail = false;      // échec déjà signalé au journal
    this.lastSent = null;        // clé de la dernière activité envoyée ('' = effacée)
    this.lastSentAt = 0;
    this.pending = null;
    this.kind = null;
    this.kindSince = 0;
    this.lastError = '';
    this.sent = 0;
  }
  clientId() { return String((this.o.clientId && this.o.clientId()) || ''); }
  enabled() { return !!(this.o.enabled ? this.o.enabled() : true) && !!this.clientId(); }
  status() {
    if (!this.enabled()) return { state: 'off' };
    if (this.ready) return { state: 'connected', sent: this.sent };
    return { state: 'waiting', error: this.lastError || 'Discord non détecté' };
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    if (this.timer.unref) this.timer.unref();
    setTimeout(() => this.tick(), 50).unref?.();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.close(true);
  }
  // pack ou ID changé : on se (dé)connecte au prochain passage, sans attendre le délai de réessai
  refresh() {
    if (!this.enabled() || this.clientId() !== this.connectedId) this.close(true);
    this.retryAt = 0;
    this.quietFail = false;
    setTimeout(() => this.tick(), 10).unref?.();
  }
  close(clear) {
    if (this.sock) {
      if (clear && this.ready) { try { this._write(OP.FRAME, this._activityCmd(null)); } catch {} }
      try { this.sock.end(); } catch {}
      try { this.sock.destroy(); } catch {}
    }
    this.sock = null;
    this.ready = false;
    this.connecting = false;
    this.connectedId = '';
    this.buf = Buffer.alloc(0);
    this.lastSent = null;
  }

  // contexte du jeu -> activité Discord
  context() {
    const o = this.o;
    const state = o.state ? o.state() : null;
    if (!state || (state.mode !== 'live' && !o.allowDemo)) return null;
    let vtc = null;
    try { vtc = o.vtc ? o.vtc() : null; } catch { vtc = null; }
    const g = o.guidance;
    const dest = g && g.active && g.dest && g.dest.source !== 'demo' ? String(g.dest.name || '') : '';
    let city = '';
    const r = o.router;
    try {
      if (r && r.cities && r.cities.names && state.pos) {
        const i = r.cityAt(state.pos.x, state.pos.z);
        if (i >= 0) city = String(r.cities.names[i] || '');
      }
    } catch {}
    const road = o.road ? String(o.road() || '') : '';
    return { state, vtc, dest, city, road };
  }
  activity(now = Date.now()) {
    const c = this.context();
    const d = c ? describe(c) : null;
    if (!d) { this.kind = null; return null; }
    if (d.kind !== this.kind) { this.kind = d.kind; this.kindSince = now; }
    return {
      details: d.details,
      state: d.state,
      timestamps: { start: Math.floor(this.kindSince / 1000) * 1000 },
      assets: { large_image: 'roaddeck', large_text: 'RoadDeck — écran de bord ETS2' },
    };
  }

  tick(now = Date.now()) {
    if (!this.enabled()) { if (this.sock) this.close(true); return; }
    if (this.sock && this.connectedId && this.connectedId !== this.clientId()) this.close(true);
    if (!this.sock && !this.connecting) {
      if (now >= this.retryAt) this.connect(0);
      return;
    }
    if (!this.ready) return;
    const a = this.activity(now);
    const key = a ? JSON.stringify([a.details, a.state, a.timestamps.start]) : '';
    if (key === this.lastSent) return;
    if (this.lastSentAt && now - this.lastSentAt < this.minUpdateMs) return; // au plus toutes les 15 s
    this.send(a, key, now);
  }
  _activityCmd(activity) {
    return { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: activity || null }, nonce: crypto.randomUUID() };
  }
  send(activity, key, now = Date.now()) {
    if (!this.ready) return false;
    this._write(OP.FRAME, this._activityCmd(activity));
    this.lastSent = key;
    this.lastSentAt = now;
    this.sent++;
    return true;
  }
  _write(op, obj) { if (this.sock && !this.sock.destroyed) this.sock.write(encode(op, obj)); }

  // essaie discord-ipc-i, puis i+1… jusqu'à 9
  connect(i) {
    if (i > 9) {
      this.connecting = false;
      this.retryAt = Date.now() + this.retryMs;
      if (!this.quietFail) { this.quietFail = true; this.log('[DISCORD] Discord non détecté : nouvel essai toutes les 30 s.'); }
      this.lastError = 'Discord non détecté';
      return;
    }
    this.connecting = true;
    const id = this.clientId();
    const sock = net.createConnection(pipePath(i, this.o.pipeBase));
    let opened = false;
    sock.once('connect', () => {
      if (!this.connecting || this.sock) { sock.destroy(); return; } // abandonné entre-temps (pack coupé, ID changé)
      opened = true;
      this.sock = sock;
      this.connecting = false;
      this.connectedId = id;
      this.buf = Buffer.alloc(0);
      sock.write(encode(OP.HANDSHAKE, { v: 1, client_id: id }));
    });
    sock.on('data', (d) => this._onData(d));
    sock.on('error', () => {});
    sock.on('close', () => {
      if (!opened) { if (this.connecting) this.connect(i + 1); return; }
      if (this.sock !== sock) return;
      const was = this.ready;
      this.close(false);
      this.retryAt = Date.now() + this.retryMs;
      if (was) { this.log('[DISCORD] déconnecté de Discord (nouvel essai dans 30 s).'); this.quietFail = true; }
    });
  }
  _onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    let r;
    try { r = decode(this.buf); } catch { this.close(false); this.retryAt = Date.now() + this.retryMs; return; }
    this.buf = r.rest;
    for (const f of r.frames) {
      if (f.op === OP.PING) { this._write(OP.PONG, f.data || {}); continue; }
      if (f.op === OP.CLOSE) {
        const msg = (f.data && (f.data.message || f.data.code)) || 'fermé';
        this.lastError = `Discord a refusé la connexion : ${msg}`;
        if (!this.quietFail) { this.quietFail = true; this.log(`[DISCORD] ${this.lastError} (Application ID correct ?)`); }
        this.close(false);
        this.retryAt = Date.now() + this.retryMs;
        return;
      }
      if (f.op === OP.FRAME && f.data) {
        if (f.data.cmd === 'DISPATCH' && f.data.evt === 'READY') {
          this.ready = true;
          this.lastError = '';
          this.quietFail = false;
          this.lastSent = null;
          this.lastSentAt = 0;
          this.log('[DISCORD] connecté : statut RoadDeck actif.');
          setTimeout(() => this.tick(), 10).unref?.();
        } else if (f.data.evt === 'ERROR') {
          this.lastError = (f.data.data && f.data.data.message) || 'erreur';
        }
      }
    }
  }
}

module.exports = { DiscordPresence, encode, decode, describe, pipePath, OP };
