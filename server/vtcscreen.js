'use strict';
// RoadDeck VTC : dessins RDS1 (format décrit en tête de server/ingame.js) pour
//   - l'écran GPS de la cabine (/ingame/scene.txt) : surimpression VTC (demande entrante, carte « client » pendant la
//     course, résumé de fin) posée sur la carte, dans la zone sûre ;
//   - le « téléphone » (/ingame/phone.txt, portrait 512 × 1024 par défaut) : l'appli chauffeur complète, prête à être
//     affichée sur un téléphone 3D dans la cabine par la DLL (phase 2, voir docs/vtc.md).
// Palette « Cockpit » de l'appli (web/styles.css) ; rendu plat : ni ombre, ni halo, ni flou.

const COL = {
  bg: '0a0b0dff', s1: '15181cff', s2: '1b1f24ff', s3: '252a31ff', s4: '313740ff', hair: 'ffffff1f', hair2: 'ffffff30',
  text: 'f4f6f8ff', text2: 'a4acb7ff', text3: '6b7380ff', accent: 'ff8a1eff', accentInk: '1f1000ff', accentSoft: 'ff8a1e33',
  ok: '30d158ff', warn: 'ffd60aff', danger: 'ff453aff', guide: '0c6e4aff', guide2: '085a3cff', glass: '14171bf0', star: 'ffd60aff', starOff: 'ffffff2a',
};
const f1 = (v) => (Math.round(v * 10) / 10).toString();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const oneLine = (t) => String(t == null ? '' : t).replace(/[\r\n]+/g, ' ').trim();
const textW = (t, size) => String(t).length * size * 0.57;
const fitSize = (t, max, min, w) => clamp(w / Math.max(1, String(t).length * 0.57), min, max);
const euros = (v) => `${(Math.round((+v || 0) * 100) / 100).toFixed(2).replace('.', ',')} €`;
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
  const m = Math.floor(min) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// --- primitives
const R = (c, x, y, w, h, r) => `R ${c} ${f1(x)} ${f1(y)} ${f1(w)} ${f1(h)} ${f1(r)}`;
const T = (c, size, weight, align, x, y, w, h, txt) => `T ${c} ${f1(size)} ${weight} ${align} ${f1(x)} ${f1(y)} ${f1(w)} ${f1(h)} ${oneLine(txt)}`;
const C = (c, x, y, r) => `C ${c} ${f1(x)} ${f1(y)} ${f1(r)}`;
const O = (c, w, x, y, r) => `O ${c} ${f1(w)} ${f1(x)} ${f1(y)} ${f1(r)}`;
const L = (c, w, pts) => `L ${c} ${f1(w)} ${pts.length / 2} ${pts.map(f1).join(' ')}`;
// étoile pleine à 5 branches centrée en (x, y)
function star(c, x, y, r) {
  const p = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r;
    p.push(f1(x + rr * Math.cos(a)), f1(y + rr * Math.sin(a)));
  }
  return `P ${c} 10 ${p.join(' ')}`;
}
function stars(n, x, y, r, gap) {
  const out = [];
  for (let i = 0; i < 5; i++) out.push(star(i < n ? COL.star : COL.starOff, x + i * (2 * r + gap) + r, y, r));
  return out;
}
// « Camille ★ 4,8 » : nom, étoile, note ; renvoie la largeur occupée
// nameW : largeur du nom imposée (colonne des notes alignée sur plusieurs lignes)
const nameWidth = (name, size) => oneLine(name).length * size * 0.7 + size * 0.3;
function clientLine(out, cl, x, y, h, size, maxW, col = COL.text, nameW = 0) {
  const name = oneLine(cl.name);
  const nw = Math.min(maxW - size * 2.6, nameW || nameWidth(name, size));
  out.push(T(col, size, 8, 'l', x, y, nw, h, name));
  const sx = x + nw + size * 0.35;
  out.push(star(COL.star, sx + size * 0.38, y + h / 2, size * 0.4));
  out.push(T(COL.text2, size * 0.86, 7, 'l', sx + size * 0.85, y, size * 2, h, rating(cl.rating)));
  return nw + size * 3;
}
// barre de compte à rebours (fraction restante)
function countdown(out, frac, x, y, w, h, col) {
  out.push(R(COL.s4, x, y, w, h, h / 2));
  if (frac > 0.01) out.push(R(col, x, y, Math.max(h, w * clamp(frac, 0, 1)), h, h / 2));
}

// ------------------------------------------------------------------ écran de la cabine
/**
 * Surimpression VTC de l'écran GPS (texture W × H, zone sûre S).
 * @returns {{ lines: string[], card: boolean, cardTop: number|null, modal: boolean }}
 *   card : carte « client » en bas de la zone sûre (pendant l'approche et la course) : l'appelant remonte le camion
 *   au-dessus de cardTop et n'affiche pas sa ligne d'informations ; modal : carte au centre (demande, fin de course).
 */
