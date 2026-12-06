#!/usr/bin/env node
'use strict';
// RoadDeck - diagnostic des manœuvres (fausses annonces sur autoroute et voie rapide, vraies manœuvres conservées).
//
//   node tools/diag-maneuvers.js                           (les deux mondes, nombre de trajets par défaut)
//   node tools/diag-maneuvers.js --world idf --n 300 --detail 10 --seed 3
//   node tools/diag-maneuvers.js --router <router.js> --map <dossier data/map>   (comparer avec une autre version)
//   node tools/diag-maneuvers.js --json resultat.json
//
// Trois familles de trajets, tirés au hasard (graine fixe, donc reproductibles) dans chaque monde :
//  - « suivi »   : départ sur une autoroute / voie rapide (classes 1-2), destination plus loin sur la MÊME route : on
//                  suit la chaussée principale (branche qui garde le plus de voies, puis la plus droite) sur 6 à 15 km.
//                  Le camion ne fait que rester sur sa route : toute annonce est fausse, sauf à une vraie bifurcation
//                  (deux branches d'autoroute avec autant de voies) ;
//  - « rapide »  : d'un point d'autoroute à un autre point d'autoroute (sorties, échangeurs, bifurcations, demi-tours) ;
//  - « tout »    : entre deux points de route quelconques (villes, ronds-points), pour les témoins.
//
// Vérité terrain, tirée du graphe seul (pas de la logique d'annonce) :
//  - rond-point réel : prefab dont la plupart des trajets contournent un îlot (au moins 25° à droite ET à gauche,
//    sur 60 % des trajets, ou un trajet qui fait le tour de l'îlot ; trajets courts) ou nommé comme tel (round_temp, …_round_…, roundabout ; pas les fourches « …_round_50m ») ;
//  - voie rapide : route de classe 1 ou 2 avant ET après le carrefour ;
//  - chaussée principale : branche qui a strictement plus de voies que toutes les autres (sortie : moins de voies).
//
// Fausses annonces comptées :
//  A. rond-point annoncé dans un carrefour qui ne contient aucun rond-point réel ;
//  B. demi-tour en pleine voie rapide (par-dessus le terre-plein d'un pont, d'un raccord, ou au milieu de la route) ;
//  C. « tournez » / virage forcé sur voie rapide alors que le cap ne change pas (moins de 25°) ;
//  D. « restez à … » / « légèrement à … » sur voie rapide quand on reste sur la chaussée principale ;
//  E. toute annonce sur un trajet « suivi » (hors vraie bifurcation).
// Témoins (doivent rester annoncés) : sorties d'autoroute prises, bifurcations, ronds-points réels traversés.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROUTER = path.resolve(opt('--router', path.join(__dirname, '..', 'router.js')));
const MAP_DIR = path.resolve(opt('--map', path.join(__dirname, '..', 'data', 'map')));
const WORLDS = opt('--world') ? [opt('--world')] : ['idf', 'europe'];
const NFACT = +opt('--n', 0);
const DETAIL = +opt('--detail', 5);
const SEED = +opt('--seed', 1);
const JSON_OUT = opt('--json');
const SHOW_TRIP = args.includes('--trajets');
const { Router, pointAt, angleDeg } = require(ROUTER);
const { decodeRdg } = require(path.join(__dirname, '..', 'rdgraph'));
const { islandShape } = require(path.join(__dirname, '..', 'roundshape'));
const hdOf = (dx, dz) => { let h = Math.atan2(-dx, -dz) / (2 * Math.PI); if (h < 0) h += 1; return h; };
const TURN_TYPES = new Set(['left', 'right', 'sharp-left', 'sharp-right', 'uturn']);
const ROUND_TITLE = /\/(round_temp)\/|(^|[_/])(round|roundabout)([_.]|$)/;
const NOT_ROUND_TITLE = /\/fork_temp\/|(^|[/_-])(hw\d*|mw|motorway|highway|fork|merge|join|exit|ramp)([_.\-\d]|$)/;

