// S7 (ops/run-1204/s7.md, 4 Dec 2026; built 10 Dec): what `strait init` writes must compile in a fresh app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/cli.mjs';
import { kotlinPackage } from '../src/templates.mjs';
import { HOST, KEY, copyFixture, sink } from './helpers.mjs';

const run = async (args) => {
  const stdout = sink();
  const stderr = sink();
  const code = await main(args, { stdout, stderr, env: {}, isTTY: false });
  return { code, out: stdout.text, err: stderr.text };
};
const findFile = (d, name) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) { const f = findFile(p, name); if (f) return f; } else if (n === name) return p;
  }
  return null;
};

test('item 2: Kotlin package segments that are hard keywords go in backticks; soft keywords stay raw', () => {
  assert.equal(kotlinPackage('in.hilltopshoes.app'), '`in`.hilltopshoes.app');
  assert.equal(kotlinPackage('in.is.app'), '`in`.`is`.app');
  assert.equal(kotlinPackage('com.as.fun.object'), 'com.`as`.`fun`.`object`');
  assert.equal(kotlinPackage('com.data.value.app'), 'com.data.value.app');
  assert.equal(kotlinPackage('com.acme.shop'), 'com.acme.shop');
  assert.equal(kotlinPackage('in.acme.pay'), '`in`.acme.pay');
  assert.equal(kotlinPackage('is.acme.fun.app'), '`is`.acme.`fun`.app');
  assert.equal(kotlinPackage('com.inside.india'), 'com.inside.india');
});

