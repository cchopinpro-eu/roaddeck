'use strict';
// Packs activables (server/modules.js) : registre, persistance, API /api/modules, diffusion WebSocket, garde-fous du
// pack VTC (POST /api/vtc/* refusés, écran neutre du téléphone en cabine), message « hello ».
// Usage : node test/modules.js   (lance son propre serveur de test sur le port 8191, sans HTTPS)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ 1. module seul (réglages en mémoire)
function fresh() {
  delete require.cache[require.resolve('../modules')];
  return require('../modules');
}
{
  const modules = fresh();
  ok(modules.isOn('gps') && modules.isOn('vtc') && modules.isOn('radars') && modules.isOn('carnet') && modules.isOn('classement') && modules.isOn('obs') && !modules.isOn('livreur') && !modules.isOn('autoecole') && !modules.isOn('discord') && !modules.isOn('amis'), 'avant init : états par défaut (GPS, VTC, radars, carnet, classement, OBS actifs ; livreur, auto-école, Discord, amis coupés)');
  const settings = {};
  let saves = 0;
  const sent = [];
  const changes = [];
  modules.init({ settings: () => settings, save: () => { saves++; }, broadcast: (d) => sent.push(JSON.parse(d)), log: () => {} });
  modules.onChange((id, on) => changes.push(`${id}:${on}`));
  const ids = modules.list().map((p) => p.id);
  ok(['vtc', 'livreur', 'autoecole', 'radars', 'carnet', 'obs', 'discord', 'classement', 'amis'].every((i) => ids.includes(i)), `registre complet (${ids.join(', ')})`);
  ok(modules.list().every((p) => typeof p.label === 'string' && p.label && typeof p.desc === 'string' && typeof p.on === 'boolean' && typeof p.core === 'boolean' && p.icon), 'chaque pack : libellé, description, icône, on, core');
  ok(modules.list().filter((p) => p.core).map((p) => p.id).join() === 'gps', 'seul le GPS est « core »');
  ok(modules.isOn('inconnu') === false, 'pack inconnu : coupé');

  let r = modules.set('amis', true);
  ok(r.ok && modules.isOn('amis') && settings.modules.amis === true && saves === 1, 'activer « amis » : état, settings.modules, enregistrement');
  ok(sent.length === 1 && sent[0].t === 'modules' && sent[0].type === 'modules' && sent[0].on.amis === true && sent[0].on.gps === true, 'diffusion { t/type: "modules", on: { id: bool } }');
  ok(changes.join() === 'amis:true', 'rappel onChange');
  r = modules.set('amis', true);
  ok(r.ok && sent.length === 1, 'même état : pas de nouvelle diffusion');
  r = modules.set('vtc', false);
  ok(r.ok && !modules.isOn('vtc') && settings.modules.vtc === false, 'couper le VTC');
  r = modules.set('gps', false);
  ok(!r.ok && r.status === 409 && modules.isOn('gps'), 'le GPS ne se coupe pas');
  ok(!modules.set('nimporte', true).ok && !modules.set('obs', 'oui').ok, 'pack inconnu ou valeur non booléenne refusés');

  // Discord : bloqué sans Application ID
  r = modules.set('discord', true);
  ok(!r.ok && r.status === 409 && !modules.isOn('discord'), 'Discord sans Application ID : refusé');
  ok(modules.list().find((p) => p.id === 'discord').blocked, 'Discord sans ID : raison « blocked » dans la liste');
  ok(!modules.setDiscordClientId('abc').ok, 'Application ID invalide refusé');
  r = modules.setDiscordClientId('123456789012345678');
  ok(r.ok && settings.discordClientId === '123456789012345678' && modules.isOn('discord'), 'Application ID valide : enregistré, pack activé');
  modules.setDiscordClientId('');
  ok(!settings.discordClientId && !modules.isOn('discord') && settings.modules.discord === true, 'ID effacé : pack coupé (choix gardé pour plus tard)');

  // register : un autre module peut déclarer un pack
  modules.register({ id: 'meteo', label: 'Météo', desc: 'Pluie et brouillard', icon: 'layers', def: true });
  ok(modules.isOn('meteo') && modules.list().some((p) => p.id === 'meteo'), 'register : nouveau pack, état par défaut');
  modules.register({ id: 'livreur', def: true });
  ok(modules.isOn('livreur'), 'register : état par défaut d’un pack connu modifiable');
  ok(modules.isOn('amis') && !modules.isOn('vtc'), 'register ne touche pas aux choix de l’utilisateur');

  // écran neutre du téléphone
  const ph = modules.phoneOff(512, 1008, { gameTime: 600 });
  ok(ph.startsWith('RDS1 512 1008') && ph.trim().endsWith('E') && ph.includes('10:00') && !/VTC/.test(ph), 'écran neutre du téléphone : RDS1, heure du jeu, rien de VTC');
}
{
  // persistance : un fichier de réglages relu au démarrage
  const modules = fresh();
  const settings = { modules: { vtc: false, carnet: true, obs: false } };
  modules.init({ settings: () => settings, save: () => {}, broadcast: () => {}, log: () => {} });
  ok(!modules.isOn('vtc') && modules.isOn('carnet') && !modules.isOn('obs') && modules.isOn('radars'), 'état relu depuis settings.modules (pack non choisi : état par défaut)');
}
{
  // utilisateur existant sans settings.modules : états par défaut, rien d'écrit
  const modules = fresh();
  const settings = { voice: 'x' };
  modules.init({ settings: () => settings, save: () => {}, broadcast: () => {}, log: () => {} });
  const on = modules.onMap();
  const want = { gps: true, vtc: true, radars: true, carnet: true, classement: true, obs: true, livreur: false, autoecole: false, discord: false, amis: false };
  ok(Object.entries(want).every(([k, v]) => on[k] === v), `sans settings.modules : états par défaut (${JSON.stringify(on)})`);
  ok(!('modules' in settings), 'sans settings.modules : rien n’est écrit dans les réglages');
}

