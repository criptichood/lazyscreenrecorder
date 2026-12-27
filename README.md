<div align="center">

<img src="apps/desktop/src-tauri/icons/128x128.png" width="84" height="84" alt="LazyScreenRecorder icon" />

# LazyScreenRecorder

**Native macOS screenshot annotation studio and GPU screen recorder with Dual-Mode (`16:9` + `9:16`) export.**<br />
Built with Rust, Tauri v2, React 19, TypeScript, and a ScreenCaptureKit / VideoToolbox Swift helper.

[![Releases](docs/badges/releases.svg)](https://github.com/criptichood/lazyscreenrecorder/releases)
[![CI](https://github.com/criptichood/lazyscreenrecorder/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/criptichood/lazyscreenrecorder/actions/workflows/ci.yml)
[![Build & Release](https://github.com/criptichood/lazyscreenrecorder/actions/workflows/build.yml/badge.svg)](https://github.com/criptichood/lazyscreenrecorder/actions/workflows/build.yml)
[![Platforms](docs/badges/platforms.svg)](https://github.com/criptichood/lazyscreenrecorder/releases)
[![License: MIT](docs/badges/license.svg)](LICENSE)

[**Releases & Downloads**](https://github.com/criptichood/lazyscreenrecorder/releases)

</div>

---

## Current Status (Read First)

- **macOS 13+** is the working, feature-complete target: Snip capture and annotation, Screen Recorder, Dual-Mode recording, audio export, review/export workspace, Settings, global shortcuts, and Quick Actions are implemented.
- **Windows and Linux desktop builds** compile in CI, but their native capture/recording backends are still stubs. They return “not yet implemented” errors for display capture and recording. The headless CLI `--synthetic` mode works for permission-free CI/testing.
- **No AI features are implemented.** The “AI Cuts / Smart Cuts” controls visible in the Review Workspace timeline are non-functional UI placeholders. There is no AI model, API integration, transcript analysis, or automatic editing in the app.
- **Local MCP control is implemented and off by default.** Settings → MCP lets you enable it, create/rotate/revoke scoped tokens, approve local clients, and view/clear the audit log. MCP uses only a local Unix socket (no network port) and the bundled signed `lsr-mcp` bridge, resets off on every launch, and marks agent-controlled recordings visibly; see `docs/MCP_PLAN.md` for the security model and setup contract. Windows/Linux MCP transport remains unimplemented and fails closed.
- **Releases are tag-driven.** The Build & Release workflow only creates a GitHub Release when a `v*` tag is pushed (for example `v0.3.2`). A normal commit push runs CI but does **not** run the release packaging workflow. Manual `workflow_dispatch` runs produce downloadable build artifacts without publishing a release.

---

## Why LazyScreenRecorder?

A fast local workflow for capturing, annotating, and recording on macOS without a browser tab or a heavy suite:

- **Snip → annotate → save or paste** in a few keystrokes.
- **Record once, export both Desktop (`16:9`) and Mobile (`9:16`)** with synchronized audio.
- **Desktop-native controls:** global shortcuts, tray menu, Quick Actions popup, floating recording pill, native save/open dialogs, and configurable Settings.

---

## Features

### Snip Capture

- Freeze the screen and capture with **New Snip** (`Cmd+Option+S` on macOS by default).
- Choose a region with the **6× pixel loupe**, or switch to **Window Snap** to hover and click a window.
- **Capture Full Screen** captures the entire primary display immediately.
- **Open Image** uses the native file picker (PNG, JPEG, WebP), and images can also be dragged and dropped onto the window.
- Recent captures are kept in a 5-item non-destructive strip with delete support and context menus.

### Annotation Studio

- Tools: Select/Move, Arrow, Rectangle, Ellipse, Pen, Highlighter, Text callout, numbered Step Badge, solid Redaction, Pixelate, Blur, and Crop.
- **Interactive Crop:** drag a crop rectangle, resize from corner handles, drag inside to move it, then press **Apply Crop** or `Enter`; press `Esc` or **Cancel** to abort.
- **Undo / Redo** history per capture is preserved when switching between recent captures.
- Smooth mouse-wheel zoom, `Space` + drag panning, `Fit to window`, and keyboard shortcuts shown in Settings → Shortcuts.
- **Blur** uses a canvas downscale/upscale fallback so it also works reliably in WKWebView.
- **Save / Overwrite Original:** opening an existing image or saving a snip remembers its file path. The first time you save a brand-new snip, you choose a destination with the native save dialog. Once the image has a file path, pressing **Save** (`Cmd+S` / `Ctrl+S`) or clicking **Save** prompts to **Replace Original**, **Save as New Copy**, or **Cancel**. Replace Original preserves the original file’s PNG/JPEG/WebP format so the saved file can still be opened normally.
- **Save As** (`Cmd+Shift+S` / `Ctrl+Shift+S`) writes a new file through the native save dialog; the newly saved path becomes the remembered original for future Save actions.
- Export controls in Settings: PNG/WebP/JPEG format, compression quality, and native Retina (`2×`) vs standard (`1×`) scale.
- **Copy** (`Cmd+C` / `Ctrl+C`) copies the flattened sRGB image to the clipboard.

### Screen Recorder

- **Redesigned setup workspace** with a page summary strip and three columns:
  1. **Source & Framing** — display selection, quality/frame-rate summary, Desktop `16:9`, Portrait `9:16`, Custom Region, Dual Mode (`16:9` + `9:16`), and capture frame controls.
  2. **Audio & Capture** — microphone picker independent of OS default, live mic test meter, gain, voice limiter, system audio, cursor capture, countdown, hide Studio on start, and separate audio export.
  3. **Quality & Output** — quality presets with upscaling warnings, `30`/`60 fps`, compression tier (Compact / Balanced / High), estimated file size, encoder preference (Auto / Prefer Hardware GPU / Software CPU), and the primary **Start Recording** action.
- **Interactive recording frame picker:** drag, move, and resize the capture frame before recording; portrait and Dual Mode maintain their aspect ratio.
- **Dual Mode:** records one master and lets you position the `9:16` mobile crop. The mobile crop follows the mouse with a dead-zone panning behavior, a live dimmed guide overlay, and a **Lock / Resume 9:16 Position** control on the recording pill.
- **Native macOS pipeline:** ScreenCaptureKit capture with VideoToolbox H.264 hardware encoding and automatic software fallback.
- **Floating recording pill:** Pause/Resume, Mute, Stop, elapsed time, recording state, and 9:16 lock control.
- **Crash-safe staging:** fragmented MP4 recording under `LazyScreenRecorder/staging` with orphan recovery on relaunch.
- **Separate audio export:** standalone `.m4a` or `.wav` file alongside the video for transcription workflows.

### Review, Playback & Export

- Custom in-app video player with fullscreen mode and pop-out player window.
- Live motion sidecar preview for mouse-follow mobile framing during review.
- Review workspace supports Dual Mode preview, saving Desktop/Mobile variants, exporting both with synced audio, saving/discarding staged recordings, and browsing staged/saved libraries.
- The timeline/edit workspace is currently a **visual scaffold**: playback, review, and export work, while the trim/split/edit tools and AI Smart Cuts do not perform edits yet.
- Recording diagnostics stay out of the main UI and are written to `~/Library/Caches/LazyScreenRecorder/recorder_last.log`.

### Settings, Shortcuts & Quick Actions

Settings is a tabbed dialog:

- **General** — filename prefix, default save folder, export scale, export format and compression quality, auto-copy snip to clipboard, hide Studio when recording, separate audio format, encoder preference, and About/version information.
- **Shortcuts** — configurable global shortcuts with clear descriptions, click-to-record key capture, reset-to-default, conflict validation, and a reference list of Snip editor shortcuts.

Default global shortcuts:

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Snip Region | `Cmd+Option+S` | `Ctrl+Shift+S` |
| Quick Record Region | `Cmd+Option+R` | `Ctrl+Shift+R` |
| Quick Actions Menu | `Cmd+Option+M` | `Ctrl+Shift+M` |

- Shortcut changes are registered immediately after **Save Settings**; conflicts are reported in a warning banner with a direct link back to Settings → Shortcuts.
- **Quick Record Region** switches to the Screen Recorder workspace, opens the region frame picker, and starts the countdown/recording flow for the selected area.
- **Quick Actions Menu** opens a compact centered popup with: Snip a Region, Capture Full Screen, Quick Record Region, Open LazyScreenRecorder, and Settings.
- The **menu bar tray** includes New Region Snip, Full Screen Snip, Quick Record Region, Quick Actions Menu, Open LazyScreenRecorder, and Quit.

---

## Platform Support

| Platform | Desktop UI / Build | Capture & Recording |
| --- | --- | --- |
| macOS 13+ | Yes | Full implementation: ScreenCaptureKit, VideoToolbox, Swift helper, system audio, multi-mic, Dual Mode, export |
| Windows | Builds (NSIS/MSI) | Stub only — WGC backend not yet implemented |
| Linux | Builds (deb/AppImage) | Stub only — XDG Portal/PipeWire backend not yet implemented |

The Rust workspace (`lsr-core`, `lsr-capture`, `lsr-media`, `lsr-cli`) is compiled and tested across macOS, Ubuntu, and Windows in CI.

---

## Quick Start

1. Download an installer from [**Releases**](https://github.com/criptichood/lazyscreenrecorder/releases) once a `v*` release has been published, or build locally with `make build-dmg` (macOS).
2. Launch **LazyScreenRecorder**. On macOS, grant **Screen Recording** (and **Microphone** if recording voice) in System Settings → Privacy & Security, then relaunch if prompted.
3. Press `Cmd+Option+S` (or click **New Snip**) to capture and annotate, or switch to **Screen Recorder** to set up a recording.
4. In Snip, `Cmd+S` updates the original file (with confirmation) and `Cmd+Shift+S` saves a new copy. `Cmd+Option+R` starts Quick Record Region and `Cmd+Option+M` opens Quick Actions.

> **macOS signing note:** local `make build-app` / `make build-dmg` builds automatically use a dedicated self-signed Keychain identity (`LazyScreenRecorder Local`, stored in `~/Library/Keychains/LazyScreenRecorderDev.keychain-db`), so Screen Recording and Microphone grants survive rebuilds. CI release builds are ad-hoc signed and not notarized; on first launch you may need to right-click the app → **Open**. Set `DEV_SIGN_IDENTITY=-` to force ad-hoc signing locally.
>
> **Stale Screen Recording permission?** If System Settings shows the permission on but the app still says permission is required, macOS likely has a stale code requirement from an older, differently signed build. Reset this app's permissions once, then relaunch and grant again:
>
> ```bash
> tccutil reset All com.lazyscreenrecorder.desktop
> ```
>
> Click **Open System Settings** in the app banner, enable **Screen & System Audio Recording** (and **Microphone** when prompted), then quit and reopen the app.

---

<details>
<summary><strong>Build from Source & Local Development</strong></summary>

### Prerequisites

- Rust (`cargo` + `rustc` stable)
- Node.js 24+ (`npm`)
- macOS 13.0+ with Xcode Command Line Tools (`swiftc`) for the native macOS helper

### Commands

```bash
# Install frontend dependencies
cd apps/desktop && npm install && cd ../..

# Full gate: Rust workspace tests, TS typecheck, Node tests, Vite build, Tauri check
make test

# Build and launch the standalone macOS .app bundle (compiles + bundles the Swift helper)
make open-app

# Build a distributable macOS DMG installer into dist/
make build-dmg

# Run in Tauri live-reload dev mode
make dev

# Headless CLI probe (permission-free synthetic capture for CI)
cargo run -p lsr-cli -- probe
cargo run -p lsr-cli -- --synthetic snip --output capture.png
```

Build outputs:

- macOS app bundle: `apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app`
- macOS DMG: `dist/LazyScreenRecorder-<version>-<arch>.dmg`

The macOS packaging script compiles `crates/media/native/macos_recorder.swift` and `crates/capture/native/macos_capture.swift` into the app bundle’s `Contents/MacOS/lsr-macos-recorder` and `Contents/MacOS/lsr-macos-capture`, and builds the `lsr-mcp` bridge into `Contents/MacOS/lsr-mcp`, before signing the whole bundle. At runtime the app prefers those bundled helpers; development capture runs can fall back to compiling/caching them under `~/Library/Caches/LazyScreenRecorder/bin/`. The MCP bridge is not yet user-configurable because the Settings UI and setup docs arrive in later MCP phases.

On macOS, local builds are signed by `scripts/sign-macos-app.sh` with the local `LazyScreenRecorder Local` identity created by `scripts/ensure-dev-signing.sh`; its keychain password is stored in `~/Library/Caches/LazyScreenRecorder/signing-keychain.pass`. Override with `DEV_SIGN_IDENTITY="Your Identity"`, or pass `SIGN_IDENTITY=-` to sign ad-hoc (as CI does).

</details>

---

## Releases & CI

### Workflows

- **`.github/workflows/ci.yml`** runs on pushes to `main` and pull requests: Rust workspace tests across macOS (ARM/Intel), Ubuntu, and Windows; frontend typecheck, Node tests, and Vite build.
- **`.github/workflows/build.yml`** builds release packages on `v*` tag pushes and can be run manually with `workflow_dispatch` to test packaging without creating a release.

Build matrix and artifacts:

- **macOS ARM64 (`macos-15`)** → `LazyScreenRecorder-<version>-arm64.dmg` with the Swift helper compiled into the app bundle.
- **macOS x64 (`macos-15-intel`)** → `LazyScreenRecorder-<version>-x64.dmg`.
- **Linux x64 (`ubuntu-22.04`)** → `.deb` and `.AppImage`.
- **Windows x64 (`windows-latest`)** → NSIS `-setup.exe` and `.msi`.
- On a `v*` tag, a final job downloads all artifacts, verifies filenames are unique, generates `SHA256SUMS.txt`, and creates the GitHub Release with `softprops/action-gh-release`.

### How to publish a release

A normal `git push` does **not** trigger Build & Release; the tag is required. After updating and committing the version consistently in:

- `Cargo.toml` (`workspace.package`)
- `apps/desktop/package.json`
- `apps/desktop/src-tauri/Cargo.toml`
- `apps/desktop/src-tauri/tauri.conf.json`

run:

```bash
git tag v0.3.2
git push origin v0.3.2
```

Pushing that tag triggers `.github/workflows/build.yml`, builds all platform installers, and publishes the GitHub Release. Until a tag is pushed (or the workflow is run manually), the Actions tab shows no Build & Release runs and the repository has no releases.

---

## Known Limitations

- Windows/Linux capture, recording, and dual export backends are not implemented yet (UI and build scaffolding exist).
- No AI functionality, Smart Cuts, transcription, or automatic editing is implemented; timeline edit controls are placeholders.
- No MCP server/client integration is implemented.
- CI macOS DMGs are ad-hoc signed and not notarized, so macOS TCC permissions must be re-granted after installing a new CI build unless the workflow is configured with a stable signing identity.
- Auto-update is not implemented.
- `IMPLEMENTATION_PLAN.md` and `docs/AUDIT_PLAN.md` are historical planning/audit documents and may be stale; trust the current source and configuration.

## License

Licensed under the [MIT License](LICENSE).
