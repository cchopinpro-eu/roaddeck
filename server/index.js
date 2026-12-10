'use strict';
// RoadDeck - serveur : UDP (plugin ETS2) -> WebSocket (appli web) + fichiers statiques.

const http = require('http');
const https = require('https');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { DemoSim } = require('./demo');
const idfmap = require('./idfmap');
const { Router } = require('./router');
const { MapData } = require('./mapdata');
const { Guidance } = require('./guidance');
const tls = require('./tls');
const { Tts } = require('./tts');
const { PcVoice } = require('./pcvoice');
const { InGame, stepZoom, dimScene, FLIPS, normFlip, vehicleKey, screenFlip } = require('./ingame'); // écran GPS dans le jeu (mod-screen/)
const { MapGen } = require('./mapgen');
const { Vtc, buildPlaces, soundFiles: vtcSoundFiles } = require('./vtc'); // RoadDeck VTC (docs/vtc.md)
const { doorSteps: vtcDoorSteps, doorSequence: vtcDoorSequence } = require('./vtcsounds');
const vtcscreen = require('./vtcscreen');
const mapsources = require('./mapsources');
const connect = require('./connect'); // téléphones : page /connect, roaddeck.local (mDNS), lien /go (docs/connexion.md)
const modules = require('./modules'); // packs activables : modules.isOn(id), /api/modules, statut Discord (server/modules.js)

const HTTP_PORT = +process.env.ROADDECK_PORT || 8080;
// HTTPS (contexte sécurisé : Wake Lock, PWA). 0 = désactivé.
const HTTPS_PORT = process.env.ROADDECK_HTTPS_PORT != null ? +process.env.ROADDECK_HTTPS_PORT : 8443;
const DATA_DIR = path.join(__dirname, 'data');
const MISSIONS_FILE = path.join(DATA_DIR, 'missions.json');
const UDP_PORT = +process.env.ROADDECK_UDP_PORT || 30001;
const UDP_HOST = process.env.ROADDECK_UDP_HOST || '127.0.0.1';
const LIVE_TIMEOUT_MS = 3000;
const BROADCAST_MS = 50;
const WEB_DIR = path.resolve(__dirname, '..', 'web');
const TRACE_MIN_STEP = 15;      // m entre deux points de trace
const TRACE_MAX_POINTS = 20000;
const TRACE_JUMP = 2500;        // saut > 2,5 km en un pas = téléportation / ferry -> coupure

// ------------------------------------------------------------------ état

let lastLiveAt = 0;
let lastLivePacket = null;
let liveCount = 0;
let mode = 'demo';
const demo = new DemoSim();
let demoPacket = demo.step(0.05);
let lastDemoStep = Date.now();

const trace = { mode: null, pts: [], pending: [], last: null };

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
function str(v) {
  return typeof v === 'string' ? v : '';
}

// Paquet brut (plugin ou démo) -> état normalisé pour l'appli
function normalize(p, m) {
  const truck = p.truck || {};
  const job = p.job || {};
  const trl = p.trl || {};
  const wear = p.wear || {};
  const fuelCap = num(truck.fcap);
  const consLkm = num(p.fcon);
  return {
    t: 'state',
    mode: m,
    game: str(p.game),
    paused: !!p.p,
    gameTime: num(p.gt),
    restStop: num(p.rs),
    timeScale: num(p.ts),
    speedKmh: Math.abs(num(p.spd)) * 3.6,
    reversing: num(p.spd) < -0.3,
    rpm: num(p.rpm),
    rpmMax: num(truck.rpmMax) || 2500,
    gear: Math.round(num(p.g)),
    gearsFwd: num(truck.gf),
    cruiseKmh: num(p.cc) * 3.6,
    limitKmh: Math.round(num(p.lim) * 3.6),
    throttle: num(p.thr),
    brake: num(p.brk),
    nav: { distM: num(p.nd), timeS: num(p.nt) },
    fuel: {
      l: num(p.fuel),
      cap: fuelCap,
      pct: fuelCap > 0 ? Math.max(0, Math.min(1, num(p.fuel) / fuelCap)) : null,
      rangeKm: num(p.frng),
      l100: consLkm * 100,
      warn: !!p.fw,
    },
    adblue: num(p.adb),
    pos: { x: num(p.x), y: num(p.y), z: num(p.z), hd: num(p.hd) },
    lights: {
      left: !!p.bl, right: !!p.br, leftOn: !!p.bll, rightOn: !!p.brl, hazard: !!p.hz,
      park: !!p.lp, low: !!p.lb, high: !!p.hb, beacon: !!p.bc,
    },
    parkBrake: !!p.pb,
    motorBrake: !!p.mb,
    retarder: num(p.ret),
    engine: !!p.eng,
    electric: !!p.ele,
    waterTemp: num(p.wt),
    oilPressure: num(p.op),
    airPressure: num(p.ap),
    battery: num(p.bat),
    wear: {
      engine: num(wear.en), trans: num(wear.tr), cabin: num(wear.ca), chassis: num(wear.ch), wheels: num(wear.wh),
      trailer: Math.max(num(trl.bo), num(trl.ch), num(trl.wh)),
    },
    odoKm: num(p.odo),
    truck: { brand: str(truck.brand), name: str(truck.name), plate: str(truck.plate) },
    trailer: { connected: !!trl.con, name: str(trl.name) },
    job: {
      active: !!job.on && !!(str(job.dc) || str(job.cargo)),
      srcCity: str(job.sc), srcCompany: str(job.sco),
      dstCity: str(job.dc), dstCompany: str(job.dco),
      cargo: str(job.cargo), massKg: num(job.mass), income: num(job.inc),
      deadline: num(job.dl), plannedKm: num(job.km), loaded: !!job.ld,
      special: !!job.sp, market: str(job.mkt),
      cargoDamage: Math.max(num(job.cd), num(trl.cd)),
    },
    // dernière amende du jeu (événement player.fined) ; id = compteur du plugin, augmente à chaque amende
    fine: p.fine && num(p.fine.n) > 0
      ? { id: num(p.fine.n), offence: str(p.fine.offence), amount: num(p.fine.amount), label: fineLabel(str(p.fine.offence)) }
      : null,
  };
}

// Libellés français des infractions du jeu (SDK : fine.offence)
const FINE_LABELS = {
  crash: 'Accident', avoid_sleeping: 'Conduite sans repos', wrong_way: 'Sens interdit', speeding_camera: 'Radar',
  no_lights: 'Feux éteints', red_signal: 'Feu rouge grillé', speeding: 'Excès de vitesse', avoid_weighing: 'Pesée évitée',
  illegal_trailer: 'Remorque interdite', avoid_inspection: 'Contrôle évité', illegal_border_crossing: 'Passage de frontière illégal',
  hard_shoulder_violation: 'Bande d’arrêt d’urgence', damaged_vehicle_usage: 'Véhicule endommagé', generic: 'Amende',
};
function fineLabel(o) { return FINE_LABELS[o] || (o ? `Amende (${o})` : 'Amende'); }

function currentPacket() {
  return mode === 'live' ? lastLivePacket : demoPacket;
}

function updateTrace(p) {
  if (trace.mode !== mode) {
    trace.mode = mode;
    trace.pts = [];
    trace.pending = [{ reset: true }];
    trace.last = null;
  }
  const x = num(p.x), z = num(p.z);
  if (x === 0 && z === 0) return; // pas encore de position
  const last = trace.last;
  if (last) {
    const d = Math.hypot(x - last[0], z - last[1]);
    if (d < TRACE_MIN_STEP) return;
    if (d > TRACE_JUMP) {
      trace.pts.push(null);
      trace.pending.push(null);
    }
  }
  const pt = [Math.round(x * 10) / 10, Math.round(z * 10) / 10];
  trace.pts.push(pt);
  trace.pending.push(pt);
  trace.last = pt;
  if (mode === 'live') mapdata.observe(x, z); // monde de carte (Europe / mod Île-de-France) d'après la position
  if (trace.pts.length > TRACE_MAX_POINTS) trace.pts.splice(0, trace.pts.length - TRACE_MAX_POINTS);
}

// ------------------------------------------------------------------ itinéraires / guidage

const router = new Router();
let routerError = '';
let pcVoice = null;       // voix sur le PC (créée plus bas, avec les réglages)
const guidance = new Guidance(router, (why) => {
  if (why === 'route' || why === 'stop') {
    const m = guidance.routeMessage();
    broadcast(JSON.stringify(m));
    if (pcVoice) pcVoice.route(m); // voix sur le PC : même message que les appareils
  }
  navPersist(why);
});
// Recalculs dans le journal (diagnostic : sorties d'itinéraire réelles ou faux recalculs)
guidance.onRecalc = (now, why, o) => {
  const d = guidance.dest;
  if (!d || d.source === 'demo') return;
  console.log(`[GPS] recalcul (${why === 'rapide' ? 'détection rapide' : 'écart'}) vers « ${d.name} » : écart ${Number.isFinite(o.off) ? Math.round(o.off) + ' m' : 'inconnu'} en (${Math.round(o.x)}, ${Math.round(o.z)}), nouvel itinéraire ${Math.round(o.length)} m (n° ${guidance.recalcs})`);
};

