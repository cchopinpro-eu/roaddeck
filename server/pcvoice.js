'use strict';
// RoadDeck - voix sur le PC (en jeu) : le serveur suit le guidage à partir de la télémétrie et lit lui-même
// les annonces sur les haut-parleurs du PC, sans page ouverte.
// - Les annonces viennent de web/announcer.js, la même logique que l'appli (seuils, textes, recalcul, arrivée).
// - Synthèse : Piper (tts.js, cache disque). Lecture : System.Media.SoundPlayer dans un processus PowerShell
//   caché et persistant (lancé au premier besoin, fermé après 5 min sans annonce).
// - File d'attente : jamais deux annonces en même temps ; une annonce urgente vide la file et coupe la phrase en cours.
// - Volume : le WAV est recopié avec les échantillons mis à l'échelle (SoundPlayer n'a pas de réglage de volume).
// - Ne parle qu'en direct (données du jeu), jamais pour les trajets de démo.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Announcer, TEXT } = require('../web/announcer');

const IDLE_MS = 5 * 60 * 1000;
const GAP_MS = 120;            // petit silence entre deux annonces

// Durée d'un WAV PCM (ms) d'après son en-tête ; 0 si illisible
function wavInfo(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12, fmt = null, data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(off + 8), channels: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), byteRate: buf.readUInt32LE(off + 16), bits: buf.readUInt16LE(off + 22) };
    else if (id === 'data') { data = { off: off + 8, size: Math.min(size, buf.length - off - 8) }; break; }
    off += 8 + size + (size & 1);
  }
  if (!fmt || !data) return null;
  return { ...fmt, data, ms: fmt.byteRate ? Math.round((data.size / fmt.byteRate) * 1000) : 0 };
}

// Lecteur Windows : un PowerShell caché qui lit des commandes « PLAY chemin » / « STOP » sur son entrée
const PS_SCRIPT = `
$ErrorActionPreference = 'Continue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
$p = New-Object System.Media.SoundPlayer
[Console]::Out.WriteLine('READY')
while ($true) {
  $l = [Console]::In.ReadLine()
  if ($l -eq $null -or $l -eq 'QUIT') { break }
  if ($l -eq 'STOP') { try { $p.Stop() } catch {} ; continue }
  if ($l.StartsWith('PLAY ')) {
    try { $p.Stop(); $p.SoundLocation = $l.Substring(5); $p.Load(); $p.Play(); [Console]::Out.WriteLine('OK') }
    catch { [Console]::Out.WriteLine('ERR ' + $_.Exception.Message) }
  }
}
`;

