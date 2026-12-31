import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  AlarmClock,
  ArrowLeft,
  Bell,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  Folder,
  Globe,
  History,
  Home,
  Loader2,
  MapPin,
  Minus,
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
  Square,
  Trash2,
  Tv,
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
  type ProgramAlarm,
  type RoostTab,
  type SearchEngine,
  type TunnelMode,
  MIRROR_GROUPS,
  mirrorHostsFor,
  type TunnelStatus
} from '@roost/core';
import MediaPlayer from './MediaPlayer';
import {
  applySettingsToNative,
  cancelNativeAlarm,
  consumePendingOpenUrl,
  consumePendingOpenPageUrl,
  exitAppNative,
  getElectronBridge,
  getNativeFiredAlarmIds,
  getNativeVersion,
  getNativePlugin,
  installNativeBackBridge,
  isNativePlatform,
  notifyAlarmNow,
  setBackHandler,
  setNativeAppVisible,
  syncAlarmsToNative,
  type ElectronBridge,
  type ViewBounds
} from './native';
import { runBackgroundOta, runStartupOta, type OtaUiState } from './ota';
import logoUrl from './assets/logo.png';

const HOME_URL = 'roost://home';

function displayAddress(url: string): string {
  if (!url || url === 'about:blank' || isInternal(url)) return '';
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
  }
}


