import Foundation
@preconcurrency import AVFoundation
import Accelerate
import CoreGraphics
import CoreMedia
import CoreVideo
import ScreenCaptureKit
import VideoToolbox

struct RectConfig: Codable {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
}

struct RecorderJobConfig: Codable {
    let display_id: UInt32
    let crop_rect: RectConfig?
    let output_width: Int
    let output_height: Int
    let fps: Int
    let bitrate_mbps: Int
    let capture_mic: Bool
    let mic_device_id: String?
    let mic_gain: Double?
    let voice_limiter: Bool?
    let capture_system_audio: Bool
    let show_cursor: Bool
    let video_path: String
    let separate_audio_path: String?
    let separate_audio_format: String? // "m4a" or "wav"
    let exclude_bundle_id: String?
    let mouse_follow: Bool?
}

struct FollowKeyframe: Codable {
    /// Seconds on the master recording timeline (0 = first recorded frame).
    let t: Double
    /// Normalized horizontal position of the 9:16 portrait crop in [0.0, 1.0].
    let pos: Double
}

struct FollowMotionFile: Codable {
    let version: Int
    let master_width: Int
    let master_height: Int
    let mobile_width: Int
    let keyframes: [FollowKeyframe]
}

/// Fraction of the 9:16 crop width on each side of center that the cursor can roam
/// freely before the portrait crop starts panning. 0.36 keeps the central 72% of the
/// portrait frame calm so small movements don't whip the view around.
let followDeadZoneHalfWidth = 0.36
/// Exponential smoothing rate (1/s) for crop panning (~150ms time constant).
let followSmoothingRate = 6.5
/// Maximum normalized crop travel per second (soft speed limit for big cursor jumps).
let followMaxSpeed = 1.8

/// Initial crop position that centers the cursor inside the portrait frame.
func initialFollowPosition(cursorU: Double, portraitFrac: Double) -> Double {
    let clampedU = min(1.0, max(0.0, cursorU))
    let slack = max(1e-6, 1.0 - portraitFrac)
    let left = clampedU - portraitFrac * 0.5
    return min(1.0, max(0.0, left / slack))
}

/// Dead-zone camera follow: the cursor moves freely inside a central breathing zone
/// (no panning). Only when it approaches the crop edge (~72% of center-to-edge) does
/// the crop pan, keeping the cursor near that edge rather than pinned dead-center.
func nextFollowPosition(
    current: Double,
    cursorU: Double,
    portraitFrac: Double,
    dt: Double,
    paused: Bool
) -> Double {
    let pos = min(1.0, max(0.0, current))
    if paused { return pos }
    let clampedU = min(1.0, max(0.0, cursorU))
    let frac = max(1e-6, portraitFrac)
    let slack = max(1e-6, 1.0 - frac)
    let cropLeft = pos * slack
    let relative = (clampedU - cropLeft) / frac
    let rightEdge = 0.5 + followDeadZoneHalfWidth
    let leftEdge = 0.5 - followDeadZoneHalfWidth

    var target = pos
    if relative > rightEdge {
        target = (clampedU - frac * rightEdge) / slack
    } else if relative < leftEdge {
        target = (clampedU - frac * leftEdge) / slack
    }
    target = min(1.0, max(0.0, target))

    let stepDt = max(dt, 1.0 / 240.0)
    let alpha = 1.0 - exp(-stepDt * followSmoothingRate)
    var next = pos + (target - pos) * alpha
    let maxDelta = followMaxSpeed * stepDt
    if next > pos + maxDelta { next = pos + maxDelta }
    if next < pos - maxDelta { next = pos - maxDelta }
    return min(1.0, max(0.0, next))
}

struct DualExportJobConfig: Codable {
    let master_path: String
    let desktop_output_path: String
    let mobile_output_path: String
    let desktop_crop: RectConfig
    let desktop_width: Int
    let desktop_height: Int
    let mobile_crop: RectConfig
    let mobile_width: Int
    let mobile_height: Int
    let fps: Int
    let master_width: Int?
    let mobile_motion_path: String?
}

struct AudioDeviceOut: Codable {
    let id: String
    let name: String
    let manufacturer: String
    let is_default: Bool
}

struct EncoderCapOut: Codable {
    let kind: String
    let display_name: String
    let codec: String
    let hardware_accelerated: Bool
    let zero_copy: Bool
    let available: Bool
}

func emitJSON<T: Encodable>(_ obj: T) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(obj), let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

func emitEvent(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

/// Write a flushed diagnostic line to stderr. `macos_helper.rs` drains stderr into
/// ~/Library/Caches/LazyScreenRecorder/recorder_last.log so encoder failures are never silent.
func logDiagnostic(_ message: String) {
    fputs("[LSR] \(message)\n", stderr)
    fflush(stderr)
}

/// Format an NSError including domain, code, userInfo, and the full underlying-error chain.
func describeError(_ error: Error?, depth: Int = 0) -> String {
    guard let error = error else { return "nil" }
    let ns = error as NSError
    var parts: [String] = [
        "domain=\(ns.domain)",
        "code=\(ns.code)",
        "desc=\(ns.localizedDescription)",
    ]
    if let reason = ns.localizedFailureReason, !reason.isEmpty {
        parts.append("reason=\(reason)")
    }
    if let suggestion = ns.localizedRecoverySuggestion, !suggestion.isEmpty {
        parts.append("suggestion=\(suggestion)")
    }
    if depth < 4 {
        if let underlying = ns.userInfo[NSUnderlyingErrorKey] as? Error {
            parts.append("underlying={\(describeError(underlying, depth: depth + 1))}")
        }
        if let osStatus = ns.userInfo["NSOSStatusErrorDomain"] {
            parts.append("osStatus=\(osStatus)")
        }
        // Preserve useful AVFoundation diagnostic keys without dumping huge binary blobs.
        for (key, value) in ns.userInfo where key != NSUnderlyingErrorKey {
            let keyStr = String(describing: key)
            if keyStr.contains("Error") || keyStr.contains("Status") || keyStr.contains("Code") {
                let valStr = String(describing: value)
                if valStr.count <= 400 {
                    parts.append("\(keyStr)=\(valStr)")
                }
            }
        }
    }
    return parts.joined(separator: " ")
}

func timeSeconds(_ time: CMTime) -> Double {
    time.isValid ? CMTimeGetSeconds(time) : -1.0
}

func pixelFormatFourCC(_ format: OSType) -> String {
    let bytes: [UInt8] = [
        UInt8((format >> 24) & 0xff),
        UInt8((format >> 16) & 0xff),
        UInt8((format >> 8) & 0xff),
        UInt8(format & 0xff),
    ]
    return String(bytes: bytes, encoding: .ascii) ?? String(format: "0x%08x", format)
}

func listMics() {
    let defaultId = AVCaptureDevice.default(for: .audio)?.uniqueID
    let deviceTypes: [AVCaptureDevice.DeviceType]
    if #available(macOS 14.0, *) {
        deviceTypes = [.microphone, .external]
    } else {
        deviceTypes = [.builtInMicrophone, .externalUnknown]
    }
    let discovery = AVCaptureDevice.DiscoverySession(
        deviceTypes: deviceTypes,
        mediaType: .audio,
        position: .unspecified
    )
    let devices = discovery.devices.map { d in
        AudioDeviceOut(
            id: d.uniqueID,
            name: d.localizedName,
            manufacturer: d.manufacturer,
            is_default: d.uniqueID == defaultId
        )
    }
    emitJSON(devices)
}

