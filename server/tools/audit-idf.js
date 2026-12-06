#!/usr/bin/env node
'use strict';
// RoadDeck - audit complet du guidage (manœuvres et formulations) sur la carte générée.
//
//   node tools/audit-idf.js                         (monde idf : tous les carrefours + 4 000 trajets)
//   node tools/audit-idf.js --world europe --trips 1500 --sweep 20000
//   node tools/audit-idf.js --detail 8 --json audit.json --md rapport.md
//   node tools/audit-idf.js --router <autre router.js>      (comparer avec une autre version)
//
// Deux familles de trajets :
//  1. balayage des carrefours : pour CHAQUE prefab routier (carrefour, rond-point, passage) et CHAQUE trajet interne
//     entrée -> sortie, un petit itinéraire est construit (route d'arrivée la plus droite sur ~150 m, le trajet du
//     prefab, route de départ la plus droite sur ~150 m) et passé au calcul des manœuvres du routeur (_build) ;
//  2. trajets aléatoires (graine fixe) entre dépôts, centres des villes et points de route quelconques (courses VTC,
//     livraisons), calculés par Router.route.
//
// Chaque manœuvre annoncée est classée (rond-point prefab, giratoire en tronçons, sortie / bretelle, fourche,
// carrefour, virage forcé, passage) et confrontée à une vérité tirée du graphe seul, indépendante de la logique
// d'annonce :
//  - rond-point réel : prefab dont les trajets contournent un îlot (au moins 25° à droite ET à gauche sur 60 % des
//    trajets courts, ou un trajet qui fait le tour) ou nommé comme tel ; anneau de tronçons à sens unique (boucle de
//    moins de 700 m, rayon 8 à 120 m, à peu près circulaire, au moins 3 branches) ;
//  - rue praticable : sortie d'où part une route qu'on peut emprunter (pas un sens unique entrant), qui n'est ni un
//    parking / dépôt / station (prefab non routier, voie « no_vehicles ») ni une impasse de moins de 120 m ;
//  - cap : changement de direction de l'itinéraire mesuré sur 15, 40 et 150 m de part et d'autre du carrefour.
// Incohérences comptées (voir CATS plus bas) avec des exemples géolocalisés (coordonnées monde x, z).
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROUTER = path.resolve(opt('--router', path.join(__dirname, '..', 'router.js')));
const MAP_DIR = path.resolve(opt('--map', process.env.ROADDECK_MAP_DIR || path.join(__dirname, '..', 'data', 'map')));
const WORLD = opt('--world', 'idf');
const DETAIL = +opt('--detail', 6);
const SEED = +opt('--seed', 1);
// --at x,z[,rayon] : seulement les carrefours autour de ce point, avec le détail de chaque passage (mise au point)
const AT = opt('--at') ? opt('--at').split(',').map(Number) : null;
const { Router, pointAt, angleDeg } = require(ROUTER);
const { decodeRdg } = require(path.join(__dirname, '..', 'rdgraph'));
const { islandShape } = require(path.join(__dirname, '..', 'roundshape'));

// Catégories d'incohérences (clé -> libellé)
const CATS = {
  A1: 'rond-point annoncé sans rond-point réel',
  A2: 'rond-point : numéro de sortie différent du comptage indépendant',
  A3: 'rond-point réel traversé (avec un vrai choix) non annoncé « rond-point »',
  B1: 'demi-tour annoncé sans demi-tour (cap < 140°)',
  C1: '« tournez / légèrement » sur une courbe continue (cap < 20° sur 15 et 40 m)',
  C2: 'côté annoncé opposé au virage réel',
  D1: 'annonce sans aucune autre rue praticable et cap < 40° (raccord, passage, parking)',
  D2: 'annonce dans un « passage » ou un raccord de voies (prefab à 2 nœuds, joint)',
  E1: '« restez / serrez » alors que l’autre branche n’est pas une rue praticable',
  F1: 'deux annonces à moins de 25 m (doublon)',
  G1: 'vrai virage (≥ 60°) à un carrefour avec choix, non annoncé',
  H1: '« n-ième à droite / à gauche » faux (rues comptées absentes, mauvais côté ou non praticables)',
  H2: '« n-ième » annoncé alors que la rue prise est la première',
  R1: 'anneau circulaire (giratoire possible) non reconnu par le routeur',
  R2: '« tournez / légèrement / restez » annoncé sur un rond-point ou un anneau de giratoire (au lieu de « au rond-point »)',
  T1: 'texte : ordinal en chiffres dans la phrase parlée',
  T2: 'texte : formulation de rond-point hors rond-point, ou « sortie » numérotée hors rond-point',
};

function load(world) {
  const buf = fs.readFileSync(path.join(MAP_DIR, world, 'graph.bin'));
  const g = decodeRdg(buf);
  const r = new Router();
  r.load(buf);
  try {
    const c = JSON.parse(fs.readFileSync(path.join(MAP_DIR, world, 'cities.json'), 'utf8'));
    r.setCities(c.cities || []);
  } catch {}
  return { g, r };
}

function zigzag(flat) {
  const n = flat.length / 2, cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(flat[2 * i] - flat[2 * i - 2], flat[2 * i + 1] - flat[2 * i - 1]));
  let i0 = 0, i1 = n - 1;
  while (i0 < n - 1 && cum[i0] < 6) i0++;
  while (i1 > 0 && cum[n - 1] - cum[i1] < 6) i1--;
  if (i1 - i0 < 2) return 0;
  const f = flat.slice(2 * i0, 2 * i1 + 2);
  let L = 0, R = 0, prev = null, lx = f[0], lz = f[1];
  for (let i = 2; i < f.length; i += 2) {
    const dx = f[i] - lx, dz = f[i + 1] - lz;
    if (Math.hypot(dx, dz) < 1.5) continue;
    if (prev) { const a = angleDeg(prev[0], prev[1], dx, dz); if (a > 0) R += a; else L -= a; }
    prev = [dx, dz]; lx = f[i]; lz = f[i + 1];
  }
  return Math.min(L, R) >= 25 ? (Math.max(L, R) >= 240 ? 2 : 1) : 0;
}

