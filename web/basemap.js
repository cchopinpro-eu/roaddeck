'use strict';
// RoadDeck - fond de carte généré depuis les fichiers du jeu (serveur : /map/..., format : docs/format-carte.md).
//
// Carte v2 : tuiles vectorielles RDT2 (map/<monde>/vt/, 3 niveaux de détail), style et dessin partagés avec l'écran
// GPS de la cabine (web/mapstyle.js : thèmes jour / nuit selon l'heure du jeu, chaussées à leur vraie largeur,
// carrefours à leur forme exacte). Repli sur les tuiles RDT1 (map/<monde>/tiles/) d'une carte générée avant la v2.
//
// Rendu : les données sont dessinées dans des tuiles canvas hors écran de 256 px (à la résolution de l'écran), mises
// en cache ; à chaque image on ne fait que poser des images (drawImage), fluide même en « cap en haut ». Sans défaut
// visuel :
//   - chaque tuile est opaque et déborde de 2 px sur ses voisines (contenu identique dans la bande commune) : aucun
//     joint visible, même tournée ou à une échelle fractionnaire ;
//   - paliers d'échelle d'une demi-octave (√2) avec hystérésis ; le nouveau palier n'apparaît qu'une fois toutes ses
//     tuiles prêtes, en fondu enchaîné sur l'ancien (pas de « saut » de largeur, pas de damier pendant le chargement) ;
//     même fondu au passage jour / nuit ;
//   - étiquettes (villes, quartiers, numéros de route, lieux utiles) dessinées droites à chaque image en coordonnées
//     écran, placement sans collision qui garde en priorité celles déjà affichées (pas de clignotement), apparition
//     en fondu.
// Coordonnées monde du jeu (x, z) ; nord = -z = haut.

const BASEMAP = {
  src: 'local',          // 'local' (carte générée), 'idf' (tuiles idf-map.fr), 'off'
  available: false,      // données présentes sur le serveur
  world: null,           // monde actif (europe / idf), donné par le serveur
  worlds: [],
  index: new Map(),      // monde -> { dir: 'vt'|'tiles', lods: [Set(clés de cellules)] }
  cells: [2048, 8192, 32768],
  cities: new Map(),     // monde -> [{ name, x, z, k: 'city'|'quarter', prio }]
  shields: new Map(),    // monde -> numéros de route [{ cc, ref, s, x, z }]
  pois: new Map(),       // monde -> lieux utiles [{ id, k, n, x, z, c, co }] (poi.json, recherche de destination)
  gen: 0,                // change quand le monde change (invalide les caches)
  cellsReady: 0,         // nombre de cellules chargées (l'itinéraire lissé est recalculé quand il change)
  themePref: 'auto',     // 'auto' (heure du jeu), 'nuit', 'jour' (localStorage rd.mapTheme)
  theme: null,           // thème courant (RdMapStyle.THEMES)
};
try {
  const v = localStorage.getItem('rd.mapsrc');
  if (v === 'local' || v === 'idf' || v === 'off') BASEMAP.src = v;
  else if (localStorage.getItem('rd.idfmap') === '0') BASEMAP.src = 'off'; // ancien réglage « carte désactivée »
  const t = localStorage.getItem('rd.mapTheme');
  if (t === 'nuit' || t === 'jour') BASEMAP.themePref = t;
} catch {}

const BM_TILE = 256;                 // côté d'une tuile en pixels CSS
const BM_BLEED = 2;                  // débord de chaque tuile sur ses voisines (px CSS)
const BM_MAX_TILES = 110;            // tuiles canvas gardées en mémoire
const BM_MAX_CELLS = 600;            // cellules vectorielles gardées en mémoire
const BM_FETCHES = 6;                // téléchargements simultanés
const BM_FADE = 220;                 // fondu enchaîné entre paliers / thèmes (ms)
const BM_FONT = '"Inter RD", system-ui, sans-serif';

