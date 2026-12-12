// What `strait init` writes and prints, per framework. Every snippet mirrors the
// docs (site/content/docs/sdks/*) so the two never disagree. Install lines come
// from src/install.mjs only.
import { join } from 'node:path';
import { PACKAGES, VERSIONS, installSpecs } from './install.mjs';

const HEADER = (pkg, version) => `Created by \`strait init\` (${pkg} ${version}). Safe to edit.`;

// ---------- integration files ----------

function rnLinks({ key, host }, { withRouting, routerDir = 'app', expo = false, project = {} }) {
  const ids = [project.androidPackage ? `androidPackage: '${project.androidPackage}'` : null, project.iosBundleId ? `iosBundleId: '${project.iosBundleId}'` : null].filter(Boolean);
  const where = !withRouting && expo
    ? `// Imported by ${routerDir}/_layout.tsx (import { links } from '../links'), so the launch link is caught.`
    : `// Import this file once from your entry file (${expo ? 'App.tsx or index.js' : 'index.js'}) so the launch link is caught.`;
  const device = expo
    ? `import * as Application from 'expo-application';`
    : `import DeviceInfo from 'react-native-device-info';`;
  const installTime = expo
    ? `  installTime: async () => (await Application.getInstallationTimeAsync()).getTime(), // a reinstall from a link counts right
  appVersion: Application.nativeApplicationVersion ?? undefined, // which build opened a link, for support`
    : `  installTime: () => DeviceInfo.getFirstInstallTime(), // a reinstall from a link counts right
  appVersion: DeviceInfo.getVersion(), // which build opened a link, for support`;
  return `// ${HEADER(PACKAGES.reactNative, VERSIONS.rnVersion)}
${where}
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PlayInstallReferrer } from 'react-native-play-install-referrer';
${device}
import { createStrait, fromPlayInstallReferrer } from '${PACKAGES.reactNative}';

export const links = createStrait({
  publishableKey: '${key}', // safe in apps; never the secret key
  endpoint: 'https://${host}', // your workspace's link domain
  storage: AsyncStorage, // required for reliable analytics
  installReferrer: fromPlayInstallReferrer(PlayInstallReferrer),
${installTime}
});
${
  withRouting
    ? `
// Every link arrives here: app opened from a link, browser hand-off, and the
// first open after an install (kind: 'deferred'). Past events replay to late
// subscribers, so your navigator can subscribe after start().
links.onLink((e) => {
  console.log('Strait link:', e.kind, e.route, e.matched, e.path);
  if (e.matched && e.path) {
    // Open the screen for e.path with e.params, for example:
    // navigationRef.navigate(screenFor(e.path), e.params);
  }
});
`
    : `
// Routing lives in ${routerDir}/_layout.tsx (links.onLink). This log helps while you set up.
links.onLink((e) => console.log('Strait link:', e.kind, e.route, e.matched, e.path));
`
}
// Debug builds only: checks your key, link domain and app IDs, and prints what to fix (Metro log).
if (__DEV__) links.doctor(${ids.length ? `{ ${ids.join(', ')} }` : ''});
links.start();
`;
}

const nativeIntent = (routerDir) => `// ${HEADER(PACKAGES.reactNative, VERSIONS.rnVersion)}
// Links reach the app through Strait's onLink (${routerDir}/_layout.tsx), which knows the
// real destination. Keep Expo Router from routing the raw link URL.
// If your app has other deep links of its own (a sign-in callback), return \`path\` for those.
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  return '/';
}
`;

