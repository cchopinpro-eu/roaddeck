@echo off
rem Ferme RoadDeck Overlay (equivalent de « Quitter » dans le menu de l'icone)
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*roaddeck*overlay*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
