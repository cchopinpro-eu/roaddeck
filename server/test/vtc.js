'use strict';
// Tests du mode VTC (server/vtc.js, server/vtcscreen.js), sans le jeu ni le serveur :
// - tarif, majoration (heure du jeu), note, pourboire, défis, persistance ;
// - cycle complet sur la carte Île-de-France générée (monde idf) avec une fausse télémétrie : demande, acceptation,
//   guidage vers le client, arrêt + feux de détresse, client à bord, guidage vers la destination, dépose, note ;
// - repli sans canal « feux de détresse » (arrêt de 5 s), refus, expiration, excès de vitesse, choc ;
// - scènes RDS1 de l'écran de cabine (surimpression) et du téléphone, à chaque phase.
// Usage : node test/vtc.js [--out <dossier>]   (écrit les scènes vtc_*.txt pour hooktest.exe render)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Vtc, buildPlaces, roadPointNear, fareOf, rateRide, surgeAt, euros, eurosVoice, synthSound } = require('../vtc');
const vtcscreen = require('../vtcscreen');

let fails = 0;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const outIdx = process.argv.indexOf('--out');
const OUT = outIdx > 0 ? process.argv[outIdx + 1] : null;
if (OUT) fs.mkdirSync(OUT, { recursive: true });

// hasard reproductible
function lcg(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

// Syntaxe RDS1 (comme test/ingame.js)
function checkScene(scene, W, H) {
  const lines = scene.trim().split('\n');
  const head = lines[0].split(' ');
  let bad = 0;
  if (head[0] !== 'RDS1' || +head[1] !== W || +head[2] !== H) bad++;
  if (lines[lines.length - 1] !== 'E') bad++;
  const num = (t) => Number.isFinite(+t);
  const col = (t) => /^[0-9a-f]{8}$/i.test(t);
  for (const l of lines.slice(1, -1)) {
    const t = l.split(' ');
    let good = col(t[1]);
    switch (t[0]) {
      case 'F': good = good && t.length === 2; break;
      case 'P': good = good && t.length === 3 + 2 * +t[2] && t.slice(2).every(num); break;
      case 'L': good = good && t.length === 4 + 2 * +t[3] && t.slice(2).every(num); break;
      case 'C': good = good && t.length === 5 && t.slice(2).every(num); break;
      case 'O': good = good && t.length === 6 && t.slice(2).every(num); break;
      case 'R': good = good && t.length === 7 && t.slice(2).every(num); break;
      case 'T': good = good && t.length >= 10 && num(t[2]) && num(t[3]) && /^[lcr]$/.test(t[4]) && t.slice(5, 9).every(num); break;
      default: good = false;
    }
    if (!good) { bad++; if (bad < 4) console.log('   ligne invalide :', l.slice(0, 120)); }
  }
  return { bad, texts: lines.filter((l) => l.startsWith('T ')).map((l) => l.split(' ').slice(9).join(' ')) };
}

// ------------------------------------------------------------------ tarif, note
{
  const f = fareOf(5000, 600, 1);
  ok(Math.abs(f.total - (2.6 + 5 * 1.15 + 10 * 0.32)) < 0.06, `tarif 5 km / 10 min : ${euros(f.total)}`);
  ok(fareOf(300, 60).total === 7, 'course minimale : 7 €');
  ok(fareOf(5000, 600, 1.35).total > f.total * 1.3, 'majoration × 1,35 appliquée');
  const rush = surgeAt(2 * 1440 + 8 * 60), night = surgeAt(23 * 60), calm = surgeAt(14 * 60), none = surgeAt(0);
  ok(rush.k === 1.35 && /pointe/.test(rush.label) && night.k === 1.2 && calm.k === 1 && none.k === 1, `majoration à l'heure du jeu : 8 h ${rush.k}, 23 h ${night.k}, 14 h ${calm.k}`);
  ok(rateRide({}) === 5 && rateRide({ speeding: 1 }) === 4 && rateRide({ crash: 2 }) <= 3 && rateRide({ speeding: 5, brake: 5, crash: 5, late: 2 }) === 1, 'note : 5 sans faute, 4 après un excès, 1 au minimum');
  ok(eurosVoice(14.2) === '14 euros 20' && eurosVoice(7) === '7 euros' && euros(3.5) === '3,50 €', `montants : ${eurosVoice(14.2)} / ${euros(3.5)}`);
  const w = synthSound('door');
  ok(w.toString('ascii', 0, 4) === 'RIFF' && w.length > 10000, `son de portière généré (${w.length} o)`);
}

// ------------------------------------------------------------------ cycle complet sur la carte idf
const { MapData } = require('../mapdata');
const { Router } = require('../router');
const { Guidance } = require('../guidance');
const mapdata = new MapData();
mapdata.world = 'idf'; // sans setOverride : ne pas écrire data/map/state.json du serveur
if (!mapdata.byId || !mapdata.byId.has('idf')) {
  console.log('carte « idf » non générée (node tools/build-map.js) : cycle complet ignoré');
  finish();
}
const router = new Router();
router.load(mapdata.graphBuffer('idf'));
router.setCities(mapdata.cities('idf'));
const guidance = new Guidance(router, () => {});
const places = buildPlaces({ depots: mapdata.depots().filter((d) => d.world === 'idf'), cities: mapdata.cities('idf'), router });
ok(places.length > 50 && places.some((p) => /Auchan/.test(p.name)), `lieux des clients : ${places.length} (ex. ${places.filter((p) => p.kind === 'lieu').slice(0, 3).map((p) => p.name).join(', ')})`);

const START = { x: -797.9, z: 508.3 };   // Vincennes (tracé de démo)
const rp = roadPointNear(router, START.x + 40, START.z + 40, 300);
ok(rp && rp.d < 120 && !(router.eFlags[rp.edge] & 1) && rp.cls < 6, `point de prise en charge au bord d'une route praticable (${rp && Math.round(rp.d)} m, classe ${rp && rp.cls})`);

const tmp = path.join(os.tmpdir(), `roaddeck-vtc-test-${process.pid}.json`);
const said = [], sounds = [];
let t = Date.UTC(2026, 11, 6, 12, 0, 0);
const vtc = new Vtc({
  router, guidance, places: () => places, file: tmp, rnd: lcg(42),
  say: (s) => said.push(s), sound: (k) => sounds.push(k),
  cfg: { requestDelayS: [2, 3] },
});
const truck = { x: START.x, z: START.z, hd: 0, v: 0 };
let hazard = false, hazardKnown = true, limit = 50, wearC = 0.02;
let reversing = false;
let gameFixed = true, gameMin = 2 * 1440 + 8 * 60, fuel = 50;
const L100 = 9.5;
const st = () => ({ mode: 'live', paused: false, pos: { x: truck.x, y: 0, z: truck.z, hd: truck.hd }, speedKmh: truck.v * 3.6, limitKmh: limit, hazard, hazardKnown, gameTime: gameFixed ? 2 * 1440 + 8 * 60 : gameMin, timeScale: 19, wear: { cabin: wearC, chassis: 0.01 }, fuelL: fuel, fuelLkm: L100 / 100, reversing });
let curVtc = null;
const step = (dtMs) => { t += dtMs; gameMin += (dtMs / 1000) * 19 / 60; guidance.update(st().pos, t); (curVtc || vtc).tick(st(), t); };
const sceneAt = (name) => {
  if (!OUT) return;
  fs.writeFileSync(path.join(OUT, `vtc_phone_${name}.txt`), vtcscreen.phoneScene(vtc.view(t), 512, 1024, { snap: guidance.active ? guidance.snapshot() : null, route: guidance.route, gameTime: st().gameTime }));
};

// Suit l'itinéraire du guidage jusqu'à ~6 m du bout ; speedFn(s) -> m/s ; renvoie la distance parcourue
function driveRoute(speedFn = () => 13, onStep) {
  const r = guidance.route;
  const pts = r.pts, cum = r.cum, L = r.length;
  let s = 0, i = 0, n = 0;
  while (s < L - 6 && n++ < 80000) {
    // vitesse visée, atteinte en douceur (1,5 m/s² au plus), ralentissement avant le bout de l'itinéraire
    const want = Math.min(speedFn(s), Math.sqrt(2 * 1.5 * Math.max(0, L - 6 - s)) + 1);
    const v = truck.v + clamp(want - truck.v, -0.15, 0.15);
    s = Math.min(L - 6, s + v * 0.1);
    fuel -= (v * 0.1 / 1000) * L100 / 100;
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

ok(vtc.phase === 'offline', 'hors ligne au départ');
vtc.setOnline(true, t);
ok(vtc.phase === 'idle', 'en ligne : attente de course');
for (let k = 0; k < 200 && vtc.phase === 'idle'; k++) step(100);
const v1 = vtc.view(t);
ok(vtc.phase === 'request' && v1.offer && v1.offer.price >= 7, `demande entrante : ${v1.offer && `${v1.offer.client.name} ★${v1.offer.client.rating}, ${v1.offer.pickup.name} (${v1.offer.approachM} m) -> ${v1.offer.dest.name} (${v1.offer.tripM} m), ${euros(v1.offer.price)} ${v1.offer.surge}`}`);
ok(sounds[0] === 'ring' && /Nouvelle course/.test(said[said.length - 1] || ''), `sonnerie + voix : « ${said[said.length - 1]} »`);
ok(v1.offer && v1.offer.surge === 'Heure de pointe', 'majoration « heure de pointe » à 8 h (heure du jeu)');
sceneAt('demande');
if (OUT) fs.writeFileSync(path.join(OUT, 'vtc_cabine_demande.json'), JSON.stringify(vtc.view(t)));
const ph = checkScene(vtcscreen.phoneScene(vtc.view(t), 512, 1024, {}), 512, 1024);
ok(ph.bad === 0 && ph.texts.some((x) => /Accepter/.test(x)) && ph.texts.some((x) => x.includes(v1.offer.client.name)), `scène téléphone (demande) valide, ${ph.texts.length} textes`);
const cab = vtcscreen.cabinOverlay(vtc.view(t), { W: 1024, H: 1012, big: true, snap: null });
ok(cab.lines.length > 5 && cab.lines.every((l) => /^[FPLCORT] /.test(l)), `surimpression cabine (demande) : ${cab.lines.length} commandes`);

// acceptation (id périmé refusé)
ok(!vtc.accept('autre', t).ok, 'acceptation d’une demande périmée refusée');
const acc = vtc.accept(v1.offer.id, t);
ok(acc.ok && vtc.phase === 'pickup' && guidance.active && guidance.dest.source === 'vtc', `acceptée : guidage vers le client (${guidance.route && Math.round(guidance.route.length)} m)`);
sceneAt('approche');
driveRoute(() => 12);
let v2 = vtc.view(t);
ok(v2.ride && v2.ride.near && vtc.phase === 'pickup', `arrivé au point de prise en charge (indice : ${v2.ride && v2.ride.hint})`);
for (let k = 0; k < 15; k++) { truck.v = 0; step(100); }
ok(vtc.view(t).ride.hint === 'hazard', 'arrêté sans feux de détresse : le client attend (indice « warnings »)');
ok(vtc.phase === 'pickup', 'pas de montée sans feux de détresse');
sceneAt('attente');
stopAndHazard();
ok(vtc.phase === 'ride' && sounds.includes('door') && guidance.dest && guidance.dest.name === v1.offer.dest.name, `client à bord (portière + voix « ${said.find((s) => /à bord/.test(s))} »), guidage vers ${guidance.dest && guidance.dest.name}`);
sceneAt('course');
if (OUT) fs.writeFileSync(path.join(OUT, 'vtc_view_course.json'), JSON.stringify(vtc.view(t)));
// course : un excès de vitesse (limite 50) sur ~200 m, puis conduite normale
let sp = 0;
driveRoute((s) => (s > 300 && s < 520 ? 19 : 12), () => { sp = vtc.ride ? vtc.ride.ev.speeding : sp; });
ok(sp === 1, `excès de vitesse détecté une fois (${sp})`);
stopAndHazard();
const v3 = vtc.view(t);
ok(vtc.phase === 'done' && v3.last && v3.last.stars === 4 && v3.last.fare > 7, `course terminée : ${v3.last && `${euros(v3.last.fare)} + ${euros(v3.last.tip)} de pourboire, ${v3.last.stars}★, « ${v3.last.comment} »`}`);
ok(!guidance.active || guidance.dest.source !== 'vtc', 'guidage VTC arrêté à la dépose');
ok(v3.today.rides === 1 && v3.today.earnings === v3.last.total && v3.totals.rides === 1, `gains du jour : ${euros(v3.today.earnings)}, 1 course`);
sceneAt('fin');
if (OUT) fs.writeFileSync(path.join(OUT, 'vtc_view_fin.json'), JSON.stringify(v3));
const ph2 = checkScene(vtcscreen.phoneScene(v3, 512, 1024, {}), 512, 1024);
ok(ph2.bad === 0 && ph2.texts.some((x) => /TERMIN/i.test(x)), 'scène téléphone (fin) valide');
const saved = JSON.parse(fs.readFileSync(tmp, 'utf8'));
ok(saved.history.length === 1 && saved.totals.rides === 1, 'historique et gains persistés (data/vtc.json)');

// ------------------------------------------------------------------ fin de résumé, refus, expiration
for (let k = 0; k < 160 && vtc.phase === 'done'; k++) step(100);
ok(vtc.phase === 'idle', 'retour en attente après le résumé');
for (let k = 0; k < 200 && vtc.phase === 'idle'; k++) step(100);
ok(vtc.phase === 'request', 'nouvelle demande');
ok(vtc.decline(null, t).ok && vtc.phase === 'idle', 'refusée');
for (let k = 0; k < 200 && vtc.phase === 'idle'; k++) step(100);
for (let k = 0; k < 170 && vtc.phase === 'request'; k++) step(100);
ok(vtc.phase === 'idle' && vtc.data.totals.expired === 1, 'demande expirée après 15 s');
ok(vtc.view(t).totals.acceptRate === 33, `taux d'acceptation : ${vtc.view(t).totals.acceptRate} %`);

// ------------------------------------------------------------------ repli sans feux de détresse + choc
hazardKnown = false;
for (let k = 0; k < 200 && vtc.phase === 'idle'; k++) step(100);
vtc.accept(null, t);
driveRoute(() => 12);
for (let k = 0; k < 10; k++) { truck.v = 0; step(100); }
ok(vtc.phase === 'pickup', 'sans canal feux de détresse : pas encore à bord après 1 s');
for (let k = 0; k < 50; k++) step(100);
ok(vtc.phase === 'ride', 'sans canal feux de détresse : à bord après 5 s d’arrêt');
driveRoute(() => 12, (s) => { if (s > 200 && s < 202) wearC += 0.01; });
for (let k = 0; k < 60; k++) { truck.v = 0; step(100); }
const v4 = vtc.view(t);
ok(vtc.phase === 'done' && v4.last.ev.crash === 1 && v4.last.stars <= 4, `choc détecté (${v4.last.ev.crash}), note ${v4.last.stars}★`);

// ------------------------------------------------------------------ annulation, hors ligne
hazardKnown = true;
for (let k = 0; k < 400 && vtc.phase !== 'request'; k++) step(100);
vtc.accept(null, t);
ok(vtc.cancel(t).ok && vtc.phase === 'done' && vtc.view(t).last.cancelled === 'driver', 'annulation par le chauffeur : non payée');
vtc.setOnline(false, t);
ok(vtc.phase === 'offline' || vtc.goOffline, 'hors ligne');
const vtc2 = new Vtc({ file: tmp });
ok(vtc2.data.totals.rides === 2 && vtc2.data.history.length === 3, `relecture de data/vtc.json : ${vtc2.data.totals.rides} courses payées, ${vtc2.data.history.length} dans l'historique`);
const ph3 = checkScene(vtcscreen.phoneScene(vtc2.view(t), 512, 1024, {}), 512, 1024);
ok(ph3.bad === 0 && ph3.texts.some((x) => /Hors ligne/.test(x)), 'scène téléphone (hors ligne) valide');
try { fs.unlinkSync(tmp); } catch {}

// ================================================================== VTC 2
// ------------------------------------------------------------------ migration de data/vtc.json (version 1)
{
  const f1 = path.join(os.tmpdir(), `roaddeck-vtc-mig-${process.pid}.json`);
  const v1 = { version: 1, totals: { rides: 2, earnings: 41.3, tips: 1.5, bonuses: 0, km: 15.2, ratingSum: 9, accepted: 3, declined: 4, expired: 4, cancelled: 1 },
    streak: { clean: 1, perfect: 0 }, daily: { day: '2026-12-06', rides: 2, bonusDone: false },
    history: [
      { id: 'b', at: '2026-12-06T20:25:05.979Z', client: 'Quentin', rating: 4.5, pickup: 'Avia Saint-Mandé', dest: 'Centre de Neuilly-sur-Marne', km: 9.4, min: 26.8, fare: 20.1, detail: { base: 2.6, km: 10.81, min: 6.68, surgeK: 1, total: 20.1 }, surge: '', tip: 0, bonus: 0, bonuses: [], total: 20.1, stars: 4, comment: 'Conduite un peu brusque.', ev: { speeding: 0, brake: 4, accel: 0, crash: 0, late: 0 }, gameTime: 1340 },
      { id: 'x', at: '2026-12-06T19:50:00.000Z', client: 'Léa', rating: 4.8, pickup: 'A', dest: 'B', cancelled: 'driver', fare: 0, tip: 0, bonus: 0, total: 0, km: 0.4, stars: null, ev: {} },
      { id: 'a', at: '2026-12-05T18:00:00.000Z', client: 'Hugo', rating: 4.9, pickup: 'C', dest: 'D', km: 5.8, min: 14, fare: 19.7, total: 21.2, tip: 1.5, bonus: 0, stars: 5, comment: 'Conduite très agréable, merci !', ev: { speeding: 0, brake: 0, accel: 0, crash: 0, late: 0 } },
    ] };
  fs.writeFileSync(f1, JSON.stringify(v1));
  const m = new Vtc({ file: f1, now: Date.UTC(2026, 11, 6, 21) });
  const d = m.data;
  ok(m.migrated && d.version === 2 && fs.existsSync(f1.replace(/\.json$/, '') + '.v1.bak.json'), 'migration v1 -> v2, sauvegarde .v1.bak.json');
  ok(d.totals.rides === 2 && d.totals.earnings === 41.3 && d.totals.declined === 4 && d.history.length === 3 && d.history[0].comment === 'Conduite un peu brusque.', 'migration : totaux et historique conservés');
  ok(d.career.xp > 0 && d.career.ratings.join(',') === '5,4' && d.days['2026-12-06'] && d.days['2026-12-06'].rides === 1 && d.career.badges.first, `migration : carrière reconstruite (${d.career.xp} XP, notes ${d.career.ratings}, badge « Première course »)`);
  ok(m.view(Date.UTC(2026, 11, 6, 21)).totals.rating === 4.5 && d.totals.net === 41.3, 'migration : note moyenne 4,5 et net = gains (pas de frais en v1)');
  const again = new Vtc({ file: f1 });
  ok(!again.migrated && again.data.career.xp === d.career.xp && again.data.history.length === 3, 'relecture de la version 2 : pas de seconde migration');
  for (const f of [f1, f1.replace(/\.json$/, '') + '.v1.bak.json']) { try { fs.unlinkSync(f); } catch {} }
}

// ------------------------------------------------------------------ courses forcées (profil, type, incident)
const tmp2 = path.join(os.tmpdir(), `roaddeck-vtc-test2-${process.pid}.json`);
const said2 = [];
const vtc3 = new Vtc({ router, guidance, places: () => places, file: tmp2, rnd: lcg(7), say: (s, u, voice) => said2.push({ s, voice: !!voice }), sound: (k) => said2.push({ s: `[${k}]` }), cfg: { requestDelayS: [2, 3], mix: { shared: 0, long: 0, booking: 0, incident: 0 }, noShowWaitS: 60 } });
curVtc = vtc3;
const SCN = {};
function scene3(name) {
  if (!OUT) return;
  fs.writeFileSync(path.join(OUT, `vtc_phone_${name}.txt`), vtcscreen.phoneScene(vtc3.view(t), 512, 1008, { snap: guidance.active ? guidance.snapshot() : null, route: guidance.route, gameTime: st().gameTime }));
}
function holdStop(ms = 2500) {
  while (truck.v > 0) { truck.v = Math.max(0, truck.v - 0.2); step(100); }
  hazard = true;
  for (let k = 0; k < ms / 100; k++) step(100);
  hazard = false; step(100);
}
// Course complète : demande forcée, acceptation, chaque arrêt ; o.speed(s) vitesse ; o.onSick : arrêt d'urgence
function runRide(req, o = {}) {
  while (vtc3.phase === 'done') step(500);
  let r = vtc3.forceRequest(st(), t, req);
  // aucune course possible là où la précédente s'est terminée : nouvel essai depuis le point de départ du test
  if (!r.ok) { truck.x = START.x; truck.z = START.z; truck.v = 0; step(100); r = vtc3.forceRequest(st(), t, req); }
  if (!r.ok) return { err: r.error };
  if (o.onOffer) o.onOffer(vtc3.view(t));
  if (o.scene) scene3(`${o.scene}_demande`);
  vtc3.accept(r.offer.id, t);
  if (r.offer.kind === 'booking') { if (o.onBooked) o.onBooked(); for (let k = 0; k < 3000 && vtc3.phase !== 'pickup'; k++) step(500); }
  let guard = 0, shot = false, broke = false;
  while ((vtc3.phase === 'pickup' || vtc3.phase === 'ride') && guard++ < 20) {
    const ride = vtc3.ride, key = `${ride.si}`;
    for (let k = 0; k < 30 && !guidance.route; k++) step(100);
    if (!guidance.route) { console.log(`   (pas d'itinéraire : phase ${vtc3.phase}, arrêt ${ride.si} ${ride.stops[ride.si] && ride.stops[ride.si].type}, incident ${JSON.stringify(ride.incident)})`); break; }
    const route0 = guidance.route;
    const next = ride.stops[ride.si];
    driveRoute((s) => (o.speed ? o.speed(s, vtc3.phase) : 12), (s) => {
      const I = vtc3.ride && vtc3.ride.incident;
      if (I && I.type === 'sick' && I.state === 'ask' && !o.ignoreSick) {
        if (o.scene && !o.shotI) { o.shotI = true; scene3(`${o.scene}_incident`); }
        if (o.sickDelay) { for (let k = 0; k < o.sickDelay * 10; k++) step(100); }
        while (truck.v > 0) { truck.v = Math.max(0, truck.v - 0.6); step(100); }
        hazard = true;
        for (let k = 0; k < 400 && vtc3.ride && vtc3.ride.incident.state !== 'done'; k++) step(100);
        hazard = false;
      }
      if (o.onStep) o.onStep(s);
      if (o.scene && !shot && vtc3.phase === 'ride' && s > 400) { shot = true; scene3(`${o.scene}_course`); }
      if (guidance.route !== route0 && vtc3.ride && vtc3.ride.incident && vtc3.ride.incident.type === 'reroute' && !broke) { broke = true; return 'break'; }
      return null;
    });
    if (!vtc3.ride) break;
    if (broke === true && `${vtc3.ride.si}` === key && next.type !== 'via') { broke = 'done'; continue; }  // nouvel itinéraire (changement de destination)
    if (next.type === 'via') { step(200); continue; }
    holdStop(o.holdMs || 2500);
    const I = vtc3.ride && vtc3.ride.incident;
    if (I && I.type === 'noshow' && I.state === 'waiting') {
      if (o.scene) scene3(`${o.scene}_absent`);
      for (let k = 0; k < 2000 && vtc3.ride && vtc3.ride.incident.state === 'waiting'; k++) step(100);
    }
    if (vtc3.ride && vtc3.ride.early) {
      hazard = true;
      for (let k = 0; k < 30; k++) step(100);
      if (o.scene) scene3(`${o.scene}_en_avance`);
      for (let k = 0; k < 6000 && vtc3.ride && vtc3.ride.early; k++) step(200);
      for (let k = 0; k < 20; k++) step(100);
      hazard = false;
    }
  }
  if (o.scene) scene3(`${o.scene}_fin`);
  return { last: vtc3.last, view: vtc3.view(t) };
}
vtc3.setOnline(true, t);
truck.x = START.x; truck.z = START.z; truck.v = 0;

// client pressé : rapide puis lent
{
  limit = 130;   // course rapide sans excès de vitesse (la course tirée peut passer par une voie rapide)
  const a = runRide({ kind: 'normal', profile: 'presse', incident: 'none' }, { scene: 'presse', speed: () => 22 });
  limit = 50;
  const adjA = a.last && a.last.detail && a.last.detail.adj.map((x) => x.label).join(', ');
  ok(a.last && a.last.profile === 'presse' && /à l’heure/.test(adjA), `client pressé, course rapide : bonus (« ${adjA} », rapport ${a.last && a.last.clients[0].ratio}, ${JSON.stringify(a.last && a.last.ev)})`);
  const b = runRide({ kind: 'normal', profile: 'presse', incident: 'none' }, { speed: (s, ph) => (ph === 'ride' ? 4.5 : 12) });
  const adjB = b.last && b.last.detail && b.last.detail.adj.map((x) => x.label).join(', ');
  ok(b.last && /trop lent/.test(adjB) && b.last.stars <= 4, `client pressé, course lente : pénalité (« ${adjB} », ${b.last && b.last.stars}★)`);
  ok(said2.some((x) => x.voice && /rendez-vous|retard/.test(x.s)), 'réplique vocale du client pressé à la montée (voix du client)');
}
// senior : freinages comptent double
{
  let hit = false;
  const r = runRide({ kind: 'normal', profile: 'senior', incident: 'none' }, { scene: 'senior', onStep: (s) => { if (!hit && vtc3.phase === 'ride' && s > 300) { hit = true; truck.v = Math.max(0, truck.v - 4.5); step(100); step(500); } } });
  ok(r.last && r.last.profile === 'senior' && r.last.ev.brake >= 1 && r.last.stars <= 4, `senior : freinage brusque sévèrement noté (${r.last && r.last.ev.brake} freinage(s), ${r.last && r.last.stars}★)`);
}
// course partagée
{
  const r = runRide({ kind: 'shared', incident: 'none' }, { scene: 'partagee' });
  ok(r.last && r.last.kind === 'shared' && r.last.clients.length === 2 && r.last.clients.every((c) => c.stars >= 1 && c.fare >= 5), `course partagée : ${r.last && r.last.clients.map((c) => `${c.name} ${euros(c.fare)} ${c.stars}★ (${c.dest})`).join(' + ')}`);
  ok(r.last && /&/.test(r.last.client) && r.last.fare === Math.round((r.last.clients[0].fare + r.last.clients[1].fare) * 100) / 100, 'course partagée : deux clients payés, total cohérent');
}
// carburant (télémétrie) et bénéfice net
{
  const r = runRide({ kind: 'normal', profile: 'classique', incident: 'none' }, { scene: 'net' });
  const l = r.last;
  const exp = l.kmDriven * L100 / 100;
  ok(!l.fuelEst && Math.abs(l.fuelL - exp) < Math.max(0.1, exp * 0.15), `carburant lu dans la télémétrie : ${l.fuelL} L pour ${l.kmDriven} km (≈ ${exp.toFixed(2)} L)`);
  const net = Math.round((l.total - l.commission - l.fuelCost - l.fees) * 100) / 100;
  ok(Math.abs(net - l.net) < 0.02 && l.commission === Math.round(l.fare * 0.2 * 100) / 100, `net : ${euros(l.total)} - commission ${euros(l.commission)} - carburant ${euros(l.fuelCost)} - frais ${euros(l.fees)} = ${euros(l.net)}`);
  vtc3.setSettings({ fuelPrice: 2.1, commissionPct: 25 }, t);
  ok(vtc3.data.settings.fuelPrice === 2.1 && vtc3.data.settings.commissionPct === 25, 'réglages : prix du litre et commission modifiables');
  vtc3.setSettings({ fuelPrice: 1.85, commissionPct: 20 }, t);
  const f = r.view.finance;
  ok(f.today.net === r.view.today.net && f.week.rides >= 4 && f.days.length === 7, `gains : jour ${euros(f.today.net)} net, semaine ${f.week.rides} courses, 7 jours`);
}
// montée de palier (Argent) et catégorie débloquée
{
  vtc3.data.career.xp = 590;
  vtc3.data.career.ratings = [5, 5, 5, 5, 5];
  const r = runRide({ kind: 'normal', profile: 'classique', incident: 'none' }, { scene: 'niveau' });
  ok(r.last.levelUp && r.last.levelUp.tier === 'Argent' && (r.last.unlocked || []).includes('Confort'), `montée de palier : ${JSON.stringify(r.last.levelUp)}, débloqué : ${r.last.unlocked}`);
  ok(said2.some((x) => /palier Argent/.test(x.s)), 'annonce vocale du nouveau palier');
  const cv = r.view.career;
  ok(cv.tier === 'argent' && cv.categories.find((c) => c.id === 'confort').active && !cv.categories.find((c) => c.id === 'premium').unlocked, 'Confort actif, Premium encore verrouillé');
  const rc = runRide({ kind: 'normal', category: 'confort', profile: 'business', incident: 'none' }, { scene: 'business' });
  ok(rc.last && rc.last.category === 'confort' && rc.last.profile === 'business', `course Confort, client business : ${rc.last && euros(rc.last.fare)}, ${rc.last && rc.last.stars}★, pourboire ${rc.last && euros(rc.last.tip)}`);
}
// touriste : passage par un lieu remarquable
{
  const r = runRide({ kind: 'normal', profile: 'touriste', incident: 'none' }, { scene: 'touriste' });
  ok(r.err || (r.last && r.last.via), r.err ? `touriste : aucun lieu remarquable en chemin ici (${r.err})` : `touriste : détour par ${r.last.via}`);
}
// incidents
{
  const sick = runRide({ kind: 'normal', profile: 'classique', incident: 'sick' }, { scene: 'malade' });
  ok(sick.last && sick.last.incidents.includes('sick') && sick.last.sickQuick && sick.last.detail.adj.some((a) => /urgence/.test(a.label)), `client malade : arrêt rapide récompensé (+3 €), ${sick.last && sick.last.stars}★`);
  const sick2 = runRide({ kind: 'normal', profile: 'classique', incident: 'sick' }, { sickDelay: 170 });
  ok(sick2.last && !sick2.last.sickQuick && sick2.last.stars <= 4, `client malade, arrêt tardif : note ${sick2.last && sick2.last.stars}★`);
  let dest0 = '';
  const rr = runRide({ kind: 'normal', profile: 'classique', incident: 'reroute' }, { scene: 'destination', onOffer: (v) => { dest0 = v.offer.dest.name; } });
  ok(rr.last && rr.last.incidents.includes('reroute') && rr.last.dest !== dest0, `changement de destination : ${dest0} -> ${rr.last && rr.last.dest}, ${rr.last && euros(rr.last.fare)} (${rr.last && rr.last.incidents})`);
  const ns = runRide({ kind: 'normal', profile: 'classique', incident: 'noshow', noshowArrive: false }, { scene: 'absent' });
  ok(ns.last && ns.last.cancelled === 'noshow' && ns.last.cancelFee === 6 && ns.last.net < 6, `client absent : annulée après l'attente, frais ${ns.last && euros(ns.last.cancelFee)} (net ${ns.last && euros(ns.last.net)})`);
  const ns2 = runRide({ kind: 'normal', profile: 'classique', incident: 'noshow', noshowArrive: true });
  ok(ns2.last && !ns2.last.cancelled && ns2.last.ev.late === 0, 'client absent qui finit par arriver : course normale, sans pénalité de retard');
  const lo = runRide({ kind: 'normal', profile: 'classique', incident: 'lost' });
  ok(lo.last && lo.last.incidents.includes('lost'), 'objet oublié signalé à la dépose');
  for (let k = 0; k < 400 && vtc3.phase !== 'request'; k++) step(100);
  const ret = vtc3.view(t).offer;
  ok(ret && ret.kind === 'return' && ret.lost && ret.lost.item, `course retour proposée : ${ret && `${ret.lost.item} de ${ret.client.name}, ${ret.stops[0].name}, ${euros(ret.price)}`}`);
  scene3('objet_demande');
  vtc3.accept(ret.id, t);
  driveRoute(() => 12);
  holdStop();
  ok(vtc3.last && vtc3.last.kind === 'return' && vtc3.last.total >= 8, `objet rendu : ${vtc3.last && euros(vtc3.last.total)} (forfait + pourboire)`);
  scene3('objet_fin');
}
// réservation (heure du jeu) : mise de côté, départ, en avance, ponctualité
{
  gameFixed = false; gameMin = 3 * 1440 + 14 * 60;
  let booked = null;
  const r = runRide({ kind: 'booking', profile: 'classique', incident: 'none' }, { scene: 'reservation', onBooked: () => { booked = vtc3.view(t); scene3('reservation_reservee'); } });
  ok(booked && booked.bookings.length === 1 && booked.phase === 'idle', `réservation acceptée pour ${booked && booked.bookings[0].label} (heure du jeu), en attente`);
  ok(r.last && r.last.kind === 'booking' && r.last.punctual === 'ontime' && r.last.detail.adj.some((a) => /heure/.test(a.label)), `réservation honorée à l'heure (+10 %) : ${r.last && euros(r.last.fare)}`);
  gameFixed = true;
}
// temps de service : pause obligatoire après 4 h de conduite (temps réel)
{
  vtc3.data.service.driveS = 4 * 3600 + 5;
  for (let k = 0; k < 30; k++) step(100);
  ok(vtc3.view(t).service.state === 'force' && said2.some((x) => /Temps de conduite maximal/.test(x.s)), 'pause obligatoire après 4 h de conduite (rappel vocal)');
  while (vtc3.phase !== 'idle') step(500);
  const n0 = vtc3.data.totals.accepted + vtc3.data.totals.declined + vtc3.data.totals.expired;
  for (let k = 0; k < 100; k++) step(500);
  ok(vtc3.phase === 'idle' && !vtc3.offer, 'aucune demande pendant la pause obligatoire');
  scene3('pause');
  for (let k = 0; k < 16 * 60 * 2; k++) step(500);
  ok(vtc3.view(t).service.state === 'ok' && vtc3.data.service.driveS === 0, 'pause de 15 min : compteur de conduite remis à zéro');
}
// carrière : objectifs, badges, records
{
  const v = vtc3.view(t);
  ok(v.week.objectives.length === 3 && /^\d{4}-S\d{2}$/.test(v.week.key), `objectifs de la semaine ${v.week.key} : ${v.week.objectives.map((o) => `${o.label} ${o.progress}/${o.goal}`).join(' ; ')}`);
  ok(v.career.badges.filter((b) => b.at).length >= 3 && v.career.records.bestRide && v.career.records.bestDay, `badges : ${v.career.badges.filter((b) => b.at).map((b) => b.label).join(', ')} ; record ${euros(v.career.records.bestRide.total)}`);
  const h = vtc3.heat(st(), t);
  ok(h.cells.length > 5 && h.cells.every((c) => c[2] > 0 && c[2] <= 1), `carte de chaleur : ${h.cells.length} cases`);
  const night = vtc3._context({ ...st(), gameTime: 4 * 1440 + 23 * 60 }, t);
  ok(night.events.some((e) => e.id === 'venue'), `événement du soir : ${night.events.map((e) => `${e.label} (${e.detail})`).join(', ')}`);
  ok(!vtc3._context({ ...st(), rain: null }, t).events.some((e) => e.id === 'pluie') && vtc3._context({ ...st(), rain: 0.8 }, t).events.some((e) => e.id === 'pluie'), 'pluie : seulement si la télémétrie la donne');
  const sc = checkScene(vtcscreen.phoneScene({ ...v, phase: 'idle', offer: null, ride: null }, 512, 1008, {}), 512, 1008);
  ok(sc.bad === 0 && sc.texts.some((x) => /OBJECTIFS/i.test(x)), 'scène téléphone (attente, objectifs) valide');
  if (OUT) { fs.writeFileSync(path.join(OUT, 'vtc_view_v2.json'), JSON.stringify(v)); fs.writeFileSync(path.join(OUT, 'vtc_heat.json'), JSON.stringify(h)); }
}
// ------------------------------------------------------------------ embouteillage (_jam, _jamDetour)
// Plus de « Recalcul de l'itinéraire » à l'arrêt (feu), en marche arrière, en pleine manœuvre, ni quand aucun autre
// itinéraire ne fait gagner de temps ; déviation seulement si elle est plus rapide, bouchon compris.
{
  const { pointAt } = require('../router');
  const hdAt = (rt, s) => { const [x, z] = pointAt(rt.pts, rt.cum, s), [x2, z2] = pointAt(rt.pts, rt.cum, s + 3); let h = Math.atan2(-(x2 - x), -(z2 - z)) / (2 * Math.PI); if (h < 0) h += 1; return h; };
  const place = (rt, s) => { const [x, z] = pointAt(rt.pts, rt.cum, s); truck.x = x; truck.z = z; truck.hd = hdAt(rt, s); };
  let rt = null;
  truck.x = START.x; truck.z = START.z; truck.v = 0; hazard = false;
  for (let k = 0; k < 30 && !rt; k++) {
    while (vtc3.phase === 'done') step(500);
    if (vtc3.phase === 'request') vtc3.decline(null, t);
    if (vtc3.ride) vtc3.cancel(t);
    while (vtc3.phase === 'done') step(500);
    const r = vtc3.forceRequest(st(), t, { kind: 'normal', profile: 'classique', incident: 'none' });
    if (!r.ok) continue;
    vtc3.accept(r.offer.id, t);
    const g0 = guidance.route;
    if (g0 && g0.length > 2000 && guidance.dest.source === 'vtc' && g0.maneuvers.some((m) => m.type !== 'arrive' && m.s > 600 && m.s < g0.length - 300)) rt = g0;
    else vtc3.cancel(t);
  }
  ok(!!rt, `embouteillage : approche assez longue pour les essais (${rt && Math.round(rt.length)} m)`);
  if (rt) {
    let s = 0;
    const drive = (to, v = 12) => { while (s < to) { s = Math.min(to, s + v * 0.1); place(rt, s); truck.v = v; step(100); } };
    const free = (s0) => !rt.maneuvers.some((m) => m.type !== 'arrive' && m.s > s0 - 120 && m.s < s0 + 160);
    let s0 = 250;
    while (s0 < rt.length - 1200 && !free(s0)) s0 += 10;
    drive(s0);
    const said0 = said2.length, rc0 = guidance.recalcs;
    const fresh = () => { vtc3.ride.jam.since = 0; vtc3.ride.jam.lastAt = 0; };
    const jamMsg = () => said2.slice(said0).filter((x) => /Embouteillage|Recalcul/.test(x.s));
    // feu rouge : arrêt complet 60 s
    fresh();
    for (let k = 0; k < 600; k++) { truck.v = 0; step(100); }
    ok(!jamMsg().length && guidance.recalcs === rc0 && guidance.route === rt, 'arrêt complet de 60 s (feu rouge) : ni embouteillage ni recalcul');
    // marche arrière au pas pendant 60 s
    fresh(); reversing = true;
    const sr = s;
    for (let k = 0; k < 600; k++) { s = sr + Math.min(20, k * 0.05); place(rt, s); truck.v = 0.5; step(100); }
    reversing = false;
    ok(!jamMsg().length && guidance.route === rt, 'marche arrière au pas : ni embouteillage ni recalcul');
    // bouchon sur l'itinéraire, aucune déviation qui fasse gagner du temps : rien
    drive(s + 40); fresh();
    const keep = { ...vtc3.cfg };
    vtc3.cfg.jamGainS = 1e6;
    for (let k = 0; k < 600; k++) { s += 0.12; place(rt, s); truck.v = 1.2; step(100); }
    ok(!jamMsg().length && guidance.recalcs === rc0 && guidance.route === rt, 'bouchon sans déviation plus rapide : rien n’est dit, itinéraire gardé');
    // en pleine manœuvre (moins de 40 m avant un carrefour) : rien, même si une déviation était acceptée
    const man = rt.maneuvers.find((m) => m.type !== 'arrive' && m.s > s + 100 && m.s < rt.length - 300);
    if (man) {
      drive(man.s - 45); fresh();
      vtc3.cfg.jamGainS = -1e9; vtc3.cfg.jamGainK = 1e9;
      for (let k = 0; k < 500; k++) { s += 0.05; place(rt, s); truck.v = 0.5; step(100); }
      ok(!jamMsg().length && guidance.route === rt, `au pas juste avant une manœuvre (${man.type} à ${Math.round(man.s - s)} m) : ni embouteillage ni recalcul`);
      drive(man.s + 80);
    } else console.log(`      (pas de manœuvre devant : s ${Math.round(s)}, manœuvres ${rt.maneuvers.map((m) => m.type + '@' + Math.round(m.s)).join(' ')})`);
    // bouchon hors carrefour, déviation plus rapide : annoncée, nouvel itinéraire qui contourne la zone
    vtc3.cfg.jamGainS = -1e9; vtc3.cfg.jamGainK = 1e9;
    // endroit hors carrefour d'où un contournement existe (au besoin sur une autre course)
    const probe = () => {
      for (let s1 = s + 50; s1 < rt.length - 1000; s1 += 20) {
        if (!free(s1) || !free(s1 + 20)) continue;
        drive(s1 + 20);
        if (vtc3._jamDetour({ pos: { x: truck.x, z: truck.z, hd: truck.hd } }, 60, 70)) { s = s1; place(rt, s); step(100); return true; }
      }
      return false;
    };
    let found = probe();
    for (let k = 0; k < 40 && !found; k++) {
      if (vtc3.ride) vtc3.cancel(t);
      while (vtc3.phase === 'done') step(500);
      const r = vtc3.forceRequest(st(), t, { kind: 'normal', profile: 'classique', incident: 'none' });
      if (!r.ok) continue;
      vtc3.accept(r.offer.id, t);
      if (!guidance.route || guidance.route.length < 1500) continue;
      rt = guidance.route; s = 0;
      found = probe();
    }
    ok(found, 'bouchon : endroit contournable trouvé pour l’essai');
    const rc1 = guidance.recalcs;
    fresh();
    for (let k = 0; k < 500 && guidance.route === rt; k++) { s += 0.045; place(rt, s); truck.v = 0.45; step(100); }
    const msg = jamMsg();
    ok(guidance.route !== rt && guidance.recalcs === rc1 + 1 && msg.some((x) => /Itinéraire plus rapide/.test(x.s)) && vtc3.ride.incidents.includes('jam'),
      `bouchon avec déviation plus rapide : « ${msg.map((x) => x.s).join(' / ')} », nouvel itinéraire de ${Math.round(guidance.route.length)} m`);
    Object.assign(vtc3.cfg, keep);
    // réglages réels : la déviation n'est retenue que si elle bat le bouchon d'au moins 60 s et 15 %
    const alt = vtc3._jamDetour({ pos: { x: truck.x, z: truck.z, hd: truck.hd } }, 60, 70);
    console.log(`      (réglages réels, même endroit : ${alt ? 'déviation retenue, ' + Math.round(alt.gainS) + ' s gagnées' : 'aucune déviation assez rapide'})`);
    ok(!alt || (alt.gainS >= 60), 'réglages réels : jamais de déviation qui gagne moins de 60 s');
    vtc3.cancel(t);
    while (vtc3.phase === 'done') step(500);
  }
}
// ------------------------------------------------------------------ point de prise en charge en retrait de la route
{
  const on = roadPointNear(router, START.x, START.z, 500);
  const pOn = { x: on.x, z: on.z };
  const vr = new Vtc({ router, guidance, places: () => places });
  guidance.start({ ...pOn, name: 'sur la route', source: 'vtc' }, { x: on.x + 300, z: on.z, hd: 0.25 });
  const r0 = vr._stopRadius(pOn);
  // lieu à 40 m de la route : le GPS s'arrête sur la route, le rayon s'élargit d'autant
  const pOff = { x: on.x + 40, z: on.z };
  guidance.start({ ...pOff, name: 'en retrait', source: 'vtc' }, { x: on.x + 300, z: on.z, hd: 0.25 });
  const P = guidance.route.pts, gap = Math.hypot(P[P.length - 2] - pOff.x, P[P.length - 1] - pOff.z);
  const r1 = vr._stopRadius(pOff);
  ok(r0 <= 30 + 5 && Math.abs(r1 - (30 + Math.min(50, gap))) < 0.01 && (gap < 30 || r1 > 30), `rayon de prise en charge : ${r0.toFixed(0)} m sur la route, ${r1.toFixed(0)} m pour un lieu à ${gap.toFixed(0)} m du bout de l'itinéraire`);
  guidance.stop();
}
// ------------------------------------------------------------------ changement de monde de carte
{
  const tmpW = path.join(os.tmpdir(), `roaddeck-vtc-monde-${process.pid}.json`);
  const saidW = [];
  let W = null;
  const vw = new Vtc({ router, guidance, places: () => places, file: tmpW, rnd: lcg(11), world: () => W, say: (x) => saidW.push(x), cfg: { requestDelayS: [2, 3], mix: { shared: 0, long: 0, booking: 0, incident: 0 } } });
  curVtc = vw;
  truck.x = START.x; truck.z = START.z; truck.v = 0;
  vw.setOnline(true, t);
  for (let k = 0; k < 100; k++) step(100);
  ok(vw.phase === 'idle' && !vw.offer, 'monde de carte pas encore vérifié : aucune demande');
  W = 'europe';
  for (let k = 0; k < 200 && vw.phase === 'idle'; k++) step(100);
  ok(vw.phase === 'request' && vw.offer.world === 'europe', `demande tirée dans le monde actif (${vw.offer && vw.offer.world})`);
  W = 'idf'; step(100);
  ok(!vw.offer && vw.phase === 'idle', 'changement de monde : demande en attente retirée');
  for (let k = 0; k < 200 && vw.phase === 'idle'; k++) step(100);
  ok(vw.phase === 'request' && vw.offer.world === 'idf', 'nouvelle demande dans le nouveau monde');
  vw.accept(vw.offer.id, t);
  const T0 = JSON.stringify(vw.data.totals), H0 = vw.data.history.length;
  ok(vw.phase === 'pickup' && vw.ride.world === 'idf' && guidance.active && guidance.dest.source === 'vtc', 'course acceptée (monde idf), guidage vers le client');
  W = 'europe'; step(100);
  ok(!vw.ride && vw.phase === 'idle' && (!guidance.active || guidance.dest.source !== 'vtc'), 'changement de monde : course annulée, guidage arrêté');
  ok(JSON.stringify(vw.data.totals) === T0 && vw.data.history.length === H0, 'sans frais ni pénalité : totaux et historique inchangés');
  ok(saidW.some((x) => /annulée : vous avez changé de carte\. Aucun frais/.test(x)), `message clair : « ${saidW.find((x) => /changé de carte/.test(x))} »`);
  for (let k = 0; k < 200 && vw.phase === 'idle'; k++) step(100);
  ok(vw.phase === 'request' && vw.offer.world === 'europe', 'nouvelle course proposée dans le bon monde');
  vw.decline(null, t);
  vw.setOnline(false, t);
  curVtc = vtc3;
  try { fs.unlinkSync(tmpW); } catch {}
}
curVtc = null;
try { fs.unlinkSync(tmp2); } catch {}

// ------------------------------------------------------------------ voix PC : porte -> bonjour du client -> GPS
{
  const { PcVoice } = require('../pcvoice');
  const T0 = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-vtcvoice-'));
  const mk = (n) => { const f = path.join(T0, n + '.wav'); fs.writeFileSync(f, synthSound('done')); return f; };
  const files = { door: mk('door'), client: mk('client'), gps: mk('gps'), app: mk('app') };
  const played = [];
  const player = { available: true, play: async (f) => { played.push(path.basename(f).split('-')[0].replace('.wav', '')); }, stop() {}, close() {} };
  const fakeTts = { available: true, voices: new Map([['fr_FR-tom-medium', {}]]), synth: async (text) => files[text] };
  const pv = new PcVoice({ tts: fakeTts, player, isLive: () => true, enabled: () => true, volume: () => 100 });
  pv.sound(files.door, false, { keep: true });
  pv.announce('client', false, { voice: 'fr_FR-tom-medium', rate: 0.95, keep: true });
  pv.speak('gps', true);     // consigne urgente du GPS juste après la montée
  (async () => {
    for (let k = 0; k < 100 && played.length < 3; k++) await new Promise((r) => setTimeout(r, 50));
    ok(played.join(' > ') === 'door > client > gps', `voix PC : ordre ${played.join(' > ')} (la consigne urgente du GPS n'efface plus le client)`);
    finish();
  })();
}

function finish() {
  console.log(fails ? `\n${fails} ECHEC(S)` : '\nTous les tests VTC passent.');
  process.exit(fails ? 1 : 0);
}
