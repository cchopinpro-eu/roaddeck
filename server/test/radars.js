'use strict';
// Tests du pack « radars » (server/radars.js), sans le jeu ni la carte :
// - excès de vitesse : tenu 2 s, une alerte, un rappel au plus, événement « exces » en fin d'épisode, seuil réglable ;
// - changement de limite, carburant bas puis réserve avec la station la plus proche, pause, choc, feux la nuit ;
// - radars : liste créée vide, « Radar ici », doublon refusé, alerte à 400 m seulement dans le sens de la marche,
//   flash si on passe trop vite ;
// - réglages persistés, voix coupée.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Radars } = require('../radars');
const U = require('../extras-util');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

// nombres en lettres (voix)
ok(U.nombre(71) === 'soixante et onze' && U.nombre(80) === 'quatre-vingts' && U.nombre(200) === 'deux cents' && U.nombre(21000) === 'vingt et un mille', 'nombres en lettres (71, 80, 200, 21 000)');
ok(U.lettres('12 rue Pasteur, Paris 20ème, A86, 2,5 km') === 'douze rue Pasteur, Paris vingtième, A quatre-vingt-six, deux virgule cinq kilomètres', `chiffres restants en lettres : « ${U.lettres('12 rue Pasteur, Paris 20ème, A86, 2,5 km')} »`);
ok(U.eurosVoix(0.4) === 'quarante centimes', `montant à la voix : ${U.eurosVoix(0.4)}`);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roaddeck-radars-'));
const listFile = path.join(dir, 'radars-idf.json'), file = path.join(dir, 'radars-reglages.json');
const said = [], sounds = [], events = [];
const stations = [{ x: 0, z: -3000, city: 'Vincennes' }, { x: 9000, z: 9000, city: 'Loin' }];
let t = Date.UTC(2026, 11, 6, 12, 0, 0);
const R = new Radars({ listFile, file, say: (s) => said.push(s), sound: (k) => sounds.push(k), onEvent: (e) => events.push(e), stations: () => stations });

ok(fs.existsSync(listFile) && JSON.parse(fs.readFileSync(listFile, 'utf8')).radars.length === 0, 'liste data/radars-idf.json créée vide');

// camion : cap hd = 0 -> marche vers -z
const truck = { x: 0, z: 0, hd: 0, v: 0 };
let lim = 50, wear = 0.02, fuelPct = 0.6, rest = 600, gameTime = 14 * 60, low = true, cargo = 0;
const st = () => ({ mode: 'live', paused: false, pos: { x: truck.x, y: 0, z: truck.z, hd: truck.hd }, speedKmh: truck.v, limitKmh: lim, lights: { low, high: false },
  fuel: { l: fuelPct * 400, cap: 400, pct: fuelPct, rangeKm: fuelPct * 400 / 0.32, warn: false }, wear: { cabin: wear, chassis: 0.01, engine: 0.01 }, restStop: rest, gameTime, job: { active: true, cargoDamage: cargo } });
const step = (ms = 100, n = 1) => { for (let i = 0; i < n; i++) { t += ms; truck.z -= (truck.v / 3.6) * ms / 1000; R.tick(st(), t); } };
const lastSaid = () => said[said.length - 1] || '';

// ---------------------------------------------------------------- vitesse
truck.v = 50; step(100, 20);
ok(said.length === 0, 'rien à signaler à 50 pour 50');
truck.v = 54; step(100, 40);
ok(said.length === 0, 'seuil de 5 km/h : 54 pour 50 toléré');
truck.v = 62; step(100, 10);
ok(said.length === 0, 'excès pas encore tenu 2 s');
step(100, 15);
ok(said.length === 1 && /soixante-deux/.test(lastSaid()) && /cinquante/.test(lastSaid()) && sounds.includes('alerte'), `excès tenu 2 s : « ${lastSaid()} »`);
ok(R.view().speeding === true && R.view().alert.level === 'danger', 'vue : excès en cours');
step(1000, 30);
ok(said.length === 1, 'pas de répétition avant 45 s');
step(1000, 20);
ok(said.length === 2 && /Toujours/.test(lastSaid()), `un rappel : « ${lastSaid()} »`);
step(1000, 60);
ok(said.length === 2, 'pas de second rappel');
truck.v = 48; step(1000, 6);
ok(events.length === 1 && events[0].kind === 'exces' && events[0].over === 12 && R.view().speeding === false, `fin d'épisode : événement ${events[0] && events[0].label}`);
R.setSettings({ seuil: 15 });
truck.v = 62; step(100, 40);
ok(said.length === 2, 'seuil réglé à 15 : 62 pour 50 toléré');
R.setSettings({ seuil: 5 }); truck.v = 50; step(1000, 6);

// ---------------------------------------------------------------- limite
lim = 90; step(100, 20);
ok(/quatre-vingt-dix/.test(lastSaid()) && R.view().alert.kind === 'limite', `changement de limite : « ${lastSaid()} »`);
const n0 = said.length;
lim = 70; step(100, 20);
ok(said.length === n0, 'panneaux rapprochés : pas d’annonce moins de 6 s après la précédente');
step(1000, 8); lim = 50; step(100, 20);
ok(said.length === n0 + 1 && /cinquante/.test(lastSaid()), 'nouvelle limite annoncée ensuite');