func probeEncoders() {
    var hasH264Hw = false
    var hasH264Sw = true
    var listRef: CFArray?
    if VTCopyVideoEncoderList(nil, &listRef) == noErr,
       let list = listRef as? [[String: Any]] {
        for item in list {
            let codec = item[kVTVideoEncoderList_CodecName as String] as? String ?? ""
            let isHw = (item[kVTVideoEncoderList_IsHardwareAccelerated as String] as? Bool) ?? false
            if codec.contains("264") && isHw {
                hasH264Hw = true
            }
            if codec.contains("264") && !isHw {
                hasH264Sw = true
            }
        }
    }
    let caps = [
        EncoderCapOut(
            kind: "video_toolbox_hw",
            display_name: "VideoToolbox H.264 (Hardware)",
            codec: "h264",
            hardware_accelerated: true,
            zero_copy: true,
            available: hasH264Hw
        ),
        EncoderCapOut(
            kind: "video_toolbox_sw",
            display_name: "VideoToolbox H.264 (Software)",
            codec: "h264",
            hardware_accelerated: false,
            zero_copy: false,
            available: hasH264Sw
        ),
    ]
    emitJSON(caps)
}

/// Compute true format-aware RMS level (0.0..1.0 mapped logarithmically from -55 dBFS to -3 dBFS)
/// and raw dBFS value. Handles Float32, Int16, and Int32 PCM buffers accurately.
func computeNormalizedAudioLevel(from sampleBuffer: CMSampleBuffer, gain: Float = 1.0) -> (level: Float, db: Float) {
    guard let fmt = CMSampleBufferGetFormatDescription(sampleBuffer),
          let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(fmt),
          let blockBuf = CMSampleBufferGetDataBuffer(sampleBuffer) else {
        return (0, -60)
    }
    let asbd = asbdPtr.pointee
    var contiguousLength = 0
    var dataPtr: UnsafeMutablePointer<Int8>?
    guard CMBlockBufferGetDataPointer(blockBuf, atOffset: 0, lengthAtOffsetOut: &contiguousLength, totalLengthOut: nil, dataPointerOut: &dataPtr) == kCMBlockBufferNoErr,
          let ptr = dataPtr, contiguousLength >= 4 else {
        return (0, -60)
    }

    let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
    let bits = Int(asbd.mBitsPerChannel)
    var sumSq: Double = 0
    var count = 0

    if isFloat && bits == 32 {
        let total = min(contiguousLength / 4, 2048)
        let fptr = UnsafeRawPointer(ptr).assumingMemoryBound(to: Float.self)
        for i in 0..<total {
            let s = Double(fptr[i]) * Double(gain)
            if s.isFinite {
                sumSq += s * s
                count += 1
            }
        }
    } else if !isFloat && bits == 16 {
        let total = min(contiguousLength / 2, 2048)
        let iptr = UnsafeRawPointer(ptr).assumingMemoryBound(to: Int16.self)
        for i in 0..<total {
            let s = (Double(iptr[i]) / 32768.0) * Double(gain)
            sumSq += s * s
            count += 1
        }
    } else if !isFloat && bits == 32 {
        let total = min(contiguousLength / 4, 2048)
        let iptr = UnsafeRawPointer(ptr).assumingMemoryBound(to: Int32.self)
        for i in 0..<total {
            let s = (Double(iptr[i]) / 2147483648.0) * Double(gain)
            sumSq += s * s
            count += 1
        }
    }

    guard count > 0 else { return (0, -60) }
    let rms = sqrt(sumSq / Double(count))
    let db = Float(20.0 * log10(max(rms, 1e-6)))
    // Map -55 dBFS .. -3 dBFS linearly onto 0.0 .. 1.0 for natural vocal response
    let minDb: Float = -55.0
    let maxDb: Float = -3.0
    let normalized = max(0.0, min(1.0, (db - minDb) / (maxDb - minDb)))
    return (normalized, max(-60.0, min(0.0, db)))
}

final class MicMonitorEngine: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "com.lazyscreenrecorder.micmonitor")
    var session: AVCaptureSession?
    var smoothedLevel: Float = 0
    var latestDb: Float = -60
    var gain: Float
    var timer: DispatchSourceTimer?

    init(gain: Float) {
        self.gain = gain
    }

    func start(deviceId: String?) throws {
        let sess = AVCaptureSession()
        let device: AVCaptureDevice?
        if let wanted = deviceId, !wanted.isEmpty {
            device = AVCaptureDevice(uniqueID: wanted) ?? AVCaptureDevice.default(for: .audio)
        } else {
            device = AVCaptureDevice.default(for: .audio)
        }
        guard let mic = device else {
            throw NSError(domain: "LSR", code: 20, userInfo: [NSLocalizedDescriptionKey: "No microphone found"])
        }
        let input = try AVCaptureDeviceInput(device: mic)
        if sess.canAddInput(input) { sess.addInput(input) }
        let output = AVCaptureAudioDataOutput()
        output.setSampleBufferDelegate(self, queue: queue)
        if sess.canAddOutput(output) { sess.addOutput(output) }
        sess.startRunning()
        self.session = sess

        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + .milliseconds(65), repeating: .milliseconds(65))
        t.setEventHandler { [weak self] in
            guard let self = self else { return }
            emitEvent([
                "type": "mic_level",
                "level": self.smoothedLevel,
                "db": self.latestDb,
            ])
            self.smoothedLevel *= 0.82
        }
        t.resume()
        self.timer = t
    }

    func stop() {
        timer?.cancel()
        timer = nil
        session?.stopRunning()
        session = nil
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        let (lvl, db) = computeNormalizedAudioLevel(from: sampleBuffer, gain: gain)
        // Fast attack, smooth decay
        smoothedLevel = lvl > smoothedLevel ? (smoothedLevel * 0.35 + lvl * 0.65) : (smoothedLevel * 0.8 + lvl * 0.2)
        latestDb = db
    }
}

func rebaseSampleBuffer(_ sampleBuffer: CMSampleBuffer, offset: CMTime) -> CMSampleBuffer? {
    if offset == .zero { return sampleBuffer }
    var count: CMItemCount = 0
    CMSampleBufferGetSampleTimingInfoArray(sampleBuffer, entryCount: 0, arrayToFill: nil, entriesNeededOut: &count)
    guard count > 0 else { return sampleBuffer }
    var timings = Array(repeating: CMSampleTimingInfo(), count: count)
    CMSampleBufferGetSampleTimingInfoArray(sampleBuffer, entryCount: count, arrayToFill: &timings, entriesNeededOut: nil)
    for i in 0..<count {
        if timings[i].presentationTimeStamp.isValid {
            timings[i].presentationTimeStamp = CMTimeSubtract(timings[i].presentationTimeStamp, offset)
        }
        if timings[i].decodeTimeStamp.isValid {
            timings[i].decodeTimeStamp = CMTimeSubtract(timings[i].decodeTimeStamp, offset)
        }
    }
    var copy: CMSampleBuffer?
    let status = CMSampleBufferCreateCopyWithNewTiming(
        allocator: kCFAllocatorDefault,
        sampleBuffer: sampleBuffer,
        sampleTimingEntryCount: count,
        sampleTimingArray: &timings,
        sampleBufferOut: &copy
    )
    return status == noErr ? copy : sampleBuffer
}

