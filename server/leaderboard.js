'use strict';
// RoadDeck VTC : participation au classement en ligne (facultatif, désactivé par défaut).
// Calcule le résumé d'une journée à partir de l'historique du mode VTC (data/vtc.json, voir docs/vtc.md) et l'envoie à
// l'API du classement (leaderboard-api/, https://roaddeck-api.digi-nord.eu) : automatiquement une fois par jour (la
// journée terminée, au premier passage du lendemain) et à la demande. File d'attente hors ligne persistée.
// Seules données envoyées : pseudo choisi, identifiant d'installation aléatoire, jour, gains nets, nombre de courses,
// note moyenne, km, minutes de course, version de RoadDeck. Branchement : docs/classement.md.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_API = 'https://roaddeck-api.digi-nord.eu';
const MAX_AGE_DAYS = 7;          // l'API refuse les journées plus anciennes
const TOP_CACHE_MS = 60e3;
const TIMEOUT_MS = 10e3;

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;
// même définition du jour que server/vtc.js (jour local du PC)
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayShift = (day, n) => { const [y, m, d] = day.split('-').map(Number); return dayKey(new Date(y, m - 1, d + n, 12).getTime()); };

// ------------------------------------------------------------------ résumé d'une journée
// Gain net d'une course, tolérant aux champs ajoutés par les évolutions du mode VTC (carrière, frais…) :
// `net` s'il existe ; sinon `total` (prix + pourboire + bonus) ou la somme fare + tip + bonus, moins les frais connus.
const COST_KEYS = ['cost', 'costs', 'expense', 'expenses', 'fuelCost', 'fuel', 'fees', 'fee', 'commission', 'penalty', 'penalties'];
function rideNet(h) {
  if (num(h.net)) return h.net;
  let gross = num(h.total) ? h.total : (num(h.fare) ? h.fare : 0) + (num(h.tip) ? h.tip : 0) + (num(h.bonus) ? h.bonus : 0);
  for (const k of COST_KEYS) {
    const c = h[k];
    if (num(c)) gross -= Math.abs(c);
    else if (c && typeof c === 'object' && !Array.isArray(c)) for (const v of Object.values(c)) if (num(v)) gross -= Math.abs(v);
  }
  return gross;
}
const rideStars = (h) => (num(h.stars) ? h.stars : num(h.rating && h.rating.stars) ? h.rating.stars : null);

// history : tableau de courses (data/vtc.json « history », la plus récente en tête). dayCosts : frais de la journée
// hors courses (facultatif, ex. carrière). Renvoie null s'il n'y a aucune course terminée ce jour-là.
function summarizeDay(history, day, dayCosts = 0) {
  if (!Array.isArray(history)) return null;
  const list = history.filter((h) => h && typeof h === 'object' && !h.cancelled && typeof h.at === 'string'
    && Number.isFinite(Date.parse(h.at)) && dayKey(Date.parse(h.at)) === day);
  if (!list.length) return null;
  let net = 0, km = 0, minutes = 0;
  const stars = [];
  for (const h of list) {
    net += rideNet(h);
    const k = num(h.km) && h.km > 0 ? h.km : 0;
    km += k;
    // minutes de course (h.min) ; à défaut, estimation à 30 km/h
    minutes += num(h.min) && h.min > 0 ? h.min : Math.max(1, (k / 30) * 60);
    const s = rideStars(h);
    if (s !== null) stars.push(s);
  }
  if (num(dayCosts)) net -= Math.abs(dayCosts);
  return {
    day, rides: list.length, net: round(net, 2), km: round(km, 1), minutes: round(minutes, 1),
    rating: stars.length ? round(stars.reduce((a, b) => a + b, 0) / stars.length, 2) : null,
  };
}

// Registre journalier (mode carrière) : fait foi pour le net, le nombre de courses, les km et la note.
function mergeLedger(sum, led, day, dayCosts = 0) {
  if (!led || typeof led !== 'object' || !num(led.rides) || led.rides < 1 || !num(led.net)) return sum;
  const rides = Math.round(led.rides);
  const km = num(led.km) && led.km > 0 ? led.km : sum ? sum.km : 0;
  const minHist = sum ? sum.minutes : 0;
  const minLedger = num(led.driveS) && led.driveS > 0 ? led.driveS / 60 : 0;
  const minutes = Math.max(minHist || minLedger || Math.max(1, (km / 30) * 60), rides);
  const rating = num(led.ratings) && led.ratings > 0 && num(led.ratingSum) ? round(led.ratingSum / led.ratings, 2) : sum ? sum.rating : null;
  return { day, rides, net: round(led.net - (num(dayCosts) ? Math.abs(dayCosts) : 0), 2), km: round(km, 1), minutes: round(minutes, 1), rating };
}

