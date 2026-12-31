
export type PlatformKind = 'electron' | 'capacitor' | 'web';

export type TunnelMode = 'off' | 'http' | 'socks5' | 'relay' | 'wireguard';

export type SearchEngine = 'duckduckgo' | 'google' | 'bing';

export interface TunnelConfig {
  mode: TunnelMode;
  host: string;
  port: number;
  key?: string;
  tls?: boolean;
  bypassLocal?: boolean;
  wireguardConfig?: string;
}

export interface BrowserSettings {
  allowMixedContent: boolean;
  stripCsp: boolean;
  injectCors: boolean;
  ignoreCertificateErrors: boolean;
  autoplay: boolean;
  keepAwake: boolean;
  userAgent: string;
  tvMode: boolean;
  autoReconnect: boolean;
  blockAds: boolean;
  alarmsEnabled: boolean;
  searchEngine: SearchEngine;
  maxTabs: number;
  tunnel: TunnelConfig;
}

export const DEFAULT_SETTINGS: BrowserSettings = {
  allowMixedContent: true,
  stripCsp: true,
  injectCors: true,
  ignoreCertificateErrors: false,
  autoplay: true,
  keepAwake: true,
  userAgent: '',
  tvMode: false,
  autoReconnect: true,
  blockAds: true,
  alarmsEnabled: true,
  searchEngine: 'duckduckgo',
  maxTabs: 16,
  tunnel: {
    mode: 'off',
    host: '',
    port: 8080,
    key: '',
    tls: false,
    bypassLocal: true,
    wireguardConfig: ''
  }
};

export interface RoostTab {
  id: string;
  url: string;
  title: string;
  favicon?: string;
  loading: boolean;
  /** Progression de chargement 0-100 (si fournie par la plateforme). */
  progress?: number;
  canGoBack: boolean;
  canGoForward: boolean;
  isMediaPlayer?: boolean;
  pinned?: boolean;
  private?: boolean;
}

export type MediaKind = 'hls' | 'dash' | 'video' | 'audio' | 'iframe';

export interface DetectedStream {
  id: string;
  url: string;
  pageUrl: string;
  kind: MediaKind;
  mime?: string;
  title?: string;
  detectedAt: number;
}

/**
 * Alerte programme (réveil sur un programme à venir).
 * ROOST ne dispose pas de source EPG intégrée : l'alerte est créée
 * manuellement (panneau Alertes) ou depuis un flux détecté.
 * - startAt : début du programme (epoch ms)
 * - streamUrl : flux à ouvrir quand l'alerte sonne (même chaîne = silencieux)
 */
export interface ProgramAlarm {
  id: string;
  title: string;
  channelLabel: string;
  startAt: number;
  streamUrl: string;
  pageUrl: string;
  createdAt: number;
  notified?: boolean;
}

/**
 * Domaines miroirs : plusieurs domaines mènent à la même source (les sites
 * IPTV changent régulièrement de domaine). Quand un domaine est mort,
 * l'app réessaie automatiquement les autres domaines du même groupe.
 */
export const MIRROR_GROUPS: string[][] = [
  ['huhu.to', 'huhu.bz'],
  ['oha.to', 'oha.online', 'oha.cx'],
  ['mhub.to', 'mhub.cx', 'mhub.online']
];

export function mirrorHostsFor(host: string): string[] {
  const h = host.toLowerCase().replace(/^www\./, '');
  for (const group of MIRROR_GROUPS) {
    if (group.includes(h)) return group;
  }
  return [];
}

export interface Bookmark {
  id: string;
  title: string;
  url: string;
  createdAt: number;
  favicon?: string;
}

export interface HistoryEntry {
  id: string;
  title: string;
  url: string;
  favicon?: string;
  visitedAt: number;
}

export interface DownloadItem {
  id: string;
  filename: string;
  url: string;
  path?: string;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  received: number;
  total: number;
  startedAt: number;
}

export interface TunnelStatus {
  connected: boolean;
  mode: TunnelMode;
  detail: string;
  localProxyPort?: number;
  bytesUp?: number;
  bytesDown?: number;
}

export type RelayMessage =
  | { type: 'connect'; token?: string; version: number }
  | { type: 'connected'; clientId: string }
  | { type: 'http-request'; id: string; method: string; url: string; headers: Record<string, string>; body?: string; bodyEncoding?: 'base64' | 'utf8' }
  | { type: 'http-response'; id: string; status: number; headers: Record<string, string>; body?: string; bodyEncoding?: 'base64' | 'utf8'; error?: string }
  | { type: 'tunnel-open'; id: string; host: string; port: number }
  | { type: 'tunnel-ready'; id: string }
  | { type: 'tunnel-data'; id: string; data: string; encoding?: 'base64' | 'utf8' }
  | { type: 'tunnel-close'; id: string }
  | { type: 'tunnel-error'; id: string; error: string }
  | { type: 'ping' }
  | { type: 'pong' };

export const MEDIA_EXTENSIONS: Record<MediaKind, string[]> = {
  hls: ['.m3u8'],
  dash: ['.mpd'],
  video: ['.mp4', '.mkv', '.webm', '.avi', '.mov', '.m4v', '.ts', '.ogg', '.ogv'],
  audio: ['.mp3', '.m4a', '.aac', '.flac', '.wav', '.opus', '.oga', '.weba'],
  iframe: ['.html', '.htm']
};

export function normalizeUrl(input: string, searchEngine: SearchEngine = 'duckduckgo'): string {
  const raw = input.trim();
  if (!raw) return 'roost://home';
  if (raw.startsWith('roost://')) return raw;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) return raw;
  if (/^localhost(:\d+)?(\/|$)/i.test(raw) || /^127\.\d+\.\d+\.\d+(:\d+)?(\/|$)/.test(raw)) {
    return `http://${raw}`;
  }
  if (!/^[^\s/]+\.[a-zA-Z]{2,}(:\d+)?(\/|$)/.test(raw)) {
    const q = encodeURIComponent(raw);
    if (searchEngine === 'google') return `https://www.google.com/search?q=${q}`;
    if (searchEngine === 'bing') return `https://www.bing.com/search?q=${q}`;
    return `https://duckduckgo.com/?q=${q}`;
  }
  return `https://${raw}`;
}

export function isLocalHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local');
  } catch {
    return false;
  }
}

export function detectMediaKind(url: string, mime?: string): MediaKind | null {
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.m3u8') || mime?.includes('mpegurl')) return 'hls';
  if (clean.endsWith('.mpd') || mime?.includes('dash+xml')) return 'dash';
  if (mime?.startsWith('audio/') || MEDIA_EXTENSIONS.audio.some((e) => clean.endsWith(e))) return 'audio';
  if (mime?.startsWith('video/') || MEDIA_EXTENSIONS.video.some((e) => clean.endsWith(e))) return 'video';
  return null;
}

export function stripTrackingParams(url: string): string {
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|mc_cid|mc_eid|ref$)/i.test(key)) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return url;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'Ko', 'Mo', 'Go', 'To'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function uid(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
