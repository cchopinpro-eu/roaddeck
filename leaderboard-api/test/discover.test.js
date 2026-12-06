'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createApp, config } = require('../src/app');
const { listen } = require('./helpers');
const { DiscoveryStore, checkDiscover, checkLanUrl } = require('../src/discover');

const SITE = 'https://roaddeck.digi-nord.eu';
let clock = Date.parse('2026-12-06T22:00:00Z');
const id = () => crypto.randomBytes(16).toString('hex');

function start(env = {}, rules) {
  const cfg = config({ LB_DB: ':memory:', LB_QUIET: '1', LB_PEPPER: 't', LB_TRUST_PROXY: 'cloudflare', ...env });
  const app = createApp(cfg, { now: () => clock, rules });
  return listen(app.server).then((base) => ({ app, base }));
}
const announce = (base, ip, body, headers = {}) => fetch(`${base}/v1/discover`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...headers }, body: JSON.stringify(body),
});
const look = (base, ip, headers = {}) => fetch(`${base}/v1/discover`, { headers: { 'CF-Connecting-IP': ip, ...headers } });

test('URL LAN : privées seulement', () => {
  for (const u of ['http://192.168.1.20:8080', 'http://192.168.1.20:8080/', 'https://10.0.0.5:8443', 'http://172.16.3.4:8080', 'http://172.31.255.1', 'http://pc-de-jean.local:8080']) {
    assert.ok(checkLanUrl(u), u);
  }
  assert.equal(checkLanUrl('http://192.168.1.20:8080/'), 'http://192.168.1.20:8080');
  for (const u of ['http://8.8.8.8:8080', 'http://172.32.0.1', 'http://127.0.0.1:8080', 'http://169.254.1.1', 'http://exemple.com', 'http://evil.local.exemple.com',
    'javascript:alert(1)', 'ftp://192.168.1.2', 'http://user:pw@192.168.1.2', 'http://192.168.1.2/chemin', 'http://192.168.1.2/?q=1', 'http://[fd00::1]:8080', 42]) {
    assert.equal(checkLanUrl(u), null, String(u));
  }
});

test('annonce : validation', () => {
  const ok = checkDiscover({ installId: id(), name: 'PC salon', lanUrls: ['http://192.168.1.20:8080', 'http://192.168.1.20:8080/'], ttl: 9999 });
  assert.ok(ok.ok);
  assert.equal(ok.rec.ttl, 600, 'TTL plafonné à 10 min');
  assert.deepEqual(ok.rec.lanUrls, ['http://192.168.1.20:8080'], 'doublons retirés');
  assert.equal(checkDiscover({ installId: id(), lanUrls: ['http://192.168.1.2'] }).rec.ttl, 300, 'TTL par défaut 5 min');
  assert.equal(checkDiscover({ installId: id(), lanUrls: [] }).ok, false);
  assert.equal(checkDiscover({ installId: id(), lanUrls: Array(5).fill('http://10.0.0.1') }).ok, false);
  assert.equal(checkDiscover({ installId: id(), lanUrls: ['http://1.2.3.4'] }).ok, false);
  assert.equal(checkDiscover({ installId: id(), name: '<img src=x>', lanUrls: ['http://10.0.0.1'] }).ok, false);
  assert.equal(checkDiscover({ installId: id(), name: 'x'.repeat(41), lanUrls: ['http://10.0.0.1'] }).ok, false);
  assert.equal(checkDiscover({ installId: 'zz', lanUrls: ['http://10.0.0.1'] }).ok, false);
  assert.equal(checkDiscover({ installId: id(), lanUrls: ['http://10.0.0.1'], extra: 1 }).ok, false);
});

test('regroupement IPv6 par /64, IPv4 encapsulée', () => {
  assert.equal(DiscoveryStore.network('2a01:e0a:1:2:aaaa::1'), DiscoveryStore.network('2a01:e0a:1:2:bbbb:cccc:dddd:eeee'));
  assert.notEqual(DiscoveryStore.network('2a01:e0a:1:2::1'), DiscoveryStore.network('2a01:e0a:1:3::1'));
  assert.equal(DiscoveryStore.network('::ffff:203.0.113.9'), '203.0.113.9');
});

