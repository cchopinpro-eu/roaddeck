'use strict';
// RoadDeck - pack « amis » : des joueurs RoadDeck se voient sur la carte, en temps quasi réel.
//
// Un convoi est désigné par un code court (ex. « K7Q-4MX ») partagé hors ligne ; aucun compte. Tant que le pack « amis »
// est actif et qu'un convoi est rejoint, ce module envoie toutes les 4 s la position du camion à l'API
// (leaderboard-api, POST /v1/convoy/:code/pos) et relaie aux appareils, par WebSocket, la liste des autres membres :
//   { t: 'friends', type: 'friends', code, status, error, world, list: [{ id, pseudo, world, here, x, z, heading, speed,
//     job, age, dist }] }
// heading : degrés, 0 = nord (-z), sens horaire ; speed : km/h ; age : secondes depuis la position ; here : même carte
// que ce PC ; dist : distance à vol d'oiseau (m) au moment de l'envoi (null si inconnue ou autre carte).
//
// Positions envoyées : seulement en mode « En direct » (données du jeu), jamais celles du camion de démo
// (ROADDECK_FRIENDS_DEMO=1 : les envoyer quand même, pour les essais). Sans position, la liste est lue (GET).
// Réglages : data/settings.json, objet friends = { code, pseudo, id } (id : identifiant aléatoire de l'installation,
// jamais renvoyé par l'API). API : ROADDECK_FRIENDS_API (défaut https://roaddeck-api.digi-nord.eu).
//
// API locale (branchée par handle(), appelée depuis server/index.js) :
//   GET  /api/friends                           -> view()
//   POST /api/friends { action: 'create' }       crée un convoi (code tiré par l'API) et le rejoint
//   POST /api/friends { action: 'join', code }   rejoint un convoi
//   POST /api/friends { action: 'leave' }        quitte le convoi
//   POST /api/friends { pseudo }                 change le pseudo (peut accompagner create / join)
const crypto = require('crypto');

let isOn = () => true;
try { isOn = require('./modules').isOn; } catch {}

const API = (process.env.ROADDECK_FRIENDS_API || 'https://roaddeck-api.digi-nord.eu').replace(/\/+$/, '');
const PERIOD_MS = Math.max(1000, +process.env.ROADDECK_FRIENDS_MS || 4000);
const SEND_DEMO = process.env.ROADDECK_FRIENDS_DEMO === '1';
const TIMEOUT_MS = 8000;
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_RE = new RegExp(`^[${ALPHABET}]{6}$`);

function normCode(raw) {
  if (typeof raw !== 'string' || raw.length > 16) return null;
  const c = raw.toUpperCase().replace(/[\s-]/g, '');
  return CODE_RE.test(c) ? `${c.slice(0, 3)}-${c.slice(3)}` : null;
}
// même règle de forme que l'API (src/validate.js) ; l'API filtre en plus les pseudos réservés ou grossiers
function checkPseudo(raw) {
  const p = String(raw == null ? '' : raw).normalize('NFC').replace(/\s+/g, ' ').trim();
  const n = [...p].length;
  if (n < 3 || n > 20) return { ok: false, error: 'Pseudo : 3 à 20 caractères.' };
  if (!/^[\p{Script=Latin}0-9 _.\-]+$/u.test(p) || !/\p{L}/u.test(p)) return { ok: false, error: 'Pseudo : lettres, chiffres, espace, _ . - seulement.' };
  if (/^[ _.\-]|[ _.\-]$/.test(p) || /[ _.\-]{2,}/.test(p)) return { ok: false, error: 'Pseudo : séparateurs mal placés.' };
  return { ok: true, pseudo: p };
}
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f<>"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

let ctx = { settings: () => ({}), save: () => {}, broadcast: () => {}, state: () => null, log: (t) => console.log(t) };
const st = {
  status: 'off',      // off | idle | ok | waiting | offline | error
  error: '',
  list: [],
  you: '',
  world: null,
  nextAt: 0,
  busy: false,
  lastSig: '',
  timer: null,
};

function conf() {
  const s = ctx.settings() || {};
  if (!s.friends || typeof s.friends !== 'object') s.friends = {};
  return s.friends;
}
function installId() {
  const f = conf();
  if (!/^[a-f0-9]{32}$/.test(f.id || '')) { f.id = crypto.randomBytes(16).toString('hex'); persist(); }
  return f.id;
}
function persist() { try { ctx.save(); } catch (e) { ctx.log(`[AMIS] enregistrement impossible : ${e.message}`); } }

