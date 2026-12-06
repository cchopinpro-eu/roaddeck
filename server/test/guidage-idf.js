'use strict';
// Tests de non-régression du guidage sur la carte générée d'Île-de-France (data/map/idf) : cas concrets relevés avec
// tools/audit-idf.js (coordonnées monde x, z), formulations des annonces (web/announcer.js), et un petit audit complet.
//   node test/guidage-idf.js      (ignoré proprement si data/map n'a pas été générée)
const fs = require('fs');
const path = require('path');
const { MAP_DIR } = require('../mapdata');
const { Router, maneuverText, maneuverShort } = require('../router');
const { Guidance } = require('../guidance');
const A = require('../../web/announcer');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

// ---- 1. Formulations (sans carte)
ok(maneuverText({ type: 'roundabout', exit: 2, exits: 3, angle: 10 }) === 'Au rond-point, prenez la deuxième sortie', 'rond-point : ordinal en lettres dans la voix');
ok(maneuverShort({ type: 'roundabout', exit: 2 }) === 'Rond-point, 2e sortie', 'rond-point : chiffres dans le bandeau');
ok(maneuverText({ type: 'roundabout', exit: 3, exits: 3, angle: 175 }) === 'Au rond-point, prenez la troisième sortie pour faire demi-tour', 'rond-point : dernière sortie = demi-tour');
ok(maneuverText({ type: 'keep-left' }) === 'Serrez à gauche' && maneuverText({ type: 'keep-right', ramp: true }) === 'Prenez la sortie à droite', '« Serrez à gauche », « Prenez la sortie à droite »');
ok(maneuverShort({ type: 'slight-right', ramp: true }) === 'Sortie à droite', 'bandeau : « Sortie à droite »');
const D = [[40, '40 mètres'], [96, '100 mètres'], [130, '150 mètres'], [300, '300 mètres'], [440, '450 mètres'], [730, '700 mètres'],
  [980, '1 kilomètre'], [1500, '1,5 kilomètre'], [2240, '2 kilomètres'], [2300, '2,5 kilomètres'], [12400, '12 kilomètres']];
for (const [m, t] of D) ok(A.spokenDist(m) === t, `distance parlée ${m} m : « ${A.spokenDist(m)} » (attendu « ${t} »)`);
ok(A.laneText({ n: 3, use: [false, false, true] }) === 'Restez sur la voie de droite.', 'voies : « Restez sur la voie de droite. »');
ok(A.laneText({ n: 4, use: [true, true, false, false] }) === 'Restez sur les deux voies de gauche.', 'voies : « Restez sur les deux voies de gauche. »');
ok(A.laneText({ n: 3, use: [false, true, false] }) === 'Restez sur la voie du milieu.', 'voies : « Restez sur la voie du milieu. »');
ok(A.laneText({ n: 2, use: [true, true] }) === '', 'voies : rien à dire quand toutes conviennent');
// « Prenez la deuxième à droite » : calculé au moment de parler, d'après les rues encore devant le camion
const tm = { type: 'right', text: 'Tournez à droite', s: 500, side: [380, 440] };
ok(A.manText(tm, 300) === 'Prenez la troisième à droite', '2 rues à droite avant la manœuvre : « troisième à droite »');
ok(A.manText(tm, 400) === 'Prenez la deuxième à droite', 'une rue déjà passée : « deuxième à droite »');
ok(A.manText(tm, 450) === 'Tournez à droite', 'toutes passées : « Tournez à droite »');
ok(A.manText({ ...tm, side: [200] }, 100) === 'Tournez à droite', 'rue à plus de 200 m de la manœuvre : pas de « deuxième »');
ok(A.thenText({ m: { s: 100 }, then: { s: 2600, type: 'left', text: 'Tournez à gauche' } }) === ', puis continuez sur 2,5 kilomètres', '« puis continuez sur 2,5 kilomètres »');

if (!fs.existsSync(path.join(MAP_DIR, 'idf', 'graph.bin'))) {
  console.log('data/map/idf absent : carte non générée (node tools/build-map.js), tests sur la carte ignorés');
  console.log(fails ? `\n${fails} échec(s)` : '\nTests du guidage : tous passés');
  process.exit(fails ? 1 : 0);
}

const r = new Router();
r.load(fs.readFileSync(path.join(MAP_DIR, 'idf', 'graph.bin')));
const near = (m, x, z, d = 30) => Math.hypot(m.x - x, m.z - z) < d;
const list = (rt) => rt.maneuvers.map((m) => `${m.type}${m.exit ? '#' + m.exit : ''}@(${Math.round(m.x)},${Math.round(m.z)})`).join(' ');

