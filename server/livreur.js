'use strict';
// Pack « livreur » : tournées de colis en véhicule léger ou utilitaire en Île-de-France (docs/livreur.md).
// Même structure que RoadDeck VTC (server/vtc.js) : entrées injectées (horloge, hasard, routeur, guidage, voix),
// persistance dans data/livreur.json, vue publique diffusée par WebSocket (message { t: 'livreur' }).
//
// Cycle :
//   offline -> idle (en service, attente) -> offer (tournée proposée, 30 s pour accepter)
//   -> loading (guidage vers le dépôt, chargement : arrêt < 30 m + feux de détresse)
//   -> route (guidage automatique vers chaque arrêt, livraison : arrêt < 30 m + feux de détresse)
//   -> done (bilan : colis livrés, retards, dégâts, avis, gains, XP) -> idle
// Lieux réels : chargement sur un site de messagerie de la carte (La Poste, UPS, GEODIS...), livraisons aux commerces et
// services réels de la carte ou à des particuliers dans la zone d'une ville du jeu (jamais un point de route au hasard). Créneaux horaires à l'heure du JEU ; colis urgents (créneau court), fragiles (abîmés par les freinages
// brusques et les chocs) ; client absent (rare) : avis de passage. Sans canal « feux de détresse » : arrêt de 5 s.

const U = require('./extras-util');

const CFG = {
  offerDelayS: [8, 25],      // attente entre deux propositions (s réelles), en service
  offerTtlS: 30,
  depotM: [200, 6000],       // dépôt à vol d'oiseau du camion
  courierM: 20000,           // site de messagerie (La Poste, UPS...) : accepté jusqu'à cette distance s'il n'y en a pas plus près
  stopM: [400, 6500],        // arrêts à vol d'oiseau du dépôt
  stopSpacingM: 300,         // écart minimal entre deux arrêts
  homeP: 0.4,                // part des colis pour des particuliers (adresse dans une ville), le reste pour des commerces
  maxTourM: 32000,           // longueur maximale de la tournée par la route (dépôt -> dernier arrêt)
  stopRadiusM: 30, stopKmh: 2, hazardHoldS: 1.2, noHazardStopS: 5,
  loadS: 6,                  // chargement au dépôt (après l'arrêt validé) : loadS + loadPerParcelS par colis
  loadPerParcelS: 1.5,
  doneS: 15,
  absentP: 0.08,             // client absent
  brakeMs2: 4.2, minKmhForG: 12, crashWear: 0.002,
  defaultTimeScale: 19,
  mix: { urgent: 0.2, fragile: 0.25 },
};
const PAY = { base: 3.2, perKm: 0.55, urgent: 3, fragile: 2, onTime: 1, latePct: 0.3, urgentLatePct: 0.6, absentPct: 0.3 };
const LEVELS = [
  { xp: 0, label: 'Livreur débutant', parcels: [3, 4], payK: 1 },
  { xp: 150, label: 'Livreur confirmé', parcels: [4, 5], payK: 1.1 },
  { xp: 450, label: 'Livreur expert', parcels: [4, 6], payK: 1.2 },
  { xp: 1000, label: 'Chef de tournée', parcels: [5, 7], payK: 1.3 },
];
const SURNAMES = ['Martin', 'Bernard', 'Dubois', 'Thomas', 'Robert', 'Richard', 'Petit', 'Durand', 'Leroy', 'Moreau', 'Simon', 'Laurent', 'Lefèvre', 'Michel',
  'Garcia', 'David', 'Bertrand', 'Roux', 'Vincent', 'Fournier', 'Morel', 'Girard', 'André', 'Mercier', 'Dupont', 'Lambert', 'Bonnet', 'François', 'Martinez',
  'Diallo', 'Nguyen', 'Benali', 'Haddad', 'Traoré', 'Da Silva', 'Lopez', 'Fontaine', 'Chevalier', 'Rousseau', 'Blanc', 'Guérin', 'Muller', 'Henry', 'Kone'];
const STREETS = ['rue de la République', 'avenue Jean-Jaurès', 'rue Victor-Hugo', 'rue de Paris', 'avenue du Général-de-Gaulle', 'rue Pasteur',
  'rue de la Gare', 'boulevard Gambetta', 'rue Jules-Ferry', 'allée des Tilleuls', 'rue des Écoles', 'avenue de la Libération', 'rue du Moulin',
  'rue Émile-Zola', 'chemin des Vignes', 'rue de l’Église', 'avenue Foch', 'rue Voltaire', 'rue des Lilas', 'place du Marché', 'rue Anatole-France',
  'rue Gabriel-Péri', 'avenue de la Résistance', 'rue du Château', 'impasse des Roses', 'rue Louis-Pasteur', 'rue Paul-Vaillant-Couturier'];
const ITEMS = { standard: ['Colis', 'Carton', 'Paquet', 'Enveloppe épaisse'], fragile: ['Vaisselle', 'Écran', 'Vase', 'Bouteilles', 'Lampe'], urgent: ['Médicaments', 'Pièce détachée', 'Documents', 'Clés'] };
const KIND_LABEL = { standard: 'Standard', fragile: 'Fragile', urgent: 'Urgent' };
const REVIEWS = {
  5: ['Livreur très aimable, merci !', 'Pile dans le créneau, parfait.', 'Rapide et soigneux.', 'Rien à redire, merci beaucoup.'],
  4: ['Bien reçu, merci.', 'Correct, un peu juste sur l’horaire.', 'Bonne livraison.'],
  3: ['Livré, mais en retard.', 'Peut mieux faire.', 'Le carton est un peu cabossé.'],
  2: ['Colis abîmé, déçu.', 'Beaucoup de retard.', 'Pas très soigneux.'],
  1: ['Colis cassé, inadmissible.', 'Énorme retard et colis abîmé.'],
};

