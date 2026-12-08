'use strict';
// Recalcul d'itinéraire (pack « GPS de pro ») : délai entre la sortie de l'itinéraire et le recalcul, avant / après la
// détection rapide (guidance.quickOff), et absence de faux recalculs.
//   node test/recalc.js [--trips N] [--detail]       (ignoré proprement si data/map/idf n'a pas été générée)
// Méthode, sur la carte générée d'idf :
//  - sortie réelle : deux itinéraires A et B partent du même point avec le même cap et se séparent à un carrefour. Le
//    guidage suit A ; le camion simulé roule sur B (vitesse estimée du routeur, une position toutes les 50 ms comme la
//    boucle du serveur). Délai = instant du recalcul - instant où le camion quitte A ;
//  - faux positifs : le camion roule sur A en entier, décalé de 0 à 7 m sur la droite (voie de droite d'une autoroute),
//    avec un cap bruité : aucun recalcul permis ; et aucun recalcul avant le point de séparation dans le cas précédent.
const fs = require('fs');
const path = require('path');
const { MAP_DIR } = require('../mapdata');
const { Router, pointAt } = require('../router');
const { Guidance } = require('../guidance');

const args = process.argv.slice(2);
const TRIPS = +(args[args.indexOf('--trips') + 1] || 0) || 160;
const DETAIL = args.includes('--detail');
let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

if (!fs.existsSync(path.join(MAP_DIR, 'idf', 'graph.bin'))) {
  console.log('data/map/idf absent : carte non générée, test ignoré');
  process.exit(0);
}
const R = new Router();
R.load(fs.readFileSync(path.join(MAP_DIR, 'idf', 'graph.bin')));

