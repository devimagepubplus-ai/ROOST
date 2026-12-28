import 'package:flutter/material.dart';
import 'package:media_kit/media_kit.dart';

import 'ui/home_screen.dart';

/// ROOST — lecteur en ligne 24h/24 pour Android, Android TV, Windows, Linux.
///
/// Un lien HTTPS (playlist) contient des liens de contenus HTTP/HTTPS :
/// vidéo, audio, images et flux sont lus par mpv via media_kit, avec
/// reprise automatique en cas de coupure.
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  MediaKit.ensureInitialized();
  runApp(const RoostApp());
}

class RoostApp extends StatelessWidget {
  const RoostApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'ROOST',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        brightness: Brightness.dark,
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFFFF8A3D),
          brightness: Brightness.dark,
        ),
        scaffoldBackgroundColor: const Color(0xFF0D0F14),
        appBarTheme: const AppBarTheme(
          backgroundColor: Color(0xFF14181F),
          foregroundColor: Colors.white,
        ),
        cardTheme: const CardThemeData(
          color: Color(0xFF171C24),
        ),
        listTileTheme: const ListTileThemeData(
          textColor: Colors.white,
          iconColor: Colors.white70,
        ),
      ),
      home: const HomeScreen(),
    );
  }
}
