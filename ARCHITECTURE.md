# ROOST — Architecture cible (Core + 4 interfaces dédiées)

## Choix de stack

**Conservée : TypeScript + React, Capacitor (Android), Electron (Windows/Linux).**

Raison : ROOST est un navigateur. Son cœur est l'affichage de pages web arbitraires
dans des vues natives (WebView Android, BrowserView Electron). Une réécriture
Flutter/Kotlin/WinUI imposerait de réimplémenter cette intégration plateforme par
plateforme (WebKitGTK sous Linux, WebView2 sous Windows) sans gain fonctionnel.
La séparation en 4 cibles se fait donc par **flavors/configurations de build** sur
ce socle, avec des interfaces dédiées par plateforme au-dessus du cœur commun.

## État actuel → mapping

| Existant | Rôle cible |
|---|---|
| `packages/core` (`@roost/core`) | `/core` : modèles, réglages, tunnel, logique OTA (sans UI) |
| `apps/web` | UI transitoire partagée, migrée par cible (voir phases) |
| `apps/mobile` (Capacitor) | Base commune Android → flavors `mobile` et `tv` |
| `apps/desktop` (Electron) | Base commune Windows/Linux → configs séparées par OS |
| `apps/relay` | Inchangé (relais optionnel auto-hébergé) |
| `site/` | Page de téléchargement (CTA détectant l'appareil + 4 blocs) |

## Arborescence cible

```
/core                          → packages/core (existant, à étendre)
/apps
  /android-mobile              → flavor Capacitor "mobile" (APK tactile)
  /android-tv                  → flavor Capacitor "tv" (APK Leanback + bannière)
  /windows                     → config Electron Windows (.exe NSIS)
  /linux                       → config Electron Linux (.AppImage / .deb)
  /web                         → UI web actuelle (source des flavors Capacitor)
  /desktop                     → main/preload Electron partagés
  /relay                       → inchangé
/site                          → inchangé
```

Concrètement en Phase 2, `apps/mobile` porte deux flavors Gradle (`mobile`, `tv`)
avec manifests dédiés (`src/mobile/AndroidManifest.xml`,
`src/tv/AndroidManifest.xml`) : un seul code natif, deux APK.

## Règles par plateforme (application)

### Android Mobile
- Tactile uniquement ; pas de catégorie `LEANBACK_LAUNCHER`
- Portrait/adaptatif, barre inférieure, safe areas (encoches/barres système)
- APK standard, permissions mobiles classiques

### Android TV
- `LEANBACK_LAUNCHER` + bannière TV 320×180, `touchscreen required="false"`
- Paysage 16:9 verrouillé, D-Pad uniquement (focus visible sur chaque élément)
- Sidebar rétractable, grandes polices, rangées horizontales (déjà amorcés via `tv-mode`)

### Windows
- Electron : fenêtre sans cadre actuelle OU barre de titre native (à trancher en Phase 3)
- Raccourcis `Ctrl+…`, clic droit, molette ; installeur NSIS `.exe`

### Linux
- Electron : AppImage + `.deb`, aucune dépendance système hors libs de base
- Données dans `~/.config/ROOST`, cache OTA dans `~/.cache/ROOST`

## Phases de migration (chaque phase : build + CI verts avant la suivante)

- **Phase 0 (faite)** : nom de l'app réduit à « ROOST » ; proposition d'architecture (ce document)
- **Phase 1 (faite)** : séparation Android en flavors `mobile`/`tv` (manifests
  dédiés `src/mobile`/`src/tv`, bannière TV 320×180, paysage verrouillé sur TV,
  CI produisant 2 APK `ROOST-Android-…` / `ROOST-AndroidTV-…` ; bundle OTA web
  encore partagé entre les deux flavors — l’UI est commune jusqu’à la Phase 3)
- **Phase 2** : séparation Electron en configs `windows`/`linux` (dossiers de build
  dédiés, métadonnées par OS, chemins `~/.config` sous Linux)
- **Phase 3** : interfaces dédiées par cible (composants mobile/tv/desktop séparés
  dans `apps/web`, suppression progressive des conditions `tv-mode`/plateforme)
- **Phase 4** : nettoyage (suppression des anciennes entrées, documentation)

## OTA (inchangé par la migration)

- Android : bundle web `roost-web.zip` par flavor via Capacitor Live Update
- Desktop : electron-updater piloté par l'écran bloquant de démarrage
