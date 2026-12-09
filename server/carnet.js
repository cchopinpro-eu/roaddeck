'use strict';
// Pack « carnet » : carnet de bord automatique (docs/carnet.md).
//
// Entrées (les plus récentes d'abord) :
//   - trajet    : départ, arrivée (villes du graphe), km, durée, temps en mouvement, vitesse moyenne et maximale,
//                 carburant consommé et consommation (L/100 km). Un trajet commence quand le camion roule (> 5 km/h) et
//                 se termine après 3 min à l'arrêt, moteur coupé 30 s, saut de position (ferry, téléportation) ou fin
//                 du direct (jeu fermé) ;
//   - livraison : mission du jeu terminée (fin du canal « job ») : cargaison, départ, arrivée, revenu, km, dégâts.
//                 Le plugin ne distingue pas livraison et annulation : livrée si au moins la moitié des km prévus a
//                 été parcourue depuis la prise de la mission, sinon « mission interrompue » ;
//   - vtc       : courses RoadDeck VTC, lues dans vtc.data.history (import au premier lancement compris) ;
//   - tournee / examen / lecon : packs livreur et auto-école (ajoutées par server/extras.js) ;
//   - plein     : carburant qui remonte d'au moins 3 L à l'arrêt (litres, coût estimé au prix réglable) ;
//   - infraction / choc : événements du pack radars (excès, passage au radar, feux éteints la nuit, choc) ;
//   - amende    : seulement si la télémétrie transmet un jour un champ « fine » (le plugin actuel ne le fait pas).
// Statistiques du jour, de la semaine (lundi -> dimanche) et totales ; 14 derniers jours pour les graphiques.
// Stockage data/carnet.json ; rotation : au-delà de 1500 entrées, les 500 plus anciennes partent dans
// data/carnet-archive-<date>.json (les totaux et les jours restent dans carnet.json).
// Enregistrement en direct seulement (jamais la démo).

const path = require('path');
const U = require('./extras-util');

const CFG = {
  moveKmh: 5, stopKmh: 2,
  stopEndS: 180,           // trajet terminé après 3 min à l'arrêt
  engineOffS: 30,
  jumpM: 400,              // saut de position en un pas (téléportation, ferry)
  minTripM: 300,           // trajets plus courts : ignorés
  refuelMinL: 3, refuelEndS: 5,
  maxEntries: 1500, archiveN: 500, keepDays: 400,
  vtcEveryS: 5,
};
const TYPES = { trajet: 'Trajet', livraison: 'Livraison', vtc: 'Course VTC', tournee: 'Tournée de livraison', examen: 'Examen du permis', lecon: 'Leçon de conduite', plein: 'Plein', infraction: 'Infraction', choc: 'Choc', amende: 'Amende' };
const emptyAgg = () => ({ km: 0, durS: 0, moveS: 0, trips: 0, deliveries: 0, rides: 0, tours: 0, exams: 0, fuelL: 0, refuels: 0, refuelL: 0, infractions: 0, income: 0, maxKmh: 0 });

class Carnet {
  /**
   * @param {object} o
   * @param {string} [o.file]       data/carnet.json ; null = en mémoire
   * @param {(x: number, z: number) => string} [o.placeName]   ville d'un point
   * @param {() => object[]} [o.vtcHistory]                     historique du VTC (le plus récent d'abord)
   * @param {(view: object, why: string) => void} [o.onChange]
   */
  constructor(o = {}) {
    this.file = o.file || null;
    this.placeName = o.placeName || (() => '');
    this.vtcHistory = o.vtcHistory || (() => []);
    this.onChange = o.onChange || (() => {});
    this.log = o.log || (() => {});
    this.cfg = { ...CFG, ...(o.cfg || {}) };
    this.data = this._load();
    this.trip = null;            // trajet en cours
    this.refuel = null;          // plein en cours
    this.job = null;             // mission du jeu en cours
    this.last = null;            // dernier état lu
    this.vtcAt = 0;
    this.dirty = false;
    this.saveAt = 0;
    this.beatAt = 0;
    this.ver = 0;
    this._now = Date.now();
  }

