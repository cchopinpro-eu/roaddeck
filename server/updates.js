'use strict';
// Mises à jour de RoadDeck : le serveur regarde si une version plus récente est publiée sur GitHub.
//
// - API publique de GitHub, sans jeton, en lecture seule : au démarrage (5 s après), puis au plus une fois toutes les
//   6 h (la limite de l'API sans jeton est de 60 requêtes par heure et par adresse IP) ;
// - résultat mis en cache dans data/update-check.json : un redémarrage de RoadDeck ne relance pas la requête ;
// - erreurs réseau silencieuses : on garde le dernier résultat connu et on réessaie à l'échéance suivante ;
// - le serveur ne télécharge ni n'exécute rien : l'appli affiche un bandeau avec le lien vers la release
//   (web/update-banner.js) ; si la release contient l'installeur RoadDeck-Setup-x.y.z.exe (ou RoadDeck-Setup.exe), le
//   bandeau propose son lien direct (champ « download ») : un double-clic met RoadDeck à jour en gardant les réglages ;
// - installation automatique (version installée avec RoadDeck-Setup.exe) : c'est le lanceur RoadDeck.exe qui télécharge
//   RoadDeck-Setup-x.y.z.exe, vérifie son SHA-256 et le lance (launcher/AutoUpdater.cs) ; il lit pour cela le champ
//   « setup » de l'état (installeur de la version + son .sha256, adresses vérifiées par isAllowedDownloadUrl, la même
//   règle que launcher/UpdateRules.cs). Le dialogue serveur <-> lanceur est dans server/autoinstall.js.
//
// Version locale : "version" de server/package.json (= étiquette vX.Y.Z des releases, voir docs/publication.md).
// Version publiée, dans l'ordre :
//   1. dernière release publiée (GET /repos/:repo/releases/latest : ni brouillon ni préversion) ;
//   2. sans release : plus haute étiquette vX.Y.Z (GET /repos/:repo/tags) ;
//   3. sans étiquette : commits de main absents du commit local (GET /repos/:repo/compare/<commit>...main), si le
//      commit local est connu (VERSION.txt du paquet, ou .git d'un dépôt cloné).
// Désactivation : réglage « Vérifier les mises à jour » de l'appli (data/settings.json : updateCheck = false), ou
// variable ROADDECK_UPDATE_CHECK=0 (ROADDECK_OFFLINE=1, posé par les tests, la coupe aussi).
// Tests de bout en bout : ROADDECK_UPDATE_TEST_RELEASE=<fichier.json> remplace la réponse de l'API GitHub
// (/releases/latest) par le contenu de ce fichier ; aucune requête n'est alors envoyée à GitHub.
const https = require('https');
const fs = require('fs');
const path = require('path');

const REPO = 'cchopinpro-eu/roaddeck';
const INTERVAL_MS = 6 * 3600 * 1000;   // au plus une requête toutes les 6 h
const FORCE_MIN_MS = 60 * 1000;        // « Vérifier maintenant » : au plus une fois par minute
const START_DELAY_MS = 5000;

