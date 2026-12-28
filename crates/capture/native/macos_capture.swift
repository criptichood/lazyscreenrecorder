import Foundation
import AppKit
import CoreGraphics
import CoreImage
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

struct WindowCaptureMetadata: Codable {
    let width: Int
    let height: Int
    let scale_factor: Double
}

enum CaptureFailure: Error, CustomStringConvertible {
    case invalidArguments
    case windowNotFound(UInt32)
    case protectedContent(UInt32)
    case permissionDenied
    case captureFailed(String)

    var description: String {
        switch self {
        case .invalidArguments:
            return "invalid arguments"
        case .windowNotFound(let id):
            return "window \(id) not found"
        case .protectedContent(let id):
            return "window \(id) is protected by macOS and cannot be captured"
        case .permissionDenied:
            return "screen recording permission is not granted"
        case .captureFailed(let message):
            return message
        }
    }
}

func stderrPrint(_ message: String) {
    fputs("\(message)\n", stderr)
    fflush(stderr)
}

func emitMetadata(_ metadata: WindowCaptureMetadata) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(metadata),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

func fallbackScale(for frame: CGRect, displays: [SCDisplay]) -> CGFloat {
    var bestArea: CGFloat = 0
    var bestScale: CGFloat = 0
    for display in displays {
        let intersection = frame.intersection(display.frame)
        if intersection.isNull {
            continue
        }
        let area = max(0, intersection.width) * max(0, intersection.height)
        let pixelWidth = CGFloat(CGDisplayPixelsWide(display.displayID))
        if area > bestArea && pixelWidth > 0 && display.frame.width > 0 {
            let scale = pixelWidth / display.frame.width
            if scale >= 1 {
                bestArea = area
                bestScale = scale
            }
        }
    }
    if bestScale > 0 {
        return bestScale
    }
    return NSScreen.main?.backingScaleFactor ?? 1
}

func writePNG(_ image: CGImage, to path: String) throws {
    let url = URL(fileURLWithPath: path) as CFURL
    guard let destination = CGImageDestinationCreateWithURL(
        url,
        UTType.png.identifier as CFString,
        1,
        nil
    ) else {
        throw CaptureFailure.captureFailed("could not create PNG destination")
    }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else {
        throw CaptureFailure.captureFailed("could not write PNG output")
    }
}

@available(macOS 13.0, *)
final class SingleFrameOutput: NSObject, SCStreamOutput {
    private let lock = NSLock()
    private let semaphore = DispatchSemaphore(value: 0)
    private var result: Result<CGImage, Error>?
    private let context = CIContext(options: nil)

    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {
        guard type == .screen else {
            return
        }
        lock.lock()
        if result != nil {
            lock.unlock()
            return
        }
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(
            sampleBuffer,
            createIfNecessary: false
        ) as? [[SCStreamFrameInfo: Any]],
           let statusRaw = attachments.first?[.status] as? Int,
           let status = SCFrameStatus(rawValue: statusRaw),
           status != .complete {
            lock.unlock()
            return
        }
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            lock.unlock()
            return
        }
        let image = CIImage(cvPixelBuffer: pixelBuffer)
        guard let cgImage = context.createCGImage(image, from: image.extent) else {
            lock.unlock()
            return
        }
        result = .success(cgImage)
        lock.unlock()
        semaphore.signal()
    }

    func waitForImage(timeoutSeconds: Double) -> Result<CGImage, Error> {
        if semaphore.wait(timeout: .now() + timeoutSeconds) == .timedOut {
            lock.lock()
            let pending = result
            result = .failure(CaptureFailure.captureFailed("timed out waiting for window frame"))
            lock.unlock()
            if let pending {
                return pending
            }
            return .failure(CaptureFailure.captureFailed("timed out waiting for window frame"))
        }
        lock.lock()
        defer { lock.unlock() }
        return result ?? .failure(CaptureFailure.captureFailed("window frame was empty"))
    }
}

@available(macOS 13.0, *)
func captureSingleFrame(
    filter: SCContentFilter,
    configuration: SCStreamConfiguration
) async throws -> CGImage {
    let output = SingleFrameOutput()
    let stream = SCStream(filter: filter, configuration: configuration, delegate: nil)
    let queue = DispatchQueue(label: "com.lazyscreenrecorder.windowcapture")
    try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: queue)
    try await stream.startCapture()
    let result = output.waitForImage(timeoutSeconds: 8)
    try? await stream.stopCapture()
    return try result.get()
}

