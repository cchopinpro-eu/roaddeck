@echo off
rem Arrete RoadDeck (processus node de ce dossier)
powershell -NoProfile -Command "$d = '%~dp0'; Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($d, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; 'RoadDeck arrete (processus ' + $_.ProcessId + ')' }"
