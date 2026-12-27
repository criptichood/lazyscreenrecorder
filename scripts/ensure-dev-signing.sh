#!/usr/bin/env bash
set -euo pipefail

IDENTITY="LazyScreenRecorder Local"
KEYCHAIN="$HOME/Library/Keychains/LazyScreenRecorderDev.keychain-db"
PASS_FILE="$HOME/Library/Caches/LazyScreenRecorder/signing-keychain.pass"

if [[ -f "$KEYCHAIN" ]]; then
  if [[ ! -f "$PASS_FILE" ]]; then
    echo "Signing keychain exists but its password file is missing: $PASS_FILE" >&2
    exit 1
  fi
  PASS="$(cat "$PASS_FILE")"
  security unlock-keychain -p "$PASS" "$KEYCHAIN"
else
  mkdir -p "$(dirname "$PASS_FILE")"
  chmod 700 "$(dirname "$PASS_FILE")"
  PASS="$(openssl rand -hex 24)"
  umask 077
  printf '%s' "$PASS" > "$PASS_FILE"

  TMP="$(mktemp -d "${TMPDIR:-/tmp}/lsr-signing.XXXXXX")"
  trap 'rm -rf "$TMP"' EXIT

  security create-keychain -p "$PASS" "$KEYCHAIN"
  security set-keychain-settings -lut 21600 "$KEYCHAIN"
  security unlock-keychain -p "$PASS" "$KEYCHAIN"

  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "$TMP/key.pem" -out "$TMP/cert.pem" \
    -days 3650 -subj "/CN=$IDENTITY" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=critical,codeSigning" \
    -addext "basicConstraints=critical,CA:FALSE" >/dev/null 2>&1
  openssl pkcs12 -export \
    -inkey "$TMP/key.pem" -in "$TMP/cert.pem" \
    -name "$IDENTITY" -out "$TMP/id.p12" -passout pass:lsr-local >/dev/null 2>&1
  security import "$TMP/id.p12" -k "$KEYCHAIN" -P lsr-local \
    -T /usr/bin/codesign -A >/dev/null
  security set-key-partition-list -S apple-tool:,apple:,codesign: \
    -s -k "$PASS" "$KEYCHAIN" >/dev/null 2>&1
  echo "Created local signing keychain: $KEYCHAIN"
fi

if ! security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null | grep -Fq "\"$IDENTITY\""; then
  echo "Signing identity '$IDENTITY' was not found in $KEYCHAIN" >&2
  exit 1
fi

CURRENT_CHAINS="$(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//')"
if ! printf '%s\n' "$CURRENT_CHAINS" | grep -Fxq "$KEYCHAIN"; then
  CHAIN_ARGS=()
  while IFS= read -r chain; do
    [[ -n "$chain" ]] && CHAIN_ARGS+=("$chain")
  done <<< "$CURRENT_CHAINS"$'\n'"$KEYCHAIN"
  security list-keychains -d user -s "${CHAIN_ARGS[@]}"
fi
