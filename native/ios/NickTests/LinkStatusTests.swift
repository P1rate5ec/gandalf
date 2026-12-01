// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
@testable import Nick
import XCTest

/// The paired computer, the status line, plain-word errors.
final class LinkStatusTests: XCTestCase {
    func pc(_ id: String, _ url: String, name: String = "pc") -> Pairing {
        Pairing(mode: .tailscale, baseURL: URL(string: url)!, deviceID: id, secret: "s-\(id)", pcName: name, certSHA256: nil)
    }

    func testPairingAgainReplacesTheComputer() throws {
        let store = MemoryStore()
        XCTAssertNil(store.load())
        try store.save(pc("mac", "https://192.0.2.1:8788", name: "Mac"))
        try store.save(pc("mac2", "https://192.0.2.1:8788", name: "Mac"))  // paired again: one computer, the new one
        XCTAssertEqual(store.load()?.deviceID, "mac2")
    }

    func testUnauthorizedForgetsTheComputer() throws {
        let store = MemoryStore()
        try store.save(pc("mac", "https://192.0.2.1"))
        XCTAssertTrue(forgetIfUnauthorized(PairingError.unauthorized, store: store))
        XCTAssertNil(store.load())
        XCTAssertEqual(initialLink(store), .needsPairing)
    }

    func testPlainMessagesHaveNoCodes() {
        let errors: [Error] = [URLError(.cancelled), URLError(.secureConnectionFailed), URLError(.notConnectedToInternet),
                               URLError(.timedOut), URLError(.badServerResponse), PairingError.http(500),
                               PairingError.http(403), NSError(domain: "x", code: -9802)]
        for e in errors {
            let m = plainMessage(e, pcName: "Desk PC")
            XCTAssertNil(m.range(of: #"-\d"#, options: .regularExpression), m)  // no "-1200" style codes on screen
            XCTAssertFalse(m.isEmpty)
        }
        XCTAssertTrue(plainMessage(URLError(.cancelled), pcName: "Desk PC").contains("pair again"))
        XCTAssertTrue(plainMessage(URLError(.notConnectedToInternet), pcName: "Desk PC").contains("offline"))
        XCTAssertTrue(plainMessage(URLError(.timedOut), pcName: "Desk PC").contains("Desk PC"))
    }

    func testTailscaleUnreachableSaysOpenTailscale() {
        let s = classifyFailure(URLError(.timedOut), mode: .tailscale, onLocalLink: true, localNetworkDenied: false)
        XCTAssertEqual(s, .tailscaleUnreachable)
        XCTAssertTrue(s?.message(pcName: "Mac").contains("Tailscale") ?? false)
        // non-network errors still get no specific status on Tailscale
        XCTAssertNil(classifyFailure(URLError(.badServerResponse), mode: .tailscale, onLocalLink: true, localNetworkDenied: false))
    }
}
