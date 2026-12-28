#!/usr/bin/env python3
"""Applique la configuration Android TV au projet ROOST.

Modifications idempotentes sur android/app/src/main/AndroidManifest.xml :
- permissions INTERNET / ACCESS_NETWORK_STATE / WAKE_LOCK ;
- android:usesCleartextTraffic="true" : ROOST lit des liens HTTP contenus
  dans le lien HTTPS source, ce qu'Android bloque par défaut ;
- catégorie LEANBACK_LAUNCHER : l'app apparaît sur l'écran d'accueil
  des téléviseurs Android TV (le même APK reste installable sur mobile) ;
- bannière TV @drawable/roost_banner copiée depuis tool/tv_assets/.
"""
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "android" / "app" / "src" / "main" / "AndroidManifest.xml"
BANNER_SRC = ROOT / "tool" / "tv_assets" / "roost_banner.png"
BANNER_DST = (
    ROOT / "android" / "app" / "src" / "main" / "res"
    / "drawable-xhdpi" / "roost_banner.png"
)

PERMISSIONS = [
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.WAKE_LOCK",
]


def ensure_permissions(text: str) -> str:
    missing = [p for p in PERMISSIONS if p not in text]
    if not missing:
        return text
    block = "".join(
        f'    <uses-permission android:name="{p}"/>\n' for p in missing
    )
    return re.sub(r"(<manifest\b[^>]*>)", r"\1\n" + block.rstrip(), text, count=1)


def ensure_features(text: str) -> str:
    additions = []
    if "android.hardware.touchscreen" not in text:
        additions.append(
            '    <uses-feature android:name="android.hardware.touchscreen"'
            ' android:required="false"/>\n'
        )
    if "android.software.leanback" not in text:
        additions.append(
            '    <uses-feature android:name="android.software.leanback"'
            ' android:required="false"/>\n'
        )
    if not additions:
        return text
    return text.replace("<application", "".join(additions) + "    <application", 1)


def ensure_application_attrs(text: str) -> str:
    match = re.search(r"<application\b[^>]*>", text, flags=re.DOTALL)
    if not match:
        return text
    tag = match.group(0)
    new_tag = tag
    if "usesCleartextTraffic" not in new_tag:
        new_tag = new_tag[:-1] + ' android:usesCleartextTraffic="true">'
    if 'android:banner=' not in new_tag:
        new_tag = new_tag[:-1] + ' android:banner="@drawable/roost_banner">'
    if 'android:label="' in new_tag:
        new_tag = re.sub(
            r'android:label="[^"]*"', 'android:label="ROOST"', new_tag, count=1
        )
    return text[: match.start()] + new_tag + text[match.end():]


def ensure_leanback_launcher(text: str) -> str:
    if "LEANBACK_LAUNCHER" in text:
        return text
    marker = '<category android:name="android.intent.category.LAUNCHER"/>'
    replacement = (
        marker
        + '\n                <category'
        ' android:name="android.intent.category.LEANBACK_LAUNCHER"/>'
    )
    return text.replace(marker, replacement, 1)


def main() -> int:
    if not MANIFEST.is_file():
        print(
            "AndroidManifest.xml introuvable : lance d'abord "
            "tool/bootstrap.sh (ou bootstrap.ps1).",
            file=sys.stderr,
        )
        return 1

    original = MANIFEST.read_text(encoding="utf-8")
    text = original
    text = ensure_permissions(text)
    text = ensure_features(text)
    text = ensure_application_attrs(text)
    text = ensure_leanback_launcher(text)

    if text != original:
        MANIFEST.write_text(text, encoding="utf-8")
        print("AndroidManifest.xml : configuration TV appliquée.")
    else:
        print("AndroidManifest.xml : déjà configuré.")

    if BANNER_SRC.is_file():
        BANNER_DST.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(BANNER_SRC, BANNER_DST)
        print(f"Bannière TV copiée vers {BANNER_DST.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
