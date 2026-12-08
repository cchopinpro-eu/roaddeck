# RoadDeck : construction du paquet de release Windows (Windows PowerShell 5.1+). Ne publie rien, n'installe rien.
#
#   powershell -ExecutionPolicy Bypass -File tools\release.ps1 [-Version 1.0.0] [-Sortie dist-release]
#              [-NodeExe C:\...\node.exe] [-SansCompilation]
#   powershell -ExecutionPolicy Bypass -File tools\release.ps1 -SetupDepuis dist-release\RoadDeck-1.3.0-win64.zip
#              (refait seulement l'installeur à partir d'un paquet déjà construit)
#
# Résultat, dans <Sortie>, construit à partir du COMMIT COURANT (git archive : les modifications non commitées et les
# fichiers ignorés, comme server\data, n'y entrent jamais) :
#   RoadDeck-Setup-<version>.exe (+ .sha256)  installeur en un seul fichier : LA méthode d'installation (installer\)
#   RoadDeck-Setup.exe (+ .sha256)            copie au nom fixe, pour le lien .../releases/latest/download/RoadDeck-Setup.exe
#   RoadDeck-<version>-win64.zip (+ .sha256)  version « portable » (décompresser puis Installer.bat), en secours
# L'installeur embarque le zip (ressource payload.zip). Il n'est pas signé : Windows SmartScreen affiche « Windows a
# protégé votre ordinateur » (« Informations complémentaires », puis « Exécuter quand même »).
#
# Contenu du zip (dossier RoadDeck-<version>-win64\) :
#   RoadDeck.exe                       lanceur (zone de notification, QR code, installation dans le jeu ; .NET Framework 4.8)
#   RoadDeck.bat, RoadDeck-sans-fenetre.vbs, Arreter-RoadDeck.bat, Installer.bat, Desinstaller.bat, install.ps1,
#   LISEZMOI.txt, VERSION.txt, LICENSE.txt, THIRD_PARTY.md, licences\ (textes des licences tierces)
#   node\node.exe                      Node.js officiel (version figée ci-dessous, empreinte SHA-256 vérifiée)
#   server\ web\                       serveur (dépendances npm de production) et appli web
#   tools\map-export\map-export.exe    outil de carte autonome (.NET self-contained, ts-map MIT) : pas de .NET à installer
#   jeu\plugins\                       roaddeck_telemetry.dll, roaddeck_screen.dll, roaddeck_screen.ini
#   jeu\mod\RoadDeck_Screen.scs        mod « RoadDeck Screen » (écran GPS de la cabine)
#
# Prérequis de construction : git, Node.js + npm, .NET SDK 10, Visual Studio (outils C++ x64, vswhere),
# Python 3 avec Pillow et fontTools (mod RoadDeck Screen), accès Internet (ts-map, paquets NuGet et npm, Node.js).
param(
    [string]$Version = "",
    [string]$Sortie = "",
    [string]$NodeExe = "",
    [switch]$SansCompilation,
    [string]$SetupDepuis = ""
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$NODE_VERSION = "24.19.0"   # Node.js officiel embarqué (win-x64), vérifié avec SHASUMS256.txt de nodejs.org
$TSMAP_REPO = "https://github.com/dariowouters/ts-map.git"
$TSMAP_COMMIT = "ae8b4c0e77c7af74ca5e76eef84d06e2864732eb"   # identique à server\tools\build-map.js

$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $Version) { $Version = (Get-Content (Join-Path $root "server\package.json") -Raw | ConvertFrom-Json).version }
if (-not $Sortie) { $Sortie = Join-Path $root "dist-release" }
$Sortie = [IO.Path]::GetFullPath($Sortie)
$name = "RoadDeck-$Version-win64"
$work = Join-Path $Sortie "work"
$stage = Join-Path $Sortie $name
function Step($m) { Write-Host "== $m" -ForegroundColor Cyan }
function Run($exe, [string[]]$a, $cwd) {
    Push-Location $cwd
    try { & $exe @a; if ($LASTEXITCODE) { throw "$exe $($a -join ' ') : code $LASTEXITCODE" } } finally { Pop-Location }
}
function Write-Utf8Bom($path, $text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $true)) }
function Write-Sha256($file) {
    $h = (Get-FileHash -Algorithm SHA256 $file).Hash.ToLower()
    Set-Content -Encoding ASCII "$file.sha256" "$h  $(Split-Path -Leaf $file)"
    return $h
}