function isInternal(url: string): boolean {
  return url.startsWith('roost://') || url === 'about:blank';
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

type Panel = 'settings' | 'streams' | 'downloads' | 'history' | 'bookmarks' | 'tabs' | 'alarms' | 'menu' | null;

function OtaScreen({ state }: { state: OtaUiState }) {
  const percent = Math.round((state.progress || 0) * 100);
  const showProgress = state.phase === 'downloading' || state.phase === 'applying';
  return (
    <div className="ota-screen">
      <img className="ota-logo" src={logoUrl} alt="" />
      {showProgress && (
        <>
          <div className="ota-bar">
            <div className="ota-bar-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="ota-text">Mise à jour en cours...</div>
        </>
      )}
    </div>
  );
}

export default function App() {
  const electronRef = useRef<ElectronBridge | null>(getElectronBridge());
  const [winMaximized, setWinMaximized] = useState(false);
  const [ota, setOta] = useState<OtaUiState>(() =>
    getElectronBridge() || isNativePlatform()
      ? { phase: 'checking', progress: 0 }
      : { phase: 'ready', progress: 0 }
  );
  const otaStartedRef = useRef(false);
  const nativeRef = useRef(getNativePlugin());
  const tabsRef = useRef<RoostTab[]>([]);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const lastBoundsRef = useRef<ViewBounds>({ x: 0, y: 0, width: 0, height: 0 });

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
  const [alarms, setAlarms] = useState<ProgramAlarm[]>(() =>
    loadJson<ProgramAlarm[]>('roost.alarms', [])
  );
  const [dueBanner, setDueBanner] = useState<ProgramAlarm | null>(null);
  // Notification de site (ex. cloche programme des sites IPTV) reçue app
  // au premier plan : bloc flottant par-dessus le contenu.
  const [siteAlert, setSiteAlert] = useState<{
    title: string;
    body: string;
    pageUrl: string;
  } | null>(null);
  // Échec de chargement sur tous les domaines miroirs d'un site.
  const [mirrorFailed, setMirrorFailed] = useState<{
    tabId: string;
    url: string;
  } | null>(null);
  const mirrorTriedRef = useRef<Set<string>>(new Set());
  const mirrorBusyRef = useRef<Map<string, number>>(new Map());
  const [alarmDraft, setAlarmDraft] = useState<{
    title?: string;
    streamUrl?: string;
    pageUrl?: string;
  } | null>(null);
  const alarmsRef = useRef<ProgramAlarm[]>([]);
  const panelRef = useRef<Panel>(null);
  const activeTabIdRef = useRef<string>('');
  const handleBackRef = useRef<() => boolean>(() => false);
  // Pile des écrans visités (onglet + URL) pour le bouton retour :
  // retour = écran précédent, jamais de sortie brutale hors accueil.
  const screenStackRef = useRef<Array<{ tabId: string; url: string }>>([]);
  const suppressPushRef = useRef(false);
  const justClearedRef = useRef(false);

  // Enregistre un écran visité dans la pile de retour (dédoublonné,
  // le lecteur vidéo n'est jamais enregistré comme écran).
  const recordScreen = (tabId: string, url: string) => {
    if (suppressPushRef.current) {
      suppressPushRef.current = false;
      return;
    }
    if (!tabId || !url || isPlayerUrl(url)) return;
    const stack = screenStackRef.current;
    const top = stack[stack.length - 1];
    if (!top || top.tabId !== tabId || top.url !== url) {
      stack.push({ tabId, url });
      if (stack.length > 40) stack.splice(0, stack.length - 40);
    }
  };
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
  const [loadPct, setLoadPct] = useState<number | null>(null);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const nativeFullscreenRef = useRef(false);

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


  useEffect(() => saveJson('roost.settings', settings), [settings]);
  useEffect(() => saveJson('roost.bookmarks', bookmarks), [bookmarks]);
  useEffect(() => saveJson('roost.history', history), [history]);
  useEffect(() => {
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
  useEffect(() => {
    alarmsRef.current = alarms;
    saveJson('roost.alarms', alarms);
  }, [alarms]);
  useEffect(() => {
    panelRef.current = panel;
  }, [panel]);

  // Enregistrement des écrans visités (le lecteur n'est jamais un écran)
  useEffect(() => {
    if (!activeTabId || !activeTab?.url) return;
    recordScreen(activeTabId, activeTab.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId, activeTab?.url]);
  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);

  useEffect(() => {
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 1) e.preventDefault();
    };
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => document.removeEventListener('touchmove', onTouchMove);
  }, []);

  useEffect(() => {
    document.body.classList.toggle('tv-mode', settings.tvMode);
    return () => document.body.classList.remove('tv-mode');
  }, [settings.tvMode]);

  const chromeEligible =
    !!activeTab &&
    !isInternal(activeTab.url) &&
    (nativeFullscreen || isPlayerUrl(activeTab.url));

  const chromeForcedByUi = !!panel || vpnOpen || addressEditing;

  // Bouton alarme visible sur les pages avec flux (sites IPTV) et dans le lecteur
  const showAlarmButton =
    !!activeTab &&
    (isPlayerUrl(activeTab.url) || streams.some((s) => s.pageUrl === activeTab.url));

  const openAlarmForCurrent = () => {
    if (!activeTab) return;
    if (isPlayerUrl(activeTab.url)) {
      const { stream, title } = playerParams(activeTab.url);
      setAlarmDraft({ title: title || '', streamUrl: stream, pageUrl: stream });
    } else {
      const s = streams.find((x) => x.pageUrl === activeTab.url);
      setAlarmDraft({
        title: s?.title || activeTab.title || hostOf(activeTab.url),
        streamUrl: s?.url ?? '',
        pageUrl: activeTab.url
      });
    }
    setPanel('alarms');
  };
  useEffect(() => {
    chromeEligibleRef.current = chromeEligible;
    setChromeVisible(!chromeEligible || chromeForcedByUi);
  }, [chromeEligible, chromeForcedByUi]);

  // Barre de progression déterministe : elle remplit une fois jusqu'au bout
  // (progression réelle de la plateforme si fournie, sinon rampe douce),
  // au lieu d'une animation infinie qui redémarre en boucle.
  useEffect(() => {
    if (!activeTab?.loading) {
      setLoadPct((p) => (p !== null && p < 100 ? 100 : p));
      if (loadPct === null) return;
      const t = window.setTimeout(() => setLoadPct(null), 300);
      return () => window.clearTimeout(t);
    }
    const t = window.setInterval(() => {
      const rt = tabsRef.current.find((x) => x.id === activeTabIdRef.current);
      const real = rt?.progress;
      setLoadPct((p) => {
        const cur = p ?? 0;
        const ramp = Math.min(90, cur + Math.max(1.2, (90 - cur) * 0.08));
        if (typeof real === 'number' && real > 0) {
          return Math.max(ramp, Math.min(96, real));
        }
        return ramp;
      });
    }, 130);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.id, activeTab?.loading]);


  useEffect(() => {
    const json = JSON.stringify(settings);
    if (json === lastSettingsJsonRef.current) return;
    lastSettingsJsonRef.current = json;

    const apply = async () => {
      if (electronRef.current) {
        try {
          await electronRef.current.setSettings(settings);
        } catch {
        }
      } else if (nativeRef.current) {
        try {
          const status = await applySettingsToNative(settings);
          if (status) setTunnelStatus(status);
        } catch {
        }
      }
    };
    const t = window.setTimeout(() => void apply(), 250);
    return () => window.clearTimeout(t);
  }, [settings]);

  useEffect(() => {
    (async () => {
      if (electronRef.current) {
        try {
          const s = await electronRef.current.getSettings();
          lastSettingsJsonRef.current = JSON.stringify(s);
          setSettings(s);
        } catch {
        }
      }
    })();
  }, []);

  useEffect(() => {
    const cleanups: Array<() => void> = [];

    const handleTabUpdated = (updated: RoostTab) => {
      setTabs((prev) => {
        const exists = prev.some((t) => t.id === updated.id);
        if (!exists) return prev;
        return prev.map((t) =>
          t.id === updated.id
            ? {
                ...t,
                ...updated,
                // Une WebView peut transitoirement rapporter about:blank
                // pendant un chargement : ne jamais écraser la vraie URL
                // de l'onglet (sinon "about:blank" s'affiche dans le champ).
                url:
                  updated.url && updated.url !== 'about:blank'
                    ? updated.url
                    : t.url
              }
            : t
        );
      });
      if (updated.url && updated.url !== 'about:blank')
        recordScreen(updated.id, updated.url);
      if (updated.url && updated.url !== 'about:blank') {
        setMirrorFailed((m) =>
          m && m.tabId === updated.id && updated.url !== m.url ? null : m
        );
      }
      const isPrivTab =
        updated.private === true ||
        tabsRef.current.find((t) => t.id === updated.id)?.private === true;
      const prevUrl = lastUrlByTabRef.current[updated.id];
      if (updated.url && !isInternal(updated.url) && prevUrl !== updated.url) {
        lastUrlByTabRef.current[updated.id] = updated.url;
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
    };
    const handleFullscreenEnter = () => {
      nativeFullscreenRef.current = true;
      setNativeFullscreen(true);
      setChromeVisible(false);
    };
    const handleFullscreenExit = () => {
      nativeFullscreenRef.current = false;
      setNativeFullscreen(false);
    };

    // Erreur de chargement du cadre principal : si le domaine fait partie
    // d'un groupe de domaines miroirs (huhu.to/huhu.bz, oha.to/oha.online/
    // oha.cx…), basculer automatiquement sur le prochain domaine vivant.
    const handleMainFrameError = (data: {
      id?: string;
      url?: string;
      description?: string;
    }) => {
      const failedUrl = (data?.url || '').trim();
      const tabId = data?.id || '';
      if (!failedUrl || failedUrl === 'about:blank') return;
      let parsed: URL;
      try {
        parsed = new URL(failedUrl);
      } catch {
        return;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      const hosts = mirrorHostsFor(parsed.hostname);
      if (!hosts.length) return;
      const now = Date.now();
      if (now - (mirrorBusyRef.current.get(tabId) ?? 0) < 1500) return;
      const bare = parsed.hostname.toLowerCase().replace(/^www\./, '');
      for (const h of hosts) {
        if (h === bare) continue;
        const key = `${tabId}|${h}|${parsed.pathname}${parsed.search}`;
        if (mirrorTriedRef.current.has(key)) continue;
        mirrorTriedRef.current.add(key);
        mirrorBusyRef.current.set(tabId, now);
        const next = new URL(failedUrl);
        next.hostname = h;
        const nextUrl = next.toString();
        if (electronRef.current) {
          void electronRef.current.navigate(tabId, nextUrl).catch(() => undefined);
        } else if (nativeRef.current) {
          void nativeRef.current.navigateTab({ id: tabId, url: nextUrl }).catch(() => undefined);
        }
        showToast(`Domaine injoignable — bascule vers ${h}`);
        return;
      }
      setMirrorFailed({ tabId, url: failedUrl });
    };

    const handleSiteNotification = (data: {
      title?: string;
      body?: string;
      pageUrl?: string;
    }) => {
      setSiteAlert({
        title: (data?.title || '').trim() || 'Notification',
        body: (data?.body || '').trim(),
        pageUrl: (data?.pageUrl || '').trim()
      });
    };

    // Le natif signale : la WebView visible affiche une page mais le
    // retour JS a échoué ou l'historique natif est vide. On resynchronise
    // l'onglet et on revient à l'accueil dans le même onglet — jamais
    // de sortie de l'app depuis une page de contenu.
    const handleBackAtRoot = (data: { id?: string; url?: string }) => {
      const tabId = data?.id || activeTabIdRef.current;
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return;
      const url = (data?.url || '').trim();
      if (!url || isInternal(url)) {
        exitAppNative();
        return;
      }
      suppressPushRef.current = true;
      const stack = screenStackRef.current;
      stack.length = 0;
      stack.push({ tabId: tab.id, url: HOME_URL });
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tab.id ? { ...t, url: HOME_URL, loading: false } : t
        )
      );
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
      cleanups.push(b.onWindowMaximizedChange(setWinMaximized));
      cleanups.push(b.onMainFrameError(handleMainFrameError));
      cleanups.push(b.onSiteNotification(handleSiteNotification));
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
      void p.addListener('mainFrameError', handleMainFrameError).then((h) =>
        cleanups.push(() => void h.remove())
      );
      void p.addListener('siteNotification', handleSiteNotification).then((h) =>
        cleanups.push(() => void h.remove())
      );
      void p.addListener('backAtRoot', handleBackAtRoot).then((h) =>
        cleanups.push(() => void h.remove())
      );
    }

    return () => cleanups.forEach((fn) => fn());
  }, []);

  const getBounds = useCallback((): ViewBounds => {
    const el = contentRef.current;
    if (!el) return lastBoundsRef.current;
    const r = el.getBoundingClientRect();
    const barH = chromeVisibleRef.current
      ? Math.round(
      (document.querySelector('.toolbar')?.getBoundingClientRect().height ?? 0) +
        (document.querySelector('.tabs-bar')?.getBoundingClientRect().height ?? 0)
      )
      : 0;
    const b: ViewBounds = {
      x: Math.round(r.left),
      y: Math.round(r.top) + barH,
      width: Math.round(r.width),
      height: Math.max(0, Math.round(r.height) - barH)
    };
    if (b.width > 0 && b.height > 0) lastBoundsRef.current = b;
    return b.width > 0 && b.height > 0 ? b : lastBoundsRef.current;
  }, []);

  const syncNativeView = useCallback(
    async (tab: RoostTab) => {
      if (overlayOpenRef.current) {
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
  }, [activeTab?.id, activeTab?.url]);

  useEffect(() => {
    if (overlayOpenRef.current) return;
    if (activeTab && !isInternal(activeTab.url)) void syncNativeView(activeTab);
  }, [chromeVisible]);

  useEffect(() => {
    if (otaStartedRef.current) return;
    otaStartedRef.current = true;
    if (!electronRef.current && !nativeRef.current) return;
    let cancelled = false;
    runStartupOta((st) => {
      if (!cancelled) setOta(st);
    })
      .then((result) => {
        if (cancelled) return;
        if (result === 'current') {
          setOta({ phase: 'ready', progress: 0 });
        } else if (result === 'error') {
          setOta({ phase: 'ready', progress: 0 });
          // Réseau lent/mauvais moment : retenter discrètement dans 45 s,
          // téléchargement appliqué au prochain lancement (pas de
          // rechargement intempestif pendant l'utilisation).
          window.setTimeout(() => {
            if (!cancelled) void runBackgroundOta();
          }, 45000);
        }
      })
      .catch(() => {
        if (!cancelled) setOta({ phase: 'ready', progress: 0 });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (restoredRef.current || ota.phase !== 'ready') return;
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
  }, [ota.phase]);

  const openInTab = useCallback(
    async (rawUrl: string, activate = true, isPrivate = false): Promise<string> => {
      const url = normalizeUrl(rawUrl, settings.searchEngine);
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
          if (res && res.ok === false) {
            showToast("Page impossible à ouvrir");
          }
        }
      } else if (isPrivate && electronRef.current) {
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
      if (!activeTab) {
        await openInTab(url);
        return;
      }
      if (isInternal(activeTab.url)) {
        if (activeTab.url === HOME_URL) {
          // Depuis l'accueil : naviguer dans le MÊME onglet (pas de nouvel onglet)
          setTabs((prev) =>
            prev.map((t) => (t.id === activeTab.id ? { ...t, url, loading: true } : t))
          );
          setIframeNonces((prev) => ({ ...prev, [activeTab.id]: (prev[activeTab.id] ?? 0) + 1 }));
          if (electronRef.current) {
            await electronRef.current.navigate(activeTab.id, url).catch(() => undefined);
          } else if (nativeRef.current) {
            await nativeRef.current.navigateTab({ id: activeTab.id, url }).catch(() => undefined);
          }
          return;
        }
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

  // Domaines miroirs du site courant (ou du texte tapé dans le champ
  // d'adresse) : pastilles proposées sous la barre pour basculer en un tap.
  const mirrorChipHosts = useMemo(() => {
    if (addressEditing) {
      // Pendant la frappe : domaine complet connu, ou simple préfixe
      // (ex. « huhu ») qui désigne un groupe de domaines miroirs.
      const typed = addressDraft.trim().toLowerCase().split('/')[0];
      if (!typed || typed.includes(' ')) return [] as string[];
      const exact = mirrorHostsFor(typed);
      if (exact.length) return exact.filter((h) => h !== typed);
      if (typed.length >= 3) {
        for (const g of MIRROR_GROUPS) {
          if (g.some((h) => h.startsWith(typed))) {
            return g.filter((h) => h !== typed);
          }
        }
      }
      return [] as string[];
    }
    const src = activeTab?.url ?? '';
    if (!src || isInternal(src)) return [] as string[];
    let host = '';
    try {
      host = new URL(src.includes('://') ? src : `https://${src}`).hostname;
    } catch {
      return [] as string[];
    }
    const bare = host.toLowerCase().replace(/^www\./, '');
    return mirrorHostsFor(bare).filter((h) => h !== bare);
  }, [addressEditing, addressDraft, activeTab?.url]);

  const switchMirrorHost = (host: string) => {
    const base = addressEditing ? addressDraft : (activeTab?.url ?? '');
    try {
      const u = new URL(base.includes('://') ? base : `https://${base}`);
      u.hostname = host;
      void navigateActive(u.toString());
    } catch {
      /* ignore */
    }
  };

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

  /* ---------------------------------------------------------------- */
  /* Retour système : pile de navigation réelle                        */
  /* panneau ouvert → fermer le panneau                                */
  /* lecteur vidéo → page précédente (historique de l'onglet)          */
  /* page web → retour dans l'historique de l'onglet                   */
  /* accueil sans historique → quitter l'application                   */
  /* ---------------------------------------------------------------- */

  const goTabBack = useCallback((id: string) => {
    if (electronRef.current) void electronRef.current.goBack(id).catch(() => undefined);
    else if (nativeRef.current)
      void nativeRef.current.tabBack({ id }).catch(() => undefined);
  }, []);

  const exitPlayer = useCallback(() => {
    suppressPushRef.current = true;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
    nativeFullscreenRef.current = false;
    setNativeFullscreen(false);
    const tab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
    if (!tab) return;
    if (tab.canGoBack) {
      goTabBack(tab.id);
    } else {
      void closeTab(tab.id);
    }
  }, [closeTab, goTabBack]);

  const handleBack = (fromMenu = false): boolean => {
    if (!fromMenu && panelRef.current) {
      setPanel(null);
      setVpnOpen(false);
      return true;
    }
    const tab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
    if (tab && isPlayerUrl(tab.url)) {
      exitPlayer();
      return true;
    }
    // 1) Historique propre de la page (navigation dans le site)
    if (tab && !isInternal(tab.url) && tab.canGoBack) {
      suppressPushRef.current = true;
      const st = screenStackRef.current;
      while (st.length > 0) {
        const tp = st[st.length - 1];
        if (tp.tabId === tab.id && tp.url === tab.url) st.pop();
        else break;
      }
      goTabBack(tab.id);
      return true;
    }
    // 2) Écran précédent visité (autre onglet ou accueil dans le même onglet)
    const stack = screenStackRef.current;
    const current = tab ? { tabId: tab.id, url: tab.url } : null;
    while (stack.length > 0) {
      const topEntry = stack[stack.length - 1];
      if (current && topEntry.tabId === current.tabId && topEntry.url === current.url) {
        stack.pop();
        continue;
      }
      if (isPlayerUrl(topEntry.url)) {
        stack.pop();
        continue;
      }
      const targetTab = tabsRef.current.find((t) => t.id === topEntry.tabId);
      if (!targetTab) {
        stack.pop();
        continue;
      }
      stack.pop();
      suppressPushRef.current = true;
      if (tab && targetTab.id === tab.id) {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === targetTab.id ? { ...t, url: topEntry.url, loading: false } : t
          )
        );
        if (!isInternal(topEntry.url)) {
          if (electronRef.current) {
            void electronRef.current
              .navigate(targetTab.id, topEntry.url)
              .catch(() => undefined);
          } else if (nativeRef.current) {
            void nativeRef.current
              .navigateTab({ id: targetTab.id, url: topEntry.url })
              .catch(() => undefined);
          }
          setIframeNonces((prev) => ({
            ...prev,
            [targetTab.id]: (prev[targetTab.id] ?? 0) + 1
          }));
        }
      } else {
        setActiveTabId(targetTab.id);
      }
      return true;
    }
    // 3) Accueil sans écran précédent : quitter l'application
    if (!tab || isInternal(tab.url)) {
      return false;
    }
    // 4) Page seule sans historique : retour à l'accueil dans le même onglet
    suppressPushRef.current = true;
    stack.length = 0;
    stack.push({ tabId: tab.id, url: HOME_URL });
    setTabs((prev) =>
      prev.map((t) => (t.id === tab.id ? { ...t, url: HOME_URL, loading: false } : t))
    );
    return true;
  };
  handleBackRef.current = handleBack;

  useEffect(() => {
    const onBack = () => handleBackRef.current();
    setBackHandler(onBack);
    installNativeBackBridge(() => exitAppNative());
    const electron = electronRef.current;
    let unsubBack: (() => void) | undefined;
    if (electron) {
      unsubBack = electron.onBackPressed(() => {
        if (!handleBackRef.current()) exitAppNative();
      });
    }
    return () => {
      setBackHandler(null);
      unsubBack?.();
    };
  }, []);

  /* Chaînes voisines pour le swipe vertical du lecteur */
  const adjacentStream = useCallback(
    (dir: 1 | -1): DetectedStream | null => {
      const list = streams;
      if (list.length === 0) return null;
      const tab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
      const currentUrl = tab && isPlayerUrl(tab.url) ? playerParams(tab.url).stream : '';
      const idx = list.findIndex((s) => s.url === currentUrl);
      if (idx === -1) return dir === 1 ? list[0] : list[list.length - 1];
      if (dir === 1) return idx + 1 < list.length ? list[idx + 1] : null;
      return idx - 1 >= 0 ? list[idx - 1] : null;
    },
    [streams]
  );

  const playAdjacent = useCallback(
    (dir: 1 | -1) => {
      const s = adjacentStream(dir);
      if (s) void openStreamInPlayer(s);
    },
    [adjacentStream, openStreamInPlayer]
  );

  /* ---------------------------------------------------------------- */
  /* Alertes programme                                                  */
  /* - même chaîne déjà en lecture → silencieux                        */
  /* - autre chaîne dans l'app (visible) → bannière interne            */
  /* - app fermée / en arrière-plan → notification système             */
  /* ---------------------------------------------------------------- */

  const alarmsEnabled = settings.alarmsEnabled !== false;

  useEffect(() => {
    if (!alarmsEnabled) {
      void syncAlarmsToNative([]);
      return;
    }
    void syncAlarmsToNative(alarms);
  }, [alarms, alarmsEnabled]);

  // Au démarrage : retirer les alertes déjà déclenchées en arrière-plan
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const fired = await getNativeFiredAlarmIds();
      if (cancelled || fired.length === 0) return;
      const firedSet = new Set(fired);
      setAlarms((prev) => prev.filter((a) => !firedSet.has(a.id)));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!alarmsEnabled) return;
    const check = () => {
      const now = Date.now();
      const list = alarmsRef.current;
      const due = list.find((a) => !a.notified && a.startAt <= now);
      if (!due) return;
      const tab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
      const watchingUrl =
        tab && isPlayerUrl(tab.url) ? playerParams(tab.url).stream : '';
      const watchingSame = watchingUrl !== '' && watchingUrl === due.streamUrl;
      const visible = document.visibilityState === 'visible' && !document.hidden;
      setAlarms((prev) =>
        prev.map((a) => (a.id === due.id ? { ...a, notified: true } : a))
      );
      if (watchingSame) {
        void cancelNativeAlarm(due.id);
        return;
      }
      if (visible) {
        void cancelNativeAlarm(due.id);
        setDueBanner(due);
      } else {
        void notifyAlarmNow(due);
      }
    };
    check();
    const t = window.setInterval(check, 5000);
    // Retour au premier plan : contrôle immédiat (bannière sans attendre
    // le prochain tick de 5 s). Le natif (AlarmManager) reste l'autorité
    // quand l'app est en arrière-plan ou fermée.
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [alarmsEnabled]);

  // Le bannière interne disparaît après 30 s
  useEffect(() => {
    if (!dueBanner) return;
    const t = window.setTimeout(() => setDueBanner(null), 30000);
    return () => window.clearTimeout(t);
  }, [dueBanner]);

  const watchAlarmNow = useCallback(
    (alarm: ProgramAlarm) => {
      setDueBanner(null);
      void openStreamInPlayer({
        id: uid(),
        url: alarm.streamUrl,
        pageUrl: alarm.pageUrl || HOME_URL,
        kind: detectMediaKind(alarm.streamUrl) ?? 'video',
        title: alarm.title || alarm.channelLabel,
        detectedAt: Date.now()
      });
    },
    [openStreamInPlayer]
  );

  const addAlarm = useCallback((alarm: ProgramAlarm) => {
    setAlarms((prev) => [...prev, alarm]);
    showToast('Alerte créée pour le début du programme.');
  }, []);

  const removeAlarm = useCallback((id: string) => {
    void cancelNativeAlarm(id);
    setAlarms((prev) => prev.filter((a) => a.id !== id));
  }, []);

  /* Ouverture d'un flux depuis une notification (app fermée) */
  const openStreamUrlNow = useCallback(
    (streamUrl: string) => {
      void openStreamInPlayer({
        id: uid(),
        url: streamUrl,
        pageUrl: HOME_URL,
        kind: detectMediaKind(streamUrl) ?? 'video',
        detectedAt: Date.now()
      });
    },
    [openStreamInPlayer]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const pending = await consumePendingOpenUrl();
      if (!cancelled && pending) openStreamUrlNow(pending);
      const page = await consumePendingOpenPageUrl();
      if (!cancelled && page) void openInTabRef.current(page);
    })();
    const electron = electronRef.current;
    let unsub: (() => void) | undefined;
    if (electron) {
      unsub = electron.onOpenStreamRequest((streamUrl) => {
        if (streamUrl) openStreamUrlNow(streamUrl);
      });
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void consumePendingOpenUrl().then((pending) => {
          if (pending) openStreamUrlNow(pending);
        });
        void consumePendingOpenPageUrl().then((page) => {
          if (page) void openInTabRef.current(page);
        });
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      unsub?.();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [openStreamUrlNow]);

  // Signale au natif si l'app est au premier plan (routage des
  // notifications de sites : bloc flottant interne vs système).
  useEffect(() => {
    const syncVisibility = () =>
      setNativeAppVisible(document.visibilityState === 'visible');
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => document.removeEventListener('visibilitychange', syncVisibility);
  }, []);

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
    showToast('Configuration WireGuard manquante');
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
  }, []);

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
      } else if ((e.ctrlKey && e.key.toLowerCase() === 'r') || e.key === 'F5') {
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
          onDeleteHistoryEntry={(id) =>
            setHistory((h) => h.filter((e) => e.id !== id))
          }
          onRemoveTile={(t) => {
            if (t.bookmarkId) {
              setBookmarks((b) => b.filter((x) => x.id !== t.bookmarkId));
              showToast('Raccourci supprimé');
            } else {
              setHistory((h) => h.filter((e) => hostOf(e.url) !== t.host));
              showToast('Site retiré des récents');
            }
          }}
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
          onBack={exitPlayer}
          onNextStream={() => playAdjacent(1)}
          onPreviousStream={() => playAdjacent(-1)}
          onEnded={() => playAdjacent(1)}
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

    return (
      <>
        <iframe
          key={`${activeTab.id}::${iframeNonces[activeTab.id] ?? 0}`}
          className="content-frame"
          src={url}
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

  const activeDownloads = downloads.filter((d) => d.state === 'progressing').length;

  if (ota.phase !== 'ready') {
    return <OtaScreen state={ota} />;
  }

  return (
    <div className={`app ${chromeVisible ? '' : 'chrome-hidden-app'}`}>
      <div
        className="tabs-bar"
        onDoubleClick={(e) => {
          if (e.target !== e.currentTarget) return;
          void electronRef.current
            ?.windowToggleMaximize()
            .then((m) => {
              if (typeof m === 'boolean') setWinMaximized(m);
            })
            .catch(() => undefined);
        }}
      >
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className={`tab ${tab.id === activeTab?.id ? 'active' : ''}`}
            data-tv-focus
            onClick={() => setActiveTabId(tab.id)}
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
          aria-label="Nouvel onglet"
        >
          <Plus size={19} />
        </button>
        {electronRef.current && (
          <div className="win-controls">
            <button
              className="win-btn"
              data-tv-focus
              aria-label="Réduire"
              onClick={() => electronRef.current?.windowMinimize()}
            >
              <Minus size={16} />
            </button>
            <button
              className="win-btn"
              data-tv-focus
              aria-label={winMaximized ? 'Restaurer' : 'Agrandir'}
              onClick={() => {
                void electronRef.current
                  ?.windowToggleMaximize()
                  .then((m) => {
                    if (typeof m === 'boolean') setWinMaximized(m);
                  })
                  .catch(() => undefined);
              }}
            >
              {winMaximized ? <Copy size={13} /> : <Square size={13} />}
            </button>
            <button
              className="win-btn win-btn-close"
              data-tv-focus
              aria-label="Fermer"
              onClick={() => electronRef.current?.windowClose()}
            >
              <X size={16} />
            </button>
          </div>
        )}
      </div>

      <div className="toolbar">
        <button
          className="icon-btn tool-desktop"
          data-tv-focus
          onClick={() => {
            handleBack();
          }}
          disabled={
            !activeTab ||
            (isInternal(activeTab.url) &&
              !activeTab.canGoBack &&
              screenStackRef.current.length <= 1)
          }
          aria-label="Retour"
        >
          <ChevronLeft size={21} />
        </button>
        <button
          className="icon-btn tool-desktop"
          data-tv-focus
          onClick={goForward}
          disabled={!activeTab?.canGoForward}
          aria-label="Suivant"
        >
          <ChevronRight size={21} />
        </button>
        <button
          className="icon-btn tool-desktop"
          data-tv-focus
          onClick={reloadActive}
          aria-label="Rafraîchir"
        >
          {activeTab?.loading ? <X size={19} /> : <RefreshCw size={18} />}
        </button>

        <button
          className="icon-btn"
          data-tv-focus
          onClick={() => void openInTab(HOME_URL)}
          aria-label="Accueil"
        >
          <Home size={20} />
        </button>

        <form
          className="address-wrap"
          onSubmit={(e) => {
            e.preventDefault();
            setAddressEditing(false);
            addressRef.current?.blur();
            void navigateActive(addressDraft);
          }}
        >
          <input
            ref={addressRef}
            className="address-input"
            placeholder="Rechercher"
            value={addressDraft}
            onChange={(e) => {
              setAddressDraft(e.target.value);
              setAddressEditing(true);
            }}
            onFocus={(e) => {
              setAddressEditing(true);
              if (justClearedRef.current) {
                justClearedRef.current = false;
              } else if (activeTab && !isInternal(activeTab.url)) {
                setAddressDraft(activeTab.url);
              }
              requestAnimationFrame(() => e.currentTarget.select());
              window.setTimeout(() => {
                try {
                  e.currentTarget.select();
                } catch {
                }
              }, 80);
            }}
            onBlur={() => setAddressEditing(false)}
            aria-label="Barre d'adresse"
          />
          {addressDraft.length > 0 && (
            <button
              type="button"
              className="icon-btn"
              style={{ width: 30, height: 30 }}
              aria-label="Effacer"
              onMouseDown={(e) => {
                e.preventDefault();
                justClearedRef.current = true;
                setAddressDraft('');
                addressRef.current?.focus();
              }}
              onClick={() => {
                justClearedRef.current = true;
                setAddressDraft('');
                addressRef.current?.focus();
              }}
            >
              <X size={16} />
            </button>
          )}
          {addressDraft && !isInternal(addressDraft) && (
            <button
              type="button"
              className="icon-btn hide-mobile"
              style={{ width: 30, height: 30 }}
              onClick={toggleBookmark}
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
          aria-label="Afficher les onglets ouverts"
        >
          <span className="tabs-count-badge">{tabs.length}</span>
        </button>

        <button
          className="icon-btn"
          data-tv-focus
          onClick={() => void openInTab(HOME_URL)}
          aria-label="Nouvel onglet"
        >
          <Plus size={21} />
        </button>

        {showAlarmButton && (
          <button
            className="icon-btn"
            data-tv-focus
            onClick={openAlarmForCurrent}
            aria-label="Alerte programme pour cette page"
            title="Alerte programme"
          >
            <AlarmClock size={20} />
          </button>
        )}

        <button
          className={`icon-btn vpn-btn ${tunnelStatus.connected ? 'on' : ''}`}
          data-tv-focus
          onClick={() => setVpnOpen((v) => !v)}
          aria-label="VPN privé"
        >
          {tunnelStatus.connected ? <ShieldCheck size={20} /> : <Shield size={20} />}
        </button>

        <button
          className="icon-btn"
          data-tv-focus
          onClick={() => setPanel('menu')}
          aria-label="Menu"
        >
          <MoreVertical size={21} />
        </button>
      </div>

      {loadPct !== null && (
        <div className="loading-bar" style={{ width: `${loadPct}%` }} />
      )}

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

      {mirrorChipHosts.length > 0 && (
        <div className="mirror-chips">
          <span className="mirror-chips-label">Autres domaines :</span>
          {mirrorChipHosts.map((h) => (
            <button
              key={h}
              type="button"
              className="mirror-chip"
              data-tv-focus
              onClick={() => switchMirrorHost(h)}
            >
              {h}
            </button>
          ))}
        </div>
      )}

      <div className="content-area" ref={contentRef}>
        {renderContent()}
      </div>


      {panel === 'menu' && (
        <MenuSheet
          canGoBack={!!activeTab?.canGoBack}
          canGoForward={!!activeTab?.canGoForward}
          isBookmarked={isBookmarked}
          streamCount={streams.filter((x) => x.pageUrl === activeTab?.url).length}
          downloadCount={activeDownloads}
          onBack={() => {
            setPanel(null);
            handleBack(true);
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
          onAlarms={() => {
            setAlarmDraft(null);
            setPanel('alarms');
          }}
          alarmCount={alarms.filter((a) => !a.notified && a.startAt > Date.now()).length}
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
                onCreateAlarm={(s) => {
                  setAlarmDraft({
                    title: s.title || hostOf(s.pageUrl || s.url),
                    streamUrl: s.url,
                    pageUrl: s.pageUrl
                  });
                  setPanel('alarms');
                }}
                onClear={() => {
                  setStreams([]);
                  saveJson('roost.streams.manual', []);
                }}
                onClose={() => setPanel(null)}
              />
            )}
            {panel === 'alarms' && (
              <AlarmsPanel
                alarms={alarms}
                draft={alarmDraft}
                enabled={alarmsEnabled}
                onAdd={addAlarm}
                onRemove={removeAlarm}
                onClearPast={() =>
                  setAlarms((prev) =>
                    prev.filter((a) => !a.notified && a.startAt > Date.now())
                  )
                }
                onToggleEnabled={(on) => updateSettings({ alarmsEnabled: on })}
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
                onDeleteEntry={(id) =>
                  setHistory((h) => h.filter((e) => e.id !== id))
                }
                onClose={() => setPanel(null)}
              />
            )}
          </aside>
        </>
      )}

      {dueBanner && (
        <div className="alarm-banner" role="alertdialog" aria-label="Alerte programme">
          <span className="alarm-banner-ico">
            <AlarmClock size={22} />
          </span>
          <span className="alarm-banner-text">
            <strong>C'est l'heure de «&nbsp;{dueBanner.title}&nbsp;»</strong>
            {dueBanner.channelLabel && <span> — {dueBanner.channelLabel}</span>}
          </span>
          <button className="primary-btn" data-tv-focus onClick={() => watchAlarmNow(dueBanner)}>
            Regarder
          </button>
          <button className="mini-btn" data-tv-focus onClick={() => setDueBanner(null)}>
            Annuler
          </button>
        </div>
      )}

      {siteAlert && (
        <div className="alarm-banner site-alert-banner" role="alertdialog" aria-label="Notification de site">
          <span className="alarm-banner-ico">
            <Bell size={22} />
          </span>
          <span className="alarm-banner-text">
            <strong>{siteAlert.title}</strong>
            {siteAlert.body && <span> — {siteAlert.body}</span>}
          </span>
          {siteAlert.pageUrl && (
            <button
              className="primary-btn"
              data-tv-focus
              onClick={() => {
                const u = siteAlert.pageUrl;
                setSiteAlert(null);
                void navigateActive(u);
              }}
            >
              Ouvrir
            </button>
          )}
          <button
            className="mini-btn"
            data-tv-focus
            aria-label="Fermer la notification"
            onClick={() => setSiteAlert(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {mirrorFailed && activeTab && mirrorFailed.tabId === activeTab.id && (
        <div className="mirror-failed" role="alertdialog" aria-label="Domaine injoignable">
          <div className="mirror-failed-title">Domaine injoignable</div>
          <div className="mirror-failed-url">{hostOf(mirrorFailed.url)}</div>
          <div className="mirror-failed-actions">
            {mirrorHostsFor(hostOf(mirrorFailed.url))
              .filter((h) => h !== hostOf(mirrorFailed.url))
              .map((h) => (
                <button
                  key={h}
                  className="primary-btn"
                  data-tv-focus
                  onClick={() => {
                    try {
                      const u = new URL(mirrorFailed.url);
                      u.hostname = h;
                      const nextUrl = u.toString();
                      mirrorTriedRef.current.add(
                        `${mirrorFailed.tabId}|${h}|${u.pathname}${u.search}`
                      );
                      mirrorBusyRef.current.set(mirrorFailed.tabId, Date.now());
                      const tabId = mirrorFailed.tabId;
                      setMirrorFailed(null);
                      showToast(`Bascule vers ${h}`);
                      if (electronRef.current) {
                        void electronRef.current.navigate(tabId, nextUrl).catch(() => undefined);
                      } else if (nativeRef.current) {
                        void nativeRef.current
                          .navigateTab({ id: tabId, url: nextUrl })
                          .catch(() => undefined);
                      }
                    } catch {
                      /* ignore */
                    }
                  }}
                >
                  Essayer {h}
                </button>
              ))}
            <button
              className="mini-btn"
              data-tv-focus
              onClick={() => setMirrorFailed(null)}
            >
              Fermer
            </button>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}


function HomePage(props: {
  onOpen: (url: string) => void;
  onShowHistory: () => void;
  history: HistoryEntry[];
  bookmarks: BookmarkType[];
  onDeleteHistoryEntry: (id: string) => void;
  onRemoveTile: (t: { bookmarkId?: string; host: string }) => void;
}) {
  const pressTimerRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);
  const clearTilePress = () => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };
  if (props.history.length === 0 && props.bookmarks.length === 0) {
    // Accueil vide : logo + nom en arrière-plan, discret. Dès qu'il y a
    // des favoris ou de l'historique, les listes prennent toute la place
    // et le logo disparaît (non perturbant pour le contenu).
    return (
      <div className="home-empty">
        <img className="home-empty-logo" src={logoUrl} alt="" />
        <div className="home-empty-name">ROOST</div>
      </div>
    );
  }

  const bookmarkUrls = new Set(props.bookmarks.map((b) => b.url));
  const tiles: Array<{
    key: string;
    url: string;
    favicon?: string;
    label: string;
    bookmarkId?: string;
    host: string;
  }> = [
    ...props.bookmarks.map((b) => ({
      key: b.id,
      url: b.url,
      favicon: b.favicon,
      label: hostOf(b.url),
      bookmarkId: b.id,
      host: hostOf(b.url)
    })),
    ...frequentSites(props.history, 10)
      .filter((f) => !bookmarkUrls.has(f.url))
      .map((f) => ({
        key: `freq-${f.host}`,
        url: f.url,
        favicon: f.favicon,
        label: f.host,
        host: f.host
      }))
  ].slice(0, 10);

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
        </div>
        <div className="dash-grid">
          {tiles.map((t) => (
            <div key={t.key} className="dash-item">
              <button
                className="dash-tile"
                data-tv-focus
                onClick={() => {
                  if (longPressedRef.current) {
                    longPressedRef.current = false;
                    return;
                  }
                  props.onOpen(t.url);
                }}
                onPointerDown={() => {
                  clearTilePress();
                  longPressedRef.current = false;
                  pressTimerRef.current = window.setTimeout(() => {
                    longPressedRef.current = true;
                    props.onRemoveTile({ bookmarkId: t.bookmarkId, host: t.host });
                  }, 550);
                }}
                onPointerUp={clearTilePress}
                onPointerLeave={clearTilePress}
                onPointerCancel={clearTilePress}
                onContextMenu={(e) => {
                  e.preventDefault();
                  props.onRemoveTile({ bookmarkId: t.bookmarkId, host: t.host });
                }}
              >
                <SiteAvatar url={t.url} favicon={t.favicon} size={44} round={false} />
              </button>
              <button
                type="button"
                className="dash-del"
                aria-label={`Supprimer ${t.label}`}
                data-tv-focus
                onClick={(e) => {
                  e.stopPropagation();
                  props.onRemoveTile({ bookmarkId: t.bookmarkId, host: t.host });
                }}
              >
                <X size={13} />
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
                <div key={h.id} className="list-row">
                  <button
                    className="row-open"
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
                  <button
                    className="icon-btn row-del"
                    style={{ width: 36, height: 36 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onDeleteHistoryEntry(h.id);
                    }}
                    aria-label="Supprimer cette entrée"
                    data-tv-focus
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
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

const TUNNEL_MODES: Array<{ mode: TunnelMode; label: string }> = [
  { mode: 'off', label: 'Désactivé' },
  { mode: 'wireguard', label: 'VPN privé WireGuard' },
  { mode: 'http', label: 'Proxy HTTP' },
  { mode: 'socks5', label: 'SOCKS5' },
  { mode: 'relay', label: 'Relais ROOST' }
];

function SettingsPanel(props: {
  settings: BrowserSettings;
  onChange: (p: Partial<BrowserSettings>) => void;
  tunnelStatus: TunnelStatus;
  onClose: () => void;
}) {
  const { settings, onChange } = props;
  const t = settings.tunnel;
  const [nativeVersion, setNativeVersion] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void getNativeVersion().then((v) => {
      if (alive) setNativeVersion(v);
    });
    return () => {
      alive = false;
    };
  }, []);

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
            on={settings.tvMode}
            onToggle={() => onChange({ tvMode: !settings.tvMode })}
          />
          <div className="setting-row">
            <div className="setting-text">
              <div className="setting-title">Version Android (native)</div>
              <div className="setting-desc">
                {nativeVersion
                  ? `Installée : ${nativeVersion} — comparez avec le numéro sur le site. Si un ancien numéro reste affiché, désinstallez l'app puis réinstallez depuis le site.`
                  : isNativePlatform()
                    ? 'Version native introuvable : l’APK installé est probablement trop ancien pour indiquer sa version. Désinstallez ROOST puis réinstallez la dernière version depuis le site.'
                    : 'Non disponible sur cette plateforme.'}
              </div>
            </div>
          </div>
        </div>

        <div className="setting-group">
          <h3>Lecture</h3>
          <SettingRow
            title="Lecture automatique"
            on={settings.autoplay}
            onToggle={() => onChange({ autoplay: !settings.autoplay })}
          />
          <SettingRow
            title="Garder l'écran allumé"
            on={settings.keepAwake}
            onToggle={() => onChange({ keepAwake: !settings.keepAwake })}
          />
          <SettingRow
            title="Reconnexion automatique"
            on={settings.autoReconnect}
            onToggle={() => onChange({ autoReconnect: !settings.autoReconnect })}
          />
        </div>

        <div className="setting-group">
          <h3>Navigateur</h3>
          <SettingRow
            title="Alertes programme"
            on={settings.alarmsEnabled !== false}
            onToggle={() => onChange({ alarmsEnabled: settings.alarmsEnabled === false })}
          />
          <SettingRow
            title="En-têtes CSP / X-Frame-Options"
            on={settings.stripCsp}
            onToggle={() => onChange({ stripCsp: !settings.stripCsp })}
          />
          <SettingRow
            title="Injection CORS"
            on={settings.injectCors}
            onToggle={() => onChange({ injectCors: !settings.injectCors })}
          />
          <SettingRow
            title="Ignorer les erreurs de certificat"
            on={settings.ignoreCertificateErrors}
            onToggle={() =>
              onChange({ ignoreCertificateErrors: !settings.ignoreCertificateErrors })
            }
          />
          <SettingRow
            title="Bloquer les publicités"
            on={settings.blockAds}
            onToggle={() => onChange({ blockAds: !settings.blockAds })}
          />
          <SettingRow
            title="Autoriser les flux HTTP non chiffrés"
            desc="Laisse les pages HTTPS charger leurs flux vidéo en http (sites de streaming). Sur ordinateur, redémarrez l'app après changement."
            on={settings.allowMixedContent}
            onToggle={() =>
              onChange({ allowMixedContent: !settings.allowMixedContent })
            }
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
                      onChange={(e) => onChange({ tunnel: { ...t, key: e.target.value } })}
                      data-tv-focus
                    />
                  </div>
                )}
              </div>
              {t.mode === 'relay' && (
                <SettingRow
                  title="TLS"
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

      </div>
    </>
  );
}

function StreamsPanel(props: {
  streams: DetectedStream[];
  onPlay: (s: DetectedStream) => void;
  onCreateAlarm: (s: DetectedStream) => void;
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
                  <button
                    className="icon-btn"
                    data-tv-focus
                    aria-label="Créer une alerte pour ce flux"
                    title="Alerte au début du programme"
                    onClick={() => props.onCreateAlarm(s)}
                  >
                    <AlarmClock size={16} />
                  </button>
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

function AlarmsPanel(props: {
  alarms: ProgramAlarm[];
  draft: { title?: string; streamUrl?: string; pageUrl?: string } | null;
  enabled: boolean;
  onAdd: (alarm: ProgramAlarm) => void;
  onRemove: (id: string) => void;
  onClearPast: () => void;
  onToggleEnabled: (on: boolean) => void;
  onClose: () => void;
}) {
  const defaultWhen = () => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    d.setSeconds(0, 0);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const [title, setTitle] = useState(props.draft?.title ?? '');
  const [channelLabel, setChannelLabel] = useState('');
  const [when, setWhen] = useState(defaultWhen);
  const [streamUrl, setStreamUrl] = useState(props.draft?.streamUrl ?? '');
  const [formError, setFormError] = useState<string | null>(null);

  const sorted = [...props.alarms].sort((a, b) => a.startAt - b.startAt);
  const now = Date.now();
  const hasPast = sorted.some((a) => a.notified || a.startAt <= now);

  const fmtDate = (ts: number) =>
    new Date(ts).toLocaleString('fr-FR', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });

  const submit = () => {
    const startAt = new Date(when).getTime();
    if (!title.trim()) {
      setFormError('Donnez un titre au programme (ex. le nom de l’émission).');
      return;
    }
    if (!Number.isFinite(startAt)) {
      setFormError('Choisissez une date et une heure de début valides.');
      return;
    }
    if (!streamUrl.trim()) {
      setFormError('Indiquez le flux de la chaîne à ouvrir quand l’alerte sonne (utilisez le bouton horloge dans « Flux détectés »).');
      return;
    }
    setFormError(null);
    props.onAdd({
      id: uid(),
      title: title.trim(),
      channelLabel: channelLabel.trim(),
      startAt,
      streamUrl: streamUrl.trim(),
      pageUrl: props.draft?.pageUrl ?? '',
      createdAt: Date.now()
    });
    setTitle('');
    setChannelLabel('');
    setStreamUrl('');
  };

  return (
    <>
      <PanelHeader title="Alertes programme" onBack={props.onClose} />
      <div className="drawer-body">
        <div className="setting-group">
          <SettingRow
            title="Alertes activées"
            on={props.enabled}
            onToggle={() => props.onToggleEnabled(!props.enabled)}
          />
        </div>

        <div className="alarm-form">
          <h3>Nouvelle alerte</h3>
          <label className="alarm-field">
            <span>Programme</span>
            <input
              className="alarm-input"
              data-tv-focus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex. Journal de 20h"
            />
          </label>
          <label className="alarm-field">
            <span>Chaîne (optionnel)</span>
            <input
              className="alarm-input"
              data-tv-focus
              value={channelLabel}
              onChange={(e) => setChannelLabel(e.target.value)}
              placeholder="Ex. 6TER"
            />
          </label>
          <label className="alarm-field">
            <span>Début du programme</span>
            <input
              className="alarm-input"
              data-tv-focus
              type="datetime-local"
              value={when}
              onChange={(e) => setWhen(e.target.value)}
            />
          </label>
          <label className="alarm-field">
            <span>Flux à ouvrir</span>
            <input
              className="alarm-input"
              data-tv-focus
              value={streamUrl}
              onChange={(e) => setStreamUrl(e.target.value)}
              placeholder="Adresse du flux (.m3u8, .mpd…)"
            />
          </label>
          {formError && <p className="alarm-form-error">{formError}</p>}
          <button className="primary-btn" data-tv-focus onClick={submit}>
            <AlarmClock size={16} /> Créer l’alerte
          </button>
          <p className="empty-note alarm-help">
            Au début du programme : silencieux si vous regardez déjà cette chaîne,
            bannière dans l’app si vous regardez autre chose, notification système
            si l’app est fermée.
          </p>
        </div>

        {sorted.length === 0 ? (
          <div className="empty-note">Aucune alerte programme.</div>
        ) : (
          <>
            <div className="list-panel recent-card">
              {sorted.map((a) => {
                const past = a.notified === true || a.startAt <= now;
                return (
                  <div key={a.id} className={`list-row alarm-row${past ? ' is-past' : ''}`}>
                    <span className="kind-badge">
                      <AlarmClock size={13} />
                    </span>
                    <span className="row-main">
                      <span className="row-title">{a.title}</span>
                      <br />
                      <span className="row-sub">
                        {fmtDate(a.startAt)}
                        {a.channelLabel ? ` — ${a.channelLabel}` : ''}
                        {past ? ' · passée' : ''}
                      </span>
                    </span>
                    <button
                      className="icon-btn"
                      data-tv-focus
                      aria-label="Supprimer l’alerte"
                      onClick={() => props.onRemove(a.id)}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                );
              })}
            </div>
            {hasPast && (
              <button className="danger-btn" style={{ marginTop: 14 }} data-tv-focus onClick={props.onClearPast}>
                <Trash2 size={15} /> Nettoyer les alertes passées
              </button>
            )}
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
  onDeleteEntry: (id: string) => void;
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
                    <div key={h.id} className="list-row">
                      <button
                        className="row-open"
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
                      <button
                        className="icon-btn row-del"
                        style={{ width: 36, height: 36 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onDeleteEntry(h.id);
                        }}
                        aria-label="Supprimer cette entrée"
                        data-tv-focus
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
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
  onAlarms: () => void;
  alarmCount: number;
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
          <Row
            icon={<AlarmClock size={22} />}
            label="Alertes programme"
            badge={props.alarmCount}
            onClick={props.onAlarms}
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
      </div>
    </div>
  );
}

export { isNativePlatform, Tv };
