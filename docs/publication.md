# Publication du dépôt et des versions

Marche à suivre pour le mainteneur (compte GitHub `cchopinpro-eu`). Rien de tout cela n'est automatique : chaque
étape se lance à la main, avec `gh` (GitHub CLI) connecté au compte du mainteneur. Les commandes sont pour
PowerShell, depuis le dossier du dépôt.

## 0. Avant la première publication

1. **Repartir d'un historique propre** (recommandé). Les anciens commits contiennent des fichiers qui ne doivent pas
   être publiés (dossier `mod-hud/` : données dérivées du jeu, outils de conversion SCS, fichiers de mods tiers ;
   une adresse IP du réseau local dans l'ancien README). Un dépôt public garde tout l'historique : il faut donc
   publier un historique qui commence à l'état actuel.

   ```powershell
   git status                                   # rien en attente
   git branch sauvegarde-historique-prive       # garde l'ancien historique EN LOCAL seulement
   git checkout --orphan public
   git commit -m "RoadDeck 1.0.0 : première version publique"
   git branch -M public main                    # « main » = le nouvel historique d'un seul commit
   git log --oneline                            # un seul commit
   ```

   Ne poussez jamais la branche `sauvegarde-historique-prive`.

2. **Vérifier qu'aucune donnée privée ne part** :

   ```powershell
   git ls-files | Select-String -Pattern '\.scs$|\.sii$|mod-hud|cert|\.pem$|\.key$'
   git grep -n -I -E 'C:\\\\Users\\\\[A-Za-z]|<adresse IP du PC>|<nom de profil>|<adresse e-mail>' -- . ':!docs/publication.md'
   ```

   Remplacez les trois motifs entre chevrons par vos propres valeurs (adresse IP du PC sur le réseau local, nom du
   profil du jeu, adresses e-mail) : ils ne doivent figurer dans aucun fichier publié. Les deux commandes ne doivent
   rien renvoyer.

3. **Ajouter les captures** dans `docs/img/` (noms attendus par le README : `accueil.png`, `navigation.png`,
   `ecran-cabine.png`, `carte-mods.png`, `tablette.png`), sans IP ni nom de profil visibles.

## Page de présentation (GitHub Pages)

La page https://roaddeck.digi-nord.eu est le dossier `site/` (HTML et CSS statiques, sans JavaScript ni ressource
externe), publié par `.github/workflows/pages.yml` à chaque push sur `main` qui touche `site/`.

1. Dépôt : **Settings → Pages → Source : « GitHub Actions »** (ou `gh api -X POST repos/cchopinpro-eu/roaddeck/pages -f build_type=workflow`).
2. DNS (zone digi-nord.eu) : enregistrement `CNAME roaddeck → cchopinpro-eu.github.io` (sans proxy Cloudflare, le
   temps que GitHub délivre le certificat). Le fichier `site/CNAME` contient déjà le domaine.
3. Après le premier déploiement : **Settings → Pages → Custom domain** doit afficher `roaddeck.digi-nord.eu`, puis
   cocher **Enforce HTTPS**. Conseillé : vérifier le domaine pour le compte (Settings du compte → Pages → Verified domains).

Captures en jeu (F12 dans le jeu, dossier `Documents\Euro Truck Simulator 2\screenshot`) : vérifier qu'aucun nom
de profil ou de société n'est lisible, puis

```powershell
python tools\prep-captures.py cap1.png cap2.png cap3.png --legendes "Texte 1|Texte 2|Texte 3" --hero 1
```

Le script recadre en 16:9, produit `jeu-N.jpg` (1920 px) et `jeu-N-960.jpg` (960 px, JPEG qualité 82, sans
métadonnées) dans `docs/img/` et `site/img/`, et réécrit le bloc « En jeu » de `site/index.html` (et l'image du
héro avec `--hero`). Sans captures, la page montre les aperçus du rendu du plugin (`site/img/ecran-cabine.webp`).
Les autres captures (`docs/img/*.png`, `site/img/*.webp`) viennent d'une instance de test du serveur en mode
télémétrie simulée, sans donnée personnelle.

## 1. Créer le dépôt public

```powershell
gh repo create cchopinpro-eu/roaddeck --public --source . --remote origin `
  --description "Écran de bord et GPS pour Euro Truck Simulator 2 sur téléphone ou tablette" `
  --homepage "https://roaddeck.digi-nord.eu"
git push -u origin main
gh repo edit cchopinpro-eu/roaddeck --enable-issues --enable-wiki=false --enable-projects=false `
  --delete-branch-on-merge --enable-squash-merge --enable-merge-commit=false --enable-rebase-merge=false `
  --add-topic euro-truck-simulator-2 --add-topic ets2 --add-topic telemetry --add-topic gps --add-topic dashboard
```

