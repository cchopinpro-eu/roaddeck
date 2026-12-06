'use strict';
// RoadDeck - guidage : itinéraire actif, progression du camion le long de la polyligne,
// détection de sortie d'itinéraire (recalcul automatique) et arrivée.

const { pointAt } = require('./router');

const OFF_ROUTE_M = 45;        // écart à partir duquel on se considère hors itinéraire
const OFF_ROUTE_MS = 3500;     // ... pendant au moins ce temps
const RECALC_MIN_MS = 6000;    // pas plus d'un recalcul toutes les 6 s
const ARRIVE_M = 30;           // distance restante pour « arrivé »
const ARRIVE_NEAR_END_M = 600; // arrivée « à proximité » : seulement dans les derniers 600 m de l'itinéraire
const ARRIVED_CLEAR_MS = 20000;
// Suivi le long de l'itinéraire : là où l'itinéraire repasse au même endroit vu de dessus (bretelle en boucle qui
// passe sur un pont au-dessus de la route qu'on vient de quitter, échangeur), on garde le passage attendu :
const JUMP_FREE_M = 80;        // avance libre par rapport à la dernière position connue...
const JUMP_PEN_PER_M = 0.05;   // ... au-delà, pénalité (m d'écart équivalent par m de saut en avant)
const ALT_TOL_M = 3;           // altitude (graphe généré) : écart toléré...
const ALT_PEN_PER_M = 6;       // ... puis pénalité par mètre (un pont passe 5 à 8 m au-dessus)
const ALT_TRUST_M = 4;         // altitude utilisée seulement si un point proche de l'itinéraire est à la bonne hauteur

class Guidance {
  constructor(router, onChange) {
    this.router = router;
    this.onChange = onChange || (() => {});
    this.ver = 0;
    this.reset();
  }

  reset() {
    this.active = false;
    this.dest = null;          // { x, z, name, source, key? }
    this.route = null;
    this.s = 0;
    this.off = 0;
    this.offSince = 0;
    this.lastRecalc = 0;
    this.status = 'idle';      // idle | ok | off | recalc | arrived | error
    this.error = '';
    this.arrivedAt = 0;
    this.recalcs = 0;
  }

  // Démarre (ou redémarre) le guidage vers dest depuis la position pos {x, z, hd}
  start(dest, pos) {
    if (!this.router.ready) return { ok: false, error: 'Graphe routier pas encore chargé' };
    const r = this.router.route(pos, dest);
    if (!r.ok) return r;
    this.reset();
    this.active = true;
    this.dest = { x: dest.x, z: dest.z, name: dest.name || 'Destination', source: dest.source || 'user', key: dest.key || null };
    this._setRoute(r, 'ok');
    return r;
  }

  stop() {
    const was = this.active;
    this.reset();
    this.ver++;
    if (was) this.onChange('stop');
  }

  _setRoute(r, status) {
    this.route = r;
    this.s = 0;
    this.off = 0;
    this.offSince = 0;
    this.status = status;
    this.ver++;
    this.onChange('route');
  }

