'use strict';
// RoadDeck - « packs » : modules activables et désactivables (le GPS de base est le seul toujours actif).
//
// Contrat (stable, utilisé par les autres modules du serveur) :
//   const modules = require('./modules');
//   modules.isOn('radars')        -> true / false (pack inconnu : false ; 'gps' : toujours true)
//   modules.onChange((id, on) => ...)  rappel à chaque changement d'un pack
//   modules.register({ id, label, desc, icon, def })  déclare un pack de plus (ou change le libellé / l'état par défaut
//                                  d'un pack connu) ; à appeler au chargement du module concerné
//
// Persistance : data/settings.json, objet settings.modules = { id: bool } (seuls les choix de l'utilisateur y sont
// écrits ; sinon l'état par défaut du pack s'applique).
// États par défaut (choix de l'utilisateur) : actifs = vtc, gpspro, radars, carnet, classement (participation coupée
// tant qu'aucun pseudo n'est choisi), obs (rien ne tourne tant qu'obs.html n'est pas ouvert) ; coupés = livreur et
// autoecole (modes de jeu à part), discord (Application ID requis), amis (code de convoi requis).
//
// API HTTP (branchée par handle(), appelée depuis server/index.js) :
//   GET  /api/modules                 { modules: [{ id, label, desc, icon, on, core, blocked? }], discord: {...} }
//   POST /api/modules {id, on}         change un pack -> { ok, modules, ... } ; 409 si impossible (ex. Discord sans ID)
//   POST /api/modules {discordClientId} règle l'« Application ID » Discord (settings.discordClientId)
// Diffusion WebSocket à chaque changement : { t: 'modules', type: 'modules', on: { id: bool } } ; le même objet `on`
// figure dans le message « hello » (champ modules).
//
// Pack discord : statut Discord (rich presence, server/discord.js). Il reste coupé tant que settings.discordClientId
// n'est pas renseigné (voir docs/discord.md).

const PACKS = [
  { id: 'gps', label: 'GPS', desc: 'Carte, itinéraire et guidage vocal. Toujours actif.', icon: 'nav', core: true, def: true },
  { id: 'vtc', label: 'RoadDeck VTC', desc: 'Courses de clients, gains, carrière et téléphone en cabine.', icon: 'vtc', def: true },
  { id: 'livreur', label: 'Livreur', desc: 'Tournées de livraison en ville, colis et créneaux.', icon: 'job', def: false },
  { id: 'autoecole', label: 'Auto-école', desc: 'Leçons et examen : clignotants, limites, priorités.', icon: 'school', def: false },
  { id: 'radars', label: 'Radars et alertes', desc: 'Radars, zones de danger et alertes de vitesse.', icon: 'radar', def: true },
  { id: 'carnet', label: 'Carnet de bord', desc: 'Journal des trajets, kilomètres, carburant et dépenses.', icon: 'book', def: true },
  { id: 'obs', label: 'Overlay OBS', desc: 'Widgets transparents pour vos vidéos et diffusions (obs.html).', icon: 'monitor', def: true },
  { id: 'discord', label: 'Statut Discord', desc: 'Affiche votre course ou votre trajet sur votre profil Discord.', icon: 'chat', def: false, needs: 'discordClientId' },
  { id: 'classement', label: 'Classement en ligne', desc: 'Compare vos journées VTC, de façon anonyme.', icon: 'star', def: true },
  { id: 'amis', label: 'Amis sur la carte', desc: 'Voir la position de vos amis RoadDeck sur la carte.', icon: 'users', def: false },
];
const byId = new Map(PACKS.map((p) => [p.id, p]));

let ctx = { settings: () => ({}), save: () => {}, broadcast: () => {}, log: (t) => console.log(t) };
const listeners = [];
let discord = null;

const validId = (id) => typeof id === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(id);
const DISCORD_ID_RE = /^\d{15,22}$/;