Si le nom du dépôt change, remplacez aussi l'URL dans `packaging/LISEZMOI.txt` et `.github/ISSUE_TEMPLATE/config.yml`.

Activer le signalement privé des failles (utilisé par `SECURITY.md`) et les alertes de dépendances :

```powershell
gh api -X PUT repos/cchopinpro-eu/roaddeck/private-vulnerability-reporting
gh api -X PUT repos/cchopinpro-eu/roaddeck/vulnerability-alerts
gh api -X PUT repos/cchopinpro-eu/roaddeck/automated-security-fixes
```

## 2. Protéger la branche main

But : personne ne pousse directement sur `main` ; tout passe par une pull request, approuvée par le mainteneur
(`.github/CODEOWNERS` : `* @cchopinpro-eu`), avec la CI verte ; pas de force-push, pas de suppression.

Sur un dépôt **personnel** public, seuls le propriétaire et les collaborateurs invités peuvent pousser ; les
autres contributeurs passent forcément par un fork et une pull request. N'invitez donc **aucun collaborateur** en
écriture : vous restez le seul à pouvoir fusionner.

Règles de protection (enregistrez ce JSON dans un fichier, par exemple `$env:TEMP\protection.json`) :

```json
{
  "required_status_checks": { "strict": true, "contexts": ["Tests sans le jeu"] },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "required_approving_review_count": 1,
    "require_code_owner_reviews": true,
    "dismiss_stale_reviews": true,
    "require_last_push_approval": true
  },
  "restrictions": null,
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true,
  "block_creations": false,
  "lock_branch": false
}
```

```powershell
gh api -X PUT repos/cchopinpro-eu/roaddeck/branches/main/protection --input "$env:TEMP\protection.json"
gh api repos/cchopinpro-eu/roaddeck/branches/main/protection --jq "{revues: .required_pull_request_reviews, forcepush: .allow_force_pushes.enabled}"
```

Remarques :

- `enforce_admins: false` : GitHub ne permet pas d'approuver sa propre pull request ; avec `false`, le mainteneur
  (administrateur) peut fusionner ses propres PR malgré la règle d'approbation (case « contourner » à cocher au
  moment de la fusion). Avec `true`, il lui faudrait un second relecteur. Le force-push et la suppression restent
  interdits dans les deux cas.
- `restrictions` (liste de qui peut pousser) n'existe que pour les dépôts d'organisation ; sur un compte personnel,
  ce sont les droits des collaborateurs qui décident (voir plus haut).
- Le nom du contrôle requis (`Tests sans le jeu`) est le nom du job dans `.github/workflows/ci.yml` ; il n'est
  accepté qu'après un premier passage de la CI sur le dépôt.

Pour les forks : **Settings → Actions → General → « Require approval for all outside collaborators »**, afin
qu'aucun workflow d'un inconnu ne tourne sans votre accord :

```powershell
gh api -X PUT repos/cchopinpro-eu/roaddeck/actions/permissions/fork-pr-contributor-approval -f approval_policy=all_external_contributors
```

## 3. Protéger les étiquettes de version

Seul le mainteneur crée les étiquettes `v*` (et donc les versions). Règle (ruleset) sur les tags :

```powershell
@'
{
  "name": "Versions : mainteneur seulement",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "rules": [ { "type": "creation" }, { "type": "update" }, { "type": "deletion" }, { "type": "non_fast_forward" } ],
  "bypass_actors": [ { "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" } ]
}
'@ | Set-Content -Encoding utf8 "$env:TEMP\ruleset-tags.json"
gh api -X POST repos/cchopinpro-eu/roaddeck/rulesets --input "$env:TEMP\ruleset-tags.json"
```

