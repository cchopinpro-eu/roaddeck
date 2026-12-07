# RoadDeck VTC : mode chauffeur

RoadDeck VTC transforme une partie d'ETS2 (pensée pour la W124 sur la carte Île-de-France, mais valable partout où la carte RoadDeck est générée) en journée de chauffeur : des demandes de course arrivent, on va chercher le client, on le dépose, il note la conduite.

| pièce | rôle |
|---|---|
| `server/vtc.js` | logique : demandes, courses spéciales, incidents, tarif, note, pourboire, comptes, persistance (`data/vtc.json`) |
| `server/vtcprofiles.js` | profils de clients, prénoms, répliques (montée, en route, dépose, incidents), catégories |
| `server/vtccareer.js` | XP, niveaux et paliers, note glissante, catégories, objectifs de la semaine, badges, records, réglages, migration v1 → v2 |
| `server/vtcsounds.js` | sons (sonnerie, portière, fin) : vrais enregistrements de portière dans `server/sounds/vtc/` (CC0), synthèse en repli |
| `server/vtcscreen.js` | dessins RDS1 : surimpression de l'écran GPS de la cabine, scène « téléphone » |
| `server/index.js` | API `/api/vtc/*`, `/ingame/phone.txt`, diffusion WebSocket, voix et sons sur le PC |
| `web/vtc.js`, `web/vtc.css` | page **VTC** de l'appli (dock) à onglets Course / Gains / Carrière / Historique, demande entrante plein écran |
| `server/tools/vtc-sim.js` | simulateur de course complète sans le jeu |
| `server/test/vtc.js` | tests (dans `test/ci.js`) |

## Déroulement d'une course

1. **En ligne** : bouton de la page VTC. Une demande arrive au bout de 12 à 40 s (sonnerie, voix sur le PC).
2. **Demande** : client (prénom, note de 4,2 à 5), lieu de prise en charge et distance d'approche, destination et longueur de la course, prix estimé, majoration éventuelle. **15 s** pour accepter (appli, téléphone de la cabine, raccourci de la DLL) ; sinon elle expire.
3. **Approche** : le guidage RoadDeck part tout seul vers le client (source `vtc` : ni mémorisé dans `nav-active.json`, ni remplacé par le guidage automatique d'une mission).
4. **Prise en charge** : arrêt à **moins de 30 m** du point (moins de 2 km/h) **et feux de détresse allumés** pendant 1,2 s : bruit de portière, « Bonjour ! Camille est à bord. Destination : … ». Le guidage repart vers la destination.
5. **Course** : la conduite est notée (voir plus bas).
6. **Dépose** : même règle (30 m, arrêt, feux de détresse). Portière, prix, pourboire, note, défis.
7. **Résumé** pendant 14 s, puis nouvelle attente.

Le client annule s'il attend plus de `max(10 min, 3 × l'estimation d'approche)`. Le chauffeur peut annuler (rien n'est payé). « Hors ligne » pendant une course : effet après la course.

### Feux de détresse

Le plugin `roaddeck_telemetry.dll` transmet déjà le canal SCS `truck.hazard_warning` (champ `hz` du paquet UDP, `lights.hazard` de l'état normalisé) : **aucune modification ni réinstallation du plugin**. Si le champ `hz` est absent du paquet (plugin ancien ou autre source), le serveur passe en repli : **un arrêt de 5 s** dans le rayon suffit ; l'appli et les écrans l'indiquent.

### Lieux des clients

- **Lieux réels** (≈ 75 %) : dépôts de sociétés de la carte générée (`data/map/depots.json`, monde actif), nommés « société + ville » (« Auchan Bagnolet », « La Poste Nogent-sur-Marne ») et centres des villes (« Centre de Vincennes »).
- **Adresses au hasard** (≈ 25 %) : un point de rue tiré sur le graphe, avec un numéro et un nom de rue génériques (« 104 boulevard Gambetta, Montreuil » : nom fictif, la carte ne connaît pas les rues).
- Le point de prise en charge ou de dépose est **accroché au bord d'une route praticable** du graphe : arête de route (pas un prefab, pas une voie non routière, pas un ferry), classe 2 à 5 de préférence (autoroute en dernier recours), à moins de 500 m du lieu.
- Approche : 250 m à 3 km à vol d'oiseau, 5 km au plus par la route. Course : 1,2 à 9 km à vol d'oiseau, 15 km au plus par la route.

### Tarif

`prix = (2,60 € + 1,15 €/km + 0,32 €/min) × majoration`, minimum 7 €, arrondi à 10 centimes.

- **Majoration** selon l'**heure du jeu** au moment de la demande : heures de pointe 7 h – 9 h 30 et 17 h – 19 h 30 (× 1,35), nuit 22 h – 6 h (× 1,2).
- Estimation : longueur et durée de l'itinéraire de la course. Prix final : distance réelle bornée (60 à 130 % de l'itinéraire) et durée réelle de conduite bornée (50 à 160 % + 1 min).

