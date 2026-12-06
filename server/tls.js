'use strict';
// RoadDeck - certificat HTTPS auto-signé pour le réseau local.
// Généré au premier démarrage dans server/cert/ (SAN = localhost + toutes les IP locales),
// régénéré automatiquement si une nouvelle adresse IP apparaît.

const fs = require('fs');
const path = require('path');

const CERT_DIR = path.join(__dirname, 'cert');
const KEY_FILE = path.join(CERT_DIR, 'key.pem');
const CERT_FILE = path.join(CERT_DIR, 'cert.pem');
const META_FILE = path.join(CERT_DIR, 'meta.json');

function load(ips) {
  const want = [...new Set(['127.0.0.1', ...ips])].sort();
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(META_FILE, 'utf8')); } catch {}
  const have = meta && Array.isArray(meta.ips) ? meta.ips : [];
  const fresh = meta && meta.expires && Date.parse(meta.expires) > Date.now() + 30 * 86400e3;
  if (fresh && want.every((ip) => have.includes(ip)) && fs.existsSync(KEY_FILE) && fs.existsSync(CERT_FILE)) {
    return { key: fs.readFileSync(KEY_FILE), cert: fs.readFileSync(CERT_FILE), ips: have, generated: false };
  }
  const selfsigned = require('selfsigned');
  const all = [...new Set([...have, ...want])].sort();
  const attrs = [{ name: 'commonName', value: 'RoadDeck LAN' }, { name: 'organizationName', value: 'RoadDeck' }];
  const pems = selfsigned.generate(attrs, {
    days: 397, keySize: 2048, algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, ...all.map((ip) => ({ type: 7, ip }))] },
    ],
  });
  fs.mkdirSync(CERT_DIR, { recursive: true });
  fs.writeFileSync(KEY_FILE, pems.private);
  fs.writeFileSync(CERT_FILE, pems.cert);
  fs.writeFileSync(META_FILE, JSON.stringify({ ips: all, created: new Date().toISOString(), expires: new Date(Date.now() + 397 * 86400e3).toISOString() }, null, 2));
  return { key: pems.private, cert: pems.cert, ips: all, generated: true };
}

module.exports = { load, CERT_DIR };
