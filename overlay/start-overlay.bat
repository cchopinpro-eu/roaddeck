@echo off
rem Lance RoadDeck Overlay (HUD + GPS par-dessus ETS2). Icone dans la zone de notification, a cote de l'horloge.
rem Raccourcis par defaut : F8 = GPS, Maj+F8 = HUD, F9 = mode edition. Reglages : overlay\config.json
setlocal
pushd "%~dp0"
where node >nul 2>nul || (echo Node.js est introuvable. Installez-le depuis nodejs.org & popd & pause & exit /b 1)
if not exist node_modules\electron\dist\electron.exe (
  echo Installation d'Electron ^(une seule fois, ~100 Mo^)...
  call npm install --no-fund --no-audit || (popd & pause & exit /b 1)
  if not exist node_modules\electron\dist\electron.exe node node_modules\electron\install.js
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
popd
endlocal
