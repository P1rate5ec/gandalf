import Foundation
@testable import Nick

/// Stands in for the gandalf phone server (Task 2): records every call; the test pushes server events with `emit`.
/// The event stream exists from the start, so an event emitted before the session reads it is kept, not lost.
@MainActor
final class FakeTransport: VoiceTransport {
    struct Decision: Equatable {
        let approvalID: String
        let approve: Bool
        let keyID: String?
        let signature: Data?
    }

    private(set) var connected: (base: URL, secret: String)?
    private(set) var connects = 0
    private(set) var utterances: [Data] = []
    private(set) var texts: [String] = []
    private(set) var decisions: [Decision] = []
    private(set) var stops = 0
    /// Set to make the next call of that kind fail.
    var connectError: Error?
    var utteranceError: Error?

    private let stream: AsyncThrowingStream<PhoneEvent, Error>
    private let continuation: AsyncThrowingStream<PhoneEvent, Error>.Continuation
    private var turns = 0

    init() {
        (stream, continuation) = AsyncThrowingStream.makeStream(of: PhoneEvent.self, throwing: Error.self)
    }

    /// What the server would send on its event stream.
    func emit(_ event: PhoneEvent) { continuation.yield(event) }

    /// The WAV the fake serves for a turn.
    nonisolated static func speech(_ turnID: String) -> Data { Data("wav-\(turnID)".utf8) }

    func connect(base: URL, secret: String) async throws {
        connects += 1
        if let e = connectError { connectError = nil; throw e }
        connected = (base, secret)
    }

    func sendUtterance(wav: Data) async throws -> String {
        if let e = utteranceError { utteranceError = nil; throw e }
        utterances.append(wav)
        turns += 1
        return "turn-\(turns)"
    }

    func sendText(_ text: String) async throws -> String {
        texts.append(text)
        turns += 1
        return "turn-\(turns)"
    }

    nonisolated func events() -> AsyncThrowingStream<PhoneEvent, Error> { stream }

    func fetchSpeech(turnID: String) async throws -> Data { Self.speech(turnID) }

    func decide(approvalID: String, approve: Bool, keyID: String?, signature: Data?) async throws {
        decisions.append(Decision(approvalID: approvalID, approve: approve, keyID: keyID, signature: signature))
    }

    func stop() async throws { stops += 1 }

    func resume(keyID _: String, signature _: Data) async throws {}
}

/// Stands in for the microphone and the speaker. `play` holds until the test calls `finishPlaying` (or the
/// session stops playback), so a test can queue a second reply behind the first.
@MainActor
final class FakeAudio: VoiceAudio {
    var onUtterance: ((Data) -> Void)?
    var otherAudioPlaying = false
    private(set) var started = false
    private(set) var listening = false
    private(set) var ends = 0
    private(set) var played: [Data] = []
    private var playing: CheckedContinuation<Void, Never>?
    var isPlaying: Bool { playing != nil }

    func start() throws { started = true }
    func stop() { started = false; stopPlayback() }
    func setListening(_ on: Bool) { listening = on }
    func endUtterance() { ends += 1 }

    func play(_ wav: Data) async {
        played.append(wav)
        await withCheckedContinuation { playing = $0 }
    }

    func stopPlayback() { finishPlaying() }
    func restart() async -> Bool { true }

    func finishPlaying() {
        playing?.resume()
        playing = nil
    }

    /// The owner said something: the 16 kHz WAV the real recorder hands over at the end of speech.
    func utter(_ wav: Data) { onUtterance?(wav) }
}
