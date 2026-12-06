# RoadDeck API : classement VTC et découverte sur le réseau local

Petit service public derrière `https://roaddeck-api.digi-nord.eu` (tunnel Cloudflare, VM 102). Deux fonctions :

1. **Classement VTC** (facultatif et anonyme) : le serveur RoadDeck du joueur envoie, s'il l'a activé, le résumé de sa journée (pseudo choisi, gains nets, courses, note moyenne, km) ; la page <https://roaddeck.digi-nord.eu> affiche les meilleures journées. Client : `server/leaderboard.js`, voir [docs/classement.md](../docs/classement.md).
2. **Découverte** : un serveur RoadDeck annonce ses adresses sur le réseau local ; la page `https://roaddeck.digi-nord.eu/go`, ouverte sur un téléphone du **même foyer** (même IP publique), les retrouve. Client : `server/discover.js` et page `/go` (autre chantier, contrat dans `docs/connexion.md` ; le contrat de référence côté serveur est ci-dessous).

- Node 22.13+ (24 conseillé), **aucune dépendance npm** : SQLite par le module intégré `node:sqlite` pour le classement ; la découverte est **en mémoire seulement**.
- Données : pour le classement, le pseudo et l'empreinte salée d'un identifiant d'installation aléatoire ; pour la découverte, les adresses LAN annoncées, 10 min au plus, rangées sous une empreinte de l'IP publique (sel tiré au démarrage, jamais écrit). Les IP ne sont ni stockées sur disque ni journalisées ; le journal ne contient ni IP, ni pseudo, ni adresse LAN.

## Points d'accès

| route | rôle | appelant |
|---|---|---|
| `POST /v1/scores` | résumé d'une journée VTC ; 201 créé, 200 mis à jour ou conservé | serveur RoadDeck (sans `Origin`) |
| `GET /v1/leaderboard?period=day\|week\|all&limit=20` | meilleures journées, une par joueur ; `limit` 1 à 100 | site (CORS), appli |
| `POST /v1/discover` | annonce des adresses LAN (TTL ≤ 10 min) | serveur RoadDeck (sans `Origin`) |
| `GET /v1/discover` | instances annoncées depuis **la même IP publique** | page `/go` (CORS) |
| `DELETE /v1/discover` | retrait d'une annonce (arrêt du serveur) | serveur RoadDeck (sans `Origin`) |
| `POST /v1/convoy` | crée un convoi (pack « amis ») → 201 `{ ok, code, memberTtl, maxMembers }` | serveur RoadDeck (sans `Origin`) |
| `POST /v1/convoy/:code/pos` | position d'un membre (toutes les 3 à 5 s) → `{ ok, code, you, members, memberTtl }` | serveur RoadDeck (sans `Origin`) |
| `GET /v1/convoy/:code` | membres actifs du convoi (404 si inconnu) | serveur RoadDeck (sans `Origin`) |
| `DELETE /v1/convoy/:code/pos` | quitter le convoi (`{ installId }`) → `{ ok, removed }` | serveur RoadDeck (sans `Origin`) |
| `GET /health` | `{ ok, service: "roaddeck-api", version }` (503 si la base ne répond pas) | supervision |

Erreurs : toujours `{ error }` avec 400 (format), 403 (origine refusée ; `POST`/`DELETE` depuis un navigateur), 404, 405, 413 (corps > 2 Ko), 415 (pas `application/json`), 422 (classement : pseudo refusé, score impossible), 429 (limite, en-tête `Retry-After`), 503.

### Classement : `POST /v1/scores`

```json
{ "installId": "32 caractères hexadécimaux", "pseudo": "Routier_59", "day": "2026-12-06",
  "net": 182.4, "rides": 8, "rating": 4.75, "km": 61.3, "minutes": 190, "version": "1.2.0" }
```

`minutes` : temps de conduite cumulé des courses. `rating` : `null` si aucune course notée. Tout autre champ est refusé. Une ligne par (installation, jour) : un envoi qui a moins de courses (ou autant et moins de gains) que la ligne stockée est ignoré (`result: "kept"`). Le dernier pseudo envoyé s'applique à toutes les journées de l'installation.

### Classement : `GET /v1/leaderboard`

