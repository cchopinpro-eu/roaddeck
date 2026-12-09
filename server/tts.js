'use strict';
// RoadDeck - « Voix RoadDeck » : synthèse vocale côté serveur avec Piper (TTS neuronal local, MIT).
// Piper et les voix sont installés hors du projet, dans %LOCALAPPDATA%\RoadDeck\piper :
//   piper\piper.exe (release Windows officielle) et voices\<voix>.onnx (+ .onnx.json, + .MODEL_CARD).
// Voix officielles françaises de rhasspy/piper-voices v1.0.0 (server\tools\install-piper.ps1).
// Une voix = un modèle + éventuellement un locuteur (« fr_FR-upmc-medium#pierre »).
// Un processus Piper par modèle (--json-input, locuteur passé à chaque ligne) : le modèle n'est
// chargé qu'une fois, une phrase prend ~0,1 s. Le modèle de la voix active reste ouvert ; les
// autres (écoute des voix) sont fermés après une minute sans usage. Changer de voix relance Piper.
// Les WAV sont gardés en cache disque, un dossier par voix (les annonces se répètent).
//
// Voix « en ligne » facultatives (examinateur de l'auto-école) : voix neuronales Microsoft Edge via le paquet Python
// edge-tts (pip install edge-tts, API non officielle, internet obligatoire) + ffmpeg pour le WAV. Présentes seulement si
// les deux sont installés ; pas de réseau -> repli automatique sur la voix Piper indiquée (fallback).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = process.env.ROADDECK_PIPER_DIR || path.join(process.env.LOCALAPPDATA || '', 'RoadDeck', 'piper');
const DEFAULT_VOICE = 'fr_FR-siwis-medium';
const MAX_TEXT = 300;
const IDLE_MS = 60000;
// Diction « GPS » : un peu plus lente, voix stable (moins de variation aléatoire), pause entre phrases.
const DICTION = { lengthScale: 1.1, noiseScale: 0.5, noiseW: 0.6, sentenceSilence: 0.3 };

// Phrases courantes, pré-générées au démarrage et à chaque changement de voix
const COMMON = ['Vous êtes arrivé à destination.', 'Recalcul de l’itinéraire', 'Dans 300 mètres, tournez à droite.'];
for (const a of ['Tournez à gauche', 'Tournez à droite', 'Prenez légèrement à gauche', 'Prenez légèrement à droite',
  'Tournez franchement à gauche', 'Tournez franchement à droite', 'Serrez à gauche', 'Serrez à droite', 'Faites demi-tour',
  'Prenez la sortie à droite', 'Prenez la sortie à gauche', 'Prenez la deuxième à droite', 'Prenez la deuxième à gauche',
  'Au rond-point, prenez la première sortie', 'Au rond-point, prenez la deuxième sortie', 'Au rond-point, prenez la troisième sortie',
  'Au rond-point, prenez la quatrième sortie']) COMMON.push(a + '.');

// Descriptions connues des voix officielles (le reste est lu dans .onnx.json et MODEL_CARD)
const KNOWN = {
  'fr_FR-siwis-medium': 'Siwis, femme',
  'fr_FR-siwis-low': 'Siwis, femme',
  'fr_FR-tom-medium': 'Tom, homme',
  'fr_FR-gilles-low': 'Gilles, homme',
  'fr_FR-upmc-medium#jessica': 'Jessica (UPMC), femme',
  'fr_FR-upmc-medium#pierre': 'Pierre (UPMC), homme',
  'fr_FR-mls_1840-low': 'MLS 1840',
};
// Locuteurs de fr_FR-mls-medium retenus pour les clients VTC (server/vtcprofiles.js) : genre mesuré (hauteur F0)
for (const n of [13658, 3060, 6381, 11875, 13611, 12899, 10620]) KNOWN[`fr_FR-mls-medium#${n}`] = `MLS ${n}, femme`;
for (const n of [5525, 4699, 2825, 753, 10065, 1817]) KNOWN[`fr_FR-mls-medium#${n}`] = `MLS ${n}, homme`;

// Voix en ligne connues : id RoadDeck -> voix Edge, diction et voix Piper de repli
const CLOUD = {
  'edge#fr-FR-HenriNeural': { voice: 'fr-FR-HenriNeural', label: 'Henri (Microsoft, en ligne), homme', rate: '-6%', pitch: '-2Hz', fallback: 'fr_FR-tom-medium' },
  'edge#fr-FR-DeniseNeural': { voice: 'fr-FR-DeniseNeural', label: 'Denise (Microsoft, en ligne), femme', rate: '-6%', pitch: '+0Hz', fallback: 'fr_FR-siwis-medium' },
};

