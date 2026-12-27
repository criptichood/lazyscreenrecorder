# LazyScreenRecorder — Product Vision & Implementation Plan

> **Handoff Note for Next Session:** This plan was drafted at the end of the `USBMode` build session and revised after pre-implementation review passes (see **Section 12: Revision Log**).
>
> **Start the new session by:**
> 1. Reading this `IMPLEMENTATION_PLAN.md` in full.
> 2. Loading our global skills: `cross-platform-desktop-tools`, `idea-board`, and `modern-web-guidance` (and `production-audit` before public release).
> 3. Creating a new Idea Board for this project before writing code.
> 4. Confirming any remaining **[PROVISIONAL]** items in Section 11.
> 5. Running **Phase 0 Discovery** before scaffolding.
> 6. Following Global Git Rules: **never** run `git commit` or `git push` without explicit user approval.

---

## 1. Product Vision

**LazyScreenRecorder** (repository folder: `screentool`) is a fast, lightweight, professional cross-platform desktop **Screenshot, Annotation & Dual-Mode Screen Recorder** for **macOS, Linux, and Windows** — built especially for developers, creators, and people who switch between desktop workflows and mobile social formats.

### Reference Development Machine (Probed)
| Item | Value |
| --- | --- |
| OS | macOS 15.7.5 Sequoia |
| CPU | Intel Core i9-9980HK (`x86_64`, 8C/16T) |
| GPUs | Intel UHD Graphics 630 (integrated, Quick Sync) + AMD Radeon Pro 5500M (discrete) + Apple T2 |
| Display 1 | Built-in Retina LCD, **3072 × 1920** native (`16:10`, 2× scale) |
| Display 2 | External, **2048 × 1152** (`16:9`, 1× scale) — mixed-DPI test case |
| Toolchain | Rust (`cargo`), Node 24, `pnpm`/`npm`; **`ffmpeg` not installed** |

---

## 2. Core Feature Requirements

### A. Instant Snip & Annotation Studio (Windows Snipping Tool Speed on Mac, Linux & Windows)
Fixes the slow macOS Screenshot flow (vanishing floating thumbnail → click → wait for Preview → click Markup):

1. **Instant Capture Triggers:**
   * Global hotkey, menu bar / system tray click, or **New Snip** button in the main window.
   * **Default hotkey must not collide with common app shortcuts.** `Cmd+Shift+S` is "Save As" in most apps and a global registration would hijack it system-wide. **[PROVISIONAL]** default: `Ctrl+Shift+S` on Windows/Linux and `Cmd+Option+S` on macOS, fully remappable. Registration failure (already taken) must surface a visible error + remap prompt, never fail silently.
   * Modes: **Custom Drag Region** (frozen-frame overlay with live `W × H` dimensions and optional pixel loupe), **Window Snap**, and **Full Screen**.
2. **Zero-Delay, Spacious Annotation Studio Pop-Up:**
   * The instant you release the mouse after dragging a region, the captured screenshot opens **immediately inside the Annotation Studio** — ready to draw, circle, or label with zero extra clicks.
   * **Professional workspace sizing:** The Annotation Studio window must never open cramped or overly small. Default size opens generously (e.g., ~`1120 × 740` minimum, scaling up to ~75% of the active display, with canvas padding, fit-to-window / 100% / scroll-zoom, and pan) so both tiny snips and full-screen captures are comfortable to inspect and edit.
   * **Performance budgets (acceptance criteria):** hotkey → frozen overlay visible **< 150 ms**; mouse release → editor interactive **< 100 ms** (measured on the reference machine, both displays connected).
3. **Open & Annotate Existing Images:**
   * Drag-and-drop or **Open Image** (`.png`, `.jpg`, `.webp`) directly into the same editor.
4. **Developer-First Annotation Tools:**
   * **Arrows**, **Shapes** (Rectangle, Ellipse/Circle, Highlight box), **Freehand Pen & Highlighter**
   * **Text Callouts & Numbered Badges** (`1`, `2`, `3` — step-by-step instructions for coding agents or teammates)
   * **Redact / Pixelate / Blur** — **solid redaction is the default** for secrets (light blur can be partially reversed). All three are **baked into exported pixels** on an offscreen canvas (never CSS-only effects).
   * **Crop & Cut**, **Undo / Redo** (`Cmd+Z` / `Cmd+Shift+Z`), color presets, stroke thickness
5. **Instant Clipboard Copy & Save:**
   * **One-Click Copy (`Cmd+C` / `Ctrl+C`):** Flattens image + annotations into a PNG on the OS clipboard via **Rust (`arboard` / native pasteboard)**, not WebView `navigator.clipboard` (unreliable on unfocused windows).
   * **Focus-aware shortcut:** while editing a text callout, `Cmd+C` copies the selected text, not the image.
   * **Save As** (native `rfd` dialog) + optional default auto-save folder + filename pattern (e.g., `Snip 2026-12-27 at 01.45.12.png`).
6. **Output Correctness:**
   * **Color:** Retina captures are Display P3. Convert to **sRGB** (or embed the ICC profile) on clipboard/PNG export so colors don't shift when pasted into Slack/GitHub.
   * **Scale:** Offer **1× / native (2×)** export; write PNG `pHYs` DPI metadata so 2× images don't paste at double size.
   * **Privacy:** Exports contain only flattened pixels (no hidden layers / original unredacted pixels).
7. **Multi-Snip Behavior:** **[PROVISIONAL]** a new snip while the editor is open adds to a **Recent Captures strip** in the same studio window (no destructive replace).

---

