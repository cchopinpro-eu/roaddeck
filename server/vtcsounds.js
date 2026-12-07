'use strict';
// RoadDeck VTC : sons courts (sonnerie de demande, portière, fin de course).
//
// Portière : VRAIS enregistrements CC0 livrés avec RoadDeck (server/sounds/vtc/, voir LISEZMOI.md et THIRD_PARTY.md) :
//   door-open.wav : ouverture (poignée, pêne, porte qui s'ouvre), ~1,05 s ;
//   door.wav      : fermeture entendue depuis l'habitacle, ~0,43 s.
// À la montée : ouverture, petit délai (le client s'installe), fermeture, puis « Bonjour… » ; à la descente :
// « Merci… », ouverture, fermeture. Les autres sons (ring.wav, done.wav) sont synthétisés ici, sauf fichier déposé.
//
// Un fichier server/sounds/vtc/<nom>.wav (WAV PCM 16 bits) REMPLACE le son synthétisé. Repli si door.wav manque : la
// synthèse ci-dessous (ouverture ET fermeture en un seul son de ~1,75 s) ; door-open.wav n'a pas de synthèse (sans lui,
// seule la portière « door » est jouée).
//
// Repli « door » (synthèse) : enregistrement imité d'une berline, entendue DE L'INTÉRIEUR de l'habitacle :
//   1. poignée et pêne qui se libèrent (deux déclics métalliques secs : modes amortis 1,2 à 5 kHz) ;
//   2. ouverture : joint qui se décolle (petit « pop » grave) et souffle d'air filtré ;
//   3. le passager s'installe (frottement de tissu très discret) ;
//   4. fermeture : choc grave amorti (modes de la tôle 60 à 700 Hz, coup de pression de l'habitacle vers 40 Hz),
//      bruit d'impact filtré, pêne qui s'enclenche (« clac » métallique + petit rebond) ;
//   5. réverbération courte d'habitacle (premières réflexions 2 à 14 ms, queue de ~0,2 s, aigus amortis).
// Niveau : crête -1,5 dBFS, puissance du choc réglée sur celle d'une phrase de Piper (volume équilibré avec la voix).

const fs = require('fs');
const path = require('path');

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function wav(samples, rate) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(clamp(samples[i], -1, 1) * 32767), 44 + i * 2);
  return buf;
}

// Générateur pseudo-aléatoire reproductible (le son est identique à chaque génération)
function prng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2147483648 - 1; }; }

// Filtres simples
function onePoleLP(x, fc, rate) { const a = 1 - Math.exp(-2 * Math.PI * fc / rate); let y = 0; const o = new Float64Array(x.length); for (let i = 0; i < x.length; i++) { y += a * (x[i] - y); o[i] = y; } return o; }
function onePoleHP(x, fc, rate) { const lp = onePoleLP(x, fc, rate); const o = new Float64Array(x.length); for (let i = 0; i < x.length; i++) o[i] = x[i] - lp[i]; return o; }
// Passe-bande (biquad RBJ, gain 0 dB au centre)
function bandpass(x, f0, q, rate) {
  const w = 2 * Math.PI * f0 / rate, al = Math.sin(w) / (2 * q), c = Math.cos(w);
  const b0 = al, b2 = -al, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  const o = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const y = (b0 * x[i] + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x[i]; y2 = y1; y1 = y; o[i] = y; }
  return o;
}