// Lien de l'installeur parmi les fichiers d'une release ([{ name, browser_download_url }]) : RoadDeck-Setup-<version>.exe,
// sinon la copie au nom fixe RoadDeck-Setup.exe, sinon un autre RoadDeck-Setup-*.exe ; null si la release n'en a pas
function setupAsset(assets, version) {
  const list = (Array.isArray(assets) ? assets : []).filter((a) => a && typeof a.name === 'string' && typeof a.browser_download_url === 'string'
    && /^https:\/\//.test(a.browser_download_url) && /^RoadDeck-Setup(?:-[0-9A-Za-z.+-]+)?\.exe$/i.test(a.name));
  const pick = (name) => list.find((a) => a.name.toLowerCase() === name.toLowerCase());
  const a = (version && pick(`RoadDeck-Setup-${version}.exe`)) || pick('RoadDeck-Setup.exe') || list[0];
  return a ? a.browser_download_url : null;
}

// Adresse de téléchargement d'un fichier de release acceptée pour l'installation automatique : uniquement
// https://github.com/<dépôt>/releases/download/<étiquette>/<fichier> (sans port, identifiant ni « .. »). GitHub redirige
// ensuite vers son stockage : c'est le lanceur qui vérifie chaque redirection (launcher/UpdateRules.cs).
function isAllowedDownloadUrl(u, repo = REPO) {
  if (typeof u !== 'string' || u.length > 2048) return false;
  let x;
  try { x = new URL(u); } catch { return false; }
  if (x.protocol !== 'https:' || x.hostname !== 'github.com' || x.port || x.username || x.password) return false;
  if (/\.\.|%2e|%2f|%5c|\\/i.test(u.slice(u.indexOf('github.com')))) return false;
  const parts = x.pathname.split('/');
  const [owner, name] = String(repo).toLowerCase().split('/');
  return parts.length === 7 && parts[0] === '' && parts[1].toLowerCase() === owner && parts[2].toLowerCase() === name
    && parts[3] === 'releases' && parts[4] === 'download' && parts[5].length > 0 && parts[6].length > 0;
}

// Installeur pour la mise à jour automatique : exactement RoadDeck-Setup-<version>.exe et son RoadDeck-Setup-<version>.exe.sha256,
// tous deux à une adresse acceptée -> { name, url, sha256Url, size } ; null sinon (la copie au nom fixe n'est pas prise :
// son contenu change d'une release à l'autre)
function setupInstaller(assets, version, repo = REPO) {
  if (!version) return null;
  const list = Array.isArray(assets) ? assets : [];
  const want = `RoadDeck-Setup-${version}.exe`.toLowerCase();
  const find = (n) => list.find((a) => a && typeof a.name === 'string' && a.name.toLowerCase() === n && isAllowedDownloadUrl(a.browser_download_url, repo));
  const exe = find(want), sha = find(want + '.sha256');
  if (!exe || !sha) return null;
  return { name: exe.name, url: exe.browser_download_url, sha256Url: sha.browser_download_url, size: Number.isFinite(exe.size) ? exe.size : null };
}

// « v1.2.3 », « 1.2.3-beta.1 », « 1.2 » -> { nums: [1, 2, 3], pre: ['beta', 1] } ; null si illisible
function parseVersion(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  return {
    nums: [+m[1], +(m[2] || 0), +(m[3] || 0)],
    pre: m[4] ? m[4].split('.').map((x) => (/^\d+$/.test(x) ? +x : x)) : [],
  };
}

// -1 si a < b, 0 si égales, 1 si a > b (règles semver : 1.3.0-beta < 1.3.0) ; null si l'une est illisible
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (typeof p === 'number' && typeof q === 'number') return p < q ? -1 : 1;
    if (typeof p === 'number') return -1; // identifiant numérique < alphanumérique
    if (typeof q === 'number') return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

// Plus haute étiquette de version parmi [{ name }] (les autres étiquettes sont ignorées) ; null sinon
function latestTag(tags) {
  let best = null;
  for (const t of Array.isArray(tags) ? tags : []) {
    const name = t && typeof t.name === 'string' ? t.name : null;
    if (!name || !/^v?\d+\.\d+/.test(name) || !parseVersion(name)) continue;
    if (!best || compareVersions(name, best) > 0) best = name;
  }
  return best;
}

// Commit local : VERSION.txt du paquet (« 1.2.0 (abc1234) ») ou dépôt git (HEAD, branche ou packed-refs)
function localCommit(root) {
  try {
    const m = /\(([0-9a-f]{7,40})\)/i.exec(fs.readFileSync(path.join(root, 'VERSION.txt'), 'utf8'));
    if (m) return m[1];
  } catch {}
  try {
    const git = path.join(root, '.git');
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/i.test(head)) return head;
    const ref = /^ref:\s*(\S+)/.exec(head);
    if (!ref) return null;
    try { return fs.readFileSync(path.join(git, ref[1]), 'utf8').trim(); } catch {}
    const packed = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8');
    const line = packed.split('\n').find((l) => l.trim().endsWith(' ' + ref[1]));
    return line ? line.split(' ')[0] : null;
  } catch { return null; }
}

