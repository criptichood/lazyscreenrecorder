.PHONY: test dev build-app open-app clean

# Run all Rust workspace tests, frontend typecheck/tests/build, and Tauri check
test:
	cargo test --workspace
	cd apps/desktop && npm run typecheck && npm test && npm run build
	cd apps/desktop/src-tauri && cargo check

# Run in Tauri live-reload dev mode (opens native desktop window + menu bar tray)
dev:
	cd apps/desktop && npm run tauri dev

DEV_SIGN_IDENTITY ?= LazyScreenRecorder Dev

# Build a real standalone macOS .app bundle (fast local test without DMG overhead)
# Automatically signs with DEV_SIGN_IDENTITY if present in Keychain so macOS TCC permissions persist across rebuilds.
build-app:
	cd apps/desktop && npx tauri build --bundles app
	@echo "Compiling bundled macOS ScreenCaptureKit/VideoToolbox helper..."
	swiftc -O crates/media/native/macos_recorder.swift \
		-o apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app/Contents/MacOS/lsr-macos-recorder \
		-framework AVFoundation -framework CoreGraphics -framework CoreMedia \
		-framework CoreVideo -framework ScreenCaptureKit -framework VideoToolbox
	@if security find-identity -p codesigning | grep -q "$(DEV_SIGN_IDENTITY)"; then \
		echo "Signing LazyScreenRecorder.app with $(DEV_SIGN_IDENTITY)..."; \
		codesign --force --deep --sign "$(DEV_SIGN_IDENTITY)" apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app; \
	else \
		echo "Note: '$(DEV_SIGN_IDENTITY)' signing identity not found; bundle remains ad-hoc signed."; \
	fi

# Build and launch the standalone macOS .app bundle (restarting any older running instance)
open-app: build-app
	@pkill -x lazyscreenrecorder-desktop 2>/dev/null || true
	@pkill -x lsr-macos-recorder 2>/dev/null || true
	@sleep 0.4
	open apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app
