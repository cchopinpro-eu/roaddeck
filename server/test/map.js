'use strict';
// Tests de la carte générée depuis les fichiers du jeu (tools/build-map.js -> data/map/).
// Usage : node test/map.js   (ignoré proprement si data/map n'a pas été générée)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { MapData, MAP_DIR } = require('../mapdata');
const { isRdg, decodeRdg } = require('../rdgraph');
const { Router } = require('../router');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

if (!fs.existsSync(path.join(MAP_DIR, 'worlds.json'))) {
  console.log('data/map/worlds.json absent : carte non générée (node tools/build-map.js), tests ignorés');
  process.exit(0);
}

const md = new MapData();
ok(md.available && md.byId.has('europe') && md.byId.has('idf'), `mondes : ${md.worlds.map((w) => w.id).join(', ')}`);

const city = (w, id) => md.cities(w).find((c) => c.id === id);
const routeKm = (r, a, b) => { const x = r.route({ x: a.x, z: a.z }, { x: b.x, z: b.z }); return x.ok ? x.length / 1000 : -1; };

// --- Europe
{
  const buf = md.graphBuffer('europe');
  ok(isRdg(buf), `graphe europe RDG1 (${(buf.length / 1e6).toFixed(1)} Mo)`);
  const g = decodeRdg(buf);
  ok(g.nodes.length > 50000 && g.edges.length > 100000, `europe : ${g.nodes.length} nœuds, ${g.edges.length} arêtes`);
  const bad = g.edges.findIndex((e) => e.from < 0 || e.to < 0 || e.from >= g.nodes.length || e.to >= g.nodes.length || e.flat.length < 4);
  ok(bad < 0, 'arêtes valides (extrémités, polylignes)');
  const r = new Router();
  const st = r.load(buf);
  ok(r.ready, `routeur chargé en ${st.loadMs} ms`);
  const n = r.setCities(md.cities('europe'));
  ok(n > 300, `${n} villes (europe)`);
  const paris = city('europe', 'paris'), lyon = city('europe', 'lyon'), calais = city('europe', 'calais'), london = city('europe', 'london');
  ok(paris && lyon && calais && london, 'villes Paris, Lyon, Calais, Londres présentes');
  const pl = routeKm(r, paris, lyon);
  ok(pl > 15 && pl < 45, `Paris -> Lyon : ${pl.toFixed(1)} km (échelle du jeu)`);
  const lp = routeKm(r, lyon, paris);
  ok(lp > 15 && lp < 45, `Lyon -> Paris : ${lp.toFixed(1)} km`);
  const cl = routeKm(r, paris, london);
  ok(cl > 0, `Paris -> Londres (traversée de la Manche) : ${cl.toFixed(1)} km`);
}

// --- Île-de-France (mod)
{
  const buf = md.graphBuffer('idf');
  const r = new Router();
  r.load(buf);
  ok(r.stats.nodes > 1000, `idf : ${r.stats.nodes} nœuds, ${r.stats.edges} arêtes`);
  const cs = md.cities('idf');
  ok(cs.length > 10, `${cs.length} villes (idf)`);
  const a = cs.find((c) => /vincennes/i.test(c.id)) || cs[0];
  const b = { x: -2900, z: -800 };
  const x = r.route({ x: a.x, z: a.z }, b);
  ok(x.ok && x.length > 500, `idf : ${a.name} -> (-2900, -800) : ${x.ok ? (x.length / 1000).toFixed(1) + ' km, ' + x.maneuvers.length + ' manœuvres' : x.error}`);
  // zone ajoutée en 0.1.7b (est de la carte, hors des tuiles 0.1.6 d'idf-map.fr)
  const y = r.route({ x: 24500, z: 0 }, { x: 22000, z: 1000 });
  ok(y.ok, `idf : zone récente (x > 23 300) routable : ${y.ok ? (y.length / 1000).toFixed(1) + ' km' : y.error}`);
}

// --- détection du monde
{
  const g = decodeRdg(md.graphBuffer('idf'));
  const e = g.edges.find((v) => v.flat.length > 40 && !v.flags.is_prefab);
  let changed = null;
  const m = new MapData((w) => { changed = w; });
  m.override = 'auto'; m.world = 'europe'; m._save = () => {};
  for (let i = 0; i < e.flat.length; i += 2) m.observe(e.flat[i], e.flat[i + 1]);
  for (let k = 0; k < 20; k++) m.observe(e.flat[e.flat.length - 2], e.flat[e.flat.length - 1]);
  ok(changed === 'idf' && m.world === 'idf', `positions sur une route du mod : monde détecté = ${m.world}`);
  const p = city('europe', 'paris');
  changed = null;
  for (let k = 0; k < 30; k++) m.observe(p.x + k * 0.1, p.z);
  ok(m.onRoad('europe', p.x, p.z) ? changed === 'europe' : true, `retour en Europe (Paris du jeu de base) : ${m.world}`);
  // Démarrage sur le monde par défaut (Europe) alors que le camion roule sur idf (08/12 : course VTC tirée en Europe) :
  // monde non confirmé, corrigé dès 3 positions ; un monde déjà juste est confirmé dès 3 positions
  const m2 = new MapData((w) => { changed = w; });
  m2.override = 'auto'; m2.world = 'europe'; m2.reason = 'par défaut'; m2.confirmed = false; m2._save = () => {};
  changed = null;
  const pts = [];
  for (let i = 0; i < e.flat.length && pts.length < 3; i += 2) if (m2.onRoad('idf', e.flat[i], e.flat[i + 1]) && !m2.onRoad('europe', e.flat[i], e.flat[i + 1])) pts.push([e.flat[i], e.flat[i + 1]]);
  for (const [x, z] of pts.slice(0, 2)) m2.observe(x, z);
  ok(!m2.confirmed && m2.world === 'europe', 'monde par défaut : pas encore confirmé après 2 positions');
  if (pts[2]) m2.observe(pts[2][0], pts[2][1]);
  ok(pts.length === 3 && changed === 'idf' && m2.world === 'idf' && m2.confirmed, `monde par défaut corrigé dès 3 positions : ${m2.world}`);
  const m3 = new MapData(() => {});
  m3.override = 'auto'; m3.world = 'idf'; m3.reason = 'dernier utilisé'; m3.confirmed = false; m3._save = () => {};
  for (const [x, z] of pts) m3.observe(x, z);
  ok(m3.confirmed && m3.world === 'idf' && m3.info().confirmed === true, 'dernier monde utilisé confirmé dès 3 positions');
}

// --- tuiles vectorielles
{
  const idx = JSON.parse(fs.readFileSync(path.join(MAP_DIR, 'europe', 'tiles', 'index.json'), 'utf8'));
  ok(idx.lods.length === 3, `niveaux de tuiles : ${idx.lods.map((l) => `${l.cell} m (${l.tiles.length})`).join(', ')}`);
  const k = idx.lods[0].tiles[0];
  const raw = zlib.gunzipSync(fs.readFileSync(path.join(MAP_DIR, 'europe', 'tiles', '0', `${k}.bin.gz`)));
  ok(raw.toString('latin1', 0, 4) === 'RDT1' && raw.readUInt32LE(4) > 0, `tuile ${k} : RDT1, ${raw.readUInt32LE(4)} éléments`);
  const dep = md.depots();
  ok(dep.length > 1000 && dep.some((d) => d.world === 'idf') && dep.some((d) => d.world === 'europe'), `${dep.length} dépôts (europe + idf)`);
}

console.log(fails ? `\n${fails} échec(s)` : '\nTous les tests de la carte passent');
process.exit(fails ? 1 : 0);
