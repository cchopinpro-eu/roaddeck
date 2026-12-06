'use strict';
// RoadDeck - « GPS de pro » : recherche plein texte des destinations, tolérante aux accents, à la casse, aux tirets et
// aux fautes de frappe (une lettre fausse, en trop, en moins ou deux lettres inversées ; deux pour les mots longs).
//
// Index (par monde de carte) : villes (cities.json du monde), quartiers (labels.json), dépôts de sociétés (depots.json :
// société + ville), lieux utiles (poi.json : stations, garages, parkings, péages, aires...) et numéros de route (panneaux
// de la carte, labels.json). Le graphe ne contient aucun nom de rue : il n'y a donc pas de recherche par rue.

const norm = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/['’]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
// mots vides ignorés dans la requête (« station de Bondy », « dépôt à Vincennes »)
const STOP = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'a', 'au', 'aux', 'en', 'sur', 'sous', 'et', 'pres']);
const tokens = (t) => norm(t).split(' ').filter((w) => w && !STOP.has(w));

// distance de Damerau-Levenshtein (transpositions adjacentes), arrêt anticipé au-delà de max
function editDist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const n = a.length, m = b.length;
  let p2 = null, p1 = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= m; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(p1[j] + 1, cur[j - 1] + 1, p1[j - 1] + c);
      if (p2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    p2 = p1; p1 = cur;
  }
  return p1[m];
}
const tolerance = (len) => (len <= 3 ? 0 : len <= 6 ? 1 : 2);

// Score d'un mot de la requête q contre les mots w d'une entrée (0 : absent)
function wordScore(q, words) {
  let best = 0;
  for (const w of words) {
    let s = 0;
    if (w === q) s = 10;
    else if (w.startsWith(q)) s = q.length >= 2 ? 7 + Math.min(2, q.length / 4) : 4;
    else if (q.length >= 3 && w.includes(q)) s = 4;
    else {
      const tol = tolerance(q.length);
      if (tol) {
        // faute de frappe sur le mot entier, ou sur son début (saisie en cours)
        const d = editDist(q, w, tol);
        if (d <= tol) s = 7 - 2 * d;
        else if (w.length > q.length) {
          const d2 = editDist(q, w.slice(0, q.length), tol);
          if (d2 <= tol) s = 5 - 2 * d2;
        }
      }
    }
    if (s > best) best = s;
  }
  return best;
}

const KIND_BONUS = { city: 3, quarter: 2, depot: 1.5, road: 1, poi: 0 };

class SearchIndex {
  constructor() { this.items = []; this.key = null; }

  // items : [{ kind, name, sub, x, z, words? }]
  set(items, key) {
    this.key = key;
    this.items = items.map((it) => ({ ...it, words: [...new Set(tokens(`${it.name} ${it.sub || ''} ${it.alias || ''}`))], nname: norm(it.name) }));
    return this;
  }

  // Résultats triés : [{ kind, name, sub, x, z, d, score }]. from : position du camion (tri secondaire par distance).
  search(q, { from = null, limit = 20, kinds = null } = {}) {
    const qt = tokens(q);
    if (!qt.length) return [];
    const nq = norm(q);
    const out = [];
    for (const it of this.items) {
      if (kinds && !kinds.includes(it.kind)) continue;
      let total = 0, all = true;
      for (const t of qt) {
        const s = wordScore(t, it.words);
        if (!s) { all = false; break; }
        total += s;
      }
      if (!all) continue;
      // nom complet identique ou qui commence par la requête
      if (it.nname === nq) total += 6;
      else if (it.nname.startsWith(nq)) total += 3;
      total += KIND_BONUS[it.kind] || 0;
      const d = from && Number.isFinite(from.x) ? Math.hypot(it.x - from.x, it.z - from.z) : null;
      if (d !== null) total -= Math.min(2, d / 20000); // plus proche, un peu mieux classé
      out.push({ kind: it.kind, sub: it.sub || '', name: it.name, x: it.x, z: it.z, d: d === null ? null : Math.round(d), score: Math.round(total * 100) / 100, ...(it.poi ? { poi: it.poi } : {}) });
    }
    out.sort((a, b) => b.score - a.score || (a.d ?? 0) - (b.d ?? 0) || a.name.localeCompare(b.name, 'fr'));
    // doublons (même nom, même sous-titre, à moins de 150 m)
    const res = [];
    for (const r of out) {
      if (res.some((o) => o.name === r.name && o.sub === r.sub && Math.hypot(o.x - r.x, o.z - r.z) < 150)) continue;
      res.push(r);
      if (res.length >= limit) break;
    }
    return res;
  }
}

// Construction de l'index d'un monde à partir des données de la carte générée
//   cities : [{ name, short, kind, x, z }] ; depots : [{ companyName, cityName, x, z }] ; pois : [{ k, n, c, x, z }] ;
//   kinds : libellés des types de lieux (poi.json) ; labels : { shields, places } ; cityAt(x, z) -> nom de ville ou '' ;
//   onRoad(x, z) -> booléen (élimine les entrées hors du réseau routier : zone de développement du mod...)
function buildItems({ cities = [], depots = [], pois = [], kinds = {}, labels = {}, cityAt = () => '', onRoad = () => true }) {
  const items = [];
  const add = (it) => { if (it.name && Number.isFinite(it.x) && Number.isFinite(it.z) && onRoad(it.x, it.z)) items.push(it); };
  const seenCity = new Set();
  for (const c of cities) {
    const name = c.name || c.short;
    if (!name || (c.kind && !/^(city|paris)$/.test(c.kind))) continue;
    seenCity.add(norm(name));
    add({ kind: 'city', name, sub: 'Ville', x: c.x, z: c.z });
  }
  for (const p of labels.places || []) {
    if (p.k === 'quarter') add({ kind: 'quarter', name: p.full || p.n, sub: 'Quartier', alias: p.n, x: p.x, z: p.z });
    else if (!seenCity.has(norm(p.full || p.n))) { seenCity.add(norm(p.full || p.n)); add({ kind: 'city', name: p.full || p.n, sub: 'Ville', x: p.x, z: p.z }); }
  }
  for (const d of depots) {
    const city = d.cityName && !/^[a-z]\d+$/i.test(d.cityName) ? d.cityName : cityAt(d.x, d.z);
    add({ kind: 'depot', name: d.companyName || d.company, sub: city ? `Dépôt · ${city}` : 'Dépôt', alias: d.company, x: d.x, z: d.z });
  }
  for (const p of pois) {
    if (p.k === 'city' || p.k === 'company' || !kinds[p.k]) continue;
    const label = kinds[p.k];
    const city = p.c || cityAt(p.x, p.z);
    add({ kind: 'poi', poi: p.k, name: p.n ? `${p.n}` : label, sub: [p.n ? label : '', city].filter(Boolean).join(' · '), alias: p.n ? label : '', x: p.x, z: p.z });
  }
  // numéros de route : un résultat par numéro et par ville (le panneau le plus proche du centre de la ville)
  const byRef = new Map();
  for (const sh of labels.shields || []) {
    if (!sh.ref) continue;
    const city = cityAt(sh.x, sh.z);
    const k = `${sh.ref}|${city}`;
    if (!byRef.has(k)) byRef.set(k, { kind: 'road', name: sh.ref, sub: city ? `Route · près de ${city}` : 'Route', x: sh.x, z: sh.z, alias: sh.ref.replace(/\s+/g, '') });
  }
  for (const it of byRef.values()) add(it);
  return items;
}

module.exports = { SearchIndex, buildItems, norm, tokens, editDist };
