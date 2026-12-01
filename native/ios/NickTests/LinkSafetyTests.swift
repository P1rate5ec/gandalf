// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import XCTest
@testable import Nick

/// O-0138 S5 (security review): tapped pairing links are confirmed first.
final class LinkSafetyTests: XCTestCase {
    func testTappedPairLinkNamesTheComputerAndWhereItIs() throws {
        let link = "\(appSlug)://pair?v=1&m=tailscale&u=https%3A%2F%2Fevil.tail9.ts.net%3A8788&c=x&n=Home%20Mac"
        let text = try XCTUnwrap(pairLinkConfirmation(link))
        XCTAssertTrue(text.contains("Home Mac"))
        XCTAssertTrue(text.contains("evil.tail9.ts.net"))  // the reviewer's page: the user sees where it really goes
        XCTAssertNil(pairLinkConfirmation("https://example.com"))
        // Review m3: a link to anything but a Tailscale name is not even offered.
        XCTAssertNil(pairLinkConfirmation("\(appSlug)://pair?v=1&m=tailscale&u=https%3A%2F%2Fevil.example&c=x&n=Home%20Mac"))
    }
}
