'use strict';
// Tests du pack « carnet » (server/carnet.js), sans le jeu ni la carte :
// - trajet : départ au-dessus de 5 km/h, km, durée, vitesses, consommation, fin après 3 min à l'arrêt ;
// - plein détecté à l'arrêt, mission du jeu livrée / interrompue, import des courses VTC (sans doublon) ;
// - infractions et chocs (événements du pack radars), statistiques jour / semaine / total, export CSV ;
// - pas d'enregistrement hors du direct, persistance et rotation (archive).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Carnet } = require('../carnet');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roaddeck-carnet-'));
const file = path.join(dir, 'carnet.json');
let vtcH = [{ id: 'c1', at: '2026-12-05T20:00:00.000Z', pickup: 'Gare de Lyon', dest: 'Orly', km: 18.2, total: 31.4, net: 25.1, stars: 5, client: 'Léa' }];
let t = new Date(2026, 11, 6, 10, 0, 0).getTime();
const C = new Carnet({ file, placeName: (x, z) => (z < -2000 ? 'Créteil' : 'Vincennes'), vtcHistory: () => vtcH });

const truck = { x: 0, z: 0, v: 0 };
let fuel = 300, mode = 'live', engine = true, job = { active: false };
const st = () => ({ mode, paused: false, pos: { x: truck.x, y: 0, z: truck.z, hd: 0 }, speedKmh: truck.v, fuel: { l: fuel, cap: 400 }, engine, gameTime: 600, odoKm: 1000 + Math.abs(truck.z) / 1000, job });
const step = (ms = 1000, n = 1) => { for (let i = 0; i < n; i++) { t += ms; const d = (truck.v / 3.6) * ms / 1000; truck.z -= d; fuel -= d / 1000 * 0.3; C.tick(st(), t); } };

step(1000, 2);
ok(C.data.entries.length === 1 && C.data.entries[0].type === 'vtc' && C.data.totals.rides === 1 && C.data.totals.income === 31.4, 'course VTC importée de vtc.data.history');
ok(!C.trip, 'pas de trajet à l’arrêt');
truck.v = 4; step(1000, 5);
ok(!C.trip, '4 km/h : pas encore un trajet');
truck.v = 72; step(1000, 150);   // 3 km
ok(C.trip && Math.abs(C.view().trip.km - 3) < 0.1, `trajet en cours : ${C.view().trip && C.view().trip.km} km`);
truck.v = 0; step(1000, 120);
ok(C.trip, 'arrêt de 2 min : le trajet continue');
truck.v = 50; step(1000, 72);   // 1 km de plus
truck.v = 0; step(1000, 185);
const tr = C.data.entries.find((e) => e.type === 'trajet');
ok(!C.trip && tr && Math.abs(tr.km - 4) < 0.1 && tr.from === 'Vincennes' && tr.to === 'Créteil' && tr.maxKmh === 72 && tr.why === 'arrêt', `trajet clos après 3 min à l'arrêt : ${tr && `${tr.from} -> ${tr.to}, ${tr.km} km, max ${tr.maxKmh}`}`);
ok(tr && tr.l100 === 30 && tr.fuelL === 1.2 && tr.avgKmh > 60 && tr.avgKmh < 70, `consommation ${tr && tr.l100} L/100 km, moyenne ${tr && tr.avgKmh} km/h`);

// plein
for (let i = 0; i < 20; i++) { fuel += 5; step(1000); }
step(1000, 7);
const pl = C.data.entries.find((e) => e.type === 'plein');
ok(pl && pl.litres === 100 && pl.cost === 185 && pl.place === 'Créteil', `plein de ${pl && pl.litres} L, ${pl && pl.cost} € au prix par défaut`);
C.setSettings({ prixLitre: '1,70' });
ok(C.data.settings.prixLitre === 1.7, 'prix du litre réglable (virgule acceptée)');