// Teintes des chaussées par « niveau » (RdRouteGeom.level : voies rapides, routes, petites voies), utilisées par
// app.js pour la chaussée posée sous l'itinéraire : mises à jour avec le thème
const BM_LEVEL = { 1: '#86abe8', 2: '#d3dae5', 3: '#98a2b3' };
function bmTheme() {
  const gt = typeof S !== 'undefined' && S ? +S.gameTime : NaN;
  const th = RdMapStyle.pickTheme(BASEMAP.themePref, gt);
  if (th !== BASEMAP.theme) {
    BASEMAP.theme = th;
    Object.assign(BM_LEVEL, th.routeBed);
    const el = document.documentElement;
    if (el) el.dataset.mapTheme = th.id;
  }
  return th;
}
// teinte d'une classe de route (compatibilité)
function bmRoadColor(cls) { return bmTheme().road[cls] || bmTheme().road[4]; }
// réglage du thème : 'auto', 'nuit' ou 'jour'
function bmSetTheme(pref) {
  BASEMAP.themePref = pref === 'nuit' || pref === 'jour' ? pref : 'auto';
  try { localStorage.setItem('rd.mapTheme', BASEMAP.themePref); } catch {}
  bmTheme();
}

async function bmJson(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// Monde actif et liste des mondes (le serveur le détecte d'après la position du camion)
async function bmPollWorld() {
  try {
    const j = await bmJson('api/map/world');
    BASEMAP.worlds = j.worlds || [];
    BASEMAP.available = BASEMAP.worlds.length > 0;
    const w = j.world || null;
    if (w !== BASEMAP.world) { BASEMAP.world = w; BASEMAP.gen++; }
    // carte régénérée : les tuiles sont demandées avec ?v=<version> (sinon le cache HTTP de 24 h du navigateur
    // resservait les anciennes) et tout ce qui est en mémoire est oublié
    const ver = j.version || '';
    if (ver !== BASEMAP.version) {
      if (BASEMAP.version !== undefined) {
        bmCells.clear(); bmTiles.clear(); BASEMAP.index.clear(); BASEMAP.cities.clear(); BASEMAP.shields.clear(); BASEMAP.pois.clear();
        BASEMAP.gen++;
      }
      BASEMAP.version = ver;
    }
    const q = ver ? '?v=' + encodeURIComponent(ver) : '';
    if (w && !BASEMAP.index.has(w)) {
      // carte v2 (vt/), sinon ancienne carte (tiles/)
      let dir = 'vt', idx = await bmJson(`map/${w}/vt/index.json${q}`).catch(() => null);
      if (!idx || !idx.lods) { dir = 'tiles'; idx = await bmJson(`map/${w}/tiles/index.json${q}`); }
      BASEMAP.cells = idx.lods.map((l) => l.cell);
      BASEMAP.index.set(w, { dir, lods: idx.lods.map((l) => new Set(l.tiles)) });
      BASEMAP.gen++;
    }
    if (w && !BASEMAP.cities.has(w)) {
      const lb = await bmJson(`map/${w}/labels.json${q}`).catch(() => null);
      if (lb && lb.places) {
        BASEMAP.cities.set(w, lb.places.map((p, i) => ({ id: 'c' + i, name: p.n, x: p.x, z: p.z, k: p.k || 'city', size: p.size || 0 })));
        BASEMAP.shields.set(w, (lb.shields || []).map((sh, i) => ({ ...sh, id: 's' + i })));
      } else {
        const c = await bmJson(`map/${w}/cities.json${q}`).catch(() => ({ cities: [] }));
        BASEMAP.cities.set(w, (c.cities || []).map((v, i) => ({ id: 'c' + i, name: v.name, x: v.x, z: v.z, k: 'city', size: Math.hypot(v.w || 0, v.h || 0) })));
        BASEMAP.shields.set(w, []);
      }
    }
    if (w && !BASEMAP.pois.has(w)) {
      const p = await bmJson(`map/${w}/poi.json${q}`).catch(() => null);
      BASEMAP.pois.set(w, (p && p.pois) || []);
    }
  } catch {
    if (!BASEMAP.worlds.length) BASEMAP.available = false;
  }
}
bmPollWorld();
setInterval(bmPollWorld, 8000);

// Lieux utiles du monde actif (stations, parkings, péages, garages, entreprises...), pour la recherche de
// destination : [{ id, k (sorte : RdMapStyle.POI / poi.json kinds), n (nom), x, z, c (ville), co (entreprise) }]
function bmPois(world = BASEMAP.world) { return BASEMAP.pois.get(world) || []; }

// ---------------------------------------------------------------- cellules vectorielles
const bmCells = new Map();   // clé -> { state: 'loading'|'ready', feats, used }
let bmInflight = 0;
const bmQueue = [];

function bmPump() {
  while (bmInflight < BM_FETCHES && bmQueue.length) {
    const { key, url } = bmQueue.shift();
    const c = bmCells.get(key);
    if (!c) continue;
    bmInflight++;
    fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((b) => {
        const feats = b ? RdMapStyle.parse(b) : [];
        // clé de contenu (un élément à cheval sur plusieurs cellules y est répété)
        for (const f of feats) { const p = f.pts; f.key = `${f.type}|${f.cls}|${p.length}|${p[0]}|${p[1]}|${p[p.length - 1]}|${f.parts.length}`; }
        c.feats = feats; c.state = 'ready'; BASEMAP.cellsReady++;
      })
      .catch(() => { bmCells.delete(key); })
      .finally(() => { bmInflight--; bmPump(); });
  }
}

// Cellule (monde, niveau, cx, cz) : objet prêt, 'wait' (en cours) ou null (aucune donnée à cet endroit)
function bmCell(world, lod, cx, cz, now) {
  const k = `${cx}_${cz}`;
  const idx = BASEMAP.index.get(world);
  if (!idx || !idx.lods[lod] || !idx.lods[lod].has(k)) return null;
  const key = `${world}/${lod}/${k}`;
  let c = bmCells.get(key);
  if (!c) {
    c = { state: 'loading', feats: null, used: now };
    bmCells.set(key, c);
    bmQueue.push({ key, url: `map/${world}/${idx.dir}/${lod}/${k}.bin${BASEMAP.version ? '?v=' + encodeURIComponent(BASEMAP.version) : ''}` });
    bmPump();
    if (bmCells.size > BM_MAX_CELLS) {
      const old = [...bmCells.entries()].filter(([, v]) => v.state === 'ready').sort((a, b) => a[1].used - b[1].used);
      for (let i = 0; i < old.length && bmCells.size > BM_MAX_CELLS * 0.8; i++) bmCells.delete(old[i][0]);
    }
  }
  c.used = now;
  return c.state === 'ready' ? c : 'wait';
}

// Éléments du niveau lod dans la boîte [x0, z0, x1, z1] (dédoublonnés) ; null si des cellules manquent encore
function bmFeats(world, lod, x0, z0, x1, z1, now, partial) {
  const cell = BASEMAP.cells[lod];
  const out = [], got = new Set();
  let complete = true;
  for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx++) {
    for (let cz = Math.floor(z0 / cell); cz <= Math.floor(z1 / cell); cz++) {
      const c = bmCell(world, lod, cx, cz, now);
      if (c === 'wait') { complete = false; if (!partial) return null; continue; }
      if (!c) continue;
      for (const f of c.feats) {
        if (f.bb[0] > x1 || f.bb[2] < x0 || f.bb[1] > z1 || f.bb[3] < z0 || got.has(f.key)) continue;
        got.add(f.key);
        out.push(f);
      }
    }
  }
  return partial ? { feats: out, complete } : out;
}

