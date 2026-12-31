import {
  app,
  BrowserView,
  BrowserWindow,
  ipcMain,
  Notification,
  powerSaveBlocker,
  session,
  shell,
  type Session,
  type WebContents
} from 'electron';
import { autoUpdater } from 'electron-updater';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as path from 'node:path';
import WebSocket from 'ws';
import { AD_HOSTS } from './adHosts';
import {
  DEFAULT_SETTINGS,
  detectMediaKind,
  uid,
  type BrowserSettings,
  type DetectedStream,
  type DownloadItem,
  type ProgramAlarm,
  type RoostTab,
  type TunnelStatus
} from '@roost/core';

// Filet de sécurité : une exception non rattrapée dans le processus
// principal ne doit jamais afficher la boîte de dialogue Electron ni
// tuer l'app — on la journalise et l'application continue.
process.on('uncaughtException', (err) => {
  console.error('[roost] exception non rattrapée (main) :', err);
});

interface ViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const AD_HOST_PATTERNS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'googletagmanager.com',
  'adservice.google.',
  'pagead2.googlesyndication.com',
  'amazon-adsystem.com',
  'adnxs.com',
  'adsrvr.org',
  'pubmatic.com',
  'rubiconproject.com',
  'taboola.com',
  'outbrain.com',
  'criteo.com',
  'scorecardresearch.com',
  'analytics.google.com',
  'graph.facebook.com/tr',
  'bat.bing.com',
  'ads.yahoo.com',
  'smartadserver.com',
  'adform.net',
  'thetradedesk.net',
  'quantserve.com',
  'quantcast.com',
  'moatads.com',
  'adsafeprotected.com',
  'ads.twitter.com',
  'ads.linkedin.com',
  'snap.licdn.com',
  'hotjar.com',
  'segment.com',
  'mixpanel.com',
  'amplitude.com',
  'fullstory.com',
  'clarity.ms',
  'mc.yandex.ru',
  'adsystem',
  'adservice',
  'adsbygoogle',
  'popads.net',
  'popcash.net',
  'exoclicks.com',
  'juicyads.com',
  'adsterra.com',
  'hilltopads.com',
  'propellerads.com',
  'monetag.com',
  'infolinks.com',
  'media.net',
  'buysellads.com',
  'zedo.com',
  'revcontent.com',
  'adskeeper.com',
  'mgid.com',
  'adcash.com',
  'evadav.com',
  'richpush.com',
  'streamableads'
];

// Bloqueur de pub niveau réseau : correspondance par hôte (et ses parents)
// dans la liste EasyList intégrée (adHosts.ts), en complément des motifs.
function isAdHostUrl(rawUrl: string): boolean {
  let host = '';
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  let h = host;
  while (h.includes('.')) {
    if (AD_HOSTS.has(h)) return true;
    h = h.slice(h.indexOf('.') + 1);
  }
  return AD_HOSTS.has(h);
}

function hostnameOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

// Hôtes « de confiance » de la session : domaines des pages ouvertes
// (navigation principale) et hôtes ayant servi un flux détecté. Le
// bloqueur pub ne doit jamais couper l'infrastructure d'un site ouvert
// (EPG, lecteur, segments) — les longues listes type EasyList y touchent
// sinon (régression : chaînes bloquées sur huhu/oha après le round 62).
const trustedHosts = new Set<string>();

function rememberTrustedHost(host: string): void {
  if (!host) return;
  trustedHosts.add(host);
  if (trustedHosts.size > 128) {
    const oldest = trustedHosts.values().next().value;
    if (oldest) trustedHosts.delete(oldest);
  }
}

function isTrustedHost(host: string): boolean {
  if (!host) return false;
  for (const known of trustedHosts) {
    if (host === known || host.endsWith(`.${known}`) || known.endsWith(`.${host}`)) {
      return true;
    }
  }
  return false;
}

let mainWindow: BrowserWindow | null = null;
let settings: BrowserSettings = loadSettings();
let settingsPath = '';

// Contenu mixte HTTP/HTTPS : la préférence webPreferences seule est ignorée
// par les Chromium récents (Electron 31) — le commutateur en ligne de
// commande ci-dessous fait foi. À poser avant l'événement 'ready'.
// (Un changement du réglage en cours de session prend effet au prochain
// lancement ; le retrait des directives CSP, lui, est immédiat.)
if (settings.allowMixedContent) {
  app.commandLine.appendSwitch('allow-running-insecure-content');
}

const views = new Map<string, BrowserView>();
const favicons = new Map<string, string>();
const lastRealUrlByTab = new Map<string, string>();
let activeViewId: string | null = null;
let lastBounds: ViewBounds = { x: 0, y: 0, width: 0, height: 0 };
let keepAwakeBlockerId: number | null = null;
let currentTunnelStatus: TunnelStatus = {
  connected: false,
  mode: settings.tunnel.mode,
  detail: 'Tunnel désactivé'
};
let relayProxy: RelayLocalProxy | null = null;
const viewPrivate = new Map<string, boolean>();
const PRELOAD_PATH = path.join(__dirname, 'preload.js');
function logRoost(...args: unknown[]): void {
}