const safeDir = (id) => id.replace(/[^A-Za-z0-9_.-]+/g, '_');
const ascii = (s) => s.replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// Un processus Piper pour un modèle
class Engine {
  constructor(exe, model, cfg) {
    this.exe = exe; this.model = model; this.cfg = cfg;
    this.proc = null; this.queue = []; this.buf = ''; this.last = Date.now();
    this.loadMs = 0;
  }
  params() {
    const inf = (this.cfg && this.cfg.inference) || {};
    return {
      length_scale: DICTION.lengthScale,
      noise_scale: Math.min(inf.noise_scale ?? 0.667, DICTION.noiseScale),
      noise_w: Math.min(inf.noise_w ?? 0.8, DICTION.noiseW),
      sentence_silence: DICTION.sentenceSilence,
    };
  }
  start() {
    if (this.proc) return;
    const p = this.params();
    const proc = spawn(this.exe, ['-m', this.model, '--json-input', '-q',
      '--length_scale', String(p.length_scale), '--noise_scale', String(p.noise_scale),
      '--noise_w', String(p.noise_w), '--sentence_silence', String(p.sentence_silence)], {
      cwd: path.dirname(this.exe), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    this.proc = proc;
    this.startedAt = Date.now();
    this.first = true;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        this.buf = this.buf.slice(i + 1);
        const job = this.queue.shift();   // Piper traite les lignes dans l'ordre et écrit le chemin du fichier
        if (job) { clearTimeout(job.timer); job.resolve(); }
      }
    });
    proc.stderr.on('data', () => {});
    const fail = (err) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.buf = '';
      for (const job of this.queue.splice(0)) { clearTimeout(job.timer); job.reject(err); }
    };
    proc.on('error', fail);
    proc.on('exit', () => fail(new Error('Piper s\'est arrêté')));
    proc.stdin.on('error', () => {});
  }
  run(text, speakerId, out) {
    this.last = Date.now();
    return new Promise((resolve, reject) => {
      this.start();
      const timer = setTimeout(() => {
        reject(new Error('Piper ne répond pas'));
        try { this.proc && this.proc.kill(); } catch {}
      }, 20000);
      this.queue.push({ resolve, reject, timer });
      const job = { text, output_file: out };
      if (speakerId != null) job.speaker_id = speakerId;
      // JSON en ASCII pur (accents échappés) : aucune ambiguïté d'encodage sur stdin
      this.proc.stdin.write(ascii(JSON.stringify(job)) + '\n');
    });
  }
  stop() {
    const p = this.proc;
    if (!p) return;
    try { p.stdin.end(); } catch {}
    setTimeout(() => { try { p.kill(); } catch {} }, 2000);
    this.proc = null;
    for (const job of this.queue.splice(0)) { clearTimeout(job.timer); job.reject(new Error('Piper relancé')); }
  }
}

// Voix en ligne : un processus edge-tts par phrase (MP3), converti en WAV mono 24 kHz par ffmpeg ; deux à la fois
class CloudEngine {
  constructor(py, ffmpeg, c) { this.py = py; this.ffmpeg = ffmpeg; this.c = c; this.queue = []; this.running = 0; this.last = Date.now(); }
  params() { return { edge: this.c.voice, rate: this.c.rate, pitch: this.c.pitch }; }
  start() {}
  stop() {}
  get busy() { return this.queue.length + this.running; }
  exec(exe, args, ms) {
    return new Promise((resolve, reject) => {
      const p = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      const timer = setTimeout(() => { try { p.kill(); } catch {} reject(new Error(`${path.basename(exe)} ne répond pas`)); }, ms);
      p.on('error', (e) => { clearTimeout(timer); reject(e); });
      p.on('exit', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`${path.basename(exe)} : ${err.trim().split(/\r?\n/).pop() || code}`)); });
    });
  }
  async once(text, out) {
    const mp3 = out.replace(/\.wav$/, '.mp3');
    try {
      await this.exec(this.py, ['-m', 'edge_tts', '--voice', this.c.voice, `--rate=${this.c.rate}`, `--pitch=${this.c.pitch}`, '--text', text, '--write-media', mp3], 15000);
      await this.exec(this.ffmpeg, ['-y', '-loglevel', 'error', '-i', mp3, '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', out], 15000);
    } finally { try { fs.unlinkSync(mp3); } catch {} }
  }
  run(text, _speakerId, out) {
    this.last = Date.now();
    return new Promise((resolve, reject) => { this.queue.push({ text, out, resolve, reject }); this.pump(); });
  }
  pump() {
    while (this.running < 2 && this.queue.length) {
      const j = this.queue.shift();
      this.running++;
      this.once(j.text, j.out).then(j.resolve, j.reject).finally(() => { this.running--; this.pump(); });
    }
  }
}

