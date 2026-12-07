'use strict';
// Pack « GPS de pro » : numéros de route (roadnames.js), recherche tolérante (search.js), favoris et récents partagés
// (favoris.js), voies conseillées (lanes.ang du routeur), flèches de voies de l'écran en jeu, branchements de
// server/gpspro.js (message « route », API HTTP).
//   node test/gpspro.js     (les parties qui demandent la carte générée s'ignorent si data/map/idf est absent)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { MAP_DIR } = require('../mapdata');
const { Router } = require('../router');
const { Guidance } = require('../guidance');
const { RoadNames } = require('../roadnames');
const { SearchIndex, buildItems, editDist, norm } = require('../search');
const { Favoris } = require('../favoris');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

// ---- 1. Recherche (sans carte)
ok(norm('Créteil-Sud  ŒUVRE') === 'creteil sud oeuvre', 'normalisation : accents, casse, tirets, ligatures');
ok(editDist('bondi', 'bondy', 2) === 1 && editDist('rnugis', 'rungis', 2) === 1 && editDist('abc', 'xyz', 1) > 1, 'distance d\'édition (substitution, inversion, arrêt anticipé)');
{
  const idx = new SearchIndex().set(buildItems({
    cities: [{ name: 'Créteil', kind: 'city', x: 0, z: 0 }, { name: 'Bondy', kind: 'city', x: 5000, z: 0 }, { name: 'Rosny-sous-Bois', kind: 'city', x: 3000, z: 0 }],
    depots: [{ companyName: 'Lisette', company: 'lisette', cityName: 'Bondy', x: 5100, z: 50 }],
    pois: [{ k: 'fuel', n: '', c: 'Créteil', x: 10, z: 10 }, { k: 'company', n: 'X', x: 0, z: 0 }],
    kinds: { fuel: 'Station-service', company: 'Société' },
    labels: { shields: [{ ref: 'A86', x: 20, z: 20 }, { ref: 'A86', x: 30, z: 20 }], places: [] },
    cityAt: (x) => (x < 1000 ? 'Créteil' : ''),
  }), 'test');
  const first = (q) => (idx.search(q)[0] || {}).name;
  ok(first('creteil') === 'Créteil', 'sans accent : « creteil » -> Créteil');
  ok(first('bondi') === 'Bondy', 'faute de frappe : « bondi » -> Bondy');
  ok(first('rosny sous') === 'Rosny-sous-Bois', 'saisie partielle : « rosny sous » -> Rosny-sous-Bois');
  ok(first('lisete') === 'Lisette', 'société avec une faute : « lisete » -> Lisette');
  const st = idx.search('station creteil');
  ok(st.length === 1 && st[0].kind === 'poi' && /Créteil/.test(st[0].sub), `lieu utile : « station creteil » -> ${st.length ? st[0].name + ' (' + st[0].sub + ')' : 'rien'}`);
  ok(idx.search('a86').length === 1, 'numéro de route : un seul résultat par numéro et par ville');
  ok(!idx.search('Société').length, 'les sociétés de poi.json ne doublonnent pas les dépôts');
  ok(!idx.search('zzzz').length && !idx.search('  ').length, 'rien trouvé : liste vide');
}

// ---- 2. Favoris et récents (fichier temporaire)
{
  const file = path.join(os.tmpdir(), `roaddeck-test-favoris-${process.pid}.json`);
  try { fs.unlinkSync(file); } catch {}
  const f = new Favoris(file);
  const h1 = f.add({ kind: 'home', name: 'Maison', x: 1, z: 2 }, 'idf');
  f.add({ kind: 'home', name: 'Maison 2', x: 100, z: 2 }, 'idf');
  f.add({ kind: 'home', name: 'Maison Europe', x: 5, z: 5 }, 'europe');
  ok(f.view('idf').items.filter((i) => i.kind === 'home').length === 1 && f.view('idf').items[0].name === 'Maison 2', 'une seule Maison par monde (la nouvelle remplace l\'ancienne)');
  ok(f.view('europe').items.length === 1 && f.view('europe').items[0].name === 'Maison Europe', 'favoris rangés par monde (coordonnées qui se chevauchent)');
  const s1 = f.add({ kind: 'star', name: 'Station', x: 500, z: 500 }, 'idf');
  const s2 = f.add({ kind: 'star', name: 'Station <b>', x: 520, z: 510 }, 'idf');
  ok(s1.id === s2.id && s2.name === 'Station <b>', 'même lieu (moins de 60 m) : renommé, pas de doublon');
  ok(f.rename(s1.id, '  Esso\u0007 Noisy ') && f.view('idf').items.find((i) => i.id === s1.id).name === 'Esso Noisy', 'renommer (caractères de contrôle retirés)');
  for (let i = 0; i < 15; i++) f.recent({ name: `D${i}`, x: i * 1000, z: 0, source: 'user' }, 'idf');
  f.recent({ name: 'D3 bis', x: 3010, z: 0, source: 'mission' }, 'idf');
  const rec = f.view('idf').recents;
  ok(rec.length === 12 && rec[0].name === 'D3 bis' && !rec.some((r) => r.name === 'D3'), `récents : 12 au plus, le plus récent en tête, sans doublon (${rec.slice(0, 3).map((r) => r.name).join(', ')})`);
  const again = new Favoris(file);
  ok(again.view('idf').items.length === 2 && again.view('idf').recents.length === 12, 'relu depuis le fichier');
  ok(f.remove(s1.id) && !f.remove('inconnu'), 'supprimer');
  f.clearRecents('idf');
  ok(!f.view('idf').recents.length, 'effacer les récents');
  let threw = false;
  try { f.add({ kind: 'star', name: 'x', x: 'a', z: 1 }, 'idf'); } catch { threw = true; }
  ok(threw, 'coordonnées invalides refusées');
  void h1;
  try { fs.unlinkSync(file); } catch {}
}

