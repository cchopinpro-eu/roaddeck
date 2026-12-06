#!/usr/bin/env node
'use strict';
// RoadDeck - diagnostic de l'accroche du camion et du suivi de l'itinéraire sous / sur les ponts.
//
//   node tools/diag-accroche.js [--world idf|europe] [--n 400] [--router <router.js> --guidance <guidance.js>]
//
// 1. Accroche (Router.snapStart, au calcul et à chaque recalcul) : on cherche les endroits où deux routes se
//    croisent vues de dessus avec au moins 4 m d'altitude d'écart (pont), et on y place le camion sur la route du
//    dessous puis sur celle du dessus (dans l'axe et à 3 m de l'axe, avec son cap, altitude du jeu + 1 m). Accroche
//    fausse = arête accrochée à plus de 3 m d'altitude de la route où roule le camion.
// 2. Suivi (Guidance._project) : itinéraires qui repassent au même endroit vu de dessus (bretelle en boucle qui passe
//    sur un pont au-dessus de la route d'où elle vient) ; on « roule » l'itinéraire (2 m à côté de l'axe) et on compte
//    les sauts en avant de plus de 100 m (manœuvres sautées, puis recalcul inutile).
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROUTER = path.resolve(opt('--router', path.join(__dirname, '..', 'router.js')));
const GUIDANCE = path.resolve(opt('--guidance', path.join(__dirname, '..', 'guidance.js')));
const MAP_DIR = path.join(__dirname, '..', 'data', 'map');
const WORLDS = opt('--world') ? [opt('--world')] : ['idf', 'europe'];
const NMAX = +opt('--n', 400);
const { pointAt } = require(path.join(__dirname, '..', 'router'));
const hdOf = (dx, dz) => { let h = Math.atan2(-dx, -dz) / (2 * Math.PI); if (h < 0) h += 1; return h; };

