'use strict';
// Point d'entrée : node src/index.js (variables LB_* : voir README.md).
const { createApp, config } = require('./app');

const cfg = config();
if (!cfg.pepper) console.warn('[attention] LB_PEPPER non défini : sel par défaut pour l\'empreinte des installations');
const app = createApp(cfg);
app.server.listen(cfg.port, cfg.host, () => {
  console.log(`[roaddeck-api] à l'écoute sur ${cfg.host}:${cfg.port}, base ${cfg.dbFile}, origines ${cfg.origins.join(' ')}, proxy ${cfg.trustProxy || 'aucun'}`);
});

let stopping = false;
const stop = (sig) => {
  if (stopping) return;
  stopping = true;
  console.log(`[roaddeck-api] arrêt (${sig}) ; acceptés ${app.counters.accepted}, refusés ${app.counters.rejected}, limités ${app.counters.limited}`);
  app.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
