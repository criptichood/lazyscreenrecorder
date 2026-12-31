# LazyScreenRecorder MCP Plan

Status: **Local MCP is implemented on macOS, Linux, and Windows.** The security/protocol core, local control server, and bundled `lsr-mcp` stdio bridge live in `crates/mcp`; capture and recording services live in `crates/capture`, `crates/media`, and `crates/services`; and the Settings MCP page, first-use approval dialog, token modal, audit viewer, tray status/actions, and agent recording indicators are implemented in the desktop shell. MCP uses a local Unix socket on macOS/Linux and a current-user-only named pipe on Windows. Ad-hoc signed macOS builds still fail closed on peer verification.

This document is the implementation and security contract for **opt-in local MCP control** in LazyScreenRecorder, plus the boundary for later MCP-related features. `README.md` is the current setup and limitations guide; the phase snapshots in sections 12 through 17 are historical notes from the Phase 1 rollout and may describe work that was unshipped at that time. Current behavior is defined by the code, the current status below, and sections 1 through 11.

## Current implementation status (v0.5.0)

- Cross-platform capture and desktop recording are implemented for macOS, Windows, and Linux. MCP uses the same platform backends as the app.
- Local MCP remains opt-in, off by default, reset off every launch, token-scoped, peer-verified, approval-bound, audited, and immediately revocable.
- `lsr-mcp` supports stdio JSON-RPC and connects to the app over Unix socket (macOS/Linux) or named pipe (Windows). There is no network listener.
- Peer verification checks same OS user and the bundled bridge path. macOS additionally verifies the bridge code signature and designated requirement; Linux verifies executable inode identity; Windows verifies current user SID and canonical path.
- Settings → MCP is rendered inside the shared settings workspace view (`SettingsView`/`McpSettingsPanel`). The earlier `SettingsDialog` was replaced during the appearance and shell redesign.
- Remote/cloud MCP, browser tab control, arbitrary file access, and agent-driven save/export remain out of scope.

---

## 1. Purpose

Add a local-only Model Context Protocol (MCP) interface that lets a user explicitly authorize an AI agent to:

- inspect LazyScreenRecorder status and available capture targets;
- take screenshots of displays, windows, or regions;
- start, stop, and inspect screen recordings made through LazyScreenRecorder's native capture and export pipeline (ScreenCaptureKit on macOS, XCap/FFmpeg on Windows and Linux);
- retrieve staged captures/recordings created by the agent.

The MCP layer is an **optional control surface over the running app**, not a remote API, not a browser automation tool, and not a second capture stack.

### Goals

- Make LazyScreenRecorder useful inside agent workflows (coding agents, QA, demos, documentation, tutorial recording).
- Reuse the app's existing native capture and export paths so platform permissions, video encoding, dual-mode export, staging, and diagnostics stay in one place.
- Make MCP access impossible by default, explicitly granted, locally isolated, visible to the user, and immediately revocable.
- Keep the attack surface small enough to audit independently from the UI.

### Non-goals for Phase 1

- No internet, LAN, TCP, HTTP, WebSocket, or remote MCP access.
- No browser tab discovery, tab switching, or DOM-level screenshot automation.
- No arbitrary filesystem reads/writes, arbitrary shell execution, or arbitrary process launching.
- No AI transcription, OCR, editing, or annotation generation inside MCP tools.
- No background/unattended access after LazyScreenRecorder quits or MCP is disabled.

---

## 2. Use Cases and Boundaries

### Valid use cases

- A coding agent takes a screenshot of the current window after finishing a UI change.
- An agent lists displays/windows, selects a target by window ID/title, and takes a screenshot for a bug report.
- An agent starts a 16:9 + 9:16 Dual-Mode recording of a target window/region, stops it, and returns the staged recording path.
- A user configures a local workflow where an agent captures an after-task demo without manual clicking.
- A user wants an agent to inspect recording state before starting another capture.

### Browser tabs and multiple tabs

LazyScreenRecorder captures the **operating system**, not browser internals.

- Multiple **windows** can be listed and targeted individually where window capture is available: ScreenCaptureKit (`SCContentFilter(desktopIndependentWindow:)`) on macOS and XCap where supported on Windows and Linux.
- Multiple **tabs in one browser window** are not separate OS windows. LSR can only capture the currently rendered tab/window surface unless a browser automation tool changes the active tab first.
- Correct division of responsibility:
  - Browser automation (Playwright, Chrome DevTools MCP, browser extension/agent tooling) opens or selects the desired tab.
  - LazyScreenRecorder captures the resulting window, display, or region, or records video.
- LSR must reject or ignore any MCP request asking it to "select tab N". Phase 1 does not add browser automation.

### Explicit non-goals

- Capturing a hidden/background tab inside a single browser window.
- Secretly recording a user without a visible indicator.
- Exposing LSR controls to websites loaded in the Tauri WebView.
- Acting as a general RPA/UI automation framework.

---

## 3. Threat Model

### Assets to protect

- Screen contents, microphone audio, system audio, and recorded files.
- Staged captures/recordings and user-approved export locations.
- Access tokens, socket credentials, and connection metadata.
- Application integrity, running process memory, capture helper, and TCC permissions.
- User's UI state and foreground windows (prevent unwanted focus stealing or disruption).

### Adversaries and threats

| Threat | Examples | Required mitigation |
| --- | --- | --- |
| Unauthorized local process | Another app or script connects to the local control socket | No network listener; Unix domain socket with `0700` directory/`0600` socket; peer UID + code signature verification; token required; first-use client approval |
| Token theft/leak | Same-user process reads config/env/logs; token appears in shell history or process list | Store only hash at rest; never pass token in argv; redact logs; short session lifetime; revoke/rotate; peer signature binding makes token alone insufficient |
| Network attacker / remote control | Someone on localhost/LAN/internet tries to drive the recorder | No TCP/UDP/HTTP/WebSocket listener at all; bridge over stdio plus Unix socket/named pipe only; no remote bind option |
| Prompt-injected/malicious MCP client | Agent attempts silent audio recording, arbitrary writes, huge payloads, or escape via crafted args | Per-token tool scopes; audio/sensitive tools off by default; schema validation and bounds; staging-only file policy; rate limits; visible indicator; kill switch |
| Local process tampering with app | Debugger/injection/unsigned library loading into app or helper | Hardened runtime, valid signatures, `get-task-allow` false in release, no `disable-library-validation`, no dyld env injection, verify helper/bridge signatures; keep `unsafe` minimal and validated |
| Malicious/buggy MCP bridge | Forged client process, proxy, or modified bridge binary | Verify bridge code signature/designated requirement; only accept bundled signed bridge; peer credentials; first-use approval and token binding |
| Resource exhaustion / DoS | Giant JSON messages, rapid requests, long recordings, many concurrent sessions | Request size cap, timeouts, rate limits, concurrency limits, max recording duration/size, single active recording, fail-closed handling |
| File path attacks | Path traversal, symlink swap, overwriting arbitrary files | Canonicalize and restrict to staging; `O_NOFOLLOW`/symlink checks; controlled export only to user-approved folders; never accept arbitrary absolute paths |
| Background capture after revocation | Agent keeps recording/connection after user disables MCP or revokes token | Immediate connection close; cancel/stop agent-initiated capture/recording; remove socket; disabled state rejects all commands; restart resets off |
| App crash/leftover state | Stale socket file or token state after crash | Runtime directory cleanup on startup; strict unlink/recreate; no credentials persisted by default; fail closed if setup is ambiguous |

---

## 4. Security Requirements

These requirements are mandatory for Phase 1, not optional follow-ups.

### 4.1 Default-off and kill switch

