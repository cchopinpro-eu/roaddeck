'use strict';
// RoadDeck VTC : carrière du chauffeur (XP, niveaux, paliers Bronze -> Diamant, note glissante, catégories, objectifs
// de la semaine, badges, records), comptes (commission, carburant, frais, bénéfice net) et migration de data/vtc.json.
// Fonctions pures sur l'objet « data » de server/vtc.js (persisté tel quel).
//
// Temps de référence (docs/vtc.md) :
//   - objectifs de la semaine : semaine RÉELLE (lundi 0 h, heure du PC). Le temps du jeu file ~19 fois plus vite :
//     une « semaine du jeu » ne durerait que quelques heures de jeu réel ;
//   - jours (gains du jour, records) : jour réel ;
//   - temps de service et pauses : temps réel ;
//   - majorations, événements et réservations : heure du JEU.

const { CATEGORIES } = require('./vtcprofiles');

const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

// ------------------------------------------------------------------ niveaux
const TIERS = [
  { id: 'bronze', label: 'Bronze', xp: 0 },
  { id: 'argent', label: 'Argent', xp: 600 },
  { id: 'or', label: 'Or', xp: 2000 },
  { id: 'platine', label: 'Platine', xp: 5000 },
  { id: 'diamant', label: 'Diamant', xp: 10000 },
];
// Niveau (1, 2, …) : 150 XP pour le niveau 2, puis +25 XP par niveau
function levelOf(xp) {
  let lvl = 1, need = 150, base = 0;
  while (xp >= base + need) { base += need; lvl++; need += 25; }
  return { level: lvl, base, need, into: xp - base };
}
function tierOf(xp) {
  let t = 0;
  for (let i = 0; i < TIERS.length; i++) if (xp >= TIERS[i].xp) t = i;
  return t;
}
// XP d'une course payée
function xpForRide(rec) {
  if (!rec || rec.cancelled) return rec && rec.cancelFee ? 5 : 0;
  let xp = 20 + Math.round(3 * (rec.km || 0));
  const st = rec.stars || 0;
  xp += st >= 5 ? 15 : st === 4 ? 5 : 0;
  if (rec.kind === 'shared') xp += 15;
  if (rec.kind === 'long') xp += 25;
  if (rec.kind === 'booking') xp += rec.punctual === 'ontime' ? 20 : 5;
  if (rec.kind === 'return') xp = 15 + Math.round(2 * (rec.km || 0));
  if (rec.profileXp) xp += rec.profileXp;
  if (rec.incidentXp) xp += rec.incidentXp;
  return xp;
}

// Note glissante : moyenne des 50 dernières notes
const RATING_WINDOW = 50;
function rollingRating(career) {
  const r = career.ratings || [];
  return r.length ? round2(r.reduce((s, v) => s + v, 0) / r.length) : null;
}

// Catégories : débloquées au palier requis ; suspendues si la note glissante (≥ 5 notes) passe sous le minimum
function categoriesView(data) {
  const c = data.career;
  const tier = tierOf(c.xp);
  const rating = rollingRating(c);
  const n = (c.ratings || []).length;
  const en = data.settings.cats || {};
  return CATEGORIES.map((k) => {
    const unlocked = tier >= k.tier;
    const suspended = unlocked && k.minRating > 0 && n >= 5 && rating != null && rating < k.minRating;
    return {
      id: k.id, label: k.label, k: k.k, desc: k.desc, unlocked, suspended,
      enabled: unlocked && en[k.id] !== false, active: unlocked && !suspended && en[k.id] !== false,
      req: { tier: TIERS[k.tier].label, rating: k.minRating || null },
    };
  });
}

// ------------------------------------------------------------------ semaine réelle
function weekKey(t) {
  const d = new Date(t);
  const day = (d.getDay() + 6) % 7;            // lundi = 0
  const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
  // numéro de semaine ISO
  const th = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 3);
  const jan4 = new Date(th.getFullYear(), 0, 4);
  const wk = 1 + Math.round(((th - jan4) / 86400000 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
  return `${th.getFullYear()}-S${String(wk).padStart(2, '0')}`;
}
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function weekStartDay(t) {
  const d = new Date(t);
  const day = (d.getDay() + 6) % 7;
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - day).getTime());
}

