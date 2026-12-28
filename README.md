# ROOST

**Lecteur multimédia en ligne, pensé pour tourner 24h/24** sur **Android,
Android TV, Windows et Linux** — avec un seul code (Flutter + mpv).

ROOST charge **un lien HTTPS** (playlist `.m3u` / `.m3u8` ou liste de liens).
Ce lien contient des **liens de contenus en HTTP ou HTTPS** : chaînes vidéo,
films, radios, images… ROOST les lit directement, les enchaîne
automatiquement et **reprend tout seul après une coupure réseau**.

> C'est une application native, pas une page web : elle n'a donc ni la
> restriction « mixed content » ni les restrictions CORS d'un navigateur.
> C'est précisément pour ça qu'elle peut lire les liens HTTP contenus
> dans le lien HTTPS, en continu.

---

## Nettoyage effectué

Ce dépôt ne contenait qu'un `README.md` d'une ligne : son contenu a été
remplacé par ce document et le projet a été reconstruit de zéro.

Aucun projet **ROOST** n'existe côté **Supabase** ni côté **Vercel**
(vérifié le 28/12/2026) : les projets présents sur ces comptes
(`centre-de-gestion`, `suivi-des-matieres`, …) appartiennent à d'autres
applications et **n'ont pas été touchés**.

---

## Fonctionnalités

- **Un seul lien à coller** : lien HTTPS de playlist, tout le reste suit.
- **Contenus mixtes**, classés automatiquement :
  - vidéo et flux (`mp4`, `mkv`, `webm`, `m3u8`, `.ts`, flux sans extension…)
  - audio (`mp3`, `aac`, `flac`, `ogg`, `wav`, `m4a`, `opus`…)
  - images (`jpg`, `png`, `webp`, `gif`, `avif`…) affichées en diaporama
    dans la playlist
