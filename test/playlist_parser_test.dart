import 'package:flutter_test/flutter_test.dart';
import 'package:roost/models/media_item.dart';
import 'package:roost/services/playlist_service.dart';

void main() {
  group('PlaylistService.parse', () {
    test('M3U HTTPS contenant des liens HTTP, logos et groupes', () {
      const String content = '''
#EXTM3U
#EXTINF:-1 tvg-logo="https://img.example.com/tf1.png" group-title="Info",TF1
http://server.example.com:8080/tf1/index.m3u8
#EXTINF:-1 group-title="Cinéma",Un film
http://server.example.com/films/movie.mkv
#EXTINF:-1,Radio Jazz
https://radio.example.com/jazz.mp3
#EXTINF:-1,Affiche
http://server.example.com/posters/cinema.jpg
''';
      final List<MediaItem> items = PlaylistService.parse(
        content,
        Uri.parse('https://example.com/liste.m3u'),
      );

      expect(items.length, 4);
      expect(items[0].title, 'TF1');
      expect(items[0].group, 'Info');
      expect(items[0].logoUrl, contains('tf1.png'));
      expect(items[0].url.scheme, 'http');
      expect(items[0].kind, MediaKind.stream);
      expect(items[1].title, 'Un film');
      expect(items[1].kind, MediaKind.video);
      expect(items[2].kind, MediaKind.audio);
      expect(items[3].kind, MediaKind.image);
    });

    test('URLs relatives résolues par rapport au lien HTTPS', () {
      const String content = '''
#EXTINF:-1,Chaîne locale
chaines/local.m3u8
http://autre.example.com/live/abc
''';
      final List<MediaItem> items = PlaylistService.parse(
        content,
        Uri.parse('https://example.com/dir/liste.m3u'),
      );

      expect(items.length, 2);
      expect(
        items[0].url.toString(),
        'https://example.com/dir/chaines/local.m3u8',
      );
      expect(items[1].title, 'abc');
    });

    test('doublons ignorés et #EXTVLCOPT convertis en en-têtes', () {
      const String content = '''
#EXTINF:-1,Chaîne protégée
#EXTVLCOPT:http-referrer=http://referer.example.com/
#EXTVLCOPT:http-user-agent=MonAgent/1.0
http://server.example.com/live/1
#EXTINF:-1,Copie
http://server.example.com/live/1
''';
      final List<MediaItem> items = PlaylistService.parse(
        content,
        Uri.parse('https://example.com/liste.m3u'),
      );

      expect(items.length, 1);
      expect(items[0].httpHeaders['Referer'],
          'http://referer.example.com/');
      expect(items[0].httpHeaders['User-Agent'], 'MonAgent/1.0');
    });

    test('secours : extraction d\'URLs dans un texte quelconque', () {
      const String content =
          'Voici deux liens : http://a.example.com/video.mp4 et '
          'https://b.example.com/radio.mp3 Merci';
      final List<MediaItem> items = PlaylistService.parse(
        content,
        Uri.parse('https://example.com/index'),
      );

      expect(items.length, 2);
      expect(items[0].kind, MediaKind.video);
      expect(items[1].kind, MediaKind.audio);
    });
  });
}
