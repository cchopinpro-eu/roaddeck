'use strict';
// Tests de la surveillance du journal du jeu (mapwatch.js) et de la régénération sans redémarrage (mapgen.js),
// sans le jeu : game.log.txt simulé dans un dossier temporaire, processus build-map.js simulés.
// Usage : node test/mapwatch.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { GameLogWatcher, LogScanner } = require('../mapwatch');
const { MapGen } = require('../mapgen');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (!fn() && Date.now() - t0 < ms) await sleep(20); return fn(); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'roaddeck-mapwatch-'));
const LOG = path.join(TMP, 'game.log.txt');

// --- extraits de journal (format 1.5x, anonymisés)
const start = (t = '00:00:01.000', dir = 'C:/Jeux/Euro Truck Simulator 2') => [
  `${t} : [fs] device ${dir}/base.scs mounted to scs pool.`,
  `${t} : [fs] device ${dir}/def.scs mounted to scs pool.`,
];
const profile = (t, name, mods) => [
  `${t} : New profile selected: '${name}'`,
  `${t} : [mods] Active ${mods.length} mods (local: ${mods.length}, workshop: 0)`,
  ...mods.map((m) => `${t} : [mods] Active local mod ${m} (name: ${m}, version: 1, author: X)`),
  `${t} : [mod_package_manager] fin du bloc`,
];
const write = (lines) => fs.writeFileSync(LOG, lines.join('\r\n') + '\r\n');
const append = (lines) => fs.appendFileSync(LOG, lines.join('\r\n') + '\r\n');

