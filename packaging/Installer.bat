@echo off
rem RoadDeck : installation (voir LISEZMOI.txt)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
pause
