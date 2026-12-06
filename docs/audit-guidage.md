# Audit du guidage (carte générée)

Outil : `cd server && node tools/audit-idf.js --world idf|europe|all [--detail N] [--phrases] [--json f.json]`
(environ 1 min pour idf, 3 min pour europe). Mise au point : `--at x,z[,rayon]` détaille chaque passage d'un carrefour
(avec `AUDIT_DEBUG=1`, la décision du routeur) ; `AUDIT_TRACE=x,z` détaille une annonce fautive. `--router` audite
une autre version de `router.js` (comparaison avant / après).

## Méthode

- **Balayage** : chaque passage de carrefour de la carte (arrivée par chaque route, sortie par chaque branche), avec
  ~160 m de route avant et après ; idf : 2 491 passages ; europe : 9 732.
- **Trajets aléatoires** : dépôts, villes et lieux VTC ; idf : 4 000 trajets (~50 000 km) ; europe : 574 (~20 000 km).
- **Vérité indépendante du routeur** :
  - rond-point réel : prefab nommé comme tel (3 nœuds au moins), ou dont les trajets contournent un îlot central d'au
    moins 5 m de rayon (`server/roundshape.js`) ;
  - giratoire en tronçons : boucle orientée de moins de 700 m, rayon 8 à 120 m, un seul sens de rotation, au moins
    3 branches, ni coin franc ni contour droit sur plus de la moitié du tour (pâté de maisons), au plus un quart du tour
    en routes à double sens ;
  - rue praticable : sortie d'où part une route qu'on peut emprunter, ni parking, dépôt ou voie « no_vehicles », ni
    impasse de moins de 120 m (sans ressortir par le même prefab) ;
  - cap de l'itinéraire mesuré sur 15, 40 et 150 m de part et d'autre du carrefour.

## Résultats (même audit, routeur avant / après)

« Avant » : `router.js` du commit dd23103 ; « après » : version actuelle. Nombre d'annonces fautives (une annonce
fausse répétée sur plusieurs trajets compte plusieurs fois).

| Catégorie | idf avant | idf après | europe avant | europe après |
|---|---:|---:|---:|---:|
| A1 rond-point annoncé sans rond-point réel | 777 | 0 | 1 | 2 |
| A2 numéro de sortie différent du comptage indépendant | 346 | 0 | 48 | 1 |
| A3 rond-point réel avec choix non annoncé « rond-point » | 0 | 0 | 1 | 0 |
| B1 demi-tour annoncé sans demi-tour | 0 | 0 | 0 | 0 |
| C1 « tournez » sur une courbe continue | 0 | 0 | 2 | 2 |
| C2 côté annoncé opposé au virage | 0 | 0 | 0 | 0 |
| D1 annonce sans autre rue praticable (cap < 40°) | 706 | 0 | 95 | 58 |
| D2 annonce dans un raccord / passage | 27 | 0 | 66 | 36 |
| E1 « restez / serrez » sans vraie autre branche | 385 | 0 | 54 | 35 |
| F1 deux annonces à moins de 25 m | 0 | 0 | 3 | 2 |
| G1 vrai virage (≥ 60°) avec choix non annoncé | 18 | 11 | 208 | 220 |
| H1 « n-ième à droite » faux | — | 0 | — | 25 |
| H2 « n-ième » alors que c'est la première | — | 0 | — | 0 |
| R1 anneau circulaire non reconnu | 2 | 0 | 48 | 35 |
| R2 « tournez » sur un rond-point ou un giratoire | 1 096 | 0 | 391 | 45 |
| T1 ordinal en chiffres dans la voix | 3 705 | 0 | 2 052 | 0 |
| T2 formulation de rond-point hors rond-point | 0 | 0 | 0 | 0 |
| **Total** | **7 062** | **11** | **2 969** | **461** |

Les 11 restants d'idf sont deux passages de balayage dans des enchevêtrements de carrefours invisibles (demi-tour par
un raccord entre deux chaussées, en (-5121.7, -253) et (2030, -5227.1)) : jamais rencontrés sur les 4 000 trajets.

## Exemples corrigés (idf)

- **Faux rond-point** `un_idf/inv_idf_00006` (2552.8, 1413.2) et (2585.6, 1458.6) : annoncé « Au rond-point, prenez la
  2e sortie » (course VTC Saint-Mandé -> Neuilly-sur-Marne). Carrefour « en zigzag » sans îlot (3,7 m) : désormais
  « Tournez à gauche ».
- **Vrai rond-point annoncé « tournez »** : `fr_r2_x_r1_t_sw_round_narrow` (2706.8, 229.2) « Tournez à gauche »,
  (2658.2, 191.9) « Tournez à droite » ; `ger_r1_x_r2_t_sw_round_narrow` (139.8, 5837.3) ; mini-giratoire de
  carrefours invisibles (2752.1, -1948.9) « Tournez à droite ». Un rond-point qui n'offre qu'une autre sortie
  praticable était traité comme un virage forcé : il est toujours annoncé « au rond-point ».
- **Numéro de sortie** : (-1328, 2472.4) 2e au lieu de 1re, (13140, 900.9) 1re au lieu de 2e : sorties comptées sur les
  bras visibles dans le sens de rotation du trajet, demi-tour = dernière sortie.
- **Giratoires non reconnus** : mini-giratoire de 6 carrefours invisibles (2760, -1920, rayon 14 m), giratoire ovale
  (-11183, -1227, rayon 49 m). Les pâtés de maisons à sens unique (5514, 17), (5013, -3393), (22378, -1238) restent
  des rues.
- **Annonces sans choix** : « Restez à gauche » à l'échangeur (3658.5, -3488.1) (l'autre branche finit en impasse),
  « Prenez légèrement à droite » (-3946.1, 2116.2) au T dont la seule autre rue repart en arrière, « Restez à droite »
  dans les carrefours invisibles (5224.6, 24.7).
- **Virage d'un T sans issue** (-392.8, 827.3) : « Tournez à gauche » à un T dont le troisième bras ne mène à aucune
  route ; c'est un virage de la route, plus annoncé (sauf épingle de plus de 100°).

## Limites restantes

- **europe G1 (220)** : surtout des carrefours de voies rapides à chaussées séparées où l'autre branche repart presque
  en arrière (le routeur la mesure sur 45 m, l'audit sur 30 m) ; inchangé par rapport à avant (208).
- **europe D1 / D2 / E1** : sorties d'autoroute par raccord (« …_hw2_exit_joint ») annoncées « légèrement / serrez »
  alors que l'audit ne voit pas de seconde branche praticable (sortie à une voie vers une impasse de moins de 120 m).
- **europe R1 / R2 (35 / 45)** : boucles à sens unique tournant dans le bon sens et assez rondes pour l'audit, sans être
  des giratoires pour le routeur (boucles de rues autour d'un îlot bâti, stations-service) ; à vérifier au cas par cas.
- **europe H1 (25)** : « deuxième à droite » où l'audit ne retrouve pas la rue comptée (carrefours `cross_1-1_t_r1_enter_reskin`).
- **Voies** : estimation (le graphe n'a pas les flèches au sol, voir `lanes` dans [technique.md](technique.md)).
- **Numéros de sortie d'autoroute** (« Prenez la sortie 5 ») : absents du graphe, non annoncés.
