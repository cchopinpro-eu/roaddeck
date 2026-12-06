@echo off
rem Arrete le serveur RoadDeck (processus node qui ecoute sur le port 8080)
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":8080 .*LISTENING"') do (
  echo Arret du processus %%p
  taskkill /PID %%p /F >nul
)
