'use strict';
// Téléphone en cabine (/ingame/phone.txt, format RDS1 décrit en tête de server/ingame.js) pour les packs « livreur »
// et « autoecole » : même style que l'appli chauffeur du VTC (server/vtcscreen.js) : thème jour / nuit de la carte,
// cartes contrastées, gros chiffres, textes d'au moins 30 px en Semibold / Bold (server/cabin-ui.js).
// Rendu plat : ni ombre, ni halo, ni flou.

const UI = require('./cabin-ui');
const { oneLine, textW, fitSize, R, T, C, O, wrap } = UI;

const euros = (v) => `${(Math.round((+v || 0) * 100) / 100).toFixed(2).replace('.', ',')} €`;
function fmtDist(m) {
  if (!Number.isFinite(m)) return '';
  if (m < 1000) return `${m < 100 ? Math.max(0, Math.round(m / 10) * 10) : Math.round(m / 50) * 50} m`;
  return `${(Math.round(m / 100) / 10).toFixed(1).replace('.', ',')} km`;
}
// pastille du type de colis : [texte, fond, encre]
function kindTag(p, kind) {
  return kind === 'urgent' ? [p.danger, 'ffffffff'] : kind === 'fragile' ? [p.warn, p.warnInk] : [p.card2, p.tx];
}
function chip(f, txt, x, y, kind) {
  const { out, p, k } = f;
  const [bg, fg] = kindTag(p, kind);
  const w = textW(txt, 30 * k) + 24 * k;
  out.push(R(bg, x, y, w, 46 * k, 14 * k), T(fg, 30 * k, 8, 'c', x, y, w, 46 * k, txt));
  return w;
}
// héros : pictogramme d'état, titre, sous-titre
function hero(f, y, h, title, sub, subCol, icon) {
  const { out, p, k, M, cw, W } = f;
  f.card(y, h);
  icon(W / 2, y + 96 * k);
  out.push(T(p.tx, fitSize(title, 42 * k, 32 * k, cw - 48 * k), 8, 'c', M + 24 * k, y + 170 * k, cw - 48 * k, 56 * k, title));
  if (sub) out.push(T(subCol || p.tx2, fitSize(sub, 32 * k, 30 * k, cw - 48 * k), 6, 'c', M + 24 * k, y + 224 * k, cw - 48 * k, 44 * k, sub));
}
const radar = (f) => (cx, cy) => {
  const { out, p, k } = f;
  for (const [r, a] of [[80, 0.25], [58, 0.5], [36, 1]]) out.push(O(p.accent.slice(0, 6) + Math.round(a * 255).toString(16).padStart(2, '0'), 5 * k, cx, cy, r * k));
  out.push(C(p.accent, cx, cy, 16 * k));
};
const boxIcon = (f) => (cx, cy) => {
  const { out, p, k } = f;
  out.push(R(p.tx3, cx - 48 * k, cy - 36 * k, 96 * k, 76 * k, 10 * k), R(p.card, cx - 40 * k, cy - 28 * k, 80 * k, 60 * k, 6 * k), R(p.tx3, cx - 7 * k, cy - 36 * k, 14 * k, 34 * k, 2 * k));
};
const wheelIcon = (f) => (cx, cy) => {
  const { out, p, k } = f;
  out.push(O(p.tx3, 9 * k, cx, cy, 50 * k), C(p.tx3, cx, cy, 12 * k), R(p.tx3, cx - 46 * k, cy - 6 * k, 92 * k, 12 * k, 4 * k), R(p.tx3, cx - 6 * k, cy, 12 * k, 46 * k, 4 * k));
};

