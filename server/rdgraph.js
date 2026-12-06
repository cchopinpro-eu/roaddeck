'use strict';
// RoadDeck - lecture du graphe routier généré par tools/build-map.js (data/map/<monde>/graph.bin, format « RDG1 »,
// décrit dans docs/format-carte.md). Renvoie un objet de la même forme que le graphe JSON d'idf-map.fr
// ({ nodes, edges, prefabs }) consommé par Router.load, avec des polylignes « à plat » (Float32Array) au lieu
// de tableaux d'objets {x, y}, pour un chargement rapide et peu gourmand.

function isRdg(buf) {
  return Buffer.isBuffer(buf) && buf.length > 16 && buf.toString('latin1', 0, 4) === 'RDG1';
}

function decodeRdg(buf) {
  if (!isRdg(buf)) throw new Error('graphe RDG1 invalide');
  const version = buf.readUInt32LE(4);
  const hl = buf.readUInt32LE(8);
  const head = JSON.parse(buf.toString('utf8', 12, 12 + hl));
  let o = 12 + hl;
  o += (4 - (o % 4)) % 4;
  const N = head.nodes, E = head.edges, P = head.points;
  // copie alignée (le Buffer peut ne pas être aligné sur 4 octets dans son ArrayBuffer)
  const ab = new ArrayBuffer(buf.length - o);
  new Uint8Array(ab).set(buf.subarray(o));
  let k = 0;
  const f32 = (n) => { const a = new Float32Array(ab, k, n); k += n * 4; return a; };
  const i32 = (n) => { const a = new Int32Array(ab, k, n); k += n * 4; return a; };
  const nx = f32(N), nz = f32(N);
  const from = i32(E), to = i32(E), cnt = i32(E), pf = i32(E), look = i32(E);
  const bytes = new Uint8Array(ab, k, E * 4); k += E * 4;
  const pts = f32(P * 2);
  // version 2 : altitude de chaque point (int16, pas head.alt.scale) ; version 1 : pas d'altitude
  const altScale = version >= 2 && head.alt ? head.alt.scale || 0.25 : 0;
  const alt = altScale ? new Int16Array(ab, k, P) : null;

  const nodes = new Array(N);
  for (let i = 0; i < N; i++) nodes[i] = { id: i, x: nx[i], y: nz[i] };
  const prefabs = (head.prefabs || []).map((p) => ({ id: p.id, title: p.title, kind: p.kind, x: p.x, y: p.z }));
  const looks = head.looks || [];
  const classes = head.classes || {};
  const edges = new Array(E);
  let s = 0;
  for (let i = 0; i < E; i++) {
    const c = cnt[i];
    const cls = bytes[4 * i], fl = bytes[4 * i + 1], kmh = bytes[4 * i + 2], ln = version >= 2 ? bytes[4 * i + 3] : 0;
    const isPf = pf[i] >= 0;
    edges[i] = {
      from: from[i], to: to[i],
      flat: pts.subarray(2 * s, 2 * (s + c)),
      alt: alt ? alt.subarray(s, s + c) : null, // altitudes (× altScale)
      altScale,
      lanes: [ln & 15, ln >> 4], // voies dans le sens de circulation au début / à la fin (0 : inconnu)
      cls,
      flags: { is_prefab: isPf, hidden: false, ferry: !!(fl & 2) },
      one_way: !!(fl & 1),
      next_prefab: isPf ? prefabs[pf[i]].id : null,
      speed_limit_kmh: isPf ? undefined : kmh || 50,
      look: looks[look[i]] || '',
      road_class: isPf ? 'prefab' : fl & 2 ? 'ferry' : classes[cls] || '',
    };
    s += c;
  }
  return { version, nodes, edges, prefabs, meta: head };
}

module.exports = { isRdg, decodeRdg };
