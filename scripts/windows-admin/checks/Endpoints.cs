using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.TestHost;

namespace Harness.Jobs;

// This project links the endpoint and transition sources, never the installer.
// No Windows service, listener, worker, power operation or real pairing is used.
static class Storage {
    public const string Name="Synthetic", Mode="trial";
    public const int Port=49632;
    public static readonly string Root=Directory.CreateTempSubdirectory("harness-endpoint-check-").FullName;
    public static string PathFor(string name)=>Path.Combine(Root,name);
    public static T Read<T>(string file)=>JsonSerializer.Deserialize<T>(File.ReadAllBytes(PathFor(file)),Wire.Json)!;
    public static void Write<T>(string file,T data)=>WriteBytes(file,JsonSerializer.SerializeToUtf8Bytes(data,Wire.Json));
    public static void WriteBytes(string file,byte[] data) {
        Directory.CreateDirectory(Path.GetDirectoryName(PathFor(file))!);
        File.WriteAllBytes(PathFor(file),data);
    }
}

static class Endpoints {
    static void Assert(bool yes) {
        if (!yes) throw new Exception("Synthetic endpoint check failed");
    }
    public static async Task Check(Installation host,Envelope proposal,ECDsa mac) {
        try {
            host = host with { Computer=Environment.MachineName };
            Storage.Write("installation.json",host);
            var pub=mac.ExportSubjectPublicKeyInfo();
            var read=RandomNumberGenerator.GetBytes(32);
            var pairing=new {publicKey=Convert.ToBase64String(pub),readKey=Convert.ToBase64String(read)};
            var builder=WebApplication.CreateEmptyBuilder(new WebApplicationOptions {ContentRootPath=Storage.Root});
            builder.WebHost.UseTestServer();
            builder.Services.AddRouting();
            await using var app=builder.Build();
            app.Use((context,next)=>{
                context.Connection.LocalPort=context.Request.Host.Port!.Value;
                return next(context);
            });
            new Service().MapEndpoints(app);
            await app.StartAsync();
            using var client=app.GetTestClient();
            const string remote="https://synthetic.invalid:49633";
            const string local="http://localhost:49632";
            Assert(!(await client.PostAsJsonAsync(local+"/pair",pairing)).IsSuccessStatusCode);
            Assert((await client.PostAsJsonAsync(remote+"/pair",pairing)).IsSuccessStatusCode);
            Assert(!File.Exists(Storage.PathFor("paired")));
            Assert(File.ReadAllBytes(Storage.PathFor("candidate")).SequenceEqual(pub.Concat(read)));
            File.Move(Storage.PathFor("candidate"),Storage.PathFor("paired"));
            Assert(!(await client.PostAsJsonAsync(remote+"/pair",pairing)).IsSuccessStatusCode);
            Assert(!(await client.PostAsJsonAsync(remote+"/job/",proposal)).IsSuccessStatusCode);
            Assert(!(await client.PostAsJsonAsync(local+"/job",new {proposal.Session,proposal.Request,approved=true})).IsSuccessStatusCode);
            var id=proposal.Request.Id;
            var lookup=proposal with { Request=proposal.Request with { Operation="status",Proposal=null }};
            foreach (var operation in new[]{"status","verify","resume","cancel"}) {
                var request=lookup with { Request=lookup.Request with { Operation=operation }};
                using var missing=await client.PostAsJsonAsync(local+"/job",request);
                Assert(missing.IsSuccessStatusCode);
                var result=await missing.Content.ReadFromJsonAsync<JsonElement>();
                Assert(result.GetProperty("status").GetString()=="notFound" && result.GetProperty("id").GetGuid()==id);
                Assert(!Directory.Exists(Storage.PathFor($"{id:D}")));
            }
            var invalid=lookup with { Request=lookup.Request with { Operation="approve" }};
            Assert(!(await client.PostAsJsonAsync(local+"/job",invalid)).IsSuccessStatusCode);
            var response=await client.PostAsJsonAsync(local+"/job",proposal);
            Assert(response.IsSuccessStatusCode);
            var job=Storage.Read<Job>($"{id:D}/job.json");
            Assert(job.Status=="checking" && job.Approval==null);
            Assert((await client.PostAsJsonAsync(local+"/job",proposal)).IsSuccessStatusCode);
            Assert(Storage.Read<Job>($"{id:D}/job.json").Review==job.Review);
            foreach (var operation in new[]{"status","verify","resume","cancel"}) {
                var other=lookup with { Session="other",Request=lookup.Request with { Operation=operation }};
                using var refused=await client.PostAsJsonAsync(local+"/job",other);
                Assert(refused.StatusCode==System.Net.HttpStatusCode.Forbidden);
                Assert(Storage.Read<Job>($"{id:D}/job.json").Status=="checking");
            }
            var declined=proposal with { Request=proposal.Request with { Operation="cancel",Proposal=null }};
            Assert((await client.PostAsJsonAsync(local+"/job",declined)).IsSuccessStatusCode);
            using var hidden=await client.GetFromJsonAsync<JsonDocument>(remote+"/review");
            Assert(hidden!.RootElement.GetProperty("jobs").GetArrayLength()==0);
            client.DefaultRequestHeaders.Add("X-Harness-Review",pairing.readKey);
            using var visible=await client.GetFromJsonAsync<JsonDocument>(remote+"/review");
            Assert(visible!.RootElement.GetProperty("pairedKey").GetString()==Wire.Hash([..pub,..read]));
            Assert(visible.RootElement.GetProperty("jobs")[0].GetProperty("review").GetString()==job.Review);
            var fake=new Decision(job.Id,"approve","invalid");
            Assert(!(await client.PostAsJsonAsync(local+"/decision",fake)).IsSuccessStatusCode);
            Assert(!(await client.PostAsJsonAsync(remote+"/decision",fake)).IsSuccessStatusCode);
            var message=Encoding.UTF8.GetBytes($"Harness.Windows.v1\n{host.Pairing}\nunpair");
            var signature=Convert.ToBase64String(mac.SignData(message,HashAlgorithmName.SHA256,DSASignatureFormat.Rfc3279DerSequence));
            Assert((await client.PostAsJsonAsync(remote+"/unpair",new {signature})).IsSuccessStatusCode);
            Assert(!(await client.PostAsJsonAsync(remote+"/pair",pairing)).IsSuccessStatusCode);
            await app.StopAsync();
        } finally { Directory.Delete(Storage.Root,true); }
    }
}
