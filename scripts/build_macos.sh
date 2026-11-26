#!/usr/bin/env bash
# Build native macOS "PDF Studio by JS.app" bundle and drag-to-Applications .dmg
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

APP_NAME="PDF Studio by JS"
ARCH="$(uname -m)"
echo "==> Building $APP_NAME for macOS ($ARCH)..."

echo "==> Building frontend UI..."
(
  cd frontend
  if [ ! -d "node_modules" ]; then
    npm install
  fi
  npm run build
)

if [ ! -x ".venv/bin/python3" ]; then
  echo "==> Setting up build virtual environment..."
  python3 -m venv .venv
  .venv/bin/python3 -m pip install --upgrade pip
  .venv/bin/python3 -m pip install -r requirements-dev.txt
fi

PY="$ROOT/.venv/bin/python3"
"$PY" scripts/generate_icons.py

# Convert assets/icon.png -> native macOS assets/icon.icns
ICONSET_DIR="$ROOT/build/PDFStudio.iconset"
rm -rf "$ICONSET_DIR"
mkdir -p "$ICONSET_DIR"
for sz in 16 32 128 256 512; do
  sips -z "$sz" "$sz" assets/icon.png --out "$ICONSET_DIR/icon_${sz}x${sz}.png" >/dev/null
  sz2=$((sz * 2))
  sips -z "$sz2" "$sz2" assets/icon.png --out "$ICONSET_DIR/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET_DIR" -o assets/icon.icns

echo "==> Packaging $APP_NAME.app with PyInstaller..."
rm -rf "dist/$APP_NAME" "dist/$APP_NAME.app" "dist/PDF Studio" "dist/PDF Studio.app"

"$PY" -m PyInstaller \
  --noconfirm \
  --clean \
  --windowed \
  --onedir \
  --name "$APP_NAME" \
  --icon "assets/icon.icns" \
  --osx-bundle-identifier "com.js.pdfstudio" \
  --add-data "frontend/dist:frontend/dist" \
  --add-data "assets/icon.png:assets" \
  --collect-all "pymupdf" \
  --collect-all "webview" \
  --hidden-import "objc" \
  --hidden-import "AppKit" \
  --hidden-import "Foundation" \
  --hidden-import "WebKit" \
  --hidden-import "Quartz" \
  --hidden-import "Security" \
  --hidden-import "UniformTypeIdentifiers" \
  --hidden-import "PyObjCTools.AppHelper" \
  --exclude-module "tkinter" \
  --exclude-module "matplotlib" \
  --exclude-module "scipy" \
  --exclude-module "numpy" \
  --exclude-module "pandas" \
  app.py

# Enrich Info.plist for Retina display, local HTTP UI, and Finder "Open With" PDF support
PLIST="dist/$APP_NAME.app/Contents/Info.plist"
echo "==> Updating Info.plist..."
"$PY" - "$PLIST" "$APP_NAME" <<'PYEOF'
import plistlib, sys
from pathlib import Path

plist_path = Path(sys.argv[1])
app_name = sys.argv[2]
with plist_path.open("rb") as f:
    info = plistlib.load(f)

info["CFBundleDisplayName"] = app_name
info["CFBundleName"] = app_name
info["CFBundleShortVersionString"] = "1.0.0"
info["CFBundleVersion"] = "1.0.0"
info["NSHighResolutionCapable"] = True
info["NSAppTransportSecurity"] = {"NSAllowsLocalNetworking": True}
info["CFBundleDocumentTypes"] = [
    {
        "CFBundleTypeName": "PDF Document",
        "CFBundleTypeRole": "Editor",
        "LSHandlerRank": "Alternate",
        "LSItemContentTypes": ["com.adobe.pdf"],
        "CFBundleTypeExtensions": ["pdf"],
    }
]

with plist_path.open("wb") as f:
    plistlib.dump(info, f)
PYEOF

# Ad-hoc code sign (required on Apple Silicon M1/M2/M3/M4 Macs after editing Info.plist)
echo "==> Ad-hoc signing $APP_NAME.app..."
codesign --force --deep --sign - "dist/$APP_NAME.app"

# Create drag-to-Applications DMG
DMG_STAGING="$ROOT/build/dmg_staging"
DMG_OUT="$ROOT/dist/PDF-Studio-by-JS-macOS-${ARCH}.dmg"
rm -rf "$DMG_STAGING" "$DMG_OUT"
mkdir -p "$DMG_STAGING"
cp -R "dist/$APP_NAME.app" "$DMG_STAGING/"
ln -s /Applications "$DMG_STAGING/Applications"

echo "==> Creating DMG installer: $DMG_OUT"
hdiutil create \
  -volname "$APP_NAME" \
  -srcfolder "$DMG_STAGING" \
  -ov -format UDZO \
  "$DMG_OUT"

SIZE_MB=$(du -m "$DMG_OUT" | awk '{print $1}')
echo ""
echo "Build complete!"
echo "  App bundle : $ROOT/dist/$APP_NAME.app"
echo "  DMG image  : $DMG_OUT (~${SIZE_MB} MB)"