function cabinOverlay(v, o) {
  const out = [];
  const res = { lines: out, card: false, cardTop: null, modal: false };
  if (!v || !v.phase || v.phase === 'offline' || v.phase === 'idle') return res;
  const W = o.W, H = o.H, k = W / 1024, big = o.big !== false;
  const S = o.S || { x0: W * 0.25, x1: W * 0.75, y0: H * 0.29, y1: H * 0.71 };
  const pad = (big ? 6 : 8) * k;
  const x0 = S.x0 + pad, w = S.x1 - S.x0 - 2 * pad;

  if ((v.phase === 'pickup' || v.phase === 'ride') && v.ride) {
    // --- carte client, en bas de la zone sûre (2 lignes)
    const r = v.ride;
    const h = (big ? 92 : 72) * k, y = S.y1 - pad - h;
    const s1 = (big ? 32 : 24) * k, s2 = (big ? 25 : 19) * k;
    res.card = true; res.cardTop = y;
    out.push(R(COL.hair, x0 - 1.5 * k, y - 1.5 * k, w + 3 * k, h + 3 * k, 22 * k));
    out.push(R(COL.glass, x0, y, w, h, 20 * k));
    const tag = r.kind === 'return' ? 'OBJET' : r.step === 'ride' ? 'À BORD' : 'CLIENT';
    const tw = textW(tag, s2 * 0.72) + 18 * k;
    out.push(R(r.step === 'ride' ? COL.guide : COL.accent, x0 + 12 * k, y + 10 * k, tw, s1 + 6 * k, 9 * k));
    out.push(T(r.step === 'ride' ? 'ffffffff' : COL.accentInk, s2 * 0.72, 8, 'c', x0 + 12 * k, y + 10 * k, tw, s1 + 6 * k, tag));
    const price = euros(r.est);
    const pw = textW(price, s1) + 10 * k;
    out.push(T(COL.accent, s1, 8, 'r', x0 + w - 14 * k - pw, y + 8 * k, pw, s1 + 10 * k, price));
    clientLine(out, r.client, x0 + 22 * k + tw, y + 8 * k, s1 + 10 * k, s1, w - tw - pw - 46 * k);
    // ligne 2 : consigne d'arrêt, ou destination · distance · heure d'arrivée
    let line2, c2 = COL.text2;
    const hz = v.hazardKnown !== false;
    const I = r.incident;
    if (r.hint === 'sick' || (I && I.type === 'sick' && I.state === 'ask')) { line2 = 'Arrêt d’urgence demandé : arrêtez-vous'; c2 = COL.danger; }
    else if (I && I.type === 'sick' && I.state === 'stopped') { line2 = 'Le client reprend l’air…'; c2 = COL.warn; }
    else if (r.hint === 'noshow') { line2 = `Client absent · encore ${Math.ceil((I && I.leftS || 0) / 60)} min`; c2 = COL.warn; }
    else if (r.hint === 'early') { line2 = `En avance : client prêt vers ${r.booking ? r.booking.label : ''}`; c2 = COL.warn; }
    else if (r.hint === 'hazard') { line2 = 'Allumez les feux de détresse'; c2 = COL.warn; }
    else if (r.hint === 'stop') { line2 = r.step === 'ride' ? 'Arrêtez-vous pour déposer le client' : 'Arrêtez-vous ici'; c2 = COL.warn; }
    else if (r.hint === 'wait') { line2 = r.next && r.next.type === 'pickup' ? 'Le client monte…' : 'Le client descend…'; c2 = COL.ok; }
    else {
      const where = r.next ? r.next.name : r.step === 'ride' ? r.dest.name : r.pickup.name;
      const eta = Number.isFinite(r.remS) && o.gameTime > 0 ? hhmm(o.gameTime + (r.remS * (o.timeScale > 0 ? o.timeScale : 19)) / 60) : '';
      line2 = `${r.next && r.next.type !== 'pickup' ? '→ ' : ''}${where} · ${fmtDist(r.remM)}${eta ? ' · ' + eta : ''}`;
      if (r.hint === 'approach' && !hz) line2 = `${where} · arrêtez-vous 5 s`;
    }
    out.push(T(c2, fitSize(line2, s2, s2 * 0.75, w - 28 * k), 6, 'l', x0 + 14 * k, y + 14 * k + s1 + 8 * k, w - 28 * k, h - s1 - 26 * k, line2));
    return res;
  }

  // --- cartes « modales » (demande entrante, fin de course), centrées dans la zone sûre
  res.modal = true;
  const y0 = S.y0 + pad, h = S.y1 - S.y0 - 2 * pad;
  out.push(R(COL.hair2, x0 - 2 * k, y0 - 2 * k, w + 4 * k, h + 4 * k, 26 * k));
  out.push(R(COL.s1, x0, y0, w, h, 24 * k));
  const hh = (big ? 62 : 50) * k;
  if (v.phase === 'request' && v.offer) {
    const of = v.offer;
    const frac = of.ttl ? of.expiresIn / of.ttl : 0;
    out.push(R(COL.accent, x0, y0, w, hh + 24 * k, 24 * k));
    out.push(R(COL.s1, x0, y0 + hh, w, 27 * k, 0));
    out.push(T(COL.accentInk, (big ? 30 : 24) * k, 8, 'l', x0 + 22 * k, y0, w - 120 * k, hh, 'Nouvelle course'));
    out.push(T(COL.accentInk, (big ? 30 : 24) * k, 8, 'r', x0 + w - 122 * k, y0, 100 * k, hh, `${Math.ceil(of.expiresIn / 1000)} s`));
    countdown(out, frac, x0 + 22 * k, y0 + hh + 8 * k, w - 44 * k, 8 * k, COL.accent);
    let y = y0 + hh + 28 * k;
    const s1 = (big ? 38 : 28) * k, sp = (big ? 52 : 40) * k;
    const price = euros(of.price);
    const pw = textW(price, sp) + 8 * k;
    out.push(T(COL.accent, sp, 9, 'r', x0 + w - 22 * k - pw, y, pw, sp * 1.25, price));
    clientLine(out, of.client, x0 + 22 * k, y, sp * 1.25, s1, w - pw - 60 * k);
    y += sp * 1.25 + 4 * k;
    if (of.surge) { out.push(T(COL.warn, 20 * k, 6, 'r', x0 + 22 * k, y - 6 * k, w - 44 * k, 24 * k, `${of.surge} incluse`)); }
    y += 14 * k;
    const stop = (col, title, sub) => {
      const ts = (big ? 30 : 24) * k, ss = (big ? 23 : 18) * k;
      out.push(C(col, x0 + 34 * k, y + ts * 0.62, 8 * k));
      out.push(T(COL.text, fitSize(title, ts, ts * 0.72, w - 80 * k), 7, 'l', x0 + 56 * k, y, w - 78 * k, ts * 1.25, title));
      out.push(T(COL.text2, ss, 5, 'l', x0 + 56 * k, y + ts * 1.25, w - 78 * k, ss * 1.3, sub));
      y += ts * 1.25 + ss * 1.3 + 12 * k;
    };
    const yA = y;
    stop(COL.ok, of.pickup.name, `Prise en charge à ${fmtDist(of.approachM)} · ${fmtMin(of.approachS)}`);
    out.push(L(COL.s4, 3 * k, [x0 + 34 * k, yA + 32 * k, x0 + 34 * k, y + 8 * k]));
    stop(COL.danger, of.dest.name, `Course de ${fmtDist(of.tripM)} · ${fmtMin(of.tripS)}`);
    out.push(T(COL.text3, (big ? 19 : 16) * k, 5, 'c', x0, y0 + h - 40 * k, w, 30 * k, 'Accepter ou refuser sur l’appli RoadDeck'));
    return res;
  }
  if (v.phase === 'done' && v.last) {
    const l = v.last;
    const cancelled = !!l.cancelled;
    out.push(R(cancelled ? COL.s4 : COL.guide, x0, y0, w, hh + 24 * k, 24 * k));
    out.push(R(COL.s1, x0, y0 + hh, w, 27 * k, 0));
    out.push(T('ffffffff', (big ? 30 : 24) * k, 8, 'l', x0 + 22 * k, y0, w - 44 * k, hh, cancelled ? 'Course annulée' : 'Course terminée'));
    let y = y0 + hh + 18 * k;
    if (cancelled) {
      out.push(T(COL.text, 30 * k, 7, 'c', x0, y + 40 * k, w, 50 * k, l.cancelled === 'noshow' ? `${l.client} absent` : l.cancelled === 'client' ? `${l.client} a annulé` : 'Annulée par vous'));
      out.push(T(COL.text2, 22 * k, 5, 'c', x0, y + 96 * k, w, 34 * k, l.cancelFee ? `Frais d’annulation ${euros(l.cancelFee)}` : 'Aucun paiement'));
      return res;
    }
    const tot = `+${euros(l.total)}`;
    const hasB = !!(l.bonuses && l.bonuses.length);
    const sr = (big ? 21 : 17) * k, gap = 10 * k, sw = 5 * 2 * sr + 4 * gap;
    const bodyH = (big ? 94 : 74) * k + 2 * sr + 16 * k + 40 * k * 3 + (hasB ? 40 * k : 0);
    y += Math.max(0, (y0 + h - 12 * k - y - bodyH) / 2);
    out.push(T(COL.text, fitSize(tot, (big ? 76 : 60) * k, 40 * k, w - 40 * k), 9, 'c', x0, y, w, (big ? 90 : 70) * k, tot));
    y += (big ? 94 : 74) * k;
    if (l.stars != null) out.push(...stars(l.stars, x0 + (w - sw) / 2, y + sr, sr, gap));
    y += 2 * sr + 16 * k;
    const parts = [`Course ${euros(l.fare)}`];
    if (l.tip) parts.push(`pourboire ${euros(l.tip)}`);
    if (l.bonus) parts.push(`bonus ${euros(l.bonus)}`);
    if (l.net != null) parts.push(`net ${euros(l.net)}`);
    const det = parts.join(' · ');
    out.push(T(COL.text2, fitSize(det, 23 * k, 16 * k, w - 40 * k), 6, 'c', x0 + 20 * k, y, w - 40 * k, 32 * k, det));
    y += 40 * k;
    const cm = `« ${l.comment} »`;
    out.push(T(COL.text, fitSize(cm, 24 * k, 16 * k, w - 40 * k), 5, 'c', x0 + 20 * k, y, w - 40 * k, 34 * k, cm));
    y += 40 * k;
    const who = `${l.client} · ${l.dest}`;
    out.push(T(COL.text3, fitSize(who, 20 * k, 15 * k, w - 40 * k), 5, 'c', x0 + 20 * k, y, w - 40 * k, 30 * k, who));
    y += 40 * k;
    if (hasB) out.push(T(COL.warn, fitSize(`Défi : ${l.bonuses[0]}`, 21 * k, 15 * k, w - 40 * k), 7, 'c', x0 + 20 * k, y, w - 40 * k, 30 * k, `Défi : ${l.bonuses[0]}`));
    return res;
  }
  res.modal = false;
  out.length = 0;
  return res;
}

