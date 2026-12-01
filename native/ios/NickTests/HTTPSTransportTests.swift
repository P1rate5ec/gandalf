import XCTest
@testable import Nick

/// Answers every request the transport makes from a script, and records it with its body, so these tests touch no
/// network. `hold` keeps a response open (an event stream) until the transport cancels it.
final class StubProtocol: URLProtocol {
    struct Answer {
        var status = 200
        var chunks: [Data] = []
        var error: URLError?
        var hold = false
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var script: (URLRequest, Data) -> Answer = { _, _ in Answer() }
    nonisolated(unsafe) private static var log: [(request: URLRequest, body: Data)] = []

    static func answer(_ f: @escaping (URLRequest, Data) -> Answer) {
        lock.lock(); defer { lock.unlock() }
        script = f
        log = []
    }

    static var seen: [(request: URLRequest, body: Data)] { lock.lock(); defer { lock.unlock() }; return log }

    override class func canInit(with _: URLRequest) -> Bool { true }
    override class func canonicalRequest(for r: URLRequest) -> URLRequest { r }

    override func startLoading() {
        let body = request.httpBody ?? Self.drain(request.httpBodyStream)
        Self.lock.lock()
        Self.log.append((request, body))
        let script = Self.script
        Self.lock.unlock()
        let a = script(request, body)
        if let e = a.error { return client!.urlProtocol(self, didFailWithError: e) }
        // A Content-Type, as the server sends: without one URLSession holds the first 512 bytes to guess the type,
        // and an open event stream would never arrive.
        let type = request.url!.path == "/phone/events" ? "text/event-stream; charset=utf-8" : "application/json"
        let resp = HTTPURLResponse(url: request.url!, statusCode: a.status, httpVersion: "HTTP/1.1",
                                   headerFields: ["Content-Type": type])!
        client!.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        for c in a.chunks { client!.urlProtocol(self, didLoad: c) }
        if !a.hold { client!.urlProtocolDidFinishLoading(self) }
    }

    override func stopLoading() {}

    private static func drain(_ s: InputStream?) -> Data {
        guard let s else { return Data() }
        s.open()
        defer { s.close() }
        var out = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        while s.hasBytesAvailable {
            let n = s.read(&buf, maxLength: buf.count)
            if n <= 0 { break }
            out.append(buf, count: n)
        }
        return out
    }
}

/// The delays the transport asked to wait, in order (it waits for none of them here).
final class SleepLog: @unchecked Sendable {
    private let lock = NSLock()
    private var all: [TimeInterval] = []
    var delays: [TimeInterval] { lock.lock(); defer { lock.unlock() }; return all }
    func record(_ d: TimeInterval) { lock.lock(); all.append(d); lock.unlock() }
}

/// Plan Task 8: the app's HTTPS transport against `docs/phone/contract.md`.
final class HTTPSTransportTests: XCTestCase {
    private let base = URL(string: "https://mac.tail1234.ts.net")!
    private let secret = "s3cret"
    private let sleeps = SleepLog()

    private func transport() -> HTTPSTransport {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [StubProtocol.self]
        let log = sleeps
        return HTTPSTransport(http: URLSession(configuration: c), sleep: { log.record($0) })
    }

    private func json(_ o: Any) -> Data { try! JSONSerialization.data(withJSONObject: o) }
    private func object(_ d: Data) -> NSDictionary { (try? JSONSerialization.jsonObject(with: d)) as? NSDictionary ?? [:] }
    private func sse(_ event: String, _ data: Any) -> Data {
        Data("event: \(event)\ndata: \(String(decoding: json(data), as: UTF8.self))\n\n".utf8)
    }

    /// A server that answers every route of the contract with a good answer; the event stream stays open.
    private func happyServer(_ r: URLRequest, _: Data) -> StubProtocol.Answer {
        switch r.url!.path {
        case "/phone/pair": return .init(chunks: [json(["device_id": "d1", "secret": "s3cret", "name": "iPhone"])])
        case "/phone/events": return .init(chunks: [Data(": connected\n\n".utf8)], hold: true)
        case "/phone/hear": return .init(chunks: [json(["turn_id": "t1", "text": "call Dana back"])])
        case "/phone/say": return .init(chunks: [json(["turn_id": "t2"])])
        case "/phone/speech/t1": return .init(chunks: [Data("RIFF-speech".utf8)])
        case "/phone/files/f1": return .init(chunks: [Data("%PDF-file".utf8)])
        case "/phone/stop": return .init(chunks: [json(["stopped": true])])
        default: return .init(chunks: [json(["ok": true])])
        }
    }

