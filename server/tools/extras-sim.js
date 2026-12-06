'use strict';
// Packs radars, carnet, livreur, auto-école : simulateur bout à bout SANS le jeu (sur le modèle de tools/vtc-sim.js).
// Lance un serveur RoadDeck de test (ports 8291 / UDP 30291, fichiers temporaires, packs dans un dossier temporaire,
// sans génération de carte ni voix PC), active les quatre packs (POST /api/modules), puis envoie une fausse télémétrie
// (paquets UDP du plugin, 20 par seconde) :
//   radars    : excès de vitesse, « Radar ici », retour en arrière et passage au radar trop vite (alerte à 400 m,
//               flash), carburant bas avec la station la plus proche ;
//   carnet    : trajets clos par un saut de position, infractions venues du pack radars, export CSV ;
//   livreur   : tournée forcée, guidage auto vers le dépôt, chargement (arrêt + warnings), chaque arrêt, bilan ;
//   autoecole : examen complet (parcours guidé, clignotants posés avant chaque manœuvre, freinage d'urgence, arrêt
//               final frein serré) -> verdict ;
//   pack coupé en cours de tournée : silencieux et invisible.
//
//   node tools/extras-sim.js [--scenario radars|livreur|autoecole|tout] [--vitesse 4] [--garder]
//     --port <n> --udp <n>   serveur déjà lancé (attention : active les packs sur ce serveur)
//     --scenes <dossier>     enregistre /ingame/phone.txt à chaque étape (aperçus hooktest.exe)
// Code de sortie 0 si toutes les vérifications passent.
const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const has = (k) => args.includes(k);
const EXTERNAL = has('--port');
const PORT = +opt('--port', 8291), UDP = +opt('--udp', 30291);
const SPEEDUP = Math.max(1, +opt('--vitesse', 4) || 4);
const SCEN = opt('--scenario', 'tout');
const SCENES = opt('--scenes', null);
if (SCENES) fs.mkdirSync(SCENES, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (t) => console.log(`[sim ${new Date().toISOString().slice(11, 19)}] ${t}`);
let fails = 0;
const check = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; return cond; };

function req(method, p, body) {
  return new Promise((res, rej) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (rs) => {
      const c = []; rs.on('data', (d) => c.push(d)); rs.on('end', () => { const t = Buffer.concat(c).toString('utf8'); let j = null; try { j = JSON.parse(t); } catch {} res({ status: rs.statusCode, json: j, text: t }); });
    });
    r.on('error', rej);
    if (data) r.write(data);
    r.end();
  });
}
const get = (p) => req('GET', p);
const post = (p, b) => req('POST', p, b || {});

