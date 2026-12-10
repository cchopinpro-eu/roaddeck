# RoadDeck Screen : la carte RoadDeck sur l'écran GPS de la cabine

RoadDeck Screen affiche dans le jeu, sur l'écran GPS du tableau de bord, la carte et le guidage de RoadDeck. Ce n'est ni un overlay Windows, ni une fenêtre à côté.

Il se compose de trois pièces :

| pièce | rôle | où |
|---|---|---|
| mod `RoadDeck_Screen.scs` | branche les écrans GPS du jeu sur une texture « signature » | `tools/build_mod.py` |
| plugin `roaddeck_screen.dll` | remplace cette texture par une texture partagée qu'il redessine environ 10 fois par seconde | `plugin/roaddeck_screen.cpp` |
| route serveur `GET /ingame/scene.txt` | compose l'image : carte RoadDeck, itinéraire, manœuvre | `server/ingame.js` |

Aperçus produits par `build.ps1`, sans le jeu, avec le moteur de rendu de la DLL :

- `build/preview/gps_standard_*.png` : cadrage de `/ui/gps.sii`, celui de la plupart des camions ;
- `build/preview/gps_large_*.png` : cadrage des écrans larges (Scania 2025, Renault T 2024…) ;
- `build/preview/texture_*_cadres.png` : la texture entière, avec les deux cadrages tracés dessus.

## Comment ça marche

1. **Le mod**
   - Toutes les UI GPS du jeu affichent la carte de navigation par la même image :
     `<img src=/material/ui/dashboard/bare_map.mat left=… right=… bottom=… top=…>`.
   - Le mod remplace **ce seul fichier**, `bare_map.mat` (6 lignes écrites par nous). Il le fait pointer vers `/material/ui/roaddeck_screen/screen.tobj`.
   - `screen.tobj` désigne une texture de 1024 × 1012 px, `B8G8R8A8_UNORM_SRGB`, 1 mip, non compressée. Aucune autre texture du jeu n'a cette taille : c'est la **signature**.
   - Sans le plugin, le jeu affiche simplement cette image, un message d'aide (`build/preview_attente_*.png`).
2. **Le plugin** est un plugin de télémétrie du SDK officiel, que le jeu charge depuis `bin\win_x64\plugins`.
   - Il pose un hook sur `ID3D11Device::CreateTexture2D`, en remplaçant une entrée de la table virtuelle du périphérique.
     - Cette table est statique dans `d3d11.dll` et commune à tous les périphériques (vérifié).
     - Les contextes, eux, ont chacun leur propre table : un hook de `PSSetShaderResources` par la vtable ne marche pas (essayé).
   - Quand le jeu crée la texture signature, le plugin crée à la place une texture **partagée** (`D3D11_RESOURCE_MISC_SHARED`, avec mips).
     - Elle vit sur son propre périphérique D3D11, sur la même carte graphique que le jeu.
     - Il rend au jeu l'ouverture de cette texture (`OpenSharedResource`).
   - Un fil de travail récupère la scène du serveur et la dessine avec Direct2D/DirectWrite (rendu logiciel). Il la copie ensuite dans la texture partagée sur son périphérique : `UpdateSubresource`, `GenerateMips`, `Flush`.
   - Côté jeu :
     - le plugin ne fait aucun appel dans le fil de rendu du jeu ;
     - aucun hook n'est appelé à chaque image ;
     - le hook ne coûte rien de mesurable sur les autres textures (11 µs par création avec ou sans lui).
