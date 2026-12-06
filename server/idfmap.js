'use strict';
// RoadDeck - proxy + cache disque pour la carte « Île-de-France Map » (https://idf-map.fr).
// Routes servies :
//   /idfmap/versions.json                    (liste des versions, rafraîchie toutes les 6 h)
//   /idfmap/<version>/TileMapInfo.json       (calibration, cache permanent)
//   /idfmap/<version>/Tiles/<z>/<x>/<y>.png  (tuiles 256 px, cache permanent)
// Le cache est dans server/cache/idfmap/ : idf-map.fr n'est sollicité qu'une fois par fichier.

const fs = require('fs');
const path = require('path');
const https = require('https');

const UPSTREAM = 'https://idf-map.fr/map_files';
const CACHE_DIR = process.env.ROADDECK_IDFMAP_CACHE || path.join(__dirname, 'cache', 'idfmap'); // ROADDECK_IDFMAP_CACHE : tests
const USER_AGENT = 'Mozilla/5.0 (compatible; RoadDeck/1.0; tile cache)';
const VERSIONS_TTL_MS = 6 * 3600 * 1000;
const MAX_PARALLEL = 6;
const TIMEOUT_MS = 12000;
const MAX_NATIVE_ZOOM = 8;

// PNG 1x1 noir (même fond que les tuiles) pour une tuile introuvable
const EMPTY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

const inflight = new Map();
const queue = [];
let running = 0;
const stats = { hits: 0, fetched: 0, errors: 0 };

function download(url) {
  return new Promise((resolve, reject) => {
    const run = () => {
      running++;
      const req = https.get(url, { headers: { 'User-Agent': USER_AGENT, Accept: '*/*' }, timeout: TIMEOUT_MS }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => done(null, { status: res.statusCode, type: res.headers['content-type'] || '', body: Buffer.concat(chunks) }));
        res.on('error', (e) => done(e));
      });
      req.on('timeout', () => req.destroy(new Error('délai dépassé')));
      req.on('error', (e) => done(e));
      let finished = false;
      function done(err, r) {
        if (finished) return;
        finished = true;
        running--;
        if (queue.length) queue.shift()();
        if (err) reject(err); else resolve(r);
      }
    };
    if (running < MAX_PARALLEL) run(); else queue.push(run);
  });
}

function writeAtomic(file, buf) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
}

// Lit le cache, sinon télécharge (une seule requête en vol par fichier)
async function getCached(rel, { ttlMs = 0, validate } = {}) {
  const file = path.join(CACHE_DIR, ...rel.split('/'));
  let st = null;
  try { st = fs.statSync(file); } catch {}
  const fresh = st && (!ttlMs || Date.now() - st.mtimeMs < ttlMs);
  if (fresh) { stats.hits++; return { body: fs.readFileSync(file), cached: true }; }
  // hors ligne (tests, intégration continue) : jamais de téléchargement, copie périmée acceptée
  if (process.env.ROADDECK_OFFLINE === '1') {
    if (st) { stats.hits++; return { body: fs.readFileSync(file), cached: true, stale: true }; }
    throw Object.assign(new Error('hors ligne (ROADDECK_OFFLINE=1) et absent du cache'), { status: 504 });
  }

  if (!inflight.has(rel)) {
    inflight.set(rel, (async () => {
      try {
        const r = await download(`${UPSTREAM}/${rel}`);
        if (r.status !== 200) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
        if (validate && !validate(r)) throw new Error('contenu inattendu');
        writeAtomic(file, r.body);
        stats.fetched++;
        return { body: r.body, cached: false };
      } finally {
        inflight.delete(rel);
      }
    })());
  }
  try {
    return await inflight.get(rel);
  } catch (e) {
    stats.errors++;
    if (st) { stats.hits++; return { body: fs.readFileSync(file), cached: true, stale: true }; } // copie périmée plutôt que rien
    throw e;
  }
}

const isPng = (r) => r.body.length > 8 && r.body.readUInt32BE(0) === 0x89504e47;
const isJson = (r) => { try { JSON.parse(r.body.toString('utf8')); return true; } catch { return false; } };

// Renvoie true si la requête a été traitée
async function handle(pathname, res) {
  if (!pathname.startsWith('/idfmap/')) return false;
  const rel = pathname.slice('/idfmap/'.length);
  const send = (status, type, body, cache) => {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': cache || 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(body);
  };
  try {
    if (rel === 'versions.json') {
      const r = await getCached('versions.json', { ttlMs: VERSIONS_TTL_MS, validate: isJson });
      return send(200, 'application/json; charset=utf-8', r.body, 'no-cache'), true;
    }
    let m = /^(\d+\.\d+\.\d+)\/TileMapInfo\.json$/.exec(rel);
    if (m) {
      const r = await getCached(`${m[1]}/TileMapInfo.json`, { validate: isJson });
      return send(200, 'application/json; charset=utf-8', r.body, 'public, max-age=86400'), true;
    }
    m = /^(\d+\.\d+\.\d+)\/Tiles\/(\d{1,2})\/(\d{1,4})\/(\d{1,4})\.png$/.exec(rel);
    if (m) {
      const z = +m[2], x = +m[3], y = +m[4], n = 2 ** z;
      if (z > MAX_NATIVE_ZOOM || x >= n || y >= n) return send(200, 'image/png', EMPTY_PNG, 'public, max-age=604800'), true;
      try {
        const r = await getCached(`${m[1]}/Tiles/${z}/${x}/${y}.png`, { validate: isPng });
        return send(200, 'image/png', r.body, 'public, max-age=604800, immutable'), true;
      } catch (e) {
        if (e.status === 404) return send(200, 'image/png', EMPTY_PNG, 'public, max-age=3600'), true;
        throw e;
      }
    }
    send(404, 'text/plain; charset=utf-8', 'Introuvable');
  } catch (e) {
    send(502, 'text/plain; charset=utf-8', `idf-map.fr injoignable : ${e.message}`);
  }
  return true;
}

// Graphe routier public (itinéraires), rafraîchi au plus une fois par semaine
function getNavGraph() {
  return getCached('nav_graph.json', { ttlMs: 7 * 24 * 3600 * 1000, validate: (r) => r.body.length > 1000 && /^﻿?\s*\{\s*"nodes"\s*:/.test(r.body.subarray(0, 64).toString('utf8')) });
}

module.exports = { handle, stats, CACHE_DIR, getCached, getNavGraph };
