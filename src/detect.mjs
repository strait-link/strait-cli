// Works out what kind of app lives in a folder, by reading its files only (no
// commands run, nothing written).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGES } from './install.mjs';

export const FRAMEWORKS = ['react-native', 'expo', 'flutter', 'android'];
export const LABELS = { 'react-native': 'React Native', expo: 'Expo', flutter: 'Flutter', android: 'Android (Kotlin)' };

const read = (f) => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};
const readJson = (f) => {
  const t = read(f);
  if (t == null) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
};
const first = (dir, names) => names.map((n) => join(dir, n)).find((p) => existsSync(p)) ?? null;

/** applicationId (or namespace) from an app-module Gradle file. */
// The React Native SDK under its npm name, or its pre-rename name (GitHub installs of older tags).
const hasRnSdk = (deps) => Boolean(deps[PACKAGES.reactNative] || deps['@strait/sdk-react-native']);

// "Installed" means the SDK and every package the file we write imports: the docs' install line has fewer, and
// "[already done]" on the install step then hid a build that can't find its module.
const RN_HELPERS = ['@react-native-async-storage/async-storage', 'react-native-play-install-referrer'];
const FLUTTER_PACKAGES = ['strait_sdk', 'app_links', 'shared_preferences', 'play_install_referrer', 'flutter_timezone', 'package_info_plus'];
const hasRnPackages = (deps, extra) => hasRnSdk(deps) && [...RN_HELPERS, extra].every((name) => Boolean(deps[name]));

export function gradlePackage(text) {
  if (!text) return null;
  const m = /\bapplicationId\s*(?:=\s*)?["']([A-Za-z][\w.]*)["']/.exec(text) ?? /\bnamespace\s*(?:=\s*)?["']([A-Za-z][\w.]*)["']/.exec(text);
  return m ? m[1] : null;
}

/** The scheme(s) and hosts already declared in an AndroidManifest.xml. */
export function manifestLinks(text) {
  if (!text) return { schemes: [], hosts: [], flutterDeepLinkingOff: false, launchMode: null };
  const schemes = [...text.matchAll(/android:scheme="([^"]+)"/g)].map((m) => m[1]);
  const hosts = [...text.matchAll(/android:host="([^"]+)"/g)].map((m) => m[1]);
  const flutterDeepLinkingOff = /android:name="flutter_deeplinking_enabled"\s+android:value="false"/.test(text);
  // The launcher activity's launchMode (flutter create writes singleTop; links need singleTask, S7 item 3).
  const launcher = [...text.matchAll(/<activity\b[^>]*>[\s\S]*?<\/activity>/g)].map((m) => m[0]).find((a) => /android\.intent\.category\.LAUNCHER/.test(a));
  const launchMode = launcher ? (/android:launchMode="([^"]+)"/.exec(launcher)?.[1] ?? 'standard') : null;
  return { schemes: [...new Set(schemes)], hosts: [...new Set(hosts)], flutterDeepLinkingOff, launchMode };
}

/**
 * Bare React Native's iOS delegates: which file already passes links to React Native (RCTLinkingManager),
 * and whether the app is scene-based (React Native 0.89's template has a SceneDelegate that does it).
 */
function iosDelegates(dir) {
  const ios = join(dir, 'ios');
  const files = [];
  try {
    for (const d of readdirSync(ios)) {
      for (const n of ['SceneDelegate.swift', 'AppDelegate.swift', 'AppDelegate.mm']) {
        const p = join(ios, d, n);
        if (existsSync(p)) files.push({ rel: `ios/${d}/${n}`, text: read(p) ?? '' });
      }
    }
  } catch { /* no ios folder */ }
  return {
    iosLinkingIn: files.find((f) => /RCTLinkingManager/.test(f.text))?.rel ?? null,
    iosSceneDelegate: files.find((f) => f.rel.endsWith('SceneDelegate.swift'))?.rel ?? null,
  };
}

/** The Java/Kotlin source root for an Android app module, if it exists. */
function androidSourceRoot(appDir) {
  for (const s of ['src/main/java', 'src/main/kotlin']) {
    const p = join(appDir, s);
    if (existsSync(p) && statSync(p).isDirectory()) return p;
  }
  return null;
}

