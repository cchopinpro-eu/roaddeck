'use strict';
// Tests des manœuvres et des annonces sur des trajets réels du graphe Île-de-France Map :
//   node test/maneuvers.js          (tests)
//   node test/maneuvers.js --liste  (affiche aussi les annonces vocales simulées de chaque trajet)
// Les annonces sont simulées avec le module de l'appli et de la voix PC (web/announcer.js).
const path = require('path');
const fs = require('fs');
const { Router, pointAt } = require('../router');
const { Guidance } = require('../guidance');
const idfmap = require('../idfmap');

const LIST = process.argv.includes('--liste');
let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const hdOf = (dx, dz) => { let h = Math.atan2(-dx, -dz) / (2 * Math.PI); if (h < 0) h += 1; return h; };

// ---- annonces : module partagé par l'appli et la voix sur le PC (web/announcer.js)
const { Announcer } = require('../../web/announcer');
function simulate(router, from, to, name) {
  let curS = 0, rec = false;
  const said = [];
  const say = (s, t) => said.push(`${String(Math.round(s)).padStart(6)} m  « ${t} »`);
  const ann = new Announcer((t) => { if (rec) say(curS, t); });
  const gd = new Guidance(router, (why) => { if (why === 'route' || why === 'stop') ann.route(gd.routeMessage()); });
  const r = gd.start({ ...to, name }, from);
  if (!r.ok) return { r, said };
  rec = true; // l'annonce de départ (« C'est parti… ») n'est pas comptée
  let t = 1e6;
  const speedAt = (s) => {
    // vitesse réaliste : ralentit à l'approche des manœuvres, route rapide sinon
    const m = r.maneuvers.find((q) => q.s >= s);
    const d = m ? m.s - s : 1e9;
    return d < 60 ? 25 : d < 200 ? 45 : 80;
  };
  for (let s = 0; s <= r.length + 20; ) {
    const kmh = speedAt(s);
    const [x, z] = pointAt(r.pts, r.cum, Math.min(s, r.length));
    const [x2, z2] = pointAt(r.pts, r.cum, Math.min(s + 5, r.length));
    const snap = gd.update({ x, z, hd: hdOf(x2 - x, z2 - z) }, (t += 500));
    if (!snap) break;
    curS = snap.st === 'arrived' ? r.length : snap.s;
    ann.tick(snap, kmh);
    if (snap.st === 'arrived') break;
    s += (kmh / 3.6) * 0.5;
  }
  return { r, said };
}

