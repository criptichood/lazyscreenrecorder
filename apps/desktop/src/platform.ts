import { listen, type EventCallback } from "@tauri-apps/api/event";

export const IS_MAC_PLATFORM =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);

export const IS_WINDOWS_PLATFORM =
  typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

export function lsrframeUrl(path: string, nonce?: number | string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const base = IS_WINDOWS_PLATFORM
    ? `http://lsrframe.localhost${cleanPath}`
    : `lsrframe://localhost${cleanPath}`;
  return nonce !== undefined ? `${base}?t=${nonce}` : base;
}

export function revealInFileManagerLabel(): string {
  if (IS_MAC_PLATFORM) return "Show in Finder";
  if (IS_WINDOWS_PLATFORM) return "Show in Explorer";
  return "Show in Folder";
}

export function modShortcutLabel(key: string): string {
  return IS_MAC_PLATFORM ? `Cmd+${key}` : `Ctrl+${key}`;
}

export function systemAudioDescription(): string {
  if (IS_MAC_PLATFORM) return "Captures app/browser audio via ScreenCaptureKit";
  if (IS_WINDOWS_PLATFORM) return "Captures system audio via WASAPI loopback";
  return "Captures desktop audio via PipeWire / PulseAudio";
}

export function defaultEncoderDisplayName(): string {
  if (IS_MAC_PLATFORM) return "VideoToolbox H.264 (Hardware)";
  if (IS_WINDOWS_PLATFORM) return "Media Foundation H.264 (Hardware)";
  return "Hardware / FFmpeg H.264";
}

/**
 * Race-safe Tauri event subscription for React effects (safe under React 19 StrictMode
 * and rapid tab unmounts): if cleanup runs before `listen()` resolves, unsubscribes
 * immediately on resolution instead of leaking a duplicate listener.
 */
export function subscribeTauriEvent<T>(
  event: string,
  handler: EventCallback<T>,
): () => void {
  let active = true;
  let unlisten: (() => void) | null = null;

  listen<T>(event, (e) => {
    if (active) handler(e);
  })
    .then((fn) => {
      if (!active) {
        fn();
      } else {
        unlisten = fn;
      }
    })
    .catch(() => {});

  return () => {
    active = false;
    if (unlisten) {
      unlisten();
      unlisten = null;
    }
  };
}
