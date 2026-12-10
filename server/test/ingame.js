'use strict';
// Test de l'écran GPS dans le jeu (server/ingame.js) : scène RDS1 bien formée, cadrage, guidage.
// Itinéraire réel calculé sur la carte générée (monde europe, Paris), camion placé sur l'itinéraire.
// Usage : node test/ingame.js [--out <dossier>]   (écrit scene_*.txt pour les aperçus de mod-screen)
const fs = require('fs');
const path = require('path');
const { MapData } = require('../mapdata');
const { Router } = require('../router');
const { Guidance } = require('../guidance');
const { InGame, fmtDist, stepZoom, ZOOM_LEVELS, FLIPS, vehicleKey, screenFlip } = require('../ingame');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const outIdx = process.argv.indexOf('--out');
const OUT = outIdx > 0 ? process.argv[outIdx + 1] : null;

// Vérifie la syntaxe RDS1 ; renvoie le décompte des commandes
function check(scene, W, H) {
  const lines = scene.trim().split('\n');
  const head = lines[0].split(' ');
  const counts = {};
  let bad = 0;
  if (head[0] !== 'RDS1' || +head[1] !== W || +head[2] !== H) bad++;
  if (lines[lines.length - 1] !== 'E') bad++;
  const num = (t) => Number.isFinite(+t);
  const col = (t) => /^[0-9a-f]{8}$/i.test(t);
  for (const l of lines.slice(1, -1)) {
    const t = l.split(' ');
    counts[t[0]] = (counts[t[0]] || 0) + 1;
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
  return { counts, bad, texts: lines.filter((l) => l.startsWith('T ')).map((l) => l.split(' ').slice(9).join(' ')) };
}

ok(fmtDist(40) === '40 m' && fmtDist(320) === '300 m' && fmtDist(1240) === '1,2 km' && fmtDist(23400) === '23 km', `distances : ${[40, 320, 1240, 23400].map(fmtDist).join(' / ')}`);

// Écran retourné par véhicule : liste de départ, choix de l'appli (même « normal ») prioritaire, cycle du bouton
{
  const polo = { brand: 'Volkswagen', name: 'Polo' };
  ok(vehicleKey(polo) === 'Volkswagen|Polo' && vehicleKey({}) === '' && vehicleKey(null) === '', 'clé du véhicule : « marque|modèle »');
  ok(screenFlip('Volkswagen|Polo', null) === 'MY' && screenFlip('DAF|XF', null) === '' && screenFlip('', { '': 'MY' }) === '', 'liste de départ : Polo retournée haut-bas, camions d’origine normaux');
  ok(screenFlip('Volkswagen|Polo', { 'Volkswagen|Polo': '' }) === '' && screenFlip('Renault|Kangoo', { 'Renault|Kangoo': 'my' }) === 'MY'
    && screenFlip('Renault|Kangoo', { 'Renault|Kangoo': 'MY MX' }) === 'MX MY', 'choix de l’appli prioritaire (« normal » annule la liste), drapeaux normalisés');
  const seq = []; let f = ''; for (let i = 0; i < 5; i++) { f = FLIPS[(FLIPS.indexOf(f) + 1) % FLIPS.length]; seq.push(f || 'normal'); }
  ok(seq.join(',') === 'MY,MX,MX MY,normal,MY', `cycle du bouton : ${seq.join(' > ')}`);
  let flips = {};
  const ig = new InGame({ state: () => ({ truck: polo }), flips: () => flips });
  const a = ig.mirrored(); flips = { 'Volkswagen|Polo': '' }; const b = ig.mirrored(); flips = { 'Volkswagen|Polo': 'MX' };
  ok(a === 'MY' && b === '' && ig.mirrored() === 'MX' && new InGame({ state: () => null }).mirrored() === '', 'InGame.mirrored() suit le choix retenu pour le véhicule en cours');
}

const mapdata = new MapData();
mapdata.world = 'europe'; // sans setOverride : ne pas écrire data/map/state.json du serveur
if (!mapdata.byId.has('europe')) {
  console.log('carte « europe » non générée (node tools/build-map.js) : tests ignorés');
  process.exit(0);
}
ok(mapdata.available && mapdata.world === 'europe', `carte générée disponible (monde ${mapdata.world})`);
const router = new Router();
router.load(mapdata.graphBuffer('europe'));
router.setCities(mapdata.cities('europe'));
const guidance = new Guidance(router, () => {});

let state = null;
const ingame = new InGame({ mapdata, guidance, state: () => state });
const W = 1024, H = 1012;

// 1. pas encore de position
state = { mode: 'live', pos: { x: 0, z: 0, hd: 0 }, speedKmh: 0 };
let c = check(ingame.scene(W, H), W, H);
ok(c.bad === 0 && c.texts.some((t) => /attente/i.test(t)), 'sans position : écran d\'attente');

// 2. itinéraire dans Paris (ville du jeu)
const paris = mapdata.cities('europe').find((v) => v.id === 'paris') || { x: -30427, z: 6866 };
const from = router.randomRoadPoint(paris.x, paris.z, 300, 900) || { x: paris.x, z: paris.z };
let route = null;
for (let i = 0; i < 20 && !route; i++) {
  const to = router.randomRoadPoint(paris.x, paris.z, 2500, 4500);
  if (!to) continue;
  const r = guidance.start({ ...to, name: 'Dépôt de test, Paris', source: 'user' }, { ...from, hd: 0 });
  if (r.ok && r.maneuvers && r.maneuvers.length > 2) route = r; else guidance.stop();
}
ok(!!route, `itinéraire de test : ${route ? Math.round(route.length) + ' m, ' + route.maneuvers.length + ' manœuvres' : 'aucun'}`);
if (route) {
  const gr = guidance.route;
  // camion placé 150 m avant la 2e manœuvre, cap le long de l'itinéraire
  const m = gr.maneuvers[Math.min(1, gr.maneuvers.length - 2)];
  const at = (s) => {
    let i = 0;
    while (i + 2 < gr.cum.length && gr.cum[i + 1] < s) i++;
    const f = Math.max(0, Math.min(1, (s - gr.cum[i]) / ((gr.cum[i + 1] - gr.cum[i]) || 1)));
    const dx = gr.pts[2 * i + 2] - gr.pts[2 * i], dz = gr.pts[2 * i + 3] - gr.pts[2 * i + 1];
    let hd = Math.atan2(-dx, -dz) / (2 * Math.PI);
    if (hd < 0) hd += 1;
    return { x: gr.pts[2 * i] + dx * f, z: gr.pts[2 * i + 1] + dz * f, hd };
  };
  // le camion roule le long de l'itinéraire jusqu'à 150 m avant la 2e manœuvre (le guidage suit sa progression)
  const sEnd = Math.max(5, m.s - 150);
  for (let s = 0; s <= sEnd; s = Math.min(sEnd, s + 25)) {
    state = { mode: 'live', pos: at(s), speedKmh: 45 };
    guidance.update(state.pos, Date.now());
    if (s === sEnd) break;
  }
  let scene;
  for (let k = 0; k < 40; k++) scene = ingame.scene(W, H);   // échelle lissée stabilisée
  c = check(scene, W, H);
  ok(c.bad === 0, `scène guidée bien formée (${Object.entries(c.counts).map(([a, n]) => `${a}:${n}`).join(' ')})`);
  ok((c.counts.L || 0) > 20, `routes dessinées : ${c.counts.L || 0} lignes`);
  ok(c.texts.some((t) => /\d+ m$/.test(t)), `distance de manœuvre affichée : ${c.texts[0]}`);
  ok(c.texts.some((t) => t === m.short || t.startsWith(m.short)), `consigne affichée : « ${m.short}${m.dir ? ' · ' + m.dir : ''} »`);
  ok(scene.length < 400000, `taille de la scène : ${Math.round(scene.length / 1024)} Ko`);
  // le camion (flèche orange sur pastille blanche) est dans la zone sûre de tous les écrans
  const tri = scene.split('\n').find((l) => l.startsWith('P ff7a00ff 4 '));
  const ys = tri ? tri.split(' ').slice(3).filter((_, j) => j % 2 === 1).map(Number) : [];
  ok(ys.length && Math.min(...ys) > H * 0.29 && Math.max(...ys) < H * 0.71, 'camion dans la zone visible de tous les écrans GPS');
  if (OUT) {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'scene_guidage.txt'), scene);
    state = { ...state, speedKmh: 85 };
    guidance.stop();
    for (let k = 0; k < 40; k++) scene = ingame.scene(W, H);
    fs.writeFileSync(path.join(OUT, 'scene_libre.txt'), scene);
    console.log(`scènes écrites dans ${OUT}`);
  }
}

