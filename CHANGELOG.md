# Journal des versions

Les paquets de chaque version sont sur la page des
[versions](https://github.com/cchopinpro-eu/roaddeck/releases) (empreinte SHA-256 publiée à côté).

## Non publié

### Nouveautés

- **Bouton « HUD pare-brise »** (sous les boutons de la carte) : affiche ou masque en direct, depuis l'appli, un HUD
  d'accessoire projeté sur le pare-brise. Fonction facultative : elle ne sert qu'avec un HUD compatible (mod
  personnel, non fourni avec RoadDeck) ; sans lui, le bouton n'a aucun effet en jeu. Détails et format attendu dans
  `mod-screen/README.md`. Le HUD reste affiché par défaut et si le serveur est injoignable.
- Serveur : `POST /api/ingame/view {hud}`, en-tête `X-RoadDeck-Hud` de `/ingame/scene.txt` et `GET /ingame/hud.txt`.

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
