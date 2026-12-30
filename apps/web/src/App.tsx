import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  Globe,
  History,
  Home,
  Loader2,
  Lock,
  Music,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Shield,
  ShieldCheck,
  Star,
  Trash2,
  Tv,
  Unlock,
  Video,
  X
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

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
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
  const radius = round ? '50%' : '12px';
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

type Panel = 'settings' | 'streams' | 'downloads' | 'history' | null;

export default function App() {
  const electronRef = useRef<ElectronBridge | null>(getElectronBridge());
  const nativeRef = useRef(getNativePlugin());
  const addressRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  const [tabs, setTabs] = useState<RoostTab[]>(() => [makeHomeTab()]);
  const [activeTabId, setActiveTabId] = useState<string>('');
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
  const [manualStream, setManualStream] = useState('');
  const [iframeNonces, setIframeNonces] = useState<Record<string, number>>({});

  const lastSettingsJsonRef = useRef<string>('');
  const lastUrlByTabRef = useRef<Record<string, string>>({});
  const toastTimerRef = useRef<number | null>(null);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  /* ---------- Persistance locale ---------- */
  useEffect(() => saveJson('roost.settings', settings), [settings]);
  useEffect(() => saveJson('roost.bookmarks', bookmarks), [bookmarks]);
  useEffect(() => saveJson('roost.history', history), [history]);

  /* ---------- Mode TV : classe CSS globale ---------- */
  useEffect(() => {
    document.body.classList.toggle('tv-mode', settings.tvMode);
    return () => document.body.classList.remove('tv-mode');
  }, [settings.tvMode]);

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
      const prevUrl = lastUrlByTabRef.current[updated.id];
      if (
        updated.url &&
        !isInternal(updated.url) &&
        prevUrl !== updated.url
      ) {
        lastUrlByTabRef.current[updated.id] = updated.url;
        setHistory((h) =>
          [
            {
              id: uid('hist'),
              title: updated.title || updated.url,
              url: updated.url,
              favicon: updated.favicon,
              visitedAt: Date.now()
            },
            ...h.filter((e) => e.url !== updated.url)
          ].slice(0, 300)
        );
      } else if (updated.favicon && updated.url && !isInternal(updated.url)) {
        // Favicon reçu après la navigation : l'associer à l'entrée d'historique.
        setHistory((h) =>
          h.map((e) =>
            e.url === updated.url && !e.favicon
              ? { ...e, favicon: updated.favicon }
              : e
          )
        );
      }
    };

    const handleStream = (s: DetectedStream) => {
      setStreams((prev) => {
        if (prev.some((x) => x.url === s.url)) return prev;
        return [s, ...prev].slice(0, 100);
      });
      showToast(`Flux ${s.kind.toUpperCase()} détecté — ouvrez le panneau Flux pour le lire.`);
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
    }

    return () => cleanups.forEach((fn) => fn());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- Géométrie de la vue native ---------- */
  const getBounds = useCallback((): ViewBounds => {
    const el = contentRef.current;
    if (!el) return { x: 0, y: 0, width: 0, height: 0 };
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height)
    };
  }, []);

  const syncNativeView = useCallback(
    async (tab: RoostTab) => {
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
    const onResize = () => {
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

  /* ---------- Navigation ---------- */
  const openInTab = useCallback(
    async (rawUrl: string, activate = true): Promise<string> => {
      const url = normalizeUrl(rawUrl);
      jlog(`openInTab ${url}`);
      const tab: RoostTab = {
        id: uid('tab'),
        url,
        title: isInternal(url) ? 'ROOST' : url,
        loading: !isInternal(url),
        canGoBack: false,
        canGoForward: false
      };
      setTabs((prev) => {
        const next = [...prev, tab];
        return next.length > settings.maxTabs ? next.slice(next.length - settings.maxTabs) : next;
      });
      if (activate) setActiveTabId(tab.id);

      if (!isInternal(url)) {
        if (electronRef.current) {
          await electronRef.current.createTab(tab.id, url).catch(() => undefined);
        } else if (nativeRef.current) {
          const res = await nativeRef.current
            .createTab({ id: tab.id, url, ...getBounds() })
            .catch(() => null);
          jlog(`createTab natif ok=${res?.ok}`);
          if (res && res.ok === false) {
            showToast(
              "Impossible d'ouvrir la page : moteur WebView indisponible sur cet appareil ?"
            );
          }
        }
      }
      return tab.id;
    },
    [settings.maxTabs, getBounds]
  );
  const openInTabRef = useRef(openInTab);
  openInTabRef.current = openInTab;

  const navigateActive = useCallback(
    async (raw: string) => {
      const url = normalizeUrl(raw);
      jlog(`navigateActive ${url}`);
      if (!activeTab) {
        await openInTab(url);
        return;
      }
      if (isInternal(activeTab.url)) {
        await openInTab(url);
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
    [activeTab, openInTab]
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

  const openManualStream = useCallback(
    async (raw: string) => {
      const value = raw.trim();
      if (!value) return;
      let url = value;
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) url = `https://${value}`;
      const kind = detectMediaKind(url) ?? 'video';
      const stream: DetectedStream = {
        id: uid('stream'),
        url,
        pageUrl: url,
        kind,
        title: url,
        detectedAt: Date.now()
      };
      setStreams((prev) => {
        const next = [stream, ...prev.filter((s) => s.url !== url)].slice(0, 100);
        saveJson('roost.streams.manual', next);
        return next;
      });
      await openStreamInPlayer(stream);
      setManualStream('');
    },
    [openStreamInPlayer]
  );

  /* ---------- Barre d'adresse synchronisée ---------- */
  useEffect(() => {
    if (!addressEditing && activeTab) {
      setAddressDraft(activeTab.url === HOME_URL ? '' : activeTab.url);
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
          onOpenStream={(raw) => void openManualStream(raw)}
          onAddShortcut={(raw) => {
            const url = normalizeUrl(raw);
            if (isInternal(url)) return;
            setBookmarks((prev) =>
              prev.some((b) => b.url === url)
                ? prev
                : [
                    { id: uid('bm'), title: hostOf(url), url, createdAt: Date.now() },
                    ...prev
                  ]
            );
          }}
          onRemoveShortcut={(id) =>
            setBookmarks((prev) => prev.filter((b) => b.id !== id))
          }
          history={history}
          bookmarks={bookmarks}
          streams={streams}
          onPlayStream={(s) => void openStreamInPlayer(s)}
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
    <div className="app">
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
        <button
          className="icon-btn"
          data-tv-focus
          onClick={goBack}
          disabled={!activeTab?.canGoBack}
          title="Précédent"
          aria-label="Précédent"
        >
          <ChevronLeft size={21} />
        </button>
        <button
          className="icon-btn hide-small"
          data-tv-focus
          onClick={goForward}
          disabled={!activeTab?.canGoForward}
          title="Suivant"
          aria-label="Suivant"
        >
          <ChevronRight size={21} />
        </button>
        <button
          className="icon-btn"
          data-tv-focus
          onClick={reloadActive}
          title="Actualiser (Ctrl+R)"
          aria-label="Actualiser"
        >
          {activeTab?.loading ? <X size={19} /> : <RefreshCw size={18} />}
        </button>
        <button
          className="icon-btn hide-small"
          data-tv-focus
          onClick={() => void openInTab(HOME_URL)}
          title="Accueil ROOST"
          aria-label="Accueil"
        >
          <Home size={19} />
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
            placeholder="Rechercher ou saisir une adresse, un lien .m3u8 / .mpd…"
            onChange={(e) => {
              setAddressDraft(e.target.value);
              setAddressEditing(true);
            }}
            onFocus={(e) => {
              setAddressEditing(true);
              e.currentTarget.select();
            }}
            onBlur={() => setAddressEditing(false)}
            aria-label="Barre d'adresse"
          />
          {addressDraft && !isInternal(addressDraft) && (
            <button
              type="button"
              className="icon-btn"
              style={{ width: 30, height: 30 }}
              onClick={toggleBookmark}
              title={isBookmarked ? 'Retirer des favoris' : 'Ajouter aux favoris'}
              aria-label="Favori"
            >
              <Star size={17} fill={isBookmarked ? 'currentColor' : 'none'} />
            </button>
          )}
        </form>

        <button
          className={`tunnel-pill ${tunnelStatus.connected ? 'on' : ''} ${
            settings.tunnel.mode !== 'off' && !tunnelStatus.connected ? 'connecting' : ''
          }`}
          data-tv-focus
          onClick={() => setPanel('settings')}
          title={tunnelStatus.detail}
        >
          {tunnelStatus.connected ? <ShieldCheck size={16} /> : <Shield size={16} />}
          <span className="tunnel-label">
            {settings.tunnel.mode === 'off'
              ? 'Tunnel'
              : tunnelStatus.connected
                ? 'Tunnel actif'
                : 'Tunnel…'}
          </span>
        </button>

        <button
          className={`icon-btn ${streams.length > 0 ? 'active-tool' : ''}`}
          data-tv-focus
          onClick={() => setPanel('streams')}
          title="Flux détectés"
          aria-label="Flux détectés"
        >
          <Radio size={20} />
        </button>
        <button
          className="icon-btn"
          data-tv-focus
          onClick={() => setPanel('downloads')}
          title="Téléchargements"
          aria-label="Téléchargements"
          style={{ position: 'relative' }}
        >
          <Download size={20} />
          {activeDownloads > 0 && (
            <span
              style={{
                position: 'absolute',
                top: 2,
                right: 2,
                background: 'var(--accent)',
                color: '#fff',
                fontSize: 10,
                fontWeight: 700,
                borderRadius: 9,
                padding: '1px 5px'
              }}
            >
              {activeDownloads}
            </span>
          )}
        </button>
        <button
          className="icon-btn"
          data-tv-focus
          onClick={() => setPanel('history')}
          title="Historique & favoris"
          aria-label="Historique"
        >
          <History size={20} />
        </button>
        <button
          className="icon-btn"
          data-tv-focus
          onClick={() => setPanel('settings')}
          title="Réglages"
          aria-label="Réglages"
        >
          <SettingsIcon size={20} />
        </button>
      </div>

      {activeTab?.loading && <div className="loading-bar" />}

      {/* Contenu */}
      <div className="content-area" ref={contentRef}>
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
      {panel && (
        <>
          <div className="drawer-backdrop" onClick={() => setPanel(null)} />
          <aside className="drawer" role="dialog" aria-label={panel}>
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
                manual={manualStream}
                onManualChange={setManualStream}
                onAddManual={() => void openManualStream(manualStream)}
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
            {panel === 'history' && (
              <HistoryPanel
                history={history}
                bookmarks={bookmarks}
                onOpen={(u) => {
                  void openInTab(u);
                  setPanel(null);
                }}
                onRemoveBookmark={(id) =>
                  setBookmarks((prev) => prev.filter((b) => b.id !== id))
                }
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
  onOpenStream: (raw: string) => void;
  onAddShortcut: (url: string) => void;
  onRemoveShortcut: (id: string) => void;
  history: HistoryEntry[];
  bookmarks: BookmarkType[];
  streams: DetectedStream[];
  onPlayStream: (s: DetectedStream) => void;
}) {
  const [query, setQuery] = useState('');
  const [streamUrl, setStreamUrl] = useState('');
  const [addingShortcut, setAddingShortcut] = useState(false);
  const [shortcutUrl, setShortcutUrl] = useState('');

  const frequent = frequentSites(props.history);
  const recentGroups = groupHistory(props.history).map((g) => ({
    ...g,
    entries: g.entries.slice(0, 4)
  }));

  return (
    <div className="home-page">
      <div className="home-hero compact">
        <h1>ROOST</h1>
        <form
          className="home-search"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) props.onOpen(query.trim());
          }}
        >
          <Search size={19} style={{ color: 'var(--text-dim)', flexShrink: 0 }} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Rechercher sur le web ou saisir une adresse…"
            data-tv-focus
            aria-label="Recherche"
          />
          <button type="submit" className="primary-btn" data-tv-focus>
            Aller
          </button>
        </form>
      </div>

      {/* Raccourcis (favoris avec favicons, comme les addons VYPN) */}
      <div className="home-section">
        <div className="home-section-head">
          <Star size={14} fill="currentColor" className="label-icon pink" />
          RACCOURCIS
        </div>
        <div className="shortcut-grid">
          {props.bookmarks.map((b) => (
            <div key={b.id} className="shortcut-item">
              <button
                className="shortcut-circle"
                data-tv-focus
                onClick={() => props.onOpen(b.url)}
                title={b.title || b.url}
              >
                <SiteAvatar url={b.url} favicon={b.favicon} size={62} />
              </button>
              <span className="shortcut-label">{hostOf(b.url).toUpperCase()}</span>
              <button
                className="shortcut-remove"
                onClick={() => props.onRemoveShortcut(b.id)}
                aria-label="Retirer le raccourci"
                title="Retirer le raccourci"
              >
                <X size={12} />
              </button>
            </div>
          ))}
          <div className="shortcut-item">
            <button
              className="shortcut-circle add"
              data-tv-focus
              onClick={() => setAddingShortcut((v) => !v)}
              title="Ajouter un raccourci"
              aria-label="Ajouter un raccourci"
            >
              <Plus size={26} />
            </button>
            <span className="shortcut-label">AJOUTER</span>
          </div>
        </div>
        {addingShortcut && (
          <form
            className="stream-form"
            style={{ marginTop: 16 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (shortcutUrl.trim()) {
                props.onAddShortcut(shortcutUrl.trim());
                setShortcutUrl('');
                setAddingShortcut(false);
              }
            }}
          >
            <input
              value={shortcutUrl}
              onChange={(e) => setShortcutUrl(e.target.value)}
              placeholder="Adresse du site (ex : huhu.to)"
              data-tv-focus
              aria-label="Adresse du raccourci"
            />
            <button type="submit" className="primary-btn" data-tv-focus>
              <Plus size={15} /> Ajouter
            </button>
          </form>
        )}
        {props.bookmarks.length === 0 && !addingShortcut && (
          <p className="home-hint">
            Ajoutez vos sites préférés avec le bouton « + » : ils apparaîtront ici
            avec leur icône, comme les addons de VYPN.
          </p>
        )}
      </div>

      {/* Continuer à regarder (flux détectés) */}
      {props.streams.length > 0 && (
        <div className="home-section">
          <div className="home-section-head">
            <Clock size={14} className="label-icon" />
            CONTINUER À REGARDER
          </div>
          <div className="continue-row">
            {props.streams.slice(0, 8).map((st) => (
              <button
                key={st.id}
                className="continue-card"
                data-tv-focus
                onClick={() => props.onPlayStream(st)}
                title={st.url}
              >
                <span className={`continue-thumb kind-${st.kind}`}>
                  {streamKindIcon(st.kind)}
                  <span className="continue-kind">{st.kind.toUpperCase()}</span>
                </span>
                <span className="continue-title">
                  {st.title && st.title !== st.url
                    ? st.title
                    : hostOf(st.pageUrl || st.url)}
                </span>
                <span className="continue-sub">
                  {st.kind === 'hls'
                    ? 'Flux HLS'
                    : st.kind === 'dash'
                      ? 'Flux DASH'
                      : st.kind === 'audio'
                        ? 'Audio'
                        : 'Vidéo'}{' '}
                  · {formatHistoryTime(st.detectedAt)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Lire un flux directement */}
      <div className="home-section">
        <div className="home-section-head">
          <Play size={14} fill="currentColor" className="label-icon" />
          LIRE UN FLUX DIRECTEMENT
        </div>
        <form
          className="stream-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (streamUrl.trim()) props.onOpenStream(streamUrl.trim());
          }}
        >
          <input
            value={streamUrl}
            onChange={(e) => setStreamUrl(e.target.value)}
            placeholder="Collez un lien .m3u8 (HLS), .mpd (DASH), .mp4, .mp3…"
            data-tv-focus
            aria-label="URL du flux"
          />
          <button type="submit" className="primary-btn" data-tv-focus>
            <Play size={16} /> Lire
          </button>
        </form>
      </div>

      {/* Sites fréquents (déduits de l'historique, avec favicons) */}
      {frequent.length > 0 && (
        <div className="home-section">
          <div className="home-section-head">
            <Globe size={14} className="label-icon" />
            SITES FRÉQUENTS
          </div>
          <div className="shortcut-grid">
            {frequent.map((f) => (
              <div key={f.host} className="shortcut-item">
                <button
                  className="shortcut-circle"
                  data-tv-focus
                  onClick={() => props.onOpen(f.url)}
                  title={f.url}
                >
                  <SiteAvatar url={f.url} favicon={f.favicon} size={62} />
                </button>
                <span className="shortcut-label">{f.host}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Visités récemment, groupés par période */}
      {props.history.length > 0 && (
        <div className="home-section">
          <div className="home-section-head">
            <Clock size={14} className="label-icon" />
            VISITÉS RÉCEMMENT
          </div>
          {recentGroups.map((g) => (
            <div key={g.label} className="recent-group">
              <div className="recent-group-title">{g.label}</div>
              <div className="list-panel">
                {g.entries.map((h) => (
                  <button
                    key={h.id}
                    className="list-row"
                    data-tv-focus
                    onClick={() => props.onOpen(h.url)}
                  >
                    <SiteAvatar url={h.url} favicon={h.favicon} size={38} round={false} />
                    <span className="row-main">
                      <span className="row-title">{h.title || hostOf(h.url)}</span>
                      <br />
                      <span className="row-sub">{hostOf(h.url)}</span>
                    </span>
                    <span className="row-sub time">{formatHistoryTime(h.visitedAt)}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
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

const TUNNEL_MODES: Array<{
  mode: TunnelMode;
  label: string;
  desc: string;
}> = [
  { mode: 'off', label: 'Désactivé', desc: 'Connexion directe, sans tunnel.' },
  { mode: 'http', label: 'Proxy HTTP', desc: 'Proxy HTTP/HTTPS classique (CONNECT).' },
  { mode: 'socks5', label: 'SOCKS5', desc: 'Proxy SOCKS5 toutes applications du navigateur.' },
  { mode: 'relay', label: 'Relais ROOST', desc: 'Serveur relais auto-hébergé (voir dossier relay).' },
  { mode: 'wireguard', label: 'WireGuard (VPN)', desc: 'Tunnel VPN WireGuard — Android TV & mobile.' }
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
  const platform = isNativePlatform()
    ? 'Android / Android TV'
    : getElectronBridge()
      ? 'Windows / Linux (Electron)'
      : 'Web (démo)';

  return (
    <>
      <div className="drawer-header">
        <h2>Réglages</h2>
        <button className="icon-btn" onClick={props.onClose} data-tv-focus aria-label="Fermer">
          <X size={20} />
        </button>
      </div>
      <div className="drawer-body">
        <p style={{ color: 'var(--text-dim)', fontSize: 12, marginTop: 0 }}>
          Plateforme : <strong style={{ color: 'var(--text)' }}>{platform}</strong>
        </p>

        <div className="setting-group">
          <h3>Contenu mixte & lecture</h3>
          <SettingRow
            title="Contenu mixte autorisé"
            desc="Charge les ressources HTTP (audio, vidéo, scripts) depuis les pages HTTPS, sans les bloquer."
            on={settings.allowMixedContent}
            onToggle={() => onChange({ allowMixedContent: !settings.allowMixedContent })}
          />
          <SettingRow
            title="Retirer les en-têtes CSP / X-Frame-Options"
            desc="Supprime Content-Security-Policy et x-frame-options pour permettre l'embarquement et la lecture des flux tiers."
            on={settings.stripCsp}
            onToggle={() => onChange({ stripCsp: !settings.stripCsp })}
          />
          <SettingRow
            title="Injection CORS"
            desc="Ajoute Access-Control-Allow-Origin: * pour débloquer les appels médias et API inter-origines."
            on={settings.injectCors}
            onToggle={() => onChange({ injectCors: !settings.injectCors })}
          />
          <SettingRow
            title="Ignorer les erreurs de certificat"
            desc="Contourne les erreurs TLS (certificats auto-signés, expirés) des serveurs de flux."
            on={settings.ignoreCertificateErrors}
            onToggle={() =>
              onChange({ ignoreCertificateErrors: !settings.ignoreCertificateErrors })
            }
          />
          <SettingRow
            title="Lecture automatique"
            desc="Lance les flux et médias dès l'ouverture, sans geste utilisateur."
            on={settings.autoplay}
            onToggle={() => onChange({ autoplay: !settings.autoplay })}
          />
          <SettingRow
            title="Bloquer les publicités connues"
            desc="Filtre les hébergeurs publicitaires et de suivi les plus courants."
            on={settings.blockAds}
            onToggle={() => onChange({ blockAds: !settings.blockAds })}
          />
        </div>

        <div className="setting-group">
          <h3>Lecture continue 24/7</h3>
          <SettingRow
            title="Garder l'écran allumé"
            desc="Empêche la mise en veille de l'écran et du processeur pendant la lecture (Wake Lock / powerSaveBlocker)."
            on={settings.keepAwake}
            onToggle={() => onChange({ keepAwake: !settings.keepAwake })}
          />
          <SettingRow
            title="Reconnexion automatique du lecteur"
            desc="En cas de coupure réseau sur un flux, le lecteur réessaie automatiquement avec un délai croissant."
            on={settings.autoReconnect}
            onToggle={() => onChange({ autoReconnect: !settings.autoReconnect })}
          />
          <SettingRow
            title="Mode TV (10 pieds)"
            desc="Interface agrandie pilotable au pavé directionnel et aux touches OK / Retour d'une télécommande."
            on={settings.tvMode}
            onToggle={() => onChange({ tvMode: !settings.tvMode })}
          />
        </div>

        <div className="setting-group">
          <h3>Tunnel / VPN</h3>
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
                  desc="À activer si le relais est derrière un reverse-proxy HTTPS (recommandé hors réseau local)."
                  on={Boolean(t.tls)}
                  onToggle={() => onChange({ tunnel: { ...t, tls: !t.tls } })}
                />
              )}
              <SettingRow
                title="Contourner les adresses locales"
                desc="Les services sur votre réseau local (192.168.x.x, localhost) ne passent pas par le tunnel."
                on={t.bypassLocal !== false}
                onToggle={() => onChange({ tunnel: { ...t, bypassLocal: !(t.bypassLocal !== false) } })}
              />
            </>
          )}

          {t.mode === 'wireguard' && (
            <>
              <label className="field-label" htmlFor="wg-config">
                Configuration WireGuard (.conf)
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
              <p className="setting-desc" style={{ color: 'var(--text-dim)', fontSize: 12 }}>
                Sur Android / Android TV, ROOST démarre le tunnel VPN système (VpnService).
                Sur ordinateur, utilisez « wg-quick up roost » (Linux) ou un client WireGuard,
                puis choisissez le mode Proxy/Relais local si besoin.
              </p>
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
          <p className="setting-desc" style={{ color: 'var(--text-dim)', fontSize: 12 }}>
            Si l'application se ferme ou se comporte mal, générez le journal et
            copiez-le pour l'envoyer au développeur. Il contient les dernières
            opérations (ouvertures d'onglets, erreurs du moteur WebView), sans
            données personnelles.
          </p>
          <button
            className="mini-btn"
            onClick={() => void loadDiagnostic()}
            data-tv-focus
            style={{ marginTop: 8 }}
          >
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
  manual: string;
  onManualChange: (v: string) => void;
  onAddManual: () => void;
  onPlay: (s: DetectedStream) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <div className="drawer-header">
        <h2>Flux détectés</h2>
        <button className="icon-btn" onClick={props.onClose} data-tv-focus aria-label="Fermer">
          <X size={20} />
        </button>
      </div>
      <div className="drawer-body">
        <p style={{ color: 'var(--text-dim)', fontSize: 13, marginTop: 0 }}>
          ROOST détecte automatiquement les flux HLS, DASH, audio et vidéo chargés par les
          pages ouvertes. Cliquez sur « Lire » pour les ouvrir dans le lecteur intégré.
        </p>
        <form
          className="stream-form"
          onSubmit={(e) => {
            e.preventDefault();
            props.onAddManual();
          }}
          style={{ marginBottom: 16 }}
        >
          <input
            value={props.manual}
            onChange={(e) => props.onManualChange(e.target.value)}
            placeholder="Coller manuellement un lien .m3u8 / .mpd / .mp4…"
            data-tv-focus
            aria-label="Lien de flux manuel"
          />
          <button type="submit" className="primary-btn" data-tv-focus>
            <Play size={15} /> Lire
          </button>
        </form>

        {props.streams.length === 0 ? (
          <div className="empty-note">
            Aucun flux pour le moment. Ouvrez une page contenant une vidéo ou une radio :
            les flux apparaîtront ici automatiquement.
          </div>
        ) : (
          <>
            <div className="list-panel">
              {props.streams.map((s) => (
                <div key={s.id} className="list-row">
                  <span className="kind-badge">{s.kind.toUpperCase()}</span>
                  <span className="row-main">
                    <span className="row-title">{s.title || s.url}</span>
                    <br />
                    <span className="row-sub">{s.url}</span>
                    <br />
                    <span className="row-sub">
                      Page : {s.pageUrl} · {new Date(s.detectedAt).toLocaleTimeString('fr-FR')}
                    </span>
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
      <div className="drawer-header">
        <h2>Téléchargements</h2>
        <button className="icon-btn" onClick={props.onClose} data-tv-focus aria-label="Fermer">
          <X size={20} />
        </button>
      </div>
      <div className="drawer-body">
        {props.downloads.length === 0 ? (
          <div className="empty-note">
            Aucun téléchargement. Sur ordinateur et Android TV, les fichiers lancés depuis les
            pages apparaissent ici avec leur progression.
          </div>
        ) : (
          <div className="list-panel">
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

function HistoryPanel(props: {
  history: HistoryEntry[];
  bookmarks: BookmarkType[];
  onOpen: (url: string) => void;
  onRemoveBookmark: (id: string) => void;
  onClearHistory: () => void;
  onClose: () => void;
}) {
  const groups = groupHistory(props.history);
  return (
    <>
      <div className="drawer-header">
        <h2>Historique & favoris</h2>
        <button className="icon-btn" onClick={props.onClose} data-tv-focus aria-label="Fermer">
          <X size={20} />
        </button>
      </div>
      <div className="drawer-body">
        <div className="setting-group">
          <h3>Raccourcis ({props.bookmarks.length})</h3>
          {props.bookmarks.length === 0 ? (
            <div className="empty-note">
              Aucun raccourci. Touchez l'étoile dans la barre d'adresse ou « + Ajouter »
              sur la page d'accueil.
            </div>
          ) : (
            <div className="list-panel">
              {props.bookmarks.map((b) => (
                <div key={b.id} className="list-row">
                  <SiteAvatar url={b.url} favicon={b.favicon} size={36} round={false} />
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
                    style={{ width: 32, height: 32 }}
                    onClick={() => props.onRemoveBookmark(b.id)}
                    aria-label="Retirer le raccourci"
                    data-tv-focus
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="setting-group">
          <h3>Historique ({props.history.length})</h3>
          {props.history.length === 0 ? (
            <div className="empty-note">Aucune page visitée pour le moment.</div>
          ) : (
            <>
              {groups.map((g) => (
                <div key={g.label} className="recent-group">
                  <div className="recent-group-title">{g.label}</div>
                  <div className="list-panel">
                    {g.entries.slice(0, 30).map((h) => (
                      <button
                        key={h.id}
                        className="list-row"
                        data-tv-focus
                        onClick={() => props.onOpen(h.url)}
                      >
                        <SiteAvatar url={h.url} favicon={h.favicon} size={36} round={false} />
                        <span className="row-main">
                          <span className="row-title">{h.title || hostOf(h.url)}</span>
                          <br />
                          <span className="row-sub">{hostOf(h.url)}</span>
                        </span>
                        <span className="row-sub time">{formatHistoryTime(h.visitedAt)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <button className="danger-btn" style={{ marginTop: 14 }} onClick={props.onClearHistory} data-tv-focus>
                <Trash2 size={15} /> Effacer l'historique
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}

export { isNativePlatform, Tv };
