@echo off
rem RoadDeck : lance le serveur (fenetre console : la fermer arrete RoadDeck) et ouvre la page de connexion.
rem   RoadDeck.bat --sans-navigateur   : sans ouvrir le navigateur
title RoadDeck
cd /d "%~dp0"
set "PORT=%ROADDECK_PORT%"
if "%PORT%"=="" set PORT=8080
if /i not "%~1"=="--sans-navigateur" start "" /min cmd /c "ping -n 5 127.0.0.1 >nul & start http://localhost:%PORT%/connect"
call "%~dp0server\run.cmd"
echo.
echo RoadDeck s'est arrete. Appuyez sur une touche pour fermer.
pause >nul
