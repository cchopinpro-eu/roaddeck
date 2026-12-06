'use strict';
// Découverte des serveurs RoadDeck d'un même réseau local (page https://roaddeck.digi-nord.eu/go).
// Un serveur RoadDeck annonce ses adresses LAN (POST /v1/discover) ; un navigateur du même foyer, donc derrière la même
// IP publique, les retrouve (GET /v1/discover). Rien n'est écrit sur disque : tout est en mémoire et expire (TTL ≤ 10 min).
// Les IP publiques ne sont jamais gardées en clair : clé = empreinte SHA-256 avec un sel tiré au démarrage (donc
// impossible à relier d'un redémarrage à l'autre). IPv6 : regroupement par préfixe /64 (adresses temporaires d'un même
// foyer).
const crypto = require('crypto');
const net = require('net');

const TTL_MIN = 30, TTL_MAX = 600, TTL_DEFAULT = 300;
const MAX_URLS = 4;

// ------------------------------------------------------------------ validation
function privateV4(ip) {
  const p = ip.split('.').map(Number);
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}

// URL LAN acceptée : http(s), hôte IPv4 privé (RFC 1918) ou nom en .local, port facultatif, chemin « / » seulement.
function checkLanUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 100) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
  const h = u.hostname.toLowerCase();
  const okHost = net.isIPv4(h) ? privateV4(h) : /^(?=.{1,63}\.local$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/.test(h);
  if (!okHost) return null;
  return `${u.protocol}//${h}${u.port ? `:${u.port}` : ''}`;
}

function validId(x) { return typeof x === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(x); }

// body : { installId, name?, lanUrls, ttl? }. Renvoie { ok, rec } ou { ok: false, error }.
function checkDiscover(body) {
  const bad = (error) => ({ ok: false, error });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('objet JSON attendu');
  for (const k of Object.keys(body)) if (!['installId', 'name', 'lanUrls', 'ttl', 'v'].includes(k)) return bad(`champ inconnu : ${k}`);
  if (!validId(body.installId)) return bad('installId : 16 à 64 caractères [A-Za-z0-9_-]');
  if (body.v !== undefined && (typeof body.v !== 'string' || body.v.length > 16)) return bad('v : 16 caractères au plus');
  // ttl 0 = retrait de l'annonce (arrêt du serveur RoadDeck)
  if (body.ttl === 0) return { ok: true, remove: true, rec: { installId: body.installId } };
  let name = '';
  if (body.name !== undefined && body.name !== null) {
    if (typeof body.name !== 'string') return bad('name : texte');
    name = body.name.normalize('NFC').replace(/\s+/g, ' ').trim();
    if ([...name].length > 40 || /[\u0000-\u001f\u007f<>"'`\\]/.test(name)) return bad('name : 40 caractères, sans < > " \' ` \\');
  }
  if (!Array.isArray(body.lanUrls) || !body.lanUrls.length || body.lanUrls.length > MAX_URLS) return bad(`lanUrls : 1 à ${MAX_URLS} adresses`);
  const urls = [];
  for (const raw of body.lanUrls) {
    const u = checkLanUrl(raw);
    if (!u) return bad(`lanUrls : adresse LAN privée attendue (10.x, 172.16-31.x, 192.168.x ou *.local) : ${String(raw).slice(0, 60)}`);
    if (!urls.includes(u)) urls.push(u);
  }
  let ttl = TTL_DEFAULT;
  if (body.ttl !== undefined) {
    if (typeof body.ttl !== 'number' || !Number.isFinite(body.ttl)) return bad('ttl : nombre de secondes');
    ttl = Math.round(Math.min(TTL_MAX, Math.max(TTL_MIN, body.ttl)));
  }
  return { ok: true, rec: { installId: body.installId, name, lanUrls: urls, ttl } };
}

// ------------------------------------------------------------------ stockage en mémoire
class DiscoveryStore {
  constructor(o = {}) {
    this.maxPerIp = o.maxPerIp || 16;
    this.maxKeys = o.maxKeys || 20000;
    this.salt = o.salt || crypto.randomBytes(16).toString('hex');
    this.map = new Map(); // clé IP -> Map(id -> { id, name, lanUrls, seenAt, expires })
  }

  // IPv4 entière ; IPv6 réduite à son /64 ; IPv4 encapsulée (::ffff:a.b.c.d) ramenée à l'IPv4
  static network(ip) {
    let a = String(ip || '').trim();
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
    if (m) a = m[1];
    if (net.isIPv4(a)) return a;
    if (net.isIPv6(a)) {
      const [head, tail] = a.split('::');
      const left = head ? head.split(':') : [];
      const right = tail !== undefined && tail ? tail.split(':') : [];
      const full = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
      return `${full.slice(0, 4).map((x) => parseInt(x || '0', 16).toString(16)).join(':')}::/64`;
    }
    return `?${a}`;
  }

  keyFor(ip) { return crypto.createHash('sha256').update(`${this.salt}:${DiscoveryStore.network(ip)}`).digest('hex').slice(0, 32); }
  idFor(installId) { return crypto.createHash('sha256').update(`${this.salt}:id:${installId}`).digest('hex').slice(0, 12); }

  put(ip, rec, now = Date.now()) {
    const key = this.keyFor(ip);
    let m = this.map.get(key);
    if (!m) {
      if (this.map.size >= this.maxKeys) { this.purge(now); if (this.map.size >= this.maxKeys) return { ok: false, error: 'service saturé, réessayez plus tard' }; }
      m = new Map();
      this.map.set(key, m);
    }
    const id = this.idFor(rec.installId);
    for (const [k, v] of m) if (v.expires <= now) m.delete(k);
    if (!m.has(id) && m.size >= this.maxPerIp) return { ok: false, error: `trop d'instances sur ce réseau (${this.maxPerIp})` };
    const expires = now + rec.ttl * 1000;
    m.set(id, { id, name: rec.name, lanUrls: rec.lanUrls, seenAt: now, expires });
    return { ok: true, id, ttl: rec.ttl, expiresAt: new Date(expires).toISOString() };
  }

  list(ip, now = Date.now()) {
    const m = this.map.get(this.keyFor(ip));
    if (!m) return [];
    const out = [];
    for (const [k, v] of m) {
      if (v.expires <= now) { m.delete(k); continue; }
      out.push({ id: v.id, name: v.name, lanUrls: v.lanUrls, seenAt: new Date(v.seenAt).toISOString(), expiresIn: Math.ceil((v.expires - now) / 1000) });
    }
    if (!m.size) this.map.delete(this.keyFor(ip));
    return out.sort((a, b) => (a.seenAt < b.seenAt ? 1 : -1));
  }

  remove(ip, installId) {
    const key = this.keyFor(ip);
    const m = this.map.get(key);
    if (!m) return false;
    const done = m.delete(this.idFor(installId));
    if (!m.size) this.map.delete(key);
    return done;
  }

  purge(now = Date.now()) {
    for (const [key, m] of this.map) {
      for (const [k, v] of m) if (v.expires <= now) m.delete(k);
      if (!m.size) this.map.delete(key);
    }
  }

  get size() { let n = 0; for (const m of this.map.values()) n += m.size; return n; }
}

module.exports = { DiscoveryStore, checkDiscover, checkLanUrl, validId, TTL_MAX, TTL_DEFAULT };
