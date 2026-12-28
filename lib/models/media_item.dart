/// ROOST — un élément de contenu lu depuis le lien source.
///
/// Le lien HTTPS chargé au départ peut contenir des liens vidéo, audio,
/// image ou des flux (HLS/HTTP) : chaque entrée est classée pour être
/// présentée correctement dans l'interface et lue par le bon moteur.
enum MediaKind { video, audio, image, stream }

class MediaItem {
  const MediaItem({
    required this.title,
    required this.url,
    this.logoUrl,
    this.group,
    this.kind = MediaKind.stream,
    this.httpHeaders = const <String, String>{},
    this.originalIndex = 0,
  });

  /// Titre affichable (nom de la chaîne / du contenu).
  final String title;

  /// URL du contenu (http ou https, absolue après résolution).
  final Uri url;

  /// Logo éventuel fourni par la playlist (#EXTINF tvg-logo).
  final String? logoUrl;

  /// Groupe éventuel fourni par la playlist (#EXTINF group-title).
  final String? group;

  final MediaKind kind;

  /// En-têtes HTTP à envoyer au serveur du flux (Referer, User-Agent...),
  /// issus des lignes #EXTVLCOPT de la playlist quand elles existent.
  final Map<String, String> httpHeaders;

  /// Position dans la playlist complète (avant filtrage par recherche/groupe).
  final int originalIndex;

  bool get isImage => kind == MediaKind.image;
  bool get isAudio => kind == MediaKind.audio;
  bool get isVideo => kind == MediaKind.video || kind == MediaKind.stream;
  String get host => url.host;

  String get kindLabel {
    switch (kind) {
      case MediaKind.video:
        return 'Vidéo';
      case MediaKind.audio:
        return 'Audio';
      case MediaKind.image:
        return 'Image';
      case MediaKind.stream:
        return 'Flux';
    }
  }

  static const Set<String> _imageExt = <String>{
    'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'svg',
  };
  static const Set<String> _audioExt = <String>{
    'mp3', 'aac', 'ogg', 'oga', 'wav', 'flac', 'm4a', 'opus', 'wma',
  };
  static const Set<String> _videoExt = <String>{
    'mp4', 'mkv', 'webm', 'avi', 'mov', 'mpg', 'mpeg', 'm4v', '3gp',
    'ts', 'vob', 'wmv', 'flv',
  };
  static const Set<String> _streamExt = <String>{'m3u', 'm3u8'};

  /// Classe un contenu d'après l'extension de son URL (sans la requête).
  /// Sans extension connue, on suppose un flux lu par mpv.
  static MediaKind classify(Uri uri) {
    final String ext = extensionOf(uri);
    if (_imageExt.contains(ext)) return MediaKind.image;
    if (_audioExt.contains(ext)) return MediaKind.audio;
    if (_videoExt.contains(ext)) return MediaKind.video;
    if (_streamExt.contains(ext)) return MediaKind.stream;
    return MediaKind.stream;
  }

  static String extensionOf(Uri uri) {
    final List<String> segments = uri.pathSegments;
    if (segments.isEmpty) return '';
    final String last = segments.last.toLowerCase();
    final int dot = last.lastIndexOf('.');
    if (dot < 0 || dot == last.length - 1) return '';
    return last.substring(dot + 1);
  }

  /// Titre de secours déduit de l'URL : nom du fichier, sinon l'hôte.
  static String titleFromUrl(Uri uri) {
    final List<String> segments =
        uri.pathSegments.where((String s) => s.isNotEmpty).toList();
    if (segments.isNotEmpty) {
      String name = segments.last;
      try {
        name = Uri.decodeComponent(name);
      } catch (_) {
        // On garde le nom tel quel s'il n'est pas décodable.
      }
      if (name.isNotEmpty) return name;
    }
    return uri.host.isEmpty ? uri.toString() : uri.host;
  }

  @override
  String toString() => 'MediaItem($title, $url, $kind)';
}