// Destination active mémorisée (data/nav-active.json) : le guidage reprend tout seul après une relance du serveur.
// Écrite au démarrage du guidage, effacée quand l'utilisateur l'arrête ou à l'arrivée. Les trajets de démo ne
// sont jamais mémorisés. Une instance de test (autre port) a son propre fichier.
const NAV_FILE = process.env.ROADDECK_NAV_FILE || path.join(DATA_DIR, HTTP_PORT === 8080 ? 'nav-active.json' : `nav-active-${HTTP_PORT}.json`);
let navSaved = false;      // le guidage en cours est celui du fichier
let navRestore = null;     // destination à reprendre au démarrage : { dest, world, tries }
try {
  const j = JSON.parse(fs.readFileSync(NAV_FILE, 'utf8'));
  if (j && j.dest && Number.isFinite(j.dest.x) && Number.isFinite(j.dest.z)) navRestore = { dest: j.dest, world: j.world || null, tries: 0 };
} catch {}
function navForget() {
  navSaved = false;
  try { fs.unlinkSync(NAV_FILE); } catch {}
}
function navPersist(why) {
  if (why === 'route') {
    const d = guidance.dest;
    if (!d || d.source === 'demo' || d.source === 'vtc' || d.source === 'livreur' || d.source === 'autoecole') { navSaved = false; return; }
    navRestore = null; // un nouveau guidage remplace la reprise en attente
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = NAV_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ dest: d, world: graphWorld, saved: new Date().toISOString() }, null, 2));
      fs.renameSync(tmp, NAV_FILE);
      navSaved = true;
    } catch (e) { console.error(`[GPS] destination non mémorisée : ${e.message}`); }
  } else if ((why === 'stop' || why === 'arrived') && navSaved) navForget();
}
// Reprise (boucle principale) : en direct seulement, graphe du même monde chargé, position du camion connue
function navResume() {
  if (!navRestore || mode !== 'live' || !router.ready) return;
  if (navRestore.world && graphWorld !== navRestore.world) return;
  const pos = truckPos();
  if (!pos || (!pos.x && !pos.z)) return;
  if (guidance.active && guidance.dest && guidance.dest.source !== 'demo') { navRestore = null; return; } // autre guidage lancé entre-temps
  const { dest } = navRestore;
  if (Math.hypot(pos.x - dest.x, pos.z - dest.z) < 30) { console.log('[GPS] destination mémorisée déjà atteinte : oubliée'); navRestore = null; navForget(); return; }
  const r = guidance.start(dest, pos);
  if (r.ok) {
    console.log(`[GPS] guidage repris après relance vers « ${dest.name} » : ${Math.round(r.length)} m`);
    navRestore = null;
  } else if (++navRestore.tries >= 5) {
    console.log(`[GPS] reprise du guidage impossible (${r.error}) : destination oubliée`);
    navRestore = null; navForget();
  }
}

// Voix RoadDeck (Piper, local) : la voix choisie sur la page voix.html est enregistrée dans
// data/settings.json et vaut pour tous les appareils ; phrases courantes pré-générées au démarrage.
// (ROADDECK_SETTINGS_FILE : autre fichier, pour les serveurs de test)
const SETTINGS_FILE = process.env.ROADDECK_SETTINGS_FILE || path.join(DATA_DIR, 'settings.json');
let settings = {};
try { settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) || {}; } catch {}
function saveSettings() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = SETTINGS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, SETTINGS_FILE);
}
const tts = new Tts(path.join(__dirname, 'cache', 'tts'), settings.ttsVoice);
// Mises à jour publiées sur GitHub (server/updates.js) : au démarrage puis au plus toutes les 6 h, résultat en cache,
// bandeau dans l'appli (web/update-banner.js). Réglage « Vérifier les mises à jour » (settings.updateCheck) ;
// ROADDECK_UPDATE_CHECK=0 ou ROADDECK_OFFLINE=1 (tests) la coupent.
const UPDATE_CHECK_ALLOWED = process.env.ROADDECK_UPDATE_CHECK !== '0' && process.env.ROADDECK_OFFLINE !== '1';
const updatesMod = require('./updates');
const updates = new updatesMod.UpdateChecker({
  current: require('./package.json').version,
  cacheFile: path.join(DATA_DIR, 'update-check.json'),
  enabled: () => UPDATE_CHECK_ALLOWED && settings.updateCheck !== false,
  commit: updatesMod.localCommit(path.join(__dirname, '..')),
  log: (t) => console.log(t),
}).start();
// Installation automatique (server/autoinstall.js) : le lanceur RoadDeck.exe d'une version installée passe son dossier
// de mises à jour dans ROADDECK_UPDATES_DIR ; sans lui (sources, node index.js), le bandeau garde seulement le lien.
const autoInstall = new (require('./autoinstall').AutoInstall)({ dir: process.env.ROADDECK_UPDATES_DIR || null, root: path.join(__dirname, '..'),
  gameLive: () => mode === 'live' && Date.now() - lastLiveAt < 15000 });
const updateView = () => { const u = updates.status(); return { ...u, allowed: UPDATE_CHECK_ALLOWED, install: autoInstall.view(u) }; };
const ttsHello = () => (tts.available ? { voice: tts.voice, label: tts.label() } : null);
if (tts.available) setTimeout(() => tts.warm(), 1500);

// Voix sur le PC (en jeu) : le serveur lit lui-même les annonces du GPS sur les haut-parleurs du PC, en direct
// seulement (server/pcvoice.js, même logique que l'appli : web/announcer.js). Réglages dans data/settings.json :
// pcVoice (true par défaut) et pcVoiceVol (0..100). Une instance de test (autre port) reste muette, sauf ROADDECK_PCVOICE=1.
const PCVOICE_ALLOWED = process.env.ROADDECK_PCVOICE != null ? process.env.ROADDECK_PCVOICE === '1' : HTTP_PORT === 8080;
pcVoice = new PcVoice({
  tts,
  cacheDir: path.join(__dirname, 'cache', HTTP_PORT === 8080 ? 'tts-pc' : `tts-pc-${HTTP_PORT}`), // instance de test : son propre dossier (vidé au démarrage)
  isLive: () => mode === 'live',
  enabled: () => PCVOICE_ALLOWED && settings.pcVoice !== false,
  volume: () => (Number.isFinite(+settings.pcVoiceVol) ? +settings.pcVoiceVol : 90),
  log: (t) => console.log(t),
  // ROADDECK_PCVOICE_DRY=1 : lecture « à blanc » (rien sur les haut-parleurs), chaque son ou phrase est tracé avec sa
  // durée ; ROADDECK_PCVOICE_TRACE=1 : trace aussi en lecture réelle (tools/vtc-sim.js vérifie l'ordre)
  player: process.env.ROADDECK_PCVOICE_DRY === '1' ? { available: true, play: async () => {}, stop() {}, close() {} } : undefined,
  trace: process.env.ROADDECK_PCVOICE_DRY === '1' || process.env.ROADDECK_PCVOICE_TRACE === '1' ? (text, ms, after) => console.log(`[VOIX PC] lecture ${Date.now()} ${ms + (after || 0)} ms : ${text}`) : null,
});
const pcVoiceHello = () => ({ on: settings.pcVoice !== false, available: PCVOICE_ALLOWED && pcVoice.available, volume: pcVoice.info().volume });
// Adresses de ce PC : une page ouverte sur le PC même (localhost ou son IP) ne parle pas quand la voix PC est active
function isLocalAddress(a) {
  a = String(a || '').replace(/^::ffff:/, '');
  if (a === '127.0.0.1' || a === '::1' || a.startsWith('127.')) return true;
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.address === a) return true;
  return false;
}

// Carte générée depuis les fichiers du jeu (tools/build-map.js -> data/map/, format : docs/format-carte.md).
// Graphe : ROADDECK_GRAPH=local (défaut si data/map existe) ou idfmap (graphe d'idf-map.fr, Île-de-France seulement).
const mapdata = new MapData((world, why) => {
  console.log(`[CARTE] monde actif : ${world} (${why})`);
  if (GRAPH_SRC === 'local') { guidance.stop(); loadRouter(); }
});
const GRAPH_SRC = process.env.ROADDECK_GRAPH === 'idfmap' || !mapdata.available ? 'idfmap' : 'local';

