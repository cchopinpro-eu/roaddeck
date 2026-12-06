'use strict';
// Validation stricte des envois et plafonds de plausibilité.
// Le barème suit server/vtc.js et server/vtcprofiles.js (docs/vtc.md) : prix = (2,60 € + 1,15 €/km + 0,32 €/min)
// × catégorie (≤ 1,9 Premium) × majoration (≤ 1,35) × événement (≤ 1,3), pourboire ≤ 20 %, course partagée = deux
// clients payants ; défis ≤ 25 € / 10 courses + 10 € / 3 courses + 15 € par jour. Course normale ≤ 15 km par la route,
// longue course ≤ 55 km (× 1,3 de détour toléré). Les plafonds laissent une marge sans laisser passer de journée
// impossible ; à revoir si le barème évolue beaucoup.

const LIMITS = {
  ridesMax: 150,            // une course prend plusieurs minutes (approche + trajet + arrêts)
  kmPerRideMin: 0.3,        // course la plus courte : 1,2 km à vol d'oiseau (× 0,6 de bornage) ; marge
  kmPerRideMax: 80,         // longue course : 55 km d'itinéraire × 1,3 + marge
  kmMax: 2500,
  minutesMax: 1440,         // une journée réelle
  minutesPerRideMin: 1,
  speedKmhMax: 130,         // vitesse moyenne de course (km / temps de conduite en course)
  netMax: 5000,
  netPerHourMax: 400,       // € par heure de course
  netPerKmMax: 25,          // € par km parcouru en course (Premium, courses courtes au prix minimum)
  ratingMin: 1,
  ratingMax: 5,
};

// Gain maximal plausible d'une journée : chaque course partagée (2 prises en charge, 2 minimums), Premium, majorée,
// événement, pourboire 20 %, tous les défis, puis 30 % de marge.
const FARE_K = 1.9 * 1.35 * 1.3 * 1.2;
function netCeiling(rides, km, minutes) {
  const base = Math.max(rides * 2 * 2.6 + km * 1.15 + minutes * 0.32, rides * 2 * 7);
  const bonuses = Math.floor(rides / 10) * 25 + Math.floor(rides / 3) * 10 + 15;
  return (base * FARE_K + bonuses) * 1.3;
}

// ------------------------------------------------------------------ pseudo
const RESERVED = ['admin', 'administrateur', 'administrator', 'moderateur', 'moderator', 'modo', 'roaddeck', 'support',
  'staff', 'system', 'systeme', 'officiel', 'official', 'scs', 'scssoftware', 'root', 'anonyme', 'anonymous'];
// mots interdits comme mot entier (courts : éviter les faux positifs, « con » dans « conducteur »)
const BANNED_WORDS = ['con', 'cons', 'conne', 'pd', 'fdp', 'ntm', 'tg', 'pute', 'putes', 'bite', 'zob', 'chatte', 'cul',
  'merde', 'sex', 'sexe', 'porn', 'porno', 'fag', 'cunt', 'shit', 'kkk', 'ss', 'negro', 'nique', 'niquer', 'dick', 'viol',
  'violeur', 'pedo', 'raton', 'heil'];
// racines interdites n'importe où (y compris pseudo collé, « f.u.c.k ») : choisies pour ne pas toucher de mot courant
// (pas « nique » : technique, unique ; pas « negro » : Montenegro ; pas « viol » : violette)
const BANNED_ROOTS = ['connard', 'connasse', 'encul', 'salope', 'salaud', 'putain', 'batard', 'niquetamere', 'pedophil',
  'fuck', 'bitch', 'whore', 'nigg', 'negre', 'hitler', 'nazi', 'jihad', 'terroris', 'pornhub', 'xvideo', 'pussy',
  'asshole', 'gogol', 'tapette', 'tafiole', 'youpin', 'bougnoul', 'penis', 'vagin', 'sodomi', 'suicide'];
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i' };

const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const unleet = (s) => s.replace(/[0134578@$!]/g, (c) => LEET[c] || c);

// Renvoie { ok, pseudo } (pseudo normalisé) ou { ok: false, error }.
function checkPseudo(raw) {
  if (typeof raw !== 'string') return { ok: false, error: 'pseudo manquant' };
  const p = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  const len = [...p].length;
  if (len < 3 || len > 20) return { ok: false, error: 'pseudo : 3 à 20 caractères' };
  // lettres latines (accents compris), chiffres, espace, _ . -
  if (!/^[\p{Script=Latin}0-9 _.\-]+$/u.test(p)) return { ok: false, error: 'pseudo : lettres, chiffres, espace, _ . - seulement' };
  if (!/\p{L}/u.test(p)) return { ok: false, error: 'pseudo : au moins une lettre' };
  if (/^[ _.\-]|[ _.\-]$/.test(p) || /[ _.\-]{2,}/.test(p)) return { ok: false, error: 'pseudo : séparateurs mal placés' };
  if (/(.)\1{3,}/u.test(p)) return { ok: false, error: 'pseudo : trop de caractères répétés' };
  const f = fold(p);
  if (/https?|www|\.(com|fr|net|org|eu|io|gg|xyz|ru|tk)\b/.test(f)) return { ok: false, error: 'pseudo : pas d\'adresse web' };
  const words = unleet(f).split(/[ _.\-]+/).filter(Boolean);
  const glued = unleet(f).replace(/[^a-z]/g, '');
  const squeezed = glued.replace(/(.)\1+/g, '$1'); // « fuuuck » -> « fuck »
  if (RESERVED.some((r) => glued === r || words.includes(r))) return { ok: false, error: 'pseudo réservé' };
  if (words.some((w) => BANNED_WORDS.includes(w)) || BANNED_ROOTS.some((r) => glued.includes(r) || squeezed.includes(r.replace(/(.)\1+/g, '$1')))) {
    return { ok: false, error: 'pseudo refusé' };
  }
  return { ok: true, pseudo: p };
}

