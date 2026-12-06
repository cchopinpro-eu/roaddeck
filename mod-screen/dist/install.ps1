# RoadDeck Screen : installation pour les joueurs (Windows PowerShell 5.1+).
#
#   Installer.bat                       (double-clic) = powershell -ExecutionPolicy Bypass -File install.ps1
#   install.ps1 [-Game <dossier du jeu>] [-Ats] [-SansMod] [-Desinstaller]
#
# Copie :
#   plugin\roaddeck_screen.dll (+ roaddeck_screen.ini s'il n'existe pas déjà) -> <jeu>\bin\win_x64\plugins
#   RoadDeck_Screen.scs -> Documents\<jeu>\mod   (sauf -SansMod : version Steam Workshop utilisée)
# Rien d'autre n'est modifié (ni le profil, ni les sauvegardes, ni les fichiers du jeu).
param(
    [string]$Game = "",
    [switch]$Ats,
    [switch]$SansMod,
    [switch]$Desinstaller
)
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$gameName = if ($Ats) { "American Truck Simulator" } else { "Euro Truck Simulator 2" }
$exe = if ($Ats) { "amtrucks" } else { "eurotrucks2" }

function Find-Game {
    $candidates = @()
    foreach ($key in "HKCU:\Software\Valve\Steam", "HKLM:\SOFTWARE\WOW6432Node\Valve\Steam") {
        $p = (Get-ItemProperty $key -ErrorAction SilentlyContinue)
        foreach ($v in $p.SteamPath, $p.InstallPath) { if ($v) { $candidates += ($v -replace "/", "\") } }
    }
    $libs = @()
    foreach ($steam in ($candidates | Select-Object -Unique)) {
        $libs += $steam
        $vdf = Join-Path $steam "steamapps\libraryfolders.vdf"
        if (Test-Path $vdf) {
            foreach ($m in [regex]::Matches((Get-Content $vdf -Raw), '"path"\s+"([^"]+)"')) { $libs += ($m.Groups[1].Value -replace "\\\\", "\") }
        }
    }
    foreach ($lib in ($libs | Select-Object -Unique)) {
        $d = Join-Path $lib "steamapps\common\$gameName"
        if (Test-Path (Join-Path $d "bin\win_x64\$exe.exe")) { return $d }
    }
    return $null
}

if (-not $Game) { $Game = Find-Game }
if (-not $Game -or -not (Test-Path (Join-Path $Game "bin\win_x64\$exe.exe"))) {
    Write-Host "$gameName introuvable. Relancez avec : install.ps1 -Game ""C:\chemin\vers\$gameName""" -ForegroundColor Red
    exit 1
}
if (Get-Process -Name $exe -ErrorAction SilentlyContinue) {
    Write-Host "$gameName est lancé : fermez le jeu puis relancez l'installation." -ForegroundColor Red
    exit 1
}
$plugins = Join-Path $Game "bin\win_x64\plugins"
$modDir = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "$gameName\mod"

if ($Desinstaller) {
    Remove-Item (Join-Path $plugins "roaddeck_screen.dll") -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $plugins "roaddeck_screen.ini") -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $modDir "RoadDeck_Screen.scs") -ErrorAction SilentlyContinue
    Write-Host "RoadDeck Screen désinstallé." -ForegroundColor Green
    exit 0
}

New-Item -ItemType Directory -Force $plugins | Out-Null
Copy-Item (Join-Path $here "plugin\roaddeck_screen.dll") $plugins -Force
if (-not (Test-Path (Join-Path $plugins "roaddeck_screen.ini"))) { Copy-Item (Join-Path $here "plugin\roaddeck_screen.ini") $plugins }
Write-Host "Plugin installé : $plugins\roaddeck_screen.dll" -ForegroundColor Green
if (-not $SansMod) {
    New-Item -ItemType Directory -Force $modDir | Out-Null
    Copy-Item (Join-Path $here "RoadDeck_Screen.scs") $modDir -Force
    Write-Host "Mod copié : $modDir\RoadDeck_Screen.scs" -ForegroundColor Green
}
Write-Host ""
Write-Host "Ensuite :"
Write-Host " 1. lancez RoadDeck (serveur) sur ce PC ;"
Write-Host " 2. dans le jeu, activez « RoadDeck Screen » dans le gestionnaire de mods (au-dessus des mods de GPS) ;"
Write-Host " 3. au premier lancement, acceptez le message du jeu sur les fonctions avancées du SDK (plugins)."
