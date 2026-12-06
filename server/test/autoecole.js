'use strict';
// Tests du pack « autoecole » (server/autoecole.js, scène téléphone de server/extras-screen.js), sans le jeu :
// - leçon sans itinéraire : virages détectés au cap (clignotant bon, oublié, mauvais), excès de vitesse (trois
//   niveaux), freinage brusque, feux la nuit, bilan noté sans verdict ;
// - examen sur la carte Île-de-France générée : parcours en boucle tiré du graphe, clignotants croisés avec les
//   manœuvres de l'itinéraire, freinage d'urgence, arrêt final frein serré -> « Reçu » ; examen avec un choc ->
//   « Ajourné » (faute éliminatoire) ; interruption ; persistance ; scènes RDS1.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AutoEcole, MAX, PASS, CAT } = require('../autoecole');
const { roadPointNear } = require('../vtc');
const screen = require('../extras-screen');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function lcg(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function checkScene(scene, W, H) {
  const lines = scene.trim().split('\n');
  const head = lines[0].split(' ');
  let bad = 0;
  if (head[0] !== 'RDS1' || +head[1] !== W || +head[2] !== H) bad++;
  if (lines[lines.length - 1] !== 'E') bad++;
  for (const l of lines.slice(1, -1)) if (!/^[FPLCORT] [0-9a-f]{8}( |$)/i.test(l)) { bad++; if (bad < 4) console.log('   ligne invalide :', l.slice(0, 100)); }
  return { bad, texts: lines.filter((l) => l.startsWith('T ')).map((l) => l.split(' ').slice(9).join(' ')) };
}
function finish() {
  console.log(fails ? `\n${fails} échec(s)` : '\nautoecole : tout passe');
  process.exit(fails ? 1 : 0);
}
ok(MAX === 31 && PASS === 20 && CAT.length === 6, `barème : ${CAT.length} compétences, ${MAX} points, reçu à ${PASS}`);

// ---------------------------------------------------------------- leçon sans itinéraire
const tmp = path.join(os.tmpdir(), `roaddeck-autoecole-test-${process.pid}.json`);
const said = [], results = [];
let t = Date.UTC(2026, 11, 6, 14, 0, 0);
const truck = { x: 0, z: 0, hd: 0, v: 0 };   // v en km/h
let lim = 50, lights = {}, gameTime = 14 * 60, wearC = 0.01, brake = 0, parkBrake = false;
const st = () => ({ mode: 'live', paused: false, pos: { x: truck.x, y: 0, z: truck.z, hd: truck.hd }, speedKmh: truck.v, limitKmh: lim, lights, gameTime, wear: { cabin: wearC, chassis: 0.01 }, brake, parkBrake });
{
  const A = new AutoEcole({ file: tmp, rnd: lcg(3), say: (s) => said.push(s), onResult: (r) => results.push(r) });
  const step = (n = 1) => { for (let i = 0; i < n; i++) { t += 100; const [hx, hz] = [-Math.sin(2 * Math.PI * truck.hd), -Math.cos(2 * Math.PI * truck.hd)]; truck.x += hx * truck.v / 36; truck.z += hz * truck.v / 36; A.tick(st(), null, t); } };
  // virage à 90° sur ~40 m à 20 km/h ; dHd > 0 = gauche
  // clignotant (light) mis 1 s avant et coupé à la sortie du virage, puis 12 s en ligne droite
  const turn = (dir, light) => { lights = light || {}; step(10); for (let i = 0; i < 72; i++) { truck.hd = (truck.hd + dir * 0.25 / 72 + 1) % 1; step(); } lights = {}; step(120); };
  const speedTo = (kmh) => { while (Math.abs(truck.v - kmh) > 0.5) { truck.v += Math.sign(kmh - truck.v) * 0.5; step(); } truck.v = kmh; };
  ok(A.startLesson(st(), t).ok && A.phase === 'lecon' && /Bonjour/.test(said[0]), `leçon commencée : « ${said[0]} »`);
  speedTo(20); step(100);
  turn(+1, { left: true });
  ok(A.s.faults.length === 0 && A.s.good.turns === 1, 'virage à gauche avec clignotant gauche : pas de faute');
  turn(-1);
  ok(A.s.faults.length === 1 && /oublié \(virage à droite\)/.test(A.s.faults[0].label), `virage à droite sans clignotant : ${A.s.faults[0] && A.s.faults[0].label}`);
  turn(+1, { right: true });
  ok(A.s.faults.length === 2 && A.s.faults[1].label === 'Mauvais clignotant', 'virage à gauche, clignotant droit : mauvais clignotant');
  speedTo(55); step(30);
  ok(A.s.faults.length === 3 && /Léger dépassement/.test(A.s.faults[2].label), 'léger dépassement (55 pour 50)');
  speedTo(65); step(30);
  ok(A.s.faults.length === 4 && /^Excès/.test(A.s.faults[3].label), 'excès (65 pour 50)');
  ok(!A.s.faults.some((f) => /Accélération/.test(f.label)), 'accélérations progressives : pas de faute');
  speedTo(30); step(30);
  // freinage brusque : 50 -> 20 km/h en 1 s
  speedTo(50); step(40);
  for (let i = 0; i < 10; i++) { truck.v -= 3; step(); }
  ok(A.s.faults.some((f) => f.label === 'Freinage brusque'), 'freinage brusque relevé');
  gameTime = 22 * 60; speedTo(40); step(70);
  ok(A.s.faults.some((f) => /Feux éteints/.test(f.label)), 'feux éteints la nuit');
  gameTime = 14 * 60;
  ok(A.view().session.remark && A.view().session.nFaults >= 6, `remarque du moniteur : « ${A.view().session.remark.text} »`);
  const s1 = checkScene(screen.autoecoleScene(A.view(), 512, 1024, {}), 512, 1024);
  ok(s1.bad === 0 && s1.texts.length > 3, `scène téléphone (leçon) valide, ${s1.texts.length} textes`);
  ok(A.stop(t).ok && A.phase === 'resultat' && results.length === 1 && results[0].verdict === null && results[0].advice.length >= 2, `bilan de leçon : ${results[0] && `${results[0].score}/${MAX}, conseils : ${results[0].advice.join(' / ')}`}`);
  ok(/Fin de la leçon/.test(said[said.length - 1]) && !/\d/.test(said[said.length - 1]), `voix : « ${said[said.length - 1]} »`);
  const s2 = checkScene(screen.autoecoleScene(A.view(), 512, 1024, {}), 512, 1024);
  ok(s2.bad === 0, 'scène téléphone (bilan) valide');
  ok(!A.startExam(st(), t).ok, 'examen sans graphe : refusé proprement');
  A.dismiss();
  ok(A.phase === 'off', 'bilan fermé');
  // phrases variées : la même remarque ne revient pas deux fois de suite
  const blinks = said.filter((x) => /clignotant/i.test(x));
  ok(new Set(blinks).size === blinks.length || blinks.length < 2, 'remarques variées');
}

// ---------------------------------------------------------------- examen sur la carte idf
const { MapData } = require('../mapdata');
const { Router } = require('../router');
const { Guidance } = require('../guidance');
const mapdata = new MapData();
mapdata.world = 'idf';
if (!mapdata.byId || !mapdata.byId.has('idf')) { console.log('carte « idf » non générée : examen ignoré'); finish(); }
const router = new Router();
router.load(mapdata.graphBuffer('idf'));
router.setCities(mapdata.cities('idf'));
const guidance = new Guidance(router, () => {});
const cityName = (x, z) => { const i = router.cityAt ? router.cityAt(x, z, 4000) : -1; return i >= 0 && router.cities ? router.cities.names[i] : ''; };

const START = roadPointNear(router, -797.9, 508.3, 300);
truck.x = START.x; truck.z = START.z; truck.v = 0; lights = {}; lim = 50;
const A = new AutoEcole({ router, guidance, roadPointNear, file: tmp, rnd: lcg(11), say: (s) => said.push(s), onResult: (r) => results.push(r), cityName });
const step = () => { t += 100; guidance.update(st().pos, t); A.tick(st(), guidance.active ? guidance.snapshot() : null, t); };
const TURN = /^(left|right|sharp-left|sharp-right|uturn)$/;
// Conduit l'itinéraire courant ; clignotants posés 60 m avant chaque manœuvre (bon côté) ; lent dans les virages
function driveRoute(o = {}) {
  const r = guidance.route;
  if (!r) return 0;
  const pts = r.pts, cum = r.cum, Lm = r.length, M = r.maneuvers || [];
  let s = 0, i = 0, n = 0;
  while (s < Lm - 4 && n++ < 40000) {
    const m = M.find((q) => q.s > s - 30 && q.s < s + 120 && (q.type === 'roundabout' || TURN.test(q.type) || (/^(slight|keep)-/.test(q.type) && q.ramp)));
    const near = m && m.s - s < 60;
    lights = near && !o.noBlink ? ((m.type === 'roundabout' || /right/.test(m.type)) ? { right: true } : { left: true }) : {};
    let want = (o.speed || 12) ;
    if (m && (m.type === 'roundabout' || TURN.test(m.type))) want = Math.min(want, 7);
    if (o.onStep) { const w = o.onStep(s); if (w === 'break') break; if (Number.isFinite(w)) want = w; }
    want = Math.min(want, Math.sqrt(2 * 1.2 * Math.max(0, Lm - 4 - s)) + 0.5);
    const vms = Math.max(0, truck.v / 3.6 + clamp(want - truck.v / 3.6, brake ? -0.7 : -0.12, 0.12));
    s = Math.min(Lm - 4, s + vms * 0.1);
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const f = (s - cum[i]) / ((cum[i + 1] - cum[i]) || 1);
    const dx = pts[2 * i + 2] - pts[2 * i], dz = pts[2 * i + 3] - pts[2 * i + 1];
    truck.x = pts[2 * i] + dx * f; truck.z = pts[2 * i + 1] + dz * f;
    let hd = Math.atan2(-dx, -dz) / (2 * Math.PI); if (hd < 0) hd += 1; truck.hd = hd;
    truck.v = vms * 3.6;
    step();
    if (!A.s || A.s.parking) break;
  }
  return s;
}

const r1 = A.startExam(st(), t);
ok(r1.ok && A.phase === 'examen' && r1.legs === 3 && guidance.active && guidance.dest.source === 'autoecole', `examen : parcours de ${r1.length} m en ${r1.legs} étapes (${A.s && `${A.s.planMan.turns} virages, ${A.s.planMan.rounds} rond(s)-point(s)`})`);
ok(r1.length > 1500 && r1.length <= 9000 && A.s.planMan.turns + A.s.planMan.rounds >= 4, 'parcours assez riche en manœuvres');
ok(/examinateur/.test(said[said.length - 1]) && !/\d/.test(said[said.length - 1]), `accueil : « ${said[said.length - 1]} »`);
let emerg = false;
for (let leg = 0; leg < 3 && A.s && !A.s.parking; leg++) {
  driveRoute({
    onStep: () => {
      const E = A.s && A.s.emergency;
      if (E && E.state === 'none' && A.s.leg >= 1) A.s.moveS = 1000;   // exercice armé tout de suite
      if (E && E.state === 'run') { emerg = true; brake = 1; return 0; }
      brake = 0;
      return E && E.state === 'armed' ? 13 : undefined;
    },
  });
  for (let k = 0; k < 30 && A.s && !A.s.parking && A.s.leg === leg; k++) { truck.v = 0; step(); }
}
brake = 0;
ok(emerg && A.result == null && A.s && A.s.emergency.result, `freinage d'urgence : ${A.s && A.s.emergency.result && `${A.s.emergency.result.v0} km/h, réaction ${A.s.emergency.result.react} s, ${A.s.emergency.result.dist} m (théorique ${A.s.emergency.result.theo} m)`}`);
ok(A.s && A.s.parking && /frein de stationnement/.test(said.join(' | ')), 'fin du parcours : consigne d’arrêt');
const sx = checkScene(screen.autoecoleScene(A.view(), 512, 1024, { snap: guidance.active ? guidance.snapshot() : null }), 512, 1024);
ok(sx.bad === 0, 'scène téléphone (examen) valide');
const turnsOk = A.s ? (A.s.good.turns || 0) + (A.s.good.rounds || 0) : 0;
const signalFaults = A.s ? A.s.faults.filter((f) => f.cat === 'signal').length : -1;
ok(turnsOk >= 3 && signalFaults <= 1, `clignotants croisés avec l'itinéraire : ${turnsOk} manœuvres propres, ${signalFaults} faute(s) de clignotant`);
truck.v = 0; parkBrake = true;
for (let k = 0; k < 40 && A.s; k++) step();
parkBrake = false;
const ex = results[results.length - 1];
ok(A.phase === 'resultat' && ex.mode === 'examen' && ex.verdict === 'Reçu' && ex.score >= PASS, `verdict : ${ex.verdict} avec ${ex.score}/${MAX} (fautes : ${ex.faults.map((f) => f.label).join(', ') || 'aucune'})`);
ok(/reçu/.test(said[said.length - 1]) && !/\d/.test(said[said.length - 1]), `annonce : « ${said[said.length - 1]} »`);
A.dismiss();

// examen avec un choc : ajourné
const r2 = A.startExam(st(), t);
ok(r2.ok, 'deuxième examen');
driveRoute({ onStep: (s) => { if (s > 300 && wearC < 0.02) wearC = 0.03; if (A.s && A.s.elim) return 'break'; } });
ok(A.s && A.s.elim && A.s.faults.some((f) => f.label === 'Choc' && f.elim), 'choc pendant l’examen : faute éliminatoire');
// l'examen continue jusqu'à la fin, on l'arrête ici en terminant le parcours
while (A.s && !A.s.parking) { const L = A.s.legs[A.s.leg]; truck.x = L.x; truck.z = L.z; truck.v = 0; for (let k = 0; k < 5; k++) step(); }
truck.v = 0; parkBrake = true;
for (let k = 0; k < 40 && A.s; k++) step();
parkBrake = false;
const ex2 = results[results.length - 1];
ok(ex2.verdict === 'Ajourné' && ex2.elim && /ajourné/.test(said[said.length - 1]) && /choc/i.test(said[said.length - 1]), `verdict : ${ex2.verdict} (« ${said[said.length - 1]} »)`);
A.dismiss();

// interruption
const r3 = A.startExam(st(), t); if (!r3.ok) console.log('   ', r3.error);
ok(r3.ok && A.stop(t).ok && results[results.length - 1].verdict === 'Interrompu' && (!guidance.active || guidance.dest.source !== 'autoecole'), 'examen interrompu : guidage arrêté, verdict « Interrompu »');
const saved = JSON.parse(fs.readFileSync(tmp, 'utf8'));
ok(saved.totals.exams === 3 && saved.totals.passed === 1 && saved.totals.lessons === 1 && saved.history.length === 4, `historique persisté : ${saved.totals.exams} examens, ${saved.totals.passed} réussi, ${saved.totals.lessons} leçon`);
try { fs.unlinkSync(tmp); } catch {}
finish();
