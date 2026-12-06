'use strict';
// RoadDeck - fond de carte généré depuis les fichiers du jeu (serveur : /map/..., format : server/data/map/README-format.md).
//
// Données vectorielles par cellules (3 niveaux de détail), rendues dans des tuiles canvas hors écran de 256 px
// (à la résolution de l'écran) mises en cache : à chaque image, on ne fait que poser des images (drawImage), ce
// qui reste fluide sur tablette même en « cap en haut » (rotation). Pas de clignotement : tant que les tuiles du
// nouveau niveau ne sont pas prêtes, celles du niveau précédent restent dessinées dessous.
// Coordonnées monde du jeu (x, z) ; nord = -z = haut.

const BASEMAP = {
  src: 'local',          // 'local' (carte générée), 'idf' (tuiles idf-map.fr), 'off'
  available: false,      // données présentes sur le serveur
  world: null,           // monde actif (europe / idf), donné par le serveur
  worlds: [],
  index: new Map(),      // monde -> [Set(clés de cellules) par niveau]
  cells: [2048, 8192, 32768],
  cities: new Map(),     // monde -> liste
  gen: 0,                // change quand le monde change (invalide les caches)
  cellsReady: 0,         // nombre de cellules chargées (l'itinéraire lissé est recalculé quand il change)
};
try {
  const v = localStorage.getItem('rd.mapsrc');
  if (v === 'local' || v === 'idf' || v === 'off') BASEMAP.src = v;
  else if (localStorage.getItem('rd.idfmap') === '0') BASEMAP.src = 'off'; // ancien réglage « carte désactivée »
} catch {}

const BM_TILE = 256;                 // côté d'une tuile en pixels CSS
const BM_MAX_TILES = 72;             // tuiles canvas gardées en mémoire
const BM_MAX_CELLS = 600;            // cellules vectorielles gardées en mémoire
const BM_FETCHES = 6;                // téléchargements simultanés

// Style « Cockpit » : fond graphite neutre (#0f1114), routes en 3 gris seulement (voies rapides, routes, petites
// voies ; RdRouteGeom.level), écarts doux et sans blanc ; une route garde sa teinte d'un bout à l'autre (raccords,
// ponts, carrefours et bretelles dans la teinte de leur route). Zones et bâtiments à peine plus clairs que le fond.
// L'itinéraire orange et le camion restent ce qui ressort le plus.
const BM_AREA = ['#14171a', '#131518', '#111316', '#111814'];        // zones : route, clair, foncé, vert
const BM_PREFAB = ['#5c6370', '#141619', '#121417', '#111814'];      // surfaces des prefabs (0 : chaussée inconnue)
const BM_LEVEL = { 1: '#848fa1', 2: '#5c6370', 3: '#464b54' };      // voies rapides, routes, petites voies
const BM_ROAD = { 1: BM_LEVEL[1], 2: BM_LEVEL[1], 3: BM_LEVEL[2], 4: BM_LEVEL[2], 5: BM_LEVEL[3], 6: BM_LEVEL[3] };
const BM_CASE = '#08090b';
const BM_MINPX = { 1: 3.6, 2: 3.2, 3: 2.6, 4: 2.2, 5: 1.5, 6: 1.1 };
// teinte d'une classe de route (aussi pour la chaussée de l'itinéraire, app.js)
function bmRoadColor(cls) { return BM_ROAD[cls] || BM_LEVEL[2]; }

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
      if (BASEMAP.version !== undefined) { bmCells.clear(); bmTiles.clear(); BASEMAP.index.clear(); BASEMAP.gen++; }
      BASEMAP.version = ver;
    }
    if (w && !BASEMAP.index.has(w)) {
      const idx = await bmJson(`map/${w}/tiles/index.json`);
      BASEMAP.cells = idx.lods.map((l) => l.cell);
      BASEMAP.index.set(w, idx.lods.map((l) => new Set(l.tiles)));
      BASEMAP.gen++;
    }
    if (w && !BASEMAP.cities.has(w)) {
      const c = await bmJson(`map/${w}/cities.json`).catch(() => ({ cities: [] }));
      BASEMAP.cities.set(w, (c.cities || []).map((v) => ({ name: v.name, x: v.x, z: v.z, size: Math.hypot(v.w || 0, v.h || 0) })).sort((a, b) => b.size - a.size));
    }
  } catch {
    if (!BASEMAP.worlds.length) BASEMAP.available = false;
  }
}
bmPollWorld();
setInterval(bmPollWorld, 8000);