  // ---------------------------------------------------------------- persistance
  _load() {
    const j = this.file ? U.readJson(this.file, null) : null;
    const d = j && j.version === 1 ? j : { version: 1, entries: [], totals: emptyAgg(), days: {}, seenVtc: [], settings: {}, archives: [] };
    d.totals = { ...emptyAgg(), ...(d.totals || {}) };
    d.settings = { prixLitre: 1.85, ...(d.settings || {}) };
    d.seenVtc = d.seenVtc || [];
    d.archives = d.archives || [];
    d.vtcImported = !!d.vtcImported;
    return d;
  }
  _save(force) {
    if (!this.file) { this.dirty = false; return; }
    const now = this._now || Date.now();
    if (!force && now - this.saveAt < 3000) { this.dirty = true; return; }
    this._rotate(now);
    try { U.writeJson(this.file, this.data); this.saveAt = now; this.dirty = false; } catch (e) { this.log(`[CARNET] enregistrement impossible : ${e.message}`); }
  }
  // Rotation : les entrées les plus anciennes partent dans un fichier d'archive daté
  _rotate(now) {
    const E = this.data.entries;
    if (E.length > this.cfg.maxEntries && this.file) {
      const old = E.splice(E.length - this.cfg.archiveN);
      const f = path.join(path.dirname(this.file), `${path.basename(this.file, '.json')}-archive-${U.dayKey(now)}.json`);
      const prev = U.readJson(f, { version: 1, entries: [] });
      prev.entries = (prev.entries || []).concat(old);
      try {
        U.writeJson(f, prev);
        if (!this.data.archives.includes(path.basename(f))) this.data.archives.push(path.basename(f));
        this.log(`[CARNET] ${old.length} entrées anciennes archivées dans ${path.basename(f)}`);
      } catch (e) { E.push(...old); this.log(`[CARNET] archive impossible : ${e.message}`); }
    } else if (E.length > this.cfg.maxEntries) E.length = this.cfg.maxEntries;
    const keys = Object.keys(this.data.days).sort();
    const cut = U.dayKey(now - this.cfg.keepDays * 86400000);
    for (const k of keys) if (k < cut) delete this.data.days[k];
  }
  _changed(why) { this.ver++; try { this.onChange(this.view(), why); } catch (e) { this.log(`[CARNET] diffusion : ${e.message}`); } }

  // Ajout d'une entrée (aussi appelé par les autres packs) ; agg : compteurs à ajouter au jour et au total
  add(e, agg = {}) {
    const now = this._now || Date.now();
    const at = e.at ? new Date(e.at).getTime() || now : now;
    const rec = { id: e.id || `${(e.type || 'x')[0]}${at.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`, ...e, at: new Date(at).toISOString() };
    const E = this.data.entries;
    let i = 0;
    while (i < E.length && E[i].at > rec.at) i++;   // tri par date (import VTC)
    E.splice(i, 0, rec);
    const day = this.data.days[U.dayKey(at)] || (this.data.days[U.dayKey(at)] = emptyAgg());
    for (const [k, v] of Object.entries(agg)) {
      if (!Number.isFinite(v)) continue;
      if (k === 'maxKmh') { day.maxKmh = Math.max(day.maxKmh || 0, v); this.data.totals.maxKmh = Math.max(this.data.totals.maxKmh || 0, v); continue; }
      day[k] = U.round2((day[k] || 0) + v);
      this.data.totals[k] = U.round2((this.data.totals[k] || 0) + v);
    }
    this._save(true);
    this._changed(rec.type);
    return rec;
  }

  // Événements du pack radars (infractions, chocs)
  event(ev) {
    if (!ev || !ev.kind) return;
    if (ev.kind === 'choc') this.add({ type: 'choc', at: ev.at, label: ev.label, place: this.placeName(ev.x, ev.z) });
    else this.add({ type: 'infraction', at: ev.at, kind: ev.kind, label: ev.label, place: this.placeName(ev.x, ev.z) }, { infractions: 1 });
  }

