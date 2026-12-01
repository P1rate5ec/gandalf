import XCTest
@testable import Nick

/// Plan Task 10, the phone side: "stop stop stop" (three stops in one heard text, any case, any punctuation).
final class StopPhraseTests: XCTestCase {
    func testThreeStopsInOneHeardTextAreStop() {
        for s in ["stop stop stop", "Stop, stop, STOP!", "stop. Stop? stop…", "STOP-STOP-STOP", "okay stop stop stop now",
                  "Stop! Stop! Stop! Stop!", "\"stop\" stop; stop", "stop\nstop\tstop", "stop, please stop, stop"] {
            XCTAssertTrue(isStopPhrase(s), s)
        }
        for s in ["", "stop", "stop stop", "stop the music", "stopstopstop", "stopping stop stop", "non-stop stop",
                  "Stop. Don't stop.", "top top top", "stops stops stops"] {
            XCTAssertFalse(isStopPhrase(s), s)
        }
    }
}

/// Plan Task 10, the phone side: the Stop button and "stop stop stop" both call `POST /phone/stop` at once
/// (`docs/phone/contract.md`: Bearer, `{}` -> `{stopped: true}`), also with voice off or the event stream down.
@MainActor
final class StopTests: XCTestCase {
    private var transport: FakeTransport!
    private var audio: FakeAudio!
    private var store: MemoryStore!
    private var session: VoiceSession!

    private let mac = Pairing(mode: .tailscale, baseURL: URL(string: "https://mac.example.ts.net")!, deviceID: "d1",
                              secret: "s3cret", pcName: "Mac", certSHA256: nil)
    private let wav = WAV.encode([0, 1200, -1200, 0])

    override func setUp() {
        transport = FakeTransport()
        audio = FakeAudio()
        store = MemoryStore()
        XCTAssertNoThrow(try store.save(mac))
        session = VoiceSession(transport: transport, audio: audio, store: store,
                               approvals: ApprovalCenter(signer: SoftwareSigner()))
    }

    private func eventually(_ what: String, _ check: () -> Bool) async {
        let end = Date().addingTimeInterval(2)
        while !check(), Date() < end { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(check(), what)
    }

    func testTheButtonStopsWithVoiceOff() async {
        XCTAssertEqual(session.state, .idle)  // voice never started: no event stream
        XCTAssertTrue(session.showsStop)
        await session.sendControl(.stop)
        XCTAssertEqual(transport.stops, 1)
        XCTAssertEqual(transport.connects, 0)
        XCTAssertEqual(transport.credentials?.base, mac.baseURL)  // straight from the stored pairing
        XCTAssertEqual(transport.credentials?.secret, "s3cret")
        XCTAssertTrue(session.agentStopped)
        XCTAssertEqual(session.orb, .stopped)
        XCTAssertFalse(session.showsStop)  // Resume instead
    }

    func testTheButtonStopsWhileTheStreamIsDown() async {
        await session.toggle()
        transport.emit(.link(up: false))
        await eventually("the stream is down") { session.shownRoom == .down }
        XCTAssertTrue(session.showsStop)
        await session.sendControl(.stop)
        XCTAssertEqual(transport.stops, 1)
        XCTAssertTrue(session.agentStopped)
    }

    func testStopIsOnScreenWheneverAComputerIsPairedAndNothingIsStopped() async {
        XCTAssertTrue(session.showsStop)  // voice off
        await session.toggle()
        XCTAssertTrue(session.showsStop)  // voice on
        transport.emit(.status(turnID: "t1", state: "working", label: "Sending the estimate"))
        await eventually("a task runs") { session.turnID == "t1" }
        XCTAssertTrue(session.showsStop)
        transport.emit(.stopped)  // pressed at the Mac
        await eventually("stopped") { session.agentStopped }
        XCTAssertFalse(session.showsStop)
        transport.emit(.resumed)
        await eventually("resumed") { !session.agentStopped }
        XCTAssertTrue(session.showsStop)
        await session.forget()
        XCTAssertFalse(session.showsStop)  // nothing paired: nothing to stop
        XCTAssertNil(transport.credentials)  // the old secret is gone from the transport too
    }

    func testSayingStopStopStopStopsAtOnce() async {
        transport.heardText = "Stop, stop, STOP!"
        await session.toggle()
        audio.utter(wav)
        await eventually("stopped at the server") { transport.stops == 1 }
        XCTAssertTrue(session.agentStopped)
        XCTAssertEqual(session.lastHeard, "Stop, stop, STOP!")
    }

    func testSayingStopStopStopWhileTheStreamIsDownStillStops() async {
        transport.heardText = "stop stop stop"
        await session.toggle()
        transport.emit(.link(up: false))
        await eventually("the stream is down") { session.shownRoom == .down }
        audio.utter(wav)
        await eventually("stopped at the server") { transport.stops == 1 }
    }

    func testAnOrdinaryUtteranceDoesNotStop() async {
        transport.heardText = "stop the music"
        await session.toggle()
        audio.utter(wav)
        await eventually("heard") { session.lastHeard == "stop the music" }
        XCTAssertEqual(transport.stops, 0)
        XCTAssertFalse(session.agentStopped)
    }

    func testAFailedStopSaysSoAndA401ForgetsThePairing() async {
        transport.stopError = URLError(.timedOut)
        await session.sendControl(.stop)
        XCTAssertFalse(session.agentStopped)
        XCTAssertTrue(session.lastError?.contains("Press Stop at the Mac") ?? false)
        XCTAssertNotNil(store.load())
        transport.stopError = PairingError.unauthorized
        await session.sendControl(.stop)
        XCTAssertNil(store.load())
        XCTAssertNil(session.pairing)
        XCTAssertNil(transport.credentials)
        XCTAssertEqual(session.link, .needsPairing)
        XCTAssertTrue(session.lastError?.contains("Press Stop at the Mac") ?? false)
    }

    func testPairingGivesTheTransportTheNewSecret() async {
        let err = await session.pair(link: "nick://pair?v=1&u=https%3A%2F%2Fother.tail1.ts.net&c=c0de&n=Other")
        XCTAssertNil(err)
        XCTAssertEqual(transport.credentials?.base, URL(string: "https://other.tail1.ts.net"))
        XCTAssertEqual(transport.credentials?.secret, "s-new")
        await session.sendControl(.stop)
        XCTAssertEqual(transport.stops, 1)
    }
}
