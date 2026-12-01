// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import CryptoKit
import XCTest
@testable import Nick

/// The shared approval vector (`tests/fixtures/phone/approval_vector.json`), read by the server's tests too.
struct ApprovalVector {
    let pub: Data
    let keyID: String
    let request: String
    let signedText: String
    let signedBytes: Data
    let signature: Data
    let payloadText: String
    let summary: String

    static func load(file: StaticString = #filePath) throws -> ApprovalVector {
        let root = URL(fileURLWithPath: "\(file)").deletingLastPathComponent()  // NickTests
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()  // repo root
        let data = try Data(contentsOf: root.appendingPathComponent("tests/fixtures/phone/approval_vector.json"))
        let o = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let signedText = try XCTUnwrap(o["signed_text"] as? String)
        XCTAssertTrue(signedText.hasSuffix("\napprove"))
        let hex = try XCTUnwrap(o["signed_bytes_hex"] as? String)
        let req = try XCTUnwrap(o["request"] as? [String: Any])
        return ApprovalVector(
            pub: try XCTUnwrap(Data(base64Encoded: XCTUnwrap(o["pub_x963_base64"] as? String))),
            keyID: try XCTUnwrap(o["key_id"] as? String),
            request: String(signedText.dropLast("\napprove".count)),
            signedText: signedText,
            signedBytes: try XCTUnwrap(Data(hexString: hex)),
            signature: try XCTUnwrap(Data(base64Encoded: XCTUnwrap(o["signature_der_base64"] as? String))),
            payloadText: try XCTUnwrap(o["payload_text"] as? String),
            summary: try XCTUnwrap(req["summary"] as? String))
    }

    /// The `approval` event's two fields for this vector (contract: `what_runs` = action, newline, payload).
    func approvalRequest() throws -> ApprovalRequest {
        try XCTUnwrap(ApprovalRequest(request: request, whatRuns: "payment_record\n" + payloadText))
    }
}

extension Data {
    init?(hexString s: String) {
        guard s.count % 2 == 0 else { return nil }
        var out = Data()
        var i = s.startIndex
        while i < s.endIndex {
            let j = s.index(i, offsetBy: 2)
            guard let b = UInt8(s[i ..< j], radix: 16) else { return nil }
            out.append(b)
            i = j
        }
        self = out
    }
}

/// A software key that also records every message it was asked to sign.
final class RecordingSigner: ApprovalSigner {
    let inner = SoftwareSigner()
    private(set) var signed: [Data] = []
    var keyID: String { inner.keyID }
    var publicKeyX963: Data { inner.publicKeyX963 }
    func sign(_ message: Data, reason: String) throws -> Data {
        signed.append(message)
        return try inner.sign(message, reason: reason)
    }
}

/// A key whose signature always fails: Face ID re-enrolled (`invalidated`), or Face ID cancelled.
struct BrokenSigner: ApprovalSigner {
    struct Failed: Error {}
    var invalidated = true
    let inner = SoftwareSigner()
    var keyID: String { inner.keyID }
    var publicKeyX963: Data { inner.publicKeyX963 }
    func sign(_: Data, reason _: String) throws -> Data { throw Failed() }
    func isInvalidated(by _: Error) -> Bool { invalidated }
}

/// Plan Task 9: the approval sheet on signed decisions (spec D6, contract ruling R7). Software keys: the simulator
/// has no Secure Enclave.
@MainActor
final class ApprovalTests: XCTestCase {
    private var decisions: [TransportDecision] = []

    private func center(_ signer: ApprovalSigner?) -> ApprovalCenter {
        let c = ApprovalCenter(signer: signer)
        c.decide = { [weak self] in self?.decisions.append($0) }
        return c
    }

    private func request(id: String = "a1", tier: Int = 2, expires: Date = Date().addingTimeInterval(120),
                         runs: String = "send_estimate\n{\"to\":\"Dana\"}") -> ApprovalRequest {
        let iso = ISO8601DateFormatter().string(from: expires)
        let r = #"{"approval_id":"\#(id)","device_id":"d1","expires_at":"\#(iso)","nonce":"n1","payload_sha256":"\#(String(repeating: "ab", count: 32))","summary":"Send the estimate to Dana","tier":\#(tier),"v":1}"#
        return ApprovalRequest(request: r, whatRuns: runs)!
    }

    // MARK: The shared vector

