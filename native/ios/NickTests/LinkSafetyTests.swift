import XCTest
@testable import Nick

/// O-0138 S5 (security review): tapped pairing links are confirmed first.
final class LinkSafetyTests: XCTestCase {
    func testTappedPairLinkNamesTheComputerAndWhereItIs() throws {
        let link = "\(appSlug)://pair?v=1&m=tailscale&u=https%3A%2F%2Fevil.example%3A8788&c=x&n=Home%20Mac&fp="
            + String(repeating: "ab", count: 32)
        let text = try XCTUnwrap(pairLinkConfirmation(link))
        XCTAssertTrue(text.contains("Home Mac"))
        XCTAssertTrue(text.contains("evil.example"))  // the reviewer's page: the user sees where it really goes
        XCTAssertNil(pairLinkConfirmation("https://example.com"))
    }
}
