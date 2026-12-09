'use strict';
// Tests du pack « livreur » (server/livreur.js, scène téléphone de server/extras-screen.js), sans le jeu ni le serveur :
// tournée complète sur la carte Île-de-France générée (monde idf) avec une fausse télémétrie :
// proposition (lieux réels, créneaux à l'heure du jeu), acceptation, guidage automatique vers le dépôt, chargement
// (arrêt < 30 m + feux de détresse), guidage vers chaque arrêt, livraisons, colis fragile abîmé par un freinage
// brusque, client absent, bilan (gains, avis, XP), persistance ; refus, expiration, VTC occupé ; scènes RDS1.
// La carte idf absente (node tools/build-map.js) : seule la partie sans carte tourne.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Livreur, LEVELS } = require('../livreur');
const { buildPlaces, roadPointNear, homeAddressPoint, sitePointNear } = require('../vtc');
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
  console.log(fails ? `\n${fails} échec(s)` : '\nlivreur : tout passe');
  process.exit(fails ? 1 : 0);
}

// ---------------------------------------------------------------- sans carte
{
  ok(LEVELS.length === 4 && LEVELS[0].xp === 0, 'quatre niveaux de carrière');
  const L0 = new Livreur({});
  ok(L0.setOnline(true, 0).ok && L0.phase === 'idle' && L0.view(0).on, 'en service sans carte');
  ok(!L0.forceRequest({ pos: { x: 1, z: 1 } }, 0).ok, 'sans graphe : pas de tournée, sans planter');
  const sc = checkScene(screen.livreurScene(L0.view(0), 512, 1024, {}), 512, 1024);
  ok(sc.bad === 0 && sc.texts.length > 2, `scène téléphone « en service » valide (${sc.texts.length} textes)`);
}

const { MapData } = require('../mapdata');
const { Router } = require('../router');
const { Guidance } = require('../guidance');
const mapdata = new MapData();
mapdata.world = 'idf';
if (!mapdata.byId || !mapdata.byId.has('idf')) { console.log('carte « idf » non générée : tournée complète ignorée'); finish(); }
const router = new Router();
router.load(mapdata.graphBuffer('idf'));
router.setCities(mapdata.cities('idf'));
const guidance = new Guidance(router, () => {});
const places = buildPlaces({ depots: mapdata.depots().filter((d) => d.world === 'idf'), cities: mapdata.cities('idf'), router });

const START = { x: -797.9, z: 508.3 };   // Vincennes
const tmp = path.join(os.tmpdir(), `roaddeck-livreur-test-${process.pid}.json`);
const said = [], sounds = [], tours = [];
let t = Date.UTC(2026, 11, 6, 9, 0, 0), vtcBusy = false;
const L = new Livreur({ router, guidance, places: () => places, roadPointNear, homeAddressPoint, sitePointNear, file: tmp, rnd: lcg(7), say: (s) => said.push(s), sound: (k) => sounds.push(k), onTour: (r) => tours.push(r), busy: () => vtcBusy, cfg: { offerDelayS: [2, 3] } });
const truck = { x: START.x, z: START.z, hd: 0, v: 0 };
let hazard = false, gameMin = 2 * 1440 + 9 * 60, wearC = 0.01;
const st = () => ({ mode: 'live', paused: false, pos: { x: truck.x, y: 0, z: truck.z, hd: truck.hd }, speedKmh: truck.v * 3.6, limitKmh: 50, hazard, hazardKnown: true, gameTime: gameMin, timeScale: 19, wear: { cabin: wearC, chassis: 0.01 } });
const step = (ms = 100) => { t += ms; gameMin += (ms / 1000) * 19 / 60; guidance.update(st().pos, t); L.tick(st(), t); };
function driveRoute(speedFn = () => 12, onStep) {
  const r = guidance.route;
  if (!r) return 0;
  const pts = r.pts, cum = r.cum, Lm = r.length;
  let s = 0, i = 0, n = 0;
  while (s < Lm - 6 && n++ < 30000) {
    const want = Math.min(speedFn(s), Math.sqrt(2 * 1.5 * Math.max(0, Lm - 6 - s)) + 1);
    const v = truck.v + clamp(want - truck.v, -0.15, 0.15);
    s = Math.min(Lm - 6, s + v * 0.1);
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const f = (s - cum[i]) / ((cum[i + 1] - cum[i]) || 1);
    const dx = pts[2 * i + 2] - pts[2 * i], dz = pts[2 * i + 3] - pts[2 * i + 1];
    truck.x = pts[2 * i] + dx * f; truck.z = pts[2 * i + 1] + dz * f;
    let hd = Math.atan2(-dx, -dz) / (2 * Math.PI); if (hd < 0) hd += 1; truck.hd = hd;
    truck.v = v;
    step(100);
    if (onStep && onStep(s) === 'break') break;
  }
  return s;
}
function stopAndHazard(holdMs = 2000) {
  while (truck.v > 0) { truck.v = Math.max(0, truck.v - 0.25); step(100); }
  truck.v = 0; hazard = true;
  for (let k = 0; k < holdMs / 100; k++) step(100);
  hazard = false; step(100);
}