class WinPlayer {
  constructor(log = () => {}) {
    this.log = log;
    this.proc = null;
    this.waiting = [];     // réponses attendues (dans l'ordre)
    this.buf = '';
    this.idle = null;
  }
  get available() { return process.platform === 'win32'; }
  start() {
    if (this.proc) return;
    const enc = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
    const proc = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', enc], {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line || line === 'READY') continue;
        const w = this.waiting.shift();
        if (!w) continue;
        if (line === 'OK') w.resolve(); else w.reject(new Error(line.replace(/^ERR\s*/, '') || 'lecture impossible'));
      }
    });
    const fail = (err) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.buf = '';
      for (const w of this.waiting.splice(0)) w.reject(err);
    };
    proc.on('error', (e) => { this.log(`[VOIX PC] lecteur indisponible : ${e.message}`); fail(e); });
    proc.on('exit', () => fail(new Error('lecteur arrêté')));
    proc.stdin.on('error', () => {});
  }
  _touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), IDLE_MS);
    this.idle.unref && this.idle.unref();
  }
  // Lance la lecture (asynchrone côté PowerShell) ; résolue quand le son démarre
  play(file) {
    return new Promise((resolve, reject) => {
      this.start();
      this._touch();
      const timer = setTimeout(() => reject(new Error('le lecteur ne répond pas')), 15000);
      this.waiting.push({ resolve: () => { clearTimeout(timer); resolve(); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.proc.stdin.write(`PLAY ${file}\n`);
    });
  }
  stop() { if (this.proc) this.proc.stdin.write('STOP\n'); }
  close() {
    clearTimeout(this.idle);
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    try { p.stdin.end('QUIT\n'); } catch {}
    setTimeout(() => { try { p.kill(); } catch {} }, 2000).unref();
  }
}

class PcVoice {
  // opts : tts (Tts), player, cacheDir, isLive() -> bool, enabled() -> bool, volume() -> 0..100, log
  constructor(opts) {
    this.tts = opts.tts;
    this.player = opts.player || new WinPlayer(opts.log);
    this.cacheDir = opts.cacheDir || null;
    this.isLive = opts.isLive || (() => true);
    this.enabled = opts.enabled || (() => true);
    this.volume = opts.volume || (() => 100);
    this.log = opts.log || (() => {});
    this.queue = [];
    this.cur = null;
    this.token = 0;
    this.wake = null;
    this.timer = null;
    this.stats = { spoken: 0, errors: 0, last: '', lastAt: null };
    this.ann = new Announcer((t, urgent) => this.onSay(t, urgent), {
      prefetch: (t) => { if (this.canSpeak()) this.tts.synth(t).catch(() => {}); },
    });
    // copies à volume réduit : refaites à chaque démarrage (elles ne servent que le temps d'une session)
    if (this.cacheDir) { try { fs.rmSync(this.cacheDir, { recursive: true, force: true }); } catch {} }
  }

  get available() { return !!(this.tts && this.tts.available && this.player && this.player.available); }
  get active() { return this.available && !!this.enabled(); }

  // Parle seulement en direct, voix PC activée, et jamais pour un trajet de démo
  canSpeak() {
    if (!this.active || !this.isLive()) return false;
    return !(this.ann.dest && this.ann.dest.source === 'demo');
  }

  // Message « route » (même message que celui envoyé aux appareils)
  route(m) { return this.ann.route(m); }
  // État de guidage à chaque tick de la boucle principale
  tick(gd, speedKmh) { this.ann.tick(gd, speedKmh); }

  onSay(text, urgent) {
    if (!this.canSpeak()) return;
    this.speak(text, urgent);
  }

  // Annonce de test (bouton « Tester » des réglages) : même en Démo
  test() {
    if (!this.available) return false;
    this.speak(TEXT.test, true);
    return true;
  }

  speak(text, urgent) {
    if (urgent) this.interrupt();
    const job = { text, file: this.tts.synth(text).then((f) => this.prepare(f)) };
    job.file.catch(() => {});
    this.queue.push(job);
    this.pump();
  }

  interrupt() {
    this.queue = [];
    this.token++;
    clearTimeout(this.timer);
    if (this.cur) {
      try { this.player.stop(); } catch {}
      this.cur = null;
    }
    if (this.wake) { const w = this.wake; this.wake = null; w(); }
  }

  pump() {
    if (this.cur || !this.queue.length) return;
    const job = this.cur = this.queue.shift();
    const tok = this.token;
    const mine = () => tok === this.token && this.cur === job;
    job.file
      .then(async ({ file, ms }) => {
        if (!mine()) return;
        await this.player.play(file);
        if (!mine()) return;
        this.stats.spoken++;
        this.stats.last = job.text;
        this.stats.lastAt = new Date().toISOString();
        await new Promise((r) => { this.wake = r; this.timer = setTimeout(r, ms + GAP_MS); });
        this.wake = null;
      })
      .catch((e) => {
        this.stats.errors++;
        this.log(`[VOIX PC] annonce non lue (${e.message}) : « ${job.text} »`);
      })
      .finally(() => {
        if (this.cur === job) { this.cur = null; this.pump(); }
      });
  }

  // WAV prêt à jouer, au volume réglé : { file, ms }
  async prepare(file) {
    const buf = await fs.promises.readFile(file);
    const info = wavInfo(buf);
    const vol = Math.max(0, Math.min(100, Math.round(+this.volume() || 0)));
    if (!info || vol >= 100 || info.bits !== 16 || info.format !== 1 || !this.cacheDir) return { file, ms: info ? info.ms : 3000 };
    const out = path.join(this.cacheDir, `${path.basename(file, '.wav')}-v${vol}.wav`);
    if (!fs.existsSync(out)) {
      const copy = Buffer.from(buf);
      const k = vol / 100;
      const end = info.data.off + info.data.size - 1;
      for (let i = info.data.off; i < end; i += 2) copy.writeInt16LE(Math.round(copy.readInt16LE(i) * k), i);
      await fs.promises.mkdir(this.cacheDir, { recursive: true });
      const tmp = out + `.${process.pid}.tmp`;
      await fs.promises.writeFile(tmp, copy);
      await fs.promises.rename(tmp, out).catch(() => {});
    }
    return { file: out, ms: info.ms };
  }

  info() {
    return { available: this.available, on: !!this.enabled(), volume: Math.round(+this.volume() || 0), speaking: !!this.cur, ...this.stats };
  }

  close() { this.interrupt(); if (this.player.close) this.player.close(); }
}

module.exports = { PcVoice, WinPlayer, wavInfo };
