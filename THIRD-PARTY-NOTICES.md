# Third-Party Notices

LazyScreenRecorder bundles third-party components with their own licenses.

## FFmpeg (Windows and Linux)

LazyScreenRecorder Windows and Linux installers include a separate static FFmpeg executable staged from a pinned FFmpeg-Builds GPL release. The executable is run as a separate process and is not linked into the Rust application.

- Project: [FFmpeg](https://ffmpeg.org/)
- Source: [FFmpeg/FFmpeg](https://github.com/FFmpeg/FFmpeg)
- Release line: `n9.1-70-g8012bd6348`
- Source commit: [8012bd6348](https://github.com/FFmpeg/FFmpeg/commit/8012bd6348)
- Build provider: [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds)
- Build release tag: `autobuild-2026-12-31-12-43`
- Windows asset: `ffmpeg-n9.1-70-g8012bd6348-win64-gpl-9.1.zip`
- Linux asset: `ffmpeg-n9.1-70-g8012bd6348-linux64-gpl-9.1.tar.xz`
- CI staging script: `scripts/stage-ffmpeg.sh` (pinned URLs with SHA-256 verification)
- License: GPLv3 for the FFmpeg GPL build with libx264 and included dependencies
- Included license files (bundled under the app resource directory `licenses/`):
  - `licenses/THIRD-PARTY-NOTICES.md`
  - `licenses/FFmpeg-COPYING.GPLv3.txt` (source: [FFmpeg COPYING.GPLv3](https://github.com/FFmpeg/FFmpeg/blob/n9.1/COPYING.GPLv3))
  - `licenses/BtbN-FFmpeg-Builds-LICENSE.txt` (source: [FFmpeg-Builds LICENSE](https://github.com/BtbN/FFmpeg-Builds/blob/master/LICENSE))

The FFmpeg-Builds GPL variant includes additional libraries governed by their own licenses. See the [FFmpeg-Builds scripts directory](https://github.com/BtbN/FFmpeg-Builds/tree/master/scripts.d) for the bundled dependency list and corresponding license references.

The corresponding source for FFmpeg is available at the [FFmpeg repository](https://github.com/FFmpeg/FFmpeg/tree/8012bd6348) and the build scripts at [FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds). For a copy of the corresponding source or build scripts, contact [hello@criptichood.com](mailto:hello@criptichood.com).

macOS builds do not bundle FFmpeg. They use the native ScreenCaptureKit and VideoToolbox helpers.
