import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { detectProject, gradlePackage, manifestLinks } from '../src/detect.mjs';
import { installSpecs } from '../src/install.mjs';
import { FIXTURES } from './helpers.mjs';

const d = (n) => detectProject(join(FIXTURES, n));

test('bare React Native: TypeScript, package from build.gradle', () => {
  const p = d('rn-bare');
  assert.equal(p.framework, 'react-native');
  assert.equal(p.typescript, true);
  assert.equal(p.androidPackage, 'com.acme.shop');
  assert.equal(p.sdkInstalled, false);
  assert.deepEqual(p.manifest.hosts, []);
});

test('Expo with Expo Router: scheme, package and bundle id from app.json', () => {
  const p = d('expo-router');
  assert.equal(p.framework, 'expo');
  assert.equal(p.expoRouter, true);
  assert.equal(p.scheme, 'acmeexpo');
  assert.equal(p.androidPackage, 'com.acme.expo');
  assert.equal(p.iosBundleId, 'com.acme.expo');
});

test('Expo Router root: app/, or src/app when it exists (Expo checks src/app first)', () => {
  assert.equal(d('expo-router').routerDir, 'app');
  const dir = mkdtempSync(join(tmpdir(), 'strait-src-app-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { expo: '~54.0.0', 'expo-router': '~6.0.0' } }));
  mkdirSync(join(dir, 'src/app'), { recursive: true });
  assert.equal(detectProject(dir).routerDir, 'src/app');
});

test('Expo without router or TypeScript', () => {
  const p = d('expo-js');
  assert.equal(p.framework, 'expo');
  assert.equal(p.expoRouter, false);
  assert.equal(p.typescript, false);
  assert.equal(p.scheme, null);
});

test('Flutter: name from pubspec, existing intent filters seen', () => {
  const p = d('flutter-app');
  assert.equal(p.framework, 'flutter');
  assert.equal(p.appName, 'acme_shop');
  assert.equal(p.androidPackage, 'com.acme.flutter');
  assert.deepEqual(p.manifest.hosts, ['acme.strait.link']);
  assert.ok(p.manifest.schemes.includes('acmeflutter'));
});

test('native Android: package and Kotlin source root', () => {
  const p = d('android-kotlin');
  assert.equal(p.framework, 'android');
  assert.equal(p.androidPackage, 'com.acme.shop');
  assert.match(p.sourceRoot, /app\/src\/main\/java$/);
  assert.equal(p.appName, 'AcmeShop');
});

test('a folder with no app is not recognised', () => {
  assert.equal(d('unknown'), null);
  assert.equal(d('does-not-exist'), null);
});

test('gradlePackage reads Groovy and Kotlin DSL, prefers applicationId', () => {
  assert.equal(gradlePackage('namespace "a.b"\n applicationId "c.d"'), 'c.d');
  assert.equal(gradlePackage('namespace = "a.b"'), 'a.b');
  assert.equal(gradlePackage('applicationId = "x.y.z"'), 'x.y.z');
  assert.equal(gradlePackage('nothing'), null);
  assert.equal(gradlePackage(null), null);
});

test('manifestLinks lists schemes and hosts once each', () => {
  const m = manifestLinks('<data android:scheme="https" android:host="a.b"/><data android:scheme="https" android:host="a.b"/>');
  assert.deepEqual(m, { schemes: ['https'], hosts: ['a.b'], flutterDeepLinkingOff: false, launchMode: null });
});

const project = (file, text) => {
  const dir = mkdtempSync(join(tmpdir(), 'strait-detect-'));
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), text);
  return detectProject(dir);
};
const RN = { 'react-native': '0.88.2', '@react-native-async-storage/async-storage': '^2.2.0', 'react-native-play-install-referrer': '^2.0.1' };

test('React Native SDK counts as installed under its npm name or its pre-rename name', () => {
  for (const name of ['@straitlink/react-native', '@strait/sdk-react-native']) {
    const p = project('package.json', JSON.stringify({ name: 'shop', dependencies: { ...RN, 'react-native-device-info': '^14.0.0', [name]: '0.8.0' } }));
    assert.equal(p.sdkInstalled, true, name);
  }
});

test('the install step is done only when every package the written file imports is there', () => {
  // The docs' React Native install line: no react-native-device-info, which links.ts imports.
  const rn = (extra) => project('package.json', JSON.stringify({ name: 'shop', dependencies: { ...RN, '@straitlink/react-native': '0.11.9', ...extra } })).sdkInstalled;
  assert.equal(rn({}), false);
  assert.equal(rn({ 'react-native-device-info': '^14.0.0' }), true);
  assert.equal(rn({ expo: '~54.0.0' }), false);
  assert.equal(rn({ expo: '~54.0.0', 'expo-application': '~7.0.0' }), true);

  const flutter = (extra) =>
    project('pubspec.yaml', `name: shop\ndependencies:\n  flutter:\n    sdk: flutter\n  strait_sdk: ^0.10.11\n  app_links: ^7.0.0\n  shared_preferences: ^2.5.0\n  play_install_referrer: ^0.5.0\n  flutter_timezone: ^5.0.0\n${extra}`).sdkInstalled;
  assert.equal(flutter(''), false);
  assert.equal(flutter('  package_info_plus: ^9.0.0\n'), true);

  const android = (extra) =>
    project('app/build.gradle.kts', `plugins { id("com.android.application") }\ndependencies { implementation("${installSpecs().android}") ${extra} }`).sdkInstalled;
  assert.equal(android(''), false);
  assert.equal(android('implementation("com.android.installreferrer:installreferrer:2.2"); implementation("androidx.lifecycle:lifecycle-process:2.8.7")'), true);
});