function loadSettings(): BrowserSettings {
  try {
    const p = path.join(app.getPath('userData'), 'roost-settings.json');
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<BrowserSettings>;
      return {
        ...DEFAULT_SETTINGS,
        ...raw,
        tunnel: { ...DEFAULT_SETTINGS.tunnel, ...(raw.tunnel ?? {}) }
      };
    }
  } catch {
  }
  return { ...DEFAULT_SETTINGS, tunnel: { ...DEFAULT_SETTINGS.tunnel } };
}

function saveSettings(): void {
  try {
    if (settingsPath) {
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
    }
  } catch {
  }
}

function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

/* ---------------- Alertes programme (notifications) ---------------- */

let alarmList: ProgramAlarm[] = [];
const firedAlarmIds = new Set<string>();
let alarmTimer: NodeJS.Timeout | null = null;

function hasFutureAlarms(): boolean {
  const now = Date.now();
  return alarmList.some((a) => a.startAt > now && !firedAlarmIds.has(a.id));
}

function bringWindowForward(streamUrl?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  if (streamUrl) {
    setTimeout(() => send('roost://open-stream', streamUrl), 600);
  }
}

function showAlarmNotification(alarm: ProgramAlarm): void {
  try {
    // Notification de site (cloche IPTV) alors que l'app est au premier
    // plan : bloc flottant dans le shell web plutôt que notification système.
    if (
      alarm.id.startsWith('site-') &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      mainWindow.isFocused()
    ) {
      send('roost://site-notification', {
        title: alarm.title,
        body: alarm.channelLabel,
        pageUrl: alarm.pageUrl
      });
      return;
    }
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: alarm.title || 'Alerte programme',
      body: alarm.channelLabel
        ? `${alarm.channelLabel} commence maintenant`
        : 'Le programme commence maintenant'
    });
    n.on('click', () => {
      if (alarm.streamUrl) {
        bringWindowForward(alarm.streamUrl);
      } else if (alarm.pageUrl) {
        bringWindowForward();
        const pageUrl = alarm.pageUrl;
        setTimeout(() => send('roost://open-tab-request', pageUrl), 400);
      } else {
        bringWindowForward();
      }
    });
    n.show();
  } catch {
    /* best effort */
  }
}

function checkAlarms(): void {
  const now = Date.now();
  for (const alarm of alarmList) {
    if (firedAlarmIds.has(alarm.id) || alarm.startAt > now) continue;
    // Fenêtre présente : le shell web gère le déclenchement contextuel
    // (silencieux / bannière interne / notification via IPC si masquée).
    if (mainWindow && !mainWindow.isDestroyed()) continue;
    firedAlarmIds.add(alarm.id);
    showAlarmNotification(alarm);
  }
}

function startAlarmScheduler(): void {
  if (alarmTimer) return;
  alarmTimer = setInterval(checkAlarms, 15000);
}

function updateTunnelStatus(status: TunnelStatus): void {
  currentTunnelStatus = status;
  send('roost://tunnel-status', status);
}


interface PendingHttp {
  res: http.ServerResponse;
  timer: NodeJS.Timeout;
}

interface RelayTunnel {
  socket: net.Socket;
  ready: boolean;
  queue: Buffer[];
}

class RelayLocalProxy {
  private ws: WebSocket | null = null;
  private server: http.Server | null = null;
  private pending = new Map<string, PendingHttp>();
  private tunnels = new Map<string, RelayTunnel>();
  private stopped = false;
  private backoffMs = 1000;
  port = 0;

  constructor(
    private readonly relayUrl: string,
    private readonly token: string | undefined,
    private readonly notify: (connected: boolean, detail: string) => void
  ) {}

  async start(): Promise<number> {
    this.server = http.createServer((req, res) => this.handleHttp(req, res));
    this.server.on('connect', (req, clientSocket, head) =>
      this.handleConnect(req, clientSocket as net.Socket, head)
    );
    await new Promise<void>((resolve, reject) => {
      this.server!.listen(0, '127.0.0.1', () => resolve());
      this.server!.on('error', reject);
    });
    const addr = this.server.address();
    this.port = typeof addr === 'object' && addr ? addr.port : 0;
    this.connectWs();
    return this.port;
  }

