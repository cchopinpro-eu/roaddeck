'use strict';
// Test de fumée : HTTP, WebSocket (mode Démo), puis faux paquets UDP (passage En direct)
// Usage : node test/smoke.js [port]  (le serveur doit tourner)
const http = require('http');
const dgram = require('dgram');
const WebSocket = require('ws');
const PORT = +process.argv[2] || +process.env.ROADDECK_PORT || 8080;
const UDP_PORT = +process.env.ROADDECK_UDP_PORT || 30001;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (p) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: p }, (r) => {
  const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => { const buf = Buffer.concat(c); res({ status: r.statusCode, type: r.headers['content-type'], headers: r.headers, body: buf.toString('utf8'), buf }); });
}).on('error', rej));
const post = (p, body) => new Promise((res, rej) => {
  const data = JSON.stringify(body);
  const rq = http.request({ host: '127.0.0.1', port: PORT, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (r) => {
    const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(c).toString('utf8')); } catch {} res({ status: r.statusCode, json }); });
  });
  rq.on('error', rej); rq.end(data);
});
let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

(async () => {
  for (const p of ['/', '/app.js', '/vtc.js', '/vtc.css', '/announcer.js', '/keepawake.js', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css', '/styles.css', '/manifest.webmanifest', '/icons/icon-192.png', '/connect']) {
    const r = await get(p);
    ok(r.status === 200, `GET ${p} -> ${r.status} (${r.type})`);
  }
  ok((await get('/../server/index.js')).status !== 200, 'traversée de répertoire refusée');
  // RoadDeck VTC : état et scène du téléphone (lecture seule : ne change rien sur un serveur réel)
  const vt = await get('/api/vtc');
  let vj = null;
  try { vj = JSON.parse(vt.body); } catch {}
  ok(vt.status === 200 && vj && vj.t === 'vtc' && typeof vj.phase === 'string' && vj.today && Array.isArray(vj.challenges), `GET /api/vtc -> ${vt.status} (phase ${vj && vj.phase})`);
  const ph = await get('/ingame/phone.txt?w=512&h=1008');
  ok(ph.status === 200 && ph.body.startsWith('RDS1 512 1008') && ph.body.trim().endsWith('E'), `GET /ingame/phone.txt -> ${ph.status}, ${ph.body.length} o`);
  ok((await get('/api/vtc/accept')).status === 405, 'GET /api/vtc/accept refusé (POST attendu)');
  // mises à jour (server/updates.js) : état seulement (lecture, aucune requête vers GitHub)
  const upd = await get('/api/update');
  let uj = null;
  try { uj = JSON.parse(upd.body); } catch {}
  ok(upd.status === 200 && uj && typeof uj.current === 'string' && typeof uj.enabled === 'boolean' && typeof uj.available === 'boolean', `GET /api/update -> ${upd.status} (version ${uj && uj.current}, vérification ${uj && uj.enabled ? 'active' : 'coupée'})`);
  // serveur de test lancé depuis les sources : pas d'installation automatique, le bandeau garde le lien
  ok(uj && uj.install && uj.install.managed === false, `/api/update : installation automatique désactivée depuis les sources (install.managed = ${uj && uj.install && uj.install.managed})`);
  const ins = await post('/api/update/install', {});
  ok(ins.status === 409 && ins.json && ins.json.ok === false, `POST /api/update/install depuis les sources -> ${ins.status} (refusé)`);
  // sons de portière (vrais enregistrements de server/sounds/vtc/) servis à l'appli
  for (const k of ['door-open', 'door']) {
    const w = await get(`/api/vtc/sound/${k}.wav`);
    ok(w.status === 200 && w.type === 'audio/wav' && w.buf.toString('ascii', 0, 4) === 'RIFF', `GET /api/vtc/sound/${k}.wav -> ${w.status}, ${w.buf.length} o`);
  }
  // Carte Île-de-France : proxy + cache (nécessite Internet au premier appel, puis le cache disque)
  if (!process.argv.includes('--sans-carte')) {
    const v = await get('/idfmap/versions.json');
    let ver = null;
    try { ver = JSON.parse(v.body).sort().pop(); } catch {}
    ok(v.status === 200 && !!ver, `/idfmap/versions.json -> ${v.status}, version ${ver}`);
    const ti = await get(`/idfmap/${ver}/TileMapInfo.json`);
    let info = null;
    try { info = JSON.parse(ti.body); } catch {}
    ok(ti.status === 200 && info && Number.isFinite(info.x1), `/idfmap/${ver}/TileMapInfo.json -> ${ti.status}`);
    const t = await get(`/idfmap/${ver}/Tiles/0/0/0.png`);
    ok(t.status === 200 && /png/.test(t.type) && t.buf.readUInt32BE(0) === 0x89504e47, `tuile 0/0/0 -> ${t.status} (${t.type}, ${t.buf.length} o)`);
    ok((await get('/idfmap/../../index.js')).status !== 200 && (await get('/idfmap/0.1.6/Tiles/a/b/c.png')).status === 404, 'routes /idfmap invalides refusées');
  }
  // GPS : graphe chargé, calcul d'itinéraire par l'API
  const nav = JSON.parse((await get('/api/nav')).body);
  // sans carte générée ni graphe en cache (intégration continue, --sans-carte) : tests du GPS ignorés
  const gps = nav.ready === true || !process.argv.includes('--sans-carte');
  if (!gps) console.log(`--    /api/nav : aucun graphe routier (${nav.error || 'carte non générée'}) : tests du GPS ignorés`);
  else {
    ok(nav.ready === true, `/api/nav : graphe routier ${nav.ready ? 'chargé' : 'non chargé (' + nav.error + ')'}`);
    const rt = await post('/api/route', { from: { x: -797.9, z: 508.3, hd: 0.25 }, to: { x: -2900, z: -800 } });
    ok(rt.status === 200 && rt.json.ok && rt.json.length > 4000 && rt.json.maneuvers.length >= 2, `POST /api/route : ${rt.json.length} m, ${rt.json.maneuvers && rt.json.maneuvers.length} manœuvres, ${rt.json.computeMs} ms`);
  }
  ok((await post('/api/route', { to: { x: 'a' } })).status !== 200, 'POST /api/route invalide refusé');
  // Voix RoadDeck (Piper) : seulement si installée sur cette machine
  const tt = Date.now();
  const tr = await get('/api/tts?text=' + encodeURIComponent('Test de la voix RoadDeck.'));
  if (tr.status === 503) console.log('--    /api/tts : Piper non installé (repli sur la voix du navigateur)');
  else {
    ok(tr.status === 200 && /audio\/wav/.test(tr.type) && tr.buf.length > 10000, `/api/tts -> ${tr.status} ${tr.type}, ${tr.buf.length} o en ${Date.now() - tt} ms`);
    // Liste des voix (page voix.html) ; sans changer la voix choisie (réglage partagé avec le serveur réel)
    const vr = await get('/api/voices');
    let vj = {};
    try { vj = JSON.parse(vr.buf.toString('utf8')); } catch {}
    ok(vr.status === 200 && Array.isArray(vj.voices) && vj.voices.some((v) => v.id === vj.current), `/api/voices -> ${vj.voices ? vj.voices.length : 0} voix, active ${vj.current}`);
    ok((await post('/api/voices', { voice: 'inconnue' })).status === 400, 'POST /api/voices voix inconnue refusée (400)');
  }
  // HTTPS (certificat auto-signé)
  const HTTPS_PORT = process.env.ROADDECK_HTTPS_PORT != null ? +process.env.ROADDECK_HTTPS_PORT : 8443;
  if (HTTPS_PORT > 0) {
    const hs = await new Promise((res) => require('https').get({ host: '127.0.0.1', port: HTTPS_PORT, path: '/api/info', rejectUnauthorized: false }, (r) => {
      const cert = r.socket.getPeerCertificate(); r.resume(); r.on('end', () => res({ status: r.statusCode, cert }));
    }).on('error', (e) => res({ status: 0, err: e.message })));
    ok(hs.status === 200, `HTTPS :${HTTPS_PORT}/api/info -> ${hs.status || hs.err} (SAN : ${hs.cert && hs.cert.subjectaltname})`);
  }
  // Vue de l'écran GPS en jeu pilotée par les boutons de la carte (pas sur le serveur réel : réglage partagé)
  if (PORT !== 8080) {
    const v0 = (await post('/api/ingame/view', { reset: true, north: false })).json;
    const zin = (await post('/api/ingame/view', { zoom: 'in' })).json;
    const zin2 = (await post('/api/ingame/view', { zoom: 'in' })).json;
    const zout = (await post('/api/ingame/view', { zoom: 'out' })).json;
    ok(v0 && v0.ok && v0.zoom === null && zin.zoom > 0 && zin2.zoom < zin.zoom && zout.zoom === zin.zoom,
      `POST /api/ingame/view : automatique -> zoom + ${zin.zoom} -> ${zin2.zoom} -> zoom − ${zout.zoom} m/px`);
    const nn = (await post('/api/ingame/view', { north: true })).json;
    const info = JSON.parse((await get('/ingame/info')).body);
    ok(nn.north === true && info.view && info.view.north === true && info.view.zoom === zout.zoom && JSON.parse((await get('/api/ingame')).body).north === true,
      'nord en haut : gardé par le serveur, appliqué à la scène (/ingame/info)');
    const rs = (await post('/api/ingame/view', { reset: true, north: false })).json;
    ok(rs.zoom === null && rs.north === false && (await post('/api/ingame/view', { zoom: 'x' })).status === 400, 'recentrer : zoom automatique ; zoom invalide refusé (400)');
    // HUD vitesse du pare-brise (mod RoadDeck HUD) : affiché par défaut, masqué / réaffiché en direct depuis l'appli
    const hud0 = await get('/ingame/hud.txt');
    const sc0 = await get('/ingame/scene.txt?w=1024&h=1012');
    ok(rs.hud === true && hud0.body === 'RDH1 1\n' && hud0.headers['x-roaddeck-hud'] === '1' && sc0.headers['x-roaddeck-hud'] === '1',
      'HUD pare-brise affiché par défaut (/ingame/hud.txt et en-tête X-RoadDeck-Hud de scene.txt)');
    const hoff = (await post('/api/ingame/view', { hud: false })).json;
    const hud1 = await get('/ingame/hud.txt');
    const sc1 = await get('/ingame/scene.txt?w=1024&h=1012');
    const api1 = JSON.parse((await get('/api/ingame')).body);
    ok(hoff.ok && hoff.hud === false && hud1.body === 'RDH1 0\n' && hud1.headers['x-roaddeck-hud'] === '0' && sc1.headers['x-roaddeck-hud'] === '0' &&
      sc1.body.startsWith('RDS1 ') && api1.hud === false && hoff.north === false && hoff.zoom === null,
      'POST /api/ingame/view {hud:false} : HUD masqué (hud.txt, scene.txt, /api/ingame), vue inchangée');
    const hon = (await post('/api/ingame/view', { hud: true })).json;
    ok(hon.hud === true && (await get('/ingame/hud.txt')).body === 'RDH1 1\n' && (await post('/api/ingame/view', { hud: 'non' })).status === 400,
      'HUD réaffiché ; valeur invalide refusée (400)');
  }
  const st = JSON.parse((await get('/api/state')).body);
  ok(st && st.t === 'state', `/api/state -> mode=${st && st.mode}, vitesse=${st && st.speedKmh.toFixed(1)} km/h`);

  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const msgs = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d)));
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  await sleep(1500);
  const states = msgs.filter((m) => m.t === 'state');
  ok(msgs.some((m) => m.t === 'hello'), 'message hello reçu');
  const hello = msgs.find((m) => m.t === 'hello');
  ok(hello && hello.local === true && hello.pc && typeof hello.pc.on === 'boolean', `hello : page locale = ${hello && hello.local}, voix sur le PC ${hello && hello.pc ? (hello.pc.on ? 'activée' : 'coupée') + (hello.pc.available ? '' : ' (indisponible sur cette instance)') : 'absente'}`);
  if (PORT !== 8080) {
    // HUD pare-brise : diffusé à tous les appareils connectés (le dernier qui appuie gagne)
    ok(hello && hello.ingame && hello.ingame.hud === true, 'hello : HUD pare-brise affiché');
    await post('/api/ingame/view', { hud: false });
    await sleep(200);
    const im = msgs.filter((m) => m.t === 'ingame').pop();
    await post('/api/ingame/view', { hud: true });
    ok(im && im.ingame && im.ingame.hud === false, 'HUD pare-brise masqué : diffusé par WebSocket (t: ingame)');
  }
  const pcv = JSON.parse((await get('/api/pcvoice')).body);
  ok(typeof pcv.on === 'boolean' && Number.isFinite(pcv.volume), `/api/pcvoice : ${pcv.on ? 'activée' : 'coupée'}, volume ${pcv.volume}`);
  ok(msgs.some((m) => m.t === 'trace'), 'trace initiale reçue');
  if (gps) {
    const rmsg = msgs.filter((m) => m.t === 'route').pop();
    ok(rmsg && rmsg.active && rmsg.pts.length > 10, `itinéraire de démonstration reçu : ${rmsg && rmsg.active ? rmsg.length + ' m, ' + rmsg.maneuvers.length + ' manœuvres' : 'aucun'}`);
    ok(msgs.some((m) => m.t === 'state' && m.gd && m.gd.rem > 0), 'état de guidage (gd) présent dans les messages');
  }
  ok(states.length >= 15, `${states.length} états reçus en 1,5 s (~20 Hz attendu)`);
  const demoLast = states[states.length - 1];
  ok(demoLast.mode === 'demo', `mode = ${demoLast.mode} (attendu : demo)`);
  ok(demoLast.speedKmh >= 0 && demoLast.job.active, `démo : ${demoLast.speedKmh.toFixed(1)} km/h, mission ${demoLast.job.srcCity} -> ${demoLast.job.dstCity}`);

  // Faux paquets au format du plugin
  const udp = dgram.createSocket('udp4');
  const pkt = (i) => JSON.stringify({
    v: 1, game: 'eut2', n: i, p: 0, gt: 3000 + i, rs: 400, ts: 19, spd: 25, rpm: 1234, g: 11, cc: 0, thr: 0.4, brk: 0,
    lim: 80 / 3.6, nd: 123456, nt: 5400, fuel: 400, frng: 1200, fcon: 0.33, fw: 0, adb: 50,
    x: -1000 + i * 2, y: 50, z: 2000, hd: 0.25, bl: 1, br: 0, bll: 1, brl: 0, hz: 0, lp: 1, lb: 1, hb: 0, bc: 0, pb: 0, mb: 0, ret: 0,
    eng: 1, ele: 1, wt: 90, op: 50, ap: 130, bat: 27, wear: { en: 0.01, tr: 0.02, ca: 0.03, ch: 0.04, wh: 0.05 }, odo: 12345.6,
    truck: { brand: 'Test', name: 'UDP', plate: '', fcap: 800, rpmMax: 2500, gf: 12, gr: 2 },
    trl: { con: 1, name: 'Remorque test', brand: '', cd: 0, bo: 0, ch: 0, wh: 0 },
    job: { on: 1, sc: 'Calais', sco: 'A', dc: 'Dijon', dco: 'B', cargo: 'Test', mass: 10000, inc: 5000, dl: 4000, km: 600, ld: 1, sp: 0, mkt: '', cd: 0 },
  });
  msgs.length = 0;
  for (let i = 0; i < 30; i++) { udp.send(pkt(i), UDP_PORT, '127.0.0.1'); await sleep(50); }
  await sleep(200);
  const live = msgs.filter((m) => m.t === 'state').pop();
  ok(live && live.mode === 'live', `après UDP : mode = ${live && live.mode} (attendu : live)`);
  ok(live && Math.abs(live.speedKmh - 90) < 0.01 && live.job.dstCity === 'Dijon' && live.limitKmh === 80,
    `valeurs du paquet : ${live && live.speedKmh} km/h, limite ${live && live.limitKmh}, destination ${live && live.job.dstCity}`);
  const info = JSON.parse((await get('/api/info')).body);
  ok(info.livePackets >= 30, `/api/info : ${info.livePackets} paquets UDP reçus, mode ${info.mode}`);

  if (process.argv.includes('--retour')) {
    await sleep(3600);
    const back = msgs.filter((m) => m.t === 'state').pop();
    ok(back.mode === 'demo', `3,5 s sans UDP : mode = ${back.mode} (attendu : demo)`);
  }
  udp.close(); ws.close();
  console.log(fails ? `\n${fails} échec(s)` : '\nTous les tests sont passés.');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