L.setOnline(true, t);
for (let k = 0; k < 100 && L.phase === 'idle'; k++) step(100);
const v1 = L.view(t);
ok(L.phase === 'offer' && v1.offer && v1.offer.parcels.length >= 3 && v1.offer.estimate > 10, `tournée proposée : ${v1.offer && `${v1.offer.parcels.length} colis depuis ${v1.offer.depot.name}, ${v1.offer.lengthM} m, ${v1.offer.estimate} €`}`);
ok(v1.offer && v1.offer.stops.every((s) => s.name && !/^(ville de|mairie|autoroute)/i.test(s.name)) && !/^(ville de|mairie)/i.test(v1.offer.depot.name), `lieux crédibles : ${v1.offer && v1.offer.stops.map((s) => s.name).join(' | ')}`);
ok(v1.offer && /la poste|ups|geodis|on transport|chronopost|dhl|dpd|gls/i.test(v1.offer.depot.name), `dépôt = site de messagerie : ${v1.offer && v1.offer.depot.name}`);
{
  // arrêts : commerce réel à 150 m au plus de son emplacement, ou adresse de particulier dans la zone d'une ville
  const zoneOk = (s) => (places.cities || []).some((c) => (c.pts && c.pts.length ? c.pts : [[c.x, c.z, 300]]).some((z) => Math.hypot(z[0] - s.x, z[1] - s.z) <= Math.min(Math.max(+z[2] || 300, 120), 600)));
  const siteOk = (s) => places.some((q) => q.kind === 'lieu' && q.name === s.name && Math.hypot(q.x - s.x, q.z - s.z) <= 150);
  const bad = L.offer ? L.offer.tour.stops.map((s) => s.pt).filter((s) => !siteOk(s) && !zoneOk(s)) : [true];
  ok(bad.length === 0, `arrêts devant un lieu réel ou dans une ville (${bad.map((s) => s.name).join(', ') || 'tous'})`);
}
ok(v1.offer && v1.offer.parcels.every((p) => p.slot && p.slotLabel), `créneaux à l'heure du jeu : ${v1.offer && v1.offer.parcels.map((p) => `${p.kindLabel} ${p.slotLabel}`).join(', ')}`);
ok(sounds.includes('colis') && /Nouvelle tournée/.test(said[said.length - 1]) && !/\d/.test(said[said.length - 1]), `annonce (sans chiffres) : « ${said[said.length - 1]} »`);
let sc = checkScene(screen.livreurScene(v1, 512, 1024, {}), 512, 1024);
ok(sc.bad === 0 && sc.texts.some((x) => /Accepter/i.test(x)), 'scène téléphone (proposition) valide');

