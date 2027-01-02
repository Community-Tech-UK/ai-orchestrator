using System.Diagnostics;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;

namespace Harness.Jobs;

class Service {
    readonly object gate = new();
    readonly Installation host = Storage.Read<Installation>("installation.json");
    readonly Dictionary<Guid,Job> journal = new();
    readonly Jobs engine;
    byte[]? PairRecord() => File.Exists(Storage.PathFor("paired")) ? File.ReadAllBytes(Storage.PathFor("paired")) : null;
    byte[]? Paired() => PairRecord() is {Length: >32} record ? record[..^32] : null;
    static bool CanRead(HttpRequest request, byte[]? record) {
        if (record is not {Length: >32}) return false;
        Span<byte> key = stackalloc byte[32];
        return Convert.TryFromBase64String(request.Headers["X-Harness-Review"].ToString(), key, out var count)
            && count==32 && CryptographicOperations.FixedTimeEquals(key,record.AsSpan(record.Length-32));
    }
    static string Record(Guid id) => $"{id:D}/job.json";

    public Service() {
        if (host.Computer != Environment.MachineName || host.Environment != Storage.Mode) throw new InvalidOperationException();
        engine = new(host, Paired, updated => {
            if (updated.Final && updated.Status != "cleanupRequired") {
                try {
                    foreach (var file in new[]{"media.iso","package.zip"})
                        File.Delete(Storage.PathFor($"{updated.Id:D}/{file}"));
                } catch (Exception e) when (e is IOException or UnauthorizedAccessException) {
                    updated.Status = "cleanupRequired";
                    updated.Progress = "Check the protected job folder. Temporary file removal was not confirmed.";
                }
            }
            Storage.Write(Record(updated.Id), updated);
            journal[updated.Id] = updated;
        }, () => DateTimeOffset.UtcNow);
        foreach (var folder in Directory.EnumerateDirectories(Storage.Root)) {
            if (!Guid.TryParseExact(Path.GetFileName(folder),"D",out var id)) continue;
            var j = Storage.Read<Job>(Record(id));
            if (id != j.Id) throw new InvalidDataException();
            if (j.InFlight) {
                // Do not automatically repeat an interrupted operation. Resume rechecks the on-disk ownership markers.
                j.InFlight = false;
                if (j.Status != "checking") j.Status = "paused";
                j.Progress = "Service interrupted. Check ownership before resuming.";
                Storage.Write(Record(id),j);
            }
            journal.Add(id,j);
        }
    }

