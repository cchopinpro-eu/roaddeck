'use strict';
// Stockage SQLite (module node:sqlite intégré à Node 22.13+ : aucune dépendance à compiler).
// Une ligne par (installation, jour) : le client renvoie le résumé du jour à mesure qu'il grandit.
// L'identifiant d'installation n'est jamais stocké en clair : empreinte SHA-256 salée (LB_PEPPER).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS scores (
  install  TEXT    NOT NULL,
  day      TEXT    NOT NULL,
  pseudo   TEXT    NOT NULL,
  net      REAL    NOT NULL,
  rides    INTEGER NOT NULL,
  rating   REAL,
  km       REAL    NOT NULL,
  minutes  REAL    NOT NULL,
  version  TEXT    NOT NULL,
  updated  INTEGER NOT NULL,
  hidden   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (install, day)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS scores_day ON scores (day, net DESC);
CREATE TABLE IF NOT EXISTS banned (
  install TEXT PRIMARY KEY,
  at      INTEGER NOT NULL
) WITHOUT ROWID;
`;

function openDb(file, opts = {}) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  const pepper = opts.pepper || 'roaddeck-leaderboard';
  const hashInstall = (id) => crypto.createHash('sha256').update(`${pepper}:${id}`).digest('hex').slice(0, 32);

  const q = {
    get: db.prepare('SELECT rides, net FROM scores WHERE install = ? AND day = ?'),
    upsert: db.prepare(`INSERT INTO scores (install, day, pseudo, net, rides, rating, km, minutes, version, updated)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (install, day) DO UPDATE SET pseudo = excluded.pseudo, net = excluded.net, rides = excluded.rides,
        rating = excluded.rating, km = excluded.km, minutes = excluded.minutes, version = excluded.version, updated = excluded.updated`),
    rename: db.prepare('UPDATE scores SET pseudo = ? WHERE install = ? AND pseudo <> ?'),
    isBanned: db.prepare('SELECT 1 AS b FROM banned WHERE install = ?'),
    top: db.prepare(`SELECT pseudo, day, net, rides, rating, km FROM (
        SELECT s.*, ROW_NUMBER() OVER (PARTITION BY s.install ORDER BY s.net DESC, s.day ASC) AS rn
        FROM scores s WHERE s.hidden = 0 AND s.day BETWEEN ? AND ?
          AND NOT EXISTS (SELECT 1 FROM banned b WHERE b.install = s.install))
      WHERE rn = 1 ORDER BY net DESC, rides ASC, updated ASC LIMIT ?`),
    count: db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT install) AS players FROM scores WHERE hidden = 0'),
    ping: db.prepare('SELECT 1 AS ok'),
  };

  return {
    hashInstall,
    // Enregistre le résumé du jour. Renvoie 'created', 'updated', 'kept' (envoi plus ancien que la ligne stockée)
    // ou 'banned' (installation écartée par l'exploitant : on ne le lui dit pas, réponse identique à 'kept').
    put(score, now = Date.now()) {
      const h = hashInstall(score.installId);
      if (q.isBanned.get(h)) return 'banned';
      const old = q.get.get(h, score.day);
      // le résumé d'une journée ne fait que grandir : un envoi en retard (file hors ligne) ne l'écrase pas
      if (old && (score.rides < old.rides || (score.rides === old.rides && score.net < old.net))) {
        q.rename.run(score.pseudo, h, score.pseudo);
        return 'kept';
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        q.upsert.run(h, score.day, score.pseudo, score.net, score.rides, score.rating, score.km, score.minutes, score.version, now);
        q.rename.run(score.pseudo, h, score.pseudo); // le pseudo actuel s'applique à toutes les journées du joueur
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return old ? 'updated' : 'created';
    },
    top(fromDay, toDay, limit) {
      return q.top.all(fromDay, toDay, limit).map((r) => ({ ...r }));
    },
    stats() { const r = q.count.get(); return { scores: r.n, players: r.players }; },
    ping() { return q.ping.get().ok === 1; },
    // ---- modération (outil src/admin.js)
    hidePseudo(pseudo, hidden = true) {
      return Number(db.prepare('UPDATE scores SET hidden = ? WHERE pseudo = ? COLLATE NOCASE').run(hidden ? 1 : 0, pseudo).changes);
    },
    banPseudo(pseudo, now = Date.now()) {
      const rows = db.prepare('SELECT DISTINCT install FROM scores WHERE pseudo = ? COLLATE NOCASE').all(pseudo);
      const ins = db.prepare('INSERT OR IGNORE INTO banned (install, at) VALUES (?, ?)');
      for (const r of rows) ins.run(r.install, now);
      return rows.length;
    },
    list(limit = 50) {
      return db.prepare('SELECT pseudo, day, net, rides, rating, km, minutes, version, hidden, updated FROM scores ORDER BY updated DESC LIMIT ?')
        .all(limit).map((r) => ({ ...r }));
    },
    close() { db.close(); },
  };
}

module.exports = { openDb };
