import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  BrowserSettings,
  DetectedStream,
  DownloadItem,
  RoostTab,
  TunnelStatus
} from '@roost/core';

export interface ViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Pont natif exposé par Electron (preload) — voir apps/desktop/src/preload.ts */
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
  onTabUpdated(cb: (tab: RoostTab) => void): () => void;
  onStreamDetected(cb: (stream: DetectedStream) => void): () => void;
  onDownloadUpdated(cb: (item: DownloadItem) => void): () => void;
  onTunnelStatus(cb: (status: TunnelStatus) => void): () => void;
  onOpenTabRequest(cb: (url: string) => void): () => void;
  onFullscreenEnter(cb: () => void): () => void;
  onFullscreenExit(cb: () => void): () => void;
}

/** Interface du plugin Kotlin RoostNative (Android / Android TV). */
interface RoostNativePlugin {
  configureWebView(options: {
    mixedContent: boolean;
    ignoreCertificateErrors: boolean;
    autoplay: boolean;
    keepAwake: boolean;
    userAgent?: string;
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
  tabStop(options: { id: string }): Promise<{ ok: boolean }>;
  downloadUrl(options: { url: string }): Promise<{ ok: boolean }>;
  /** Mise à jour automatique : télécharge l'APK puis ouvre l'installeur système. */
  downloadAndInstall(options: { url: string }): Promise<{ ok: boolean; error?: string }>;
  getDiagnosticLog(): Promise<{ log: string }>;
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

/** Applique les réglages du navigateur au moteur natif (Android). */
export async function applySettingsToNative(settings: BrowserSettings): Promise<TunnelStatus | null> {
  if (!nativePlugin) return null;
  await nativePlugin.configureWebView({
    mixedContent: settings.allowMixedContent,
    ignoreCertificateErrors: settings.ignoreCertificateErrors,
    autoplay: settings.autoplay,
    keepAwake: settings.keepAwake,
    userAgent: settings.userAgent || undefined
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
