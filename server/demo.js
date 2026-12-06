'use strict';
// Simulateur de trajet pour le mode Démo.
// Produit des paquets au MÊME format que le plugin C++ (voir plugin/roaddeck_telemetry.cpp),
// afin que le serveur et l'appli traitent la démo exactement comme le jeu.

const K = 15; // compression : 1 s réelle = 15 s de jeu (distances « jeu » idem)

const JOBS = [
  { sc: 'Lyon', sco: 'Entrepôts Rhodan', dc: 'Lille', dco: 'Coopérative Septentrion', cargo: 'Pièces automobiles', mass: 18400, inc: 14250, km: 690 },
  { sc: 'Lille', sco: 'Coopérative Septentrion', dc: 'Strasbourg', dco: 'Brasserie de l’Ill', cargo: 'Malt en sacs', mass: 22600, inc: 11380, km: 525 },
  { sc: 'Strasbourg', sco: 'Brasserie de l’Ill', dc: 'Bordeaux', dco: 'Chais Garonne', cargo: 'Bouteilles vides', mass: 9800, inc: 19920, km: 940 },
  { sc: 'Bordeaux', sco: 'Chais Garonne', dc: 'Marseille', dco: 'Docks Phocéens', cargo: 'Vin en palettes', mass: 16100, inc: 13470, km: 645 },
  { sc: 'Marseille', sco: 'Docks Phocéens', dc: 'Lyon', dco: 'Entrepôts Rhodan', cargo: 'Conteneur frigorifique', mass: 24300, inc: 9860, km: 315 },
];

// Vitesse cible par rapport : seuils de passage (km/h) pour 12 rapports.
const GEAR_UP = [0, 6, 11, 16, 22, 28, 35, 43, 51, 60, 69, 79, 200];

// Boucle de ~27 km sur de vraies routes de la carte « Île-de-France Map » (Vincennes, Rosny,
// Champigny, Créteil), extraite du graphe routier public d'idf-map.fr (coordonnées monde x / z).
function loadIdfRoute() {
  try {
    const pts = require('./demo-route-idf.json');
    if (Array.isArray(pts) && pts.length > 10) {
      const out = pts.map(([x, z]) => ({ x, z }));
      const a = out[0], b = out[out.length - 1];
      if (Math.hypot(a.x - b.x, a.z - b.z) < 1) out.pop(); // boucle fermée : pas de doublon
      return out;
    }
  } catch {}
  return null;
}

function buildRoute(custom) {
  let pts = custom || loadIdfRoute();
  const loop = !custom;
  if (!pts) {
    // Repli : boucle fermée irrégulière (~28 km) synthétique
    pts = [];
    const N = 1400;
    for (let i = 0; i < N; i++) {
      const t = (i / N) * Math.PI * 2;
      const r = 4200 * (1 + 0.22 * Math.sin(3 * t) + 0.08 * Math.cos(7 * t + 1) + 0.03 * Math.sin(17 * t));
      pts.push({ x: r * Math.cos(t) + 51000, z: -r * Math.sin(t) * 0.75 + 12000 });
    }
  }
  const N = pts.length;
  // Longueurs cumulées
  const seg = [];
  let total = 0;
  for (let i = 0; i < (loop ? N : N - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % N];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    seg.push({ a, b, s0: total, len });
    total += len;
  }
  return { seg, total, loop };
}

class DemoSim {
  constructor() {
    this.loopRoute = buildRoute();
    this.route = this.loopRoute;
    this.pathId = null;    // itinéraire de guidage suivi (sinon : boucle de démo)
    this.arrived = false;
    this.s = 0;            // abscisse curviligne (m)
    this.v = 0;            // m/s
    this.gameSec = (2 * 24 + 7) * 3600 + 40 * 60; // mercredi 07:40
    this.odo = 184_322;    // km
    this.fuelCap = 900;
    this.fuel = 612;
    this.wear = { en: 0.031, tr: 0.024, ca: 0.042, ch: 0.057, wh: 0.066, tbo: 0.018, tch: 0.022, twh: 0.035 };
    this.jobIdx = 0;
    this.stopTimer = 0;
    this.lap = 0;
    this.lastLapS = 0;
    this.newJob();
  }

  newJob() {
    const j = JOBS[this.jobIdx % JOBS.length];
    this.jobIdx++;
    this.job = j;
    this.navDist = j.km * 1000;
    this.deadline = Math.floor(this.gameSec / 60) + Math.round((j.km / 62) * 60 * 1.7) + 180;
    this.cargoDamage = 0;
  }

