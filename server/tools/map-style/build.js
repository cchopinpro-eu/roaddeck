'use strict';
// RoadDeck - carte v2 : tuiles vectorielles RDT2, lieux utiles (POI) et étiquettes, à partir de l'export brut du jeu.
// Appelé par ../build-map.js pour chaque monde (après le graphe). Format : docs/format-carte.md (« Carte v2 »).
//
// Principes (voir aussi web/mapstyle.js, le style partagé par l'appli et l'écran de la cabine) :
//  - routes : axe de la route du jeu (courbe d'Hermite entre ses deux nœuds, ré-échantillonnée finement : courbes
//    lisses), nombre de voies de chaque sens et terre-plein (look de la route) : le rendu dessine chaque chaussée à sa
//    vraie largeur, terre-plein compris ;
//  - carrefours, ronds-points, bretelles, fourches : la RÉUNION des courbes de navigation du prefab (une par voie, .ppd)
//    = la chaussée exacte du carrefour, raccordée sans couture aux routes (mêmes largeurs de voie) ; classe de chaque
//    voie d'après les routes qu'elle relie (la rue principale passe par-dessus la rue secondaire) ; branches mortes
//    (raccord dont une sortie ne mène nulle part) retirées ;
//  - vue d'ensemble : axes (routes et traversées de carrefours recalées sur les nœuds), dans la classe de leur route ;
//  - décor : zones de la carte du jeu (map areas) et polygones des prefabs (îlots, parkings, bâtiments) ;
//  - POI : stations, parkings, péages, garages, concessions, agences, dépôts (sociétés) et centres-villes ;
//  - étiquettes : villes (priorité), numéros de route (overlays de la carte du jeu : A4, N104…).

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const names = require('../../placenames'); // noms d'entreprises et de lieux normalisés

const FORMAT = 'RDT2';
const VERSION = 1;
const LW = 4.5; // largeur d'une voie (m), comme le jeu et ts-map
// Niveaux : 0 détaillé (chaussées exactes et axes), 1 intermédiaire, 2 vue d'ensemble
const LODS = [
  { cell: 2048, tol: 0.08 },
  { cell: 8192, tol: 1.5 },
  { cell: 32768, tol: 14 },
];
// Types d'éléments (docs/format-carte.md)
const T = { ROAD: 1, LANES: 2, AREA: 3, FERRY: 4, AXIS: 5 };
// Classes de zone : 0 revêtement (place, parking), 1 clair (bâti, zone urbaine), 2 sombre (bâtiment), 3 végétation,
// 4 eau, 5 industriel
const AREA = { PAVED: 0, LIGHT: 1, DARK: 2, GREEN: 3, WATER: 4 };

// ------------------------------------------------------------------ géométrie
function simplify(pts, tol) {
  const n = pts.length / 2;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [0, n - 1];
  const t2 = tol * tol;
  while (stack.length) {
    const b = stack.pop(), a = stack.pop();
    const ax = pts[2 * a], az = pts[2 * a + 1], dx = pts[2 * b] - ax, dz = pts[2 * b + 1] - az, L2 = dx * dx + dz * dz;
    let best = -1, bd = t2;
    for (let i = a + 1; i < b; i++) {
      const px = pts[2 * i] - ax, pz = pts[2 * i + 1] - az;
      let d;
      if (L2 === 0) d = px * px + pz * pz;
      else { const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / L2)); const qx = px - t * dx, qz = pz - t * dz; d = qx * qx + qz * qz; }
      if (d > bd) { bd = d; best = i; }
    }
    if (best > 0) { keep[best] = 1; stack.push(a, best, best, b); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[2 * i], pts[2 * i + 1]);
  return out;
}
function bbox(pts) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    if (pts[i] < x0) x0 = pts[i]; if (pts[i] > x1) x1 = pts[i];
    if (pts[i + 1] < z0) z0 = pts[i + 1]; if (pts[i + 1] > z1) z1 = pts[i + 1];
  }
  return [x0, z0, x1, z1];
}
const plen = (p) => { let L = 0; for (let i = 2; i < p.length; i += 2) L += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]); return L; };
const r2 = (v) => Math.round(v * 100) / 100;