(async () => {
  if (process.env.ROADDECK_OFFLINE === '1' && !require('fs').existsSync(require('path').join(idfmap.CACHE_DIR, 'nav_graph.json'))) {
    console.log('ROADDECK_OFFLINE=1 et graphe d’idf-map.fr absent du cache : tests ignorés');
    process.exit(0);
  }
  const g = await idfmap.getNavGraph();
  const r = new Router();
  r.load(g.body);
  const nCities = r.setCities(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'cities-idf.json'), 'utf8')).cities);
  ok(nCities > 20, `${nCities} villes chargées pour les directions`);
  const depots = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'idf-depots.json'), 'utf8')).depots;
  const D = (city) => { const d = depots.find((x) => x.city === city); return { x: d.x, z: d.z, name: `${d.companyName}, ${d.cityName}` }; };

  // 1. Route sans carrefour (courbes comprises) : aucune annonce avant l'arrivée
  let chain = null;
  for (let e0 = 0; e0 < r.E && !chain; e0++) {
    if (r.eFlags[e0] & 1 || r.eLen[e0] < 20) continue;
    const list = [e0]; let L = r.eLen[e0], turn = 0, e = e0;
    for (let k = 0; k < 60; k++) {
      const v = r.eTo[e]; let nx = -1, n = 0;
      for (let q = r.out.start[v]; q < r.out.start[v + 1]; q++) { const f = r.out.list[q]; if (r.eTo[f] === r.eFrom[e]) continue; n++; nx = f; }
      if (n !== 1 || r.eFlags[nx] & 1) break;
      turn += Math.abs(r.eTurn[nx]); L += r.eLen[nx]; list.push(nx); e = nx;
    }
    if (L > 500 && turn > 40) chain = { list, L, turn };
  }
  ok(!!chain, `route sinueuse sans carrefour trouvée (${chain && Math.round(chain.L)} m, ${chain && Math.round(chain.turn)}° de courbes)`);
  if (chain) {
    const a = chain.list[0], b = chain.list[chain.list.length - 1];
    const pa = r.pStart[a], pb = r.pStart[b] + r.pCount[b] - 1;
    const res = r.route({ x: r.P[2 * pa], z: r.P[2 * pa + 1], hd: hdOf(r.sdx[a], r.sdz[a]) }, { x: r.P[2 * pb], z: r.P[2 * pb + 1] });
    ok(res.ok && res.maneuvers.length === 1, `courbes sans carrefour : ${res.ok ? res.maneuvers.map((m) => m.type).join(', ') : res.error} (attendu : arrive seulement)`);
  }

  // 2. Tout droit à travers des carrefours : aucun carrefour traversé tout droit n'est annoncé
  const L = r.route({ ...D('nogent'), hd: undefined }, D('chessy'));
  const hw = L.maneuvers.filter((m) => m.s > 12500 && m.s < 34000);
  ok(L.ok && hw.length === 0, `autoroute Nogent -> Chessy : aucune annonce sur 21 km de voie rapide avec sorties (${hw.map((m) => m.type).join(', ') || 'aucune'})`);
  // (≤ 18 : les virages à ~90° de carrefours sans autre sortie praticable sont aussi annoncés, cf. test 8)
  ok(L.maneuvers.length <= 18, `Nogent -> Chessy : ${L.maneuvers.length} manœuvres sur ${(L.length / 1000).toFixed(1)} km`);
  // carrefours traversés tout droit sur ce trajet : aucun annoncé
  ok(L.maneuvers.every((m) => m.type === 'arrive' || m.type === 'roundabout' || /keep/.test(m.type) || Math.abs(m.angle) >= 20),
    'pas de manœuvre « tourner » annoncée pour un écart de moins de 20°');

  // 3. Vraie sortie : Vincennes, giratoire en routes à sens unique vers 2,1 km (1re sortie) ; rond-point Créteil -> Rungis
  const a = r.route({ x: -797.9, z: 508.3, hd: 0.25 }, { x: -2900, z: -800 });
  const first = a.maneuvers[0];
  ok(first && first.type === 'roundabout' && first.exit === 1 && Math.abs(first.s - 2143) < 60, `vraie sortie Vincennes : ${first && first.text} à ${first && Math.round(first.s)} m`);
  ok(first && first.short === 'Rond-point, 1re sortie' && !!first.dir, `bandeau : « ${first && first.short} » + « Direction ${first && first.dir} »`);
  const cr = r.route(D('creteil'), D('rungis'));
  // deux ronds-points voisins à Rungis (-6704, 7120) puis (-6671, 7048) : 1re sortie puis 2e sortie (le premier était
  // annoncé « tournez franchement à droite »)
  const rbs = cr.maneuvers.filter((m) => m.type === 'roundabout');
  const rb = rbs.find((m) => Math.hypot(m.x + 6671.4, m.z - 7047.6) < 15);
  const rb0 = rbs.find((m) => Math.hypot(m.x + 6704, m.z - 7119.9) < 15);
  ok(rb0 && rb0.exit === 1, `1er rond-point de Rungis : « ${rb0 && rb0.text} » (attendu 1re sortie)`);
  ok(rb && rb.exit === 2 && rb.dir === 'Rungis', `rond-point Créteil -> Rungis : « ${rb && rb.text}, direction ${rb && rb.dir} »`);

  // 4. Directions renseignées
  const all = [a, L, cr].flatMap((x) => x.maneuvers.filter((m) => m.type !== 'arrive'));
  const withDir = all.filter((m) => m.dir).length;
  ok(withDir >= all.length * 0.8, `direction renseignée pour ${withDir}/${all.length} manœuvres`);

  // 5. Itinéraire : pas d'arête non routière (dépôt, parking, station) sauf au départ / à l'arrivée
  let leaks = 0;
  for (const res of [a, L, cr]) {
    const ids = res.edgeIds || [];
    const firstRoad = ids.findIndex((e) => !(r.eFlags[e] & 8));
    let lastRoad = -1; ids.forEach((e, i) => { if (!(r.eFlags[e] & 8)) lastRoad = i; });
    for (let i = firstRoad; i <= lastRoad; i++) if (r.eFlags[ids[i]] & 8) leaks++;
  }
  ok(leaks === 0, `aucune traversée de dépôt / parking en cours de trajet (${leaks})`);
  // départ sans cap sur une route à double sens : pas de départ à contresens suivi d'un demi-tour
  let uturnsAtStart = 0, n = 0;
  const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
  for (let k = 0; k < 40; k++) {
    const p = r.randomRoadPoint(0, 0, 0, 30000, rnd), q = p && r.randomRoadPoint(p.x, p.z, 2000, 6000, rnd);
    if (!p || !q) continue;
    const res = r.route(p, q);
    if (!res.ok || r.eFlags[res.edgeIds[0]] & 4) continue; // route à double sens au départ (sens unique : demi-tour parfois obligatoire)
    n++;
    if (res.maneuvers.some((m) => m.type === 'uturn' && m.s < 300)) uturnsAtStart++;
  }
  ok(uturnsAtStart === 0, `${n} trajets aléatoires : ${uturnsAtStart} demi-tour juste après le départ`);

  // 6. Recalcul stable : le même recalcul favorise l'itinéraire précédent
  const prefer = new Set(L.edgeIds);
  const L2 = r.route({ ...D('nogent') }, D('chessy'), { prefer });
  ok(L2.ok && Math.abs(L2.length - L.length) < 5, `recalcul avec l'itinéraire précédent favorisé : ${Math.round(L2.length)} m (avant ${Math.round(L.length)} m)`);

  // 7. Annonces vocales simulées : pas de répétition, au plus 2 par manœuvre
  const trips = [['vincennes', 'rosny'], ['charenton', 'bussy1'], ['creteil', 'rungis']];
  for (const [p, q] of trips) {
    const A = D(p), B = D(q);
    const { r: res, said } = simulate(r, { x: A.x, z: A.z }, B, B.name);
    // même phrase répétée à moins de 150 m d'intervalle = répétition
    const pos = said.map((t) => [parseFloat(t), t.replace(/^.*« /, '')]);
    const dup = pos.filter((p, i) => i && p[1] === pos[i - 1][1] && p[0] - pos[i - 1][0] < 150);
    const mans = res.maneuvers.length - 1;
    ok(res.ok && said.length <= 2 * mans + 2 && dup.length === 0, `${A.name} -> ${B.name} : ${(res.length / 1000).toFixed(1)} km, ${mans} manœuvres, ${said.length} annonces`);
    if (LIST) for (const t of said) console.log('        ' + t);
  }

  // 8. Non-régression « 13,2 km, légèrement à droite » (carte générée, monde idf, 05/12/2026) : départ sur la voie
  //    rapide vers le nord-ouest, ~75 m plus loin épingle à gauche dans un carrefour sans autre sortie praticable
  //    (prefab « …_t_invis_tmpl »). Elle n'était pas annoncée (pas d'alternative = pas d'annonce) et le bandeau
  //    affichait la manœuvre suivante, à 13,2 km.
  const localGraph = path.join(__dirname, '..', 'data', 'map', 'idf', 'graph.bin');
  if (fs.existsSync(localGraph)) {
    const rl = new Router();
    rl.load(fs.readFileSync(localGraph));
    const from = { x: -12534.28, z: -1297.05, hd: 0.12237 }, to = { x: -7116.2, z: 6182.4 };
    const res = rl.route(from, to);
    const m0 = res.ok ? res.maneuvers[0] : null;
    ok(m0 && m0.type === 'sharp-left' && m0.s < 120, `épingle à gauche annoncée en premier : ${m0 ? `${m0.text} à ${Math.round(m0.s)} m` : res.error}`);
    // aucune autre annonce « forcée » parasite dans les 12 km de voie rapide qui suivent
    const extra = res.ok ? res.maneuvers.filter((m) => m.s > 500 && m.s < 13000) : [];
    ok(extra.length === 0, `rien d'annoncé ensuite avant la sortie à 13,2 km (${extra.map((m) => m.type).join(', ') || 'aucune'})`);
    // le bandeau (et la voix) visent bien cette manœuvre : distance = jusqu'à la PROCHAINE manœuvre
    const gd = new Guidance(rl);
    gd.start({ ...to, name: 'test' }, from);
    const snap = gd.update(from, 1);
    const nm = snap && gd.route.maneuvers[snap.ni];
    ok(nm && nm.type === 'sharp-left' && nm.s - snap.s < 120, `prochaine manœuvre du bandeau : ${nm ? `${nm.short} à ${Math.round(nm.s - snap.s)} m` : '?'}`);
    // pas de faux « tournez » dans une bretelle en boucle d'échangeur (virage de la route, pas du carrefour)
    ok(L.maneuvers.every((m) => !(m.forced && m.s > 12500 && m.s < 34000)), 'bretelle en boucle : aucun virage forcé annoncé');
  } else console.log('-     carte générée absente : test de l\'épingle (monde idf) ignoré');

  // 9. Non-régression « demi-tour sur l'autoroute » (carte générée, monde idf, 05/12/2026) : camion sur l'autoroute
  //    vers le nord-est (chaussées séparées entre deux prefabs ibe_hw4_fork_tmpl), destination derrière lui.
  //    L'itinéraire sortait de la fourche sur la route « hw4 » à double sens et rentrait aussitôt dans la même
  //    fourche côté chaussée opposée (nœud de bord partagé) = demi-tour par-dessus le terre-plein, annoncé
  //    « au rond-point, prenez la 1re sortie » (forme en épingle prise pour un rond-point).
  if (fs.existsSync(localGraph)) {
    const rl = new Router();
    rl.load(fs.readFileSync(localGraph));
    const to = { x: -7114.68, z: 6182.96 };
    for (const from of [{ x: 872.27, z: 2470.67, hd: 0.86253 }, { x: 566, z: 2665.2, hd: 0.86253 }]) {
      const res = rl.route(from, to);
      const ids = res.ok ? res.edgeIds : [];
      let median = 0;
      for (let k = 1; k < ids.length; k++) {
        const e = ids[k - 1], f = ids[k];
        const rev = rl.eFrom[f] === rl.eTo[e] && rl.eTo[f] === rl.eFrom[e];
        if (rl.eFlags[e] & 1 && rl.eFlags[f] & 1 && rl.ePrefab[e] === rl.ePrefab[f] && rl.nodeMixed[rl.eTo[e]] && !rev) median++;
      }
      ok(res.ok && median === 0, `autoroute (${from.x}, ${from.z}) : aucun demi-tour par le terre-plein (${median})`);
      // on continue sur l'autoroute jusqu'à la sortie suivante (vers le nord-est), pas de retour immédiat
      const [x3, z3] = res.ok ? pointAt(res.pts, res.cum, Math.min(res.length, 300 + (from.x === 566 ? 370 : 0))) : [0, 0];
      ok(res.ok && x3 > from.x + 150 && z3 < from.z - 100, `l'itinéraire part devant le camion (point à 300 m : ${Math.round(x3)}, ${Math.round(z3)})`);
      const m0 = res.ok ? res.maneuvers[0] : null;
      ok(m0 && m0.type !== 'roundabout' && m0.s > 300, `1re consigne : ${m0 ? `${m0.text} à ${Math.round(m0.s)} m` : res.error} (pas de faux rond-point)`);
    }
    // les éléments d'autoroute dont le titre contient « round » (rayon de courbure) ne sont pas des ronds-points
    const fakeRound = [...rl.prefabs.values()].filter((p) => /hw\d|fork|merge|join/.test(p.title.split('/').pop()) && /(^|_)round(_|\.|$)/.test(p.title.split('/').pop()));
    const legsSpeed = fakeRound.length ? [...rl.prefabs.keys()].filter((id) => fakeRound.includes(rl.prefabs.get(id))) : [];
    let slow = 0;
    for (let e = 0; e < rl.E; e++) if (rl.eFlags[e] & 1 && legsSpeed.includes(rl.ePrefab[e]) && rl.eSpeed[e] * 3.6 < 30) slow++;
    ok(slow === 0, `éléments d'autoroute « …_round… » (${fakeRound.length}) non traités comme ronds-points (${slow} courbes à 25 km/h)`);
  }

  console.log(fails ? `\n${fails} échec(s)` : '\nTests des manœuvres : tous passés.');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
