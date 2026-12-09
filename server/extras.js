'use strict';
// Packs « radars », « carnet », « livreur » et « autoecole » : branchement sur le serveur principal (index.js).
// index.js n'appelle que init(), handle(), tick(), hello(), phoneScene() et hazardAtEnd() ; tout le reste est ici.
//
// Packs activables (server/modules.js, s'il existe) : un pack désactivé est muet (ni voix ni son), invisible (pas de
// message WebSocket, API en 404) et ne fait plus rien ; une tournée ou une séance en cours est arrêtée sans bruit.
//
// Fichiers (data/, ou ROADDECK_EXTRAS_DIR pour une instance de test) : radars-idf.json (liste des radars), radars-
// reglages.json, carnet.json (+ archives), livreur.json, autoecole.json. Instance de test (port autre que 8080) :
// suffixe -<port>.
//
// API : docs/radars.md, docs/carnet.md, docs/livreur.md, docs/autoecole.md.

const fs = require('fs');
const path = require('path');
const U = require('./extras-util');
const { Radars } = require('./radars');
const { Carnet } = require('./carnet');
const { Livreur } = require('./livreur');
const { AutoEcole, LINES: MONITOR_LINES } = require('./autoecole');
const { livreurScene, autoecoleScene } = require('./extras-screen');
const sounds = require('./extras-sounds');

const IDS = ['radars', 'carnet', 'livreur', 'autoecole'];
// Voix du moniteur d'auto-école : Henri (voix Microsoft en ligne, si edge-tts est installé, tts.js), sinon une voix
// Piper masculine autre que celle du GPS
const MONITOR_VOICES = ['edge#fr-FR-HenriNeural', 'fr_FR-tom-medium', 'fr_FR-upmc-medium#pierre', 'fr_FR-gilles-low'];

const X = { inited: false };
let D = null;          // dépendances (index.js)
let radars = null, carnet = null, livreur = null, autoecole = null;
let soundFiles = {};
const on = {};         // état des packs (relu toutes les secondes)
let onAt = 0;

function refreshOn(now, force) {
  if (!force && now - onAt < 1000 && Object.keys(on).length) return;
  onAt = now;
  for (const id of IDS) {
    const v = U.isOn(id);
    if (on[id] === true && !v) disabled(id, now);
    if (on[id] === false && v) setTimeout(() => sendView(id), 0);
    on[id] = v;
  }
}
// Pack désactivé en cours de route : on range sans bruit
function disabled(id, now) {
  if (D) D.log(`[PACKS] ${id} désactivé`);
  if (id === 'livreur' && livreur) {
    const say = livreur.say; livreur.say = () => {};
    try { if (livreur.tour) livreur.cancel(now); livreur.offer = null; livreur.online = false; livreur.phase = 'offline'; } finally { livreur.say = say; }
  }
  if (id === 'autoecole' && autoecole) {
    const say = autoecole.say; autoecole.say = () => {};
    try { if (autoecole.s) autoecole.stop(now); autoecole.result = null; autoecole.phase = 'off'; } finally { autoecole.say = say; }
  }
  if (D) D.broadcast({ t: 'rdx-off', pack: id });
}
const isOn = (id) => on[id] !== false;

function filePath(name) {
  const dir = process.env.ROADDECK_EXTRAS_DIR || D.dataDir;
  const suffix = process.env.ROADDECK_EXTRAS_DIR || D.port === 8080 ? '' : `-${D.port}`;
  return path.join(dir, suffix ? name.replace(/\.json$/, `${suffix}.json`) : name);
}