- `mcp_enabled` defaults to `false` and is **not persisted as enabled across launches** in Phase 1: every app launch starts with MCP off.
- When MCP is off:
  - no socket/listener is created or bound;
  - no token is accepted;
  - the MCP bridge exits with a clear "MCP is disabled in LazyScreenRecorder" error instead of retrying forever.
- Settings → MCP exposes:
  - master **Enable local MCP** switch (off by default);
  - **Disable MCP / Stop all agent sessions** emergency control;
  - token list with **Revoke** / **Revoke all**;
  - current connection status and recent agent activity.
- Turning the master switch off immediately:
  1. closes all active MCP connections;
  2. removes/unlinks the local socket;
  3. stops/cancels any screenshot/recording operation initiated by an agent session;
  4. rejects new requests.
- Tray menu also shows an agent-active indicator while a session is connected, with a quick "Disable MCP" action.
- If token revocation happens during a recording, the recording is stopped/cancelled safely and staged files are left in a recoverable state or cleaned per existing staging rules.

### 4.2 Token creation, lifecycle, and access control

MCP is never enabled by a single magic switch. The user explicitly enables the feature and explicitly creates a token.

Token workflow:

1. User opens **Settings → MCP**.
2. Master switch is off; user toggles **Enable local MCP**.
3. User clicks **Create token**, choosing:
   - token label/name (e.g., "OpenCode on this Mac");
   - allowed scopes/tools (metadata, screenshots, screen recording, audio recording, recording management);
   - expiry options: Never (default, revoke manually), 24 hours, 7 days, 90 days, or Session (expires when app quits/disabled);
   - optional expected client app/program (selected or approved on first connection).
4. App generates a cryptographically random token using OS CSPRNG (at least 256 bits), displays it **once** with a copy button and a ready-to-paste MCP client config snippet.
5. Token is stored only as a salted/hashed verifier (or in OS Keychain/credential store where available); cleartext is never written to logs, settings JSON, diagnostics, crash reports, or analytics. Token buffers are zeroized after use.
6. Token verification uses constant-time comparison.
7. User can:
   - view token label, scopes, creation time, last used time, expiry;
   - rotate/regenerate (invalidates old token immediately);
   - revoke/delete one token or all tokens (closes matching connections immediately);
   - disable MCP entirely.
8. Default token lifetime is session-scoped and invalidated on app quit or MCP disable. Longer-lived tokens require explicit opt-in and are still hashed/revocable.

**Token is not the only factor.** The local server must also verify the connecting program.

### 4.3 Expected-program binding / peer verification

The user must be able to end an agent's access, and only the expected local bridge program should be able to use its token.

Phase 1 design:

