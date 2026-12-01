// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import UserNotifications
import XCTest
@testable import Nick

/// O-0137: tapping a notification crashed the app (async delegate thunk finished on a background thread).
final class NotificationTapTests: XCTestCase {
    func testOnlyTheDisconnectedNoticeReconnects() {
        XCTAssertTrue(VoiceSession.reconnectsOnTap("voice-disconnected"))
        XCTAssertFalse(VoiceSession.reconnectsOnTap("something-else"))
    }

}