// ------------------------------------------------------------------ 2. serveur réel (port de test)
const PORT = 8191, UDP = 30191;
const settingsFile = path.join(os.tmpdir(), `roaddeck-test-modules-settings-${process.pid}.json`);
const env = {
  ...process.env, ROADDECK_PORT: String(PORT), ROADDECK_UDP_PORT: String(UDP), ROADDECK_HTTPS_PORT: '0', ROADDECK_MAPGEN: '0', ROADDECK_PCVOICE: '0',
  ROADDECK_OFFLINE: '1', ROADDECK_DISCOVER: '0', ROADDECK_MDNS: '0', ROADDECK_SHORT_PORT: '0', ROADDECK_DISCORD: '0',
  ROADDECK_SETTINGS_FILE: settingsFile,
  ROADDECK_VTC_FILE: path.join(os.tmpdir(), `roaddeck-test-modules-vtc-${process.pid}.json`),
  ROADDECK_NAV_FILE: path.join(os.tmpdir(), `roaddeck-test-modules-nav-${process.pid}.json`),
  ROADDECK_LEADERBOARD_FILE: path.join(os.tmpdir(), `roaddeck-test-modules-lb-${process.pid}.json`),
};
fs.writeFileSync(settingsFile, JSON.stringify({ modules: { obs: true } }));
const req = (method, p, body) => new Promise((res, rej) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (rs) => {
    const c = []; rs.on('data', (d) => c.push(d)); rs.on('end', () => { const txt = Buffer.concat(c).toString('utf8'); let json = null; try { json = JSON.parse(txt); } catch {} res({ status: rs.statusCode, json, txt }); });
  });
  r.on('error', rej); if (data) r.end(data); else r.end();
});

