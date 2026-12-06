'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkPseudo, checkScore, netCeiling } = require('../src/validate');

const NOW = Date.parse('2026-12-06T15:00:00Z');
const good = (over = {}) => ({
  installId: 'a'.repeat(32), pseudo: 'Routier_59', day: '2026-12-06', net: 182.4, rides: 8, rating: 4.75, km: 61.3,
  minutes: 190, version: '1.2.0', ...over,
});

test('pseudos acceptés', () => {
  for (const p of ['Bob', 'Routier_59', 'Jean-Édouard', 'la.w124', 'Chauffeur de nuit', 'Zoë', 'Nina 75', 'Technique', 'Unique']) {
    const r = checkPseudo(p);
    assert.ok(r.ok, `${p} : ${r.error}`);
  }
  assert.equal(checkPseudo('  Bob   le  routier ').pseudo, 'Bob le routier');
});

test('pseudos refusés', () => {
  for (const p of ['ab', 'x'.repeat(21), '', '   ', '1234', 'Bob!', '<script>', 'a/b', 'Bob__x', '_Bob', 'Bob.', 'Boooooob',
    'admin', 'Road Deck', 'roaddeck', 'FUCK', 'f.u.c.k', 'Fuuck', 'Connard', 'c0nnard', 'gros con', 'Enculé', 'www.site.com',
    'monsite.fr', 'Ηello', 'Бob', 'Bob😀', 'pd', 'n1gga', 'Hitler88', 'Bob​x']) {
    assert.equal(checkPseudo(p).ok, false, `${p} devrait être refusé`);
  }
  assert.equal(checkPseudo(42).ok, false);
});

test('score valide normalisé', () => {
  const r = checkScore(good(), { now: NOW });
  assert.ok(r.ok, r.error);
  assert.equal(r.score.net, 182.4);
  assert.equal(r.score.pseudo, 'Routier_59');
  assert.ok(checkScore(good({ rating: null }), { now: NOW }).ok);
  assert.ok(checkScore(good({ version: '1.1.0-beta.2' }), { now: NOW }).ok);
});

test('structure invalide', () => {
  const bad = (o, status) => { const r = checkScore(o, { now: NOW }); assert.equal(r.ok, false, JSON.stringify(o)); if (status) assert.equal(r.status, status); };
  bad(null, 400); bad([], 400); bad('x', 400);
  bad(good({ extra: 1 }), 400);
  bad(good({ installId: 'abc' }), 400);
  bad(good({ installId: 'A'.repeat(32) }), 400);
  bad(good({ day: '2026-13-01' }), 400);
  bad(good({ day: '2026-02-30' }), 400);
  bad(good({ day: '06/12/2026' }), 400);
  bad(good({ net: '182' }), 400);
  bad(good({ rides: NaN }), 400);
  bad(good({ version: 'abc' }), 400);
  bad(good({ version: '1.0.0; rm -rf' }), 400);
  bad(good({ pseudo: 'admin' }), 422);
});

test('jour : ni futur, ni trop ancien', () => {
  assert.ok(checkScore(good({ day: '2026-12-07' }), { now: NOW }).ok, 'fuseau en avance toléré');
  assert.equal(checkScore(good({ day: '2026-12-08' }), { now: NOW }).ok, false);
  assert.ok(checkScore(good({ day: '2026-11-29' }), { now: NOW }).ok);
  assert.equal(checkScore(good({ day: '2026-11-28' }), { now: NOW }).ok, false);
});

test('plafonds de plausibilité', () => {
  const no = (o, why) => { const r = checkScore(good(o), { now: NOW }); assert.equal(r.ok, false, why); assert.equal(r.status, 422, why); };
  no({ rides: 0 }, 'zéro course');
  no({ rides: 2.5 }, 'courses non entières');
  no({ rides: 151, km: 1000, minutes: 1400 }, 'trop de courses');
  no({ km: 1 }, 'trop peu de km par course');
  no({ km: 700 }, 'trop de km par course');
  no({ minutes: 1500 }, 'plus d\'une journée');
  no({ minutes: 5 }, 'moins d\'une minute par course');
  no({ km: 61, minutes: 20 }, 'vitesse moyenne impossible');
  no({ net: -5 }, 'gains négatifs');
  no({ net: 9000 }, 'gains au-delà du plafond absolu');
  no({ net: 1400, minutes: 400 }, 'gains au-delà du barème');
  no({ rides: 3, km: 9, minutes: 15, net: 130 }, 'gains par heure');
  no({ rides: 3, km: 3, minutes: 60, net: 90 }, 'gains par km');
  no({ rating: 6 }, 'note > 5');
  no({ rating: 0.5 }, 'note < 1');
});

test('journée Premium avec longues courses acceptée', () => {
  // 10 courses Premium en heure de pointe dont 3 longues : 160 km, 6 h, ~ 950 €
  const r = checkScore(good({ rides: 10, km: 160, minutes: 360, net: 950, rating: 4.9 }), { now: NOW });
  assert.ok(r.ok, r.error);
  // 4 courses Premium courtes au prix minimum : 6 km, 45 €
  assert.ok(checkScore(good({ rides: 4, km: 6, minutes: 40, net: 120 }), { now: NOW }).ok);
});

test('journée réelle maximale acceptée', () => {
  // 40 courses de 15 km à 30 min, tout majoré, pourboire max : doit passer
  const rides = 40, km = 600, minutes = 1200;
  const fares = (rides * 2.6 + km * 1.15 + minutes * 0.32) * 1.35 * 1.2;
  const net = Math.round(fares + 4 * 25 + 13 * 10 + 15);
  assert.ok(net < netCeiling(rides, km, minutes));
  const r = checkScore(good({ rides, km, minutes, net }), { now: NOW });
  assert.ok(r.ok, r.error);
});