    func testBearerOnEveryCallButPair() async throws {
        StubProtocol.answer(happyServer)
        let t = transport()
        let q = PairPayload(mode: .tailscale, baseURL: base, code: "c0de", pcName: "Mac", certSHA256: nil)
        let key = PhoneKey(keyID: "2a8a8032972aab9f", pub: Data([4, 1, 2]))
        let p = try await t.pair(q, deviceName: "iPhone", key: key)
        XCTAssertEqual(p, Pairing(mode: .tailscale, baseURL: base, deviceID: "d1", secret: "s3cret", pcName: "Mac",
                                  certSHA256: nil))
        try await t.connect(base: base, secret: secret)
        try await t.registerKey(key)
        _ = try await t.sendUtterance(wav: Data("RIFF".utf8))
        _ = try await t.sendText("hi")
        _ = try await t.fetchSpeech(turnID: "t1")
        _ = try await t.fetchFile(id: "f1")
        try await t.decide(approvalID: "a1", approve: false, keyID: nil, signature: nil)
        try await t.stop()
        try await t.resume(keyID: key.keyID, signature: Data([0x30]))

        let seen = StubProtocol.seen
        XCTAssertEqual(seen.map { "\($0.request.httpMethod ?? "") \($0.request.url!.path)" }, [
            "POST /phone/pair", "GET /phone/events", "POST /phone/key", "POST /phone/hear", "POST /phone/say",
            "GET /phone/speech/t1", "GET /phone/files/f1", "POST /phone/approvals/a1", "POST /phone/stop",
            "POST /phone/resume",
        ])
        XCTAssertNil(seen[0].request.value(forHTTPHeaderField: "Authorization"))  // pairing has only its code
        XCTAssertEqual(object(seen[0].body), ["code": "c0de", "device_name": "iPhone", "key_id": key.keyID,
                                              "pub": key.pub.base64EncodedString()])
        for s in seen.dropFirst() {
            XCTAssertEqual(s.request.value(forHTTPHeaderField: "Authorization"), "Bearer s3cret", s.request.url!.path)
        }
        XCTAssertEqual(object(seen[2].body), ["key_id": key.keyID, "pub": key.pub.base64EncodedString()])
        XCTAssertEqual(object(seen[9].body), ["key_id": key.keyID, "signature": Data([0x30]).base64EncodedString()])
    }

    /// Plan Task 10: Stop goes out with the stored pairing alone, no event stream needed (voice off, or the stream
    /// down): `POST /phone/stop`, Bearer, `{}`.
    func testStopNeedsNoOpenStream() async throws {
        StubProtocol.answer(happyServer)
        let t = transport()
        t.setCredentials(base: base, secret: secret)
        try await t.stop()
        XCTAssertEqual(StubProtocol.seen.map { "\($0.request.httpMethod ?? "") \($0.request.url!.path)" }, ["POST /phone/stop"])
        XCTAssertEqual(StubProtocol.seen[0].request.value(forHTTPHeaderField: "Authorization"), "Bearer s3cret")
        XCTAssertEqual(object(StubProtocol.seen[0].body), [:])
        t.setCredentials(base: nil, secret: nil)  // forgotten: nothing goes out
        do { try await t.stop(); XCTFail("sent") } catch {}
        XCTAssertEqual(StubProtocol.seen.count, 1)
    }

