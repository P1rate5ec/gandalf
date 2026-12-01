import Foundation

/// How the app reaches the gandalf phone server (spec D2: HTTPS turns, one SSE event stream, no LiveKit;
/// `docs/phone/contract.md`). VoiceSession talks to the server only through this; tests use FakeTransport, the app
/// HTTPSTransport. `events()` reports a dropped and a restored stream as `.link(up:)` and reconnects by itself; it
/// ends (finishes or throws) only when the server no longer knows this phone or the reader stops.
/// A 401 is thrown as `PairingError.unauthorized`; any other refusal as `PairingError.refused(status, code:)`.
protocol VoiceTransport: AnyObject {
    /// `POST /phone/pair` with the one-time code (no Bearer): the pairing to keep in the Keychain.
    func pair(_ q: PairPayload, deviceName: String, key: PhoneKey?) async throws -> Pairing
    func connect(base: URL, secret: String) async throws
    /// Where and with which secret every Bearer call goes, without opening the event stream (nil: forgotten).
    /// Set from the stored pairing at start, so Stop reaches the server with voice off (plan Task 10).
    func setCredentials(base: URL?, secret: String?)
    /// `POST /phone/key`: this phone's approval key (idempotent for the same key; 409 for another one).
    func registerKey(_ key: PhoneKey) async throws
    func sendUtterance(wav: Data) async throws -> Heard              // the turn id and what the server heard
    func sendText(_ text: String) async throws -> String
    func events() -> AsyncThrowingStream<PhoneEvent, Error>         // status, reply, approval, file, stop, link
    func fetchSpeech(turnID: String) async throws -> Data           // WAV
    func fetchFile(id: String) async throws -> Data
    func decide(approvalID: String, approve: Bool, keyID: String?, signature: Data?) async throws
    func stop() async throws
    func resume(keyID: String, signature: Data) async throws
}

/// What the server says on its event stream (`docs/phone/contract.md`, Events), plus the stream's own state.
enum PhoneEvent: Equatable, Sendable {
    /// The turn's state for the status line and the orb: heard, thinking, working (with a label), didnt_catch, idle.
    case status(turnID: String, state: String, label: String?)
    /// The words of a reply; its speech is fetched with `fetchSpeech(turnID:)`.
    case reply(turnID: String, text: String)
    case approval(ApprovalRequest)
    case file(id: String, name: String)
    /// Stop was pressed (here or at the Mac): everything is halted until a signed resume.
    case stopped
    case resumed
    /// Not from the server: the event stream dropped (false) or is back (true). The transport reconnects by itself.
    case link(up: Bool)
}

/// What `/phone/hear` answers: the turn, and the words the server heard.
struct Heard: Equatable, Sendable {
    let turnID: String
    let text: String
}

/// This phone's approval key: `key_id` (hex of the first 8 bytes of SHA-256 of the point) and the 65-byte X9.63 point.
struct PhoneKey: Equatable, Sendable {
    let keyID: String
    let pub: Data
}

/// A refusal from the phone server. `unauthorized` (401) means it no longer knows this phone: forget the pairing.
enum PairingError: Error, Equatable {
    case unauthorized
    case http(Int)
    /// A refusal with the contract's `{code}` body (409 `already_decided`, 429 `rate_limited`, ...).
    case refused(Int, code: String)
}

/// What the server asks the phone to approve (spec D6, contract ruling R7): the `approval` event's `request`, kept
/// as the exact string the server sent (its canonical JSON, which is what a yes signs; the phone never
/// re-serialises it and parses it only to show it), and `what_runs`, plain text outside the signed bytes and bound
/// to them by `payload_sha256`.
struct ApprovalRequest: Equatable, Sendable {
    let request: String
    let whatRuns: String
    let approvalID: String
    let payloadSHA256: String
    let summary: String
    let tier: Int
    let nonce: String
    let expiresAt: Date
    let deviceID: String

    /// nil unless `v` is 1 and every field is there with its type (a boolean is not a number).
    init?(request: String, whatRuns: String) {
        guard let o = try? JSONSerialization.jsonObject(with: Data(request.utf8)) as? [String: Any],
              phoneInt(o["v"]) == 1,
              let id = o["approval_id"] as? String, !id.isEmpty,
              let sha = o["payload_sha256"] as? String,
              let summary = o["summary"] as? String,
              let tier = phoneInt(o["tier"]),
              let nonce = o["nonce"] as? String,
              let device = o["device_id"] as? String,
              let expires = phoneDate(o["expires_at"]) else { return nil }
        self.request = request
        self.whatRuns = whatRuns
        approvalID = id
        payloadSHA256 = sha
        self.summary = summary
        self.tier = tier
        self.nonce = nonce
        expiresAt = expires
        deviceID = device
    }
    /// What a yes signs: the UTF-8 bytes of `request` followed by "\napprove", verbatim (contract, Signed approvals).
    var signedBytes: Data { Data((request + "\napprove").utf8) }

    /// `what_runs`, first line: the action's name.
    var action: String { String(whatRuns.prefix { $0 != "\n" }) }

    /// `what_runs` after the first line: the exact payload that runs (invisible characters written as `\u{...}`).
    var runs: String {
        guard let nl = whatRuns.firstIndex(of: "\n") else { return "" }
        return String(whatRuns[whatRuns.index(after: nl)...])
    }

    /// By this phone's clock, which only greys out the Approve button: the server judges expiry by its own.
    func isExpired(now: Date) -> Bool { expiresAt <= now }
}

/// An answer to an approval, from ApprovalCenter to `VoiceTransport.decide`. A decline carries no signature.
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
}

/// A JSON integer; booleans (which JSONSerialization also hands back as NSNumber) and fractions are refused.
func phoneInt(_ v: Any?) -> Int? {
    guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    guard d.rounded() == d, abs(d) < 9_007_199_254_740_992 else { return nil }  // whole, and exact in a double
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
