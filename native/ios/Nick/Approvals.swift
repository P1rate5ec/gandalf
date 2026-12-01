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
    /// After `sign` threw: true when this key can never sign again (Face ID re-enrolled), so only pairing again
    /// (with a new key) helps. false for a cancel or a face that didn't match.
    func isInvalidated(by error: Error) -> Bool
}

extension ApprovalSigner {
    static func keyID(for pub: Data) -> String {
        SHA256.hash(data: pub).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    func isInvalidated(by _: Error) -> Bool { false }
}

/// What loading the approval key found (iOS review 2 m1).
enum SignerLoad {
    case ready(ApprovalSigner)
    /// No Secure Enclave, or no Face ID / Touch ID set up: the phone can only refuse.
    case unavailable
    /// The Keychain can't be read now (the phone is locked, or another Keychain error): load it again later.
    /// Never a reason to make a new key: that would replace the one the computer knows (409 `key_conflict`).
    case later
    /// The stored key no longer opens (Face ID re-enrolled, or its handle won't unwrap): pair again.
    case invalidated
}

/// What a Keychain read's status means for the approval key. Only "no such item" makes a new key; anything else
/// (`errSecInteractionNotAllowed` while locked, `errSecAuthFailed`, ...) waits and loads again later.
enum KeyLoadStep: Equatable { case use, create, retryLater }

func keyLoadStep(_ status: OSStatus) -> KeyLoadStep {
    switch status {
    case errSecSuccess: .use
    case errSecItemNotFound: .create
    default: .retryLater
    }
}

/// A failed signature means a key Face ID can no longer open only when he didn't cancel and the enrolled faces
/// changed since the key was made (`.biometryCurrentSet` then invalidates it for good). With no record of the
/// faces at the key's making, it can't be told.
func biometryChanged(cancelled: Bool, stored: Data?, current: Data?) -> Bool {
    !cancelled && stored != nil && stored != current
}

struct SoftwareSigner: ApprovalSigner {
    let key = P256.Signing.PrivateKey()
    var publicKeyX963: Data { key.publicKey.x963Representation }
    var keyID: String { Self.keyID(for: publicKeyX963) }
    func sign(_ message: Data, reason _: String) throws -> Data { try key.signature(for: message).derRepresentation }
}

/// The key never leaves the Secure Enclave; the Keychain holds only its wrapped handle (this device only) and, as
/// the item's `kSecAttrGeneric`, the enrolled faces' state hash at the key's making.
struct EnclaveSigner: ApprovalSigner {
    private static let account = "approval-key-v1"
    private let handle: Data
    private let biometry: Data?
    let publicKeyX963: Data
    var keyID: String { Self.keyID(for: publicKeyX963) }

    /// The stored key; a new one only when none is stored (iOS review 2 m1: a locked phone reads as `.later`).
    static func load() -> SignerLoad {
        guard SecureEnclave.isAvailable else { return .unavailable }
        let (status, blob, bio) = keychainRead()
        switch keyLoadStep(status) {
        case .retryLater:
            return .later
        case .create:
            return make()
        case .use:
            guard let blob, let k = try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob) else {
                return .invalidated
            }
            return .ready(EnclaveSigner(handle: blob, biometry: bio, publicKeyX963: k.publicKey.x963Representation))
        }
    }

    /// Pairing again after the key stopped opening: a new key replaces the old one.
    static func renew() -> SignerLoad {
        guard SecureEnclave.isAvailable else { return .unavailable }
        SecItemDelete(query() as CFDictionary)
        return make()
    }

