# Journal des versions

Les paquets de chaque version sont sur la page des
[versions](https://github.com/cchopinpro-eu/roaddeck/releases) (empreinte SHA-256 publiée à côté).

## 1.5.4

### Auto-école : plus de limite de temps à l'examen

- L'examen ne s'arrête plus au bout de 25 minutes (« Le temps de l'examen est écoulé ») : bouchons et attentes
  ne l'interrompent jamais, il se termine à l'arrivée.

## 1.5.3

### Écran GPS en jeu à l'envers : réglable pour chaque véhicule

- **Bouton « Retourner »** dans l'appli (Destination et réglages > Carte > « Écran GPS en jeu à l'envers ? ») : si
  l'écran GPS de la cabine apparaît à l'envers sur un véhicule de mod, un appui le remet à l'endroit (haut-bas ;
  appuis suivants : gauche-droite, les deux, normal). Le choix est retenu pour ce véhicule, plus besoin d'attendre
  une nouvelle version pour chaque voiture de mod.
- La Volkswagen Polo est retournée d'office, comme le Range Rover et le Sprinter.

## 1.5.2

### Auto-école : un examen plus juste

- **Freinage d'urgence** : la consigne passe avant toute autre phrase (bip puis « Freinage d'urgence ! ») et le
  chrono ne démarre qu'au moment où l'examinateur la prononce. Avant, l'écran l'affichait parfois une dizaine de
  secondes avant la voix, ce qui donnait un temps de réaction et une distance d'arrêt faussés. Temps de réaction
  toléré un peu plus large (1,5 s, faute à partir de 2,5 s).
- **Vitesse** : petite marge comme un vrai compteur, 5 km/h jusqu'à 50 et 7 km/h au-delà. 33 km/h en zone 30 n'est
  plus une faute ; 39 km/h en zone 30 en reste une.
- **Allure trop lente** : simple remarque, plus jamais de point retiré (RoadDeck ne voit pas le véhicule devant vous),
  et plus rien quand vous roulez au pas dans le trafic ou en zone 30.
- **Frein de stationnement** : à l'arrêt final, l'examinateur vous le rappelle au bout de 6 s ; la faute n'est comptée
  que si vous ne l'avez toujours pas serré 15 s après l'arrêt.

## 1.5.1

### Correction

- **Mise à jour automatique** : le téléchargement était refusé (« adresse refusée ») depuis que GitHub sert les
  fichiers depuis release-assets.githubusercontent.com avec des paramètres encodés. Le contrôle de sécurité ne porte
  plus que sur le chemin de l'adresse. Depuis la 1.4.x, installez cette version à la main une fois
  (RoadDeck-Setup.exe) ; les suivantes s'installeront seules.

## 1.5.0

### Auto-école

- **Un choc n'est plus éliminatoire quand on le subit** : RoadDeck lit la vitesse au moment du choc (toutes les 50 ms)
  pour savoir qui a percuté qui. Percuté par l'arrière ou à l'arrêt : aucune faute, noté « Subi », même si vous rouliez
  lentement. Choc à l'avant ou en marche arrière : toujours éliminatoire. Simple frottement : « léger contact » (- 3).
- **Feux rouges et contresens relevés** grâce aux amendes du jeu, transmises par le plugin de télémétrie : éliminatoires
  à l'examen, simple remarque en leçon. Bande d'arrêt d'urgence et feux éteints aussi. Les amendes arrivent dans le
  carnet de bord avec leur libellé en français.
- **Allure** : rond-point traversé au pas sans raison (« hésitation », - 1) ; remarque quand on roule longtemps bien
  sous la limite sur une voie dégagée (- 1 seulement à la troisième).
- **Voix de l'examinateur** plus naturelle en option (voix Microsoft en ligne, si le paquet Python `edge-tts` et
  ffmpeg sont installés ; repli automatique sur Piper sans réseau). Voir docs/autoecole.md.
- Nouveau guide pour les créateurs de vidéos : docs/guide-createur-examen-permis.md.

## 1.4.2

### Livreur

- **Chargement dans un vrai centre de tri** : la tournée part d'un site de messagerie de la carte (La Poste, plateforme
  La Poste PPDC, UPS, GEODIS, On Transport...), le plus proche s'il n'y en a pas à côté. Plus de chargement chez un
  gestionnaire d'autoroute ou au commissariat.
- **Livraisons à de vrais lieux** : chaque colis va soit à un commerce ou un service réel de la carte (pharmacie,
  supermarché, magasin, ferme...), avec l'arrêt dans sa cour ou sur son parking ; soit à un particulier, dans une rue
  **à l'intérieur d'une ville**. Plus aucune adresse tirée au hasard sur une route de campagne.
- **Chargement et livraison qu'on entend** : portes arrière qui s'ouvrent, un carton posé et un bip de scanner par
  colis, portes qui se referment ; à chaque livraison, portes, scan, avis du client, portes.

### VTC

- Les adresses inventées des clients sont elles aussi tirées dans les villes.

## 1.4.1

### Corrections

- **Livreur et VTC : des adresses là où il y a des maisons.** Les adresses inventées (colis, clients, agence de
  repli) sont maintenant toujours sur une rue locale près d'une zone bâtie de la carte (lotissements, parkings,
  cours d'entreprise) : plus de livraison au milieu d'un pont, d'une départementale entre deux champs ou d'une
  bretelle d'autoroute. Les sociétés réelles sont desservies par la rue locale plutôt que par la grande route qui
  longe le bâtiment.
- Les zones bâties sont tirées de la carte du jeu (`<monde>/areas.json`). Sur une carte générée avec une version
  précédente, RoadDeck les crée tout seul au démarrage en quelques secondes, sans refaire la carte.