3. **Le serveur** renvoie la scène au format texte « RDS1 », une liste de dessin décrite en tête de `server/ingame.js`.
   - **Identité** : celle de l'appli web (fond graphite, routes grises hiérarchisées, itinéraire orange `#ff8a1e`, bandeau vert « panneau de direction » `#0c6e4a`, police Inter).
   - **Carte** : tuiles RDT1 de `server/data/map`, en cap en haut.
     - Routes à leur largeur réelle, avec un minimum lisible par classe (texture de 1024) : ≈ 7 px par sens de voie rapide (≈ 15 px pour une autoroute à deux chaussées), 8 px pour une route principale, 6 px pour une locale.
     - Carrefours (polygones des prefabs) dans la couleur de la route principale qui y arrive, élargis d'autant. Tous les liserés sont dessinés d'abord, puis toutes les chaussées : les routes se fondent dans les carrefours, sans « pilules » ni blocs sombres.
   - **Échelle** : selon la vitesse et la classe de la route (≈ 1,1 m/px en ville, ≈ 2,8 m/px sur autoroute à 90 km/h), rapprochée avant une manœuvre en ville, lissée dans le temps (≈ 1,5 s). Le camion est aux 3/4 bas de la zone visible. Réglage `zoom=` du fichier `roaddeck_screen.ini` (en %).
   - **Itinéraire** : depuis le camion (la partie parcourue disparaît), trait orange posé dans une chaussée grise toujours plus large que lui (2 px de gris de chaque côté sur voie rapide, avec un liseré qui dessine le terre-plein, 3 px en ville). Sur les routes, il suit exactement l'axe des routes dessinées (mêmes données que le graphe, lissage de 2 m) ; dans les prefabs (voies du camion, sauts aux nœuds), lissage plus fort avec transition progressive. Les ronds-points « en étoile » du graphe sont redessinés autour de l'anneau (cercle ajusté sur la chaussée du prefab).
   - **Guidage**, en surimpression :
     - un bandeau de manœuvre avec pictogramme (mêmes dessins que l'appli), distance et consigne, une bande « Direction Paris », une bande « puis… » ; « Suivez la route » au-delà de 2 km ; gris « Hors itinéraire » ;
     - une pastille « distance · durée » sous le camion.
   - **Zone sûre** : `x 0,25–0,75`, `y 0,29–0,71`. Tout ce qui doit être lu y reste, car c'est la partie que montrent tous les écrans GPS connus. La carte, elle, couvre toute la texture.

Les éléments que le jeu dessine sur son écran GPS (panneau de limitation, heure…) restent par-dessus.

### Grande lisibilité (par défaut)

L'écran de cabine est petit et vu de loin : environ 300 px de large sur un écran 1080p en vue cabine. Le mode « Grande lisibilité » est donc actif par défaut :

- bandeau de manœuvre sur une seule carte, environ deux fois plus grand : pictogramme de 118 px (72 avant), distance jusqu'à 84 px (46), consigne jusqu'à 40 px (23), avec la direction si elle tient ;
- pas de bandes « Direction » ni « puis » ;
- un bandeau d'informations en bas de la zone sûre, aux couleurs du thème de la carte (clair de jour, sombre de nuit) : vitesse et panneau de limitation à gauche ; heure d'arrivée (heure du jeu) et distance restante à droite, ou l'heure du jeu sans guidage. Pendant une course VTC, il laisse la place au bandeau de la course (client, prix, destination, heure d'arrivée) ;
- aucun texte sous 26 px (texture de 1024), en Semibold ou Bold ; même règle à 30 px pour le téléphone, qui suit le même thème jour / nuit (`server/cabin-ui.js`) ;
- carte rapprochée (× 1,6 sur voie rapide, × 1,8 ailleurs), sans jamais sortir la prochaine manœuvre de la vue ; camion un peu plus haut (61,5 % de la texture) ;
- routes, itinéraire, camion et repères environ 1,4 fois plus épais ;
- tout reste dans la zone sûre.

Pour revenir à l'affichage détaillé, l'un ou l'autre suffit :