@available(macOS 13.0, *)
final class ScreenRecorderEngine: NSObject, SCStreamOutput, SCStreamDelegate, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
    let config: RecorderJobConfig
    let writerQueue = DispatchQueue(label: "com.lazyscreenrecorder.writer")
    let audioQueue = DispatchQueue(label: "com.lazyscreenrecorder.mic")

    var stream: SCStream?
    var micSession: AVCaptureSession?
    var assetWriter: AVAssetWriter?
    var videoInput: AVAssetWriterInput?
    var pixelBufferAdaptor: AVAssetWriterInputPixelBufferAdaptor?
    var sysAudioInput: AVAssetWriterInput?
    var micAudioInput: AVAssetWriterInput?

    var sepAudioWriter: AVAssetWriter?
    var sepAudioInput: AVAssetWriterInput?

    var sessionStarted = false
    var firstPTS: CMTime = .invalid
    var lastVideoPTS: CMTime = .invalid
    var lastAppendedVideoPTS: CMTime = .invalid
    var lastSysAudioPTS: CMTime = .invalid
    var lastMicAudioPTS: CMTime = .invalid
    var writerFailureReason: String? = nil
    var reportedFatalError = false
    var isPaused = false
    var isStopping = false
    var pauseStartedAt: CMTime = .invalid
    var totalPausedOffset: CMTime = .zero
    var droppedFrames: UInt64 = 0
    var droppedSysAudioBuffers: UInt64 = 0
    var droppedMicAudioBuffers: UInt64 = 0
    var videoFramesSeen: UInt64 = 0
    var videoFramesAppended: UInt64 = 0
    var sysAudioBuffersAppended: UInt64 = 0
    var micAudioBuffersAppended: UInt64 = 0
    var expectedVideoWidth = 0
    var expectedVideoHeight = 0
    var dimensionMismatchCount: UInt64 = 0
    var loggedDimensionMismatch = false
    var mouseFollowEnabled = false
    var followPaused = false
    var sourceLogicalRect: CGRect = .zero
    var masterMobileWidth = 0
    var followPosition01: Double = 0.5
    var followInitialized = false
    var followTimeline: [FollowKeyframe] = []
    var followLastTimelineTime: Double = -1
    var followLastSampleTime: Double = 0
    var followLastEmitWall: Double = 0
    var followLastEmittedOffset: Double = 99
    var latestMicLevel: Float = 0
    var latestSysLevel: Float = 0
    var isMicMuted = false
    var activeEncoderName = "VideoToolbox H.264 (Hardware)"
    var startWallClock = Date()
    var pauseWallClock: Date? = nil
    var totalPausedWallSecs: Double = 0
    var telemetryTimer: DispatchSourceTimer?

    init(config: RecorderJobConfig) {
        self.config = config
    }

    func start() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == config.display_id }) ?? content.displays.first else {
            throw NSError(domain: "LSR", code: 1, userInfo: [NSLocalizedDescriptionKey: "Display not found"])
        }

        let excludedApps = content.applications.filter { app in
            if let bid = config.exclude_bundle_id, app.bundleIdentifier == bid {
                return true
            }
            return app.processID == ProcessInfo.processInfo.processIdentifier
        }
        let filter = SCContentFilter(display: display, excludingApplications: excludedApps, exceptingWindows: [])

        let outW = max(2, config.output_width & ~1)
        let outH = max(2, config.output_height & ~1)
        expectedVideoWidth = outW
        expectedVideoHeight = outH
        mouseFollowEnabled = config.mouse_follow == true
        masterMobileWidth = max(2, min(outW, (Int((Double(outH) * 9.0 / 16.0).rounded())) & ~1))
        if mouseFollowEnabled {
            let displayBounds = CGDisplayBounds(config.display_id)
            if let crop = config.crop_rect {
                sourceLogicalRect = CGRect(
                    x: displayBounds.origin.x + CGFloat(crop.x),
                    y: displayBounds.origin.y + CGFloat(crop.y),
                    width: CGFloat(max(1, crop.width)),
                    height: CGFloat(max(1, crop.height))
                )
            } else if displayBounds.width > 1 && displayBounds.height > 1 {
                sourceLogicalRect = displayBounds
            } else {
                sourceLogicalRect = CGRect(x: 0, y: 0, width: CGFloat(outW), height: CGFloat(outH))
            }
            try? FileManager.default.removeItem(at: followSidecarURL())
        }

        let streamConfig = SCStreamConfiguration()
        streamConfig.width = outW
        streamConfig.height = outH
        streamConfig.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, config.fps)))
        streamConfig.showsCursor = config.show_cursor
        streamConfig.pixelFormat = kCVPixelFormatType_32BGRA
        streamConfig.colorSpaceName = CGColorSpace.itur_709
        streamConfig.queueDepth = 6
        // When sourceRect crops a Retina display, ensure SCStream scales the cropped
        // image to our requested output dimensions instead of leaving native-size frames.
        streamConfig.scalesToFit = true
        streamConfig.capturesAudio = config.capture_system_audio
        streamConfig.sampleRate = 48000
        streamConfig.channelCount = 2

        if let crop = config.crop_rect {
            streamConfig.sourceRect = CGRect(x: crop.x, y: crop.y, width: crop.width, height: crop.height)
        }

        logDiagnostic("starting recording display=\(config.display_id) crop=\(String(describing: config.crop_rect)) out=\(outW)x\(outH) fps=\(config.fps) bitrate=\(config.bitrate_mbps)Mbps sysAudio=\(config.capture_system_audio) mic=\(config.capture_mic) separateAudio=\(config.separate_audio_path != nil) mouseFollow=\(mouseFollowEnabled) sourceLogicalRect=\(sourceLogicalRect) mobileWidth=\(masterMobileWidth)")

        let videoURL = URL(fileURLWithPath: config.video_path)
        try? FileManager.default.removeItem(at: videoURL)
        let writer = try AVAssetWriter(outputURL: videoURL, fileType: .mp4)
        // Crash-safe fragmented MP4 every 5 seconds (plenty of interleaving headroom for
        // video + system audio + external USB mic clocks while still flushing continuously to disk).
        writer.movieFragmentInterval = CMTime(seconds: 5, preferredTimescale: 600)

        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: outW,
            AVVideoHeightKey: outH,
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
            ],
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: max(2, config.bitrate_mbps) * 1_000_000,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoMaxKeyFrameIntervalKey: max(30, config.fps * 2),
                AVVideoMaxKeyFrameIntervalDurationKey: 2,
                AVVideoExpectedSourceFrameRateKey: config.fps,
                // Real-time fragmented MP4 + VideoToolbox: disable B-frame reordering so
                // DTS == PTS and fragment boundaries never have to wait on reordered frames.
                // Apple explicitly recommends NO for real-time capture sources.
                AVVideoAllowFrameReorderingKey: false,
            ],
        ]

        let vInput = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        vInput.expectsMediaDataInRealTime = true
        guard writer.canAdd(vInput) else {
            throw NSError(domain: "LSR", code: 2, userInfo: [NSLocalizedDescriptionKey: "Cannot add video input to AVAssetWriter"])
        }
        writer.add(vInput)
        self.videoInput = vInput
        self.pixelBufferAdaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: vInput,
            sourcePixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey as String: outW,
                kCVPixelBufferHeightKey as String: outH,
                kCVPixelBufferIOSurfacePropertiesKey as String: [:],
            ]
        )

        if config.capture_system_audio {
            let sysSettings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 48000,
                AVNumberOfChannelsKey: 2,
                AVEncoderBitRateKey: 192_000,
            ]
            let sInput = AVAssetWriterInput(mediaType: .audio, outputSettings: sysSettings)
            sInput.expectsMediaDataInRealTime = true
            if writer.canAdd(sInput) {
                writer.add(sInput)
                self.sysAudioInput = sInput
            }
        }

        if config.capture_mic {
            let micSettings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 48000,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 128_000,
            ]
            let mInput = AVAssetWriterInput(mediaType: .audio, outputSettings: micSettings)
            mInput.expectsMediaDataInRealTime = true
            if writer.canAdd(mInput) {
                writer.add(mInput)
                self.micAudioInput = mInput
            }
        }

        // Optional standalone audio file for fast transcription / Whisper
        if let sepPath = config.separate_audio_path, (config.capture_mic || config.capture_system_audio) {
            let sepURL = URL(fileURLWithPath: sepPath)
            try? FileManager.default.removeItem(at: sepURL)
            let isWav = (config.separate_audio_format ?? "m4a").lowercased() == "wav"
            let sepType: AVFileType = isWav ? .wav : .m4a
            let sepWriter = try AVAssetWriter(outputURL: sepURL, fileType: sepType)
            let sepSettings: [String: Any] = isWav
                ? [
                    AVFormatIDKey: kAudioFormatLinearPCM,
                    AVSampleRateKey: 48000,
                    AVNumberOfChannelsKey: 1,
                    AVLinearPCMBitDepthKey: 16,
                    AVLinearPCMIsFloatKey: false,
                    AVLinearPCMIsBigEndianKey: false,
                    AVLinearPCMIsNonInterleaved: false,
                ]
                : [
                    AVFormatIDKey: kAudioFormatMPEG4AAC,
                    AVSampleRateKey: 48000,
                    AVNumberOfChannelsKey: 1,
                    AVEncoderBitRateKey: 128_000,
                ]
            let sepIn = AVAssetWriterInput(mediaType: .audio, outputSettings: sepSettings)
            sepIn.expectsMediaDataInRealTime = true
            if sepWriter.canAdd(sepIn) {
                sepWriter.add(sepIn)
                sepWriter.startWriting()
                self.sepAudioWriter = sepWriter
                self.sepAudioInput = sepIn
            }
        }

        guard writer.startWriting() else {
            logDiagnostic("startWriting() failed error={\(describeError(writer.error))}")
            throw NSError(domain: "LSR", code: 3, userInfo: [NSLocalizedDescriptionKey: writer.error?.localizedDescription ?? "Failed to start AVAssetWriter"])
        }
        self.assetWriter = writer

        let scStream = SCStream(filter: filter, configuration: streamConfig, delegate: self)
        try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: writerQueue)
        if config.capture_system_audio {
            try scStream.addStreamOutput(self, type: .audio, sampleHandlerQueue: writerQueue)
        }
        self.stream = scStream

        if config.capture_mic {
            try startMicrophoneCapture()
        }

        try await scStream.startCapture()
        self.startWallClock = Date()
        startTelemetryTimer()

        emitEvent([
            "type": "started",
            "active_encoder": activeEncoderName,
            "video_path": config.video_path,
        ])
    }

    func startMicrophoneCapture() throws {
        let session = AVCaptureSession()
        let device: AVCaptureDevice?
        if let wantedId = config.mic_device_id, !wantedId.isEmpty {
            device = AVCaptureDevice(uniqueID: wantedId) ?? AVCaptureDevice.default(for: .audio)
        } else {
            device = AVCaptureDevice.default(for: .audio)
        }
        guard let mic = device else { return }

        let input = try AVCaptureDeviceInput(device: mic)
        if session.canAddInput(input) {
            session.addInput(input)
        }
        let output = AVCaptureAudioDataOutput()
        // Deliver mic buffers directly onto writerQueue to eliminate cross-queue PTS lag
        // against movieFragmentInterval boundaries.
        output.setSampleBufferDelegate(self, queue: writerQueue)
        if session.canAddOutput(output) {
            session.addOutput(output)
        }
        session.startRunning()
        self.micSession = session
    }

    func emitTelemetryNow() {
        let elapsedMs: UInt64
        if self.isPaused, let pStart = self.pauseWallClock {
            let activeSecs = max(0, pStart.timeIntervalSince(self.startWallClock) - self.totalPausedWallSecs)
            elapsedMs = UInt64(activeSecs * 1000.0)
        } else {
            let activeSecs = max(0, Date().timeIntervalSince(self.startWallClock) - self.totalPausedWallSecs)
            elapsedMs = UInt64(activeSecs * 1000.0)
        }
        emitEvent([
            "type": "telemetry",
            "phase": self.isPaused ? "paused" : "recording",
            "elapsed_ms": elapsedMs,
            "mic_level": self.isMicMuted ? 0.0 : self.latestMicLevel,
            "system_level": self.latestSysLevel,
            "mic_muted": self.isMicMuted,
            "mouse_follow": self.mouseFollowEnabled,
            "mouse_follow_paused": self.followPaused,
            "dropped_frames": self.droppedFrames,
            "active_encoder": self.activeEncoderName,
        ])
    }

    func startTelemetryTimer() {
        let timer = DispatchSource.makeTimerSource(queue: writerQueue)
        timer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100))
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            self.emitTelemetryNow()
            self.latestMicLevel *= 0.78
            self.latestSysLevel *= 0.78
        }
        timer.resume()
        self.telemetryTimer = timer
    }

    func pause() {
        writerQueue.async { [weak self] in
            guard let self = self, !self.isPaused else { return }
            self.isPaused = true
            self.pauseStartedAt = CMClockGetTime(CMClockGetHostTimeClock())
            self.pauseWallClock = Date()
            self.emitTelemetryNow()
        }
    }

    func resume() {
        writerQueue.async { [weak self] in
            guard let self = self, self.isPaused else { return }
            if self.pauseStartedAt.isValid {
                let nowHost = CMClockGetTime(CMClockGetHostTimeClock())
                let delta = CMTimeSubtract(nowHost, self.pauseStartedAt)
                if CMTimeGetSeconds(delta) > 0 {
                    self.totalPausedOffset = CMTimeAdd(self.totalPausedOffset, delta)
                }
                self.pauseStartedAt = .invalid
            }
            if let pStart = self.pauseWallClock {
                self.totalPausedWallSecs += max(0, Date().timeIntervalSince(pStart))
                self.pauseWallClock = nil
            }
            self.isPaused = false
            self.emitTelemetryNow()
        }
    }

    func setMicMuted(_ muted: Bool) {
        writerQueue.async { [weak self] in
            guard let self = self else { return }
            self.isMicMuted = muted
            if muted { self.latestMicLevel = 0 }
            self.emitTelemetryNow()
        }
    }

    func setMouseFollowPaused(_ paused: Bool) {
        writerQueue.async { [weak self] in
            guard let self = self else { return }
            self.followPaused = paused
            self.emitTelemetryNow()
        }
    }

    func followSidecarURL() -> URL {
        let videoURL = URL(fileURLWithPath: config.video_path)
        let base = videoURL.deletingPathExtension().lastPathComponent
        return videoURL.deletingLastPathComponent().appendingPathComponent("\(base).motion.json")
    }

    /// Track the global cursor against the captured master frame with a breathing-zone
    /// dead zone, emit live guide updates, and accumulate a master-timeline export path.
    func updateMouseFollow(rebasedPTS: CMTime) {
        guard mouseFollowEnabled, firstPTS.isValid else { return }
        let timelineSec = max(0.0, CMTimeGetSeconds(CMTimeSubtract(rebasedPTS, firstPTS)))
        let dt = followLastSampleTime > 0 ? min(0.25, max(0.0, timelineSec - followLastSampleTime)) : 0.0
        followLastSampleTime = timelineSec

        // Map the cursor from global logical coords into the captured display/sourceRect,
        // then advance the 9:16 crop only when the cursor leaves its breathing zone.
        let portraitFrac = Double(masterMobileWidth) / Double(max(2, expectedVideoWidth))
        var cursorU: Double? = nil
        if let mouse = CGEvent(source: nil)?.location {
            let relU = Double((mouse.x - sourceLogicalRect.origin.x) / max(1.0, sourceLogicalRect.width))
            cursorU = min(1.0, max(0.0, relU))
        }

        if !followInitialized {
            let initialU = cursorU ?? 0.5
            followPosition01 = initialFollowPosition(cursorU: initialU, portraitFrac: portraitFrac)
            followInitialized = true
        } else if let u = cursorU {
            followPosition01 = nextFollowPosition(
                current: followPosition01,
                cursorU: u,
                portraitFrac: portraitFrac,
                dt: dt,
                paused: followPaused
            )
        }
        followPosition01 = min(1.0, max(0.0, followPosition01))

        if followTimeline.isEmpty || timelineSec - followLastTimelineTime >= (1.0 / 30.0 - 0.002) {
            followTimeline.append(FollowKeyframe(t: timelineSec, pos: followPosition01))
            followLastTimelineTime = timelineSec
        }

        let offsetRatio = followPosition01 * 2.0 - 1.0
        let nowWall = CFAbsoluteTimeGetCurrent()
        // ~30Hz guide updates: smooth enough for the live 9:16 box without flooding IPC.
        if nowWall - followLastEmitWall >= 0.033,
           abs(offsetRatio - followLastEmittedOffset) >= 0.0005 {
            followLastEmittedOffset = offsetRatio
            followLastEmitWall = nowWall
            emitEvent([
                "type": "follow_offset",
                "offset_ratio": offsetRatio,
            ])
        }
    }

    @discardableResult
    func saveFollowTimeline() -> Bool {
        guard mouseFollowEnabled, !followTimeline.isEmpty else { return false }
        let motion = FollowMotionFile(
            version: 1,
            master_width: expectedVideoWidth,
            master_height: expectedVideoHeight,
            mobile_width: masterMobileWidth,
            keyframes: followTimeline
        )
        do {
            let encoder = JSONEncoder()
            let data = try encoder.encode(motion)
            let url = followSidecarURL()
            try data.write(to: url, options: .atomic)
            logDiagnostic("saved mouse-follow timeline keyframes=\(followTimeline.count) path=\(url.path)")
            return true
        } catch {
            logDiagnostic("failed to save mouse-follow timeline error=\(describeError(error))")
            return false
        }
    }

    func stop() async {
        telemetryTimer?.cancel()
        telemetryTimer = nil

        // 1. Mark stopping & finalize AVAssetWriter immediately on writerQueue so a slow
        // SCStream.stopCapture() can never stall flushing the final MP4 fragment to disk.
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            writerQueue.async { [weak self] in
                guard let self = self else { cont.resume(); return }
                self.isStopping = true
                self.videoInput?.markAsFinished()
                self.sysAudioInput?.markAsFinished()
                self.micAudioInput?.markAsFinished()
                self.sepAudioInput?.markAsFinished()

                let group = DispatchGroup()
                if let w = self.assetWriter, w.status == .writing {
                    group.enter()
                    w.finishWriting { group.leave() }
                }
                if let sw = self.sepAudioWriter, sw.status == .writing {
                    group.enter()
                    sw.finishWriting { group.leave() }
                }
                group.notify(queue: self.writerQueue) {
                    cont.resume()
                }
            }
        }

        // 2. Tear down capture inputs in the background (best-effort, non-blocking)
        let mic = micSession
        micSession = nil
        DispatchQueue.global(qos: .utility).async {
            mic?.stopRunning()
        }
        if let s = stream {
            stream = nil
            Task.detached {
                try? await s.stopCapture()
            }
        }

        let sizeBytes = (try? FileManager.default.attributesOfItem(atPath: config.video_path)[.size] as? UInt64) ?? 0
        if assetWriter?.status == .failed || sizeBytes == 0 {
            let errMsg = "Recording could not be saved because the video encoder failed. Details were saved to recorder_last.log."
            logDiagnostic("stop() writer failed or empty size=\(sizeBytes) status=\(assetWriter?.status.rawValue ?? -1) failureReason=\(writerFailureReason ?? "nil") error={\(describeError(assetWriter?.error))}")
            emitEvent([
                "type": "error",
                "message": errMsg,
            ])
            return
        }

        let durationMs: UInt64
        if firstPTS.isValid && lastVideoPTS.isValid {
            let dur = CMTimeSubtract(CMTimeSubtract(lastVideoPTS, firstPTS), totalPausedOffset)
            durationMs = UInt64(max(0, CMTimeGetSeconds(dur) * 1000.0))
        } else {
            durationMs = 0
        }

        var sepOut: Any = NSNull()
        if let sepPath = config.separate_audio_path, FileManager.default.fileExists(atPath: sepPath) {
            sepOut = sepPath
        }
        let followSaved = saveFollowTimeline()
        logDiagnostic("completed durationMs=\(durationMs) size=\(sizeBytes) framesSeen=\(videoFramesSeen) framesAppended=\(videoFramesAppended) droppedFrames=\(droppedFrames) sysAppended=\(sysAudioBuffersAppended) droppedSys=\(droppedSysAudioBuffers) micAppended=\(micAudioBuffersAppended) droppedMic=\(droppedMicAudioBuffers) dimMismatch=\(dimensionMismatchCount) mouseFollowSaved=\(followSaved) followKeyframes=\(followTimeline.count)")

        emitEvent([
            "type": "completed",
            "video_path": config.video_path,
            "separate_audio_path": sepOut,
            "duration_ms": durationMs,
            "width": config.output_width & ~1,
            "height": config.output_height & ~1,
            "fps": config.fps,
            "size_bytes": sizeBytes,
            "active_encoder": activeEncoderName,
            "follow_mouse": followSaved,
        ])
    }

    func copyPixelBufferIntoAdaptorPool(_ src: CVPixelBuffer, pool: CVPixelBufferPool) -> CVPixelBuffer? {
        var dstOut: CVPixelBuffer?
        let createStatus = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &dstOut)
        guard createStatus == kCVReturnSuccess, let dst = dstOut else {
            logDiagnostic("CVPixelBufferPoolCreatePixelBuffer failed status=\(createStatus)")
            return nil
        }
        let srcFormat = CVPixelBufferGetPixelFormatType(src)
        let dstFormat = CVPixelBufferGetPixelFormatType(dst)
        guard srcFormat == kCVPixelFormatType_32BGRA, dstFormat == kCVPixelFormatType_32BGRA else {
            logDiagnostic("pixel format conversion unsupported src=\(pixelFormatFourCC(srcFormat)) dst=\(pixelFormatFourCC(dstFormat))")
            return nil
        }
        CVPixelBufferLockBaseAddress(src, .readOnly)
        CVPixelBufferLockBaseAddress(dst, [])
        defer {
            CVPixelBufferUnlockBaseAddress(src, .readOnly)
            CVPixelBufferUnlockBaseAddress(dst, [])
        }
        guard let srcBase = CVPixelBufferGetBaseAddress(src), let dstBase = CVPixelBufferGetBaseAddress(dst) else {
            logDiagnostic("pixel buffer base address unavailable during conversion")
            return nil
        }
        let sw = CVPixelBufferGetWidth(src)
        let sh = CVPixelBufferGetHeight(src)
        let dw = CVPixelBufferGetWidth(dst)
        let dh = CVPixelBufferGetHeight(dst)
        let sbpr = CVPixelBufferGetBytesPerRow(src)
        let dbpr = CVPixelBufferGetBytesPerRow(dst)
        if sw == dw && sh == dh {
            let rowBytes = min(sw * 4, min(sbpr, dbpr))
            for y in 0..<min(sh, dh) {
                memcpy(dstBase.advanced(by: y * dbpr), srcBase.advanced(by: y * sbpr), rowBytes)
            }
            return dst
        }
        var sBuf = vImage_Buffer(data: srcBase, height: vImagePixelCount(sh), width: vImagePixelCount(sw), rowBytes: sbpr)
        var dBuf = vImage_Buffer(data: dstBase, height: vImagePixelCount(dh), width: vImagePixelCount(dw), rowBytes: dbpr)
        let err = vImageScale_ARGB8888(&sBuf, &dBuf, nil, vImage_Flags(kvImageHighQualityResampling))
        if err != kvImageNoError {
            logDiagnostic("vImageScale_ARGB8888 failed err=\(err) src=\(sw)x\(sh) dst=\(dw)x\(dh)")
            return nil
        }
        return dst
    }

    func pixelBufferForAppend(_ pixelBuffer: CVPixelBuffer, adaptor: AVAssetWriterInputPixelBufferAdaptor) -> CVPixelBuffer? {
        let sw = CVPixelBufferGetWidth(pixelBuffer)
        let sh = CVPixelBufferGetHeight(pixelBuffer)
        let fmt = CVPixelBufferGetPixelFormatType(pixelBuffer)
        if sw == expectedVideoWidth && sh == expectedVideoHeight && fmt == kCVPixelFormatType_32BGRA {
            return pixelBuffer
        }
        dimensionMismatchCount += 1
        if !loggedDimensionMismatch {
            loggedDimensionMismatch = true
            logDiagnostic("SCStream pixel buffer mismatch src=\(sw)x\(sh) fmt=\(pixelFormatFourCC(fmt)) expected=\(expectedVideoWidth)x\(expectedVideoHeight) BGRA; copying into adaptor pool")
        }
        guard let pool = adaptor.pixelBufferPool else {
            logDiagnostic("adaptor.pixelBufferPool is nil; cannot normalize mismatched pixel buffer")
            return nil
        }
        return copyPixelBufferIntoAdaptorPool(pixelBuffer, pool: pool)
    }

    func failFastIfWriterBroken(_ w: AVAssetWriter, context: String) {
        guard w.status == .failed, !reportedFatalError else { return }
        reportedFatalError = true
        isStopping = true
        telemetryTimer?.cancel()
        telemetryTimer = nil
        let detailedError = describeError(w.error)
        let errMsg = w.error?.localizedDescription ?? "Video encoder failed mid-recording"
        writerFailureReason = errMsg
        logDiagnostic("FATAL AVAssetWriter failure context={\(context)} status=\(w.status.rawValue) expected=\(expectedVideoWidth)x\(expectedVideoHeight) framesSeen=\(videoFramesSeen) framesAppended=\(videoFramesAppended) droppedFrames=\(droppedFrames) sysAppended=\(sysAudioBuffersAppended) droppedSys=\(droppedSysAudioBuffers) micAppended=\(micAudioBuffersAppended) droppedMic=\(droppedMicAudioBuffers) dimMismatch=\(dimensionMismatchCount) firstPTS=\(timeSeconds(firstPTS)) lastVideoPTS=\(timeSeconds(lastAppendedVideoPTS)) error={\(detailedError)}")
        emitEvent([
            "type": "error",
            "message": "Recording interrupted by an encoder error. Details were saved to recorder_last.log.",
        ])
        let mic = micSession
        micSession = nil
        let s = stream
        stream = nil
        DispatchQueue.global(qos: .utility).async {
            mic?.stopRunning()
        }
        Task.detached {
            if let s = s {
                try? await s.stopCapture()
            }
            exit(2)
        }
    }

    // Handle OS-initiated stream termination (display disconnect, sleep, revoked permission)
    func stream(_ stream: SCStream, didStopWithError error: any Error) {
        writerQueue.async { [weak self] in
            guard let self = self, !self.isStopping, !self.reportedFatalError else { return }
            self.reportedFatalError = true
            self.isStopping = true
            self.telemetryTimer?.cancel()
            self.telemetryTimer = nil
            let errMsg = "Screen capture stopped by macOS: \(error.localizedDescription)"
            self.writerFailureReason = errMsg
            logDiagnostic(errMsg)
            emitEvent([
                "type": "error",
                "message": errMsg,
            ])
            let mic = self.micSession
            self.micSession = nil
            self.stream = nil
            DispatchQueue.global(qos: .utility).async {
                mic?.stopRunning()
                exit(2)
            }
        }
    }

    // ScreenCaptureKit video & system audio callback
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        if isStopping || reportedFatalError { return }
        guard CMSampleBufferDataIsReady(sampleBuffer) else { return }
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        guard pts.isValid else { return }

        if type == .screen {
            // Check frame status (ignore idle/blank updates)
            if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
               let statusRaw = attachments.first?[.status] as? Int,
               let status = SCFrameStatus(rawValue: statusRaw),
               status != .complete {
                return
            }
            // Extract CVPixelBuffer cleanly (Apple-recommended SCStream -> AVAssetWriter pipeline)
            guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
                return
            }
            videoFramesSeen += 1

            if isPaused {
                if !pauseStartedAt.isValid { pauseStartedAt = pts }
                return
            }
            if pauseStartedAt.isValid {
                let delta = CMTimeSubtract(pts, pauseStartedAt)
                if CMTimeGetSeconds(delta) > 0 {
                    totalPausedOffset = CMTimeAdd(totalPausedOffset, delta)
                }
                pauseStartedAt = .invalid
            }

            guard let w = assetWriter else { return }
            if w.status == .failed {
                failFastIfWriterBroken(w, context: "screen callback observed failed writer pts=\(timeSeconds(pts))")
                return
            }
            guard w.status == .writing else { return }

            let rebasedPTS = CMTimeSubtract(pts, totalPausedOffset)
            if !sessionStarted {
                w.startSession(atSourceTime: rebasedPTS)
                sepAudioWriter?.startSession(atSourceTime: rebasedPTS)
                firstPTS = rebasedPTS
                sessionStarted = true
                logDiagnostic("writer session started at sourcePTS=\(timeSeconds(rebasedPTS))")
            }
            if lastAppendedVideoPTS.isValid && CMTimeCompare(rebasedPTS, lastAppendedVideoPTS) <= 0 {
                return
            }
            lastVideoPTS = pts
            updateMouseFollow(rebasedPTS: rebasedPTS)

            guard let vIn = videoInput, let adaptor = pixelBufferAdaptor, vIn.isReadyForMoreMediaData else {
                droppedFrames += 1
                return
            }
            guard let bufferToAppend = pixelBufferForAppend(pixelBuffer, adaptor: adaptor) else {
                droppedFrames += 1
                return
            }
            if adaptor.append(bufferToAppend, withPresentationTime: rebasedPTS) {
                lastAppendedVideoPTS = rebasedPTS
                videoFramesAppended += 1
            } else {
                droppedFrames += 1
                let srcW = CVPixelBufferGetWidth(pixelBuffer)
                let srcH = CVPixelBufferGetHeight(pixelBuffer)
                let srcFmt = CVPixelBufferGetPixelFormatType(pixelBuffer)
                let errDesc = describeError(w.error)
                logDiagnostic("append(video) FAILED pts=\(timeSeconds(rebasedPTS)) status=\(w.status.rawValue) srcPB=\(srcW)x\(srcH) fmt=\(pixelFormatFourCC(srcFmt)) expected=\(expectedVideoWidth)x\(expectedVideoHeight) droppedFrames=\(droppedFrames) error={\(errDesc)}")
                failFastIfWriterBroken(w, context: "video append at \(timeSeconds(rebasedPTS))s srcPB=\(srcW)x\(srcH) fmt=\(pixelFormatFourCC(srcFmt))")
            }
        } else if type == .audio {
            let (sysLvl, _) = computeNormalizedAudioLevel(from: sampleBuffer)
            latestSysLevel = sysLvl > latestSysLevel ? (latestSysLevel * 0.35 + sysLvl * 0.65) : (latestSysLevel * 0.8 + sysLvl * 0.2)
            guard sessionStarted, !isPaused, let w = assetWriter else { return }
            if w.status == .failed {
                failFastIfWriterBroken(w, context: "system audio callback observed failed writer pts=\(timeSeconds(pts))")
                return
            }
            guard w.status == .writing else { return }
            if let rebased = rebaseSampleBuffer(sampleBuffer, offset: totalPausedOffset) {
                let bPts = CMSampleBufferGetPresentationTimeStamp(rebased)
                // Ensure audio PTS is never older than firstPTS or >0.5s behind current rebased video PTS
                guard bPts.isValid, CMTimeCompare(bPts, firstPTS) >= 0 else { return }
                if lastAppendedVideoPTS.isValid && (CMTimeGetSeconds(lastAppendedVideoPTS) - CMTimeGetSeconds(bPts)) > 0.5 {
                    droppedSysAudioBuffers += 1
                    return
                }
                if lastSysAudioPTS.isValid && CMTimeCompare(bPts, lastSysAudioPTS) <= 0 { return }
                lastSysAudioPTS = bPts
                if let sIn = sysAudioInput {
                    if sIn.isReadyForMoreMediaData {
                        if sIn.append(rebased) {
                            sysAudioBuffersAppended += 1
                        } else {
                            let errDesc = describeError(w.error)
                            logDiagnostic("append(sysAudio) FAILED pts=\(timeSeconds(bPts)) status=\(w.status.rawValue) error={\(errDesc)}")
                            failFastIfWriterBroken(w, context: "system audio append at \(timeSeconds(bPts))s")
                        }
                    } else {
                        droppedSysAudioBuffers += 1
                    }
                }
                if !config.capture_mic, let sepIn = sepAudioInput, sepIn.isReadyForMoreMediaData {
                    sepIn.append(rebased)
                }
            }
        }
    }

    // AVCaptureAudioDataOutput microphone callback (runs directly on writerQueue!)
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        if isStopping || reportedFatalError { return }
        let gain = Float(config.mic_gain ?? 1.0)
        let (lvl, _) = computeNormalizedAudioLevel(from: sampleBuffer, gain: gain)
        if isMicMuted {
            latestMicLevel = 0
            return
        }
        latestMicLevel = lvl > latestMicLevel
            ? (latestMicLevel * 0.35 + lvl * 0.65)
            : (latestMicLevel * 0.8 + lvl * 0.2)
        guard sessionStarted, !isPaused, let w = assetWriter else { return }
        let micPts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        if w.status == .failed {
            failFastIfWriterBroken(w, context: "mic callback observed failed writer pts=\(timeSeconds(micPts))")
            return
        }
        guard w.status == .writing else { return }
        if let rebased = rebaseSampleBuffer(sampleBuffer, offset: totalPausedOffset) {
            let bPts = CMSampleBufferGetPresentationTimeStamp(rebased)
            // Guard against USB mic clock drift or buffers behind current rebased video clock
            guard bPts.isValid, CMTimeCompare(bPts, firstPTS) >= 0 else { return }
            if lastAppendedVideoPTS.isValid && (CMTimeGetSeconds(lastAppendedVideoPTS) - CMTimeGetSeconds(bPts)) > 0.5 {
                droppedMicAudioBuffers += 1
                return
            }
            if lastMicAudioPTS.isValid && CMTimeCompare(bPts, lastMicAudioPTS) <= 0 { return }
            lastMicAudioPTS = bPts
            if let mIn = micAudioInput {
                if mIn.isReadyForMoreMediaData {
                    if mIn.append(rebased) {
                        micAudioBuffersAppended += 1
                    } else {
                        let errDesc = describeError(w.error)
                        logDiagnostic("append(micAudio) FAILED pts=\(timeSeconds(bPts)) status=\(w.status.rawValue) error={\(errDesc)}")
                        failFastIfWriterBroken(w, context: "mic audio append at \(timeSeconds(bPts))s")
                    }
                } else {
                    droppedMicAudioBuffers += 1
                }
            }
            if let sepIn = sepAudioInput, sepIn.isReadyForMoreMediaData {
                sepIn.append(rebased)
            }
        }
    }
}

