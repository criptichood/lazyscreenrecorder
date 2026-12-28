<div align="center">

<img src="apps/desktop/src-tauri/icons/128x128.png" width="84" height="84" alt="LazyScreenRecorder icon" />

# LazyScreenRecorder

**Native desktop screenshot annotation studio and screen recorder with Dual-Mode (`16:9` + `9:16`) export.**<br />
Built with Rust, Tauri v2, React 19, TypeScript, ScreenCaptureKit / VideoToolbox on macOS, and XCap / CPAL / FFmpeg on Windows and Linux.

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
- **Windows and Linux desktop builds** compile in CI and include native display, window, and region screenshot capture through XCap, screen recording with XCap video frames and CPAL audio capture, FFmpeg H.264/AAC encoding, separate audio export, Dual-Mode export, FFmpeg video thumbnails, and local MCP transport. Windows/Linux recording, export, and thumbnails require FFmpeg with `libx264` installed on `PATH` or configured through `LSR_FFMPEG`. The headless CLI `--synthetic` mode works for permission-free CI/testing.
- **No AI features are implemented.** The “AI Cuts / Smart Cuts” controls visible in the Review Workspace timeline are non-functional UI placeholders. There is no AI model, API integration, transcript analysis, or automatic editing in the app.
- **Local MCP control is implemented on macOS, Linux, and Windows and is off by default.** Settings → MCP lets you enable it, create/rotate/revoke scoped tokens, approve local clients, and view/clear the audit log. MCP uses a local Unix socket on macOS/Linux or a current-user-only named pipe on Windows (no network port) and the bundled `lsr-mcp` bridge, resets off on every launch, and marks agent-controlled recordings visibly; see [Local MCP Control](#local-mcp-control-opt-in) and `docs/MCP_PLAN.md`. Ad-hoc signed macOS builds still cannot use MCP because macOS peer signature verification requires a stable signing certificate.
- **Releases are tag-driven.** The Build & Release workflow only creates a GitHub Release when a `v*` tag is pushed (for example `v0.3.2`). A normal commit push runs CI but does **not** run the release packaging workflow. Manual `workflow_dispatch` runs produce downloadable build artifacts without publishing a release.

---

## Why LazyScreenRecorder?

A fast local workflow for capturing, annotating, and recording on desktop without a browser tab or a heavy suite:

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

### Workspace

- Sidebar-driven glass studio with **Home**, **Snip**, **Record**, and **Library**.
- **Home** shows quick capture actions, staged recordings needing review, recent snips, and saved recordings. Local MCP status is a compact rail indicator.
- **Real video thumbnails:** Home review clips and Library clips use actual frames extracted from each recording, with the same thumbnail used as the preview poster before playback starts.
- The only sidebar is the primary navigation rail. Each workspace owns its own surface instead of nesting extra sidebars.

### Annotation Studio

- Tools live in a floating glass dock at the bottom of the stage: Select/Move, Arrow, Rectangle, Ellipse, Pen, Highlighter, Text callout, numbered Step Badge, solid Redaction, Pixelate, Blur, and Crop.
- **Interactive Crop:** drag a crop rectangle, resize from corner handles, drag inside to move it, then press **Apply Crop** or `Enter`; press `Esc` or **Cancel** to abort.
- **Undo / Redo** history per capture is preserved when switching between recent captures.
- Smooth mouse-wheel zoom, `Space` + drag panning, `Fit to window`, and keyboard shortcuts shown in Settings → Shortcuts.
- **Blur** uses a canvas downscale/upscale fallback so it also works reliably in WKWebView.
- **Save / Overwrite Original:** opening an existing image or saving a snip remembers its file path. The first time you save a brand-new snip, you choose a destination with the native save dialog. Once the image has a file path, pressing **Save** (`Cmd+S` / `Ctrl+S`) or clicking **Save** prompts to **Replace Original**, **Save as New Copy**, or **Cancel**. Replace Original preserves the original file’s PNG/JPEG/WebP format so the saved file can still be opened normally.
- **Save As** (`Cmd+Shift+S` / `Ctrl+Shift+S`) writes a new file through the native save dialog; the newly saved path becomes the remembered original for future Save actions.
- Export controls in Settings: PNG/WebP/JPEG format, compression quality, and native Retina (`2×`) vs standard (`1×`) scale.
- **Copy** (`Cmd+C` / `Ctrl+C`) copies the flattened sRGB image to the clipboard.

### Screen Recorder

- **Glass recording console** with a live stage and compact inspector cards:
  1. **Framing preview** - one clean desktop screenshot of the selected display shown with Desktop `16:9`, Portrait `9:16`, Custom Region, or Dual Mode (`16:9` + `9:16`) framing, refreshed on demand with the refresh button, with a floating mic monitor, record control, and quick audio, cursor, and countdown toggles.
  2. **Source inspector** - display selection, quality and frame-rate summary, recording area controls, Dual Mode live guide toggle, and mouse-follow notes.
  3. **Audio inspector** - microphone picker independent of OS default, live mic test meter, gain, voice limiter, system audio, cursor capture, countdown, and separate audio export.
  4. **Quality inspector** - quality presets with upscaling warnings, `30`/`60 fps`, compression tier (Compact / Balanced / High), estimated file size, and active encoder.
- **Interactive recording frame picker:** drag, move, and resize the capture frame before recording; portrait and Dual Mode maintain their aspect ratio.
- **Dual Mode:** records one master and lets you position the `9:16` mobile crop. The mobile crop follows the mouse with a dead-zone panning behavior, a live dimmed guide overlay, and a **Lock / Resume 9:16 Position** control on the recording pill.
- **Recording guides:** the desktop, portrait, and custom boundaries use soft luminous lines with rounded corners and glass labels while setting up. Once recording starts, the labels disappear automatically so only the clean boundary lines remain.
- **Native macOS pipeline:** ScreenCaptureKit capture with VideoToolbox H.264 hardware encoding and automatic software fallback.
- **Floating recording pill:** Pause/Resume, Mute, Stop, elapsed time, recording state, and 9:16 lock control.
- **Crash-safe staging:** fragmented MP4 recording under `LazyScreenRecorder/staging` with orphan recovery on relaunch.
- **Separate audio export:** standalone `.m4a` or `.wav` file alongside the video for transcription workflows.

### Review, Playback & Export

- **Library workspace** with a collapsible glass clip drawer for staged and saved recordings, search, and refresh.
- Custom in-app video player with fullscreen mode and pop-out player window.
- Live motion sidecar preview for mouse-follow mobile framing during review.
- Dual Mode recordings show desktop `16:9` and mobile `9:16` previews side by side, with Desktop, Mobile, and combined export actions plus synced audio.
- Staged recordings can be saved, saved as a new file, exported, discarded, or revealed in Finder. Saved clips switch to a single preview with reveal and new recording actions.
- Stopping a recording opens Library with the completed clip selected automatically.
- Video trimming, splitting, timeline editing, synced multi-format edits, and AI cuts are not implemented yet.
- Recording diagnostics stay out of the main UI and are written to `~/Library/Caches/LazyScreenRecorder/recorder_last.log`.

### Settings, Shortcuts & Quick Actions

Settings is a centered glass dialog with sidebar navigation:

- **General** - filename prefix, default save folder, export scale, export format and compression quality, auto-copy snip to clipboard, hide Studio when recording, separate audio format, encoder preference, and About/version information.
- **Shortcuts** - configurable global shortcuts with clear descriptions, click-to-record key capture, reset-to-default, conflict validation, and a reference list of Snip editor shortcuts.
- **MCP** - local-only enable switch (off by default and reset every launch), connection status, scoped token creation with one-time reveal and copyable client config, token rotate/revoke, pending connection approval, kill switch/stop agent actions, and the bounded audit log viewer.

Default global shortcuts:

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Snip Region | `Cmd+Option+S` | `Ctrl+Shift+S` |
| Quick Record Region | `Cmd+Option+R` | `Ctrl+Shift+R` |
| Quick Actions Menu | `Cmd+Option+M` | `Ctrl+Shift+M` |

- Shortcut changes are registered immediately after **Save Settings**; conflicts are reported in a warning banner with a direct link back to Settings → Shortcuts.
- **Quick Record Region** switches to the Screen Recorder workspace, opens the region frame picker, and starts the countdown/recording flow for the selected area.
- **Quick Actions Menu** opens a compact centered popup with: Snip a Region, Capture Full Screen, Quick Record Region, Open LazyScreenRecorder, and Settings.
- The **menu bar tray** includes New Region Snip, Full Screen Snip, Quick Record Region, Quick Actions Menu, Open LazyScreenRecorder, Quit, plus live MCP status/actions when MCP is enabled: disable MCP / stop agent sessions, stop agent recording, and open MCP Settings.

---

## Platform Support

| Platform | Desktop UI / Build | Capture & Recording |
| --- | --- | --- |
| macOS 13+ | Yes | Full implementation: ScreenCaptureKit, VideoToolbox, Swift helper, system audio, multi-mic, Dual Mode, export |
| Windows | Builds (NSIS/MSI) | Screenshot capture via XCap WGC, recording via XCap + CPAL WASAPI loopback/mic + FFmpeg H.264/AAC, Dual-Mode export, FFmpeg thumbnails, local MCP named pipe. Requires FFmpeg on PATH or `LSR_FFMPEG`. |
| Linux | Builds (deb/AppImage) | Screenshot capture via XCap on X11 and Wayland compositor/XDG Desktop Portal, recording via XCap + CPAL PipeWire/PulseAudio/ALSA + FFmpeg H.264/AAC, Dual-Mode export, FFmpeg thumbnails, local MCP socket. Requires FFmpeg on PATH or `LSR_FFMPEG`. |

The Rust workspace (`lsr-core`, `lsr-capture`, `lsr-media`, `lsr-cli`) is compiled and tested across macOS, Ubuntu, and Windows in CI.

---

## Windows and Linux Runtime Requirements

**FFmpeg is not bundled in the current Windows or Linux installers.** The app installs and captures screenshots without it, but recording, audio export, Dual-Mode export, and video thumbnails require an external FFmpeg executable that includes the `libx264` encoder.

### Windows

Required package: **FFmpeg with `libx264`**

Install it with one of these options:

```powershell
winget install --id Gyan.FFmpeg -e
# or
choco install ffmpeg
```

Verify that FFmpeg and `libx264` are available:

```powershell
ffmpeg -version
ffmpeg -hide_banner -encoders | findstr libx264
```

The app searches for FFmpeg in this order:

1. The `LSR_FFMPEG` environment variable
2. `ffmpeg.exe` next to `LazyScreenRecorder.exe`
3. `ffmpeg.exe` on `PATH`

To use an explicit path for the current PowerShell session:

```powershell
$env:LSR_FFMPEG = "C:\ffmpeg\bin\ffmpeg.exe"
```

To persist it for your Windows user:

```powershell
[Environment]::SetEnvironmentVariable("LSR_FFMPEG", "C:\ffmpeg\bin\ffmpeg.exe", "User")
```

Restart LazyScreenRecorder after changing the environment or installing FFmpeg.

### Linux

Install FFmpeg from your distribution package manager and verify `libx264`:

```bash
sudo apt install ffmpeg
ffmpeg -hide_banner -encoders | grep libx264
```

Set `LSR_FFMPEG` if FFmpeg is installed outside `PATH`:

```bash
export LSR_FFMPEG=/usr/bin/ffmpeg
```

### What happens when FFmpeg is missing

- **Snip, screenshot capture, annotation, and MCP screenshots** still work without FFmpeg.
- **Start recording** fails with an error explaining that FFmpeg is required. No video or audio file is produced.
- **Dual export** fails until FFmpeg is available.
- **Video thumbnails** fall back to placeholder previews in Home and Library.
- **Separate audio export** and **Dual-Mode mouse-follow export** require FFmpeg.
- Recording currently uses FFmpeg software encoding with `libx264`; Windows Media Foundation, NVENC, QuickSync, AMF, and VAAPI selection are not implemented yet.
- Audio device failures are logged to `recorder_last.log` in the OS cache directory (`%LOCALAPPDATA%\LazyScreenRecorder\recorder_last.log` on Windows, `~/.cache/LazyScreenRecorder/recorder_last.log` on Linux). If a microphone or system-audio device cannot be opened, recording continues video-only.
- On Windows, system audio uses WASAPI loopback and microphones use WASAPI capture through CPAL. No third-party virtual audio cable is required when the default output device supports loopback.
- On Linux, audio uses PipeWire, PulseAudio, or ALSA through CPAL. System audio requires a working output loopback or monitor source; PipeWire and PulseAudio are recommended.
- On Wayland, screen capture may prompt for desktop sharing through the portal, and Dual-Mode mouse-follow tracking keeps the mobile crop centered because global cursor access is compositor-dependent.
- The current Windows installers bundle `lsr-mcp.exe` for local MCP control, but they do not bundle FFmpeg and are not yet code-signed, so Windows SmartScreen may show a warning.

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

## Local MCP Control (opt-in)

LazyScreenRecorder can act as a local-only Model Context Protocol server so an explicitly approved MCP client (coding agent, QA assistant, demo workflow) can inspect displays/windows and take staged screenshots or recordings. **No internet, LAN, TCP, or localhost HTTP port is opened.** The app starts with MCP disabled after every launch and opens a user-only Unix socket on macOS/Linux or a current-user-only named pipe on Windows only while you have enabled it.

### Setup

1. Open **Settings → MCP** and turn on **Enable local MCP**. The status row shows when the app is waiting for a client, waiting for approval, connected, or running an agent recording.
2. Click **Create token**, choose a label, allowed scope switches (`metadata`, `screenshot`, `record_screen`, `record_audio`, `manage_recordings`), and expiry (`Never` is the default and revokes manually; also `24 hours`, `7 days`, `90 days`, or `Session`). `record_audio` is off by default. Copy the token and the generated MCP client config snippet before closing the reveal card - the token is shown only once; it stays listed under Tokens for later rotate or revoke.
3. Point your MCP client at the bundled stdio bridge (`lsr-mcp` on macOS/Linux, `lsr-mcp.exe` on Windows). For example, using the preferred private token file:
   - Save the token to a file owned by you with mode `0600` on Unix, for example `~/Library/Application Support/LazyScreenRecorder/agent-token`.
   - Add this server entry to your MCP client config:

```json
{
  "mcpServers": {
    "lazyscreenrecorder": {
      "command": "/Applications/LazyScreenRecorder.app/Contents/MacOS/lsr-mcp",
      "env": {
        "LSR_MCP_TOKEN_FILE": "/Users/<you>/Library/Application Support/LazyScreenRecorder/agent-token"
      }
    }
  }
}
```

   You can alternatively set `LSR_MCP_TOKEN` in the client environment (as in the generated snippet); keep that config private and never commit or paste the token into untrusted chats. The bridge rejects group/world-readable, symlinked, non-owner, oversized, or malformed token files and never accepts tokens in argv.
4. Start your MCP client (or reconnect the server). On first use of a token, LazyScreenRecorder brings up an approval dialog showing the token label, bridge path, signing identifier/designated requirement, parent MCP client process, and PID/UID. Approve only if you started that client. Approval binds the token to that bridge and parent client; if either changes, connections are rejected until you rotate the token and re-approve.
5. Available tools are filtered by the token scopes and enforced again on the app side:
   - `get_status`, `list_displays`, `list_windows`, `list_audio_inputs`, `get_recording_state`
   - `take_screenshot` (display, window via native ScreenCaptureKit, or region; optional `crop` captures a section relative to the target in logical pixels, and optional `zoom` from 1x to 4x upscales it for close inspection; returns image content plus a staged PNG path)
   - `start_recording`, `stop_recording`, `cancel_recording`, `list_staged_recordings` (agent-owned recordings only; user recordings cannot be hijacked)

Agent-initiated screenshots show a visible toast; agent recording pills display an **Agent** badge (and the Recorder banner says **Agent controlled**). The user can stop an agent recording from the pill, tray, or Settings → MCP. MCP never selects browser tabs; use browser automation to select a tab, then capture its window/display/region. MCP does not save/export files to user-chosen folders; results stay in LazyScreenRecorder staging and the user saves via the app UI.

### Revocation and kill switch

- **Settings → MCP → Disable MCP / Stop Agent Sessions** and the tray **Disable MCP / Stop Agent Sessions** action immediately close all connections, remove the local endpoint, cancel pending approvals, stop agent-owned recordings, and purge session tokens.
- **Rotate** invalidates the old token and closes its sessions; **Revoke** / **Revoke all** close matching sessions and cancel agent work. Revocation/disable/quitting also stops active agent recordings safely (staged files remain recoverable unless the agent explicitly called `cancel_recording`).
- MCP resets to disabled on every app launch. Session-scoped tokens are memory-only; persistent tokens are stored only as salted SHA-256 verifiers in `~/Library/Application Support/LazyScreenRecorder/mcp_tokens.json` (private directory/file permissions). Persistent tokens can expire after 24 hours, 7 days, or 90 days, or never expire until you revoke them.
- The **Recent Agent Activity** audit log is a bounded local ring buffer (256 entries) containing timestamps, token label, tool/action, target summary, and outcome - never raw screenshots, audio, or token values. It can be viewed and cleared in Settings → MCP.

### Security boundaries

- Transport is a Unix domain socket at `~/Library/Application Support/LazyScreenRecorder/mcp.sock` on macOS, an XDG runtime/app-data socket path on Linux, or a current-user-only named pipe on Windows, plus stdio between the MCP client and the bundled bridge. Stale Unix sockets are cleaned on startup/disable/quit. No network listener or network-capable dependency is added for MCP.
- The app verifies the connecting process is the same user and runs the bundled `lsr-mcp` executable. On macOS it additionally requires a valid code signature with identifier `lsr-mcp` and the same signing certificate as the app; ad-hoc signed macOS builds fail closed. On Linux it verifies the peer executable path and file inode plus user credentials. On Windows it verifies the named-pipe client PID, executable path, and current-user SID. Parent client identity is recorded for approval binding, and unexpected bridge processes are rejected.
- The bridge reads only `LSR_MCP_TOKEN_FILE` (preferred) or `LSR_MCP_TOKEN`; it never logs or passes the token in argv. The app processes strict, size-limited JSON-RPC frames with per-token scopes, rate limits, timeouts, bounded connections, and one active recording at a time.
- MCP cannot access arbitrary filesystem paths, launch processes, open network connections, or control browser tabs. Every staged file path is canonicalized and restricted to LazyScreenRecorder's staging directory.

Troubleshooting: if the bridge prints “MCP is disabled in LazyScreenRecorder.” enable local MCP in Settings → MCP. “LazyScreenRecorder is not running or local MCP is disabled.” means the app is closed/socket is unavailable. If approval is pending, bring the app to the front and approve or deny the dialog.

---

<details>
<summary><strong>Build from Source & Local Development</strong></summary>

### Prerequisites

- Rust (`cargo` + `rustc` stable)
- Node.js 24+ (`npm`)
- macOS 13.0+ with Xcode Command Line Tools (`swiftc`) for the native macOS helper
- Windows and Linux runtime: FFmpeg with `libx264` on `PATH`, or set `LSR_FFMPEG` to the executable path
- Linux builds need `pkg-config`, `clang`, `libclang-dev`, `libxcb1-dev`, `libxrandr-dev`, `libdbus-1-dev`, `libpipewire-0.3-dev`, `libwayland-dev`, and `libasound2-dev` in addition to the Tauri dependencies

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

The macOS packaging script compiles `crates/media/native/macos_recorder.swift` and `crates/capture/native/macos_capture.swift` into the app bundle’s `Contents/MacOS/lsr-macos-recorder` and `Contents/MacOS/lsr-macos-capture`, and builds the `lsr-mcp` bridge into `Contents/MacOS/lsr-mcp`, before signing. `scripts/sign-macos-app.sh` signs each nested executable with its expected identifier under hardened runtime, signs the app bundle, then verifies the deep-strict signature, identifiers, runtime flag, absence of debug/library-validation entitlements, and matching signing certificate/designated requirement across the app and nested helpers/bridge. Release builds execute only these verified bundled helpers and fail if one is missing or invalid; debug/development builds may still compile and cache helpers under `~/Library/Caches/LazyScreenRecorder/bin/`. `scripts/package-macos.sh` can optionally notarize and staple the DMG when `NOTARY_PROFILE` or `APPLE_ID` + `APPLE_TEAM_ID` + `APPLE_APP_PASSWORD` are provided (skipped for ad-hoc signing or when unset).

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
- **Linux x64 (`ubuntu-22.04`)** → `.deb` and `.AppImage`, with the `lsr-mcp` bridge bundled.
- **Windows x64 (`windows-latest`)** → NSIS `-setup.exe` and `.msi`, with the `lsr-mcp.exe` bridge bundled.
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

- Windows/Linux recording, export, and thumbnails require FFmpeg on `PATH` or configured through `LSR_FFMPEG`; installers do not bundle the FFmpeg executable yet.
- Dual-Mode mouse-follow crop tracking uses the system cursor API on Windows and X11. Wayland compositors without a global pointer API keep the mobile crop centered.
- Linux audio capture uses PipeWire, PulseAudio, or ALSA through CPAL. System audio requires a default output loopback or a monitor source; exclusive-mode devices and unavailable sound servers cannot be captured.
- Windows/Linux hardware encoder selection is not implemented yet; recording uses FFmpeg `libx264` and exports use FFmpeg H.264/AAC.
- No AI functionality, Smart Cuts, transcription, or automatic editing is implemented; timeline edit controls are placeholders.
- MCP is local-only and requires an explicitly enabled server and approved client. MCP cannot select browser tabs, and it does not expose direct save/export or arbitrary file operations. CI macOS DMGs are ad-hoc signed, so MCP peer verification fails closed on those builds (a stable signing certificate is required); helper execution still verifies bundled signatures.
- CI macOS DMGs are ad-hoc signed and not notarized, so macOS TCC permissions must be re-granted after installing a new CI build unless the workflow is configured with a stable signing identity.
- Auto-update is not implemented.
- `IMPLEMENTATION_PLAN.md` and `docs/AUDIT_PLAN.md` are historical planning/audit documents and may be stale; trust the current source and configuration.

## License

Licensed under the [MIT License](LICENSE).