function audit(world, opts = {}) {
  const t0 = Date.now();
  const { g, r } = load(world);
  const big = world !== 'idf';
  const NTRIPS = +opt('--trips', opts.trips || (big ? 1500 : 4000));
  const SWEEP_MAX = +opt('--sweep', opts.sweep || (big ? 15000 : 1e9));
  const isPf = (e) => !!(r.eFlags[e] & 1);
  const pfTitle = (id) => ((r.prefabs.get(id) || {}).title || '?').replace(/^prefab2?\//, '').replace(/\.ppd$/, '');
  const fast = (c) => c === 1 || c === 2;

  // ---------------------------------------------------------------- vérités
  // ronds-points réels (prefabs)
  const zz = new Map();
  for (let e = 0; e < r.E; e++) {
    if (!isPf(e) || r.eFrom[e] < 0) continue;
    const k = r.ePrefab[e];
    let z = zz.get(k); if (!z) zz.set(k, (z = { n: 0, z: 0, loop: false, nodes: new Set(), lens: [] }));
    const flat = r.P.subarray(2 * r.pStart[e], 2 * (r.pStart[e] + r.pCount[e]));
    const zg = zigzag(flat);
    z.n++; if (zg) z.z++; if (zg === 2) z.loop = true; z.nodes.add(r.eFrom[e]); z.nodes.add(r.eTo[e]);
    z.lens.push(r.eLen[e]);
  }
  const trueRound = new Set();
  const pathsOf = (id) => { const a = []; for (let e = 0; e < r.E; e++) if (isPf(e) && r.ePrefab[e] === id) a.push(r.P.subarray(2 * r.pStart[e], 2 * (r.pStart[e] + r.pCount[e]))); return a; };
  for (const [id, p] of r.prefabs) {
    const z = zz.get(id);
    if (!z) continue;
    const t = p.title || '';
    const nonRoad = /gas|fuel|service|parking|depot|company|garage|dealer|bus_station|ports?\/|border|tollgate/.test(t);
    const titled = /\/(round_temp)\/|(^|[_/])(round|roundabout)([_.]|$)/.test(t) && !/\/fork_temp\/|(^|[/_-])(hw\d*|mw|motorway|highway|fork|merge|join|exit|ramp)([_.\-\d]|$)/.test(t);
    const shaped = !nonRoad && z.nodes.size >= 3 && z.n >= 3 && (z.z / z.n >= 0.6 || z.loop) && z.lens.sort((a, b) => a - b)[z.lens.length >> 1] < 200;
    // forme : il faut aussi un îlot central (vérifié à la main : sans îlot, ce sont des routes à double sens)
    if (titled ? z.nodes.size >= 3 : shaped && (() => { const sh = islandShape(pathsOf(id)); return sh.round && sh.r >= 5; })()) trueRound.add(id);
  }
  // anneaux de giratoire en tronçons (recherche indépendante de Router._findRings)
  // anneaux : boucles orientées courtes et circulaires ; twoWay : routes à double sens admises (anneaux mal modélisés)
  const findRings = (twoWay) => {
    const ringEdge = new Set(), cycles = [];
    const ok = (e) => r.eFrom[e] >= 0 && r.eTo[e] >= 0 && (isPf(e) || twoWay || r.eFlags[e] & 4) && r.eLen[e] < 400 && !(r.eFlags[e] & 8);
    for (let e0 = 0; e0 < r.E; e0++) {
      if (isPf(e0) || !(twoWay || r.eFlags[e0] & 4) || ringEdge.has(e0) || r.eFrom[e0] < 0 || r.eLen[e0] > 400 || r.eFlags[e0] & 8) continue;
      if (twoWay && Math.abs(r.eTurn[e0]) < 8 && r.eLen[e0] > 60) continue;
      const best = new Map([[r.eTo[e0], [r.eLen[e0], -1]]]);
      const todo = [r.eTo[e0]];
      while (todo.length) {
        const u = todo.shift(), [d, via] = best.get(u);
        const inE = via >= 0 ? via : e0;
        for (let k = r.out.start[u]; k < r.out.start[u + 1]; k++) {
          const f = r.out.list[k];
          if (!ok(f) || f === e0 || (r.eTo[f] === r.eFrom[inE] && r.eFrom[f] === r.eTo[inE])) continue;
          if (isPf(f) && isPf(inE) && r.ePrefab[f] === r.ePrefab[inE]) continue; // sortir et rentrer dans le même carrefour
          const nd = d + r.eLen[f];
          if (nd > 700) continue;
          const v = r.eTo[f];
          if (!best.has(v) || nd < best.get(v)[0]) { best.set(v, [nd, f]); todo.push(v); }
        }
      }
      if (!best.has(r.eFrom[e0])) continue;
      const cyc = [e0];
      for (let u = r.eFrom[e0], gd = 0; u !== r.eTo[e0] && gd < 200; gd++) { const f = best.get(u)[1]; if (f < 0) break; cyc.push(f); u = r.eFrom[f]; }
      if (cyc.length < 2) continue;
      cyc.splice(1, cyc.length - 1, ...cyc.slice(1).reverse()); // ordre de parcours
      const xs = [];
      for (const f of cyc) for (let j = r.pStart[f]; j < r.pStart[f] + r.pCount[f]; j++) xs.push([r.P[2 * j], r.P[2 * j + 1]]);
      const cx = xs.reduce((a, q) => a + q[0], 0) / xs.length, cz = xs.reduce((a, q) => a + q[1], 0) / xs.length;
      const rr = xs.map((q) => Math.hypot(q[0] - cx, q[1] - cz)), rm = rr.reduce((a, b) => a + b, 0) / rr.length;
      if (rm < 8 || rm > 120 || Math.min(...rr) < 0.65 * rm || Math.max(...rr) > 1.35 * rm) continue;
      // un seul sens de rotation (pas d'aller-retour)
      let sw = 0, back = 0, pa = null;
      for (const q of xs) { const an = Math.atan2(q[1] - cz, q[0] - cx); if (pa !== null) { let da = an - pa; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; sw += da; if (Math.sign(da) !== Math.sign(sw) && Math.abs(da) > 0.02) back += Math.abs(da); } pa = an; }
      if (Math.abs(sw) < 5.5 || back > 1.5) continue;
      // pas un pâté de maisons : un giratoire n'a ni coin franc (cap qui tourne de plus de 120° sur 16 m) ni contour
      // droit presque partout (plus de 50 % du périmètre où le cap varie de moins de 6° sur 10 m)
      {
        const rs = [xs[0]];
        let carry = 0;
        for (let i = 1; i < xs.length; i++) {
          const l = Math.hypot(xs[i][0] - xs[i - 1][0], xs[i][1] - xs[i - 1][1]);
          for (let t = 2 - carry; t <= l; t += 2) rs.push([xs[i - 1][0] + ((xs[i][0] - xs[i - 1][0]) * t) / l, xs[i - 1][1] + ((xs[i][1] - xs[i - 1][1]) * t) / l]);
          carry = (carry + l) % 2;
        }
        const hd = (i, k) => Math.atan2(rs[i + k][1] - rs[i][1], rs[i + k][0] - rs[i][0]);
        const dA = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return Math.abs(a) * 180 / Math.PI; };
        let corner = 0, straight = 0, tot = 0;
        for (let i = 0; i + 12 < rs.length; i++) corner = Math.max(corner, dA(hd(i + 8, 4) - hd(i, 4)));
        for (let i = 0; i + 10 < rs.length; i++) { tot++; if (dA(hd(i + 5, 5) - hd(i, 5)) < 6) straight++; }
        if ((corner > 120 && rm > 30) || straight > 0.5 * tot) continue;
      }
      const nodes = new Set(cyc.flatMap((f) => [r.eFrom[f], r.eTo[f]]));
      let br = 0;
      for (const v of nodes) {
        let b = false;
        for (let k = r.out.start[v]; k < r.out.start[v + 1]; k++) if (!cyc.includes(r.out.list[k]) && !nodes.has(r.eTo[r.out.list[k]])) b = true;
        for (let k = r.inn.start[v]; k < r.inn.start[v + 1]; k++) if (!cyc.includes(r.inn.list[k]) && !nodes.has(r.eFrom[r.inn.list[k]])) b = true;
        if (b) br++;
      }
      if (br < 3) continue;
      for (const f of cyc) ringEdge.add(f);
      cycles.push({ x: cx, z: cz, r: rm, edges: cyc });
    }
    return { ringEdge, cycles };
  };
  const trueRingEdge = findRings(false).ringEdge;
  if (process.env.AUDIT_DEBUG) console.log('anneaux', trueRingEdge.size);
  // anneaux non reconnus par le routeur (ni anneau Router._findRings, ni rond-point prefab)
  const unknownRings = [];
  for (const c of findRings(true).cycles) {
    const pfs = new Set(c.edges.filter(isPf).map((e) => r.ePrefab[e]));
    if ([...pfs].some((p) => r.roundPrefabs.has(p))) continue;
    if (c.edges.every((e) => isPf(e) || (r.ringOf && r.ringOf[e] >= 0))) continue;
    if (unknownRings.some((q) => Math.hypot(q.x - c.x, q.z - c.z) < 20)) continue;
    // plus d'un quart du tour en routes à double sens : un pâté de maisons ou une boucle de rues (vérifié sur les
    // tracés d'europe), pas un giratoire mal modélisé
    let L2 = 0, Lt = 0;
    for (const e of c.edges) { Lt += r.eLen[e]; if (!isPf(e) && !(r.eFlags[e] & 4)) L2 += r.eLen[e]; }
    if (L2 > 0.25 * Lt) continue;
    unknownRings.push(c);
  }
  const anyRingEdge = new Set(trueRingEdge);
  for (const c of unknownRings) for (const e of c.edges) anyRingEdge.add(e);
  const ringNodes = new Set();
  for (const e of trueRingEdge) { ringNodes.add(r.eFrom[e]); ringNodes.add(r.eTo[e]); }

  // rue praticable au départ du nœud node (hors du prefab pf) : { ok, why, dx, dz, cls }
  const brCache = new Map();
  const branch = (node, pf, only) => {
    const key = node + ':' + pf + ':' + (only ?? '');
    if (brCache.has(key)) return brCache.get(key);
    let res = { ok: false, why: 'impasse ou sens interdit' };
    const outs = [];
    if (only !== undefined) outs.push(only);
    else for (let k = r.out.start[node]; k < r.out.start[node + 1]; k++) { const f = r.out.list[k]; if (r._prefabOf(f) !== pf) outs.push(f); }
    if (outs.length) {
      const usable = outs.filter((f) => !(r.eFlags[f] & 8) && !(!isPf(f) && r.eClass[f] === 6));
      if (!usable.length) res = { ok: false, why: 'parking, dépôt ou voie non routière' };
      else {
        // impasse : on doit pouvoir rouler au moins 120 m (sans demi-tour, hors zones non routières)
        let reach = 0;
        const stack = usable.map((f) => [f, r.eLen[f], 0]);
        const seen = new Set();
        while (stack.length && reach < 120) {
          const [e, d, depth] = stack.pop();
          if (d > reach) reach = d;
          if (seen.has(e) || depth > 30) continue;
          seen.add(e);
          const v = r.eTo[e];
          for (let k = r.out.start[v]; k < r.out.start[v + 1]; k++) {
            const f = r.out.list[k];
            if ((r.eTo[f] === r.eFrom[e] && r.eFrom[f] === r.eTo[e]) || r.eFlags[f] & 8) continue;
            if (isPf(f) && isPf(e) && r.ePrefab[f] === r.ePrefab[e]) continue; // ressortir du même prefab = demi-tour
            stack.push([f, d + r.eLen[f], depth + 1]);
          }
        }
        if (reach < 120) res = { ok: false, why: 'impasse' };
        else {
          let f = usable.find((x) => !isPf(x)) ?? usable[0];
          // direction : point à ~30 m en suivant la route la plus droite
          let acc = 0, e = f, guard = 0;
          while (acc + r.eLen[e] < 30 && guard++ < 10) {
            acc += r.eLen[e];
            const v = r.eTo[e];
            let best = -1, bA = 1e9;
            for (let k = r.out.start[v]; k < r.out.start[v + 1]; k++) {
              const q = r.out.list[k];
              if (r.eTo[q] === r.eFrom[e]) continue;
              const a = Math.abs(angleDeg(r.edx[e], r.edz[e], r.sdx[q], r.sdz[q]));
              if (a < bA) { bA = a; best = q; }
            }
            if (best < 0) break;
            e = best;
          }
          const s = r.pStart[e], c = r.pCount[e];
          const cum = [0];
          for (let i = 1; i < c; i++) cum.push(cum[i - 1] + Math.hypot(r.P[2 * (s + i)] - r.P[2 * (s + i - 1)], r.P[2 * (s + i) + 1] - r.P[2 * (s + i - 1) + 1]));
          const [fx, fz] = pointAt(r.P.subarray(2 * s, 2 * (s + c)), cum, Math.min(cum[c - 1], 30 - acc));
          res = { ok: true, dx: fx - r.nx[node], dz: fz - r.nz[node], fx, fz, cls: isPf(f) ? 0 : r.eClass[f] };
        }
      }
    }
    brCache.set(key, res);
    return res;
  };

  // ---------------------------------------------------------------- analyse d'un itinéraire
  const res = { world, trips: { sweep: 0, random: 0 }, km: 0, mans: 0, byClass: {}, byType: {}, cats: {}, samples: {}, phrases: {} };
  const TRACE = process.env.AUDIT_TRACE ? process.env.AUDIT_TRACE.split(',').map(Number) : null;
  const add = (cat, item) => {
    res.cats[cat] = (res.cats[cat] || 0) + 1; (res.samples[cat] = res.samples[cat] || []).push(item);
    // AUDIT_TRACE=x,z : détail de la décision du routeur pour une manœuvre fautive à moins de 3 m
    if (TRACE && Math.hypot(item.x - TRACE[0], item.z - TRACE[1]) < 3 && item.dbg && !item.dbg.traced) {
      item.dbg.traced = true;
      const d = item.dbg.dec;
      console.log(cat, item.type, item.text, 'prefabs', item.dbg.prefabs.map(pfTitle).join(' + '));
      if (item.man && item.man.side) {
        console.log('   rues du routeur (abscisses) :', item.man.side.join(', '), '; manœuvre à', item.man.s);
        for (const U of item.units) if (U.sOut <= item.dbg.sIn + 0.5 && U.sOut >= item.dbg.sIn - 250) {
          console.log('   audit : unité', pfTitle(U.prefab), 'sIn', Math.round(U.sIn), 'branches', U.alts.map((b) => Math.round(b.a)).join(','), 'écartées', U.bad.map((b) => b.why).join(','), 'entrée', U.entry, 'prise', U.chosen);
          for (const x of r._exits(U.entry, U.prefab)) {
            const b = r._branchDir(x.node, U.prefab), ab = branch(x.node, U.prefab);
            console.log('      sortie', x.node, `(${r1(r.nx[x.node])}, ${r1(r.nz[x.node])})`, 'routeur', b ? Math.round(angleDeg(U.din[0], U.din[1], b.dx, b.dz)) + '° ' + r1(b.fx) + ',' + r1(b.fz) : 'non', '; audit', ab.ok ? Math.round(angleDeg(U.din[0], U.din[1], ab.dx, ab.dz)) + '° ' + r1(ab.fx) + ',' + r1(ab.fz) : ab.why);
          }
        }
      }
      if (d) for (const b of d.alts) console.log('   autre branche nœud', b.node, `(${r1(r.nx[b.node])}, ${r1(r.nz[b.node])})`, 'angle', Math.round(b.a), 'vers', r1(b.fx), r1(b.fz), 'prefab', pfTitle(d.prefab));
    }
  };
  const r1 = (v) => Math.round(v * 10) / 10;

  const unitsOf = (ids) => {
    const units = [];
    for (let i = 0; i < ids.length; i++) {
      const pf = r._prefabOf(ids[i]);
      if (!pf) continue;
      const last = units[units.length - 1];
      if (last && last.prefab === pf && last.i1 === i - 1) { last.i1 = i; continue; }
      units.push({ prefab: pf, i0: i, i1: i });
    }
    return units;
  };

  // judge : indices d'unités à juger (balayage : seulement le prefab balayé) ; null = toutes
  const check = (route, legsS, origin, judgeLeg) => {
    const ids = route.edgeIds;
    const { pts, cum, length } = route;
    const head = (s0, s1, D) => {
      const u = pointAt(pts, cum, Math.max(0, s0 - D)), v = pointAt(pts, cum, s0);
      const w = pointAt(pts, cum, s1), x = pointAt(pts, cum, Math.min(length, s1 + D));
      if (Math.hypot(v[0] - u[0], v[1] - u[1]) < 2 || Math.hypot(x[0] - w[0], x[1] - w[1]) < 2) return NaN;
      return angleDeg(v[0] - u[0], v[1] - u[1], x[0] - w[0], x[1] - w[1]);
    };
    const units = unitsOf(ids);
    // census de chaque unité : branches praticables depuis l'entrée
    // sortie qui ramène sur la route d'arrivée (demi-tour) : la route qui en part est l'inverse de celle d'arrivée
    // (ou, sans route d'arrivée connue, sortie à moins de 12 m de l'entrée)
    const backTo = (v, U) => {
      if (v === U.entry) return true;
      const a = U.i0 > 0 ? ids[U.i0 - 1] : -1;
      if (a < 0 || isPf(a)) return Math.hypot(r.nx[v] - r.nx[U.entry], r.nz[v] - r.nz[U.entry]) < 12;
      for (let k = r.out.start[v]; k < r.out.start[v + 1]; k++) { const f = r.out.list[k]; if (r.eTo[f] === r.eFrom[a] && r.eFrom[f] === r.eTo[a]) return true; }
      return false;
    };
    for (const U of units) {
      U.entry = r.eFrom[ids[U.i0]]; U.chosen = r.eTo[ids[U.i1]];
      U.sIn = legsS[U.i0]; U.sOut = U.i1 + 1 < legsS.length ? legsS[U.i1 + 1] : length;
      const din = (() => { const a = pointAt(pts, cum, Math.max(0, U.sIn - 30)), b = pointAt(pts, cum, U.sIn); return [b[0] - a[0], b[1] - a[1]]; })();
      U.din = din;
      const exits = new Set();
      for (let k = r.out.start[U.entry]; k < r.out.start[U.entry + 1]; k++) { const f = r.out.list[k]; if (r._prefabOf(f) === U.prefab) exits.add(r.eTo[f]); }
      U.alts = []; U.bad = [];
      const cb = branch(U.chosen, U.prefab);
      const cpos = cb.ok ? [cb.fx, cb.fz] : [r.nx[U.chosen], r.nz[U.chosen]];
      for (const v of exits) {
        if (v === U.chosen) continue;
        const b = branch(v, U.prefab);
        if (backTo(v, U)) continue; // demi-tour vers l'arrivée
        if (!b.ok) { U.bad.push({ node: v, why: b.why }); continue; }
        const a = angleDeg(din[0], din[1], b.dx, b.dz);
        if (Math.abs(a) > 150) continue;
        if (Math.hypot(b.fx - cpos[0], b.fz - cpos[1]) < 12) continue; // même route (plusieurs voies)
        if (U.alts.some((o) => Math.hypot(o.fx - b.fx, o.fz - b.fz) < 12)) continue;
        U.alts.push({ node: v, a, fx: b.fx, fz: b.fz, cls: b.cls });
      }
      U.round = trueRound.has(U.prefab);
      U.passage = r.passPrefabs.has(U.prefab);
      U.kind = (r.prefabs.get(U.prefab) || {}).kind || '';
    }
    const covered = new Set();
    const mans = route.maneuvers.filter((m) => m.type !== 'arrive' && m.dbg);
    for (let mi = 0; mi < mans.length; mi++) {
      const m = mans[mi];
      const d = m.dbg;
      const us = units.filter((U) => U.i0 >= d.i0 && U.i1 <= d.i1);
      for (const U of us) covered.add(U);
      if (judgeLeg !== null && !(d.i0 <= judgeLeg && judgeLeg <= d.i1)) continue;
      res.mans++;
      const h15 = head(d.sIn, d.sOut, 15), h40 = head(d.sIn, d.sOut, 40), h150 = head(d.sIn, d.sOut, 150);
      let onRing = false;
      let onAny = false;
      for (let k = d.i0; k <= d.i1; k++) { if (trueRingEdge.has(ids[k])) onRing = true; if (anyRingEdge.has(ids[k])) onAny = true; }
      const clsBefore = (() => { for (let k = d.i0 - 1; k >= 0; k--) if (!isPf(ids[k])) return r.eClass[ids[k]]; return 0; })();
      const clsAfter = (() => { for (let k = d.i1 + 1; k < ids.length; k++) if (!isPf(ids[k])) return r.eClass[ids[k]]; return 0; })();
      const alts = us.reduce((n, U) => n + U.alts.length, 0);
      const bad = us.flatMap((U) => U.bad.map((b) => b.why));
      const item = { x: m.x, z: m.z, type: m.type + (m.exit ? '#' + m.exit : '') + (m.nth ? ' n' + m.nth : ''), text: m.text, h15: Math.round(h15), h40: Math.round(h40), h150: Math.round(h150),
        pf: [...new Set(us.map((U) => pfTitle(U.prefab)))].join(' + ') || (onRing ? 'anneau' : '?'), alts, bad: bad.join(', '), origin };
      if (TRACE) { Object.defineProperty(item, 'dbg', { value: d }); Object.defineProperty(item, 'man', { value: m }); Object.defineProperty(item, 'units', { value: units }); }
      // classe de la manœuvre
      let klass;
      if (m.type === 'roundabout') klass = onRing ? 'giratoire en tronçons' : us.some((U) => U.round) ? 'rond-point (prefab)' : 'rond-point (?)';
      else if (us.length && us.every((U) => U.passage)) klass = 'passage / raccord';
      else if (fast(clsBefore) && !fast(clsAfter)) klass = 'sortie / bretelle';
      else if (/^keep-/.test(m.type) || m.type === 'exit-left' || m.type === 'exit-right') klass = 'fourche / sortie';
      else if (m.forced) klass = 'virage sans autre choix';
      else klass = 'carrefour';
      res.byClass[klass] = (res.byClass[klass] || 0) + 1;
      res.byType[item.type.split(' ')[0]] = (res.byType[item.type.split(' ')[0]] || 0) + 1;
      const ph = m.text;
      res.phrases[ph] = (res.phrases[ph] || 0) + 1;

      // A1 / A2 : rond-point
      if (m.type === 'roundabout') {
        if (!onRing && !us.some((U) => U.round)) add('A1', item);
        else if (m.exit) {
          const exp = onRing ? ringExitCount(route, d) : prefabExitCount(us.find((U) => U.round), route);
          if (exp && exp !== m.exit) add('A2', { ...item, type: `${item.type} (attendu ${exp})` });
        }
      }
      if ((onAny || us.some((U) => U.round)) && m.type !== 'roundabout') add('R2', item);
      // B1 : demi-tour
      if (m.type === 'uturn' && Math.abs(h40) < 140) add('B1', item);
      // C1 / C2 : virage
      const turnish = /^(left|right|sharp-|slight-)/.test(m.type) || m.type === 'uturn';
      if (turnish && Math.abs(h40) < 20 && Math.abs(h15) < 20 && m.type !== 'uturn') add('C1', item);
      const side = /left/.test(m.type) ? -1 : /right/.test(m.type) ? 1 : 0;
      if (turnish && side && Number.isFinite(h40) && Math.abs(h40) >= 25 && Math.sign(h40) !== side && m.type !== 'uturn' && Math.abs(h40) < 170) add('C2', item);
      // D1 / D2 : annonce sans choix
      if (m.type !== 'roundabout' && alts === 0 && Math.abs(h40) < 40 && Math.abs(h15) < 40) add('D1', item);
      if (m.type !== 'roundabout' && !onRing && us.length && us.every((U) => U.passage || /joint|_passage|bridge/.test(pfTitle(U.prefab)) && U.alts.length === 0)) add('D2', item);
      // E1 : « restez / serrez » sans vraie autre branche
      if (/^keep-/.test(m.type) && alts === 0) add('E1', item);
      // F1 : doublons
      if (mi > 0 && m.s - mans[mi - 1].s < 25) add('F1', { ...item, type: `${mans[mi - 1].type} puis ${item.type}` });
      // H : n-ième rue
      if (m.nth && m.nth >= 2) {
        const sideSign = /right/.test(m.type) ? 1 : -1;
        const list = sideStreetsBefore(route, units, d, sideSign);
        if (list.length < m.nth - 1) {
          const it2 = { ...item, type: `${item.type} (rues comptées : ${list.length})` };
          if (TRACE) for (const k of ['dbg', 'man', 'units']) Object.defineProperty(it2, k, { value: item[k] });
          add('H1', it2);
        }
      }
      if (m.nth === 1) add('H2', item);
      // T : textes
      if (/\d+\s*(e|re|er|ème)\b/.test(m.text)) add('T1', item);
      if ((/rond-point/i.test(m.text) && m.type !== 'roundabout') || (/\bsortie\b/.test(m.text) && /\d|première|deuxième|troisième|quatrième|cinquième/.test(m.text) && m.type !== 'roundabout' && !m.nth)) add('T2', item);
    }
    // A3 / G1 : manqués
    for (const U of units) {
      if (covered.has(U) || U.passage) continue;
      if (judgeLeg !== null && !(U.i0 <= judgeLeg && judgeLeg <= U.i1)) continue;
      if (U.i0 === 0 || U.i1 === ids.length - 1) continue; // départ / arrivée dans le carrefour
      if (r.restrictedPrefabs.has(U.prefab)) continue;
      // trajet qui se termine sur l'anneau d'un giratoire (balayage court) : la manœuvre du giratoire n'existe pas encore
      if (ringNodes.has(U.entry) && ids.slice(U.i1 + 1).every((f) => isPf(f) || trueRingEdge.has(f))) continue;
      const h40 = head(U.sIn, U.sOut, 40), h15 = head(U.sIn, U.sOut, 15);
      const item = { x: r1(r.nx[U.entry]), z: r1(r.nz[U.entry]), type: '(rien)', text: '', h15: Math.round(h15), h40: Math.round(h40), h150: 0, pf: pfTitle(U.prefab), alts: U.alts.length, bad: '', origin };
      if (U.round && U.alts.length) add('A3', item);
      else if (U.alts.length && Math.abs(h40) >= 60 && Math.abs(h15) >= 45) add('G1', item);
    }
  };

  // rues praticables du côté sideSign (1 droite, -1 gauche) passées avant la manœuvre, dans les 250 m qui précèdent
  const sideStreetsBefore = (route, units, d, sideSign) => {
    const list = [];
    for (const U of units) {
      if (U.sOut > d.sIn + 0.5 || U.sOut < d.sIn - 250) continue;
      for (const b of U.alts) if (Math.sign(b.a) === sideSign && Math.abs(b.a) >= 30 && Math.abs(b.a) <= 120) list.push(U.sIn);
    }
    return list;
  };
  // sortie d'un rond-point prefab, comptée autour du centre des trajets du prefab, dans le sens de circulation
  const prefabExitCount = (U, route) => {
    if (!U) return 0;
    let cx = 0, cz = 0, n = 0;
    for (let e = 0; e < r.E; e++) {
      if (r.ePrefab[e] !== U.prefab || !isPf(e)) continue;
      for (let j = r.pStart[e]; j < r.pStart[e] + r.pCount[e]; j++) { cx += r.P[2 * j]; cz += r.P[2 * j + 1]; n++; }
    }
    if (!n) return 0;
    cx /= n; cz /= n;
    const ang = (x, z) => Math.atan2(z - cz, x - cx);
    // sens de rotation : balayage du trajet emprunté
    let sweep = 0;
    for (let k = U.i0; k <= U.i1; k++) {
      const e = route.edgeIds[k];
      let pa = null;
      for (let j = r.pStart[e]; j < r.pStart[e] + r.pCount[e]; j++) {
        const a = ang(r.P[2 * j], r.P[2 * j + 1]);
        if (pa !== null) { let da = a - pa; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; sweep += da; }
        pa = a;
      }
    }
    const dirS = sweep >= 0 ? 1 : -1;
    const a0 = ang(r.nx[U.entry], r.nz[U.entry]);
    const pos = (v) => { let da = (ang(r.nx[v], r.nz[v]) - a0) * dirS; while (da <= 0.15) da += 2 * Math.PI; return da; };
    const near = (v) => Math.hypot(r.nx[v] - r.nx[U.entry], r.nz[v] - r.nz[U.entry]) < 12;
    const list = [{ node: U.chosen, k: near(U.chosen) ? 2 * Math.PI : pos(U.chosen), chosen: true }];
    // sorties comptées : toutes les branches d'où part une route (même une impasse ou l'entrée d'un dépôt : le
    // conducteur les voit) ; pas les bras du prefab sans route
    const seenN = new Set([U.chosen]);
    for (let k = r.out.start[U.entry]; k < r.out.start[U.entry + 1]; k++) {
      const f = r.out.list[k];
      if (r.ePrefab[f] !== U.prefab || !isPf(f)) continue;
      const v = r.eTo[f];
      if (seenN.has(v) || near(v)) continue;
      seenN.add(v);
      let arm = false;
      for (let q = r.out.start[v]; q < r.out.start[v + 1]; q++) if (r._prefabOf(r.out.list[q]) !== U.prefab) arm = true;
      if (arm) list.push({ node: v, k: pos(v) });
    }
    list.sort((p, q) => p.k - q.k);
    const groups = [];
    for (const x of list) {
      const g0 = groups.find((q) => Math.hypot(r.nx[q.node] - r.nx[x.node], r.nz[q.node] - r.nz[x.node]) < 12);
      if (g0) { if (x.chosen) g0.chosen = true; } else groups.push({ ...x });
    }
    return groups.findIndex((q) => q.chosen) + 1;
  };
  // sortie d'un anneau en tronçons : branches praticables rencontrées le long de l'anneau
  const ringExitCount = (route, d) => {
    const ids = route.edgeIds;
    let kF = -1, kL = -1;
    for (let k = d.i0; k <= d.i1; k++) if (trueRingEdge.has(ids[k])) { if (kF < 0) kF = k; kL = k; }
    if (kF < 0 || kL + 1 >= ids.length) return 0;
    const entryNode = r.eFrom[ids[Math.max(0, d.i0)]];
    const groups = [];
    const addPos = (x, z, chosen) => {
      const g0 = groups.find((q) => Math.hypot(q[0] - x, q[1] - z) < 12);
      if (g0) { if (chosen) g0[2] = true; } else groups.push([x, z, chosen]);
    };
    for (let k = kF; k <= kL; k++) {
      if (k === kF && k === 0) continue;
      const u = r.eFrom[ids[k]];
      for (let q = r.out.start[u]; q < r.out.start[u + 1]; q++) {
        const f = r.out.list[q];
        if (trueRingEdge.has(f) || ringNodes.has(r.eTo[f]) || f === ids[k]) continue;
        if (k > 0 && r.eTo[f] === r.eFrom[ids[k - 1]] && r.eFrom[f] === r.eTo[ids[k - 1]]) continue;
        if (isPf(f)) { let arm = false; for (let q = r.out.start[r.eTo[f]]; q < r.out.start[r.eTo[f] + 1]; q++) if (r._prefabOf(r.out.list[q]) !== r.ePrefab[f]) arm = true; if (!arm) continue; }
        if (Math.hypot(r.nx[r.eTo[f]] - r.nx[entryNode], r.nz[r.eTo[f]] - r.nz[entryNode]) < 15) continue;
        addPos(r.nx[r.eTo[f]], r.nz[r.eTo[f]], false);
      }
    }
    const ex = ids[kL + 1];
    addPos(r.nx[r.eTo[ex]], r.nz[r.eTo[ex]], true);
    return groups.findIndex((q) => q[2]) + 1;
  };

  // ---------------------------------------------------------------- 1. balayage des carrefours
  const legsFor = (ids) => ids.map((e) => ({ edge: e, a: 0, b: r.eLen[e] }));
  const straightest = (e, forward) => {
    // forward : arête suivante la plus droite ; sinon : précédente
    const v = forward ? r.eTo[e] : r.eFrom[e];
    const adj = forward ? r.out : r.inn;
    let best = -1, bA = 1e9;
    for (let k = adj.start[v]; k < adj.start[v + 1]; k++) {
      const f = adj.list[k];
      if (r.eFlags[f] & 8 || (r.eFrom[f] === r.eTo[e] && r.eTo[f] === r.eFrom[e])) continue;
      const a = forward ? Math.abs(angleDeg(r.edx[e], r.edz[e], r.sdx[f], r.sdz[f])) : Math.abs(angleDeg(r.edx[f], r.edz[f], r.sdx[e], r.sdz[e]));
      const pen = isPf(f) && !r.passPrefabs.has(r.ePrefab[f]) ? 15 : 0;
      if (a + pen < bA) { bA = a + pen; best = f; }
    }
    return bA < 100 ? best : -1;
  };
  const sweepPf = [];
  for (const [id, p] of r.prefabs) if (!r.restrictedPrefabs.has(id) && zz.has(id)) sweepPf.push(id);
  let sweepEdges = [];
  for (let e = 0; e < r.E; e++) if (isPf(e) && r.eFrom[e] >= 0 && !(r.eFlags[e] & 8) && !r.restrictedPrefabs.has(r.ePrefab[e])) sweepEdges.push(e);
  if (AT) {
    const R = AT[2] || 40;
    sweepEdges = sweepEdges.filter((e) => { const c = r._center(r.ePrefab[e]); return Math.hypot(c.x - AT[0], c.z - AT[1]) < R; });
  }
  if (sweepEdges.length > SWEEP_MAX) {
    let s = SEED * 31 + 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = sweepEdges.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [sweepEdges[i], sweepEdges[j]] = [sweepEdges[j], sweepEdges[i]]; }
    sweepEdges = sweepEdges.slice(0, SWEEP_MAX);
  }
  for (const e of sweepEdges) {
    // arrivée : prédécesseurs hors du prefab (une ou deux routes d'arrivée)
    const ins = [];
    for (let k = r.inn.start[r.eFrom[e]]; k < r.inn.start[r.eFrom[e] + 1]; k++) {
      const f = r.inn.list[k];
      if (r._prefabOf(f) === r.ePrefab[e] || r.eFlags[f] & 8) continue;
      ins.push(f);
    }
    for (const f0 of ins.slice(0, 2)) {
      const back = [f0];
      let L = r.eLen[f0];
      while (L < 160 && back.length < 12) { const p = straightest(back[back.length - 1], false); if (p < 0 || back.includes(p)) break; back.push(p); L += r.eLen[p]; }
      const fwd = [];
      let f1 = -1;
      for (let k = r.out.start[r.eTo[e]]; k < r.out.start[r.eTo[e] + 1]; k++) { const q = r.out.list[k]; if (r._prefabOf(q) !== r.ePrefab[e] && !(r.eFlags[q] & 8)) { if (f1 < 0 || (isPf(f1) && !isPf(q))) f1 = q; } }
      if (f1 < 0) continue;
      fwd.push(f1); L = r.eLen[f1];
      while (L < 160 && fwd.length < 12) { const q = straightest(fwd[fwd.length - 1], true); if (q < 0 || fwd.includes(q)) break; fwd.push(q); L += r.eLen[q]; }
      const ids = [...back.reverse(), e, ...fwd];
      const legs = legsFor(ids);
      const a0 = r.pStart[ids[0]], bN = r.pStart[ids[ids.length - 1]] + r.pCount[ids[ids.length - 1]] - 1;
      let route;
      try {
        route = r._build(legs, { x: r.P[2 * a0], z: r.P[2 * a0 + 1], dist: 0 }, { x: r.P[2 * bN], z: r.P[2 * bN + 1], dist: 0 });
      } catch (err) { continue; }
      route.edgeIds = ids;
      // abscisse de début de chaque étape (recalculée : _build ne la renvoie pas)
      const legsS = [];
      let s = 0;
      for (const id of ids) { legsS.push(s); s += r.eLen[id]; }
      // _build lisse les carrefours en étoile : abscisses légèrement différentes, on recale sur la longueur totale
      const k = route.length / (s || 1);
      for (let i = 0; i < legsS.length; i++) legsS[i] *= k;
      res.trips.sweep++;
      check(route, legsS, 'balayage', back.length);
      if (AT) {
        const ms = route.maneuvers.filter((m) => m.type !== 'arrive' && m.dbg && m.dbg.i0 <= back.length && back.length <= m.dbg.i1);
        if (process.env.AUDIT_DEBUG && !ms.length) {
          const ex = r._exits(r.eFrom[e], r.ePrefab[e]);
          console.log('   après :', fwd.map((q) => `${q}${isPf(q) ? 'p' : ''}:${Math.round(r.eLen[q])}m`).join(' '), '; sorties :', ex.map((x) => { const b = r._branchDir(x.node, r.ePrefab[e]); return `${x.node}${b ? '' : '(non)'}`; }).join(' '));
          const dd = r._decision(legs, legsS, { i0: back.length, i1: back.length, prefab: r.ePrefab[e] }, route);
          if (dd) console.log('   décision : ac', Math.round(dd.ac), 'naturel', dd.natural, 'autres', dd.alts.map((b) => Math.round(b.a)).join(','), 'entrée', r.nx[r.eFrom[e]].toFixed(1), r.nz[r.eFrom[e]].toFixed(1));
        }
        console.log(`${pfTitle(r.ePrefab[e])} ${r.eFrom[e]} -> ${r.eTo[e]} (arrivée par ${r1(r.nx[r.eFrom[f0]])}, ${r1(r.nz[r.eFrom[f0]])}) : ${ms.map((m) => `${m.type}${m.exit ? '#' + m.exit : ''}${m.nth ? ' n' + m.nth : ''} « ${m.text} »${m.lanes ? ' voies ' + JSON.stringify(m.lanes) : ''}`).join(' ; ') || '(rien)'}`);
      }
    }
  }

  // ---------------------------------------------------------------- 2. trajets aléatoires
  let seed = SEED * 7919 + 13 + world.length;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const places = [];
  try {
    const deps = JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'depots.json'), 'utf8')).depots.filter((d) => d.world === world);
    for (const d of deps) places.push({ x: d.x, z: d.z, k: 'dépôt' });
  } catch {}
  try {
    const cs = JSON.parse(fs.readFileSync(path.join(MAP_DIR, world, 'cities.json'), 'utf8')).cities;
    for (const c of cs) if (!c.kind || /^(city|paris)$/.test(c.kind)) places.push({ x: c.x, z: c.z, k: 'ville' });
  } catch {}
  const roadEdges = [];
  for (let e = 0; e < r.E; e++) if (!isPf(e) && r.eFrom[e] >= 0 && r.eLen[e] > 30 && !(r.eFlags[e] & 8) && r.eClass[e] <= 5) roadEdges.push(e);
  const roadPt = () => {
    const e = roadEdges[Math.floor(rnd() * roadEdges.length)];
    const a = r.pStart[e] + (r.pCount[e] >> 1);
    const dx = r.P[2 * a + 2] - r.P[2 * a], dz = r.P[2 * a + 3] - r.P[2 * a + 1];
    let hd = Math.atan2(-dx, -dz) / (2 * Math.PI); if (hd < 0) hd += 1;
    return { x: r.P[2 * a], z: r.P[2 * a + 1], hd, k: 'route' };
  };
  const pickPlace = () => (places.length && rnd() < 0.5 ? places[Math.floor(rnd() * places.length)] : roadPt());
  for (let t = 0; !AT && t < NTRIPS * 3 && res.trips.random < NTRIPS; t++) {
    const from = pickPlace(), to = pickPlace();
    const d = Math.hypot(from.x - to.x, from.z - to.z);
    if (d < 400 || d > (big ? 30000 : 12000)) continue;
    let route;
    try { route = r.route(from.hd !== undefined ? from : { x: from.x, z: from.z }, { x: to.x, z: to.z }); } catch { continue; }
    if (!route.ok) continue;
    res.trips.random++;
    res.km += route.length / 1000;
    // abscisses des étapes : on les retrouve par les manœuvres (dbg.i0 -> sIn) : recalcul à partir des arêtes
    const legsS = legStarts(r, route);
    check(route, legsS, `trajet (${r1(from.x)}, ${r1(from.z)}${from.hd !== undefined ? `, cap ${from.hd.toFixed(4)}` : ''}) -> (${r1(to.x)}, ${r1(to.z)})`, null);
  }
  for (const c of unknownRings) add('R1', { x: r1(c.x), z: r1(c.z), type: `anneau r=${Math.round(c.r)} m`, text: '', h15: 0, h40: 0, h150: 0,
    pf: c.edges.map((e) => (isPf(e) ? pfTitle(r.ePrefab[e]).split('/').pop() : `route${r.eFlags[e] & 4 ? '' : ' à double sens'}`)).join(', '), alts: 0, bad: '', origin: 'graphe' });
  res.seconds = (Date.now() - t0) / 1000;
  return res;
}

