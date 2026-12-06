'use strict';
// Modération en ligne de commande (sur la VM, dans le conteneur) :
//   node src/admin.js list [N]          dernières journées reçues
//   node src/admin.js hide <pseudo>     masque les journées de ce pseudo
//   node src/admin.js show <pseudo>     les réaffiche
//   node src/admin.js ban <pseudo>      écarte les installations qui ont utilisé ce pseudo (envois futurs ignorés)
//   node src/admin.js stats
// Docker : docker compose exec leaderboard node src/admin.js list
const { openDb } = require('./db');
const { config } = require('./app');

const cfg = config();
const db = openDb(cfg.dbFile, { pepper: cfg.pepper });
const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === 'list') console.table(db.list(+arg || 30));
  else if (cmd === 'hide' && arg) console.log(`${db.hidePseudo(arg, true)} journée(s) masquée(s)`);
  else if (cmd === 'show' && arg) console.log(`${db.hidePseudo(arg, false)} journée(s) réaffichée(s)`);
  else if (cmd === 'ban' && arg) { const n = db.banPseudo(arg); db.hidePseudo(arg, true); console.log(`${n} installation(s) écartée(s)`); }
  else if (cmd === 'stats') console.log(db.stats());
  else { console.log('usage : node src/admin.js list [N] | hide <pseudo> | show <pseudo> | ban <pseudo> | stats'); process.exitCode = 2; }
} finally { db.close(); }