// Routes du niveau détaillé (axes, classe, largeur) dans la boîte [x0, z0, x1, z1] du monde actif, pour poser
// l'itinéraire dans sa route (web/routegeom.js). complete : toutes les cellules utiles sont chargées.
function bmRoadsIn(x0, z0, x1, z1) {
  const world = BASEMAP.world;
  if (!world || !BASEMAP.index.has(world)) return { roads: [], complete: false };
  const r = bmFeats(world, 0, x0, z0, x1, z1, performance.now(), true);
  return { roads: r.feats.filter((f) => f.type === 1 && f.pts.length >= 4), complete: r.complete };
}

// ---------------------------------------------------------------- tuiles canvas
const bmTiles = new Map();   // clé -> { cv, x0, z0, size, used, layer }

// niveau de détail des données pour un palier d'échelle rs (px/m)
function bmLod(rs) { return rs >= 0.24 ? 0 : rs >= 0.0125 ? 1 : 2; }   // niveau 1 jusqu'à 1/80 px/m : routes locales visibles en vue éloignée

// Interface de dessin de RdMapStyle.drawMap sur un contexte canvas (déjà en coordonnées monde)
function bmCanvasDc(ctx) {
  const trace = (p, close) => {
    ctx.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    if (close) ctx.closePath();
  };
  return {
    poly(parts, col) {
      ctx.fillStyle = col;
      ctx.beginPath();
      for (const p of parts) if (p.length >= 6) trace(p, true);
      ctx.fill('evenodd');
    },
    line(p, w, col, cap) {
      ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = cap || 'round';
      ctx.beginPath(); trace(p, false); ctx.stroke();
    },
    dash(p, w, col, pat) {
      ctx.setLineDash(pat);
      ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = 'butt';
      ctx.beginPath(); trace(p, false); ctx.stroke();
      ctx.setLineDash([]);
    },
  };
}