- `lisible=0` dans `roaddeck_screen.ini` (la DLL envoie `&lisible=` ; une DLL plus ancienne ne l'envoie pas, et le mode reste actif) ;
- dans l'appli : Destination et réglages > Carte > « Écran GPS en jeu : grande lisibilité » (`data/settings.json`, `POST /api/ingame {big}`).

Aperçus : `node server/test/ingame-scenes.js <dossier> --lisible 0|1`.

### Écran à l'envers (véhicules de mods)

Sur certains véhicules de mods, le modèle 3D affiche la texture de l'écran retournée (lettres à l'envers, bandeau
d'informations en haut au lieu d'en bas). Dans l'appli : Destination et réglages > Carte > « Écran GPS en jeu à
l'envers ? » > **Retourner**. Chaque appui passe au cas suivant : normal, haut-bas (le cas le plus courant),
gauche-droite, puis les deux. Le choix est retenu pour ce véhicule (marque et modèle de la télémétrie,
`ingameFlips` dans `data/settings.json`, `POST /api/ingame/view {flip: 'next'}`). Le serveur ajoute alors `MY`
et/ou `MX` à l'en-tête de la scène, et la DLL retourne l'image. Quelques véhicules connus sont retournés d'office
(`MIRROR_SCREENS` dans `server/ingame.js` : Range Rover, Sprinter 2022-2024, Polo), sauf si l'appli dit le contraire.

### Zoom et orientation depuis l'appli

Les boutons de la carte de l'appli (vue Navigation) pilotent aussi l'écran de cabine, en même temps que la tablette (`POST /api/ingame/view`, gardé dans `data/settings.json`, le dernier appareil qui agit gagne) :

- **zoom + / zoom −** : échelle fixe par paliers (0,35 · 0,5 · 0,7 · 1 · 1,4 · 2 · 2,8 · 4 m/px, de ≈ 180 m à ≈ 2 km de large dans la zone sûre), le premier appui part de l'échelle automatique du moment ; ni la vitesse ni l'approche d'une manœuvre ne la changent ensuite ;
- **boussole** : nord en haut (camion au milieu de la zone libre, flèche tournée selon le cap) ou cap en haut, comme la carte de l'appli ;
- **recentrer** : retour à l'échelle automatique (comportement par défaut) ;
- **calques** et **itinéraire** : sans effet sur l'écran de cabine.

Sans appui sur ces boutons, rien ne change (échelle automatique, cap en haut). Aperçus : `--zoom <m/px>` et `--nord` de `ingame-scenes.js`.

### HUD du pare-brise affiché ou masqué depuis l'appli

Le bouton **HUD pare-brise** (sous les boutons de la carte, vue Navigation) affiche ou masque en direct le HUD vitesse projeté sur le pare-brise par le mod RoadDeck HUD (non publié). L'état est gardé dans `data/settings.json` (`ingameHud`) et diffusé à tous les appareils ; le dernier qui appuie gagne. Par défaut, le HUD est affiché.

- **Mod HUD** : l'UI du HUD se termine par une image plein cadre, `/material/ui/roaddeck_hud/mask.mat`. Elle pointe vers une 2e texture « signature » de **1008 × 16** px (`B8G8R8A8_UNORM_SRGB`, 1 mip), entièrement transparente dans le mod. Sans la DLL, le HUD s'affiche donc comme avant. Seule la bande HUD est couverte : l'écran GPS de la W124 n'est pas touché.
- **DLL** : quand le jeu crée cette texture, la DLL la remplace par une texture partagée (comme l'écran GPS) et la remplit :
  - en transparent quand le HUD est affiché ;
  - en noir opaque quand il est masqué : le noir est invisible sur le verre au matériau additif.
- **Serveur** : `POST /api/ingame/view {hud: true|false}`. L'état part dans l'en-tête `X-RoadDeck-Hud: 1|0` de `scene.txt`. Si aucun écran GPS RoadDeck n'est chargé, la DLL lit `GET /ingame/hud.txt` (`RDH1 1|0`) environ 3 fois par seconde.
- **Repli** : si le serveur est injoignable (2 échecs de suite) ou s'il est trop ancien (pas d'en-tête), le HUD est réaffiché.
- **Journal** : `HUD du pare-brise branche (texture masque 1)`, puis `HUD du pare-brise masque` / `affiche` à chaque changement.
- **Test hors jeu** : `hooktest.exe hud <url scene.txt> <secondes> [ecran]` affiche les changements d'alpha du masque relu par le « jeu » pendant que l'on bascule l'état sur le serveur (par exemple `0>255>0`).

### Téléphone du mode VTC et raccourcis Accepter / Refuser

Le mod RoadDeck HUD (non publié) pose, dans la W124, un téléphone sur support pincé sur l'aérateur gauche de la planche. Son écran affiche l'appli chauffeur RoadDeck VTC (`docs/vtc.md`) en direct.

