'use strict';
// Pack « radars » : radars et alertes de conduite (docs/radars.md).
//
// Alertes tirées de la télémétrie (état normalisé de index.js) :
//   - excès de vitesse au-dessus de la limite + seuil réglable (tenu 2 s ; une alerte par épisode, un rappel au plus) ;
//   - changement de limitation (valeur stable 1,5 s, en roulant) ;
//   - carburant bas (< 15 % ou voyant du jeu) puis réserve (< 7 %), avec la station-service la plus proche par la route
//     (stations des données de carte : data/map/<monde>/poi.json, sinon prefabs de stations du graphe) ;
//   - pause : canal « prochain repos obligatoire » du jeu (minutes du jeu), à 2 h, 30 min et à l'échéance ;
//   - dégâts : choc (usure cabine / châssis / moteur qui monte d'au moins 1 % d'un coup), camion endommagé à 20 %,
//     cargaison abîmée à 5 % ;
//   - feux éteints la nuit (heure du jeu 21 h - 6 h, en roulant, 10 s).
// Radars : les données de carte extraites n'en contiennent pas (ni le graphe, ni poi.json). Liste locale
// data/radars-idf.json (créée vide), complétée depuis l'appli (« Radar ici » : position et sens de marche courants).
// Alerte sonore et vocale à 400 m, seulement dans le sens de la marche (radar devant, cap compatible).
//
// Tout dépend d'entrées injectées (horloge, voix, stations) : test/radars.js rejoue les cas sans le jeu.

const fs = require('fs');
const U = require('./extras-util');

const CFG = {
  approachM: 400,           // alerte radar à 400 m
  aheadDeg: 35,             // radar dans un cône de ± 35° devant le camion
  radarHdDeg: 60,           // sens du radar compatible avec la marche (± 60°)
  passM: 25,                // radar « passé » à moins de 25 m (ou derrière)
  forgetM: 600,             // l'alerte d'un radar est réarmée au-delà de 600 m
  dupM: 40,                 // signalement en double : un radar connu à moins de 40 m dans le même sens
  overHoldS: 2,             // excès tenu 2 s avant l'alerte
  overEndS: 5,              // fin d'épisode : 5 s sous la limite + seuil
  overRepeatS: 45,          // rappel au plus une fois, 45 s après la première alerte
  limitStableS: 1.5,
  limitMinGapS: 6,
  fuelLow: 0.15, fuelReserve: 0.07, fuelReset: 0.3,
  restWarnMin: [120, 30],   // minutes du jeu avant le repos obligatoire
  crashJump: 0.01,          // choc : +1 % d'usure d'un coup
  wearWarn: 0.2,            // camion endommagé à 20 %
  cargoWarn: 0.05,          // cargaison abîmée à 5 %
  lightsS: 10, lightsRepeatS: 120,
  minKmh: 5,
};
const DEFAULTS = { voix: true, son: true, seuil: 5, limite: true, radars: true, carburant: true, pause: true, degats: true, feux: true };

class Radars {
  /**
   * @param {object} o
   * @param {string} [o.listFile]  liste des radars (data/radars-idf.json) ; null = en mémoire
   * @param {string} [o.file]      réglages et compteurs (data/radars-reglages.json) ; null = en mémoire
   * @param {(text: string, urgent?: boolean) => void} [o.say]   voix (PC + appli)
   * @param {(name: string) => void} [o.sound]                    son court (« radar », « alerte »)
   * @param {(view: object, why: string) => void} [o.onChange]   diffusion
   * @param {(ev: object) => void} [o.onEvent]                    infractions et chocs (carnet de bord)
   * @param {() => object[]} [o.stations]                         stations-service {x, z, city}
   * @param {object} [o.router]                                   distances par la route (stations)
   * @param {() => string} [o.world]                              monde de carte actif (idf, europe)
   */
  constructor(o = {}) {
    this.listFile = o.listFile || null;
    this.createList = o.createList !== false;   // liste vide créée au démarrage (serveur principal) ; sinon au premier signalement
    this.file = o.file || null;
    this.say = o.say || (() => {});
    this.sound = o.sound || (() => {});
    this.onChange = o.onChange || (() => {});
    this.onEvent = o.onEvent || (() => {});
    this.stations = o.stations || (() => []);
    this.router = o.router || null;
    this.world = o.world || (() => 'idf');
    this.mode = o.mode || (() => 'live');   // 'live' (jeu) ou 'demo' : le bandeau d'alerte de l'appli ne s'affiche qu'en direct
    this.log = o.log || (() => {});
    this.cfg = { ...CFG, ...(o.cfg || {}) };
    const saved = this.file ? U.readJson(this.file, {}) : {};
    this.settings = { ...DEFAULTS, ...(saved.settings || {}) };
    this.stats = { alerts: 0, infractions: 0, radarPasses: 0, flashed: 0, ...(saved.stats || {}) };
    this.list = this._loadList();
    this.reset();
  }

