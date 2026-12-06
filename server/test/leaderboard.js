'use strict';
// Tests du client du classement VTC (server/leaderboard.js), sans réseau :
// - résumé d'une journée (tolérant aux champs ajoutés : net, frais, courses annulées) ;
// - réglages (désactivé par défaut, pseudo, URL), envoi à la demande, envoi automatique de la veille, file hors ligne,
//   refus définitif, limite 429 (Retry-After) ;
// - de bout en bout avec la vraie API (leaderboard-api/) sur un port local, si node:sqlite est disponible.
// Usage : node test/leaderboard.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Leaderboard, summarizeDay, mergeLedger, rideNet, checkPseudo, checkApiUrl, dayKey } = require('../leaderboard');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roaddeck-lb-'));

// heure locale fixe : 6 décembre 2026, 15 h
const T0 = new Date(2026, 11, 6, 15, 0, 0).getTime();
const at = (d, h) => new Date(2026, 11, d, h, 0, 0).toISOString();
const ride = (d, h, o = {}) => ({ id: `r${d}${h}`, at: at(d, h), client: 'X', km: 8.2, min: 22, fare: 18, tip: 2, bonus: 0, total: 20, stars: 5, ...o });

(async () => {
  // ---------------------------------------------------------------- résumé
  const hist = [
    ride(6, 14, { total: 30, stars: 4 }),
    ride(6, 12, { cancelled: true, total: 0 }),
    ride(6, 11),
    ride(6, 10, { net: 12.5, total: 99 }),                        // champ net ajouté par le mode carrière : prioritaire
    ride(6, 9, { total: 25, costs: { fuel: 3, fees: 2 } }),       // frais détaillés
    ride(5, 20, { total: 40 }),
    ride(5, 19, { total: 15, stars: 3, min: undefined, km: 6 }),
  ];
  const s6 = summarizeDay(hist, '2026-12-06');
  ok(s6 && s6.rides === 4, `4 courses le 6 (annulée exclue) : ${s6 && s6.rides}`);
  ok(s6 && s6.net === 30 + 20 + 12.5 + 20, `gains nets 82,5 € : ${s6 && s6.net}`);
  ok(s6 && s6.km === 32.8 && s6.minutes === 88, `km 32,8 / minutes 88 : ${s6 && s6.km} / ${s6 && s6.minutes}`);
  ok(s6 && s6.rating === 4.75, `note moyenne 4,75 : ${s6 && s6.rating}`);
  const s5 = summarizeDay(hist, '2026-12-05');
  ok(s5 && s5.rides === 2 && s5.minutes === 22 + 12, `minutes estimées sans h.min (30 km/h) : ${s5 && s5.minutes}`);
  ok(summarizeDay(hist, '2026-12-04') === null, 'aucune course : null');
  ok(summarizeDay(null, '2026-12-06') === null && summarizeDay([null, 3, {}], '2026-12-06') === null, 'historique abîmé toléré');
  ok(summarizeDay(hist, '2026-12-06', 10).net === 72.5, 'frais de la journée hors courses déduits');
  const led = mergeLedger(s6, { rides: 4, net: 61.2, km: 33, ratings: 4, ratingSum: 19, driveS: 9000 }, '2026-12-06');
  ok(led.net === 61.2 && led.rides === 4 && led.km === 33 && led.rating === 4.75 && led.minutes === 88, `registre carrière prioritaire : ${JSON.stringify(led)}`);
  ok(mergeLedger(null, { rides: 2, net: 30, km: 10, driveS: 1800 }, '2026-12-06').minutes === 30, 'registre seul : minutes depuis driveS');
  ok(mergeLedger(s6, { rides: 0, net: -3 }, '2026-12-06') === s6, 'registre sans course : résumé de l’historique');
  {
    const f = path.join(tmp, 'vtc-career.json');
    fs.writeFileSync(f, JSON.stringify({ history: hist, days: { '2026-12-06': { rides: 4, net: 50, km: 32.8, ratings: 4, ratingSum: 19 } } }));
    const l2 = new Leaderboard({ file: path.join(tmp, 'lb2.json'), vtcFile: f, now: () => T0, log: () => {} });
    ok(l2.summary().net === 50, 'lecture de data/vtc.json : net du registre « days »');
  }
  ok(rideNet({ fare: 10, tip: 1, bonus: 5 }) === 16 && rideNet({ total: 10, fuelCost: 4 }) === 6, 'rideNet sans total / avec frais');

  // ---------------------------------------------------------------- contrôles
  ok(checkPseudo('Routier_59').ok && !checkPseudo('ab').ok && !checkPseudo('a<b>c').ok && !checkPseudo('_abc').ok, 'pseudo contrôlé localement');
  ok(checkApiUrl('https://exemple.test/').url === 'https://exemple.test' && !checkApiUrl('http://exemple.test').ok && checkApiUrl('http://127.0.0.1:8787').ok, 'URL de l\'API : https (ou local)');

  // ---------------------------------------------------------------- client avec fausse API
  let clock = T0;
  const calls = [];
  let mode = 'ok';
  const fakeFetch = async (url, opt = {}) => {
    calls.push({ url, body: opt.body ? JSON.parse(opt.body) : null });
    if (mode === 'down') throw new Error('ECONNREFUSED');
    if (mode === '429') return new Response(JSON.stringify({ error: 'trop' }), { status: 429, headers: { 'Retry-After': '120' } });
    if (mode === '422') return new Response(JSON.stringify({ error: 'pseudo refusé' }), { status: 422 });
    if (url.includes('/v1/leaderboard')) return new Response(JSON.stringify({ entries: [{ rank: 1, pseudo: 'A', net: 10 }] }), { status: 200 });
    return new Response(JSON.stringify({ ok: true, result: 'created' }), { status: 201 });
  };
  const file = path.join(tmp, 'leaderboard.json');
  let history = hist.slice();
  const mk = () => new Leaderboard({ file, getHistory: () => history, fetch: fakeFetch, now: () => clock, log: () => {}, version: '1.2.0' });
  let lb = mk();

  let st = lb.status();
  ok(st.enabled === false && st.registered === false, 'désactivé par défaut, aucun identifiant');
  ok((await lb.tick()).sent === 0 && calls.length === 0, 'désactivé : aucun envoi');
  ok((await lb.sendNow()).ok === false && calls.length === 0, 'désactivé : envoi à la demande refusé');
  ok(lb.configure({ enabled: true }).ok === false, 'activation sans pseudo refusée');
  ok(lb.configure({ pseudo: 'x' }).ok === false, 'pseudo trop court refusé');
  ok(lb.configure({ apiUrl: 'ftp://x' }).ok === false, 'URL invalide refusée');
  let r = lb.configure({ pseudo: '  Routier   59 ', enabled: true });
  ok(r.ok && r.status.pseudo === 'Routier 59' && r.status.registered, 'activé avec pseudo normalisé et identifiant tiré');
  const id = lb.state.installId;
  ok(/^[a-f0-9]{32}$/.test(id), 'identifiant aléatoire 32 hex');
  await new Promise((res) => setImmediate(res));
  await lb.flushing;
  calls.length = 0;

  r = await lb.sendNow();
  ok(r.ok && calls.length === 1, 'envoi à la demande : une requête');
  const b = calls[0].body;
  ok(calls[0].url === 'https://roaddeck-api.digi-nord.eu/v1/scores', `URL par défaut : ${calls[0].url}`);
  ok(b && b.installId === id && b.pseudo === 'Routier 59' && b.day === '2026-12-06' && b.net === 82.5 && b.rides === 4 && b.version === '1.2.0',
    `contenu de l'envoi : ${JSON.stringify(b)}`);
  ok(Object.keys(b).sort().join() === 'day,installId,km,minutes,net,pseudo,rating,rides,version', 'aucun autre champ envoyé (ni client, ni lieux)');

  // la veille (le 5) a été envoyée par le tick de l'activation ; un nouveau tick n'envoie rien
  calls.length = 0;
  await lb.tick();
  ok(calls.length === 0, 'tick : rien de nouveau, aucun envoi');

  // lendemain : la journée du 6 a grandi depuis l'envoi -> renvoyée une fois
  history = [ride(6, 22, { total: 33 }), ...history];
  clock = new Date(2026, 11, 7, 9, 0, 0).getTime();
  calls.length = 0;
  await lb.tick();
  ok(calls.length === 1 && calls[0].body.day === '2026-12-06' && calls[0].body.rides === 5, 'lendemain : la journée terminée est envoyée une fois');
  calls.length = 0;
  await lb.tick();
  ok(calls.length === 0, 'puis plus rien');

  // hors ligne : file persistée, nouvel essai plus tard
  history = [ride(7, 8, { total: 21 }), ...history];
  mode = 'down';
  r = await lb.sendNow();
  ok(!r.ok && r.queued && lb.status().queue.join() === '2026-12-07', 'API injoignable : journée en file');
  lb = mk(); // redémarrage du serveur RoadDeck
  ok(lb.status().queue.join() === '2026-12-07', 'file relue après redémarrage');
  mode = 'ok';
  calls.length = 0;
  await lb.tick();
  ok(calls.length === 0, 'essai différé (15 min)');
  clock += 16 * 60e3;
  await lb.tick();
  ok(calls.length === 1 && lb.status().queue.length === 0 && lb.status().lastError === '', 'file vidée au retour de l\'API');

  // 429 : Retry-After respecté
  history = [ride(7, 10, { total: 19 }), ...history];
  mode = '429';
  r = await lb.sendNow();
  ok(!r.ok && lb.state.nextTry === clock + 120e3, 'limite : nouvel essai après Retry-After');
  mode = 'ok';
  clock += 121e3;
  await lb.tick();
  ok(lb.status().queue.length === 0, 'envoyé après la limite');

  // refus définitif : pas d'insistance
  history = [ride(7, 12, { total: 19 }), ...history];
  mode = '422';
  r = await lb.sendNow();
  ok(!r.ok && r.refused && lb.status().queue.length === 0 && /pseudo refusé/.test(lb.status().lastError), 'refus 422 : retiré de la file, erreur affichée');
  mode = 'ok';

  // lecture du classement (cache)
  calls.length = 0;
  let t = await lb.top('week');
  await lb.top('week');
  ok(t.ok && t.entries.length === 1 && calls.length === 1, 'classement lu une fois puis en cache');
  ok((await lb.top('mois')).ok === false, 'période inconnue refusée');

  // routes HTTP
  let rr = await lb.route('GET', '/api/leaderboard');
  ok(rr.status === 200 && rr.body.t === 'leaderboard' && rr.body.enabled, 'GET /api/leaderboard');
  rr = await lb.route('POST', '/api/leaderboard/settings', {}, { pseudo: 'ab' });
  ok(rr.status === 400, 'POST settings invalide : 400');
  rr = await lb.route('GET', '/api/leaderboard/send');
  ok(rr.status === 405, 'GET sur /send : 405');
  rr = await lb.route('GET', '/api/leaderboard/top', { period: 'day' });
  ok(rr.status === 200, 'GET /api/leaderboard/top');

  // désactivation : file vidée, plus rien ne part
  history = [ride(7, 14, { total: 19 }), ...history];
  r = lb.configure({ enabled: false });
  calls.length = 0;
  await lb.tick();
  ok(r.ok && calls.length === 0 && lb.state.queue.length === 0, 'désactivé : plus aucun envoi');
  r = lb.configure({ enabled: true, resetId: true });
  ok(r.ok && lb.state.installId && lb.state.installId !== id, 'nouvel identifiant à la demande');
  lb.configure({ enabled: false });

  // ---------------------------------------------------------------- de bout en bout avec la vraie API
  let api = null;
  try { api = require('../../leaderboard-api/src/app'); require('node:sqlite'); } catch { api = null; }
  if (!api) console.log('IGNORE de bout en bout : leaderboard-api ou node:sqlite indisponible');
  else {
    const app = api.createApp(api.config({ LB_DB: ':memory:', LB_QUIET: '1', LB_CACHE_MS: '0', LB_PEPPER: 't' }));
    const base = await require('../../leaderboard-api/test/helpers').listen(app.server);
    const real = new Leaderboard({ file: path.join(tmp, 'e2e.json'), getHistory: () => [ride(+dayKey(Date.now()).slice(8), 0, { at: new Date().toISOString(), total: 42, km: 12, min: 30 })], log: () => {}, version: '1.2.0' });
    real.configure({ pseudo: 'Testeur', enabled: true, apiUrl: base });
    await new Promise((res) => setImmediate(res));
    await real.flushing;
    r = await real.sendNow();
    ok(r.ok, `bout en bout : journée acceptée par l'API (${JSON.stringify(r).slice(0, 120)})`);
    t = await real.top('day');
    ok(t.ok && t.entries.length === 1 && t.entries[0].pseudo === 'Testeur' && t.entries[0].net === 42, 'bout en bout : visible dans le classement du jour');
    await app.close();
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails ? `\n${fails} ECHEC(S)` : '\nTous les tests du classement passent.');
  process.exitCode = fails ? 1 : 0; // pas de process.exit : laisser fetch fermer ses sockets (assertion libuv sous Windows)
})().catch((e) => { console.error(e); process.exitCode = 1; });
