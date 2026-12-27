# AGENTS.md - LazyScreenRecorder

Tauri v2 desktop app (React 19 + TypeScript + Tailwind v4 in `apps/desktop`) over a Rust workspace (`crates/*`) plus a native macOS Swift helper. Full snip/record/dual-export features are macOS-only; Windows/Linux capture backends are stubs.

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

# Run desktop app / build local macOS .app bundle (compiles + bundles Swift helper)
make dev
make build-app
make open-app

# Headless CLI (use --synthetic for permission-free runs)
cargo run -p lsr-cli -- probe
cargo run -p lsr-cli -- --synthetic snip --output capture.png
```

- `make test` does **not** compile the Swift helper. After editing `crates/media/native/macos_recorder.swift`, verify with the `swiftc` invocation in `Makefile` (`build-app`).
- **Keep the running app current:** after any change that affects the desktop app (Swift helper, Rust shell, frontend), rebuild and restart it with `make open-app` so the user immediately sees the updated build instead of the stale older instance. `open-app` builds the `.app` + bundled Swift helper and kills/relaunches any running instance.
- The Swift helpers are embedded via `include_str!` in `crates/media/src/macos_helper.rs` and `crates/capture/src/macos_window.rs`. At runtime `ensure_helper_binary()` uses and code-signature-verifies the bundled `lsr-macos-recorder` / `lsr-macos-capture` next to the app executable; release builds fail if missing or invalid. Debug builds may fall back to compiling/caching helpers under `~/Library/Caches/LazyScreenRecorder/bin/` keyed by `v{APP_VERSION}_{SWIFT_SOURCE.len()}` (delete that directory if a same-length Swift edit hits a stale cache). Packaged helpers and `lsr-mcp` are signed with hardened runtime and verified by `scripts/sign-macos-app.sh`. MCP control lives in `crates/mcp` (`lsr-mcp` bridge), `crates/services`, and `apps/desktop/src-tauri/src/mcp_control.rs`.

## Architecture & Wiring

- `crates/core` - UI-agnostic models: geometry/crop math, presets, settings persistence (`settings.json`), filename sanitization.
- `crates/capture` - `CaptureBackend` trait; macOS implementation is real, `windows.rs`/`linux.rs` return "not yet implemented" errors, plus `synthetic` backend for CI/CLI.
- `crates/media` - staging manager (cache `LazyScreenRecorder/staging`), crash-recovery scan, macOS helper IPC, dual export. macOS helper commands include `list-mics`, `probe-encoders`, `monitor-mic`, `record`, `export-dual`.
- `crates/cli` - `lsr-cli` probe/snip harness.
- `apps/desktop/src-tauri/src/lib.rs` - all Tauri commands, tray/global shortcut, multi-window creation, `lsrframe://` custom protocol (capture PNGs + ranged staging-video preview), and `RunEvent::Exit` cleanup. Add new commands to `tauri::generate_handler!`.
- `apps/desktop/src-tauri` is **excluded** from the root workspace (`Cargo.toml`); check it separately.
- Frontend multi-window routing is query-string based in `src/App.tsx` (`?mode=overlay|pill|guide|countdown|region-picker`; no mode = main Annotation Studio). Overlay windows are built in `lib.rs` with matching labels.
- **Any new Tauri window label must be added to `apps/desktop/src-tauri/capabilities/default.json`**, and any new asset/stream scheme must fit the strict CSP in `tauri.conf.json` (`lsrframe:` is whitelisted).

## Conventions & Gotchas

- Frontend tests run directly on `src/annotationReducer.ts` using Node 24 native TypeScript stripping; only pure logic in that module is unit-tested (no React/DOM test harness). Keep it dependency-free and importable with `.ts` extension.
- Recording/export commands only accept files inside `StagingManager::default_dir()` (`verify_staged_file` canonicalizes and rejects paths elsewhere); preserve this when adding file-taking commands.
- Keep macOS-only Rust code behind `#[cfg(target_os = "macos")]` - CI compiles/tests the workspace on macOS, Ubuntu, and Windows and builds the Tauri app on all three.
- Version is duplicated in `Cargo.toml` (`workspace.package`), `apps/desktop/package.json`, `apps/desktop/src-tauri/Cargo.toml`, and `apps/desktop/src-tauri/tauri.conf.json`; bump all four together. Tag pushes matching `v*` trigger the release workflow (`.github/workflows/build.yml`).
- TypeScript is strict with `noUnusedLocals`/`noUnusedParameters`; no linter/formatter is configured.
- `.gitignore` ignores `Cargo.lock` and `dist/`; do not rely on repo prose for current behavior. `IMPLEMENTATION_PLAN.md` and `docs/AUDIT_PLAN.md` are historical/stale (version, CSP, `macOSPrivateApi` claims); trust config and code. `README.md` is the high-level product overview.
