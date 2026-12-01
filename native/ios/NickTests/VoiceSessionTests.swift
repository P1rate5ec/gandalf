import CryptoKit
import XCTest
@testable import Nick

/// Task 2: VoiceSession talks only to a VoiceTransport (spec D2, HTTPS turns). FakeTransport is the server,
/// FakeAudio the mic and speaker; nothing here touches the network, the Keychain or the Live Activity.
@MainActor
final class VoiceSessionTests: XCTestCase {
    private var transport: FakeTransport!
    private var audio: FakeAudio!
    private var approvals: ApprovalCenter!
    private var signer: SoftwareSigner!
    private var store: MemoryStore!
    private var session: VoiceSession!

    private let mac = Pairing(mode: .tailscale, baseURL: URL(string: "https://mac.example.ts.net")!, deviceID: "d1",
                              secret: "s3cret", pcName: "Mac", certSHA256: nil)
    private let wav = WAV.encode([0, 1200, -1200, 0])

    override func setUp() {
        transport = FakeTransport()
        audio = FakeAudio()
        signer = SoftwareSigner()
        approvals = ApprovalCenter(signer: signer)
        store = MemoryStore()
        XCTAssertNoThrow(try store.save(mac))
        session = VoiceSession(transport: transport, audio: audio, store: store, approvals: approvals)
    }

