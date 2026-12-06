'use strict';
// RoadDeck - forme d'un rond-point : îlot central entouré d'un anneau parcouru dans un seul sens.
//
// Utilisé par tools/build-map.js (nature « roundabout » des prefabs) et par router.js (vérification au chargement,
// pour les cartes générées avant cette règle). Entrée : les trajets du prefab (polylignes [x0, z0, x1, z1, ...]).
//
// Un rond-point a :
//  - un îlot : un point central à au moins ISLAND_MIN_M de tous les trajets, entouré de trajets dans toutes les
//    directions (16 secteurs) ;
//  - un anneau : les points des trajets proches de l'îlot (bande de BAND_M au-delà de son rayon) font le tour complet
//    (au moins 14 secteurs sur 16, bande de max(BAND_M, 0,4 × rayon de l'îlot)) ;
//  - un seul sens de rotation sur cet anneau (au moins 85 % des points tournent dans le même sens autour du centre).
// Ce n'est pas le cas d'un carrefour (pas d'îlot entouré : les trajets tout droit passent au centre), ni d'une
// courte route à double sens entre deux carrefours (prefab « ovale » des cartes mod : les deux voies ne sont
// séparées que de 4 m, pas d'îlot), ni d'une fourche.
const ISLAND_MIN_M = 2.5;
const BAND_M = 6;
const SECTORS = 16;

function resample(flat, step) {
  const out = [];
  for (let i = 0; i + 3 < flat.length; i += 2) {
    const x0 = flat[i], z0 = flat[i + 1], x1 = flat[i + 2], z1 = flat[i + 3];
    const l = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(l / step));
    for (let k = 0; k < n; k++) out.push(x0 + ((x1 - x0) * k) / n, z0 + ((z1 - z0) * k) / n, (x1 - x0) / (l || 1), (z1 - z0) / (l || 1));
  }
  return out; // [x, z, dx, dz] * n
}

// paths : tableau de polylignes à plat. Renvoie { round, x, z, r (rayon de l'îlot), ring (rayon moyen de l'anneau), share }
function islandShape(paths) {
  const pts = [];
  for (const p of paths) if (p && p.length >= 4) pts.push(...resample(p, 1.5));
  const n = pts.length / 4;
  if (n < 12) return { round: false };
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) { const x = pts[4 * i], z = pts[4 * i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
  if (Math.hypot(x1 - x0, z1 - z0) > 320) return { round: false };
  // grille de points pour accélérer la recherche de la distance minimale
  const G = 6, gk = (cx, cz) => cx * 100003 + cz;
  const grid = new Map();
  for (let i = 0; i < n; i++) {
    const k = gk(Math.floor(pts[4 * i] / G), Math.floor(pts[4 * i + 1] / G));
    let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(i);
  }
  const dmin = (x, z, cap) => {
    let best = cap * cap;
    const r = Math.ceil(cap / G), cx = Math.floor(x / G), cz = Math.floor(z / G);
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
      const a = grid.get(gk(i, j));
      if (!a) continue;
      for (const q of a) { const d = (pts[4 * q] - x) ** 2 + (pts[4 * q + 1] - z) ** 2; if (d < best) best = d; }
    }
    return Math.sqrt(best);
  };
  // secteurs couverts autour de (x, z) par les points à moins de rmax (et au-delà de rmin)
  const sectors = (x, z, rmin, rmax) => {
    let mask = 0;
    for (let i = 0; i < n; i++) {
      const dx = pts[4 * i] - x, dz = pts[4 * i + 1] - z, d = Math.hypot(dx, dz);
      if (d < rmin || d > rmax) continue;
      const s = Math.floor(((Math.atan2(dz, dx) + Math.PI) / (2 * Math.PI)) * SECTORS) % SECTORS;
      mask |= 1 << s;
    }
    let c = 0; for (let s = 0; s < SECTORS; s++) if (mask & (1 << s)) c++;
    return c;
  };
  // recherche du centre : grille de 2 m, puis affinage à 0,5 m autour des meilleurs candidats
  const cands = [];
  for (let x = x0; x <= x1; x += 2) for (let z = z0; z <= z1; z += 2) {
    const d = dmin(x, z, 60);
    if (d >= ISLAND_MIN_M) cands.push([d, x, z]);
  }
  cands.sort((a, b) => b[0] - a[0]);
  let best = null;
  const tried = [];
  for (const [, cx, cz] of cands) {
    if (tried.length >= 400) break;
    if (tried.some((t) => Math.hypot(t[0] - cx, t[1] - cz) < 4)) continue;
    tried.push([cx, cz]);
    let bx = cx, bz = cz, bd = dmin(cx, cz, 60);
    for (let dx = -1.5; dx <= 1.5; dx += 0.5) for (let dz = -1.5; dz <= 1.5; dz += 0.5) {
      const d = dmin(cx + dx, cz + dz, 60);
      if (d > bd) { bd = d; bx = cx + dx; bz = cz + dz; }
    }
    if (bd > 60) continue;
    // îlot entouré : trajets dans les 16 directions, pas trop loin
    if (sectors(bx, bz, 0, bd * 2.5 + 12) < SECTORS) continue;
    // anneau : bande au-delà du rayon de l'îlot, complète
    const band = Math.max(BAND_M, 0.4 * bd);
    if (sectors(bx, bz, bd, bd + band) < SECTORS - 2) continue;
    // un seul sens de rotation sur l'anneau
    let pos = 0, neg = 0, sr = 0, nr = 0;
    for (let i = 0; i < n; i++) {
      const rx = pts[4 * i] - bx, rz = pts[4 * i + 1] - bz, d = Math.hypot(rx, rz);
      if (d < bd || d > bd + band) continue;
      const c = (rx * pts[4 * i + 3] - rz * pts[4 * i + 2]) / (d || 1);
      if (c > 0.3) pos++; else if (c < -0.3) neg++;
      sr += d; nr++;
    }
    const share = Math.max(pos, neg) / ((pos + neg) || 1);
    if (share < 0.85) continue;
    best = { round: true, x: bx, z: bz, r: bd, ring: nr ? sr / nr : bd, share };
    break;
  }
  return best || { round: false };
}

module.exports = { islandShape };
