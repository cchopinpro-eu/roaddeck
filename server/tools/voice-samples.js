'use strict';
// Génère les échantillons de la page « Écouter les voix » (web/voix.html) pour toutes les voix Piper
// françaises installées, et mesure la latence de génération. Résultat : cache/tts/samples.json.
// Usage : cd server && node tools/voice-samples.js [--force]
const fs = require('fs');
const path = require('path');
const { Tts, DICTION } = require('../tts');

const SAMPLES = [
  'Dans 300 mètres, au rond-point, prenez la deuxième sortie, direction Saint-Denis.',
  'Vous êtes arrivé à destination.',
];
const force = process.argv.includes('--force');
const cacheDir = path.join(__dirname, '..', 'cache', 'tts');

(async () => {
  const tts = new Tts(cacheDir);
  if (!tts.available) { console.error('Piper ou voix absents'); process.exit(1); }
  const out = { generated: new Date().toISOString(), diction: DICTION, samples: SAMPLES, voices: {} };
  const loaded = new Set();
  for (const v of tts.list()) {
    const r = { loadMs: null, ms: [], audioS: [] };
    if (!loaded.has(v.model)) {
      // chargement du modèle mesuré à part (phrase jetable, hors cache)
      const t0 = Date.now();
      const f = await tts.synth(`Chargement ${Date.now()}.`, v.id);
      r.loadMs = Date.now() - t0;
      fs.unlinkSync(f);
      loaded.add(v.model);
    }
    for (const s of SAMPLES) {
      const f0 = tts.file(s, v.id);
      if (force && fs.existsSync(f0)) fs.unlinkSync(f0);
      const t0 = Date.now();
      const f = await tts.synth(s, v.id);
      r.ms.push(Date.now() - t0);
      const st = fs.statSync(f);
      r.audioS.push(Math.round(((st.size - 44) / 2 / (v.sampleRate || 22050)) * 100) / 100);
    }
    out.voices[v.id] = r;
    console.log(`${v.id.padEnd(28)} ${r.loadMs != null ? `chargement ${String(r.loadMs).padStart(5)} ms  ` : ' '.repeat(22)}phrases ${r.ms.map((m) => String(m).padStart(4)).join(' / ')} ms  audio ${r.audioS.join(' / ')} s`);
  }
  fs.writeFileSync(path.join(cacheDir, 'samples.json'), JSON.stringify(out, null, 1));
  tts.close();
  setTimeout(() => process.exit(0), 300);
})().catch((e) => { console.error(e); process.exit(1); });
