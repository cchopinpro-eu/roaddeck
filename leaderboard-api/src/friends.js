'use strict';
// Pack « amis » : convois de joueurs RoadDeck qui se voient sur la carte, en temps quasi réel.
//   POST   /v1/convoy                 crée un convoi -> 201 { ok, code: "K7Q-4MX", memberTtl, maxMembers }
//   POST   /v1/convoy/:code/pos       position d'un membre (toutes les 3 à 5 s) -> { ok, you, members, memberTtl }
//   GET    /v1/convoy/:code           membres actifs -> { code, members, memberTtl } (404 si le convoi n'existe pas)
//   DELETE /v1/convoy/:code/pos       quitter le convoi ({ installId }) -> { ok, removed }
// Aucun compte : le code court, partagé hors ligne, est le seul secret. Tout est en mémoire : un membre disparaît 60 s
// après sa dernière position, un convoi vide est oublié après CONVOY_IDLE_MS. Les positions sont des coordonnées du
// monde du jeu (pas des données réelles), gardées éphémères quand même. Ni IP ni installId dans les réponses : chaque
// membre a un identifiant dérivé (empreinte salée du code + installId, sel tiré au démarrage), différent d'un convoi
// à l'autre. Une position envoyée à un code bien formé mais inconnu recrée le convoi (redémarrage de l'API : les
// joueurs n'ont pas à échanger un nouveau code) ; l'énumération des codes est bornée par CODES_PER_IP.
const crypto = require('crypto');
const { RateLimiter } = require('./ratelimit');
const { checkPseudo } = require('./validate');
const { validId } = require('./discover');

// alphabet sans caractère ambigu (ni 0/O, ni 1/I/L) : 31^6 ≈ 887 millions de codes
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_RE = new RegExp(`^[${ALPHABET}]{6}$`);
const WORLDS = ['idf', 'europe'];
const COORD_MAX = 1e6;      // m : bien au-delà de la carte d'Europe d'ETS2
const SPEED_MAX = 300;      // km/h
const JOB_MAX = 60;

const DEFAULTS = {
  maxMembers: 16,
  memberTtlMs: 60e3,
  convoyIdleMs: 12 * 3600e3, // convoi sans membre actif : oublié au bout de 12 h
  maxConvoys: 20000,
};

const FRIEND_RULES = {
  cvCreate: { max: 10, windowMs: 3600e3 },   // créations de convoi par IP et par heure
  cvPos: { max: 120, windowMs: 60e3 },       // positions par IP et par minute (plusieurs PC dans un foyer)
  cvPosInstall: { max: 30, windowMs: 60e3 }, // positions par installation et par minute (une toutes les 2 s au plus)
  cvGet: { max: 60, windowMs: 60e3 },        // lectures par IP et par minute
  cvCodes: { max: 30, windowMs: 3600e3 },    // codes distincts touchés par IP et par heure (anti-énumération)
};

// « k7q4mx », « K7Q-4MX », « k7q 4mx » -> « K7Q-4MX » ; null si mal formé
function normCode(raw) {
  if (typeof raw !== 'string' || raw.length > 16) return null;
  const c = raw.toUpperCase().replace(/[\s-]/g, '');
  return CODE_RE.test(c) ? `${c.slice(0, 3)}-${c.slice(3)}` : null;
}