- **Mod HUD** : la dalle du téléphone (6,6 × 13 cm) a un matériau 3D `eut2.unlit.tex` qui pointe directement vers `/vehicle/truck/upgrade/roaddeck_hud/phone.tobj`, sans passer par l'UI. C'est une 3e texture « signature » de **512 × 1008** px (`B8G8R8A8_UNORM_SRGB`, non compressée, chaîne de mips complète). Sans la DLL, on y voit une image d'attente « RoadDeck VTC – en attente du plugin ».
- **DLL** : la texture est reconnue en 512 × 1008 ou en 256 × 504 (qualité des textures réduite), avec 1 mip ou la chaîne complète. Un fil dédié lit `GET /ingame/phone.txt?w=512&h=1008` (scène RDS1 portrait, même moteur de rendu que l'écran GPS) jusqu'à 5 fois par seconde. Il ne redessine et ne renvoie l'image au GPU que si la scène a changé, puis régénère les mips.
- **Hors ligne** : serveur injoignable, route absente (404) ou réponse qui n'est pas du RDS1. Le téléphone affiche alors « RoadDeck VTC – hors ligne » avec la cause, et la DLL réessaie toutes les 2 s.
- **Raccourcis** : un 3e fil lit le clavier toutes les 20 ms (`GetAsyncKeyState`). Seul l'appui compte (front montant) : une touche maintenue n'envoie qu'une action, et deux actions sont espacées d'au moins 400 ms. Rien n'est envoyé si la fenêtre du jeu n'est pas au premier plan. L'action part en `POST /api/vtc/accept` ou `/decline` (corps `{"source":"raccourci"}`) sur ce fil, jamais dans le rendu du jeu, puis le téléphone se met à jour tout de suite.
  - Par défaut : **pavé numérique +** pour accepter et **pavé numérique −** pour refuser. Dans ETS2, ces touches ne servent qu'à la caméra de développement, inactive en jeu normal. Vérifiez quand même dans Options > Commandes qu'elles ne sont liées à rien.
  - **Bouton du volant** : `accept_joy=1:5` dans `[vtc]` (manette 1, bouton 5, numéros de `joy.cpl`). Le bouton est lu directement par la DLL (`joyGetPosEx`), sans logiciel tiers. Choisissez un bouton libre dans ETS2, sinon il agit aussi dans le jeu. Autre solution : faire émettre la touche Num+ par le logiciel du volant (G HUB, Thrustmaster, Fanatec, JoyToKey).
- **Réglages** (`roaddeck_screen.ini`, section `[vtc]`) : `phone_url`, `api_url`, `phone_fps`, `phone_flip`, `hotkeys`, `focus_only`, `accept_key`, `decline_key`, `accept_joy`, `decline_joy`. Les adresses vides reprennent le serveur de `url`.
  - `phone_flip=1` retourne l'image si elle apparaît à l'envers en jeu.
- **Journal** : `telephone VTC branche (texture 512x1008, 10 mip(s) demande(s), n. 1)`, `telephone VTC : scene du serveur affichee`, puis `VTC : accepter (raccourci) -> HTTP 200` à chaque action.
- **Tests hors jeu** :
  - `hooktest.exe phone <url scene.txt> <png> [s]` : texture partagée, image du serveur relue, pas de réécriture tant que la scène ne change pas, variante 256 × 504, variante 512 × 1008 à 3 mips ignorée, écran GPS toujours reconnu.
  - `hooktest.exe touches <url scene.txt>` : appuis simulés (le vrai clavier n'est pas touché), une seule action pour un appui maintenu, aucune action si la fenêtre du jeu n'est pas au premier plan, requêtes directes.
  - `hooktest.exe phoneoff <png> <0|404|1>` : écran hors ligne.

### Un écran physiquement plus grand ?

La taille de l'écran est celle du modèle 3D de chaque intérieur. `/ui/gps.sii` n'est qu'une fenêtre de 256 × 256 qui montre le centre de `bare_map`, et aucun réglage du jeu ne l'agrandit. Le seul levier du jeu est le champ de vision (FOV) de la caméra intérieure, qui grossit tout.

La voie diffusable serait un accessoire « tablette RoadDeck » fait maison :

- un quad avec cadre, comme l'écran de la W124 dans `mod-hud/tools/gen_models.py` (`gps_pieces`) ;
- son matériau pointe directement vers `screen.tobj`, donc la texture entière à pleine résolution, sans UI (à vérifier en jeu) ;
- il est proposé à l'atelier dans un slot d'intérieur existant, par de **nouveaux** fichiers `def/vehicle/truck/<camion>/accessory/<slot>/…` ; aucun `data.sii` de camion n'est écrasé, au contraire du HUD qui passe par `defaults[]`.

Le coût est surtout le placement camion par camion :

- locators relevés dans le `.pmg` de chaque intérieur ;
- essais en jeu pour ne masquer ni la route ni les instruments ;
- environ 1 jour pour le premier camion, puis 1 à 2 h par intérieur, soit 3 à 5 jours pour la gamme SCS ;
- à refaire pour chaque nouveau camion.

Un écran deux fois plus grand en largeur, soit 4 fois la surface (≈ 30 × 19 cm), masquerait une bonne part du pare-brise.

Rendu dans la DLL : Direct2D anticrénelé (`D2D1_ANTIALIAS_MODE_PER_PRIMITIVE`), texte DirectWrite en niveaux de gris (le ClearType ne convient pas à une texture affichée en perspective). Police : **Inter**, la police de l'appli (`web/fonts`, SIL OFL 1.1), figée en trois graisses par `tools/make_fonts.py` et intégrée à la DLL (chargée en mémoire par DirectWrite, Windows 10 1703 et +). À défaut : Segoe UI Variable, puis Segoe UI.

## Manifest du mod

`manifest.sii` suit le format SCS `SiiNunit { mod_package : .rd_screen { … } }`. Chaque morceau d'un nom d'unité SII fait **12 caractères au plus** (a-z, 0-9, _) : l'ancien nom `.roaddeck_screen` (15) était refusé (« The unit name '_nameless.roaddeck_screen' is in wrong format » dans game.log) et le gestionnaire de mods affichait « RoadDeck_Screen » sans version ni auteur. `build_mod.py` vérifie maintenant ce nom.

## Construire

Il faut Visual Studio 2026 (cl), Python 3 avec Pillow et fontTools (`pip install pillow fonttools brotli`), et Node.js. Sans fontTools, la DLL est compilée sans Inter (Segoe UI).

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1                       # tout + tests + paquet
powershell -ExecutionPolicy Bypass -File build.ps1 -TestUrl http://127.0.0.1:8197/ingame/scene.txt   # serveur de test
powershell -ExecutionPolicy Bypass -File build.ps1 -SansTests
```

Le script produit, dans `build/` (rien n'est installé dans le jeu) :

- `RoadDeck_Screen.scs` : le mod classique, environ 42 Ko ;
- `workshop/` : la même chose au format Steam Workshop (`versions.sii` + `universal/`) ;
- `RoadDeck_Screen_<version>.zip` : le paquet joueur (mod, `plugin/roaddeck_screen.dll`, `roaddeck_screen.ini`, `Installer.bat`, `install.ps1`, `LISEZMOI.txt`) ;
- `test_texture_relue.png` : l'image lue par le « jeu » simulé du banc d'essai ;
- `preview/` : les aperçus.

Tests hors jeu :

- `plugin/build/hooktest.exe hook <url> <png>` : chaîne complète avec un faux jeu D3D11 :
  - texture ordinaire intacte ;
  - texture signature partagée ;
  - image d'attente présente dès la création, puis image RoadDeck ;
  - deuxième écran ;
  - retour à l'état d'origine après l'arrêt.
- `hooktest.exe render <scene.txt> <png>` : aperçu d'une scène.
- `hooktest.exe bench` : coût du hook.
- `hooktest.exe drawbench <scene.txt>` : temps de dessin d'une scène (2 à 5 ms en 1024 × 1012).
- `node server/test/ingame.js` : scène bien formée, guidage sur un vrai itinéraire dans Paris, camion dans la zone sûre, plus les scènes de référence ci-dessous : itinéraire dessiné et lisse (moins de 25° de virage par sommet), 1 à 3 ms par scène.
- `node server/test/ingame-scenes.js <dossier>` : scènes de référence (autoroute, sortie, échangeur, rond-point en ville, rues de Paris, conduite libre), reprises dans les aperçus.

## Protocole du premier essai en jeu

1. **Serveur.** Redémarrez le serveur RoadDeck (`stop.bat`, puis `start.bat`) : la route `/ingame/` est nouvelle.
   - Contrôle : `http://127.0.0.1:8080/ingame/scene.txt` commence par `RDS1 1024 1012`.
   - `http://127.0.0.1:8080/ingame/info` montre le nombre de requêtes.
2. **Installation.** Jeu fermé, décompressez `build/RoadDeck_Screen_1.0.0.zip` et lancez `Installer.bat`. Il copie :
   - la DLL dans `C:\Games\Euro Truck Simulator 2\bin\win_x64\plugins` ;
   - le `.scs` dans `Documents\Euro Truck Simulator 2\mod`.
   - Vous pouvez aussi copier ces deux fichiers à la main.
3. **Lancement.**
   - Lancez le jeu en DirectX 11 (réglage par défaut).
   - Activez « RoadDeck Screen » dans le gestionnaire de mods. Il ne touche pas aux fichiers de RoadDeck HUD et peut se placer n'importe où par rapport à lui.
   - Acceptez le message « fonctions avancées du SDK ».
4. **Vérification à l'écran.**
   - Chargez le profil, passez en vue cabine et regardez l'écran GPS.
   - **Sans destination :** carte RoadDeck en cap en haut, camion (flèche orange sur pastille blanche), pastille « RoadDeck ».
   - **Avec une destination choisie sur le téléphone :** bandeau vert de manœuvre et pastille « 12 km · 14 min ».
   - Sur la W124 de RoadDeck HUD, l'écran du HUD utilise aussi `bare_map.mat` : il doit afficher la même carte.
5. **Lecture de `Documents\Euro Truck Simulator 2\game.log.txt`, jeu quitté.** Lignes attendues, dans l'ordre :
   ```
   [zipfs] RoadDeck_Screen.scs: Created, … entries
   loading 'roaddeck_screen' '…/bin/win_x64/plugins/roaddeck_screen.dll'
   [RoadDeck Screen] version 1.0.0 (eut2) : serveur http://127.0.0.1:8080/ingame/scene.txt, 10 images/s, ecran 1024x1012
   [RoadDeck Screen] hook D3D11 pose ; en attente de l'ecran GPS (mod RoadDeck Screen actif ?)
   [RoadDeck Screen] peripherique D3D11 de RoadDeck cree sur <votre carte graphique>
   [RoadDeck Screen] texture partagee 1024x1012 BGRA avec mips prete
   [RoadDeck Screen] ecran GPS RoadDeck branche (texture signature 1)
   [RoadDeck Screen] police : Inter, zoom 100 %, grande lisibilite oui
   [RoadDeck Screen] serveur RoadDeck joint : … commandes de dessin
   ```
   Ce qu'il faut repérer :
   - les `<ERROR>` ou `<WARNING>` qui citent `roaddeck_screen`, `bare_map`, `screen.tobj` ou `screen.dds` ;
   - `texture proche de la signature non reconnue` : le jeu a chargé la texture autrement (qualité des textures réduite, mips…). La ligne donne sa description exacte ; il suffira d'adapter `is_signature`.
   - `le jeu n'utilise pas Direct3D 11` : le jeu tourne en OpenGL.
   Le même journal est écrit dans `%LOCALAPPDATA%\RoadDeck\roaddeck_screen.log`.
6. **Diagnostic d'après l'écran.**
   - **Message « plugin non installé »** : la texture signature a bien été chargée, mais le plugin ne l'a pas remplacée. Soit la DLL est absente, soit la texture a été créée avant le chargement des plugins. Dans le second cas, `game.log` n'a pas de ligne « ecran GPS RoadDeck branche ».
   - **Carte du jeu toujours visible** : le mod n'est pas actif, ou un autre mod remplace `bare_map.mat` au-dessus de lui.
7. **Retour arrière.** Désactivez le mod et supprimez `roaddeck_screen.dll` (ou lancez `Desinstaller.bat`).

## Compatibilité

- **Camions SCS** : tous, par `/ui/gps.sii` et les UI propres à chaque intérieur. Elles utilisent toutes `bare_map.mat` (relevé dans `ui/gps.sii` et `ui/dashboard/scania_2025_gps.sii` de 1.62).
- **Camions de mods** : tous ceux dont l'écran GPS réutilise une UI GPS du jeu ou l'image `bare_map.mat`, c'est-à-dire le cas courant.
  - Une UI de mod qui dessine sa propre carte avec un autre matériau ne serait pas touchée. Stratégie : ajouter au mod une copie de ce matériau pointant vers `screen.tobj` (un fichier texte de 6 lignes, sans rien redistribuer).
  - Les véhicules sans écran (W124…) reçoivent l'écran de RoadDeck HUD, qui affiche aussi `bare_map.mat`.
- **Autres mods**
  - Un seul fichier de base est remplacé.
  - Les mods de GPS restylé (Google Maps / Waze…) modifient surtout les couleurs et les icônes de la carte du jeu, qui n'est plus affichée. Placez RoadDeck Screen au-dessus.
  - Un mod qui remplace lui aussi `bare_map.mat` entre en conflit : le plus haut dans la liste gagne.
- **Mises à jour du jeu**
  - Rien à reconstruire tant que SCS garde `bare_map.mat` et le format `.tobj` des conversion tools 2.21.
  - Le manifest déclare `1.62.*`. La version Workshop est « universal ».
- **ATS** : même mécanisme (le plugin accepte ATS), mais non vérifié.
- **Rendu**
  - DirectX 11 seulement : en OpenGL, le plugin ne fait rien et le journal le dit.
  - Le moteur est encore en DX11 d'après SCS ; un rendu DX12 demanderait un autre plugin.
- **Multijoueur**
  - Le mod est `mp_mod_optional: true` (Convoy).
  - TruckersMP : non pris en charge et non testé. Leur règlement interdit les outils qui changent le gameplay, et les hooks D3D sont une zone grise : à n'utiliser qu'en solo, sauf accord de leur équipe.

## Diffuser

Côté légal :

- Le mod ne contient aucun fichier du jeu : `bare_map.mat` est réécrit, l'image d'attente et l'icône sont générées.
- La carte affichée vient du serveur RoadDeck, qui la génère depuis les fichiers du joueur.

Ce qui reste à faire avant une publication :

1. **Essai en jeu** (protocole ci-dessus) sur plusieurs camions et cartes graphiques, avec plusieurs réglages de qualité des textures et de mise à l'échelle.
2. **Steam Workshop**
   - Le dossier `build/workshop` s'envoie avec le SCS Workshop Uploader.
   - Le Workshop ne distribue que le `.scs` : la DLL et RoadDeck se téléchargent à part, par une release GitHub avec le zip joueur.
3. **Release GitHub**
   - Licence à choisir (le SDK SCS est sous licence de type MIT).
   - DLL non signée : prévoir la vérification VirusTotal et les sommes SHA-256 dans la release.
4. **RoadDeck lui-même** doit être distribuable : serveur Node et génération de la carte depuis les fichiers du joueur (`server/tools/build-map.js`, qui dépend de ts-map sous licence MIT).
5. **Documentation** : faire relire `LISEZMOI.txt` par un joueur qui ne connaît pas RoadDeck.

Pour comparaison, WestPlay ([github.com/enes-less/WestPlay](https://github.com/enes-less/WestPlay), GPL jusqu'à 2.4.1) fait la même chose autrement :

- il écrase la texture du jeu au moment où le jeu la lie ;
- il patche localement les UI GPS du joueur ;
- il monte son `.scs` en mémoire par une signature d'octets.

RoadDeck Screen ne réutilise pas son code.
