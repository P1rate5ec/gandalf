// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
@testable import Nick
import XCTest

/// Keychain stand-in for tests.
final class MemoryStore: SecretStore {
    private var pairing: Pairing?
    func load() -> Pairing? { pairing }
    func save(_ p: Pairing) throws { pairing = p }
    func clear() { pairing = nil }
}

final class PairingTests: XCTestCase {
    func testErrorCodesShowURLAndStreamCodes() {
        let e = NSError(domain: NSURLErrorDomain, code: -1200, userInfo: ["_kCFStreamErrorCodeKey": -9802])
        XCTAssertEqual(errorCodes(e), "(-1200/-9802)")
        XCTAssertEqual(errorCodes(NSError(domain: NSURLErrorDomain, code: -999)), "(-999)")
    }

    let fp = String(repeating: "ab", count: 32)

    func link(_ query: String) -> String { "app://pair?" + query }

    func testParseTailscale() throws {
        let p = try XCTUnwrap(parsePairURL(link("v=1&m=tailscale&u=https%3A%2F%2Fpc.tail1.ts.net&c=abc123&n=Office%20PC")))
        XCTAssertEqual(p, PairPayload(mode: .tailscale, baseURL: URL(string: "https://pc.tail1.ts.net")!,
                                      code: "abc123", pcName: "Office PC", certSHA256: nil))
    }

    /// Review m3: ATS is on and nothing is pinned, so only https on a Tailscale name pairs.
    func testParseRefusesLANAndAnyHostButTailscale() throws {
        XCTAssertNil(parsePairURL(link("v=1&m=lan&u=https://192.168.1.20:18788&c=abc&n=pc&fp=" + fp)))
        XCTAssertNil(parsePairURL(link("v=1&m=lan&u=https://pc.tail1.ts.net&c=abc&n=pc")))  // LAN mode at all
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=https://192.168.1.20:18788&c=abc&n=pc")))
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=https://evil.example&c=abc&n=pc")))
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=https://ts.net&c=abc&n=pc")))
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=https://pc.ts.net.evil.example&c=abc&n=pc")))
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=https://me@pc.tail1.ts.net&c=abc&n=pc")))
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=http://pc.tail1.ts.net&c=abc&n=pc")))
        let p = try XCTUnwrap(parsePairURL(link("v=1&u=https://Mac.Tail1.ts.net:8443&c=abc&n=pc&fp=" + fp)))
        XCTAssertEqual(p.mode, .tailscale)  // no m: Tailscale; a stray fingerprint is not used
        XCTAssertNil(p.certSHA256)
        XCTAssertEqual(p.baseURL.port, 8443)
    }

    /// iOS review 2 n2: a port is 1 to 65535.
    func testParseRefusesAPortOutOfRange() throws {
        XCTAssertNil(parsePairURL(link("v=1&u=https://pc.tail1.ts.net:99999&c=abc")))
        XCTAssertNil(parsePairURL(link("v=1&u=https://pc.tail1.ts.net:65536&c=abc")))
        XCTAssertNil(parsePairURL(link("v=1&u=https://pc.tail1.ts.net:0&c=abc")))
        XCTAssertEqual(try XCTUnwrap(parsePairURL(link("v=1&u=https://pc.tail1.ts.net:65535&c=abc"))).baseURL.port, 65535)
        XCTAssertEqual(try XCTUnwrap(parsePairURL(link("v=1&u=https://pc.tail1.ts.net&c=abc"))).baseURL.port, nil)
    }

    func testParseRejectsWrongVersion() {
        XCTAssertNil(parsePairURL(link("v=2&m=tailscale&u=https://pc.ts.net&c=abc&n=pc")))
        XCTAssertNil(parsePairURL(link("m=tailscale&u=https://pc.ts.net&c=abc&n=pc")))
        XCTAssertNil(parsePairURL(link("v=1&m=wan&u=https://pc.ts.net&c=abc&n=pc")))
        XCTAssertNil(parsePairURL("app://other?v=1&m=tailscale&u=https://pc.ts.net&c=abc&n=pc"))
        XCTAssertNil(parsePairURL("not a url"))
    }

    func testParseRejectsHTTP() {
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=http://pc.ts.net&c=abc&n=pc")))
        XCTAssertNil(parsePairURL(link("v=1&m=lan&u=http://192.168.1.20:18788&c=abc&n=pc&fp=" + fp)))
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=https://&c=abc&n=pc")))
    }