// ------------------------------------------------------------------ livreur
function livreurScene(v, W = 512, H = 1008, x = {}) {
  const on = !!(v && v.on);
  const f = UI.phoneFrame(W, H, x, { text: on ? 'En service' : 'Hors service', tone: on ? 'ok' : 'off' });
  const { out, p, k, M, cw } = f;
  let y = f.y;
  if (!v) { out.push(T(p.tx2, 32 * k, 8, 'c', 0, H / 2, W, 50 * k, 'Mode livreur indisponible')); return f.end(); }
  const IX = M + 24 * k, IW = cw - 48 * k, bottom = H - 34 * k;
  const today = v.today || {};
  const ph = v.phase;
  if (ph === 'offer' && v.offer) {
    const o = v.offer;
    f.card(y, bottom - y);
    f.band(y, 78 * k, p.accent); f.band(y + 40 * k, 38 * k, p.accent, M, cw, 0);
    out.push(T(p.accentInk, 36 * k, 8, 'l', IX, y, IW, 78 * k, 'Nouvelle tournée'));
    out.push(T(p.tx, 72 * k, 8, 'l', IX, y + 92 * k, IW, 82 * k, euros(o.estimate)));
    const facts = `${o.parcels.length} colis · ${fmtDist(o.lengthM)}`;
    out.push(T(p.tx2, 32 * k, 8, 'l', IX, y + 176 * k, IW, 44 * k, facts));
    out.push(T(p.tx, fitSize(`Dépôt : ${o.depot.name}`, 32 * k, 30 * k, IW), 8, 'l', IX, y + 222 * k, IW, 44 * k, `Dépôt : ${o.depot.name}`));
    out.push(T(p.tx2, 30 * k, 6, 'l', IX, y + 262 * k, IW, 40 * k, `à ${fmtDist(o.approachM)}`));
    let yy = y + 320 * k;
    for (const it of o.parcels) {
      if (yy + 52 * k > bottom - 150 * k) break;
      const cwid = chip(f, it.kindLabel, IX, yy + 2 * k, it.kind);
      const t = `${it.to}${it.slotLabel ? ' · ' + it.slotLabel : ''}`;
      out.push(T(p.tx, 30 * k, 6, 'l', IX + cwid + 12 * k, yy, IW - cwid - 12 * k, 50 * k, t));
      yy += 58 * k;
    }
    const frac = o.ttl ? o.expiresIn / o.ttl : 0;
    f.bar(frac, IX, bottom - 132 * k, IW, 14 * k, p.accent);
    out.push(T(p.tx, 32 * k, 8, 'c', IX, bottom - 108 * k, IW, 44 * k, 'Accepter dans l’appli'));
    out.push(T(p.tx2, 30 * k, 6, 'c', IX, bottom - 66 * k, IW, 44 * k, 'RoadDeck'));
    return f.end();
  }
  if (ph === 'done' && v.last) {
    const r = v.last;
    f.card(y, bottom - y);
    const col = r.cancelled ? p.warn : p.ok, ink = r.cancelled ? p.warnInk : p.okInk;
    f.band(y, 78 * k, col); f.band(y + 40 * k, 38 * k, col, M, cw, 0);
    out.push(T(ink, 36 * k, 8, 'l', IX, y, IW, 78 * k, r.cancelled ? 'Tournée annulée' : 'Tournée terminée'));
    out.push(T(p.okTx, 72 * k, 8, 'l', IX, y + 92 * k, IW, 82 * k, euros(r.earned)));
    const sum = `${r.delivered}/${r.parcels} livrés · ${String(r.km).replace('.', ',')} km${r.rating ? ` · ${String(r.rating).replace('.', ',')} ★` : ''}`;
    out.push(T(p.tx2, fitSize(sum, 32 * k, 30 * k, IW), 8, 'l', IX, y + 176 * k, IW, 44 * k, sum));
    let yy = y + 236 * k;
    for (const it of r.items || []) {
      if (yy + 52 * k > bottom - (r.levelUp ? 100 : 20) * k) break;
      const c = it.state === 'delivered' ? (it.lateMin > 0 || it.damage >= 10 ? p.warn : p.ok) : it.state === 'absent' ? p.tx3 : p.danger;
      out.push(C(c, IX + 10 * k, yy + 25 * k, 10 * k));
      const val = euros(it.earned), vw = textW(val, 30 * k) + 6 * k;
      const t = `${it.to} · ${it.state === 'delivered' ? (it.lateMin > 0 ? `${it.lateMin} min de retard` : 'à l’heure') : it.state === 'absent' ? 'absent' : 'non livré'}`;
      out.push(T(p.tx, 30 * k, 6, 'l', IX + 32 * k, yy, IW - vw - 44 * k, 50 * k, t));
      out.push(T(p.tx, 30 * k, 8, 'r', IX + IW - vw, yy, vw, 50 * k, val));
      yy += 56 * k;
    }
    if (r.levelUp) out.push(R(p.accentSoft, IX - 8 * k, bottom - 96 * k, IW + 16 * k, 72 * k, 18 * k), T(p.accentTx, fitSize(`Niveau : ${r.levelUp}`, 32 * k, 30 * k, IW), 8, 'c', IX, bottom - 96 * k, IW, 72 * k, `Niveau : ${r.levelUp}`));
    return f.end();
  }
  if ((ph === 'loading' || ph === 'route') && v.tour) {
    const t = v.tour;
    const tg = t.target || {};
    const cur = t.parcels[t.si] || null;
    const loading = ph === 'loading';
    // panneau vert : étape, lieu, distance, colis en cours
    const ch = 380 * k;
    f.band(y, ch, p.guide);
    const step = loading ? (t.step === 'loading' ? 'Chargement en cours' : 'Dépôt · chargement') : `Livraison ${t.si + 1} / ${t.parcels.length}`;
    out.push(T(p.guideTx2, 32 * k, 8, 'l', M + 22 * k, y + 12 * k, cw - 44 * k, 46 * k, step));
    const nm = wrap(tg.name || '', 36 * k, cw - 44 * k, 2);
    let yy = y + 60 * k;
    for (const ln of nm) { out.push(T(p.guideTx, 36 * k, 8, 'l', M + 22 * k, yy, cw - 44 * k, 46 * k, ln)); yy += 44 * k; }
    const dist = tg.rem != null ? tg.rem : tg.dist;
    out.push(T(p.guideTx, 68 * k, 8, 'l', M + 22 * k, y + 154 * k, cw * 0.6, 84 * k, fmtDist(dist)));
    if (cur && !loading) {
      if (cur.slotLabel) out.push(T(p.guideTx2, 30 * k, 8, 'r', M + cw * 0.55, y + 154 * k, cw * 0.45 - 22 * k, 84 * k, cur.slotLabel));
      const cwid = chip(f, cur.kindLabel, M + 22 * k, y + 250 * k, cur.kind);
      out.push(T(p.guideTx, 30 * k, 8, 'l', M + 34 * k + cwid, y + 248 * k, cw - cwid - 56 * k, 50 * k, cur.to));
      if (cur.damage > 0) out.push(T(p.warn, 30 * k, 8, 'l', M + 22 * k, y + 300 * k, cw - 44 * k, 44 * k, `Colis abîmé à ${cur.damage} %`));
    } else out.push(T(p.guideTx2, 30 * k, 8, 'l', M + 22 * k, y + 250 * k, cw - 44 * k, 50 * k, `${t.parcels.length} colis à charger`));
    // consigne d'arrêt
    const hint = { approach: 'Arrêt à moins de 30 m', stop: 'Arrêtez-vous', hazard: 'Allumez les warnings', wait: loading ? 'Chargement…' : 'Livraison…', loading: 'Chargement des colis…' }[t.hint];
    if (hint) {
      const hz = t.hint === 'hazard' || t.hint === 'stop';
      out.push(R(hz ? p.warn : p.guide2, M + 14 * k, y + ch - 76 * k, cw - 28 * k, 62 * k, 16 * k), T(hz ? p.warnInk : 'ffffffff', 32 * k, 8, 'c', M + 14 * k, y + ch - 76 * k, cw - 28 * k, 62 * k, hint));
    }
    y += ch + 16 * k;
    // colis de la tournée
    f.card(y, bottom - y);
    out.push(T(p.tx2, 30 * k, 8, 'l', IX, y + 12 * k, IW - 150 * k, 44 * k, 'Colis'));
    out.push(T(p.tx, 32 * k, 8, 'r', IX + IW - 170 * k, y + 12 * k, 170 * k, 44 * k, euros(t.earned)));
    yy = y + 64 * k;
    for (const q of t.parcels) {
      if (yy + 48 * k > bottom - 8 * k) break;
      const done = q.state === 'delivered' || q.state === 'absent';
      const c = q.state === 'delivered' ? p.ok : q.state === 'absent' ? p.tx3 : q.kind === 'urgent' ? p.danger : q.kind === 'fragile' ? p.warn : p.tx3;
      if (q.state === 'delivered') out.push(C(c, IX + 10 * k, yy + 23 * k, 10 * k)); else out.push(O(c, 4 * k, IX + 10 * k, yy + 23 * k, 9 * k));
      const tt = `${q.n}. ${q.to}${q.state === 'delivered' ? ' · livré' : q.state === 'absent' ? ' · absent' : q.slotLabel ? ' · ' + q.slotLabel : ''}`;
      out.push(T(done ? p.tx3 : p.tx, 30 * k, done ? 6 : 8, 'l', IX + 32 * k, yy, IW - 32 * k, 46 * k, tt));
      yy += 52 * k;
    }
    return f.end();
  }
  // attente / hors service : héros, gains du jour, progression
  hero(f, y, 290 * k, on ? 'En attente d’une tournée' : 'Hors service', on ? 'Urgents, fragiles, créneaux' : 'À prendre dans l’appli', null, on ? radar(f) : boxIcon(f));
  y += 306 * k;
  f.card(y, 150 * k);
  out.push(T(p.tx2, 30 * k, 8, 'l', IX, y + 14 * k, IW, 42 * k, 'Aujourd’hui'));
  out.push(T(p.tx2, 30 * k, 8, 'r', IX, y + 14 * k, IW, 42 * k, `${today.parcels || 0} colis`));
  out.push(T(p.tx, 60 * k, 8, 'l', IX, y + 56 * k, IW, 74 * k, euros(today.earnings)));
  y += 166 * k;
  const c = v.career || {};
  f.card(y, 160 * k);
  out.push(T(p.tx, fitSize(c.label || 'Progression', 34 * k, 30 * k, IW - 150 * k), 8, 'l', IX, y + 16 * k, IW - 150 * k, 48 * k, c.label || 'Progression'));
  out.push(T(p.accentTx, 32 * k, 8, 'r', IX + IW - 150 * k, y + 16 * k, 150 * k, 48 * k, `${c.xp || 0} XP`));
  const frac = c.next ? (c.xp - c.from) / (c.next.xp - c.from) : 1;
  f.bar(frac, IX, y + 80 * k, IW, 16 * k, p.accent);
  if (c.next) out.push(T(p.tx2, 30 * k, 6, 'l', IX, y + 104 * k, IW, 42 * k, `Prochain niveau : ${c.next.xp} XP`));
  return f.end();
}

