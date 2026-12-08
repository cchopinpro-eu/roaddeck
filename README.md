# RoadDeck

**Écran de bord et GPS pour Euro Truck Simulator 2, sur votre téléphone ou votre tablette.**

> ### [Télécharger RoadDeck-Setup.exe](https://github.com/cchopinpro-eu/roaddeck/releases/latest/download/RoadDeck-Setup.exe) → double-clic
>
> Windows 10 ou 11, 64 bits. Fermez le jeu, double-cliquez sur `RoadDeck-Setup.exe`, cliquez sur **Installer** :
> c'est tout. L'installeur trouve le jeu, installe RoadDeck sans droits administrateur, puis l'ouvre. Pour
> **mettre à jour**, même geste avec la nouvelle version : réglages et carte gardés.
>
> L'exe n'est pas signé : si Windows affiche « Windows a protégé votre ordinateur », cliquez sur
> **Informations complémentaires**, puis **Exécuter quand même**.

RoadDeck affiche sur un appareil du réseau local (et, en option, sur l'écran GPS de la cabine) la vitesse, la
mission, le carburant, une **carte complète générée à partir de votre jeu** (DLC et mods de carte compris) et un
**GPS avec guidage vocal en français**. C'est un logiciel libre (GPL-3.0), non affilié à SCS Software.

**Présentation et téléchargement : [roaddeck.digi-nord.eu](https://roaddeck.digi-nord.eu)** ·
[dernière version](https://github.com/cchopinpro-eu/roaddeck/releases/latest)

> **English summary.** RoadDeck is a free (GPL-3.0) companion dashboard for Euro Truck Simulator 2: speed, job,
> fuel, a full map generated locally from *your* game files (DLCs and active map mods, e.g. ProMods or standalone
> maps) and turn-by-turn GPS with French voice guidance, shown on any phone or tablet of your local network, and
> optionally on the in-cab GPS screen. Windows 10/11 64-bit, single player only (no TruckersMP), the in-game screen
> needs DirectX 11. Download [`RoadDeck-Setup.exe`](https://github.com/cchopinpro-eu/roaddeck/releases/latest/download/RoadDeck-Setup.exe) and double-click it: it
> installs everything without admin rights (the exe is not signed: on the SmartScreen warning, click "More info",
> then "Run anyway") and opens "RoadDeck" (tray app with a big QR code); scan the QR code with your phone, or open
> `roaddeck.digi-nord.eu/go` on the same Wi-Fi. Run a newer `RoadDeck-Setup.exe` to update (settings are kept). The UI and docs are in French; issues and pull
> requests in English are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/technique.md](docs/technique.md).

| Tableau de bord | Navigation | Écran GPS en jeu |
|---|---|---|
| ![Tableau de bord](docs/img/accueil.png) | ![Navigation](docs/img/navigation.png) | ![Écran GPS de la cabine](docs/img/ecran-cabine.png) |

| Sur le téléphone | Sur une tablette | Carte et mods |
|---|---|---|
| ![Téléphone](docs/img/telephone.png) | ![Tablette](docs/img/tablette.png) | ![Page Carte et mods](docs/img/carte-mods.png) |

## Fonctions

- **Tableau de bord** : vitesse, limitation, rapport, régulateur, carburant et autonomie, état du camion,
  mission (départ, arrivée, cargaison, délai), temps de jeu et repos.
- **Carte** de toute l'Europe du jeu, générée sur votre PC à partir des fichiers du jeu (lus, jamais modifiés),
  avec les DLC installés et les mods de carte actifs ; une carte autonome devient un monde séparé, reconnu tout seul.
- **GPS** : itinéraire vers la livraison ou une destination choisie, annonces de manœuvres (sorties, ronds-points,
  voies), voix française de qualité (Piper, téléchargée au premier besoin) ou voix du téléphone.
- **Écran GPS en jeu** (facultatif) : la carte RoadDeck affichée sur l'écran de navigation de la cabine.
- **RoadDeck VTC** : mode chauffeur, des clients à prendre et à déposer (arrêt + feux de détresse), prix, note et
  pourboire selon la conduite, défis et historique ([docs/vtc.md](docs/vtc.md)).
- **Radio** et quelques réglages d'affichage ; mode **Démo** quand le jeu n'est pas lancé.

## Ce qu'il faut

- Windows 10 ou 11, 64 bits.
- Euro Truck Simulator 2 récent (1.62 ou plus), version Steam ou autre, **en solo**.
- Un téléphone ou une tablette sur le **même réseau Wi-Fi** que le PC, avec un navigateur récent (Chrome, Safari, Firefox).
- Rien d'autre : l'installeur contient son propre Node.js et son outil de carte.

## Installation pas à pas

1. **Téléchargez [`RoadDeck-Setup.exe`](https://github.com/cchopinpro-eu/roaddeck/releases/latest/download/RoadDeck-Setup.exe)** (dernière version ; aussi dans la page
   [*Releases*](https://github.com/cchopinpro-eu/roaddeck/releases/latest) sous le nom `RoadDeck-Setup-x.y.z.exe`,
   avec son empreinte SHA-256 si vous voulez la vérifier).
2. **Fermez le jeu**, puis **double-cliquez** sur `RoadDeck-Setup.exe`. L'exe n'est pas signé : si Windows affiche
   « Windows a protégé votre ordinateur », cliquez sur *Informations complémentaires*, puis *Exécuter quand même*.
3. La fenêtre d'installation montre le dossier du jeu trouvé (bibliothèques Steam, journal du jeu, emplacements
   courants ; sinon *Choisir…*) et quatre cases : carte sur l'écran GPS de la cabine, démarrage avec le jeu,
   pare-feu, voix. Cliquez sur **Installer**. Sans droits administrateur, l'installeur :
   - copie RoadDeck dans `%LOCALAPPDATA%\Programs\RoadDeck` ;
   - copie les plugins dans `<jeu>\bin\win_x64\plugins` et le mod `RoadDeck_Screen.scs` dans
     `Documents\Euro Truck Simulator 2\mod` ;
   - crée le raccourci **RoadDeck** (bureau et menu Démarrer) ;
   - enregistre le **démarrage avec le jeu** : quand Euro Truck Simulator 2 charge le plugin, RoadDeck se lance tout
     seul (caché, dans la zone de notification) s'il ne tourne pas déjà ;
   - si vous l'avez coché, ouvre le pare-feu (TCP 8080, 8443 et 80, UDP 5353 pour `roaddeck.local` ; réseau privé
     seulement ; Windows demande alors l'accord d'un administrateur) et télécharge la voix française (environ 90 Mo).

   Si le jeu tourne encore, l'installeur le signale : fermez-le, puis cliquez sur *Réessayer*. *Terminé* ouvre RoadDeck.
4. **RoadDeck** (raccourci) : la fenêtre **RoadDeck** affiche un grand QR code, l'adresse à taper et l'état
   (serveur, jeu détecté, plugin et mod installés, données reçues), avec les boutons *Installer dans le jeu*,
   *Ouvrir sur ce PC*, *Redémarrer* et les cases *Lancer avec Windows* et *Démarrer avec le jeu*. Fermer la fenêtre la range près de l'horloge :
   RoadDeck continue de tourner (clic droit sur l'icône, *Quitter RoadDeck* pour l'arrêter). Au premier lancement,
   la carte est générée à partir des fichiers du jeu : une à deux minutes, l'avancement s'affiche dans l'appli.
5. **Sur le téléphone** (même Wi-Fi) : **scannez le QR code** avec l'appareil photo, ou ouvrez
   **`roaddeck.digi-nord.eu/go`**, qui retrouve votre PC tout seul. Sur un réseau qui le permet,
   `http://roaddeck.local` marche aussi (iPhone, iPad, Android 12 et plus). Ajoutez ensuite la page à l'écran
   d'accueil. Détails, compatibilité et confidentialité : [docs/connexion.md](docs/connexion.md).
6. **Dans le jeu** : au premier lancement, acceptez le message sur les « fonctions avancées du SDK ». Pour l'écran
   GPS de la cabine, activez **RoadDeck Screen** dans le gestionnaire de mods du profil.

**Mise à jour** : automatique depuis la version 1.4.0. Quand une nouvelle version sort, RoadDeck télécharge son
installeur depuis la page *Releases* du dépôt, vérifie son empreinte SHA-256, puis l'installe tout seul **quand le jeu
est fermé** (jamais pendant une partie) ; une bulle « RoadDeck mis à jour en x.y.z » s'affiche près de l'horloge. La
carte générée, les réglages, la voix et vos choix (démarrage avec le jeu, pare-feu, écran GPS) sont gardés. Pour
installer tout de suite : bouton **Installer maintenant** du bandeau de l'appli, ou *Installer la mise à jour x.y.z*
dans le menu de l'icône RoadDeck. Pour ne plus installer automatiquement : réglage *Installer les mises à jour
automatiquement* (appli ou menu de l'icône). Les versions 1.3.x et plus anciennes se mettent à jour à la main une
dernière fois : téléchargez le nouveau `RoadDeck-Setup.exe` (le bandeau de l'appli donne le lien) et double-cliquez
dessus.

**Installation sans questions** : `RoadDeck-Setup.exe /silencieux /parefeu=oui /voix=oui` (codes de sortie : 0
terminé, 1 erreur, 2 jeu introuvable, 3 jeu lancé ; autres options avec `RoadDeck-Setup.exe /?` et en tête de
`installer/Program.cs`).

<details>
<summary><b>Autres méthodes</b> : version « portable » en zip (<code>Installer.bat</code>)</summary>

Le même contenu existe en zip, pour ceux qui préfèrent ne pas lancer d'exe téléchargé ou veulent tout voir :

1. **Téléchargez** `RoadDeck-x.y.z-win64.zip` dans la page *Releases* du dépôt (empreinte SHA-256 publiée à côté).
2. **Décompressez** le zip (clic droit, *Extraire tout*). Ne lancez rien depuis l'intérieur du zip.
3. **Fermez le jeu**, puis double-cliquez sur **`Installer.bat`** : il fait la même installation que
   `RoadDeck-Setup.exe` (c'est le même script, `install.ps1`), en posant ses questions dans une console.

Sans questions : `powershell -ExecutionPolicy Bypass -File install.ps1 -Silencieux -PareFeu oui -Voix oui` (autres
options en tête de `packaging/install.ps1`). Pour mettre à jour, même chose avec le zip de la nouvelle version.

</details>

### Depuis les sources

Pour développer : Node.js 20 ou plus, et pour la carte le SDK .NET 10 ; pour les plugins, Visual Studio Build Tools
(C++). Voir [docs/technique.md](docs/technique.md) (`start.bat`, `plugin\build.bat`, `server\tools\build-map.js`) et
`tools/release.ps1` pour fabriquer l'installeur et le zip. L'installeur `RoadDeck-Setup.exe` (`installer/`, même chaîne
que le lanceur) embarque le zip du paquet ; essai sans toucher au vrai jeu ni à l'installation réelle :
`RoadDeck-Setup.exe /paquet=<zip> /cible=<dossier> /jeu=<faux jeu> /documents=<dossier> /raccourcis=<dossier>
/registre=aucune /sans-lancer`. Le lanceur `RoadDeck.exe` (`launcher/`, C# WinForms, .NET Framework
4.8 inclus dans Windows) se compile avec `dotnet build launcher -c Release` ; depuis les sources, il trouve le
dossier `server` en remontant depuis son propre dossier et prend le Node.js du `PATH`. Essai à côté du serveur
principal : `RoadDeck.exe --port 18090 --https-port 18453 --env ROADDECK_UDP_PORT=30031` (options en tête de
`launcher/Program.cs`).

## Mods de carte

RoadDeck lit la liste des mods actifs du **dernier profil chargé** (dans le journal du jeu, `game.log.txt`) :

- les mods qui **étendent la carte d'Europe** (ProMods, Road Connection…) sont fusionnés avec elle ;
- une **carte autonome** (ex. *Paris Suburbs / Île-de-France*) devient un monde séparé ;
- les autres mods (camions, sons, trafic…) sont ignorés.

Après un changement de mods, rien à relancer : RoadDeck surveille le journal du jeu pendant qu'il tourne. Dès que
vous chargez un profil avec d'autres mods de carte (ou que le jeu est lancé depuis un autre dossier), il compare
l'empreinte des archives du jeu et des mods, régénère la carte si besoin, puis la recharge toute seule dans l'appli,
sur l'écran GPS en jeu et pour le GPS (bandeau « Nouvelle carte détectée : génération en cours… », puis « Carte à
jour »). La page **Carte et mods** (`http://localhost:8080/carte.html`) montre ce qui a été détecté, permet de choisir
les mods à la main (ce choix n'est alors jamais remplacé par la détection) ou d'indiquer le dossier du jeu.

## Compatibilité et limites

- **Solo uniquement.** TruckersMP n'est pas pris en charge (son règlement encadre les logiciels tiers) ;
  le multijoueur Convoy n'est pas testé.
- **Écran GPS en jeu : DirectX 11 seulement** (réglage par défaut du jeu). Avec DirectX 12, Vulkan ou OpenGL,
  le reste de RoadDeck fonctionne, mais pas l'écran de la cabine.
- **Windows seulement** (le jeu et les plugins sont Windows 64 bits). Le téléphone peut être Android ou iPhone.
- **American Truck Simulator** : non pris en charge pour l'instant.
- **Mods de carte protégés** : certaines grandes cartes chiffrent leurs archives ; elles sont alors ignorées
  (signalé sur la page Carte et mods). ProMods n'a pas encore été testé.
- **Réseau local sans mot de passe** : l'appli n'a pas d'authentification ; ne l'exposez pas sur Internet
  (voir [SECURITY.md](SECURITY.md)).
- Sans carte générée (jeu introuvable), RoadDeck se replie sur le graphe d'[idf-map.fr](https://idf-map.fr) pour
  la carte Île-de-France, téléchargé au besoin.
- Interface en français.

## FAQ

**Le téléphone n'arrive pas à se connecter.**
Vérifiez qu'il est sur le même Wi-Fi que le PC (pas en 4G, pas de VPN, pas sur un réseau « invité »). Dans la
fenêtre RoadDeck, cliquez *Pare-feu* et acceptez la demande de Windows (ou relancez `RoadDeck-Setup.exe` en cochant
le pare-feu ; depuis les
sources : `firewall.bat` en administrateur). Le réseau Windows doit être en profil « Privé ». La page *Aide
détaillée à la connexion* (`http://localhost:8080/connect`) reprend les étapes en images.

**Que publie le lien roaddeck.digi-nord.eu/go ?**
Toutes les 5 minutes, RoadDeck envoie à l'API RoadDeck l'adresse **locale** du PC (`http://192.168.x.y:8080/`),
un nom anonyme (`PC-3f2a`) et un identifiant aléatoire, gardés au plus 10 minutes en mémoire et rendus seulement
aux appareils qui se connectent depuis la même adresse IP publique (votre box). Décochez *Lien
roaddeck.digi-nord.eu/go* dans la fenêtre RoadDeck pour le couper.

**Le navigateur dit que la connexion n'est pas privée.**
Seulement en HTTPS, facultatif : le QR code ouvre la version HTTP, sans avertissement. Le certificat HTTPS est créé
par RoadDeck sur votre PC, pas par une autorité publique. Touchez
« Paramètres avancés » puis « Continuer vers le site ». Le navigateur s'en souvient.

**L'appli reste en « Démo ».**
Le plugin ne transmet pas : vérifiez que le jeu a été lancé après l'installation, que vous avez accepté le message
du SDK, et que `roaddeck_telemetry.dll` est bien dans `<jeu>\bin\win_x64\plugins`.

**La carte ne correspond pas à mes mods.**
Lancez le jeu une fois avec le profil voulu (RoadDeck lit le journal de la dernière session), puis cliquez
« Vérifier » sur la page Carte et mods. Sinon, cochez « Choisir moi-même les mods de carte ».

**L'écran GPS de la cabine reste noir ou montre la carte du jeu.**
Activez *RoadDeck Screen* dans le gestionnaire de mods, utilisez DirectX 11 et gardez RoadDeck lancé.

**Pas de voix.**
Installez la voix depuis la page Carte et mods (bouton « Installer la voix »), ou choisissez la voix du téléphone dans
les réglages. La voix Piper est téléchargée depuis ses dépôts officiels (voir [THIRD_PARTY.md](THIRD_PARTY.md)).

**RoadDeck démarre-t-il tout seul avec le jeu ?**
Oui, depuis cette version : au chargement du jeu, le plugin de télémétrie vérifie si RoadDeck tourne déjà (fenêtre
RoadDeck ouverte ou serveur qui répond sur le port 8080) et sinon le lance, caché, sans ralentir ni bloquer le jeu.
Jamais deux RoadDeck à la fois. Pour le couper : décochez *Démarrer avec le jeu* dans la fenêtre RoadDeck (ou
décochez-le dans l'installeur). Depuis les sources, `plugin\install.bat` enregistre `start-hidden.vbs`, ou
lancez une fois `RoadDeck.exe`, qui s'enregistre lui-même. Journal : `%LOCALAPPDATA%\RoadDeck\autolaunch.log`.

**Comment savoir qu'une nouvelle version est sortie ?**
RoadDeck regarde la page *Releases* du dépôt GitHub au démarrage puis au plus toutes les 6 heures (API publique de
GitHub, rien d'autre n'est envoyé). Quand une version plus récente existe, un bandeau discret « Mise à jour x.y.z
disponible » s'affiche en haut de l'appli. Une version installée avec `RoadDeck-Setup.exe` l'installe ensuite toute
seule, jeu fermé (bouton *Installer maintenant* pour ne pas attendre) ; lancé depuis les sources, RoadDeck ne fait
que donner le lien de téléchargement. Pour ne plus vérifier : réglage *Vérifier les mises à jour* (bouton Destination
de la carte, section RoadDeck) ; pour vérifier sans installer automatiquement : *Installer les mises à jour
automatiquement*.

**Est-ce que RoadDeck modifie le jeu ?**
Non. Il lit les archives du jeu et des mods sans les modifier ; il ajoute seulement deux plugins (DLL) et un mod
facultatif, retirés par la désinstallation.

## Désinstallation

Lancez **`Desinstaller.bat`** dans `%LOCALAPPDATA%\Programs\RoadDeck` (ou dans le dossier décompressé du zip). Il retire les
plugins du jeu, le mod RoadDeck Screen, les raccourcis, le lancement avec Windows et avec le jeu et les règles de pare-feu, puis demande s'il faut aussi
supprimer les données (carte générée, réglages, voix téléchargée, dans `%LOCALAPPDATA%\RoadDeck`). Rien d'autre
n'est modifié sur le PC.

## Contribuer

Les signalements et propositions sont bienvenus : voir [CONTRIBUTING.md](CONTRIBUTING.md) et le
[code de conduite](CODE_OF_CONDUCT.md). Les failles de sécurité se signalent en privé ([SECURITY.md](SECURITY.md)).
Documentation pour les contributeurs : [docs/technique.md](docs/technique.md), [docs/format-carte.md](docs/format-carte.md).

## Licence

RoadDeck est distribué sous **GPL-3.0-or-later** ([LICENSE](LICENSE)). Les composants tiers gardent leur licence :
voir [THIRD_PARTY.md](THIRD_PARTY.md). Aucun fichier du jeu ni d'un mod n'est distribué : la carte est générée sur
le PC du joueur, à partir de sa propre copie du jeu.

Euro Truck Simulator 2 et SCS Software sont des marques de SCS Software s.r.o. RoadDeck n'est ni affilié à SCS
Software, ni approuvé par SCS Software.