// Dessine une tuile du calque (palier rs, thème th, densité q) ; renvoie false si des données manquent encore
function bmRender(world, layer, rs, th, q, tx, tz, now) {
  const size = BM_TILE / rs;                // côté en mètres
  const b = BM_BLEED / rs;                  // débord
  const x0 = tx * size - b, z0 = tz * size - b, span = size + 2 * b;
  const lod = bmLod(rs);
  // marge : une route qui passe juste à côté de la tuile y déborde de sa demi-largeur
  const mg = Math.max(30, 14 / rs);
  const feats = bmFeats(world, lod, x0 - mg, z0 - mg, x0 + span + mg, z0 + span + mg, now, false);
  if (!feats) return false;
  const px = Math.round((BM_TILE + 2 * BM_BLEED) * q);
  const cv = document.createElement('canvas');
  cv.width = px; cv.height = px;
  const ctx = cv.getContext('2d', { alpha: false });
  ctx.fillStyle = th.bg;
  ctx.fillRect(0, 0, px, px);
  const k = px / span;                      // pixels (canvas) par mètre
  ctx.setTransform(k, 0, 0, k, -x0 * k, -z0 * k);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  RdMapStyle.drawMap(bmCanvasDc(ctx), feats, { s: rs, th, lod, cw: 1.1 });
  bmTiles.set(`${layer}|${tx}_${tz}`, { cv, x0, z0, size: span, used: now, layer });
  return true;
}

function bmEvict(now) {
  if (bmTiles.size <= BM_MAX_TILES) return;
  const old = [...bmTiles.entries()].sort((a, b) => a[1].used - b[1].used);
  for (let i = 0; i < old.length && bmTiles.size > BM_MAX_TILES; i++) if (old[i][1].used < now) bmTiles.delete(old[i][0]);
}

// Vue d'une carte (une par TraceMap)
class BaseMapView {
  constructor(mini) {
    this.mini = mini;
    this.rs = 0;
    this.shown = null;       // calque entièrement affiché { key, rs }
    this.fade = null;        // fondu en cours { from: calque, t0 }
    this.gen = -1;
    this.lblPrev = new Set();
    this.lblSeen = new Map(); // id -> instant d'apparition (fondu)
    this.wcache = new Map();  // largeur des textes
  }
  get active() { return BASEMAP.src === 'local' && BASEMAP.available && !!BASEMAP.world && BASEMAP.index.has(BASEMAP.world); }
  get theme() { return bmTheme(); }