    func testSignedBytesAreExactlyTheSharedVector() throws {
        let v = try ApprovalVector.load()
        let r = try v.approvalRequest()
        XCTAssertEqual(r.signedBytes, v.signedBytes)  // UTF-8 of request + "\napprove", verbatim
        XCTAssertEqual(r.signedBytes, Data(v.signedText.utf8))
        XCTAssertEqual(r.request, v.request)  // kept as sent, never re-serialised
        XCTAssertEqual(r.summary, v.summary)  // incl. the em dash and the quotes, read from the request
        XCTAssertEqual(r.tier, 2)
        XCTAssertEqual(r.approvalID, "0b5e1c2a-7d4f-4e8a-9c3b-2f6d8e1a4b57")
    }

    func testTheVectorsSignatureVerifiesWithItsKey() throws {
        let v = try ApprovalVector.load()
        let pub = try P256.Signing.PublicKey(x963Representation: v.pub)
        XCTAssertEqual(SoftwareSigner.keyID(for: v.pub), v.keyID)
        let sig = try P256.Signing.ECDSASignature(derRepresentation: v.signature)
        XCTAssertTrue(pub.isValidSignature(sig, for: try v.approvalRequest().signedBytes))
        XCTAssertFalse(pub.isValidSignature(sig, for: Data(v.request.utf8)))  // the request alone is not a yes
        XCTAssertFalse(pub.isValidSignature(sig, for: Data((v.request + "\ndecline").utf8)))
    }

    // MARK: The sheet

    func testTheCardShowsOnlyWhatTheRequestAndWhatRunsSay() throws {
        let v = try ApprovalVector.load()
        let card = ApprovalCard(request: try v.approvalRequest())
        XCTAssertEqual(card.id, "0b5e1c2a-7d4f-4e8a-9c3b-2f6d8e1a4b57")
        XCTAssertEqual(card.summary, v.summary)
        XCTAssertEqual(card.tier, 2)
        XCTAssertEqual(card.tierLabel, "Needs Face ID")
        XCTAssertEqual(card.action, "payment_record")
        XCTAssertEqual(card.title, "Payment")
        XCTAssertEqual(card.runs, v.payloadText)  // exactly what runs, outside the signed bytes
        XCTAssertTrue(card.needsFaceID)
        let send = ApprovalCard(request: request(tier: 1))
        XCTAssertEqual(send.title, "Send Estimate")
        XCTAssertEqual(send.runs, "{\"to\":\"Dana\"}")
        XCTAssertEqual(ApprovalCard(request: request(runs: "no_payload")).runs, "")
    }

    func testApproveSignsExactlyTheSignedBytes() async throws {
        let v = try ApprovalVector.load()
        let signer = RecordingSigner()
        let c = center(signer)
        c.show(try v.approvalRequest())
        c.show(try v.approvalRequest())  // sent again after a reconnect: still one card
        XCTAssertEqual(c.cards.count, 1)
        let err = await c.approve(c.cards[0], now: Date(timeIntervalSince1970: 1_800_000_000))
        XCTAssertNil(err)
        XCTAssertEqual(signer.signed, [v.signedBytes])  // the only thing Face ID signed
        let d = try XCTUnwrap(decisions.first)
        XCTAssertEqual(d.approvalID, "0b5e1c2a-7d4f-4e8a-9c3b-2f6d8e1a4b57")
        XCTAssertTrue(d.approve)
        XCTAssertEqual(d.keyID, signer.keyID)
        let pub = try P256.Signing.PublicKey(x963Representation: signer.publicKeyX963)
        let sig = try P256.Signing.ECDSASignature(derRepresentation: XCTUnwrap(d.signature))
        XCTAssertTrue(pub.isValidSignature(sig, for: v.signedBytes))
        XCTAssertTrue(c.cards.isEmpty)
    }

    func testDeclineSendsNoSignature() async {
        let signer = RecordingSigner()
        let c = center(signer)
        c.show(request(id: "a1"))
        let err = await c.deny(c.cards[0])
        XCTAssertNil(err)
        XCTAssertEqual(decisions, [TransportDecision(approvalID: "a1", approve: false, keyID: nil, signature: nil)])
        XCTAssertEqual(signer.signed, [])  // no Face ID for a no
        XCTAssertTrue(c.cards.isEmpty)
        let noKey = center(nil)  // no Face ID on the phone: it can still refuse
        noKey.show(request(id: "a2"))
        XCTAssertNotNil(noKey.keyProblem)
        XCTAssertFalse(noKey.cards[0].canApprove(now: Date(), hasSigner: false))
        let refused = await noKey.approve(noKey.cards[0])
        XCTAssertNotNil(refused)
        _ = await noKey.deny(noKey.cards[0])
        XCTAssertEqual(decisions.last, TransportDecision(approvalID: "a2", approve: false, keyID: nil, signature: nil))
    }