if (!fs.existsSync(path.join(MAP_DIR, 'idf', 'graph.bin'))) {
  console.log('data/map/idf absent : tests sur la carte ignorés');
  console.log(fails ? `\n${fails} échec(s)` : '\nTests du pack GPS de pro : tous passés');
  process.exit(fails ? 1 : 0);
}

const R = new Router();
R.load(fs.readFileSync(path.join(MAP_DIR, 'idf', 'graph.bin')));
R.setCities(JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'idf', 'cities.json'), 'utf8')).cities);
const labels = JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'idf', 'labels.json'), 'utf8'));

// ---- 3. Numéros de route
{
  const rn = new RoadNames().build(R, labels.shields);
  ok(rn.refs.length >= 4 && rn.named > 50, `numéros accrochés au graphe : ${rn.refs.join(', ')} sur ${rn.named} arêtes (${rn.ms} ms)`);
  // chaque arête nommée est une route rapide (les panneaux d'idf sont tous d'autoroute) : jamais une rue
  let bad = 0;
  for (let e = 0; e < R.E; e++) if (rn.refOf[e] >= 0 && !(R.eClass[e] === 1 || R.eClass[e] === 2)) bad++;
  ok(bad === 0, `aucun numéro d'autoroute posé sur une rue (${bad})`);
  // près de chaque panneau, la route porte bien ce numéro
  let near = 0, agree = 0;
  for (const sh of labels.shields) {
    let best = null;
    R._nearSegments(sh.x, sh.z, 40, (a) => { const e = R.ptEdge[a]; if (R.eFlags[e] & 1) return; const d = R._project(a, sh.x, sh.z).d; if (d < 40 && (!best || d < best.d)) best = { e, d }; });
    if (!best || !(R.eClass[best.e] === 1 || R.eClass[best.e] === 2)) continue;
    near++;
    if (rn.refAt(best.e) === sh.ref) agree++;
  }
  ok(near > 10 && agree >= near - 1, `route du panneau = numéro du panneau : ${agree}/${near}`);
  // trajet réel : sortie de l'A4 vers Rungis (test/guidage-idf.js)
  const rt = R.route({ x: -216.4, z: 5630.9 }, { x: -6512.6, z: 6933.7 });
  const seg = rn.segments(R, rt);
  ok(seg.length > 3 && seg[0].s0 === 0 && Math.abs(seg[seg.length - 1].s1 - rt.length) < 0.5 && seg.every((o, i) => !i || Math.abs(o.s0 - seg[i - 1].s1) < 0.01), `tronçons contigus sur tout l'itinéraire (${seg.length})`);
  ok(seg.some((o) => o.ref === 'A4') && seg.some((o) => o.ref === 'A2'), `numéros le long du trajet : ${[...new Set(seg.map((o) => o.ref).filter(Boolean))].join(', ')}`);
  const ramp = rt.maneuvers.find((m) => m.ramp && m.lanes);
  ok(!!ramp && Array.isArray(ramp.lanes.ang) && ramp.lanes.ang.length === ramp.lanes.n, `voies : cap de la branche de chaque voie (${ramp ? JSON.stringify(ramp.lanes) : 'aucune'})`);
  ok(!!ramp && ramp.text === 'Prenez la sortie à droite', 'phrase de la sortie inchangée');
}