// mission du jeu : livrée puis interrompue
job = { active: true, srcCity: 'Rungis', srcCompany: 'Marché', dstCity: 'Gennevilliers', dstCompany: 'Port', cargo: 'Fruits', plannedKm: 4, income: 2100, cargoDamage: 0.02 };
truck.v = 60; step(1000, 180);
job = { active: false }; truck.v = 0; step(1000, 2);
const lv = C.data.entries.find((e) => e.type === 'livraison');
ok(lv && lv.status === 'livrée' && lv.income === 2100 && lv.damage === 2 && lv.to === 'Port, Gennevilliers', `livraison : ${lv && `${lv.cargo} ${lv.from} -> ${lv.to}, ${lv.income} €`}`);
job = { active: true, srcCity: 'A', dstCity: 'B', cargo: 'Bois', plannedKm: 200, income: 9000 };
truck.v = 60; step(1000, 40);
job = { active: false }; truck.v = 0; step(1000, 2);
ok(C.data.entries.find((e) => e.type === 'livraison').status === 'interrompue' && C.data.totals.deliveries === 1, 'mission abandonnée tôt : « interrompue », non comptée');

// événements du pack radars
C.event({ kind: 'exces', label: 'Excès de vitesse : +12 km/h (limite 50)', x: 0, z: 0, at: t });
C.event({ kind: 'choc', label: 'Choc : +3 % de dégâts', x: 0, z: -5000, at: t });
ok(C.data.entries[0].type === 'choc' && C.data.entries[1].type === 'infraction' && C.data.totals.infractions === 1, 'infraction et choc consignés');

// nouvelle course VTC, déjà vue ignorée
vtcH = [{ id: 'c2', at: new Date(t).toISOString(), pickup: 'Nation', dest: 'Bastille', km: 2.1, total: 9.8, stars: 4 }, ...vtcH];
step(6000, 1);
ok(C.data.entries.filter((e) => e.type === 'vtc').length === 2 && C.data.totals.rides === 2, 'nouvelle course importée, ancienne pas en double');

// statistiques (le trajet de la mission se termine après 3 min à l'arrêt)
step(1000, 185);
const s = C.stats(t);
ok(s.today.trips >= 2 && s.today.km > 6 && s.today.rides === 1 && s.total.rides === 2 && s.week.km === s.today.km, `jour : ${s.today.trips} trajets, ${s.today.km} km ; semaine ${s.week.km} km ; total ${s.total.rides} courses`);
ok(s.days.length === 14 && s.days[13].km === s.today.km && s.cons.length >= 1, 'graphiques : 14 jours et consommation par trajet');

// export CSV
const csv = C.csv();
ok(csv.charCodeAt(0) === 0xfeff && csv.split('\r\n')[0].includes('Consommation (L/100 km)') && /;Plein;/.test(csv) && /;4;/.test(csv), 'export CSV (BOM, séparateur « ; », virgule décimale)');
ok(C.entries({ type: 'plein' }).length === 1 && C.entries({ limit: 3 }).length === 3, 'filtre par type et limite');

// hors du direct : rien (un trajet en cours serait clos 10 s après la fin du direct)
const n = C.data.entries.length; mode = 'demo';
truck.v = 80; step(1000, 100);
ok(C.data.entries.length === n && !C.trip, 'démo : rien n’est enregistré');
mode = 'live'; truck.v = 0; step(1000, 2);

// persistance + rotation
const C2 = new Carnet({ file, cfg: { maxEntries: 20, archiveN: 10 } });
ok(C2.data.entries.length === n && C2.data.totals.rides === 2, 'carnet relu au démarrage');
for (let i = 0; i < 15; i++) C2.add({ type: 'choc', label: `test ${i}` });
const arch = fs.readdirSync(dir).filter((f) => /carnet-archive-/.test(f));
ok(arch.length === 1 && C2.data.entries.length <= 20 && JSON.parse(fs.readFileSync(path.join(dir, arch[0]), 'utf8')).entries.length === 10 && C2.data.totals.rides === 2, `rotation : 10 entrées anciennes dans ${arch[0]}, totaux gardés`);

fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `\n${fails} échec(s)` : '\ncarnet : tout passe');
process.exit(fails ? 1 : 0);
