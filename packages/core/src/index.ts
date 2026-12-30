/** Types et utilitaires partagés entre l'UI, le desktop, Android et le relais. */

export type PlatformKind = 'electron' | 'capacitor' | 'web';

export type TunnelMode = 'off' | 'http' | 'socks5' | 'relay' | 'wireguard';

export type SearchEngine = 'duckduckgo' | 'google' | 'bing';

export interface TunnelConfig {
  mode: TunnelMode;
  host: string;
  port: number;
  /** Identifiant pour le protocole de relais WebSocket (optionnel). */
  key?: string;
  /** Utiliser TLS pour le relais (wss://). */
  tls?: boolean;
  /** Contourner le proxy pour les hôtes locaux. */
  bypassLocal?: boolean;
  /** Configuration WireGuard au format .conf (mode wireguard). */
  wireguardConfig?: string;
}

export interface BrowserSettings {
  /** Autorise les ressources HTTP chargées depuis une page HTTPS. */
  allowMixedContent: boolean;
  /** Supprime les en-têtes Content-Security-Policy des réponses. */
  stripCsp: boolean;
  /** Injecte Access-Control-Allow-Origin: * pour les médias et API. */
  injectCors: boolean;
  /** Ignore les erreurs de certificat TLS. */
  ignoreCertificateErrors: boolean;
  /** Lecture automatique sans geste utilisateur. */
  autoplay: boolean;
  /** Empêche la mise en veille de l'écran et du CPU (lecture 24/7). */
  keepAwake: boolean;
  /** User-Agent personnalisé (vide = par défaut). */
  userAgent: string;
  /** Mode interface 10 pieds (Android TV / grand écran). */
  tvMode: boolean;
  /** Reconnexion automatique du lecteur en cas de coupure réseau. */
  autoReconnect: boolean;
  /** Blocage des publicités et trackers connus. */
  blockAds: boolean;
  /** Moteur utilisé quand la saisie n'est pas une adresse. */
  searchEngine: SearchEngine;
  /** Nombre maximal d'onglets simultanés. */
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
  blockAds: false,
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
  canGoBack: boolean;
  canGoForward: boolean;
  isMediaPlayer?: boolean;
  pinned?: boolean;
  /** Navigation privée : session éphémère, rien n'est conservé (historique, cookies, cache). */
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

/** Messages du protocole Roost Relay (WebSocket binaire/texte). */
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
  // Recherche web si la saisie ne ressemble pas à un domaine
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