  stop(): void {
    this.stopped = true;
    try {
      this.ws?.close();
    } catch {
    }
    this.ws = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      try {
        p.res.destroy();
      } catch {
      }
    }
    this.pending.clear();
    for (const t of this.tunnels.values()) {
      try {
        t.socket.destroy();
      } catch {
      }
    }
    this.tunnels.clear();
    try {
      this.server?.close();
    } catch {
    }
    this.server = null;
  }

  private connectWs(): void {
    if (this.stopped) return;
    try {
      this.ws = new WebSocket(this.relayUrl);
    } catch (err) {
      this.notify(false, `Relais injoignable : ${(err as Error).message}`);
      this.scheduleReconnect();
      return;
    }
    this.ws.on('open', () => {
      this.sendJson({ type: 'connect', token: this.token, version: 1 });
    });
    this.ws.on('message', (data) => this.handleRelayMessage(data.toString()));
    this.ws.on('close', () => {
      if (!this.stopped) {
        this.notify(false, 'Relais déconnecté — reconnexion…');
        this.scheduleReconnect();
      }
    });
    this.ws.on('error', (err) => {
      this.notify(false, `Relais : ${err.message}`);
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(30000, this.backoffMs * 2);
    setTimeout(() => this.connectWs(), delay);
  }

  private sendJson(obj: unknown): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  private handleRelayMessage(raw: string): void {
    let msg: {
      type: string;
      id?: string;
      status?: number;
      headers?: Record<string, string>;
      body?: string;
      data?: string;
      error?: string;
    };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.type) {
      case 'connected':
        this.backoffMs = 1000;
        this.notify(true, 'Relais ROOST connecté');
        break;
      case 'pong':
        break;
      case 'http-response': {
        const id = msg.id;
        if (!id) break;
        const pending = this.pending.get(id);
        if (!pending) break;
        this.pending.delete(id);
        clearTimeout(pending.timer);
        if (msg.error) {
          pending.res.writeHead(502, { 'content-type': 'text/plain' });
          pending.res.end(`ROOST Relay error: ${msg.error}`);
          break;
        }
        const headers: http.OutgoingHttpHeaders = {};
        for (const [k, v] of Object.entries(msg.headers ?? {})) {
          const lk = k.toLowerCase();
          if (['transfer-encoding', 'connection'].includes(lk)) continue;
          headers[k] = v;
        }
        pending.res.writeHead(msg.status ?? 502, headers);
        pending.res.end(msg.body ? Buffer.from(msg.body, 'base64') : undefined);
        break;
      }
      case 'tunnel-ready': {
        const t = msg.id ? this.tunnels.get(msg.id) : undefined;
        if (t) {
          t.ready = true;
          for (const chunk of t.queue) {
            this.sendJson({
              type: 'tunnel-data',
              id: msg.id,
              data: chunk.toString('base64'),
              encoding: 'base64'
            });
          }
          t.queue = [];
        }
        break;
      }
      case 'tunnel-data': {
        const t = msg.id ? this.tunnels.get(msg.id) : undefined;
        if (t && msg.data && !t.socket.destroyed) {
          t.socket.write(Buffer.from(msg.data, 'base64'));
        }
        break;
      }
      case 'tunnel-close': {
        const t = msg.id ? this.tunnels.get(msg.id) : undefined;
        if (t) {
          this.tunnels.delete(msg.id!);
          try {
            t.socket.destroy();
          } catch {
          }
        }
        break;
      }
      case 'tunnel-error':
        if (msg.id) {
          const t = this.tunnels.get(msg.id);
          if (t) {
            this.tunnels.delete(msg.id);
            try {
              t.socket.destroy();
            } catch {
            }
          }
        }
        break;
      default:
        break;
    }
  }

  private handleHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let target = req.url ?? '/';
      if (!/^https?:\/\//i.test(target)) {
        const host = req.headers.host ?? 'localhost';
        target = `http://${host}${target}`;
      }
      const id = uid('relay-http');
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          if (!res.headersSent) res.writeHead(504, { 'content-type': 'text/plain' });
          res.end('ROOST Relay timeout');
        }
      }, 120000);
      this.pending.set(id, { res, timer });

      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        const lk = k.toLowerCase();
        if (lk === 'proxy-connection' || lk === 'connection') continue;
        headers[k] = Array.isArray(v) ? v.join(', ') : v;
      }
      const body = Buffer.concat(chunks);
      const sent = this.sendJson({
        type: 'http-request',
        id,
        method: req.method ?? 'GET',
        url: target,
        headers,
        body: body.length ? body.toString('base64') : undefined,
        bodyEncoding: body.length ? 'base64' : undefined
      });
      if (!sent) {
        clearTimeout(timer);
        this.pending.delete(id);
        res.writeHead(502, { 'content-type': 'text/plain' });
        res.end('ROOST Relay non connecté');
      }
    });
    req.on('error', () => {
      try {
        res.destroy();
      } catch {
      }
    });
  }

  private handleConnect(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ): void {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const authority = req.url ?? '';
    let host = authority;
    let port = 443;
    if (authority.startsWith('[')) {
      const end = authority.indexOf(']');
      host = authority.slice(1, end);
      if (authority[end + 1] === ':') port = Number(authority.slice(end + 2)) || 443;
    } else {
      const idx = authority.lastIndexOf(':');
      if (idx > 0) {
        host = authority.slice(0, idx);
        port = Number(authority.slice(idx + 1)) || 443;
      }
    }
    const id = uid('relay-tunnel');
    const tunnel: RelayTunnel = {
      socket: clientSocket,
      ready: false,
      queue: head && head.length ? [head] : []
    };
    this.tunnels.set(id, tunnel);

    this.sendJson({ type: 'tunnel-open', id, host, port });

    clientSocket.on('data', (chunk: Buffer) => {
      if (tunnel.ready) {
        this.sendJson({
          type: 'tunnel-data',
          id,
          data: chunk.toString('base64'),
          encoding: 'base64'
        });
      } else {
        tunnel.queue.push(chunk);
      }
    });
    const cleanup = () => {
      this.tunnels.delete(id);
      this.sendJson({ type: 'tunnel-close', id });
    };
    clientSocket.on('close', cleanup);
    clientSocket.on('error', cleanup);
  }
}


const PRIVATE_PARTITION = 'roost-private';
const configuredSessions = new Set<Session>();

function privateSession(): Session {
  return session.fromPartition(PRIVATE_PARTITION);
}

function applyCertificatePolicy(ses: Session): void {
  if (settings.ignoreCertificateErrors) {
    ses.setCertificateVerifyProc((_request, callback) => callback(0));
  } else {
    ses.setCertificateVerifyProc(null);
  }
}