// ------------------------------------------------------------------ serveur de test
let srv = null;
const said = [];   // voix des packs (journal du serveur)
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'roaddeck-extrassim-'));
function startServer() {
  const env = {
    ...process.env, ROADDECK_PORT: String(PORT), ROADDECK_UDP_PORT: String(UDP), ROADDECK_HTTPS_PORT: '0', ROADDECK_MAPGEN: '0',
    ROADDECK_PCVOICE: '0', ROADDECK_OFFLINE: '1', ROADDECK_DISCORD: '0', ROADDECK_EXTRAS_DIR: TMP,
    ROADDECK_NAV_FILE: path.join(TMP, 'nav.json'), ROADDECK_SETTINGS_FILE: path.join(TMP, 'settings.json'), ROADDECK_VTC_FILE: path.join(TMP, 'vtc.json'),
  };
  srv = spawn(process.execPath, ['index.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let part = '';
  const keep = (d) => {
    part += d;
    let i;
    while ((i = part.indexOf('\n')) >= 0) {
      const l = part.slice(0, i).trim(); part = part.slice(i + 1);
      if (/\[(RADARS|CARNET|LIVREUR|AUTO-ÉCOLE|PACKS)\]|rreur/.test(l)) console.log('   serveur ' + l);
    }
  };
  srv.stdout.on('data', keep); srv.stderr.on('data', keep);
}
function stopServer() {
  if (srv) { try { srv.kill(); } catch {} srv = null; }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
}
process.on('SIGINT', () => { stopServer(); process.exit(130); });

// ------------------------------------------------------------------ fausse télémétrie
const sock = dgram.createSocket('udp4');
const truck = { x: -797.9, y: 40, z: 508.3, hd: 0.25, v: 0, hz: false, lim: 50, wearCa: 0.02, gameMin: 2 * 1440 + 10 * 60, n: 0, fuel: 300, cap: 400, pb: false, bl: false, br: false, brk: 0, lb: true, rs: 600 };
function packet() {
  return {
    v: 1, game: 'eut2', n: truck.n++, p: 0, gt: Math.floor(truck.gameMin), rs: truck.rs, ts: 19,
    spd: truck.v, rpm: 800 + truck.v * 60, g: truck.v > 0.5 ? 6 : 0, cc: 0, thr: 0.3, brk: truck.brk, lim: truck.lim / 3.6, nd: 0, nt: 0,
    fuel: truck.fuel, frng: truck.fuel / 0.32, fcon: 0.32, fw: truck.fuel / truck.cap < 0.15 ? 1 : 0, adb: 0,
    x: truck.x, y: truck.y, z: truck.z, hd: truck.hd, hz: truck.hz ? 1 : 0,
    bl: truck.bl ? 1 : 0, br: truck.br ? 1 : 0, bll: truck.bl ? 1 : 0, brl: truck.br ? 1 : 0, lp: 1, lb: truck.lb ? 1 : 0, hb: 0, bc: 0, pb: truck.pb ? 1 : 0, mb: 0, ret: 0, eng: 1, ele: 1, wt: 85, op: 3, ap: 0, bat: 13.8,
    wear: { en: 0.01, tr: 0.01, ca: truck.wearCa, ch: 0.015, wh: 0.02 }, odo: 241318,
    truck: { brand: 'Renault', name: 'Master', plate: 'SIM-001', fcap: truck.cap, rpmMax: 4000, gf: 6, gr: 1 },
    trl: { con: 0 }, job: { on: 0 },
  };
}
let timer = null;
function startTelemetry() {
  let last = Date.now();
  timer = setInterval(() => {
    const now = Date.now();
    truck.gameMin += ((now - last) / 1000) * 19 / 60;
    last = now;
    sock.send(Buffer.from(JSON.stringify(packet())), UDP, '127.0.0.1');
  }, 50);
}
const hdOf = (dx, dz) => { let h = Math.atan2(-dx, -dz) / (2 * Math.PI); if (h < 0) h += 1; return h; };
const headVec = (hd) => [-Math.sin(2 * Math.PI * hd), -Math.cos(2 * Math.PI * hd)];
async function brakeToStop(rate = 0.12) { while (truck.v > 0) { await sleep(50); truck.v = Math.max(0, truck.v - rate); } }
async function hold(ms) { await sleep(ms); }
async function route() { const r = await get('/api/nav'); return r.json && r.json.route && r.json.route.active ? r.json.route : null; }

// Ligne droite au cap courant : distance (m), vitesse (m/s) ; renvoie quand la distance est parcourue
async function straight(dist, speed, onStep) {
  const [hx, hz] = headVec(truck.hd);
  let s = 0, lastT = Date.now();
  while (s < dist) {
    await sleep(50);
    const now = Date.now(), dt = (now - lastT) / 1000; lastT = now;
    truck.v += Math.max(-1.6 * dt, Math.min(1.8 * dt, speed - truck.v));
    const ds = truck.v * dt * SPEEDUP;
    s += ds; truck.x += hx * ds; truck.z += hz * ds;
    truck.fuel = Math.max(1, truck.fuel - (ds / 1000) * 0.32);
    if (onStep && (await onStep(s)) === 'break') break;
  }
}
// Suit l'itinéraire du guidage ; clignotants 60 m avant les manœuvres (si blink), lent dans les virages
const TURN = /^(left|right|sharp-left|sharp-right|uturn)$/;
async function drive(rt, o = {}) {
  const pts = rt.pts, cum = rt.cum, L = rt.length, M = rt.maneuvers || [];
  let s = 0, i = 0, lastT = Date.now();
  while (s < L - 5) {
    await sleep(50);
    const now = Date.now(), dt = (now - lastT) / 1000; lastT = now;
    const m = M.find((q) => q.s > s - 30 && q.s < s + 140 && (q.type === 'roundabout' || TURN.test(q.type) || (/^(slight|keep)-/.test(q.type) && q.ramp)));
    const right = m && (m.type === 'roundabout' || /right/.test(m.type));
    truck.bl = !!(o.blink && m && m.s - s < 60 && !right);
    truck.br = !!(o.blink && m && m.s - s < 60 && right);
    let want = o.speed || 12.5;
    if (m && (m.type === 'roundabout' || TURN.test(m.type))) want = Math.min(want, 7);
    if (o.onStep) { const w = await o.onStep(s); if (w === 'break') break; if (Number.isFinite(w)) want = w; }
    want = Math.min(want, Math.sqrt(2 * 1.6 * Math.max(0, L - 5 - s)) + 0.8);
    const dec = truck.brk ? 7 : 1.6;
    truck.v = Math.max(0, truck.v + Math.max(-dec * dt, Math.min(1.8 * dt, want - truck.v)));
    const ds = truck.v * dt * SPEEDUP;
    s = Math.min(L - 5, s + ds);
    truck.fuel = Math.max(1, truck.fuel - (ds / 1000) * 0.32);
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const f = (s - cum[i]) / ((cum[i + 1] - cum[i]) || 1);
    const dx = pts[2 * i + 2] - pts[2 * i], dz = pts[2 * i + 3] - pts[2 * i + 1];
    truck.x = pts[2 * i] + dx * f; truck.z = pts[2 * i + 1] + dz * f; truck.hd = hdOf(dx, dz);
  }
  truck.bl = truck.br = false;
  await brakeToStop();
}
async function waitFor(p, fn, ms = 30000, what = 'condition') {
  const t0 = Date.now();
  for (;;) {
    const v = (await get(p)).json;
    if (v && fn(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`${what} attendu(e) (${p})`);
    await sleep(250);
  }
}
let sceneN = 0;
async function scene(name) {
  if (!SCENES) return;
  fs.writeFileSync(path.join(SCENES, `${String(++sceneN).padStart(2, '0')}_${name}_telephone.txt`), (await get('/ingame/phone.txt?w=512&h=1008')).text);
}

// ------------------------------------------------------------------ scénarios
async function scenarioRadars() {
  log('===== radars et carnet');
  truck.hd = 0.25; truck.lim = 50;
  // excès de vitesse : 72 km/h pour 50 pendant 4 s
  await straight(150 * SPEEDUP / 4, 13.5);
  await straight(80 * SPEEDUP, 20, async () => undefined);
  let v = (await get('/api/radars')).json;
  check(v.speeding && v.alert && v.alert.kind === 'vitesse', `excès de vitesse signalé : ${v.alert && v.alert.text}`);
  await straight(150 * SPEEDUP, 13.5);
  v = await waitFor('/api/radars', (x) => !x.speeding, 15000, 'fin de l’excès');
  check(v.stats.infractions >= 1, 'excès compté comme infraction');
  // « Radar ici »
  const P = { x: truck.x, z: truck.z, hd: truck.hd };
  const rep = await post('/api/radars/report', { lim: 50 });
  check(rep.json && rep.json.ok && rep.json.view.count === 1, `Radar ici : ${rep.json && (rep.json.ok ? 'enregistré' : rep.json.error)}`);
  check((await post('/api/radars/report', {})).status === 409, 'doublon refusé');
  // demi-tour « téléporté » 1 km en arrière (ferme le trajet du carnet), puis passage au radar à 68 km/h
  await brakeToStop(0.5);
  const [hx, hz] = headVec(P.hd);
  truck.x = P.x - hx * 1000; truck.z = P.z - hz * 1000; truck.hd = P.hd;
  await sleep(600);
  let alertAt = null;
  await straight(1150, 19, async () => {
    const r = (await get('/api/radars')).json;
    if (alertAt == null && r.next) alertAt = Math.hypot(P.x - truck.x, P.z - truck.z);
  });
  check(alertAt != null && alertAt <= 430 && alertAt >= 300, `alerte radar dans le sens de la marche à ${alertAt && Math.round(alertAt)} m`);
  v = (await get('/api/radars')).json;
  check(v.stats.flashed === 1 && v.recent.some((a) => a.kind === 'flash'), `passage trop rapide : ${(v.recent.find((a) => a.kind === 'flash') || {}).text}`);
  // carburant bas
  truck.fuel = truck.cap * 0.1;
  v = await waitFor('/api/radars', (x) => x.fuelLevel >= 1, 8000, 'alerte carburant');
  check(v.alert.kind === 'carburant' && v.station && v.station.dist > 0, `carburant bas : ${v.alert.text}`);
  const g = await post('/api/radars/station', {});
  check(g.json && g.json.ok && (await route()), 'guidage vers la station proposée');
  await post('/api/nav/stop', {}).catch(() => {});
  truck.fuel = truck.cap * 0.8;
  // carnet : arrêt, nouveau saut (fin du trajet en cours), puis lecture
  await brakeToStop(0.5);
  truck.x += 2000; await sleep(1500);
  const c = (await get('/api/carnet')).json;
  const types = new Set(c.recent.map((e) => e.type));
  check(types.has('trajet') && types.has('infraction'), `carnet : ${c.count} entrées (${[...types].join(', ')}), ${c.today.km} km aujourd’hui`);
  const csv = await get('/api/carnet/export.csv');
  check(csv.status === 200 && csv.text.charCodeAt(0) === 0xfeff && /Trajet/.test(csv.text), `export CSV (${csv.text.split('\n').length - 2} lignes)`);
}

async function scenarioLivreur() {
  log('===== livreur');
  truck.x = -797.9; truck.z = 508.3; truck.v = 0; await sleep(800);
  await post('/api/livreur/service', { on: true });
  let r = await post('/api/livreur/request', { parcels: 3, kind: 'fragile' });
  for (let k = 0; k < 3 && !(r.json && r.json.ok); k++) { await sleep(1500); r = await post('/api/livreur/request', { parcels: 3, kind: 'fragile' }); }
  if (!check(r.json && r.json.ok, `tournée proposée : ${r.json && (r.json.ok ? `${r.json.view.offer.parcels.length} colis depuis ${r.json.view.offer.depot.name}` : r.json.error)}`)) return;
  await scene('livreur_proposition');
  const ph = (await get('/ingame/phone.txt?w=512&h=1008')).text;
  check(/^RDS1 /.test(ph) && /NOUVELLE TOURN/.test(ph), 'téléphone en cabine : scène de la proposition');
  const ac = await post('/api/livreur/accept', { id: r.json.id });
  check(ac.json && ac.json.ok, 'tournée acceptée');
  let n = 0;
  for (;;) {
    const v = (await get('/api/livreur')).json;
    if (v.phase !== 'loading' && v.phase !== 'route') break;
    if (++n > 10) throw new Error('trop d’arrêts');
    const rt = await route();
    if (!check(rt && rt.dest && /Dépôt|Colis/.test(rt.dest.name), `guidage auto : ${rt && rt.dest.name} (${rt && Math.round(rt.length)} m)`)) break;
    await drive(rt, { speed: 12 });
    await scene(`livreur_arret${n}`);
    await sleep(600);
    const hint = (await get('/api/livreur')).json.tour;
    if (n === 1) check(hint && hint.hint === 'hazard', 'arrêté au dépôt : la consigne demande les warnings');
    truck.hz = true;
    const before = `${v.phase}|${v.tour.si}`;
    await waitFor('/api/livreur', (x) => `${x.phase}|${x.tour ? x.tour.si : ''}` !== before, 20000, 'arrêt validé');
    if (v.phase === 'loading') await waitFor('/api/livreur', (x) => x.phase === 'route', 15000, 'chargement');
    truck.hz = false;
  }
  const d = (await get('/api/livreur')).json;
  check(d.phase === 'done' && d.last && d.last.delivered + d.last.absent === d.last.parcels, `bilan : ${d.last && `${d.last.delivered}/${d.last.parcels} livrés, ${d.last.earned} €, ${d.last.km} km, ${d.last.xp} XP`}`);
  await scene('livreur_bilan');
  const c = (await get('/api/carnet')).json;
  check(c.recent.some((e) => e.type === 'tournee'), 'tournée inscrite au carnet de bord');
  // pack coupé en cours de tournée : silencieux et invisible
  await waitFor('/api/livreur', (x) => x.phase === 'idle', 30000, 'retour en attente');
  r = await post('/api/livreur/request', { parcels: 3 });
  await post('/api/livreur/accept', {});
  await post('/api/modules', { id: 'livreur', on: false });
  await sleep(800);
  const off = await get('/api/livreur');
  const rt = await route();
  check(off.status === 404 && (!rt || !/Dépôt|Colis/.test(rt.dest.name)), 'pack livreur coupé : API muette, guidage de la tournée arrêté');
  await post('/api/modules', { id: 'livreur', on: true });
}

async function scenarioAutoecole() {
  log('===== auto-école');
  truck.x = -797.9; truck.z = 508.3; truck.v = 0; truck.pb = false; await sleep(800);
  const r = await post('/api/autoecole/examen', {});
  if (!check(r.json && r.json.ok, `examen : ${r.json && (r.json.ok ? `parcours de ${r.json.length} m` : r.json.error)}`)) return;
  // freinage d'urgence demandé tout de suite (bouton de l'appli) pour ne pas attendre 90 s de conduite
  let emerg = false, legs = 0;
  for (;;) {
    const v = (await get('/api/autoecole')).json;
    if (!v.session || v.session.parking) break;
    const rt = await route();
    if (!rt) { await sleep(500); continue; }
    if (++legs > 6) throw new Error('trop d’étapes');
    log(`étape ${v.session.leg + 1} : ${rt.dest.name} (${Math.round(rt.length)} m)`);
    if (legs === 2) await post('/api/autoecole/freinage', {});
    let poll = 0, E = null;
    await drive(rt, {
      blink: true, speed: 12,
      onStep: async () => {
        if (++poll % 4 === 0 || (E && E.state !== 'done')) { const a = (await get('/api/autoecole')).json; E = a.session && a.session.emergency; if (!a.session || a.session.parking) return 'break'; }
        if (E && E.state === 'run') { emerg = true; truck.brk = 1; return 0; }
        truck.brk = 0;
        return undefined;
      },
    });
    truck.brk = 0;
    await sleep(1500);
    if (legs === 1) await scene('autoecole_examen');
  }
  const v = (await get('/api/autoecole')).json;
  check(emerg && v.session && v.session.emergency.result, `freinage d'urgence : ${v.session && v.session.emergency.result && `${v.session.emergency.result.v0} km/h, ${v.session.emergency.result.dist} m`}`);
  check(v.session && v.session.parking, 'consigne d’arrêt final');
  truck.v = 0; truck.pb = true;
  const res = await waitFor('/api/autoecole', (x) => x.phase === 'resultat', 15000, 'verdict');
  truck.pb = false;
  check(res.result && res.result.verdict && res.result.score >= 0, `verdict : ${res.result.verdict}, ${res.result.score}/${res.result.max} (fautes : ${res.result.faults.map((f) => f.label).join(', ') || 'aucune'})`);
  await scene('autoecole_resultat');
  const c = (await get('/api/carnet')).json;
  check(c.recent.some((e) => e.type === 'examen'), 'examen inscrit au carnet de bord');
}

(async () => {
  if (!EXTERNAL) startServer();
  for (let i = 0; i < 80; i++) { try { if ((await get('/api/info')).status === 200) break; } catch {} await sleep(500); }
  startTelemetry();
  // graphe routier prêt (idf-map.fr en cache ou carte générée)
  for (let i = 0; i < 120; i++) { const n = (await get('/api/nav')).json; if (n && n.graph && n.graph.ready !== false) break; await sleep(500); }
  for (const id of ['radars', 'carnet', 'livreur', 'autoecole']) {
    const r = await post('/api/modules', { id, on: true });
    check(r.json && r.json.ok, `pack ${id} activé`);
  }
  await sleep(1500);
  try {
    if (SCEN === 'radars' || SCEN === 'tout') await scenarioRadars();
    if (SCEN === 'livreur' || SCEN === 'tout') await scenarioLivreur();
    if (SCEN === 'autoecole' || SCEN === 'tout') await scenarioAutoecole();
  } catch (e) { check(false, `scénario interrompu : ${e.message}`); }
  clearInterval(timer);
  sock.close();
  if (EXTERNAL) for (const id of ['radars', 'carnet', 'livreur', 'autoecole']) await post('/api/modules', { id, on: false });
  console.log(fails ? `\nÉCHEC : ${fails} vérification(s)` : '\nSimulation des packs : tout passe.');
  if (has('--garder') && !EXTERNAL) { log(`serveur de test laissé sur http://127.0.0.1:${PORT} (Ctrl+C pour quitter)`); return; }
  stopServer();
  process.exit(fails ? 1 : 0);
})();
