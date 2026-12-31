#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "Usage: scripts/stage-ffmpeg.sh <target-triple>" >&2
  exit 1
fi

TARGET="$1"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST_DIR="$ROOT/apps/desktop/src-tauri/binaries"
RELEASE_TAG="autobuild-2026-12-31-12-43"
BASE_URL="https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/${RELEASE_TAG}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

verify_sha256() {
  local file="$1"
  local expected="$2"
  if command -v sha256sum >/dev/null 2>&1; then
    echo "${expected}  ${file}" | sha256sum -c -
  elif command -v shasum >/dev/null 2>&1; then
    echo "${expected}  ${file}" | shasum -a 256 -c -
  else
    echo "No SHA-256 checker available (need sha256sum or shasum)." >&2
    exit 1
  fi
}

extract_zip() {
  local archive="$1"
  local dest="$2"
  if command -v unzip >/dev/null 2>&1; then
    unzip -q "$archive" -d "$dest"
  elif command -v 7z >/dev/null 2>&1; then
    mkdir -p "$dest"
    7z x -y -o"$dest" "$archive" >/dev/null
  elif command -v python3 >/dev/null 2>&1; then
    mkdir -p "$dest"
    python3 -m zipfile -e "$archive" "$dest"
  elif command -v python >/dev/null 2>&1; then
    mkdir -p "$dest"
    python -m zipfile -e "$archive" "$dest"
  else
    echo "No zip extractor available (need unzip, 7z, or python)." >&2
    exit 1
  fi
}

case "$TARGET" in
  x86_64-pc-windows-msvc)
    ASSET="ffmpeg-n9.1-70-g8012bd6348-win64-gpl-9.1.zip"
    EXPECTED_SHA="ba936c68e91db64e31774f1f01d91d205dbeb9f9832efd32d587ff6d71af009c"
    ARCHIVE="$TMP_DIR/$ASSET"
    EXTRACT_DIR="$TMP_DIR/extract"
    curl -fL --retry 3 --retry-delay 2 -o "$ARCHIVE" "$BASE_URL/$ASSET"
    verify_sha256 "$ARCHIVE" "$EXPECTED_SHA"
    extract_zip "$ARCHIVE" "$EXTRACT_DIR"
    BUNDLED_BIN="$(find "$EXTRACT_DIR" -type f -path '*/bin/ffmpeg.exe' -print -quit)"
    OUTPUT="$DEST_DIR/lsr-ffmpeg-${TARGET}.exe"
    ;;
  x86_64-unknown-linux-gnu)
    ASSET="ffmpeg-n9.1-70-g8012bd6348-linux64-gpl-9.1.tar.xz"
    EXPECTED_SHA="ccf33a202987e869a76ae369baf12e5d98d4f585086f460f8980ce51e51e9943"
    ARCHIVE="$TMP_DIR/$ASSET"
    EXTRACT_DIR="$TMP_DIR/extract"
    curl -fL --retry 3 --retry-delay 2 -o "$ARCHIVE" "$BASE_URL/$ASSET"
    verify_sha256 "$ARCHIVE" "$EXPECTED_SHA"
    mkdir -p "$EXTRACT_DIR"
    tar -xJf "$ARCHIVE" -C "$EXTRACT_DIR"
    BUNDLED_BIN="$(find "$EXTRACT_DIR" -type f -path '*/bin/ffmpeg' -print -quit)"
    OUTPUT="$DEST_DIR/lsr-ffmpeg-${TARGET}"
    ;;
  *)
    echo "Unsupported FFmpeg target: ${TARGET}" >&2
    exit 1
    ;;
esac

if [ -z "$BUNDLED_BIN" ] || [ ! -f "$BUNDLED_BIN" ]; then
  echo "FFmpeg executable was not found in ${ASSET}." >&2
  exit 1
fi

mkdir -p "$DEST_DIR"
cp "$BUNDLED_BIN" "$OUTPUT"
chmod +x "$OUTPUT"
echo "Staged bundled FFmpeg at ${OUTPUT}"
