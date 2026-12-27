.PHONY: test dev build-app build-dmg open-app clean

# Run all Rust workspace tests, frontend typecheck/tests/build, and Tauri check
test:
	cargo test --workspace
	cd apps/desktop && npm run typecheck && npm test && npm run build
	cd apps/desktop/src-tauri && cargo check

# Run in Tauri live-reload dev mode (opens native desktop window + menu bar tray)
dev:
	cd apps/desktop && npm run tauri dev

DEV_SIGN_IDENTITY ?= LazyScreenRecorder Local

# Build a real standalone macOS .app bundle (fast local test without DMG overhead)
build-app:
	cd apps/desktop && npx tauri build --bundles app
	@echo "Compiling bundled macOS ScreenCaptureKit helpers..."
	@mkdir -p apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app/Contents/MacOS
	swiftc -O -target "$$(uname -m)-apple-macos13.0" crates/media/native/macos_recorder.swift \
		-o apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app/Contents/MacOS/lsr-macos-recorder \
		-framework AVFoundation -framework CoreGraphics -framework CoreMedia \
		-framework CoreVideo -framework ScreenCaptureKit -framework VideoToolbox
	swiftc -O -target "$$(uname -m)-apple-macos13.0" crates/capture/native/macos_capture.swift \
		-o apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app/Contents/MacOS/lsr-macos-capture \
		-framework AppKit -framework CoreGraphics -framework CoreImage \
		-framework ImageIO -framework ScreenCaptureKit -framework UniformTypeIdentifiers
	@echo "Building bundled MCP bridge..."
	cargo build --release -p lsr-mcp --bin lsr-mcp
	cp target/release/lsr-mcp apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app/Contents/MacOS/lsr-mcp
	DEV_SIGN_IDENTITY="$(DEV_SIGN_IDENTITY)" ./scripts/sign-macos-app.sh apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app

# Build a distributable macOS DMG installer into dist/
build-dmg:
	OUT_DIR="$(CURDIR)/dist" DEV_SIGN_IDENTITY="$(DEV_SIGN_IDENTITY)" ./scripts/package-macos.sh

# Build and launch the standalone macOS .app bundle (restarting any older running instance)
open-app: build-app
	@pkill -x lazyscreenrecorder-desktop 2>/dev/null || true
	@pkill -x lsr-macos-recorder 2>/dev/null || true
	@pkill -x lsr-mcp 2>/dev/null || true
	@sleep 0.4
	open apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app
