# ROOST Browser

Navigateur multi-plateforme (Windows, Linux, Android, Android TV) conçu pour la
lecture de **contenus mixtes** : pages web classiques, flux **HLS** (`.m3u8`),
**DASH** (`.mpd`), audio et vidéo directs — avec détection automatique des flux,
lecteur intégré et lecture continue pensée pour le **24 h/24**.

## Fonctionnalités

- **Onglets** avec barre d'adresse intelligente (URL, domaine ou recherche web),
  historique, favoris et téléchargements.
- **Contenu mixte autorisé** : les ressources HTTP (médias, scripts) chargées
  depuis des pages HTTPS ne sont plus bloquées (`MIXED_CONTENT_ALWAYS_ALLOW`
  sur Android, `allowRunningInsecureContent` sur desktop).
- **Contournements intégrés** (réglages modifiables) :
  - suppression des en-têtes `Content-Security-Policy` et `X-Frame-Options` ;
  - injection d'en-têtes CORS (`Access-Control-Allow-Origin: *`…) ;
  - ignorance des erreurs de certificat TLS (option) ;
  - blocage optionnel des hébergeurs publicitaires connus.
- **Détection de flux** : les `.m3u8`, `.mpd`, fichiers audio/vidéo chargés par
  les pages sont détectés automatiquement et proposés dans le panneau « Flux ».
- **Lecteur intégré** : HLS (hls.js, sélection de qualité), DASH (dash.js),
  vidéo/audio natifs, plein écran, image-dans-l'image, vitesse de lecture,
  sous-titres du flux, **reconnexion automatique** en cas de coupure et
  **verrouillage d'écran** (Wake Lock) pour les diffusions longues.
- **Mode TV** : interface agrandie pilotable au pavé directionnel
  (flèches + OK), barre d'aide télécommande, tuiles d'accueil type « 10 pieds ».
- **Tunnel / VPN** au choix dans les réglages :
  - aucun (connexion directe) ;
  - proxy **HTTP** ou **SOCKS5** ;
  - **Relais ROOST** auto-hébergé (voir ci-dessous) ;
  - **WireGuard** : tunnel VPN système sur Android / Android TV
    (bibliothèque officielle, `VpnService`) ; sur Linux, via `wg-quick`.

## Architecture

```
packages/core      Types & constantes partagées (réglages, protocole du relais)
apps/web           Interface React/Vite commune (Windows, Linux, Android, TV, web)
apps/desktop       Client Electron (BrowserView par onglet, proxy, relais, 24/7)
apps/mobile        Application Capacitor Android / Android TV + plugin Kotlin natif
apps/relay         Serveur relais auto-hébergé (Node.js : WebSocket + proxy HTTP)
```

Chaque onglet est une **vraie vue native** (BrowserView Electron / WebView
Android) superposée à l'interface : les pages chargent sans les limitations
d'une iframe, exactement comme dans un navigateur classique.

## Démarrage rapide

Prérequis : Node.js ≥ 20.

```bash
npm install          # installe tous les espaces de travail
npm run build        # core + web + desktop + relay
```

### Version web (démonstration)

```bash
npm run dev:web      # puis http://localhost:5173
```

