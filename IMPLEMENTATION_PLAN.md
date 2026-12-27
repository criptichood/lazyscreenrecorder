# LazyScreenRecorder — v0.2 Polish & Pro UX Implementation Plan

> **Status Note:** The v0.1 foundation plan (Phases 0–4: Snip Studio, Window Snap, Pixel Loupe, Screen Recorder, GPU Pipeline, Multi-Mic, Dual Mode, Production Audit, and 3-OS CI) is **complete** (archived in Git history up to commit `14a8b79` and verified in [docs/AUDIT_PLAN.md](docs/AUDIT_PLAN.md)).
>
> This fresh plan tracks **v0.2**: all live-testing UX fixes discovered on macOS plus high-leverage screenshot, audio, and compression patterns extracted from `/Users/criptichood/Documents/Projects/Idea-board`.

---

## 1. Key Findings from Live Testing & Idea-Board Extraction

### A. Live-Testing Fixes Required
1. **Custom Styled Dropdowns (`CustomSelect`):** Replace every stock OS `<select>` (Display picker, Microphone picker, PNG Export Scale, Standalone Audio Format, Encoder Preference) with a custom styled, solid-backed, scrollable dropdown component supporting option descriptions, active checkmarks, `Escape` / outside-click dismissal, and keyboard focus (adapted from `Idea-board/components/ui/custom-select.tsx`).
2. **Accurate, Smooth Pre-Record Microphone Tester & Mic Gain Control:**
   * **Root cause of the 0→100% meter jump:** `macos_recorder.swift`'s `computeRMSLevel` cast raw `CMSampleBuffer` bytes directly as `Float32`, whereas macOS `AVCaptureAudioDataOutput` often delivers `Int16` PCM (casting `Int16` bytes as `Float32` produces huge values that instantly clamp to `100%`).
   * **Fix:** Inspect `AudioStreamBasicDescription` (`kAudioFormatFlagIsFloat` vs signed 16-bit / 32-bit integer PCM), compute true dBFS logarithmic level (`-60 dB` to `0 dB`), and apply smooth attack/decay smoothing so the meter tracks natural speech cleanly.
   * **Pre-Record Live Mic Monitor & Test:** Stream live mic level **before** recording starts whenever a microphone is selected on the Recorder screen (plus a **Test Mic** loopback/clip check and **Mic Input Gain / Volume slider `0%–200%`** + live **Mute Mic** button on the floating recording pill).
3. **Custom Region Recording + Adjustable Region Frame:**
   * Add **Custom Region** framing mode to `RecorderPanel.tsx`.
   * Drag on any display to draw a recording rectangle, then **drag its edges/corners or move the frame** to fine-tune exact `W × H` before clicking Record.
4. **Visible Capture-Excluded Recording-Area Indicator / Shader (All Modes):**
   * Whenever recording (or framing) in **Desktop `16:9`**, **Portrait `9:16`**, **Custom Region**, or **Dual Mode**, render a crisp **capture-excluded boundary frame + subtle outer dim/shader** around the exact area being recorded so the user always sees what is inside vs. outside the frame — while `SCContentFilter` guarantees the shader/border never appears in the saved `.mp4`.
5. **Real On-Screen `3-2-1` Countdown Overlay:**
   * Replace the button-text-only countdown with a crisp, centered, capture-excluded floating **`3 → 2 → 1`** overlay window on the target display before capture begins.

### B. High-Leverage Patterns Extracted from `Idea-board`
6. **High-Resolution Image Export & Smart Compression** *(from `Idea-board/lib/media/compress.ts`)*:
   * Add export format picker in Annotation Studio (`PNG Lossless`, `WebP Compressed`, `JPEG Compressed`) with a quality slider (default `85%`) and live estimated file size — shrinks 10 MB Retina snips down to sharp ~200–400 KB files on demand without sacrificing readability.
7. **Video Compression & Size-Rate Tiers** *(from `Idea-board/lib/recorder-settings.ts` & `recorder-settings-popover.tsx`)*:
   * Add **`Compact` / `Balanced` / `High`** bitrate tiers with explicit `~MB/min` estimates right next to resolution presets so users can choose between tiny shareable clips and high-bitrate YouTube masters.
8. **Voice Limiter & High-Pass Audio Polish Toggle** *(from `Idea-board/lib/recorder-media.ts`)*:
   * Add an optional **Voice Limiter / 85 Hz High-Pass** toggle for cleaner speech levels without clipping.
9. **On-Device Staged Recordings Drawer** *(from `Idea-board/components/board/recorder-settings-popover.tsx`)*:
   * Upgrade the single-item recovery banner into a clean **Staged / Recovered Recordings** list (save, delete, or clear all).

---