function configureOneSession(ses: Session): void {
  if (configuredSessions.has(ses)) return;
  configuredSessions.add(ses);
  applyCertificatePolicy(ses);

  ses.webRequest.onHeadersReceived((details, callback) => {
    const headers = details.responseHeaders ?? {};
    const lower: Record<string, string> = {};
    for (const k of Object.keys(headers)) lower[k.toLowerCase()] = k;

    if (settings.stripCsp) {
      for (const name of [
        'content-security-policy',
        'content-security-policy-report-only',
        'x-frame-options',
        'frame-options'
      ]) {
        const real = lower[name];
        if (real) delete headers[real];
      }
    }
    if (settings.allowMixedContent) {
      // Retire les directives qui forcent les sous-ressources http en https :
      // les serveurs de flux sont souvent en http seul, la mise à niveau
      // échoue alors et le lecteur du site affiche « contenu mixte bloqué ».
      for (const real of [
        lower['content-security-policy'],
        lower['content-security-policy-report-only']
      ]) {
        if (!real) continue;
        const values = headers[real];
        // L'en-tête a pu être supprimé juste avant (stripCsp ci-dessus) :
        // ne jamais lire .map sur undefined (exception du processus
        // principal -> boîte de dialogue d'erreur Electron).
        if (!Array.isArray(values)) continue;
        const cleaned = values
          .map((value) =>
            value
              .split(';')
              .map((d) => d.trim())
              .filter((d) => {
                const name = d.split(/\s+/)[0]?.toLowerCase() ?? '';
                return (
                  name !== 'upgrade-insecure-requests' &&
                  name !== 'block-all-mixed-content'
                );
              })
              .join('; ')
          )
          .filter((v) => v.length > 0);
        if (cleaned.length > 0) headers[real] = cleaned;
        else delete headers[real];
      }
    }
    if (settings.injectCors) {
      const set = (name: string, value: string) => {
        const existing = lower[name];
        if (existing) delete headers[existing];
        headers[name] = [value];
      };
      set('access-control-allow-origin', '*');
      set('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD');
      set(
        'access-control-allow-headers',
        'Origin, X-Requested-With, Content-Type, Accept, Authorization, Range'
      );
      set('access-control-expose-headers', 'Content-Length, Content-Range, Accept-Ranges');
      set('access-control-allow-private-network', 'true');
    }
    callback({ responseHeaders: headers });
  });

  const seenStreams = new Map<string, number>();
  ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
    const url = details.url;
    const host = hostnameOf(url);
    const kind = detectMediaKind(url);
    // Mémorise les hôtes de confiance AVANT de décider : domaine de la page
    // ouverte (navigation principale) et hôtes de flux (playlist détectée).
    if (details.resourceType === 'mainFrame' || kind) rememberTrustedHost(host);
    const playlist = kind === 'hls' || kind === 'dash';
    // Bloqueur pub : jamais sur la navigation principale, jamais sur
    // l'infrastructure du site ouvert (hôte de confiance), jamais sur les
    // playlists/flux. Les motifs réseaux pub connus bloquent même les
    // médias ; la liste EasyList ne bloque que le non-média.
    if (
      settings.blockAds &&
      details.resourceType !== 'mainFrame' &&
      !isTrustedHost(host) &&
      !playlist &&
      (AD_HOST_PATTERNS.some((p) => url.includes(p)) ||
        (kind === null && isAdHostUrl(url)))
    ) {
      callback({ cancel: true });
      return;
    }
    if (kind && (url.startsWith('http://') || url.startsWith('https://'))) {
      const now = Date.now();
      const last = seenStreams.get(url) ?? 0;
      if (now - last > 5000) {
        seenStreams.set(url, now);
        const stream: DetectedStream = {
          id: uid('stream'),
          url,
          pageUrl: 'frame' in details ? String(details.frame ?? '') : '',
          kind,
          detectedAt: now
        };
        send('roost://stream-detected', stream);
      }
    }
    callback({});
  });

  ses.on('will-download', (_event, item) => {
    const filename = item.getFilename() || 'fichier';
    const downloadsDir = app.getPath('downloads');
    let savePath = path.join(downloadsDir, filename);
    let counter = 1;
    while (fs.existsSync(savePath)) {
      const ext = path.extname(filename);
      const base = filename.slice(0, filename.length - ext.length);
      savePath = path.join(downloadsDir, `${base} (${counter})${ext}`);
      counter += 1;
    }
    item.setSavePath(savePath);
    const id = uid('dl');
    const baseItem: DownloadItem = {
      id,
      filename,
      url: item.getURL(),
      path: savePath,
      state: 'progressing',
      received: 0,
      total: item.getTotalBytes(),
      startedAt: Date.now()
    };
    send('roost://download-updated', baseItem);
    item.on('updated', (_e, state) => {
      send('roost://download-updated', {
        ...baseItem,
        state: state === 'interrupted' ? 'interrupted' : 'progressing',
        received: item.getReceivedBytes(),
        total: item.getTotalBytes(),
        path: item.getSavePath()
      } satisfies DownloadItem);
    });
    item.once('done', (_e, state) => {
      send('roost://download-updated', {
        ...baseItem,
        state:
          state === 'completed'
            ? 'completed'
            : state === 'cancelled'
              ? 'cancelled'
              : 'interrupted',
        received: item.getReceivedBytes(),
        total: item.getTotalBytes(),
        path: item.getSavePath()
      } satisfies DownloadItem);
    });
  });
}