// (les 6 premiers et derniers mètres sont ignorés : les extrémités des courbes sont recalées sur les nœuds de la
// carte, d'où parfois un petit coude qui n'existe pas dans le jeu)
function zigzag(flat) {
  const n = flat.length / 2, cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(flat[2 * i] - flat[2 * i - 2], flat[2 * i + 1] - flat[2 * i - 1]));
  let i0 = 0, i1 = n - 1;
  while (i0 < n - 1 && cum[i0] < 6) i0++;
  while (i1 > 0 && cum[n - 1] - cum[i1] < 6) i1--;
  if (i1 - i0 < 2) return false;
  flat = flat.slice(2 * i0, 2 * i1 + 2);
  let L = 0, R = 0, prev = null, lx = flat[0], lz = flat[1];
  for (let i = 2; i < flat.length; i += 2) {
    const dx = flat[i] - lx, dz = flat[i + 1] - lz;
    if (Math.hypot(dx, dz) < 1.5) continue;
    if (prev) { const a = angleDeg(prev[0], prev[1], dx, dz); if (a > 0) R += a; else L -= a; }
    prev = [dx, dz]; lx = flat[i]; lz = flat[i + 1];
  }
  return Math.min(L, R) >= 25 ? (Math.max(L, R) >= 240 ? 2 : 1) : 0; // 2 : fait le tour d'un îlot
}

