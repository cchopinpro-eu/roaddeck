'use strict';
// Scènes de référence de l'écran GPS en jeu (server/ingame.js), pour les aperçus et le contrôle visuel :
// autoroute en ligne droite, sortie d'autoroute, échangeur, rond-point en ville, rues de Paris, conduite libre.
// Itinéraires réels sur la carte générée (monde europe) ; le camion roule le long de l'itinéraire jusqu'au point voulu.
// Usage : node test/ingame-scenes.js <dossier> [--module <ingame.js>] [--w 1024 --h 1012] [--lisible 0|1] [--zoom <m/px>] [--nord]
//   --lisible 0 : affichage détaillé (sans « Grande lisibilité », réglage par défaut de l'écran)
//   --zoom, --nord : vue choisie avec les boutons de la carte de l'appli (zoom fixe, nord en haut)
//   écrit scene_<nom>.txt et affiche le temps de construction de chaque scène.
const fs = require('fs');
const path = require('path');
const { MapData } = require('../mapdata');
const { Router } = require('../router');
const { Guidance } = require('../guidance');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const OUT = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
const { InGame } = require(path.resolve(arg('--module', path.join(__dirname, '..', 'ingame.js'))));
const W = +arg('--w', 1024), H = +arg('--h', 1012);
const LISIBLE = arg('--lisible', '1') !== '0';
const VIEW = { zoom: +arg('--zoom', 0) || null, north: process.argv.includes('--nord') };
// heure du jeu des scènes : mercredi 14:05 (minutes depuis lundi 0 h), échelle de temps par défaut du jeu
const GAME_TIME = 2 * 1440 + 14 * 60 + 5;

// départ, arrivée (coordonnées du jeu), abscisse du camion (m depuis le départ, ou négative : avant la manœuvre n°),
// vitesse (km/h) ; side : camion décalé de side m (hors itinéraire) ; free : guidage arrêté
const SCENES = [
  { name: 'autoroute', from: [-30427, 6866], to: [-24124, 5712], at: { s: 7300 }, kmh: 88 },
  { name: 'sortie', from: [-30427, 6866], to: [-24124, 5712], at: { man: 2, before: 380 }, kmh: 80 },
  { name: 'echangeur', from: [-30427, 6866], to: [-24124, 5712], at: { man: 1, before: 260 }, kmh: 72 },
  { name: 'rondpoint', from: [-26428, -2314], to: [-28496, -4541], at: { man: 2, before: 110 }, kmh: 32 },
  { name: 'paris', from: [-31213, 6721], to: [-29925, 5634], at: { man: 2, before: 170 }, kmh: 38 },
  { name: 'libre', from: [-31213, 6721], to: [-29925, 5634], at: { s: 1500 }, kmh: 45, free: true },
];

const mapdata = new MapData();
mapdata.world = 'europe'; // sans setOverride : ne pas écrire data/map/state.json du serveur
if (!mapdata.byId.has('europe')) {
  console.log('carte « europe » non générée (node tools/build-map.js) : tests ignorés');
  process.exit(0);
}
const router = new Router();
router.load(mapdata.graphBuffer('europe'));
router.setCities(mapdata.cities('europe'));
const guidance = new Guidance(router, () => {});

function along(r, s) {
  let i = 0;
  while (i + 2 < r.cum.length && r.cum[i + 1] < s) i++;
  const f = Math.max(0, Math.min(1, (s - r.cum[i]) / ((r.cum[i + 1] - r.cum[i]) || 1)));
  const dx = r.pts[2 * i + 2] - r.pts[2 * i], dz = r.pts[2 * i + 3] - r.pts[2 * i + 1];
  let hd = Math.atan2(-dx, -dz) / (2 * Math.PI);
  if (hd < 0) hd += 1;
  return { x: r.pts[2 * i] + dx * f, z: r.pts[2 * i + 1] + dz * f, hd };
}

function build(sc, big = LISIBLE, view = VIEW) {
  let state = null;
  const ingame = new InGame({ mapdata, guidance, state: () => state, prefs: () => ({ big, ...view }) });
  guidance.stop();
  const r0 = guidance.start({ x: sc.to[0], z: sc.to[1], name: 'Test', source: 'user' }, { x: sc.from[0], z: sc.from[1], hd: 0 });
  if (!r0 || !r0.ok) throw new Error(`${sc.name} : pas d'itinéraire`);
  const r = guidance.route;
  const sEnd = sc.at.s != null ? sc.at.s : r.maneuvers[sc.at.man].s - sc.at.before;
  // le camion roule jusqu'au point (le guidage suit sa progression), puis l'échelle lissée se stabilise
  for (let s = 0; ; s = Math.min(sEnd, s + 20)) {
    state = { mode: 'live', pos: along(r, s), speedKmh: sc.kmh, gameTime: GAME_TIME, timeScale: 19 };
    guidance.update(state.pos, Date.now());
    if (s >= sEnd) break;
  }
  if (sc.side) { // camion décalé sur le côté : hors itinéraire
    const p = state.pos, a = 2 * Math.PI * p.hd;
    state = { ...state, pos: { ...p, x: p.x + Math.cos(a) * sc.side, z: p.z - Math.sin(a) * sc.side } };
    guidance.update(state.pos, Date.now());
  }
  if (sc.free) guidance.stop();
  let scene;
  for (let k = 0; k < 60; k++) scene = ingame.scene(W, H);
  const t0 = process.hrtime.bigint();
  for (let k = 0; k < 10; k++) scene = ingame.scene(W, H);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 10;
  return { scene, ms, ingame, state };
}

if (require.main === module) {
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
  for (const sc of SCENES) {
    const { scene, ms } = build(sc);
    if (OUT) fs.writeFileSync(path.join(OUT, `scene_${sc.name}.txt`), scene);
    console.log(`${sc.name.padEnd(10)} ${ms.toFixed(1).padStart(5)} ms  ${Math.round(scene.length / 1024)} Ko  ${scene.split('\n').length} lignes`);
  }
}
module.exports = { SCENES, build };
