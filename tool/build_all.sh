#!/usr/bin/env bash
# ROOST — builds locaux (selon la machine courante).
# Pour obtenir les 3 plateformes d'un coup, lance le workflow
# GitHub Actions « Build ROOST » (.github/workflows/build-all.yml).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! command -v flutter >/dev/null 2>&1; then
  echo "Flutter introuvable. Installe Flutter puis relance ce script." >&2
  exit 1
fi

if [ ! -d android ] || [ ! -d windows ] || [ ! -d linux ]; then
  if [ "$(uname -s)" = "Linux" ]; then
    bash tool/bootstrap.sh
  else
    echo "Plateformes manquantes : lance tool/bootstrap.ps1 sous Windows." >&2
    exit 1
  fi
fi

flutter pub get

# Android + Android TV : un APK par architecture (arm64 = téléviseurs).
flutter build apk --release --split-per-abi
echo "APK Android/TV : build/app/outputs/flutter-apk/"

case "$(uname -s)" in
  Linux*)
    sudo apt-get install -y clang cmake ninja-build pkg-config libgtk-3-dev liblzma-dev libmpv-dev || true
    flutter build linux --release
    echo "Linux : build/linux/x64/release/bundle/"
    echo "Installe aussi : sudo apt-get install -y libmpv2 mpv"
    ;;
  MINGW*|MSYS*|CYGWIN*)
    flutter build windows --release
    echo "Windows : build/windows/x64/runner/Release/"
    ;;
  *)
    echo "OS non reconnu (${uname -s}) : build Android uniquement."
    ;;
esac

echo "Terminé."