function stored() {
  const s = ctx.settings() || {};
  return s.modules && typeof s.modules === 'object' ? s.modules : {};
}
function discordClientId() {
  const v = String((ctx.settings() || {}).discordClientId || '').trim();
  return DISCORD_ID_RE.test(v) ? v : '';
}
// raison pour laquelle un pack ne peut pas être activé (ou '' s'il le peut)
function blocked(p) {
  if (p.needs === 'discordClientId' && !discordClientId()) return 'Renseignez d’abord l’Application ID Discord.';
  return '';
}
// choix de l'utilisateur (ou état par défaut), sans tenir compte des blocages
function wanted(id) {
  const p = byId.get(id);
  if (!p) return false;
  if (p.core) return true;
  const s = stored();
  return typeof s[id] === 'boolean' ? s[id] : !!p.def;
}
function isOn(id) {
  const p = byId.get(id);
  if (!p) return false;
  if (p.core) return true;
  return wanted(id) && !blocked(p);
}
function onMap() {
  const o = {};
  for (const p of PACKS) o[p.id] = isOn(p.id);
  return o;
}
function list() {
  return PACKS.map((p) => {
    const b = p.core ? '' : blocked(p);
    const o = { id: p.id, label: p.label, desc: p.desc, icon: p.icon, on: isOn(p.id), core: !!p.core };
    if (b) { o.blocked = b; o.wanted = wanted(p.id); }
    return o;
  });
}
function discordInfo() {
  return { clientId: discordClientId(), status: discord ? discord.status() : { state: 'off' } };
}
function view() { return { modules: list(), discord: discordInfo() }; }
function message() { return { t: 'modules', type: 'modules', on: onMap() }; }

function notify(before) {
  const after = onMap();
  const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
  if (!changed.length) return changed;
  try { ctx.broadcast(JSON.stringify(message())); } catch {}
  for (const id of changed) {
    for (const f of listeners) { try { f(id, after[id]); } catch (e) { ctx.log(`[PACKS] erreur dans un rappel (${id}) : ${e.message}`); } }
  }
  return changed;
}
function persist() {
  try { ctx.save(); } catch (e) { ctx.log(`[PACKS] enregistrement impossible : ${e.message}`); }
}

// Active ou désactive un pack. Renvoie { ok, error? }.
function set(id, on) {
  const p = byId.get(id);
  if (!p) return { ok: false, status: 404, error: 'pack inconnu' };
  if (typeof on !== 'boolean') return { ok: false, status: 400, error: '« on » doit valoir true ou false' };
  if (p.core) return on ? { ok: true } : { ok: false, status: 409, error: `${p.label} est toujours actif` };
  if (on && blocked(p)) return { ok: false, status: 409, error: blocked(p) };
  const before = onMap();
  const s = ctx.settings();
  if (!s.modules || typeof s.modules !== 'object') s.modules = {};
  s.modules[id] = on;
  persist();
  if (notify(before).length) ctx.log(`[PACKS] ${p.label} : ${on ? 'activé' : 'désactivé'}`);
  return { ok: true };
}
function setDiscordClientId(v) {
  v = String(v == null ? '' : v).trim();
  if (v && !DISCORD_ID_RE.test(v)) return { ok: false, status: 400, error: 'Application ID invalide (15 à 22 chiffres).' };
  const before = onMap();
  const s = ctx.settings();
  if (v) s.discordClientId = v; else delete s.discordClientId;
  // un ID saisi pour la première fois : le pack s'active (c'est l'intention évidente)
  if (v && (!s.modules || typeof s.modules.discord !== 'boolean')) { s.modules = s.modules || {}; s.modules.discord = true; }
  persist();
  notify(before);
  if (discord) discord.refresh();
  return { ok: true };
}

function register(def) {
  if (!def || !validId(def.id)) throw new Error('modules.register : id invalide');
  const before = onMap();
  const p = byId.get(def.id);
  if (p) {
    for (const k of ['label', 'desc', 'icon']) if (typeof def[k] === 'string') p[k] = def[k];
    if (typeof def.def === 'boolean' && !p.core) p.def = def.def;
  } else {
    const n = { id: def.id, label: String(def.label || def.id), desc: String(def.desc || ''), icon: String(def.icon || 'layers'), def: !!def.def };
    PACKS.push(n);
    byId.set(n.id, n);
  }
  notify(before);
}
function onChange(f) { if (typeof f === 'function') listeners.push(f); }