/// Simplify a smoothed mouse-follow trajectory while staying within `tolerance` of the
/// original normalized crop position (reduces an hour of 30Hz keyframes to a compact ramp list).
func simplifyMotionKeyframes(_ points: [(t: Double, pos: Double)], tolerance: Double) -> [(t: Double, pos: Double)] {
    guard points.count > 2 else { return points }
    var keep = [Bool](repeating: false, count: points.count)
    keep[0] = true
    keep[points.count - 1] = true
    var stack: [(Int, Int)] = [(0, points.count - 1)]
    while let (start, end) = stack.popLast() {
        guard end > start + 1 else { continue }
        let t0 = points[start].t, p0 = points[start].pos
        let t1 = points[end].t, p1 = points[end].pos
        let span = max(1e-9, t1 - t0)
        var maxErr = 0.0
        var maxIdx = -1
        for i in (start + 1)..<end {
            let expected = p0 + (p1 - p0) * ((points[i].t - t0) / span)
            let err = abs(points[i].pos - expected)
            if err > maxErr {
                maxErr = err
                maxIdx = i
            }
        }
        if maxErr > tolerance, maxIdx > start {
            keep[maxIdx] = true
            stack.append((start, maxIdx))
            stack.append((maxIdx, end))
        }
    }
    var out: [(t: Double, pos: Double)] = []
    for (i, p) in points.enumerated() where keep[i] { out.append(p) }
    return out
}