const nowGt = (st) => (st && st.gameTime > 0 ? st.gameTime : null);
const slot15 = (m) => Math.round(m / 15) * 15;

// Lieux qui ne font pas un client ou un dépôt crédible (mairies, autoroutes, péages...)
const okName = (n) => !!n && !/^(ville d[e']|mairie|h[ôo]tel de ville|commune|autoroute|aire d[e']|[ée]changeur|p[ée]age|parking|gare de p[ée]age)/i.test(String(n).trim());
// Sites de messagerie : là où l'on charge les colis (La Poste, UPS, GEODIS... ; sociétés de transport de la carte Europe)
const COURIER = /la poste|colissimo|chronopost|\bups\b|\bdhl\b|fedex|\bgls\b|\bdpd\b|geodis|on transport|\btnt\b|messagerie|logisti|posped|transinet|kurier|courier|spedition/i;
// Pas de livraison de colis ici : forces de l'ordre, armée, gestionnaires de routes, chantiers, ateliers, usines
const NO_PARCEL = /police|gendarmerie|minist[èe]re|d[ée]fense|sapeurs|pompiers|sanef|\bdir\b|autoroute|p[ée]age|vinci|eiffage|razel|calcia|ciment|carri[èe]re|derichebourg|sarp|\bedf\b|atelier|centre bus|centrale|nucl|propret[ée]|distributeur automatique/i;
const parcelOk = (q) => q && q.kind === 'lieu' && okName(q.name) && !NO_PARCEL.test(q.name);

class Livreur {
  /**
   * @param {object} o
   * @param {object} [o.router]  routes et points de route
   * @param {object} [o.guidance] guidage vers le prochain arrêt (source « livreur »)
   * @param {() => object[]} [o.places] lieux du monde actif (buildPlaces de vtc.js)
   * @param {Function} [o.roadPointNear] point au bord d'une route (vtc.js)
   * @param {string} [o.file]    data/livreur.json ; null = en mémoire
   * @param {(text: string, urgent?: boolean) => void} [o.say] ; [o.sound] (« colis », « alerte ») ; [o.onChange]
   * @param {() => boolean} [o.busy]  le VTC a une course en cours (pas de tournée en même temps)
   * @param {(rec: object) => void} [o.onTour]  tournée terminée (carnet de bord)
   */
  constructor(o = {}) {
    this.router = o.router || null;
    this.guidance = o.guidance || null;
    this.placesFn = o.places || (() => []);
    this.roadPointNear = o.roadPointNear || null;
    this.homeAddressPoint = o.homeAddressPoint || null;
    this.sitePointNear = o.sitePointNear || null;         // vtc.sitePointNear : arrêt dans la cour d'une société   // vtc.homeAddressPoint : adresses de particuliers dans les villes
    this.file = o.file || null;
    this.say = o.say || (() => {});
    this.sound = o.sound || (() => {});
    this.onChange = o.onChange || (() => {});
    this.onTour = o.onTour || (() => {});
    this.busy = o.busy || (() => false);
    this.rnd = o.rnd || Math.random;
    this.log = o.log || (() => {});
    this.cfg = { ...CFG, ...(o.cfg || {}), mix: { ...CFG.mix, ...((o.cfg && o.cfg.mix) || {}) } };
    this.data = this._load();
    this.online = false;
    this.phase = 'offline';
    this.offer = null;
    this.tour = null;
    this.last = null;
    this.nextAt = 0;
    this.doneUntil = 0;
    this.seq = 0;
    this.ver = 0;
    this.lastIn = null;
    this.hazardKnown = true;
    this.beatAt = 0;
  }

  // ---------------------------------------------------------------- persistance
  _load() {
    const j = this.file ? U.readJson(this.file, null) : null;
    const d = j && j.version === 1 ? j : { version: 1 };
    d.totals = { tours: 0, parcels: 0, delivered: 0, late: 0, damaged: 0, absent: 0, earnings: 0, km: 0, ratingSum: 0, ratings: 0, ...(d.totals || {}) };
    d.career = { xp: 0, ...(d.career || {}) };
    d.days = d.days || {};
    d.history = d.history || [];
    d.best = d.best || { tour: 0, streak: 0, curStreak: 0 };
    return d;
  }
  _save() {
    if (!this.file) return;
    try { U.writeJson(this.file, this.data); } catch (e) { this.log(`[LIVREUR] enregistrement impossible : ${e.message}`); }
  }
  _changed(why) { this.ver++; try { this.onChange(this.view(this._now || Date.now()), why); } catch (e) { this.log(`[LIVREUR] diffusion : ${e.message}`); } }
  _say(text, urgent) { if (text) this.say(text, !!urgent); }

  level(xp = this.data.career.xp) {
    let i = 0;
    while (i + 1 < LEVELS.length && xp >= LEVELS[i + 1].xp) i++;
    return { i, ...LEVELS[i], next: LEVELS[i + 1] || null };
  }

