import Foundation
import Security

// Session credentials stay in the shared Keychain; only aggregate counts enter App Group storage.
enum SharedStore {
    static var defaults: UserDefaults {
        let group = Bundle.main.object(forInfoDictionaryKey: "AtriveoAppGroup") as! String
        return UserDefaults(suiteName: group)!
    }
    private static var key: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.atriveo.ios.session",
         kSecAttrAccount as String: "session",
         kSecAttrAccessGroup as String: Bundle.main.object(forInfoDictionaryKey: "AtriveoKeychainGroup") as! String]
    }
    static func token() -> String? {
        var query = key
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    static func setToken(_ token: String) throws {
        var update: [String: Any] = [kSecValueData as String: Data(token.utf8)]
        let status = SecItemUpdate(key as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            update.merge(key) { _, new in new }
            update[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let addStatus = SecItemAdd(update as CFDictionary, nil)
            guard addStatus == errSecSuccess else { throw StoreError.keychain(addStatus) }
        } else if status != errSecSuccess { throw StoreError.keychain(status) }
    }
    static func snapshot() -> WidgetSnapshot? {
        guard let data = defaults.data(forKey: "snapshot") else { return nil }
        return try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
    }
    static func save(_ snapshot: WidgetSnapshot) throws {
        defaults.set(try JSONEncoder().encode(snapshot), forKey: "snapshot")
    }
    static func clear() throws {
        let status = SecItemDelete(key as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw StoreError.keychain(status) }
        defaults.removeObject(forKey: "snapshot")
    }
    enum StoreError: Error { case keychain(OSStatus) }
}
