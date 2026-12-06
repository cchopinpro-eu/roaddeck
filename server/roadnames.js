'use strict';
// RoadDeck - « GPS de pro » : numéros des routes le long de l'itinéraire (A4, A86, N186...).
//
// Ce que contiennent vraiment les données : le graphe (graph.bin, RDG1) n'a AUCUN nom de rue ni numéro de route,
// seulement la classe (autoroute, voie rapide, principale, locale...), le « look » ETS2 et le nombre de voies. Les seuls
// numéros disponibles sont les panneaux de numéro posés sur la carte du jeu (overlays « road_<pays>_<numéro> »), repris
// par tools/map-style dans data/map/<monde>/labels.json (champ shields : { ref, s, x, z }). Sur idf : 22 panneaux, tous
// d'autoroute (A2, A3, A4, A25, A104).
//
// Méthode (prudente : mieux vaut pas de numéro qu'un faux numéro) :
//  1. chaque panneau est accroché aux chaussées de route (hors carrefours) de la classe attendue à moins de 45 m : la plus
//     proche, plus les chaussées parallèles (l'autre sens de circulation) ;
//  2. le numéro se propage le long de la même route, dans les deux sens, à travers les carrefours, seulement quand la
//     suite est sans ambiguïté : même famille de classe, cap à moins de 35°, et une seule branche « principale » (plus de
//     voies que les autres ; deux branches à égalité = fourche, on s'arrête) ;
//  3. au plus PROPAGATE_M mètres depuis le panneau ; deux panneaux différents se partagent la route au plus proche.
// Une route sans panneau garde seulement sa classe (« Voie rapide », « Route principale »...) : jamais de nom inventé.

const SEED_M = 45;
const PROPAGATE_M = 8000;
const CONT_DEG = 35;
const PF_HOPS = 6;          // arêtes de carrefour enchaînées au plus pour retrouver la route qui suit
const PF_MAX_M = 450;

// familles de classes : 1-2 voies rapides, 3 principale, 4-5 locale (0 : carrefour)
const fam = (c) => (c === 1 || c === 2 ? 1 : c === 3 ? 3 : c === 4 || c === 5 ? 4 : 0);
// classes qu'un panneau peut désigner (style du panneau, tools/map-style/build.js shieldOf)
const SEED_CLS = { motorway: [1, 2], e: [1, 2, 3], national: [1, 2, 3], local: [2, 3, 4], other: [1, 2, 3, 4] };

function angle(ax, az, bx, bz) {
  const a = Math.atan2(ax * bz - az * bx, ax * bx + az * bz);
  return Math.abs((a * 180) / Math.PI);
}

// Routes (arêtes hors carrefour) qui prolongent l'arête e vers l'avant (dir = 1) ou vers l'arrière (dir = -1), en
// traversant au besoin les arêtes d'un carrefour. Renvoie [{ f, a (écart de cap en °) }].
function nextRoads(R, e, dir) {
  const res = [];
  const seen = new Set([e]);
  const isPf = (g) => !!(R.eFlags[g] & 1);
  // direction de référence : fin de e (vers l'avant), début de e (vers l'arrière, sens inversé)
  const rx = dir > 0 ? R.edx[e] : -R.sdx[e], rz = dir > 0 ? R.edz[e] : -R.sdz[e];
  let frontier = [{ node: dir > 0 ? R.eTo[e] : R.eFrom[e], len: 0, hops: 0 }];
  while (frontier.length) {
    const nx = [];
    for (const { node, len, hops } of frontier) {
      const adj = dir > 0 ? R.out : R.inn;
      for (let k = adj.start[node]; k < adj.start[node + 1]; k++) {
        const g = adj.list[k];
        if (seen.has(g)) continue;
        seen.add(g);
        if (R.eFlags[g] & 8) continue; // dépôts, parkings
        if (!isPf(g)) {
          // demi-tour (arête inverse de e) exclu
          if (R.eFrom[g] === R.eTo[e] && R.eTo[g] === R.eFrom[e]) continue;
          const gx = dir > 0 ? R.sdx[g] : -R.edx[g], gz = dir > 0 ? R.sdz[g] : -R.edz[g];
          res.push({ f: g, a: angle(rx, rz, gx, gz) });
        } else if (hops < PF_HOPS && len + R.eLen[g] < PF_MAX_M) {
          nx.push({ node: dir > 0 ? R.eTo[g] : R.eFrom[g], len: len + R.eLen[g], hops: hops + 1 });
        }
      }
    }
    frontier = nx;
  }
  // plusieurs chemins du carrefour vers la même route : une seule fois
  const best = new Map();
  for (const r of res) if (!best.has(r.f) || best.get(r.f).a > r.a) best.set(r.f, r);
  return [...best.values()];
}

const lanesOf = (R, f, dir) => (dir > 0 ? R.eLanesS[f] || R.eLanesE[f] : R.eLanesE[f] || R.eLanesS[f]) || 0;