  reset() {
    this.last = null;            // dernière entrée (vitesse, usure...)
    this.over = { since: 0, under: 0, alerted: 0, reminded: false, max: 0, start: 0, lim: 0 };
    this.lim = { shown: 0, cand: 0, candSince: 0, lastAt: 0 };
    this.fuel = { level: 0 };    // 0 normal, 1 bas, 2 réserve
    this.rest = { warned: new Set(), last: null };
    this.wear = { truck: false, cargo: false };
    this.lights = { since: 0, lastAt: 0 };
    this.radar = new Map();      // id -> { alerted, passed }
    this.next = null;            // radar devant { id, d, lim }
    this.alert = null;           // dernière alerte { kind, text, at }
    this.station = null;         // station la plus proche (carburant bas)
    this.recent = [];            // 8 dernières alertes
    this.speeding = false;
    this.beatAt = 0;
    this.ver = 0;
  }

  // ---------------------------------------------------------------- persistance
  _loadList() {
    if (!this.listFile) return [];
    let j = U.readJson(this.listFile, null);
    if (!j && !this.createList) return [];
    if (!j) {
      j = { format: 'roaddeck-radars', version: 1, note: 'Radars signalés depuis l’appli RoadDeck (bouton « Radar ici »). Coordonnées du jeu (x, z), cap du sens de marche (hd, fraction de tour), limite en km/h.', radars: [] };
      try { U.writeJson(this.listFile, j, 1); } catch (e) { this.log(`[RADARS] création de la liste impossible : ${e.message}`); }
    }
    return (Array.isArray(j.radars) ? j.radars : []).filter((r) => r && Number.isFinite(r.x) && Number.isFinite(r.z));
  }
  _saveList() {
    if (!this.listFile) return;
    const j = U.readJson(this.listFile, {}) || {};
    j.format = 'roaddeck-radars'; j.version = 1; j.radars = this.list;
    try { U.writeJson(this.listFile, j, 1); } catch (e) { this.log(`[RADARS] enregistrement impossible : ${e.message}`); }
  }
  _save() {
    if (!this.file) return;
    try { U.writeJson(this.file, { settings: this.settings, stats: this.stats }); } catch (e) { this.log(`[RADARS] réglages non enregistrés : ${e.message}`); }
  }
  _changed(why) { this.ver++; try { this.onChange(this.view(), why); } catch (e) { this.log(`[RADARS] diffusion : ${e.message}`); } }

  // ---------------------------------------------------------------- alertes
  _alert(kind, text, o = {}) {
    const now = this._now || Date.now();
    // gt : heure du jeu (minutes) au moment de l'alerte, affichée dans « Alertes récentes » comme l'en-tête de l'appli
    const gt = Number.isFinite(this._gt) ? this._gt : null;
    this.alert = { kind, text: o.display || text, at: now, gt, level: o.level || 'warn' };
    this.recent.unshift({ kind, text: o.display || text, at: now, gt, level: o.level || 'warn' });
    if (this.recent.length > 8) this.recent.length = 8;
    this.stats.alerts++;
    if (this.settings.son && o.sound) this.sound(o.sound);
    if (this.settings.voix && text) this.say(text, !!o.urgent);
    this.log(`[RADARS] ${kind} : ${o.display || text}`);
    this._changed(kind);
  }
  _event(ev) { try { this.onEvent({ ...ev, at: this._now || Date.now() }); } catch {} }