// Voix : PC (en direct seulement, pcvoice.js) + appli (message rdx-say, lu par web/extras.js)
function sayFor(id, opts) {
  // extra : { now (consigne immédiate, coupe tout), onStart (appelé quand la voix du PC commence la phrase) } ;
  // renvoie 'deferred' si onStart sera appelé plus tard par la voix du PC
  return (text, urgent, extra) => {
    if (!text || !isOn(id)) return;
    text = U.lettres(text);   // derniers chiffres (numéros de rue, arrondissements) en lettres
    let r;
    try { if (D.pcVoice && D.pcVoice.announce(text, !!urgent, { ...(opts ? opts() : {}), ...(extra || {}) })) r = extra && extra.onStart ? 'deferred' : undefined; } catch {}
    D.broadcast({ t: 'rdx-say', pack: id, text, urgent: !!urgent, live: D.mode() === 'live' });
    return r;
  };
}
function soundFor(id) {
  return (name, o) => {
    if (!isOn(id) || !soundFiles[name]) return;
    try { if (D.pcVoice) D.pcVoice.sound(soundFiles[name], name === 'alerte', o && o.now ? { now: true } : {}); } catch {}
    D.broadcast({ t: 'rdx-sound', pack: id, name, live: D.mode() === 'live' });
  };
}
function monitorVoice() {
  const tts = D.tts;
  const has = (v) => tts && tts.voices && tts.voices.has && tts.voices.has(v);
  const v = MONITOR_VOICES.find((x) => has(x) && x !== tts.voice);
  if (!v) return { rate: 0.96, keep: true };
  return { voice: v, rate: tts.voices.get(v).cloud ? 1 : 0.98, keep: true };
}
// Phrases de l'examinateur pré-générées (une voix en ligne met ~1 s par phrase : « Choc ! » doit partir tout de suite)
function warmMonitor() {
  const o = monitorVoice();
  if (!o.voice || !D.tts || !D.tts.voices.get(o.voice).cloud) return;
  const texts = [];
  for (const [k, list] of Object.entries(MONITOR_LINES)) {
    for (const x of list) {
      if (!/{/.test(x)) texts.push(x);
      else if (/{lim}/.test(x) && /^(speed_|slow)/.test(k)) for (const l of [20, 30, 50, 70, 80, 90, 110, 130]) texts.push(x.replace('{lim}', U.nombre(l)));
    }
  }
  D.tts.warm(texts.map((x) => U.lettres(x)), o.voice);
  D.log(`[AUTO-ÉCOLE] voix de l’examinateur : ${D.tts.label(o.voice)}, ${texts.length} phrases préparées`);
}
function broadcastView(id, view) { if (isOn(id)) D.broadcast(view); }
function sendView(id) { const p = pack(id); if (p && isOn(id)) D.broadcast(p.view()); }
function pack(id) { return { radars, carnet, livreur, autoecole }[id]; }

// Stations-service du monde actif : poi.json de la carte générée, sinon prefabs de stations du graphe
let stationsCache = { world: null, list: [] };
function stations() {
  const w = D.world();
  if (stationsCache.world === w) return stationsCache.list;
  let list = [];
  const j = U.readJson(path.join(D.dataDir, 'map', w, 'poi.json'), null);
  if (j && Array.isArray(j.pois)) list = j.pois.filter((p) => p.k === 'fuel').map((p) => ({ x: p.x, z: p.z, city: p.c || '', name: p.n || 'Station-service' }));
  if (!list.length && D.router.ready) {
    try { list = D.router.places().filter((p) => p.kind === 'fuel').map((p) => ({ x: p.x, z: p.z, city: placeName(p.x, p.z), name: 'Station-service' })); } catch {}
  }
  stationsCache = { world: w, list };
  return list;
}
function placeName(x, z) {
  const R = D.router;
  if (!R || !R.cities || !Number.isFinite(x)) return '';
  const i = R.cityAt(x, z, 3000);
  return i >= 0 ? R.cities.names[i] : '';
}
const vtcBusy = () => !!(D.vtc && ['request', 'pickup', 'ride'].includes(D.vtc.phase));

/**
 * @param {object} d  dépendances : { dataDir, port, router, guidance, pcVoice, tts, vtc, places, roadPointNear,
 *                    broadcast(obj), isLocal(addr), readJson(req), sendJson(res, status, obj), world(), mode(), log }
 */
function init(d) {
  D = { log: () => {}, world: () => 'idf', mode: () => 'demo', ...d };
  soundFiles = sounds.soundFiles(path.join(__dirname, 'cache', 'extras'));
  refreshOn(Date.now());
  radars = new Radars({
    listFile: filePath('radars-idf.json'), createList: !!process.env.ROADDECK_EXTRAS_DIR || D.port === 8080, file: filePath('radars-reglages.json'), router: D.router, world: D.world, mode: () => D.mode(), stations,
    say: sayFor('radars'), sound: soundFor('radars'), onChange: (v) => broadcastView('radars', v), log: D.log,
    // infractions du carnet : seulement en direct (le camion de démo ne doit pas remplir le journal)
    onEvent: (ev) => { if (isOn('carnet') && D.mode() === 'live') carnet.event(ev); },
  });
  carnet = new Carnet({
    file: filePath('carnet.json'), placeName, vtcHistory: () => (D.vtc && D.vtc.data ? D.vtc.data.history : []),
    onChange: (v) => broadcastView('carnet', v), log: D.log,
  });
  livreur = new Livreur({
    router: D.router, guidance: D.guidance, places: D.places, roadPointNear: D.roadPointNear, homeAddressPoint: require('./vtc').homeAddressPoint, sitePointNear: require('./vtc').sitePointNear, file: filePath('livreur.json'),
    say: sayFor('livreur'), sound: soundFor('livreur'), onChange: (v) => broadcastView('livreur', v), log: D.log,
    busy: () => vtcBusy() || !!(autoecole && autoecole.s),
    onTour: (r) => {
      if (!isOn('carnet')) return;
      carnet.add({ type: 'tournee', at: r.at, from: r.depot, to: `${r.delivered}/${r.parcels} colis livrés`, km: r.km, durS: Math.round((Date.parse(r.end) - Date.parse(r.at)) / 1000), income: r.earned, stars: r.rating, status: r.cancelled ? 'annulée' : 'terminée', label: r.cancelled ? 'Tournée annulée' : `${r.delivered} colis livrés${r.late ? `, ${r.late} en retard` : ''}` }, r.cancelled ? { tours: 1, income: r.earned } : { tours: 1, income: r.earned });
    },
  });
  autoecole = new AutoEcole({
    router: D.router, guidance: D.guidance, roadPointNear: D.roadPointNear, file: filePath('autoecole.json'), cityName: placeName,
    say: sayFor('autoecole', monitorVoice), sound: soundFor('autoecole'), onChange: (v) => broadcastView('autoecole', v), log: D.log,
    busy: () => vtcBusy() || !!(livreur && livreur.tour),
    onResult: (r) => {
      if (!isOn('carnet')) return;
      carnet.add({ type: r.mode === 'examen' ? 'examen' : 'lecon', at: r.at, km: r.km, durS: r.durS, result: r.verdict || `${r.score}/${r.max}`, label: `${r.verdict ? r.verdict + ' · ' : ''}${r.score}/${r.max} points, ${r.faults.length} faute${r.faults.length > 1 ? 's' : ''}` }, r.mode === 'examen' ? { exams: 1 } : {});
    },
  });
  if (isOn('autoecole')) setTimeout(() => { try { warmMonitor(); } catch (e) { D.log(`[AUTO-ÉCOLE] voix : ${e.message}`); } }, 5000);
  X.inited = true;
  // changement de pack (page Packs) : effet immédiat, sans attendre le tour de boucle suivant
  try { require('./modules').onChange((id) => { if (IDS.includes(id)) refreshOn(Date.now(), true); }); } catch {}
}

// ------------------------------------------------------------------ boucle (index.js, 20 fois par seconde)
/** s : état normalisé ; p : paquet brut ; gd : instantané du guidage */
function tick(s, p, gd, now = Date.now()) {
  if (!X.inited || !s) return;
  refreshOn(now);
  s.hazard = !!(s.lights && s.lights.hazard);
  s.hazardKnown = !!(p && Object.prototype.hasOwnProperty.call(p, 'hz'));
  if (isOn('radars')) { try { radars.tick(s, now); } catch (e) { D.log(`[RADARS] erreur : ${e.stack || e.message}`); } }
  if (isOn('carnet')) { try { carnet.tick(s, now); } catch (e) { D.log(`[CARNET] erreur : ${e.stack || e.message}`); } }
  if (isOn('livreur')) { try { livreur.tick(s, now); } catch (e) { D.log(`[LIVREUR] erreur : ${e.stack || e.message}`); } }
  if (isOn('autoecole')) { try { autoecole.tick(s, gd, now); } catch (e) { D.log(`[AUTO-ÉCOLE] erreur : ${e.stack || e.message}`); } }
}

// Nouveau client WebSocket : vues des packs actifs + état des packs
function hello(ws) {
  if (!X.inited) return;
  refreshOn(Date.now());
  try {
    ws.send(JSON.stringify({ t: 'rdx-packs', on: { ...on } }));
    for (const id of IDS) if (isOn(id)) ws.send(JSON.stringify(pack(id).view()));
  } catch {}
}

// Démo : le camion de démonstration allume ses feux de détresse au bout de l'itinéraire d'une tournée
function hazardAtEnd() {
  return !!(X.inited && isOn('livreur') && livreur.tour);
}

// Téléphone en cabine : le pack actif (course VTC > tournée > séance d'auto-école > VTC par défaut)
function phoneScene(W, H, x) {
  if (!X.inited) return null;
  const v = D.vtc;
  if (v && ['request', 'pickup', 'ride', 'done'].includes(v.phase)) return null;
  if (isOn('livreur') && ['offer', 'loading', 'route', 'done'].includes(livreur.phase)) return livreurScene(livreur.view(), W, H, x);
  if (isOn('autoecole') && (autoecole.s || autoecole.result)) return autoecoleScene(autoecole.view(), W, H, x);
  if (isOn('livreur') && livreur.online && !(v && v.online)) return livreurScene(livreur.view(), W, H, x);
  return null;
}

// ------------------------------------------------------------------ API HTTP
const owns = (p) => /^\/api\/(radars|carnet|livreur|autoecole)(\/|$)/.test(p);
async function handle(pathname, req, res, u) {
  if (!owns(pathname)) return false;
  const send = (st, o) => { D.sendJson(res, st, o); return true; };
  const id = pathname.split('/')[2];
  if (!X.inited) return send(503, { ok: false, error: 'packs pas encore prêts' });
  refreshOn(Date.now());
  if (!isOn(id)) return send(404, { ok: false, error: `pack « ${id} » désactivé` });
  const post = req.method === 'POST';
  const now = Date.now();
  const state = () => (D.state ? D.state() : null);
  if (!post) {
    if (pathname === `/api/${id}`) return send(200, pack(id).view());
    if (pathname === '/api/carnet/entries') return send(200, { entries: carnet.entries({ type: u.searchParams.get('type') || '', limit: +u.searchParams.get('limit') || 200 }) });
    if (pathname === '/api/carnet/export.csv') {
      const csv = carnet.csv();
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="carnet-de-bord-${U.dayKey(now)}.csv"`, 'Cache-Control': 'no-store' });
      res.end(csv);
      return true;
    }
    if (pathname === '/api/radars/list') return send(200, { radars: radars.list });
    return send(405, { ok: false, error: 'POST attendu' });
  }
  let body;
  try { body = await D.readJson(req); } catch { return send(400, { ok: false, error: 'JSON invalide' }); }
  if (!body || typeof body !== 'object') body = {};
  const st = state();
  let r;
  switch (pathname) {
    case '/api/radars/report': r = radars.report(st, body, now); break;
    case '/api/radars/remove': r = radars.remove(String(body.id || '')); break;
    case '/api/radars/settings': r = radars.setSettings(body); break;
    case '/api/radars/station': {
      const s = radars.station;
      if (!s) { r = { ok: false, error: 'aucune station proposée' }; break; }
      const g = D.guidance.start({ x: s.x, z: s.z, name: `Station-service${s.city ? `, ${s.city}` : ''}`, source: 'user' }, st && st.pos);
      r = g.ok ? { ok: true } : { ok: false, error: g.error };
      break;
    }
    case '/api/carnet/settings': r = carnet.setSettings(body); break;
    case '/api/livreur/service': r = livreur.setOnline(body.on !== false, now); break;
    case '/api/livreur/accept': r = livreur.accept(body.id, now); break;
    case '/api/livreur/decline': r = livreur.decline(body.id, now); break;
    case '/api/livreur/cancel': r = livreur.cancel(now); break;
    case '/api/livreur/guide': r = livreur.guide(); break;
    case '/api/livreur/request':
      if (!D.isLocal(req.socket.remoteAddress)) return send(403, { ok: false, error: 'tournée de test possible seulement depuis le PC où tourne RoadDeck' });
      r = livreur.forceRequest(st, now, { parcels: +body.parcels || undefined, kind: body.kind, absent: body.absent });
      break;
    case '/api/autoecole/lecon': r = autoecole.startLesson(st, now); break;
    case '/api/autoecole/examen': r = autoecole.startExam(st, now); break;
    case '/api/autoecole/stop': r = autoecole.stop(now); break;
    case '/api/autoecole/freinage': r = autoecole.emergency(now); break;
    case '/api/autoecole/fermer': r = autoecole.dismiss(); break;
    default: return send(404, { ok: false, error: 'API inconnue' });
  }
  return send(r.ok ? 200 : 409, { ...r, view: pack(id).view() });
}

module.exports = { init, tick, hello, handle, owns, phoneScene, hazardAtEnd, IDS, get radars() { return radars; }, get carnet() { return carnet; }, get livreur() { return livreur; }, get autoecole() { return autoecole; } };