    func testAnExpiredRequestCannotBeApprovedFromTheUI() async {
        let signer = RecordingSigner()
        let c = center(signer)
        let expires = Date(timeIntervalSince1970: 1_900_000_000)
        c.show(request(expires: expires))
        let card = c.cards[0]
        XCTAssertTrue(card.canApprove(now: expires.addingTimeInterval(-1), hasSigner: true))
        XCTAssertFalse(card.canApprove(now: expires, hasSigner: true))  // the button greys out
        let late = await c.approve(card, now: expires.addingTimeInterval(1))
        XCTAssertNotNil(late)
        XCTAssertEqual(signer.signed, [])
        XCTAssertEqual(decisions, [])
        XCTAssertEqual(c.cards.count, 1)  // kept: the server decides expiry; he can still decline
    }

    func testTier1IsAPlainTapAndTier3IsNeverApprovedHere() async throws {
        let c = center(nil)  // no Face ID needed for a tier-1 tap
        c.show(request(id: "t1", tier: 1))
        let card = try XCTUnwrap(c.cards.first)
        XCTAssertFalse(card.needsFaceID)
        XCTAssertTrue(card.canApprove(now: Date(), hasSigner: false))
        let err = await c.approve(card)
        XCTAssertNil(err)
        XCTAssertEqual(decisions, [TransportDecision(approvalID: "t1", approve: true, keyID: nil, signature: nil)])
        let mac = ApprovalCard(request: request(id: "t3", tier: 3))
        XCTAssertFalse(mac.canApprove(now: Date(), hasSigner: true))  // tier 3 is the Mac's
        XCTAssertEqual(mac.tierLabel, "Only at the Mac")
    }

    func testARefusalLeavesOnlyCloseAndANetworkFailureKeepsTheCard() async throws {
        let signer = RecordingSigner()
        let c = ApprovalCenter(signer: signer)
        c.decide = { _ in throw URLError(.timedOut) }
        c.show(request(id: "a1"))
        let lost = await c.approve(c.cards[0])
        XCTAssertNotNil(lost)
        XCTAssertEqual(c.cards.count, 1)  // didn't reach the Mac: try again
        XCTAssertNil(c.refusals["a1"])
        c.decide = { _ in throw PairingError.refused(409, code: "already_decided") }
        let done = await c.approve(c.cards[0])
        XCTAssertNotNil(done)
        XCTAssertNotNil(c.refusals["a1"])  // the sheet now offers only Close
        let signs = signer.signed.count
        let again = await c.approve(c.cards[0])
        XCTAssertNotNil(again)
        XCTAssertEqual(signer.signed.count, signs)  // nothing more is signed for a settled request
        c.close("a1")
        XCTAssertTrue(c.cards.isEmpty)
        XCTAssertNil(c.refusals["a1"])
    }

    // MARK: iOS review 2 m1: the key while the phone is locked, and after Face ID changed

    func testOnlyAMissingKeyIsMadeAnyOtherKeychainErrorWaits() {
        XCTAssertEqual(keyLoadStep(errSecSuccess), .use)
        XCTAssertEqual(keyLoadStep(errSecItemNotFound), .create)
        XCTAssertEqual(keyLoadStep(errSecInteractionNotAllowed), .retryLater)  // the phone is locked
        XCTAssertEqual(keyLoadStep(errSecAuthFailed), .retryLater)
        XCTAssertEqual(keyLoadStep(errSecNotAvailable), .retryLater)
    }

    func testOnlyAChangedFaceIDMakesAFailedSignatureABrokenKey() {
        let a = Data([1]), b = Data([2])
        XCTAssertTrue(biometryChanged(cancelled: false, stored: a, current: b))  // faces added or removed
        XCTAssertTrue(biometryChanged(cancelled: false, stored: a, current: nil))  // Face ID turned off
        XCTAssertFalse(biometryChanged(cancelled: false, stored: a, current: a))  // not him, or not now
        XCTAssertFalse(biometryChanged(cancelled: true, stored: a, current: b))  // he cancelled
        XCTAssertFalse(biometryChanged(cancelled: false, stored: nil, current: b))  // no record: can't tell
    }

