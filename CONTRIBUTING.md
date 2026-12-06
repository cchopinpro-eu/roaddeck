# Contribuer à RoadDeck

Merci de votre intérêt ! RoadDeck est maintenu par une seule personne sur son temps libre : les réponses peuvent
prendre quelques jours. Le français est la langue du projet, mais l'anglais est accepté dans les tickets et les PR.

## Signaler un bug ou proposer une idée

- Cherchez d'abord dans les tickets existants.
- Utilisez les modèles « Bug » ou « Idée ». Pour un bug, joignez la version de RoadDeck, la version du jeu, la
  liste des mods de carte (page **Carte et mods**) et l'extrait utile de `server\roaddeck.log`.
- **Ne publiez pas** de fichiers du jeu ou de mods, ni vos fichiers de profil : ils ne sont pas à vous ou contiennent
  des données personnelles.
- Les failles de sécurité se signalent en privé : voir [SECURITY.md](SECURITY.md).

## Proposer une modification (pull request)

1. Faites un fork, puis une branche depuis `main` (`correctif/…`, `fonction/…`).
2. Gardez la PR **petite et ciblée** : une correction ou une fonction par PR. Pour un gros changement, ouvrez d'abord
   un ticket pour en discuter.
3. Lancez les tests qui ne demandent pas le jeu :

   ```bat
   cd server
   npm ci
   npm run test:ci
   ```

   Si vous avez le jeu et une carte générée, `npm test` lance la suite complète.
4. Remplissez le modèle de PR (ce qui change, comment c'est testé).
5. Toute PR est relue et approuvée par le mainteneur (fichier `.github/CODEOWNERS`) avant d'être fusionnée.
   Seul le mainteneur fusionne et publie les versions.

En proposant une contribution, vous acceptez qu'elle soit distribuée sous la licence du projet
(**GPL-3.0-or-later**). N'ajoutez que du code que vous avez le droit de publier ; signalez toute dépendance nouvelle
et sa licence (elle doit être compatible GPL-3.0, et figurer dans [THIRD_PARTY.md](THIRD_PARTY.md)).

## Règles de code

- **Serveur et web** : JavaScript sans étape de build, Node.js 20 ou plus, `'use strict'`, CommonJS côté serveur.
  Pas de nouvelle dépendance npm sans bonne raison. Indentation 2 espaces, guillemets simples.
- **Plugins** : C++17, compilés par `plugin\build.bat` et `mod-screen\plugin\build.bat` (Visual Studio Build Tools).
- **Outil de carte** : `server/tools/build-map.js` et `server/tools/map-export` (C#, .NET 10) ; le format des données
  est décrit dans [docs/format-carte.md](docs/format-carte.md).
- Commentaires et textes de l'interface **en français**, sans jargon pour ce qui est affiché au joueur.
- **Jamais** de fichier extrait du jeu ou d'un mod dans le dépôt (archives `.scs`, `.sii` du jeu, textures, cartes
  générées), ni de données personnelles (adresses IP, chemins de votre PC, profils).
- Les fichiers du jeu sont **lus seulement** : RoadDeck ne doit jamais les modifier.

Documentation technique : [docs/technique.md](docs/technique.md).

## Code de conduite

Ce projet suit le [code de conduite](CODE_OF_CONDUCT.md). En participant, vous vous engagez à le respecter.
