import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import type { MediaKind } from '@roost/core';
import {
  AlertTriangle,
  AudioLines,
  Captions,
  ChevronLeft,
  Download,
  Gauge,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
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
  onPlayingChange?: (playing: boolean) => void;
}

interface Level {
  index: number;
  label: string;
  bitrate?: number;
}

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
  onPlayingChange
}: Props) {
  const kindResolved = inferKind(url, kind);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<{ destroy: () => void } | null>(null);
  const retryRef = useRef(0);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState(1);
  const [levels, setLevels] = useState<Level[]>([]);
  const [level, setLevel] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const [buffering, setBuffering] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [retryIn, setRetryIn] = useState<number | null>(null);
  const controlsTimer = useRef<number | null>(null);

  useEffect(() => {
    onPlayingChange?.(playing);
  }, [playing, onPlayingChange]);

  useEffect(() => {
    return () => onPlayingChange?.(false);
  }, [onPlayingChange]);

  const destroyEngines = useCallback(() => {
    try {
      hlsRef.current?.destroy();
    } catch {
      /* ignore */
    }
    hlsRef.current = null;
    try {
      dashRef.current?.destroy();
    } catch {
      /* ignore */
    }
    dashRef.current = null;
  }, []);

  const attach = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    destroyEngines();
    setError(null);
    setBuffering(true);
    retryRef.current = 0;

    const isAudio = kindResolved === 'audio';

    if (kindResolved === 'hls') {
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url;
      } else if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 90,
          maxBufferLength: 60,
          liveSyncDurationCount: 3
        });
        hlsRef.current = hls;
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          const lv: Level[] = hls.levels.map((l, i) => ({
            index: i,
            label: l.height ? `${l.height}p` : `${Math.round((l.bitrate || 0) / 1000)} kbps`,
            bitrate: l.bitrate
          }));
          setLevels(lv);
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            setError('Impossible de lire ce flux HLS.');
            setBuffering(false);
          }
        });
      } else {
        setError('HLS non pris en charge par ce navigateur.');
        setBuffering(false);
        return;
      }
    } else if (kindResolved === 'dash') {
      try {
        const dashjs = (await import('dashjs')).default;
        const player = dashjs.MediaPlayer().create();
        dashRef.current = player as unknown as { destroy: () => void };
        player.initialize(video, url, autoplay && !isAudio ? true : autoplay);
        player.on(dashjs.MediaPlayer.events.STREAM_ACTIVATED, () => {
          const qualities = player.getBitrateInfoListFor('video');
          setLevels(
            qualities.map((q: { qualityIndex: number; bitrate: number; height?: number }, i: number) => ({
              index: i,
              label: q.height ? `${q.height}p` : `${Math.round(q.bitrate / 1000)} kbps`,
              bitrate: q.bitrate
            }))
          );
        });
        player.on(dashjs.MediaPlayer.events.ERROR, () => {
          setError('Erreur de lecture du flux DASH.');
          setBuffering(false);
        });
      } catch {
        setError('Impossible de charger le moteur DASH.');
        setBuffering(false);
        return;
      }
    } else {
      video.src = url;
    }

    video.playbackRate = rate;
    if (autoplay) {
      video.play().catch(() => {
        // Lecture automatique bloquée : l'utilisateur lancera manuellement.
        setMuted(true);
        video.muted = true;
        video.play().catch(() => undefined);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, kindResolved, destroyEngines]);

  useEffect(() => {
    attach();
    return () => destroyEngines();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, kindResolved]);

  // Reconnexion automatique sur erreur réseau du flux (mode 24/7)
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

  // Verrouillage d'écran (Wake Lock) pour lecture continue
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
        /* non supporté */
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
      /* ignore */
    }
  };

  const togglePip = async () => {
    const v = videoRef.current as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<void> }) | null;
    try {
      if (!v) return;
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture?.();
    } catch {
      /* PiP non disponible */
    }
  };

  const changeLevel = (index: number) => {
    setLevel(index);
    if (hlsRef.current) hlsRef.current.currentLevel = index;
    else if (dashRef.current) {
      const p = dashRef.current as unknown as {
        setQualityFor: (t: string, q: number, auto: boolean) => void;
      };
      p.setQualityFor('video', index >= 0 ? index : 0, index < 0);
    }
  };

  const changeRate = (r: number) => {
    setRate(r);
    if (videoRef.current) videoRef.current.playbackRate = r;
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
    >
      <div className={`player-topbar ${showControls ? '' : 'hidden-bar'}`}>
        <button className="icon-btn" onClick={onBack} data-tv-focus aria-label="Retour">
          <ChevronLeft size={22} />
        </button>
        <div className="player-title" title={title || url}>
          {title || 'Lecteur ROOST'}
          <span className="player-kind">{kindResolved.toUpperCase()}</span>
          {isLive && <span className="live-badge">EN DIRECT</span>}
        </div>
        <a
          className="icon-btn"
          href={url}
          download
          target="_blank"
          rel="noreferrer"
          aria-label="Télécharger le flux"
          title="Télécharger / ouvrir le fichier"
        >
          <Download size={20} />
        </a>
      </div>

      <div className={`audio-visual ${kindResolved === 'audio' ? 'visible' : ''}`}>
        <AudioLines size={96} strokeWidth={1.2} />
        <p>Lecture audio en cours — le flux reste actif en arrière-plan de l'onglet.</p>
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
        onPlaying={() => setBuffering(false)}
        onCanPlay={() => setBuffering(false)}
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
          setError('La source ne peut pas être lue directement (format ou accès refusé).');
          setBuffering(false);
        }}
      />

      {buffering && !error && (
        <div className="player-buffering">
          <div className="spinner" />
          <span>Chargement du flux…</span>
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

      {!playing && !buffering && !error && (
        <button className="big-play" onClick={togglePlay} data-tv-focus aria-label="Lecture">
          <Play size={44} fill="currentColor" />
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
          {levels.length > 1 && (
            <label className="select-wrap" title="Qualité">
              <Gauge size={16} />
              <select
                value={level}
                onChange={(e) => changeLevel(Number(e.target.value))}
                data-tv-focus
                aria-label="Qualité vidéo"
              >
                <option value={-1}>Auto</option>
                {levels.map((l) => (
                  <option key={l.index} value={l.index}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="icon-btn"
            onClick={() => changeRate(rate >= 2 ? 1 : rate === 1 ? 1.5 : 2)}
            data-tv-focus
            title="Vitesse de lecture"
          >
            <span className="rate-label">{rate}x</span>
          </button>
          <button className="icon-btn" onClick={togglePip} data-tv-focus aria-label="Image dans l'image">
            <PictureInPicture2 size={20} />
          </button>
          <button className="icon-btn" onClick={toggleFullscreen} data-tv-focus aria-label="Plein écran">
            {isFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
          </button>
        </div>
      </div>

      <div className="player-hint">
        <Captions size={14} /> Double-cliquez sur la vidéo pour passer en plein écran · Flèches gauche/droite : ±10 s
      </div>
    </div>
  );
}