  tick(s, now = Date.now()) {
    this._now = now;
    this._gt = s && Number.isFinite(s.gameTime) && s.gameTime > 0 ? s.gameTime : null;
    if (!s || s.paused) { this.last = s ? { ...this.last, paused: true } : this.last; return; }
    const pos = s.pos || {};
    if (!pos.x && !pos.z) return;
    const v = s.speedKmh || 0;
    this.pos = { x: pos.x, z: pos.z };
    this._speed(s, v, now);
    if (this.settings.limite) this._limit(s, v, now);
    if (this.settings.carburant) this._fuel(s, now);
    if (this.settings.pause) this._rest(s);
    if (this.settings.degats) this._damage(s, now);
    if (this.settings.feux) this._lights(s, v, now);
    if (this.settings.radars) this._radars(s, v, now);
    this.last = { wear: { ...(s.wear || {}) }, cargo: s.job ? s.job.cargoDamage || 0 : 0, at: now, fuel: s.fuel ? s.fuel.l : 0 };
    // rafraîchissement : radar devant ou excès en cours -> 2 fois par seconde ; sinon toutes les 10 s
    const hot = this.next || this.speeding;
    if (now - this.beatAt > (hot ? 500 : 10000)) { this.beatAt = now; this._changed('tick'); }
  }

  _speed(s, v, now) {
    const O = this.over, lim = s.limitKmh || 0, tol = U.clamp(+this.settings.seuil || 0, 0, 30);
    const over = lim > 0 && v > lim + tol;
    if (over) {
      O.under = 0;
      if (!O.since) { O.since = now; O.start = now; O.max = 0; O.lim = lim; }
      O.max = Math.max(O.max, v - lim);
      if (!O.alerted && now - O.since >= this.cfg.overHoldS * 1000) {
        O.alerted = now;
        this.speeding = true;
        this._alert('vitesse', `Attention, vous roulez à ${U.nombre(v)}. La vitesse est limitée à ${U.nombre(lim)}.`, { sound: 'alerte', display: `Excès de vitesse : ${Math.round(v)} km/h pour ${lim}`, level: 'danger' });
      } else if (O.alerted && !O.reminded && now - O.alerted >= this.cfg.overRepeatS * 1000) {
        O.reminded = true;
        this._alert('vitesse', `Toujours trop vite : limite à ${U.nombre(lim)}.`, { display: `Toujours au-dessus de ${lim} km/h`, level: 'danger' });
      }
    } else if (O.since) {
      if (!O.under) O.under = now;
      if (now - O.under >= this.cfg.overEndS * 1000 || lim === 0) {
        const durS = (O.under - O.start) / 1000;
        if (O.alerted) {
          this.stats.infractions++;
          this._event({ kind: 'exces', label: `Excès de vitesse : +${Math.round(O.max)} km/h (limite ${O.lim})`, over: Math.round(O.max), lim: O.lim, durS: Math.round(durS), x: s.pos.x, z: s.pos.z });
          this._save();
        }
        this.over = { since: 0, under: 0, alerted: 0, reminded: false, max: 0, start: 0, lim: 0 };
        if (this.speeding) { this.speeding = false; this._changed('vitesse-fin'); }
      }
    }
  }

  _limit(s, v, now) {
    const L = this.lim, lim = s.limitKmh || 0;
    if (lim <= 0) { L.cand = 0; return; }
    if (lim !== L.cand) { L.cand = lim; L.candSince = now; return; }
    if (lim === L.shown || now - L.candSince < this.cfg.limitStableS * 1000) return;
    const first = !L.shown;
    L.shown = lim;
    // pas d'annonce au premier relevé, à l'arrêt, ni trop souvent (panneaux rapprochés)
    if (first || v < 15 || now - L.lastAt < this.cfg.limitMinGapS * 1000) return;
    L.lastAt = now;
    this._alert('limite', `Limitation à ${U.nombre(lim)}.`, { display: `Nouvelle limite : ${lim} km/h`, level: 'info' });
  }

