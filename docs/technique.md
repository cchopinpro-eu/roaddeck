# RoadDeck : documentation technique

Écran de bord déporté pour Euro Truck Simulator 2, affiché sur un téléphone ou une tablette du réseau local. Ce document décrit le fonctionnement détaillé (pour les contributeurs) ; l'installation pour les joueurs est dans le [README](../README.md).

Voir aussi : [format des données de carte](format-carte.md), [écran GPS en jeu](../mod-screen/README.md), [publication](publication.md).

```
ETS2 ──(plugin DLL, UDP 127.0.0.1:30001, ~20 Hz)──> serveur Node ──(HTTP + WebSocket :8080)──> navigateur
```

## Démarrage rapide (depuis les sources)

1. **Plugin** : `plugin\build.bat`, puis `plugin\install.bat` (jeu fermé) copie `plugin\build\roaddeck_telemetry.dll` dans `<jeu>\bin\win_x64\plugins\` (dossier du jeu détecté, ou en argument).
   Au lancement, ETS2 affiche un avertissement sur les fonctions SDK avancées : acceptez-le.
2. **Serveur** : double-cliquez sur `start.bat` (fenêtre console), ou sur `start-hidden.vbs` (sans fenêtre, journal dans `server\roaddeck.log`). Pour l'arrêter, lancez `stop.bat`. Les deux passent par `server\run.cmd`, qui relance le serveur quand il sort avec le code 75 (nouvelle carte générée).
   Ou bien le lanceur **`RoadDeck.exe`** (`dotnet build launcher -c Release`, puis `launcher\bin\Release\RoadDeck.exe`) : zone de notification, grand QR code, état et installation dans le jeu ; voir [connexion.md](connexion.md).
3. **Téléphone/tablette** : scannez le QR code du lanceur ou de `http://localhost:8080/connect` (adresse IP en HTTP, sans avertissement ; détails dans [connexion.md](connexion.md)). Pour le vrai Wake Lock, ouvrez l'adresse **HTTPS** affichée dans la console (ex. `https://192.168.1.20:8443/`). Au premier accès, le navigateur avertit que la connexion n'est pas privée (certificat créé par RoadDeck) : touchez **Paramètres avancés** puis **Continuer vers le site**. L'adresse `http://192.168.1.20:8080/` marche toujours, mais sans garantie que l'écran reste allumé.
4. **Pare-feu** : si le téléphone ne se connecte pas, faites un clic droit sur `firewall.bat` puis « Exécuter en tant qu'administrateur » (ouvre les ports TCP 8080 et 8443 en réseau privé).

Sans données du jeu depuis 3 s, le serveur passe en **Démo** (trajet simulé sur une boucle de ~27 km de vraies routes de la carte Île-de-France : Vincennes, Rosny, Champigny, Créteil). Dès que le plugin émet, il bascule **En direct** (pastille verte).

## HTTPS (écran toujours allumé)

Chrome sur Android ne garde pas l'écran allumé de façon fiable avec le repli vidéo. Il lui faut le vrai **Wake Lock**, qui n'existe qu'en contexte sécurisé (HTTPS). En plus du HTTP sur le port 8080, le serveur sert donc la même appli en **HTTPS sur le port 8443** : pages, WebSocket (`wss://`), API et carte.
- Le certificat est auto-signé. Il est généré au premier démarrage dans `server/cert/`, pour `localhost` et toutes les adresses IP locales détectées, et régénéré automatiquement si une nouvelle adresse IP apparaît (ou un mois avant son expiration, il vaut 397 jours). Pour forcer une régénération, supprimez `server/cert/`.
- Le navigateur affiche un avertissement au premier accès (« Paramètres avancés → Continuer vers le site »), puis se souvient du choix.
- Sur la page en HTTP, un bandeau en bas propose « Passer en HTTPS pour garder l'écran allumé ». Il se masque avec la croix jusqu'à la fermeture de l'onglet.
- Ports : variable `ROADDECK_HTTPS_PORT` (0 = HTTPS désactivé).

## Anti-veille

L'écran du téléphone reste allumé par défaut. L'icône en forme d'œil, dans la barre de statut, active ou désactive cette fonction. Le choix est mémorisé sur l'appareil.
- **Pastille verte** : actif. En HTTPS ou sur localhost, RoadDeck utilise l'API Wake Lock, ré-acquise au retour sur l'onglet. En `http://IP:8080`, cette API n'existe pas : RoadDeck lit alors en boucle une vidéo muette de 16×16 px, intégrée à `web/keepawake.js` et presque invisible (2 px dans le coin bas droit).
- **Pastille orange** : en attente. Les navigateurs exigent un geste avant de lancer la vidéo, d'où le message discret « Touchez l'écran pour garder l'écran allumé ». N'importe quel toucher suffit.
- **Œil barré** : désactivé.

## Carte complète générée depuis le jeu (par défaut)

Le fond de carte et le graphe du GPS sont générés **localement à partir des fichiers du jeu installé et des mods de carte actifs**. Ces fichiers ne sont que lus, jamais modifiés. La carte couvre toute l'Europe du jeu (DLC installés compris, plus les mods qui l'étendent : ProMods, Road Connection…) et chaque carte autonome active (ex. *Paris Suburbs* : monde `idf`).

