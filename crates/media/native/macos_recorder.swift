import Foundation
import AVFoundation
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
    let capture_system_audio: Bool
    let show_cursor: Bool
    let video_path: String
    let separate_audio_path: String?
    let separate_audio_format: String? // "m4a" or "wav"
    let exclude_bundle_id: String?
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

func listMics() {
    let defaultId = AVCaptureDevice.default(for: .audio)?.uniqueID
    let discovery = AVCaptureDevice.DiscoverySession(
        deviceTypes: [.microphone, .external],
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

func computeRMSLevel(from sampleBuffer: CMSampleBuffer) -> Float {
    guard let blockBuf = CMSampleBufferGetDataBuffer(sampleBuffer) else { return 0 }
    var length = 0
    var dataPtr: UnsafeMutablePointer<Int8>?
    guard CMBlockBufferGetDataPointer(blockBuf, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length, dataPointerOut: &dataPtr) == kCMBlockBufferNoErr,
          let ptr = dataPtr, length >= 4 else {
        return 0
    }
    let floatCount = min(length / 4, 1024)
    let fptr = UnsafeRawPointer(ptr).assumingMemoryBound(to: Float.self)
    var sumSq: Float = 0
    for i in 0..<floatCount {
        let s = fptr[i]
        if s.isFinite {
            sumSq += s * s
        }
    }
    let rms = sqrt(sumSq / Float(max(1, floatCount)))
    return min(1.0, rms * 3.5)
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
    var sysAudioInput: AVAssetWriterInput?
    var micAudioInput: AVAssetWriterInput?

    var sepAudioWriter: AVAssetWriter?
    var sepAudioInput: AVAssetWriterInput?

    var sessionStarted = false
    var firstPTS: CMTime = .invalid
    var lastVideoPTS: CMTime = .invalid
    var isPaused = false
    var pauseStartedAt: CMTime = .invalid
    var totalPausedOffset: CMTime = .zero
    var droppedFrames: UInt64 = 0
    var latestMicLevel: Float = 0
    var latestSysLevel: Float = 0
    var activeEncoderName = "VideoToolbox H.264 (Hardware)"
    var startWallClock = Date()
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

        let outW = (config.output_width & ~1)
        let outH = (config.output_height & ~1)

        let streamConfig = SCStreamConfiguration()
        streamConfig.width = outW
        streamConfig.height = outH
        streamConfig.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, config.fps)))
        streamConfig.showsCursor = config.show_cursor
        streamConfig.pixelFormat = kCVPixelFormatType_32BGRA
        streamConfig.colorSpaceName = CGColorSpace.itur_709
        streamConfig.queueDepth = 6
        streamConfig.capturesAudio = config.capture_system_audio
        streamConfig.sampleRate = 48000
        streamConfig.channelCount = 2

        if let crop = config.crop_rect {
            streamConfig.sourceRect = CGRect(x: crop.x, y: crop.y, width: crop.width, height: crop.height)
        }

        let videoURL = URL(fileURLWithPath: config.video_path)
        try? FileManager.default.removeItem(at: videoURL)
        let writer = try AVAssetWriter(outputURL: videoURL, fileType: .mp4)
        // Crash-safe fragmented MP4 every 2 seconds
        writer.movieFragmentInterval = CMTime(seconds: 2, preferredTimescale: 600)
        writer.shouldOptimizeForNetworkUse = true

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
                AVVideoExpectedSourceFrameRateKey: config.fps,
            ],
        ]

        let vInput = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        vInput.expectsMediaDataInRealTime = true
        guard writer.canAdd(vInput) else {
            throw NSError(domain: "LSR", code: 2, userInfo: [NSLocalizedDescriptionKey: "Cannot add video input to AVAssetWriter"])
        }
        writer.add(vInput)
        self.videoInput = vInput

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
        output.setSampleBufferDelegate(self, queue: audioQueue)
        if session.canAddOutput(output) {
            session.addOutput(output)
        }
        session.startRunning()
        self.micSession = session
    }

    func startTelemetryTimer() {
        let timer = DispatchSource.makeTimerSource(queue: writerQueue)
        timer.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100))
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            let elapsedMs: UInt64
            if self.firstPTS.isValid && self.lastVideoPTS.isValid {
                let activeDur = CMTimeSubtract(CMTimeSubtract(self.lastVideoPTS, self.firstPTS), self.totalPausedOffset)
                elapsedMs = UInt64(max(0, CMTimeGetSeconds(activeDur) * 1000.0))
            } else {
                elapsedMs = UInt64(max(0, Date().timeIntervalSince(self.startWallClock) * 1000.0))
            }
            emitEvent([
                "type": "telemetry",
                "phase": self.isPaused ? "paused" : "recording",
                "elapsed_ms": elapsedMs,
                "mic_level": self.latestMicLevel,
                "system_level": self.latestSysLevel,
                "dropped_frames": self.droppedFrames,
                "active_encoder": self.activeEncoderName,
            ])
            self.latestMicLevel *= 0.65
            self.latestSysLevel *= 0.65
        }
        timer.resume()
        self.telemetryTimer = timer
    }

    func pause() {
        writerQueue.sync {
            if !isPaused {
                isPaused = true
                pauseStartedAt = lastVideoPTS
            }
        }
    }

    func resume() {
        writerQueue.sync {
            if isPaused {
                isPaused = false
            }
        }
    }

    func stop() async {
        telemetryTimer?.cancel()
        telemetryTimer = nil
        micSession?.stopRunning()
        micSession = nil
        if let s = stream {
            try? await s.stopCapture()
        }
        stream = nil

        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            writerQueue.async { [weak self] in
                guard let self = self else { cont.resume(); return }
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

        let sizeBytes = (try? FileManager.default.attributesOfItem(atPath: config.video_path)[.size] as? UInt64) ?? 0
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
        ])
    }

    // ScreenCaptureKit video & system audio callback
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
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

            if !sessionStarted {
                assetWriter?.startSession(atSourceTime: pts)
                sepAudioWriter?.startSession(atSourceTime: pts)
                firstPTS = pts
                sessionStarted = true
            }
            lastVideoPTS = pts

            guard let vIn = videoInput, vIn.isReadyForMoreMediaData else {
                droppedFrames += 1
                return
            }
            if let rebased = rebaseSampleBuffer(sampleBuffer, offset: totalPausedOffset) {
                vIn.append(rebased)
            }
        } else if type == .audio {
            latestSysLevel = max(latestSysLevel, computeRMSLevel(from: sampleBuffer))
            guard sessionStarted, !isPaused else { return }
            if let sIn = sysAudioInput, sIn.isReadyForMoreMediaData,
               let rebased = rebaseSampleBuffer(sampleBuffer, offset: totalPausedOffset) {
                sIn.append(rebased)
                if !config.capture_mic, let sepIn = sepAudioInput, sepIn.isReadyForMoreMediaData {
                    sepIn.append(rebased)
                }
            }
        }
    }

    // AVCaptureAudioDataOutput microphone callback (works on macOS 13, 14, and 15 for any selected mic!)
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        let lvl = computeRMSLevel(from: sampleBuffer)
        writerQueue.async { [weak self] in
            guard let self = self else { return }
            self.latestMicLevel = max(self.latestMicLevel, lvl)
            guard self.sessionStarted, !self.isPaused else { return }
            if let rebased = rebaseSampleBuffer(sampleBuffer, offset: self.totalPausedOffset) {
                if let mIn = self.micAudioInput, mIn.isReadyForMoreMediaData {
                    mIn.append(rebased)
                }
                if let sepIn = self.sepAudioInput, sepIn.isReadyForMoreMediaData {
                    sepIn.append(rebased)
                }
            }
        }
    }
}

