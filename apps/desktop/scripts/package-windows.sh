#!/usr/bin/env bash
# The desktop shell for Windows (64-bit), built on a Mac with no packaging tool: Electron's own Windows
# runtime, from Electron's GitHub release for the version installed here and checked against that
# release's SHA-256 list, with UFE's code inside. Run `pnpm --filter @ufe/desktop build` first.
#
#   apps/desktop/scripts/package-windows.sh [address]
#
# The address is what the app opens: https, or http://localhost:3000 for a build that tests a local app
# on the same computer. The result is a .zip holding a UFE folder; UFE.exe inside it starts the app.
# It is not code-signed, so Windows SmartScreen asks before running it ("More info" → "Run anyway").
set -euo pipefail

URL="${1:-http://localhost:3000}"
case "$URL" in
  https://*|http://localhost*|http://127.0.0.1*) ;;
  *) echo "The address must be https, or localhost for a local test build: $URL" >&2; exit 1 ;;
esac

HERE="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$HERE/package.json').version")"
ELECTRON_VERSION="$(node -p "require(require.resolve('electron/package.json', { paths: ['$HERE'] })).version")"
ARCH="x64"
ZIP_NAME="electron-v$ELECTRON_VERSION-win32-$ARCH.zip"
RELEASE="https://github.com/electron/electron/releases/download/v$ELECTRON_VERSION"
OUT="$HERE/release"
CACHE="$OUT/cache"
STAGE="$OUT/stage-win"
APP="$STAGE/UFE"

[ -f "$HERE/dist/main.js" ] || { echo "No build: run pnpm --filter @ufe/desktop build first." >&2; exit 1; }

# Electron's Windows runtime, downloaded once and kept; refused unless its checksum matches the release's.
mkdir -p "$CACHE"
if [ ! -f "$CACHE/$ZIP_NAME" ]; then
  curl -fsSL -o "$CACHE/$ZIP_NAME.part" "$RELEASE/$ZIP_NAME"
  mv "$CACHE/$ZIP_NAME.part" "$CACHE/$ZIP_NAME"
fi
curl -fsSL -o "$CACHE/SHASUMS256-$ELECTRON_VERSION.txt" "$RELEASE/SHASUMS256.txt"
EXPECTED="$(grep " \*\?$ZIP_NAME\$" "$CACHE/SHASUMS256-$ELECTRON_VERSION.txt" | awk '{print $1}')"
ACTUAL="$(shasum -a 256 "$CACHE/$ZIP_NAME" | awk '{print $1}')"
if [ -z "$EXPECTED" ] || [ "$EXPECTED" != "$ACTUAL" ]; then
  rm -f "$CACHE/$ZIP_NAME"
  echo "The Electron download does not match its published checksum; deleted it. Run again." >&2
  exit 1
fi

rm -rf "$STAGE" && mkdir -p "$APP"
unzip -q "$CACHE/$ZIP_NAME" -d "$APP"

# The app's code: the compiled shell, its manifest, and the address it opens (as on the Mac).
RES="$APP/resources"
rm -f "$RES/default_app.asar"
mkdir -p "$RES/app/dist"
cp "$HERE"/dist/*.js "$RES/app/dist/"
node -e "
  const p = require('$HERE/package.json');
  require('fs').writeFileSync('$RES/app/package.json', JSON.stringify({ name: 'ufe', productName: 'UFE', version: p.version, description: p.description, main: p.main }, null, 2));
"
printf '%s\n' "$URL" > "$RES/app/ufe-url.txt"

# Electron starts under whatever name its .exe has; the window and taskbar take the product name.
mv "$APP/electron.exe" "$APP/UFE.exe"

ZIP="$OUT/UFE-$VERSION-windows-$ARCH.zip"
rm -f "$ZIP"
(cd "$STAGE" && zip -qry "$ZIP" UFE)
rm -rf "$STAGE"
echo "$ZIP"
