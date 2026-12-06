'use strict';
// RoadDeck - « GPS de pro » : favoris (Maison, Dépôt, étoiles) et destinations récentes, enregistrés sur le serveur
// (data/favoris.json) pour être partagés entre tous les appareils. Chaque lieu porte son monde de carte (« idf »,
// « europe »...) : les coordonnées des deux cartes se chevauchent.
//
// Fichier : { version: 1, items: [{ id, kind: 'home'|'depot'|'star', name, x, z, world, added }],
//             recents: [{ name, x, z, world, source, at }] }
// Une seule Maison et un seul Dépôt par monde ; au plus 60 étoiles et 12 destinations récentes par monde.

const fs = require('fs');
const path = require('path');

const MAX_STARS = 60;
const MAX_RECENTS = 12;
const SAME_M = 60;   // deux lieux à moins de 60 m (et de même nom pour les récents) : le même

const clean = (s, n = 60) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v) => (Number.isFinite(+v) ? Math.round(+v * 10) / 10 : NaN);

class Favoris {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, items: [], recents: [] };
    this.seq = 0;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && Array.isArray(j.items)) this.data.items = j.items.filter((i) => i && Number.isFinite(i.x) && Number.isFinite(i.z));
      if (j && Array.isArray(j.recents)) this.data.recents = j.recents.filter((i) => i && Number.isFinite(i.x) && Number.isFinite(i.z));
    } catch {}
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
  _id() { return `f${Date.now().toString(36)}${(this.seq++).toString(36)}`; }

  // Vue pour l'appli : lieux du monde donné (tous si world vide)
  view(world) {
    const w = (i) => !world || !i.world || i.world === world;
    return { world: world || null, items: this.data.items.filter(w), recents: this.data.recents.filter(w) };
  }

  // { kind, name, x, z } -> lieu ajouté (Maison / Dépôt : remplace celui du même monde)
  add(o, world) {
    const kind = ['home', 'depot', 'star'].includes(o.kind) ? o.kind : 'star';
    const x = num(o.x), z = num(o.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) throw new Error('x, z requis');
    const name = clean(o.name) || (kind === 'home' ? 'Maison' : kind === 'depot' ? 'Dépôt' : 'Favori');
    const items = this.data.items;
    if (kind !== 'star') {
      for (let i = items.length - 1; i >= 0; i--) if (items[i].kind === kind && (items[i].world || null) === (world || null)) items.splice(i, 1);
    } else {
      const dup = items.find((i) => i.kind === 'star' && (i.world || null) === (world || null) && Math.hypot(i.x - x, i.z - z) < SAME_M);
      if (dup) { dup.name = name; this._save(); return dup; }
      if (items.filter((i) => i.kind === 'star' && (i.world || null) === (world || null)).length >= MAX_STARS) throw new Error(`au plus ${MAX_STARS} favoris`);
    }
    const it = { id: this._id(), kind, name, x, z, world: world || null, added: new Date().toISOString() };
    items.push(it);
    this._save();
    return it;
  }

  remove(id) {
    const i = this.data.items.findIndex((it) => it.id === id);
    if (i < 0) return false;
    this.data.items.splice(i, 1);
    this._save();
    return true;
  }

  rename(id, name) {
    const it = this.data.items.find((i) => i.id === id);
    const n = clean(name);
    if (!it || !n) return false;
    it.name = n;
    this._save();
    return true;
  }

  // Destination récente (guidage lancé par l'utilisateur ou une mission)
  recent(dest, world) {
    const x = num(dest.x), z = num(dest.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    const name = clean(dest.name) || 'Destination';
    const r = this.data.recents;
    const same = (i) => (i.world || null) === (world || null) && Math.hypot(i.x - x, i.z - z) < SAME_M;
    for (let i = r.length - 1; i >= 0; i--) if (same(r[i])) r.splice(i, 1);
    r.unshift({ name, x, z, world: world || null, source: clean(dest.source, 12), at: new Date().toISOString() });
    // au plus MAX_RECENTS par monde
    const n = {};
    this.data.recents = r.filter((i) => { const k = i.world || ''; n[k] = (n[k] || 0) + 1; return n[k] <= MAX_RECENTS; });
    this._save();
    return true;
  }

  clearRecents(world) {
    this.data.recents = this.data.recents.filter((i) => world && i.world && i.world !== world);
    this._save();
  }
}

module.exports = { Favoris, MAX_STARS, MAX_RECENTS };
