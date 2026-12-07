// RoadDeck - style de la carte v2 : logique UNIQUE, partagée par l'appli (web/basemap.js, canvas) et l'écran GPS de
// la cabine (server/ingame.js, scène RDS1), pour un rendu identique des deux côtés.
//
//  - thèmes « nuit » et « jour » (GPS moderne, aplats sans ombre ni halo), choisis selon l'heure du jeu ;
//  - lecture des tuiles RDT2 (server/tools/map-style/build.js, docs/format-carte.md) et RDT1 (ancien format, repli) ;
//  - dessin : zones, puis chaussées (tous les liserés d'abord, puis les chaussées des moins importantes aux plus
//    importantes), puis ferries. Deux régimes selon l'échelle s (px par mètre) :
//      exact  (s >= EXACT_S) : chaque chaussée à sa vraie largeur (voies de chaque sens, terre-plein), carrefours =
//                              réunion des voies du prefab (forme exacte, sans couture) ;
//      axes   (s <  EXACT_S) : axes des routes et des traversées de carrefours, largeur = max(réelle, minimum lisible
//                              de la classe) ;
//  - étiquettes (villes, numéros de route, lieux utiles) : placement sans collision, stable d'une image à l'autre.
// Interface de dessin (dc) fournie par l'appelant, en coordonnées monde (x, z) :
//   dc.poly(parts, couleur)                 parties = [[x, z, x, z, ...], ...] (polygones fermés)
//   dc.line(pts, largeur_m, couleur, cap)   ligne brisée, jointures arrondies, bouts 'round' (défaut) ou 'butt'
//   dc.dash(pts, largeur_m, couleur, motif) pointillés (facultatif ; sinon trait plein)
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RdMapStyle = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LW = 4.5;          // largeur d'une voie (m)
  const LANE_W = 4.7;      // largeur de dessin d'une voie de carrefour (léger recouvrement : pas de fente entre voies)
  const EXACT_S = 0.62;    // px/m à partir duquel les chaussées sont dessinées à leur forme exacte
  const T = { ROAD: 1, LANES: 2, AREA: 3, FERRY: 4, AXIS: 5 };

  // ---------------------------------------------------------------- thèmes
  // Classes de route : 1 autoroute, 2 voie rapide, 3 principale, 4 locale, 5 petite route, 6 voie de service.
  // Zones : 0 revêtement, 1 clair (bâti), 2 sombre (bâtiment), 3 végétation, 4 eau.
  // Hiérarchie par la couleur ET la largeur (GPS modernes en mode nuit, réinterprétés) : voies rapides bleu ardoise
  // clair bordées de bleu sombre, principales gris clair, locales gris moyen, voies de service (dépôts, parkings,
  // cours) plus sombres ; sol bleuté, bâtiments et prefabs en empreintes discrètes. Jamais d'orange ni de jaune :
  // réservés à l'itinéraire.
  const THEMES = {
    nuit: {
      id: 'nuit',
      bg: '#1b2230',
      area: ['#222a38', '#212938', '#2a3344', '#1b3328', '#15365a'],
      road: { 1: '#86abe8', 2: '#86abe8', 3: '#d3dae5', 4: '#98a2b3', 5: '#7a8495', 6: '#535c6d' },
      casing: { 1: '#1d3254', 2: '#1d3254', 3: '#0d121a', 4: '#0d121a', 5: '#0e131b', 6: '#121823' },
      ferry: '#4f96d8', train: '#7d8798',
      text: '#eef2f8', text2: '#b3bccb', quarter: '#a9b3c3', plate: 'rgba(27,34,48,0.84)',
      poiBg: '#2e3643', poiFg: '#e9edf3', poiLine: '#0d121a',
      routeBed: { 1: '#86abe8', 2: '#d3dae5', 3: '#98a2b3' },
    },
    jour: {
      id: 'jour',
      bg: '#e6e9ee',
      area: ['#dadfe6', '#dde1e7', '#cdd3db', '#c9e0c4', '#a7cbee'],
      road: { 1: '#a9c4ef', 2: '#a9c4ef', 3: '#ffffff', 4: '#ffffff', 5: '#fbfbfc', 6: '#eef0f3' },
      casing: { 1: '#5577b0', 2: '#5577b0', 3: '#8893a5', 4: '#a3acb9', 5: '#b2bac5', 6: '#c3c9d1' },
      ferry: '#4f8fcf', train: '#8a93a3',
      text: '#1f2633', text2: '#4c5566', quarter: '#5c6576', plate: 'rgba(233,236,240,0.85)',
      poiBg: '#ffffff', poiFg: '#2a3242', poiLine: '#a9b1bd',
      routeBed: { 1: '#a9c4ef', 2: '#ffffff', 3: '#ffffff' },
    },
  };
  // Variante de l'écran de la cabine : encore plus contrastée (petit écran, image assombrie par le moteur du jeu)
  const CABIN = {
    nuit: { bg: '#161c28', area: ['#1f2735', '#1e2634', '#283244', '#19302a', '#143458'], quarter: '#c3ccd8', plate: 'rgba(22,29,40,0.92)',
      road: { 1: '#98bbf5', 2: '#98bbf5', 3: '#e6ebf2', 4: '#b3bccb', 5: '#949eae', 6: '#6a7384' },
      casing: { 1: '#1a2f52', 2: '#1a2f52', 3: '#080b10', 4: '#080b10', 5: '#080b10', 6: '#0b0f15' } },
    // jour : fond clair franc (pas blanc), eau nettement plus claire que les voies rapides (bleu soutenu bordé de bleu
    // marine : plus de confusion avec un fleuve), rues blanches aux liserés foncés, végétation plus verte
    jour: { bg: '#eceee8', area: ['#e1e3dd', '#e3e4de', '#d2d5ce', '#c3e0ae', '#9ccff4'],
      road: { 1: '#6f96ea', 2: '#6f96ea', 3: '#ffffff', 4: '#ffffff', 5: '#fcfcfc', 6: '#f3f4f6' },
      casing: { 1: '#22418a', 2: '#22418a', 3: '#4f5a6c', 4: '#6c7687', 5: '#838c9a', 6: '#99a1ad' },
      text: '#121821', quarter: '#3a4352', plate: 'rgba(251,252,253,0.94)', poiLine: '#6c7687' },
  };
  const cabinCache = {};
  function cabinTheme(th) {
    if (!cabinCache[th.id]) {
      const c = CABIN[th.id] || {};
      cabinCache[th.id] = { ...th, ...c, road: { ...th.road, ...(c.road || {}) }, casing: { ...th.casing, ...(c.casing || {}) }, area: c.area || th.area };
    }
    return cabinCache[th.id];
  }
  // Nuit de 20 h 30 à 6 h 30 (heure du jeu, minutes depuis lundi 0 h). Sans heure connue : nuit.
  function themeId(gameMin) {
    if (!Number.isFinite(gameMin) || gameMin <= 0) return 'nuit';
    const m = ((gameMin % 1440) + 1440) % 1440;
    return m >= 6.5 * 60 && m < 20.5 * 60 ? 'jour' : 'nuit';
  }
  // préférence : 'auto' (heure du jeu), 'nuit' ou 'jour'
  function pickTheme(pref, gameMin) {
    return THEMES[pref === 'nuit' || pref === 'jour' ? pref : themeId(gameMin)];
  }

  // Largeur minimale lisible (px à l'écran) d'une classe à l'échelle s (px/m), interpolée sur une échelle log :
  // pas de saut quand on zoome
  const MINPX = [
    [0.008, { 1: 2.4, 2: 2.2, 3: 1.6, 4: 0.9, 5: 0.7, 6: 0.5 }],
    [0.03, { 1: 4, 2: 3.6, 3: 2.6, 4: 1.5, 5: 1.1, 6: 0.8 }],
    [0.12, { 1: 7, 2: 6.4, 3: 5, 4: 3.4, 5: 2.5, 6: 1.7 }],
    [0.5, { 1: 10, 2: 9.4, 3: 8, 4: 6.2, 5: 4.8, 6: 3.4 }],
  ];
  function minPx(cls, s) {
    const c = Math.max(1, Math.min(6, cls || 4));
    if (s <= MINPX[0][0]) return MINPX[0][1][c];
    for (let i = 1; i < MINPX.length; i++) {
      if (s <= MINPX[i][0]) {
        const t = Math.log(s / MINPX[i - 1][0]) / Math.log(MINPX[i][0] / MINPX[i - 1][0]);
        return MINPX[i - 1][1][c] + (MINPX[i][1][c] - MINPX[i - 1][1][c]) * t;
      }
    }
    return MINPX[MINPX.length - 1][1][c];
  }
  // classe visible à cette échelle ?
  const visible = (cls, s) => (cls <= 3 ? true : cls === 4 ? s >= 0.0125 : cls === 5 ? s >= 0.025 : s >= 0.06);

  // ---------------------------------------------------------------- lecture des tuiles
  // buf : ArrayBuffer (navigateur) ou Buffer (Node). Renvoie la liste des éléments :
  //   { type, cls, parts: [Float32Array...], pts (1re partie), bb: [x0, z0, x1, z1], nl, nr, off, w, z, over }
  // Routes (type 1) : w = largeur totale (m) ; pts = axe (forme attendue par web/routegeom.js).
  function parse(buf) {
    const ab = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const dv = new DataView(ab);
    if (ab.byteLength < 8) return [];
    const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic === 'RDT1') return parseV1(ab, dv);
    if (magic !== 'RDT2') return [];
    const n = dv.getUint32(8, true);
    const out = new Array(n);
    let o = 12;
    for (let i = 0; i < n; i++) {
      const type = dv.getUint8(o), cls = dv.getUint8(o + 1), a = dv.getUint8(o + 2), b = dv.getUint8(o + 3);
      const c = dv.getUint16(o + 4, true), d = dv.getUint16(o + 6, true);
      const np = dv.getUint32(o + 8, true), npts = dv.getUint32(o + 12, true);
      o += 16;
      const bb = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true), dv.getFloat32(o + 12, true)];
      o += 16;
      const lens = [];
      for (let k = 0; k < np; k++) { lens.push(dv.getUint32(o, true)); o += 4; }
      // copie alignée (le tampon d'origine n'est pas forcément aligné sur 4 octets)
      const all = new Float32Array(npts * 2);
      for (let k = 0; k < npts * 2; k++) all[k] = dv.getFloat32(o + k * 4, true);
      o += npts * 8;
      const parts = [];
      let p = 0;
      for (const L of lens) { parts.push(all.subarray(2 * p, 2 * (p + L))); p += L; }
      const f = { type, cls, parts, pts: parts[0], bb, z: 0 };
      if (type === T.ROAD) { f.nl = a; f.nr = b; f.off = c / 10; f.w = Math.max(3, (a + b) * LW + 2 * f.off); f.secret = d & 1; }
      else if (type === T.AXIS) {
        f.w = c / 10 || 9;
        // traversée droite : profils des deux routes (biseau entre les deux)
        if (a || b) { f.ta = { L: a & 15, R: b & 15, off: (d & 255) / 10 }; f.tb = { L: a >> 4, R: b >> 4, off: (d >> 8) / 10 }; }
      }
      else if (type === T.LANES) f.w = (a || 46) / 10;
      else if (type === T.AREA) { f.over = a; f.z = a ? 10 : 0; }
      out[i] = f;
    }
    return out;
  }
  // Ancien format (RDT1, carte générée avant la v2) : converti dans le même modèle (axes seulement)
  function parseV1(ab, dv) {
    const n = dv.getUint32(4, true);
    const out = [];
    let o = 8;
    for (let i = 0; i < n; i++) {
      const type = dv.getUint8(o), cls = dv.getUint8(o + 1), b2 = dv.getUint8(o + 2), z = dv.getUint8(o + 3);
      const np = dv.getUint32(o + 4, true);
      o += 12;
      const bb = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true), dv.getFloat32(o + 12, true)];
      o += 16;
      const pts = new Float32Array(np * 2);
      for (let k = 0; k < np * 2; k++) pts[k] = dv.getFloat32(o + k * 4, true);
      o += np * 8;
      if (type === 1) out.push({ type: T.ROAD, cls, parts: [pts], pts, bb, w: b2 / 4 || 9, nl: 0, nr: 0, off: 0, z: 0, v1: true });
      else if (type === 2 && cls === 0) out.push({ type: T.AREA, cls: 0, parts: [pts], pts, bb, z: 20, v1road: b2 || 4 });
      else if (type === 2 || type === 3) out.push({ type: T.AREA, cls: (cls & 3) === 3 ? 3 : cls & 2 ? 2 : cls & 1 ? 1 : 0, parts: [pts], pts, bb, z });
      else if (type === 4) out.push({ type: T.FERRY, cls, parts: [pts], pts, bb, z: 30 });
    }
    return out;
  }

  // ---------------------------------------------------------------- géométrie
  // Ligne décalée de d mètres vers la droite du sens de parcours (x vers l'est, z vers le sud) : normales moyennées
  // aux sommets (les tracés sont lisses : pas de pointe à corriger)
  // d : nombre, ou fonction de t (0 au début, 1 à la fin, selon la longueur parcourue)
  function offsetLine(p, d) {
    const n = p.length >> 1;
    const out = new Float32Array(p.length);
    let cum = null;
    if (typeof d === 'function') {
      cum = new Float32Array(n);
      for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1]);
    }
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      let ax = 0, az = 0;
      if (i > 0) { const dx = p[2 * i] - p[2 * i0], dz = p[2 * i + 1] - p[2 * i0 + 1], l = Math.hypot(dx, dz) || 1; ax += dx / l; az += dz / l; }
      if (i < n - 1) { const dx = p[2 * i1] - p[2 * i], dz = p[2 * i1 + 1] - p[2 * i + 1], l = Math.hypot(dx, dz) || 1; ax += dx / l; az += dz / l; }
      const l = Math.hypot(ax, az) || 1;
      let nx = -az / l, nz = ax / l;
      // allongement de la normale dans les virages (largeur constante), plafonné
      let k = 1;
      if (i > 0 && i < n - 1) {
        const dx = p[2 * i] - p[2 * i0], dz = p[2 * i + 1] - p[2 * i0 + 1], ll = Math.hypot(dx, dz) || 1;
        const c = (-dz / ll) * nx + (dx / ll) * nz;
        k = c > 0.5 ? 1 / c : 2;
      }
      const dd = cum ? d(cum[n - 1] ? cum[i] / cum[n - 1] : 0) : d;
      out[2 * i] = p[2 * i] + nx * dd * k;
      out[2 * i + 1] = p[2 * i + 1] + nz * dd * k;
    }
    return out;
  }

  // Chaussées d'une route (régime exact) : [{ pts, w }] (une ou deux)
  function carriageways(f) {
    const nl = f.nl || 0, nr = f.nr || 0, off = f.off || 0;
    if (f.v1 || (!nl && !nr)) return [{ pts: f.pts, w: f.w }];
    if (nl && nr) {
      if (off < 0.6) {
        const c = ((nr - nl) * LW) / 2;
        return [{ pts: Math.abs(c) > 0.05 ? offsetLine(f.pts, c) : f.pts, w: (nl + nr) * LW + 2 * off }];
      }
      return [{ pts: offsetLine(f.pts, off + (nr * LW) / 2), w: nr * LW }, { pts: offsetLine(f.pts, -(off + (nl * LW) / 2)), w: nl * LW }];
    }
    // sens unique : voies de part et d'autre de l'axe, la voie en plus (nombre impair) à gauche (relevé sur les
    // courbes des prefabs)
    const m = nl || nr;
    const c = (((m >> 1) - ((m + 1) >> 1)) * LW) / 2 * (nr ? 1 : -1);
    return [{ pts: Math.abs(c) > 0.05 ? offsetLine(f.pts, c) : f.pts, w: m * LW }];
  }

  // Bandes de chaussée d'un profil { L, R, off } (décalages depuis l'axe des nœuds, vers la droite)
  function spans(q) {
    if (q.L && q.R) {
      if (q.off < 0.6) return [[-(q.off + q.L * LW), q.off + q.R * LW]];
      return [[q.off, q.off + q.R * LW], [-(q.off + q.L * LW), -q.off]];
    }
    const m = q.L || q.R, a = Math.ceil(m / 2) * LW, b = Math.floor(m / 2) * LW;
    return [q.R ? [-a, b] : [-b, a]];
  }
  // Chaussées prolongées dans une traversée droite de prefab (biseau d'un profil à l'autre) : polygones fermés
  function throughPolys(f) {
    let A = spans(f.ta), B = spans(f.tb);
    if (A.length !== B.length) {
      // terre-plein qui apparaît : la chaussée unique est coupée en deux bandes jointives
      const split = (S, q) => (S.length === 1 && q.L && q.R ? [[0, S[0][1]], [S[0][0], 0]] : S);
      A = split(A, f.ta); B = split(B, f.tb);
      if (A.length !== B.length) return [];
    }
    const sm = (t) => t * t * (3 - 2 * t);
    const out = [];
    for (let i = 0; i < A.length; i++) {
      const lo = offsetLine(f.pts, (t) => A[i][0] + (B[i][0] - A[i][0]) * sm(t));
      const hi = offsetLine(f.pts, (t) => A[i][1] + (B[i][1] - A[i][1]) * sm(t));
      const n = lo.length >> 1, P = new Float32Array(4 * n + 2);
      for (let j = 0; j < n; j++) { P[2 * j] = hi[2 * j]; P[2 * j + 1] = hi[2 * j + 1]; }
      for (let j = 0; j < n; j++) { P[2 * n + 2 * j] = lo[2 * (n - 1 - j)]; P[2 * n + 2 * j + 1] = lo[2 * (n - 1 - j) + 1]; }
      P[4 * n] = P[0]; P[4 * n + 1] = P[1];
      out.push(P);
    }
    return out;
  }

  // ---------------------------------------------------------------- dessin de la carte
  // feats : éléments de la zone (dédoublonnés) ; o : { s (px/m de la surface de dessin), th (thème), lod,
  //   ms (échelle « vue » : choix du régime, classes visibles et largeurs minimales ; défaut s), k (multiplicateur des
  //   tailles en px : écran de cabine, dont les pixels sont vus beaucoup plus petits), cw (liseré en px),
  //   exact (forcer le régime), between (appelé entre les liserés et les chaussées) }
  function drawMap(dc, feats, o) {
    const s = o.s, th = o.th, k = o.k || 1, ms = o.ms || s;
    const px = 1 / s;                                   // 1 px en mètres
    const exact = o.exact != null ? o.exact : ms >= EXACT_S && (o.lod || 0) === 0;
    const cw = (o.cw != null ? o.cw : 1.25) * k * px;   // liseré
    // 1. zones (dans l'ordre : revêtement, bâti, bâtiments, végétation, eau ; « dessus » après)
    const areas = feats.filter((f) => f.type === T.AREA && !f.v1road);
    areas.sort((a, b) => (a.z || 0) - (b.z || 0) || AREA_ORDER[a.cls] - AREA_ORDER[b.cls]);
    for (const f of areas) dc.poly(f.parts, th.area[f.cls] || th.area[1]);
    // 2. chaussées
    const items = [];
    const wmin = (cls) => minPx(cls, ms) * k * px;
    for (const f of feats) {
      if (f.type === T.ROAD) {
        if (!visible(f.cls, ms) || f.pts.length < 4) continue;
        if (exact && !f.v1) for (const c of carriageways(f)) items.push({ cls: f.cls, pts: c.pts, w: Math.max(c.w, wmin(f.cls) * 0.5) });
        else items.push({ cls: f.cls, pts: f.pts, w: Math.max(f.w, wmin(f.cls)) });
      } else if (f.type === T.LANES) {
        if (!exact || !visible(f.cls, ms)) continue;
        for (const p of f.parts) if (p.length >= 4) items.push({ cls: f.cls, pts: p, w: LANE_W });
      } else if (f.type === T.AXIS) {
        if (!visible(f.cls, ms) || f.pts.length < 4) continue;
        // forme exacte : seules les traversées droites entre deux routes de même profil (chaussées prolongées)
        if (exact) { if (f.ta) for (const P of throughPolys(f)) items.push({ cls: f.cls, poly: [P], w: 0 }); continue; }
        items.push({ cls: f.cls, pts: f.pts, w: Math.max(Math.min(f.w, 40), wmin(f.cls)) });
      } else if (f.type === T.AREA && f.v1road) {
        items.push({ cls: f.v1road, poly: f.parts, w: 0 });
      }
    }
    // liserés : tous d'abord (une chaussée plus importante ne coupe pas la moins importante qui s'y raccorde)
    items.sort((a, b) => b.cls - a.cls);
    for (const it of items) {
      if (it.poly) { dc.line(closed(it.poly[0]), 2 * cw, th.casing[it.cls] || th.casing[4]); continue; }
      if (it.w / px < 1.6 * k) continue;                // trait fin : pas de liseré
      dc.line(it.pts, it.w + 2 * cw, th.casing[it.cls] || th.casing[4]);
    }
    if (o.between) o.between();
    for (const it of items) {
      const col = th.road[it.cls] || th.road[4];
      if (it.poly) dc.poly(it.poly, col);
      else dc.line(it.pts, it.w, col);
    }
    // 3. ferries et trains
    for (const f of feats) {
      if (f.type !== T.FERRY || f.pts.length < 4) continue;
      if (dc.dash) dc.dash(f.pts, 1.6 * px * k, f.cls ? th.train : th.ferry, [6 * px * k, 5 * px * k]);
      else dc.line(f.pts, 1.6 * px * k, f.cls ? th.train : th.ferry);
    }
  }
  const AREA_ORDER = [0, 1, 2, 3, 4];
  const closed = (p) => {
    const n = p.length;
    if (n < 4 || (p[0] === p[n - 2] && p[1] === p[n - 1])) return p;
    const q = new Float32Array(n + 2); q.set(p); q[n] = p[0]; q[n + 1] = p[1];
    return q;
  };

  // ---------------------------------------------------------------- étiquettes et lieux utiles
  // Pictogrammes des lieux : dessin dans une case de 16 x 16 (origine au centre), formes simples (rendu identique
  // en canvas et en RDS1) : { r: [x, y, l, h, rayon] } rectangle, { c: [x, y, r] } disque, { p: [x, y, ...] } polygone,
  // { t: 'P' } lettre.
  const POI = {
    fuel: { bg: '#2f8f5b', g: [{ r: [-4.5, -5.5, 6, 11, 1] }, { r: [-3, -4, 3, 3, 0.5], fg: 'bg' }, { p: [1.5, -3, 4.5, 0, 4.5, 4.5, 3.4, 4.5, 3.4, 0.6, 1.5, -1.3] }] },
    parking: { bg: '#2f6fd0', g: [{ t: 'P' }] },
    toll: { bg: '#c0563d', g: [{ r: [-6, -1.5, 12, 3, 1] }, { r: [-6, -5, 2.5, 10, 0.8] }] },
    service: { bg: '#5b6b86', g: [{ p: [-5, 3.5, 1.5, -3, 0.2, -4.3, 2.4, -6.5, 5.6, -3.3, 3.4, -1.1, 2.1, -2.4, -4.4, 4.1] }, { c: [-4.5, 4.5, 1.6] }] },
    garage: { bg: '#8a5cc2', g: [{ p: [-6, -1, 0, -6, 6, -1, 6, 6, -6, 6] }, { r: [-3, 1, 6, 5, 0], fg: 'bg' }] },
    dealer: { bg: '#8a5cc2', g: [{ r: [-6, -2, 12, 5, 1.5] }, { c: [-3.5, 4, 1.8] }, { c: [3.5, 4, 1.8] }, { p: [-3.5, -2, -1.5, -5.5, 2.5, -5.5, 4, -2] }] },
    recruit: { bg: '#8a5cc2', g: [{ c: [0, -2.5, 3] }, { p: [-5.5, 6, -4, 1.5, 4, 1.5, 5.5, 6] }] },
    hotel: { bg: '#5b6b86', g: [{ r: [-6, 0, 12, 3.5, 0.5] }, { r: [-6, -4, 2, 9, 0.5] }, { c: [-1.5, -1.5, 1.8] }] },
    rest: { bg: '#2f8f5b', g: [{ p: [0, -6, 5, 1, 2, 1, 2, 6, -2, 6, -2, 1, -5, 1] }] },
    weigh: { bg: '#5b6b86', g: [{ r: [-6, 2, 12, 3, 0.5] }, { p: [-4, 2, -1.5, -5, 1.5, -5, 4, 2] }] },
    company: { bg: '#3d4a5e', g: [{ p: [-6, 6, -6, -2, -2, -5, -2, -2, 2, -5, 2, -2, 6, -5, 6, 6] }] },
    port: { bg: '#2f6fd0', g: [{ p: [-6, 0, 6, 0, 4, 5, -4, 5] }, { r: [-1, -6, 2, 6, 0.5] }] },
    train: { bg: '#5b6b86', g: [{ r: [-4.5, -6, 9, 9, 2] }, { r: [-3, -4, 6, 3, 0.5], fg: 'bg' }, { p: [-4, 3, -5.5, 6, -3.5, 6, -2, 3] }, { p: [4, 3, 5.5, 6, 3.5, 6, 2, 3] }] },
    border: { bg: '#5b6b86', g: [{ r: [-5, -6, 1.6, 12, 0.5] }, { p: [-3.4, -6, 5.5, -3.5, -3.4, -1] }] },
  };
  // Échelle (px/m) à partir de laquelle chaque sorte de lieu s'affiche, et priorité (plus petit = d'abord)
  const POI_MIN_S = { fuel: 0.09, toll: 0.05, parking: 0.22, service: 0.18, garage: 0.14, dealer: 0.18, recruit: 0.22, hotel: 0.3, rest: 0.12, weigh: 0.22, company: 0.32, port: 0.03, train: 0.03, border: 0.1 };
  const POI_PRIO = { port: 0, train: 0, toll: 1, fuel: 2, rest: 3, garage: 4, service: 5, parking: 6, dealer: 7, recruit: 8, border: 9, weigh: 10, hotel: 11, company: 12 };
  // Styles des numéros de route
  const SHIELD = {
    motorway: { bg: '#c8302f', fg: '#ffffff' },
    e: { bg: '#1d7a43', fg: '#ffffff' },
    national: { bg: '#c8302f', fg: '#ffffff' },
    local: { bg: '#f2c230', fg: '#1f2633' },
    other: { bg: '#4a5568', fg: '#ffffff' },
  };
  function shieldStyle(sh) {
    if (sh.cc === 'uk' && sh.s === 'motorway') return { bg: '#2d5fb8', fg: '#ffffff' };
    if ((sh.cc === 'd' || sh.cc === 'de') && sh.s === 'motorway') return { bg: '#2d5fb8', fg: '#ffffff' };
    return SHIELD[sh.s] || SHIELD.other;
  }

  // Placement des étiquettes en coordonnées écran. cand : [{ id, x, y, w, h, prio }] (boîte centrée en x, y) ;
  // prev : Set des id placés à l'image précédente (gardés en priorité : pas de clignotement quand la vue bouge) ;
  // avoid : boîtes interdites [x0, y0, x1, y1]. Renvoie la liste placée.
  function place(cand, prev, avoid, W, H) {
    cand.sort((a, b) => ((prev && prev.has(b.id) ? 1 : 0) - (prev && prev.has(a.id) ? 1 : 0)) || a.prio - b.prio || (a.id < b.id ? -1 : 1));
    const boxes = (avoid || []).slice();
    const out = [];
    for (const c of cand) {
      const b = [c.x - c.w / 2 - 2, c.y - c.h / 2 - 2, c.x + c.w / 2 + 2, c.y + c.h / 2 + 2];
      if (b[2] < 0 || b[3] < 0 || b[0] > W || b[1] > H) continue;
      let hit = false;
      for (const o of boxes) if (b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) { hit = true; break; }
      if (hit) continue;
      boxes.push(b);
      out.push(c);
    }
    return out;
  }

  return { LW, LANE_W, EXACT_S, T, THEMES, themeId, pickTheme, cabinTheme, minPx, visible, parse, offsetLine, carriageways, drawMap, POI, POI_MIN_S, POI_PRIO, shieldStyle, place };
});
