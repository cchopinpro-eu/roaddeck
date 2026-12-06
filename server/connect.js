'use strict';
// RoadDeck - connexion des téléphones et tablettes (docs/connexion.md) :
//   GET  /connect, /connect/       page d'aide (web/connect.html) : QR code, adresse courte, étapes illustrées
//   GET  /api/connect              adresses, QR code (SVG + matrice pour le lanceur RoadDeck.exe), nom .local, lien /go
//   POST /api/connect/quit         arrêt propre demandé par le lanceur (depuis le PC seulement)
// et, au démarrage : annonce mDNS « roaddeck.local » (mdns.js), petite redirection du port 80 vers le port HTTP
// (adresse sans « :8080 ») et publication de l'adresse locale pour roaddeck.digi-nord.eu/go (discover.js).
//
// Réglages (variables d'environnement) :
//   ROADDECK_MDNS_NAME   nom annoncé (défaut « roaddeck » sur le port 8080 ; instance de test : rien, sauf si défini)
//   ROADDECK_MDNS=0      pas d'annonce mDNS
//   ROADDECK_SHORT_PORT  port de la redirection courte (défaut 80 sur l'instance principale, 0 = aucune)
//   ROADDECK_DISCOVER=0  pas de publication pour le lien /go (voir discover.js)

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const QRCode = require('qrcode');
const { startMdns } = require('./mdns');
const { startDiscover } = require('./discover');

const WEB_DIR = path.join(__dirname, '..', 'web');
const GO_URL = 'https://roaddeck.digi-nord.eu/go';
let C = null; // configuration passée par init()

function isLocal(a) {
  a = String(a || '').replace(/^::ffff:/, '');
  if (a === '::1' || a.startsWith('127.')) return true;
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.address === a) return true;
  return false;
}

// opts : { httpPort, httpsPort, httpsOn(), lanAddresses(), dataDir, version, log }
function init(opts) {
  const log = opts.log || ((m) => console.log(m));
  const main = opts.httpPort === 8080;
  C = { ...opts, log, mdns: null, discover: null, shortPort: null, shortError: null };

  const mdnsName = process.env.ROADDECK_MDNS_NAME || (main ? 'roaddeck' : '');
  if (process.env.ROADDECK_MDNS !== '0' && mdnsName) {
    C.mdns = startMdns({ name: mdnsName, addresses: opts.lanAddresses, log });
  }

  const sp = process.env.ROADDECK_SHORT_PORT != null ? +process.env.ROADDECK_SHORT_PORT : main ? 80 : 0;
  if (sp > 0 && sp !== opts.httpPort) startShortPort(sp);

  try {
    C.discover = startDiscover({ dataDir: opts.dataDir, httpPort: opts.httpPort, httpsPort: opts.httpsPort, httpsOn: opts.httpsOn, lanAddresses: opts.lanAddresses, version: opts.version, log });
  } catch (e) { log(`[Lien /go] désactivé : ${e.message}`); }
}

// http://roaddeck.local/... -> http://roaddeck.local:8080/... (le nom tapé est gardé)
function startShortPort(port) {
  const srv = http.createServer((req, res) => {
    let host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) host = primaryAddress() || 'localhost';
    res.writeHead(302, { Location: `http://${host}:${C.httpPort}${req.url && req.url.startsWith('/') ? req.url : '/'}`, 'Cache-Control': 'no-store' });
    res.end();
  });
  srv.on('error', (e) => {
    C.shortPort = null;
    C.shortError = e.code || e.message;
    C.log(`[Lien court] port ${port} indisponible (${C.shortError}) : l'adresse courte garde « :${C.httpPort} »`);
  });
  srv.listen(port, '0.0.0.0', () => { C.shortPort = port; });
  srv.unref();
}

function primaryAddress() {
  const l = C.lanAddresses();
  return l.length ? l[0].address : null;
}

async function info(req) {
  const ip = primaryAddress();
  const httpsOn = !!(C.httpsOn && C.httpsOn());
  const ipUrl = `http://${ip || 'localhost'}:${C.httpPort}/`;
  const m = C.mdns ? C.mdns.status() : null;
  const mdnsOk = !!(m && m.ok);
  const portSuffix = C.shortPort === 80 ? '' : `:${C.httpPort}`;
  const nameUrl = mdnsOk ? `http://${m.host}${portSuffix}/` : null;
  // Le QR code pointe vers l'adresse IP en HTTP : elle marche sur tous les téléphones (le nom .local n'est résolu
  // qu'à partir d'Android 12) et sans avertissement de certificat. Le nom court est affiché à côté.
  const qrText = ipUrl;
  const qr = QRCode.create(qrText, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  let bits = '';
  for (let i = 0; i < size * size; i++) bits += qr.modules.data[i] ? '1' : '0';
  const svg = await QRCode.toString(qrText, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#0a0b0d', light: '#ffffff' } });
  const d = C.discover ? C.discover.status() : null;
  return {
    app: 'RoadDeck',
    version: C.version || '',
    local: isLocal(req && req.socket && req.socket.remoteAddress),
    port: C.httpPort,
    ip,
    ipUrl,
    short: mdnsOk ? `${m.host}${portSuffix}` : `${ip || 'localhost'}:${C.httpPort}`,
    shortUrl: nameUrl || ipUrl,
    nameUrl,
    httpsUrl: httpsOn && ip ? `https://${ip}:${C.httpsPort}/` : null,
    addresses: C.lanAddresses().map((a) => ({ address: a.address, iface: a.name, url: `http://${a.address}:${C.httpPort}/` })),
    mdns: m,
    shortPort: C.shortPort,
    go: d ? { enabled: d.enabled, url: GO_URL, name: d.name, ok: !!d.lastOk && !d.error, error: d.error || undefined, last: d.lastOk || undefined } : null,
    qr: { text: qrText, size, bits, svg },
  };
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

async function stopAll() {
  if (!C) return;
  if (C.mdns) C.mdns.stop();
  if (C.discover) await C.discover.stop();
}

// Renvoie true si la requête est prise en charge ici.
function handle(pathname, req, res) {
  if (!C) return false;
  if (pathname === '/connect' || pathname === '/connect/') {
    fs.readFile(path.join(WEB_DIR, 'connect.html'), (err, buf) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Introuvable'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
    return true;
  }
  if (pathname === '/api/connect') {
    info(req).then((o) => sendJson(res, 200, o), (e) => sendJson(res, 500, { error: e.message }));
    return true;
  }
  if (pathname === '/api/connect/quit') {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false }); return true; }
    // depuis le PC, avec l'en-tête du lanceur (une page web d'un autre site ne peut pas l'ajouter sans CORS)
    if (!isLocal(req.socket.remoteAddress) || req.headers['x-roaddeck'] !== 'launcher') { sendJson(res, 403, { ok: false, error: 'réservé au lanceur RoadDeck sur ce PC' }); return true; }
    sendJson(res, 200, { ok: true });
    C.log('[RoadDeck] arrêt demandé par le lanceur');
    stopAll().finally(() => setTimeout(() => process.exit(0), 300));
    return true;
  }
  return false;
}

module.exports = { init, handle, stopAll, info };