/**
 * Returns null when the folder holds no app we recognise, otherwise:
 * { framework, label, typescript, expoRouter, appName, androidPackage, iosBundleId,
 *   scheme, manifestPath, manifest: {schemes, hosts}, sdkInstalled, files: {...} }
 */
export function detectProject(dir) {
  const pkg = readJson(join(dir, 'package.json'));
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const pubspec = read(join(dir, 'pubspec.yaml'));
  const base = { appName: null, androidPackage: null, iosBundleId: null, scheme: null, typescript: false, expoRouter: false, sdkInstalled: false };

  if (pkg && deps.expo) {
    const app = readJson(join(dir, 'app.json'));
    const expo = app?.expo ?? app ?? {};
    const scheme = Array.isArray(expo.scheme) ? expo.scheme[0] : expo.scheme;
    return finish(dir, {
      ...base,
      framework: 'expo',
      typescript: existsSync(join(dir, 'tsconfig.json')),
      expoRouter: Boolean(deps['expo-router']),
      // Expo Router's root: src/app when it exists, else app (@expo/metro-config getRouterDirectory).
      routerDir: deps['expo-router'] && existsSync(join(dir, 'src', 'app')) ? 'src/app' : 'app',
      appName: expo.name ?? pkg.name ?? null,
      androidPackage: expo.android?.package ?? null,
      iosBundleId: expo.ios?.bundleIdentifier ?? null,
      scheme: typeof scheme === 'string' ? scheme : null,
      sdkInstalled: hasRnPackages(deps, 'expo-application'),
      dynamicConfig: !app && Boolean(first(dir, ['app.config.js', 'app.config.ts'])),
      androidDir: join(dir, 'android'),
    });
  }
  if (pkg && deps['react-native']) {
    return finish(dir, {
      ...base,
      framework: 'react-native',
      typescript: existsSync(join(dir, 'tsconfig.json')),
      reactNativeVersion: deps['react-native'] ?? null, // 0.77+ has a Swift AppDelegate
      ...iosDelegates(dir),
      appName: readJson(join(dir, 'app.json'))?.name ?? pkg.name ?? null,
      androidPackage: gradlePackage(read(first(join(dir, 'android/app'), ['build.gradle', 'build.gradle.kts']) ?? '')),
      sdkInstalled: hasRnPackages(deps, 'react-native-device-info'),
      androidDir: join(dir, 'android'),
    });
  }
  if (pubspec && /\bsdk:\s*flutter\b/.test(pubspec)) {
    return finish(dir, {
      ...base,
      framework: 'flutter',
      appName: /^name:\s*(\S+)/m.exec(pubspec)?.[1] ?? null,
      androidPackage: gradlePackage(read(first(join(dir, 'android/app'), ['build.gradle', 'build.gradle.kts']) ?? '')),
      sdkInstalled: FLUTTER_PACKAGES.every((name) => new RegExp(`^\\s{2}${name}:`, 'm').test(pubspec)),
      androidDir: join(dir, 'android'),
    });
  }
  const appGradle = first(join(dir, 'app'), ['build.gradle.kts', 'build.gradle']);
  const appGradleText = appGradle ? read(appGradle) : null;
  if (appGradleText && /com\.android\.application|android\.application/.test(appGradleText)) {
    return finish(dir, {
      ...base,
      framework: 'android',
      appName: /rootProject\.name\s*=\s*["']([^"']+)["']/.exec(read(first(dir, ['settings.gradle.kts', 'settings.gradle']) ?? '') ?? '')?.[1] ?? null,
      androidPackage: gradlePackage(appGradleText),
      sdkInstalled: ['strait-sdk-android', 'installreferrer', 'lifecycle-process'].every((name) => appGradleText.includes(name)),
      androidDir: dir,
      sourceRoot: androidSourceRoot(join(dir, 'app')),
    });
  }
  return null;
}

function finish(dir, p) {
  const manifestPath = p.androidDir ? first(p.androidDir, ['app/src/main/AndroidManifest.xml']) : null;
  const { androidDir, ...rest } = p;
  return { ...rest, label: LABELS[p.framework], dir, manifestPath, manifest: manifestLinks(manifestPath ? read(manifestPath) : null) };
}

/** Folders are listed in error messages so people can see why nothing matched. */
export function describeFolder(dir) {
  try {
    return readdirSync(dir).filter((n) => !n.startsWith('.')).slice(0, 12).join(', ') || '(empty)';
  } catch {
    return '(missing)';
  }
}
