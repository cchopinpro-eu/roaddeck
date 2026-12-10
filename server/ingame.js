'use strict';
// RoadDeck - écran GPS DANS le jeu (mod-screen/) : le serveur compose l'image de l'écran GPS de la cabine
// sous forme d'une « liste de dessin » texte (format RDS1, ci-dessous), que la DLL roaddeck_screen.dll
// dessine (Direct2D, anticrénelé) dans la texture de l'écran GPS, 10 fois par seconde environ.
//
//   GET /ingame/scene.txt?w=1024&h=1012[&zoom=1][&lisible=1]   liste de dessin pour une texture w x h
//                                                   (zoom : multiplicateur d'échelle, 0.5 à 2.5 ; > 1 = vue plus large ;
//                                                    lisible : réglage « Grande lisibilité » de roaddeck_screen.ini, 1 si absent)
//   GET /ingame/hud.txt                             « RDH1 1 » (HUD du pare-brise affiché) ou « RDH1 0 » (masqué) : lu par la
//                                                   DLL quand seul le HUD est chargé (aucun écran GPS RoadDeck)
//   GET /ingame/info                                état (diagnostic)
//   (GET /ingame/phone.txt, l'appli chauffeur RoadDeck VTC pour un téléphone en cabine : server/vtcscreen.js, docs/vtc.md)
// Les deux premières réponses portent l'en-tête « X-RoadDeck-Hud: 1|0 » : la DLL remplit la texture « masque » du
// HUD vitesse projeté sur le pare-brise (mod RoadDeck HUD) en transparent (1, défaut) ou en noir opaque (0 : le verre
// additif n'affiche plus rien). Réglage hud de l'appli (POST /api/ingame/view {hud}, data/settings.json).
//
// Vue pilotée depuis l'appli (boutons de la carte, POST /api/ingame/view de index.js, data/settings.json) :
//   - zoom : null = échelle automatique (vitesse, classe de route, manœuvre : comportement par défaut) ; sinon échelle
//     FIXE choisie par l'utilisateur parmi ZOOM_LEVELS (m/px d'une texture de 1024), jamais modifiée par le guidage ;
//   - north : vrai = nord en haut (camion au centre de la zone libre, flèche tournée selon le cap) ; faux = cap en haut.
//
// Rendu « vrai GPS » (même identité que l'appli web : fond graphite, routes grises hiérarchisées, itinéraire orange
// #ff8a1e, bandeau de manœuvre vert « panneau de direction » #0c6e4a) :
//   - carte v2 : tuiles RDT2 de data/map/<monde>/vt (docs/format-carte.md), dessinées avec le style partagé de
//     web/mapstyle.js : thème jour / nuit selon l'heure du jeu, chaussées à leur vraie largeur et carrefours à leur
//     forme exacte en vue rapprochée, axes avec une largeur minimale lisible sinon ; étiquettes (villes, numéros de
//     route, lieux utiles) dans la zone sûre ; repli sur les tuiles RDT1 d'une carte d'avant la v2 ;
//   - itinéraire : depuis le camion (la partie parcourue disparaît), ré-échantillonné puis lissé (gaussien) : plus de
//     sauts de voie dans les carrefours ; les ronds-points « en étoile » du graphe sont redessinés autour de l'anneau ;
//   - échelle selon la vitesse et la classe de la route (large sur autoroute, rapprochée en ville et avant une
//     manœuvre), transitions lissées dans le temps ; camion aux 3/4 bas de la zone visible, cap en haut.
//
// Cadrage : les UI GPS du jeu n'affichent qu'une partie de l'image de carte (« bare_map ») :
//   /ui/gps.sii (la plupart des camions) : left=0.25 right=0.75 bottom=0.25 top=0.75 ;
//   écrans larges (Scania 2025, Renault T 2024…) : left=0.125 right=0.875 bottom≈0.29 top≈0.71.
// Tout ce qui doit être lu (bandeau de manœuvre, pastille du bas, camion) reste donc dans la zone sûre
// x 0.25..0.75, y 0.29..0.71 ; la carte, elle, couvre toute l'image.
//
// « Grande lisibilité » (par défaut ; roaddeck_screen.ini lisible=0 OU réglage de l'appli pour revenir au mode détaillé) :
// l'écran de cabine est petit et vu de loin. Bandeau de manœuvre et textes ≈ 2 fois plus grands (pictogramme, distance,
// consigne), carte rapprochée (× 1,6 sur voie rapide, × 1,8 ailleurs), routes et itinéraire plus épais, une seule ligne
// d'informations (distance restante · heure d'arrivée), sans les bandes « Direction » et « puis ». Tout reste dans la
// zone sûre.
//
// Format RDS1 (UTF-8, une commande par ligne, coordonnées en pixels de la texture, origine en haut à gauche,
// couleurs RRGGBBAA) :
//   RDS1 <w> <h> <n°>                         en-tête
//   F <coul>                                  remplit tout
//   P <coul> <n> x y x y ...                  polygone plein
//   L <coul> <épaisseur> <n> x y x y ...      ligne brisée (jointures et bouts arrondis)
//   C <coul> <x> <y> <rayon>                  disque
//   O <coul> <épaisseur> <x> <y> <rayon>      cercle (contour)
//   R <coul> <x> <y> <l> <h> <rayon>          rectangle arrondi plein
//   T <coul> <taille> <graisse> <aligne> <x> <y> <l> <h> <texte>   texte (graisse 4..9 ; aligne l, c ou r),
//                                             centré verticalement dans la boîte ; le texte va jusqu'à la fin de ligne
//   E                                         fin
// Drapeaux facultatifs après le n° de l'en-tête : MX = image retournée gauche-droite, MY = haut-bas, par la DLL
// (écran de véhicule de mod dont le modèle affiche la texture retournée, voir MIRROR_SCREENS). Une DLL plus
// ancienne les ignore.

// Véhicules de mods dont l'écran GPS montre la texture retournée : « marque|modèle » de la télémétrie -> drapeaux
// (relevé en jeu 08/12 : lettres à l'envers mais dans l'ordre = retournement haut-bas ; Polo : 10/12).
// Ce ne sont que des valeurs de départ : pour tout autre véhicule, le joueur retourne l'écran depuis l'appli
// (Réglages, « Écran GPS en jeu à l'envers ? », POST /api/ingame/view {flip}), choix retenu par véhicule.
const MIRROR_SCREENS = new Map([['Land Rover|Range Rover', 'MY'], ['Mercedes Sprinter|2022-2024', 'MY'], ['Volkswagen|Polo', 'MY']]);
// Ordre des choix du bouton de l'appli : normal, haut-bas (le cas courant), gauche-droite, les deux (= demi-tour)
const FLIPS = ['', 'MY', 'MX', 'MX MY'];
const normFlip = (f) => { const s = String(f || '').toUpperCase(); return [s.includes('MX') && 'MX', s.includes('MY') && 'MY'].filter(Boolean).join(' '); };
// « marque|modèle » du véhicule de la télémétrie ('' sans véhicule)
const vehicleKey = (t) => { const b = String((t && t.brand) || '').trim(), n = String((t && t.name) || '').trim(); return b || n ? `${b}|${n}` : ''; };
// Drapeaux de l'écran de ce véhicule : choix de l'appli (même « normal », qui annule la liste), sinon MIRROR_SCREENS
function screenFlip(key, overrides) {
  if (!key) return '';
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)) return normFlip(overrides[key]);
  return MIRROR_SCREENS.get(key) || '';
}

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const { MAP_DIR } = require('./mapdata'); // data/map (ROADDECK_MAP_DIR : tests)
const RG = require('../web/routegeom'); // géométrie de l'itinéraire, partagée avec l'appli
const MS = require('../web/mapstyle');  // style de la carte v2 (thèmes, chaussées, étiquettes), partagé avec l'appli
const vtcscreen = require('./vtcscreen'); // surimpression RoadDeck VTC (course en cours, demande entrante)
const UI = require('./cabin-ui');         // palettes jour / nuit et primitives des écrans de la cabine

// Palette de l'interface (web/styles.css) ; les couleurs de la carte viennent du thème jour / nuit (web/mapstyle.js)
const COL = {
  bg: '111316ff',
  route: 'ff8a1eff',
  routeCase: '140a03f0',
  guide: '0c6e4aff',     // --guide
  guide2: '085a3cff',    // --guide-2
  guide3: '064a31ff',    // --guide-3
  offBanner: '3a3f47ff',
  arrived: '0f7a52ff',
  glass: '14171be0',     // --glass
  hair: 'ffffff1f',
  text: 'ffffffff',
  text2: 'a4acb7ff',     // --text-2
  dirText: 'e4f6eeff',
  accent: 'ff8a1eff',
  truck: 'ff7a00ff',
  dest: 'ff453aff',
  danger: 'ff453aff',
};
const EDGE = 1.15;      // liseré sombre de chaque côté (px)

const SAFE = { x0: 0.25, x1: 0.75, y0: 0.29, y1: 0.71 };   // zone visible sur tous les écrans GPS connus
const TRUCK_Y = 0.625;                                      // camion : aux 3/4 bas de la zone sûre (anticipation)
const FOLLOW_M = 2000;  // au-delà, le bandeau affiche « Suivez la route » (comme l'appli)
// Grande lisibilité : facteurs de rapprochement de la carte, position du camion
// bannerH, barH : hauteurs du bandeau de manœuvre et du bandeau d'informations (px d'une texture de 1024)
const BIG = { zoomFast: 1.6, zoom: 1.8, truckY: 0.615, bannerH: 144, barH: 86 };
// Paliers du zoom choisi dans l'appli : m/px d'une texture de 1024 (zone sûre de 512 px : de ≈ 180 m à ≈ 2 km de
// large ; au-delà la scène dépasserait 300 Ko), un rapport √2 entre deux paliers
const ZOOM_LEVELS = [0.35, 0.5, 0.7, 1, 1.4, 2, 2.8, 4];
const NORTH_Y = 0.55;   // nord en haut : camion au milieu de la zone libre (entre bandeau et ligne d'informations)