    func testUtteranceIsUploadedAsWAVAndWhatWasHeardComesBack() async throws {
        StubProtocol.answer(happyServer)
        let t = transport()
        try await t.connect(base: base, secret: secret)
        let wav = WAV.encode([0, 1200, -1200, 0])
        let heard = try await t.sendUtterance(wav: wav)
        XCTAssertEqual(heard, Heard(turnID: "t1", text: "call Dana back"))
        let up = try XCTUnwrap(StubProtocol.seen.last)
        XCTAssertEqual(up.request.value(forHTTPHeaderField: "Content-Type"), "audio/wav")
        XCTAssertEqual(up.body, wav)
        let turn = try await t.sendText("call Dana back")
        XCTAssertEqual(turn, "t2")
        XCTAssertEqual(object(StubProtocol.seen.last!.body), ["text": "call Dana back"])
    }

    func testDecisionsSpeechFilesAndStop() async throws {
        StubProtocol.answer(happyServer)
        let t = transport()
        try await t.connect(base: base, secret: secret)
        let sig = Data([0x30, 0x45, 0x02, 0x20])
        try await t.decide(approvalID: "a1", approve: true, keyID: "k1", signature: sig)
        XCTAssertEqual(object(StubProtocol.seen.last!.body),
                       ["decision": "approve", "key_id": "k1", "signature": sig.base64EncodedString()])
        try await t.decide(approvalID: "a1", approve: false, keyID: "k1", signature: sig)
        XCTAssertEqual(object(StubProtocol.seen.last!.body), ["decision": "decline"])  // a decline carries no signature
        try await t.stop()
        XCTAssertEqual(object(StubProtocol.seen.last!.body), [:])
        let speech = try await t.fetchSpeech(turnID: "t1")
        XCTAssertEqual(speech, Data("RIFF-speech".utf8))
        let file = try await t.fetchFile(id: "f1")
        XCTAssertEqual(file, Data("%PDF-file".utf8))
        // An id from the stream that isn't a plain name never becomes a request (no "../" to another route).
        let before = StubProtocol.seen.count
        for bad in ["../stop", "a/b", "", "x y"] {
            do { _ = try await t.fetchFile(id: bad); XCTFail("fetched \(bad)") } catch {}
            do { _ = try await t.fetchSpeech(turnID: bad); XCTFail("fetched \(bad)") } catch {}
        }
        XCTAssertEqual(StubProtocol.seen.count, before)
    }