  // Projection de la position sur l'itinéraire, dans une fenêtre autour de la progression actuelle
  _project(x, z, hd, y) {
    const { pts, cum, ys } = this.route;
    const useAlt = ys && Number.isFinite(y);
    const cands = [];
    let minDy = Infinity;
    const n = cum.length;
    const sMin = this.s - 60, sMax = this.s + 600;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= sMin) lo = m; else hi = m; }
    let best = null;
    const hv = Number.isFinite(hd) ? [-Math.sin(hd * 2 * Math.PI), -Math.cos(hd * 2 * Math.PI)] : null;
    for (let i = lo; i < n - 1 && cum[i] <= sMax; i++) {
      const x0 = pts[2 * i], z0 = pts[2 * i + 1], dx = pts[2 * i + 2] - x0, dz = pts[2 * i + 3] - z0;
      const L2 = dx * dx + dz * dz;
      if (!L2) continue;
      let t = ((x - x0) * dx + (z - z0) * dz) / L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(x - x0 - dx * t, z - z0 - dz * t);
      let score = d;
      if (hv) {
        const cos = (hv[0] * dx + hv[1] * dz) / Math.sqrt(L2);
        if (cos < -0.3) score += 40; // segment parcouru dans l'autre sens (route qui repasse au même endroit)
      }
      const s = cum[i] + t * (cum[i + 1] - cum[i]);
      if (s - this.s > JUMP_FREE_M) score += (s - this.s - JUMP_FREE_M) * JUMP_PEN_PER_M;
      const dy = useAlt ? Math.abs(ys[i] + (ys[i + 1] - ys[i]) * t - y) : NaN;
      if (d < 25 && dy < minDy) minDy = dy;
      cands.push({ score, d, s, dy });
    }
    const alt = useAlt && minDy <= ALT_TRUST_M;
    for (const c of cands) {
      if (alt && c.dy > ALT_TOL_M) c.score += (c.dy - ALT_TOL_M) * ALT_PEN_PER_M;
      if (!best || c.score < best.score) best = c;
    }
    return best;
  }

  // À appeler à chaque tick avec la position du camion ; renvoie l'état compact pour l'appli
  update(pos, now = Date.now()) {
    if (!this.active || !this.route) return null;
    const r = this.route;
    if (this.status === 'arrived') {
      if (now - this.arrivedAt > (this.dest.source === 'demo' ? 7000 : ARRIVED_CLEAR_MS)) { this.stop(); return null; }
      return this.snapshot();
    }
    if (!(pos && (pos.x || pos.z))) return this.snapshot();
    const p = this._project(pos.x, pos.z, pos.hd, pos.y);
    if (p) {
      this.off = p.d;
      if (p.d < OFF_ROUTE_M) this.s = Math.max(this.s - 30, p.s); // pas de recul brutal
    } else this.off = Infinity;

    if (this.off >= OFF_ROUTE_M) {
      if (!this.offSince) this.offSince = now;
      if (this.status === 'ok') this.status = 'off';
      if (now - this.offSince > OFF_ROUTE_MS && now - this.lastRecalc > RECALC_MIN_MS) {
        this.lastRecalc = now;
        // l'itinéraire précédent est favorisé : évite de basculer d'une variante à l'autre à chaque recalcul
        const prefer = r.edgeIds ? new Set(r.edgeIds) : null;
        const nr = this.router.ready ? this.router.route(pos, this.dest, { prefer }) : { ok: false };
        if (nr.ok) {
          this.recalcs++;
          this._setRoute(nr, 'recalc');
          this.recalcAt = now;
        }
      }
    } else {
      this.offSince = 0;
      if (this.status === 'off' || (this.status === 'recalc' && now - (this.recalcAt || 0) > 2500)) this.status = 'ok';
    }

    // arrivée : au bout de l'itinéraire, ou tout près de la destination... mais seulement dans les derniers 600 m de
    // l'itinéraire (sinon un itinéraire qui longe la destination, sur l'autre chaussée ou sous un pont, avant d'y revenir
    // par l'échangeur suivant, s'arrêtait là)
    if (r.length - this.s < ARRIVE_M || (this.s > Math.max(r.length * 0.5, r.length - ARRIVE_NEAR_END_M) && Math.hypot(pos.x - this.dest.x, pos.z - this.dest.z) < 15)) {
      this.status = 'arrived';
      this.arrivedAt = now;
      this.s = r.length;
      this.onChange('arrived');
    }
    return this.snapshot();
  }

  // État compact diffusé ~20 fois par seconde
  snapshot() {
    if (!this.active || !this.route) return null;
    const r = this.route;
    const s = Math.min(this.s, r.length);
    const [, , i] = pointAt(r.pts, r.cum, s);
    const f = (s - r.cum[i]) / ((r.cum[i + 1] - r.cum[i]) || 1);
    const tAt = r.tcum[i] + (r.tcum[Math.min(i + 1, r.tcum.length - 1)] - r.tcum[i]) * Math.max(0, Math.min(1, f));
    let ni = r.maneuvers.findIndex((m) => m.s > s + 2);
    if (ni < 0) ni = r.maneuvers.length - 1;
    return {
      v: this.ver,
      st: this.status,
      s: Math.round(s * 10) / 10,
      rem: Math.round(r.length - s),
      remT: Math.round(Math.max(0, r.timeS - tAt)),
      off: Number.isFinite(this.off) ? Math.round(this.off) : 9999,
      ni,
    };
  }

  // Itinéraire complet pour l'appli (envoyé à chaque changement)
  routeMessage() {
    if (!this.active || !this.route) return { t: 'route', v: this.ver, active: false };
    const r = this.route;
    const m = {
      t: 'route', v: this.ver, active: true,
      dest: this.dest,
      length: Math.round(r.length), timeS: Math.round(r.timeS),
      pts: r.pts.map((n) => Math.round(n * 10) / 10),
      cum: r.cum.map((n) => Math.round(n * 10) / 10),
      maneuvers: r.maneuvers,
      computeMs: Math.round(r.computeMs * 10) / 10,
      recalcs: this.recalcs,
    };
    // compléments d'affichage (anneaux des ronds-points : InGame.routeRings, server/ingame.js)
    if (this.decorate) { try { this.decorate(m, r); } catch {} }
    return m;
  }
}

module.exports = { Guidance };