// Suite sans ambiguïté de la route e (ou -1)
function continuation(R, e, dir) {
  const F = fam(R.eClass[e]);
  if (!F) return -1;
  const c = nextRoads(R, e, dir).filter((r) => r.a <= CONT_DEG && fam(R.eClass[r.f]) === F);
  if (!c.length) return -1;
  if (c.length === 1) return c[0].f;
  c.sort((p, q) => lanesOf(R, q.f, dir) - lanesOf(R, p.f, dir) || p.a - q.a);
  const l0 = lanesOf(R, c[0].f, dir), l1 = lanesOf(R, c[1].f, dir);
  if (l0 > l1 && l0 > 0) return c[0].f;
  // à égalité de voies : seulement si l'une file droit et l'autre s'écarte nettement
  if (c[0].a <= 8 && c[1].a >= 25 && l0 === l1 && l0 > 0) return c[0].f;
  return -1;
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  get topKey() { return this.k[0]; }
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
    const top = v[0];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i, mk = lk;
        if (l < k.length && k[l] < mk) { m = l; mk = k[l]; }
        if (r < k.length && k[r] < mk) { m = r; mk = k[r]; }
        if (m === i) break;
        k[i] = k[m]; v[i] = v[m]; i = m;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

class RoadNames {
  constructor() { this.key = null; this.refOf = null; this.refs = []; }

  // (Re)calcule pour ce routeur et ces panneaux ; mis en cache tant que le graphe ne change pas
  build(R, shields) {
    if (!R || !R.ready) return this;
    if (this.key === R.eFrom && this.shields === shields) return this;
    const t0 = Date.now();
    const E = R.E;
    const refOf = new Int32Array(E).fill(-1);
    const dist = new Float64Array(E).fill(Infinity);
    const refs = [];
    const refIdx = new Map();
    const heap = new MinHeap();
    const push = (e, d, ri) => {
      if (d >= dist[e] || d > PROPAGATE_M) return;
      dist[e] = d; refOf[e] = ri;
      heap.push(d, [e, ri]);
    };
    for (const sh of shields || []) {
      if (!sh || !sh.ref || !Number.isFinite(sh.x) || !Number.isFinite(sh.z)) continue;
      const cls = SEED_CLS[sh.s] || SEED_CLS.other;
      let best = null;
      const near = new Map(); // arête -> distance
      R._nearSegments(sh.x, sh.z, SEED_M, (a) => {
        const e = R.ptEdge[a];
        if (R.eFlags[e] & 1 || R.eFrom[e] < 0 || R.eTo[e] < 0 || !cls.includes(R.eClass[e])) return;
        const p = R._project(a, sh.x, sh.z);
        if (p.d > SEED_M) return;
        if (!near.has(e) || near.get(e).d > p.d) near.set(e, { d: p.d, dx: p.dx / (p.L || 1), dz: p.dz / (p.L || 1) });
      });
      for (const [e, v] of near) if (!best || v.d < best.v.d) best = { e, v };
      if (!best) continue;
      if (!refIdx.has(sh.ref)) { refIdx.set(sh.ref, refs.length); refs.push(sh.ref); }
      const ri = refIdx.get(sh.ref);
      for (const [e, v] of near) {
        // la chaussée la plus proche et celles qui lui sont parallèles (l'autre sens)
        const par = Math.abs(v.dx * best.v.dx + v.dz * best.v.dz) > 0.9;
        if (e === best.e || (par && fam(R.eClass[e]) === fam(R.eClass[best.e]))) push(e, 0, ri);
      }
    }
    // propagation au plus proche (Dijkstra sur les longueurs d'arêtes)
    while (heap.size) {
      const d = heap.topKey;
      const [e, ri] = heap.pop();
      if (d > dist[e] || refOf[e] !== ri) continue;
      for (const dir of [1, -1]) {
        const f = continuation(R, e, dir);
        if (f < 0) continue;
        // réciprocité : e doit aussi être la suite évidente de f dans l'autre sens (évite d'entrer sur la route par une
        // bretelle qui s'y raccorde)
        if (continuation(R, f, -dir) !== e) continue;
        push(f, d + R.eLen[f], ri);
      }
    }
    Object.assign(this, { key: R.eFrom, shields, refOf, refs, ms: Date.now() - t0, named: refOf.reduce((n, v) => n + (v >= 0 ? 1 : 0), 0) });
    return this;
  }

  refAt(e) { return this.refOf && e >= 0 && this.refOf[e] >= 0 ? this.refs[this.refOf[e]] : ''; }

  // Tronçons de l'itinéraire : [{ s0, s1, ref, cls, city }] (route : résultat de Router.route, avec edgeIds et legS)
  segments(R, route, cityAt) {
    const ids = route.edgeIds || [], legS = route.legS || [];
    if (!ids.length || legS.length !== ids.length) return [];
    const raw = [];
    for (let i = 0; i < ids.length; i++) {
      const e = ids[i];
      const pf = !!(R.eFlags[e] & 1);
      raw.push({ s0: legS[i], s1: i + 1 < ids.length ? legS[i + 1] : route.length, ref: pf ? null : this.refAt(e), cls: pf ? 0 : R.eClass[e], pf });
    }
    // carrefours et passages : rattachés à la route d'où l'on vient (on la quitte à la sortie du carrefour) ; au départ,
    // à la route qui suit
    for (let i = 0; i < raw.length; i++) {
      if (!raw[i].pf) continue;
      let a = i - 1; while (a >= 0 && raw[a].pf) a--;
      let b = i + 1; while (b < raw.length && raw[b].pf) b++;
      const A = a >= 0 ? raw[a] : null, B = b < raw.length ? raw[b] : null;
      const src = A || B;
      if (src) { raw[i].ref = src.ref; raw[i].cls = src.cls; }
    }
    const out = [];
    for (const r of raw) {
      const last = out[out.length - 1];
      if (last && last.ref === r.ref && last.cls === r.cls) { last.s1 = r.s1; continue; }
      out.push({ s0: r.s0, s1: r.s1, ref: r.ref || '', cls: r.cls });
    }
    if (typeof cityAt === 'function') {
      for (const o of out) o.city = cityAt(route, (o.s0 + o.s1) / 2) || '';
    }
    return out;
  }
}

module.exports = { RoadNames, nextRoads, continuation, fam };