// expiration puis refus
for (let k = 0; k < 320 && L.phase === 'offer'; k++) step(100);
ok(L.phase === 'idle' && /expirée/.test(said.join(' ')), 'proposition expirée après 30 s');
for (let k = 0; k < 100 && L.phase === 'idle'; k++) step(100);
ok(L.decline(null, t).ok && L.phase === 'idle', 'proposition refusée');
// VTC occupé : pas de proposition
vtcBusy = true;
for (let k = 0; k < 60; k++) step(100);
ok(L.phase === 'idle', 'course VTC en cours : aucune tournée proposée');
vtcBusy = false;

// tournée forcée : 4 colis, le premier fragile, le client du premier arrêt « adresse » absent si possible
const fr = L.forceRequest(st(), t, { parcels: 4, kind: 'fragile' });
ok(fr.ok && L.phase === 'offer', 'tournée forcée (simulateur)');
const offer = L.view(t).offer;
ok(L.accept(offer.id, t).ok && L.phase === 'loading' && guidance.active && guidance.dest.source === 'livreur', `acceptée : guidage auto vers le dépôt (${guidance.route && Math.round(guidance.route.length)} m)`);
driveRoute(() => 12);
for (let k = 0; k < 15; k++) { truck.v = 0; step(100); }
ok(L.view(t).tour.hint === 'hazard' && L.phase === 'loading', 'au dépôt sans feux de détresse : indice « warnings »');
const snd0 = sounds.length;
stopAndHazard();
ok(L.view(t).tour.step === 'loading', 'chargement en cours');
{
  const seq = sounds.slice(snd0).join(' ');
  ok(seq === 'portes carton scan carton scan carton scan carton scan claque', `chargement : portes, carton + scan par colis, portes (${seq})`);
}
for (let k = 0; k < 140; k++) step(100);   // chargement : 6 s + 1,5 s par colis
ok(L.phase === 'route' && L.tour.parcels.every((p) => p.state === 'aboard') && guidance.dest && guidance.dest.source === 'livreur' && /Colis 1\/4/.test(guidance.dest.name), `colis chargés, guidage vers ${guidance.dest && guidance.dest.name}`);
ok(/Colis chargés. Premier arrêt/.test(said.join(' | ')) && /fragile/.test(said[said.length - 1]), `annonce du premier arrêt : « ${said[said.length - 1]} »`);
sc = checkScene(screen.livreurScene(L.view(t), 512, 1024, { snap: guidance.snapshot(), gameTime: gameMin }), 512, 1024);
ok(sc.bad === 0 && sc.texts.some((x) => /LIVRAISON 1 \/ 4/i.test(x)), 'scène téléphone (en tournée) valide');

// premier arrêt (fragile) : un freinage brusque en route
let braked = false;
driveRoute((s) => (s > 200 && !braked ? 14 : 12), (s) => {
  if (!braked && s > 260 && truck.v > 12) { braked = true; for (let k = 0; k < 6; k++) { truck.v = Math.max(0, truck.v - 0.9); step(100); } }
});
stopAndHazard();
const p1 = L.tour ? L.tour.parcels[0] : L.last.items[0];
ok(braked && L.data && (L.tour ? L.tour.ev.brake : L.last.ev.brake) >= 1 && p1.damage >= 10, `freinage brusque : colis fragile abîmé (${p1.damage} %)`);
ok(/Doucement|fragile|Freinage/.test(said.join(' | ')), 'le moniteur de colis prévient du freinage');
ok(L.tour && L.tour.parcels[0].state !== 'aboard' && L.tour.si === 1, `colis 1 : ${L.tour && L.tour.parcels[0].state}, avis « ${L.tour && L.tour.parcels[0].review} »`);
for (let i = 1; i < 4 && L.tour; i++) { driveRoute(() => 12); stopAndHazard(); }
ok(L.phase === 'done' && L.last && L.last.parcels === 4 && L.last.delivered + L.last.absent === 4 && L.last.earned > 0, `tournée terminée : ${L.last && `${L.last.delivered}/4 livrés, ${L.last.absent} absent(s), ${L.last.earned} €, ${L.last.km} km, +${L.last.xp} XP`}`);
ok(!guidance.active || guidance.dest.source !== 'livreur', 'guidage livreur arrêté');
ok(tours.length === 1 && /Tournée terminée/.test(said.join(' | ')) && !/\d/.test(said.filter((s) => /Tournée terminée/.test(s))[0]), `bilan vocal : « ${said.filter((s) => /Tournée terminée/.test(s))[0]} »`);
sc = checkScene(screen.livreurScene(L.view(t), 512, 1024, {}), 512, 1024);
ok(sc.bad === 0, 'scène téléphone (bilan) valide');
const saved = JSON.parse(fs.readFileSync(tmp, 'utf8'));
ok(saved.totals.tours === 1 && saved.history.length === 1 && saved.career.xp === L.last.xp, 'gains, historique et XP persistés');