    public async Task Run() {
        using X509Certificate2 certificate = new(Storage.PathFor("identity.pfx"), (string?)null, X509KeyStorageFlags.EphemeralKeySet);
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions { ContentRootPath = Storage.Root });
        builder.Services.AddRouting();
        builder.Services.AddWindowsService(options => options.ServiceName = Storage.Name);
        builder.Logging.ClearProviders();
        builder.WebHost.UseKestrel(options => {
            options.Limits.MaxRequestBodySize = 4096;
            options.Limits.MaxConcurrentConnections = 12;
            options.Listen(System.Net.IPAddress.Loopback, Storage.Port);
            options.ListenAnyIP(Storage.Port+1, o => o.UseHttps(certificate));
        });
        var app = builder.Build();
        MapEndpoints(app);
        await app.StartAsync();
        var token = app.Lifetime.ApplicationStopping;
        while (!token.IsCancellationRequested) {
            if (File.Exists(Storage.PathFor("recheck"))) {
                File.Delete(Storage.PathFor("recheck"));
                Job[] blocked;
                lock (gate) blocked = journal.Values.Where(j=>j.Status=="cleanupRequired").ToArray();
                foreach (var job in blocked) {
                    var audit = new Step("Recovery",0);
                    var result = await Execute(job,audit);
                    lock (gate) {
                        job.Receipts.Add(new(DateTimeOffset.UtcNow,audit,result.Exit,result.Detail));
                        if (result.Exit==0) {
                            job.Status="failed";
                            job.Removed[0]=job.Removed[1]=true;
                            job.Progress="Manual recovery checked. No guest resources remain.";
                        }
                        Storage.Write(Record(job.Id),job);
                    }
                }
            }
            Job? active;
            Step? step;
            lock (gate) {
                active = journal.Values.SingleOrDefault(j=>!j.Final);
                step = active == null ? null : engine.Start(active);
            }
            if (active != null && step != null) {
                var result = await Execute(active,step);
                lock (gate) engine.Finish(active,step,result);
                if (result.Exit != 2) continue;
            }
            await Task.Delay(2000);
        }
        await app.StopAsync();
    }

    internal void MapEndpoints(WebApplication app) {
        app.Use(async (context,next) => {
            bool local = context.Request.Path.StartsWithSegments("/job");
            if (local != (context.Connection.LocalPort == Storage.Port) || (!local && !context.Request.IsHttps)
                || context.Request.Headers.ContainsKey("Origin")
                || context.Request.Method == "POST" && !context.Request.HasJsonContentType()) {
                context.Response.StatusCode = 403;
                return;
            }
            try { await next(); }
            catch (Exception e) when (e is JsonException or ArgumentException or CryptographicException or FormatException) {
                context.Response.StatusCode = 400;
            }
        });
        app.MapPost("/job", async (HttpRequest http) => {
            var envelope = await http.ReadFromJsonAsync<Envelope>(Wire.Json);
            lock (gate) return Handle(envelope);
        });
        app.MapGet("/review", (HttpRequest http) => {
            lock (gate) {
                var key = PairRecord();
                return Results.Json(new { host.Pairing, host.Environment, host.Computer,
                    pairedKey = key == null ? null : Wire.Hash(key),
                    jobs = !CanRead(http,key) ? [] : journal.Values.Where(j=>j.Status!="checking").OrderBy(j=>j.Final).ThenByDescending(j=>j.Scope.ExpiresUtc)
                        .Take(10).Select(j=> new { j.Id,j.Review,j.Status,progress=j.Report() }).ToArray() });
            }
        });
        app.MapPost("/pair", async (HttpRequest http) => {
            var input = await http.ReadFromJsonAsync<Pair>(Wire.Json);
            if (input == null) return Results.BadRequest();
            var bytes = Convert.FromBase64String(input.PublicKey);
            var readKey = Convert.FromBase64String(input.ReadKey);
            if (readKey.Length != 32) return Results.BadRequest();
            using var key = ECDsa.Create();
            key.ImportSubjectPublicKeyInfo(bytes,out var len);
            lock (gate) {
                if (len != bytes.Length || key.ExportParameters(false).Curve.Oid.Value != "1.2.840.10045.3.1.7"
                    || Paired()!=null || File.Exists(Storage.PathFor("revoked"))) return Results.BadRequest();
                Storage.WriteBytes("candidate",[..bytes,..readKey]);
                return Results.Ok();
            }
        });
        app.MapPost("/decision", async (HttpRequest http) => {
            var input = await http.ReadFromJsonAsync<Decision>(Wire.Json);
            lock (gate) return input != null && journal.TryGetValue(input.Id,out var job) && engine.Decide(job,input)
                ? Results.Ok() : Results.BadRequest();
        });
        app.MapPost("/unpair", async (HttpRequest http) => {
            var input = await http.ReadFromJsonAsync<Unpair>(Wire.Json);
            lock (gate) {
                if (input == null || !Wire.Verify(Paired(),$"Harness.Windows.v1\n{host.Pairing}\nunpair",input.Signature)) return Results.BadRequest();
                File.Move(Storage.PathFor("paired"),Storage.PathFor("revoked"));
                return Results.Ok();
            }
        });
    }

    IResult Handle(Envelope? envelope) {
        if (envelope?.Request is not Request r || r.Node!=host.Node || r.Environment!=host.Environment) return Results.BadRequest();
        if (r.Operation == "readiness" && r.Id==null && r.Proposal==null) {
            var ready = Paired()!=null;
            return Results.Json(new { status=ready?"ready":"unpaired",host.MediaSha256,host.PackageSha256,
                progress=ready?"Paired. Inventory and resources are checked on proposal.":"Complete Mac pairing in Windows setup." });
        }
        if (r.Id is not Guid id) return Results.BadRequest();
        var job = journal.GetValueOrDefault(id);
        if (r.Operation=="propose") {
            if (job==null && journal.Values.Any(j=> !j.Final || j.Status=="cleanupRequired")) return Results.Json(new {id,status="refused",progress="Resolve the current job or outstanding cleanup first."});
            try { job=engine.Propose(envelope,job); }
            catch (InvalidOperationException) { return Results.Json(new {id,status="refused",progress="Check pairing, file hashes, limits, expiry and original job details."}); }
        } else {
            if (r.Proposal!=null || r.Operation is not ("status" or "verify" or "resume" or "cancel"))
                return Results.BadRequest();
            if (job==null) return Results.Json(new {id,status="notFound",
                progress="This service has no record of the job. Check the original worker and job id. If work was previously confirmed, stop and reconcile the records."});
            if (job.Session!=envelope.Session) return Results.StatusCode(StatusCodes.Status403Forbidden);
            if (r.Operation=="cancel") engine.Cancel(job);
            if (r.Operation=="resume") engine.Resume(job);
        }
        return Results.Json(new {id,job.Status,progress=job.Report()});
    }

    static async Task<Outcome> Execute(Job j, Step step) {
        var folder=Storage.PathFor(j.Id.ToString("D"));
        try {
            if (step.Operation=="Preflight") {
                if (new DriveInfo(Path.GetPathRoot(folder)!).AvailableFreeSpace < (16L<<30))
                    return new(1,"Insufficient space for protected copies");
                foreach (var file in new[]{"media.iso","package.zip"}) {
                    var dest=Path.Combine(folder,file);
                    File.Copy(Storage.PathFor(file),dest,true);
                }
            }
            if (step.Operation!="Recovery") Storage.Write($"{j.Id:D}/scope.json",new { j.Id,j.Names,j.Scope.MemoryMiB,j.Scope.DiskGiB,
                j.Scope.MediaSha256,j.Scope.PackageSha256,j.Scope.ExpiresUtc,licenceAccepted=j.Approval!=null });
            var info=new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe")) {
                WorkingDirectory=folder, UseShellExecute=false, RedirectStandardOutput=true, RedirectStandardError=true,
                CreateNoWindow=true, ArgumentList={"-NoProfile","-NonInteractive","-ExecutionPolicy","RemoteSigned","-File",Storage.PathFor("Job.ps1"),
                    "-Operation",step.Operation,"-Machine",step.Machine.ToString()}
            };
            info.Environment["PSModulePath"]=Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\Modules");
            using var child=Process.Start(info)!;
            var stdout=child.StandardOutput.ReadToEndAsync();
            var stderr=child.StandardError.BaseStream.CopyToAsync(Stream.Null);
            using var timeout=new CancellationTokenSource(TimeSpan.FromMinutes(30));
            try { await child.WaitForExitAsync(timeout.Token); }
            catch (OperationCanceledException) {
                child.Kill(true);
                await child.WaitForExitAsync();
                return new(1,"Timed out. Inspect the protected ownership records");
            }
            await stderr;
            var code=(await stdout).Trim();
            return (child.ExitCode,code) switch {
                (0,"ok") => new(0,"checked"),
                (2,"booting" or "starting") => new(2,code),
                (_,"denied") => new(1,"Windows denied access. Inventory is unknown"),
                (_,"inventory") => new(1,"Could not read the inventory"),
                (_,"conflict") => new(1,"Name or disk already exists"),
                (_,"ownership") => new(1,"Ownership could not be confirmed"),
                (_,"capacity") => new(1,"Check available memory and storage"),
                (_,"media" or "package" or "setup" or "install" or "health" or "cleanup" or "expired" or "unavailable") => new(1,code),
                _ => new(1,"Windows did not confirm this operation")
            };
        } catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception) {
            return new(1,"Windows could not prepare or start the operation");
        }
    }
    record Pair(string PublicKey, string ReadKey);
    record Unpair(string Signature);
}
