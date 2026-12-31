import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import type { MediaKind } from '@roost/core';
import {
  AlertTriangle,
  AudioLines,
  ChevronLeft,
  Maximize,
  Minimize,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX
} from 'lucide-react';

interface Props {
  url: string;
  kind?: MediaKind | null;
  title?: string;
  autoplay: boolean;
  keepAwake: boolean;
  autoReconnect: boolean;
  onBack: () => void;
  /** Chaîne suivante / précédente (swipe vertical sur le lecteur). */
  onNextStream?: () => void;
  onPreviousStream?: () => void;
  /** Fin de lecture : enchaîner sur le flux suivant si disponible. */
  onEnded?: () => void;
}

const STREAM_ERROR_MSG =
  "Le flux n'a pas pu être lu. Vérifiez votre connexion internet, puis réessayez.";
const LOAD_TIMEOUT_MS = 15000;


function inferKind(url: string, hint?: MediaKind | null): MediaKind {
  if (hint) return hint;
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.m3u8')) return 'hls';
  if (clean.endsWith('.mpd')) return 'dash';
  if (/\.(mp3|m4a|aac|flac|wav|opus|oga)$/.test(clean)) return 'audio';
  return 'video';
}

export default function MediaPlayer({
  url,
  kind,
  title,
  autoplay,
  keepAwake,
  autoReconnect,
  onBack,
  onNextStream,
  onPreviousStream,
  onEnded
}: Props) {
  const kindResolved = inferKind(url, kind);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<{ destroy: () => void } | null>(null);
  const retryRef = useRef(0);
  const hlsNetErrorsRef = useRef(0);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastSwipeRef = useRef(0);

  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [buffering, setBuffering] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [retryIn, setRetryIn] = useState<number | null>(null);
  // URL réellement utilisée : en cas d'échec sur un flux http://, on
  // retente automatiquement la variante https:// du même serveur
  // (beaucoup de sources IPTV existent dans les deux schémas).
  const [effectiveUrl, setEffectiveUrl] = useState(url);
  const triedHttpsRef = useRef(false);
  const [hasPlayed, setHasPlayed] = useState(false);
  const controlsTimer = useRef<number | null>(null);

  const destroyEngines = useCallback(() => {
    try {
      hlsRef.current?.destroy();
    } catch {
    }
    hlsRef.current = null;
    try {
      dashRef.current?.destroy();
    } catch {
    }
    dashRef.current = null;
  }, []);

  const failWithFallback = useCallback(() => {
    if (!triedHttpsRef.current && effectiveUrl.startsWith('http://')) {
      triedHttpsRef.current = true;
      setEffectiveUrl('https://' + effectiveUrl.slice('http://'.length));
      return;
    }
    setError(STREAM_ERROR_MSG);
    setBuffering(false);
  }, [effectiveUrl]);

  const attach = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    destroyEngines();
    setError(null);
    setBuffering(true);
    setHasPlayed(false);
    hlsNetErrorsRef.current = 0;

    const isAudio = kindResolved === 'audio';

    if (kindResolved === 'hls') {
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = effectiveUrl;
      } else if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 90,
          maxBufferLength: 60,
          liveSyncDurationCount: 3
        });
        hlsRef.current = hls;
        hls.loadSource(effectiveUrl);
        hls.attachMedia(video);
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hlsNetErrorsRef.current += 1;
            if (hlsNetErrorsRef.current >= 3) {
              failWithFallback();
            } else {
              hls.startLoad();
            }
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            failWithFallback();
          }
        });
      } else {
        setError('Ce navigateur ne peut pas lire les flux HLS.');
        setBuffering(false);
        return;
      }
    } else if (kindResolved === 'dash') {
      try {
        const dashjs = (await import('dashjs')).default;
        const player = dashjs.MediaPlayer().create();
        dashRef.current = player as unknown as { destroy: () => void };
        player.initialize(video, effectiveUrl, autoplay && !isAudio ? true : autoplay);
        player.on(dashjs.MediaPlayer.events.ERROR, () => {
          failWithFallback();
        });
      } catch {
        setError('Impossible de charger le moteur DASH.');
        setBuffering(false);
        return;
      }
    } else {
      video.src = effectiveUrl;
    }

    if (autoplay) {
      video.play().catch(() => {
        setMuted(true);
        video.muted = true;
        video.play().catch(() => undefined);
      });
    }
  }, [effectiveUrl, kindResolved, destroyEngines, failWithFallback]);

  useEffect(() => {
    setEffectiveUrl(url);
    triedHttpsRef.current = false;
  }, [url]);

  useEffect(() => {
    attach();
    return () => destroyEngines();
  }, [effectiveUrl, kindResolved]);

  useEffect(() => {
    if (!error || !autoReconnect || retryIn !== null) return;
    if (retryRef.current >= 8) return;
    const delay = Math.min(30, 2 ** retryRef.current);
    setRetryIn(delay);
    const t = window.setTimeout(() => {
      retryRef.current += 1;
      setRetryIn(null);
      attach();
    }, delay * 1000);
    return () => window.clearTimeout(t);
  }, [error, autoReconnect, attach, retryIn]);

  // Surveillance du chargement : si rien ne démarre après LOAD_TIMEOUT_MS
  // (réseau coupé, lien mort, timeout serveur), on affiche un message
  // explicite au lieu de laisser le spinner tourner indéfiniment.
  useEffect(() => {
    if (!buffering || playing || error) return;
    const t = window.setTimeout(() => {
      failWithFallback();
    }, LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(t);
  }, [buffering, playing, error, effectiveUrl, failWithFallback]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!keepAwake || !('wakeLock' in navigator)) return;
      try {
        const lock = await (navigator as Navigator & {
          wakeLock: { request: (t: string) => Promise<{ release: () => Promise<void> }> };
        }).wakeLock.request('screen');
        if (cancelled) void lock.release();
        else wakeLockRef.current = lock;
      } catch {
      }
    })();
    return () => {
      cancelled = true;
      wakeLockRef.current?.release().catch(() => undefined);
      wakeLockRef.current = null;
    };
  }, [keepAwake]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const pokeControls = useCallback(() => {
    setShowControls(true);
    if (controlsTimer.current) window.clearTimeout(controlsTimer.current);
    controlsTimer.current = window.setTimeout(() => setShowControls(false), 2800);
  }, []);

  useEffect(() => {
    pokeControls();
  }, [pokeControls]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  };

  // Swipe vertical sur le lecteur = changer de chaîne.
  // Bas → haut : chaîne suivante. Haut → bas : chaîne précédente.
  // (Le pull-to-refresh est désactivé côté natif quand le lecteur est ouvert.)
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (t) touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, .seekbar, .player-controls, .player-topbar')) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dy) < 70 || Math.abs(dy) < Math.abs(dx) * 1.4) return;
    const now = Date.now();
    if (now - lastSwipeRef.current < 700) return;
    lastSwipeRef.current = now;
    if (dy < 0) onNextStream?.();
    else onPreviousStream?.();
  };

  const seekBy = (delta: number) => {
    const v = videoRef.current;
    if (!v || !Number.isFinite(v.duration)) return;
    v.currentTime = Math.min(Math.max(0, v.currentTime + delta), v.duration);
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await wrapRef.current?.requestFullscreen();
    } catch {
    }
  };

  const fmt = (s: number) => {
    if (!Number.isFinite(s)) return '—';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    return h > 0 ? `${h}:${mm}:${String(sec).padStart(2, '0')}` : `${mm}:${String(sec).padStart(2, '0')}`;
  };

  const isLive = Number.isFinite(duration) && duration === Infinity;
  const progress = Number.isFinite(duration) && duration > 0 ? (time / duration) * 100 : 0;
  const isAudio = kindResolved === 'audio';

  return (
    <div
      className={`player-wrap ${showControls ? '' : 'player-hide-cursor'}`}
      ref={wrapRef}
      onMouseMove={pokeControls}
      onClick={pokeControls}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <div className={`player-topbar ${showControls ? '' : 'hidden-bar'}`}>
        <button className="icon-btn" onClick={onBack} data-tv-focus aria-label="Retour">
          <ChevronLeft size={22} />
        </button>
        <div className="player-title">
          {title || 'Lecteur ROOST'}
          {isLive && <span className="live-badge">EN DIRECT</span>}
        </div>
      </div>

      <div className={`audio-visual ${kindResolved === 'audio' ? 'visible' : ''}`}>
        <AudioLines size={96} strokeWidth={1.2} />
      </div>

      <video
        ref={videoRef}
        className={isAudio ? 'audio-hidden' : ''}
        playsInline
        onClick={togglePlay}
        onPlay={() => {
          setPlaying(true);
          setError(null);
        }}
        onPause={() => setPlaying(false)}
        onWaiting={() => setBuffering(true)}
        onPlaying={() => {
          setBuffering(false);
          setHasPlayed(true);
          retryRef.current = 0;
          hlsNetErrorsRef.current = 0;
        }}
        onCanPlay={() => {
          if (hasPlayed) setBuffering(false);
        }}
        onEnded={() => {
          setPlaying(false);
          (onEnded ?? onNextStream)?.();
        }}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setDuration(v.duration);
          v.volume = volume;
        }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onVolumeChange={(e) => {
          setVolume(e.currentTarget.volume);
          setMuted(e.currentTarget.muted);
        }}
        onError={() => {
          if (kindResolved === 'hls' || kindResolved === 'dash') return;
          failWithFallback();
        }}
      />

      {(buffering || !hasPlayed) && !error && (
        <div className="player-buffering">
          <div className="spinner" />
        </div>
      )}

      {error && (
        <div className="player-error">
          <AlertTriangle size={36} />
          <p>{error}</p>
          {retryIn !== null ? (
            <p className="retry-text">
              <RefreshCw size={16} className="spin" /> Reconnexion automatique dans {retryIn} s…
            </p>
          ) : (
            <button
              className="primary-btn"
              onClick={() => {
                retryRef.current = 0;
                void attach();
              }}
              data-tv-focus
            >
              <RefreshCw size={16} /> Réessayer
            </button>
          )}
        </div>
      )}

      {!playing && !buffering && !error && hasPlayed && (
        <button className="big-play" onClick={togglePlay} data-tv-focus aria-label="Lecture">
          <Play size={22} fill="currentColor" />
        </button>
      )}

      <div className={`player-controls ${showControls ? '' : 'hidden-bar'}`}>
        <div
          className="seekbar"
          onClick={(e) => {
            const v = videoRef.current;
            if (!v || !Number.isFinite(v.duration)) return;
            const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
            const ratio = (e.clientX - rect.left) / rect.width;
            v.currentTime = ratio * v.duration;
          }}
        >
          <div className="seekbar-fill" style={{ width: `${progress}%` }} />
        </div>
        <div className="controls-row">
          <button className="icon-btn" onClick={togglePlay} data-tv-focus aria-label={playing ? 'Pause' : 'Lecture'}>
            {playing ? <Pause size={22} /> : <Play size={22} />}
          </button>
          <button className="icon-btn" onClick={() => seekBy(-10)} data-tv-focus aria-label="Reculer de 10 s">
            <RotateCcw size={20} />
          </button>
          <button className="icon-btn" onClick={() => seekBy(10)} data-tv-focus aria-label="Avancer de 10 s">
            <RotateCw size={20} />
          </button>
          <div className="volume-group">
            <button
              className="icon-btn"
              onClick={() => {
                const v = videoRef.current;
                if (v) v.muted = !v.muted;
              }}
              data-tv-focus
              aria-label={muted ? 'Réactiver le son' : 'Couper le son'}
            >
              {muted || volume === 0 ? <VolumeX size={20} /> : <Volume2 size={20} />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => {
                const v = videoRef.current;
                if (v) {
                  v.volume = Number(e.target.value);
                  v.muted = v.volume === 0;
                }
              }}
              aria-label="Volume"
            />
          </div>
          <span className="time-label">
            {fmt(time)} / {isLive ? '∞' : fmt(duration)}
          </span>
          <div className="spacer" />
          <button className="icon-btn" onClick={toggleFullscreen} data-tv-focus aria-label="Plein écran">
            {isFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
          </button>
        </div>
      </div>

    </div>
  );
}