// 3. scènes de référence (test/ingame-scenes.js) : bien formées, itinéraire LISSE (pas de zigzag), rapides
const { SCENES, build } = require('./ingame-scenes');
for (const sc of SCENES) {
  const { scene, ms } = build(sc);
  const cs = check(scene, W, H);
  let maxTurn = 0;
  for (const l of scene.split('\n').filter((x) => x.startsWith('L ff8a1eff '))) {
    const t = l.split(' ').slice(4).map(Number);
    for (let i = 2; i + 3 < t.length; i += 2) {
      const a1 = Math.atan2(t[i + 1] - t[i - 1], t[i] - t[i - 2]), a2 = Math.atan2(t[i + 3] - t[i + 1], t[i + 2] - t[i]);
      let d = (Math.abs(a2 - a1) * 180) / Math.PI;
      if (d > 180) d = 360 - d;
      maxTurn = Math.max(maxTurn, d);
    }
  }
  const routeOk = sc.free || scene.includes('\nL ff8a1eff ');
  // l'itinéraire est posé dans une chaussée grise opaque, de même tracé et plus large d'au moins 3 px
  const lines = scene.split('\n');
  const bedOk = sc.free || lines.filter((x) => x.startsWith('L ff8a1eff ')).every((r) => {
    const p = r.split(' '), pay = p.slice(3).join(' ');
    return lines.some((x) => /^L [0-9a-f]{6}ff /.test(x) && !x.startsWith('L ff8a1eff ') && x.split(' ').slice(3).join(' ') === pay &&
      +x.split(' ')[2] >= +p[2] + 3);
  });
  ok(cs.bad === 0 && routeOk && bedOk && maxTurn < 25 && scene.length < 400000 && ms < 40,
    `scène « ${sc.name} » : ${cs.bad ? cs.bad + ' ligne(s) invalide(s), ' : ''}${Math.round(scene.length / 1024)} Ko, ${ms.toFixed(1)} ms` +
    (sc.free ? '' : `, itinéraire ${routeOk ? 'dessiné' : 'ABSENT'}${bedOk ? ' dans sa chaussée' : ' SANS CHAUSSÉE'}, virage max ${maxTurn.toFixed(0)}° par sommet`));
}

