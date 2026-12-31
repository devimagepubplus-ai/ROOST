#!/usr/bin/env bash
# Smoke-test Android : installe l'APK, lance l'app, vérifie que le
# processus survit au démarrage ET que l'écran n'est pas uniforme
# (capture analysée : une UI rendue contient des pixels clairs).
# Usage : android-smoke.sh <apk-mobile> [apk-tv]
set +e

APK_MOBILE="${1:-}"
APK_TV="${2:-}"
if [ -z "$APK_MOBILE" ]; then
  APK_MOBILE=$(ls apk/*.apk 2>/dev/null | head -1)
fi

check_app() {
  local label="$1"
  adb shell am start -W -n com.roost.browser/com.roost.browser.MainActivity || true
  sleep 30
  PID=$(adb shell pidof com.roost.browser)
  echo "::notice::[$label] pid=[$PID]"
  if [ -z "$PID" ]; then
    adb logcat -d > /tmp/lc.txt || true
    grep -A 22 'FATAL EXCEPTION' /tmp/lc.txt | head -26 > /tmp/crash.txt || true
    CRASH=$(cat /tmp/crash.txt | tr '\n' ' ' || true)
    echo "::error::[$label] Crash au demarrage: $CRASH"
    return 1
  fi
  adb shell svc power stayon true || true
  adb shell screencap -p /sdcard/roost-shot.png || true
  adb pull /sdcard/roost-shot.png /tmp/shot.png || true
  NON_DARK=$(python3 .github/scripts/pngcheck.py 2>/dev/null || echo "?echec-python")
  echo "::notice::[$label] pixels clairs pour mille: $NON_DARK"
  case "$NON_DARK" in
    ''|0|1|2|\?*)
      echo "::error::[$label] ecran quasi uniforme ou capture illisible apres demarrage (UI non rendue?)"
      return 1
      ;;
  esac
  echo "::notice::[$label] OK processus + ecran"
  return 0
}

install_apk() {
  local label="$1" path="$2"
  echo "::notice::[$label] installation $path"
  adb install "$path" || { echo "::error::[$label] adb install a echoue"; return 1; }
  return 0
}

echo "::notice::stage=script-demarre mobile=[$APK_MOBILE] tv=[$APK_TV]"
install_apk mobile "$APK_MOBILE" || exit 1
check_app mobile || exit 1

if [ -n "$APK_TV" ]; then
  adb uninstall com.roost.browser || true
  install_apk tv "$APK_TV" || exit 1
  check_app tv || exit 1
fi

echo "::notice::SMOKE OK"
