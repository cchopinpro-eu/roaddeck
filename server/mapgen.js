'use strict';
// RoadDeck - génération automatique de la carte (premier lancement, jeu ou mods de carte modifiés).
//
// Au démarrage du serveur : `node tools/build-map.js --check` (processus séparé, priorité basse) donne le plan
// (jeu, mods de carte actifs, mondes) et l'empreinte des sources. Si la carte est absente, ou si son empreinte
// diffère (mise à jour du jeu, DLC, mod de carte activé/désactivé/mis à jour), la génération est lancée
// (`build-map.js --progress`) et son avancement est exposé par GET /api/mapgen (page carte.html, bandeau de
// l'appli). Une fois la carte prête, elle est rechargée à chaud (onReady : index.js relit data/map, le graphe du
// GPS, et l'appli comme l'écran en jeu voient la nouvelle version) ; s'il n'y avait pas encore de carte au
// démarrage, le serveur se relance tout seul s'il a été démarré par le lanceur (RoadDeck.bat / start.bat : code de
// sortie 75 = relance), sinon il demande un redémarrage.
//
// Pendant que le serveur tourne, mapwatch.js surveille game.log.txt : nouveau profil chargé avec une autre liste de
// mods, ou jeu lancé depuis un autre dossier -> sourcesChanged() refait la vérification (et la génération si
// l'empreinte a changé). Jamais pendant une vérification ou une génération : la demande attend la fin.
//
// ROADDECK_MAPGEN=0 : jamais de génération automatique ; =1 : toujours (par défaut : instance principale,
// port 8080, seulement). Une carte existante sans empreinte (générée à la main) n'est jamais régénérée d'office.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const BUILD = path.join(__dirname, 'tools', 'build-map.js');
const RESTART_CODE = 75;

class MapGen {
  constructor({ auto = true, mapAvailable = false, log = console.log, onReady = null } = {}) {
    this.auto = auto;
    this.mapAvailable = mapAvailable;
    this.log = log;
    this.onReady = onReady;  // carte prête : () => true si elle a été rechargée sans redémarrage
    this.trigger = null;     // dernière détection automatique { reason, at } (game.log.txt)
    this.pendingReason = ''; // détection arrivée pendant une vérification / génération
    this.failedFp = null;    // empreinte dont la génération vient d'échouer (pas de nouvel essai automatique)
    this.hot = false;        // dernière carte rechargée à chaud
    this.watching = false;   // game.log.txt surveillé
    this.autoRun = false;    // génération en cours (ou dernière) lancée par une détection dans le jeu
    this.state = 'idle';     // idle | checking | needed | running | done | uptodate | nogame | error
    this.pct = 0;
    this.step = '';
    this.detail = '';
    this.error = '';
    this.check = null;       // dernier résultat de --check
    this.lines = [];         // fin du journal de génération
    this.startedAt = 0;
    this.finishedAt = 0;
    this.restartPending = false;
    this.proc = null;
  }

  status() {
    const c = this.check || {};
    return {
      state: this.state, pct: this.pct, step: this.step, detail: this.detail, error: this.error,
      mapAvailable: this.mapAvailable, auto: this.auto, launcher: process.env.ROADDECK_LAUNCHER === '1', restartPending: this.restartPending,
      startedAt: this.startedAt || null, finishedAt: this.finishedAt || null, now: Date.now(),
      trigger: this.trigger, hot: this.hot, watching: this.watching, autoRun: this.autoRun,
      fingerprint: c.fingerprint || null, built: c.built || null,
      game: c.game || null, active: c.active || null, plan: c.plan || null, candidates: c.candidates || [], config: c.config || {},
      log: this.lines.slice(-40),
    };
  }

