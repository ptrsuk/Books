import Foundation
import Security

/// The signed-in session, minus the token (which lives in the Keychain).
public struct Session: Codable, Equatable, Sendable {
    public var serverURL: URL
    public var user: User
    public var deviceID: String

    public init(serverURL: URL, user: User, deviceID: String) {
        self.serverURL = serverURL
        self.user = user
        self.deviceID = deviceID
    }
}

public protocol TokenStore: Sendable {
    func read() -> String?
    func write(_ token: String?)
}

public final class InMemoryTokenStore: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var token: String?
    public init(_ token: String? = nil) { self.token = token }
    public func read() -> String? { lock.lock(); defer { lock.unlock() }; return token }
    public func write(_ token: String?) { lock.lock(); defer { lock.unlock() }; self.token = token }
}

/// Stores the device token in the Keychain. It is readable after the first
/// unlock so background downloads and background audio can keep using it
/// while the device is locked.
public struct KeychainTokenStore: TokenStore {
    let service: String
    let account = "device-token"

    public init(service: String = "books.token") { self.service = service }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    public func read() -> String? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func write(_ token: String?) {
        SecItemDelete(query as CFDictionary)
        guard let token else { return }
        var q = query
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(q as CFDictionary, nil)
    }
}
