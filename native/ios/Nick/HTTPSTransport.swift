import Foundation

/// The app's VoiceTransport (plan Task 8): HTTPS to the gandalf phone server, `docs/phone/contract.md`. The Mac is
/// reached through `tailscale serve` (a publicly trusted *.ts.net certificate: system trust and ATS, no pinning).
/// Every call but `pair` carries `Authorization: Bearer <device secret>`. A 401 from any call is
/// `PairingError.unauthorized` (VoiceSession then forgets the pairing and shows the pairing screen); another
/// refusal is `PairingError.refused(status, code:)` from the contract's `{code}` body.
///
/// The event stream: `connect` opens `GET /phone/events`, so a wrong secret or an unreachable Mac shows there.
/// `setCredentials` alone is enough for every other call (Stop with voice off). `events()` reads the stream;
/// when it drops it says `.link(up: false)`, opens it again after 1, 2, 4 … 30 s (`reconnectDelay`; back to 1 s
/// after a good open) and says `.link(up: true)`. It ends only on a 401 (thrown) or when the reader stops.
final class HTTPSTransport: VoiceTransport, @unchecked Sendable {
    typealias Sleep = @Sendable (TimeInterval) async throws -> Void

    private let http: URLSession
    private let sleep: Sleep
    private let lock = NSLock()
    private var base: URL?
    private var secret: String?
    /// The stream `connect` opened, handed to the next `events()`.
    private var opened: URLSession.AsyncBytes?

    struct NotConnected: Error {}
    struct BadID: Error {}

