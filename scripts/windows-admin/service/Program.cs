using System.Windows.Forms;
using System.Diagnostics;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Hosting.WindowsServices;
using System.ServiceProcess;

namespace Harness.Jobs;

static class Storage {
#if PRODUCTION
    public const string Mode = "production";
    public const int Port = 49634;
#else
    public const string Mode = "trial";
    public const int Port = 49632;
#endif
    public const string Name = "HarnessWindowsJobs-" + Mode;
    public static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),Name);
    public static readonly string Staging = Root+".installing";
    public static string Folder { get; set; } = Root;
    public static string PathFor(string file) => Path.Combine(Folder,file);
    public static T Read<T>(string file) => JsonSerializer.Deserialize<T>(File.ReadAllBytes(PathFor(file)), Wire.Json)!;
    public static void Write<T>(string file,T value) => WriteBytes(file,JsonSerializer.SerializeToUtf8Bytes(value,Wire.Json));
    public static void WriteBytes(string file,byte[] bytes) {
        var target = PathFor(file);
        Directory.CreateDirectory(Path.GetDirectoryName(target)!);
        using (var stream = new FileStream(target+".new",FileMode.Create,FileAccess.Write,FileShare.None)) {
            stream.Write(bytes);
            stream.Flush(true);
        }
        File.Move(target+".new",target,true);
    }
}