@available(macOS 13.0, *)
func exportCroppedVariant(
    asset: AVURLAsset,
    crop: RectConfig,
    outWidth: Int,
    outHeight: Int,
    fps: Int,
    outputPath: String,
    motion: FollowMotionFile? = nil
) async throws -> UInt64 {
    let videoTracks = try await asset.loadTracks(withMediaType: .video)
    guard let srcVideo = videoTracks.first else {
        throw NSError(domain: "LSR", code: 10, userInfo: [NSLocalizedDescriptionKey: "Master video has no video track"])
    }
    let duration = try await asset.load(.duration)

    let comp = AVMutableComposition()
    guard let compVideo = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid) else {
        throw NSError(domain: "LSR", code: 11, userInfo: [NSLocalizedDescriptionKey: "Cannot create video composition track"])
    }
    let range = CMTimeRange(start: .zero, duration: duration)
    try compVideo.insertTimeRange(range, of: srcVideo, at: .zero)

    let audioTracks = try await asset.loadTracks(withMediaType: .audio)
    for srcAudio in audioTracks {
        if let compAudio = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) {
            try? compAudio.insertTimeRange(range, of: srcAudio, at: .zero)
        }
    }

    let evenW = max(2, outWidth & ~1)
    let evenH = max(2, outHeight & ~1)
    let videoComp = AVMutableVideoComposition()
    videoComp.renderSize = CGSize(width: evenW, height: evenH)
    videoComp.frameDuration = CMTime(value: 1, timescale: CMTimeScale(max(1, fps)))

    let instruction = AVMutableVideoCompositionInstruction()
    instruction.timeRange = range
    let layerInst = AVMutableVideoCompositionLayerInstruction(assetTrack: compVideo)

    let scaleX = CGFloat(evenW) / CGFloat(max(1, crop.width))
    let scaleY = CGFloat(evenH) / CGFloat(max(1, crop.height))
    let scale = CGAffineTransform(scaleX: scaleX, y: scaleY)

    if let motion = motion, !motion.keyframes.isEmpty {
        let durationSec = max(0.0, CMTimeGetSeconds(duration))
        let slackX = CGFloat(max(0, motion.master_width - crop.width))
        let clamped = motion.keyframes
            .filter { $0.t.isFinite && $0.pos.isFinite }
            .map { (t: min(durationSec, max(0.0, $0.t)), pos: min(1.0, max(0.0, $0.pos))) }
            .sorted { $0.t < $1.t }
        var samples: [(t: Double, pos: Double)] = []
        for k in clamped {
            if let last = samples.last, k.t - last.t < 0.001 {
                samples[samples.count - 1] = (t: last.t, pos: k.pos)
            } else {
                samples.append(k)
            }
        }
        if samples.isEmpty {
            samples.append((t: 0.0, pos: 0.5))
        }
        if samples[0].t > 0.001 {
            samples.insert((t: 0.0, pos: samples[0].pos), at: 0)
        }
        if let last = samples.last, last.t < durationSec - 0.001 {
            samples.append((t: durationSec, pos: last.pos))
        }
        let simplified = simplifyMotionKeyframes(samples, tolerance: 0.0015)
        func transformAt(_ pos: Double) -> CGAffineTransform {
            let cropX = CGFloat(pos) * slackX
            return CGAffineTransform(translationX: -cropX, y: -CGFloat(crop.y)).concatenating(scale)
        }
        if simplified.count <= 1 {
            layerInst.setTransform(transformAt(simplified.first?.pos ?? 0.5), at: .zero)
        } else {
            for i in 0..<(simplified.count - 1) {
                let a = simplified[i]
                let b = simplified[i + 1]
                let startT = CMTime(seconds: a.t, preferredTimescale: 600)
                let endT = CMTime(seconds: b.t, preferredTimescale: 600)
                guard CMTimeCompare(endT, startT) > 0 else { continue }
                let segRange = CMTimeRangeFromTimeToTime(start: startT, end: endT)
                layerInst.setTransformRamp(
                    fromStart: transformAt(a.pos),
                    toEnd: transformAt(b.pos),
                    timeRange: segRange
                )
            }
        }
        logDiagnostic("dual export mobile using mouse-follow path raw=\(motion.keyframes.count) simplified=\(simplified.count) cropSlackX=\(slackX)")
    } else {
        let translate = CGAffineTransform(translationX: -CGFloat(crop.x), y: -CGFloat(crop.y))
        layerInst.setTransform(translate.concatenating(scale), at: .zero)
    }
    instruction.layerInstructions = [layerInst]
    videoComp.instructions = [instruction]

    let outURL = URL(fileURLWithPath: outputPath)
    try? FileManager.default.removeItem(at: outURL)

    guard let exporter = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetHighestQuality) else {
        throw NSError(domain: "LSR", code: 12, userInfo: [NSLocalizedDescriptionKey: "Cannot create AVAssetExportSession"])
    }
    exporter.videoComposition = videoComp
    exporter.shouldOptimizeForNetworkUse = true

    if #available(macOS 15.0, *) {
        try await exporter.export(to: outURL, as: .mp4)
    } else {
        exporter.outputURL = outURL
        exporter.outputFileType = .mp4
        await exporter.export()
        if exporter.status != .completed {
            throw NSError(
                domain: "LSR",
                code: 13,
                userInfo: [NSLocalizedDescriptionKey: exporter.error?.localizedDescription ?? "Dual export failed"]
            )
        }
    }
    return (try? FileManager.default.attributesOfItem(atPath: outputPath)[.size] as? UInt64) ?? 0
}

