#!/usr/bin/env bash
# Smoke-test Android : installe l'APK, lance l'app, vérifie que le
# processus survit au démarrage. En cas de crash, le FATAL EXCEPTION
# est remonté en annotation GitHub (::error::).
set +e

echo "::notice::stage=script-demarre"
ls -la apk/ || true
adb install apk/*.apk || echo "::error::adb install a echoue"
echo "::notice::stage=installe"
adb shell am start -W -n com.roost.browser/com.roost.browser.MainActivity || true
echo "::notice::stage=lance"
sleep 30
PID=$(adb shell pidof com.roost.browser || true)
echo "::notice::stage=pid pid=[$PID]"

if [ -z "$PID" ]; then
  adb logcat -d > /tmp/lc.txt || true
  grep -A 22 'FATAL EXCEPTION' /tmp/lc.txt | head -26 > /tmp/crash.txt || true
  CRASH=$(cat /tmp/crash.txt | tr '\n' ' ' || true)
  echo "::error::Crash au demarrage: $CRASH"
  grep -i 'AndroidRuntime' /tmp/lc.txt | tail -15 > /tmp/scan.txt || true
  SCAN=$(cat /tmp/scan.txt | tr '\n' ' ' || true)
  echo "::error::Scan logcat: $SCAN"
  exit 1
fi

echo "::notice::OK processus vivant pid=$PID"
TOP=$(adb shell dumpsys activity activities | grep -m 1 topResumedActivity || true)
echo "::notice::top: $TOP"