// générateur pseudo-aléatoire reproductible
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const hdOf = (dx, dz) => { let h = Math.atan2(-dx, -dz) / (2 * Math.PI); if (h < 0) h += 1; return h; };
const dirAt = (rt, s) => { const a = pointAt(rt.pts, rt.cum, Math.max(0, s - 3)), b = pointAt(rt.pts, rt.cum, Math.min(rt.length, s + 3)); return [b[0] - a[0], b[1] - a[1]]; };
// distance d'un point à une polyligne (brute, échantillonnée)
function distTo(rt, x, z) {
  const P = rt.pts;
  let best = Infinity;
  for (let i = 0; i + 3 < P.length; i += 2) {
    const x0 = P[i], z0 = P[i + 1], dx = P[i + 2] - x0, dz = P[i + 3] - z0, L2 = dx * dx + dz * dz || 1;
    let t = ((x - x0) * dx + (z - z0) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(x - x0 - dx * t, z - z0 - dz * t);
    if (d < best) best = d;
  }
  return best;
}
// vitesse estimée par le routeur à l'abscisse s (m/s, bornée)
function speedAt(rt, s) {
  let i = 1;
  while (i < rt.cum.length - 1 && rt.cum[i] < s) i++;
  const v = (rt.cum[i] - rt.cum[i - 1]) / ((rt.tcum[i] - rt.tcum[i - 1]) || 1);
  return Math.max(8, Math.min(25, v || 12));
}

// Cas de sortie : A et B, point de séparation sDiv sur B
const cases = [];
for (let tries = 0; cases.length < TRIPS && tries < TRIPS * 40; tries++) {
  const S = R.randomRoadPoint(0, 0, 0, Infinity, rnd);
  if (!S) continue;
  const D1 = R.randomRoadPoint(S.x, S.z, 1500, 6000, rnd), D2 = R.randomRoadPoint(S.x, S.z, 1500, 6000, rnd);
  if (!D1 || !D2) continue;
  const A = R.route(S, D1);
  if (!A.ok || A.length < 800) continue;
  const d0 = dirAt(A, 5);
  const from = { x: A.pts[0], z: A.pts[1], hd: hdOf(d0[0], d0[1]) };
  const B = R.route(from, D2);
  if (!B.ok || B.length < 800) continue;
  let sDiv = -1, maxAfter = 0;
  for (let s = 0; s < B.length; s += 2) {
    const [x, z] = pointAt(B.pts, B.cum, s);
    const d = distTo(A, x, z);
    if (sDiv < 0) { if (d > 3) sDiv = Math.max(0, s - 2); continue; }
    if (s > sDiv + 900) break;
    maxAfter = Math.max(maxAfter, d);
  }
  // séparation après au moins 250 m de route commune, et vraie sortie (B s'éloigne d'au moins 80 m de A)
  if (sDiv < 250 || maxAfter < 80 || sDiv > B.length - 600) continue;
  cases.push({ from, D1, B, sDiv });
}

const TRACE = process.env.RECALC_TRACE ? process.env.RECALC_TRACE.split(',').map(Number) : null; // mise au point : x,z
function drive(c, quick) {
  const [cx, cz] = pointAt(c.B.pts, c.B.cum, c.sDiv);
  const tr = TRACE && quick && Math.hypot(cx - TRACE[0], cz - TRACE[1]) < 5;
  const g = new Guidance(R, () => {});
  g.quickOff = quick;
  g.start({ x: c.D1.x, z: c.D1.z, name: 'A' }, c.from);
  const dt = 50;
  let t = 0, s = 0, tDiv = null, early = false;
  while (s < c.B.length - 5 && t < 600000) {
    const [x, z] = pointAt(c.B.pts, c.B.cum, s);
    const dv = dirAt(c.B, s);
    const n0 = g.recalcs;
    g.update({ x, z, hd: hdOf(dv[0], dv[1]) }, 1e6 + t);
    if (tr && t % 500 === 0 && s > c.sDiv - 100) console.log(`    t ${(t / 1000).toFixed(1)} sB ${Math.round(s)} (div ${Math.round(c.sDiv)}) écart ${Math.round(g.off)} sA ${Math.round(g.s)} ${g.status} q ${g.q ? g.q.n : '-'}`);
    if (g.recalcs > n0) {
      if (tDiv === null) early = true;
      else return { delay: (t - tDiv) / 1000, early };
    }
    if (tDiv === null && s >= c.sDiv) tDiv = t;
    s += speedAt(c.B, s) * (dt / 1000);
    t += dt;
  }
  return { delay: null, early };
}

const stats = (list) => {
  const v = list.filter((d) => d !== null).sort((a, b) => a - b);
  const q = (p) => v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : NaN;
  return { n: v.length, miss: list.length - v.length, med: q(0.5), p90: q(0.9), max: v[v.length - 1] };
};
const before = [], after = [];
let earlyBefore = 0, earlyAfter = 0;
for (const c of cases) {
  const b = drive(c, false), a = drive(c, true);
  before.push(b.delay); after.push(a.delay);
  if (b.early) earlyBefore++;
  if (a.early) earlyAfter++;
  if (DETAIL) {
    const [x, z] = pointAt(c.B.pts, c.B.cum, c.sDiv);
    console.log(`  sortie (${Math.round(x)}, ${Math.round(z)}) : avant ${b.delay ?? '-'} s, après ${a.delay ?? '-'} s${a.early ? ' (recalcul trop tôt)' : ''}`);
  }
}
const sb = stats(before), sa = stats(after);
const f = (x) => (Number.isFinite(x) ? x.toFixed(2).replace('.', ',') : '-');
console.log(`${cases.length} sorties d'itinéraire simulées sur idf (position toutes les 50 ms, vitesse estimée du routeur)`);
console.log(`  avant (45 m pendant 3,5 s) : médiane ${f(sb.med)} s, 90 % ${f(sb.p90)} s, max ${f(sb.max)} s, jamais recalculé ${sb.miss}`);
console.log(`  après (détection rapide)   : médiane ${f(sa.med)} s, 90 % ${f(sa.p90)} s, max ${f(sa.max)} s, jamais recalculé ${sa.miss}`);
ok(cases.length >= Math.min(60, TRIPS / 2), `cas de sortie trouvés : ${cases.length}`);
ok(sa.med <= sb.med * 0.7, `délai médian réduit d'au moins 30 % (${f(sb.med)} s -> ${f(sa.med)} s)`);
ok(sa.p90 <= sb.p90, `90e centile pas plus long (${f(sb.p90)} s -> ${f(sa.p90)} s)`);
ok(sa.miss <= sb.miss, `sorties jamais détectées : ${sb.miss} -> ${sa.miss}`);
ok(earlyAfter === 0, `aucun recalcul avant la sortie réelle (avant : ${earlyBefore}, après : ${earlyAfter})`);

// Faux positifs : on suit l'itinéraire, décalé sur la droite, cap bruité
let fp = 0, drives = 0, km = 0;
for (let i = 0; i < Math.min(cases.length, 80); i++) {
  const c = cases[i];
  const g = new Guidance(R, () => {});
  g.quickOff = true;
  g.start({ x: c.D1.x, z: c.D1.z, name: 'A' }, c.from);
  const A = g.route;
  const off = (i % 8); // 0 à 7 m
  let t = 0, s = 0;
  while (s < A.length - 5 && g.status !== 'arrived') {
    const [x, z] = pointAt(A.pts, A.cum, s);
    const dv = dirAt(A, s), L = Math.hypot(dv[0], dv[1]) || 1;
    // droite = (-dz, dx) (z vers le sud)
    const ox = (-dv[1] / L) * off, oz = (dv[0] / L) * off;
    const hd = hdOf(dv[0], dv[1]) + (rnd() - 0.5) * (8 / 360);
    const n0 = g.recalcs, pr = { off: g.off, s: g.s, q: g.q && { ...g.q } };
    g.update({ x: x + ox, z: z + oz, hd }, 1e6 + t);
    if (DETAIL && g.recalcs > n0) console.log(`  faux recalcul à (${Math.round(x)}, ${Math.round(z)}) s ${Math.round(s)} / ${Math.round(A.length)} : écart ${Math.round(pr.off)}, sA ${Math.round(pr.s)}, q ${JSON.stringify(pr.q)}`);
    s += speedAt(A, s) * 0.05;
    t += 50;
  }
  drives++;
  km += A.length / 1000;
  if (g.recalcs) { fp++; if (DETAIL) console.log(`  faux recalcul : trajet ${i}, décalage ${off} m`); }
}
ok(fp === 0, `aucun faux recalcul en suivant l'itinéraire (${drives} trajets, ${Math.round(km)} km, décalage 0 à 7 m, cap bruité de ±4°) : ${fp}`);

// Jeu interrompu (pause, alt-tab, chargement) pendant un guidage : trajet réel du 08/12/2026 sur idf (Sprinter, course
// VTC). Le jeu n'envoie plus rien pendant 10 s ; au bout de 3 s le serveur passe en Démo et la position devient celle
// du camion de démo, qui suivait l'itinéraire en cours depuis son début (index.js, demoGuidance) : le guidage était
// recalculé depuis la position de démo (écart de 1886 m, journal du serveur), puis de nouveau au retour du jeu.
{
  const DEST = { x: 2532.1, z: -1705.1, name: 'Client : Bérénice', source: 'vtc' };
  const FROM = { x: 2769.3, z: -1884.2, hd: 0.02 };
  // positions reçues du jeu (une par seconde) : x, z, y, cap, km/h ; la dernière est celle où le jeu s'est tu
  const REAL = [[2398.1, 229.2, 0.3, 0.246, 39], [2387.9, 227.5, 0.3, 0.2122, 38], [2378.3, 224.5, 0.3, 0.1992, 37], [2368.3, 221.6, 0.3, 0.2128, 36],
    [2358.4, 221, 0.3, 0.2613, 36], [2348.9, 224.2, 0.3, 0.3291, 36], [2341.7, 231.4, 0.3, 0.4058, 36], [2338.6, 240.5, 0.3, 0.4735, 37],
    [2339.9, 251, 0.3, 0.5524, 37], [2346.8, 259.6, 0.3, 0.6455, 38], [2355.7, 263, 0.3, 0.7173, 38], [2366.6, 262.6, 0.3, 0.7779, 39],
    [2377.1, 258.8, 0.3, 0.8211, 40], [2387, 253.1, 0.3, 0.8337, 41], [2397, 248.3, 0.3, 0.8109, 42], [2408.4, 244.8, 0.3, 0.7921, 43],
    [2419.7, 241.9, 0.3, 0.7887, 44], [2431.8, 239.1, 0.3, 0.7841, 45], [2444.2, 236.7, 0.3, 0.7779, 45], [2456.7, 234.6, 0.3, 0.7771, 44],
    [2467.9, 232.6, 0.3, 0.7773, 44], [2479.7, 230.6, 0.3, 0.7774, 43], [2492.3, 228.4, 0.3, 0.7771, 43], [2504.5, 226.3, 0.3, 0.7768, 44],
    [2515.7, 224.4, 0.3, 0.7762, 46], [2529.5, 222.1, 0.3, 0.7761, 48], [2543.1, 219.8, 0.3, 0.777, 48], [2555.2, 217.8, 0.3, 0.7775, 48],
    [2568.4, 215.5, 0.3, 0.7768, 47], [2581.2, 213.3, 0.3, 0.7761, 46], [2591.5, 211.6, 0.3, 0.7756, 46]];
  const { DemoSim } = require('../demo');
  // fixe : boucle principale du serveur (50 ms) ; away = jeu interrompu (mode Démo après des données du jeu)
  const run = (fixed) => {
    const g = new Guidance(R, () => {});
    g.quickOff = true;
    const r0 = g.start(DEST, FROM);
    if (!r0.ok) return null;
    let t = 1e6;
    const tick = (pos, away) => { g.update(pos, t, fixed ? { gameAway: away } : {}); t += 50; };
    // approche : l'itinéraire jusqu'à la première position enregistrée
    const [x0, z0] = REAL[0];
    let sFirst = 0, best = Infinity;
    for (let s = 0; s < r0.length; s += 2) { const [x, z] = pointAt(r0.pts, r0.cum, s); const d = Math.hypot(x - x0, z - z0); if (d < best) { best = d; sFirst = s; } }
    for (let s = 0; s < sFirst; s += 1) { const dv = dirAt(r0, s); const [x, z] = pointAt(r0.pts, r0.cum, s); tick({ x, z, hd: hdOf(dv[0], dv[1]) }, false); }
    // positions réelles, interpolées toutes les 50 ms
    for (let i = 0; i + 1 < REAL.length; i++) {
      const a = REAL[i], b = REAL[i + 1];
      for (let k = 0; k < 20; k++) { const f = k / 20; tick({ x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, y: a[2], hd: a[3] + (b[3] - a[3]) * f }, false); }
    }
    const last = REAL[REAL.length - 1], here = { x: last[0], z: last[1], y: last[2], hd: last[3] };
    const before = { recalcs: g.recalcs, s: g.s, ver: g.ver };
    // le jeu se tait : dernier paquet gardé 3 s (encore « en direct »), puis camion de démo pendant 7 s
    for (let k = 0; k < 60; k++) tick(here, false);
    const demo = new DemoSim();
    demo.followPath(g.route.pts, g.route);
    for (let k = 0; k < 140; k++) { const p = demo.step(0.05); tick({ x: p.x, z: p.z, y: p.y, hd: p.hd }, true); }
    const during = { recalcs: g.recalcs, s: g.s, ver: g.ver };
    // retour du jeu : le camion est toujours là où il s'était arrêté, puis repart sur l'itinéraire
    for (let k = 0; k < 100; k++) tick(here, false);
    const sBack = g.s;
    for (let k = 0; k < 200; k++) { const dv = dirAt(g.route, g.s + 3); const [x, z] = pointAt(g.route.pts, g.route.cum, g.s + 0.6); tick({ x, z, y: 0.3, hd: hdOf(dv[0], dv[1]) }, false); }
    return { before, during, after: { recalcs: g.recalcs, s: g.s, ver: g.ver }, sBack, gap: best };
  };
  const avant = run(false), apres = run(true);
  if (!avant || !apres) ok(false, 'jeu interrompu : itinéraire du trajet réel introuvable sur la carte idf');
  else {
    console.log(`jeu interrompu 10 s à ${Math.round(apres.before.s)} m de l'itinéraire réel (approche à ${apres.gap.toFixed(1)} m des positions enregistrées)`);
    ok(avant.before.recalcs === 0 && apres.before.recalcs === 0, `trajet réel suivi sans recalcul avant l'interruption (${avant.before.recalcs}, ${apres.before.recalcs})`);
    ok(avant.after.recalcs >= 2, `avant la correction : le camion de démo fait recalculer l'itinéraire, puis le retour du jeu aussi (${avant.after.recalcs} recalculs)`);
    ok(apres.during.recalcs === 0 && apres.during.ver === apres.before.ver && Math.abs(apres.during.s - apres.before.s) < 1,
      `jeu interrompu : guidage figé, ni recalcul ni avance (s ${Math.round(apres.before.s)} -> ${Math.round(apres.during.s)} m)`);
    ok(apres.after.recalcs === 0 && apres.after.s > apres.sBack + 50, `retour du jeu : guidage repris sans recalcul (${Math.round(apres.sBack)} -> ${Math.round(apres.after.s)} m)`);
  }
}

console.log(fails ? `\n${fails} échec(s)` : '\nTests du recalcul : tous passés');
process.exit(fails ? 1 : 0);
