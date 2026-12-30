# ROOST Browser — Audit des demandes approuvées

État au 30/12/2026, après les releases `android-test-32` et `desktop-test-26`.
Site de téléchargement : **https://roost-browser.vercel.app**

## Demandes approuvées → état

| # | Demande | État |
|---|---------|------|
| 1 | Application pour **Android, Windows, Linux et Android TV** | ✅ APK Android/Android TV (`android-test-32`) ; Windows (NSIS), Linux (AppImage + .deb) et macOS (.dmg Apple Silicon) (`desktop-test-26`), builds CI GitHub Actions pour toutes les plateformes |
| 2 | Interface façon VYPN : accueil propre (RACCOURCIS, VISITÉS RÉCEMMENT, favicons des sites, mot-marqueur ROOST), sans tuiles ajoutées (YouTube, Twitch, etc.) | ✅ |
| 3 | Accueil vide : fond sombre uni + grand wordmark centré | ✅ |
| 4 | Barre mobile : boutons ronds (accueil), pilule URL large, compteur d'onglets, « + », bouclier, « ⋯ » ; URL visible et non tronquée | ✅ |
| 5 | Menu « ⋯ » en feuille coulissante (Retour/Suivant/Rafraîchir/Signets + lignes Nouvel onglet, Signets, Histoire, Téléchargements, Paramètres) | ✅ |
| 6 | Écran « Onglets ouverts » complet (aperçu par onglet, fermeture, « + Nouvel onglet ») | ✅ |
| 7 | Page Paramètres complète en cartes (GÉNÉRAL, LECTURE, NAVIGATEUR…) sans section abonnement ni longs textes | ✅ |
| 8 | Bouclier/VPN : carte de statut façon capture ; vrai tunnel privé (relais auto-hébergeable + WireGuard), sinon suppression — ici le tunnel existe | ✅ tunnel relais + WireGuard ; pas de VPN tiers « 1 clic » |
| 9 | Aucun zoom possible (pinch/doubletap bloqués au niveau gestes, pas seulement CSS) | ✅ |
| 10 | Pas de fonction de collage manuel de lien m3u ; détection automatique des flux + lecteur intégré (HLS/DASH, qualité, plein écran) | ✅ |
| 11 | Historique propre façon VYPN : un seul lien direct par site (pas d'intermédiaires de recherche), favicon et titre du site final | ✅ (test-19) |
| 12 | Restauration de session : rouvrir l'app ramène à la page en cours | ✅ (test-19) |
| 13 | Barre de navigation qui s'éclipse pendant la lecture, sans décalage ni espace vide ni bande noire | ✅ corrigé (test-20) : alignement réel de la vue native + plein écran quand la barre est éclipsée |
| 14 | Contenu mixte (flux http dans les pages https) : ne plus tomber sur la page d'erreur en changeant de contenu | ✅ réglages appliqués dès la création des vues + rechargement auto si le réglage change (test-19) — à confirmer sur l'appareil |
| 15 | Adaptation par appareil, dont **détection automatique du mode Android TV** | ✅ |
| 16 | Adaptation à l'écran du téléphone ; valider une URL ne ferme plus l'app | ✅ (crash corrigé depuis test-13, confirmé par l'utilisateur) |
| 17 | Site de téléchargement hébergé sur **Vercel**, toutes plateformes avec liens directs | ✅ https://roost-browser.vercel.app |
| 18 | Lecture audio/vidéo en arrière-plan | ❌ **Retirée (test-20)** à la demande de l'utilisateur : la lecture se met en pause au changement d'onglet et à la sortie de l'app |
| 19 | Mises à jour fluides des apps installées + liens du site toujours récents | ✅ (depuis test-21/test-13) : l’app vérifie discrètement (1×/24 h) la dernière release et propose la mise à jour ; le site résout la dernière release à chaque visite. Actif depuis que le dépôt est public (30/12/2026) |
| 20 | « Aucun lien ne fonctionne sur PC/Linux », navigation privée inactive, barre visible pendant les vidéos | ✅ corrigé (`desktop-test-20` / `android-test-25`) : la vérification de certificat Electron rejetait **tous** les certificats HTTPS (`callback(-2)` signifie « rejeter ») — correction + journaux de chargement permanents ; vraie navigation privée (session éphémère Electron, WebView sans cache Android, historique/restauration ignorés, badge œil) ; plein écran vidéo desktop = barre en `display:none`, aucun espace réservé ; **test fumée CI** (`apps/desktop/scripts/smoke.mjs`) qui lance l’application réelle — y compris l’AppImage packagée sous Linux — et vérifie le chargement d’une page avant publication — vérifié en CI : PASS 4/4 en non packagé **et** en AppImage packagée, page HTTPS réelle (`example.com`, certificat réel) incluse (best-effort Windows/macOS) |
| 21 | Barre pendant les vidéos : ne doit jamais réapparaître (même au toucher) ; hors vidéo, toujours présente ; mises à jour **sans demande** à l'utilisateur | ✅ (`desktop-test-20` / `android-test-25`) : règle stricte sur tous les appareils — contenu vidéo (lecteur intégré, flux détecté, plein écran) = barre en `display:none` sans aucun espace et sans réapparition possible tant que l'on reste sur le contenu ; hors contenu = barre toujours affichée (auto-masquage supprimé). Mises à jour automatiques au lancement : desktop via electron-updater (téléchargement + installation/redémarrage automatiques, version `1.0.<build>`) ; Android = téléchargement auto de l'APK + ouverture auto de l'installeur système (la confirmation finale et l'autorisation « sources inconnues » sont imposées par Android, une seule fois) |
| 22 | Ergonomie mobile : pas de rechargement en tirant vers le bas ; clavier qui reste ouvert après validation d'une URL ; contenu de la barre d'adresse à supprimer caractère par caractère | ✅ corrigé (`android-test-25` / `desktop-test-20`) : pull-to-refresh natif Android (tirage depuis le haut de page, annulé en pincement/plein écran) ; champ d'adresse défocalisé à la validation (clavier fermé) ; texte re-sélectionné après l'ouverture du clavier Android pour que taper remplace l'adresse ; desktop : F5/Ctrl+R dans les vues d'onglets |
| 23 | Nettoyage intégral app (tous appareils) + site : textes techniques, mentions sécurité, aides/infobulles, commentaires et `console.log` ; logo du site ≠ logo de l'app | ✅ corrigé (`android-test-27` / `desktop-test-23`) : infobulles `title`, descriptions d'aide des réglages, barre d'aide TV, cadenas de la barre d'adresse, textes d'aide du lecteur et du panneau VPN retirés ; commentaires et `console.log` supprimés du code (web, desktop, relay, core, Kotlin) ; un seul logo (`assets/logo-source.png`) dérivé partout : icônes Android (adaptatives + legacy + splash), icône desktop, favicon/accueil web, logo du site (remplace l'ancien SVG) |
| 24 | Bandeau de titre système « ROOST Browser » au-dessus des onglets sur la version installée (desktop) : barre inutile qui ne contient que le nom de l'app | ✅ corrigé (`desktop-test-24` / `android-test-28`) : fenêtre Electron sans cadre (`frame: false`), onglets tout en haut avec boutons réduire / agrandir-restaurer / fermer intégrés à la barre d'onglets (IPC preload↔main), déplacement de la fenêtre en glissant la barre d'onglets (`-webkit-app-region: drag`, boutons en `no-drag`), double-clic sur la barre = agrandir/restaurer ; aucun changement sur Android (pas de barre système) |
| 25 | Android TV : écran bleu (splash bloqué) quelques instants après l'entrée dans l'app, puis page vide en saisissant une URL ; site web trop chargé en textes explicatifs | ✅ corrigé (`android-test-29`) : splash limité à 4 s maximum (`setKeepOnScreenCondition`), rendu WebView logiciel forcé sur TV (GPU TV capricieux), fond sombre des vues, bornes de secours si les dimensions remontées sont nulles, mode privé préservé après recréation d'une vue crashée ; site réduit au logo + 4 blocs de téléchargement (aucun texte explicatif). Non testable sur vraie TV dans le sandbox : à confirmer sur l'appareil |
| 26 | Système de mise à jour horaire en arrière-plan (Android 1×/h, desktop 6 h) avec installeur APK déclenché en douce ; demande d'OTA synchrone bloquante au démarrage | ✅ corrigé (`android-test-32` / `desktop-test-26`) : vérification unique au lancement sur l'écran de démarrage, téléchargement du bundle web (`roost-web.zip` des releases) via `@capawesome/capacitor-live-update` (Android) ou electron-updater piloté par l'UI (desktop), écran bloquant avec barre de progression non ignorable, rechargement/installation automatique à 100 % ; anciens intervalles et `downloadAndInstall` Kotlin supprimés ; boutons de fenêtre desktop réparés (méthodes preload/handlers perdus lors d'une édition parallèle) |

## Builds & publication

- **Android / Android TV** : workflow `.github/workflows/build-android.yml`, APK debug publié à chaque push contenant `[release-android]`.
- **Windows / Linux / macOS** : workflow `.github/workflows/build-desktop.yml` (matrice 3 OS), installeurs publiés à chaque push contenant `[release-desktop]`. Le .dmg macOS est un build Apple Silicon (arm64), non signé.
- **Site** : projet Vercel `roost-browser`, sources dans `site/` (page statique ; liens à mettre à jour à chaque nouvelle release).

## Limites connues

- Les installeurs/APK sont des **builds de test non signés** : SmartScreen (Windows) et « sources inconnues » (Android) avertiront au premier lancement.
- Le dépôt GitHub est **public** (30/12/2026) : téléchargements directs sans compte depuis le site et les liens de release, et vérification automatique des mises à jour dans l’app active.
- L'aperçu des onglets utilise le favicon du site (pas de capture d'écran de la page).
- Diagnostic intégré : Réglages → Diagnostic → « Générer le journal » (journal JS + journal natif Android).
