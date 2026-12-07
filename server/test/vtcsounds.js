'use strict';
// Tests des sons et des voix du VTC, sans le jeu ni Piper :
// - vrais sons de portière (server/sounds/vtc/door-open.wav, door.wav) : présence, format, taille, niveau, fondus ;
// - séquence de portière : ouverture -> délai -> fermeture, repli sur la synthèse si les fichiers manquent ;
// - voix PC : ouverture -> fermeture -> « Bonjour » du client -> consigne urgente du GPS, délai de montée respecté ;
// - voix des clients : genre, même voix pour un client donné, variété (locuteurs fr_FR-mls-medium).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { soundFiles, doorSequence, doorSteps, synth, SOUNDS_DIR, DOOR_GAP_MS } = require('../vtcsounds');
const { wavInfo, PcVoice } = require('../pcvoice');
const { clientVoice, CLIENT_VOICES } = require('../vtcprofiles');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; return cond; };

// ------------------------------------------------------------------ fichiers WAV
const DUR = { 'door-open': [600, 1500], door: [250, 900] };
for (const k of ['door-open', 'door']) {
  const f = path.join(SOUNDS_DIR, `${k}.wav`);
  if (!ok(fs.existsSync(f), `${k}.wav présent`)) continue;
  const buf = fs.readFileSync(f);
  const i = wavInfo(buf);
  ok(i && i.format === 1 && i.bits === 16 && i.channels === 1 && (i.rate === 44100 || i.rate === 48000), `${k}.wav : PCM ${i && i.bits} bits, ${i && i.channels} voie, ${i && i.rate} Hz`);
  ok(buf.length < 150 * 1024, `${k}.wav léger (${Math.round(buf.length / 1024)} Ko < 150 Ko)`);
  ok(i && i.ms >= DUR[k][0] && i.ms <= DUR[k][1], `${k}.wav : ${i && i.ms} ms (${DUR[k][0]} à ${DUR[k][1]})`);
  if (!i) continue;
  const n = i.data.size / 2, s = (j) => buf.readInt16LE(i.data.off + j * 2) / 32768;
  let peak = 0, maxRms = 0, acc = 0;
  const win = Math.round(i.rate / 10);
  for (let j = 0; j < n; j++) { const v = s(j); peak = Math.max(peak, Math.abs(v)); acc += v * v; if (j >= win) acc -= s(j - win) ** 2; if (j >= win - 1) maxRms = Math.max(maxRms, Math.sqrt(Math.max(0, acc) / win)); }
  // niveau voisin de la voix de Piper (puissance max sur 100 ms ≈ 0,28 à 0,43), sans saturer
  ok(peak <= 0.95 && peak >= 0.5 && maxRms >= 0.15 && maxRms <= 0.45, `${k}.wav : crête ${(20 * Math.log10(peak)).toFixed(1)} dBFS, puissance max 100 ms ${maxRms.toFixed(2)}`);
  // fondus : début et fin quasi muets (pas de clic)
  let edge = 0; const m = Math.round(i.rate * 0.002);
  for (let j = 0; j < m; j++) edge = Math.max(edge, Math.abs(s(j)), Math.abs(s(n - 1 - j)));
  ok(edge < 0.02, `${k}.wav : fondus d'entrée et de sortie (${edge.toFixed(4)} aux bords)`);
}

// ------------------------------------------------------------------ séquence de portière
const T0 = fs.mkdtempSync(path.join(os.tmpdir(), 'rd-vtcsounds-'));
const files = soundFiles(T0);
ok(['ring', 'door-open', 'door', 'done'].every((k) => files[k] && fs.existsSync(files[k])), `fichiers des sons : ${Object.keys(files).join(', ')}`);
ok(path.dirname(files.door) === SOUNDS_DIR && path.dirname(files['door-open']) === SOUNDS_DIR, 'portière : les vrais enregistrements remplacent la synthèse');
const steps = doorSteps(files);
ok(steps.map((x) => x.name).join(' > ') === 'door-open > door' && steps[0].afterMs === DOOR_GAP_MS && steps[1].afterMs === 0 && DOOR_GAP_MS >= 250 && DOOR_GAP_MS <= 1000,
  `séquence : ${steps.map((x) => `${x.name}${x.afterMs ? ` (+${x.afterMs} ms)` : ''}`).join(' > ')}`);