@available(macOS 13.0, *)
func captureWindow(windowID: UInt32, outputPath: String) async throws -> WindowCaptureMetadata {
    if !CGPreflightScreenCaptureAccess() {
        throw CaptureFailure.permissionDenied
    }
    let content = try await SCShareableContent.excludingDesktopWindows(
        false,
        onScreenWindowsOnly: false
    )
    guard let window = content.windows.first(where: { $0.windowID == windowID }) else {
        let existing = CGWindowListCopyWindowInfo(
            [.optionIncludingWindow],
            CGWindowID(windowID)
        ) as? [[String: Any]]
        if let existing, !existing.isEmpty {
            throw CaptureFailure.protectedContent(windowID)
        }
        throw CaptureFailure.windowNotFound(windowID)
    }

    let filter = SCContentFilter(desktopIndependentWindow: window)
    let scale: CGFloat
    if #available(macOS 14.0, *) {
        let pointScale = CGFloat(filter.pointPixelScale)
        scale = pointScale > 0 ? pointScale : fallbackScale(for: window.frame, displays: content.displays)
    } else {
        scale = fallbackScale(for: window.frame, displays: content.displays)
    }

    let pixelWidth = max(1, Int((max(window.frame.width, 1) * scale).rounded()))
    let pixelHeight = max(1, Int((max(window.frame.height, 1) * scale).rounded()))
    let configuration = SCStreamConfiguration()
    configuration.width = pixelWidth
    configuration.height = pixelHeight
    configuration.minimumFrameInterval = CMTime(value: 1, timescale: 60)
    configuration.pixelFormat = kCVPixelFormatType_32BGRA
    configuration.scalesToFit = true
    configuration.showsCursor = false
    configuration.capturesAudio = false
    configuration.queueDepth = 1
    configuration.colorSpaceName = CGColorSpace.itur_709
    if #available(macOS 14.0, *) {
        configuration.ignoreShadowsSingleWindow = true
        configuration.ignoreGlobalClipSingleWindow = true
        configuration.captureResolution = .best
    }
    if #available(macOS 15.0, *) {
        configuration.captureDynamicRange = .SDR
    }

    let image: CGImage
    if #available(macOS 14.0, *) {
        image = try await SCScreenshotManager.captureImage(
            contentFilter: filter,
            configuration: configuration
        )
    } else {
        image = try await captureSingleFrame(filter: filter, configuration: configuration)
    }

    try writePNG(image, to: outputPath)
    return WindowCaptureMetadata(
        width: image.width,
        height: image.height,
        scale_factor: Double(scale)
    )
}

func parseRequest(_ args: [String]) -> (UInt32, String)? {
    guard args.count >= 2, args[1] == "capture-window" else {
        return nil
    }
    var windowID: UInt32?
    var outputPath: String?
    var index = 2
    while index < args.count {
        switch args[index] {
        case "--window-id":
            guard index + 1 < args.count, let parsed = UInt32(args[index + 1]) else {
                return nil
            }
            windowID = parsed
            index += 2
        case "--output":
            guard index + 1 < args.count else {
                return nil
            }
            outputPath = args[index + 1]
            index += 2
        default:
            return nil
        }
    }
    guard let id = windowID, let path = outputPath, !path.isEmpty else {
        return nil
    }
    return (id, path)
}

func runCapture(_ args: [String]) async -> Int32 {
    guard let (windowID, outputPath) = parseRequest(args) else {
        stderrPrint("usage: lsr-macos-capture capture-window --window-id <id> --output <png>")
        return 2
    }
    if #available(macOS 13.0, *) {
        do {
            let metadata = try await captureWindow(windowID: windowID, outputPath: outputPath)
            emitMetadata(metadata)
            return 0
        } catch let failure as CaptureFailure {
            stderrPrint(failure.description)
            switch failure {
            case .windowNotFound:
                return 3
            case .permissionDenied:
                return 4
            case .protectedContent:
                return 6
            default:
                return 5
            }
        } catch {
            let ns = error as NSError
            stderrPrint("\(ns.domain) \(ns.code): \(ns.localizedDescription)")
            return 5
        }
    }
    stderrPrint("macOS 13.0 or newer is required for window capture")
    return 5
}

final class ExitCodeBox {
    var value: Int32 = 1
}

let args = CommandLine.arguments
let application = NSApplication.shared
application.setActivationPolicy(.prohibited)
let box = ExitCodeBox()
let semaphore = DispatchSemaphore(value: 0)
Task {
    box.value = await runCapture(args)
    semaphore.signal()
}
semaphore.wait()
exit(box.value)