  // ---------------------------------------------------------------- télémétrie
  /** s : état normalisé (index.js normalize) ; appelé à chaque tour de boucle */
  tick(s, now = Date.now()) {
    this._now = now;
    if (now - this.vtcAt > this.cfg.vtcEveryS * 1000) { this.vtcAt = now; this._importVtc(); }
    const live = s && s.mode === 'live';
    if (!live) {
      // fin du direct : le trajet en cours est clos (jeu fermé)
      if (this.trip && (!this.lastLiveAt || now - this.lastLiveAt > 10000)) this._endTrip(this.trip.stopAt || now, 'fin du direct');
      if (this.dirty) this._save();
      return;
    }
    this.lastLiveAt = now;
    if (s.paused) { if (this.trip && !this.trip.pausedAt) this.trip.pausedAt = now; return; }
    if (this.trip && this.trip.pausedAt) {
      const dt = now - this.trip.pausedAt;
      this.trip.pausedAt = 0; this.trip.pausedMs += dt;
      if (this.trip.stopSince) this.trip.stopSince += dt;
      if (this.trip.engineOffSince) this.trip.engineOffSince += dt;
      this.last = null;
    }
    const pos = s.pos || {};
    if (!pos.x && !pos.z) return;
    const v = s.speedKmh || 0;
    const L = this.last;
    const dt = L ? (now - L.at) / 1000 : 0;
    const step = L ? Math.hypot(pos.x - L.x, pos.z - L.z) : 0;
    this._job(s, now);
    if (L && step > this.cfg.jumpM && dt < 5) {
      // saut de position : le trajet s'arrête avant le saut
      if (this.trip) this._endTrip(L.t, 'saut de position');
    }
    const fuel = s.fuel ? s.fuel.l : 0;
    this._refuel(s, v, fuel, now);
    const T = this.trip;
    if (!T) {
      if (v > this.cfg.moveKmh && s.engine !== false) this._startTrip(s, now);
    } else {
      if (L && step <= this.cfg.jumpM && dt > 0 && dt < 5) {
        T.distM += step;
        if (v > this.cfg.stopKmh) T.moveS += dt;
        T.maxKmh = Math.max(T.maxKmh, v);
        if (L.fuel > fuel && L.fuel - fuel < 2) T.fuelL += L.fuel - fuel;
      }
      T.lastPos = { x: pos.x, z: pos.z };
      if (v < this.cfg.stopKmh) { if (!T.stopSince) { T.stopSince = now; T.stopAt = now; T.stopPos = { x: pos.x, z: pos.z }; } }
      else T.stopSince = 0;
      if (s.engine === false) { if (!T.engineOffSince) T.engineOffSince = now; } else T.engineOffSince = 0;
      if (T.stopSince && now - T.stopSince >= this.cfg.stopEndS * 1000) this._endTrip(T.stopSince, 'arrêt');
      else if (T.engineOffSince && T.stopSince && now - T.engineOffSince >= this.cfg.engineOffS * 1000) this._endTrip(T.stopSince, 'moteur coupé');
    }
    // amende du jeu (champ « fine » : { id = compteur du plugin, offence, label, amount }). La première vue sert de
    // référence (amende déjà comptée avant un redémarrage du serveur) ; un id qui change = nouvelle amende.
    if (this.lastFine === undefined) this.lastFine = (s.fine && s.fine.id) || 0;
    else if (s.fine && s.fine.id && s.fine.id !== this.lastFine) {
      this.lastFine = s.fine.id;
      this.add({ type: 'amende', label: String(s.fine.label || s.fine.offence || 'Amende'), amount: U.round2(+s.fine.amount || 0), place: this.placeName(pos.x, pos.z) }, { infractions: 1, income: -(+s.fine.amount || 0) });
    }
    this.last = { x: pos.x, z: pos.z, at: now, t: now, fuel };
    if (this.trip && now - this.beatAt > 2000) { this.beatAt = now; this._changed('tick'); }
    if (this.dirty) this._save();
  }

  _startTrip(s, now) {
    const p = s.pos;
    this.trip = {
      startAt: now, startGt: s.gameTime || 0, from: { x: p.x, z: p.z }, fromName: this.placeName(p.x, p.z), distM: 0, moveS: 0, maxKmh: 0,
      fuelL: 0, odo0: s.odoKm || 0, stopSince: 0, stopAt: 0, engineOffSince: 0, pausedMs: 0, pausedAt: 0, lastPos: { x: p.x, z: p.z },
    };
    this._changed('trip-start');
  }
  _endTrip(endAt, why) {
    const T = this.trip;
    this.trip = null;
    if (!T) return null;
    const to = T.stopPos || T.lastPos || T.from;
    if (T.distM < this.cfg.minTripM) { this._changed('trip-drop'); return null; }
    const km = U.round1(T.distM / 1000);
    const durS = Math.max(1, Math.round((endAt - T.startAt - T.pausedMs) / 1000));
    const avg = T.moveS > 0 ? U.round1(km / (T.moveS / 3600)) : 0;
    const fuelL = U.round1(T.fuelL);
    const rec = this.add({
      type: 'trajet', at: new Date(T.startAt).toISOString(), end: new Date(endAt).toISOString(), from: T.fromName, to: this.placeName(to.x, to.z),
      km, durS, moveS: Math.round(T.moveS), avgKmh: avg, maxKmh: Math.round(T.maxKmh), fuelL, l100: km > 0.5 && fuelL > 0 ? U.round1((fuelL / km) * 100) : null, why,
    }, { km, durS, moveS: Math.round(T.moveS), trips: 1, fuelL, maxKmh: Math.round(T.maxKmh) });
    this.log(`[CARNET] trajet ${rec.from || '?'} -> ${rec.to || '?'} : ${km} km, ${U.duree(durS)}, moy. ${avg} km/h (${why})`);
    return rec;
  }

