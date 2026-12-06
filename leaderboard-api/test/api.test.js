'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createApp, config } = require('../src/app');
const { listen } = require('./helpers');

const SITE = 'https://roaddeck.digi-nord.eu';
let clock = Date.parse('2026-12-06T15:00:00Z');

function start(env = {}, rules) {
  const cfg = config({ LB_DB: ':memory:', LB_QUIET: '1', LB_CACHE_MS: '0', LB_PEPPER: 'test', ...env });
  const app = createApp(cfg, { now: () => clock, rules: { ipPostBurst: { max: 100, windowMs: 60e3 }, ...rules } });
  return listen(app.server).then((base) => ({ app, base }));
}

const id = () => crypto.randomBytes(16).toString('hex');
const score = (over = {}) => ({
  installId: id(), pseudo: 'Routier_59', day: '2026-12-06', net: 182.4, rides: 8, rating: 4.75, km: 61.3, minutes: 190, version: '1.2.0', ...over,
});
const post = (base, body, headers = {}) => fetch(`${base}/v1/scores`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('santé', async () => {
  const { app, base } = await start();
  const r = await fetch(`${base}/health`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  await app.close();
});

test('envoi, mise à jour, classement (une journée par joueur, sans identifiant)', async () => {
  const { app, base } = await start();
  const a = score({ pseudo: 'Alice', net: 100, rides: 5, km: 40, minutes: 120 });
  let r = await post(base, a);
  assert.equal(r.status, 201);
  // la journée grandit : mise à jour
  r = await post(base, { ...a, net: 150, rides: 7, km: 55, minutes: 170 });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).result, 'updated');
  // envoi en retard (file hors ligne) : n'écrase pas
  r = await post(base, a);
  assert.equal((await r.json()).result, 'kept');
  // une autre journée d'Alice, moins bonne, dans la semaine
  await post(base, { ...a, day: '2026-12-04', net: 80, rides: 4, km: 30, minutes: 100 });
  await post(base, score({ pseudo: 'Bruno', net: 210, rides: 9, km: 70, minutes: 220 }));
  await post(base, score({ pseudo: 'Chloé', net: 90, day: '2026-12-02', rides: 4, km: 30, minutes: 100 }));

  r = await fetch(`${base}/v1/leaderboard?period=day`);
  let j = await r.json();
  assert.deepEqual(j.entries.map((e) => [e.rank, e.pseudo, e.net]), [[1, 'Bruno', 210], [2, 'Alice', 150]]);
  assert.equal(JSON.stringify(j).includes('install'), false, 'aucun identifiant d\'installation dans la réponse');

  j = await (await fetch(`${base}/v1/leaderboard?period=week`)).json();
  assert.deepEqual(j.entries.map((e) => e.pseudo), ['Bruno', 'Alice', 'Chloé']);
  assert.equal(j.entries.filter((e) => e.pseudo === 'Alice').length, 1);

  // changement de pseudo : s'applique à toutes les journées de l'installation
  await post(base, { ...a, pseudo: 'Alice_W124', net: 151, rides: 7, km: 55, minutes: 170 });
  j = await (await fetch(`${base}/v1/leaderboard?period=all&limit=2`)).json();
  assert.deepEqual(j.entries.map((e) => e.pseudo), ['Bruno', 'Alice_W124']);
  await app.close();
});

test('validation et formats refusés', async () => {
  const { app, base } = await start();
  assert.equal((await post(base, '{pas du json')).status, 400);
  assert.equal((await post(base, score({ pseudo: 'connard' }))).status, 422);
  assert.equal((await post(base, score({ net: 5000, rides: 2, km: 10, minutes: 30 }))).status, 422);
  assert.equal((await post(base, score({ hack: true }))).status, 400);
  let r = await fetch(`${base}/v1/scores`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(score()) });
  assert.equal(r.status, 415);
  r = await post(base, JSON.stringify({ ...score(), version: '1.0.0', pad: 'x'.repeat(4000) }));
  assert.equal(r.status, 413);
  assert.equal((await fetch(`${base}/v1/scores`)).status, 405);
  assert.equal((await fetch(`${base}/v1/leaderboard?period=month`)).status, 400);
  assert.equal((await fetch(`${base}/v1/leaderboard?limit=500`)).status, 400);
  assert.equal((await fetch(`${base}/nimporte`)).status, 404);
  await app.close();
});

test('CORS limité au site', async () => {
  const { app, base } = await start();
  let r = await fetch(`${base}/v1/leaderboard`, { headers: { Origin: SITE } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), SITE);
  r = await fetch(`${base}/v1/leaderboard`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  r = await fetch(`${base}/v1/leaderboard`, { method: 'OPTIONS', headers: { Origin: SITE, 'Access-Control-Request-Method': 'GET' } });
  assert.equal(r.status, 204);
  assert.match(r.headers.get('access-control-allow-methods'), /GET/);
  // un navigateur (même le site) ne peut pas envoyer de score
  r = await post(base, score(), { Origin: SITE });
  assert.equal(r.status, 403);
  await app.close();
});

test('limites de taux par IP et par installation', async () => {
  const { app, base } = await start({}, { ipPostBurst: { max: 100, windowMs: 60e3 }, ipPost: { max: 100, windowMs: 3600e3 }, installHour: { max: 3, windowMs: 3600e3 } });
  const s = score();
  for (let i = 0; i < 3; i++) assert.notEqual((await post(base, { ...s, net: 100 + i })).status, 429);
  const r = await post(base, { ...s, net: 110 });
  assert.equal(r.status, 429);
  assert.ok(+r.headers.get('retry-after') > 0);
  assert.notEqual((await post(base, score())).status, 429, 'une autre installation passe');
  clock += 3600e3 + 1000;
  assert.notEqual((await post(base, { ...s, net: 111 })).status, 429, 'la fenêtre se libère');
  clock -= 3600e3 + 1000;
  await app.close();

  const b = await start({}, { ipPostBurst: { max: 2, windowMs: 60e3 } });
  assert.equal((await post(b.base, score())).status, 201);
  assert.equal((await post(b.base, score())).status, 201);
  assert.equal((await post(b.base, score())).status, 429);
  await b.app.close();
});

test('IP du client derrière Cloudflare', async () => {
  const { app, base } = await start({ LB_TRUST_PROXY: 'cloudflare' }, { ipPostBurst: { max: 1, windowMs: 60e3 } });
  assert.equal((await post(base, score(), { 'CF-Connecting-IP': '203.0.113.1' })).status, 201);
  assert.equal((await post(base, score(), { 'CF-Connecting-IP': '203.0.113.2' })).status, 201);
  assert.equal((await post(base, score(), { 'CF-Connecting-IP': '203.0.113.1' })).status, 429);
  await app.close();
});

test('modération : pseudo masqué puis installation écartée', async () => {
  const { app, base } = await start();
  const s = score({ pseudo: 'Tricheur' });
  await post(base, s);
  await post(base, score({ pseudo: 'Honnete' }));
  assert.equal(app.db.hidePseudo('tricheur'), 1);
  let j = await (await fetch(`${base}/v1/leaderboard?period=day`)).json();
  assert.deepEqual(j.entries.map((e) => e.pseudo), ['Honnete']);
  app.db.banPseudo('Tricheur');
  const r = await post(base, { ...s, pseudo: 'Nouveau', day: '2026-12-05' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).result, 'kept');
  j = await (await fetch(`${base}/v1/leaderboard?period=all`)).json();
  assert.deepEqual(j.entries.map((e) => e.pseudo), ['Honnete']);
  await app.close();
});