function analyse(world, opts = {}) {
  const { mapDir = MAP_DIR, n = NFACT, seed: seed0 = SEED } = opts;
  const buf = fs.readFileSync(path.join(mapDir, world, 'graph.bin'));
  const g = decodeRdg(buf);
  const E = g.edges.length;
  const cls = new Uint8Array(E), lanesS = new Uint8Array(E), lanesE = new Uint8Array(E);
  const clsIdx = { motorway: 1, expressway: 2, main: 3, local: 4, minor: 5, no_vehicles: 6, ferry: 7, prefab: 0 };
  g.edges.forEach((e, i) => { cls[i] = clsIdx[e.road_class] ?? 9; lanesS[i] = e.lanes ? e.lanes[0] : 0; lanesE[i] = e.lanes ? e.lanes[1] : 0; });
  // vérité : ronds-points réels (géométrie des courbes du prefab, ou titre)
  const zz = new Map();
  g.edges.forEach((e) => {
    if (!e.flags.is_prefab) return;
    const k = String(e.next_prefab);
    let z = zz.get(k); if (!z) zz.set(k, (z = { n: 0, z: 0, nodes: new Set(), lens: [], paths: [] }));
    z.paths.push(e.flat);
    const zg = zigzag(e.flat);
    z.n++; if (zg) z.z++; if (zg === 2) z.loop = true; z.nodes.add(e.from); z.nodes.add(e.to);
    let L = 0; for (let i = 2; i < e.flat.length; i += 2) L += Math.hypot(e.flat[i] - e.flat[i - 2], e.flat[i + 1] - e.flat[i - 1]);
    z.lens.push(L);
  });
  const trueRound = new Set();
  for (const p of g.prefabs) {
    const z = zz.get(String(p.id));
    if (!z) continue;
    const t = p.title || '';
    const nonRoad = /gas|fuel|service|parking|depot|company|garage|dealer|bus_station|ports?\/|border|tollgate/.test(t);
    if ((ROUND_TITLE.test(t) && !NOT_ROUND_TITLE.test(t)) || (!nonRoad && z.nodes.size >= 3 && z.n >= 3 && (z.z / z.n >= 0.6 || z.loop) && z.lens.sort((a, b) => a - b)[z.lens.length >> 1] < 200 &&
      // îlot central d'au moins 5 m de rayon (un carrefour « en zigzag » sans îlot, ex. un_idf/inv_idf_00006, n'est pas un
      // rond-point : voir server/roundshape.js)
      (() => { const sh = islandShape(z.paths); return sh.round && sh.r >= 5; })())) trueRound.add(String(p.id));
  }
  const r = new Router();
  r.load(buf);
  const isPfEdge = (e) => !!(r.eFlags[e] & 1);
  // vérité : anneaux de giratoire « en morceaux » (tronçons à sens unique + raccords, sans prefab de rond-point) :
  // boucle orientée de moins de 700 m passant par une route à sens unique, dont tous les points restent à ±35 % du
  // rayon moyen autour du centre (8 à 120 m), avec au moins 3 branches. Recherche indépendante de Router._findRings.
  const trueRingEdge = new Set();
  {
    const oneWay = (e) => r.eFrom[e] >= 0 && r.eTo[e] >= 0 && (isPfEdge(e) || r.eFlags[e] & 4) && r.eLen[e] < 400;
    for (let e0 = 0; e0 < r.E; e0++) {
      if (isPfEdge(e0) || !(r.eFlags[e0] & 4) || trueRingEdge.has(e0) || r.eFrom[e0] < 0) continue;
      // parcours en largeur pondéré (petit graphe local), pas de demi-tour
      const best = new Map([[r.eTo[e0], [r.eLen[e0], -1]]]);
      const todo = [r.eTo[e0]];
      while (todo.length) {
        const u = todo.shift(), [d] = best.get(u);
        for (let k = r.out.start[u]; k < r.out.start[u + 1]; k++) {
          const f = r.out.list[k];
          if (!oneWay(f) || f === e0 || r.eTo[f] === r.eFrom[best.get(u)[1] >= 0 ? best.get(u)[1] : e0] && r.eFrom[f] === r.eTo[best.get(u)[1] >= 0 ? best.get(u)[1] : e0]) continue;
          const nd = d + r.eLen[f];
          if (nd > 700) continue;
          const v = r.eTo[f];
          if (!best.has(v) || nd < best.get(v)[0]) { best.set(v, [nd, f]); todo.push(v); }
        }
      }
      if (!best.has(r.eFrom[e0])) continue;
      const cyc = [e0];
      for (let u = r.eFrom[e0], g = 0; u !== r.eTo[e0] && g < 200; g++) { const f = best.get(u)[1]; if (f < 0) break; cyc.push(f); u = r.eFrom[f]; }
      const xs = [];
      for (const f of cyc) for (let j = r.pStart[f]; j < r.pStart[f] + r.pCount[f]; j++) xs.push([r.P[2 * j], r.P[2 * j + 1]]);
      const cx = xs.reduce((a, q) => a + q[0], 0) / xs.length, cz = xs.reduce((a, q) => a + q[1], 0) / xs.length;
      const rr = xs.map((q) => Math.hypot(q[0] - cx, q[1] - cz)), rm = rr.reduce((a, b) => a + b, 0) / rr.length;
      if (rm < 8 || rm > 120 || Math.min(...rr) < 0.65 * rm || Math.max(...rr) > 1.35 * rm) continue;
      const nodes = new Set(cyc.flatMap((f) => [r.eFrom[f], r.eTo[f]]));
      let br = 0;
      for (const v of nodes) {
        let b = false;
        for (let k = r.out.start[v]; k < r.out.start[v + 1]; k++) if (!cyc.includes(r.out.list[k]) && !nodes.has(r.eTo[r.out.list[k]])) b = true;
        for (let k = r.inn.start[v]; k < r.inn.start[v + 1]; k++) if (!cyc.includes(r.inn.list[k]) && !nodes.has(r.eFrom[r.inn.list[k]])) b = true;
        if (b) br++;
      }
      if (br >= 3) for (const f of cyc) trueRingEdge.add(f);
    }
  }
  const pfTitle = (id) => ((r.prefabs.get(id) || {}).title || '?').replace(/^prefab2?\//, '').replace(/\.ppd$/, '');
  const isPf = (e) => !!(r.eFlags[e] & 1);
  const fast = (c) => c === 1 || c === 2;
  let seed = seed0 * 7919 + 13 + world.length;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // branches d'un carrefour (prefab) depuis le nœud d'entrée : { node, lanes, cls, a (angle), fx, fz }
  const branches = (entry, prefab, din) => {
    const out = [];
    for (const x of r._exits(entry, prefab)) {
      const b = r._branchDir(x.node, prefab);
      if (!b) continue;
      let lanes = 0;
      for (let k = r.inn.start[x.node]; k < r.inn.start[x.node + 1]; k++) { const e = r.inn.list[k]; if (r._prefabOf(e) === prefab) lanes = Math.max(lanes, lanesE[e]); }
      let c = 9;
      for (let k = r.out.start[x.node]; k < r.out.start[x.node + 1]; k++) { const e = r.out.list[k]; if (!isPf(e)) { c = Math.min(c, cls[e]); } }
      if (c === 9) c = 0; // enchaîne sur un autre carrefour
      out.push({ node: x.node, lanes, cls: c, a: angleDeg(din[0], din[1], b.dx, b.dz), fx: b.fx, fz: b.fz });
    }
    return out;
  };
  // unités de carrefour de l'itinéraire (arêtes consécutives d'un même prefab), avec leurs branches
  const unitsOf = (route) => {
    const ids = route.edgeIds, units = [];
    for (let i = 0; i < ids.length; i++) {
      const pf = r._prefabOf(ids[i]);
      if (!pf) continue;
      const last = units[units.length - 1];
      if (last && last.prefab === pf && last.i1 === i - 1) { last.i1 = i; continue; }
      units.push({ prefab: pf, i0: i, i1: i });
    }
    for (const U of units) {
      U.entry = r.eFrom[ids[U.i0]]; U.chosen = r.eTo[ids[U.i1]];
      let eb = -1, ea = -1;
      for (let k = U.i0 - 1; k >= 0; k--) if (!isPf(ids[k])) { eb = ids[k]; break; }
      for (let k = U.i1 + 1; k < ids.length; k++) if (!isPf(ids[k])) { ea = ids[k]; break; }
      U.cb = eb >= 0 ? cls[eb] : 0; U.ca = ea >= 0 ? cls[ea] : 0;
      const e0 = ids[U.i0];
      const din = U.i0 > 0 ? [r.edx[ids[U.i0 - 1]], r.edz[ids[U.i0 - 1]]] : [r.sdx[e0], r.sdz[e0]];
      const br = branches(U.entry, U.prefab, din);
      U.cbr = br.find((b) => b.node === U.chosen);
      U.alts = br.filter((b) => b !== U.cbr && Math.abs(b.a) < 150 && (!U.cbr || Math.hypot(b.fx - U.cbr.fx, b.fz - U.cbr.fz) >= 12));
      U.round = trueRound.has(U.prefab);
    }
    return units;
  };
  const manAt = (route, U) => route.maneuvers.find((m) => m.dbg && m.dbg.i0 <= U.i0 && U.i0 <= m.dbg.i1);

  const res = { world, routes: { suivi: 0, rapide: 0, tout: 0 }, km: 0, mans: 0, cats: {}, samples: {}, wit: {} };
  const add = (cat, item) => { res.cats[cat] = (res.cats[cat] || 0) + 1; (res.samples[cat] = res.samples[cat] || []).push(item); };
  const wit = (k, okk, item) => { const w = res.wit[k] || (res.wit[k] = { n: 0, ok: 0, miss: [] }); w.n++; if (okk) w.ok++; else w.miss.push(item); };
  const describe = (m, route) => {
    const d = m.dbg, { pts, cum, length } = route;
    const head = (D) => {
      const u = pointAt(pts, cum, Math.max(0, d.sIn - D)), v = pointAt(pts, cum, d.sIn);
      const w = pointAt(pts, cum, d.sOut), x = pointAt(pts, cum, Math.min(length, d.sOut + D));
      return angleDeg(v[0] - u[0], v[1] - u[1], x[0] - w[0], x[1] - w[1]);
    };
    return { x: m.x, z: m.z, type: m.type, h150: Math.round(head(150)), h40: Math.round(head(40)), pf: [...new Set(d.prefabs.map(pfTitle))].join(' + '), trip: route.trip };
  };

  const fastEdges = [], allEdges = [];
  for (let e = 0; e < r.E; e++) {
    if (isPf(e) || r.eLen[e] < 120 || r.eFlags[e] & 8 || cls[e] > 5) continue;
    allEdges.push(e);
    if (fast(cls[e])) fastEdges.push(e);
  }
  const startOf = (e) => { const a = r.pStart[e] + (r.pCount[e] >> 1); return { x: r.P[2 * a], z: r.P[2 * a + 1], hd: hdOf(r.P[2 * a + 2] - r.P[2 * a], r.P[2 * a + 3] - r.P[2 * a + 1]) }; };
  const big = world !== 'idf';
  const N = n || (big ? 300 : 200);

  const check = (route, kind, walkSet, from, to) => {
    const trip = `(${from.x.toFixed(1)}, ${from.z.toFixed(1)}, cap ${from.hd !== undefined ? from.hd.toFixed(4) : '-'}) -> (${to.x.toFixed(1)}, ${to.z.toFixed(1)})`;
    res.km += route.length / 1000;
    route.trip = trip;
    const ids = route.edgeIds;
    // B. demi-tour en pleine voie rapide (dans l'itinéraire lui-même, annoncé ou non)
    for (let k = 1; k < ids.length; k++) {
      const e = ids[k - 1], f = ids[k];
      const rev = r.eFrom[f] === r.eTo[e] && r.eTo[f] === r.eFrom[e];
      const median = isPf(e) && isPf(f) && r.ePrefab[e] === r.ePrefab[f] && r.nodeMixed[r.eTo[e]];
      let deadEnd = true; // impasse (fin de route) : le demi-tour est obligatoire
      // (y compris une route qui finit dans un carrefour dont les autres bras ne mènent nulle part)
      for (let q = r.out.start[r.eTo[e]]; q < r.out.start[r.eTo[e] + 1]; q++) {
        const f2 = r.out.list[q];
        if (r.eTo[f2] !== r.eFrom[e] && (!r._reach || r._reach(f2))) deadEnd = false;
      }
      if (!deadEnd && ((rev && isPf(e) && isPf(f) && r.nodeMixed[r.eTo[e]]) || (rev && !isPf(e) && fast(cls[e])) || (median && !trueRound.has(r.ePrefab[e])))) {
        let c = 0; for (let q = k; q >= 0; q--) if (!isPf(ids[q])) { c = cls[ids[q]]; break; }
        if (fast(c) || !isPf(e)) {
          const p = r.pStart[f];
          add('B. demi-tour en pleine voie rapide (terre-plein, pont, milieu de route)', { x: Math.round(r.P[2 * p] * 10) / 10, z: Math.round(r.P[2 * p + 1] * 10) / 10, type: kind, h150: 180, h40: 180, pf: isPf(e) ? pfTitle(r.ePrefab[e]) : 'route ' + g.edges[e].look });
        }
      }
    }
    const units = unitsOf(route);
    for (const m of route.maneuvers) {
      if (m.type === 'arrive' || !m.dbg) continue;
      res.mans++;
      const it = describe(m, route);
      const us = units.filter((U) => U.i0 >= m.dbg.i0 && U.i1 <= m.dbg.i1);
      const fastCtx = us.length && fast(us[0].cb) && fast(us[us.length - 1].ca);
      let onRing = false;
      for (let k = m.dbg.i0; k <= m.dbg.i1; k++) if (trueRingEdge.has(ids[k])) onRing = true;
      if (m.type === 'roundabout' && !us.some((U) => U.round) && !onRing) add('A. rond-point fantôme (aucun rond-point réel dans le carrefour)', it);
      if (!fastCtx) continue;
      const principal = us.some((U) => U.cbr && U.alts.length && U.alts.every((b) => b.lanes < U.cbr.lanes) && fast(U.cbr.cls || U.ca));
      const bif = us.some((U) => U.cbr && U.alts.some((b) => b.lanes >= U.cbr.lanes && Math.abs(b.a) < 60));
      if ((TURN_TYPES.has(m.type) || m.forced) && Math.abs(it.h150) < 25 && Math.abs(it.h40) < 25) add('C. virage fantôme sur voie rapide (cap inchangé)', it);
      else if (/^(keep|slight)-/.test(m.type) && principal && !bif && Math.abs(it.h150) < 25) add('D. « restez à / légèrement » fantôme (chaussée principale)', it);
      if (walkSet && !bif) add('E. annonce sur un trajet qui reste sur la même autoroute', it);
    }
    // témoins : anneaux « en morceaux » traversés (entrée et sortie dans l'itinéraire)
    for (let k = 1; k < ids.length; k++) {
      if (!trueRingEdge.has(ids[k]) || trueRingEdge.has(ids[k - 1]) && !isPf(ids[k - 1])) continue;
      if (trueRingEdge.has(ids[k - 1])) continue;
      let j = k;
      while (j + 1 < ids.length && (trueRingEdge.has(ids[j + 1]))) j++;
      if (j + 1 >= ids.length || walkSet) continue;
      const m = route.maneuvers.find((q) => q.dbg && q.dbg.i0 <= k && j <= q.dbg.i1);
      const e = ids[k];
      wit('giratoires en morceaux traversés annoncés « rond-point »', m && m.type === 'roundabout', { x: Math.round(r.nx[r.eFrom[e]] * 10) / 10, z: Math.round(r.nz[r.eFrom[e]] * 10) / 10, type: m ? m.type : '(rien)', h150: 0, h40: 0, pf: 'anneau' });
    }
    for (const U of units) {
      if (!U.cbr || !U.alts.length) continue;
      const m = manAt(route, U);
      const item = { x: Math.round(r.nx[U.entry] * 10) / 10, z: Math.round(r.nz[U.entry] * 10) / 10, type: m ? m.type : '(rien)', h150: 0, h40: 0, pf: pfTitle(U.prefab) };
      if (U.round && U.alts.length >= 1 && !(walkSet)) wit('ronds-points réels traversés annoncés « rond-point »', m && m.type === 'roundabout', item);
      if (fast(U.cb) && U.alts.some((b) => b.lanes > U.cbr.lanes && Math.abs(b.a) < 60 && fast(b.cls || 1))) wit('sorties de voie rapide prises (branche avec moins de voies) annoncées', !!m, item);
      if (fast(U.cb) && fast(U.ca) && U.alts.some((b) => b.lanes === U.cbr.lanes && b.lanes > 0 && fast(b.cls) && Math.abs(b.a) < 45) && !U.round) wit('bifurcations entre voies rapides (autant de voies) annoncées', !!m, item);
    }
  };

  // 1. « suivi » : on reste sur la chaussée principale
  for (let t = 0; t < N * 6 && res.routes.suivi < N; t++) {
    const e0 = fastEdges[Math.floor(rnd() * fastEdges.length)];
    const walk = [e0];
    let L = 0, e = e0;
    while (L < (big ? 15000 : 6000) && walk.length < 4000) {
      const v = r.eTo[e];
      let best = -1, bk = -1e9;
      for (let k = r.out.start[v]; k < r.out.start[v + 1]; k++) {
        const f = r.out.list[k];
        if (r.eTo[f] === r.eFrom[e] || r.eFlags[f] & 8) continue;
        if (!isPf(f) && !fast(cls[f])) continue;
        const a = Math.abs(angleDeg(r.edx[e], r.edz[e], r.sdx[f], r.sdz[f])) + (isPf(f) ? Math.abs(r.eTurn[f]) : 0);
        if (a > 40) continue;
        const key = (isPf(f) ? lanesE[f] : lanesS[f]) * 100 - a;
        if (key > bk) { bk = key; best = f; }
      }
      if (best < 0) break;
      e = best; walk.push(e); L += r.eLen[e];
    }
    let k = walk.length - 1;
    while (k > 0 && isPf(walk[k])) k--;
    if (L < (big ? 4000 : 2000) || k < 2) continue;
    const route = r.route(startOf(e0), startOf(walk[k]));
    if (!route.ok) continue;
    const W = new Set(walk.slice(0, k + 1));
    if (route.edgeIds.some((x) => !W.has(x))) { res.cats['(suivi : itinéraire différent de la chaussée suivie, ignoré)'] = (res.cats['(suivi : itinéraire différent de la chaussée suivie, ignoré)'] || 0) + 1; continue; }
    res.routes.suivi++;
    check(route, 'suivi', W, startOf(e0), startOf(walk[k]));
  }
  // 2. « rapide » : d'une voie rapide à une autre
  const pick = (list, from, dmin, dmax) => {
    for (let k = 0; k < 300; k++) {
      const e1 = list[Math.floor(rnd() * list.length)], p = startOf(e1);
      const d = Math.hypot(p.x - from.x, p.z - from.z);
      if (d >= dmin && d <= dmax) return { x: p.x, z: p.z };
    }
    return null;
  };
  for (let t = 0; t < N * 4 && res.routes.rapide < N; t++) {
    const from = startOf(fastEdges[Math.floor(rnd() * fastEdges.length)]);
    const to = pick(fastEdges, from, big ? 4000 : 2500, big ? 40000 : 15000);
    if (!to) continue;
    const route = r.route(from, to);
    if (!route.ok) continue;
    res.routes.rapide++;
    check(route, 'rapide', null, from, to);
  }
  // 3. « tout » : routes quelconques (villes)
  for (let t = 0; t < N * 4 && res.routes.tout < N; t++) {
    const from = startOf(allEdges[Math.floor(rnd() * allEdges.length)]);
    const to = pick(allEdges, from, 1500, big ? 15000 : 8000);
    if (!to) continue;
    const route = r.route(from, to);
    if (!route.ok) continue;
    res.routes.tout++;
    check(route, 'tout', null, from, to);
  }
  return res;
}

module.exports = { analyse };
if (require.main === module) main();

function main() {
const all = [];
for (const w of WORLDS) {
  if (!fs.existsSync(path.join(MAP_DIR, w, 'graph.bin'))) { console.log(`(monde ${w} absent)`); continue; }
  const t0 = Date.now();
  const res = analyse(w);
  all.push(res);
  const R = res.routes;
  console.log(`\n=== ${w} : ${R.suivi} trajets « suivi », ${R.rapide} « rapide », ${R.tout} « tout » ; ${Math.round(res.km)} km, ${res.mans} manœuvres (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  const uniq = (list) => new Set(list.map((it) => `${Math.round(it.x)},${Math.round(it.z)}`)).size;
  for (const [cat, n] of Object.entries(res.cats).sort()) {
    const list = res.samples[cat] || [];
    console.log(`  ${String(n).padStart(5)}  ${cat}${list.length ? ` (${uniq(list)} lieux)` : ''}`);
    const seen = new Set();
    for (const it of list) {
      const k = `${Math.round(it.x)},${Math.round(it.z)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (seen.size > DETAIL) break;
      console.log(`           (${it.x}, ${it.z}) ${it.type} cap ±150 m ${it.h150}° ±40 m ${it.h40}° : ${it.pf}${it.trip && SHOW_TRIP ? `
             trajet ${it.trip}` : ''}`);
    }
  }
  for (const [k, v] of Object.entries(res.wit)) {
    console.log(`  témoin : ${k} : ${v.ok}/${v.n} (${v.n ? Math.round((v.ok / v.n) * 100) : 0} %)`);
    for (const it of v.miss.slice(0, Math.min(DETAIL, 3))) console.log(`           manqué (${it.x}, ${it.z}) : ${it.pf}`);
  }
}
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(all.map((r) => ({ world: r.world, routes: r.routes, km: Math.round(r.km), mans: r.mans, cats: r.cats, wit: Object.fromEntries(Object.entries(r.wit).map(([k, v]) => [k, { n: v.n, ok: v.ok }])) })), null, 1));
}
