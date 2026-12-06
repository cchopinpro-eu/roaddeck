@echo off
rem RoadDeck : desinstallation (plugins, mod, raccourcis, pare-feu ; carte et reglages gardes sauf si demande)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Desinstaller %*
pause
