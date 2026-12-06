// RoadDeck - annonces vocales du GPS : logique unique, partagée par l'appli web (navigateur) et le serveur
// (voix sur le PC, server/pcvoice.js). Elle ne parle pas elle-même : elle appelle say(texte, urgent).
// Entrées : le message « route » du serveur (Guidance.routeMessage) et l'état de guidage « gd »
// (Guidance.snapshot) avec la vitesse du camion.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RdAnnouncer = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // Distance parlée, arrondie comme un GPS : 10 m sous 100 m, 50 m sous 500 m, 100 m sous 1 km, puis le demi-kilomètre
  // (« 1,5 kilomètre », « 2 kilomètres »), le kilomètre au-delà de 10 km.
  function spokenDist(m) {
    if (m >= 9750) return `${Math.round(m / 1000)} kilomètres`;
    if (m >= 950) {
      const km = Math.round(m / 500) / 2;
      return `${String(km).replace('.', ',')} kilomètre${km >= 2 ? 's' : ''}`;
    }
    const r = m < 100 ? Math.max(10, Math.round(m / 10) * 10) : m < 500 ? Math.round(m / 50) * 50 : Math.round(m / 100) * 100;
    return r >= 1000 ? '1 kilomètre' : `${r} mètres`;
  }
  function lowerFirst(t) { return t.charAt(0).toLowerCase() + t.slice(1); }
  const ORD_WORDS = ['', 'première', 'deuxième', 'troisième'];
  // « Prenez la deuxième à droite » : rues praticables du même côté (m.side, abscisses le long de l'itinéraire) encore
  // devant le camion (abscisse s) ; seulement s'il en reste une ou deux, la première à moins de 200 m de la manœuvre.
  function nthNow(m, s) {
    if (!m.side || !m.side.length || (m.type !== 'left' && m.type !== 'right') || s === undefined) return 0;
    const rest = m.side.filter((x) => x > s + 5);
    if (rest.length < 1 || rest.length > 2 || m.s - rest[0] > 200) return 0;
    return rest.length + 1;
  }
  // Texte de la consigne au moment de parler (camion à l'abscisse s, facultative)
  function manText(m, s) {
    const n = nthNow(m, s);
    return n ? `Prenez la ${ORD_WORDS[n]} à ${m.type === 'right' ? 'droite' : 'gauche'}` : m.text;
  }
  function manPhrase(m, withDir = true, s) {
    if (m.type === 'arrive') return 'vous arriverez à destination';
    return lowerFirst(manText(m, s)) + (withDir && m.dir ? `, direction ${m.dir}` : '');
  }
  // Voies conseillées (m.lanes = { n, use }) : « Restez sur la voie de droite. » si toutes les voies ne conviennent pas
  function laneText(l) {
    if (!l || !l.use || l.n < 2) return '';
    const idx = l.use.map((u, i) => (u ? i : -1)).filter((i) => i >= 0);
    const c = idx.length;
    if (!c || c >= l.n) return '';
    const atLeft = idx[0] === 0, atRight = idx[c - 1] === l.n - 1;
    const words = ['', 'la voie', 'les deux voies', 'les trois voies'];
    const w = words[c] || 'les voies';
    if (atLeft && !atRight) return `Restez sur ${w} de gauche.`;
    if (atRight && !atLeft) return `Restez sur ${w} de droite.`;
    if (c === 1 && l.n === 3) return 'Restez sur la voie du milieu.';
    return 'Restez sur les voies du centre.';
  }
  // Clé = position de la manœuvre : un recalcul qui retrouve la même manœuvre ne la ré-annonce pas.
  function manKey(m) { return `${Math.round(m.x / 5)}:${Math.round(m.z / 5)}:${m.type}:${m.exit || 0}`; }
  // « , puis … » si la manœuvre suivante est à moins de 150 m ; « , puis continuez sur 3 kilomètres » si elle est à
  // plus de 2 km (rien quand c'est l'arrivée qui est proche)
  function thenText(nm) {
    const t = nm.then;
    if (!t) return '';
    const gap = t.s - nm.m.s;
    if (gap < 150) return t.type !== 'arrive' ? `, puis ${lowerFirst(manText(t, nm.m.s))}` : '';
    if (gap >= 2000) return `, puis continuez sur ${spokenDist(gap)}`;
    return '';
  }
  // Annonce au moment de la manœuvre
  function nowText(nm, s) { return `${manText(nm.m, s)}${thenText(nm)}.`; }

  const TEXT = {
    arrived: 'Vous êtes arrivé à destination.',
    recalc: 'Recalcul de l’itinéraire',
    test: 'Dans 300 mètres, tournez à droite.',
  };

  class Announcer {
    // say(texte, urgent) ; opts.prefetch(texte) : pré-génération facultative de la phrase suivante
    constructor(say, opts = {}) {
      this.say = say;
      this.prefetch = opts.prefetch || null;
      this.active = false;
      this.v = -1;
      this.dest = null;
      this.mans = [];
      this.length = 0;
      this.gd = null;
      this.lastSt = null;
      this.done = new Map();
    }

    // Message « route » : renvoie 'start' (nouveau guidage), 'recalc', 'end' ou null
    route(m) {
      const was = this.active;
      const prevDest = this.dest;
      this.v = m.v;
      this.active = !!m.active;
      if (!m.active) {
        this.mans = []; this.dest = null; this.length = 0; this.gd = null;
        return was ? 'end' : null;
      }
      this.mans = m.maneuvers || [];
      this.dest = m.dest;
      this.length = m.length;
      this.gd = { v: m.v, st: 'ok', s: 0, rem: m.length, remT: m.timeS, off: 0, ni: 0 };
      // annonces déjà faites : gardées après un recalcul (même destination), pas de répétition
      const sameDest = was && prevDest && prevDest.x === m.dest.x && prevDest.z === m.dest.z;
      if (!sameDest) {
        this.done = new Map();
        // course RoadDeck VTC : le serveur annonce lui-même le client et la destination (server/vtc.js)
        if (m.dest.source === 'vtc') return 'start';
        if (m.dest.source === 'mission') this.say(`Destination de la mission : ${m.dest.name}. ${spokenDist(m.length)}.`, true);
        else this.say(`C’est parti. ${spokenDist(m.length)} jusqu’à destination.`, true);
        return 'start';
      }
      if (m.recalcs) { this.say(TEXT.recalc, true); return 'recalc'; }
      return null;
    }

    // Prochaine manœuvre d'après le dernier état de guidage
    next() {
      if (!this.active || !this.gd) return null;
      const i = clamp(this.gd.ni, 0, this.mans.length - 1);
      const m = this.mans[i];
      if (!m) return null;
      return { m, i, d: Math.max(0, m.s - this.gd.s), then: this.mans[i + 1] || null };
    }

    // État de guidage reçu (~20 Hz) : arrivée + annonces des manœuvres
    tick(gd, speedKmh) {
      if (gd && this.active && gd.v === this.v) this.gd = gd;
      if (!this.active || !this.gd) { this.lastSt = null; return; }
      if (this.gd.st !== this.lastSt) {
        if (this.gd.st === 'arrived' && !(this.dest && this.dest.source === 'vtc')) this.say(TEXT.arrived, true);
        this.lastSt = this.gd.st;
      }
      this.announce(speedKmh);
    }

    // Annonces : une anticipée (distance adaptée à la vitesse) + une au moment de la manœuvre, jamais répétées.
    announce(speedKmh) {
      const nm = this.next();
      if (!nm || this.gd.st === 'arrived' || this.gd.st === 'off') return;
      const v = Math.max((speedKmh || 0) / 3.6, 5);   // m/s
      const key = manKey(nm.m);
      let done = this.done.get(key);
      const d = nm.d;
      const nowAt = Math.max(40, v * 3.5);               // ~3,5 s avant la manœuvre
      const preAt = clamp(v * 16, 250, 600);             // ~16 s avant : 250 m en ville, ~400 m à 90 km/h
      if (!done) {
        done = { pre: false, now: false };
        // devenue « la prochaine » trop tard pour l'annonce anticipée : seulement l'annonce au moment
        if (d < nowAt + 60) done.pre = true;
        this.done.set(key, done);
        if (nm.m.type !== 'arrive' && this.prefetch) this.prefetch(nowText(nm, nm.m.s - 40));
      }
      if (!done.pre && d <= preAt && d > nowAt + 60) {
        done.pre = true;
        const dd = d > 280 && d < 340 ? 300 : d;
        const lane = nm.m.type === 'roundabout' ? '' : laneText(nm.m.lanes);
        this.say(`Dans ${spokenDist(dd)}, ${manPhrase(nm.m, true, this.gd.s)}.${lane ? ' ' + lane : ''}`, false);
      } else if (!done.now && d <= nowAt && nm.m.type !== 'arrive') {
        done.now = done.pre = true;
        const then = nm.then && nm.then.s - nm.m.s < 150 ? thenText(nm) : '';
        if (then) { // la suivante est annoncée ici : pas d'annonce anticipée séparée pour elle
          const k2 = manKey(nm.then);
          // à moins de 60 m, les deux manœuvres sont fusionnées : la seconde n'est plus annoncée du tout
          if (!this.done.has(k2)) this.done.set(k2, { pre: true, now: nm.then.s - nm.m.s < 60 });
        }
        this.say(nowText(nm, this.gd.s), true);
      }
    }
  }

  return { Announcer, spokenDist, lowerFirst, manPhrase, manText, nthNow, laneText, manKey, thenText, nowText, TEXT };
});