// ------------------------------------------------------------------ HTTP
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (d) => { size += d.length; if (size > 16384) { reject(new Error('trop gros')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
// Renvoie true si la requête est prise en charge ici.
function handle(pathname, req, res) {
  if (pathname !== '/api/modules') return false;
  if (req.method === 'GET' || req.method === 'HEAD') { send(res, 200, view()); return true; }
  if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'GET ou POST' }); return true; }
  readBody(req).then((b) => {
    b = b && typeof b === 'object' ? b : {};
    let r = { ok: true };
    if (Object.prototype.hasOwnProperty.call(b, 'discordClientId')) r = setDiscordClientId(b.discordClientId);
    if (r.ok && b.id != null) r = set(String(b.id), b.on);
    send(res, r.ok ? 200 : r.status || 400, { ok: r.ok, error: r.error, ...view() });
  }).catch((e) => send(res, 400, { ok: false, error: `requête invalide : ${e.message}` }));
  return true;
}

// ------------------------------------------------------------------ écran neutre du téléphone en cabine
// (pack VTC désactivé : /ingame/phone.txt garde un écran, sans rien de VTC). Format RDS1 : voir server/ingame.js.
function phoneOff(W = 512, H = 1024, x = {}) {
  const k = W / 512;
  const f1 = (v) => (Math.round(v * 10) / 10).toString();
  const col = { bg: '0a0b0dff', text: 'f4f6f8ff', text2: 'a4acb7ff', text3: '6b7380ff', accent: 'ff8a1eff', ink: '1f1000ff' };
  const out = [`RDS1 ${W} ${H} ${x.seq || 1}`, `F ${col.bg}`];
  const m = Math.floor(+x.gameTime || 0) % 1440;
  const hh = x.gameTime > 0 ? `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` : '';
  if (hh) out.push(`T ${col.text} ${f1(96 * k)} 8 c 0 ${f1(H * 0.22)} ${W} ${f1(120 * k)} ${hh}`);
  const s = 120 * k, cx = W / 2, cy = H * 0.5;
  out.push(`R ${col.accent} ${f1(cx - s / 2)} ${f1(cy - s / 2)} ${f1(s)} ${f1(s)} ${f1(32 * k)}`);
  const pts = [[0, -34], [26, 32], [0, 18], [-26, 32]].map(([a, b]) => `${f1(cx + a * k)} ${f1(cy + b * k)}`).join(' ');
  out.push(`P ffffffff 4 ${pts}`);
  out.push(`T ${col.text} ${f1(30 * k)} 8 c 0 ${f1(cy + s / 2 + 22 * k)} ${W} ${f1(44 * k)} RoadDeck`);
  out.push(`T ${col.text3} ${f1(18 * k)} 6 c 0 ${f1(cy + s / 2 + 66 * k)} ${W} ${f1(30 * k)} Écran de bord`);
  out.push(`R ffffff55 ${f1(W / 2 - 70 * k)} ${f1(H - 18 * k)} ${f1(140 * k)} ${f1(6 * k)} ${f1(3 * k)}`);
  out.push('E');
  return out.join('\n') + '\n';
}

// ------------------------------------------------------------------ démarrage
// opts : { settings: () => objet des réglages (muté en place), save(), broadcast(texte), log(texte),
//          discord: { state(), vtc(), guidance, router } (facultatif : démarre le statut Discord) }
function init(opts = {}) {
  ctx = { ...ctx, ...opts };
  if (opts.discord && process.env.ROADDECK_DISCORD !== '0') {
    try {
      const { DiscordPresence } = require('./discord');
      discord = new DiscordPresence({
        ...opts.discord,
        clientId: () => discordClientId(),
        enabled: () => isOn('discord'),
        log: ctx.log,
      });
      discord.start();
      onChange((id) => { if (id === 'discord') discord.refresh(); });
    } catch (e) { ctx.log(`[DISCORD] indisponible : ${e.message}`); }
  }
  return module.exports;
}
function stop() { if (discord) discord.stop(); }

module.exports = { init, stop, isOn, onChange, register, set, setDiscordClientId, list, onMap, hello: onMap, message, view, handle, phoneOff, PACKS };