// GET https://api.github.com<apiPath> -> { status, json } (json null si illisible) ; rejet si erreur réseau ou délai
function githubGet(apiPath, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get({
      host: 'api.github.com',
      path: apiPath,
      headers: { 'User-Agent': 'RoadDeck-update-check', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      timeout: timeoutMs,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (body.length < 2e6) body += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch {}
        resolve({ status: res.statusCode, json });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('délai dépassé')));
    req.on('error', reject);
  });
}

// fausse API GitHub (tests) : la release lue dans un fichier, 404 pour le reste
function fileFetch(file) {
  return async (apiPath) => {
    if (!/\/releases\/latest$/.test(apiPath)) return { status: 404, json: { message: 'Not Found' } };
    return { status: 200, json: JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) };
  };
}

class UpdateChecker {
  // opts : { current, repo?, cacheFile?, enabled?(), fetch?(apiPath) -> Promise<{status, json}>, now?(), interval?,
  //          commit?, log?(texte) }
  constructor(opts = {}) {
    this.current = String(opts.current || '0.0.0');
    this.repo = opts.repo || REPO;
    this.cacheFile = opts.cacheFile || null;
    this.enabled = opts.enabled || (() => true);
    this.fetch = opts.fetch || (process.env.ROADDECK_UPDATE_TEST_RELEASE ? fileFetch(process.env.ROADDECK_UPDATE_TEST_RELEASE) : githubGet);
    this.now = opts.now || Date.now;
    this.interval = opts.interval || INTERVAL_MS;
    this.commit = opts.commit || null;
    this.log = opts.log || (() => {});
    this.checkedAt = 0;    // dernière tentative (réussie ou non) : sert de limite de fréquence
    this.latest = null;    // { source: 'release'|'tag'|'commit'|'none', version, tag, url, download, name, publishedAt, ahead }
    this.error = null;     // dernière erreur (jamais affichée comme une alerte)
    this._pending = null;
    this._timers = [];
    this._announced = null;
    this._load();
  }

  _load() {
    if (!this.cacheFile) return;
    try {
      const c = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (c && c.repo === this.repo && Number.isFinite(c.checkedAt) && c.checkedAt <= this.now()) {
        this.checkedAt = c.checkedAt;
        this.latest = c.latest && typeof c.latest === 'object' ? c.latest : null;
        this.error = c.error || null;
      }
    } catch {}
  }