  // Suit un itinéraire de guidage (polyligne plate [x0,z0,x1,z1,...]) au lieu de la boucle
  followPath(flat, id) {
    const pts = [];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const p = { x: flat[i], z: flat[i + 1] };
      const q = pts[pts.length - 1];
      if (!q || Math.hypot(p.x - q.x, p.z - q.z) > 0.3) pts.push(p);
    }
    if (pts.length < 2) return;
    this.route = buildRoute(pts);
    this.s = 0;
    this.pathId = id;
    this.arrived = false;
  }
  // Retour sur la boucle, au point le plus proche de la position actuelle
  followLoop() {
    if (this.route === this.loopRoute) return;
    const here = this.sample(this.s);
    this.route = this.loopRoute;
    let best = 0, bd = Infinity;
    for (const g of this.route.seg) {
      const d = Math.hypot(g.a.x - here.x, g.a.z - here.z);
      if (d < bd) { bd = d; best = g.s0; }
    }
    this.s = best;
    this.lap = Math.floor(this.s / this.route.total);
    this.pathId = null;
    this.arrived = false;
  }
  position() { return this.sample(this.s); }

  // Position + cap au point s
  sample(s) {
    const { seg, total, loop } = this.route;
    s = loop ? ((s % total) + total) % total : Math.max(0, Math.min(total - 0.01, s));
    // recherche dichotomique
    let lo = 0, hi = seg.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (seg[mid].s0 <= s) lo = mid; else hi = mid - 1;
    }
    const g = seg[lo];
    const f = g.len ? (s - g.s0) / g.len : 0;
    const x = g.a.x + (g.b.x - g.a.x) * f;
    const z = g.a.z + (g.b.z - g.a.z) * f;
    const dx = g.b.x - g.a.x, dz = g.b.z - g.a.z;
    // Convention ETS2 : cap 0 = nord (-z), croissant dans le sens antihoraire, en [0,1)
    let hd = Math.atan2(-dx, -dz) / (2 * Math.PI);
    if (hd < 0) hd += 1;
    return { x, z, hd };
  }

  // Courbure signée (rad/m) autour de s ; > 0 = virage à gauche
  curvature(s, span = 60) {
    const a = this.sample(s - span).hd, b = this.sample(s + span).hd;
    let d = b - a;
    if (d > 0.5) d -= 1;
    if (d < -0.5) d += 1;
    return (d * 2 * Math.PI) / (2 * span);
  }

  zoneLimitKmh(s) {
    const total = this.route.total;
    if (!this.route.loop) {
      const k = Math.abs(this.curvature(s, 40));
      return k > 0.012 ? 30 : k > 0.006 ? 45 : k > 0.0035 ? 60 : k > 0.002 ? 70 : 90;
    }
    const p = (((s % total) + total) % total) / total;
    if (p > 0.30 && p < 0.36) return 50;   // traversée de bourg
    if (p > 0.62 && p < 0.66) return 70;
    const k = Math.abs(this.curvature(s, 120));
    if (k > 0.004) return 60;
    if (k > 0.0022) return 70;
    return 90;
  }

  step(dt) {
    dt = Math.min(dt, 0.25);
    const total = this.route.total;
    const kmh = this.v * 3.6;

    // Arrêt « péage » au début de chaque tour
    const lapNow = Math.floor(this.s / total);
    if (this.route.loop && lapNow !== this.lap) {
      this.lap = lapNow;
      this.stopTimer = 9;
    }

    const limHere = this.zoneLimitKmh(this.s);
    const limAhead = Math.min(this.zoneLimitKmh(this.s + 150), this.zoneLimitKmh(this.s + 300));
    let target = Math.min(limHere, limAhead + 5, 87);
    if (!this.route.loop && this.s >= total - 30) {
      target = Math.min(target, 15); // fin de l'itinéraire : arrêt à destination
      if (this.s >= total - 4) { target = 0; this.arrived = true; }
    }
    if (this.stopTimer > 0) {
      target = 0;
      if (kmh < 1) this.stopTimer -= dt;
    }
    const cruise = target >= 80 && kmh > 72 && this.stopTimer <= 0;

    const err = target / 3.6 - this.v;
    const acc = Math.max(-2.2, Math.min(0.75, err * 0.45));
    this.v = Math.max(0, this.v + acc * dt);
    this.s += this.v * dt;
    if (!this.route.loop && this.s > total) { this.s = total; this.v = 0; }

    // Rapport et régime
    let gear = 0;
    let rpm = 620;
    if (this.v > 0.3 || target > 0) {
      const k2 = this.v * 3.6;
      gear = 1;
      while (gear < 12 && k2 >= GEAR_UP[gear]) gear++;
      const lo = GEAR_UP[gear - 1], hi = gear === 12 ? 100 : GEAR_UP[gear];
      rpm = 1000 + Math.max(0, Math.min(1, (k2 - lo) / (hi - lo))) * 520;
      if (k2 < 3) rpm = 800 + k2 * 60;
      rpm += Math.sin(Date.now() / 300) * 8;
    }

    // Distances « jeu »
    const gameMeters = this.v * dt * K;
    this.gameSec += dt * K;
    this.odo += gameMeters / 1000;
    this.navDist -= gameMeters;
    const consLkm = 0.29 + Math.max(0, acc) * 0.25 + (cruise ? -0.02 : 0.03);
    this.fuel = Math.max(40, this.fuel - (gameMeters / 1000) * consLkm);
    if (this.fuel <= 41) this.fuel = this.fuelCap * 0.95; // plein virtuel
    for (const k of Object.keys(this.wear)) this.wear[k] = Math.min(0.6, this.wear[k] + gameMeters * 1.5e-9);
    if (this.navDist <= 0) this.newJob();

    const pos = this.sample(this.s);
    const turnAhead = this.curvature(this.s + 90, 50);
    const blinkL = turnAhead > 0.0045 && kmh < 75;
    const blinkR = turnAhead < -0.0045 && kmh < 75;
    const blinkPhase = Math.floor(Date.now() / 400) % 2 === 0;

    const gameMin = Math.floor(this.gameSec / 60);
    const hour = Math.floor(gameMin / 60) % 24;
    const night = hour < 7 || hour >= 20;
    const avgSpeed = 19; // m/s, pour l'estimation du temps restant
    const consAvg = 0.31 + Math.sin(this.s / 4000) * 0.015;

    return {
      v: 1, game: 'demo', n: 0, p: 0,
      gt: gameMin,
      rs: 540 - (gameMin % 540),
      ts: K,
      spd: this.v, rpm, g: gear, cc: cruise ? 85 / 3.6 : 0,
      thr: acc > 0 ? Math.min(1, acc / 0.75) : 0, brk: acc < -0.3 ? Math.min(1, -acc / 2.2) : 0,
      lim: limHere / 3.6, nd: Math.max(0, this.navDist), nt: Math.max(0, this.navDist / avgSpeed),
      fuel: this.fuel, frng: this.fuel / consAvg, fcon: consAvg, fw: this.fuel < this.fuelCap * 0.15 ? 1 : 0, adb: 61,
      x: pos.x, y: 42, z: pos.z, hd: pos.hd,
      bl: blinkL ? 1 : 0, br: blinkR ? 1 : 0, bll: blinkL && blinkPhase ? 1 : 0, brl: blinkR && blinkPhase ? 1 : 0,
      hz: this.hazardAtEnd && this.arrived && this.v < 0.3 ? 1 : 0, // feux de détresse : arrêt d'une course VTC
      lp: night ? 1 : 0, lb: night ? 1 : 0, hb: 0, bc: 0,
      pb: this.v < 0.1 && this.stopTimer <= 0 && target === 0 ? 1 : 0, mb: 0, ret: acc < -0.5 ? 2 : 0,
      eng: 1, ele: 1, wt: 86, op: 4.6, ap: 129, bat: 27.6,
      wear: { en: this.wear.en, tr: this.wear.tr, ca: this.wear.ca, ch: this.wear.ch, wh: this.wear.wh },
      odo: this.odo,
      truck: { brand: 'Atlas', name: 'Série R 500', plate: 'RD-427-DM', fcap: this.fuelCap, rpmMax: 2500, gf: 12, gr: 2 },
      trl: { con: 1, name: 'Semi-remorque fourgon', brand: '', cd: this.cargoDamage, bo: this.wear.tbo, ch: this.wear.tch, wh: this.wear.twh },
      job: {
        on: 1, sc: this.job.sc, sco: this.job.sco, dc: this.job.dc, dco: this.job.dco, cargo: this.job.cargo,
        mass: this.job.mass, inc: this.job.inc, dl: this.deadline, km: this.job.km, ld: 1, sp: 0, mkt: 'freight_market',
        cd: this.cargoDamage,
      },
    };
  }
}

module.exports = { DemoSim };
