# Composants tiers

RoadDeck est distribué sous **GPL-3.0-or-later** (fichier [LICENSE](LICENSE)). Les composants ci-dessous gardent
leur propre licence. Ce fichier dit, pour chacun, s'il est **inclus** dans le dépôt ou dans le paquet de release,
ou seulement **téléchargé** sur le PC du joueur.

| Composant | Version | Licence | Où | Redistribution |
|---|---|---|---|---|
| [ts-map](https://github.com/dariowouters/ts-map) (Dario Wouters) | commit `ae8b4c0e` + `server/tools/map-export/ts-map.patch` | MIT | compilé dans `tools/map-export/map-export.exe` (release) | oui, avec la notice MIT ci-dessous |
| [.NET runtime](https://github.com/dotnet/runtime), Newtonsoft.Json 13.0.3, System.Drawing.Common 9.0.0 | .NET 10 | MIT | intégrés à `map-export.exe` (self-contained) | oui |
| [Leaflet](https://leafletjs.com) | 1.9.4 | BSD-2-Clause | `web/vendor/leaflet/` | oui, avec la notice ci-dessous |
| [Inter](https://github.com/rsms/inter) (fichiers du paquet `@fontsource-variable/inter` 5.3.0) | 4.x | SIL OFL 1.1 | `web/fonts/`, et intégrée à `roaddeck_screen.dll` | oui, avec la licence (`web/fonts/OFL-Inter.txt`) |
| SDK télémétrie SCS (SCS Software) | 1.14 | licence de type MIT (`plugin/sdk/sdk_license.txt`) | `plugin/sdk/include/` (en-têtes) | oui, avec la notice ci-dessous |
| [Node.js](https://nodejs.org) | 24.19.0 | MIT + licences des dépendances embarquées | `node/node.exe` (release seulement) | oui, avec son fichier LICENSE (`licences/nodejs-LICENSE.txt` du paquet) |
| Dépendances npm du serveur (tableau plus bas) | voir `server/package-lock.json` | MIT, ISC, BSD-3-Clause | `server/node_modules/` (release) | oui, leurs fichiers LICENSE sont copiés dans `licences/` |
| [Electron](https://www.electronjs.org) (overlay PC, facultatif) | voir `overlay/package.json` | MIT | installé par `overlay/start-overlay.bat` (npm), pas dans la release | — |
| [Piper](https://github.com/rhasspy/piper) (release Windows 2023.11.14-2 : piper, piper-phonemize, onnxruntime) | 2023.11.14-2 | MIT (onnxruntime : MIT) | **téléchargé** au premier besoin dans `%LOCALAPPDATA%\RoadDeck\piper` | non inclus (voir ci-dessous) |
| [eSpeak NG](https://github.com/espeak-ng/espeak-ng) (dans la release Windows de Piper) | — | GPL-3.0-or-later | **téléchargé** avec Piper | non inclus |
| Voix [fr_FR-siwis-medium](https://huggingface.co/rhasspy/piper-voices/tree/v1.0.0/fr/fr_FR/siwis/medium) (rhasspy/piper-voices v1.0.0) | v1.0.0 | jeu de données SIWIS : CC-BY 4.0 (MODEL_CARD) | **téléchargée** au premier besoin | non incluse (voir ci-dessous) |
| Autres voix françaises (`install-piper.ps1` sans `-Minimal`) | v1.0.0 | siwis low CC-BY 4.0, tom AGPL-3.0, upmc CC-BY-SA 4.0, gilles CC0, mls / mls_1840 CC-BY 4.0 | **téléchargées** à la demande | non incluses |
| Sons de portière BigSoundBank (Joseph Sardin) : n° 0655 « Car door » ([bigsoundbank.com/car-door-s0655.html](https://bigsoundbank.com/car-door-s0655.html)) et n° 1524 « Car door 3 » ([bigsoundbank.com/car-door-3-s1524.html](https://bigsoundbank.com/car-door-3-s1524.html)) | — | **CC0** (n° 0655 : CC0 / WTFPL) | extraits coupés et normalisés : `server/sounds/vtc/door.wav` (0655), `server/sounds/vtc/door-open.wav` (1524), voir `server/sounds/vtc/LISEZMOI.md` | oui (domaine public, crédit facultatif mais donné) |
| Tuiles et graphe d'[idf-map.fr](https://idf-map.fr) (repli, mod Île-de-France) | — | service tiers, conditions du site | **téléchargés** par le serveur (cache local), jamais redistribués | non |
| Fichiers du jeu et des mods (archives `.scs`) | — | propriété de SCS Software et des auteurs des mods | **lus** sur le PC du joueur (lecture seule) ; les cartes générées restent sur son PC | **jamais** |

## Pourquoi Piper et la voix ne sont pas dans la release

- **Piper** (MIT) est redistribuable, mais sa release Windows embarque **eSpeak NG (GPL-3.0)** et ne contient aucun
  fichier de licence : la redistribuer demanderait d'y joindre ces licences et l'accès au code source d'eSpeak NG.
  RoadDeck étant lui-même sous GPL-3.0, c'est compatible ; c'est seulement plus propre (et 25 Mo de moins) de la
  laisser télécharger depuis sa source officielle par `server/tools/install-piper.ps1`.
- **fr_FR-siwis-medium** : le jeu de données SIWIS est sous **CC-BY 4.0** (redistribution permise avec attribution :
  « SIWIS French Speech Synthesis Database », Université d'Édimbourg, https://datashare.is.ed.ac.uk/handle/10283/2353),
  mais le modèle est **affiné à partir de la voix anglaise « lessac »**, dont le jeu de données (Blizzard 2013) a des
  conditions plus restrictives. Dans le doute, la voix n'est pas redistribuée par RoadDeck : elle est téléchargée
  depuis le dépôt officiel `rhasspy/piper-voices` sur le PC du joueur, qui l'utilise localement.

## Dépendances npm du serveur (production)

| Paquet | Version | Licence |
|---|---|---|
| @types/node | 26.6.11 | MIT |
| @types/node-forge | 1.3.14 | MIT |
| ansi-regex | 5.0.1 | MIT |
| ansi-styles | 4.3.0 | MIT |
| camelcase | 5.3.1 | MIT |
| cliui | 6.0.0 | ISC |
| color-convert | 2.0.1 | MIT |
| color-name | 1.1.4 | MIT |
| decamelize | 1.2.0 | MIT |
| dijkstrajs | 1.0.3 | MIT |
| emoji-regex | 8.0.0 | MIT |
| find-up | 4.1.0 | MIT |
| get-caller-file | 2.0.5 | ISC |
| is-fullwidth-code-point | 3.0.0 | MIT |
| locate-path | 5.0.0 | MIT |
| node-forge | 1.4.4 | (BSD-3-Clause OR GPL-2.0) |
| p-limit | 2.3.0 | MIT |
| p-locate | 4.1.0 | MIT |
| p-try | 2.2.0 | MIT |
| path-exists | 4.0.0 | MIT |
| pngjs | 5.0.0 | MIT |
| qrcode | 1.5.4 | MIT |
| require-directory | 2.1.1 | MIT |
| require-main-filename | 2.0.0 | ISC |
| selfsigned | 2.4.1 | MIT |
| set-blocking | 2.0.0 | ISC |
| string-width | 4.2.3 | MIT |
| strip-ansi | 6.0.1 | MIT |
| undici-types | 8.9.0 | MIT |
| which-module | 2.0.1 | ISC |
| wrap-ansi | 6.2.0 | MIT |
| ws | 8.23.1 | MIT |
| y18n | 4.0.3 | ISC |
| yargs | 15.4.1 | MIT |
| yargs-parser | 18.1.3 | ISC |

`node-forge` est sous double licence (BSD-3-Clause ou GPL-2.0) : RoadDeck l'utilise sous BSD-3-Clause.

## Textes des licences

### ts-map — MIT

```text
MIT License

Copyright (c) 2017 Dario Wouters

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Leaflet — BSD-2-Clause

```text
BSD 2-Clause License

Copyright (c) 2010-2023, Volodymyr Agafonkin
Copyright (c) 2010-2011, CloudMade
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### SDK SCS — licence SCS Software

```text
SCS SDK
Copyright (C) 2016 SCS Software

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Inter — SIL Open Font License 1.1

```text
Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter) Inter-Italic[opsz,wght].ttf: Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

### .NET runtime, Newtonsoft.Json, System.Drawing.Common, Node.js, dépendances npm — MIT / ISC / BSD-3-Clause

Les textes complets (avec les mentions de copyright de chaque projet) sont copiés dans le dossier `licences/` du
paquet de release par `tools/release.ps1`. Texte de la licence MIT :

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Piper, eSpeak NG, voix

Non redistribués (voir plus haut). Licences : Piper MIT (https://github.com/rhasspy/piper/blob/master/LICENSE.md),
eSpeak NG GPL-3.0-or-later (https://github.com/espeak-ng/espeak-ng/blob/master/COPYING), voix : fichier
`MODEL_CARD` téléchargé à côté de chaque voix ; CC-BY 4.0 : https://creativecommons.org/licenses/by/4.0/legalcode.

---

Euro Truck Simulator 2, American Truck Simulator et SCS Software sont des marques de SCS Software s.r.o. RoadDeck
n'est ni affilié à SCS Software, ni approuvé par SCS Software.
