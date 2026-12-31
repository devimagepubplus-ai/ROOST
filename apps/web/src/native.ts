import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  BrowserSettings,
  DetectedStream,
  DownloadItem,
  ProgramAlarm,
  RoostTab,
  TunnelStatus
} from '@roost/core';

export interface ViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElectronBridge {
  platform: 'electron';
  getSettings(): Promise<BrowserSettings>;
  setSettings(settings: BrowserSettings): Promise<BrowserSettings>;
  createTab(id: string, url: string, isPrivate?: boolean): Promise<void>;
  activateTab(id: string, url: string, bounds: ViewBounds): Promise<void>;
  setBounds(id: string, bounds: ViewBounds): Promise<void>;
  closeTab(id: string): Promise<void>;
  navigate(id: string, url: string): Promise<void>;
  goBack(id: string): Promise<void>;
  goForward(id: string): Promise<void>;
  reload(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  download(url: string): Promise<void>;
  windowMinimize(): void;
  windowToggleMaximize(): Promise<boolean>;
  windowClose(): void;
  onWindowMaximizedChange(cb: (maximized: boolean) => void): () => void;
  checkForUpdates(): Promise<{ version: string } | null>;
  downloadUpdate(): Promise<void>;
  quitAndInstallUpdate(): void;
  onUpdateProgress(cb: (data: { percent: number }) => void): () => void;
  onTabUpdated(cb: (tab: RoostTab) => void): () => void;
  onStreamDetected(cb: (stream: DetectedStream) => void): () => void;
  onDownloadUpdated(cb: (item: DownloadItem) => void): () => void;
  onTunnelStatus(cb: (status: TunnelStatus) => void): () => void;
  onOpenTabRequest(cb: (url: string) => void): () => void;
  onFullscreenEnter(cb: () => void): () => void;
  onFullscreenExit(cb: () => void): () => void;
  notifyAlarm(alarm: ProgramAlarm): Promise<void>;
  setAlarms(alarms: ProgramAlarm[]): Promise<void>;
  getFiredAlarmIds(): Promise<string[]>;
  openExternalUrl(url: string): Promise<void>;
  onBackPressed(cb: () => void): () => void;
  onOpenStreamRequest(cb: (streamUrl: string) => void): () => void;
  onMainFrameError(
    cb: (data: { id?: string; url?: string; description?: string }) => void
  ): () => void;
  onSiteNotification(
    cb: (data: { title?: string; body?: string; pageUrl?: string }) => void
  ): () => void;
}

interface RoostNativePlugin {
  configureWebView(options: {
    mixedContent: boolean;
    ignoreCertificateErrors: boolean;
    autoplay: boolean;
    keepAwake: boolean;
    userAgent?: string;
    blockAds?: boolean;
  }): Promise<{ ok: boolean }>;
  setKeepAwake(options: { on: boolean }): Promise<{ ok: boolean }>;
  setProxy(options: {
    mode: string;
    host: string;
    port: number;
    key?: string;
    tls?: boolean;
  }): Promise<TunnelStatus>;
  startWireGuard(options: { config: string }): Promise<TunnelStatus>;
  stopWireGuard(): Promise<TunnelStatus>;
  getTunnelStatus(): Promise<TunnelStatus>;
  createTab(options: { id: string; url: string; private?: boolean } & ViewBounds): Promise<{ ok: boolean }>;
  showTab(options: { id: string } & ViewBounds): Promise<{ ok: boolean }>;
  hideTabs(): Promise<{ ok: boolean }>;
  closeTab(options: { id: string }): Promise<{ ok: boolean }>;
  navigateTab(options: { id: string; url: string }): Promise<{ ok: boolean }>;
  tabBack(options: { id: string }): Promise<{ ok: boolean }>;
  tabForward(options: { id: string }): Promise<{ ok: boolean }>;
  tabReload(options: { id: string }): Promise<{ ok: boolean }>;
  addListener(
    eventName: 'tabUpdated',
    listener: (tab: RoostTab) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'streamDetected',
    listener: (stream: DetectedStream) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'downloadUpdated',
    listener: (item: DownloadItem) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'tunnelStatus',
    listener: (status: TunnelStatus) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'chromeTap',
    listener: (data: { id?: string }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'fullscreenEnter',
    listener: (data: { id?: string }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'fullscreenExit',
    listener: (data: { id?: string }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'mainFrameError',
    listener: (data: { id?: string; url?: string; description?: string }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'siteNotification',
    listener: (data: { title?: string; body?: string; pageUrl?: string; tabId?: string }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'backAtRoot',
    listener: (data: { id?: string; url?: string }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  setPullToRefreshEnabled(options: { enabled: boolean }): Promise<{ ok: boolean }>;
  registerOnBackPressed(): Promise<{ ok: boolean }>;
  exitApp(): Promise<{ ok: boolean }>;
  setAlarms(options: { alarms: ProgramAlarm[] }): Promise<{ ok: boolean }>;
  getFiredAlarmIds(): Promise<{ ids: string[] }>;
  cancelAlarm(options: { id: string }): Promise<{ ok: boolean }>;
  notifyAlarm(options: { title: string; channelLabel?: string; streamUrl?: string }): Promise<{ ok: boolean }>;
  getPendingOpenUrl(): Promise<{ url: string | null }>;
  getPendingOpenPageUrl(): Promise<{ url: string | null }>;
  setAppVisible(options: { visible: boolean }): Promise<void>;
  getNativeInfo(): Promise<{ versionName?: string }>;
  openExternalUrl(options: { url: string }): Promise<{ ok: boolean }>;
}

const nativePlugin: RoostNativePlugin | null = Capacitor.isNativePlatform()
  ? registerPlugin<RoostNativePlugin>('RoostNative')
  : null;

export function getElectronBridge(): ElectronBridge | null {
  const w = window as unknown as { roost?: ElectronBridge };
  return w.roost && w.roost.platform === 'electron' ? w.roost : null;
}

export function getNativePlugin(): RoostNativePlugin | null {
  return nativePlugin;
}

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export async function applySettingsToNative(settings: BrowserSettings): Promise<TunnelStatus | null> {
  if (!nativePlugin) return null;
  await nativePlugin.configureWebView({
    mixedContent: settings.allowMixedContent,
    ignoreCertificateErrors: settings.ignoreCertificateErrors,
    autoplay: settings.autoplay,
    keepAwake: settings.keepAwake,
    userAgent: settings.userAgent || undefined,
    blockAds: settings.blockAds
  });
  await nativePlugin.setKeepAwake({ on: settings.keepAwake });

  const t = settings.tunnel;
  if (t.mode === 'wireguard') {
    if (t.wireguardConfig?.trim()) {
      return nativePlugin.startWireGuard({ config: t.wireguardConfig });
    }
    return nativePlugin.getTunnelStatus();
  }
  if (t.mode === 'http' || t.mode === 'socks5' || t.mode === 'relay') {
    return nativePlugin.setProxy({
      mode: t.mode,
      host: t.host,
      port: t.port,
      key: t.key,
      tls: t.tls
    });
  }
  await nativePlugin.stopWireGuard().catch(() => undefined);
  return nativePlugin.setProxy({ mode: 'off', host: '', port: 0 });
}

/* ------------------------------------------------------------------ */
/* Retour système / navigation                                        */
/* Le natif (Android) appelle window.__roostOnBack quand l'utilisateur */
/* presse le bouton retour. Desktop envoie roost://back-pressed.      */
/* Le handler enregistré décide : consommé (true) ou quitter l'app.   */
/* ------------------------------------------------------------------ */

type BackHandler = () => boolean;
let backHandler: BackHandler | null = null;
let nativeBackRegistered = false;

export function setBackHandler(handler: BackHandler | null): void {
  backHandler = handler;
}

/** Installe le pont retour : window.__roostOnBack + enregistrement natif. */
export function installNativeBackBridge(onQuit: () => void): void {
  const w = window as unknown as { __roostOnBack?: () => string };
  w.__roostOnBack = (): string => {
    let handled = false;
    try {
      handled = backHandler ? backHandler() : false;
    } catch {
      // En cas d'erreur du handler, ne jamais quitter l'app sur un coup
      // de tête : le natif retombera sur son historique.
      return 'handled';
    }
    if (!handled) onQuit();
    return handled ? 'handled' : 'quit';
  };
  if (nativePlugin && !nativeBackRegistered) {
    nativeBackRegistered = true;
    void nativePlugin.registerOnBackPressed().catch(() => undefined);
  }
}

export function exitAppNative(): void {
  if (nativePlugin) {
    void nativePlugin.exitApp().catch(() => undefined);
    return;
  }
  const electron = getElectronBridge();
  if (electron) electron.windowClose();
}

/* ------------------------------------------------------------------ */
/* Pull-to-refresh natif (désactivé quand le lecteur est ouvert)      */
/* ------------------------------------------------------------------ */

export function setNativePullToRefreshEnabled(enabled: boolean): void {
  if (!nativePlugin) return;
  void nativePlugin.setPullToRefreshEnabled({ enabled }).catch(() => undefined);
}

/* ------------------------------------------------------------------ */
/* Alertes programme (notifications système)                          */
/* ------------------------------------------------------------------ */

export async function syncAlarmsToNative(alarms: ProgramAlarm[]): Promise<void> {
  const active = alarms.filter((a) => !a.notified);
  const electron = getElectronBridge();
  try {
    if (electron) await electron.setAlarms(active);
    else if (nativePlugin) await nativePlugin.setAlarms({ alarms: active });
  } catch {
    /* best effort */
  }
}

export async function getNativeFiredAlarmIds(): Promise<string[]> {
  try {
    const electron = getElectronBridge();
    if (electron) return await electron.getFiredAlarmIds();
    if (nativePlugin) {
      const res = await nativePlugin.getFiredAlarmIds();
      return res.ids ?? [];
    }
  } catch {
    /* best effort */
  }
  return [];
}

export async function notifyAlarmNow(alarm: ProgramAlarm): Promise<void> {
  try {
    const electron = getElectronBridge();
    if (electron) await electron.notifyAlarm(alarm);
    else if (nativePlugin) {
      await nativePlugin.notifyAlarm({
        title: alarm.title,
        channelLabel: alarm.channelLabel,
        streamUrl: alarm.streamUrl
      });
    }
  } catch {
    /* best effort */
  }
}

export async function cancelNativeAlarm(id: string): Promise<void> {
  try {
    if (nativePlugin) await nativePlugin.cancelAlarm({ id });
  } catch {
    /* best effort */
  }
}

export async function consumePendingOpenUrl(): Promise<string | null> {
  try {
    if (nativePlugin) {
      const res = await nativePlugin.getPendingOpenUrl();
      return res.url ?? null;
    }
  } catch {
    /* best effort */
  }
  return null;
}

export async function getNativeVersion(): Promise<string | null> {
  try {
    if (nativePlugin) {
      const info = await nativePlugin.getNativeInfo();
      return info?.versionName ? info.versionName : null;
    }
  } catch {
    /* plateforme sans natif (web/desktop) */
  }
  return null;
}

export function setNativeAppVisible(visible: boolean): void {
  try {
    if (nativePlugin) void nativePlugin.setAppVisible({ visible }).catch(() => undefined);
  } catch {
    /* best effort */
  }
}

export async function consumePendingOpenPageUrl(): Promise<string | null> {
  try {
    if (nativePlugin) {
      const res = await nativePlugin.getPendingOpenPageUrl();
      return res.url ?? null;
    }
  } catch {
    /* best effort */
  }
  return null;
}

export function openExternalUrlNative(url: string): void {
  const electron = getElectronBridge();
  if (electron) {
    void electron.openExternalUrl(url).catch(() => undefined);
    return;
  }
  if (nativePlugin) {
    void nativePlugin.openExternalUrl({ url }).catch(() => undefined);
    return;
  }
  window.open(url, '_blank', 'noopener');
}