function configureSession(): void {
  configureOneSession(session.defaultSession);
  configureOneSession(privateSession());
}

async function proxyBoth(config: Parameters<Session['setProxy']>[0]): Promise<void> {
  await Promise.all([
    session.defaultSession.setProxy(config).catch(() => undefined),
    privateSession()
      .setProxy(config)
      .catch(() => undefined)
  ]);
}

async function applyProxy(): Promise<void> {
  const t = settings.tunnel;

  if (relayProxy) {
    relayProxy.stop();
    relayProxy = null;
  }

  if (t.mode === 'off') {
    await proxyBoth({ mode: 'direct' });
    updateTunnelStatus({ connected: false, mode: 'off', detail: 'Tunnel désactivé' });
    return;
  }

  if (t.mode === 'http' || t.mode === 'socks5') {
    if (!t.host || !t.port) {
      updateTunnelStatus({
        connected: false,
        mode: t.mode,
        detail: `Proxy ${t.mode.toUpperCase()} : adresse/port manquants`
      });
      await proxyBoth({ mode: 'direct' });
      return;
    }
    const scheme = t.mode === 'socks5' ? 'socks5' : 'http';
    await proxyBoth({
      proxyRules: `${scheme}=${t.host}:${t.port}`,
      proxyBypassRules: t.bypassLocal === false ? '' : '<local>'
    });
    updateTunnelStatus({
      connected: true,
      mode: t.mode,
      detail: `Proxy ${t.mode.toUpperCase()} ${t.host}:${t.port}`
    });
    return;
  }

  if (t.mode === 'relay') {
    if (!t.host || !t.port) {
      updateTunnelStatus({
        connected: false,
        mode: 'relay',
        detail: 'Relais ROOST : adresse/port manquants'
      });
      await proxyBoth({ mode: 'direct' });
      return;
    }
    const relayUrl = `${t.tls ? 'wss' : 'ws'}://${t.host}:${t.port}`;
    relayProxy = new RelayLocalProxy(relayUrl, t.key || undefined, (connected, detail) => {
      updateTunnelStatus({
        connected,
        mode: 'relay',
        detail,
        localProxyPort: relayProxy?.port || undefined
      });
    });
    try {
      const port = await relayProxy.start();
      await proxyBoth({
        proxyRules: `http=127.0.0.1:${port}`,
        proxyBypassRules: t.bypassLocal === false ? '' : '<local>'
      });
      updateTunnelStatus({
        connected: false,
        mode: 'relay',
        detail: `Connexion au relais ${relayUrl}…`,
        localProxyPort: port
      });
    } catch (err) {
      updateTunnelStatus({
        connected: false,
        mode: 'relay',
        detail: `Relais : ${(err as Error).message}`
      });
      await proxyBoth({ mode: 'direct' });
    }
    return;
  }

  if (t.mode === 'wireguard') {
    await applyWireGuardDesktop();
  }
}

async function applyWireGuardDesktop(): Promise<void> {
  const config = settings.tunnel.wireguardConfig?.trim();
  if (!config) {
    updateTunnelStatus({
      connected: false,
      mode: 'wireguard',
      detail: 'WireGuard : configuration .conf manquante'
    });
    return;
  }
  if (process.platform !== 'linux') {
    updateTunnelStatus({
      connected: false,
      mode: 'wireguard',
      detail:
        'Sur Windows, activez le tunnel avec le client WireGuard officiel, puis utilisez le mode Proxy/Relais si besoin.'
    });
    return;
  }
  const wgPath = path.join(app.getPath('userData'), 'roost-wg.conf');
  try {
    fs.writeFileSync(wgPath, config, { mode: 0o600 });
  } catch (err) {
    updateTunnelStatus({
      connected: false,
      mode: 'wireguard',
      detail: `WireGuard : écriture impossible (${(err as Error).message})`
    });
    return;
  }
  await new Promise<void>((resolve) => {
    execFile('wg-quick', ['down', wgPath], { timeout: 15000 }, () => {
      execFile('wg-quick', ['up', wgPath], { timeout: 30000 }, (error) => {
        if (error) {
          updateTunnelStatus({
            connected: false,
            mode: 'wireguard',
            detail: `WireGuard (wg-quick) : ${error.message.split('\n')[0]}`
          });
        } else {
          updateTunnelStatus({
            connected: true,
            mode: 'wireguard',
            detail: 'Tunnel WireGuard actif (wg-quick)'
          });
        }
        resolve();
      });
    });
  });
  await proxyBoth({ mode: 'direct' });
}

function initAutoUpdate(): void {
  if (!app.isPackaged) return;
  if (process.env.ROOST_DISABLE_AUTOUPDATE) return;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on('download-progress', (p) => {
    mainWindow?.webContents.send('roost://update-progress', { percent: p.percent });
  });
}

function applyKeepAwake(): void {
  if (settings.keepAwake) {
    if (keepAwakeBlockerId === null) {
      keepAwakeBlockerId = powerSaveBlocker.start('prevent-display-sleep');
    }
  } else if (keepAwakeBlockerId !== null) {
    if (powerSaveBlocker.isStarted(keepAwakeBlockerId)) {
      powerSaveBlocker.stop(keepAwakeBlockerId);
    }
    keepAwakeBlockerId = null;
  }
}


type NavHistoryLike = {
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
};

