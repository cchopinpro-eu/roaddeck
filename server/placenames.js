'use strict';
// Noms d'entreprises et de lieux venant des données de carte (data/map/depots.json, cities.json, poi.json,
// data/idf-depots.json) : certains sont bruts (identifiant du jeu ou du mod sans traduction, ex. « galerieech »,
// « a4_2 », « v_novgorod »). Normalisation commune, appliquée à la lecture (server/mapdata.js, index.js, gpspro.js,
// vtc.js) et à la génération (tools/build-map.js, tools/map-style/build.js) :
//   1. table des identifiants connus -> nom propre ;
//   2. nom brut (identique à l'identifiant, minuscules, « _ », chiffres collés) -> mise en forme lisible ;
//   3. nom illisible (vide, suite de consonnes, empreinte) -> '' : le lieu est écarté par l'appelant.

// Entreprises : identifiant du jeu (company) -> nom affiché
const COMPANIES = {
  galerieech: 'Galerie de l’Échat',
  eskadra: 'Eskadra',
  finist: 'Finist',
  novoneft: 'NovoNeft',
  snl: 'SNL',
  vsk: 'VSK',
  ep_mult: 'EP Multiservice Palettes',
  office: 'Office Depot',
  ontransport: 'On Transport',
  construction: 'Chantier',
  dirif: 'DIR Île-de-France',
  eurodis: 'Eurodis',
};
// Noms affichés corrigés quel que soit l'identifiant (graphies du mod)
const NAME_FIXES = {
  'Ep multiservice palettes': 'EP Multiservice Palettes',
  'Office DEPOT': 'Office Depot',
  'ON TRANSPORT': 'On Transport',
  EURODIS: 'Eurodis',
};
// Villes : identifiant -> nom affiché
const CITIES = {
  a3: 'Autoroute A3', a4: 'Autoroute A4', a4_2: 'Autoroute A4', a86: 'Autoroute A86', a86_2: 'Autoroute A86',
  favieres: 'Favières', villeneuve1: 'Villeneuve-Saint-Denis', kirishi: 'Kirishi', v_novgorod: 'Veliky Novgorod', volkhov: 'Volkhov',
};

const clean = (s) => String(s == null ? '' : s).normalize('NFC').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
const VOWEL = /[aeiouyàâäéèêëîïôöùûüÿœæ]/i;

// Le nom ressemble-t-il à un identifiant brut ?
function looksRaw(name, id) {
  if (!name) return true;
  if (id && name.toLowerCase() === String(id).toLowerCase()) return true;
  if (/_/.test(name)) return true;
  return /^[a-z][a-z0-9]*$/.test(name);  // un seul mot tout en minuscules (ex. « galerieech », « finist »)
}