// Objectifs possibles : 3 tirés au sort chaque semaine (tirage fixé par la semaine)
const OBJECTIVES = [
  { id: 'rides', label: (g) => `${g} courses`, goals: [15, 20, 25], reward: 30, xp: 150 },
  { id: 'net', label: (g) => `${g} € de bénéfice net`, goals: [120, 180, 250], reward: 25, xp: 150 },
  { id: 'perfect', label: (g) => `${g} courses 5 étoiles`, goals: [8, 10, 12], reward: 25, xp: 120 },
  { id: 'shared', label: (g) => `${g} courses partagées`, goals: [2, 3], reward: 20, xp: 100 },
  { id: 'booking', label: (g) => `${g} réservations à l’heure`, goals: [2, 3], reward: 20, xp: 100 },
  { id: 'long', label: (g) => (g > 1 ? `${g} longues courses` : '1 longue course'), goals: [1, 2], reward: 20, xp: 100 },
  { id: 'cleankm', label: (g) => `${g} km sans infraction`, goals: [40, 60, 80], reward: 20, xp: 120 },
  { id: 'night', label: (g) => `${g} courses de nuit (heure du jeu)`, goals: [4, 6], reward: 15, xp: 80 },
  { id: 'senior', label: (g) => `${g} seniors notés 5 étoiles`, goals: [2, 3], reward: 15, xp: 80 },
  { id: 'business', label: (g) => `${g} clients business notés 5 étoiles`, goals: [2, 3], reward: 25, xp: 100 },
];
function hashStr(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function weekObjectives(key) {
  let h = hashStr(key);
  const rnd = () => { h = (Math.imul(h, 1664525) + 1013904223) >>> 0; return h / 4294967296; };
  const pool = OBJECTIVES.slice();
  const out = [];
  while (out.length < 3 && pool.length) {
    const o = pool.splice(Math.floor(rnd() * pool.length), 1)[0];
    const goal = o.goals[Math.floor(rnd() * o.goals.length)];
    out.push({ id: o.id, label: o.label(goal), goal, reward: o.reward, xp: o.xp, progress: 0, done: false });
  }
  return out;
}
function ensureWeek(data, now) {
  const k = weekKey(now);
  if (!data.week || data.week.key !== k) data.week = { key: k, start: weekStartDay(now), objectives: weekObjectives(k) };
  return data.week;
}

// ------------------------------------------------------------------ badges
const BADGES = [
  { id: 'first', label: 'Première course', desc: 'Terminer une première course', test: (c) => c.rides >= 1 },
  { id: 'rides10', label: 'Chauffeur confirmé', desc: '10 courses', test: (c) => c.rides >= 10 },
  { id: 'rides50', label: 'Habitué de la route', desc: '50 courses', test: (c) => c.rides >= 50 },
  { id: 'rides100', label: 'Centurion', desc: '100 courses', test: (c) => c.rides >= 100 },
  { id: 'rides250', label: 'Pilier de la plateforme', desc: '250 courses', test: (c) => c.rides >= 250 },
  { id: 'km100', label: '100 km', desc: '100 km de courses', test: (c) => c.km >= 100 },
  { id: 'km500', label: '500 km', desc: '500 km de courses', test: (c) => c.km >= 500 },
  { id: 'perfect10', label: 'Velours', desc: '10 courses 5 étoiles d’affilée', test: (c) => c.bestPerfect >= 10 },
  { id: 'clean20', label: 'Tolérance zéro', desc: '20 courses sans infraction d’affilée', test: (c) => c.bestClean >= 20 },
  { id: 'shared5', label: 'Covoitureur', desc: '5 courses partagées', test: (c) => c.shared >= 5 },
  { id: 'booking5', label: 'Ponctuel', desc: '5 réservations à l’heure', test: (c) => c.bookingOnTime >= 5 },
  { id: 'long3', label: 'Grand voyageur', desc: '3 longues courses', test: (c) => c.long >= 3 },
  { id: 'night10', label: 'Oiseau de nuit', desc: '10 courses de nuit (heure du jeu)', test: (c) => c.night >= 10 },
  { id: 'guide5', label: 'Guide touristique', desc: '5 détours demandés par des touristes', test: (c) => c.via >= 5 },
  { id: 'senior5', label: 'Douceur', desc: '5 seniors notés 5 étoiles', test: (c) => c.senior5 >= 5 },
  { id: 'business10', label: 'Classe affaires', desc: '10 clients business notés 5 étoiles', test: (c) => c.business5 >= 10 },
  { id: 'angel', label: 'Ange gardien', desc: 'Arrêt d’urgence rapide pour un client malade', test: (c) => c.sickQuick >= 1 },
  { id: 'lost', label: 'Objets trouvés', desc: 'Rapporter un objet oublié', test: (c) => c.returns >= 1 },
  { id: 'event', label: 'Fin de soirée', desc: '3 courses pendant une sortie de concert ou de match', test: (c) => c.event >= 3 },
  { id: 'diamant', label: 'Diamant', desc: 'Atteindre le palier Diamant', test: (c, xp) => xp >= TIERS[4].xp },
];
function newCounters() {
  return { rides: 0, km: 0, shared: 0, bookingOnTime: 0, long: 0, night: 0, via: 0, senior5: 0, business5: 0, sickQuick: 0, returns: 0, event: 0, bestPerfect: 0, bestClean: 0 };
}
// Badges gagnés maintenant (nouveaux seulement) ; les enregistre
function awardBadges(data, now) {
  const c = data.career;
  const won = [];
  for (const b of BADGES) {
    if (c.badges[b.id]) continue;
    if (b.test(c.c, c.xp)) { c.badges[b.id] = new Date(now).toISOString(); won.push({ id: b.id, label: b.label, desc: b.desc }); }
  }
  return won;
}

// ------------------------------------------------------------------ comptes
const DEFAULT_SETTINGS = {
  fuelPrice: 1.85,      // €/L (sans-plomb, modifiable dans la page Gains)
  commissionPct: 20,    // commission de la plateforme sur le prix de la course (pas sur pourboire ni bonus)
  feePerKm: 0.06,       // frais d'usage du véhicule (entretien, assurance, pneus) par km parcouru, approche comprise
  fuelDefaultL100: 9,   // consommation retenue si la télémétrie ne donne rien (estimation signalée)
  pauseAdviseH: 2,      // pause conseillée après 2 h de conduite (temps réel)
  pauseForceH: 4,       // pause obligatoire après 4 h : plus de demandes avant une pause
  pauseMinMin: 15,      // une pause = 15 min sans conduire (arrêté, jeu en pause, hors ligne ou RoadDeck fermé)
  cats: { standard: true, confort: true, van: true, premium: true },
};
function cleanSettings(s) {
  const o = { ...DEFAULT_SETTINGS, ...(s || {}) };
  const num = (v, a, b, d) => (Number.isFinite(+v) ? Math.max(a, Math.min(b, +v)) : d);
  o.fuelPrice = round2(num(o.fuelPrice, 0, 10, DEFAULT_SETTINGS.fuelPrice));
  o.commissionPct = round1(num(o.commissionPct, 0, 60, DEFAULT_SETTINGS.commissionPct));
  o.feePerKm = round2(num(o.feePerKm, 0, 2, DEFAULT_SETTINGS.feePerKm));
  o.fuelDefaultL100 = round1(num(o.fuelDefaultL100, 2, 40, DEFAULT_SETTINGS.fuelDefaultL100));
  o.pauseAdviseH = round1(num(o.pauseAdviseH, 0.25, 12, DEFAULT_SETTINGS.pauseAdviseH));
  o.pauseForceH = round1(Math.max(o.pauseAdviseH, num(o.pauseForceH, 0.5, 14, DEFAULT_SETTINGS.pauseForceH)));
  o.pauseMinMin = Math.round(num(o.pauseMinMin, 1, 120, DEFAULT_SETTINGS.pauseMinMin));
  o.cats = { ...DEFAULT_SETTINGS.cats, ...(o.cats || {}) };
  for (const k of Object.keys(o.cats)) o.cats[k] = o.cats[k] !== false;
  o.cats.standard = o.cats.standard !== false;
  return o;
}
// Ajoute une course (ou du carburant hors course) aux totaux du jour ; garde 120 jours
function dayAdd(data, key, add) {
  const D = data.days;
  const d = D[key] || (D[key] = { rides: 0, gross: 0, fare: 0, tips: 0, bonus: 0, commission: 0, fuelL: 0, fuelCost: 0, fees: 0, net: 0, km: 0, driveS: 0, onlineS: 0, xp: 0, ratings: 0, ratingSum: 0 });
  for (const [k, v] of Object.entries(add)) d[k] = (k === 'km' || k === 'fuelL' ? round1 : k.endsWith('S') ? Math.round : round2)((d[k] || 0) + (v || 0));
  const keys = Object.keys(D).sort();
  while (keys.length > 120) delete D[keys.shift()];
  return d;
}
function sumDays(data, from, to) {
  const o = { rides: 0, gross: 0, fare: 0, tips: 0, bonus: 0, commission: 0, fuelL: 0, fuelCost: 0, fees: 0, net: 0, km: 0, driveS: 0, onlineS: 0, xp: 0, ratings: 0, ratingSum: 0 };
  for (const [k, d] of Object.entries(data.days)) {
    if (k < from || k > to) continue;
    for (const f of Object.keys(o)) o[f] += d[f] || 0;
  }
  for (const f of Object.keys(o)) o[f] = f === 'km' || f === 'fuelL' ? round1(o[f]) : f.endsWith('S') ? Math.round(o[f]) : round2(o[f]);
  o.rating = o.ratings ? round2(o.ratingSum / o.ratings) : null;
  return o;
}

// ------------------------------------------------------------------ données, migration
function emptyCareer() {
  return { xp: 0, ratings: [], badges: {}, c: newCounters(), records: { bestDay: null, bestRidesDay: null, bestRide: null, longestRide: null, bestPerfect: 0, bestClean: 0 } };
}
function emptyData() {
  return {
    version: 2,
    totals: { rides: 0, earnings: 0, tips: 0, bonuses: 0, km: 0, ratingSum: 0, ratings: 0, accepted: 0, declined: 0, expired: 0, cancelled: 0, fare: 0, commission: 0, fuelL: 0, fuelCost: 0, fees: 0, net: 0 },
    streak: { clean: 0, perfect: 0 },
    daily: { day: '', rides: 0, bonusDone: false },
    history: [],
    career: emptyCareer(),
    week: null,
    days: {},
    settings: cleanSettings(),
    service: { driveS: 0, onlineS: 0, restS: 0, lastAt: 0, advisedAt: 0, forced: false },
    bookings: [],
  };
}
// Met à jour records et compteurs avec une course terminée (aussi utilisé par la migration)
function recordRide(data, rec, opts = {}) {
  const c = data.career, C = c.c, R = c.records;
  if (rec.cancelled) return;
  C.rides++;
  C.km = round1(C.km + (rec.km || 0));
  if (rec.kind === 'shared') C.shared++;
  if (rec.kind === 'long') C.long++;
  if (rec.kind === 'return') C.returns++;
  if (rec.kind === 'booking' && rec.punctual === 'ontime') C.bookingOnTime++;
  if (rec.night) C.night++;
  if (rec.event) C.event++;
  if (rec.via) C.via++;
  const per = rec.clients && rec.clients.length ? rec.clients : [{ stars: rec.stars, profile: rec.profile }];
  for (const p of per) {
    if (p.stars == null) continue;
    if (!opts.noRatings) { c.ratings.push(p.stars); if (c.ratings.length > RATING_WINDOW) c.ratings.shift(); }
    if (p.stars >= 5 && p.profile === 'senior') C.senior5++;
    if (p.stars >= 5 && p.profile === 'business') C.business5++;
  }
  if (rec.sickQuick) C.sickQuick++;
  if (!R.bestRide || rec.total > R.bestRide.total) R.bestRide = { id: rec.id, total: rec.total, client: rec.client, at: rec.at };
  if (!R.longestRide || (rec.km || 0) > R.longestRide.km) R.longestRide = { id: rec.id, km: rec.km || 0, client: rec.client, dest: rec.dest, at: rec.at };
}
function updateDayRecords(data, key) {
  const R = data.career.records, d = data.days[key];
  if (!d) return;
  if (!R.bestDay || d.net > R.bestDay.net) R.bestDay = { day: key, net: d.net, rides: d.rides };
  if (!R.bestRidesDay || d.rides > R.bestRidesDay.rides) R.bestRidesDay = { day: key, rides: d.rides, net: d.net };
}

// data/vtc.json version 1 (premier mode VTC) -> version 2 : rien n'est perdu (totaux, séries, historique) ;
// carrière, jours et records sont reconstruits depuis l'historique. Les courses v1 n'avaient ni commission ni
// carburant : leur net est leur total (marquées legacy).
function migrate(j, now = Date.now()) {
  const d = emptyData();
  if (!j || typeof j !== 'object') return { data: d, migrated: false };
  if (j.version === 2) {
    for (const k of Object.keys(d)) if (j[k] !== undefined && j[k] !== null) d[k] = j[k];
    d.totals = { ...emptyData().totals, ...(j.totals || {}) };
    d.career = { ...emptyCareer(), ...(j.career || {}) };
    d.career.c = { ...newCounters(), ...(d.career.c || {}) };
    d.career.records = { ...emptyCareer().records, ...(d.career.records || {}) };
    d.settings = cleanSettings(j.settings);
    d.service = { ...emptyData().service, ...(j.service || {}) };
    d.history = Array.isArray(j.history) ? j.history.slice(0, 300) : [];
    d.bookings = Array.isArray(j.bookings) ? j.bookings : [];
    d.days = j.days && typeof j.days === 'object' ? j.days : {};
    return { data: d, migrated: false };
  }
  if (j.version !== 1) return { data: d, migrated: false };
  Object.assign(d.totals, j.totals || {});
  Object.assign(d.streak, j.streak || {});
  Object.assign(d.daily, j.daily || {});
  d.history = Array.isArray(j.history) ? j.history.slice(0, 300) : [];
  const T = d.totals;
  T.ratings = T.rides;            // v1 : une note par course payée
  T.fare = round2(d.history.filter((h) => !h.cancelled).reduce((s, h) => s + (h.fare || 0), 0));
  T.net = T.earnings;             // pas de frais connus en v1
  // historique (du plus ancien au plus récent) -> carrière, jours, records
  const old = d.history.slice().reverse();
  let perfect = 0, clean = 0;
  for (const h of old) {
    if (h.cancelled) continue;
    h.legacy = true;
    if (h.net == null) h.net = h.total;
    if (!h.kind) h.kind = 'normal';
    if (!h.category) h.category = 'standard';
    if (!h.profile) h.profile = 'classique';
    const xp = xpForRide(h);
    h.xp = h.xp || xp;
    d.career.xp += xp;
    recordRide(d, h);
    const ev = h.ev || {};
    clean = !ev.speeding && !ev.brake && !ev.accel && !ev.crash ? clean + 1 : 0;
    perfect = h.stars === 5 ? perfect + 1 : 0;
    d.career.c.bestClean = Math.max(d.career.c.bestClean, clean);
    d.career.c.bestPerfect = Math.max(d.career.c.bestPerfect, perfect);
    const k = dayKey(Date.parse(h.at));
    dayAdd(d, k, { rides: 1, gross: h.total, fare: h.fare, tips: h.tip, bonus: h.bonus, net: h.net, km: h.km, xp, ratings: h.stars ? 1 : 0, ratingSum: h.stars || 0 });
    updateDayRecords(d, k);
  }
  d.career.records.bestPerfect = d.career.c.bestPerfect;
  d.career.records.bestClean = d.career.c.bestClean;
  awardBadges(d, now);
  ensureWeek(d, now);
  return { data: d, migrated: true };
}

module.exports = {
  TIERS, levelOf, tierOf, xpForRide, rollingRating, categoriesView, weekKey, weekStartDay, dayKey, weekObjectives, ensureWeek, OBJECTIVES,
  BADGES, awardBadges, DEFAULT_SETTINGS, cleanSettings, dayAdd, sumDays, emptyData, recordRide, updateDayRecords, migrate, RATING_WINDOW,
};
