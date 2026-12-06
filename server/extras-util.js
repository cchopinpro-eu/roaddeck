'use strict';
// Outils communs aux packs « radars », « carnet », « livreur » et « autoecole » (server/extras.js) :
// nombres en lettres pour la voix, formats, géométrie, heure du jeu, fichiers JSON écrits de façon atomique.

const fs = require('fs');
const path = require('path');

// ------------------------------------------------------------------ nombres en lettres (voix)
const UNITS = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize'];
const TENS = { 2: 'vingt', 3: 'trente', 4: 'quarante', 5: 'cinquante', 6: 'soixante' };

function below100(n, fem) {
  const un = fem ? 'une' : 'un';
  if (n === 1) return un;
  if (n < 17) return UNITS[n];
  if (n < 20) return `dix-${UNITS[n - 10]}`;
  const t = Math.floor(n / 10), u = n % 10;
  if (t < 7) {
    if (!u) return TENS[t];
    return u === 1 ? `${TENS[t]} et ${un}` : `${TENS[t]}-${UNITS[u]}`;
  }
  if (t === 7) return n === 71 ? 'soixante et onze' : `soixante-${below100(n - 60)}`;
  if (n === 80) return 'quatre-vingts';
  return `quatre-vingt-${n - 80 === 1 ? un : below100(n - 80)}`;
}
function below1000(n, fem, final = true) {
  const h = Math.floor(n / 100), r = n % 100;
  if (!h) return below100(r, fem);
  const head = h === 1 ? 'cent' : `${UNITS[h]} cent${!r && final ? 's' : ''}`;
  return r ? `${head} ${below100(r, fem)}` : head;
}
/** Entier en toutes lettres (orthographe traditionnelle) ; fem : « une » (vingt et une heures). */
function nombre(n, fem = false) {
  n = Math.round(Number(n) || 0);
  if (n < 0) return `moins ${nombre(-n, fem)}`;
  if (n < 1000) return below1000(n, fem);
  if (n < 1000000) {
    const k = Math.floor(n / 1000), r = n % 1000;
    const head = k === 1 ? 'mille' : `${below1000(k, false, false)} mille`;
    return r ? `${head} ${below1000(r, fem)}` : head;
  }
  const m = Math.floor(n / 1000000), r = n % 1000000;
  const head = `${m === 1 ? 'un' : nombre(m)} million${m > 1 ? 's' : ''}`;
  return r ? `${head} ${nombre(r, fem)}` : head;
}
const ORD = ['', 'premier', 'deuxième', 'troisième', 'quatrième', 'cinquième', 'sixième', 'septième', 'huitième', 'neuvième', 'dixième'];
/** Ordinal en lettres : 1 -> « premier » (fem : « première »), 2 -> « deuxième »... */
function ordinal(n, fem = false) {
  if (n === 1) return fem ? 'première' : 'premier';
  if (ORD[n]) return ORD[n];
  const w = nombre(n);
  return w.replace(/(cinq)$/, 'cinqu').replace(/neuf$/, 'neuv').replace(/e$/, '') + 'ième';
}
/** Distance pour la voix : « quatre cents mètres », « un kilomètre », « deux kilomètres et demi ». */
function distanceVoix(m) {
  m = Math.max(0, Number(m) || 0);
  if (m < 1000) {
    const r = m < 100 ? Math.max(10, Math.round(m / 10) * 10) : m < 300 ? Math.round(m / 50) * 50 : Math.round(m / 100) * 100;
    if (r < 1000) return `${nombre(r)} mètres`;
  }
  const half = Math.round(m / 500) / 2;
  const k = Math.floor(half), demi = half - k >= 0.5;
  if (k === 0) return 'cinq cents mètres';
  return `${k === 1 ? 'un' : nombre(k)} kilomètre${k > 1 ? 's' : ''}${demi ? ' et demi' : ''}`;
}
/** Vitesse pour la voix : « cinquante kilomètres heure ». */
const vitesseVoix = (kmh) => `${nombre(Math.round(kmh))} kilomètres heure`;
/** Montant pour la voix : « douze euros cinquante », « un euro ». */
function eurosVoix(v) {
  const c = Math.round((Number(v) || 0) * 100), neg = c < 0, a = Math.abs(c), e = Math.floor(a / 100), r = a % 100;
  const s = !e && r ? `${nombre(r)} centime${r > 1 ? 's' : ''}` : `${e === 1 ? 'un' : nombre(e)} euro${e > 1 ? 's' : ''}${r ? ` ${nombre(r)}` : ''}`;
  return neg ? `moins ${s}` : s;
}
/** Heure du jeu pour la voix : « quatorze heures trente », « midi », « une heure ». */
function heureVoix(min) {
  const m = ((Math.floor(min) % 1440) + 1440) % 1440, h = Math.floor(m / 60), mm = m % 60;
  const hs = h === 0 ? 'minuit' : h === 12 ? 'midi' : `${nombre(h, true)} heure${h > 1 ? 's' : ''}`;
  return mm ? `${hs} ${nombre(mm, true)}` : hs;
}
// Texte pour la voix : chiffres restants en lettres (« 12 rue Pasteur » -> « douze rue Pasteur », « 20ème » -> « vingtième »)
function lettres(text) {
  return String(text == null ? '' : text)
    .replace(/\b1(?:er|re)(?![\wÀ-ÿ])/g, (m) => (m.endsWith('re') ? 'première' : 'premier'))
    .replace(/\b(\d+)\s?(?:ème|eme|e)(?![\wÀ-ÿ])/g, (_, n) => ordinal(+n))
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)\s?km\b/g, '$1 kilomètres')
    .replace(/(\d+),(\d+)/g, (_, a, b) => `${nombre(+a)} virgule ${nombre(+b)}`)
    .replace(/\d+/g, (n) => nombre(+n));
}
const plural = (n, one, many) => `${n} ${n > 1 || n === 0 ? many || one + 's' : one}`;
const pluralVoix = (n, one, many, fem = false) => `${n === 1 ? (fem ? 'une' : 'un') : nombre(n, fem)} ${n > 1 || n === 0 ? many || one + 's' : one}`;