## 1.4.0

### Nouveautés

- **Mises à jour installées par RoadDeck lui-même** : quand une version sort, le lanceur `RoadDeck.exe` télécharge
  son installeur depuis la release GitHub, vérifie son empreinte SHA-256 et l'installe tout seul **quand le jeu est
  fermé** (jamais pendant une partie), en gardant carte, réglages et choix d'installation ; bulle discrète « RoadDeck
  mis à jour en x.y.z » ensuite. Bouton **Installer maintenant** dans le bandeau de l'appli (désactivé tant que le jeu
  tourne) et *Installer la mise à jour x.y.z* dans le menu de l'icône. Réglage *Installer les mises à jour
  automatiquement* (activé par défaut). Un essai raté n'est pas refait plus d'une fois par jour. Installation depuis
  les sources : rien d'automatique, le bandeau garde le lien.
- `RoadDeck-Setup.exe` : option `/lanceur-args` (arguments de RoadDeck.exe à la réouverture) ; refuse d'installer
  par-dessus un dossier de développement.

### À savoir

- Les versions 1.3.1 et plus anciennes ne savent pas s'installer elles-mêmes : la 1.4.0 s'installe une dernière fois
  à la main (lien du bandeau, puis double-clic sur `RoadDeck-Setup.exe`).

## 1.2.0 (7 décembre 2026)

### Nouveautés

- **Nouvelle carte GPS** (appli et écran de cabine) : style moderne sombre, thème jour/nuit automatique selon l'heure
  du jeu, autoroutes en bleu, chaussées à leur vraie largeur, carrefours à leur forme exacte, numéros de route, villes
  et lieux utiles (stations, parkings, hôtels, garages). Tuiles RDT2, régénérées automatiquement (`docs/format-carte.md`).
- **Guidage refait** après un audit de toutes les intersections et de 4 000 trajets en Île-de-France : 7 062 annonces
  fautives → 11. Plus de faux ronds-points, plus de « tournez » sur un rond-point, vrai numéro de sortie, phrases en
  vrai français (« Au rond-point, prenez la deuxième sortie », « Prenez la sortie à droite », « Serrez à gauche »),
  distances arrondies comme un GPS (`docs/audit-guidage.md`).
- **Pack « GPS de pro »** : flèches de voies (appli et cabine), cartouches de direction à la française, route actuelle,
  recherche tolérante aux fautes, favoris (Maison, Dépôt, étoiles) partagés entre appareils, recalcul deux fois plus
  rapide.
- **RoadDeck VTC 2** : clients variés (pressé, étudiant, touriste, senior…), carrière à paliers et catégories, courses
  partagées, réservations, incidents de course, carte de chaleur, page à onglets Course / Gains / Carrière /
  Historique. Voix des clients distinctes de celle du GPS ; la portière et les phrases du client ne sont plus coupées
  par le GPS ; nouveau son de portière (`docs/vtc.md`).
- **Packs activables** : chaque module s'allume ou s'éteint depuis l'écran Packs ; un pack coupé disparaît de l'appli,
  de la cabine et des annonces. Le GPS reste toujours actif. Nouveaux packs : **Livreur**, **Auto-école**, **Radars et
  alertes**, **Carnet de bord**, **Amis sur la carte** (convoi par code), **Overlay OBS**, **Statut Discord** (rich
  presence), **Classement en ligne** (anonyme, facultatif).
- **RoadDeck.exe** : lanceur avec grand QR code, état du jeu et du mod, installation dans le jeu en un clic, lancement
  avec Windows, icône dans la zone de notification.
- **Connexion facile** : page <https://roaddeck.digi-nord.eu/go> qui retrouve le PC RoadDeck du même réseau, nom
  `roaddeck.local` (selon le réseau), page `/connect` refaite (`docs/connexion.md`).
- **Appli installable** (PWA) : bouton « Installer l'appli ».
- **Bouton « HUD pare-brise »** (sous les boutons de la carte) : affiche ou masque en direct un HUD d'accessoire
  compatible (mod personnel, non fourni). Serveur : `POST /api/ingame/view {hud}`, `GET /ingame/hud.txt`.

### Service en ligne

- `leaderboard-api/` : API du classement, de la découverte `/go` et des convois, hébergée sur
  `roaddeck-api.digi-nord.eu`. Aucune donnée personnelle : identifiants aléatoires, positions éphémères en mémoire.

## 1.1.0 (6 décembre 2026)

### Nouveautés

- **Ronds-points en plusieurs tronçons** : un giratoire découpé en plusieurs morceaux de route dans la carte du jeu
  est désormais reconnu comme un seul rond-point ; le guidage annonce « Au rond-point, prenez la Ne sortie » avec le
  bon numéro de sortie.
- **Boutons de l'appli sur l'écran de cabine** : zoom, boussole et recentrer agissent aussi sur l'écran GPS du
  camion (mod RoadDeck Screen), pas seulement sur le téléphone ou la tablette.
- **Mode « Grande lisibilité » par défaut** sur l'écran GPS de la cabine : bandeau de manœuvre et textes deux fois
  plus grands, carte rapprochée. Réglable dans l'appli.

### Améliorations

- **Carte plus propre** : une couleur par classe de route, raccords continus entre les tronçons, tuiles versionnées
  (le navigateur recharge les tuiles quand la carte change, sans vider le cache à la main).
- Site : `robots.txt` et `sitemap.xml` pour le référencement.

### Corrections

- Lanceurs corrigés : `run.cmd` est appelé par un chemin explicite (`.\run.cmd`), démarrage du serveur plus
  fiable (`start.bat`, `RoadDeck-sans-fenetre.vbs`, `start-hidden.vbs`).

## 1.0.0

Première version publique.