// Courbe d'une route : Hermite entre ses deux nœuds (même calcul que map-export/Program.cs et ts-map), finement
// échantillonnée (un point tous les ~1,5 m dans les courbes) puis simplifiée : plus de facettes visibles en vue
// rapprochée (anneau de giratoire)
function hermite(s, p0, p1, t0, t1) {
  const s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * t0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * t1;
}
function roadCurve(a, b, tol) {
  const sx = a[0], sz = a[1], ex = b[0], ez = b[1];
  const R = Math.hypot(sx - ex, sz - ez);
  const ts = -(Math.PI * 0.5 - a[5]), te = -(Math.PI * 0.5 - b[5]);
  const tsx = Math.cos(ts) * R, tsz = Math.sin(ts) * R, tex = Math.cos(te) * R, tez = Math.sin(te) * R;
  const n = Math.max(2, Math.min(400, Math.ceil(R / 1.5) + 1));
  const pts = [];
  for (let i = 0; i < n; i++) { const s = i / (n - 1); pts.push(hermite(s, sx, ex, tsx, tex), hermite(s, sz, ez, tsz, tez)); }
  return simplify(pts, tol);
}

// ------------------------------------------------------------------ classes
function lanesOf(list) {
  // voies de circulation (les voies « no_vehicles », trottoirs, etc. ne comptent pas dans la largeur)
  let n = 0;
  for (const l of list) if (/^traffic_lane\.(road|slow_road)/.test(l) || /bus/.test(l)) n++;
  return n || (list.length ? 1 : 0);
}