// ---- 2. Course VTC du joueur (Avia Saint-Mandé -> centre de Neuilly-sur-Marne, 9,4 km) : le faux rond-point
// un_idf/inv_idf_00006 (îlot de 3,7 m) n'est plus annoncé « rond-point », le T à bras inutilisé de (-392.8, 827.3)
// est un simple virage de la route
{
  const rt = r.route({ x: -2782.9, z: 400.6 }, { x: 5876, z: -420.1 });
  ok(rt.ok && !rt.maneuvers.some((m) => m.type === 'roundabout'), `course VTC : aucun rond-point annoncé (${list(rt)})`);
  ok(rt.ok && !rt.maneuvers.some((m) => near(m, -392.8, 827.3) && m.type !== 'arrive'), 'course VTC : pas de « tournez » au virage (-392.8, 827.3)');
  const t = rt.ok && rt.maneuvers.find((m) => near(m, 2552.8, 1413.2));
  ok(t && t.type === 'left', `course VTC : « tournez à gauche » au carrefour (2552.8, 1413.2) (${t ? t.type : 'rien'})`);
  ok(!r.roundPrefabs.has([...r.prefabs].find(([, p]) => /inv_idf_00006/.test(p.title || ''))?.[0]), 'un_idf/inv_idf_00006 n\'est pas un rond-point');
}

// ---- 3. Vrais ronds-points et giratoires, jamais « tournez »
const roundCase = (label, from, to, x, z) => {
  const rt = r.route(from, to);
  const ms = rt.ok ? rt.maneuvers.filter((m) => near(m, x, z, 60) && m.type !== 'arrive') : [];
  ok(ms.length >= 1 && ms.every((m) => m.type === 'roundabout'), `${label} (${x}, ${z}) : annoncé « au rond-point » (${rt.ok ? list(rt) : rt.error})`);
  return ms;
};
// rond-point prefab fr_r2_x_r1_t_sw_round_narrow : une seule sortie praticable, annoncé « tournez à gauche » en jeu
roundCase('rond-point à une seule autre sortie', { x: 2630, z: 197, hd: 0.75 }, { x: 2752, z: 300 }, 2690, 200);
// mini-giratoire de 6 carrefours invisibles (rayon 14 m)
ok(r.rings.some((g) => Math.hypot(g.x - 2760, g.z + 1920) < 15), 'mini-giratoire (2760, -1920) reconnu');
// giratoire ovale (rayon moyen 49 m)
ok(r.rings.some((g) => Math.hypot(g.x + 11183, g.z + 1227) < 15), 'giratoire ovale (-11183, -1227) reconnu');
// pâtés de maisons à sens unique : pas des giratoires
for (const [x, z] of [[5514, 17], [5013, -3393], [22378, -1238]]) ok(!r.rings.some((g) => Math.hypot(g.x - x, g.z - z) < 30), `pâté de maisons (${x}, ${z}) : pas un giratoire`);

// ---- 4. Voies et n-ième rue exposées dans le message de guidage
{
  const rt = r.route({ x: -216.4, z: 5630.9 }, { x: -6512.6, z: 6933.7 });
  const ramp = rt.ok && rt.maneuvers.find((m) => m.ramp);
  ok(!!ramp && /^Prenez la sortie/.test(ramp.text), `sortie de voie rapide : « ${ramp && ramp.text} »`);
  const ln = rt.ok && rt.maneuvers.find((m) => m.lanes);
  ok(!!ln && ln.lanes.n >= 2 && ln.lanes.use.length === ln.lanes.n && ln.lanes.use.some(Boolean), `voies conseillées : ${ln ? JSON.stringify(ln.lanes) : 'aucune'}`);
  const g = new Guidance(r, () => {});
  g.start({ x: -6512.6, z: 6933.7, name: 'Rungis' }, { x: -216.4, z: 5630.9 });
  const msg = g.routeMessage();
  ok(msg.maneuvers.some((m) => m.lanes) && JSON.parse(JSON.stringify(msg)).maneuvers.some((m) => m.lanes), 'champ « lanes » transmis à l\'appli');
}

// ---- 5. Petit audit complet (tools/audit-idf.js) : aucune incohérence des catégories corrigées
{
  const { audit } = require('../tools/audit-idf');
  const res = audit('idf', { trips: 300, sweep: 1200 });
  const zero = ['A1', 'A2', 'A3', 'B1', 'C1', 'C2', 'D1', 'D2', 'E1', 'F1', 'H1', 'H2', 'R1', 'R2', 'T1', 'T2'];
  for (const k of zero) ok(!res.cats[k], `audit idf ${k} : ${res.cats[k] || 0} (${(res.samples[k] || []).slice(0, 2).map((it) => `(${it.x}, ${it.z}) ${it.type}`).join(' ; ')})`);
  ok((res.cats.G1 || 0) <= 15, `audit idf G1 (vrais virages non annoncés) : ${res.cats.G1 || 0} (au plus 15)`);
}

console.log(fails ? `\n${fails} échec(s)` : '\nTests du guidage : tous passés');
process.exit(fails ? 1 : 0);
