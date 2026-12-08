'use strict';
// Tests du dialogue serveur <-> lanceur pour l'installation automatique (server/autoinstall.js), sans lanceur ni réseau :
// version installée ou sources, état publié par le lanceur, « Installer maintenant » refusé pendant que le jeu tourne.
// Usage : node test/autoinstall.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AutoInstall, sourcesReason, STALE_MS, REQUEST_FILE, AUTO_FILE, STATE_FILE } = require('../autoinstall');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'roaddeck-autoinstall-'));

// version installée : install.json ; sources : dépôt git
const installed = path.join(TMP, 'installe');
fs.mkdirSync(installed);
fs.writeFileSync(path.join(installed, 'install.json'), '{"version":"1.4.0"}');
const repo = path.join(TMP, 'depot');
fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
fs.writeFileSync(path.join(repo, 'install.json'), '{}');
const bare = path.join(TMP, 'sources');
fs.mkdirSync(bare);
const dir = path.join(TMP, 'updates');

const update = (extra = {}) => ({ available: true, current: '1.4.0', latest: '1.4.1', setup: { name: 'RoadDeck-Setup-1.4.1.exe', url: 'https://github.com/cchopinpro-eu/roaddeck/releases/download/v1.4.1/RoadDeck-Setup-1.4.1.exe', sha256Url: 'x' }, ...extra });
let t = Date.parse('2026-12-08T20:00:00Z');
const now = () => t;
const writeState = (s) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, STATE_FILE), '﻿' + JSON.stringify({ pid: 1, version: '1.4.0', auto: true, phase: 'ready', target: '1.4.1', gameRunning: false, at: new Date(t).toISOString(), ...s })); };

// --- installation depuis les sources : jamais d'installation automatique
ok(sourcesReason(installed, null) === 'sources', 'sans ROADDECK_UPDATES_DIR (node index.js, start-hidden.vbs) : sources');
ok(sourcesReason(repo, dir) === 'sources', 'dépôt git, même avec un dossier de mises à jour : sources');
ok(sourcesReason(bare, dir) === 'sources', 'sans install.json : sources');
ok(sourcesReason(installed, dir) === null, 'version installée lancée par RoadDeck.exe : gérée');
let ai = new AutoInstall({ dir, root: repo, now });
let v = ai.view(update());
ok(v.managed === false && v.reason === 'sources', 'sources : vue « managed: false » (le bandeau garde le lien)');
let r = ai.requestInstall(update());
ok(!r.ok && r.status === 409 && !fs.existsSync(path.join(dir, REQUEST_FILE)), 'sources : « Installer maintenant » refusé, rien d\'écrit');
ok(ai.setAuto(true) === false && !fs.existsSync(path.join(dir, AUTO_FILE)), 'sources : réglage automatique refusé');

// --- version installée
ai = new AutoInstall({ dir, root: installed, now });
v = ai.view(update());
ok(v.managed && !v.launcher && !v.canInstall && /RoadDeck\.exe/.test(v.why), 'lanceur sans état publié : bouton désactivé, message clair');
r = ai.requestInstall(update());
ok(!r.ok && r.status === 503, 'lanceur absent : 503');
writeState({});
v = ai.view(update());
ok(v.launcher && v.phase === 'ready' && v.auto && v.canInstall && !v.why && !v.gameRunning, 'lanceur prêt, jeu fermé : « Installer maintenant » possible');
writeState({ gameRunning: true, phase: 'waiting-game' });
v = ai.view(update());
ok(!v.canInstall && v.gameRunning && /Fermez le jeu/.test(v.why), 'jeu lancé (vu par le lanceur) : bouton désactivé, « Fermez le jeu »');
r = ai.requestInstall(update());
ok(!r.ok && r.status === 409 && /Fermez le jeu/.test(r.error) && !fs.existsSync(path.join(dir, REQUEST_FILE)), 'jeu lancé : demande refusée, rien n\'est transmis au lanceur');
writeState({});
let live = true;
ai = new AutoInstall({ dir, root: installed, now, gameLive: () => live });
v = ai.view(update());
ok(!v.canInstall && v.gameRunning, 'jeu lancé (télémétrie reçue) : bouton désactivé aussi');
live = false;
v = ai.view(update());
ok(v.canInstall, 'jeu fermé : bouton actif');
r = ai.requestInstall(update());
ok(r.ok && r.status === 202 && JSON.parse(fs.readFileSync(path.join(dir, REQUEST_FILE), 'utf8')).version === '1.4.1', 'demande transmise au lanceur (installer.demande)');
ok(ai.view(update()).requested, 'demande en attente visible dans la vue');
fs.unlinkSync(path.join(dir, REQUEST_FILE));
writeState({ phase: 'installing' });
v = ai.view(update());
ok(!v.canInstall && v.phase === 'installing' && /Installation en cours/.test(v.why), 'installation en cours : pas de seconde demande');
writeState({ phase: 'downloading', progress: 42.4 });
v = ai.view(update());
ok(v.phase === 'downloading' && v.progress === 42 && v.canInstall, 'téléchargement en cours : avancement, demande possible (installée dès la fin)');
writeState({ phase: 'failed', error: 'L\'installation de la mise à jour a échoué (code 1).' });
v = ai.view(update());
ok(v.phase === 'failed' && /échoué/.test(v.error) && v.canInstall, 'échec : message du lanceur, nouvel essai possible à la main');
writeState({ phase: 'n-importe-quoi' });
ok(ai.view(update()).phase === 'idle', 'phase inconnue : « idle »');
writeState({});
t += STALE_MS + 1000;
v = ai.view(update());
ok(!v.launcher && !v.canInstall && v.phase === null, 'état du lanceur périmé (plus de 30 s) : lanceur considéré arrêté');
t -= STALE_MS + 1000;
fs.writeFileSync(path.join(dir, STATE_FILE), '{ illisible');
ok(!ai.view(update()).launcher, 'état illisible : lanceur considéré arrêté');
writeState({});
v = ai.view(update({ setup: null }));
ok(!v.canInstall && /installeur vérifiable/.test(v.why), 'release sans installeur vérifiable : pas de bouton (lien seulement)');
v = ai.view({ available: false, current: '1.4.1', latest: '1.4.1', setup: null });
ok(!v.canInstall && v.why === null, 'à jour : rien à proposer');
r = ai.requestInstall({ available: false });
ok(!r.ok && r.status === 409, 'à jour : demande refusée');

// --- réglage automatique
ok(ai.setAuto(false) && fs.readFileSync(path.join(dir, AUTO_FILE), 'utf8') === 'non', 'réglage « non » transmis au lanceur (auto.demande)');
ok(ai.setAuto(true) && fs.readFileSync(path.join(dir, AUTO_FILE), 'utf8') === 'oui', 'réglage « oui » transmis au lanceur');
writeState({ auto: false });
ok(ai.view(update()).auto === false, 'réglage lu dans l\'état du lanceur');
ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), 'écritures atomiques : pas de fichier temporaire laissé');

fs.rmSync(TMP, { recursive: true, force: true });
console.log(fails ? `\n${fails} échec(s)` : '\nTous les tests du dialogue serveur <-> lanceur passent.');
process.exit(fails ? 1 : 0);
