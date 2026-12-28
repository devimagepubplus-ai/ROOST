#!/usr/bin/env python3
"""Lance `flutter pub get` en remontant l'erreur en annotations GitHub.

Les logs complets des runners ne sont pas toujours accessibles : cette
étape affiche la sortie complète dans le log du job ET, en cas d'échec,
les dernières lignes sous forme d'annotations ::error:: lisibles via
l'API GitHub (onglet « Annotations » du run).
"""
import subprocess
import sys


def annotate(level: str, title: str, message: str) -> None:
    safe = message.replace("%", "PERCENT").replace("\r", " ").strip()
    if safe:
        print(f"::{level} title={title}::{safe}")


def main() -> int:
    try:
        version = subprocess.run(
            ["flutter", "--version"],
            capture_output=True,
            text=True,
            errors="replace",
            timeout=120,
        )
        first_lines = (version.stdout or "").splitlines()
        if first_lines:
            annotate("notice", "flutter", first_lines[0])
    except Exception:
        pass

    result = subprocess.run(
        ["flutter", "pub", "get"],
        capture_output=True,
        text=True,
        errors="replace",
    )
    output = (result.stdout or "") + (result.stderr or "")
    print(output)

    if result.returncode != 0:
        for line in output.splitlines()[-30:]:
            annotate("error", "pub-get", line)
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
