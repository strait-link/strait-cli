# Changelog

## 0.5.2 (29 Dec 2026)

- `strait init --dry-run` works without `--key` and `--host`: it shows the files with example values and says so (it stopped
  with "Missing --key and --host").

## 0.5.1 (25 Dec 2026)

- `strait init` marks "Install the SDK" `[already done]` only when every package its file imports is in the project.
  An app set up from the docs' React Native install line has no `react-native-device-info` (Flutter:
  `package_info_plus`), so the step was hidden and the build could not find the module.
- `strait --version` prints the version (it printed the help and exited 2).

## 0.5.0 (24 Dec 2026)

- `strait move firebase` (Beta, docs/adr/0004): moves the Firebase Dynamic Links your app made. Google ends the service on
  11 January 2027. It finds the page.link links in your Firestore (a collection and field, or a look through every
  collection) or in an export (Google Takeout zip, CSV, NDJSON, JSON, SQL, .gz), asks Google where each one goes at 5
  requests a second, reads your app IDs and Hosting link domains, and sends the links to Strait with a mover token. A
  dry run unless `--yes`; a stopped run goes on where it was; `--out` writes a file the dashboard takes; `--map` writes
  each old link with its new address. Your Google sign-in stays on your computer, and your database is only read.
- Writes today's React Native SDK, 0.11.9.
- Release workflow: a tag whose commit is not on main is refused before anything is published (the same guard as
  the SDK repos). No change to the package.

## 0.4.2 (22 Dec 2026)