function flutterLinks({ key, host }) {
  const f = PACKAGES.flutter;
  return `// ${HEADER(f, VERSIONS.flutterVersion)}
// Call \`await startLinks();\` in main() before runApp.
import 'dart:async';
import 'dart:io' show Platform;
import 'dart:ui';

import 'package:app_links/app_links.dart';
import 'package:${f}/${f}.dart';
import 'package:flutter/foundation.dart' show kDebugMode;
import 'package:flutter/material.dart';
import 'package:flutter_timezone/flutter_timezone.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:play_install_referrer/play_install_referrer.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';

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

late final StraitLinks links;

/// Hand this to MaterialApp(navigatorKey: navigatorKey) so a link can open a screen.
final navigatorKey = GlobalKey<NavigatorState>();

/// "Please update the app": shown when a link needs a newer version than this one.
/// Change appName to your app's name.
void showUpdateSheet(UpdateRequired info) {
  final store = info.storeUrl;
  if (store == null) return; // no App Store ID / package on the Apps page yet
  final w = updateSheetWords(links.platform, appName: 'Your app');
  // A closed app gets the link before runApp: wait for the first frame, like the onLink push below.
  WidgetsBinding.instance.addPostFrameCallback((_) {
    final context = navigatorKey.currentContext;
    if (context == null) return;
    showModalBottomSheet<void>(
      context: context,
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(24, 24, 24, 16),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(w.title, style: Theme.of(sheet).textTheme.titleLarge, textAlign: TextAlign.center),
            const SizedBox(height: 8),
            Text(w.message, textAlign: TextAlign.center),
            const SizedBox(height: 24),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () {
                  Navigator.pop(sheet);
                  launchUrl(Uri.parse(store), mode: LaunchMode.externalApplication);
                },
                child: Text(w.update),
              ),
            ),
            TextButton(onPressed: () => Navigator.pop(sheet), child: Text(w.notNow)),
          ]),
        ),
      ),
    );
  });
  WidgetsBinding.instance.scheduleFrame();
}

Future<void> startLinks() async {
  WidgetsFlutterBinding.ensureInitialized();
  final timezone = (await FlutterTimezone.getLocalTimezone()).identifier; // IANA, e.g. Asia/Kolkata
  final info = await PackageInfo.fromPlatform();
  links = StraitLinks(
    publishableKey: '${key}', // safe in apps; never the secret key
    endpoint: 'https://${host}', // your workspace's link domain
    appVersion: info.version, // links to an app older than your minimum show the update sheet
    // Set here, not after start(): the link that opens a closed app is checked during start().
    onUpdateRequired: showUpdateSheet,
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
    debugPrint('Strait link: \${e.kind.name} \${e.route.value} \${e.matched} \${e.path}');
    if (e.matched && e.path != null) {
      // The link that opened a closed app arrives before runApp, when no Navigator exists yet:
      // push it after the next frame. Open the screen for e.path with e.params, for example:
      WidgetsBinding.instance.addPostFrameCallback((_) {
        // navigatorKey.currentState?.pushNamed(e.path!, arguments: e.params);
      });
      WidgetsBinding.instance.scheduleFrame();
    }
  });

  final appLinks = AppLinks();
  await links.start(
    initialUrl: (await appLinks.getInitialLink())?.toString(),
    urls: appLinks.uriLinkStream.map((u) => u.toString()),
    lifecycle: LifecycleFeed().stream,
  );

  // Debug builds only: checks your key, link domain and app IDs, and prints what to fix.
  if (kDebugMode) {
    await links.doctor(appId: info.packageName);
  }
}
`;
}

// Kotlin's hard keywords can't be package segments unless quoted (`in.hilltopshoes.app`). Soft
// keywords (data, value, by, …) are fine raw. https://kotlinlang.org/docs/keyword-reference.html
const KOTLIN_HARD = new Set(['as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is', 'null', 'object', 'package', 'return', 'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var', 'when', 'while']);
export const kotlinPackage = (pkg) => pkg.split('.').map((s) => (KOTLIN_HARD.has(s) ? `\`${s}\`` : s)).join('.');

function androidDoctor(pkg) {
  return `// ${HEADER(PACKAGES.android, VERSIONS.androidVersion)}
package ${kotlinPackage(pkg)}

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import java.security.MessageDigest

/**
 * Debug builds only: checks your key, link domain and app IDs (this build's signing certificate too),
 * and prints what to fix (logcat tag System.out). Call StraitDoctor.check(this) after StraitLinks.init(this).
 */
object StraitDoctor {
    fun check(context: Context) {
        if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) return
        Thread {
            val pm = context.packageManager
            @Suppress("DEPRECATION")
            val signers = if (Build.VERSION.SDK_INT >= 28) {
                pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo?.apkContentsSigners
            } else {
                pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES).signatures
            } ?: emptyArray()
            val sha256 = signers.map { s ->
                MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString(":") { "%02X".format(it) }
            }
            StraitLinks.client.doctor(context.packageName, sha256)
        }.start()
    }
}
`;
}