(async () => {
  // --- analyse : blocs coupés entre deux lectures, liste inchangée, horodatage qui revient en arrière
  {
    const sc = new LogScanner();
    const txt = [...start(), ...profile('00:01:00.000', 'A', ['truck_x', 'promods'])].join('\r\n') + '\r\n';
    const cut = txt.indexOf('promods') + 3;
    const e1 = sc.feed(txt.slice(0, cut)).events, e2 = sc.feed(txt.slice(cut)).events;
    const all = [...e1, ...e2].filter((e) => e.type === 'mods');
    ok(all.length === 1 && all[0].sig === 'local:truck_x|local:promods' && all[0].profile === 'A', `bloc coupé en deux lectures : ${all.map((e) => e.sig).join(' ; ')}`);
    const e3 = sc.feed(profile('00:02:00.000', 'A', ['truck_x', 'promods']).join('\n') + '\n').events.filter((e) => e.type === 'mods');
    ok(e3.length === 1 && e3[0].changed === false, 'même liste de mods rechargée : pas de changement');
    const e4 = sc.feed(profile('00:03:00.000', 'B', ['grand_utopia']).join('\n') + '\n').events.filter((e) => e.type === 'mods');
    ok(e4.length === 1 && e4[0].changed === true && e4[0].profile === 'B', 'autre liste de mods : changement');
    ok(sc.feed('00:00:02.000 : nouveau lancement\n').rewind === true, 'horodatage revenu à zéro : fichier réécrit');
    const e5 = new LogScanner().feed(profile('00:00:10.000', 'C', []).join('\n') + '\n').events;
    ok(e5.length === 1 && e5[0].count === 0, 'bloc « Active 0 mods » terminé tout de suite');
  }

  // --- surveillance d'un vrai fichier (sondage 40 ms, anti-rebond 120 ms)
  const calls = [];
  let cfg = {};
  write([...start(), ...profile('00:01:00.000', 'Profil', ['truck_x'])]);
  const w = new GameLogWatcher({ file: LOG, interval: 40, debounce: 120, config: () => cfg, onChange: (reason, ev) => calls.push({ reason, ev }) }).start();
  await sleep(250);
  ok(calls.length === 0, 'démarrage : le journal existant ne déclenche rien');

  append(profile('00:05:00.000', 'Profil', ['truck_x']));
  await sleep(300);
  ok(calls.length === 0, 'profil rechargé avec les mêmes mods : rien');

  append(profile('00:06:00.000', 'Profil', ['truck_x', 'grand_utopia']));
  ok(await until(() => calls.length === 1), `mod de carte activé : vérification demandée (${calls[0] && calls[0].reason})`);
  ok(calls[0] && /Profil/.test(calls[0].reason), 'la raison cite le profil');

  // rafale : trois chargements en moins de l'anti-rebond -> un seul appel
  append(profile('00:07:00.000', 'Profil', ['a']));
  await sleep(50);
  append(profile('00:07:01.000', 'Profil', ['b']));
  await sleep(50);
  append(profile('00:07:02.000', 'Profil', ['c']));
  await sleep(500);
  ok(calls.length === 2 && calls[1].ev.sig === 'local:c', `rafale de chargements : un seul appel, avec la dernière liste (${calls.length - 1})`);

  // jeu relancé : fichier réécrit (plus court), même liste -> rien ; puis autre liste -> appel
  write([...start(), ...profile('00:00:30.000', 'Profil', ['c'])]);
  await sleep(400);
  ok(calls.length === 2, 'jeu relancé avec les mêmes mods : rien');
  // fichier réécrit plus long que l'ancien (relu depuis le début grâce à l'horodatage)
  write([...start(), ...Array.from({ length: 400 }, (_, i) => `00:00:05.${String(i).padStart(3, '0')} : ligne de démarrage ${i}`), ...profile('00:00:40.000', 'Autre', ['paris_suburbs'])]);
  ok(await until(() => calls.length === 3), `jeu relancé avec un autre profil : vérification demandée (${calls[2] && calls[2].reason})`);

  // autre dossier du jeu
  append(start('00:01:00.000', 'D:/SteamLibrary/steamapps/common/Euro Truck Simulator 2'));
  ok(await until(() => calls.length === 4 && calls[3].ev.type === 'gamedir'), 'jeu lancé depuis un autre dossier : vérification demandée');

  // choix manuel (map-config.json) : la liste du jeu n'est pas suivie
  cfg = { mods: ['C:/x/mod.scs'] };
  append(profile('00:09:00.000', 'Profil', ['tout_autre']));
  await sleep(400);
  ok(calls.length === 4, 'mods choisis à la main : nouvelle liste du jeu ignorée');
  w.stop();

  // --- MapGen : vérification gardée pour après une génération, rechargement à chaud, échec non répété
  const procs = [];
  const fake = (argv) => {
    const p = new EventEmitter();
    p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
    p.argv = argv;
    procs.push(p);
    return p;
  };
  const check = (fp, built = 'ancienne') => JSON.stringify({ ok: true, upToDate: false, fingerprint: fp, built, plan: { worlds: [{ name: 'Europe' }, { name: 'Grand Utopia' }] } });
  let reloads = 0;
  const mg = new MapGen({ auto: true, mapAvailable: true, log: () => {}, onReady: () => { reloads++; return true; } });
  mg._spawn = fake;

  mg.state = 'running';
  mg.sourcesChanged('nouvelle liste de mods actifs');
  ok(procs.length === 0 && mg.pendingReason, 'génération en cours : la vérification attend');
  mg.state = 'done';
  mg._drain();
  ok(await until(() => procs.length === 1, 2500) && procs[0].argv[0] === '--check', 'génération finie : vérification lancée ensuite');
  procs[0].stdout.emit('data', check('fp2') + '\n');
  procs[0].emit('close', 0);
  ok(await until(() => procs.length === 2) && procs[1].argv[0] === '--progress' && mg.state === 'running' && mg.status().autoRun === true, 'empreinte changée : génération lancée seule');
  mg.sourcesChanged('encore une liste');
  ok(procs.length === 2 && mg.pendingReason === 'encore une liste', 'nouvelle détection pendant la génération : gardée pour après');
  mg.pendingReason = '';
  procs[1].emit('close', 0);
  ok(mg.state === 'done' && mg.hot && !mg.restartPending && reloads === 1, `carte prête : rechargée à chaud, pas de redémarrage (${mg.detail})`);
  const st = mg.status();
  ok(st.hot === true && st.trigger && /liste/.test(st.trigger.reason) && typeof st.now === 'number', 'état exposé : hot, trigger, now');

  // échec de génération : la même empreinte n'est pas régénérée en boucle à chaque détection
  mg.sourcesChanged('liste X');
  await until(() => procs.length === 3);
  procs[2].stdout.emit('data', check('fp3') + '\n'); procs[2].emit('close', 0);
  await until(() => procs.length === 4);
  procs[3].emit('close', 1);
  ok(mg.state === 'error' && mg.failedFp === 'fp3', 'génération en échec : empreinte retenue');
  mg.sourcesChanged('liste X encore');
  await until(() => procs.length === 5);
  procs[4].stdout.emit('data', check('fp3') + '\n'); procs[4].emit('close', 0);
  await sleep(100);
  ok(procs.length === 5 && mg.state === 'needed', 'même empreinte après un échec : pas de nouvel essai automatique');

  // pas de carte au démarrage : relance comme avant (pas de rechargement à chaud possible)
  const mg2 = new MapGen({ auto: true, mapAvailable: false, log: () => {}, onReady: () => false });
  mg2._spawn = fake;
  mg2.start();
  procs[5].emit('close', 0);
  ok(mg2.state === 'done' && mg2.restartPending && !mg2.hot, 'première carte : redémarrage demandé (comme avant)');

  // MapData.reload() : nouvelle version et nouveaux mondes relus sans redémarrage (data/map simulé)
  const MAPDIR = path.join(TMP, 'map');
  fs.mkdirSync(MAPDIR);
  const worlds = (gen, ids) => fs.writeFileSync(path.join(MAPDIR, 'worlds.json'), JSON.stringify({ generated: gen, worlds: ids.map((id) => ({ id, name: id, presence: `${id}/presence.bin.gz` })) }));
  worlds('v1', ['europe']);
  process.env.ROADDECK_MAP_DIR = MAPDIR;
  const { MapData } = require('../mapdata');
  const md = new MapData();
  ok(md.version === 'v1' && md.worlds.length === 1, 'carte de départ : v1, un monde');
  worlds('v2', ['europe', 'grand_utopia']);
  ok(md.reload() && md.version === 'v2' && md.byId.has('grand_utopia') && md.world === 'europe', `carte régénérée relue à chaud : ${md.version}, ${md.worlds.map((w) => w.id).join(', ')}`);

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fails ? `\n${fails} échec(s)` : '\nTous les tests de surveillance du journal passent.');
  process.exit(fails ? 1 : 0);
})();