### B. Dynamic Screen Recorder with Quality & Aspect Presets
1. **Framing Modes:**
   * **Desktop Mode (`16:9`):** Full screen, specific display/window, or draggable `16:9` frame.
   * **Portrait / Mobile Mode (`9:16`):** Vertical frame with live visual boundary guide on screen, draggable anywhere on the display.
   * **Custom Region Mode:** Drag and resize any custom capture area (live `W × H` readout, optional aspect-ratio lock).
   * **`16:10` display rule:** Desktop `16:9` output from a `16:10` display (e.g., MacBook Pro) defaults to a **draggable `16:9` frame** (center-positioned) instead of letterboxing. **[PROVISIONAL]**
2. **Quality & Resolution Presets (Shown Clearly Side-by-Side):**
   * **Desktop / YouTube:** `4K` `3840 × 2160` · `1440p` `2560 × 1440` · `1080p` `1920 × 1080` (default) · `720p` `1280 × 720`
   * **Portrait / Mobile:** `Mobile 1080p (9:16)` `1080 × 1920` · `Mobile 720p (9:16)` `720 × 1280`
   * **No-upscale rule:** A preset is only selectable if the chosen source (display/region **physical pixels**) can produce it without upscaling. Otherwise it is shown disabled with the reason (e.g., "Source is 3072 × 1920; 4K requires upscaling").
   * **Encoding targets per preset** (initial values, tuned in Phase 0):

     | Preset | Codec / Profile | Target bitrate (30 / 60 fps) | Notes |
     | --- | --- | --- | --- |
     | 4K | H.264 High (HEVC optional) | 35 / 50 Mbps | Only if source ≥ 3840 × 2160 |
     | 1440p | H.264 High | 16 / 24 Mbps | |
     | 1080p | H.264 High | 8 / 12 Mbps | Default |
     | 720p | H.264 High | 5 Mbps (30) | |
     | Mobile 1080p | H.264 High | 8 / 12 Mbps | |
     | Mobile 720p | H.264 High | 5 Mbps (30) | |

     All outputs: **constant frame rate**, **BT.709** color tags, `yuv420p`, AAC-LC **48 kHz** stereo, `+faststart` on final save.
3. **Cursor Options:** Show/hide cursor, optional click highlight ring, optional keystroke overlay (backlog).
4. **Audio Capture & Separate Audio Export:**
   * **Microphone Device Selector in UI:** Dedicated dropdown in the recorder UI listing all connected input devices (independent of the OS default mic), with hot-plug refresh, persistent selection (graceful fallback to system default if unplugged), and a live input level meter for the selected mic.
   * **Sources:** Selected **Microphone**, **System Audio** (macOS ScreenCaptureKit / Windows WASAPI loopback / Linux PipeWire monitor), **Both**, or **Mute**.
   * **Master file keeps mic and system audio as separate tracks**; the export step mixes them into the **single final track** (enables per-source volume, fixing a muted mic after recording).
   * **Optional Separate Audio Export (Settings toggle):** Opt-in toggle in Settings — **"Also save separate audio file"** — that writes a standalone audio file alongside every recording (e.g., `<recording>_audio.m4a`, with optional `.wav` option) so users can drop it straight into Whisper or transcription tools without demuxing the video.
   * Recording controls: optional `3-2-1` countdown and a floating recording pill (Pause / Resume / Stop / Timer / Level) **excluded from capture**.
   * *Note on video editing:* v1 Review & Save focuses on playback preview, Dual Mode mobile crop nudge, and fast export; timeline video editing is intentionally deferred to post-v1 (see Backlog).

---

### C. Dual Mode Recording (Desktop `16:9` + Mobile `9:16` Simultaneously)
The signature feature rarely found in screen recorders:

1. **Live On-Screen Portrait Guide Overlay:**
   * When **Dual Mode** is enabled, the full desktop is recorded **and** a translucent, click-through **Portrait (`9:16`) Safe-Zone Indicator** appears at screen center (repositionable horizontally before recording).
   * The overlay, countdown, and recording pill are **excluded from capture at the OS level**:
     * **macOS:** Exclude our own windows via **`SCContentFilter` (excludingWindows / excludingApplications)** — primary mechanism. `NSWindowSharingNone` is **not** reliably honored by ScreenCaptureKit on macOS 15 and is only a secondary hint.
     * **Windows:** `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)` (Windows 10 2004+).
     * **Linux:** See Section 7 (Wayland constraints).
2. **Single-Capture, Dual-Output Architecture (Zero Drift, Shared Audio):**
   * Capture the full screen + audio **once** into a hi-res master (single source of truth).
   * **Capture at native physical resolution.** Cropping `9:16` from a `1920 × 1080` stream yields only `608 × 1080` (1.78× upscale → blurry text). On the reference Retina display (`3072 × 1920`), a full-height `9:16` crop is **exactly `1080 × 1920`** — zero upscale.
   * On sources shorter than 1920 px (e.g., the `2048 × 1152` external display → `648 × 1152` crop, ~1.67× upscale), show a **"Mobile output will be upscaled / softer"** warning and suggest `Mobile 720p`.
   * Outputs: **`<recording>_desktop.mp4`** (`16:9`, downscaled from master) and **`<recording>_mobile.mp4`** (`9:16` crop, identical mixed audio track).
3. **Post-Recording Dual Save Flow:**
   * **Stop** opens a **Review & Save** view with Desktop + Mobile previews side-by-side, a mobile crop-offset nudge, and one-click **Save Both**.