// ------------------------------------------------------------------ jour
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function dayToMs(day) {
  const m = DAY_RE.exec(day);
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? t : NaN;
}
const utcDay = (t) => new Date(t).toISOString().slice(0, 10);

// ------------------------------------------------------------------ envoi complet
const FIELDS = new Set(['installId', 'pseudo', 'day', 'net', 'rides', 'rating', 'km', 'minutes', 'version']);
const num = (v) => typeof v === 'number' && Number.isFinite(v);

// body : objet JSON déjà parsé. opts.now (ms), opts.maxAgeDays (jours de retard acceptés : file hors ligne).
// Renvoie { ok: true, score } ou { ok: false, status, error }.
function checkScore(body, opts = {}) {
  const now = opts.now || Date.now();
  const maxAgeDays = opts.maxAgeDays ?? 7;
  const bad = (error, status = 400) => ({ ok: false, status, error });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('objet JSON attendu');
  for (const k of Object.keys(body)) if (!FIELDS.has(k)) return bad(`champ inconnu : ${k}`);

  if (typeof body.installId !== 'string' || !/^[a-f0-9]{32}$/.test(body.installId)) return bad('installId : 32 caractères hexadécimaux');
  const ps = checkPseudo(body.pseudo);
  if (!ps.ok) return bad(ps.error, 422);

  if (typeof body.day !== 'string') return bad('day : AAAA-MM-JJ');
  const dt = dayToMs(body.day);
  if (!Number.isFinite(dt)) return bad('day : AAAA-MM-JJ');
  // fuseaux : le jour local du joueur peut être en avance d'un jour sur l'UTC du serveur
  const today = dayToMs(utcDay(now));
  if (dt > today + 86400000) return bad('day : dans le futur', 422);
  if (dt < today - maxAgeDays * 86400000) return bad(`day : plus de ${maxAgeDays} jours`, 422);

  for (const k of ['net', 'rides', 'km', 'minutes']) if (!num(body[k])) return bad(`${k} : nombre attendu`);
  if (body.rating !== null && body.rating !== undefined && !num(body.rating)) return bad('rating : nombre ou null');
  if (typeof body.version !== 'string' || !/^\d{1,3}\.\d{1,3}(\.\d{1,4})?([-+][0-9A-Za-z.\-]{1,20})?$/.test(body.version)) {
    return bad('version : x.y.z attendu');
  }

  const rides = body.rides, km = body.km, minutes = body.minutes, net = body.net;
  const rating = body.rating == null ? null : body.rating;
  const L = LIMITS;
  const implausible = (why) => bad(`score refusé : ${why}`, 422);
  if (!Number.isInteger(rides) || rides < 1 || rides > L.ridesMax) return implausible(`courses entre 1 et ${L.ridesMax}`);
  if (km < 0 || km > L.kmMax) return implausible('kilomètres');
  if (km < rides * L.kmPerRideMin || km > rides * L.kmPerRideMax) return implausible('kilomètres par course');
  if (minutes <= 0 || minutes > L.minutesMax || minutes < rides * L.minutesPerRideMin) return implausible('durée');
  if (km / (minutes / 60) > L.speedKmhMax) return implausible('vitesse moyenne');
  if (net < 0) return implausible('gains négatifs');
  if (net > L.netMax || net > netCeiling(rides, km, minutes)) return implausible('gains trop élevés');
  if (net / Math.max(minutes / 60, 0.25) > L.netPerHourMax) return implausible('gains par heure');
  if (km > 0 && net / km > L.netPerKmMax && net > 50) return implausible('gains par km');
  if (rating !== null && (rating < L.ratingMin || rating > L.ratingMax)) return implausible('note entre 1 et 5');

  const r2 = (v) => Math.round(v * 100) / 100;
  return {
    ok: true,
    score: {
      installId: body.installId, pseudo: ps.pseudo, day: body.day, net: r2(net), rides, rating: rating === null ? null : r2(rating),
      km: Math.round(km * 10) / 10, minutes: Math.round(minutes * 10) / 10, version: body.version,
    },
  };
}

module.exports = { checkPseudo, checkScore, netCeiling, LIMITS, dayToMs, utcDay };
