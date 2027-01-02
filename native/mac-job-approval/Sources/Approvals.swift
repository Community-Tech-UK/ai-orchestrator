import LocalAuthentication
import SwiftUI

@main
struct Approvals: App {
    var body: some Scene {
        Window("Harness Windows approvals", id: "approvals") {
            ApprovalWindow()
        }
        .defaultSize(width: 760, height: 650)
    }
}

private typealias WindowState<Value> = SwiftUI.State<Value>

struct ApprovalWindow: View {
    @WindowState private var destination = Destination.trial
    @WindowState private var address = ""
    @WindowState private var pin = ""
    @WindowState private var link: Link?
    @WindowState private var review: Review?
    @WindowState private var busy = false
    @WindowState private var notice = ""
    @WindowState private var loaded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Picker("Windows jobs", selection: $destination) {
                    Text("Trial").tag(Destination.trial)
                    Text("Production").tag(Destination.production)
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 350)
                Spacer()
                if busy {
                    ProgressView("Checking…").controlSize(.small)
                } else if link != nil || !loaded {
                    Button("Refresh") { load() }
                }
            }
            if !notice.isEmpty {
                Text(notice).fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let link {
                        details(link)
                    } else if loaded {
                        setup
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
                .padding(4)
            }
        }
        .padding()
        .frame(minWidth: 580, minHeight: 450)
        .disabled(busy)
        .onAppear { load() }
        .onChange(of: destination) { _, _ in
            address = ""
            pin = ""
            load()
        }
    }

    private var setup: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Connect to Windows").font(.title2)
            Text("Use the address and certificate fingerprint shown by the Windows installer. Pairing allows you to review jobs. Each job needs your separate approval.")
            TextField("Computer name and port", text: $address)
            TextField("Certificate fingerprint", text: $pin)
            Button("Request pairing") {
                run {
                    let endpoint = try Endpoint(address: address, pin: pin, destination: destination)
                    let response = try await endpoint.refresh(nil)
                    let saved = try Pairing.create(endpoint, review: response)
                    link = saved
                    try await propose(saved)
                }
            }
        }
        .textFieldStyle(.roundedBorder)
    }

    @ViewBuilder
    private func details(_ link: Link) -> some View {
        Text(verbatim: "\(link.computer) (\(link.endpoint.address))").font(.title2)
        DisclosureGroup("Windows certificate fingerprint") {
            Text(verbatim: link.endpoint.pin).monospaced().fixedSize(horizontal: false, vertical: true)
        }
        if let review, review.pairedKey != nil {
            DisclosureGroup("Mac fingerprint") {
                Text(verbatim: link.mac).monospaced().fixedSize(horizontal: false, vertical: true)
            }
            if review.jobs.isEmpty { Text("Windows has no jobs to show.") }
            ForEach(review.jobs) { job in
                Divider()
                jobView(job, review, link)
            }
            Divider()
            Text("Finish cleanup first. Removing the pairing stops this Mac from controlling jobs on this computer.")
            Button("Remove pairing", role: .destructive) {
                run {
                    let data = try review.unpair(link)
                    let signature = try await Pairing.sign(data, with: link,
                        reason: "Remove the \(destination.rawValue) pairing with \(link.computer)")
                    try await link.endpoint.exchange("unpair", ["signature": signature])
                    let result = try await link.endpoint.refresh(link)
                    guard result.pairedKey == nil else { throw ApprovalError.identity }
                    try clear(link)
                    notice = "Windows and this Mac have removed the pairing."
                }
            }
        } else if let review {
            Text("Mac fingerprint").font(.headline)
            Text(verbatim: link.mac).monospaced().fixedSize(horizontal: false, vertical: true)
            if review.pairedKey == nil {
                Text("Windows has no confirmed pairing. Check both fingerprints and the computer name on both devices. Confirm on Windows only if they match, then refresh here.")
                Button("Send pairing request again") { run { try await propose(link) } }
            }
            Text("If you removed the pairing on Windows, you can discard the key on this Mac. This cannot revoke access on Windows.")
            Button("Discard Mac key", role: .destructive) {
                run {
                    let context = LAContext()
                    defer { context.invalidate() }
                    guard (try? await context.evaluatePolicy(.deviceOwnerAuthentication,
                        localizedReason: "Permanently discard the \(destination.rawValue) key for \(link.computer) on this Mac only")) == true
                    else { throw ApprovalError.verification }
                    let current = try await link.endpoint.refresh(link)
                    guard current.pairedKey == nil else { throw ApprovalError.identity }
                    try clear(link)
                    notice = "Mac key discarded. Check on Windows that the pairing and any pending request are gone."
                }
            }
        }
    }

    @ViewBuilder
    private func jobView(_ job: Job, _ review: Review, _ link: Link) -> some View {
        Text(verbatim: "Job \(job.id)").font(.headline)
        Text(verbatim: job.review).fixedSize(horizontal: false, vertical: true)
        Text(verbatim: job.status == "cleanupRequired" ? "Cleanup needs attention" : job.status.capitalized)
            .font(.headline)
        Text(verbatim: job.progress).fixedSize(horizontal: false, vertical: true)
        if job.allows(.approve), let bytes = try? review.decision(.approve, job: job, link: link) {
            Text("Accept any required licences separately before approving. This decision covers the work and cleanup shown above.")
            Text(verbatim: "Check this approval code in the Mac prompt: \(fingerprint(bytes).prefix(16))")
                .monospaced()
            HStack {
                Button("Decline job") { decide(.decline, job, review, link) }
                Button("Approve job and cleanup") { decide(.approve, job, review, link) }
            }
        } else if job.allows(.cancel) {
            Text("Cancelling stops the job at the next safe point.")
            Button("Cancel job", role: .destructive) { decide(.cancel, job, review, link) }
        }
    }

    private func run(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        notice = ""
        Task {
            defer { busy = false }
            do {
                try await operation()
            } catch {
                review = nil
                notice = ((error as? ApprovalError) ?? .connection).rawValue
            }
        }
    }

    private func load() {
        run {
            review = nil
            link = nil
            loaded = false
            link = try Pairing.load(destination)
            loaded = true
            if let link { try await refresh(link) }
        }
    }

    private func clear(_ saved: Link) throws {
        try Pairing.remove(saved)
        link = nil
        review = nil
        address = ""
        pin = ""
    }

    private func propose(_ link: Link) async throws {
        try await link.endpoint.exchange("pair", link.proposal)
        try await refresh(link)
    }

    private func refresh(_ link: Link) async throws {
        review = try await link.endpoint.refresh(link)
    }

    private func decide(_ action: Action, _ job: Job, _ review: Review, _ link: Link) {
        run {
            let data = try review.decision(action, job: job, link: link)
            let reason = "\(action.rawValue.capitalized) \(review.environment.rawValue) job on \(review.computer), code \(fingerprint(data).prefix(16))"
            let signature = try await Pairing.sign(data, with: link, reason: reason)
            try await link.endpoint.exchange("decision", [
                "action": action.rawValue, "id": job.id, "signature": signature
            ])
            try await refresh(link)
            notice = "Windows received your decision. Refresh to check progress."
        }
    }
}
