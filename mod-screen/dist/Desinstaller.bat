@echo off
rem RoadDeck Screen : desinstallation
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Desinstaller %*
pause
