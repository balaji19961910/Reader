#!/usr/bin/env bash
#
# Build Reader for Android + macOS, then distribute:
#   - copies the (signed) APK, Reader.app, and a shareable Reader.zip into a
#     destination folder (e.g. your local Google Drive folder)
#   - installs Reader.app into /Applications as the only copy (release/install-mac.sh)
#
# Usage:
#   ./release/release.sh                          # build + copy to the default Drive folder
#   ./release/release.sh "/path/to/Drive/Folder"  # build + copy to a given folder
#   ./release/release.sh --no-build "/path/..."    # skip building, just distribute
#   ./release/release.sh -o                        # also reveal the folder / launch the app when done
#
# NOTE: the destination must be a LOCAL folder path (the mounted Google Drive
#       folder under ~/Library/CloudStorage/...), NOT a drive.google.com link.
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# default destination (used when no folder argument is given)
# My Drive/ReaderApp in Google Drive for desktop, found on this machine (no account or path kept in git)
DRIVE_ROOT="$(ls -d "$HOME"/Library/CloudStorage/GoogleDrive-*/"My Drive" 2>/dev/null | head -1)"
DEFAULT_DEST="${DRIVE_ROOT:+$DRIVE_ROOT/ReaderApp}"

# --- parse args (flags + optional destination folder, any order) ---
#   --minor / --major          bump y / major by hand (drastic changes)
#   --set-version=X.Y.Z         pin an exact version
#   --no-commit                 don't auto-commit the version bump at the end
# (otherwise the patch number auto-increments once per new commit)
NO_BUILD=0
OPEN=0
NO_COMMIT=0
DEST=""
VERSION_FLAGS=()
for a in "$@"; do
  case "$a" in
    --no-build) NO_BUILD=1 ;;
    -o|--open) OPEN=1 ;;
    --no-commit) NO_COMMIT=1 ;;
    --minor) VERSION_FLAGS+=(--minor) ;;
    --major) VERSION_FLAGS+=(--major) ;;
    --set-version=*) VERSION_FLAGS+=(--set "${a#*=}") ;;
    http://*|https://*)
      echo "✗ That looks like a web link. Pass the LOCAL Drive folder path instead," >&2
      echo "  e.g. \"$DEFAULT_DEST\"" >&2
      exit 1
      ;;
    *) DEST="$a" ;;
  esac
done
DEST="${DEST:-$DEFAULT_DEST}"
[[ -n "$DEST" ]] || { echo "✗ Google Drive for desktop not found; pass the destination folder." >&2; exit 1; }

APP="$ROOT/src-tauri/target/release/bundle/macos/Reader.app"
APK_DIR="$ROOT/src-tauri/gen/android/app/build/outputs/apk/universal/release"

# --- 0) version bump (patch auto-increments once per new commit) ---
if [[ "$NO_BUILD" -eq 0 ]]; then
  echo "▶ Versioning…"
  node "$ROOT/release/version.mjs" ${VERSION_FLAGS[@]+"${VERSION_FLAGS[@]}"}
fi

# --- 1) build ---
if [[ "$NO_BUILD" -eq 0 ]]; then
  echo "▶ Building Android APK (aarch64)…"
  npm run tauri android build -- --apk --target aarch64
  echo "▶ Building macOS app…"
  npm run tauri build
fi

# --- 2) locate freshest APK ---
APK="$(ls -t "$APK_DIR"/*.apk 2>/dev/null | head -1 || true)"
[[ -n "$APK" ]] || { echo "✗ No APK in $APK_DIR" >&2; exit 1; }
# install-mac.sh removes the build's copy after installing, so --no-build takes the installed app
[[ -d "$APP" ]] || APP="/Applications/Reader.app"
[[ -d "$APP" ]] || { echo "✗ No app at $APP" >&2; exit 1; }
case "$APK" in
  *-unsigned.apk)
    echo "⚠  APK is UNSIGNED ($(basename "$APK")) — it won't install on a device."
    echo "   Set up src-tauri/gen/android/keystore.properties (see README)." ;;
esac

# --- 3) (install-mac.sh quits a running Reader before it replaces /Applications/Reader.app) ---

# --- 4) distribute to DEST (overwrite) ---
mkdir -p "$DEST"
cp -f "$APK" "$DEST/"
echo "✓ $(basename "$APK") → $DEST/"
# only the zip: Drive stores a raw .app as a plain folder, which breaks it and shows up as a second "Reader"
ditto -c -k --keepParent "$APP" "$DEST/Reader.zip"
echo "✓ Reader.zip → $DEST/"

# --- 5) install locally: /Applications/Reader.app becomes the only copy (the build's copy is removed) ---
"$ROOT/release/install-mac.sh" --no-open

# --- 6) auto-commit the version bump (a "version-only" commit, so it never
#        triggers another bump — see release/version.mjs) ---
if [[ "$NO_BUILD" -eq 0 && "$NO_COMMIT" -eq 0 ]]; then
  VER="$(node -p "require('./release/version.json').version")"
  VFILES=()
  for f in release/version.json src/version.ts package.json \
           src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock; do
    [[ -f "$f" ]] && VFILES+=("$f")
  done
  git add -- "${VFILES[@]}" 2>/dev/null || true
  if git diff --cached --quiet -- "${VFILES[@]}"; then
    echo "• No version changes to commit (v$VER)"
  else
    git commit -m "chore: release v$VER" -- "${VFILES[@]}" >/dev/null
    echo "✓ Committed version bump → v$VER"
  fi
fi

# --- 7) reveal (only with -o / --open) ---
if [[ "$OPEN" -eq 1 ]]; then
  open "$DEST" 2>/dev/null || true
  open /Applications/Reader.app 2>/dev/null || true
fi
echo "✅ Done → $DEST"