function doorSamples(rate = 44100) {
  const N = Math.round(1.75 * rate);
  const dry = new Float64Array(N);
  const rnd = prng(20261206);
  const at = (t) => Math.round(t * rate);
  // mode amorti : sinus (fréquence f, légère chute de fréquence), attaque attS, décroissance tau
  const mode = (t0, f, amp, tau, attS = 0.0008, glide = 0) => {
    const i0 = at(t0), n = Math.min(N - i0, Math.round(tau * 7 * rate));
    let ph = rnd() * Math.PI;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const ff = f * (1 - glide * (1 - Math.exp(-t / (tau * 2))));
      ph += 2 * Math.PI * ff / rate;
      dry[i0 + i] += amp * Math.min(1, t / attS) * Math.exp(-t / tau) * Math.sin(ph);
    }
  };
  // rafale de bruit filtré (passe-bas fc, passe-haut fh), attaque / décroissance exponentielles
  const burst = (t0, dur, amp, fc, fh, att, tau) => {
    const i0 = at(t0), n = Math.min(N - i0, Math.round(dur * rate));
    let x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = rnd();
    if (fc) x = onePoleLP(onePoleLP(x, fc, rate), fc, rate);
    if (fh) x = onePoleHP(x, fh, rate);
    let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]));
    for (let i = 0; i < n; i++) { const t = i / rate; dry[i0 + i] += (amp / (peak || 1)) * x[i] * Math.min(1, t / att) * Math.exp(-t / tau); }
  };
  // déclic métallique : bruit très bref + 3 modes aigus inharmoniques
  const click = (t0, amp, base) => {
    burst(t0, 0.006, amp * 0.55, 9000, 1500, 0.0002, 0.0012);
    mode(t0, base, amp * 0.45, 0.006, 0.0002);
    mode(t0, base * 1.63, amp * 0.3, 0.0045, 0.0002);
    mode(t0, base * 2.71, amp * 0.18, 0.003, 0.0002);
  };

  // 1. poignée puis pêne qui se libère
  click(0.000, 0.36, 2150);
  click(0.038, 0.52, 1480);
  mode(0.040, 240, 0.18, 0.025);                       // petit choc de la serrure dans la porte
  // 2. ouverture : le joint se décolle (pop grave) + souffle d'air
  mode(0.075, 150, 0.22, 0.03, 0.004);
  burst(0.075, 0.42, 0.12, 1100, 150, 0.05, 0.12);
  // 3. le passager s'installe : frottement de tissu, discret
  {
    const i0 = at(0.42), n = at(0.45);
    let x = new Float64Array(n); for (let i = 0; i < n; i++) x[i] = rnd();
    x = bandpass(x, 1800, 0.7, rate);
    let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]));
    for (let i = 0; i < n; i++) { const t = i / n; dry[i0 + i] += (0.035 / peak) * x[i] * Math.sin(Math.PI * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 5.3 * t)); }
    mode(0.62, 140, 0.05, 0.05, 0.02);                  // assise sur le siège
  }
  // 4. fermeture (t = 1,05 s)
  const tc = 1.05;
  // souffle d'air poussé par la porte juste avant le choc
  burst(tc - 0.09, 0.1, 0.06, 500, 60, 0.07, 0.03);
  // coup de pression de l'habitacle (demi-période ~40 Hz) et modes de la tôle / du caisson
  {
    const i0 = at(tc), n = at(0.03);
    for (let i = 0; i < n; i++) dry[i0 + i] += 0.22 * Math.sin(Math.PI * i / n) ** 2;
  }
  mode(tc, 62, 0.30, 0.085, 0.0015, 0.08);
  mode(tc, 118, 0.45, 0.06, 0.0012, 0.05);
  mode(tc, 176, 0.42, 0.045, 0.001);
  mode(tc, 268, 0.50, 0.038, 0.0008);
  mode(tc, 405, 0.38, 0.028, 0.0006);
  mode(tc, 660, 0.24, 0.018, 0.0005);
  mode(tc, 1130, 0.13, 0.01, 0.0004);
  // bruit d'impact (étouffé : entendu de l'intérieur)
  burst(tc, 0.08, 0.6, 2300, 60, 0.0006, 0.012);
  // pêne qui s'enclenche (« clac ») puis petit rebond
  click(tc + 0.006, 0.34, 2650);
  click(tc + 0.027, 0.11, 3300);
  mode(tc + 0.05, 880, 0.03, 0.02);                    // vibration de la vitre

  // 5. réverbération d'habitacle : premières réflexions + queue courte (Schroeder) sur un signal adouci
  const src = onePoleLP(dry, 3800, rate);
  const wet = new Float64Array(N);
  for (const [ms, g] of [[2.1, 0.42], [3.7, -0.33], [5.6, 0.27], [8.3, -0.2], [11.2, 0.15], [13.9, -0.11]]) {
    const d = Math.round(ms * rate / 1000);
    for (let i = d; i < N; i++) wet[i] += g * src[i - d];
  }
  const tail = new Float64Array(N);
  for (const [ms, g] of [[17.3, 0.62], [21.1, 0.6], [23.9, 0.58], [27.7, 0.56]]) {
    const d = Math.round(ms * rate / 1000);
    const buf = new Float64Array(N);
    let lp = 0;
    for (let i = 0; i < N; i++) {
      const fb = i >= d ? buf[i - d] : 0;
      lp += 0.45 * (fb - lp);                             // amortissement des aigus dans la boucle
      buf[i] = src[i] + g * lp;
      tail[i] += (i >= d ? buf[i - d] : 0) * 0.25;
    }
  }
  const out = new Float64Array(N);
  const lpDry = onePoleLP(dry, 7500, rate);              // l'habitacle coupe un peu les très hautes fréquences
  for (let i = 0; i < N; i++) out[i] = lpDry[i] + 0.32 * wet[i] + 0.18 * tail[i];
  // passe-haut 25 Hz (pas de continu), fondu de fin
  const hp = onePoleHP(out, 25, rate);
  const fade = at(0.08);
  for (let i = 0; i < fade; i++) hp[N - 1 - i] *= i / fade;
  return hp;
}