// ---------------------------------------------------------------- carburant
fuelPct = 0.12; step(100, 2);
ok(/Carburant bas/.test(lastSaid()) && /Vincennes/.test(lastSaid()) && R.view().station && R.view().station.city === 'Vincennes', `carburant bas : « ${lastSaid()} »`);
const n1 = said.length; fuelPct = 0.11; step(100, 5);
ok(said.length === n1, 'pas de répétition au même niveau');
fuelPct = 0.05; step(100, 2);
ok(/Réserve/.test(lastSaid()) && R.view().fuelLevel === 2, `réserve : « ${lastSaid()} »`);
fuelPct = 0.9; step(100, 2);
ok(R.view().fuelLevel === 0 && !R.view().station, 'plein fait : alerte réarmée');

// ---------------------------------------------------------------- pause
rest = 119; step(100, 2);
ok(/pause/.test(lastSaid()) && /une heure/.test(lastSaid()), `pause dans 2 h : « ${lastSaid()} »`);
rest = 29; step(100, 2);
ok(/Repos obligatoire dans vingt-neuf minutes/.test(lastSaid()), `repos dans 30 min : « ${lastSaid()} »`);
rest = -1; step(100, 2);
ok(/dépassé/.test(lastSaid()), 'temps de conduite dépassé');
rest = 660; step(100, 2);

// ---------------------------------------------------------------- choc, dégâts, cargaison
wear = 0.05; step(100, 2);
ok(/Choc/.test(lastSaid()) && events.some((e) => e.kind === 'choc'), `choc : « ${lastSaid()} »`);
wear = 0.25; step(100, 2);
ok(/endommagé à vingt-cinq pour cent/.test(lastSaid()), `choc sérieux : « ${lastSaid()} »`);
cargo = 0.06; step(100, 2);
ok(/cargaison est abîmée à six pour cent/.test(lastSaid()), `cargaison : « ${lastSaid()} »`);

// ---------------------------------------------------------------- feux la nuit
gameTime = 2 * 1440 + 22 * 60; low = false; truck.v = 50; step(1000, 12);
ok(/allumez vos feux/.test(lastSaid()) && events.some((e) => e.kind === 'feux'), 'nuit sans feux : alerte après 10 s');
low = true; gameTime = 14 * 60;

// ---------------------------------------------------------------- radars
const n2 = said.length;
const rep = R.report(st(), {}, t);
ok(rep.ok && R.list.length === 1 && JSON.parse(fs.readFileSync(listFile, 'utf8')).radars.length === 1 && /Radar enregistré/.test(lastSaid()), 'Radar ici : enregistré et sauvegardé');
ok(!R.report(st(), {}, t).ok, 'doublon refusé');
ok(R.remove(rep.radar.id).ok && R.list.length === 0, 'radar supprimé');
// radar 1 000 m devant (sens de la marche), radar 700 m devant mais dans l'autre sens
R.list.push({ id: 'a', world: 'idf', x: truck.x, z: truck.z - 1000, hd: 0, lim: 50 });
R.list.push({ id: 'b', world: 'idf', x: truck.x + 3, z: truck.z - 700, hd: 0.5, lim: 50 });
R.radar.clear();
const n3 = said.length;
truck.v = 50; lim = 50;
let firstAt = null;
for (let i = 0; i < 1000 && firstAt == null; i++) { step(100); if (said.length > n3) firstAt = R.list[0].z - truck.z; }
ok(firstAt != null && Math.abs(Math.abs(firstAt) - 400) < 20 && /Radar dans quatre cents mètres/.test(lastSaid()) && sounds.includes('radar'), `alerte radar à ${firstAt && Math.round(Math.abs(firstAt))} m : « ${lastSaid()} »`);
ok(!said.slice(n2).some((s, i, a) => /Radar dans/.test(s) && a.indexOf(s) !== i), 'radar en sens inverse ignoré');
ok(R.view().next && R.view().next.id === 'a', 'radar suivant affiché');
truck.v = 68; step(100, 300);
ok(R.stats.flashed === 1 && /Flashé à soixante-huit/.test(said.join(' | ')) && events.some((e) => e.kind === 'radar'), 'passé à 68 pour 50 : flashé');
ok(!R.view().next, 'radar passé : plus de radar devant');

// ---------------------------------------------------------------- voix coupée, persistance des réglages
R.setSettings({ voix: false, son: false });
const n4 = said.length, s4 = sounds.length;
fuelPct = 0.1; step(100, 2);
ok(said.length === n4 && sounds.length === s4 && R.view().alert.kind === 'carburant', 'voix et son coupés : alerte affichée seulement');
ok(R.view().alert.gt === gameTime && R.view().recent[0].gt === gameTime, 'alertes : heure du jeu (gt) gardée pour « Alertes récentes »');
ok(R.view().live === true && new Radars({ mode: () => 'demo' }).view().live === false, 'vue : live (bandeau d’alerte seulement en direct)');
const R2 = new Radars({ listFile, file });
ok(R2.settings.voix === false && R2.settings.seuil === 5 && R2.stats.flashed === 1, 'réglages et compteurs relus au démarrage');

fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `\n${fails} échec(s)` : '\nradars : tout passe');
process.exit(fails ? 1 : 0);
