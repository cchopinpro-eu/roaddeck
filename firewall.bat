@echo off
rem Ouvre les ports 8080 (HTTP) et 8443 (HTTPS) en TCP entrant pour RoadDeck. A lancer en tant qu'administrateur.
netsh advfirewall firewall delete rule name="RoadDeck 8080" 1>NUL 2>NUL
netsh advfirewall firewall delete rule name="RoadDeck 8443" 1>NUL 2>NUL
netsh advfirewall firewall add rule name="RoadDeck 8080" dir=in action=allow protocol=TCP localport=8080 profile=private,domain
if errorlevel 1 goto echec
netsh advfirewall firewall add rule name="RoadDeck 8443" dir=in action=allow protocol=TCP localport=8443 profile=private,domain
if errorlevel 1 goto echec
echo Regles de pare-feu ajoutees (ports 8080 et 8443).
pause
exit /b 0
:echec
echo Echec : clic droit sur firewall.bat puis "Executer en tant qu'administrateur".
pause