// ------------------------------------------------------------------ téléphone
const KIND_LABEL = { shared: 'Partagée', booking: 'Réservation', long: 'Longue course', return: 'Objet oublié' };
const eur0 = (v) => euros(v).replace(',00 €', ' €');
// pastilles (catégorie, type, profil) sur une ligne ; renvoie la hauteur
function chips(out, list, x, y, maxW, k) {
  let cx = x;
  const h = 30 * k, size = 15 * k;
  for (const it of list) {
    if (!it || !it[0]) continue;
    const [txt, bg, fg] = it;
    const w = textW(txt, size) + 22 * k;
    if (cx + w > x + maxW) break;
    out.push(R(bg, cx, y, w, h, 9 * k), T(fg, size, 7, 'c', cx, y, w, h, txt));
    cx += w + 8 * k;
  }
  return h;
}
function profileChip(p) { return p && p.id && p.id !== 'classique' ? [p.label, COL.s3, COL.text] : null; }
function catChip(c) { return c ? [c.label, c.id === 'premium' ? 'ffd60a33' : c.id === 'standard' ? COL.s3 : '0c6e4aff', c.id === 'premium' ? COL.warn : c.id === 'standard' ? COL.text2 : 'ffffffff'] : null; }
function kindChip(o) { const l = KIND_LABEL[o.kind]; return l ? [o.kind === 'booking' && o.booking ? `${l} ${o.booking.label}` : l, COL.accentSoft, COL.accent] : null; }
function mmss(s) { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

/**
 * Scène complète de l'appli chauffeur pour un téléphone (portrait).
 * @param {object} v  vue publique (Vtc.view())
 * @param {object} [x] { snap, route, gameTime, mode, seq } : guidage en cours (prochaine manœuvre), heure du jeu
 */
function phoneScene(v, W = 512, H = 1024, x = {}) {
  const k = W / 512;
  const out = [`RDS1 ${W} ${H} ${x.seq || 1}`, `F ${COL.bg}`];
  const M = 24 * k, cw = W - 2 * M;
  // barre d'état du téléphone
  const gt = x.gameTime > 0 ? hhmm(x.gameTime) : '';
  if (gt) out.push(T(COL.text, 22 * k, 7, 'l', M, 10 * k, 120 * k, 36 * k, gt));
  if (x.mode === 'demo') { out.push(R(COL.danger, W - M - 80 * k, 16 * k, 80 * k, 26 * k, 13 * k), T('ffffffff', 15 * k, 8, 'c', W - M - 80 * k, 16 * k, 80 * k, 26 * k, 'DÉMO')); }
  if (v && v.career && !(x.mode === 'demo')) {
    const lv = `${v.career.tierLabel} · niv. ${v.career.level}`;
    out.push(T(COL.text2, 17 * k, 7, 'r', W - M - 260 * k, 10 * k, 260 * k, 36 * k, lv));
  }
  // en-tête de l'appli
  let y = 56 * k;
  out.push(R(COL.accent, M, y + 6 * k, 40 * k, 40 * k, 12 * k));
  out.push(`P ${COL.accentInk} 4 ${[[0, -12], [9, 11], [0, 6], [-9, 11]].map(([a, b]) => `${f1(M + 20 * k + a * k)} ${f1(y + 26 * k + b * k)}`).join(' ')}`);
  out.push(T(COL.text, 26 * k, 8, 'l', M + 52 * k, y, 220 * k, 52 * k, 'RoadDeck VTC'));
  const on = !!(v && v.on);
  const pill = on ? (v.afterRide ? 'Dernière course' : v.onBreak ? 'En pause' : 'En ligne') : 'Hors ligne';
  const plw = textW(pill, 17 * k) + 44 * k;
  out.push(R(on ? '30d15826' : COL.s3, W - M - plw, y + 9 * k, plw, 34 * k, 17 * k));
  out.push(C(on ? (v.onBreak ? COL.warn : COL.ok) : COL.text3, W - M - plw + 18 * k, y + 26 * k, 6 * k));
  out.push(T(on ? (v.onBreak ? COL.warn : COL.ok) : COL.text2, 17 * k, 7, 'l', W - M - plw + 30 * k, y + 9 * k, plw - 34 * k, 34 * k, pill));
  y += 68 * k;

  if (!v) { out.push(T(COL.text2, 24 * k, 6, 'c', 0, H / 2 - 20 * k, W, 40 * k, 'RoadDeck VTC indisponible'), 'E'); return out.join('\n') + '\n'; }
  const today = v.today || { rides: 0, earnings: 0 };
  const svc = v.service || {};

  const card = (yy, hh, col = COL.s1) => { out.push(R(COL.hair, M - 1 * k, yy - 1 * k, cw + 2 * k, hh + 2 * k, 23 * k), R(col, M, yy, cw, hh, 22 * k)); };
  const bar = (frac, xx, yy, ww, hh, col) => countdown(out, frac, xx, yy, ww, hh, col);
  const big = v.phase === 'request' || v.phase === 'done';
  if (!big) {
    // gains du jour : net en grand, brut et courses dessous
    card(y, 132 * k);
    out.push(T(COL.text2, 15 * k, 7, 'l', M + 20 * k, y + 14 * k, 220 * k, 24 * k, 'AUJOURD’HUI · NET'));
    const net = today.net != null ? today.net : today.earnings;
    out.push(T(net < 0 ? COL.danger : COL.text, 50 * k, 9, 'l', M + 20 * k, y + 38 * k, cw - 40 * k, 58 * k, euros(net)));
    const facts = `brut ${eur0(today.earnings)} · ${today.rides} course${today.rides > 1 ? 's' : ''} · ${String(Math.round((today.km || 0) * 10) / 10).replace('.', ',')} km`;
    out.push(T(COL.text2, fitSize(facts, 18 * k, 14 * k, cw - 150 * k), 6, 'l', M + 20 * k, y + 96 * k, cw - 150 * k, 28 * k, facts));
    if (today.rating) { out.push(star(COL.star, W - M - 92 * k, y + 110 * k, 10 * k), T(COL.text, 18 * k, 7, 'l', W - M - 76 * k, y + 96 * k, 60 * k, 28 * k, rating(today.rating))); }
    y += 150 * k;
  }

  const phase = v.phase;
  if (phase === 'offline' || phase === 'idle') {
    const ev = (v.events || [])[0];
    const ch = 236 * k;
    card(y, ch);
    const cx = W / 2, cy = y + 92 * k;
    let t1, t2, c2 = COL.text2;
    if (phase === 'idle' && !v.onBreak && svc.state !== 'force') {
      for (const [r, c] of [[78, 'ff8a1e22'], [56, 'ff8a1e44'], [34, 'ff8a1e88']]) out.push(O(c, 3 * k, cx, cy, r * k));
      out.push(C(COL.accent, cx, cy, 14 * k));
      t1 = 'Recherche de courses…';
      if (ev) { t2 = `${ev.label}${ev.detail ? ' · ' + ev.detail : ''}`; c2 = COL.warn; }
      else if (svc.state === 'advise') { t2 = 'Pause conseillée'; c2 = COL.warn; }
      else t2 = v.demand > 1.15 ? 'Forte demande en ce moment' : 'Les demandes arrivent ici';
    } else if (phase === 'idle') {
      out.push(O(COL.warn, 6 * k, cx, cy, 46 * k));
      out.push(R(COL.warn, cx - 16 * k, cy - 22 * k, 10 * k, 44 * k, 3 * k), R(COL.warn, cx + 6 * k, cy - 22 * k, 10 * k, 44 * k, 3 * k));
      t1 = v.onBreak ? 'En pause' : 'Pause obligatoire';
      t2 = svc.pauseS ? `${Math.round(svc.pauseS / 60)} min sans conduire pour reprendre` : 'Pas de demande pendant la pause';
      c2 = COL.warn;
    } else {
      out.push(O(COL.s4, 6 * k, cx, cy, 46 * k));
      out.push(L(COL.text3, 7 * k, [cx, cy - 58 * k, cx, cy - 18 * k]));
      t1 = 'Vous êtes hors ligne';
      t2 = 'Touche Accepter : passer en ligne';
    }
    out.push(T(COL.text, 26 * k, 8, 'c', M, y + 160 * k, cw, 36 * k, t1));
    out.push(T(c2, fitSize(t2, 17 * k, 13 * k, cw - 40 * k), 5, 'c', M + 20 * k, y + 196 * k, cw - 40 * k, 28 * k, t2));
    y += ch + 16 * k;
    // réservation à venir
    const b = (v.bookings || [])[0];
    if (b) {
      card(y, 84 * k, COL.s2);
      out.push(T(COL.accent, 15 * k, 8, 'l', M + 20 * k, y + 10 * k, cw - 40 * k, 24 * k, `RÉSERVATION · ${b.label}`));
      const bt = `${b.client.name} · ${b.pickup}`;
      out.push(T(COL.text, fitSize(bt, 20 * k, 14 * k, cw - 150 * k), 7, 'l', M + 20 * k, y + 38 * k, cw - 150 * k, 32 * k, bt));
      out.push(T(COL.text2, 18 * k, 7, 'r', W - M - 140 * k, y + 38 * k, 120 * k, 32 * k, eur0(b.price)));
      y += 100 * k;
    }
    // objectifs de la semaine
    card(y, H - y - 40 * k);
    out.push(T(COL.text2, 15 * k, 7, 'l', M + 20 * k, y + 14 * k, cw - 40 * k, 24 * k, 'OBJECTIFS DE LA SEMAINE'));
    let yy = y + 46 * k;
    for (const c of (v.week && v.week.objectives) || []) {
      if (yy > H - 110 * k) break;
      const lbl = oneLine(c.label);
      out.push(T(COL.text, fitSize(lbl, 18 * k, 13 * k, cw - 130 * k), 6, 'l', M + 20 * k, yy, cw - 130 * k, 26 * k, lbl));
      out.push(T(c.done ? COL.ok : COL.accent, 17 * k, 8, 'r', W - M - 120 * k, yy, 100 * k, 26 * k, c.done ? 'Réussi' : `+${eur0(c.reward)}`));
      bar(Math.min(1, (c.progress || 0) / c.goal), M + 20 * k, yy + 32 * k, cw - 40 * k, 8 * k, c.done ? COL.ok : COL.accent);
      yy += 62 * k;
    }
  } else if (phase === 'request' && v.offer) {
    const of = v.offer;
    const frac = of.ttl ? of.expiresIn / of.ttl : 0;
    const top = y;
    card(top, H - top - 40 * k);
    out.push(T(COL.accent, 17 * k, 8, 'l', M + 20 * k, y + 16 * k, cw - 120 * k, 28 * k, of.kind === 'return' ? 'OBJET OUBLIÉ' : 'NOUVELLE COURSE'));
    out.push(T(COL.text, 22 * k, 8, 'r', W - M - 110 * k, y + 16 * k, 90 * k, 28 * k, `${Math.ceil(of.expiresIn / 1000)} s`));
    countdown(out, frac, M + 20 * k, y + 52 * k, cw - 40 * k, 10 * k, COL.accent);
    y += 74 * k;
    chips(out, [catChip(of.category), kindChip(of), profileChip(of.client.profile)], M + 20 * k, y, cw - 40 * k, k);
    y += 40 * k;
    const price = euros(of.price);
    out.push(T(COL.text, 62 * k, 9, 'l', M + 20 * k, y, cw - 40 * k, 70 * k, price));
    y += 70 * k;
    const sub = of.kind === 'return' ? `${of.lost.item} · ${of.client.name}` : of.surge ? `Prix estimé · ${of.surge}` : of.event ? `Prix estimé · ${of.event}` : 'Prix estimé';
    out.push(T(of.surge ? COL.warn : COL.text2, fitSize(sub, 17 * k, 13 * k, cw - 40 * k), 6, 'l', M + 20 * k, y, cw - 40 * k, 26 * k, sub));
    y += 36 * k;
    const clients = of.clients || [of.client];
    for (const c of clients) {
      clientLine(out, c, M + 20 * k, y, 38 * k, clients.length > 1 ? 24 * k : 28 * k, cw - 40 * k);
      y += clients.length > 1 ? 40 * k : 52 * k;
    }
    y += 6 * k;
    const stops = of.stops || [];
    const compact = stops.length > 2;
    const step = compact ? 64 * k : 92 * k;
    const yA = y;
    stops.forEach((st, i) => {
      const col = st.type === 'pickup' ? COL.ok : st.type === 'via' ? COL.warn : COL.danger;
      const lbl = st.type === 'pickup' ? `PRISE EN CHARGE${clients.length > 1 ? ' · ' + st.who : ''}` : st.type === 'via' ? 'PASSAGE' : st.type === 'deliver' ? 'REMISE DE L’OBJET' : `DÉPOSE${clients.length > 1 ? ' · ' + st.who : ''}`;
      out.push(C(col, M + 34 * k, y + 15 * k, 8 * k));
      out.push(T(COL.text2, 14 * k, 7, 'l', M + 56 * k, y, cw - 76 * k, 22 * k, lbl));
      out.push(T(COL.text, fitSize(st.name, compact ? 20 * k : 24 * k, 14 * k, cw - 76 * k), 7, 'l', M + 56 * k, y + 22 * k, cw - 76 * k, 32 * k, st.name));
      if (!compact) {
        const sub2 = i === 0 ? `à ${fmtDist(of.approachM)} · ${fmtMin(of.approachS)}` : i === stops.length - 1 && of.tripM ? `${fmtDist(of.tripM)} · ${fmtMin(of.tripS)}` : '';
        if (sub2) out.push(T(COL.text2, 17 * k, 5, 'l', M + 56 * k, y + 56 * k, cw - 76 * k, 26 * k, sub2));
      }
      y += step;
    });
    if (stops.length > 1) out.push(L(COL.s4, 3 * k, [M + 34 * k, yA + 28 * k, M + 34 * k, y - step + 6 * k]));
    // boutons
    const by = H - 40 * k - 24 * k - 84 * k, bw = (cw - 40 * k - 14 * k) / 2;
    out.push(R(COL.s3, M + 20 * k, by, bw, 84 * k, 18 * k), T(COL.text, 24 * k, 8, 'c', M + 20 * k, by, bw, 84 * k, 'Refuser'));
    out.push(R(COL.accent, M + 34 * k + bw, by, bw, 84 * k, 18 * k), T(COL.accentInk, 24 * k, 8, 'c', M + 34 * k + bw, by, bw, 84 * k, 'Accepter'));
  } else if ((phase === 'pickup' || phase === 'ride') && v.ride) {
    const r = v.ride;
    const top = y;
    card(top, H - top - 40 * k);
    const step = r.kind === 'return' ? 'OBJET À RENDRE' : r.step === 'ride' ? 'EN COURSE' : r.booking ? `RÉSERVATION ${r.booking.label}` : 'EN ROUTE VERS LE CLIENT';
    out.push(T(r.step === 'ride' ? COL.ok : COL.accent, 16 * k, 8, 'l', M + 20 * k, y + 16 * k, cw - 180 * k, 26 * k, step));
    chips(out, [profileChip(r.client.profile), catChip(r.category && r.category.id !== 'standard' ? r.category : null)].filter(Boolean).slice(0, 1), W - M - 170 * k, y + 14 * k, 150 * k, k);
    y += 50 * k;
    const multi = (r.clients || []).length > 1;
    out.push(T(COL.accent, 30 * k, 8, 'r', W - M - 150 * k, y, 130 * k, 46 * k, euros(r.est)));
    if (multi) {
      // course partagée : un client par ligne (nom entier et sa note), au lieu de « Mei & Hu… » tronqué sur une ligne
      const nw = Math.max(...r.clients.map((c) => nameWidth(c.name, 28 * k)));
      r.clients.forEach((c, i) => { clientLine(out, c, M + 20 * k, y + (i ? 2 : 4) * k, 40 * k, 28 * k, cw - 170 * k, COL.text, nw); y += 40 * k; });
      y += 14 * k;
    } else {
      clientLine(out, r.client, M + 20 * k, y, 46 * k, 32 * k, cw - 170 * k);
      y += 52 * k;
    }
    // dernière réplique du client
    if (r.line) {
      const q = `« ${r.line.text} »`;
      out.push(T(COL.text2, fitSize(q, 17 * k, 12 * k, cw - 40 * k), 5, 'l', M + 20 * k, y, cw - 40 * k, 26 * k, q));
    } else if (r.presse) {
      const t = `Client pressé : ${mmss(r.presse.elapsedS)} / ${mmss(r.presse.targetS)}`;
      out.push(T(r.presse.elapsedS > r.presse.targetS ? COL.danger : COL.warn, 17 * k, 7, 'l', M + 20 * k, y, cw - 40 * k, 26 * k, t));
    }
    y += 34 * k;
    // consigne / guidage / incident
    const panelH = 112 * k;
    let col = COL.guide, l1 = '', l2 = '';
    const I = r.incident;
    if (r.hint === 'sick' || (I && I.type === 'sick' && I.state !== 'done')) {
      col = '7a1f1aff';
      if (I && I.state === 'stopped') { l1 = 'Le client reprend l’air…'; l2 = 'Restez à l’arrêt quelques secondes'; }
      else { l1 = 'Arrêt d’urgence demandé'; l2 = `Arrêtez-vous dès que possible${v.hazardKnown === false ? '' : ', warnings'} · ${mmss(I ? I.sinceS : 0)}`; }
    } else if (r.hint === 'noshow') { col = '5c4a00ff'; l1 = `Client absent · ${mmss(I && I.leftS)}`; l2 = 'Attente maximale, puis frais d’annulation'; }
    else if (r.hint === 'early') { col = '5c4a00ff'; l1 = 'En avance'; l2 = r.booking ? `Client prêt vers ${r.booking.label}, patientez` : 'Patientez'; }
    else if (r.hint === 'hazard') { col = '5c4a00ff'; l1 = 'Allumez les warnings'; l2 = r.next.type === 'pickup' ? `pour faire monter ${r.next.who}` : r.next.type === 'deliver' ? 'pour rendre l’objet' : `pour déposer ${r.next.who}`; }
    else if (r.hint === 'stop') { col = '5c4a00ff'; l1 = 'Arrêtez-vous'; l2 = v.hazardKnown === false ? 'arrêt de 5 s, moteur au ralenti' : 'puis allumez les warnings'; }
    else if (r.hint === 'wait') { col = COL.guide2; l1 = r.next.type === 'pickup' ? 'Le client monte…' : 'Le client descend…'; l2 = 'portière'; }
    else {
      const m = x.route && x.snap && x.route.maneuvers ? x.route.maneuvers[clamp(x.snap.ni, 0, x.route.maneuvers.length - 1)] : null;
      if (m && x.snap.st !== 'arrived') {
        const d = Math.max(0, m.s - x.snap.s);
        l1 = d > 2000 ? `Suivez la route · ${fmtDist(d)}` : `${fmtDist(d)} · ${oneLine(m.short || m.text)}`;
        l2 = m.dir ? `Direction ${m.dir}` : r.next.name;
      } else { l1 = fmtDist(r.remM) || '…'; l2 = r.guided ? r.next.name : 'Guidage arrêté'; }
      if (r.jam && !l2) l2 = 'Embouteillage signalé';
    }
    out.push(R(col, M + 20 * k, y, cw - 40 * k, panelH, 16 * k));
    out.push(T('ffffffff', fitSize(l1, 30 * k, 18 * k, cw - 72 * k), 8, 'l', M + 36 * k, y + 12 * k, cw - 72 * k, 48 * k, l1));
    out.push(T('e4f6eeff', fitSize(l2, 19 * k, 13 * k, cw - 72 * k), 6, 'l', M + 36 * k, y + 62 * k, cw - 72 * k, 36 * k, l2));
    y += panelH + 20 * k;
    // étapes (toutes : prises en charge, passage, déposes)
    const stops = r.stops || [];
    const compact = stops.length > 2;
    const sh = compact ? 56 * k : 86 * k;
    const yA = y;
    const remTxt = `${fmtDist(r.remM)}${Number.isFinite(r.remS) ? ' · ' + fmtMin(r.remS) : ''}`;
    stops.forEach((st) => {
      const colS = st.type === 'pickup' ? COL.ok : st.type === 'via' ? COL.warn : COL.danger;
      out.push(st.done ? C(colS, M + 34 * k, y + 15 * k, 8 * k) : O(colS, 3 * k, M + 34 * k, y + 15 * k, 7 * k));
      const lbl = st.type === 'pickup' ? `PRISE EN CHARGE${multi ? ' · ' + st.who : ''}` : st.type === 'via' ? 'PASSAGE' : st.type === 'deliver' ? 'REMISE DE L’OBJET' : `DÉPOSE${multi ? ' · ' + st.who : ''}`;
      out.push(T(st.cur ? COL.accent : COL.text2, 14 * k, 7, 'l', M + 56 * k, y, cw - 76 * k, 22 * k, lbl));
      out.push(T(st.done ? COL.text3 : COL.text, fitSize(st.name, compact ? 19 * k : 22 * k, 14 * k, cw - 76 * k), 7, 'l', M + 56 * k, y + 22 * k, cw - 76 * k, 30 * k, st.name));
      if (!compact && st.cur) out.push(T(COL.text2, 16 * k, 5, 'l', M + 56 * k, y + 52 * k, cw - 76 * k, 24 * k, remTxt));
      y += sh;
    });
    if (stops.length > 1) out.push(L(COL.s4, 3 * k, [M + 34 * k, yA + 26 * k, M + 34 * k, y - sh + 6 * k]));
    // conduite
    const ev = r.ev || {};
    const chipsEv = [['Excès', ev.speeding], ['À-coups', (ev.brake || 0) + (ev.accel || 0)], ['Chocs', ev.crash]];
    const chw = (cw - 40 * k - 20 * k) / 3, cy2 = H - 40 * k - 24 * k - 70 * k;
    if (y < cy2 - 30 * k) {
      const tip = v.hazardKnown === false ? 'À l’arrivée : arrêt de 5 s à moins de 30 m' : 'À l’arrivée : arrêt à moins de 30 m + warnings';
      out.push(T(COL.text3, fitSize(tip, 16 * k, 12 * k, cw - 40 * k), 5, 'l', M + 20 * k, y + 2 * k, cw - 40 * k, 26 * k, tip));
    }
    chipsEv.forEach(([lbl, n], i) => {
      const cx = M + 20 * k + i * (chw + 10 * k);
      out.push(R(n ? 'ff453a26' : COL.s2, cx, cy2, chw, 70 * k, 14 * k));
      out.push(T(n ? COL.danger : COL.text, 28 * k, 8, 'c', cx, cy2 + 4 * k, chw, 38 * k, String(n || 0)));
      out.push(T(COL.text2, 14 * k, 6, 'c', cx, cy2 + 42 * k, chw, 22 * k, lbl));
    });
  } else if (phase === 'done' && v.last) {
    const l = v.last;
    const top = y;
    card(top, H - top - 40 * k);
    const cancelled = !!l.cancelled;
    out.push(T(cancelled ? COL.text2 : COL.ok, 17 * k, 8, 'l', M + 20 * k, y + 16 * k, cw - 40 * k, 28 * k, cancelled ? 'COURSE ANNULÉE' : l.kind === 'return' ? 'OBJET RENDU' : 'COURSE TERMINÉE'));
    y += 56 * k;
    if (cancelled) {
      const why = l.cancelled === 'noshow' ? `${l.client} ne s’est pas présenté` : l.cancelled === 'client' ? `${l.client} a annulé` : 'Annulée par vous';
      out.push(T(COL.text, fitSize(why, 28 * k, 18 * k, cw), 7, 'c', M, y + 100 * k, cw, 44 * k, why));
      out.push(T(COL.text2, 19 * k, 5, 'c', M, y + 150 * k, cw, 30 * k, l.cancelFee ? `Frais d’annulation : ${euros(l.cancelFee)}` : 'Aucun paiement'));
      if (l.cancelFee) out.push(T(COL.text, 22 * k, 7, 'c', M, y + 190 * k, cw, 34 * k, `Net ${euros(l.net)}`));
    } else {
      out.push(T(COL.text, 66 * k, 9, 'c', M, y, cw, 76 * k, `+${euros(l.total)}`));
      y += 80 * k;
      if (l.stars != null) {
        const sr = 20 * k, gap = 12 * k, sw = 10 * sr + 4 * gap;
        out.push(...stars(l.stars || 0, (W - sw) / 2, y + sr, sr, gap));
        y += 2 * sr + 14 * k;
      }
      const cm = `« ${l.comment} »`;
      out.push(T(COL.text, fitSize(cm, 20 * k, 13 * k, cw - 40 * k), 5, 'c', M + 20 * k, y, cw - 40 * k, 30 * k, cm));
      y += 40 * k;
      const row = (lbl, val, col = COL.text) => {
        out.push(L(COL.hair, 1 * k, [M + 20 * k, y, W - M - 20 * k, y]));
        out.push(T(COL.text2, fitSize(lbl, 18 * k, 13 * k, cw - 200 * k), 6, 'l', M + 20 * k, y, cw - 200 * k, 42 * k, lbl));
        out.push(T(col, 19 * k, 8, 'r', W - M - 180 * k, y, 160 * k, 42 * k, val));
        y += 42 * k;
      };
      if (l.clients && l.clients.length > 1) for (const c of l.clients) row(`${c.name} · ${c.stars}★`, euros(c.fare));
      else row(`Course · ${String(l.km).replace('.', ',')} km${l.surge ? ' · ' + l.surge : ''}`, euros(l.fare));
      if (l.tip) row('Pourboire', `+${euros(l.tip)}`, COL.ok);
      if (l.bonus) row(oneLine((l.bonuses || [])[0] || 'Bonus'), `+${euros(l.bonus)}`, COL.warn);
      if (l.commission) row('Commission', `−${euros(l.commission)}`, COL.text2);
      row(`Carburant · ${String(l.fuelL).replace('.', ',')} L${l.fuelEst ? ' (estimé)' : ''}`, `−${euros(l.fuelCost)}`, COL.text2);
      if (l.fees) row('Frais du véhicule', `−${euros(l.fees)}`, COL.text2);
      out.push(L(COL.hair, 1 * k, [M + 20 * k, y, W - M - 20 * k, y]));
      out.push(T(COL.text, 21 * k, 8, 'l', M + 20 * k, y, cw - 200 * k, 46 * k, 'Bénéfice net'));
      out.push(T(l.net < 0 ? COL.danger : COL.ok, 23 * k, 9, 'r', W - M - 180 * k, y, 160 * k, 46 * k, euros(l.net)));
      y += 50 * k;
      // XP, niveau
      const tb = H - 40 * k - 24 * k - 64 * k;
      const lvl = l.levelUp ? (l.levelUp.tier ? `Palier ${l.levelUp.tier} !` : `Niveau ${l.levelUp.level} !`) : v.career ? `${v.career.tierLabel} · niveau ${v.career.level}` : '';
      out.push(R(l.levelUp ? COL.accentSoft : COL.s2, M + 20 * k, tb, cw - 40 * k, 64 * k, 14 * k));
      out.push(T(COL.accent, 22 * k, 9, 'l', M + 36 * k, tb, 140 * k, 64 * k, `+${l.xp || 0} XP`));
      out.push(T(l.levelUp ? COL.accent : COL.text, fitSize(lvl, 20 * k, 14 * k, cw - 210 * k), 8, 'r', M + 170 * k, tb, cw - 206 * k, 64 * k, lvl));
    }
  }
  // indicateur « accueil » du téléphone
  out.push(R('ffffff55', W / 2 - 70 * k, H - 18 * k, 140 * k, 6 * k, 3 * k));
  out.push('E');
  return out.join('\n') + '\n';
}

module.exports = { cabinOverlay, phoneScene, COL };