  // ctx : déjà transformé en coordonnées monde ; corners : 4 coins de la vue en coordonnées monde
  draw(ctx, s, corners, dpr) {
    const world = BASEMAP.world;
    const th = bmTheme();
    if (this.gen !== BASEMAP.gen) { this.gen = BASEMAP.gen; this.shown = null; this.fade = null; }
    // palier d'échelle (demi-octave), avec hystérésis
    if (!this.rs || s / this.rs < 0.8 || s / this.rs > 1.26) this.rs = Math.pow(2, Math.round(Math.log2(s) * 2) / 2);
    const rs = this.rs;
    const q = Math.min(2, Math.max(1, dpr));
    const layer = `${world}|${rs}|${th.id}|${q}`;
    const now = performance.now();
    let xa = Infinity, xb = -Infinity, za = Infinity, zb = -Infinity;
    for (const [x, z] of corners) { xa = Math.min(xa, x); xb = Math.max(xb, x); za = Math.min(za, z); zb = Math.max(zb, z); }
    // fond (là où aucune tuile n'est encore prête)
    ctx.fillStyle = th.bg;
    ctx.beginPath(); ctx.moveTo(corners[0][0], corners[0][1]); ctx.lineTo(corners[1][0], corners[1][1]); ctx.lineTo(corners[3][0], corners[3][1]); ctx.lineTo(corners[2][0], corners[2][1]); ctx.closePath(); ctx.fill();
    const size = BM_TILE / rs;
    const tx0 = Math.floor(xa / size), tx1 = Math.floor(xb / size), tz0 = Math.floor(za / size), tz1 = Math.floor(zb / size);
    if ((tx1 - tx0 + 1) * (tz1 - tz0 + 1) > 160) return; // garde-fou
    const cxm = (xa + xb) / 2, czm = (za + zb) / 2;
    const list = [];
    for (let tx = tx0; tx <= tx1; tx++) for (let tz = tz0; tz <= tz1; tz++) list.push([tx, tz, Math.hypot((tx + 0.5) * size - cxm, (tz + 0.5) * size - czm)]);
    list.sort((a, b) => a[2] - b[2]);
    // rendu des tuiles manquantes, dans un budget de temps par image
    const t0 = performance.now();
    const ready = [];
    let missing = 0;
    for (const [tx, tz] of list) {
      const key = `${layer}|${tx}_${tz}`;
      let t = bmTiles.get(key);
      if (!t && performance.now() - t0 < 8 && bmRender(world, layer, rs, th, q, tx, tz, now)) t = bmTiles.get(key);
      if (t) { t.used = now; ready.push(t); } else missing++;
    }
    // tuiles voisines (hors champ) préparées s'il reste du temps : pas de trou en déplaçant la carte
    if (!missing && performance.now() - t0 < 4) {
      for (let tx = tx0 - 1; tx <= tx1 + 1 && performance.now() - t0 < 4; tx++) {
        for (let tz = tz0 - 1; tz <= tz1 + 1 && performance.now() - t0 < 4; tz++) {
          if (tx >= tx0 && tx <= tx1 && tz >= tz0 && tz <= tz1) continue;
          const key = `${layer}|${tx}_${tz}`;
          if (!bmTiles.has(key)) bmRender(world, layer, rs, th, q, tx, tz, now);
          else bmTiles.get(key).used = now;
        }
      }
    }
    ctx.imageSmoothingEnabled = true;
    const drawLayer = (key, alpha) => {
      ctx.globalAlpha = alpha;
      for (const t of bmTiles.values()) {
        if (t.layer !== key) continue;
        if (t.x0 > xb || t.x0 + t.size < xa || t.z0 > zb || t.z0 + t.size < za) continue;
        t.used = now;
        ctx.drawImage(t.cv, t.x0, t.z0, t.size, t.size);
      }
      ctx.globalAlpha = 1;
    };
    if (!this.shown || this.shown === layer) {
      // calque courant (s'il manque des tuiles pendant un déplacement : fond dessous, elles arrivent à l'image suivante)
      for (const t of ready) ctx.drawImage(t.cv, t.x0, t.z0, t.size, t.size);
      if (!missing && !this.shown) this.shown = layer;
      this.fade = null;
    } else if (missing) {
      // nouveau palier en préparation : l'ancien reste affiché tel quel
      drawLayer(this.shown, 1);
    } else {
      // nouveau palier prêt : fondu enchaîné
      if (!this.fade || this.fade.to !== layer) this.fade = { from: this.shown, to: layer, t0: now };
      const a = Math.min(1, (now - this.fade.t0) / BM_FADE);
      drawLayer(this.fade.from, 1);
      ctx.globalAlpha = a;
      for (const t of ready) ctx.drawImage(t.cv, t.x0, t.z0, t.size, t.size);
      ctx.globalAlpha = 1;
      if (a >= 1) { this.shown = layer; this.fade = null; }
    }
    bmEvict(now);
  }

