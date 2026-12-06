@echo off
rem Copie la DLL de telemetrie dans le dossier plugins d'ETS2 (le jeu doit etre ferme). Pour les sources ;
rem la version publiee a son propre installeur (Installer.bat).
rem   install.bat ["C:\chemin\vers\Euro Truck Simulator 2"]
rem Sans argument : ROADDECK_GAME_DIR, sinon detection automatique (server\mapsources.js : journal du jeu, Steam).
setlocal
set "ETS2=%~1"
if "%ETS2%"=="" set "ETS2=%ROADDECK_GAME_DIR%"
if "%ETS2%"=="" for /f "usebackq delims=" %%d in (`node -e "console.log(require(require('path').resolve(process.argv[1])).findGameDir().dir||'')" "%~dp0..\server\mapsources.js"`) do set "ETS2=%%d"
if "%ETS2%"=="" (
  echo Euro Truck Simulator 2 introuvable : install.bat "C:\chemin\vers\Euro Truck Simulator 2"
  exit /b 1
)
set "DEST=%ETS2%\bin\win_x64\plugins"
tasklist /FI "IMAGENAME eq eurotrucks2.exe" | find /I "eurotrucks2.exe" >nul
if not errorlevel 1 (
  echo Euro Truck Simulator 2 est lance : fermez le jeu avant d'installer.
  exit /b 1
)
if not exist "%DEST%" mkdir "%DEST%"
copy /Y "%~dp0build\roaddeck_telemetry.dll" "%DEST%\" || exit /b 1
echo DLL installee dans %DEST%
endlocal
