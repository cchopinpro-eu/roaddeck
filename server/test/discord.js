'use strict';
// Statut Discord (server/discord.js) contre un FAUX Discord : serveur de tube nommé (Windows) ou de socket Unix qui
// parle le protocole IPC (en-tête 8 octets LE op + longueur, puis JSON).
// Vérifie : trames, handshake { v: 1, client_id }, READY, SET_ACTIVITY avec nonce, textes de l'activité,
// limite de 15 s entre deux mises à jour, PING -> PONG, essai des tubes 0 à 9, réessai discret, CLOSE (ID refusé).
// Usage : node test/discord.js
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { DiscordPresence, encode, decode, describe, OP } = require('../discord');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await sleep(20); } return f(); };

const BASE = process.platform === 'win32' ? `\\\\?\\pipe\\roaddeck-test-ipc-${process.pid}-` : path.join(os.tmpdir(), `roaddeck-test-ipc-${process.pid}-`);
const ID = '123456789012345678';

// faux Discord sur l'index i ; mode : 'ok' (READY), 'refuse' (CLOSE)
function fakeDiscord(i, mode = 'ok') {
  const st = { frames: [], sockets: [], handshake: null };
  if (process.platform !== 'win32') { try { fs.unlinkSync(BASE + i); } catch {} }
  const srv = net.createServer((s) => {
    st.sockets.push(s);
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const r = decode(buf);
      buf = r.rest;
      for (const f of r.frames) {
        st.frames.push(f);
        if (f.op === OP.HANDSHAKE) {
          st.handshake = f.data;
          if (mode === 'refuse') s.write(encode(OP.CLOSE, { code: 4000, message: 'Invalid Client ID' }));
          else s.write(encode(OP.FRAME, { cmd: 'DISPATCH', evt: 'READY', data: { v: 1, user: { id: '1', username: 'test' } } }));
        } else if (f.op === OP.FRAME && f.data && f.data.cmd === 'SET_ACTIVITY') {
          s.write(encode(OP.FRAME, { cmd: 'SET_ACTIVITY', nonce: f.data.nonce, data: f.data.args.activity }));
        }
      }
    });
    s.on('error', () => {});
  });
  st.srv = srv;
  st.close = () => new Promise((r) => { for (const s of st.sockets) s.destroy(); srv.close(() => r()); });
  return new Promise((r) => srv.listen(BASE + i, () => r(st)));
}

