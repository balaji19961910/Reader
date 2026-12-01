# Release

One script to build Reader (Android + macOS) and distribute it.

```bash
# build everything and copy to the default Drive folder + /Applications
./release/release.sh

# build, then copy to a specific (local) folder — e.g. a Google Drive folder
./release/release.sh "/Users/you/Library/CloudStorage/GoogleDrive-…/My Drive/Reader"

# skip building, just redistribute the last build
./release/release.sh --no-build "/path/to/folder"
```

What it does:
- `npm run tauri android build -- --apk --target aarch64` → signed APK
- `npm run tauri build` → `Reader.app`
- copies into the destination folder (overwriting): the `.apk` and a shareable `Reader.zip`
- runs `release/install-mac.sh`: installs `Reader.app` into `/Applications` as the only copy (quits a running
  copy first, removes the build's own copy so Spotlight and Launchpad show one Reader)

Mac app only, after any `npm run tauri build`:

```bash
./release/install-mac.sh             # install as the only copy and open it
./release/install-mac.sh --no-open
```

Notes:
- The destination must be a **local folder path** (the mounted Google Drive folder under
  `~/Library/CloudStorage/…`), **not** a `drive.google.com` link.
- Share the **`Reader.zip`**, not the raw `Reader.app` — Google Drive stores a `.app` as a
  folder and the bundle breaks on download (and it showed up as a second "Reader" on the Mac).
- The release APK must be **signed** (`src-tauri/gen/android/keystore.properties`) or it
  won't install; the script warns if it finds an unsigned APK.
- Edit `DEFAULT_DEST` at the top of `release.sh` to change the default folder.
