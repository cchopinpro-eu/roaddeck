#!/usr/bin/env node
'use strict';
// RoadDeck - génération de la carte et du graphe de routage à partir des fichiers du jeu installé.
//
//   node tools/build-map.js                 (détection du jeu et des mods de carte actifs, export, données)
//   node tools/build-map.js --check         (plan et empreinte en JSON, sans rien générer ; code 0 = à jour, 3 = à refaire)
//   node tools/build-map.js --no-export     (réutilise les exports bruts déjà présents)
//   options : --game <dossier ETS2>  --mod <archive .scs> (répétable : liste manuelle, ordre de priorité, le
//             premier l'emporte)  --no-mods (jeu de base seul)  --raw <dossier des exports bruts>
//             --out <dossier de sortie>  --progress (lignes « @@progress {json} » pour le serveur)  --force
//
// Étapes :
//  1. sources (../mapsources.js) : dossier du jeu, mods actifs du dernier profil (game.log.txt), inventaire de
//     leurs archives (map-export --probe) -> plan : monde « europe » (jeu + DLC + extensions de la carte Europe
//     comme ProMods), puis un monde par carte autonome (map/<nom>.mbd, ex. Paris Suburbs -> « idf ») ;
//  2. outil d'export : map-export.exe autonome livré avec RoadDeck (tools/map-export/ de la version publiée,
//     ou ROADDECK_MAP_EXPORT), sinon compilé depuis les sources : clone de ts-map (MIT) au commit figé dans
//     %LOCALAPPDATA%\RoadDeck\tools, application de map-export/ts-map.patch, dotnet build (.NET SDK 10) ;
//  3. export brut, en LECTURE SEULE des archives -> %LOCALAPPDATA%\RoadDeck\mapcache\<monde>.raw.json ;
//  4. pour chaque monde : graphe de routage (graph.bin), tuiles vectorielles (tiles/), villes, dépôts,
//     grille de présence (détection du monde) -> server/data/map/. Format : docs/format-carte.md.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync, spawnSync } = require('child_process');
const src = require('../mapsources');
const names = require('../placenames'); // noms d'entreprises et de lieux normalisés

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const optAll = (k) => args.reduce((a, v, i) => (v === k && args[i + 1] ? a.concat(args[i + 1]) : a), []);
const OUT = path.resolve(opt('--out', path.join(ROOT, 'data', 'map')));
const LOCAL = src.LOCAL;
const TOOLS = path.join(LOCAL, 'tools');
const TSMAP_REPO = 'https://github.com/dariowouters/ts-map.git';
const TSMAP_COMMIT = 'ae8b4c0e77c7af74ca5e76eef84d06e2864732eb'; // 10/11/2026 « add Iceland DLC guards »
const RAW = opt('--raw', path.join(LOCAL, 'mapcache'));
const PROGRESS = args.includes('--progress');
const CHECK = args.includes('--check'); // sortie standard réservée au JSON : journal sur stderr
const t0 = Date.now();
const log = (...a) => (CHECK ? console.error : console.log)(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s]`, ...a);
// Avancement pour le serveur (mapgen.js) : étape, pourcentage global, détail
function progress(step, pct, detail) {
  if (PROGRESS) console.log('@@progress ' + JSON.stringify({ step, pct: Math.max(0, Math.min(100, Math.round(pct))), detail: detail || '' }));
}

// ------------------------------------------------------------------ 1-2. outils
function run(cmd, argv, cwd) {
  const r = spawnSync(cmd, argv, { cwd, stdio: ['ignore', CHECK ? 2 : 'inherit', 'inherit'], windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} a échoué (code ${r.status})`);
}
// map-export.exe : version autonome livrée (aucun prérequis), sinon compilation depuis les sources.
function prebuiltExporter() {
  for (const f of [process.env.ROADDECK_MAP_EXPORT, path.join(ROOT, '..', 'tools', 'map-export', 'map-export.exe')]) if (f && fs.existsSync(f)) return f;
  return null;
}
function buildExporter() {
  const tsmap = path.join(TOOLS, 'ts-map');
  fs.mkdirSync(TOOLS, { recursive: true });
  if (!fs.existsSync(path.join(tsmap, '.git'))) {
    log('clone de ts-map ->', tsmap);
    run('git', ['clone', '-q', TSMAP_REPO, tsmap], TOOLS);
  }
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: tsmap }).toString().trim();
  const patch = path.join(__dirname, 'map-export', 'ts-map.patch');
  let patched = false;
  try { execFileSync('git', ['apply', '--reverse', '--check', patch], { cwd: tsmap, stdio: 'ignore' }); patched = true; } catch {}
  if (head !== TSMAP_COMMIT || !patched) {
    log('ts-map : commit', TSMAP_COMMIT.slice(0, 8), '+ correctif RoadDeck');
    run('git', ['fetch', '-q', 'origin'], tsmap);
    run('git', ['checkout', '-q', '-f', TSMAP_COMMIT], tsmap);
    run('git', ['apply', patch], tsmap);
  }
  const bdir = path.join(TOOLS, 'map-export');
  fs.mkdirSync(bdir, { recursive: true });
  for (const f of ['Program.cs', 'map-export.csproj']) fs.copyFileSync(path.join(__dirname, 'map-export', f), path.join(bdir, f));
  log('compilation de map-export (dotnet build)');
  run('dotnet', ['build', '-c', 'Release', '-nologo', '-v', 'q', '-o', path.join(bdir, 'bin'), `-p:TsMapDir=${path.join(tsmap, 'TsMap')}`], bdir);
  return path.join(bdir, 'bin', 'map-export.exe');
}
let exporter = null;
function getExporter() {
  if (!exporter) exporter = prebuiltExporter() || buildExporter();
  return exporter;
}

// Sources et plan d'export (voir mapsources.js). --mod : liste manuelle ; --no-mods : jeu de base seul.
function makeSources() {
  const game = src.findGameDir({ game: opt('--game') });
  if (!game.dir) {
    const e = new Error(`dossier d'Euro Truck Simulator 2 introuvable (essayés : ${game.tried.join(' ; ') || 'aucun'}). Indiquez-le avec --game ou dans la page Carte de l'appli.`);
    e.code = 'NOGAME';
    throw e;
  }
  const manual = optAll('--mod');
  let active;
  if (args.includes('--no-mods')) active = { via: 'option --no-mods', mods: [], notes: [] };
  else if (manual.length) active = { via: 'option --mod', manual: true, mods: manual.map((f) => ({ source: 'manual', package: path.basename(f).replace(/\.(scs|zip)$/i, ''), name: path.basename(f), files: [path.resolve(f)] })), notes: [] };
  else active = src.activeMods();
  const files = [...new Set(active.mods.flatMap((m) => m.files || []))];
  const probes = files.length ? src.probeArchives(getExporter(), files, path.join(RAW, 'probe.json')) : new Map();
  const plan = src.makePlan(active, probes);
  const fp = src.fingerprint(game.dir, plan);
  return { game, active, plan, fingerprint: fp };
}
function builtFingerprint() {
  try { return JSON.parse(fs.readFileSync(path.join(OUT, 'worlds.json'), 'utf8')).fingerprint || null; } catch { return null; }
}

// Export brut de chaque monde du plan (jeu + mods du monde, dans l'ordre de priorité)
function exportRaw(s) {
  const exe = getExporter();
  fs.mkdirSync(RAW, { recursive: true });
  s.plan.worlds.forEach((w, i) => {
    progress('export', 5 + (60 * i) / s.plan.worlds.length, `lecture des archives : ${w.name}`);
    log(`export « ${w.id} » : ${w.name}${w.mods.length ? ' — mods : ' + w.mods.map((m) => path.basename(m.file)).join(', ') : ''}`);
    const argv = ['--game', s.game.dir, '--out', RAW, '--world', w.id];
    for (const m of w.mods) argv.push('--mod', m.file);
    run(exe, argv, RAW);
    if (!fs.existsSync(path.join(RAW, `${w.id}.raw.json`))) throw new Error(`l'export du monde « ${w.id} » n'a rien produit (archives protégées ou carte illisible par ts-map ?)`);
  });
}