    /// The session reads the event stream on its own task; wait (up to 2 s) for it to catch up.
    private func eventually(_ what: String, _ check: () -> Bool) async {
        let end = Date().addingTimeInterval(2)
        while !check(), Date() < end { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(check(), what)
    }

    private func request(id: String = "ap1", tier: Int = 2, expires: Date = Date().addingTimeInterval(120)) -> ApprovalRequest {
        let payload = #"{"approval_id":"\#(id)","device_id":"d1","expires_at":\#(Int(expires.timeIntervalSince1970)),"nonce":"n1","payload_sha256":"\#(String(repeating: "ab", count: 32))","summary":"Send the estimate to Dana","tier":\#(tier),"v":1}"#
        return ApprovalRequest(request: payload, whatRuns: "send_estimate\n{\"to\":\"Dana\"}")!
    }

    func testStartConnectsWithTheStoredSecretAndListens() async {
        await session.toggle()
        XCTAssertEqual(transport.connected?.base, mac.baseURL)
        XCTAssertEqual(transport.connected?.secret, "s3cret")
        XCTAssertEqual(session.state, .listening)
        XCTAssertTrue(audio.started)
        XCTAssertTrue(audio.listening)
        XCTAssertEqual(session.shownRoom, .up)
    }

    func testAnUtteranceYieldsThinkingThenTheReplyText() async {
        await session.toggle()
        audio.utter(wav)
        await eventually("the WAV went to the server") { transport.utterances == [wav] }
        await eventually("what the server heard") { session.lastHeard == "heard you" }
        XCTAssertEqual(session.turnID, "turn-1")
        transport.emit(.status(turnID: "turn-1", state: "thinking", label: nil))
        await eventually("thinking") { session.cues.cue == .thinking }
        XCTAssertNil(session.lastReply)
        transport.emit(.reply(turnID: "turn-1", text: "Booked Dana for nine."))
        await eventually("the reply text") { session.lastReply == "Booked Dana for nine." }
        await eventually("its speech plays") { audio.played == [FakeTransport.speech("turn-1")] }
        XCTAssertEqual(session.orb, .speaking)
        XCTAssertFalse(audio.listening)  // half duplex: the mic is closed while it talks
        audio.finishPlaying()
        await eventually("listening again after the reply") { audio.listening }
    }

    func testStoppedSetsTheOrbToStoppedAndDropsQueuedAudio() async {
        await session.toggle()
        transport.emit(.reply(turnID: "t1", text: "first"))
        await eventually("the first reply plays") { audio.isPlaying }
        transport.emit(.reply(turnID: "t2", text: "second"))
        await eventually("the second waits behind it") { session.queuedSpeech == 1 }
        transport.emit(.stopped)
        await eventually("the orb shows stopped") { session.orb == .stopped }
        XCTAssertTrue(session.agentStopped)
        XCTAssertEqual(session.queuedSpeech, 0)
        XCTAssertFalse(audio.isPlaying)
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(audio.played, [FakeTransport.speech("t1")])  // the queued reply never plays
        transport.emit(.resumed)
        await eventually("resumed") { !session.agentStopped && session.orb != .stopped }
    }

    func testAReplyArrivingAfterStopIsNotSpoken() async {
        await session.toggle()
        transport.emit(.stopped)
        await eventually("stopped") { session.agentStopped }
        transport.emit(.reply(turnID: "late", text: "too late"))
        await eventually("the text still shows") { session.lastReply == "too late" }
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(audio.played, [])
    }

    /// Review M2: a reply's speech download that hangs must not hold up the event stream; a Stop is handled at once.
    func testAHungSpeechDownloadNeverHoldsUpTheStream() async {
        transport.holdSpeech = ["t1"]
        await session.toggle()
        transport.emit(.reply(turnID: "t1", text: "first"))
        await eventually("its download hangs") { transport.isHolding("t1") }
        transport.emit(.status(turnID: "t2", state: "thinking", label: nil))
        await eventually("a later status is still read") { session.turnID == "t2" }
        transport.emit(.approval(request()))
        await eventually("a later approval still shows") { !approvals.cards.isEmpty }
        transport.emit(.stopped)
        await eventually("Stop is handled at once") { session.agentStopped && session.orb == .stopped }
        transport.release("t1")
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(audio.played, [])  // asked for before the Stop: never plays
        XCTAssertEqual(session.queuedSpeech, 0)
    }

    func testRepliesPlayInArrivalOrderWhateverOrderTheirDownloadsFinish() async {
        transport.holdSpeech = ["t1"]
        await session.toggle()
        transport.emit(.reply(turnID: "t1", text: "first"))
        transport.emit(.reply(turnID: "t2", text: "second"))
        await eventually("both texts read") { session.lastReply == "second" }
        await eventually("the first download hangs") { transport.isHolding("t1") }
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(audio.played, [])  // the second is downloaded but waits its turn
        transport.release("t1")
        await eventually("the first plays first") { audio.played == [FakeTransport.speech("t1")] }
        audio.finishPlaying()
        await eventually("then the second") { audio.played == [FakeTransport.speech("t1"), FakeTransport.speech("t2")] }
    }

    func testACutInDropsADownloadStillInFlight() async {
        transport.holdSpeech = ["t2"]
        await session.toggle()
        transport.emit(.reply(turnID: "t1", text: "a long answer"))
        await eventually("it talks") { audio.isPlaying }
        transport.emit(.reply(turnID: "t2", text: "and more"))
        await eventually("the next download hangs") { transport.isHolding("t2") }
        await session.tapOrb()  // cut in
        transport.release("t2")
        try? await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(audio.played, [FakeTransport.speech("t1")])
        XCTAssertFalse(session.agentStopped)
        transport.emit(.reply(turnID: "t3", text: "new"))  // later replies still play
        await eventually("a later reply plays") { audio.played.last == FakeTransport.speech("t3") }
    }

    func testAnApprovalEventShowsTheSheet() async throws {
        await session.toggle()
        transport.emit(.approval(request()))
        await eventually("the sheet's card") { approvals.cards.first?.id == "ap1" }
        let card = try XCTUnwrap(approvals.cards.first)
        XCTAssertEqual(card.summary, "Send the estimate to Dana")
        XCTAssertTrue(card.needsFaceID)
        transport.emit(.approval(request()))  // sent again: still one card
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(approvals.cards.count, 1)
    }

    func testApprovingSignsTheExactPayloadAndDecides() async throws {
        await session.toggle()
        let req = request()
        transport.emit(.approval(req))
        await eventually("the card") { !approvals.cards.isEmpty }
        let err = await approvals.approve(approvals.cards[0])
        XCTAssertNil(err)
        await eventually("decided") { transport.decisions.count == 1 }
        let d = transport.decisions[0]
        XCTAssertEqual(d.approvalID, "ap1")
        XCTAssertTrue(d.approve)
        XCTAssertEqual(d.keyID, signer.keyID)
        let sig = try P256.Signing.ECDSASignature(derRepresentation: XCTUnwrap(d.signature))
        let pub = try P256.Signing.PublicKey(x963Representation: signer.publicKeyX963)
        XCTAssertTrue(pub.isValidSignature(sig, for: Data((req.request + "\napprove").utf8)))
        XCTAssertEqual(req.signedBytes, Data((req.request + "\napprove").utf8))
    }

    func testDeclineSendsNoSignature() async {
        await session.toggle()
        transport.emit(.approval(request()))
        await eventually("the card") { !approvals.cards.isEmpty }
        _ = await approvals.deny(approvals.cards[0])
        await eventually("decided") { transport.decisions.count == 1 }
        XCTAssertEqual(transport.decisions[0], .init(approvalID: "ap1", approve: false, keyID: nil, signature: nil))
    }

    func testAFailedUploadAsksAgainAndSendsNothing() async {
        await session.toggle()
        transport.utteranceError = URLError(.networkConnectionLost)
        audio.utter(wav)
        await eventually("say that again") { session.cues.cue == .didntCatch }
        XCTAssertEqual(transport.utterances, [])
    }

    func testUnauthorizedForgetsThePairingAndGoesIdle() async {
        transport.connectError = PairingError.unauthorized
        await session.toggle()
        XCTAssertNil(store.load())
        XCTAssertNil(session.pairing)
        XCTAssertEqual(session.state, .idle)
        XCTAssertEqual(session.link, .needsPairing)
        XCTAssertFalse(audio.started)
    }

    func testA401OnTheStreamForgetsThePairingAndShowsPairing() async {
        await session.toggle()
        transport.fail(PairingError.unauthorized)  // the phone was removed at the Mac
        await eventually("back to pairing") { session.link == .needsPairing }
        XCTAssertNil(store.load())
        XCTAssertNil(session.pairing)
        XCTAssertEqual(session.state, .idle)
    }

    // MARK: iOS review 2 m2 and n2: nothing from a pairing outlives it, and any 401 ends it

    /// Voice on, one approval card open, one reply playing and one queued.
    private func cardAndSpeech() async {
        await session.toggle()
        transport.emit(.approval(request(id: "a1")))
        transport.emit(.reply(turnID: "t1", text: "first"))
        transport.emit(.reply(turnID: "t2", text: "second"))
        await eventually("a card, a reply playing and one queued") {
            approvals.cards.count == 1 && audio.isPlaying && session.queuedSpeech == 1
        }
    }

    private func assertNothingLeft(_ what: String) {
        XCTAssertTrue(approvals.cards.isEmpty, what)
        XCTAssertEqual(session.queuedSpeech, 0, what)
        XCTAssertFalse(audio.isPlaying, what)
    }

    func testForgetDropsCardsAndSpeech() async {
        await cardAndSpeech()
        await session.forget()
        assertNothingLeft("forget")
    }

    func testPairingAnotherComputerDropsCardsAndSpeech() async {
        await cardAndSpeech()
        let err = await session.pair(link: "nick://pair?v=1&u=https%3A%2F%2Fother.tail1.ts.net&c=c0de&n=Other")
        XCTAssertNil(err)
        assertNothingLeft("pair")
        XCTAssertEqual(store.load()?.pcName, "Other")
    }

    func testAFailedPairingKeepsTheCards() async {
        await cardAndSpeech()
        transport.pairError = PairingError.refused(409, code: "bad_code")
        _ = await session.pair(link: "nick://pair?v=1&u=https%3A%2F%2Fother.tail1.ts.net&c=c0de&n=Other")
        XCTAssertEqual(approvals.cards.count, 1)  // still paired with the Mac that asked
        XCTAssertEqual(store.load()?.pcName, "Mac")
    }

    func testA401OnTheStreamDropsCardsAndSpeech() async {
        await cardAndSpeech()
        transport.fail(PairingError.unauthorized)
        await eventually("back to pairing") { session.link == .needsPairing }
        assertNothingLeft("401 on the stream")
    }

    private func assertForgotten(_ what: String) {
        XCTAssertNil(store.load(), what)
        XCTAssertNil(session.pairing, what)
        XCTAssertEqual(session.state, .idle, what)
        XCTAssertEqual(session.link, .needsPairing, what)
        XCTAssertTrue(approvals.cards.isEmpty, what)
    }

    func testA401OnADecisionForgetsThePairing() async {
        await session.toggle()
        transport.emit(.approval(request(id: "a1")))
        await eventually("the card") { !approvals.cards.isEmpty }
        transport.decideError = PairingError.unauthorized
        _ = await approvals.deny(approvals.cards[0])
        assertForgotten("decide")
    }

    func testA401OnTypedTextForgetsThePairing() async {
        await session.toggle()
        transport.textError = PairingError.unauthorized
        let sent = await session.sendText("call Dana")
        XCTAssertFalse(sent)
        assertForgotten("say")
    }

    func testA401OnAnUtteranceForgetsThePairing() async {
        await session.toggle()
        transport.utteranceError = PairingError.unauthorized
        audio.utter(wav)
        await eventually("back to pairing") { session.link == .needsPairing }
        assertForgotten("hear")
    }

    func testA401OnTheKeyForgetsThePairing() async {
        transport.keyError = PairingError.unauthorized
        await session.toggle()  // every connect registers the key
        assertForgotten("key")
    }

    func testOtherFailuresKeepThePairing() async {
        await session.toggle()
        transport.textError = PairingError.refused(429, code: "rate_limited")
        _ = await session.sendText("x")
        transport.utteranceError = URLError(.timedOut)
        audio.utter(wav)
        await eventually("say that again") { session.cues.cue == .didntCatch }
        XCTAssertNotNil(store.load())
        XCTAssertEqual(session.state, .listening)
    }

    func testTheLinkEventMovesTheStatusLine() async {
        await session.toggle()
        XCTAssertEqual(session.shownRoom, .up)
        transport.emit(.link(up: false))
        await eventually("down") { session.shownRoom == .down }
        transport.emit(.link(up: true))
        await eventually("up again") { session.shownRoom == .up }
        XCTAssertEqual(session.state, .listening)  // the transport reconnects; the conversation carries on
    }

    func testAFileIsFetchedIntoTheInbox() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let inbox = ShowInbox(dir: dir)
        session = VoiceSession(transport: transport, audio: audio, store: store, approvals: approvals, inbox: inbox)
        await session.toggle()
        transport.emit(.file(id: "f1", name: "Estimate 104.PDF"))
        await eventually("in the inbox") { inbox.items.first?.id == "f1.pdf" }
        XCTAssertEqual(transport.files, ["f1"])
        XCTAssertEqual(inbox.items.first?.caption, "Estimate 104.PDF")
        XCTAssertEqual(try Data(contentsOf: inbox.url(for: XCTUnwrap(inbox.items.first))), FakeTransport.file("f1"))
        XCTAssertEqual(inboxFileName(id: "f2", name: "../../evil"), "f2")  // nothing but a short extension is kept
        XCTAssertEqual(inboxFileName(id: "f3", name: "a.tar.gz"), "f3.gz")
        XCTAssertEqual(inboxFileName(id: "f4", name: "x.p/df"), "f4")
    }

