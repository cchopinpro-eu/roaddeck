'use strict';
// Téléphone en cabine (/ingame/phone.txt, format RDS1 décrit en tête de server/ingame.js) pour les packs « livreur »
// et « autoecole » : même palette et même mise en page que l'appli chauffeur du VTC (server/vtcscreen.js).
// Rendu plat : ni ombre, ni halo, ni flou.

const { COL } = require('./vtcscreen');

const f1 = (v) => (Math.round(v * 10) / 10).toString();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const oneLine = (t) => String(t == null ? '' : t).replace(/[\r\n]+/g, ' ').trim();
const textW = (t, size) => String(t).length * size * 0.57;
const fitSize = (t, max, min, w) => clamp(w / Math.max(1, String(t).length * 0.57), min, max);
const euros = (v) => `${(Math.round((+v || 0) * 100) / 100).toFixed(2).replace('.', ',')} €`;
function fmtDist(m) {
  if (!Number.isFinite(m)) return '';
  if (m < 1000) return `${m < 100 ? Math.max(0, Math.round(m / 10) * 10) : Math.round(m / 50) * 50} m`;
  return `${(Math.round(m / 100) / 10).toFixed(1).replace('.', ',')} km`;
}
function hhmm(min) { const m = ((Math.floor(min) % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
const R = (c, x, y, w, h, r) => `R ${c} ${f1(x)} ${f1(y)} ${f1(w)} ${f1(h)} ${f1(r)}`;
const T = (c, size, weight, align, x, y, w, h, txt) => `T ${c} ${f1(size)} ${weight} ${align} ${f1(x)} ${f1(y)} ${f1(w)} ${f1(h)} ${oneLine(txt)}`;
const C = (c, x, y, r) => `C ${c} ${f1(x)} ${f1(y)} ${f1(r)}`;
const O = (c, w, x, y, r) => `O ${c} ${f1(w)} ${f1(x)} ${f1(y)} ${f1(r)}`;
const L = (c, w, pts) => `L ${c} ${f1(w)} ${pts.length / 2} ${pts.map(f1).join(' ')}`;
const KIND_COL = { urgent: [COL.danger, 'ff453a33'], fragile: [COL.warn, 'ffd60a2a'], standard: [COL.text2, COL.s3] };

// Squelette commun : barre d'état, en-tête (pictogramme, nom de l'appli, pastille d'état)
function frame(W, H, x, title, pill, pillOn, icon) {
  const k = W / 512;
  const out = [`RDS1 ${W} ${H} ${x.seq || 1}`, `F ${COL.bg}`];
  const M = 24 * k;
  if (x.gameTime > 0) out.push(T(COL.text, 22 * k, 7, 'l', M, 10 * k, 120 * k, 36 * k, hhmm(x.gameTime)));
  if (x.mode === 'demo') out.push(R(COL.danger, W - M - 80 * k, 16 * k, 80 * k, 26 * k, 13 * k), T('ffffffff', 15 * k, 8, 'c', W - M - 80 * k, 16 * k, 80 * k, 26 * k, 'DÉMO'));
  const y = 56 * k;
  out.push(R(COL.accent, M, y + 6 * k, 40 * k, 40 * k, 12 * k));
  out.push(...icon(M + 20 * k, y + 26 * k, k));
  out.push(T(COL.text, 26 * k, 8, 'l', M + 52 * k, y, 260 * k, 52 * k, title));
  const plw = textW(pill, 17 * k) + 44 * k;
  out.push(R(pillOn ? '30d15826' : COL.s3, W - M - plw, y + 9 * k, plw, 34 * k, 17 * k));
  out.push(C(pillOn ? COL.ok : COL.text3, W - M - plw + 18 * k, y + 26 * k, 6 * k));
  out.push(T(pillOn ? COL.ok : COL.text2, 17 * k, 7, 'l', W - M - plw + 30 * k, y + 9 * k, plw - 34 * k, 34 * k, pill));
  return { out, k, M, cw: W - 2 * M, y: y + 68 * k };
}
const card = (out, M, cw, k, yy, hh, col = COL.s1) => out.push(R(COL.hair, M - 1 * k, yy - 1 * k, cw + 2 * k, hh + 2 * k, 23 * k), R(col, M, yy, cw, hh, 22 * k));
const bar = (out, frac, x, y, w, h, col) => { out.push(R(COL.s3, x, y, w, h, h / 2)); if (frac > 0) out.push(R(col, x, y, Math.max(h, w * clamp(frac, 0, 1)), h, h / 2)); };
// pictogramme colis (boîte) et volant (auto-école), en encre sombre sur le carré orange
const boxIcon = (cx, cy, k) => [R(COL.accentInk, cx - 11 * k, cy - 9 * k, 22 * k, 18 * k, 3 * k), R(COL.accent, cx - 2 * k, cy - 9 * k, 4 * k, 8 * k, 1 * k)];
const wheelIcon = (cx, cy, k) => [O(COL.accentInk, 3.5 * k, cx, cy, 11 * k), C(COL.accentInk, cx, cy, 3.5 * k), L(COL.accentInk, 3 * k, [cx - 10 * k, cy - 1 * k, cx + 10 * k, cy - 1 * k]), L(COL.accentInk, 3 * k, [cx, cy, cx, cy + 10 * k])];

function chip(out, txt, x, y, k, kind) {
  const [fg, bg] = KIND_COL[kind] || KIND_COL.standard;
  const w = textW(txt, 15 * k) + 22 * k;
  out.push(R(bg, x, y, w, 28 * k, 9 * k), T(fg, 15 * k, 8, 'c', x, y, w, 28 * k, txt));
  return w;
}

// ------------------------------------------------------------------ livreur
function livreurScene(v, W = 512, H = 1024, x = {}) {
  const on = !!(v && v.on);
  const { out, k, M, cw, y: y0 } = frame(W, H, x, 'RoadDeck Colis', on ? 'En service' : 'Hors service', on, boxIcon);
  let y = y0;
  if (!v) { out.push(T(COL.text2, 24 * k, 6, 'c', 0, H / 2, W, 40 * k, 'Mode livreur indisponible'), 'E'); return out.join('\n') + '\n'; }
  const today = v.today || {};
  const ph = v.phase;
  if (ph === 'offer' && v.offer) {
    const o = v.offer;
    card(out, M, cw, k, y, H - y - 40 * k);
    out.push(T(COL.accent, 16 * k, 8, 'l', M + 20 * k, y + 16 * k, cw - 40 * k, 24 * k, 'NOUVELLE TOURNÉE'));
    out.push(T(COL.text, 54 * k, 9, 'l', M + 20 * k, y + 44 * k, cw - 40 * k, 64 * k, euros(o.estimate)));
    const facts = `${o.parcels.length} colis · ${fmtDist(o.lengthM)} · dépôt à ${fmtDist(o.approachM)}`;
    out.push(T(COL.text2, fitSize(facts, 19 * k, 14 * k, cw - 40 * k), 6, 'l', M + 20 * k, y + 108 * k, cw - 40 * k, 30 * k, facts));
    out.push(T(COL.text, fitSize(o.depot.name, 21 * k, 15 * k, cw - 40 * k), 7, 'l', M + 20 * k, y + 142 * k, cw - 40 * k, 32 * k, `Dépôt : ${o.depot.name}`));
    let yy = y + 190 * k;
    for (const p of o.parcels) {
      if (yy > H - 170 * k) break;
      const cwid = chip(out, p.kindLabel, M + 20 * k, yy + 4 * k, k, p.kind);
      const t = `${p.to}${p.slotLabel ? ' · ' + p.slotLabel : ''}`;
      out.push(T(COL.text, fitSize(t, 18 * k, 13 * k, cw - cwid - 60 * k), 6, 'l', M + 32 * k + cwid, yy, cw - cwid - 52 * k, 36 * k, t));
      yy += 44 * k;
    }
    const frac = o.ttl ? o.expiresIn / o.ttl : 0;
    bar(out, frac, M + 20 * k, H - 150 * k, cw - 40 * k, 10 * k, COL.accent);
    out.push(T(COL.text2, 17 * k, 6, 'c', M, H - 128 * k, cw, 40 * k, 'Accepter ou refuser dans l’appli RoadDeck'));
    out.push('E');
    return out.join('\n') + '\n';
  }
  if (ph === 'done' && v.last) {
    const r = v.last;
    card(out, M, cw, k, y, H - y - 40 * k);
    out.push(T(r.cancelled ? COL.warn : COL.ok, 17 * k, 8, 'l', M + 20 * k, y + 16 * k, cw - 40 * k, 26 * k, r.cancelled ? 'TOURNÉE ANNULÉE' : 'TOURNÉE TERMINÉE'));
    out.push(T(COL.text, 58 * k, 9, 'l', M + 20 * k, y + 46 * k, cw - 40 * k, 70 * k, euros(r.earned)));
    out.push(T(COL.text2, 19 * k, 6, 'l', M + 20 * k, y + 118 * k, cw - 40 * k, 30 * k, `${r.delivered}/${r.parcels} livrés · ${String(r.km).replace('.', ',')} km${r.rating ? ` · ${String(r.rating).replace('.', ',')} ★` : ''}`));
    let yy = y + 170 * k;
    for (const it of r.items || []) {
      if (yy > H - 120 * k) break;
      const col = it.state === 'delivered' ? (it.lateMin > 0 || it.damage >= 10 ? COL.warn : COL.ok) : it.state === 'absent' ? COL.text3 : COL.danger;
      out.push(C(col, M + 30 * k, yy + 18 * k, 7 * k));
      const t = `${it.to} · ${it.state === 'delivered' ? (it.lateMin > 0 ? `${it.lateMin} min de retard` : 'à l’heure') : it.state === 'absent' ? 'absent' : 'non livré'}`;
      out.push(T(COL.text, fitSize(t, 18 * k, 13 * k, cw - 150 * k), 6, 'l', M + 48 * k, yy, cw - 150 * k, 36 * k, t));
      out.push(T(COL.text2, 18 * k, 7, 'r', W - M - 120 * k, yy, 100 * k, 36 * k, euros(it.earned)));
      yy += 42 * k;
    }
    if (r.levelUp) out.push(R(COL.accentSoft, M + 20 * k, H - 120 * k, cw - 40 * k, 50 * k, 14 * k), T(COL.accent, 19 * k, 8, 'c', M + 20 * k, H - 120 * k, cw - 40 * k, 50 * k, `Nouveau niveau : ${r.levelUp}`));
    out.push('E');
    return out.join('\n') + '\n';
  }
  if ((ph === 'loading' || ph === 'route') && v.tour) {
    const t = v.tour;
    const tg = t.target || {};
    const cur = t.parcels[t.si] || null;
    const loading = ph === 'loading';
    const ch = 300 * k;
    card(out, M, cw, k, y, ch, COL.guide);
    const step = loading ? (t.step === 'loading' ? 'CHARGEMENT EN COURS' : 'DÉPÔT · CHARGEMENT') : `LIVRAISON ${t.si + 1} / ${t.parcels.length}`;
    out.push(T('ffffffcc', 16 * k, 8, 'l', M + 20 * k, y + 16 * k, cw - 40 * k, 24 * k, step));
    const nm = tg.name || '';
    out.push(T('ffffffff', fitSize(nm, 30 * k, 19 * k, cw - 40 * k), 8, 'l', M + 20 * k, y + 44 * k, cw - 40 * k, 44 * k, nm));
    const dist = tg.rem != null ? tg.rem : tg.dist;
    out.push(T('ffffffff', 52 * k, 9, 'l', M + 20 * k, y + 96 * k, cw * 0.55, 64 * k, fmtDist(dist)));
    if (cur && !loading) {
      if (cur.slotLabel) out.push(T('ffffffcc', 18 * k, 7, 'r', W - M - 220 * k, y + 108 * k, 200 * k, 40 * k, cur.slotLabel));
      const cwid = chip(out, cur.kindLabel, M + 20 * k, y + 172 * k, k, cur.kind);
      const who = `${cur.item} pour ${cur.to}`;
      out.push(T('ffffffff', fitSize(who, 19 * k, 13 * k, cw - cwid - 60 * k), 6, 'l', M + 32 * k + cwid, y + 168 * k, cw - cwid - 52 * k, 36 * k, who));
      if (cur.damage > 0) out.push(T(COL.warn, 17 * k, 7, 'l', M + 20 * k, y + 208 * k, cw - 40 * k, 30 * k, `Colis abîmé à ${cur.damage} %`));
    } else out.push(T('ffffffcc', 18 * k, 6, 'l', M + 20 * k, y + 170 * k, cw - 40 * k, 34 * k, `${t.parcels.length} colis à charger`));
    // consigne d'arrêt
    const hint = { approach: 'Ralentissez : arrêt à moins de 30 m', stop: 'Arrêtez-vous', hazard: 'Allumez les feux de détresse', wait: loading ? 'Chargement…' : 'Livraison…', loading: 'Chargement des colis…' }[t.hint];
    if (hint) out.push(R(t.hint === 'hazard' ? COL.warn : 'ffffff26', M + 16 * k, y + ch - 64 * k, cw - 32 * k, 48 * k, 14 * k), T(t.hint === 'hazard' ? COL.accentInk : 'ffffffff', 19 * k, 8, 'c', M + 16 * k, y + ch - 64 * k, cw - 32 * k, 48 * k, hint));
    y += ch + 16 * k;
    // colis de la tournée
    card(out, M, cw, k, y, H - y - 40 * k);
    out.push(T(COL.text2, 15 * k, 7, 'l', M + 20 * k, y + 14 * k, cw - 180 * k, 24 * k, 'COLIS DE LA TOURNÉE'));
    out.push(T(COL.text, 18 * k, 8, 'r', W - M - 160 * k, y + 12 * k, 140 * k, 28 * k, euros(t.earned)));
    let yy = y + 48 * k;
    for (const p of t.parcels) {
      if (yy > H - 90 * k) break;
      const col = p.state === 'delivered' ? COL.ok : p.state === 'absent' ? COL.text3 : p.kind === 'urgent' ? COL.danger : p.kind === 'fragile' ? COL.warn : COL.text2;
      if (p.state === 'delivered') out.push(C(col, M + 30 * k, yy + 17 * k, 8 * k)); else out.push(O(col, 3 * k, M + 30 * k, yy + 17 * k, 7 * k));
      const tt = `${p.n}. ${p.to}${p.state === 'delivered' ? ' · livré' : p.state === 'absent' ? ' · absent' : p.slotLabel ? ' · ' + p.slotLabel : ''}`;
      out.push(T(p.state === 'delivered' || p.state === 'absent' ? COL.text3 : COL.text, fitSize(tt, 18 * k, 13 * k, cw - 70 * k), 6, 'l', M + 48 * k, yy, cw - 70 * k, 34 * k, tt));
      yy += 40 * k;
    }
    out.push('E');
    return out.join('\n') + '\n';
  }
  // attente / hors service : gains du jour, niveau
  card(out, M, cw, k, y, 132 * k);
  out.push(T(COL.text2, 15 * k, 7, 'l', M + 20 * k, y + 14 * k, 220 * k, 24 * k, 'AUJOURD’HUI'));
  out.push(T(COL.text, 50 * k, 9, 'l', M + 20 * k, y + 38 * k, cw - 40 * k, 58 * k, euros(today.earnings)));
  out.push(T(COL.text2, 18 * k, 6, 'l', M + 20 * k, y + 96 * k, cw - 40 * k, 28 * k, `${today.parcels || 0} colis livrés · ${today.tours || 0} tournée${today.tours > 1 ? 's' : ''}`));
  y += 150 * k;
  const ch = 236 * k;
  card(out, M, cw, k, y, ch);
  const cx = W / 2, cy = y + 92 * k;
  if (on) { for (const [r, c] of [[78, 'ff8a1e22'], [56, 'ff8a1e44'], [34, 'ff8a1e88']]) out.push(O(c, 3 * k, cx, cy, r * k)); out.push(C(COL.accent, cx, cy, 14 * k)); }
  else { out.push(O(COL.s4, 6 * k, cx, cy, 46 * k)); out.push(L(COL.text3, 7 * k, [cx, cy - 58 * k, cx, cy - 18 * k])); }
  out.push(T(COL.text, 26 * k, 8, 'c', M, y + 160 * k, cw, 36 * k, on ? 'En attente d’une tournée…' : 'Vous êtes hors service'));
  out.push(T(COL.text2, 17 * k, 5, 'c', M + 20 * k, y + 196 * k, cw - 40 * k, 28 * k, on ? 'Colis urgents, fragiles et créneaux horaires' : 'Prenez votre service dans l’appli RoadDeck'));
  y += ch + 16 * k;
  const c = v.career || {};
  card(out, M, cw, k, y, 120 * k, COL.s2);
  out.push(T(COL.text2, 15 * k, 7, 'l', M + 20 * k, y + 14 * k, cw - 40 * k, 24 * k, 'PROGRESSION'));
  out.push(T(COL.text, 22 * k, 8, 'l', M + 20 * k, y + 40 * k, cw - 150 * k, 32 * k, c.label || ''));
  out.push(T(COL.accent, 18 * k, 8, 'r', W - M - 140 * k, y + 40 * k, 120 * k, 32 * k, `${c.xp || 0} XP`));
  const frac = c.next ? (c.xp - c.from) / (c.next.xp - c.from) : 1;
  bar(out, frac, M + 20 * k, y + 84 * k, cw - 40 * k, 10 * k, COL.accent);
  out.push('E');
  return out.join('\n') + '\n';
}

// ------------------------------------------------------------------ auto-école
function autoecoleScene(v, W = 512, H = 1024, x = {}) {
  const S = v && v.session;
  const res = v && v.result;
  const pill = S ? (S.mode === 'examen' ? 'Examen' : 'Leçon') : res ? 'Terminé' : 'En pause';
  const { out, k, M, cw, y: y0 } = frame(W, H, x, 'RoadDeck Auto-école', pill, !!S, wheelIcon);
  let y = y0;
  if (!v) { out.push('E'); return out.join('\n') + '\n'; }
  if (!S && res) {
    const exam = res.mode === 'examen';
    const ok = res.verdict === 'Reçu';
    const head = exam ? res.verdict : 'Bilan de la leçon';
    const colH = exam ? (ok ? COL.ok : res.verdict === 'Ajourné' ? COL.danger : COL.warn) : COL.text;
    card(out, M, cw, k, y, H - y - 40 * k);
    out.push(T(COL.text2, 16 * k, 8, 'l', M + 20 * k, y + 16 * k, cw - 40 * k, 24 * k, exam ? 'RÉSULTAT DE L’EXAMEN' : 'LEÇON TERMINÉE'));
    out.push(T(colH, fitSize(head, 56 * k, 30 * k, cw - 40 * k), 9, 'l', M + 20 * k, y + 44 * k, cw - 40 * k, 66 * k, head));
    out.push(T(COL.text, 26 * k, 8, 'l', M + 20 * k, y + 112 * k, cw - 40 * k, 36 * k, `${res.score} / ${res.max} points${res.elim ? ' · faute éliminatoire' : ''}`));
    let yy = y + 166 * k;
    for (const c of res.cats || []) {
      if (yy > H - 200 * k) break;
      out.push(T(COL.text2, fitSize(c.label, 17 * k, 13 * k, cw - 120 * k), 6, 'l', M + 20 * k, yy, cw - 120 * k, 26 * k, c.label));
      out.push(T(COL.text, 17 * k, 8, 'r', W - M - 100 * k, yy, 80 * k, 26 * k, `${c.pts}/${c.max}`));
      bar(out, c.pts / c.max, M + 20 * k, yy + 30 * k, cw - 40 * k, 8 * k, c.pts === c.max ? COL.ok : c.pts >= c.max / 2 ? COL.accent : COL.danger);
      yy += 50 * k;
    }
    const f = (res.faults || []).slice(0, 4);
    for (const it of f) {
      if (yy > H - 80 * k) break;
      out.push(T(it.elim ? COL.danger : COL.warn, fitSize(it.label, 16 * k, 12 * k, cw - 40 * k), 6, 'l', M + 20 * k, yy, cw - 40 * k, 30 * k, `${it.elim ? 'Éliminatoire' : `-${it.pts}`} · ${it.label}`));
      yy += 32 * k;
    }
    out.push('E');
    return out.join('\n') + '\n';
  }
  if (!S) {
    card(out, M, cw, k, y, 236 * k);
    out.push(T(COL.text, 26 * k, 8, 'c', M, y + 70 * k, cw, 36 * k, 'Aucune séance en cours'));
    out.push(T(COL.text2, 17 * k, 5, 'c', M + 20 * k, y + 110 * k, cw - 40 * k, 28 * k, 'Leçon ou examen : lancez-les dans l’appli'));
    out.push('E');
    return out.join('\n') + '\n';
  }
  const sc = S.score;
  // note en grand
  card(out, M, cw, k, y, 150 * k);
  out.push(T(COL.text2, 15 * k, 7, 'l', M + 20 * k, y + 14 * k, cw - 40 * k, 24 * k, S.mode === 'examen' ? 'EXAMEN EN COURS' : 'LEÇON EN COURS'));
  out.push(T(sc.elim ? COL.danger : sc.total >= sc.pass ? COL.text : COL.warn, 60 * k, 9, 'l', M + 20 * k, y + 40 * k, 200 * k, 70 * k, String(sc.total)));
  out.push(T(COL.text2, 24 * k, 7, 'l', M + 20 * k + textW(String(sc.total), 60 * k) + 8 * k, y + 62 * k, 120 * k, 40 * k, `/ ${sc.max}`));
  out.push(T(COL.text2, 18 * k, 6, 'r', W - M - 220 * k, y + 50 * k, 200 * k, 30 * k, `${String(S.km).replace('.', ',')} km`));
  out.push(T(sc.elim ? COL.danger : COL.text2, 18 * k, 7, 'r', W - M - 260 * k, y + 80 * k, 240 * k, 30 * k, sc.elim ? 'Faute éliminatoire' : `${S.nFaults} faute${S.nFaults > 1 ? 's' : ''}`));
  out.push(T(COL.text3, 16 * k, 6, 'l', M + 20 * k, y + 112 * k, cw - 40 * k, 26 * k, `Reçu à partir de ${sc.pass} points, sans faute éliminatoire`));
  y += 166 * k;
  // remarque du moniteur
  if (S.remark && S.remark.ago < 30) {
    card(out, M, cw, k, y, 110 * k, COL.guide);
    out.push(T('ffffffcc', 15 * k, 8, 'l', M + 20 * k, y + 12 * k, cw - 40 * k, 24 * k, S.mode === 'examen' ? 'L’EXAMINATEUR' : 'LE MONITEUR'));
    out.push(T('ffffffff', fitSize(S.remark.text, 21 * k, 13 * k, cw - 40 * k), 7, 'l', M + 20 * k, y + 44 * k, cw - 40 * k, 50 * k, `« ${S.remark.text} »`));
    y += 126 * k;
  }
  if (S.emergency && S.emergency.state === 'run') {
    out.push(R(COL.danger, M, y, cw, 70 * k, 18 * k), T('ffffffff', 28 * k, 9, 'c', M, y, cw, 70 * k, 'FREINAGE D’URGENCE'));
    y += 86 * k;
  }
  // étapes (examen) ou fautes
  card(out, M, cw, k, y, H - y - 40 * k);
  let yy = y + 16 * k;
  if (S.legs && S.legs.length) {
    for (const l of S.legs) {
      out.push(l.done ? C(COL.ok, M + 30 * k, yy + 15 * k, 8 * k) : O(l.cur ? COL.accent : COL.text3, 3 * k, M + 30 * k, yy + 15 * k, 7 * k));
      out.push(T(l.cur ? COL.text : COL.text2, fitSize(l.name, 18 * k, 13 * k, cw - 70 * k), l.cur ? 8 : 6, 'l', M + 48 * k, yy, cw - 70 * k, 30 * k, l.name));
      yy += 36 * k;
    }
    if (S.parking) { out.push(T(COL.accent, 18 * k, 8, 'l', M + 20 * k, yy, cw - 40 * k, 30 * k, 'Arrêtez-vous, frein de stationnement serré')); yy += 36 * k; }
    yy += 8 * k;
  }
  out.push(T(COL.text2, 15 * k, 7, 'l', M + 20 * k, yy, cw - 40 * k, 24 * k, 'DERNIÈRES REMARQUES'));
  yy += 32 * k;
  if (!S.faults.length) out.push(T(COL.ok, 18 * k, 7, 'l', M + 20 * k, yy, cw - 40 * k, 30 * k, 'Aucune faute pour l’instant'));
  for (const f of S.faults) {
    if (yy > H - 80 * k) break;
    out.push(T(f.elim ? COL.danger : COL.warn, 16 * k, 8, 'l', M + 20 * k, yy, 80 * k, 30 * k, f.elim ? 'ÉLIM.' : `-${f.pts}`));
    out.push(T(COL.text, fitSize(f.label, 17 * k, 12 * k, cw - 120 * k), 6, 'l', M + 100 * k, yy, cw - 120 * k, 30 * k, f.label));
    yy += 34 * k;
  }
  out.push('E');
  return out.join('\n') + '\n';
}

module.exports = { livreurScene, autoecoleScene };