// abscisse de début de chaque étape d'un itinéraire de Router.route (projection des nœuds sur la polyligne)
function legStarts(r, route) {
  const ids = route.edgeIds, out = [];
  const { pts, cum } = route;
  let i = 0;
  for (let k = 0; k < ids.length; k++) {
    if (k === 0) { out.push(0); continue; }
    const v = r.eFrom[ids[k]], x = r.nx[v], z = r.nz[v];
    // premier point de la polyligne, après le précédent, qui coïncide avec le nœud (à 1,5 m près ; sinon le plus proche)
    let best = -1, bd = 1e9;
    for (let j = i; j < cum.length && (best < 0 || cum[j] - cum[best] < 300); j++) {
      const dd = Math.hypot(pts[2 * j] - x, pts[2 * j + 1] - z);
      if (dd < bd) { bd = dd; best = j; }
      if (dd < 0.2) break;
    }
    if (best < 0) best = i;
    i = best;
    out.push(cum[best]);
  }
  return out;
}

function report(res, detail = DETAIL) {
  const lines = [];
  const T = res.trips;
  lines.push(`=== ${res.world} : ${T.sweep} passages de carrefour balayés, ${T.random} trajets aléatoires (${Math.round(res.km)} km) ; ${res.mans} manœuvres jugées (${res.seconds.toFixed(1)} s)`);
  lines.push('  classes : ' + Object.entries(res.byClass).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · '));
  lines.push('  types   : ' + Object.entries(res.byType).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · '));
  const uniq = (list) => new Set(list.map((it) => `${Math.round(it.x)},${Math.round(it.z)}`)).size;
  let total = 0;
  for (const k of Object.keys(CATS)) {
    const n = res.cats[k] || 0;
    total += n;
    const list = res.samples[k] || [];
    lines.push(`  ${String(n).padStart(6)}  ${k} ${CATS[k]}${list.length ? ` (${uniq(list)} lieux)` : ''}`);
    const seen = new Set();
    for (const it of list) {
      const key = `${Math.round(it.x)},${Math.round(it.z)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > detail) break;
      lines.push(`            (${it.x}, ${it.z}) ${it.type} « ${it.text} » cap 15/40/150 m ${it.h15}/${it.h40}/${it.h150}°, ${it.alts} autre(s) rue(s)${it.bad ? ` [écartées : ${it.bad}]` : ''} : ${it.pf}`);
      if (args.includes('--trajets')) lines.push(`              ${it.origin}`);
    }
  }
  lines.push(`  total des incohérences : ${total}`);
  return { text: lines.join('\n'), total };
}

module.exports = { audit, report, CATS };

if (require.main === module) {
  const worlds = WORLD === 'all' ? ['idf', 'europe'] : [WORLD];
  const all = [];
  for (const w of worlds) {
    if (!fs.existsSync(path.join(MAP_DIR, w, 'graph.bin'))) { console.log(`(monde ${w} absent)`); continue; }
    const res = audit(w);
    const rep = report(res);
    console.log(rep.text);
    if (args.includes('--phrases')) {
      console.log('  phrases :');
      for (const [p, n] of Object.entries(res.phrases).sort((a, b) => b[1] - a[1])) console.log(`    ${String(n).padStart(6)}  ${p}`);
    }
    all.push({ world: w, trips: res.trips, km: Math.round(res.km), mans: res.mans, byClass: res.byClass, byType: res.byType, cats: res.cats, total: rep.total,
      samples: Object.fromEntries(Object.entries(res.samples).map(([k, v]) => [k, v.slice(0, 40)])), phrases: res.phrases });
  }
  const J = opt('--json');
  if (J) fs.writeFileSync(J, JSON.stringify(all, null, 1));
}
