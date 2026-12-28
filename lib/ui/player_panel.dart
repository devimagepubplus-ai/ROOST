import 'package:flutter/material.dart';
import 'package:media_kit_video/media_kit_video.dart';

import '../models/media_item.dart';
import '../state/roost_player_controller.dart';

String formatDuration(Duration d) {
  final int totalSeconds = d.inSeconds;
  final int hours = totalSeconds ~/ 3600;
  final int minutes = (totalSeconds % 3600) ~/ 60;
  final int seconds = totalSeconds % 60;
  final String mm = minutes.toString().padLeft(2, '0');
  final String ss = seconds.toString().padLeft(2, '0');
  if (hours > 0) return '${hours.toString().padLeft(2, '0')}:$mm:$ss';
  return '$mm:$ss';
}

/// Zone de lecture ROOST : vidéo mpv, audio, ou image en plein cadre,
/// avec la barre de contrôle adaptée à la télécommande (Android TV)
/// comme au tactile et au clavier.
class PlayerPanel extends StatelessWidget {
  const PlayerPanel({
    super.key,
    required this.controller,
    required this.immersive,
    required this.onToggleImmersive,
  });

  final RoostPlayerController controller;
  final bool immersive;
  final VoidCallback onToggleImmersive;

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: controller,
      builder: (BuildContext context, Widget? child) {
        final MediaItem? item = controller.currentItem;
        return Container(
          color: Colors.black,
          child: Stack(
            fit: StackFit.expand,
            children: <Widget>[
              _buildBody(context, item),
              if (item != null) _buildTopBar(context, item),
              _buildBuffering(context, item),
              if (item != null)
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  child: _buildControls(context, item),
                ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildBody(BuildContext context, MediaItem? item) {
    if (item == null) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              Icon(Icons.live_tv_outlined, size: 72, color: Colors.white54),
              SizedBox(height: 16),
              Text(
                'Aucun contenu en lecture',
                style: TextStyle(color: Colors.white, fontSize: 20),
                textAlign: TextAlign.center,
              ),
              SizedBox(height: 8),
              Text(
                'Colle un lien HTTPS de playlist, puis appuie sur '
                '« Charger ».\nROOST lira ensuite les liens HTTP ou HTTPS '
                'qu\'il contient, en continu.',
                style: TextStyle(color: Colors.white70),
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      );
    }

    if (item.isImage) {
      return Image.network(
        item.url.toString(),
        headers: item.httpHeaders.isEmpty ? null : item.httpHeaders,
        fit: BoxFit.contain,
        errorBuilder: (BuildContext context, Object error, StackTrace? stack) {
          return const Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                Icon(Icons.broken_image_outlined,
                    size: 64, color: Colors.white54),
                SizedBox(height: 12),
                Text('Image impossible à charger',
                    style: TextStyle(color: Colors.white70)),
              ],
            ),
          );
        },
      );
    }

    if (item.isAudio) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              const Icon(Icons.audiotrack, size: 96, color: Colors.white70),
              const SizedBox(height: 16),
              Text(
                item.title,
                style: const TextStyle(color: Colors.white, fontSize: 20),
                textAlign: TextAlign.center,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
              const SizedBox(height: 8),
              Text(
                item.kindLabel,
                style: const TextStyle(color: Colors.white54),
              ),
            ],
          ),
        ),
      );
    }

    return Video(
      controller: controller.videoController,
      controls: NoVideoControls,
    );
  }

  Widget _buildTopBar(BuildContext context, MediaItem item) {
    return Positioned(
      left: 0,
      right: 0,
      top: 0,
      child: Container(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: <Color>[Colors.black87, Colors.transparent],
          ),
        ),
        child: Row(
          children: <Widget>[
            Expanded(
              child: Text(
                item.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 18,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
            const SizedBox(width: 12),
            Chip(
              label: Text(item.kindLabel),
              visualDensity: VisualDensity.compact,
            ),
            if (!immersive) ...<Widget>[
              const SizedBox(width: 8),
              Chip(
                label: Text(controller.statusLabel),
                visualDensity: VisualDensity.compact,
                avatar: controller.status == RoostStatus.reconnecting
                    ? const Icon(Icons.sync_problem, size: 16)
                    : null,
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildBuffering(BuildContext context, MediaItem? item) {
    if (item == null || item.isImage) return const SizedBox.shrink();
    return ValueListenableBuilder<bool>(
      valueListenable: controller.bufferingNotifier,
      builder: (BuildContext context, bool buffering, Widget? child) {
        if (!buffering &&
            controller.status != RoostStatus.reconnecting &&
            controller.status != RoostStatus.loadingSource) {
          return const SizedBox.shrink();
        }
        return Center(
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
            decoration: BoxDecoration(
              color: Colors.black.withValues(alpha: 0.65),
              borderRadius: BorderRadius.circular(16),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                const CircularProgressIndicator(color: Colors.white),
                const SizedBox(height: 12),
                Text(
                  controller.status == RoostStatus.reconnecting
                      ? 'Connexion perdue, reprise automatique…'
                      : 'Mise en mémoire…',
                  style: const TextStyle(color: Colors.white),
                ),
                if (controller.status == RoostStatus.reconnecting)
                  Text(
                    'Tentative ${controller.reconnectAttempts}',
                    style: const TextStyle(color: Colors.white54),
                  ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildControls(BuildContext context, MediaItem item) {
    final bool compact = MediaQuery.of(context).size.width < 640;
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 24, 12, 10),
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.bottomCenter,
          end: Alignment.topCenter,
          colors: <Color>[Colors.black87, Colors.transparent],
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Row(
            children: <Widget>[
              IconButton(
                tooltip: 'Précédent',
                icon: const Icon(Icons.skip_previous, color: Colors.white),
                onPressed: controller.previous,
              ),
              IconButton(
                tooltip: controller.wantPlay ? 'Pause' : 'Lecture',
                autofocus: true,
                icon: Icon(
                  controller.wantPlay ? Icons.pause : Icons.play_arrow,
                  color: Colors.white,
                  size: 34,
                ),
                onPressed: controller.togglePlayPause,
              ),
              IconButton(
                tooltip: 'Suivant',
                icon: const Icon(Icons.skip_next, color: Colors.white),
                onPressed: controller.next,
              ),
              IconButton(
                tooltip: 'Arrêter',
                icon: const Icon(Icons.stop, color: Colors.white),
                onPressed: controller.stopPlayback,
              ),
              const Spacer(),
              IconButton(
                tooltip: 'Mode de répétition : '
                    '${_repeatLabel(controller.repeatMode)}',
                icon: Icon(
                  _repeatIcon(controller.repeatMode),
                  color: controller.repeatMode == RoostRepeatMode.off
                      ? Colors.white54
                      : Colors.white,
                ),
                onPressed: controller.cycleRepeatMode,
              ),
              IconButton(
                tooltip: controller.shuffle
                    ? 'Lecture aléatoire activée'
                    : 'Lecture aléatoire',
                icon: Icon(
                  Icons.shuffle,
                  color: controller.shuffle
                      ? Theme.of(context).colorScheme.secondary
                      : Colors.white54,
                ),
                onPressed: () =>
                    controller.setShuffle(!controller.shuffle),
              ),
              IconButton(
                tooltip: immersive ? 'Vue normale' : 'Plein écran',
                icon: Icon(
                  immersive ? Icons.fullscreen_exit : Icons.fullscreen,
                  color: Colors.white,
                ),
                onPressed: onToggleImmersive,
              ),
            ],
          ),
          if (!item.isImage) ...<Widget>[
            Row(
              children: <Widget>[
                Expanded(
                  child: ValueListenableBuilder<Duration>(
                    valueListenable: controller.durationNotifier,
                    builder: (BuildContext context, Duration duration,
                        Widget? child) {
                      return ValueListenableBuilder<Duration>(
                        valueListenable: controller.positionNotifier,
                        builder: (BuildContext context, Duration position,
                            Widget? child) {
                          if (duration <= Duration.zero) {
                            // Flux en direct : pas de curseur, juste l'état.
                            return Row(
                              children: <Widget>[
                                const Icon(Icons.circle,
                                    size: 10, color: Colors.redAccent),
                                const SizedBox(width: 8),
                                Text(
                                  controller.wantPlay
                                      ? 'EN DIRECT — ${formatDuration(position)}'
                                      : 'EN DIRECT',
                                  style: const TextStyle(
                                      color: Colors.white70, fontSize: 12),
                                ),
                                const Spacer(),
                                if (!compact)
                                  Text(formatDuration(position),
                                      style: const TextStyle(
                                          color: Colors.white54, fontSize: 12)),
                              ],
                            );
                          }
                          final double max =
                              duration.inSeconds.toDouble();
                          final double value =
                              position.inSeconds.toDouble().clamp(0, max);
                          return Row(
                            children: <Widget>[
                              Text(formatDuration(position),
                                  style: const TextStyle(
                                      color: Colors.white70, fontSize: 12)),
                              Expanded(
                                child: Slider(
                                  value: value,
                                  min: 0,
                                  max: max,
                                  onChanged: (double v) {
                                    controller.seekTo(
                                      Duration(seconds: v.toInt()),
                                    );
                                  },
                                ),
                              ),
                              Text(formatDuration(duration),
                                  style: const TextStyle(
                                      color: Colors.white54, fontSize: 12)),
                            ],
                          );
                        },
                      );
                    },
                  ),
                ),
                if (!compact) ...<Widget>[
                  const SizedBox(width: 12),
                  ValueListenableBuilder<double>(
                    valueListenable: controller.volumeNotifier,
                    builder: (BuildContext context, double volume,
                        Widget? child) {
                      return Row(
                        mainAxisSize: MainAxisSize.min,
                        children: <Widget>[
                          Icon(
                            volume == 0
                                ? Icons.volume_off
                                : Icons.volume_up,
                            color: Colors.white,
                            size: 20,
                          ),
                          SizedBox(
                            width: 110,
                            child: Slider(
                              value: volume.clamp(0, 100).toDouble(),
                              min: 0,
                              max: 100,
                              onChanged: controller.setVolume,
                            ),
                          ),
                        ],
                      );
                    },
                  ),
                ],
              ],
            ),
          ] else ...<Widget>[
            const Row(
              children: <Widget>[
                Icon(Icons.photo_library_outlined,
                    size: 16, color: Colors.white54),
                SizedBox(width: 8),
                Text(
                  'Diaporama : image suivante automatique',
                  style: TextStyle(color: Colors.white54, fontSize: 12),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  IconData _repeatIcon(RoostRepeatMode mode) {
    switch (mode) {
      case RoostRepeatMode.off:
        return Icons.repeat;
      case RoostRepeatMode.all:
        return Icons.repeat_on;
      case RoostRepeatMode.one:
        return Icons.repeat_one_on;
    }
  }

  String _repeatLabel(RoostRepeatMode mode) {
    switch (mode) {
      case RoostRepeatMode.off:
        return 'désactivée';
      case RoostRepeatMode.all:
        return 'toute la liste';
      case RoostRepeatMode.one:
        return 'contenu actuel';
    }
  }
}
