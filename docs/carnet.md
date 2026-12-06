# Pack « Carnet de bord »

Le carnet de bord tient tout seul le journal de la conduite : trajets, livraisons du jeu, courses VTC, tournées de colis, leçons et examens, pleins, infractions et chocs. Il calcule les statistiques du jour, de la semaine et totales, dessine des graphiques et exporte le tout en CSV.

Il est **activé par défaut** ; on le coupe dans la page **Packs** de l'appli (`POST /api/modules {id: 'carnet', on: false}`). Désactivé, rien n'est enregistré et la page n'apparaît pas.

| pièce | rôle |
|---|---|
| `server/carnet.js` | détection des trajets, pleins et missions, statistiques, export CSV, rotation |
| `server/extras.js` | branchement : boucle, API `/api/carnet/*`, liens avec les autres packs |
| `web/extras.js`, `web/extras.css` | page **Carnet** : chiffres, graphiques SVG, journal filtrable, export |
| `server/test/carnet.js` | tests (dans `test/ci.js`) |

Enregistrement **en direct seulement** : la démo n'écrit jamais dans le carnet.

## Entrées

| type | détection |
|---|---|
| Trajet | commence quand le véhicule roule (> 5 km/h, moteur allumé). Se termine après **3 min à l'arrêt**, moteur coupé 30 s à l'arrêt, **saut de position** de plus de 400 m (ferry, téléportation, chargement de partie) ou **fin du direct** depuis 10 s (jeu fermé). Moins de 300 m : ignoré. Enregistre départ et arrivée (villes du graphe), km, durée (pauses du jeu déduites), temps en mouvement, vitesses moyenne et maximale, carburant et consommation (L/100 km). |
| Livraison | fin du canal « mission » du jeu. Le plugin ne distingue pas livraison et abandon : la mission est **livrée** si au moins la moitié des km prévus a été parcourue, sinon **interrompue** (pas comptée dans les gains). |
| Course VTC | lue dans l'historique de RoadDeck VTC (`vtc.data.history`), y compris l'historique déjà présent au premier lancement. Pas de doublon. |
| Tournée, examen, leçon | ajoutées par les packs livreur et auto-école à la fin de chaque séance. |
| Plein | carburant qui remonte d'au moins 3 L à l'arrêt. Coût estimé avec le **prix du litre** réglable (1,85 € par défaut). |
| Infraction, choc | envoyés par le pack radars : excès de vitesse, passage au radar trop vite, feux éteints la nuit, chocs. |
| Amende | seulement si la télémétrie transmet un jour un champ `fine` : le plugin actuel ne le fait pas. |

## Statistiques et graphiques

- **Aujourd'hui**, **cette semaine** (lundi → dimanche), **total** : km, temps de conduite, vitesse moyenne, consommation, trajets, livraisons, courses, tournées, pleins, infractions, revenus.
- **Graphiques SVG** (sans bibliothèque) : kilomètres des 14 derniers jours (barres), consommation des 20 derniers trajets (courbe).
- **Journal** : 40 dernières entrées dans la vue, filtre par type (`GET /api/carnet/entries?type=trajet&limit=200`).

## Export CSV

Bouton **Exporter (CSV)** ou `GET /api/carnet/export.csv` : séparateur `;`, virgule décimale, encodage UTF-8 avec BOM. Le fichier s'ouvre tel quel dans Excel en français. Colonnes : date, heure, type, départ, arrivée, km, durée, vitesses, carburant, consommation, montant, détail.

## Stockage

`server/data/carnet.json` : entrées (les plus récentes d'abord), totaux, compteurs par jour (400 jours), réglages. **Rotation** : au-delà de 1 500 entrées, les 500 plus anciennes partent dans `server/data/carnet-archive-<date>.json`. Les totaux et les compteurs par jour restent dans `carnet.json`, donc les statistiques ne bougent pas.

## API

- `GET /api/carnet` : vue (statistiques, 14 jours, consommation, trajet en cours, 40 dernières entrées, réglages).
- `GET /api/carnet/entries?type=&limit=`, `GET /api/carnet/export.csv`.
- `POST /api/carnet/settings {prixLitre}` (virgule acceptée : `"1,79"`).
- WebSocket : `{ t: 'carnet', ... }` à chaque entrée, et toutes les 2 s pendant un trajet.