function androidLinks({ key, host }, pkg) {
  return `// ${HEADER(PACKAGES.android, VERSIONS.androidVersion)}
package ${kotlinPackage(pkg)}

import android.app.Application
import android.content.Context
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import dev.strait.sdk.AppLifecycleState
import dev.strait.sdk.DeviceFields
import dev.strait.sdk.KeyValueStore
import dev.strait.sdk.StraitClient
import dev.strait.sdk.StraitConfig
import dev.strait.sdk.portraitScreenWidth

/** Call StraitLinks.init(this) from your Application's onCreate(). */
object StraitLinks {
    lateinit var client: StraitClient
        private set

    fun init(app: Application) {
        val prefs = app.getSharedPreferences("links", Context.MODE_PRIVATE)
        client = StraitClient(StraitConfig(
            publishableKey = "${key}",          // safe in apps; never the secret key
            endpoint = "https://${host}",       // your workspace's link domain
            storage = object : KeyValueStore {
                override fun get(key: String) = prefs.getString(key, null)
                override fun set(key: String, value: String) { prefs.edit().putString(key, value).apply() }
            },
            installReferrer = { readInstallReferrer(app) },
            appVersion = { app.packageManager.getPackageInfo(app.packageName, 0).versionName }, // links to an older app trigger the update sheet
            device = {
                val m = app.resources.displayMetrics
                DeviceFields(
                    screenWidth = portraitScreenWidth(m.widthPixels / m.density.toDouble(), m.heightPixels / m.density.toDouble()),
                    pixelRatio = m.density.toDouble(),
                    language = java.util.Locale.getDefault().toLanguageTag(),
                    timezone = java.util.TimeZone.getDefault().id,
                )
            },
            // Network calls block the calling thread; listeners run here too.
            executor = java.util.concurrent.Executors.newSingleThreadExecutor(),
        ))

        ProcessLifecycleOwner.get().lifecycle.addObserver(LifecycleEventObserver { _, e ->
            when (e) {
                Lifecycle.Event.ON_RESUME -> client.onAppState(AppLifecycleState.ACTIVE)
                Lifecycle.Event.ON_PAUSE -> client.onAppState(AppLifecycleState.INACTIVE)
                Lifecycle.Event.ON_STOP -> client.onAppState(AppLifecycleState.BACKGROUND)
                else -> Unit
            }
        })
    }
}

/** The Play Install Referrer: how a link tapped before the install reaches the app. */
fun readInstallReferrer(context: Context): String? {
    val latch = java.util.concurrent.CountDownLatch(1)
    var result: String? = null
    val client = InstallReferrerClient.newBuilder(context).build()
    try {
        client.startConnection(object : InstallReferrerStateListener {
            override fun onInstallReferrerSetupFinished(code: Int) {
                if (code == InstallReferrerClient.InstallReferrerResponse.OK) {
                    result = runCatching { client.installReferrer.installReferrer }.getOrNull()
                }
                latch.countDown()
            }
            override fun onInstallReferrerServiceDisconnected() { latch.countDown() }
        })
        latch.await(5, java.util.concurrent.TimeUnit.SECONDS)
    } catch (_: Exception) {
    } finally {
        runCatching { client.endConnection() }
    }
    return result
}
`;
}