// client absent + annulation
for (let k = 0; k < 200 && L.phase === 'done'; k++) step(100);
ok(L.phase === 'idle', 'retour en attente après le bilan');
const fr2 = L.forceRequest(st(), t, { parcels: 3, absent: true });
const o2 = L.view(t).offer;
const absentOk = fr2.ok && o2 && L.offer.tour.parcels.some((p) => p.absent);
const absIdx = absentOk ? L.offer.tour.parcels.findIndex((p) => p.absent) : -1;
L.accept(null, t);
if (absIdx >= 0 && absIdx < 2) {
  driveRoute(() => 12); stopAndHazard(); for (let k = 0; k < 50; k++) step(100);
  for (let i = 0; i <= absIdx; i++) { driveRoute(() => 12); stopAndHazard(); }
  ok(L.tour && L.tour.parcels[absIdx].state === 'absent' && /avis de passage/.test(said.join(' | ')), `client absent (colis ${absIdx + 1}) : avis de passage`);
} else ok(absIdx >= 0, `client absent tiré (colis ${absIdx + 1}, non joué au-delà du deuxième arrêt)`);
ok(L.cancel(t).ok && L.phase === 'done' && L.last.cancelled === 'annulée' && L.last.xp === 0, 'tournée annulée : pas d’XP');

// ------------------------------------------------------------------ adresses habitées (pas en rase campagne ni sur un pont)
{
  const R = new Router();
  R.load(mapdata.graphBuffer('idf'));
  const rndA = lcg(5);
  const check = (label) => {
    let n = 0, bad = 0, near = 0;
    for (let i = 0; i < 300; i++) {
      const q = R.randomAddressPoint(0, 0, 0, Infinity, rndA);
      if (!q) continue;
      const rp = roadPointNear(R, q.x, q.z, 60, true);
      if (!rp) continue;
      n++;
      if (rp.cls <= 2 || rp.cls >= 6 || R.eFlags[rp.edge] & (1 | 2 | 8)) bad++;
      if (R.areaList && R.areaList.length && R.areaDistance(rp.x, rp.z, 80) <= 80) near++;
    }
    return { n, bad, near };
  };
  const a0 = check('sans zones');
  ok(a0.n >= 250 && a0.bad === 0, `sans zones bâties : ${a0.n} adresses, toutes sur une rue locale (${a0.bad} hors)`);
  const za = R.setAreas(mapdata.areas('idf'));
  if (za) {
    const a1 = check('zones');
    ok(a1.n >= 250 && a1.bad === 0 && a1.near === a1.n, `avec ${za} zones bâties : ${a1.n} adresses, ${a1.near} à moins de 80 m d'une zone, ${a1.bad} hors rue locale`);
  } else console.log('(areas.json absent : node tools/build-map.js --areas-only)');
  ok(R.setAreas([[0, 0, 10, 0, 10, 10, 0, 10]]) === 1 && R.areaDistance(5, 5) === 0 && Math.abs(R.areaDistance(15, 5) - 5) < 1e-9 && R.areaDistance(500, 5) === Infinity, 'distance à une zone : dedans 0, à côté 5 m, loin Infinity');
}

try { fs.unlinkSync(tmp); } catch {}
finish();