// Normalisation : crête à -1,5 dBFS ; puis la puissance maximale sur 100 ms ramenée à refRms (voix), sans dépasser
// la crête. refRms : puissance (0..1) de la voix sur 100 ms, mesurée sur des WAV de Piper (voir tools/vtc-sound.js)
function normalize(x, rate, refRms = 0.33) {
  let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
  const win = Math.round(0.1 * rate);
  let maxRms = 0, acc = 0;
  for (let i = 0; i < x.length; i++) { acc += x[i] * x[i]; if (i >= win) acc -= x[i - win] * x[i - win]; if (i >= win - 1) maxRms = Math.max(maxRms, Math.sqrt(Math.max(0, acc) / win)); }
  const gPeak = 0.89 / (peak || 1);
  const gRms = refRms / (maxRms || 1);
  const g = Math.min(gPeak, gRms);
  return Array.from(x, (v) => v * g);
}

// Saturation douce (compresse le transitoire du choc : plus de corps à crête égale, comme un enregistrement)
function soft(x, drive = 2.2) { const k = Math.tanh(drive); let p = 0; for (const v of x) p = Math.max(p, Math.abs(v)); return Array.from(x, (v) => Math.tanh(drive * v / (p || 1)) / k); }

function synth(kind, rate = 44100) {
  if (kind === 'door') return wav(normalize(soft(doorSamples(rate)), rate), rate);
  // sonnerie (carillon montant à deux notes, deux fois) et fin de course (arpège) : tons purs adoucis
  const N = Math.round((kind === 'ring' ? 1.5 : 1.2) * rate);
  const out = new Float64Array(N);
  const tone = (f, t0, dur, amp, decay) => {
    const i0 = Math.round(t0 * rate), n = Math.min(N - i0, Math.round(dur * rate));
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const env = Math.min(1, t / 0.008) * Math.exp(-t / decay);
      out[i0 + i] += amp * env * (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t));
    }
  };
  if (kind === 'ring') for (const t of [0, 0.62]) { tone(988, t, 0.5, 0.32, 0.16); tone(1319, t + 0.16, 0.6, 0.3, 0.2); }
  else { tone(784, 0, 0.5, 0.3, 0.15); tone(988, 0.12, 0.5, 0.28, 0.16); tone(1175, 0.24, 0.8, 0.28, 0.25); }
  return wav(normalize(out, rate, 0.12), rate);
}

const SOUNDS_DIR = path.join(__dirname, 'sounds', 'vtc');
const VERSION = 2;   // change quand la synthèse change (régénère le cache)

// Fichiers des sons : server/sounds/vtc/<nom>.wav s'il existe (son fourni), sinon WAV synthétisé dans dir (cache).
// « door-open » : fichier seulement (absent : pas d'entrée, la synthèse de « door » contient déjà l'ouverture).
const NAMES = ['ring', 'door-open', 'door', 'done'];
function soundFiles(dir) {
  const files = {};
  for (const k of NAMES) {
    const own = path.join(SOUNDS_DIR, `${k}.wav`);
    if (fs.existsSync(own)) { files[k] = own; continue; }
    if (k === 'door-open') continue;
    const f = path.join(dir, `vtc-${k}-v${VERSION}.wav`);
    try { if (!fs.existsSync(f)) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, synth(k)); } files[k] = f; } catch {}
  }
  return files;
}

// Sons d'une montée ou d'une descente, dans l'ordre : ouverture puis fermeture (vrais fichiers) ; si door.wav manque,
// la synthèse de « door » contient déjà l'ouverture : elle est jouée seule
const isOwn = (f) => !!f && path.dirname(f) === SOUNDS_DIR;
function doorSequence(files) { return files && isOwn(files['door-open']) && isOwn(files.door) ? ['door-open', 'door'] : ['door']; }
// Petit délai après l'ouverture (le client monte ou descend), avant la fermeture
const DOOR_GAP_MS = 450;
// Étapes d'une portière pour la voix PC : [{ name, file, afterMs }] dans l'ordre de lecture
function doorSteps(files) { return doorSequence(files).map((name) => ({ name, file: files[name], afterMs: name === 'door-open' ? DOOR_GAP_MS : 0 })); }

module.exports = { synth, soundFiles, doorSequence, doorSteps, doorSamples, normalize, SOUNDS_DIR, NAMES, DOOR_GAP_MS };