// ------------------------------------------------------------------ auto-école
function autoecoleScene(v, W = 512, H = 1008, x = {}) {
  const S = v && v.session;
  const res = v && v.result;
  const pill = S ? (S.mode === 'examen' ? 'Examen' : 'Leçon') : res ? 'Terminé' : 'En pause';
  const f = UI.phoneFrame(W, H, x, { text: pill, tone: S ? 'ok' : 'off' });
  const { out, p, k, M, cw } = f;
  let y = f.y;
  if (!v) return f.end();
  const IX = M + 24 * k, IW = cw - 48 * k, bottom = H - 34 * k;
  if (!S && res) {
    const exam = res.mode === 'examen';
    const ok = res.verdict === 'Reçu';
    const head = exam ? res.verdict : 'Leçon terminée';
    const [hf, hi] = exam ? (ok ? [p.ok, p.okInk] : res.verdict === 'Ajourné' ? [p.danger, 'ffffffff'] : [p.warn, p.warnInk]) : [p.guide, p.guideTx];
    f.card(y, bottom - y);
    f.band(y, 96 * k, hf); f.band(y + 50 * k, 46 * k, hf, M, cw, 0);
    out.push(T(hi, fitSize(head, 48 * k, 34 * k, IW), 8, 'l', IX, y, IW, 96 * k, head));
    out.push(T(p.tx, 40 * k, 8, 'l', IX, y + 110 * k, IW, 56 * k, `${res.score} / ${res.max} points`));
    let yy = y + 166 * k;
    if (res.elim) { out.push(T(p.dangerTx, 30 * k, 8, 'l', IX, yy, IW, 44 * k, 'Faute éliminatoire')); yy += 48 * k; }
    yy += 8 * k;
    for (const c of res.cats || []) {
      if (yy + 74 * k > bottom - 16 * k) break;
      const sc = `${c.pts}/${c.max}`, sw = textW(sc, 30 * k) + 6 * k;
      out.push(T(p.tx, 30 * k, 6, 'l', IX, yy, IW - sw - 12 * k, 42 * k, c.label));
      out.push(T(p.tx, 30 * k, 8, 'r', IX + IW - sw, yy, sw, 42 * k, sc));
      f.bar(c.pts / c.max, IX, yy + 46 * k, IW, 12 * k, c.pts === c.max ? p.ok : c.pts >= c.max / 2 ? p.accent : p.danger);
      yy += 74 * k;
    }
    for (const it of (res.faults || []).slice(0, 4)) {
      if (yy + 44 * k > bottom - 16 * k) break;
      out.push(T(it.elim ? p.dangerTx : it.info ? p.okTx : p.warnTx, 30 * k, 8, 'l', IX, yy, IW, 44 * k, `${it.elim ? 'Élim.' : it.info ? 'Subi' : `−${it.pts}`} · ${it.label}`));
      yy += 46 * k;
    }
    return f.end();
  }
  if (!S) {
    hero(f, y, 290 * k, 'Aucune séance', 'Lancez-la dans l’appli', null, wheelIcon(f));
    return f.end();
  }
  const sc = S.score;
  // note en grand
  f.card(y, 220 * k);
  out.push(T(p.tx2, 30 * k, 8, 'l', IX, y + 14 * k, IW, 42 * k, S.mode === 'examen' ? 'Examen en cours' : 'Leçon en cours'));
  const tot = String(sc.total), tw = textW(tot, 96 * k) * 1.05;
  out.push(T(sc.elim ? p.dangerTx : sc.total >= sc.pass ? p.tx : p.warnTx, 96 * k, 8, 'l', IX, y + 54 * k, tw + 10 * k, 110 * k, tot));
  out.push(T(p.tx2, 40 * k, 8, 'l', IX + tw + 12 * k, y + 80 * k, 120 * k, 70 * k, `/ ${sc.max}`));
  out.push(T(p.tx2, 30 * k, 8, 'r', IX, y + 66 * k, IW, 42 * k, `${String(S.km).replace('.', ',')} km`));
  out.push(T(sc.elim ? p.dangerTx : S.nFaults ? p.warnTx : p.okTx, 30 * k, 8, 'r', IX, y + 110 * k, IW, 42 * k, sc.elim ? 'Éliminatoire' : `${S.nFaults} faute${S.nFaults > 1 ? 's' : ''}`));
  out.push(T(p.tx3, 30 * k, 6, 'l', IX, y + 166 * k, IW, 42 * k, `Reçu dès ${sc.pass} points`));
  y += 236 * k;
  // remarque du moniteur (2 lignes au plus)
  if (S.remark && S.remark.ago < 30) {
    const lines = wrap(`« ${S.remark.text} »`, 32 * k, cw - 44 * k, 2);
    const rh = 70 * k + lines.length * 42 * k;
    f.band(y, rh, p.guide);
    out.push(T(p.guideTx2, 30 * k, 8, 'l', M + 22 * k, y + 12 * k, cw - 44 * k, 42 * k, S.mode === 'examen' ? 'L’examinateur' : 'Le moniteur'));
    lines.forEach((ln, i) => out.push(T(p.guideTx, 32 * k, 8, 'l', M + 22 * k, y + 56 * k + i * 42 * k, cw - 44 * k, 42 * k, ln)));
    y += rh + 16 * k;
  }
  if (S.emergency && S.emergency.state === 'run') {
    out.push(R(p.danger, M, y, cw, 90 * k, 24 * k), T('ffffffff', fitSize('FREINAGE D’URGENCE', 38 * k, 30 * k, cw - 32 * k), 8, 'c', M, y, cw, 90 * k, 'FREINAGE D’URGENCE'));
    y += 106 * k;
  }
  // étapes (examen) puis dernières fautes
  f.card(y, bottom - y);
  let yy = y + 14 * k;
  if (S.legs && S.legs.length) {
    for (const l of S.legs) {
      if (yy + 46 * k > bottom - 60 * k) break;
      out.push(l.done ? C(p.ok, IX + 10 * k, yy + 22 * k, 10 * k) : O(l.cur ? p.accent : p.tx3, 4 * k, IX + 10 * k, yy + 22 * k, 9 * k));
      out.push(T(l.cur ? p.tx : p.tx3, 30 * k, l.cur ? 8 : 6, 'l', IX + 32 * k, yy, IW - 32 * k, 44 * k, l.name));
      yy += 48 * k;
    }
    if (S.parking) { out.push(T(p.accentTx, 30 * k, 8, 'l', IX, yy, IW, 44 * k, 'Arrêt, frein serré')); yy += 48 * k; }
    yy += 8 * k;
  }
  if (!S.faults.length) out.push(T(p.okTx, 30 * k, 8, 'l', IX, yy, IW, 44 * k, 'Aucune faute'));
  for (const fl of S.faults) {
    if (yy + 46 * k > bottom - 8 * k) break;
    const tag = fl.elim ? 'Élim.' : fl.info ? 'Subi' : `−${fl.pts}`, tw2 = textW(tag, 30 * k) + 14 * k;
    out.push(T(fl.elim ? p.dangerTx : fl.info ? p.okTx : p.warnTx, 30 * k, 8, 'l', IX, yy, tw2, 44 * k, tag));
    out.push(T(p.tx, 30 * k, 6, 'l', IX + tw2, yy, IW - tw2, 44 * k, oneLine(fl.label)));
    yy += 48 * k;
  }
  return f.end();
}

module.exports = { livreurScene, autoecoleScene };
