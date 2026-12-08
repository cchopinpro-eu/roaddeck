'use strict';
// RoadDeck - sources de la carte générée : dossier du jeu, mods de carte actifs, plan d'export, empreinte.
//
// Utilisé par tools/build-map.js (génération) et par mapgen.js (vérification au démarrage du serveur, puis à chaque
// nouvelle liste de mods détectée dans game.log.txt par mapwatch.js).
// Tout est en LECTURE SEULE : rien n'est jamais écrit dans le dossier du jeu, ni dans Documents.
//
// - Dossier du jeu : --game / ROADDECK_GAME_DIR / data/map-config.json (gameDir), sinon le dernier dossier monté
//   d'après game.log.txt, les bibliothèques Steam (registre + libraryfolders.vdf), la clé de désinstallation
//   Steam de l'appli 227300, puis quelques emplacements courants (C:\Games\..., D:\SteamLibrary\...).
// - Mods actifs (profil chargé en dernier) : bloc « [mods] Active N mods » de game.log.txt (texte clair, écrit
//   par le jeu à chaque chargement de profil, dans l'ordre de priorité, mods locaux et Workshop) ; sinon
//   active_mods d'un profile.sii au format texte (SiiNunit). Les profile.sii chiffrés (ScsC) ou binaires (BSII),
//   cas par défaut, ne sont pas décodés (voir docs/technique.md) : le choix manuel prend alors le relais
//   (data/map-config.json, page carte.html).
// - Classement des mods (map-export --probe) : carte autonome (map/<monde>.mbd autre que europe, ex. Paris
//   Suburbs -> monde « idf », exporté à part), extension de la carte Europe (secteurs map/europe/*.base, ex.
//   ProMods, Road Connection : fusionnés au monde « europe »), définitions de carte seules (def/world, city,
//   country : ajoutées au monde europe), ou sans rapport avec la carte (ignoré).
// - Empreinte : version de l'outil + archives du jeu + archives des mods retenus (nom, taille, date). Une carte
//   dont l'empreinte diffère est à régénérer.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

// À incrémenter quand le format des données produites par build-map.js change (force une régénération).
const MAP_TOOL_VERSION = 4; // 4 : carte v2 (vt/ RDT2, poi.json, labels.json ; export avec points de carte, courbes et surimpressions)
const BASE_WORLD = 'europe';
const APP_ID = '227300'; // Euro Truck Simulator 2 sur Steam

const SERVER_DIR = __dirname;
const CONFIG_FILE = path.join(SERVER_DIR, 'data', 'map-config.json');
const LOCAL = process.env.ROADDECK_HOME || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'RoadDeck');

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch { return {}; }
}
function writeConfig(c) {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2));
}

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const isGameDir = (d) => !!d && (exists(path.join(d, 'base_map.scs')) || exists(path.join(d, 'base.scs'))) && exists(path.join(d, 'def.scs'));

