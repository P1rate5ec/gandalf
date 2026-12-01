// Modified by gandalf contributors, 2026-11-30 (Apache-2.0 §4(b)); see PROVENANCE.md.
import Foundation
import Security

/// Pairing with the owner's Mac. The QR / link is `<app scheme>://pair?v=1[&m=tailscale]&u=<https base url>&c=<code>&n=<name>`.
/// The scheme isn't checked here, so the product name stays out of the code. `lan` is kept only so an older stored
/// pairing still decodes; no new LAN pairing is accepted (review m3).
enum NetMode: String, Codable { case tailscale, lan }

struct PairPayload: Equatable {
    let mode: NetMode
    let baseURL: URL
    let code: String
    let pcName: String
    let certSHA256: String?
}

/// nil unless v == 1, a code is present, and the base URL is https on a Tailscale name (any port 1 to 65535) (`*.ts.net`, which
/// `tailscale serve` covers with a publicly trusted certificate: system trust, ATS on, nothing pinned; spec D3).
/// A LAN link (`m=lan`, a raw address with a self-signed certificate to pin) or any other host is refused.
func parsePairURL(_ s: String) -> PairPayload? {
    guard let c = URLComponents(string: s.trimmingCharacters(in: .whitespacesAndNewlines)),
          c.host == "pair", let items = c.queryItems else { return nil }
    func q(_ name: String) -> String? {
        guard let v = items.first(where: { $0.name == name })?.value, !v.isEmpty else { return nil }
        return v
    }
    guard q("v") == "1",
          q("m") == nil || q("m") == NetMode.tailscale.rawValue,
          let u = q("u"), let base = URL(string: u), base.scheme?.lowercased() == "https",
          base.user == nil, base.password == nil,
          (base.port.map { (1 ... 65535).contains($0) } ?? true),  // iOS review 2 n2: no port past 65535
          let host = base.host?.lowercased(), isTailscaleName(host),
          let code = q("c") else { return nil }
    return PairPayload(mode: .tailscale, baseURL: base, code: code, pcName: q("n") ?? host, certSHA256: nil)
}

/// `<machine>.<tailnet>.ts.net`: at least one label before `.ts.net`, letters, digits and hyphens only.
func isTailscaleName(_ host: String) -> Bool {
    guard host.hasSuffix(".ts.net") else { return false }
    let labels = host.dropLast(".ts.net".count).split(separator: ".", omittingEmptySubsequences: false)
    return !labels.isEmpty && labels.allSatisfy { l in
        !l.isEmpty && l.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "-") }
    }
}

struct Pairing: Codable, Equatable {
    let mode: NetMode
    let baseURL: URL
    let deviceID: String
    let secret: String
    let pcName: String
    let certSHA256: String?
}

/// One paired computer at a time (the server also allows one phone at a time). Pairing again replaces it.
protocol SecretStore {
    func load() -> Pairing?
    func save(_ p: Pairing) throws
    /// Forgets the pairing (Forget in Settings, or a 401 from the computer).
    func clear()
}

struct KeychainError: Error { let status: OSStatus }

/// One generic-password item holding the JSON-encoded Pairing, never synced or backed up off-device.
final class KeychainStore: SecretStore {
    private let query: [String: Any]

    init(service: String = (Bundle.main.bundleIdentifier ?? "app") + ".pairing") {
        query = [kSecClass as String: kSecClassGenericPassword,
                 kSecAttrService as String: service,
                 kSecAttrAccount as String: "pairing"]
    }

    func load() -> Pairing? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(Pairing.self, from: data)
    }

    func save(_ p: Pairing) throws {
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = try JSONEncoder().encode(p)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(q as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    func clear() { SecItemDelete(query as CFDictionary) }
}

/// `POST /phone/pair` answer -> what goes in the Keychain. The link's name wins: it's what the owner saw at the Mac.
func readPairResponse(_ q: PairPayload, status: Int, data: Data) throws -> Pairing {
    struct Body: Decodable { let device_id: String; let secret: String }
    guard status == 200 else { throw PairingError.http(status) }
    let b = try JSONDecoder().decode(Body.self, from: data)
    return Pairing(mode: q.mode, baseURL: q.baseURL, deviceID: b.device_id, secret: b.secret,
                   pcName: q.pcName, certSHA256: q.certSHA256)
}

/// What a `/phone/key` answer means. `old` = a server without the route (404/405).
enum KeyRegistration: Equatable { case ok, conflict, old, failed }

func readKeyStatus(_ status: Int?) -> KeyRegistration {
    switch status {
    case 200: return .ok
    case 409: return .conflict
    case 404, 405: return .old
    default: return .failed
    }
}

/// "(-1200/-9802)": NSURLError code / CFNetwork stream code, so a screenshot of a failed pairing says which TLS
/// layer refused (-9802/-9813 = trust or ATS, -98xx else = handshake).
func errorCodes(_ error: Error) -> String {
    let e = error as NSError
    let stream = e.userInfo["_kCFStreamErrorCodeKey"].map { "/\($0)" } ?? ""
    return "(\(e.code)\(stream))"
}