@available(macOS 13.0, *)
func exportCroppedVariant(
    asset: AVURLAsset,
    crop: RectConfig,
    outWidth: Int,
    outHeight: Int,
    fps: Int,
    outputPath: String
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
    let translate = CGAffineTransform(translationX: -CGFloat(crop.x), y: -CGFloat(crop.y))
    let scale = CGAffineTransform(scaleX: scaleX, y: scaleY)
    layerInst.setTransform(translate.concatenating(scale), at: .zero)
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
                emitEvent(["type": "error", "message": error.localizedDescription])
                exit(2)
            }
            sem.signal()
        }
        sem.wait()

        // Read newline-delimited JSON commands from stdin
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
            } else if cmd == "stop" {
                let stopSem = DispatchSemaphore(value: 0)
                Task {
                    await engine.stop()
                    stopSem.signal()
                }
                stopSem.wait()
                break
            }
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
                let desktopBytes = try await exportCroppedVariant(
                    asset: asset,
                    crop: cfg.desktop_crop,
                    outWidth: cfg.desktop_width,
                    outHeight: cfg.desktop_height,
                    fps: cfg.fps,
                    outputPath: cfg.desktop_output_path
                )
                let mobileBytes = try await exportCroppedVariant(
                    asset: asset,
                    crop: cfg.mobile_crop,
                    outWidth: cfg.mobile_width,
                    outHeight: cfg.mobile_height,
                    fps: cfg.fps,
                    outputPath: cfg.mobile_output_path
                )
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
