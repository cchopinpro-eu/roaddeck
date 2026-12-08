'use strict';
// Installation automatique des mises à jour : dialogue entre le serveur et le lanceur RoadDeck.exe.
//
// Qui fait quoi :
// - le serveur sait qu'une version est publiée (server/updates.js : release GitHub, installeur RoadDeck-Setup-x.y.z.exe
//   et son .sha256) et l'affiche dans l'appli (web/update-banner.js) ;
// - le lanceur RoadDeck.exe (launcher/AutoUpdater.cs) télécharge l'installeur, vérifie son SHA-256 et le lance en mode
//   silencieux. C'est lui qui s'en charge parce que l'installeur arrête RoadDeck (donc ce serveur) pendant la mise à
//   jour : seul le lanceur peut suivre l'installation jusqu'au bout, et il sait si le jeu tourne (processus Windows).
//
// Les deux se parlent par de petits fichiers dans le dossier des mises à jour (%LOCALAPPDATA%\RoadDeck\updates),
// dont le lanceur passe le chemin au serveur dans ROADDECK_UPDATES_DIR :
//   etat.json          écrit par le lanceur (toutes les 10 s au plus tard) : { pid, at, version, auto, phase, target,
//                      progress, error, gameRunning } ; phase : idle, downloading, ready, waiting-game, installing, failed
//   installer.demande  écrit par le serveur (bouton « Installer maintenant » de l'appli), lu puis effacé par le lanceur
//   auto.demande       écrit par le serveur (réglage « Installer les mises à jour automatiquement ») : « oui » ou « non »
//
// Installation depuis les sources (dépôt git, node index.js, start-hidden.vbs : pas de ROADDECK_UPDATES_DIR, ou pas de
// install.json, ou un dossier .git) : rien de tout cela, le bandeau garde seulement le lien de téléchargement.
const fs = require('fs');
const path = require('path');

const STALE_MS = 30 * 1000; // état du lanceur plus vieux : lanceur arrêté
const PHASES = new Set(['idle', 'downloading', 'ready', 'waiting-game', 'installing', 'failed']);
const REQUEST_FILE = 'installer.demande';
const AUTO_FILE = 'auto.demande';
const STATE_FILE = 'etat.json';

// null si RoadDeck est une version installée gérée par le lanceur ; sinon la raison (« sources »)
function sourcesReason(root, dir) {
  if (!dir) return 'sources';
  try {
    if (fs.existsSync(path.join(root, '.git'))) return 'sources';
    if (!fs.existsSync(path.join(root, 'install.json'))) return 'sources';
  } catch { return 'sources'; }
  return null;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

class AutoInstall {
  // opts : { dir (ROADDECK_UPDATES_DIR), root (dossier de RoadDeck), now?(), gameLive?() (télémétrie reçue à l'instant) }
  constructor(opts = {}) {
    this.dir = opts.dir ? path.resolve(opts.dir) : null;
    this.root = opts.root || path.join(__dirname, '..');
    this.now = opts.now || Date.now;
    this.gameLive = opts.gameLive || (() => false);
    this.reason = sourcesReason(this.root, this.dir);
    this.managed = !this.reason;
  }

  // état publié par le lanceur ; null s'il est absent ou illisible
  launcherState() {
    if (!this.managed) return null;
    let s;
    try { s = JSON.parse(fs.readFileSync(path.join(this.dir, STATE_FILE), 'utf8').replace(/^﻿/, '')); } catch { return null; }
    if (!s || typeof s !== 'object') return null;
    const at = Date.parse(s.at);
    const age = this.now() - at;
    return {
      alive: Number.isFinite(at) && age >= -STALE_MS && age < STALE_MS,
      auto: s.auto !== false,
      phase: PHASES.has(s.phase) ? s.phase : 'idle',
      target: typeof s.target === 'string' ? s.target.slice(0, 40) : null,
      progress: Number.isFinite(s.progress) ? Math.max(0, Math.min(100, Math.round(s.progress))) : null,
      error: typeof s.error === 'string' && s.error ? s.error.slice(0, 300) : null,
      gameRunning: s.gameRunning === true,
    };
  }

  requested() {
    try { return this.managed && fs.existsSync(path.join(this.dir, REQUEST_FILE)); } catch { return false; }
  }

  // Vue pour l'appli (champ « install » de /api/update). update : UpdateChecker.status()
  view(update) {
    if (!this.managed) return { managed: false, reason: this.reason };
    const st = this.launcherState();
    const alive = !!(st && st.alive);
    const gameRunning = (alive && st.gameRunning) || !!this.gameLive();
    const target = update && update.available && update.setup ? update.latest : null;
    let why = null;
    if (!update || !update.available) why = null;
    else if (!target) why = 'Cette version n\'a pas d\'installeur vérifiable : téléchargez-la à la main.';
    else if (!alive) why = 'RoadDeck.exe ne répond pas : relancez RoadDeck pour installer la mise à jour.';
    else if (gameRunning) why = 'Fermez le jeu pour installer la mise à jour.';
    else if (st.phase === 'installing') why = 'Installation en cours : RoadDeck redémarre tout seul.';
    return {
      managed: true,
      launcher: alive,
      auto: st ? st.auto : true,
      phase: alive ? st.phase : null,
      target: st ? st.target : null,
      progress: alive ? st.progress : null,
      error: st ? st.error : null,
      gameRunning,
      requested: this.requested(),
      canInstall: !!target && !why,
      why,
    };
  }

  // Bouton « Installer maintenant » : { ok, status, error? }
  requestInstall(update) {
    const v = this.view(update);
    if (!v.managed) return { ok: false, status: 409, error: 'RoadDeck lancé depuis ses sources : mise à jour automatique désactivée, utilisez le lien de téléchargement.' };
    if (!update || !update.available) return { ok: false, status: 409, error: 'Aucune mise à jour à installer.' };
    if (!v.canInstall) return { ok: false, status: v.launcher ? 409 : 503, error: v.why || 'Installation impossible pour le moment.' };
    try {
      writeAtomic(path.join(this.dir, REQUEST_FILE), JSON.stringify({ version: update.latest, at: new Date(this.now()).toISOString() }));
    } catch (e) { return { ok: false, status: 500, error: 'Demande non transmise au lanceur : ' + String(e.message || e).slice(0, 120) }; }
    return { ok: true, status: 202 };
  }

  // Réglage « Installer les mises à jour automatiquement » (appliqué par le lanceur, qui le garde dans launcher.ini)
  setAuto(on) {
    if (!this.managed) return false;
    try { writeAtomic(path.join(this.dir, AUTO_FILE), on ? 'oui' : 'non'); return true; } catch { return false; }
  }
}

module.exports = { AutoInstall, sourcesReason, STALE_MS, REQUEST_FILE, AUTO_FILE, STATE_FILE };