- **Lecture 24h/24** :
  - reprise automatique après coupure réseau ou flux figé (délais
    croissants : 1s, 2s, 4s… jusqu'à 30s), sans toucher à l'écran
  - écran maintenu allumé pendant la lecture
  - au démarrage, ROOST recharge le dernier lien et reprend la dernière
    chaîne là où elle s'était arrêtée
  - enchaînement automatique des contenus (mode répétition : aucun /
    toute la liste / contenu actuel, plus lecture aléatoire)
- **Playlist riche** : titres, logos et groupes (`#EXTINF`), recherche,
  filtre par groupe, en-têtes de flux (`#EXTVLCOPT` Referer/User-Agent),
  liens relatifs résolus par rapport au lien HTTPS, déduplication.
- **Android TV** : même APK que mobile, affiché sur l'écran d'accueil TV
  (bannière LEANBACK), navigation complète à la télécommande
  (flèches + OK), gros boutons de lecture.
- **Contrôles** : lecture/pause, précédent/suivant, arrêt, curseur de
  position (les flux en direct affichent « EN DIRECT »), volume,
  plein écran ; raccourcis clavier `Espace`, `K` via touches média,
  `N`/`P`.

## Plateformes et builds

| Plateforme   | Commande de build                                         | Artefact |
|--------------|-----------------------------------------------------------|----------|
| Android      | `flutter build apk --release --split-per-abi`             | APK par architecture dans `build/app/outputs/flutter-apk/` |
| Android TV   | idem (même APK, catégorie Leanback + bannière)            | APK `arm64-v8a` sur la TV |
| Windows      | `flutter build windows --release` (sous Windows)          | `build/windows/x64/runner/Release/` |
| Linux        | `flutter build linux --release` (sous Linux)              | `build/linux/x64/release/bundle/` |

La CI GitHub Actions (`.github/workflows/build-all.yml`) construit les
trois plateformes à chaque push sur `main` : récupère les artefacts
(`roost-android-tv-apk`, `roost-windows`, `roost-linux`) depuis l'onglet
**Actions** du dépôt.

## Prérequis

- [Flutter](https://docs.flutter.dev/get-started/install) (stable récente)
  et Dart (inclus).
- **Android** : Android SDK + JDK 17 (Flutter les détecte/gère).
- **Windows** : Visual Studio 2022 avec la charge « Développement desktop
  en C++ » (requis par Flutter pour compiler l'app Windows).
- **Linux** :
  ```bash
  sudo apt-get install clang cmake ninja-build pkg-config \
      libgtk-3-dev liblzma-dev libmpv-dev
  ```

## Démarrage rapide

```bash
git clone https://github.com/devimagepubplus-ai/ROOST.git
cd ROOST
flutter pub get
flutter run          # sur un téléphone, une TV, un émulateur ou le desktop connecté
```

Puis dans l'application : colle ton **lien HTTPS**, appuie sur
**« Charger le lien »**, et choisis un contenu dans la liste.

### Si ta version de Flutter diffère de celle du repo

Les dossiers `android/`, `windows/`, `linux/` sont versionnés pour
permettre un build immédiat. Si `flutter build` signale une incompatibilité
de versions (Gradle/Kotlin…), régénère-les avec ta version de Flutter
(sans toucher au code Dart de `lib/`) :

```bash
# Linux / macOS
bash tool/bootstrap.sh

# Windows (PowerShell)
powershell -ExecutionPolicy Bypass -File tool\bootstrap.ps1
```

Le script copie les plateformes générées par `flutter create`, puis
applique la configuration Android TV (`tool/apply_android_tv.py` :
cleartext HTTP, bannière, catégorie Leanback, permissions).

## Formats de lien source acceptés

1. **Playlist M3U/M3U8** (recommandé) :
   ```text
   #EXTM3U
   #EXTINF:-1 tvg-logo="https://…" group-title="Info",Nom de la chaîne
   http://serveur.example.com:8080/chaine/index.m3u8
   ```
   Les lignes `#EXTVLCOPT:http-referrer=…` et `http-user-agent=…` sont
   prises en charge. Les URLs relatives (`chaines/x.m3u8`) sont résolues
   par rapport au lien HTTPS.
2. **Liste texte** : une URL par ligne.
3. **Page/texte quelconque** : toutes les URLs `http(s)` sont extraites.

## Structure du projet

```text
lib/
  main.dart                         # Entrée, thème
  models/media_item.dart            # Contenu classé (vidéo/audio/image/flux)
  services/playlist_service.dart    # Téléchargement + analyse du lien HTTPS
  services/settings_service.dart    # Mémoire locale (dernier lien, position…)
  state/roost_player_controller.dart# Lecteur mpv + reprise auto 24h/24
  ui/home_screen.dart               # Écran principal (lien, liste, recherche)
  ui/player_panel.dart              # Zone de lecture + contrôles
android/  windows/  linux/          # Plateformes (générées, régénérables)
tool/                               # bootstrap + configuration Android TV
test/                               # Tests du parseur de playlist
.github/workflows/build-all.yml     # Builds CI des 3 plateformes
```

Aucune donnée n'est envoyée sur un serveur : ROOST n'utilise ni compte,
ni base de données, ni analytics. Le dernier lien et la position de
lecture sont stockés uniquement sur l'appareil.

## Dépannage

- **L'APK ne s'installe pas sur la TV** : utilise le fichier
  `app-arm64-v8a-release.apk` (les téléviseurs Android TV sont en arm64).
- **Un flux HTTP refuse de se charger sur Android** : vérifie que
  `android:usesCleartextTraffic="true"` est présent dans
  `android/app/src/main/AndroidManifest.xml` (appliqué par
  `tool/bootstrap.sh` ; si tu régénères `android/`, relance le bootstrap).
- **Build Linux** : installe `libmpv-dev` (et à l'exécution `libmpv2`).
  ROOST embarque ses propres bibliothèques mpv/ffmpeg via
  `media_kit_libs_video` sur Android/Windows.
- **Signer la version Android à publier** : le template utilise la clé
  de debug pour la release. Pour le Play Store, ajoute ton keystore dans
  `android/app/build.gradle.kts` (section *signing configs*).

## Sécurité

Les liens HTTP sont lus tels quels, par conception (ce sont eux que
contient ton lien HTTPS) : ils sont transmis **non chiffrés** par le
réseau. N'utilise que des sources de confiance, et préfère les liens
HTTPS quand ton fournisseur en propose.

## Tests

```bash
flutter test   # parseur de playlist : M3U, URLs relatives, doublons, secours
```