    func testPairingGoesThroughTheTransportWithTheKey() async throws {
        store.clear()
        session = VoiceSession(transport: transport, audio: audio, store: store, approvals: approvals)
        let link = "nick://pair?v=1&m=tailscale&u=https%3A%2F%2Fmac.tail1.ts.net&c=c0de&n=Mac"
        let err = await session.pair(link: link)
        XCTAssertNil(err)
        XCTAssertEqual(transport.pairs.first?.link.code, "c0de")
        XCTAssertEqual(transport.pairs.first?.key, PhoneKey(keyID: signer.keyID, pub: signer.publicKeyX963))
        XCTAssertEqual(store.load()?.secret, "s-new")
        XCTAssertEqual(session.link, .ok)
        transport.pairError = PairingError.refused(409, code: "already_paired")
        let refused = await session.pair(link: link)
        XCTAssertTrue(refused?.contains("already has a phone paired") ?? false)
    }

    func testConnectRegistersTheApprovalKey() async {
        await session.toggle()
        await eventually("key sent") { transport.keys == [PhoneKey(keyID: signer.keyID, pub: signer.publicKeyX963)] }
    }

    func testTappingTheOrbWhileItTalksCutsIn() async {
        await session.toggle()
        transport.emit(.reply(turnID: "t1", text: "a long answer"))
        await eventually("it talks") { audio.isPlaying }
        transport.emit(.reply(turnID: "t2", text: "and more"))
        await eventually("queued") { session.queuedSpeech == 1 }
        await session.tapOrb()
        XCTAssertFalse(audio.isPlaying)
        XCTAssertEqual(session.queuedSpeech, 0)
        await eventually("listening again") { audio.listening }
        XCTAssertFalse(session.agentStopped)  // cutting in is local; it does not stop the assistant
    }

