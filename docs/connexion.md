# Connexion du téléphone à RoadDeck

Ce document décrit comment un téléphone ou une tablette trouve le PC où tourne RoadDeck, ce qui est en place, ce qui
a été testé et ce qui reste à faire. Code : `server/connect.js`, `server/mdns.js`, `server/discover.js`,
`web/connect.*`, `web/connect-card.*`, `launcher/` (RoadDeck.exe), page `/go` du site (dépôt public, `site/go/`).

## Ce que voit le joueur

1. **RoadDeck.exe** (lanceur) s'ouvre avec un grand QR code, l'adresse à taper et l'état (serveur, jeu, plugins).
2. Le joueur **scanne le QR code** avec l'appareil photo du téléphone : l'écran de bord s'ouvre.
3. Sans QR code, il tape l'**adresse affichée**, par ordre de préférence :
   - `roaddeck.digi-nord.eu/go` : marche sur tous les téléphones (Internet requis), retrouve le PC tout seul ;
   - `roaddeck.local` (ou `roaddeck.local:8080`) : nom local, si le réseau le permet (voir plus bas) ;
   - `192.168.x.y:8080` : l'adresse IP, qui marche toujours sur le même réseau.
4. La page `/connect` (bouton « Aide détaillée ») explique les étapes avec des dessins : même Wi-Fi, scanner,
   ajouter à l'écran d'accueil, HTTPS facultatif, et « Ça ne marche pas ? ».
5. Ouverte **sur le PC**, l'appli affiche aussi un encart QR code sur l'accueil (masquable, petit bouton pour le
   rouvrir).

L'adresse principale affichée (lanceur, `/connect`, encart) est choisie ainsi : `/go` si la dernière publication a
réussi, sinon `roaddeck.local` si le PC entend d'autres appareils en mDNS sur ce réseau, sinon l'adresse IP.

## Pourquoi le QR code contient l'adresse IP en HTTP

| Cible du QR code | iPhone / iPad | Android 12+ | Android ≤ 11 | Avertissement |
|---|---|---|---|---|
| `http://192.168.x.y:8080/` (**choisi**) | oui | oui | oui | aucun |
| `https://192.168.x.y:8443/` (ancien choix) | oui | oui | oui | « connexion non privée » à accepter |
| `http://roaddeck.local:8080/` | oui | oui (résolveur système, pas en VPN ni en données mobiles) | **non** | aucun |
| `https://roaddeck.digi-nord.eu/go` | oui | oui | oui | aucun, mais Internet requis |

- L'adresse IP en HTTP marche partout sans avertissement : c'est le premier contact, il doit réussir. Compromis :
  en HTTP, l'anti-veille passe par une vidéo muette (`web/keepawake.js`), fiable sur iPhone mais pas toujours avec
  Chrome sur Android (voir docs/technique.md). La version HTTPS (vrai Wake Lock, installation en appli) reste
  proposée par le bandeau « Passer en HTTPS » de l'appli (affiché quand l'anti-veille est active en HTTP) et par
  l'encart « L'écran du téléphone s'éteint ? » de `/connect`. La solution définitive est le HTTPS sans
  avertissement décrit en fin de document.
- Android ne résout les noms `.local` que depuis Android 12 (résolveur DnsResolver, mDNS « one-shot » de la
  RFC 6762), jamais sur VPN ni données mobiles ; Android 10 et 11 n'ont pas reçu ce correctif.
  Source : <https://source.android.com/docs/core/ota/modular-system/dns-resolver>.
- iOS, macOS, Windows 10+ et Linux (avahi) résolvent les `.local` nativement.

## roaddeck.local (mDNS)

`server/mdns.js` est un répondeur mDNS minimal, sans dépendance :