function navHistory(wc: WebContents): NavHistoryLike | null {
  try {
    const nh = (wc as unknown as { navigationHistory?: NavHistoryLike }).navigationHistory;
    return nh ?? null;
  } catch {
    return null;
  }
}

function navCanGoBack(wc: WebContents): boolean {
  try {
    const nh = navHistory(wc);
    if (nh) return nh.canGoBack();
  } catch {
    /* ignore */
  }
  try {
    return wc.canGoBack();
  } catch {
    return false;
  }
}

function navCanGoForward(wc: WebContents): boolean {
  try {
    const nh = navHistory(wc);
    if (nh) return nh.canGoForward();
  } catch {
    /* ignore */
  }
  try {
    return wc.canGoForward();
  } catch {
    return false;
  }
}

function navGoBack(wc: WebContents): void {
  try {
    const nh = navHistory(wc);
    if (nh && nh.canGoBack()) {
      nh.goBack();
      return;
    }
  } catch {
    /* ignore */
  }
  try {
    wc.goBack();
  } catch {
    /* ignore */
  }
}

function navGoForward(wc: WebContents): void {
  try {
    const nh = navHistory(wc);
    if (nh && nh.canGoForward()) {
      nh.goForward();
      return;
    }
  } catch {
    /* ignore */
  }
  try {
    wc.goForward();
  } catch {
    /* ignore */
  }
}

function tabInfo(id: string): RoostTab | null {
  const view = views.get(id);
  if (!view) return null;
  const wc = view.webContents;
  // La vue peut transitoirement être sur about:blank (chargement, échec) :
  // rapporter la dernière vraie URL plutôt que "about:blank" à l'interface.
  const rawUrl = wc.getURL();
  let url = rawUrl;
  if (rawUrl && rawUrl !== 'about:blank') {
    lastRealUrlByTab.set(id, rawUrl);
  } else {
    url = lastRealUrlByTab.get(id) ?? '';
  }
  return {
    id,
    url,
    title: wc.getTitle() || url,
    favicon: favicons.get(id),
    loading: wc.isLoading(),
    progress: wc.isLoading() ? 0 : 100,
    canGoBack: navCanGoBack(wc),
    canGoForward: navCanGoForward(wc),
    private: viewPrivate.get(id) ?? false
  };
}

function pushTabInfo(id: string): void {
  const info = tabInfo(id);
  if (info) send('roost://tab-updated', info);
}

function createView(id: string, url: string, isPrivate = false): BrowserView {
  viewPrivate.set(id, isPrivate);
  const existing = views.get(id);
  if (existing) {
    logRoost(`vue existante ${id} -> ${url}`);
    existing.webContents.loadURL(url).catch((err: Error) => {
      console.error(`[roost] loadURL refusé (${id}) : ${err.message}`);
    });
    return existing;
  }

  logRoost(`création vue ${id} privée=${isPrivate} url=${url}`);
  const view = new BrowserView({
    webPreferences: {
      preload: PRELOAD_PATH,
      session: isPrivate ? privateSession() : session.defaultSession,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      // Contenu mixte HTTP/HTTPS selon le réglage utilisateur (flux IPTV)
      allowRunningInsecureContent: settings.allowMixedContent,
      autoplayPolicy: settings.autoplay
        ? 'no-user-gesture-required'
        : 'user-gesture-required'
    }
  });
  views.set(id, view);

  const wc = view.webContents;
  if (settings.userAgent.trim()) {
    wc.setUserAgent(settings.userAgent);
  }

  wc.setWindowOpenHandler(({ url: openUrl }) => {
    if (openUrl && !openUrl.startsWith('roost://')) {
      send('roost://open-tab-request', openUrl);
    }
    return { action: 'deny' };
  });

  wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    try {
        send('roost://main-frame-error', {
          id,
        url: validatedURL,
        description: errorDescription
      });
    } catch {
      /* ignore */
    }
  });
  wc.on('did-start-loading', () => pushTabInfo(id));
  wc.on('did-stop-loading', () => pushTabInfo(id));
  wc.on('did-finish-load', () => pushTabInfo(id));
  wc.on('page-title-updated', () => pushTabInfo(id));
  wc.on('did-navigate', () => pushTabInfo(id));
  wc.on('did-navigate-in-page', () => pushTabInfo(id));
  wc.on('page-favicon-updated', (_e, urls) => {
    if (urls.length) favicons.set(id, urls[0]);
    pushTabInfo(id);
  });
  wc.on('before-input-event', (event, input) => {
    if (
      input.type === 'keyDown' &&
      (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r'))
    ) {
      wc.reload();
      event.preventDefault();
    }
    if (
      input.type === 'keyDown' &&
      ((input.alt && input.key === 'ArrowLeft') || input.key === 'BrowserBack')
    ) {
      send('roost://back-pressed', {});
      event.preventDefault();
    }
    if (input.type === 'keyDown' && input.key === 'F12') {
      wc.toggleDevTools();
      event.preventDefault();
    }
    if (
      input.type === 'keyDown' &&
      input.control &&
      input.shift &&
      input.key.toLowerCase() === 'i'
    ) {
      wc.toggleDevTools();
      event.preventDefault();
    }
  });

  wc.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
    if (isMainFrame) {
      console.error(
        `[roost] échec chargement (${id}) code=${code} ${desc} url=${failedUrl}`
      );
    }
  });
  wc.on('did-finish-load', () => {
    if (wc.getURL() === url) logRoost(`chargement terminé (${id}) : ${url}`);
  });
  wc.on('enter-html-full-screen', () => send('roost://fullscreen-enter', {}));
  wc.on('leave-html-full-screen', () => send('roost://fullscreen-exit', {}));

  wc.loadURL(url)
    .then(() => logRoost(`loadURL ok (${id}) : ${url}`))
    .catch((err: Error) => {
      console.error(`[roost] loadURL échec (${id}) : ${err.message} -> about:blank`);
      wc.loadURL('about:blank').catch(() => undefined);
    });
  return view;
}

