@echo off
rem Lance le serveur RoadDeck et le relance quand il le demande (code 75 : nouvelle carte générée).
rem Node : node\node.exe de la version publiée s'il existe, sinon celui du PATH.
setlocal
cd /d "%~dp0"
set "NODE=node"
if exist "%~dp0..\node\node.exe" set "NODE=%~dp0..\node\node.exe"
set ROADDECK_LAUNCHER=1
:boucle
"%NODE%" index.js %*
if "%errorlevel%"=="75" (
  echo Relance de RoadDeck...
  goto boucle
)
exit /b %errorlevel%
