@echo off
rem RoadDeck Screen : installation (voir LISEZMOI.txt)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
pause