// ---------------------------------------------------------------- cellules vectorielles
const bmCells = new Map();   // clé -> { state: 'loading'|'ready'|'none', feats, used }
let bmInflight = 0;
const bmQueue = [];

function bmParse(buf) {
  const dv = new DataView(buf);
  if (buf.byteLength < 8 || String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'RDT1') return [];
  const n = dv.getUint32(4, true);
  const feats = new Array(n);
  let o = 8;
  for (let i = 0; i < n; i++) {
    const type = dv.getUint8(o), cls = dv.getUint8(o + 1), b2 = dv.getUint8(o + 2), z = dv.getUint8(o + 3);
    const np = dv.getUint32(o + 4, true);
    o += 12;
    const bb = new Float32Array(buf, o, 4); o += 16;
    const pts = new Float32Array(buf, o, np * 2); o += np * 8;
    // octet 2 : largeur × 4 (routes) ; pour une chaussée de prefab, classe de la route qui y arrive (0 : inconnue)
    feats[i] = type === 2 ? { type, cls, w: 0, rc: b2, z, bb, pts } : { type, cls, w: b2 / 4, z, bb, pts };
  }
  return feats;
}

function bmPump() {
  while (bmInflight < BM_FETCHES && bmQueue.length) {
    const { key, url } = bmQueue.shift();
    const c = bmCells.get(key);
    if (!c) continue;
    bmInflight++;
    fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((b) => { c.feats = b ? bmParse(b) : []; c.state = 'ready'; BASEMAP.cellsReady++; })
      .catch(() => { bmCells.delete(key); })
      .finally(() => { bmInflight--; bmPump(); });
  }
}

// Cellule (monde, niveau, cx, cz) : objet prêt, 'wait' (en cours) ou null (aucune donnée à cet endroit)
function bmCell(world, lod, cx, cz, now) {
  const k = `${cx}_${cz}`;
  const idx = BASEMAP.index.get(world);
  if (!idx || !idx[lod] || !idx[lod].has(k)) return null;
  const key = `${world}/${lod}/${k}`;
  let c = bmCells.get(key);
  if (!c) {
    c = { state: 'loading', feats: null, used: now };
    bmCells.set(key, c);
    bmQueue.push({ key, url: `map/${world}/tiles/${lod}/${k}.bin${BASEMAP.version ? '?v=' + encodeURIComponent(BASEMAP.version) : ''}` });
    bmPump();
    if (bmCells.size > BM_MAX_CELLS) {
      const old = [...bmCells.entries()].filter(([, v]) => v.state === 'ready').sort((a, b) => a[1].used - b[1].used);
      for (let i = 0; i < old.length && bmCells.size > BM_MAX_CELLS * 0.8; i++) bmCells.delete(old[i][0]);
    }
  }
  c.used = now;
  return c.state === 'ready' ? c : 'wait';
}

// Routes du niveau détaillé (axes, classe) dans la boîte [x0, z0, x1, z1] du monde actif, pour poser l'itinéraire
// dans sa route (web/routegeom.js). complete : toutes les cellules utiles sont chargées.
function bmRoadsIn(x0, z0, x1, z1) {
  const world = BASEMAP.world, roads = [], got = new Set();
  let complete = true;
  if (!world || !BASEMAP.index.has(world)) return { roads, complete: false };
  const cell = BASEMAP.cells[0], now = performance.now();
  for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx++) {
    for (let cz = Math.floor(z0 / cell); cz <= Math.floor(z1 / cell); cz++) {
      const c = bmCell(world, 0, cx, cz, now);
      if (c === 'wait') { complete = false; continue; }
      if (!c) continue;
      for (const f of c.feats) {
        if (f.type !== 1 || f.pts.length < 4 || f.bb[0] > x1 || f.bb[2] < x0 || f.bb[1] > z1 || f.bb[3] < z0) continue;
        const k = `${f.cls}|${f.pts.length}|${f.pts[0]}|${f.pts[1]}|${f.pts[f.pts.length - 1]}`;
        if (got.has(k)) continue;
        got.add(k);
        roads.push(f);
      }
    }
  }
  return { roads, complete };
}

// ---------------------------------------------------------------- tuiles canvas
const bmTiles = new Map();   // clé -> { cv, rs, x0, z0, size, used, gen }