- **Sources** (`server/mapsources.js`) : dossier du jeu (réglage, journal du jeu `game.log.txt`, bibliothèques Steam, clé de désinstallation, emplacements courants) ; mods actifs du profil chargé en dernier, lus dans le bloc « [mods] Active N mods » de `game.log.txt` (mods locaux et Workshop, ordre de priorité). Les `profile.sii` sont chiffrés (ScsC) ou binaires (BSII) par défaut : RoadDeck ne les décode pas (des décodeurs existent, comme SII_Decrypt sous MPL-2.0, mais ils embarquent la clé de chiffrement du jeu) ; un `profile.sii` au format texte est lu s'il est plus récent que le journal. Repli : choix manuel sur la page **Carte et mods** (`/carte.html`, `server/data/map-config.json`).
- **Classement** (`map-export --probe`) : carte autonome (`map/<nom>.mbd`), extension de la carte Europe (secteurs `map/europe/`), complément d'une carte autonome, définitions de carte seules (`def/world`, `city`, `country` : ajoutées au monde europe seulement avec une extension), ou sans carte (ignoré). **Limite** : une archive protégée (certaines grandes cartes chiffrent ou masquent la liste de leurs fichiers) est illisible par ts-map : elle est signalée et ignorée. ProMods n'a pas pu être testé.
- **Génération automatique** (`server/mapgen.js`) : au démarrage, `build-map.js --check` compare l'empreinte des sources (archives du jeu et des mods retenus : nom, taille, date ; version de l'outil) à celle de la carte. Carte absente ou empreinte changée : génération en priorité basse, avancement par `GET /api/mapgen` (bandeau dans l'appli, page Carte et mods), puis rechargement à chaud de la carte (`MapData.reload()` : graphe du GPS, dépôts, guidage en cours repris ; l'appli et l'écran en jeu voient la nouvelle version et relisent tuiles et étiquettes). Seule la toute première carte (aucune au démarrage) passe encore par une relance du serveur (code 75, `run.cmd`).
- **Surveillance du jeu** (`server/mapwatch.js`, instance principale) : pendant que le serveur tourne, `game.log.txt` est sondé toutes les 7 s (taille et date seulement ; seuls les octets ajoutés sont lus ; fichier réécrit au lancement du jeu : relu depuis le début). Une liste de mods actifs différente (nouveau profil, mod activé ou désactivé) ou un autre dossier du jeu relance la vérification après 5 s sans nouvel évènement (anti-rebond), jamais pendant une vérification ou une génération (la demande attend la fin). Une génération en échec n'est pas relancée d'office pour la même empreinte. Un choix manuel (`map-config.json` : `mods`, `gameDir`) l'emporte sur la détection. `ROADDECK_MAPGEN=0` la désactive, `=1` la force sur une instance de test. Une carte sans empreinte (générée à la main avant cette version) n'est pas régénérée d'office.

- **Génération manuelle** : `cd server && node tools/build-map.js`, en environ 15 s. Le script utilise `map-export.exe` autonome s'il est livré (version publiée), sinon ts-map (licence MIT, cloné dans `%LOCALAPPDATA%\RoadDeck\tools\ts-map`) compilé avec le .NET SDK 10. Les données produites vont dans `server/data/map/` ; leur format est décrit dans [format-carte.md](format-carte.md).
- **Plusieurs mondes** : `europe` (jeu de base et extensions) et un monde par carte autonome (ex. `idf`). Leurs coordonnées se chevauchent. Le serveur reconnaît le monde du camion d'après ses dernières positions et charge le graphe correspondant. On peut aussi le forcer : `POST /api/map/world` avec `{"world":"idf"|"europe"|"auto"}`.
- **Carte v2** (`web/mapstyle.js`, partagé par l'appli `web/basemap.js` et l'écran de la cabine `server/ingame.js`) : GPS moderne en aplats, sans ombre, halo ni flou.
  - **Thèmes** : nuit (fond #1a1f27, routes gris bleuté) et jour (fond clair, routes blanches bordées de gris, voies rapides bleu pâle, jamais d'orange ni de jaune sous l'itinéraire). Choix automatique selon l'heure du jeu (jour de 6 h 30 à 20 h 30). Le réglage `rd.mapTheme` (`nuit`, `jour`, absent : auto) force un thème dans l'appli ; `bmSetTheme()` le change.
  - **Formes exactes** à partir de 0,62 px/m : chaque chaussée à sa largeur réelle (voies, terre-plein), carrefours = réunion des courbes de navigation des prefabs, chaussées prolongées en biseau dans les traversées droites. En dessous : axes des routes et des traversées, avec une largeur minimale lisible par classe qui varie en continu avec l'échelle. Tous les liserés d'abord, puis les chaussées des moins importantes aux plus importantes : pas de chevauchement ni de trou.
  - **Étiquettes** : villes et arrondissements, numéros de route (`labels.json`), lieux utiles (`poi.json` : stations, parkings, péages, garages, concessions, agences de recrutement, hôtels, relais, entreprises...) en pictogrammes plats. Elles sont droites même en « cap en haut ». Le placement est sans collision, garde en priorité les étiquettes déjà affichées (pas de clignotement) et les fait apparaître en fondu ; jamais coupées au bord.
  - **Sans défaut visuel** : tuiles canvas opaques qui débordent de 2 px sur leurs voisines (aucun joint, même tournées) ; paliers d'échelle d'une demi-octave avec hystérésis ; un nouveau palier (ou thème) n'apparaît qu'une fois toutes ses tuiles prêtes, en fondu enchaîné de 220 ms ; tuiles voisines préparées à l'avance.
  - **Cabine** : même dessin, traduit en commandes RDS1 (aucune nouvelle commande : DLL inchangée). Les tailles minimales sont multipliées par environ 3 (écran petit, vu de loin). Étiquettes limitées à la zone sûre, hors bandeau, pastille et camion. Scène de 5 à 20 ko (contre 3 à 28 ko avant).
  - Repli automatique sur les tuiles RDT1 (`tiles/`) si une carte d'avant la v2 est installée.
- **Bouton « couches »** : il fait le tour carte générée → tuiles idf-map.fr (repli) → aucun fond. Le choix est gardé dans le réglage `rd.mapsrc`.
- **GPS** : itinéraires et destinations de mission (`data/map/depots.json`) partout sur la carte. Avec `ROADDECK_GRAPH=idfmap`, le serveur reprend l'ancien graphe d'idf-map.fr (Île-de-France 0.1.6 uniquement).

## Carte Île-de-France (idf-map.fr, repli)

Quand le camion se trouve dans la zone du mod **« Île-de-France Map »** ([idf-map.fr](https://idf-map.fr/)), la vue Navigation et la vignette de l'accueil affichent ses tuiles. Sur le dessin du site, cette zone correspond à x de −13 600 à 23 300 et z de −5 500 à 7 900 en coordonnées monde, avec une marge d'environ 1 km. Hors de cette zone, l'affichage revient automatiquement à la trace seule sur un quadrillage.
- Leaflet 1.9.4 est embarqué dans `web/vendor/leaflet/` (aucun CDN). Leaflet ne fait que placer les tuiles. La vue (suivi, zoom, déplacement au doigt, « Nord en haut » ou « Cap en haut ») reste gérée par RoadDeck, et la trace et le marqueur orienté sont dessinés par-dessus.
- Le serveur sert de proxy avec cache disque : `/idfmap/versions.json` (rafraîchi toutes les 6 h), `/idfmap/<version>/TileMapInfo.json` et `/idfmap/<version>/Tiles/z/x/y.png`. Le cache est conservé dans `server/cache/idfmap/` : chaque tuile n'est demandée qu'une fois à idf-map.fr, avec un User-Agent générique et 6 requêtes au maximum en parallèle. Si le proxy échoue, l'appli charge les tuiles directement depuis idf-map.fr. Pour vider le cache, supprimez `server/cache/`.
- La version la plus récente est détectée automatiquement. Calibration : `px = (x − x1)/(x2 − x1) × 65 536`, `py = (z − y1)/(y2 − y1) × 65 536` au zoom 8. Elle a été vérifiée avec les arrêts de bus du mod, qui tombent bien sur les routes.
- Le bouton « couches » (sous Recentrer) coupe le fond de carte, par exemple si vous roulez sur la carte de base et que vos coordonnées tombent dans la zone par coïncidence. Ce choix est mémorisé.
- Carte : Île-de-France Map (idf-map.fr), attribution affichée. `server/demo-route-idf.json` est un tracé extrait du graphe routier public du site, utilisé uniquement par la démo.

## GPS : itinéraire et guidage

La vue Navigation fait office de GPS dans la zone Île-de-France Map. Le SDK du jeu ne transmet pas l'itinéraire de son GPS : RoadDeck calcule donc le sien sur le **graphe routier public d'idf-map.fr** (`map_files/nav_graph.json`, 12 562 nœuds, 21 029 arêtes). Le serveur le télécharge une fois, le met en cache dans `server/cache/idfmap/nav_graph.json` (rafraîchi au plus une fois par semaine) et le charge au démarrage, en 0,1 à 0,2 s.

**Utilisation**
1. **Choisir une destination**, au choix :
   - un **appui long** sur la carte, puis « Aller ici » ;
   - le bouton orange (en haut des boutons de la carte), puis « Choisir sur la carte » : déplacez la carte sous le viseur et touchez « Aller ici » ;
   - un **favori** : dans le même panneau, après avoir enregistré un point avec l'étoile. Les favoris sont mémorisés sur l'appareil.
2. **Guidage** :
   - l'itinéraire est tracé en orange, et la partie déjà parcourue s'estompe ;
   - un bandeau en haut affiche la flèche de la prochaine manœuvre, la distance qui la sépare du camion, la consigne et, en petit, la manœuvre suivante si elle est proche. Si la prochaine manœuvre est à plus de 2 km, il affiche « Suivez la route » avec la distance, et la manœuvre à venir en petit (« Puis légèrement à droite · Saint-Maurice ») ;
   - les cartes de droite affichent la distance restante, le temps restant (en temps de jeu, avec l'équivalent réel) et l'heure d'arrivée estimée ;
   - la carte passe en « Cap en haut ». Le zoom choisi est conservé ; l'interrupteur « Zoom automatique » du panneau (désactivé par défaut) fait zoomer la carte à l'approche des carrefours ;
   - la vignette Navigation de l'accueil affiche aussi la prochaine manœuvre.
3. **Recalcul** : si le camion s'écarte de plus de 45 m de l'itinéraire pendant plus de 3,5 s, le serveur recalcule l'itinéraire depuis la position actuelle (au plus une fois toutes les 6 s).
   - **Suivi sous et sur les ponts** : la position du camion est rapprochée de l'itinéraire en tenant compte de son altitude (au-delà de 3 m d'écart, le point est pénalisé), et un bond de plus de 80 m en avant sur l'itinéraire est pénalisé. Une bretelle en boucle qui passe sur un pont au-dessus de la route d'où elle vient ne fait donc plus sauter les manœuvres. Si aucun point de l'itinéraire n'est à moins de 4 m de l'altitude reçue (camion de démo), l'altitude est ignorée.
   - **Arrivée** : seulement dans les 600 derniers mètres de l'itinéraire, à moins de 15 m de la destination (un itinéraire qui repasse près de la destination ne s'arrête plus en route).
4. **Arrêter** : bouton orange, puis « Arrêter le guidage ». Le guidage s'arrête aussi tout seul 20 s après l'arrivée.
   - **Relance du serveur** : la destination active est mémorisée dans `server/data/nav-active.json` (`nav-active-<port>.json` pour une instance de test). Au redémarrage, le guidage reprend tout seul dès que le jeu émet, sur le même monde. Le fichier est effacé quand on arrête le guidage ou à l'arrivée. Les trajets de démo ne sont pas mémorisés.
5. **Voix** : les annonces sont en français :
   - une annonce anticipée, avec la direction, environ 16 s avant la manœuvre (250 m en ville, ~400 m à 90 km/h) : « Dans 300 mètres, prenez légèrement à droite, direction Rosny-sous-Bois », suivie si besoin de la voie à prendre (« Restez sur la voie de droite. ») ;
   - la consigne au moment de la manœuvre, suivie de « puis… » si la suivante est à moins de 150 m. À moins de 60 m, les deux manœuvres sont fusionnées et la seconde n'est plus annoncée. Si la suivante est à plus de 2 km : « Tournez à gauche, puis continuez sur 3 kilomètres. » ;
   - les distances sont arrondies comme sur un GPS : 10 m sous 100 m, 50 m sous 500 m, 100 m sous 1 km, puis le demi-kilomètre (« 1,5 kilomètre », « 2 kilomètres ») et le kilomètre au-delà de 10 km ;
   - formulations : ordinaux en toutes lettres à la voix (« Au rond-point, prenez la deuxième sortie », « … la troisième sortie pour faire demi-tour » quand la dernière sortie ramène en arrière), en chiffres dans le bandeau (« Rond-point, 2e sortie ») ; « Serrez à gauche / à droite » entre deux branches proches ; « Prenez la sortie à droite » (bandeau « Sortie à droite ») en quittant une autoroute ou une voie rapide ; « Prenez la deuxième à droite » quand une ou deux rues praticables du même côté précèdent la rue à prendre dans les 200 m (calculé au moment de parler, d'après les rues encore devant le camion ; sinon « Tournez à droite ») ;
   - une manœuvre n'est jamais annoncée deux fois, même après un recalcul ;
   - le bandeau affiche la consigne courte (« Légèrement à droite ») et, en dessous, « Direction … » ;
   - « Recalcul de l'itinéraire » et « Vous êtes arrivé à destination ».

   Le panneau donne un interrupteur, un volume, un menu **Voix** (mémorisés sur l'appareil) et un bouton « Tester ». Le premier toucher sur l'écran débloque le son, comme pour l'anti-veille.
   - **Voix sur le PC (en jeu)**, activée par défaut : quand le jeu envoie des données (En direct) et qu'un guidage est actif, le serveur suit lui-même la progression et lit les annonces sur les haut-parleurs du PC, **sans aucune page ouverte**. Mêmes annonces que l'appli : la logique est commune, dans `web/announcer.js` (seuils, textes, recalcul, arrivée), utilisée par l'appli et par `server/pcvoice.js`. Synthèse Piper (Voix RoadDeck), lecture par `System.Media.SoundPlayer` dans un PowerShell caché, lancé au premier besoin et fermé après 5 min sans annonce ; une file d'attente évite tout chevauchement. Jamais en Démo.
     - **Réglages** (panneau Navigation, section « Annonces vocales ») : interrupteur « Voix sur le PC (en jeu) », volume et « Tester sur le PC ». Enregistrés dans `server/data/settings.json` (`pcVoice`, `pcVoiceVol` de 0 à 100, 90 par défaut) et partagés par tous les appareils. API : `GET /api/pcvoice`, `POST /api/pcvoice {on?, volume?, test?}`.
     - **Pas de doublon** : quand la voix PC est active et que le jeu est en direct, une page ouverte sur le PC même (localhost ou l'IP du PC, reconnue par le serveur) se tait ; la tablette ou le téléphone aussi, sauf si l'on coche « Voix aussi sur cet appareil » (mémorisé sur l'appareil). Le bouton « Tester » parle toujours.
     - Une instance de test (autre port que 8080) ne parle pas sur le PC, sauf `ROADDECK_PCVOICE=1` (`ROADDECK_PCVOICE=0` coupe aussi l'instance principale).
   - **Voix RoadDeck** (par défaut si elle est installée) : synthèse sur le PC avec [Piper](https://github.com/rhasspy/piper) (TTS neuronal local, MIT), donc la même voix sur tous les appareils. Installation hors du projet, dans `%LOCALAPPDATA%\RoadDeck\piper` : `powershell -ExecutionPolicy Bypass -File server\tools\install-piper.ps1` (Piper + toutes les voix françaises officielles de `rhasspy/piper-voices` v1.0.0 avec leur MODEL_CARD), puis redémarrer le serveur.
     - **Choix de la voix** : page `voix.html` (lien « Écouter les voix » dans le panneau). Elle permet d'écouter chaque voix et chaque locuteur, puis « Choisir » enregistre la voix dans `server/data/settings.json` (`ttsVoice`) pour tous les appareils. Piper est relancé à chaud avec le nouveau modèle, les consignes courantes sont pré-générées, et les appareils sont prévenus par WebSocket (`{t:'voice'}`).
     - **Voix** (licences tirées des MODEL_CARD) : siwis medium/low (CC-BY 4.0), tom medium (AGPLv3), upmc medium jessica/pierre (CC-BY-SA 4.0), gilles low (CC0), mls medium 125 locuteurs (CC-BY 4.0), mls_1840 low (CC BY 4.0).
     - **Diction GPS** : `length_scale` 1,1, `noise_scale` ≤ 0,5, `noise_w` ≤ 0,6 et 0,3 s de silence entre phrases.
     - **Performances** : un processus Piper par modèle, pour la voix active et pour l'écoute (fermé après 1 min sans usage). Comptez ~0,4 s de chargement, puis 50 à 150 ms par phrase nouvelle (jusqu'à ~280 ms pour tom), et ~1 ms depuis le cache.
     - **Cache** : un dossier par voix dans `server/cache/tts/<voix>/`.
     - **Échantillons et latences** : `cd server && node tools/voice-samples.js [--force]` (résultat dans `cache/tts/samples.json`).
     - **Endpoints** : `GET /api/tts?text=…[&v=voix]` (WAV), `GET /api/voices` et `POST /api/voices {voice}`. Si Piper est absent ou ne répond pas, l'appli bascule sur la voix du navigateur.
   - **Voix du navigateur** (`speechSynthesis`, à choisir par appareil dans le menu Voix) : « Meilleure voix de cet appareil » choisit automatiquement, dans l'ordre, une voix « Natural » fr-FR (Edge : Denise, Henri, Vivienne…), « Google français » (Chrome), une voix « Online », puis les autres voix fr-FR. Le menu liste aussi toutes les voix françaises disponibles.
6. **Missions** : le jeu ne transmet que le nom de la ville et celui de la société de destination, sans coordonnées. RoadDeck les retrouve automatiquement :
   - **Dépôts du mod** : `server/tools/extract-depots.py` lit en lecture seule l'archive du mod Paris Suburbs (`.scs`, un zip) et écrit `server/data/idf-depots.json` (155 dépôts : ville, société, position). À relancer après une mise à jour du mod : `cd server` puis `python -I tools/extract-depots.py` (chemin du mod en argument s'il n'est pas trouvé). Le nom envoyé par le jeu est comparé sans accents ni casse ; si une société a plusieurs dépôts dans la ville, le plus proche du camion est choisi. Le guidage démarre alors tout seul (« Destination de la mission : … »).
   - **Association mémorisée** : prioritaire sur le dépôt du mod. Si la mission est introuvable (autre mod, nom différent), la vue Navigation propose « Placer sur la carte ».
   - Le point placé ou corrigé est mémorisé côté serveur dans `server/data/missions.json`.
   - Les fois suivantes, le guidage démarre automatiquement pour cette destination, une fois par mission. Si vous l'arrêtez, il ne redémarre pas.
   - « Corriger », dans le panneau, permet de replacer la destination.

**Calcul**
- **Index spatial** : grille de 64 m pour accrocher rapidement le camion et la destination à la route.
- **Accroche du camion** : distance à la route, pénalisée par l'écart de cap pour éviter la voie d'en face, et par l'écart d'altitude (au-delà de 3 m) avec la carte générée : sous un pont, le camion reste accroché à la route du dessous.
- **Accroche de la destination** : point de route le plus proche, dans les deux sens.
- **A\*** : il parcourt les arêtes, pas les nœuds, ce qui permet de pénaliser les virages. Le coût est le temps estimé et l'heuristique la distance à vol d'oiseau. Les sens uniques sont respectés, car chaque arête est orientée et les routes à double sens ont leur arête inverse.
  - **Vitesse** : dans le graphe, la limite vaut presque toujours 90, qui est la valeur par défaut. Elle est donc estimée d'après le tronçon de route entre deux carrefours : de 40 km/h (tronçon court) à 85 km/h (tronçon long et rectiligne), un peu plus pour une chaussée séparée, moins si le tronçon est sinueux. Les vraies limites inférieures à 90 sont respectées. Dans les carrefours : 35 km/h, 70 km/h dans un échangeur, 25 km/h dans un rond-point. Un pont, un écoduc ou un raccord de voies (prefab « passage » à deux nœuds de la carte générée) se traverse comme la route : même vitesse, aucune pénalité. Toutes ces vitesses sont multipliées par 0,88.
  - **Pénalités** :
    - virage : 0,04 s par degré ;
    - tourner à gauche : +3 s ;
    - virage serré : +8 s ;
    - carrefour traversé : +2 s ;
    - demi-tour dans un carrefour : +90 s, même s'il est réparti sur plusieurs courbes ;
    - demi-tour en pleine route : +600 s ;
    - demi-tour sur une autoroute ou une voie rapide, par-dessus le terre-plein d'un pont ou d'un raccord, ou en repartant en sens inverse dans un carrefour à chaussées séparées : +3600 s (en pratique interdit ; un vrai demi-tour passe par un échangeur).
  - **Prefabs non routiers** (dépôts, parkings, stations-service…) : interdits, sauf au départ et à l'arrivée.
  - **Recalcul** : l'itinéraire précédent est favorisé (coût × 0,85), ce qui évite d'osciller entre deux variantes.
  - **Départ sans cap** : les deux sens d'une route à double sens sont essayés.
  - Ordre de grandeur : 34 km en 4 à 11 ms, et la traversée complète de la carte (40 km) en ~2 ms.
- **Arêtes « hidden »** : ce sont les courbes internes des carrefours. Sans elles, le graphe n'est presque plus connexe (21 nœuds atteignables sur 12 562) : elles sont donc utilisées. Dans les carrefours « en étoile », la trace est lissée par une courbe de Bézier entre l'entrée et la sortie.
- **Manœuvres** : un carrefour regroupe les prefabs traversés à la suite, séparés de moins de 30 m de route, tant que l'ensemble reste compact (120 m au plus). Les ponts, écoducs et raccords de voies (« passages ») ne sont pas des carrefours. Seuls les vrais choix sont annoncés.
  - **Sorties** : seules comptent celles qu'on peut emprunter depuis l'entrée, ce qui exclut les sens uniques entrants, les impasses de moins de 100 m (y compris un bras de prefab qui ne mène à aucune route), les dépôts, parkings et voies « no_vehicles ». Plusieurs voies vers la même route forment une seule branche. La direction d'une branche est mesurée sur ses 45 premiers mètres. Une rue qui repart vers l'arrière (plus de 120°) n'est pas un choix pour une route qui continue à moins de 45°.
  - **Continuation naturelle** (non annoncée) : la branche la plus alignée, à moins de 20° de la direction d'arrivée, quand aucune autre branche n'est à moins de 25° d'elle. Elle n'est pas annoncée non plus dans deux cas :
    - elle prolonge la même route (même revêtement) ;
    - elle part presque tout droit pendant que l'autre branche s'écarte, comme une autoroute qui continue après une sortie.
  - **Autoroute et voie rapide** (carte générée, qui connaît le nombre de voies) : la chaussée principale (plus de voies que les autres branches, ou seule branche rapide face à des bretelles) n'est jamais annoncée jusqu'à 30° ; une branche qui en a moins (sortie) est toujours annoncée, même quand elle part tout droit et que l'autoroute tourne. Un carrefour sans vrai choix n'y est annoncé qu'à partir de 100°.
  - **Carrefours rapprochés en baïonnette** (à droite puis à gauche à moins de 30 m) : chacun est annoncé (« Tournez à droite, puis tournez à gauche ») au lieu d'un « tout droit » global.
  - **Carrefour sans vrai choix** (une seule sortie praticable) : annoncé quand même s'il fait tourner d'au moins 45° (100° si ses autres bras ne mènent à aucune route : vu du volant, c'est un virage ; jamais dans un raccord de voies « joint »), cap mesuré sur 50 m avant l'entrée et 50 m après la sortie, et aussi sur 15 m de part et d'autre (le virage doit avoir lieu dans le carrefour, pas dans la courbe d'une bretelle en boucle). Une épingle est annoncée « franchement à gauche/droite », jamais « demi-tour ». Les courbes de route hors carrefour ne sont jamais annoncées.
  - **Sinon, selon l'angle** entre l'entrée et la sortie du carrefour : légèrement (20 à 50°), tournez (50 à 115°), franchement (115 à 160°), ou demi-tour. Sous 20°, deux branches proches donnent « Serrez à gauche/droite ».
  - **Rond-point** : toujours annoncé « au rond-point, prenez la N-ième sortie », même s'il n'offre qu'une autre sortie praticable (jamais « tournez à gauche » sur un rond-point). Sorties comptées dans le sens de rotation mesuré sur le trajet (conduite à droite d'office sur le graphe d'idf-map.fr), sur les bras visibles (une route en part, même une impasse ou l'entrée d'un dépôt ; pas un bras de prefab sans route) ; ressortir par la branche d'arrivée = dernière sortie. Sur la carte générée, c'est la nature du prefab fixée par `build-map.js` qui décide : titre (`round_temp`, `…_round_…`, `roundabout`, hors fourches et échangeurs) ou forme de ses trajets ; au chargement, `router.js` vérifie en plus la forme des prefabs non titrés avec `server/roundshape.js` (un îlot central d'au moins 5 m de rayon entouré d'un anneau à sens unique), ce qui écarte les faux ronds-points comme `un_idf/inv_idf_00006` (îlot de 3,7 m) sans regénérer la carte. Sur le graphe d'idf-map.fr, qui n'a pas ces natures, la forme de la trajectoire sert encore, mais jamais sur autoroute ou voie rapide.
  - **Giratoires en tronçons** (anneau de routes à sens unique et de petits carrefours) : reconnus au chargement s'ils sont bien ronds, ou s'il s'agit d'un mini-giratoire de carrefours invisibles (polygone de moins de 30 m de rayon) ou d'un giratoire ovale tourné dans le sens de la conduite à droite, sans coin franc et droit sur moins de la moitié de son tour ; un pâté de maisons à sens unique (coins, côtés droits) n'en est pas un.
  - **Voies conseillées** (`lanes`, estimation) : voir plus bas, « Champs d'une manœuvre ».
  - **Audit complet** : `node tools/audit-idf.js [--world idf|europe|all] [--detail N] [--phrases] [--json f.json]` balaie tous les passages de carrefour de la carte (arrivée par chaque route, sortie par chaque branche) et des milliers de trajets aléatoires (dépôts, villes, lieux VTC), puis compte par catégorie les incohérences avec des exemples géolocalisés : rond-point annoncé sans rond-point réel ou mauvais numéro de sortie, rond-point ou giratoire réel annoncé « tournez », anneau circulaire non reconnu, demi-tour fantôme, « tournez » sur une courbe continue, annonce sans autre rue praticable ou dans un raccord, « serrez » sans vraie branche, doublons, vrai virage non annoncé, « n-ième rue » faux, ordinal en chiffres dans la voix. `--at x,z[,rayon]` détaille chaque passage d'un carrefour, `AUDIT_TRACE=x,z` la décision du routeur pour une annonce fautive. Résultats : [audit-guidage.md](audit-guidage.md).
  - **Diagnostic** : `node tools/diag-maneuvers.js` balaie des centaines de trajets d'autoroute dans les deux mondes et compte les fausses annonces (rond-point, demi-tour, virage, « restez à » sur la chaussée principale) et les vraies manœuvres manquées (sorties, bifurcations, ronds-points) ; `node tools/diag-accroche.js` vérifie l'accroche aux croisements à deux niveaux et le suivi des bretelles en boucle. `--router` et `--guidance` permettent de comparer avec une autre version.
  - **Direction** : la prochaine ville traversée dans les 8 km qui suivent la manœuvre, sinon la ville de destination.
  - **Champs d'une manœuvre** (message `route` du WebSocket et `POST /api/route`, liste `maneuvers`) : `s` (abscisse en m le long de l'itinéraire), `x`, `z`, `angle`, `type` (`left`, `right`, `slight-*`, `sharp-*`, `keep-*`, `uturn`, `roundabout`, `arrive`), `text` (voix, ordinaux en lettres), `short` (bandeau), `dir` (direction), et selon le cas :
    - `exit`, `exits` : rond-point ou giratoire, numéro de la sortie prise et nombre de sorties comptées ;
    - `ramp: true` : sortie d'une autoroute ou d'une voie rapide (« Prenez la sortie à droite ») ;
    - `side` : abscisses (m) des carrefours qui précèdent la manœuvre dans les 200 m et ont une rue praticable du même côté (pour « prenez la deuxième à droite », calculé par `web/announcer.js`) ; `nth` : rang de la rue au départ (2 ou 3) ;
    - `lanes` : voies conseillées à l'approche, `{ n, use, src }` : `n` voies d'arrivée (2 à 8, d'après le nombre de voies de la route ou de l'entrée du prefab), `use` tableau de `n` booléens de la voie la plus à gauche à la plus à droite (`true` = voie qui mène à la branche prise), `src: 'estimation'`. Le graphe ne contient pas les flèches au sol : les voies d'arrivée sont réparties de gauche à droite entre les branches rangées par angle, chacune selon son nombre de voies (une si inconnu) ; s'il y a plus de voies d'arrivée que de voies au départ, le surplus va à la branche la plus droite (tout droit) ; s'il y en a moins, les voies à la frontière sont partagées. Absent si l'entrée a moins de 2 voies ou un nombre inconnu (graphe d'idf-map.fr). La voix dit « Restez sur la voie de droite. » (ou « les deux voies de gauche », « la voie du milieu ») seulement si toutes les voies ne conviennent pas. Destiné aussi à l'affichage de flèches de voies. `ang` : cap (°, positif à droite) de la branche desservie par chaque voie (flèches du pack « GPS de pro »).
    - Un point appartient à la ville dont une zone est la plus proche, à moins de 1,2 km. Tous les arrondissements comptent pour « Paris ».
    - Les positions viennent de `server/data/cities-idf.json`, extrait du mod en lecture seule par `cd server` puis `python -I tools/extract-cities.py` (éléments « city » des secteurs `.base`).
    - S'il existe, `server/data/map/cities.json` est prioritaire.
- **Vérification** : les itinéraires ont été superposés aux tuiles et le sens des virages contrôlé (z est orienté vers le sud : un produit vectoriel positif correspond à un virage à droite).

**API** (JSON) :
- `GET /api/nav` : itinéraire et guidage en cours ;
- `POST /api/route` `{to:{x,z}, from?:{x,z,hd}}` : itinéraire seul (polyligne, longueur, temps, manœuvres, temps de calcul) ;
- `POST /api/nav/start` `{to:{x,z}, name}` et `POST /api/nav/stop` ;
- `GET /api/nav/missions` et `POST /api/nav/mission` `{city, company, x, z}` (ou `remove: true`) ;
- `GET /api/nav/depots` : dépôts extraits du mod ;
- `GET /api/nav/places` : dépôts, stations et péages tirés des titres de prefabs.

**Pack « GPS de pro »** (`server/gpspro.js`, `web/gpspro.js`, activé par défaut, coupable dans Packs) :
- **Flèches de voies** sous la manœuvre (appli et écran GPS en jeu), à partir de `lanes` : au moins 2 voies, au moins une à éviter, à moins de 1,5 km.
- **Numéros de route** (`server/roadnames.js`) : le graphe n'a aucun nom de rue ; les seuls numéros sont les panneaux de la carte du jeu (`labels.json`, champ `shields` ; idf : 22 panneaux d'autoroute A2, A3, A4, A25, A104), accrochés aux chaussées proches puis propagés le long de la même route tant que la suite est sans ambiguïté (8 km au plus). Sans panneau : seulement le type de route. Message `route` : `gp.roads` `[{s0, s1, ref, cls, city}]` et `gp.man` `[{from, to}]` (route d'avant et d'après chaque manœuvre).
- **Cartouche de direction** aux sorties et entrées d'autoroute ou de voie rapide : bleu (vers une autoroute), vert (voie rapide, route principale), blanc (route locale), numéro de la route d'après et direction.
- **Recherche** `GET /api/gpspro/search?q=` (`server/search.js`) : villes, quartiers, dépôts, lieux utiles et numéros de route, sans accents ni casse, une ou deux fautes de frappe tolérées.
- **Favoris et récents** `GET/POST /api/gpspro/favoris` (`server/favoris.js`, fichier `data/favoris.json`, ou `ROADDECK_FAVORIS_FILE`) : Maison et Dépôt (un par monde), étoiles, 12 destinations récentes ; partagés entre appareils (message `{t:'gpspro', favoris}`).
- **Recalcul plus rapide** (`guidance.quickOff`) : en plus de l'écart de 45 m (attendu 2 s au lieu de 3,5 s), recalcul dès que le camion s'écarte de 20 m (30 m à moins de 70 m d'une manœuvre) de plus en plus ou avec un cap différent de 25°, sur 1 s et 4 positions, sans être près des 250 m d'itinéraire qui précèdent. `node test/recalc.js` : 160 sorties réelles d'idf, délai médian 11,2 s -> 5,4 s, 90e centile 26,1 s -> 17,5 s ; aucun faux recalcul sur 930 km suivis décalés de 0 à 7 m.

**Démo** : sans le jeu, le camion de démonstration roule sur un itinéraire calculé vers un point de route tiré au hasard (2 à 5 km à vol d'oiseau). Arrivé, il repart vers un autre point. Si vous choisissez une destination en mode Démo, il la suit. Les trajets de démonstration ne sont pas annoncés à voix haute (le bouton « Tester » marche toujours).

## RoadDeck VTC (mode chauffeur)

Courses de clients (demande, prise en charge et dépose à l'arrêt avec les feux de détresse, tarif, note, pourboire, défis, historique), page **VTC** de l'appli, annonces sur le PC, surimpression de l'écran GPS de la cabine et scène « téléphone » (`/ingame/phone.txt`) : voir [vtc.md](vtc.md), avec le contrat de l'API et le simulateur sans le jeu (`server/tools/vtc-sim.js`).

## Overlay dans le jeu (PC) : affichage tête haute et GPS

`overlay/` est une petite appli Electron qui affiche **par-dessus ETS2**, sur le PC :
- un **HUD** en bas du pare-brise (`web/hud.html`) : vitesse en gros chiffres lumineux, panneau de limitation quand la limite est connue, prochaine manœuvre (flèche + distance) si un guidage RoadDeck est actif. En dépassement, les chiffres passent à l'orange (+3 à +8 km/h), puis au rouge, et le panneau clignote ;
- le **GPS RoadDeck** (vue Navigation en mode compact `/?embed=nav` : carte + bandeau de manœuvre, coins arrondis, légère transparence), à placer sur l'écran GPS du camion.

Ce sont de simples fenêtres Windows transparentes, toujours au premier plan, qui laissent passer les clics : **aucune injection**, aucun hook DirectX, rien ne touche au processus ni aux fichiers du jeu.

**Lancer** : serveur démarré, puis `overlay\start-overlay.bat` (la première fois, il installe Electron, ~100 Mo). Ou `start.bat overlay`, ou `set AVEC_OVERLAY=1` en tête de `start.bat`. Pour l'arrêter : menu de l'icône, « Quitter », ou `overlay\stop-overlay.bat`.

**Réglage du jeu obligatoire** : Options → Graphismes → mode d'affichage **« Plein écran fenêtré »** (sans bordure), pas « Plein écran ». Une fenêtre ne peut pas s'afficher au-dessus d'un jeu DirectX en plein écran exclusif.

**Raccourcis** (globaux, utilisables en jeu ; touches libres dans les contrôles par défaut d'ETS2, où F9 n'est pris qu'avec Ctrl) :
- **F8** : afficher/masquer le GPS ;
- **Maj+F8** : afficher/masquer le HUD ;
- **F9** : mode édition. Les fenêtres deviennent cliquables, avec un cadre orange. On les déplace en glissant leur barre et on les redimensionne avec le coin en bas à droite. Dans le GPS, la carte s'utilise alors à la souris : zoom à la molette, boutons, choix de destination. F9 à nouveau verrouille la position et revient au mode « clics traversants ».

Positions et tailles sont mémorisées dans `overlay/fenetres.json`, en fractions de l'écran, donc indépendantes de la résolution et du DPI.

**Icône dans la zone de notification** : afficher/masquer HUD et GPS, mode édition, opacité du GPS et du HUD, choix de l'**écran du jeu** (plusieurs écrans ; par défaut l'écran principal), positions par défaut, ouverture du fichier de réglages, rechargement, quitter.

**Réglages** (`overlay/config.json`, créé au premier lancement ; puis « Recharger les réglages » dans le menu) :
- `serveur` (`http://localhost:8080`) ;
- `raccourcis` (`{"gps":"F8","hud":"Shift+F8","edition":"F9"}`, syntaxe des accélérateurs Electron : `Ctrl+Alt+G`, `F7`…) ;
- `ecran` (`"principal"` ou numéro) ;
- `afficherEnDemo` (false : rien ne s'affiche tant que le jeu n'envoie pas de données) ;
- `masquerEnPause` (true : masqué quand le jeu est en pause ou dans le menu) ;
- `voixGps` (false : pas d'annonces vocales depuis l'overlay, pour éviter les doublons avec le téléphone) ;
- `opaciteGps`, `opaciteHud`.

Variables pour les tests : `ROADDECK_OVERLAY_URL`, `ROADDECK_OVERLAY_DEMO=1`, `ROADDECK_OVERLAY_CONFIG`, `ROADDECK_OVERLAY_STATE`, `ROADDECK_OVERLAY_EDIT=1`. Un second lancement de l'overlay bascule le mode édition.

**Limites** :
- l'overlay est **fixe à l'écran** : il ne suit pas les mouvements de tête en vue cabine, ni les changements de caméra. Le GPS est calé sur l'écran du camion pour la position de tête habituelle ; F8 le masque en vue extérieure ;
- s'il le faut, masquez l'écran GPS du camion ou le GPS du jeu (route advisor) pour éviter les doublons ;
- quand on bascule vers le bureau (Alt+Tab) pendant une partie, l'overlay reste visible : F8 ou Maj+F8 pour le masquer ;
- pas d'affichage en plein écran exclusif, ni en VR.

Captures : `docs/img/overlay.png` (à fournir).

## Démarrage avec le jeu

Le plugin de télémétrie lance RoadDeck quand le jeu le charge (`plugin/autolaunch.h`, appelé à la fin de `scs_telemetry_init`) :

- **jamais sur le thread du jeu** : un thread à part (`CreateThread`, avec une référence sur la DLL relâchée par `FreeLibraryAndExitThread`, donc sans risque si le jeu décharge le plugin pendant ce temps) ; toutes les erreurs sont avalées. Le résultat est écrit dans `%LOCALAPPDATA%\RoadDeck\autolaunch.log` et recopié dans le journal du jeu à la fin de frame suivante (le log du SDK n'est appelé que depuis le thread du jeu) ;
- **réglages** dans `HKCU\Software\RoadDeck` : `LaunchCommand` (ligne de commande, ex. `"<dossier>\RoadDeck.exe" --tray`), `LaunchWithGame` (`0` = désactivé, absent = activé), `Port` (8080). Ils sont écrits par `packaging/install.ps1` (option `-SansLancementAuto`), par le lanceur `RoadDeck.exe` à chaque démarrage de l'instance principale (suit un déplacement du dossier) et par sa case *Démarrer avec le jeu*, ou par `plugin\install.bat` depuis les sources (`start-hidden.vbs`, seulement si aucune commande n'est enregistrée). Aucun chemin n'est codé dans la DLL. Variables d'environnement du jeu, prioritaires : `ROADDECK_AUTOLAUNCH=0`, `ROADDECK_AUTOLAUNCH_CMD`, `ROADDECK_AUTOLAUNCH_PORT` ;
- **jamais deux instances** : rien n'est lancé si le verrou du lanceur (`Local\RoadDeck.Launcher.<port>`, `launcher/Program.cs`) existe, même serveur arrêté par l'utilisateur, ni si `127.0.0.1:<port>` accepte une connexion (délai 400 ms, serveur lancé par `start.bat`...) ; un verrou propre au plugin (`Local\RoadDeck.AutoLaunch.<port>`, gardé jusqu'à la fin du jeu) limite à une tentative par session du jeu (`sdk reload`, deux jeux SCS ouverts) ; enfin `RoadDeck.exe` est lui-même à instance unique ;
- **lancement** : `CreateProcessW` sans console (`CREATE_NO_WINDOW`), nouveau groupe de processus, hors du job du jeu quand c'est permis (`CREATE_BREAKAWAY_FROM_JOB`, sinon sans) ; RoadDeck continue de tourner après la fermeture du jeu.

Pourquoi lancer le lanceur et pas Node directement : `RoadDeck.exe --tray` garde l'instance unique, la relance après une nouvelle carte (code 75), le journal et l'icône près de l'horloge pour l'arrêter.

Test : `plugin\test\autolaunch_test.bat` (décision, lecture de la commande, puis séquence réelle avec un port occupé, un faux verrou de lanceur et une commande témoin ; le registre n'est pas touché). Le faux jeu `plugin/test/fake_game.cpp` coupe le lancement (`ROADDECK_AUTOLAUNCH=0`) sauf si la variable est déjà définie.

## Mises à jour

`server/updates.js` compare la version locale (`server/package.json`, la même que l'étiquette `vX.Y.Z` des releases) à la dernière version publiée sur GitHub (`cchopinpro-eu/roaddeck`, API publique sans jeton, lecture seule) :

- au démarrage (5 s après), puis au plus une fois toutes les 6 h (chaque tentative, réussie ou non, compte) ; résultat en cache dans `data/update-check.json`, un redémarrage ne refait pas la requête ; erreurs réseau et limites de l'API silencieuses (dernier résultat gardé) ;
- version publiée : dernière release (`/releases/latest`, ni brouillon ni préversion), sinon plus haute étiquette `vX.Y.Z` (`/tags`), sinon commits de `main` absents du commit local (`/compare/<commit>...main`, commit lu dans `VERSION.txt` du paquet ou dans `.git`) ; rien sinon ;
- `GET /api/update` : état (`current`, `latest`, `available`, `url`, `setup`, `install`, `source`, `checkedAt`...), aussi dans `/api/info` (`update`) ; `POST /api/update {enabled}` (réglage `updateCheck` de `data/settings.json`, tous les appareils), `{action:"check"}` (PC seulement, au plus une fois par minute) ;
- `web/update-banner.js` : bandeau « Mise à jour x.y.z disponible » (lien vers la release, croix pour ignorer cette version sur l'appareil, `localStorage`), sous le bandeau de la carte s'il est affiché ; réglage *Vérifier les mises à jour* dans le panneau Destination de la carte ;
- `ROADDECK_UPDATE_CHECK=0` coupe la vérification (`ROADDECK_OFFLINE=1`, posé par `test/ci.js`, aussi). Tests : `test/updates.js`.

Pas de notification sur l'écran GPS en jeu (zone sûre réservée au guidage). Pour qu'une version soit détectée, il faut publier une release GitHub (voir [publication.md](publication.md)).

### Installation automatique (1.4.0)

Le serveur ne télécharge ni n'exécute rien. C'est le lanceur `RoadDeck.exe` qui installe (`launcher/AutoUpdater.cs`, règles testées dans `launcher/UpdateRules.cs`), parce que l'installeur arrête RoadDeck (lanceur et serveur) pendant la mise à jour puis le relance : seul le lanceur survit à l'arrêt du serveur, sait si le jeu tourne (processus Windows) et constate le résultat au redémarrage. Le serveur expose l'état et reçoit le clic de l'appli.

1. `server/updates.js` ajoute à l'état le champ `setup` : exactement `RoadDeck-Setup-x.y.z.exe` et son `.sha256` de la release, à une adresse `https://github.com/cchopinpro-eu/roaddeck/releases/download/...` (`isAllowedDownloadUrl`) ; rien sinon (la copie au nom fixe n'est pas prise).
2. Le lanceur lit `update` dans `/api/info` (toutes les 2 s), télécharge le `.sha256` puis l'installeur dans `%LOCALAPPDATA%\RoadDeck\updates\` en suivant les redirections une à une : la première adresse doit être celle de la release, les suivantes la release ou le stockage de GitHub (`objects.githubusercontent.com`, `release-assets.githubusercontent.com`), en https, sans port ni identifiants. Empreinte différente : fichier supprimé, rien n'est lancé, nouvel essai 30 min plus tard. L'empreinte est revérifiée juste avant le lancement.
3. Jeu fermé depuis au moins 30 s (n'importe quel `eurotrucks2.exe`), installation automatique activée (défaut, `autoUpdate` de `launcher.ini`) ou demandée : le lanceur note l'essai dans `updates\maj.json`, puis lance `RoadDeck-Setup-x.y.z.exe /silencieux /cible=<dossier> /jeu=<jeu de install.json> /documents=... /parefeu=non /voix=non /sans-raccourcis [/sans-ecran-gps] /journal=updates\RoadDeck-Setup-x.y.z.log /lanceur-args=<ses arguments> --tray`. Pare-feu et voix déjà faits sont gardés par `install.ps1`, le démarrage avec le jeu n'est pas touché (pas de `/lancement-auto`).
4. L'installeur arrête le lanceur (`Local\RoadDeck.Launcher.Quit.<pid>`), met à jour, puis rouvre `RoadDeck.exe` avec `/lanceur-args` (même port, `--tray`), même si l'installation échoue après l'arrêt. Au redémarrage, le lanceur voit l'essai en attente : version installée au moins égale, bulle « RoadDeck mis à jour en x.y.z » et installeur supprimé ; sinon, erreur affichée avec le journal.
5. Anti-boucle : un essai **automatique** de la même version n'est pas refait avant 24 h (l'essai compte dès le lancement de l'installeur) ; « Installer maintenant » reste possible. Code 3 (jeu lancé entre-temps) : l'essai ne compte pas, on attend la fermeture du jeu.

Dialogue serveur <-> lanceur (`server/autoinstall.js`), par fichiers dans le dossier des mises à jour, dont le lanceur passe le chemin au serveur (`ROADDECK_UPDATES_DIR`) : `etat.json` (lanceur, toutes les 10 s au plus tard : phase `idle|downloading|ready|waiting-game|installing|failed`, version visée, avancement, erreur, jeu lancé, réglage automatique ; plus vieux que 30 s = lanceur arrêté), `installer.demande` (clic de l'appli) et `auto.demande` (`oui`/`non`). Routes : `GET /api/update` (champ `install` : `managed`, `launcher`, `auto`, `phase`, `gameRunning`, `canInstall`, `why`...), `POST /api/update/install` (JSON obligatoire ; 409 si le jeu tourne, depuis les sources ou sans mise à jour, 503 si le lanceur ne répond pas), `POST /api/update {autoInstall}`.

Installation depuis les sources (dépôt git, `node index.js`, `start-hidden.vbs`, `start.bat`) : pas de `ROADDECK_UPDATES_DIR`, `install.managed = false`, le bandeau garde seulement le lien. Le lanceur refuse aussi tout dossier qui contient `.git`, `launcher\RoadDeck.Launcher.csproj`, pas de `install.json` ou un `install.json` d'un autre dossier (`UpdateRules.SourcesReason`) ; et `RoadDeck-Setup.exe` refuse d'installer par-dessus un dossier qui contient `.git` ou les sources du lanceur.

Tests : `launcher\tests` (`dotnet run` dans ce dossier : adresses, redirections, SHA-256, choix de l'installeur, décision « jeu lancé, on attend », anti-boucle, sources, ligne de commande), `server/test/autoinstall.js` et `server/test/updates.js`. Options de test du lanceur : `--updates-dir`, `--maj-depot-test <dossier>` (fausse release locale, adresses vérifiées comme d'habitude), `--maj-setup-args "/registre=aucune ..."` ; du serveur : `ROADDECK_UPDATE_TEST_RELEASE=<release.json>` (fausse réponse de l'API GitHub).

## Arborescence

- `plugin/` : DLL C++ (SDK télémétrie officiel SCS 1.14 dans `plugin/sdk`), `autolaunch.h` (démarrage avec le jeu), `build.bat`, `install.bat`, et `test/` (faux hôte qui charge la DLL comme le jeu, `autolaunch_test.bat`).
- `mod-hud/` (ancien mod « RoadDeck HUD ») **n'est pas publié** : il remplaçait les `data.sii` de 26 camions (fichiers dérivés du jeu et de mods tiers) et ne se construit plus en 1.62 ; il est remplacé par RoadDeck Screen.
- `packaging/` et `tools/release.ps1` : paquet de release Windows (voir [publication.md](publication.md)).
- `server/` : `index.js` (UDP vers WebSocket, HTTP + HTTPS, fichiers statiques, `/api/state`, `/api/info`, API GPS), `connect.js` (`/connect`, `/api/connect`, arrêt demandé par le lanceur, redirection du port 80), `mdns.js` (nom `roaddeck.local`), `discover.js` (lien `roaddeck.digi-nord.eu/go`), voir [connexion.md](connexion.md), `idfmap.js` (proxy et cache de la carte et du graphe routier), `router.js` (graphe, index spatial, A*, manœuvres), `guidance.js` (suivi, recalcul, arrivée), `tls.js` (certificat auto-signé, `cert/`), `tts.js` (Voix RoadDeck, Piper), `pcvoice.js` (voix sur le PC, en jeu), `demo.js` (simulateur) et `demo-route-idf.json`, `data/missions.json` (destinations de mission mémorisées), `data/idf-depots.json` et `tools/extract-depots.py` (dépôts extraits du mod), `data/cities-idf.json` et `tools/extract-cities.py` (villes extraites du mod), `mapdata.js`, `rdgraph.js`, `tools/build-map.js` et `tools/map-export/` (carte complète générée depuis le jeu, `data/map/`), `test/map.js`, `test/router.js`, `test/maneuvers.js`, `test/pcvoice.js` (séquence d'annonces de la voix PC sur une progression simulée), `test/autoroute.js` (fausses annonces sur autoroute, accroche sous les ponts ; carte générée), `test/guidage-idf.js` (guidage sur la carte idf : cas relevés en jeu, formulations, petit audit) et `test/smoke.js` (`npm test` lance les six, `npm run test:gps` seulement les itinéraires et les manœuvres, `npm run annonces` liste les annonces vocales simulées sur trois trajets réels ; `node test/smoke.js --sans-carte` hors ligne), `tools/diag-maneuvers.js` et `tools/diag-accroche.js` (diagnostics du GPS), `tools/audit-idf.js` (audit complet du guidage) et `roundshape.js` (forme d'un rond-point), `tools/make-icons.js`, `tools/install-piper.ps1`.
  `npm run test:ci` (`test/ci.js`) lance tous les tests qui tournent sans le jeu (ceux qui ont besoin de la carte générée ou du graphe d'idf-map.fr en cache s'ignorent proprement), puis le test de fumée sur un serveur de test : c'est ce que lance l'intégration continue GitHub.
  `npm test` envoie de faux paquets UDP. Pour ne pas perturber le serveur réel pendant une partie, lancez une seconde instance sur d'autres ports avec `ROADDECK_PORT=8091`, `ROADDECK_UDP_PORT=30011` et `ROADDECK_HTTPS_PORT=8453` (ces variables sont aussi lues par le test).
- `overlay/` : overlay PC dans le jeu (Electron : `main.js`, `preload.js`, `config.json`, `fenetres.json`, `start-overlay.bat`, `stop-overlay.bat`).
- `web/` : appli PWA (`hud.html` pour le HUD de l'overlay, `index.html`, `styles.css`, `app.js`, `announcer.js` (annonces du GPS, partagé avec le serveur), `routegeom.js` (tracé lissé de l'itinéraire et anneaux des ronds-points, partagé avec l'écran en jeu `server/ingame.js`), `keepawake.js`, `vendor/leaflet/`, `manifest.webmanifest`, `sw.js`, icônes).

## Recompiler le plugin

`plugin\build.bat` (cl.exe de Visual Studio 18, Release x64, CRT statique).
Visual Studio est trouvé par `vswhere` (ou la variable `VCVARS`). Si Visual Studio ne trouve pas de Windows SDK, `build.bat` utilise une copie locale dans `%LOCALAPPDATA%\RoadDeck\winsdk` si elle existe ; le plus simple est d'installer le composant « Windows 11 SDK » via Visual Studio Installer.

Pour recharger le plugin sans quitter le jeu, utilisez la console ETS2 : `sdk unload`, copiez la DLL, puis `sdk reload`.

## Limites connues

- PWA : l'installation complète et le mode hors ligne (service worker) exigent HTTPS ou localhost. En `http://IP:8080`, utilisez « Ajouter à l'écran d'accueil » et le bouton plein écran.
- Il n'y a de fond de carte que dans la zone Île-de-France Map. Ailleurs, la carte se limite à la **trace** du chemin parcouru, qui repart de zéro au redémarrage du serveur ou au changement de mode.
- RoadDeck ne peut pas savoir quel mod de carte est chargé. Si les coordonnées de la carte de base tombent dans la zone IDF, désactivez le fond de carte avec le bouton « couches ».
- Anti-veille par vidéo (HTTP) : c'est la méthode NoSleep classique, sans garantie absolue. Le mode économie d'énergie d'iOS peut bloquer la lecture. Si l'écran s'éteint malgré tout, la solution sûre est HTTPS (Wake Lock), ou un délai de veille long dans les réglages du téléphone.
- Le temps de navigation (`navigation.time`) est interprété comme des secondes de jeu pour calculer l'heure d'arrivée.
- Carte générée :
  - les routes cachées du jeu et les noms de rues ne figurent pas ;
  - la détection du monde (Europe ou mod) demande quelques centaines de mètres de route après un changement de carte ;
  - en mode Démo, le monde reste celui de la dernière conduite.
- GPS :
  - il ne fonctionne que sur la carte Île-de-France Map, seule carte dont le graphe routier est disponible ;
  - le jeu ne fournit pas l'itinéraire de son propre GPS, donc le trajet calculé peut différer de celui du jeu ;
  - les distances affichées pendant le guidage sont des distances réelles dans le monde du jeu, différentes du compteur « mise à l'échelle » du GPS du jeu ;
  - pas de noms de rues (absents du graphe) ;
  - les ronds-points sont reconnus par leur prefab (nom ou forme) : un rond-point construit avec des routes simples est annoncé comme une suite de virages ;
  - le graphe ne connaît ni les restrictions poids lourds ni les interdictions de tourner propres au jeu ;
  - la destination de mission est retrouvée par le nom de la ville et de la société : si le jeu affiche un nom différent de celui du mod, ou pour un autre mod, il faut la placer une fois à la main ;
  - les accroches à plus de ~1,5 km d'une route échouent (« Aucune route près du camion »).
- Les radios sont des flux publics (Radio France, Radio Meuh) qui peuvent changer d'URL. La lecture doit être lancée par un toucher (règle des navigateurs).
