'use strict';
// Interface des écrans de la cabine (écran GPS /ingame/scene.txt, téléphone /ingame/phone.txt) : palettes jour / nuit
// et primitives RDS1 (format décrit en tête de server/ingame.js), partagées par ingame.js, vtcscreen.js,
// extras-screen.js, gpspro.js et modules.js.
//
// Règles de lisibilité (petit écran vu de loin dans un jeu) :
//   - textes en Inter Semibold (graisse 6) ou Bold (graisse 8) ; jamais sous 26 px (écran GPS, texture de 1024) ni
//     sous 30 px (téléphone, texture de 512) ;
//   - contrastes forts : texte presque noir sur fond clair le jour, blanc ou gris très clair sur fond sombre la nuit ;
//     aucune information en gris foncé sur noir ;
//   - rendu plat : ni ombre, ni halo, ni flou (filets et aplats seulement).
// Le thème suit celui de la carte (web/mapstyle.js pickTheme : jour de 6 h 30 à 20 h 30, heure du jeu).

const f1 = (v) => (Math.round(v * 10) / 10).toString();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const oneLine = (t) => String(t == null ? '' : t).replace(/[\r\n]+/g, ' ').trim();
// largeur approximative d'un texte en Inter (graisse 6 à 8)
const textW = (t, size) => String(t).length * size * 0.6;
// taille (de max à min) pour que le texte tienne dans la largeur w (au-delà : points de suspension de la DLL)
const fitSize = (t, max, min, w) => clamp(w / Math.max(1, String(t).length * 0.6), min, max);

const R = (c, x, y, w, h, r) => `R ${c} ${f1(x)} ${f1(y)} ${f1(w)} ${f1(h)} ${f1(Math.max(0, Math.min(r, w / 2, h / 2)))}`;
const T = (c, size, weight, align, x, y, w, h, txt) => `T ${c} ${f1(size)} ${weight} ${align} ${f1(x)} ${f1(y)} ${f1(w)} ${f1(h)} ${oneLine(txt)}`;
const C = (c, x, y, r) => `C ${c} ${f1(x)} ${f1(y)} ${f1(r)}`;
const O = (c, w, x, y, r) => `O ${c} ${f1(w)} ${f1(x)} ${f1(y)} ${f1(r)}`;
const L = (c, w, pts) => `L ${c} ${f1(w)} ${pts.length / 2} ${pts.map(f1).join(' ')}`;
const P = (c, pts) => `P ${c} ${pts.length / 2} ${pts.map(f1).join(' ')}`;

