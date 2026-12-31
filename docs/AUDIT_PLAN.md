# LazyScreenRecorder - Production Readiness Audit (`docs/AUDIT_PLAN.md`)

> Historical snapshot from 2026-12-27. Test counts, version labels (`v0.1.0`), and file sizes reflect the audit date, not the current release (`v0.5.0`). The only open follow-up is `MOD-01`, the large-file split delegated for separate handling. Current product state and known limitations live in `README.md`; MCP behavior lives in `docs/MCP_PLAN.md`.

**Date:** 2026-12-27  
**Scope:** Full-stack Rust workspace (`crates/*`), Tauri v2 desktop shell (`apps/desktop/src-tauri`), React 19 / TypeScript UI (`apps/desktop/src`), native macOS Swift helper (`crates/media/native/macos_recorder.swift`), and 3-OS release packaging.

---

## 1. Baseline Scan Summary (`scan-baseline.mjs`)
* Source files scanned: `14` TypeScript/JS modules (`0` explicit `any`, `0` SQL `select('*')`, `1` root `<ErrorBoundary>`).
* Automated tests: `12` Rust workspace tests (`lsr-core`, `lsr-capture`, `lsr-media`) + `3` Node zero-dep frontend tests (`apps/desktop/tests/annotation.test.mjs`).
* Build & static checks: `tsc --noEmit` (0 errors), Vite production bundle, `cargo check` (0 errors, 0 warnings), `swiftc -O` (0 errors, 0 warnings).

---

## 2. Findings & Prioritized Remediation (`P0`–`P3`)

| ID | Priority | Category | Location | Finding | Remediation | Status |
| --- | --- | --- | --- | --- | --- | --- |
| `SEC-01` | **P0** | Security / Path Safety | `apps/desktop/src-tauri/src/lib.rs` (`save_recording_dialog`, `export_dual_dialog`) | WebView-supplied `video_path` / `master_path` / `separate_audio_path` were copied directly without verifying they reside inside the staging directory. | Added `verify_staged_file()` canonicalizing paths and rejecting anything outside `StagingManager::default_dir()`. | ✅ Fixed |
| `PERF-01` | **P1** | Memory / Resource | `apps/desktop/src-tauri/src/lib.rs` (`lsrframe://localhost/staging-video`) | `std::fs::read(&vpath)` loaded the entire `.mp4` into RAM on every HTTP Range request during video scrubbing. | Replaced with `File::open` + `SeekFrom::Start` + `Read::take` capped at `4 MiB` per range chunk. | ✅ Fixed |
| `REL-01` | **P1** | Process Lifecycle | `apps/desktop/src-tauri/src/lib.rs` (`run()`) | Quitting the app mid-recording did not send `{"cmd":"stop"}` to the active macOS recorder helper, risking an orphaned process. | Hooked `tauri::RunEvent::Exit` to cleanly stop any active recording and finalize staged MP4 fragments. | ✅ Fixed |
| `PLAT-01` | **P2** | macOS / Windows Parity | `apps/desktop/src-tauri/Info.plist`, `lib.rs`, `tauri.conf.json` | Missing `NSMicrophoneUsageDescription`, `NSSupportsAutomaticGraphicsSwitching`, Windows `WDA_EXCLUDEFROMCAPTURE`, and multi-size `icon.ico`. | Added `Info.plist`, Windows `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`, and generated `icons/icon.ico`. | ✅ Fixed |
| `UX-01` | **P2** | Fault Isolation | `apps/desktop/src/components/AnnotationStudio.tsx` | `<RecorderPanel>` shared only the root `<ErrorBoundary>`. | Wrapped `<RecorderPanel>` in an isolated `<ErrorBoundary>` so recorder faults cannot break Snip Studio. | ✅ Fixed |
| `MOD-01` | **P3** | Modularity (Non-blocking) | `apps/desktop/src/components/AnnotationStudio.tsx`, `src-tauri/src/lib.rs` | Both files exceed 500 lines as features accumulated across Phases 1A–3. | Split the large frontend component and Rust command shell into cohesive modules without changing behavior. | ⬜ Open follow-up |

---

## 3. Before / After Production Readiness Scorecard (`0–10`)

| Dimension | Pre-Audit | Post-Remediation | Notes |
| --- | --- | --- | --- |
| **Security & Path/CSP Hygiene** | 6.5 | **9.0** | Strict CSP (`default-src 'self'`), staging-sandboxed file reads, extension & 50 MB drop limits, no `macOSPrivateApi`. |
| **Media & GPU Performance** | 7.0 | **9.0** | Zero-copy ScreenCaptureKit → VideoToolbox H.264 HW, bounded `4 MiB` Range streaming, `NSSupportsAutomaticGraphicsSwitching`. |
| **Reliability & Crash Safety** | 7.5 | **9.0** | 2s fragmented-MP4 staging, crash-recovery banner, `RunEvent::Exit` clean stop, isolated `<ErrorBoundary>`. |
| **Architecture & Type Safety** | 8.5 | **9.0** | Pure Rust `core`/`capture`/`media`/`cli` split, `0` TS `any`, unified `v0.1.0` SemVer. |
| **Cross-Platform Packaging & CI** | 6.5 | **8.5** | 3-OS GitHub Releases workflow, `icon.ico`, `WDA_EXCLUDEFROMCAPTURE`, macOS 15 Spotlight/DMG retry fixes. |
| **Test Coverage** | 7.5 | **8.5** | 12 Rust tests + 3 Node tests + Swift compile gate + 3-OS CI matrix. |
| **Overall** | **7.3 / 10** | **8.8 / 10** | Ready for tagged `v0.1.0` public preview release. |
