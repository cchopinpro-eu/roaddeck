'use strict';
// Tous les tests qui peuvent tourner sans le jeu (intégration continue, ou avant une pull request) :
//   node test/ci.js            (= npm run test:ci)
// - les tests qui ont besoin de la carte générée (map, autoroute, ingame...) s'ignorent tout seuls si
//   data/map est absent (ou ROADDECK_MAP_DIR vide) ;
// - ROADDECK_OFFLINE=1 (posé ici) : les tests qui ont besoin du graphe d'idf-map.fr s'ignorent s'il n'est pas en
//   cache, au lieu de le télécharger ;
// - test de fumée : un serveur est lancé sur des ports de test (8093 / 30013, sans HTTPS, sans génération de
//   carte ni voix sur le PC), puis arrêté.
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const http = require('http');

const DIR = path.join(__dirname, '..');
const env = { ...process.env, ROADDECK_OFFLINE: '1' };
const TESTS = ['mapsources', 'mapwatch', 'router', 'maneuvers', 'pcvoice', 'map', 'autoroute', 'guidage-idf', 'ingame', 'ingame-scenes', 'vtc', 'vtcsounds', 'modules', 'discord', 'friends', 'recalc', 'gpspro', 'radars', 'carnet', 'livreur', 'autoecole', 'leaderboard', 'placenames', 'updates', 'autoinstall'];
const failed = [];

for (const t of TESTS) {
  console.log(`\n=== test/${t}.js`);
  const r = spawnSync(process.execPath, [path.join('test', `${t}.js`)], { cwd: DIR, env, stdio: 'inherit' });
  if (r.status !== 0) failed.push(t);
}

const PORT = 8093, UDP = 30013;
const senv = { ...env, ROADDECK_PORT: String(PORT), ROADDECK_UDP_PORT: String(UDP), ROADDECK_HTTPS_PORT: '0', ROADDECK_MAPGEN: '0', ROADDECK_PCVOICE: '0', ROADDECK_NAV_FILE: path.join(require('os').tmpdir(), `roaddeck-ci-nav-${process.pid}.json`), ROADDECK_MAP_STATE: path.join(require('os').tmpdir(), `roaddeck-ci-mapstate-${process.pid}.json`),
  ROADDECK_SETTINGS_FILE: path.join(require('os').tmpdir(), `roaddeck-ci-settings-${process.pid}.json`),
  ROADDECK_VTC_FILE: path.join(require('os').tmpdir(), `roaddeck-ci-vtc-${process.pid}.json`),
  ROADDECK_LEADERBOARD_FILE: path.join(require('os').tmpdir(), `roaddeck-ci-leaderboard-${process.pid}.json`) };
console.log(`\n=== test/smoke.js (serveur de test sur le port ${PORT})`);
// monde de carte du serveur de test : copie de data/map/state.json (le serveur de test ne doit pas le changer)
try { require('fs').copyFileSync(path.join(require('../mapdata').MAP_DIR, 'state.json'), senv.ROADDECK_MAP_STATE); } catch {}
const srv = spawn(process.execPath, ['index.js'], { cwd: DIR, env: senv, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
srv.stdout.on('data', (d) => { out += d; });
srv.stderr.on('data', (d) => { out += d; });
const up = () => new Promise((res) => http.get({ host: '127.0.0.1', port: PORT, path: '/api/info' }, (r) => { r.resume(); res(r.statusCode === 200); }).on('error', () => res(false)));
(async () => {
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) { ready = await up(); if (!ready) await new Promise((r) => setTimeout(r, 500)); }
  if (!ready) { console.log('ECHEC serveur de test injoignable\n' + out); failed.push('smoke'); }
  else {
    const r = spawnSync(process.execPath, [path.join('test', 'smoke.js'), String(PORT), '--sans-carte'], { cwd: DIR, env: senv, stdio: 'inherit' });
    if (r.status !== 0) { failed.push('smoke'); console.log(out.split('\n').slice(-30).join('\n')); }
  }
  srv.kill();
  try { require('fs').unlinkSync(senv.ROADDECK_SETTINGS_FILE); } catch {}
  try { require('fs').unlinkSync(senv.ROADDECK_VTC_FILE); } catch {}
  try { require('fs').unlinkSync(senv.ROADDECK_LEADERBOARD_FILE); } catch {}
  try { require('fs').unlinkSync(senv.ROADDECK_MAP_STATE); } catch {}
  console.log(failed.length ? `\nÉCHEC : ${failed.join(', ')}` : '\nTous les tests sans le jeu passent.');
  process.exit(failed.length ? 1 : 0);
})();
