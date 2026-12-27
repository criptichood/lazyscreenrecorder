#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="${1:?usage: sign-macos-app.sh <path-to-app>}"
IDENTITY="${SIGN_IDENTITY:-${DEV_SIGN_IDENTITY:-LazyScreenRecorder Local}}"
KEYCHAIN="${SIGN_KEYCHAIN:-${DEV_SIGN_KEYCHAIN:-$HOME/Library/Keychains/LazyScreenRecorderDev.keychain-db}}"

SIGN_KIND=""
if [[ "$IDENTITY" == "-" ]]; then
  echo "Ad-hoc signing $(basename "$APP") with hardened runtime..."
  SIGN_KIND="adhoc"
else
  if [[ "$IDENTITY" == "LazyScreenRecorder Local" && "$KEYCHAIN" == "$HOME/Library/Keychains/LazyScreenRecorderDev.keychain-db" ]]; then
    "$ROOT/scripts/ensure-dev-signing.sh"
  fi
  if [[ -f "$KEYCHAIN" ]] && security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null | grep -Fq "\"$IDENTITY\""; then
    echo "Signing $(basename "$APP") with '$IDENTITY' (hardened runtime)..."
    SIGN_KIND="keychain"
  elif security find-identity -p codesigning 2>/dev/null | grep -Fq "\"$IDENTITY\""; then
    echo "Signing $(basename "$APP") with '$IDENTITY' (hardened runtime)..."
    SIGN_KIND="identity"
  else
    echo "Signing identity '$IDENTITY' not found; falling back to ad-hoc signing." >&2
    echo "Ad-hoc signing $(basename "$APP") with hardened runtime..."
    SIGN_KIND="adhoc"
  fi
fi

sign_path() {
  local path="$1"
  local identifier="${2:-}"
  local args=(--force --options runtime)
  if [[ -n "$identifier" ]]; then
    args+=(--identifier "$identifier")
  fi
  case "$SIGN_KIND" in
    adhoc)
      args+=(--sign -)
      ;;
    keychain)
      args+=(--keychain "$KEYCHAIN" --sign "$IDENTITY")
      ;;
    identity)
      args+=(--sign "$IDENTITY")
      ;;
    *)
      echo "Unknown signing mode" >&2
      exit 1
      ;;
  esac
  codesign "${args[@]}" "$path"
}

for entry in "lsr-mcp:lsr-mcp" "lsr-macos-recorder:lsr-macos-recorder" "lsr-macos-capture:lsr-macos-capture"; do
  file="${entry%%:*}"
  identifier="${entry##*:}"
  if [[ -f "$APP/Contents/MacOS/$file" ]]; then
    sign_path "$APP/Contents/MacOS/$file" "$identifier"
  fi
done
sign_path "$APP"
codesign --verify --deep --strict "$APP"

sign_detail() {
  codesign -dvvv "$1" 2>&1 || true
}

require_identifier() {
  local path="$1"
  local expected="$2"
  local info
  info="$(sign_detail "$path")"
  if ! grep -q "^Identifier=${expected}$" <<< "$info"; then
    echo "Missing expected code identifier '$expected' on $path" >&2
    exit 1
  fi
  if ! grep -q 'flags=.*runtime' <<< "$info"; then
    echo "Missing hardened runtime flag on $path" >&2
    exit 1
  fi
}

check_entitlements() {
  local path="$1"
  local entitlements
  entitlements="$(codesign -d --entitlements :- "$path" 2>/dev/null || true)"
  if grep -qE 'get-task-allow|com\.apple\.security\.cs\.disable-library-validation|com\.apple\.security\.cs\.allow-dyld-environment-variables|com\.apple\.security\.cs\.debugger' <<< "$entitlements"; then
    echo "Forbidden debugging or library-validation entitlement found on $path" >&2
    exit 1
  fi
}

APP_INFO="$(sign_detail "$APP")"
require_identifier "$APP" "com.lazyscreenrecorder.desktop"
check_entitlements "$APP"

APP_AUTHORITY="$(sed -n 's/^Authority=//p' <<< "$APP_INFO" | head -1)"
APP_TEAM="$(sed -n 's/^TeamIdentifier=//p' <<< "$APP_INFO" | head -1)"
APP_REQ="$(codesign -d -r- "$APP" 2>&1 | sed -n 's/^designated => //p')"
APP_LEAF="$(sed -n 's/.*certificate leaf = H"\([^"]*\)".*/\1/p' <<< "$APP_REQ")"

for entry in "lsr-mcp:lsr-mcp" "lsr-macos-recorder:lsr-macos-recorder" "lsr-macos-capture:lsr-macos-capture"; do
  file="${entry%%:*}"
  identifier="${entry##*:}"
  path="$APP/Contents/MacOS/$file"
  if [[ ! -f "$path" ]]; then
    continue
  fi
  codesign --verify --strict "$path"
  require_identifier "$path" "$identifier"
  check_entitlements "$path"

  info="$(sign_detail "$path")"
  authority="$(sed -n 's/^Authority=//p' <<< "$info" | head -1)"
  team="$(sed -n 's/^TeamIdentifier=//p' <<< "$info" | head -1)"
  requirement="$(codesign -d -r- "$path" 2>&1 | sed -n 's/^designated => //p')"

  if [[ -n "$APP_AUTHORITY" && "$authority" != "$APP_AUTHORITY" ]]; then
    echo "Signing authority mismatch for $file" >&2
    exit 1
  fi
  if [[ -z "$APP_AUTHORITY" && -n "$authority" ]]; then
    echo "Nested executable $file is certificate-signed but the app is ad-hoc signed" >&2
    exit 1
  fi
  if [[ -n "$APP_TEAM" && "$APP_TEAM" != "not set" && "$team" != "$APP_TEAM" ]]; then
    echo "Team identifier mismatch for $file" >&2
    exit 1
  fi
  if [[ -n "$APP_LEAF" ]]; then
    if [[ "$requirement" != *"certificate leaf = H\"$APP_LEAF\""* ]]; then
      echo "Designated requirement certificate mismatch for $file" >&2
      exit 1
    fi
  elif [[ "$requirement" == *"certificate leaf = H"* ]]; then
    echo "Unexpected certificate requirement for $file in an ad-hoc build" >&2
    exit 1
  fi
done

if [[ "$SIGN_KIND" == "adhoc" ]]; then
  echo "Signed and verified $(basename "$APP") (ad-hoc; MCP peer verification requires a stable signing certificate)."
else
  echo "Signed and verified $(basename "$APP") with hardened runtime and matching nested code requirements."
fi
