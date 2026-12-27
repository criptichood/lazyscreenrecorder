<div align="center">

<img src="apps/desktop/src-tauri/icons/128x128.png" width="84" height="84" alt="LazyScreenRecorder icon" />

# LazyScreenRecorder

**Fast, lightweight, GPU-accelerated Screenshot, Annotation Studio & Dual-Mode (`16:9` + `9:16`) Screen Recorder for macOS, Windows, and Linux.**

[![Release](https://img.shields.io/github/v/release/criptichood/lazyscreenrecorder?style=flat-square&color=e11d48)](https://github.com/criptichood/lazyscreenrecorder/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/criptichood/lazyscreenrecorder/ci.yml?style=flat-square&label=CI)](https://github.com/criptichood/lazyscreenrecorder/actions/workflows/ci.yml)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-0f172a?style=flat-square)](https://github.com/criptichood/lazyscreenrecorder/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)](LICENSE)

[**Download Latest Release**](https://github.com/criptichood/lazyscreenrecorder/releases/latest)

</div>

---

## Why LazyScreenRecorder?

Built for developers, creators, and teams who want Windows Snipping Tool speed on macOS, Windows, and Linux, plus a native GPU screen recorder that outputs both Desktop (`16:9`) and Mobile (`9:16`) videos from a single recording.

### Highlights

* **Instant Snip & Spacious Annotation Studio:** Press `Cmd+Option+S` (macOS) or `Ctrl+Shift+S` (Windows/Linux) to freeze all displays, hover to **Window Snap** or drag a custom region with a **6x Pixel Loupe**, then annotate immediately with Arrows, Shapes, Pen, Highlighter, Text Callouts, Numbered Step Badges (`1, 2, 3`), **Solid Redaction** (default for secrets), Pixelate, Blur, and Crop.
* **Pro Canvas Ergonomics:** Smooth mouse-wheel zoom, Spacebar/Select-drag panning, interactive corner and arrow endpoint resize handles, native OS drag-and-drop (`.png`, `.jpg`, `.webp`), non-destructive **Recent Captures** strip, and one-click `Cmd+C` flattened sRGB clipboard copy.
* **GPU-Accelerated Screen Recorder:** Zero-copy ScreenCaptureKit + VideoToolbox H.264 hardware encoding on macOS 13+ (with automatic software fallback), crash-safe 2-second fragmented MP4 staging with recovery on relaunch, PTS-rebased Pause/Resume, and a capture-excluded floating recording pill.
* **Multi-Mic Picker & Separate Audio Export:** Pick any connected microphone independently of the OS default with a live audio level meter, capture macOS 13+ System Audio, and toggle **"Also Save Separate Audio File"** (`.m4a` / `.wav`) in Settings for instant Whisper/transcription workflows.
* **Dual Mode Recording (`16:9` + `9:16` Simultaneously):** Enable a click-through, capture-excluded `9:16` Safe-Zone Guide on screen, record a single hi-res master once, nudge the mobile horizontal crop in **Dual Review & Save**, and export both `_desktop.mp4` and `_mobile.mp4` with identical synced audio in one click.

---

## Quick Start

1. Download the installer for your OS from [**Releases**](https://github.com/criptichood/lazyscreenrecorder/releases/latest) (macOS Apple Silicon / Intel `.dmg`, Windows `.exe`/`.msi`, Linux `.AppImage`/`.deb`).
2. Launch **LazyScreenRecorder** (on macOS, grant Screen Recording permission once in System Settings).
3. Press `Cmd+Option+S` (or click **New Snip**) to annotate and `Cmd+C` paste anywhere, or switch to **Screen Recorder** to record in Desktop, Portrait, or Dual Mode.

---

<details>
<summary><strong>Build from Source & Local Development</strong></summary>

### Prerequisites
* Rust (`cargo` + `rustc` stable)
* Node.js 24+ (`npm`)
* macOS 13.0+ with Xcode Command Line Tools (`swiftc`) for native macOS ScreenCaptureKit + VideoToolbox builds

### Commands
```bash
# Install frontend dependencies
cd apps/desktop && npm install && cd ../..

# Run all Rust tests, frontend typecheck, Node unit tests, Vite build, and Tauri check
make test

# Build and launch the standalone macOS .app bundle
make open-app

# Run the headless CLI probe
cargo run -p lsr-cli -- probe
```

</details>

<details>
<summary><strong>Headless CLI Harness (Automation & Future MCP Foundation)</strong></summary>

```bash
# Inspect permissions, attached displays, and GPU encoders as JSON
cargo run -p lsr-cli -- probe

# Capture primary display to PNG (add --synthetic for permission-free CI testing)
cargo run -p lsr-cli -- snip --output capture.png
```

</details>

---

## Roadmap & Security Audit

* Full phased plan and live progress checklist: [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)
* Production readiness audit and Before/After scorecard (`8.8 / 10`): [docs/AUDIT_PLAN.md](docs/AUDIT_PLAN.md)

## License

Licensed under the [MIT License](LICENSE).