// ---- 4. Branchements (gpspro.init sur un contexte de test) : message « route », voies en jeu, API HTTP
(async () => {
  const gpspro = require('../gpspro');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roaddeck-gpspro-'));
  process.env.ROADDECK_FAVORIS_FILE = path.join(dataDir, 'favoris.json');
  const sent = [];
  const g = new Guidance(R, () => {});
  const ingame = {};
  let packOn = true;
  const modules = { isOn: (id) => (id === 'gpspro' ? packOn : false), register: (p) => { modules.reg = p; } };
  gpspro.init({ router: R, guidance: g, ingame, mapdata: { cities: () => JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'idf', 'cities.json'), 'utf8')).cities },
    modules, worldDepots: () => [], truckPos: () => ({ x: -216.4, z: 5630.9 }), broadcast: (s) => sent.push(JSON.parse(s)), dataDir, httpPort: 8080, mapDir: MAP_DIR, world: () => 'idf' });
  ok(modules.reg && modules.reg.id === 'gpspro', 'pack « gpspro » déclaré');
  ok(typeof g.quickOff === 'function' && g.quickOff() === true, 'détection rapide de sortie d\'itinéraire branchée sur le pack');
  g.start({ x: -6512.6, z: 6933.7, name: 'Rungis', source: 'user' }, { x: -216.4, z: 5630.9 });
  const msg = JSON.parse(JSON.stringify(g.routeMessage()));
  ok(msg.gp && msg.gp.roads.length > 3 && msg.gp.man.length === msg.maneuvers.length, `message « route » : gp.roads (${msg.gp ? msg.gp.roads.length : 0}), gp.man`);
  const ri = msg.maneuvers.findIndex((m) => m.ramp);
  ok(ri >= 0 && msg.gp.roads[msg.gp.man[ri].from].cls <= 2 && msg.gp.roads[msg.gp.man[ri].to].cls >= 3, 'sortie : route d\'avant rapide, route d\'après ordinaire');
  ok(sent.some((m) => m.t === 'gpspro' && m.favoris.recents.length === 1 && m.favoris.recents[0].name === 'Rungis'), 'destination ajoutée aux récents et diffusée');
  // voies dans la scène en jeu
  const man = g.route.maneuvers[ri];
  const cmds = ingame.afterBanner({ man, manDist: 300, snap: { st: 'ok' }, x: 100, y: 200, w: 600, k: 1, big: true });
  ok(cmds.length > man.lanes.n && cmds[0].startsWith('R ') && cmds.some((c) => c.includes(gpspro.LANE_OFF)) && cmds.some((c) => c.includes('ffffffff')), `écran en jeu : bande de ${man.lanes.n} voies (${cmds.length} commandes)`);
  ok(!ingame.afterBanner({ man, manDist: 3000, snap: { st: 'ok' }, x: 0, y: 0, w: 600, k: 1 }).length && !ingame.afterBanner({ man, manDist: 300, snap: { st: 'off' }, x: 0, y: 0, w: 600, k: 1 }).length, 'écran en jeu : rien loin de la manœuvre ni hors itinéraire');
  packOn = false;
  ok(!JSON.parse(JSON.stringify(g.routeMessage())).gp && g.quickOff() === false && !ingame.afterBanner({ man, manDist: 300, snap: { st: 'ok' }, x: 0, y: 0, w: 600, k: 1 }).length, 'pack coupé : ni numéros, ni voies en jeu, ni détection rapide');
  packOn = true;

  // API HTTP
  const srv = http.createServer((req, res) => { const p = new URL(req.url, 'http://x').pathname; if (!gpspro.handle(p, req, res)) { res.writeHead(404); res.end(); } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const call = (method, p, body) => new Promise((res, rej) => {
    const rq = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json' } }, (rs) => { let s = ''; rs.on('data', (d) => (s += d)); rs.on('end', () => res({ status: rs.statusCode, j: JSON.parse(s) })); });
    rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
  });
  let r = await call('GET', '/api/gpspro/search?q=bondi');
  ok(r.status === 200 && r.j.results.length && r.j.results[0].name === 'Bondy', `GET /api/gpspro/search?q=bondi -> ${r.j.results && r.j.results[0] ? r.j.results[0].name : r.status}`);
  r = await call('GET', '/api/gpspro/search?q=Saint%20Maur');
  ok(r.status === 200 && r.j.results.some((x) => /^Saint-Maur/.test(x.name)), `recherche « Saint Maur » : ${(r.j.results || []).slice(0, 3).map((x) => x.name).join(', ')}`);
  r = await call('POST', '/api/gpspro/favoris', { op: 'add', kind: 'depot', name: 'Dépôt', x: 1, z: 2 });
  ok(r.status === 200 && r.j.items.some((i) => i.kind === 'depot'), 'POST favoris (Dépôt)');
  const id = r.j.item.id;
  r = await call('POST', '/api/gpspro/favoris', { op: 'import', items: [{ name: 'Ancien', x: 9, z: 9 }, { name: 'Mauvais', x: 'a' }] });
  ok(r.status === 200 && r.j.imported === 1, 'import des anciens favoris de l\'appareil (les invalides ignorés)');
  r = await call('POST', '/api/gpspro/favoris', { op: 'remove', id });
  ok(r.status === 200 && !r.j.items.some((i) => i.id === id), 'POST favoris (suppression)');
  r = await call('POST', '/api/gpspro/favoris', { op: 'zzz' });
  ok(r.status === 400, 'opération inconnue refusée');
  ok(JSON.parse(fs.readFileSync(process.env.ROADDECK_FAVORIS_FILE, 'utf8')).items.length === 1, 'favoris enregistrés dans le fichier du serveur');
  packOn = false;
  r = await call('GET', '/api/gpspro/favoris');
  ok(r.status === 409, 'pack coupé : API refusée (409)');
  srv.close();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}

  console.log(fails ? `\n${fails} échec(s)` : '\nTests du pack GPS de pro : tous passés');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
