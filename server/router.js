'use strict';
// RoadDeck - calcul d'itinéraire sur le graphe routier public de la carte « Île-de-France Map »
// (https://idf-map.fr/map_files/nav_graph.json). Coordonnées du graphe : x = x monde du jeu, y = z monde.
//
// - chargement en mémoire (tableaux typés + liste d'adjacence CSR), index spatial en grille
// - accroche du camion à l'arête la plus proche en tenant compte de son cap
// - A* (coût = temps estimé, heuristique = distance euclidienne / vitesse max), sens uniques respectés
// - manœuvres déduites de la géométrie (angle entrée/sortie aux carrefours où il y a vraiment un choix) ;
//   ronds-points : nature du prefab donnée par la carte générée (forme de ses trajets, tools/build-map.js), à défaut
//   (graphe d'idf-map.fr) titre du prefab ou forme de la trajectoire ; giratoires faits de plusieurs routes à sens
//   unique et raccords (cartes mod, ex. Torcy) : anneau orienté reconnu au chargement (_findRings : boucle de moins
//   de 650 m, quasi circulaire, rayon 10 à 90 m, au moins 3 branches), annoncé « Au rond-point, prenez la Ne sortie » ;
// - graphe généré (RDG v2) : altitude des points (accroche du camion sous / sur un pont) et nombre de voies (chaussée
//   principale d'une sortie d'autoroute)
//
// Remarque : dans ce graphe, les arêtes « hidden » sont des courbes internes de carrefours (prefabs)
// indispensables à la connectivité (sans elles, quasiment aucun trajet n'est possible) : elles sont donc
// utilisées, comme le fait le site idf-map.fr.

const CELL = 64;                 // m, taille d'une case de l'index spatial
const ROAD_KMH_MAX = 90;         // un camion ne dépasse pas 90 km/h
const ROAD_FACTOR = 0.88;        // vitesse moyenne réelle / limite
const PREFAB_KMH = 45;           // vitesse moyenne dans un carrefour
const H_SPEED = (ROAD_KMH_MAX * ROAD_FACTOR) / 3.6; // m/s, borne haute -> heuristique admissible
const DEG = 180 / Math.PI;

// Coût A* (secondes) : temps de parcours + pénalités de manœuvre
const TURN_S_PER_DEG = 0.04;     // 90° de virage dans un carrefour ≈ 3,6 s
const LEFT_TURN_S = 3;           // tourner à gauche (couper la circulation) au-delà de 45°
const SHARP_TURN_S = 8;          // virage serré (> 115°)
const UTURN_PREFAB_S = 90;       // demi-tour dans un carrefour
const UTURN_ROAD_S = 600;        // demi-tour en pleine route : quasi interdit pour un camion
// Demi-tour par-dessus le terre-plein : sortir d'un carrefour (prefab) et y rentrer aussitôt par le même nœud
// de bord. Sur une autoroute à 2×2 voies modélisée en une seule route à double sens (« hw4 »), les prefabs
// « fork » qui séparent les chaussées partagent ce nœud : sans ça, l'itinéraire fait demi-tour en pleine
// autoroute (bug du 05/12/2026, prefab ibe_hw4_fork_tmpl). Interdit en pratique.
const UTURN_MEDIAN_S = 3600;
// Rond-point : titre du prefab (« round », « roundabout », « rbt », « giratoire »)... sauf éléments d'autoroute
// (fourches, bretelles, raccords « …_round_50m » = rayon de courbure, pas un giratoire)
const ROUND_TITLE_RE = /(^|_)(round|roundabout|rbt|giratoire)(_|\.|$)/i;
const MOTORWAY_PF_RE = /(^|[_-])(hw\d*|mw|motorway|highway|fork|merge|join|exit|ramp|toll|tollgate)([_.\-\d]|$)/i;
function isRoundaboutTitle(title) {
  const t = String(title || '').split('/').pop();
  return ROUND_TITLE_RE.test(t) && !MOTORWAY_PF_RE.test(t) && !/\/fork_temp\//.test(String(title || ''));
}
const PREFAB_ENTRY_S = 2;        // traversée d'un carrefour (ralentissement)
const AVOID_FACTOR = 20;         // embouteillage (vtc.js) : arêtes encombrées comptées 20 fois plus longues (contournement)
const PREFER_FACTOR = 0.85;      // recalcul : on favorise l'itinéraire précédent (évite les oscillations)
// Prefabs « non routiers » : dépôts, parkings, stations-service, aires... interdits sauf au départ et à l'arrivée
const RESTRICTED_RE = /\/depot\/|gas_station|\/gas_|parking|truck_stop|rest_area|\/service|garage|warehouse|\/company|bus_station|\/dlc_.*\/depot/i;
// Manœuvres
const MERGE_GAP_M = 30;          // deux carrefours séparés de moins de 30 m de route = un seul carrefour...
const MERGE_MAX_M = 120;         // ... tant que l'ensemble reste compact (sinon : enfilade d'éléments d'autoroute)
const BRANCH_PROBE_M = 45;       // direction d'une branche mesurée sur ses 45 premiers mètres
const STRAIGHT_MAX_DEG = 20;     // continuation naturelle : écart maximal avec la direction d'arrivée
const CLOSE_BRANCH_DEG = 25;
const NATURAL_BEND_DEG = 35;      // continuation en courbe douce (jusqu'à 35°) ...
const NATURAL_BEND_GAP_DEG = 50;  // ... quand les autres rues partent à plus de 50° d'elle
const MAIN_ROAD_MAX_DEG = 30;    // voie rapide : la chaussée principale peut tourner jusqu'à 30° (mesure à 45 m)     // deux sorties plus proches que ça en angle = vrai choix (« restez à ... »)
const THEN_M = 150;              // manœuvre suivante à moins de 150 m : « ..., puis ... »
// Virage marqué dans un carrefour sans vrai choix (une seule sortie, ou choix « naturel » d'un carrefour fusionné) :
// annoncé quand même au-delà de FORCED_TURN_DEG, cap mesuré sur FORCED_PROBE_M avant l'entrée et après la sortie
// (sans déborder sur le carrefour voisin). Les courbes de route hors carrefour ne sont jamais annoncées.
const FORCED_TURN_DEG = 45;
const SIDE_STREET_M = 200;        // « prenez la deuxième à droite » : rues du même côté dans les 200 m qui précèdent
const FORCED_FAST_DEG = 100;     // sur voie rapide (autoroute avant et après) : seulement les vraies épingles
const FORCED_PROBE_M = 50;
// Direction : ville la plus proche d'un point (à moins de CITY_RADIUS_M), cherchée jusqu'à DIR_LOOKAHEAD_M après la manœuvre
const CITY_RADIUS_M = 1200;
// Accroche : altitude (graphe généré). Un pont passe 5 à 8 m au-dessus de la route ; au-delà de ALT_TOL_M d'écart,
// pénalité ALT_PEN_PER_M par mètre. Utilisée seulement si un candidat proche est à la bonne altitude (sinon l'altitude
// reçue n'est pas fiable : démo, autre carte...).
const ALT_TOL_M = 3;
const ALT_PEN_PER_M = 8;
const ALT_TRUST_M = 4;
const DIR_LOOKAHEAD_M = 8000;
// Giratoires formés de plusieurs tronçons (Router._findRings) : périmètre et rayon de l'anneau
const RING_MAX_PERIM_M = 650;
const RING_MIN_R_M = 10;
const RING_MAX_R_M = 90;
const RING_B_MINI_R_M = 30;      // anneau B (polygonal ou ovale) : jusqu'à 30 m de rayon sans autre condition de forme

function stripBom(s) { return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s; }
// Graphe généré depuis les fichiers du jeu (tools/build-map.js, data/map/<monde>/graph.bin, format RDG1)
const { isRdg, decodeRdg } = require('./rdgraph');
const { islandShape } = require('./roundshape');
// îlot central minimal d'un rond-point reconnu par sa forme (ronds-points réels : 7 à 25 m ; faux : 2,5 à 4,5 m)
const ISLAND_ROUND_MIN_M = 5;
// Branche praticable : on doit pouvoir y rouler au moins DEAD_END_M sans demi-tour (moignons de prefab, amorces de
// route sans suite et impasses très courtes ne sont pas des rues)
const DEAD_END_M = 100;

// --------------------------------------------------------------- tas binaire (min)
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const top = v[0], topK = k[0];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    this.lastKey = topK;
    return top;
  }
}

// --------------------------------------------------------------- géométrie
function angleDeg(ax, az, bx, bz) {
  // angle signé de a vers b, en degrés ; z est orienté vers le SUD (écran vers le bas),
  // donc un produit vectoriel positif = rotation horaire vue de dessus = virage à DROITE.
  const cross = ax * bz - az * bx;
  const dot = ax * bx + az * bz;
  return Math.atan2(cross, dot) * DEG;
}
function headingVec(hd) {
  // Convention ETS2 : cap 0 = nord (-z), croissant dans le sens antihoraire, en tours [0,1)
  const a = hd * 2 * Math.PI;
  return [-Math.sin(a), -Math.cos(a)];
}

// Point et direction sur une polyligne [x0,z0,x1,z1,...] de longueurs cumulées cum, à l'abscisse s
function pointAt(pts, cum, s) {
  const n = cum.length;
  if (s <= 0) return [pts[0], pts[1], 0];
  if (s >= cum[n - 1]) return [pts[2 * n - 2], pts[2 * n - 1], n - 2];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const f = (s - cum[lo]) / ((cum[hi] - cum[lo]) || 1);
  return [pts[2 * lo] + (pts[2 * hi] - pts[2 * lo]) * f, pts[2 * lo + 1] + (pts[2 * hi + 1] - pts[2 * lo + 1]) * f, lo];
}
// Direction moyenne entre s0 et s1 (vecteur non normalisé)
function dirBetween(pts, cum, s0, s1) {
  const a = pointAt(pts, cum, s0), b = pointAt(pts, cum, s1);
  let dx = b[0] - a[0], dz = b[1] - a[1];
  if (Math.hypot(dx, dz) < 0.5) {
    const i = Math.min(a[2], cum.length - 2);
    dx = pts[2 * i + 2] - pts[2 * i]; dz = pts[2 * i + 3] - pts[2 * i + 1];
  }
  return [dx, dz];
}

// --------------------------------------------------------------- graphe
class Router {
  constructor() {
    this.ready = false;
    this.stats = { nodes: 0, edges: 0, loadMs: 0 };
  }