# Installeur RoadDeck-Setup-<version>.exe : installer\RoadDeck.Setup.csproj (.NET Framework 4.8, comme RoadDeck.exe)
# avec le zip du paquet en ressource, puis la copie au nom fixe RoadDeck-Setup.exe ; .sha256 pour chacun.
function Build-Setup($zip, $srcRoot, $ver) {
    Step "6. Installeur RoadDeck-Setup-$ver.exe (paquet embarqué : $(Split-Path -Leaf $zip))"
    $sb = Join-Path $work "setup"
    Remove-Item -Recurse -Force $sb -ErrorAction SilentlyContinue
    Run dotnet @("build", (Join-Path $srcRoot "installer\RoadDeck.Setup.csproj"), "-c", "Release", "-nologo", "-v", "q", "--no-incremental",
        "-p:Version=$ver", "-p:Payload=$zip", "-o", $sb) $srcRoot
    $exe = Join-Path $Sortie "RoadDeck-Setup-$ver.exe"
    $fixe = Join-Path $Sortie "RoadDeck-Setup.exe"
    Copy-Item -Force (Join-Path $sb "RoadDeck-Setup.exe") $exe
    Copy-Item -Force $exe $fixe
    $h = Write-Sha256 $exe
    Write-Sha256 $fixe | Out-Null
    $mb = [math]::Round((Get-Item $exe).Length / 1MB, 1)
    Write-Host "Installeur prêt : $exe ($mb Mo) et sa copie au nom fixe $fixe" -ForegroundColor Green
    Write-Host "SHA-256         : $h"
}

if ($SetupDepuis) {
    # installeur seul, à partir d'un paquet existant (sources de l'installeur : copie de travail actuelle)
    $z = (Resolve-Path $SetupDepuis).Path
    $m = [regex]::Match((Split-Path -Leaf $z), '^RoadDeck-(.+)-win64\.zip$')
    if ($m.Success -and -not $PSBoundParameters.ContainsKey("Version")) { $Version = $m.Groups[1].Value }
    New-Item -ItemType Directory -Force $Sortie, $work | Out-Null
    Build-Setup $z $root $Version
    exit 0
}

Push-Location $root
try {
    $commit = (& git rev-parse --short HEAD).Trim()
    $dirty = (& git status --porcelain --untracked-files=no) -ne $null
} finally { Pop-Location }
Write-Host "RoadDeck $Version (commit $commit$(if ($dirty) { ', modifications locales NON incluses' }))" -ForegroundColor Green
New-Item -ItemType Directory -Force $Sortie, $work | Out-Null
Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $stage | Out-Null

# ------------------------------------------------------------------ 1. sources du commit
Step "1. Sources (git archive $commit)"
$src = Join-Path $work "src"
Remove-Item -Recurse -Force $src -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $src | Out-Null
$tar = Join-Path $work "src.tar"
Run git @("archive", "--format=tar", "-o", $tar, "HEAD") $root
$bsdtar = Join-Path $env:SystemRoot "System32\tar.exe"   # tar de Windows (bsdtar : sait écrire les .zip)
Run $bsdtar @("-xf", $tar, "-C", $src) $work
Remove-Item $tar