/** The files `strait init` writes, as [{ path (relative), contents, why }]. */
export function integrationFiles(project, opts) {
  const ext = project.typescript ? 'ts' : 'js';
  switch (project.framework) {
    case 'react-native':
      return [{ path: `links.${ext}`, contents: rnLinks(opts, { withRouting: true, project }), why: 'creates the client and handles every link' }];
    case 'expo': {
      const routerDir = project.routerDir ?? 'app';
      // links.ts sits next to the router folder, so the layout's `../links` import finds it.
      const linksPath = project.expoRouter && routerDir === 'src/app' ? `src/links.${ext}` : `links.${ext}`;
      const files = [{ path: linksPath, contents: rnLinks(opts, { withRouting: !project.expoRouter, routerDir, expo: true, project }), why: 'creates the client' }];
      if (project.expoRouter) files.push({ path: `${routerDir}/+native-intent.tsx`, contents: nativeIntent(routerDir), why: 'stops Expo Router routing the raw link URL' });
      return files;
    }
    case 'flutter':
      return [{ path: 'lib/links.dart', contents: flutterLinks(opts), why: 'creates the client and handles every link' }];
    case 'android': {
      const pkg = project.androidPackage ?? 'com.example.app';
      const root = project.sourceRoot ? project.sourceRoot.slice(project.dir.length + 1) : 'app/src/main/java';
      return [
        { path: join(root, ...pkg.split('.'), 'StraitLinks.kt'), contents: androidLinks(opts, pkg), why: 'creates the client and reads the Play Install Referrer' },
        { path: join(root, ...pkg.split('.'), 'StraitDoctor.kt'), contents: androidDoctor(pkg), why: 'checks your setup in debug builds' },
      ];
    }
    default:
      throw new Error(`unknown framework ${project.framework}`);
  }
}

// ---------- printed steps ----------

export function manifestXml({ host, scheme }) {
  return `<activity android:name=".MainActivity" android:launchMode="singleTask" android:exported="true">
  <!-- Verified links: https://${host}/… opens the app directly -->
  <intent-filter android:autoVerify="true">
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="https" android:host="${host}" />
  </intent-filter>
  <!-- Browser hand-off: ${scheme}://shop.example.com/product/42 -->
  <intent-filter>
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="${scheme}" />
  </intent-filter>
</activity>`;
}

function expoAppJson({ host, scheme }, project) {
  return JSON.stringify(
    {
      expo: {
        scheme,
        android: {
          package: project.androidPackage ?? 'com.yourcompany.yourapp',
          intentFilters: [{ action: 'VIEW', autoVerify: true, data: [{ scheme: 'https', host }], category: ['BROWSABLE', 'DEFAULT'] }],
        },
        ios: { bundleIdentifier: project.iosBundleId ?? 'com.yourcompany.yourapp', associatedDomains: [`applinks:${host}`] },
      },
    },
    null,
    2,
  );
}

const EXPO_LAYOUT = `import { Stack, router, useRootNavigationState, type Href } from 'expo-router';
import { useEffect } from 'react';
import { links } from '../links';

export default function RootLayout() {
  const ready = useRootNavigationState()?.key;
  useEffect(() => {
    if (!ready) return;
    // Opened from a link, or first open after install: same callback.
    return links.onLink((e) => {
      if (e.matched && e.path) router.push({ pathname: e.path, params: e.params } as Href);
    });
  }, [ready]);
  return <Stack />;
}`;

// The client lives in Application; the activity unsubscribes in onDestroy and skips an id it already
// handled (onLink replays the last event to a new subscriber, e.g. after a rotation).
const MAIN_ACTIVITY = `private val stops = mutableListOf<() -> Unit>()
private var lastLinkId: String? = null

override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    lastLinkId = savedInstanceState?.getString("strait.lastLinkId")
    val links = StraitLinks.client
    stops += links.onLink { e ->
        if (e.id == lastLinkId) return@onLink // a replay of a link already handled
        lastLinkId = e.id
        runOnUiThread { if (e.matched) navigate(e.path, e.params) }
    }
    if (savedInstanceState == null) links.start(intent?.dataString)
}

override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    intent.dataString?.let(StraitLinks.client::handleUrl) // app was already running
}

override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putString("strait.lastLinkId", lastLinkId)
}

override fun onDestroy() {
    stops.forEach { it() }
    stops.clear()
    super.onDestroy()
}`;

const APPDELEGATE_SWIFT = `// ios/<App>/AppDelegate.swift, inside class AppDelegate (React Native 0.77 and later)
// at the top: import React
func application(_ app: UIApplication, open url: URL,
                 options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
  return RCTLinkingManager.application(app, open: url, options: options)
}

func application(_ application: UIApplication, continue userActivity: NSUserActivity,
                 restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
  return RCTLinkingManager.application(application, continue: userActivity, restorationHandler: restorationHandler)
}`;

