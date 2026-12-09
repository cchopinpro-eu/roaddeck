'use strict';
// RoadDeck VTC : mode chauffeur (courses de clients) au volant d'ETS2.
// Contrat complet (API HTTP, WebSocket, scènes de l'écran de cabine et du téléphone) : docs/vtc.md.
//
// Cycle :
//   offline -> idle (en ligne, attente) -> request (demande entrante, ~15 s pour accepter)
//   -> pickup (personne à bord : guidage vers le prochain arrêt) <-> ride (au moins un client à bord, conduite notée)
//   -> done (résumé : prix, pourboire, note, net, XP) -> idle
// Une course est une suite d'arrêts : prise en charge (pickup), passage (via, touriste), dépose (drop), remise
// d'objet (deliver). Prise en charge / dépose : arrêt à moins de 30 m + feux de détresse (sans ce canal dans la
// télémétrie : arrêt de 5 s). Courses spéciales : partagée (2 clients), réservation (heure du jeu), longue course,
// objet oublié (course retour). Incidents rares : client malade, changement de destination, client absent,
// embouteillage (détecté sur la vitesse réelle, jamais inventé), objet oublié.
//
// Tout dépend d'entrées injectées (horloge, hasard, routeur, guidage) : test/vtc.js rejoue des cycles complets sans
// le jeu ni le serveur. Données persistées : data/vtc.json (version 2, migration de la version 1 : vtccareer.js).

const fs = require('fs');
const path = require('path');
const P = require('./vtcprofiles');
const K = require('./vtccareer');
const names = require('./placenames'); // noms d'entreprises et de lieux normalisés

const BRAND = 'RoadDeck VTC';

// ------------------------------------------------------------------ réglages du jeu
const CFG = {
  requestDelayS: [12, 40],   // attente entre deux demandes (s réelles), en ligne (divisée par la demande)
  offerTtlS: 15,             // temps pour accepter
  approachM: [250, 3000],    // distance à vol d'oiseau camion -> client
  approachMaxRouteM: 5000,   // ... et au plus 5 km par la route
  tripM: [1200, 9000],       // distance à vol d'oiseau client -> destination
  tripMaxRouteM: 15000,      // ... et au plus 15 km par la route
  longTripM: [11000, 38000], // longue course (aéroport, gare, autre ville)
  longMaxRouteM: 55000,
  stopRadiusM: 30,           // prise en charge / dépose : arrêt à moins de 30 m du point
  stopKmh: 2,                // « arrêté »
  hazardHoldS: 1.2,          // feux de détresse allumés à l'arrêt pendant...
  noHazardStopS: 5,          // repli sans canal feux de détresse : arrêt de 5 s
  doneS: 14,                 // résumé affiché après la course
  clientGiveUpS: 600,        // le client annule si l'approche dépasse max(10 min, 3 × l'estimation)
  viaRadiusM: 70,            // passage devant le lieu du touriste
  // répartition des demandes (probabilités) ; tests : 0
  mix: { shared: 0.12, long: 0.07, booking: 0.08, incident: 0.14 },
  shareK: 0.75,              // course partagée : chaque client paie 75 % de sa course seule
  bookingLeadS: [480, 900],  // réservation : prise en charge dans 8 à 15 min réelles (convertie en heure du jeu)
  bookingReadyMin: 5,        // le client est prêt 5 min (jeu) avant l'heure
  bookingLateMin: [5, 15, 45], // à l'heure / léger retard / retard ; au-delà de 45 min (jeu) il annule
  noShowWaitS: 180,          // client absent : attente maximale avant annulation (frais payés)
  noShowArrive: 0.45,        // ... probabilité qu'il finisse par arriver (entre 25 % et 85 % de l'attente)
  noShowFee: 6,              // frais d'annulation (€, avant commission)
  sickQuickS: 60,            // client malade : arrêt (warnings) en moins de 60 s = arrêt rapide
  sickSlowS: 150,            // ... plus de 150 s = la note baisse
  sickStopS: 15,             // ... temps d'arrêt avant de repartir
  jamKmh: 8, jamS: 45, jamNearM: 150, jamEveryS: 180, // embouteillage : < 8 km/h pendant 45 s loin de l'arrêt
  jamMoveM: 15,              // ... en avançant d'au moins 15 m (bouchon) : à l'arrêt complet (feu rouge), rien
  jamZoneM: 600,             // ... arêtes évitées : les 600 m d'itinéraire devant le camion
  jamDelayM: 300,            // ... temps perdu estimé sur 300 m parcourus à la vitesse relevée (estimation prudente)
  jamGainS: 60, jamGainK: 0.85, // ... déviation seulement si elle fait gagner au moins 60 s et 15 % du temps restant
  jamRetryS: 60,             // ... sinon nouvel examen 60 s plus tard
  lineFirstS: 20, lineGapS: 45, lineMax: 2,          // répliques pendant la course
  defaultTimeScale: 19,      // échelle de temps du jeu si la télémétrie ne la donne pas
};
// Tarif : prise en charge + km + minutes, × catégorie, × majoration (heure du JEU, événements)
const FARE = { base: 2.6, perKm: 1.15, perMin: 0.32, min: 7 };
const SURGE = [
  { label: 'Heure de pointe', k: 1.35, test: (h) => (h >= 7 && h < 9.5) || (h >= 17 && h < 19.5) },
  { label: 'Nuit', k: 1.2, test: (h) => h >= 22 || h < 6 },
];
// Conduite (notée pendant la course)
const DRIVE = {
  speedTolKmh: (lim) => Math.max(5, lim * 0.1),  // marge avant « excès de vitesse »
  speedingS: 3,              // ... tenu pendant 3 s = une infraction
  brakeMs2: 4.2,             // freinage brusque (décélération, m/s²) ; × profil.g
  accelMs2: 3.2,             // accélération brusque ; × profil.g
  minKmhForG: 12,            // en dessous : manœuvres de parking, ignorées
  crashWear: 0.002,          // hausse d'usure cabine + châssis en une fois = choc
};
const CHALLENGES = [
  { id: 'clean10', label: '10 courses sans infraction', goal: 10, reward: 25 },
  { id: 'perfect3', label: '3 courses 5 étoiles d’affilée', goal: 3, reward: 10 },
  { id: 'daily5', label: '5 courses dans la journée', goal: 5, reward: 15 },
];
const STREETS = ['rue de la République', 'avenue Jean-Jaurès', 'rue Victor-Hugo', 'rue de Paris', 'avenue du Général-de-Gaulle', 'rue Pasteur',
  'rue de la Gare', 'boulevard Gambetta', 'rue Jules-Ferry', 'allée des Tilleuls', 'rue des Écoles', 'avenue de la Libération', 'rue du Moulin',
  'rue Émile-Zola', 'chemin des Vignes', 'rue de l’Église', 'avenue Foch', 'rue Voltaire', 'rue des Lilas', 'place du Marché'];

const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hyp = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const dayKey = K.dayKey;

