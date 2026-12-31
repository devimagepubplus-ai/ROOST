import { contextBridge, ipcRenderer, webFrame } from 'electron';
import type {
  BrowserSettings,
  DetectedStream,
  DownloadItem,
  ProgramAlarm,
  RoostTab,
  TunnelStatus
} from '@roost/core';

interface ViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('roost', {
  platform: 'electron' as const,

  getSettings: (): Promise<BrowserSettings> => ipcRenderer.invoke('roost:get-settings'),
  setSettings: (settings: BrowserSettings): Promise<BrowserSettings> =>
    ipcRenderer.invoke('roost:set-settings', settings),

  createTab: (id: string, url: string, isPrivate?: boolean): Promise<void> =>
    ipcRenderer.invoke('roost:create-tab', id, url, isPrivate === true),
  activateTab: (id: string, url: string, bounds: ViewBounds): Promise<void> =>
    ipcRenderer.invoke('roost:activate-tab', id, url, bounds),
  setBounds: (id: string, bounds: ViewBounds): Promise<void> =>
    ipcRenderer.invoke('roost:set-bounds', id, bounds),
  closeTab: (id: string): Promise<void> => ipcRenderer.invoke('roost:close-tab', id),
  navigate: (id: string, url: string): Promise<void> =>
    ipcRenderer.invoke('roost:navigate', id, url),
  goBack: (id: string): Promise<void> => ipcRenderer.invoke('roost:go-back', id),
  goForward: (id: string): Promise<void> => ipcRenderer.invoke('roost:go-forward', id),
  reload: (id: string): Promise<void> => ipcRenderer.invoke('roost:reload', id),
  stop: (id: string): Promise<void> => ipcRenderer.invoke('roost:stop', id),
  download: (url: string): Promise<void> => ipcRenderer.invoke('roost:download', url),
  windowMinimize: (): void => ipcRenderer.send('roost:window-minimize'),
  windowToggleMaximize: (): Promise<boolean> =>
    ipcRenderer.invoke('roost:window-toggle-maximize'),
  windowClose: (): void => ipcRenderer.send('roost:window-close'),
  checkForUpdates: (): Promise<{ version: string } | null> =>
    ipcRenderer.invoke('roost:update-check'),
  downloadUpdate: (): Promise<void> => ipcRenderer.invoke('roost:update-download'),
  quitAndInstallUpdate: (): void => ipcRenderer.send('roost:update-install'),

  onTabUpdated: (cb: (tab: RoostTab) => void) => subscribe('roost://tab-updated', cb),
  onStreamDetected: (cb: (s: DetectedStream) => void) =>
    subscribe('roost://stream-detected', cb),
  onDownloadUpdated: (cb: (d: DownloadItem) => void) =>
    subscribe('roost://download-updated', cb),
  onTunnelStatus: (cb: (s: TunnelStatus) => void) =>
    subscribe('roost://tunnel-status', cb),
  onOpenTabRequest: (cb: (url: string) => void) =>
    subscribe('roost://open-tab-request', cb),
  onFullscreenEnter: (cb: () => void) => subscribe('roost://fullscreen-enter', () => cb()),
  onFullscreenExit: (cb: () => void) => subscribe('roost://fullscreen-exit', () => cb()),
  onWindowMaximizedChange: (cb: (maximized: boolean) => void) =>
    subscribe('roost://window-maximized', cb),
  onUpdateProgress: (cb: (data: { percent: number }) => void) =>
    subscribe('roost://update-progress', cb),

  notifyAlarm: (alarm: ProgramAlarm): Promise<void> =>
    ipcRenderer.invoke('roost:notify-alarm', alarm),
  setAlarms: (alarms: ProgramAlarm[]): Promise<void> =>
    ipcRenderer.invoke('roost:set-alarms', alarms),
  getFiredAlarmIds: (): Promise<string[]> => ipcRenderer.invoke('roost:get-fired-alarms'),
  openExternalUrl: (url: string): Promise<void> =>
    ipcRenderer.invoke('roost:open-external', url),
  onBackPressed: (cb: () => void) => subscribe('roost://back-pressed', () => cb()),
  onOpenStreamRequest: (cb: (streamUrl: string) => void) =>
    subscribe('roost://open-stream', cb),
  onMainFrameError: (
    cb: (data: { id?: string; url?: string; description?: string }) => void
  ) => subscribe('roost://main-frame-error', cb),
  onSiteNotification: (
    cb: (data: { title?: string; body?: string; pageUrl?: string }) => void
  ) => subscribe('roost://site-notification', cb)
});

// Relais des notifications de sites (ex. cloche programme IPTV) vers
// les notifications système ROOST, tous contextes confondus.
contextBridge.exposeInMainWorld(
  '__roostPostNotification',
  (title: string, body: string, pageUrl: string) => {
    void ipcRenderer
      .invoke('roost:notify-alarm', {
        id: `site-${Date.now()}`,
        title: title || 'Notification',
        channelLabel: body || '',
        startAt: Date.now(),
        streamUrl: '',
        pageUrl: pageUrl || '',
        createdAt: Date.now()
      })
      .catch(() => undefined);
  }
);

// Shim window.Notification dans le monde principal de la page :
// les sites IPTV utilisent l'API Notification pour leurs alertes
// programme ; on la relaie vers le pont ci-dessus.
const NOTIFY_SHIM =
  "(function(){try{if(window.__roostNotifyShim)return;window.__roostNotifyShim=true;" +
  "var bridge=window.__roostPostNotification;if(!bridge)return;" +
  "function RN(title,options){var o=options||{};this.title=title||'';this.body=o.body||'';" +
  "try{bridge(this.title,this.body,location.href);}catch(e){}" +
  "var s=this;setTimeout(function(){try{if(s.onshow)s.onshow();}catch(e){}},0);}" +
  "RN.permission='granted';" +
  "RN.requestPermission=function(cb){if(typeof cb==='function'){try{cb('granted');}catch(e){}}" +
  "return Promise.resolve('granted');};" +
  "RN.maxActions=0;window.Notification=RN;" +
  "try{if(window.ServiceWorkerRegistration&&ServiceWorkerRegistration.prototype&&!ServiceWorkerRegistration.prototype.__roostPatched){" +
  "ServiceWorkerRegistration.prototype.__roostPatched=true;" +
  "ServiceWorkerRegistration.prototype.showNotification=function(title,options){var o=options||{};" +
  "try{bridge(title||'',o.body||'',location.href);}catch(e){}return Promise.resolve();};}catch(e){}" +
  "}catch(e){}})();";

try {
  void webFrame
    .executeJavaScriptInIsolatedWorld(0, [{ code: NOTIFY_SHIM, url: '' }], true)
    .catch(() => undefined);
} catch {
  /* best effort */
}
