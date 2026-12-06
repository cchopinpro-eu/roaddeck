# Carte générée depuis les fichiers du jeu : format des données

Le dossier `server/data/map/` est produit sur le PC du joueur par `server/tools/build-map.js` (jamais publié). Les fichiers du jeu et des mods sont **lus seulement**, jamais modifiés.

- Lecteur des fichiers : ts-map (licence MIT), avec un petit correctif `server/tools/map-export/ts-map.patch`.
- Export : `server/tools/map-export/Program.cs`.
- Assemblage du graphe, des tuiles et des listes : `build-map.js`.

Toutes les coordonnées sont des **coordonnées monde du jeu** : `x` va vers l'est et `z` vers le sud, donc le nord (`-z`) est en haut. L'unité est le mètre du jeu.

## Mondes

Une carte autonome (fichier `map/<nom>.mbd` autre que `europe`, par exemple le mod *Paris Suburbs* : `map/idf.mbd`) a des coordonnées qui chevauchent celles de l'Europe du jeu de base. Chaque carte forme donc un « monde » distinct ; les mods qui **étendent** la carte d'Europe (secteurs `map/europe/*.base` : ProMods, Road Connection…) sont fusionnés au monde `europe` :

| id | contenu | sources |
|----|---------|---------|
| `europe` | jeu de base, DLC installés, extensions de la carte Europe actives | `<jeu>\*.scs` + mods d'extension (ordre de priorité du profil) |
| `<nom du .mbd>` (ex. `idf`) | carte autonome | jeu de base + archives du mod (et ses compléments) |

Les mods actifs sont lus dans le journal du jeu (`game.log.txt`, profil chargé en dernier) ; voir `server/mapsources.js`. `worlds.json` garde l'empreinte des sources (`fingerprint`) : le serveur régénère la carte quand elle change.

Pour savoir dans quel monde roule le camion, le serveur (`server/mapdata.js`) compare ses dernières positions aux grilles de présence de chaque monde (voir `presence.bin` plus bas).

- **Bascule automatique** : elle se fait quand au moins 75 % des 24 dernières positions tombent sur une route d'un autre monde, alors que le monde actuel est à 45 % ou moins.
- **Choix manuel** : `POST /api/map/world` avec `{"world":"idf"}`, `{"world":"europe"}` ou `{"world":"auto"}`.
- **Mémorisation** : l'état est gardé dans `state.json`.

## Fichiers

```
worlds.json              liste des mondes et statistiques de génération
depots.json              dépôts (sociétés) de tous les mondes
state.json               monde actif et choix manuel (écrit par le serveur)
<monde>/graph.bin        graphe de routage, format RDG1 (version 2)
<monde>/cities.json      villes
<monde>/presence.bin     grille de présence des routes (détection du monde)
<monde>/tiles/index.json liste des cellules par niveau de détail
<monde>/tiles/<n>/<cx>_<cz>.bin.gz   tuiles vectorielles RDT1 (gzip) : anciens clients, anneaux des ronds-points
<monde>/vt/index.json    carte v2 : liste des cellules par niveau de détail
<monde>/vt/<n>/<cx>_<cz>.bin.gz      carte v2 : tuiles vectorielles RDT2 (gzip)
<monde>/poi.json         carte v2 : lieux utiles (stations, parkings, péages, garages, entreprises...)
<monde>/labels.json      carte v2 : numéros de route et noms de lieux
```

Tailles de la génération du 06/12/2026 :

- `europe` : `graph.bin` 31,7 Mo, tuiles 21,4 Mo compressées (5 401 fichiers) ;
- `idf` : `graph.bin` 0,7 Mo, 79 tuiles.

## Classes de route