// Génération automatique de la carte (premier lancement, jeu ou mods de carte modifiés) : voir mapgen.js.
const MAPGEN_AUTO = process.env.ROADDECK_MAPGEN != null ? process.env.ROADDECK_MAPGEN === '1' : HTTP_PORT === 8080;
const mapgen = new MapGen({ auto: MAPGEN_AUTO, mapAvailable: mapdata.available, onReady: reloadMap });
if (process.env.ROADDECK_MAPGEN !== '0') setTimeout(() => mapgen.runCheck(), 1500);
// Pendant que le serveur tourne : game.log.txt surveillé (mapwatch.js). Nouveau profil chargé avec d'autres mods,
// ou jeu lancé depuis un autre dossier -> vérification, génération si besoin, puis rechargement à chaud.
if (process.env.ROADDECK_MAPGEN !== '0' && MAPGEN_AUTO) {
  try {
    const { GameLogWatcher } = require('./mapwatch');
    new GameLogWatcher({ file: path.join(mapsources.userDir(), 'game.log.txt'), config: mapsources.readConfig, onChange: (reason) => mapgen.sourcesChanged(reason), log: (t) => console.log(t) }).start();
    mapgen.watching = true;
  } catch (e) { console.error(`[CARTE] surveillance de game.log.txt impossible : ${e.message}`); }
}
// Carte régénérée (mapgen.js, onReady) : rechargée sans redémarrage si le serveur en avait déjà une au démarrage
// (sinon tout reste sur le graphe d'idf-map.fr : relance, comme avant). Le guidage en cours reprend sur le nouveau
// graphe (navRestore), l'appli et l'écran en jeu voient la nouvelle version de la carte.
function reloadMap() {
  if (!mapdata.available || GRAPH_SRC !== 'local') return false;
  const keep = guidance.active && guidance.dest && navSaved ? { dest: { ...guidance.dest }, world: graphWorld, tries: 0 } : null;
  if (!mapdata.reload()) return false;
  allDepots = mapdata.depots();
  vtcPlaces = { world: null, list: [] };
  guidance.stop();
  if (keep) navRestore = keep;
  graphWorld = null;
  loadRouter();
  console.log(`[CARTE] nouvelle carte chargée : ${mapdata.worlds.map((w) => w.name).join(', ')} (monde actif ${mapdata.world})`);
  return true;
}

// Installation de la Voix RoadDeck au premier besoin (Piper + voix siwis, tools/install-piper.ps1 -Minimal)
const voiceInstall = { state: 'idle', error: '', log: [] };
function installVoice() {
  if (voiceInstall.state === 'running') return false;
  Object.assign(voiceInstall, { state: 'running', error: '', log: [] });
  const ps = require('child_process').spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'tools', 'install-piper.ps1'), '-Minimal'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const add = (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) voiceInstall.log.push(l.trim()); voiceInstall.log = voiceInstall.log.slice(-20); };
  ps.stdout.on('data', add); ps.stderr.on('data', add);
  ps.on('error', (e) => { voiceInstall.state = 'error'; voiceInstall.error = e.message; });
  ps.on('close', (code) => {
    tts.scan();
    if (!tts.voice && tts.voices.size) {
      tts.voice = tts.voices.has('fr_FR-siwis-medium') ? 'fr_FR-siwis-medium' : tts.voices.keys().next().value;
      fs.mkdirSync(tts.cacheDir, { recursive: true });
    }
    voiceInstall.state = code === 0 && tts.available ? 'done' : 'error';
    if (voiceInstall.state === 'error') voiceInstall.error = voiceInstall.log.slice(-1)[0] || `échec (code ${code})`;
    console.log(`[VOIX] installation de la Voix RoadDeck : ${voiceInstall.state === 'done' ? 'terminée (' + tts.voice + ')' : voiceInstall.error}`);
    if (tts.available) broadcast(JSON.stringify({ t: 'voice', tts: ttsHello() }));
  });
  return true;
}
let graphWorld = null;

// Carte générée avant la 1.4.1 (pas de <monde>/areas.json) : areas.json est écrit en arrière-plan depuis l'export brut
// en cache (tools/build-map.js --areas-only, quelques secondes, sans refaire la carte) ; d'ici là, les adresses sont
// placées dans les quartiers denses en carrefours. Une seule tentative par monde et par lancement.
const areasTried = new Set();
function makeAreas(world) {
  if (!world || areasTried.has(world)) return;
  areasTried.add(world);
  console.log(`[GPS] pas encore de zones bâties pour la carte ${world} : création en arrière-plan`);
  const args = [path.join(__dirname, 'tools', 'build-map.js'), '--areas-only', '--world', world, '--out', require('./mapdata').MAP_DIR];
  const ps = require('child_process').spawn(process.execPath, args, { windowsHide: true, stdio: 'ignore' });
  ps.on('error', () => {});
  ps.on('exit', () => {
    const n = mapdata.world === world ? router.setAreas(mapdata.areas(world)) : 0;
    console.log(n ? `[GPS] ${n} zones bâties pour les adresses (carte ${world})` : `[GPS] zones bâties indisponibles (carte ${world} à régénérer) : adresses dans les quartiers denses`);
  });
}

// Villes (annonces « direction X ») : celles du monde actif de la carte générée,
// sinon extraction du mod (server/tools/extract-cities.py -> server/data/cities-idf.json)
function loadCities() {
  if (GRAPH_SRC === 'local') {
    // zones bâties : adresses de livraison / VTC près des bâtiments (router.randomAddressPoint)
    const na = router.setAreas(mapdata.areas());
    if (na) console.log(`[GPS] ${na} zones bâties pour les adresses (carte ${mapdata.world})`);
    else makeAreas(mapdata.world);
    const list = mapdata.cities();
    const n = list.length ? router.setCities(list) : 0;
    if (n) { console.log(`[GPS] ${n} villes pour les directions (carte ${mapdata.world})`); return; }
  }
  for (const f of [path.join(DATA_DIR, 'map', 'cities.json'), path.join(DATA_DIR, 'cities-idf.json')]) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      const n = router.setCities(Array.isArray(j) ? j : j.cities || []);
      if (n) { console.log(`[GPS] ${n} villes pour les directions (${path.relative(__dirname, f)})`); return; }
    } catch {}
  }
}

let routerLoading = null;
async function loadRouter() {
  if (routerLoading) return routerLoading.then(() => (graphWorld !== mapdata.world && GRAPH_SRC === 'local' ? loadRouter() : null));
  routerLoading = (async () => {
    try {
      const t0 = Date.now();
      if (GRAPH_SRC === 'local') {
        const world = mapdata.world;
        const st = router.load(mapdata.graphBuffer(world));
        graphWorld = world;
        routerError = '';
        console.log(`[GPS] graphe routier « ${world} » (carte générée) chargé : ${st.nodes} nœuds, ${st.edges} arêtes (${Date.now() - t0} ms)`);
      } else {
        const r = await idfmap.getNavGraph();
        const st = router.load(r.body);
        graphWorld = 'idfmap';
        routerError = '';
        console.log(`[GPS] graphe routier Île-de-France Map chargé : ${st.nodes} nœuds, ${st.edges} arêtes (${Date.now() - t0} ms${r.cached ? ', depuis le cache' : ', téléchargé'})`);
      }
      loadCities();
    } catch (e) {
      routerError = e.message;
      console.error(`[GPS] graphe routier indisponible (${e.message}) : nouvel essai dans 2 min`);
      setTimeout(loadRouter, 120000);
    }
  })();
  try { await routerLoading; } finally { routerLoading = null; }
}
loadCities();
loadRouter();

// écran GPS en jeu : « Grande lisibilité » réglable dans l'appli (data/settings.json, activée par défaut) ;
// vue pilotée par les boutons de la carte de l'appli : zoom (m/px fixe, null = automatique), nord en haut ;
// hud : HUD vitesse projeté sur le pare-brise (mod RoadDeck HUD) affiché (défaut) ou masqué par roaddeck_screen.dll
const ingameHello = () => ({ big: settings.ingameBig !== false, zoom: settings.ingameZoom > 0 ? settings.ingameZoom : null, north: settings.ingameNorth === true, hud: settings.ingameHud !== false });
const ingame = new InGame({ mapdata, guidance, state: () => { const p = currentPacket(); return p ? normalize(p, mode) : null; }, prefs: ingameHello, vtc: () => (vtc && modules.isOn('vtc') ? vtc.view() : null), flips: () => settings.ingameFlips });
// Écran GPS du véhicule en cours (marque et modèle de la télémétrie) : retourné ou non. Choix de l'appli retenu par
// véhicule dans settings.ingameFlips ({ "marque|modèle": ''|'MY'|'MX'|'MX MY' }), sinon liste MIRROR_SCREENS d'ingame.js.
const FLIP_LABEL = { '': 'normal', MY: 'retourné haut-bas', MX: 'retourné gauche-droite', 'MX MY': 'retourné dans les deux sens' };
const ingameTruck = () => { const p = currentPacket(); return p ? normalize(p, mode).truck : null; };
const ingameScreen = () => { const key = vehicleKey(ingameTruck()); return { vehicle: key ? key.replace('|', ' ').trim() : null, flip: screenFlip(key, settings.ingameFlips) }; };
const ingameInfo = () => ({ ...ingameHello(), ...ingameScreen() });

// Destinations de mission mémorisées : « ville|société » -> { x, z, city, company, saved }
let missions = {};
try { missions = JSON.parse(fs.readFileSync(MISSIONS_FILE, 'utf8')) || {}; } catch {}
function saveMissions() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = MISSIONS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(missions, null, 2));
  fs.renameSync(tmp, MISSIONS_FILE);
}
const missionKey = (city, company) => `${String(city || '').trim()}|${String(company || '').trim()}`.toLowerCase();
const mission = { key: null, autoDone: false };

