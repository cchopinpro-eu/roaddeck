'use strict';
// RoadDeck - carte générée depuis les fichiers du jeu (tools/build-map.js -> data/map/, format : docs/format-carte.md).
//
// - sert les tuiles vectorielles et les listes (villes, dépôts) : /map/worlds.json, /map/<monde>/tiles/index.json,
//   /map/<monde>/tiles/<niveau>/<cx>_<cz>.bin (gzip), /map/<monde>/cities.json, /map/depots.json ;
//   carte v2 : /map/<monde>/vt/index.json, /map/<monde>/vt/<niveau>/<cx>_<cz>.bin (tuiles RDT2), /map/<monde>/poi.json
//   (lieux utiles) et /map/<monde>/labels.json (numéros de route, noms de villes et de quartiers) ;
// - reconnaît le « monde » du camion (europe = jeu de base, idf = mod Paris Suburbs, dont les coordonnées se
//   chevauchent) : chaque monde a une grille de présence des routes (cases de 128 m) ; sur les dernières positions,
//   le monde dont les routes passent sous le camion le plus souvent l'emporte. Choix manuel possible (/api/map/world).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const names = require('./placenames'); // noms d'entreprises et de lieux normalisés

const MAP_DIR = process.env.ROADDECK_MAP_DIR || path.join(__dirname, 'data', 'map'); // ROADDECK_MAP_DIR : tests, CI
const STATE_FILE = process.env.ROADDECK_MAP_STATE || path.join(MAP_DIR, 'state.json'); // ROADDECK_MAP_STATE : serveurs de test
const WINDOW = 24;          // positions retenues (espacées d'au moins 15 m)
const SWITCH_MIN = 8;       // positions minimales avant de changer de monde
const SWITCH_RATIO = 0.75;  // part des positions sur une route du nouveau monde pour basculer
const KEEP_RATIO = 0.45;    // ... alors que l'actuel tombe en dessous
// Monde de départ (dernier utilisé, ou Europe par défaut) pas encore vérifié : confirmé ou corrigé dès 3 positions
// (~45 m de route), sans attendre les 8 positions d'un changement en cours de route. Tant qu'il n'est pas confirmé, le
// VTC ne tire aucune course (index.js) : le 08/12, une course « Erfurt -> Leipzig » a été proposée sur la carte idf.
const CONFIRM_MIN = 3;

class MapData {
  constructor(onWorld) {
    this.onWorld = onWorld || (() => {});
    this.worlds = [];
    this.byId = new Map();
    this.presence = new Map();
    this.samples = [];
    this.world = null;       // monde actif
    this.override = 'auto';  // 'auto' ou id de monde
    this.reason = '';
    this.version = '';
    this.load();
  }

  get available() { return this.worlds.length > 0; }

