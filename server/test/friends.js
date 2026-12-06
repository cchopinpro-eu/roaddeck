'use strict';
// Pack « amis » (server/friends.js) : deux installations RoadDeck dans le même convoi, contre une API locale
// (leaderboard-api lancée dans ce processus, base en mémoire). Lancer : node test/friends.js
const assert = require('assert');
const path = require('path');

const API_DIR = path.join(__dirname, '..', '..', 'leaderboard-api');
let createApp, config;
try { ({ createApp, config } = require(path.join(API_DIR, 'src', 'app'))); } catch (e) {
  console.log(`IGNORÉ : leaderboard-api indisponible (${e.message})`);
  process.exit(0);
}

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`ECHEC ${name}\n     ${e.stack}`); }
}

(async () => {
  const app = createApp(config({ LB_DB: ':memory:', LB_QUIET: '1', LB_PEPPER: 't' }));
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  process.env.ROADDECK_FRIENDS_API = `http://127.0.0.1:${app.server.address().port}`;
  // packs : « amis » actif (si server/modules.js est là ; sinon friends.js le considère actif)
  try { require('../modules').init({ settings: () => ({ modules: { amis: true } }), save() {}, broadcast() {}, log() {} }); } catch {}

  // deux installations = deux exemplaires du module, chacun avec ses réglages et son camion
  const FILE = require.resolve('../friends');
  function instance(name, truck) {
    delete require.cache[FILE];
    const mod = require('../friends');
    const settings = {};
    const sent = [];
    const live = { on: true };
    mod.init({
      settings: () => settings, save() {}, log() {},
      broadcast: (s) => sent.push(JSON.parse(s)),
      state: () => ({ live: live.on, world: truck.world, s: { pos: { x: truck.x, z: truck.z, hd: truck.hd }, speedKmh: truck.v, job: truck.job || {} } }),
    });
    mod.stop(); // pas de minuterie : les cycles sont lancés à la main
    return { mod, settings, sent, truck, live, name };
  }
  const tick = async (i) => { i.mod._st.nextAt = 0; await i.mod.tick(); };
  const post = (i, body) => new Promise((resolve) => {
    const req = { method: 'POST', on(ev, f) { if (ev === 'data') setImmediate(() => f(Buffer.from(JSON.stringify(body)))); if (ev === 'end') setImmediate(() => setImmediate(f)); } };
    const res = { writeHead(s) { this.status = s; }, end(b) { resolve({ ...JSON.parse(b), http: this.status }); } };
    assert.ok(i.mod.handle('/api/friends', req, res));
  });

  const A = instance('A', { world: 'europe', x: 1000, z: 2000, hd: 0.25, v: 80, job: { active: true, cargo: 'Pommes', dstCity: 'Lyon' } });
  const B = instance('B', { world: 'europe', x: 1300, z: 2400, hd: 0, v: 50 });
  let code;

  await check('créer sans pseudo : refusé', async () => {
    const r = await post(A, { action: 'create' });
    assert.equal(r.http, 400);
    assert.match(r.error, /pseudo/i);
  });
  await check('pseudo invalide refusé, pseudo valide gardé', async () => {
    assert.equal((await post(A, { pseudo: 'x' })).http, 400);
    const r = await post(A, { pseudo: '  Alice  ' });
    assert.equal(r.http, 200);
    assert.equal(A.settings.friends.pseudo, 'Alice');
  });
  await check('A crée un convoi', async () => {
    const r = await post(A, { action: 'create' });
    assert.equal(r.http, 200, r.error);
    assert.match(r.code, /^[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}$/);
    code = r.code;
    assert.equal(A.settings.friends.code, code);
  });
  await check('code mal formé refusé', async () => {
    assert.equal((await post(B, { action: 'join', code: 'ABC', pseudo: 'Bruno' })).http, 400);
  });
  await check('B rejoint (code en minuscules)', async () => {
    const r = await post(B, { action: 'join', code: code.toLowerCase().replace('-', ' ') });
    assert.equal(r.http, 200, r.error);
    assert.equal(B.settings.friends.code, code);
  });
  await check('chacun voit l\'autre, sans se voir lui-même', async () => {
    await tick(A); await tick(B); await tick(A);
    const va = A.mod.view(), vb = B.mod.view();
    assert.equal(va.status, 'ok', va.error);
    assert.equal(va.list.length, 1);
    assert.equal(va.list[0].pseudo, 'Bruno');
    assert.equal(va.list[0].here, true);
    assert.equal(va.list[0].dist, 500);
    assert.equal(vb.list.length, 1);
    const alice = vb.list[0];
    assert.equal(alice.pseudo, 'Alice');
    assert.equal(alice.heading, 270, 'cap du jeu 0,25 tour (vers l\'ouest) -> 270°');
    assert.equal(alice.speed, 80);
    assert.equal(alice.job, 'Pommes → Lyon');
    assert.match(A.settings.friends.id, /^[a-f0-9]{32}$/);
    assert.ok(!JSON.stringify(vb).includes(A.settings.friends.id), 'installId jamais relayé');
  });
  await check('diffusion WebSocket { type: friends, list }', async () => {
    const last = B.sent[B.sent.length - 1];
    assert.equal(last.type, 'friends');
    assert.equal(last.t, 'friends');
    assert.equal(last.list[0].pseudo, 'Alice');
  });
  await check('autre carte : « here » faux, pas de distance', async () => {
    B.truck.world = 'idf';
    await tick(B); await tick(A);
    const bro = A.mod.view().list[0];
    assert.equal(bro.world, 'idf');
    assert.equal(bro.here, false);
    assert.equal(bro.dist, null);
    B.truck.world = 'europe';
  });
  await check('mode démo : position non envoyée, liste lue quand même', async () => {
    A.live.on = false;
    A.truck.x = 99999;
    await tick(A); await tick(B);
    assert.equal(B.mod.view().list[0].x, 1000, 'position démo jamais envoyée');
    assert.equal(A.mod.view().list.length, 1);
    A.live.on = true;
    A.truck.x = 1000;
  });
  await check('B quitte : A ne le voit plus', async () => {
    const r = await post(B, { action: 'leave' });
    assert.equal(r.http, 200);
    assert.equal(B.settings.friends.code, undefined);
    await new Promise((res) => setTimeout(res, 150)); // DELETE envoyé en arrière-plan
    await tick(A);
    assert.equal(A.mod.view().list.length, 0);
    assert.equal(A.mod.view().status, 'waiting');
    await tick(B);
    assert.equal(B.mod.view().status, 'idle');
  });
  await check('API injoignable : état « offline », pas de plantage', async () => {
    await new Promise((r) => app.close().then(r));
    await tick(A);
    assert.equal(A.mod.view().status, 'offline');
  });

  console.log(failed ? `\n${failed} échec(s)` : '\nPack amis : tout passe.');
  process.exit(failed ? 1 : 0);
})();