- J15 "please update the app" (engine ADR 0240): `strait init` for **React Native / Expo** prints a step to mount
  `<StraitUpdateSheet appName="Your app" />` once at the app root; for **Android (Kotlin)** the written
  `StraitLinks.kt` passes `appVersion` (the app's `versionName`) and a next step shows the optional
  `onUpdateRequired` line for the dialog in the Android SDK README. The sheet only appears when the workspace sets a
  minimum app version on the dashboard Apps page. Flutter's update sheet waits: `lib/links.dart` stays the
  dashboard Flutter page's file, byte for byte, until both change together.
- Writes today's SDKs: React Native 0.11.8, Flutter 0.10.11, iOS 0.11.10, Android 0.10.9.

## 0.4.1 (22 Dec 2026)

- `strait scan [dir]` finds the old links an app still uses, on this computer only (nothing is sent): links of Firebase (page.link), Branch, AppsFlyer, Adjust, Bitly and other tools in your code, the link hosts your app claims (`applinks:`, `android:host`, Expo `app.json` / `app.config.*`), and Firebase Hosting sites that served Dynamic Links. `--json` for agents. Paste any of them into Strait › Your links › Bring your links. It reads only the folder you give it (symbolic links are not followed) and exits 2 when that folder does not exist.

## 0.4.0 (22 Dec 2026)

S7: what `strait init` writes now compiles in a fresh app, and every fix names the place a developer can reach.
- **Flutter:** `links.dart` reads `(await FlutterTimezone.getLocalTimezone()).identifier` (flutter_timezone 5 returns an object; 0.3.7's line did not compile), pushes the opening link after the first frame through a `navigatorKey` (a closed app has no Navigator yet), and runs `doctor` in debug builds (`kDebugMode` + `package_info_plus`, now on the `flutter pub add` line).
- **Kotlin:** a package with a keyword segment (`in.hilltopshoes.app`, `com.is.app`) is written with backticks (`` package `in`.hilltopshoes.app ``), so it compiles. New `StraitDoctor.kt`: debug builds only (`FLAG_DEBUGGABLE`), checks the key, link domain, package and this build's signing certificate; call `StraitDoctor.check(this)` after `StraitLinks.init(this)`. The printed `MainActivity` unsubscribes in `onDestroy` and skips a replayed link id (rotation).
- **React Native:** `links.ts` passes `installTime` and `appVersion` (`react-native-device-info`, now on the install line; Expo: `expo-application`) so reinstalls from a link count right, and runs `doctor` under `__DEV__` with your package and bundle IDs. Bare apps get the iPhone lines that pass links to `RCTLinkingManager`: none when a delegate already does it (the React Native 0.89 template's `SceneDelegate.swift`), the two `scene(…)` methods for another scene-based app, else the AppDelegate methods (Swift for React Native 0.77 and later, `AppDelegate.mm` before).
- **Expo:** the `links.ts` comment says it is imported by `app/_layout.tsx` (it said index.js).
- **Install lines:** `npm install @straitlink/react-native` has no version pin (a pin falls behind npm the day an SDK ships). Bare React Native installs `@react-native-async-storage/async-storage@^2`: 3.x does not build on React Native 0.89 (its KSP plugin stops at Kotlin 2.2).
- **Android manifest step:** says why the activity needs `android:launchMode="singleTask"`.
- **Wording (shared-spec ADR 0002, 10 Dec amendment):** `doctor` fixes send app IDs to "step 2 of your developer page or Settings › Your app and website" and the key and link domain to "step 1 of your developer page", the same words as every Strait SDK (byte-identical doctor vectors). `init` keeps 0.3.8's V13 step names.
- Writes today's SDKs: React Native 0.11.7, Flutter 0.10.10, iOS 0.11.9, Android 0.10.8.

## 0.3.8 (21 Dec 2026)

- **Flutter: `strait init` writes the same `lib/links.dart` as the dashboard's Flutter developer page**, byte for byte (a test compares them). The 0.3.7 file did not compile with flutter_timezone 5 (`getLocalTimezone()` returns a `TimezoneInfo`; the file now reads `.identifier`) and had no `navigatorKey`, which the page's `main.dart` step uses. The new file declares `navigatorKey`, opens the link's screen after the first frame, and runs `links.doctor()` in debug builds. The install line adds `package_info_plus`, and a new step says to pass `navigatorKey: navigatorKey` to `MaterialApp`. Proven on a fresh `flutter create` app (Flutter 3.50.1): `flutter analyze` clean, `flutter build apk --debug` passes.
- Every message, `--help` line, `doctor` fix and README line names the V13 dashboard: keys (publishable and secret) on **your developer page → Keys** (https://app.straitlink.in/dev/keys), the link domain on your developer page, app IDs (package, SHA-256, Team ID) in **step 2 of your developer page**, iPhone install matching on **your developer page → Health**. "Apps & stores", "Setup → Your keys", "Settings → Keys" and "Settings → iPhone installs" no longer exist; a test fails if they come back. The `doctor` fix wording leads the SDKs' shared doctor vectors (contract B23); the SDKs follow in their next release.
- `strait init` and `strait events add` write today's SDKs: React Native 0.11.6 (npm), Flutter 0.10.9 (pub.dev), iOS 0.11.8 (SwiftPM) and Android 0.10.7 (JitPack) (was 0.11.5, 0.10.8, 0.11.6 and 0.10.6).

## 0.3.7 (10 Nov 2026)

- Every message, `--help` line and `doctor` fix now names the dashboard screens as they are: the publishable key and link domain are in **Dashboard → Setup → Your keys** (https://app.straitlink.in/setup#keys) and secret keys in **Dashboard → Settings → Keys** (https://app.straitlink.in/settings#keys). They used to say "Dashboard → Get started" and "Settings → Secret keys", screens the dashboard no longer has. The "no key" errors carry the link. A test fails if the old names come back.
- `strait init` and `strait events add` write today's SDKs: React Native 0.11.5 (npm), Flutter 0.10.8 (pub.dev), iOS 0.11.6 (SwiftPM) and Android 0.10.6 (JitPack) (was 0.11.3, 0.10.6, 0.11.4 and 0.10.4). These carry the wider phone-number rule for `setUserId`.

## 0.3.6 (9 Nov 2026)

- `strait doctor` with a secret key still shows the account checks (`strait app verify`), but they no longer change its exit code: a CI job that already sets `STRAIT_SECRET_KEY` passes or fails exactly as it did on 0.3.4. Add `--strict` to exit 1 when an account check fails or can't run. In `--json`, the top-level `ok` matches the exit code and `verify.ok` keeps the account's own verdict. `strait app verify` is unchanged (exit 1 on any fail or unknown). This replaces 0.3.5's doctor behaviour change.

## 0.3.5 (9 Nov 2026)

- `strait app verify`: one command that says what's wrong with your setup and how to fix it. The same checks as Dashboard › Setup › Integration health (app details, each link domain's files fetched live, SDK reporting in and current, link opens, webhooks), one line each, with the fix under anything that isn't a pass. Exit 1 when a check fails or couldn't run, `--json` for AI agents and CI. Needs a secret key (`STRAIT_SECRET_KEY`, read or full access).
- `strait app`: the setup Strait has for your workspace: Android package and fingerprints, iPhone App ID, each link domain and whether its files are served, and the SDK version each platform last sent.
- `strait doctor` with a secret key also runs `strait app verify` and prints its checks under "Account" (`--host` is then optional). Checks that can't run say "Could not check" and fail the run. **Behaviour change:** a CI job that already sets `STRAIT_SECRET_KEY` now gets these account checks in `doctor` too (and exit 1 on an account failure); to keep a host-only check, run `env -u STRAIT_SECRET_KEY npx @straitlink/cli doctor --host …`.

## 0.3.4 (9 Nov 2026)

- `strait init` and `strait events add` write today's SDKs: React Native 0.11.3 (npm), Flutter 0.10.6 (pub.dev), iOS 0.11.4 (SwiftPM) and Android 0.10.4 (JitPack) (was 0.11.0, 0.10.2, 0.11.1 and 0.10.1). A new app now starts with the install campaign tags, the SDK naming itself in its reports, and iPhone install matching across IPv4 / IPv6.
- These can't fall behind again: CI checks every pin against npm, pub.dev and the SDK tags on each push, every day, and before each release, and fails when one is older than the latest (`npm run check:sdk-versions`).

## 0.3.3 (9 Nov 2026)

- `strait init` for Flutter and Android (Kotlin) adds the INTERNET permission to `AndroidManifest.xml` when it's missing. Flutter's template declares it only for debug and profile builds, so a release build couldn't reach Strait (no deferred match, no install recorded). The edit is one line after `<manifest>`, made once (a second run leaves the file alone), listed under "Edited:" and shown by `--dry-run` without writing. React Native and Expo are unchanged: their templates already have it.

## 0.3.2 (8 Nov 2026)

- `strait init` writes the SDKs that carry the `doctor()` "Apps & stores" fix: Android 0.10.1 (JitPack), iOS 0.11.1 (SwiftPM) and Flutter 0.10.2 (was 0.10.0, 0.11.0 and 0.10.1), so an app set up with `init` gets the same next step from `doctor()` as from `strait doctor`.

## 0.3.1 (7 Nov 2026)

- `strait init` writes React Native 0.11.0 (now on npm, was 0.10.2).
- `strait doctor` and `strait test`: on a link domain before Dashboard → Apps & stores is filled in (Strait answers 404 `{"error":"not configured"}`), the finding is `app.none` with "Fill in Dashboard → Apps & stores (package name and SHA-256 fingerprint / Team ID and bundle ID), wait a minute, then check again", the same step `strait init` gives, not `host.file_missing` ("use your Strait link domain as endpoint"). Same wording as `doctor()` in the SDKs (51 shared vectors, shared-spec ADR 0002 amendment).

## 0.3.0 (7 Nov 2026)

- `strait events add`: the Flutter snippet shows `eventId` (strait_sdk 0.10.0+ has it); the React Native one says `eventId` needs 0.11.0+.
- `strait init` writes setup for today's SDKs: Android 0.10.0 (JitPack), iOS 0.11.0 (SwiftPM), and Flutter 0.10.1 (was 0.8.4, 0.9.5 and 0.9.7); React Native stays 0.10.2 until 0.11.0 is on npm. `strait events add` reads the same versions and says the iOS/Android `eventId` needs them.
- `strait test`: one pass/fail list that says you're set up right: the engine answers, the secret key is valid (which workspace, test or live), and the workspace's link domain serves apple-app-site-association and assetlinks.json. Exit 1 on any failure, `--json` for CI.
- `strait events add <name>`: prints ready-to-paste event tracking code for React Native, Flutter, iOS, Android or the web (detected from the project files, or `--platform`), using each SDK's real `trackEvent` call.
- `strait events add --platform web` prints `@straitlink/web`'s new `trackEvent` instead of a hand-written `POST /v1/event` (needs the web SDK release that adds it).

## 0.2.2 (4 Nov 2026)

- `strait init` on an Expo Router project whose routes live in `src/app` writes `src/app/+native-intent.tsx` and `src/links.ts` (was `app/` at the root, which Expo Router then ignored) and points you at `src/app/_layout.tsx`.

## 0.2.1 (3 Nov 2026)

- `strait init` writes setup for today's SDKs: React Native 0.10.2, Flutter 0.9.7, iOS 0.9.5 (Android stays 0.8.4), the versions npm, pub.dev and the Swift tags have, same as the website.
- Release workflow: a tag whose version is already on npm runs the tests and skips the publish instead of failing.

## 0.1.4 (24 Oct 2026)

- Writes setup for today's SDKs: React Native 0.9.3, iOS 0.9.4, Android 0.8.3 (Flutter stays 0.9.3), the same as the website.
- Repository and issue links, and the GitHub owner in printed install lines, point at strait-link (the org since 23 Oct).

## 0.1.3 (24 Oct 2026)

- package.json `repository`, `bugs` and `homepage` point at github.com/strait-link/strait-cli (the npm page linked to a repo that does not exist). No code change.
