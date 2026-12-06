'use strict';
// RoadDeck - lien « roaddeck.digi-nord.eu/go » : le PC publie son adresse LOCALE auprès de l'API RoadDeck, qui la rend
// aux téléphones ayant la même adresse IP publique (même box, même Wi-Fi). Contrat d'API : docs/connexion.md.
//
// Envoyé toutes les 5 minutes (et retiré à l'arrêt) : un identifiant aléatoire de l'installation, un nom anonyme
// (« PC-3f2a », empreinte du nom du PC), les adresses locales de RoadDeck (http://192.168.x.y:8080/...) et une durée de
// validité. Rien d'autre : ni nom du PC, ni profil, ni position. L'API voit forcément l'adresse IP publique (c'est la
// clé de rapprochement) et ne la garde qu'en mémoire, le temps de la validité.
//
// Activé par défaut sur l'instance principale (port 8080). Pour le couper :
//   - variable d'environnement ROADDECK_DISCOVER=0, ou
//   - server/data/discover.json : { "enabled": false } (case « Lien roaddeck.digi-nord.eu/go » du lanceur RoadDeck.exe)
// Autres réglages : ROADDECK_DISCOVER_URL (API, défaut https://roaddeck-api.digi-nord.eu/v1/discover).

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const http = require('http');
const os = require('os');
const path = require('path');

const DEFAULT_URL = 'https://roaddeck-api.digi-nord.eu/v1/discover';
const PERIOD_MS = 5 * 60e3;
const TTL_S = 600;          // l'API oublie l'entrée après 10 min sans nouvelle publication
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

function readConf(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

function anonName() {
  return 'PC-' + crypto.createHash('sha256').update('roaddeck|' + os.hostname().toLowerCase()).digest('hex').slice(0, 4);
}

// POST JSON en forçant la famille d'adresses (4 ou 6) : le téléphone peut joindre l'API en IPv4 ou en IPv6,
// le PC publie donc par les deux chemins quand c'est possible.
function postJson(url, body, family, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { return resolve({ ok: false, error: 'URL invalide' }); }
    const data = Buffer.from(JSON.stringify(body));
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request(u, {
      method: 'POST', family, timeout: timeoutMs,
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'User-Agent': 'RoadDeck' },
    }, (res) => {
      let txt = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (txt.length < 4096) txt += c; });
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: txt }));
    });
    req.on('timeout', () => req.destroy(new Error('délai dépassé')));
    req.on('error', (e) => resolve({ ok: false, error: e.code || e.message }));
    req.end(data);
  });
}

// opts : { dataDir, httpPort, httpsPort, httpsOn(), lanAddresses(), version, log, enabled? }
function startDiscover(opts) {
  const log = opts.log || (() => {});
  const confFile = path.join(opts.dataDir, 'discover.json');
  const conf = readConf(confFile);
  const env = process.env.ROADDECK_DISCOVER;
  const enabled = env != null ? env === '1' : conf.enabled != null ? conf.enabled !== false : opts.httpPort === 8080;
  const url = process.env.ROADDECK_DISCOVER_URL || conf.url || DEFAULT_URL;
  const state = { enabled, url, name: anonName(), last: null, lastOk: null, error: null, families: [] };
  if (!enabled) return { status: () => ({ ...state }), stop() {} };

  // identifiant aléatoire de l'installation (pas dérivé du matériel), créé une fois
  let installId = conf.installId;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(installId || '')) {
    installId = crypto.randomBytes(16).toString('base64url');
    try { fs.mkdirSync(opts.dataDir, { recursive: true }); fs.writeFileSync(confFile, JSON.stringify({ ...conf, enabled: true, installId }, null, 2)); } catch {}
  }

  function lanUrls() {
    const out = [];
    // adresses privées, interfaces virtuelles (Hyper-V, WSL, VPN...) écartées sauf s'il n'y a qu'elles
    const all = opts.lanAddresses().filter((a) => PRIVATE.test(a.address));
    const real = all.filter((a) => !(a.score < 10));
    for (const a of real.length ? real : all) {
      out.push(`http://${a.address}:${opts.httpPort}/`);
      if (out.length >= 2) break;
    }
    if (opts.httpsOn && opts.httpsOn() && opts.httpsPort > 0 && out.length) out.push(out[0].replace('http://', 'https://').replace(`:${opts.httpPort}/`, `:${opts.httpsPort}/`));
    return out;
  }

  let timer = null, stopped = false;
  async function publish(ttl = TTL_S) {
    const urls = lanUrls();
    if (!urls.length && ttl > 0) { state.error = 'aucune adresse locale'; return; }
    const body = { installId, name: state.name, lanUrls: urls, ttl, v: opts.version || '' };
    const [r4, r6] = await Promise.all([postJson(url, body, 4), postJson(url, body, 6, 5000)]);
    state.last = new Date().toISOString();
    state.families = [r4.ok && 'IPv4', r6.ok && 'IPv6'].filter(Boolean);
    if (r4.ok || r6.ok) {
      if (!state.lastOk || state.error) log(`[Lien /go] adresse locale publiée (${state.name}, ${state.families.join(' + ')})`);
      state.lastOk = state.last; state.error = null;
    } else {
      const e = r4.error || `HTTP ${r4.status}`;
      if (state.error !== e) log(`[Lien /go] publication impossible : ${e} (nouvel essai dans 5 min)`);
      state.error = e;
    }
  }

  setTimeout(() => { if (!stopped) publish(); }, 3000).unref();
  timer = setInterval(() => publish(), PERIOD_MS);
  timer.unref();

  return {
    status: () => ({ ...state }),
    // retrait à l'arrêt (ttl 0) : attendu au plus 1,5 s
    stop() {
      if (stopped) return Promise.resolve();
      stopped = true;
      clearInterval(timer);
      return Promise.race([publish(0), new Promise((r) => setTimeout(r, 1500))]);
    },
  };
}

module.exports = { startDiscover, anonName, DEFAULT_URL };