// repli : fichiers absents -> synthèse « door » seule (elle contient déjà l'ouverture)
const synthDoor = path.join(T0, 'vtc-door-v2.wav');
fs.writeFileSync(synthDoor, synth('door'));
ok(doorSequence({ door: synthDoor }).join() === 'door' && doorSequence({ door: synthDoor, 'door-open': files['door-open'] }).join() === 'door', 'repli : sans door.wav, la portière synthétique seule');
ok(wavInfo(fs.readFileSync(synthDoor)).ms > 1000, 'portière synthétique toujours disponible');

// ------------------------------------------------------------------ voix des clients
{
  const all = (id) => true;
  const used = { f: new Set(), m: new Set() };
  for (let n = 0; n < 1000; n++) for (const g of ['f', 'm']) used[g].add(clientVoice({ g, v: n, p: 'classique' }, all, 'fr_FR-siwis-medium').voice);
  const mls = [...used.f, ...used.m].filter((id) => /mls-medium#/.test(id));
  ok(!used.f.has('fr_FR-siwis-medium') && used.f.size >= 8 && used.m.size >= 8, `voix variées : ${used.f.size} de femmes, ${used.m.size} d'hommes (voix du GPS évitée)`);
  ok(mls.length >= 12 && [...used.m].every((id) => CLIENT_VOICES.m.includes(id)) && [...used.f].every((id) => CLIENT_VOICES.f.includes(id)), `${mls.length} locuteurs fr_FR-mls-medium, chacun dans la liste de son genre`);
  ok(!CLIENT_VOICES.f.some((id) => CLIENT_VOICES.m.includes(id)), 'aucune voix à la fois dans les deux genres');
  const a = clientVoice({ g: 'm', v: 417, p: 'presse' }, all, 'fr_FR-siwis-medium'), b = clientVoice({ g: 'm', v: 417, p: 'presse' }, all, 'fr_FR-siwis-medium');
  ok(a.voice === b.voice && a.rate === b.rate && a.keep, `un client garde la même voix pendant sa course (${a.voice}, ×${a.rate})`);
  const only = clientVoice({ g: 'f', v: 3, p: 'classique' }, (id) => id === 'fr_FR-tom-medium', 'fr_FR-siwis-medium');
  ok(only.voice === undefined && (only.rate >= 1.08 || only.rate <= 0.92), 'aucune voix de femme installée : voix du GPS décalée');
}

// ------------------------------------------------------------------ voix PC : ordre et délai de montée
{
  const mk = (n) => { const f = path.join(T0, n + '.wav'); fs.writeFileSync(f, synth('done')); return f; };
  const fx = { open: mk('open'), door: mk('door'), client: mk('client'), gps: mk('gps') };
  const played = [];
  const player = { available: true, play: async (f) => { played.push({ k: path.basename(f, '.wav'), t: Date.now() }); }, stop() {}, close() {} };
  const fakeTts = { available: true, voices: new Map([['fr_FR-tom-medium', {}]]), synth: async (text) => fx[text] };
  const pv = new PcVoice({ tts: fakeTts, player, isLive: () => true, enabled: () => true, volume: () => 100 });
  const ms = wavInfo(fs.readFileSync(fx.open)).ms;
  pv.sound(fx.open, false, { keep: true, after: DOOR_GAP_MS });
  pv.sound(fx.door, false, { keep: true });
  pv.announce('client', false, { voice: 'fr_FR-tom-medium', rate: 0.95, keep: true });
  pv.speak('gps', true);     // consigne urgente du GPS juste après la montée
  (async () => {
    for (let k = 0; k < 200 && played.length < 4; k++) await new Promise((r) => setTimeout(r, 50));
    ok(played.map((p) => p.k).join(' > ') === 'open > door > client > gps', `voix PC, montée : ${played.map((p) => p.k).join(' > ')}`);
    const d = played[1] ? played[1].t - played[0].t : 0;
    ok(d >= ms + DOOR_GAP_MS && d < ms + DOOR_GAP_MS + 600, `fermeture ${d} ms après le début de l'ouverture (son ${ms} ms + délai ${DOOR_GAP_MS} ms)`);
    try { fs.rmSync(T0, { recursive: true, force: true }); } catch {}
    console.log(fails ? `\n${fails} ECHEC(S)` : '\nTous les tests des sons et voix du VTC passent.');
    process.exit(fails ? 1 : 0);
  })();
}
