import 'package:shared_preferences/shared_preferences.dart';

/// Stockage local des réglages ROOST (aucune donnée envoyée sur un serveur).
///
/// On mémorise le dernier lien chargé, la dernière position dans la
/// playlist et la position de lecture, afin qu'un téléviseur ou un poste
/// lancé en 24h/24 reprenne exactement là où il s'était arrêté.
class SettingsService {
  const SettingsService();

  static const String _kSourceUrl = 'roost.source_url';
  static const String _kLastIndex = 'roost.last_index';
  static const String _kLastPositionMs = 'roost.last_position_ms';
  static const String _kVolume = 'roost.volume';
  static const String _kRepeatIndex = 'roost.repeat_index';
  static const String _kImageSeconds = 'roost.image_seconds';

  Future<String?> lastSourceUrl() async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    return prefs.getString(_kSourceUrl);
  }

  Future<void> saveSourceUrl(String url) async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kSourceUrl, url);
  }

  Future<int> lastIndex() async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    return prefs.getInt(_kLastIndex) ?? 0;
  }

  Future<void> saveLastIndex(int index) async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    await prefs.setInt(_kLastIndex, index);
  }

  Future<int> lastPositionMs() async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    return prefs.getInt(_kLastPositionMs) ?? 0;
  }

  Future<void> saveLastPositionMs(int ms) async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    await prefs.setInt(_kLastPositionMs, ms);
  }

  Future<double> volume() async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    return prefs.getDouble(_kVolume) ?? 80.0;
  }

  Future<void> saveVolume(double volume) async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    await prefs.setDouble(_kVolume, volume);
  }

  /// 0 = pas de répétition, 1 = tout répéter, 2 = répéter l'actuel.
  Future<int> repeatIndex() async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    return prefs.getInt(_kRepeatIndex) ?? 0;
  }

  Future<void> saveRepeatIndex(int index) async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    await prefs.setInt(_kRepeatIndex, index);
  }

  /// Durée d'affichage d'une image dans une playlist mixte (secondes).
  Future<int> imageSeconds() async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    return prefs.getInt(_kImageSeconds) ?? 8;
  }

  Future<void> saveImageSeconds(int seconds) async {
    final SharedPreferences prefs = await SharedPreferences.getInstance();
    await prefs.setInt(_kImageSeconds, seconds);
  }
}