  _fuel(s, now) {
    const f = s.fuel || {};
    if (!(f.cap > 0) || f.pct == null) return;
    const pct = f.pct;
    let lvl = pct < this.cfg.fuelReserve ? 2 : pct < this.cfg.fuelLow || f.warn ? 1 : 0;
    if (pct > this.cfg.fuelReset) { if (this.fuel.level) { this.fuel.level = 0; this.station = null; this._changed('carburant-ok'); } return; }
    if (lvl <= this.fuel.level) return;
    this.fuel.level = lvl;
    const st = this._nearestStation(s.pos);
    this.station = st;
    const range = f.rangeKm > 0 ? Math.round(f.rangeKm) : null;
    let text = lvl === 2 ? 'Réserve de carburant atteinte.' : 'Carburant bas.';
    if (range) text += ` Il reste environ ${U.nombre(range)} kilomètre${range > 1 ? 's' : ''} d’autonomie.`;
    if (st) text += ` Station la plus proche à ${U.distanceVoix(st.dist)}${st.city ? `, à ${st.city}` : ''}.`;
    const disp = `${lvl === 2 ? 'Réserve' : 'Carburant bas'} : ${Math.round(pct * 100)} %${range ? `, ${range} km d’autonomie` : ''}${st ? ` · station à ${st.dist < 1000 ? Math.round(st.dist / 10) * 10 + ' m' : U.km1(st.dist / 1000)}${st.city ? ` (${st.city})` : ''}` : ''}`;
    this._alert('carburant', text, { sound: 'alerte', display: disp, level: lvl === 2 ? 'danger' : 'warn' });
  }
  // Station la plus proche : 6 plus proches à vol d'oiseau, puis distance par la route (si le graphe est chargé)
  _nearestStation(pos) {
    let list = [];
    try { list = this.stations() || []; } catch {}
    if (!list.length || !pos) return null;
    const near = list.map((p) => ({ ...p, air: Math.hypot(p.x - pos.x, p.z - pos.z) })).sort((a, b) => a.air - b.air).slice(0, 6);
    let best = null;
    for (const p of near) {
      let d = p.air * 1.3, routed = false;
      if (this.router && this.router.ready) {
        try { const r = this.router.route(pos, { x: p.x, z: p.z }); if (r && r.ok) { d = r.length; routed = true; } } catch {}
      }
      if (!best || d < best.dist) best = { x: p.x, z: p.z, city: p.city || '', name: p.name || 'Station-service', dist: Math.round(d), routed };
    }
    return best;
  }

  _rest(s) {
    const rs = s.restStop;
    if (!Number.isFinite(rs) || rs === 0 && this.rest.last == null) return;
    const R = this.rest;
    if (R.last != null && rs > R.last + 60) R.warned.clear();   // repos pris : réarmement
    R.last = rs;
    for (const th of this.cfg.restWarnMin) {
      if (rs <= th && rs > 0 && !R.warned.has(th)) {
        // au démarrage déjà sous le seuil : une seule alerte, la plus proche
        for (const t of this.cfg.restWarnMin) if (t >= th) R.warned.add(t);
        const h = Math.floor(rs / 60), m = rs % 60;
        const left = h ? `${U.pluralVoix(h, 'heure', null, true)}${m >= 10 ? ` ${U.nombre(m, true)}` : ''}` : U.pluralVoix(rs, 'minute', null, true);
        const text = th >= 120 ? `Pensez à votre pause : il vous reste environ ${left} de conduite avant le repos obligatoire.` : `Repos obligatoire dans ${left}. Cherchez une aire de repos.`;
        this._alert('pause', text, { display: `Repos obligatoire dans ${h ? `${h} h ${String(m).padStart(2, '0')}` : `${rs} min`} (heure du jeu)`, level: th >= 120 ? 'info' : 'warn' });
        return;
      }
    }
    if (rs < 0 && !R.warned.has('over')) {
      R.warned.add('over');
      this._alert('pause', 'Temps de conduite dépassé : arrêtez-vous pour vous reposer.', { sound: 'alerte', display: 'Temps de conduite dépassé : repos nécessaire', level: 'danger' });
    }
  }

