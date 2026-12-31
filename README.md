<div align="center">

<img src="apps/desktop/src-tauri/icons/128x128.png" alt="LazyScreenRecorder icon" width="84" height="84" />

# LazyScreenRecorder

**Capture, annotate, and record your screen locally, with one-click Desktop (16:9) and Mobile (9:16) exports.**

[![Latest Release](https://img.shields.io/github/v/release/criptichood/lazyscreenrecorder?style=flat-square&color=e11d48)](https://github.com/criptichood/lazyscreenrecorder/releases/latest)
[![Build Status](https://img.shields.io/github/actions/workflow/status/criptichood/lazyscreenrecorder/build.yml?style=flat-square&label=build)](https://github.com/criptichood/lazyscreenrecorder/actions)
[![CI](https://img.shields.io/github/actions/workflow/status/criptichood/lazyscreenrecorder/ci.yml?style=flat-square&label=ci)](https://github.com/criptichood/lazyscreenrecorder/actions)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=flat-square)](https://github.com/criptichood/lazyscreenrecorder/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)

[**Download Latest Release**](https://github.com/criptichood/lazyscreenrecorder/releases/latest) · [Screenshots](#screenshots) · [Features](#features) · [Quick Start](#quick-start) · [Build from Source](#build-from-source) · [Contributing](#contributing) · [License](#license)

</div>

---

LazyScreenRecorder is a free, open-source desktop screenshot and screen recording studio built with Rust, Tauri v2, and React. It combines fast region capture and annotation with recording for both desktop and mobile layouts, all running locally without a browser tab or cloud account.

- **Snip and annotate:** capture a region, window, or full display, then mark it up immediately.
- **Record once, export twice:** record a screen and export both Desktop (16:9) and Mobile (9:16) versions with synchronized audio.
- **Local by default:** files stay on your machine. Optional MCP control is local-only, off by default, token-scoped, and auditable.

---

## Screenshots

| Annotation Studio | Screen Recorder |
| :---: | :---: |
| [![LazyScreenRecorder Annotation Studio](docs/assets/screenshots/snip.png)](docs/assets/screenshots/snip.png) | [![LazyScreenRecorder Screen Recorder](docs/assets/screenshots/recDesk.png)](docs/assets/screenshots/recDesk.png) |
| **Snip & annotate** - arrows, shapes, text, redaction, blur, crop, and quick export | **Recording console** - display, audio, quality, and encoding controls in one view |

| Dual Mode Framing | Library & Export |
| :---: | :---: |
| [![LazyScreenRecorder Dual Mode framing](docs/assets/screenshots/recDual.png)](docs/assets/screenshots/recDual.png) | [![LazyScreenRecorder Clip Library](docs/assets/screenshots/lib.png)](docs/assets/screenshots/lib.png) |
| **Dual Mode** - frame 16:9 desktop and a mouse-following 9:16 mobile crop | **Library** - review, play, and export staged or saved recordings |

| Studio Home | Local MCP Control |
| :---: | :---: |
| [![LazyScreenRecorder Home workspace](docs/assets/screenshots/home.png)](docs/assets/screenshots/home.png) | [![LazyScreenRecorder MCP settings](docs/assets/screenshots/mcp.png)](docs/assets/screenshots/mcp.png) |
| **Home** - quick actions, recent snips, and recordings waiting for review | **MCP settings** - opt-in local agent access with scoped tokens and audit log |

---

## Features

### Snip & Annotation
* **Fast capture:** freeze the screen with a global shortcut, drag a region with a 6x pixel loupe, hover a window, or capture a full display. The Studio window stays visible during capture, so you can capture the app itself, then reopens with the new snip ready to edit.
* **Annotation tools:** Select/Move, Arrow, Rectangle, Ellipse, Pencil, Highlighter, Text, numbered Step Badges, Redaction, Pixelate, Blur, and Crop.
* **Precise editing:** mouse-wheel zoom, Space + drag panning, per-capture undo/redo, interactive crop, and automatic fit to the stage.
* **Save and share:** overwrite the original, save a copy, export PNG/JPEG/WebP at 1x or 2x, or copy the flattened image to the clipboard.
* **Recent captures:** the last 30 captures stay in a horizontally scrollable Recent shelf, survive closing and reopening the app, and can be deleted individually.

### Screen Recorder
* **Capture modes:** Desktop (16:9), Portrait (9:16), Custom Region, and Dual Mode (16:9 + 9:16).
* **Audio:** microphone selection, live mic meter, gain, voice limiter, system audio, and optional separate M4A/WAV export.
* **Recording controls:** pause/resume, microphone mute, countdown, cursor capture, floating recording pill, and automatic guide labels that clear once recording starts.
* **Dual Mode:** the mobile crop follows the cursor with a dead-zone pan and can be locked or resumed from the recording pill.
* **Crash-safe staging:** recordings are written to staging first and recover cleanly after an unexpected exit.

### Library & Export
* Collapsible clip library with search, staged/saved filters, real video thumbnails, playback, and pop-out player.
* Side-by-side Desktop and Mobile previews for Dual Mode recordings.
* Export Desktop, Mobile, or both with synchronized audio.

### Appearance
* **Theme:** Dark, Light, and System themes saved with your settings.
* **Accent colors:** seven curated accents (Rose, Violet, Blue, Cyan, Emerald, Amber, Orange) applied immediately across the workspace.
* **Shared shell:** Settings uses the same compact glass navigation rail as the workspace, with a clear Home return.
* **UI/UX skill:** The shared [lazyscreenrecorder_uiux skill](https://github.com/criptichood/Skills/tree/main/lazyscreenrecorder_uiux) covers this design system and its UI rules.

### Local MCP Control (Optional)
* Local-only MCP server that lets an approved agent inspect displays/windows and take staged screenshots or recordings.
* Off by default and resets on every launch. Uses a local Unix socket on macOS/Linux or a current-user named pipe on Windows with no network port.
* Scoped tokens, first-use approval, rotation/revocation, agent recording indicators, and a bounded audit log. See [docs/MCP_PLAN.md](docs/MCP_PLAN.md) for the full protocol and security model.
* A packaged agent skill in [lazyscreenrecorder-skills](https://github.com/criptichood/lazyscreenrecorder-skills) teaches MCP agents target selection, screenshots, recording workflows, and safety rules.
* A single-instance guard focuses the existing app when launched again instead of starting a second process or MCP endpoint. Multiple agents can still connect concurrently through separate tokens.

---

## Download

Get installers from [**GitHub Releases**](https://github.com/criptichood/lazyscreenrecorder/releases/latest):

| Platform | Installer | Notes |
| --- | --- | --- |
| **macOS** (Apple Silicon & Intel) | `.dmg` | Requires macOS 13 or later |
| **Linux** (x64) | `.deb` / `.AppImage` | Bundled FFmpeg included |
| **Windows** (x64) | NSIS `-setup.exe` / `.msi` | Bundled FFmpeg included |

### Bundled FFmpeg (Windows and Linux)

Windows and Linux installers include a statically built `lsr-ffmpeg` executable alongside the app. Screenshot capture and annotation work without FFmpeg. Recording, audio export, Dual-Mode export, and video thumbnails use the bundled binary automatically.

FFmpeg is found in this order:

1. `LSR_FFMPEG` explicit override
2. Bundled `lsr-ffmpeg` next to the app executable
3. Sibling `ffmpeg`
4. System `ffmpeg` on `PATH`

Hardware H.264 encoders exposed by FFmpeg are probed and used according to the Video encoder preference, with automatic fallback to `libx264` if an encoder is unavailable or fails to initialize. Set `LSR_FFMPEG` if you want to use a different FFmpeg build:

```powershell
$env:LSR_FFMPEG = "C:\ffmpeg\bin\ffmpeg.exe"
```

```bash
export LSR_FFMPEG=/usr/bin/ffmpeg
```

Source builds can use a system FFmpeg with `libx264` or set `LSR_FFMPEG`. Release CI stages the pinned FFmpeg GPL build with SHA-256 verification through `scripts/stage-ffmpeg.sh`. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and the bundled license files for FFmpeg and build-source licensing details.

On Windows, installers bundle `lsr-mcp.exe` and `lsr-ffmpeg.exe`, but the binaries are not yet code-signed, so SmartScreen may show a warning. On Wayland, screen capture may use the desktop portal, and Dual Mode keeps the mobile crop centered when global cursor access is unavailable. Recording device errors are written to `recorder_last.log` in the OS cache directory.

---

## Quick Start

1. Download the installer for your platform from [**Releases**](https://github.com/criptichood/lazyscreenrecorder/releases/latest) or build locally.
2. Launch **LazyScreenRecorder**. On macOS, grant **Screen Recording** (and **Microphone** if recording voice) in System Settings, then relaunch if prompted.
3. Press `Cmd+Option+S` on macOS (or `Ctrl+Shift+S` on Windows/Linux) to snip, or click **New Snip**. In the editor, use `Cmd/Ctrl+S` to save and `Cmd/Ctrl+C` to copy.
4. Switch to **Record** to choose a frame, display, audio source, and quality, then record. Review and export clips from **Library**.

Default shortcuts:

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Snip Region | `Cmd+Option+S` | `Ctrl+Shift+S` |
| Quick Record Region | `Cmd+Option+R` | `Ctrl+Shift+R` |
| Quick Actions Menu | `Cmd+Option+M` | `Ctrl+Shift+M` |

---

## Platform Support

| Platform | Status | Backend |
| --- | --- | --- |
| **macOS 13+** | Full support | ScreenCaptureKit, VideoToolbox, native Swift helpers, system audio, multi-mic, Dual Mode, export, MCP |
| **Windows** | Supported | XCap WGC capture, CPAL WASAPI loopback/mic, FFmpeg H.264/AAC, Dual-Mode export, FFmpeg thumbnails, MCP named pipe |
| **Linux** | Supported | XCap X11/Wayland capture, CPAL PipeWire/PulseAudio/ALSA, FFmpeg H.264/AAC, Dual-Mode export, FFmpeg thumbnails, MCP Unix socket |

---

## Build from Source

<details>
<summary><strong>macOS &amp; Linux</strong></summary>

```bash
# Install frontend dependencies (Node.js 24+)
cd apps/desktop && npm install && cd ../..

# Run the full local test gate
make test

# Build and launch the macOS app bundle
make open-app

# Build a distributable macOS DMG
make build-dmg
```

macOS builds require Xcode Command Line Tools (`swiftc`). Linux builds require `pkg-config`, `clang`, `libclang-dev`, `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `libgtk-3-dev`, `libxcb1-dev`, `libxrandr-dev`, `libdbus-1-dev`, `libpipewire-0.3-dev`, `libwayland-dev`, and `libasound2-dev` in addition to Rust stable.

</details>

<details>
<summary><strong>Headless CLI</strong></summary>

```bash
cargo run -p lsr-cli -- probe
cargo run -p lsr-cli -- --synthetic snip --output capture.png
```

</details>

Release packages are built by `.github/workflows/build.yml` when a `v*` tag is pushed.

> **macOS signing note:** local builds use a self-signed `LazyScreenRecorder Local` identity so Screen Recording and Microphone permissions survive rebuilds. CI DMGs are ad-hoc signed and not notarized; use right-click, **Open** on first launch. If macOS reports stale permissions, reset with `tccutil reset All com.lazyscreenrecorder.desktop`, then grant access again.

---

## Local MCP Control Setup

1. Open **Settings -> MCP** and enable **Enable local MCP**.
2. Create a token with the scopes and expiry you want. Copy it once and store it in a private `0600` file on Unix.
3. Point your MCP client at the bundled `lsr-mcp` bridge (`lsr-mcp.exe` on Windows). Example using the preferred token file:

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

On first use, approve the client in the app. Disabling MCP, revoking the token, or quitting closes active sessions and stops agent-owned recordings. MCP cannot select browser tabs, save/export to arbitrary folders, access arbitrary files, or open network connections.

4. Optional: install the agent skill with `npx skills add criptichood/lazyscreenrecorder-skills`. The [skill repository](https://github.com/criptichood/lazyscreenrecorder-skills) guides agents on selecting windows or regions, using `hide_self` and `crop`/`zoom`, recording lifecycle, error handling, and privacy boundaries.

---

## Releases & CI

- **CI** runs Rust workspace tests on macOS, Ubuntu, and Windows, plus frontend typecheck, Node tests, and Vite build.
- **Build & Release** runs on `v*` tags and manual workflow dispatch, packaging DMG (macOS), `.deb`/`.AppImage` (Linux), and NSIS/MSI (Windows) installers with SHA256 checksums.

To publish a release, update the version in `Cargo.toml`, `apps/desktop/package.json`, `apps/desktop/src-tauri/Cargo.toml`, and `apps/desktop/src-tauri/tauri.conf.json`, commit, then push a matching tag such as `git tag v0.5.0 && git push origin v0.5.0`.

---

## Known Limitations

- Hardware H.264 encoding depends on the GPU, driver, and encoders exposed by the bundled FFmpeg build; LazyScreenRecorder falls back to `libx264` automatically.
- Dual Mode cursor tracking on Wayland depends on the compositor; without global cursor access the mobile crop stays centered.
- AI features, Smart Cuts, transcription, timeline trimming, and automatic editing are not implemented.
- CI macOS builds are ad-hoc signed, so TCC permissions must be re-granted after installing a new build, and MCP peer verification fails closed on those builds.
- Windows installers bundle `lsr-mcp.exe` and `lsr-ffmpeg.exe`, but the binaries are not code-signed, so SmartScreen may warn.
- Auto-update is not implemented.

---

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, project structure, testing requirements, UI conventions, and pull request expectations.

- **Bug reports and feature requests:** open an issue on [GitHub Issues](https://github.com/criptichood/lazyscreenrecorder/issues).
- **Security reports:** please email [hello@criptichood.com](mailto:hello@criptichood.com) instead of opening a public issue.
- **Contact:** [hello@criptichood.com](mailto:hello@criptichood.com) or [@criptichood](https://t.me/criptichood) on Telegram.

---

## License

LazyScreenRecorder is released under the [**MIT License**](LICENSE). Third-party components and bundled FFmpeg notices are documented in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

---

<div align="center">

Built by **criptichood**

</div>