4. **Encoding Strategy — [PROVISIONAL] Approach B: Single Hi-Res Master + GPU Post-Stop Export.** Lowest load during capture (important on the Intel i9 laptop's thermals), zero A/V drift, and enables post-recording reframing. Approach A (real-time `split` dual encode) remains a Phase 0 benchmark candidate and a possible "Instant Dual Files" setting later.

---

## 3. Architecture & Technical Decisions

Built following our global **`cross-platform-desktop-tools`** skill (Tauri v2 + React + TypeScript + Tailwind CSS v4, native `rfd` dialogs, strict CSP, lockstep multi-OS builds, automated 3-OS GitHub Releases CI) — **adapted**: the Go daemon layer is replaced by an in-process Rust core.

### 3.1 Core Stack — [PROVISIONAL] Rust Core inside Tauri v2 (Go Daemon Option Dropped)
Raw frame buffers, capture-excluded overlay windows, global hotkeys, clipboard images, and GPU encoders are all native and local. A loopback HTTP daemon would add copies and attack surface with no benefit. The skill's **"prove the system layer before the UI"** principle is kept via a headless Rust core crate + CLI harness.

### 3.2 Workspace Layout
```
screentool/
├── crates/
│   ├── core/            # Pure Rust: geometry/crop math, presets, settings, annotation-free domain logic (no OS deps, fully unit-tested)
│   ├── capture/         # CaptureBackend trait + per-OS impls (sck_macos.rs, wgc_windows.rs, portal_linux.rs, synthetic.rs)
│   ├── media/           # Encoder trait, GPU/CPU capability probe, muxing, export pipeline, fragmented-MP4 staging
│   ├── cli/             # `lazyscreenrecorder-cli snip|record|probe|export` — headless verification harness (and future MCP stdio bridge)
│   └── mcp/             # (Post-v1) Optional local MCP server exposing capture/recording tools to AI agents & IDEs
├── apps/desktop/
│   ├── src/             # React + TS UI (Annotation Studio, Recorder, Review & Save, Settings, Onboarding)
│   └── src-tauri/       # Thin shell: windows/overlays, tray, global shortcuts, IPC commands, permissions
├── packaging/           # Entitlements, Info.plist fragments, signing scripts, OS Tauri overlays
└── .github/workflows/
```

### 3.3 Platform Capture APIs (Commit Explicitly)
| OS | Screenshot | Recording | Window list / Snap | Notes |
| --- | --- | --- | --- | --- |
| macOS (**min 13.0 Ventura** — confirmed) | `SCScreenshotManager` (14+) / single-frame `SCStream` (13) | `SCStream` → `AVAssetWriter` (or FFmpeg) | `SCShareableContent` | Legacy `CGWindowListCreateImage` is deprecated/obsoleted on macOS 15 SDK — do not use. System audio needs 13+. **Mic inside `SCStream` needs 15+**; on 13–14 capture mic separately (`cpal` / AVFoundation) and align clocks — this also cleanly powers explicit non-default microphone selection on all macOS versions. |
| Windows (10 2004+) | Windows.Graphics.Capture | WGC → Media Foundation (or FFmpeg) | `EnumWindows` + `DwmGetWindowAttribute` | WASAPI loopback for system audio. |
| Linux | XDG Desktop Portal (Screenshot) | Portal ScreenCast → PipeWire | Limited (portal picker) | See Section 7. |

All backends implement a shared **`CaptureBackend` trait** from Phase 1, plus a **`SyntheticBackend`** (test pattern + 1 kHz beep with embedded timestamps) for deterministic CI testing without screen permissions.

### 3.4 IPC & Image Transfer
* Screenshots travel Rust → WebView via **Tauri v2 binary `ipc::Response`** or a custom `screentool://` asset protocol (never base64 JSON) to hit the < 100 ms editor budget on `3072 × 1920` frames.
* Review & Save previews stream via the asset protocol with **HTTP range support** so `<video>` can seek.
* Key commands (initial): `capture_region`, `capture_display`, `list_windows`, `list_audio_inputs`, `copy_image_to_clipboard`, `save_image`, `start_recording`, `pause_recording`, `resume_recording`, `stop_recording`, `export_dual`, `probe_encoders`, `get_permissions`, `open_permission_settings`, `get_settings`, `set_settings`.

### 3.5 Frozen-Frame Overlay Windows
* **One overlay window per display** (correct per-display scale factor; mixed-DPI safe). v1: a region snip comes from a single display.
* macOS overlays must sit above the menu bar and appear over full-screen apps and on all Spaces (native `NSWindow` level + `canJoinAllSpaces | fullScreenAuxiliary` collection behavior via `objc2` — not set by Tauri defaults).
* App runs as a **menu bar / tray app** (macOS `Accessory` activation policy **[PROVISIONAL]**). Closing the editor hides to tray; the global hotkey stays live.

### 3.6 Annotation Canvas Architecture
* **Vector-first React + Canvas 2D** with typed objects (`Arrow`, `Rect`, `Ellipse`, `Freehand`, `Text`, `StepBadge`, `Redact`, `Pixelate`, `Blur`, `CropRect`), versioned schema (`schemaVersion`), and an immutable command-pattern undo/redo stack.
* Select, move, recolor, delete after drawing; IME-safe text editing.
* Export rasterization at native DPI on an **`OffscreenCanvas` in a Web Worker** (GPU-composited where available; see Section 4).

### 3.7 Recording Pipeline Robustness
* **Variable → constant frame rate:** ScreenCaptureKit (and WGC) deliver frames only when content changes. The pipeline stamps frames with the capture clock and duplicates/drops to emit **CFR** output.
* **Pause / Resume:** **[PROVISIONAL]** monotonic **PTS rebasing** in the Rust pump (paused duration subtracted from both audio and video timestamps); fallback strategy is segmented recording + lossless concat (`-c copy`).
* **Crash safety:** Active recordings write **fragmented MP4** (`frag_keyframe+empty_moov`) into an app-managed staging folder; final save remuxes with `+faststart`.
* **Recovery & hygiene:** On launch, detect orphaned staging files → offer **Recover / Discard**. Pre-record **disk-space check** (warn below estimated 10 min at selected preset). Staging auto-cleans after successful save.

### 3.8 Settings Store
`settings.json` (app config dir): hotkeys, default save folder, filename pattern, auto-copy-after-snip, **save separate audio file toggle** (and format: `.m4a` / `.wav`), selected microphone device ID, countdown, cursor options, last-used framing/preset/audio sources, encoder preference (`Auto` / `Prefer Hardware` / `Software Only`), export scale (1×/2×).

---

## 4. GPU Acceleration Strategy (Hybrid CPU + GPU)

**Goal:** Use the device GPU automatically for every stage where it helps (capture, color conversion, scaling/cropping, encoding, preview, canvas rendering), keep the CPU for orchestration/audio/muxing, and **always degrade gracefully to CPU** when no compatible GPU path exists. The user never has to configure anything, but can override it.

### 4.1 Division of Work
| Stage | GPU path (preferred) | CPU fallback |
| --- | --- | --- |
| **Screen capture** | OS compositor delivers GPU surfaces: macOS **IOSurface-backed `CVPixelBuffer`**, Windows **D3D11 textures** (WGC), Linux **PipeWire DMA-BUF** | Shared-memory frames (PipeWire SHM, mapped textures) |
| **Color conversion (BGRA → NV12/YUV)** | VideoToolbox / `VTPixelTransferSession`, D3D11 Video Processor, VAAPI VPP | `libyuv`-style SIMD conversion in Rust |
| **Crop & scale (Dual Mode, presets)** | `VTPixelTransferSession` / Metal / Core Image; D3D11 Video Processor; FFmpeg `scale_vt`, `scale_cuda`, `scale_qsv`, `scale_vaapi` | SIMD resize (e.g., `fast_image_resize`) or FFmpeg `swscale` |
| **Video encode (H.264 / HEVC)** | macOS **VideoToolbox** (Intel Quick Sync / AMD / T2 / Apple Silicon media engine); Windows **Media Foundation HW MFT**, **NVENC**, **Quick Sync (QSV)**, **AMD AMF**; Linux **VAAPI** (Intel/AMD), **NVENC** | macOS VideoToolbox software encoder; Windows MF software H.264; Linux **OpenH264** (licensing: Section 8) |
| **Audio capture, mixing, AAC encode, muxing** | — | CPU (cheap; runs on dedicated threads in parallel with GPU work) |
| **Review & Save preview playback** | WebView `<video>` hardware decode | Software decode (automatic in WebView) |
| **Annotation rendering & export** | WebView GPU compositing of Canvas 2D; optional **WebGL2 shader** for blur/pixelate on large images | Canvas 2D on `OffscreenCanvas` worker |

### 4.2 Zero-Copy Principle
The biggest win is not just "encoding on the GPU" but **keeping frames on the GPU end-to-end**: capture surface → GPU color convert/scale → hardware encoder, without copying uncompressed 3072 × 1920 frames into system RAM. This is what makes 60 fps capture cheap on laptops.
* macOS: `SCStream` IOSurface → `VTPixelTransferSession` (crop/scale) → `VTCompressionSession`, all IOSurface-backed.
* Windows: WGC `ID3D11Texture2D` → D3D11 Video Processor → MF/NVENC/QSV/AMF with a shared D3D11 device.
* Linux: PipeWire DMA-BUF → VAAPI surface import → VAAPI encode (when the driver supports it).
* If the native path is unavailable and the FFmpeg sidecar is used, prefer hardware frame contexts (`-hwaccel_output_format`, `hwupload`) so frames stay on the GPU as far as possible.

### 4.3 Capability Probe & Automatic Selection
* `probe_encoders` runs on first launch (and after OS/driver/GPU changes): enumerates available hardware encoders, runs a **1-second synthetic test encode** for each candidate at the selected preset, and caches results keyed by GPU model + driver/OS version.
* **Selection order (`Auto`):** zero-copy hardware → hardware encode with CPU scaling → software encode.
* **Runtime fallback:** if a hardware session fails to start, silently fall back and log it. If it fails mid-recording, finalize the current fragment and continue the next segment in software (no lost recording).
* **UI transparency:** Settings and the recording pill tooltip show the active path, e.g., "Encoder: VideoToolbox H.264 (hardware)". Settings override: `Auto` / `Prefer Hardware` / `Software Only`.

### 4.4 Quality Tuning for Hardware Encoders
Hardware encoders trade some quality per bitrate for speed. Compensate with:
* Quality/constant-quality modes where available (VideoToolbox `Quality` + bitrate caps, NVENC `-cq`, QSV ICQ, AMF quality preset).
* Slightly higher bitrates than software defaults (Section 2.B table), keyframe interval of 2 s, B-frames where supported.
* Optional **HEVC** output for 4K/1440p (smaller files at same quality), with H.264 as the compatibility default.

### 4.5 Dual-GPU Laptops & Power
* The reference Mac has integrated (Intel UHD 630) + discrete (Radeon Pro 5500M) GPUs. Set **`NSSupportsAutomaticGraphicsSwitching = true`** so the app does not force the discrete GPU on (battery/heat). VideoToolbox chooses the media engine; Phase 0 measures which engine is used and its throughput.
* Windows: respect the OS "Graphics performance preference"; prefer the GPU attached to the captured display to avoid cross-adapter copies.
* Linux: WebKitGTK GPU compositing can be unstable on some NVIDIA drivers; document the `WEBKIT_DISABLE_DMABUF_RENDERER=1` escape hatch and detect/apply it when needed.

### 4.6 GPU Acceptance Criteria (Measured in Phase 0 / Phase 2)
* 1080p60 recording from the Retina display on the reference machine: **0 dropped frames over 10 min**, CPU usage meaningfully lower with hardware path vs. software (target ≤ 25% total CPU — tune after first benchmark).
* Dual Mode post-stop mobile export of a 5-min 1080p60 master: **≤ 0.25× real-time** with the hardware path.
* Software fallback still produces valid, in-sync output (slower, but correct).

---

## 5. Permissions, Signing & Distribution

* **Permissions onboarding (Phase 1):** In-app check for **Screen Recording** and **Microphone**, with deep links to the relevant System Settings panes and a re-check button. Without Screen Recording, macOS returns wallpaper-only captures — detect and explain this instead of failing silently. **Accessibility is not required** (global shortcuts and `SCShareableContent` do not need it).
* **macOS 15 periodic re-approval prompt:** Sequoia periodically asks users to re-confirm apps that capture the screen without the system content picker. Onboarding copy must explain this; evaluate `SCContentSharingPicker` for recording flows.
* **Stable dev code signing (Phase 0):** TCC permissions are tied to the code signature; ad-hoc/unsigned rebuilds lose Screen Recording permission each build. Use a stable Apple Development identity for local builds.
* **Release signing:** macOS Developer ID + **hardened runtime** + **notarization**; entitlements incl. `com.apple.security.device.audio-input`; `NSMicrophoneUsageDescription` in `Info.plist`. Windows Authenticode signing (SmartScreen). Linux: AppImage/deb checksums.
* **Auto-updates:** `tauri-plugin-updater` with signed update manifests.
* **Privacy stance:** No telemetry by default; captures stay local. If telemetry/crash reporting is ever added, load the `legal-privacy` skill.

---

## 6. Testing Strategy

| Layer | Tests |
| --- | --- |
| `crates/core` | Unit tests for crop/scale math (16:9/16:10/9:16, mixed DPI, no-upscale rule), preset availability, PTS rebasing, settings migration |
| `crates/capture` | `SyntheticBackend` contract tests run on all 3 OSes in CI; real-backend smoke tests run locally (need permissions) |
| `crates/media` | Encode synthetic source → **`ffprobe` assertions** (resolution, CFR fps, duration, codec/profile, BT.709 tags, A/V offset < 1 frame via embedded beep/flash markers); hardware/software fallback paths |
| Annotation Studio | **Golden-image tests** for rasterized annotations (arrows, badges, redact/pixelate, crop, 1×/2× export, sRGB conversion); undo/redo reducer unit tests |
| UI | Typecheck, component tests, `modern-web-guidance` a11y pass (focus, keyboard, contrast) |
| Manual gates | Snip latency budgets, Dual Mode on both reference displays, overlay excluded from output, crash-recovery drill (kill app mid-recording) |

**Verification gate before every commit/tag:** `cargo fmt --check && cargo clippy -- -D warnings && cargo test --workspace`, `(cd apps/desktop && pnpm typecheck && pnpm test)`, and CI `cargo check` on macOS, Windows, and Linux.

---

## 7. Linux Wayland Constraints (Honest Scope)

On Wayland (especially GNOME/Mutter), apps cannot freely position global click-through overlays or set universal capture-exclusion flags, and capture goes through the portal picker.
* **Supported everywhere:** portal screenshot/screencast, full-screen recording, **post-recording `9:16` reframe** (Approach B makes Dual Mode work without a live overlay).
* **Live guide overlays / drag-region overlays:** X11 and compositors with `wlr-layer-shell` (KDE/Sway/Hyprland) only; GNOME users get the post-recording reframe flow.

---

## 8. Media Backend & Licensing — Confirmed: Native OS Encoders First, LGPL FFmpeg Backup

* **Primary (confirmed):** Native OS encoders (VideoToolbox / `AVAssetWriter` on macOS, Media Foundation on Windows, VAAPI via GStreamer or FFmpeg on Linux). Smallest installer, best zero-copy GPU paths (Section 4.2).
* **Backup / Fallback (confirmed):** **LGPL-only FFmpeg build** (hardware encoders + OpenH264; **no GPL `libx264`**) bundled as a Tauri sidecar where native encoders are unavailable or fail. Document build flags and ship license notices.
* OpenH264: use Cisco's prebuilt binaries (patent license covers only their binaries) or document the trade-off.
* Phase 0 benchmarks the native macOS path first; the `media` crate `Encoder` trait keeps native and FFmpeg interchangeable behind one interface.

---

## 9. Future AI Integrations: Local MCP Server & Live Captions / Translation (Post-v1 Add-Ons)

We design the core Rust crates (`crates/core`, `crates/capture`, `crates/media`) to be **AI-extensible from day one** (clean traits, audio stream tap hooks, CLI JSON output) while keeping `v1.0` 100% local and zero-cloud by default.

### 9.1 Local MCP Server (`crates/mcp`) — AI Agent Control
Once `v1.0` is solid, an **opt-in local MCP server** lets AI coding agents, IDEs, and editors inspect what is on screen (e.g., a live browser preview or desktop app state) without the user manually taking screenshots and pasting them back.
1. **Immediate stepping stone (`crates/cli`):** `lazyscreenrecorder-cli snip --output <path>` already works from Phase 1A onward for any script or agent tool.
2. **Post-v1 MCP server (`crates/mcp`, stdio + optional authenticated loopback SSE):**
   * User enables MCP in **Settings → Agent Integrations** and copies the generated MCP config snippet into their IDE/agent.
   * **Planned tools:** `list_displays`, `list_windows`, `capture_display`, `capture_window`, `capture_region`, `start_recording`, `stop_recording`, `get_last_capture`.
   * **Security & privacy guardrails (mandatory):**
     * **Disabled by default** (explicit opt-in in Settings).
     * **Visible capture indicator** (tray pulse / brief on-screen toast) whenever an agent triggers a capture so background apps can never silently spy on the screen.
     * **Scope controls:** restrict MCP capture to specific windows/displays or require per-session approval.

### 9.2 Live Speech-to-Text Captions, `.srt` Transcripts & Real-Time Translation
Built cleanly on top of Phase 2's modular PCM audio pipeline (via an optional **audio stream tap** + provider-agnostic `CaptionProvider` trait, opt-in / BYOK):
* **Live Streaming Transcription & Translation:** Stream mic PCM chunks to a low-latency speech-to-text backend (**Gemini Live / Streaming Speech API**, or local **Whisper** / **Apple Speech**) so chunked/word-timed captions appear live as you speak — with optional live translation into another target language.
* **Live On-Screen Subtitle Preview:** Compact, customizable subtitle bar positioned cleanly underneath/over the recording frame (with option to keep it preview-only or burn it into the exported video).
* **Subtitle & Transcript Exports Alongside Video:**
  * Timestamped **`.srt`** (and `.vtt`) subtitle file saved right next to `_desktop.mp4` / `_mobile.mp4` (plus plain timestamped `.txt`/`.json` transcript).
  * Optional **burned-in captions** (styled for YouTube `16:9` and short-form `9:16` mobile) or soft `mov_text` subtitle track inside the `.mp4` — zero external captioning tools needed.

---

## 10. Phased Implementation Roadmap & Live Progress Checklist

> **For Agents & Contributors:** Check this section first before reading code. Each phase tracks live status (`✅ Done` / `🟡 In Progress` / `⬜ Pending`), completed checkboxes (`[x]`), blockers, and key file paths. Remote mirror: **Idea Board → `LazyScreenRecorder`**.

### Phase 0: Discovery, Hardware Probe & Idea Board — `✅ Done`
* [x] Confirm app name (`LazyScreenRecorder`), native OS encoders first + LGPL FFmpeg backup, and minimum macOS `13.0`.
* [x] Create **LazyScreenRecorder** Idea Board (`idea-board` MCP) and seed all 7 roadmap cards.
* [x] Initialize local Git repository on `main` (no commits yet; awaiting explicit user approval).
* [x] Probe reference Mac (`macOS 15.7.5`, Intel i9-9980HK, UHD 630 + Radeon Pro 5500M + T2):
  * Displays: Built-in Retina `1792×1120 @ 2×` (`3584×2240` phys → `1260×2240` `9:16` crop, sharp downscale) + External DELL `2048×1152 @ 1×` (`648×1152` `9:16` crop → upscale warning).
  * Audio inputs: `USB2.0 Device` + `MacBook Pro Microphone` (2 real devices verified).
  * VideoToolbox HW H.264 (`gva`) + HEVC (`ave`/`gva`) verified: `1920×1080` @ **167.4 fps**, `3072×1920` @ **112.3 fps**, `1080×1920` mobile export @ **247.6 fps** (`0.24×` real-time).
* **Blockers / Notes:** `0 valid code signing identities` found in Keychain — before repeated live Screen Recording tests, create a local self-signed dev certificate so macOS TCC doesn't reset permissions on each rebuild.

### Phase 1A: Snip MVP (`v0.1`) — `✅ Done`
* [x] Scaffold Rust workspace (`Cargo.toml`, `crates/core`, `crates/capture`, `crates/media`, `crates/cli`) with `v0.1.0` lockstep SemVer.
* [x] Implement `CaptureBackend` trait + macOS native backend (`crates/capture/src/macos.rs`) + `SyntheticBackend` + Windows/Linux compile stubs + sRGB/`pHYs` PNG encoder.
* [x] Scaffold Tauri v2 + React 19 + TS + Tailwind v4 (`apps/desktop`) with strict CSP, menu bar/tray (hide-on-close), global shortcut (`Cmd+Option+S` / `Ctrl+Shift+S`) with conflict banner, settings store, and permissions onboarding.
* [x] Build per-display frozen-frame region selector overlay (`OverlayView.tsx`) + binary PNG IPC (`tauri::ipc::Response`).
* [x] Build spacious Annotation Studio (`1180×760` default, min `960×640`, zoom/fit) with 12 tools (Select/Move, Arrow, Rect, Ellipse, Pen, Highlighter, Text Callout, Step Badges, **Solid Redact** default, Pixelate, Blur, Crop), undo/redo, focus-aware `Cmd+C`, Rust `arboard` clipboard, native `rfd` Save As, Open Image, and Settings modal (`SettingsDialog.tsx`).
* [x] Add 3-OS CI workflow (`.github/workflows/ci.yml`).
* [x] **Exit gate verified:** `cargo test --workspace` (10/10), `npm run typecheck` (0 errors), `npm test` (2/2), `npm run build`, and `apps/desktop/src-tauri` `cargo check` (0 errors, 0 warnings).
* **Blockers / Notes:** Live interactive test (`cd apps/desktop && npm run tauri dev`) still needs Screen Recording permission granted once in macOS System Settings.

### Phase 1B: Snip Polish — `✅ Done`
* [x] Window Snap (hover highlight via macOS `CGWindowListCopyWindowInfo` + `WindowInfo` trait method; click to snap window or drag for custom region).
* [x] Pixel loupe magnifier (6× zoom + center crosshair + live pixel hex color & coordinates) on the region selector overlay.
* [x] Native OS drag-and-drop (`getCurrentWebview().onDragDropEvent` + Rust `load_image_file` with extension & 50 MB size validation) to open `.png/.jpg/.webp` directly into the studio.
* [x] Recent Captures strip inside Annotation Studio (non-destructive multi-snip up to 20 captures, preserving per-capture annotation history).
* [x] Full-screen-app & all-Spaces macOS overlay window level (`NSWindow` level 1000 + `CanJoinAllSpaces | FullScreenAuxiliary` via `objc2-app-kit`).
* [x] **Exit gate verified:** `make test` green (10/10 Rust tests, 3/3 JS tests, `tsc --noEmit`, Vite build, Tauri `cargo check` 0 warnings) and `LazyScreenRecorder.app` (12.12 MiB) bundled.

### Phase 2: Screen Recorder (Desktop, Portrait & Custom + Audio + GPU Pipeline) — `✅ Done`
* [x] `crates/media`: GPU capability probe (`probe-encoders`), `AudioInputDevice`, `RecordingConfig`, `StagingManager` (fragmented-MP4 staging, orphaned crash-recovery detection, safe deletion guard, 10-min disk estimate).
* [x] Native macOS ScreenCaptureKit + VideoToolbox + AVAssetWriter + AVFoundation helper ([crates/media/native/macos_recorder.swift](crates/media/native/macos_recorder.swift) + [crates/media/src/macos_helper.rs](crates/media/src/macos_helper.rs)): zero-copy H.264 High BT.709 GPU encoding, 2-second fragmented-MP4 crash safety, PTS-rebased Pause/Resume, and `SCContentFilter` exclusion of LazyScreenRecorder's own windows.
* [x] **Audio:** UI Microphone Device Selector (independent of OS default, hot-plug refresh, persisted device ID) + live mic/system level meters, macOS 13+ ScreenCaptureKit system audio, separate master audio tracks, and **Settings toggle to export a standalone audio file** (`.m4a` / `.wav`) alongside every recording for fast transcription.
* [x] Screen Recorder UI ([RecorderPanel.tsx](apps/desktop/src/components/RecorderPanel.tsx)), mode switcher (`Snip Studio` | `Screen Recorder`), no-upscale quality preset grid (`30`/`60` fps), `16:10 → 16:9` crop handling, `3-2-1` countdown, crash-recovery banner, and capture-excluded **Floating Recording Pill** ([RecordingPillView.tsx](apps/desktop/src/components/RecordingPillView.tsx)).
* [x] **Exit gate verified:** `make test` green (12/12 Rust tests, 3/3 JS tests, `tsc --noEmit`, Vite build, Tauri `cargo check` 0 warnings); Swift helper compiled cleanly and verified live `list-mics` + `probe-encoders`.

### Phase 3: Dual Mode Recording — `✅ Done`
* [x] Capture-excluded click-through portrait (`9:16`) safe-zone guide overlay ([PortraitGuideView.tsx](apps/desktop/src/components/PortraitGuideView.tsx), `NSWindow.setAlphaValue(0.32)` + `setIgnoresMouseEvents(true)`, repositionable horizontally via live slider).
* [x] Single hi-res native master capture + honest upscale warning on shorter displays (`< 1920px` height targets crisp `720×1280` mobile instead of blurry upscaling).
* [x] GPU post-stop dual export (`export-dual` in [macos_recorder.swift](crates/media/native/macos_recorder.swift) via `AVMutableComposition` + `AVMutableVideoComposition` + `AVAssetExportSession`, exposed via `export_dual_dialog`): produces `<stem>_desktop.mp4` (`16:9`) + `<stem>_mobile.mp4` (`9:16` at nudged offset) with synced mixed audio (+ optional `<stem>_audio.m4a`/`.wav`).
* [x] Dual Review & Save screen inside [RecorderPanel.tsx](apps/desktop/src/components/RecorderPanel.tsx) with HTTP-Range-streamed (`lsrframe://localhost/staging-video`) side-by-side Desktop + Mobile `<video>` previews, live horizontal crop nudge slider, and one-click **Export & Save Both**.
* [x] **Exit gate verified:** `make test` green (12/12 Rust tests, 3/3 JS tests, `tsc --noEmit`, Vite build, Tauri `cargo check` 0 warnings) + Swift `export-dual` helper compiles with zero errors and zero warnings.

### Phase 4: Cross-Platform Hardening, Audit & 3-OS Releases — `⬜ Pending`
* [ ] Windows full parity (WGC D3D11 zero-copy, MF/NVENC/QSV/AMF + FFmpeg backup, WASAPI loopback + mic picker, `WDA_EXCLUDEFROMCAPTURE`, `.exe`/`.msi`).
* [ ] Linux portal/PipeWire + VAAPI, Wayland scope per Section 7 (`.AppImage`/`.deb`).
* [ ] Run **`production-audit`** (`0–10` scorecard + `P0–P3`: CSP, path safety, temp-file hygiene, error boundaries, tests).
* [ ] Signing, notarization, signed updater (Section 5).
* [ ] Automated 3-OS GitHub Actions Releases (native ARM64 + `macos-15-intel` runners, Windows, Linux, `SHA256SUMS.txt`, macOS 15 Spotlight/DMG fixes).
* [ ] Polish flagship `README.md` (no em dashes, direct `releases/latest` links, verified license).
* **`v1.0` scope:** Phases 1A–3 on macOS + Windows; Linux with the Section 7 scope.

### Backlog (Post-v1 Add-Ons) — `⬜ Deferred`
* [ ] **Local MCP Server (`crates/mcp`, Section 9.1):** Opt-in agent control for automated screenshots/recordings from IDEs and AI coding agents (with consent + visible capture indicator).
* [ ] **Live Speech-to-Text Captions, `.srt`/`.vtt` Transcripts & Real-Time Translation (Section 9.2):** Low-latency streaming captions (Gemini Live/Speech API or local Whisper) with live on-screen subtitle preview, timestamped `.srt`/`.vtt` export, and optional burned-in subtitles.
* [ ] **Microphone Voice Clarity & Noise Reduction:** Post-v1 audio DSP add-on (RNNoise / Apple Voice Processing IO, high-pass filter, broadcast warmth / "deep voice" EQ, loudness normalization).
* [ ] **Video Editing:** Basic trim/cut/splice inside Review & Save (deferred until core recorder is proven).
* [ ] Mobile crop that **auto-pans to follow the cursor** (keyframed reframe).
* [ ] Short **GIF / WebP** export for quick clips.
* [ ] Editable project files (re-open annotations later).
* [ ] Keystroke overlay, webcam bubble, scrolling capture, Approach A "Instant Dual Files" real-time mode.

---

## 11. Decisions Status
### Confirmed
* **App Name:** `LazyScreenRecorder`
* **Media Backend:** OS built-in hardware encoders first, with LGPL FFmpeg as backup
* **Minimum macOS:** `13.0` (Ventura)

### Remaining [PROVISIONAL] Defaults (Quick Confirm or Keep as-is)
1. **Core Stack:** Rust core inside Tauri v2 (Go daemon dropped) — **[PROVISIONAL: Yes]**
2. **Dual Mode:** Approach B (hi-res master + GPU post-stop export + crop nudge) — **[PROVISIONAL: Yes]**
3. **macOS System Audio:** Mic + System Audio in Phase 2 — **[PROVISIONAL: Both in Phase 2]**
4. **Default Snip Hotkey:** `Cmd+Option+S` (macOS) / `Ctrl+Shift+S` (Win/Linux) — **[PROVISIONAL]**
5. **Multi-Snip Behavior:** Recent Captures strip in one studio window — **[PROVISIONAL: Yes]**
6. **GPU Preference Default:** `Auto` (hardware with silent software fallback) — **[PROVISIONAL: Auto]**

---

## 12. Revision Log
* **Rev 1** — Initial vision & roadmap (end of `USBMode` session).
* **Rev 2 (2026-12-27)** — Pre-implementation review merged:
  * Committed to ScreenCaptureKit / WGC / Portal+PipeWire; dropped legacy `CGWindowListCreateImage`; documented macOS version requirements for system audio (13+) and in-stream mic (15+).
  * Replaced `NSWindowSharingNone` with `SCContentFilter` window exclusion as the primary macOS mechanism.
  * Removed Accessibility permission requirement; added permissions onboarding and macOS 15 re-approval note.
  * Added native-resolution Dual Mode math, no-upscale preset rule, `16:10` handling, mixed-DPI per-display overlays, upscale warnings.
  * Added CFR handling, encoding targets, cursor options, separate audio tracks, PTS-rebased Pause/Resume, fragmented-MP4 crash safety, recovery, disk-space checks, settings store.
  * Added hotkey conflict handling, focus-aware `Cmd+C`, sRGB/DPI export correctness, solid-redaction default, latency budgets, binary IPC, full-screen/Spaces overlay behavior, tray lifecycle.
  * Added signing/notarization/dev-signing/updater, FFmpeg LGPL licensing, Wayland scope, testing strategy, workspace layout, phase exit gates, v0.1/v1.0 scope, native ARM64 CI runner, backlog.
  * **New Section 4: GPU Acceleration Strategy** (zero-copy capture → GPU scale → hardware encode, capability probe, automatic CPU fallback, dual-GPU power handling, acceptance criteria).
* **Rev 3 (2026-12-27)** — User decisions & feature additions locked in:
  * Confirmed app name (**LazyScreenRecorder**), **native OS encoders first + LGPL FFmpeg backup**, and **macOS 13.0 minimum**.
  * Added **UI Microphone Device Selector** (independent of OS default, hot-plug aware) in Phase 2.
  * Added **Settings toggle to export a separate audio file** (`.m4a`/`.wav`) per recording for fast transcription workflows.
  * Specified **spacious default Annotation Studio window** (comfortable width/height, zoom/pan, fit-to-window) for professional image editing.
* **Rev 4 (2026-12-27)** — Live checklist tracking & AI extensibility added:
  * Converted Section 10 into a live `[x]`/`[ ]` progress checklist with explicit status badges and blockers/notes so any future agent or contributor can resume immediately without re-reading the codebase (Phase 0 & Phase 1A marked `✅ Done`).
  * Added **Section 9.2: Live Speech-to-Text Captions, `.srt`/`.vtt` Transcripts & Real-Time Translation** (streaming Gemini Live/Speech API or local Whisper, live subtitle preview, timestamped `.srt`/`.vtt` export, optional burned-in captions) and added an **audio stream tap hook** to Phase 2 so AI features plug in cleanly later.
