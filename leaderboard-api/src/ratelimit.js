'use strict';
// Limites de taux en mémoire (fenêtre glissante simple par clé). Rien n'est écrit sur disque : les adresses IP ne
// sont jamais stockées, seulement gardées en mémoire le temps de la fenêtre puis purgées.

class RateLimiter {
  // rules : { nom: { max, windowMs } }
  constructor(rules) {
    this.rules = rules;
    this.hits = new Map(); // `${nom}|${clé}` -> [horodatages]
  }

  // Renvoie 0 si autorisé (et compte le coup), sinon le nombre de secondes avant de réessayer.
  take(rule, key, now = Date.now()) {
    const r = this.rules[rule];
    if (!r) throw new Error(`règle inconnue : ${rule}`);
    const k = `${rule}|${key}`;
    let list = this.hits.get(k);
    if (!list) { list = []; this.hits.set(k, list); }
    while (list.length && list[0] <= now - r.windowMs) list.shift();
    if (list.length >= r.max) return Math.max(1, Math.ceil((list[0] + r.windowMs - now) / 1000));
    list.push(now);
    return 0;
  }

  purge(now = Date.now()) {
    const maxWin = Math.max(...Object.values(this.rules).map((r) => r.windowMs));
    for (const [k, list] of this.hits) if (!list.length || list[list.length - 1] <= now - maxWin) this.hits.delete(k);
  }

  get size() { return this.hits.size; }
}

module.exports = { RateLimiter };
