#!/usr/bin/env bash
# ROOST — régénère les dossiers plateformes (android/, windows/, linux/)
# avec le Flutter installé sur cette machine, sans toucher à lib/.
#
# Utile si ta version de Flutter diffère de celle utilisée dans le repo,
# ou si tu as supprimé les dossiers plateformes.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! command -v flutter >/dev/null 2>&1; then
  echo "Flutter introuvable. Installe Flutter (https://docs.flutter.dev/get-started/install) puis relance ce script." >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Génération des plateformes avec : $(flutter --version | head -1)"
flutter create \
  --template=app \
  --platforms=android,windows,linux \
  --project-name roost \
  --org com.roost \
  "$TMP/roost_tmp" >/dev/null

for platform in android windows linux; do
  rm -rf "$ROOT/$platform"
  cp -R "$TMP/roost_tmp/$platform" "$ROOT/$platform"
  echo "  -> $platform/ régénéré"
done

if [ -f "$TMP/roost_tmp/.metadata" ]; then
  cp "$TMP/roost_tmp/.metadata" "$ROOT/.metadata"
fi

python3 tool/apply_android_tv.py

echo
echo "Plateformes prêtes. Ensuite :"
echo "  flutter pub get"
echo "  flutter run            # sur un appareil/émulateur connecté"
echo "  flutter build apk --release --split-per-abi   # Android + Android TV"
echo "  flutter build windows --release               # Windows (sous Windows)"
echo "  flutter build linux --release                 # Linux"