// 3 bis. « Grande lisibilité » (défaut) : textes deux fois plus grands, tout dans la zone sûre, un bandeau
// d'informations (vitesse, heure d'arrivée, distance restante) ; mode détaillé (lisible=0) inchangé
{
  const SAFE = { x0: W * 0.25, x1: W * 0.75, y0: H * 0.29, y1: H * 0.71 };
  const texts = (scene) => scene.split('\n').filter((l) => l.startsWith('T ')).map((l) => {
    const t = l.split(' ');
    return { size: +t[2], x: +t[5], y: +t[6], w: +t[7], h: +t[8], text: t.slice(9).join(' ') };
  });
  for (const sc of SCENES.filter((x) => !x.free)) {
    const bigT = texts(build(sc, true).scene), smallT = texts(build(sc, false).scene);
    const inSafe = bigT.every((t) => t.x >= SAFE.x0 - 0.5 && t.x + t.w <= SAFE.x1 + 0.5 && t.y >= SAFE.y0 - 0.5 && t.y + t.h <= SAFE.y1 + 0.5);
    const maxBig = Math.max(...bigT.map((t) => t.size)), maxSmall = Math.max(...smallT.map((t) => t.size));
    const consigne = bigT.find((t) => t.size >= 30 && t.size <= 40 && t.y < SAFE.y0 + 160 && t.x > SAFE.x0 + 120);   // 2e ligne du bandeau
    // bandeau d'informations : vitesse, heure d'arrivée, distance restante ; aucun texte sous 26 px
    const info = bigT.filter((t) => /^\d\d:\d\d$/.test(t.text) || t.text === 'Reste' || t.text === 'km/h');
    const minSize = Math.min(...bigT.map((t) => t.size));
    ok(inSafe && maxBig >= 1.7 * maxSmall && consigne && info.length === 3 && bigT.length <= 9 && minSize >= 26 &&
      !bigT.some((t) => /^(Direction|Puis|puis)/.test(t.text)),
      `grande lisibilité « ${sc.name} » : distance ${maxBig} px (détaillé ${maxSmall}), consigne « ${consigne && consigne.text} » ${consigne && consigne.size} px, ` +
      `infos « ${info.map((t) => t.text).join(' | ')} », ${bigT.length} textes (${minSize} px au moins)${inSafe ? '' : ', HORS ZONE SÛRE'}`);
  }
  // réglages : ?lisible=0 (roaddeck_screen.ini) ou réglage de l'appli désactivent le mode
  let prefBig = true;
  const ig = new InGame({ mapdata, guidance, state: () => null, prefs: () => ({ big: prefBig }) });
  const fakeRes = { writeHead() {}, end() {} };
  const q = (qs) => ig.handle('/ingame/scene.txt', new URL(`http://x/ingame/scene.txt?${qs}`), { headers: {} }, fakeRes);
  q('w=1024&h=1012'); const a1 = ig.big;
  q('w=1024&h=1012&lisible=0'); const a2 = ig.big;
  q('w=1024&h=1012&lisible=1'); prefBig = false; const a3 = ig.big;
  ok(a1 && !a2 && !a3, 'grande lisibilité : active par défaut, coupée par lisible=0 ou par le réglage de l’appli');
}