// ------------------------------------------------------------------ assemblage
function build({ raw, g, dir, world, viewCls, prefabKind, log = () => {} }) {
  const t0 = Date.now();
  const nodes = raw.nodes;
  const roads = raw.roads;
  // classe d'affichage de chaque nœud (la plus importante des routes qui y aboutissent), propagée aux nœuds communs à
  // deux prefabs (raccord + fourche, sans route entre les deux)
  const nodeCls = new Map(), nodeW = new Map(), roadAt = new Set(), pfCount = new Map();
  const roadW = roads.map((r) => {
    const nl = lanesOf(r.ll), nr = lanesOf(r.lr), off = nl && nr ? Math.max(0, r.off || 0) : 0;
    return { nl, nr, off, w: Math.max(3, (nl + nr) * LW + 2 * off) };
  });
  // voies de la route raccordée à chaque nœud, vues en roulant de la route VERS le nœud : { L, R, off }
  const nodeIn = new Map();
  roads.forEach((r, i) => {
    const { nl, nr, off } = roadW[i];
    if (!nodeIn.has(r.e)) nodeIn.set(r.e, { L: nl, R: nr, off });
    if (!nodeIn.has(r.s)) nodeIn.set(r.s, { L: nr, R: nl, off });
  });
  roads.forEach((r, i) => {
    for (const u of [r.s, r.e]) {
      roadAt.add(u);
      if (!(nodeCls.get(u) <= viewCls[i])) nodeCls.set(u, viewCls[i]);
      nodeW.set(u, Math.max(nodeW.get(u) || 0, roadW[i].w));
    }
  });
  for (const p of raw.prefabs) for (const u of new Set(p.nodes)) if (u) pfCount.set(u, (pfCount.get(u) || 0) + 1);
  for (let pass = 0; pass < 6; pass++) {
    let changed = 0;
    for (const p of raw.prefabs) {
      const known = p.nodes.map((u) => nodeCls.get(u)).filter((c) => c && c <= 6);
      if (!known.length || known.length === p.nodes.length) continue;
      const main = Math.min(...known);
      const w = Math.max(...p.nodes.map((u) => nodeW.get(u) || 0));
      for (const u of p.nodes) if (u && !nodeCls.has(u) && (pfCount.get(u) || 0) >= 2) { nodeCls.set(u, main); nodeW.set(u, w); changed++; }
    }
    if (!changed) break;
  }
  const live = (u) => !!u && (roadAt.has(u) || (pfCount.get(u) || 0) >= 2);

  const tiles = LODS.map(() => new Map());
  const add = (lod, f) => {
    const { cell } = LODS[lod];
    const [x0, z0, x1, z1] = f.bb;
    for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx++) {
      for (let cz = Math.floor(z0 / cell); cz <= Math.floor(z1 / cell); cz++) {
        const k = `${cx}_${cz}`;
        let a = tiles[lod].get(k);
        if (!a) tiles[lod].set(k, (a = []));
        a.push(f);
      }
    }
  };
  // f : { type, cls, a, b, c, d, parts: [pts...] }
  const feat = (type, cls, parts, o = {}) => {
    const all = [].concat(...parts);
    return { type, cls, a: o.a || 0, b: o.b || 0, c: o.c || 0, d: o.d || 0, parts, bb: bbox(all), z: o.z || 0 };
  };
  const st = { roads: 0, lanes: 0, axes: 0, areas: 0, prefabPolys: 0, deadCurves: 0 };

  // ---- zones de la carte du jeu
  for (const a of raw.areas) {
    const [color, over, secret] = a;
    const pts = a.slice(3);
    if (pts.length < 6) continue;
    const c = color === 8 ? AREA.GREEN : (color & 3) === 3 ? AREA.GREEN : color & 2 ? AREA.DARK : color & 1 ? AREA.LIGHT : AREA.PAVED;
    const f = feat(T.AREA, c, [simplify(pts, 0.2)], { a: over ? 1 : 0, d: secret ? 1 : 0, z: over ? 10 : 0 });
    add(0, f); st.areas++;
    const ext = Math.max(f.bb[2] - f.bb[0], f.bb[3] - f.bb[1]);
    if (ext > 120) add(1, feat(T.AREA, c, [simplify(pts, LODS[1].tol)], { a: f.a, z: f.z }));
  }

  // ---- routes : axe lissé + voies + terre-plein
  const axisPts = new Array(roads.length);
  roads.forEach((r, i) => {
    const A = nodes[r.s], B = nodes[r.e];
    const pts = A && B && Number.isFinite(A[5]) && Number.isFinite(B[5]) ? roadCurve(A, B, LODS[0].tol) : simplify(r.pts, LODS[0].tol);
    axisPts[i] = pts;
    const cls = viewCls[i];
    const { nl, nr, off } = roadW[i];
    const o = { a: nl, b: nr, c: Math.round(off * 10), d: r.secret ? 1 : 0 };
    add(0, feat(T.ROAD, cls, [pts], o)); st.roads++;
    if (cls <= 5) add(1, feat(T.ROAD, cls, [simplify(pts, LODS[1].tol)], o));
  });

  // ---- traversées droites de chaque prefab (paires de nœuds dont le trajet ne tourne pas de plus de ~30°), pour
  // prolonger les chaussées ; profil d'entrée d'un nœud sans route (raccord de deux prefabs) : celui de la route
  // de l'autre côté du prefab voisin
  const headOf = (q, end) => {
    const m = q.length;
    return end ? Math.atan2(q[m - 1] - q[m - 3], q[m - 2] - q[m - 4]) : Math.atan2(q[3] - q[1], q[2] - q[0]);
  };
  const straight = new Map(), pfAt = new Map();
  for (const p of raw.prefabs) {
    const pairs = [];
    for (const nv of p.nav || []) {
      if (nv.a === nv.b || !nv.pts || nv.pts.length < 4) continue;
      let dh = Math.abs(headOf(nv.pts, 1) - headOf(nv.pts, 0)) % (2 * Math.PI);
      if (dh > Math.PI) dh = 2 * Math.PI - dh;
      if (dh < 0.5) pairs.push([p.nodes[nv.a], p.nodes[nv.b]]);
    }
    straight.set(p, pairs);
    for (const u of new Set(p.nodes)) if (u) { if (!pfAt.has(u)) pfAt.set(u, []); pfAt.get(u).push(p); }
  }
  const inCfg = (p, u) => {
    if (nodeIn.has(u)) return nodeIn.get(u);
    // nœud sans route : voies qui arrivent par le prefab voisin (sens « vers p » à droite, sens inverse à gauche)
    for (const q of pfAt.get(u) || []) {
      if (q === p) continue;
      let L = 0, R = 0, off = 0;
      const seenIn = new Set(), seenOut = new Set();
      for (const [w, x] of straight.get(q)) {
        if (x === u && nodeIn.has(w) && !seenIn.has(w)) { seenIn.add(w); R += nodeIn.get(w).R; off = Math.max(off, nodeIn.get(w).off); }
        if (w === u && nodeIn.has(x) && !seenOut.has(x)) { seenOut.add(x); L += nodeIn.get(x).L; off = Math.max(off, nodeIn.get(x).off); }
      }
      if (L || R) return { L, R, off: L && R ? off : 0 };
    }
    return null;
  };

  // ---- prefabs : voies (réunion des courbes) + axes (traversées) + polygones de décor
  const kinds = {};
  for (const p of raw.prefabs) {
    const kind = prefabKind(p);
    kinds[kind] = (kinds[kind] || 0) + 1;
    const yard = kind === 'company' || kind === 'fuel' || kind === 'service' || kind === 'facility' || kind === 'port' || kind === 'border';
    // polygones de décor (îlots, terre-pleins, parkings, bâtiments) : couleur de la carte du jeu
    for (const q of p.polys || []) {
      if (q[0] === 0) continue;
      const pts = q.slice(2);
      if (pts.length < 6) continue;
      const c = q[0] === 3 ? AREA.GREEN : q[0] === 2 ? AREA.DARK : AREA.LIGHT;
      add(0, feat(T.AREA, c, [pts], { a: q[1] >= 10 ? 1 : 0, z: 5 + (q[1] >= 10 ? 10 : 0) })); st.prefabPolys++;
    }
    if (!p.cv || !p.cv.length) continue;
    const n = p.nodes.length;
    const ncls = p.nodes.map((u) => (live(u) ? nodeCls.get(u) || (yard ? 6 : 4) : 0));
    // classe de chaque courbe : la plus importante des traversées (entre deux nœuds raccordés) qui l'utilisent, la
    // traversée prenant la classe la moins importante de ses deux routes (la rue secondaire ne recouvre pas la
    // principale au milieu du carrefour)
    const ccls = new Array(p.cv.length).fill(0);
    for (const nv of p.nav || []) {
      if (!nv.c) continue;
      const ca = ncls[nv.a], cb = ncls[nv.b];
      if (!ca || !cb) continue;
      const pc = nv.a === nv.b ? Math.max(ca, 5) : Math.max(ca, cb);
      for (const ci of nv.c) if (!ccls[ci] || pc < ccls[ci]) ccls[ci] = pc;
    }
    // cours et parkings (courbes sans trajet entre nœuds) : voies de service
    if (yard) for (let ci = 0; ci < ccls.length; ci++) if (!ccls[ci]) ccls[ci] = 6;
    const byCls = new Map();
    p.cv.forEach((c, ci) => {
      const cl = ccls[ci];
      if (!cl) { st.deadCurves++; return; }
      const pts = c.slice(1);
      if (pts.length < 4) return;
      if (!byCls.has(cl)) byCls.set(cl, []);
      byCls.get(cl).push(simplify(pts, 0.05));
    });
    for (const [cl, parts] of byCls) { add(0, feat(T.LANES, cl, parts, { a: 46 })); st.lanes += parts.length; }
    // axes des traversées (vue d'ensemble) : une par paire de nœuds, recalée exactement sur les deux nœuds
    const seen = new Set();
    for (const nv of p.nav || []) {
      if (nv.a === nv.b || !nv.pts || nv.pts.length < 4) continue;
      const ua = p.nodes[nv.a], ub = p.nodes[nv.b];
      if (!live(ua) || !live(ub) || !nodes[ua] || !nodes[ub]) continue;
      const key = nv.a < nv.b ? `${nv.a}-${nv.b}` : `${nv.b}-${nv.a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const A = nodes[ua], B = nodes[ub], q = nv.pts, m = q.length / 2;
      const d0 = [A[0] - q[0], A[1] - q[1]], d1 = [B[0] - q[2 * m - 2], B[1] - q[2 * m - 1]];
      const cum = [0];
      for (let k = 1; k < m; k++) cum.push(cum[k - 1] + Math.hypot(q[2 * k] - q[2 * k - 2], q[2 * k + 1] - q[2 * k - 1]));
      const L = cum[m - 1] || 1;
      const pts = [];
      for (let k = 0; k < m; k++) { const t = cum[k] / L; pts.push(q[2 * k] + d0[0] + (d1[0] - d0[0]) * t, q[2 * k + 1] + d0[1] + (d1[1] - d0[1]) * t); }
      const cl = Math.max(ncls[nv.a], ncls[nv.b]);
      const w = Math.min(nodeW.get(ua) || 9, nodeW.get(ub) || 9);
      const sp = simplify(pts, 0.1);
      const o = { c: Math.round(w * 10) };
      // traversée en ligne droite entre deux routes : chaussées des routes prolongées dans le prefab, avec un
      // biseau si le nombre de voies ou le terre-plein change (a, b : voies à gauche, à droite dans le sens a -> b,
      // côté a dans les 4 bits bas, côté b dans les 4 bits hauts ; d : terre-plein × 10, côté a octet bas, côté b
      // octet haut). Les courbes de navigation d'un prefab ne couvrent souvent qu'une partie des voies (une seule voie
      // « IA » par sens sur les carrefours de voie rapide urbaine) : sans cela, la chaussée se rétrécissait au carrefour.
      const ia = inCfg(p, ua), ib0 = inCfg(p, ub);
      if (ia && ib0 && m >= 2) {
        const ib = { L: ib0.R, R: ib0.L, off: ib0.off };            // profil côté b, dans le sens a -> b
        const kind = (q) => (q.L && q.R ? 2 : q.R ? 1 : q.L ? -1 : 0);
        const h0 = Math.atan2(sp[3] - sp[1], sp[2] - sp[0]), n2 = sp.length;
        const h1 = Math.atan2(sp[n2 - 1] - sp[n2 - 3], sp[n2 - 2] - sp[n2 - 4]);
        let dh = Math.abs(h1 - h0) % (2 * Math.PI); if (dh > Math.PI) dh = 2 * Math.PI - dh;
        if (kind(ia) && kind(ia) === kind(ib) && dh < 0.5 && Math.max(ia.L, ia.R, ib.L, ib.R) <= 15) {
          o.a = ia.L | (ib.L << 4); o.b = ia.R | (ib.R << 4);
          o.d = Math.min(255, Math.round(ia.off * 10)) | (Math.min(255, Math.round(ib.off * 10)) << 8);
          st.through = (st.through || 0) + 1;
        }
      }
      add(0, feat(T.AXIS, cl, [sp], o)); st.axes++;
      if (cl <= 5) add(1, feat(T.AXIS, cl, [simplify(pts, LODS[1].tol)], o));
    }
  }

  // ---- vue d'ensemble (niveau 2) : arêtes du graphe des grandes routes, chaînées, et traversées entre elles
  {
    const seen = new Set();
    const edgeCls = (e) => (e.ri && e.ri.length ? Math.min(...e.ri.map((i) => viewCls[i])) : e.cls);
    const major = new Set();
    for (const e of g.edges) {
      if (e.pf >= 0 || e.ferry || edgeCls(e) > 3) continue;
      major.add(e.from); major.add(e.to);
      const k = Math.min(e.from, e.to) + ':' + Math.max(e.from, e.to);
      if (seen.has(k)) continue;
      seen.add(k);
      const w = e.ri && e.ri.length ? roadW[e.ri[0]].w : 9;
      add(2, feat(T.AXIS, edgeCls(e), [simplify(e.pts, LODS[2].tol)], { c: Math.round(w * 10) }));
    }
    for (const e of g.edges) {
      if (e.pf < 0 || !major.has(e.from) || !major.has(e.to)) continue;
      const k = 'p' + Math.min(e.from, e.to) + ':' + Math.max(e.from, e.to);
      if (seen.has(k)) continue;
      seen.add(k);
      add(2, feat(T.AXIS, 3, [simplify(e.pts, LODS[2].tol)], { c: 90 }));
    }
    for (const e of g.edges) {
      if (!e.ferry) continue;
      const k = 'f' + Math.min(e.from, e.to) + ':' + Math.max(e.from, e.to);
      if (seen.has(k)) continue;
      seen.add(k);
      for (let lod = 0; lod < 3; lod++) add(lod, feat(T.FERRY, e.look === 'train' ? 1 : 0, [lod ? simplify(e.pts, LODS[lod].tol) : e.pts]));
    }
  }

  const ts = writeTiles(tiles, path.join(dir, 'vt'));
  const pois = buildPois(raw, world, prefabKind);
  fs.writeFileSync(path.join(dir, 'poi.json'), JSON.stringify({ world, generated: new Date().toISOString(), kinds: POI_KINDS, pois }));
  const labels = buildLabels(raw, world, axisPts, viewCls);
  fs.writeFileSync(path.join(dir, 'labels.json'), JSON.stringify({ world, generated: new Date().toISOString(), ...labels }));
  log(`${world} : carte v2 : ${ts.files} tuiles (${(ts.gzBytes / 1048576).toFixed(1)} Mo compressées), ${st.roads} routes, ${st.lanes} voies de carrefour, ${st.axes} traversées, ${st.areas + st.prefabPolys} zones, ${pois.length} POI, ${labels.shields.length} numéros de route, ${labels.places.length} noms (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  return { ...ts, pois: pois.length, shields: labels.shields.length, stats: st };
}

// ------------------------------------------------------------------ écriture RDT2
// "RDT2" | u32 version | u32 n | n éléments :
//   u8 type | u8 classe | u8 a | u8 b | u16 c | u16 d | u32 parties | u32 points | f32 bbox[4] | u32 longueur[parties] |
//   f32 pts[2*points]
function writeTiles(tiles, out) {
  let bytes = 0, files = 0, gzBytes = 0;
  fs.rmSync(out, { recursive: true, force: true });
  const index = { format: FORMAT, version: VERSION, lods: LODS.map((l, i) => ({ cell: l.cell, tiles: [...tiles[i].keys()].sort() })) };
  tiles.forEach((m, lod) => {
    const d = path.join(out, String(lod));
    fs.mkdirSync(d, { recursive: true });
    for (const [k, list] of m) {
      list.sort((a, b) => a.z - b.z);
      let size = 12;
      for (const f of list) { const np = f.parts.reduce((s, p) => s + p.length / 2, 0); size += 16 + 16 + 4 * f.parts.length + np * 8; }
      const buf = Buffer.alloc(size);
      buf.write(FORMAT, 0, 'latin1');
      buf.writeUInt32LE(VERSION, 4);
      buf.writeUInt32LE(list.length, 8);
      let o = 12;
      for (const f of list) {
        const np = f.parts.reduce((s, p) => s + p.length / 2, 0);
        buf.writeUInt8(f.type, o); buf.writeUInt8(f.cls, o + 1); buf.writeUInt8(f.a & 255, o + 2); buf.writeUInt8(f.b & 255, o + 3);
        buf.writeUInt16LE(Math.max(0, Math.min(65535, f.c)), o + 4); buf.writeUInt16LE(f.d & 65535, o + 6);
        buf.writeUInt32LE(f.parts.length, o + 8); buf.writeUInt32LE(np, o + 12); o += 16;
        for (const v of f.bb) { buf.writeFloatLE(v, o); o += 4; }
        for (const p of f.parts) { buf.writeUInt32LE(p.length / 2, o); o += 4; }
        for (const p of f.parts) for (const v of p) { buf.writeFloatLE(v, o); o += 4; }
      }
      const gz = zlib.gzipSync(buf, { level: 9 });
      fs.writeFileSync(path.join(d, `${k}.bin.gz`), gz);
      bytes += size; gzBytes += gz.length; files++;
    }
  });
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index));
  return { files, bytes, gzBytes };
}

