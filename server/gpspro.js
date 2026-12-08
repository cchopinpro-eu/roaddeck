'use strict';
// RoadDeck - pack « GPS de pro » (côté serveur) : flèches de voies, numéros de route, panneaux de sortie, recherche,
// favoris partagés et recalcul plus rapide. Le GPS de base reste toujours actif ; ce pack ne fait qu'ajouter.
//
// Branchements dans server/index.js (quelques lignes) :
//   const gpspro = require('./gpspro');
//   gpspro.init({ router, guidance, ingame, mapdata, modules, worldDepots, truckPos, broadcast, dataDir, httpPort, world })
//   if (gpspro.handle(pathname, req, res)) return;            (dans handle(), avant les autres API)
//
// Message « route » du WebSocket (et GET /api/nav) : champ gp, seulement quand le pack est actif :
//   gp.roads : [{ s0, s1, ref, cls, city }]  tronçons de l'itinéraire : numéro de route (panneaux de la carte du jeu,
//              '' si inconnu), classe (1 autoroute, 2 voie rapide, 3 principale, 4 locale, 5 petite route, 6 non
//              routière), ville traversée ;
//   gp.man   : [{ from, to }]  pour chaque manœuvre, index dans gp.roads de la route d'avant et de celle d'après.
// Les voies conseillées viennent du routeur (manœuvre.lanes, avec lanes.ang : cap de la branche de chaque voie).
//
// API (JSON) :
//   GET  /api/gpspro/search?q=texte[&limit=20]  -> { world, results: [{ kind, name, sub, x, z, d, score }] }
//   GET  /api/gpspro/favoris                     -> { world, items, recents }
//   POST /api/gpspro/favoris { op: 'add', kind: 'home'|'depot'|'star', name, x, z } | { op: 'remove', id }
//        | { op: 'rename', id, name } | { op: 'clear-recents' } | { op: 'import', items: [{ name, x, z }] }
// Diffusion à chaque changement : { t: 'gpspro', favoris: { world, items, recents } }.

const fs = require('fs');
const path = require('path');
const { RoadNames } = require('./roadnames');
const { SearchIndex, buildItems } = require('./search');
const { Favoris } = require('./favoris');
const placeNames = require('./placenames'); // noms d'entreprises et de lieux normalisés

const PACK = { id: 'gpspro', label: 'GPS de pro', desc: 'Flèches de voies, numéros de route, panneaux de sortie, recherche et favoris partagés, recalcul plus rapide.', icon: 'nav', def: true };

let C = null;            // contexte fourni par index.js
let fav = null;
const names = new RoadNames();
const index = new SearchIndex();
const routeCache = new WeakMap();

const on = () => !C || !C.modules || C.modules.isOn(PACK.id);
// monde des favoris et de la recherche : celui du graphe chargé (graphe d'idf-map.fr = idf)
const worldNow = () => { const w = C && C.world ? C.world() : null; return w === 'idfmap' ? 'idf' : w || null; };

function readMap(world, file) {
  if (!world || !C || !C.mapDir) return null;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(C.mapDir, world, file), 'utf8'));
    if (j && file === 'poi.json') j.pois = placeNames.fixPois(j.pois);        // noms bruts corrigés (server/placenames.js)
    if (j && file === 'cities.json') j.cities = placeNames.fixCities(j.cities);
    return j;
  } catch { return null; }
}

// ------------------------------------------------------------------ numéros de route le long de l'itinéraire
let shieldsFor = { world: null, ver: null, list: [] };
function shields() {
  const w = worldNow(), ver = C && C.mapdata ? C.mapdata.version : null; // carte régénérée : relue
  if (shieldsFor.world !== w || shieldsFor.ver !== ver) shieldsFor = { world: w, ver, list: ((readMap(w, 'labels.json') || {}).shields) || [] };
  return shieldsFor.list;
}
function cityName(x, z) {
  const R = C.router;
  if (!R || !R.cities) return '';
  const id = R.cityAt(x, z);
  return id >= 0 ? R.cities.names[id] : '';
}
function routeInfo(r) {
  if (routeCache.has(r)) return routeCache.get(r);
  const R = C.router;
  names.build(R, shields());
  const { pointAt } = require('./router');
  const roads = names.segments(R, r, (route, s) => { const [x, z] = pointAt(route.pts, route.cum, s); return cityName(x, z); })
    .map((o) => ({ s0: Math.round(o.s0 * 10) / 10, s1: Math.round(o.s1 * 10) / 10, ref: o.ref, cls: o.cls, city: o.city }));
  const at = (s) => { const i = roads.findIndex((o) => s >= o.s0 && s < o.s1); return i >= 0 ? i : roads.length - 1; };
  const man = (r.maneuvers || []).map((m) => {
    const sOut = m.dbg && Number.isFinite(m.dbg.sOut) ? m.dbg.sOut : m.s;
    return { from: at(Math.max(0, m.s - 10)), to: m.type === 'arrive' ? -1 : at(Math.min(r.length - 0.1, sOut + 10)) };
  });
  const info = { roads, man };
  routeCache.set(r, info);
  return info;
}

