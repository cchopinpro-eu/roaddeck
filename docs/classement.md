# RoadDeck VTC : classement en ligne (facultatif)

Classement **anonyme et facultatif** des meilleures journées du mode VTC ([vtc.md](vtc.md)), affiché sur la page publique <https://roaddeck.digi-nord.eu> et dans l'appli. Le pack « classement » est actif par défaut (page **Packs**), mais la **participation est désactivée par défaut** : rien ne part tant que le joueur ne l'a pas activée et n'a pas choisi de pseudo. Pack coupé : aucun envoi et routes `/api/leaderboard*` en 409, carte masquée dans l'appli.

| pièce | rôle | état |
|---|---|---|
| `leaderboard-api/` | service Node + SQLite (`node:sqlite`) : classement et découverte LAN (`/v1/discover`) ; systemd / PM2 (Docker en variante), port 127.0.0.1:3390, README de déploiement | **en ligne** : <https://roaddeck-api.digi-nord.eu> |
| `server/leaderboard.js` | client : résumé de la journée, réglages, envoi quotidien / à la demande, file hors ligne, routes `/api/leaderboard/*` | **branché** dans `server/index.js` (pack `classement`) ; carte « Classement en ligne » dans la page VTC (`web/vtc.js`) |
| `server/test/leaderboard.js` | tests du client (fausse API + bout en bout avec la vraie API sur un port local) | `node test/leaderboard.js`, inclus dans `node test/ci.js` |
| site public (`roaddeck-public`, branche locale `classement-vtc`) | section « Classement VTC » de `site/index.html` + `site/classement.js` | prête, **pas poussée** |

## Ce qui est envoyé

Une ligne par journée (jour local du PC, comme `server/vtc.js`) :

```json
{ "installId": "aléatoire, 32 hex", "pseudo": "Routier 59", "day": "2026-12-06", "net": 182.4,
  "rides": 8, "rating": 4.75, "km": 61.3, "minutes": 190, "version": "1.2.0" }
```

- **Rien d'autre** : ni prénoms des clients, ni lieux, ni positions, ni nom Steam, ni adresse. L'identifiant d'installation est tiré au hasard à l'activation (bouton « nouvel identifiant » possible) ; l'API ne le garde qu'en empreinte salée et ne le renvoie jamais.
- **Résumé** : si `data/vtc.json` contient le registre journalier du mode carrière (`days[AAAA-MM-JJ]`, `server/vtccareer.js`), il fait foi pour le net (frais d'approche, carburant, commission compris), le nombre de courses, les km et la note (`mergeLedger`) ; les minutes viennent de l'historique. Sinon (`summarizeDay`) : courses terminées du jour (annulées exclues). Gain net d'une course : `net` s'il existe (mode carrière), sinon `total` (prix + pourboire + bonus) ou `fare + tip + bonus`, moins les frais connus (`cost(s)`, `expense(s)`, `fuelCost`, `fuel`, `fee(s)`, `commission`, `penalty`/`penalties`, nombre ou objet de nombres). Frais hors courses : option `dayCosts(day)`. Minutes : `min` de chaque course (sinon estimation à 30 km/h). Note : moyenne des `stars`. Les champs inconnus sont ignorés.
- **Quand** : la journée terminée part toute seule au premier passage du lendemain (tick toutes les 5 min, 30 s après le démarrage) et repart si elle a grandi ; les journées de moins de 7 jours non envoyées (PC éteint, hors ligne) partent au retour. **À la demande** : bouton « Envoyer ma journée » (journée en cours). Réglage `autoToday` (désactivé) : la journée en cours au plus une fois par heure.
- **File hors ligne** (`data/leaderboard.json`) : API injoignable → nouvel essai 15 min plus tard ; 429 / 5xx → après `Retry-After` (30 min par défaut) ; refus définitif (422 : pseudo refusé, score jugé impossible) → retiré de la file, message affiché (`lastError`).

## Branchement (fait)

Les étapes 1 à 4 ci-dessous sont faites. Différence avec l'esquisse : tout est gardé par `modules.isOn('classement')` (minuterie arrêtée et routes en 409 quand le pack est coupé, diffusion WebSocket seulement s'il est actif).

### 1. `server/index.js`

Après la création de `vtc` (vers la ligne 405) :

```js
// Classement VTC en ligne (facultatif, désactivé par défaut) : docs/classement.md
const { Leaderboard } = require('./leaderboard');
const leaderboard = new Leaderboard({
  getHistory: () => vtc.data.history,
  getDays: () => vtc.data.days,                     // registre journalier du mode carrière
  file: process.env.ROADDECK_LEADERBOARD_FILE || path.join(DATA_DIR, HTTP_PORT === 8080 ? 'leaderboard.json' : `leaderboard-${HTTP_PORT}.json`),
  onChange: (s) => broadcast(JSON.stringify(s)),      // message WebSocket { t: 'leaderboard', … }
  log: (t) => console.log(t),
  // dayCosts: (day) => vtc.dayCosts?.(day) || 0,     // si le mode carrière a des frais hors courses
}).start();
```