```json
{ "period": "week", "from": "2026-11-30", "to": "2026-12-06", "generated": "…",
  "entries": [ { "rank": 1, "pseudo": "Routier_59", "day": "2026-12-06", "net": 182.4, "rides": 8, "rating": 4.75, "km": 61.3 } ] }
```

Jours dans le fuseau `LB_TZ` (Europe/Paris) : `day` = aujourd'hui, `week` = 7 derniers jours. Cache 30 s.

### Découverte : contrat

**Annonce** (serveur RoadDeck, à renouveler avant expiration, par exemple toutes les `ttl / 2` secondes) :

```http
POST /v1/discover
Content-Type: application/json

{ "installId": "32 caractères hexadécimaux", "name": "PC salon", "lanUrls": ["http://192.168.1.20:8080", "https://192.168.1.20:8443"], "ttl": 300 }
```

- `installId` : même identifiant aléatoire que le classement (ou un autre), jamais renvoyé : la réponse et la liste utilisent un `id` dérivé (12 hex).
- `name` (facultatif) : 40 caractères au plus, sans `< > " ' \` \\` ni caractère de contrôle.
- `lanUrls` : 1 à 4 adresses `http://` ou `https://`, hôte **IPv4 privé** (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) ou nom en **`.local`**, port facultatif, sans chemin, requête, fragment ni identifiants. Normalisées (`/` final retiré), doublons retirés. Tout le reste (IP publique, 127.0.0.1, 169.254.x, IPv6, autre domaine) est refusé (400).
- `ttl` : secondes, ramené entre 30 et **600** ; 300 par défaut.

Réponse 200 : `{ "ok": true, "id": "3f9c0a1b2c4d", "ttl": 300, "expiresAt": "2026-12-06T22:05:00.000Z" }`. Une ré-annonce remplace la précédente et repousse l'expiration. 429 si trop d'annonces depuis cette IP ou plus de 16 instances sur ce réseau.

**Retrait** : `DELETE /v1/discover` avec `{ "installId": "…" }` → `{ "ok": true, "removed": true|false }`.

**Lecture** (page `/go`, `fetch` avec `credentials: 'omit'`) :

```http
GET /v1/discover
→ 200 { "instances": [ { "id": "3f9c0a1b2c4d", "name": "PC salon", "lanUrls": ["http://192.168.1.20:8080"],
                         "seenAt": "2026-12-06T22:00:00.000Z", "expiresIn": 287 } ] }
```

Seules les instances annoncées depuis la **même IP publique** que le lecteur sont renvoyées (liste vide sinon), la plus récente en tête.