// Mise en forme d'un identifiant inconnu : « v_novgorod » -> « V Novgorod », « a4_2 » -> « Autoroute A4 », « snl » -> « SNL »
function prettify(raw) {
  let parts = clean(raw).replace(/[_]+/g, ' ').split(' ').filter(Boolean);
  if (parts.length > 1) parts = parts.filter((p, i) => i === 0 || !/^\d+$/.test(p));  // suffixe numérique (a4_2)
  if (!parts.length) return '';
  if (parts.length === 1 && /^a\d{1,3}$/i.test(parts[0])) return `Autoroute ${parts[0].toUpperCase()}`;
  return parts.map((p) => {
    const w = p.replace(/(\D)\d+$/, '$1');  // « villeneuve1 » -> « villeneuve »
    if (!VOWEL.test(w) && w.length <= 4) return w.toUpperCase();  // sigle (snl, vsk)
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' ');
}

// Un nom lisible ? (sinon '' : à écarter)
function readable(name) {
  if (!name || name.length < 2) return false;
  if (/^[0-9a-f]{8,}$/i.test(name)) return false;              // empreinte
  if (/^[\d\s\-_.]+$/.test(name)) return false;                // que des chiffres
  if (/^[\p{Lu}\d&.\- ]{2,10}$/u.test(name) && /\p{Lu}.*\p{Lu}/u.test(name)) return true;  // sigle (SNL, B&M, ТТК)
  const letters = name.replace(/[^\p{L}]/gu, '');
  if (letters.length < 2) return false;
  if (/[^\p{Script=Latin}]/u.test(letters)) return true;            // autre alphabet (cyrillique, grec) : nom traduit
  if (!VOWEL.test(letters)) return false;
  if (/[bcdfghjklmnpqrstvwxz]{6,}/i.test(letters)) return false;  // suite de consonnes
  return true;
}

function companyName(id, name) {
  const key = clean(id).toLowerCase();
  if (key && COMPANIES[key]) return COMPANIES[key];
  let n = clean(name);
  if (NAME_FIXES[n]) return NAME_FIXES[n];
  if (looksRaw(n, id)) n = prettify(n || id);
  return readable(n) ? n : '';
}

function cityName(id, name) {
  const key = clean(id).toLowerCase();
  if (key && CITIES[key]) return CITIES[key];
  let n = clean(name);
  if (looksRaw(n, id)) n = prettify(n || id);
  return readable(n) ? n : '';
}

// Forme courte d'une ville (étiquettes, « Centre de … ») : « Paris 12ème Arrondissement » -> « Paris 12e »
function cityShort(name) {
  const n = clean(name);
  const m = /^Paris (\d{1,2})\s*(?:e|er|ème|eme)\s+Arrondissement$/i.exec(n);
  if (m) return `Paris ${m[1]}${m[1] === '1' ? 'er' : 'e'}`;
  return n;
}

// Dépôt { company, companyName, city, cityName, ... } -> copie normalisée, ou null si le nom de l'entreprise est illisible
function fixDepot(d) {
  if (!d || typeof d !== 'object') return null;
  const co = companyName(d.company, d.companyName);
  if (!co) return null;
  return { ...d, companyName: co, cityName: cityName(d.city, d.cityName) || clean(d.cityName) };
}
function fixDepots(list) { return (Array.isArray(list) ? list : []).map(fixDepot).filter(Boolean); }

// Ville de cities.json { id, name, short, ... }
function fixCity(c) {
  if (!c || typeof c !== 'object') return c;
  const name = c.name ? cityName(c.id, c.name) : '';
  return { ...c, name, short: name ? cityShort(c.short && c.short !== c.name ? c.short : name) : '' };
}
function fixCities(list) { return (Array.isArray(list) ? list : []).map(fixCity); }

// Lieu de poi.json { k, n, c, co, ... } : entreprise renommée (ou écartée), ville corrigée
function fixPoi(p) {
  if (!p || typeof p !== 'object') return null;
  const o = { ...p };
  if (o.k === 'company') {
    const n = companyName(o.co, o.n);
    if (!n) return null;
    o.n = n;
  } else if (o.n && looksRaw(clean(o.n))) {
    o.n = readable(prettify(o.n)) ? prettify(o.n) : '';
  }
  if (o.c && looksRaw(clean(o.c))) o.c = cityName('', o.c);
  return o;
}
function fixPois(list) { return (Array.isArray(list) ? list : []).map(fixPoi).filter(Boolean); }

// Nom d'un lieu déjà composé (ex. historique ancien) : mot brut en tête corrigé si connu
function placeLabel(name) {
  const n = clean(name);
  const m = /^([a-z][a-z0-9_]*)(\s.*)?$/.exec(n);
  if (!m) return n;
  const co = companyName(m[1], m[1]);
  return co ? `${co}${m[2] || ''}` : n;
}

module.exports = { companyName, cityName, cityShort, fixDepot, fixDepots, fixCity, fixCities, fixPoi, fixPois, placeLabel, looksRaw, readable, prettify, COMPANIES, CITIES };