function pauseMediaInBackgroundViews(exceptId: string | null): void {
  for (const [vid, view] of views.entries()) {
    if (exceptId !== null && vid === exceptId) continue;
    try {
      void view.webContents
        .executeJavaScript(
          "document.querySelectorAll('video,audio').forEach(function(m){try{if(!m.paused)m.pause();}catch(e){}});true"
        )
        .catch(() => undefined);
    } catch {
      /* ignore */
    }
  }
}

function activateView(id: string, url: string, bounds: ViewBounds): void {
  if (!mainWindow) return;
  lastBounds = bounds;
  // Un seul onglet à la fois : les autres vues sont mises en pause
  // (sinon, sur desktop, deux vidéos pouvaient jouer en simultané).
  pauseMediaInBackgroundViews(url.startsWith('roost://') ? null : id);
  if (url.startsWith('roost://')) {
    mainWindow.setBrowserView(null as unknown as BrowserView);
    activeViewId = null;
    return;
  }
  const view = views.get(id);
  if (!view) return;
  activeViewId = id;
  mainWindow.setBrowserView(view);
  view.setBounds({
    x: Math.max(0, bounds.x),
    y: Math.max(0, bounds.y),
    width: Math.max(0, bounds.width),
    height: Math.max(0, bounds.height)
  });
}

function recreateAllViews(): void {
  const snapshots: Array<{ id: string; url: string; isPrivate: boolean }> = [];
  for (const [id, view] of views.entries()) {
    const u = view.webContents.getURL();
    if (u && !u.startsWith('roost://')) {
      snapshots.push({ id, url: u, isPrivate: viewPrivate.get(id) ?? false });
    }
    try {
      view.webContents.close();
    } catch {
    }
  }
  views.clear();
  if (mainWindow) mainWindow.setBrowserView(null as unknown as BrowserView);
  for (const s of snapshots) createView(s.id, s.url, s.isPrivate);
  if (activeViewId && views.has(activeViewId)) {
    const url = views.get(activeViewId)?.webContents.getURL() ?? '';
    activateView(activeViewId, url, lastBounds);
  }
}


function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 480,
    title: 'ROOST',
    frame: false,
    backgroundColor: '#0b0e17',
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      // Le shell héberge le lecteur interne : contenu mixte selon le réglage
      allowRunningInsecureContent: settings.allowMixedContent
    }
  });
  mainWindow = win;
  logRoost(
    `fenêtre créée, preload ${PRELOAD_PATH} : ${
      fs.existsSync(PRELOAD_PATH) ? 'OK' : 'MANQUANT'
    }`
  );
  win.webContents.on('preload-error', (_e, preloadPath, error) => {
    console.error(`[roost] preload ${preloadPath} : ${error.message}`);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url && !url.startsWith('roost://')) send('roost://open-tab-request', url);
    return { action: 'deny' };
  });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      win.webContents.toggleDevTools();
      event.preventDefault();
    }
    if (
      input.type === 'keyDown' &&
      ((input.alt && input.key === 'ArrowLeft') || input.key === 'BrowserBack')
    ) {
      send('roost://back-pressed', {});
      event.preventDefault();
    }
  });

  // Alertes programme à venir : la fenêtre se masque au lieu de quitter,
  // pour que le rappel puisse sonner même app fermée visiblement.
  win.on('close', (event) => {
    if (hasFutureAlarms()) {
      event.preventDefault();
      win.hide();
    }
  });

  const devUrl = process.env.ROOST_RENDERER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    const candidates = [
      path.join(__dirname, '..', 'web', 'dist', 'index.html'),
      path.join(__dirname, '..', '..', 'web', 'dist', 'index.html')
    ];
    const indexPath = candidates.find((c) => fs.existsSync(c)) ?? candidates[1];
    void win.loadFile(indexPath);
  }

  win.on('maximize', () => win.webContents.send('roost://window-maximized', true));
  win.on('unmaximize', () => win.webContents.send('roost://window-maximized', false));

  win.on('resize', () => {
    const view = activeViewId ? views.get(activeViewId) : undefined;
    if (view && mainWindow) view.setBounds(lastBounds);
  });
  win.on('closed', () => {
    mainWindow = null;
  });
  return win;
}