// Positions des sociétés du mod Île-de-France Map, extraites des fichiers de carte du mod
// (server/tools/extract-depots.py -> server/data/idf-depots.json)
const norm = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Dépôts de toute la carte générée (data/map/depots.json, champ world) en priorité.
let depots = [];
let allDepots = mapdata.depots(); // relus quand la carte est régénérée (reloadMap)
if (allDepots.length) console.log(`[GPS] ${allDepots.length} dépôts de sociétés connus (carte générée)`);
try {
  depots = require('./placenames').fixDepots(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'idf-depots.json'), 'utf8')).depots || []);
  console.log(`[GPS] ${depots.length} dépôts de sociétés connus (mod Île-de-France Map)`);
} catch {}
const worldDepots = () => {
  if (!allDepots.length) return depots;
  const w = GRAPH_SRC === 'local' ? mapdata.world : 'idf';
  const l = allDepots.filter((d) => d.world === w);
  return l.length ? l : depots;
};
// Destination d'une mission : association mémorisée par l'utilisateur, sinon dépôt extrait du mod
function missionDest(city, company, from) {
  const key = missionKey(city, company);
  if (missions[key]) return { ...missions[key], via: 'mémorisée' };
  const nc = norm(city), nco = norm(company);
  const list = worldDepots();
  let cands = list.filter((d) => norm(d.cityName) === nc && norm(d.companyName) === nco);
  if (!cands.length) cands = list.filter((d) => norm(d.cityName) === nc && (norm(d.company) === nco || norm(d.companyName).startsWith(nco) || nco.startsWith(norm(d.companyName))));
  if (!cands.length) return null;
  if (cands.length > 1 && from) {
    // plusieurs dépôts de la même société dans la ville : le plus proche (à vol d'oiseau)
    cands.sort((a, b) => Math.hypot(a.x - from.x, a.z - from.z) - Math.hypot(b.x - from.x, b.z - from.z));
  }
  return { x: cands[0].x, z: cands[0].z, via: 'carte du mod', count: cands.length };
}

// ------------------------------------------------------------------ RoadDeck VTC (server/vtc.js, docs/vtc.md)
// Courses de clients : lieux réels de la carte (dépôts, centres des villes) et adresses au hasard. Gains et historique
// dans data/vtc.json (instance de test : vtc-<port>.json, ou ROADDECK_VTC_FILE). Voix et sons sur le PC (pcvoice).
const VTC_FILE = process.env.ROADDECK_VTC_FILE || path.join(DATA_DIR, HTTP_PORT === 8080 ? 'vtc.json' : `vtc-${HTTP_PORT}.json`);
const vtcSounds = vtcSoundFiles(path.join(__dirname, 'cache', 'vtc'));
let vtcPlaces = { world: null, list: [] };
function vtcPlacesNow() {
  if (!router.ready) return [];
  if (vtcPlaces.world !== graphWorld) {
    const w = graphWorld === 'idfmap' ? 'idf' : graphWorld;
    const deps = allDepots.length ? allDepots.filter((d) => d.world === w) : depots;
    const list = buildPlaces({ depots: deps, cities: GRAPH_SRC === 'local' ? mapdata.cities(graphWorld) : [], router });
    vtcPlaces = { world: graphWorld, list };
    console.log(`[VTC] ${list.length} lieux de prise en charge (monde ${graphWorld})`);
  }
  return vtcPlaces.list;
}
// Voix des clients : voix Piper installées autres que celle du GPS (genre du prénom, dont 13 locuteurs choisis de
// fr_FR-mls-medium), timbre et débit variés par profil et par client (server/vtcprofiles.js, clientVoice). Répliques et
// portière « protégées » : une consigne urgente du GPS attend la fin de la phrase du client au lieu de l'effacer.
const vtcClientVoice = (v) => require('./vtcprofiles').clientVoice(v, (id) => !!(tts.voices && tts.voices.has(id)), tts.voice);
const vtc = new Vtc({
  router, guidance, places: vtcPlacesNow, file: VTC_FILE,
  // monde des lieux : null (aucune demande) tant que, en direct, le monde de carte n'a pas été vérifié sur la position du
  // camion (mapdata.confirmed) ; une course tirée dans un autre monde est annulée sans frais (vtc.js, _checkWorld)
  world: () => (!router.ready || !graphWorld ? null : GRAPH_SRC !== 'local' || mode !== 'live' ? graphWorld : mapdata.confirmed && graphWorld === mapdata.world ? graphWorld : null),
  say: (text, urgent, voice) => pcVoice.announce(text, urgent, voice ? vtcClientVoice(voice) : undefined),
  prefetch: (text, voice) => { const o = vtcClientVoice(voice); if (pcVoice.active) tts.synth(text, o && o.voice).catch(() => {}); },
  // portière : ouverture, petit délai, fermeture (vrais enregistrements, server/sounds/vtc/), protégées comme le client
  sound: (name) => {
    if (name !== 'door') return pcVoice.sound(vtcSounds[name], name === 'ring');
    for (const s of vtcDoorSteps(vtcSounds)) pcVoice.sound(s.file, false, { keep: true, after: s.afterMs });
  },
  onChange: (v) => { if (modules.isOn('vtc')) broadcast(JSON.stringify(v)); },
  log: (t) => console.log(t),
  cfg: process.env.ROADDECK_VTC_FAST === '1' ? { requestDelayS: [3, 6], noShowWaitS: 25, sickQuickS: 20, sickSlowS: 45, sickStopS: 5, jamS: 20, bookingLeadS: [60, 90] } : undefined,
});
// Packs (server/modules.js) : réglages partagés, diffusion, statut Discord ; pack VTC coupé -> guidage VTC arrêté
modules.init({ settings: () => settings, save: saveSettings, broadcast, discord: { state: () => { const p = currentPacket(); return p ? normalize(p, mode) : null; }, vtc: () => (modules.isOn('vtc') ? vtc.view() : null), guidance, router } });
const gpspro = require('./gpspro').init({ router, guidance, ingame, mapdata, modules, worldDepots, truckPos, broadcast, dataDir: DATA_DIR, httpPort: HTTP_PORT, mapDir: require('./mapdata').MAP_DIR, world: () => graphWorld }); // pack « GPS de pro »
// Pack « amis » : convoi, position partagée et amis relayés aux appareils (server/friends.js, message WebSocket « friends »)
const friends = require('./friends').init({ settings: () => settings, save: saveSettings, broadcast, state: () => { const p = currentPacket(); return p ? { live: mode === 'live', world: graphWorld === 'idfmap' ? 'idf' : graphWorld || mapdata.world, s: normalize(p, mode) } : null; } });
modules.onChange((id, on) => { if (id !== 'vtc') return; if (on) broadcast(JSON.stringify(vtc.view())); else if (guidance.active && guidance.dest && guidance.dest.source === 'vtc') guidance.stop(); });
// Packs « radars », « carnet », « livreur », « autoecole » (server/extras.js ; docs/radars.md, carnet.md, livreur.md, autoecole.md)
const extras = require('./extras');
extras.init({ dataDir: DATA_DIR, port: HTTP_PORT, router, guidance, pcVoice, tts, vtc, places: vtcPlacesNow, roadPointNear: require('./vtc').roadPointNear, broadcast: (o) => broadcast(JSON.stringify(o)), isLocal: isLocalAddress, readJson, sendJson, world: () => (graphWorld === 'idfmap' ? 'idf' : graphWorld || mapdata.world), mode: () => mode, state: () => { const p = currentPacket(); return p ? normalize(p, mode) : null; }, log: (t) => console.log(t) });
// Pack « classement » : classement VTC en ligne (facultatif ; participation désactivée tant qu'aucun pseudo n'est
// choisi). Pack coupé : aucun envoi (minuterie arrêtée) et routes /api/leaderboard* en 409. docs/classement.md
const { Leaderboard } = require('./leaderboard');
const leaderboard = new Leaderboard({
  getHistory: () => vtc.data.history,
  getDays: () => vtc.data.days, // registre journalier du mode carrière
  file: process.env.ROADDECK_LEADERBOARD_FILE || path.join(DATA_DIR, HTTP_PORT === 8080 ? 'leaderboard.json' : `leaderboard-${HTTP_PORT}.json`),
  onChange: (st) => { if (modules.isOn('classement')) broadcast(JSON.stringify(st)); },
  log: (t) => console.log(t),
});
if (modules.isOn('classement')) leaderboard.start();
modules.onChange((id, on) => {
  if (id !== 'classement') return;
  if (on) { leaderboard.start(); broadcast(JSON.stringify(leaderboard.status())); } else leaderboard.stop();
});
// État du camion pour le VTC (feux de détresse : canal « hz » du plugin ; absent d'un ancien plugin -> arrêt de 5 s)
function vtcInput(p) {
  const s = normalize(p, mode);
  return {
    mode, paused: s.paused || gameAway(), pos: { x: s.pos.x, y: s.pos.y, z: s.pos.z, hd: s.pos.hd }, speedKmh: s.speedKmh, limitKmh: s.limitKmh,
    hazard: s.lights.hazard, hazardKnown: Object.prototype.hasOwnProperty.call(p, 'hz'), gameTime: s.gameTime, timeScale: s.timeScale,
    wear: { cabin: s.wear.cabin, chassis: s.wear.chassis },
    fuelL: s.fuel.l, fuelLkm: s.fuel.l100 / 100, parkBrake: s.parkBrake, reversing: !!s.reversing,
    // météo : le plugin ne la transmet pas ; si un jour un champ « rain » (0 à 1) arrive, le VTC s'en sert
    rain: Number.isFinite(+p.rain) ? +p.rain : null,
  };
}