(async () => {
  // ---------------------------------------------------------------- trames
  const fr = encode(1, { a: 'é' });
  ok(fr.readUInt32LE(0) === 1 && fr.readUInt32LE(4) === fr.length - 8 && JSON.parse(fr.slice(8)).a === 'é', 'trame : en-tête LE (op, longueur) + JSON UTF-8');
  const two = Buffer.concat([encode(3, { x: 1 }), encode(1, { y: 2 }).slice(0, 10)]);
  const d = decode(two);
  ok(d.frames.length === 1 && d.frames[0].op === 3 && d.rest.length === 10, 'décodage : trame partielle gardée pour la suite');

  // ---------------------------------------------------------------- textes
  const st = (o = {}) => ({ mode: 'live', speedKmh: 87, paused: false, job: { active: false }, pos: { x: 0, z: 0 }, ...o });
  let a = describe({ state: st(), vtc: { phase: 'ride', on: true, ride: { id: 'r1', clients: [{ price: 9.4 }, { price: 3 }] } }, dest: '', city: 'Paris', road: '' });
  ok(a.details === 'En course VTC — 12,40 €' && a.state === 'Paris · 87 km/h', `course VTC : « ${a.details} » / « ${a.state} »`);
  a = describe({ state: st({ job: { active: true, dstCity: 'Paris' } }), vtc: null, dest: '', city: '', road: '' });
  ok(a.details === 'Livraison vers Paris' && a.state === '87 km/h', `livraison : « ${a.details} » / « ${a.state} »`);
  a = describe({ state: st(), vtc: null, dest: '', city: '', road: 'l’A86' });
  ok(a.details === 'Roule sur l’A86', `route : « ${a.details} »`);
  a = describe({ state: st({ speedKmh: 0 }), vtc: null, dest: '', city: 'Créteil', road: '' });
  ok(a.details === 'À l’arrêt' && a.state === 'Créteil', `à l’arrêt : « ${a.details} » / « ${a.state} »`);
  a = describe({ state: st({ paused: true }), vtc: null, dest: '', city: '', road: '' });
  ok(a.state === 'Jeu en pause', 'jeu en pause');

  // ---------------------------------------------------------------- connexion (faux Discord sur l'index 1 : l'index 0 est essayé d'abord)
  const fake = await fakeDiscord(1);
  const logs = [];
  let state = st();
  let vtc = { phase: 'ride', on: true, ride: { id: 'r1', clients: [{ price: 12.4 }] } };
  const dp = new DiscordPresence({
    pipeBase: BASE, clientId: () => ID, enabled: () => true, state: () => state, vtc: () => vtc,
    guidance: null, router: null, log: (t) => logs.push(t), tickMs: 60000, retryMs: 400,
  });
  dp.tick();
  ok(await until(() => dp.ready), 'connexion au tube discord-ipc-1 (après échec sur 0), READY reçu');
  ok(fake.handshake && fake.handshake.v === 1 && fake.handshake.client_id === ID, 'handshake op 0 { v: 1, client_id }');
  await until(() => fake.frames.some((f) => f.op === OP.FRAME));
  const set1 = fake.frames.find((f) => f.op === OP.FRAME);
  ok(set1 && set1.data.cmd === 'SET_ACTIVITY' && typeof set1.data.nonce === 'string' && set1.data.nonce.length > 8 && set1.data.args.pid === process.pid, 'op 1 SET_ACTIVITY avec nonce et pid');
  const act = set1 && set1.data.args.activity;
  ok(act && act.details === 'En course VTC — 12,40 €' && act.state === '87 km/h' && act.timestamps && act.timestamps.start > 0, `activité : « ${act && act.details} », « ${act && act.state} », début ${act && act.timestamps.start}`);

  // au plus une mise à jour toutes les 15 s
  const n1 = fake.frames.filter((f) => f.op === OP.FRAME).length;
  state = st({ speedKmh: 50 });
  const t0 = Date.now();
  dp.tick(t0 + 5000);
  await sleep(150);
  ok(fake.frames.filter((f) => f.op === OP.FRAME).length === n1, 'changement 5 s après : pas d’envoi (limite de 15 s)');
  dp.tick(t0 + 16000);
  await until(() => fake.frames.filter((f) => f.op === OP.FRAME).length === n1 + 1, 1000);
  const last = fake.frames.filter((f) => f.op === OP.FRAME).pop();
  ok(last && last.data.args.activity.state === '50 km/h', 'après 15 s : activité mise à jour');
  dp.tick(t0 + 40000);
  await sleep(150);
  ok(fake.frames.filter((f) => f.op === OP.FRAME).length === n1 + 1, 'rien de changé : pas de renvoi');
  // l'horodatage de début reste celui de la course
  ok(last.data.args.activity.timestamps.start === act.timestamps.start, 'horodatage de début conservé pendant la course');

  // PING -> PONG
  fake.sockets[fake.sockets.length - 1].write(encode(OP.PING, { n: 7 }));
  ok(await until(() => fake.frames.some((f) => f.op === OP.PONG && f.data && f.data.n === 7)), 'PING -> PONG');

  // mode démo : activité effacée
  state = st({ mode: 'demo' });
  dp.tick(t0 + 60000);
  ok(await until(() => { const f = fake.frames.filter((x) => x.op === OP.FRAME).pop(); return f && f.data.args.activity === null; }), 'plus de jeu en direct : activité effacée (null)');

  // pack coupé : activité effacée et déconnexion
  state = st();
  dp.tick(t0 + 80000);
  ok(await until(() => { const f = fake.frames.filter((x) => x.op === OP.FRAME).pop(); return f && f.data.args.activity; }), 'retour en direct : activité renvoyée');
  dp.o.enabled = () => false;
  dp.tick();
  ok(!dp.sock && dp.status().state === 'off', 'pack coupé : déconnecté');
  ok(await until(() => { const f = fake.frames.filter((x) => x.op === OP.FRAME).pop(); return f && f.data.args.activity === null; }), 'pack coupé : activité effacée avant la fermeture');

  // Discord fermé : réessai discret
  await fake.close();
  const logs2 = [];
  const dp2 = new DiscordPresence({ pipeBase: BASE, clientId: () => ID, enabled: () => true, state: () => state, log: (t) => logs2.push(t), tickMs: 60000, retryMs: 300 });
  dp2.tick();
  await until(() => logs2.length > 0);
  for (let i = 0; i < 4; i++) { await sleep(350); dp2.tick(); }
  await sleep(200);
  ok(logs2.length === 1 && /non détecté/.test(logs2[0]) && /30 s/.test(logs2[0]), `Discord absent : une seule ligne au journal (${logs2.length})`);
  ok(dp2.status().state === 'waiting', 'Discord absent : état « waiting »');
  // Discord arrive : connexion au réessai suivant
  const fake2 = await fakeDiscord(0);
  await sleep(350); dp2.tick();
  ok(await until(() => dp2.ready), 'Discord lancé plus tard : connexion au réessai suivant');
  dp2.stop();
  await fake2.close();

  // ID refusé par Discord (CLOSE)
  const fake3 = await fakeDiscord(0, 'refuse');
  const logs3 = [];
  const dp3 = new DiscordPresence({ pipeBase: BASE, clientId: () => '999999999999999999', enabled: () => true, state: () => state, log: (t) => logs3.push(t), tickMs: 60000, retryMs: 60000 });
  dp3.tick();
  ok(await until(() => logs3.some((l) => /refusé/.test(l))), 'op 2 CLOSE : erreur signalée une fois');
  ok(!dp3.ready && /Invalid Client ID/.test(dp3.status().error || ''), 'op 2 CLOSE : raison dans le statut');
  dp3.stop();
  await fake3.close();
  dp.stop();

  console.log(fails ? `\n${fails} échec(s)` : '\nStatut Discord : tout est bon.');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('ECHEC exception', e); process.exit(1); });