let args = CommandLine.arguments
if args.count < 2 {
    fputs("Usage: lsr-macos-recorder <list-mics|probe-encoders|record --config path>\n", stderr)
    exit(1)
}

switch args[1] {
case "list-mics":
    listMics()
case "probe-encoders":
    probeEncoders()
case "monitor-mic":
    var deviceId: String? = nil
    var gain: Float = 1.0
    var idx = 2
    while idx < args.count {
        if args[idx] == "--device", idx + 1 < args.count {
            deviceId = args[idx + 1]
            idx += 2
        } else if args[idx] == "--gain", idx + 1 < args.count {
            gain = Float(args[idx + 1]) ?? 1.0
            idx += 2
        } else {
            idx += 1
        }
    }
    let mon = MicMonitorEngine(gain: gain)
    do {
        try mon.start(deviceId: deviceId)
    } catch {
        emitEvent(["type": "error", "message": error.localizedDescription])
        exit(2)
    }
    while let line = readLine() {
        if line.contains("\"stop\"") { break }
        if let d = line.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           let newGain = obj["gain"] as? Double {
            mon.gain = Float(newGain)
        }
    }
    mon.stop()
case "record":
    guard args.count >= 4, args[2] == "--config" else {
        fputs("Missing --config <path>\n", stderr)
        exit(1)
    }
    let cfgPath = args[3]
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: cfgPath)),
          let cfg = try? JSONDecoder().decode(RecorderJobConfig.self, from: data) else {
        fputs("Failed to decode job config at \(cfgPath)\n", stderr)
        exit(1)
    }

    if #available(macOS 13.0, *) {
        let engine = ScreenRecorderEngine(config: cfg)
        let sem = DispatchSemaphore(value: 0)
        Task {
            do {
                try await engine.start()
            } catch {
                logDiagnostic("recorder start() failed error={\(describeError(error))}")
                emitEvent(["type": "error", "message": error.localizedDescription])
                exit(2)
            }
            sem.signal()
        }
        sem.wait()

        // Read newline-delimited JSON commands from stdin
        var stoppedCleanly = false
        while let line = readLine() {
            guard let d = line.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  let cmd = obj["cmd"] as? String else {
                continue
            }
            if cmd == "pause" {
                engine.pause()
            } else if cmd == "resume" {
                engine.resume()
            } else if cmd == "mute_mic" {
                engine.setMicMuted(true)
            } else if cmd == "unmute_mic" {
                engine.setMicMuted(false)
            } else if cmd == "pause_follow" {
                engine.setMouseFollowPaused(true)
            } else if cmd == "resume_follow" {
                engine.setMouseFollowPaused(false)
            } else if cmd == "stop" {
                stoppedCleanly = true
                let stopSem = DispatchSemaphore(value: 0)
                Task {
                    await engine.stop()
                    stopSem.signal()
                }
                stopSem.wait()
                break
            }
        }
        // If parent closed stdin unexpectedly (EOF), still finalize the MP4 & motion sidecar cleanly
        if !stoppedCleanly {
            let stopSem = DispatchSemaphore(value: 0)
            Task {
                await engine.stop()
                stopSem.signal()
            }
            stopSem.wait()
        }
    } else {
        emitEvent(["type": "error", "message": "macOS 13.0 or newer is required for screen recording"])
        exit(2)
    }
