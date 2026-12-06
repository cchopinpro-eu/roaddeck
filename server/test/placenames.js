'use strict';
// Normalisation des noms d'entreprises et de lieux (server/placenames.js). Usage : node test/placenames.js
const n = require('../placenames');
const { buildPlaces } = require('../vtc');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };

ok(n.companyName('galerieech', 'galerieech') === 'Galerie de l’Échat', 'identifiant connu : galerieech -> Galerie de l’Échat');
ok(n.companyName('snl', 'snl') === 'SNL' && n.companyName('eskadra', 'eskadra') === 'Eskadra', 'identifiants connus du jeu de base');
ok(n.companyName('auchan', 'Auchan') === 'Auchan' && n.companyName('b_m', 'B&M') === 'B&M', 'nom propre inchangé (dont sigle B&M)');
ok(n.companyName('radus_ru', 'Радус') === 'Радус', 'nom dans un autre alphabet gardé');
ok(n.companyName('nouveau_depot', 'nouveau_depot') === 'Nouveau Depot', 'identifiant inconnu : mise en forme');
ok(n.companyName('x', 'a8f9e0c1d2') === '' && n.companyName('y', 'bcdfghjk') === '' && n.companyName('z', '') === '', 'nom illisible : écarté');
ok(n.cityName('a4_2', 'a4_2') === 'Autoroute A4' && n.cityName('v_novgorod', 'v_novgorod') === 'Veliky Novgorod', 'villes brutes corrigées');
ok(n.cityName('xx', 'a12') === 'Autoroute A12', 'autoroute inconnue : « Autoroute A12 »');
ok(n.cityShort('Paris 12ème Arrondissement') === 'Paris 12e' && n.cityShort('Paris 1er Arrondissement') === 'Paris 1er', 'forme courte des arrondissements');
ok(n.placeLabel('galerieech Créteil') === 'Galerie de l’Échat Créteil' && n.placeLabel('Auchan Bagnolet') === 'Auchan Bagnolet', 'ancien nom composé corrigé');

const d = n.fixDepots([
  { company: 'galerieech', companyName: 'galerieech', city: 'creteil', cityName: 'Créteil', x: 0, z: 0 },
  { company: 'q', companyName: 'zzzzzzz', city: 'a3', cityName: 'a3', x: 0, z: 0 },
]);
ok(d.length === 1 && d[0].companyName === 'Galerie de l’Échat', 'fixDepots : nom corrigé, illisible écarté');
const p = n.fixPois([{ k: 'company', n: 'galerieech', co: 'galerieech', c: 'Créteil' }, { k: 'service', n: '', c: 'a86_2' }]);
ok(p[0].n === 'Galerie de l’Échat' && p[1].c === 'Autoroute A86', 'fixPois : entreprise et ville');

const places = buildPlaces({
  depots: [{ company: 'galerieech', companyName: 'galerieech', city: 'creteil', x: 10, z: 10 }, { company: 'q', companyName: 'qqqqqqq', city: 'creteil', x: 500, z: 500 }],
  cities: [{ id: 'creteil', name: 'Créteil', short: 'Créteil', kind: 'city', x: 0, z: 0 }, { id: 'paris12', name: 'Paris 12ème Arrondissement', short: 'Paris 12ème Arrondissement', kind: 'city', x: 9000, z: 0 }],
});
const nm = places.map((q) => q.name);
ok(nm.includes('Galerie de l’Échat Créteil'), `lieux VTC : « Galerie de l’Échat Créteil » (${nm.join(', ')})`);
ok(!nm.some((x) => /galerieech|qqqq/.test(x)), 'lieux VTC : aucun nom brut');
ok(nm.includes('Centre de Paris 12e'), 'lieux VTC : « Centre de Paris 12e »');

console.log(fails ? `\n${fails} échec(s)` : '\nNoms de lieux : tout est bon.');
process.exit(fails ? 1 : 0);
