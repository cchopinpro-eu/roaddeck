'use strict';
// Pack « amis » : convois (src/friends.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createApp, config } = require('../src/app');
const { listen } = require('./helpers');
const { ConvoyStore, checkPos, normCode, randomCode } = require('../src/friends');

let clock = Date.parse('2026-12-06T22:00:00Z');
const id = () => crypto.randomBytes(16).toString('hex');
const pos = (o = {}) => ({ installId: id(), pseudo: 'Routier_59', world: 'europe', x: 1234.56, z: -4321.04, heading: 90, speed: 72.4, ...o });

function start(opts = {}) {
  const cfg = config({ LB_DB: ':memory:', LB_QUIET: '1', LB_PEPPER: 't', LB_TRUST_PROXY: 'cloudflare' });
  const app = createApp(cfg, { now: () => clock, ...opts });
  return listen(app.server).then((base) => ({ app, base }));
}
const H = (ip, extra = {}) => ({ 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...extra });
const create = (base, ip = '203.0.113.7', headers = {}) => fetch(`${base}/v1/convoy`, { method: 'POST', headers: H(ip, headers) });
const send = (base, code, body, ip = '203.0.113.7', method = 'POST') => fetch(`${base}/v1/convoy/${code}/pos`, { method, headers: H(ip), body: JSON.stringify(body) });
const get = (base, code, ip = '203.0.113.7', headers = {}) => fetch(`${base}/v1/convoy/${code}`, { headers: H(ip, headers) });

test('code de convoi : format et normalisation', () => {
  for (let i = 0; i < 200; i++) assert.match(randomCode(), /^[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}$/);
  assert.equal(normCode('k7q-4mx'), 'K7Q-4MX');
  assert.equal(normCode('K7Q4MX'), 'K7Q-4MX');
  assert.equal(normCode(' k7q 4mx '), 'K7Q-4MX');
  for (const bad of ['K7Q-4M', 'K7Q-4MXX', 'K0Q-4MX', 'KIQ-4MX', 'KLQ-4MX', 'K7Q_4MX', '', null, 42, 'x'.repeat(40)]) assert.equal(normCode(bad), null, String(bad));
});

test('position : validation stricte', () => {
  const ok = checkPos(pos({ heading: 359.6, job: '  Paris  →   Lyon ' }));
  assert.ok(ok.ok);
  assert.equal(ok.rec.x, 1234.6);
  assert.equal(ok.rec.heading, 0, '359,6° arrondi à 360 -> 0');
  assert.equal(ok.rec.speed, 72);
  assert.equal(ok.rec.job, 'Paris → Lyon');
  assert.equal(checkPos(pos({ job: '' })).rec.job, null);
  const refus = [
    pos({ extra: 1 }), pos({ installId: 'court' }), pos({ pseudo: 'ab' }), pos({ pseudo: 'admin' }), pos({ pseudo: '<b>x</b>' }),
    pos({ world: 'usa' }), pos({ x: '12' }), pos({ z: NaN }), pos({ x: 2e6 }), pos({ heading: -1 }), pos({ heading: 361 }),
    pos({ speed: -3 }), pos({ speed: 400 }), pos({ job: 'x'.repeat(61) }), pos({ job: '<script>' }), pos({ job: 3 }), [], null,
  ];
  for (const b of refus) assert.equal(checkPos(b).ok, false, JSON.stringify(b));
  const sansPseudo = pos();
  delete sansPseudo.pseudo;
  assert.equal(checkPos(sansPseudo).ok, false);
});

test('convoi : créer, rejoindre, se voir, quitter', async () => {
  const { app, base } = await start();
  let r = await create(base);
  assert.equal(r.status, 201);
  const c = await r.json();
  assert.match(c.code, /^[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}$/);
  assert.equal(c.memberTtl, 60);
  assert.equal(c.maxMembers, 16);

  r = await get(base, c.code);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).members, [], 'convoi vide');

  const a = pos({ pseudo: 'Alice' }), b = pos({ pseudo: 'Bruno', world: 'idf', job: 'Fret vers Melun' });
  r = await send(base, c.code, a);
  assert.equal(r.status, 200);
  const ja = await r.json();
  assert.match(ja.you, /^[a-f0-9]{12}$/);
  assert.equal(ja.members.length, 1);

  // un autre foyer (autre IP), code saisi en minuscules sans tiret
  r = await send(base, c.code.replace('-', '').toLowerCase(), b, '198.51.100.4');
  assert.equal(r.status, 200);
  const jb = await r.json();
  assert.equal(jb.code, c.code);
  assert.equal(jb.members.length, 2);
  assert.notEqual(jb.you, ja.you);

  clock += 4000;
  r = await get(base, c.code, '198.51.100.4');
  const list = (await r.json()).members;
  assert.equal(list.length, 2);
  const alice = list.find((m) => m.id === ja.you);
  assert.deepEqual(Object.keys(alice).sort(), ['age', 'heading', 'id', 'job', 'pseudo', 'speed', 'world', 'x', 'z']);
  assert.equal(alice.pseudo, 'Alice');
  assert.equal(alice.age, 4);
  assert.equal(list.find((m) => m.id === jb.you).job, 'Fret vers Melun');
  const raw = JSON.stringify(list);
  for (const s of [a.installId, b.installId, '203.0.113.7', '198.51.100.4']) assert.equal(raw.includes(s), false, `fuite : ${s}`);

  // quitter
  r = await send(base, c.code, { installId: a.installId }, '203.0.113.7', 'DELETE');
  assert.deepEqual(await r.json(), { ok: true, removed: true });
  assert.equal((await (await get(base, c.code)).json()).members.length, 1);
  await app.close();
});

