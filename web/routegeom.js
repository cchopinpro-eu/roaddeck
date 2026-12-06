// RoadDeck - géométrie d'affichage de l'itinéraire : logique unique, partagée par l'appli web (web/app.js) et l'écran
// GPS en jeu (server/ingame.js), pour que les deux tracés soient identiques.
//
// Le graphe de routage donne deux sortes de tronçons :
//   - arêtes « route » : elles suivent exactement l'axe des routes dessinées (mêmes données que les tuiles RDT1) ;
//   - traversées de prefabs (carrefours, raccords, fourches) : elles suivent la voie du camion, décalée de l'axe,
//     avec un saut de voie aux nœuds (petits crochets, marches, ondulations si on les dessine telles quelles).
// Traitement :
//   1. ré-échantillonnage régulier (pas selon l'échelle) ;
//   2. chaque point est rattaché à l'axe d'une route dessinée s'il en est à moins de 1 m ET parallèle (une voie qui
//      croise une rue au milieu d'un carrefour n'est pas « sur » cette rue) ;
//   3. chaque traversée de prefab entre deux points sur axe est remplacée par une courbe d'Hermite tangente aux deux
//      routes (virage propre, sans saut de voie), si elle reste proche du trajet réel ; sinon (boucle d'échangeur,
//      long prefab) elle est lissée fortement (gaussien), avec une transition progressive ;
//   4. lissage gaussien final léger (2 m) sur route, plus fort sur les traversées non remplacées.
// Les ronds-points « en étoile » du graphe (la trajectoire passe par le centre) sont redessinés autour de leur anneau
// (applyRings ; anneaux calculés par le serveur, server/ingame.js routeRings, envoyés à l'appli avec l'itinéraire).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RdRouteGeom = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // Ronds-points : P = [[x, z, s, arc], ...] ; rings = [{ sIn, sOut, x, z, r, lh }] (lh : circulation à gauche).
  // La portion de trajectoire à l'intérieur de l'entrée est remplacée par entrée radiale + arc + sortie radiale.
  function applyRings(P, rings) {
    if (!rings || !rings.length || P.length < 2) return P;
    for (const c of rings) {
      if (c.sOut < P[0][2] || c.sIn > P[P.length - 1][2]) continue;
      const ia = P.findIndex((p) => p[2] >= c.sIn - 1);
      if (ia < 0) continue;
      const r = c.r;
      const Re = Math.max(r * 1.15, Math.hypot(P[ia][0] - c.x, P[ia][1] - c.z));
      let j0 = -1, j1 = -1;
      for (let i = 0; i < P.length; i++) {
        if (P[i][2] < c.sIn - 1 || P[i][2] > c.sOut + 1) continue;
        if (Math.hypot(P[i][0] - c.x, P[i][1] - c.z) <= Re * 1.02) { if (j0 < 0) j0 = i; j1 = i; }
      }
      if (j0 < 0 || j1 - j0 < 1) continue;
      const A = P[j0], B = P[j1];
      const aA = Math.atan2(A[1] - c.z, A[0] - c.x), aB = Math.atan2(B[1] - c.z, B[0] - c.x);
      // z vers le sud : sens antihoraire vu de dessus = angle décroissant (circulation à droite)
      let sweep = c.lh ? aB - aA : aA - aB;
      while (sweep <= 0.35) sweep += 2 * Math.PI;
      while (sweep > 2 * Math.PI + 0.35) sweep -= 2 * Math.PI;
      const arc = [];
      const n = Math.max(6, Math.ceil(sweep / 0.12));
      for (let k = 0; k <= n; k++) {
        const a = aA + (c.lh ? 1 : -1) * sweep * (k / n);
        arc.push([c.x + r * Math.cos(a), c.z + r * Math.sin(a), A[2] + (B[2] - A[2]) * (k / n), 1]);
      }
      P = P.slice(0, j0 + 1).concat(arc, P.slice(j1));
    }
    return P;
  }

  // Grille des segments des routes dessinées proches de la boîte [x0, z0, x1, z1] : par case, [ax, az, bx, bz, cls, w]
  function segGrid(roads, x0, z0, x1, z1, G) {
    const grid = new Map();
    const gk = (gx, gz) => gx * 73856093 ^ gz * 19349663;
    for (const f of roads) {
      if (f.bb[0] > x1 + 4 || f.bb[2] < x0 - 4 || f.bb[1] > z1 + 4 || f.bb[3] < z0 - 4) continue;
      const p = f.pts;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const ax = Math.min(p[i], p[i + 2]), bx = Math.max(p[i], p[i + 2]), az = Math.min(p[i + 1], p[i + 3]), bz = Math.max(p[i + 1], p[i + 3]);
        if (ax > x1 + 4 || bx < x0 - 4 || az > z1 + 4 || bz < z0 - 4) continue;
        for (let gx = Math.floor((ax - 3) / G); gx <= Math.floor((bx + 3) / G); gx++) {
          for (let gz = Math.floor((az - 3) / G); gz <= Math.floor((bz + 3) / G); gz++) {
            const key = gk(gx, gz);
            let a = grid.get(key);
            if (!a) grid.set(key, (a = []));
            a.push(p[i], p[i + 1], p[i + 2], p[i + 3], f.cls, f.w || 0);
          }
        }
      }
    }
    return { grid, gk, G };
  }

  /**
   * Itinéraire lissé, en coordonnées du monde.
   * @param {Array} P      [[x, z, s, arc], ...] (s : abscisse le long de l'itinéraire ; arc : point d'anneau de rond-point)
   * @param {Array} roads  routes dessinées { pts: [x, z, ...], bb: [x0, z0, x1, z1], cls } (tuiles RDT1, niveau 0)
   * @param {number} mpp   mètres par pixel à l'écran
   * @returns {Array} [[x, z, s, cls, w], ...] ; classe (0 : inconnue) et largeur (m) de la route sous le point, pour
 *                   la chaussée dessinée sous l'itinéraire
   */
  function smoothRoute(P, roads, mpp) {
    const step = Math.max(1.5, mpp * 0.8);
    // 1. ré-échantillonnage ; drapeau « arc » (rond-point redessiné) porté par les segments
    const xs = [P[0][0]], zs = [P[0][1]], ss = [P[0][2]], arc = [P[0][3] ? 1 : 0];
    let carry = 0;
    for (let i = 1; i < P.length; i++) {
      const x0 = P[i - 1][0], z0 = P[i - 1][1], dx = P[i][0] - x0, dz = P[i][1] - z0, L = Math.hypot(dx, dz);
      if (L < 1e-6) continue;
      const fl = P[i - 1][3] && P[i][3] ? 1 : 0;
      let d = step - carry;
      while (d < L) {
        xs.push(x0 + (dx * d) / L); zs.push(z0 + (dz * d) / L); ss.push(P[i - 1][2] + ((P[i][2] - P[i - 1][2]) * d) / L); arc.push(fl);
        d += step;
      }
      carry = L - (d - step);
    }
    const last = P[P.length - 1];
    if (xs[xs.length - 1] !== last[0] || zs[zs.length - 1] !== last[1]) { xs.push(last[0]); zs.push(last[1]); ss.push(last[2]); arc.push(last[3] ? 1 : 0); }
    const n = xs.length;
    if (n < 3) return xs.map((x, i) => [x, zs[i], ss[i], 0, 0]);

    // 2. rattachement aux axes des routes dessinées (direction locale de l'itinéraire : ±2 points)
    let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
    for (let i = 0; i < n; i++) { bx0 = Math.min(bx0, xs[i]); bx1 = Math.max(bx1, xs[i]); bz0 = Math.min(bz0, zs[i]); bz1 = Math.max(bz1, zs[i]); }
    const { grid, gk, G } = segGrid(roads || [], bx0, bz0, bx1, bz1, 16);
    const pf = new Float32Array(n);      // 1 = hors de l'axe d'une route (traversée de prefab)
    const cls = new Uint8Array(n);       // classe de la route sous le point (0 : inconnue)
    const wid = new Float32Array(n);     // largeur (m) de cette route
    for (let i = 0; i < n; i++) {
      if (arc[i]) continue;
      const ia = Math.max(0, i - 2), ib = Math.min(n - 1, i + 2);
      let ux = xs[ib] - xs[ia], uz = zs[ib] - zs[ia];
      const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
      const x = xs[i], z = zs[i];
      const a = grid.get(gk(Math.floor(x / G), Math.floor(z / G)));
      let on = false, best = 3, bc = 0, bw = 0;
      if (a) {
        for (let j = 0; j < a.length; j += 6) {
          const dx = a[j + 2] - a[j], dz = a[j + 3] - a[j + 1], L2 = dx * dx + dz * dz;
          if (!L2) continue;
          const t = clamp(((x - a[j]) * dx + (z - a[j + 1]) * dz) / L2, 0, 1);
          const d = Math.hypot(x - a[j] - dx * t, z - a[j + 1] - dz * t);
          if (d >= best) continue;
          const par = Math.abs(ux * dx + uz * dz) / Math.sqrt(L2);
          if (par < 0.85) continue;
          best = d; bc = a[j + 4]; bw = a[j + 5];
          if (d < 1) on = true;
        }
      }
      pf[i] = on ? 0 : 1;
      cls[i] = bc; wid[i] = bw;
    }
    // un point isolé « sur axe » au milieu d'un prefab (voie qui longe un instant une autre route) ne compte pas
    const minRun = Math.max(2, Math.round(4 / step));
    for (let i = 0; i < n;) {
      if (pf[i] || arc[i]) { i++; continue; }
      let j = i;
      while (j < n && !pf[j] && !arc[j]) j++;
      if (j - i < minRun && i > 0 && j < n) for (let k = i; k < j; k++) pf[k] = 1;
      i = j;
    }
    // classe inconnue : celle du voisin connu le plus proche (première moitié d'un trou : avant, seconde : après)
    {
      let prev = -1;
      for (let i = 0; i <= n; i++) {
        if (i < n && !cls[i]) continue;
        const a0 = prev >= 0 ? prev : i < n ? i : -1, b0 = i < n ? i : a0;
        const mid = (prev + i) / 2;
        if (a0 >= 0) for (let k = prev + 1; k < i; k++) { const q = k <= mid ? a0 : b0; cls[k] = cls[q]; wid[k] = wid[q]; }
        prev = i;
      }
    }

    // 3. traversées de prefab : courbe d'Hermite tangente aux routes de part et d'autre
    const herm = new Uint8Array(n);
    const dirAt = (i, back) => {
      const k = clamp(back ? i - Math.max(1, Math.round(4 / step)) : i + Math.max(1, Math.round(4 / step)), 0, n - 1);
      let ux = back ? xs[i] - xs[k] : xs[k] - xs[i], uz = back ? zs[i] - zs[k] : zs[k] - zs[i];
      const l = Math.hypot(ux, uz);
      return l > 1e-6 ? [ux / l, uz / l] : null;
    };
    for (let i = 1; i < n - 1;) {
      if (!pf[i] || arc[i]) { i++; continue; }
      let j = i;
      while (j < n && pf[j] && !arc[j]) j++;
      const A = i - 1, B = j;                         // derniers / premiers points sur axe
      i = j;
      if (B >= n || pf[A] || arc[A] || arc[B]) continue;
      const tA = dirAt(A, true), tB = dirAt(B, false);
      if (!tA || !tB) continue;
      const L = Math.hypot(xs[B] - xs[A], zs[B] - zs[A]);
      if (L < 0.5 || tA[0] * tB[0] + tA[1] * tB[1] < -0.5) continue;   // demi-tour : lissage gaussien
      // longueur des tangentes : celle de la corde (virage à 90° ≈ quart de cercle)
      const m = L * 1.0;
      const cnt = B - A;
      const hx = [], hz = [];
      for (let k = 1; k < cnt; k++) {
        const t = k / cnt, t2 = t * t, t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
        hx.push(h00 * xs[A] + h10 * m * tA[0] + h01 * xs[B] + h11 * m * tB[0]);
        hz.push(h00 * zs[A] + h10 * m * tA[1] + h01 * zs[B] + h11 * m * tB[1]);
      }
      // garde-fou : la courbe reste près du trajet réel (sinon boucle d'échangeur, long prefab : lissage gaussien)
      const tol = Math.max(3.5, 0.18 * L);
      let ok = true;
      for (let k = A + 1; k < B && ok; k++) {
        let d = Infinity;
        for (let q = 0; q < hx.length; q++) d = Math.min(d, Math.hypot(xs[k] - hx[q], zs[k] - hz[q]));
        d = Math.min(d, Math.hypot(xs[k] - xs[A], zs[k] - zs[A]), Math.hypot(xs[k] - xs[B], zs[k] - zs[B]));
        if (d > tol) ok = false;
      }
      if (!ok) continue;
      for (let k = A + 1; k < B; k++) { xs[k] = hx[k - A - 1]; zs[k] = hz[k - A - 1]; pf[k] = 0; herm[k] = 1; }
    }

    // 4. lissage gaussien : léger sur route et sur les courbes d'Hermite, fort sur les traversées restantes
    //    (transition élargie puis adoucie, ≈ 15 m de chaque côté)
    const W = Math.max(1, Math.round(15 / step));
    const grow = new Float32Array(n), soft = new Float32Array(n);
    for (let i = 0; i < n; i++) { let v = 0; for (let j = Math.max(0, i - W); j <= Math.min(n - 1, i + W) && !v; j++) v = pf[j]; grow[i] = v; }
    for (let i = 0; i < n; i++) { let sum = 0, c = 0; for (let j = Math.max(0, i - W); j <= Math.min(n - 1, i + W); j++) { sum += grow[j]; c++; } soft[i] = sum / c; }
    const sS = Math.max(2, 0.6 * mpp);
    const sLf = Math.max(12, 4 * mpp), sLc = Math.max(6, 3 * mpp);
    // sigma par point, lui-même adouci (un sigma qui saute d'un point à l'autre crée des zigzags)
    let sg = new Float32Array(n);
    for (let i = 0; i < n; i++) sg[i] = arc[i] ? Math.max(3, sS) : sS + ((cls[i] && cls[i] <= 2 ? sLf : sLc) - sS) * soft[i];
    const B2 = Math.max(1, Math.round(sLf / step));
    for (let pass = 0; pass < 2; pass++) {
      const t = new Float32Array(n);
      for (let i = 0; i < n; i++) { let sum = 0, c = 0; for (let j = Math.max(0, i - B2); j <= Math.min(n - 1, i + B2); j++) { sum += sg[j]; c++; } t[i] = sum / c; }
      sg = t;
    }
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const sig = Math.max(0.3, sg[i] / step);
      const R = Math.ceil(sig * 2.5);
      let sx = 0, sz = 0, sw = 0;
      for (let k2 = -R; k2 <= R; k2++) {
        const j = clamp(i + k2, 0, n - 1), w = Math.exp(-(k2 * k2) / (2 * sig * sig));
        sx += xs[j] * w; sz += zs[j] * w; sw += w;
      }
      const a = i === n - 1 ? 0 : Math.min(1, i / (2 * sig));   // départ épinglé sur le camion, arrivée exacte
      out[i] = [xs[i] + (sx / sw - xs[i]) * a, zs[i] + (sz / sw - zs[i]) * a, ss[i], cls[i], wid[i]];
    }
    return out;
  }

  // Niveau de teinte d'une classe de route (3 niveaux : 1 voie rapide, 2 route, 3 petite voie), partagé par la carte
  // et la chaussée de l'itinéraire
  const level = (cls) => (cls <= 2 ? 1 : cls <= 4 ? 2 : 3);

  return { smoothRoute, applyRings, level };
});
