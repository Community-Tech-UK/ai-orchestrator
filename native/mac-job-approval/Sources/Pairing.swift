import CryptoKit
import Foundation
import LocalAuthentication
import Security

// The data-protection Keychain restricts the pin, read key and wrapped signing key
// to the signed app's own access group. Nothing goes to defaults or disk.
enum Pairing {
    private static func query(_ destination: Destination) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseDataProtectionKeychain as String: true,
            kSecAttrService as String: "uk.co.communitytech.harness.windowsapprovals",
            kSecAttrAccount as String: destination.rawValue,
        ]
    }

    static func load(_ destination: Destination) throws -> Link? {
        var request = query(destination)
        request[kSecReturnData as String] = true
        var item: CFTypeRef?
        let result = SecItemCopyMatching(request as CFDictionary, &item)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let data = item as? Data,
              let link = try? JSONDecoder().decode(Link.self, from: data),
              link.readKey.count == 32, link.endpoint.destination == destination else { throw ApprovalError.keychain }
        return link
    }

    static func create(_ endpoint: Endpoint, review: Review) throws -> Link {
        guard review.environment == endpoint.destination, review.pairedKey == nil, review.jobs.isEmpty else { throw ApprovalError.identity }
        guard SecureEnclave.isAvailable,
              let acl = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                        [.privateKeyUsage, .userPresence], nil) else {
            throw ApprovalError.hardware
        }
        let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: acl)
        let link = Link(endpoint: endpoint, pairing: review.pairing, computer: review.computer,
                        publicKey: key.publicKey.derRepresentation, wrappedKey: key.dataRepresentation,
                        readKey: SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) })
        var request = query(endpoint.destination)
        request[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        request[kSecValueData as String] = try JSONEncoder().encode(link)
        guard SecItemAdd(request as CFDictionary, nil) == errSecSuccess else { throw ApprovalError.keychain }
        return link
    }

    // Never reuse an authenticated context, including after cancelling a prompt.
    static func sign(_ message: Data, with link: Link, reason: String) async throws -> String {
        try await Task.detached {
            let context = LAContext()
            defer { context.invalidate() }
            context.touchIDAuthenticationAllowableReuseDuration = 0
            context.localizedReason = reason
            do {
                let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: link.wrappedKey,
                                                                  authenticationContext: context)
                guard key.publicKey.derRepresentation == link.publicKey else { throw ApprovalError.identity }
                return try key.signature(for: message).derRepresentation.base64EncodedString()
            } catch {
                throw ApprovalError.verification
            }
        }.value
    }

    static func remove(_ link: Link) throws {
        let destination = link.endpoint.destination
        guard try load(destination)?.mac == link.mac,
              SecItemDelete(query(destination) as CFDictionary) == errSecSuccess,
              try load(destination) == nil else { throw ApprovalError.keychain }
    }
}