  _refuel(s, v, fuel, now) {
    const L = this.last;
    if (!L) return;
    const up = fuel - L.fuel;
    const R = this.refuel;
    if (up > 0.05 && v < 3) {
      if (!R) this.refuel = { from: L.fuel, to: fuel, at: now, lastUp: now, x: s.pos.x, z: s.pos.z };
      else { R.to = fuel; R.lastUp = now; }
    } else if (R && (now - R.lastUp > this.cfg.refuelEndS * 1000 || v >= 3)) {
      this.refuel = null;
      const litres = U.round1(R.to - R.from);
      if (litres >= this.cfg.refuelMinL) {
        const cost = U.round2(litres * (+this.data.settings.prixLitre || 0));
        this.add({ type: 'plein', at: new Date(R.at).toISOString(), litres, cost, place: this.placeName(R.x, R.z) }, { refuels: 1, refuelL: litres });
        this.log(`[CARNET] plein : ${litres} L`);
      }
    }
  }

  _job(s, now) {
    const j = s.job || {};
    if (j.active) {
      const key = `${j.srcCity}|${j.srcCompany}|${j.dstCity}|${j.dstCompany}|${j.cargo}`;
      if (!this.job || this.job.key !== key) this.job = { key, startAt: now, odo0: s.odoKm || 0, dist0: this.trip ? this.trip.distM : 0, distM: 0, lastPos: { x: s.pos.x, z: s.pos.z }, info: { ...j } };
      const J = this.job;
      const st = Math.hypot(s.pos.x - J.lastPos.x, s.pos.z - J.lastPos.z);
      if (st < this.cfg.jumpM) J.distM += st;
      J.lastPos = { x: s.pos.x, z: s.pos.z };
      J.info = { ...j };
      return;
    }
    if (!this.job) return;
    const J = this.job;
    this.job = null;
    if (now - J.startAt < 30000) return;
    const i = J.info;
    const odoKm = s.odoKm && J.odo0 ? s.odoKm - J.odo0 : 0;
    const drivenKm = U.round1(Math.max(odoKm, J.distM / 1000));
    const delivered = !(i.plannedKm > 0) || drivenKm >= i.plannedKm * 0.5;
    const from = [i.srcCompany, i.srcCity].filter(Boolean).join(', ');
    const to = [i.dstCompany, i.dstCity].filter(Boolean).join(', ');
    const income = delivered ? Math.round(i.income || 0) : 0;
    this.add({ type: 'livraison', cargo: i.cargo || '', from, to, income, km: drivenKm, plannedKm: i.plannedKm || 0, damage: U.round1((i.cargoDamage || 0) * 100), status: delivered ? 'livrée' : 'interrompue', massKg: i.massKg || 0 },
      delivered ? { deliveries: 1, income } : {});
    this.log(`[CARNET] mission ${delivered ? 'livrée' : 'interrompue'} : ${i.cargo} ${from} -> ${to}`);
  }

  _importVtc() {
    let H = [];
    try { H = this.vtcHistory() || []; } catch {}
    if (!H.length) { this.data.vtcImported = true; return; }
    const seen = new Set(this.data.seenVtc);
    const fresh = (this.data.vtcImported ? H.slice(0, 30) : H).filter((h) => h && h.id && !seen.has(h.id));
    if (!fresh.length) { this.data.vtcImported = true; return; }
    for (const h of fresh.reverse()) {
      seen.add(h.id);
      this.data.seenVtc.push(h.id);
      const km = U.round1(+h.km || +h.kmDriven || 0);
      const ok = !h.cancelled;
      this.add({ type: 'vtc', id: `v-${h.id}`, at: h.at, from: h.pickup || '', to: h.dest || '', km, income: U.round2(+h.total || 0), net: U.round2(+h.net || 0), stars: h.stars ?? null, status: ok ? 'terminée' : 'annulée', client: h.client || '' },
        ok ? { rides: 1, income: U.round2(+h.total || 0) } : {});
    }
    if (this.data.seenVtc.length > 600) this.data.seenVtc = this.data.seenVtc.slice(-400);
    this.data.vtcImported = true;
    this._save(true);
  }

  setSettings(body = {}) {
    const p = +String(body.prixLitre ?? '').replace(',', '.');
    if (Number.isFinite(p) && p >= 0 && p < 10) this.data.settings.prixLitre = U.round2(p);
    this._save(true);
    this._changed('settings');
    return { ok: true };
  }