function bmLod(rs) { return rs >= 0.25 ? 0 : rs >= 0.03 ? 1 : 2; }

function bmTracePath(ctx, pts, close) {
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
  if (close) ctx.closePath();
}

// Axe d'une route, lissé : les routes du jeu sont des courbes échantillonnées tous les 7 à 8 m environ ; en vue
// rapprochée, les facettes se voyaient (anneau de giratoire en polygone). Chaque sommet peu marqué (moins de 40°) est
// arrondi par une courbe du second degré entre les milieux de ses deux segments (écart à l'axe de quelques
// centimètres) ; les vrais angles et les extrémités restent exacts (raccord avec les carrefours).
function bmTraceRoad(ctx, pts) {
  const n = pts.length >> 1;
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 1; i < n - 1; i++) {
    const ax = pts[2 * i] - pts[2 * i - 2], az = pts[2 * i + 1] - pts[2 * i - 1];
    const bx = pts[2 * i + 2] - pts[2 * i], bz = pts[2 * i + 3] - pts[2 * i + 1];
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    const cos = la && lb ? (ax * bx + az * bz) / (la * lb) : 1;
    if (cos < 0.766 || la > 40 || lb > 40) { ctx.lineTo(pts[2 * i], pts[2 * i + 1]); continue; }
    ctx.lineTo((pts[2 * i - 2] + pts[2 * i]) / 2, (pts[2 * i - 1] + pts[2 * i + 1]) / 2);
    ctx.quadraticCurveTo(pts[2 * i], pts[2 * i + 1], (pts[2 * i] + pts[2 * i + 2]) / 2, (pts[2 * i + 1] + pts[2 * i + 3]) / 2);
  }
  ctx.lineTo(pts[2 * n - 2], pts[2 * n - 1]);
}

