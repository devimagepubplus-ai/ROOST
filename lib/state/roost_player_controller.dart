import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:media_kit/media_kit.dart';
import 'package:media_kit_video/media_kit_video.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import '../models/media_item.dart';
import '../services/playlist_service.dart';
import '../services/settings_service.dart';

enum RoostRepeatMode { off, all, one }

enum RoostStatus {
  idle,
  loadingSource,
  ready,
  playing,
  paused,
  buffering,
  reconnecting,
  error,
}

/// Cœur de ROOST : playlist issue d'un lien HTTPS (contenant des liens
/// HTTP), lecture mpv, et surveillance 24h/24.
///
/// Résilience pensée pour un affichage permanent :
/// - en cas d'erreur réseau ou de flux figé, le contenu courant est
///   rouvert automatiquement avec un délai croissant (1s, 2s, 4s... 30s) ;
/// - la position de lecture est sauvegardée régulièrement ;
/// - l'écran reste allumé pendant la lecture (wakelock) ;
/// - à la fin d'un contenu, le suivant démarre tout seul selon le mode
///   de répétition choisi.
class RoostPlayerController extends ChangeNotifier {
  RoostPlayerController({
    PlaylistService? playlistService,
    SettingsService? settings,
  })  : _playlistService = playlistService ?? const PlaylistService(),
        _settings = settings ?? const SettingsService() {
    _player = Player();
    _videoController = VideoController(_player);
    _wirePlayerStreams();
    _watchdog = Timer.periodic(
      const Duration(seconds: 4),
      (_) => _watchdogTick(),
    );
  }

  final PlaylistService _playlistService;
  final SettingsService _settings;
  final math.Random _random = math.Random();

  late final Player _player;
  late final VideoController _videoController;

  final List<StreamSubscription<dynamic>> _subscriptions =
      <StreamSubscription<dynamic>>[];

  /// Position/durée/volume exposés séparément pour ne reconstruire que
  /// les contrôles, pas toute la liste, à chaque mise à jour du lecteur.
  final ValueNotifier<Duration> positionNotifier =
      ValueNotifier<Duration>(Duration.zero);
  final ValueNotifier<Duration> durationNotifier =
      ValueNotifier<Duration>(Duration.zero);
  final ValueNotifier<bool> playingNotifier = ValueNotifier<bool>(false);
  final ValueNotifier<bool> bufferingNotifier = ValueNotifier<bool>(false);
  final ValueNotifier<double> volumeNotifier = ValueNotifier<double>(80);

  List<MediaItem> _items = <MediaItem>[];
  int _currentIndex = -1;
  RoostStatus _status = RoostStatus.idle;
  String? _errorMessage;
  String? _sourceUrl;
  RoostRepeatMode _repeatMode = RoostRepeatMode.off;
  bool _shuffle = false;
  bool _wantPlay = false;
  bool _disposed = false;

  int _generation = 0;
  bool _reconnectScheduled = false;
  int _reconnectAttempts = 0;
  int _stallTicks = 0;
  Duration _lastWatchdogPosition = Duration.zero;
  Duration _lastStablePosition = Duration.zero;
  Duration? _lastSavedPosition;
  int _imageSeconds = 8;

  Timer? _watchdog;
  Timer? _imageTimer;

  Player get player => _player;
  VideoController get videoController => _videoController;

  List<MediaItem> get items => List<MediaItem>.unmodifiable(_items);
  int get currentIndex => _currentIndex;
  MediaItem? get currentItem =>
      (_currentIndex >= 0 && _currentIndex < _items.length)
          ? _items[_currentIndex]
          : null;
  RoostStatus get status => _status;
  String? get errorMessage => _errorMessage;
  String? get sourceUrl => _sourceUrl;
  RoostRepeatMode get repeatMode => _repeatMode;
  bool get shuffle => _shuffle;
  bool get wantPlay => _wantPlay;
  int get reconnectAttempts => _reconnectAttempts;

  List<String> get groups {
    final Set<String> set = <String>{};
    for (final MediaItem item in _items) {
      final String? g = item.group;
      if (g != null && g.isNotEmpty) set.add(g);
    }
    return set.toList()..sort();
  }

  String get statusLabel {
    switch (_status) {
      case RoostStatus.idle:
        return 'Prêt';
      case RoostStatus.loadingSource:
        return 'Chargement du lien…';
      case RoostStatus.ready:
        return 'Prêt à lire';
      case RoostStatus.playing:
        return 'Lecture en cours';
      case RoostStatus.paused:
        return 'En pause';
      case RoostStatus.buffering:
        return 'Mise en mémoire…';
      case RoostStatus.reconnecting:
        return 'Reprise automatique '
            '(tentative ${_reconnectAttempts + 1})…';
      case RoostStatus.error:
        return 'Erreur';
    }
  }

