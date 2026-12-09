# Pack « Auto-école » : leçons et examen

Un moniteur (ou un examinateur) monte à bord. Il commente la conduite à la voix, relève les fautes et rend un bilan noté. L'examen suit un parcours guidé et se conclut par **Reçu** ou **Ajourné**, sur un barème inspiré de l'examen du permis.

Il est **désactivé par défaut** (page **Packs** de l'appli, `POST /api/modules {id: 'autoecole', on: true}`). Coupé en cours de séance : arrêt silencieux, guidage de l'examen arrêté, page masquée.

| pièce | rôle |
|---|---|
| `server/autoecole.js` | séances, parcours d'examen, contrôles, barème, phrases du moniteur, persistance (`data/autoecole.json`) |
| `server/extras-screen.js` | scène RDS1 du téléphone en cabine (`autoecoleScene`) |
| `server/extras.js` | branchement : boucle, API `/api/autoecole/*`, voix du moniteur, carnet de bord |
| `web/extras.js`, `web/extras.css` | page **Auto-école** de l'appli (dock) |
| `server/test/autoecole.js` | tests (dans `test/ci.js`) |
| `server/tools/extras-sim.js` | simulateur sans le jeu (`--scenario autoecole`) |

## Leçon

Conduite libre, avec ou sans itinéraire. Le moniteur dit bonjour, relève les fautes, donne des conseils (« Regardez loin devant vous. ») et félicite de temps en temps. **Terminer** donne un bilan noté avec des conseils ciblés, sans verdict.

## Examen

1. **Parcours** : une boucle tirée dans le graphe autour du camion. Le camion va à l'étape 1, puis à l'étape 2 (0,8 à 2,2 km chacune), puis revient près du départ : 9 km au plus. Sur une trentaine de tirages, on garde le parcours le plus riche en virages et ronds-points (au moins quatre manœuvres), en évitant les bretelles rapides. Les étapes sont raccourcies si le réseau ne s'y prête pas.
2. **Guidage** : le GPS RoadDeck guide chaque étape (source `autoecole` : il ne remplace ni une course VTC ni une tournée).
3. **Freinage d'urgence** : après 90 s de conduite (ou sur le bouton de l'appli), à plus de 40 km/h et loin d'une manœuvre : « Stop ! Freinage d'urgence ! ». Le temps de réaction et la distance d'arrêt sont comparés à la distance théorique (1 s de réaction + freinage à 6,5 m/s²).
4. **Arrêt final** : « Arrêtez-vous sur le côté et serrez le frein de stationnement. » Le résultat tombe 1,5 s après l'arrêt frein serré (sans frein de stationnement après 8 s : 1 point de moins).
5. **Résultat** : « Félicitations, vous êtes reçu ! Vous obtenez vingt-sept points sur trente et un. » ou « Je suis désolé, vous êtes ajourné. Faute éliminatoire : choc. ». Le détail par compétence et les conseils s'affichent dans l'appli. L'examen dure 25 min au plus.

## Barème

31 points répartis en six compétences ; **reçu à 20 points et sans faute éliminatoire**.

