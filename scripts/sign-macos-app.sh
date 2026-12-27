#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="${1:?usage: sign-macos-app.sh <path-to-app>}"
IDENTITY="${SIGN_IDENTITY:-${DEV_SIGN_IDENTITY:-LazyScreenRecorder Local}}"
KEYCHAIN="${SIGN_KEYCHAIN:-${DEV_SIGN_KEYCHAIN:-$HOME/Library/Keychains/LazyScreenRecorderDev.keychain-db}}"
SIGN_ARGS=(--force --deep)

if [[ "$IDENTITY" == "-" ]]; then
  echo "Ad-hoc signing $(basename "$APP")..."
  codesign "${SIGN_ARGS[@]}" --sign - "$APP"
else
  if [[ "$IDENTITY" == "LazyScreenRecorder Local" && "$KEYCHAIN" == "$HOME/Library/Keychains/LazyScreenRecorderDev.keychain-db" ]]; then
    "$ROOT/scripts/ensure-dev-signing.sh"
  fi
  if [[ -f "$KEYCHAIN" ]] && security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null | grep -Fq "\"$IDENTITY\""; then
    echo "Signing $(basename "$APP") with '$IDENTITY'..."
    codesign "${SIGN_ARGS[@]}" --keychain "$KEYCHAIN" --sign "$IDENTITY" "$APP"
  elif security find-identity -p codesigning 2>/dev/null | grep -Fq "\"$IDENTITY\""; then
    echo "Signing $(basename "$APP") with '$IDENTITY'..."
    codesign "${SIGN_ARGS[@]}" --sign "$IDENTITY" "$APP"
  else
    echo "Signing identity '$IDENTITY' not found; falling back to ad-hoc signing." >&2
    codesign "${SIGN_ARGS[@]}" --sign - "$APP"
  fi
fi

codesign --verify --deep --strict "$APP"

if [[ -f "$APP/Contents/MacOS/lsr-mcp" ]]; then
  codesign --verify --strict "$APP/Contents/MacOS/lsr-mcp"
  BRIDGE_SIGN_INFO="$(codesign -dvv "$APP/Contents/MacOS/lsr-mcp" 2>&1 || true)"
  if ! grep -q '^Identifier=lsr-mcp$' <<< "$BRIDGE_SIGN_INFO"; then
    echo "The bundled lsr-mcp bridge is missing the expected lsr-mcp code identifier." >&2
    exit 1
  fi
fi
