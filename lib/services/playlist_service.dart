import 'dart:convert';

import 'package:http/http.dart' as http;

import '../models/media_item.dart';

/// Erreur affichée telle quelle à l'utilisateur (message en français).
class PlaylistException implements Exception {
  PlaylistException(this.message);

  final String message;

  @override
  String toString() => message;
}

/// Charge et comprend le lien source de ROOST.
///
/// Le lien peut être :
/// - une playlist M3U/M3U8 (HTTPS) contenant des liens HTTP ou HTTPS,
///   des noms de chaînes (#EXTINF), des logos et des groupes ;
/// - une liste texte avec une URL par ligne ;
/// - une page ou un texte contenant des URLs (secours : extraction).
///
/// Les URLs relatives sont résolues par rapport à l'adresse du lien,
/// les URLs HTTP des flux sont acceptées telles quelles : l'application
/// n'est pas un navigateur, elle n'a ni restriction « mixed content »,
/// ni restriction CORS.
class PlaylistService {
  const PlaylistService({http.Client? client}) : _client = client;

  final http.Client? _client;

  static const String _userAgent =
      'Mozilla/5.0 (ROOST) AppleWebKit/537.36 (KHTML, like Gecko)';

  Future<List<MediaItem>> loadFromUrl(String input) async {
    final String trimmed = input.trim();
    final Uri? uri = Uri.tryParse(trimmed);
    if (uri == null || !uri.hasScheme ||
        (uri.scheme != 'http' && uri.scheme != 'https') ||
        uri.host.isEmpty) {
      throw PlaylistException(
        'Lien invalide. Colle un lien complet, par exemple : '
        'https://exemple.com/playlist.m3u',
      );
    }

    final bool ownClient = _client == null;
    final http.Client client = _client ?? http.Client();
    try {
      final http.Response response = await client.get(
        uri,
        headers: const <String, String>{
          'User-Agent': _userAgent,
          'Accept': '*/*',
        },
      ).timeout(const Duration(seconds: 30));

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw PlaylistException(
          'Le serveur a répondu ${response.statusCode}. '
          'Vérifie le lien puis réessaie.',
        );
      }

      final String body = utf8.decode(
        response.bodyBytes,
        allowMalformed: true,
      );
      final List<MediaItem> items = parse(body, uri);
      if (items.isEmpty) {
        throw PlaylistException(
          'Aucun lien de contenu trouvé dans cette page. '
          'ROOST attend une playlist (.m3u/.m3u8) ou une liste d\'URLs.',
        );
      }
      return items;
    } on PlaylistException {
      rethrow;
    } catch (e) {
      throw PlaylistException(
        'Impossible de télécharger le lien. Vérifie ta connexion '
        'Internet puis réessaie. ($e)',
      );
    } finally {
      if (ownClient) client.close();
    }
  }

  /// Analyse le contenu d'un lien source. Fonction pure (testable).
  static List<MediaItem> parse(String content, Uri baseUri) {
    final List<MediaItem> items = <MediaItem>[];
    final Set<String> seen = <String>{};

    String? pendingTitle;
    String? pendingLogo;
    String? pendingGroup;
    Map<String, String> pendingHeaders = <String, String>{};

    void resetPending() {
      pendingTitle = null;
      pendingLogo = null;
      pendingGroup = null;
      pendingHeaders = <String, String>{};
    }

    final List<String> lines = content.split(RegExp(r'\r?\n'));
    for (final String rawLine in lines) {
      final String line = rawLine.trim();
      if (line.isEmpty) continue;

      if (line.startsWith('#EXTINF')) {
        final (String?, String?, String?) parsed = _parseExtInf(line);
        pendingTitle = parsed.$1;
        pendingLogo = parsed.$2;
        pendingGroup = parsed.$3;
        continue;
      }
      if (line.startsWith('#EXTVLCOPT')) {
        final MapEntry<String, String>? header = _parseVlcOpt(line);
        if (header != null) pendingHeaders[header.key] = header.value;
        continue;
      }
      if (line.startsWith('#')) continue;

      final Uri? resolved = _resolve(baseUri, line);
      if (resolved == null) continue;

      final String key = resolved.toString();
      if (!seen.add(key)) {
        resetPending();
        continue;
      }

      final String title = (pendingTitle != null && pendingTitle!.isNotEmpty)
          ? pendingTitle!
          : MediaItem.titleFromUrl(resolved);

      items.add(
        MediaItem(
          title: title,
          url: resolved,
          logoUrl: (pendingLogo != null && pendingLogo!.isNotEmpty)
              ? pendingLogo
              : null,
          group: (pendingGroup != null && pendingGroup!.isNotEmpty)
              ? pendingGroup
              : null,
          kind: MediaItem.classify(resolved),
          httpHeaders: Map<String, String>.from(pendingHeaders),
          originalIndex: items.length,
        ),
      );
      resetPending();
    }

    if (items.isEmpty) {
      // Secours : aucun format reconnu, on extrait toutes les URLs http(s)
      // présentes dans le texte (page index, liste brute...).
      final RegExp urlPattern = RegExp(r'''https?://[^\s"'<>\\|]+''');
      for (final RegExpMatch match in urlPattern.allMatches(content)) {
        final String cleaned = _trimUrlTail(match.group(0)!);
        final Uri? uri = Uri.tryParse(cleaned);
        if (uri == null || uri.host.isEmpty) continue;
        if (!seen.add(uri.toString())) continue;
        items.add(
          MediaItem(
            title: MediaItem.titleFromUrl(uri),
            url: uri,
            kind: MediaItem.classify(uri),
            originalIndex: items.length,
          ),
        );
      }
    }

    return items;
  }

  /// #EXTINF:-1 tvg-logo="..." group-title="...",Titre de la chaîne
  /// Retourne (titre, logo, groupe) ; le titre est après la première
  /// virgule qui n'est pas dans des guillemets.
  static (String?, String?, String?) _parseExtInf(String line) {
    final int colon = line.indexOf(':');
    final String rest = colon >= 0 ? line.substring(colon + 1) : line;

    final Map<String, String> attrs = <String, String>{};
    final RegExp attrPattern = RegExp(r'([A-Za-z0-9_-]+)="([^"]*)"');
    for (final RegExpMatch m in attrPattern.allMatches(rest)) {
      attrs[m.group(1)!.toLowerCase()] = m.group(2)!;
    }

    String? title;
    bool inQuotes = false;
    for (int i = 0; i < rest.length; i++) {
      final String ch = rest[i];
      if (ch == '"') inQuotes = !inQuotes;
      if (ch == ',' && !inQuotes) {
        title = rest.substring(i + 1).trim();
        break;
      }
    }

    return (
      (title != null && title.isNotEmpty) ? title : null,
      attrs['tvg-logo'],
      attrs['group-title'],
    );
  }

  /// #EXTVLCOPT:http-referrer=http://...  /  http-user-agent=...
  static MapEntry<String, String>? _parseVlcOpt(String line) {
    final int colon = line.indexOf(':');
    if (colon < 0) return null;
    final String body = line.substring(colon + 1);
    final int eq = body.indexOf('=');
    if (eq < 0) return null;
    final String key = body.substring(0, eq).trim().toLowerCase();
    final String value = body.substring(eq + 1).trim();
    switch (key) {
      case 'http-referrer':
        return MapEntry<String, String>('Referer', value);
      case 'http-user-agent':
        return MapEntry<String, String>('User-Agent', value);
      case 'http-cookie':
        return MapEntry<String, String>('Cookie', value);
      default:
        return null;
    }
  }

  static Uri? _resolve(Uri base, String raw) {
    String s = raw.trim();
    if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
      s = s.substring(1, s.length - 1).trim();
    }
    // En liste texte, ne garder que le premier jeton si des espaces suivent.
    final int space = s.indexOf(RegExp(r'\s'));
    if (space > 0) s = s.substring(0, space);
    if (s.isEmpty) return null;
    // Un mot seul sans « / » ni « . » (« Voici », « Merci »...) est du texte
    // ordinaire d'une page, pas une URL relative : on le rejette pour
    // laisser le secours par extraction d'URLs faire son travail.
    if (!s.contains('/') && !s.contains('.')) return null;
    try {
      final Uri uri = Uri.parse(s);
      if (uri.hasScheme) {
        if (uri.scheme != 'http' && uri.scheme != 'https') return null;
        return uri;
      }
      return base.resolveUri(uri);
    } catch (_) {
      return null;
    }
  }

  static String _trimUrlTail(String url) {
    String result = url;
    while (result.isNotEmpty) {
      final String last = result[result.length - 1];
      if (last == ',' || last == ';' || last == ')' || last == ']' ||
          last == '}') {
        result = result.substring(0, result.length - 1);
      } else {
        break;
      }
    }
    return result;
  }
}
