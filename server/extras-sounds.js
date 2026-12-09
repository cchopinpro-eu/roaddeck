'use strict';
// Sons courts des packs (synthétisés ici, aucun fichier tiers) : WAV PCM 16 bits mono, mis en cache dans
// server/cache/extras/<nom>.wav. Un fichier déposé dans server/sounds/extras/<nom>.wav le remplace.
//   radar  : trois bips aigus rapprochés (approche d'un radar)
//   alerte : deux tons descendants (excès de vitesse, carburant, choc, freinage d'urgence)
//   colis  : carillon doux à deux notes (tournée proposée, colis chargé ou livré)
//   scan   : bip du scanner de colis ; carton : carton posé dans le fourgon
//   portes / claque : portes arrière ouvertes / refermées (vrais enregistrements de server/sounds/vtc)
// Niveau : crête vers -6 dBFS, plus discret que la voix.

const fs = require('fs');
const path = require('path');

const RATE = 22050;
function wav(samples) {
  const n = samples.length;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return b;
}
// Notes : [début s, durée s, fréquence Hz, amplitude] ; enveloppe attaque 8 ms, décroissance exponentielle
function tones(notes, total) {
  const out = new Float64Array(Math.ceil(total * RATE));
  for (const [t0, d, f, a] of notes) {
    const i0 = Math.floor(t0 * RATE), n = Math.floor(d * RATE);
    for (let i = 0; i < n && i0 + i < out.length; i++) {
      const t = i / RATE;
      const env = Math.min(1, t / 0.008) * Math.exp(-t * (3.2 / d));
      out[i0 + i] += a * env * (Math.sin(2 * Math.PI * f * t) + 0.18 * Math.sin(4 * Math.PI * f * t));
    }
  }
  return out;
}
// Carton posé sur le plancher du fourgon : bruit filtré très amorti + « corps » grave (choc sourd), deux rebonds légers
function thud(total = 0.42) {
  const out = new Float64Array(Math.ceil(total * RATE));
  let seed = 12345, lp = 0, lp2 = 0;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;
  for (const [t0, a] of [[0, 1], [0.11, 0.22], [0.17, 0.08]]) {
    const i0 = Math.floor(t0 * RATE);
    for (let i = 0; i0 + i < out.length; i++) {
      const t = i / RATE;
      const env = Math.min(1, t / 0.002) * Math.exp(-t * 38);
      if (env < 1e-4 && t > 0.01) break;
      lp += 0.18 * (rnd() - lp); lp2 += 0.35 * (lp - lp2);          // passe-bas : carton, pas un « pschitt »
      out[i0 + i] += a * (0.9 * lp2 * env + 0.55 * Math.sin(2 * Math.PI * 96 * t) * Math.exp(-t * 26));
    }
  }
  return out;
}
const SOUNDS = {
  radar: () => tones([[0, 0.11, 1568, 0.42], [0.16, 0.11, 1568, 0.42], [0.32, 0.16, 1568, 0.42]], 0.62),
  alerte: () => tones([[0, 0.22, 880, 0.45], [0.24, 0.32, 659, 0.45]], 0.7),
  colis: () => tones([[0, 0.5, 784, 0.3], [0.14, 0.7, 1175, 0.26]], 0.95),
  // scanner de colis : bip bref et aigu (lecture du code-barres)
  scan: () => tones([[0, 0.11, 2794, 0.3]], 0.2),
  carton: () => thud(),
};
// Vrais enregistrements réutilisés (server/sounds/vtc, CC0) : portes arrière du fourgon ouvertes / refermées
const RECORDED = { portes: path.join(__dirname, 'sounds', 'vtc', 'door-open.wav'), claque: path.join(__dirname, 'sounds', 'vtc', 'door.wav') };
const NAMES = Object.keys(SOUNDS).concat(Object.keys(RECORDED));

function synth(name) { return wav(SOUNDS[name]()); }
// Fichiers prêts à jouer (créés au premier appel) : { radar: chemin, ... }
function soundFiles(cacheDir, overrideDir = path.join(__dirname, 'sounds', 'extras')) {
  const out = {};
  for (const n of NAMES) {
    const own = path.join(overrideDir, `${n}.wav`);
    if (fs.existsSync(own)) { out[n] = own; continue; }
    if (RECORDED[n]) { if (fs.existsSync(RECORDED[n])) out[n] = RECORDED[n]; continue; }
    const f = path.join(cacheDir, `${n}.wav`);
    try {
      if (!fs.existsSync(f)) { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(f, synth(n)); }
      out[n] = f;
    } catch { /* pas de son */ }
  }
  return out;
}

module.exports = { synth, soundFiles, NAMES };