    func testALockedPhoneLoadsTheKeyLaterAndNeverMakesANewOne() async {
        let key = RecordingSigner()
        var loads = 0, renews = 0
        let c = ApprovalCenter(load: { loads += 1; return loads <= 2 ? .later : .ready(key) },
                               renew: { renews += 1; return .ready(SoftwareSigner()) })
        c.decide = { [weak self] in self?.decisions.append($0) }
        XCTAssertNil(c.signer)  // made while locked (a Lock Screen control): no key in memory yet
        XCTAssertNotNil(c.keyProblem)
        c.reloadSigner()  // the app comes forward, still locked
        XCTAssertNil(c.signer)
        c.show(request(id: "a1"))
        let err = await c.approve(c.cards[0])  // unlocked now: the key loads before signing
        XCTAssertNil(err)
        XCTAssertEqual(key.signed.count, 1)
        XCTAssertEqual(decisions.first?.keyID, key.keyID)
        XCTAssertNil(c.keyProblem)
        c.reloadSigner()
        XCTAssertEqual(loads, 3)  // loaded once it worked, not again
        XCTAssertEqual(renews, 0)  // never a new key behind his back
    }

    func testAKeyFaceIDNoLongerOpensAsksToPairAgainAndOnlyPairingMakesANewOne() async throws {
        let fresh = RecordingSigner()
        var renews = 0
        let c = ApprovalCenter(load: { .ready(BrokenSigner()) }, renew: { renews += 1; return .ready(fresh) })
        c.decide = { [weak self] in self?.decisions.append($0) }
        c.show(request(id: "a1"))
        let err = await c.approve(c.cards[0])
        XCTAssertEqual(err, ApprovalCenter.pairAgain)
        XCTAssertEqual(c.keyProblem, ApprovalCenter.pairAgain)
        XCTAssertNil(c.signer)
        XCTAssertEqual(decisions, [])
        c.reloadSigner()  // the broken key is not loaded again, and no new one is made
        XCTAssertNil(c.signer)
        XCTAssertEqual(renews, 0)
        let key = c.keyForPairing()  // Pair again: only now a new key, sent with the pairing
        XCTAssertEqual(renews, 1)
        XCTAssertEqual(key, PhoneKey(keyID: fresh.keyID, pub: fresh.publicKeyX963))
        XCTAssertNil(c.keyProblem)
        // A stored key that no longer unwraps at load: the same "pair again", no new key.
        let gone = ApprovalCenter(load: { .invalidated }, renew: { renews += 1; return .ready(fresh) })
        XCTAssertEqual(gone.keyProblem, ApprovalCenter.pairAgain)
        XCTAssertEqual(renews, 1)
    }

    func testACancelledFaceIDKeepsTheKey() async {
        let c = ApprovalCenter(signer: BrokenSigner(invalidated: false))
        c.decide = { [weak self] in self?.decisions.append($0) }
        c.show(request(id: "a1"))
        let err = await c.approve(c.cards[0])
        XCTAssertEqual(err, "Face ID didn't confirm it, so nothing was approved.")
        XCTAssertNotNil(c.signer)
        XCTAssertNil(c.keyProblem)
        XCTAssertEqual(c.cards.count, 1)  // he can try again
    }

    // MARK: iOS review 2 m2

    func testClearAllDropsEveryCardAndSettledRefusal() async {
        let c = center(RecordingSigner())
        c.show(request(id: "a1"))
        c.show(request(id: "a2"))
        c.decide = { _ in throw PairingError.refused(409, code: "already_decided") }
        _ = await c.approve(c.cards[0])
        XCTAssertNotNil(c.refusals["a1"])
        c.clearAll()
        XCTAssertTrue(c.cards.isEmpty)
        XCTAssertTrue(c.refusals.isEmpty)
    }

    func testKeyStatusAndConnectedRegistersEveryTime() async {
        XCTAssertEqual(readKeyStatus(200), .ok)
        XCTAssertEqual(readKeyStatus(409), .conflict)
        XCTAssertEqual(readKeyStatus(404), .old)
        XCTAssertEqual(readKeyStatus(nil), .failed)
        let c = ApprovalCenter(signer: SoftwareSigner())
        var posts = 0
        c.postKey = { _ in posts += 1; return posts == 1 ? nil : 200 }  // first try: the Mac not answering
        await c.connected()
        await c.connected()  // the next connect posts again (idempotent on the Mac)
        XCTAssertEqual(posts, 2)
        XCTAssertNil(c.keyProblem)
        c.postKey = { _ in 409 }
        await c.connected()
        XCTAssertNotNil(c.keyProblem)  // a different key on file: pair again
    }
}
