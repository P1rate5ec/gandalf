import Foundation
import Security

/// LAN mode: the PC's cert is self-signed, so system trust can't vouch for it. Accept the server only if
/// its leaf cert's DER SHA-256 equals the fingerprint from the QR; nothing else (no CA, no hostname) counts.
/// Used for /pair in LAN mode. Over Tailscale (`tailscale serve`, a publicly trusted *.ts.net certificate) the
/// shared session is used and nothing is pinned.
final class PinnedTrust: NSObject, URLSessionDelegate {
    private let certSHA256: String

    init(certSHA256: String) { self.certSHA256 = certSHA256 }

    func accepts(_ trust: SecTrust) -> Bool {
        guard let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else { return false }
        return certMatches(SecCertificateCopyData(leaf) as Data, sha256Hex: certSHA256)
    }

    func urlSession(_: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            return completionHandler(.performDefaultHandling, nil)
        }
        if accepts(trust) {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    /// Pinned session for LAN, the shared one for Tailscale (publicly trusted cert).
    /// ponytail: a new ephemeral session per call; two requests per connect, so no pooling needed.
    static func session(certSHA256: String?) -> URLSession {
        guard let certSHA256 else { return .shared }
        return URLSession(configuration: .ephemeral, delegate: PinnedTrust(certSHA256: certSHA256), delegateQueue: nil)
    }
}