| compétence | points | fautes relevées |
|---|---|---|
| Maîtrise du véhicule | 7 | freinage ou accélération brusque (- 1), frein de stationnement oublié (- 1), léger contact (- 3), **choc dont on est responsable** (- 7, **éliminatoire** à l'examen) |
| Vitesse | 6 | léger dépassement (> 3 km/h, - 1), excès (> 10 km/h, - 3), **grand excès** (> 25 km/h, **éliminatoire**) |
| Clignotants et feux | 6 | clignotant oublié ou du mauvais côté (- 2 ; rond-point : - 1), feux éteints la nuit (- 3) |
| Intersections et ronds-points | 6 | entrée dans un rond-point au-dessus de 35 km/h (- 2), virage pris à plus de 35 km/h (- 1), **feu rouge grillé** (- 6, **éliminatoire** à l'examen) |
| Freinage et distance d'arrêt | 4 | réaction > 1,2 s (- 1) ou > 1,8 s (- 2), distance > 115 % (- 1) ou > 140 % (- 2) de la théorie |
| Comportement | 2 | itinéraire perdu trois fois ou plus (- 1), **circulation à contresens** (- 2, **éliminatoire** à l'examen), bande d'arrêt d'urgence (- 1) |

Une faute de vitesse n'est comptée qu'une fois par niveau et par épisode (tenue 2 s).

### Feux rouges et contresens : les amendes du jeu

Le jeu détecte lui-même le franchissement d'un feu rouge et la circulation à contresens, et inflige une amende. Le plugin de télémétrie (`plugin/roaddeck_telemetry.cpp`) transmet chaque amende (événement `player.fined` du SDK : infraction, montant et compteur `n`) dans le champ `fine` du paquet. Le serveur la reçoit dans `state.fine` (`{ id, offence, label, amount }`).

- `red_signal` : **Feu rouge grillé**. Faute éliminatoire à l'examen ; en leçon, le moniteur la signale et retire les points sans verdict.
- `wrong_way` : **Circulation à contresens**, éliminatoire à l'examen.
- `hard_shoulder_violation` : bande d'arrêt d'urgence (- 1).
- `no_lights` : feux éteints, si la détection de nuit ne l'a pas déjà relevé.
- **Qui a percuté qui ?** Un choc (usure cabine + châssis qui monte d'un coup) est jugé 0,6 s après, sur la vitesse relevée toutes les 50 ms :
  - poussé vers l'avant plus fort qu'aucun moteur (≥ 5 m/s²) → **percuté par l'arrière** : pas de faute (« Subi » dans l'appli), même si on roulait lentement. Si on venait de freiner brusquement, le moniteur le signale sans éliminer ;
  - percuté à l'arrêt → pas de faute ;
  - ralentissement que le frein n'explique pas → choc à l'avant, éliminatoire ; choc en marche arrière → éliminatoire ;
  - frottement sans effet sur la vitesse → léger contact (- 3) si l'usure est faible, sinon choc.
- **Allure** : rond-point traversé au pas sans s'arrêter (moyenne < 12 km/h) → « Hésitation dans le rond-point » (- 1) ; s'arrêter pour céder le passage n'est pas compté. Plus de 25 s sous 60 % de la limite (zone ≥ 30), sans freiner et loin d'une manœuvre → remarque « vous pouvez rouler un peu plus vite », puis - 1 à la troisième (le trafic devant n'est pas connu).
- Vitesse, radar et choc ont leur propre détection : leurs amendes ne sont pas recomptées.

Une amende antérieure au début de la séance n'est jamais comptée (la première valeur de `fine.id` sert de référence). Le carnet de bord enregistre aussi chaque amende, une seule fois, avec son libellé en français.

Il faut la version du plugin qui transmet les amendes. Avec une version plus ancienne, les feux rouges ne sont pas évalués.

### Clignotants

- **Avec un itinéraire** (examen, ou leçon avec un guidage) : chaque manœuvre de l'itinéraire (tourner, demi-tour, rond-point, bretelle) est contrôlée. Le clignotant du bon côté doit être mis entre 90 m avant et 25 m après le point (90 m après pour un rond-point, où l'on attend le clignotant droit de sortie). Une manœuvre déjà passée au moment où l'itinéraire est calculé n'est pas notée.
- **Sans itinéraire** (leçon libre) : les virages sont détectés au cap (plus de 55° sur 45 m, sous 45 km/h) et croisés avec les clignotants des 10 dernières secondes.

## Moniteur

- **Voix** : Henri (voix neuronale Microsoft, en ligne) si `edge-tts` et ffmpeg sont installés (`py -m pip install edge-tts` ; API non officielle, internet obligatoire ; `ROADDECK_NO_CLOUD_VOICE=1` pour la couper). Ses phrases sont pré-générées au démarrage ; sans réseau, repli automatique sur Piper. Sinon une voix Piper masculine différente de celle du GPS, ou la voix du GPS un peu plus lente.
- **Phrases variées** : plusieurs tournures pour chaque remarque, jamais deux fois la même d'affilée.
- **Rythme** : une remarque toutes les 6 s au plus, sauf urgence. Félicitations au plus toutes les 25 s, un conseil toutes les 100 s environ pendant une leçon.
- Les nombres sont dits en lettres.

## Ce qui n'est pas évalué

- **Stops** : le jeu ne met pas d'amende pour un stop non marqué, et les données de carte ne permettent pas de les repérer de façon fiable. Les courbes de navigation des carrefours (`.ppd`) ne portent aucune règle « stop » (règles relevées sur la carte Île-de-France : `lane_join`, `lane_split`, `lane_add_o`, `car_only`, `physics`, `cross_line`, `limit_80`…) ; leur seule priorité ne distingue pas un stop d'un cédez-le-passage. Les panneaux eux-mêmes sont des objets décor des fichiers `.aux` des secteurs, que l'export de carte (ts-map) ne lit pas, ou font partie du modèle 3D du carrefour.
- **Priorités à droite** : la télémétrie ne donne pas la position des autres véhicules.

L'appli le précise sur la page.

## API

- `GET /api/autoecole` : vue (phase, séance en cours avec score, fautes, remarque, étapes, freinage d'urgence ; résultat ; historique ; barème).
- `POST /api/autoecole/lecon`, `/examen`, `/stop`, `/freinage` (exercice de freinage d'urgence), `/fermer` (ferme le résultat).
- WebSocket : `{ t: 'autoecole', ... }`, `rdx-say` (voix du moniteur dans l'appli).
- Historique (50 séances) et totaux (leçons, examens, réussites, meilleur score) : `server/data/autoecole.json`. Chaque séance passe au carnet de bord (pack carnet).
