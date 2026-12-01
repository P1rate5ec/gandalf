// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import CryptoKit
import Foundation
import LocalAuthentication
import Security
import UIKit
import UserNotifications

/// The phone side of tier-2 approvals (spec D6, plan Task 9). The server asks before a payment or a risky action;
/// this shows a card built only from the request it sent (and what runs), and a yes is that request's exact bytes
/// signed by a Secure Enclave key that needs Face ID for every signature.

/// What signs. Real phone: Secure Enclave. Tests: a software P-256 key (the simulator has no Secure Enclave).
protocol ApprovalSigner {
    var keyID: String { get }
    /// 65-byte X9.63 uncompressed P-256 point (what the computer stores on first use).
    var publicKeyX963: Data { get }
    /// DER ECDSA over SHA-256(message). `reason` is the Face ID prompt.
    func sign(_ message: Data, reason: String) throws -> Data
}

extension ApprovalSigner {
    static func keyID(for pub: Data) -> String {
        SHA256.hash(data: pub).prefix(8).map { String(format: "%02x", $0) }.joined()
    }
}

struct SoftwareSigner: ApprovalSigner {
    let key = P256.Signing.PrivateKey()
    var publicKeyX963: Data { key.publicKey.x963Representation }
    var keyID: String { Self.keyID(for: publicKeyX963) }
    func sign(_ message: Data, reason _: String) throws -> Data { try key.signature(for: message).derRepresentation }
}

/// The key never leaves the Secure Enclave; the Keychain holds only its wrapped handle (this device only).
struct EnclaveSigner: ApprovalSigner {
    private static let account = "approval-key-v1"
    private let handle: Data
    let publicKeyX963: Data
    var keyID: String { Self.keyID(for: publicKeyX963) }

    /// nil when there is no Secure Enclave or no Face ID / Touch ID set up.
    static func load() -> EnclaveSigner? {
        guard SecureEnclave.isAvailable else { return nil }
        if let blob = keychainRead(), let k = try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob) {
            return EnclaveSigner(handle: blob, publicKeyX963: k.publicKey.x963Representation)
        }
        var err: Unmanaged<CFError>?
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                                                       [.privateKeyUsage, .biometryCurrentSet], &err),
              let k = try? SecureEnclave.P256.Signing.PrivateKey(accessControl: ac) else { return nil }
        keychainWrite(k.dataRepresentation)
        return EnclaveSigner(handle: k.dataRepresentation, publicKeyX963: k.publicKey.x963Representation)
    }

    func sign(_ message: Data, reason: String) throws -> Data {
        let ctx = LAContext()
        ctx.localizedReason = reason
        let k = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: handle, authenticationContext: ctx)
        return try k.signature(for: message).derRepresentation  // Face ID happens here
    }

    private static func query() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "approvals",
         kSecAttrAccount as String: account]
    }

    private static func keychainRead() -> Data? {
        var q = query()
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
    }

    private static func keychainWrite(_ blob: Data) {
        SecItemDelete(query() as CFDictionary)
        var q = query()
        q[kSecValueData as String] = blob
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
        SecItemAdd(q as CFDictionary, nil)
    }
}

/// One card: a request from the server's `approval` event (spec D6, contract ruling R7). Everything shown comes from
/// the request (summary, tier, expiry) or `what_runs` (the action and its exact payload); nothing else.
struct ApprovalCard: Identifiable, Equatable {
    let request: ApprovalRequest

    init(request: ApprovalRequest) { self.request = request }

    var id: String { request.approvalID }
    var summary: String { request.summary }
    var tier: Int { request.tier }
    var expiresAt: Date { request.expiresAt }
    var action: String { request.action }
    var runs: String { request.runs }
    /// 0 and 1: a plain tap; 2: Face ID signs `request.signedBytes`; 3 is the Mac's and never approved here.
    var needsFaceID: Bool { tier >= 2 }

    var tierLabel: String {
        switch tier {
        case ...1: "A tap is enough"
        case 2: "Needs Face ID"
        default: "Only at the Mac"
        }
    }

    /// Whether Approve is offered. The phone's clock only greys the button out; the server judges expiry.
    func canApprove(now: Date, hasSigner: Bool) -> Bool {
        !request.isExpired(now: now) && tier <= 2 && (!needsFaceID || hasSigner)
    }

    /// "send estimate" from "send_estimate"; payments say so plainly.
    var title: String {
        if action.hasPrefix("payment") { return "Payment" }
        if action.isEmpty { return "Approval" }
        return action.replacingOccurrences(of: "_", with: " ").capitalized
    }
}

