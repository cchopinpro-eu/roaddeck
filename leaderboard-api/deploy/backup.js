'use strict';
// Sauvegarde à chaud cohérente de la base (VACUUM INTO), même pendant les écritures.
//   node deploy/backup.js [/var/lib/roaddeck-api/leaderboard.db] [/var/backups/roaddeck-api]
// À appeler depuis la sauvegarde de nuit de la VM (même utilisateur que le service, ou root). Garde 30 jours.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const db = process.argv[2] || process.env.LB_DB || '/var/lib/roaddeck-api/leaderboard.db';
const dest = process.argv[3] || '/var/backups/roaddeck-api';
fs.mkdirSync(dest, { recursive: true });
const d = new Date();
const out = path.join(dest, `leaderboard-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.db`);
try { fs.unlinkSync(out); } catch {}
const conn = new DatabaseSync(db, { readOnly: true });
conn.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
conn.close();
const limit = Date.now() - 30 * 86400e3;
for (const f of fs.readdirSync(dest)) {
  if (/^leaderboard-\d{8}\.db$/.test(f) && fs.statSync(path.join(dest, f)).mtimeMs < limit) fs.unlinkSync(path.join(dest, f));
}
console.log(`sauvegarde : ${out}`);
