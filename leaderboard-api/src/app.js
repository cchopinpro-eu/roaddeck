'use strict';
// Service HTTP de RoadDeck (sans framework) : classement VTC et découverte sur le réseau local.
//   POST /v1/scores                        résumé d'une journée (envoyé par le serveur RoadDeck du joueur)
//   GET  /v1/leaderboard?period=day|week|all[&limit=N]   meilleures journées (une par joueur)
//   POST /v1/discover                      annonce des adresses LAN d'un serveur RoadDeck (TTL ≤ 10 min)
//   GET  /v1/discover                      serveurs RoadDeck annoncés depuis la même IP publique
//   DELETE /v1/discover                    retrait d'une annonce
//   POST /v1/convoy, GET /v1/convoy/:code, POST|DELETE /v1/convoy/:code/pos   pack « amis » (src/friends.js)
//   GET  /health
const http = require('http');
const { checkScore, dayToMs, utcDay } = require('./validate');
const { RateLimiter } = require('./ratelimit');
const { openDb } = require('./db');
const { DiscoveryStore, checkDiscover, validId } = require('./discover');
const { convoyRoutes, isConvoyPath } = require('./friends');
const PKG = require('../package.json');

const MAX_BODY = 2048;

function config(env = process.env) {
  return {
    port: +env.LB_PORT || 3390,
    host: env.LB_HOST || '127.0.0.1',
    dbFile: env.LB_DB || require('path').join(__dirname, '..', 'data', 'leaderboard.db'),
    origins: (env.LB_ORIGINS || 'https://roaddeck.digi-nord.eu').split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: env.LB_TRUST_PROXY || '', // 'cloudflare' (en-tête CF-Connecting-IP) | 'xff' | ''
    pepper: env.LB_PEPPER || '',
    tz: env.LB_TZ || 'Europe/Paris',
    maxAgeDays: +env.LB_MAX_AGE_DAYS || 7,
    cacheMs: env.LB_CACHE_MS != null ? +env.LB_CACHE_MS : 30000,
    quiet: env.LB_QUIET === '1',
    // découverte : refusée si l'IP du client est locale ou privée (proxy mal réglé : tout le monde partagerait la même
    // clé). LB_DISCOVER_ALLOW_LOCAL=1 seulement pour les tests ou un essai sur le PC.
    discoverAllowLocal: env.LB_DISCOVER_ALLOW_LOCAL === '1',
  };
}

const DEFAULT_RULES = {
  ipPost: { max: 30, windowMs: 3600e3 },     // envois par IP et par heure
  ipPostBurst: { max: 6, windowMs: 60e3 },   // envois par IP et par minute
  installHour: { max: 12, windowMs: 3600e3 },// envois par installation et par heure
  installDay: { max: 48, windowMs: 86400e3 },// envois par installation et par jour
  ipGet: { max: 120, windowMs: 60e3 },       // lectures du classement par IP et par minute
  discPost: { max: 40, windowMs: 600e3 },    // annonces (et retraits) par IP et par 10 min
  discGet: { max: 60, windowMs: 60e3 },      // lectures de la découverte par IP et par minute
};

const net = require('net');
function isLocalIp(ip) {
  const a = String(ip || '').replace(/^::ffff:/i, '');
  if (net.isIPv4(a)) {
    const p = a.split('.').map(Number);
    return p[0] === 127 || p[0] === 10 || p[0] === 0 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
  }
  if (net.isIPv6(a)) return a === '::1' || /^f[cd]/i.test(a) || /^fe[89ab]/i.test(a);
  return true;
}

