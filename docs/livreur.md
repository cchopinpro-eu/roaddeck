# Pack « Livreur » : tournées de colis

Le pack livreur transforme une partie en journée de livraison en ville. On reçoit une tournée, on charge les colis au dépôt, puis on livre chaque arrêt dans son créneau horaire. Les clients donnent leur avis et on progresse de niveau en niveau. Il fonctionne sur le modèle de RoadDeck VTC (`docs/vtc.md`) : même guidage automatique, même règle d'arrêt avec les feux de détresse, même téléphone en cabine.

Il est **désactivé par défaut** (page **Packs** de l'appli, `POST /api/modules {id: 'livreur', on: true}`). Coupé en cours de tournée, il s'arrête **sans un mot** : le guidage de la tournée s'arrête, la page et le bouton du dock disparaissent, l'API répond 404.

| pièce | rôle |
|---|---|
| `server/livreur.js` | propositions, tournée, arrêts, colis, avis, gains, niveaux, persistance (`data/livreur.json`) |
| `server/extras-screen.js` | scène RDS1 du téléphone en cabine (`livreurScene`) |
| `server/extras.js` | branchement : boucle, API `/api/livreur/*`, voix, sons, carnet de bord |
| `web/extras.js`, `web/extras.css` | page **Livreur** de l'appli (dock) |
| `server/test/livreur.js` | tests sur la carte Île-de-France générée (dans `test/ci.js`) |
| `server/tools/extras-sim.js` | simulateur sans le jeu (`--scenario livreur`) |

## Déroulement

1. **En service** : bouton de la page Livreur. Une tournée est proposée au bout de 8 à 25 s (5 s la première fois). Pas de proposition pendant une course VTC ni pendant une séance d'auto-école.
2. **Proposition** : dépôt, nombre de colis, arrêts, longueur, gain estimé, créneau de chaque colis. **30 s** pour accepter (compte à rebours dans l'appli et sur le téléphone), sinon elle expire.
3. **Dépôt** : le guidage part tout seul vers le dépôt (source `livreur` : ni mémorisé, ni remplacé par le guidage d'une mission du jeu). Arrêt à **moins de 30 m** (moins de 2 km/h) avec les **feux de détresse** pendant 1,2 s, puis 4 s de chargement : « Colis chargés. Premier arrêt : Franprix Nogent-sur-Marne. Colis fragile : conduisez en douceur. »
4. **Arrêts** : même règle à chaque adresse. Le guidage enchaîne vers l'arrêt suivant.
5. **Bilan** pendant 15 s (colis livrés, retards, dégâts, avis, gains, XP), puis nouvelle attente.

Sans canal « feux de détresse » dans la télémétrie (plugin ancien), un **arrêt de 5 s** dans le rayon suffit. L'appli l'indique.

## Lieux

- **Dépôt** : un lieu réel de la carte (dépôt de société, `buildPlaces` de `vtc.js`), à 200 m - 6 km du camion.
- **Arrêts** (3 à 7 selon le niveau) : à 500 m - 4,5 km du dépôt, au moins 300 m l'un de l'autre. Environ un tiers sont des **sociétés réelles** de la carte, le reste des **adresses** tirées sur les rues du graphe (« 105 rue Anatole-France, Créteil » : numéro et nom de rue génériques, la carte ne connaît pas les rues).
- Les mairies, autoroutes, aires, échangeurs, péages et parkings sont écartés.
- Tous les points sont accrochés au bord d'une route praticable. Ordre des arrêts : plus proche voisin depuis le dépôt. La tournée fait au plus 26 km par la route.

## Colis

| type | part | particularités |
|---|---|---|
| Standard | ≈ 55 % | créneau de 1 h 45 autour de l'heure prévue |
| Fragile | 25 % | + 2 € ; un **freinage brusque** (plus de 4,2 m/s²) l'abîme de 12 %, un **choc** de 40 % ; le livreur est prévenu à la voix |
| Urgent | 20 % | + 3 € ; « à livrer avant » une heure, pénalité de retard plus forte |

Les créneaux sont à l'**heure du jeu**. L'heure prévue tient compte de l'approche, du chargement, des trajets (× 1,4) et d'une minute par arrêt, au rythme du temps du jeu (19 × par défaut).

**Client absent** (8 % des adresses de particuliers) : « Personne à l'adresse : avis de passage déposé, le colis reste à bord. » Le colis rapporte 30 % de son prix.

## Gains, avis, progression

- Prix d'un colis : 3,20 € + 0,55 €/km du tronçon + supplément urgent ou fragile, × le coefficient du niveau. **Bonus ponctualité** + 1 € (colis non urgents).
- Retard : - 30 % (urgent : - 60 %). Dégâts : - le pourcentage de dégâts (80 % au plus).
- **Avis** : 5 étoiles, - 1 ou - 2 pour le retard, - 1 ou - 2 pour les dégâts. Un commentaire tiré au sort selon la note, un pourboire à 5 étoiles.
- **XP** : 10 par colis livré, + 25 pour une tournée parfaite, ± 5 par point de note moyenne au-dessus ou en dessous de 3. Niveaux : Livreur débutant (3-4 colis), confirmé (150 XP, 4-5 colis, × 1,1), expert (450 XP, 4-6 colis, × 1,2), Chef de tournée (1 000 XP, 5-7 colis, × 1,3).
- Gains du jour, totaux, note moyenne, meilleure tournée, série de tournées parfaites, 100 dernières tournées : `server/data/livreur.json`. Chaque tournée passe aussi au carnet de bord (pack carnet).

## Téléphone en cabine

`/ingame/phone.txt` montre la scène du livreur (proposition, tournée en cours avec le prochain arrêt et la liste des colis, bilan) **quand le VTC n'a pas de course** : course VTC > tournée > séance d'auto-école > livreur en service si le VTC est hors ligne.

## API

- `GET /api/livreur` : vue (phase, proposition, tournée, bilan, gains du jour, carrière, totaux, historique).
- `POST /api/livreur/service {on}`, `/accept {id?}`, `/decline {id?}`, `/cancel`, `/guide` (relance le guidage vers l'arrêt courant).
- `POST /api/livreur/request {parcels?, kind?, absent?}` : tournée immédiate (tests, simulateur), **depuis le PC seulement**.
- WebSocket : `{ t: 'livreur', ... }`, `rdx-say`, `rdx-sound`.