// Palettes (RRGGBBAA). Couleurs « vives » (accent, ok, danger, warn) : aplats (boutons, pastilles) ; leurs variantes
// « …Tx » : texte posé sur le fond du thème (orange foncé le jour : l'orange vif sur blanc ne se lit pas).
const PAL = {
  jour: {
    id: 'jour',
    bg: 'e8ebefff',       // fond du téléphone (clair, pas blanc)
    card: 'fbfcfdff',     // cartes
    card2: 'dfe3e9ff',    // carte secondaire, tuiles, rails des barres
    line: 'c3cad4ff',     // filets et contours
    tx: '0e1218ff', tx2: '2f3845ff', tx3: '4c5664ff',
    accent: 'ff8a1eff', accentInk: '1f1000ff', accentTx: 'b84f00ff', accentSoft: 'ffe2c4ff',
    ok: '1e9e4aff', okInk: 'ffffffff', okTx: '137a37ff', okSoft: 'd3f0dcff',
    danger: 'e5372bff', dangerTx: 'c0241aff', dangerSoft: 'fbd9d6ff',
    warn: 'ffc21aff', warnInk: '1f1600ff', warnTx: '8a5a00ff', warnSoft: 'fff0c2ff',
    guide: '0c6e4aff', guide2: '085a3cff', guideTx: 'ffffffff', guideTx2: 'd8f3e6ff',
    star: 'f5a400ff', starOff: 'c9cfd8ff',
    // écran GPS : bandeau d'informations du bas, pastilles de la carte
    panel: 'fbfcfdff', panelLine: '9aa3b0ff', plate: 'fbfcfdff',
  },
  nuit: {
    id: 'nuit',
    bg: '0b0f15ff',
    card: '19202bff',
    card2: '262f3dff',
    line: '3a4555ff',
    tx: 'ffffffff', tx2: 'dde3ebff', tx3: 'b4bdcaff',
    accent: 'ff8a1eff', accentInk: '1f1000ff', accentTx: 'ffa04aff', accentSoft: '4a2a0cff',
    ok: '2fc25fff', okInk: '04130aff', okTx: '5be08aff', okSoft: '133a22ff',
    danger: 'ff4f44ff', dangerTx: 'ff7a70ff', dangerSoft: '4a1714ff',
    warn: 'ffd23fff', warnInk: '1f1600ff', warnTx: 'ffd95eff', warnSoft: '3e3410ff',
    guide: '0c6e4aff', guide2: '085a3cff', guideTx: 'ffffffff', guideTx2: 'd8f3e6ff',
    star: 'ffc61aff', starOff: '4a5566ff',
    panel: '161d28ff', panelLine: '45526488', plate: '161d28ff',
  },
};
const pal = (id) => PAL[id === 'jour' ? 'jour' : 'nuit'];

// Thème d'un écran : x.theme ('jour' | 'nuit', donné par le serveur) ; à défaut, heure du jeu (comme la carte)
function themeOf(x) {
  if (x && (x.theme === 'jour' || x.theme === 'nuit')) return x.theme;
  const MS = require('../web/mapstyle');
  return MS.themeId(x && +x.gameTime);
}

// étoile pleine à 5 branches centrée en (x, y)
function star(c, x, y, r) {
  const p = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r;
    p.push(x + rr * Math.cos(a), y + rr * Math.sin(a));
  }
  return P(c, p);
}

// Panneau de limitation (disque blanc cerclé de rouge), centré en (x, y)
function limitSign(v, x, y, r) {
  const n = String(Math.round(v));
  return [C('e5372bff', x, y, r), C('ffffffff', x, y, r * 0.76), T('111111ff', fitSize(n, r * 0.98, r * 0.7, r * 1.45), 8, 'c', x - r, y - r, 2 * r, 2 * r, n)];
}

// Touche du clavier (« Inser », « Suppr ») : contour de la couleur du texte, fond fill ; renvoie la largeur
function keycap(out, txt, x, y, h, size, fg, fill) {
  const w = textW(txt, size) + h * 0.8;
  out.push(R(fg, x, y, w, h, h * 0.24), R(fill, x + 3, y + 3, w - 6, h - 6, h * 0.2), T(fg, size, 8, 'c', x, y, w, h, txt));
  return w;
}

