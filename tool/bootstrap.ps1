# ROOST — régénère les dossiers plateformes (android/, windows/, linux/)
# avec le Flutter installé sur cette machine, sans toucher à lib/.
# Utilise sous Windows :  powershell -ExecutionPolicy Bypass -File tool\bootstrap.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Get-Command flutter -ErrorAction SilentlyContinue)) {
  throw "Flutter introuvable. Installe Flutter (https://docs.flutter.dev/get-started/install) puis relance ce script."
}

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("roost-bootstrap-" + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $tmp | Out-Null

try {
  $version = (flutter --version | Select-Object -First 1)
  Write-Host "Génération des plateformes avec : $version"

  flutter create `
    --template=app `
    --platforms=android,windows,linux `
    --project-name roost `
    --org com.roost `
    (Join-Path $tmp "roost_tmp") | Out-Null

  foreach ($platform in @('android', 'windows', 'linux')) {
    $dest = Join-Path $root $platform
    if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
    Copy-Item -Recurse (Join-Path $tmp "roost_tmp\$platform") $dest
    Write-Host "  -> $platform/ régénéré"
  }

  $metadata = Join-Path $tmp "roost_tmp\.metadata"
  if (Test-Path $metadata) { Copy-Item -Force $metadata (Join-Path $root ".metadata") }

  python tool\apply_android_tv.py

  Write-Host ""
  Write-Host "Plateformes prêtes. Ensuite :"
  Write-Host "  flutter pub get"
  Write-Host "  flutter run"
  Write-Host "  flutter build apk --release --split-per-abi"
  Write-Host "  flutter build windows --release"
}
finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