// ------------------------------------------------------------------ écran GPS en jeu : flèches de voies sous le bandeau
// Commandes RDS1 (server/ingame.js) : bande sombre, une flèche par voie (blanche = à prendre, grise = à éviter),
// séparateurs en tirets. Mêmes règles que l'appli : au moins 2 voies, au moins une à éviter, à moins de 1,5 km.
const f1 = (v) => (Math.round(v * 10) / 10).toString();
function laneIcon(m, used, a) {
  const side = (v) => (v < 0 ? 'left' : 'right');
  if (used) {
    if (m.ramp || /^keep-/.test(m.type)) return { type: 'keep-' + (/left/.test(m.type) ? 'left' : 'right') };
    if (/^(slight|sharp)-|^(left|right)$/.test(m.type)) return { type: m.type };
  }
  const A = Math.abs(a);
  return { type: A < 15 ? 'straight' : A < 50 ? 'slight-' + side(a) : A < 125 ? side(a) : 'sharp-' + side(a) };
}
const LANE_BG = '085a3cff', LANE_OFF = '8fbba9ff';   // fond de la bande, voie à ne pas prendre (blanc : à prendre)
function ingameLanes(o) {
  const m = o.man, snap = o.snap;
  const L = m && m.lanes;
  if (!L || !snap || snap.st === 'arrived' || snap.st === 'off' || m.type === 'arrive' || o.manDist > 1500) return [];
  if (!(L.n >= 2 && Array.isArray(L.use) && L.use.length === L.n && L.use.some(Boolean) && L.use.some((u) => !u))) return [];
  if (!Number.isFinite(o.y)) return [];
  const { maneuverIcon } = require('./ingame');
  const k = o.k, gap = (o.big ? 8 : 6) * k;
  const h = (o.big ? 80 : 64) * k, lw = Math.min((o.big ? 100 : 80) * k, (o.w - 24 * k) / L.n);
  const W = lw * L.n + 24 * k, x0 = o.x + (o.w - W) / 2, y0 = o.y + gap;
  // bande vert sombre dans le prolongement du bandeau de manœuvre (lisible sur la carte de jour comme de nuit)
  const out = [`R ${LANE_BG} ${f1(x0)} ${f1(y0)} ${f1(W)} ${f1(h)} ${f1(16 * k)}`];
  for (let j = 0; j < L.n; j++) {
    const cx = x0 + 12 * k + j * lw;
    if (j) for (let yy = y0 + 10 * k; yy < y0 + h - 10 * k; yy += 14 * k) out.push(`L ffffff47 ${f1(3 * k)} 2 ${f1(cx)} ${f1(yy)} ${f1(cx)} ${f1(Math.min(yy + 8 * k, y0 + h - 10 * k))}`);
    const is = Math.min(lw - 8 * k, h - 10 * k);
    const ic = laneIcon(m, L.use[j], L.ang && Number.isFinite(L.ang[j]) ? L.ang[j] : 0);
    out.push(...maneuverIcon(ic, cx + (lw - is) / 2, y0 + (h - is) / 2, is, L.use[j] ? 'ffffffff' : LANE_OFF, LANE_BG));
  }
  return out;
}

// ------------------------------------------------------------------ recherche
function searchIndex() {
  const R = C.router;
  const w = worldNow();
  const key = `${w}|${R && R.ready ? R.E : 0}`;
  if (index.key === key) return index;
  const poi = readMap(w, 'poi.json') || {};
  const labels = readMap(w, 'labels.json') || {};
  const cities = (C.mapdata && C.mapdata.cities && C.mapdata.cities(w)) || [];
  const onRoad = (x, z) => {
    if (!R || !R.ready) return true;
    let hit = false;
    R._nearSegments(x, z, 600, (a) => { if (!hit && R._project(a, x, z).d < 600) hit = true; });
    return hit;
  };
  index.set(buildItems({ cities, depots: (C.worldDepots && C.worldDepots()) || [], pois: poi.pois || [], kinds: poi.kinds || {}, labels, cityAt: cityName, onRoad }), key);
  return index;
}