function registerIpc(): void {
  ipcMain.on('roost:window-minimize', () => mainWindow?.minimize());
  ipcMain.handle('roost:window-toggle-maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.on('roost:window-close', () => mainWindow?.close());
  ipcMain.handle('roost:update-check', async () => {
    if (!app.isPackaged || process.env.ROOST_DISABLE_AUTOUPDATE) return null;
    try {
      const result = await autoUpdater.checkForUpdates();
      return result?.updateInfo ? { version: result.updateInfo.version } : null;
    } catch {
      return null;
    }
  });
  ipcMain.handle('roost:update-download', async () => {
    await autoUpdater.downloadUpdate();
  });
  ipcMain.on('roost:update-install', () => {
    try {
      autoUpdater.quitAndInstall();
    } catch {
    }
  });

  ipcMain.handle('roost:notify-alarm', (_e, alarm: ProgramAlarm) => {
    if (alarm && typeof alarm === 'object') showAlarmNotification(alarm);
  });

  ipcMain.handle('roost:set-alarms', (_e, alarms: ProgramAlarm[]) => {
    alarmList = Array.isArray(alarms) ? alarms.filter((a) => a && typeof a === 'object') : [];
    const ids = new Set(alarmList.map((a) => a.id));
    for (const firedId of [...firedAlarmIds]) {
      if (!ids.has(firedId)) firedAlarmIds.delete(firedId);
    }
  });

  ipcMain.handle('roost:get-fired-alarms', () => [...firedAlarmIds]);

  ipcMain.handle('roost:open-external', async (_e, url: string) => {
    if (url && typeof url === 'string') await shell.openExternal(url);
  });

  ipcMain.handle('roost:get-settings', () => settings);

  ipcMain.handle('roost:set-settings', async (_e, incoming: BrowserSettings) => {
    const previous = settings;
    settings = {
      ...DEFAULT_SETTINGS,
      ...incoming,
      tunnel: { ...DEFAULT_SETTINGS.tunnel, ...(incoming.tunnel ?? {}) }
    };
    saveSettings();

    const tunnelChanged =
      JSON.stringify(previous.tunnel) !== JSON.stringify(settings.tunnel);
    if (tunnelChanged) {
      await applyProxy();
    } else {
      updateTunnelStatus({ ...currentTunnelStatus, mode: settings.tunnel.mode });
    }
    applyKeepAwake();

    if (previous.ignoreCertificateErrors !== settings.ignoreCertificateErrors) {
      for (const ses of [session.defaultSession, privateSession()]) {
        applyCertificatePolicy(ses);
        ses.clearCache().catch(() => undefined);
      }
    }

    const needsRecreate =
      previous.allowMixedContent !== settings.allowMixedContent ||
      previous.autoplay !== settings.autoplay ||
      previous.userAgent !== settings.userAgent;
    if (needsRecreate) recreateAllViews();

    return settings;
  });

  ipcMain.handle(
    'roost:create-tab',
    (_e, id: string, url: string, isPrivate?: boolean) => {
      viewPrivate.set(id, isPrivate === true);
      if (!url.startsWith('roost://')) createView(id, url, isPrivate === true);
    }
  );

  ipcMain.handle(
    'roost:activate-tab',
    (_e, id: string, url: string, bounds: ViewBounds) => {
      activateView(id, url, bounds);
    }
  );

  ipcMain.handle('roost:set-bounds', (_e, id: string, bounds: ViewBounds) => {
    lastBounds = bounds;
    const view = views.get(id);
    if (view && id === activeViewId) {
      view.setBounds({
        x: Math.max(0, bounds.x),
        y: Math.max(0, bounds.y),
        width: Math.max(0, bounds.width),
        height: Math.max(0, bounds.height)
      });
    }
  });

  ipcMain.handle('roost:close-tab', (_e, id: string) => {
    const view = views.get(id);
    if (view) {
      const wasActive = activeViewId === id;
      views.delete(id);
      favicons.delete(id);
      lastRealUrlByTab.delete(id);
      viewPrivate.delete(id);
      if (wasActive && mainWindow) {
        mainWindow.setBrowserView(null as unknown as BrowserView);
        activeViewId = null;
      }
      try {
        view.webContents.close();
      } catch {
      }
    }
  });

  ipcMain.handle('roost:navigate', (_e, id: string, url: string) => {
    const view = views.get(id);
    if (view) view.webContents.loadURL(url).catch(() => undefined);
    else if (!url.startsWith('roost://')) {
      createView(id, url, viewPrivate.get(id) ?? false);
    }
  });
  ipcMain.handle('roost:go-back', (_e, id: string) => {
    const wc = views.get(id)?.webContents;
    if (wc) navGoBack(wc);
  });
  ipcMain.handle('roost:go-forward', (_e, id: string) => {
    const wc = views.get(id)?.webContents;
    if (wc) navGoForward(wc);
  });
  ipcMain.handle('roost:reload', (_e, id: string) => {
    const wc = views.get(id)?.webContents;
    wc?.reload();
  });
  ipcMain.handle('roost:stop', (_e, id: string) => {
    views.get(id)?.webContents.stop();
  });
  ipcMain.handle('roost:download', (_e, url: string) => {
    const view = activeViewId ? views.get(activeViewId) : undefined;
    view?.webContents.downloadURL(url);
  });
}


app.whenReady().then(async () => {
  settingsPath = path.join(app.getPath('userData'), 'roost-settings.json');
  settings = loadSettings();
  configureSession();
  registerIpc();
  createWindow();
  startAlarmScheduler();
  applyKeepAwake();
  await applyProxy();
  initAutoUpdate();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (relayProxy) relayProxy.stop();
  if (keepAwakeBlockerId !== null && powerSaveBlocker.isStarted(keepAwakeBlockerId)) {
    powerSaveBlocker.stop(keepAwakeBlockerId);
  }
  app.quit();
});
