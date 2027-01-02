# PowerShell Direct needs no shared drive, network or interactive login.
function Invoke-Guest {
    $secure = ConvertTo-SecureString (Read-Marker credential)
    $credential = [PSCredential]::new('Administrator', $secure)
    try {
        $session = New-PSSession -VMId $vm.Id -Credential $credential -ErrorAction Stop
    } catch [System.Management.Automation.Remoting.PSRemotingTransportException] {
        $script:pending = 'booting'
        return
    }
    try {
        $identity = Invoke-Command -Session $session -ScriptBlock {
            $os = Get-CimInstance Win32_OperatingSystem
            if ($os.BuildNumber -ne '26100' -or $os.Caption -notmatch 'Windows Server 2025 Standard Evaluation') {
                throw 'guest'
            }
            [pscustomobject]@{ Computer = $env:COMPUTERNAME; Boot = $os.LastBootUpTime.ToUniversalTime().Ticks }
        }
        if ($identity.Computer -ne $name.Substring(8).Replace('-', '') -or $identity.Boot -le 0) { throw 'identity' }
        if ($Operation -eq 'Setup') {
            $priorBoot = Read-Marker restart
            if ($priorBoot) {
                if ($identity.Boot -le [long]$priorBoot) { $script:pending = 'booting' }
                return
            }
            Assert-Current
            Invoke-Command -Session $session -ScriptBlock {
                $ErrorActionPreference = 'Stop'
                $answer = 'C:\Windows\Panther\Unattend.xml'
                if (Test-Path -LiteralPath $answer) { Remove-Item -LiteralPath $answer }
            }
            # Record the first boot before requesting a restart. A lost reply must
            # never request another restart. Require a later boot before installing.
            Assert-Current
            Write-Marker restart "$($identity.Boot)"
            Invoke-Command -Session $session -ScriptBlock {
                & "$env:SystemRoot\System32\shutdown.exe" /r /t 5
                if ($LASTEXITCODE -ne 0) { throw 'restart' }
            }
            $script:pending = 'booting'
            return
        }
        $priorBoot = Read-Marker restart
        if (!$priorBoot -or $identity.Boot -le [long]$priorBoot) { throw 'restart' }
        if ($Operation -eq 'Install') {
            $script:failure = 'package'
            if ((Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ne $scope.packageSha256) { throw 'package' }
            $script:failure = 'install'
            Assert-Current
            $stage = Invoke-Command -Session $session -ScriptBlock {
                $ErrorActionPreference = 'Stop'
                if (!(Test-Path -LiteralPath 'C:\Program Files\HarnessGuest')) {
                    if (!(Test-Path -LiteralPath 'C:\Program Files\HarnessStage')) {
                        $null = New-Item -ItemType Directory -Path 'C:\Program Files\HarnessStage'
                    }
                    return $true
                }
                return $false
            }
            if ($stage) {
                Copy-Item -LiteralPath $package -Destination 'C:\Program Files\HarnessStage\package.zip' -ToSession $session
            }
        } else { $script:failure = 'health' }
        Assert-Current
        $result = Invoke-Command -Session $session -ScriptBlock $guestApplication -ArgumentList $scope.packageSha256, $Operation, $expiry.ToString('o')
        if ($result -ceq 'starting') { $script:pending = 'starting' }
        elseif ($result -cne 'ok') { throw 'application' }
    } finally { Remove-PSSession -Session $session }
}

$guestApplication = {
    param([string]$digest, [string]$action, [string]$expires)
    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
    $root = 'C:\Program Files\HarnessGuest'
    $stage = 'C:\Program Files\HarnessStage'
    $taskName = 'HarnessGuest'
    $files = 'node.exe','app.js','dependency.js'
    $install = $action -eq 'Install'
    function Check-Time {
        if ([DateTimeOffset]::UtcNow -ge [DateTimeOffset]::Parse($expires)) { throw 'expired' }
    }
    $staging = !(Test-Path -LiteralPath $root)
    if ($staging -and !$install) { throw 'missing' }
    $dir = if ($staging) { $stage } else { $root }
    $archive = "$dir\package.zip"
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $digest) { throw 'package' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        foreach ($file in $files) {
            # Extract by exact entry name, never use an archive path as a destination.
            $entry = $zip.GetEntry($file)
            if ($staging) {
                Check-Time
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, "$dir\$file", $true)
            }
            $stream = $entry.Open()
            try { $expected = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
            finally { $stream.Dispose() }
            if ((Get-FileHash -LiteralPath "$dir\$file" -Algorithm SHA256).Hash -ne $expected) { throw 'file' }
        }
    } finally { $zip.Dispose() }
    if ($staging) {
        Check-Time
        & "$env:SystemRoot\System32\icacls.exe" $stage /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)RX' | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'ACL' }
        [IO.Directory]::Move($stage, $root)
    }
    foreach ($item in @($root) + @($files | ForEach-Object { "$root\$_" }) + @("$root\package.zip")) {
        $acl = Get-Acl -LiteralPath $item
        $reader = $false
        foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
            $sid = $rule.IdentityReference.Value
            if ($sid -in 'S-1-5-18','S-1-5-32-544') { continue }
            if ($sid -ne 'S-1-5-19' -or $rule.AccessControlType -ne 'Allow' -or
                ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Write) -or
                ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Delete)) { throw 'ACL' }
            $reader = $true
        }
        if (!$reader) { throw 'ACL' }
    }
    $task = Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $taskName
    $exe = "$root\node.exe"
    $arguments = '"C:\Program Files\HarnessGuest\app.js"'
    if (!$task -and $install) {
        Check-Time
        $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
        $launch = New-ScheduledTaskAction -Execute $exe -Argument $arguments -WorkingDirectory $root
        $task = Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $launch -Principal $principal -Settings $settings -Trigger (New-ScheduledTaskTrigger -AtStartup)
    }
    if (!$task -or @($task.Actions).Count -ne 1 -or $task.Actions[0].Execute -ne $exe -or
        $task.Actions[0].Arguments -ne $arguments -or $task.Actions[0].WorkingDirectory -ne $root -or
        $task.Principal.UserId -notin 'S-1-5-19','LOCAL SERVICE','NT AUTHORITY\LOCAL SERVICE' -or
        $task.Principal.RunLevel -ne 'Limited') { throw 'task' }
    if ($task.State -ne 'Running') {
        if (!$install -or $task.State -ne 'Ready') { throw 'task' }
        Check-Time
        Start-ScheduledTask -InputObject $task
        return 'starting'
    }
    if ($install) { return 'ok' }
    $listener = Get-NetTCPConnection -State Listen -LocalPort 4320
    if (@($listener).Count -ne 1 -or $listener.LocalAddress -ne '127.0.0.1') { throw 'listener' }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
    if ($process.ExecutablePath -ne $exe -or (Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid).Sid -ne 'S-1-5-19') { throw 'owner' }
    $nonce = [guid]::NewGuid().ToString('N')
    $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:4320/health/$nonce")
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = $request.ReadWriteTimeout = 5000
    $response = $request.GetResponse()
    try {
        if ([int]$response.StatusCode -ne 200 -or $response.ContentLength -ne 35) { throw 'response' }
        $reader = [IO.StreamReader]::new($response.GetResponseStream())
        try { if ($reader.ReadToEnd() -cne "ok:$nonce") { throw 'challenge' } }
        finally { $reader.Dispose() }
    } finally { $response.Dispose() }
    return 'ok'
}