case "export-dual":
    guard args.count >= 4, args[2] == "--config" else {
        fputs("Missing --config <path>\n", stderr)
        exit(1)
    }
    let cfgPath = args[3]
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: cfgPath)),
          let cfg = try? JSONDecoder().decode(DualExportJobConfig.self, from: data) else {
        fputs("Failed to decode dual export config at \(cfgPath)\n", stderr)
        exit(1)
    }
    if #available(macOS 13.0, *) {
        let sem = DispatchSemaphore(value: 0)
        Task {
            let t0 = CFAbsoluteTimeGetCurrent()
            do {
                let asset = AVURLAsset(url: URL(fileURLWithPath: cfg.master_path))
                var desktopBytes: UInt64 = 0
                var mobileBytes: UInt64 = 0
                if !cfg.desktop_output_path.isEmpty {
                    desktopBytes = try await exportCroppedVariant(
                        asset: asset,
                        crop: cfg.desktop_crop,
                        outWidth: cfg.desktop_width,
                        outHeight: cfg.desktop_height,
                        fps: cfg.fps,
                        outputPath: cfg.desktop_output_path
                    )
                }
                if !cfg.mobile_output_path.isEmpty {
                    var mobileMotion: FollowMotionFile? = nil
                    if let motionPath = cfg.mobile_motion_path,
                       let data = try? Data(contentsOf: URL(fileURLWithPath: motionPath)),
                       let decoded = try? JSONDecoder().decode(FollowMotionFile.self, from: data),
                       !decoded.keyframes.isEmpty {
                        mobileMotion = decoded
                    }
                    mobileBytes = try await exportCroppedVariant(
                        asset: asset,
                        crop: cfg.mobile_crop,
                        outWidth: cfg.mobile_width,
                        outHeight: cfg.mobile_height,
                        fps: cfg.fps,
                        outputPath: cfg.mobile_output_path,
                        motion: mobileMotion
                    )
                }
                let elapsedMs = UInt64(max(0, (CFAbsoluteTimeGetCurrent() - t0) * 1000.0))
                emitEvent([
                    "desktop_path": cfg.desktop_output_path,
                    "mobile_path": cfg.mobile_output_path,
                    "desktop_bytes": desktopBytes,
                    "mobile_bytes": mobileBytes,
                    "elapsed_ms": elapsedMs,
                ])
            } catch {
                fputs("Dual export error: \(error.localizedDescription)\n", stderr)
                exit(2)
            }
            sem.signal()
        }
        sem.wait()
    } else {
        fputs("macOS 13.0 or newer is required for dual export\n", stderr)
        exit(2)
    }
default:
    fputs("Unknown subcommand: \(args[1])\n", stderr)
    exit(1)
}
