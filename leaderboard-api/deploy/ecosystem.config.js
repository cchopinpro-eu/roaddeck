// Variante PM2 (si l'on préfère PM2, déjà utilisé sur la VM pour d'autres applis) :
//   sudo -u roaddeck-api pm2 start deploy/ecosystem.config.js && sudo -u roaddeck-api pm2 save
// Le secret LB_PEPPER est lu dans /etc/roaddeck-api.env (pas dans ce fichier versionné).
const fs = require('fs');

function readEnv(file) {
  const out = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {}
  return out;
}

module.exports = {
  apps: [{
    name: 'roaddeck-api',
    cwd: '/opt/roaddeck-api',
    script: 'src/index.js',
    // interpreter: '/opt/node24/bin/node',   // si le Node par défaut de la VM est plus ancien que 22.13
    instances: 1,                             // un seul processus : limites de taux et découverte en mémoire
    exec_mode: 'fork',
    max_memory_restart: '192M',
    kill_timeout: 6000,
    env: {
      NODE_ENV: 'production',
      LB_HOST: '127.0.0.1',
      LB_PORT: '3390',
      LB_DB: '/var/lib/roaddeck-api/leaderboard.db',
      LB_TRUST_PROXY: 'cloudflare',
      LB_ORIGINS: 'https://roaddeck.digi-nord.eu',
      LB_TZ: 'Europe/Paris',
      ...readEnv('/etc/roaddeck-api.env'),
    },
  }],
};