(async () => {
  const srv = spawn(process.execPath, ['index.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; }); srv.stderr.on('data', (d) => { out += d; });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await req('GET', '/api/info')).status === 200; } catch {} if (!up) await sleep(500); }
  ok(up, `serveur de test sur le port ${PORT}`);
  if (!up) { console.log(out.split('\n').slice(-20).join('\n')); srv.kill(); process.exit(1); }
  try {
    const WebSocket = require('ws');
    const msgs = [];
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.on('message', (d) => { try { msgs.push(JSON.parse(d)); } catch {} });
    await new Promise((r) => ws.on('open', r));
    await sleep(400);
    const hello = msgs.find((m) => m.t === 'hello');
    ok(hello && hello.modules && hello.modules.vtc === true && hello.modules.obs === true && hello.modules.gps === true, 'hello : champ modules (état relu du fichier)');

    let g = await req('GET', '/api/modules');
    ok(g.status === 200 && Array.isArray(g.json.modules) && g.json.modules.every((m) => 'id' in m && 'label' in m && 'desc' in m && 'on' in m && 'core' in m), 'GET /api/modules : { modules: [{ id, label, desc, on, core }] }');
    ok(g.json.discord && g.json.discord.clientId === '', 'GET /api/modules : état Discord');

    const ph1 = await req('GET', '/ingame/phone.txt?w=512&h=1008');
    ok(ph1.status === 200 && / (Hors ligne|En ligne|En pause)$/m.test(ph1.txt) && !/Écran de bord/.test(ph1.txt), 'téléphone en cabine : appli VTC (pack actif)');

    let p = await req('POST', '/api/modules', { id: 'vtc', on: false });
    ok(p.status === 200 && p.json.ok && p.json.modules.find((m) => m.id === 'vtc').on === false, 'POST /api/modules {vtc, false}');
    await sleep(300);
    const wm = msgs.filter((m) => m.t === 'modules').pop();
    ok(wm && wm.type === 'modules' && wm.on.vtc === false, 'WebSocket : message modules diffusé');
    const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    ok(saved.modules && saved.modules.vtc === false && saved.modules.obs === true, 'data/settings.json : settings.modules enregistré');

    const v = await req('POST', '/api/vtc/online', { on: true });
    ok(v.status === 409 && v.json && v.json.ok === false, 'pack VTC coupé : POST /api/vtc/* refusé (409)');
    const ph2 = await req('GET', '/ingame/phone.txt?w=512&h=1008');
    ok(ph2.status === 200 && ph2.txt.startsWith('RDS1 512 1008') && !/VTC/.test(ph2.txt) && /RoadDeck/.test(ph2.txt), 'pack VTC coupé : écran neutre du téléphone');
    const n0 = msgs.filter((m) => m.t === 'vtc').length;
    await sleep(600);
    ok(msgs.filter((m) => m.t === 'vtc').length === n0, 'pack VTC coupé : plus de messages vtc');

    p = await req('POST', '/api/modules', { id: 'discord', on: true });
    ok(p.status === 409 && p.json.ok === false, 'Discord sans ID : 409');
    p = await req('POST', '/api/modules', { id: 'gps', on: false });
    ok(p.status === 409, 'GPS : impossible à couper');
    p = await req('POST', '/api/modules', { id: 'inconnu', on: true });
    ok(p.status === 404, 'pack inconnu : 404');

    p = await req('POST', '/api/modules', { id: 'vtc', on: true });
    await sleep(300);
    ok(p.status === 200 && msgs.filter((m) => m.t === 'vtc').length > n0, 'VTC réactivé : état VTC renvoyé aux appareils');
    const v2 = await req('POST', '/api/vtc/online', { on: false });
    ok(v2.status === 200, 'VTC réactivé : POST /api/vtc/* accepté');

    // pack « classement » : actif par défaut, participation coupée tant qu'aucun pseudo n'est choisi
    let lb = await req('GET', '/api/leaderboard');
    ok(lb.status === 200 && lb.json.t === 'leaderboard' && lb.json.enabled === false, 'classement (défaut) : GET /api/leaderboard, participation coupée');
    lb = await req('POST', '/api/leaderboard/send', {});
    ok(lb.status === 409 && lb.json.ok === false, 'classement sans participation : rien n’est envoyé (409)');
    await req('POST', '/api/modules', { id: 'classement', on: false });
    lb = await req('GET', '/api/leaderboard');
    const lb2 = await req('POST', '/api/leaderboard/settings', { enabled: true, pseudo: 'Routier test' });
    const lb3 = await req('GET', '/api/leaderboard/top?period=week');
    ok(lb.status === 409 && lb2.status === 409 && lb3.status === 409, 'pack classement coupé : routes /api/leaderboard* en 409');
    ok(!fs.existsSync(env.ROADDECK_LEADERBOARD_FILE), 'pack classement coupé : aucun réglage enregistré');
    await req('POST', '/api/modules', { id: 'classement', on: true });
    lb = await req('GET', '/api/leaderboard');
    ok(lb.status === 200, 'pack classement réactivé : routes de nouveau disponibles');
    ws.close();
  } catch (e) {
    ok(false, `exception : ${e.stack || e}`);
  }
  srv.kill();
  for (const f of [settingsFile, env.ROADDECK_VTC_FILE, env.ROADDECK_NAV_FILE, env.ROADDECK_LEADERBOARD_FILE]) { try { fs.unlinkSync(f); } catch {} }
  console.log(fails ? `\n${fails} échec(s)` : '\nPacks : tout est bon.');
  process.exit(fails ? 1 : 0);
})();