  load() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'worlds.json'), 'utf8'));
      this.worlds = j.worlds || [];
      this.version = j.generated || '';
    } catch { this.worlds = []; }
    this.byId = new Map(this.worlds.map((w) => [w.id, w]));
    for (const w of this.worlds) {
      try {
        const raw = zlib.gunzipSync(fs.readFileSync(path.join(MAP_DIR, w.presence)));
        const head = JSON.parse(raw.subarray(0, 128).toString('utf8').trim());
        this.presence.set(w.id, { ...head, bits: raw.subarray(128) });
      } catch {}
    }
    let st = {};
    try { st = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {}
    this.override = st.override && (st.override === 'auto' || this.byId.has(st.override)) ? st.override : 'auto';
    const first = this.override !== 'auto' ? this.override : this.byId.has(st.world) ? st.world : this.byId.has('europe') ? 'europe' : (this.worlds[0] || {}).id;
    this.world = first || null;
    this.reason = this.override !== 'auto' ? 'manuel' : st.world ? 'dernier utilisé' : 'par défaut';
    this.confirmed = this.override !== 'auto' || this.worlds.length <= 1; // monde actif vérifié sur la position du camion
  }

  // Carte régénérée pendant que le serveur tourne (mapgen.js) : relit worlds.json et les grilles de présence. La
  // version change : l'appli (basemap.js, ?v=) et l'écran en jeu (ingame.js) relisent tuiles et étiquettes.
  reload() {
    this.presence.clear();
    this.samples = [];
    this.load();
    return this.available;
  }

  _save() {
    try { fs.writeFileSync(STATE_FILE, JSON.stringify({ world: this.world, override: this.override })); } catch {}
  }

  // Une route du monde passe-t-elle dans la case de (x, z) ou une case voisine ?
  onRoad(id, x, z) {
    const p = this.presence.get(id);
    if (!p) return false;
    const cx = Math.floor(x / p.cell) - p.x0, cz = Math.floor(z / p.cell) - p.z0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const X = cx + dx, Z = cz + dz;
      if (X < 0 || Z < 0 || X >= p.w || Z >= p.h) continue;
      const i = Z * p.w + X;
      if (p.bits[i >> 3] & (1 << (i & 7))) return true;
    }
    return false;
  }

  // Nouvelle position du camion (appelée à chaque point de trace, soit tous les 15 m environ)
  observe(x, z) {
    if (!this.worlds.length || !Number.isFinite(x) || !Number.isFinite(z) || (x === 0 && z === 0)) return;
    const hits = {};
    for (const w of this.worlds) hits[w.id] = this.onRoad(w.id, x, z);
    this.samples.push(hits);
    if (this.samples.length > WINDOW) this.samples.shift();
    if (this.override !== 'auto' || this.samples.length < (this.confirmed ? SWITCH_MIN : CONFIRM_MIN)) return;
    const ratio = (id) => this.samples.reduce((a, s) => a + (s[id] ? 1 : 0), 0) / this.samples.length;
    const cur = this.world ? ratio(this.world) : 0;
    let best = null, br = 0;
    for (const w of this.worlds) { const r = ratio(w.id); if (r > br) { br = r; best = w.id; } }
    if (!this.confirmed) {
      // monde de départ à vérifier : celui qui porte le plus de positions ; à égalité (les deux cartes ont des routes à
      // cet endroit), on attend une position qui les départage, le monde de départ n'étant gardé qu'au bout de 24
      let other = 0;
      for (const w of this.worlds) if (w.id !== this.world) other = Math.max(other, ratio(w.id));
      if (cur >= SWITCH_RATIO && cur > other) { this.confirmed = true; return; }
      if (best && best !== this.world && br >= SWITCH_RATIO && br > cur) { this._set(best, `détecté au départ (${Math.round(br * 100)} % des positions sur ses routes)`); return; }
      if (this.samples.length >= WINDOW && cur >= SWITCH_RATIO) this.confirmed = true;
      return;
    }
    if (best && best !== this.world && br >= SWITCH_RATIO && cur <= KEEP_RATIO) this._set(best, `détecté (${Math.round(br * 100)} % des positions sur ses routes)`);
  }

  _set(id, reason) {
    if (!this.byId.has(id)) return false;
    const changed = id !== this.world;
    this.world = id;
    this.reason = reason;
    this.confirmed = true;
    this.samples = [];
    this._save();
    if (changed) this.onWorld(id, reason);
    return true;
  }

  // Choix manuel : 'auto' ou id de monde
  setOverride(v) {
    if (v !== 'auto' && !this.byId.has(v)) return false;
    this.override = v;
    if (v !== 'auto') this._set(v, 'manuel');
    else { this.reason = 'automatique'; this._save(); }
    return true;
  }

  info() {
    const ratios = {};
    for (const w of this.worlds) ratios[w.id] = this.samples.length ? Math.round((this.samples.reduce((a, s) => a + (s[w.id] ? 1 : 0), 0) / this.samples.length) * 100) / 100 : null;
    return {
      world: this.world, override: this.override, reason: this.reason, confirmed: this.confirmed, samples: this.samples.length, ratios, version: this.version,
      worlds: this.worlds.map((w) => ({ id: w.id, name: w.name, bounds: w.bounds, sources: w.sources })),
    };
  }

  graphBuffer(id = this.world) {
    const w = this.byId.get(id);
    if (!w) throw new Error(`monde inconnu : ${id}`);
    return fs.readFileSync(path.join(MAP_DIR, w.graph.file));
  }
  cities(id = this.world) {
    const w = this.byId.get(id);
    if (!w) return [];
    try { return names.fixCities(JSON.parse(fs.readFileSync(path.join(MAP_DIR, w.cities.file), 'utf8')).cities || []); } catch { return []; }
  }
  // Zones bâties (polygones [x, z, ...]) : <monde>/areas.json, écrit par tools/build-map.js ; [] sur une carte plus ancienne
  areas(id = this.world) {
    if (!this.byId || !this.byId.has(id)) return [];
    try { return JSON.parse(fs.readFileSync(path.join(MAP_DIR, id, 'areas.json'), 'utf8')).areas || []; } catch { return []; }
  }
  depots() {
    try { return names.fixDepots(JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'depots.json'), 'utf8')).depots || []); } catch { return []; }
  }

  // Fichiers statiques /map/... ; renvoie true si la requête a été traitée
  handle(pathname, req, res) {
    if (!pathname.startsWith('/map/')) return false;
    const rel = pathname.slice(5);
    const send = (status, type, body, extra = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', ...extra });
      res.end(body);
    };
    const ok = /^(worlds\.json|depots\.json|[a-z0-9_-]+\/(cities\.json|poi\.json|labels\.json|(tiles|vt)\/index\.json|(tiles|vt)\/\d\/-?\d+_-?\d+\.bin))$/.test(rel);
    if (!ok) { send(404, 'text/plain; charset=utf-8', 'Introuvable'); return true; }
    if (rel.endsWith('.bin')) {
      const file = path.join(MAP_DIR, ...rel.split('/')) + '.gz';
      fs.readFile(file, (err, buf) => {
        if (err) return send(404, 'application/octet-stream', Buffer.alloc(0), { 'Cache-Control': 'no-cache' });
        const cache = { 'Cache-Control': 'public, max-age=86400', ETag: `"${this.version}"` };
        if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) send(200, 'application/octet-stream', buf, { ...cache, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
        else zlib.gunzip(buf, (e, raw) => (e ? send(500, 'text/plain', 'erreur') : send(200, 'application/octet-stream', raw, cache)));
      });
      return true;
    }
    fs.readFile(path.join(MAP_DIR, ...rel.split('/')), (err, buf) => {
      if (err) return send(404, 'text/plain; charset=utf-8', 'Introuvable');
      // noms bruts des données de carte (ex. « galerieech ») corrigés à la volée : server/placenames.js
      const fix = /depots\.json$/.test(rel) ? (j) => { j.depots = names.fixDepots(j.depots); }
        : /cities\.json$/.test(rel) ? (j) => { j.cities = names.fixCities(j.cities); }
          : /poi\.json$/.test(rel) ? (j) => { j.pois = names.fixPois(j.pois); } : null;
      if (fix) { try { const j = JSON.parse(buf.toString('utf8')); fix(j); buf = Buffer.from(JSON.stringify(j)); } catch {} }
      send(200, 'application/json; charset=utf-8', buf, { 'Cache-Control': 'no-cache' });
    });
    return true;
  }
}

module.exports = { MapData, MAP_DIR };
