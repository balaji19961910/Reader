#!/usr/bin/env bash
# Installs the freshly built Reader.app as the only copy on this Mac:
#   1. quits a running Reader;
#   2. replaces /Applications/Reader.app with the build (src-tauri/target/release/bundle/macos/Reader.app);
#   3. removes the build's own copy and forgets it in Launch Services, so Spotlight, Launchpad and "Open with"
#      show one Reader, not two;
#   4. opens /Applications/Reader.app (skip with --no-open).
# App data is kept: it belongs to the bundle id (com.balaji.reader), not to the bundle's folder.
# Run after `npm run tauri build`; release/release.sh calls it too.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/src-tauri/target/release/bundle/macos/Reader.app"
DEST="/Applications/Reader.app"
LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
OPEN=1
[[ "${1:-}" == "--no-open" ]] && OPEN=0

if [[ ! -d "$APP" ]]; then
  # nothing new: the last build is already installed (install removes the build's copy)
  [[ -d "$DEST" ]] || { echo "✗ No build at $APP (run: npm run tauri build)" >&2; exit 1; }
  echo "• No new build; $DEST is the installed copy"
  [[ "$OPEN" -eq 1 ]] && open "$DEST"
  exit 0
fi

osascript -e 'quit app "Reader"' >/dev/null 2>&1 || true
for _ in 1 2 3 4 5; do pgrep -xq Reader || break; sleep 1; done
pkill -x Reader 2>/dev/null || true

rm -rf "$DEST"
ditto "$APP" "$DEST"
rm -rf "$APP"
"$LSREG" -u "$APP" >/dev/null 2>&1 || true
"$LSREG" -f "$DEST" >/dev/null 2>&1 || true
echo "✓ Reader $(defaults read "$DEST/Contents/Info" CFBundleShortVersionString) → $DEST (build copy removed)"

[[ "$OPEN" -eq 1 ]] && open "$DEST"
exit 0
