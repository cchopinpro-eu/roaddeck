'use strict';
// Tests des annonces sur autoroute et voie rapide (fausses annonces aux ponts, raccords, échangeurs) et de
// l'accroche du camion sous / sur les ponts, sur la carte générée (data/map, les deux mondes).
//   node test/autoroute.js        (ignoré proprement si data/map n'a pas été générée)
// Cas concrets relevés avec tools/diag-maneuvers.js et tools/diag-accroche.js, puis un petit balayage des deux outils.
const fs = require('fs');
const path = require('path');
const { MAP_DIR } = require('../mapdata');
const { decodeRdg } = require('../rdgraph');
const { Router } = require('../router');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

const has = (w) => fs.existsSync(path.join(MAP_DIR, w, 'graph.bin'));
if (!has('idf') || !has('europe')) {
  console.log('data/map absent : carte non générée (node tools/build-map.js), tests ignorés');
  process.exit(0);
}

const routers = {};
const router = (w) => {
  if (!routers[w]) { routers[w] = new Router(); routers[w].load(fs.readFileSync(path.join(MAP_DIR, w, 'graph.bin'))); }
  return routers[w];
};
const list = (rt) => rt.maneuvers.map((m) => `${m.type}${m.exit ? '#' + m.exit : ''}@${Math.round(m.s)}`).join(' ');
const near = (m, x, z, d = 40) => Math.hypot(m.x - x, m.z - z) < d;
// demi-tour dans l'itinéraire lui-même (annoncé ou non) : arête suivie de son inverse
const reversals = (r, rt) => {
  let n = 0;
  for (let k = 1; k < rt.edgeIds.length; k++) {
    const e = rt.edgeIds[k - 1], f = rt.edgeIds[k];
    if (r.eFrom[f] === r.eTo[e] && r.eTo[f] === r.eFrom[e]) n++;
  }
  return n;
};
const trip = (w, from, to) => {
  const r = router(w);
  const rt = r.route(from, to);
  return { r, rt };
};

// ---- graphe RDG v2 : voies et altitude par point
{
  const g = decodeRdg(fs.readFileSync(path.join(MAP_DIR, 'idf', 'graph.bin')));
  const withAlt = g.edges.filter((e) => e.alt && e.alt.length === e.flat.length / 2).length;
  const withLanes = g.edges.filter((e) => e.lanes && (e.lanes[0] || e.lanes[1])).length;
  ok(g.version >= 2 && withAlt === g.edges.length, `graphe v${g.version} : altitude sur ${withAlt}/${g.edges.length} arêtes`);
  ok(withLanes > g.edges.length * 0.8, `nombre de voies connu sur ${withLanes}/${g.edges.length} arêtes`);
}

// ---- cas concrets
{
  // idf : A13 vers l'échangeur ; les deux carrefours à niveau plus loin étaient annoncés « rond-point »
  const { rt } = trip('idf', { x: -938.5, z: 3831.4, hd: 0.3252 }, { x: -758.2, z: 3712.6 });
  ok(rt.ok && !rt.maneuvers.some((m) => m.type === 'roundabout'), `idf A13 -> échangeur : aucun rond-point (${list(rt)})`);
  const first = rt.maneuvers[0];
  ok(first && /^keep-/.test(first.type) && Math.abs(first.s - 369) < 40, `idf A13 : première annonce = la sortie (« restez à … » vers 369 m)`);
}
{
  // idf : faux rond-point en (-1718.8, 2682.4) ; le vrai rond-point plus loin reste annoncé
  const { rt } = trip('idf', { x: -2320.9, z: 2603.5, hd: 0.7453 }, { x: -2538.1, z: 2579.2 });
  ok(rt.ok && !rt.maneuvers.some((m) => m.type === 'roundabout' && near(m, -1718.8, 2682.4)), `idf : pas de rond-point fantôme en (-1718.8, 2682.4) (${list(rt)})`);
  ok(rt.maneuvers.some((m) => m.type === 'roundabout' && m.exit === 1 && near(m, -1355.4, 2516.3)), 'idf : le vrai rond-point en (-1355.4, 2516.3) est annoncé « 1re sortie »');
}
{
  // idf : même départ, deux destinations de part et d'autre d'une séparation
  const a = trip('idf', { x: -1215.19, z: 3967.48, hd: 0.35266 }, { x: -1347.99, z: 4025.61 }).rt;
  ok(a.ok && a.maneuvers.length === 1 && a.maneuvers[0].type === 'arrive', `idf : on reste sur la chaussée principale, aucune annonce (${list(a)})`);
  const b = trip('idf', { x: -1215.19, z: 3967.48, hd: 0.35266 }, { x: -1367.05, z: 4071.94 }).rt;
  ok(b.ok && b.maneuvers.length === 2 && /^keep-/.test(b.maneuvers[0].type), `idf : la branche qui quitte la chaussée principale est annoncée (${list(b)})`);
}
{
  // idf, Torcy : grand giratoire fait de tronçons de bretelle (classés autoroute) et de raccords
  // « fr_exit_road_joint_short », sans prefab de rond-point : annoncé « tournez à gauche » à chaque raccord
  const r = router('idf');
  const ring = r.rings.find((q) => Math.hypot(q.x - 14109, q.z - 916) < 20);
  ok(!!ring && ring.r > 45 && ring.r < 65, `idf Torcy : anneau du giratoire reconnu (${ring ? Math.round(ring.r) + ' m de rayon' : 'absent'})`);
  const a = trip('idf', { x: 14042, z: 1179 }, { x: 4837.6, z: -4371.1 }).rt;
  const ma = a.ok && a.maneuvers.filter((m) => Math.hypot(m.x - 14109, m.z - 916) < 90);
  ok(ma && ma.length === 1 && ma[0].type === 'roundabout' && ma[0].exit === 2, `idf Torcy : entrée sud, sortie nord-ouest = « 2e sortie », une seule annonce (${list(a)})`);
  // camion déjà sur l'anneau (recalcul) : sortie comptée depuis le camion
  const b = trip('idf', { x: 14163.3, z: 918.9, hd: 0.0 }, { x: 4837.6, z: -4371.1 }).rt;
  ok(b.ok && b.maneuvers[0].type === 'roundabout' && b.maneuvers[0].exit === 1, `idf Torcy : départ sur l'anneau, « 1re sortie » (${list(b)})`);
  // les autres giratoires du même type (Torcy, Marne-la-Vallée) sont reconnus
  for (const [x, z] of [[16519, 561], [16575, 318], [16944, 372]]) ok(r.rings.some((q) => Math.hypot(q.x - x, q.z - z) < 20), `idf : anneau en (${x}, ${z}) reconnu`);
}
{
  // europe : pont de l'autoroute (prefab à 2 nœuds) : l'itinéraire faisait demi-tour par-dessus le terre-plein
  const { r, rt } = trip('europe', { x: 375.0, z: 14758.6, hd: 0.3024 }, { x: 583.7, z: 14704.3 });
  ok(rt.ok && reversals(r, rt) === 0 && !rt.maneuvers.some((m) => m.type === 'uturn' || m.type === 'roundabout'), `europe : pas de demi-tour sur le pont (${list(rt)})`);
}
{
  // europe : destination juste derrière, de l'autre côté du terre-plein : on va faire demi-tour à un échangeur
  const { r, rt } = trip('europe', { x: 4603.5, z: 29686.6, hd: 0.2814 }, { x: 4737.5, z: 29686.9 });
  ok(rt.ok && reversals(r, rt) === 0 && !rt.maneuvers.some((m) => m.type === 'uturn'), `europe : pas de demi-tour par-dessus le terre-plein (${rt.maneuvers.length} annonces)`);
}