# ------------------------------------------------------------------ 2. compilations
if (-not $SansCompilation -or -not (Test-Path (Join-Path $work "bin\map-export.exe")) -or -not (Test-Path (Join-Path $work "bin\RoadDeck.exe"))) {
    Step "2a. Plugin de télémétrie"
    Run cmd.exe @("/c", (Join-Path $src "plugin\build.bat")) $src
    Step "2b. RoadDeck Screen (DLL + mod .scs)"
    Run powershell.exe @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $src "mod-screen\build.ps1"), "-Version", $Version, "-SansTests") $src
    Step "2c. map-export autonome (ts-map $($TSMAP_COMMIT.Substring(0, 8)) + correctif RoadDeck, dotnet publish self-contained)"
    $ts = Join-Path $work "ts-map"
    if (-not (Test-Path (Join-Path $ts ".git"))) { Run git @("clone", "-q", $TSMAP_REPO, $ts) $work }
    Run git @("fetch", "-q", "origin") $ts
    Run git @("checkout", "-q", "-f", $TSMAP_COMMIT) $ts
    Run git @("clean", "-q", "-fdx") $ts
    Run git @("apply", (Join-Path $src "server\tools\map-export\ts-map.patch")) $ts
    $mx = Join-Path $work "map-export"
    Remove-Item -Recurse -Force $mx -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force $mx | Out-Null
    Copy-Item (Join-Path $src "server\tools\map-export\Program.cs"), (Join-Path $src "server\tools\map-export\map-export.csproj") $mx
    $bin = Join-Path $work "bin"
    Remove-Item -Recurse -Force $bin -ErrorAction SilentlyContinue
    Run dotnet @("publish", "-c", "Release", "-r", "win-x64", "--self-contained", "true", "-nologo", "-v", "q",
        "-p:PublishSingleFile=true", "-p:IncludeNativeLibrariesForSelfExtract=true", "-p:EnableCompressionInSingleFile=true",
        "-p:DebugType=none", "-p:TsMapDir=$(Join-Path $ts 'TsMap')", "-o", $bin) $mx
    Copy-Item (Join-Path $src "plugin\build\roaddeck_telemetry.dll"), (Join-Path $src "mod-screen\plugin\build\roaddeck_screen.dll"), (Join-Path $src "mod-screen\build\RoadDeck_Screen.scs") $bin
    Copy-Item (Join-Path $ts "LICENSE") (Join-Path $bin "ts-map-LICENSE.txt")
    Step "2d. Lanceur RoadDeck.exe (.NET Framework 4.8, inclus dans Windows 10 et 11)"
    $lb = Join-Path $work "launcher"
    Remove-Item -Recurse -Force $lb -ErrorAction SilentlyContinue
    Run dotnet @("build", (Join-Path $src "launcher\RoadDeck.Launcher.csproj"), "-c", "Release", "-nologo", "-v", "q", "-p:Version=$Version", "-o", $lb) $src
    Copy-Item (Join-Path $lb "RoadDeck.exe") $bin
    # licences de ce qui est intégré à map-export.exe : runtime .NET, Newtonsoft.Json, System.Drawing.Common
    $dn = Split-Path -Parent (Get-Command dotnet).Source
    $nuget = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { Join-Path $env:USERPROFILE ".nuget\packages" }
    $dotnetLic = [ordered]@{
        "dotnet-runtime-LICENSE.txt"               = Join-Path $dn "LICENSE.txt"
        "dotnet-runtime-ThirdPartyNotices.txt"     = Join-Path $dn "ThirdPartyNotices.txt"
        "newtonsoft-json-LICENSE.txt"              = Join-Path $nuget "newtonsoft.json\13.0.3\LICENSE.md"
        "system-drawing-common-LICENSE.txt"        = Join-Path $nuget "system.drawing.common\9.0.0\LICENSE.TXT"
        "system-drawing-common-ThirdPartyNotices.txt" = Join-Path $nuget "system.drawing.common\9.0.0\THIRD-PARTY-NOTICES.TXT"
    }
    foreach ($k in $dotnetLic.Keys) {
        if (Test-Path $dotnetLic[$k]) { Copy-Item $dotnetLic[$k] (Join-Path $bin $k) } else { Write-Host "   licence introuvable : $($dotnetLic[$k])" -ForegroundColor Yellow }
    }
}
$bin = Join-Path $work "bin"