// ------------------------------------------------------------------ formats (affichage)
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const euros = (v) => `${(Math.round((Number(v) || 0) * 100) / 100).toFixed(2).replace('.', ',')} €`;
const km1 = (v) => `${(Math.round((Number(v) || 0) * 10) / 10).toFixed(1).replace('.', ',')} km`;
function hhmm(min) {
  if (!Number.isFinite(min)) return '--:--';
  const m = ((Math.floor(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
function duree(s) {
  s = Math.max(0, Math.round(Number(s) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, '0')}` : m ? `${m} min` : `${s} s`;
}
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// Lundi de la semaine (clé du jour)
function weekKey(t) {
  const d = new Date(t);
  const wd = (d.getDay() + 6) % 7;
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - wd).getTime());
}

// ------------------------------------------------------------------ géométrie, temps du jeu
const hyp = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
// Cap du plugin (fraction de tour, 0 = nord = -z) -> vecteur unitaire de la marche
const headVec = (hd) => [-Math.sin(hd * 2 * Math.PI), -Math.cos(hd * 2 * Math.PI)];
const hdOf = (dx, dz) => { let h = Math.atan2(-dx, -dz) / (2 * Math.PI); if (h < 0) h += 1; return h; };
// Écart d'angle (degrés, 0..180) entre deux caps du plugin
function hdDiff(a, b) { let d = Math.abs(a - b) % 1; if (d > 0.5) d = 1 - d; return d * 360; }
// Heure du jeu (minutes depuis lundi 0 h) -> heure décimale ; null si inconnue
const gameHour = (gt) => (Number.isFinite(gt) && gt > 0 ? (gt % 1440) / 60 : null);
// Nuit dans ETS2 (approximation : le soleil se couche vers 21 h et se lève vers 6 h)
const isNight = (gt) => { const h = gameHour(gt); return h != null && (h >= 21 || h < 6); };

// Hasard reproductible (tests)
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const pick = (arr, rnd = Math.random) => arr[Math.floor(rnd() * arr.length)];
// Choix d'une phrase dans une liste en évitant de répéter les dernières (moniteur, livreur)
function picker(rnd = Math.random) {
  const recent = new Map();
  return (key, list) => {
    const last = recent.get(key) || [];
    const fresh = list.filter((t) => !last.includes(t));
    const t = pick(fresh.length ? fresh : list, rnd);
    recent.set(key, [t, ...last].slice(0, Math.max(1, Math.min(3, list.length - 1))));
    return t;
  };
}

// ------------------------------------------------------------------ fichiers JSON
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj, pretty = 1) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, pretty));
  fs.renameSync(tmp, file);
}

// ------------------------------------------------------------------ packs activables
// Système de packs (server/modules.js, créé à part) : absent -> tout est actif.
let modules = null;
try { modules = require('./modules'); } catch { modules = null; }
function isOn(id) {
  try { return modules && typeof modules.isOn === 'function' ? modules.isOn(id) !== false : true; } catch { return true; }
}

module.exports = {
  nombre, ordinal, lettres, distanceVoix, vitesseVoix, eurosVoix, heureVoix, plural, pluralVoix,
  round1, round2, clamp, euros, km1, hhmm, duree, dayKey, weekKey,
  hyp, headVec, hdOf, hdDiff, gameHour, isNight, lcg, pick, picker, readJson, writeJson, isOn,
};