  // ------------------------------------------------------------------
  // Initialisation / restauration
  // ------------------------------------------------------------------

  /// Lit les réglages (volume, répétition, durée des images) et le
  /// dernier lien mémorisé. Ne démarre pas encore la lecture.
  Future<void> initializeFromSettings() async {
    try {
      volumeNotifier.value = await _settings.volume();
      final int repeat = await _settings.repeatIndex();
      _repeatMode = RoostRepeatMode.values[
          repeat.clamp(0, RoostRepeatMode.values.length - 1)];
      _imageSeconds = await _settings.imageSeconds();
      _sourceUrl = await _settings.lastSourceUrl();
      await _player.setVolume(volumeNotifier.value);
    } catch (_) {
      // Réglages par défaut si le stockage local est indisponible.
    }
    if (!_disposed) notifyListeners();
  }

  Future<String?> savedSourceUrl() async {
    _sourceUrl = await _settings.lastSourceUrl();
    return _sourceUrl;
  }

  /// Recharge le dernier lien mémorisé et reprend la dernière chaîne :
  /// c'est le démarrage automatique d'un téléviseur en 24h/24.
  /// Retourne true si une source a été restaurée.
  Future<bool> restoreLastSource() async {
    final String? url = await _settings.lastSourceUrl();
    if (url == null || url.trim().isEmpty) return false;
    try {
      await loadSource(url, autoplay: true);
      return true;
    } catch (_) {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // Chargement d'une source (lien HTTPS -> liens HTTP/HTTPS)
  // ------------------------------------------------------------------

  Future<void> loadSource(String input, {bool autoplay = true}) async {
    final String url = input.trim();
    _setStatus(RoostStatus.loadingSource);
    _errorMessage = null;
    notifyListeners();
    try {
      final List<MediaItem> loaded = await _playlistService.loadFromUrl(url);
      if (_disposed) return;
      _items = loaded;
      _sourceUrl = url;
      unawaited(_settings.saveSourceUrl(url));

      final int saved = await _settings.lastIndex();
      int start = saved;
      if (start < 0 || start >= loaded.length) start = 0;

      notifyListeners();
      await playItem(start, autoplay: autoplay);
    } catch (e) {
      if (_disposed) return;
      _errorMessage = e is PlaylistException
          ? e.message
          : 'Impossible de charger ce lien. ($e)';
      _setStatus(RoostStatus.error);
      notifyListeners();
      rethrow;
    }
  }

  // ------------------------------------------------------------------
  // Lecture
  // ------------------------------------------------------------------

  Future<void> playItem(int index, {bool autoplay = true}) async {
    if (index < 0 || index >= _items.length) return;
    _generation++;
    _reconnectScheduled = false;
    _reconnectAttempts = 0;
    _stallTicks = 0;
    _lastWatchdogPosition = Duration.zero;
    _lastStablePosition = Duration.zero;
    _lastSavedPosition = null;

    _currentIndex = index;
    _wantPlay = autoplay;
    _errorMessage = null;
    positionNotifier.value = Duration.zero;
    durationNotifier.value = Duration.zero;
    _setStatus(
      currentItem != null && currentItem!.isImage
          ? (autoplay ? RoostStatus.playing : RoostStatus.paused)
          : RoostStatus.buffering,
    );
    notifyListeners();
    unawaited(_settings.saveLastIndex(index));
    unawaited(_settings.saveLastPositionMs(0));
    unawaited(_updateWakelock());

    await _openCurrent();
  }

  Future<void> _openCurrent() async {
    final MediaItem? item = currentItem;
    if (item == null || _disposed) return;

    if (item.isImage) {
      _cancelImageTimer();
      try {
        await _player.stop();
      } catch (_) {}
      if (_wantPlay) _startImageTimer();
      return;
    }

    _cancelImageTimer();
    final Map<String, String>? headers =
        item.httpHeaders.isEmpty ? null : item.httpHeaders;
    await _player.open(
      Media(item.url.toString(), httpHeaders: headers),
      play: _wantPlay,
    );
    // La reprise à la position exacte est gérée par le chemin de
    // reconnexion (_scheduleReconnect), pas ici : un nouvel élément
    // de playlist doit toujours démarrer à son début.
  }

  void togglePlayPause() {
    final MediaItem? item = currentItem;
    if (item == null || _disposed) return;

    if (item.isImage) {
      _wantPlay = !_wantPlay;
      if (_wantPlay) {
        _startImageTimer();
        _setStatus(RoostStatus.playing);
      } else {
        _cancelImageTimer();
        _setStatus(RoostStatus.paused);
      }
      notifyListeners();
      unawaited(_updateWakelock());
      return;
    }

    _wantPlay = !_wantPlay;
    if (_wantPlay) {
      _setStatus(RoostStatus.buffering);
      unawaited(_player.play());
    } else {
      _generation++;
      _reconnectScheduled = false;
      _cancelImageTimer();
      _setStatus(RoostStatus.paused);
      unawaited(_player.pause());
    }
    notifyListeners();
    unawaited(_updateWakelock());
  }

  void stopPlayback() {
    _generation++;
    _reconnectScheduled = false;
    _wantPlay = false;
    _cancelImageTimer();
    _setStatus(_items.isEmpty ? RoostStatus.idle : RoostStatus.ready);
    unawaited(_player.stop());
    notifyListeners();
    unawaited(_updateWakelock());
  }

  void next() {
    if (_items.isEmpty) return;
    int index;
    if (_shuffle && _items.length > 1) {
      do {
        index = _random.nextInt(_items.length);
      } while (index == _currentIndex);
    } else {
      index = (_currentIndex + 1) % _items.length;
    }
    unawaited(playItem(index));
  }

  void previous() {
    if (_items.isEmpty) return;
    final MediaItem? item = currentItem;
    // Déjà loin dans le contenu : le bouton précédent revient au début.
    if (item != null &&
        !item.isImage &&
        positionNotifier.value > const Duration(seconds: 3)) {
      unawaited(seekTo(Duration.zero));
      return;
    }
    final int index =
        (_currentIndex - 1 + _items.length) % _items.length;
    unawaited(playItem(index));
  }

  Future<void> seekTo(Duration target) async {
    final MediaItem? item = currentItem;
    if (item == null || item.isImage) return;
    await _player.seek(target);
  }

  void setRepeatMode(RoostRepeatMode mode) {
    _repeatMode = mode;
    unawaited(_settings.saveRepeatIndex(mode.index));
    notifyListeners();
  }

  void cycleRepeatMode() {
    final int next = (_repeatMode.index + 1) % RoostRepeatMode.values.length;
    setRepeatMode(RoostRepeatMode.values[next]);
  }

  void setShuffle(bool value) {
    _shuffle = value;
    notifyListeners();
  }

  void setVolume(double value) {
    final double clamped = value.clamp(0, 100).toDouble();
    volumeNotifier.value = clamped;
    unawaited(_player.setVolume(clamped));
    unawaited(_settings.saveVolume(clamped));
  }

  // ------------------------------------------------------------------
  // Fin de contenu, images enchaînées
  // ------------------------------------------------------------------

  void _onCompleted() {
    if (_disposed || !_wantPlay) return;
    _reconnectAttempts = 0;
    _stallTicks = 0;
    unawaited(_settings.saveLastPositionMs(0));

    switch (_repeatMode) {
      case RoostRepeatMode.one:
        // On rouvre le même contenu (marche aussi pour les flux).
        unawaited(_openCurrent());
        break;
      case RoostRepeatMode.all:
        next();
        break;
      case RoostRepeatMode.off:
        if (_currentIndex < _items.length - 1) {
          next();
        } else {
          _wantPlay = false;
          _setStatus(RoostStatus.ready);
          notifyListeners();
          unawaited(_updateWakelock());
        }
        break;
    }
  }

  void _startImageTimer() {
    _cancelImageTimer();
    final MediaItem? item = currentItem;
    if (item == null || !item.isImage || !_wantPlay || _disposed) return;
    _imageTimer = Timer(Duration(seconds: _imageSeconds), () {
      if (_disposed || !_wantPlay) return;
      if (_repeatMode == RoostRepeatMode.one) {
        _startImageTimer();
      } else {
        next();
      }
    });
  }

  void _cancelImageTimer() {
    _imageTimer?.cancel();
    _imageTimer = null;
  }

  // ------------------------------------------------------------------
  // Surveillance 24h/24 : flux figé ou erreur -> reprise automatique
  // ------------------------------------------------------------------

  void _watchdogTick() {
    if (_disposed) return;
    final MediaItem? item = currentItem;
    if (item == null || item.isImage || !_wantPlay) return;
    if (bufferingNotifier.value || !playingNotifier.value) return;

    final Duration pos = positionNotifier.value;
    final Duration dur = durationNotifier.value;

    if (pos == _lastWatchdogPosition) {
      _stallTicks++;
    } else {
      _stallTicks = 0;
      _lastWatchdogPosition = pos;
      if (pos > _lastStablePosition + const Duration(seconds: 5)) {
        _lastStablePosition = pos;
        _reconnectAttempts = 0;
      }
      _maybeSavePosition(pos);
    }

    // Position inchangée pendant ~12 s alors que la lecture est censée
    // avancer : le flux est figé, on le rouvre.
    if (dur > Duration.zero && _stallTicks >= 3) {
      _stallTicks = 0;
      _scheduleReconnect();
    }
  }

  void _maybeSavePosition(Duration pos) {
    final Duration? last = _lastSavedPosition;
    if (last == null || (pos - last).abs() > const Duration(seconds: 10)) {
      _lastSavedPosition = pos;
      unawaited(_settings.saveLastPositionMs(pos.inMilliseconds));
    }
  }

  void _scheduleReconnect() {
    final MediaItem? item = currentItem;
    if (_disposed ||
        _reconnectScheduled ||
        !_wantPlay ||
        item == null ||
        item.isImage) {
      return;
    }
    _reconnectScheduled = true;
    _setStatus(RoostStatus.reconnecting);
    notifyListeners();

    final int generation = _generation;
    final int exp = _reconnectAttempts.clamp(0, 5);
    final int delaySeconds = math.min(30, 1 << exp);
    _reconnectAttempts++;

    final Duration resumeAt = positionNotifier.value;
    Timer(Duration(seconds: delaySeconds), () async {
      _reconnectScheduled = false;
      if (_disposed || generation != _generation || !_wantPlay) return;
      try {
        await _openCurrent();
        if (!_disposed &&
            generation == _generation &&
            resumeAt > const Duration(seconds: 3) &&
            durationNotifier.value > resumeAt + const Duration(seconds: 5)) {
          await _player.seek(resumeAt);
        }
      } catch (_) {
        // La surveillance réessaiera au prochain tic ou à la prochaine erreur.
      }
    });
  }

  // ------------------------------------------------------------------
  // Branchement sur les flux du lecteur mpv (media_kit)
  // ------------------------------------------------------------------

  void _wirePlayerStreams() {
    void sub<T>(Stream<T> stream, void Function(T) handler) {
      _subscriptions.add(stream.listen(handler));
    }

    sub<Duration>(_player.stream.position, (Duration d) {
      if (_disposed) return;
      positionNotifier.value = d;
    });
    sub<Duration>(_player.stream.duration, (Duration d) {
      if (_disposed) return;
      durationNotifier.value = d;
    });
    sub<bool>(_player.stream.playing, (bool v) {
      if (_disposed) return;
      playingNotifier.value = v;
      final MediaItem? item = currentItem;
      if (item != null && !item.isImage && _wantPlay) {
        _setStatus(v ? RoostStatus.playing : RoostStatus.buffering);
      }
    });
    sub<bool>(_player.stream.buffering, (bool v) {
      if (_disposed) return;
      bufferingNotifier.value = v;
      final MediaItem? item = currentItem;
      if (item != null && !item.isImage && _wantPlay && !v) {
        _setStatus(RoostStatus.playing);
      } else if (item != null && !item.isImage && _wantPlay && v) {
        _setStatus(RoostStatus.buffering);
      }
      unawaited(_updateWakelock());
    });
    sub<bool>(_player.stream.completed, (bool done) {
      if (_disposed || !done) return;
      _onCompleted();
    });
    sub<String>(_player.stream.error, (String message) {
      if (_disposed) return;
      final String trimmed = message.trim();
      if (trimmed.isEmpty) return;
      _errorMessage = trimmed;
      final MediaItem? item = currentItem;
      if (_wantPlay && item != null && !item.isImage) {
        _scheduleReconnect();
      } else {
        _setStatus(RoostStatus.error);
        notifyListeners();
      }
    });
  }

  void _setStatus(RoostStatus status) {
    if (_status == status) return;
    _status = status;
    if (!_disposed) notifyListeners();
  }

  Future<void> _updateWakelock() async {
    try {
      if (_wantPlay) {
        await WakelockPlus.enable();
      } else {
        await WakelockPlus.disable();
      }
    } catch (_) {
      // Le wakelock n'existe pas sur toutes les plateformes (Linux...) :
      // ce n'est pas bloquant.
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _generation++;
    _watchdog?.cancel();
    _cancelImageTimer();
    for (final StreamSubscription<dynamic> s in _subscriptions) {
      unawaited(s.cancel());
    }
    positionNotifier.dispose();
    durationNotifier.dispose();
    playingNotifier.dispose();
    bufferingNotifier.dispose();
    volumeNotifier.dispose();
    unawaited(_player.dispose());
    super.dispose();
  }
}