// Coupe un texte en lignes d'au plus w px (taille size) ; au-delà de max lignes, la dernière est tronquée par la DLL
// (points de suspension : elle reçoit tout le reste)
function wrap(text, size, w, max = 2) {
  const words = oneLine(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const t = cur ? `${cur} ${words[i]}` : words[i];
    if (cur && textW(t, size) > w) {
      if (lines.length === max - 1) { lines.push(words.slice(i - cur.split(' ').length).join(' ')); return lines; }
      lines.push(cur); cur = words[i];
    } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

// ------------------------------------------------------------------ téléphone (portrait, texture de 512 de large)
const PHONE_MIN = 30;   // plus petite taille de texte du téléphone (px d'une texture de 512)
/**
 * Cadre commun des écrans du téléphone : fond, barre d'état (heure du jeu, pastille d'état). x : { gameTime, theme,
 * mode, seq } ; pill : { text, tone: 'ok' | 'warn' | 'off' } ou null.
 * Renvoie { out, p, k, W, H, M, cw, y (haut du contenu), card(), band(), button(), bar(), end() }.
 */
function phoneFrame(W, H, x, pill) {
  x = x || {};
  const k = W / 512, p = pal(themeOf(x));
  const out = [`RDS1 ${W} ${H} ${x.seq || 1}`, `F ${p.bg}`];
  const M = 22 * k, cw = W - 2 * M;
  const mm = Math.floor(+x.gameTime || 0);
  if (x.gameTime > 0) out.push(T(p.tx, 34 * k, 8, 'l', M + 4 * k, 12 * k, 120 * k, 52 * k, `${String(Math.floor((mm % 1440) / 60)).padStart(2, '0')}:${String(mm % 60).padStart(2, '0')}`));
  if (x.mode === 'demo') out.push(R(p.danger, M + 124 * k, 18 * k, 104 * k, 40 * k, 20 * k), T('ffffffff', 30 * k, 8, 'c', M + 124 * k, 18 * k, 104 * k, 40 * k, 'DÉMO'));
  if (pill && pill.text) {
    const tone = pill.tone === 'ok' ? [p.okSoft, p.ok, p.okTx] : pill.tone === 'warn' ? [p.warnSoft, p.warn, p.warnTx] : [p.card2, p.tx3, p.tx2];
    const pw = textW(pill.text, 30 * k) + 58 * k;
    out.push(R(tone[0], W - M - pw, 14 * k, pw, 48 * k, 24 * k), C(tone[1], W - M - pw + 24 * k, 38 * k, 8 * k));
    out.push(T(tone[2], 30 * k, 8, 'l', W - M - pw + 40 * k, 14 * k, pw - 44 * k, 48 * k, pill.text));
  }
  const f = { out, p, k, W, H, M, cw, y: 78 * k };
  // carte : filet de 2 px + aplat (rendu plat)
  f.card = (y, h, fill = p.card, line = p.line) => { out.push(R(line, M, y, cw, h, 26 * k), R(fill, M + 2 * k, y + 2 * k, cw - 4 * k, h - 4 * k, 24 * k)); };
  // bandeau plein (haut d'une carte, panneau de consigne)
  f.band = (y, h, fill, x0 = M, w = cw, r = 24 * k) => { out.push(R(fill, x0, y, w, h, r)); };
  // gros bouton de statut, avec la touche du clavier qui le déclenche (facultative)
  f.button = (x0, y, w, h, fill, ink, label, key) => {
    out.push(R(fill, x0, y, w, h, 24 * k));
    if (key) {
      out.push(T(ink, fitSize(label, 40 * k, PHONE_MIN * k, w - 24 * k), 8, 'c', x0, y + 8 * k, w, h * 0.5, label));
      const kw = textW(key, 30 * k) + 0.8 * 46 * k;
      keycap(out, key, x0 + (w - kw) / 2, y + h * 0.56, 46 * k, 30 * k, ink, fill);
    } else out.push(T(ink, fitSize(label, 40 * k, PHONE_MIN * k, w - 24 * k), 8, 'c', x0, y, w, h, label));
  };
  // barre de progression (rail + remplissage)
  f.bar = (frac, x0, y, w, h, col) => { out.push(R(p.card2, x0, y, w, h, h / 2)); if (frac > 0.01) out.push(R(col, x0, y, Math.max(h, w * clamp(frac, 0, 1)), h, h / 2)); };
  f.end = () => { out.push(R(p.id === 'jour' ? '0e121866' : 'ffffff66', W / 2 - 70 * k, H - 16 * k, 140 * k, 6 * k, 3 * k), 'E'); return out.join('\n') + '\n'; };
  return f;
}

module.exports = { PAL, pal, themeOf, f1, clamp, oneLine, textW, fitSize, R, T, C, O, L, P, star, limitSign, keycap, wrap, phoneFrame, PHONE_MIN };
