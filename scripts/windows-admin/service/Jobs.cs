using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Harness.Jobs;

record Proposal(int MemoryMiB, int DiskGiB, string MediaSha256, string PackageSha256, DateTimeOffset ExpiresUtc);
record Request(string Node, string Environment, string Operation, Guid? Id, Proposal? Proposal);
record Envelope(string Session, Request Request);
record Decision(Guid Id, string Action, string Signature);
record Installation(string Environment, string Computer, string Pairing, string Node, string MediaSha256, string PackageSha256);
record Step(string Operation, int Machine);
record Outcome(int Exit, string Detail);
record Receipt(DateTimeOffset At, Step Step, int? Exit, string Detail);
record Job(Guid Id, string Session, Proposal Scope, string[] Names, string Review) {
    public string Status { get; set; } = "checking";
    public string Progress { get; set; } = "Checking both names, Windows access, memory, disks and files.";
    public string? Approval { get; set; }
    public string? Issuer { get; set; }
    public DateTimeOffset? ApprovedAt { get; set; }
    public List<Receipt> Receipts { get; init; } = [];
    public int Next { get; set; }
    public string? End { get; set; }
    public string? Problem { get; set; }
    public bool InFlight { get; set; }
    public DateTimeOffset? DecisionAt { get; set; }
    public DateTimeOffset? CancellationAt { get; set; }
    public bool CleanupFailed { get; set; }
    public bool[] Healthy { get; init; } = [false, false];
    public bool[] Removed { get; init; } = [false, false];
    [JsonIgnore] public bool Final => Status is "succeeded" or "cancelled" or "declined" or "failed" or "expired" or "cleanupRequired";
    public string Report() => $"{Names[0]} {Summary(0)}. {Names[1]} {Summary(1)}. {Problem} {Progress}";
    string Summary(int n) => (Healthy[n] ? "health passed" : "health unconfirmed") + (Removed[n] ? ", absent" : ", removal unconfirmed");
}

static class Wire {
    public static readonly JsonSerializerOptions Json = new() {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase, UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };
    public static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    public static string Message(string pairing, string action, Job job) =>
        $"Harness.Windows.v1\n{pairing}\n{action}\n{job.Id:D}\n{job.Review}";
    public static bool Verify(byte[]? key, string message, string signature) {
        if (key == null || string.IsNullOrEmpty(signature)) return false;
        try {
            using var signer = ECDsa.Create();
            signer.ImportSubjectPublicKeyInfo(key, out var read);
            return read == key.Length && signer.ExportParameters(false).Curve.Oid.Value == "1.2.840.10045.3.1.7"
                && signer.VerifyData(Encoding.UTF8.GetBytes(message), Convert.FromBase64String(signature),
                    HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
        } catch (Exception e) when (e is FormatException or CryptographicException or ArgumentException) { return false; }
    }
}

class Jobs(Installation host, Func<byte[]?> paired, Action<Job> save, Func<DateTimeOffset> clock) {
    static readonly Step[] Steps = [
        new("Create",0), new("Attach",0), new("Setup",0), new("Install",0), new("Verify",0),
        new("Create",1), new("Attach",1), new("Setup",1), new("Install",1), new("Verify",1),
        new("Stop",0), new("Verify",1), new("Stop",0), new("Remove",0), new("Stop",1), new("Remove",1)
    ];
    const int Cleanup = 12;
    static readonly Step Preflight = new("Preflight",0);

    string Review(Guid id, string session, Proposal p, string[] names) => $"""
        {host.Computer} ({host.Environment}) / worker {host.Node}
        Session {session} / job {id:D}
        Expires {p.ExpiresUtc.UtcDateTime:yyyy-MM-dd HH:mm:ss} UTC. Only approve if you personally accepted Microsoft's evaluation terms.
        Create {names[0]} and {names[1]}. Each gets 2 virtual processors, {p.MemoryMiB} MiB memory and a private dynamic disk up to {p.DiskGiB} GiB. No network adapter or shared drives.
        Attach media.iso, deploy Windows Server 2025 Standard Evaluation Core, boot and restart the guests. Install package.zip (Node 24, app.js and dependency.js) as a Local Service startup task. Check each app, power off the first guest and recheck the second. No host restart.
        Media SHA-256 {p.MediaSha256}
        Package SHA-256 {p.PackageSha256}
        This can slow the host. On success, failure or cancellation, power off and delete only these job-owned guests, disks and temporary copies. All guest data will be lost. Keep the service, protected source files and audit receipts. An interruption or expiry can leave guests running. Resume only within the approved limits or arrange manual recovery.
        """;

    public Job Propose(Envelope e, Job? existing) {
        var r = e.Request;
        if (r.Node != host.Node || r.Environment != host.Environment || r.Operation != "propose"
            || r.Id is not Guid id || id == Guid.Empty || r.Proposal is not Proposal p
            || !Regex.IsMatch(e.Session, @"\A[A-Za-z0-9_-]{1,100}\z")
            || p.MemoryMiB is <4096 or >8192 || p.DiskGiB is <64 or >100
            || p.MediaSha256 != host.MediaSha256 || p.PackageSha256 != host.PackageSha256)
            throw new InvalidOperationException();
        if (existing != null) {
            if (existing.Id != id || existing.Session != e.Session || existing.Scope != p) throw new InvalidOperationException();
            return existing;
        }
        if (p.ExpiresUtc <= clock() || p.ExpiresUtc > clock().AddHours(24) || paired() == null) throw new InvalidOperationException();
        var prefix = "Harness-" + Convert.ToHexString(RandomNumberGenerator.GetBytes(6)).ToLowerInvariant();
        string[] names = [prefix+"-A",prefix+"-B"];
        var job = new Job(id,e.Session,p,names,Review(id,e.Session,p,names));
        save(job);
        return job;
    }