function createApp(cfg = config(), opts = {}) {
  const now = opts.now || (() => Date.now());
  const db = opts.db || openDb(cfg.dbFile, { pepper: cfg.pepper });
  const limiter = new RateLimiter({ ...DEFAULT_RULES, ...(opts.rules || {}) });
  const log = opts.log || ((...a) => { if (!cfg.quiet) console.log(new Date().toISOString(), ...a); });
  const cache = new Map();
  const counters = { accepted: 0, rejected: 0, limited: 0, announced: 0 };
  const discovery = opts.discovery || new DiscoveryStore();

  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const localDay = (t) => dayFmt.format(new Date(t));
  const shiftDay = (day, n) => utcDay(dayToMs(day) + n * 86400000);

  const clientIp = (req) => {
    if (cfg.trustProxy === 'cloudflare' && req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']).trim();
    if (cfg.trustProxy === 'xff' && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',')[0].trim();
    return req.socket.remoteAddress || '?';
  };

  const send = (res, status, obj, headers = {}) => {
    const body = obj === null ? '' : JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      Vary: 'Origin',
      ...headers,
    });
    res.end(body);
  };

  const corsHeaders = (origin) => (origin && cfg.origins.includes(origin)
    ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' }
    : {});

  const limited = (res, secs, why) => {
    counters.limited++;
    log(`[limite] ${why}`);
    send(res, 429, { error: 'trop de requêtes, réessayez plus tard', retryAfter: secs }, { 'Retry-After': String(secs) });
  };

  function leaderboard(period, limit) {
    const t = now();
    const key = `${period}|${limit}`;
    const hit = cache.get(key);
    if (hit && hit.until > t) return hit.data;
    const today = localDay(t);
    let from, to;
    if (period === 'day') { from = today; to = shiftDay(today, 1); }        // +1 : joueurs en avance sur Paris
    else if (period === 'week') { from = shiftDay(today, -6); to = shiftDay(today, 1); }
    else { from = '0000-01-01'; to = '9999-12-31'; }
    const rows = db.top(from, to, limit);
    const data = {
      period, from: period === 'all' ? null : from, to: period === 'all' ? null : today, generated: new Date(t).toISOString(),
      entries: rows.map((r, i) => ({ rank: i + 1, pseudo: r.pseudo, day: r.day, net: r.net, rides: r.rides, rating: r.rating, km: r.km })),
    };
    cache.set(key, { until: t + cfg.cacheMs, data });
    return data;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const len = +req.headers['content-length'];
      if (len > MAX_BODY) { reject(Object.assign(new Error('corps trop grand'), { status: 413 })); return; }
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { reject(Object.assign(new Error('corps trop grand'), { status: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function postScore(req, res) {
    const ip = clientIp(req);
    let wait = limiter.take('ipPostBurst', ip, now()) || limiter.take('ipPost', ip, now());
    if (wait) return limited(res, wait, 'envois par IP');
    const body = await readJsonBody(req, res);
    if (body === null) { counters.rejected++; return undefined; }
    const v = checkScore(body, { now: now(), maxAgeDays: cfg.maxAgeDays });
    if (!v.ok) {
      counters.rejected++;
      log(`[refus] ${v.status} ${v.error}`);
      return send(res, v.status, { error: v.error });
    }
    const inst = db.hashInstall(v.score.installId);
    wait = limiter.take('installHour', inst, now()) || limiter.take('installDay', inst, now());
    if (wait) return limited(res, wait, 'envois par installation');
    const result = db.put(v.score, now());
    counters.accepted++;
    for (const k of [...cache.keys()]) cache.delete(k);
    log(`[score] ${result} ${v.score.day} ${v.score.rides} course(s) ${v.score.net} € v${v.score.version}`);
    // 'banned' : même réponse que 'kept' (l'installation écartée n'en sait rien)
    return send(res, result === 'created' ? 201 : 200, { ok: true, result: result === 'banned' ? 'kept' : result, pseudo: v.score.pseudo });
  }

  async function readJsonBody(req, res) {
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ct !== 'application/json') { send(res, 415, { error: 'Content-Type: application/json attendu' }); return null; }
    try { const v = JSON.parse(await readBody(req)); return v === null ? {} : v; } catch (e) {
      send(res, e.status || 400, { error: e.status === 413 ? 'corps trop grand' : 'JSON invalide' });
      return null;
    }
  }

  // Découverte : la clé est l'IP publique de l'appelant (CF-Connecting-IP derrière le tunnel), jamais journalisée.
  async function discover(req, res, cors) {
    const ip = clientIp(req);
    if (!cfg.discoverAllowLocal && isLocalIp(ip)) {
      return send(res, 503, { error: 'découverte indisponible : IP publique du client inconnue (réglage du proxy)' }, cors);
    }
    if (req.method === 'GET') {
      const wait = limiter.take('discGet', ip, now());
      if (wait) return limited(res, wait, 'lectures de découverte par IP');
      const instances = discovery.list(ip, now());
      // « pcs » : format lu par la page /go et le lanceur (age en secondes) ; « instances » gardé pour compatibilité
      const pcs = instances.slice(0, 10).map((i) => ({ name: i.name, lanUrls: i.lanUrls, age: Math.max(0, Math.round((now() - Date.parse(i.seenAt)) / 1000)) }));
      return send(res, 200, { pcs, instances }, { ...cors, 'Cache-Control': 'no-store', Vary: 'Origin' });
    }
    // POST et DELETE : serveur RoadDeck seulement (pas d'en-tête Origin)
    if (req.headers.origin) return send(res, 403, { error: 'annonce depuis un navigateur refusée' });
    const wait = limiter.take('discPost', ip, now());
    if (wait) return limited(res, wait, 'annonces par IP');
    const body = await readJsonBody(req, res);
    if (body === null) return undefined;
    if (req.method === 'DELETE') {
      if (!body || !validId(body.installId)) return send(res, 400, { error: 'installId : 16 à 64 caractères [A-Za-z0-9_-]' });
      return send(res, 200, { ok: true, removed: discovery.remove(ip, body.installId) });
    }
    const v = checkDiscover(body);
    if (!v.ok) return send(res, 400, { error: v.error });
    if (v.remove) return send(res, 200, { ok: true, ttl: 0, removed: discovery.remove(ip, v.rec.installId) });
    const r = discovery.put(ip, v.rec, now());
    if (!r.ok) return send(res, 429, { error: r.error }, { 'Retry-After': '60' });
    counters.announced++;
    return send(res, 200, r);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const origin = req.headers.origin;
    const cors = corsHeaders(origin);
    if (origin && !cors['Access-Control-Allow-Origin']) return send(res, 403, { error: 'origine non autorisée' });

    if (req.method === 'OPTIONS') {
      if ((url.pathname !== '/v1/leaderboard' && url.pathname !== '/v1/discover') || !origin) return send(res, 404, { error: 'introuvable' });
      res.writeHead(204, { ...cors, Vary: 'Origin' });
      return res.end();
    }

    if (url.pathname === '/health') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'méthode non autorisée' }, { Allow: 'GET' });
      let ok = false;
      try { ok = db.ping(); } catch {}
      return send(res, ok ? 200 : 503, { ok, service: 'roaddeck-api', version: PKG.version }, cors);
    }

    if (url.pathname === '/v1/leaderboard') {
      if (req.method !== 'GET') return send(res, 405, { error: 'méthode non autorisée' }, { ...cors, Allow: 'GET, OPTIONS' });
      const wait = limiter.take('ipGet', clientIp(req), now());
      if (wait) return limited(res, wait, 'lectures par IP');
      const period = url.searchParams.get('period') || 'week';
      if (!['day', 'week', 'all'].includes(period)) return send(res, 400, { error: 'period : day, week ou all' }, cors);
      const lim = url.searchParams.has('limit') ? +url.searchParams.get('limit') : 20;
      if (!Number.isInteger(lim) || lim < 1 || lim > 100) return send(res, 400, { error: 'limit : 1 à 100' }, cors);
      return send(res, 200, leaderboard(period, lim), { ...cors, 'Cache-Control': `public, max-age=${Math.round(cfg.cacheMs / 1000)}` });
    }

    if (url.pathname === '/v1/discover') {
      if (!['GET', 'POST', 'DELETE'].includes(req.method)) return send(res, 405, { error: 'méthode non autorisée' }, { ...cors, Allow: 'GET, POST, DELETE, OPTIONS' });
      return discover(req, res, cors);
    }

    // pack « amis » : convois (src/friends.js)
    if (isConvoyPath(url.pathname)) return convoys.handle(req, res, url.pathname);

    if (url.pathname === '/v1/scores') {
      if (req.method !== 'POST') return send(res, 405, { error: 'méthode non autorisée' }, { Allow: 'POST' });
      // les scores viennent du serveur RoadDeck du joueur (Node, sans en-tête Origin), jamais d'un navigateur
      if (origin) return send(res, 403, { error: 'envoi depuis un navigateur refusé' });
      return postScore(req, res);
    }

    return send(res, 404, { error: 'introuvable' }, cors);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      log(`[erreur] ${e && e.message}`);
      if (!res.headersSent) send(res, 500, { error: 'erreur interne' });
      else res.destroy();
    });
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 60;

  const convoys = convoyRoutes({ now, send, clientIp, readJsonBody, limited, log, store: opts.convoys, storeOpts: opts.convoyOpts, rules: opts.convoyRules });
  const purgeTimer = setInterval(() => { limiter.purge(now()); discovery.purge(now()); convoys.purge(now()); }, 60e3);
  purgeTimer.unref();

  return {
    server, db, limiter, counters, discovery, convoys,
    close() {
      clearInterval(purgeTimer);
      return new Promise((r) => {
        server.close(() => { db.close(); r(); });
        server.closeAllConnections(); // connexions keep-alive : ne pas bloquer l'arrêt
      });
    },
  };
}

module.exports = { createApp, config, DEFAULT_RULES };