Dans `handle()`, à côté de la ligne `if (pathname === '/api/vtc' || pathname.startsWith('/api/vtc/')) …` :

```js
    if (pathname === '/api/leaderboard' || pathname.startsWith('/api/leaderboard/')) return leaderboard.httpHandler(pathname, req, res);
```

Facultatif : limiter les réglages au PC (comme `/api/vtc/request`) en ajoutant avant cette ligne
`if (pathname === '/api/leaderboard/settings' && req.method === 'POST' && !isLocalAddress(req.socket.remoteAddress)) return sendJson(res, 403, { ok: false, error: '…' });`
(par défaut, la tablette peut régler, comme le reste de l'appli).

Facultatif : envoyer l'état du classement dans le message `hello` du WebSocket (`lb: leaderboard.status()`), sinon la page le lit par `GET /api/leaderboard`.

### 2. Routes

| route | corps | réponse |
|---|---|---|
| `GET /api/leaderboard` | | état : `{ t: 'leaderboard', enabled, pseudo, apiUrl, defaultApi, autoToday, registered, queue: [jours], lastOk, lastError, today: résumé \| null, sentToday }` |
| `POST /api/leaderboard/settings` | `{ enabled?, pseudo?, apiUrl?, autoToday?, resetId? }` | 200 `{ ok, status }` ; 400 `{ ok: false, error, status }` (pseudo 3–20 caractères, URL https) |
| `POST /api/leaderboard/send` | `{ day? }` (AAAA-MM-JJ, défaut aujourd'hui) | 200 envoyé ; 202 mis en file (API injoignable / limite) ; 409 refusé, désactivé ou aucune course ; toujours `{ ok, error?, status }` |
| `GET /api/leaderboard/top?period=day\|week\|all` | | 200 `{ ok, period, entries: [{ rank, pseudo, day, net, rides, rating, km }], generated, me }` (cache 60 s) ; 502 `{ ok: false, error }` |

Fonctions du module (si on préfère brancher autrement) : `status()`, `configure(patch)`, `sendNow(day?)`, `tick()`, `flush()`, `top(period)`, `route(method, path, query, body)`, `start(ms)` / `stop()`, et `summarizeDay(history, day, dayCosts)`.

### 3. Page VTC de l'appli (`web/vtc.js`, `web/vtc.css`)

Une carte **« Classement en ligne »** sous les défis :

- interrupteur **Participer au classement** (désactivé par défaut) → `POST /api/leaderboard/settings { enabled }` ; à la première activation, demander le **pseudo** (champ texte, 3–20 caractères, message d'erreur de la réponse affiché tel quel) ;
- texte d'information, à garder : « Facultatif et anonyme : seuls votre pseudo, un identifiant tiré au hasard et le résumé de la journée (gains, courses, note, km) sont envoyés. Désactivable à tout moment. » ;
- bouton **Envoyer ma journée** (visible si activé et `today` non nul) → `POST /api/leaderboard/send` ; afficher « Envoyée » / « En attente : nouvel essai plus tard » (202) / le message d'erreur (409) ;
- ligne d'état : dernier envoi (`lastOk`), journées en attente (`queue`), `lastError` en orange ;
- **top 10** avec trois onglets Jour / Semaine / Tout (`GET /api/leaderboard/top?period=…`), la ligne du joueur (`me`) en évidence ; repli « Classement indisponible pour le moment » si `ok: false` ;
- mise à jour sur le message WebSocket `{ t: 'leaderboard' }` (après chaque envoi ou réglage).

Esquisse (style de l'appli à reprendre ; design plat, sans ombre ni halo) :

```js
const lbApi = (p, body) => fetch(`/api/leaderboard${p}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}).then((r) => r.json());
// interrupteur : lbApi('/settings', { enabled: true, pseudo }) ; bouton : lbApi('/send', {}) ; top : lbApi('/top?period=week')
```

### 4. Tests

Ajouter `'leaderboard'` à la liste `TESTS` de `server/test/ci.js` (et `ROADDECK_LEADERBOARD_FILE` vers un fichier temporaire dans `senv`, par prudence : le classement étant désactivé par défaut, le serveur de test n'envoie rien). Le test de bout en bout démarre la vraie API (`leaderboard-api/`) en mémoire sur un port local ; il s'ignore tout seul si `node:sqlite` manque (Node < 22.13).

### 5. Mise en ligne (ordre conseillé)

1. Déployer l'API sur la VM 102 et publier `roaddeck-api.digi-nord.eu` par le tunnel : [leaderboard-api/README.md](../leaderboard-api/README.md).
2. Vérifier `https://roaddeck-api.digi-nord.eu/health` et le CORS depuis le site.
3. Pousser la branche `classement-vtc` de `roaddeck-public` (PR) : la section affiche « Classement bientôt disponible » tant que l'API ne répond pas, donc sans risque.
4. Brancher le client (étapes 1 à 4 ci-dessus), publier une version de RoadDeck.
