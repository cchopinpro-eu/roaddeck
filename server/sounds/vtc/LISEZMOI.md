# Sons du mode VTC

Vrais enregistrements de portière, joués par la voix PC (`server/pcvoice.js`) et par l'appli (`web/vtc.js`,
`GET /api/vtc/sound/<nom>.wav`). Ils remplacent la synthèse de `server/vtcsounds.js`, qui reste le repli si un fichier
manque. Un `ring.wav` ou un `done.wav` déposé ici remplacerait de même la sonnerie ou le son de fin.

| fichier | contenu | source | licence |
|---|---|---|---|
| `door-open.wav` | ouverture d'une portière (poignée, pêne, porte qui s'ouvre), prise de l'extérieur ; 1,06 s | BigSoundBank n° 1524 « Car door 3 » (Peugeot 107), Joseph Sardin, https://bigsoundbank.com/car-door-3-s1524.html | CC0 |
| `door.wav` | fermeture d'une portière entendue depuis l'habitacle ; 0,43 s | BigSoundBank n° 0655 « Car door », Joseph Sardin, https://bigsoundbank.com/car-door-s0655.html | CC0 / WTFPL |

Préparation (07/12) :

- `door.wav` : n° 0655 (21,7 s, 16 bits, 48 kHz) contient sept prises « ouverture puis claquement » ; prise du
  claquement à 17,06 s (sans écrêtage, fond le plus calme avant le choc), de 25 ms avant le choc à 400 ms après.
- `door-open.wav` : n° 1524 (2,9 s, 24 bits, 48 kHz) : ouverture de 0,045 à 1,10 s (poignée 0,07 s, pêne 0,13 s,
  butées de la porte 0,63 et 0,97 s) ; la fermeture qui suit (2,43 s) n'est pas gardée. Passe-bas doux à 7 kHz (son
  un peu étouffé, comme entendu de l'intérieur).
- Les deux : passe-haut 40 à 60 Hz, fondu d'entrée 4 ms et de sortie 120 ms, saturation douce (tanh, facteur 1,6),
  mono 16 bits 48 kHz. Niveau réglé sur la voix de Piper : puissance maximale sur 100 ms de 0,33 pour la fermeture
  (celle d'une phrase de Piper, 0,28 à 0,43) et 0,21 pour l'ouverture (plus discrète) ; crêtes -2,4 et -1 dBFS.
- La séquence ouverture -> 0,45 s -> fermeture est faite par le code (`vtcsounds.doorSteps`, `web/vtc.js`).