    func testParseRejectsMissingCode() {
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=https://pc.ts.net&n=pc")))
        XCTAssertNil(parsePairURL(link("v=1&m=tailscale&u=https://pc.ts.net&c=&n=pc")))
    }

    func testParseTrimsWhitespaceAndDefaultsName() throws {
        let p = try XCTUnwrap(parsePairURL("  " + link("v=1&m=tailscale&u=https://pc.ts.net&c=abc") + "\n"))
        XCTAssertEqual(p.pcName, "pc.ts.net")
    }

    func testInMemoryStoreRoundTrip() throws {
        let store: SecretStore = MemoryStore()
        XCTAssertNil(store.load())
        let p = Pairing(mode: .lan, baseURL: URL(string: "https://192.168.1.20:18788")!, deviceID: "d1",
                        secret: "s", pcName: "pc", certSHA256: fp)
        try store.save(p)
        XCTAssertEqual(store.load(), p)
        // What KeychainStore stores: the Codable round trip must be lossless.
        XCTAssertEqual(try JSONDecoder().decode(Pairing.self, from: JSONEncoder().encode(p)), p)
        store.clear()
        XCTAssertNil(store.load())
    }
}

// MARK: - Task 15: pairing in the app, off-LAN message, Stop

final class AppPairingTests: XCTestCase {
    let lan = Pairing(mode: .lan, baseURL: URL(string: "https://192.168.1.20:18788")!, deviceID: "d1",
                      secret: "s", pcName: "pc", certSHA256: String(repeating: "ab", count: 32))

    func testUnauthorizedClearsPairing() throws {
        let store = MemoryStore()
        try store.save(lan)
        XCTAssertTrue(forgetIfUnauthorized(PairingError.unauthorized, store: store))
        XCTAssertEqual(classifyFailure(PairingError.unauthorized, mode: .lan, onLocalLink: true, localNetworkDenied: false),
                       .needsPairing)
        XCTAssertNil(store.load())
        // other errors (429, 500, the network) keep the pairing
        try store.save(lan)
        for e: Error in [PairingError.http(429), PairingError.http(500), URLError(.timedOut)] {
            XCTAssertFalse(forgetIfUnauthorized(e, store: store))
        }
        XCTAssertNotNil(store.load())
    }

    func testNoPairingShowsPairView() throws {
        let store = MemoryStore()
        XCTAssertEqual(initialLink(store), .needsPairing)
        try store.save(lan)
        XCTAssertEqual(initialLink(store), .ok)
    }

    func testUnreachableShowsOffLanMessage() {
        let down = URLError(.cannotConnectToHost)
        XCTAssertEqual(classifyFailure(down, mode: .lan, onLocalLink: false, localNetworkDenied: false), .offHomeNetwork)
        XCTAssertEqual(classifyFailure(URLError(.timedOut), mode: .lan, onLocalLink: true, localNetworkDenied: false), .pcNotAnswering)
        XCTAssertEqual(classifyFailure(down, mode: .lan, onLocalLink: true, localNetworkDenied: true), .localNetworkDenied)
        XCTAssertEqual(classifyFailure(down, mode: .tailscale, onLocalLink: false, localNetworkDenied: false), .tailscaleUnreachable)
        XCTAssertNil(classifyFailure(URLError(.badServerResponse), mode: .lan, onLocalLink: false, localNetworkDenied: false))
        // every status the UI can show has words for the user
        for s in [LinkStatus.needsPairing, .offHomeNetwork, .pcNotAnswering, .localNetworkDenied, .tailscaleUnreachable] {
            XCTAssertFalse(s.message(pcName: "pc").isEmpty)
        }
    }

    func testPairResponseMakesPairing() throws {
        let q = try XCTUnwrap(parsePairURL("app://pair?v=1&m=tailscale&u=https://desk.tail1.ts.net&c=abc&n=Desk"))
        let body = Data(#"{"device_id":"d9","secret":"x","name":"DESK-PC"}"#.utf8)
        let p = try readPairResponse(q, status: 200, data: body)
        XCTAssertEqual(p, Pairing(mode: .tailscale, baseURL: q.baseURL, deviceID: "d9", secret: "x",
                                  pcName: "Desk", certSHA256: nil))
        XCTAssertThrowsError(try readPairResponse(q, status: 401, data: Data()))  // code used, late, or wrong
    }
}