// ------------------------------------------------------------------ pseudo (contrôle local ; l'API a le dernier mot)
function checkPseudo(raw) {
  if (typeof raw !== 'string') return { ok: false, error: 'pseudo manquant' };
  const p = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  const len = [...p].length;
  if (len < 3 || len > 20) return { ok: false, error: 'Pseudo : 3 à 20 caractères.' };
  if (!/^[\p{Script=Latin}0-9 _.\-]+$/u.test(p) || !/\p{L}/u.test(p)) return { ok: false, error: 'Pseudo : lettres, chiffres, espace, _ . - seulement (au moins une lettre).' };
  if (/^[ _.\-]|[ _.\-]$/.test(p) || /[ _.\-]{2,}/.test(p)) return { ok: false, error: 'Pseudo : séparateurs mal placés.' };
  return { ok: true, pseudo: p };
}

function checkApiUrl(raw) {
  try {
    const u = new URL(String(raw));
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return { ok: false, error: 'URL de l\'API : https:// attendu' };
    if (u.username || u.password || u.search || u.hash) return { ok: false, error: 'URL de l\'API : adresse simple attendue' };
    return { ok: true, url: u.origin + u.pathname.replace(/\/+$/, '') };
  } catch { return { ok: false, error: 'URL de l\'API invalide' }; }
}

function readVersion() {
  for (const f of [path.join(__dirname, '..', 'VERSION.txt'), path.join(__dirname, '..', 'VERSION')]) {
    try { const v = fs.readFileSync(f, 'utf8').trim(); if (/^\d+\.\d+(\.\d+)?/.test(v)) return v.slice(0, 40); } catch {}
  }
  return '0.0.0-dev';
}

// ------------------------------------------------------------------ module
class Leaderboard {
  /**
   * @param {object} o
   * @param {string} [o.file]          état (réglages, file, envois) : data/leaderboard.json par défaut
   * @param {() => object[]} [o.getHistory]  historique VTC (ex. () => vtc.data.history) ; défaut : lecture de o.vtcFile
   * @param {string} [o.vtcFile]       data/vtc.json (si getHistory absent)
   * @param {(day: string) => number} [o.dayCosts]  frais de la journée hors courses (facultatif)
   * @param {string} [o.version]       version de RoadDeck (défaut : VERSION.txt du paquet, sinon 0.0.0-dev)
   * @param {Function} [o.fetch]       fetch (tests)
   * @param {() => number} [o.now]
   * @param {(t: string) => void} [o.log]
   * @param {(status: object) => void} [o.onChange]  diffusion (WebSocket) après chaque changement
   */
  constructor(o = {}) {
    const dataDir = path.join(__dirname, 'data');
    this.file = o.file || process.env.ROADDECK_LEADERBOARD_FILE || path.join(dataDir, 'leaderboard.json');
    this.vtcFile = o.vtcFile || process.env.ROADDECK_VTC_FILE || path.join(dataDir, 'vtc.json');
    const readVtc = () => { try { return JSON.parse(fs.readFileSync(this.vtcFile, 'utf8')) || {}; } catch { return {}; } };
    this.getHistory = o.getHistory || (() => readVtc().history || []);
    // registre journalier du mode carrière (data/vtc.json « days », server/vtccareer.js) : net exact de la journée,
    // frais d'approche et d'attente compris. Absent (ancien format) : résumé calculé sur l'historique seul.
    this.getDays = o.getDays || (o.getHistory ? () => null : () => readVtc().days || null);
    this.dayCosts = o.dayCosts || (() => 0);
    this.version = o.version || readVersion();
    this.fetch = o.fetch || globalThis.fetch;
    this.now = o.now || (() => Date.now());
    this.log = o.log || ((t) => console.log(t));
    this.onChange = o.onChange || (() => {});
    this.timer = null;
    this.flushing = null;
    this.topCache = new Map();
    this.state = this._load();
  }