function truckPos() {
  const p = currentPacket();
  return p ? { x: num(p.x), y: num(p.y), z: num(p.z), hd: num(p.hd) } : null;
}

// Jeu interrompu : il a envoyé des données puis plus rien depuis 3 s (pause, alt-tab, écran de chargement, jeu fermé).
// L'écran passe en Démo, mais le camion de démo ne conduit pas ce qui a été lancé pour le jeu : le guidage reste figé
// (Guidance.update, gameAway), la course VTC et les packs le voient comme une pause. Avant, le camion de démo repartait
// du début de l'itinéraire en cours : recalcul depuis sa position, puis de nouveau au retour du jeu.
function gameAway() {
  return mode !== 'live' && lastLiveAt > 0;
}

// Démo : destination tirée au hasard à quelques kilomètres, le camion de démo suit l'itinéraire
const demoNav = { nextAt: 0, n: 0 };
function demoGuidance(now) {
  if (!router.ready) return;
  demo.hazardAtEnd = vtc.phase === 'pickup' || vtc.phase === 'ride' || extras.hazardAtEnd();   // course VTC ou tournée : arrêt + feux de détresse au bout
  if (!guidance.active && (vtc.phase === 'pickup' || vtc.phase === 'ride' || vtc.phase === 'request')) return; // pas de trajet de démo pendant une course
  if (guidance.active && gameAway() && guidance.dest && guidance.dest.source !== 'demo') return; // guidage du jeu figé : pas suivi
  if (guidance.active) {
    if (guidance.route && demo.pathId !== guidance.route) demo.followPath(guidance.route.pts, guidance.route);
    demoNav.nextAt = 0;
    return;
  }
  if (!demoNav.nextAt) { demoNav.nextAt = now + (demoNav.n ? 4000 : 1500); return; }
  if (now < demoNav.nextAt) return;
  demoNav.nextAt = now + 5000;
  const pos = demo.position();
  for (let i = 0; i < 6; i++) {
    const to = router.randomRoadPoint(pos.x, pos.z, 2200, 5500);
    if (!to) continue;
    const r = guidance.start({ ...to, name: 'Destination de démonstration', source: 'demo' }, pos);
    if (r.ok && r.length > 1500) { demoNav.n++; demo.followPath(r.pts, guidance.route); return; }
    if (r.ok) guidance.stop();
  }
  // camion de démo loin de toute route (boucle synthétique, carte sans tracé de démo) : départ sur une route au hasard
  const from = router.randomRoadPoint(0, 0, 0, Infinity);
  if (!from) return;
  for (let i = 0; i < 6; i++) {
    const to = router.randomRoadPoint(from.x, from.z, 2200, 60000);
    if (!to) continue;
    const r = guidance.start({ ...to, name: 'Destination de démonstration', source: 'demo' }, from);
    if (r.ok && r.length > 1500) { demoNav.n++; demo.followPath(r.pts, guidance.route); return; }
    if (r.ok) guidance.stop();
  }
}

// ------------------------------------------------------------------ UDP

const udp = dgram.createSocket('udp4');
udp.on('message', (buf) => {
  let p;
  try {
    p = JSON.parse(buf.toString('utf8'));
  } catch {
    return;
  }
  if (!p || typeof p !== 'object' || p.v !== 1) return;
  lastLivePacket = p;
  lastLiveAt = Date.now();
  liveCount++;
});
udp.on('error', (e) => {
  console.error(`[UDP] erreur : ${e.message}`);
});
udp.bind(UDP_PORT, UDP_HOST, () => {
  console.log(`[UDP] écoute de la télémétrie sur ${UDP_HOST}:${UDP_PORT}`);
});

// ------------------------------------------------------------------ HTTP

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifs)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue;
      const virtual = /vEthernet|VirtualBox|VMware|WSL|Hyper-V|Docker|Loopback|Tailscale|ZeroTier|vpn|wireguard|Bluetooth/i.test(name);
      const priv = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      out.push({ name, address: a.address, score: (virtual ? 0 : 10) + (priv ? 5 : 0) + (/^192\.168\./.test(a.address) ? 1 : 0) });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

function mainUrl() {
  const l = lanAddresses();
  return `http://${l.length ? l[0].address : 'localhost'}:${HTTP_PORT}/`;
}

function httpsUrl() {
  if (!httpsOn) return null;
  const l = lanAddresses();
  return `https://${l.length ? l[0].address : 'localhost'}:${HTTPS_PORT}/`;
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
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
const xz = (o) => (o && Number.isFinite(+o.x) && Number.isFinite(+o.z) ? { x: +o.x, z: +o.z, hd: Number.isFinite(+o.hd) ? +o.hd : undefined } : null);
const routeSummary = (r) => (r.ok ? {
  ok: true, length: Math.round(r.length), timeS: Math.round(r.timeS), computeMs: Math.round(r.computeMs * 100) / 100, expanded: r.expanded,
  start: r.start, dest: r.dest, maneuvers: r.maneuvers, pts: r.pts.map((n) => Math.round(n * 10) / 10),
} : r);

async function handleApi(pathname, req, res) {
  const post = req.method === 'POST';
  if (pathname === '/api/nav' && !post) {
    return sendJson(res, 200, { ready: router.ready, error: routerError, route: guidance.routeMessage(), gd: guidance.snapshot(), missions: Object.keys(missions).length });
  }
  if (pathname === '/api/nav/places') return sendJson(res, 200, router.places());
  if (pathname === '/api/nav/missions' && !post) {
    // associations mémorisées + destination trouvée pour la mission en cours
    const out = { ...missions };
    const p = currentPacket();
    const job = (p && p.job) || {};
    if (job.on && (job.dc || job.dco)) {
      const d = missionDest(job.dc, job.dco, truckPos());
      if (d) out[missionKey(job.dc, job.dco)] = d;
    }
    return sendJson(res, 200, out);
  }
  if (pathname === '/api/nav/depots') return sendJson(res, 200, worldDepots());
  if (!post) return sendJson(res, 405, { ok: false, error: 'POST attendu' });
  let body;
  try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'JSON invalide' }); }
  if (pathname === '/api/nav/stop') {
    if (guidance.dest && guidance.dest.source === 'mission') mission.autoDone = true;
    guidance.stop();
    return sendJson(res, 200, { ok: true });
  }
  if (!router.ready) return sendJson(res, 503, { ok: false, error: routerError ? `Graphe routier indisponible : ${routerError}` : 'Graphe routier en cours de chargement' });
  if (pathname === '/api/route') {
    const to = xz(body.to), from = xz(body.from) || truckPos();
    if (!to || !from) return sendJson(res, 400, { ok: false, error: 'to {x,z} requis (et position du camion)' });
    return sendJson(res, 200, routeSummary(router.route(from, to)));
  }
  if (pathname === '/api/nav/start') {
    const to = xz(body.to), from = truckPos();
    if (!to || !from) return sendJson(res, 400, { ok: false, error: 'to {x,z} requis (et position du camion)' });
    const name = String(body.name || 'Destination').slice(0, 80);
    const r = guidance.start({ ...to, name, source: 'user' }, from);
    return sendJson(res, r.ok ? 200 : 422, r.ok ? { ok: true, length: Math.round(r.length), timeS: Math.round(r.timeS), computeMs: r.computeMs } : r);
  }
  if (pathname === '/api/nav/mission') {
    const key = missionKey(body.city, body.company);
    if (key === '|') return sendJson(res, 400, { ok: false, error: 'ville / société manquantes' });
    if (body.remove) { delete missions[key]; saveMissions(); return sendJson(res, 200, { ok: true }); }
    const to = xz(body);
    if (!to) return sendJson(res, 400, { ok: false, error: 'x, z requis' });
    missions[key] = { x: Math.round(to.x * 10) / 10, z: Math.round(to.z * 10) / 10, city: String(body.city || ''), company: String(body.company || ''), saved: new Date().toISOString() };
    saveMissions();
    const from = truckPos();
    const r = from ? guidance.start({ ...to, name: [body.company, body.city].filter(Boolean).join(', ') || 'Mission', source: 'mission', key }, from) : { ok: false };
    mission.autoDone = true;
    return sendJson(res, 200, { ok: true, saved: key, started: !!r.ok, error: r.ok ? undefined : r.error });
  }
  return sendJson(res, 404, { ok: false, error: 'API inconnue' });
}

