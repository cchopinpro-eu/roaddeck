'use strict';
// Tests du calcul d'itinéraire (graphe routier Île-de-France Map) : node test/router.js
// Utilise server/cache/idfmap/nav_graph.json (téléchargé une fois si absent).
const { Router } = require('../router');
const { Guidance } = require('../guidance');
const idfmap = require('../idfmap');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const hdOf = (dx, dz) => { let h = Math.atan2(-dx, -dz) / (2 * Math.PI); if (h < 0) h += 1; return h; };
const LEFT = /left/, RIGHT = /right/;

(async () => {
  const t0 = Date.now();
  if (process.env.ROADDECK_OFFLINE === '1' && !require('fs').existsSync(require('path').join(idfmap.CACHE_DIR, 'nav_graph.json'))) {
    console.log('ROADDECK_OFFLINE=1 et graphe d’idf-map.fr absent du cache : tests ignorés');
    process.exit(0);
  }
  const g = await idfmap.getNavGraph();
  const r = new Router();
  const st = r.load(g.body);
  ok(st.nodes > 10000 && st.edges > 20000, `graphe chargé : ${st.nodes} nœuds, ${st.edges} arêtes, ${st.cells} cases d'index (${Date.now() - t0} ms)`);

  // 1. A* entre deux points connus (Vincennes -> nord-ouest, ~5 km)
  const a = r.route({ x: -797.9, z: 508.3, hd: 0.25 }, { x: -2900, z: -800 });
  ok(a.ok && a.length > 4000 && a.length < 8000, `A* Vincennes -> (-2900, -800) : ${a.ok ? Math.round(a.length) + ' m' : a.error}, ${a.ok && a.computeMs.toFixed(1)} ms`);
  ok(a.ok && a.start.dist < 5 && a.dest.dist < 20, `accroches : départ à ${a.ok && a.start.dist.toFixed(1)} m, arrivée à ${a.ok && a.dest.dist.toFixed(1)} m de la route`);
  // l'itinéraire est continu (pas de saut entre deux points)
  let maxGap = 0;
  for (let i = 2; i < a.pts.length; i += 2) maxGap = Math.max(maxGap, Math.hypot(a.pts[i] - a.pts[i - 2], a.pts[i + 1] - a.pts[i - 1]));
  ok(maxGap < 60, `polyligne continue (plus grand pas ${maxGap.toFixed(1)} m)`);

  // 2. Long trajet : temps de calcul
  const L = r.route({ x: -797.9, z: 508.3, hd: 0.25 }, { x: 20000, z: 0 });
  ok(L.ok && L.length > 30000 && L.computeMs < 200, `long trajet : ${L.ok && (L.length / 1000).toFixed(1)} km en ${L.ok && L.computeMs.toFixed(1)} ms (${L.expanded} nœuds explorés)`);
  // d'un bout à l'autre de la carte : nœuds de route les plus à l'ouest et à l'est
  let wi = 0, ei = 0;
  for (let i = 0; i < r.N; i++) { if (r.nx[i] < r.nx[wi]) wi = i; if (r.nx[i] > r.nx[ei]) ei = i; }
  const L2 = r.route({ x: r.nx[wi], z: r.nz[wi] }, { x: r.nx[ei], z: r.nz[ei] });
  ok(L2.ok && L2.computeMs < 300, `d'un bout à l'autre de la carte : ${L2.ok ? (L2.length / 1000).toFixed(1) + ' km en ' + L2.computeMs.toFixed(1) + ' ms (' + L2.expanded + ' nœuds explorés)' : L2.error}`);

  // 3. Sens unique respecté : on cherche une route à sens unique sans arête inverse
  const rev = new Set();
  for (let e = 0; e < r.E; e++) rev.add(r.eFrom[e] + '>' + r.eTo[e]);
  let ow = -1;
  for (let e = 0; e < r.E; e++) {
    if (r.eFlags[e] & 1 || !(r.eFlags[e] & 4) || r.eLen[e] < 30 || r.pCount[e] < 2) continue;
    if (rev.has(r.eTo[e] + '>' + r.eFrom[e])) continue;
    // pas d'autre route à moins de 25 m du milieu (sinon l'accroche pourrait choisir une voie voisine)
    const m = r.pStart[e] + (r.pCount[e] >> 1);
    let crowded = false;
    r._nearSegments(r.P[2 * m], r.P[2 * m + 1], 40, (s) => { if (r.ptEdge[s] !== e && r._project(s, r.P[2 * m], r.P[2 * m + 1]).d < 15) crowded = true; });
    if (!crowded) { ow = e; break; }
  }
  ok(ow >= 0, `route à sens unique trouvée pour le test (arête ${ow}, ${ow >= 0 && Math.round(r.eLen[ow])} m)`);
  if (ow >= 0) {
    const s = r.pStart[ow], c = r.pCount[ow];
    const p0 = { x: r.P[2 * s], z: r.P[2 * s + 1] }, p1 = { x: r.P[2 * (s + c - 1)], z: r.P[2 * (s + c - 1) + 1] };
    const dx = p1.x - p0.x, dz = p1.z - p0.z;
    const A = { x: p0.x + dx * 0.2, z: p0.z + dz * 0.2 }, B = { x: p0.x + dx * 0.8, z: p0.z + dz * 0.8 };
    const straight = Math.hypot(B.x - A.x, B.z - A.z);
    const fwd = r.route({ ...A, hd: hdOf(dx, dz) }, B);
    ok(fwd.ok && fwd.length < straight * 1.3 + 20, `dans le sens autorisé : ${fwd.ok && Math.round(fwd.length)} m (ligne droite ${Math.round(straight)} m)`);
    const back = r.route({ ...B }, A); // sans cap : accroche sur cette même voie à sens unique
    ok(!back.ok || back.length > straight * 2, `à contresens : ${back.ok ? Math.round(back.length) + ' m (détour obligatoire)' : back.error}`);
  }

  // 4. Accroche selon le cap : sur une route à double sens, le cap choisit la bonne voie
  let tw = -1;
  for (let e = 0; e < r.E; e++) {
    if (r.eFlags[e] & 5 || r.eLen[e] < 25) continue;
    if (rev.has(r.eTo[e] + '>' + r.eFrom[e])) { tw = e; break; }
  }
  if (tw >= 0) {
    const s = r.pStart[tw], c = r.pCount[tw];
    const m = s + (c >> 1);
    const x = r.P[2 * m], z = r.P[2 * m + 1];
    const dx = r.P[2 * (s + c - 1)] - r.P[2 * s], dz = r.P[2 * (s + c - 1) + 1] - r.P[2 * s + 1];
    const e1 = r.snapStart(x, z, hdOf(dx, dz)).edge, e2 = r.snapStart(x, z, hdOf(-dx, -dz)).edge;
    ok(e1 === tw && e2 !== tw && r.eFrom[e2] === r.eTo[tw], `accroche avec le cap : sens aller -> arête ${e1}, sens retour -> arête ${e2} (inverse)`);
  }

  // 5. Manœuvres plausibles et sens des virages (z vers le sud : gauche/droite faciles à inverser)
  const signOk = (m) => (/keep/.test(m.type) ? true : LEFT.test(m.type) ? m.angle < 0 : RIGHT.test(m.type) ? m.angle > 0 : true);
  const allMans = [...a.maneuvers, ...L.maneuvers];
  ok(allMans.every(signOk), `signe des angles cohérent avec gauche/droite (${allMans.length} manœuvres)`);
  // Vincennes : vers l'ouest puis on prend vers le nord à un giratoire fait de routes à sens unique (anneau de 37 m
  // de rayon, sans prefab de rond-point) : 1re sortie, à droite
  const first = a.maneuvers[0];
  ok(first && first.type === 'roundabout' && first.exit === 1 && Math.abs(first.s - 2143) < 60, `1re manœuvre du trajet Vincennes : ${first && first.text} à ${first && Math.round(first.s)} m (attendu : rond-point, 1re sortie vers 2,1 km)`);
  ok(a.maneuvers[a.maneuvers.length - 1].type === 'arrive', 'dernière manœuvre = arrivée');
  // rond-point (prefab fr_r1_x_r1_sw_round_narrow) : arrivée par le nord, sortie ouest = 1re sortie
  const rb = r.route({ x: -1319, z: 2400, hd: 0 }, { x: -1319, z: 2700 });
  const rm = rb.ok && rb.maneuvers.find((m) => m.type === 'roundabout');
  ok(rm && rm.exit === 1, `rond-point détecté : « ${rm ? rm.text : 'aucun'} »`);
  // pas d'annonce sans alternative : les manœuvres sont espacées et peu nombreuses sur 34 km
  ok(L.maneuvers.length < 40, `long trajet : ${L.maneuvers.length} manœuvres annoncées (${L.maneuvers.map((m) => m.type).join(', ')})`);

  // 6. Guidage : progression le long de l'itinéraire, puis recalcul hors itinéraire
  const gd = new Guidance(r);
  const route = gd.start({ x: -2900, z: -800, name: 'test' }, { x: -797.9, z: 508.3, hd: 0.25 });
  let t = 1e6, lastS = 0, mono = true;
  for (let s = 0; s < 1500; s += 25) {
    const [x, z] = require('../router').pointAt(route.pts, route.cum, s);
    const snap = gd.update({ x, z, hd: 0.25 }, (t += 1000));
    if (snap.s + 1 < lastS) mono = false;
    lastS = snap.s;
  }
  ok(mono && Math.abs(lastS - 1475) < 30 && gd.status === 'ok', `progression : s = ${lastS} m (attendu ~1 475 m), état ${gd.status}`);
  const v0 = gd.ver;
  for (let k = 0; k < 6; k++) gd.update({ x: -797.9 + 800, z: 508.3 + 600, hd: 0 }, (t += 1000));
  ok(gd.ver > v0 && gd.recalcs === 1, `écart > 45 m pendant plus de 3,5 s : ${gd.recalcs} recalcul(s)`);

  console.log(fails ? `\n${fails} échec(s)` : '\nTests d’itinéraire : tous passés.');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
