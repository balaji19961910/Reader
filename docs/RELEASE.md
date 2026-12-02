# Release

How Reader is versioned, built, signed and shipped, and what the vault needs before a release.

## 1. Release flow

```mermaid
flowchart TD
  A["Changes committed on a branch"] --> B["Checks: npm run build · Dataview / Mermaid / card checks"]
  B --> C{"Vault changed?<br/>new audio or PDFs"}
  C -- yes --> D["build_library.py → commit + push .reader/media.json"]
  C -- no --> E
  D --> E["./release/release.sh [--minor | --major]"]
  E --> F["version.mjs: bump + stamp version files"]
  F --> G["Android: signed APK (aarch64)"]
  F --> H["macOS: Reader.app"]
  G --> I["Copy APK, Reader.app, Reader.zip to the Drive release folder"]
  H --> I
  I --> J["Install Reader.app into /Applications"]
  J --> K["Auto-commit: chore: release vX.Y.Z"]
  K --> L["Install the APK on the phone; smoke test (muted)"]
```

## 2. Versioning

`MAJOR.MINOR.PATCH`, managed by [`release/version.mjs`](../release/version.mjs). It stamps
`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `src/version.ts`, and records the
history in [`release/version.json`](../release/version.json).

| Change | How |
|---|---|
| **PATCH** | Automatic: once per release on a new commit. A second run on the same commit changes nothing. Commits that touch only version files are ignored. |
| **MINOR** (feature drop) | `./release/release.sh --minor` |
| **MAJOR** (breaking change) | `./release/release.sh --major` |
| Exact version | `./release/release.sh --set-version=2.0.0` |

- **Release notes** come from `git log` since the last release, so commit subjects must be readable.
  They appear as "What's new" on the in-app Help page.
- Android derives `versionCode` from the version. A phone accepts an update only if the code is higher **and**
  the signing key is the same.

## 3. Pre-release checklist

- [ ] `npm run build` passes (TypeScript and Vite).
- [ ] The Study checks in [EDD § Testing](EDD.md#10-testing) still pass: sync against the stand-in API, every vault
      Dataview query, every vault Mermaid diagram, the card parser, the plan parser on the Reading Plan, and a
      progress save + merge against the stand-in API (read-only and read-write), and a Python, JavaScript and (with the
      Mac runner) Java run of one problem.
- [ ] `dist/pyodide/` exists after the build (Python on the device needs it).
- [ ] If audio or PDFs changed in Drive: run `build_library.py`, check that its "not uploaded yet" list is empty,
      commit and push `.reader/media.json`.
- [ ] Before you push the vault, check that origin has no newer "vault backup" commits from a phone or iPad.
      Pull first if it does.
- [ ] `src-tauri/gen/android/keystore.properties` exists (signed APK), see §5.
- [ ] Android permissions and the Android Auto metadata are in the built manifest:
      `aapt2 dump xmltree <apk> --file AndroidManifest.xml | grep -E "StudyService|automotive|FOREGROUND_SERVICE_MEDIA"`.

## 4. Building

### 4.1 The release script

```bash
./release/release.sh                      # patch bump (new commit) + build Android and macOS + distribute
./release/release.sh --minor              # feature release
./release/release.sh --no-build "<dir>"   # copy the last build again, no build
./release/release.sh --no-commit          # skip the final version commit
./release/release.sh -o                   # open the folder / app when done
```

The script:

1. Builds a signed Android APK for `aarch64` and `Reader.app`.
2. Copies the `.apk` and a shareable `Reader.zip` into the release folder (never the raw `.app`: Drive breaks it). The folder must be a
   **local** Drive path under `~/Library/CloudStorage/…`, not a web link.
3. Runs `release/install-mac.sh`: `/Applications/Reader.app` is replaced and becomes the **only copy** on the Mac
   (the build's own copy is removed and forgotten by Launch Services, so Spotlight and Launchpad show one Reader).
4. Commits the version files.

Share `Reader.zip`, not the `.app`, because Drive stores an app bundle as a folder and breaks it.

### 4.2 Every APK goes to Drive

Any APK build (`release.sh`, `npm run tauri android build`, debug or release) also copies the APK to
**Google Drive → My Drive → ReaderApp**, from `app/build.gradle.kts`. Install it on the phone from the Drive app.

| Build | File in Drive |
|---|---|
| Debug | `Reader-debug.apk` (replaced by each debug build) |
| Signed release | `Reader-<version>.apk` (one per version) |
| Unsigned release (no `keystore.properties`) | not copied: it cannot be installed |

- The Drive for desktop folder is found on the Mac (`~/Library/CloudStorage/GoogleDrive-*/My Drive`), so no path or
  account is kept in git. Without Drive for desktop the build still succeeds and says the APK was not copied.
- `READER_DRIVE_FOLDER=<name>` uses another folder in My Drive; `READER_APK_TO_DRIVE=0` turns the copy off.

### 4.3 Single targets (no versioning)

| Target | Command | Output |
|---|---|---|
| Android, debug | `npm run tauri android build -- --apk --debug --target aarch64` | `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk` |
| Android, release | `npm run tauri android build -- --apk --target aarch64` | `…/apk/universal/release/app-universal-release.apk` (+ `.aab` without `--apk`). Always pass `--target aarch64`: without it the APK holds four CPU types (arm64, arm, x86, x86_64) and is about 100 MB instead of about 28 MB. Every phone since about 2017 is arm64 |
| macOS | `npm run tauri build && ./release/install-mac.sh` | `/Applications/Reader.app` — the only copy (the build's `src-tauri/target/release/bundle/macos/Reader.app` is moved there). Never open the build's copy: that makes a second Reader |
| iOS / iPad | `npm run tauri ios build` (Xcode) | `src-tauri/gen/apple/build/…` |
| Windows / Linux | `npm run tauri build` on that OS | NSIS / MSI · AppImage / deb / rpm |

- Tauri does not cross-compile: build each OS on that OS.
- The macOS bundle target is `["app"]`. Add `"dmg"` in `tauri.conf.json` only if Finder automation permission
  is granted.
- The `--` before the flags is required, so that npm passes them on to the Tauri CLI.
- Behind a proxy, export `JAVA_TOOL_OPTIONS` with the proxy settings before an Android build (see README).

## 5. Signing

### Android

- A release APK must be signed with the **same key every time**. Otherwise the phone rejects the update, and the
  only way back is to uninstall, which loses the app's local data.
- The keystore stays outside the repository. Gradle reads its location and passwords from
  `src-tauri/gen/android/keystore.properties`, which is git-ignored and must be recreated on a new machine:

  ```properties
  storeFile=<absolute path to the .jks / .keystore>
  storePassword=<store password>
  keyAlias=<alias>
  keyPassword=<key password>
  ```

- Debug and release builds use different keys. To change between them on a phone, uninstall first, after you
  note that this deletes downloaded audio and on-device review schedules.

### macOS and iOS

- **macOS:** the app is not notarized. On first launch, right-click → Open, or
  run `xattr -dr com.apple.quarantine Reader.app`.
  Sharing without warnings needs an Apple Developer ID (sign + notarize).
- **iOS:** a free Apple ID can sign for your own devices for 7 days. A paid account gives one-year provisioning
  and TestFlight.

## 6. Installing and smoke test

```bash
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
adb shell cmd audio set-volume 3 0     # mute before any playback test
```

Smoke test (about 5 minutes):

1. Study opens; ⚙ shows the saved repository; **Sync now** reports "Notes up to date" or the changed count.
2. A chapter opens; **Read the note** jumps to the chapter heading; a Mermaid diagram draws and opens full screen.
3. The FAANG dashboard shows its Dataview tables with no red error lines.
4. **Review** shows deck counts; one card can be shown and graded.
5. **Plan** shows the current block and today's reading; tick one chapter, then **Save progress now** in ⚙ says
   "Progress saved to Progress/<device>.md" (or the read-only message if the token cannot write).
6. A DSA note → **💻 problems** → a problem → **Run** in Python passes; an endless loop stops at the time limit.
7. A short download finishes; play starts (muted); the lock screen shows the subtopic title.
8. Android Auto (Desktop Head Unit or car, with developer "Unknown sources" on): Study → subject → chapter → play.

### 6.1 Testing without a phone (emulator)

The Android emulator on the Mac runs everything except Bluetooth, a real car and battery use.

```bash
emulator -avd Medium_Phone_API_35 -memory 4096 -cores 4 -no-audio -no-snapshot   # 2 GB is too little: the system restarts
adb shell cmd audio set-volume 3 0                                                 # muted, in any case
npm run tauri android build -- --apk --debug --target aarch64
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
adb forward tcp:9333 localabstract:webview_devtools_remote_$(adb shell pidof com.balaji.reader)
```

- **Look inside the app:** debug builds expose the WebView to Chrome DevTools (`chrome://inspect`, or the
  forwarded port above): run the same checks as in the browser.