// RoadDeck VTC : GET /api/vtc (état) ; POST /api/vtc/online {on}, /accept {id?}, /decline {id?}, /cancel, /guide,
// /request (demande immédiate : depuis le PC seulement). Contrat : docs/vtc.md (la DLL de l'écran de cabine appelle
// /accept et /decline sur raccourci clavier).
async function handleVtc(pathname, req, res) {
  if (req.method !== 'POST') {
    if (pathname === '/api/vtc') return sendJson(res, 200, vtc.view());
    // carte de chaleur de la demande (page VTC) ; historique complet ; sons (même WAV que sur le PC)
    if (pathname === '/api/vtc/heat') { const p = currentPacket(); return sendJson(res, 200, vtc.heat(p ? vtcInput(p) : vtc.lastIn)); }
    if (pathname === '/api/vtc/history') return sendJson(res, 200, { history: vtc.data.history });
    // door-open : seulement avec la vraie fermeture (sinon la portière synthétique contient déjà l'ouverture)
    const m = /^\/api\/vtc\/sound\/(ring|door-open|door|done)\.wav$/.exec(pathname);
    if (m && vtcSounds[m[1]] && (m[1] !== 'door-open' || vtcDoorSequence(vtcSounds).length > 1)) {
      const data = await fs.promises.readFile(vtcSounds[m[1]]);
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
      return res.end(data);
    }
    return sendJson(res, 405, { ok: false, error: 'POST attendu' });
  }
  let body;
  try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'JSON invalide' }); }
  if (!body || typeof body !== 'object') body = {};
  const now = Date.now();
  const p = currentPacket();
  if (p) vtc.lastIn = vtcInput(p);
  let r;
  switch (pathname) {
    case '/api/vtc/online': r = vtc.setOnline(body.on !== false, now); break;
    case '/api/vtc/accept': r = vtc.accept(body.id, now); break;
    case '/api/vtc/decline': r = vtc.decline(body.id, now); break;
    case '/api/vtc/cancel': r = vtc.cancel(now); break;
    case '/api/vtc/guide': r = vtc.guide(); break;
    case '/api/vtc/pause': r = vtc.setBreak(body.on !== false, now); break;
    case '/api/vtc/settings': r = vtc.setSettings(body, now); break;
    case '/api/vtc/booking/cancel': r = vtc.cancelBooking(body.id, now); break;
    case '/api/vtc/request':
      // demande de test : { kind?, profile?, category?, incident? } (simulateur, bouton de test)
      if (!isLocalAddress(req.socket.remoteAddress)) return sendJson(res, 403, { ok: false, error: 'demande de test possible seulement depuis le PC où tourne RoadDeck' });
      r = vtc.forceRequest(p ? vtcInput(p) : null, now, { kind: body.kind, profile: body.profile, category: body.category, incident: body.incident, noshowArrive: body.noshowArrive });
      break;
    default: return sendJson(res, 404, { ok: false, error: 'API VTC inconnue' });
  }
  return sendJson(res, r.ok ? 200 : 409, { ...r, vtc: vtc.view(now) });
}