| classe | nom | look / type ETS2 | vitesse par défaut |
|-------:|-----|------------------|--------------------|
| 1 | `motorway` | autoroute, périphérique (`motorway`, `periph`) | 90 km/h |
| 2 | `expressway` | voie rapide (`expressway`) | 80 km/h |
| 3 | `main` | route principale (`local.high_density`, routes à dépassement) | 70 km/h |
| 4 | `local` | route locale | 50 km/h |
| 5 | `minor` | petite route (`slow`, `narrow`, `dust`, `single_track`) | 40 km/h |
| 6 | `no_vehicles` | voie non routière (parking, zone d'entreprise…) | 20 km/h |
| 7 | `ferry` | ferry ou train (liaison du jeu) | — |

La vitesse est mise à l'échelle par le routeur. Les noms de classe sont repris dans l'en-tête du graphe (`classes`).

## graph.bin : format RDG1, version 2

Tous les nombres sont en petit-boutiste (little-endian).

```
"RDG1" | u32 version (2) | u32 L | JSON (L octets, UTF-8) | remplissage jusqu'à un multiple de 4
f32 nx[N], f32 nz[N]                       position des sommets
i32 from[E], i32 to[E]                     arête orientée from -> to
i32 count[E]                               nombre de points de la polyligne de l'arête
i32 prefab[E]                              index dans head.prefabs (-1 : arête de route)
i32 look[E]                                index dans head.looks
u8[4] par arête : [classe, drapeaux, km/h, voies]   drapeaux : 1 = sens unique, 2 = ferry/train
f32 pts[2P]                                polylignes (x, z), concaténées dans l'ordre des arêtes
i16 alt[P]                                 altitude y de chaque point, en pas de head.alt.scale (0,25 m) ;
                                           remplissage jusqu'à un multiple de 4
```

L'en-tête JSON contient :

- `format`, `world`, `generated`, `sources` ;
- `nodes` (N), `edges` (E), `points` (P) ;
- `prefabs` : `[{id, title, kind, x, z}]`, où `kind` vaut `junction`, `roundabout`, `passage`, `toll`, `border`, `port`, `fuel`, `service`, `facility` ou `company` ;
  - `roundabout` : titre (`round_temp`, `…_round_…`, `roundabout`, hors fourches, échangeurs, bretelles) ou forme : au moins 60 % des trajets du prefab contournent un îlot (au moins 25° à gauche ET à droite), 3 nœuds ou plus, trajets courts (médiane sous 200 m), hors stations et dépôts ;
  - `passage` : prefab à 2 nœuds (pont, écoduc, raccord de voies) : le routeur le traverse comme la route, sans l'annoncer ;
- `alt` : `{scale}`, pas des altitudes (version 2) ;
- `looks` ;
- `classes`.

Règles de construction du graphe :

- **Sommets** : un sommet par nœud de la carte du jeu. Les routes qui se suivent sans carrefour sont fusionnées en une seule arête.
- **Sens de circulation** : il vient des voies de la route (`lanes_right` dans le sens début → fin, `lanes_left` dans le sens inverse).
- **Carrefours (prefabs)** : les trajets autorisés viennent des courbes de navigation du prefab (`.ppd`). On garde le plus court enchaînement de courbes pour chaque couple entrée → sortie. Les demi-tours internes sont retirés.
- **Ferries** : ils sont reliés au sommet le plus proche de chaque port.
- **Polylignes** : simplifiées, puis densifiées à 40 m maximum entre deux points.
- **Élagage** : les composantes fortement connexes de moins de 20 sommets sont retirées (morceaux isolés, zones fermées).

Le module `server/rdgraph.js` décode ce format en `{nodes, edges, prefabs}`, la forme du graphe JSON d'idf-map.fr. Les polylignes y sont des `Float32Array` à plat (`edge.flat`). `Router.load()` accepte indifféremment les deux formats.

## Tuiles vectorielles : format RDT1

Il y a trois niveaux de détail, donnés dans `index.json` sous `lods[n].cell` (taille de cellule en mètres) :

| niveau | cellule | tolérance | contenu |
|-------:|--------:|----------:|---------|
| 0 | 2 048 m | 0,25 m | zones, polygones des prefabs, toutes les routes avec leur largeur |
| 1 | 8 192 m | 2,5 m | routes de classe 1 à 5, chaussées des prefabs, grandes zones |
| 2 | 32 768 m | 18 m | réseau principal (classes 1 à 3) |

La cellule `(cx, cz)` couvre `[cx*cell, (cx+1)*cell) × [cz*cell, (cz+1)*cell)`. Un élément qui chevauche plusieurs cellules est répété dans chacune.

```
"RDT1" | u32 n
n fois : u8 type | u8 classe/couleur | u8 largeur×4 (m) | u8 ordre z | u32 npts | u32 0 | f32 bbox[4] (x0,z0,x1,z1) | f32 pts[2*npts]
```

- **Types** :
  - 1 : route (polyligne, classe 1 à 7) ;
  - 2 : polygone de prefab (couleur 0 = chaussée, 1 = clair, 2 = foncé, 3 = vert) ;
  - 3 : zone de carte (mêmes couleurs) ;
  - 4 : ferry (0) ou train (1).
- **Octet 2** : largeur × 4 en mètres pour une route ; pour un polygone de prefab de couleur 0 (chaussée), **classe de la route** qui y arrive (1 à 6, 0 : inconnue). Classe des nœuds du prefab qui touchent le polygone, sinon la moins importante des routes du prefab. Les chaussées des carrefours, raccords de bretelle et ponts sont ainsi dessinées dans la couleur de leur route (pas de « trou » sombre dans une autoroute).
- **Traversées de carrefours** (niveaux 1 et 2, entre grandes routes) : dans la classe et la largeur de la route qui y aboutit.
- **Classe d'affichage** : un petit groupe de routes rapides (classe 1 ou 2, moins de 1 500 m au total, prefabs reliés compris) raccordé seulement à des routes ordinaires prend la classe de ces routes. Certaines cartes mod posent des gabarits « autoroute » pour un giratoire ou ses accès (Torcy) ; sans cela, ils sortaient en deux tons au milieu du réseau local.
- **Raccords à branche morte** : un prefab dont un nœud ne mène à rien (ex. `fr_exit_road_joint_short`) et qui relie exactement deux routes est dessiné comme une route (type 1) entre ces deux nœuds, dans leur classe et leur largeur. Ses polygones ne sont pas dessinés : plus de moignon ni d'entaille à la jonction.
- **Ordre** : les éléments sont triés par `z` croissant.
- **Service** : le serveur sert les tuiles sous `/map/<monde>/tiles/<n>/<cx>_<cz>.bin` (et `/map/<monde>/vt/...`, `poi.json`, `labels.json` pour la carte v2), telles quelles en gzip si le client l'accepte. Elles restent 24 h en cache ; l'appli ajoute `?v=<version du monde>` à l'adresse et vide son cache quand la version change : une carte régénérée s'affiche sans attendre.
- **Dessin** : l'appli arrondit les sommets peu marqués des routes (moins de 40°) pour masquer l'échantillonnage du jeu (un point tous les 7 à 8 m).

## Carte v2 : tuiles RDT2, lieux utiles, étiquettes

Produits par `server/tools/map-style/build.js` (appelé par `build-map.js` juste après les tuiles RDT1, qui restent
générées à l'identique : rien ne change pour un client ou une DLL d'avant). Dessin partagé par l'appli
(`web/basemap.js`) et l'écran GPS de la cabine (`server/ingame.js`) : `web/mapstyle.js`.

### Export brut (map-export, champs ajoutés)

- `prefabs[].cv` : toutes les courbes de navigation du prefab, `[drapeaux, x0, z0, x1, z1, ...]` (Hermite échantillonné) ;
- `prefabs[].nav[].c` : indices des courbes utilisées par chaque trajet entre deux nœuds ;
- `prefabs[].mp` : points de carte du prefab, à plat : `[x, z, voies, décalage, couleur, caché, ctl, nVoisins, voisins...]` (peu précis : non dessinés, gardés pour diagnostic) ;
- `overlays` (par monde) : surimpressions de la carte du jeu `[nom, type, x, z, zoom, secret]` (panneaux de numéro de route `fr_a4`, pictogrammes `parking_ico`, `toll_ico`...) ;
- `spawns` : en plus, points d'achat de camion, de recrutement, hôtels, relais routiers et parkings (`hud_parking`, type 100).

### Tuiles RDT2 (`vt/`)

Mêmes cellules que RDT1 (`index.json` : `{ format: "RDT2", version: 1, lods: [{ cell, tiles }] }`) :

| niveau | cellule | tolérance | contenu |
|-------:|--------:|----------:|---------|
| 0 | 2 048 m | 0,08 m | zones, routes (lissées entre les nœuds), voies des carrefours, traversées, ferries |
| 1 | 8 192 m | 1,5 m | routes et traversées de classe 1 à 5, grandes zones, ferries |
| 2 | 32 768 m | 14 m | arêtes du graphe des classes 1 à 3 et traversées entre elles, ferries |

```
"RDT2" | u32 version (1) | u32 n
n fois : u8 type | u8 classe | u8 a | u8 b | u16 c | u16 d | u32 nparties | u32 npts | f32 bbox[4] | u32 longueur[nparties] | f32 pts[2*npts]
```

| type | élément | a | b | c | d |
|-----:|---------|---|---|---|---|
| 1 | route (axe des nœuds, lissé) | voies à gauche | voies à droite (sens début → fin) | terre-plein × 10 (m, **par côté**) | 1 : secrète |
| 2 | voies d'un carrefour (une partie par courbe de navigation, même classe) | largeur × 10 (46) | | | |
| 3 | zone (classe : 0 revêtement, 1 clair, 2 sombre, 3 végétation, 4 eau) | 1 : au-dessus | | | |
| 4 | ferry (classe 0) ou train (1) | | | | |
| 5 | traversée de carrefour (axe recalé sur les deux nœuds) | voies à gauche, côté a (bits 0-3) et côté b (bits 4-7) | idem à droite | largeur totale × 10 | terre-plein × 10, côté a (octet bas) et côté b (octet haut) |

- **Géométrie des voies** (mesurée sur les courbes des prefabs) : voie de 4,5 m ; le terre-plein `off` est compté **de chaque côté** de l'axe des nœuds (largeur totale = `(gauche + droite) × 4,5 + 2 × off`) ; une route à sens unique de n voies s'étend de `-ceil(n/2) × 4,5` à `floor(n/2) × 4,5` (la voie en plus est à gauche).
- **Carrefours** : la réunion des courbes de navigation, chacune tracée sur 4,6 m de large, donne la forme exacte du carrefour et se raccorde sans couture aux routes. Les courbes ne couvrent souvent qu'une partie des voies (une voie « IA » par sens sur les carrefours de voie rapide urbaine) : les **traversées droites** (type 5 avec `a`/`b` non nuls : moins de ~30° de virage entre deux routes de même genre) prolongent les chaussées des routes dans le prefab, en biseau si le nombre de voies ou le terre-plein change. Un nœud sans route (deux prefabs accolés) prend les voies du prefab voisin.
- **Classe d'une courbe** : la plus importante des traversées qui l'utilisent, chaque traversée prenant la moins importante de ses deux routes ; courbes des cours (entreprises, stations, ports, douanes) sans trajet : classe 6 ; courbes qui ne mènent qu'à des nœuds morts : ignorées.

### poi.json

`{ world, generated, kinds: [...], pois: [{ id, k, n, x, z, c, co? }] }` : `k` sorte (`fuel`, `parking`, `toll`, `service`, `garage`, `dealer`, `recruit`, `hotel`, `rest`, `weigh`, `company`, `port`, `train`, `border`, `city`), `n` nom, `c` ville la plus proche, `co` entreprise. Dédoublonné sur une grille de 60 m (les parkings des entreprises sont omis). Liste prévue pour la recherche de destination ; l'appli l'expose par `bmPois()`.

### labels.json

`{ shields: [{ cc, ref, s, x, z }], places: [{ n, full, x, z, size, k }] }` :

- `shields` : panneaux de numéro de route posés par la carte du jeu (`cc` pays, `ref` « A4 », `s` style `motorway`, `e`, `national`, `local`, `other`). Sur une carte de mod (monde autre qu'`europe`), seuls les panneaux du pays majoritaire sont gardés (Paris Suburbs réutilise des panneaux britanniques et belges : M5, E40...) ;
- `places` : villes (`k: "city"`) et arrondissements (`k: "quarter"`, « Paris 20e »). **Pas de noms de rue** : ni le jeu ni le mod Paris Suburbs n'en fournissent.


```json
{ "world": "europe", "cities": [ { "id": "paris", "name": "Paris", "short": "Paris", "kind": "city",
  "country": "france", "countryName": "France", "x": -30427.3, "z": 6866.2, "w": 1500, "h": 1200,
  "pts": [[x, z, rayon], ...] } ] }
```

- `name` : nom traduit (`fr_fr`) ;
- `x`, `z` : position du nom sur la carte du jeu ;
- `w`, `h` : taille de la zone de ville ;
- `pts` : échantillons (centre et quatre points de la zone) pour les annonces « direction X ». C'est le format de `Router.setCities`, le même que `cities-idf.json`.

## depots.json

```json
{ "generated": "...", "source": {...}, "depots": [ { "world": "idf", "company": "lisette", "companyName": "Lisette",
  "city": "vincennes", "cityName": "Vincennes", "x": 1234.5, "z": -678.9 } ] }
```

Les champs sont ceux de `idf-depots.json`, plus `world`. Le serveur s'en sert pour trouver la destination d'une mission (`missionDest`) : d'abord dans les dépôts du monde actif, sinon dans `idf-depots.json`.

## presence.bin

Le fichier est compressé en gzip. Il contient :

- un en-tête JSON de 128 octets complété par des espaces : `{cell:128, x0, z0, w, h}`, où `x0`, `z0` sont des indices de case ;
- un champ de bits `w*h`, un bit par case de 128 m traversée par une route du monde (bit `i = (cz-z0)*w + (cx-x0)`).

## Régénérer

Prérequis (depuis les sources) : .NET SDK 10 et git, sauf si `map-export.exe` autonome est fourni (version publiée : `tools/map-export/`, ou `ROADDECK_MAP_EXPORT`). Sinon, l'outil ts-map est cloné à un commit figé dans `%LOCALAPPDATA%\RoadDeck\tools\ts-map`, et l'export brut va dans `%LOCALAPPDATA%\RoadDeck\mapcache`.

```
cd server
node tools/build-map.js                 # export (≈ 5 s par monde) + assemblage (≈ 7 s)
node tools/build-map.js --no-export     # assemblage seul, depuis l'export déjà fait
node test/map.js                        # vérification
```

Options :

- `--game <dossier du jeu>` : par défaut détecté (journal du jeu, Steam, emplacements courants) ;
- `--mod <fichier .scs>` (répétable, ordre de priorité) : liste manuelle au lieu des mods actifs ; `--no-mods` : jeu seul ;
- `--check` : plan et empreinte en JSON ; `--force` : régénère même si l'empreinte n'a pas changé ; `--out`, `--raw`, `--progress`.

Après une mise à jour du jeu ou d'un mod de carte, le serveur régénère la carte tout seul au démarrage (`server/mapgen.js`).

## Choisir le graphe de routage

- Par défaut, le serveur utilise ce graphe dès que `worlds.json` existe, celui du monde actif (`GRAPH_SRC = local`).
- Pour revenir au graphe d'idf-map.fr (Île-de-France 0.1.6 uniquement), lancer le serveur avec la variable d'environnement `ROADDECK_GRAPH=idfmap`.
- `/api/info` indique `gps.graphSource` et `gps.graphWorld`, ainsi que l'état de la détection (`map`).
- Le fond de carte de l'appli se choisit avec le bouton « couches » (réglage `rd.mapsrc`). Il fait le tour : carte générée, puis tuiles idf-map.fr, puis désactivé.

### Version 2 (06/12/2026)

- **Voies** : l'octet 3 de chaque arête donne le nombre de voies dans le sens de l'arête, au début (4 bits de poids faible) et à la fin (4 bits de poids fort). Route : voies du tronçon ; courbe de prefab : voies du nœud d'entrée et du nœud de sortie (0 : inconnu). Sert au routeur à distinguer la chaussée principale d'une sortie.
- **Altitude** : un `i16` par point après les polylignes, interpolé entre les altitudes des nœuds de la route ou du prefab. Sert à accrocher le camion à la bonne route sous et sur les ponts.
- Compatibilité : un lecteur de version 1 ignore l'octet des voies et les altitudes (placées après les polylignes) ; `rdgraph.js` lit les deux versions.
