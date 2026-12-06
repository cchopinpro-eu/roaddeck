# Overlay OBS (pack « Overlay OBS »)

Des widgets transparents pour vos vidéos et diffusions : vitesse et limite, prochaine manœuvre du GPS, mini-carte,
course VTC en cours, gains du jour. Ils se mettent à jour en direct, comme l'appli.

![Overlay OBS en 1080p](img/obs-1080p.png)

## Mise en place

1. Dans l'appli RoadDeck, ouvrez **Packs** (bouton en haut à droite) et activez **Overlay OBS**.
2. Dans OBS : **Sources** › **+** › **Navigateur**.
3. Adresse : `http://localhost:8080/obs.html` (RoadDeck tourne sur le même PC que OBS).
4. Largeur **1920**, hauteur **1080**. Laissez le CSS personnalisé par défaut : le fond est déjà transparent.
5. Placez la source au-dessus de la capture du jeu.

Les widgets n'apparaissent que lorsque le jeu envoie ses données (pas en mode Démo). Pour les placer sans lancer le
jeu, ajoutez `?demo=1` à l'adresse, puis retirez-le.

Un petit message s'affiche en haut à gauche si le serveur RoadDeck est injoignable ou si le pack est coupé.

## Choisir les widgets

Paramètre `w` : la liste des widgets, séparés par des virgules (par défaut : tous).

| widget | contenu | coin par défaut |
|---|---|---|
| `maneuver` | prochaine manœuvre, distance, direction, reste du trajet | `tl` (haut gauche) |
| `speed` | vitesse, panneau de limitation, régulateur | `bl` (bas gauche) |
| `map` | mini-carte cap en haut : itinéraire restant, trace, camion | `br` (bas droite) |
| `vtc` | course VTC : étape, clients et leur note, prix de la course | `tr` (haut droite) |
| `today` | gains nets du jour (VTC), nombre de courses, note du jour | `tr` (sous la course) |

Le widget d'une course VTC n'apparaît que pendant une demande ou une course ; ceux du VTC disparaissent si le pack
VTC est coupé.

## Placer les widgets

Chaque widget accepte un coin : `tl`, `tc`, `tr`, `bl`, `bc`, `br` (haut / bas, gauche / centre / droite).
Plusieurs widgets dans le même coin s'empilent dans l'ordre de `w`.

| paramètre | effet | défaut |
|---|---|---|
| `scale` | taille des widgets (0,5 à 2) | `1` |
| `op` | opacité des fonds (0,3 à 1) | `0.88` |
| `zoom` | échelle de la mini-carte (0,25 à 4) | `1` |
| `demo` | `1` : afficher aussi en mode Démo | — |

## Exemples

- Tout, réglages par défaut : `http://localhost:8080/obs.html`
- Vitesse en bas au centre, GPS en haut au centre : `http://localhost:8080/obs.html?w=speed,maneuver&speed=bc&maneuver=tc`
- Streamer VTC : `http://localhost:8080/obs.html?w=vtc,today,speed&vtc=tl&today=tl&scale=1.2`
- Mini-carte seule, plus grande et plus zoomée : `http://localhost:8080/obs.html?w=map&scale=1.5&zoom=2`

## Technique

- Fichiers : `web/obs.html`, `web/obs.js`, `web/obs.css`. Aucune dépendance.
- Données : le WebSocket `/ws` du serveur (messages `state`, `route`, `trace`, `vtc`, `modules`), comme l'appli.
- La page est dessinée en 1920 × 1080 puis mise à l'échelle de la source : elle reste nette dans une source plus
  grande ou plus petite.
- Rendu plat (aplats opaques, sans ombre ni halo) : lisible sur n'importe quelle image de jeu.