  // Charge le graphe à partir du JSON brut d'idf-map.fr (Buffer ou chaîne) ou d'un graph.bin RDG1 (Buffer)
  load(raw) {
    const t0 = Date.now();
    const g = isRdg(raw) ? decodeRdg(raw) : JSON.parse(stripBom(Buffer.isBuffer(raw) ? raw.toString('utf8') : raw));
    this.graphMeta = g.meta ? { format: g.meta.format, world: g.meta.world, generated: g.meta.generated, sources: g.meta.sources } : { format: 'idf-map.fr' };
    if (!g || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) throw new Error('graphe invalide');
    const N = g.nodes.length, E = g.edges.length;
    const idx = new Map();
    const nx = new Float64Array(N), nz = new Float64Array(N);
    g.nodes.forEach((n, i) => { idx.set(n.id, i); nx[i] = n.x; nz[i] = n.y; });

    const prefabs = new Map();
    for (const p of g.prefabs || []) prefabs.set(String(p.id), { title: String(p.title || ''), x: p.x, z: p.y, kind: p.kind });

    let totalPts = 0;
    for (const e of g.edges) totalPts += e.flat ? e.flat.length >> 1 : e.polyline.length;
    const P = new Float64Array(totalPts * 2);
    const pStart = new Int32Array(E), pCount = new Int32Array(E);
    const eFrom = new Int32Array(E), eTo = new Int32Array(E);
    const eLen = new Float64Array(E), eCost = new Float64Array(E), eSpeed = new Float64Array(E);
    const ePrefab = new Array(E), eFlags = new Uint8Array(E); // 1 = prefab, 2 = hidden, 4 = sens unique, 8 = non routière
    const eLook = new Int32Array(E), eLimit = new Float64Array(E), lookIds = new Map();
    const ptEdge = new Int32Array(totalPts);
    // graphe généré (RDG v2) : altitude de chaque point, classe de route et voies (début, fin) de chaque arête
    const hasAlt = g.edges.some((e) => e.alt);
    const PY = hasAlt ? new Float32Array(totalPts).fill(NaN) : null;
    const eClass = new Uint8Array(E), eLanesS = new Uint8Array(E), eLanesE = new Uint8Array(E);
    let k = 0, kept = 0;
    g.edges.forEach((e, i) => {
      const f = idx.get(e.from), to = idx.get(e.to);
      eFrom[i] = f === undefined ? -1 : f;
      eTo[i] = to === undefined ? -1 : to;
      pStart[i] = k;
      let L = 0;
      if (e.flat) { // graphe RDG1 : [x0, z0, x1, z1, ...]
        const fl = e.flat, c = fl.length >> 1;
        pCount[i] = c;
        for (let j = 0; j < c; j++) {
          P[2 * k] = fl[2 * j]; P[2 * k + 1] = fl[2 * j + 1]; ptEdge[k] = i;
          if (PY && e.alt) PY[k] = e.alt[j] * e.altScale;
          if (j) L += Math.hypot(P[2 * k] - P[2 * k - 2], P[2 * k + 1] - P[2 * k - 1]);
          k++;
        }
      } else {
        pCount[i] = e.polyline.length;
        e.polyline.forEach((q, j) => {
          P[2 * k] = q.x; P[2 * k + 1] = q.y; ptEdge[k] = i;
          if (j) L += Math.hypot(q.x - P[2 * k - 2], q.y - P[2 * k - 1]);
          k++;
        });
      }
      eLen[i] = L;
      eClass[i] = e.cls || 0;
      if (e.lanes) { eLanesS[i] = e.lanes[0]; eLanesE[i] = e.lanes[1]; }
      const pf = !!(e.flags && e.flags.is_prefab);
      eFlags[i] = (pf ? 1 : 0) | (e.flags && e.flags.hidden ? 2 : 0) | (e.one_way ? 4 : 0);
      ePrefab[i] = pf && e.next_prefab != null ? String(e.next_prefab) : null;
      const lim = Number(e.speed_limit_kmh) || 90;
      eLimit[i] = lim;
      const lk = String(e.look || '');
      if (!lookIds.has(lk)) lookIds.set(lk, lookIds.size);
      eLook[i] = lookIds.get(lk);
      const kmh = pf ? PREFAB_KMH : Math.max(15, Math.min(lim, ROAD_KMH_MAX)) * ROAD_FACTOR;
      eSpeed[i] = kmh / 3.6;
      eCost[i] = L / eSpeed[i];
      if (eFrom[i] >= 0 && eTo[i] >= 0 && pCount[i] >= 2) kept++;
    });

    // Adjacence sortante / entrante (CSR). Chaque arête est orientée from -> to ; les routes à double
    // sens ont déjà leur arête inverse dans le graphe (vérifié : 4 250 / 4 250).
    const csr = (key) => {
      const start = new Int32Array(N + 1);
      for (let i = 0; i < E; i++) if (eFrom[i] >= 0 && eTo[i] >= 0) start[key[i] + 1]++;
      for (let i = 0; i < N; i++) start[i + 1] += start[i];
      const list = new Int32Array(start[N]);
      const fill = start.slice(0, N);
      for (let i = 0; i < E; i++) if (eFrom[i] >= 0 && eTo[i] >= 0) list[fill[key[i]]++] = i;
      return { start, list };
    };
    const out = csr(eFrom), inn = csr(eTo);

    // Index spatial : chaque segment (point j -> j+1 d'une arête) est rangé dans les cases qu'il touche
    const grid = new Map();
    const cellKey = (cx, cz) => (cx + 4096) * 8192 + (cz + 4096);
    for (let i = 0; i < E; i++) {
      if (eFrom[i] < 0 || eTo[i] < 0) continue;
      const s = pStart[i], c = pCount[i];
      for (let j = 0; j < c - 1; j++) {
        const a = s + j;
        const x0 = P[2 * a], z0 = P[2 * a + 1], x1 = P[2 * a + 2], z1 = P[2 * a + 3];
        const cx0 = Math.floor(Math.min(x0, x1) / CELL), cx1 = Math.floor(Math.max(x0, x1) / CELL);
        const cz0 = Math.floor(Math.min(z0, z1) / CELL), cz1 = Math.floor(Math.max(z0, z1) / CELL);
        for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
          const key = cellKey(cx, cz);
          let arr = grid.get(key);
          if (!arr) grid.set(key, (arr = []));
          arr.push(a);
        }
      }
    }

