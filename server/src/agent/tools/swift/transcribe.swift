import Foundation
import Speech
import AVFoundation

func log(_ message: String) {
    let line = "[oaix-transcribe] \(message)\n"
    if let handle = try? FileHandle(forWritingTo: URL(fileURLWithPath: "/tmp/oaix-transcribe.log")) {
        handle.seekToEndOfFile()
        handle.write(line.data(using: .utf8)!)
        try? handle.close()
    } else {
        try? line.write(to: URL(fileURLWithPath: "/tmp/oaix-transcribe.log"), atomically: true, encoding: .utf8)
    }
}

func fail(_ message: String, code: Int32 = 1) -> Never {
    log("FAIL: \(message)")
    if let errURL { try? message.write(to: errURL, atomically: true, encoding: .utf8) }
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(code)
}

let args = CommandLine.arguments
guard args.count >= 4 else {
    fail("usage: oaix-transcribe <input-media> <locale> <output-srt> [output-txt]")
}
let inputURL = URL(fileURLWithPath: args[1])
let locale = Locale(identifier: args[2])
let srtURL = URL(fileURLWithPath: args[3])
let txtURL = args.count >= 5 ? URL(fileURLWithPath: args[4]) : nil
let errURL = args.count >= 6 ? URL(fileURLWithPath: args[5]) : nil

log("start input=\(inputURL.path) locale=\(locale.identifier)")
guard FileManager.default.fileExists(atPath: inputURL.path) else {
    fail("input not found: \(inputURL.path)")
}

func formatTime(_ seconds: Double) -> String {
    let total = max(0, seconds)
    let h = Int(total / 3600)
    let m = Int((total.truncatingRemainder(dividingBy: 3600)) / 60)
    let s = Int(total.truncatingRemainder(dividingBy: 60))
    let ms = Int((total - floor(total)) * 1000)
    return String(format: "%02d:%02d:%02d,%03d", h, m, s, ms)
}

func writeResult(_ text: String, segments: [(String, Double, Double)]) {
    var srt = ""
    var index = 1
    for (segmentText, start, duration) in segments {
        let clean = segmentText.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty { continue }
        let end = start + max(duration, 0.08)
        srt += "\(index)\n\(formatTime(start)) --> \(formatTime(end))\n\(clean)\n\n"
        index += 1
    }
    try? srt.write(to: srtURL, atomically: true, encoding: .utf8)
    if let txtURL { try? text.write(to: txtURL, atomically: true, encoding: .utf8) }
}

var finished = false
var authorized = false

SFSpeechRecognizer.requestAuthorization { status in
    log("auth status=\(status.rawValue)")
    authorized = status == .authorized
    if !authorized {
        fail("speech permission not granted (status \(status.rawValue))")
    }
}

RunLoop.current.run(until: Date().addingTimeInterval(60))
guard authorized else { fail("speech permission not granted") }
guard let recognizer = SFSpeechRecognizer(locale: locale) else { fail("no recognizer for \(locale.identifier)") }
guard recognizer.isAvailable else { fail("speech recognizer unavailable") }
log("recognizer available onDevice=\(recognizer.supportsOnDeviceRecognition)")

let request = SFSpeechURLRecognitionRequest(url: inputURL)
request.shouldReportPartialResults = false
request.taskHint = .dictation
if recognizer.supportsOnDeviceRecognition && ProcessInfo.processInfo.environment["OAiX_ON_DEVICE"] != "0" {
    request.requiresOnDeviceRecognition = true
}

var finalText = ""
var finalSegments: [(String, Double, Double)] = []
var lastError: Error?

log("recognition start")
let task = recognizer.recognitionTask(with: request) { result, error in
    if let error {
        log("recognition error: \(error.localizedDescription)")
        lastError = error
        finished = true
        return
    }
    guard let result else { return }
    if result.isFinal {
        log("recognition final chars=\(result.bestTranscription.formattedString.count)")
        finalText = result.bestTranscription.formattedString
        finalSegments = result.bestTranscription.segments.map { ($0.substring, $0.timestamp, $0.duration) }
        finished = true
    }
}

let deadline = Date().addingTimeInterval(180)
while !finished && RunLoop.current.run(mode: .default, before: deadline) && Date() < deadline {
    // 让 Speech 的回调在 RunLoop 上执行
}
task.cancel()

if let lastError, finalText.isEmpty {
    fail("recognition failed: \(lastError.localizedDescription)")
}
if finalText.isEmpty {
    fail("no speech recognized")
}

writeResult(finalText, segments: finalSegments)
log("threshold done chars=\(finalText.count)")
print(finalText)
