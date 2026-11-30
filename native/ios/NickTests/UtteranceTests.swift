import XCTest
@testable import Nick

/// Task 2: one utterance = one 16 kHz mono 16-bit WAV, cut at the end of speech (or by a tap on the orb).
final class UtteranceTests: XCTestCase {
    private func u32(_ d: Data, _ at: Int) -> UInt32 { d[at ..< at + 4].enumerated().reduce(0) { $0 | UInt32($1.1) << (8 * $1.0) } }
    private func u16(_ d: Data, _ at: Int) -> UInt16 { UInt16(d[at]) | UInt16(d[at + 1]) << 8 }

    func testWavIs16kMonoPCM() {
        let d = WAV.encode([0, 1, -1, 32767])
        XCTAssertEqual(d.count, 44 + 8)
        XCTAssertEqual(String(decoding: d[0 ..< 4], as: UTF8.self), "RIFF")
        XCTAssertEqual(u32(d, 4), 36 + 8)
        XCTAssertEqual(String(decoding: d[8 ..< 16], as: UTF8.self), "WAVEfmt ")
        XCTAssertEqual(u16(d, 20), 1)       // PCM
        XCTAssertEqual(u16(d, 22), 1)       // mono
        XCTAssertEqual(u32(d, 24), 16_000)  // sample rate
        XCTAssertEqual(u32(d, 28), 32_000)  // bytes per second
        XCTAssertEqual(u16(d, 34), 16)      // bits per sample
        XCTAssertEqual(String(decoding: d[36 ..< 40], as: UTF8.self), "data")
        XCTAssertEqual(u32(d, 40), 8)
        XCTAssertEqual(Array(d[44...]), [0, 0, 1, 0, 0xFF, 0xFF, 0xFF, 0x7F])  // little-endian samples
    }

    private let loud: Float = 0.2, quiet: Float = 0.001, chunk = 0.1

    func testSilenceIsNotAnUtterance() {
        var u = UtteranceDetector()
        for _ in 0 ..< 50 { XCTAssertEqual(u.feed(level: quiet, seconds: chunk), .quiet) }
    }

    func testSpeechThenAPauseEndsTheUtterance() {
        var u = UtteranceDetector()
        XCTAssertEqual(u.feed(level: loud, seconds: chunk), .started)
        for _ in 0 ..< 9 { XCTAssertEqual(u.feed(level: loud, seconds: chunk), .speaking) }
        // short pauses inside a sentence do not end it
        for _ in 0 ..< 5 { XCTAssertEqual(u.feed(level: quiet, seconds: chunk), .speaking) }
        XCTAssertEqual(u.feed(level: loud, seconds: chunk), .speaking)
        for _ in 0 ..< 7 { XCTAssertEqual(u.feed(level: quiet, seconds: chunk), .speaking) }
        XCTAssertEqual(u.feed(level: quiet, seconds: chunk), .ended)  // 0.8 s of quiet
        XCTAssertFalse(u.inSpeech)
    }

    func testACoughIsTooShort() {
        var u = UtteranceDetector()
        XCTAssertEqual(u.feed(level: loud, seconds: chunk), .started)
        var last = UtteranceDetector.Step.quiet
        for _ in 0 ..< 8 { last = u.feed(level: quiet, seconds: chunk) }
        XCTAssertEqual(last, .tooShort)
    }

    func testALongUtteranceIsCutAtTheLimit() {
        var u = UtteranceDetector()
        _ = u.feed(level: loud, seconds: chunk)
        var steps = 1
        while u.feed(level: loud, seconds: chunk) == .speaking { steps += 1 }
        XCTAssertEqual(Double(steps + 1) * chunk, UtteranceDetector.maxLength, accuracy: 0.11)
    }

    func testTapEndsNowAndIsQuietWhenNothingWasSaid() {
        var u = UtteranceDetector()
        XCTAssertEqual(u.endNow(), .quiet)
        for _ in 0 ..< 5 { _ = u.feed(level: loud, seconds: chunk) }
        XCTAssertEqual(u.endNow(), .ended)
        XCTAssertFalse(u.inSpeech)
    }
}
