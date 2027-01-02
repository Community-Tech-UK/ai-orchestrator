import Foundation

private func reject<T>(_ expression: @autoclosure () throws -> T) {
    do {
        _ = try expression()
        fatalError("Unexpectedly accepted invalid input")
    } catch {}
}

@main
struct ProtocolTests {
    static func main() throws {
        let pin = String(repeating: "00:", count: 31) + "00"
        let endpoint = try Endpoint(address: "worker.invalid:8081", pin: pin, destination: .trial)
        precondition(endpoint.pin == String(repeating: "0", count: 64))
        for bad in ["localhost", "localhost:0", "worker.invalid:65536", "test@host:443", "a/b:123", "a?b:123", "host#test:123"] {
            reject(try Endpoint(address: bad, pin: pin, destination: .trial))
        }
        reject(try Endpoint(address: endpoint.address, pin: "oops", destination: .trial))
        func fixture(_ first: UInt8, _ second: UInt8) -> Link {
            Link(endpoint: endpoint, pairing: "test", computer: "example", publicKey: Data([first]),
                 wrappedKey: Data(), readKey: Data(repeating: second, count: 32))
        }
        let link = fixture(1, 0)
        precondition(link.mac == fingerprint(Data([1]) + Data(repeating: 0, count: 32)))
        precondition(link.mac != fixture(2, 0).mac && link.mac != fixture(1, 1).mac)
        let header = "X-Harness-Review"
        let initial = try endpoint.request("review")
        precondition(initial.value(forHTTPHeaderField: header) == nil && initial.httpBody == nil)
        let proposal = try endpoint.request("pair", body: link.proposal)
        precondition(proposal.httpMethod == "POST" && proposal.value(forHTTPHeaderField: header) == nil)
        let pair = try JSONDecoder().decode([String: Data].self, from: proposal.httpBody!)
        precondition(pair == ["publicKey": link.publicKey, "readKey": link.readKey])
        let refresh = try endpoint.request("review", link: link)
        precondition(refresh.httpMethod == "GET" && refresh.httpBody == nil)
        precondition(refresh.value(forHTTPHeaderField: header) == link.readKey.base64EncodedString())
        precondition(refresh.url?.absoluteString == "https://worker.invalid:8081/review")
        let other = try Endpoint(address: endpoint.address, pin: pin, destination: .production)
        reject(try other.request("review", link: link))
        reject(try endpoint.request("decision", link: link))
        let jobText = "Check test storage.\r\nKeep this space. "
        func example(_ text: String = jobText, id: String = "job", key: Any = link.mac,
                     pair: String = "test", duplicate: Bool = false, status: String = "pending") throws -> Data {
            let job = ["id": id, "review": text, "status": status, "progress": "Test only"]
            return try JSONSerialization.data(withJSONObject: [
                "pairing": pair, "pairedKey": key, "computer": "example",
                "environment": "trial", "jobs": duplicate ? [job, job] : [job],
            ])
        }
        let data = try example()
        let review = try Review.read(data, for: .trial)
        reject(try review.check(fixture(1, 1)))
        reject(try review.check(fixture(2, 0)))
        let job = review.jobs[0]
        let signed = try review.decision(.approve, job: job, link: link)
        precondition(signed == Data("Harness.Windows.v1\ntest\napprove\njob\nCheck test storage.\r\nKeep this space. ".utf8))
        let declined = try review.decision(.decline, job: job, link: link)
        precondition(declined != signed)
        let removed = try review.unpair(link)
        precondition(removed == Data("Harness.Windows.v1\ntest\nunpair".utf8))
        reject(try review.decision(.cancel, job: job, link: link))
        reject(try Review.read(data, for: .production))
        reject(try Review.read(example(id: "job\nfake"), for: .trial))
        reject(try Review.read(example(pair: "test\nfake"), for: .trial))
        reject(try Review.read(example(""), for: .trial))
        reject(try Review.read(example("hidden\u{202E}"), for: .trial))
        reject(try Review.read(example(duplicate: true), for: .trial))
        reject(try Review.read(example(pair: "changed"), for: .trial).check(link))
        reject(try Review.read(example(key: "unknown"), for: .trial).check(link))
        let pendingPair = try Review.read(example(key: NSNull()), for: .trial)
        reject(try pendingPair.decision(.approve, job: job, link: link))
        reject(try pendingPair.unpair(link))
        let changed = try Review.read(example(jobText + "!"), for: .trial)
        reject(try changed.decision(.approve, job: job, link: link))
        let altered = try changed.decision(.approve, job: changed.jobs[0], link: link)
        precondition(altered != signed)
        for status in ["approved", "running", "paused", "cancelled", "succeeded", "expired", "unknown"] {
            let other = try Review.read(example(status: status), for: .trial)
            let item = other.jobs[0]
            reject(try other.decision(.approve, job: item, link: link))
            reject(try other.decision(.decline, job: item, link: link))
            if ["approved", "running", "paused"].contains(status) {
                _ = try other.decision(.cancel, job: item, link: link)
            } else {
                reject(try other.decision(.cancel, job: item, link: link))
            }
        }
        print("Synthetic Mac approval protocol checks passed")
    }
}