// edge-tts et ffmpeg installés ? (python : ROADDECK_PYTHON, sinon py puis python ; ffmpeg : ROADDECK_FFMPEG ou PATH)
function findCloudTools() {
  if (process.env.ROADDECK_NO_CLOUD_VOICE === '1') return null;
  const { spawnSync } = require('child_process');
  const ok = (exe, args) => { try { return spawnSync(exe, args, { windowsHide: true, timeout: 8000 }).status === 0; } catch { return false; } };
  const py = [process.env.ROADDECK_PYTHON, 'py', 'python'].filter(Boolean).find((p) => ok(p, ['-c', 'import edge_tts']));
  if (!py) return null;
  const ff = [process.env.ROADDECK_FFMPEG, 'ffmpeg'].filter(Boolean).find((f) => ok(f, ['-version']));
  return ff ? { py, ffmpeg: ff } : null;
}

class Tts {
  constructor(cacheDir, preferred, o = {}) {
    this.cacheDir = cacheDir;
    this.exe = path.join(ROOT, 'piper', 'piper.exe');
    this.vdir = path.join(ROOT, 'voices');
    this.voices = new Map();   // id -> { id, model, speaker, speakerId, label, quality, sampleRate, license, dataset }
    this.engines = new Map();  // modèle -> Engine
    this.inflight = new Map(); // fichier -> promesse (requêtes identiques simultanées)
    this.voice = null;
    this.stats = { generated: 0, cached: 0, errors: 0, lastMs: 0 };
    this.scan();
    this.scanCloud(o.cloud);
    this.voice = this.voices.has(preferred) ? preferred : (this.voices.has(DEFAULT_VOICE) ? DEFAULT_VOICE : (this.voices.keys().next().value || null));
    if (this.voice) fs.mkdirSync(cacheDir, { recursive: true });
    this.reaper = setInterval(() => this.reap(), 15000);
    this.reaper.unref && this.reaper.unref();
  }

  // Liste des voix françaises installées (un modèle multi-locuteurs donne une voix par locuteur)
  scan() {
    this.voices.clear();
    try {
      if (!fs.existsSync(this.exe)) return;
      const files = fs.readdirSync(this.vdir).filter((f) => /^fr_.*\.onnx$/i.test(f) && fs.existsSync(path.join(this.vdir, f + '.json'))).sort();
      for (const f of files) {
        const base = f.replace(/\.onnx$/i, '');
        let cfg = {};
        try { cfg = JSON.parse(fs.readFileSync(path.join(this.vdir, f + '.json'), 'utf8')); } catch { continue; }
        let card = '';
        try { card = fs.readFileSync(path.join(this.vdir, base + '.MODEL_CARD'), 'utf8'); } catch {}
        const license = ((card.match(/License:\s*(.+)/i) || [])[1] || '').trim();
        const dataset = ((card.match(/URL:\s*(\S+)/i) || [])[1] || '').trim();
        const common = {
          model: path.join(this.vdir, f), base,
          quality: (cfg.audio && cfg.audio.quality) || base.split('-').pop(),
          sampleRate: (cfg.audio && cfg.audio.sample_rate) || 0,
          license, dataset, cfg,
        };
        const spk = cfg.speaker_id_map || {};
        const names = Object.keys(spk);
        if ((cfg.num_speakers || 1) > 1 && names.length) {
          names.sort((a, b) => spk[a] - spk[b]);
          for (const s of names) {
            const id = `${base}#${s}`;
            this.voices.set(id, { ...common, id, speaker: s, speakerId: spk[s], speakers: names.length, label: KNOWN[id] || `${base.split('-')[1].toUpperCase()} locuteur ${s}` });
          }
        } else {
          const name = base.split('-')[1];
          this.voices.set(base, { ...common, id: base, speaker: null, speakerId: null, speakers: 1, label: KNOWN[base] || name[0].toUpperCase() + name.slice(1) });
        }
      }
    } catch {}
  }

  // Voix en ligne (jamais voix active par défaut) ; o.cloud : outils imposés (tests) ou false pour aucune
  scanCloud(tools) {
    const t = tools === false ? null : tools || findCloudTools();
    if (!t) return;
    for (const [id, c] of Object.entries(CLOUD)) {
      this.voices.set(id, { id, model: id, base: 'edge', cloud: true, py: t.py, ffmpeg: t.ffmpeg, c, speaker: null, speakerId: null, speakers: 1, label: c.label, quality: 'en ligne', sampleRate: 24000, license: 'service Microsoft Edge', dataset: '', fallback: c.fallback });
    }
  }