- écoute UDP 5353 (`reuseAddr`, à côté du répondeur de Windows), rejoint 224.0.0.251 sur chaque interface ;
- répond aux questions A / ANY sur son nom avec l'IPv4 du PC **dans le sous-réseau de l'appareil qui demande** ;
  réponse NSEC aux questions AAAA (pas d'attente d'IPv6) ; réponse unicast aux requêtes « one-shot » (port source
  ≠ 5353, cas d'Android) et aux questions « QU » ;
- vérifie au démarrage que le nom est libre (3 sondes) ; sinon `roaddeck-2.local`, `-3`... (2 PC sur le même
  réseau) ; annonce au démarrage, réannonce quand les interfaces changent, « au revoir » (TTL 0) à l'arrêt ;
- compte les appareils entendus en mDNS (`heard`) : si aucun, le multicast ne passe sans doute pas sur ce réseau et
  le nom n'est pas mis en avant.

`server/connect.js` ajoute une redirection courte : `http://roaddeck.local/` (port 80) → `http://roaddeck.local:8080/`.
Si le port 80 est pris, l'adresse courte garde `:8080`.

Réglages : `ROADDECK_MDNS=0` (coupe), `ROADDECK_MDNS_NAME` (nom ; défaut `roaddeck` sur le port 8080, rien sur une
instance de test), `ROADDECK_SHORT_PORT` (défaut 80 sur l'instance principale, 0 = aucune).

**Pare-feu.** Windows doit laisser entrer UDP 5353 vers `node.exe` (et TCP 80 pour l'adresse sans port).
`RoadDeck-Setup.exe` (ou `Installer.bat`) ajoute les règles « RoadDeck mDNS » et « RoadDeck 80 » à côté de « RoadDeck 8080/8443 » ; le lanceur
a le lien « Pare-feu » (droits administrateur demandés) pour les installations existantes.

### Résultats des tests (06/12)

- Sur le PC : `Resolve-DnsName roaddeck.local` → `192.168.1.20` (répondeur Windows et répondeur RoadDeck
  cohabitent sur le port 5353).
- Depuis les machines du lab (pve, Ally en filaire, thinkpad en Wi-Fi) : **aucune réponse**, y compris pour le nom
  Windows natif du PC (`desktop-….local`). Une capture sur le thinkpad (Wi-Fi, même box) ne voit **aucun** paquet
  mDNS venant du PC, alors que l'UDP unicast passe : la box HONOR (4G) ne relaie pas le multicast entre appareils.
  Sur ce réseau, `roaddeck.local` ne peut pas marcher ; c'est exactement le cas que `heard = 0` détecte, et l'IP
  (QR code) ou `/go` prennent le relais. Une box fibre classique (Livebox, Freebox, Bbox, SFR) relaie le mDNS.
- Le node système du PC n'a de règle de pare-feu qu'en profil « Public » : en profil privé, il faut la règle
  « RoadDeck mDNS » (le test du répondeur a été fait avec le node.exe d'un paquet de test autorisé).

## Lien roaddeck.digi-nord.eu/go (découverte par l'API RoadDeck)

Principe : le PC publie son adresse **locale** auprès de l'API RoadDeck ; la page `/go`, ouverte sur le téléphone,
demande à l'API les PC vus depuis **la même adresse IP publique** (même box) et ouvre l'adresse locale par une
**navigation de premier niveau** (`location.replace`). Une page HTTPS ne peut pas lire une adresse HTTP du réseau
local (contenu mixte, et « Local Network Access » de Chrome pour les requêtes), mais peut s'y rendre.

### Côté RoadDeck (en place : `server/discover.js`)

- Activé par défaut sur l'instance principale (port 8080). Coupé par `ROADDECK_DISCOVER=0` ou
  `server/data/discover.json` `{ "enabled": false }` (case « Lien roaddeck.digi-nord.eu/go » du lanceur).
- Publication 3 s après le démarrage puis toutes les 5 min, `ttl` 600 s ; retrait (`ttl` 0) à l'arrêt propre
  (bouton Arrêter / Quitter du lanceur).
- Publiée deux fois, en IPv4 et en IPv6 forcés (`family: 4` / `6`), pour que le téléphone soit retrouvé quelle que
  soit la famille d'adresses qu'il utilise pour joindre l'API.
- Données envoyées : identifiant aléatoire de l'installation (`server/data/discover.json`, pas dérivé du matériel),
  nom anonyme `PC-xxxx` (4 caractères de l'empreinte SHA-256 du nom du PC), 1 à 3 adresses locales privées
  (interfaces virtuelles Hyper-V/WSL/VPN écartées), version. Rien d'autre.
- URL : `ROADDECK_DISCOVER_URL` (défaut `https://roaddeck-api.digi-nord.eu/v1/discover`).

### Contrat d'API (à ajouter à `leaderboard-api/`)

Base : `https://roaddeck-api.digi-nord.eu` (derrière Cloudflare, `LB_TRUST_PROXY=cloudflare`).

**`POST /v1/discover`** : publication par le serveur RoadDeck du joueur (pas de CORS, ce n'est pas un navigateur).

```http
POST /v1/discover
Content-Type: application/json

{
  "installId": "-taxinaUJoj4Zy7ODBM5UQ",
  "name": "PC-4f2a",
  "lanUrls": ["http://192.168.1.20:8080/", "https://192.168.1.20:8443/"],
  "ttl": 600,
  "v": "1.0.0"
}
```

| Champ | Règle | Refus |
|---|---|---|
| `installId` | chaîne `^[A-Za-z0-9_-]{16,64}$` | 400 |
| `name` | chaîne `^[A-Za-z0-9 ._-]{1,32}$` (RoadDeck envoie `PC-` + 4 hex) | 400 |
| `lanUrls` | tableau de 1 à 3 chaînes, chacune `^https?://(10\.\d{1,3}\|192\.168\|172\.(1[6-9]\|2\d\|3[01]))\.\d{1,3}\.\d{1,3}(:\d{1,5})?/$` ; vide accepté seulement si `ttl` = 0 | 400 |
| `ttl` | entier 0 à 900 ; **0 = retirer** l'entrée | 400 |
| `v` | chaîne de 0 à 16 caractères, facultative | ignoré si invalide |
| corps | JSON, 2 Ko au plus | 413 / 400 |

Réponses : `200 {"ok":true,"ttl":600}` ; `400 {"error":"..."}` ; `429 {"error":"...","retryAfter":N}` (+ `Retry-After`).

**`GET /v1/discover`** : lu par la page `/go` du téléphone.

```http
GET /v1/discover
Origin: https://roaddeck.digi-nord.eu

200 {"pcs":[{"name":"PC-4f2a","lanUrls":["http://192.168.1.20:8080/","https://192.168.1.20:8443/"],"age":42}]}
```

- `pcs` : les entrées non expirées publiées depuis **la même clé réseau** que le demandeur, la plus récente en
  premier, au plus 10 ; `age` en secondes depuis la dernière publication. Jamais `installId`, jamais d'IP publique.
- `200 {"pcs":[]}` si rien (pas de 404) ; en-têtes `Cache-Control: no-store`,
  `Access-Control-Allow-Origin: https://roaddeck.digi-nord.eu` (même liste `LB_ORIGINS` que le classement),
  `Vary: Origin`. Pas de cookie, pas de journal de l'IP.

**Clé réseau** : IPv4 publique telle quelle ; IPv6 réduite au préfixe /64 (le PC et le téléphone d'un même foyer
partagent le /64). Le PC publiant en IPv4 et en IPv6, un téléphone qui demande par l'une ou l'autre famille le
retrouve.

**Stockage** : en mémoire seulement (`Map clé réseau → Map installId → {name, lanUrls, exp, seen}`), purgé à
expiration ; au plus 10 installations par clé (la plus ancienne remplacée) et 50 000 clés au total. Rien sur disque :
un redémarrage de l'API vide la liste, les PC republient dans les 5 min.

**Limites** (`RateLimiter` existant) : POST 60 par heure et 10 par minute par clé réseau ; GET 60 par minute par IP.

Implémentation de référence (sans dépendance, au style de `src/app.js`) :

```js
// src/discover.js : GET/POST /v1/discover (docs/connexion.md du dépôt RoadDeck)
'use strict';
const LAN_URL = /^https?:\/\/(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(:\d{1,5})?\/$/;
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const NAME = /^[A-Za-z0-9 ._-]{1,32}$/;
const MAX_PER_KEY = 10, MAX_KEYS = 50000, MAX_TTL = 900;

function netKey(ip) {
  ip = String(ip || '').replace(/^::ffff:/, '');
  if (!ip.includes(':')) return ip;                       // IPv4
  const full = ip.split('::');                            // IPv6 -> préfixe /64
  const head = full[0] ? full[0].split(':') : [];
  const tail = full.length > 1 && full[1] ? full[1].split(':') : [];
  const groups = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  return groups.slice(0, 4).map((g) => parseInt(g || '0', 16).toString(16)).join(':') + '::/64';
}

function createDiscover({ now = () => Date.now() } = {}) {
  const nets = new Map(); // clé réseau -> Map(installId -> { name, lanUrls, exp, seen })
  function purge(t = now()) {
    for (const [k, m] of nets) { for (const [id, e] of m) if (e.exp <= t) m.delete(id); if (!m.size) nets.delete(k); }
  }
  function publish(ip, body) {
    if (!body || typeof body !== 'object') return { status: 400, error: 'JSON attendu' };
    const { installId, name, lanUrls, ttl } = body;
    if (!ID.test(installId || '')) return { status: 400, error: 'installId invalide' };
    if (!Number.isInteger(ttl) || ttl < 0 || ttl > MAX_TTL) return { status: 400, error: 'ttl invalide (0 à 900)' };
    const key = netKey(ip);
    if (ttl === 0) { const m = nets.get(key); if (m) { m.delete(installId); if (!m.size) nets.delete(key); } return { status: 200, ttl: 0 }; }
    if (!NAME.test(name || '')) return { status: 400, error: 'name invalide' };
    if (!Array.isArray(lanUrls) || !lanUrls.length || lanUrls.length > 3 || !lanUrls.every((u) => typeof u === 'string' && LAN_URL.test(u))) return { status: 400, error: 'lanUrls invalides (adresses locales privées seulement)' };
    const t = now();
    let m = nets.get(key);
    if (!m) { if (nets.size >= MAX_KEYS) purge(t); if (nets.size >= MAX_KEYS) return { status: 503, error: 'plein, réessayez plus tard' }; m = new Map(); nets.set(key, m); }
    if (!m.has(installId) && m.size >= MAX_PER_KEY) { const oldest = [...m.entries()].sort((a, b) => a[1].seen - b[1].seen)[0]; m.delete(oldest[0]); }
    m.set(installId, { name, lanUrls: lanUrls.slice(), exp: t + ttl * 1000, seen: t });
    return { status: 200, ttl };
  }
  function lookup(ip) {
    const t = now();
    const m = nets.get(netKey(ip));
    if (!m) return [];
    return [...m.values()].filter((e) => e.exp > t).sort((a, b) => b.seen - a.seen).slice(0, MAX_PER_KEY)
      .map((e) => ({ name: e.name, lanUrls: e.lanUrls, age: Math.round((t - e.seen) / 1000) }));
  }
  return { publish, lookup, purge, netKey, size: () => nets.size };
}
module.exports = { createDiscover, netKey };
```

Branchement dans `src/app.js` (même `clientIp`, `send`, `corsHeaders`, `limiter`) : ajouter deux règles
`discoverPost: { max: 60, windowMs: 3600e3 }`, `discoverBurst: { max: 10, windowMs: 60e3 }`,
`discoverGet: { max: 60, windowMs: 60e3 }` ; puis, dans le routeur :

```js
if (url.pathname === '/v1/discover') {
  const ip = clientIp(req);
  if (req.method === 'OPTIONS') return send(res, 204, null, corsHeaders(req.headers.origin));
  if (req.method === 'GET') {
    const w = limiter.take('discoverGet', ip); if (w) return limited(res, w, 'discover GET');
    return send(res, 200, { pcs: discover.lookup(ip) }, corsHeaders(req.headers.origin));
  }
  if (req.method === 'POST') {
    const k = discover.netKey(ip);
    const w = limiter.take('discoverBurst', k) || limiter.take('discoverPost', k); if (w) return limited(res, w, 'discover POST');
    // corps JSON de 2 Ko au plus (même lecture que POST /v1/scores)
    const r = discover.publish(ip, body);
    return r.error ? send(res, r.status, { error: r.error }) : send(res, 200, { ok: true, ttl: r.ttl });
  }
  return send(res, 405, { error: 'GET ou POST' });
}
```

et un `setInterval(() => discover.purge(), 60e3).unref()` à côté de la purge du limiteur. `corsHeaders` autorise
déjà `GET, OPTIONS` pour les origines `LB_ORIGINS`.

### Page /go (dépôt public, `site/go/index.html`)

- Interroge `GET /v1/discover` (8 s au plus) ; 1 PC : l'ouvre après 0,5 s (bouton en secours) ; plusieurs : liste
  « Ouvrir PC-xxxx » (le nom est affiché par le lanceur, case « Lien /go », et en bas de `/connect`) ; aucun ou
  API indisponible : étapes à vérifier, `http://roaddeck.local:8080`, QR code, dernière adresse utilisée
  (gardée dans le `localStorage` du téléphone).
- Ne suit **que** des adresses locales privées (même expression que l'API), jamais une URL publique reçue de l'API.
- Préférer l'adresse `http://` (pas d'avertissement de certificat).
- `noindex`, `no-referrer`, aucun traceur. À ajouter à l'écran d'accueil du téléphone : retrouve le PC même si son IP
  change (DHCP), contrairement à un raccourci vers `http://192.168.x.y:8080`.

### Limites connues

- **CGNAT** (box 4G, certains opérateurs) : plusieurs foyers partagent la même IPv4 publique ; la liste peut montrer
  d'autres PC (adresses privées inaccessibles et noms anonymes, sans risque, mais déroutant). Le passage par IPv6
  (/64 propre au foyer) l'évite quand le téléphone et l'API parlent IPv6.
- Téléphone en données mobiles ou VPN : IP publique différente, rien trouvé (message explicite).
- Chrome « Local Network Access » (2025-2026) vise les requêtes et iframes vers le réseau local ; la navigation de
  premier niveau utilisée ici n'est pas concernée à ce jour. À revérifier si Chrome étend la règle aux navigations
  (repli : bouton cliqué par l'utilisateur, déjà présent).
- Si l'API est hors service, `/go` affiche le repli ; RoadDeck réessaie toutes les 5 min sans bruit dans le journal.

## Plus tard : HTTPS sans avertissement (façon plex.direct)

Objectif : `https://<quelque-chose>.roaddeck.digi-nord.eu` qui pointe vers l'IP **locale** du PC avec un certificat
reconnu, donc ni avertissement, ni contenu mixte, avec Wake Lock et installation en appli (PWA) sur tous les
téléphones.

Comment fait Plex : `*.{hash}.plex.direct` ; un serveur DNS de Plex répond `192-168-1-20.{hash}.plex.direct` →
`192.168.1.20` ; chaque serveur Plex reçoit son propre certificat joker `*.{hash}.plex.direct` (partenariat avec
une autorité de certification), la clé privée ne quitte jamais le serveur.

Transposition pour RoadDeck :

1. **DNS** : déléguer `lan.roaddeck.digi-nord.eu` (enregistrements NS chez Cloudflare) à un petit serveur DNS sur la
   VM (CoreDNS ou PowerDNS + script) qui répond `192-168-1-20.<id>.lan.roaddeck.digi-nord.eu` → `192.168.1.20`
   (comme nip.io / sslip.io), uniquement pour des IP privées. Cloudflare seul ne sait pas faire de réponse calculée ;
   l'alternative est un enregistrement A par installation créé par l'API (`<id>.lan...` → IP locale), avec un jeton
   Cloudflare limité à cette zone.
2. **Certificat par installation** : le PC génère sa clé et une demande de certificat (CSR) pour
   `*.<id>.lan.roaddeck.digi-nord.eu` ; l'API fait le défi DNS-01 Let's Encrypt (enregistrement TXT) et renvoie le
   certificat. La clé privée reste sur le PC. Renouvellement tous les 60 jours par RoadDeck.
3. RoadDeck sert ce certificat sur 8443 et met dans le QR code `https://192-168-1-20.<id>.lan.roaddeck.digi-nord.eu:8443/`.

Coûts et risques :

- **Ne jamais distribuer une clé privée commune** (un certificat joker partagé dans le paquet) : c'est une
  compromission de clé au sens des règles des autorités, Let's Encrypt révoque, et n'importe qui pourrait usurper le
  domaine.
- **Limites Let's Encrypt** : 50 certificats par domaine enregistré et par semaine ; au-delà de quelques centaines
  de joueurs, il faut inscrire `lan.roaddeck.digi-nord.eu` à la Public Suffix List (délai de plusieurs semaines) ou
  demander une hausse de limite ; ZeroSSL / Google Trust Services (ACME, gratuits) en secours.
- **Protection contre le « DNS rebinding »** : de nombreuses box et filtres (Fritz!Box, OpenWrt `rebind_protection`,
  Pi-hole, certains DNS de FAI ou NextDNS) refusent une réponse publique qui pointe vers une IP privée : le nom ne
  résout pas. Il faut garder le repli par IP (QR code actuel) ; la page `/go` peut tester le nom puis l'IP.
- **Exploitation** : un serveur DNS public sur la VM (port 53, surveillance, DDoS par amplification à limiter),
  un jeton DNS-01 sur l'API (si l'API est compromise, l'attaquant peut obtenir des certificats sous
  `lan.roaddeck.digi-nord.eu`, pas sous `digi-nord.eu` si le jeton est restreint à la sous-zone déléguée).
- **Vie privée** : l'IP locale apparaît dans un nom DNS public et dans les journaux Certificate Transparency
  (seulement `*.<id>.lan...` si le certificat est un joker par installation : l'IP n'y figure pas).
- Coût financier : nul (domaine déjà payé, Let's Encrypt gratuit) ; coût réel : une à deux journées de travail plus
  la maintenance du DNS et des renouvellements.

Recommandation : garder HTTP + IP dans le QR code et `/go` (en place), et ne faire le HTTPS « plex.direct » que si
le Wake Lock natif ou l'installation PWA deviennent indispensables.
