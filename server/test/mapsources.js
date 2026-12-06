'use strict';
// Tests des sources de la carte (mapsources.js), sans le jeu : lecture du journal du jeu, d'un profil texte,
// classement des mods (ProMods, carte autonome, mod de véhicule) et empreinte.
// Usage : node test/mapsources.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const src = require('../mapsources');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'roaddeck-mapsources-'));
const DOCS = path.join(TMP, 'Euro Truck Simulator 2');
const MOD = path.join(DOCS, 'mod');
fs.mkdirSync(MOD, { recursive: true });
for (const f of ['promods-map-v270.scs', 'promods-def-v270.scs', 'idf_map.scs', 'idf_map_extra.scs', 'truck_x.scs']) fs.writeFileSync(path.join(MOD, f), f);
const P = (f) => path.join(MOD, f);
const D = DOCS.replace(/\\/g, '/');

// --- journal du jeu (extrait anonymisé du format 1.62)
const log = [
  "00:00:01.000 : [fs] device C:/Jeux/Euro Truck Simulator 2/base.scs mounted to scs pool.",
  "00:00:40.000 : [mods] Active 2 mods (local: 2, workshop: 0)",
  "00:00:40.001 : [mods] Active local mod ancien (name: Ancien, version: 1, author: X)",
  "00:01:13.891 : New profile selected: 'Profil test'",
  "00:01:18.562 : [mods] Active 5 mods (local: 5, workshop: 0)",
  "00:01:18.562 : [mods] Active local mod promods-map-v270 (name: ProMods Map, version: 2.70, author: ProMods Team)",
  "00:01:18.562 : [mods] Active local mod promods-def-v270 (name: ProMods Definition, version: 2.70, author: ProMods Team)",
  "00:01:18.562 : [mods] Active local mod idf_map (name: Ile-de-France map, version: 0.1.7b, author: A)",
  "00:01:18.562 : [mods] Active local mod idf_map_extra (name: IDF extra, version: 1, author: A)",
  "00:01:18.562 : [mods] Active local mod truck_x (name: Camion X, version: 1.0, author: B)",
  `00:01:19.561 : [fs] device ${D}/mod/idf_map.scs mounted to mod pool.`,
  "00:01:19.561 : [mod_package_manager] Mod \"Ile-de-France map\" has been mounted. (package_name: idf_map, version: 0.1.7b, source: User mods)",
].join('\r\n');
const a = src.activeModsFromLog(log, DOCS);
ok(a && a.profile === 'Profil test', `profil du dernier bloc : ${a && a.profile}`);
ok(a && a.mods.length === 5 && a.mods[0].package === 'promods-map-v270' && a.mods[4].name === 'Camion X', `mods actifs dans l'ordre de priorité : ${a && a.mods.map((m) => m.package).join(', ')}`);
ok(a && a.mods.every((m) => m.files.length === 1), 'archive trouvée pour chaque mod (chemin du journal ou dossier mod)');

// --- profile.sii au format texte
const prof = path.join(TMP, 'profile.sii');
fs.writeFileSync(prof, 'SiiNunit\n{\nuser_profile : _nameless.1 {\n profile_name: "Test"\n active_mods: 2\n active_mods[0]: "idf_map|Ile-de-France map"\n active_mods[1]: "mod_workshop_package.00000000499A1B2C|Workshop X"\n}\n}\n');
const ap = src.activeModsFromProfile(prof);
ok(ap && ap.mods && ap.mods.length === 2 && ap.mods[1].source === 'workshop' && ap.profile === 'Test', `profil texte : ${ap && ap.mods && ap.mods.map((m) => m.source + ':' + m.package).join(', ')}`);
fs.writeFileSync(prof, Buffer.concat([Buffer.from('ScsC'), Buffer.alloc(60)]));
ok(src.activeModsFromProfile(prof).mods === null, 'profil chiffré (ScsC) : signalé, non lu');

// --- classement (inventaires simulés de map-export --probe)
const probes = new Map([
  [P('promods-map-v270.scs'), { ok: true, mbd: ['europe'], sectors: { europe: 1200 }, def: [] }],
  [P('promods-def-v270.scs'), { ok: true, mbd: [], sectors: {}, def: ['world', 'city', 'country', 'company'] }],
  [P('idf_map.scs'), { ok: true, mbd: ['idf'], sectors: { idf: 163 }, def: ['world', 'city'] }],
  [P('idf_map_extra.scs'), { ok: true, mbd: [], sectors: { idf: 4 }, def: [] }],
  [P('truck_x.scs'), { ok: true, mbd: [], sectors: {}, def: [] }],
]);
const plan = src.makePlan(a, probes);
const eu = plan.worlds.find((w) => w.id === 'europe'), idf = plan.worlds.find((w) => w.id === 'idf');
ok(plan.worlds.length === 2 && plan.worlds[0].id === 'europe', `mondes : ${plan.worlds.map((w) => w.id).join(', ')}`);
ok(eu && eu.mods.map((m) => m.package).join() === 'promods-map-v270,promods-def-v270' && /ProMods Map/.test(eu.name), `europe = jeu + ProMods (carte + définitions) : ${eu && eu.name}`);
ok(idf && idf.mods.map((m) => m.package).join() === 'idf_map,idf_map_extra', `idf = carte autonome + son complément : ${idf && idf.mods.map((m) => m.role).join(', ')}`);
ok(plan.ignored.some((m) => m.package === 'truck_x' && m.why === 'pas de carte'), 'mod de véhicule ignoré');

// sans extension de carte, un mod de définitions seul n'entre pas dans la carte
const a2 = { mods: a.mods.filter((m) => m.package !== 'promods-map-v270') };
const plan2 = src.makePlan(a2, probes);
ok(plan2.worlds[0].mods.length === 0 && plan2.worlds[0].name === 'Europe (ETS2 + DLC)', 'définitions seules sans extension : ignorées');

// archive illisible (protégée)
probes.set(P('promods-map-v270.scs'), { ok: false, mbd: [], sectors: {}, def: [] });
const plan3 = src.makePlan(a, probes);
ok(plan3.warnings.some((w) => /illisible/.test(w)) && plan3.ignored.some((m) => m.package === 'promods-map-v270'), 'archive illisible : avertissement, mod ignoré');

// --- empreinte : stable, sensible aux mods et aux archives du jeu
const GAME = path.join(TMP, 'game');
fs.mkdirSync(GAME);
for (const f of ['base.scs', 'def.scs', 'base_map.scs']) fs.writeFileSync(path.join(GAME, f), f);
ok(src.isGameDir(GAME), 'dossier de jeu reconnu (base.scs + def.scs)');
const f1 = src.fingerprint(GAME, plan), f1b = src.fingerprint(GAME, plan);
ok(f1 === f1b && /^[0-9a-f]{16}$/.test(f1), `empreinte stable : ${f1}`);
ok(src.fingerprint(GAME, plan2) !== f1, 'empreinte différente sans ProMods');
fs.writeFileSync(path.join(GAME, 'dlc_nouveau.scs'), 'x');
ok(src.fingerprint(GAME, plan) !== f1, 'empreinte différente avec un nouveau DLC');

fs.rmSync(TMP, { recursive: true, force: true });
console.log(fails ? `${fails} échec(s)` : 'tous les tests passent');
process.exit(fails ? 1 : 0);
