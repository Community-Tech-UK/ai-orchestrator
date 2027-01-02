import Foundation
import Security

// Use a single fresh session per exchange. A valid system trust chain alone
// can never substitute for the certificate compared during Windows setup.
private final class ServiceTrust: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let pin: String
    private let lock = NSLock()
    private var matched = false
    var verified: Bool { lock.withLock { matched } }

    init(pin: String) { self.pin = pin }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first, fingerprint(SecCertificateCopyData(leaf) as Data) == pin else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        lock.withLock { matched = true }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

extension Endpoint {
    func refresh(_ link: Link?) async throws -> Review {
        let response = try await send(request("review", link: link))
        let result = try Review.read(response, for: destination)
        if let link { try result.check(link) }
        if link == nil || result.pairedKey == nil {
            guard result.jobs.isEmpty else { throw ApprovalError.review }
        }
        return result
    }

    func exchange(_ path: String, _ body: [String: String]) async throws {
        _ = try await send(request(path, body: body))
    }

    func request(_ path: String, body: [String: String]? = nil, link: Link? = nil) throws -> URLRequest {
        guard let url = URL(string: "https://\(address)/\(path)") else { throw ApprovalError.address }
        var request = URLRequest(url: url)
        if let link {
            guard path == "review", body == nil, link.endpoint == self, link.readKey.count == 32 else {
                throw ApprovalError.identity
            }
            request.setValue(link.readKey.base64EncodedString(), forHTTPHeaderField: "X-Harness-Review")
        }
        if let body {
            request.httpMethod = "POST"
            request.httpBody = try JSONEncoder().encode(body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private func send(_ request: URLRequest) async throws -> Data {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCredentialStorage = nil
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = 20
        let trust = ServiceTrust(pin: pin)
        let session = URLSession(configuration: configuration, delegate: trust, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (stream, response) = try await session.bytes(for: request)
        guard trust.verified, response.url == request.url, let http = response as? HTTPURLResponse else {
            throw ApprovalError.connection
        }
        guard http.statusCode == 200 else { throw ApprovalError.refused }
        var data = Data()
        for try await byte in stream {
            guard data.count < 4_194_304 else { throw ApprovalError.review }
            data.append(byte)
        }
        return data
    }
}