// 3 ter. vue pilotée par les boutons de la carte de l'appli : zoom fixe par paliers, nord en haut
{
  ok(stepZoom(1, -1) === 0.7 && stepZoom(1, 1) === 1.4 && stepZoom(1.2, -1) === 1 && stepZoom(1.2, 1) === 1.4 &&
    stepZoom(ZOOM_LEVELS[0], -1) === ZOOM_LEVELS[0] && stepZoom(ZOOM_LEVELS[ZOOM_LEVELS.length - 1], 1) === ZOOM_LEVELS[ZOOM_LEVELS.length - 1] && stepZoom(0, -1) === 0.7,
    `paliers de zoom (${ZOOM_LEVELS.join(' / ')} m/px), bornés`);
  const auto = SCENES.filter((x) => ['autoroute', 'rondpoint'].includes(x.name)).map((sc) => build(sc, true, {}));
  const fixed = SCENES.filter((x) => ['autoroute', 'rondpoint'].includes(x.name)).map((sc) => build(sc, true, { zoom: 0.7 }));
  ok(Math.abs(auto[0].ingame.mpp - auto[1].ingame.mpp) > 0.2 && fixed.every((r) => Math.abs(r.ingame.mpp - 0.7) < 0.01),
    `zoom choisi gardé (ni vitesse ni manœuvre ne l'écrasent) : auto ${auto.map((r) => r.ingame.mpp.toFixed(2)).join(' / ')}, choisi ${fixed.map((r) => r.ingame.mpp.toFixed(2)).join(' / ')} m/px`);
  for (const sc of SCENES.filter((x) => x.name === 'rondpoint' || x.name === 'libre')) {
    const r = build(sc, true, { north: true });
    const cs = check(r.scene, W, H);
    const tri = r.scene.split('\n').find((l) => l.startsWith('P ff7a00ff 4 '));
    const t = tri ? tri.split(' ').slice(3).map(Number) : [];
    const cx = (t[2] + t[6]) / 2, cy = (t[3] + t[7]) / 2;   // milieu de la base de la flèche
    const a = 2 * Math.PI * r.state.pos.hd, ex = -Math.sin(a), ez = -Math.cos(a);   // cap (monde) ; nord en haut : écran = (x, z)
    const dx = t[0] - cx, dy = t[1] - cy, L = Math.hypot(dx, dy) || 1;
    const err = (Math.acos(clampN((dx * ex + dy * ez) / L)) * 180) / Math.PI;
    const ys = t.filter((_, j) => j % 2 === 1);
    ok(cs.bad === 0 && tri && err < 3 && Math.min(...ys) > H * 0.29 && Math.max(...ys) < H * 0.71,
      `nord en haut « ${sc.name} » : flèche du camion orientée selon le cap (écart ${err.toFixed(1)}°), dans la zone sûre`);
  }
  // l'API du serveur : ?zoom= de l'ini sans effet sur un zoom choisi ; /ingame/info expose la vue
  const ig = new InGame({ mapdata, guidance, state: () => null, prefs: () => ({ zoom: 99, north: true }) });
  ok(ig.view.zoom === ZOOM_LEVELS[ZOOM_LEVELS.length - 1] && ig.view.north === true && new InGame({ mapdata, guidance, state: () => null }).view.zoom === null,
    'vue : zoom borné aux paliers, automatique par défaut');
}
function clampN(v) { return Math.max(-1, Math.min(1, v)); }

// 4. temps de construction
const t0 = process.hrtime.bigint();
for (let k = 0; k < 20; k++) ingame.scene(W, H);
const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 20;
ok(ms < 40, `construction d'une scène : ${ms.toFixed(1)} ms`);

console.log(fails ? `\n${fails} échec(s)` : '\nTout est OK');
process.exit(fails ? 1 : 0);