  // ---------------------------------------------------------------- actions (API)
  setOnline(on, now = Date.now()) {
    this._now = now;
    if (on) {
      if (this.online) return { ok: true };
      this.online = true;
      if (this.phase === 'offline') { this.phase = 'idle'; this._scheduleNext(now, true); }
      this._say('Vous êtes en service. Une tournée va vous être proposée.');
      this.log('[LIVREUR] en service');
    } else {
      if (this.tour) return { ok: false, error: 'Terminez ou annulez la tournée en cours' };
      this.online = false;
      this.offer = null;
      this.phase = 'offline';
      this.log('[LIVREUR] hors service');
    }
    this._changed('online');
    return { ok: true };
  }

  accept(id, now = Date.now()) {
    this._now = now;
    const o = this.offer;
    if (!o || (id && id !== o.id)) return { ok: false, error: 'aucune tournée à accepter' };
    if (this.busy()) return { ok: false, error: 'Une course VTC est en cours' };
    this.offer = null;
    const t = o.tour;
    t.acceptedAt = now;
    t.si = 0;
    this.tour = t;
    this.phase = 'loading';
    const d = t.depot;
    this._say(`Tournée acceptée : ${U.pluralVoix(t.parcels.length, 'colis', 'colis')}. Rendez-vous au dépôt ${d.name} pour le chargement.`);
    this.log(`[LIVREUR] tournée ${t.id} acceptée : ${t.parcels.length} colis, ${Math.round(t.lengthM)} m`);
    this._guideNext();
    this._changed('accept');
    return { ok: true };
  }
  decline(id, now = Date.now()) {
    this._now = now;
    if (!this.offer || (id && id !== this.offer.id)) return { ok: false, error: 'aucune tournée à refuser' };
    this.offer = null;
    this.phase = this.online ? 'idle' : 'offline';
    this._scheduleNext(now);
    this._changed('decline');
    return { ok: true };
  }
  cancel(now = Date.now()) {
    this._now = now;
    if (!this.tour) return { ok: false, error: 'aucune tournée en cours' };
    this._say('Tournée annulée. Les colis restants retournent au dépôt.');
    this._finish(now, 'annulée');
    return { ok: true };
  }
  guide() {
    if (!this.tour) return { ok: false, error: 'aucune tournée en cours' };
    const r = this._guideNext(true);
    return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || 'guidage impossible' };
  }
  // Proposition immédiate (bouton de test, simulateur)
  forceRequest(st, now = Date.now(), opts = {}) {
    this._now = now;
    if (st) this.lastIn = st;
    if (this.tour) return { ok: false, error: 'tournée déjà en cours' };
    if (!this.online) this.setOnline(true, now);
    const o = this._makeOffer(st || this.lastIn, now, opts);
    if (!o) return { ok: false, error: 'aucune tournée possible ici (graphe pas prêt ou trop loin des routes)' };
    this._present(o, now);
    return { ok: true, id: o.id };
  }

  // ---------------------------------------------------------------- guidage
  _target() {
    const t = this.tour;
    if (!t) return null;
    if (this.phase === 'loading') return { pt: t.depot, name: `Dépôt : ${t.depot.name}` };
    const s = t.stops[t.si];
    return s ? { pt: s.pt, name: `Colis ${t.si + 1}/${t.stops.length} : ${s.pt.name}` } : null;
  }
  _guideNext(force) {
    const g = this.guidance, st = this.lastIn, tg = this._target();
    if (!g || !st || !st.pos || !tg) return null;
    // ne prend pas la main sur une course VTC ni sur un examen en cours
    if (!force && g.active && g.dest && (g.dest.source === 'vtc' || g.dest.source === 'autoecole')) return null;
    try {
      const r = g.start({ x: tg.pt.x, z: tg.pt.z, name: tg.name, source: 'livreur' }, st.pos);
      if (!r.ok) this.log(`[LIVREUR] guidage impossible : ${r.error}`);
      return r;
    } catch (e) { this.log(`[LIVREUR] guidage : ${e.message}`); return null; }
  }
  _unguide() {
    const g = this.guidance;
    if (g && g.active && g.dest && g.dest.source === 'livreur') g.stop();
  }
  get guided() { const g = this.guidance; return !!(g && g.active && g.dest && g.dest.source === 'livreur'); }

  // ---------------------------------------------------------------- propositions
  _scheduleNext(now, first) {
    const [a, b] = this.cfg.offerDelayS;
    this.nextAt = now + (first ? Math.min(a, 5) : a + this.rnd() * (b - a)) * 1000;
  }
  _present(o, now) {
    this.offer = o;
    this.phase = 'offer';
    o.expiresAt = now + this.cfg.offerTtlS * 1000;
    const t = o.tour;
    const urg = t.parcels.filter((p) => p.kind === 'urgent').length, fra = t.parcels.filter((p) => p.kind === 'fragile').length;
    const extra = [urg ? `${U.pluralVoix(urg, 'urgent', 'urgents')}` : '', fra ? `${U.pluralVoix(fra, 'fragile', 'fragiles')}` : ''].filter(Boolean).join(' et ');
    this.sound('colis');
    this._say(`Nouvelle tournée : ${U.pluralVoix(t.parcels.length, 'colis', 'colis')}${extra ? `, dont ${extra}` : ''}, depuis ${t.depot.name}. Environ ${U.eurosVoix(t.estimate)}.`);
    this.log(`[LIVREUR] tournée proposée ${o.id} : ${t.parcels.length} colis depuis ${t.depot.name}, ${U.euros(t.estimate)}`);
    this._changed('offer');
  }
  _route(a, b) {
    try { const r = this.router.route({ x: a.x, z: a.z, hd: a.hd }, { x: b.x, z: b.z }); return r && r.ok ? r : null; } catch { return null; }
  }
  // Point de livraison au bord d'une rue locale (jamais sur l'autoroute ni la voie rapide qui longe le lieu) ; repli
  // sur la route la plus proche pour un lieu réel qui n'est desservi que par une grande route.
  // Lieu réel (dépôt, commerce) : dans sa cour ou sur son parking si possible (vtc.sitePointNear)
  _sitePt(x, z, maxD) {
    if (this.sitePointNear) return this.sitePointNear(this.router, x, z, maxD);
    return this._roadPt(x, z, maxD);
  }
  _roadPt(x, z, maxD, strict = false) {
    if (!this.roadPointNear) return { x, z };
    return this.roadPointNear(this.router, x, z, maxD, true) || (strict ? null : this.roadPointNear(this.router, x, z, maxD));
  }
  _recipient(kind) {
    const g = this.rnd() < 0.5 ? 'Mme' : 'M.';
    return `${g} ${U.pick(SURNAMES, this.rnd)}`;
  }
  // Destination d'un colis : un commerce ou un service réel de la carte (pharmacie, supermarché, magasin, ferme...), ou un
  // particulier à une adresse DANS une ville du jeu (vtc.homeAddressPoint). Jamais un point de route tiré au hasard.
  _dest(from, avoid) {
    const places = this.placesFn() || [];
    const far = (q) => avoid.every((a) => U.hyp(a, q) >= this.cfg.stopSpacingM);
    for (let i = 0; i < 14; i++) {
      // anneau autour du dépôt, élargi si la région est peu fournie
      const [dmin, dmax] = i < 8 ? this.cfg.stopM : [250, this.cfg.stopM[1] * 1.6];
      if (this.rnd() < this.cfg.homeP && this.homeAddressPoint) {
        const rp = this.homeAddressPoint(this.router, places, from, dmin, dmax, this.rnd, far);
        if (!rp) continue;
        const num = 1 + Math.floor(this.rnd() * 90);
        return { name: `${num} ${U.pick(STREETS, this.rnd)}${rp.city ? `, ${rp.city}` : ''}`, x: U.round1(rp.x), z: U.round1(rp.z), city: rp.city || '', business: false };
      }
      const ring = places.filter((q) => parcelOk(q) && !COURIER.test(q.name) && U.hyp(q, from) >= dmin && U.hyp(q, from) <= dmax && far(q));
      if (!ring.length) continue;
      const q = U.pick(ring, this.rnd);
      const rp = this._sitePt(q.x, q.z, 300);
      // arrêt devant le lieu (150 m au plus) : pas de ferme ou de scierie livrée depuis la départementale
      if (rp && U.hyp(rp, q) <= 150 && far(rp)) return { name: q.name, x: U.round1(rp.x), z: U.round1(rp.z), city: q.city || '', business: true };
    }
    return null;
  }
  // Dépôt de la tournée : un site de messagerie réel (La Poste, UPS, GEODIS...) ; le plus proche s'il n'y en a pas dans
  // l'anneau habituel. Sans site de messagerie dans la région : une autre société réelle, présentée comme le dépôt.
  _depot(pos) {
    const places = (this.placesFn() || []).filter(parcelOk);
    const [a, b] = this.cfg.depotM;
    const courier = places.filter((q) => COURIER.test(q.name));
    let ring = courier.filter((q) => { const d = U.hyp(q, pos); return d >= a && d <= b; });
    if (!ring.length) ring = courier.filter((q) => U.hyp(q, pos) <= this.cfg.courierM).sort((p, q) => U.hyp(p, pos) - U.hyp(q, pos)).slice(0, 3);
    const isCourier = ring.length > 0;
    if (!ring.length) ring = places.filter((q) => { const d = U.hyp(q, pos); return d >= a && d <= b; });
    if (!ring.length) ring = places.filter((q) => U.hyp(q, pos) <= b * 2);
    for (let i = 0; i < 8 && ring.length; i++) {
      const q = U.pick(ring, this.rnd);
      const rp = this._sitePt(q.x, q.z, 300);
      if (rp) return { name: q.name, x: U.round1(rp.x), z: U.round1(rp.z), city: q.city || '', courier: isCourier };
    }
    return null;
  }
  _makeOffer(st, now, opts = {}) {
    if (!this.router || !this.router.ready || !st || !st.pos || (!st.pos.x && !st.pos.z)) return null;
    const lv = this.level();
    for (let attempt = 0; attempt < 6; attempt++) {
      const depot = this._depot(st.pos);
      if (!depot) return null;
      const n = opts.parcels || lv.parcels[0] + Math.floor(this.rnd() * (lv.parcels[1] - lv.parcels[0] + 1));
      const dests = [];
      for (let i = 0; i < n; i++) { const d = this._dest(depot, [depot, ...dests]); if (d) dests.push(d); }
      if (dests.length < Math.min(2, n)) continue;
      // ordre : plus proche voisin depuis le dépôt
      const order = [];
      let cur = depot;
      const left = dests.slice();
      while (left.length) { left.sort((a, b) => U.hyp(a, cur) - U.hyp(b, cur)); cur = left.shift(); order.push(cur); }
      // itinéraires : camion -> dépôt, puis dépôt -> arrêts
      const ap = this._route(st.pos, depot);
      const apMax = depot.courier ? this.cfg.courierM * 1.6 : this.cfg.depotM[1] * 1.6;
      if (!ap || (attempt < 5 && ap.length > apMax)) continue;   // dépôt trop loin par la route
      const legs = [];
      let ok = true, len = 0, time = 0, prev = depot;
      for (const d of order) { const r = this._route(prev, d); if (!r) { ok = false; break; } legs.push(r); len += r.length; time += r.timeS; prev = d; }
      if (!ok || len > this.cfg.maxTourM) continue;
      return this._buildOffer(st, now, depot, order, legs, ap, opts);
    }
    return null;
  }
  _buildOffer(st, now, depot, order, legs, ap, opts) {
    const lv = this.level();
    const ts = st.timeScale > 0 ? st.timeScale : this.cfg.defaultTimeScale;
    const gt = nowGt(st);
    // heure d'arrivée prévue à chaque arrêt (minutes du jeu) : approche + chargement + trajets + 1 min réelle par arrêt,
    // marge × 1,4 (conduite réelle plus lente que l'estimation du graphe)
    let realS = ap.timeS * 1.4 + 60;
    const parcels = [];
    const stops = [];
    let lengthM = 0;
    const firstAddr = order.findIndex((d) => !d.business);   // option « absent » (simulateur) : première adresse de particulier
    order.forEach((d, i) => {
      realS += legs[i].timeS * 1.4 + 60;
      lengthM += legs[i].length;
      const x = this.rnd();
      const kind = opts.kind && i === 0 ? opts.kind : x < this.cfg.mix.urgent ? 'urgent' : x < this.cfg.mix.urgent + this.cfg.mix.fragile ? 'fragile' : 'standard';
      const etaGt = gt != null ? gt + (realS * ts) / 60 : null;
      let slot = null;
      if (etaGt != null) {
        slot = kind === 'urgent' ? { from: null, to: slot15(etaGt + 20) } : { from: slot15(etaGt - 45), to: slot15(etaGt + 60) };
        if (slot.to <= etaGt + 5) slot.to += 15;
      }
      const pay = U.round2((PAY.base + (legs[i].length / 1000) * PAY.perKm + (kind === 'urgent' ? PAY.urgent : kind === 'fragile' ? PAY.fragile : 0)) * lv.payK);
      const p = {
        id: `c${i + 1}`, n: i + 1, kind, item: U.pick(ITEMS[kind], this.rnd), to: d.business ? d.name : this._recipient(kind), business: !!d.business,
        weightKg: U.round1(0.4 + this.rnd() * (kind === 'fragile' ? 6 : 14)), slot, pay, damage: 0, state: 'wait',
        absent: !d.business && (kind !== 'urgent' || opts.absent) && this.rnd() < (opts.absent != null ? (opts.absent && i === firstAddr ? 1 : 0) : this.cfg.absentP),
      };
      parcels.push(p);
      stops.push({ pt: d, parcel: p.id, legM: Math.round(legs[i].length), legS: Math.round(legs[i].timeS) });
    });
    const estimate = U.round2(parcels.reduce((s, p) => s + p.pay + (p.kind !== 'urgent' ? PAY.onTime * lv.payK : 0), 0));
    const id = `T${(now % 1e7).toString(36)}${++this.seq}`;
    const tour = {
      id, depot, stops, parcels, si: 0, lengthM: Math.round(lengthM), approachM: Math.round(ap.length), approachS: Math.round(ap.timeS), estimate,
      ev: { brake: 0, crash: 0, speeding: 0 }, drivenM: 0, lastPos: null, vHist: [], lastG: 0, lastCrash: 0, wear0: null, lastWarn: 0,
      near: false, stopSince: 0, hazSince: 0, hint: '', loadedAt: 0, startGt: gt, lastDone: null,
    };
    return { id, tour, createdAt: now };
  }

  // ---------------------------------------------------------------- boucle
  /** st : état réduit (index.js : pos, speedKmh, hazard, hazardKnown, gameTime, timeScale, wear, paused, limitKmh) */
  tick(st, now = Date.now()) {
    this._now = now;
    if (st) { this.lastIn = st; this.hazardKnown = st.hazardKnown !== false; }
    const ph = this.phase;
    if (ph === 'offline') return;
    if (ph === 'idle') {
      if (now >= this.nextAt && !this.busy()) {
        const o = this._makeOffer(st, now);
        if (o) this._present(o, now); else this.nextAt = now + 8000;
      }
    } else if (ph === 'offer') {
      if (now >= this.offer.expiresAt) { this._say('Tournée expirée.'); this.decline(this.offer.id, now); }
    } else if (ph === 'loading' || ph === 'route') {
      if (st && !st.paused) this._drive(st, now);
    } else if (ph === 'done') {
      if (now >= this.doneUntil) {
        this.phase = this.online ? 'idle' : 'offline';
        if (this.online) this._scheduleNext(now);
        this._changed('idle');
      }
    }
    const hot = this.phase === 'loading' || this.phase === 'route' || this.phase === 'offer';
    if (now - this.beatAt > (hot ? 1000 : 10000)) { this.beatAt = now; this._changed('tick'); }
  }

  _drive(st, now) {
    const t = this.tour;
    if (!st.pos || (!st.pos.x && !st.pos.z)) return;
    if (t.lastPos) {
      const d = U.hyp(st.pos, t.lastPos);
      if (d > 0.5 && d < 200) t.drivenM += d;
    }
    t.lastPos = { x: st.pos.x, z: st.pos.z };
    if (this.phase === 'route') this._watch(st, now);
    // chargement en cours (après l'arrêt au dépôt)
    if (t.loadedAt) {
      if (now - t.loadedAt >= (this.cfg.loadS + this.cfg.loadPerParcelS * t.parcels.length) * 1000) {
        t.loadedAt = 0;
        this.phase = 'route';
        t.si = 0;
        for (const p of t.parcels) p.state = 'aboard';
        this._announceStop(true);
        this._guideNext();
        this._changed('loaded');
      }
      return;
    }
    const tg = this._target();
    if (!tg) return;
    if (this._stopAt(st, tg.pt, now)) {
      if (this.phase === 'loading') {
        t.loadedAt = now;
        t.near = false; t.stopSince = 0; t.hazSince = 0; t.hint = 'loading';
        // portes arrière, un carton posé et scanné par colis, portes refermées (la voix du PC les joue à la suite)
        this.sound('portes');
        this._say(`Chargement de ${U.pluralVoix(t.parcels.length, 'colis', 'colis')}. Scannez et rangez.`);
        for (const p of t.parcels) { this.sound('carton'); this.sound('scan'); }
        this.sound('claque');
        this._changed('loading');
      } else this._deliver(st, now);
    }
  }

  _stopAt(st, pt, now) {
    const t = this.tour;
    const d = U.hyp(st.pos, pt);
    const near = d <= this.cfg.stopRadiusM;
    const stopped = Math.abs(st.speedKmh || 0) < this.cfg.stopKmh;
    if (near && stopped) { if (!t.stopSince) t.stopSince = now; } else t.stopSince = 0;
    if (near && stopped && st.hazard) { if (!t.hazSince) t.hazSince = now; } else t.hazSince = 0;
    let hint = '';
    if (d <= 120) hint = !near ? 'approach' : !stopped ? 'stop' : this.hazardKnown && !st.hazard ? 'hazard' : 'wait';
    if (hint !== t.hint) { t.hint = hint; this._changed('hint'); }
    if (near && !t.near) {
      t.near = true;
      const how = this.hazardKnown ? 'Arrêtez-vous et allumez les feux de détresse' : 'Arrêtez-vous';
      this._say(this.phase === 'loading' ? `Vous êtes au dépôt. ${how} pour charger les colis.` : `Vous êtes arrivé. ${how} pour livrer le colis.`);
    }
    if (!near && t.near && d > this.cfg.stopRadiusM * 3) t.near = false;
    if (this.hazardKnown) return !!(t.hazSince && now - t.hazSince >= this.cfg.hazardHoldS * 1000);
    return !!(t.stopSince && now - t.stopSince >= this.cfg.noHazardStopS * 1000);
  }

  // Conduite pendant la tournée : freinages brusques et chocs abîment les colis (surtout les fragiles)
  _watch(st, now) {
    const t = this.tour;
    const v = Math.abs(st.speedKmh || 0);
    const aboard = t.parcels.filter((p) => p.state === 'aboard');
    t.vHist.push([now, v / 3.6]);
    while (t.vHist.length > 2 && now - t.vHist[0][0] > 600) t.vHist.shift();
    const [t0, v0] = t.vHist[0];
    const dt = (now - t0) / 1000;
    if (dt >= 0.35 && now - t.lastG > 2500 && Math.max(v0 * 3.6, v) > this.cfg.minKmhForG) {
      const a = (v / 3.6 - v0) / dt;
      if (a <= -this.cfg.brakeMs2) {
        t.lastG = now;
        t.ev.brake++;
        const fragile = aboard.filter((p) => p.kind === 'fragile');
        for (const p of fragile) p.damage = Math.min(100, p.damage + 12);
        for (const p of aboard) if (p.kind !== 'fragile') p.damage = Math.min(100, p.damage + 2);
        if (fragile.length && now - t.lastWarn > 8000) { t.lastWarn = now; this._say(U.pick(['Doucement, colis fragile à bord !', 'Attention au freinage : il y a du fragile à l’arrière.', 'Freinage brusque : le colis fragile a pris un coup.'], this.rnd), true); this.sound('alerte'); }
        this.log(`[LIVREUR] freinage brusque (${a.toFixed(1)} m/s²)`);
        this._changed('event');
      }
    }
    const w = st.wear ? (+st.wear.cabin || 0) + (+st.wear.chassis || 0) : null;
    if (w != null) {
      if (t.wear0 == null) t.wear0 = w;
      else if (w - t.wear0 >= this.cfg.crashWear) {
        if (now - t.lastCrash > 3000) {
          t.lastCrash = now; t.ev.crash++;
          for (const p of aboard) p.damage = Math.min(100, p.damage + (p.kind === 'fragile' ? 40 : 15));
          this._say('Choc ! Les colis ont été secoués.', true);
          this._changed('event');
        }
        t.wear0 = w;
      } else if (w < t.wear0) t.wear0 = w;
    }
    // vitesse (bilan seulement)
    const lim = st.limitKmh || 0;
    if (lim > 0 && v > lim + Math.max(5, lim * 0.1)) { if (!t.overSince) t.overSince = now; if (t.overArmed !== false && now - t.overSince > 3000) { t.overArmed = false; t.ev.speeding++; } }
    else if (lim <= 0 || v < lim + 1) { t.overSince = 0; t.overArmed = true; }
  }

  _announceStop(first) {
    const t = this.tour, s = t.stops[t.si];
    if (!s) return;
    const p = t.parcels.find((x) => x.id === s.parcel);
    const parts = [`${first ? 'Colis chargés. Premier arrêt' : 'Prochain arrêt'} : ${s.pt.name}${p.business ? '' : `, pour ${p.to}`}.`];
    if (p.kind === 'urgent' && p.slot) parts.push(`Colis urgent, à livrer avant ${U.heureVoix(p.slot.to)}.`);
    else if (p.kind === 'fragile') parts.push('Colis fragile : conduisez en douceur.');
    else if (p.slot && first) parts.push(`Créneau de livraison : de ${U.heureVoix(p.slot.from)} à ${U.heureVoix(p.slot.to)}.`);
    this._say(parts.join(' '));
  }

  _deliver(st, now) {
    const t = this.tour, s = t.stops[t.si];
    const p = t.parcels.find((x) => x.id === s.parcel);
    const lv = this.level();
    const gt = nowGt(st);
    p.at = now;
    p.atGt = gt;
    this.sound('portes');
    this.sound('scan');
    if (p.absent) {
      p.state = 'absent';
      p.earned = U.round2(p.pay * PAY.absentPct);
      p.stars = null;
      p.review = 'Destinataire absent : avis de passage déposé.';
      this._say('Personne à l’adresse : avis de passage déposé, le colis reste à bord.');
    } else {
      p.state = 'delivered';
      const lateMin = p.slot && gt != null ? Math.max(0, Math.round(gt - p.slot.to)) : 0;
      p.lateMin = lateMin;
      let earned = p.pay;
      if (lateMin > 0) earned *= 1 - (p.kind === 'urgent' ? PAY.urgentLatePct : PAY.latePct);
      else if (p.kind !== 'urgent') earned += PAY.onTime * lv.payK;
      if (p.damage > 0) earned *= 1 - Math.min(0.8, p.damage / 100);
      let stars = 5;
      if (lateMin > 0) stars -= lateMin > 30 ? 2 : 1;
      if (p.damage >= 30) stars -= 2; else if (p.damage >= 10) stars -= 1;
      stars = U.clamp(stars, 1, 5);
      const tip = stars === 5 ? U.round2((0.5 + this.rnd() * 1.5) * (p.kind === 'urgent' ? 1.5 : 1)) : 0;
      p.stars = stars;
      p.tip = tip;
      p.earned = U.round2(earned + tip);
      p.review = U.pick(REVIEWS[stars], this.rnd);
      const parts = [lateMin > 0 ? `Colis livré avec ${U.pluralVoix(lateMin, 'minute', null, true)} de retard.` : U.pick(['Colis livré, merci !', 'Colis remis en main propre.', 'Livraison effectuée, dans le créneau.'], this.rnd)];
      if (p.damage >= 10) parts.push(p.damage >= 30 ? 'Le colis est arrivé abîmé.' : 'Le carton est un peu cabossé.');
      parts.push(`Le client donne ${U.pluralVoix(stars, 'étoile', null, true)}.`);
      this._say(parts.join(' '));
    }
    this.sound('claque');
    s.done = true;
    t.lastDone = { parcel: p.id, state: p.state, stars: p.stars, earned: p.earned, review: p.review, at: now };
    this.log(`[LIVREUR] colis ${p.id} ${p.state} (${p.to}) : ${U.euros(p.earned)}${p.stars ? `, ${p.stars}★` : ''}`);
    t.si++;
    t.near = false; t.stopSince = 0; t.hazSince = 0; t.hint = '';
    if (t.si >= t.stops.length) { this._finish(now, null); return; }
    this._announceStop(false);
    this._guideNext();
    this._changed('delivered');
  }

  _finish(now, why) {
    const t = this.tour;
    this.tour = null;
    this._unguide();
    if (!t) return;
    const P = t.parcels;
    const delivered = P.filter((p) => p.state === 'delivered');
    const absent = P.filter((p) => p.state === 'absent');
    const late = delivered.filter((p) => p.lateMin > 0);
    const damaged = delivered.filter((p) => p.damage >= 10);
    const earned = U.round2(P.reduce((s, p) => s + (p.earned || 0), 0));
    const rated = delivered.filter((p) => p.stars);
    const rating = rated.length ? U.round2(rated.reduce((s, p) => s + p.stars, 0) / rated.length) : null;
    const km = U.round1(t.drivenM / 1000);
    const perfect = !why && delivered.length === P.length && !late.length && !damaged.length;
    const xp = why ? 0 : Math.round(delivered.length * 10 + (perfect ? 25 : 0) + (rating ? (rating - 3) * 5 : 0));
    const lv0 = this.level().i;
    const D = this.data, T = D.totals;
    const rec = {
      id: t.id, at: new Date(t.acceptedAt || now).toISOString(), end: new Date(now).toISOString(), depot: t.depot.name, cancelled: why || null,
      parcels: P.length, delivered: delivered.length, absent: absent.length, late: late.length, damaged: damaged.length, earned, km, rating, xp, perfect,
      ev: { ...t.ev }, items: P.map((p) => ({ n: p.n, to: p.to, kind: p.kind, state: p.state, stars: p.stars ?? null, lateMin: p.lateMin || 0, damage: Math.round(p.damage), earned: p.earned || 0, review: p.review || '' })),
    };
    T.tours++; T.parcels += P.length; T.delivered += delivered.length; T.late += late.length; T.damaged += damaged.length; T.absent += absent.length;
    T.earnings = U.round2(T.earnings + earned); T.km = U.round1(T.km + km);
    for (const p of rated) { T.ratingSum += p.stars; T.ratings++; }
    D.career.xp += xp;
    const day = D.days[U.dayKey(now)] || (D.days[U.dayKey(now)] = { tours: 0, parcels: 0, earnings: 0, km: 0 });
    day.tours++; day.parcels += delivered.length; day.earnings = U.round2(day.earnings + earned); day.km = U.round1(day.km + km);
    if (perfect) { D.best.curStreak = (D.best.curStreak || 0) + 1; D.best.streak = Math.max(D.best.streak || 0, D.best.curStreak); } else D.best.curStreak = 0;
    D.best.tour = Math.max(D.best.tour || 0, earned);
    const lv1 = this.level().i;
    if (lv1 > lv0) rec.levelUp = LEVELS[lv1].label;
    D.history.unshift(rec);
    if (D.history.length > 100) D.history.length = 100;
    this._save();
    this.last = rec;
    this.phase = 'done';
    this.doneUntil = now + this.cfg.doneS * 1000;
    if (!why) {
      const parts = [`Tournée terminée : ${U.pluralVoix(delivered.length, 'colis', 'colis')} livré${delivered.length > 1 ? 's' : ''} sur ${U.nombre(P.length)}.`];
      if (late.length) parts.push(`${U.pluralVoix(late.length, 'retard', 'retards')}.`);
      parts.push(`Vous gagnez ${U.eurosVoix(earned)}.`);
      if (perfect) parts.push('Tournée parfaite, bravo !');
      if (rec.levelUp) parts.push(`Félicitations, vous passez ${rec.levelUp.toLowerCase()} !`);
      this._say(parts.join(' '));
    }
    try { this.onTour(rec); } catch {}
    this.log(`[LIVREUR] tournée ${t.id} ${why ? why : 'terminée'} : ${delivered.length}/${P.length} livrés, ${U.euros(earned)}, ${km} km, +${xp} XP`);
    this._changed(why ? 'cancel' : 'done');
  }

  // ---------------------------------------------------------------- vue publique
  today(now = Date.now()) {
    const d = this.data.days[U.dayKey(now)] || {};
    return { tours: d.tours || 0, parcels: d.parcels || 0, earnings: U.round2(d.earnings || 0), km: U.round1(d.km || 0) };
  }
  view(now = Date.now()) {
    const t = this.tour, st = this.lastIn;
    const lv = this.level();
    const parcelView = (p) => ({ id: p.id, n: p.n, kind: p.kind, kindLabel: KIND_LABEL[p.kind], item: p.item, to: p.to, business: p.business, weightKg: p.weightKg, slot: p.slot, slotLabel: p.slot ? (p.slot.from == null ? `avant ${U.hhmm(p.slot.to)}` : `${U.hhmm(p.slot.from)} – ${U.hhmm(p.slot.to)}`) : '', pay: p.pay, damage: Math.round(p.damage), state: p.state, stars: p.stars ?? null, lateMin: p.lateMin || 0, earned: p.earned || 0 });
    let tour = null;
    if (t) {
      const tg = this._target();
      const dist = tg && st && st.pos ? Math.round(U.hyp(st.pos, tg.pt)) : null;
      const gd = this.guided && this.guidance.snapshot ? this.guidance.snapshot() : null;
      tour = {
        id: t.id, depot: t.depot, si: t.si, step: this.phase === 'loading' ? (t.loadedAt ? 'loading' : 'depot') : 'deliver', hint: t.hint,
        stops: t.stops.map((s, i) => ({ name: s.pt.name, city: s.pt.city, x: s.pt.x, z: s.pt.z, parcel: s.parcel, done: !!s.done, cur: this.phase === 'route' && i === t.si })),
        parcels: t.parcels.map(parcelView), target: tg ? { name: tg.pt.name, x: tg.pt.x, z: tg.pt.z, dist, rem: gd ? gd.rem : null, remT: gd ? gd.remT : null } : null,
        lengthM: t.lengthM, estimate: t.estimate, drivenKm: U.round1(t.drivenM / 1000), ev: { ...t.ev }, guided: this.guided, lastDone: t.lastDone,
        earned: U.round2(t.parcels.reduce((s, p) => s + (p.earned || 0), 0)),
      };
    }
    const o = this.offer;
    return {
      t: 'livreur', v: this.ver, on: this.online, phase: this.phase, hazardKnown: this.hazardKnown, gameTime: st && st.gameTime > 0 ? st.gameTime : null,
      offer: o ? { id: o.id, expiresIn: Math.max(0, o.expiresAt - now), ttl: this.cfg.offerTtlS * 1000, depot: o.tour.depot, parcels: o.tour.parcels.map(parcelView), lengthM: o.tour.lengthM, approachM: o.tour.approachM, estimate: o.tour.estimate, stops: o.tour.stops.map((s) => ({ name: s.pt.name, city: s.pt.city })) } : null,
      tour, last: this.phase === 'done' ? this.last : null,
      today: this.today(now),
      career: { xp: this.data.career.xp, level: lv.i + 1, label: lv.label, from: lv.xp, next: lv.next ? { label: lv.next.label, xp: lv.next.xp } : null, payK: lv.payK, parcels: lv.parcels },
      totals: { ...this.data.totals, rating: this.data.totals.ratings ? U.round2(this.data.totals.ratingSum / this.data.totals.ratings) : null },
      best: { ...this.data.best }, history: this.data.history.slice(0, 12),
    };
  }
}

module.exports = { Livreur, CFG, PAY, LEVELS, KIND_LABEL };