    /// A new key, used only once its handle is stored (otherwise the next start would make yet another).
    private static func make() -> SignerLoad {
        var err: Unmanaged<CFError>?
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                                                       [.privateKeyUsage, .biometryCurrentSet], &err),
              let k = try? SecureEnclave.P256.Signing.PrivateKey(accessControl: ac) else { return .unavailable }
        let bio = currentBiometry()
        guard keychainAdd(k.dataRepresentation, biometry: bio) == errSecSuccess else { return .later }
        return .ready(EnclaveSigner(handle: k.dataRepresentation, biometry: bio, publicKeyX963: k.publicKey.x963Representation))
    }

    func sign(_ message: Data, reason: String) throws -> Data {
        let ctx = LAContext()
        ctx.localizedReason = reason
        let k = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: handle, authenticationContext: ctx)
        return try k.signature(for: message).derRepresentation  // Face ID happens here
    }

    func isInvalidated(by error: Error) -> Bool {
        let cancels: [LAError.Code] = [.userCancel, .appCancel, .systemCancel, .userFallback]
        let cancelled = (error as? LAError).map { cancels.contains($0.code) } ?? false
        return biometryChanged(cancelled: cancelled, stored: biometry, current: Self.currentBiometry())
    }

    /// The enrolled faces' state (changes when a face is added or removed); nil with no Face ID set up.
    private static func currentBiometry() -> Data? {
        let ctx = LAContext()
        _ = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        return ctx.domainState.biometry.stateHash
    }

    private static func query() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "approvals",
         kSecAttrAccount as String: account]
    }

    /// The read's status, the handle and the stored faces' state.
    private static func keychainRead() -> (OSStatus, Data?, Data?) {
        var q = query()
        q[kSecReturnData as String] = true
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        let item = out as? [String: Any]
        return (status, item?[kSecValueData as String] as? Data, item?[kSecAttrGeneric as String] as? Data)
    }

    /// Adds, never overwrites: only `renew` removes a stored key.
    private static func keychainAdd(_ blob: Data, biometry: Data?) -> OSStatus {
        var q = query()
        q[kSecValueData as String] = blob
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
        if let biometry { q[kSecAttrGeneric as String] = biometry }
        return SecItemAdd(q as CFDictionary, nil)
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
    static let shared = ApprovalCenter(load: EnclaveSigner.load, renew: EnclaveSigner.renew)

    static let noFaceID = "Face ID isn't set up on this phone, so it can only refuse."
    static let locked = "Unlock this phone to approve. Refusing still works."
    static let pairAgain = "Face ID changed on this phone, so its approval key no longer works. Pair again to make a new one."

    @Published private(set) var cards: [ApprovalCard] = []
    @Published private(set) var keyProblem: String?
    /// Requests the server already settled (answered, expired, refused): the sheet offers only Close.
    @Published private(set) var refusals: [String: String] = [:]
    /// nil until the key loads (iOS review 2 m1: made while the phone was locked, it loads later).
    @Published private(set) var signer: ApprovalSigner?
    /// Set by VoiceSession: the decision goes to the server (`VoiceTransport.decide`).
    var decide: (TransportDecision) async throws -> Void = { _ in }
    /// Set by VoiceSession: registers this phone's key with the server; the HTTP status, or nil.
    var postKey: (ApprovalSigner) async -> Int? = { _ in nil }

    private let loadKey: () -> SignerLoad
    private let renewKey: () -> SignerLoad
    /// The stored key no longer opens: nothing loads it again and nothing makes a new one until pairing.
    private var keyBroken = false

    init(load: @escaping () -> SignerLoad, renew: @escaping () -> SignerLoad) {
        loadKey = load
        renewKey = renew
        reloadSigner()
    }

    /// A fixed key (tests), or none.
    convenience init(signer: ApprovalSigner?) {
        let fixed: () -> SignerLoad = { signer.map { .ready($0) } ?? .unavailable }
        self.init(load: fixed, renew: fixed)
    }

    /// Loads the key when none is in memory: at start, when the app comes forward, when the sheet shows, before
    /// signing and on connect. Never makes a new key while one is stored, nor after the key broke.
    func reloadSigner() {
        guard signer == nil, !keyBroken else { return }
        apply(loadKey())
    }

    /// Pairing: the key to send. After the key broke, this is the only place a new one is made.
    func keyForPairing() -> PhoneKey? {
        if keyBroken {
            keyBroken = false
            apply(renewKey())
        } else {
            reloadSigner()
        }
        return signer.map { PhoneKey(keyID: $0.keyID, pub: $0.publicKeyX963) }
    }

    private func apply(_ load: SignerLoad) {
        switch load {
        case let .ready(s):
            signer = s
            keyProblem = nil
        case .unavailable:
            signer = nil
            keyProblem = Self.noFaceID
        case .later:
            signer = nil
            keyProblem = Self.locked
            AppLog.record("approval key not readable now: later")
        case .invalidated:
            signer = nil
            keyBroken = true
            keyProblem = Self.pairAgain
            AppLog.record("approval key no longer opens: pair again")
        }
    }

    /// After every connect (idempotent on the server).
    func connected() async {
        reloadSigner()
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
        reloadSigner()  // opened while the phone was locked: the key loads now
        guard card.canApprove(now: now, hasSigner: signer != nil) else {
            if card.request.isExpired(now: now) { return "This request has expired, so it can't be approved. You can still refuse it." }
            if card.tier > 2 { return "This one can only be approved at the Mac." }
            return keyProblem ?? Self.noFaceID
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
                if signer.isInvalidated(by: error) {  // Face ID re-enrolled: no silent new key, pair again
                    apply(.invalidated)
                    return Self.pairAgain
                }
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

    /// iOS review 2 m2: pairing again, Forget, or a 401. No card from the old pairing stays to be signed (and sent
    /// to another computer).
    func clearAll() {
        let ids = cards.map { "approval-\($0.id)" }
        cards.removeAll()
        refusals.removeAll()
        if !ids.isEmpty { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids) }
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