// ------------------------------------------------------------------ HTTP
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (d) => { size += d.length; if (size > 65536) { reject(new Error('trop gros')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function favView() { return fav.view(worldNow()); }
function changed() { if (C.broadcast) C.broadcast(JSON.stringify({ t: 'gpspro', favoris: favView() })); }

async function api(pathname, req, res) {
  const post = req.method === 'POST';
  if (pathname === '/api/gpspro/search' && !post) {
    if (!C.router || !C.router.ready) return sendJson(res, 503, { ok: false, error: 'Graphe routier en cours de chargement' });
    const u = new URL(req.url, 'http://localhost');
    const q = String(u.searchParams.get('q') || '').slice(0, 80);
    const limit = Math.max(1, Math.min(50, +u.searchParams.get('limit') || 20));
    const from = C.truckPos ? C.truckPos() : null;
    return sendJson(res, 200, { ok: true, world: worldNow(), q, results: searchIndex().search(q, { from, limit }) });
  }
  if (pathname === '/api/gpspro/favoris') {
    if (!post) return sendJson(res, 200, { ok: true, ...favView() });
    let b;
    try { b = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'JSON invalide' }); }
    try {
      const w = worldNow();
      let out = {};
      if (b.op === 'add') out.item = fav.add(b, w);
      else if (b.op === 'remove') { if (!fav.remove(String(b.id || ''))) return sendJson(res, 404, { ok: false, error: 'favori inconnu' }); }
      else if (b.op === 'rename') { if (!fav.rename(String(b.id || ''), b.name)) return sendJson(res, 404, { ok: false, error: 'favori inconnu ou nom vide' }); }
      else if (b.op === 'clear-recents') fav.clearRecents(w);
      else if (b.op === 'import') {
        let n = 0;
        for (const it of Array.isArray(b.items) ? b.items.slice(0, 60) : []) { try { fav.add({ kind: 'star', name: it.name, x: it.x, z: it.z }, w); n++; } catch {} }
        out.imported = n;
      } else return sendJson(res, 400, { ok: false, error: 'op inconnue' });
      changed();
      return sendJson(res, 200, { ok: true, ...out, ...favView() });
    } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
  }
  return sendJson(res, 404, { ok: false, error: 'API inconnue' });
}

// Renvoie true si la requête est pour ce module (réponse envoyée de façon asynchrone)
function handle(pathname, req, res) {
  if (!C || !pathname.startsWith('/api/gpspro/')) return false;
  if (!on()) { sendJson(res, 409, { ok: false, error: 'pack GPS de pro désactivé' }); return true; }
  api(pathname, req, res).catch((e) => { try { sendJson(res, 500, { ok: false, error: e.message }); } catch {} });
  return true;
}

function init(ctx) {
  C = ctx;
  const file = process.env.ROADDECK_FAVORIS_FILE || path.join(ctx.dataDir, !ctx.httpPort || ctx.httpPort === 8080 ? 'favoris.json' : `favoris-${ctx.httpPort}.json`);
  fav = new Favoris(file);
  if (ctx.modules && ctx.modules.register) ctx.modules.register(PACK);
  if (ctx.ingame) ctx.ingame.afterBanner = (o) => (on() ? ingameLanes(o) : []);
  const g = ctx.guidance;
  if (g) {
    // recalcul plus rapide (server/guidance.js, détection rapide de sortie d'itinéraire)
    g.quickOff = () => on();
    // numéros de route dans le message « route » (en plus des compléments déjà branchés : anneaux des ronds-points)
    const prevDecorate = g.decorate;
    g.decorate = (m, r) => {
      if (prevDecorate) { try { prevDecorate(m, r); } catch {} }
      if (on()) { try { m.gp = routeInfo(r); } catch (e) { console.error('[GPS PRO] numéros de route :', e.message); } }
    };
    // destinations récentes : chaque nouveau guidage de l'utilisateur ou d'une mission (pas les recalculs ni la démo)
    const prevChange = g.onChange;
    g.onChange = (why) => {
      prevChange(why);
      if (why === 'route' && g.status === 'ok' && !g.recalcs && g.dest && (g.dest.source === 'user' || g.dest.source === 'mission')) {
        const key = `${g.dest.x}|${g.dest.z}|${g.dest.name}`;
        if (key !== init.lastRecent) {
          init.lastRecent = key;
          try { fav.recent(g.dest, worldNow()); changed(); } catch (e) { console.error('[GPS PRO] récents :', e.message); }
        }
      } else if (why === 'stop') init.lastRecent = null;
    };
  }
  return module.exports;
}

module.exports = { LANE_OFF, init, handle, routeInfo: (r) => routeInfo(r), searchIndex: () => searchIndex(), ingameLanes, PACK };