  _spawn(argv) {
    const p = spawn(process.execPath, [BUILD, ...argv], { cwd: __dirname, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
    return p;
  }

  // Vérifie le plan et l'empreinte ; lance la génération si besoin (et si auto)
  runCheck({ autoStart = this.auto, watched = false } = {}) {
    if (this.state === 'running' || this.state === 'checking') return Promise.resolve(this.status());
    this.state = 'checking'; this.error = '';
    return new Promise((resolve) => {
      const p = this._spawn(['--check']);
      let out = '', err = '';
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', (e) => { this.state = 'error'; this.error = e.message; resolve(this.status()); this._drain(); });
      p.on('close', () => {
        setImmediate(() => this._drain());
        let j = null;
        try { j = JSON.parse(out.trim().split(/\r?\n/).pop()); } catch {}
        if (!j) { this.state = 'error'; this.error = (err.trim().split(/\r?\n/).pop() || 'vérification impossible'); return resolve(this.status()); }
        this.check = j;
        if (!j.ok) {
          this.state = j.code === 'NOGAME' ? 'nogame' : 'error';
          this.error = j.error || '';
          this.log(`[CARTE] ${j.error}`);
        } else if (j.upToDate) {
          this.state = 'uptodate';
        } else {
          this.state = 'needed';
          const why = !this.mapAvailable ? 'carte absente' : j.built ? 'jeu ou mods de carte modifiés' : 'carte sans empreinte (générée à la main)';
          this.detail = why;
          this.log(`[CARTE] génération nécessaire : ${why} (${j.plan.worlds.map((w) => w.name).join(', ')})`);
          if (autoStart && watched && j.fingerprint && j.fingerprint === this.failedFp) this.log('[CARTE] génération déjà en échec pour ces sources : pas de nouvel essai automatique (page Carte et mods)');
          else if (autoStart && (!this.mapAvailable || j.built)) this.start({ auto: watched });
        }
        resolve(this.status());
      });
    });
  }

  start({ force = false, auto = false } = {}) {
    if (this.state === 'running') return false;
    this.autoRun = auto;
    this.state = 'running'; this.pct = 0; this.step = 'sources'; this.detail = 'démarrage'; this.error = '';
    this.lines = []; this.startedAt = Date.now(); this.finishedAt = 0;
    this.log('[CARTE] génération de la carte depuis les fichiers du jeu…');
    const p = this.proc = this._spawn(['--progress', ...(force ? ['--force'] : [])]);
    let buf = '';
    const onLine = (l) => {
      if (l.startsWith('@@progress ')) {
        try {
          const j = JSON.parse(l.slice(11));
          if (j.step !== 'error') { this.pct = j.pct; this.step = j.step; this.detail = j.detail; }
        } catch {}
        return;
      }
      if (!l.trim()) return;
      this.lines.push(l.replace(/\s+$/, ''));
      if (this.lines.length > 200) this.lines.splice(0, this.lines.length - 200);
    };
    const feed = (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('error', (e) => { this.state = 'error'; this.error = e.message; this.proc = null; });
    p.on('close', (code) => {
      if (buf) onLine(buf);
      this.proc = null;
      this.finishedAt = Date.now();
      if (code === 0) {
        this.state = 'done'; this.pct = 100; this.failedFp = null;
        this.log(`[CARTE] carte prête en ${Math.round((this.finishedAt - this.startedAt) / 1000)} s`);
        let hot = false;
        try { hot = !!(this.onReady && this.onReady() === true); } catch (e) { this.log(`[CARTE] rechargement à chaud impossible : ${e.message}`); }
        this.hot = hot;
        if (hot) {
          this.mapAvailable = true; this.restartPending = false;
          this.detail = 'nouvelle carte chargée, sans redémarrage';
          this.log('[CARTE] nouvelle carte chargée à chaud (appli, écran en jeu, GPS)');
        } else {
          this.restartPending = true;
          if (process.env.ROADDECK_LAUNCHER === '1') {
            this.detail = 'carte prête : redémarrage de RoadDeck…';
            this.log('[CARTE] redémarrage du serveur pour charger la nouvelle carte');
            setTimeout(() => process.exit(RESTART_CODE), 2500);
          } else this.detail = 'carte prête : redémarrez RoadDeck pour la charger';
        }
      } else {
        this.state = code === 4 ? 'nogame' : 'error';
        const errs = this.lines.filter((l) => /ERREUR|error|erreur/i.test(l));
        this.error = (errs.pop() || `échec de la génération (code ${code})`).replace(/^ERREUR : /, '');
        this.failedFp = (this.check && this.check.fingerprint) || null;
        this.log(`[CARTE] ${this.error}`);
      }
      setImmediate(() => this._drain());
    });
    return true;
  }

  // Sources de la carte changées pendant que le serveur tourne (mapwatch.js : nouveau profil, autres mods, autre
  // dossier du jeu) : nouvelle vérification, génération si l'empreinte a changé. Pendant une vérification ou une
  // génération, la demande est gardée pour après (une seule, la dernière).
  sourcesChanged(reason) {
    if (this.state === 'running' || this.state === 'checking') { this.pendingReason = reason; return Promise.resolve(this.status()); }
    this.pendingReason = '';
    this.trigger = { reason, at: Date.now() };
    this.log(`[CARTE] vérification de la carte : ${reason}`);
    return this.runCheck({ autoStart: true, watched: true });
  }

  _drain() {
    if (!this.pendingReason || this.state === 'running' || this.state === 'checking') return;
    const r = this.pendingReason;
    this.pendingReason = '';
    const t = setTimeout(() => this.sourcesChanged(r), 1000);
    if (t.unref) t.unref();
  }

  stop() { if (this.proc) try { this.proc.kill(); } catch {} }
}

module.exports = { MapGen, RESTART_CODE };
