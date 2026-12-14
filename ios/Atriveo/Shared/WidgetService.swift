import Foundation

enum WidgetService {
    static let origin = URL(string: "https://apply.atriveo.com")!
    enum ServiceError: LocalizedError {
        case signedOut, unavailable
        var errorDescription: String? {
            switch self {
            case .signedOut: return "Open Atriveo and sign in to refresh your widgets."
            case .unavailable: return "Couldn't refresh right now. Your last update is still available."
            }
        }
    }
    // An ephemeral session prevents implicit browser cookies and persistent credential caching.
    private static var session: URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 20
        config.httpShouldSetCookies = false
        return URLSession(configuration: config)
    }
    static func get<T: Decodable>(_ path: String, token: String) async throws -> T {
        var request = URLRequest(url: origin.appendingPathComponent(path))
        request.setValue("atriveo_token=\(token)", forHTTPHeaderField: "Cookie")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ServiceError.unavailable }
        if http.statusCode == 401 || http.statusCode == 403 { throw ServiceError.signedOut }
        guard http.statusCode == 200 else { throw ServiceError.unavailable }
        return try JSONDecoder().decode(T.self, from: data)
    }
    static func refresh() async throws -> WidgetSnapshot {
        guard let token = SharedStore.token() else { throw ServiceError.signedOut }
        async let progress: WidgetProgress = get("tailor/applications/widget", token: token)
        async let preferences: ProgressPreferences = get("api/progress/preferences", token: token)
        let snapshot = try await WidgetSnapshot(progress: progress, preferences: preferences, fetchedAt: Date())
        // Never write a response for an account that signed out while the requests were running.
        guard SharedStore.token() == token else { throw ServiceError.signedOut }
        try SharedStore.save(snapshot)
        return snapshot
    }
    static func exchange(code: String, verifier: String) async throws -> String {
        var request = URLRequest(url: origin.appendingPathComponent("api/auth/mac-exchange"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "verifier": verifier])
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw ServiceError.signedOut }
        struct Exchange: Decodable { var token: String }
        return try JSONDecoder().decode(Exchange.self, from: data).token
    }
}
