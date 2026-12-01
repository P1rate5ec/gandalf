import Foundation

/// Plan Task 10: "stop stop stop" halts everything. Three times the word "stop" in one heard text, in any case,
/// with any punctuation or none between ("Stop, stop, STOP!"); "stopping" or "non-stop" are other words.
func isStopPhrase(_ heard: String) -> Bool {
    heard.lowercased().split { !$0.isLetter }.filter { $0 == "stop" }.count >= 3
}

/// The microphone and the speaker, as VoiceSession sees them. The device's is DeviceAudio; tests use FakeAudio.
@MainActor
protocol VoiceAudio: AnyObject {
    /// Called with one finished utterance: a 16 kHz mono 16-bit WAV.
    var onUtterance: ((Data) -> Void)? { get set }
    /// Another app is playing sound (Settings › Talk over other apps off holds replies meanwhile).
    var otherAudioPlaying: Bool { get }
    /// Audio session and engine on; the running engine keeps the app alive in the background.
    func start() throws
    func stop()
    /// false while muted or while the assistant talks (half duplex): nothing is captured.
    func setListening(_ on: Bool)
    /// Tap to talk: what was said so far is the utterance.
    func endUtterance()
    /// Plays one WAV; returns when it ends or `stopPlayback` cuts it.
    func play(_ wav: Data) async
    func stopPlayback()
    /// After an interruption (a call, Siri, an alarm): true if the audio runs again.
    func restart() async -> Bool
}

/// One utterance as the server takes it: 16 kHz, mono, 16-bit little-endian PCM in a 44-byte RIFF/WAVE header.
enum WAV {
    static let sampleRate = 16_000

    static func encode(_ samples: [Int16], sampleRate: Int = WAV.sampleRate) -> Data {
        var d = Data(capacity: 44 + samples.count * 2)
        func text(_ s: String) { d.append(contentsOf: Array(s.utf8)) }
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        let bytes = UInt32(samples.count * 2)
        text("RIFF"); u32(36 + bytes); text("WAVE")
        text("fmt "); u32(16); u16(1); u16(1); u32(UInt32(sampleRate)); u32(UInt32(sampleRate * 2)); u16(2); u16(16)
        text("data"); u32(bytes)
        for s in samples { withUnsafeBytes(of: s.littleEndian) { d.append(contentsOf: $0) } }
        return d
    }
}

/// End of speech, from the microphone's loudness (pure; DeviceAudio feeds it every buffer). An utterance starts
/// at the first loud chunk and ends after `silenceToEnd` of quiet, or at `maxLength`. Under `minSpeech` of voice
/// (a cough, a door) it is dropped.
struct UtteranceDetector: Equatable {
    /// RMS (0...1) that counts as voice. ponytail: fixed, tune on a real phone.
    static let threshold: Float = 0.02
    static let silenceToEnd: TimeInterval = 0.8
    static let minSpeech: TimeInterval = 0.3
    static let maxLength: TimeInterval = 30
    /// Chunk durations add up in floating point (0.1 × 8 < 0.8); this much short still counts.
    private static let slack: TimeInterval = 1e-6

    enum Step: Equatable { case quiet, started, speaking, ended, tooShort }

    private(set) var inSpeech = false
    private var length: TimeInterval = 0
    private var voiced: TimeInterval = 0
    private var silence: TimeInterval = 0

    mutating func feed(level: Float, seconds: TimeInterval) -> Step {
        let loud = level >= Self.threshold
        guard inSpeech else {
            guard loud else { return .quiet }
            self = UtteranceDetector(inSpeech: true, length: seconds, voiced: seconds, silence: 0)
            return .started
        }
        length += seconds
        if loud { voiced += seconds; silence = 0 } else { silence += seconds }
        if silence + Self.slack >= Self.silenceToEnd || length + Self.slack >= Self.maxLength { return finish() }
        return .speaking
    }

    /// Tap to talk: end now (`.quiet` when nothing was being said).
    mutating func endNow() -> Step { inSpeech ? finish() : .quiet }

    private mutating func finish() -> Step {
        let enough = voiced + Self.slack >= Self.minSpeech
        self = UtteranceDetector()
        return enough ? .ended : .tooShort
    }
}
