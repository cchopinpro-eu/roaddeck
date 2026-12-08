'use strict';
// RoadDeck - surveillance du journal du jeu (game.log.txt) pendant que le serveur tourne.
//
// Le jeu écrit dans game.log.txt, à chaque chargement de profil, la ligne « New profile selected » puis le bloc
// « [mods] Active N mods » (voir mapsources.js), et au lancement les archives montées (« [fs] device ...base.scs
// mounted », qui donnent le dossier du jeu). Le fichier est réécrit à chaque lancement du jeu.
//
// Sondage léger (toutes les 7 s par défaut) : taille et date du fichier seulement ; s'ils ont changé, lecture des
// octets ajoutés depuis la dernière fois (jamais tout le fichier en boucle). Fichier raccourci, ou horodatage qui
// revient en arrière (00:00:00 : nouveau lancement du jeu) : relecture depuis le début.
//
// Quand une liste de mods actifs différente de la précédente apparaît (nouveau profil, mod activé ou désactivé),
// ou quand le jeu est lancé depuis un autre dossier, onChange(raison) est appelé après un anti-rebond (5 s sans
// nouvel évènement) : mapgen.js vérifie alors l'empreinte et régénère la carte si besoin. Un choix manuel fait
// sur la page carte.html (data/map-config.json : mods, gameDir) l'emporte : l'évènement correspondant est ignoré.

const fs = require('fs');
const path = require('path');

const TS = /^(\d+):(\d\d):(\d\d)\.(\d{1,3})\s*:/;
function tsMs(line) {
  const m = TS.exec(line);
  return m ? ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4].padEnd(3, '0') : null;
}

// Analyse ligne à ligne (les morceaux lus peuvent couper une ligne ou un bloc : l'état est gardé entre deux appels).
class LogScanner {
  constructor() { this.sig = null; this.gameDir = null; this.reset(); }

  // Nouveau fichier (relancement du jeu) : on oublie le bloc en cours, pas la dernière liste connue
  reset() { this.partial = ''; this.lastTs = null; this.profile = null; this.block = null; }

  // Renvoie { events, rewind } ; rewind : l'horodatage est revenu en arrière (fichier réécrit), relire du début
  feed(text, { final = false } = {}) {
    const events = [];
    const lines = (this.partial + text).split(/\r?\n/);
    this.partial = final ? '' : lines.pop();
    for (const l of lines) {
      const t = tsMs(l);
      if (t != null) {
        if (this.lastTs != null && t + 1000 < this.lastTs) return { events, rewind: true };
        this.lastTs = t;
      }
      this._line(l, events);
    }
    return { events, rewind: false };
  }

  _line(l, events) {
    if (this.block) {
      const m = /\[mods\] Active (local|workshop) mod (.+?) \(name:/.exec(l);
      if (m) {
        this.block.mods.push(`${m[1]}:${m[2]}`);
        if (this.block.mods.length >= this.block.count) this._endBlock(events);
        return;
      }
      this._endBlock(events);
    }
    let m = /New profile selected: '(.*)'/.exec(l);
    if (m) { this.profile = m[1]; return; }
    m = /\[mods\] Active (\d+) mods/.exec(l);
    if (m) {
      this.block = { count: +m[1], mods: [] };
      if (!this.block.count) this._endBlock(events);
      return;
    }
    m = /\[fs\] device (.+?)[\\/](?:base|base_map|def)\.scs mounted/.exec(l);
    if (m) {
      const dir = path.normalize(m[1]);
      if (this.gameDir && dir.toLowerCase() !== this.gameDir.toLowerCase()) events.push({ type: 'gamedir', dir, previous: this.gameDir });
      this.gameDir = dir;
    }
  }

  _endBlock(events) {
    const b = this.block;
    this.block = null;
    const sig = b.mods.join('|');
    events.push({ type: 'mods', profile: this.profile, count: b.mods.length, sig, changed: sig !== this.sig });
    this.sig = sig;
  }
}

class GameLogWatcher {
  /**
   * @param {object} o
   * @param {string} o.file chemin de game.log.txt
   * @param {(reason: string, ev: object) => void} o.onChange appelé après l'anti-rebond
   * @param {() => object} [o.config] réglages de la carte (data/map-config.json) : mods / gameDir manuels
   * @param {number} [o.interval] sondage (ms), 7000 par défaut
   * @param {number} [o.debounce] anti-rebond (ms), 5000 par défaut
   */
  constructor({ file, onChange, config = () => ({}), interval = 7000, debounce = 5000, log = () => {} }) {
    Object.assign(this, { file, onChange, config, interval, debounce, log });
    this.scanner = new LogScanner();
    this.offset = 0;
    this.mtime = 0;
    this.timer = null;
    this.pending = null;     // { reason, ev, timer }
    this.lastEvent = null;   // dernier évènement retenu { reason, at }
  }

  start() {
    // état de départ : la carte a déjà été vérifiée au démarrage du serveur, rien n'est signalé
    this._read({ quiet: true });
    this.timer = setInterval(() => this.poll(), this.interval);
    if (this.timer.unref) this.timer.unref();
    return this;
  }

  stop() {
    clearInterval(this.timer); this.timer = null;
    if (this.pending) { clearTimeout(this.pending.timer); this.pending = null; }
  }

  poll() {
    try { this._read({ quiet: false }); } catch (e) { this.log(`[CARTE] lecture de game.log.txt impossible : ${e.message}`); }
  }

  _read({ quiet }) {
    let st;
    try { st = fs.statSync(this.file); } catch { this.offset = 0; this.mtime = 0; return; }
    if (st.size === this.offset && st.mtimeMs === this.mtime) return;
    if (st.size < this.offset) { this.offset = 0; this.scanner.reset(); }
    this.mtime = st.mtimeMs;
    for (let pass = 0; pass < 2; pass++) {
      const len = st.size - this.offset;
      if (len <= 0) return;
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(this.file, 'r');
      let n = 0;
      try { n = fs.readSync(fd, buf, 0, len, this.offset); } finally { fs.closeSync(fd); }
      const r = this.scanner.feed(buf.subarray(0, n).toString('latin1'));
      if (r.rewind && pass === 0) { this.offset = 0; this.scanner.reset(); continue; } // jeu relancé : relire du début
      this.offset += n;
      if (!quiet) for (const ev of r.events) this._event(ev);
      return;
    }
  }

  _event(ev) {
    const cfg = this.config() || {};
    let reason = null;
    if (ev.type === 'mods' && ev.changed) {
      if (Array.isArray(cfg.mods)) { this.log('[CARTE] nouvelle liste de mods dans le jeu : ignorée (mods de carte choisis à la main sur la page Carte et mods)'); return; }
      reason = `nouvelle liste de mods actifs${ev.profile ? ` (profil « ${ev.profile} »)` : ''}`;
    } else if (ev.type === 'gamedir') {
      if (cfg.gameDir) return;
      reason = 'jeu lancé depuis un autre dossier';
    }
    if (!reason) return;
    this.log(`[CARTE] game.log.txt : ${reason}`);
    if (this.pending) clearTimeout(this.pending.timer);
    const p = this.pending = { reason, ev, timer: null };
    p.timer = setTimeout(() => {
      if (this.pending !== p) return;
      this.pending = null;
      this.lastEvent = { reason, at: Date.now() };
      try { this.onChange(reason, ev); } catch (e) { this.log(`[CARTE] ${e.message}`); }
    }, this.debounce);
    if (p.timer.unref) p.timer.unref();
  }
}

module.exports = { GameLogWatcher, LogScanner, tsMs };