(`actor_id` 5 = rôle « admin » du dépôt, c'est-à-dire le propriétaire.)

## 4. Publier une version (mainteneur seulement)

Seul le propriétaire du dépôt peut publier une release : les contributeurs n'ont pas le droit d'écriture, et les
étiquettes `v*` sont protégées. Le paquet est construit **sur le PC du mainteneur** à partir d'un commit de `main`.

```powershell
git checkout main; git pull --ff-only
# 1. version : "version" dans server/package.json (ex. 1.1.0), commit via une PR, puis :
$v = (Get-Content server\package.json -Raw | ConvertFrom-Json).version
cd server; npm ci; npm run test:ci; cd ..
# 2. installeur et paquet (git archive du commit courant : les fichiers non commités n'y entrent pas)
powershell -ExecutionPolicy Bypass -File tools\release.ps1
# 3. test rapide de l'installeur, sans toucher au vrai jeu ni à l'installation réelle (faux jeu : un dossier avec
#    def.scs et bin\win_x64\eurotrucks2.exe, même vides) :
#    dist-release\RoadDeck-Setup-$v.exe /cible=$env:TEMP\rd-test\RoadDeck /jeu=$env:TEMP\rd-test\jeu `
#      /documents=$env:TEMP\rd-test\docs /raccourcis=$env:TEMP\rd-test\liens /registre=aucune /sans-lancer
#    puis lancer $env:TEMP\rd-test\RoadDeck\RoadDeck.bat : l'appli s'ouvre et la carte se génère (docs/technique.md)
# 4. étiquette et release : l'installeur (versionné ET au nom fixe), puis le zip « portable », chacun avec son .sha256
git tag -s "v$v" -m "RoadDeck $v"      # -a au lieu de -s sans clé de signature
git push origin "v$v"
gh release create "v$v" `
  "dist-release\RoadDeck-Setup-$v.exe" "dist-release\RoadDeck-Setup-$v.exe.sha256" `
  "dist-release\RoadDeck-Setup.exe" "dist-release\RoadDeck-Setup.exe.sha256" `
  "dist-release\RoadDeck-$v-win64.zip" "dist-release\RoadDeck-$v-win64.zip.sha256" `
  --title "RoadDeck $v" --notes-file notes-$v.md --verify-tag
```

Fichiers à joindre à chaque release :

| Fichier | Rôle |
|---|---|
| `RoadDeck-Setup-x.y.z.exe` (+ `.sha256`) | **installeur en un seul fichier** : LA méthode d'installation et de mise à jour |
| `RoadDeck-Setup.exe` (+ `.sha256`) | même fichier au **nom fixe** : c'est lui que vise le lien `https://github.com/cchopinpro-eu/roaddeck/releases/latest/download/RoadDeck-Setup.exe` du README et du site ; sans lui, ce lien renvoie une erreur 404 |
| `RoadDeck-x.y.z-win64.zip` (+ `.sha256`) | version « portable » en secours : décompresser, puis `Installer.bat` |

`notes-$v.md` : nouveautés, corrections, limites connues, et rappel « télécharger `RoadDeck-Setup.exe`, double-clic »
(l'exe n'est pas signé : SmartScreen, « Informations complémentaires », puis « Exécuter quand même »).

Pour refaire seulement l'installeur à partir d'un zip déjà construit (par exemple après une correction de
`installer/`) : `powershell -ExecutionPolicy Bypass -File tools\release.ps1 -SetupDepuis dist-release\RoadDeck-$v-win64.zip`.

Les RoadDeck installés détectent la nouvelle version tout seuls (`server/updates.js`, au plus toutes les 6 h) et
affichent un bandeau avec le lien de téléchargement de `RoadDeck-Setup-x.y.z.exe` (sinon de `RoadDeck-Setup.exe`, et
à défaut le lien vers la page de la release). Depuis la 1.4.0, ils l'**installent tout seuls**, jeu fermé, à condition
que la release contienne `RoadDeck-Setup-x.y.z.exe` **et** `RoadDeck-Setup-x.y.z.exe.sha256` (noms exacts, produits
par `tools\release.ps1`) : sans le `.sha256`, rien n'est installé automatiquement (voir
[technique.md](technique.md#installation-automatique-140)). Une release publiée par erreur est donc installée chez
tout le monde en quelques heures : vérifiez l'installeur avant de publier. Pour cela : release **publiée** (pas un brouillon), **pas en
préversion** (`--prerelease` n'est pas proposé aux joueurs), étiquette `vX.Y.Z` égale à la `"version"` de
`server/package.json`. Sans aucune release, les étiquettes `vX.Y.Z` servent de repli, puis les commits de `main`.
Pour une préversion, ajoutez `--prerelease`. Pour retirer une version défectueuse :
`gh release delete "v$v" --cleanup-tag` (puis publier une version corrigée, jamais réécrire une étiquette publiée).

La CI (`.github/workflows/ci.yml`) construit aussi l'installeur et le paquet à chaque push sur `main` et les garde
7 jours en artefact, pour vérification ; elle ne publie jamais rien.

## 5. Fusionner une contribution

1. Lire la PR et ses fichiers (`gh pr diff <n>`), vérifier qu'elle n'ajoute aucun fichier du jeu ou de mod,
   aucune donnée personnelle, et que les dépendances ajoutées sont compatibles GPL-3.0.
2. Attendre la CI verte (`gh pr checks <n>`), tester en jeu si besoin (`gh pr checkout <n>`).
3. Approuver puis fusionner en squash : `gh pr review <n> --approve` puis `gh pr merge <n> --squash`.
