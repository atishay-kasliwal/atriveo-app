import AuthenticationServices
import CryptoKit
import Security
import UIKit

@MainActor
final class SignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }
    func start() async throws {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw SignInError.invalidCallback }
        let verifier = Data(bytes).base64URL
        let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
        var url = URLComponents(url: WidgetService.origin.appendingPathComponent("api/auth/mac"), resolvingAgainstBaseURL: false)!
        url.queryItems = [URLQueryItem(name: "challenge", value: challenge)]
        let callback: URL = try await withCheckedThrowingContinuation { continuation in
            session = ASWebAuthenticationSession(url: url.url!, callbackURLScheme: "atriveo") { callback, error in
                if let error { continuation.resume(throwing: error) }
                else if let callback { continuation.resume(returning: callback) }
                else { continuation.resume(throwing: SignInError.invalidCallback) }
            }
            session?.presentationContextProvider = self
            if session?.start() != true { continuation.resume(throwing: SignInError.invalidCallback) }
        }
        defer { session = nil }
        guard callback.scheme == "atriveo", callback.host == "signin",
              let code = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "code" })?.value,
              !code.isEmpty else { throw SignInError.invalidCallback }
        let token = try await WidgetService.exchange(code: code, verifier: verifier)
        try SharedStore.setToken(token)
    }
    enum SignInError: LocalizedError {
        case invalidCallback
        var errorDescription: String? { "Sign-in could not complete. Please try again." }
    }
}
private extension Data {
    var base64URL: String { base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
}