test('convoi : expiration en 60 s, oubli du convoi vide, recréation par une position', async () => {
  const store = new ConvoyStore({ convoyIdleMs: 3600e3 });
  const { app, base } = await start({ convoys: store });
  const { code } = await (await create(base)).json();
  await send(base, code, pos());
  clock += 59e3;
  assert.equal((await (await get(base, code)).json()).members.length, 1);
  clock += 2e3;
  assert.equal((await (await get(base, code)).json()).members.length, 0, 'membre expiré après 60 s');
  clock += 3600e3;
  app.convoys.purge(clock);
  assert.equal((await get(base, code)).status, 404, 'convoi vide oublié');
  // une position sur un code bien formé recrée le convoi (redémarrage de l'API)
  const r = await send(base, code, pos());
  assert.equal(r.status, 200);
  assert.equal((await (await get(base, code)).json()).members.length, 1);
  assert.equal((await get(base, 'ZZZ-ZZ')).status, 404, 'code mal formé');
  assert.equal((await get(base, `${code}/autre`)).status, 404);
  await app.close();
});

test('convoi : 16 membres au plus', async () => {
  const { app, base } = await start({ convoyRules: { cvPos: { max: 1000, windowMs: 60e3 } } });
  const { code } = await (await create(base)).json();
  const first = pos();
  for (let i = 0; i < 16; i++) assert.equal((await send(base, code, i ? pos() : first)).status, 200);
  const r = await send(base, code, pos());
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /complet/);
  assert.equal((await send(base, code, first)).status, 200, 'un membre déjà présent continue');
  await app.close();
});

test('convoi : refus navigateur, méthodes, Content-Type', async () => {
  const { app, base } = await start();
  const site = 'https://roaddeck.digi-nord.eu';
  assert.equal((await create(base, '203.0.113.7', { Origin: site })).status, 403);
  assert.equal((await create(base, '203.0.113.7', { Origin: 'https://evil.example' })).status, 403);
  const { code } = await (await create(base)).json();
  assert.equal((await get(base, code, '203.0.113.7', { Origin: site })).status, 403);
  assert.equal((await fetch(`${base}/v1/convoy`, { headers: H('203.0.113.7') })).status, 405);
  assert.equal((await fetch(`${base}/v1/convoy/${code}`, { method: 'POST', headers: H('203.0.113.7') })).status, 405);
  let r = await fetch(`${base}/v1/convoy/${code}/pos`, { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.7', 'Content-Type': 'text/plain' }, body: JSON.stringify(pos()) });
  assert.equal(r.status, 415);
  r = await fetch(`${base}/v1/convoy/${code}/pos`, { method: 'POST', headers: H('203.0.113.7'), body: JSON.stringify({ ...pos(), job: 'x'.repeat(3000) }) });
  assert.equal(r.status, 413);
  r = await send(base, code, pos({ world: 'lune' }));
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /world/);
  await app.close();
});

test('convoi : limites de débit et anti-énumération', async () => {
  const { app, base } = await start();
  // créations : 10 par heure et par IP
  for (let i = 0; i < 10; i++) assert.equal((await create(base, '192.0.2.1')).status, 201);
  let r = await create(base, '192.0.2.1');
  assert.equal(r.status, 429);
  assert.ok(+r.headers.get('retry-after') > 0);

  // positions d'une même installation : 30 par minute
  const { code } = await (await create(base, '192.0.2.2')).json();
  const me = pos();
  for (let i = 0; i < 30; i++) assert.equal((await send(base, code, me, '192.0.2.2')).status, 200);
  assert.equal((await send(base, code, me, '192.0.2.2')).status, 429);
  clock += 61e3;
  assert.equal((await send(base, code, me, '192.0.2.2')).status, 200);

  // codes distincts : 30 par heure et par IP (essais de codes au hasard)
  let n = 0;
  for (let i = 0; i < 40; i++) {
    r = await get(base, randomCode(), '192.0.2.3');
    if (r.status === 429) break;
    assert.equal(r.status, 404);
    n++;
  }
  assert.equal(n, 30);
  clock += 3600e3 + 1000;
  assert.equal((await get(base, randomCode(), '192.0.2.3')).status, 404, 'de nouveau permis une heure plus tard');
  await app.close();
});

test('convoi : les routes existantes ne bougent pas', async () => {
  const { app, base } = await start();
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.equal((await fetch(`${base}/v1/leaderboard?period=week`)).status, 200);
  assert.equal((await fetch(`${base}/v1/convoyx`)).status, 404);
  await app.close();
});
