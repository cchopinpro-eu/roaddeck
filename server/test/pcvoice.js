'use strict';
// Test de la voix sur le PC (server/pcvoice.js) : une progression simulée sur un itinéraire (graphe factice,
// guidage réel de guidance.js) doit déclencher la bonne séquence d'annonces, dans l'ordre, sans chevauchement,
// identique à celle de l'appli (web/announcer.js), et rien en Démo. Aucun son n'est joué (lecteur factice).
//   node test/pcvoice.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Guidance } = require('../guidance');
const { PcVoice, wavInfo } = require('../pcvoice');
const { Announcer } = require('../../web/announcer');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hdOf = (dx, dz) => { let h = Math.atan2(-dx, -dz) / (2 * Math.PI); if (h < 0) h += 1; return h; };

// ---- WAV factice : 16 bits mono 22 050 Hz, 40 ms, amplitude constante 1000
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-pcvoice-'));
function makeWav(file, ms, amp) {
  const n = Math.round(22050 * ms / 1000);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(22050, 24); b.writeUInt32LE(44100, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(amp, 44 + i * 2);
  fs.writeFileSync(file, b);
}
const WAV = path.join(TMP, 'phrase.wav');
makeWav(WAV, 40, 1000);
const fakeTts = { available: true, synth: async () => WAV };

// ---- lecteur factice : note chaque lecture et vérifie qu'aucune ne commence avant la fin de la précédente
function fakePlayer() {
  const p = { available: true, played: [], stops: 0, overlap: 0, busyUntil: 0, lastFile: null };
  p.play = async (file) => {
    const now = Date.now();
    if (now < p.busyUntil - 5) p.overlap++;
    p.busyUntil = now + wavInfo(fs.readFileSync(file)).ms;
    p.lastFile = file;
    p.played.push(file);
  };
  p.stop = () => { p.stops++; p.busyUntil = 0; };
  return p;
}

// ---- graphe factice : ligne droite du départ à la destination ; le premier itinéraire porte deux virages
function fakeRouter() {
  let first = true;
  return {
    ready: true,
    route(from, to) {
      const L = Math.hypot(to.x - from.x, to.z - from.z);
      const n = Math.max(2, Math.ceil(L / 10) + 1);
      const pts = [], cum = [], tcum = [];
      for (let i = 0; i < n; i++) {
        const f = i / (n - 1);
        pts.push(from.x + (to.x - from.x) * f, from.z + (to.z - from.z) * f);
        cum.push(L * f); tcum.push((L * f) / 12);
      }
      const at = (s) => ({ s, x: from.x + (to.x - from.x) * (s / L), z: from.z + (to.z - from.z) * (s / L) });
      const maneuvers = [];
      if (first) {
        maneuvers.push({ ...at(800), type: 'right', text: 'Tournez à droite', short: 'À droite', dir: 'Rosny-sous-Bois' });
        maneuvers.push({ ...at(900), type: 'left', text: 'Tournez à gauche', short: 'À gauche', dir: 'Montreuil' });
      }
      maneuvers.push({ ...at(L), type: 'arrive', text: 'Arrivée', short: 'Arrivée' });
      first = false;
      return { ok: true, pts, cum, tcum, maneuvers, length: L, timeS: L / 12, computeMs: 0.1, edgeIds: [] };
    },
  };
}

// ---- simulation : 50 km/h, un tick toutes les 500 ms (temps simulé), écart de 100 m à 1 200 m (recalcul)
async function simulate({ live = true, source = 'user', enabled = true } = {}) {
  const player = fakePlayer();
  const spokenTexts = [];
  const pv = new PcVoice({ tts: fakeTts, player, cacheDir: null, isLive: () => live, enabled: () => enabled, volume: () => 100 });
  const origSpeak = pv.speak.bind(pv);
  pv.speak = (t, u) => { spokenTexts.push(t); origSpeak(t, u); };
  const page = [];
  const pageAnn = new Announcer((t) => page.push(t)); // ce que dirait l'appli avec les mêmes messages
  const router = fakeRouter();
  const g = new Guidance(router, (why) => {
    if (why === 'route' || why === 'stop') { const m = g.routeMessage(); pv.route(m); pageAnn.route(m); }
  });
  const drain = async () => { for (let i = 0; i < 400 && (pv.cur || pv.queue.length); i++) await sleep(5); };
  const kmh = 50, step = (kmh / 3.6) * 0.5;
  let t = 1e6, x = 0, z = 0, offTicks = 0, route = null, s = 0;
  g.start({ x: 2000, z: 0, name: 'Dépôt', source }, { x: 0, z: 0, hd: hdOf(1, 0) });
  route = g.route;
  for (let k = 0; k < 2000; k++) {
    if (g.route !== route) { route = g.route; s = 0; offTicks = -1; } // recalcul : on suit le nouvel itinéraire
    if (offTicks >= 0 && s >= 1200 && offTicks < 12 && route.maneuvers.length > 1) {
      offTicks++; x += step; z = 100;      // sortie de l'itinéraire : route parallèle, 100 m à côté
    } else {
      s += step;
      const f = Math.min(1, s / route.length);
      x = route.pts[0] + (route.pts[route.pts.length - 2] - route.pts[0]) * f;
      z = route.pts[1] + (route.pts[route.pts.length - 1] - route.pts[1]) * f;
    }
    const gd = g.update({ x, z, hd: hdOf(1, 0) }, (t += 500));
    pv.tick(gd, kmh);
    pageAnn.tick(gd, kmh);
    await drain();
    if (!g.active) break;
  }
  await drain();
  pv.close();
  return { player, spokenTexts, page };
}

(async () => {
  const EXPECT = [
    'C’est parti. 2 kilomètres jusqu’à destination.',
    'Dans 250 mètres, tournez à droite, direction Rosny-sous-Bois.',
    'Tournez à droite, puis tournez à gauche.',
    'Tournez à gauche.',
    'Recalcul de l’itinéraire',
    'Dans 250 mètres, vous arriverez à destination.',
    'Vous êtes arrivé à destination.',
  ];

  // 1. En direct : séquence attendue, toutes lues, une à la fois
  const a = await simulate();
  ok(JSON.stringify(a.spokenTexts) === JSON.stringify(EXPECT), `séquence d'annonces en direct (${a.spokenTexts.length}) :\n        ${a.spokenTexts.join('\n        ')}`);
  ok(a.player.played.length === EXPECT.length, `${a.player.played.length} annonces lues sur le PC (attendu ${EXPECT.length})`);
  ok(a.player.overlap === 0, 'aucune annonce ne chevauche la précédente');
  ok(JSON.stringify(a.page) === JSON.stringify(EXPECT), 'l’appli (même module announcer.js) produit exactement la même séquence');

  // 2. Démo, voix PC coupée, trajet de démonstration : rien sur le PC
  const b = await simulate({ live: false });
  ok(b.player.played.length === 0 && b.spokenTexts.length === 0, 'mode Démo : aucune annonce sur le PC');
  const c = await simulate({ enabled: false });
  ok(c.player.played.length === 0, 'voix sur le PC désactivée : aucune annonce');
  const d = await simulate({ source: 'demo' });
  ok(d.player.played.length === 0, 'trajet de démonstration : aucune annonce');
  ok(b.page.length === EXPECT.length, 'en Démo, la page garde ses annonces (la voix PC ne parle qu’en direct)');

  // 3. File d'attente : une annonce urgente vide la file et coupe la phrase en cours
  {
    const player = fakePlayer();
    const pv = new PcVoice({ tts: fakeTts, player, isLive: () => true });
    pv.speak('Un.', false); pv.speak('Deux.', false); pv.speak('Trois.', false);
    await sleep(10);
    pv.speak('Urgent.', true);
    for (let i = 0; i < 200 && (pv.cur || pv.queue.length); i++) await sleep(5);
    ok(player.stops >= 1 && player.played.length <= 2 && pv.stats.last === 'Urgent.', `annonce urgente : file vidée (${player.played.length} lectures, ${player.stops} arrêt), « Urgent. » lue en dernier`);
    pv.close();
  }

  // 4. Volume : copie du WAV avec les échantillons mis à l'échelle
  {
    const pv = new PcVoice({ tts: fakeTts, player: fakePlayer(), cacheDir: path.join(TMP, 'vol'), volume: () => 50 });
    const r = await pv.prepare(WAV);
    const buf = fs.readFileSync(r.file);
    const info = wavInfo(buf);
    ok(r.file !== WAV && buf.readInt16LE(info.data.off) === 500 && Math.abs(r.ms - 40) <= 1, `volume 50 % : échantillons 1000 -> ${buf.readInt16LE(info.data.off)}, durée ${r.ms} ms`);
    pv.close();
  }

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  console.log(fails ? `\n${fails} échec(s)` : '\nVoix sur le PC : tout est OK');
  process.exit(fails ? 1 : 0);
})();
