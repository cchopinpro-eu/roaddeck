# RoadDeck : assistant d'installation et de désinstallation (Windows PowerShell 5.1+), pour les joueurs.
#
#   RoadDeck-Setup.exe  (double-clic)  = installeur en un seul fichier : il décompresse le paquet dans un dossier
#                                        temporaire puis lance ce script en mode silencieux (installer\, recommandé)
#   Installer.bat       (double-clic)  = powershell -ExecutionPolicy Bypass -File install.ps1 (paquet zip « portable »)
#   Desinstaller.bat    (double-clic)  = install.ps1 -Desinstaller
#
# Ce que fait l'installation (rien d'autre n'est modifié : ni le profil, ni les sauvegardes, ni les fichiers du jeu) :
#   1. copie RoadDeck dans %LOCALAPPDATA%\Programs\RoadDeck (les données d'une version précédente sont gardées) ;
#   2. copie les plugins dans <jeu>\bin\win_x64\plugins : roaddeck_telemetry.dll (télémétrie) et, pour l'écran GPS
#      en jeu, roaddeck_screen.dll (+ roaddeck_screen.ini s'il n'existe pas) ;
#   3. copie le mod RoadDeck_Screen.scs dans Documents\Euro Truck Simulator 2\mod (à activer dans le jeu) ;
#   4. crée les raccourcis « RoadDeck » (Bureau et menu Démarrer) vers RoadDeck.exe (lanceur, zone de notification) ;
#      démarrage avec le jeu : le plugin de télémétrie lance RoadDeck quand le jeu le charge, s'il ne tourne pas déjà
#      (commande enregistrée dans HKCU\Software\RoadDeck : LaunchCommand, LaunchWithGame, Port ; plugin/autolaunch.h) ;
#   5. en option : règles du pare-feu (TCP 8080, 8443 et 80, UDP 5353 pour roaddeck.local ; réseau privé ;
#      droits administrateur demandés) et
#      téléchargement de la voix (Piper + voix Siwis, ≈ 90 Mo).
# Tout est noté dans install.json (dossier de RoadDeck) pour la désinstallation.
#
# Options : -Game <dossier du jeu> -Documents <dossier utilisateur du jeu> -Destination <dossier de RoadDeck>
#           -SansEcranGPS -SansRaccourcis -SansLancementAuto -LancementAuto oui|non -PareFeu oui|non -Voix oui|non
#           -Silencieux -Desinstaller [-Tout]
#           -Raccourcis <dossier>     raccourci créé dans ce dossier seulement (tests ; défaut : Bureau et menu Démarrer)
#           -CleRegistre <clé>        clé du démarrage avec le jeu (défaut HKCU:\Software\RoadDeck ; « aucune » : rien écrit)
#           -TrouverJeu               affiche le dossier du jeu trouvé et s'arrête (code 2 si introuvable)
#           -SortieUtf8               sortie en UTF-8 (lue par RoadDeck-Setup.exe)
# Chaque étape de l'installation affiche « Étape n/6 : ... » (barre de progression de RoadDeck-Setup.exe).
# Codes de sortie : 0 terminé, 1 erreur, 2 jeu introuvable, 3 jeu lancé (fermez-le puis relancez).
param(
    [string]$Game = "",
    [string]$Documents = "",
    [string]$Destination = "",
    [switch]$SansEcranGPS,
    [switch]$SansRaccourcis,
    [switch]$SansLancementAuto,
    [ValidateSet("", "oui", "non")][string]$LancementAuto = "",
    [string]$Raccourcis = "",
    [string]$CleRegistre = "HKCU:\Software\RoadDeck",
    [switch]$TrouverJeu,
    [switch]$SortieUtf8,
    [ValidateSet("", "oui", "non")][string]$PareFeu = "",
    [ValidateSet("", "oui", "non")][string]$Voix = "",
    [switch]$Silencieux,
    [switch]$Desinstaller,
    [switch]$Tout
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
if ($SortieUtf8) { try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch {} }
if ($SansLancementAuto) { $LancementAuto = "non" }
$here = $PSScriptRoot
$gameName = "Euro Truck Simulator 2"
if (-not $Destination) { $Destination = Join-Path $env:LOCALAPPDATA "Programs\RoadDeck" }
if (-not $Documents) { $Documents = Join-Path ([Environment]::GetFolderPath("MyDocuments")) $gameName }
$manifest = Join-Path $Destination "install.json"

function Say($m, $c = "Gray") { Write-Host $m -ForegroundColor $c }
function Step($n, $m) { Write-Host "Étape $n/6 : $m" -ForegroundColor Cyan }
function Ask($question, $default) {
    if ($Silencieux) { return $default }
    $d = if ($default) { "O/n" } else { "o/N" }
    $r = Read-Host "$question [$d]"
    if (-not $r) { return $default }
    return $r -match "^[oOyY]"
}
function Is-GameDir($d) { return $d -and (Test-Path (Join-Path $d "bin\win_x64\eurotrucks2.exe")) -and (Test-Path (Join-Path $d "def.scs")) }

# Dossier du jeu : journal du jeu (dernier lancement), bibliothèques Steam, clé de désinstallation, emplacements courants
function Find-Game {
    $c = @()
    $log = Join-Path $Documents "game.log.txt"
    if (Test-Path $log) {
        $m = [regex]::Matches((Get-Content $log -Raw -Encoding Default), '\[fs\] device (.+?)[\\/](?:base|def)\.scs mounted')
        if ($m.Count) { $c += ($m[$m.Count - 1].Groups[1].Value -replace "/", "\") }
    }
    foreach ($key in "HKCU:\Software\Valve\Steam", "HKLM:\SOFTWARE\WOW6432Node\Valve\Steam") {
        $p = Get-ItemProperty $key -ErrorAction SilentlyContinue
        foreach ($v in $p.SteamPath, $p.InstallPath) {
            if (-not $v) { continue }
            $steam = $v -replace "/", "\"
            $c += Join-Path $steam "steamapps\common\$gameName"
            $vdf = Join-Path $steam "steamapps\libraryfolders.vdf"
            if (Test-Path $vdf) {
                foreach ($m in [regex]::Matches((Get-Content $vdf -Raw), '"path"\s+"([^"]+)"')) { $c += Join-Path ($m.Groups[1].Value -replace "\\\\", "\") "steamapps\common\$gameName" }
            }
        }
    }
    $u = Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Steam App 227300" -ErrorAction SilentlyContinue
    if ($u -and $u.InstallLocation) { $c += $u.InstallLocation }
    foreach ($drive in "C", "D", "E", "F") { $c += "${drive}:\Games\$gameName", "${drive}:\SteamLibrary\steamapps\common\$gameName", "${drive}:\$gameName" }
    foreach ($d in $c) { if (Is-GameDir $d) { return (Resolve-Path $d).Path } }
    return $null
}

if ($TrouverJeu) {
    $g = if ($Game) { $Game } else { Find-Game }
    if (Is-GameDir $g) { Write-Output (Resolve-Path $g).Path; exit 0 }
    exit 2
}

# Règles : RoadDeck 8080 / 8443 (appli), RoadDeck 80 (adresse courte http://roaddeck.local), RoadDeck mDNS (UDP 5353)
$fwRules = @(@("RoadDeck 8080", "TCP", 8080), @("RoadDeck 8443", "TCP", 8443), @("RoadDeck 80", "TCP", 80), @("RoadDeck mDNS", "UDP", 5353))
# Le jeu tourne-t-il depuis ce dossier ? (QueryFullProcessImageName lit aussi le chemin d'un jeu lancé avec d'autres
# droits ; chemin illisible : on suppose que oui)
function Test-GameRunning($dir) {
    $procs = @(Get-Process -Name eurotrucks2 -ErrorAction SilentlyContinue)
    if (-not $procs.Count) { return $false }
    if (-not $dir) { return $true }
    try {
        if (-not ("RoadDeckProc" -as [type])) {
            Add-Type -Namespace "" -Name RoadDeckProc -MemberDefinition @"
[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool i, int pid);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr h, int f, System.Text.StringBuilder s, ref int n);
public static string PathOf(int pid) { var h = OpenProcess(0x1000, false, pid); if (h == IntPtr.Zero) return null; try { var sb = new System.Text.StringBuilder(1024); int n = sb.Capacity; return QueryFullProcessImageName(h, 0, sb, ref n) ? sb.ToString() : null; } finally { CloseHandle(h); } }
"@
        }
        foreach ($p in $procs) {
            $exe = [RoadDeckProc]::PathOf($p.Id)
            if (-not $exe -or $exe.StartsWith($dir.TrimEnd("\") + "\", [StringComparison]::OrdinalIgnoreCase)) { return $true }
        }
        return $false
    } catch { return $true }
}

function Firewall($add) {
    $cmd = ($fwRules | ForEach-Object { "netsh advfirewall firewall delete rule name=`"$($_[0])`" | Out-Null" }) -join '; '
    if ($add) { $cmd += '; ' + (($fwRules | ForEach-Object { "netsh advfirewall firewall add rule name=`"$($_[0])`" dir=in action=allow protocol=$($_[1]) localport=$($_[2]) profile=private,domain" }) -join '; ') }
    try {
        $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList "-NoProfile", "-Command", $cmd
        return $p.ExitCode -eq 0
    } catch { return $false }
}

# Arrêt du lanceur RoadDeck.exe installé dans $Destination (son serveur Node s'arrête avec lui)
function Stop-RoadDeck {
    Get-Process -Name RoadDeck -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($Destination, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 }
}

function Shortcut($lnk, $target, $workdir) {
    $sh = New-Object -ComObject WScript.Shell
    $s = $sh.CreateShortcut($lnk)
    $s.TargetPath = $target
    $s.WorkingDirectory = $workdir
    $ico = Join-Path $workdir "web\icons\roaddeck.ico"
    if ($target -like "*.exe") { $s.IconLocation = "$target,0" } elseif (Test-Path $ico) { $s.IconLocation = $ico }
    $s.Description = "RoadDeck : écran de bord pour Euro Truck Simulator 2"
    $s.Save()
}

# ------------------------------------------------------------------ désinstallation
if ($Desinstaller) {
    Say "Désinstallation de RoadDeck" Cyan
    $m = $null
    if (Test-Path $manifest) { $m = Get-Content $manifest -Raw -Encoding UTF8 | ConvertFrom-Json }
    $g = if ($m -and $m.game) { $m.game } else { $Game }
    if (Test-GameRunning $g) { Say "Euro Truck Simulator 2 est lancé : fermez le jeu puis relancez." Red; exit 1 }
    $files = @()
    if ($m) { $files = @($m.files) } elseif ($Game -or ($Game = Find-Game)) {
        $pl = Join-Path $Game "bin\win_x64\plugins"
        $files = @((Join-Path $pl "roaddeck_telemetry.dll"), (Join-Path $pl "roaddeck_screen.dll"), (Join-Path $pl "roaddeck_screen.ini"), (Join-Path $Documents "mod\RoadDeck_Screen.scs"))
    }
    foreach ($f in $files) { if ($f -and (Test-Path $f)) { Remove-Item -Force $f; Say "  supprimé : $f" } }
    foreach ($l in @((Join-Path ([Environment]::GetFolderPath("Desktop")) "RoadDeck.lnk"), (Join-Path ([Environment]::GetFolderPath("Programs")) "RoadDeck.lnk"))) { if (Test-Path $l) { Remove-Item -Force $l; Say "  supprimé : $l" } }
    if ($m -and $m.firewall) { if (Firewall $false) { Say "  règles du pare-feu retirées" } else { Say "  règles du pare-feu « RoadDeck 8080/8443 » à retirer à la main (droits refusés)" Yellow } }
    # lancement avec Windows (case du lanceur RoadDeck.exe)
    Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "RoadDeck" -ErrorAction SilentlyContinue
    # démarrage avec le jeu (lu par le plugin de télémétrie)
    if ($CleRegistre -and $CleRegistre -ne "aucune") { Remove-Item -Path $CleRegistre -Recurse -ErrorAction SilentlyContinue }
    Stop-RoadDeck
    # arrêt du serveur s'il tourne depuis ce dossier
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($Destination, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    $keepData = -not $Tout
    if (-not $Tout -and -not $Silencieux) { $keepData = -not (Ask "Supprimer aussi la carte générée, les réglages et la voix téléchargée ?" $false) }
    if (Test-Path $Destination) {
        if ($keepData) {
            Get-ChildItem $Destination | Where-Object { $_.Name -ne "server" } | Remove-Item -Recurse -Force
            Get-ChildItem (Join-Path $Destination "server") -ErrorAction SilentlyContinue | Where-Object { $_.Name -notin "data", "cert", "cache" } | Remove-Item -Recurse -Force
            Say "  programme supprimé ; carte et réglages gardés dans $Destination\server" Yellow
        } else {
            Remove-Item -Recurse -Force $Destination
            $local = Join-Path $env:LOCALAPPDATA "RoadDeck"
            if (Test-Path $local) { Remove-Item -Recurse -Force $local }
            Say "  programme, données, voix et caches supprimés"
        }
    }
    Say "RoadDeck est désinstallé. Le mod « RoadDeck Screen » disparaît du gestionnaire de mods du jeu." Green
    exit 0
}

# ------------------------------------------------------------------ installation
$version = if (Test-Path (Join-Path $here "VERSION.txt")) { (Get-Content (Join-Path $here "VERSION.txt") -Raw).Trim() } else { "?" }
Say "Installation de RoadDeck $version" Cyan
if (-not (Test-Path (Join-Path $here "server\index.js"))) { Say "Lancez Installer.bat depuis le dossier décompressé de RoadDeck." Red; exit 1 }

if (-not $Game) { $Game = Find-Game }
while (-not (Is-GameDir $Game)) {
    if ($Silencieux) { Say "$gameName introuvable : relancez avec -Game ""C:\chemin\vers\$gameName""" Red; exit 2 }
    Say "$gameName introuvable automatiquement." Yellow
    $Game = (Read-Host "Collez le dossier du jeu (celui qui contient bin, base.scs, def.scs...)").Trim('"', ' ')
}
Say "Jeu : $Game"
# jeu lancé depuis ce dossier (plugins verrouillés)
if (Test-GameRunning $Game) { Say "$gameName est lancé : fermez le jeu puis relancez l'installation." Red; exit 3 }
# installation précédente (mise à jour) : ses choix sont gardés (pare-feu, fichiers installés dans le jeu)
$previous = $null
if (Test-Path $manifest) { try { $previous = Get-Content $manifest -Raw -Encoding UTF8 | ConvertFrom-Json } catch {} }

$installed = @()
# 1. programme
Step 1 "programme"
$same = (Resolve-Path $here).Path.TrimEnd("\") -ieq ([IO.Path]::GetFullPath($Destination)).TrimEnd("\")
if (-not $same) {
    Stop-RoadDeck
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($Destination, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Say "Arrêt de RoadDeck en cours d'exécution..."; Stop-Process -Id $_.ProcessId -Force }
    New-Item -ItemType Directory -Force $Destination | Out-Null
    # données gardées d'une version à l'autre : server\data, server\cert, server\cache
    & robocopy $here $Destination /E /NFL /NDL /NJH /NJS /NP /XD (Join-Path $here "server\data") (Join-Path $here "server\cert") (Join-Path $here "server\cache") | Out-Null
    if ($LASTEXITCODE -ge 8) { Say "Échec de la copie vers $Destination" Red; exit 1 }
    Say "Programme copié : $Destination" Green
}

# 2. plugins
Step 2 "plugin et mod dans le jeu"
$plugins = Join-Path $Game "bin\win_x64\plugins"
New-Item -ItemType Directory -Force $plugins | Out-Null
Copy-Item (Join-Path $here "jeu\plugins\roaddeck_telemetry.dll") $plugins -Force
$installed += Join-Path $plugins "roaddeck_telemetry.dll"
Say "Plugin de télémétrie : $plugins\roaddeck_telemetry.dll" Green
$screen = -not $SansEcranGPS
if ($screen -and -not $Silencieux) { $screen = Ask "Installer aussi « RoadDeck Screen » (carte RoadDeck sur l'écran GPS de la cabine, DirectX 11) ?" $true }
if ($screen) {
    Copy-Item (Join-Path $here "jeu\plugins\roaddeck_screen.dll") $plugins -Force
    $installed += Join-Path $plugins "roaddeck_screen.dll"
    if (-not (Test-Path (Join-Path $plugins "roaddeck_screen.ini"))) { Copy-Item (Join-Path $here "jeu\plugins\roaddeck_screen.ini") $plugins; $installed += Join-Path $plugins "roaddeck_screen.ini" }
    $modDir = Join-Path $Documents "mod"
    New-Item -ItemType Directory -Force $modDir | Out-Null
    Copy-Item (Join-Path $here "jeu\mod\RoadDeck_Screen.scs") $modDir -Force
    $installed += Join-Path $modDir "RoadDeck_Screen.scs"
    Say "Écran GPS : $plugins\roaddeck_screen.dll et $modDir\RoadDeck_Screen.scs" Green
}

# 3. raccourcis (vers le lanceur RoadDeck.exe ; RoadDeck.bat pour un paquet sans lanceur)
Step 3 "raccourcis"
$target = Join-Path $Destination "RoadDeck.exe"
if (-not (Test-Path (Join-Path $here "RoadDeck.exe"))) { $target = Join-Path $Destination "RoadDeck.bat" }
if (-not $SansRaccourcis) {
    $dirs = if ($Raccourcis) { @($Raccourcis) } else { @([Environment]::GetFolderPath("Desktop"), [Environment]::GetFolderPath("Programs")) }
    foreach ($d in $dirs) {
        if ($d) { New-Item -ItemType Directory -Force $d | Out-Null; Shortcut (Join-Path $d "RoadDeck.lnk") $target $Destination }
    }
    Say "Raccourcis « RoadDeck » créés ($(if ($Raccourcis) { $Raccourcis } else { 'Bureau, menu Démarrer' }))" Green
}

# 3b. démarrage avec le jeu : le plugin de télémétrie lit HKCU\Software\RoadDeck au chargement du jeu (plugin/autolaunch.h).
# Le choix de l'utilisateur (case « Démarrer avec le jeu » du lanceur, LaunchWithGame) est gardé d'une version à l'autre.
Step 4 "démarrage avec le jeu"
if ($CleRegistre -eq "aucune") { Say "Démarrage avec le jeu : registre non modifié (-CleRegistre aucune)" Yellow }
else { try {
    $rk = $CleRegistre
    if (-not (Test-Path $rk)) { New-Item -Path $rk | Out-Null }
    $launch = if ($target -like "*.exe") { "`"$target`" --tray" } else { "wscript.exe `"$(Join-Path $Destination "RoadDeck-sans-fenetre.vbs")`"" }
    Set-ItemProperty -Path $rk -Name LaunchCommand -Value $launch -Type String
    Set-ItemProperty -Path $rk -Name Port -Value 8080 -Type DWord
    if ($LancementAuto) { Set-ItemProperty -Path $rk -Name LaunchWithGame -Value $(if ($LancementAuto -eq "oui") { 1 } else { 0 }) -Type DWord }
    elseif ($null -eq (Get-ItemProperty -Path $rk -Name LaunchWithGame -ErrorAction SilentlyContinue)) { Set-ItemProperty -Path $rk -Name LaunchWithGame -Value 1 -Type DWord }
    $autoOn = (Get-ItemProperty -Path $rk -Name LaunchWithGame).LaunchWithGame -ne 0
    Say ("Démarrage avec le jeu : " + $(if ($autoOn) { "activé (case « Démarrer avec le jeu » de la fenêtre RoadDeck pour le couper)" } else { "désactivé" })) Green
} catch { Say "Démarrage avec le jeu non configuré ($_) : lancez RoadDeck une fois, il s'enregistre tout seul." Yellow } }

# 4. pare-feu (règles déjà ouvertes par une installation précédente : gardées et notées pour la désinstallation)
Step 5 "pare-feu"
$fw = [bool]($previous -and $previous.firewall)
$wantFw = if ($PareFeu) { $PareFeu -eq "oui" } else { Ask "Autoriser le téléphone/la tablette à se connecter (règle du pare-feu Windows, réseau privé, droits administrateur) ?" $true }
if ($wantFw) {
    $ok = Firewall $true
    if ($ok) { $fw = $true }
    if ($ok) { Say "Pare-feu : ports 8080, 8443 et 80 et mDNS (roaddeck.local) ouverts en réseau privé" Green } else { Say "Pare-feu non modifié (droits refusés) : relancez l'installation ou autorisez Node.js quand Windows le demande." Yellow }
}

# 5. voix
Step 6 "voix de guidage"
$wantVoice = if ($Voix) { $Voix -eq "oui" } else { Ask "Télécharger la voix de guidage RoadDeck (Piper + voix Siwis, environ 90 Mo) ? Sinon, la voix du navigateur est utilisée." $true }
if ($wantVoice) {
    try { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Destination "server\tools\install-piper.ps1") -Minimal; if ($LASTEXITCODE) { throw "code $LASTEXITCODE" } }
    catch { Say "Voix non installée ($_). Elle pourra l'être plus tard depuis la page Carte et mods de RoadDeck." Yellow }
}

# fichiers installés lors d'une version précédente et toujours présents : gardés pour la désinstallation
if ($previous -and $previous.files) { foreach ($f in @($previous.files)) { if ($f -and ($installed -notcontains $f) -and (Test-Path $f)) { $installed += $f } } }
[ordered]@{ version = $version; date = (Get-Date).ToString("s"); game = $Game; documents = $Documents; destination = $Destination; files = $installed; firewall = $fw } |
    ConvertTo-Json | Set-Content -Encoding UTF8 $manifest

Say ""
Say "RoadDeck est installé." Green
Say "Ensuite :"
Say " 1. lancez « RoadDeck » (raccourci du Bureau) : sa fenêtre affiche un grand QR code et l'état du jeu ; RoadDeck"
Say "    reste ensuite près de l'horloge de Windows. Au premier lancement, la carte est générée à partir des"
Say "    fichiers du jeu (une à deux minutes), l'avancement s'affiche dans l'appli ;"
Say " 2. sur le téléphone (même Wi-Fi) : scannez le QR code, ou ouvrez roaddeck.digi-nord.eu/go ;"
Say " 3. dans le jeu : acceptez le message sur les « fonctions avancées du SDK » au premier lancement, et activez"
Say "    « RoadDeck Screen » dans le gestionnaire de mods si vous voulez la carte sur l'écran GPS de la cabine."
if (-not $Silencieux) { if (Ask "Lancer RoadDeck maintenant ?" $true) { Start-Process $target -WorkingDirectory $Destination } }