/// Words for a decision the server refused (`docs/phone/contract.md`, decision refusals).
func decisionRefusal(_ code: String) -> String {
    switch code {
    case "already_decided": return "This was already answered."
    case "expired": return "Too late: the request expired."
    case "bad_signature": return "Your computer didn't accept this phone's signature. Pair again."
    case "needs_phone", "no_device": return "Your computer doesn't know this phone's key. Pair again."
    case "at_the_mac": return "This one can only be approved at the Mac."
    case "tampered": return "What would run changed after you were asked, so nothing runs."
    case "run_not_live": return "The task this was for has ended."
    default: return "Your computer said no (\(code))."
    }
}

@MainActor
final class ApprovalCenter: ObservableObject {
    static let shared = ApprovalCenter(signer: EnclaveSigner.load())

    @Published private(set) var cards: [ApprovalCard] = []
    @Published private(set) var keyProblem: String?
    /// Requests the server already settled (answered, expired, refused): the sheet offers only Close.
    @Published private(set) var refusals: [String: String] = [:]
    let signer: ApprovalSigner?
    /// Set by VoiceSession: the decision goes to the server (`VoiceTransport.decide`).
    var decide: (TransportDecision) async throws -> Void = { _ in }
    /// Set by VoiceSession: registers this phone's key with the server; the HTTP status, or nil.
    var postKey: (ApprovalSigner) async -> Int? = { _ in nil }

    init(signer: ApprovalSigner?) {
        self.signer = signer
        keyProblem = signer == nil ? "Face ID isn't set up on this phone, so it can only refuse." : nil
    }

    /// After every connect (idempotent on the server).
    func connected() async {
        guard let signer else { return }
        if readKeyStatus(await postKey(signer)) == .conflict {
            keyProblem = "This computer already has a different key for this phone. Pair again."
            AppLog.record("approval key refused: conflict")
        }
    }

    /// A request on the server's event stream (VoiceSession): the sheet shows it.
    func show(_ request: ApprovalRequest) {
        let card = ApprovalCard(request: request)
        guard !cards.contains(where: { $0.id == card.id }) else { return }  // sent again after a reconnect
        cards.append(card)
        AppLog.record("approval asked: \(card.action)")
        if UIApplication.shared.applicationState != .active { notify(card) }
    }

    /// Face ID over exactly `request.signedBytes` (tier 2), or a plain tap (tier 0-1), then the decision.
    /// Returns words to show, or nil when the server took it.
    func approve(_ card: ApprovalCard, now: Date = Date()) async -> String? {
        if let settled = refusals[card.id] { return settled }
        guard card.canApprove(now: now, hasSigner: signer != nil) else {
            if card.request.isExpired(now: now) { return "This request has expired, so it can't be approved. You can still refuse it." }
            if card.tier > 2 { return "This one can only be approved at the Mac." }
            return keyProblem ?? "Face ID isn't set up on this phone, so it can only refuse."
        }
        var keyID: String?
        var signature: Data?
        if card.needsFaceID, let signer {
            let bytes = card.request.signedBytes
            let reason = "Approve: \(card.summary.isEmpty ? card.title : card.summary)"
            do {
                signature = try await Task.detached { try signer.sign(bytes, reason: reason) }.value
                keyID = signer.keyID
            } catch {
                return "Face ID didn't confirm it, so nothing was approved."
            }
        }
        return await send(TransportDecision(approvalID: card.id, approve: true, keyID: keyID, signature: signature), card)
    }

    /// No signature, no Face ID.
    func deny(_ card: ApprovalCard) async -> String? {
        if refusals[card.id] != nil { close(card.id); return nil }
        return await send(TransportDecision(approvalID: card.id, approve: false, keyID: nil, signature: nil), card)
    }

    private func send(_ d: TransportDecision, _ card: ApprovalCard) async -> String? {
        do {
            try await decide(d)
        } catch let PairingError.refused(_, code) {
            let words = decisionRefusal(code)
            refusals[card.id] = words
            AppLog.record("approval refused by the server: \(code)")
            return words
        } catch {
            return "That answer didn't reach your computer. Try again."
        }
        AppLog.record("approval \(d.approve ? "approved" : "declined"): \(card.action)")
        close(card.id)
        return nil
    }

    func close(_ id: String) {
        cards.removeAll { $0.id == id }
        refusals[id] = nil
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["approval-\(id)"])
    }

    private func notify(_ card: ApprovalCard) {
        let c = UNMutableNotificationContent()
        c.title = "Approval needed"
        c.body = card.summary.isEmpty ? card.title : card.summary
        c.sound = .default
        c.interruptionLevel = .timeSensitive
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "approval-\(card.id)", content: c,
                                                                     trigger: nil))
    }
}
