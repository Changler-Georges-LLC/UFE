#!/usr/bin/env bash
# US-071: the desktop shell as a Mac app in a .dmg, from the Electron runtime already installed — no
# packaging tool. Run `pnpm --filter @ufe/desktop build` first (it refuses unless the web suite passes).
#
#   apps/desktop/scripts/package-mac.sh [address]
#
# The address is what the app opens: https, or http://localhost:3000 for a build that tests the local
# app. The result is ad-hoc signed only (no Apple Developer ID), so another Mac asks before opening it.
set -euo pipefail

URL="${1:-http://localhost:3000}"
case "$URL" in
  https://*|http://localhost*|http://127.0.0.1*) ;;
  *) echo "The address must be https, or localhost for a local test build: $URL" >&2; exit 1 ;;
esac

HERE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
VERSION="$(node -p "require('$HERE/package.json').version")"
ELECTRON_APP="$(node -p "require('path').join(require('path').dirname(require.resolve('electron/package.json', { paths: ['$HERE'] })), 'dist', 'Electron.app')")"
OUT="$HERE/release"
STAGE="$OUT/stage"
APP="$STAGE/UFE.app"

[ -f "$HERE/dist/main.js" ] || { echo "No build: run pnpm --filter @ufe/desktop build first." >&2; exit 1; }
[ -d "$ELECTRON_APP" ] || { echo "Electron runtime not found at $ELECTRON_APP" >&2; exit 1; }

rm -rf "$STAGE" && mkdir -p "$STAGE"
cp -R "$ELECTRON_APP" "$APP"

# The app's code: the compiled shell, its manifest, and the address it opens.
RES="$APP/Contents/Resources"
rm -f "$RES/default_app.asar"
mkdir -p "$RES/app/dist"
cp "$HERE"/dist/*.js "$RES/app/dist/"
node -e "
  const p = require('$HERE/package.json');
  require('fs').writeFileSync('$RES/app/package.json', JSON.stringify({ name: 'ufe', productName: 'UFE', version: p.version, description: p.description, main: p.main }, null, 2));
"
printf '%s\n' "$URL" > "$RES/app/ufe-url.txt"

# The bundle's name and identity (the executable keeps Electron's name, which its helpers expect).
PLIST="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName UFE" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName UFE" "$PLIST" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string UFE" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.changlergeorges.ufe" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $VERSION" "$PLIST"

# The icon, from the web app's own (rendered by Quick Look, then made into an .icns).
ICON_SVG="$ROOT/apps/web/public/icon.svg"
if [ -f "$ICON_SVG" ]; then
  TMP="$(mktemp -d)"
  qlmanage -t -s 1024 -o "$TMP" "$ICON_SVG" >/dev/null 2>&1 || true
  PNG="$TMP/icon.svg.png"
  if [ -f "$PNG" ]; then
    SET="$TMP/UFE.iconset" && mkdir -p "$SET"
    for s in 16 32 128 256 512; do
      sips -z $s $s "$PNG" --out "$SET/icon_${s}x${s}.png" >/dev/null
      sips -z $((s * 2)) $((s * 2)) "$PNG" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
    done
    iconutil -c icns "$SET" -o "$RES/electron.icns"
  fi
  rm -rf "$TMP"
fi

# Changing the bundle breaks Electron's signature; sign it again, ad hoc, so macOS will run it.
codesign --force --deep --sign - "$APP"

ln -s /Applications "$STAGE/Applications"
DMG="$OUT/UFE-$VERSION.dmg"
rm -f "$DMG"
hdiutil create -volname "UFE" -srcfolder "$STAGE" -ov -format UDZO "$DMG" >/dev/null
rm -rf "$STAGE"
echo "$DMG"