**Clé « même foyer »** : IPv4 publique entière ; en IPv6, le **préfixe /64** (adresses temporaires d'un même foyer). L'IP vient de `CF-Connecting-IP` quand `LB_TRUST_PROXY=cloudflare`, sinon de la connexion. Si l'IP obtenue est locale ou privée (proxy mal réglé : tous les clients auraient la même clé et verraient les instances des autres), la découverte répond **503** au lieu de mélanger les foyers.

Limites connues, à traiter côté client / page `/go` :

- **IPv4 contre IPv6** : si le PC passe par IPv4 et le téléphone par IPv6 (ou l'inverse), les clés diffèrent et la liste est vide. Solutions : le serveur RoadDeck peut s'annoncer **sur les deux** (une requête forcée en IPv4, une en IPv6 : `family: 4` / `6` de `http.request`, ou `dns.lookup` avec `family`) ; sinon désactiver « IPv6 compatibility » pour ce nom d'hôte côté Cloudflare n'est possible que pour toute la zone.
- **Contenu mixte** : la page `/go` est en HTTPS ; un `fetch` vers `http://192.168.x.y:8080` est bloqué par le navigateur. Elle doit proposer un **lien** (navigation) vers l'adresse, pas la charger en arrière-plan.
- Réseaux avec CGNAT ou Wi-Fi invité : des foyers différents peuvent partager une IP publique ; ils verraient alors leurs adresses LAN privées respectives (sans autre information), d'où le plafond de 16 instances par IP.

### Convois (pack « amis ») : contrat

Des joueurs RoadDeck se voient sur la carte. Code : `src/friends.js` ; client : `server/friends.js` (relais vers l'appli : `web/friends.js`).

- **Code de convoi** : 6 caractères de l'alphabet `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (ni 0/O ni 1/I/L), affiché `K7Q-4MX`. Accepté en minuscules, avec ou sans tiret ni espace. Aucun compte, aucun e-mail : le code, partagé hors ligne, est le seul secret.
- **Position** (`POST /v1/convoy/:code/pos`, `application/json`) :
  ```json
  { "installId": "16 à 64 [A-Za-z0-9_-]", "pseudo": "Routier_59", "world": "idf", "x": -1021.7, "z": 535.2, "heading": 163, "speed": 31, "job": "Pommes → Lyon" }
  ```
  `world` : `idf` ou `europe` ; `x`, `z` : coordonnées du monde du jeu (valeur absolue ≤ 1 000 000, arrondies à 0,1 m) ; `heading` : degrés de 0 à 360, 0 = nord (-z), sens horaire ; `speed` : km/h, 0 à 300 ; `job` (facultatif, `null` permis) : 60 caractères, sans `<`, `>`, guillemets, accent grave ni barre oblique inverse ; `pseudo` : mêmes règles que le classement. Tout autre champ est refusé (400). Une position envoyée à un code bien formé mais inconnu **recrée** le convoi : après un redémarrage de l'API, les joueurs n'ont pas à échanger un nouveau code.
- **Réponse** (`POST …/pos` et `GET /v1/convoy/:code`) : `members` = `[{ id, pseudo, world, x, z, heading, speed, job, age }]`, le plus récent en tête, **appelant compris** (repéré par `you` dans la réponse au `POST`). `id` : 12 hex, empreinte salée du code et de l'installId (sel tiré au démarrage), donc différente d'un convoi à l'autre ; `age` : secondes depuis la dernière position. Jamais d'IP ni d'installId dans les réponses.
- **Durées** : un membre disparaît **60 s** après sa dernière position ; un convoi sans membre actif est oublié après 12 h. **16 membres** au plus (409 `convoi complet` pour un 17e ; un membre déjà présent continue). Tout est en mémoire ; rien n'est écrit sur disque ni journalisé (le journal note seulement « [convoi] créé »).
- **Accès** : serveur RoadDeck seulement ; toute requête avec un en-tête `Origin` est refusée (403), pas de CORS.
- **Limites** (mémoire) : par IP, 10 créations/h, 120 positions/min, 60 lectures/min et **30 codes distincts/h** (anti-énumération ; 31^6 ≈ 887 millions de codes) ; par installation, 30 positions/min ; 20 000 convois au plus.
- **Déploiement** : aucune variable d'environnement nouvelle, aucune donnée à sauvegarder. Recopier `src/` (dont `src/friends.js`) puis redémarrer le service ; règle Cloudflare facultative : limitation sur `/v1/convoy`, et pas de cache sur ce chemin (l'API envoie `no-store`).

## Sécurité

- **Validation stricte** : champs connus seulement, types, longueurs ; corps de 2 Ko au plus ; `application/json` obligatoire.
- **Pseudo** : 3 à 20 caractères, lettres latines (accents compris), chiffres, espace, `_ . -` ; pas de séparateur en bord ou doublé, pas de caractère répété 4 fois, pas d'adresse web, noms réservés (admin, roaddeck, modo…) et liste de grossièretés (y compris « l33t », lettres séparées ou doublées).
- **Plausibilité** (`src/validate.js`, d'après le barème de `server/vtc.js` et `server/vtcprofiles.js`) : 1 à 150 courses, 0,3 à 80 km par course (longues courses comprises), au plus 24 h de course et au moins 1 min par course, vitesse moyenne ≤ 130 km/h, gains ≥ 0, ≤ 5 000 €, ≤ 400 €/h, ≤ 25 €/km, et sous le plafond du barème le plus favorable (courses partagées, Premium × 1,9, majoration × 1,35, événement × 1,3, pourboire 20 %, tous les défis) + 30 % de marge, note 1 à 5, journée de 7 jours au plus.
- **Limites de taux** (mémoire) : classement, par IP 6 envois/min et 30/h, 120 lectures/min ; par installation 12 envois/h et 48/jour. Découverte, par IP 40 annonces ou retraits / 10 min et 60 lectures/min ; 16 instances par réseau ; 20 000 réseaux au plus en mémoire.
- **CORS** : seulement `LB_ORIGINS` (https://roaddeck.digi-nord.eu), en lecture (`GET`) ; toute autre origine reçoit 403 ; `POST` / `DELETE` avec un en-tête `Origin` sont refusés.
- En-têtes `nosniff`, `CSP default-src 'none'`, `no-referrer`, `Cache-Control: no-store` (sauf classement : 30 s) ; délais de requête courts ; unité systemd durcie (utilisateur dédié, système en lecture seule sauf `/var/lib/roaddeck-api`).
- Limite connue : n'importe qui peut fabriquer un score plausible. Les plafonds bornent la triche ; modération par `src/admin.js`.

## Réglages (variables d'environnement)

| variable | défaut | rôle |
|---|---|---|
| `LB_PORT` / `LB_HOST` | `3390` / `127.0.0.1` | écoute (ne jamais ouvrir sur une interface publique : le tunnel s'y connecte en local) |
| `LB_DB` | `data/leaderboard.db` (`/var/lib/roaddeck-api/leaderboard.db` en service) | base SQLite du classement |
| `LB_PEPPER` | (vide : sel par défaut + avertissement) | sel de l'empreinte des installations ; **à fixer une fois pour toutes** |
| `LB_ORIGINS` | `https://roaddeck.digi-nord.eu` | origines autorisées en lecture (liste séparée par des virgules) |
| `LB_TRUST_PROXY` | (vide) | `cloudflare` : IP du client lue dans `CF-Connecting-IP` (**obligatoire derrière le tunnel**, sinon la découverte répond 503) ; `xff` : `X-Forwarded-For` |
| `LB_TZ` | `Europe/Paris` | fuseau des périodes du classement |
| `LB_MAX_AGE_DAYS` | `7` | retard accepté pour un envoi (file hors ligne) |
| `LB_CACHE_MS` | `30000` | cache du classement |
| `LB_DISCOVER_ALLOW_LOCAL` | (vide) | `1` : accepter une IP locale pour la découverte (tests, essai sur le PC seulement) |

## Tests

```sh
cd leaderboard-api
npm test            # = node --test "test/*.test.js" : validation, classement, CORS, limites, modération, découverte, convois
```

Essai sur le PC : `LB_DISCOVER_ALLOW_LOCAL=1 node src/index.js` puis `curl http://127.0.0.1:3390/health`.

## Déploiement (systemd, conseillé sur la VM 102)

Rien n'est déployé tant que ces étapes ne sont pas faites. Port local **3390** (vérifier qu'il est libre : `ss -ltnp | grep 3390`), données dans **/var/lib/roaddeck-api**.

1. **Vérifier Node** sur la VM : `node -v` doit donner **v22.13 ou plus** (module `node:sqlite`). Sinon installer Node 24 à part (paquet NodeSource, ou archive officielle dans `/opt/node24`) et mettre son chemin dans `ExecStart` (ou `interpreter` pour PM2) sans toucher au Node des autres applis.
2. **Copier** le dossier (depuis le PC) puis l'installer :
   ```sh
   scp -r leaderboard-api <utilisateur>@<vm-102>:/tmp/roaddeck-api
   # sur la VM :
   sudo useradd --system --home /opt/roaddeck-api --shell /usr/sbin/nologin roaddeck-api
   sudo mkdir -p /opt/roaddeck-api && sudo cp -r /tmp/roaddeck-api/. /opt/roaddeck-api/
   sudo chown -R root:root /opt/roaddeck-api && sudo chmod -R a+rX /opt/roaddeck-api
   ```
3. **Secret** :
   ```sh
   echo "LB_PEPPER=$(openssl rand -hex 32)" | sudo tee /etc/roaddeck-api.env >/dev/null
   sudo chown root:roaddeck-api /etc/roaddeck-api.env && sudo chmod 640 /etc/roaddeck-api.env
   ```
4. **Service** :
   ```sh
   sudo cp /opt/roaddeck-api/deploy/roaddeck-api.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now roaddeck-api
   systemctl status roaddeck-api --no-pager
   curl -s http://127.0.0.1:3390/health            # {"ok":true,"service":"roaddeck-api",...}
   ```
   **Variante PM2** (au lieu des étapes 4) : `sudo mkdir -p /var/lib/roaddeck-api && sudo chown roaddeck-api: /var/lib/roaddeck-api`, puis `sudo -u roaddeck-api pm2 start /opt/roaddeck-api/deploy/ecosystem.config.js && sudo -u roaddeck-api pm2 save`, et une fois `pm2 startup` pour cet utilisateur. Ou sous l'utilisateur PM2 habituel de la VM (donner alors `/var/lib/roaddeck-api` à cet utilisateur et lui permettre de lire `/etc/roaddeck-api.env`). Un seul processus (pas de mode cluster : limites et découverte sont en mémoire).
   **Variante Docker** : `Dockerfile` et `docker-compose.yml` (même port, volume `./data`).
5. **Publier par le tunnel** existant de la VM :
   - tunnel géré dans le tableau de bord Cloudflare (Zero Trust → Networks → Tunnels → le tunnel de la VM → *Public hostname* → *Add*) : sous-domaine `roaddeck-api`, domaine `digi-nord.eu`, service `HTTP` → `127.0.0.1:3390`. Le CNAME est créé tout seul ;
   - ou tunnel en fichier (`/etc/cloudflared/config.yml`), **avant** la règle finale `http_status:404` :
     ```yaml
       - hostname: roaddeck-api.digi-nord.eu
         service: http://127.0.0.1:3390
     ```
     puis `cloudflared tunnel route dns <tunnel> roaddeck-api.digi-nord.eu` et `sudo systemctl restart cloudflared`.
   - **Pas** de Cloudflare Access sur ce nom d'hôte (API publique). Pas de règle de cache sur `/v1/discover` (réponse propre à chaque IP ; l'API envoie `no-store`).
6. **Vérifier de l'extérieur** :
   ```sh
   curl -s https://roaddeck-api.digi-nord.eu/health
   curl -s "https://roaddeck-api.digi-nord.eu/v1/leaderboard?period=week"
   curl -si -H "Origin: https://roaddeck.digi-nord.eu" https://roaddeck-api.digi-nord.eu/v1/discover | grep -i -e "^HTTP" -e access-control
   # annonce de test (adresse LAN fictive), puis lecture depuis la même connexion, puis retrait :
   ID=$(openssl rand -hex 16)
   curl -s -X POST -H "Content-Type: application/json" -d "{\"installId\":\"$ID\",\"name\":\"essai\",\"lanUrls\":[\"http://192.168.1.250:8080\"],\"ttl\":60}" https://roaddeck-api.digi-nord.eu/v1/discover
   curl -s https://roaddeck-api.digi-nord.eu/v1/discover
   curl -s -X DELETE -H "Content-Type: application/json" -d "{\"installId\":\"$ID\"}" https://roaddeck-api.digi-nord.eu/v1/discover
   ```
   La lecture doit montrer l'instance « essai » (même IP publique) ; un 503 signifie que `LB_TRUST_PROXY=cloudflare` manque.
7. **Facultatif, Cloudflare** : règle de limitation (WAF → Rate limiting) sur `/v1/scores` et `/v1/discover` ; sonde Uptime Kuma sur `/health`.
8. **Sauvegarde** : dans la sauvegarde de nuit, `sudo -u roaddeck-api node /opt/roaddeck-api/deploy/backup.js /var/lib/roaddeck-api/leaderboard.db /var/lib/roaddeck-api/backups` (copie cohérente par `VACUUM INTO`, 30 jours gardés), puis copier ce dossier avec le reste. La découverte n'a rien à sauvegarder.
9. Ensuite : site (branche `classement-vtc` de `roaddeck-public`, page `/go`), clients (`docs/classement.md`, `docs/connexion.md`).

## Exploitation

```sh
journalctl -u roaddeck-api -f                       # acceptés / refus / limites, sans IP ni pseudo
cd /opt/roaddeck-api && sudo -u roaddeck-api env $(sudo cat /etc/roaddeck-api.env) LB_DB=/var/lib/roaddeck-api/leaderboard.db node src/admin.js list 30
#   … src/admin.js hide "<pseudo>"   (réversible : show)  |  ban "<pseudo>"  |  stats
# mise à jour : recopier les fichiers dans /opt/roaddeck-api puis
sudo systemctl restart roaddeck-api                 # (PM2 : pm2 restart roaddeck-api) ; les annonces se refont seules
```
