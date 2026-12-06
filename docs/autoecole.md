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
| Maîtrise du véhicule | 7 | freinage ou accélération brusque (- 1), frein de stationnement oublié (- 1), **choc** (- 7, **éliminatoire** à l'examen) |
| Vitesse | 6 | léger dépassement (> 3 km/h, - 1), excès (> 10 km/h, - 3), **grand excès** (> 25 km/h, **éliminatoire**) |
| Clignotants et feux | 6 | clignotant oublié ou du mauvais côté (- 2 ; rond-point : - 1), feux éteints la nuit (- 3) |
| Intersections et ronds-points | 6 | entrée dans un rond-point au-dessus de 35 km/h (- 2), virage pris à plus de 35 km/h (- 1) |
| Freinage et distance d'arrêt | 4 | réaction > 1,2 s (- 1) ou > 1,8 s (- 2), distance > 115 % (- 1) ou > 140 % (- 2) de la théorie |
| Comportement | 2 | itinéraire perdu trois fois ou plus (- 1) |

Une faute de vitesse n'est comptée qu'une fois par niveau et par épisode (tenue 2 s).

### Clignotants

- **Avec un itinéraire** (examen, ou leçon avec un guidage) : chaque manœuvre de l'itinéraire (tourner, demi-tour, rond-point, bretelle) est contrôlée. Le clignotant du bon côté doit être mis entre 90 m avant et 25 m après le point (90 m après pour un rond-point, où l'on attend le clignotant droit de sortie). Une manœuvre déjà passée au moment où l'itinéraire est calculé n'est pas notée.
- **Sans itinéraire** (leçon libre) : les virages sont détectés au cap (plus de 55° sur 45 m, sous 45 km/h) et croisés avec les clignotants des 10 dernières secondes.

## Moniteur

- **Voix** : une voix Piper masculine différente de celle du GPS si elle est installée, sinon la voix du GPS un peu plus lente.
- **Phrases variées** : plusieurs tournures pour chaque remarque, jamais deux fois la même d'affilée.
- **Rythme** : une remarque toutes les 6 s au plus, sauf urgence. Félicitations au plus toutes les 25 s, un conseil toutes les 100 s environ pendant une leçon.
- Les nombres sont dits en lettres.

## Ce qui n'est pas évalué

**Stops et feux rouges** : ni le graphe routier ni la télémétrie ne les donnent. Les **priorités à droite** non plus. L'appli le précise sur la page.

## API

- `GET /api/autoecole` : vue (phase, séance en cours avec score, fautes, remarque, étapes, freinage d'urgence ; résultat ; historique ; barème).
- `POST /api/autoecole/lecon`, `/examen`, `/stop`, `/freinage` (exercice de freinage d'urgence), `/fermer` (ferme le résultat).
- WebSocket : `{ t: 'autoecole', ... }`, `rdx-say` (voix du moniteur dans l'appli).
- Historique (50 séances) et totaux (leçons, examens, réussites, meilleur score) : `server/data/autoecole.json`. Chaque séance passe au carnet de bord (pack carnet).
