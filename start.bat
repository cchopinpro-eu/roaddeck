@echo off
rem Lance le serveur RoadDeck (http://<IP du PC>:8080), depuis les sources
title RoadDeck
rem Overlay dans le jeu (HUD + GPS) : mettre AVEC_OVERLAY=1, ou lancer « start.bat overlay »
set AVEC_OVERLAY=0
if /i "%~1"=="overlay" set AVEC_OVERLAY=1
if "%AVEC_OVERLAY%"=="1" call "%~dp0overlay\start-overlay.bat"
cd /d "%~dp0server"
where node >nul 2>nul || (echo Node.js est introuvable. Installez-le depuis nodejs.org & pause & exit /b 1)
if not exist node_modules (
  echo Installation des dependances...
  call npm install --no-fund --no-audit || (pause & exit /b 1)
)
call .\run.cmd
pause