const APPDELEGATE_OBJC = `// ios/<App>/AppDelegate.mm (React Native before 0.77)
// at the top: #import <React/RCTLinkingManager.h>
// inside @implementation AppDelegate:
- (BOOL)application:(UIApplication *)application
            openURL:(NSURL *)url
            options:(NSDictionary<UIApplicationOpenURLOptionsKey, id> *)options
{
  return [RCTLinkingManager application:application openURL:url options:options];
}

- (BOOL)application:(UIApplication *)application
    continueUserActivity:(nonnull NSUserActivity *)userActivity
      restorationHandler:(nonnull void (^)(NSArray<id<UIUserActivityRestoring>> * _Nullable))restorationHandler
{
  return [RCTLinkingManager application:application
                   continueUserActivity:userActivity
                     restorationHandler:restorationHandler];
}`;

const SCENE_DELEGATE = `// ios/<App>/SceneDelegate.swift, inside class SceneDelegate
func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
  RCTLinkingManager.scene(scene, openURLContexts: URLContexts)
}

func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
  RCTLinkingManager.scene(scene, continue: userActivity)
}`;

/**
 * iOS hands a tapped link to the app's delegate; React Native sees it only through RCTLinkingManager.
 * Already there (React Native 0.89's SceneDelegate): done. A SceneDelegate: the two scene lines (an
 * AppDelegate's open-URL methods never run in a scene app). Else by version: Swift from 0.77, else
 * Objective-C; unknown version: both.
 */
function appDelegateStep({ reactNativeVersion, iosLinkingIn, iosSceneDelegate }) {
  const title = 'iPhone: pass links to React Native (AppDelegate)';
  if (iosLinkingIn) return { title, done: true, body: `${iosLinkingIn} already passes links to React Native (RCTLinkingManager).` };
  if (iosSceneDelegate) return { title, body: `Your app uses ${iosSceneDelegate}: links arrive there, so add these two methods to it (import React at the top).`, code: SCENE_DELEGATE, lang: 'swift' };
  const m = /(\d+)\.(\d+)/.exec(reactNativeVersion ?? '');
  const swift = m ? Number(m[1]) > 0 || Number(m[2]) >= 77 : null;
  const code = swift === true ? APPDELEGATE_SWIFT : swift === false ? APPDELEGATE_OBJC : `${APPDELEGATE_SWIFT}\n\n${APPDELEGATE_OBJC}`;
  return {
    title,
    body: 'Without these lines a link tapped while the app is open, or any https link, never reaches onLink.',
    code,
    lang: swift === false ? 'objc' : 'swift',
  };
}

// ops/IOS-STATUS-1022.md: iPhone links are live; install matching is opt-in (dashboard "iPhone installs", off until chosen).
const IPHONE_INSTALLS =
  'iPhone install matching is opt-in: choose a method in Dashboard → Settings → iPhone installs (device matching, paste or both; off until you choose) to land people on the link\'s screen after an App Store install.';

const keytool = (fw) =>
  fw === 'expo'
    ? 'keytool -list -v -keystore android/app/debug.keystore -storepass android | grep SHA256   # local builds; EAS builds: eas credentials'
    : fw === 'flutter' || fw === 'android'
      ? 'keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android | grep SHA256'
      : 'keytool -list -v -keystore android/app/debug.keystore -storepass android | grep SHA256';

/**
 * The steps printed after the files are written: [{ title, body, code?, lang? }].
 * `done` marks a step the project already has.
 */