    bool Authentic(Job j, string action, string signature) =>
        j.Review == Review(j.Id,j.Session,j.Scope,j.Names) &&
        Wire.Verify(paired(),Wire.Message(host.Pairing,action,j),signature);

    public bool Decide(Job j, Decision d) {
        if (j.Id != d.Id || j.Final || j.Scope.ExpiresUtc <= clock() || !Authentic(j,d.Action,d.Signature)) return false;
        if (d.Action == "cancel") return Cancel(j);
        if (j.Status != "pending" || d.Action is not ("approve" or "decline")) return false;
        j.DecisionAt = clock();
        j.Issuer = Wire.Hash(paired()!);
        if (d.Action == "approve") {
            j.Approval = d.Signature;
            j.ApprovedAt = clock();
            j.Status = "approved";
            j.Progress = "Approved on the paired Mac.";
        } else {
            j.Status = "declined";
            j.Progress = "Declined on the paired Mac. No guests created.";
        }
        save(j);
        return true;
    }

    public bool Cancel(Job j) {
        if (j.Final || j.End != null) return false;
        j.CancellationAt = clock();
        j.End = "cancelled";
        j.Progress = "Cancellation requested. Waiting for a safe stop.";
        if (!j.InFlight) BeginCleanup(j);
        save(j);
        return true;
    }
    void BeginCleanup(Job j) {
        if (j.Next == 0 && !j.Receipts.Any(r => r.Step.Operation == "Create")) {
            j.Status = j.End!;
            j.Progress = "No guest creation started.";
            return;
        }
        j.Status = "cleaning";
        j.Next = Math.Max(Cleanup,j.Next);
    }

    // The service serializes these transitions, releasing its lock during the actual operation.
    public void Resume(Job j) {
        if (j.Status!="paused") return;
        j.Status=j.Next>=Cleanup?"cleaning":"running";
        save(j);
    }

    public Step? Start(Job j) {
        if (j.Final || j.InFlight) return null;
        if (j.Scope.ExpiresUtc <= clock() || paired() == null || (j.Approval != null && !Authentic(j,"approve",j.Approval))) {
            j.Status = j.Receipts.Any(r=>r.Step.Operation=="Create") ? "cleanupRequired" : "expired";
            j.Progress = "Permission expired or could not be verified. No further change allowed. Check remaining resources.";
            save(j);
            return null;
        }
        if (j.Status == "pending" || j.Status == "paused") return null;
        if (j.End != null && j.Next < Cleanup) {
            BeginCleanup(j);
            if (j.Final) { save(j); return null; }
        }
        var check = j.Status == "checking";
        if (!check && j.Approval == null) return null;
        var step = check ? Preflight : Steps[j.Next];
        if (!check) j.Status = j.Next < Cleanup ? "running" : "cleaning";
        if (step.Operation == "Verify") j.Healthy[step.Machine] = false;
        j.InFlight = true;
        j.Progress = $"{step.Operation} on {j.Names[step.Machine]} in progress.";
        j.Receipts.Add(new(clock(),step,null,"started"));
        save(j);
        return step;
    }

    public void Finish(Job j, Step step, Outcome outcome) {
        if (!j.InFlight || j.Receipts[^1].Step != step) throw new InvalidOperationException();
        j.InFlight = false;
        j.Receipts.Add(new(clock(),step,outcome.Exit,outcome.Detail));
        if (outcome.Exit == 2 && j.Receipts.Count(r => r.Step == step && r.Exit == 2) >= 180)
            outcome = new(1,"Guest readiness timed out");
        j.Progress = $"{step.Operation} on {j.Names[step.Machine]}: {outcome.Detail}.";
        if (step == Preflight) {
            j.Status = j.End ?? (outcome.Exit == 0 ? "pending" : "failed");
            if (j.Status == "pending") j.Progress = "Waiting for the paired Mac. No guest changes until approval.";
        } else if (outcome.Exit == 2 && (j.End == null || j.Next >= Cleanup)) {
            j.Progress += " Waiting for the guest.";
        } else {
            if (outcome.Exit != 0 && outcome.Exit != 2) {
                j.Problem ??= j.Progress;
                if (j.Next >= Cleanup) j.CleanupFailed = true;
                else j.End ??= "failed";
            } else if (outcome.Exit == 0) {
                if (step.Operation == "Verify") j.Healthy[step.Machine] = true;
                if (step.Operation == "Remove") j.Removed[step.Machine] = true;
            }
            if (j.End != null && j.Next < Cleanup) BeginCleanup(j);
            else if (++j.Next == Steps.Length) {
                j.Status = j.CleanupFailed || !j.Removed.All(v=>v) ? "cleanupRequired" : j.End ?? "succeeded";
                j.Progress = j.Status == "cleanupRequired" ? "Cleanup needs attention." : "Both guests are absent.";
            }
        }
        save(j);
    }
}