# ------------------------------------------------------------------ 3. Node.js officiel
Step "3. Node.js $NODE_VERSION"
New-Item -ItemType Directory -Force (Join-Path $stage "node") | Out-Null
if ($NodeExe) {
    Copy-Item $NodeExe (Join-Path $stage "node\node.exe")
    $nv = (& $NodeExe --version).Trim()
    Write-Host "   node.exe fourni : $nv (licence : texte de Node.js $NODE_VERSION si disponible)" -ForegroundColor Yellow
} else {
    $nz = "node-v$NODE_VERSION-win-x64"
    $zip = Join-Path $work "$nz.zip"
    if (-not (Test-Path $zip)) {
        Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$NODE_VERSION/$nz.zip" -OutFile "$zip.part"
        Move-Item -Force "$zip.part" $zip
    }
    $sums = (Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt").Content
    $expected = ([regex]::Match($sums, "([0-9a-f]{64})\s+$([regex]::Escape("$nz.zip"))")).Groups[1].Value
    $actual = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLower()
    if (-not $expected -or $expected -ne $actual) { Remove-Item $zip; throw "Node.js : empreinte SHA-256 incorrecte ($actual, attendu $expected)" }
    $nd = Join-Path $work "node"
    Remove-Item -Recurse -Force $nd -ErrorAction SilentlyContinue
    Expand-Archive $zip $nd
    Copy-Item (Join-Path $nd "$nz\node.exe") (Join-Path $stage "node\node.exe")
    Copy-Item (Join-Path $nd "$nz\LICENSE") (Join-Path $work "node-LICENSE.txt")
}

# ------------------------------------------------------------------ 4. assemblage
Step "4. Assemblage"
$srv = Join-Path $stage "server"
Copy-Item -Recurse (Join-Path $src "server") $srv
Remove-Item -Recurse -Force (Join-Path $srv "test")
Copy-Item -Recurse (Join-Path $src "web") (Join-Path $stage "web")
Run npm.cmd @("ci", "--omit=dev", "--no-fund", "--no-audit", "--loglevel=error") $srv
New-Item -ItemType Directory -Force (Join-Path $stage "tools\map-export"), (Join-Path $stage "jeu\plugins"), (Join-Path $stage "jeu\mod"), (Join-Path $stage "licences") | Out-Null
Copy-Item (Join-Path $bin "map-export.exe") (Join-Path $stage "tools\map-export")
if (-not (Test-Path (Join-Path $bin "RoadDeck.exe"))) { throw "RoadDeck.exe absent de $bin : relancez sans -SansCompilation" }
Copy-Item (Join-Path $bin "RoadDeck.exe") $stage
Copy-Item (Join-Path $bin "roaddeck_telemetry.dll"), (Join-Path $bin "roaddeck_screen.dll") (Join-Path $stage "jeu\plugins")
Copy-Item (Join-Path $src "mod-screen\plugin\roaddeck_screen.ini") (Join-Path $stage "jeu\plugins")
Copy-Item (Join-Path $bin "RoadDeck_Screen.scs") (Join-Path $stage "jeu\mod")
foreach ($f in "RoadDeck.bat", "RoadDeck-sans-fenetre.vbs", "Arreter-RoadDeck.bat", "Installer.bat", "Desinstaller.bat") { Copy-Item (Join-Path $src "packaging\$f") $stage }
# scripts PowerShell 5.1 : UTF-8 avec BOM (accents)
Write-Utf8Bom (Join-Path $stage "install.ps1") ([IO.File]::ReadAllText((Join-Path $src "packaging\install.ps1")))
Write-Utf8Bom (Join-Path $stage "LISEZMOI.txt") ([IO.File]::ReadAllText((Join-Path $src "packaging\LISEZMOI.txt")).Replace("{VERSION}", $Version).Replace("`r`n", "`n").Replace("`n", "`r`n"))
Set-Content -Encoding ASCII (Join-Path $stage "VERSION.txt") "$Version ($commit)"
Copy-Item (Join-Path $src "LICENSE") (Join-Path $stage "LICENSE.txt")
Copy-Item (Join-Path $src "THIRD_PARTY.md") $stage
# licences tierces
$lic = Join-Path $stage "licences"
foreach ($f in Get-ChildItem $bin -File | Where-Object { $_.Name -match '-(LICENSE|ThirdPartyNotices)\.txt$' }) { Copy-Item $f.FullName $lic }
if (Test-Path (Join-Path $work "node-LICENSE.txt")) { Copy-Item (Join-Path $work "node-LICENSE.txt") (Join-Path $lic "nodejs-LICENSE.txt") }
Copy-Item (Join-Path $src "web\vendor\leaflet\LICENSE.txt") (Join-Path $lic "leaflet-LICENSE.txt")
Copy-Item (Join-Path $src "web\fonts\OFL-Inter.txt") (Join-Path $lic "inter-OFL.txt")
Copy-Item (Join-Path $src "plugin\sdk\sdk_license.txt") (Join-Path $lic "scs-sdk-LICENSE.txt")
# dépendances npm, y compris les paquets à portée (@scope\nom) : npm-<scope>-<nom>-LICENSE.txt
$nm = Join-Path $srv "node_modules"
$pkgs = foreach ($d in Get-ChildItem $nm -Directory) {
    if ($d.Name.StartsWith("@")) { Get-ChildItem $d.FullName -Directory } elseif ($d.Name -ne ".bin") { $d }
}
foreach ($d in $pkgs) {
    $id = $d.FullName.Substring($nm.Length + 1).Replace("\", "-").TrimStart("@")
    foreach ($l in Get-ChildItem $d.FullName -File | Where-Object { $_.Name -match '^(LICEN[CS]E|COPYING)' }) {
        $base = [IO.Path]::GetFileNameWithoutExtension($l.Name).ToUpper()
        Copy-Item $l.FullName (Join-Path $lic "npm-$id-$base.txt")
    }
}
# icône des raccourcis : PNG 192 px dans un conteneur .ico (Windows Vista+)
$png = [IO.File]::ReadAllBytes((Join-Path $stage "web\icons\icon-192.png"))
$ms = New-Object IO.MemoryStream
$w = New-Object IO.BinaryWriter $ms
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
$w.Write([byte]192); $w.Write([byte]192); $w.Write([byte]0); $w.Write([byte]0); $w.Write([uint16]1); $w.Write([uint16]32)
$w.Write([uint32]$png.Length); $w.Write([uint32]22); $w.Write($png); $w.Flush()
[IO.File]::WriteAllBytes((Join-Path $stage "web\icons\roaddeck.ico"), $ms.ToArray())

# contrôle : aucune donnée locale ni fichier de jeu dans le paquet
$bad = Get-ChildItem -Recurse $stage -File | Where-Object { $_.FullName -match '\\server\\(data|cert|cache)\\' -or $_.Name -match '\.(raw\.json|log|pem|key)$' }
if ($bad) { throw "fichiers à ne pas publier dans le paquet : $($bad.FullName -join ', ')" }

# ------------------------------------------------------------------ 5. zip
Step "5. Archive"
$zipOut = Join-Path $Sortie "$name.zip"
Remove-Item $zipOut -ErrorAction SilentlyContinue
Run $bsdtar @("-a", "-c", "-f", $zipOut, "-C", $Sortie, $name) $Sortie
$hash = Write-Sha256 $zipOut
$mb = [math]::Round((Get-Item $zipOut).Length / 1MB, 1)
Write-Host "Paquet prêt : $zipOut ($mb Mo) (version « portable »)" -ForegroundColor Green
Write-Host "SHA-256     : $hash"

# ------------------------------------------------------------------ 6. installeur
Build-Setup $zipOut $src $Version