    func testTappingTheOrbWhileListeningEndsTheUtterance() async {
        await session.toggle()
        await session.tapOrb()
        XCTAssertEqual(audio.ends, 1)
    }

    func testTypedTextGoesToTheServer() async {
        await session.toggle()
        let ok = await session.sendText("  call Dana back  ")
        XCTAssertTrue(ok)
        XCTAssertEqual(transport.texts, ["call Dana back"])
    }

    func testStopButtonStopsAtTheServer() async {
        await session.toggle()
        await session.sendControl(.stop)
        XCTAssertEqual(transport.stops, 1)
        XCTAssertTrue(session.agentStopped)
    }
}

/// The pure pieces the transport carries: the approval request (spec D6) and the decision sent back.
final class PhoneMessageTests: XCTestCase {
    private let sha = String(repeating: "ab", count: 32)

    private func payload(_ fields: String) -> String {
        #"{"approval_id":"a1","device_id":"d1","nonce":"n","payload_sha256":"\#(sha)","summary":"Pay $22.50","tier":2,"v":1,\#(fields)}"#
    }

    func testRequestParsesAndKeepsThePayloadExactly() throws {
        let p = payload(#""expires_at":1893456000"#)
        let r = try XCTUnwrap(ApprovalRequest(request: p, whatRuns: "x"))
        XCTAssertEqual(r.request, p)  // signed as sent, never re-serialised
        XCTAssertEqual(r.approvalID, "a1")
        XCTAssertEqual(r.tier, 2)
        XCTAssertEqual(r.summary, "Pay $22.50")
        XCTAssertEqual(r.expiresAt, Date(timeIntervalSince1970: 1_893_456_000))
        XCTAssertEqual(try XCTUnwrap(ApprovalRequest(request: payload(#""expires_at":"2030-01-01T00:00:00Z""#), whatRuns: "x")).expiresAt,
                       Date(timeIntervalSince1970: 1_893_456_000))
    }

    func testRequestRefusesAnythingIncomplete() {
        XCTAssertNil(ApprovalRequest(request: "not json", whatRuns: "x"))
        XCTAssertNil(ApprovalRequest(request: payload(#""expires_at":"soon""#), whatRuns: "x"))
        XCTAssertNil(ApprovalRequest(request: #"{"approval_id":"a1","v":1}"#, whatRuns: "x"))
        let v2 = payload(#""expires_at":1"#).replacingOccurrences(of: #""v":1"#, with: #""v":2"#)
        XCTAssertNil(ApprovalRequest(request: v2, whatRuns: "x"))
        let boolTier = payload(#""expires_at":1"#).replacingOccurrences(of: #""tier":2"#, with: #""tier":true"#)
        XCTAssertNil(ApprovalRequest(request: boolTier, whatRuns: "x"))
        let halfTier = payload(#""expires_at":1"#).replacingOccurrences(of: #""tier":2"#, with: #""tier":2.5"#)
        XCTAssertNil(ApprovalRequest(request: halfTier, whatRuns: "x"))  // a tier is a whole number
    }
}
