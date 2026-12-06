# Pack « Radars et alertes »

Le pack surveille la télémétrie et prévient, à la voix et dans l'appli, quand quelque chose ne va pas : vitesse, limitation, carburant, pause, dégâts, feux. Il gère aussi une liste de radars, complétée depuis l'appli.

Il est **activé par défaut**. On le coupe dans la page **Packs** de l'appli (`POST /api/modules {id: 'radars', on: false}`). Désactivé, il est muet et invisible : pas de voix, pas de bouton dans le dock, API en 404.

| pièce | rôle |
|---|---|
| `server/radars.js` | alertes, liste des radars, réglages, compteurs |
| `server/extras.js` | branchement dans le serveur : boucle, API `/api/radars/*`, voix et sons |
| `server/extras-sounds.js` | bips « radar » et « alerte » (synthèse, ou WAV déposés dans `server/sounds/extras/`) |
| `web/extras.js`, `web/extras.css` | page **Radars** de l'appli et bandeau d'alerte |
| `server/test/radars.js` | tests (dans `test/ci.js`) |
| `server/tools/extras-sim.js` | simulateur sans le jeu (`--scenario radars`) |

## Alertes

| alerte | quand | voix (exemple) |
|---|---|---|
| Excès de vitesse | au-dessus de la limite + seuil (5 km/h par défaut), **tenu 2 s** | « Attention, vous roulez à soixante-deux. La vitesse est limitée à cinquante. » |
| Rappel | encore en excès 45 s après la première alerte (une fois par épisode) | « Toujours trop vite : limite à cinquante. » |
| Changement de limite | nouvelle valeur stable 1,5 s, en roulant (> 15 km/h), au plus toutes les 6 s | « Limitation à quatre-vingt-dix. » |
| Carburant bas | sous 15 % (ou voyant du jeu), puis réserve sous 7 % ; réarmée après un plein (> 30 %) | « Carburant bas. Il reste environ cent cinquante kilomètres d'autonomie. Station la plus proche à sept cents mètres, à Vincennes. » |
| Pause | canal « prochain repos obligatoire » du jeu : à 2 h, à 30 min et à l'échéance | « Repos obligatoire dans vingt-neuf minutes. Cherchez une aire de repos. » |
| Choc | usure cabine, châssis ou moteur qui monte d'au moins 1 % d'un coup | « Choc ! Le camion est endommagé à cinq pour cent. » |
| Dégâts | camion endommagé à 20 %, cargaison abîmée à 5 % | « Attention, la cargaison est abîmée à six pour cent. » |
| Feux | la nuit (heure du jeu 21 h - 6 h), en roulant, feux de croisement et de route éteints 10 s (rappel toutes les 2 min) | « Il fait nuit : allumez vos feux de croisement. » |

Une fois l'épisode d'excès terminé (5 s sous la limite + seuil), il est compté comme **infraction** et passe au carnet de bord si le pack carnet est actif. Les chocs et les feux éteints la nuit y passent aussi.

La **station la plus proche** est choisie parmi les stations-service des données de carte (`data/map/<monde>/poi.json`) : les six plus proches à vol d'oiseau, puis la plus courte par la route. Le bouton **Y aller** de l'alerte lance le guidage (`POST /api/radars/station`).

Les nombres sont dits en lettres. Les chiffres restants (numéros de rue, arrondissements, noms de routes) sont convertis juste avant la voix (`lettres()` dans `server/extras-util.js`).

## Radars

Les données extraites du jeu n'en contiennent pas : ni le graphe, ni `poi.json`. La liste est donc locale :

- `server/data/radars-idf.json`, créé vide au premier démarrage du serveur principal (`{ format: 'roaddeck-radars', version: 1, radars: [] }`) ;
- bouton **Radar ici** dans la page Radars : enregistre la position et le **sens de marche** courants, avec la limite du moment (ou celle saisie). Un radar connu à moins de 40 m dans le même sens est refusé comme doublon ;
- suppression depuis la liste de la page (`POST /api/radars/remove {id}`).

Chaque radar : `{ id, world, x, z, hd, lim, kind, added }`. `hd` est le cap au moment du signalement (fraction de tour, comme le plugin) ; `null` = les deux sens.

**Alerte à 400 m**, seulement si le radar est **devant** (cône de ± 35° autour du cap) et **dans le sens de la marche** (cap du radar à ± 60° du cap du camion). Un bip, puis : « Radar dans quatre cents mètres, limité à cinquante. » (« Ralentissez. » en plus si on roule trop vite). Au passage (à moins de 25 m, ou dès qu'il est derrière), si la vitesse maximale relevée près du radar dépasse la limite de plus de 5 km/h : « Flashé à soixante-huit kilomètres heure. », compté comme infraction. L'alerte d'un radar est réarmée au-delà de 600 m.

## Réglages

Page Radars, `POST /api/radars/settings`, enregistrés dans `server/data/radars-reglages.json` avec les compteurs :

| réglage | défaut | effet |
|---|---|---|
| `voix` | oui | voix des alertes (PC en direct et appli) ; non = bandeau et liste seulement |
| `son` | oui | bips |
| `seuil` | 5 | tolérance en km/h au-dessus de la limite (0 à 30) |
| `limite`, `radars`, `carburant`, `pause`, `degats`, `feux` | oui | chaque famille d'alertes |

## API

- `GET /api/radars` : vue (réglages, compteurs, radars triés par distance, radar devant, dernière alerte, huit dernières alertes, station proposée).
- `GET /api/radars/list` : liste brute.
- `POST /api/radars/report {lim?, bothWays?}`, `/remove {id}`, `/settings {...}`, `/station`.
- WebSocket : message `{ t: 'radars', ... }` à chaque changement (deux fois par seconde à l'approche d'un radar ou pendant un excès), `rdx-say` et `rdx-sound` pour la voix et les bips de l'appli.

## Limites

- Pas de radar fourni : la liste se remplit en jouant.
- Les radars mobiles, les radars de feu rouge et les tronçons ne sont pas gérés.
- Les feux rouges et les stops ne sont pas dans les données, donc pas d'alerte de franchissement.
