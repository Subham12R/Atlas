// atlas-dictate <audio-file> [locale]
// Transcribes a WAV/M4A file with macOS's built-in speech recognition (the engine behind
// Dictation and Siri), on-device when the Mac supports it. Prints one JSON line:
// {"text": "..."} on success, {"error": "...", "code": "..."} otherwise.
import Foundation
import Speech

func emit(_ object: [String: String], _ status: Int32) -> Never {
  if let data = try? JSONSerialization.data(withJSONObject: object) {
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
  }
  exit(status)
}

let args = CommandLine.arguments
guard args.count >= 2 else { emit(["error": "usage: atlas-dictate <audio-file> [locale]", "code": "usage"], 2) }
if args[1] == "--check" {
  let recognizer = SFSpeechRecognizer()
  emit(["available": recognizer?.isAvailable == true ? "yes" : "no",
        "on_device": recognizer?.supportsOnDeviceRecognition == true ? "yes" : "no"], 0)
}
let url = URL(fileURLWithPath: args[1])
guard FileManager.default.fileExists(atPath: url.path) else { emit(["error": "audio file not found", "code": "usage"], 2) }

var status: SFSpeechRecognizerAuthorizationStatus?
SFSpeechRecognizer.requestAuthorization { status = $0 }
let asked = Date()
while status == nil && Date().timeIntervalSince(asked) < 120 {
  RunLoop.main.run(until: Date().addingTimeInterval(0.05))
}
switch status {
case .authorized: break
case .denied, .restricted:
  emit(["error": "Speech recognition is turned off for Atlas. Turn it on in System Settings > Privacy & Security > Speech Recognition.", "code": "denied"], 3)
default:
  emit(["error": "Speech recognition permission was not granted.", "code": "denied"], 3)
}

let locale = args.count > 2 ? Locale(identifier: args[2]) : Locale.current
guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer(), recognizer.isAvailable else {
  emit(["error": "Speech recognition isn't available for this language right now.", "code": "unavailable"], 4)
}
let request = SFSpeechURLRecognitionRequest(url: url)
request.shouldReportPartialResults = false
request.addsPunctuation = true
if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }

let task = recognizer.recognitionTask(with: request) { result, error in
  if let result, result.isFinal { emit(["text": result.bestTranscription.formattedString], 0) }
  if let error = error as NSError? {
    // 1110: no speech in the recording. Not a failure: there is just nothing to type.
    if error.code == 1110 || error.code == 203 { emit(["text": ""], 0) }
    emit(["error": error.localizedDescription, "code": "failed"], 1)
  }
}
let started = Date()
while Date().timeIntervalSince(started) < 90 {
  RunLoop.main.run(until: Date().addingTimeInterval(0.1))
}
task.cancel()
emit(["error": "Transcription took too long.", "code": "timeout"], 1)
