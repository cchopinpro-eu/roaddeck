# Installe la « Voix RoadDeck » : Piper (TTS neuronal local, licence MIT) + les voix françaises officielles
# de rhasspy/piper-voices v1.0.0 (siwis medium/low, tom, upmc jessica/pierre, gilles, mls 125 locuteurs, mls_1840),
# avec leur MODEL_CARD (licence de chaque voix). La voix se choisit ensuite sur la page voix.html.
# Tout va dans %LOCALAPPDATA%\RoadDeck\piper (hors du projet). Relancer ensuite le serveur RoadDeck.
# Usage : powershell -ExecutionPolicy Bypass -File server\tools\install-piper.ps1 [-Minimal]
#   -Minimal : Piper + la voix par défaut seulement (fr_FR-siwis-medium, CC-BY 4.0), ≈ 90 Mo ; c'est ce que
#              lancent l'installeur et l'appli (« Installer la voix ») au premier besoin.
# Licences : Piper MIT (binaire Windows avec espeak-ng, GPL-3.0) ; voix : voir chaque MODEL_CARD
# (siwis CC-BY 4.0, tom AGPL-3.0, upmc CC-BY-SA 4.0, gilles CC0, mls CC-BY 4.0) et THIRD_PARTY.md.
param([switch]$Minimal)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
if ($env:ROADDECK_PIPER_DIR) { $root = $env:ROADDECK_PIPER_DIR } else { $root = $null }
if (-not $root) { $root = Join-Path $env:LOCALAPPDATA 'RoadDeck\piper' }
$dl = Join-Path $root 'dl'
$voices = Join-Path $root 'voices'
New-Item -ItemType Directory -Force $dl, $voices | Out-Null
# téléchargement dans un fichier .part renommé à la fin (pas de fichier tronqué en cas de coupure)
function Get-Fichier($url, $out) {
  $part = "$out.part"
  Invoke-WebRequest -UseBasicParsing $url -OutFile $part
  Move-Item -Force $part $out
}
$zip = Join-Path $dl 'piper_windows_amd64.zip'
if (-not (Test-Path (Join-Path $root 'piper\piper.exe'))) {
  Write-Host 'Téléchargement de Piper (release officielle rhasspy/piper)...'
  Get-Fichier 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip' $zip
  Expand-Archive -Force $zip $root
}
$hf = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/fr/fr_FR'
$list = 'siwis/medium', 'siwis/low', 'tom/medium', 'upmc/medium', 'gilles/low', 'mls/medium', 'mls_1840/low'
if ($Minimal) { $list = @('siwis/medium') }
foreach ($v in $list) {
  $name, $q = $v -split '/'
  $id = "fr_FR-$name-$q"
  foreach ($f in "$id.onnx", "$id.onnx.json") {
    $out = Join-Path $voices $f
    if (-not (Test-Path $out)) { Write-Host "Téléchargement de $f..."; Get-Fichier "$hf/$v/$f" $out }
  }
  $card = Join-Path $voices "$id.MODEL_CARD"
  if (-not (Test-Path $card)) { Get-Fichier "$hf/$v/MODEL_CARD" $card }
}
Write-Host "Voix RoadDeck installées dans $root. (Le serveur RoadDeck les prend en compte tout seul ; sinon, relancez-le.)"
Write-Host "Échantillons et latences (facultatif) : cd server ; node tools/voice-samples.js"