    Object.assign(this, { N, E, nx, nz, P, PY, pStart, pCount, eFrom, eTo, eLen, eCost, eSpeed, ePrefab, eFlags, eLook, eLimit, eClass, eLanesS, eLanesE, ptEdge, out, inn, grid, cellKey, prefabs });
    this.prefabCenter = new Map();
    this._prepare();
    this.ready = true;
    this.stats = { nodes: N, edges: E, usableEdges: kept, prefabs: prefabs.size, cells: grid.size, loadMs: Date.now() - t0 };
    return this.stats;
  }

  // ----------------------------------------------------------- préparation (après chargement)
  // Directions de début/fin de chaque arête, virage interne, arêtes non routières, vitesse estimée.
  _prepare() {
    const { E, P, pStart, pCount, eFrom, eTo, eLen, eFlags, out, inn } = this;
    this.reachCache = new Map();
    // look (type de route) et limite : facultatifs selon la source du graphe
    if (!this.eLook || this.eLook.length !== E) this.eLook = new Int32Array(E).fill(-1);
    if (!this.eLimit || this.eLimit.length !== E) this.eLimit = new Float64Array(E).fill(90);
    const eLimit = this.eLimit;
    const sdx = new Float64Array(E), sdz = new Float64Array(E), edx = new Float64Array(E), edz = new Float64Array(E);
    const eTurn = new Float64Array(E);
    for (let e = 0; e < E; e++) {
      const s = pStart[e], c = pCount[e];
      if (c < 2) continue;
      // début : du 1er point au point situé à ~8 m ; fin : du point à ~8 m de la fin au dernier
      let j = s + 1, acc = 0;
      while (j < s + c - 1 && acc < 8) { acc += Math.hypot(P[2 * j] - P[2 * j - 2], P[2 * j + 1] - P[2 * j - 1]); if (acc < 8) j++; }
      let dx = P[2 * j] - P[2 * s], dz = P[2 * j + 1] - P[2 * s + 1], l = Math.hypot(dx, dz) || 1;
      sdx[e] = dx / l; sdz[e] = dz / l;
      const last = s + c - 1;
      j = last - 1; acc = 0;
      while (j > s && acc < 8) { acc += Math.hypot(P[2 * j + 2] - P[2 * j], P[2 * j + 3] - P[2 * j + 1]); if (acc < 8) j--; }
      dx = P[2 * last] - P[2 * j]; dz = P[2 * last + 1] - P[2 * j + 1]; l = Math.hypot(dx, dz) || 1;
      edx[e] = dx / l; edz[e] = dz / l;
      eTurn[e] = angleDeg(sdx[e], sdz[e], edx[e], edz[e]);
    }
    // Arêtes non routières (prefabs de dépôt, parking, station-service...)
    const restrictedPf = new Set();
    // Graphe RDG1 (fichiers du jeu) : nature du prefab fournie par build-map (« company », « facility »...). Les
    // stations-service / aires y sont souvent traversées par la route elle-même : elles restent autorisées.
    for (const [id, p] of this.prefabs) if (p.kind ? p.kind === 'company' || p.kind === 'facility' : RESTRICTED_RE.test(p.title) && !/toll|peage/i.test(p.title)) restrictedPf.add(id);
    for (let e = 0; e < E; e++) if (eFlags[e] & 1 && restrictedPf.has(this.ePrefab[e])) eFlags[e] |= 8;
    this.restrictedPrefabs = restrictedPf;

    // Nature des prefabs pour les manœuvres :
    //  - « passage » : pont, écoduc, raccord de chaussée... à deux nœuds, sans aucun choix : simple prolongement de la
    //    route (graphe généré : nature « passage » ; sinon : prefab qui ne touche que deux nœuds) ;
    //  - rond-point : nature « roundabout » du graphe généré (forme des trajets du prefab), à défaut titre du prefab.
    const pfNodes = new Map();
    for (let e = 0; e < E; e++) {
      if (!(eFlags[e] & 1) || eFrom[e] < 0 || eTo[e] < 0) continue;
      let set = pfNodes.get(this.ePrefab[e]);
      if (!set) pfNodes.set(this.ePrefab[e], (set = new Set()));
      set.add(eFrom[e]); set.add(eTo[e]);
    }
    this.hasKinds = [...this.prefabs.values()].some((p) => p.kind);
    this.passPrefabs = new Set();
    this.roundPrefabs = new Set();
    for (const [id, p] of this.prefabs) {
      const n = (pfNodes.get(id) || new Set()).size;
      if (p.kind ? p.kind === 'passage' : n === 2 && !restrictedPf.has(id)) this.passPrefabs.add(id);
      // un rond-point a au moins 3 branches (les raccords « …_round_joint_short » d'un giratoire en tronçons n'en sont
      // pas : ce sont des passages)
      if (p.kind ? p.kind === 'roundabout' : isRoundaboutTitle(p.title)) {
        if (n >= 3) this.roundPrefabs.add(id);
        else if (p.kind) this.passPrefabs.add(id);
      }
    }
    // Rond-point reconnu par la seule forme de ses trajets (carte générée, prefab non nommé « round… ») : il faut un
    // îlot central entouré d'un anneau parcouru dans un seul sens (server/roundshape.js). Écarte les prefabs de mod
    // dont les trajets zigzaguent sans être un giratoire (courte route à double sens entre deux carrefours, « ovale »
    // sous une autoroute : inv_idf_00006, annoncé « au rond-point, prenez la 3e sortie »). Même règle que build-map.js.
    if (this.hasKinds) {
      const paths = new Map();
      for (let e = 0; e < E; e++) {
        if (!(eFlags[e] & 1) || eFrom[e] < 0 || !this.roundPrefabs.has(this.ePrefab[e])) continue;
        let a = paths.get(this.ePrefab[e]);
        if (!a) paths.set(this.ePrefab[e], (a = []));
        a.push(P.subarray(2 * pStart[e], 2 * (pStart[e] + pCount[e])));
      }
      const cache = new Map();
      for (const id of [...this.roundPrefabs]) {
        const p = this.prefabs.get(id);
        if (isRoundaboutTitle(p.title)) continue;
        const list = paths.get(id) || [];
        const key = p.title + '|' + list.length;
        let ok = cache.get(key);
        if (ok === undefined) { const sh = islandShape(list); ok = !!sh.round && sh.r >= ISLAND_ROUND_MIN_M; cache.set(key, ok); }
        if (!ok) this.roundPrefabs.delete(id);
      }
    }

    // Vitesse estimée des routes : la limite du graphe vaut presque toujours 90 (valeur par défaut), on
    // l'estime donc d'après la « chaîne » de route entre deux carrefours : longue et rectiligne = rapide.
    const isRev = (a, b) => eFrom[a] === eTo[b] && eTo[a] === eFrom[b];
    const parent = new Int32Array(E);
    for (let e = 0; e < E; e++) parent[e] = e;
    const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    const valid = (e) => eFrom[e] >= 0 && eTo[e] >= 0 && pCount[e] >= 2;
    for (let e = 0; e < E; e++) {
      if (!valid(e) || eFlags[e] & 1) continue;
      const v = eTo[e];
      let succ = -1, ns = 0;
      for (let k = out.start[v]; k < out.start[v + 1]; k++) { const f = out.list[k]; if (isRev(e, f)) continue; ns++; succ = f; }
      if (ns !== 1 || eFlags[succ] & 1) continue;
      let np = 0;
      for (let k = inn.start[v]; k < inn.start[v + 1]; k++) { const f = inn.list[k]; if (isRev(f, succ)) continue; np++; }
      if (np !== 1) continue;
      parent[find(e)] = find(succ);
    }
    const chainLen = new Float64Array(E), chainTurn = new Float64Array(E);
    for (let e = 0; e < E; e++) {
      if (!valid(e) || eFlags[e] & 1) continue;
      const r = find(e);
      chainLen[r] += eLen[e];
      chainTurn[r] += Math.abs(eTurn[e]);
    }
    const eSpeed = this.eSpeed, eCost = this.eCost;
    const prefKmh = new Map();
    for (let e = 0; e < E; e++) {
      let kmh;
      if (eFlags[e] & 1) {
        const pf = this.ePrefab[e];
        let v = prefKmh.get(pf);
        if (v === undefined) {
          const t = ((this.prefabs.get(pf) || {}).title || '').split('/').pop();
          v = this.roundPrefabs.has(pf) ? 25 : /hw|_exp|mw|motorway|highway|exit|ramp/i.test(t) ? 70 : 35;
          if (restrictedPf.has(pf)) v = 15;
          prefKmh.set(pf, v);
        }
        kmh = v;
      } else {
        const lim = eLimit[e] || 90;
        if (lim < 90) kmh = lim;
        else if (lim > 90) kmh = 90;
        else {
          const r = find(e), L = chainLen[r], curv = L > 0 ? (chainTurn[r] / L) * 100 : 0; // degrés / 100 m
          kmh = L > 1500 ? 85 : L > 700 ? 75 : L > 300 ? 62 : L > 120 ? 50 : 40;
          if (eFlags[e] & 4 && L > 300) kmh += 8; // chaussée séparée (sens unique) longue : voie rapide
          if (curv > 25) kmh = Math.min(kmh, 45);
          else if (curv > 12) kmh = Math.min(kmh, 60);
          kmh = Math.min(kmh, ROAD_KMH_MAX);
        }
        kmh *= ROAD_FACTOR;
      }
      eSpeed[e] = Math.max(8, kmh) / 3.6;
      eCost[e] = eLen[e] / eSpeed[e];
    }
    // Passage (pont, raccord) : à la vitesse de la route qui y mène
    for (let e = 0; e < E; e++) {
      if (!(eFlags[e] & 1) || !this.passPrefabs.has(this.ePrefab[e]) || eFrom[e] < 0) continue;
      let v = 0;
      for (let k = inn.start[eFrom[e]]; k < inn.start[eFrom[e] + 1]; k++) { const f = inn.list[k]; if (!(eFlags[f] & 1)) v = Math.max(v, eSpeed[f]); }
      if (v > 0) { eSpeed[e] = v; eCost[e] = eLen[e] / v; }
    }
    // Nœuds de bord de carrefour : nœuds touchés par des arêtes de natures différentes (route, ou prefabs
    // différents). Enchaîner deux courbes du MÊME prefab par un tel nœud = sortir et rentrer aussitôt = demi-tour.
    const N = this.N;
    const nodeKey = new Array(N).fill(undefined);
    const mixed = new Uint8Array(N);
    const mark = (v, key) => {
      if (v < 0) return;
      if (nodeKey[v] === undefined) nodeKey[v] = key;
      else if (nodeKey[v] !== key) mixed[v] = 1;
    };
    for (let e = 0; e < E; e++) {
      if (!valid(e)) continue;
      const key = eFlags[e] & 1 ? this.ePrefab[e] : null;
      mark(eFrom[e], key); mark(eTo[e], key);
    }
    this.nodeMixed = mixed;
    // Nœuds d'autoroute / voie rapide (classes 1-2 du graphe généré) : on n'y fait jamais demi-tour
    const nodeFast = new Uint8Array(N);
    for (let e = 0; e < E; e++) if (valid(e) && !(eFlags[e] & 1) && (this.eClass[e] === 1 || this.eClass[e] === 2)) { nodeFast[eFrom[e]] = 1; nodeFast[eTo[e]] = 1; }
    this.nodeFast = nodeFast;
    Object.assign(this, { sdx, sdz, edx, edz, eTurn });
    this._findRings();
  }

  // Giratoires « en morceaux » : anneau formé de plusieurs tronçons de route à sens unique raccordés par de petits
  // prefabs (raccords « …_road_joint_short », T invisibles…), sans prefab de rond-point. Aucun carrefour n'y est un
  // rond-point : sans ça, le passage était annoncé « tournez à gauche » à chaque raccord.
  // Détection par la forme du graphe seul (pas par la classe des routes : ces anneaux sont souvent faits de routes de
  // bretelle, classées autoroute) : boucle orientée courte (au plus RING_MAX_PERIM_M) passant par une route à sens
  // unique courbe, qui tourne autour d'un centre dans un seul sens (balayage d'un tour complet, sans retour en
  // arrière), à peu près circulaire (rayons entre 0,75 et 1,25 fois le rayon moyen ; pas de coin de pâté de
  // maisons), avec au moins 3 branches. Les boucles d'échangeur (bretelles en trèfle, demi-tours par les ponts) ne
  // sont ni courtes ni circulaires : elles ne passent pas.
  _findRings() {
    const { E, N, eFrom, eTo, eLen, eFlags, out, inn, P, pStart, pCount, eTurn } = this;
    const ringOf = new Int32Array(E).fill(-1), ringNode = new Int32Array(N).fill(-1);
    const rings = [];
    this.ringOf = ringOf; this.ringNode = ringNode; this.rings = rings;
    const usable = (e) => eFrom[e] >= 0 && eTo[e] >= 0 && pCount[e] >= 2 && !(eFlags[e] & 8) && eLen[e] < 400 &&
      (eFlags[e] & 1 ? !this.restrictedPrefabs.has(this.ePrefab[e]) : !!(eFlags[e] & 4));
    const isRev = (a, b) => eFrom[a] === eTo[b] && eTo[a] === eFrom[b];
    const dist = new Map(), prev = new Map();
    for (let e0 = 0; e0 < E; e0++) {
      if (eFlags[e0] & 1 || ringOf[e0] >= 0 || !usable(e0) || (Math.abs(eTurn[e0]) < 8 && eLen[e0] > 80)) continue;
      // plus court retour de la fin de e0 à son début (Dijkstra borné, petit tas binaire)
      const s = eTo[e0], goal = eFrom[e0];
      dist.clear(); prev.clear();
      dist.set(s, eLen[e0]);
      const heap = new Heap();
      heap.push(eLen[e0], s);
      let found = false;
      while (heap.size) {
        const u = heap.pop(), d = heap.lastKey;
        if (d > dist.get(u)) continue;
        if (u === goal) { found = true; break; }
        const inE = prev.has(u) ? prev.get(u) : e0;
        for (let k = out.start[u]; k < out.start[u + 1]; k++) {
          const f = out.list[k];
          if (f === e0 || isRev(inE, f) || !usable(f)) continue;
          const nd = d + eLen[f];
          if (nd > RING_MAX_PERIM_M) continue;
          const v = eTo[f];
          if (!dist.has(v) || nd < dist.get(v)) { dist.set(v, nd); prev.set(v, f); heap.push(nd, v); }
        }
      }
      if (!found) continue;
      const cyc = [e0];
      for (let u = goal; u !== s;) { const f = prev.get(u); cyc.push(f); u = eFrom[f]; }
      cyc.splice(1, cyc.length - 1, ...cyc.slice(1).reverse());
      if (cyc.some((f) => ringOf[f] >= 0)) continue;
      // forme : centre (moyenne pondérée par la longueur), rayons, balayage angulaire autour du centre
      let L = 0, cx = 0, cz = 0;
      for (const f of cyc) for (let j = pStart[f] + 1; j < pStart[f] + pCount[f]; j++) {
        const l = Math.hypot(P[2 * j] - P[2 * j - 2], P[2 * j + 1] - P[2 * j - 1]);
        cx += ((P[2 * j] + P[2 * j - 2]) / 2) * l; cz += ((P[2 * j + 1] + P[2 * j - 1]) / 2) * l; L += l;
      }
      if (L < 2 * Math.PI * RING_MIN_R_M) continue;
      cx /= L; cz /= L;
      let sweep = 0, fw = 0, bw = 0, pa = null, rSum = 0, rMin = Infinity, rMax = 0, n = 0;
      const pts = [];
      for (const f of cyc) for (let j = pStart[f]; j < pStart[f] + pCount[f]; j++) {
        const x = P[2 * j], z = P[2 * j + 1], rr = Math.hypot(x - cx, z - cz);
        pts.push(x, z);
        rSum += rr; n++; if (rr < rMin) rMin = rr; if (rr > rMax) rMax = rr;
        const a = Math.atan2(z - cz, x - cx);
        if (pa !== null) {
          let da = a - pa;
          while (da > Math.PI) da -= 2 * Math.PI;
          while (da < -Math.PI) da += 2 * Math.PI;
          sweep += da; if (da > 0) fw += da; else bw -= da;
        }
        pa = a;
      }
      const rm = rSum / n;
      if (Math.abs(sweep) * DEG < 330 || rm < RING_MIN_R_M || rm > RING_MAX_R_M) continue;
      // anneau bien rond (règle d'origine), ou « anneau B » : mini-giratoire fait de carrefours invisibles (polygone en
      // zigzag) ou giratoire ovale, tourné dans le sens de circulation d'une conduite à droite (antihoraire à l'écran :
      // balayage négatif, z vers le sud) ; un pâté de maisons à sens unique tourne souvent dans l'autre sens, et ses
      // côtés droits sont écartés plus bas (longueur droite)
      const round = Math.min(fw, bw) * DEG <= 20 && rMin >= 0.75 * rm && rMax <= 1.25 * rm && rMax <= 1.36 * rMin;
      const ringB = !round && sweep < 0 && fw * DEG <= 70 && rMax <= 1.6 * rMin;
      if (!round && !ringB) continue;
      // pas de coin (pâté de maisons à sens unique) : cap des cordes de 8 m, à 16 m d'écart, sur la boucle
      // rééchantillonnée tous les 2 m
      const rs = [];
      {
        let carry = 0;
        rs.push(pts[0], pts[1]);
        for (let i = 2; i < pts.length; i += 2) {
          const l = Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
          let t = 2 - carry;
          for (; t <= l; t += 2) rs.push(pts[i - 2] + ((pts[i] - pts[i - 2]) * t) / l, pts[i - 1] + ((pts[i + 1] - pts[i - 1]) * t) / l);
          carry = (carry + l) % 2;
        }
      }
      const chord = (i) => Math.atan2(rs[2 * i + 9] - rs[2 * i + 1], rs[2 * i + 8] - rs[2 * i]);
      let corner = 0;
      for (let i = 0; 2 * (i + 12) + 1 < rs.length; i++) {
        let da = chord(i + 8) - chord(i);
        while (da > Math.PI) da -= 2 * Math.PI;
        while (da < -Math.PI) da += 2 * Math.PI;
        corner = Math.max(corner, Math.abs(da) * DEG);
      }
      if (round && corner > 100) continue;
      if (ringB && rm > RING_B_MINI_R_M) {
        // ovale (stade) : pas de coin franc, et la boucle n'est droite que sur ses deux grands côtés (au plus la moitié du
        // périmètre a un cap qui varie de moins de 6° sur 10 m) ; un pâté de maisons est droit presque partout
        if (corner > 120) continue;
        const m = rs.length / 2;
        let straight = 0, tot = 0;
        for (let i = 0; i + 10 < m; i++) {
          let da = Math.atan2(rs[2 * i + 21] - rs[2 * i + 11], rs[2 * i + 20] - rs[2 * i + 10]) -
            Math.atan2(rs[2 * i + 11] - rs[2 * i + 1], rs[2 * i + 10] - rs[2 * i]);
          while (da > Math.PI) da -= 2 * Math.PI;
          while (da < -Math.PI) da += 2 * Math.PI;
          tot++; if (Math.abs(da) * DEG < 6) straight++;
        }
        if (straight > 0.5 * tot) continue;
      }
      // au moins 3 branches (entrées ou sorties) raccordées à l'anneau
      const nodes = new Set();
      for (const f of cyc) { nodes.add(eFrom[f]); nodes.add(eTo[f]); }
      const onCyc = new Set(cyc);
      let branches = 0;
      for (const v of nodes) {
        let b = false;
        for (let k = out.start[v]; k < out.start[v + 1] && !b; k++) { const f = out.list[k]; if (!onCyc.has(f) && !nodes.has(eTo[f])) b = true; }
        for (let k = inn.start[v]; k < inn.start[v + 1] && !b; k++) { const f = inn.list[k]; if (!onCyc.has(f) && !nodes.has(eFrom[f])) b = true; }
        if (b) branches++;
      }
      if (branches < 3) continue;
      const id = rings.length;
      rings.push({ id, x: cx, z: cz, r: rm, ccw: sweep < 0, edges: cyc, nodes, b: ringB });
      for (const f of cyc) ringOf[f] = id;
      for (const v of nodes) ringNode[v] = id;
    }
  }

  // Pénalité (s) pour enchaîner l'arête e puis l'arête f
  _turnPenalty(e, f) {
    const { eFrom, eTo, eFlags } = this;
    const v = eTo[e];
    const pf = eFlags[f] & 1, pe = eFlags[e] & 1;
    // sortie d'un carrefour puis retour immédiat dans le même carrefour par son nœud de bord : demi-tour par-dessus le
    // terre-plein (y compris l'arête inverse exacte : pont ou raccord à deux nœuds d'une autoroute à double sens)
    if (pf && pe && this.ePrefab[e] === this.ePrefab[f] && this.nodeMixed && this.nodeMixed[v]) return UTURN_MEDIAN_S;
    // carte générée : chaque trajet d'un prefab va directement d'un nœud de bord à un autre ; enchaîner deux trajets du
    // même prefab par un nœud sans route (moignon d'une branche inutilisée) = demi-tour au bout du moignon, impossible
    if (pf && pe && this.hasKinds && this.ePrefab[e] === this.ePrefab[f]) return UTURN_MEDIAN_S;
    const rev = eFrom[f] === v && eTo[f] === eFrom[e];
    const a1 = rev ? 180 : angleDeg(this.edx[e], this.edz[e], this.sdx[f], this.sdz[f]);
    // demi-tour en pleine autoroute / voie rapide : interdit en pratique
    if (Math.abs(a1) > 150 && this.nodeFast && this.nodeFast[v]) return UTURN_MEDIAN_S;
    if (rev) return (eFlags[e] | eFlags[f]) & 1 && !this.passPrefabs.has(this.ePrefab[pf ? f : e]) ? UTURN_PREFAB_S : UTURN_ROAD_S;
    // un passage (pont, raccord) se traverse comme la route
    const pass = (x) => !(eFlags[x] & 1) || this.passPrefabs.has(this.ePrefab[x]);
    if (pass(e) && pass(f)) return Math.abs(a1) > 150 ? UTURN_ROAD_S : 0;
    const a2 = pf ? this.eTurn[f] : 0;
    let p = TURN_S_PER_DEG * (Math.abs(a1) + Math.abs(a2));
    if (Math.abs(a1) > 150 || Math.abs(a2) > 150) p += UTURN_PREFAB_S;
    else if (Math.abs(a1) > 115 || Math.abs(a2) > 115) p += SHARP_TURN_S;
    if (a1 + a2 < -45) p += LEFT_TURN_S;
    if (pf && (!pe || this.passPrefabs.has(this.ePrefab[e]))) p += PREFAB_ENTRY_S;
    return p;
  }

  // Demi-tour réparti sur plusieurs courbes d'un même carrefour : cap cumulé depuis la dernière route
  // (chemin courant reconstitué par pred) ; pénalité une seule fois, quand le cap dépasse 140°.
  _uturnInPrefab(e, f, pred) {
    const { eFlags } = this;
    let r = e, n = 0;
    while (r >= 0 && eFlags[r] & 1 && n++ < 8) r = pred[r];
    if (r < 0 || eFlags[r] & 1) return 0;
    const before = Math.abs(angleDeg(this.edx[r], this.edz[r], this.edx[e], this.edz[e]));
    const after = Math.abs(angleDeg(this.edx[r], this.edz[r], this.edx[f], this.edz[f]));
    return after > 140 && before <= 140 ? UTURN_PREFAB_S : 0;
  }

  // Arêtes non routières autorisées : celles reliées au départ / à l'arrivée par d'autres arêtes non routières
  _restrictedZone(seedEdges, forward) {
    const { eFlags, eFrom, eTo, out, inn } = this;
    const zone = new Set();
    const stack = seedEdges.filter((e) => eFlags[e] & 8);
    for (const e of stack) zone.add(e);
    // les arêtes de route attenantes (voies internes d'un dépôt) font aussi partie de la zone
    while (stack.length && zone.size < 4000) {
      const e = stack.pop();
      const v = forward ? eTo[e] : eFrom[e];
      const adj = forward ? out : inn;
      for (let k = adj.start[v]; k < adj.start[v + 1]; k++) {
        const f = adj.list[k];
        if (!(eFlags[f] & 8) || zone.has(f)) continue;
        zone.add(f); stack.push(f);
      }
    }
    return zone;
  }

  // ----------------------------------------------------------- accroche
  // Renvoie les segments candidats autour de (x, z), en élargissant le rayon si besoin
  _nearSegments(x, z, radius, fn) {
    const r = Math.ceil(radius / CELL);
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    const seen = new Set();
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
      const arr = this.grid.get(this.cellKey(i, j));
      if (!arr) continue;
      for (const a of arr) {
        if (seen.has(a)) continue;
        seen.add(a);
        fn(a);
      }
    }
  }
  _project(a, x, z) {
    const P = this.P;
    const x0 = P[2 * a], z0 = P[2 * a + 1], dx = P[2 * a + 2] - x0, dz = P[2 * a + 3] - z0;
    const L2 = dx * dx + dz * dz;
    let t = L2 > 0 ? ((x - x0) * dx + (z - z0) * dz) / L2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = x0 + dx * t, pz = z0 + dz * t;
    return { px, pz, t, d: Math.hypot(x - px, z - pz), dx, dz, L: Math.sqrt(L2) };
  }
  // Abscisse (m depuis le début de l'arête) du point a + t
  _along(a, t) {
    const e = this.ptEdge[a], s = this.pStart[e], P = this.P;
    let L = 0;
    for (let i = s; i < a; i++) L += Math.hypot(P[2 * i + 2] - P[2 * i], P[2 * i + 3] - P[2 * i + 1]);
    return L + t * Math.hypot(P[2 * a + 2] - P[2 * a], P[2 * a + 3] - P[2 * a + 1]);
  }

  // Altitude (m) du point a + t d'une polyligne (graphe généré), NaN si inconnue
  _altAt(a, t) {
    const PY = this.PY;
    return PY ? PY[a] + (PY[a + 1] - PY[a]) * t : NaN;
  }

  // Accroche du camion : distance + pénalité d'écart de cap (évite la voie d'en face) + écart d'altitude (sous un pont,
  // la route du dessus passe exactement au même endroit vue de dessus : seule l'altitude les distingue)
  snapStart(x, z, hd, y) {
    const hv = Number.isFinite(hd) ? headingVec(hd) : null;
    const useAlt = this.PY && Number.isFinite(y);
    let best = null;
    for (const radius of [120, 400, 1500]) {
      const cands = [];
      let minDy = Infinity;
      this._nearSegments(x, z, radius, (a) => {
        const pr = this._project(a, x, z);
        if (pr.d > radius) return;
        let score = pr.d;
        if (hv && pr.L > 0.01) {
          const cos = (hv[0] * pr.dx + hv[1] * pr.dz) / pr.L;
          score += cos < 0 ? 60 + (1 - cos) * 40 : (1 - cos) * 30;
        }
        const dy = useAlt ? Math.abs(this._altAt(a, pr.t) - y) : NaN;
        if (pr.d < 25 && dy < minDy) minDy = dy;
        cands.push({ a, score, dy, ...pr });
      });
      // altitude prise en compte seulement si une route proche est à la bonne hauteur (altitude reçue fiable)
      const alt = useAlt && minDy <= ALT_TRUST_M;
      for (const c of cands) {
        if (alt && c.dy > ALT_TOL_M) c.score += Math.min(200, (c.dy - ALT_TOL_M) * ALT_PEN_PER_M);
        if (!best || c.score < best.score) best = c;
      }
      if (best) break;
    }
    if (!best) return null;
    const edge = this.ptEdge[best.a];
    return { edge, along: this._along(best.a, best.t), x: best.px, z: best.pz, dist: best.d };
  }

  // Accroche de la destination : point de route le plus proche (toutes les arêtes à ~10 m près,
  // pour accepter les deux sens d'une route à double sens)
  snapDest(x, z) {
    let bestD = Infinity;
    const cands = [];
    for (const radius of [150, 600, 3000]) {
      this._nearSegments(x, z, radius, (a) => {
        const pr = this._project(a, x, z);
        if (pr.d > radius) return;
        cands.push({ a, ...pr });
        if (pr.d < bestD) bestD = pr.d;
      });
      if (cands.length) break;
    }
    if (!cands.length) return null;
    // On préfère les routes aux courbes de carrefour à distance égale
    const byEdge = new Map();
    for (const c of cands) {
      if (c.d > bestD + 10) continue;
      const e = this.ptEdge[c.a];
      const prev = byEdge.get(e);
      if (!prev || c.d < prev.d) byEdge.set(e, c);
    }
    const list = [...byEdge.entries()].map(([edge, c]) => ({ edge, along: this._along(c.a, c.t), x: c.px, z: c.pz, dist: c.d }));
    list.sort((p, q) => p.dist - q.dist);
    return { x: list[0].x, z: list[0].z, dist: list[0].dist, cands: list.slice(0, 8) };
  }

  // ----------------------------------------------------------- A*
  // opts.prefer : Set d'arêtes à favoriser (recalcul : itinéraire précédent, contre les oscillations) ;
  // opts.avoid : Set d'arêtes à éviter si possible (embouteillage)
  route(from, to, opts = {}) {
    if (!this.ready) throw new Error('graphe non chargé');
    const t0 = process.hrtime.bigint();
    const start = this.snapStart(from.x, from.z, from.hd, from.y);
    const dest = this.snapDest(to.x, to.z);
    if (!start) return { ok: false, error: 'Aucune route près du camion' };
    if (!dest) return { ok: false, error: 'Aucune route près de la destination' };
    const { E, eTo, eFrom, eCost, eLen, eSpeed, eFlags, nx, nz, out } = this;
    const tx = dest.x, tz = dest.z;
    const prefer = opts.prefer instanceof Set && opts.prefer.size ? opts.prefer : null;
    const avoid = opts.avoid instanceof Set && opts.avoid.size ? opts.avoid : null;
    const bias = (e) => (prefer && prefer.has(e) ? PREFER_FACTOR : 1) * (avoid && avoid.has(e) ? AVOID_FACTOR : 1);
    // A* sur les arêtes (l'état est l'arête parcourue) : permet de pénaliser virages et demi-tours
    const g = new Float64Array(E).fill(Infinity);
    const pred = new Int32Array(E).fill(-1);
    const closed = new Uint8Array(E);
    const heap = new Heap();
    const h = (e) => Math.hypot(nx[eTo[e]] - tx, nz[eTo[e]] - tz) / H_SPEED;

    // Départ : arête accrochée selon le cap ; sans cap, les deux sens d'une route à double sens
    const seeds = [{ edge: start.edge, along: start.along }];
    if (!Number.isFinite(from.hd)) {
      const v = eTo[start.edge], u = eFrom[start.edge];
      for (let k = out.start[v]; k < out.start[v + 1]; k++) {
        const f = out.list[k];
        if (eTo[f] === u && !(eFlags[f] & 1)) { seeds.push({ edge: f, along: Math.max(0, eLen[f] - start.along) }); break; }
      }
    }
    const seedAlong = new Map(seeds.map((s) => [s.edge, s.along]));
    // Arêtes non routières (dépôts, parkings...) : seulement celles qui touchent le départ ou l'arrivée
    const allowed = this._restrictedZone(seeds.map((s) => s.edge), true);
    for (const e of this._restrictedZone(dest.cands.map((c) => c.edge), false)) allowed.add(e);

    const destByEdge = new Map();
    for (const c of dest.cands) {
      if (!destByEdge.has(c.edge)) destByEdge.set(c.edge, []);
      destByEdge.get(c.edge).push(c);
    }
    let best = Infinity, goalVia = null;
    for (const s of seeds) {
      for (const c of destByEdge.get(s.edge) || []) {
        if (c.along < s.along) continue;
        const cost = (c.along - s.along) / eSpeed[s.edge];
        if (cost < best) { best = cost; goalVia = { edge: s.edge, along: c.along, direct: true, a: s.along }; }
      }
      g[s.edge] = ((eLen[s.edge] - s.along) / eSpeed[s.edge]) * bias(s.edge) + (s === seeds[0] ? 0 : 1);
      heap.push(g[s.edge] + h(s.edge), s.edge);
    }

    let expanded = 0;
    while (heap.size) {
      const e = heap.pop();
      if (heap.lastKey >= best) break;
      if (closed[e]) continue;
      closed[e] = 1;
      expanded++;
      const ge = g[e], v = eTo[e];
      for (let k = out.start[v]; k < out.start[v + 1]; k++) {
        const f = out.list[k];
        if (closed[f]) continue;
        if (eFlags[f] & 8 && !allowed.has(f)) continue;
        const pen = this._turnPenalty(e, f) + (eFlags[e] & 1 ? this._uturnInPrefab(e, f, pred) : 0);
        const dl = destByEdge.get(f);
        if (dl) {
          for (const c of dl) {
            const cost = ge + pen + (c.along / eSpeed[f]) * bias(f);
            if (cost < best) { best = cost; goalVia = { edge: f, along: c.along, pred: e }; }
          }
        }
        const nv = ge + pen + eCost[f] * bias(f);
        if (nv < g[f]) {
          g[f] = nv; pred[f] = e;
          heap.push(nv + h(f), f);
        }
      }
    }
    if (!goalVia) return { ok: false, error: 'Aucun itinéraire trouvé (sens interdits ?)', start, dest: { x: dest.x, z: dest.z } };

    // Reconstitution : liste d'arêtes avec bornes [a, b] en mètres
    const legs = [];
    if (goalVia.direct) {
      legs.push({ edge: goalVia.edge, a: goalVia.a, b: goalVia.along });
    } else {
      legs.push({ edge: goalVia.edge, a: 0, b: goalVia.along });
      let e = goalVia.pred, guard = 0;
      while (e >= 0 && guard++ < E) {
        const isSeed = pred[e] < 0 && seedAlong.has(e);
        legs.push({ edge: e, a: isSeed ? seedAlong.get(e) : 0, b: eLen[e] });
        e = pred[e];
      }
      legs.reverse();
    }
    const startPt = legs[0].edge === start.edge ? start : { ...start, edge: legs[0].edge, along: legs[0].a };
    const res = this._build(legs, startPt, dest);
    res.edgeIds = legs.map((l) => l.edge);
    res.cost = best;
    res.computeMs = Number(process.hrtime.bigint() - t0) / 1e6;
    res.expanded = expanded;
    return res;
  }

  // Polyligne d'une arête entre les abscisses a et b
  _slice(edge, a, b, outPts, outY) {
    const P = this.P, PY = this.PY, s = this.pStart[edge], c = this.pCount[edge];
    let L = 0;
    const push = (x, z, y) => {
      const n = outPts.length;
      if (n >= 2 && Math.abs(outPts[n - 2] - x) < 0.05 && Math.abs(outPts[n - 1] - z) < 0.05) return;
      outPts.push(x, z);
      if (outY) outY.push(y);
    };
    for (let i = s; i < s + c - 1; i++) {
      const x0 = P[2 * i], z0 = P[2 * i + 1], x1 = P[2 * i + 2], z1 = P[2 * i + 3];
      const l = Math.hypot(x1 - x0, z1 - z0);
      const L1 = L + l;
      if (L1 >= a && L <= b && l > 0) {
        const fa = Math.max(0, (a - L) / l), fb = Math.min(1, (b - L) / l);
        const y0 = PY ? PY[i] : NaN, y1 = PY ? PY[i + 1] : NaN;
        push(x0 + (x1 - x0) * fa, z0 + (z1 - z0) * fa, y0 + (y1 - y0) * fa);
        push(x0 + (x1 - x0) * fb, z0 + (z1 - z0) * fb, y0 + (y1 - y0) * fb);
      }
      L = L1;
    }
  }

  _build(legs, start, dest) {
    const pts = [];
    const ys = this.PY ? [] : null; // altitude de chaque point de l'itinéraire (graphe généré)
    const legS = []; // abscisse de début de chaque tronçon sur l'itinéraire
    const cum = [];
    const tcum = [];
    let s = 0, t = 0;
    const accum = (before, speed) => {
      for (let i = before / 2; i < pts.length / 2; i++) {
        if (i === 0) { cum.push(0); tcum.push(0); continue; }
        const l = Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]);
        s += l; t += l / speed;
        cum.push(s); tcum.push(t);
      }
    };
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const before = pts.length;
      const legStart = cum.length ? cum[cum.length - 1] : 0;
      // Carrefour modélisé en étoile (courbes « hidden » qui passent par le centre) : on dessine une
      // courbe lisse de l'entrée à la sortie, orientée selon la route d'arrivée et la route de départ.
      const pf = this._prefabOf(leg.edge);
      if (pf && i > 0 && pts.length >= 4) {
        let j = i;
        let star = false;
        while (j + 1 < legs.length && this._prefabOf(legs[j + 1].edge) === pf) j++;
        for (let k = i; k <= j; k++) if (this.eFlags[legs[k].edge] & 2) star = true;
        if (star && j + 1 < legs.length) {
          const n = pts.length;
          const x0 = pts[n - 2], z0 = pts[n - 1];
          let ix = x0 - pts[n - 4], iz = z0 - pts[n - 3];
          const nxt = legs[j + 1].edge, ps = this.pStart[nxt], P = this.P;
          const x3 = P[2 * ps], z3 = P[2 * ps + 1];
          let ox = P[2 * ps + 2] - x3, oz = P[2 * ps + 3] - z3;
          const D = Math.hypot(x3 - x0, z3 - z0);
          const li = Math.hypot(ix, iz) || 1, lo = Math.hypot(ox, oz) || 1;
          ix /= li; iz /= li; ox /= lo; oz /= lo;
          const k = D * 0.4;
          const x1 = x0 + ix * k, z1 = z0 + iz * k, x2 = x3 - ox * k, z2 = z3 - oz * k;
          const steps = Math.max(4, Math.min(16, Math.round(D / 4)));
          const ya = ys && ys.length ? ys[ys.length - 1] : NaN, yb = this.PY ? this.PY[ps] : NaN;
          for (let q = 1; q <= steps; q++) {
            const u = q / steps, v = 1 - u;
            pts.push(v * v * v * x0 + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u * x3,
              v * v * v * z0 + 3 * v * v * u * z1 + 3 * v * u * u * z2 + u * u * u * z3);
            if (ys) ys.push(ya + (yb - ya) * u);
          }
          accum(before, PREFAB_KMH / 3.6);
          for (let k2 = i; k2 <= j; k2++) legS.push(legStart);
          i = j;
          continue;
        }
      }
      this._slice(leg.edge, leg.a, leg.b, pts, ys);
      accum(before, this.eSpeed[leg.edge]);
      legS.push(legStart);
    }
    if (pts.length < 4) { // itinéraire de longueur nulle (déjà sur place)
      pts.length = 0; pts.push(start.x, start.z, dest.x, dest.z);
      if (ys) { ys.length = 0; ys.push(NaN, NaN); }
      cum.length = 0; cum.push(0, Math.hypot(dest.x - start.x, dest.z - start.z));
      tcum.length = 0; tcum.push(0, cum[1] / 10);
    }
    const length = cum[cum.length - 1];
    const route = {
      ok: true,
      pts, cum, tcum, length, timeS: tcum[tcum.length - 1],
      ys: ys && ys.length === pts.length / 2 ? ys : null,
      start: { x: start.x, z: start.z, dist: start.dist },
      dest: { x: dest.x, z: dest.z, dist: dest.dist },
      edges: legs.length,
    };
    route.maneuvers = this._maneuvers(legs, legS, route);
    Object.defineProperty(route, 'legS', { value: legS }); // abscisse de chaque arête (numéros de route : roadnames.js)
    return route;
  }

  // ----------------------------------------------------------- manœuvres
  _prefabOf(e) { return this.eFlags[e] & 1 ? this.ePrefab[e] : null; }

  // Sorties possibles d'un carrefour (prefab) depuis le nœud d'entrée : parcours des courbes internes
  _exits(entry, prefab) {
    const { out, eTo, eLen } = this;
    const exits = new Map(); // nœud de sortie -> { node, x, z, dx, dz }
    const stack = [[entry, 0, -1]];
    const seen = new Set();
    while (stack.length) {
      const [u, depth, inEdge] = stack.pop();
      // Nœud de sortie : on y quitte le carrefour (une arête hors de ce prefab en part, ou aucune)
      let leaves = out.start[u] === out.start[u + 1];
      for (let k = out.start[u]; k < out.start[u + 1]; k++) if (this._prefabOf(out.list[k]) !== prefab) leaves = true;
      if (inEdge < 0 || !leaves) {
        for (let k = out.start[u]; k < out.start[u + 1]; k++) {
          const e = out.list[k];
          if (this._prefabOf(e) !== prefab) continue;
          const v = eTo[e];
          if (v === entry || seen.has(e) || depth > 14) continue;
          seen.add(e);
          stack.push([v, depth + 1, e]);
        }
        continue;
      }
      if (!exits.has(u)) {
        // direction d'arrivée : fin de la dernière courbe
        const s = this.pStart[inEdge], c = this.pCount[inEdge], P = this.P;
        const L = eLen[inEdge];
        let i = s + c - 2;
        let acc = 0;
        while (i > s && acc < 12) { acc += Math.hypot(P[2 * i + 2] - P[2 * i], P[2 * i + 3] - P[2 * i + 1]); i--; }
        const x1 = P[2 * (s + c - 1)], z1 = P[2 * (s + c - 1) + 1];
        let dx = x1 - P[2 * i], dz = z1 - P[2 * i + 1];
        // de préférence : direction de la route qui part de la sortie (les carrefours « en étoile »
        // ont des courbes internes rectilignes qui passent par le centre)
        for (let k = out.start[u]; k < out.start[u + 1]; k++) {
          const e = out.list[k];
          if (this._prefabOf(e) === prefab) continue;
          const ps = this.pStart[e], pc = this.pCount[e];
          let q = ps + 1, a2 = 0;
          while (q < ps + pc - 1 && a2 < 15) { a2 += Math.hypot(P[2 * q] - P[2 * q - 2], P[2 * q + 1] - P[2 * q - 1]); q++; }
          dx = P[2 * q] - P[2 * ps]; dz = P[2 * q + 1] - P[2 * ps + 1];
          break;
        }
        exits.set(u, { node: u, x: x1, z: z1, dx, dz, L });
      }
    }
    return [...exits.values()];
  }

  _center(prefab) {
    let c = this.prefabCenter.get(prefab);
    if (c) return c;
    let sx = 0, sz = 0, n = 0;
    for (let e = 0; e < this.E; e++) {
      if (this.ePrefab[e] !== prefab || this.eFrom[e] < 0) continue;
      const a = this.eFrom[e], b = this.eTo[e];
      sx += this.nx[a] + this.nx[b]; sz += this.nz[a] + this.nz[b]; n += 2;
    }
    c = n ? { x: sx / n, z: sz / n } : { x: 0, z: 0 };
    this.prefabCenter.set(prefab, c);
    return c;
  }

  // Virages cumulés à droite / à gauche (degrés) le long de l'itinéraire entre s0 et s1
  _turning(route, s0, s1) {
    const { pts, cum } = route;
    let right = 0, left = 0, prev = null;
    const step = 4;
    for (let s = s0; s + step <= s1 + 0.01; s += step) {
      const d = dirBetween(pts, cum, s, Math.min(s1, s + step));
      if (Math.hypot(d[0], d[1]) < 1) continue;
      if (prev) {
        const a = angleDeg(prev[0], prev[1], d[0], d[1]);
        if (a > 0) right += a; else left -= a;
      }
      prev = d;
    }
    return { right, left };
  }

  // Direction d'une branche qui part du nœud de sortie node (hors du prefab) : on suit la route la plus
  // droite sur BRANCH_PROBE_M mètres. Renvoie { dx, dz, fx, fz, look, lanes, cls } ou null si la branche n'est pas
  // empruntable. lanes : voies qui quittent le prefab à ce nœud (graphe généré, 0 si inconnu) ; cls : classe de la
  // première route de la branche (0 si inconnue).
  // Peut-on rouler au moins DEAD_END_M en partant par l'arête e (sans demi-tour, hors zones non routières) ?
  _reach(e) {
    let v = this.reachCache.get(e);
    if (v !== undefined) return v;
    const { out, eTo, eFrom, eLen, eFlags } = this;
    const stack = [[e, eLen[e], 0]];
    const seen = new Set();
    v = false;
    while (stack.length) {
      const [f, d, depth] = stack.pop();
      if (d >= DEAD_END_M) { v = true; break; }
      if (seen.has(f) || depth > 40) continue;
      seen.add(f);
      const u = eTo[f];
      for (let k = out.start[u]; k < out.start[u + 1]; k++) {
        const g = out.list[k];
        if ((eTo[g] === eFrom[f] && eFrom[g] === eTo[f]) || eFlags[g] & 8) continue;
        // demi-tour dans un moignon (graphe généré : une courbe de prefab va directement d'un bord à l'autre ; celui
        // d'idf-map.fr découpe les courbes en plusieurs arêtes du même prefab)
        if (this.hasKinds && eFlags[g] & 1 && eFlags[f] & 1 && this.ePrefab[g] === this.ePrefab[f]) continue;
        stack.push([g, d + eLen[g], depth + 1]);
      }
    }
    this.reachCache.set(e, v);
    return v;
  }
  // Arête par laquelle on peut quitter le carrefour au nœud node vers une rue praticable : pas le carrefour lui-même,
  // pas une zone non routière (dépôt, parking, voie « no_vehicles »), pas un moignon ni une impasse de moins de
  // DEAD_END_M. -1 si aucune.
  _streetEdge(node, prefab) {
    const { out, eFlags } = this;
    let f = -1;
    for (let k = out.start[node]; k < out.start[node + 1]; k++) {
      const e = out.list[k];
      if (this._prefabOf(e) === prefab || eFlags[e] & 8) continue;
      if (!(eFlags[e] & 1) && this.eClass[e] === 6) continue;
      if (!this._reach(e)) continue;
      if (f < 0 || (eFlags[f] & 1 && !(eFlags[e] & 1))) f = e; // de préférence une route
    }
    return f;
  }
  // Branche d'un rond-point comptée comme sortie : une route (ou un autre carrefour) en part, même si c'est une impasse
  // ou l'entrée d'un dépôt : le conducteur la voit et la compte. Un nœud de prefab sans aucune route (bras inutilisé)
  // n'en est pas une.
  _isArm(node, prefab) {
    for (let k = this.out.start[node]; k < this.out.start[node + 1]; k++) if (this._prefabOf(this.out.list[k]) !== prefab) return true;
    return false;
  }
  _branchDir(node, prefab) {
    const { out, eTo, eLen, eFlags, nx, nz } = this;
    const f = this._streetEdge(node, prefab);
    if (f < 0) return null;
    const look = this.eLook[f];
    let lanes = 0;
    for (let k = this.inn.start[node]; k < this.inn.start[node + 1]; k++) { const g = this.inn.list[k]; if (this._prefabOf(g) === prefab) lanes = Math.max(lanes, this.eLanesE[g]); }
    if (!lanes && !(eFlags[f] & 1)) lanes = this.eLanesS[f];
    let cls = 0;
    let acc = 0, e = f, guard = 0;
    for (;;) {
      if (!cls && !(eFlags[e] & 1)) cls = this.eClass[e];
      acc += eLen[e];
      if (acc >= BRANCH_PROBE_M || guard++ > 12) break;
      const v = eTo[e];
      let best = -1, bestA = 1e9;
      for (let k = out.start[v]; k < out.start[v + 1]; k++) {
        const g = out.list[k];
        if (eTo[g] === this.eFrom[e] || eFlags[g] & 8) continue;
        const a = Math.abs(angleDeg(this.edx[e], this.edz[e], this.sdx[g], this.sdz[g]));
        if (a < bestA) { bestA = a; best = g; }
      }
      // la route fait une épingle juste après le carrefour : on la suit quand même sur les 15 premiers mètres (sinon la
      // direction de la branche serait mesurée sur quelques mètres seulement)
      if (best < 0 || (bestA > 100 && acc >= 15)) break;
      e = best;
    }
    // point situé à BRANCH_PROBE_M mètres (ou au bout de ce qu'on a suivi)
    const P = this.P, s = this.pStart[e], c = this.pCount[e];
    const over = Math.max(0, acc - BRANCH_PROBE_M);
    const [fx, fz] = pointAt(P.subarray(2 * s, 2 * (s + c)), this._cumOf(e), eLen[e] - over);
    return { dx: fx - nx[node], dz: fz - nz[node], fx, fz, look, lanes, cls };
  }
  _cumOf(e) {
    const P = this.P, s = this.pStart[e], c = this.pCount[e], cum = [0];
    for (let i = 1; i < c; i++) cum.push(cum[i - 1] + Math.hypot(P[2 * (s + i)] - P[2 * (s + i - 1)], P[2 * (s + i) + 1] - P[2 * (s + i - 1) + 1]));
    return cum;
  }

  // Analyse d'un carrefour (prefab) traversé : branches réellement empruntables depuis l'entrée,
  // branche prise, continuation naturelle ou vrai choix.
  _decision(legs, legS, U, route) {
    const { pts, cum } = route;
    const entry = this.eFrom[legs[U.i0].edge];
    const chosen = this.eTo[legs[U.i1].edge];
    const exits = this._exits(entry, U.prefab);
    const sIn = legS[U.i0];
    const din = dirBetween(pts, cum, Math.max(0, sIn - 30), sIn);
    if (Math.hypot(din[0], din[1]) < 1) return null;
    let lookIn = -2, clsIn = 0;
    for (let k = U.i0 - 1; k >= 0; k--) if (!(this.eFlags[legs[k].edge] & 1)) { lookIn = this.eLook[legs[k].edge]; clsIn = this.eClass[legs[k].edge]; break; }
    const br = [];
    for (const x of exits) {
      const b = this._branchDir(x.node, U.prefab);
      if (!b) continue; // sortie non empruntable (sens unique entrant, impasse, dépôt)
      b.node = x.node;
      b.a = angleDeg(din[0], din[1], b.dx, b.dz);
      br.push(b);
    }
    let cb = br.find((b) => b.node === chosen);
    if (!cb) {
      // sortie choisie sans route mesurable (fin d'itinéraire...) : direction de l'itinéraire
      const sOut = U.i1 + 1 < legS.length ? legS[U.i1 + 1] : route.length;
      const d = dirBetween(pts, cum, sOut, Math.min(route.length, sOut + BRANCH_PROBE_M));
      const [fx, fz] = pointAt(pts, cum, Math.min(route.length, sOut + BRANCH_PROBE_M));
      cb = { node: chosen, dx: d[0], dz: d[1], fx, fz, look: -3, a: angleDeg(din[0], din[1], d[0], d[1]) };
      br.push(cb);
    }
    // plusieurs voies vers la même route = une seule branche
    const alts = [];
    for (const b of br) {
      if (b === cb || Math.hypot(b.fx - cb.fx, b.fz - cb.fz) < 12) continue;
      if (Math.abs(b.a) > 150) continue; // retour vers l'arrivée (demi-tour) : pas un vrai choix
      if (alts.some((o) => Math.hypot(o.fx - b.fx, o.fz - b.fz) < 12)) continue;
      alts.push(b);
    }
    const ac = cb.a;
    let natural = true, gap = 180;
    if (alts.length) {
      gap = Math.min(...alts.map((b) => Math.abs(b.a - ac)));
      const mostAligned = alts.every((b) => Math.abs(b.a) > Math.abs(ac) + 4);
      const sameRoad = lookIn >= 0 && cb.look === lookIn && alts.every((b) => b.look !== lookIn);
      natural = (Math.abs(ac) <= STRAIGHT_MAX_DEG && mostAligned &&
        (gap >= CLOSE_BRANCH_DEG || sameRoad || (Math.abs(ac) <= 6 && gap >= 8))) ||
        // la route continue en courbe douce pendant qu'une rue part franchement de côté (T, rue adjacente) : pas un choix
        (Math.abs(ac) <= NATURAL_BEND_DEG && alts.every((b) => Math.abs(b.a) > Math.abs(ac) + 10) && gap >= NATURAL_BEND_GAP_DEG) ||
        // les seules autres rues repartent vers l'arrière (plus de 120°) : on ne peut pas les confondre avec la route
        (Math.abs(ac) <= 45 && alts.every((b) => Math.abs(b.a) >= 120));
      // Sur autoroute / voie rapide (graphe généré : classe et voies connues), c'est la CHAUSSÉE PRINCIPALE qui
      // décide, pas l'angle des branches à 45 m (la bretelle de sortie s'écarte à peine au début, et c'est parfois
      // l'autoroute qui tourne pendant que la sortie file tout droit) :
      //  - la branche prise garde strictement plus de voies que chacune des autres, ou reste une voie rapide quand les
      //    autres n'en sont pas : on reste sur sa route, rien à annoncer (plus de « restez à gauche » à chaque sortie,
      //    raccord ou échangeur) ;
      //  - une autre branche a plus de voies, ou est une voie rapide quand on la quitte : c'est une sortie, annoncée
      //    même si elle file tout droit.
      if (clsIn === 1 || clsIn === 2) {
        const fastCls = (c) => c === 1 || c === 2;
        const principal = cb.lanes > 0 && alts.every((b) => b.lanes > 0 && b.lanes < cb.lanes);
        const mainClass = fastCls(cb.cls) && alts.every((b) => b.cls >= 3);
        const minor = (cb.lanes > 0 && alts.some((b) => b.lanes > cb.lanes)) || (cb.cls >= 3 && alts.some((b) => fastCls(b.cls)));
        if ((principal || mainClass) && Math.abs(ac) <= MAIN_ROAD_MAX_DEG) natural = true;
        else if (minor) natural = false;
      }
    }
    return { ac, alts, gap, natural, exits, chosen, entry, prefab: U.prefab, cb };
  }

  // Anneau (giratoire en morceaux) de chaque étape de l'itinéraire, -1 sinon : arêtes de l'anneau, plus les courbes de
  // prefab qui y entrent ou en sortent. Une suite d'étapes qui ne fait que toucher un nœud de l'anneau sans en
  // emprunter un tronçon n'en fait pas partie.
  _ringLegs(legs) {
    const res = new Int32Array(legs.length).fill(-1);
    if (!this.rings || !this.rings.length) return res;
    const { ringOf, ringNode, eFrom, eTo, eFlags } = this;
    for (let i = 0; i < legs.length; i++) {
      const e = legs[i].edge;
      if (ringOf[e] >= 0) res[i] = ringOf[e];
      else if (eFlags[e] & 1) res[i] = ringNode[eTo[e]] >= 0 ? ringNode[eTo[e]] : ringNode[eFrom[e]];
    }
    for (let i = 0; i < legs.length;) {
      if (res[i] < 0) { i++; continue; }
      let j = i, onRing = false;
      while (j < legs.length && res[j] === res[i]) { if (ringOf[legs[j].edge] === res[i]) onRing = true; j++; }
      if (!onRing) for (let k = i; k < j; k++) res[k] = -1;
      i = j;
    }
    return res;
  }

  // Sortie prise sur un anneau (unité U de _maneuvers) : { exit: numéro (1 = première), count: sorties comptées }, ou
  // null si l'itinéraire s'arrête sur l'anneau. Les branches sont comptées dans l'ordre de passage, à partir de
  // l'entrée (ou du camion s'il démarre sur l'anneau) ; plusieurs voies vers la même route (moins de 12 m) = une
  // branche ; la branche par laquelle on est arrivé (demi-tour) n'est pas comptée.
  _ringExit(legs, U) {
    const { ringOf, eFrom, eTo, eFlags, out, nx, nz } = this;
    const R = this.rings[U.ring];
    let kFirst = -1, kLast = -1;
    for (let k = U.i0; k <= U.i1; k++) if (ringOf[legs[k].edge] === U.ring) { if (kFirst < 0) kFirst = k; kLast = k; }
    if (kLast < 0 || kLast + 1 >= legs.length) return null;
    const exitEdge = legs[kLast + 1].edge;
    // point d'arrivée sur l'anneau (début de la courbe d'entrée, ou de la route qui y mène)
    const ia = U.i0 < kFirst ? U.i0 : Math.max(0, kFirst - 1);
    const ax = nx[eFrom[legs[ia].edge]], az = nz[eFrom[legs[ia].edge]];
    const fromStart = kFirst === 0 && legs[0].a > 0;
    const groups = []; // [x, z, choisie]
    const addExit = (f, chosen) => {
      // position de la branche : ~10 m après le nœud de l'anneau
      const s = this.pStart[f], c = this.pCount[f], P = this.P;
      let j = s + 1, acc = 0;
      while (j < s + c - 1 && acc < 10) { acc += Math.hypot(P[2 * j] - P[2 * j - 2], P[2 * j + 1] - P[2 * j - 1]); if (acc < 10) j++; }
      const x = P[2 * j], z = P[2 * j + 1];
      if (!chosen && Math.hypot(nx[eTo[f]] - ax, nz[eTo[f]] - az) < 15) return; // retour par la branche d'arrivée
      const g = groups.find((q) => Math.hypot(q[0] - x, q[1] - z) < 12);
      if (g) { if (chosen) g[2] = true; } else groups.push([x, z, chosen]);
    };
    for (let k = kFirst; k <= kLast; k++) {
      if (k === kFirst && fromStart) continue; // nœud derrière le camion
      const u = eFrom[legs[k].edge], inE = k > 0 ? legs[k - 1].edge : -1;
      for (let q = out.start[u]; q < out.start[u + 1]; q++) {
        const f = out.list[q];
        if (ringOf[f] === U.ring || R.nodes.has(eTo[f]) || f === legs[k].edge) continue;
        if (inE >= 0 && eFrom[f] === eTo[inE] && eTo[f] === eFrom[inE]) continue;
        if (eFlags[f] & 1 && !this._isArm(eTo[f], this.ePrefab[f])) continue; // bras de prefab sans route
        addExit(f, false);
      }
    }
    addExit(exitEdge, true);
    const n = groups.findIndex((g) => g[2]);
    return { exit: n + 1, count: groups.length };
  }

  // Centre d'un rond-point prefab : moyenne des points de ses trajets (au milieu de l'anneau, contrairement à la
  // moyenne des nœuds de bord, décalée du côté des branches pour un rond-point en T)
  _roundCenter(prefab) {
    const key = 'r:' + prefab;
    let c = this.prefabCenter.get(key);
    if (c) return c;
    let sx = 0, sz = 0, n = 0;
    for (let e = 0; e < this.E; e++) {
      if (this.ePrefab[e] !== prefab || !(this.eFlags[e] & 1) || this.eFrom[e] < 0) continue;
      for (let j = this.pStart[e]; j < this.pStart[e] + this.pCount[e]; j++) { sx += this.P[2 * j]; sz += this.P[2 * j + 1]; n++; }
    }
    c = n ? { x: sx / n, z: sz / n } : this._center(prefab);
    this.prefabCenter.set(key, c);
    return c;
  }

  // Numéro de la sortie prise sur un rond-point prefab (décision d de _decision, étapes d.legs de l'itinéraire) :
  // sorties praticables (rue qu'on peut emprunter, pas un moignon ni un parking) rangées dans le sens de circulation à
  // partir de l'entrée ; plusieurs voies vers la même route (moins de 12 m) = une sortie ; demi-tour (ressortir par la
  // branche d'arrivée) = dernière sortie. Sens de circulation : celui du trajet emprunté autour du centre (cartes à
  // conduite à gauche comprises). Renvoie { exit, count }.
  _roundExit(d, legs) {
    const { nx, nz, P, pStart, pCount } = this;
    const c = this._roundCenter(d.prefab);
    const ang = (x, z) => Math.atan2(z - c.z, x - c.x);
    let sweep = 0;
    if (d.legs) for (let k = d.legs[0]; k <= d.legs[1]; k++) {
      const e = legs[k].edge;
      let pa = null;
      for (let j = pStart[e]; j < pStart[e] + pCount[e]; j++) {
        const a = ang(P[2 * j], P[2 * j + 1]);
        if (pa !== null) { let da = a - pa; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; sweep += da; }
        pa = a;
      }
    }
    // z vers le sud : sens antihoraire à l'écran = angle décroissant (conduite à droite) ; à défaut de mesure. Le
    // graphe d'idf-map.fr n'a que des segments droits entre nœuds (ils coupent l'îlot) : conduite à droite d'office.
    const dirS = this.hasKinds && sweep > 0.05 ? 1 : -1;
    const a0 = ang(nx[d.entry], nz[d.entry]);
    const pos = (v) => { let da = (ang(nx[v], nz[v]) - a0) * dirS; while (da <= 0.15) da += 2 * Math.PI; return da; };
    const list = [];
    for (const x of d.exits) {
      if (x.node === d.chosen) continue;
      if (Math.hypot(nx[x.node] - nx[d.entry], nz[x.node] - nz[d.entry]) < 12) continue; // branche d'arrivée
      if (!this._isArm(x.node, d.prefab)) continue;
      list.push({ node: x.node, k: pos(x.node) });
    }
    list.push({ node: d.chosen, k: d.chosen === d.entry || Math.hypot(nx[d.chosen] - nx[d.entry], nz[d.chosen] - nz[d.entry]) < 12 ? 2 * Math.PI : pos(d.chosen), chosen: true });
    list.sort((p, q) => p.k - q.k);
    const groups = [];
    for (const x of list) {
      const g = groups.find((q) => Math.hypot(nx[q.node] - nx[x.node], nz[q.node] - nz[x.node]) < 12);
      if (g) { if (x.chosen) g.chosen = true; } else groups.push({ ...x });
    }
    return { exit: groups.findIndex((q) => q.chosen) + 1, count: groups.length };
  }

  // Rues praticables du côté side (1 droite, -1 gauche) dans les carrefours traversés sans manœuvre juste avant la
  // manœuvre (SIDE_STREET_M), depuis la manœuvre précédente : abscisses (m) le long de l'itinéraire, dans l'ordre.
  _sideStreets(legs, legS, route, juncs, ji, side, sIn, lastS) {
    const list = [];
    for (let k = ji - 1; k >= 0; k--) {
      const Q = juncs[k];
      if (Q.ring || Q.s1 < sIn - SIDE_STREET_M || Q.s0 <= lastS + 1 || Q.s0 < 20) break; // départ dans ce carrefour
      let has = false;
      for (const U of Q.parts) {
        if (this.restrictedPrefabs.has(U.prefab)) continue;
        const d = this._decision(legs, legS, U, route);
        // une rue qui repart nettement vers l'arrière (plus de 120°) n'est pas comptée par le conducteur
        if (d && d.alts.some((b) => Math.sign(b.a) === side && Math.abs(b.a) >= 30 && Math.abs(b.a) <= 120)) has = true;
      }
      if (has) list.unshift(Math.round(Q.s0 * 10) / 10);
    }
    return list;
  }

  // Voies conseillées à l'approche d'un carrefour (décision d de _decision, groupe J) : les voies d'arrivée sont
  // réparties de gauche à droite entre les branches rangées par angle, chacune selon son nombre de voies (une branche
  // sans nombre connu : une voie). Plus de voies d'arrivée que de voies au départ : le surplus va à la branche la plus
  // droite (tout droit) ; moins : les voies sont partagées à la frontière. Renvoie { n, use: [booléens de gauche à
  // droite], src: 'estimation' } ou null (moins de 2 voies, ou nombre inconnu).
  _laneHint(d, legs, J) {
    const U = J.parts.find((q) => q.prefab === d.prefab);
    if (!U || !d.cb) return null;
    let n = this.eLanesS[legs[U.i0].edge];
    if (!n) for (let k = U.i0 - 1; k >= 0; k--) { const e = legs[k].edge; if (!(this.eFlags[e] & 1)) { n = this.eLanesE[e] || this.eLanesS[e]; break; } }
    if (!n || n < 2 || n > 8) return null;
    const br = [...d.alts, d.cb].filter((b) => Math.abs(b.a) <= 150).sort((a, b) => a.a - b.a);
    const k = br.map((b) => Math.max(1, Math.min(n, b.lanes || 1)));
    let total = k.reduce((a, b) => a + b, 0);
    if (total < n) { let i0 = 0; br.forEach((b, i) => { if (Math.abs(b.a) < Math.abs(br[i0].a)) i0 = i; }); k[i0] += n - total; total = n; }
    const ci = br.indexOf(d.cb);
    let a = 0;
    for (let i = 0; i < ci; i++) a += k[i];
    const lo = Math.floor((a * n) / total), hi = Math.ceil(((a + k[ci]) * n) / total);
    const use = [];
    for (let j = 0; j < n; j++) use.push(j >= lo && j < hi);
    // cap (°, + à droite) de la branche desservie par chaque voie (flèches de voies : web/gpspro.js)
    const ang = use.map((u, j) => { if (u) return Math.round(d.cb.a); let a = 0, b = 0; const mid = ((j + 0.5) * total) / n; while (b < k.length - 1 && a + k[b] <= mid) a += k[b++]; return Math.round(br[b].a); });
    return { n, use, src: 'estimation', ang };
  }

  _maneuvers(legs, legS, route) {
    const { pts, cum, length } = route;
    // Unités : arêtes consécutives d'un même prefab. Un passage (pont, écoduc, raccord à deux nœuds) n'est pas un
    // carrefour : c'est la route qui continue (rien à y annoncer, et il ne doit pas souder deux carrefours voisins).
    // Giratoire en morceaux (Router._findRings) : courbe d'entrée, tronçons et raccords de l'anneau, courbe de sortie
    // = une seule unité « anneau » (ring), annoncée « au rond-point, prenez la Ne sortie ».
    const ringLeg = this._ringLegs(legs);
    const units = []; // { prefab|null, ring?, i0, i1, s0, s1 }
    for (let i = 0; i < legs.length; i++) {
      let pf = this._prefabOf(legs[i].edge);
      if (pf && this.passPrefabs.has(pf)) pf = null;
      const s0 = legS[i];
      const s1 = i + 1 < legs.length ? legS[i + 1] : length;
      const last = units[units.length - 1];
      if (ringLeg[i] >= 0) {
        if (last && last.ring === ringLeg[i]) { last.i1 = i; last.s1 = s1; continue; }
        units.push({ prefab: 'ring:' + ringLeg[i], ring: ringLeg[i], i0: i, i1: i, s0, s1 });
        continue;
      }
      if (pf && last && last.prefab === pf) { last.i1 = i; last.s1 = s1; continue; }
      units.push({ prefab: pf, i0: i, i1: i, s0, s1 });
    }
    // Carrefours = unités prefab ; on fusionne les carrefours séparés par moins de MERGE_GAP_M de route, tant que le
    // groupe reste compact (MERGE_MAX_M) : un carrefour de ville en plusieurs prefabs, pas une enfilade de bretelles.
    // Un anneau reste seul.
    const juncs = [];
    for (const U of units) {
      if (!U.prefab) continue;
      const prev = juncs[juncs.length - 1];
      if (U.ring === undefined && prev && !prev.ring && U.s0 - prev.s1 < MERGE_GAP_M && U.s1 - prev.s0 <= MERGE_MAX_M) { prev.parts.push(U); prev.s1 = U.s1; continue; }
      juncs.push({ parts: [U], s0: U.s0, s1: U.s1, ring: U.ring !== undefined });
    }

    const isRoundPf = (pf) => this.roundPrefabs.has(pf);
    // carrefour d'autoroute (fourche, bretelle, péage...) : jamais un rond-point, même si la trajectoire tourne
    const isMotorwayPf = (pf) => { const t = (this.prefabs.get(pf) || {}).title || ''; return MOTORWAY_PF_RE.test(t.split('/').pop()) || (this.prefabs.get(pf) || {}).kind === 'toll'; };
    // classe de la route juste avant / juste après le carrefour (graphe généré ; 0 si inconnue)
    const roadCls = (i, step) => { for (let k = i; k >= 0 && k < legs.length; k += step) { const e = legs[k].edge; if (!(this.eFlags[e] & 1)) return this.eClass[e]; } return 0; };
    const fastCls = (c) => c === 1 || c === 2;
    const mans = [];
    for (let ji = 0; ji < juncs.length; ji++) {
      const J = juncs[ji];
      if (J.ring) {
        // giratoire en morceaux : numéro de sortie compté le long de l'anneau (départ sur l'anneau : depuis le camion)
        const U = J.parts[0];
        const ex = this._ringExit(legs, U);
        if (!ex) continue; // fin de l'itinéraire sur l'anneau, ou anneau seulement effleuré
        const sIn = J.s0, sOut = J.s1;
        const din = dirBetween(pts, cum, Math.max(0, sIn - 30), sIn);
        const dout = dirBetween(pts, cum, sOut, Math.min(length, sOut + 30));
        const ang = angleDeg(din[0], din[1], dout[0], dout[1]);
        const [mx, mz] = pointAt(pts, cum, sIn);
        const m = { s: Math.round(sIn * 10) / 10, x: Math.round(mx * 10) / 10, z: Math.round(mz * 10) / 10, angle: Math.round(ang), type: 'roundabout', exit: ex.exit, exits: ex.count };
        m.text = maneuverText(m);
        m.short = maneuverShort(m);
        const pfs = [];
        for (let k = U.i0; k <= U.i1; k++) { const pf = this._prefabOf(legs[k].edge); if (pf && !pfs.includes(pf)) pfs.push(pf); }
        Object.defineProperty(m, 'dbg', { value: { prefabs: pfs, ring: U.ring, i0: U.i0, i1: U.i1, sIn, sOut, ang, alts: ex.count - 1, shape: false } });
        mans.push(m);
        continue;
      }
      if (J.s0 < 1 && J.parts[0].i0 === 0 && legs[0].a > 0) continue; // départ au milieu d'un carrefour
      const parts = J.parts.filter((U) => !this.restrictedPrefabs || !this.restrictedPrefabs.has(U.prefab));
      if (!parts.length) continue; // manœuvres internes à un dépôt / parking : non annoncées
      const sIn = J.s0, sOut = J.s1;
      const din = dirBetween(pts, cum, Math.max(0, sIn - 30), sIn);
      const dout = dirBetween(pts, cum, sOut, Math.min(length, sOut + 30));
      const ang = angleDeg(din[0], din[1], dout[0], dout[1]);
      // voie rapide : autoroute / voie rapide avant ET après le carrefour
      const fastCtx = fastCls(roadCls(J.parts[0].i0 - 1, -1)) && fastCls(roadCls(J.parts[J.parts.length - 1].i1 + 1, 1));

      // Décision par carrefour du groupe (un rond-point est prioritaire)
      const ordered = [...parts.filter((U) => isRoundPf(U.prefab)), ...parts.filter((U) => !isRoundPf(U.prefab))];
      let dec = null, roundDec = null, bayonet = false;
      for (const U of ordered) {
        const d = this._decision(legs, legS, U, route);
        if (!d) continue;
        if (d.alts.length && !d.natural && Math.abs(d.ac) >= 60) bayonet = true;
        // un rond-point traversé est toujours annoncé « au rond-point, prenez la Ne sortie », même s'il n'offre aucune
        // autre sortie praticable (sinon : « tournez à gauche » au milieu d'un rond-point)
        if (isRoundPf(U.prefab) && !roundDec) { roundDec = d; d.legs = [U.i0, U.i1]; }
        if (!d.alts.length) continue;
        if (!d.natural && !dec) dec = d;
      }
      // Carrefours rapprochés qui se compensent (à droite puis à gauche : baïonnette, rue décalée) : vu de loin on va
      // tout droit, mais chaque carrefour est un vrai virage avec choix. On les reprend un par un (« tournez à droite,
      // puis tournez à gauche ») au lieu de n'en rien dire.
      if (bayonet && !roundDec && J.parts.length > 1 && Math.abs(ang) < 35) {
        juncs.splice(ji, 1, ...J.parts.map((U) => ({ parts: [U], s0: U.s0, s1: U.s1, ring: false })));
        ji--;
        continue;
      }
      // Rond-point : nature du prefab (graphe généré : forme de ses trajets ; graphe d'idf-map.fr : titre).
      // La forme de la TRAJECTOIRE ne sert plus que sur le graphe d'idf-map.fr, qui n'a pas la nature des prefabs : elle
      // prenait pour des ronds-points les demi-tours par-dessus le terre-plein d'un pont et les enfilades de raccords.
      let isRound = !!roundDec;
      let rdec = roundDec;
      if (!isRound && dec && !this.hasKinds && !fastCtx && sOut - sIn <= MERGE_MAX_M && Math.abs(ang) < 150 &&
        !J.parts.some((U) => isMotorwayPf(U.prefab)) && !J.parts.some((U) => { for (let k = U.i0; k <= U.i1; k++) if (this.eFlags[legs[k].edge] & 2) return true; return false; })) {
        const turn = this._turning(route, sIn, sOut);
        isRound = turn.left >= 70 && turn.right >= 25 && sOut - sIn > 25;
        rdec = dec;
      }
      // Pas de vrai choix : annoncé seulement si le carrefour fait tourner nettement (épingle, virage
      // à angle droit d'un carrefour sans autre sortie...), sinon c'est une continuation : rien à annoncer.
      // Sur voie rapide, seulement les vraies épingles (une bretelle qui tourne n'est pas une manœuvre).
      let forcedAng = null;
      if (!dec && !isRound) {
        const sA = Math.max(0, sIn - FORCED_PROBE_M, ji > 0 ? juncs[ji - 1].s1 : 0);
        const sB = Math.min(length, sOut + FORCED_PROBE_M, ji + 1 < juncs.length ? juncs[ji + 1].s0 : length);
        if (sIn - sA < 8 || sB - sOut < 8) continue;
        const a = dirBetween(pts, cum, sA, sIn), b = dirBetween(pts, cum, sOut, sB);
        const w = angleDeg(a[0], a[1], b[0], b[1]);
        // voie rapide : seuil d'épingle pour les éléments d'autoroute (fourches, bretelles, raccords) ; un vrai
        // croisement (cross_temp) qui fait tourner à angle droit reste annoncé
        const rampLike = J.parts.every((U) => !/cross_temp|_x_/.test((this.prefabs.get(U.prefab) || {}).title || ''));
        if (Math.abs(w) < (fastCtx && rampLike ? FORCED_FAST_DEG : FORCED_TURN_DEG)) continue;
        // raccord de voies (joint) sans autre sortie : c'est la route qui tourne, pas un carrefour
        if (J.parts.every((U) => /joint/.test((this.prefabs.get(U.prefab) || {}).title || ''))) continue;
        // carrefour dont les autres bras ne mènent à aucune route (bras inutilisés d'un T) : vu du volant, c'est un
        // virage de la route ; annoncé seulement si c'est une épingle
        if (Math.abs(w) < FORCED_FAST_DEG && this.hasKinds && J.parts.every((U) => {
          const entry = this.eFrom[legs[U.i0].edge], chosen = this.eTo[legs[U.i1].edge];
          return this._exits(entry, U.prefab).every((x) => x.node === chosen || x.node === entry || !this._isArm(x.node, U.prefab));
        })) continue;
        // ... et le virage doit avoir lieu dans le carrefour lui-même (cap juste avant / juste après), pas
        // dans la courbe de la route qui suit ou qui précède (bretelle en boucle d'un échangeur)
        const a2 = dirBetween(pts, cum, Math.max(sA, sIn - 15), sIn), b2 = dirBetween(pts, cum, sOut, Math.min(sB, sOut + 15));
        if (Math.abs(angleDeg(a2[0], a2[1], b2[0], b2[1])) < FORCED_TURN_DEG) continue;
        forcedAng = w;
      }

      const [mx, mz] = pointAt(pts, cum, sIn);
      const m = { s: Math.round(sIn * 10) / 10, x: Math.round(mx * 10) / 10, z: Math.round(mz * 10) / 10, angle: Math.round(forcedAng ?? ang) };
      if (forcedAng !== null) {
        // pas d'autre sortie : jamais « demi-tour » (on ne fait que suivre une épingle)
        const A = Math.abs(forcedAng), side = forcedAng > 0 ? 'right' : 'left';
        m.type = A > 115 ? 'sharp-' + side : A > 50 ? side : 'slight-' + side;
        m.forced = true;
      } else
      if (isRound) {
        const ex = this._roundExit(rdec, legs);
        m.type = 'roundabout';
        m.exit = ex.exit;
        m.exits = ex.count;
      } else {
        const A = Math.abs(ang), side = ang > 0 ? 'right' : 'left';
        if (A > 160) m.type = 'uturn';
        else if (A > 115) m.type = 'sharp-' + side;
        else if (A > 50) m.type = side;
        else if (A > 20) m.type = 'slight-' + side;
        else {
          // vrai choix entre branches presque parallèles : « restez à gauche / à droite »
          const close = dec.alts.filter((o) => Math.abs(o.a - dec.ac) < CLOSE_BRANCH_DEG + 10);
          // pas de branche proche : seules comptent celles qui partent vers l'avant (une rue qui repart en arrière ne
          // justifie pas « serrez à droite » sur une route qui file tout droit)
          const ref = close.length ? close : dec.alts.filter((o) => Math.abs(o.a) < 90);
          if (!ref.length) continue;
          const allRight = ref.every((o) => o.a > dec.ac), allLeft = ref.every((o) => o.a < dec.ac);
          if (allRight) m.type = 'keep-left';
          else if (allLeft) m.type = 'keep-right';
          else continue; // branche du milieu : tout droit
        }
      }
      // sortie de voie rapide (autoroute ou voie rapide avant, route ordinaire après) : « prenez la sortie »
      if (/^(keep|slight)-/.test(m.type) && fastCls(roadCls(J.parts[0].i0 - 1, -1)) && !fastCls(roadCls(J.parts[J.parts.length - 1].i1 + 1, 1))) m.ramp = true;
      // voies conseillées (estimation d'après le nombre de voies de chaque branche)
      if (dec && !isRound) { const ln = this._laneHint(dec, legs, J); if (ln) m.lanes = ln; }
      // rues praticables du même côté juste avant (« prenez la deuxième à droite »)
      if (!isRound && (m.type === 'left' || m.type === 'right')) {
        const side = this._sideStreets(legs, legS, route, juncs, ji, m.type === 'right' ? 1 : -1, sIn, mans.length ? mans[mans.length - 1].s : -1);
        if (side.length) {
          m.side = side;
          if (side.length <= 2 && sIn - side[0] <= SIDE_STREET_M) m.nth = side.length + 1;
        }
      }
      m.text = maneuverText(m);
      m.short = maneuverShort(m);
      // informations de diagnostic (non envoyées à l'appli : propriété non énumérable)
      Object.defineProperty(m, 'dbg', { value: { prefabs: J.parts.map((U) => U.prefab), i0: J.parts[0].i0, i1: J.parts[J.parts.length - 1].i1, sIn, sOut, ang, alts: dec ? dec.alts.length : 0, shape: isRound && !roundDec, dec } });
      mans.push(m);
    }
    const end = pointAt(pts, cum, length);
    mans.push({ s: Math.round(length * 10) / 10, x: Math.round(end[0] * 10) / 10, z: Math.round(end[1] * 10) / 10, type: 'arrive', angle: 0, text: maneuverText({ type: 'arrive' }), short: maneuverShort({ type: 'arrive' }) });
    // Deux manœuvres très rapprochées : la seconde est annoncée avec la première (« puis ... »)
    for (let i = 0; i + 1 < mans.length; i++) if (mans[i + 1].s - mans[i].s < THEN_M) mans[i].then = i + 1;
    this._directions(mans, route);
    return mans;
  }

  // ----------------------------------------------------------- « direction X »
  // Villes (positions des zones de ville du mod) : [{ short|name, kind, x, z, pts: [[x, z, r], ...] }]
  setCities(list) {
    const samples = [];
    const names = [];
    for (const c of list || []) {
      if (c.kind && !/^(city|paris)$/.test(c.kind)) continue; // pas les autoroutes, dépôts de bus...
      const name = c.short || c.name;
      if (!name) continue;
      let id = names.indexOf(name);
      if (id < 0) { id = names.length; names.push(name); }
      const pts = c.pts && c.pts.length ? c.pts : [[c.x, c.z, 0]];
      for (const p of pts) samples.push({ id, x: p[0], z: p[1] });
      if (Number.isFinite(c.x)) samples.push({ id, x: c.x, z: c.z });
    }
    this.cities = { names, samples };
    return names.length;
  }
  // Ville à laquelle appartient un point (échantillon le plus proche à moins de maxD mètres)
  cityAt(x, z, maxD = CITY_RADIUS_M) {
    if (!this.cities || !this.cities.samples.length) return -1;
    let best = -1, bd = maxD * maxD;
    for (const s of this.cities.samples) {
      const d = (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z);
      if (d < bd) { bd = d; best = s.id; }
    }
    return best;
  }
  // Pour chaque manœuvre : prochaine ville traversée après la manœuvre (différente de celle où l'on est),
  // à défaut la ville de destination.
  _directions(mans, route) {
    if (!this.cities || !this.cities.samples.length) return;
    const { pts, cum, length } = route;
    const destCity = this.cityAt(route.dest.x, route.dest.z, 4000);
    for (const m of mans) {
      if (m.type === 'arrive') continue;
      const cur = this.cityAt(m.x, m.z);
      let dir = -1;
      for (let s = m.s + 150; s <= Math.min(length, m.s + DIR_LOOKAHEAD_M); s += 100) {
        const [x, z] = pointAt(pts, cum, s);
        const c = this.cityAt(x, z);
        if (c >= 0 && c !== cur) { dir = c; break; }
      }
      if (dir < 0 && destCity >= 0 && length - m.s > 600) dir = destCity;
      if (dir >= 0) m.dir = this.cities.names[dir];
    }
  }

  // Lieux remarquables tirés des titres de prefabs (dépôts, stations-service, péages)
  places() {
    if (!this.ready) return [];
    const out = [];
    for (const [id, p] of this.prefabs) {
      let kind = null;
      if (/\/depot\//.test(p.title)) kind = 'depot';
      else if (/gas_station|\/gas_/.test(p.title)) kind = 'fuel';
      else if (/toll/.test(p.title)) kind = 'toll';
      if (!kind) continue;
      const c = this._center(id);
      out.push({ kind, x: Math.round(c.x), z: Math.round(c.z), title: p.title.split('/').pop().replace(/\.ppd$/, '') });
    }
    return out;
  }

  // Zones bâties de la carte (polygones [x, z, x, z...] des « zones de carte » du jeu : lotissements, parkings,
  // cours d'entreprise ; data/map/<monde>/areas.json) : servent à placer les adresses de livraison / VTC près des
  // bâtiments plutôt qu'au milieu d'une route de campagne ou d'un pont. Renvoie le nombre de zones.
  setAreas(list) {
    const AC = 250;
    this.areaGrid = new Map();
    this.areaList = [];
    this.areaCell = AC;
    for (const p of Array.isArray(list) ? list : []) {
      if (!Array.isArray(p) || p.length < 6) continue;
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]); }
      const id = this.areaList.length;
      this.areaList.push({ p, bb: [x0, z0, x1, z1] });
      for (let cx = Math.floor(x0 / AC); cx <= Math.floor(x1 / AC); cx++) {
        for (let cz = Math.floor(z0 / AC); cz <= Math.floor(z1 / AC); cz++) {
          const k = `${cx}_${cz}`;
          let a = this.areaGrid.get(k);
          if (!a) this.areaGrid.set(k, (a = []));
          a.push(id);
        }
      }
    }
    return this.areaList.length;
  }

  // Distance (m) de (x, z) à la zone bâtie la plus proche : 0 dedans, Infinity au-delà de maxD ou sans zones
  areaDistance(x, z, maxD = 100) {
    if (!this.areaList || !this.areaList.length) return Infinity;
    const AC = this.areaCell, seen = new Set();
    let best = Infinity;
    for (let cx = Math.floor((x - maxD) / AC); cx <= Math.floor((x + maxD) / AC); cx++) {
      for (let cz = Math.floor((z - maxD) / AC); cz <= Math.floor((z + maxD) / AC); cz++) {
        for (const id of this.areaGrid.get(`${cx}_${cz}`) || []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const { p, bb } = this.areaList[id];
          if (x < bb[0] - maxD || x > bb[2] + maxD || z < bb[1] - maxD || z > bb[3] + maxD) continue;
          let inside = false;
          for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
            const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
            if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
            const dx = xi - xj, dz = zi - zj, L = dx * dx + dz * dz;
            const t = L ? Math.max(0, Math.min(1, ((x - xj) * dx + (z - zj) * dz) / L)) : 0;
            best = Math.min(best, Math.hypot(x - xj - t * dx, z - zj - t * dz));
          }
          if (inside) return 0;
        }
      }
    }
    return best <= maxD ? best : Infinity;
  }

  // Nombre de carrefours (prefabs, hors simples passages) à moins de r mètres : repli « quartier » sans zones bâties
  junctionsNear(x, z, r = 300) {
    const ids = new Set();
    this._nearSegments(x, z, r, (a) => {
      const e = this.ptEdge[a];
      if (!(this.eFlags[e] & 1) || (this.passPrefabs && this.passPrefabs.has(this.ePrefab[e]))) return;
      ids.add(this.ePrefab[e]);
    });
    return ids.size;
  }

  // Adresse plausible (livraison, client VTC) : point d'une rue locale (classe 3 à 5 : ni autoroute ni voie rapide ;
  // pas un prefab ni un pont-passage, pas une voie non routière) près d'une zone bâtie (ADDR_AREA_M), ou, si la carte
  // n'a pas de zones (générée avant areas.json), dans un quartier dense en carrefours. Distance au point (x, z) dans
  // [dmin, dmax]. null si rien ne convient.
  randomAddressPoint(x, z, dmin, dmax, rnd = Math.random) {
    if (!this.ready) return null;
    const ADDR_AREA_M = 60;
    const hasAreas = !!(this.areaList && this.areaList.length);
    for (let tries = 0; tries < 3000; tries++) {
      const e = Math.floor(rnd() * this.E);
      if (this.eFlags[e] & (1 | 2 | 8) || this.eFrom[e] < 0 || this.eLen[e] < 30) continue;
      const cls = this.eClass[e] || 4;
      if (cls <= 2 || cls >= 6) continue;
      const c = this.pCount[e];
      const a = this.pStart[e] + Math.min(c - 1, Math.floor(rnd() * c));
      const px = this.P[2 * a], pz = this.P[2 * a + 1];
      const d = Math.hypot(px - x, pz - z);
      if (d < dmin || d > dmax) continue;
      const ok = hasAreas ? this.areaDistance(px, pz, ADDR_AREA_M) <= ADDR_AREA_M : this.junctionsNear(px, pz, 300) >= 4;
      if (ok) return { x: px, z: pz, edge: e, cls };
    }
    return null;
  }

  // Point de route aléatoire à une distance donnée (démo)
  randomRoadPoint(x, z, dmin, dmax, rnd = Math.random) {
    for (let tries = 0; tries < 400; tries++) {
      const e = Math.floor(rnd() * this.E);
      if (this.eFlags[e] & 1 || this.eFrom[e] < 0 || this.eLen[e] < 30) continue;
      const a = this.pStart[e] + Math.floor(this.pCount[e] / 2);
      const px = this.P[2 * a], pz = this.P[2 * a + 1];
      const d = Math.hypot(px - x, pz - z);
      if (d >= dmin && d <= dmax) return { x: px, z: pz };
    }
    return null;
  }
}