test('même IP publique : visible ; autre IP : rien', async () => {
  const { app, base } = await start();
  const a = { installId: id(), name: 'PC salon', lanUrls: ['http://192.168.1.20:8080'], ttl: 120 };
  let r = await announce(base, '203.0.113.7', a);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.ttl, 120);
  assert.match(j.id, /^[a-f0-9]{12}$/);

  r = await look(base, '203.0.113.7', { Origin: SITE });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), SITE);
  let list = (await r.json()).instances;
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].lanUrls, ['http://192.168.1.20:8080']);
  assert.equal(list[0].name, 'PC salon');
  assert.equal(JSON.stringify(list).includes(a.installId), false, 'installId jamais renvoyé');

  list = (await (await look(base, '198.51.100.1')).json()).instances;
  assert.deepEqual(list, [], 'un autre foyer ne voit rien');

  // ré-annonce : pas de doublon, TTL prolongé
  clock += 60e3;
  await announce(base, '203.0.113.7', a);
  list = (await (await look(base, '203.0.113.7')).json()).instances;
  assert.equal(list.length, 1);
  assert.equal(list[0].expiresIn, 120);

  // expiration
  clock += 121e3;
  list = (await (await look(base, '203.0.113.7')).json()).instances;
  assert.deepEqual(list, [], 'expirée après le TTL');

  // retrait explicite
  await announce(base, '203.0.113.7', a);
  r = await fetch(`${base}/v1/discover`, { method: 'DELETE', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' }, body: JSON.stringify({ installId: a.installId }) });
  assert.equal((await r.json()).removed, true);
  assert.deepEqual((await (await look(base, '203.0.113.7')).json()).instances, []);
  await app.close();
});

test('refus : navigateur, origine étrangère, URL publique, IP locale', async () => {
  const { app, base } = await start();
  const a = { installId: id(), lanUrls: ['http://192.168.1.20:8080'] };
  assert.equal((await announce(base, '203.0.113.7', a, { Origin: SITE })).status, 403, 'annonce depuis un navigateur');
  assert.equal((await look(base, '203.0.113.7', { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await announce(base, '203.0.113.7', { ...a, lanUrls: ['http://93.184.216.34'] })).status, 400);
  assert.equal((await look(base, '192.168.1.5')).status, 503, 'IP privée : proxy mal réglé, refus');
  assert.equal((await fetch(`${base}/v1/discover`)).status, 503, 'sans CF-Connecting-IP : socket 127.0.0.1, refus');
  assert.equal((await fetch(`${base}/v1/discover`, { method: 'PUT' })).status, 405);
  const pre = await fetch(`${base}/v1/discover`, { method: 'OPTIONS', headers: { Origin: SITE, 'Access-Control-Request-Method': 'GET' } });
  assert.equal(pre.status, 204);
  await app.close();
});

test('limites : par IP et nombre d\'instances par réseau', async () => {
  const { app, base } = await start({}, { discPost: { max: 3, windowMs: 600e3 } });
  for (let i = 0; i < 3; i++) assert.equal((await announce(base, '203.0.113.8', { installId: id(), lanUrls: ['http://10.0.0.1'] })).status, 200);
  const r = await announce(base, '203.0.113.8', { installId: id(), lanUrls: ['http://10.0.0.1'] });
  assert.equal(r.status, 429);
  assert.ok(+r.headers.get('retry-after') > 0);
  await app.close();

  const store = new DiscoveryStore({ maxPerIp: 2 });
  assert.ok(store.put('203.0.113.9', { installId: id(), name: '', lanUrls: ['http://10.0.0.1'], ttl: 60 }, clock).ok);
  assert.ok(store.put('203.0.113.9', { installId: id(), name: '', lanUrls: ['http://10.0.0.2'], ttl: 60 }, clock).ok);
  assert.equal(store.put('203.0.113.9', { installId: id(), name: '', lanUrls: ['http://10.0.0.3'], ttl: 60 }, clock).ok, false);
  assert.ok(store.put('203.0.113.9', { installId: id(), name: '', lanUrls: ['http://10.0.0.3'], ttl: 60 }, clock + 61e3).ok, 'place libérée après expiration');
});

test('essai local autorisé seulement avec LB_DISCOVER_ALLOW_LOCAL=1', async () => {
  const { app, base } = await start({ LB_TRUST_PROXY: '', LB_DISCOVER_ALLOW_LOCAL: '1' });
  const r = await fetch(`${base}/v1/discover`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ installId: id(), lanUrls: ['http://192.168.1.2:8080'] }) });
  assert.equal(r.status, 200);
  assert.equal((await (await fetch(`${base}/v1/discover`)).json()).instances.length, 1);
  await app.close();
});

// Contrat du lanceur RoadDeck (server/discover.js) : installId base64url, champ v, ttl 0 = retrait, réponse « pcs ».
test('contrat lanceur : base64url, v, ttl 0, pcs', async () => {
  const { checkDiscover } = require('../src/discover');
  const r = checkDiscover({ installId: 'AbC-_dEf0123456789xyzQ', name: 'PC-4f2a', lanUrls: ['http://192.168.1.20:8080/'], ttl: 600, v: '1.2.0' });
  assert.equal(r.ok, true, r.error);
  assert.equal(checkDiscover({ installId: 'AbC-_dEf0123456789xyzQ', lanUrls: [], ttl: 0 }).remove, true);
});