// Compteurs d'un monde ; opts : { n, Router, Guidance, mapDir } (utilisé aussi par test/autoroute.js).
function diagWorld(world, opts = {}) {
  const { n: NMAX = 400, mapDir = MAP_DIR } = opts;
  const Router = opts.Router || require(ROUTER).Router;
  const Guidance = opts.Guidance || require(GUIDANCE).Guidance;
  const buf = fs.readFileSync(path.join(mapDir, world, 'graph.bin'));
  const r = new Router();
  r.load(buf);
  // altitudes lues directement dans le graphe (indépendamment du routeur testé)
  const { decodeRdg } = require(path.join(__dirname, '..', 'rdgraph'));
  const g = decodeRdg(buf);
  const PY = new Float32Array(r.P.length / 2);
  { let k = 0; for (const e of g.edges) for (let j = 0; j < e.flat.length / 2; j++) PY[k++] = e.alt ? e.alt[j] * e.altScale : 0; }
  const altAt = (a, t) => PY[a] + (PY[a + 1] - PY[a]) * t;

  // ---- 1. croisements à deux niveaux
  const cross = [];
  const seenCell = new Set();
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const order = [];
  for (let e = 0; e < r.E; e++) if (!(r.eFlags[e] & 1) && r.eFrom[e] >= 0) order.push(e);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  for (const e of order) {
    if (cross.length >= NMAX) break;
    const st = r.pStart[e], c = r.pCount[e];
    for (let j = 0; j < c - 1 && cross.length < NMAX; j++) {
      const a = st + j;
      const x = (r.P[2 * a] + r.P[2 * a + 2]) / 2, z = (r.P[2 * a + 1] + r.P[2 * a + 3]) / 2, y = altAt(a, 0.5);
      const dx = r.P[2 * a + 2] - r.P[2 * a], dz = r.P[2 * a + 3] - r.P[2 * a + 1];
      if (Math.hypot(dx, dz) < 1) continue;
      let other = null;
      r._nearSegments(x, z, 4, (b) => {
        if (other || r.ptEdge[b] === e) return;
        const pr = r._project(b, x, z);
        if (pr.d > 2) return;
        const dy = altAt(b, pr.t) - y;
        if (Math.abs(dy) >= 4) other = { b, dy, pr };
      });
      if (!other) continue;
      const key = `${Math.round(x / 50)},${Math.round(z / 50)}`;
      if (seenCell.has(key)) continue;
      seenCell.add(key);
      cross.push({ e, a, x, z, y, hd: hdOf(dx, dz), nx: -dz / Math.hypot(dx, dz), nz: dx / Math.hypot(dx, dz), up: other.dy > 0 }); // up : l'autre route passe au-dessus
    }
  }
  let tests = 0, wrong2d = 0, wrongY = 0;
  const ex = [];
  for (const c of cross) {
    for (const off of [0, 3, -3]) {
      const x = c.x + c.nx * off, z = c.z + c.nz * off;
      tests++;
      const sn = r.snapStart(x, z, c.hd, c.y + 1);
      // altitude de l'arête accrochée au point accroché
      let bad = true;
      r._nearSegments(sn.x, sn.z, 1, (b) => { if (r.ptEdge[b] === sn.edge) { const pr = r._project(b, sn.x, sn.z); if (pr.d < 0.5 && Math.abs(altAt(b, pr.t) - c.y) <= 3) bad = false; } });
      if (bad) { wrongY++; if (ex.length < 5) ex.push(`(${x.toFixed(1)}, ${z.toFixed(1)}) y ${c.y.toFixed(1)} ${c.up ? 'sous un pont' : 'sur un pont'}`); }
      // même accroche sans altitude (comportement 2D)
      const s2 = r.snapStart(x, z, c.hd);
      let bad2 = true;
      r._nearSegments(s2.x, s2.z, 1, (b) => { if (r.ptEdge[b] === s2.edge) { const pr = r._project(b, s2.x, s2.z); if (pr.d < 0.5 && Math.abs(altAt(b, pr.t) - c.y) <= 3) bad2 = false; } });
      if (bad2) wrong2d++;
    }
  }

  // ---- 2. suivi : itinéraires qui repassent sous / sur eux-mêmes
  const fastE = order.filter((e) => r.eLen[e] > 100);
  let routes = 0, loops = 0, jumps = 0, recalcs = 0;
  for (let t = 0; t < NMAX * 20 && loops < NMAX / 4; t++) {
    const e0 = fastE[Math.floor(rnd() * fastE.length)], e1 = fastE[Math.floor(rnd() * fastE.length)];
    const p0 = r.pStart[e0] + (r.pCount[e0] >> 1), p1 = r.pStart[e1] + (r.pCount[e1] >> 1);
    const from = { x: r.P[2 * p0], z: r.P[2 * p0 + 1], hd: hdOf(r.P[2 * p0 + 2] - r.P[2 * p0], r.P[2 * p0 + 3] - r.P[2 * p0 + 1]) };
    const to = { x: r.P[2 * p1], z: r.P[2 * p1 + 1] };
    const d = Math.hypot(to.x - from.x, to.z - from.z);
    if (d < 1500 || d > 12000) continue;
    const route = r.route(from, to);
    if (!route.ok) continue;
    routes++;
    const { pts, cum } = route;
    const n = cum.length;
    // altitudes des points de l'itinéraire (depuis le graphe)
    const ys = new Array(n);
    for (let i = 0; i < n; i++) {
      let best = null;
      r._nearSegments(pts[2 * i], pts[2 * i + 1], 2, (b) => { const pr = r._project(b, pts[2 * i], pts[2 * i + 1]); if (pr.d < 0.3 && (!best || pr.d < best.d)) best = { d: pr.d, y: altAt(b, pr.t), b }; });
      ys[i] = best ? best.y : NaN;
    }
    // l'itinéraire repasse-t-il au même endroit (à 30-600 m d'intervalle, 4 m d'altitude d'écart) ?
    let loop = false;
    for (let i = 0; i < n && !loop; i += 2) for (let j = i + 1; j < n && cum[j] - cum[i] < 600; j++) {
      if (cum[j] - cum[i] < 30) continue;
      if (Math.hypot(pts[2 * i] - pts[2 * j], pts[2 * i + 1] - pts[2 * j + 1]) < 6 && Math.abs(ys[i] - ys[j]) >= 4) { loop = true; break; }
    }
    if (!loop) continue;
    loops++;
    const gd = new Guidance(r);
    gd.start({ ...to, name: 'diag' }, from);
    gd.route = route; gd.s = 0;
    let now = 1e6, jumped = false;
    for (let sTrue = 0; sTrue < route.length - 40; sTrue += 6) {
      const [x, z, i] = pointAt(pts, cum, sTrue);
      const [x2, z2] = pointAt(pts, cum, Math.min(route.length, sTrue + 4));
      const L = Math.hypot(x2 - x, z2 - z) || 1;
      const ox = -(z2 - z) / L * 2, oz = (x2 - x) / L * 2; // 2 m à droite de l'axe
      const y = ys[i] + 1;
      const snap = gd.update({ x: x + ox, z: z + oz, hd: hdOf(x2 - x, z2 - z), y }, (now += 250));
      if (!snap) break;
      if (gd.route !== route) { recalcs++; break; }
      if (snap.s - sTrue > 100) { if (!jumped && process.env.DIAG_DEBUG) console.log('     saut', snap.st, Math.round(sTrue), '->', snap.s, 'y', y.toFixed(1), 'ys là', (route.ys ? route.ys[pointAt(pts, cum, snap.s)[2]] : NaN), 'pos', Math.round(x), Math.round(z)); jumped = true; }
    }
    if (jumped) jumps++;
  }
  return { world, cross: cross.length, under: cross.filter((c) => c.up).length, tests, wrongY, wrong2d, ex, routes, loops, jumps, recalcs };
}

module.exports = { diagWorld };
if (require.main === module) {
  for (const world of WORLDS) {
    const d = diagWorld(world, { n: NMAX });
    console.log(`\n=== ${world} : ${d.cross} croisements à deux niveaux (${d.under} vus du dessous, ${d.cross - d.under} du dessus), ${d.tests} accroches`);
    console.log(`  accroche sur la mauvaise route : ${d.wrongY} avec l'altitude du camion, ${d.wrong2d} sans (vue de dessus seulement)`);
    for (const t of d.ex) console.log(`           ${t}`);
    console.log(`  suivi : ${d.routes} itinéraires, ${d.loops} repassent sous / sur eux-mêmes ; saut en avant de plus de 100 m : ${d.jumps} ; recalcul déclenché : ${d.recalcs}`);
  }
}