// Dessine une tuile ; renvoie false si des données manquent encore
function bmRender(world, rs, tx, tz, q, now) {
  const size = BM_TILE / rs;                // côté en mètres
  const x0 = tx * size, z0 = tz * size, x1 = x0 + size, z1 = z0 + size;
  const lod = bmLod(rs), cell = BASEMAP.cells[lod];
  // marge : une route qui s'arrête juste à côté de la tuile y déborde de sa demi-largeur (et de son bout arrondi) ;
  // sans elle, le trait serait coupé net au bord de la tuile
  const mg = Math.max(40, 12 / rs);
  const feats = [], got = new Set();
  for (let cx = Math.floor((x0 - mg) / cell); cx <= Math.floor((x1 + mg) / cell); cx++) {
    for (let cz = Math.floor((z0 - mg) / cell); cz <= Math.floor((z1 + mg) / cell); cz++) {
      const c = bmCell(world, lod, cx, cz, now);
      if (c === 'wait') return false;
      if (!c) continue;
      for (const f of c.feats) {
        if (f.bb[0] > x1 + mg || f.bb[2] < x0 - mg || f.bb[1] > z1 + mg || f.bb[3] < z0 - mg) continue;
        // élément répété dans plusieurs cellules : une seule fois
        const k = `${f.type}|${f.cls}|${f.pts.length}|${f.pts[0]}|${f.pts[1]}|${f.pts[f.pts.length - 1]}`;
        if (got.has(k)) continue;
        got.add(k);
        feats.push(f);
      }
    }
  }
  const px = Math.round(BM_TILE * q);
  const cv = document.createElement('canvas');
  cv.width = px; cv.height = px;
  const ctx = cv.getContext('2d');
  const k = px / size;                      // pixels (canvas) par mètre
  ctx.setTransform(k, 0, 0, k, -x0 * k, -z0 * k);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  feats.sort((a, b) => a.z - b.z);
  const pxw = q / k;                        // 1 pixel CSS, en mètres
  // Couleur d'une chaussée de classe cls (routes et chaussées des prefabs : la même, pour que la route continue
  // dans les carrefours, raccords de bretelle et ponts sans changer de teinte)
  const roadColor = (cls) => bmRoadColor(cls);
  const thin = lod === 2 ? 0.6 : rs < 0.07 ? 0.8 : 1;   // traits plus fins en vue d'ensemble
  const width = (f) => Math.max((BM_MINPX[f.cls] || 1) * thin * pxw, f.w);
  // 1. zones et surfaces non roulantes des prefabs
  for (const f of feats) {
    if (!(f.type === 3 || (f.type === 2 && f.cls !== 0)) || f.pts.length < 6) continue;
    ctx.fillStyle = (f.type === 3 ? BM_AREA : BM_PREFAB)[f.cls & 3];
    ctx.beginPath(); bmTracePath(ctx, f.pts, true); ctx.fill();
  }
  // 2. chaussées : TOUS les liserés d'abord (routes et contours des carrefours), puis les carrefours dans la couleur
  //    de leur route, puis les routes (petites d'abord). Les bouts arrondis des liserés ne mordent plus sur les
  //    carrefours, et un carrefour garde au moins la largeur minimale affichée de sa route (contour épaissi).
  const polys = feats.filter((f) => f.type === 2 && f.cls === 0 && f.pts.length >= 6).sort((a, b) => (b.rc || 9) - (a.rc || 9));
  const roads = feats.filter((f) => f.type === 1 && f.pts.length >= 4).sort((a, b) => b.cls - a.cls || a.z - b.z);
  // (niveau détaillé seulement : en vue intermédiaire, les traversées de carrefour dessinées comme la route suffisent,
  // et épaissir les grands prefabs ferait des « bulles » sur l'autoroute)
  const grow = (f) => (lod === 0 && f.rc ? Math.max(0, (BM_MINPX[f.rc] || 1) * thin * pxw - (f.rc <= 2 ? 9 : 6)) : 0);
  if (lod < 2) {
    ctx.strokeStyle = BM_CASE;
    for (const f of polys) {
      if (lod > 0 && (BM_MINPX[f.rc] || 1) * thin < 2.5) continue;   // comme les routes : pas de liseré sous 2,5 px
      ctx.lineWidth = grow(f) + 1.6 * pxw;
      ctx.beginPath(); bmTracePath(ctx, f.pts, true); ctx.stroke();
    }
    for (const f of roads) {
      const w = width(f);
      if (w / pxw < 2.5) continue;
      ctx.lineWidth = w + 1.6 * pxw;
      ctx.beginPath(); bmTraceRoad(ctx, f.pts); ctx.stroke();
    }
  }
  for (const f of polys) {
    const col = f.rc ? roadColor(f.rc) : BM_PREFAB[0];
    ctx.fillStyle = col;
    ctx.beginPath(); bmTracePath(ctx, f.pts, true); ctx.fill();
    const g = grow(f);
    if (g > 0) { ctx.strokeStyle = col; ctx.lineWidth = g; ctx.stroke(); }
  }
  for (const f of roads) {
    ctx.strokeStyle = roadColor(f.cls);
    ctx.lineWidth = width(f);
    ctx.beginPath(); bmTraceRoad(ctx, f.pts); ctx.stroke();
  }
  // 3. ferries / trains
  ctx.setLineDash([6 * pxw, 5 * pxw]);
  ctx.lineWidth = 1.5 * pxw;
  for (const f of feats) {
    if (f.type !== 4) continue;
    ctx.strokeStyle = f.cls ? '#6a6f7a' : '#3b78b0';
    ctx.beginPath(); bmTracePath(ctx, f.pts); ctx.stroke();
  }
  ctx.setLineDash([]);
  const key = `${world}|${rs}|${tx}_${tz}|${q}`;
  bmTiles.set(key, { cv, rs, x0, z0, size, used: now, world });
  if (bmTiles.size > BM_MAX_TILES) {
    const old = [...bmTiles.entries()].sort((a, b) => a[1].used - b[1].used);
    for (let i = 0; i < old.length && bmTiles.size > BM_MAX_TILES; i++) if (old[i][1].used < now) bmTiles.delete(old[i][0]);
  }
  return true;
}

// Vue d'une carte (une par TraceMap) : niveau courant et dernier niveau entièrement affiché
class BaseMapView {
  constructor(mini) {
    this.mini = mini;
    this.rs = 0;
    this.fullRs = 0;
    this.gen = -1;
  }
  get active() { return BASEMAP.src === 'local' && BASEMAP.available && !!BASEMAP.world && BASEMAP.index.has(BASEMAP.world); }