// ------------------------------------------------------------------ POI
const POI_KINDS = {
  fuel: 'Station-service', parking: 'Parking', toll: 'Péage', service: 'Garage (réparation)', garage: 'Garage (entreprise)',
  dealer: 'Concession', recruit: 'Agence de recrutement', hotel: 'Hôtel', rest: 'Aire de repos', weigh: 'Station de pesage',
  company: 'Société', port: 'Port / ferry', train: 'Gare (train)', border: 'Frontière', city: 'Ville',
};
const SPAWN_KIND = { 3: 'fuel', 4: 'service', 5: 'rest', 6: 'weigh', 7: 'dealer', 8: 'hotel', 10: 'parking', 14: 'garage', 15: 'garage', 16: 'recruit', 100: 'parking' };
function buildPois(raw, world, prefabKind) {
  const out = [];
  const cities = raw.cities.filter((c) => c.name && Math.abs(c.x) < 1e6);
  const cityPos = cities.map((c) => ({ id: c.id, name: c.name, x: Number.isFinite(c.nx) ? c.nx : c.x + c.w / 2, z: Number.isFinite(c.nz) ? c.nz : c.z + c.h / 2 }));
  const cityOf = (x, z) => { let best = null, bd = 8000; for (const c of cityPos) { const d = Math.hypot(c.x - x, c.z - z); if (d < bd) { bd = d; best = c; } } return best; };
  const near = new Map(); // dédoublonnage : type -> grille de 60 m
  const push = (o) => {
    const key = `${o.k}|${Math.round(o.x / 60)}|${Math.round(o.z / 60)}`;
    if (near.has(key)) return;
    near.set(key, 1);
    const c = o.c === undefined ? cityOf(o.x, o.z) : null;
    out.push({ id: `${o.k}-${out.length}`, k: o.k, n: o.n || '', x: r2(o.x), z: r2(o.z), c: o.c !== undefined ? o.c : c ? c.name : '', ...(o.co ? { co: o.co } : {}) });
  };
  // points remarquables des prefabs (une entrée par type et par prefab : centre des points de ce type)
  const companyPrefab = new Set(raw.companies.map((c) => c.prefab));
  for (const p of raw.prefabs) {
    if (p.secret) continue;
    const by = new Map();
    for (const s of p.spawn || []) {
      const k = SPAWN_KIND[s[0]];
      if (!k) continue;
      if (k === 'parking' && companyPrefab.has(p.u)) continue; // places de la cour d'une société
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(s);
    }
    for (const [k, list] of by) {
      if (k === 'parking') { for (const s of list) push({ k, x: s[1], z: s[2] }); continue; }
      const x = list.reduce((a, s) => a + s[1], 0) / list.length, z = list.reduce((a, s) => a + s[2], 0) / list.length;
      push({ k, x, z });
    }
    const kind = prefabKind(p);
    if (kind === 'toll') push({ k: 'toll', x: p.x, z: p.z });
    else if (kind === 'border') push({ k: 'border', x: p.x, z: p.z });
  }
  for (const o of raw.overlays || []) {
    if (o[5]) continue; // secret
    if (o[0] === 'parking_ico') push({ k: 'parking', x: o[2], z: o[3] });
    else if (o[0] === 'toll_ico') push({ k: 'toll', x: o[2], z: o[3] });
  }
  for (const pt of raw.ports || []) push({ k: pt.train ? 'train' : 'port', x: pt.x, z: pt.z, n: '' });
  // sociétés (dépôts) : nom et ville du jeu (même source que depots.json et que les lieux de RoadDeck VTC)
  const cityName = new Map(raw.cities.map((c) => [c.id, c.name]));
  const seen = new Set();
  for (const c of raw.companies) {
    if (!c.company) continue;
    const key = `${c.company}|${Math.round(c.x)}|${Math.round(c.z)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const n = names.companyName(c.company, raw.companyNames[c.company] || c.company);
    if (!n) continue; // nom illisible : écarté
    out.push({ id: `company-${out.length}`, k: 'company', n, x: r2(c.x), z: r2(c.z), c: cityName.get(c.city) || (cityOf(c.x, c.z) || {}).name || '', co: c.company });
  }
  for (const c of cityPos) out.push({ id: `city-${c.id}`, k: 'city', n: c.name, x: r2(c.x), z: r2(c.z), c: c.name });
  return out;
}

// ------------------------------------------------------------------ étiquettes
// Numéros de route : overlays « route » de la carte du jeu (material/ui/map/road/road_<pays>_<numéro>.mat). Le mod
// peut réutiliser des panneaux d'autres pays : ils sont repris tels quels, comme sur la carte du jeu.
function shieldOf(name) {
  if (/_ico$/.test(name)) return null;
  const m = /^([a-z]{1,3})_(.+)$/.exec(name);
  const cc = m ? m[1] : '';
  let ref = (m ? m[2] : name).toUpperCase().replace(/_/g, ' ');
  if (!/[0-9]/.test(ref) || ref.length > 7) return null;
  // style : européenne (E), autoroute, nationale, départementale, autre
  let s = 'other';
  if (/^E\s?\d/.test(ref)) s = 'e';
  else if (/^(A|M)\d/.test(ref) || (cc === 'd' && /^A/.test(ref))) s = 'motorway';
  else if (/^(N|B|SS|DN|I)\s?\d/.test(ref)) s = 'national';
  else if (/^(D|C|R|L)\d/.test(ref)) s = 'local';
  return { cc, ref, s };
}
function buildLabels(raw, world, axisPts, viewCls) {
  const shields = [];
  for (const o of raw.overlays || []) {
    if (o[1] !== 0 || o[5]) continue;
    const sh = shieldOf(o[0]);
    if (!sh) continue;
    shields.push({ ...sh, x: r2(o[2]), z: r2(o[3]) });
  }
  // carte de mod (un seul pays) : les panneaux d'autres pays réutilisés par le mod (M5 britannique, E40 belge...)
  // afficheraient de faux numéros ; seuls ceux du pays majoritaire sont gardés
  if (world !== 'europe' && shields.length) {
    const n = {};
    for (const sh of shields) if (sh.cc) n[sh.cc] = (n[sh.cc] || 0) + 1;
    const main = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
    if (main) for (let i = shields.length - 1; i >= 0; i--) if (shields[i].cc !== main) shields.splice(i, 1);
  }
  // noms de lieux : villes (ordre d'importance : taille de la zone de ville, sinon ordre alphabétique)
  const places = raw.cities.filter((c) => c.name && Math.abs(c.x) < 1e6).map((c) => {
    const x = Number.isFinite(c.nx) ? c.nx : c.x + c.w / 2, z = Number.isFinite(c.nz) ? c.nz : c.z + c.h / 2;
    let name = c.name.replace(/\s+Arrondissement$/i, '').replace(/(\d+)(ème|e|er)\b/, (m, n, s) => `${n}${s === 'er' ? 'er' : 'e'}`);
    return { n: name, full: c.name, x: r2(x), z: r2(z), size: Math.round(Math.hypot(c.w || 0, c.h || 0)), k: /^Paris\b/.test(c.name) && /\d/.test(c.name) ? 'quarter' : 'city' };
  }).sort((a, b) => b.size - a.size || a.n.localeCompare(b.n, 'fr'));
  void axisPts; void viewCls;
  return { shields, places };
}

module.exports = { build, FORMAT, VERSION, LODS, T, AREA, POI_KINDS, roadCurve, shieldOf };
