import CryptoKit
import Foundation

enum ApprovalError: String, Error {
    case address = "Enter the Windows computer name or IPv4 address followed by a colon and the port number."
    case fingerprint = "Enter all 64 characters of the certificate fingerprint shown on Windows."
    case connection = "Couldn’t verify the connection. Check the Windows service, address and certificate fingerprint. Refresh to check whether Windows received your last request."
    case identity = "The Windows service or pairing has changed. Check the setup on both computers before continuing."
    case review = "Windows sent an incomplete or unexpected review. Check the service version and refresh."
    case refused = "Windows refused this request. Refresh and check the pairing and job status."
    case verification = "This Mac couldn’t confirm your decision. No decision was sent."
    case keychain = "Couldn’t access the protected pairing. Check the app signature and unlock your Mac."
    case hardware = "This Mac needs a working Secure Enclave to approve jobs."
}

enum Destination: String, Codable, CaseIterable {
    case trial, production
}

func fingerprint(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02X", $0) }.joined()
}

private func identifier(_ value: String) -> Bool {
    (1...128).contains(value.utf8.count) && value.utf8.allSatisfy {
        (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || [45, 46, 95].contains($0)
    }
}

struct Endpoint: Codable, Equatable {
    let address: String
    let pin: String
    let destination: Destination

    init(address: String, pin: String, destination: Destination) throws {
        let parts = address.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, identifier(String(parts[0])), !parts[0].contains("_"),
              let port = UInt16(parts[1]), port > 0, String(port) == parts[1],
              URL(string: "https://" + address)?.host == String(parts[0]) else { throw ApprovalError.address }
        let digits = pin.filter { !" :-".contains($0) }
        guard digits.count == 64, digits.allSatisfy({ $0.isASCII && $0.isHexDigit }) else {
            throw ApprovalError.fingerprint
        }
        self.address = address
        self.pin = digits.uppercased()
        self.destination = destination
    }
}

enum Action: String, CaseIterable {
    case approve, decline, cancel
}

struct Job: Decodable, Identifiable {
    let id: String
    let review: String
    let status: String
    let progress: String

    func allows(_ action: Action) -> Bool {
        switch action {
        case .approve, .decline: status == "pending"
        case .cancel: ["approved", "running", "paused"].contains(status)
        }
    }
}

struct Review: Decodable {
    let pairing: String
    let environment: Destination
    let computer: String
    let pairedKey: String?
    let jobs: [Job]

    static func read(_ data: Data, for destination: Destination) throws -> Self {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object.keys.contains("pairedKey"),
              let review = try? JSONDecoder().decode(Self.self, from: data),
              identifier(review.pairing), identifier(review.computer),
              Set(review.jobs.map(\.id)).count == review.jobs.count,
              review.jobs.allSatisfy({ job in
                  identifier(job.id) && !job.review.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                  job.review.unicodeScalars.allSatisfy { scalar in
                      scalar == "\n" || scalar == "\r" ||
                      (!CharacterSet.controlCharacters.contains(scalar) && !scalar.properties.isDefaultIgnorableCodePoint)
                  }
              }) else { throw ApprovalError.review }
        guard review.environment == destination else { throw ApprovalError.identity }
        return review
    }

    func check(_ link: Link) throws {
        guard environment == link.endpoint.destination, pairing == link.pairing,
              computer == link.computer, pairedKey == nil || pairedKey?.uppercased() == link.mac else {
            throw ApprovalError.identity
        }
    }

    private var prefix: String { "Harness.Windows.v1\n" + pairing + "\n" }

    func decision(_ action: Action, job: Job, link: Link) throws -> Data {
        try check(link)
        guard pairedKey != nil, job.allows(action), jobs.contains(where: {
            $0.id == job.id && $0.status == job.status && $0.review.utf8.elementsEqual(job.review.utf8)
        }) else { throw ApprovalError.refused }
        return Data((prefix + action.rawValue + "\n" + job.id + "\n" + job.review).utf8)
    }

    func unpair(_ link: Link) throws -> Data {
        try check(link)
        guard pairedKey != nil else { throw ApprovalError.refused }
        return Data((prefix + "unpair").utf8)
    }
}

struct Link: Codable {
    let endpoint: Endpoint
    let pairing: String
    let computer: String
    let publicKey: Data
    let wrappedKey: Data

    let readKey: Data

    var mac: String { fingerprint(publicKey + readKey) }

    var proposal: [String: String] {
        ["publicKey": publicKey.base64EncodedString(), "readKey": readKey.base64EncodedString()]
    }
}