async function handle(req, res) {
  try {

    const u = new URL(req.url, 'http://localhost');
    let pathname = decodeURIComponent(u.pathname);

    if (connect.handle(pathname, req, res)) return; // /connect, /api/connect (server/connect.js)
    if (modules.handle(pathname, req, res)) return; // /api/modules (server/modules.js)
    if (gpspro.handle(pathname, req, res)) return; // /api/gpspro (server/gpspro.js)
    if (friends.handle(pathname, req, res)) return; // /api/friends (server/friends.js)
    if (extras.owns(pathname)) { await extras.handle(pathname, req, res, u); return; } // /api/radars, /api/carnet, /api/livreur, /api/autoecole (server/extras.js)
    if (pathname === '/api/state') {
      const p = currentPacket();
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(p ? normalize(p, mode) : null));
    }
    if (pathname === '/api/update/install') {
      // « Installer maintenant » : transmis au lanceur RoadDeck.exe, qui installe (jamais pendant que le jeu tourne).
      // JSON obligatoire : une page d'un autre site ne peut pas l'envoyer sans autorisation CORS.
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'POST attendu' });
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return sendJson(res, 415, { ok: false, error: 'JSON attendu' });
      const r = autoInstall.requestInstall(updates.status());
      if (r.ok) console.log(`[MAJ] installation de ${updates.status().latest} demandée depuis l'appli`);
      return sendJson(res, r.status, { ok: r.ok, error: r.error, ...updateView() });
    }
    if (pathname === '/api/update') {
      // Mises à jour : GET état ; POST { enabled: bool } (réglage, tous les appareils), { autoInstall: bool } (installation
      // automatique, jeu fermé) ou { action: 'check' } (PC seulement)
      if (req.method === 'POST') {
        let body;
        try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'JSON invalide' }); }
        if (body && typeof body.autoInstall === 'boolean') {
          if (!autoInstall.setAuto(body.autoInstall)) return sendJson(res, 409, { ok: false, error: 'installation automatique indisponible (RoadDeck lancé depuis ses sources)' });
          console.log(`[MAJ] installation automatique ${body.autoInstall ? 'activée' : 'désactivée'}`);
        } else if (body && typeof body.enabled === 'boolean') {
          settings.updateCheck = body.enabled;
          saveSettings();
          console.log(`[MAJ] vérification des mises à jour ${body.enabled ? 'activée' : 'désactivée'}`);
          if (body.enabled) await updates.check();
        } else if (body && body.action === 'check') {
          if (!isLocalAddress(req.socket.remoteAddress)) return sendJson(res, 403, { ok: false, error: 'vérification possible seulement depuis le PC où tourne RoadDeck' });
          await updates.check({ force: true });
        } else return sendJson(res, 400, { ok: false, error: '{ enabled }, { autoInstall } ou { action: "check" } attendu' });
        return sendJson(res, 200, { ok: true, ...updateView() });
      }
      return sendJson(res, 200, updateView());
    }
    if (pathname === '/api/info') {
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({
        mode, url: mainUrl(), addresses: lanAddresses().map((a) => a.address),
        livePackets: liveCount, lastLiveMsAgo: lastLiveAt ? Date.now() - lastLiveAt : null,
        clients: wss.clients.size, tracePoints: trace.pts.length,
        idfmapCache: idfmap.stats,
        https: httpsUrl(),
        tts: tts.info(),
        update: updateView(),
        pcVoice: { ...pcVoice.info(), allowed: PCVOICE_ALLOWED },
        map: mapdata.available ? { ...mapdata.info(), graphSource: GRAPH_SRC, graphWorld } : null,
        vtc: { on: vtc.online, phase: vtc.phase, file: path.basename(VTC_FILE), rides: vtc.data.totals.rides, earnings: vtc.data.totals.earnings, hazardKnown: vtc.hazardKnown },
        gps: { ready: router.ready, error: routerError || undefined, graph: router.stats, graphSource: GRAPH_SRC, graphWorld, active: guidance.active, dest: guidance.dest, status: guidance.status, recalcs: guidance.recalcs, missionsSaved: Object.keys(missions).length },
      }));
    }
    if (pathname === '/api/pcvoice') {
      // Voix sur le PC : GET état ; POST {on?, volume?, test?}
      if (req.method === 'POST') {
        let body;
        try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'JSON invalide' }); }
        let changed = false;
        if (typeof body.on === 'boolean') { settings.pcVoice = body.on; changed = true; if (!body.on) pcVoice.interrupt(); }
        if (body.volume != null && Number.isFinite(+body.volume)) { settings.pcVoiceVol = Math.max(0, Math.min(100, Math.round(+body.volume))); changed = true; }
        if (changed) {
          try { saveSettings(); } catch (e) { console.log('[VOIX PC] enregistrement impossible :', e.message); }
          console.log(`[VOIX PC] ${settings.pcVoice !== false ? 'activée' : 'désactivée'}, volume ${pcVoiceHello().volume}`);
          broadcast(JSON.stringify({ t: 'pcvoice', pc: pcVoiceHello() }));
        }
        const tested = body.test ? PCVOICE_ALLOWED && pcVoice.test() : undefined;
        return sendJson(res, 200, { ok: true, ...pcVoiceHello(), tested });
      }
      return sendJson(res, 200, { ...pcVoice.info(), ...pcVoiceHello(), allowed: PCVOICE_ALLOWED });
    }
    if (pathname === '/api/ingame') {
      // Écran GPS en jeu (RoadDeck Screen) : GET état ; POST {big} (« Grande lisibilité »)
      if (req.method === 'POST') {
        let body;
        try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'JSON invalide' }); }
        if (typeof body.big === 'boolean' && body.big !== ingameHello().big) {
          settings.ingameBig = body.big;
          try { saveSettings(); } catch (e) { console.log('[ECRAN JEU] enregistrement impossible :', e.message); }
          console.log(`[ECRAN JEU] grande lisibilité ${body.big ? 'activée' : 'désactivée'}`);
          broadcast(JSON.stringify({ t: 'ingame', ingame: ingameInfo() }));
        }
        return sendJson(res, 200, { ok: true, ...ingameInfo() });
      }
      return sendJson(res, 200, { ...ingameInfo(), lisibleIni: ingame.lisible, active: ingame.big });
    }
    if (pathname === '/api/ingame/view' && req.method === 'POST') {
      // Vue de l'écran GPS en jeu, depuis les boutons de la carte de l'appli (le dernier appareil qui agit gagne) :
      // {zoom: 'in'|'out'} palier suivant, {reset: true} échelle automatique (recentrer), {north: bool} orientation,
      // {hud: bool} HUD vitesse du pare-brise affiché / masqué (lu par roaddeck_screen.dll : en-tête X-RoadDeck-Hud),
      // {flip: 'next'|''|'MY'|'MX'|'MX MY'} écran du VÉHICULE EN COURS retourné ou non (retenu pour ce véhicule)
      let body;
      try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'JSON invalide' }); }
      if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'JSON invalide' });
      let flipTo = null, flipKey = '';
      if (body.flip != null) {
        flipKey = vehicleKey(ingameTruck());
        if (!flipKey) return sendJson(res, 409, { ok: false, error: 'Aucun véhicule : lancez le jeu, puis réessayez' });
        const cur = screenFlip(flipKey, settings.ingameFlips);
        if (body.flip === 'next') flipTo = FLIPS[(FLIPS.indexOf(cur) + 1) % FLIPS.length];
        else if (typeof body.flip === 'string' && /^\s*(|MX|MY|MX\s+MY|MY\s+MX)\s*$/i.test(body.flip)) flipTo = normFlip(body.flip);
        else return sendJson(res, 400, { ok: false, error: "flip : 'next', '', 'MY', 'MX' ou 'MX MY'" });
      }
      const before = JSON.stringify(ingameInfo()), viewBefore = JSON.stringify(ingameHello());
      if (flipTo != null) {
        settings.ingameFlips = { ...(settings.ingameFlips || {}), [flipKey]: flipTo };
        console.log(`[ECRAN JEU] écran du ${flipKey.replace('|', ' ')} : ${FLIP_LABEL[flipTo]}`);
      }
      if (body.zoom === 'in' || body.zoom === 'out') settings.ingameZoom = stepZoom(settings.ingameZoom > 0 ? settings.ingameZoom : ingame.mpp, body.zoom === 'in' ? -1 : 1);
      else if (body.zoom != null) return sendJson(res, 400, { ok: false, error: 'zoom : in ou out' });
      if (body.reset === true) delete settings.ingameZoom;
      if (typeof body.north === 'boolean') settings.ingameNorth = body.north;
      if (typeof body.hud === 'boolean') settings.ingameHud = body.hud;
      else if (body.hud != null) return sendJson(res, 400, { ok: false, error: 'hud : true ou false' });
      if (JSON.stringify(ingameInfo()) !== before || flipTo != null) {
        try { saveSettings(); } catch (e) { console.log('[ECRAN JEU] enregistrement impossible :', e.message); }
        const h = ingameInfo();
        if (JSON.stringify(ingameHello()) !== viewBefore) console.log(`[ECRAN JEU] vue :${h.zoom ? `zoom ${h.zoom} m/px` : 'zoom automatique'}, ${h.north ? 'nord' : 'cap'} en haut, HUD pare-brise ${h.hud ? 'affiché' : 'masqué'}`);
        broadcast(JSON.stringify({ t: 'ingame', ingame: h }));
      }
      return sendJson(res, 200, { ok: true, ...ingameInfo() });
    }
    if (pathname === '/api/voices') {
      // Voix Piper installées + voix active ; POST {voice} : change la voix RoadDeck (tous les appareils)
      if (!tts.available) return sendJson(res, 503, { ok: false, error: 'Voix RoadDeck (Piper) non installée' });
      if (req.method === 'POST') {
        let body;
        try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'JSON invalide' }); }
        const id = String((body && body.voice) || '');
        if (!tts.setVoice(id)) return sendJson(res, 400, { ok: false, error: 'voix inconnue' });
        settings.ttsVoice = id;
        try { saveSettings(); } catch (e) { console.log('[VOIX] enregistrement impossible :', e.message); }
        console.log(`[VOIX] voix RoadDeck : ${id}`);
        broadcast(JSON.stringify({ t: 'voice', tts: ttsHello() }));
        return sendJson(res, 200, { ok: true, current: tts.voice, label: tts.label() });
      }
      let samples = null;
      try { samples = JSON.parse(await fs.promises.readFile(path.join(__dirname, 'cache', 'tts', 'samples.json'), 'utf8')); } catch {}
      return sendJson(res, 200, { current: tts.voice, label: tts.label(), voices: tts.list(), samples });
    }
    if (pathname === '/api/tts') {
      const text = String(u.searchParams.get('text') || '').trim();
      const voice = String(u.searchParams.get('voice') || u.searchParams.get('v') || '');
      if (!tts.available) return sendJson(res, 503, { ok: false, error: 'Voix RoadDeck (Piper) non installée' });
      if (!text || text.length > 300) return sendJson(res, 400, { ok: false, error: 'texte manquant ou trop long' });
      try {
        const t0 = Date.now();
        // voice : voix précise (écoute des voix ; l'appli passe v = voix active pour le cache du navigateur)
        const file = await tts.synth(text, voice && tts.voices.has(voice) ? voice : undefined);
        const data = await fs.promises.readFile(file);
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': data.length, 'Cache-Control': voice ? 'public, max-age=604800' : 'no-cache', 'X-TTS-Ms': String(Date.now() - t0) });
        return res.end(data);
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: String(e.message || e) });
      }
    }
    if (pathname === '/api/leaderboard' || pathname.startsWith('/api/leaderboard/')) {
      if (!modules.isOn('classement')) return sendJson(res, 409, { ok: false, error: 'pack Classement en ligne désactivé' });
      return leaderboard.httpHandler(pathname, req, res).catch((e) => sendJson(res, 500, { ok: false, error: String(e.message || e) }));
    }
    if ((pathname === '/api/vtc' || pathname.startsWith('/api/vtc/')) && req.method === 'POST' && !modules.isOn('vtc')) return sendJson(res, 409, { ok: false, error: 'pack VTC désactivé' });
    if (pathname === '/api/vtc' || pathname.startsWith('/api/vtc/')) return handleVtc(pathname, req, res);
    if (pathname === '/ingame/phone.txt') {
      // Téléphone RoadDeck VTC (portrait) : appli chauffeur dessinée en RDS1 (server/vtcscreen.js, docs/vtc.md)
      const w = Math.max(64, Math.min(2048, Math.round(+u.searchParams.get('w') || 512)));
      const h = Math.max(64, Math.min(4096, Math.round(+u.searchParams.get('h') || 1008)));
      const st = currentPacket();
      // même thème jour / nuit que l'écran GPS, et même atténuation (dimScene, brightness())
      const theme = ingame.themeNow();
      const xs = extras.phoneScene(w, h, { gameTime: st ? num(st.gt) : 0, mode, theme }); // tournée de livraison ou auto-école (server/extras-screen.js)
      const body = xs || (!modules.isOn('vtc') ? modules.phoneOff(w, h, { gameTime: st ? num(st.gt) : 0, theme }) : vtcscreen.phoneScene(vtc.view(), w, h, { snap: guidance.active ? guidance.snapshot() : null, route: guidance.route, gameTime: st ? num(st.gt) : 0, mode, theme }));
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(dimScene(body, ingame.brightness()));
    }
    if (pathname.startsWith('/api/nav') || pathname === '/api/route') {
      await handleApi(pathname, req, res);
      return;
    }
    if (pathname === '/api/mapgen') {
      // Génération de la carte : GET état ; POST {action: 'check'|'start'|'config', force?, gameDir?, mods?, exclude?}
      if (req.method === 'POST') {
        let body;
        try { body = await readJson(req); } catch { return sendJson(res, 400, { ok: false, error: 'JSON invalide' }); }
        const a = String((body && body.action) || '');
        // Réglages, génération et relance : depuis le PC seulement (l'appli n'a pas d'authentification)
        if (a !== 'check' && !isLocalAddress(req.socket.remoteAddress)) return sendJson(res, 403, { ok: false, error: 'action possible seulement depuis le PC où tourne RoadDeck' });
        if (a === 'config') {
          const c = mapsources.readConfig();
          if (body.gameDir !== undefined) {
            const d = String(body.gameDir || '').trim();
            if (d && !mapsources.isGameDir(d)) return sendJson(res, 400, { ok: false, error: 'ce dossier ne contient pas Euro Truck Simulator 2 (base.scs, def.scs)' });
            if (d) c.gameDir = d; else delete c.gameDir;
          }
          if (body.mods !== undefined) {
            if (body.mods === 'auto') delete c.mods;
            else if (Array.isArray(body.mods)) c.mods = body.mods.map(String).filter((f) => /\.(scs|zip)$/i.test(f) && fs.existsSync(f));
          }
          if (Array.isArray(body.exclude)) c.exclude = body.exclude.map(String);
          mapsources.writeConfig(c);
          await mapgen.runCheck({ autoStart: false });
          return sendJson(res, 200, { ok: true, ...mapgen.status() });
        }
        if (a === 'check') { await mapgen.runCheck({ autoStart: false }); return sendJson(res, 200, { ok: true, ...mapgen.status() }); }
        if (a === 'start') return sendJson(res, 200, { ok: mapgen.start({ force: !!body.force }), ...mapgen.status() });
        if (a === 'restart') {
          if (process.env.ROADDECK_LAUNCHER !== '1') return sendJson(res, 409, { ok: false, error: 'relance automatique indisponible : fermez puis relancez RoadDeck' });
          sendJson(res, 200, { ok: true });
          setTimeout(() => process.exit(75), 500);
          return;
        }
        return sendJson(res, 400, { ok: false, error: 'action inconnue' });
      }
      return sendJson(res, 200, mapgen.status());
    }
    if (pathname === '/api/voices/install') {
      // Voix RoadDeck absente : téléchargement de Piper + voix siwis (≈ 90 Mo) ; GET état, POST lance
      if (req.method === 'POST' && !isLocalAddress(req.socket.remoteAddress)) return sendJson(res, 403, { ok: false, error: 'installation possible seulement depuis le PC où tourne RoadDeck' });
      if (req.method === 'POST') return sendJson(res, 200, { ok: tts.available || installVoice(), installed: tts.available, ...voiceInstall });
      return sendJson(res, 200, { installed: tts.available, ...voiceInstall });
    }
    if (pathname === '/api/map/world') {
      if (req.method === 'POST') {
        let body = '';
        for await (const c of req) { body += c; if (body.length > 1000) break; }
        let v = '';
        try { v = String(JSON.parse(body || '{}').world || ''); } catch {}
        if (!mapdata.setOverride(v)) return sendJson(res, 400, { ok: false, error: 'monde inconnu' });
        return sendJson(res, 200, { ok: true, ...mapdata.info(), graphSource: GRAPH_SRC, graphWorld });
      }
      return sendJson(res, 200, { ...mapdata.info(), graphSource: GRAPH_SRC, graphWorld });
    }
    if (pathname.startsWith('/ingame/') && ingame.handle(pathname, u, req, res)) return;
    if (pathname.startsWith('/map/') && mapdata.handle(pathname, req, res)) return;
    if (pathname.startsWith('/idfmap/')) {
      await idfmap.handle(pathname, res);
      return;
    }
    if (pathname === '/api/qr.svg') {
      const svg = await QRCode.toString(mainUrl(), { type: 'svg', margin: 1 });
      res.writeHead(200, { 'Content-Type': MIME['.svg'], 'Cache-Control': 'no-store' });
      return res.end(svg);
    }

    if (pathname.endsWith('/')) pathname += 'index.html';
    const file = path.resolve(WEB_DIR, '.' + pathname);
    if (!file.startsWith(WEB_DIR + path.sep)) {
      res.writeHead(403);
      return res.end('Interdit');
    }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Introuvable');
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache', // réseau local : toujours la dernière version
        'Last-Modified': st.mtime.toUTCString(),
      });
      fs.createReadStream(file).pipe(res);
    });
  } catch (e) {
    res.writeHead(500);
    res.end('Erreur');
  }
}

