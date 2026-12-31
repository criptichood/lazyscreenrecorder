# AGENTS.md - LazyScreenRecorder

Tauri v2 desktop app (React 19 + TypeScript + Tailwind v4 in `apps/desktop`) over a Rust workspace (`crates/*`) plus native macOS Swift helpers. macOS uses ScreenCaptureKit, VideoToolbox, and the Swift recorder/capture helpers. Windows and Linux use the XCap capture backend, CPAL audio, and FFmpeg H.264/AAC. Optional local MCP control uses the bundled `lsr-mcp` stdio bridge and local IPC only.

## Commands

```bash
# First-time frontend deps (Node 24+ required)
cd apps/desktop && npm install && cd ../..

# Full gate: Rust workspace tests, TS typecheck, Node tests, Vite build, Tauri cargo check
make test

# Single Rust crate/test
cargo test -p lsr-core
cargo test -p lsr-media <test_name>

# Frontend only (from apps/desktop)
npm run typecheck
npm test
node --test --test-name-pattern="normalizeRect" tests/annotation.test.mjs

# Desktop shell only (excluded from root Cargo workspace)
cd apps/desktop/src-tauri && cargo check

# Run desktop app / build local macOS .app bundle (compiles + bundles Swift helpers)
make dev
make build-app
make open-app

# Headless CLI (use --synthetic for permission-free runs)
cargo run -p lsr-cli -- probe
cargo run -p lsr-cli -- --synthetic snip --output capture.png
```

- `make test` does **not** compile the Swift helpers. After editing `crates/media/native/macos_recorder.swift` or `crates/capture/native/macos_capture.swift`, verify with `make build-app`.
- **Keep the running app current:** after any change that affects the desktop app (Swift helper, Rust shell, frontend), rebuild and restart it with `make open-app` so the user immediately sees the updated build instead of a stale older instance. `open-app` builds the `.app` + bundled helpers and kills/relaunches any running instance.
- The Swift helpers are embedded via `include_str!` in `crates/media/src/macos_helper.rs` and `crates/capture/src/macos_window.rs`. At runtime `ensure_helper_binary()` uses and code-signature-verifies the bundled `lsr-macos-recorder` / `lsr-macos-capture` next to the app executable; release builds fail if missing or invalid. Debug builds may fall back to compiling/caching helpers under `~/Library/Caches/LazyScreenRecorder/bin/` keyed by `v{APP_VERSION}_{SWIFT_SOURCE.len()}` (delete that directory if a same-length Swift edit hits a stale cache). Packaged helpers and `lsr-mcp` are signed with hardened runtime and verified by `scripts/sign-macos-app.sh`. MCP control lives in `crates/mcp` (`lsr-mcp` bridge), `crates/services`, and `apps/desktop/src-tauri/src/mcp_control.rs`.

## Architecture & Wiring

- `crates/core` - UI-agnostic models: geometry/crop math, presets, settings persistence (`settings.json`), filename sanitization, macOS code-sign checks.
- `crates/capture` - `CaptureBackend` trait; macOS ScreenCaptureKit implementation and Swift helper, XCap backend for Windows/Linux, plus synthetic backend for CI/CLI.
- `crates/media` - staging manager (cache `LazyScreenRecorder/staging`), crash-recovery scan, macOS helper IPC, desktop Capture/audio/FFmpeg recording and export modules, dual export. Windows/Linux lookup order for FFmpeg is `LSR_FFMPEG`, bundled `lsr-ffmpeg`, sibling `ffmpeg`, then `PATH`; CI stages the pinned GPL build with `scripts/stage-ffmpeg.sh` and includes license files in `apps/desktop/src-tauri/resources/licenses/`.
- `crates/services` - shared capture/recording service orchestration and service status used by Tauri commands and MCP.
- `crates/mcp` - `lsr-mcp` stdio bridge, local control server (Unix socket on macOS/Linux, current-user named pipe on Windows), token store/verification, scopes, peer verification, audit, protocol schemas.
- `crates/cli` - `lsr-cli` probe/snip harness.
- `apps/desktop/src-tauri/src` - Tauri app wiring, commands, tray/global shortcuts, multi-window creation, `lsrframe://` custom protocol (capture PNGs + ranged staging-video preview), settings state, MCP desktop control, and `RunEvent::Exit` cleanup. Add new commands to `tauri::generate_handler!`.
- `apps/desktop/src-tauri` is **excluded** from the root workspace (`Cargo.toml`); check it separately.
- Frontend multi-window routing is query-string based in `src/App.tsx` (`?mode=overlay|pill|guide|countdown|region-picker|player|quick-menu`; no mode = main Annotation Studio). Overlay windows are built in the Rust shell with matching labels.
- **Any new Tauri window label must be added to `apps/desktop/src-tauri/capabilities/default.json`**, and any new asset/stream scheme must fit the strict CSP in `tauri.conf.json` (`lsrframe:` is whitelisted).
- Settings is a workspace view inside the shared app shell (`AppSidebar`, `SettingsView`, `AppearanceSettings`), not a separate dialog. Appearance supports dark, light, and system themes plus seven accent colors through CSS tokens in `index.css` and `appearance.ts`. Dropdowns use the shared `CustomSelect` portal.

## Conventions & Gotchas

- Frontend tests run directly on `src/annotationReducer.ts` using Node 24 native TypeScript stripping; only pure logic in that module is unit-tested (no React/DOM test harness). Keep it dependency-free and importable with `.ts` extension.
- Recording/export commands only accept files inside `StagingManager::default_dir()` (`verify_staged_file` canonicalizes and rejects paths elsewhere); preserve this when adding file-taking commands.
- Keep platform-specific Rust code behind the correct `#[cfg(...)]` gate. CI compiles/tests the workspace on macOS, Ubuntu, and Windows and builds the Tauri app on all three.
- Version is duplicated in `Cargo.toml` (`workspace.package`), `apps/desktop/package.json`, `apps/desktop/package-lock.json` root/package entries, `apps/desktop/src-tauri/Cargo.toml`, and `apps/desktop/src-tauri/tauri.conf.json`; update them together. Tag pushes matching `v*` trigger the release workflow (`.github/workflows/build.yml`).
- TypeScript is strict with `noUnusedLocals`/`noUnusedParameters`; no linter/formatter is configured.
- Do not add code comments unless explicitly requested. Preserve existing comments and docstrings.
- Follow the UI/UX rules: semantic theme and accent tokens, no hardcoded light-mode surfaces, neutral toasts, no green success banners, no em dashes in UI copy/docs/comments.
- `.gitignore` ignores `Cargo.lock`, `dist/`, and generated `apps/desktop/src-tauri/binaries/`; do not rely on repo prose for current behavior. `README.md` is the current product overview and known limitations. `docs/MCP_PLAN.md` is the MCP implementation/security contract and current status. `docs/AUDIT_PLAN.md` is a historical audit snapshot, not a current scorecard. `THIRD-PARTY-NOTICES.md` and `apps/desktop/src-tauri/resources/licenses/` track bundled FFmpeg licensing. Trust config and code over old prose.