test('item 2 + 5 + 12: Android writes StraitLinks.kt with an escaped package, a debug-only StraitDoctor.kt, and a MainActivity that unsubscribes', async () => {
  const dir = copyFixture('android-kotlin');
  const gradle = join(dir, 'app/build.gradle.kts');
  writeFileSync(gradle, readFileSync(gradle, 'utf8').replace(/namespace = "[^"]+"/, 'namespace = "in.hilltopshoes.app"').replace(/applicationId = "[^"]+"/, 'applicationId = "in.hilltopshoes.app"'));
  const r = await run(['init', dir, '--key', KEY, '--host', HOST, '--scheme', 'hilltop']);
  assert.equal(r.code, 0, r.err);
  const links = readFileSync(findFile(dir, 'StraitLinks.kt'), 'utf8');
  assert.match(links, /^package `in`\.hilltopshoes\.app$/m);
  const doctor = readFileSync(findFile(dir, 'StraitDoctor.kt'), 'utf8');
  assert.match(doctor, /^package `in`\.hilltopshoes\.app$/m);
  assert.match(doctor, /FLAG_DEBUGGABLE/);
  assert.match(doctor, /client\.doctor\(/);
  assert.match(r.out, /StraitDoctor\.check\(this\)/);
  assert.match(r.out, /override fun onDestroy\(\)/);
  assert.match(r.out, /lastLinkId/);
  assert.match(r.out, /android:launchMode="singleTask"/);
});

test('item 2: package in.acme.shop is escaped only in Kotlin source; folder, dashboard step and adb line keep the plain name', async () => {
  const dir = copyFixture('android-kotlin');
  const gradle = join(dir, 'app/build.gradle.kts');
  writeFileSync(gradle, readFileSync(gradle, 'utf8').replace(/namespace = "[^"]+"/, 'namespace = "in.acme.shop"').replace(/applicationId = "[^"]+"/, 'applicationId = "in.acme.shop"'));
  const r = await run(['init', dir, '--key', KEY, '--host', HOST, '--scheme', 'acme']);
  assert.equal(r.code, 0, r.err);
  const file = findFile(dir, 'StraitLinks.kt');
  assert.match(file, /java\/in\/acme\/shop\/StraitLinks\.kt$/);
  assert.match(readFileSync(file, 'utf8'), /^package `in`\.acme\.shop$/m);
  assert.match(r.out, /Package name in\.acme\.shop,/);
  assert.match(r.out, /adb shell pm get-app-links in\.acme\.shop/);
  assert.doesNotMatch(r.out, /`in`/);
});

test('item 1 + 3 + 5 + 13: Flutter template reads .identifier, runs doctor in debug, pushes the link after the first frame, says singleTask', async () => {
  const dir = copyFixture('flutter-app');
  const r = await run(['init', dir, '--key', KEY, '--host', HOST, '--scheme', 'hilltop']);
  assert.equal(r.code, 0, r.err);
  const links = readFileSync(join(dir, 'lib/links.dart'), 'utf8');
  assert.match(links, /\(await FlutterTimezone\.getLocalTimezone\(\)\)\.identifier/);
  assert.match(links, /if \(kDebugMode\)/);
  assert.match(links, /PackageInfo\.fromPlatform\(\)/);
  assert.match(links, /links\.doctor\(appId: info\.packageName\)/);
  assert.match(links, /navigatorKey/);
  assert.match(links, /addPostFrameCallback/);
  assert.match(r.out, /flutter pub add app_links shared_preferences play_install_referrer "flutter_timezone:\^5\.0\.0" package_info_plus/);
  assert.match(r.out, /launchMode="singleTask"/);
  assert.match(r.out, /~\/\.android\/debug\.keystore -alias androiddebugkey/);
});

test('item 4 + 15: bare React Native template sets installTime/appVersion, runs doctor in __DEV__, unpinned install line with device-info, AppDelegate lines', async () => {
  const dir = copyFixture('rn-bare');
  const r = await run(['init', dir, '--key', KEY, '--host', HOST]);
  assert.equal(r.code, 0, r.err);
  const links = readFileSync(join(dir, 'links.ts'), 'utf8');
  assert.match(links, /import DeviceInfo from 'react-native-device-info';/);
  assert.match(links, /installTime: \(\) => DeviceInfo\.getFirstInstallTime\(\)/);
  assert.match(links, /appVersion: DeviceInfo\.getVersion\(\)/);
  assert.match(links, /if \(__DEV__\) links\.doctor\(\{ androidPackage: 'com\.acme\.shop' \}\);/);
  assert.match(r.out, /npm install @straitlink\/react-native @react-native-async-storage\/async-storage@\^2 react-native-play-install-referrer react-native-device-info\n/);
  // the fixture is React Native 0.76: AppDelegate.mm (Objective-C)
  assert.match(r.out, /AppDelegate\.mm/);
  assert.match(r.out, /RCTLinkingManager application:application openURL:url options:options/);
  assert.doesNotMatch(r.out, /AppDelegate\.swift/);
});

test('item 4: React Native 0.77 and later get the Swift AppDelegate lines', async () => {
  const dir = copyFixture('rn-bare');
  const pkg = join(dir, 'package.json');
  writeFileSync(pkg, readFileSync(pkg, 'utf8').replace('"react-native": "0.76.5"', '"react-native": "^0.77.1"'));
  const r = await run(['init', dir, '--key', KEY, '--host', HOST]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /AppDelegate\.swift/);
  assert.match(r.out, /RCTLinkingManager\.application\(app, open: url, options: options\)/);
  assert.doesNotMatch(r.out, /AppDelegate\.mm/);
});

test('item 4 + 11 + 15: Expo uses expo-application, unpinned installs, and the links.ts comment names _layout.tsx', async () => {
  const dir = copyFixture('expo-router');
  const r = await run(['init', dir, '--key', KEY, '--host', HOST]);
  assert.equal(r.code, 0, r.err);
  const links = readFileSync(join(dir, 'links.ts'), 'utf8');
  assert.match(links, /Imported by app\/_layout\.tsx/);
  assert.doesNotMatch(links, /index\.js/);
  assert.match(links, /import \* as Application from 'expo-application';/);
  assert.match(links, /installTime: async \(\) => \(await Application\.getInstallationTimeAsync\(\)\)\.getTime\(\)/);
  assert.match(links, /if \(__DEV__\) links\.doctor\(/);
  assert.match(r.out, /npm install @straitlink\/react-native\n/);
  assert.match(r.out, /npx expo install @react-native-async-storage\/async-storage react-native-play-install-referrer expo-application/);
});

test('item 6: init sends the app IDs to step 2 of the developer page, as doctor does', async () => {
  const dir = copyFixture('rn-bare');
  const r = await run(['init', dir, '--key', KEY, '--host', HOST]);
  assert.match(r.out, /Fill in step 2 of your developer page or Settings › Your app and website/);
  assert.doesNotMatch(r.out, /Apps & stores/);
});

test('item 3: a launcher activity that is not singleTask is named, even when the intent filters are already there', async () => {
  const { manifestLinks } = await import('../src/detect.mjs');
  const flutterCreate = `<manifest><application><activity android:name=".MainActivity" android:exported="true" android:launchMode="singleTop">
    <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
  </activity><activity android:name=".Other" android:launchMode="singleTask"/></application></manifest>`;
  assert.equal(manifestLinks(flutterCreate).launchMode, 'singleTop');
  assert.equal(manifestLinks(flutterCreate.replace(' android:launchMode="singleTop"', '')).launchMode, 'standard');
  const dir = copyFixture('flutter-app');
  const mf = join(dir, 'android/app/src/main/AndroidManifest.xml');
  writeFileSync(mf, flutterCreate.replace('</intent-filter>', `</intent-filter><intent-filter><data android:scheme="https" android:host="${HOST}"/><data android:scheme="hilltop"/></intent-filter><meta-data android:name="flutter_deeplinking_enabled" android:value="false" />`));
  const r = await run(['init', dir, '--key', KEY, '--host', HOST, '--scheme', 'hilltop']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /change android:launchMode="singleTop" to "singleTask"/);
});

test('item 4: an app whose iOS delegate already calls RCTLinkingManager (React Native 0.89 SceneDelegate) is marked done, nothing to paste', async () => {
  const { mkdirSync } = await import('node:fs');
  const dir = copyFixture('rn-bare');
  mkdirSync(join(dir, 'ios/Acmeshop'), { recursive: true });
  writeFileSync(join(dir, 'ios/Acmeshop/SceneDelegate.swift'), 'func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {\n  RCTLinkingManager.scene(scene, openURLContexts: URLContexts)\n}\n');
  const r = await run(['init', dir, '--key', KEY, '--host', HOST]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /iPhone: pass links to React Native \(AppDelegate\)  \[already done\]/);
  assert.match(r.out, /ios\/Acmeshop\/SceneDelegate\.swift already passes links to React Native/);
  assert.doesNotMatch(r.out, /AppDelegate\.mm/);
});

test('item 4: a SceneDelegate without RCTLinkingManager gets the two scene lines, not AppDelegate ones', async () => {
  const { mkdirSync } = await import('node:fs');
  const dir = copyFixture('rn-bare');
  mkdirSync(join(dir, 'ios/Acmeshop'), { recursive: true });
  writeFileSync(join(dir, 'ios/Acmeshop/SceneDelegate.swift'), 'class SceneDelegate: UIResponder, UIWindowSceneDelegate {}\n');
  const r = await run(['init', dir, '--key', KEY, '--host', HOST]);
  assert.match(r.out, /RCTLinkingManager\.scene\(scene, openURLContexts: URLContexts\)/);
  assert.match(r.out, /RCTLinkingManager\.scene\(scene, continue: userActivity\)/);
  assert.doesNotMatch(r.out, /AppDelegate\.mm/);
});
