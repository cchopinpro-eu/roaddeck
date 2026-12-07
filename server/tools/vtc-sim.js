'use strict';
// RoadDeck VTC : simulateur de courses complètes SANS le jeu.
// Lance un serveur RoadDeck de test (ports 8095 / UDP 30015, fichiers temporaires, sans génération de carte), puis lui
// envoie une fausse télémétrie (paquets UDP du plugin, 20 par seconde) : en ligne, demande, acceptation, trajets le
// long des itinéraires du guidage, arrêts + feux de détresse, incidents, résumé (prix, pourboire, note, net, XP).
//
//   node tools/vtc-sim.js [options]
//     --scenario <nom>       normal (défaut) | presse | partagee | reservation | touriste | longue | malade | destination
//                            | absent | objet | bouchon | carburant | niveau | tout (enchaîne les scénarios principaux)
//     --port <n> --udp <n>   serveur déjà lancé (ROADDECK_PORT / ROADDECK_UDP_PORT) au lieu d'un serveur de test
//     --vitesse <x>          avance x fois plus vite que la vitesse annoncée (défaut 4 ; 1 = temps réel)
//     --exces / --choc       excès de vitesse / choc pendant la course
//     --lent                 conduite lente (client pressé mécontent)
//     --sans-warnings        télémétrie sans canal « feux de détresse » (ancien plugin) : repli arrêt de 5 s
//     --scenes <dossier>     enregistre /ingame/scene.txt et /ingame/phone.txt à chaque étape (aperçus hooktest.exe)
//     --voix-test            voix PC « à blanc » : Piper réel, rien sur les haut-parleurs ; vérifie l'ordre
//                            ouverture -> délai -> fermeture -> bonjour du client -> GPS, et au revoir -> ouverture ->
//                            fermeture -> bilan
//     --voix                 voix et sons sur les haut-parleurs du PC (ROADDECK_PCVOICE=1)
//     --garder               laisse le serveur de test tourner à la fin (Ctrl+C pour quitter)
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
const PORT = +opt('--port', 8095), UDP = +opt('--udp', EXTERNAL ? 30001 : 30015);
const SPEEDUP = Math.max(1, +opt('--vitesse', 4) || 4);
const SCENES = opt('--scenes', null);
const SCEN = opt('--scenario', 'normal');
const VOICE_TEST = has('--voix-test');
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
let srv = null, srvOut = '';
const voiceTrace = [];   // { t, ms, text } : sons et phrases réellement passés au lecteur (voix PC)
const tmp = (n) => path.join(os.tmpdir(), `roaddeck-vtcsim-${process.pid}-${n}`);
function seedFile() {
  // scénario « niveau » : chauffeur à 10 XP du palier Argent, 5 notes de 5 (la catégorie Confort se débloque)
  if (SCEN !== 'niveau' && SCEN !== 'tout') return;
  const { emptyData, ensureWeek } = require('../vtccareer');
  const d = emptyData();
  d.career.xp = 590; d.career.ratings = [5, 5, 5, 5, 5];
  ensureWeek(d, Date.now());
  fs.writeFileSync(tmp('vtc.json'), JSON.stringify(d));
}
function startServer() {
  seedFile();
  const env = {
    ...process.env, ROADDECK_PORT: String(PORT), ROADDECK_UDP_PORT: String(UDP), ROADDECK_HTTPS_PORT: '0', ROADDECK_MAPGEN: '0',
    ROADDECK_PCVOICE: has('--voix') || VOICE_TEST ? '1' : '0', ROADDECK_PCVOICE_DRY: VOICE_TEST ? '1' : '0', ROADDECK_PCVOICE_TRACE: has('--voix') ? '1' : '0',
    ROADDECK_VTC_FAST: '1', ROADDECK_OFFLINE: '1',
    ROADDECK_NAV_FILE: tmp('nav.json'), ROADDECK_SETTINGS_FILE: tmp('settings.json'), ROADDECK_VTC_FILE: tmp('vtc.json'),
  };
  srv = spawn(process.execPath, ['index.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let part = '';
  const keep = (d) => {
    srvOut += d;
    part += d;
    let i;
    while ((i = part.indexOf('\n')) >= 0) {
      const l = part.slice(0, i).trim(); part = part.slice(i + 1);
      const m = /^\[VOIX PC\] lecture (\d+) (\d+) ms : (.*)$/.exec(l);
      if (m) { voiceTrace.push({ t: +m[1], ms: +m[2], text: m[3] }); console.log(`   voix  ${m[3]}`); }
      else if (/\[VTC\]|\[GPS\]|\[CARTE\]|rreur/.test(l)) console.log('   serveur ' + l);
    }
  };
  srv.stdout.on('data', keep); srv.stderr.on('data', keep);
}
function stopServer() {
  if (srv) { try { srv.kill(); } catch {} srv = null; }
  for (const n of ['nav.json', 'settings.json', 'vtc.json', 'vtc.json.tmp']) { try { fs.unlinkSync(tmp(n)); } catch {} }
}
process.on('SIGINT', () => { stopServer(); process.exit(130); });

// ------------------------------------------------------------------ fausse télémétrie
const sock = dgram.createSocket('udp4');
const truck = { x: -797.9, y: 40, z: 508.3, hd: 0.25, v: 0, hz: false, lim: 50, wearCa: 0.021, gameMin: 2 * 1440 + 8 * 60 + 5, n: 0, fuel: 52, pb: false };
const L100 = 9.5;   // consommation simulée de la W124 (L/100 km)
function packet() {
  const p = {
    v: 1, game: 'eut2', n: truck.n++, p: 0, gt: Math.floor(truck.gameMin), rs: 600, ts: 19,
    spd: truck.v, rpm: 800 + truck.v * 90, g: truck.v > 0.5 ? 3 : 0, cc: 0, thr: 0.3, brk: 0, lim: truck.lim / 3.6, nd: 0, nt: 0,
    fuel: truck.fuel, frng: truck.fuel / (L100 / 100), fcon: L100 / 100, fw: 0, adb: 0,
    x: truck.x, y: truck.y, z: truck.z, hd: truck.hd,
    bl: 0, br: 0, bll: 0, brl: 0, lp: 0, lb: 0, hb: 0, bc: 0, pb: truck.pb ? 1 : 0, mb: 0, ret: 0, eng: 1, ele: 1, wt: 85, op: 3, ap: 0, bat: 13.8,
    wear: { en: 0.01, tr: 0.01, ca: truck.wearCa, ch: 0.015, wh: 0.02 }, odo: 241318,
    truck: { brand: 'Mercedes-Benz', name: 'W124', plate: 'SIM-124', fcap: 70, rpmMax: 6000, gf: 4, gr: 1 },
    trl: { con: 0 }, job: { on: 0 },
  };
  if (!has('--sans-warnings')) p.hz = truck.hz ? 1 : 0;
  return p;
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

// ------------------------------------------------------------------ état et conduite
let V = null, navKey = '';
let poller = null;
function startPoll() {
  poller = setInterval(async () => {
    try {
      V = (await get('/api/vtc')).json;
      const n = (await get('/api/nav')).json;
      navKey = n && n.route && n.route.active ? `${n.route.dest && n.route.dest.name}|${Math.round(n.route.length)}|${n.route.v || ''}` : '';
    } catch {}
  }, 300);
}
async function route() {
  const r = await get('/api/nav');
  return r.json && r.json.route && r.json.route.active ? r.json.route : null;
}
const hdOf = (dx, dz) => { let h = Math.atan2(-dx, -dz) / (2 * Math.PI); if (h < 0) h += 1; return h; };
async function brakeToStop(rate = 0.12) { while (truck.v > 0) { await sleep(50); truck.v = Math.max(0, truck.v - rate); } }
// Client malade : arrêt d'urgence (warnings) dès la demande, jusqu'à la fin de l'incident
async function sickStop() {
  log('client malade : arrêt d’urgence');
  await brakeToStop(0.35);
  truck.hz = !has('--sans-warnings');
  for (let k = 0; k < 120; k++) { await sleep(250); const I = V && V.ride && V.ride.incident; if (!I || I.state === 'done') break; }
  truck.hz = false;
  log('reprise de la course');
}
// Suit l'itinéraire actif jusqu'à quelques mètres du bout ; renvoie 'end' ou 'changed' (nouvel itinéraire)
async function drive(rt, o = {}) {
  const pts = rt.pts, cum = rt.cum, L = rt.length;
  const key0 = navKey;
  let s = 0, i = 0, lastT = Date.now(), crashed = false, jammed = false;
  const cruise = o.slow ? 8 : 13.5; // m/s (48 km/h, zone 50)
  while (s < L - 5) {
    await sleep(50);
    const now = Date.now(), dt = (now - lastT) / 1000; lastT = now;
    if (V && V.ride && V.ride.incident && V.ride.incident.type === 'sick' && V.ride.incident.state === 'ask' && !o.ignoreSick) { await sickStop(); lastT = Date.now(); continue; }
    if (navKey && key0 && navKey !== key0 && navKey.split('|')[0] !== key0.split('|')[0]) return 'changed';
    const inSpeed = o.speeding && s > L * 0.35 && s < L * 0.35 + 260;
    let want = inSpeed ? 19.5 : cruise;
    if (o.jam && !jammed && s > L * 0.3) {
      // embouteillage : 2 km/h pendant 28 s (signalé au bout de 20 s en mode rapide)
      jammed = true; log('embouteillage simulé');
      const t0 = Date.now();
      while (Date.now() - t0 < 28000) { await sleep(50); truck.v = Math.max(0.55, truck.v - 0.2); s += truck.v * 0.05; }
      lastT = Date.now();
    }
    want = Math.min(want, Math.sqrt(2 * 1.6 * Math.max(0, L - 5 - s)) + 0.8); // freinage avant l'arrivée
    truck.v += Math.max(-1.6 * dt, Math.min(1.8 * dt, want - truck.v));
    const ds = truck.v * dt * SPEEDUP;
    s = Math.min(L - 5, s + ds);
    truck.fuel = Math.max(1, truck.fuel - (ds / 1000) * (L100 / 100));
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const f = (s - cum[i]) / ((cum[i + 1] - cum[i]) || 1);
    const dx = pts[2 * i + 2] - pts[2 * i], dz = pts[2 * i + 3] - pts[2 * i + 1];
    truck.x = pts[2 * i] + dx * f; truck.z = pts[2 * i + 1] + dz * f; truck.hd = hdOf(dx, dz);
    if (o.crash && !crashed && s > L * 0.6) { crashed = true; truck.wearCa += 0.012; log('choc simulé (usure cabine +1,2 %)'); }
  }
  await brakeToStop();
  return 'end';
}
async function waitFor(fn, ms = 30000, what = 'condition') {
  const t0 = Date.now();
  for (;;) {
    const v = (await get('/api/vtc')).json;
    if (v && fn(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`${what} attendu(e), phase actuelle « ${v && v.phase} »`);
    await sleep(200);
  }
}
let sceneN = 0;
async function scenes(name) {
  if (!SCENES) return;
  const n = String(++sceneN).padStart(2, '0');
  fs.writeFileSync(path.join(SCENES, `${n}_${name}_cabine.txt`), (await get('/ingame/scene.txt?w=1024&h=1012')).text);
  fs.writeFileSync(path.join(SCENES, `${n}_${name}_telephone.txt`), (await get('/ingame/phone.txt?w=512&h=1008')).text);
  fs.writeFileSync(path.join(SCENES, `${n}_${name}_etat.json`), JSON.stringify((await get('/api/vtc')).json, null, 1));
}

// Une course complète : demande forcée (kind, profile, incident…), acceptation, tous les arrêts, résumé
async function ride(name, rq, o = {}) {
  log(`===== scénario ${name}`);
  if (V && V.phase === 'done') await waitFor((v) => v.phase === 'idle', 30000, 'retour en attente');
  let r = await post('/api/vtc/request', rq);
  for (let k = 0; k < 3 && !(r.json && r.json.ok); k++) { log(`demande refusée (${r.json && r.json.error}), nouvel essai`); await sleep(1500); r = await post('/api/vtc/request', rq); }
  if (!r.json || !r.json.ok) throw new Error(`demande impossible : ${r.json && r.json.error}`);
  const of = r.json.offer;
  log(`demande : ${of.kind} ${of.category.label} · ${of.clients.map((c) => `${c.name} [${c.profile.label}]`).join(' + ')} · ${of.stops.map((s) => `${s.type}:${s.name}`).join(' > ')} · ${of.price} €${of.booking ? ' · réservation ' + of.booking.label : ''}${of.surge ? ' · ' + of.surge : ''}`);
  await sleep(1200);
  await scenes(`${name}_demande`);
  const ac = await post('/api/vtc/accept', { id: of.id, source: 'simulateur' });
  if (!ac.json || !ac.json.ok) throw new Error(`acceptation refusée : ${ac.json && ac.json.error}`);
  if (of.kind === 'booking') {
    check(ac.json.booking && ac.json.vtc.bookings.length === 1, `réservation mise de côté pour ${of.booking.label} (heure du jeu)`);
    await scenes(`${name}_reservee`);
    await waitFor((v) => v.phase === 'pickup', 120000, 'départ de la réservation');
    log('départ de la réservation');
  }
  let n = 0, shot = false;
  for (;;) {
    await sleep(400);
    const v = (await get('/api/vtc')).json;
    if (v.phase === 'done' || v.phase === 'idle') break;
    if (!v.ride) break;
    if (++n > 30) throw new Error('trop d’arrêts');
    const next = v.ride.next;
    const rt = await route();
    if (!rt) throw new Error('pas de guidage');
    log(`vers ${next.type} « ${next.name} » (${next.who}) : ${Math.round(rt.length)} m`);
    const half = drive(rt, { speeding: o.speeding && v.ride.step === 'ride', crash: o.crash && v.ride.step === 'ride', slow: o.slow && v.ride.step === 'ride', jam: o.jam && v.ride.step === 'ride' && !o.jammed });
    if (o.jam && v.ride.step === 'ride') o.jammed = true;
    if (!shot && v.ride.step === 'ride') { shot = true; await sleep(Math.min(6000, (rt.length / 13.5 / SPEEDUP) * 450)); await scenes(`${name}_course`); }
    const res = await half;
    if (res === 'changed') { log('itinéraire changé (nouvelle destination)'); await scenes(`${name}_nouvelle_destination`); continue; }
    if (next.type === 'via') { await sleep(800); continue; }
    await sleep(500);
    if (n === 1) await scenes(`${name}_arret`);
    truck.hz = !has('--sans-warnings');
    const before = `${next.type}|${next.name}`;
    await waitFor((x) => x.phase === 'done' || !x.ride || `${x.ride.next.type}|${x.ride.next.name}` !== before || (x.ride.incident && x.ride.incident.type === 'noshow') || x.ride.hint === 'early', 20000, 'arrêt validé');
    let x = (await get('/api/vtc')).json;
    if (x.ride && x.ride.incident && x.ride.incident.type === 'noshow' && x.ride.incident.state === 'waiting') {
      log(`client absent : attente (${x.ride.incident.leftS} s au plus)`);
      await sleep(1500); await scenes(`${name}_absent`);
      x = await waitFor((y) => y.phase === 'done' || !y.ride || y.ride.incident.state !== 'waiting', 60000, 'fin de l’attente');
    }
    if (x.ride && x.ride.hint === 'early') {
      log('en avance pour la réservation : attente à l’arrêt');
      await scenes(`${name}_en_avance`);
      await waitFor((y) => y.phase === 'done' || !y.ride || `${y.ride.next.type}|${y.ride.next.name}` !== before, 120000, 'heure de la réservation');
    }
    truck.hz = false;
  }
  const done = await waitFor((v) => v.phase === 'done', 20000, 'résumé');
  await scenes(`${name}_fin`);
  const l = done.last;
  log(`fin : ${l.cancelled ? `annulée (${l.cancelled}) frais ${l.cancelFee} €` : `${l.fare} € + ${l.tip} € de pourboire${l.bonus ? ` + ${l.bonus} € de bonus` : ''} = ${l.total} € · ${l.stars == null ? '-' : l.stars + '★'} « ${l.comment} »`} · net ${l.net} € (commission ${l.commission} €, carburant ${l.fuelL} L = ${l.fuelCost} €, frais ${l.fees} €) · +${l.xp || 0} XP · incidents ${JSON.stringify(l.incidents)}`);
  return done;
}

// ------------------------------------------------------------------ vérifications de la voix (lecture à blanc)
function checkVoiceOrder() {
  if (!VOICE_TEST) return;
  const T = voiceTrace.map((x) => x.text);
  // portière = fermeture (door.wav, ou la synthèse vtc-door-v*.wav) ; ouverture (door-open.wav) juste avant si présente
  const isClose = (t) => /\[son\] (vtc-door-v\d+|door)(-v\d+)?(-r\d+)?\.wav$/.test(t || '');
  const isOpen = (t) => /\[son\] door-open(-v\d+)?\.wav$/.test(t || '');
  const door = T.map((t, i) => (isClose(t) ? i : -1)).filter((i) => i >= 0);
  const opens = T.filter(isOpen).length;
  check(door.length >= 2, `portière jouée ${door.length} fois (ouverture ${opens} fois)`);
  if (opens) check(door.every((i) => isOpen(T[i - 1])), 'chaque fermeture suit une ouverture (ouverture -> délai -> fermeture)');
  const first = (i) => (isOpen(T[i - 1]) ? i - 1 : i);   // début de la séquence de portière
  // montée : (ouverture,) fermeture puis le client (« Bonjour… »), avant toute consigne du GPS
  const boardI = door.find((i) => /^(Bonjour|Salut|Bonsoir)/.test(T[i + 1] || ''));
  check(boardI != null, `montée : ${boardI != null && isOpen(T[boardI - 1]) ? 'ouverture -> ' : ''}fermeture -> « ${boardI != null ? T[boardI + 1] : '?'} »`);
  if (boardI != null && isOpen(T[boardI - 1])) {
    const pause = voiceTrace[boardI].t - voiceTrace[boardI - 1].t - voiceTrace[boardI - 1].ms;
    const occ = voiceTrace[boardI].t - voiceTrace[boardI - 1].t;
    check(occ >= 1300 && occ < 2600, `montée : la fermeture suit l'ouverture de ${occ} ms (délai de montée compris, ${pause} ms après la fin annoncée)`);
  }
  // descente : le client dit au revoir, puis (ouverture,) fermeture, puis le bilan
  const dropI = door.find((i) => /merci|revoir|nuit|journée|pile|impeccable|parfait|génial|bon,|je vais|trajet|super/i.test(T[first(i) - 1] || '') && /Course terminée/.test(T[i + 1] || ''));
  check(dropI != null, `descente : « ${dropI != null ? T[first(dropI) - 1] : '?'} » -> ${dropI != null && isOpen(T[dropI - 1]) ? 'ouverture -> ' : ''}fermeture -> « ${dropI != null ? T[dropI + 1].slice(0, 40) : '?'}… »`);
  // pas de chevauchement : chaque lecture commence après la fin de la précédente
  // aucun son de portière ni réplique de client coupé (une consigne urgente du GPS peut couper la sonnerie ou une
  // pré-annonce du GPS : c'est voulu, la lecture précédente s'arrête net)
  const prot = new Set();
  for (const i of door) { prot.add(i); if (isOpen(T[i - 1])) prot.add(i - 1); if (/^(Bonjour|Salut|Bonsoir)/.test(T[i + 1] || '')) prot.add(i + 1); const j = first(i); if (j > 0 && !/^(Dans|Tournez|Course|Vous|Destination|Prenez|Restez|Au |Serrez|Continuez)/.test(T[j - 1])) prot.add(j - 1); }
  const over = [];
  for (let i = 1; i < voiceTrace.length; i++) if (prot.has(i - 1) && voiceTrace[i].t < voiceTrace[i - 1].t + voiceTrace[i - 1].ms - 30) over.push(`« ${voiceTrace[i - 1].text.slice(0, 30)} » (${voiceTrace[i - 1].ms} ms) / « ${voiceTrace[i].text.slice(0, 30)} » ${voiceTrace[i].t - voiceTrace[i - 1].t} ms après`);
  check(over.length === 0, `portière et répliques du client jamais coupées (${voiceTrace.length} lectures)${over.length ? ' : ' + over.slice(0, 3).join(' ; ') : ''}`);
  if (boardI != null) {
    const gap = voiceTrace[boardI + 1].t - (voiceTrace[boardI].t + voiceTrace[boardI].ms);
    check(gap < 1500, `enchaînement portière -> bonjour fluide (${gap} ms de blanc)`);
  }
}

// ------------------------------------------------------------------ scénarios
const SCENARIOS = {
  normal: () => ride('normale', { kind: 'normal', profile: 'classique', incident: 'none' }, { speeding: has('--exces'), crash: has('--choc') }),
  presse: async () => {
    const d = await ride('presse', { kind: 'normal', profile: 'presse', incident: 'none' }, { slow: has('--lent') });
    const c = d.last.clients[0];
    check(c && c.profile === 'presse' && d.last.detail && d.last.detail.adj.some((a) => /pressé/.test(a.label)), `client pressé : ${d.last.detail && d.last.detail.adj.map((a) => `${a.label} ${a.pct > 0 ? '+' : ''}${a.pct} %`).join(', ')} (rapport ${c && c.ratio})`);
  },
  partagee: async () => {
    const d = await ride('partagee', { kind: 'shared', incident: 'none' });
    check(d.last.kind === 'shared' && d.last.clients.length === 2 && d.last.clients.every((c) => c.stars >= 1), `course partagée : ${d.last.clients.map((c) => `${c.name} ${c.fare} € ${c.stars}★`).join(' + ')}`);
  },
  reservation: async () => {
    const d = await ride('reservation', { kind: 'booking', incident: 'none' });
    check(d.last.kind === 'booking' && ['ontime', 'slight', 'late'].includes(d.last.punctual), `réservation ${d.last.booking} : ponctualité « ${d.last.punctual} »`);
  },
  touriste: async () => {
    const d = await ride('touriste', { kind: 'normal', profile: 'touriste', incident: 'none' });
    check(d.last.via && d.last.profile === 'touriste', `touriste : détour par ${d.last.via}`);
  },
  longue: async () => {
    const d = await ride('longue', { kind: 'long', incident: 'none' });
    check(d.last.kind === 'long' && d.last.km > 8, `longue course : ${d.last.km} km vers ${d.last.dest}`);
  },
  malade: async () => {
    const d = await ride('malade', { kind: 'normal', profile: 'classique', incident: 'sick' });
    check(d.last.incidents.includes('sick') && d.last.sickQuick, `client malade : arrêt rapide récompensé (${d.last.detail && d.last.detail.adj.map((a) => a.label).join(', ')})`);
  },
  destination: async () => {
    const d = await ride('destination', { kind: 'normal', profile: 'classique', incident: 'reroute' });
    check(d.last.incidents.includes('reroute'), `changement de destination : déposé à ${d.last.dest}, ${d.last.fare} €`);
  },
  absent: async () => {
    const d = await ride('absent', { kind: 'normal', profile: 'classique', incident: 'noshow', noshowArrive: false });
    check(d.last.cancelled === 'noshow' && d.last.cancelFee > 0, `client absent : frais d'annulation ${d.last.cancelFee} € (net ${d.last.net} €)`);
  },
  objet: async () => {
    const d = await ride('objet', { kind: 'normal', profile: 'classique', incident: 'lost' });
    check(d.last.incidents.includes('lost'), 'objet oublié signalé après la dépose');
    const rq = await waitFor((v) => v.phase === 'request' && v.offer && v.offer.kind === 'return', 40000, 'course retour proposée');
    log(`course retour : ${rq.offer.lost.item}, ${rq.offer.stops[0].name}, ${rq.offer.price} €`);
    await scenes('objet_retour_demande');
    await post('/api/vtc/accept', { id: rq.offer.id });
    const rt = await route();
    await drive(rt);
    await sleep(500);
    truck.hz = true;
    const fin = await waitFor((v) => v.phase === 'done', 20000, 'objet rendu');
    truck.hz = false;
    await scenes('objet_retour_fin');
    check(fin.last.kind === 'return' && fin.last.total > 0, `objet rendu : ${fin.last.total} €`);
  },
  bouchon: async () => {
    const d = await ride('bouchon', { kind: 'normal', profile: 'presse', incident: 'none' }, { jam: true });
    check(d.last.incidents.includes('jam'), 'embouteillage signalé et itinéraire recalculé');
  },
  carburant: async () => {
    const f0 = truck.fuel;
    const d = await ride('carburant', { kind: 'normal', profile: 'classique', incident: 'none' });
    const exp = d.last.kmDriven * L100 / 100;
    check(!d.last.fuelEst && Math.abs(d.last.fuelL - exp) < Math.max(0.15, exp * 0.25), `carburant lu dans la télémétrie : ${d.last.fuelL} L pour ${d.last.kmDriven} km (attendu ~${exp.toFixed(2)} L, réservoir ${f0.toFixed(1)} -> ${truck.fuel.toFixed(1)} L)`);
    const net = Math.round((d.last.total - d.last.commission - d.last.fuelCost - d.last.fees) * 100) / 100;
    check(Math.abs(net - d.last.net) < 0.02 && d.last.commission > 0, `net = total - commission - carburant - frais : ${d.last.net} €`);
  },
  niveau: async () => {
    const d = await ride('niveau', { kind: 'normal', profile: 'classique', incident: 'none' });
    check(d.last.levelUp && d.last.levelUp.tier === 'Argent', `montée de palier : ${JSON.stringify(d.last.levelUp)} ; débloqué : ${d.last.unlocked}`);
    check(d.career.tier === 'argent' && d.career.categories.find((c) => c.id === 'confort').unlocked, 'catégorie Confort débloquée');
  },
};
const ORDER = SCEN === 'tout' ? ['niveau', 'presse', 'partagee', 'reservation', 'carburant', 'malade', 'destination', 'absent', 'touriste', 'bouchon', 'objet'] : [SCEN];

(async () => {
  try {
    if (!EXTERNAL) { log(`serveur de test sur le port ${PORT} (UDP ${UDP})${VOICE_TEST ? ', voix PC à blanc' : ''}`); startServer(); }
    let up = false;
    for (let k = 0; k < 80 && !up; k++) { try { up = (await get('/api/info')).status === 200; } catch {} if (!up) await sleep(500); }
    if (!up) throw new Error(`serveur injoignable sur le port ${PORT}`);
    startTelemetry();
    for (let k = 0; ; k++) {
      const i = (await get('/api/info')).json;
      if (i.mode === 'live' && i.gps && i.gps.ready) break;
      if (k > 120) throw new Error(`le serveur ne passe pas En direct ou n'a pas de graphe (${i.mode}, gps ${i.gps && i.gps.ready})`);
      await sleep(250);
    }
    log('serveur En direct, graphe routier prêt');
    startPoll();
    await post('/api/vtc/online', { on: true });
    await scenes('en_ligne');
    for (const s of ORDER) {
      if (!SCENARIOS[s]) throw new Error(`scénario inconnu : ${s}`);
      await SCENARIOS[s]();
    }
    await sleep(1500);
    if (VOICE_TEST) {   // laisse la file de la voix PC se vider (au revoir, portière, bilan)
      const t0 = Date.now();
      let n = -1, quiet = Date.now();
      while (Date.now() - t0 < 45000) {
        if (voiceTrace.length !== n) { n = voiceTrace.length; quiet = Date.now(); }
        else if (Date.now() - quiet > 6000) break;
        await sleep(250);
      }
    }
    checkVoiceOrder();
    const v = (await get('/api/vtc')).json;
    log(`bilan : ${v.today.rides} course(s), brut ${v.today.earnings} €, net ${v.today.net} €, ${v.career.xp} XP (${v.career.tierLabel} niveau ${v.career.level}), note ${v.career.rating}, badges ${v.career.badges.filter((b) => b.at).map((b) => b.label).join(', ')}`);
  } catch (e) {
    fails++;
    log(`ECHEC : ${e.message}`);
    if (srvOut) console.log(srvOut.split('\n').slice(-25).join('\n'));
  }
  if (has('--garder') && srv) {
    log(`serveur de test laissé en marche : http://127.0.0.1:${PORT}/#vtc (Ctrl+C pour quitter)`);
    return;
  }
  clearInterval(timer); clearInterval(poller);
  sock.close();
  stopServer();
  console.log(fails ? `\n${fails} ECHEC(S)` : '\nSimulation VTC : tout est OK');
  process.exit(fails ? 1 : 0);
})();