// Valeur d'une clé du registre Windows (reg.exe, sans dépendance) ; null si absente ou hors Windows.
function regQuery(key, value) {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('reg', ['query', key, '/v', value], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).toString('utf8');
    const m = out.match(new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+REG_\\w+\\s+(.*)$`, 'mi'));
    if (!m) return null;
    return m[1].trim().replace(/%([^%]+)%/g, (a, v) => process.env[v] || a);
  } catch { return null; }
}

// Dossier « Documents » réel (souvent redirigé vers OneDrive), puis dossier utilisateur du jeu.
function documentsDir() {
  return regQuery('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', 'Personal')
    || regQuery('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders', 'Personal')
    || path.join(os.homedir(), 'Documents');
}
function userDir() {
  if (process.env.ROADDECK_ETS2_DOCS) return process.env.ROADDECK_ETS2_DOCS;
  const c = [path.join(documentsDir(), 'Euro Truck Simulator 2'), path.join(os.homedir(), 'Documents', 'Euro Truck Simulator 2'), path.join(os.homedir(), 'OneDrive', 'Documents', 'Euro Truck Simulator 2')];
  return c.find(exists) || c[0];
}

function steamDir() {
  const p = regQuery('HKCU\\Software\\Valve\\Steam', 'SteamPath') || regQuery('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath');
  return p ? path.normalize(p) : null;
}
// Bibliothèques Steam (libraryfolders.vdf), avec l'indication de celles qui contiennent ETS2.
function steamLibraries() {
  const s = steamDir();
  if (!s) return [];
  const libs = [{ path: s, hasGame: false }];
  try {
    const vdf = fs.readFileSync(path.join(s, 'steamapps', 'libraryfolders.vdf'), 'utf8');
    // blocs "N" { "path" "..." ... "apps" { "227300" "..." } }
    const re = /"path"\s+"([^"]+)"([\s\S]*?)(?="path"|$)/g;
    let m;
    while ((m = re.exec(vdf))) {
      const p = path.normalize(m[1].replace(/\\\\/g, '\\'));
      const hasGame = new RegExp(`"${APP_ID}"`).test(m[2]);
      const o = libs.find((l) => l.path.toLowerCase() === p.toLowerCase());
      if (o) o.hasGame = o.hasGame || hasGame; else libs.push({ path: p, hasGame });
    }
  } catch {}
  return libs;
}

// game.log.txt : texte clair, réécrit à chaque lancement du jeu.
function readGameLog(docs) {
  try { return fs.readFileSync(path.join(docs || userDir(), 'game.log.txt'), 'latin1'); } catch { return ''; }
}
function gameDirFromLog(log) {
  const m = [...log.matchAll(/\[fs\] device (.+?)[\\/](?:base|base_map|def)\.scs mounted/g)].pop();
  return m ? path.normalize(m[1]) : null;
}

// Dossier du jeu : { dir, via } ou { dir: null, tried: [...] }
function findGameDir(opts = {}) {
  const cfg = opts.config || readConfig();
  const tried = [];
  const tryDir = (d, via) => { if (!d) return null; tried.push(d); return isGameDir(d) ? { dir: path.normalize(d), via } : null; };
  let r = tryDir(opts.game, 'option --game') || tryDir(process.env.ROADDECK_GAME_DIR, 'ROADDECK_GAME_DIR') || tryDir(cfg.gameDir, 'réglage (map-config.json)');
  if (r) return r;
  r = tryDir(gameDirFromLog(readGameLog(opts.docs)), 'journal du jeu (game.log.txt)');
  if (r) return r;
  const libs = steamLibraries();
  for (const l of libs.filter((x) => x.hasGame).concat(libs.filter((x) => !x.hasGame))) {
    r = tryDir(path.join(l.path, 'steamapps', 'common', 'Euro Truck Simulator 2'), 'bibliothèque Steam');
    if (r) return r;
  }
  r = tryDir(regQuery(`HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Steam App ${APP_ID}`, 'InstallLocation'), 'registre (Steam)');
  if (r) return r;
  for (const drive of ['C', 'D', 'E', 'F']) {
    for (const p of ['Games\\Euro Truck Simulator 2', 'SteamLibrary\\steamapps\\common\\Euro Truck Simulator 2', 'Program Files (x86)\\Steam\\steamapps\\common\\Euro Truck Simulator 2', 'Program Files\\Euro Truck Simulator 2', 'Euro Truck Simulator 2']) {
      r = tryDir(`${drive}:\\${p}`, 'emplacement courant');
      if (r) return r;
    }
  }
  return { dir: null, tried: [...new Set(tried)] };
}

// Dossiers du Workshop Steam d'ETS2 (un sous-dossier par mod, nommé par son identifiant décimal).
function workshopDirs() {
  return steamLibraries().map((l) => path.join(l.path, 'steamapps', 'workshop', 'content', APP_ID)).filter(exists);
}
// Archives d'un mod du Workshop : .scs du dossier, ou du sous-dossier de version le plus récent (versions.sii).
function workshopArchives(id) {
  let dec = String(id);
  const hx = /^(?:mod_workshop_package\.)?([0-9a-f]{16})$/i.exec(dec);
  if (hx) dec = BigInt('0x' + hx[1]).toString();
  for (const w of workshopDirs()) {
    const d = path.join(w, dec);
    if (!exists(d)) continue;
    let files = fs.readdirSync(d).filter((f) => /\.(scs|zip)$/i.test(f)).map((f) => path.join(d, f));
    if (!files.length) {
      const subs = fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      for (const s of subs.reverse()) {
        files = fs.readdirSync(path.join(d, s)).filter((f) => /\.(scs|zip)$/i.test(f)).map((f) => path.join(d, s, f));
        if (files.length) break;
      }
    }
    if (files.length) return files;
  }
  return [];
}

// Mods actifs d'après le dernier bloc « [mods] Active N mods » de game.log.txt, dans l'ordre de priorité
// (le premier l'emporte, comme dans le gestionnaire de mods du jeu).
function activeModsFromLog(log, docs) {
  const lines = log.split(/\r?\n/);
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/\[mods\] Active \d+ mods/.test(lines[i])) { start = i; break; }
  if (start < 0) return null;
  let profile = null;
  for (let i = start; i >= 0 && i > start - 200; i--) { const m = /New profile selected: '(.*)'/.exec(lines[i]); if (m) { profile = m[1]; break; } }
  const mods = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = /\[mods\] Active (local|workshop) mod (.+?) \(name: (.*?), version: (.*?)(?:, author: .*)?\)\s*$/.exec(lines[i]);
    if (!m) { if (mods.length) break; continue; }
    mods.push({ source: m[1], package: m[2], name: m[3] || m[2], version: m[4] || '' });
  }
  // chemins exacts : lignes « device <chemin> mounted to mod pool » suivies de « (package_name: X ... ) »
  const paths = new Map();
  let lastDev = null;
  for (let i = start; i < lines.length; i++) {
    const d = /\[fs\] device (.+?) mounted to mod pool/.exec(lines[i]);
    if (d) { lastDev = d[1]; continue; }
    const p = /has been mounted\. \(package_name: (.+?), version:/.exec(lines[i]);
    if (p && lastDev) { if (!paths.has(p[1])) paths.set(p[1], []); paths.get(p[1]).push(path.normalize(lastDev)); lastDev = null; }
  }
  const modDir = path.join(docs, 'mod');
  for (const m of mods) {
    let files = paths.get(m.package) || [];
    if (!files.length && m.source === 'local') for (const ext of ['.scs', '.zip']) { const f = path.join(modDir, m.package + ext); if (exists(f)) files.push(f); }
    if (!files.length && m.source === 'workshop') files = workshopArchives(m.package);
    m.files = files.filter((f) => exists(f) && fs.statSync(f).isFile());
  }
  return { via: 'game.log.txt', profile, mods };
}

// Profils : Documents\...\profiles, steam_profiles, et Steam Cloud (userdata\<compte>\227300\remote\profiles).
function profileFiles(docs) {
  const dirs = [path.join(docs, 'profiles'), path.join(docs, 'steam_profiles')];
  const s = steamDir();
  if (s) {
    try { for (const u of fs.readdirSync(path.join(s, 'userdata'))) dirs.push(path.join(s, 'userdata', u, APP_ID, 'remote', 'profiles')); } catch {}
  }
  const out = [];
  for (const d of dirs) {
    let subs = [];
    try { subs = fs.readdirSync(d); } catch { continue; }
    for (const p of subs) {
      const f = path.join(d, p, 'profile.sii');
      try { out.push({ file: f, mtime: fs.statSync(f).mtimeMs, hexName: p }); } catch {}
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}
// active_mods d'un profile.sii au format texte. Renvoie { format } seul si le fichier est chiffré ou binaire.
function activeModsFromProfile(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return null; }
  const magic = buf.subarray(0, 4).toString('latin1');
  if (magic === 'ScsC') return { via: file, format: 'chiffré (ScsC)', mods: null };
  if (magic === 'BSII') return { via: file, format: 'binaire (BSII)', mods: null };
  const txt = buf.toString('utf8');
  if (!/SiiNunit/.test(txt)) return { via: file, format: 'inconnu', mods: null };
  const name = /profile_name:\s*"?([^"\r\n]*)"?/.exec(txt);
  const mods = [];
  for (const m of txt.matchAll(/active_mods\[\d+\]:\s*"([^"|]*)\|([^"]*)"/g)) {
    const pkg = m[1];
    const ws = /^mod_workshop_package\.([0-9a-f]+)$/i.exec(pkg);
    mods.push({ source: ws ? 'workshop' : 'local', package: pkg, name: m[2] || pkg, version: '' });
  }
  return { via: file, format: 'texte', profile: name ? name[1] : null, mods };
}

// Mods actifs : réglage manuel, sinon game.log.txt ou profile.sii texte (le plus récent des deux).
function activeMods(opts = {}) {
  const docs = opts.docs || userDir();
  const cfg = opts.config || readConfig();
  if (Array.isArray(cfg.mods)) {
    return { via: 'réglage (map-config.json)', manual: true, mods: cfg.mods.map((f) => ({ source: 'manual', package: path.basename(f).replace(/\.(scs|zip)$/i, ''), name: path.basename(f), files: exists(f) ? [f] : [] })) };
  }
  const notes = [];
  const log = readGameLog(docs);
  let logMtime = 0;
  try { logMtime = fs.statSync(path.join(docs, 'game.log.txt')).mtimeMs; } catch {}
  const fromLog = log ? activeModsFromLog(log, docs) : null;
  if (!fromLog) notes.push(log ? 'game.log.txt ne liste aucun mod actif (le jeu n’a pas encore chargé de profil)' : 'game.log.txt introuvable (jeu jamais lancé ?)');
  const prof = profileFiles(docs)[0];
  let fromProfile = null;
  if (prof) {
    fromProfile = activeModsFromProfile(prof.file);
    if (fromProfile && !fromProfile.mods) notes.push(`profil le plus récent au format ${fromProfile.format} : non lu`);
  }
  let res = null;
  if (fromProfile && fromProfile.mods && (!fromLog || prof.mtime > logMtime)) {
    const modDir = path.join(docs, 'mod');
    for (const m of fromProfile.mods) {
      m.files = m.source === 'workshop' ? workshopArchives(m.package) : ['.scs', '.zip'].map((e) => path.join(modDir, m.package + e)).filter(exists);
    }
    res = { via: fromProfile.via, profile: fromProfile.profile, mods: fromProfile.mods };
  } else if (fromLog) res = fromLog;
  else res = { via: null, mods: [] };
  const excl = new Set((cfg.exclude || []).map((s) => String(s).toLowerCase()));
  if (excl.size) res.mods = res.mods.filter((m) => !excl.has(m.package.toLowerCase()));
  res.notes = notes;
  return res;
}

// Archives de mods disponibles (choix manuel) : Documents\...\mod et Workshop.
function listModArchives(docs = userDir()) {
  const out = [];
  try { for (const f of fs.readdirSync(path.join(docs, 'mod'))) if (/\.(scs|zip)$/i.test(f)) out.push({ file: path.join(docs, 'mod', f), name: f, source: 'local' }); } catch {}
  for (const w of workshopDirs()) {
    let ids = [];
    try { ids = fs.readdirSync(w); } catch {}
    for (const id of ids) for (const f of workshopArchives(id)) out.push({ file: f, name: `${path.basename(f)} (Workshop ${id})`, source: 'workshop' });
  }
  return out;
}

// ------------------------------------------------------------------ inventaire et plan
const statKey = (f) => { try { const s = fs.statSync(f); return `${f}|${s.size}|${Math.round(s.mtimeMs)}`; } catch { return `${f}|absent`; } };

// Inventaire (map-export --probe) de chaque archive, avec cache disque (clé : chemin, taille, date).
function probeArchives(exe, files, cacheFile) {
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
  const todo = files.filter((f) => !cache[statKey(f)]);
  if (todo.length) {
    const argv = ['--probe'];
    for (const f of todo) argv.push('--mod', f);
    const out = execFileSync(exe, argv, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, maxBuffer: 16 << 20 }).toString('utf8');
    const list = JSON.parse(out.trim().split(/\r?\n/).pop());
    for (const r of list) cache[statKey(r.path)] = r;
    try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(cache)); } catch {}
  }
  const res = new Map();
  for (const f of files) res.set(f, cache[statKey(f)] || { path: f, ok: false, mbd: [], sectors: {}, def: [] });
  return res;
}

const safeId = (s) => String(s).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 40) || 'monde';

// Plan d'export : un monde par carte (Europe + extensions, puis chaque carte autonome).
//   { base, worlds: [{ id, name, mods: [{ file, package, name, role }] }], ignored: [...], warnings: [...] }
function makePlan(active, probes) {
  const warnings = [];
  const entries = [];
  for (const m of active.mods) {
    for (const f of m.files || []) entries.push({ mod: m, file: f, p: probes.get(f) || { ok: false, mbd: [], sectors: {}, def: [] } });
    if (!(m.files || []).length) warnings.push(`archive introuvable pour le mod « ${m.name} » (${m.package})`);
  }
  const standalone = new Map(); // id -> nom
  for (const e of entries) for (const w of e.p.mbd || []) if (w !== BASE_WORLD && !standalone.has(w)) standalone.set(w, e.mod.name);
  const worlds = [{ id: BASE_WORLD, mbd: BASE_WORLD, name: 'Europe (ETS2 + DLC)', mods: [] }];
  for (const [w, name] of standalone) worlds.push({ id: w === BASE_WORLD ? w : safeId(w), mbd: w, name, mods: [] });
  const byMbd = new Map(worlds.map((w) => [w.mbd, w]));
  const ignored = [];
  for (const e of entries) {
    const o = { file: e.file, package: e.mod.package, name: e.mod.name, source: e.mod.source };
    if (!e.p.ok) { ignored.push({ ...o, why: 'archive illisible par ts-map (protégée ?)' }); warnings.push(`archive illisible : ${path.basename(e.file)} (mod « ${e.mod.name} »)`); continue; }
    const own = (e.p.mbd || []).filter((w) => w !== BASE_WORLD);
    const secs = Object.keys(e.p.sectors || {});
    if (own.length) { for (const w of own) byMbd.get(w).mods.push({ ...o, role: 'carte autonome' }); continue; }
    const into = secs.filter((s) => byMbd.has(s) && s !== BASE_WORLD);
    if (into.length) { for (const s of into) byMbd.get(s).mods.push({ ...o, role: 'complément de carte' }); continue; }
    if (secs.includes(BASE_WORLD) || (e.p.mbd || []).includes(BASE_WORLD)) { byMbd.get(BASE_WORLD).mods.push({ ...o, role: 'extension de la carte Europe' }); continue; }
    if (secs.length) { ignored.push({ ...o, why: `secteurs pour une carte inconnue (${secs.join(', ')})` }); continue; }
    if ((e.p.def || []).some((d) => d === 'world' || d === 'city' || d === 'country')) { byMbd.get(BASE_WORLD).mods.push({ ...o, role: 'définitions de carte' }); continue; }
    ignored.push({ ...o, why: 'pas de carte' });
  }
  const ext = [...new Set(worlds[0].mods.filter((m) => m.role === 'extension de la carte Europe').map((m) => m.name))];
  if (ext.length) worlds[0].name = `Europe (ETS2 + DLC + ${ext.join(' + ')})`;
  // un mod de définitions seul (ex. pièce d'un véhicule) n'a pas à forcer une régénération : seulement s'il
  // accompagne une extension de carte
  if (!ext.length) worlds[0].mods = worlds[0].mods.filter((m) => m.role !== 'définitions de carte');
  for (const w of worlds) delete w.mbd;
  return { base: BASE_WORLD, worlds, ignored, warnings };
}

// Empreinte des sources : version de l'outil, archives du jeu (dossier racine + dlc), archives retenues.
function fingerprint(gameDir, plan) {
  const h = crypto.createHash('sha1');
  h.update(`v${MAP_TOOL_VERSION}\n`);
  let files = [];
  try { files = fs.readdirSync(gameDir).filter((f) => /\.scs$/i.test(f)).sort(); } catch {}
  for (const f of files) h.update(statKey(path.join(gameDir, f)).slice(gameDir.length) + '\n');
  for (const w of plan.worlds) {
    h.update(`[${w.id}]\n`);
    for (const m of w.mods) h.update(statKey(m.file) + '\n');
  }
  return h.digest('hex').slice(0, 16);
}

module.exports = {
  MAP_TOOL_VERSION, BASE_WORLD, LOCAL, CONFIG_FILE,
  readConfig, writeConfig, regQuery, documentsDir, userDir, steamDir, steamLibraries, findGameDir, isGameDir,
  readGameLog, activeModsFromLog, activeModsFromProfile, profileFiles, activeMods, workshopArchives, listModArchives,
  probeArchives, makePlan, fingerprint,
};