  _w(ctx, text, font) {
    const key = font + '|' + text;
    let w = this.wcache.get(key);
    if (w === undefined) {
      ctx.font = font;
      w = ctx.measureText(text).width;
      if (this.wcache.size > 3000) this.wcache.clear();
      this.wcache.set(key, w);
    }
    return w;
  }

  // Étiquettes (villes, quartiers, numéros de route, lieux utiles), droites même en « cap en haut ».
  // toScreen : monde -> écran ; avoid : position écran du camion
  labels(ctx, s, W, H, toScreen, avoid) {
    const world = BASEMAP.world;
    const th = bmTheme();
    const now = performance.now();
    const mini = this.mini;
    const cand = [];
    const on = (x, y, m) => x > -m && y > -m && x < W + m && y < H + m;
    // villes et quartiers
    for (const c of BASEMAP.cities.get(world) || []) {
      const quarter = c.k === 'quarter';
      if (quarter && s < (mini ? 0.2 : 0.11)) continue;
      if (!quarter && s > 1.6) continue;              // très près : les quartiers suffisent
      const [x, y] = toScreen(c.x, c.z);
      if (!on(x, y, 80)) continue;
      const fs = quarter ? (mini ? 10 : 11.5) : (mini ? 11 : 13.5);
      const font = `${quarter ? 500 : 650} ${fs}px ${BM_FONT}`;
      const w = this._w(ctx, c.name, font) + 10, h = fs + 6;
      cand.push({ id: c.id, kind: quarter ? 'quarter' : 'city', x, y, w, h, prio: quarter ? 30 : 0, text: c.name, font });
    }
    // numéros de route
    if (!mini || s >= 0.05) {
      const minS = { motorway: 0.018, e: 0.018, national: 0.05, local: 0.16, other: 0.16 };
      const seenRef = [];
      for (const sh of BASEMAP.shields.get(world) || []) {
        if (s < (minS[sh.s] || 0.16)) continue;
        const [x, y] = toScreen(sh.x, sh.z);
        if (!on(x, y, 40)) continue;
        // même numéro trop proche à l'écran : un seul
        if (seenRef.some((o) => o.ref === sh.ref && Math.abs(o.x - x) + Math.abs(o.y - y) < 260)) continue;
        seenRef.push({ ref: sh.ref, x, y });
        const font = `700 ${mini ? 10 : 11}px ${BM_FONT}`;
        const w = Math.max(24, this._w(ctx, sh.ref, font) + 10), h = mini ? 15 : 17;
        cand.push({ id: sh.id, kind: 'shield', x, y, w, h, prio: sh.s === 'motorway' || sh.s === 'e' ? 10 : 20, text: sh.ref, font, st: RdMapStyle.shieldStyle(sh) });
      }
    }
    // lieux utiles
    if (!mini) {
      for (const p of BASEMAP.pois.get(world) || []) {
        const g = RdMapStyle.POI[p.k];
        if (!g || s < (RdMapStyle.POI_MIN_S[p.k] || 1)) continue;
        const [x, y] = toScreen(p.x, p.z);
        if (!on(x, y, 20)) continue;
        cand.push({ id: 'p' + p.id, kind: 'poi', x, y, w: 20, h: 20, prio: 40 + (RdMapStyle.POI_PRIO[p.k] || 20), poi: p.k });
      }
    }
    const avoidBox = avoid ? [[avoid[0] - 24, avoid[1] - 24, avoid[0] + 24, avoid[1] + 24]] : [];
    // étiquettes entières seulement (jamais coupées par le bord)
    const inside = cand.filter((c) => c.x - c.w / 2 >= 2 && c.y - c.h / 2 >= 2 && c.x + c.w / 2 <= W - 2 && c.y + c.h / 2 <= H - 2);
    const placed = RdMapStyle.place(inside, this.lblPrev, avoidBox, W, H);
    const next = new Set();
    let anim = false;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const c of placed) {
      next.add(c.id);
      let t = this.lblSeen.get(c.id);
      if (t === undefined) { t = this.lblPrev.size ? now : now - BM_FADE; this.lblSeen.set(c.id, t); }
      const a = Math.min(1, (now - t) / 180);
      if (a < 1) anim = true;
      ctx.globalAlpha = a;
      const x = c.x, y = c.y;
      if (c.kind === 'shield') {
        bmRoundRect(ctx, x - c.w / 2, y - c.h / 2, c.w, c.h, 3.5);
        ctx.fillStyle = c.st.bg; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = th.id === 'jour' ? 'rgba(255,255,255,0.9)' : 'rgba(10,12,16,0.85)'; ctx.stroke();
        ctx.font = c.font; ctx.fillStyle = c.st.fg;
        ctx.fillText(c.text, x, y + 0.5);
      } else if (c.kind === 'poi') {
        bmPoiIcon(ctx, c.poi, x, y, 20, th);
      } else {
        // plaque plate translucide sous le nom (lisible sur les routes, sans halo)
        bmRoundRect(ctx, x - c.w / 2, y - c.h / 2, c.w, c.h, 4);
        ctx.fillStyle = th.plate; ctx.fill();
        ctx.font = c.font; ctx.fillStyle = c.kind === 'quarter' ? th.quarter : th.text;
        ctx.fillText(c.text, x, y + 0.5);
      }
    }
    ctx.globalAlpha = 1;
    for (const id of this.lblSeen.keys()) if (!next.has(id)) this.lblSeen.delete(id);
    this.lblPrev = next;
    return anim;
  }
}

function bmRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

// Pictogramme d'un lieu utile (RdMapStyle.POI) : pastille carrée arrondie colorée, dessin blanc
function bmPoiIcon(ctx, kind, x, y, size, th) {
  const g = RdMapStyle.POI[kind];
  if (!g) return;
  const k = size / 20;
  bmRoundRect(ctx, x - 9.5 * k, y - 9.5 * k, 19 * k, 19 * k, 5 * k);
  ctx.fillStyle = g.bg; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = th.poiLine; ctx.stroke();
  for (const e of g.g) {
    ctx.fillStyle = e.fg === 'bg' ? g.bg : '#ffffff';
    if (e.r) { const [rx, ry, rw, rh, rr] = e.r; bmRoundRect(ctx, x + rx * k, y + ry * k, rw * k, rh * k, Math.min(rr * k, (rw * k) / 2, (rh * k) / 2) || 0.01); ctx.fill(); }
    else if (e.c) { ctx.beginPath(); ctx.arc(x + e.c[0] * k, y + e.c[1] * k, e.c[2] * k, 0, Math.PI * 2); ctx.fill(); }
    else if (e.p) { ctx.beginPath(); ctx.moveTo(x + e.p[0] * k, y + e.p[1] * k); for (let i = 2; i < e.p.length; i += 2) ctx.lineTo(x + e.p[i] * k, y + e.p[i + 1] * k); ctx.closePath(); ctx.fill(); }
    else if (e.t) { ctx.font = `800 ${Math.round(13 * k)}px ${BM_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(e.t, x, y + 0.5 * k); }
  }
}

function bmWorldName() {
  const w = BASEMAP.worlds.find((v) => v.id === BASEMAP.world);
  return w ? w.name : '';
}