  _damage(s, now) {
    const w = s.wear || {}, L = this.last;
    const cur = Math.max(w.cabin || 0, w.chassis || 0, w.engine || 0);
    if (L && L.wear && !L.paused && now - L.at < 2000) {
      const prev = Math.max(L.wear.cabin || 0, L.wear.chassis || 0, L.wear.engine || 0);
      const jump = Math.max((w.cabin || 0) - (L.wear.cabin || 0), (w.chassis || 0) - (L.wear.chassis || 0), (w.engine || 0) - (L.wear.engine || 0));
      if (jump >= this.cfg.crashJump && cur > prev) {
        const pct = Math.max(1, Math.round(cur * 100));
        this._event({ kind: 'choc', label: `Choc : +${Math.round(jump * 1000) / 10} % de dégâts`, jump: U.round2(jump * 100), x: s.pos.x, z: s.pos.z });
        this._alert('degats', `Choc ! Le camion est endommagé à ${U.nombre(pct)} pour cent.`, { sound: 'alerte', display: `Choc : camion endommagé à ${pct} %`, level: 'danger', urgent: true });
        if (cur >= this.cfg.wearWarn) this.wear.truck = true;
        return;
      }
    }
    if (cur >= this.cfg.wearWarn && !this.wear.truck) {
      this.wear.truck = true;
      if (L) this._alert('degats', `Dégâts importants : le camion est endommagé à ${U.nombre(Math.round(cur * 100))} pour cent. Passez au garage.`, { display: `Camion endommagé à ${Math.round(cur * 100)} %`, level: 'warn' });
    } else if (cur < this.cfg.wearWarn * 0.5) this.wear.truck = false;
    const cargo = s.job && s.job.active ? s.job.cargoDamage || 0 : 0;
    if (cargo >= this.cfg.cargoWarn && !this.wear.cargo) {
      this.wear.cargo = true;
      this._alert('degats', `Attention, la cargaison est abîmée à ${U.nombre(Math.round(cargo * 100))} pour cent.`, { display: `Cargaison abîmée à ${Math.round(cargo * 100)} %`, level: 'warn' });
    } else if (cargo < 0.01) this.wear.cargo = false;
  }

  _lights(s, v, now) {
    const l = s.lights || {}, Lt = this.lights;
    const off = U.isNight(s.gameTime) && v > 15 && !l.low && !l.high;
    if (!off) { Lt.since = 0; return; }
    if (!Lt.since) Lt.since = now;
    if (now - Lt.since >= this.cfg.lightsS * 1000 && now - Lt.lastAt >= this.cfg.lightsRepeatS * 1000) {
      const first = !Lt.lastAt || now - Lt.lastAt > 600000;
      Lt.lastAt = now;
      if (first) this._event({ kind: 'feux', label: 'Feux éteints la nuit', x: s.pos.x, z: s.pos.z });
      this._alert('feux', 'Il fait nuit : allumez vos feux de croisement.', { display: 'Nuit : feux éteints', level: 'warn' });
    }
  }

  _radars(s, v, now) {
    const pos = s.pos, w = this.world();
    const [hx, hz] = U.headVec(pos.hd || 0);
    let next = null;
    for (const r of this.list) {
      if ((r.world || 'idf') !== w) continue;
      const dx = r.x - pos.x, dz = r.z - pos.z, d = Math.hypot(dx, dz);
      let st = this.radar.get(r.id);
      if (d > this.cfg.forgetM) { if (st) this.radar.delete(r.id); continue; }
      if (!st) { st = { alerted: false, passed: false, maxKmh: 0 }; this.radar.set(r.id, st); }
      if (st.passed) continue;
      const cos = d > 1 ? (dx * hx + dz * hz) / d : 1;
      const sameWay = r.hd == null || U.hdDiff(r.hd, pos.hd || 0) <= this.cfg.radarHdDeg;
      const lim = r.lim || s.limitKmh || 0;
      const ahead = sameWay && cos >= Math.cos((this.cfg.aheadDeg * Math.PI) / 180);
      if (st.alerted) st.maxKmh = Math.max(st.maxKmh, d < 80 ? v : 0);
      // radar passé : tout près, ou désormais derrière le camion
      if (st.alerted && (d <= this.cfg.passM || (cos < 0 && d < 80))) {
        st.passed = true;
        this.stats.radarPasses++;
        const at = Math.max(st.maxKmh, v);
        if (lim > 0 && at > lim + 5) {
          this.stats.flashed++;
          this.stats.infractions++;
          this._event({ kind: 'radar', label: `Radar : ${Math.round(at)} km/h pour ${lim}`, kmh: Math.round(at), lim, x: r.x, z: r.z });
          this._alert('flash', `Flashé à ${U.nombre(at)} kilomètres heure.`, { display: `Flashé : ${Math.round(at)} km/h pour ${lim}`, level: 'danger' });
        }
        this._save();
        continue;
      }
      if (!ahead || v < this.cfg.minKmh) continue;
      if (d <= this.cfg.approachM && !st.alerted) {
        st.alerted = true;
        const dd = Math.max(50, Math.round(d / 50) * 50);
        const fast = lim > 0 && v > lim + 2;
        const text = `Radar dans ${U.distanceVoix(dd)}${lim ? `, limité à ${U.nombre(lim)}` : ''}.${fast ? ' Ralentissez.' : ''}`;
        this._alert('radar', text, { sound: 'radar', display: `Radar à ${dd} m${lim ? ` · ${lim} km/h` : ''}`, level: fast ? 'danger' : 'warn', urgent: fast });
      }
      if (st.alerted && (!next || d < next.d)) next = { id: r.id, d: Math.round(d), lim: lim || null };
    }
    const had = !!this.next;
    this.next = next;
    if (had && !next) this._changed('radar-fin');
  }