## 2. Signing & Distribution Note (Answered)
* **Why you saw a Keychain prompt during local dev:** Only because `make build-app` runs `codesign` using *your* developer private key on your own Mac.
* **End users NEVER see a Keychain prompt:** Packaged `.dmg` releases from GitHub Actions are signed & notarized once in CI using a Developer ID certificate in GitHub Secrets — users simply drag `LazyScreenRecorder.app` to Applications and launch it with zero Keychain dialogs.

---

## 3. v0.2 Phased Implementation Checklist

### Phase 5A: Custom UI Controls & Accurate Pre-Record Audio Tester — `✅ Done`
* [x] Built reusable `<CustomSelect>` component ([CustomSelect.tsx](apps/desktop/src/components/CustomSelect.tsx)) and replaced every stock `<select>` in [RecorderPanel.tsx](apps/desktop/src/components/RecorderPanel.tsx) and [SettingsDialog.tsx](apps/desktop/src/components/SettingsDialog.tsx).
* [x] Fixed `computeNormalizedAudioLevel()` in [macos_recorder.swift](crates/media/native/macos_recorder.swift) to inspect `AudioStreamBasicDescription` (`Float32` / `Int16` / `Int32`), convert to dBFS (`-55..-3 dB`), and apply smooth attack/decay (eliminating the `0→100%` jump).
* [x] Added `monitor-mic` subcommand + Tauri IPC (`start_mic_monitor`, `update_mic_monitor_gain`, `stop_mic_monitor`) so the 20-segment live dB microphone meter animates **before** recording starts whenever a mic is selected.
* [x] Added **Mic Input Gain slider (`0%–200%`)**, **Voice Limiter** toggle, and live **Mute / Unmute Mic** button in the floating recording pill ([RecordingPillView.tsx](apps/desktop/src/components/RecordingPillView.tsx)).
* [x] **Exit gate verified:** `make test` green (12/12 Rust tests, 3/3 JS tests, `tsc --noEmit`, Vite build, Tauri `cargo check` 0 warnings) + Swift `monitor-mic` helper zero errors/warnings.

### Phase 5B: On-Screen `3-2-1` Countdown, Recording-Area Shader & Adjustable Custom Region — `✅ Done`
* [x] Built capture-excluded floating **`CountdownView`** ([CountdownView.tsx](apps/desktop/src/components/CountdownView.tsx), `?mode=countdown`) displaying a centered `3 → 2 → 1` countdown on the target display before capture begins.
* [x] Built capture-excluded **Recording-Area Frame / Shader Overlay** (`show_recording_frame` + [PortraitGuideView.tsx](apps/desktop/src/components/PortraitGuideView.tsx)) showing the exact active recording boundary across **Desktop `16:9`**, **Portrait `9:16`**, **Custom Region**, and **Dual Mode** while recording.
* [x] Added **Custom Region** recording mode ([RegionPickerView.tsx](apps/desktop/src/components/RegionPickerView.tsx), `?mode=region-picker`): interactive drag-to-select + draggable corners and move handle to **readjust the recording region** (`W × H` live readout) before hitting Record.
* [x] **Exit gate verified:** `make test` green + bundled `LazyScreenRecorder.app` v0.2.0 (14.05 MiB) built cleanly.

### Phase 5C: Smart Image & Video Compression, Full-Height Settings Drawer & `v0.2.0` Bump — `✅ Done`
* [x] Added **Image Export Format & Compression** controls in Annotation Studio (`PNG Lossless`, `WebP`, `JPEG` + quality slider + `save_image_dialog`).
* [x] Added **`Compact` / `Balanced` / `High`** video compression tiers (`~3–6`, `~6–14`, `~14–28 MB/min`) in [RecorderPanel.tsx](apps/desktop/src/components/RecorderPanel.tsx).
* [x] Upgraded crash recovery into a full **Staged / Recovered Recordings** list (save, delete individual, clear all).
* [x] Redesigned [SettingsDialog.tsx](apps/desktop/src/components/SettingsDialog.tsx) into a sleek **full-height right-hand slide-over drawer** (`height: 100vh`) with **Capture & Shortcuts**, **Recording, Audio & GPU**, and an **About** section (live `v0.2.0`, author **Cryptic Hood**, clickable GitHub repo link, MIT license).
* [x] Bumped unified lockstep SemVer **`0.1.0` → `0.2.0`** across `Cargo.toml`, `apps/desktop/package.json`, `apps/desktop/src-tauri/Cargo.toml`, and `apps/desktop/src-tauri/tauri.conf.json`.
* [x] **Exit gate verified:** `make test` green (12/12 Rust tests, 3/3 JS tests, `tsc --noEmit`, Vite build, Tauri `cargo check` 0 warnings) + `LazyScreenRecorder.app` v0.2.0 (14.05 MiB) + bundled Swift helper compiled with zero warnings.