  // ---------------------------------------------------------------- statistiques
  _sum(keys) {
    const a = emptyAgg();
    for (const k of keys) {
      const d = this.data.days[k];
      if (!d) continue;
      for (const f of Object.keys(a)) a[f] = f === 'maxKmh' ? Math.max(a[f], d[f] || 0) : U.round2(a[f] + (d[f] || 0));
    }
    return a;
  }
  _finish(a) {
    return { ...a, km: U.round1(a.km), fuelL: U.round1(a.fuelL), avgKmh: a.moveS > 0 ? U.round1(a.km / (a.moveS / 3600)) : 0, l100: a.km > 1 && a.fuelL > 0 ? U.round1((a.fuelL / a.km) * 100) : null };
  }
  stats(now = this._now || Date.now()) {
    const today = U.dayKey(now);
    const wk = U.weekKey(now);
    const weekKeys = [];
    for (let i = 0; i < 7; i++) { const k = U.dayKey(new Date(wk + 'T12:00:00').getTime() + i * 86400000); if (k <= today) weekKeys.push(k); }
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const k = U.dayKey(now - i * 86400000);
      const d = this.data.days[k] || emptyAgg();
      days.push({ key: k, km: U.round1(d.km || 0), durS: Math.round(d.durS || 0), fuelL: U.round1(d.fuelL || 0), income: U.round2(d.income || 0), trips: d.trips || 0 });
    }
    // consommation des 20 derniers trajets (graphique)
    const cons = this.data.entries.filter((e) => e.type === 'trajet' && e.l100).slice(0, 20).reverse().map((e) => ({ at: e.at, l100: e.l100, km: e.km }));
    return { today: this._finish(this._sum([today])), week: this._finish(this._sum(weekKeys)), total: this._finish({ ...this.data.totals }), days, cons };
  }

  entries(o = {}) {
    let E = this.data.entries;
    if (o.type) E = E.filter((e) => e.type === o.type);
    return E.slice(0, Math.max(1, Math.min(1500, o.limit || 200)));
  }

  // Export CSV (séparateur « ; », virgule décimale, BOM : s'ouvre tel quel dans Excel en français)
  csv() {
    const n = (v) => (v == null || v === '' ? '' : String(v).replace('.', ','));
    const q = (v) => { const t = String(v == null ? '' : v); return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const head = ['Date', 'Heure', 'Type', 'Départ', 'Arrivée', 'Km', 'Durée (min)', 'Vitesse moyenne (km/h)', 'Vitesse max (km/h)', 'Carburant (L)', 'Consommation (L/100 km)', 'Montant (€)', 'Détail'];
    const rows = [head.join(';')];
    for (const e of [...this.data.entries].reverse()) {
      const d = new Date(e.at);
      const date = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
      const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const detail = e.type === 'livraison' ? `${e.cargo || ''} (${e.status}${e.damage ? `, dégâts ${n(e.damage)} %` : ''})`
        : e.type === 'vtc' ? `${e.client || ''}${e.stars ? ` · ${e.stars} étoiles` : ''}${e.status === 'annulée' ? ' · annulée' : ''}`
          : e.type === 'plein' ? `${n(e.litres)} L` : e.label || e.result || '';
      const fuel = e.type === 'plein' ? e.litres : e.fuelL;
      const amount = e.type === 'plein' ? (e.cost ? -e.cost : '') : e.type === 'amende' ? -(e.amount || 0) : e.income;
      rows.push([date, time, TYPES[e.type] || e.type, e.from || e.place || '', e.to || '', n(e.km), e.durS ? Math.round(e.durS / 60) : '', n(e.avgKmh), n(e.maxKmh), n(fuel), n(e.l100), n(amount), detail].map(q).join(';'));
    }
    return '﻿' + rows.join('\r\n') + '\r\n';
  }

  view() {
    const T = this.trip;
    return {
      t: 'carnet', v: this.ver, settings: { ...this.data.settings }, ...this.stats(),
      trip: T ? { from: T.fromName, km: U.round1(T.distM / 1000), durS: Math.round(((this._now || Date.now()) - T.startAt - T.pausedMs) / 1000), maxKmh: Math.round(T.maxKmh), fuelL: U.round1(T.fuelL) } : null,
      recent: this.data.entries.slice(0, 40), count: this.data.entries.length, archives: this.data.archives.slice(-5),
    };
  }
}

module.exports = { Carnet, CFG, TYPES };
