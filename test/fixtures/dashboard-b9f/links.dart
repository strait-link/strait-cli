// Created by `strait init` (strait_sdk 0.10.11). Safe to edit.
// Call `await startLinks();` in main() before runApp.
import 'dart:async';
import 'dart:io' show Platform;
import 'dart:ui';

import 'package:app_links/app_links.dart';
import 'package:strait_sdk/strait_sdk.dart';
import 'package:flutter/foundation.dart' show kDebugMode;
import 'package:flutter/widgets.dart';
import 'package:flutter_timezone/flutter_timezone.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:play_install_referrer/play_install_referrer.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Persists the once-per-install flag and unsent open reports.
class PrefsStore implements KeyValueStore {
  PrefsStore(this.prefs);
  final SharedPreferences prefs;
  @override
  Future<String?> get(String key) async => prefs.getString(key);
  @override
  Future<void> set(String key, String value) => prefs.setString(key, value);
}

/// Feeds Flutter lifecycle changes to the SDK.
class LifecycleFeed with WidgetsBindingObserver {
  final _ctl = StreamController<AppLifecycle>.broadcast(sync: true);
  Stream<AppLifecycle> get stream => _ctl.stream;
  LifecycleFeed() { WidgetsBinding.instance.addObserver(this); }
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => _ctl.add(switch (state) {
        AppLifecycleState.resumed => AppLifecycle.active,
        AppLifecycleState.inactive => AppLifecycle.inactive,
        _ => AppLifecycle.background,
      });
}

/// Hand this to MaterialApp(navigatorKey: navigatorKey) in main.dart.
final navigatorKey = GlobalKey<NavigatorState>();

late final StraitLinks links;

Future<void> startLinks() async {
  WidgetsFlutterBinding.ensureInitialized();
  final timezone = (await FlutterTimezone.getLocalTimezone()).identifier; // IANA, e.g. Asia/Kolkata
  links = StraitLinks(
    publishableKey: 'st_pub_live_4ca7043806a645278205b954a337c2d2', // safe in apps; never the secret key
    endpoint: 'https://tiffinly.localhost', // your workspace's link domain
    platform: Platform.isIOS ? 'ios' : Platform.isAndroid ? 'android' : 'other',
    storage: PrefsStore(await SharedPreferences.getInstance()),
    installReferrer: () async =>
        Platform.isAndroid ? (await PlayInstallReferrer.installReferrer).installReferrer : null,
    deviceFields: () {
      final view = PlatformDispatcher.instance.views.first;
      return DeviceFields(
        screenWidth: portraitScreenWidth(view.physicalSize.width / view.devicePixelRatio, view.physicalSize.height / view.devicePixelRatio),
        pixelRatio: view.devicePixelRatio,
        language: PlatformDispatcher.instance.locale.toLanguageTag(),
        timezone: timezone,
      );
    },
  );

  // Every link arrives here: app opened from a link, browser hand-off, and the
  // first open after an install.
  links.onLink.listen((e) {
    debugPrint('Strait link: ${e.kind.name} ${e.route.value} ${e.matched} ${e.path}');
    if (e.matched && e.path != null) {
      // The link that opened a closed app arrives before runApp, when no Navigator exists yet:
      // push it after the next frame (step 4 maps the paths).
      WidgetsBinding.instance.addPostFrameCallback(
          (_) => navigatorKey.currentState?.pushNamed(e.path!, arguments: e.params));
      WidgetsBinding.instance.scheduleFrame();
    }
  });

  final appLinks = AppLinks();
  await links.start(
    initialUrl: (await appLinks.getInitialLink())?.toString(),
    urls: appLinks.uriLinkStream.map((u) => u.toString()),
    lifecycle: LifecycleFeed().stream,
  );

  if (kDebugMode) {
    final info = await PackageInfo.fromPlatform();
    await links.doctor(appId: info.packageName);
  }
}