### Note du client (1 à 5 étoiles)

Départ à 5, puis :

| événement | détection | effet |
|---|---|---|
| excès de vitesse | vitesse > limitation + max(5 km/h, 10 %) pendant 3 s ; limitation de la télémétrie (`lim`), sinon celle du graphe | − 0,6 (max − 2) |
| conduite brusque | variation de vitesse sur ~0,5 s : freinage ≥ 4,2 m/s², accélération ≥ 3,2 m/s², au-dessus de 12 km/h | − 0,35 chacune (max − 1,5) |
| choc | usure cabine + châssis qui monte d'au moins 0,2 % d'un coup | − 1,2 (max − 2,5) |
| retard d'approche | au-delà de 1,5 × l'estimation + 1 min (− 0,5) ou 2,5 × + 2 min (− 1) | |

Pourboire : 10 à 20 % du prix à 5 étoiles, 3 à 8 % une fois sur deux à 4 étoiles. Le client laisse un commentaire.

### Défis (bonus)

| défi | bonus |
|---|---|
| 10 courses d'affilée sans infraction | 25 € (renouvelable) |
| 3 courses 5 étoiles d'affilée | 10 € (renouvelable) |
| 5 courses dans la journée (jour réel) | 15 € (une fois par jour) |

### Données

`server/data/vtc.json` (serveur sur le port 8080 ; `vtc-<port>.json` pour une instance de test, ou `ROADDECK_VTC_FILE`) : totaux (courses, gains, pourboires, bonus, km, notes, acceptées, refusées, expirées, annulées), séries des défis, compteur du jour, historique (300 dernières courses). Jamais publié (`server/data` n'est pas versionné).


## VTC 2 : clients, carrière, courses spéciales, vie de chauffeur

### Profils de clients (`server/vtcprofiles.js`)

Chaque client a un prénom varié, une note, un profil et une voix (voir « Voix »). Il parle à la montée, une ou deux fois au plus en route (selon le contexte : conduite brusque, excès de vitesse, avance ou retard, détour, embouteillage), et à la dépose (réplique selon la note).

| profil | quand | règle particulière |
|---|---|---|
| Classique | toujours | aucune |
| Pressé | toujours | a un rendez-vous : durée à bord (embouteillages signalés déduits) ≤ 1,25 × l'estimation et sans infraction : **+15 %** ; > 1,6 × : **−15 %** et une étoile de moins. Chronomètre sur l'appli et le téléphone |
| Touriste | toujours | demande un **passage** par un lieu remarquable de la carte (lieux de type monument, parc, hippodrome…) : étape supplémentaire dans le guidage |
| Sortie de soirée | 21 h – 5 h (jeu) | détendu, tolérant |
| Business | 6 h – 22 h | exigeant (seuils serrés), gros pourboire si 5 étoiles ; catégories Confort et Premium surtout |
| Senior | 7 h – 21 h | freinages et accélérations brusques comptent **double** |
| Famille | 7 h – 21 h 30 | 3 à 5 personnes, douceur appréciée ; Van surtout |
| Étudiant | toujours | petit budget, pourboire rare |

Pas de clichés : les répliques ne s'appuient ni sur l'âge, ni sur le genre, ni sur l'origine ; elles parlent de la course.

### Carrière (`server/vtccareer.js`)

- **XP** par course : 20 + 3/km, +15 à 5 étoiles (+5 à 4), +15 partagée, +25 longue, +20 réservation à l'heure, + profil (business, senior…), + objectifs.
- **Niveaux** : 150 XP pour le niveau 2, puis 25 de plus à chaque niveau. **Paliers** : Bronze (0), Argent (600), Or (2 000), Platine (5 000), Diamant (10 000 XP). Annonce vocale à chaque niveau et palier.
- **Note glissante** : moyenne des 50 dernières notes.
- **Catégories** : Standard (× 1), Confort (× 1,3, palier Argent, note ≥ 4,6), Van (× 1,45, Or, ≥ 4,5), Premium (× 1,9, Platine, ≥ 4,8). Suspendue si la note glissante passe sous le seuil (après 5 notes) ; chaque catégorie débloquée peut être désactivée (onglet Carrière).
- **Objectifs de la semaine** : 3 objectifs tirés de façon déterministe à partir du numéro de semaine. **Semaine réelle** (ISO, du lundi au dimanche, horloge du PC) et non semaine du jeu : le temps du jeu avance ~19 fois plus vite et une « semaine de jeu » durerait moins de 9 h de conduite, ce qui viderait les objectifs de leur sens. L'heure du **jeu** sert à ce qui se voit dans le jeu (pointe, nuit, événements, réservations).
- **Badges** (20) et **records** (meilleure course, plus longue course, meilleure journée, plus de courses en un jour, séries 5 étoiles et sans infraction).

### Courses spéciales

| type | part | règle |
|---|---|---|
| Partagée | ~12 % | deux clients, prises en charge et déposes dans l'ordre affiché (2 prises puis 2 déposes, ordre optimisé par la distance), chacun paie ~75 % d'une course seule et note séparément |
| Réservation | ~8 % | prise en charge à une **heure du jeu** (8 à 15 min réelles plus tard). À l'heure (±5 min de jeu) : +10 % ; en avance : attendre l'heure, feux de détresse allumés ; au-delà de 45 min de retard : le client annule. Pas d'autre demande qui empêcherait d'être à l'heure |
| Longue | ~7 % | 11 à 38 km (gare, aéroport, autre ville) |
| Événements | heure du jeu | **sortie de concert / de match** près d'une salle ou d'un stade de la carte (22 h 30 – 0 h 30), **grève RER** certains jours (6 h – 10 h, 16 h – 20 h) : demande et majoration en hausse. **Pluie** : seulement si la télémétrie fournit la pluie (champ `rain`) ; le plugin actuel ne la donne pas, donc **aucune pluie inventée** |

### Incidents (rares, ~14 % des courses)

| incident | déroulé | équité |
|---|---|---|
| Client malade | « Arrêtez-vous dès que possible » : arrêt + feux de détresse ; quelques secondes, puis on repart | arrêt en moins de 60 s : **+3 €** et badge Ange gardien ; le freinage demandé n'est pas compté comme brusque ; plus de 150 s : une étoile de moins |
| Changement de destination | le client change d'avis en route | nouveau guidage, **prix recalculé** (distance faite + nouvel itinéraire), annoncé |
| Client absent | personne au point | attente max **3 min** (compte à rebours) puis annulation avec **frais d'annulation 6 €** (moins commission) ; s'il arrive pendant l'attente, aucune pénalité de retard |
| Objet oublié | révélé après la dépose | une **petite course retour** est proposée (rapporter l'objet, pourboire) |
| Embouteillage | quasi-arrêt prolongé loin d'un arrêt (hors frein de parking, feux de détresse, pause) | message « embouteillage signalé, recalcul », le client est prévenu, le temps perdu n'est pas reproché au chauffeur (pressé) ; aucun trafic inventé, seulement ce que fait le camion |

### Vie de chauffeur : comptes, carte de chaleur, temps de service

- **Carburant réel** : baisse du niveau de carburant de la télémétrie pendant la course (pleins ignorés) ; à défaut, consommation moyenne du jeu (`fuelAvgConsumption`) × distance ; à défaut, 9 L/100 km (marqué « estimé »).
- **Réglages** (onglet Gains) : prix du litre (1,85 €), commission de la plateforme (20 % du prix des courses, pas des pourboires), frais du véhicule (0,06 €/km), seuils de pause.
- **Net** = prix + pourboire + bonus − commission − carburant − frais, par course, par jour (réel), par semaine (réelle), au total.
- **Carte de chaleur** (onglet Course) : demande autour du camion par cases de 900 m (lieux, heure du jeu, événements), cases plates en 4 niveaux d'orange sur le fond de carte généré ; ni flou ni halo. `GET /api/vtc/heat`.
- **Temps de service** : temps de conduite réel en ligne. Pause **conseillée** après 2 h (rappel vocal, toutes les 30 min), **obligatoire** après 4 h (plus de demandes) ; une pause de 15 min (en pause ou hors ligne, à l'arrêt) remet le compteur à zéro. Bouton « Prendre une pause ».

### Voix et sons

- **Ordre** à la montée : ouverture de la portière → petit délai (0,45 s : le client s'installe) → fermeture → bonjour du client → consigne du GPS ; à la dépose : au revoir du client → ouverture → délai → fermeture → bilan de l'appli. Même enchaînement dans l'appli (WebAudio). **Cause du client muet (corrigée)** : la première consigne du GPS après la montée est « urgente » et vidait toute la file de la voix PC, y compris la portière et la phrase du client mises juste avant. Les sons et répliques du client sont maintenant **protégés** (`keep`) : une consigne urgente passe devant les autres messages mais ne les efface plus. Vérifié par `vtc-sim --voix-test` (lecture à blanc, horodatée).
- **Voix du client** distincte du GPS (Piper `siwis-medium`), tirée par client et gardée toute la course (`server/vtcprofiles.js`, `clientVoice`) : femmes `upmc-medium#jessica`, `siwis-low` et 7 locuteurs de `mls-medium` (13658, 3060, 6381, 11875, 13611, 12899, 10620) ; hommes `tom-medium`, `upmc-medium#pierre`, `gilles-low` et 6 locuteurs de `mls-medium` (5525, 4699, 2825, 753, 10065, 1817). Timbre et débit variés par profil (pressé plus rapide, senior plus lent) par décalage de la fréquence d'échantillonnage (± 15 %).
- **Choix des locuteurs mls** (07/12, 125 locuteurs, genre et qualité non documentés) : une phrase de client par locuteur, puis trois pour les 52 meilleurs, mesurées : hauteur moyenne F0 (hommes 94 à 122 Hz, femmes 163 à 221 Hz ; entre 125 et 160 Hz, genre ambigu : écarté), bruit de fond entre les mots (gardés : sous -55 dB), débit (gardés : 3,5 à 5,4 syllabes/s ; voix de référence 4,2 à 5,6), stabilité de la hauteur. Écartés : souffle ou fond audible (62, 1989, 27, 2776…), débit traînant (7150, 2033, 62) ou précipité (1243, 3270, 3204), hauteur instable (8582, 9242, 12512). Les voix MLS sont peu nombreuses côté hommes.
- **Portière** : vrais enregistrements **CC0** (BigSoundBank, Joseph Sardin) livrés dans `server/sounds/vtc/` (détails : `server/sounds/vtc/LISEZMOI.md`, crédits : `THIRD_PARTY.md`) : `door-open.wav` (ouverture, n° 1524, 1,06 s) et `door.wav` (fermeture entendue **de l'intérieur**, n° 0655, 0,43 s). Mono 16 bits 48 kHz, fondus de 4 ms et 120 ms, niveau aligné sur la voix de Piper (puissance max sur 100 ms : 0,33 pour la fermeture comme une phrase, 0,21 pour l'ouverture, plus discrète ; crête -2,4 et -1 dBFS). Servis à l'appli par `GET /api/vtc/sound/door-open.wav` et `door.wav`. **Repli** : sans `door.wav`, la synthèse de `vtcsounds.js` (ouverture et fermeture en un seul son) ; `ring.wav` et `done.wav` peuvent aussi être déposés là. Rien n'est téléchargé automatiquement.

### Données et migration

`data/vtc.json` passe en **version 2** au premier démarrage : copie `vtc.v1.bak.json`, totaux, séries, historique **conservés** ; carrière (XP, notes, badges), jours et records reconstruits depuis l'historique ; les anciennes courses n'avaient ni commission ni carburant : leur net est leur total (« avant v2 » dans l'historique). Nouveaux champs : `career`, `week`, `days` (120 jours), `settings`, `service`, `bookings`.

### Nouvelles API

| requête | corps | effet |
|---|---|---|
| `POST /api/vtc/pause` | `{ on }` | pause (aucune demande) |
| `POST /api/vtc/settings` | `{ fuelPrice?, commissionPct?, feePerKm?, pauseAdviseH?, pauseForceH?, pauseMinMin?, cats?: { confort: false } }` | réglages |
| `POST /api/vtc/booking/cancel` | `{ id }` | annule une réservation |
| `POST /api/vtc/request` | `{ kind?, profile?, category?, incident? }` | demande de test (PC seulement) |
| `GET /api/vtc/heat` | | carte de chaleur `{ cell, cells: [[x, z, 0..1]], events, truck }` |
| `GET /api/vtc/history` | | historique complet |
| `GET /api/vtc/sound/(ring\|door-open\|door\|done).wav` | | sons |

L'état (`GET /api/vtc`) gagne : `offer.kind/category/clients/stops/booking`, `ride.kind/category/clients/stops/next/incident/line/presse/jam/booking`, `week`, `career`, `finance`, `service`, `events`, `demand`, `bookings`, `onBreak`.

## Interfaces

- **Appli (page VTC du dock)** : interrupteur En ligne / Hors ligne, gains du jour, course en cours (client, consigne d'arrêt, distance restante, étapes, infractions, « Voir le guidage », « Annuler la course » à confirmer), résumé de fin (total, étoiles, commentaire, détail du prix), note moyenne, nombre de courses, taux d'acceptation, gains totaux, défis, historique. La **demande entrante** s'affiche en plein écran au-dessus de toutes les vues, avec compte à rebours, Accepter / Refuser. Sonnerie et portière par WebAudio, sauf sur le PC quand la voix PC est active (elle les joue déjà).
- **Voix sur le PC** (`pcvoice.js`, en direct seulement, réglage « voix sur le PC ») : nouvelle demande (avec sonnerie), course acceptée, arrivée au client et à destination (« arrêtez-vous et allumez les feux de détresse »), client à bord (avec portière), fin de course (prix, pourboire, note, défi). Pendant une course, le GPS n'annonce ni « C'est parti » ni « Vous êtes arrivé » (`web/announcer.js`) : le VTC le dit à sa façon.
- **Écran GPS de la cabine** (`/ingame/scene.txt`) : rien de changé hors course. Demande entrante et fin de course : carte au centre de la zone sûre. Approche et course : carte « client » en bas de la zone sûre (étiquette CLIENT / À BORD, prénom, ★ note, prix, puis destination · distance · heure d'arrivée, ou la consigne « Allumez les feux de détresse » en jaune) ; le camion remonte au-dessus. Le bandeau de manœuvre et la carte restent ceux du GPS.

## Contrat pour la phase 2 (téléphone 3D et raccourcis de la DLL)

### Scène du téléphone

`GET /ingame/phone.txt?w=512&h=1008` (défaut 512 × 1008, portrait ; toute taille de 64 à 2048 × 4096). Réponse `text/plain`, format **RDS1** (décrit en tête de `server/ingame.js`), même moteur de dessin que l'écran GPS. Le contenu ne change que si l'état change (compte à rebours à la seconde, heure du jeu à la minute) : la DLL peut ne redessiner que si le texte diffère.

Écrans : hors ligne, attente (« Recherche de courses… » et défis), demande (prix, client, prise en charge, destination, compte à rebours, boutons Refuser / Accepter), approche et course (consigne du GPS ou consigne d'arrêt, étapes, infractions), fin (total, étoiles, commentaire, détail du prix, gains du jour).

Aperçu hors jeu : `node server/test/vtc.js --out <dossier>` écrit `vtc_phone_*.txt`, puis `mod-screen/plugin/build/hooktest.exe render <scène> <png> 512 1008`. Le simulateur (`--scenes <dossier>`) enregistre aussi les scènes cabine et téléphone d'une vraie course.

### Actions

Requêtes HTTP `POST`, corps JSON facultatif, réponse JSON `{ ok, error?, vtc }` (`vtc` : état complet ci-dessous). Code 200 si l'action a eu lieu, 409 sinon (aucune demande en attente, demande périmée…).

| requête | corps | effet |
|---|---|---|
| `POST /api/vtc/accept` | `{ id?, source? }` | accepte la demande en cours (`id` : refus si ce n'est plus la même) |
| `POST /api/vtc/decline` | `{ id?, source? }` | refuse la demande en cours |
| `POST /api/vtc/online` | `{ on: true\|false }` | en ligne / hors ligne (hors ligne pendant une course : après la course) |
| `POST /api/vtc/cancel` | | annule la course en cours (non payée) |
| `POST /api/vtc/guide` | | relance le guidage de la course |
| `POST /api/vtc/request` | | demande immédiate (tests ; depuis le PC seulement, sinon 403) |
| `GET /api/vtc` | | état complet |

`source` (« appli », « clavier », « manette »…) n'est utilisé que pour le journal. La DLL `roaddeck_screen.dll` appelle `/accept` et `/decline` sur raccourci (`[vtc]` de `roaddeck_screen.ini`).

### État (`GET /api/vtc`, message WebSocket `{ t: 'vtc' }`)

Diffusé à chaque changement et une fois par seconde pendant une demande ou une course.

```text
{ t: 'vtc', v, brand: 'RoadDeck VTC', on, phase: 'offline'|'idle'|'request'|'pickup'|'ride'|'done', afterRide, hazardKnown,
  offer: { id, client: { name, full, rating }, pickup: { name, kind: 'lieu'|'centre'|'adresse', x, z, city },
           dest: {…}, approachM, approachS, tripM, tripS, price, surge, expiresIn, ttl } | null,
  ride:  { id, step: 'pickup'|'ride', client, pickup, dest, est, surge, hint: ''|'approach'|'stop'|'hazard'|'wait', near,
           ev: { speeding, brake, accel, crash, late }, km, elapsedS, remM, remS, guided } | null,
  last:  course terminée (phase done) : { id, at, client, rating, pickup, dest, km, min, fare, detail, surge, tip, bonus,
           bonuses, total, stars, comment, ev, cancelled? } | null,
  today: { rides, earnings, tips, km, rating }, totals: { rides, earnings, tips, bonuses, km, rating, cancelled, acceptRate },
  challenges: [ { id, label, goal, reward, progress, done? } ], history: [20 dernières courses] }
```

`hint` : `approach` (à moins de 120 m), `stop` (dans le rayon, pas arrêté), `hazard` (arrêté, feux de détresse éteints), `wait` (conditions remplies, montée ou descente en cours).

## Essayer sans le jeu

```powershell
cd server
node tools/vtc-sim.js                          # course complète sur un serveur de test (8095 / UDP 30015), ~3 min
node tools/vtc-sim.js --exces --choc            # avec un excès de vitesse et un choc
node tools/vtc-sim.js --sans-warnings           # télémétrie sans feux de détresse : repli arrêt de 5 s
node tools/vtc-sim.js --garder --attente 12     # puis http://127.0.0.1:8095/#vtc pour voir l'appli
node tools/vtc-sim.js --scenario tout           # normal, presse, partagee, reservation, touriste, longue, malade,
                                                # destination, absent, objet, bouchon, carburant, niveau
node tools/vtc-sim.js --voix-test               # voix PC à blanc : ouverture -> fermeture -> bonjour -> GPS, au revoir -> portière
node test/vtcsounds.js                          # sons de portière (format, niveau), séquence, voix des clients
node test/vtc.js                                # tests (aussi dans node test/ci.js)
```

Le simulateur envoie de faux paquets UDP du plugin (W124, position le long de l'itinéraire du guidage, 20 par seconde, `--vitesse` fois plus vite que la vitesse annoncée), s'arrête au point, allume les feux de détresse et vérifie que la course va jusqu'au résumé. Le serveur principal n'est pas touché.

En mode Démo (sans le jeu, serveur normal), le camion de démo suit aussi l'itinéraire d'une course acceptée et allume ses feux de détresse à l'arrivée.

## Activer

Redémarrer le serveur RoadDeck (`stop.bat` puis `start.bat`) : nouvelles routes et nouvelle page. Recharger l'appli sur la tablette (le service worker passe à `roaddeck-v12-vtc2`). Rien à installer dans le jeu.