function euros(v) { return `${(Math.round(v * 100) / 100).toFixed(2).replace('.', ',')} €`; }
function eurosVoice(v) {
  const c = Math.round(v * 100), e = Math.floor(c / 100), r = c % 100;
  return r ? `${e} euros ${r < 10 ? '0' + r : r}` : `${e} euros`;
}
function kmVoice(m) {
  if (m < 1000) return `${Math.max(100, Math.round(m / 100) * 100)} mètres`;
  const k = Math.round(m / 100) / 10;
  return `${String(k).replace('.', ',')} kilomètre${k >= 2 ? 's' : ''}`;
}
// Heure du jeu (minutes depuis lundi 0 h) -> heure décimale
const gameHour = (gt) => (Number.isFinite(gt) && gt > 0 ? (gt % 1440) / 60 : null);
function hhmm(min) { const m = ((Math.floor(min) % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
function hourVoice(min) { const m = ((Math.floor(min) % 1440) + 1440) % 1440, h = Math.floor(m / 60), mm = m % 60; return `${h} heure${h > 1 ? 's' : ''}${mm ? ' ' + mm : ''}`; }
function surgeAt(gt) {
  const h = gameHour(gt);
  if (h == null) return { k: 1, label: '' };
  for (const s of SURGE) if (s.test(h)) return { k: s.k, label: s.label };
  return { k: 1, label: '' };
}
// Prix d'une course : distance (m), durée (s réelles de conduite), majoration, catégorie
function fareOf(distM, timeS, surgeK = 1, catK = 1) {
  const km = distM / 1000, min = timeS / 60;
  const raw = FARE.base + km * FARE.perKm + min * FARE.perMin;
  const total = Math.max(FARE.min * catK, raw * surgeK * catK);
  return { base: FARE.base, km: round2(km * FARE.perKm), min: round2(min * FARE.perMin), surgeK, catK, total: round1(total) };
}
// Note (1 à 5) d'après la conduite ; profil : poids des fautes (vtcprofiles.js)
function rateRide(ev, prof) {
  const w = (prof && prof.w) || { speeding: 1, harsh: 1, crash: 1, late: 1 };
  let s = 5;
  s -= Math.min(2, 0.6 * (ev.speeding || 0) * w.speeding);
  s -= Math.min(w.harsh > 1 ? 2.5 : 1.5, 0.35 * ((ev.brake || 0) + (ev.accel || 0)) * w.harsh);
  s -= Math.min(2.5, 1.2 * (ev.crash || 0) * w.crash);
  s -= (ev.late === 2 ? 1 : ev.late === 1 ? 0.5 : 0) * w.late;
  let r = clamp(Math.round(s), 1, 5);
  if (prof && prof.strict && ((ev.speeding || 0) + (ev.brake || 0) + (ev.accel || 0) + (ev.crash || 0)) > 0) r = Math.min(r, 4);
  return r;
}
function commentFor(stars, ev) {
  if ((ev.crash || 0) > 0) return 'Le choc m’a fait peur…';
  if (stars >= 5) return 'Conduite très agréable, merci !';
  if ((ev.speeding || 0) >= 2) return 'Beaucoup trop vite à mon goût.';
  if ((ev.speeding || 0) === 1) return 'Un peu rapide par moments.';
  if ((ev.brake || 0) + (ev.accel || 0) >= 2) return 'Conduite un peu brusque.';
  if (ev.late) return 'Longue attente avant la prise en charge.';
  return stars >= 4 ? 'Bonne course.' : 'Peut mieux faire.';
}
const isClean = (ev) => !ev.speeding && !ev.brake && !ev.accel && !ev.crash;
const newEv = () => ({ speeding: 0, brake: 0, accel: 0, crash: 0, late: 0 });
function hashStr(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
const pick = (arr, rnd) => arr[Math.floor(rnd() * arr.length)];
function pickW(items, wf, rnd) {
  let tot = 0;
  const ws = items.map((it) => { const w = Math.max(0, wf(it) || 0); tot += w; return w; });
  if (tot <= 0) return null;
  let x = rnd() * tot;
  for (let i = 0; i < items.length; i++) { x -= ws[i]; if (x <= 0) return items[i]; }
  return items[items.length - 1];
}

// ------------------------------------------------------------------ lieux
// Point au bord d'une route praticable du graphe, près de (x, z) : arête de route (pas un prefab, pas une voie non
// routière ni un ferry), classe 2 à 5 de préférence (pas d'arrêt sur l'autoroute), à moins de maxD mètres.
// local = true : rues locales seulement (classe 3 à 5 : jamais d'adresse sur une autoroute ni une voie rapide).
function roadPointNear(router, x, z, maxD = 500, local = false) {
  if (!router || !router.ready) return null;
  let best = null;
  for (const radius of [120, 300, maxD]) {
    router._nearSegments(x, z, radius, (a) => {
      const e = router.ptEdge[a];
      if (router.eFlags[e] & (1 | 2 | 8)) return;          // prefab, caché, non routier
      const cls = router.eClass[e] || 4;
      if (cls >= 6) return;                                // voie non routière, ferry
      if (local && cls <= 2) return;                       // adresse : ni autoroute ni voie rapide
      if (router.eLen[e] < 25) return;
      const pr = router._project(a, x, z);
      if (pr.d > radius) return;
      const score = pr.d + (cls <= 1 ? 400 : 0);           // autoroute : en dernier recours
      if (!best || score < best.score) best = { score, x: pr.px, z: pr.pz, d: pr.d, cls, edge: e };
    });
    if (best && best.score < radius) break;
  }
  return best && best.score < 400 + maxD ? best : null;
}

// Lieux des clients d'un monde : dépôts (sociétés), centres des villes, et adresses au hasard (tirées à la demande).
// Chaque lieu porte des étiquettes (vtcprofiles.placeTags : monument, salle, affaires, aéroport, gare, commerce, sortie).
function buildPlaces({ depots = [], cities = [], router = null } = {}) {
  const out = [];
  const cityList = cities.filter((c) => c && c.name && Number.isFinite(c.x) && (!c.kind || /^(city|paris)$/.test(c.kind)));
  const cityName = (x, z) => {
    let best = null, bd = 6000;
    for (const c of cityList) {
      const pts = c.pts && c.pts.length ? c.pts : [[c.x, c.z]];
      for (const p of pts) { const d = Math.hypot(p[0] - x, p[1] - z); if (d < bd) { bd = d; best = c.short || c.name; } }
    }
    return best;
  };
  const seen = new Set();
  for (const d of depots) {
    if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.z)) continue;
    // nom normalisé (table des identifiants connus, mise en forme) ; illisible : lieu écarté (server/placenames.js)
    const co = names.companyName(d.company, d.companyName || d.company);
    if (!co) continue;
    const known = cityList.find((c) => c.id === d.city);
    const city = known ? known.short || known.name : cityName(d.x, d.z);
    const name = city && !co.toLowerCase().includes(city.toLowerCase()) ? `${co} ${city}` : co;
    const key = `${name}|${Math.round(d.x / 150)}|${Math.round(d.z / 150)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, kind: 'lieu', x: d.x, z: d.z, city: city || '', tags: P.placeTags(co) });
  }
  for (const c of cityList) out.push({ name: `Centre de ${names.cityShort(c.short || c.name)}`, kind: 'centre', x: c.x, z: c.z, city: c.short || c.name, tags: ['centre'] });
  out.cityName = cityName;
  out.cities = cityList;
  out.router = router;
  return out;
}

// Point de livraison d'un site réel (société, commerce) : au plus près de son emplacement dans le jeu, y compris sur les
// voies de sa cour ou de son parking (prefab), jamais sur une autoroute ou une voie rapide ; repli : rue locale.
function sitePointNear(router, x, z, maxD = 300) {
  if (!router || !router.ready) return null;
  let best = null;
  router._nearSegments(x, z, Math.min(maxD, 150), (a) => {
    const e = router.ptEdge[a];
    if (router.eFlags[e] & (2 | 8)) return;              // caché, non routier
    const cls = router.eClass[e] || 4;
    if (cls <= 2 || cls >= 6) return;                     // autoroute, voie rapide, ferry
    const pr = router._project(a, x, z);
    if (!best || pr.d < best.d) best = { x: pr.px, z: pr.pz, d: pr.d, cls, edge: e };
  });
  return best || roadPointNear(router, x, z, maxD, true);
}

// Adresse de particulier : point d'une rue locale DANS la zone d'une ville du jeu (cercles c.pts [x, z, r] des villes de
// la carte, sinon 300 m autour du centre) : le bourg, jamais la campagne, un pont ou une voie rapide à côté. Distance à
// p dans [dmin, dmax] ; accept(pt) : filtre de l'appelant (écart avec les autres arrêts). null si aucune ville ne
// convient. Renvoie { x, z, city, edge, cls }.
function homeAddressPoint(router, places, p, dmin, dmax, rnd = Math.random, accept = () => true) {
  if (!router || !router.ready || !places) return null;
  const zones = [];
  for (const c of places.cities || []) {
    const pts = c.pts && c.pts.length ? c.pts : [[c.x, c.z, 300]];
    for (const z of pts) {
      const r = Math.min(Math.max(+z[2] || 300, 120), 600);
      const d = Math.hypot(z[0] - p.x, z[1] - p.z);
      if (d + r >= dmin && d - r <= dmax) zones.push({ x: z[0], z: z[1], r, city: names.cityShort(c.short || c.name) });
    }
  }
  for (let i = 0; i < 30 && zones.length; i++) {
    const zn = zones[Math.floor(rnd() * zones.length)];
    const a = rnd() * 2 * Math.PI, rr = Math.sqrt(rnd()) * zn.r * 0.85;
    const rp = roadPointNear(router, zn.x + Math.cos(a) * rr, zn.z + Math.sin(a) * rr, 80, true);
    if (!rp || Math.hypot(rp.x - zn.x, rp.z - zn.z) > zn.r) continue;
    const d = Math.hypot(rp.x - p.x, rp.z - p.z);
    if (d < dmin || d > dmax || !accept(rp)) continue;
    return { x: rp.x, z: rp.z, city: zn.city, edge: rp.edge, cls: rp.cls };
  }
  return null;
}
const hasTag = (q, t) => !!(q && q.tags && q.tags.includes(t));

// Poids de demande d'un lieu (heure du jeu h, événements) : carte de chaleur et tirage des prises en charge
function placeWeight(q, h, events) {
  let w = q.kind === 'centre' ? 3 : 1;
  if (h != null) {
    const day = h >= 7 && h < 20, night = h >= 21 || h < 5, rush = (h >= 7 && h < 9.5) || (h >= 17 && h < 19.5);
    if (rush && (hasTag(q, 'business') || hasTag(q, 'station'))) w *= 1.8;
    if (day && hasTag(q, 'shop')) w *= 1.4;
    if (night && (hasTag(q, 'night') || hasTag(q, 'venue'))) w *= 2.5;
    if (night && hasTag(q, 'business')) w *= 0.4;
    if (h >= 1 && h < 5) w *= 0.6;
  }
  for (const e of events || []) {
    if (e.id === 'venue' && e.x != null && Math.hypot(q.x - e.x, q.z - e.z) < 900) w *= 8;
    if (e.id === 'greve' && (hasTag(q, 'station') || q.kind === 'centre')) w *= 2;
  }
  return w;
}

// ------------------------------------------------------------------ classe
class Vtc {
  /**
   * @param {object} o
   * @param {object} [o.router]   Router (routes, points de route)
   * @param {object} [o.guidance] Guidance (guidage vers les arrêts ; source « vtc »)
   * @param {() => object[]} [o.places] lieux du monde actif (buildPlaces)
   * @param {() => (string|null)} [o.world] monde de carte actif (europe, idf...) ; null = pas encore vérifié (aucune demande)
   * @param {string} [o.file]     fichier de persistance (data/vtc.json) ; null = en mémoire
   * @param {(text: string, urgent?: boolean, voice?: {g: string, v: number}) => void} [o.say]  voix (PC) ;
   *        voice : voix du client (genre, numéro), absente pour la voix de l'appli
   * @param {(name: 'ring'|'door'|'done') => void} [o.sound]  son (PC)
   * @param {(view: object, why: string) => void} [o.onChange]  diffusion (WebSocket)
   * @param {() => number} [o.rnd] hasard ; [o.log] journal ; [o.cfg] réglages (CFG)
   */
  constructor(o = {}) {
    this.router = o.router || null;
    this.guidance = o.guidance || null;
    this.placesFn = o.places || (() => []);
    this.worldFn = o.world || null;
    this.world = null;         // monde de carte des lieux tirés (demande, course, réservations)
    this.file = o.file || null;
    this.say = o.say || (() => {});
    this.prefetch = o.prefetch || (() => {});
    this.sound = o.sound || (() => {});
    this.onChange = o.onChange || (() => {});
    this.rnd = o.rnd || Math.random;
    this.log = o.log || (() => {});
    this.cfg = { ...CFG, ...(o.cfg || {}), mix: { ...CFG.mix, ...((o.cfg && o.cfg.mix) || {}) } };
    this.migrated = false;
    this.data = this._load(o.now || Date.now());
    this.online = false;
    this.phase = 'offline';
    this.offer = null;
    this.ride = null;
    this.last = null;
    this.nextAt = 0;
    this.doneUntil = 0;
    this.goOffline = false;
    this.onBreak = false;
    this.seq = 0;
    this.ver = 0;
    this.lastIn = null;
    this.hazardKnown = true;
    this.lastBeat = 0;
    this.lastLimitAt = 0;
    this.graphLimit = 0;
    this.pendingReturn = null;
    this.fuelLast = null;      // dernier niveau de carburant lu (L)
    this.idle = { fuelL: 0, km: 0, lastPos: null, flushAt: 0, driveS: 0, onlineS: 0 };
    this.lastSaveAt = 0;
    this.bookingRoute = null;
    this.lastLine = null;      // dernière réplique de client (affichage)
  }

  // ---------------------------------------------------------------- persistance
  _load(now) {
    if (!this.file) { const d = K.emptyData(); K.ensureWeek(d, now); return d; }
    let j = null;
    try { j = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    const { data, migrated } = K.migrate(j, now);
    if (migrated) {
      // sauvegarde de l'ancien fichier, puis écriture de la version 2
      try { fs.copyFileSync(this.file, this.file.replace(/\.json$/, '') + '.v1.bak.json'); } catch {}
      this.migrated = true;
      this.log(`[VTC] data/vtc.json migré en version 2 : ${data.totals.rides} courses, ${data.career.xp} XP, ${Object.keys(data.career.badges).length} badge(s) (sauvegarde .v1.bak.json)`);
    }
    K.ensureWeek(data, now);
    // anciens noms bruts dans l'historique (ex. « galerieech Créteil ») : corrigés à l'affichage
    for (const h of Array.isArray(data.history) ? data.history : []) {
      if (h && typeof h.pickup === 'string') h.pickup = names.placeLabel(h.pickup);
      if (h && typeof h.dest === 'string') h.dest = names.placeLabel(h.dest);
    }
    this.data = data;
    if (migrated) this._save();
    return data;
  }
  _save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
      fs.renameSync(tmp, this.file);
      this.lastSaveAt = Date.now();
    } catch (e) { this.log(`[VTC] enregistrement impossible : ${e.message}`); }
  }

  _changed(why) {
    this.ver++;
    try { this.onChange(this.view(this._now || Date.now()), why); } catch (e) { this.log(`[VTC] diffusion : ${e.message}`); }
  }
  get settings() { return this.data.settings; }

  // Voix : appli (sans voice) ou client (voix du client)
  _sayApp(text, urgent) { this.say(text, !!urgent); }
  _sayClient(c, text, urgent) {
    if (!c || !text) return;
    this.lastLine = { who: c.name, text, at: this._now || Date.now() };
    this.say(text, !!urgent, { g: c.gender, v: c.voice, p: c.profile && c.profile.id });
  }
  // Répliques de montée et de descente choisies dès l'acceptation et pré-générées (pas d'attente à la portière)
  _prepLines(c, r) {
    const L = P.LINES[c.profile.id] || P.LINES.classique;
    c.boardLine = this._fill(pick(L.board, this.rnd), c, r);
    c.exitLines = { good: pick(L.good, this.rnd), ok: pick(L.ok, this.rnd), bad: pick(L.bad, this.rnd) };
    const v = { g: c.gender, v: c.voice, p: c.profile.id };
    for (const t of [c.boardLine, c.exitLines.good, c.exitLines.ok, c.exitLines.bad]) this.prefetch(t, v);
  }
  _fill(text, c, r) {
    const d = c && c.dest ? c.dest.name : '';
    const via = r && r.via ? r.via.name : '';
    return String(text).replace(/\{dest\}/g, d).replace(/\{via\}/g, via).replace(/\{name\}/g, c ? c.name : '');
  }

  // ---------------------------------------------------------------- actions (API)
  setOnline(on, now = Date.now()) {
    this._now = now;
    on = !!on;
    if (on) {
      this.goOffline = false;
      if (this.online) return { ok: true };
      this.online = true;
      this.onBreak = false;
      if (this.phase === 'offline') { this.phase = 'idle'; this._scheduleNext(now, true); }
      this.log('[VTC] en ligne');
      this._changed('online');
      return { ok: true };
    }
    if (this.phase === 'pickup' || this.phase === 'ride') {
      this.goOffline = true;   // hors ligne après la course en cours
      this._changed('online');
      return { ok: true, afterRide: true };
    }
    if (this.phase === 'request') this._dropOffer('declined', now, true);
    this.online = false;
    this.phase = 'offline';
    this.offer = null;
    this.onBreak = false;
    this._flushIdle(now, true);
    this.log('[VTC] hors ligne');
    this._changed('online');
    return { ok: true };
  }

  // Pause (en ligne, sans demande) : POST /api/vtc/pause
  setBreak(on, now = Date.now()) {
    this._now = now;
    if (!this.online) return { ok: false, error: 'hors ligne' };
    this.onBreak = !!on;
    if (this.onBreak && this.phase === 'request') this._dropOffer('declined', now, true);
    if (!this.onBreak) this._scheduleNext(now, true);
    this._sayApp(this.onBreak ? 'Pause : aucune demande pendant la pause.' : 'Fin de la pause : les demandes reprennent.');
    this._changed('break');
    return { ok: true };
  }

  // Réglages (Gains) : prix du litre, commission, frais, seuils de pause, catégories acceptées
  setSettings(body, now = Date.now()) {
    this._now = now;
    if (!body || typeof body !== 'object') return { ok: false, error: 'réglages attendus' };
    const s = { ...this.data.settings };
    for (const k of ['fuelPrice', 'commissionPct', 'feePerKm', 'fuelDefaultL100', 'pauseAdviseH', 'pauseForceH', 'pauseMinMin']) if (body[k] != null) s[k] = body[k];
    if (body.cats && typeof body.cats === 'object') s.cats = { ...s.cats, ...body.cats };
    this.data.settings = K.cleanSettings(s);
    this._save();
    this._changed('settings');
    return { ok: true, settings: this.data.settings };
  }

  accept(id, now = Date.now()) {
    this._now = now;
    // Touche « Accepter » (téléphone en cabine) hors ligne : passe en ligne, sans tablette.
    if (!this.online && (id == null || id === '')) { this.setOnline(true, now); return { ok: true, online: true }; }
    if (this.phase !== 'request' || !this.offer) return { ok: false, error: 'aucune demande en attente' };
    if (id != null && id !== '' && String(id) !== String(this.offer.id)) return { ok: false, error: 'demande expirée' };
    const o = this.offer;
    this.offer = null;
    if (o.kind !== 'return') this.data.totals.accepted++;
    if (o.kind === 'booking') {
      // réservation : mise de côté jusqu'à l'heure du départ
      this.data.bookings.push({ ...o, state: 'pending', acceptedAt: now });
      this.phase = this.online ? 'idle' : 'offline';
      this._scheduleNext(now);
      this._sayApp(`Réservation confirmée : ${o.clients[0].name}, à ${hourVoice(o.booking.at)}, ${o.stops[0].pt.name}.`, true);
      this.log(`[VTC] réservation ${o.id} acceptée : ${o.clients[0].name} à ${hhmm(o.booking.at)} (jeu), ${o.stops[0].pt.name}`);
      this._save();
      this._changed('accept');
      return { ok: true, id: o.id, booking: true };
    }
    this._startRide(o, now);
    this._save();
    this._changed('accept');
    return { ok: true, id: o.id };
  }

  _startRide(o, now) {
    const clients = o.clients.map((c) => ({ ...c, aboard: false, done: false, ev: newEv(), drivenM: 0, boardedAt: 0, droppedAt: 0, lines: 0, ctx: {}, jamS: 0 }));
    this.ride = {
      id: o.id, kind: o.kind, category: o.category, surge: o.surge, event: o.event || '', est: o.price, via: o.via || null, world: o.world || null,
      clients, stops: o.stops.map((s) => ({ ...s, done: false })), si: 0, booking: o.booking || null, plan: o.plan || null, lost: o.lost || null,
      approachS: o.approachS, approachM: o.approachM, tripM: o.tripM, tripS: o.tripS,
      acceptedAt: now, near: false, stopSince: 0, hazSince: 0, hint: '', arrivedAt: 0, arrivedGt: 0,
      ev: newEv(), drivenM: 0, lastPos: null, overSince: 0, overArmed: true, vHist: [], lastG: 0, wear0: null, lastCrash: 0, maxOverKmh: 0,
      fuelL: 0, incident: null, incidents: [], jam: { since: 0, lastAt: 0, count: 0, totalS: 0 }, lastLineAt: 0, punctual: null,
    };
    this.phase = 'pickup';
    for (const c of clients) if (o.kind !== 'return') this._prepLines(c, this.ride);
    const c0 = clients[0], first = this.ride.stops[0];
    if (o.kind === 'return') this._sayApp(`Direction ${first.pt.name}, pour rendre ${o.lost.item} à ${c0.name}.`, true);
    else if (o.kind === 'booking') this._sayApp(`C'est l'heure : direction ${first.pt.name}, pour la réservation de ${c0.name} à ${hourVoice(o.booking.at)}.`, true);
    else this._sayApp(`Course acceptée. Direction ${first.pt.name}, pour prendre ${c0.name}.`, true);
    this._guideNext();
    this.log(`[VTC] course ${o.id} (${o.kind}, ${o.category.label}) : ${clients.map((c) => `${c.name} [${c.profile.id}]`).join(' + ')}, ${o.stops.map((s) => `${s.type}:${s.pt.name}`).join(' > ')} (${euros(o.price)})`);
  }

  decline(id, now = Date.now()) {
    this._now = now;
    if (this.phase !== 'request' || !this.offer) return { ok: false, error: 'aucune demande en attente' };
    if (id != null && id !== '' && String(id) !== String(this.offer.id)) return { ok: false, error: 'demande expirée' };
    this._dropOffer('declined', now);
    return { ok: true };
  }

  // Annulation par le chauffeur (pendant l'approche ou la course) : rien n'est payé
  cancel(now = Date.now()) {
    this._now = now;
    if (!this.ride) return { ok: false, error: 'aucune course en cours' };
    this._finish(now, 'driver');
    return { ok: true };
  }
  // Annule une réservation à venir (le client est prévenu, pas de frais)
  cancelBooking(id, now = Date.now()) {
    this._now = now;
    const i = this.data.bookings.findIndex((b) => !id || b.id === id);
    if (i < 0) return { ok: false, error: 'aucune réservation' };
    const b = this.data.bookings.splice(i, 1)[0];
    this.data.totals.cancelled++;
    this._sayApp(`Réservation de ${b.clients[0].name} annulée.`);
    this._save();
    this._changed('booking');
    return { ok: true };
  }

  // Demande immédiate (outil de test, bouton de démo) ; opts : { kind, profile, category, incident }
  forceRequest(st, now = Date.now(), opts = {}) {
    this._now = now;
    if (st && st.pos) this.lastIn = st;
    if (!this.online) this.setOnline(true, now);
    if (this.phase !== 'idle' && this.phase !== 'done') return { ok: false, error: `phase ${this.phase}` };
    this._why = {};
    const o = this._makeOffer(st || this.lastIn, now, opts || {});
    if (!o) return { ok: false, error: `aucune course possible ici (graphe routier ou position du camion)${Object.keys(this._why).length ? ` : ${Object.entries(this._why).map(([k, n]) => `${k} ×${n}`).join(', ')}` : ''}` };
    this._present(o, now);
    return { ok: true, offer: this.view(now).offer };
  }

  // Relance le guidage de la course en cours (après un arrêt du guidage par l'utilisateur)
  guide() {
    if (!this.ride) return { ok: false, error: 'aucune course en cours' };
    const r = this._guideNext();
    return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || 'guidage impossible' };
  }

  _guide(pt, name) {
    const g = this.guidance, st = this.lastIn;
    if (!g || !st || !st.pos) return null;
    try {
      const r = g.start({ x: pt.x, z: pt.z, name, source: 'vtc' }, st.pos);
      if (!r.ok) this.log(`[VTC] guidage impossible : ${r.error}`);
      return r;
    } catch (e) { this.log(`[VTC] guidage : ${e.message}`); return null; }
  }
  _guideNext() {
    const r = this.ride;
    if (!r) return null;
    const s = r.stops[r.si];
    if (!s) return null;
    const c = r.clients[s.c];
    const name = s.type === 'pickup' ? `Client : ${c.name}` : s.type === 'via' ? `Passage : ${s.pt.name}` : s.type === 'deliver' ? `Objet de ${c.name} : ${s.pt.name}` : s.pt.name;
    return this._guide(s.pt, name);
  }
  _unguide() {
    const g = this.guidance;
    if (g && g.active && g.dest && g.dest.source === 'vtc') g.stop();
  }

  _scheduleNext(now, first) {
    const [a, b] = this.cfg.requestDelayS;
    const dem = this._context(this.lastIn, now).demand || 1;
    const s = first ? Math.min(a, 6) + this.rnd() * Math.min(6, b - a) : (a + this.rnd() * (b - a)) / dem;
    this.nextAt = now + s * 1000;
  }

  _dropOffer(why, now, quiet) {
    if (!this.offer) return;
    if (this.offer.kind !== 'return') {
      if (why === 'declined') this.data.totals.declined++;
      else this.data.totals.expired++;
    }
    this.log(`[VTC] demande ${this.offer.id} ${why === 'declined' ? 'refusée' : 'expirée'}`);
    this.offer = null;
    this.phase = this.online ? 'idle' : 'offline';
    this._scheduleNext(now);
    this._save();
    if (!quiet) this._changed(why);
  }

  // ---------------------------------------------------------------- contexte : heure du jeu, événements, demande
  // Événements dynamiques (heure du JEU) : sortie de concert / de match (soir), grève RER (certains jours, heures de
  // pointe), pluie (seulement si la télémétrie donne la météo : jamais inventée). Demande : multiplie la fréquence
  // des demandes ; k : majoration.
  _context(st, now) {
    const gt = st && st.gameTime > 0 ? st.gameTime : null;
    const h = gameHour(gt);
    const events = [];
    const time = surgeAt(gt);
    let demand = 1;
    if (h != null) {
      if (time.label === 'Heure de pointe') demand *= 1.3;
      if (h >= 1 && h < 5) demand *= 0.7;
      const day = Math.floor(gt / 1440);
      // sortie d'événement : 22 h 30 – 0 h 30 (jeu), dans une salle / un stade de la carte, tiré pour la soirée
      if (h >= 22.5 || h < 0.5) {
        const evDay = h < 0.5 ? day - 1 : day;
        const pos = st && st.pos;
        const venues = (this.placesFn() || []).filter((q) => hasTag(q, 'venue') && (!pos || Math.hypot(q.x - pos.x, q.z - pos.z) < 15000));
        if (venues.length) {
          venues.sort((a, b) => (a.name < b.name ? -1 : 1));
          const v = venues[hashStr(`venue${evDay}`) % venues.length];
          const lbl = /stade|arena/i.test(v.name) ? 'Sortie de match' : /hippodrome/i.test(v.name) ? 'Sortie de l’hippodrome' : 'Sortie de concert';
          const end = h < 0.5 ? (evDay + 1) * 1440 + 30 : (evDay + 1) * 1440 + 30;
          events.push({ id: 'venue', label: lbl, detail: v.name, place: v.name, x: v.x, z: v.z, k: 1.3, demand: 1.6, until: end });
          demand *= 1.6;
        }
      }
      // grève RER : un jour sur cinq (tirage fixé par le jour du jeu), 6 h – 10 h et 16 h – 20 h
      if (hashStr(`greve${day}`) % 5 === 2 && ((h >= 6 && h < 10) || (h >= 16 && h < 20))) {
        events.push({ id: 'greve', label: 'Grève RER', detail: 'Demande en hausse, majoration', k: 1.15, demand: 1.5, until: day * 1440 + (h < 12 ? 600 : 1200) });
        demand *= 1.5;
      }
    }
    // pluie : seulement si la télémétrie la donne (champ rain, 0 à 1) ; le plugin actuel ne la transmet pas
    if (st && Number.isFinite(st.rain) && st.rain > 0.2) { events.push({ id: 'pluie', label: 'Pluie', detail: 'Demande en hausse', k: 1.15, demand: 1.3 }); demand *= 1.3; }
    return { gt, h, events, time, demand };
  }
  // Majoration d'une prise en charge : heure (pointe, nuit) × événements (plafonnée à × 1,8)
  _surgeFor(ctx, pickup) {
    let k = ctx.time.k;
    const labels = ctx.time.label ? [ctx.time.label] : [];
    let event = '';
    for (const e of ctx.events) {
      if (e.id === 'venue' && pickup && Math.hypot(pickup.x - e.x, pickup.z - e.z) > 1200) continue;
      k *= e.k; labels.push(e.label); event = event || e.label;
    }
    return { surge: { k: round2(Math.min(1.8, k)), label: labels.join(' · ') }, event };
  }

  // Carte de chaleur de la demande autour du camion (cases de cell m) : { cell, cells: [[x, z, w 0..1]], events }
  heat(st = this.lastIn, now = Date.now(), cell = 900, radius = 14000) {
    const pos = st && st.pos;
    const ctx = this._context(st, now);
    const out = { cell, cells: [], events: ctx.events.map((e) => ({ id: e.id, label: e.label, detail: e.detail || '', x: e.x, z: e.z })), truck: pos ? { x: pos.x, z: pos.z } : null, gameTime: ctx.gt };
    if (!pos) return out;
    const grid = new Map();
    for (const q of this.placesFn() || []) {
      if (Math.abs(q.x - pos.x) > radius || Math.abs(q.z - pos.z) > radius) continue;
      const w = placeWeight(q, ctx.h, ctx.events);
      const key = `${Math.floor(q.x / cell)}|${Math.floor(q.z / cell)}`;
      grid.set(key, (grid.get(key) || 0) + w);
    }
    let max = 0;
    for (const w of grid.values()) max = Math.max(max, w);
    for (const [key, w] of grid) {
      const [cx, cz] = key.split('|').map(Number);
      out.cells.push([cx * cell, cz * cell, round2(w / (max || 1))]);
    }
    out.cells.sort((a, b) => b[2] - a[2]);
    out.cells = out.cells.slice(0, 260);
    return out;
  }

  // ---------------------------------------------------------------- offres
  _client(profileId, now) {
    const prof = P.PROFILES[profileId] || P.PROFILES.classique;
    const g = this.rnd() < 0.5 ? 'f' : 'm';
    const list = profileId === 'senior' ? P.SENIOR_NAMES[g] : P.NAMES[g];
    const n = pick(list, this.rnd);
    const ini = String.fromCharCode(65 + Math.floor(this.rnd() * 26));
    const lo = profileId === 'business' ? 4.6 : 4.2;
    const c = { name: n, full: `${n} ${ini}.`, rating: round1(lo + this.rnd() * (5 - lo)), gender: g, voice: Math.floor(this.rnd() * 1000), profile: { id: prof.id, label: prof.label } };
    if (profileId === 'famille') c.party = 3 + Math.floor(this.rnd() * 3);
    return c;
  }
  _pickProfile(cat, h, kind) {
    const ids = Object.keys(P.PROFILES).filter((id) => {
      const p = P.PROFILES[id];
      if (p.hours && h != null && !p.hours(h)) return false;
      if (id === 'soiree' && h == null) return false;
      if (kind === 'shared' && !['classique', 'etudiant', 'soiree', 'presse', 'senior'].includes(id)) return false;
      if (kind === 'long' && !['classique', 'business', 'touriste', 'famille', 'presse'].includes(id)) return false;
      if (kind === 'booking' && id === 'soiree') return false;
      return true;
    });
    let night = h != null && (h >= 21 || h < 5);
    return pickW(ids, (id) => (P.PROFILES[id].cats[cat] || 0) * (night && id === 'soiree' ? 2 : 1), this.rnd) || 'classique';
  }
  _pickCategory(kind) {
    const cats = K.categoriesView(this.data).filter((c) => c.active);
    if (!cats.length) return P.CATEGORIES[0];
    if (kind === 'shared') return cats.find((c) => c.id === 'standard') ? P.CATEGORIES[0] : null;
    // les catégories supérieures sont proposées plus souvent une fois débloquées (meilleurs tarifs)
    const c = pickW(cats, (k) => ({ standard: 3, confort: 2.4, van: 1.6, premium: 1.6 }[k.id] || 1), this.rnd);
    return P.CATEGORIES.find((k) => k.id === c.id);
  }
  // Affinité d'un lieu pour un profil (prise en charge ou destination)
  _affinity(q, prof, role, h) {
    let w = 1;
    const night = h != null && (h >= 21 || h < 5);
    if (prof === 'business') w *= hasTag(q, 'business') || hasTag(q, 'airport') ? 5 : hasTag(q, 'station') ? 2 : q.kind === 'centre' ? 1 : 0.3;
    if (prof === 'soiree') w *= role === 'pickup' ? (hasTag(q, 'night') || hasTag(q, 'venue') ? 6 : q.kind === 'centre' ? 2 : 0.4) : q.kind === 'adresse' ? 3 : 1;
    if (prof === 'famille') w *= hasTag(q, 'shop') || hasTag(q, 'landmark') ? 3 : q.kind === 'centre' ? 1.5 : 0.6;
    if (prof === 'senior') w *= hasTag(q, 'shop') || /h[ôo]pital|pharmacie|march[ée]/i.test(q.name) ? 3 : q.kind === 'centre' ? 2 : 0.7;
    if (prof === 'touriste') w *= hasTag(q, 'landmark') || hasTag(q, 'station') ? 3 : q.kind === 'centre' ? 2 : 0.6;
    if (prof === 'etudiant') w *= q.kind === 'centre' || hasTag(q, 'station') ? 2 : 1;
    if (night && hasTag(q, 'business') && prof !== 'business') w *= 0.4;
    return w;
  }
  // Lieu au hasard dans l'anneau [dmin, dmax] autour de p : lieu réel (75 %, pondéré par la demande et le profil) ou
  // adresse au hasard
  _place(p, dmin, dmax, avoid, o = {}) {
    const router = this.router;
    const places = this.placesFn() || [];
    let ring = places.filter((q) => { const d = hyp(q, p); return d >= dmin && d <= dmax && (!avoid || hyp(q, avoid) > 400); });
    if (o.only) ring = ring.filter(o.only);
    const wf = (q) => (o.ctx && o.role === 'pickup' ? placeWeight(q, o.ctx.h, o.ctx.events) : 1) * (o.prof ? this._affinity(q, o.prof, o.role, o.ctx && o.ctx.h) : 1);
    const tryReal = ring.length && (o.only || this.rnd() < (o.prof === 'soiree' && o.role === 'dest' ? 0.4 : 0.75));
    for (let i = 0; i < 6; i++) {
      if (tryReal || i >= 3 || !router || o.only) {
        if (!ring.length) break;
        const q = pickW(ring, wf, this.rnd) || ring[0];
        // rue locale de préférence (pas l'autoroute ni la voie rapide qui longe le lieu), sinon la route la plus proche
        const rp = roadPointNear(router, q.x, q.z, 500, true) || roadPointNear(router, q.x, q.z, 500);
        if (rp) return { name: q.name, kind: q.kind, x: round1(rp.x), z: round1(rp.z), city: q.city || '', tags: q.tags || [] };
      } else {
        // adresse inventée : rue locale dans la zone d'une ville du jeu, jamais en rase campagne ni sur un pont
        const rp = homeAddressPoint(router, places, p, dmin, dmax, this.rnd, (q) => !avoid || hyp(q, avoid) >= 400);
        if (!rp) continue;
        const city = rp.city || (places.cityName && places.cityName(rp.x, rp.z)) || '';
        const num = 1 + Math.floor(this.rnd() * 120);
        const street = pick(STREETS, this.rnd);
        return { name: `${num} ${street}${city ? ', ' + city : ''}`, kind: 'adresse', x: round1(rp.x), z: round1(rp.z), city, tags: [] };
      }
    }
    return null;
  }
  _route(a, b) {
    try { const r = this.router.route({ x: a.x, z: a.z, hd: a.hd, y: a.y }, { x: b.x, z: b.z }); return r && r.ok ? r : null; } catch { return null; }
  }
  _timeScale(st) { return st && st.timeScale > 0 ? st.timeScale : this.cfg.defaultTimeScale; }

  // Choix du type de course
  _pickKind(st, ctx, opts) {
    if (opts.kind) return opts.kind;
    const m = this.cfg.mix, x = this.rnd();
    const pending = this.data.bookings.length > 0;
    if (x < m.booking && ctx.gt && !pending) return 'booking';
    if (x < m.booking + m.long) return 'long';
    if (x < m.booking + m.long + m.shared) return 'shared';
    return 'normal';
  }

  _makeOffer(st, now, opts = {}) {
    const router = this.router;
    if (!router || !router.ready || !st || !st.pos || (!st.pos.x && !st.pos.z)) return null;
    const pos = st.pos;
    const ctx = this._context(st, now);
    for (let i = 0; i < 10; i++) {
      let kind = this._pickKind(st, ctx, opts);
      if (kind === 'booking' && !ctx.gt) kind = 'normal';
      const cat = opts.category ? P.CATEGORIES.find((c) => c.id === opts.category) || P.CATEGORIES[0] : this._pickCategory(kind);
      if (!cat) { if (opts.kind) return null; continue; }
      const o = kind === 'shared' ? this._offerShared(st, now, ctx, cat, opts) : this._offerSingle(st, now, ctx, cat, kind, opts);
      if (o) return o;
      if (i >= 5 && !opts.kind) opts = { ...opts, kind: 'normal' };
    }
    return null;
  }

  _no(why) { this._why = this._why || {}; this._why[why] = (this._why[why] || 0) + 1; return null; }
  _offerSingle(st, now, ctx, cat, kind, opts) {
    const pos = st.pos;
    const [a0, a1] = kind === 'booking' ? [500, 4500] : this.cfg.approachM;
    const [t0, t1] = kind === 'long' ? this.cfg.longTripM : this.cfg.tripM;
    let profile = opts.profile || this._pickProfile(cat.id, ctx.h, kind);
    const pickup = this._place(pos, a0, a1, null, { ctx, role: 'pickup', prof: profile });
    if (!pickup) return this._no('prise en charge');
    let dest;
    if (kind === 'long') {
      // aéroport, gare ou autre ville : lieux étiquetés de préférence
      dest = this._place(pickup, t0, t1, pickup, { only: (q) => hasTag(q, 'airport') || hasTag(q, 'station') || q.kind === 'centre' || hasTag(q, 'landmark'), prof: profile, role: 'dest', ctx })
        || this._place(pickup, t0, t1, pickup, { prof: profile, role: 'dest', ctx });
    } else dest = this._place(pickup, t0, t1, pickup, { prof: profile, role: 'dest', ctx });
    if (!dest || dest.name === pickup.name) return this._no('destination');
    // touriste : un lieu remarquable en chemin (détour de 60 % au plus)
    let via = null;
    if (profile === 'touriste') {
      const direct = hyp(pickup, dest);
      const cands = (this.placesFn() || []).filter((q) => hasTag(q, 'landmark') && q.name !== pickup.name && q.name !== dest.name
        && hyp(q, pickup) > 300 && hyp(q, dest) > 300 && hyp(q, pickup) + hyp(q, dest) < direct * 1.6 + 800);
      if (cands.length) {
        const q = pick(cands, this.rnd);
        const rp = roadPointNear(this.router, q.x, q.z, 400);
        if (rp) via = { name: q.name, kind: q.kind, x: round1(rp.x), z: round1(rp.z), city: q.city || '', tags: q.tags || [] };
      }
      if (!via) { if (opts.profile === 'touriste') return this._no('lieu remarquable'); profile = 'classique'; }
    }
    const ap = this._route(pos, pickup);
    if (!ap) return this._no('itinéraire d’approche');
    const legs = via ? [this._route(pickup, via), this._route(via, dest)] : [this._route(pickup, dest)];
    if (legs.some((l) => !l)) return this._no('itinéraire de course');
    const tripM = legs.reduce((s, l) => s + l.length, 0), tripS = legs.reduce((s, l) => s + l.timeS, 0);
    const maxTrip = kind === 'long' ? this.cfg.longMaxRouteM : this.cfg.tripMaxRouteM * (via ? 1.4 : 1);
    if (tripM < (kind === 'long' ? 9000 : 800) || tripM > maxTrip) return this._no(`longueur ${Math.round(tripM)} m`);
    if (kind !== 'booking' && ap.length > this.cfg.approachMaxRouteM) return this._no('approche trop longue');
    if (kind === 'booking' && ap.length > 12000) return this._no('approche trop longue');
    const { surge, event } = this._surgeFor(ctx, pickup);
    const client = this._client(profile, now);
    const price = fareOf(tripM, tripS, surge.k, cat.k).total;
    client.pickup = pickup; client.dest = dest; client.tripM = Math.round(tripM); client.tripS = Math.round(tripS); client.price = price;
    const stops = [{ type: 'pickup', c: 0, pt: pickup }];
    if (via) stops.push({ type: 'via', c: 0, pt: via });
    stops.push({ type: 'drop', c: 0, pt: dest });
    const o = this._offerBase(now, kind, cat, [client], stops, ap, tripM, tripS, price, surge, event);
    o.via = via;
    if (kind === 'booking') {
      const lead = this.cfg.bookingLeadS[0] + this.rnd() * (this.cfg.bookingLeadS[1] - this.cfg.bookingLeadS[0]);
      const at = Math.round((ctx.gt + (lead * this._timeScale(st)) / 60) / 5) * 5;
      o.booking = { at, label: hhmm(at) };
    }
    this._planIncident(o, opts);
    return o;
  }

  // Course partagée : 2 clients, 2 prises en charge puis 2 déposes (ordre : la dépose la plus proche d'abord)
  _offerShared(st, now, ctx, cat, opts) {
    const pos = st.pos;
    const [a0, a1] = this.cfg.approachM;
    const p1 = this._place(pos, a0, a1, null, { ctx, role: 'pickup' });
    if (!p1) return null;
    const p2 = this._place(p1, 400, 2500, p1, { ctx, role: 'pickup' });
    if (!p2 || p2.name === p1.name) return null;
    const d1 = this._place(p1, 2500, 8000, p2, { role: 'dest' });
    const d2 = this._place(p2, 2500, 8000, p1, { role: 'dest' });
    if (!d1 || !d2 || d1.name === d2.name || hyp(d1, d2) < 400) return null;
    const ap = this._route(pos, p1);
    const l12 = this._route(p1, p2);
    if (!ap || !l12 || ap.length > this.cfg.approachMaxRouteM) return null;
    // ordre des déposes : la plus proche de la 2e prise en charge d'abord
    const a = this._route(p2, d1), b = this._route(p2, d2);
    if (!a || !b) return null;
    const firstIs1 = a.length <= b.length;
    const dA = firstIs1 ? d1 : d2, dB = firstIs1 ? d2 : d1;
    const lA = firstIs1 ? a : b, lAB = this._route(dA, dB);
    if (!lAB) return null;
    const total = l12.length + lA.length + lAB.length;
    if (total > this.cfg.tripMaxRouteM * 1.6) return null;
    const { surge, event } = this._surgeFor(ctx, p1);
    const prof1 = opts.profile || this._pickProfile('standard', ctx.h, 'shared'), prof2 = this._pickProfile('standard', ctx.h, 'shared');
    const c1 = this._client(prof1, now), c2 = this._client(prof2, now);
    // trajet de chaque client à bord (estimation, ordre des arrêts compris)
    const t1M = l12.length + lA.length + (firstIs1 ? 0 : lAB.length), t1S = l12.timeS + lA.timeS + (firstIs1 ? 0 : lAB.timeS);
    const t2M = lA.length + (firstIs1 ? lAB.length : 0), t2S = lA.timeS + (firstIs1 ? lAB.timeS : 0);
    const k = this.cfg.shareK;
    Object.assign(c1, { pickup: p1, dest: d1, tripM: Math.round(t1M), tripS: Math.round(t1S), price: round1(fareOf(t1M, t1S, surge.k, cat.k).total * k) });
    Object.assign(c2, { pickup: p2, dest: d2, tripM: Math.round(t2M), tripS: Math.round(t2S), price: round1(fareOf(t2M, t2S, surge.k, cat.k).total * k) });
    const stops = [{ type: 'pickup', c: 0, pt: p1 }, { type: 'pickup', c: 1, pt: p2 }, { type: 'drop', c: firstIs1 ? 0 : 1, pt: dA }, { type: 'drop', c: firstIs1 ? 1 : 0, pt: dB }];
    return this._offerBase(now, 'shared', cat, [c1, c2], stops, ap, total, l12.timeS + lA.timeS + lAB.timeS, round1(c1.price + c2.price), surge, event);
  }

  _offerBase(now, kind, cat, clients, stops, ap, tripM, tripS, price, surge, event) {
    return {
      id: `${dayKey(now).replace(/-/g, '')}-${String(++this.seq).padStart(3, '0')}${Math.floor(this.rnd() * 900 + 100)}`,
      kind, category: { id: cat.id, label: cat.label, k: cat.k }, clients, stops,
      approachM: Math.round(ap.length), approachS: Math.round(ap.timeS), tripM: Math.round(tripM), tripS: Math.round(tripS),
      price, surge, event: event || '', at: now, expiresAt: now + this.cfg.offerTtlS * 1000, plan: null,
    };
  }

  // Incident prévu (caché au chauffeur) : malade, changement de destination, client absent, objet oublié
  _planIncident(o, opts) {
    let type = opts.incident || null;
    if (!type && o.kind !== 'return' && this.rnd() < this.cfg.mix.incident) type = pick(['sick', 'reroute', 'noshow', 'lost'], this.rnd);
    if (!type || type === 'none') return;
    if (type === 'reroute' && o.via) type = 'sick';
    if (type === 'noshow' && o.kind === 'booking') type = 'lost';
    o.plan = { type, at: 0.3 + this.rnd() * 0.35, arrive: type === 'noshow' && (opts.noshowArrive != null ? opts.noshowArrive : this.rnd() < this.cfg.noShowArrive), arriveF: 0.25 + this.rnd() * 0.6 };
  }

  _present(o, now) {
    if (this.world) o.world = this.world;
    this.offer = o;
    this.phase = 'request';
    this.sound('ring');
    const c = o.clients[0], s0 = o.stops[0].pt;
    let t;
    if (o.kind === 'return') t = `${c.name} a oublié ${o.lost.item} dans la voiture. Lui rapporter à ${s0.name} ? ${eurosVoice(o.price)}.`;
    else if (o.kind === 'booking') t = `Réservation pour ${hourVoice(o.booking.at)} : prise en charge ${s0.kind === 'adresse' ? 'au ' : 'à '}${s0.name}. ${eurosVoice(o.price)}.`;
    else if (o.kind === 'shared') t = `Course partagée : ${o.clients[0].name} et ${o.clients[1].name}, prise en charge à ${kmVoice(o.approachM)}. ${eurosVoice(o.price)}.`;
    else t = `${o.kind === 'long' ? 'Longue course' : 'Nouvelle course'}${o.category.id !== 'standard' ? ' ' + o.category.label : ''} : prise en charge ${s0.kind === 'adresse' ? 'au ' : 'à '}${s0.name}, à ${kmVoice(o.approachM)}. ${eurosVoice(o.price)}.`;
    this._sayApp(t, false);
    this.log(`[VTC] demande ${o.id} (${o.kind}, ${o.category.label}) : ${o.clients.map((x) => `${x.name} [${x.profile.id}] ★${x.rating}`).join(' + ')}, ${o.stops.map((s) => s.pt.name).join(' > ')} (approche ${o.approachM} m, course ${o.tripM} m), ${euros(o.price)}${o.surge.label ? ' · ' + o.surge.label : ''}${o.plan ? ' · incident prévu ' + o.plan.type : ''}`);
    this._changed('request');
  }

  // ---------------------------------------------------------------- boucle (~20 Hz)
  /**
   * @param {object} st  { mode, paused, pos:{x,y,z,hd}, speedKmh, limitKmh, hazard, hazardKnown, gameTime, timeScale,
   *                       wear:{cabin, chassis}, fuelL, fuelLkm, rain? }
   */
  tick(st, now = Date.now()) {
    this._now = now;
    if (st) { this.lastIn = st; this.hazardKnown = st.hazardKnown !== false; }
    const w = this.worldFn ? this.worldFn() : undefined;
    if (w) this._checkWorld(w, now);
    const worldOk = w !== null;  // monde pas encore vérifié : aucune demande (lieux peut-être d'une autre carte)
    this._service(st, now);
    this._fuel(st, now);
    this._bookingsTick(st, now);
    const ph = this.phase;
    if (ph === 'offline') return;
    if (ph === 'idle') {
      if (!worldOk) return;
      if (this.pendingReturn && st) { const o = this._makeReturn(st, now); this.pendingReturn = null; if (o) { this._present(o, now); return; } }
      if (this._startDueBooking(st, now)) return;
      if (now >= this.nextAt && !this.onBreak && this._serviceState() !== 'force') {
        const o = this._makeOffer(st, now);
        if (o && this._fitsBooking(o, st, now)) this._present(o, now);
        else this.nextAt = now + 5000;
      }
    } else if (ph === 'request') {
      if (now >= this.offer.expiresAt) { this._sayApp('Demande expirée.'); this._dropOffer('expired', now); }
    } else if (ph === 'pickup' || ph === 'ride') {
      if (st && !st.paused) this._drive(st, now);
    } else if (ph === 'done') {
      if (now >= this.doneUntil) {
        if (this.goOffline || !this.online) { this.online = false; this.phase = 'offline'; this.goOffline = false; }
        else { this.phase = 'idle'; this._scheduleNext(now); if (this.pendingReturn) this.nextAt = now; }
        this._changed('idle');
      }
    }
    if (this.phase !== 'offline' && this.phase !== 'idle' && now - this.lastBeat > 1000) { this.lastBeat = now; this._changed('tick'); }
    else if (this.phase === 'idle' && now - this.lastBeat > 10000) { this.lastBeat = now; this._changed('tick'); }
  }

  // ---------------------------------------------------------------- temps de service (temps réel)
  // Conduite = en ligne et > 5 km/h. Pause = 15 min (réglable) sans conduire : arrêté, jeu en pause, hors ligne ou
  // RoadDeck fermé. Pause conseillée après 2 h de conduite (rappel vocal toutes les 30 min), obligatoire après 4 h :
  // plus aucune demande avant une pause.
  _service(st, now) {
    const S = this.data.service, set = this.data.settings;
    const dt = S.lastAt ? (now - S.lastAt) / 1000 : 0;
    S.lastAt = now;
    if (dt < 0) return;
    const driving = this.online && st && !st.paused && Math.abs(st.speedKmh || 0) > 5;
    if (dt > 5) S.restS += dt;
    else if (driving) { S.driveS += dt; S.restS = 0; this.idle.driveS += dt; }
    else S.restS += dt;
    if (this.online && dt <= 5) { S.onlineS += dt; this.idle.onlineS += dt; }
    if (S.restS >= set.pauseMinMin * 60 && S.driveS > 0) {
      const wasForced = S.forced;
      S.driveS = 0; S.advisedAt = 0; S.forced = false;
      if (this.online && wasForced) this._sayApp('Pause effectuée : les demandes reprennent.');
      this._changed('service');
    }
    const st2 = this._serviceState();
    if (st2 === 'advise' && this.online && (!S.advisedAt || S.driveS - S.advisedAt >= 1800)) {
      S.advisedAt = S.driveS;
      const h = Math.floor(S.driveS / 3600), m = Math.round((S.driveS % 3600) / 60);
      this._sayApp(`Vous conduisez depuis ${h ? `${h} heure${h > 1 ? 's' : ''}` : ''}${m ? ` ${m} minutes` : ''}. Une pause de ${set.pauseMinMin} minutes est conseillée.`);
      this._changed('service');
    }
    if (st2 === 'force' && !S.forced) {
      S.forced = true;
      if (this.online) this._sayApp(`Temps de conduite maximal atteint. Plus de nouvelles demandes avant une pause de ${set.pauseMinMin} minutes.`, true);
      this._changed('service');
    }
  }
  _serviceState() {
    const S = this.data.service, set = this.data.settings;
    if (S.driveS >= set.pauseForceH * 3600) return 'force';
    if (S.driveS >= set.pauseAdviseH * 3600) return 'advise';
    return 'ok';
  }

  // ---------------------------------------------------------------- carburant (télémétrie)
  // Baisse du niveau (L) : attribuée à la course en cours, sinon au jour (trajets à vide en ligne). Hausse = plein,
  // ignorée. Sans niveau de carburant : consommation moyenne (fuelLkm) × distance, sinon fuelDefaultL100 (estimé).
  _fuel(st, now) {
    if (!st || !st.pos) return;
    const f = Number.isFinite(st.fuelL) && st.fuelL > 0 ? st.fuelL : null;
    let used = 0;
    if (f != null) {
      if (this.fuelLast != null) { const d = this.fuelLast - f; if (d > 0 && d < 2) used = d; }
      this.fuelLast = f;
    } else this.fuelLast = null;
    if (this.ride) { this.ride.fuelL += used; this.ride.fuelKnown = this.ride.fuelKnown || f != null; this.ride.fuelLkm = st.fuelLkm > 0 ? st.fuelLkm : this.ride.fuelLkm; return; }
    if (!this.online) { this.idle.lastPos = null; return; }
    // à vide, en ligne : distance et carburant comptés dans le jour
    const p = { x: st.pos.x, z: st.pos.z };
    if (this.idle.lastPos) { const d = hyp(p, this.idle.lastPos); if (d > 0.5 && d < 200) this.idle.km += d / 1000; }
    this.idle.lastPos = p;
    if (f != null) this.idle.fuelL += used;
    this.idle.lkm = st.fuelLkm > 0 ? st.fuelLkm : this.idle.lkm;
    this.idle.fuelKnown = f != null;
    if (now - this.idle.flushAt > 60000) this._flushIdle(now);
  }
  _flushIdle(now, force) {
    const I = this.idle, set = this.data.settings;
    I.flushAt = now;
    let fuelL = I.fuelL;
    if (!I.fuelKnown && I.km > 0) fuelL = I.km * (I.lkm > 0 ? I.lkm : set.fuelDefaultL100 / 100);
    const add = { km: 0, fuelL: round2(fuelL), fuelCost: round2(fuelL * set.fuelPrice), net: -round2(fuelL * set.fuelPrice) + -round2(I.km * set.feePerKm), fees: round2(I.km * set.feePerKm), driveS: I.driveS, onlineS: I.onlineS };
    if (add.fuelL || add.fees || add.driveS || add.onlineS) {
      K.dayAdd(this.data, dayKey(now), add);
      const T = this.data.totals;
      T.fuelL = round2(T.fuelL + add.fuelL); T.fuelCost = round2(T.fuelCost + add.fuelCost); T.fees = round2(T.fees + add.fees); T.net = round2(T.net + add.net);
    }
    I.fuelL = 0; I.km = 0; I.driveS = 0; I.onlineS = 0;
    if (force || now - this.lastSaveAt > 60000) this._save();
  }

  // ---------------------------------------------------------------- réservations (heure du jeu)
  _bookingRealLeftS(b, st) {
    if (!st || !(st.gameTime > 0)) return Infinity;
    return ((b.booking.at - st.gameTime) * 60) / this._timeScale(st);
  }
  _bookingsTick(st, now) {
    const B = this.data.bookings;
    if (!B.length || !st || !(st.gameTime > 0)) return;
    for (const b of B.slice()) {
      if (st.gameTime > b.booking.at + this.cfg.bookingLateMin[2] && !(this.ride && this.ride.id === b.id)) {
        B.splice(B.indexOf(b), 1);
        this.data.totals.cancelled++;
        const rec = { id: b.id, at: new Date(now).toISOString(), kind: 'booking', category: b.category.id, profile: b.clients[0].profile.id, client: b.clients[0].name, rating: b.clients[0].rating, pickup: b.stops[0].pt.name, dest: b.stops[b.stops.length - 1].pt.name, cancelled: 'client', fare: 0, tip: 0, bonus: 0, total: 0, net: 0, km: 0, stars: null, ev: newEv(), why: 'réservation manquée' };
        this.data.history.unshift(rec);
        this._sayApp(`Réservation manquée : ${b.clients[0].name} a annulé.`, true);
        this._save();
        this._changed('booking');
      }
    }
    // rappel pendant une course quand le départ approche
    const b = B[0];
    if (b && this.ride && !b.reminded && this._bookingRealLeftS(b, st) < 240) {
      b.reminded = true;
      this._sayApp(`Rappel : réservation de ${b.clients[0].name} à ${hourVoice(b.booking.at)}. Terminez la course en cours, puis direction ${b.stops[0].pt.name}.`);
    }
  }
  // Temps de trajet jusqu'à la réservation (recalculé toutes les 15 s)
  _bookingApproachS(b, st, now) {
    if (!this.bookingRoute || this.bookingRoute.id !== b.id || now - this.bookingRoute.at > 15000) {
      const r = st && st.pos ? this._route(st.pos, b.stops[0].pt) : null;
      this.bookingRoute = { id: b.id, at: now, s: r ? r.timeS : 600 };
    }
    return this.bookingRoute.s;
  }
  _startDueBooking(st, now) {
    const b = this.data.bookings[0];
    if (!b || !st || !st.pos) return false;
    const left = this._bookingRealLeftS(b, st);
    if (left > this._bookingApproachS(b, st, now) * 1.25 + 60) return false;
    this.data.bookings.shift();
    this._startRide(b, now);
    this._save();
    this._changed('booking');
    return true;
  }
  // Une demande n'est présentée que si elle laisse le temps d'aller à la réservation suivante
  _fitsBooking(o, st, now) {
    const b = this.data.bookings[0];
    if (!b || o.kind === 'booking') return !(o.kind === 'booking' && b);
    const left = this._bookingRealLeftS(b, st);
    const back = hyp(o.stops[o.stops.length - 1].pt, b.stops[0].pt) / 9;   // retour à vol d'oiseau, ~32 km/h
    return (o.approachS + o.tripS) * 1.3 + 90 + back < left;
  }

  // Objet oublié : course retour proposée après la dépose (le client est déjà reparti un peu plus loin)
  _makeReturn(st, now) {
    const pr = this.pendingReturn;
    const pos = st.pos;
    let pt = null, ap = null;
    for (let k = 0; k < 8 && !(pt && ap && ap.length <= 9000); k++) {
      pt = this._place(pr.from, k < 4 ? 1000 : 500, k < 4 ? 4000 : 2500, null, { role: 'dest' });
      ap = pt ? this._route(pos, pt) : null;
    }
    if (!pt || !ap || ap.length > 9000) { this.log('[VTC] course retour de l’objet impossible ici'); return null; }
    const c = { ...pr.client, pickup: pt, dest: pt, tripM: 0, tripS: 0 };
    const price = round1(Math.max(8, fareOf(ap.length, ap.timeS).total * 0.8));
    c.price = price;
    const cat = P.CATEGORIES.find((k) => k.id === pr.category) || P.CATEGORIES[0];
    const o = this._offerBase(now, 'return', cat, [c], [{ type: 'deliver', c: 0, pt }], ap, 0, 0, price, { k: 1, label: '' }, '');
    o.lost = { item: pr.item, from: pr.from.name };
    return o;
  }

  // ---------------------------------------------------------------- conduite
  // Arrêt au point : moins de 30 m, arrêté, feux de détresse (ou 5 s d'arrêt sans ce canal)
  _stopAt(st, pt, now, stop) {
    const r = this.ride;
    const d = hyp(st.pos, pt);
    const rad = this._stopRadius(pt);
    const near = d <= rad;
    const stopped = Math.abs(st.speedKmh || 0) < this.cfg.stopKmh;
    if (near && stopped) { if (!r.stopSince) r.stopSince = now; } else r.stopSince = 0;
    if (near && stopped && st.hazard) { if (!r.hazSince) r.hazSince = now; } else r.hazSince = 0;
    let hint = '';
    if (d <= 120) hint = !near ? 'approach' : !stopped ? 'stop' : this.hazardKnown && !st.hazard ? 'hazard' : 'wait';
    if (r.incident && r.incident.type === 'sick' && r.incident.state !== 'done') hint = 'sick';
    if (r.incident && r.incident.type === 'noshow' && r.incident.state === 'waiting') hint = 'noshow';
    if (r.early && hint === 'wait') hint = 'early';
    if (hint !== r.hint) { r.hint = hint; this._changed('hint'); }
    if (near && !r.near) {
      r.near = true;
      const c = r.clients[stop.c];
      const how = this.hazardKnown ? 'Arrêtez-vous et allumez les feux de détresse' : 'Arrêtez-vous';
      if (stop.type === 'pickup') this._sayApp(`Vous êtes arrivé. ${how} pour faire monter ${c.name}.`);
      else if (stop.type === 'drop') this._sayApp(`${r.clients.filter((x) => x.aboard).length > 1 ? `Arrêt de ${c.name}` : 'Destination atteinte'}. ${how} pour déposer ${c.name}.`);
      else if (stop.type === 'deliver') this._sayApp(`Vous êtes arrivé. ${how} pour rendre ${r.lost ? r.lost.item : 'l’objet'} à ${c.name}.`);
    }
    if (!near && r.near && d > rad * 3) r.near = false;
    if (this.hazardKnown) return !!(r.hazSince && now - r.hazSince >= this.cfg.hazardHoldS * 1000);
    return !!(r.stopSince && now - r.stopSince >= this.cfg.noHazardStopS * 1000);
  }

  _drive(st, now) {
    const r = this.ride;
    if (!st.pos || (!st.pos.x && !st.pos.z)) return;
    // distance parcourue (approche comprise) et à bord
    if (r.lastPos) {
      const d = hyp(st.pos, r.lastPos);
      if (d > 0.5 && d < 200) { r.drivenM += d; for (const c of r.clients) if (c.aboard) c.drivenM += d; }
      if (d > 0.5) r.lastPos = { x: st.pos.x, z: st.pos.z };
    } else r.lastPos = { x: st.pos.x, z: st.pos.z };
    const aboard = r.clients.some((c) => c.aboard);
    if (aboard) this._watch(st, now);
    this._jam(st, now);
    if (this._incidentTick(st, now)) return;
    if (!this.ride) return;
    if (aboard) this._lines(st, now);
    const stop = r.stops[r.si];
    if (!stop) return;
    // réservation : le client annule au-delà de 45 min (jeu) de retard
    if (r.booking && stop.type === 'pickup' && stop.c === 0 && st.gameTime > r.booking.at + this.cfg.bookingLateMin[2]) {
      this._sayApp(`${r.clients[0].name} a annulé la réservation : retard trop important.`, true);
      this._finish(now, 'client');
      return;
    }
    // retard d'approche (premier client, hors réservation) et abandon du client
    if (stop.type === 'pickup' && r.si === 0 && !r.booking && r.kind !== 'return') {
      const waited = (now - r.acceptedAt) / 1000 - r.jam.totalS;
      const est = Math.max(60, r.approachS);
      const late = waited > est * 2.5 + 120 ? 2 : waited > est * 1.5 + 60 ? 1 : 0;
      if (late !== r.ev.late && !(r.incident && r.incident.type === 'noshow')) { r.ev.late = late; r.clients[0].ev.late = late; this._changed('late'); }
      if (waited > Math.max(this.cfg.clientGiveUpS, est * 3) && !(r.incident && r.incident.type === 'noshow')) {
        this._sayApp(`${r.clients[0].name} a annulé la course : attente trop longue.`, true);
        this._finish(now, 'client');
        return;
      }
    }
    if (stop.type === 'via') {
      if (hyp(st.pos, stop.pt) <= this.cfg.viaRadiusM) {
        stop.done = true;
        const c = r.clients[stop.c];
        c.via = true;
        this._sayClient(c, pick(P.LINES.touriste.mid.via, this.rnd));
        r.lastLineAt = now; c.lines++;
        this._next(now);
      }
      return;
    }
    if (this._stopAt(st, stop.pt, now, stop)) {
      if (stop.type === 'pickup') this._pickup(st, now, stop);
      else if (stop.type === 'drop') this._dropClient(st, now, stop);
      else if (stop.type === 'deliver') this._deliver(st, now, stop);
    }
  }

  // Arrêt suivant (ou fin de course)
  _next(now) {
    const r = this.ride;
    r.si++;
    r.near = false; r.stopSince = 0; r.hazSince = 0; r.hint = ''; r.early = false;
    this.phase = r.clients.some((c) => c.aboard) ? 'ride' : 'pickup';
    if (r.si >= r.stops.length) return false;
    this._guideNext();
    this._changed('stop');
    return true;
  }

  _pickup(st, now, stop) {
    const r = this.ride;
    const c = r.clients[stop.c];
    if (!r.arrivedAt) { r.arrivedAt = now; r.arrivedGt = st.gameTime > 0 ? st.gameTime : 0; }
    // réservation : le client est prêt 5 min (jeu) avant l'heure
    if (r.booking && st.gameTime > 0 && st.gameTime < r.booking.at - this.cfg.bookingReadyMin) {
      if (!r.early) { r.early = true; r.hint = 'early'; this._sayApp(`En avance : ${c.name} sera là pour ${hourVoice(r.booking.at)}. Patientez.`); this._changed('hint'); }
      return;
    }
    // client absent (incident) : attente de 3 min au plus
    if (r.plan && r.plan.type === 'noshow' && stop.c === 0 && !r.incident) {
      const wait = this.cfg.noShowWaitS;
      r.incident = { type: 'noshow', state: 'waiting', since: now, until: now + wait * 1000, arriveAt: r.plan.arrive ? now + wait * r.plan.arriveF * 1000 : 0 };
      r.incidents.push('noshow');
      this._sayApp(`${c.name} ne répond pas. Patientez : au bout de ${Math.round(wait / 60)} minutes, la course sera annulée et les frais d'annulation payés.`, true);
      this._changed('incident');
      return;
    }
    if (r.incident && r.incident.type === 'noshow' && r.incident.state === 'waiting') return; // géré par _incidentTick
    this._board(st, now, stop);
  }

  _board(st, now, stop) {
    const r = this.ride;
    const c = r.clients[stop.c];
    c.aboard = true; c.boardedAt = now; c.boardGt = st.gameTime > 0 ? st.gameTime : 0;
    c.wear0 = null;
    stop.done = true;
    r.wear0 = null;
    // ponctualité de la réservation (heure du jeu à l'arrivée au point)
    if (r.booking && stop.c === 0) {
      const lateMin = (r.arrivedGt || st.gameTime || 0) - r.booking.at;
      const [a, b] = this.cfg.bookingLateMin;
      r.punctual = !(r.arrivedGt > 0) ? 'ontime' : lateMin <= a ? 'ontime' : lateMin <= b ? 'slight' : 'late';
      c.ev.late = r.punctual === 'ontime' ? 0 : r.punctual === 'slight' ? 1 : 2;
    }
    // portière, puis le client dit bonjour (les consignes du GPS suivent : le guidage part après, dans _next)
    this.sound('door');
    const lines = P.LINES[c.profile.id] || P.LINES.classique;
    this._sayClient(c, c.boardLine || this._fill(pick(lines.board, this.rnd), c, r));
    r.lastLineAt = now;
    this.log(`[VTC] ${c.name} à bord (course ${r.id})`);
    this._next(now);
    this._changed('board');
  }

  _dropClient(st, now, stop) {
    const r = this.ride;
    const c = r.clients[stop.c];
    c.aboard = false; c.done = true; c.droppedAt = now;
    stop.done = true;
    c.result = this._pay(c, now);
    const tier = c.result.stars >= 5 ? 'good' : c.result.stars === 4 ? 'ok' : 'bad';
    const lines = P.LINES[c.profile.id] || P.LINES.classique;
    c.result.comment = c.ev.crash ? 'Le choc m’a fait peur…' : (c.exitLines && c.exitLines[tier]) || pick(lines[tier], this.rnd);
    // le client dit au revoir, puis la portière ; le bilan de l'appli suit
    this._sayClient(c, c.result.comment);
    this.sound('door');
    if (r.clients.filter((x) => !x.done).length) {
      this._sayApp(`${c.name} est déposé${c.gender === 'f' ? 'e' : ''} : ${eurosVoice(c.result.fare)}, ${c.result.stars} étoile${c.result.stars > 1 ? 's' : ''}.`);
      this._next(now);
      return;
    }
    this._finish(now, null, st);
  }

  _deliver(st, now, stop) {
    const r = this.ride;
    const c = r.clients[stop.c];
    stop.done = true;
    this.sound('door');
    this._sayClient(c, pick(P.INCIDENT_LINES.lostThanks, this.rnd));
    const tip = round1(2 + this.rnd() * 3);
    c.result = { fare: r.est, tip, stars: null, detail: { base: r.est, km: 0, min: 0, surgeK: 1, catK: 1, total: r.est, adj: [] }, comment: 'Merci de me l’avoir rapporté !', distM: r.drivenM, timeS: (now - r.acceptedAt) / 1000 };
    this._finish(now, null, st);
  }

  // Prix, note et pourboire d'un client à la dépose
  _pay(c, now) {
    const r = this.ride;
    const prof = P.PROFILES[c.profile.id] || P.PROFILES.classique;
    const rideS = (now - c.boardedAt) / 1000;
    const distM = clamp(Math.max(c.tripM, c.drivenM * 0.9), c.tripM * 0.6, c.tripM * 1.3);
    const timeS = clamp(rideS, c.tripS * 0.5, c.tripS * 1.6 + 60);
    const fare = fareOf(distM, timeS, r.surge.k, r.category.k);
    const adj = [];
    let total = fare.total;
    if (r.kind === 'shared') { total = round1(total * this.cfg.shareK); adj.push({ label: 'Course partagée', pct: -Math.round((1 - this.cfg.shareK) * 100) }); }
    let stars = rateRide(c.ev, prof);
    // pressé : temps réel à bord (hors embouteillages signalés) comparé à l'estimation
    if (prof.id === 'presse') {
      const ratio = (rideS - (c.jamS || 0)) / Math.max(60, c.tripS);
      c.ratio = round2(ratio);
      if (ratio <= 1.25 && isClean(c.ev)) { adj.push({ label: 'Client pressé : à l’heure', pct: 15 }); total = round1(total * 1.15); }
      else if (ratio > 1.6) { adj.push({ label: 'Client pressé : trop lent', pct: -15 }); total = round1(total * 0.85); stars = Math.max(1, stars - 1); }
    }
    // réservation : ponctualité
    if (r.booking && r.punctual === 'ontime') { adj.push({ label: 'Réservation à l’heure', pct: 10 }); total = round1(total * 1.1); }
    // client malade : arrêt rapide récompensé, arrêt tardif pénalisé
    let extra = 0;
    if (r.incident && r.incident.type === 'sick') {
      if (r.incident.quick) { extra += 3; adj.push({ label: 'Arrêt d’urgence rapide', eur: 3 }); }
      else if (r.incident.slow) stars = Math.max(1, stars - 1);
    }
    total = round2(Math.max(FARE.min * r.category.k * (r.kind === 'shared' ? this.cfg.shareK : 1), total) + extra);
    // pourboire
    let tipPct = stars >= 5 ? 0.1 + this.rnd() * 0.1 : stars === 4 && this.rnd() < 0.5 ? 0.03 + this.rnd() * 0.05 : 0;
    tipPct *= prof.tip;
    if (r.category.id === 'premium' && stars < 5) tipPct = 0;
    const tip = tipPct ? Math.max(0.5, Math.round(total * tipPct * 2) / 2) : 0;
    return { fare: total, tip, stars, detail: { ...fare, adj, total }, distM, timeS: rideS };
  }

  _watch(st, now) {
    const r = this.ride;
    const v = Math.abs(st.speedKmh || 0);
    const aboard = r.clients.filter((c) => c.aboard);
    const bump = (k) => { r.ev[k]++; for (const c of aboard) c.ev[k]++; };
    const g = Math.min(...aboard.map((c) => (P.PROFILES[c.profile.id] || P.PROFILES.classique).g));
    // excès de vitesse : limitation de la télémétrie, sinon celle du graphe (1 fois par seconde)
    let lim = st.limitKmh > 0 ? st.limitKmh : 0;
    if (!lim && this.router && this.router.ready && now - this.lastLimitAt > 1000) {
      this.lastLimitAt = now;
      const rp = roadPointNear(this.router, st.pos.x, st.pos.z, 25);
      this.graphLimit = rp ? this.router.eLimit[rp.edge] || 0 : 0;
    }
    if (!lim) lim = this.graphLimit;
    if (lim > 0 && v > lim + DRIVE.speedTolKmh(lim)) {
      if (!r.overSince) r.overSince = now;
      r.maxOverKmh = Math.max(r.maxOverKmh, v - lim);
      if (r.overArmed && now - r.overSince >= DRIVE.speedingS * 1000) {
        r.overArmed = false;
        bump('speeding');
        r.lastEv = { k: 'speeding', at: now };
        this.log(`[VTC] excès de vitesse : ${Math.round(v)} km/h pour ${Math.round(lim)}`);
        this._changed('event');
      }
    } else if (lim <= 0 || v < lim + 1) { r.overSince = 0; r.overArmed = true; }
    // accélérations / freinages brusques : variation de vitesse sur ~0,5 s (seuils du profil le plus sensible à bord)
    r.vHist.push([now, v / 3.6]);
    while (r.vHist.length > 2 && now - r.vHist[0][0] > 600) r.vHist.shift();
    const [t0, v0] = r.vHist[0];
    const dt = (now - t0) / 1000;
    const sickStop = r.incident && r.incident.type === 'sick' && r.incident.state === 'ask';  // arrêt d'urgence demandé
    if (dt >= 0.35 && now - r.lastG > 2500 && Math.max(v0 * 3.6, v) > DRIVE.minKmhForG) {
      const a = (v / 3.6 - v0) / dt;
      if (a <= -DRIVE.brakeMs2 * g && !sickStop) { bump('brake'); r.lastG = now; r.lastEv = { k: 'harsh', at: now }; this.log(`[VTC] freinage brusque (${a.toFixed(1)} m/s²)`); this._changed('event'); }
      else if (a >= DRIVE.accelMs2 * g) { bump('accel'); r.lastG = now; r.lastEv = { k: 'harsh', at: now }; this.log(`[VTC] accélération brusque (${a.toFixed(1)} m/s²)`); this._changed('event'); }
    }
    // chocs : hausse brutale de l'usure cabine + châssis
    const w = st.wear ? (+st.wear.cabin || 0) + (+st.wear.chassis || 0) : null;
    if (w != null) {
      if (r.wear0 == null) r.wear0 = w;
      else if (w - r.wear0 >= DRIVE.crashWear) {
        if (now - r.lastCrash > 3000) { bump('crash'); r.lastCrash = now; this.log('[VTC] choc'); this._changed('event'); }
        r.wear0 = w;
      } else if (w < r.wear0) r.wear0 = w; // réparation
    }
  }

  // Répliques pendant la course : 2 au plus par client, 45 s d'écart au moins, pas dans les 20 s après la montée
  _lines(st, now) {
    const r = this.ride;
    if (now - r.lastLineAt < this.cfg.lineGapS * 1000) return;
    for (const c of r.clients) {
      if (!c.aboard || c.lines >= this.cfg.lineMax || now - c.boardedAt < this.cfg.lineFirstS * 1000) continue;
      const L = (P.LINES[c.profile.id] || P.LINES.classique).mid || {};
      const frac = c.drivenM / Math.max(500, c.tripM);
      let ctx = null;
      const ev = r.lastEv;
      if (ev && now - ev.at < 8000 && L[ev.k] && !c.ctx[ev.k]) ctx = ev.k;
      else if (c.profile.id === 'presse' && frac > 0.55 && !c.ctx.onTime && !c.ctx.behind) {
        const elapsed = (now - c.boardedAt) / 1000 - (c.jamS || 0);
        ctx = elapsed <= c.tripS * frac * 1.1 ? 'onTime' : 'behind';
      } else if (L.call && frac > 0.15 && !c.ctx.call) ctx = 'call';
      else if (L.kids && frac > 0.3 && !c.ctx.kids) ctx = 'kids';
      else if (L.chat && frac > 0.4 && !c.ctx.chat && (c.voice % 3) !== 0) ctx = 'chat';
      if (!ctx || !L[ctx]) continue;
      c.ctx[ctx] = true;
      c.lines++;
      r.lastLineAt = now;
      this._sayClient(c, this._fill(pick(L[ctx], this.rnd), c, r));
      this._changed('line');
      return;
    }
  }

  // Monde de carte changé (Europe <-> mod Île-de-France, carte régénérée) : les lieux tirés dans l'ancien monde n'existent
  // pas ici (le 08/12 : prise en charge « SellPlan Erfurt » à 40 m d'une chaussée à sens unique d'idf, 7 km de détour,
  // client injoignable). Demande retirée, course annulée sans frais ni pénalité (rien dans l'historique ni les totaux),
  // réservations de l'autre monde retirées ; nouvelle demande quelques secondes plus tard, dans le bon monde.
  _checkWorld(w, now) {
    const prev = this.world;
    this.world = w;
    const stale = (x) => !!(x && x.world && x.world !== w);
    if (stale(this.offer)) {
      this.log(`[VTC] demande ${this.offer.id} retirée : lieux de la carte « ${this.offer.world} », carte active « ${w} »`);
      this.offer = null;
      this.phase = this.online ? 'idle' : 'offline';
      this.nextAt = now + 4000;
      this._changed('world');
    }
    if (stale(this.ride)) {
      const r = this.ride;
      this.ride = null;
      this._unguide();
      this._sayApp(`Course de ${r.clients.map((c) => c.name).join(' et ')} annulée : vous avez changé de carte. Aucun frais. Une nouvelle course va vous être proposée.`, true);
      this.log(`[VTC] course ${r.id} annulée sans frais : lieux de la carte « ${r.world} », carte active « ${w} »`);
      this.phase = this.online && !this.goOffline ? 'idle' : 'offline';
      if (this.phase === 'offline') { this.online = false; this.goOffline = false; }
      this.nextAt = now + 4000;
      this._save();
      this._changed('world');
    }
    const keep = this.data.bookings.filter((b) => !stale(b));
    if (keep.length !== this.data.bookings.length) {
      this.log(`[VTC] ${this.data.bookings.length - keep.length} réservation(s) d'une autre carte retirée(s)`);
      this.data.bookings = keep;
      this._save();
      this._changed('world');
    }
    if (stale(this.pendingReturn)) this.pendingReturn = null;
    return prev !== w;
  }

  // Rayon d'arrêt : 30 m autour du lieu, plus l'écart entre le lieu et le bout de l'itinéraire du GPS (lieu un peu en
  // retrait de la route, accroché à la chaussée accessible), 50 m de plus au maximum
  _stopRadius(pt) {
    const g = this.guidance, R0 = this.cfg.stopRadiusM;
    if (!g || !g.active || !g.route || !g.dest || g.dest.source !== 'vtc' || g.dest.x !== pt.x || g.dest.z !== pt.z) return R0;
    const P = g.route.pts, n = P.length;
    return n >= 2 ? R0 + Math.min(50, Math.hypot(P[n - 2] - pt.x, P[n - 1] - pt.z)) : R0;
  }

  // Embouteillage : vitesse réelle < 8 km/h pendant 45 s, loin de l'arrêt, en avançant au pas (pas arrêté à un feu), ni
  // en marche arrière. Ce temps ne compte ni dans le retard ni dans la ponctualité du client pressé. L'itinéraire n'est
  // changé que si un autre, qui évite les 600 m devant le camion, fait vraiment gagner du temps (_jamDetour) ; sinon,
  // rien n'est dit (avant : « Recalcul de l'itinéraire » à chaque fois, même en pleine manœuvre ou à un demi-tour).
  _jam(st, now) {
    const r = this.ride, J = r.jam;
    const stop = r.stops[r.si];
    const v = Math.abs(st.speedKmh || 0);
    const far = stop && hyp(st.pos, stop.pt) > this.cfg.jamNearM;
    const sick = r.incident && r.incident.type === 'sick' && r.incident.state !== 'done';
    const noshow = r.incident && r.incident.type === 'noshow' && r.incident.state === 'waiting';
    if (v < this.cfg.jamKmh && far && !sick && !noshow && !st.paused && !st.parkBrake && !st.reversing && !(st.hazard && v < 1)) {
      if (!J.since) { J.since = now; J.movedM = 0; J.from = { x: st.pos.x, z: st.pos.z }; }
      if (J.from) { const d = hyp(st.pos, J.from); if (d >= 2) { if (d < 50) J.movedM = (J.movedM || 0) + d; J.from = { x: st.pos.x, z: st.pos.z }; } }
      const slowS = (now - J.since) / 1000;
      if (slowS >= this.cfg.jamS && now - J.lastAt > this.cfg.jamEveryS * 1000) {
        const alt = (J.movedM || 0) >= this.cfg.jamMoveM ? this._jamDetour(st, slowS, J.movedM) : null;
        if (!alt) { J.lastAt = now - (this.cfg.jamEveryS - this.cfg.jamRetryS) * 1000; return; }
        J.lastAt = now; J.count++;
        if (!r.incidents.includes('jam')) r.incidents.push('jam');
        const aboard = r.clients.filter((c) => c.aboard);
        const min = Math.max(1, Math.round(alt.gainS / 60));
        this._sayApp(`Embouteillage devant vous${aboard.length ? ', le client est prévenu' : ''}. Itinéraire plus rapide : environ ${min} minute${min > 1 ? 's' : ''} de gagnée${min > 1 ? 's' : ''}.`);
        const c = aboard.find((x) => x.lines < this.cfg.lineMax && (P.LINES[x.profile.id] || {}).mid && P.LINES[x.profile.id].mid.jam);
        if (c) { c.lines++; r.lastLineAt = now; this._sayClient(c, pick(P.LINES[c.profile.id].mid.jam, this.rnd)); }
        this.guidance.reroute(alt.route, now);
        this.log(`[VTC] embouteillage : déviation de ${Math.round(alt.route.length)} m, ${Math.round(alt.gainS)} s gagnées`);
        this._changed('jam');
      }
    } else if (J.since) {
      const slowS = (now - J.since) / 1000;
      if (slowS >= this.cfg.jamS) { J.totalS += slowS; for (const c of r.clients) if (c.aboard) c.jamS = (c.jamS || 0) + slowS; }
      J.since = 0;
    }
  }

  // Déviation pour embouteillage : guidage VTC actif, camion sur l'itinéraire et hors d'un carrefour (pas en pleine
  // manœuvre ni dans un demi-tour) ; itinéraire qui évite les arêtes des 600 m devant ; gardé seulement s'il bat le
  // temps restant, bouchon compris (300 m parcourus à la vitesse relevée), d'au moins 60 s et 15 %. -> { route, gainS }
  _jamDetour(st, slowS, movedM) {
    const g = this.guidance, R = this.router;
    if (!g || !R || !R.ready || !g.active || !g.route || !g.dest || g.dest.source !== 'vtc' || g.status !== 'ok' || !(g.off < 20)) return null;
    const rt = g.route, s = g.s, zone = this.cfg.jamZoneM;
    if (rt.maneuvers.some((m) => m.type !== 'arrive' && m.s > s - 40 && m.s < s + 60)) return null;
    if (rt.maneuvers.some((m) => m.type === 'uturn' && Math.abs(m.s - s) < 200)) return null;
    if (rt.length - s < zone + 300 || !Array.isArray(rt.edgeIds)) return null;
    const avoid = new Set();
    let acc = 0;
    for (const e of rt.edgeIds) {
      const L = R.eLen[e] || 0;
      if (acc + L > s && acc < s + zone) avoid.add(e);
      acc += L;
      if (acc > s + zone) break;
    }
    if (!avoid.size) return null;
    let alt = null;
    try { alt = R.route({ x: st.pos.x, z: st.pos.z, hd: st.pos.hd, y: st.pos.y }, { x: g.dest.x, z: g.dest.z }, { avoid }); } catch { return null; }
    if (!alt || !alt.ok || !Array.isArray(alt.edgeIds)) return null;
    if (alt.edgeIds.filter((e) => avoid.has(e)).length > 1) return null; // ne contourne pas le bouchon
    const snap = g.snapshot();
    if (!snap) return null;
    const vJam = Math.max(1.5, movedM / Math.max(1, slowS));
    const jz = Math.min(zone, this.cfg.jamDelayM);
    const jammedS = snap.remT + jz / vJam - jz * (rt.timeS / Math.max(1, rt.length));
    const gainS = jammedS - alt.timeS;
    if (gainS < this.cfg.jamGainS || alt.timeS > jammedS * this.cfg.jamGainK) return null;
    return { route: alt, gainS };
  }

  // Incidents en cours ; renvoie true si la course est terminée ici
  _incidentTick(st, now) {
    const r = this.ride;
    const I = r.incident;
    // client absent : attente au point
    if (I && I.type === 'noshow' && I.state === 'waiting') {
      const c = r.clients[0];
      if (I.arriveAt && now >= I.arriveAt) {
        I.state = 'arrived';
        r.ev.late = 0; c.ev.late = 0;
        this._sayClient(c, pick(P.INCIDENT_LINES.noshowLate, this.rnd));
        this._board(st, now, r.stops[r.si]);
        return false;
      }
      if (now >= I.until) {
        I.state = 'cancelled';
        this._sayApp(`${c.name} ne s'est pas présenté${c.gender === 'f' ? 'e' : ''}. Course annulée : frais d'annulation de ${eurosVoice(this.cfg.noShowFee)}.`, true);
        this._finish(now, 'noshow', st);
        return true;
      }
      return false;
    }
    // client malade : arrêt (warnings) dès que possible, puis quelques secondes avant de repartir
    if (I && I.type === 'sick' && I.state !== 'done') {
      const c = r.clients[0];
      const stopped = Math.abs(st.speedKmh || 0) < this.cfg.stopKmh;
      const ok = stopped && (st.hazard || !this.hazardKnown);
      const waitedS = (now - I.since) / 1000;
      if (I.state === 'ask') {
        if (ok) {
          if (!I.okSince) I.okSince = now;
          if (now - I.okSince >= (this.hazardKnown ? this.cfg.hazardHoldS : this.cfg.noHazardStopS) * 1000) {
            I.state = 'stopped'; I.stopAt = now;
            I.quick = waitedS <= this.cfg.sickQuickS + (this.hazardKnown ? this.cfg.hazardHoldS : this.cfg.noHazardStopS);
            this._sayApp(I.quick ? 'Bien joué, arrêt rapide. Laissez le client respirer un instant.' : 'Arrêt effectué. Laissez le client respirer un instant.');
            this._changed('incident');
          }
        } else I.okSince = 0;
        if (!I.slow && I.state === 'ask' && waitedS > this.cfg.sickSlowS) {
          I.slow = true;
          if (c.aboard) this._sayClient(c, pick(P.INCIDENT_LINES.sickLate, this.rnd));
          this._changed('incident');
        }
      } else if (I.state === 'stopped' && now - I.stopAt >= this.cfg.sickStopS * 1000) {
        I.state = 'done';
        if (c.aboard) this._sayClient(c, pick(P.INCIDENT_LINES.sickBetter, this.rnd));
        this._guideNext();
        this._changed('incident');
      }
      return false;
    }
    const plan = r.plan;
    const c = r.clients[0];
    if (!plan || I || !c.aboard) return false;
    const frac = c.drivenM / Math.max(500, c.tripM);
    if (frac < plan.at) return false;
    if (plan.type === 'sick') {
      r.incident = { type: 'sick', state: 'ask', since: now };
      r.incidents.push('sick');
      this._sayClient(c, pick(P.INCIDENT_LINES.sick, this.rnd), true);
      this._sayApp(`Arrêt d'urgence demandé : arrêtez-vous dès que possible${this.hazardKnown ? ', feux de détresse allumés' : ''}.`);
      this._changed('incident');
    } else if (plan.type === 'reroute' && r.kind !== 'shared') {
      let d = null, rt = null;
      for (let k = 0; k < 4 && !(d && rt && rt.length <= 12000); k++) {
        d = this._place(st.pos, 1500, 6000, c.dest, { role: 'dest' });
        rt = d ? this._route(st.pos, d) : null;
      }
      if (!d || !rt || rt.length > 12000) { r.plan = null; return false; }
      const old = c.dest.name;
      c.dest = d;
      const drop = r.stops.find((s) => s.type === 'drop' && s.c === 0);
      drop.pt = d;
      const elapsed = (now - c.boardedAt) / 1000;
      c.tripM = Math.round(c.drivenM + rt.length); c.tripS = Math.round(elapsed + rt.timeS);
      const est = fareOf(c.tripM, c.tripS, r.surge.k, r.category.k).total;
      r.est = est; c.price = est; r.tripM = c.tripM; r.tripS = c.tripS;
      r.incident = { type: 'reroute', state: 'done', since: now, from: old, to: d.name };
      r.incidents.push('reroute');
      this._sayClient(c, this._fill(pick(P.INCIDENT_LINES.reroute, this.rnd), c, r));
      this._sayApp(`Nouvelle destination : ${d.name}. Prix estimé : ${eurosVoice(est)}.`);
      this._guideNext();
      this._changed('incident');
    } else if (plan.type === 'lost') {
      r.incident = { type: 'lost', state: 'later', since: now };    // révélé après la dépose
    } else r.plan = null;
    // client malade : suivi de l'arrêt d'urgence
    return false;
  }

  // ---------------------------------------------------------------- fin de course
  // why : null (payée), 'driver' (annulée par le chauffeur), 'client' (le client annule), 'noshow' (frais payés)
  _finish(now, why, st) {
    const r = this.ride;
    const T = this.data.totals, set = this.data.settings;
    this.ride = null;
    this._unguide();
    const kmDriven = r.drivenM / 1000;
    // carburant de la course : baisse du niveau, sinon consommation moyenne × distance, sinon estimation
    let fuelL = r.fuelL, fuelEst = false;
    if (!r.fuelKnown || (fuelL <= 0 && kmDriven > 0.5)) { fuelL = kmDriven * (r.fuelLkm > 0 ? r.fuelLkm : set.fuelDefaultL100 / 100); fuelEst = !(r.fuelLkm > 0); }
    fuelL = round2(fuelL);
    const fuelCost = round2(fuelL * set.fuelPrice);
    const fees = round2(kmDriven * set.feePerKm);
    const day = dayKey(now);
    const base = {
      id: r.id, at: new Date(now).toISOString(), kind: r.kind, category: r.category.id, profile: r.clients[0].profile.id,
      client: r.clients.map((c) => c.name).join(' & '), rating: r.clients[0].rating,
      pickup: r.stops[0].pt.name, dest: r.stops[r.stops.length - 1].pt.name, via: r.via ? r.via.name : '', event: r.event || '',
      kmDriven: round1(kmDriven), fuelL, fuelEst, fuelCost, fees, incidents: r.incidents.slice(),
      booking: r.booking ? r.booking.label : '',
    };
    let rec;
    if (why) {
      T.cancelled++;
      const fee = why === 'noshow' ? this.cfg.noShowFee : 0;
      const commission = round2(fee * set.commissionPct / 100);
      const net = round2(fee - commission - fuelCost - fees);
      rec = { ...base, cancelled: why, fare: fee, cancelFee: fee, tip: 0, bonus: 0, total: fee, commission, net, km: 0, stars: null, ev: r.ev, xp: fee ? 5 : 0 };
      if (why === 'driver') this._sayApp('Course annulée.', true);
      this.data.streak.clean = why === 'driver' ? 0 : this.data.streak.clean;
      T.fare = round2(T.fare + fee); T.earnings = round2(T.earnings + fee); T.commission = round2(T.commission + commission);
      T.fuelL = round2(T.fuelL + fuelL); T.fuelCost = round2(T.fuelCost + fuelCost); T.fees = round2(T.fees + fees); T.net = round2(T.net + net);
      this.data.career.xp += rec.xp;
      K.dayAdd(this.data, day, { gross: fee, fare: fee, commission, fuelL, fuelCost, fees, net, km: 0, xp: rec.xp });
      this.log(`[VTC] course ${r.id} annulée (${why}) ; frais ${euros(fee)}, net ${euros(net)}`);
    } else {
      // clients payés (déposés) ; objet oublié : forfait
      const paid = r.clients.filter((c) => c.result);
      const fare = round2(paid.reduce((s, c) => s + c.result.fare, 0));
      const tip = round2(paid.reduce((s, c) => s + c.result.tip, 0));
      const rated = paid.filter((c) => c.result.stars != null);
      const stars = rated.length ? Math.round(rated.reduce((s, c) => s + c.result.stars, 0) / rated.length) : null;
      const clean = isClean(r.ev);
      const tripKm = round1(paid.reduce((s, c) => s + (c.result.distM || 0), 0) / 1000);
      const h = gameHour(st && st.gameTime);
      const night = h != null && (h >= 22 || h < 6);
      // défis (séries) : seulement pour les courses notées
      const S = this.data.streak, D = this.data.daily;
      if (D.day !== day) { D.day = day; D.rides = 0; D.bonusDone = false; }
      D.rides++;
      const bonuses = [];
      if (stars != null) {
        S.clean = clean ? S.clean + 1 : 0;
        S.perfect = stars === 5 ? S.perfect + 1 : 0;
        const C = this.data.career.c;
        C.bestClean = Math.max(C.bestClean, S.clean); C.bestPerfect = Math.max(C.bestPerfect, S.perfect);
        this.data.career.records.bestClean = C.bestClean; this.data.career.records.bestPerfect = C.bestPerfect;
        if (S.clean >= CHALLENGES[0].goal) { bonuses.push({ label: CHALLENGES[0].label, reward: CHALLENGES[0].reward }); S.clean = 0; }
        if (S.perfect >= CHALLENGES[1].goal) { bonuses.push({ label: CHALLENGES[1].label, reward: CHALLENGES[1].reward }); S.perfect = 0; }
      }
      if (!D.bonusDone && D.rides >= CHALLENGES[2].goal) { bonuses.push({ label: CHALLENGES[2].label, reward: CHALLENGES[2].reward }); D.bonusDone = true; }
      const commission = round2(fare * set.commissionPct / 100);
      let bonus = bonuses.reduce((s, b) => s + b.reward, 0);
      const netBefore = round2(fare + tip + bonus - commission - fuelCost - fees);
      const prim = paid[0] || r.clients[0];
      rec = {
        ...base, km: tripKm, min: Math.round(((now - (r.clients[0].boardedAt || r.acceptedAt)) / 60000) * 10) / 10,
        fare, detail: paid.length === 1 ? prim.result.detail : null, surge: r.surge.label || '', tip, bonus: 0, bonuses: [], total: 0,
        stars, comment: prim.result ? prim.result.comment : '', ev: r.ev, gameTime: st && st.gameTime > 0 ? st.gameTime : null,
        punctual: r.punctual || '', night, sickQuick: !!(r.incident && r.incident.type === 'sick' && r.incident.quick),
        clients: paid.map((c) => ({ name: c.name, profile: c.profile.id, stars: c.result.stars, fare: c.result.fare, tip: c.result.tip, comment: c.result.comment, dest: c.dest.name, ratio: c.ratio })),
        commission, profileXp: (P.PROFILES[prim.profile.id] || {}).xp || 0, incidentXp: r.incident && r.incident.quick ? 20 : 0,
      };
      // objectifs de la semaine
      const W = K.ensureWeek(this.data, now);
      const won = [];
      for (const ob of W.objectives) {
        if (ob.done) continue;
        let inc = 0;
        if (ob.id === 'rides') inc = 1;
        else if (ob.id === 'net') inc = Math.max(0, netBefore);
        else if (ob.id === 'perfect') inc = stars === 5 ? 1 : 0;
        else if (ob.id === 'shared') inc = r.kind === 'shared' ? 1 : 0;
        else if (ob.id === 'booking') inc = r.kind === 'booking' && r.punctual === 'ontime' ? 1 : 0;
        else if (ob.id === 'long') inc = r.kind === 'long' ? 1 : 0;
        else if (ob.id === 'cleankm') inc = clean && stars != null ? tripKm : 0;
        else if (ob.id === 'night') inc = night ? 1 : 0;
        else if (ob.id === 'senior') inc = paid.filter((c) => c.profile.id === 'senior' && c.result.stars === 5).length;
        else if (ob.id === 'business') inc = paid.filter((c) => c.profile.id === 'business' && c.result.stars === 5).length;
        if (!inc) continue;
        ob.progress = round2(ob.progress + inc);
        if (ob.progress >= ob.goal) { ob.done = true; ob.doneAt = new Date(now).toISOString(); won.push(ob); bonuses.push({ label: `Objectif : ${ob.label}`, reward: ob.reward, xp: ob.xp }); }
      }
      bonus = bonuses.reduce((s, b) => s + b.reward, 0);
      rec.bonus = bonus;
      rec.bonuses = bonuses.map((b) => b.label);
      rec.total = round2(fare + tip + bonus);
      rec.net = round2(rec.total - commission - fuelCost - fees);
      // XP, niveaux, badges
      const C = this.data.career;
      const lv0 = K.levelOf(C.xp).level, tier0 = K.tierOf(C.xp);
      const cats0 = K.categoriesView(this.data).filter((c) => c.unlocked).map((c) => c.id);
      rec.xp = K.xpForRide(rec) + won.reduce((s, o) => s + o.xp, 0);
      C.xp += rec.xp;
      K.recordRide(this.data, rec);
      const lv1 = K.levelOf(C.xp).level, tier1 = K.tierOf(C.xp);
      const badges = K.awardBadges(this.data, now);
      rec.badges = badges.map((b) => b.label);
      if (lv1 > lv0 || tier1 > tier0) rec.levelUp = { level: lv1, tier: tier1 > tier0 ? K.TIERS[tier1].label : '' };
      const newCats = K.categoriesView(this.data).filter((c) => c.unlocked && !cats0.includes(c.id)).map((c) => c.label);
      if (newCats.length) rec.unlocked = newCats;
      // totaux, jour, records
      T.rides++; T.earnings = round2(T.earnings + rec.total); T.tips = round2(T.tips + tip); T.bonuses = round2(T.bonuses + bonus);
      T.km = round1(T.km + tripKm); T.fare = round2(T.fare + fare); T.commission = round2(T.commission + commission);
      T.fuelL = round2(T.fuelL + fuelL); T.fuelCost = round2(T.fuelCost + fuelCost); T.fees = round2(T.fees + fees); T.net = round2(T.net + rec.net);
      for (const c of rated) { T.ratingSum += c.result.stars; T.ratings = (T.ratings || 0) + 1; }
      K.dayAdd(this.data, day, { rides: 1, gross: rec.total, fare, tips: tip, bonus, commission, fuelL, fuelCost, fees, net: rec.net, km: tripKm, xp: rec.xp, ratings: rated.length, ratingSum: rated.reduce((s, c) => s + c.result.stars, 0) });
      K.updateDayRecords(this.data, day);
      // voix : bilan, défis, niveau
      const parts = [`Course terminée : ${eurosVoice(fare)}${tip ? `, plus ${eurosVoice(tip)} de pourboire` : ''}.`];
      if (stars != null) parts.push(`Note : ${stars} étoile${stars > 1 ? 's' : ''}.`);
      parts.push(`Net : ${eurosVoice(Math.max(0, rec.net))}${rec.net < 0 ? ' négatif' : ''}.`);
      if (bonuses.length) parts.push(`${bonuses.length > 1 ? 'Bonus' : 'Bonus'} : ${bonuses.map((b) => b.label.replace(/^Objectif : /, 'objectif ')).join(', ')}, ${eurosVoice(bonus)}.`);
      if (rec.levelUp) parts.push(rec.levelUp.tier ? `Félicitations : palier ${rec.levelUp.tier} atteint !` : `Niveau ${rec.levelUp.level} atteint.`);
      if (newCats.length) parts.push(`Catégorie débloquée : ${newCats.join(', ')}.`);
      if (badges.length) parts.push(`Badge : ${badges.map((b) => b.label).join(', ')}.`);
      this._sayApp(parts.join(' '), false);
      if (r.incident && r.incident.type === 'lost' && r.kind !== 'return') {
        const c = paid[paid.length - 1] || r.clients[0];
        const item = pick(P.LOST_ITEMS, this.rnd);
        this.pendingReturn = { client: { name: c.name, full: c.full, rating: c.rating, gender: c.gender, voice: c.voice, profile: c.profile }, item, from: r.stops[r.stops.length - 1].pt, category: r.category.id, world: r.world || null };
        rec.incidents.push('lost');
      }
      this.log(`[VTC] course ${r.id} terminée : ${euros(fare)} + ${euros(tip)} de pourboire${bonus ? ` + ${euros(bonus)} de bonus` : ''}, ${stars == null ? '-' : stars + '★'}, net ${euros(rec.net)} (carburant ${fuelL} L${fuelEst ? ' estimé' : ''}), +${rec.xp} XP (${JSON.stringify(r.ev)})`);
    }
    this.data.history.unshift(rec);
    if (this.data.history.length > 300) this.data.history.length = 300;
    this.last = rec;
    this.phase = 'done';
    this.doneUntil = now + this.cfg.doneS * 1000;
    this._flushIdle(now, true);
    this._changed(why ? 'cancel' : 'done');
  }

  // ---------------------------------------------------------------- vue publique (appli, scènes, API)
  today(now = Date.now()) {
    const d = this.data.days[dayKey(now)] || {};
    return {
      rides: d.rides || 0, earnings: round2(d.gross || 0), tips: round2(d.tips || 0), km: round1(d.km || 0),
      rating: d.ratings ? round2(d.ratingSum / d.ratings) : null, net: round2(d.net || 0), fuelL: round1(d.fuelL || 0), fuelCost: round2(d.fuelCost || 0),
      commission: round2(d.commission || 0), fees: round2(d.fees || 0), xp: d.xp || 0,
    };
  }
  career(now = Date.now()) {
    const C = this.data.career;
    const lv = K.levelOf(C.xp), ti = K.tierOf(C.xp);
    const next = K.TIERS[ti + 1] || null;
    return {
      xp: C.xp, level: lv.level, levelInto: lv.into, levelNeed: lv.need, tier: K.TIERS[ti].id, tierLabel: K.TIERS[ti].label,
      nextTier: next ? { label: next.label, xp: next.xp } : null, tierFrom: K.TIERS[ti].xp,
      rating: K.rollingRating(C), ratingN: C.ratings.length,
      categories: K.categoriesView(this.data),
      badges: K.BADGES.map((b) => ({ id: b.id, label: b.label, desc: b.desc, at: C.badges[b.id] || null })),
      records: C.records, counters: C.c,
    };
  }
  finance(now = Date.now()) {
    const W = K.ensureWeek(this.data, now);
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now); d.setDate(d.getDate() - i);
      const k = dayKey(d.getTime()), x = this.data.days[k] || {};
      days.push({ day: k, net: round2(x.net || 0), gross: round2(x.gross || 0), rides: x.rides || 0 });
    }
    const T = this.data.totals;
    return {
      settings: this.data.settings,
      today: this.today(now),
      week: K.sumDays(this.data, W.start, dayKey(now)),
      totals: { gross: T.earnings, fare: T.fare, tips: T.tips, bonuses: T.bonuses, commission: T.commission, fuelL: T.fuelL, fuelCost: T.fuelCost, fees: T.fees, net: T.net },
      days,
    };
  }
  service() {
    const S = this.data.service, set = this.data.settings;
    return { driveS: Math.round(S.driveS), onlineS: Math.round(S.onlineS), restS: Math.round(Math.min(S.restS, 86400)), state: this._serviceState(), adviseS: set.pauseAdviseH * 3600, forceS: set.pauseForceH * 3600, pauseS: set.pauseMinMin * 60, onBreak: this.onBreak };
  }

  _clientView(c) {
    return { name: c.name, full: c.full, rating: c.rating, gender: c.gender, profile: c.profile, party: c.party || null, aboard: !!c.aboard, done: !!c.done, dest: c.dest ? c.dest.name : '', pickup: c.pickup ? c.pickup.name : '', price: c.price };
  }
  view(now = Date.now()) {
    const T = this.data.totals;
    const o = this.offer, r = this.ride;
    const g = this.guidance;
    const snap = g && g.active && g.dest && g.dest.source === 'vtc' ? g.snapshot() : null;
    const S = this.data.streak, D = this.data.daily;
    const dToday = D.day === dayKey(now) ? D : { rides: 0, bonusDone: false };
    const offered = T.accepted + T.declined + T.expired;
    const W = K.ensureWeek(this.data, now);
    const st = this.lastIn;
    const ctx = this._context(st, now);
    let ride = null;
    if (r) {
      const stop = r.stops[r.si] || r.stops[r.stops.length - 1];
      const nc = r.clients[stop.c];
      const lastDrop = r.stops[r.stops.length - 1];
      const I = r.incident;
      ride = {
        id: r.id, kind: r.kind, category: r.category, step: this.phase === 'ride' ? 'ride' : 'pickup',
        client: this._clientView(r.clients[0]), clients: r.clients.map((c) => this._clientView(c)),
        pickup: r.stops[0].pt, dest: (r.kind === 'shared' ? stop.type === 'drop' ? stop.pt : lastDrop.pt : r.clients[0].dest) || lastDrop.pt,
        via: r.via, est: r.est, surge: r.surge.label || '', event: r.event,
        stops: r.stops.map((s, i) => ({ type: s.type, name: s.pt.name, who: r.clients[s.c].name, done: !!s.done || i < r.si, cur: i === r.si })),
        next: { type: stop.type, name: stop.pt.name, who: nc.name },
        hint: r.hint, near: r.near, ev: r.ev, km: round1(r.drivenM / 1000),
        elapsedS: Math.round((now - (r.clients[0].boardedAt || r.acceptedAt)) / 1000),
        remM: snap ? snap.rem : Math.round(hyp(st && st.pos ? st.pos : stop.pt, stop.pt)),
        remS: snap ? snap.remT : null, guided: !!snap,
        booking: r.booking ? { at: r.booking.at, label: r.booking.label } : null, punctual: r.punctual,
        incident: I ? {
          type: I.type, state: I.state,
          leftS: I.type === 'noshow' && I.state === 'waiting' ? Math.max(0, Math.round((I.until - now) / 1000)) : null,
          sinceS: Math.round((now - I.since) / 1000), from: I.from, to: I.to, quick: !!I.quick, slow: !!I.slow,
        } : null,
        jam: r.jam.count, lost: r.lost, fuelL: round2(r.fuelL),
        line: this.lastLine && now - this.lastLine.at < 12000 ? { who: this.lastLine.who, text: this.lastLine.text } : null,
        presse: r.clients.some((c) => c.profile.id === 'presse' && c.aboard) ? (() => { const c = r.clients.find((x) => x.profile.id === 'presse' && x.aboard); return { targetS: Math.round(c.tripS * 1.25), elapsedS: Math.round((now - c.boardedAt) / 1000 - (c.jamS || 0)) }; })() : null,
      };
    }
    return {
      t: 'vtc', v: this.ver, brand: BRAND, on: this.online, phase: this.phase, afterRide: this.goOffline, onBreak: this.onBreak,
      hazardKnown: this.hazardKnown,
      offer: o ? {
        id: o.id, kind: o.kind, category: o.category, client: this._clientView(o.clients[0]), clients: o.clients.map((c) => this._clientView(c)),
        pickup: o.stops[0].pt, dest: o.stops[o.stops.length - 1].pt, via: o.via || null, stops: o.stops.map((s) => ({ type: s.type, name: s.pt.name, who: o.clients[s.c].name })),
        approachM: o.approachM, approachS: o.approachS, tripM: o.tripM, tripS: o.tripS, price: o.price, surge: o.surge.label || '', event: o.event || '',
        booking: o.booking || null, lost: o.lost || null, expiresIn: Math.max(0, o.expiresAt - now), ttl: this.cfg.offerTtlS * 1000,
      } : null,
      ride,
      last: this.phase === 'done' ? this.last : null,
      today: this.today(now),
      totals: {
        rides: T.rides, earnings: T.earnings, tips: T.tips, bonuses: T.bonuses, km: T.km, net: T.net,
        rating: T.ratings ? round2(T.ratingSum / T.ratings) : T.rides ? round2(T.ratingSum / T.rides) : null, cancelled: T.cancelled,
        acceptRate: offered ? Math.round((T.accepted / offered) * 100) : null,
      },
      challenges: [
        { ...CHALLENGES[0], progress: S.clean },
        { ...CHALLENGES[1], progress: S.perfect },
        { ...CHALLENGES[2], progress: Math.min(CHALLENGES[2].goal, dToday.rides), done: !!dToday.bonusDone },
      ],
      week: { key: W.key, objectives: W.objectives },
      career: this.career(now),
      finance: this.finance(now),
      service: this.service(),
      events: ctx.events.map((e) => ({ id: e.id, label: e.label, detail: e.detail || '' })),
      demand: round2(ctx.demand),
      bookings: this.data.bookings.map((b) => ({ id: b.id, at: b.booking.at, label: b.booking.label, client: this._clientView(b.clients[0]), pickup: b.stops[0].pt.name, dest: b.stops[b.stops.length - 1].pt.name, price: b.price, category: b.category, leftS: st ? Math.round(this._bookingRealLeftS(b, st)) : null })),
      history: this.data.history.slice(0, 20),
    };
  }
}

// ------------------------------------------------------------------ sons : server/vtcsounds.js (synthèse, ou fichiers
// déposés dans server/sounds/vtc/)
const { synth: synthSound, soundFiles } = require('./vtcsounds');

module.exports = { Vtc, BRAND, CFG, FARE, SURGE, CHALLENGES, buildPlaces, roadPointNear, placeWeight, fareOf, rateRide, commentFor, surgeAt, euros, eurosVoice, hhmm, synthSound, soundFiles, dayKey, homeAddressPoint, sitePointNear };