static class Program {
    const string Title = "Harness Windows jobs / "+Storage.Mode;
    static bool Confirm(string body) => MessageBox.Show(body,Title,MessageBoxButtons.YesNo,MessageBoxIcon.Warning,
        MessageBoxDefaultButton.Button2)==DialogResult.Yes;
    static void Notice(string body) => MessageBox.Show(body,Title);
    [STAThread]
    static void Main() {
        if (WindowsServiceHelpers.IsWindowsService()) {
            new Service().Run().GetAwaiter().GetResult();
            return;
        }
        using var single=new Mutex(true,@"Global\"+Storage.Name+"Setup",out var owner);
        if (!owner) return;
        try {
            if (!Directory.Exists(Storage.Root)) {
                if (Directory.Exists(Storage.Staging)) {
                    const string marker = "Harness Windows jobs incomplete setup";
                    var label=Path.Combine(Storage.Staging,"owner");
                    if (File.ReadAllText(label)!=marker || (File.GetAttributes(Storage.Staging)&FileAttributes.ReparsePoint)!=0)
                        throw new InvalidDataException();
                    if (!Confirm("Remove the unfinished setup copies in the protected staging folder and start again?")) return;
                    foreach (var file in new[]{"media.iso","package.zip","Job.ps1","Application.ps1","Setup.ps1","installation.json","installation.json.new","WindowsJobs.exe","identity.pfx","identity.pfx.new"})
                        File.Delete(Path.Combine(Storage.Staging,file));
                    if (Directory.GetFileSystemEntries(Storage.Staging).Length!=1) throw new InvalidDataException();
                    File.Delete(label);
                    Directory.Delete(Storage.Staging);
                }
                if (ServicePath()!=null) throw new InvalidDataException();
                if (!Confirm($"Install the {Storage.Mode} service as Local System on {Environment.MachineName}? It will start with Windows, keep a private copy of your selected files and listen for Mac decisions on port {Storage.Port+1}. No host restart. No job will run without separate Mac approval.")) return;
                Install();
            }
            var host=Storage.Read<Installation>("installation.json");
            if (host.Computer!=Environment.MachineName || host.Environment!=Storage.Mode) throw new InvalidDataException();
            if (File.Exists(Storage.PathFor("uninstalling"))) {
                if (Confirm("Continue the interrupted removal of this Windows service?")) Remove();
                return;
            }
            EnsureService();
            if (Directory.EnumerateDirectories(Storage.Root).Any(folder =>
                    Guid.TryParseExact(Path.GetFileName(folder),"D",out var id)
                    && Storage.Read<Job>($"{id:D}/job.json").Status=="cleanupRequired")) {
                if (Confirm("Cleanup is incomplete. After separately authorised manual recovery, check that both guests, job disks, temporary copies and mounts are gone? This only checks and records the result.")) {
                    Storage.WriteBytes("recheck",[]);
                    Notice("Reopen setup after the service checks the inventory. Any uncertain resources will still block removal.");
                }
                return;
            }
            if (File.Exists(Storage.PathFor("revoked"))) {
                if (Confirm("Pairing revoked. Remove this service and its protected source copies and receipts? Only continue after verifying all guest cleanup.")) Remove();
                return;
            }
            if (File.Exists(Storage.PathFor("paired"))) {
                var fingerprint=Wire.Hash(File.ReadAllBytes(Storage.PathFor("paired"))).ToUpperInvariant();
                if (Confirm($"Paired with Mac fingerprint {fingerprint}. Normally remove the pairing on the Mac. If the Mac key is lost, revoke it here? Running work will stop at a safe point and may need manual cleanup.")) {
                    File.Move(Storage.PathFor("paired"),Storage.PathFor("revoked"));
                    Notice("Pairing revoked. Refresh on the Mac and discard the local key before uninstalling.");
                }
                return;
            }
            using var cert=new X509Certificate2(Storage.PathFor("identity.pfx"),(string?)null,X509KeyStorageFlags.EphemeralKeySet);
            if (!Confirm($"On the Mac select {Storage.Mode} and enter {host.Computer}:{Storage.Port+1}\nCertificate fingerprint\n{Wire.Hash(cert.RawData).ToUpperInvariant()}\n\nRequest pairing there, then click Yes here to compare the Mac key. Choose No to leave unpaired.")) {
                if (Confirm("Remove this unpaired service and protected source copies?")) Remove();
                return;
            }
            var proposed=File.ReadAllBytes(Storage.PathFor("candidate"));
            if (Confirm($"Does the Mac show this exact key for {host.Computer} in {Storage.Mode}?\n{Wire.Hash(proposed).ToUpperInvariant()}\nOnly confirm if every character matches.")) {
                Storage.WriteBytes("confirmed",proposed);
                File.Move(Storage.PathFor("confirmed"),Storage.PathFor("paired"));
                Notice("Pairing saved. Refresh on the Mac. You still need to approve each job.");
            }
        } catch (Exception) { Notice("Setup could not confirm this step. Check the selected files, service and pairing state. Do not replace an existing installation."); }
    }

    static void Sc(params string[] args) {
        var info=new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"sc.exe")) { UseShellExecute=false,CreateNoWindow=true };
        foreach (var arg in args) info.ArgumentList.Add(arg);
        using var child=Process.Start(info)!;
        child.WaitForExit();
        if (child.ExitCode!=0) throw new InvalidOperationException();
    }
    static string Pick(string label,string extension) {
        using var dialog=new OpenFileDialog { Title=label,Filter=$"{label}|*.{extension}",CheckFileExists=true,RestoreDirectory=true };
        if (dialog.ShowDialog()!=DialogResult.OK || !Regex.IsMatch(dialog.FileName,@"\A[A-Za-z]:\\")) throw new InvalidDataException();
        return dialog.FileName;
    }
    static string Copy(string source,string name,long limit) {
        using var input=File.OpenRead(source);
        if (input.Length==0 || input.Length>limit) throw new InvalidDataException();
        using var output=File.Open(Storage.PathFor(name),FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None);
        input.CopyTo(output);
        output.Position=0;
        return Convert.ToHexString(SHA256.HashData(output)).ToLowerInvariant();
    }
    static void Install() {
        var node=Microsoft.VisualBasic.Interaction.InputBox("Enter the exact worker identifier from the verified setup receipt.", Title);
        if (!Regex.IsMatch(node,@"\A[A-Za-z0-9_-]{1,100}\z")) throw new InvalidDataException();
        var iso=Pick("Select the verified Server 2025 Standard Evaluation ISO","iso");
        var app=Pick("Select the reviewed guest package","zip");
        var acl=new DirectorySecurity();
        acl.SetAccessRuleProtection(true,false);
        foreach (var sid in new[]{"S-1-5-18","S-1-5-32-544"})
            acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid),FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
        Storage.Folder=Storage.Staging;
        new DirectoryInfo(Storage.Staging).Create(acl);
        File.WriteAllText(Storage.PathFor("owner"),"Harness Windows jobs incomplete setup");
        var media=Copy(iso,"media.iso",12L<<30);
        var package=Copy(app,"package.zip",160L<<20);
        if (!Confirm($"Worker {node}\nMedia SHA-256\n{media}\nPackage SHA-256\n{package}\nDo these match the independent verified checksums in your setup approval?")) {
            File.Delete(Storage.PathFor("media.iso"));
            File.Delete(Storage.PathFor("package.zip"));
            File.Delete(Storage.PathFor("owner"));
            Directory.Delete(Storage.Staging);
            throw new InvalidOperationException();
        }
        var assembly=Assembly.GetExecutingAssembly();
        foreach (var file in new[]{"Job.ps1","Application.ps1","Setup.ps1"}) {
            using var source=assembly.GetManifestResourceStream("guest."+file) ?? throw new InvalidDataException();
            using var output=File.Open(Storage.PathFor(file),FileMode.CreateNew,FileAccess.Write,FileShare.None);
            source.CopyTo(output);
        }
        using var key=ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var req=new CertificateRequest("CN="+Environment.MachineName,key,HashAlgorithmName.SHA256);
        var san=new SubjectAlternativeNameBuilder();
        san.AddDnsName(Environment.MachineName);
        req.CertificateExtensions.Add(san.Build());
        using var cert=req.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5),DateTimeOffset.UtcNow.AddYears(1));
        Storage.WriteBytes("identity.pfx",cert.Export(X509ContentType.Pfx));
        Storage.Write("installation.json",new Installation(Storage.Mode,Environment.MachineName,Guid.NewGuid().ToString("D"),node,media,package));
        var executable=Storage.PathFor("WindowsJobs.exe");
        File.Copy(Environment.ProcessPath!,executable);
        Directory.Move(Storage.Staging,Storage.Root);
        Storage.Folder=Storage.Root;
    }

    static string? ServicePath() => Microsoft.Win32.Registry.GetValue(
        @"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\"+Storage.Name,"ImagePath",null) as string;
    static string ExpectedPath => "\""+Storage.PathFor("WindowsJobs.exe")+"\"";
    static void CheckPath() {
        if (!string.Equals(ServicePath(),ExpectedPath,StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException();
    }
    static void EnsureService() {
        if (ServicePath()==null) Sc("create",Storage.Name,"binPath=",ExpectedPath,"start=","auto");
        CheckPath();
        using var service=new ServiceController(Storage.Name);
        if (service.Status==ServiceControllerStatus.Stopped) Sc("start",Storage.Name);
        service.WaitForStatus(ServiceControllerStatus.Running,TimeSpan.FromSeconds(30));
    }
    static void Remove() {
        foreach (var dir in Directory.EnumerateDirectories(Storage.Root)) {
            if (!Guid.TryParseExact(Path.GetFileName(dir),"D",out var id)) throw new InvalidOperationException();
            var j=Storage.Read<Job>($"{id:D}/job.json");
            if (!j.Final || j.Status=="cleanupRequired") throw new InvalidOperationException();
        }
        Storage.WriteBytes("uninstalling",[]);
        if (ServicePath()!=null) {
            CheckPath();
            using var service=new ServiceController(Storage.Name);
            if (service.Status!=ServiceControllerStatus.Stopped) {
                service.Stop();
                service.WaitForStatus(ServiceControllerStatus.Stopped,TimeSpan.FromSeconds(30));
            }
            Sc("delete",Storage.Name);
        }
        Directory.Delete(Storage.Root,true);
        Notice("Service and private job folder removed. Verify Windows service removal and delete the separate staging files.");
    }
}
