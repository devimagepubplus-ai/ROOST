#!/usr/bin/env python3
"""Lance une commande Flutter en remontant les erreurs en annotations GitHub.

Usage : python3 tool/run_annotated.py <titre> <commande...>
Exemple : python3 tool/run_annotated.py pub-get flutter pub get

La sortie complète va dans le log du job ; en cas d'échec, les dernières
lignes sont aussi émises en annotations ::error::, lisibles même quand
les logs bruts du runner sont inaccessibles.
"""
import subprocess
import sys


def annotate(level: str, title: str, message: str) -> None:
    safe = message.replace("%", "PERCENT").replace("\r", " ").strip()
    if safe:
        print(f"::{level} title={title}::{safe}")


def run(cmd: list[str]) -> subprocess.CompletedProcess:
    # Sur Windows, `flutter` est un fichier .bat : CreateProcess ne peut
    # pas le lancer directement, il faut passer par le shell.
    if sys.platform.startswith("win"):
        return subprocess.run(
            subprocess.list2cmdline(cmd),
            shell=True,
            capture_output=True,
            text=True,
            errors="replace",
        )
    return subprocess.run(cmd, capture_output=True, text=True, errors="replace")


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print("usage: run_annotated.py <titre> <commande...>", file=sys.stderr)
        return 2
    title = argv[1]
    cmd = argv[2:]

    try:
        version = run(["flutter", "--version"])
        first = (version.stdout or "").splitlines()
        if first:
            annotate("notice", "flutter", first[0])
    except Exception:
        pass

    try:
        result = run(cmd)
    except Exception as exc:  # commande introuvable, etc.
        annotate("error", title, f"Impossible de lancer {cmd} : {exc}")
        return 1

    output = (result.stdout or "") + (result.stderr or "")
    print(output)

    if result.returncode != 0:
        for line in output.splitlines()[-60:]:
            annotate("error", title, line)
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