// ------------------------------------------------------------------ outils géométriques
function simplify(pts, tol) { // Douglas-Peucker sur [x0,z0,x1,z1,...]
  const n = pts.length / 2;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [0, n - 1];
  const t2 = tol * tol;
  while (stack.length) {
    const b = stack.pop(), a = stack.pop();
    const ax = pts[2 * a], az = pts[2 * a + 1], bx = pts[2 * b], bz = pts[2 * b + 1];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
    let best = -1, bd = t2;
    for (let i = a + 1; i < b; i++) {
      const px = pts[2 * i] - ax, pz = pts[2 * i + 1] - az;
      let d;
      if (L2 === 0) d = px * px + pz * pz;
      else { const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / L2)); const qx = px - t * dx, qz = pz - t * dz; d = qx * qx + qz * qz; }
      if (d > bd) { bd = d; best = i; }
    }
    if (best > 0) { keep[best] = 1; stack.push(a, best, best, b); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[2 * i], pts[2 * i + 1]);
  return out;
}
// Variante avec altitude : pts = [x0,z0,x1,z1,...], ys = [y0,y1,...], tolérance en 3D (une route droite vue de
// dessus mais qui passe une bosse garde son sommet). Renvoie { pts, ys }.
function simplify3(pts, ys, tol) {
  const n = pts.length / 2;
  if (n <= 2) return { pts: pts.slice(), ys: ys.slice() };
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [0, n - 1];
  const t2 = tol * tol;
  while (stack.length) {
    const b = stack.pop(), a = stack.pop();
    const ax = pts[2 * a], az = pts[2 * a + 1], ay = ys[a];
    const dx = pts[2 * b] - ax, dz = pts[2 * b + 1] - az, dy = ys[b] - ay, L2 = dx * dx + dz * dz + dy * dy;
    let best = -1, bd = t2;
    for (let i = a + 1; i < b; i++) {
      const px = pts[2 * i] - ax, pz = pts[2 * i + 1] - az, py = ys[i] - ay;
      const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + pz * dz + py * dy) / L2));
      const qx = px - t * dx, qz = pz - t * dz, qy = py - t * dy, d = qx * qx + qz * qz + qy * qy;
      if (d > bd) { bd = d; best = i; }
    }
    if (best > 0) { keep[best] = 1; stack.push(a, best, best, b); }
  }
  const op = [], oy = [];
  for (let i = 0; i < n; i++) if (keep[i]) { op.push(pts[2 * i], pts[2 * i + 1]); oy.push(ys[i]); }
  return { pts: op, ys: oy };
}
function densify3({ pts, ys }, maxLen) {
  const op = [pts[0], pts[1]], oy = [ys[0]];
  for (let i = 2; i < pts.length; i += 2) {
    const ax = pts[i - 2], az = pts[i - 1], bx = pts[i], bz = pts[i + 1], ay = ys[i / 2 - 1], by = ys[i / 2];
    const n = Math.ceil(Math.hypot(bx - ax, bz - az) / maxLen);
    for (let k = 1; k < n; k++) { op.push(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n); oy.push(ay + ((by - ay) * k) / n); }
    op.push(bx, bz); oy.push(by);
  }
  return { pts: op, ys: oy };
}
// Altitudes d'une polyligne 2D dont seules les extrémités ont une altitude connue (y0, y1) : interpolation linéaire
// selon la longueur parcourue (une route du jeu est une courbe entre deux nœuds de la carte, qui ont une altitude).
function interpY(pts, y0, y1) {
  const n = pts.length / 2, cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]));
  const L = cum[n - 1] || 1;
  return cum.map((c) => y0 + ((y1 - y0) * c) / L);
}
// Découpe les segments plus longs que maxLen (pas régulier pour l'accroche et le suivi)
function densify(pts, maxLen) {
  const out = [pts[0], pts[1]];
  for (let i = 2; i < pts.length; i += 2) {
    const ax = pts[i - 2], az = pts[i - 1], bx = pts[i], bz = pts[i + 1];
    const n = Math.ceil(Math.hypot(bx - ax, bz - az) / maxLen);
    for (let k = 1; k < n; k++) out.push(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n);
    out.push(bx, bz);
  }
  return out;
}
const r2 = (v) => Math.round(v * 100) / 100;
function bbox(pts) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    if (pts[i] < x0) x0 = pts[i]; if (pts[i] > x1) x1 = pts[i];
    if (pts[i + 1] < z0) z0 = pts[i + 1]; if (pts[i + 1] > z1) z1 = pts[i + 1];
  }
  return [x0, z0, x1, z1];
}

// distance d'un point au contour d'un polygone [x, z, ...] ; point dans le polygone
function distToRing(x, z, p) {
  let best = Infinity;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = p[2 * j], az = p[2 * j + 1], dx = p[2 * i] - ax, dz = p[2 * i + 1] - az, L2 = dx * dx + dz * dz;
    const t = L2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}