- **Test data, not live data:** `npm run tauri android dev` loads the app from the Mac's dev server, where
  `?ghApi=http://localhost:8799` points the sync at a local stand-in for GitHub (`adb reverse tcp:8799 tcp:8799`).
  The Mac runner is reached the same way (`adb reverse tcp:8778 tcp:8778`, address `http://localhost:8778`).
- **Player without Drive:** a debug build lets `adb shell run-as com.balaji.reader` write
  `files/study/<Drive id>.audio`. Use a silent file of the track's real length and sample rate
  (`ffmpeg -f lavfi -i anullsrc=r=22050:cl=mono -t <seconds> -c:a aac -b:a 24k`): a shorter file fails at the first
  subtopic past its end, and the emulator's decoder rejects 8 kHz AAC.
- **Resume:** pause, `adb shell am force-stop com.balaji.reader`, then `adb shell input keyevent KEYCODE_MEDIA_PLAY`:
  the player must start again at the last subtopic.
- Do not build while the app starts on the emulator: a starved emulator restarts its system process, and Tauri's
  WebView library aborts during such a start (see ENHANCEMENTS).

## 7. Rollback

- **Android:** install the previous APK from the Drive release folder. It must have a higher `versionCode`, or
  you must uninstall first, which loses local state. To keep things simple, roll forward with a new patch
  release instead.
- **Vault:** `media.json` and notes are plain git history: `git revert` the commit and push. Reader picks up the
  revert on its next sync.