  // ctx : déjà transformé en coordonnées monde ; corners : 4 coins de la vue en coordonnées monde
  draw(ctx, s, corners, dpr) {
    const world = BASEMAP.world;
    if (this.gen !== BASEMAP.gen) { this.gen = BASEMAP.gen; this.fullRs = 0; }
    // niveau de tuiles (puissance de 2 de l'échelle), avec hystérésis
    if (!this.rs || s / this.rs < 0.62 || s / this.rs > 1.65) this.rs = Math.pow(2, Math.round(Math.log2(s)));
    const rs = this.rs;
    const q = Math.min(2, Math.max(1, dpr));
    const now = performance.now();
    let xa = Infinity, xb = -Infinity, za = Infinity, zb = -Infinity;
    for (const [x, z] of corners) { xa = Math.min(xa, x); xb = Math.max(xb, x); za = Math.min(za, z); zb = Math.max(zb, z); }
    const size = BM_TILE / rs;
    const tx0 = Math.floor(xa / size), tx1 = Math.floor(xb / size), tz0 = Math.floor(za / size), tz1 = Math.floor(zb / size);
    if ((tx1 - tx0 + 1) * (tz1 - tz0 + 1) > 140) return; // garde-fou
    const cxm = (xa + xb) / 2, czm = (za + zb) / 2;
    const list = [];
    for (let tx = tx0; tx <= tx1; tx++) for (let tz = tz0; tz <= tz1; tz++) list.push([tx, tz, Math.hypot((tx + 0.5) * size - cxm, (tz + 0.5) * size - czm)]);
    list.sort((a, b) => a[2] - b[2]);
    // rendu des tuiles manquantes, dans un budget de temps par image
    const t0 = performance.now();
    let missing = 0;
    const ready = [];
    for (const [tx, tz] of list) {
      const key = `${world}|${rs}|${tx}_${tz}|${q}`;
      let t = bmTiles.get(key);
      if (!t && performance.now() - t0 < 7 && bmRender(world, rs, tx, tz, q, now)) t = bmTiles.get(key);
      if (t) { t.used = now; ready.push(t); } else missing++;
    }
    ctx.imageSmoothingEnabled = true;
    const pad = 0.6 / s; // léger recouvrement contre les liserés entre tuiles
    if (missing && this.fullRs && this.fullRs !== rs) {
      // niveau précédent dessous en attendant
      const prev = [];
      for (const t of bmTiles.values()) {
        if (t.world !== world || t.rs !== this.fullRs) continue;
        if (t.x0 > xb || t.x0 + t.size < xa || t.z0 > zb || t.z0 + t.size < za) continue;
        t.used = now; prev.push(t);
      }
      for (const t of prev) ctx.drawImage(t.cv, t.x0, t.z0, t.size + pad, t.size + pad);
    }
    for (const t of ready) ctx.drawImage(t.cv, t.x0, t.z0, t.size + pad, t.size + pad);
    if (!missing) this.fullRs = rs;
  }

  // Noms des villes, droits, en coordonnées écran ; toWorld -> écran via la fonction fournie
  labels(ctx, s, W, H, toScreen, avoid) {
    const list = BASEMAP.cities.get(BASEMAP.world);
    if (!list || !list.length) return;
    const boxes = [];
    const fs = this.mini ? 10 : 12.5;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    let n = 0;
    for (const c of list) {
      // à petite échelle, seules les grandes villes
      const big = c.size * s;
      if (big < (this.mini ? 6 : 4) && s < 0.05) continue;
      const [x, y] = toScreen(c.x, c.z);
      if (x < -60 || y < -20 || x > W + 60 || y > H + 20) continue;
      const f = Math.round(Math.min(fs + 3, fs + big / 120));
      ctx.font = `600 ${f}px "Inter RD", system-ui, sans-serif`;
      const w = ctx.measureText(c.name).width + 8, h = f + 4;
      const b = [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
      if (avoid && Math.abs(x - avoid[0]) < w / 2 + 26 && Math.abs(y - avoid[1]) < h / 2 + 26) continue;
      if (boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) continue;
      boxes.push(b);
      ctx.strokeStyle = 'rgba(10,11,13,0.92)'; ctx.lineWidth = 4;
      ctx.strokeText(c.name, x, y);
      ctx.fillStyle = '#dfe3e9';
      ctx.fillText(c.name, x, y);
      if (++n > (this.mini ? 12 : 40)) break;
    }
  }
}

function bmWorldName() {
  const w = BASEMAP.worlds.find((v) => v.id === BASEMAP.world);
  return w ? w.name : '';
}