function inPoly(x, z, p) {
  let c = false;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = p[2 * i], zi = p[2 * i + 1], xj = p[2 * j], zj = p[2 * j + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

// ------------------------------------------------------------------ classes de route
// 1 autoroute, 2 voie express, 3 route principale, 4 route locale, 5 petite route, 6 non routière (rendu seul)
const CLASS_NAMES = { 1: 'motorway', 2: 'expressway', 3: 'main', 4: 'local', 5: 'minor', 6: 'no_vehicles' };
const CLASS_KMH = { 1: 90, 2: 80, 3: 70, 4: 50, 5: 40, 6: 20 };
function laneClass(l) {
  if (/^traffic_lane\.road\.(motorway|periph)/.test(l)) return 1;
  if (/^traffic_lane\.road\.expressway/.test(l)) return 2;
  if (/^traffic_lane\.road\.local\.(high_density|overtake)/.test(l)) return 3;
  if (/^traffic_lane\.road\.local\.(narrow|dust|single_track)/.test(l)) return 5;
  if (/^traffic_lane\.road\.local/.test(l)) return 4;
  if (/^traffic_lane\.slow_road/.test(l)) return 5;
  if (/^traffic_lane\.road\./.test(l)) return 4;
  return 6; // no_vehicles, closed, rail, car_only...
}
function roadClass(r) {
  let c = 6;
  for (const l of r.ll.concat(r.lr)) c = Math.min(c, laneClass(l));
  return c;
}
// Part des trajets d'un prefab qui « zigzaguent » (au moins 25° à droite ET 25° à gauche) : sur un rond-point, la
// plupart des trajets entrent en tournant d'un côté, contournent l'îlot de l'autre et ressortent ; sur un carrefour,
// une fourche ou un élément d'autoroute (« …_round_50m » = rayon de courbure), presque aucun. Les trajets d'un
// rond-point sont courts : un échangeur complet en un seul prefab (boucles de plusieurs centaines de mètres) n'en est pas un.
function zigzagShare(p) {
  let n = 0, z = 0;
  const lens = [];
  for (const nv of p.nav || []) {
    if (nv.a === nv.b || !nv.pts || nv.pts.length < 6) continue;
    let L = 0, R = 0, prev = null, lx = nv.pts[0], lz = nv.pts[1];
    for (let i = 2; i < nv.pts.length; i += 2) {
      const dx = nv.pts[i] - lx, dz = nv.pts[i + 1] - lz;
      if (Math.hypot(dx, dz) < 1.5) continue;
      if (prev) { const a = (Math.atan2(prev[0] * dz - prev[1] * dx, prev[0] * dx + prev[1] * dz) * 180) / Math.PI; if (a > 0) R += a; else L -= a; }
      prev = [dx, dz]; lx = nv.pts[i]; lz = nv.pts[i + 1];
    }
    n++;
    if (Math.min(L, R) >= 25) z++;
    lens.push(nv.len || 0);
  }
  lens.sort((a, b) => a - b);
  return n >= 3 && lens[lens.length >> 1] < 200 ? z / n : 0;
}
const NON_ROAD_RE = /gas|fuel|service|parking|depot|company|garage|dealer|bus_station|recruitment/;
// Nature d'un prefab, d'après son chemin et la forme de ses trajets (docs/format-carte.md)
function prefabKind(p) {
  const s = p.path;
  if (/\/tollgate\//.test(s)) return 'toll';
  if (/\/(border_crossing|border|gate)\//.test(s)) return 'border';
  if (/\/(ports?|eurotunnel)\//.test(s)) return 'port';
  // rond-point : nommé comme tel (sauf éléments d'autoroute : fourches, raccords « …_round_50m » = rayon de courbure),
  // ou dont les trajets ont la forme d'un giratoire (giratoires d'échangeur « …_x_hw1_…_round… », « …_roundabout_tr… »)
  if (/\/(round_temp)\/|(^|[_/])(round|roundabout)([_.]|$)/.test(s) && !/\/fork_temp\/|(^|[/_-])(hw\d*|mw|motorway|highway|fork|merge|join|exit|ramp)([_.\-\d]|$)/.test(s)) return 'roundabout';
  if (p.nodes.length >= 3 && !NON_ROAD_RE.test(s) && zigzagShare(p) >= 0.6) return 'roundabout';
  // passage sans aucun choix (pont, écoduc, passage à niveau, raccord à deux nœuds) : simple prolongement de la route
  if (p.nodes.length <= 2 && p.nav && p.nav.length && !NON_ROAD_RE.test(s)) return 'passage';
  if (/\/(fork_temp|cross_temp|cross|fork|bridge|ecoduct|level_crossing|roadworks?)\//.test(s)) return 'junction';
  if (/gas|fuel/.test(s)) return 'fuel';
  if (/\/(service|rest_places|parking|weight_station|hotel)/.test(s)) return 'service';
  if (/\/(garage_player|truck_dealer|recruitment_agency|bus_station|car_dealer)\//.test(s)) return 'facility';
  return p.nav && p.nav.length && !(p.spawn || []).some((sp) => sp[0] === 13) && /prefab2?\/(?!depot)/.test(s) && !/company|depot|factory|warehouse|plaza/.test(s) ? 'junction' : 'company';
}

// ------------------------------------------------------------------ 3a. graphe
function buildGraph(raw, stats) {
  const nodes = raw.nodes; // uid -> [x, z, y, bwd, fwd, rot]
  const items = new Map(); // nœud -> [{ t: 'r'|'p', it, k }]
  const addItem = (uid, o) => { if (!uid) return; let a = items.get(uid); if (!a) items.set(uid, (a = [])); a.push(o); };
  const roads = raw.roads.map((r, i) => ({ ...r, cls: roadClass(r), ri: i }));
  for (const r of roads) { addItem(r.s, { t: 'r', it: r, end: 's' }); addItem(r.e, { t: 'r', it: r, end: 'e' }); }
  for (const p of raw.prefabs) p.nodes.forEach((u, k) => addItem(u, { t: 'p', it: p, k }));

  // Chaînes de routes (nœuds route-route traversés), dans l'ordre
  const isRR = (u) => { const a = items.get(u) || []; return a.length === 2 && a[0].t === 'r' && a[1].t === 'r' && a[0].it !== a[1].it; };
  const used = new Set();
  const chains = [];
  for (const r of roads) {
    if (used.has(r) || r.cls === 6) continue;
    // remonte au début de la chaîne
    let cur = r, curStart = r.s, guard = 0;
    while (isRR(curStart) && guard++ < 100000) {
      const o = items.get(curStart).find((x) => x.it !== cur);
      if (o.it.cls !== r.cls || used.has(o.it)) break;
      curStart = o.end === 's' ? o.it.e : o.it.s;
      cur = o.it;
      if (cur === r) break;
    }
    const seq = [];
    let node = curStart, rd = cur;
    guard = 0;
    while (rd && !used.has(rd) && guard++ < 100000) {
      used.add(rd);
      const fwd = rd.s === node;
      seq.push({ r: rd, fwd });
      node = fwd ? rd.e : rd.s;
      if (!isRR(node)) break;
      const o = items.get(node).find((x) => x.it !== rd);
      if (o.it.cls !== r.cls) break;
      rd = o.it;
    }
    chains.push({ seq, a: curStart, b: node, cls: r.cls });
  }

  // Sens de circulation d'une chaîne : voies de la route (gauche = vers le début, droite = vers la fin),
  // à défaut les voies d'entrée/sortie des prefabs aux extrémités.
  const prefabAt = (u, notItem) => (items.get(u) || []).find((x) => x.t === 'p' && x.it !== notItem);
  let disagree = 0, evid = 0;
  for (const c of chains) {
    let lf = true, lb = true;
    for (const { r, fwd } of c.seq) {
      const f = r.lr.length > 0, b = r.ll.length > 0;
      lf = lf && (fwd ? f : b); lb = lb && (fwd ? b : f);
    }
    const ev = [];
    const pa = prefabAt(c.a), pb = prefabAt(c.b);
    if (pa && pa.it.io && pa.it.io[pa.k]) { const [inn, out] = pa.it.io[pa.k]; ev.push([out > 0, inn > 0]); }
    if (pb && pb.it.io && pb.it.io[pb.k]) { const [inn, out] = pb.it.io[pb.k]; ev.push([inn > 0, out > 0]); }
    let f = lf, b = lb;
    if (ev.length) {
      evid++;
      const ef = ev.every((e) => e[0]), eb = ev.every((e) => e[1]);
      // Les voies de la route font foi (vérifié sur l'Île-de-France : 4 406 tronçons sur 4 412 dans le même
      // sens que le graphe d'idf-map.fr, contre 342 erreurs avec les entrées/sorties des prefabs du mod) ;
      // les prefabs ne servent que si la route n'indique aucun sens.
      if (!lf && !lb && (ef || eb)) { f = ef; b = eb; }
      if ((ef || eb) && (ef !== lf || eb !== lb)) disagree++;
    }
    c.dirF = f; c.dirB = b;
  }
  stats.chains = chains.length; stats.chainsWithPrefabEvidence = evid; stats.chainsLanesDisagree = disagree;

  // Sommets = nœuds de la carte reliés à une arête
  const vid = new Map();
  const vx = [], vz = [], vy = [];
  const V = (u) => {
    let i = vid.get(u);
    if (i === undefined) {
      const n = nodes[u];
      if (!n) return -1;
      i = vx.length; vid.set(u, i); vx.push(n[0]); vz.push(n[1]); vy.push(Number.isFinite(n[2]) ? n[2] : 0);
    }
    return i;
  };
  const edges = [];
  const prefabs = [];
  const prefabIdx = new Map();
  const nodeY = (u) => (nodes[u] && Number.isFinite(nodes[u][2]) ? nodes[u][2] : 0);
  const lanes = (n) => Math.max(0, Math.min(15, n | 0));
  for (const c of chains) {
    const pts = [], ys = [];
    for (const { r, fwd } of c.seq) {
      const p = r.pts;
      const n = p.length / 2;
      const ry = interpY(p, nodeY(r.s), nodeY(r.e));
      for (let j = 0; j < n; j++) {
        const i = fwd ? j : n - 1 - j;
        if (pts.length && j === 0) continue;
        pts.push(p[2 * i], p[2 * i + 1]); ys.push(ry[i]);
      }
    }
    const sp = densify3(simplify3(pts, ys, 0.3), 40);
    const from = V(c.a), to = V(c.b);
    if (from < 0 || to < 0) { stats.missingNodes = (stats.missingNodes || 0) + 1; continue; }
    const look = c.seq[0].r.look;
    const one = !(c.dirF && c.dirB);
    // voies dans le sens de circulation, au début et à la fin de l'arête (comparaison des branches d'une fourche)
    const first = c.seq[0], last = c.seq[c.seq.length - 1];
    const fw = (s) => (s.fwd ? s.r.lr.length : s.r.ll.length), bw = (s) => (s.fwd ? s.r.ll.length : s.r.lr.length);
    const ri = c.seq.map((q) => q.r.ri); // routes de la carte (classe d'affichage des tuiles de vue d'ensemble)
    if (c.dirF) edges.push({ from, to, pts: sp.pts, ys: sp.ys, pf: -1, cls: c.cls, oneWay: one, look, lanes: [lanes(fw(first)), lanes(fw(last))], ri });
    if (c.dirB) {
      const rev = [], ry = [];
      for (let i = sp.pts.length - 2; i >= 0; i -= 2) { rev.push(sp.pts[i], sp.pts[i + 1]); ry.push(sp.ys[i / 2]); }
      edges.push({ from: to, to: from, pts: rev, ys: ry, pf: -1, cls: c.cls, oneWay: one, look, lanes: [lanes(bw(last)), lanes(bw(first))], ri });
    }
  }
  const kinds = {};
  for (const p of raw.prefabs) {
    if (!p.nav || !p.nav.length) continue;
    const kind = prefabKind(p);
    kinds[kind] = (kinds[kind] || 0) + 1;
    let pi = -1;
    for (const nv of p.nav) {
      if (nv.a === nv.b) continue; // demi-tour interne
      const ua = p.nodes[nv.a], ub = p.nodes[nv.b];
      if (!ua || !ub) continue;
      const from = V(ua), to = V(ub);
      if (from < 0 || to < 0) continue;
      if (pi < 0) { pi = prefabs.length; prefabs.push({ id: p.u, title: p.path, kind, x: p.x, z: p.z }); prefabIdx.set(p.u, pi); }
      // extrémités recalées exactement sur les nœuds (continuité avec les routes)
      const sp = densify3(simplify3(nv.pts, interpY(nv.pts, nodeY(ua), nodeY(ub)), 0.15), 40);
      const pts = sp.pts;
      pts[0] = vx[from]; pts[1] = vz[from]; pts[pts.length - 2] = vx[to]; pts[pts.length - 1] = vz[to];
      // voies : entrant dans le prefab au nœud de départ, sortant du prefab au nœud d'arrivée
      const io = p.io || [];
      edges.push({ from, to, pts, ys: sp.ys, pf: pi, cls: 0, oneWay: true, look: '', lanes: [lanes((io[nv.a] || [])[0]), lanes((io[nv.b] || [])[1])] });
    }
  }
  stats.prefabKinds = kinds;

  // Liaisons maritimes / ferroviaires (ferries, Eurotunnel) : du nœud le plus proche de chaque port
  const ports = new Map(raw.ports.map((p) => [p.id, p]));
  const nearV = (x, z) => { let b = -1, bd = 400 * 400; for (let i = 0; i < vx.length; i++) { const d = (vx[i] - x) ** 2 + (vz[i] - z) ** 2; if (d < bd) { bd = d; b = i; } } return b; };
  let ferries = 0;
  for (const f of raw.ferries) {
    const A = ports.get(f.a), B = ports.get(f.b);
    if (!A || !B) continue;
    const a = nearV(A.x, A.z), b = nearV(B.x, B.z);
    if (a < 0 || b < 0 || a === b) continue;
    const pts = [vx[a], vz[a], ...f.pts, vx[b], vz[b]];
    const ys = interpY(pts, vy[a], vy[b]);
    const rev = [];
    for (let i = pts.length - 2; i >= 0; i -= 2) rev.push(pts[i], pts[i + 1]);
    const look = A.train || B.train ? 'train' : 'ferry';
    edges.push({ from: a, to: b, pts, ys, pf: -1, cls: 7, oneWay: false, look, ferry: true, lanes: [0, 0] });
    edges.push({ from: b, to: a, pts: rev, ys: ys.slice().reverse(), pf: -1, cls: 7, oneWay: false, look, ferry: true, lanes: [0, 0] });
    ferries++;
  }
  stats.ferryLinks = ferries;
  return { vx, vz, vy, edges, prefabs, vid };
}

// Élagage : on ne garde que les arêtes internes aux composantes fortement connexes d'au moins minSize nœuds
// (sinon l'accroche peut tomber sur un bout de carrefour isolé ou une impasse à sens unique, sans itinéraire
// possible). Les sommets sont renumérotés. Le rendu de la carte n'est pas concerné.
function pruneScc(g, minSize, stats) {
  const N = g.vx.length;
  const outS = new Int32Array(N + 1), inS = new Int32Array(N + 1);
  for (const e of g.edges) { outS[e.from + 1]++; inS[e.to + 1]++; }
  for (let i = 0; i < N; i++) { outS[i + 1] += outS[i]; inS[i + 1] += inS[i]; }
  const outL = new Int32Array(g.edges.length), inL = new Int32Array(g.edges.length);
  const fo = outS.slice(0, N), fi = inS.slice(0, N);
  for (const e of g.edges) { outL[fo[e.from]++] = e.to; inL[fi[e.to]++] = e.from; }
  const order = [];
  const seen = new Uint8Array(N);
  for (let s = 0; s < N; s++) {
    if (seen[s]) continue;
    const st = [s], it = [outS[s]]; seen[s] = 1;
    while (st.length) {
      const u = st[st.length - 1];
      if (it[it.length - 1] < outS[u + 1]) {
        const v = outL[it[it.length - 1]++];
        if (!seen[v]) { seen[v] = 1; st.push(v); it.push(outS[v]); }
      } else { order.push(u); st.pop(); it.pop(); }
    }
  }
  const comp = new Int32Array(N).fill(-1);
  const size = [];
  for (let i = order.length - 1; i >= 0; i--) {
    const s = order[i];
    if (comp[s] >= 0) continue;
    const id = size.length; let n = 0;
    const st = [s]; comp[s] = id;
    while (st.length) { const u = st.pop(); n++; for (let k = inS[u]; k < inS[u + 1]; k++) { const v = inL[k]; if (comp[v] < 0) { comp[v] = id; st.push(v); } } }
    size.push(n);
  }
  const keepV = new Int32Array(N).fill(-1);
  const vx = [], vz = [], vy = [];
  for (let i = 0; i < N; i++) if (size[comp[i]] >= minSize) { keepV[i] = vx.length; vx.push(g.vx[i]); vz.push(g.vz[i]); vy.push(g.vy[i]); }
  const edges = [];
  for (const e of g.edges) {
    if (keepV[e.from] < 0 || keepV[e.to] < 0 || comp[e.from] !== comp[e.to]) continue;
    edges.push({ ...e, from: keepV[e.from], to: keepV[e.to] });
  }
  const sorted = [...size].sort((a, b) => b - a);
  stats.scc = { count: size.length, largest: sorted[0], kept: sorted.filter((x) => x >= minSize), droppedNodes: N - vx.length, droppedEdges: g.edges.length - edges.length };
  return { ...g, vx, vz, vy, edges };
}

// Composantes fortement connexes : on ne garde que la plus grande et celles de taille utile (évite les
// accroches sur des bouts de route isolés) - ici simple statistique.
function connectivity(g) {
  const N = g.vx.length;
  const adj = Array.from({ length: N }, () => []);
  for (const e of g.edges) { adj[e.from].push(e.to); adj[e.to].push(e.from); }
  const comp = new Int32Array(N).fill(-1);
  const sizes = [];
  for (let s = 0; s < N; s++) {
    if (comp[s] >= 0) continue;
    const id = sizes.length; let n = 0;
    const st = [s]; comp[s] = id;
    while (st.length) { const u = st.pop(); n++; for (const v of adj[u]) if (comp[v] < 0) { comp[v] = id; st.push(v); } }
    sizes.push(n);
  }
  sizes.sort((a, b) => b - a);
  return { components: sizes.length, largest: sizes[0], largestShare: sizes[0] / N };
}

// Fichier binaire du graphe (lu par router.js) : voir docs/format-carte.md
const ALT_SCALE = 0.25; // m, pas de l'altitude des points (int16 : ±8 km)
function writeGraph(file, g, meta) {
  const N = g.vx.length, E = g.edges.length;
  let P = 0;
  for (const e of g.edges) P += e.pts.length / 2;
  const looks = [];
  const lookIdx = new Map();
  for (const e of g.edges) if (!lookIdx.has(e.look)) { lookIdx.set(e.look, looks.length); looks.push(e.look); }
  const head = Buffer.from(JSON.stringify({ ...meta, nodes: N, edges: E, points: P, prefabs: g.prefabs, looks, classes: CLASS_NAMES, alt: { scale: ALT_SCALE } }), 'utf8');
  const pad = (n) => (4 - (n % 4)) % 4;
  const hl = 12 + head.length + pad(12 + head.length);
  const size = hl + N * 8 + E * (4 * 5 + 4) + P * 8 + P * 2 + pad(P * 2);
  const buf = Buffer.alloc(size);
  buf.write('RDG1', 0, 'latin1');
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(head.length, 8);
  head.copy(buf, 12);
  let o = hl;
  const f32 = (v) => { buf.writeFloatLE(v, o); o += 4; };
  const i32 = (v) => { buf.writeInt32LE(v, o); o += 4; };
  for (let i = 0; i < N; i++) f32(g.vx[i]);
  for (let i = 0; i < N; i++) f32(g.vz[i]);
  for (const e of g.edges) i32(e.from);
  for (const e of g.edges) i32(e.to);
  for (const e of g.edges) i32(e.pts.length / 2);
  for (const e of g.edges) i32(e.pf);
  for (const e of g.edges) i32(lookIdx.get(e.look));
  // octets : classe, drapeaux (1 sens unique, 2 ferry), vitesse limite (km/h), voies (début | fin << 4)
  for (const e of g.edges) {
    buf.writeUInt8(e.cls, o); buf.writeUInt8((e.oneWay ? 1 : 0) | (e.ferry ? 2 : 0), o + 1);
    buf.writeUInt8(e.pf >= 0 ? 0 : e.ferry ? 30 : CLASS_KMH[e.cls] || 50, o + 2);
    buf.writeUInt8(((e.lanes || [0, 0])[0] & 15) | (((e.lanes || [0, 0])[1] & 15) << 4), o + 3); o += 4;
  }
  for (const e of g.edges) for (const v of e.pts) f32(v);
  // altitude de chaque point (version 2) : entier signé 16 bits, en pas de ALT_SCALE mètre
  for (const e of g.edges) for (let i = 0; i < e.pts.length / 2; i++) { buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(((e.ys && e.ys[i]) || 0) / ALT_SCALE))), o); o += 2; }
  o += pad(P * 2);
  if (o !== size) throw new Error(`taille graph.bin incohérente ${o} != ${size}`);
  fs.writeFileSync(file, buf);
  return { N, E, P, bytes: size };
}

// ------------------------------------------------------------------ 3b. tuiles vectorielles
// Niveaux : 0 détaillé (carrefours, zones), 1 intermédiaire, 2 vue d'ensemble.
const LODS = [
  { cell: 2048, tol: 0.25 },
  { cell: 8192, tol: 2.5 },
  { cell: 32768, tol: 18 },
];
// Types d'éléments : 1 route (polyligne, classe, largeur), 2 polygone de prefab (couleur), 3 zone de carte (couleur),
// 4 liaison ferry/train (polyligne). Couleurs : 0 route, 1 clair, 2 sombre, 3 vert.
// Classe d'AFFICHAGE des routes (tuiles seulement ; le routage garde la classe des voies) : un tronçon court classé
// plus haut que la route qu'il prolonge des deux côtés (pont d'une rue sur l'autoroute posé avec des voies « voie
// rapide », passage ou raccord isolé) prend la classe de ce prolongement : une rue garde une seule teinte.
// Prolongement d'un bout : l'autre route au même nœud, ou à travers un prefab, la route la mieux alignée.
// Les autoroutes (classe 1) ne sont jamais déclassées.
// Routes « d'autoroute » isolées (affichage seulement ; le graphe garde la classe des voies) : certains mods de carte
// posent des gabarits à voies d'autoroute (« traffic_lane.road.motorway.low_density »…) pour les tronçons d'un giratoire
// et ses accès (Paris Suburbs, Torcy). Dessinés en voie rapide (gris clair) entre des rues locales (gris moyen), la rue
// changeait de teinte à chaque raccord. Un groupe de routes de classe 1-2 reliées entre elles (par un nœud commun ou par
// les prefabs qui les raccordent) de moins de ISO_FAST_MAX_M au total n'est pas une autoroute : il prend la classe de
// la plus importante des routes ordinaires (3 à 5) qui s'y raccordent (aucune : inchangé). Une vraie bretelle touche
// son autoroute (des kilomètres de classe 1-2 dans le même groupe) : elle ne change pas.
const ISO_FAST_MAX_M = 1500;
function isolatedFast(raw, cls, atNode) {
  const len = (q) => { let L = 0; for (let k = 2; k < q.length; k += 2) L += Math.hypot(q[k] - q[k - 2], q[k + 1] - q[k - 1]); return L; };
  const parent = raw.roads.map((_, i) => i);
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const fast = (i) => cls[i] === 1 || cls[i] === 2;
  // routes touchant chaque prefab (par l'un de ses nœuds), les prefabs raccordés directement entre eux (raccord +
  // fourche, sans route entre les deux) comptant pour un seul
  const pp = raw.prefabs.map((_, i) => i);
  const pfind = (a) => { while (pp[a] !== a) { pp[a] = pp[pp[a]]; a = pp[a]; } return a; };
  const pfAt = new Map();
  raw.prefabs.forEach((p, i) => { for (const u of p.nodes) { if (atNode.has(u)) continue; if (pfAt.has(u)) pp[pfind(i)] = pfind(pfAt.get(u)); else pfAt.set(u, i); } });
  const groups = new Map();
  raw.prefabs.forEach((p, i) => { const k = pfind(i); if (!groups.has(k)) groups.set(k, new Set()); const s = groups.get(k); for (const u of p.nodes) for (const j of atNode.get(u) || []) s.add(j); });
  const pfRoads = [...groups.values()].map((s) => [...s]);
  const unite = (list) => { const f = list.filter(fast); for (let k = 1; k < f.length; k++) parent[find(f[k])] = find(f[0]); };
  for (const list of atNode.values()) unite(list);
  for (const list of pfRoads) unite(list);
  const total = new Map(), near = new Map();
  raw.roads.forEach((r, i) => { if (fast(i)) total.set(find(i), (total.get(find(i)) || 0) + len(r.pts)); });
  const touch = (list) => {
    const f = list.filter(fast);
    if (!f.length) return;
    const best = Math.min(...list.filter((j) => cls[j] >= 3 && cls[j] <= 5).map((j) => cls[j]));
    if (!Number.isFinite(best)) return;
    for (const i of f) { const k = find(i); if (!(near.get(k) <= best)) near.set(k, best); }
  };
  for (const list of atNode.values()) touch(list);
  for (const list of pfRoads) touch(list);
  const done = [];
  raw.roads.forEach((r, i) => {
    if (!fast(i)) return;
    const k = find(i);
    if (total.get(k) < ISO_FAST_MAX_M && near.has(k)) { done.push(i); }
  });
  for (const i of done) cls[i] = near.get(find(i));
  // tronçon court raccordé à rien (posé à côté d'un raccord) : classe de la route dont un bout est le plus proche
  raw.roads.forEach((r, i) => {
    if (!fast(i) || (atNode.get(r.s) || []).length > 1 || (atNode.get(r.e) || []).length > 1 || len(r.pts) > 300) return;
    if (raw.prefabs.some((p) => p.nodes.includes(r.s) || p.nodes.includes(r.e))) return;
    let best = 0, bd = 20;
    for (const u of [r.s, r.e]) {
      const a = raw.nodes[u];
      if (!a) continue;
      raw.roads.forEach((q, j) => {
        if (j === i || cls[j] < 3 || cls[j] > 5) return;
        for (const v of [q.s, q.e]) { const b = raw.nodes[v]; if (b && Math.hypot(a[0] - b[0], a[1] - b[1]) < bd) { bd = Math.hypot(a[0] - b[0], a[1] - b[1]); best = cls[j]; } }
      });
    }
    if (best) cls[i] = best;
  });
}

function displayClasses(raw) {
  const cls = raw.roads.map(roadClass);
  const atNode = new Map(), pfOf = new Map();
  raw.roads.forEach((r, i) => { for (const u of [r.s, r.e]) { if (!atNode.has(u)) atNode.set(u, []); atNode.get(u).push(i); } });
  for (const p of raw.prefabs) for (const u of p.nodes) { if (!pfOf.has(u)) pfOf.set(u, []); pfOf.get(u).push(p); }
  isolatedFast(raw, cls, atNode);
  // direction en sortant de la route i par son bout u (et direction d'entrée dans la route j depuis son bout v)
  const dirOut = (i, u) => {
    const q = raw.roads[i].pts, n = q.length;
    const [ax, az, bx, bz] = raw.roads[i].s === u ? [q[2], q[3], q[0], q[1]] : [q[n - 4], q[n - 3], q[n - 2], q[n - 1]];
    const l = Math.hypot(bx - ax, bz - az) || 1;
    return [(bx - ax) / l, (bz - az) / l];
  };
  const cont = (i, u) => {
    const [dx, dz] = dirOut(i, u);
    let best = 0.75, c = 0;
    const cand = (j, v) => {
      if (j === i) return;
      const [ex, ez] = dirOut(j, v);   // direction en sortant de j par v : opposée à la direction d'entrée
      const sc = -(dx * ex + dz * ez);
      if (sc > best) { best = sc; c = cls[j]; }
    };
    for (const j of atNode.get(u) || []) cand(j, u);
    // à travers les prefabs (jusqu'à 3 à la suite : carrefour + raccord + pont…), nœuds droit devant
    const walk = (w, from, depth) => {
      const n0 = raw.nodes[w];
      if (!n0) return;
      for (const p of pfOf.get(w) || []) {
        if (p === from) continue;
        for (const v of p.nodes) {
          const n1 = raw.nodes[v];
          if (v === w || !n1) continue;
          const vx = n1[0] - n0[0], vz = n1[1] - n0[1], vl = Math.hypot(vx, vz) || 1;
          if ((vx * dx + vz * dz) / vl < 0.7) continue;
          const js = (atNode.get(v) || []).filter((j) => j !== i);
          if (js.length) js.forEach((j) => cand(j, v));
          else if (depth < 3) walk(v, p, depth + 1);
        }
      }
    };
    walk(u, null, 1);
    return c;
  };
  const len = (q) => { let L = 0; for (let k = 2; k < q.length; k += 2) L += Math.hypot(q[k] - q[k - 2], q[k + 1] - q[k - 1]); return L; };
  return cls.map((c, i) => {
    const r = raw.roads[i];
    if (c < 2 || c > 4 || r.pts.length < 4 || len(r.pts) > 300) return c;
    // prolongement connu d'un côté seulement (l'autre bout donne sur une chaîne de prefabs) : tronçon de moins de 150 m
    const k = [cont(i, r.s), cont(i, r.e)].filter((v) => v);
    if (!k.length || (k.length < 2 && len(r.pts) > 150)) return c;
    return k.every((v) => v > c && v <= 5) ? Math.min(...k) : c;
  });
}

function buildTiles(raw, g, dir) {
  const tiles = LODS.map(() => new Map());
  const add = (lod, f) => {
    const { cell } = LODS[lod];
    const [x0, z0, x1, z1] = f.bb;
    for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx++) {
      for (let cz = Math.floor(z0 / cell); cz <= Math.floor(z1 / cell); cz++) {
        const k = `${cx}_${cz}`;
        let a = tiles[lod].get(k);
        if (!a) tiles[lod].set(k, (a = []));
        a.push(f);
      }
    }
  };
  const feat = (type, cls, w, z, pts) => ({ type, cls, w, z, pts, bb: bbox(pts) });
  // zones de carte
  for (const a of raw.areas) {
    const [color, over, secret] = a;
    const pts = a.slice(3);
    const col = (color & 3) === 3 ? 3 : color & 2 ? 2 : color & 1 ? 1 : 0;
    const f = feat(3, col, 0, over ? 10 + col : col, pts);
    add(0, f);
    if (Math.max(f.bb[2] - f.bb[0], f.bb[3] - f.bb[1]) > 150) add(1, feat(3, col, 0, f.z, simplify(pts, LODS[1].tol)));
  }
  // Classe de route de chaque nœud de la carte (la plus importante des routes qui y aboutissent) : les chaussées
  // des prefabs (carrefours, raccords, ponts) sont dessinées dans la couleur de la route qui y arrive, pour que la
  // route continue sans « trou » sombre au passage d'un raccord de bretelle, d'un pont ou d'un échangeur.
  const LW = 4.5;
  const roadWidth = (r) => Math.max(3, (r.ll.length + r.lr.length) * LW + (r.off || 0));
  const viewCls = displayClasses(raw);
  const nodeCls = new Map();
  raw.roads.forEach((r, i) => {
    const c = viewCls[i];
    for (const u of [r.s, r.e]) if (!(nodeCls.get(u) <= c)) nodeCls.set(u, c);
  });
  // prefabs reliés directement à d'autres prefabs (raccord + fourche d'autoroute, pont + carrefour…) : leurs nœuds
  // communs n'ont pas de route ; ils prennent la classe principale du prefab voisin (sinon chaussée « inconnue »,
  // dessinée en gris sombre : coins et triangles parasites dans les échangeurs)
  for (let pass = 0; pass < 6; pass++) {
    let changed = 0;
    for (const p of raw.prefabs) {
      const road = p.nodes.map((u) => nodeCls.get(u)).filter((c) => c && c <= 5);
      if (!road.length || road.length === p.nodes.length) continue;
      const main = Math.min(...road);
      for (const u of p.nodes) if (!nodeCls.has(u)) { nodeCls.set(u, main); changed++; }
    }
    if (!changed) break;
  }
  const roadAt = new Set(), pfCount = new Map(), nodeW = new Map();
  for (const r of raw.roads) { roadAt.add(r.s); roadAt.add(r.e); for (const u of [r.s, r.e]) nodeW.set(u, Math.max(nodeW.get(u) || 0, roadWidth(r))); }
  for (const p of raw.prefabs) for (const u of new Set(p.nodes)) pfCount.set(u, (pfCount.get(u) || 0) + 1);
  for (const p of raw.prefabs) {
    const cs = p.nodes.map((u) => nodeCls.get(u)).filter((c) => c);
    const road = cs.filter((c) => c <= 5);
    const main = road.length ? Math.min(...road) : cs.length ? Math.min(...cs) : 0;
    const minor = road.length ? Math.max(...road) : main;
    // classe de chaque polygone de chaussée : celle des routes dont le nœud touche le polygone, sinon la moins
    // importante des routes du prefab (intérieur d'un rond-point en bout de bretelle : couleur de la route locale)
    const nodes = p.nodes.map((u) => [raw.nodes[u], nodeCls.get(u)]).filter(([n, c]) => n && c);
    // branche « morte » : nœud du prefab où rien n'est raccordé (ni route ni autre prefab ; raccord de giratoire dont la
    // troisième branche n'est pas utilisée). Sa chaussée dessinait un moignon carré qui dépasse de la route.
    const dead = p.nodes.filter((u) => raw.nodes[u] && !roadAt.has(u) && (pfCount.get(u) || 0) < 2).map((u) => raw.nodes[u]);
    const live = p.nodes.filter((u) => raw.nodes[u] && (roadAt.has(u) || (pfCount.get(u) || 0) >= 2)).map((u) => raw.nodes[u]);
    const touches = (list, pts) => list.some((n) => distToRing(n[0], n[1], pts) < 2.5 || inPoly(n[0], n[1], pts));
    // ... et s'il ne reste que deux branches raccordées (raccord de giratoire, de bretelle), le prefab n'est plus qu'un
    // bout de route : sa chaussée est dessinée comme la route (axe entre les deux nœuds, largeur et classe de la route
    // raccordée), sans le coin rentrant laissé par le morceau retiré
    const liveIdx = p.nodes.map((u, k) => (raw.nodes[u] && (roadAt.has(u) || (pfCount.get(u) || 0) >= 2) ? k : -1)).filter((k) => k >= 0);
    const asRoad = dead.length && liveIdx.length === 2 && (p.nav || []).some((nv) => liveIdx.includes(nv.a) && liveIdx.includes(nv.b) && nv.a !== nv.b && nv.pts && nv.pts.length >= 4);
    if (asRoad) {
      const [ka, kb] = liveIdx, ua = p.nodes[ka], ub = p.nodes[kb];
      const nv = p.nav.find((v) => ((v.a === ka && v.b === kb) || (v.a === kb && v.b === ka)) && v.pts && v.pts.length >= 4);
      const A = raw.nodes[nv.a === ka ? ua : ub], B = raw.nodes[nv.a === ka ? ub : ua], q = nv.pts, n = q.length / 2;
      // courbe de voie recalée sur l'axe : décalage du début vers le nœud de départ, de la fin vers le nœud d'arrivée
      const d0 = [A[0] - q[0], A[1] - q[1]], d1 = [B[0] - q[2 * n - 2], B[1] - q[2 * n - 1]];
      const pts = [];
      for (let k = 0; k < n; k++) { const t = n > 1 ? k / (n - 1) : 0; pts.push(q[2 * k] + d0[0] + (d1[0] - d0[0]) * t, q[2 * k + 1] + d0[1] + (d1[1] - d0[1]) * t); }
      const c = Math.min(nodeCls.get(ua) || 9, nodeCls.get(ub) || 9);
      const rc = c <= 6 ? c : minor || 4;
      const w = Math.max(nodeW.get(ua) || 0, nodeW.get(ub) || 0) || 4.5;
      const f = feat(1, rc, w, 20 - rc, simplify(pts, LODS[0].tol));
      add(0, f);
      if (rc <= 5) add(1, f);
    }
    for (const q of p.polys) {
      const pts = q.slice(2);
      if (q[0] === 0 && (asRoad || (dead.length && live.length && touches(dead, pts) && !touches(live, pts)))) continue;
      let rc = 0;
      if (q[0] === 0) {
        // d'abord les nœuds posés sur le contour ; un nœud seulement « dessous » (autoroute sous le tablier d'un pont)
        // ne donne pas sa classe au tablier, sinon la rue change de teinte sur le pont
        for (const [n, c] of nodes) if ((c <= 5 || !road.length) && (!rc || c < rc) && distToRing(n[0], n[1], pts) < 2.5) rc = c;
        if (!rc) for (const [n, c] of nodes) if ((c <= 5 || !road.length) && (!rc || c < rc) && inPoly(n[0], n[1], pts)) rc = c;
        if (!rc) rc = minor;
      }
      const f = feat(2, q[0], 0, q[1], pts);
      f.rc = rc;
      add(0, f);
      if (q[0] === 0) add(1, f);
    }
  }
  // routes
  for (const [ri, r] of raw.roads.entries()) {
    const cls = viewCls[ri];
    const width = roadWidth(r);
    const pts = simplify(r.pts, LODS[0].tol);
    add(0, feat(1, cls, width, 20 - cls, pts));
    if (cls <= 5) add(1, feat(1, cls, width, 20 - cls, simplify(r.pts, LODS[1].tol)));
  }
  // vue d'ensemble : arêtes du graphe des grandes routes, chaînées, + traversées de carrefours entre elles
  const seen = new Set();
  const edgeCls = (e) => (e.ri && e.ri.length ? Math.min(...e.ri.map((i) => viewCls[i])) : e.cls);
  for (const e of g.edges) {
    if (e.pf >= 0 || e.ferry || edgeCls(e) > 3) continue;
    const k = Math.min(e.from, e.to) + ':' + Math.max(e.from, e.to);
    if (seen.has(k)) continue;
    seen.add(k);
    const pts = simplify(e.pts, LODS[2].tol);
    add(2, feat(1, edgeCls(e), 0, 20 - edgeCls(e), pts));
  }
  const major = new Set();
  for (const e of g.edges) if (e.pf < 0 && !e.ferry && edgeCls(e) <= 3) { major.add(e.from); major.add(e.to); }
  // traversées de carrefours entre grandes routes : dans la classe (et la largeur) de la route principale du
  // prefab, sinon un raccord de bretelle ou un pont d'autoroute coupe l'autoroute d'un trait plus sombre
  const majorW = new Map(); // position d'un nœud -> [classe, largeur] de la route la plus importante qui y aboutit
  const pkey = (x, z) => `${Math.round(x * 10)},${Math.round(z * 10)}`;
  for (const [ri, r] of raw.roads.entries()) {
    const c = viewCls[ri];
    for (const u of [r.s, r.e]) {
      const n = raw.nodes[u];
      if (!n) continue;
      const k = pkey(n[0], n[1]), o = majorW.get(k);
      if (!o || c < o[0] || (c === o[0] && roadWidth(r) > o[1])) majorW.set(k, [c, roadWidth(r)]);
    }
  }
  for (const e of g.edges) {
    if (e.pf < 0 || !major.has(e.from) || !major.has(e.to)) continue;
    const k = 'p' + Math.min(e.from, e.to) + ':' + Math.max(e.from, e.to);
    if (seen.has(k)) continue;
    seen.add(k);
    const pts = simplify(e.pts, LODS[1].tol);
    const a = majorW.get(pkey(g.vx[e.from], g.vz[e.from])) || [3, 6], b = majorW.get(pkey(g.vx[e.to], g.vz[e.to])) || [3, 6];
    const c = Math.min(3, Math.max(a[0], b[0])), w = Math.min(a[1], b[1]);
    add(2, feat(1, c, 0, 20 - c, pts));
    add(1, feat(1, Math.max(a[0], b[0]), w, 20 - Math.max(a[0], b[0]), pts));
  }
  for (const e of g.edges) {
    if (!e.ferry) continue;
    const k = 'f' + Math.min(e.from, e.to) + ':' + Math.max(e.from, e.to);
    if (seen.has(k)) continue;
    seen.add(k);
    for (let lod = 0; lod < 3; lod++) add(lod, feat(4, e.look === 'train' ? 1 : 0, 0, 30, e.pts));
  }

  const index = { lods: LODS.map((l, i) => ({ cell: l.cell, tiles: [...tiles[i].keys()].sort() })) };
  let bytes = 0, files = 0, gzBytes = 0;
  fs.rmSync(path.join(dir, 'tiles'), { recursive: true, force: true });
  tiles.forEach((m, lod) => {
    const d = path.join(dir, 'tiles', String(lod));
    fs.mkdirSync(d, { recursive: true });
    for (const [k, list] of m) {
      list.sort((a, b) => a.z - b.z);
      let size = 8;
      for (const f of list) size += 12 + 16 + f.pts.length * 4;
      const buf = Buffer.alloc(size);
      buf.write('RDT1', 0, 'latin1');
      buf.writeUInt32LE(list.length, 4);
      let o = 8;
      for (const f of list) {
        buf.writeUInt8(f.type, o); buf.writeUInt8(f.cls, o + 1); buf.writeUInt8(f.type === 2 ? f.rc || 0 : Math.min(255, Math.round(f.w * 4)), o + 2); buf.writeUInt8(f.z, o + 3);
        buf.writeUInt32LE(f.pts.length / 2, o + 4); buf.writeUInt32LE(0, o + 8); o += 12;
        for (const v of f.bb) { buf.writeFloatLE(v, o); o += 4; }
        for (const v of f.pts) { buf.writeFloatLE(v, o); o += 4; }
      }
      const gz = zlib.gzipSync(buf, { level: 9 });
      fs.writeFileSync(path.join(d, `${k}.bin.gz`), gz);
      bytes += size; gzBytes += gz.length; files++;
    }
  });
  fs.writeFileSync(path.join(dir, 'tiles', 'index.json'), JSON.stringify(index));
  return { files, bytes, gzBytes };
}

// ------------------------------------------------------------------ 3c. villes, dépôts, présence
function buildCities(raw) {
  return raw.cities.map((c) => {
    const x = Number.isFinite(c.nx) ? c.nx : c.x + c.w / 2, z = Number.isFinite(c.nz) ? c.nz : c.z + c.h / 2;
    const rad = Math.max(300, Math.min(4000, Math.hypot(c.w, c.h) / 2));
    // échantillons pour « direction X » (router.setCities) : centre + coins de la zone de ville
    const pts = [[r2(x), r2(z), Math.round(rad)]];
    if (c.w > 200 && c.h > 200) for (const [fx, fz] of [[0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]]) pts.push([r2(c.x + c.w * fx), r2(c.z + c.h * fz), Math.round(rad / 2)]);
    return { id: c.id, name: c.name, short: c.name, kind: 'city', country: c.country || '', countryName: c.countryName || '', x: r2(x), z: r2(z), w: c.w, h: c.h, pts };
  }).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}
function buildDepots(raw, world, cities) {
  const cityName = new Map(raw.cities.map((c) => [c.id, c.name]));
  const out = [];
  const seen = new Set();
  for (const c of raw.companies) {
    if (!c.company || !c.city) continue;
    const k = `${c.company}|${c.city}|${Math.round(c.x)}|${Math.round(c.z)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const d = names.fixDepot({ world, company: c.company, companyName: raw.companyNames[c.company] || c.company, city: c.city, cityName: cityName.get(c.city) || c.city, x: Math.round(c.x * 10) / 10, z: Math.round(c.z * 10) / 10 });
    if (d) out.push(d); // nom illisible : écarté
  }
  return out;
}
// Grille de présence (cases de 128 m contenant une route) : sert au serveur à reconnaître le monde du camion
const PCELL = 128;
function buildPresence(g, dir) {
  const xs = g.vx, zs = g.vz;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const e of g.edges) for (let i = 0; i < e.pts.length; i += 2) {
    const x = e.pts[i], z = e.pts[i + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const gx0 = Math.floor(x0 / PCELL), gz0 = Math.floor(z0 / PCELL);
  const W = Math.floor(x1 / PCELL) - gx0 + 1, H = Math.floor(z1 / PCELL) - gz0 + 1;
  const bits = Buffer.alloc(Math.ceil((W * H) / 8));
  const set = (x, z) => { const cx = Math.floor(x / PCELL) - gx0, cz = Math.floor(z / PCELL) - gz0; const i = cz * W + cx; bits[i >> 3] |= 1 << (i & 7); };
  let cells = 0;
  for (const e of g.edges) {
    if (e.ferry) continue;
    for (let i = 0; i + 2 < e.pts.length; i += 2) {
      const ax = e.pts[i], az = e.pts[i + 1], bx = e.pts[i + 2], bz = e.pts[i + 3];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (PCELL / 2)));
      for (let k = 0; k <= n; k++) set(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n);
    }
  }
  for (const b of bits) { let v = b; while (v) { cells += v & 1; v >>= 1; } }
  const head = { cell: PCELL, x0: gx0, z0: gz0, w: W, h: H };
  fs.writeFileSync(path.join(dir, 'presence.bin'), zlib.gzipSync(Buffer.concat([Buffer.from(JSON.stringify(head).padEnd(128, ' ')), bits])));
  void xs; void zs;
  return { ...head, cells, bounds: [Math.floor(x0), Math.floor(z0), Math.ceil(x1), Math.ceil(z1)] };
}

// ------------------------------------------------------------------ principal
function main() {
  if (args.includes('--check')) {
    let res;
    try {
      const s = makeSources();
      const built = builtFingerprint();
      res = { ok: true, upToDate: built === s.fingerprint, fingerprint: s.fingerprint, built, game: s.game, active: s.active, plan: s.plan, candidates: src.listModArchives(), config: src.readConfig() };
    } catch (e) { res = { ok: false, code: e.code || 'ERROR', error: e.message, built: builtFingerprint(), candidates: src.listModArchives(), config: src.readConfig() }; }
    console.log(JSON.stringify(res));
    process.exitCode = res.ok ? (res.upToDate ? 0 : 3) : 2;
    return;
  }
  let worldIds, fp = null, s = null;
  if (!args.includes('--no-export')) {
    progress('sources', 1, 'recherche du jeu et des mods de carte');
    s = makeSources();
    fp = s.fingerprint;
    log(`jeu : ${s.game.dir} (${s.game.via}) ; mods actifs : ${s.active.via || 'aucune source'}${s.active.profile ? ` (profil « ${s.active.profile} »)` : ''}, ${s.active.mods.length} mod(s)`);
    for (const n of s.active.notes || []) log('  note :', n);
    for (const w of s.plan.warnings) log('  attention :', w);
    for (const m of s.plan.ignored.filter((x) => x.why !== 'pas de carte')) log(`  ignoré : ${m.name} (${m.why})`);
    if (!args.includes('--force') && builtFingerprint() === fp && s.plan.worlds.every((w) => fs.existsSync(path.join(OUT, w.id, 'graph.bin')))) {
      log(`carte déjà à jour (empreinte ${fp}) : rien à faire (--force pour régénérer)`);
      progress('done', 100, 'carte déjà à jour');
      return;
    }
    exportRaw(s);
    worldIds = s.plan.worlds.map((w) => w.id);
  } else {
    // exports bruts présents : europe d'abord, puis les cartes autonomes
    worldIds = fs.existsSync(RAW) ? fs.readdirSync(RAW).filter((f) => f.endsWith('.raw.json')).map((f) => f.slice(0, -9)) : [];
    worldIds.sort((a, b) => (a === 'europe' ? -1 : b === 'europe' ? 1 : a.localeCompare(b)));
  }
  fs.mkdirSync(OUT, { recursive: true });
  const worlds = [];
  const allDepots = [];
  const sources = {};
  worldIds.forEach((world, wi) => {
    const rf = path.join(RAW, `${world}.raw.json`);
    if (!fs.existsSync(rf)) { log(`(pas d'export brut pour « ${world} »)`); return; }
    progress('build', 65 + (33 * wi) / worldIds.length, `graphe et tuiles : ${world}`);
    const tw = Date.now();
    const raw = JSON.parse(fs.readFileSync(rf, 'utf8'));
    sources[world] = raw.sources;
    const dir = path.join(OUT, world);
    fs.mkdirSync(dir, { recursive: true });
    const stats = {};
    const g0 = buildGraph(raw, stats);
    const g = pruneScc(g0, 20, stats);
    const conn = connectivity(g);
    const meta = { format: 'RDG1', world, generated: raw.generated, sources: raw.sources };
    const gs = writeGraph(path.join(dir, 'graph.bin'), g, meta);
    log(`${world} : graphe ${gs.N} nœuds, ${gs.E} arêtes, ${gs.P} points (${(gs.bytes / 1048576).toFixed(1)} Mo) ; ${conn.components} composantes, la plus grande = ${(conn.largestShare * 100).toFixed(1)} % ; chaînes ${stats.chains} (sens d'après les prefabs : ${stats.chainsWithPrefabEvidence}, différents des voies : ${stats.chainsLanesDisagree}) ; ferries ${stats.ferryLinks} ; élagage : ${stats.scc.droppedNodes} nœuds / ${stats.scc.droppedEdges} arêtes hors des composantes fortement connexes (gardées : ${stats.scc.kept.join(', ')})`);
    const ts = buildTiles(raw, g, dir);
    log(`${world} : ${ts.files} tuiles vectorielles (${(ts.bytes / 1048576).toFixed(1)} Mo, ${(ts.gzBytes / 1048576).toFixed(1)} Mo compressées)`);
    // carte v2 (tuiles RDT2 dans vt/, poi.json, labels.json) : server/tools/map-style/build.js
    require('./map-style/build').build({ raw, g, dir, world, viewCls: displayClasses(raw), prefabKind, log });
    const cities = buildCities(raw);
    fs.writeFileSync(path.join(dir, 'cities.json'), JSON.stringify({ world, cities }, null, 0));
    // zones bâties (zones de carte du jeu) : adresses de livraison / VTC près des bâtiments (router.setAreas)
    writeAreas(raw, dir, world);
    const depots = buildDepots(raw, world, cities);
    allDepots.push(...depots);
    const pres = buildPresence(g, dir);
    log(`${world} : ${cities.length} villes, ${depots.length} dépôts, présence ${pres.cells} cases de ${PCELL} m (${((Date.now() - tw) / 1000).toFixed(1)} s)`);
    const pw = s ? s.plan.worlds.find((w) => w.id === world) : null;
    worlds.push({
      id: world, name: pw ? pw.name : world === 'europe' ? 'Europe (ETS2 + DLC)' : world,
      sources: raw.sources, mods: pw ? pw.mods.map((m) => ({ name: m.name, file: path.basename(m.file), role: m.role })) : undefined,
      generated: raw.generated, bounds: pres.bounds,
      graph: { file: `${world}/graph.bin`, nodes: gs.N, edges: gs.E, points: gs.P, bytes: gs.bytes, components: conn.components, largestShare: Math.round(conn.largestShare * 1000) / 1000, prefabKinds: stats.prefabKinds, ferryLinks: stats.ferryLinks },
      tiles: { index: `${world}/tiles/index.json`, lods: LODS, files: ts.files, gzBytes: ts.gzBytes },
      cities: { file: `${world}/cities.json`, count: cities.length },
      depots: depots.length, presence: `${world}/presence.bin`,
    });
  });
  // mondes d'une génération précédente qui ne font plus partie du plan (mod de carte désactivé)
  if (s) {
    for (const d of fs.readdirSync(OUT, { withFileTypes: true })) {
      if (d.isDirectory() && !worldIds.includes(d.name) && fs.existsSync(path.join(OUT, d.name, 'graph.bin'))) {
        log(`monde « ${d.name} » retiré (plus de mod actif pour cette carte)`);
        fs.rmSync(path.join(OUT, d.name), { recursive: true, force: true });
      }
    }
  }
  allDepots.sort((a, b) => a.world.localeCompare(b.world) || a.cityName.localeCompare(b.cityName, 'fr') || a.companyName.localeCompare(b.companyName, 'fr'));
  fs.writeFileSync(path.join(OUT, 'depots.json'), JSON.stringify({ source: sources, generated: new Date().toISOString(), depots: allDepots }, null, 1));
  const wj = { version: 1, generated: new Date().toISOString(), tool: 'server/tools/build-map.js (ts-map MIT + map-export)', toolVersion: src.MAP_TOOL_VERSION, fingerprint: fp, worlds };
  if (s) { wj.game = { dir: s.game.dir, via: s.game.via }; wj.modsVia = s.active.via; wj.ignored = s.plan.ignored.filter((x) => x.why !== 'pas de carte').map((x) => ({ name: x.name, why: x.why })); }
  fs.writeFileSync(path.join(OUT, 'worlds.json'), JSON.stringify(wj, null, 1));
  progress('done', 100, `carte prête : ${worlds.map((w) => w.name).join(', ')}`);
  log(`terminé : ${worlds.map((w) => w.id).join(', ')} -> ${OUT}`);
}

// Zones bâties d'un monde -> <monde>/areas.json : { world, areas: [[x, z, x, z, ...], ...] } (polygones des zones de
// carte du jeu, au décimètre). Lues par mapdata.areas() puis router.setAreas() (adresses près des bâtiments).
function writeAreas(raw, dir, world) {
  const r1 = (v) => Math.round(v * 10) / 10;
  const areas = (raw.areas || []).map((a) => a.slice(3).map(r1)).filter((p) => p.length >= 6);
  fs.writeFileSync(path.join(dir, 'areas.json'), JSON.stringify({ world, areas }));
  return areas.length;
}

// node tools/build-map.js --areas-only : écrit seulement areas.json de chaque monde déjà généré, depuis les exports
// bruts en cache (pas de nouvelle extraction ni de graphe : quelques secondes, possible pendant une partie)
function areasOnly() {
  const only = opt('--world');
  const ids = fs.existsSync(RAW) ? fs.readdirSync(RAW).filter((f) => f.endsWith('.raw.json')).map((f) => f.slice(0, -9)) : [];
  for (const world of ids) {
    if (only && world !== only) continue;
    const dir = path.join(OUT, world);
    if (!fs.existsSync(path.join(dir, 'graph.bin'))) continue;
    const raw = JSON.parse(fs.readFileSync(path.join(RAW, `${world}.raw.json`), 'utf8'));
    log(`${world} : ${writeAreas(raw, dir, world)} zones bâties -> ${path.join(dir, 'areas.json')}`);
  }
}

try { if (process.argv.includes('--areas-only')) areasOnly(); else main(); } catch (e) {
  console.error(`ERREUR : ${e.message}`);
  if (PROGRESS) console.log('@@progress ' + JSON.stringify({ step: 'error', pct: 0, detail: e.message, code: e.code || 'ERROR' }));
  process.exitCode = e.code === 'NOGAME' ? 4 : 1;
}
