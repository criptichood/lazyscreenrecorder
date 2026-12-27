#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TARGET="${1:-}"
OUT_DIR="${OUT_DIR:-$ROOT/dist}"
VERSION="$(node -p "JSON.parse(require('fs').readFileSync('apps/desktop/package.json', 'utf8')).version")"

if [[ -n "$TARGET" ]]; then
  APP_DIR="$ROOT/apps/desktop/src-tauri/target/$TARGET/release/bundle/macos"
  case "$TARGET" in
    aarch64-apple-darwin) ARCH_LABEL="arm64"; SWIFT_TARGET="arm64-apple-macos13.0" ;;
    x86_64-apple-darwin) ARCH_LABEL="x64"; SWIFT_TARGET="x86_64-apple-macos13.0" ;;
    *) ARCH_LABEL="$TARGET"; SWIFT_TARGET="" ;;
  esac
  BUILD_ARGS=(--target "$TARGET" --bundles app)
else
  APP_DIR="$ROOT/apps/desktop/src-tauri/target/release/bundle/macos"
  case "$(uname -m)" in
    arm64) ARCH_LABEL="arm64"; SWIFT_TARGET="arm64-apple-macos13.0" ;;
    x86_64) ARCH_LABEL="x64"; SWIFT_TARGET="x86_64-apple-macos13.0" ;;
    *) ARCH_LABEL="$(uname -m)"; SWIFT_TARGET="" ;;
  esac
  BUILD_ARGS=(--bundles app)
fi

SWIFT_TARGET_ARGS=()
if [[ -n "$SWIFT_TARGET" ]]; then
  SWIFT_TARGET_ARGS=(-target "$SWIFT_TARGET")
fi

APP="$APP_DIR/LazyScreenRecorder.app"

echo "Building LazyScreenRecorder.app (${TARGET:-host target})..."
(cd "$ROOT/apps/desktop" && CI=true npx tauri build "${BUILD_ARGS[@]}")

echo "Compiling bundled macOS ScreenCaptureKit helpers..."
mkdir -p "$APP/Contents/MacOS"
swiftc -O "${SWIFT_TARGET_ARGS[@]}" "$ROOT/crates/media/native/macos_recorder.swift" \
  -o "$APP/Contents/MacOS/lsr-macos-recorder" \
  -framework AVFoundation -framework CoreGraphics -framework CoreMedia \
  -framework CoreVideo -framework ScreenCaptureKit -framework VideoToolbox
swiftc -O "${SWIFT_TARGET_ARGS[@]}" "$ROOT/crates/capture/native/macos_capture.swift" \
  -o "$APP/Contents/MacOS/lsr-macos-capture" \
  -framework AppKit -framework CoreGraphics -framework CoreImage \
  -framework ImageIO -framework ScreenCaptureKit -framework UniformTypeIdentifiers

echo "Building bundled MCP bridge..."
if [[ -n "$TARGET" ]]; then
  (cd "$ROOT" && cargo build --release -p lsr-mcp --bin lsr-mcp --target "$TARGET")
  cp "$ROOT/target/$TARGET/release/lsr-mcp" "$APP/Contents/MacOS/lsr-mcp"
else
  (cd "$ROOT" && cargo build --release -p lsr-mcp --bin lsr-mcp)
  cp "$ROOT/target/release/lsr-mcp" "$APP/Contents/MacOS/lsr-mcp"
fi

"$ROOT/scripts/sign-macos-app.sh" "$APP"

mkdir -p "$OUT_DIR"
STAGING="$(mktemp -d)"
trap 'rm -rf "$STAGING"' EXIT
cp -R "$APP" "$STAGING/LazyScreenRecorder.app"
ln -s /Applications "$STAGING/Applications"

DMG="$OUT_DIR/LazyScreenRecorder-${VERSION}-${ARCH_LABEL}.dmg"
rm -f "$DMG"
hdiutil create -volname "LazyScreenRecorder" -srcfolder "$STAGING" -ov -format UDZO "$DMG"
echo "Created $DMG"

if [[ "${SIGN_IDENTITY:-}" != "-" ]] && { [[ -n "${NOTARY_PROFILE:-}" ]] || { [[ -n "${APPLE_ID:-}" ]] && [[ -n "${APPLE_TEAM_ID:-}" ]] && [[ -n "${APPLE_APP_PASSWORD:-}" ]]; }; }; then
  echo "Submitting $DMG for notarization..."
  if [[ -n "${NOTARY_PROFILE:-}" ]]; then
    xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait
  else
    xcrun notarytool submit "$DMG" \
      --apple-id "$APPLE_ID" \
      --team-id "$APPLE_TEAM_ID" \
      --password "$APPLE_APP_PASSWORD" \
      --wait
  fi
  xcrun stapler staple "$DMG"
  xcrun stapler validate "$DMG"
  echo "Notarized and stapled $DMG"
else
  echo "Skipping notarization (set NOTARY_PROFILE or APPLE_ID/APPLE_TEAM_ID/APPLE_APP_PASSWORD to enable)."
fi
