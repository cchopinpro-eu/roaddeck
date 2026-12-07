'use strict';
// RoadDeck VTC : dessins RDS1 (format décrit en tête de server/ingame.js) pour
//   - l'écran GPS de la cabine (/ingame/scene.txt) : surimpression VTC (demande entrante, bandeau « course » pendant
//     l'approche et la course, résumé de fin) posée sur la carte, dans la zone sûre ;
//   - le « téléphone » (/ingame/phone.txt, portrait 512 × 1008) : l'appli chauffeur, affichée sur le téléphone 3D de la
//     cabine par la DLL (docs/vtc.md).
// Style d'appli VTC moderne, pensé pour être lu de loin dans le jeu : thème jour / nuit de la carte, cartes
// contrastées, gros chiffres, grands boutons de statut, textes d'au moins 26 px (écran GPS) ou 30 px (téléphone)
// en Semibold / Bold (server/cabin-ui.js). Rendu plat : ni ombre, ni halo, ni flou.

const UI = require('./cabin-ui');
const { f1, clamp, oneLine, textW, fitSize, R, T, C, O, L, star, wrap } = UI;

// Ancienne palette « Cockpit » (gardée pour compatibilité des modules qui l'importent)
const COL = {
  bg: '0a0b0dff', s1: '15181cff', s2: '1b1f24ff', s3: '252a31ff', s4: '313740ff', hair: 'ffffff1f', hair2: 'ffffff30',
  text: 'f4f6f8ff', text2: 'a4acb7ff', text3: '6b7380ff', accent: 'ff8a1eff', accentInk: '1f1000ff', accentSoft: 'ff8a1e33',
  ok: '30d158ff', warn: 'ffd60aff', danger: 'ff453aff', guide: '0c6e4aff', guide2: '085a3cff', glass: '14171bf0', star: 'ffd60aff', starOff: 'ffffff2a',
};
const euros = (v) => `${(Math.round((+v || 0) * 100) / 100).toFixed(2).replace('.', ',')} €`;
const eur0 = (v) => euros(v).replace(',00 €', ' €');
const rating = (v) => (Number.isFinite(+v) && v != null ? (+v).toFixed(1).replace('.', ',') : '–');
function fmtDist(m) {
  if (!Number.isFinite(m)) return '';
  if (m < 1000) return `${m < 100 ? Math.max(0, Math.round(m / 10) * 10) : Math.round(m / 50) * 50} m`;
  if (m < 10000) return `${(Math.round(m / 100) / 10).toFixed(1).replace('.', ',')} km`;
  return `${Math.round(m / 1000)} km`;
}
function fmtMin(s) {
  if (!Number.isFinite(s)) return '';
  const m = Math.max(1, Math.round(s / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
function hhmm(min) {
  const m = ((Math.floor(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
function mmss(s) { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
const stars = (p, n, x, y, r, gap) => { const out = []; for (let i = 0; i < 5; i++) out.push(star(i < n ? p.star : p.starOff, x + i * (2 * r + gap) + r, y, r)); return out; };
// pastille « avatar » : carré arrondi de la couleur de l'étape, initiale du client
function avatar(out, name, x, y, s, fill, ink) {
  out.push(R(fill, x, y, s, s, s * 0.28), T(ink, s * 0.56, 8, 'c', x, y, s, s, (oneLine(name)[0] || '?').toUpperCase()));
}
// « Camille ★ 4,8 » : nom (Bold), étoile, note ; renvoie la largeur occupée
function nameRating(out, p, cl, x, y, h, size, maxW, col) {
  const name = oneLine(cl.name);
  const rw = size * 2.6;
  const nw = Math.min(maxW - rw, textW(name, size) + 4);
  out.push(T(col || p.tx, size, 8, 'l', x, y, nw, h, name));
  const sx = x + nw + size * 0.3;
  out.push(star(p.star, sx + size * 0.4, y + h / 2, size * 0.42));
  out.push(T(p.tx2, size * 0.9, 8, 'l', sx + size * 0.9, y, size * 1.8, h, rating(cl.rating)));
  return nw + rw;
}

// ------------------------------------------------------------------ écran de la cabine
/**
 * Surimpression VTC de l'écran GPS (texture W × H, zone sûre S, thème o.theme de la carte).
 * @returns {{ lines: string[], card: boolean, cardTop: number|null, modal: boolean }}
 *   card : bandeau « course » en bas de la zone sûre (approche et course) : l'appelant remonte le camion au-dessus de
 *   cardTop et n'affiche pas son bandeau d'informations ; modal : carte au centre (demande, fin de course).
 */
function cabinOverlay(v, o) {
  const out = [];
  const res = { lines: out, card: false, cardTop: null, modal: false };
  if (!v || !v.phase || v.phase === 'offline' || v.phase === 'idle') return res;
  const W = o.W, H = o.H, k = W / 1024;
  const p = UI.pal(o.theme || UI.themeOf(o));
  const S = o.S || { x0: W * 0.25, x1: W * 0.75, y0: H * 0.29, y1: H * 0.71 };
  const pad = 6 * k;
  const x0 = S.x0 + pad, w = S.x1 - S.x0 - 2 * pad;
  const frame = (y, h, r = 22 * k) => out.push(R(p.panelLine, x0 - 2 * k, y - 2 * k, w + 4 * k, h + 4 * k, r + 2 * k), R(p.panel, x0, y, w, h, r));

  if ((v.phase === 'pickup' || v.phase === 'ride') && v.ride) {
    // --- bandeau « course », en bas de la zone sûre : pastille (initiale du client, couleur de l'étape),
    // ligne 1 : client et note, prix ; ligne 2 : destination, distance et heure d'arrivée, ou consigne d'arrêt
    const r = v.ride;
    const h = 100 * k, y = S.y1 - pad - h;
    res.card = true; res.cardTop = y;
    frame(y, h);
    const ride = r.step === 'ride';
    const av = 68 * k;
    avatar(out, (r.client && r.client.name) || '?', x0 + 14 * k, y + (h - av) / 2, av, r.kind === 'return' ? p.warn : ride ? p.ok : p.accent, r.kind === 'return' ? p.warnInk : ride ? p.okInk : p.accentInk);
    const tx = x0 + 14 * k + av + 14 * k, tw = x0 + w - 16 * k - tx;
    const price = eur0(r.est), pw = textW(price, 34 * k) + 4 * k;
    out.push(T(p.accentTx, 34 * k, 8, 'r', x0 + w - 16 * k - pw, y + 6 * k, pw, 46 * k, price));
    nameRating(out, p, r.client || {}, tx, y + 6 * k, 46 * k, 34 * k, tw - pw - 12 * k);
    let line2 = '', c2 = p.tx2, right = '';
    const hz = v.hazardKnown !== false;
    const I = r.incident;
    if (r.hint === 'sick' || (I && I.type === 'sick' && I.state === 'ask')) { line2 = 'Arrêt d’urgence : arrêtez-vous'; c2 = p.dangerTx; }
    else if (I && I.type === 'sick' && I.state === 'stopped') { line2 = 'Le client reprend l’air…'; c2 = p.warnTx; }
    else if (r.hint === 'noshow') { line2 = `Client absent · encore ${Math.ceil(((I && I.leftS) || 0) / 60)} min`; c2 = p.warnTx; }
    else if (r.hint === 'early') { line2 = `En avance : client prêt vers ${r.booking ? r.booking.label : ''}`; c2 = p.warnTx; }
    else if (r.hint === 'hazard') { line2 = 'Allumez les feux de détresse'; c2 = p.warnTx; }
    else if (r.hint === 'stop') { line2 = ride ? 'Arrêtez-vous pour la dépose' : 'Arrêtez-vous ici'; c2 = p.warnTx; }
    else if (r.hint === 'wait') { line2 = r.next && r.next.type === 'pickup' ? 'Le client monte…' : 'Le client descend…'; c2 = p.okTx; }
    else {
      line2 = r.next ? r.next.name : ride ? r.dest.name : r.pickup.name;
      const eta = Number.isFinite(r.remS) && o.gameTime > 0 ? hhmm(o.gameTime + (r.remS * (o.timeScale > 0 ? o.timeScale : 19)) / 60) : '';
      const d = fmtDist(r.remM);
      right = [d, eta].filter(Boolean).join(' · ');
      // destination trop longue : l'heure d'arrivée seule à droite
      if (right && textW(line2, 28 * k) + textW(right, 28 * k) + 16 * k > tw && eta) right = eta;
      if (r.hint === 'approach' && !hz) { right = ''; line2 = `${line2} · arrêt de 5 s`; }
    }
    const rw2 = right ? textW(right, 28 * k) + 6 * k : 0;
    if (right) out.push(T(p.tx, 28 * k, 8, 'r', x0 + w - 16 * k - rw2, y + 52 * k, rw2, 42 * k, right));
    const lw = tw - (right ? rw2 + 12 * k : 0);
    out.push(T(c2, fitSize(line2, 28 * k, 26 * k, lw), right ? 6 : 8, 'l', tx, y + 52 * k, lw, 42 * k, line2));
    return res;
  }

  // --- cartes « modales » (demande entrante, fin de course), dans la zone sûre
  res.modal = true;
  const y0 = S.y0 + pad, h = S.y1 - S.y0 - 2 * pad;
  frame(y0, h, 24 * k);
  const hh = 64 * k;
  if (v.phase === 'request' && v.offer) {
    const of = v.offer;
    const frac = of.ttl ? of.expiresIn / of.ttl : 0;
    out.push(R(p.accent, x0, y0, w, hh, 24 * k), R(p.accent, x0, y0 + hh / 2, w, hh / 2, 0));
    out.push(T(p.accentInk, 34 * k, 8, 'l', x0 + 20 * k, y0, w - 130 * k, hh, of.kind === 'return' ? 'Objet oublié' : 'Nouvelle course'));
    out.push(T(p.accentInk, 34 * k, 8, 'r', x0 + w - 120 * k, y0, 100 * k, hh, `${Math.ceil(of.expiresIn / 1000)} s`));
    out.push(R(p.card2, x0, y0 + hh, w, 10 * k, 0));
    if (frac > 0.01) out.push(R(p.accent, x0, y0 + hh, w * clamp(frac, 0, 1), 10 * k, 0));
    let y = y0 + hh + 18 * k;
    // prix en grand ; client et note à droite
    const price = euros(of.price), pw = textW(price, 52 * k) + 6 * k;
    out.push(T(p.tx, 52 * k, 8, 'l', x0 + 20 * k, y, pw, 60 * k, price));
    const cl = of.client || {}, nrW = Math.min(w - pw - 56 * k, textW(oneLine(cl.name), 30 * k) + 4 + 30 * k * 2.6);
    nameRating(out, p, cl, x0 + w - 20 * k - nrW, y, 60 * k, 30 * k, nrW);
    y += 70 * k;
    const stop = (col, title, sub) => {
      out.push(C(col, x0 + 32 * k, y + 19 * k, 11 * k));
      out.push(T(p.tx, fitSize(title, 30 * k, 26 * k, w - 76 * k), 8, 'l', x0 + 56 * k, y, w - 76 * k, 38 * k, title));
      out.push(T(p.tx2, 26 * k, 6, 'l', x0 + 56 * k, y + 36 * k, w - 76 * k, 32 * k, sub));
      y += 74 * k;
    };
    const yA = y;
    stop(p.ok, of.pickup.name, `Client à ${fmtDist(of.approachM)} · ${fmtMin(of.approachS)}`);
    out.push(L(p.line, 4 * k, [x0 + 32 * k, yA + 34 * k, x0 + 32 * k, y + 6 * k]));
    stop(p.danger, of.dest.name, `Course de ${fmtDist(of.tripM)} · ${fmtMin(of.tripS)}`);
    // boutons (raccourcis de la DLL) : touche en dessous du libellé
    const bh = 74 * k, by = y0 + h - bh - 12 * k, bw = (w - 52 * k) / 2;
    const btn = (bx, fill, ink, label, key) => {
      out.push(R(fill, bx, by, bw, bh, 16 * k));
      out.push(T(ink, 30 * k, 8, 'c', bx, by + 2 * k, bw, 40 * k, label), T(ink, 26 * k, 6, 'c', bx, by + 38 * k, bw, 32 * k, `touche ${key}`));
    };
    btn(x0 + 20 * k, p.card2, p.tx, 'Refuser', 'Suppr');
    btn(x0 + 32 * k + bw, p.ok, p.okInk, 'Accepter', 'Inser');
    return res;
  }
  if (v.phase === 'done' && v.last) {
    const l = v.last;
    const cancelled = !!l.cancelled;
    out.push(R(cancelled ? p.card2 : p.ok, x0, y0, w, hh, 24 * k), R(cancelled ? p.card2 : p.ok, x0, y0 + hh / 2, w, hh / 2, 0));
    out.push(T(cancelled ? p.tx : p.okInk, 34 * k, 8, 'l', x0 + 20 * k, y0, w - 40 * k, hh, cancelled ? 'Course annulée' : 'Course terminée'));
    let y = y0 + hh + 18 * k;
    if (cancelled) {
      const why = l.cancelled === 'noshow' ? `${l.client} absent` : l.cancelled === 'client' ? `${l.client} a annulé` : 'Annulée par vous';
      out.push(T(p.tx, fitSize(why, 38 * k, 28 * k, w - 40 * k), 8, 'c', x0 + 20 * k, y + 60 * k, w - 40 * k, 56 * k, why));
      out.push(T(p.tx2, 30 * k, 6, 'c', x0 + 20 * k, y + 124 * k, w - 40 * k, 40 * k, l.cancelFee ? `Frais d’annulation ${euros(l.cancelFee)}` : 'Aucun paiement'));
      return res;
    }
    const tot = `+${euros(l.total)}`;
    out.push(T(p.okTx, fitSize(tot, 72 * k, 48 * k, w - 40 * k), 8, 'c', x0, y, w, 84 * k, tot));
    y += 90 * k;
    const sr = 22 * k, gap = 12 * k, sw = 10 * sr + 4 * gap;
    if (l.stars != null) out.push(...stars(p, l.stars, x0 + (w - sw) / 2, y + sr, sr, gap));
    y += 2 * sr + 18 * k;
    const parts = [`Course ${eur0(l.fare)}`];
    if (l.tip) parts.push(`pourboire ${eur0(l.tip)}`);
    if (l.bonus) parts.push(`bonus ${eur0(l.bonus)}`);
    const det = parts.join(' · ');
    out.push(T(p.tx2, fitSize(det, 28 * k, 26 * k, w - 40 * k), 8, 'c', x0 + 20 * k, y, w - 40 * k, 40 * k, det));
    y += 46 * k;
    const cm = `« ${oneLine(l.comment)} »`;
    out.push(T(p.tx, fitSize(cm, 28 * k, 26 * k, w - 40 * k), 6, 'c', x0 + 20 * k, y, w - 40 * k, 40 * k, cm));
    y += 46 * k;
    if (l.bonuses && l.bonuses.length && y + 40 * k < y0 + h) out.push(T(p.warnTx, fitSize(`Défi : ${l.bonuses[0]}`, 28 * k, 26 * k, w - 40 * k), 8, 'c', x0 + 20 * k, y, w - 40 * k, 40 * k, `Défi : ${l.bonuses[0]}`));
    return res;
  }
  res.modal = false;
  out.length = 0;
  return res;
}

// ------------------------------------------------------------------ téléphone
const KIND_LABEL = { shared: 'Partagée', booking: 'Réservation', long: 'Longue course', return: 'Objet oublié' };
// une seule étiquette (la plus utile) : type de course, sinon catégorie, sinon profil du client
function tagOf(p, o) {
  const kl = KIND_LABEL[o.kind];
  if (kl) return [o.kind === 'booking' && o.booking ? `${kl} ${o.booking.label}` : kl, p.accentSoft, p.accentTx];
  const c = o.category;
  if (c && c.id && c.id !== 'standard') return [c.label, c.id === 'premium' ? p.warnSoft : p.okSoft, c.id === 'premium' ? p.warnTx : p.okTx];
  const pr = o.client && o.client.profile;
  if (pr && pr.id && pr.id !== 'classique') return [pr.label, p.card2, p.tx];
  return null;
}
function tag(f, t, x, y, maxW) {
  if (!t) return 0;
  const { out, k } = f;
  const w = Math.min(maxW, textW(t[0], 30 * k) + 28 * k);
  out.push(R(t[1], x, y, w, 46 * k, 14 * k), T(t[2], 30 * k, 8, 'c', x, y, w, 46 * k, t[0]));
  return w;
}

/**
 * Scène complète de l'appli chauffeur pour un téléphone (portrait).
 * @param {object} v  vue publique (Vtc.view())
 * @param {object} [x] { snap, route, gameTime, theme, mode, seq } : guidage en cours (prochaine manœuvre), heure du
 *   jeu, thème ('jour' | 'nuit' : celui de la carte ; à défaut, selon l'heure du jeu)
 */
function phoneScene(v, W = 512, H = 1008, x = {}) {
  const on = !!(v && v.on);
  const pill = !v ? null : on ? { text: v.afterRide ? 'Dernière' : v.onBreak ? 'En pause' : 'En ligne', tone: v.onBreak ? 'warn' : 'ok' } : { text: 'Hors ligne', tone: 'off' };
  const f = UI.phoneFrame(W, H, x, pill);
  const { out, p, k, M, cw } = f;
  let y = f.y;
  if (!v) { out.push(T(p.tx2, 32 * k, 8, 'c', 0, H / 2 - 30 * k, W, 60 * k, 'RoadDeck VTC indisponible')); return f.end(); }
  const today = v.today || { rides: 0, earnings: 0 };
  const svc = v.service || {};
  const IX = M + 24 * k, IW = cw - 48 * k;           // intérieur des cartes
  const bottom = H - 34 * k;                          // bas du contenu (au-dessus de l'indicateur d'accueil)
  const phase = v.phase;

  if (phase === 'offline' || phase === 'idle') {
    // --- héros : état du chauffeur
    const ev = (v.events || [])[0];
    const hh = 300 * k;
    f.card(y, hh);
    const cx = W / 2, cy = y + 104 * k;
    let t1, t2 = '', c2 = p.tx2;
    if (phase === 'idle' && !v.onBreak && svc.state !== 'force') {
      for (const [r, a] of [[84, 0.25], [60, 0.5], [36, 1]]) out.push(O(p.accent.slice(0, 6) + Math.round(a * 255).toString(16).padStart(2, '0'), 5 * k, cx, cy, r * k));
      out.push(C(p.accent, cx, cy, 16 * k));
      t1 = 'Recherche de courses';
      if (ev) { t2 = `${ev.label}${ev.detail ? ' · ' + ev.detail : ''}`; c2 = p.warnTx; }
      else if (svc.state === 'advise') { t2 = 'Pause conseillée'; c2 = p.warnTx; }
      else t2 = v.demand > 1.15 ? 'Forte demande' : 'Les demandes arrivent ici';
    } else if (phase === 'idle') {
      out.push(O(p.warn, 7 * k, cx, cy, 54 * k));
      out.push(R(p.warnTx, cx - 18 * k, cy - 24 * k, 12 * k, 48 * k, 4 * k), R(p.warnTx, cx + 6 * k, cy - 24 * k, 12 * k, 48 * k, 4 * k));
      t1 = v.onBreak ? 'En pause' : 'Pause obligatoire';
      t2 = svc.pauseS ? `${Math.round(svc.pauseS / 60)} min sans conduire` : 'Aucune demande en pause';
      c2 = p.warnTx;
    } else {
      // bouton marche / arrêt
      out.push(O(p.tx3, 8 * k, cx, cy + 6 * k, 50 * k));
      out.push(R(p.card, cx - 16 * k, cy - 62 * k, 32 * k, 50 * k, 0));
      out.push(L(p.tx3, 9 * k, [cx, cy - 56 * k, cx, cy - 8 * k]));
      t1 = 'Hors ligne';
      t2 = 'Aucune course proposée';
    }
    out.push(T(p.tx, fitSize(t1, 44 * k, 34 * k, IW), 8, 'c', IX, y + 186 * k, IW, 56 * k, t1));
    if (t2) out.push(T(c2, fitSize(t2, 32 * k, 30 * k, IW), 6, 'c', IX, y + 240 * k, IW, 44 * k, t2));
    y += hh + 16 * k;
    // --- gains du jour
    const net = today.net != null ? today.net : today.earnings;
    f.card(y, 150 * k);
    out.push(T(p.tx2, 30 * k, 8, 'l', IX, y + 14 * k, IW, 42 * k, 'Aujourd’hui'));
    out.push(T(net < 0 ? p.dangerTx : p.tx, fitSize(euros(net), 60 * k, 40 * k, IW * 0.72), 8, 'l', IX, y + 52 * k, IW * 0.72, 70 * k, euros(net)));
    const facts = `${today.rides} course${today.rides > 1 ? 's' : ''}`;
    out.push(T(p.tx2, 30 * k, 8, 'r', IX + IW * 0.5, y + 14 * k, IW * 0.5, 42 * k, facts));
    if (today.rating) {
      const rt = rating(today.rating), rw = textW(rt, 34 * k);
      out.push(star(p.star, IX + IW - rw - 26 * k, y + 87 * k, 16 * k), T(p.tx, 34 * k, 8, 'r', IX + IW - rw - 4 * k, y + 62 * k, rw + 4 * k, 50 * k, rt));
    }
    y += 166 * k;
    if (phase === 'offline') {
      // gros bouton de statut : passer en ligne (touche Accepter)
      f.button(M, bottom - 150 * k, cw, 150 * k, p.ok, p.okInk, 'Passer en ligne', 'Inser');
      return f.end();
    }
    // --- réservation à venir
    const b = (v.bookings || [])[0];
    if (b) {
      f.card(y, 132 * k, p.accentSoft, p.accent);
      out.push(T(p.accentTx, 30 * k, 8, 'l', IX, y + 12 * k, IW, 42 * k, `Réservation ${b.label}`));
      out.push(T(p.accentTx, 30 * k, 8, 'r', IX, y + 12 * k, IW, 42 * k, eur0(b.price)));
      const bt = `${b.client.name} · ${b.pickup}`;
      out.push(T(p.tx, fitSize(bt, 32 * k, 30 * k, IW), 8, 'l', IX, y + 66 * k, IW, 48 * k, bt));
      y += 148 * k;
    }
    // --- objectifs de la semaine (ceux en cours d'abord, autant que la place le permet)
    const objs = ((v.week && v.week.objectives) || []).slice().sort((a, c) => (a.done ? 1 : 0) - (c.done ? 1 : 0));
    const room = bottom - y;
    if (objs.length && room > 170 * k) {
      f.card(y, room);
      out.push(T(p.tx2, 30 * k, 8, 'l', IX, y + 12 * k, IW, 42 * k, 'Objectifs de la semaine'));
      let yy = y + 64 * k;
      for (const c of objs) {
        if (yy + 92 * k > y + room) break;
        const rew = c.done ? 'Réussi' : `+${eur0(c.reward)}`, rw = textW(rew, 30 * k) + 8 * k;
        out.push(T(p.tx, fitSize(c.label, 30 * k, 30 * k, IW - rw - 12 * k), 6, 'l', IX, yy, IW - rw - 12 * k, 44 * k, c.label));
        out.push(T(c.done ? p.okTx : p.accentTx, 30 * k, 8, 'r', IX + IW - rw, yy, rw, 44 * k, rew));
        f.bar(Math.min(1, (c.progress || 0) / c.goal), IX, yy + 52 * k, IW, 14 * k, c.done ? p.ok : p.accent);
        yy += 92 * k;
      }
    }
    return f.end();
  }

  if (phase === 'request' && v.offer) {
    const of = v.offer;
    const frac = of.ttl ? of.expiresIn / of.ttl : 0;
    const btnH = 150 * k, top = y, ch = bottom - btnH - 16 * k - top;
    f.card(top, ch);
    // bandeau orange : « Nouvelle course » et compte à rebours
    f.band(top, 78 * k, p.accent); f.band(top + 40 * k, 38 * k, p.accent, M, cw, 0);
    out.push(T(p.accentInk, 36 * k, 8, 'l', IX, top, IW - 100 * k, 78 * k, of.kind === 'return' ? 'Objet oublié' : 'Nouvelle course'));
    out.push(T(p.accentInk, 36 * k, 8, 'r', IX + IW - 100 * k, top, 100 * k, 78 * k, `${Math.ceil(of.expiresIn / 1000)} s`));
    out.push(R(p.card2, M + 2 * k, top + 78 * k, cw - 4 * k, 12 * k, 0));
    if (frac > 0.01) out.push(R(p.accent, M + 2 * k, top + 78 * k, (cw - 4 * k) * clamp(frac, 0, 1), 12 * k, 0));
    y = top + 104 * k;
    // prix en grand, étiquette (type, catégorie ou profil)
    const price = euros(of.price);
    out.push(T(p.tx, fitSize(price, 76 * k, 56 * k, IW), 8, 'l', IX, y, IW, 84 * k, price));
    y += 86 * k;
    const sub = of.kind === 'return' ? `${of.lost.item} · ${of.client.name}` : of.surge || of.event || '';
    const tw = tag(f, tagOf(p, of), IX, y, IW);
    if (sub) out.push(T(of.surge ? p.warnTx : p.tx2, fitSize(sub, 30 * k, 30 * k, IW - tw - 12 * k), 8, 'l', IX + (tw ? tw + 12 * k : 0), y, IW - tw - 12 * k, 46 * k, sub));
    if (tw || sub) y += 60 * k;
    // client(s)
    const clients = of.clients || [of.client];
    for (const c of clients.slice(0, 2)) { nameRating(out, p, c, IX, y, 50 * k, clients.length > 1 ? 32 * k : 38 * k, IW); y += clients.length > 1 ? 50 * k : 60 * k; }
    // étapes : première (prise en charge) et dernière (dépose), sous-titres en 30 px
    const stops = of.stops || [{ type: 'pickup', name: of.pickup.name }, { type: 'drop', name: of.dest.name }];
    const shown = stops.length > 2 ? [stops[0], stops[stops.length - 1]] : stops;
    const yA = y;
    shown.forEach((st, i) => {
      const col = st.type === 'pickup' ? p.ok : st.type === 'via' ? p.warn : p.danger;
      out.push(C(col, IX + 12 * k, y + 22 * k, 12 * k));
      out.push(T(p.tx, fitSize(st.name, 32 * k, 30 * k, IW - 40 * k), 8, 'l', IX + 40 * k, y, IW - 40 * k, 44 * k, st.name));
      const sub2 = i === 0 ? `à ${fmtDist(of.approachM)} · ${fmtMin(of.approachS)}` : of.tripM ? `${fmtDist(of.tripM)} · ${fmtMin(of.tripS)}${stops.length > 2 ? ` · ${stops.length - 2} arrêt${stops.length > 3 ? 's' : ''}` : ''}` : '';
      if (sub2 && y + 84 * k < top + ch) out.push(T(p.tx2, 30 * k, 6, 'l', IX + 40 * k, y + 42 * k, IW - 40 * k, 40 * k, sub2));
      y += 92 * k;
    });
    if (shown.length > 1) out.push(L(p.line, 4 * k, [IX + 12 * k, yA + 40 * k, IX + 12 * k, y - 92 * k + 6 * k]));
    // boutons : Refuser (Suppr) et Accepter (Inser)
    const bw = (cw - 16 * k) / 2, by = bottom - btnH;
    f.button(M, by, bw, btnH, p.card2, p.tx, 'Refuser', 'Suppr');
    f.button(M + bw + 16 * k, by, bw, btnH, p.ok, p.okInk, 'Accepter', 'Inser');
    return f.end();
  }

  if ((phase === 'pickup' || phase === 'ride') && v.ride) {
    const r = v.ride;
    const ride = r.step === 'ride';
    const multi = (r.clients || []).length > 1;
    // bandeau d'étape (couleur de l'étape) et prix
    const stepTxt = r.kind === 'return' ? 'Objet à rendre' : ride ? 'En course' : r.booking ? `Réservation ${r.booking.label}` : 'Vers le client';
    const [sf, si] = r.kind === 'return' ? [p.warn, p.warnInk] : ride ? [p.ok, p.okInk] : [p.accent, p.accentInk];
    f.band(y, 76 * k, sf);
    out.push(T(si, fitSize(stepTxt, 36 * k, 30 * k, cw - 200 * k), 8, 'l', M + 22 * k, y, cw - 200 * k, 76 * k, stepTxt));
    out.push(T(si, 36 * k, 8, 'r', W - M - 182 * k, y, 160 * k, 76 * k, eur0(r.est)));
    y += 90 * k;
    // client(s)
    if (multi) {
      for (const c of r.clients.slice(0, 2)) { nameRating(out, p, c, M + 6 * k, y, 48 * k, 34 * k, cw - 12 * k); y += 50 * k; }
    } else { nameRating(out, p, r.client, M + 6 * k, y, 56 * k, 40 * k, cw - 12 * k); y += 62 * k; }
    // consigne : guidage (vert « panneau »), ou incident / arrêt (orange, rouge)
    const panelH = 176 * k;
    let col = p.guide, ink = p.guideTx, ink2 = p.guideTx2, l1 = '', l2 = '';
    const I = r.incident;
    const warnP = () => { col = p.warn; ink = p.warnInk; ink2 = p.warnInk; };
    if (r.hint === 'sick' || (I && I.type === 'sick' && I.state !== 'done')) {
      col = p.danger; ink = 'ffffffff'; ink2 = 'ffffffff';
      if (I && I.state === 'stopped') { l1 = 'Le client reprend l’air'; l2 = 'Restez à l’arrêt'; }
      else { l1 = 'Arrêt d’urgence'; l2 = `${v.hazardKnown === false ? 'Arrêtez-vous' : 'Arrêt + warnings'} · ${mmss(I ? I.sinceS : 0)}`; }
    } else if (r.hint === 'noshow') { warnP(); l1 = `Client absent · ${mmss(I && I.leftS)}`; l2 = 'Puis frais d’annulation'; }
    else if (r.hint === 'early') { warnP(); l1 = 'En avance'; l2 = r.booking ? `Client prêt vers ${r.booking.label}` : 'Patientez'; }
    else if (r.hint === 'hazard') { warnP(); l1 = 'Allumez les warnings'; l2 = r.next.type === 'pickup' ? `pour faire monter ${r.next.who}` : r.next.type === 'deliver' ? 'pour rendre l’objet' : `pour déposer ${r.next.who}`; }
    else if (r.hint === 'stop') { warnP(); l1 = 'Arrêtez-vous'; l2 = v.hazardKnown === false ? 'Arrêt de 5 s' : 'puis allumez les warnings'; }
    else if (r.hint === 'wait') { col = p.guide2; l1 = r.next.type === 'pickup' ? 'Le client monte…' : 'Le client descend…'; l2 = 'Portière'; }
    else {
      const m = x.route && x.snap && x.route.maneuvers ? x.route.maneuvers[clamp(x.snap.ni, 0, x.route.maneuvers.length - 1)] : null;
      if (m && x.snap.st !== 'arrived') {
        const d = Math.max(0, m.s - x.snap.s);
        l1 = d > 2000 ? 'Suivez la route' : fmtDist(d);
        l2 = d > 2000 ? `encore ${fmtDist(d)}` : oneLine(m.short || m.text);
      } else { l1 = fmtDist(r.remM) || '…'; l2 = r.guided ? 'jusqu’à l’arrêt' : 'Guidage arrêté'; }
      if (r.jam) l2 = 'Embouteillage signalé';
    }
    f.band(y, panelH, col);
    out.push(T(ink, fitSize(l1, 60 * k, 36 * k, cw - 44 * k), 8, 'l', M + 22 * k, y + 10 * k, cw - 44 * k, 84 * k, l1));
    out.push(T(ink2, fitSize(l2, 36 * k, 30 * k, cw - 44 * k), 8, 'l', M + 22 * k, y + 96 * k, cw - 44 * k, 62 * k, l2));
    y += panelH + 18 * k;
    // prochain arrêt : nom (2 lignes au plus), distance et durée restantes
    const stops = r.stops || [];
    const cur = stops.find((s) => s.cur) || r.next || (ride ? { type: 'drop', name: r.dest.name } : { type: 'pickup', name: r.pickup.name });
    const ci = stops.indexOf(cur);
    const lbl = cur.type === 'pickup' ? 'Prise en charge' : cur.type === 'via' ? 'Passage' : cur.type === 'deliver' ? 'Remise de l’objet' : 'Dépose';
    const dot = cur.type === 'pickup' ? p.ok : cur.type === 'via' ? p.warn : p.danger;
    const tilesH = 116 * k, tilesY = bottom - tilesH;
    const sh = tilesY - 16 * k - y;
    f.card(y, sh);
    out.push(C(dot, IX + 10 * k, y + 34 * k, 10 * k));
    out.push(T(p.tx2, 30 * k, 8, 'l', IX + 32 * k, y + 12 * k, IW - 32 * k, 44 * k, `${lbl}${stops.length > 2 && ci >= 0 ? ` · ${ci + 1}/${stops.length}` : ''}`));
    const nl = wrap(cur.name, 34 * k, IW, 2);
    let yy = y + 58 * k;
    for (const ln of nl) { if (yy + 46 * k > y + sh - 50 * k) break; out.push(T(p.tx, 34 * k, 8, 'l', IX, yy, IW, 46 * k, ln)); yy += 44 * k; }
    const remTxt = `${fmtDist(r.remM)}${Number.isFinite(r.remS) ? ' · ' + fmtMin(r.remS) : ''}`;
    if (yy + 44 * k <= y + sh - 8 * k) out.push(T(p.tx2, 30 * k, 8, 'l', IX, yy + 4 * k, IW, 42 * k, remTxt));
    // conduite : excès, à-coups, chocs
    const ev = r.ev || {};
    const tw = (cw - 24 * k) / 3;
    [['Excès', ev.speeding], ['À-coups', (ev.brake || 0) + (ev.accel || 0)], ['Chocs', ev.crash]].forEach(([lb, n], i) => {
      const tx = M + i * (tw + 12 * k);
      out.push(R(n ? p.dangerSoft : p.card2, tx, tilesY, tw, tilesH, 20 * k));
      out.push(T(n ? p.dangerTx : p.tx, 46 * k, 8, 'c', tx, tilesY + 6 * k, tw, 58 * k, String(n || 0)));
      out.push(T(n ? p.dangerTx : p.tx2, 30 * k, 8, 'c', tx, tilesY + 62 * k, tw, 42 * k, lb));
    });
    return f.end();
  }

  if (phase === 'done' && v.last) {
    const l = v.last;
    const cancelled = !!l.cancelled;
    const top = y;
    const ch = bottom - top;
    f.card(top, ch);
    f.band(top, 78 * k, cancelled ? p.card2 : p.ok); f.band(top + 40 * k, 38 * k, cancelled ? p.card2 : p.ok, M, cw, 0);
    out.push(T(cancelled ? p.tx : p.okInk, 36 * k, 8, 'l', IX, top, IW, 78 * k, cancelled ? 'Course annulée' : l.kind === 'return' ? 'Objet rendu' : 'Course terminée'));
    y = top + 100 * k;
    if (cancelled) {
      const why = l.cancelled === 'noshow' ? `${l.client} absent` : l.cancelled === 'client' ? `${l.client} a annulé` : 'Annulée par vous';
      out.push(T(p.tx, fitSize(why, 40 * k, 30 * k, IW), 8, 'c', IX, y + 80 * k, IW, 60 * k, why));
      out.push(T(p.tx2, 30 * k, 8, 'c', IX, y + 150 * k, IW, 44 * k, l.cancelFee ? `Frais d’annulation ${euros(l.cancelFee)}` : 'Aucun paiement'));
      if (l.cancelFee) out.push(T(p.tx, 34 * k, 8, 'c', IX, y + 204 * k, IW, 50 * k, `Net ${euros(l.net)}`));
      return f.end();
    }
    out.push(T(p.okTx, fitSize(`+${euros(l.total)}`, 80 * k, 56 * k, IW), 8, 'c', IX, y, IW, 90 * k, `+${euros(l.total)}`));
    y += 96 * k;
    if (l.stars != null) {
      const sr = 26 * k, gap = 14 * k, sw = 10 * sr + 4 * gap;
      out.push(...stars(p, l.stars || 0, (W - sw) / 2, y + sr, sr, gap));
      y += 2 * sr + 14 * k;
    }
    if (l.comment) {
      const cm = wrap(`« ${l.comment} »`, 30 * k, IW, 2);
      for (const ln of cm) { out.push(T(p.tx, 30 * k, 6, 'c', IX, y, IW, 40 * k, ln)); y += 38 * k; }
      y += 10 * k;
    }
    const row = (lbl, val, col = p.tx, big) => {
      out.push(L(p.line, 2 * k, [IX, y, IX + IW, y]));
      const s = big ? 36 * k : 30 * k, rh = big ? 56 * k : 48 * k;
      const vw = textW(val, s) + 6 * k;
      out.push(T(big ? p.tx : p.tx2, fitSize(lbl, s, 30 * k, IW - vw - 12 * k), 8, 'l', IX, y, IW - vw - 12 * k, rh, lbl));
      out.push(T(col, s, 8, 'r', IX + IW - vw, y, vw, rh, val));
      y += rh;
    };
    row(multiOrKm(l), euros(l.fare));
    if (l.tip) row('Pourboire', `+${euros(l.tip)}`, p.okTx);
    if (l.bonus) row(oneLine((l.bonuses || [])[0] || 'Bonus'), `+${euros(l.bonus)}`, p.warnTx);
    const costs = (+l.commission || 0) + (+l.fuelCost || 0) + (+l.fees || 0);
    if (costs) row('Frais et carburant', `−${euros(costs)}`, p.tx2);
    row('Bénéfice net', euros(l.net), l.net < 0 ? p.dangerTx : p.okTx, true);
    // XP et niveau
    const tb = top + ch - 96 * k;
    if (tb > y + 8 * k) {
      const lvl = l.levelUp ? (l.levelUp.tier ? `Palier ${l.levelUp.tier} !` : `Niveau ${l.levelUp.level} !`) : v.career ? `${v.career.tierLabel} · niv. ${v.career.level}` : '';
      out.push(R(l.levelUp ? p.accentSoft : p.card2, IX - 8 * k, tb, IW + 16 * k, 76 * k, 18 * k));
      const xp = `+${l.xp || 0} XP`, xw = textW(xp, 32 * k) + 8 * k;
      out.push(T(p.accentTx, 32 * k, 8, 'l', IX + 6 * k, tb, xw, 76 * k, xp));
      out.push(T(l.levelUp ? p.accentTx : p.tx, fitSize(lvl, 30 * k, 30 * k, IW - xw - 24 * k), 8, 'r', IX + xw + 10 * k, tb, IW - xw - 16 * k, 76 * k, lvl));
    }
    return f.end();
  }
  return f.end();
}
function multiOrKm(l) {
  if (l.clients && l.clients.length > 1) return `Course partagée · ${l.clients.length} clients`;
  return `Course · ${String(l.km).replace('.', ',')} km`;
}

module.exports = { cabinOverlay, phoneScene, COL };
