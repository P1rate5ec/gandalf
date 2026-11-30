import Foundation

/// How the app reaches the gandalf phone server (spec D2: HTTPS turns, one SSE event stream, no LiveKit).
/// VoiceSession talks to the server only through this; tests use FakeTransport, the app HTTPSTransport (plan
/// Task 8). `events()` ends (finishes or throws) when the stream drops; the session then reconnects.
/// A 401 is thrown as `PairingError.unauthorized`.
protocol VoiceTransport: AnyObject {
    func connect(base: URL, secret: String) async throws
    func sendUtterance(wav: Data) async throws -> String          // returns turn id
    func sendText(_ text: String) async throws -> String
    func events() -> AsyncThrowingStream<PhoneEvent, Error>         // status, reply, approval, file
    func fetchSpeech(turnID: String) async throws -> Data           // WAV
    func decide(approvalID: String, approve: Bool, keyID: String?, signature: Data?) async throws
    func stop() async throws
    func resume(keyID: String, signature: Data) async throws
}

/// What the server says on its event stream.
enum PhoneEvent: Equatable, Sendable {
    /// The turn's state for the status line and the orb: heard, thinking, working (with a label), didnt_catch, idle.
    case status(String, label: String?)
    /// The words of a reply; its speech is fetched with `fetchSpeech(turnID:)`.
    case reply(turnID: String, text: String)
    case approval(ApprovalRequest)
    case file(id: String, name: String)
    /// Stop was pressed (here or at the Mac): everything is halted until a signed resume.
    case stopped
    case resumed
}

/// What the server asks the phone to approve (spec D6). `payload` is the request exactly as the server sent it,
/// its canonical JSON; a yes signs `payload + "\napprove"`, so the phone never re-serialises what it signs. Every
/// field shown comes from `payload`.
struct ApprovalRequest: Equatable, Sendable {
    let payload: String
    let approvalID: String
    let payloadSHA256: String
    let summary: String
    let tier: Int
    let nonce: String
    let expiresAt: Date
    let deviceID: String

    /// nil unless `v` is 1 and every field is there with its type (a boolean is not a number).
    init?(payload: String) {
        guard let o = try? JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any],
              phoneInt(o["v"]) == 1,
              let id = o["approval_id"] as? String, !id.isEmpty,
              let sha = o["payload_sha256"] as? String,
              let summary = o["summary"] as? String,
              let tier = phoneInt(o["tier"]),
              let nonce = o["nonce"] as? String,
              let device = o["device_id"] as? String,
              let expires = phoneDate(o["expires_at"]) else { return nil }
        self.payload = payload
        approvalID = id
        payloadSHA256 = sha
        self.summary = summary
        self.tier = tier
        self.nonce = nonce
        expiresAt = expires
        deviceID = device
    }
}

/// An answer to an approval, read from ApprovalCenter's `approval_response` message. Decline carries no signature.
struct TransportDecision: Equatable {
    let approvalID: String
    let approve: Bool
    let keyID: String?
    let signature: Data?

    init(approvalID: String, approve: Bool, keyID: String?, signature: Data?) {
        self.approvalID = approvalID
        self.approve = approve
        self.keyID = keyID
        self.signature = signature
    }

    /// nil for anything that is not a well-formed decision (a key message, a garbled signature): nothing is sent.
    init?(message: Data) {
        guard let m = try? JSONSerialization.jsonObject(with: message) as? [String: Any],
              m["type"] as? String == "approval_response",
              let id = m["id"] as? String,
              let decision = m["decision"] as? String, decision == "approve" || decision == "deny" else { return nil }
        var signature: Data?
        if let raw = m["sig"] {
            guard let s = raw as? String, let d = Data(base64Encoded: s) else { return nil }
            signature = d
        }
        self.init(approvalID: id, approve: decision == "approve", keyID: m["key_id"] as? String, signature: signature)
    }
}

/// A JSON integer; booleans (which JSONSerialization also hands back as NSNumber) are refused.
func phoneInt(_ v: Any?) -> Int? {
    guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    return n.intValue
}

/// Unix seconds, or an ISO-8601 time (with or without fractional seconds).
func phoneDate(_ v: Any?) -> Date? {
    if phoneInt(v) != nil, let n = v as? NSNumber { return Date(timeIntervalSince1970: n.doubleValue) }
    guard let s = v as? String else { return nil }
    let f = ISO8601DateFormatter()
    if let d = f.date(from: s) { return d }
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.date(from: s)
}

/// The app's transport until HTTPSTransport exists (plan Task 8): every call fails, so the app says it can't
/// reach the computer instead of pretending.
final class OfflineTransport: VoiceTransport {
    struct NotBuilt: Error {}

    func connect(base _: URL, secret _: String) async throws { throw NotBuilt() }
    func sendUtterance(wav _: Data) async throws -> String { throw NotBuilt() }
    func sendText(_: String) async throws -> String { throw NotBuilt() }
    func events() -> AsyncThrowingStream<PhoneEvent, Error> { AsyncThrowingStream { $0.finish(throwing: NotBuilt()) } }
    func fetchSpeech(turnID _: String) async throws -> Data { throw NotBuilt() }
    func decide(approvalID _: String, approve _: Bool, keyID _: String?, signature _: Data?) async throws { throw NotBuilt() }
    func stop() async throws { throw NotBuilt() }
    func resume(keyID _: String, signature _: Data) async throws { throw NotBuilt() }
}