// Palier voisin de l'échelle cur (m/px) : dir < 0 rapproche (zoom +), dir > 0 éloigne (zoom −)
function stepZoom(cur, dir) {
  const c = Number.isFinite(cur) && cur > 0 ? cur : 1;
  let i = 0;
  for (let j = 1; j < ZOOM_LEVELS.length; j++) if (Math.abs(Math.log(ZOOM_LEVELS[j] / c)) < Math.abs(Math.log(ZOOM_LEVELS[i] / c))) i = j;
  // depuis une échelle automatique entre deux paliers : le premier pas va au palier dans le bon sens
  if (dir < 0 && ZOOM_LEVELS[i] < c * 0.98) return ZOOM_LEVELS[i];
  if (dir > 0 && ZOOM_LEVELS[i] > c * 1.02) return ZOOM_LEVELS[i];
  return ZOOM_LEVELS[clamp(i + Math.sign(dir), 0, ZOOM_LEVELS.length - 1)];
}

const f1 = (v) => (Math.round(v * 10) / 10).toString();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function fmtDist(m) {
  if (!Number.isFinite(m)) return '';
  if (m < 1000) return `${m < 100 ? Math.max(0, Math.round(m / 10) * 10) : Math.round(m / 50) * 50} m`;
  if (m < 10000) return `${(Math.round(m / 100) / 10).toFixed(1).replace('.', ',')} km`;
  return `${Math.round(m / 1000)} km`;
}
// heure du jeu (minutes depuis lundi 0 h) -> « 14:05 »
function hhmm(min) {
  const m = Math.floor(min) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
function fmtTime(s) {
  if (!Number.isFinite(s)) return '';
  const min = Math.round(s / 60);
  if (min < 60) return `${Math.max(1, min)} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}
// Texte libre sur une ligne (pas de retour à la ligne possible dans RDS1)
const oneLine = (t) => String(t || '').replace(/[\r\n]+/g, ' ').trim();
const lowerFirst = (t) => (t ? t[0].toLowerCase() + t.slice(1) : t);
// largeur approximative d'un texte en Inter (pour dimensionner les pastilles)
const textW = (t, size) => String(t).length * size * 0.57;
// taille de police (de max à min) pour que le texte tienne dans la largeur w (au-delà : points de suspension de la DLL)
const fitSize = (t, max, min, w) => clamp(w / Math.max(1, String(t).length * 0.57), min, max);
const flat = (pts) => pts.map((p) => `${f1(p[0])} ${f1(p[1])}`).join(' ');
// couleur CSS du style de carte (#rrggbb, rgba(r,g,b,a)) -> RRGGBBAA de RDS1
const colCache = new Map();
function rdsCol(c) {
  let v = colCache.get(c);
  if (v) return v;
  const h2 = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');
  if (/^#[0-9a-f]{6}$/i.test(c)) v = c.slice(1).toLowerCase() + 'ff';
  else {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    const q = m ? m[1].split(',').map(Number) : [255, 0, 255, 1];
    v = h2(q[0]) + h2(q[1]) + h2(q[2]) + h2((q[3] == null ? 1 : q[3]) * 255);
  }
  colCache.set(c, v);
  return v;
}
// Pictogramme d'un lieu utile (web/mapstyle.js POI) en commandes RDS1, centré en (x, y), case de 20 x k px
function poiCmds(kind, x, y, k, th) {
  const g = MS.POI[kind];
  const o = [`R ${rdsCol(th.poiLine)} ${f1(x - 10.5 * k)} ${f1(y - 10.5 * k)} ${f1(21 * k)} ${f1(21 * k)} ${f1(5.5 * k)}`, `R ${rdsCol(g.bg)} ${f1(x - 9.5 * k)} ${f1(y - 9.5 * k)} ${f1(19 * k)} ${f1(19 * k)} ${f1(5 * k)}`];
  for (const e of g.g) {
    const col = e.fg === 'bg' ? rdsCol(g.bg) : 'ffffffff';
    if (e.r) o.push(`R ${col} ${f1(x + e.r[0] * k)} ${f1(y + e.r[1] * k)} ${f1(e.r[2] * k)} ${f1(e.r[3] * k)} ${f1(e.r[4] * k)}`);
    else if (e.c) o.push(`C ${col} ${f1(x + e.c[0] * k)} ${f1(y + e.c[1] * k)} ${f1(e.c[2] * k)}`);
    else if (e.p) o.push(`P ${col} ${e.p.length / 2} ${e.p.map((v, i) => f1((i % 2 ? y : x) + v * k)).join(' ')}`);
    else if (e.t) o.push(`T ${col} ${f1(13 * k)} 9 c ${f1(x - 9.5 * k)} ${f1(y - 9.5 * k)} ${f1(19 * k)} ${f1(19 * k)} ${e.t}`);
  }
  return o;
}
// une ligne brisée (coordonnées écran en texte) touche-t-elle l'image (marge m) ?
function onScreen(c, m, W, H) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < c.length; i += 2) { const x = +c[i], y = +c[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 >= -m && y1 >= -m && x0 <= W + m && y0 <= H + m;
}

// Circulation à gauche : Royaume-Uni (Calais exclu, Islande exclue)
const leftHand = (x, z) => x < -31000 && z < -6500 && z > -80000;

// ------------------------------------------------------------------ géométrie

// Douglas-Peucker sur une liste de points écran [[x, y], ...]
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L;
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// distance d'un point au contour d'un polygone [x, z, ...]
function distToRing(x, z, p) {
  let best = Infinity;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = p[2 * j], az = p[2 * j + 1], bx = p[2 * i], bz = p[2 * i + 1];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
    const t = L2 ? clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1) : 0;
    const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (d < best) best = d;
  }
  return best;
}

// Cercle ajusté (moindres carrés, méthode de Kåsa) sur des points [x, z, ...] ; null si dégénéré
function fitCircle(p) {
  const n = p.length / 2;
  if (n < 6) return null;
  let mx = 0, mz = 0;
  for (let i = 0; i < p.length; i += 2) { mx += p[i]; mz += p[i + 1]; }
  mx /= n; mz /= n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (let i = 0; i < p.length; i += 2) {
    const u = p[i] - mx, v = p[i + 1] - mz;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const b1 = (suuu + suvv) / 2, b2 = (svvv + svuu) / 2;
  const uc = (b1 * svv - b2 * suv) / det, vc = (suu * b2 - suv * b1) / det;
  return { x: mx + uc, z: mz + vc, r: Math.sqrt(uc * uc + vc * vc + (suu + svv) / n) };
}

// ------------------------------------------------------------------ tuiles RDT1

function parseRdt(buf) {
  const out = [];
  if (buf.length < 8 || buf.toString('latin1', 0, 4) !== 'RDT1') return out;
  const n = buf.readUInt32LE(4);
  let o = 8;
  for (let i = 0; i < n && o + 28 <= buf.length; i++) {
    const type = buf[o], cls = buf[o + 1], w = buf[o + 2] / 4, z = buf[o + 3];
    const np = buf.readUInt32LE(o + 4);
    const bb = [buf.readFloatLE(o + 12), buf.readFloatLE(o + 16), buf.readFloatLE(o + 20), buf.readFloatLE(o + 24)];
    o += 28;
    if (o + np * 8 > buf.length) break;
    const pts = new Float32Array(np * 2);
    for (let k = 0; k < np * 2; k++) pts[k] = buf.readFloatLE(o + k * 4);
    o += np * 8;
    // octet 2 : largeur × 4 (routes) ; chaussée de prefab : classe de la route qui y arrive (build-map.js, 0 : inconnue)
    out.push(type === 2 ? { type, cls, w: 0, tileRc: w * 4, z, bb, pts } : { type, cls, w, z, bb, pts });
  }
  return out;
}

// Cache des tuiles d'un monde. dirs : dossiers essayés dans l'ordre (carte v2 « vt », sinon « tiles ») ; parse :
// lecteur des tuiles (parseRdt : RDT1 brut, pour les anneaux des ronds-points ; MS.parse : RDT2 ou RDT1 pour le dessin)
class TileCache {
  constructor(max = 64, dirs = ['tiles'], parse = parseRdt) { this.max = max; this.dirs = dirs; this.parse = parse; this.map = new Map(); this.index = new Map(); this.dir = new Map(); }

  _index(world) {
    if (!this.index.has(world)) {
      let lods = [];
      for (const d of this.dirs) {
        try {
          const j = JSON.parse(fs.readFileSync(path.join(MAP_DIR, world, d, 'index.json'), 'utf8'));
          lods = j.lods.map((l) => ({ cell: l.cell, tiles: new Set(l.tiles) }));
          this.dir.set(world, d);
          break;
        } catch {}
      }
      this.index.set(world, lods);
    }
    return this.index.get(world);
  }

  // carte régénérée : tout relire
  reset() { this.map.clear(); this.index.clear(); this.dir.clear(); }

  cell(world, lod) { const l = this._index(world)[lod]; return l ? l.cell : 0; }

  get(world, lod, cx, cz) {
    const lods = this._index(world);
    const k = `${cx}_${cz}`;
    if (!lods[lod] || !lods[lod].tiles.has(k)) return null;
    const key = `${world}/${lod}/${k}`;
    let feats = this.map.get(key);
    if (feats) { this.map.delete(key); this.map.set(key, feats); return feats; }
    try {
      feats = this.parse(zlib.gunzipSync(fs.readFileSync(path.join(MAP_DIR, world, this.dir.get(world), String(lod), `${k}.bin.gz`))));
      if (this.parse !== parseRdt) for (const f of feats) { const p = f.pts; f.key = `${f.type}|${f.cls}|${p.length}|${p[0]}|${p[1]}|${p[p.length - 1]}|${f.parts.length}`; }
    } catch { feats = []; }
    this.map.set(key, feats);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return feats;
  }
}


// ------------------------------------------------------------------ pictogrammes de manœuvre
// Mêmes dessins que l'appli (web/app.js, manSvg) : repère 48 x 48, trait blanc sur le vert du bandeau.

// Chemin simple « M x y V y H x L x y Q cx cy x y A r r 0 0 s x y » -> liste de points (courbes aplaties)
function svgPath(d) {
  const t = d.match(/[MVHLQA]|-?[\d.]+/g);
  const pts = [];
  let x = 0, y = 0, i = 0;
  const num = () => +t[i++];
  while (i < t.length) {
    const c = t[i++];
    if (c === 'M' || c === 'L') { x = num(); y = num(); pts.push([x, y]); }
    else if (c === 'V') { y = num(); pts.push([x, y]); }
    else if (c === 'H') { x = num(); pts.push([x, y]); }
    else if (c === 'Q') {
      const cx = num(), cy = num(), ex = num(), ey = num();
      for (let k = 1; k <= 10; k++) { const u = k / 10, v = 1 - u; pts.push([v * v * x + 2 * v * u * cx + u * u * ex, v * v * y + 2 * v * u * cy + u * u * ey]); }
      x = ex; y = ey;
    } else if (c === 'A') { // demi-cercle uniquement (demi-tour)
      const r = num(); num(); num(); num(); const sweep = num(); const ex = num(), ey = num();
      const mx = (x + ex) / 2, my = (y + ey) / 2;
      const a0 = Math.atan2(y - my, x - mx);
      for (let k = 1; k <= 14; k++) { const a = a0 + (sweep ? 1 : -1) * Math.PI * (k / 14); pts.push([mx + r * Math.cos(a), my + r * Math.sin(a)]); }
      x = ex; y = ey;
    }
  }
  return pts;
}

// Pictogramme dans la boîte (x, y, s) : liste de commandes RDS1
function maneuverIcon(m, x, y, s, col = 'ffffffff', bg = COL.guide) {
  const out = [];
  if (!m) return out;
  const t = m.type || 'straight';
  const left = /left/.test(t);
  const sc = s / 48;
  const P = (u, v) => [x + (left ? 48 - u : u) * sc, y + v * sc];
  const alpha = (op) => col.slice(0, 6) + Math.round(op * 255).toString(16).padStart(2, '0');
  const line = (d, w = 6, op = 1) => { const p = svgPath(d).map(([u, v]) => P(u, v)); out.push(`L ${op < 1 ? alpha(op) : col} ${f1(w * sc)} ${p.length} ${flat(p)}`); };
  const head = (hx, hy, dx, dy) => {
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    const px = -dy, py = dx;
    out.push(`P ${col} 3 ${flat([P(hx + dx * 7, hy + dy * 7), P(hx + px * 7.5, hy + py * 7.5), P(hx - px * 7.5, hy - py * 7.5)])}`);
  };
  switch (t.replace(/left|right/, 'R')) {
    case 'R': line('M18 42 V27 Q18 17 28 17 H33'); head(33, 17, 1, 0); break;
    case 'slight-R': line('M19 42 V28 L31 16'); head(31, 16, 1, -1); break;
    case 'sharp-R': line('M16 42 V14 L31 29'); head(31, 29, 1, 1); break;
    case 'keep-R': line('M19 42 V30', 5.5); line('M19 30 V9', 4, 0.35); line('M19 30 Q19 23 29 17 V14'); head(29, 13, 0, -1); break;
    case 'uturn': line('M31 42 V20 A8.5 8.5 0 0 0 14 20 V29'); head(14, 29, 0, 1); break;
    case 'roundabout': {
      // même dessin que l'appli (manSvg) : tout tient dans le carré 48 × 48 avec 3 unités de marge
      const C = 24, CY = 22, R = 9.5, RT = 19, HL = 7, HW = 6;
      let deg = m.angle || 0;
      if (Math.abs(deg) >= 178) deg = -135;
      deg = clamp(deg, -135, 135);
      const a = (deg * Math.PI) / 180, sx = Math.sin(a), sy = -Math.cos(a);
      const Q = (u, v) => [x + u * sc, y + v * sc];
      out.push(`O ${alpha(0.38)} ${f1(3.5 * sc)} ${f1(x + C * sc)} ${f1(y + CY * sc)} ${f1(R * sc)}`);
      out.push(`L ${col} ${f1(6 * sc)} 2 ${flat([Q(C, 42), Q(C, CY + R)])}`);
      // trajet parcouru sur l'anneau (sens antihoraire à l'écran), prolongé par la sortie
      const arc = [];
      const travel = 180 - deg, nSeg = Math.max(2, Math.ceil(travel / 10));
      for (let k = 0; k <= nSeg; k++) { const t = ((180 - (travel * k) / nSeg) * Math.PI) / 180; arc.push(Q(C + Math.sin(t) * R, CY - Math.cos(t) * R)); }
      arc.push(Q(C + sx * (RT - HL + 0.5), CY + sy * (RT - HL + 0.5)));
      out.push(`L ${col} ${f1(4.5 * sc)} ${arc.length} ${flat(arc)}`);
      const bx = C + sx * (RT - HL), by = CY + sy * (RT - HL);
      out.push(`P ${col} 3 ${flat([Q(C + sx * RT, CY + sy * RT), Q(bx - sy * HW, by + sx * HW), Q(bx + sy * HW, by - sx * HW)])}`);
      if (m.exit) {
        const t = String(m.exit).slice(0, 2), fs = t.length > 1 ? 9 : 11.5;
        out.push(`T ${col} ${f1(fs * 1.12 * sc)} 8 c ${f1(x + (C - 7) * sc)} ${f1(y + (CY - 7) * sc)} ${f1(14 * sc)} ${f1(14 * sc)} ${t}`);
      }
      break;
    }
    case 'arrive': {
      // épingle : goutte pleine et point de la couleur du bandeau
      const pin = [];
      for (let k = 0; k <= 12; k++) { const u = k / 12, v = 1 - u; pin.push([v * v * v * 24 + 3 * v * v * u * 13 + 3 * v * u * u * 13 + u * u * u * 13, v * v * v * 43 + 3 * v * v * u * 32.5 + 3 * v * u * u * 30 + u * u * u * 24]); }
      for (let k = 1; k < 24; k++) { const a = Math.PI + (Math.PI * k) / 24; pin.push([24 + 11 * Math.cos(a), 24 + 11 * Math.sin(a)]); }
      for (let k = 0; k <= 12; k++) { const u = k / 12, v = 1 - u; pin.push([v * v * v * 35 + 3 * v * v * u * 35 + 3 * v * u * u * 35 + u * u * u * 24, v * v * v * 24 + 3 * v * v * u * 30 + 3 * v * u * u * 32.5 + u * u * u * 43]); }
      out.push(`P ${col} ${pin.length} ${flat(pin.map(([u, v]) => [x + u * sc, y + v * sc]))}`);
      out.push(`C ${bg} ${f1(x + 24 * sc)} ${f1(y + 23.5 * sc)} ${f1(4.2 * sc)}`);
      break;
    }
    default: line('M24 42 V12'); head(24, 12, 0, -1);
  }
  return out;
}

// ------------------------------------------------------------------ scène

// Luminosité de l'écran de la cabine : la dalle du mod est réglée assez haut (SCREEN_LEVEL de mod-hud) pour rester lisible
// en plein jour, quand l'œil du jeu s'adapte à l'extérieur ; de nuit, les couleurs sont atténuées ici pour éviter
// l'éblouissement (bloom). Facteurs réglables : ROADDECK_CAB_DAY / ROADDECK_CAB_NIGHT, ou prefs ingameBright (0,3 à 1,5).
const CAB_DAY = Number.isFinite(+process.env.ROADDECK_CAB_DAY) && +process.env.ROADDECK_CAB_DAY > 0 ? +process.env.ROADDECK_CAB_DAY : 1;
const CAB_NIGHT = Number.isFinite(+process.env.ROADDECK_CAB_NIGHT) && +process.env.ROADDECK_CAB_NIGHT > 0 ? +process.env.ROADDECK_CAB_NIGHT : 1;   // 07/12 : le mod gère jour/nuit (eut2.display, luminance en nits) ; était 0,42 avec eut2.unlit.tex
// Multiplie la couleur (2e jeton, RRGGBBAA) de chaque commande RDS1 ; l'alpha et le reste de la ligne sont inchangés.
function dimScene(body, f) {
  if (!(f > 0) || Math.abs(f - 1) < 0.01) return body;
  return body.split('\n').map((line) => {
    const m = /^([A-Z]) ([0-9a-fA-F]{8})(?= |$)/.exec(line);
    if (!m) return line;
    const c = m[2];
    const ch = (i) => Math.max(0, Math.min(255, Math.round(parseInt(c.slice(i, i + 2), 16) * f))).toString(16).padStart(2, '0');
    return `${m[1]} ${ch(0)}${ch(2)}${ch(4)}${c.slice(6)}${line.slice(m[0].length)}`;
  }).join('\n');
}

class InGame {
  /**
   * @param {object} o
   * @param {import('./mapdata').MapData} o.mapdata
   * @param {object} o.guidance  instance de Guidance (lecture seule : route, snapshot(), dest, router)
   * @param {() => object|null} o.state  état normalisé du camion (normalize() de index.js)
   * @param {() => object} [o.prefs]  réglages de l'appli : { big } (« Grande lisibilité », vrai par défaut),
   *   { zoom } (m/px fixe choisi avec les boutons, null = automatique), { north } (nord en haut, faux par défaut),
   *   { hud } (HUD vitesse du pare-brise affiché, vrai par défaut)
   * @param {() => object|null} [o.vtc]  vue RoadDeck VTC (Vtc.view() de server/vtc.js) : surimpression de la course
   */
  constructor({ mapdata, guidance, state, prefs, vtc, flips }) {
    this.mapdata = mapdata;
    this.vtc = vtc || null;
    this.guidance = guidance;
    this.state = state;
    this.prefs = prefs || (() => ({}));
    this.flips = flips || (() => null);   // choix de l'appli par véhicule ({ "marque|modèle": "MY" ... }, data/settings.json)
    this.lisible = true;       // réglage lisible= de roaddeck_screen.ini (?lisible=, 1 si absent : anciennes DLL)
    this.tiles = new TileCache();                         // RDT1 (anneaux des ronds-points)
    this.vt = new TileCache(48, ['vt', 'tiles'], MS.parse); // dessin de la carte (v2, sinon ancienne carte)
    this.lblPrev = new Set();  // étiquettes affichées à la scène précédente (stabilité)
    this.mapVer = null;
    this.mpp = 0;              // mètres par pixel d'une texture de 1024 de large (lissé dans le temps)
    this.lastT = 0;
    this.roadCls = 4;          // classe de la route sous le camion (dernière connue)
    this.zoom = 1;             // réglage de l'utilisateur (?zoom=, roaddeck_screen.ini)
    this.ring = new Map();     // rayon d'anneau des ronds-points déjà vus
    this.seq = 0;
    this.requests = 0;
    this.hudRequests = 0;      // GET /ingame/hud.txt (DLL sans écran GPS RoadDeck chargé)
    this.lastAt = 0;
    this.lastMs = 0;
    this.lastBytes = 0;
    this.lastClient = '';
    // l'itinéraire envoyé à l'appli porte les anneaux des ronds-points (même tracé que l'écran en jeu)
    if (guidance) guidance.decorate = (m, r) => { m.rings = this.routeRings(r); };
  }

  // thème des écrans de la cabine ('jour' | 'nuit'), comme la carte : réglage de l'appli, sinon heure du jeu
  // (aussi celui du téléphone, /ingame/phone.txt)
  themeNow() {
    const st = this.state() || null;
    return MS.pickTheme((this.prefs() || {}).mapTheme, st ? +st.gameTime : NaN).id;
  }

  // facteur de luminosité selon le thème de la cabine (choisi dans scene() : this.themeId)
  brightness() {
    const pref = +((this.prefs && this.prefs()) || {}).ingameBright;
    const k = Number.isFinite(pref) && pref > 0 ? Math.max(0.3, Math.min(1.5, pref)) : 1;
    const st = this.state() || null;
    const th = MS.pickTheme((this.prefs() || {}).mapTheme, st ? +st.gameTime : NaN);
    return Math.min(1, (th.id === 'jour' ? CAB_DAY : CAB_NIGHT) * k);
  }

  // L'écran du véhicule affiche-t-il la texture en miroir ? (marque|modèle de la télémétrie, voir MIRROR_SCREENS)
  // Le choix fait dans l'appli pour ce véhicule l'emporte sur la liste MIRROR_SCREENS.
  mirrored() {
    return screenFlip(vehicleKey((this.state() || {}).truck), this.flips());
  }

  handle(pathname, u, req, res) {
    if (pathname === '/ingame/scene.txt') {
      const w = clamp(Math.round(+u.searchParams.get('w') || 1024), 64, 4096);
      const h = clamp(Math.round(+u.searchParams.get('h') || 1012), 64, 4096);
      const z = +u.searchParams.get('zoom');
      if (Number.isFinite(z) && z > 0) this.zoom = clamp(z, 0.5, 2.5);
      const li = u.searchParams.get('lisible');
      this.lisible = li == null || li === '' || li !== '0';
      const t0 = process.hrtime.bigint();
      let body;
      try { body = dimScene(this.scene(w, h), this.brightness()); } catch (e) { body = this.errorScene(w, h, e); }
      const flags = this.mirrored();
      if (flags) body = body.replace(/^(RDS1 [^\n]*)/, `$1 ${flags}`);
      this.requests++;
      this.lastAt = Date.now();
      this.lastMs = Number(process.hrtime.bigint() - t0) / 1e6;
      this.lastBytes = Buffer.byteLength(body);
      this.lastClient = String(req.headers['user-agent'] || '');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-RoadDeck-Hud': this.hud ? '1' : '0' });
      res.end(body);
      return true;
    }
    if (pathname === '/ingame/hud.txt') {
      this.hudRequests++;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-RoadDeck-Hud': this.hud ? '1' : '0' });
      res.end(`RDH1 ${this.hud ? 1 : 0}\n`);
      return true;
    }
    if (pathname === '/ingame/info') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        requests: this.requests, lastMsAgo: this.lastAt ? Date.now() - this.lastAt : null,
        lastBuildMs: Math.round(this.lastMs * 10) / 10, lastBytes: this.lastBytes, client: this.lastClient,
        mpp: Math.round(this.mpp * 100) / 100, zoom: this.zoom, view: this.view, hud: this.hud, hudRequests: this.hudRequests, lisible: this.lisible, big: this.big, roadCls: this.roadCls, world: this.mapdata && this.mapdata.world,
      }));
      return true;
    }
    return false;
  }

  errorScene(w, h, e) {
    const out = [`RDS1 ${w} ${h} ${++this.seq}`, `F ${COL.bg}`];
    out.push(`T ${COL.text2} ${f1(h * 0.03)} 5 c ${f1(w * 0.25)} ${f1(h * 0.45)} ${f1(w * 0.5)} ${f1(h * 0.1)} Erreur RoadDeck : ${oneLine(e && e.message).slice(0, 80)}`);
    out.push('E');
    return out.join('\n') + '\n';
  }

  // « Grande lisibilité » active : réglage de l'ini (transmis par la DLL) ET réglage de l'appli
  get big() { return this.lisible && (this.prefs() || {}).big !== false; }
  // HUD vitesse du pare-brise (mod RoadDeck HUD) : affiché sauf si l'appli l'a masqué
  get hud() { return (this.prefs() || {}).hud !== false; }
  // vue choisie dans l'appli : { zoom: m/px fixe ou null (automatique), north: nord en haut }
  get view() {
    const p = this.prefs() || {};
    const z = +p.zoom;
    return { zoom: Number.isFinite(z) && z > 0 ? clamp(z, ZOOM_LEVELS[0], ZOOM_LEVELS[ZOOM_LEVELS.length - 1]) : null, north: p.north === true };
  }

  // Échelle cible (m/px, texture de 1024) : vitesse + classe de route, rapprochée avant une manœuvre en ville.
  // big : { avail } = px libres entre le camion et le bas du bandeau (grande lisibilité)
  _targetMpp(spd, man, manDist, big) {
    const fast = this.roadCls <= 2;
    let t = 0.95 + Math.max(0, spd - 20) * 0.021;            // 30 km/h ≈ 1,15 ; 50 ≈ 1,6 ; 90 ≈ 2,4
    t *= fast ? 1.05 : this.roadCls >= 4 ? 0.9 : 1;
    t = clamp(t, 0.95, fast ? 2.8 : 2.2);
    if (man && man.type !== 'arrive' && manDist < 600) {
      // la manœuvre et ~80 m au-delà restent visibles entre le camion et le bandeau
      const need = (manDist + 90) / 215;
      t = Math.min(t, clamp(need, fast ? 1.5 : 0.95, 3));
    }
    if (big) {
      // carte rapprochée, mais jamais au point de sortir la prochaine manœuvre (et ~45 m au-delà : anneau d'un
      // rond-point, rue à prendre) de la vue
      let tb = t / (fast ? BIG.zoomFast : BIG.zoom);
      if (man && man.type !== 'arrive' && manDist < 600) tb = Math.max(tb, Math.min(t, (manDist + 45) / big.avail));
      t = tb;
    }
    return t * this.zoom;
  }

  // Anneaux des ronds-points « en étoile » de l'itinéraire (la trajectoire du graphe passe par le centre) :
  // [{ sIn, sOut, x, z, r, lh }], redessinés autour de l'anneau par web/routegeom.js (applyRings), ici comme dans
  // l'appli (envoyés avec l'itinéraire : Guidance.routeMessage). Calculés une fois par itinéraire.
  routeRings(route) {
    if (!route) return [];
    if (this.ringsOf && this.ringsOf.route === route) return this.ringsOf.rings;
    const rings = [];
    const g = this.guidance, router = g && g.router;
    const world = this.mapdata && this.mapdata.available ? this.mapdata.world : null;
    if (router && router.roundPrefabs && typeof router._center === 'function') {
      const pts = route.pts, cum = route.cum;
      for (const m of route.maneuvers || []) {
        if (m.type !== 'roundabout' || !m.dbg) continue;
        const { sIn, sOut, prefabs } = m.dbg;
        const pf = (prefabs || []).find((q) => router.roundPrefabs.has(q));
        if (pf == null) continue;
        let c0;
        try { c0 = router._center(pf); } catch { continue; }
        if (!c0 || (!c0.x && !c0.z)) continue;
        let ia = 0;
        while (ia + 1 < cum.length && cum[ia] < sIn - 1) ia++;
        const Rin = Math.hypot(pts[2 * ia] - c0.x, pts[2 * ia + 1] - c0.z);
        if (Rin < 6 || Rin > 120) continue;
        // anneau : cercle ajusté sur les sommets de la chaussée du prefab (le centre du graphe, moyenne des nœuds,
        // est décalé du côté des branches), rayon = médiane des distances ; à défaut 60 % de l'entrée
        let ring = this.ring.get(pf);
        if (!ring) {
          const vx = [];
          const cell = world ? this.tiles.cell(world, 0) : 0;
          if (cell) {
            const seen = new Set();
            for (let gx = Math.floor((c0.x - Rin) / cell); gx <= Math.floor((c0.x + Rin) / cell); gx++) {
              for (let gz = Math.floor((c0.z - Rin) / cell); gz <= Math.floor((c0.z + Rin) / cell); gz++) {
                for (const f of this.tiles.get(world, 0, gx, gz) || []) {
                  if (seen.has(f) || f.type !== 2 || f.cls !== 0 || f.bb[0] > c0.x + Rin || f.bb[2] < c0.x - Rin || f.bb[1] > c0.z + Rin || f.bb[3] < c0.z - Rin) continue;
                  seen.add(f);
                  for (let i = 0; i < f.pts.length; i += 2) if (Math.hypot(f.pts[i] - c0.x, f.pts[i + 1] - c0.z) < Rin * 0.9) vx.push(f.pts[i], f.pts[i + 1]);
                }
              }
            }
          }
          ring = { x: c0.x, z: c0.z, r: Rin * 0.6 };
          const fit = fitCircle(vx);
          if (fit && Math.hypot(fit.x - c0.x, fit.z - c0.z) < Rin * 0.6 && fit.r > Rin * 0.2 && fit.r < Rin) {
            const d = [];
            for (let i = 0; i < vx.length; i += 2) { const q = Math.hypot(vx[i] - fit.x, vx[i + 1] - fit.z); if (q > fit.r * 0.4 && q < fit.r * 1.6) d.push(q); }
            d.sort((p, q) => p - q);
            ring = { x: fit.x, z: fit.z, r: d.length ? d[d.length >> 1] : fit.r };
            this.ring.set(pf, ring);
            if (this.ring.size > 200) this.ring.delete(this.ring.keys().next().value);
          }
        }
        const r1 = (v) => Math.round(v * 10) / 10;
        rings.push({ sIn: r1(sIn), sOut: r1(sOut), x: r1(ring.x), z: r1(ring.z), r: r1(ring.r), lh: leftHand(ring.x, ring.z) ? 1 : 0 });
      }
    }
    this.ringsOf = { route, rings };
    return rings;
  }

  scene(W, H) {
    const st = this.state() || null;
    // thème jour / nuit de la carte selon l'heure du jeu (comme l'appli)
    const th = MS.cabinTheme(MS.pickTheme((this.prefs() || {}).mapTheme, st ? +st.gameTime : NaN));
    this.themeId = th.id;
    const pal = UI.pal(th.id);           // interface (bandeau d'informations, carte VTC) du même thème que la carte
    const out = [`RDS1 ${W} ${H} ${++this.seq}`, `F ${rdsCol(th.bg)}`];
    const S = { x0: W * SAFE.x0, x1: W * SAFE.x1, y0: H * SAFE.y0, y1: H * SAFE.y1 };
    const k = W / 1024;                  // tailles exprimées pour une texture de 1024 px de large
    const big = this.big;
    const B = big ? 1.4 : 1;             // épaississement des repères (camion, point de manœuvre, épingle)
    const BR = big ? 1.75 : 1;           // épaississement de l'itinéraire (très visible en grande lisibilité)
    const view = this.view;

    const pos = st && st.pos;
    if (!pos || (!pos.x && !pos.z)) {
      out.push(`T ${pal.tx} ${f1((big ? 72 : 46) * k)} 8 c ${f1(S.x0)} ${f1(H * (big ? 0.39 : 0.42))} ${f1(S.x1 - S.x0)} ${f1((big ? 90 : 60) * k)} RoadDeck`);
      if (big) out.push(`T ${pal.tx2} ${f1(34 * k)} 6 c ${f1(S.x0)} ${f1(H * 0.5)} ${f1(S.x1 - S.x0)} ${f1(48 * k)} En attente du camion`);
      else out.push(`T ${pal.tx2} ${f1(26 * k)} 6 c ${f1(S.x0)} ${f1(H * 0.5)} ${f1(S.x1 - S.x0)} ${f1(40 * k)} En attente de la position du camion`);
      out.push('E');
      return out.join('\n') + '\n';
    }

    // --- guidage
    const g = this.guidance;
    const snap = g && g.active && g.route ? g.snapshot() : null;
    const route = snap ? g.route : null;
    let man = null, manDist = Infinity;
    if (route && route.maneuvers && route.maneuvers.length) {
      man = route.maneuvers[clamp(snap.ni, 0, route.maneuvers.length - 1)];
      manDist = Math.max(0, man.s - snap.s);
    }

    // --- mise en page (grande lisibilité : bandeau de manœuvre en haut, bandeau d'informations en bas de la zone sûre
    // (vitesse, limitation, distance restante, heure d'arrivée), camion juste au-dessus)
    const pad = (big ? 6 : 8) * k;
    const bannerH = big ? BIG.bannerH * k : 0;
    // RoadDeck VTC : bandeau « course » en bas de la zone sûre (à la place du bandeau d'informations), ou carte au centre
    let vo = null;
    if (this.vtc) {
      try { vo = vtcscreen.cabinOverlay(this.vtc(), { W, H, S, big, theme: th.id, gameTime: +st.gameTime, timeScale: st.timeScale }); } catch { vo = null; }
    }
    const vtcCard = !!(vo && vo.card);
    const barTop = big ? S.y1 - pad - BIG.barH * k : Infinity;          // haut du bandeau d'informations
    const truckR = 15.5 * (big ? 1.75 : 1.3) * k;
    let truckY = view.north ? NORTH_Y : big ? BIG.truckY : TRUCK_Y;
    if (big) truckY = Math.min(truckY, (barTop - 14 * k - truckR) / H);
    if (vtcCard) truckY = Math.min(truckY, (vo.cardTop - (big ? 14 * k + truckR : 26 * k)) / H);

    // --- échelle (lissée dans le temps : ~1,5 s)
    const spd = Math.abs(st.speedKmh || 0);
    // zoom choisi dans l'appli : échelle fixe (jamais écrasée par la vitesse ni l'approche d'une manœuvre)
    const target = view.zoom || this._targetMpp(spd, man, manDist, big ? { avail: Math.max(60, H * truckY - (S.y0 + pad + bannerH) - 20 * k) / k } : null);
    const now = Date.now();
    const dt = this.lastT ? clamp((now - this.lastT) / 1000, 0.1, 1) : 1;
    this.lastT = now;
    this.mpp = this.mpp ? this.mpp + (target - this.mpp) * (1 - Math.exp(-dt / 1.5)) : target;
    const mpp = this.mpp / k;            // mètres par pixel de CETTE texture

    // --- projection cap en haut (ou nord en haut : -z du jeu vers le haut) : camion en (cx, cy)
    const a = 2 * Math.PI * (pos.hd || 0);
    const fx = -Math.sin(a), fz = -Math.cos(a);          // avant du camion (monde)
    const rx = -fz, rz = fx;                              // droite du camion
    const [ux, uz, vx, vz] = view.north ? [1, 0, 0, -1] : [rx, rz, fx, fz];   // axes de l'écran : droite, haut
    const cx = W / 2, cy = H * truckY;
    const proj = (x, z) => {
      const dx = x - pos.x, dz = z - pos.z;
      return [cx + (dx * ux + dz * uz) / mpp, cy - (dx * vx + dz * vz) / mpp];
    };
    const radius = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy)) * mpp + 30;   // m, toute l'image
    const ptsCmd = (p, minStep, close) => {
      const o = [];
      let lx = Infinity, ly = Infinity;
      const n = p.length / 2;
      for (let i = 0; i < n; i++) {
        const [sx, sy] = proj(p[2 * i], p[2 * i + 1]);
        if (i > 0 && i < n - 1 && Math.abs(sx - lx) + Math.abs(sy - ly) < minStep) continue;
        o.push(f1(sx), f1(sy));
        lx = sx; ly = sy;
      }
      if (close && o.length >= 6) o.push(o[0], o[1]);
      return o;
    };

    // --- éléments de carte visibles (monde actif)
    const world = this.mapdata && this.mapdata.available ? this.mapdata.world : null;
    if (this.mapdata && this.mapdata.version !== this.mapVer) {
      // carte régénérée : relire les tuiles et les étiquettes
      this.mapVer = this.mapdata.version; this.vt.reset(); this.tiles.reset(); this.ring.clear(); this.lblData = null;
    }
    const feats = [], roads = [];
    if (world) {
      const lod = mpp < 3.3 ? 0 : 1;
      const cell = this.vt.cell(world, lod);
      if (cell) {
        const uniq = new Set();
        for (let gx = Math.floor((pos.x - radius) / cell); gx <= Math.floor((pos.x + radius) / cell); gx++) {
          for (let gz = Math.floor((pos.z - radius) / cell); gz <= Math.floor((pos.z + radius) / cell); gz++) {
            for (const f of this.vt.get(world, lod, gx, gz) || []) {
              if (f.bb[0] > pos.x + radius || f.bb[2] < pos.x - radius || f.bb[1] > pos.z + radius || f.bb[3] < pos.z - radius) continue;
              // éléments répétés dans plusieurs cellules : une seule fois
              if (uniq.has(f.key)) continue;
              uniq.add(f.key);
              feats.push(f);
            }
          }
        }
      }
      // classe de la route sous le camion (pour l'échelle)
      let near = Infinity, nearCls = 0;
      for (const f of feats) {
        if (f.type !== 1 || f.pts.length < 4 || f.cls > 6) continue;
        roads.push(f);
        if (f.bb[0] - 25 < pos.x && f.bb[2] + 25 > pos.x && f.bb[1] - 25 < pos.z && f.bb[3] + 25 > pos.z) {
          for (let i = 0; i + 3 < f.pts.length; i += 2) {
            const ax = f.pts[i], az = f.pts[i + 1], dx = f.pts[i + 2] - ax, dz = f.pts[i + 3] - az, L2 = dx * dx + dz * dz;
            const t = L2 ? clamp(((pos.x - ax) * dx + (pos.z - az) * dz) / L2, 0, 1) : 0;
            const d = Math.hypot(pos.x - ax - dx * t, pos.z - az - dz * t) - f.w / 2;
            if (d < near) { near = d; nearCls = f.cls; }
          }
        }
      }
      if (near < 12) this.roadCls = nearCls;
    }
    const fast = this.roadCls <= 2;
    // trait orange de l'itinéraire et chaussée grise dessous, toujours plus large (2 px de gris de chaque côté sur
    // voie rapide, 3 en ville). Sur voie rapide le trait est plus fin : la chaussée d'en face reste visible à côté.
    const rw = (fast ? 6 : 7.5) * k * BR;
    const bedW = rw + (fast ? 4 : 6) * k * BR;

    // --- itinéraire (géométrie écran), calculé AVANT la carte : sa chaussée est dessinée avec les routes
    let routeScr = null;
    if (route) {
      const pts = route.pts, cum = route.cum;
      const s0 = clamp(snap.s, 0, route.length), sB = s0 + radius * 1.5;
      let i0 = 0;
      while (i0 + 2 < cum.length && cum[i0 + 1] <= s0) i0++;
      const f = clamp((s0 - cum[i0]) / ((cum[i0 + 1] - cum[i0]) || 1), 0, 1);
      let P = [[pts[2 * i0] + (pts[2 * i0 + 2] - pts[2 * i0]) * f, pts[2 * i0 + 1] + (pts[2 * i0 + 3] - pts[2 * i0 + 1]) * f, s0]];
      for (let i = i0 + 1; i < cum.length; i++) {
        P.push([pts[2 * i], pts[2 * i + 1], cum[i]]);
        if (cum[i] > sB) break;
      }
      if (P.length >= 2) {
        P = RG.applyRings(P.map((p) => [p[0], p[1], p[2], 0]), this.routeRings(route));
        routeScr = RG.smoothRoute(P, roads, mpp).map(([x, z]) => proj(x, z));
        routeScr = simplify(routeScr, 0.12);
        if (routeScr.length < 2) routeScr = null;
      }
    }

    // --- fond de carte : même style et même dessin que l'appli (web/mapstyle.js), en commandes RDS1
    const bedCls = fast ? 1 : 3;
    const bed = routeScr ? routeScr.flatMap((q) => [f1(q[0]), f1(q[1])]) : null;
    if (world) {
      const sTex = 1 / mpp;                               // px de texture par mètre
      // les pixels de la texture sont vus bien plus petits que ceux de l'appli : tailles minimales et liserés
      // multipliés par M, choix du régime (forme exacte / axes) et des classes visibles à l'échelle « vue » sTex / M
      const M = (big ? 3.8 : 3) * k;
      // grande lisibilité : routes encore plus épaisses (largeurs minimales et liserés × 1,3), sans changer les
      // classes visibles ni le régime de dessin (échelle « vue » sTex / M)
      const MW = M * (big ? 1.3 : 1);
      const dc = {
        poly: (parts, col) => {
          const C = rdsCol(col);
          for (const p of parts) {
            const c = ptsCmd(p, 1.4, false);
            if (c.length >= 6 && onScreen(c, 0, W, H)) out.push(`P ${C} ${c.length / 2} ${c.join(' ')}`);
          }
        },
        line: (p, w, col) => {
          const c = ptsCmd(p, 1.1, false);
          const px = w * sTex;
          if (c.length >= 4 && px >= 0.3 && onScreen(c, px, W, H)) out.push(`L ${rdsCol(col)} ${f1(px)} ${c.length / 2} ${c.join(' ')}`);
        },
      };
      MS.drawMap(dc, feats, {
        s: sTex, ms: sTex / M, k: MW, th, lod: mpp < 3.3 ? 0 : 1, cw: big ? 1.0 : 1.1,
        // liseré de la chaussée de l'itinéraire avec ceux des routes (hors voie rapide)
        between: () => { if (bed && !fast) out.push(`L ${rdsCol(th.casing[bedCls])} ${f1(bedW + 2 * EDGE * k * BR)} ${bed.length / 2} ${bed.join(' ')}`); },
      });
      if (bed) {
        // voie rapide : liseré posé SUR les chaussées voisines (il dessine le terre-plein entre les deux sens)
        if (fast) out.push(`L ${rdsCol(th.casing[1])} ${f1(bedW + 2.4 * k * BR)} ${bed.length / 2} ${bed.join(' ')}`);
        out.push(`L ${rdsCol(th.road[bedCls])} ${f1(bedW)} ${bed.length / 2} ${bed.join(' ')}`);
      }
    } else {
      out.push(`T ${pal.tx2} ${f1(26 * k)} 6 c ${f1(S.x0)} ${f1(S.y0 + 160 * k)} ${f1(S.x1 - S.x0)} ${f1(34 * k)} Carte RoadDeck absente`);
      if (bed) out.push(`L ${rdsCol(th.casing[3])} ${f1(bedW + 2 * EDGE * k)} ${bed.length / 2} ${bed.join(' ')}`, `L ${rdsCol(th.road[3])} ${f1(bedW)} ${bed.length / 2} ${bed.join(' ')}`);
    }

    // --- itinéraire : trait orange au milieu de sa chaussée
    if (route) {
      const pts = route.pts;
      if (routeScr) {
        out.push(`L ${COL.routeCase} ${f1(rw + 3.2 * k * BR)} ${routeScr.length} ${flat(routeScr)}`);
        out.push(`L ${COL.route} ${f1(rw)} ${routeScr.length} ${flat(routeScr)}`);
      }
      // point de manœuvre (pastille blanche cerclée d'orange, comme l'appli)
      if (man && man.type !== 'arrive' && manDist > 15) {
        const [mx, my] = proj(man.x, man.z);
        out.push(`C ffffffff ${f1(mx)} ${f1(my)} ${f1(8 * k * B)}`, `O ${COL.accent} ${f1(3.2 * k * B)} ${f1(mx)} ${f1(my)} ${f1(6.4 * k * B)}`);
      }
      // destination : épingle rouge, droite à l'écran
      const ex = pts[pts.length - 2], ez = pts[pts.length - 1];
      const [dx, dy] = proj(ex, ez);
      if (dx > -60 && dy > -60 && dx < W + 60 && dy < H + 60) out.push(...this._pin(dx, dy, 1.35 * k * B));
    }

    // --- camion : pastille blanche bordée d'un filet sombre (rendu plat, sans ombre), flèche orange (comme l'appli)
    {
      const s = (big ? 1.75 : 1.3) * k;
      out.push(`C 0b0d10ff ${f1(cx)} ${f1(cy)} ${f1(15.5 * s + (big ? 2.6 : 1.2) * k)}`);
      out.push(`C ffffffff ${f1(cx)} ${f1(cy)} ${f1(15.5 * s)}`);
      // flèche tournée selon le cap du camion à l'écran (vers le haut en mode cap en haut)
      const sfx = fx * ux + fz * uz, sfy = -(fx * vx + fz * vz), srx = rx * ux + rz * uz, sry = -(rx * vx + rz * vz);
      const tri = [[0, -10.5], [8, 8.5], [0, 4.2], [-8, 8.5]].map(([u, v]) => [cx + (u * srx - v * sfx) * s, cy + (u * sry - v * sfy) * s]);
      out.push(`P ${COL.truck} 4 ${flat(tri)}`);
    }
    // --- étiquettes (villes, quartiers, numéros de route, lieux utiles), droites, dans la zone sûre seulement, hors
    // bandeau, bandeau du bas et camion ; placement stable d'une scène à l'autre
    if (world) {
      const top = S.y0 + pad + (man ? (big ? bannerH : 128 * k) : 0);
      const bottom = vtcCard ? vo.cardTop : big ? barTop : S.y1 - pad - 40 * k;
      const tr = (big ? 1.75 : 1.3) * k * 17;
      out.push(...this._labels(world, th, proj, 1 / mpp / ((big ? 3.8 : 3) * k), { x0: S.x0 + 4 * k, x1: S.x1 - 4 * k, y0: top + 4 * k, y1: bottom - 4 * k }, [[cx - tr, cy - tr, cx + tr, cy + tr]], k * (big ? 2 : 1.15)));
    }

    // --- bandeau de manœuvre (haut de la zone sûre) : vert « panneau de direction »
    const bx = S.x0 + pad, bw = S.x1 - S.x0 - 2 * pad;
    this._bannerBottom = S.y0 + pad;
    if (man) out.push(...(big ? this._bannerBig(man, manDist, snap, bx, S.y0 + pad, bw, bannerH, k) : this._banner(man, manDist, snap, route, bx, S.y0 + pad, bw, k)));
    // compléments sous le bandeau (pack « GPS de pro » : flèches de voies, server/gpspro.js)
    if (man && this.afterBanner) { try { out.push(...this.afterBanner({ man, manDist, snap, x: bx, y: this._bannerBottom, w: bw, k, big, theme: th.id })); } catch {} }

    if (vo && vo.lines.length) {
      // --- RoadDeck VTC : le bandeau de la course remplace le bandeau d'informations
      out.push(...vo.lines);
    } else if (big) {
      out.push(...this._infoBar(st, snap, bx, barTop, bw, BIG.barH * k, k, pal));
    } else {
      // --- pastille du bas (centrée sous le camion) : reste à parcourir et durée, ou « RoadDeck » sans guidage
      const txt = snap ? (snap.st === 'arrived' ? 'Arrivé' : `${fmtDist(snap.rem)} · ${fmtTime(snap.remT)}`) : 'RoadDeck';
      const fs1 = 21 * k, ph = 40 * k;
      const pw = textW(txt, fs1) + 54 * k;
      const px = cx - pw / 2, py = S.y1 - pad - ph;
      out.push(`R ${COL.hair} ${f1(px - 1 * k)} ${f1(py - 1 * k)} ${f1(pw + 2 * k)} ${f1(ph + 2 * k)} ${f1(ph / 2 + 1 * k)}`);
      out.push(`R ${COL.glass} ${f1(px)} ${f1(py)} ${f1(pw)} ${f1(ph)} ${f1(ph / 2)}`);
      out.push(`C ${COL.accent} ${f1(px + 21 * k)} ${f1(py + ph / 2)} ${f1(4.5 * k)}`);
      out.push(`T ${COL.text} ${f1(fs1)} 6 l ${f1(px + 34 * k)} ${f1(py)} ${f1(pw - 40 * k)} ${f1(ph)} ${txt}`);
    }
    if (st.mode === 'demo') {
      // pastille « DÉMO » : sous le bandeau de manœuvre, à droite
      const dw = 100 * k, dh = 40 * k, dy = this._bannerBottom + 8 * k;
      out.push(`R ${COL.danger} ${f1(S.x1 - pad - dw)} ${f1(dy)} ${f1(dw)} ${f1(dh)} ${f1(dh / 2)}`);
      out.push(`T ffffffff ${f1(26 * k)} 8 c ${f1(S.x1 - pad - dw)} ${f1(dy)} ${f1(dw)} ${f1(dh)} DÉMO`);
    }
    out.push('E');
    return out.join('\n') + '\n';
  }

  // Étiquettes de carte (labels.json, poi.json du monde) en commandes RDS1. ms : échelle « vue » (comme l'appli),
  // Z : zone autorisée, avoid : boîtes interdites, u : taille d'un « px » de l'appli dans la texture
  _labels(world, th, proj, ms, Z, avoid, u) {
    if (!this.lblData || this.lblData.world !== world) {
      const rd = (f) => { try { return JSON.parse(fs.readFileSync(path.join(MAP_DIR, world, f), 'utf8')); } catch { return null; } };
      const lb = rd('labels.json') || {}, po = rd('poi.json') || {};
      this.lblData = { world, places: lb.places || [], shields: lb.shields || [], pois: po.pois || [] };
    }
    const D = this.lblData, cand = [];
    const inZ = (x, y) => x > Z.x0 && x < Z.x1 && y > Z.y0 && y < Z.y1;
    D.places.forEach((p, i) => {
      const quarter = p.k === 'quarter';
      if (quarter && ms < 0.13) return;
      const [x, y] = proj(p.x, p.z);
      if (!inZ(x, y)) return;
      const fs1 = (quarter ? 13 : 14) * u;
      cand.push({ id: 'c' + i, x, y, w: textW(p.n, fs1) * 1.05 + 10 * u, h: fs1 + 7 * u, prio: quarter ? 30 : 0, kind: quarter ? 'quarter' : 'city', text: p.n, fs: fs1 });
    });
    const minS = { motorway: 0.018, e: 0.018, national: 0.05, local: 0.16, other: 0.16 };
    const seen = [];
    D.shields.forEach((sh, i) => {
      if (ms < (minS[sh.s] || 0.16)) return;
      const [x, y] = proj(sh.x, sh.z);
      if (!inZ(x, y) || seen.some((o) => o.ref === sh.ref && Math.abs(o.x - x) + Math.abs(o.y - y) < 220 * u)) return;
      seen.push({ ref: sh.ref, x, y });
      const fs1 = 13 * u;
      cand.push({ id: 's' + i, x, y, w: Math.max(26 * u, textW(sh.ref, fs1) * 1.05 + 12 * u), h: 19 * u, prio: sh.s === 'motorway' || sh.s === 'e' ? 10 : 20, kind: 'shield', text: sh.ref, fs: fs1, st: MS.shieldStyle(sh) });
    });
    const CAB_POI = { fuel: 1, parking: 1, toll: 1, rest: 1, garage: 1, service: 1, port: 1, train: 1 };
    for (const p of D.pois) {
      if (!CAB_POI[p.k] || !MS.POI[p.k] || ms < (MS.POI_MIN_S[p.k] || 1)) continue;
      const [x, y] = proj(p.x, p.z);
      if (!inZ(x, y)) continue;
      cand.push({ id: 'p' + p.id, x, y, w: 18 * u, h: 18 * u, prio: 40 + (MS.POI_PRIO[p.k] || 20), kind: 'poi', poi: p.k });
    }
    // étiquettes entières dans la zone autorisée seulement
    const full = cand.filter((c) => c.x - c.w / 2 >= Z.x0 && c.x + c.w / 2 <= Z.x1 && c.y - c.h / 2 >= Z.y0 && c.y + c.h / 2 <= Z.y1);
    const placed = MS.place(full, this.lblPrev, avoid, 1e9, 1e9);
    this.lblPrev = new Set(placed.map((c) => c.id));
    const out = [];
    for (const c of placed) {
      const x0 = c.x - c.w / 2, y0 = c.y - c.h / 2;
      if (c.kind === 'shield') {
        out.push(`R ${th.id === 'jour' ? 'ffffffff' : '0a0c10ff'} ${f1(x0 - u)} ${f1(y0 - u)} ${f1(c.w + 2 * u)} ${f1(c.h + 2 * u)} ${f1(4.5 * u)}`);
        out.push(`R ${rdsCol(c.st.bg)} ${f1(x0)} ${f1(y0)} ${f1(c.w)} ${f1(c.h)} ${f1(3.5 * u)}`);
        out.push(`T ${rdsCol(c.st.fg)} ${f1(c.fs)} 8 c ${f1(x0)} ${f1(y0)} ${f1(c.w)} ${f1(c.h)} ${c.text}`);
      } else if (c.kind === 'poi') {
        out.push(...poiCmds(c.poi, c.x, c.y, (c.w / 20), th));
      } else {
        out.push(`R ${rdsCol(th.plate)} ${f1(x0)} ${f1(y0)} ${f1(c.w)} ${f1(c.h)} ${f1(4 * u)}`);
        out.push(`T ${rdsCol(c.kind === 'quarter' ? th.quarter : th.text)} ${f1(c.fs)} ${c.kind === 'quarter' ? 6 : 8} c ${f1(x0)} ${f1(y0)} ${f1(c.w)} ${f1(c.h)} ${oneLine(c.text)}`);
      }
    }
    return out;
  }

  // Épingle de destination (pointe en (x, y)), comme drawPin de l'appli
  _pin(x, y, s) {
    const pts = [];
    const bz = (p0, p1, p2, p3) => { for (let k = 1; k <= 10; k++) { const u = k / 10, v = 1 - u; pts.push([v * v * v * p0[0] + 3 * v * v * u * p1[0] + 3 * v * u * u * p2[0] + u * u * u * p3[0], v * v * v * p0[1] + 3 * v * v * u * p1[1] + 3 * v * u * u * p2[1] + u * u * u * p3[1]]); } };
    pts.push([0, 0]);
    bz([0, 0], [-4, -8], [-11, -13], [-11, -21]);
    for (let k = 1; k < 20; k++) { const a = Math.PI + (Math.PI * k) / 20; pts.push([11 * Math.cos(a), -21 + 11 * Math.sin(a)]); }
    bz([11, -21], [11, -13], [4, -8], [0, 0]);
    const P = pts.map(([u, v]) => [x + u * s, y + v * s]);
    return [
      `L ffffffff ${f1(5 * s)} ${P.length} ${flat(P)}`,
      `P ${COL.dest} ${P.length} ${flat(P)}`,
      `C ffffffff ${f1(x)} ${f1(y - 21 * s)} ${f1(4 * s)}`,
    ];
  }

  // Bandeau d'informations « Grande lisibilité » (bas de la zone sûre, couleurs du thème de la carte) :
  //   à gauche, vitesse en grand et panneau de limitation (vitesse en rouge au-delà) ;
  //   à droite, heure d'arrivée (heure du jeu) et distance restante pendant un guidage, sinon l'heure du jeu.
  _infoBar(st, snap, x, y, w, h, k, p) {
    const out = [UI.R(p.panelLine, x - 2 * k, y - 2 * k, w + 4 * k, h + 4 * k, 24 * k), UI.R(p.panel, x, y, w, h, 22 * k)];
    const sp = Math.max(0, Math.round(st.speedKmh || 0)), lim = Math.round(+st.limitKmh || 0);
    const over = lim > 0 && sp > lim + 2;
    const ns = 56 * k, nw = String(sp).length * ns * 0.64;
    let cx = x + 20 * k;
    out.push(UI.T(over ? p.dangerTx : p.tx, ns, 8, 'l', cx, y, nw + 24 * k, h, sp));
    cx += nw + 8 * k;
    out.push(UI.T(p.tx2, 26 * k, 6, 'l', cx, y + h * 0.44, 70 * k, h * 0.42, 'km/h'));
    cx += 66 * k;
    if (lim > 0) out.push(...UI.limitSign(lim, cx + 31 * k, y + h / 2, 31 * k));
    const rx = x + w - 20 * k, rw = w / 2 - 20 * k;
    const ts = st.timeScale > 0 ? st.timeScale : 19;     // 1 s réelle = ts s de jeu (comme l'appli)
    const gt = +st.gameTime;
    if (snap && snap.st !== 'arrived') {
      // heure d'arrivée (à défaut de l'heure du jeu : durée) et distance restante, alignées à droite
      const eta = Number.isFinite(gt) && gt > 0 ? hhmm(gt + (snap.remT * ts) / 60) : fmtTime(snap.remT);
      const ew = UI.textW(eta, 42 * k);
      out.push(UI.T(p.tx, 42 * k, 8, 'r', rx - rw, y + 2 * k, rw, 50 * k, eta));
      out.push(UI.T(p.tx3, 26 * k, 6, 'r', rx - rw, y + 4 * k, rw - ew - 10 * k, 50 * k, 'Arrivée'));
      const d = fmtDist(snap.rem), dw = UI.textW(d, 30 * k);
      out.push(UI.T(p.tx2, 30 * k, 8, 'r', rx - rw, y + 50 * k, rw, 32 * k, d));
      out.push(UI.T(p.tx3, 26 * k, 6, 'r', rx - rw, y + 50 * k, rw - dw - 10 * k, 32 * k, 'Reste'));
    } else if (Number.isFinite(gt) && gt > 0) {
      out.push(UI.T(p.tx, 42 * k, 8, 'r', rx - rw, y, rw, h, hhmm(gt)));
    }
    return out;
  }

  // Bandeau « Grande lisibilité » : une seule carte, pictogramme de 118 px, distance (jusqu'à 84 px) et consigne
  // (jusqu'à 40 px, avec la direction si elle tient), sans bandes secondaires
  _bannerBig(man, manDist, snap, bx, by, bw, bh, k) {
    const out = [];
    const arrived = snap.st === 'arrived';
    const off = snap.st === 'off';
    const far = !arrived && manDist > FOLLOW_M;
    const main = arrived ? COL.arrived : off ? COL.offBanner : COL.guide;
    const icon = arrived ? { type: 'arrive' } : far ? { type: 'straight' } : man;
    const dist = arrived ? 'Arrivé' : manDist < 15 ? 'Maintenant' : fmtDist(manDist);
    let text;
    if (arrived) text = oneLine((this.guidance.dest && this.guidance.dest.name) || 'Destination atteinte');
    else if (off) text = 'Hors itinéraire · recalcul…';
    else if (far) text = 'Suivez la route';
    else if (man.type === 'arrive') text = oneLine((this.guidance.dest && this.guidance.dest.name) || man.short || 'Destination');   // le nom de la destination plutôt que « Destination »
    else text = oneLine(man.short || man.text);
    const is = 112 * k, ix = bx + 14 * k;
    const tx = ix + is + 16 * k, tw = bx + bw - 16 * k - tx;
    if (!arrived && !off && !far && man.dir && man.type !== 'arrive') {
      const withDir = `${text} · ${oneLine(man.dir)}`;
      if (fitSize(withDir, 40 * k, 34 * k, tw) * withDir.length * 0.57 <= tw) text = withDir;
    }
    out.push(`R ${main} ${f1(bx)} ${f1(by)} ${f1(bw)} ${f1(bh)} ${f1(24 * k)}`);
    out.push(...maneuverIcon(icon, ix, by + (bh - is) / 2, is, 'ffffffff', main));
    out.push(`T ffffffff ${f1(fitSize(dist, 84 * k, 50 * k, tw))} 8 l ${f1(tx)} ${f1(by + 4 * k)} ${f1(tw)} ${f1(86 * k)} ${dist}`);
    out.push(`T ${off ? 'ffd60aff' : 'ffffffff'} ${f1(fitSize(text, 40 * k, 30 * k, tw))} 6 l ${f1(tx)} ${f1(by + 88 * k)} ${f1(tw)} ${f1(48 * k)} ${text}`);
    this._bannerBottom = by + bh;
    return out;
  }

  // Bandeau : carte (pictogramme, distance, consigne) + bande « direction » + bande « puis »
  _banner(man, manDist, snap, route, bx, by, bw, k) {
    const out = [];
    const arrived = snap.st === 'arrived';
    const off = snap.st === 'off';
    const far = !arrived && manDist > FOLLOW_M;
    const main = arrived ? COL.arrived : off ? COL.offBanner : COL.guide;
    const strip2 = off ? COL.offBanner : COL.guide2, strip3 = off ? COL.offBanner : COL.guide3;
    const icon = arrived ? { type: 'arrive' } : far ? { type: 'straight' } : man;
    const dist = arrived ? 'Arrivé' : manDist < 15 ? 'Maintenant' : fmtDist(manDist);
    const text = oneLine(arrived ? (this.guidance.dest && this.guidance.dest.name) || 'Destination atteinte' : far ? 'Suivez la route' : man.short || man.text);
    let dir = '';
    if (off) dir = 'Hors itinéraire : recalcul…';
    else if (!arrived) dir = far ? (man.type === 'arrive' ? 'Jusqu’à destination' : `Puis ${lowerFirst(oneLine(man.short || man.text))}${man.dir ? ` · ${man.dir}` : ''}`) : man.dir ? `Direction ${man.dir}` : '';
    const nx = !arrived && !far && man.then != null ? route.maneuvers[man.then] : null;
    const then = nx && nx.s - man.s < 600 ? nx : null;

    const ch = 92 * k, sh = 34 * k, th = 46 * k;
    const total = ch + (dir ? sh : 0) + (then ? th : 0);
    const r = 20 * k;
    this._bannerBottom = by + total;
    // fond plat (sans ombre portée) ; les bandes du bas sont dessinées par-dessus, coins compris
    const last = then ? strip3 : dir ? strip2 : main;
    out.push(`R ${last} ${f1(bx)} ${f1(by)} ${f1(bw)} ${f1(total)} ${f1(r)}`);
    if (then && dir) out.push(`R ${strip2} ${f1(bx)} ${f1(by)} ${f1(bw)} ${f1(ch + sh + r)} ${f1(r)}`);
    if (then || dir) {
      out.push(`R ${main} ${f1(bx)} ${f1(by)} ${f1(bw)} ${f1(ch + r)} ${f1(r)}`);
      out.push(`R ${then && !dir ? strip3 : strip2} ${f1(bx)} ${f1(by + ch)} ${f1(bw)} ${f1(r)} 0`);
    }
    if (then && dir) out.push(`R ${strip3} ${f1(bx)} ${f1(by + ch + sh)} ${f1(bw)} ${f1(Math.min(r, th))} 0`);
    out.push(`L ffffff1f ${f1(1.2 * k)} 2 ${f1(bx + r)} ${f1(by + 0.8 * k)} ${f1(bx + bw - r)} ${f1(by + 0.8 * k)}`);   // reflet du haut

    // carte principale
    const is = 72 * k;
    out.push(...maneuverIcon(icon, bx + 12 * k, by + (ch - is) / 2, is, 'ffffffff', main));
    const tx = bx + 98 * k, tw = bw - 110 * k;
    out.push(`T ffffffff ${f1(arrived || manDist < 15 ? 38 * k : 46 * k)} 8 l ${f1(tx)} ${f1(by + 6 * k)} ${f1(tw)} ${f1(50 * k)} ${dist}`);
    out.push(`T ffffffff ${f1(23 * k)} 6 l ${f1(tx)} ${f1(by + 54 * k)} ${f1(tw)} ${f1(30 * k)} ${text}`);
    let y = by + ch;
    if (dir) {
      out.push(`L ffffff14 ${f1(1 * k)} 2 ${f1(bx)} ${f1(y)} ${f1(bx + bw)} ${f1(y)}`);
      out.push(`T ${off ? 'ffd60aff' : COL.dirText} ${f1(19 * k)} 6 l ${f1(bx + 20 * k)} ${f1(y)} ${f1(bw - 34 * k)} ${f1(sh)} ${oneLine(dir)}`);
      y += sh;
    }
    if (then) {
      out.push(`L ffffff0f ${f1(1 * k)} 2 ${f1(bx)} ${f1(y)} ${f1(bx + bw)} ${f1(y)}`);
      out.push(`T c9eadbff ${f1(19 * k)} 6 l ${f1(bx + 20 * k)} ${f1(y)} ${f1(60 * k)} ${f1(th)} puis`);
      out.push(...maneuverIcon(then, bx + 64 * k, y + 4 * k, th - 8 * k, 'ffffffff', strip3));
      out.push(`T c9eadbff ${f1(19 * k)} 6 l ${f1(bx + 110 * k)} ${f1(y)} ${f1(bw - 124 * k)} ${f1(th)} ${oneLine(then.short || then.text)}`);
    }
    return out;
  }
}

module.exports = { InGame, dimScene, parseRdt, maneuverIcon, fmtDist, stepZoom, ZOOM_LEVELS, FLIPS, normFlip, vehicleKey, screenFlip };