  get available() { return !!this.voice; }

  list() {
    return [...this.voices.values()].map((v) => ({
      id: v.id, label: v.label, model: v.base, speaker: v.speaker, speakers: v.speakers,
      quality: v.quality, sampleRate: v.sampleRate, license: v.license, dataset: v.dataset,
    }));
  }

  label(id = this.voice) {
    const v = this.voices.get(id);
    return v ? `${v.label} · ${v.quality}` : '';
  }

  engine(v) {
    let e = this.engines.get(v.model);
    if (!e) { e = v.cloud ? new CloudEngine(v.py, v.ffmpeg, v.c) : new Engine(this.exe, v.model, v.cfg); this.engines.set(v.model, e); }
    return e;
  }

  // Ferme les modèles qui ne servent plus (hors voix active)
  reap() {
    const active = this.voices.get(this.voice);
    for (const [model, e] of this.engines) {
      if (active && model === active.model) continue;
      if (Date.now() - e.last > IDLE_MS && !e.queue.length && !e.running) { e.stop(); this.engines.delete(model); }
    }
  }

  // Change la voix active : relance Piper avec le nouveau modèle, puis pré-génère les phrases courantes
  setVoice(id) {
    if (!this.voices.has(id)) return false;
    const old = this.voices.get(this.voice);
    const nv = this.voices.get(id);
    this.voice = id;
    if (old && old.model !== nv.model) {
      const e = this.engines.get(old.model);
      if (e && !e.queue.length) { e.stop(); this.engines.delete(old.model); }
    }
    this.engine(nv).start();
    this.warm(COMMON);
    return true;
  }

  file(text, id) {
    const v = this.voices.get(id);
    const p = this.engine(v).params();
    const h = crypto.createHash('sha1').update(JSON.stringify([id, p, text])).digest('hex').slice(0, 20);
    return path.join(this.cacheDir, safeDir(id), h + '.wav');
  }

  // Renvoie le chemin d'un WAV pour ce texte (généré si besoin), avec la voix active ou celle demandée
  async synth(text, id) {
    if (!this.available) throw new Error('Piper indisponible');
    id = id || this.voice;
    const v = this.voices.get(id);
    if (!v) throw new Error('voix inconnue');
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    if (!text) throw new Error('texte vide');
    const file = this.file(text, id);
    if (fs.existsSync(file)) { this.stats.cached++; return file; }
    if (this.inflight.has(file)) return this.inflight.get(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const t0 = Date.now();
    const tmp = file.replace(/\.wav$/, `.${process.pid}.${Date.now()}.tmp.wav`);
    const pr = this.engine(v).run(text, v.speakerId, tmp).then(async () => {
      // Windows : le fichier peut rester verrouillé un instant (Piper qui le ferme, antivirus)
      for (let i = 0; ; i++) {
        try { fs.renameSync(tmp, file); break; } catch (e) {
          if (i >= 20 || (e.code !== 'EBUSY' && e.code !== 'EPERM')) throw e;
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      this.stats.generated++;
      this.stats.lastMs = Date.now() - t0;
      return file;
    }).catch((e) => {
      this.stats.errors++;
      try { fs.unlinkSync(tmp); } catch {}
      // voix en ligne injoignable (pas de réseau, service changé) : voix Piper de repli, puis voix active
      if (v.cloud) {
        this.stats.cloudErrors = (this.stats.cloudErrors || 0) + 1;
        this.stats.cloudLastError = e.message;
        const fb = [v.fallback, this.voice].find((x) => x && x !== id && this.voices.has(x) && !this.voices.get(x).cloud);
        if (fb) return this.synth(text, fb);
      }
      throw e;
    }).finally(() => this.inflight.delete(file));
    this.inflight.set(file, pr);
    return pr;
  }

  // Pré-génère des phrases (sans attendre)
  warm(texts = COMMON, id = this.voice) {
    if (!this.available || !this.voices.has(id)) return;
    for (const t of texts) this.synth(t, id).catch(() => {});
  }

  close() {
    clearInterval(this.reaper);
    for (const e of this.engines.values()) e.stop();
    this.engines.clear();
  }

  info() {
    return this.available ? { voice: this.voice, label: this.label(), voices: this.voices.size, diction: DICTION, ...this.stats } : null;
  }
}

module.exports = { Tts, COMMON, DICTION, CLOUD, findCloudTools };