  _load() {
    const d = { v: 1, enabled: false, pseudo: '', apiUrl: DEFAULT_API, autoToday: false, installId: '', sent: {}, queue: [], nextTry: 0, lastError: '', lastOk: null };
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (j && typeof j === 'object') {
        d.enabled = j.enabled === true;
        if (typeof j.pseudo === 'string') d.pseudo = j.pseudo;
        if (typeof j.apiUrl === 'string' && checkApiUrl(j.apiUrl).ok) d.apiUrl = checkApiUrl(j.apiUrl).url;
        d.autoToday = j.autoToday === true;
        if (typeof j.installId === 'string' && /^[a-f0-9]{32}$/.test(j.installId)) d.installId = j.installId;
        if (j.sent && typeof j.sent === 'object') d.sent = j.sent;
        if (Array.isArray(j.queue)) d.queue = j.queue.filter((q) => q && typeof q.day === 'string').slice(0, MAX_AGE_DAYS + 1);
        if (num(j.nextTry)) d.nextTry = j.nextTry;
        if (typeof j.lastError === 'string') d.lastError = j.lastError;
        if (j.lastOk && typeof j.lastOk === 'object') d.lastOk = j.lastOk;
      }
    } catch {}
    return d;
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 1));
      fs.renameSync(tmp, this.file);
    } catch (e) { this.log(`[CLASSEMENT] écriture de ${path.basename(this.file)} impossible : ${e.message}`); }
  }

  _changed() { try { this.onChange(this.status()); } catch {} }

  // ---------------------------------------------------------------- état et réglages
  summary(day = dayKey(this.now())) {
    let costs = 0;
    try { costs = +this.dayCosts(day) || 0; } catch {}
    const sum = summarizeDay(this.getHistory(), day, costs);
    let led = null;
    try { const d = this.getDays(); led = d && typeof d === 'object' ? d[day] : null; } catch {}
    return mergeLedger(sum, led, day, costs);
  }

  status() {
    const s = this.state;
    return {
      t: 'leaderboard', enabled: s.enabled, pseudo: s.pseudo, apiUrl: s.apiUrl, defaultApi: DEFAULT_API, autoToday: s.autoToday,
      registered: !!s.installId, queue: s.queue.map((q) => q.day), lastOk: s.lastOk, lastError: s.lastError,
      today: this.summary(), sentToday: s.sent[dayKey(this.now())] || null,
    };
  }

  // patch : { enabled?, pseudo?, apiUrl?, autoToday?, resetId? }. Renvoie { ok, error?, status }.
  configure(patch = {}) {
    const s = this.state;
    const next = { ...s };
    if (patch.pseudo !== undefined) {
      const p = checkPseudo(patch.pseudo);
      if (!p.ok) return { ok: false, error: p.error, status: this.status() };
      next.pseudo = p.pseudo;
    }
    if (patch.apiUrl !== undefined) {
      const u = patch.apiUrl === '' || patch.apiUrl === null ? { ok: true, url: DEFAULT_API } : checkApiUrl(patch.apiUrl);
      if (!u.ok) return { ok: false, error: u.error, status: this.status() };
      next.apiUrl = u.url;
    }
    if (typeof patch.autoToday === 'boolean') next.autoToday = patch.autoToday;
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (next.enabled && !next.pseudo) return { ok: false, error: 'Choisissez d\'abord un pseudo.', status: this.status() };
    if (patch.resetId === true) { next.installId = ''; next.sent = {}; }
    if (next.enabled && !next.installId) next.installId = crypto.randomBytes(16).toString('hex');
    if (!next.enabled) { next.queue = []; next.nextTry = 0; }
    if (next.apiUrl !== s.apiUrl) this.topCache.clear();
    if (next.pseudo !== s.pseudo) next.sent = {}; // le nouveau pseudo repart vers l'API au prochain envoi
    this.state = next;
    this._save();
    this.log(`[CLASSEMENT] ${next.enabled ? `activé (pseudo ${next.pseudo})` : 'désactivé'}`);
    this._changed();
    if (next.enabled) setImmediate(() => this.tick().catch(() => {}));
    return { ok: true, status: this.status() };
  }

  // ---------------------------------------------------------------- envois
  _payload(sum) {
    return {
      installId: this.state.installId, pseudo: this.state.pseudo, day: sum.day, net: Math.max(0, sum.net), rides: sum.rides,
      rating: sum.rating, km: sum.km, minutes: sum.minutes, version: this.version,
    };
  }

  _enqueue(sum) {
    const q = this.state.queue.filter((x) => x.day !== sum.day);
    q.push({ day: sum.day, rides: sum.rides, net: sum.net, rating: sum.rating, km: sum.km, minutes: sum.minutes });
    this.state.queue = q.sort((a, b) => (a.day < b.day ? -1 : 1));
  }

  // Envoie la file maintenant (sauf attente imposée par l'API, sauf si force). Renvoie le dernier résultat.
  async flush({ force = false } = {}) {
    if (this.flushing) return this.flushing;
    this.flushing = this._flush(force).finally(() => { this.flushing = null; });
    return this.flushing;
  }

  async _flush(force) {
    const s = this.state;
    const now = this.now();
    if (!s.enabled || !s.queue.length) return { ok: true, sent: 0 };
    if (!force && s.nextTry > now) return { ok: false, error: 'envoi différé', retryAt: s.nextTry };
    const oldest = dayShift(dayKey(now), -(MAX_AGE_DAYS - 1));
    s.queue = s.queue.filter((q) => q.day >= oldest);
    let sent = 0, last = { ok: true, sent: 0 };
    while (s.queue.length) {
      const item = s.queue[0];
      // on renvoie le résumé à jour (la journée a pu grandir depuis la mise en file)
      const body = this._payload(this.summary(item.day) || item);
      let res, data = {};
      try {
        res = await this.fetch(`${s.apiUrl}/v1/scores`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': `RoadDeck/${this.version}` },
          body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        try { data = await res.json(); } catch {}
      } catch (e) {
        s.nextTry = now + 15 * 60e3;
        s.lastError = `API injoignable (${e.name === 'TimeoutError' ? 'délai dépassé' : e.message}) : nouvel essai plus tard`;
        last = { ok: false, error: s.lastError, queued: true };
        break;
      }
      if (res.ok) {
        s.queue.shift();
        s.sent[item.day] = { rides: body.rides, net: body.net, at: new Date(now).toISOString(), result: data.result || 'ok' };
        s.lastOk = { day: item.day, at: new Date(now).toISOString(), rides: body.rides, net: body.net };
        s.lastError = '';
        s.nextTry = 0;
        sent++;
        last = { ok: true, sent, result: data.result };
        this.topCache.clear();
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        const ra = +res.headers.get('retry-after');
        s.nextTry = now + (ra > 0 ? Math.min(ra, 6 * 3600) * 1000 : 30 * 60e3);
        s.lastError = res.status === 429 ? 'Trop d\'envois : nouvel essai plus tard.' : `API indisponible (${res.status}) : nouvel essai plus tard.`;
        last = { ok: false, error: s.lastError, queued: true };
        break;
      }
      // refus définitif (pseudo refusé, score jugé impossible, format) : on n'insiste pas
      s.queue.shift();
      s.sent[item.day] = { rides: body.rides, net: body.net, at: new Date(now).toISOString(), result: 'refused' };
      s.lastError = `Refusé par le classement : ${data.error || `erreur ${res.status}`}`;
      last = { ok: false, error: s.lastError, refused: true };
      this.log(`[CLASSEMENT] journée ${item.day} refusée : ${data.error || res.status}`);
    }
    // garder 30 jours de trace des envois
    const keep = dayShift(dayKey(now), -30);
    for (const d of Object.keys(s.sent)) if (d < keep) delete s.sent[d];
    this._save();
    if (sent) this.log(`[CLASSEMENT] ${sent} journée(s) envoyée(s)`);
    this._changed();
    return last;
  }

  // À la demande (bouton de la page VTC) : envoie la journée (aujourd'hui par défaut) tout de suite.
  async sendNow(day = dayKey(this.now())) {
    if (!this.state.enabled) return { ok: false, error: 'Classement désactivé : activez-le dans les réglages.' };
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, error: 'jour invalide' };
    const sum = this.summary(day);
    if (!sum) return { ok: false, error: 'Aucune course terminée ce jour-là.' };
    if (sum.net < 0) return { ok: false, error: 'Gains de la journée négatifs : rien à classer.' };
    this._enqueue(sum);
    this._save();
    return this.flush({ force: true });
  }

  // Passage périodique (toutes les 5 min, voir start()) : met en file les journées terminées pas encore envoyées
  // (ou qui ont grandi), et, si autoToday, la journée en cours au plus une fois par heure. Puis vide la file.
  async tick() {
    const s = this.state;
    if (!s.enabled) return { ok: true, sent: 0 };
    const now = this.now();
    const today = dayKey(now);
    let added = false;
    for (let i = 1; i < MAX_AGE_DAYS; i++) {
      const d = dayShift(today, -i);
      const sum = this.summary(d);
      const prev = s.sent[d];
      if (sum && sum.net >= 0 && (!prev || (prev.result !== 'refused' && prev.rides < sum.rides)) && !s.queue.some((q) => q.day === d)) {
        this._enqueue(sum); added = true;
      }
    }
    if (s.autoToday) {
      const sum = this.summary(today);
      const prev = s.sent[today];
      const lastAt = prev ? Date.parse(prev.at) : 0;
      if (sum && sum.net >= 0 && (!prev || prev.rides < sum.rides) && now - lastAt >= 3600e3 && !s.queue.some((q) => q.day === today)) {
        this._enqueue(sum); added = true;
      }
    }
    if (added) this._save();
    return this.flush();
  }

  start(intervalMs = 5 * 60e3) {
    this.stop();
    this.timer = setInterval(() => this.tick().catch((e) => this.log(`[CLASSEMENT] ${e.message}`)), intervalMs);
    this.timer.unref();
    this.firstTimer = setTimeout(() => this.tick().catch(() => {}), 30e3);
    this.firstTimer.unref();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.timer = null;
    this.firstTimer = null;
  }

  // ---------------------------------------------------------------- lecture du classement (page VTC de l'appli)
  async top(period = 'week') {
    if (!['day', 'week', 'all'].includes(period)) return { ok: false, error: 'period : day, week ou all' };
    const hit = this.topCache.get(period);
    const now = this.now();
    if (hit && hit.until > now) return hit.data;
    try {
      const res = await this.fetch(`${this.state.apiUrl}/v1/leaderboard?period=${period}&limit=20`, {
        headers: { 'User-Agent': `RoadDeck/${this.version}` }, signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) return { ok: false, error: `classement indisponible (${res.status})` };
      const j = await res.json();
      const data = { ok: true, period, entries: Array.isArray(j.entries) ? j.entries : [], generated: j.generated || null, me: this.state.enabled ? this.state.pseudo : null };
      this.topCache.set(period, { until: now + TOP_CACHE_MS, data });
      return data;
    } catch (e) {
      return { ok: false, error: 'classement injoignable' };
    }
  }

  // ---------------------------------------------------------------- routes HTTP (branchement : docs/classement.md)
  //   GET  /api/leaderboard                 état et réglages
  //   POST /api/leaderboard/settings        { enabled?, pseudo?, apiUrl?, autoToday?, resetId? }
  //   POST /api/leaderboard/send            { day? }  envoi immédiat (aujourd'hui par défaut)
  //   GET  /api/leaderboard/top?period=day|week|all
  // Renvoie { status, body }, sans toucher à la requête (testable) ; httpHandler fait la lecture et la réponse.
  async route(method, pathname, query = {}, body = {}) {
    if (method === 'GET' && pathname === '/api/leaderboard') return { status: 200, body: this.status() };
    if (method === 'GET' && pathname === '/api/leaderboard/top') {
      const r = await this.top(query.period || 'week');
      return { status: r.ok ? 200 : 502, body: r };
    }
    if (method === 'POST' && pathname === '/api/leaderboard/settings') {
      const r = this.configure(body || {});
      return { status: r.ok ? 200 : 400, body: r };
    }
    if (method === 'POST' && pathname === '/api/leaderboard/send') {
      const r = await this.sendNow(body && body.day ? body.day : undefined);
      return { status: r.ok ? 200 : r.queued ? 202 : 409, body: { ...r, status: this.status() } };
    }
    if (['/api/leaderboard', '/api/leaderboard/top', '/api/leaderboard/settings', '/api/leaderboard/send'].includes(pathname)) {
      return { status: 405, body: { ok: false, error: 'méthode non autorisée' } };
    }
    return { status: 404, body: { ok: false, error: 'API classement inconnue' } };
  }

  async httpHandler(pathname, req, res) {
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
    let body = {};
    if (req.method === 'POST') {
      try {
        body = await new Promise((resolve, reject) => {
          let size = 0;
          const chunks = [];
          req.on('data', (d) => { size += d.length; if (size > 4096) { reject(new Error('trop gros')); req.destroy(); } else chunks.push(d); });
          req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
          req.on('error', reject);
        });
      } catch { return send(400, { ok: false, error: 'JSON invalide' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    }
    const url = new URL(req.url, 'http://x');
    const r = await this.route(req.method, pathname, Object.fromEntries(url.searchParams), body);
    return send(r.status, r.body);
  }
}

module.exports = { Leaderboard, summarizeDay, mergeLedger, rideNet, checkPseudo, checkApiUrl, dayKey, DEFAULT_API };
