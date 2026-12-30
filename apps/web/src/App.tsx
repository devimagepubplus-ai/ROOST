import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  ArrowLeft,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  EyeOff,
  Folder,
  Globe,
  History,
  Home,
  Loader2,
  Lock,
  MapPin,
  MoreVertical,
  Music,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Shield,
  Smartphone,
  ShieldCheck,
  Star,
  Trash2,
  Tv,
  Unlock,
  Video,
  X,
  Zap
} from 'lucide-react';
import {
  DEFAULT_SETTINGS,
  detectMediaKind,
  formatBytes,
  normalizeUrl,
  stripTrackingParams,
  uid,
  type Bookmark as BookmarkType,
  type BrowserSettings,
  type DetectedStream,
  type DownloadItem,
  type HistoryEntry,
  type MediaKind,
  type RoostTab,
  type SearchEngine,
  type TunnelMode,
  type TunnelStatus
} from '@roost/core';
import MediaPlayer from './MediaPlayer';
import {
  applySettingsToNative,
  getElectronBridge,
  getNativePlugin,
  isNativePlatform,
  type ElectronBridge,
  type ViewBounds
} from './native';

const HOME_URL = 'roost://home';

function displayAddress(url: string): string {
  if (isInternal(url)) return '';
  try {
    const u = new URL(url);
    const path = u.pathname && u.pathname !== '/' ? u.pathname : '';
    return u.hostname.replace(/^www\./, '') + path;
  } catch {
    return url;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const SEARCH_HOSTS =
  /^(www\.)?(google\.[a-z.]+|duckduckgo\.com|bing\.com|ecosia\.org|search\.yahoo\.com|yandex\.[a-z]+)$/i;

function isSearchEngineUrl(url: string): boolean {
  try {
    return SEARCH_HOSTS.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

const AVATAR_COLORS = [
  '#e62117', '#0aa0ff', '#9146ff', '#2fbf71', '#f5a623',
  '#ef5350', '#19b7ea', '#8b5cf6', '#ff5500', '#0ea5a4'
];

function colorForHost(host: string): string {
  let h = 0;
  for (let i = 0; i < host.length; i++) {
    h = (h * 31 + host.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

/** Favicon du site (capture native) ou avatar-lettré coloré, façon VYPN. */
function SiteAvatar(props: {
  url: string;
  favicon?: string;
  size?: number;
  round?: boolean;
}) {
  const size = props.size ?? 44;
  const round = props.round ?? true;
  const [imgError, setImgError] = useState(false);
  const host = hostOf(props.url);
  const letter = (host.charAt(0) || '?').toUpperCase();
  const radius = round ? '50%' : '15px';
  if (props.favicon && !imgError) {
    return (
      <img
        className="site-avatar-img"
        src={props.favicon}
        alt=""
        style={{ width: size, height: size, borderRadius: radius }}
        onError={() => setImgError(true)}
      />
    );
  }
  return (
    <span
      className="site-avatar-letter"
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: colorForHost(host),
        fontSize: Math.max(12, Math.round(size * 0.42))
      }}
    >
      {letter}
    </span>
  );
}

interface HistoryGroup {
  label: string;
  entries: HistoryEntry[];
}

function groupHistory(entries: HistoryEntry[]): HistoryGroup[] {
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const weekAgo = startToday - 7 * 86400000;
  const groups: HistoryGroup[] = [];
  const push = (label: string, list: HistoryEntry[]) => {
    if (list.length > 0) groups.push({ label, entries: list });
  };
  push("AUJOURD'HUI", entries.filter((e) => e.visitedAt >= startToday));
  push(
    '7 DERNIERS JOURS',
    entries.filter((e) => e.visitedAt < startToday && e.visitedAt >= weekAgo)
  );
  push('PLUS ANCIEN', entries.filter((e) => e.visitedAt < weekAgo));
  return groups;
}

function formatHistoryTime(ts: number): string {
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) {
    return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
}

function frequentSites(
  history: HistoryEntry[],
  limit = 10
): Array<{ host: string; url: string; favicon?: string; count: number }> {
  const map = new Map<string, { host: string; url: string; favicon?: string; count: number }>();
  for (const e of history) {
    if (e.url.startsWith('roost://')) continue;
    if (isSearchEngineUrl(e.url)) continue;
    const host = hostOf(e.url);
    if (!host) continue;
    const cur = map.get(host);
    if (cur) {
      cur.count += 1;
      if (!cur.favicon && e.favicon) cur.favicon = e.favicon;
    } else {
      map.set(host, { host, url: e.url, favicon: e.favicon, count: 1 });
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

function streamKindIcon(kind: MediaKind) {
  switch (kind) {
    case 'audio':
      return <Music size={42} />;
    case 'iframe':
      return <Globe size={42} />;
    default:
      return <Play size={42} fill="currentColor" />;
  }
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* stockage plein ou indisponible */
  }
}

function jlog(msg: string): void {
  try {
    const key = 'roost.jlog';
    const raw = loadJson<Array<{ t: number; msg: string }>>(key, []);
    raw.push({ t: Date.now(), msg });
    while (raw.length > 80) raw.shift();
    saveJson(key, raw);
  } catch {
    /* ignore */
  }
}

function readJlog(): string {
  try {
    const arr = loadJson<Array<{ t: number; msg: string }>>('roost.jlog', []);
    return arr
      .map((e) => `${new Date(e.t).toLocaleTimeString('fr-FR')} ${e.msg}`)
      .join('\n');
  } catch {
    return '';
  }
}

function isInternal(url: string): boolean {
  return url.startsWith('roost://');
}

function isPlayerUrl(url: string): boolean {
  return url.startsWith('roost://player');
}

function playerParams(url: string): { stream: string; kind?: MediaKind; title?: string } {
  const qs = url.split('?')[1] ?? '';
  const p = new URLSearchParams(qs);
  return {
    stream: p.get('url') ?? '',
    kind: (p.get('kind') as MediaKind | null) ?? undefined,
    title: p.get('title') ?? undefined
  };
}

function loadInitialTabs(): RoostTab[] {
  const saved = loadJson<Array<Partial<RoostTab>>>('roost.tabs', []);
  const valid = (Array.isArray(saved) ? saved : [])
    .filter(
      (t) =>
        t &&
        typeof t.id === 'string' &&
        typeof t.url === 'string' &&
        (t.url as string).length > 0
    )
    .map((t) => ({
      id: t.id as string,
      url: t.url as string,
      title: typeof t.title === 'string' && t.title ? (t.title as string) : 'ROOST',
      loading: false,
      canGoBack: false,
      canGoForward: false
    }));
  return valid.length > 0 ? valid : [makeHomeTab()];
}

function makeHomeTab(): RoostTab {
  return {
    id: uid('tab'),
    url: HOME_URL,
    title: 'Accueil ROOST',
    loading: false,
    canGoBack: false,
    canGoForward: false
  };
}

type Panel = 'settings' | 'streams' | 'downloads' | 'history' | 'bookmarks' | 'tabs' | 'menu' | null;

export default function App() {
  const electronRef = useRef<ElectronBridge | null>(getElectronBridge());
  const nativeRef = useRef(getNativePlugin());
  const tabsRef = useRef<RoostTab[]>([]);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const [tabs, setTabs] = useState<RoostTab[]>(loadInitialTabs);
  const [activeTabId, setActiveTabId] = useState<string>(() =>
    loadJson<string>('roost.activeTabId', '')
  );
  const [addressDraft, setAddressDraft] = useState('');
  const [addressEditing, setAddressEditing] = useState(false);
  const [settings, setSettings] = useState<BrowserSettings>(() =>
    loadJson<BrowserSettings>('roost.settings', DEFAULT_SETTINGS)
  );
  const [bookmarks, setBookmarks] = useState<BookmarkType[]>(() =>
    loadJson<BookmarkType[]>('roost.bookmarks', [])
  );
  const [history, setHistory] = useState<HistoryEntry[]>(() =>
    loadJson<HistoryEntry[]>('roost.history', [])
  );
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [streams, setStreams] = useState<DetectedStream[]>(() =>
    loadJson<DetectedStream[]>('roost.streams.manual', [])
  );
  const [panel, setPanel] = useState<Panel>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [tunnelStatus, setTunnelStatus] = useState<TunnelStatus>({
    connected: false,
    mode: settings.tunnel.mode,
    detail: 'Tunnel désactivé'
  });
  const [iframeNonces, setIframeNonces] = useState<Record<string, number>>({});
  const [vpnOpen, setVpnOpen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const nativeFullscreenRef = useRef(false);
  const [updateInfo, setUpdateInfo] = useState<{ tag: string; url: string } | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState<string | null>(() => {
    try {
      return localStorage.getItem('roost.updateDismissed');
    } catch {
      return null;
    }
  });

  const handleUpdateDownload = () => {
    if (!updateInfo) return;
    const plugin = getNativePlugin();
    if (plugin) {
      void plugin
        .downloadUrl({ url: updateInfo.url })
        .catch(() => window.open(updateInfo.url, '_blank'));
      return;
    }
    window.open(updateInfo.url, '_blank');
  };
  const chromeTimerRef = useRef<number | null>(null);
  const overlayOpenRef = useRef(false);
  const chromeVisibleRef = useRef(true);
  const restoredRef = useRef(false);
  const tvAutoRef = useRef(false);
  const chromeEligibleRef = useRef(false);

  const lastSettingsJsonRef = useRef<string>('');
  const lastUrlByTabRef = useRef<Record<string, string>>(
    Object.fromEntries(tabs.map((t) => [t.id, t.url]))
  );
  const toastTimerRef = useRef<number | null>(null);

  chromeVisibleRef.current = chromeVisible;

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Barre de navigation éclipse pendant la lecture (façon VYPN) : elle
  // réapparaît au toucher de la page, puis se masque si rien n'est fait.
  const pokeChrome = useCallback((ms = 3000) => {
    setChromeVisible(true);
    if (chromeTimerRef.current) window.clearTimeout(chromeTimerRef.current);
    chromeTimerRef.current = window.setTimeout(() => {
      if (chromeEligibleRef.current) setChromeVisible(false);
    }, ms);
  }, []);

  const hideChromeSoon = useCallback((ms = 2500) => {
    if (chromeTimerRef.current) window.clearTimeout(chromeTimerRef.current);
    chromeTimerRef.current = window.setTimeout(() => {
      if (chromeEligibleRef.current) setChromeVisible(false);
    }, ms);
  }, []);

  /* ---------- Persistance locale ---------- */
  useEffect(() => saveJson('roost.settings', settings), [settings]);
  useEffect(() => saveJson('roost.bookmarks', bookmarks), [bookmarks]);
  useEffect(() => saveJson('roost.history', history), [history]);
  useEffect(() => {
    // Les onglets privés ne sont jamais persistés (rien ne doit rester).
    saveJson(
      'roost.tabs',
      tabs
        .filter((t) => !t.private)
        .map((t) => ({ id: t.id, url: t.url, title: t.title }))
    );
  }, [tabs]);
  useEffect(() => saveJson('roost.activeTabId', activeTabId), [activeTabId]);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  /* ---------- Zoom impossible dans l'interface (lecteur intégré inclus) ---------- */
  useEffect(() => {
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 1) e.preventDefault();
    };
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => document.removeEventListener('touchmove', onTouchMove);
  }, []);

  /* ---------- Mode TV : classe CSS globale ---------- */
  useEffect(() => {
    document.body.classList.toggle('tv-mode', settings.tvMode);
    return () => document.body.classList.remove('tv-mode');
  }, [settings.tvMode]);

  const chromeEligible =
    !!activeTab &&
    !isInternal(activeTab.url) &&
    (nativeFullscreen ||
      isPlayerUrl(activeTab.url) ||
      streams.some((s) => s.pageUrl === activeTab.url));

  useEffect(() => {
    chromeEligibleRef.current = chromeEligible;
    if (!chromeEligible) {
      if (chromeTimerRef.current) window.clearTimeout(chromeTimerRef.current);
      setChromeVisible(true);
    } else {
      hideChromeSoon(2500);
    }
  }, [chromeEligible, activeTab?.id, hideChromeSoon]);

  // En plein écran vidéo (fenêtre ou vue native), bouger la souris affiche
  // brièvement les contrôles, puis la barre se reclipse sans laisser de trace.
  useEffect(() => {
    if (!nativeFullscreen) return;
    const onMove = () => pokeChrome(2500);
    window.addEventListener('mousemove', onMove);
    return () => window.removeEventListener('mousemove', onMove);
  }, [nativeFullscreen, pokeChrome]);

  useEffect(() => {
    if (panel || vpnOpen || addressEditing) {
      if (chromeTimerRef.current) window.clearTimeout(chromeTimerRef.current);
      setChromeVisible(true);
    }
  }, [panel, vpnOpen, addressEditing]);

  /* ---------- Synchronisation avec le moteur natif ---------- */
  useEffect(() => {
    const json = JSON.stringify(settings);
    if (json === lastSettingsJsonRef.current) return;
    lastSettingsJsonRef.current = json;

    const apply = async () => {
      if (electronRef.current) {
        try {
          await electronRef.current.setSettings(settings);
        } catch {
          /* ignore */
        }
      } else if (nativeRef.current) {
        try {
          const status = await applySettingsToNative(settings);
          if (status) setTunnelStatus(status);
        } catch {
          /* ignore */
        }
      }
    };
    const t = window.setTimeout(() => void apply(), 250);
    return () => window.clearTimeout(t);
  }, [settings]);

  /* ---------- Chargement des réglages depuis Electron (source de vérité native) ---------- */
  useEffect(() => {
    (async () => {
      if (electronRef.current) {
        try {
          const s = await electronRef.current.getSettings();
          lastSettingsJsonRef.current = JSON.stringify(s);
          setSettings(s);
        } catch {
          /* ignore */
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- Boîte de réception des événements natifs ---------- */
  useEffect(() => {
    const cleanups: Array<() => void> = [];

    const handleTabUpdated = (updated: RoostTab) => {
      setTabs((prev) => {
        const exists = prev.some((t) => t.id === updated.id);
        if (!exists) return prev;
        return prev.map((t) =>
          t.id === updated.id ? { ...t, ...updated } : t
        );
      });
      const isPrivTab =
        updated.private === true ||
        tabsRef.current.find((t) => t.id === updated.id)?.private === true;
      const prevUrl = lastUrlByTabRef.current[updated.id];
      if (updated.url && !isInternal(updated.url) && prevUrl !== updated.url) {
        lastUrlByTabRef.current[updated.id] = updated.url;
        // Les pages de résultats de recherche sont des intermédiaires : on ne
        // garde que le lien direct du site atteint (une entrée par hôte).
        // Navigation privée : jamais d'entrée dans l'historique.
        if (!isPrivTab && !isSearchEngineUrl(updated.url)) {
          const host = hostOf(updated.url);
          setHistory((h) =>
            [
              {
                id: uid('hist'),
                title: updated.title || updated.url,
                url: updated.url,
                favicon: updated.favicon,
                visitedAt: Date.now()
              },
              ...h.filter((e) => hostOf(e.url) !== host)
            ].slice(0, 300)
          );
        }
      }
      if (!isPrivTab && updated.url && !isInternal(updated.url)) {
        // Favicon et vrai titre reçus après la navigation : compléter l'entrée
        // (le titre initial peut être l'URL brute).
        setHistory((h) => {
          let changed = false;
          const next = h.map((e) => {
            if (e.url !== updated.url) return e;
            const favicon =
              updated.favicon && !e.favicon ? updated.favicon : e.favicon;
            const title =
              updated.title && updated.title !== updated.url && e.title === e.url
                ? updated.title
                : e.title;
            if (favicon === e.favicon && title === e.title) return e;
            changed = true;
            return { ...e, favicon, title };
          });
          return changed ? next : h;
        });
      }
    };

    const handleStream = (s: DetectedStream) => {
      setStreams((prev) => {
        if (prev.some((x) => x.url === s.url)) return prev;
        return [s, ...prev].slice(0, 100);
      });
    };

    const handleDownload = (d: DownloadItem) => {
      setDownloads((prev) => {
        const idx = prev.findIndex((x) => x.id === d.id);
        if (idx === -1) return [d, ...prev].slice(0, 50);
        const copy = [...prev];
        copy[idx] = d;
        return copy;
      });
    };

    const handleTunnel = (s: TunnelStatus) => setTunnelStatus(s);
    const handleChromeTap = () => {
      if (chromeEligibleRef.current) pokeChrome(3000);
    };
    const handleFullscreenEnter = () => {
      nativeFullscreenRef.current = true;
      setNativeFullscreen(true);
      setChromeVisible(false);
    };
    const handleFullscreenExit = () => {
      nativeFullscreenRef.current = false;
      setNativeFullscreen(false);
      pokeChrome(3000);
    };

    if (electronRef.current) {
      const b = electronRef.current;
      cleanups.push(b.onTabUpdated(handleTabUpdated));
      cleanups.push(b.onStreamDetected(handleStream));
      cleanups.push(b.onDownloadUpdated(handleDownload));
      cleanups.push(b.onTunnelStatus(handleTunnel));
      cleanups.push(
        b.onOpenTabRequest((url) => {
          void openInTabRef.current(url);
        })
      );
      cleanups.push(b.onFullscreenEnter(handleFullscreenEnter));
      cleanups.push(b.onFullscreenExit(handleFullscreenExit));
    } else if (nativeRef.current) {
      const p = nativeRef.current;
      void p.addListener('tabUpdated', handleTabUpdated).then((h) =>
        cleanups.push(() => void h.remove())
      );
      void p.addListener('streamDetected', handleStream).then((h) =>
        cleanups.push(() => void h.remove())
      );
      void p.addListener('downloadUpdated', handleDownload).then((h) =>
        cleanups.push(() => void h.remove())
      );
      void p.addListener('tunnelStatus', handleTunnel).then((h) =>
        cleanups.push(() => void h.remove())
      );
      void p.addListener('chromeTap', handleChromeTap).then((h) =>
        cleanups.push(() => void h.remove())
      );
      void p.addListener('fullscreenEnter', handleFullscreenEnter).then((h) =>
        cleanups.push(() => void h.remove())
      );
      void p.addListener('fullscreenExit', handleFullscreenExit).then((h) =>
        cleanups.push(() => void h.remove())
      );
    }

    return () => cleanups.forEach((fn) => fn());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- Géométrie de la vue native ---------- */
  const getBounds = useCallback((): ViewBounds => {
    const el = contentRef.current;
    if (!el) return { x: 0, y: 0, width: 0, height: 0 };
    const r = el.getBoundingClientRect();
    // Barre affichée : la vue native commence juste sous elle (aucun espace
    // vide). Barre éclipsée : plein écran (aucune bande figée ne reste).
    const barH = chromeVisibleRef.current
      ? Math.round(
      (document.querySelector('.toolbar')?.getBoundingClientRect().height ?? 0) +
        (document.querySelector('.tabs-bar')?.getBoundingClientRect().height ?? 0)
      )
      : 0;
    return {
      x: Math.round(r.left),
      y: Math.round(r.top) + barH,
      width: Math.round(r.width),
      height: Math.max(0, Math.round(r.height) - barH)
    };
  }, []);

  const syncNativeView = useCallback(
    async (tab: RoostTab) => {
      if (overlayOpenRef.current) {
        // Un menu/panneau est ouvert : la vue native (au-dessus de l'interface)
        // doit rester masquée, sinon elle recouvre le panneau et le rend
        // inutilisable (cas du lecteur vidéo).
        if (nativeRef.current) {
          await nativeRef.current.hideTabs().catch(() => undefined);
        } else if (electronRef.current) {
          await electronRef
            .current.setBounds(tab.id, { x: 0, y: 0, width: 1, height: 1 })
            .catch(() => undefined);
        }
        return;
      }
      const bounds = getBounds();
      if (electronRef.current) {
        await electronRef.current.activateTab(tab.id, tab.url, bounds).catch(() => undefined);
      } else if (nativeRef.current) {
        if (isInternal(tab.url)) {
          await nativeRef.current.hideTabs().catch(() => undefined);
        } else {
          await nativeRef.current
            .showTab({ id: tab.id, ...bounds })
            .catch(() => undefined);
        }
      }
    },
    [getBounds]
  );

  useEffect(() => {
    if (activeTab) void syncNativeView(activeTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.id, activeTab?.url, syncNativeView]);

  useEffect(() => {
    overlayOpenRef.current = !!panel || vpnOpen;
    if (overlayOpenRef.current) {
      if (nativeRef.current) {
        void nativeRef.current.hideTabs().catch(() => undefined);
      } else if (electronRef.current && activeTab) {
        void electronRef.current
          .setBounds(activeTab.id, { x: 0, y: 0, width: 1, height: 1 })
          .catch(() => undefined);
      }
    } else if (activeTab && !isInternal(activeTab.url)) {
      void syncNativeView(activeTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel, vpnOpen]);

  useEffect(() => {
    const onResize = () => {
      if (overlayOpenRef.current) return;
      if (!activeTab || isInternal(activeTab.url)) return;
      const bounds = getBounds();
      if (electronRef.current) {
        void electronRef.current.setBounds(activeTab.id, bounds).catch(() => undefined);
      } else if (nativeRef.current) {
        void nativeRef.current.showTab({ id: activeTab.id, ...bounds }).catch(() => undefined);
      }
    };
    window.addEventListener('resize', onResize);
    const el = contentRef.current;
    const ro = el ? new ResizeObserver(onResize) : null;
    ro?.observe(el!);
    return () => {
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.id, activeTab?.url]);

  useEffect(() => {
    if (overlayOpenRef.current) return;
    if (activeTab && !isInternal(activeTab.url)) void syncNativeView(activeTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chromeVisible]);

  /* ---------- Vérification discrète des mises à jour (1×/24 h) ---------- */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const now = Date.now();
        let last = 0;
        try {
          last = Number(localStorage.getItem('roost.lastUpdateCheck') || 0);
        } catch {
          last = 0;
        }
        if (now - last < 24 * 3600 * 1000) return;
        try {
          localStorage.setItem('roost.lastUpdateCheck', String(now));
        } catch {
          // ignore
        }
        const android = isNativePlatform();
        const electron = !!getElectronBridge();
        if (!android && !electron) return;
        const prefix = android ? 'android-test-' : 'desktop-test-';
        const fallbackBuild = android ? 20 : 12;
        const envBuild = Number((import.meta as any).env?.VITE_ROOST_BUILD);
        const current = envBuild > 0 ? envBuild : fallbackBuild;
        const res = await fetch(
          'https://api.github.com/repos/devimagepubplus-ai/ROOST/releases?per_page=30',
          { headers: { Accept: 'application/vnd.github+json' } }
        );
        if (!res.ok) return;
        const releases = (await res.json()) as Array<{
          tag_name?: string;
          html_url?: string;
          assets?: Array<{ name: string; browser_download_url: string }>;
        }>;
        const rel = releases.find(
          (r) => typeof r.tag_name === 'string' && r.tag_name.startsWith(prefix)
        );
        if (!rel?.tag_name) return;
        const latest = parseInt(rel.tag_name.slice(prefix.length), 10);
        if (!latest || latest <= current) return;
        let dismissed: string | null = null;
        try {
          dismissed = localStorage.getItem('roost.updateDismissed');
        } catch {
          dismissed = null;
        }
        if (dismissed === rel.tag_name) return;
        const exts = android
          ? ['.apk']
          : /win/i.test(navigator.platform)
            ? ['.exe']
            : /mac/i.test(navigator.platform)
              ? ['.dmg']
              : ['.appimage', '.deb'];
        const asset = (rel.assets || []).find((a) =>
          exts.some((e) => a.name.toLowerCase().endsWith(e))
        );
        const url = asset?.browser_download_url || rel.html_url;
        if (url && !cancelled) setUpdateInfo({ tag: rel.tag_name, url });
      } catch {
        // Réseau indisponible ou dépôt privé : on n'insiste pas.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---------- Restauration de la session précédente ---------- */
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    void (async () => {
      for (const t of tabs) {
        if (isInternal(t.url)) continue;
        if (electronRef.current) {
          await electronRef.current.createTab(t.id, t.url).catch(() => undefined);
        } else if (nativeRef.current) {
          await nativeRef.current
            .createTab({ id: t.id, url: t.url, ...getBounds() })
            .catch(() => null);
        }
      }
      const at = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
      if (at) {
        if (at.id !== activeTabId) setActiveTabId(at.id);
        await syncNativeView(at);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- Navigation ---------- */
  const openInTab = useCallback(
    async (rawUrl: string, activate = true, isPrivate = false): Promise<string> => {
      const url = normalizeUrl(rawUrl, settings.searchEngine);
      jlog(`openInTab ${url}${isPrivate ? ' (privé)' : ''}`);
      const tab: RoostTab = {
        id: uid('tab'),
        url,
        title:
          isPrivate && isInternal(url)
            ? 'Navigation privée'
            : isInternal(url)
              ? 'ROOST'
              : url,
        loading: !isInternal(url),
        canGoBack: false,
        canGoForward: false,
        ...(isPrivate ? { private: true } : {})
      };
      setTabs((prev) => {
        const next = [...prev, tab];
        return next.length > settings.maxTabs ? next.slice(next.length - settings.maxTabs) : next;
      });
      if (activate) setActiveTabId(tab.id);

      if (!isInternal(url)) {
        if (electronRef.current) {
          await electronRef.current
            .createTab(tab.id, url, isPrivate)
            .catch(() => undefined);
        } else if (nativeRef.current) {
          const res = await nativeRef.current
            .createTab({ id: tab.id, url, private: isPrivate, ...getBounds() })
            .catch(() => null);
          jlog(`createTab natif ok=${res?.ok}`);
          if (res && res.ok === false) {
            showToast(
              "Impossible d'ouvrir la page : moteur WebView indisponible sur cet appareil ?"
            );
          }
        }
      } else if (isPrivate && electronRef.current) {
        // Onglet privé démarrant sur l'accueil interne : signaler le mode
        // privé au processus principal pour que la première vraie navigation
        // utilise la session éphémère.
        await electronRef.current.createTab(tab.id, url, true).catch(() => undefined);
      }
      return tab.id;
    },
    [settings.maxTabs, settings.searchEngine, getBounds]
  );
  const openInTabRef = useRef(openInTab);
  openInTabRef.current = openInTab;

  const navigateActive = useCallback(
    async (raw: string) => {
      const url = normalizeUrl(raw, settings.searchEngine);
      jlog(`navigateActive ${url}`);
      if (!activeTab) {
        await openInTab(url);
        return;
      }
      if (isInternal(activeTab.url)) {
        // Départ depuis l'accueil : un onglet privé reste privé.
        await openInTab(url, true, activeTab.private === true);
        return;
      }
      setTabs((prev) =>
        prev.map((t) => (t.id === activeTab.id ? { ...t, url, loading: true } : t))
      );
      setIframeNonces((prev) => ({ ...prev, [activeTab.id]: (prev[activeTab.id] ?? 0) + 1 }));
      if (electronRef.current) {
        await electronRef.current.navigate(activeTab.id, url).catch(() => undefined);
      } else if (nativeRef.current) {
        await nativeRef.current.navigateTab({ id: activeTab.id, url }).catch(() => undefined);
      }
    },
    [activeTab, openInTab, settings.searchEngine]
  );

  const closeTab = useCallback(
    async (id: string) => {
      setTabs((prev) => {
        if (prev.length <= 1) {
          const home = makeHomeTab();
          setActiveTabId(home.id);
          return [home];
        }
        const idx = prev.findIndex((t) => t.id === id);
        const next = prev.filter((t) => t.id !== id);
        if (id === activeTabId) {
          const replacement = next[Math.min(idx, next.length - 1)];
          setActiveTabId(replacement.id);
        }
        return next;
      });
      if (electronRef.current) {
        await electronRef.current.closeTab(id).catch(() => undefined);
      } else if (nativeRef.current) {
        await nativeRef.current.closeTab({ id }).catch(() => undefined);
      }
    },
    [activeTabId]
  );

  const reloadActive = useCallback(() => {
    if (!activeTab) return;
    if (isInternal(activeTab.url)) return;
    setIframeNonces((prev) => ({ ...prev, [activeTab.id]: (prev[activeTab.id] ?? 0) + 1 }));
    if (electronRef.current) void electronRef.current.reload(activeTab.id).catch(() => undefined);
    else if (nativeRef.current)
      void nativeRef.current.tabReload({ id: activeTab.id }).catch(() => undefined);
  }, [activeTab]);

  // Un changement de réglage (contenu mixte, CSP, CORS, certificats) ne
  // s'applique pas à une page déjà chargée : on recharge l'onglet actif
  // automatiquement au lieu d'exiger de quitter et re-sélectionner le contenu.
  const liveSettingsKeyRef = useRef(
    `${settings.allowMixedContent}|${settings.stripCsp}|${settings.injectCors}|${settings.ignoreCertificateErrors}`
  );
  useEffect(() => {
    const key = `${settings.allowMixedContent}|${settings.stripCsp}|${settings.injectCors}|${settings.ignoreCertificateErrors}`;
    if (liveSettingsKeyRef.current !== key) {
      liveSettingsKeyRef.current = key;
      reloadActive();
    }
  }, [
    settings.allowMixedContent,
    settings.stripCsp,
    settings.injectCors,
    settings.ignoreCertificateErrors,
    reloadActive
  ]);

  const goBack = useCallback(() => {
    if (!activeTab) return;
    if (electronRef.current) void electronRef.current.goBack(activeTab.id).catch(() => undefined);
    else if (nativeRef.current) void nativeRef.current.tabBack({ id: activeTab.id }).catch(() => undefined);
  }, [activeTab]);

  const goForward = useCallback(() => {
    if (!activeTab) return;
    if (electronRef.current) void electronRef.current.goForward(activeTab.id).catch(() => undefined);
    else if (nativeRef.current) void nativeRef.current.tabForward({ id: activeTab.id }).catch(() => undefined);
  }, [activeTab]);

  const openStreamInPlayer = useCallback(
    async (s: DetectedStream) => {
      const params = new URLSearchParams({
        url: s.url,
        kind: s.kind,
        title: s.title ?? s.pageUrl ?? 'Flux'
      });
      await openInTab(`roost://player?${params.toString()}`);
      setPanel(null);
    },
    [openInTab]
  );

  /* ---------- Barre d'adresse synchronisée ---------- */
  useEffect(() => {
    if (!addressEditing && activeTab) {
      setAddressDraft(activeTab.url === HOME_URL ? '' : displayAddress(activeTab.url));
    }
  }, [activeTab?.url, activeTab?.id, addressEditing]);

  const isBookmarked = activeTab
    ? bookmarks.some((b) => b.url === activeTab.url)
    : false;

  const toggleBookmark = () => {
    if (!activeTab || isInternal(activeTab.url)) return;
    if (isBookmarked) {
      setBookmarks((prev) => prev.filter((b) => b.url !== activeTab.url));
      showToast('Favori retiré.');
    } else {
      setBookmarks((prev) => [
        {
          id: uid('bm'),
          title: activeTab.title || activeTab.url,
          url: activeTab.url,
          createdAt: Date.now(),
          favicon: activeTab.favicon
        },
        ...prev
      ]);
      showToast('Page ajoutée aux favoris.');
    }
  };

  const updateSettings = useCallback((partial: Partial<BrowserSettings>) => {
    setSettings((prev) => ({
      ...prev,
      ...partial,
      tunnel: partial.tunnel ? { ...prev.tunnel, ...partial.tunnel } : prev.tunnel
    }));
  }, []);

  const togglePrivateVpn = useCallback(() => {
    if (tunnelStatus.connected) {
      updateSettings({
        tunnel: { mode: 'off', host: settings.tunnel.host, port: settings.tunnel.port }
      });
      return;
    }
    const cfg = settings.tunnel.wireguardConfig?.trim();
    if (cfg) {
      updateSettings({
        tunnel: {
          mode: 'wireguard',
          host: settings.tunnel.host,
          port: settings.tunnel.port,
          wireguardConfig: cfg
        }
      });
      return;
    }
    setVpnOpen(false);
    setPanel('settings');
    showToast('Importez votre configuration WireGuard dans les réglages.');
  }, [
    tunnelStatus.connected,
    settings.tunnel.wireguardConfig,
    settings.tunnel.host,
    settings.tunnel.port,
    updateSettings
  ]);

  useEffect(() => {
    if (tvAutoRef.current) return;
    tvAutoRef.current = true;
    const ua = navigator.userAgent || '';
    const isTv = /\bTV\b|SmartTV|Android TV|BRAVIA|HbbTV|NetCast|Viera/i.test(ua);
    if (isTv && !settings.tvMode) updateSettings({ tvMode: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- Raccourcis clavier + navigation TV ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const inInput =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') {
        e.preventDefault();
        void openInTab(HOME_URL);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        if (activeTab) void closeTab(activeTab.id);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        addressRef.current?.focus();
        addressRef.current?.select();
      } else if (e.ctrlKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        reloadActive();
      } else if (!inInput && activeTab && isPlayerUrl(activeTab.url)) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const v = document.querySelector<HTMLVideoElement>('.player-wrap video');
          if (v && Number.isFinite(v.duration)) {
            v.currentTime = Math.min(
              Math.max(0, v.currentTime + (e.key === 'ArrowLeft' ? -10 : 10)),
              v.duration
            );
            e.preventDefault();
          }
        }
      }

      // Navigation spatiale (mode TV / pavé directionnel)
      if (
        settings.tvMode &&
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) &&
        !inInput
      ) {
        e.preventDefault();
        moveTvFocus(e.key);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTab, closeTab, openInTab, reloadActive, settings.tvMode]);

  const moveTvFocus = (keyName: string) => {
    const els = Array.from(
      document.querySelectorAll<HTMLElement>('[data-tv-focus]')
    ).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    if (els.length === 0) return;

    const current =
      document.querySelector<HTMLElement>('[data-tv-focus].tv-focused') ??
      (document.activeElement as HTMLElement | null);
    const currentEl =
      current && els.includes(current) ? current : undefined;

    if (!currentEl) {
      focusTv(els[0]);
      return;
    }
    const cr = currentEl.getBoundingClientRect();
    const cx = cr.left + cr.width / 2;
    const cy = cr.top + cr.height / 2;

    let best: HTMLElement | undefined;
    let bestScore = Infinity;
    for (const el of els) {
      if (el === currentEl) continue;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const dx = x - cx;
      const dy = y - cy;
      let primary: number;
      let secondary: number;
      if (keyName === 'ArrowRight') {
        if (dx <= 4) continue;
        primary = dx;
        secondary = Math.abs(dy);
      } else if (keyName === 'ArrowLeft') {
        if (dx >= -4) continue;
        primary = -dx;
        secondary = Math.abs(dy);
      } else if (keyName === 'ArrowDown') {
        if (dy <= 4) continue;
        primary = dy;
        secondary = Math.abs(dx);
      } else {
        if (dy >= -4) continue;
        primary = -dy;
        secondary = Math.abs(dx);
      }
      const score = primary + secondary * 2.4;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
    if (best) focusTv(best);
  };

  const focusTv = (el: HTMLElement) => {
    document.querySelectorAll('[data-tv-focus].tv-focused').forEach((n) =>
      n.classList.remove('tv-focused')
    );
    el.classList.add('tv-focused');
    el.focus({ preventScroll: false });
  };

  /* ---------- Rendu du contenu ---------- */
  const renderContent = () => {
    if (!activeTab) return <div className="native-placeholder">Chargement…</div>;
    const url = activeTab.url;

    if (url === HOME_URL) {
      return (
        <HomePage
          onOpen={(u) => void openInTab(u)}
          onShowHistory={() => setPanel('history')}
          history={history}
          bookmarks={bookmarks}
        />
      );
    }

    if (isPlayerUrl(url)) {
      const { stream, kind, title } = playerParams(url);
      if (!stream) {
        return (
          <div className="native-placeholder">
            Aucun flux à lire. Ouvrez un lien vidéo depuis la page d'accueil.
          </div>
        );
      }
      return (
        <MediaPlayer
          url={stream}
          kind={kind}
          title={title}
          autoplay={settings.autoplay}
          keepAwake={settings.keepAwake}
          autoReconnect={settings.autoReconnect}
          onBack={() => void closeTab(activeTab.id)}
        />
      );
    }

    if (electronRef.current || nativeRef.current) {
      return (
        <div className="native-placeholder">
          <Loader2 className="spin" size={28} />
        </div>
      );
    }

    // Repli navigateur web classique : iframe (limitée par X-Frame-Options de certains sites)
    return (
      <>
        <iframe
          key={`${activeTab.id}::${iframeNonces[activeTab.id] ?? 0}`}
          className="content-frame"
          src={url}
          title={activeTab.title || url}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-presentation"
          allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
          referrerPolicy="no-referrer-when-downgrade"
          onLoad={() => {
            setTabs((prev) =>
              prev.map((t) => (t.id === activeTab.id ? { ...t, loading: false } : t))
            );
          }}
        />
        <div className="web-fallback-note">
          Version web de démonstration : certains sites refusent l'intégration dans une iframe.
          Les applications Desktop et Android chargent les pages en vraie vue native, sans cette limite.
        </div>
      </>
    );
  };

  const isSecure = activeTab?.url.startsWith('https://');
  const activeDownloads = downloads.filter((d) => d.state === 'progressing').length;

  return (
    <div className={`app ${chromeVisible ? '' : 'chrome-hidden-app'}`}>
      {/* Barre d'onglets */}
      <div className="tabs-bar">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className={`tab ${tab.id === activeTab?.id ? 'active' : ''}`}
            data-tv-focus
            onClick={() => setActiveTabId(tab.id)}
            title={tab.title || tab.url}
          >
            {tab.loading ? (
              <Loader2 size={15} className="tab-spinner" />
            ) : tab.favicon ? (
              <img className="favicon" src={tab.favicon} alt="" />
            ) : isInternal(tab.url) ? (
              <Home size={15} />
            ) : (
              <Globe size={15} />
            )}
            <span className="tab-title">{tab.title || tab.url}</span>
            {tab.private && (
              <EyeOff
                size={13}
                className="tab-private-badge"
                aria-label="Navigation privée"
              />
            )}
            <span
              className="tab-close"
              role="button"
              aria-label="Fermer l'onglet"
              onClick={(e) => {
                e.stopPropagation();
                void closeTab(tab.id);
              }}
            >
              <X size={14} />
            </span>
          </div>
        ))}
        <button
          className="new-tab-btn"
          data-tv-focus
          onClick={() => void openInTab(HOME_URL)}
          title="Nouvel onglet (Ctrl+T)"
          aria-label="Nouvel onglet"
        >
          <Plus size={19} />
        </button>
      </div>

      {/* Barre d'adresse */}
      <div className="toolbar">
        {updateInfo && updateDismissed !== updateInfo.tag && (
          <div className="update-banner" role="status">
            <Download size={16} className="update-banner-icon" />
            <span className="update-banner-text">
              Nouvelle version de ROOST disponible ({updateInfo.tag})
            </span>
            <button type="button" className="update-btn" onClick={handleUpdateDownload}>
              Mettre à jour
            </button>
            <button
              type="button"
              className="update-later"
              onClick={() => {
                setUpdateDismissed(updateInfo.tag);
                try {
                  localStorage.setItem('roost.updateDismissed', updateInfo.tag);
                } catch {
                  // ignore
                }
                setUpdateInfo(null);
              }}
            >
              Plus tard
            </button>
          </div>
        )}
        <button
          className="icon-btn tool-desktop"
          data-tv-focus
          onClick={goBack}
          disabled={!activeTab?.canGoBack}
          title="Retour"
          aria-label="Retour"
        >
          <ChevronLeft size={21} />
        </button>
        <button
          className="icon-btn tool-desktop"
          data-tv-focus
          onClick={goForward}
          disabled={!activeTab?.canGoForward}
          title="Suivant"
          aria-label="Suivant"
        >
          <ChevronRight size={21} />
        </button>
        <button
          className="icon-btn tool-desktop"
          data-tv-focus
          onClick={reloadActive}
          title="Rafraîchir"
          aria-label="Rafraîchir"
        >
          {activeTab?.loading ? <X size={19} /> : <RefreshCw size={18} />}
        </button>

        <button
          className="icon-btn"
          data-tv-focus
          onClick={() => void openInTab(HOME_URL)}
          title="Accueil ROOST"
          aria-label="Accueil"
        >
          <Home size={20} />
        </button>

        <form
          className="address-wrap"
          onSubmit={(e) => {
            e.preventDefault();
            setAddressEditing(false);
            void navigateActive(addressDraft);
          }}
        >
          <span className="lock-icon">
            {isSecure ? <Lock size={15} /> : <Unlock size={15} />}
          </span>
          <input
            ref={addressRef}
            className="address-input"
            value={addressDraft}
            placeholder="Rechercher ou saisir l'URL"
            onChange={(e) => {
              setAddressDraft(e.target.value);
              setAddressEditing(true);
            }}
            onFocus={(e) => {
              setAddressEditing(true);
              if (activeTab && !isInternal(activeTab.url)) {
                setAddressDraft(activeTab.url);
              }
              requestAnimationFrame(() => e.currentTarget.select());
            }}
            onBlur={() => setAddressEditing(false)}
            aria-label="Barre d'adresse"
          />
          {addressDraft && !isInternal(addressDraft) && (
            <button
              type="button"
              className="icon-btn hide-mobile"
              style={{ width: 30, height: 30 }}
              onClick={toggleBookmark}
              title={isBookmarked ? 'Retirer des signets' : 'Ajouter aux signets'}
              aria-label="Signet"
            >
              <Star size={17} fill={isBookmarked ? 'currentColor' : 'none'} />
            </button>
          )}
        </form>

        <button
          className="icon-btn tabs-count-btn"
          data-tv-focus
          onClick={() => setPanel('tabs')}
          title="Onglets ouverts"
          aria-label="Afficher les onglets ouverts"
        >
          <span className="tabs-count-badge">{tabs.length}</span>
        </button>

        <button
          className="icon-btn"
          data-tv-focus
          onClick={() => void openInTab(HOME_URL)}
          title="Nouvel onglet"
          aria-label="Nouvel onglet"
        >
          <Plus size={21} />
        </button>

        <button
          className={`icon-btn vpn-btn ${tunnelStatus.connected ? 'on' : ''}`}
          data-tv-focus
          onClick={() => setVpnOpen((v) => !v)}
          title="VPN privé"
          aria-label="VPN privé"
        >
          {tunnelStatus.connected ? <ShieldCheck size={20} /> : <Shield size={20} />}
        </button>

        <button
          className="icon-btn"
          data-tv-focus
          onClick={() => setPanel('menu')}
          title="Menu"
          aria-label="Menu"
        >
          <MoreVertical size={21} />
        </button>
      </div>

      {activeTab?.loading && <div className="loading-bar" />}

      {vpnOpen && (
        <VpnPopover
          tunnel={settings.tunnel}
          status={tunnelStatus}
          onToggle={togglePrivateVpn}
          onOpenSettings={() => {
            setVpnOpen(false);
            setPanel('settings');
          }}
          onClose={() => setVpnOpen(false)}
        />
      )}

      {/* Contenu */}
      <div
        className="content-area"
        ref={contentRef}
        onPointerDown={() => {
          if (chromeEligibleRef.current) pokeChrome(3000);
        }}
      >
        {renderContent()}
      </div>

      {settings.tvMode && (
        <div className="tv-hint-bar">
          <span>
            <kbd>↑↓←→</kbd> Naviguer
          </span>
          <span>
            <kbd>OK / Entrée</kbd> Valider
          </span>
          <span>
            <kbd>Retour</kbd> Page précédente
          </span>
          <span>
            <kbd>Lecture</kbd> Play / Pause
          </span>
        </div>
      )}

      {/* Panneaux */}
      {panel === 'menu' && (
        <MenuSheet
          canGoBack={!!activeTab?.canGoBack}
          canGoForward={!!activeTab?.canGoForward}
          isBookmarked={isBookmarked}
          streamCount={streams.filter((x) => x.pageUrl === activeTab?.url).length}
          downloadCount={activeDownloads}
          onBack={() => {
            goBack();
            setPanel(null);
          }}
          onForward={() => {
            goForward();
            setPanel(null);
          }}
          onReload={() => {
            reloadActive();
            setPanel(null);
          }}
          onToggleBookmark={() => {
            toggleBookmark();
            setPanel(null);
          }}
          onNewTab={() => {
            void openInTab(HOME_URL);
            setPanel(null);
          }}
          onBookmarks={() => setPanel('bookmarks')}
          onHistory={() => setPanel('history')}
          onDownloads={() => setPanel('downloads')}
          onStreams={() => setPanel('streams')}
          onSettings={() => setPanel('settings')}
          onClose={() => setPanel(null)}
        />
      )}
      {panel && panel !== 'menu' && (
        <>
          <div className="drawer-backdrop" onClick={() => {
            setPanel(null);
            setVpnOpen(false);
          }} />
          <aside className="drawer" role="dialog" aria-label={panel}>
            {panel === 'tabs' && (
              <TabsPanel
                tabs={tabs}
                activeTabId={activeTab?.id ?? ''}
                onActivate={(id) => {
                  setActiveTabId(id);
                  setPanel(null);
                }}
                onCloseTab={(id) => void closeTab(id)}
                onNewTab={() => {
                  void openInTab(HOME_URL);
                  setPanel(null);
                }}
                onNewPrivateTab={() => {
                  void openInTab(HOME_URL, true, true);
                  setPanel(null);
                }}
                onMenu={() => setPanel('menu')}
                onClose={() => setPanel(null)}
              />
            )}
            {panel === 'settings' && (
              <SettingsPanel
                settings={settings}
                onChange={updateSettings}
                tunnelStatus={tunnelStatus}
                onClose={() => setPanel(null)}
              />
            )}
            {panel === 'streams' && (
              <StreamsPanel
                streams={streams}
                onPlay={(s) => void openStreamInPlayer(s)}
                onClear={() => {
                  setStreams([]);
                  saveJson('roost.streams.manual', []);
                }}
                onClose={() => setPanel(null)}
              />
            )}
            {panel === 'downloads' && (
              <DownloadsPanel downloads={downloads} onClose={() => setPanel(null)} />
            )}
            {panel === 'bookmarks' && (
              <BookmarksPanel
                bookmarks={bookmarks}
                onOpen={(u) => {
                  void openInTab(u);
                  setPanel(null);
                }}
                onRemoveBookmark={(id) =>
                  setBookmarks((prev) => prev.filter((b) => b.id !== id))
                }
                onClose={() => setPanel(null)}
              />
            )}
            {panel === 'history' && (
              <HistoryPanel
                history={history}
                onOpen={(u) => {
                  void openInTab(u);
                  setPanel(null);
                }}
                onClearHistory={() => setHistory([])}
                onClose={() => setPanel(null)}
              />
            )}
          </aside>
        </>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/* ================= Page d'accueil ================= */

function HomePage(props: {
  onOpen: (url: string) => void;
  onShowHistory: () => void;
  history: HistoryEntry[];
  bookmarks: BookmarkType[];
}) {
  // Rien n'a jamais été entré : juste le wordmark centré, comme la capture.
  if (props.history.length === 0 && props.bookmarks.length === 0) {
    return (
      <div className="home-empty">
        <span>ROOST</span>
      </div>
    );
  }

  // Raccourcis automatiques : signets épinglés, puis sites fréquents visités.
  const bookmarkUrls = new Set(props.bookmarks.map((b) => b.url));
  const tiles: Array<{ key: string; url: string; favicon?: string; label: string }> = [
    ...props.bookmarks.map((b) => ({
      key: b.id,
      url: b.url,
      favicon: b.favicon,
      label: hostOf(b.url)
    })),
    ...frequentSites(props.history, 10)
      .filter((f) => !bookmarkUrls.has(f.url))
      .map((f) => ({ key: `freq-${f.host}`, url: f.url, favicon: f.favicon, label: f.host }))
  ].slice(0, 10);

  // Visites récentes : 6 entrées au total, groupes conservés.
  let remaining = 6;
  const recentGroups = groupHistory(props.history)
    .map((g) => {
      const entries = g.entries.slice(0, remaining);
      remaining -= entries.length;
      return { ...g, entries };
    })
    .filter((g) => g.entries.length > 0);

  return (
    <div className="home-page">
      <div className="home-section" style={{ marginTop: 0 }}>
        <div className="home-toprow">
          <span className="section-label">RACCOURCIS</span>
          <span className="wordmark">ROOST</span>
        </div>
        <div className="dash-grid">
          {tiles.map((t) => (
            <div key={t.key} className="dash-item">
              <button
                className="dash-tile"
                data-tv-focus
                onClick={() => props.onOpen(t.url)}
                title={t.url}
              >
                <SiteAvatar url={t.url} favicon={t.favicon} size={44} round={false} />
              </button>
              <span className="dash-label">{t.label}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="home-section">
        <div className="home-section-head">VISITÉS RÉCEMMENT</div>
        <div className="list-panel recent-card">
          {recentGroups.map((g) => (
            <div key={g.label}>
              <div className="recent-group-title">{g.label}</div>
              {g.entries.map((h) => (
                <button
                  key={h.id}
                  className="list-row"
                  data-tv-focus
                  onClick={() => props.onOpen(h.url)}
                >
                  <SiteAvatar url={h.url} favicon={h.favicon} size={52} round={false} />
                  <span className="row-main">
                    <span className="row-title">{h.title && h.title !== h.url ? h.title : hostOf(h.url)}</span>
                    <br />
                    <span className="row-sub">{hostOf(h.url)}</span>
                  </span>
                  <span className="row-sub time">{formatHistoryTime(h.visitedAt)}</span>
                </button>
              ))}
            </div>
          ))}
          <button className="recent-more" data-tv-focus onClick={props.onShowHistory}>
            <span>Afficher tout l'historique</span>
            <ChevronRight size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}

/* ================= Panneaux ================= */

function Toggle({
  on,
  onToggle,
  label
}: {
  on: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <button
      className={`toggle ${on ? 'on' : ''}`}
      onClick={onToggle}
      data-tv-focus
      aria-label={label}
      aria-pressed={on}
    />
  );
}

/** Libellé de la version installée (pour le panneau Diagnostic). */
function roostBuildLabel(): string {
  const envBuild = Number((import.meta as any).env?.VITE_ROOST_BUILD);
  if (getElectronBridge()) {
    return envBuild > 0 ? `desktop-test-${envBuild}` : 'desktop (build intégré)';
  }
  if (isNativePlatform()) {
    return envBuild > 0 ? `android-test-${envBuild}` : 'android (build intégré)';
  }
  return 'version web';
}

interface SettingRowProps {
  title: string;
  desc?: string;
  on: boolean;
  onToggle: () => void;
}

function SettingRow({ title, desc, on, onToggle }: SettingRowProps) {
  return (
    <div className="setting-row">
      <div className="setting-text">
        <div className="setting-title">{title}</div>
        {desc && <div className="setting-desc">{desc}</div>}
      </div>
      <Toggle on={on} onToggle={onToggle} label={title} />
    </div>
  );
}

function PanelHeader(props: { title: string; onBack: () => void; onMenu?: () => void }) {
  return (
    <div className="drawer-header page-header">
      <button
        className="round-back-btn"
        onClick={props.onBack}
        data-tv-focus
        aria-label="Retour"
      >
        <ArrowLeft size={20} />
      </button>
      <h2>{props.title}</h2>
      {props.onMenu ? (
        <button className="icon-btn" onClick={props.onMenu} data-tv-focus aria-label="Menu">
          <MoreVertical size={20} />
        </button>
      ) : (
        <span style={{ width: 38, flexShrink: 0 }} />
      )}
    </div>
  );
}

const TUNNEL_MODES: Array<{ mode: TunnelMode; label: string; desc: string }> = [
  { mode: 'off', label: 'Désactivé', desc: 'Connexion directe.' },
  { mode: 'wireguard', label: 'VPN privé WireGuard', desc: "Votre serveur, votre configuration .conf." },
  { mode: 'http', label: 'Proxy HTTP', desc: 'Proxy HTTP / HTTPS.' },
  { mode: 'socks5', label: 'SOCKS5', desc: 'Proxy SOCKS5.' },
  { mode: 'relay', label: 'Relais ROOST', desc: 'Relais auto-hébergé.' }
];

function SettingsPanel(props: {
  settings: BrowserSettings;
  onChange: (p: Partial<BrowserSettings>) => void;
  tunnelStatus: TunnelStatus;
  onClose: () => void;
}) {
  const { settings, onChange } = props;
  const t = settings.tunnel;
  const [diagText, setDiagText] = useState<string | null>(null);

  const loadDiagnostic = async () => {
    let nativeLog = '';
    try {
      const p = getNativePlugin();
      if (p) {
        const res = await p.getDiagnosticLog();
        nativeLog = res.log || '';
      }
    } catch {
      /* ignore */
    }
    jlog('journal de diagnostic généré depuis les réglages');
    setDiagText(
      `=== Journal application ===\n${readJlog() || '(vide)'}\n\n=== Journal natif Android ===\n${nativeLog || '(aucun — non Android ou plugin indisponible)'}`
    );
  };

  return (
    <>
      <PanelHeader title="Paramètres" onBack={props.onClose} />
      <div className="drawer-body settings-page">
        <div className="setting-group">
          <h3>Général</h3>
          <div className="setting-row">
            <div className="setting-text">
              <div className="setting-title">Moteur de recherche</div>
            </div>
            <select
              className="setting-select"
              value={settings.searchEngine ?? 'duckduckgo'}
              onChange={(e) => onChange({ searchEngine: e.target.value as SearchEngine })}
              data-tv-focus
              aria-label="Moteur de recherche"
            >
              <option value="duckduckgo">DuckDuckGo</option>
              <option value="google">Google</option>
              <option value="bing">Bing</option>
            </select>
          </div>
          <SettingRow
            title="Mode TV"
            desc="Interface adaptée aux télécommandes (Android TV)."
            on={settings.tvMode}
            onToggle={() => onChange({ tvMode: !settings.tvMode })}
          />
        </div>

        <div className="setting-group">
          <h3>Lecture</h3>
          <SettingRow
            title="Lecture automatique"
            desc="Lire les médias dès l'ouverture."
            on={settings.autoplay}
            onToggle={() => onChange({ autoplay: !settings.autoplay })}
          />
          <SettingRow
            title="Garder l'écran allumé"
            desc="Empêcher la mise en veille pendant la lecture."
            on={settings.keepAwake}
            onToggle={() => onChange({ keepAwake: !settings.keepAwake })}
          />
          <SettingRow
            title="Reconnexion automatique"
            desc="Relancer la lecture après une coupure."
            on={settings.autoReconnect}
            onToggle={() => onChange({ autoReconnect: !settings.autoReconnect })}
          />
        </div>

        <div className="setting-group">
          <h3>Navigateur</h3>
          <SettingRow
            title="Contenu mixte autorisé"
            desc="Ressources HTTP dans les pages HTTPS."
            on={settings.allowMixedContent}
            onToggle={() => onChange({ allowMixedContent: !settings.allowMixedContent })}
          />
          <SettingRow
            title="En-têtes CSP / X-Frame-Options"
            desc="Permet l'affichage des lecteurs tiers."
            on={settings.stripCsp}
            onToggle={() => onChange({ stripCsp: !settings.stripCsp })}
          />
          <SettingRow
            title="Injection CORS"
            desc="Débloquer les appels médias entre sites."
            on={settings.injectCors}
            onToggle={() => onChange({ injectCors: !settings.injectCors })}
          />
          <SettingRow
            title="Ignorer les erreurs de certificat"
            desc="Certificats invalides des serveurs de flux."
            on={settings.ignoreCertificateErrors}
            onToggle={() =>
              onChange({ ignoreCertificateErrors: !settings.ignoreCertificateErrors })
            }
          />
          <SettingRow
            title="Bloquer les publicités"
            desc="Filtrer les domaines publicitaires connus."
            on={settings.blockAds}
            onToggle={() => onChange({ blockAds: !settings.blockAds })}
          />
        </div>

        <div className="setting-group">
          <h3>VPN privé</h3>
          <div className="mode-cards">
            {TUNNEL_MODES.map((m) => (
              <button
                key={m.mode}
                className={`mode-card ${t.mode === m.mode ? 'selected' : ''}`}
                data-tv-focus
                onClick={() => onChange({ tunnel: { ...t, mode: m.mode } })}
              >
                {m.label}
                <small>{m.desc}</small>
              </button>
            ))}
          </div>

          {(t.mode === 'http' || t.mode === 'socks5' || t.mode === 'relay') && (
            <>
              <label className="field-label" htmlFor="tunnel-host">
                Adresse du serveur / proxy
              </label>
              <input
                id="tunnel-host"
                className="text-input"
                value={t.host}
                placeholder={t.mode === 'relay' ? 'mon-relais.exemple.com' : '127.0.0.1 ou proxy.exemple.com'}
                onChange={(e) => onChange({ tunnel: { ...t, host: e.target.value } })}
                data-tv-focus
              />
              <div className="field-row">
                <div>
                  <label className="field-label" htmlFor="tunnel-port">
                    Port
                  </label>
                  <input
                    id="tunnel-port"
                    className="text-input"
                    type="number"
                    min={1}
                    max={65535}
                    value={t.port}
                    onChange={(e) =>
                      onChange({ tunnel: { ...t, port: Number(e.target.value) || 0 } })
                    }
                    data-tv-focus
                  />
                </div>
                {t.mode === 'relay' && (
                  <div>
                    <label className="field-label" htmlFor="tunnel-key">
                      Clé d'accès (relay)
                    </label>
                    <input
                      id="tunnel-key"
                      className="text-input"
                      type="password"
                      value={t.key ?? ''}
                      placeholder="ROOST_RELAY_TOKEN"
                      onChange={(e) => onChange({ tunnel: { ...t, key: e.target.value } })}
                      data-tv-focus
                    />
                  </div>
                )}
              </div>
              {t.mode === 'relay' && (
                <SettingRow
                  title="Connexion chiffrée TLS (wss://)"
                  on={Boolean(t.tls)}
                  onToggle={() => onChange({ tunnel: { ...t, tls: !t.tls } })}
                />
              )}
              <SettingRow
                title="Contourner les adresses locales"
                on={t.bypassLocal !== false}
                onToggle={() => onChange({ tunnel: { ...t, bypassLocal: !(t.bypassLocal !== false) } })}
              />
            </>
          )}

          {t.mode === 'wireguard' && (
            <>
              <label className="field-label" htmlFor="wg-config">
                Configuration WireGuard (.conf) de votre serveur
              </label>
              <textarea
                id="wg-config"
                className="text-area"
                value={t.wireguardConfig ?? ''}
                placeholder={'[Interface]\nPrivateKey = …\nAddress = 10.0.0.2/32\n\n[Peer]\nPublicKey = …\nEndpoint = vpn.exemple.com:51820\nAllowedIPs = 0.0.0.0/0'}
                onChange={(e) =>
                  onChange({ tunnel: { ...t, wireguardConfig: e.target.value } })
                }
                data-tv-focus
              />
            </>
          )}

          <div className="tunnel-status-box">
            <span
              className={`status-dot ${
                props.tunnelStatus.connected
                  ? 'on'
                  : t.mode !== 'off'
                    ? 'connecting'
                    : ''
              }`}
            />
            <span style={{ flex: 1 }}>
              {props.tunnelStatus.detail}
              {props.tunnelStatus.localProxyPort
                ? ` — proxy local :127.0.0.1:${props.tunnelStatus.localProxyPort}`
                : ''}
            </span>
          </div>
        </div>

        <div className="setting-group">
          <h3>Avancé</h3>
          <label className="field-label" htmlFor="ua">
            User-Agent personnalisé (vide = par défaut)
          </label>
          <input
            id="ua"
            className="text-input"
            value={settings.userAgent}
            placeholder="Mozilla/5.0 …"
            onChange={(e) => onChange({ userAgent: e.target.value })}
            data-tv-focus
          />
          <label className="field-label" htmlFor="maxtabs">
            Nombre maximal d'onglets
          </label>
          <input
            id="maxtabs"
            className="text-input"
            type="number"
            min={1}
            max={64}
            value={settings.maxTabs}
            onChange={(e) => onChange({ maxTabs: Math.max(1, Number(e.target.value) || 1) })}
            data-tv-focus
          />
        </div>

        <div className="setting-group">
          <h3>Diagnostic</h3>
          <div className="setting-desc" style={{ marginBottom: 8 }}>
            Version installée : <strong>{roostBuildLabel()}</strong>
            {' — moteur : '}
            {getElectronBridge()
              ? 'Electron (desktop)'
              : isNativePlatform()
                ? 'Android'
                : 'Web'}
          </div>
          <button className="mini-btn" onClick={() => void loadDiagnostic()} data-tv-focus>
            Générer le journal
          </button>
          {diagText !== null && (
            <>
              <textarea
                className="text-area"
                readOnly
                value={diagText}
                style={{ minHeight: 220, marginTop: 12 }}
                aria-label="Journal de diagnostic"
              />
              <button
                className="mini-btn"
                style={{ marginTop: 8 }}
                data-tv-focus
                onClick={() => {
                  try {
                    void navigator.clipboard?.writeText(diagText);
                  } catch {
                    /* ignore */
                  }
                }}
              >
                Copier le journal
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function StreamsPanel(props: {
  streams: DetectedStream[];
  onPlay: (s: DetectedStream) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <PanelHeader title="Flux détectés" onBack={props.onClose} />
      <div className="drawer-body">
        {props.streams.length === 0 ? (
          <div className="empty-note">Aucun flux détecté</div>
        ) : (
          <>
            <div className="list-panel recent-card">
              {props.streams.map((s) => (
                <div key={s.id} className="list-row">
                  <span className="kind-badge">{s.kind.toUpperCase()}</span>
                  <span className="row-main">
                    <span className="row-title">{s.title || hostOf(s.url)}</span>
                    <br />
                    <span className="row-sub">{hostOf(s.url)}</span>
                  </span>
                  <button className="mini-btn" data-tv-focus onClick={() => props.onPlay(s)}>
                    <Play size={14} /> Lire
                  </button>
                </div>
              ))}
            </div>
            <button className="danger-btn" style={{ marginTop: 14 }} onClick={props.onClear} data-tv-focus>
              <Trash2 size={15} /> Effacer la liste
            </button>
          </>
        )}
      </div>
    </>
  );
}

function DownloadsPanel(props: { downloads: DownloadItem[]; onClose: () => void }) {
  return (
    <>
      <PanelHeader title="Téléchargements" onBack={props.onClose} />
      <div className="drawer-body">
        {props.downloads.length === 0 ? (
          <div className="empty-note">Aucun téléchargement</div>
        ) : (
          <div className="list-panel recent-card">
            {props.downloads.map((d) => {
              const pct = d.total > 0 ? Math.round((d.received / d.total) * 100) : 0;
              return (
                <div key={d.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                  <Download size={18} style={{ color: 'var(--accent)', marginTop: 2 }} />
                  <span className="row-main">
                    <span className="row-title">{d.filename}</span>
                    <br />
                    <span className="row-sub">
                      {d.state === 'progressing'
                        ? `${formatBytes(d.received)} / ${d.total > 0 ? formatBytes(d.total) : '…'}`
                        : d.state === 'completed'
                          ? `Terminé — ${formatBytes(d.received)}`
                          : d.state}
                    </span>
                    {d.state === 'progressing' && (
                      <span className="progress-bar">
                        <span style={{ display: 'block', width: `${pct}%`, height: '100%' }} />
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

function BookmarksPanel(props: {
  bookmarks: BookmarkType[];
  onOpen: (url: string) => void;
  onRemoveBookmark: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <>
      <PanelHeader title="Signets" onBack={props.onClose} />
      <div className="drawer-body">
        {props.bookmarks.length === 0 ? (
          <div className="empty-note">Aucun signet</div>
        ) : (
          <div className="list-panel recent-card">
            {props.bookmarks.map((b) => (
              <div key={b.id} className="list-row">
                <SiteAvatar url={b.url} favicon={b.favicon} size={52} round={false} />
                <button
                  className="row-main"
                  style={{ textAlign: 'left' }}
                  data-tv-focus
                  onClick={() => props.onOpen(b.url)}
                >
                  <span className="row-title">{b.title}</span>
                  <br />
                  <span className="row-sub">{hostOf(b.url)}</span>
                </button>
                <button
                  className="icon-btn"
                  style={{ width: 36, height: 36 }}
                  onClick={() => props.onRemoveBookmark(b.id)}
                  aria-label="Retirer le signet"
                  data-tv-focus
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function HistoryPanel(props: {
  history: HistoryEntry[];
  onOpen: (url: string) => void;
  onClearHistory: () => void;
  onClose: () => void;
}) {
  const groups = groupHistory(props.history);
  return (
    <>
      <PanelHeader title="Historique" onBack={props.onClose} />
      <div className="drawer-body">
        {props.history.length === 0 ? (
          <div className="empty-note">Aucune page visitée</div>
        ) : (
          <>
            <div className="list-panel recent-card">
              {groups.map((g) => (
                <div key={g.label}>
                  <div className="recent-group-title">{g.label}</div>
                  {g.entries.map((h) => (
                    <button
                      key={h.id}
                      className="list-row"
                      data-tv-focus
                      onClick={() => props.onOpen(h.url)}
                    >
                      <SiteAvatar url={h.url} favicon={h.favicon} size={52} round={false} />
                      <span className="row-main">
                        <span className="row-title">{h.title && h.title !== h.url ? h.title : hostOf(h.url)}</span>
                        <br />
                        <span className="row-sub">{hostOf(h.url)}</span>
                      </span>
                      <span className="row-sub time">{formatHistoryTime(h.visitedAt)}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <button className="danger-btn" style={{ marginTop: 14 }} onClick={props.onClearHistory} data-tv-focus>
              <Trash2 size={15} /> Effacer l'historique
            </button>
          </>
        )}
      </div>
    </>
  );
}

function TabsPanel(props: {
  tabs: RoostTab[];
  activeTabId: string;
  onActivate: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewTab: () => void;
  onNewPrivateTab: () => void;
  onMenu: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <PanelHeader title="Onglets ouverts" onBack={props.onClose} onMenu={props.onMenu} />
      <div className="drawer-body tabs-opened-body">
        <div className="segmented">
          <button className="seg-btn active" data-tv-focus>
            <Folder size={17} /> Onglets
            <span className="seg-badge">{props.tabs.length}</span>
          </button>
          <button
            className="seg-btn"
            data-tv-focus
            onClick={() => props.onNewPrivateTab()}
          >
            <EyeOff size={17} /> Navigation privée
          </button>
        </div>
        {props.tabs.map((t) => (
          <div key={t.id} className={`tab-card ${t.id === props.activeTabId ? 'active' : ''}`}>
            <div className="tab-card-head">
              <SiteAvatar url={t.url} favicon={t.favicon} size={40} round={false} />
              <span className="tab-card-text">
                <span className="row-title">
                  {t.title || t.url}
                  {t.private ? ' · privé' : ''}
                </span>
                <br />
                <span className="row-sub">{hostOf(t.url)}</span>
              </span>
              <button
                className="tab-card-close"
                onClick={() => props.onCloseTab(t.id)}
                aria-label="Fermer l'onglet"
                data-tv-focus
              >
                <X size={16} />
              </button>
            </div>
            <button
              className="tab-preview"
              data-tv-focus
              onClick={() => props.onActivate(t.id)}
              title={t.title || t.url}
            >
              {isInternal(t.url) ? (
                <span className="tab-preview-word">ROOST</span>
              ) : (
                <>
                  <SiteAvatar url={t.url} favicon={t.favicon} size={56} round={false} />
                  <span className="tab-preview-host">{hostOf(t.url)}</span>
                </>
              )}
            </button>
          </div>
        ))}
      </div>
      <div className="tabs-footer">
        <button className="newtab-big" data-tv-focus onClick={props.onNewTab}>
          <Plus size={19} /> Nouvel onglet
        </button>
      </div>
    </>
  );
}

function MenuSheet(props: {
  canGoBack: boolean;
  canGoForward: boolean;
  isBookmarked: boolean;
  streamCount: number;
  downloadCount: number;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onToggleBookmark: () => void;
  onNewTab: () => void;
  onBookmarks: () => void;
  onHistory: () => void;
  onDownloads: () => void;
  onStreams: () => void;
  onSettings: () => void;
  onClose: () => void;
}) {
  const Row = (r: { icon: ReactNode; label: string; badge?: number; onClick: () => void }) => (
    <button className="menu-row" data-tv-focus onClick={r.onClick}>
      <span className="menu-row-ico">{r.icon}</span>
      <span>{r.label}</span>
      {!!r.badge && <span className="menu-badge">{r.badge}</span>}
    </button>
  );
  return (
    <>
      <div className="menu-backdrop" onClick={props.onClose} />
      <div className="menu-sheet" role="dialog" aria-label="Menu">
        <div className="menu-handle" />
        <div className="menu-actions">
          <button disabled={!props.canGoBack} onClick={props.onBack} data-tv-focus>
            <span className="menu-circle">
              <ChevronLeft size={24} />
            </span>
            Retour
          </button>
          <button disabled={!props.canGoForward} onClick={props.onForward} data-tv-focus>
            <span className="menu-circle">
              <ChevronRight size={24} />
            </span>
            Suivant
          </button>
          <button onClick={props.onReload} data-tv-focus>
            <span className="menu-circle">
              <RefreshCw size={21} />
            </span>
            Rafraîchir
          </button>
          <button onClick={props.onToggleBookmark} data-tv-focus>
            <span className="menu-circle">
              <Bookmark size={21} fill={props.isBookmarked ? 'currentColor' : 'none'} />
            </span>
            Signets
          </button>
        </div>
        <div className="menu-list">
          <Row icon={<Plus size={22} />} label="Nouvel onglet" onClick={props.onNewTab} />
          <Row icon={<Bookmark size={21} />} label="Signets" onClick={props.onBookmarks} />
          <Row icon={<History size={22} />} label="Histoire" onClick={props.onHistory} />
          <Row
            icon={<Download size={22} />}
            label="Téléchargements"
            badge={props.downloadCount}
            onClick={props.onDownloads}
          />
          <Row
            icon={<Radio size={22} />}
            label="Flux détectés"
            badge={props.streamCount}
            onClick={props.onStreams}
          />
          <Row icon={<SettingsIcon size={22} />} label="Paramètres" onClick={props.onSettings} />
        </div>
      </div>
    </>
  );
}

function VpnPopover(props: {
  tunnel: BrowserSettings['tunnel'];
  status: TunnelStatus;
  onToggle: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const connected = props.status.connected;
  const endpoint =
    props.tunnel.wireguardConfig?.match(/Endpoint\s*=\s*([^\r\n]+)/i)?.[1]?.trim() ||
    (props.tunnel.host ? `${props.tunnel.host}:${props.tunnel.port}` : undefined);
  const configured = Boolean(props.tunnel.wireguardConfig?.trim()) || props.tunnel.mode !== 'off';
  return (
    <div className="vpn-wrap">
      <div className="vpn-backdrop" onClick={props.onClose} />
      <div className="vpn-card" role="dialog" aria-label="VPN privé">
        <div className="vpn-head">
          <span className={`vpn-shield ${connected ? 'on' : ''}`}>
            {connected ? <ShieldCheck size={27} /> : <Shield size={27} />}
          </span>
          <span className="vpn-head-text">
            <span className="vpn-title">VPN</span>
            <br />
            <span className={`vpn-status ${connected ? 'on' : ''}`}>
              {connected
                ? `Connecté${endpoint ? ` · ${endpoint}` : ''}`
                : 'Non connecté'}
            </span>
          </span>
          <span className="vpn-switch">
            <Toggle on={connected} onToggle={props.onToggle} label="Activer le VPN privé" />
          </span>
        </div>
        <div className="vpn-server-pill">
          <MapPin size={16} />
          <span>{endpoint ?? (connected ? props.status.detail : 'Aucun serveur configuré')}</span>
        </div>
        <button className="vpn-row" data-tv-focus onClick={props.onOpenSettings}>
          <span className="vpn-row-ico">
            <Zap size={19} />
          </span>
          <span className="vpn-row-text">
            <span className="vpn-row-label">CHOISIR UN SERVEUR</span>
            <br />
            <span className="vpn-row-value">
              {endpoint ??
                (props.tunnel.mode === 'wireguard' ? 'Configuration importée' : 'Automatique')}
            </span>
          </span>
          <ChevronRight size={18} className="vpn-row-chev" />
        </button>
        <div className="vpn-row static">
          <span className="vpn-row-ico">
            <Smartphone size={19} />
          </span>
          <span className="vpn-row-text">
            <span className="vpn-row-value big">VPN système</span>
            <br />
            <span className="vpn-row-sub">
              Protège chaque appli de cet appareil, pas seulement ROOST.
            </span>
          </span>
          <span className="vpn-switch">
            <Toggle on={connected} onToggle={props.onToggle} label="VPN système" />
          </span>
        </div>
        {!configured && (
          <p className="vpn-note">
            ROOST ne fournit pas de serveur : importez la configuration WireGuard de
            votre propre serveur dans les paramètres.
          </p>
        )}
      </div>
    </div>
  );
}

export { isNativePlatform, Tv };
