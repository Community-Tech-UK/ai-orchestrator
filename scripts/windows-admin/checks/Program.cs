using Harness.Jobs;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

static void Check(bool valid, string what) {
    if (!valid) throw new Exception(what);
}
static void Refused(Action fn) {
    try { fn(); } catch (InvalidOperationException) { return; }
    throw new Exception("Unexpectedly allowed");
}
using var mac=ECDsa.Create(ECCurve.NamedCurves.nistP256);
using var fake=ECDsa.Create(ECCurve.NamedCurves.nistP256);
var now=DateTimeOffset.UtcNow;
var host=new Installation("trial","disposable","unique-pairing","worker",new string('a',64),new string('b',64));
var scope=new Proposal(4096,64,host.MediaSha256,host.PackageSha256,now.AddHours(1));
var args1=new Envelope("session",new Request(host.Node,host.Environment,"propose",Guid.NewGuid(),scope));
byte[]? paired=mac.ExportSubjectPublicKeyInfo();
string? disk=null;
Jobs Open() => new(host,()=>paired,j=>disk=JsonSerializer.Serialize(j,Wire.Json),()=>now);
var jobs=Open();
Job New() => jobs.Propose(args1 with { Request=args1.Request with {Id=Guid.NewGuid()} },null);
Job Pending() {
    var job=New();
    var step=jobs.Start(job)!;
    Check(step.Operation=="Preflight","only preflight before approval");
    jobs.Finish(job,step,new(0,"ok"));
    Check(jobs.Start(job)==null && job.Status=="pending","pending");
    return job;
}
Decision Sign(Job job, ECDsa key, string action="approve",string? pairing=null) {
    string message=Wire.Message(pairing??host.Pairing,action,job);
    return new(job.Id,action,Convert.ToBase64String(key.SignData(Encoding.UTF8.GetBytes(message),
        HashAlgorithmName.SHA256,DSASignatureFormat.Rfc3279DerSequence)));
}
void Execute(Job job, Step expected,int exit=0) {
    var step=jobs.Start(job);
    Check(step==expected,"Unexpected step "+step);
    Check(jobs.Start(job)==null,"concurrent retry");
    jobs.Finish(job,step!,new(exit,exit==0?"ok":"failed"));
}
var denied=New();
Execute(denied,new("Preflight",0),1);
Check(denied.Status=="failed" && jobs.Start(denied)==null,"inventory denial");
var j=Pending();
var valid=Sign(j,mac);
foreach (var bad in new[]{ Sign(j,fake),Sign(j,mac,"approve","different"),valid with { Signature="invalid" },
    valid with { Action="cancel" },valid with { Id=Guid.NewGuid() },Sign(j,mac,"simulate") }) {
    Check(!jobs.Decide(j,bad) && jobs.Start(j)==null,"invalid decision");
}
Check(!jobs.Decide(j with {Scope=scope with {DiskGiB=80}},valid),"changed scope");
Check(!jobs.Decide(j with {Session="other"},valid),"changed requester");
Refused(()=>jobs.Propose(args1 with {Request=args1.Request with {Proposal=scope with {PackageSha256=new string('c',64)}}},null));
var same=args1 with { Request=args1.Request with {Id=j.Id} };
Check(jobs.Decide(j,valid) && !jobs.Decide(j,valid),"one decision");
Execute(j,new("Create",0));
j=JsonSerializer.Deserialize<Job>(disk!,Wire.Json)!;
jobs=Open();
Check(jobs.Propose(same,j)==j,"lost reply");
Refused(()=>jobs.Propose(same with {Session="different"},j));
Execute(j,new("Attach",0));
Execute(j,new("Setup",0),2);
Execute(j,new("Setup",0));
Execute(j,new("Install",0));
Execute(j,new("Verify",0));
Execute(j,new("Create",1),1);
while (jobs.Start(j) is Step s) {
    Check(s.Operation is "Stop" or "Remove","failure cleanup only");
    jobs.Finish(j,s,new(0,"ok"));
}
Check(j.Status=="failed" && j.Removed.All(v=>v),"second guest failed");
j=Pending();
Check(jobs.Decide(j,Sign(j,mac,"decline")) && jobs.Start(j)==null,"declined");
j=Pending();
Check(jobs.Decide(j,Sign(j,mac)),"approve");
var active=jobs.Start(j)!;
Check(jobs.Cancel(j),"cancel");
jobs.Finish(j,active,new(0,"ok"));
Execute(j,new("Stop",0),2);
Execute(j,new("Stop",0));
Execute(j,new("Remove",0),1);
Execute(j,new("Stop",1));
Execute(j,new("Remove",1));
Check(j.Status=="cleanupRequired","cleanup failed");
j=Pending();
Check(jobs.Decide(j,Sign(j,mac)),"approve");
Execute(j,new("Create",0));
paired=null;
Check(jobs.Start(j)==null && j.Status=="cleanupRequired","unpair");
paired=mac.ExportSubjectPublicKeyInfo();
j=Pending();
Check(jobs.Decide(j,Sign(j,mac)),"approve");
while (jobs.Start(j) is Step step) jobs.Finish(j,step,new(0,"ok"));
Check(j.Status=="succeeded" && j.Healthy.All(v=>v) && j.Removed.All(v=>v),"complete");
Check(j.Receipts.Count(r=>r.Exit==0 && r.Step.Operation=="Install")==2,"install once");
Check(jobs.Start(j)==null,"no replay");
j=Pending();
Check(jobs.Decide(j,Sign(j,mac)),"approve");
int secondChecks=0;
while (jobs.Start(j) is Step check) {
    var fail=check==new Step("Verify",1) && ++secondChecks==2;
    jobs.Finish(j,check,fail ? new(1,"unhealthy") : new(0,"ok"));
}
Check(secondChecks==2 && j.Status=="failed" && j.Healthy[0] && !j.Healthy[1] &&
    j.Report().Contains(j.Names[1]+" health unconfirmed") && j.Report().Contains("unhealthy"),
    "final isolation failure must replace the stale health result");
j=Pending();
now=scope.ExpiresUtc;
Check(!jobs.Decide(j,Sign(j,mac)) && jobs.Start(j)==null && j.Status=="expired","expiry");
await Endpoints.Check(host,args1,mac);
Console.WriteLine("Synthetic decisions and job transitions passed. No Windows operations ran.");