> La version web utilise une iframe : certains sites refusent l'intégration
> (`X-Frame-Options`). Les applications desktop et Android n'ont pas cette
> limite. Le lecteur de flux (coller un lien `.m3u8` / `.mpd` sur l'accueil)
> fonctionne partout.

### Desktop — Windows / Linux (Electron)

```bash
npm run dev:desktop                 # développement (ouvre la fenêtre)
npm run package:win                 # installeur Windows .exe (NSIS)
npm run package:linux               # AppImage + .deb
```

Pour le développement avec rechargement à chaud de l'interface :

```bash
npm run dev:web                     # terminal 1 (Vite sur :5173)
ROOST_RENDERER_URL=http://localhost:5173 npm run dev -w @roost/desktop   # terminal 2
```

### Téléchargement — toutes les plateformes

**Site officiel : https://roost-browser.vercel.app** (liens directs ci-dessous)

- **Android / Android TV (APK)** :
  https://github.com/devimagepubplus-ai/ROOST/releases/download/android-test-21/ROOST-Browser-debug.apk
- **Windows (installeur .exe)** :
  https://github.com/devimagepubplus-ai/ROOST/releases/download/desktop-test-13/ROOST-Browser-Setup-1.0.0.exe
- **Linux (AppImage portable)** :
  https://github.com/devimagepubplus-ai/ROOST/releases/download/desktop-test-13/ROOST-Browser-1.0.0-x86_64.AppImage
- **Linux (paquet .deb)** :
  https://github.com/devimagepubplus-ai/ROOST/releases/download/desktop-test-13/ROOST-Browser-1.0.0-amd64.deb
- **macOS (image .dmg, Apple Silicon)** :
  https://github.com/devimagepubplus-ai/ROOST/releases/download/desktop-test-13/ROOST-Browser-1.0.0-arm64.dmg
- **Toutes les versions** : https://github.com/devimagepubplus-ai/ROOST/releases

> Le dépôt est privé : les liens de téléchargement exigent un compte GitHub
> ayant accès au dépôt. Le rendre public (Settings → Danger Zone → Change
> visibility) activerait en plus les téléchargements directs pour tous, les
> liens du site toujours à jour, et la vérification automatique des mises à
> jour dans l’app (bannière discrète une fois par jour).
> Android : autorisez « Installer depuis des sources inconnues », puis ouvrez
> l’APK. Android TV : `adb install ROOST-Browser-debug.apk` ou clé USB.
> Windows : installeur non signé — SmartScreen peut avertir (« Informations
> complémentaires » → « Exécuter »). Linux AppImage : `chmod +x` puis lancer.

Le workflow `.github/workflows/build-android.yml` compile l’APK sur GitHub
Actions (JDK 17, SDK Android 34) ; un push dont le message contient
`[release-android]` publie une nouvelle release `android-test-<n>`.
Le workflow `.github/workflows/build-desktop.yml` compile les installeurs
Windows/Linux/macOS ; un push contenant `[release-desktop]` publie une release
`desktop-test-<n>`. Voir [`AUDIT.md`](AUDIT.md) pour l’état des demandes.

### Android / Android TV (Capacitor) — compilation locale

Prérequis : Android Studio (SDK 34) ou le SDK Android + JDK 17.

```bash
npm run cap:sync                    # build web + copie vers le projet Android
npm run cap:open                    # ouvre Android Studio
# ou, avec un appareil/émulateur connecté :
cd apps/mobile && npx cap run android
```

Puis compilez un APK/AAB depuis Android Studio (`Build > Build APK(s)`), ou en
ligne de commande dans `apps/mobile/android` :

```bash
./gradlew assembleDebug             # APK de test
./gradlew assembleRelease           # APK de production (signature requise)
```

Le projet Android généré est committé dans `apps/mobile/android` (plugin natif
dans `app/src/main/java/com/roost/browser/RoostNativePlugin.kt`). Après chaque
modification de l'interface web, relancez `npm run cap:sync`.

### Serveur relais (optionnel, recommandé pour le tunnel)

Le relais fait transiter le trafic du navigateur par votre serveur
(proxy HTTP classique **et** WebSocket authentifié, tunnel TCP pour le HTTPS).

```bash
# Sur votre serveur (ou en local) :
ROOST_RELAY_TOKEN=ma-cle-secrete npm run build:relay
ROOST_RELAY_TOKEN=ma-cle-secrete npm run start:relay     # écoute sur :8080

# ou avec Docker :
docker build -t roost-relay apps/relay
docker run -d -p 8080:8080 -e ROOST_RELAY_TOKEN=ma-cle-secrete roost-relay
```

Vérification : `curl http://mon-serveur:8080/health`.

Ensuite, dans ROOST : **Réglages → Tunnel / VPN → Relais ROOST**, renseignez
l'adresse, le port (8080), la clé, et éventuellement le TLS si le relais est
derrière un reverse-proxy HTTPS (nginx/Caddy/Traefik : pensez à transférer le
WebSocket). Sur Android, le même relais est utilisé directement comme proxy
WebView ; sur desktop, un proxy local chiffré en WebSocket est démarré
automatiquement.

## Lecture continue 24/7

- Réglage « Garder l'écran allumé » (Wake Lock web / `powerSaveBlocker`
  Electron / `FLAG_KEEP_SCREEN_ON` Android).
- Réglage « Reconnexion automatique » : le lecteur réessaie les flux coupés
  avec un délai croissant (2 s → 30 s), et hls.js récupère seul les erreurs
  réseau/média transitoires.
- Le relais ROOST maintient les connexions par ping WebSocket (25 s) pour
  éviter les coupures des routeurs et box.

## Notes de plateforme

- **Android TV** : l'application se déclare compatible Leanback, apparaît dans
  les lanceurs TV et se pilote entièrement au pavé directionnel (activez
  « Mode TV » dans les réglages ; il est conseillé de l'activer par défaut sur
  les TV via les réglages de l'appareil).
- **WireGuard sur desktop Windows/macOS** : activez le tunnel avec le client
  WireGuard officiel, puis choisissez « Proxy HTTP » ou « Relais ROOST » pointant
  sur votre relais si vous voulez un routage applicatif plus fin. Sur Linux,
  ROOST peut lancer le tunnel lui-même (`wg-quick up`) à partir de la
  configuration collée dans les réglages.
- **Certificats** : n'activez « Ignorer les erreurs de certificat » que pour
  des serveurs de flux internes/de confiance.

## Licence

Usage personnel et auto-hébergement. Les contenus lus via ROOST restent soumis
aux droits de leurs ayants droit et aux conditions des services tiers.