- The token is bound to the official signed `lsr-mcp` bridge binary (same code-signing identity/designated requirement as LazyScreenRecorder's release/local signing setup).
- On connection over the local Unix domain socket (macOS/Linux) or restricted named pipe (Windows):
  1. Verify peer UID matches the current user (and on Windows, current user SID/ACL).
  2. Retrieve peer process audit token (`LOCAL_PEERCRED` / `SecCodeCopyGuestWithAttributes` or equivalent native API).
  3. Verify peer code signature/designated requirement matches the expected `lsr-mcp` bridge identifier and signing requirement. Reject unsigned, modified, or unrecognized binaries.
  4. Verify token hash + requested scopes.
  5. On a token's first successful connection, show an in-app approval prompt with the connecting bridge path, signature identity, and (where available) parent MCP client process identity/name. Store an explicit user-approved client binding for that token. Future connections must match that binding; if the client/bridge changes, require re-approval.
- The MCP client config may hold the token (as with any MCP client), so protect it with `0600` permissions where the client allows it. The bridge must not put the token in argv, shell commands, or logs.
- The app must never accept a caller-supplied executable path, helper path, script, or URL. The bridge is shipped inside the signed app bundle (or alongside the app) and verified before use.
- Document that the token is local-only and should not be committed to git or pasted into untrusted chats.

### 4.4 Network isolation

LazyScreenRecorder does not need internet access and the MCP path must remain offline-first.

- **No TCP, UDP, HTTP, HTTPS, WebSocket, or localhost port binding for MCP.**
- App ↔ bridge communication uses:
  - macOS/Linux: Unix domain socket at a user-only runtime path (for example `~/Library/Application Support/LazyScreenRecorder/mcp.sock` on macOS, mode `0600`, parent dir `0700`, cleaned on startup/disable/exit);
  - Windows: named pipe with current-user-only DACL.
- MCP client ↔ bridge communication uses standard MCP stdio (stdin/stdout), launched by the MCP client; the bridge is a minimal signed relay with no network listener.
- The control socket is never exposed to the Tauri WebView/JS context or any `http://`/`https://` endpoint.
- Do not add background network telemetry, update checks, or remote logging to the MCP path. Existing CSP and asset protocols remain unchanged.
- If remote/cloud MCP is ever requested, it must be a separate explicitly approved feature (see Future Phases) with pairing, TLS, authentication, audit, and a separate threat review.

### 4.5 Code, process, and memory hardening

To reduce the chance another process can interfere with, observe, or alter LazyScreenRecorder's behavior in memory or in transit:

- Keep the native control/capture boundary in Rust; minimize `unsafe` and validate all FFI pointer/length/string data. New MCP parsing code must be safe Rust with strict typed schemas.
- Release builds use hardened runtime settings:
  - no `get-task-allow` entitlement;
  - no `com.apple.security.cs.disable-library-validation`;
  - no `com.apple.security.cs.allow-dyld-environment-variables`;
  - no debugger attach allowance in release;
  - stable code signature and, for distribution, notarization.
- Ship and execute only the signed bundled `lsr-macos-recorder` helper. Release builds must not compile or execute helper code from a user-writable cache directory; the existing dev-only cache fallback remains dev-only and is disabled/verified in packaged builds.
- Validate integrity/designated requirement of the helper and `lsr-mcp` bridge before execution/acceptance.
- Use sanitized child-process environments; never forward arbitrary environment variables from MCP requests. Do not use shell interpolation: all process spawning uses argument arrays, and MCP JSON is passed via stdin/IPC, never spliced into command strings.
- Avoid secrets in memory dumps/logs: zeroize token buffers, redact logs (`Authorization`, token fields, socket paths if needed), disable core dumps or avoid retaining credentials in crash-handling paths, and never log full request payloads by default.
- Protect local runtime paths: create app support dir with `0700`, verify no symlink attacks on socket/token files (`O_NOFOLLOW`, owner checks), use atomic writes for config, and remove stale sockets before bind.
- Serialize access to shared app state with Rust locks/channels; reject or queue concurrent tool requests safely; never unlock unvalidated data into raw FFI/Swift calls.
- Dependency discipline: `cargo audit` in CI, no new network-capable crates in the app/MCP runtime, pinned/minimal dependencies, review MCP bridge dependencies separately, and no `eval`/dynamic code loading from agent input.
- Keep existing path guard: media/save/export commands accept only files canonicalized inside LazyScreenRecorder's staging directory. Extend this rule to every MCP tool that takes a path.

### 4.6 Input validation, limits, and resource controls

- Every MCP request is parsed as size-limited JSON-RPC (hard message size cap, e.g. 256 KiB; reject oversized bodies).
- Tool schemas use strict validation (`deny_unknown_fields`/equivalent), enums, integer ranges, and geometry clamps:
  - display/window IDs must exist in current `list_displays`/`list_windows`;
  - region rect must be within target bounds, positive size, capped dimensions;
  - fps/bitrate/quality bounded to app-supported ranges;
  - filenames/stems sanitized with existing filename sanitization; no path separators, no `..`.
- Tool calls have timeouts; operations that can block (recording stop/finalize/export) run off the UI thread and return structured status.
- Rate limits and concurrency limits:
  - one active recording at a time (existing app invariant);
  - one capture operation at a time per target/session;
  - per-token request rate limit and max queued requests;
  - max agent-initiated recording duration (default capped, configurable) and max file size guard;
  - reject new recording requests while the user is already recording/editing/picking a region unless explicitly safe.
- Token scopes are enforced server-side per tool, not just hidden in the MCP tool list:
  - `metadata` (status/displays/windows/audio devices);
  - `screenshot`;
  - `record_screen`;
  - `record_audio` (microphone/system audio - off by default);
  - `manage_recordings` (list staged recordings, stop/cancel; export policies separate).
- Audio capture via MCP requires both the `record_audio` scope and existing macOS Microphone TCC permission; system audio requires explicit setting; default is audio off for agent-started recordings.

### 4.7 Visible consent and audit

- While an MCP session is connected: tray/menu bar indicator + status in Settings.
- While an agent capture/recording is active: visible on-screen indicator (recording pill labeled as agent-controlled or a non-capture-excluded indicator/toast), not silently hidden. User can stop it from existing tray/pill controls.
- Audit log (local, bounded ring buffer) records: timestamp, token label, action, target summary, result/error summary. No screen pixels, audio, or token values. Viewable/clearable in Settings → MCP; included in diagnostics only in redacted form.
- If a tool fails due to permission or conflict, return a clean user-facing error; detailed diagnostics stay in `recorder_last.log` with secrets redacted.

---

## 5. Architecture

### 5.1 Components

1. **App control module** (Rust, in `apps/desktop/src-tauri` or extracted Rust crate):
   - owns local IPC listener (only when MCP enabled);
   - authenticates socket peer + token + scopes;
   - maps validated requests to existing capture/recording services;
   - runs capture/recording on existing backend/helper;
   - enforces single-recording and staging rules;
   - exposes status/events to frontend for indicators/audit.
2. **MCP bridge** (`crates/mcp`, binary `lsr-mcp`):
   - launched by an MCP client as a stdio server;
   - speaks MCP JSON-RPC on stdin/stdout;
   - connects to the running app's local socket using the token from environment/config file;
   - performs no capture itself and has no network listener;
   - refuses to operate when MCP disabled/app not running;
   - minimal dependencies, signed/verified as the expected peer program.
3. **Shared Rust services**:
   - move/reuse bootstrap/status/target/capture/recording logic currently in `lib.rs` commands into reusable functions/services callable by both Tauri commands and MCP control;
   - add real ScreenCaptureKit window capture for a `window_id` (current macOS snip path shells out to `/usr/sbin/screencapture` for displays/regions; window list uses `CGWindowList` bounds only);
   - keep Swift helper's recording/export path as-is, with validated config serialization.
4. **Frontend Settings → MCP UI**:
   - enable/disable, token create/revoke/rotate, scopes, client approval dialog, connection/audit display;
   - never receives raw token after initial display except user-initiated copy; no token stored in WebView localStorage.
5. **Tray/menu integration**:
   - agent-active indicator, disable MCP quick action, stop agent capture.

### 5.2 Request flow

1. MCP client starts `lsr-mcp` over stdio with user config containing token (private env/file).
2. `lsr-mcp` validates app is reachable over local socket; sends `hello` with protocol version, token, client metadata.
3. App verifies peer UID, peer code signature/designated requirement, token hash, token scopes, first-use client approval binding.
4. App returns session handle/capabilities restricted by token.
5. Client calls tools; app validates schema/scopes/limits and dispatches to existing capture/recording services.
6. Results return over socket to bridge → MCP response. Screenshot returns MCP image content plus staged file metadata/path; recordings return staged path/telemetry.
7. On revoke/disable/quit: app closes sockets, cancels agent-initiated operations, cleans runtime socket, and clears in-memory session state.

### 5.3 Why a stdio bridge instead of an HTTP MCP server

- Standard MCP clients expect a stdio server command they can spawn.
- Avoids opening any TCP port at all.
- Keeps token/connection lifecycle local and observable.
- The running signed app remains the only capture authority, preserving TCC and app state.
- A future optional stdio-only integration can still work with MCP clients that support local commands.

---

## 6. Phase 1 MCP Tools

All tools are disabled unless MCP is enabled, the token is valid, and its scopes allow the tool.

| Tool | Scope | Purpose |
| --- | --- | --- |
| `get_status` | metadata | App version, permissions summary, MCP session state, active recording state |
| `list_displays` | metadata | Displays with IDs, logical bounds, physical resolution, scale |
| `list_windows` | metadata | On-screen windows with ID, title, owner, bounds, display ID |
| `list_audio_inputs` | metadata | Microphones/devices for recording setup |
| `take_screenshot` | screenshot | Capture display, window, or region with optional target-relative `crop` and optional `zoom` (1x to 4x); returns MCP image content + staged metadata/path |
| `start_recording` | record_screen (+ record_audio) | Start recording with target, framing mode, cursor/countdown options, bounded audio flags |
| `get_recording_state` | metadata / manage_recordings | Phase, pinned telemetry summary, whether agent or user initiated |
| `stop_recording` | manage_recordings | Finalize and return staged recording metadata/path(s) |
| `cancel_recording` | manage_recordings | Cancel and clean up agent-initiated recording per staging rules |
| `list_staged_recordings` | manage_recordings | List recoverable/staged recordings |

Phase 1 excludes direct save/export/file operations. The user saves via the app UI; future controlled export is a separate phase.

### Screenshot target design

- `display`: existing display capture via native backend.
- `region`: display ID + logical rect clamped to that display; convert consistently to physical pixels/Retina scale.
- `window`: real ScreenCaptureKit window capture using window ID from `list_windows`, not merely cropping the visible display rectangle. Test occlusion/offscreen/Retina behavior; fail clearly when macOS denies protected content.
- Optional `hide_self` if deterministic capture of the app under test is needed; default respects existing behavior and never silently hides unrelated apps.

### Recording target design

- Reuse existing `RecordingConfig` and Swift helper; validate target and framing options.
- Display/window/region + framing (`desktop16x9`, `portrait9x16`, `custom_region`, `dual_mode`).
- Explicit flags for microphone/system audio/cursor; defaults safe (no audio unless permitted).
- Recording initiated by MCP is marked as agent-controlled for indicator/audit and stops on revoke/disable.
- If a user-initiated recording is active, MCP returns a conflict error; never hijack user recording.

---

## 7. Settings / UX Details

**Settings → MCP** (new tab separate from General/Shortcuts):

- Master switch: `Enable local MCP` - off by default, resets off on app launch in Phase 1.
- Status row: `Disabled` / `Enabled - waiting for client` / `Connected (token label)` / `Agent recording active`.
- **Create token** button opens modal:
  - label;
  - scope switches (metadata/screenshot/record screen/record audio/manage recordings), with record audio off by default;
  - expiry option (Never default; 24 hours, 7 days, 90 days, or Session);
  - generate → show token once + copy button + copyable MCP config snippet (client command `lsr-mcp` / path to bridge; token via env var or private config file; never stored in repo/README);
  - warning: treat token like a password; only the signed local bridge can use it.
- Token list: label, scopes, created, last used, expiry, revoke/rotate buttons; no plaintext tokens shown after creation.
- Connection approval dialog: on first use of a token, shows bridge path/signature and parent client identity; user approves binding or denies.
- **Disable MCP / Stop all agent sessions** button; tray indicator + quick disable/stop.
- Audit log viewer (bounded): timestamp, token label, tool, target, outcome; clear button.
- Help text: "MCP is local-only; no network port is opened. LazyScreenRecorder cannot select browser tabs; use browser automation to select a tab, then capture the window/display/region."

---

## 8. Implementation Work Breakdown

### Phase 1A - Design/contract lock (implemented)

- Finalize this plan and token/scope names.
- Add settings schema fields (all default-safe, backward-compatible `#[serde(default)]`):
  - `mcp_enabled: false` runtime state (not persisted enabled across launches);
  - MCP token metadata storage separate from general settings (hashed verifier + labels/scopes/expiry/approval binding) with secure storage/permissions.
- Define IPC framing/schema version and MCP tool JSON schemas.
- Document bridge/client installation and threat boundaries.

Implemented in `crates/mcp`: strict protocol schemas and framing, token generation/hash/zeroize/constant-time verification, private hashed token store, peer approval binding contract, and default-off runtime. See Phase 1A Implementation Snapshot below for the locked values.

### Phase 1B - Capture target capability (implemented)

- Add native ScreenCaptureKit single-window capture to `crates/capture` (macOS) with tests/geometry; keep synthetic backend for CI.
- Expose reusable service functions for status/displays/windows/capture/recording outside Tauri command closures.
- Ensure all file-taking paths use existing `verify_staged_file`-style canonicalization.

Implemented with the native `lsr-macos-capture` helper and the `lsr-services` crate. See Phase 1B Implementation Snapshot below for the locked behavior.

### Phase 1C - Local control server + security core (implemented)

- Implement local socket listener (no network sockets) only when enabled; permissions `0700`/`0600`; stale socket cleanup.
- Implement framed size-limited JSON-RPC, strict validation, timeouts, rate limits, per-token scope enforcement, audit ring buffer.
- Implement peer credential + code-signature verification and token generation/hash/zeroize/constant-time compare.
- Implement first-use client approval binding and token revoke/kill-switch behavior.
- Ensure disable/revoke/quit cancels active agent capture/recording and closes connections.

Implemented in `crates/mcp/src/{server,audit,peer}.rs`, `crates/services/src/recording.rs`, and the desktop `mcp_control` executor. See Phase 1C Implementation Snapshot below.

### Phase 1D - MCP bridge crate (implemented)

- Add `crates/mcp` (`lsr-mcp` binary) using minimal MCP stdio implementation/approved MCP Rust SDK; no network clients/servers.
- Implement `initialize`, tool list, tool call forwarding, errors for disabled/app-not-running/bad token/denied scopes.
- Ensure bridge identity/signature is verifiable by app; sign bridge in packaging scripts; bundle/install in app resources or documented path.
- Ensure no token in argv/logs; sanitized environment; size limits on stdout/stdin.

Implemented as a dependency-light stdio JSON-RPC bridge in `crates/mcp/src/bridge.rs` with binary `lsr-mcp`; see Phase 1D Implementation Snapshot below.

### Phase 1E - UI and tray (implemented)

- Add Settings → MCP tab with all controls above.
- Add connection approval modal, agent-active tray/status indicator, agent-controlled recording label, quick disable/stop.
- Ensure default off, resets off on launch, no token persisted cleartext, redacted diagnostics.

Implemented in `McpSettingsPanel.tsx`, `McpApprovalDialog.tsx`, `RecordingPillView.tsx`, `RecorderPanel.tsx`, `SettingsView.tsx` (formerly `SettingsDialog.tsx`), and the Rust tray/command wiring. See Phase 1E Implementation Snapshot below.

### Phase 1F - Packaging, tests, docs (implemented)

- Update packaging scripts (`scripts/sign-macos-app.sh`/`package-macos.sh`) to sign `lsr-mcp` and verify signatures/designated requirements.
- Update README and docs with MCP setup, security boundaries, browser-tab limitation, revocation/kill switch.
- Keep `make test` green; add tests described below.

Implemented in `scripts/sign-macos-app.sh`, `scripts/package-macos.sh`, `crates/core/src/macos_code_sign.rs`, the debug-only helper cache fallback refactor, and the README MCP setup/security documentation. See Phase 1F Implementation Snapshot below.

---

## 9. Test Plan

### Automated (CI, permission-free)

- Token generation entropy/length, hash-at-rest, constant-time compare behavior, zeroization not logged.
- Reject wrong/missing/expired/revoked token; reject scope escalation; reject unknown fields/oversized JSON; reject rate-limit overflow.
- Reject non-matching peer identity/signature (mock/peer test where platform permits); verify socket/dir permissions.
- Path guard tests: traversal, symlinks, non-staged paths rejected; filename sanitization.
- Synthetic backend integration: bridge ↔ mock/local server ↔ synthetic capture `take_screenshot`/status/recording flow.
- Kill switch tests: disable/revoke closes session and cancels agent recording; restart defaults off.
- Geometry/clamping tests for display/region/window targets.
- `cargo test --workspace`, frontend typecheck/node tests/build, Tauri `cargo check`.

### Manual macOS verification

- Enable MCP off→on, create/delete/rotate token, first-use approval prompt shows real client identity.
- Verify no TCP/UDP port is opened (`lsof -i` check during enabled/idle/connected states).
- Socket permissions and stale cleanup after crash/quit.
- Screenshot display/window/region with multiple displays and Retina scale; verify occluded window behavior.
- Start/stop/cancel recording (including Dual Mode), audio scope off/on, conflict with user recording.
- Disable MCP while agent recording → stops, indicator disappears, tunnel closed.
- Confirm logs/audit contain no token or raw screen data.

---

## 10. Explicitly Out of Scope for Phase 1 (Recorded on Idea Board)

These are intentionally deferred and should not be lost; they will be tracked as separate Idea Board pins under LazyScreenRecorder:

- **Browser tab/window focus integration** - optional focus/raise-window helper and pairing guidance for Playwright/Chrome DevTools MCP; still cannot capture background tabs directly.
- **Capture understanding and AI** - OCR, auto-annotation/redaction, AI editing, transcription/captions over MCP (separate permissions, cost, and data-handling plan).
- **Local UI automation** - focus/click/type via Accessibility APIs; high-risk, requires explicit per-session approval and separate design.
- **Controlled export/save and project operations** - agent-triggered save/export only to user-approved folders, GIF/WebP, editable project files; never arbitrary filesystem access.
- **Remote/cloud MCP access** - explicitly excluded due to network attack surface; if ever pursued, separate design with TLS, device pairing, authentication, audit, and default off.

---

## 11. Open Decisions / Defaults Chosen

Unless the user overrides before implementation:

- Master switch + tokens reset/off on every app launch in Phase 1 (maximum safety; no credential persistence across restarts).
- Unix domain socket + stdio bridge only; no localhost HTTP.
- Token displayed once, stored hashed; expiry selectable (Never default, 24 hours, 7 days, 90 days, or Session).
- Official signed `lsr-mcp` bridge required; first-use user approval binds token to bridge/client identity.
- Audio capture off by default for agent-started recordings; requires explicit scope + TCC.
- Screenshots/recordings return staged paths under LazyScreenRecorder staging only; saving/export remains user-driven in Phase 1.
- Current platform note: MCP uses the same platform capture and recording backends as the app. Cross-platform capture and desktop recording exist for macOS, Windows, and Linux; ad-hoc signed macOS builds still fail closed for peer verification.

---

## 12. Phase 1A Implementation Snapshot

Locked contract values now live in `crates/mcp` (package `lsr-mcp`, library `lsr_mcp`):

- **Protocol**: `IPC_PROTOCOL_VERSION = 1`; frames are 4-byte big-endian length prefix + JSON payload; maximum message size 256 KiB; request IDs are 1–128 ASCII characters from `[A-Za-z0-9._:-]`.
- **Strict schemas**: IPC envelope, per-tool argument structs, token store, and scope objects reject unknown fields. Tool scope mapping is fixed: `metadata` for status/displays/windows/audio inputs/recording state, `screenshot` for screenshots, `record_screen` for starting recordings, `manage_recordings` for stop/cancel/list staged.
- **Bounds**: region dimensions must be nonzero and at most 16,384; countdown at most 10 seconds; recording duration 1–1,800 seconds (default 300); microphone device IDs are length/control-character checked.
- **Token format**: `lsrmcp_` + 64 lowercase hex characters from 32 OS-CSPRNG bytes. Tokens are stored as salted SHA-256 verifiers (16-byte random salt) with constant-time comparison; cleartext tokens are never persisted or logged. Intermediate secret buffers are zeroed.
- **Token lifecycle**: labels are trimmed to 1–80 non-control characters; at least one scope is required; default scopes are metadata-only and `record_audio` is off even in `standard()`. Session tokens live only in memory and are purged on disable/quit. Persistent tokens may have a TTL from 60 seconds up to 90 days (UI offers 24 hours, 7 days, 90 days) or no expiry at all (Never, `expires_at: null`), and are written only as hashed verifiers. Rotation invalidates the old token immediately, clears client approval, and resets last-used metadata while preserving the expiry choice. Revoke/revoke-all work while disabled.
- **Token store**: `~/Library/Application Support/LazyScreenRecorder/mcp_tokens.json` (data directory on other platforms), directory mode `0700`, file mode `0600` on Unix, atomic writes, symlink rejection, permission checks on load, schema version 1, expired/session records purged on load.
- **Runtime**: `McpRuntime` always starts disabled; enabled state is never written to `settings.json` and resets off on every launch. Disabling purges session tokens and causes token verification to fail closed.
- **Peer approval binding**: `ApprovedClient` binds a token to bridge path, bridge code identifier, bridge signing requirement, and parent client identity; `evaluate_peer` requires the same user UID and returns `FirstUseApprovalRequired`, `Approved`, or `Mismatch`. Actual socket peer-credential and platform code-signature inspection is implemented in Phase 1C.
- **Desktop commands added for Phase 1E wiring**: `get_mcp_state`, `set_mcp_enabled`, `create_mcp_token`, `rotate_mcp_token`, `revoke_mcp_token`, `revoke_all_mcp_tokens`. Current Settings → MCP uses these commands; Phase 1C added local server startup when enabled.
- **Client configuration contract (shipped in Phase 1F)**: MCP clients launch the bundled signed bridge at `/Applications/LazyScreenRecorder.app/Contents/MacOS/lsr-mcp` over stdio and supply the token through `LSR_MCP_TOKEN_FILE` (preferred, private file) or `LSR_MCP_TOKEN`, never through argv. Client config files holding tokens must be `0600` where supported. Example config:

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

The app control endpoint is a Unix socket at `~/Library/Application Support/LazyScreenRecorder/mcp.sock` (mode `0600`, directory `0700`) on macOS/Linux and a current-user named pipe derived from that data path on Windows. The bridge binary and Settings UI are shipped; ad-hoc signed macOS builds fail closed on peer verification.

---

## 13. Phase 1B Implementation Snapshot

- **Native window capture**: `crates/capture/native/macos_capture.swift` implements `capture-window --window-id <id> --output <png>` with `SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)` to locate the target by `SCWindow.windowID`, then `SCContentFilter(desktopIndependentWindow:)` so occluded or offscreen window content is captured directly rather than approximated by a display crop. macOS 14+ uses `SCScreenshotManager.captureImage(contentFilter:configuration:)`; macOS 13 falls back to a one-frame `SCStream`. Scale comes from `SCContentFilter.pointPixelScale` (falling back to the intersecting display's pixel/logical ratio or `NSScreen.main`), with `ignoreShadowsSingleWindow`, `ignoreGlobalClipSingleWindow`, SDR dynamic range where available, cursor and audio disabled, and BGRA pixel format with ITU-R 709 color space configured.
- **Window capture errors**: the helper never writes partial files; Rust maps exit code `3` → `WindowNotFound`, `4` → `PermissionDenied`, `6` → `ProtectedContent`, and all other failures → a generic user-facing `Backend` message. Detailed helper stderr is appended to `~/Library/Caches/LazyScreenRecorder/recorder_last.log`. Window image dimensions must match the helper's reported metadata before a `CaptureFrame` is accepted.
- **Helper packaging**: `lsr-macos-capture` is compiled and bundled beside `lsr-macos-recorder` in `LazyScreenRecorder.app/Contents/MacOS/` by both `make build-app` and `scripts/package-macos.sh`, then covered by the app signature. Development runs compile/cache it under `~/Library/Caches/LazyScreenRecorder/bin/` keyed by app version plus a content hash of the embedded Swift source. The helper writes temporary captures inside `~/Library/Caches/LazyScreenRecorder/window_capture` and removes them after reading.
- **Cross-platform capture contract**: `CaptureBackend::capture_window(window_id)` now exists; backends that cannot capture windows return `WindowCaptureUnsupported` when unsupported. The synthetic backend captures window `101` deterministically by cropping the synthetic display frame, so CI tests need no permissions. `MacOsBackend::capture_window` checks screen recording permission and resolves the window through `list_windows` before invoking the helper; the Windows/Linux XCap backend supplies its available platform support.
- **CLI**: `lazyscreenrecorder-cli capture-window --window-id <id> --output <png> [--scale-1x]` exercises the same `CaptureBackend` path and works with `--synthetic`.
- **Shared services crate**: new workspace crate `crates/services` (package `lsr-services`) provides:
  - `CaptureService`: backend status/permissions, display/window listing, display/window/target capture, region capture with `clamp_region_to_display` (clamps partial overlaps; rejects empty regions and regions with no display intersection), and `CaptureTarget` tagged JSON support.
  - `RecordingService`: shared behind an `Arc` around the existing macOS `ActiveMacOsRecording`; exposes start (with callbacks), stop, pause, resume, mic mute, mouse-follow pause, shutdown, current telemetry/is-active, staged recording listing, staged discard, and `verify_staged_file`. Start holds the state lock through recording creation and re-checks `AlreadyRecording`, so concurrent starts cannot spawn two helpers.
  - `service_status(&CaptureService, &RecordingService) -> ServiceStatus`: app version, backend name, permissions, recording active flag, and optional recording phase.
- **Desktop integration**: `AppState` now owns `CaptureService` and `RecordingService` instead of a raw backend and macOS `active_recording` mutex; Tauri command closures delegate to them. Recording failure callbacks still clear state through `RecordingService`, and quit shutdown stops any active recording. A `get_service_status` command exposes the shared status snapshot for later MCP/UI use.
- **Staged-file policy**: `StagingManager::verify_staged_file` owns canonicalization and the “must be a file under staging” check. Desktop `verify_staged_file`, staged discard, and `RecordingService` file operations all route through it, covering save dialogs, quick save, dual/single export, discard, and later MCP file-taking paths. Preview/reveal keep their separate staging-or-configured-folder guards.
- **Not shipped at Phase 1B (superseded by Phase 1C)**: no local socket/server, no `lsr-mcp` bridge binary, no MCP settings UI, and no agent recording control. Window recording remains display-based (`RecordingConfig` carries a display target and crop); only screenshots have full ScreenCaptureKit window targeting. Phases 1C–1F remained planned at this point.

---

## 14. Phase 1C Implementation Snapshot

- **Local listener lifecycle**: `crates/mcp/src/server.rs` (`ControlServer`, `ServerHandle`) binds only an AF_UNIX listener at `~/Library/Application Support/LazyScreenRecorder/mcp.sock`; it opens no TCP/UDP/HTTP/WebSocket socket and adds no network-capable dependency. The socket parent directory is created/validated as a real directory and set to `0700`, the socket is set to `0600`, and non-socket/symlink paths are rejected as unsafe. Stale sockets are cleaned on app startup (`cleanup_stale_socket`) and before bind; an active listener returns `AlreadyRunning`. Disable/quit removes the socket file and stops the listener thread.
- **Handshake and framing**: the first frame must be a strict `ClientHello { protocol_version, token }` (`deny_unknown_fields`, token redacted in `Debug`, token memory zeroized on drop). The server responds with `IpcHelloResponse { protocol_version, ok, session?, error? }`; accepted sessions grant a random `sess-<hex>` id plus token label/scopes. Subsequent requests use the existing 4-byte big-endian length-prefixed `IpcRequest`/`IpcResponse` format with the 256 KiB cap, strict schemas, request-id validation, and malformed/oversized frames rejected cleanly. Audit/log output never includes raw tokens, payloads, screenshots, or audio.
- **Connection, rate, and timeout limits**: defaults in `ServerConfig` are 16 active connections, 4 connections per token, 16 pending approvals, 20 requests/second per token over a 1 s window, 5 s hello timeout, 60 s approval timeout, and 30 s request/tool timeout. Rate limiting is keyed by token id across reconnects. Tool execution runs on a worker thread and sends a `Timeout` error while cancelling the request token if it exceeds the request timeout. A single connection processes requests sequentially; excess connections are rejected rather than queued unboundedly.
- **Server-side scope enforcement**: every request re-checks that the runtime is enabled and the token still exists/unexpired, then enforces the tool scope from the Phase 1A mapping before execution. `start_recording` additionally requires the `record_audio` scope whenever `capture_mic` or `capture_system_audio` is true; default scopes keep audio off.
- **Peer verification (`SystemPeerVerifier`)**: Unix sockets read peer credentials (`getpeereid` + `LOCAL_PEERPID` on macOS, `SO_PEERCRED` on Linux) and require the current effective UID plus a peer executable path canonically equal to the bundled sibling `lsr-mcp` path next to the running app executable. On macOS, Security.framework verifies the peer `SecCode` (`SecCodeCopyGuestWithAttributes`, `SecCodeCheckValidity`), requires signing identifier `lsr-mcp`, requires the peer leaf signing certificate DER to match LazyScreenRecorder’s own signing certificate, and records the bridge’s designated requirement string. Parent client identity is read via `proc_pidinfo`/`proc_pidpath` + signing identifier and stored as `parent_name`/`parent_identifier`. Linux additionally verifies executable inode identity through `/proc/<pid>/exe`. Windows verifies current user SID and canonical bridge path. Unsupported platforms fail closed. `PeerIdentity`/`ApprovedClient` matching remains the Phase 1A contract.
- **First-use approval binding**: approved tokens must match the stored bridge path, identifier, requirement, and parent identity. Unapproved tokens create a `PendingApprovalInfo` request and wait up to the approval timeout; desktop commands `get_mcp_pending_approvals` / `resolve_mcp_approval` let the future Settings UI approve or deny. Approval persists the binding on the token; denial, timeout, cancellation, or peer mismatch rejects the connection with `Unauthorized`/`Timeout`. Rotation clears approval, increments a per-token revision (also checked per request so pending approvals or sessions from the previous credential cannot survive a rotation race), and kicks existing sessions; token revocation/all-token revocation closes matching/all connections and cancels pending approvals.
- **Kill switch and cleanup**: disabling MCP stops the listener, closes all connection streams, cancels pending approvals, calls `ToolExecutor::cancel_all`, unlinks the socket, and purges session tokens; quit does the same cleanup. Revoking a token kicks only that token’s sessions and calls `cancel_token`; when a token’s last connection closes, its agent work is cancelled. Socket failures fail closed and are surfaced as clean errors.
- **Audit ring buffer**: bounded to 256 entries (`AuditLog`) with timestamp, token label, action, target summary, and outcome; control characters are normalized and strings matching `lsrmcp_` + 64 hex characters are redacted. Desktop commands `get_mcp_audit_log` and `clear_mcp_audit_log` expose/clear it. Target summaries use IDs/geometry/framing only, not window titles or screen data.
- **Tool dispatch and agent-owned work**: desktop `DesktopToolExecutor` implements all 10 Phase 1 tools against `CaptureService`/`RecordingService`: status, displays, windows, audio inputs, staged screenshots (PNG under staging, canonicalized with `verify_staged_file`), start/stop/cancel/get recording state, and list staged recordings. `take_screenshot` returns the staged PNG path plus dimensions/scale/target. `start_recording` validates target/framing, maps to `RecordingConfig` (30 fps, bounded output sizes/bitrate, audio only with scopes, 1–1800 s max duration timer), checks Screen Recording permission, and starts with `RecordingOrigin::Agent { token_id, session_id }`. `stop_recording`/`cancel_recording` only accept the owning agent session; user-initiated or other-session recordings return `Conflict`, and `cancel_recording` also removes its staged files. `get_recording_state` reports owner (`user`/`agent`) without exposing token ids. `RecordingService` now tracks origin/generation and only lets kill-switch cleanup stop agent-owned recordings.
- **Desktop wiring now present**: `set_mcp_enabled` starts/stops the server, `create/rotate/revoke/revoke_all` mutate tokens and kick sessions as needed, and new commands expose server status, pending approvals, approval resolution, and audit log. `set_mcp_enabled` emits `mcp-state-changed`; no Settings UI consumes it yet. On enable, the expected bridge path is resolved as sibling `lsr-mcp` next to the app executable.
- **Not shipped at Phase 1C (historical; superseded by later phases)**: no `lsr-mcp` stdio bridge binary, no Settings MCP tab/approval modal/tray indicator/agent recording pill labeling (Phase 1E), and no bridge signing/packaging or README setup docs (Phase 1F). Windows named-pipe transport was added after Phase 1C. At Phase 1C, no MCP client could complete a real session.
- **Verification**: permission-free Rust tests cover listener permissions, stale/unsafe/active socket handling, hello/handshake errors and oversized frames, scope and audio-scope denial, rate-limit overflow, tool timeout, first-use approve/deny/mismatch bindings, token kick and kill-switch connection closure/cancellation, audit redaction/bounds, and synthetic server flows with mock peers/executors. The macOS code-signature verifier was also exercised against a locally signed test binary with the local signing identity and matching parent identity.

---

## 15. Phase 1D Implementation Snapshot

- **Bridge binary**: `crates/mcp` now builds `lsr-mcp` (`src/bin/lsr-mcp.rs`) and exposes `run_bridge()` from the library. It is a safe-Rust stdio JSON-RPC server with no network listeners/clients and no additional runtime dependencies beyond the existing crate dependencies.
- **Token loading contract**: the bridge reads `LSR_MCP_TOKEN_FILE` first (must be a regular, non-symlink file owned by the current user with no group/other permissions on Unix, max 4 KiB, valid `lsrmcp_` token format); if unset/empty it reads `LSR_MCP_TOKEN`. Tokens are never read from argv, printed, or logged; `SecretToken` zeroizes on drop, the hello frame buffer is zeroized after write, and `ClientHello` zeroizes its copy. Missing/malformed token errors are clear and exit nonzero.
- **App connection**: on startup the bridge connects to the default local socket `~/Library/Application Support/LazyScreenRecorder/mcp.sock` and sends `ClientHello` with the IPC version/token. If the socket is unavailable/refused it exits with “LazyScreenRecorder is not running or local MCP is disabled.” If the server replies `disabled` it exits with the exact “MCP is disabled in LazyScreenRecorder.” message; `unauthorized`, approval timeout, and other startup rejections also exit nonzero without retry loops. No caller-supplied socket/bridge path is accepted.
- **MCP stdio transport**: newline-delimited JSON-RPC 2.0 with bounded line reads (512 KiB per stdin message; oversized lines are discarded through newline and answered with a JSON-RPC error). Requests require `jsonrpc: "2.0"` and string method; notifications (no `id`) are ignored; parse errors are `-32700`, invalid requests `-32600`, unknown methods `-32601`, invalid params/unknown tools `-32602`, and pre-initialize calls `-32002`.
- **MCP methods**: implements `initialize` (negotiates `2024-11-05`, `2025-03-26`, or `2025-06-18`, falling back to `2025-06-18`; advertises `tools` capability and `lazyscreenrecorder` server info), `ping`, `tools/list`, and `tools/call`. `tools/list` exposes strict JSON Schemas for all 10 tools (including target oneOf schemas, framing enum, bounds/countdown/duration limits, and `additionalProperties: false`) filtered by the token scopes granted at hello.
- **Tool forwarding and results**: `tools/call` validates params, rejects unknown tools/invalid argument shapes, denies scope-not-allowed tools locally with an MCP `isError` result, and forwards allowed calls as framed `IpcRequest`s over the authenticated socket. Server responses become `text` content (pretty JSON) with `isError` false/true appropriately; `take_screenshot` returns an MCP `image` content item (`image/png`, inline cap 32 MiB) plus a text metadata/path item, or a text-only metadata result when too large. Server errors become tool results with `isError: true`. If the app closes the socket (disable/revoke/timeout), the bridge returns a clear tool error and exits nonzero.
- **Limits and error safety**: output messages are capped at 48 MiB with a JSON-RPC error fallback; tool arguments use the existing 256 KiB IPC frame cap; no payload/token logging; server-provided error messages are passed through as user-facing tool errors; stdout carries only JSON-RPC lines and all diagnostics go to stderr.
- **Packaging/signing**: `make build-app` and `scripts/package-macos.sh` build `lsr-mcp` and place it at `LazyScreenRecorder.app/Contents/MacOS/lsr-mcp` beside the app executable; `scripts/sign-macos-app.sh` deep-signs the bundle and additionally verifies the bridge signature and that its code identifier is `lsr-mcp` (matching the current peer verifier). The bundled path is the intended path; the Settings/config UI shipped in Phase 1E.
- **Tests**: `crates/mcp/src/bridge.rs` adds permission-free tests for token file/env resolution (including 0600/owner/symlink/format checks), base64 encoding, initialize/protocol negotiation, scoped `tools/list`, tool forwarding, screenshot image+metadata results, server error mapping, disconnect outcomes, malformed/oversized/pre-initialize rejection, JSON-RPC error codes, and an end-to-end Unix transport test against the Phase 1C control server with a mock peer/executor. Manual CLI checks cover missing token, malformed token, and unavailable-app messages without leaking token values, and the bundled signed `lsr-mcp` binary was verified by `SystemPeerVerifier` with its expected `lsr-mcp` identifier, path, signing certificate, and parent identity.
- **Still planned at Phase 1D (historical; superseded by later phases)**: Phase 1E Settings MCP UI + approval modal + tray/agent indicators; Phase 1F full packaging/notarization checks, setup docs, and final security review. Windows named-pipe transport and bridge support landed after this snapshot.

---

## 16. Phase 1E Implementation Snapshot

- **Settings → MCP tab**: the MCP panel (now rendered by `McpSettingsPanel.tsx` inside the shared `SettingsView`) polls state/status/approvals/audit/setup plus listens to `mcp-state-changed`, and exposes:
  - Master **Enable local MCP** switch (off by default, reset off on launch) with status row: Disabled / Enabled, waiting for client / Enabled, waiting for client approval / Connected: token labels / Agent recording active (token label). Short-lived feedback uses the app-style neutral toast instead of inline green banners; approval/action accents use the app rose palette.
  - Disable MCP / Stop Agent Sessions and Stop Agent Recording actions plus Refresh and bridge/socket path display.
  - Create-token form: label, five scope switches using `ToggleSwitch` (metadata/screenshot/record_screen/record_audio/manage_recordings; audio off by default and metadata not forced), expiry choice (Never default, 24 hours, 7 days, 90 days, Session), generated with `create_mcp_token`.
  - One-time token reveal card with copy-token and copy-client-config buttons (`copy_text_to_clipboard` via arboard) using the bundled `lsr-mcp` bridge path and `LSR_MCP_TOKEN` env, a note on `LSR_MCP_TOKEN_FILE` 0600 files, and a warning that the token is shown once and treated as a password. Token plaintext lives only in component state until the reveal is closed; it is never placed in localStorage or logs.
  - Token list with label, session/persistent badge (`Persistent` for no-expiry tokens), scopes, created/last-used/expiry timestamps (`Never` shown for no-expiry tokens), approved-client summary and bridge path, plus inline-confirmed Rotate / Revoke / Revoke all actions. The one-time reveal card notes that the token remains manageable from the Tokens list below after closing. Rotate/revoke immediately kick matching sessions through existing server behavior.
  - Bounded audit viewer (newest first) with action/token label/target/outcome, color coding for errors/denials/forbidden/timeouts, and Clear. The last audit snapshot is cached in desktop state after disabling so it remains viewable while MCP is off.
  - Local-only help text (no network port, browser-tab limitation, signed bridge binding, kill switch, reset-off behavior).
- **Connection approval dialog**: `McpApprovalDialog.tsx` is globally mounted in `AnnotationStudio`, polls `get_mcp_pending_approvals`, listens to `mcp-state-changed`, and opens a centered modal above Settings when a first-use connection appears. It shows the token label, bridge path, signing identifier/designated requirement, parent process name/identifier, PID/UID, and a warning that approval binds the token to that bridge/client. Approve/Deny call `resolve_mcp_approval`; Escape/backdrop dismissal is disabled. When a pending approval exists, the Rust `on_change` callback brings the main window forward (`focus_main_window`), and the dialog also requests `show_main_window` on open.
- **Tray integration**: the tray icon uses id `main-tray` and its menu is rebuilt by `refresh_mcp_tray` with a disabled status item (`MCP: Off`, `MCP: Waiting for client`, `MCP: Connected (labels)`, `MCP: Approval needed (n)`, or `MCP: Agent recording (label)`), **Disable MCP / Stop Agent Sessions**, **Stop Agent Recording**, and **MCP Settings...** actions. Tooltip reflects status and the tray title shows `MCP` while connected or `MCP REC` during an agent recording. Refreshes happen on server state/audit callbacks (scheduled onto the main thread non-blockingly to avoid listener/event-loop deadlocks), enable/disable, token operations, recording start/stop/cancel/error, max-duration auto-stop, and quit cleanup.
- **Agent recording visibility and control**: MCP-started recordings open the floating recording pill positioned outside the capture region using the shared `recording_pill_position` helper. `RecordingPillView` queries `get_service_status` and shows an **Agent** badge when `recording_origin.kind === "agent"`; `RecorderPanel` also shows an **Agent controlled** badge in the active recording banner. Stopping/cancelling/revoking/disabling/max-duration closes the pill and guide, emits the existing recording events so the review workspace stays in sync, and updates the tray. The user can stop an agent recording from the pill, tray item, or Settings MCP tab. Screenshots emit an `app-toast` describing the target (`MCP agent captured a screenshot of ...`). User-initiated recordings remain protected from agent stop/cancel and display no agent badge.
- **Rust command/service additions**: `get_mcp_setup_info` returns the sibling bridge path, socket path, and app version; `copy_text_to_clipboard` copies text through arboard; `ServerStatus` includes `connected_labels` (from authenticated connections) for the Settings/tray status; `ServerHandle` is held behind `Arc` so tray/audit callbacks never run while the state mutex is locked; `stop_recording` and MCP enable/disable logic are shared helpers (`stop_recording_impl`, `set_mcp_enabled_impl`) used by commands and tray actions; quit cleanup takes the handle out before stopping to avoid callback locks. `on_change` now dispatches UI/tray updates via `run_on_main_thread` so server connection/listener threads never block the main thread.
- **Security invariants preserved**: MCP still defaults off and resets off each launch; tokens remain hash-only on disk; reveal card clears when closed; no plaintext token in settings/localStorage/audit/logs; the socket stays local-only; all agent actions still pass peer verification, approval binding, scope checks, rate limits, and audit; kill switch/revoke/quit closes sessions and stops agent work.
- **Remaining at Phase 1E (historical; superseded by later phases)**: final packaging/hardened-runtime/notarization verification and scripts, full README/docs setup walkthrough (client config examples, token file permissions, browser-tab limitation, revocation/kill switch), and a final security/UX audit pass. Windows named-pipe transport and bridge peer support landed after this snapshot.

---

## 17. Phase 1F Implementation Snapshot

- **Packaging/signing (`scripts/sign-macos-app.sh`)**: each nested executable (`Contents/MacOS/lsr-mcp`, `lsr-macos-recorder`, `lsr-macos-capture`) is signed explicitly with its expected code identifier (`lsr-mcp`, `lsr-macos-recorder`, `lsr-macos-capture`) under hardened runtime (`--options runtime`), then the app bundle is signed with hardened runtime and the nested identifiers are preserved. The script runs `codesign --verify --deep --strict`, verifies the app identifier `com.lazyscreenrecorder.desktop` and each nested identifier, verifies the hardened-runtime flag, rejects forbidden entitlements (`get-task-allow`, `disable-library-validation`, `allow-dyld-environment-variables`, debugger entitlement), and checks that nested code shares the app’s signing authority, team identifier when present, and certificate leaf/designated-requirement parity when applicable. Ad-hoc signing (`SIGN_IDENTITY=-`, used by CI) explicitly preserves the expected identifiers and hardened runtime; the script records that ad-hoc builds cannot satisfy MCP peer verification.
- **Notarization hook (`scripts/package-macos.sh`)**: after creating the DMG, optional notarization/stapling runs when signing is non-ad-hoc and either `NOTARY_PROFILE` or `APPLE_ID` + `APPLE_TEAM_ID` + `APPLE_APP_PASSWORD` is configured (`xcrun notarytool submit --wait`, `xcrun stapler staple`, `stapler validate`). Otherwise it clearly skips notarization; CI ad-hoc builds remain unsigned by Apple and document the TCC re-grant limitation.
- **Release helper integrity and dev-only cache**: `ensure_helper_binary` in `crates/media/src/macos_helper.rs` and `crates/capture/src/macos_window.rs` now verifies the bundled sibling helper before returning it, using `crates/core/src/macos_code_sign.rs` (`SecStaticCodeCreateWithPath`, `SecStaticCodeCheckValidity`, signing identifier, and certificate/team match against the app’s own signature; ad-hoc builds require valid signatures and identifiers on both app and helper). Release builds (`not(debug_assertions)`) never compile or execute helpers from the user-writable cache: if the bundled helper is missing or invalid they return a clean error. The existing `~/Library/Caches/LazyScreenRecorder/bin/` compile/cache path is compiled only in debug builds for local development. The MCP bridge remains verified by the Phase 1C peer verifier on connection (same identifier/certificate/path checks).
- **Documentation**: `README.md` now has a complete **Local MCP Control (macOS, opt-in)** section covering Settings → MCP, token creation/scopes/expiry, copyable client config with `LSR_MCP_TOKEN_FILE` (0600 file) or `LSR_MCP_TOKEN`, first-use approval binding, available tools, visible agent recording/screenshot indicators, revocation/kill switch, audit logging, local-only network isolation, browser-tab limitation, security boundaries, troubleshooting, and ad-hoc/Windows/Linux limitations. Packaging/CI notes document hardened runtime, nested signing/verification, optional notarization, and debug-only helper caching. Known Limitations and Settings/tray descriptions were updated.
- **Tests and verification performed**:
  - `crates/core` unit test verifies missing/unsigned helper paths are rejected by `macos_code_sign`.
  - A locally signed test binary successfully verified the installed bundled `lsr-macos-recorder`, `lsr-macos-capture`, and `lsr-mcp` via `verify_bundled_executable` (identifier + signature + certificate match).
  - `make build-app` with the local signing identity produces hardened-runtime (`flags=0x10000(runtime)`) app, recorder, capture, and bridge binaries with expected identifiers and matching `LazyScreenRecorder Local` certificate leaf requirements; `codesign --verify --deep --strict` passes.
  - Signing a temporary copy ad-hoc (`SIGN_IDENTITY=-`) passes the updated script with preserved identifiers and hardened runtime.
  - Installed `/Applications/LazyScreenRecorder.app` launches after the hardened-runtime signing change, with no MCP socket present while disabled.
  - `make test` stays green (workspace tests including core, mcp, services, media, capture; frontend typecheck/tests/build; Tauri `cargo check`).
- **Final boundaries/limitations**: Local MCP is implemented for macOS, Windows, and Linux, with Unix socket transport on macOS/Linux and a current-user named pipe on Windows. Remote/cloud MCP, browser-tab control, local UI automation, AI/OCR features, and agent save/export remain out of scope. Ad-hoc signed macOS builds (CI without a stable certificate) cannot use MCP because the app cannot prove bridge signing identity; they can still run capture helpers with integrity/identifier-verified bundled code. Windows bridge binaries are not yet code-signed in release installers.

---

## 18. Post-Phase 1 UI and Token Lifetime Polish

- **Scope switches**: the MCP token creation form now uses the shared `ToggleSwitch` component for all five scopes (`metadata`, `screenshot`, `record_screen`, `record_audio`, `manage_recordings`) instead of checkboxes, matching Settings → General. Audio remains off by default and at least one scope is still required.
- **Expiry choices**: token expiry options are now Never (default), 24 hours, 7 days, 90 days, and Session (until app quit or MCP disabled). The backend allows persistent tokens with no expiry (`expires_at: null`) and raises the maximum TTL to 90 days; persistent tokens, including never-expiring ones, remain salted-hash-only on disk and rotate/revoke immediately. Token list badges show Persistent, Expires, or Session and expiry text shows Never when applicable.
- **UI tone/toasts**: inline green success banners were removed from Settings → MCP. Short-lived feedback now uses a compact neutral dark toast matching the app's existing toast style. Status dots, audit success text, and the approval action use the app rose/neutral palette instead of emerald accents. The reveal card notes that the token stays manageable in the Tokens list below after it is closed.
- **Writing cleanup**: em dashes were removed from application UI strings, README, docs, and project guidance in favor of plain punctuation.
- **Tests added**: persistent never-expiring token create/reload/verify/rotate coverage and updated token lifetime bounds tests (`MAX_TTL_SECONDS` extended to 90 days; persistent tokens no longer require a TTL).