  // ---------------------------------------------------------------- actions (API)
  // « Radar ici » : position et sens de marche courants
  report(s, body = {}, now = Date.now()) {
    if (!s || !s.pos || (!s.pos.x && !s.pos.z)) return { ok: false, error: 'position du camion inconnue' };
    const w = this.world();
    const hd = body.bothWays ? null : Number.isFinite(+s.pos.hd) ? U.round2(+s.pos.hd * 1000) / 1000 : null;
    const dup = this.list.find((r) => (r.world || 'idf') === w && Math.hypot(r.x - s.pos.x, r.z - s.pos.z) < this.cfg.dupM && (r.hd == null || hd == null || U.hdDiff(r.hd, hd) < 60));
    if (dup) return { ok: false, error: 'Un radar est déjà connu ici' };
    const lim = Number.isFinite(+body.lim) && +body.lim > 0 ? Math.round(+body.lim) : s.limitKmh > 0 ? s.limitKmh : null;
    const r = { id: `r${now.toString(36)}`, world: w, x: U.round1(s.pos.x), z: U.round1(s.pos.z), hd, lim, kind: 'fixe', added: new Date(now).toISOString() };
    this.list.push(r);
    this._saveList();
    this.radar.set(r.id, { alerted: true, passed: true, maxKmh: 0 });   // pas d'alerte pour le radar qu'on vient de poser
    this._alert('signal', 'Radar enregistré.', { display: `Radar enregistré${lim ? ` (${lim} km/h)` : ''}`, level: 'info' });
    return { ok: true, radar: r };
  }
  remove(id) {
    const i = this.list.findIndex((r) => r.id === id);
    if (i < 0) return { ok: false, error: 'radar inconnu' };
    this.list.splice(i, 1);
    this.radar.delete(id);
    this._saveList();
    this._changed('remove');
    return { ok: true };
  }
  setSettings(body = {}) {
    for (const k of Object.keys(DEFAULTS)) {
      if (!(k in body)) continue;
      if (k === 'seuil') { const x = +body.seuil; if (Number.isFinite(x)) this.settings.seuil = U.clamp(Math.round(x), 0, 30); }
      else this.settings[k] = !!body[k];
    }
    this._save();
    this._changed('settings');
    return { ok: true };
  }

  // ---------------------------------------------------------------- vue publique
  view(pos) {
    const w = this.world();
    const mine = this.list.filter((r) => (r.world || 'idf') === w);
    const p = pos || this.pos || null;
    const near = p ? mine.map((r) => ({ ...r, d: Math.round(Math.hypot(r.x - p.x, r.z - p.z)) })).sort((a, b) => a.d - b.d).slice(0, 30) : mine.slice(-30);
    return {
      t: 'radars', v: this.ver, live: this.mode() === 'live', settings: { ...this.settings }, stats: { ...this.stats },
      count: mine.length, radars: near, next: this.next, speeding: this.speeding,
      alert: this.alert, recent: this.recent, station: this.station, fuelLevel: this.fuel.level,
    };
  }
}

module.exports = { Radars, CFG, DEFAULTS };