    /// Ephemeral: nothing the server sends (or the secret's responses) is cached on disk.
    init(http: URLSession = URLSession(configuration: .ephemeral),
         sleep: @escaping Sleep = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }) {
        self.http = http
        self.sleep = sleep
    }

    // MARK: - Requests (pure)

    /// `<base>/<path>`; JSON body when given. `secret` nil only for `/phone/pair`.
    static func request(_ base: URL, _ method: String, _ path: String, secret: String?,
                        json: [String: Any]? = nil) -> URLRequest {
        var r = URLRequest(url: base.appendingPathComponent(path))
        r.httpMethod = method
        if let secret { r.setValue("Bearer \(secret)", forHTTPHeaderField: "Authorization") }
        if let json {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
        }
        return r
    }

    /// Ids from the event stream become path segments: only plain names, so no id can reach another route.
    static func isPlainID(_ id: String) -> Bool {
        !id.isEmpty && id.utf8.count <= 128 && id != "." && id != ".."
            && id.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || "-_.".unicodeScalars.contains($0)) }
    }

    /// 2xx passes; 401 is `unauthorized`; another status is `refused` with the body's `code`, or `http`.
    static func check(_ response: URLResponse, _ data: Data) throws {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if (200 ..< 300).contains(status) { return }
        if status == 401 { throw PairingError.unauthorized }
        if let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let code = o["code"] as? String {
            throw PairingError.refused(status, code: code)
        }
        throw PairingError.http(status)
    }

    // MARK: - VoiceTransport

    func pair(_ q: PairPayload, deviceName: String, key: PhoneKey?) async throws -> Pairing {
        var body: [String: Any] = ["code": q.code, "device_name": deviceName]
        if let key {
            body["key_id"] = key.keyID
            body["pub"] = key.pub.base64EncodedString()
        }
        let data = try await send(Self.request(q.baseURL, "POST", "phone/pair", secret: nil, json: body))
        return try readPairResponse(q, status: 200, data: data)
    }

    func connect(base: URL, secret: String) async throws {
        let bytes = try await Self.openEvents(http, base, secret)
        let old = lock.withLock {
            self.base = base
            self.secret = secret
            defer { opened = bytes }
            return opened
        }
        old?.task.cancel()
    }

    func setCredentials(base: URL?, secret: String?) {
        let dropped: URLSession.AsyncBytes? = lock.withLock {
            self.base = base
            self.secret = secret
            guard base == nil || secret == nil else { return nil }
            defer { opened = nil }  // forgotten: a stream opened with the old secret goes too
            return opened
        }
        dropped?.task.cancel()
    }

    func registerKey(_ key: PhoneKey) async throws {
        _ = try await call("POST", "phone/key", json: ["key_id": key.keyID, "pub": key.pub.base64EncodedString()])
    }

    func sendUtterance(wav: Data) async throws -> Heard {
        var r = try authed("POST", "phone/hear")
        r.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
        r.httpBody = wav
        let o = try Self.object(await send(r))
        guard let turn = o["turn_id"] as? String, let text = o["text"] as? String else { throw PairingError.http(200) }
        return Heard(turnID: turn, text: text)
    }

    func sendText(_ text: String) async throws -> String {
        let o = try Self.object(await call("POST", "phone/say", json: ["text": text]))
        guard let turn = o["turn_id"] as? String else { throw PairingError.http(200) }
        return turn
    }

    func events() -> AsyncThrowingStream<PhoneEvent, Error> {
        lock.lock()
        let base = base, secret = secret, first = opened
        opened = nil
        lock.unlock()
        let http = http, sleep = sleep
        return AsyncThrowingStream { continuation in
            guard let base, let secret else { return continuation.finish(throwing: NotConnected()) }
            let task = Task.detached {
                var bytes = first
                var attempt = 0
                while !Task.isCancelled {
                    do {
                        if bytes == nil {
                            bytes = try await Self.openEvents(http, base, secret)
                            attempt = 0
                            continuation.yield(.link(up: true))
                        }
                        var parser = SSEParser()
                        for try await byte in bytes! {
                            if let m = parser.push(byte), let e = PhoneEvent(sse: m) { continuation.yield(e) }
                        }
                        // The server ended the stream: reopen it (a removed phone then gets its 401).
                    } catch PairingError.unauthorized {
                        return continuation.finish(throwing: PairingError.unauthorized)
                    } catch {
                        if Task.isCancelled { break }
                    }
                    if bytes != nil { continuation.yield(.link(up: false)) }  // was up: say so once per drop
                    bytes = nil
                    try? await sleep(reconnectDelay(attempt: attempt))
                    attempt += 1
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func fetchSpeech(turnID: String) async throws -> Data {
        guard Self.isPlainID(turnID) else { throw BadID() }
        return try await call("GET", "phone/speech/\(turnID)")
    }

    func fetchFile(id: String) async throws -> Data {
        guard Self.isPlainID(id) else { throw BadID() }
        return try await call("GET", "phone/files/\(id)")
    }

    func decide(approvalID: String, approve: Bool, keyID: String?, signature: Data?) async throws {
        guard Self.isPlainID(approvalID) else { throw BadID() }
        var body: [String: Any] = ["decision": approve ? "approve" : "decline"]
        if approve {  // a decline needs no signature and carries none
            if let keyID { body["key_id"] = keyID }
            if let signature { body["signature"] = signature.base64EncodedString() }
        }
        _ = try await call("POST", "phone/approvals/\(approvalID)", json: body)
    }

    func stop() async throws { _ = try await call("POST", "phone/stop", json: [:]) }

    func resume(keyID: String, signature: Data) async throws {
        _ = try await call("POST", "phone/resume", json: ["key_id": keyID, "signature": signature.base64EncodedString()])
    }

    // MARK: - Plumbing

    private func authed(_ method: String, _ path: String, json: [String: Any]? = nil) throws -> URLRequest {
        lock.lock()
        let base = base, secret = secret
        lock.unlock()
        guard let base, let secret else { throw NotConnected() }
        return Self.request(base, method, path, secret: secret, json: json)
    }

    private func call(_ method: String, _ path: String, json: [String: Any]? = nil) async throws -> Data {
        try await send(authed(method, path, json: json))
    }

    private func send(_ r: URLRequest) async throws -> Data {
        let (data, response) = try await http.data(for: r)
        try Self.check(response, data)
        return data
    }

    private static func object(_ data: Data) throws -> [String: Any] {
        guard let o = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw PairingError.http(200) }
        return o
    }

    /// `GET /phone/events`; returns once the server answered 200. The server writes a keep-alive comment every few
    /// seconds, so 60 s without a byte is a dead link.
    private static func openEvents(_ http: URLSession, _ base: URL, _ secret: String) async throws -> URLSession.AsyncBytes {
        var r = request(base, "GET", "phone/events", secret: secret)
        r.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        r.timeoutInterval = 60
        let (bytes, response) = try await http.bytes(for: r)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            bytes.task.cancel()
            throw status == 401 ? PairingError.unauthorized : PairingError.http(status)
        }
        return bytes
    }
}
