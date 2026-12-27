.PHONY: test dev build-app build-dmg open-app clean

# Run all Rust workspace tests, frontend typecheck/tests/build, and Tauri check
test:
	cargo test --workspace
	cd apps/desktop && npm run typecheck && npm test && npm run build
	cd apps/desktop/src-tauri && cargo check

# Run in Tauri live-reload dev mode (opens native desktop window + menu bar tray)
dev:
	cd apps/desktop && npm run tauri dev

# Optional: pass DEV_SIGN_IDENTITY="LazyScreenRecorder Dev" to sign with a Keychain identity
# (needed if you want macOS TCC permissions to persist across rebuilds). Empty = ad-hoc sign to avoid
# blocking on Keychain/SecurityAgent prompts.
DEV_SIGN_IDENTITY ?=

# Build a real standalone macOS .app bundle (fast local test without DMG overhead)
build-app:
	cd apps/desktop && npx tauri build --bundles app
	@echo "Compiling bundled macOS ScreenCaptureKit/VideoToolbox helper..."
	@mkdir -p apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app/Contents/MacOS
	swiftc -O -target "$$(uname -m)-apple-macos13.0" crates/media/native/macos_recorder.swift \
		-o apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app/Contents/MacOS/lsr-macos-recorder \
		-framework AVFoundation -framework CoreGraphics -framework CoreMedia \
		-framework CoreVideo -framework ScreenCaptureKit -framework VideoToolbox
	@if [ -n "$(DEV_SIGN_IDENTITY)" ] && security find-identity -p codesigning | grep -q "$(DEV_SIGN_IDENTITY)"; then \
		echo "Signing LazyScreenRecorder.app with $(DEV_SIGN_IDENTITY)..."; \
		codesign --force --deep --sign "$(DEV_SIGN_IDENTITY)" apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app; \
	else \
		echo "Ad-hoc signing LazyScreenRecorder.app..."; \
		codesign --force --deep --sign - apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app; \
	fi

# Build a distributable macOS DMG installer into dist/
build-dmg:
	OUT_DIR="$(CURDIR)/dist" SIGN_IDENTITY="$(if $(DEV_SIGN_IDENTITY),$(DEV_SIGN_IDENTITY),-)" ./scripts/package-macos.sh

# Build and launch the standalone macOS .app bundle (restarting any older running instance)
open-app: build-app
	@pkill -x lazyscreenrecorder-desktop 2>/dev/null || true
	@pkill -x lsr-macos-recorder 2>/dev/null || true
	@sleep 0.4
	open apps/desktop/src-tauri/target/release/bundle/macos/LazyScreenRecorder.app