function randomCode() {
  let s = '';
  for (let i = 0; i < 6; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `${s.slice(0, 3)}-${s.slice(3)}`;
}

const fin = (v) => typeof v === 'number' && Number.isFinite(v);

// body : { installId, pseudo, world, x, z, heading, speed, job? }. Renvoie { ok, rec } ou { ok: false, error }.
// heading : degrés, 0 = nord (-z dans le jeu), sens horaire ; speed : km/h.
function checkPos(body) {
  const bad = (error) => ({ ok: false, error });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('objet JSON attendu');
  for (const k of Object.keys(body)) if (!['installId', 'pseudo', 'world', 'x', 'z', 'heading', 'speed', 'job', 'v'].includes(k)) return bad(`champ inconnu : ${k}`);
  if (!validId(body.installId)) return bad('installId : 16 à 64 caractères [A-Za-z0-9_-]');
  if (body.v !== undefined && (typeof body.v !== 'string' || body.v.length > 16)) return bad('v : 16 caractères au plus');
  const p = checkPseudo(body.pseudo);
  if (!p.ok) return bad(p.error);
  if (!WORLDS.includes(body.world)) return bad(`world : ${WORLDS.join(' ou ')}`);
  if (!fin(body.x) || !fin(body.z) || Math.abs(body.x) > COORD_MAX || Math.abs(body.z) > COORD_MAX) return bad('x, z : nombres (coordonnées du jeu)');
  if (!fin(body.heading) || body.heading < 0 || body.heading > 360) return bad('heading : degrés, 0 à 360');
  if (!fin(body.speed) || body.speed < 0 || body.speed > SPEED_MAX) return bad(`speed : km/h, 0 à ${SPEED_MAX}`);
  let job = null;
  if (body.job !== undefined && body.job !== null) {
    if (typeof body.job !== 'string') return bad('job : texte');
    job = body.job.normalize('NFC').replace(/\s+/g, ' ').trim();
    if ([...job].length > JOB_MAX || /[\u0000-\u001f\u007f<>"'`\\]/.test(job)) return bad(`job : ${JOB_MAX} caractères, sans < > " ' \` \\`);
    if (!job) job = null;
  }
  return {
    ok: true,
    rec: {
      installId: body.installId, pseudo: p.pseudo, world: body.world,
      x: Math.round(body.x * 10) / 10, z: Math.round(body.z * 10) / 10,
      heading: Math.round(body.heading) % 360, speed: Math.round(body.speed), job,
    },
  };
}

// ------------------------------------------------------------------ stockage en mémoire
class ConvoyStore {
  constructor(o = {}) {
    this.o = { ...DEFAULTS, ...o };
    this.salt = o.salt || crypto.randomBytes(16).toString('hex');
    this.map = new Map(); // code -> { code, created, touched, members: Map(id -> membre) }
  }

  idFor(code, installId) { return crypto.createHash('sha256').update(`${this.salt}:${code}:${installId}`).digest('hex').slice(0, 12); }

  _fresh(c, now) {
    for (const [k, m] of c.members) if (m.at + this.o.memberTtlMs <= now) c.members.delete(k);
    return c;
  }

  _room(now) {
    if (this.map.size < this.o.maxConvoys) return true;
    this.purge(now);
    return this.map.size < this.o.maxConvoys;
  }

  create(now = Date.now()) {
    if (!this._room(now)) return null;
    let code;
    do code = randomCode(); while (this.map.has(code));
    this.map.set(code, { code, created: now, touched: now, members: new Map() });
    return code;
  }

  has(code) { return this.map.has(code); }

  put(code, rec, now = Date.now()) {
    let c = this.map.get(code);
    if (!c) {
      if (!this._room(now)) return { ok: false, status: 503, error: 'service saturé, réessayez plus tard' };
      c = { code, created: now, touched: now, members: new Map() };
      this.map.set(code, c);
    }
    this._fresh(c, now);
    const id = this.idFor(code, rec.installId);
    if (!c.members.has(id) && c.members.size >= this.o.maxMembers) return { ok: false, status: 409, error: `convoi complet (${this.o.maxMembers} membres)` };
    c.members.set(id, { id, pseudo: rec.pseudo, world: rec.world, x: rec.x, z: rec.z, heading: rec.heading, speed: rec.speed, job: rec.job, at: now });
    c.touched = now;
    return { ok: true, you: id, members: this.list(code, now) };
  }

  // membres actifs (null si le convoi n'existe pas), le plus récent en tête
  list(code, now = Date.now()) {
    const c = this.map.get(code);
    if (!c) return null;
    this._fresh(c, now);
    return [...c.members.values()].sort((a, b) => b.at - a.at).map((m) => ({
      id: m.id, pseudo: m.pseudo, world: m.world, x: m.x, z: m.z, heading: m.heading, speed: m.speed, job: m.job,
      age: Math.max(0, Math.round((now - m.at) / 1000)),
    }));
  }

  remove(code, installId, now = Date.now()) {
    const c = this.map.get(code);
    if (!c) return false;
    const done = c.members.delete(this.idFor(code, installId));
    if (done) c.touched = now;
    return done;
  }

  purge(now = Date.now()) {
    for (const [code, c] of this.map) {
      this._fresh(c, now);
      if (!c.members.size && c.touched + this.o.convoyIdleMs <= now) this.map.delete(code);
    }
  }

  get size() { return this.map.size; }
}

// ------------------------------------------------------------------ routes HTTP
// ctx : { now, send, clientIp, readJsonBody, limited, log, store?, rules? } (fournis par src/app.js)
function convoyRoutes(ctx) {
  const store = ctx.store || new ConvoyStore(ctx.storeOpts);
  const limiter = new RateLimiter({ ...FRIEND_RULES, ...(ctx.rules || {}) });
  const salt = crypto.randomBytes(16).toString('hex');
  const seen = new Map(); // empreinte(IP|code) -> expiration : codes distincts touchés par une IP
  const counters = { created: 0, positions: 0 };
  const { now, send, limited } = ctx;

  // anti-énumération : chaque code nouveau pour cette IP compte dans cvCodes
  function touchCode(ip, code) {
    const t = now();
    const k = crypto.createHash('sha256').update(`${salt}:${ip}|${code}`).digest('hex').slice(0, 24);
    const exp = seen.get(k);
    if (exp && exp > t) return 0;
    const wait = limiter.take('cvCodes', ip, t);
    if (!wait) seen.set(k, t + FRIEND_RULES.cvCodes.windowMs);
    return wait;
  }

  async function handle(req, res, pathname) {
    // convois : serveur RoadDeck seulement (Node, sans en-tête Origin), jamais un navigateur
    if (req.headers.origin) return send(res, 403, { error: 'convoi : appel depuis un navigateur refusé' });
    const ip = ctx.clientIp(req);
    const parts = pathname.split('/').filter(Boolean); // v1, convoy, code?, pos?

    if (parts.length === 2) {
      if (req.method !== 'POST') return send(res, 405, { error: 'méthode non autorisée' }, { Allow: 'POST' });
      const wait = limiter.take('cvCreate', ip, now());
      if (wait) return limited(res, wait, 'créations de convoi par IP');
      const code = store.create(now());
      if (!code) return send(res, 503, { error: 'service saturé, réessayez plus tard' });
      touchCode(ip, code);
      counters.created++;
      ctx.log('[convoi] créé');
      return send(res, 201, { ok: true, code, memberTtl: store.o.memberTtlMs / 1000, maxMembers: store.o.maxMembers });
    }

    let raw = '';
    try { raw = decodeURIComponent(parts[2] || ''); } catch {}
    const code = normCode(raw);
    if (!code || parts.length > 4 || (parts.length === 4 && parts[3] !== 'pos')) return send(res, 404, { error: 'introuvable' });

    if (parts.length === 3) {
      if (req.method !== 'GET') return send(res, 405, { error: 'méthode non autorisée' }, { Allow: 'GET' });
      let wait = limiter.take('cvGet', ip, now());
      if (wait) return limited(res, wait, 'lectures de convoi par IP');
      wait = touchCode(ip, code);
      if (wait) return limited(res, wait, 'codes de convoi par IP');
      const members = store.list(code, now());
      if (!members) return send(res, 404, { error: 'convoi inconnu ou expiré' });
      return send(res, 200, { code, members, memberTtl: store.o.memberTtlMs / 1000 });
    }

    // /v1/convoy/:code/pos
    if (req.method !== 'POST' && req.method !== 'DELETE') return send(res, 405, { error: 'méthode non autorisée' }, { Allow: 'POST, DELETE' });
    let wait = limiter.take('cvPos', ip, now());
    if (wait) return limited(res, wait, 'positions de convoi par IP');
    const body = await ctx.readJsonBody(req, res);
    if (body === null) return undefined;
    if (req.method === 'DELETE') {
      if (!body || !validId(body.installId)) return send(res, 400, { error: 'installId : 16 à 64 caractères [A-Za-z0-9_-]' });
      return send(res, 200, { ok: true, removed: store.remove(code, body.installId, now()) });
    }
    const v = checkPos(body);
    if (!v.ok) return send(res, 400, { error: v.error });
    wait = touchCode(ip, code);
    if (wait) return limited(res, wait, 'codes de convoi par IP');
    // clé de limite : empreinte de l'installation, pas l'identifiant lui-même
    const inst = crypto.createHash('sha256').update(`${salt}:i:${v.rec.installId}`).digest('hex').slice(0, 24);
    wait = limiter.take('cvPosInstall', inst, now());
    if (wait) return limited(res, wait, 'positions de convoi par installation');
    const r = store.put(code, v.rec, now());
    if (!r.ok) return send(res, r.status, { error: r.error });
    counters.positions++;
    return send(res, 200, { ok: true, code, you: r.you, members: r.members, memberTtl: store.o.memberTtlMs / 1000 });
  }

  function purge(t = now()) {
    store.purge(t);
    limiter.purge(t);
    for (const [k, exp] of seen) if (exp <= t) seen.delete(k);
  }

  return { handle, purge, store, limiter, counters };
}

const isConvoyPath = (p) => p === '/v1/convoy' || p.startsWith('/v1/convoy/');

module.exports = { convoyRoutes, ConvoyStore, checkPos, normCode, randomCode, isConvoyPath, FRIEND_RULES, ALPHABET };