// ---- balayage des manœuvres (tools/diag-maneuvers.js, petit échantillon reproductible)
{
  const { analyse } = require('../tools/diag-maneuvers');
  for (const w of ['idf', 'europe']) {
    const res = analyse(w, { n: 60, seed: 1 });
    const c = (k) => Object.entries(res.cats).filter(([n]) => n.startsWith(k)).reduce((s, [, v]) => s + v, 0);
    const wit = (k) => { const v = Object.entries(res.wit).find(([n]) => n.startsWith(k)); return v ? v[1] : { n: 0, ok: 0 }; };
    const R = res.routes;
    ok(c('A.') === 0, `${w} : rond-point fantôme : ${c('A.')} (${R.suivi + R.rapide + R.tout} trajets)`);
    ok(c('B.') === 0, `${w} : demi-tour en pleine voie rapide : ${c('B.')}`);
    ok(c('C.') === 0, `${w} : virage fantôme sur voie rapide : ${c('C.')}`);
    ok(c('D.') <= 5 && c('E.') <= 5, `${w} : « restez à » fantôme : ${c('D.')}, annonce en restant sur l'autoroute : ${c('E.')} (au plus 5)`);
    const ex = wit('sorties'), rp = wit('ronds-points'), gm = wit('giratoires en morceaux');
    ok(ex.n > 50 && ex.ok >= ex.n * 0.98, `${w} : sorties d'autoroute annoncées : ${ex.ok}/${ex.n}`);
    ok(rp.n > 10 && rp.ok >= rp.n * 0.98, `${w} : vrais ronds-points annoncés : ${rp.ok}/${rp.n}`);
    // (manqués : mini-giratoires de T invisibles à géométrie en zigzag, anneaux très ovales : non reconnus, exprès)
    ok(gm.n > 10 && gm.ok >= gm.n * 0.75, `${w} : giratoires en morceaux (anneau de tronçons) annoncés : ${gm.ok}/${gm.n}`);
  }
}

// ---- accroche sous / sur les ponts et suivi des bretelles en boucle (tools/diag-accroche.js)
{
  const { diagWorld } = require('../tools/diag-accroche');
  for (const w of ['idf', 'europe']) {
    const d = diagWorld(w, { n: 60 });
    ok(d.cross > 20 && d.wrongY === 0, `${w} : ${d.tests} accroches à des croisements à deux niveaux, ${d.wrongY} sur la mauvaise route (${d.wrong2d} sans l'altitude)`);
    ok(d.jumps === 0 && d.recalcs === 0, `${w} : ${d.loops} itinéraires qui repassent sous / sur eux-mêmes : ${d.jumps} saut(s), ${d.recalcs} recalcul(s)`);
  }
  // le camion de démo envoie une altitude fixe (42) : sans candidat à la bonne hauteur, l'altitude est ignorée
  const r = router('idf');
  const s1 = r.snapStart(-938.5, 3831.4, 0.3252, 42), s2 = r.snapStart(-938.5, 3831.4, 0.3252);
  ok(s1.edge === s2.edge, 'altitude incohérente (camion de démo) : même accroche qu\'en vue de dessus');
}

console.log(fails ? `\n${fails} échec(s)` : '\nTous les tests autoroute passent');
process.exit(fails ? 1 : 0);