export function nextSteps(project, opts, installSrc) {
  const { host, scheme } = opts;
  const inst = installSpecs(installSrc);
  const pkg = project.androidPackage ?? 'com.yourcompany.yourapp';
  const hasHost = project.manifest.hosts.includes(host);
  const hasScheme = project.manifest.schemes.includes(scheme);
  const steps = [];
  const fw = project.framework;

  // 1. Install. Bare React Native: async-storage 3 needs a KSP build for the app's Kotlin and fails on React Native
  // 0.89 (Kotlin 2.3); 2.x builds (S7 proof, 10 Dec 2026). Expo's `expo install` picks a matching version itself.
  if (fw === 'react-native') {
    steps.push({ title: 'Install the SDK', done: project.sdkInstalled, code: `npm install ${inst.reactNative} @react-native-async-storage/async-storage@^2 react-native-play-install-referrer react-native-device-info`, lang: 'bash' });
  } else if (fw === 'expo') {
    steps.push({ title: 'Install the SDK', done: project.sdkInstalled, code: `npm install ${inst.reactNative}\nnpx expo install @react-native-async-storage/async-storage react-native-play-install-referrer expo-application`, lang: 'bash' });
  } else if (fw === 'flutter') {
    steps.push({ title: 'Add the SDK to pubspec.yaml, then the helper packages', done: project.sdkInstalled, code: `dependencies:\n${inst.flutterPubspec}\n\n# then:\nflutter pub add app_links shared_preferences play_install_referrer "flutter_timezone:^5.0.0" package_info_plus url_launcher`, lang: 'yaml' });
  } else {
    const repo = inst.androidRepository ? `// settings.gradle.kts → dependencyResolutionManagement.repositories\nmaven("${inst.androidRepository}")\n\n` : '';
    steps.push({ title: 'Add the dependencies', done: project.sdkInstalled, code: `${repo}// app/build.gradle.kts → dependencies\nimplementation("${inst.android}")\nimplementation("com.android.installreferrer:installreferrer:2.2")\nimplementation("androidx.lifecycle:lifecycle-process:2.8.7")`, lang: 'kotlin' });
  }

  // 2. Start it
  if (fw === 'react-native') steps.push({ title: 'Load links at startup', body: `Add \`import './links';\` to the top of index.js, then rebuild (npx react-native run-android). The SDK adds a native module, so a Metro reload is not enough.` });
  if (fw === 'react-native') steps.push(appDelegateStep(project));
  if (fw === 'react-native' || fw === 'expo') {
    steps.push({
      title: 'Mount the update sheet once, at the app root',
      body: `Shown when a link needs a newer app than the one installed (set the minimum version in the dashboard, Apps page). ${fw === 'expo' && project.expoRouter ? `Put it in ${project.routerDir ?? 'app'}/_layout.tsx, next to your <Stack />.` : 'Put it next to your navigator in App.tsx.'}`,
      code: `import { StraitUpdateSheet } from '${PACKAGES.reactNative}';\n\n// once, beside your navigator:\n<StraitUpdateSheet appName="Your app" />`,
      lang: 'tsx',
    });
  }
  if (fw === 'expo') {
    steps.push({ title: 'Add link settings to app.json (merge with what you have)', code: expoAppJson(opts, project), lang: 'json', body: `${project.dynamicConfig ? 'Your config is app.config.js/ts, so copy these keys into it by hand. ' : ''}associatedDomains opens links in your iPhone app. ${IPHONE_INSTALLS}` });
    if (project.expoRouter) steps.push({ title: `Route links in ${project.routerDir ?? 'app'}/_layout.tsx`, code: EXPO_LAYOUT, lang: 'tsx' });
    else steps.push({ title: 'Load links at startup', body: "Add `import './links';` to your entry file." });
    steps.push({ title: 'Make a development build (Expo Go cannot load the native module)', code: 'npx expo run:android     # or: eas build --profile development --platform android', lang: 'bash' });
  }
  if (fw === 'flutter') steps.push({ title: 'Start links in main()', code: "import 'links.dart';\n\nFuture<void> main() async {\n  await startLinks();\n  runApp(const MyApp());\n}", lang: 'dart' });
  if (fw === 'android') {
    steps.push({ title: 'Initialise it in your Application', code: 'class App : Application() {\n    override fun onCreate() {\n        super.onCreate()\n        StraitLinks.init(this)\n        StraitDoctor.check(this) // debug builds only\n    }\n}\n// AndroidManifest.xml: <application android:name=".App" …>', lang: 'kotlin' });
    steps.push({ title: 'Pass links from MainActivity', code: MAIN_ACTIVITY, lang: 'kotlin' });
    steps.push({ title: 'Show "please update the app" (optional)', body: `In MainActivity.onCreate, before links.start(...), add the line below; showUpdateSheet is the dialog in the Android SDK README ("When the app is too old for a link"). Without it nothing is shown and the link is not opened.`, code: 'StraitLinks.client.onUpdateRequired { info -> runOnUiThread { showUpdateSheet(info) } }', lang: 'kotlin' });
  }

  // 3. Manifest
  if (fw !== 'expo') {
    const where = fw === 'android' ? 'app/src/main/AndroidManifest.xml' : 'android/app/src/main/AndroidManifest.xml';
    const flutterMeta = '<!-- Flutter only, inside <activity>: let the SDK handle links -->\n<meta-data android:name="flutter_deeplinking_enabled" android:value="false" />';
    const needsFlutterMeta = fw === 'flutter' && !project.manifest.flutterDeepLinkingOff;
    const filtersDone = hasHost && hasScheme;
    const lm = project.manifest.launchMode;
    const launchModeXml = lm && lm !== 'singleTask'
      ? `<!-- On your MainActivity: change android:launchMode="${lm}" to "singleTask", or a link tapped while the app is open starts a second copy -->\nandroid:launchMode="singleTask"`
      : null;
    const done = filtersDone && !needsFlutterMeta && !launchModeXml;
    // init adds INTERNET to a manifest it finds; without one, print it (release builds need it).
    const noManifest = (fw === 'flutter' || fw === 'android') && !project.manifestPath;
    const internetXml = '<!-- Inside <manifest>, above <application> -->\n<uses-permission android:name="android.permission.INTERNET" />';
    steps.push({
      title: `Add the intent filters to ${where}`,
      done,
      body: done
        ? `Already there: ${host} and ${scheme}://.`
        : filtersDone
          ? `The intent filters for ${host} and ${scheme}:// are already there. Add this line inside your main activity:`
          : `Inside your main activity, which needs android:launchMode="singleTask"${fw === 'flutter' ? ' (check an older or hand-made app)' : ''}: otherwise a link tapped while the app is open starts a second copy. Keep the intent filters you already have.`,
      code: done ? undefined : [noManifest ? internetXml : null, filtersDone ? null : manifestXml(opts), needsFlutterMeta ? flutterMeta : null, filtersDone ? launchModeXml : null].filter(Boolean).join('\n'),
      lang: 'xml',
    });
    if (fw !== 'android') {
      steps.push({
        title: 'iPhone',
        body: `In Xcode add Associated Domains → applinks:${host}, and ${scheme} under Info → URL Types.${fw === 'flutter' ? ' Set FlutterDeepLinkingEnabled = NO in Info.plist.' : ''} Links then open your app on the right screen. ${IPHONE_INSTALLS}`,
      });
    }
  }

  // 4. Dashboard + verification files
  steps.push({
    title: 'Fill in step 2 of your developer page or Settings › Your app and website',
    body: `Package name ${pkg}, custom scheme ${scheme}, and the SHA-256 fingerprint of every certificate your app is signed with (debug, upload, and Play App Signing from Play Console → App integrity). For iPhone, your Apple Team ID and bundle ID.`,
    code: keytool(fw),
    lang: 'bash',
  });
  steps.push({
    title: 'Check the verification files your link domain serves',
    body: 'Each returns 404 until the matching fields in step 2 are filled in. assetlinks.json lets Android open https links in the app directly; apple-app-site-association does the same on iPhone.',
    code: `curl https://${host}/.well-known/assetlinks.json\ncurl https://${host}/.well-known/apple-app-site-association`,
    lang: 'bash',
  });

  // 5. Try it
  steps.push({
    title: 'Try it',
    body: 'Rebuild and install the app, then run this. Your log shows a "Strait link:" line. After that, tap a real link from Messages or Gmail.',
    code: `adb shell am start -W -a android.intent.action.VIEW -d "${scheme}://shop.example.com/product/42"\nadb shell pm get-app-links ${pkg}   # look for ${host}: verified`,
    lang: 'bash',
  });
  return steps;
}
