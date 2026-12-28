import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../models/media_item.dart';
import '../state/roost_player_controller.dart';
import 'player_panel.dart';

class _TogglePlayIntent extends Intent {
  const _TogglePlayIntent();
}

class _NextIntent extends Intent {
  const _NextIntent();
}

class _PreviousIntent extends Intent {
  const _PreviousIntent();
}

/// Écran principal ROOST : lien source HTTPS en haut, lecteur, et liste
/// des contenus (vidéo, audio, image, flux) contenus dans le lien.
///
/// L'affichage s'adapte : côte à côte sur grand écran (Windows, Linux,
/// Android TV), empilé sur mobile. Tous les éléments sont atteignables
/// à la télécommande (focus Flutter standard : flèches + OK).
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  late final RoostPlayerController _controller;
  final TextEditingController _urlController = TextEditingController();
  final TextEditingController _searchController = TextEditingController();

  String _search = '';
  String? _group;
  bool _immersive = false;
  bool _loadingSource = false;
  String? _sourceError;

  @override
  void initState() {
    super.initState();
    _controller = RoostPlayerController();
    unawaited(_bootstrap());
  }

  Future<void> _bootstrap() async {
    await _controller.initializeFromSettings();
    final String? saved = await _controller.savedSourceUrl();
    if (!mounted) return;
    if (saved != null && saved.isNotEmpty) {
      _urlController.text = saved;
      setState(() {});
      // Démarrage 24h/24 : on reprend le dernier lien et la dernière
      // chaîne automatiquement.
      await _controller.restoreLastSource();
      if (mounted) setState(() {});
    }
  }

  @override
  void dispose() {
    _urlController.dispose();
    _searchController.dispose();
    _controller.dispose();
    super.dispose();
  }

  Future<void> _loadSource() async {
    final String url = _urlController.text.trim();
    if (url.isEmpty) {
      setState(() => _sourceError = 'Colle d\'abord un lien HTTPS.');
      return;
    }
    setState(() {
      _loadingSource = true;
      _sourceError = null;
    });
    try {
      await _controller.loadSource(url, autoplay: true);
    } catch (_) {
      // Le message précis est porté par le contrôleur / l'état.
      if (mounted) {
        setState(() => _sourceError = _controller.errorMessage);
      }
    } finally {
      if (mounted) setState(() => _loadingSource = false);
    }
  }

  Future<void> _pasteFromClipboard() async {
    final ClipboardData? data = await Clipboard.getData(Clipboard.kTextPlain);
    final String? text = data?.text?.trim();
    if (text == null || text.isEmpty || !mounted) return;
    _urlController.text = text;
    setState(() {});
    await _loadSource();
  }

  IconData _iconForKind(MediaKind kind) {
    switch (kind) {
      case MediaKind.video:
        return Icons.movie_outlined;
      case MediaKind.audio:
        return Icons.audiotrack_outlined;
      case MediaKind.image:
        return Icons.image_outlined;
      case MediaKind.stream:
        return Icons.live_tv_outlined;
    }
  }

  List<MediaItem> _filteredItems() {
    final String query = _search.trim().toLowerCase();
    return _controller.items.where((MediaItem item) {
      if (_group != null && item.group != _group) return false;
      if (query.isEmpty) return true;
      return item.title.toLowerCase().contains(query) ||
          (item.group?.toLowerCase().contains(query) ?? false) ||
          item.url.toString().toLowerCase().contains(query);
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    return Shortcuts(
      shortcuts: <ShortcutActivator, Intent>{
        const SingleActivator(LogicalKeyboardKey.space):
            const _TogglePlayIntent(),
        const SingleActivator(LogicalKeyboardKey.mediaPlayPause):
            const _TogglePlayIntent(),
        const SingleActivator(LogicalKeyboardKey.keyN):
            const _NextIntent(),
        const SingleActivator(LogicalKeyboardKey.mediaFastForward):
            const _NextIntent(),
        const SingleActivator(LogicalKeyboardKey.keyP):
            const _PreviousIntent(),
        const SingleActivator(LogicalKeyboardKey.mediaRewind):
            const _PreviousIntent(),
      },
      child: Actions(
        actions: <Type, Action<Intent>>{
          _TogglePlayIntent: CallbackAction<_TogglePlayIntent>(
            onInvoke: (_TogglePlayIntent intent) {
              _controller.togglePlayPause();
              return null;
            },
          ),
          _NextIntent: CallbackAction<_NextIntent>(
            onInvoke: (_NextIntent intent) {
              _controller.next();
              return null;
            },
          ),
          _PreviousIntent: CallbackAction<_PreviousIntent>(
            onInvoke: (_PreviousIntent intent) {
              _controller.previous();
              return null;
            },
          ),
        },
        child: Focus(
          autofocus: false,
          child: _buildScaffold(context),
        ),
      ),
    );
  }

  Widget _buildScaffold(BuildContext context) {
    if (_immersive) {
      return Scaffold(
        backgroundColor: Colors.black,
        body: PlayerPanel(
          controller: _controller,
          immersive: true,
          onToggleImmersive: () => setState(() => _immersive = false),
        ),
      );
    }

    return Scaffold(
      appBar: AppBar(
        title: const Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text('ROOST',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 20)),
            Text('Visionnage en ligne 24h/24',
                style: TextStyle(fontSize: 12, color: Colors.white70)),
          ],
        ),
        actions: <Widget>[
          Padding(
            padding: const EdgeInsets.only(right: 12),
            child: AnimatedBuilder(
              animation: _controller,
              builder: (BuildContext context, Widget? child) {
                return Chip(
                  avatar: Icon(
                    _controller.status == RoostStatus.error
                        ? Icons.error_outline
                        : Icons.circle,
                    size: 14,
                    color: _controller.status == RoostStatus.playing
                        ? Colors.greenAccent
                        : _controller.status == RoostStatus.error
                            ? Colors.redAccent
                            : Colors.white54,
                  ),
                  label: Text(_controller.statusLabel),
                );
              },
            ),
          ),
        ],
      ),
      body: LayoutBuilder(
        builder: (BuildContext context, BoxConstraints constraints) {
          final bool wide = constraints.maxWidth >= 960;
          final Widget player = PlayerPanel(
            controller: _controller,
            immersive: false,
            onToggleImmersive: () => setState(() => _immersive = true),
          );

          if (wide) {
            return Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                SizedBox(width: 400, child: _buildSidebar(context)),
                const VerticalDivider(width: 1),
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(16),
                      child: player,
                    ),
                  ),
                ),
              ],
            );
          }

          final double playerHeight =
              (constraints.maxWidth * 9 / 16).clamp(190.0, 340.0);
          return Column(
            children: <Widget>[
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(16),
                  child: SizedBox(height: playerHeight, child: player),
                ),
              ),
              Expanded(child: _buildSidebar(context)),
            ],
          );
        },
      ),
    );
  }

  Widget _buildSidebar(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              TextField(
                controller: _urlController,
                keyboardType: TextInputType.url,
                textInputAction: TextInputAction.go,
                onSubmitted: (_) => unawaited(_loadSource()),
                decoration: const InputDecoration(
                  labelText: 'Lien HTTPS (playlist)',
                  hintText: 'https://exemple.com/liste.m3u',
                  prefixIcon: Icon(Icons.link),
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 8),
              Row(
                children: <Widget>[
                  Expanded(
                    child: FilledButton.icon(
                      onPressed:
                          _loadingSource ? null : () => unawaited(_loadSource()),
                      icon: _loadingSource
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.cloud_download_outlined),
                      label: Text(
                          _loadingSource ? 'Chargement…' : 'Charger le lien'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton(
                    tooltip: 'Coller depuis le presse-papiers',
                    icon: const Icon(Icons.content_paste),
                    onPressed: () => unawaited(_pasteFromClipboard()),
                  ),
                  IconButton(
                    tooltip: 'Recharger le lien',
                    icon: const Icon(Icons.refresh),
                    onPressed: _loadingSource
                        ? null
                        : () => unawaited(_loadSource()),
                  ),
                ],
              ),
              if (_sourceError != null) ...<Widget>[
                const SizedBox(height: 8),
                Text(
                  _sourceError!,
                  style: TextStyle(
                      color: Theme.of(context).colorScheme.error),
                ),
              ],
              const SizedBox(height: 4),
              const Text(
                'Le lien HTTPS peut contenir des liens HTTP : ROOST les '
                'lit directement, avec reprise automatique en cas de '
                'coupure réseau.',
                style: TextStyle(fontSize: 12, color: Colors.white54),
              ),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
          child: TextField(
            controller: _searchController,
            onChanged: (String v) => setState(() => _search = v),
            decoration: const InputDecoration(
              labelText: 'Rechercher un contenu',
              prefixIcon: Icon(Icons.search),
              border: OutlineInputBorder(),
              isDense: true,
            ),
          ),
        ),
        _buildGroupChips(context),
        const Divider(height: 1),
        Expanded(child: _buildList(context)),
      ],
    );
  }

  Widget _buildGroupChips(BuildContext context) {
    return AnimatedBuilder(
      animation: _controller,
      builder: (BuildContext context, Widget? child) {
        final List<String> groups = _controller.groups;
        if (groups.isEmpty) return const SizedBox.shrink();
        return SizedBox(
          height: 44,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            children: <Widget>[
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: ChoiceChip(
                  label: const Text('Tous'),
                  selected: _group == null,
                  onSelected: (_) => setState(() => _group = null),
                ),
              ),
              for (final String group in groups)
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text(group),
                    selected: _group == group,
                    onSelected: (_) =>
                        setState(() => _group = group),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildList(BuildContext context) {
    return AnimatedBuilder(
      animation: _controller,
      builder: (BuildContext context, Widget? child) {
        final List<MediaItem> items = _filteredItems();
        final int total = _controller.items.length;

        if (total == 0) {
          return const Center(
            child: Padding(
              padding: EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: <Widget>[
                  Icon(Icons.cloud_outlined, size: 56, color: Colors.white38),
                  SizedBox(height: 16),
                  Text(
                    '1. Colle ton lien HTTPS\n'
                    '2. Appuie sur « Charger le lien »\n'
                    '3. Choisis un contenu dans la liste',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Colors.white54),
                  ),
                  SizedBox(height: 8),
                  Text(
                    'Vidéo, audio, images et flux du lien s\'afficheront ici.',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Colors.white38, fontSize: 12),
                  ),
                ],
              ),
            ),
          );
        }

        if (items.isEmpty) {
          return const Center(
            child: Text('Aucun contenu ne correspond à la recherche.',
                style: TextStyle(color: Colors.white54)),
          );
        }

        return ListView.builder(
          itemCount: items.length,
          itemBuilder: (BuildContext context, int i) {
            final MediaItem item = items[i];
            final bool isCurrent = item.originalIndex == _controller.currentIndex;
            final String subtitle = <String>[
              if (item.group != null && item.group!.isNotEmpty) item.group!,
              item.kindLabel,
              item.host,
            ].join(' • ');

            return ListTile(
              selected: isCurrent,
              autofocus: isCurrent,
              leading: _buildLeading(item),
              title: Text(item.title, maxLines: 1, overflow: TextOverflow.ellipsis),
              subtitle: Text(subtitle,
                  maxLines: 1, overflow: TextOverflow.ellipsis),
              trailing: isCurrent
                  ? Icon(Icons.equalizer,
                      color: Theme.of(context).colorScheme.secondary)
                  : Icon(
                      item.isAudio
                          ? Icons.music_note_outlined
                          : Icons.play_circle_outline,
                      color: Colors.white38,
                    ),
              onTap: () =>
                  unawaited(_controller.playItem(item.originalIndex)),
            );
          },
        );
      },
    );
  }

  Widget _buildLeading(MediaItem item) {
    final String? logo = item.logoUrl;
    if (logo != null && logo.isNotEmpty) {
      return ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: Image.network(
          logo,
          width: 44,
          height: 44,
          fit: BoxFit.cover,
          errorBuilder: (BuildContext context, Object error, StackTrace? stack) {
            return Icon(_iconForKind(item.kind), size: 36);
          },
        ),
      );
    }
    return Icon(_iconForKind(item.kind), size: 36);
  }
}
