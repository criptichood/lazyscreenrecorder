# Contributing to LazyScreenRecorder

Thanks for considering a contribution. LazyScreenRecorder is a local-first desktop screenshot and screen recording studio built with Rust, Tauri v2, React 19, and TypeScript.

## Before you start

Read these first:

- [README.md](README.md) for setup, platform support, and known limitations.
- [AGENTS.md](AGENTS.md) for repository commands, architecture, and conventions.
- [docs/MCP_PLAN.md](docs/MCP_PLAN.md) before changing MCP behavior.
- The [LazyScreenRecorder UIUX skill](https://github.com/criptichood/Skills/tree/main/lazyscreenrecorder_uiux) before changing shared UI, themes, settings, or dropdowns.

## Report a bug or request a feature

Open an issue at [github.com/criptichood/lazyscreenrecorder/issues](https://github.com/criptichood/lazyscreenrecorder/issues).

For bug reports, include:

- Operating system and version.
- LazyScreenRecorder version.
- Steps to reproduce.
- Expected and actual behavior.
- Relevant details from `recorder_last.log` if recording failed.
- A screenshot or short recording when it helps explain a UI issue.

Do not include MCP tokens, API keys, private screen contents, or other secrets in issues, screenshots, logs, or pull requests.

For security vulnerabilities, email [hello@criptichood.com](mailto:hello@criptichood.com) instead of opening a public issue.

## Development setup

Requirements:

- Node.js 24 or newer.
- Rust stable toolchain.
- macOS: Xcode Command Line Tools with `swiftc` for the native capture and recording helpers.
- Linux: packages listed in the README Build from Source section.
- Windows: Rust MSVC toolchain and WebView2.
- Packaged Windows and Linux releases include bundled FFmpeg. Building or running from source for Windows/Linux recording and export requires FFmpeg with `libx264` or `LSR_FFMPEG` pointing to a compatible binary. Release CI stages the pinned build with `scripts/stage-ffmpeg.sh`.

Install frontend dependencies:

```bash
cd apps/desktop && npm install && cd ../..
```

Run the full local test gate:

```bash
make test
```

Build and launch the macOS desktop app:

```bash
make open-app
```

Headless CLI checks that do not require capture permissions:

```bash
cargo run -p lsr-cli -- --synthetic snip --output capture.png
```

## Project structure

- `crates/core` - geometry, presets, settings persistence, filename safety, macOS code-sign checks.
- `crates/capture` - macOS ScreenCaptureKit backend, Windows/Linux XCap backend, synthetic backend.
- `crates/media` - staging, macOS helper IPC, desktop audio/recording/export, FFmpeg encoding, motion data.
- `crates/services` - shared capture and recording orchestration.
- `crates/mcp` - local MCP server, `lsr-mcp` stdio bridge, token store, peer verification, audit.
- `crates/cli` - headless capture CLI.
- `apps/desktop/src` - React UI, appearance tokens, settings view, library, recorder, and overlays.
- `apps/desktop/src-tauri` - Tauri app wiring, commands, tray, shortcuts, custom protocol, and window management.

## Coding guidelines

- Keep changes focused. Avoid unrelated refactors or formatting churn in the same pull request.
- Do not add code comments unless they are necessary to explain non-obvious behavior. Preserve existing comments and docstrings.
- TypeScript is strict with `noUnusedLocals` and `noUnusedParameters`.
- Rust code must pass `cargo fmt --check` and keep platform-specific code behind the correct `cfg` gates.
- Never weaken staging path validation. Recording, export, and discard commands must stay restricted to `StagingManager::default_dir()`.
- Preserve existing keyboard shortcuts, window labels, Tauri command names, MCP security boundaries, and settings compatibility defaults.
- UI changes must follow the shared theme and accent tokens, support dark and light modes, keep neutral toasts, avoid green success banners, and avoid em dashes in UI copy and documentation.
- Dropdowns use the shared `CustomSelect` portal. Do not add raw native selects to the workspace.
- MCP starts off every launch. Do not persist enabled state, expose tokens, or broaden scopes implicitly.
- Add or update tests for logic changes. Frontend tests live in `apps/desktop/tests` and run with Node's test runner.
- Do not commit `Cargo.lock`, `dist/`, local builds, `.DS_Store`, tokens, or generated capture files.

## Testing and pull requests

Before opening a pull request:

```bash
cargo fmt --check
make test
```

For desktop UI or shell changes, also build and launch the app:

```bash
make open-app
```

On Windows or Linux, verify `cd apps/desktop/src-tauri && cargo check` and run the frontend checks from `apps/desktop`.

A good pull request:

- Explains the problem and the change.
- Lists the operating systems tested.
- Includes screenshots for visible UI changes in both dark and light themes when relevant.
- Calls out any known limitation or follow-up.
- Updates README or docs when behavior, setup, or limitations change.

Use Conventional Commit style messages that describe the actual change, such as:

```text
feat(library): add master playback control for previews
fix(ui): preserve settings drafts and add dropdown keyboard navigation
feat(media): honor desktop FFmpeg encoder preference
docs: align platform, MCP, and audit guidance
```

## Version and release notes

Do not bump the application version in feature pull requests. Maintainers update the synchronized version files during release preparation:

- `Cargo.toml`
- `apps/desktop/package.json`
- `apps/desktop/package-lock.json`
- `apps/desktop/src-tauri/Cargo.toml`
- `apps/desktop/src-tauri/tauri.conf.json`

## License and notices

By contributing, you agree that your contribution is licensed under the repository's MIT License. If you add or update a third-party dependency, utility, binary, or asset, update the relevant license and notice documentation and confirm it is compatible with the project.

## Contact

- Email: [hello@criptichood.com](mailto:hello@criptichood.com)
- Telegram: [@criptichood](https://t.me/criptichood)
- Issues: [GitHub Issues](https://github.com/criptichood/lazyscreenrecorder/issues)