const ORD = (n) => (n === 1 ? '1re' : `${n}e`);
// ordinaux en toutes lettres pour la voix (« prenez la deuxième sortie »)
const ORD_WORDS = ['', 'première', 'deuxième', 'troisième', 'quatrième', 'cinquième', 'sixième', 'septième', 'huitième', 'neuvième', 'dixième'];
const ordWord = (n) => ORD_WORDS[n] || `${n}e`;
// Consigne complète (voix) : « Dans 300 mètres, prenez légèrement à droite, direction ... ». Ordinaux en lettres.
// « Prenez la deuxième à droite » (m.nth) est calculée au moment de parler par web/announcer.js (selon les rues déjà
// passées) : le texte fixe reste « Tournez à droite ».
function maneuverText(m) {
  switch (m.type) {
    case 'left': return 'Tournez à gauche';
    case 'right': return 'Tournez à droite';
    case 'slight-left': return m.ramp ? 'Prenez la sortie à gauche' : 'Prenez légèrement à gauche';
    case 'slight-right': return m.ramp ? 'Prenez la sortie à droite' : 'Prenez légèrement à droite';
    case 'sharp-left': return 'Tournez franchement à gauche';
    case 'sharp-right': return 'Tournez franchement à droite';
    case 'keep-left': return m.ramp ? 'Prenez la sortie à gauche' : 'Serrez à gauche';
    case 'keep-right': return m.ramp ? 'Prenez la sortie à droite' : 'Serrez à droite';
    case 'uturn': return 'Faites demi-tour';
    case 'roundabout':
      if (!m.exit) return 'Au rond-point, continuez';
      // dernière sortie qui ramène en arrière : demi-tour par le rond-point
      if (m.exits >= 2 && m.exit === m.exits && Math.abs(m.angle) > 150) return `Au rond-point, prenez la ${ordWord(m.exit)} sortie pour faire demi-tour`;
      return `Au rond-point, prenez la ${ordWord(m.exit)} sortie`;
    case 'arrive': return 'Vous êtes arrivé à destination';
    default: return 'Continuez tout droit';
  }
}
// Consigne courte (bandeau) : chiffres permis (« 2e sortie »)
function maneuverShort(m) {
  switch (m.type) {
    case 'left': return 'Tournez à gauche';
    case 'right': return 'Tournez à droite';
    case 'slight-left': return m.ramp ? 'Sortie à gauche' : 'Légèrement à gauche';
    case 'slight-right': return m.ramp ? 'Sortie à droite' : 'Légèrement à droite';
    case 'sharp-left': return 'Franchement à gauche';
    case 'sharp-right': return 'Franchement à droite';
    case 'keep-left': return m.ramp ? 'Sortie à gauche' : 'Serrez à gauche';
    case 'keep-right': return m.ramp ? 'Sortie à droite' : 'Serrez à droite';
    case 'uturn': return 'Demi-tour';
    case 'roundabout': return m.exit ? `Rond-point, ${ORD(m.exit)} sortie` : 'Rond-point';
    case 'arrive': return 'Destination';
    default: return 'Tout droit';
  }
}

module.exports = { Router, maneuverText, maneuverShort, ordWord, pointAt, angleDeg, headingVec };
