# RoadDeck Screen - construction complète (Windows PowerShell 5.1+). N'installe RIEN dans le jeu.
#
#   powershell -ExecutionPolicy Bypass -File build.ps1 [-Version 1.0.0] [-TestUrl http://127.0.0.1:8080/ingame/scene.txt] [-SansTests]
#
# Étapes :
#  1. plugin\build.bat : roaddeck_screen.dll + hooktest.exe (Visual Studio, même outillage que plugin\build.bat) ;
#  2. tools\build_mod.py : build\RoadDeck_Screen.scs (mod classique) et build\workshop\ (Steam Workshop) ;
#  3. tests hors jeu : hooktest hook (hook D3D11 + texture partagée + image du serveur relue par un faux « jeu »),
#     node ..\server\test\ingame.js (scènes), scènes de référence (autoroute, sortie, échangeur, rond-point, Paris,
#     conduite libre : ..\server\test\ingame-scenes.js) avec leur temps de dessin, aperçus dans build\preview ;
#  4. paquet joueur build\RoadDeck_Screen_<version>.zip (mod + plugin + installeur + LISEZMOI).
param(
    [string]$Version = "1.0.0",
    [string]$TestUrl = "http://127.0.0.1:8080/ingame/scene.txt",
    [switch]$SansTests
)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$build = Join-Path $root "build"
$pluginBuild = Join-Path $root "plugin\build"
function Step($m) { Write-Host "== $m" -ForegroundColor Cyan }

New-Item -ItemType Directory -Force $build | Out-Null

Step "1. Compilation du plugin"
& cmd.exe /c (Join-Path $root "plugin\build.bat")
if ($LASTEXITCODE) { throw "compilation du plugin en échec" }

Step "2. Mod SCS"
& python -I (Join-Path $root "tools\build_mod.py") $build --version $Version
if ($LASTEXITCODE) { throw "build_mod.py a échoué" }

if (-not $SansTests) {
    Step "3. Tests hors jeu"
    & (Join-Path $pluginBuild "hooktest.exe") hook $TestUrl (Join-Path $build "test_texture_relue.png")
    if ($LASTEXITCODE) { throw "hooktest : échec (voir ci-dessus)" }
    # téléphone VTC (texture signature 512 x 1008 du mod RoadDeck HUD) : écran du serveur ou écran hors ligne
    & (Join-Path $pluginBuild "hooktest.exe") phone $TestUrl (Join-Path $build "test_telephone_relu.png") 1
    if ($LASTEXITCODE) { throw "hooktest phone : échec (voir ci-dessus)" }
    $scenes = Join-Path $build "scenes"
    Push-Location (Join-Path $root "..\server")
    try {
        & node test/ingame.js --out $scenes
        if ($LASTEXITCODE) { throw "test/ingame.js : échec" }
        & node test/ingame-scenes.js $scenes
        if ($LASTEXITCODE) { throw "test/ingame-scenes.js : échec" }
    } finally { Pop-Location }
    $files = @(Get-ChildItem $scenes -Filter "scene_*.txt" | Sort-Object Name)
    foreach ($f in $files) {
        $t = & (Join-Path $pluginBuild "hooktest.exe") drawbench $f.FullName 10
        Write-Host ("   {0,-24} {1}" -f $f.Name, $t)
    }
    & python -I (Join-Path $root "tools\preview.py") (Join-Path $pluginBuild "hooktest.exe") (Join-Path $build "preview") @($files | ForEach-Object { $_.FullName })
    if ($LASTEXITCODE) { throw "aperçus : échec" }
}

Step "4. Paquet joueur"
$name = "RoadDeck_Screen_$Version"
$stage = Join-Path $build $name
Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force (Join-Path $stage "plugin") | Out-Null
Copy-Item (Join-Path $build "RoadDeck_Screen.scs") $stage
Copy-Item (Join-Path $pluginBuild "roaddeck_screen.dll"), (Join-Path $root "plugin\roaddeck_screen.ini") (Join-Path $stage "plugin")
Copy-Item (Join-Path $root "dist\install.ps1"), (Join-Path $root "dist\Installer.bat"), (Join-Path $root "dist\Desinstaller.bat") $stage
Copy-Item (Join-Path $root "..\web\fonts\OFL-Inter.txt") (Join-Path $stage "LICENCE-Inter-OFL.txt")   # police intégrée au plugin
(Get-Content (Join-Path $root "dist\LISEZMOI.txt") -Raw -Encoding UTF8).Replace("{VERSION}", $Version) | Set-Content (Join-Path $stage "LISEZMOI.txt") -Encoding UTF8
$zip = Join-Path $build "$name.zip"
Remove-Item $zip -ErrorAction SilentlyContinue
Compress-Archive -Path $stage -DestinationPath $zip
Write-Host "Paquet prêt : $zip" -ForegroundColor Green
Write-Host "Mod seul    : $(Join-Path $build 'RoadDeck_Screen.scs')"
Write-Host "Workshop    : $(Join-Path $build 'workshop')"