function view() {
  const f = conf();
  return { on: isOn('amis'), code: normCode(f.code) || '', pseudo: typeof f.pseudo === 'string' ? f.pseudo : '', status: st.status, error: st.error, world: st.world, list: st.list, api: API };
}
function message() { return { t: 'friends', type: 'friends', ...view() }; }
function emit(force) {
  const m = message();
  const sig = JSON.stringify(m);
  if (!force && sig === st.lastSig) return;
  st.lastSig = sig;
  try { ctx.broadcast(sig); } catch {}
}

async function call(method, pathname, body) {
  const res = await fetch(API + pathname, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let j = null;
  try { j = await res.json(); } catch {}
  return { status: res.status, j: j || {}, retry: +res.headers.get('retry-after') || 0 };
}

// position actuelle (ou null) : { world, x, z, heading, speed, job }
function myPos() {
  let s = null;
  try { s = ctx.state(); } catch {}
  if (!s || !s.s) return { world: s && s.world, pos: null };
  const world = s.world === 'idf' || s.world === 'europe' ? s.world : null;
  const p = s.s.pos || {};
  const usable = world && (s.live || SEND_DEMO) && Number.isFinite(p.x) && Number.isFinite(p.z) && !(p.x === 0 && p.z === 0);
  if (!usable) return { world, pos: null, at: p };
  // le cap du jeu (tours, sens trigonométrique, 0 = nord) -> degrés dans le sens horaire
  const hd = (((-(+p.hd || 0)) % 1) + 1) % 1;
  const j = s.s.job || {};
  const job = j.active ? clean(j.dstCity ? `${j.cargo ? j.cargo + ' → ' : '→ '}${j.dstCity}` : j.cargo, 60) : '';
  return {
    world, at: p,
    pos: { world, x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10, heading: Math.round(hd * 360) % 360, speed: Math.min(300, Math.round(Math.abs(+s.s.speedKmh || 0))), job: job || null },
  };
}

function setList(members, me) {
  const here = me.world;
  st.world = here || null;
  st.list = (members || []).filter((m) => m && m.id !== st.you).map((m) => {
    const same = !!here && m.world === here;
    const d = same && me.at && Number.isFinite(me.at.x) ? Math.round(Math.hypot(m.x - me.at.x, m.z - me.at.z)) : null;
    return { id: m.id, pseudo: m.pseudo, world: m.world, here: same, x: m.x, z: m.z, heading: m.heading, speed: m.speed, job: m.job || null, age: m.age || 0, dist: d };
  });
}

async function tick() {
  const now = Date.now();
  if (st.busy || now < st.nextAt) return;
  const f = conf();
  const code = normCode(f.code);
  if (!isOn('amis') || !code) {
    const next = isOn('amis') ? 'idle' : 'off';
    if (st.list.length || st.status !== next) { st.list = []; st.status = next; st.error = ''; emit(); }
    return;
  }
  st.busy = true;
  st.nextAt = now + PERIOD_MS;
  try {
    const me = myPos();
    const pseudo = checkPseudo(f.pseudo);
    let r;
    if (me.pos && pseudo.ok) {
      r = await call('POST', `/v1/convoy/${code}/pos`, { installId: installId(), pseudo: pseudo.pseudo, ...me.pos });
      if (r.status === 200 && r.j.you) st.you = r.j.you;
    } else {
      r = await call('GET', `/v1/convoy/${code}`);
    }
    if (normCode(conf().code) !== code) return; // convoi quitté pendant la requête
    if (r.status === 200) {
      setList(r.j.members, me);
      st.status = st.list.length ? 'ok' : 'waiting';
      st.error = !pseudo.ok ? 'Choisissez un pseudo pour apparaître chez vos amis.' : !me.pos ? 'Votre position sera partagée quand le jeu tournera.' : '';
    } else if (r.status === 404) {
      st.list = []; st.status = 'waiting'; st.error = 'Personne dans ce convoi pour l’instant : vérifiez le code.';
    } else if (r.status === 429) {
      st.status = 'error'; st.error = 'Trop de requêtes, nouvel essai bientôt.';
      st.nextAt = Date.now() + Math.max(PERIOD_MS, r.retry * 1000);
    } else if (r.status === 409) {
      st.list = []; st.status = 'error'; st.error = 'Convoi complet (16 membres).';
      st.nextAt = Date.now() + 30e3;
    } else {
      st.status = 'error'; st.error = `Serveur des convois : ${r.j.error || `erreur ${r.status}`}`;
      st.nextAt = Date.now() + 30e3;
    }
  } catch (e) {
    st.status = 'offline'; st.error = 'Serveur des convois injoignable (connexion Internet ?).';
    st.list = st.list.filter((m) => m.age < 60);
    st.nextAt = Date.now() + 15e3;
  } finally {
    st.busy = false;
  }
  emit();
}

function kick() { st.nextAt = 0; setImmediate(() => tick().catch(() => {})); }

// ------------------------------------------------------------------ actions
async function act(b) {
  const f = conf();
  if (Object.prototype.hasOwnProperty.call(b, 'pseudo')) {
    const p = checkPseudo(b.pseudo);
    if (!p.ok) return { ok: false, status: 400, error: p.error };
    f.pseudo = p.pseudo;
    persist();
  }
  const action = b.action;
  if (action === 'leave') {
    const code = normCode(f.code);
    delete f.code;
    persist();
    st.list = []; st.you = ''; st.error = ''; st.status = isOn('amis') ? 'idle' : 'off';
    if (code) call('DELETE', `/v1/convoy/${code}/pos`, { installId: installId() }).catch(() => {});
    ctx.log('[AMIS] convoi quitté');
    return { ok: true };
  }
  if (action === 'create' || action === 'join') {
    if (!isOn('amis')) return { ok: false, status: 409, error: 'Pack « Amis sur la carte » désactivé.' };
    if (!checkPseudo(f.pseudo).ok) return { ok: false, status: 400, error: 'Choisissez d’abord un pseudo (3 à 20 caractères).' };
    let code;
    if (action === 'join') {
      code = normCode(b.code);
      if (!code) return { ok: false, status: 400, error: 'Code invalide : 6 caractères, par exemple K7Q-4MX.' };
    } else {
      let r;
      try { r = await call('POST', '/v1/convoy'); } catch { return { ok: false, status: 502, error: 'Serveur des convois injoignable.' }; }
      if (r.status !== 201 || !normCode(r.j.code)) return { ok: false, status: r.status === 429 ? 429 : 502, error: r.status === 429 ? 'Trop de convois créés, réessayez plus tard.' : `Création impossible : ${r.j.error || `erreur ${r.status}`}` };
      code = normCode(r.j.code);
    }
    const old = normCode(f.code);
    if (old && old !== code) call('DELETE', `/v1/convoy/${old}/pos`, { installId: installId() }).catch(() => {});
    f.code = code;
    persist();
    st.list = []; st.you = ''; st.error = ''; st.status = 'waiting';
    ctx.log(`[AMIS] convoi ${action === 'create' ? 'créé' : 'rejoint'}`);
    kick();
    return { ok: true };
  }
  if (action != null) return { ok: false, status: 400, error: 'action : create, join ou leave' };
  kick();
  return { ok: true };
}

// ------------------------------------------------------------------ HTTP
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (d) => { size += d.length; if (size > 4096) { reject(new Error('trop gros')); req.destroy(); } else chunks.push(d); });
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
  if (pathname !== '/api/friends') return false;
  if (req.method === 'GET' || req.method === 'HEAD') { send(res, 200, view()); return true; }
  if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'GET ou POST' }); return true; }
  readBody(req).then(async (b) => {
    const r = await act(b && typeof b === 'object' && !Array.isArray(b) ? b : {});
    emit(true);
    const v = view();
    send(res, r.ok ? 200 : r.status || 400, { ...v, ok: r.ok, error: r.ok ? v.error : r.error });
  }).catch((e) => send(res, 400, { ok: false, error: `requête invalide : ${e.message}` }));
  return true;
}

// ------------------------------------------------------------------ démarrage
// opts : { settings: () => objet des réglages (muté en place), save(), broadcast(texte), log(texte),
//          state: () => ({ live: bool, world: 'idf'|'europe'|null, s: état normalisé (normalize() de index.js) }) }
function init(opts = {}) {
  ctx = { ...ctx, ...opts };
  st.status = isOn('amis') ? (normCode(conf().code) ? 'waiting' : 'idle') : 'off';
  try { require('./modules').onChange((id) => { if (id === 'amis') { kick(); emit(true); } }); } catch {}
  if (!st.timer) { st.timer = setInterval(() => tick().catch(() => {}), 500); st.timer.unref(); }
  return module.exports;
}
function stop() { if (st.timer) clearInterval(st.timer); st.timer = null; }

module.exports = { init, stop, handle, view, message, tick, normCode, checkPseudo, _st: st };