  _save() {
    if (!this.cacheFile) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      const tmp = this.cacheFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ repo: this.repo, checkedAt: this.checkedAt, latest: this.latest, error: this.error }, null, 2));
      fs.renameSync(tmp, this.cacheFile);
    } catch {}
  }

  // Une version plus récente que la version locale est-elle publiée ?
  available() {
    const l = this.latest;
    if (!l) return false;
    if (l.source === 'commit') return l.ahead > 0;
    if (l.source === 'release' || l.source === 'tag') return compareVersions(l.version, this.current) === 1;
    return false;
  }

  status() {
    const on = !!this.enabled();
    const l = this.latest || {};
    return {
      enabled: on,
      current: this.current,
      repo: this.repo,
      available: on && this.available(),
      latest: l.version || null,
      tag: l.tag || null,
      name: l.name || null,
      url: l.url || null,
      download: l.download || null,
      setup: on && this.available() && l.setup ? l.setup : null,
      publishedAt: l.publishedAt || null,
      source: l.source || null,
      ahead: l.source === 'commit' ? l.ahead : undefined,
      checkedAt: this.checkedAt || null,
      nextCheckAt: on && this.checkedAt ? this.checkedAt + this.interval : null,
      error: this.error || undefined,
    };
  }

  // Vérification ; sans force, rien avant l'échéance (6 h après la dernière tentative). Ne rejette jamais.
  check({ force = false } = {}) {
    if (!this.enabled()) return Promise.resolve(this.status());
    if (this._pending) return this._pending;
    const age = this.now() - this.checkedAt;
    if (this.checkedAt && age >= 0 && age < (force ? FORCE_MIN_MS : this.interval)) return Promise.resolve(this.status());
    this._pending = (async () => {
      try {
        this.latest = await this._fetchLatest();
        this.error = null;
        if (this.available() && this._announced !== this.latest.tag) {
          this._announced = this.latest.tag;
          this.log(`[MAJ] RoadDeck ${this.latest.version || this.latest.tag} disponible (version installée : ${this.current}) : ${this.latest.url}`);
        }
      } catch (e) {
        this.error = String((e && e.message) || e).slice(0, 200); // silencieux : dernier résultat connu gardé
      } finally {
        this.checkedAt = this.now();
        this._save();
        this._pending = null;
      }
      return this.status();
    })();
    return this._pending;
  }

  async _fetchLatest() {
    const repo = this.repo;
    const rel = await this.fetch(`/repos/${repo}/releases/latest`);
    if (rel.status === 200 && rel.json && typeof rel.json.tag_name === 'string') {
      const tag = rel.json.tag_name;
      const version = tag.replace(/^v/i, '');
      return { source: 'release', version, tag, url: rel.json.html_url || `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`, download: setupAsset(rel.json.assets, version), setup: setupInstaller(rel.json.assets, version, repo), name: rel.json.name || null, publishedAt: rel.json.published_at || null };
    }
    if (rel.status !== 404) throw new Error(`GitHub : réponse ${rel.status} (releases)`);
    // aucune release publiée : étiquettes de version
    const tags = await this.fetch(`/repos/${repo}/tags?per_page=100`);
    if (tags.status !== 200 && tags.status !== 404) throw new Error(`GitHub : réponse ${tags.status} (étiquettes)`);
    const best = tags.status === 200 ? latestTag(tags.json) : null;
    if (best) return { source: 'tag', version: best.replace(/^v/i, ''), tag: best, url: `https://github.com/${repo}/tree/${encodeURIComponent(best)}`, name: null, publishedAt: null };
    // ni release ni étiquette : commits de main que le commit local n'a pas
    if (this.commit && /^[0-9a-f]{7,40}$/i.test(this.commit)) {
      const cmp = await this.fetch(`/repos/${repo}/compare/${this.commit}...main`);
      if (cmp.status === 200 && cmp.json && Number.isFinite(cmp.json.ahead_by)) {
        return { source: 'commit', version: null, tag: `main@${String(cmp.json.ahead_by)}`, ahead: cmp.json.ahead_by, url: `https://github.com/${repo}/commits/main`, name: null, publishedAt: null };
      }
      if (cmp.status !== 404) throw new Error(`GitHub : réponse ${cmp.status} (comparaison)`);
    }
    return { source: 'none', version: null, tag: null, url: `https://github.com/${repo}`, name: null, publishedAt: null };
  }

  // Première vérification peu après le démarrage, puis sondage toutes les 30 min (requête seulement à l'échéance)
  start() {
    const tick = () => { this.check().catch(() => {}); };
    const a = setTimeout(tick, START_DELAY_MS);
    const b = setInterval(tick, 30 * 60 * 1000);
    for (const t of [a, b]) if (t && t.unref) t.unref();
    this._timers.push(a, b);
    return this;
  }

  stop() {
    for (const t of this._timers) { clearTimeout(t); clearInterval(t); }
    this._timers = [];
  }
}

module.exports = { UpdateChecker, parseVersion, compareVersions, latestTag, setupAsset, setupInstaller, isAllowedDownloadUrl, localCommit, githubGet, REPO, INTERVAL_MS };