    func testA401AnywhereIsUnauthorizedAndOtherRefusalsKeepTheirCode() async throws {
        StubProtocol.answer { r, _ in
            if r.url!.path == "/phone/approvals/a1" { return .init(status: 409, chunks: [Data(#"{"code":"already_decided"}"#.utf8)]) }
            if r.url!.path == "/phone/pair" { return .init(status: 409, chunks: [Data(#"{"code":"bad_code"}"#.utf8)]) }
            // The stream opens once; after that the Mac no longer knows the phone (removed there).
            if r.url!.path == "/phone/events", StubProtocol.seen.count == 1 { return .init(hold: true) }
            return .init(status: 401, chunks: [Data(#"{"code":"unauthorized"}"#.utf8)])
        }
        let t = transport()
        try await t.connect(base: base, secret: secret)
        do { try await transport().connect(base: base, secret: "wrong"); XCTFail("connected") } catch {
            XCTAssertEqual(error as? PairingError, .unauthorized)
        }
        let calls: [() async throws -> Void] = [
            { _ = try await t.sendUtterance(wav: Data("RIFF".utf8)) }, { _ = try await t.sendText("x") },
            { _ = try await t.fetchSpeech(turnID: "t1") }, { _ = try await t.fetchFile(id: "f1") },
            { try await t.stop() }, { try await t.registerKey(PhoneKey(keyID: "k", pub: Data([4]))) },
        ]
        for call in calls {
            do { try await call(); XCTFail("no error") } catch { XCTAssertEqual(error as? PairingError, .unauthorized) }
        }
        do { try await t.decide(approvalID: "a1", approve: false, keyID: nil, signature: nil); XCTFail("decided") } catch {
            XCTAssertEqual(error as? PairingError, .refused(409, code: "already_decided"))
        }
        let q = PairPayload(mode: .tailscale, baseURL: base, code: "old", pcName: "Mac", certSHA256: nil)
        do { _ = try await t.pair(q, deviceName: "iPhone", key: nil); XCTFail("paired") } catch {
            XCTAssertEqual(error as? PairingError, .refused(409, code: "bad_code"))
        }
    }

    func testTheEventStreamParsesIntoPhoneEvents() async throws {
        let request = #"{"approval_id":"a1","device_id":"d1","expires_at":"2030-01-07T15:02:00.000Z","nonce":"n1","payload_sha256":"\#(String(repeating: "ab", count: 32))","summary":"Pay Dana $1,250.00","tier":2,"v":1}"#
        let approval = sse("approval", ["request": request, "what_runs": "payment_record\n{\"amount_minor\":125000}"])
        var body = Data(": connected\n\n".utf8)
        body += sse("status", ["turn_id": "t1", "state": "thinking"])
        body += sse("status", ["turn_id": "t1", "state": "working", "label": "Looking up Dana"])
        body += sse("reply", ["turn_id": "t1", "text": "Booked Dana for nine."])
        body += approval
        body += sse("file", ["id": "f1", "name": "estimate.pdf"])
        body += sse("someday", ["new": true])  // an event this build doesn't know: skipped
        body += Data("event: reply\r\ndata: {\"turn_id\":\"t2\",\r\ndata: \"text\":\"two lines\"}\r\n\r\n".utf8)
        body += sse("stopped", [:] as [String: Any])
        body += sse("resumed", [:] as [String: Any])
        // Delivered in 7-byte pieces: lines and multi-byte characters split across reads still parse.
        let chunks = stride(from: 0, to: body.count, by: 7).map { body.subdata(in: $0 ..< min($0 + 7, body.count)) }
        StubProtocol.answer { _, _ in .init(chunks: chunks, hold: true) }
        let t = transport()
        try await t.connect(base: base, secret: secret)
        var got: [PhoneEvent] = []
        for try await e in t.events() {
            got.append(e)
            if got.count == 8 { break }
        }
        XCTAssertEqual(got, [
            .status(turnID: "t1", state: "thinking", label: nil),
            .status(turnID: "t1", state: "working", label: "Looking up Dana"),
            .reply(turnID: "t1", text: "Booked Dana for nine."),
            .approval(ApprovalRequest(request: request, whatRuns: "payment_record\n{\"amount_minor\":125000}")!),
            .file(id: "f1", name: "estimate.pdf"),
            .reply(turnID: "t2", text: "two lines"),
            .stopped,
            .resumed,
        ])
        XCTAssertEqual(StubProtocol.seen.first?.request.value(forHTTPHeaderField: "Accept"), "text/event-stream")
    }

    func testADroppedStreamReconnectsWithBackoffUntilA401() async throws {
        // Opens: 1 (connect) one reply, then the stream ends; 2-7 fail (5xx, the network); 8 a reply, ends;
        // 9 is a 401 (the phone was removed at the Mac): the stream ends with unauthorized.
        let opens = Counter()
        StubProtocol.answer { [self] _, _ in
            switch opens.next() {
            case 1: return .init(chunks: [sse("reply", ["turn_id": "a", "text": "first"])])
            case 2, 3, 5, 6, 7: return .init(status: 503)
            case 4: return .init(error: URLError(.networkConnectionLost))
            case 8: return .init(chunks: [sse("reply", ["turn_id": "b", "text": "again"])])
            default: return .init(status: 401)
            }
        }
        let t = transport()
        try await t.connect(base: base, secret: secret)
        var got: [PhoneEvent] = []
        var ended: Error?
        do { for try await e in t.events() { got.append(e) } } catch { ended = error }
        XCTAssertEqual(got, [.reply(turnID: "a", text: "first"), .link(up: false), .link(up: true),
                             .reply(turnID: "b", text: "again"), .link(up: false)])
        XCTAssertEqual(ended as? PairingError, .unauthorized)  // VoiceSession forgets the pairing: the pair screen
        XCTAssertEqual(sleeps.delays, [1, 2, 4, 8, 16, 30, 30, 1])  // backs off to 30 s; a good open starts again at 1
        XCTAssertEqual(opens.value, 9)
    }
}

final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    var value: Int { lock.lock(); defer { lock.unlock() }; return n }
    func next() -> Int { lock.lock(); defer { lock.unlock() }; n += 1; return n }
}

/// The text/event-stream rules the parser follows (pure).
final class SSEParserTests: XCTestCase {
    private func parse(_ s: String) -> [SSEMessage] {
        var p = SSEParser()
        return p.push(Data(s.utf8))
    }

    func testLinesBlankLinesAndComments() {
        XCTAssertEqual(parse("event: reply\ndata: {}\n\n"), [SSEMessage(event: "reply", data: "{}")])
        XCTAssertEqual(parse(": still here\n\n"), [])  // the server's keep-alive
        XCTAssertEqual(parse("event: reply\n\n"), [])  // no data: nothing to dispatch
        XCTAssertEqual(parse("data:x\n\n"), [SSEMessage(event: "message", data: "x")])  // no space after the colon
        XCTAssertEqual(parse("data:  two\n\n"), [SSEMessage(event: "message", data: " two")])  // only one space is dropped
        XCTAssertEqual(parse("data: a\ndata: b\n\n"), [SSEMessage(event: "message", data: "a\nb")])
        XCTAssertEqual(parse("id: 7\nretry: 10\nevent: x\ndata: 1\r\n\r\nevent: y\rdata: 2\r\r"),
                       [SSEMessage(event: "x", data: "1"), SSEMessage(event: "y", data: "2")])
        XCTAssertEqual(parse("event: x\ndata: 1\n"), [])  // not dispatched until the blank line
    }

    /// iOS review 2 n1: one message is at most `maxMessage` bytes. Past that the rest of the event is skipped up to
    /// its blank line (a later `event:` line in it brings nothing back), and the next event parses.
    func testAnOverlongMessageIsDroppedWholeAndTheNextOneParses() {
        let cap = SSEParser.maxMessage
        XCTAssertEqual(cap, 256 << 10)
        // Many short data lines that add up to more than the cap.
        let line = Data(("data: " + String(repeating: "b", count: 1000) + "\n").utf8)
        var p = SSEParser()
        var out: [SSEMessage] = []
        for _ in 0 ..< (cap / line.count + 2) { out += p.push(line) }
        out += p.push(Data("event: reply\ndata: {}\n\n".utf8))  // still the overlong message, up to its blank line
        XCTAssertEqual(out, [])
        XCTAssertEqual(p.push(Data("event: reply\ndata: {\"ok\":1}\n\n".utf8)),
                       [SSEMessage(event: "reply", data: "{\"ok\":1}")])
        // One overlong line, then more lines of the same message: all of it dropped.
        let huge = "data: " + String(repeating: "a", count: cap) + "\n"
        XCTAssertEqual(parse("event: status\n" + huge + "event: reply\ndata: {}\n\nevent: x\ndata: 1\n\n"),
                       [SSEMessage(event: "x", data: "1")])
        // Just under the cap: delivered whole.
        let fits = String(repeating: "c", count: cap - 64)
        XCTAssertEqual(parse("event: reply\ndata: \(fits)\n\n"), [SSEMessage(event: "reply", data: fits)])
        // Keep-alive comments are never kept, so however many come they never add up to the cap.
        var k = SSEParser()
        for _ in 0 ..< 40000 { _ = k.push(Data(": keep-alive\n".utf8)) }
        XCTAssertEqual(k.push(Data("data: 1\n\n".utf8)), [SSEMessage(event: "message", data: "1")])
    }

    func testEventsDecodeOrAreSkipped() {
        XCTAssertEqual(PhoneEvent(sse: SSEMessage(event: "status", data: #"{"turn_id":"t","state":"heard"}"#)),
                       .status(turnID: "t", state: "heard", label: nil))
        XCTAssertNil(PhoneEvent(sse: SSEMessage(event: "status", data: #"{"state":"heard"}"#)))  // no turn id
        XCTAssertNil(PhoneEvent(sse: SSEMessage(event: "reply", data: "not json")))
        XCTAssertNil(PhoneEvent(sse: SSEMessage(event: "approval", data: #"{"request":"{}","what_runs":"x"}"#)))
        XCTAssertEqual(PhoneEvent(sse: SSEMessage(event: "stopped", data: "{}")), .stopped)
        XCTAssertNil(PhoneEvent(sse: SSEMessage(event: "message", data: "{}")))
    }
}