// ------------------------------------------------------------------ serveurs HTTP + HTTPS, WebSocket

const server = http.createServer(handle);
let httpsServer = null;
let httpsOn = false;
if (HTTPS_PORT > 0) {
  try {
    const cert = tls.load(lanAddresses().map((a) => a.address));
    if (cert.generated) console.log(`[HTTPS] certificat auto-signé créé pour : localhost, ${cert.ips.join(', ')}`);
    httpsServer = https.createServer({ key: cert.key, cert: cert.cert }, handle);
  } catch (e) {
    console.error(`[HTTPS] désactivé : ${e.message}`);
  }
}

const wss = new WebSocketServer({ noServer: true });
function onUpgrade(req, socket, head) {
  let p = '';
  try { p = new URL(req.url, 'http://localhost').pathname; } catch {}
  if (p !== '/ws') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
}
server.on('upgrade', onUpgrade);
if (httpsServer) httpsServer.on('upgrade', onUpgrade);

function broadcast(data) {
  if (!wss) return;
  for (const ws of wss.clients) {
    if (ws.readyState === 1 && ws.bufferedAmount < 256 * 1024) ws.send(data);
  }
}

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', () => {}); // rien à recevoir pour l'instant
  ws.send(JSON.stringify({ t: 'hello', app: 'RoadDeck', mode, url: mainUrl(), https: httpsUrl(), tts: ttsHello(), pc: pcVoiceHello(), ingame: ingameInfo(), modules: modules.onMap(), local: isLocalAddress(req && req.socket && req.socket.remoteAddress) }));
  ws.send(JSON.stringify({ t: 'trace', reset: true, pts: trace.pts }));
  ws.send(JSON.stringify(guidance.routeMessage()));
  if (modules.isOn('vtc')) ws.send(JSON.stringify(vtc.view()));
  extras.hello(ws); // packs radars, carnet, livreur, auto-école
  const p = currentPacket();
  if (p) ws.send(JSON.stringify(normalize(p, mode)));
});

// Ping pour détecter les clients morts
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 10000);

// Mission en cours : destination mémorisée -> guidage automatique (une fois par mission)
function missionInfo(p) {
  if (mode !== 'live') return null;
  const job = p.job || {};
  const city = str(job.dc), company = str(job.dco);
  if (!job.on || !(city || company)) { mission.key = null; return null; }
  const key = missionKey(city, company);
  if (key !== mission.key) { mission.key = key; mission.autoDone = false; }
  const known = missionDest(city, company, truckPos());
  // nouvelle mission : guidage automatique (remplace un guidage précédent de mission ou de démo)
  const replaceable = !guidance.active || (guidance.dest && guidance.dest.source !== 'user' && guidance.dest.source !== 'vtc' && guidance.dest.source !== 'livreur' && guidance.dest.source !== 'autoecole' && guidance.dest.key !== key);
  if (known && !mission.autoDone && router.ready && replaceable) {
    mission.autoDone = true;
    const r = guidance.start({ x: known.x, z: known.z, name: [company, city].filter(Boolean).join(', '), source: 'mission', key }, truckPos());
    console.log(r.ok ? `[GPS] guidage automatique vers la mission ${company} (${city}), destination ${known.via} : ${Math.round(r.length)} m` : `[GPS] mission ${company} (${city}) : ${r.error}`);
  }
  return { key, city, company, known: !!known, via: known ? known.via : null };
}

// Boucle principale : choix du mode, simulation démo, guidage, diffusion
setInterval(() => {
  const now = Date.now();
  const newMode = lastLiveAt && now - lastLiveAt < LIVE_TIMEOUT_MS ? 'live' : 'demo';
  if (newMode !== mode) {
    mode = newMode;
    console.log(mode === 'live' ? '[RoadDeck] données du jeu reçues : passage En direct' : '[RoadDeck] plus de données du jeu depuis 3 s : passage en Démo');
    if (guidance.active && guidance.dest.source === 'demo') guidance.stop();
    if (mode === 'live') demo.followLoop();
  }
  if (mode === 'demo') {
    demoGuidance(now);
    demoPacket = demo.step((now - lastDemoStep) / 1000);
  }
  lastDemoStep = now;

  const p = currentPacket();
  if (!p) return;
  updateTrace(p);
  navResume();
  const away = gameAway();
  const gd = guidance.update(truckPos(), now, { gameAway: away });
  const mi = missionInfo(p);
  pcVoice.tick(gd, Math.abs(num(p.spd)) * 3.6);
  if (modules.isOn('vtc')) try { vtc.tick(vtcInput(p), now); } catch (e) { console.error('[VTC] erreur :', e); }
  const ns = normalize(p, mode);
  if (away) ns.paused = true; // jeu interrompu : packs en pause (le camion de démo ne livre pas les colis)
  try { extras.tick(ns, p, gd, now); } catch (e) { console.error('[PACKS] erreur :', e); }
  if (!wss.clients.size) { trace.pending = []; return; }
  const msg = normalize(p, mode);
  if (gd) msg.gd = gd;
  if (mi) msg.mission = mi;
  if (trace.pending.length) {
    msg.trace = trace.pending;
    trace.pending = [];
  }
  broadcast(JSON.stringify(msg));
}, BROADCAST_MS);

function listenError(port, label) {
  return (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`[${label}] le port ${port} est déjà utilisé (RoadDeck tourne peut-être déjà).`);
    } else {
      console.error(`[${label}] erreur : ${e.message}`);
    }
    if (label === 'HTTP') process.exit(1);
  };
}
server.on('error', listenError(HTTP_PORT, 'HTTP'));

server.listen(HTTP_PORT, '0.0.0.0', async () => {
  const url = mainUrl();
  console.log('');
  console.log('  ===============================================');
  console.log('   RoadDeck - écran de bord pour Euro Truck Simulator 2');
  console.log('  ===============================================');
  console.log(`   Sur ce PC        : http://localhost:${HTTP_PORT}/`);
  console.log(`   Sur le téléphone : ${url}`);
  if (httpsServer) console.log(`   En HTTPS         : https://${lanAddresses().length ? lanAddresses()[0].address : 'localhost'}:${HTTPS_PORT}/  (écran toujours allumé)`);
  const others = lanAddresses().slice(1);
  if (others.length) console.log(`   Autres adresses  : ${others.map((a) => a.address).join(', ')}`);
  console.log(`   QR code / aide   : ${url}connect`);
  console.log('');
  try {
    console.log(await QRCode.toString(httpsUrl() || url, { type: 'terminal', small: true }));
  } catch {}
  console.log('   Mode Démo tant qu\'aucune donnée du jeu n\'arrive (Ctrl+C pour quitter).');
});
if (httpsServer) {
  httpsServer.on('error', (e) => { httpsOn = false; listenError(HTTPS_PORT, 'HTTPS')(e); });
  httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => { httpsOn = true; });
}
connect.init({ httpPort: HTTP_PORT, httpsPort: HTTPS_PORT, httpsOn: () => httpsOn, lanAddresses, dataDir: DATA_DIR, version: require('./package.json').version });

process.on('uncaughtException', (e) => console.error('[RoadDeck] erreur inattendue :', e));
