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

    private(set) var pairs: [(link: PairPayload, deviceName: String, key: PhoneKey?)] = []
    private(set) var keys: [PhoneKey] = []
    private(set) var files: [String] = []
    private(set) var connected: (base: URL, secret: String)?
    private(set) var connects = 0
    private(set) var utterances: [Data] = []
    private(set) var texts: [String] = []
    private(set) var decisions: [Decision] = []
    private(set) var stops = 0
    /// What `setCredentials` was last given (nil: forgotten).
    private(set) var credentials: (base: URL, secret: String)?
    /// Set to make the next call of that kind fail.
    var connectError: Error?
    var utteranceError: Error?
    var pairError: Error?
    var decideError: Error?
    var textError: Error?
    var keyError: Error?
    var stopError: Error?
    /// What the server "heard" in every utterance.
    var heardText = "heard you"

    private let stream: AsyncThrowingStream<PhoneEvent, Error>
    private let continuation: AsyncThrowingStream<PhoneEvent, Error>.Continuation
    private var turns = 0

    init() {
        (stream, continuation) = AsyncThrowingStream.makeStream(of: PhoneEvent.self, throwing: Error.self)
    }

    /// What the server would send on its event stream.
    func emit(_ event: PhoneEvent) { continuation.yield(event) }

    /// The stream ends with this error (a 401 when the phone was removed at the Mac).
    func fail(_ error: Error) { continuation.finish(throwing: error) }

    /// The WAV the fake serves for a turn.
    nonisolated static func speech(_ turnID: String) -> Data { Data("wav-\(turnID)".utf8) }

    func pair(_ q: PairPayload, deviceName: String, key: PhoneKey?) async throws -> Pairing {
        pairs.append((q, deviceName, key))
        if let e = pairError { pairError = nil; throw e }
        return Pairing(mode: q.mode, baseURL: q.baseURL, deviceID: "d-new", secret: "s-new", pcName: q.pcName,
                       certSHA256: q.certSHA256)
    }

    func registerKey(_ key: PhoneKey) async throws {
        if let e = keyError { keyError = nil; throw e }
        keys.append(key)
    }

    func setCredentials(base: URL?, secret: String?) {
        if let base, let secret { credentials = (base, secret) } else { credentials = nil }
    }

    func connect(base: URL, secret: String) async throws {
        connects += 1
        if let e = connectError { connectError = nil; throw e }
        connected = (base, secret)
    }

    func sendUtterance(wav: Data) async throws -> Heard {
        if let e = utteranceError { utteranceError = nil; throw e }
        utterances.append(wav)
        turns += 1
        return Heard(turnID: "turn-\(turns)", text: heardText)
    }

    func sendText(_ text: String) async throws -> String {
        if let e = textError { textError = nil; throw e }
        texts.append(text)
        turns += 1
        return "turn-\(turns)"
    }

    nonisolated func events() -> AsyncThrowingStream<PhoneEvent, Error> { stream }

    /// Turn ids whose speech download hangs until `release(_:)`: a stalled `GET /phone/speech/:turn_id`, which
    /// (like a stuck URLSession task) ignores cancellation.
    var holdSpeech: Set<String> = []
    private var held: [String: CheckedContinuation<Void, Never>] = [:]
    func isHolding(_ turnID: String) -> Bool { held[turnID] != nil }
    func release(_ turnID: String) { held.removeValue(forKey: turnID)?.resume() }

    func fetchSpeech(turnID: String) async throws -> Data {
        if holdSpeech.contains(turnID) { await withCheckedContinuation { held[turnID] = $0 } }
        return Self.speech(turnID)
    }

    /// The bytes the fake serves for a file.
    nonisolated static func file(_ id: String) -> Data { Data("file-\(id)".utf8) }

    func fetchFile(id: String) async throws -> Data {
        files.append(id)
        return Self.file(id)
    }

    func decide(approvalID: String, approve: Bool, keyID: String?, signature: Data?) async throws {
        if let e = decideError { decideError = nil; throw e }
        decisions.append(Decision(approvalID: approvalID, approve: approve, keyID: keyID, signature: signature))
    }

    func stop() async throws {
        if let e = stopError { stopError = nil; throw e }
        stops += 1
    }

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
