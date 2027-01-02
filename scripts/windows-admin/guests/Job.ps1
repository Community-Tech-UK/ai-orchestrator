# Called only by the protected Windows service, with a unique, private working directory.
# No shell command, path or guest script is taken from a proposal.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Recovery','Preflight','Create','Attach','Setup','Install','Verify','Stop','Remove')][string]$Operation,
    [Parameter(Mandatory)][ValidateRange(0,1)][int]$Machine
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$WarningPreference = $ProgressPreference = 'SilentlyContinue'
$failure = 'invalid_scope'

function Assert-Current {
    if ([DateTimeOffset]::UtcNow -ge $expiry) { $script:failure = 'expired'; throw 'expired' }
    if (!(Test-Path -LiteralPath "$PSScriptRoot\paired" -PathType Leaf) -or
        (Test-Path -LiteralPath "$PSScriptRoot\revoked")) { $script:failure = 'expired'; throw 'revoked' }
}

function Assert-Inputs {
    $script:failure = 'media'
    if ((Get-FileHash -LiteralPath $media -Algorithm SHA256).Hash -ne $scope.mediaSha256) { throw 'media' }
    $script:failure = 'package'
    if ((Get-Item -LiteralPath $package).Length -gt 160MB -or
        (Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ne $scope.packageSha256) { throw 'package' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($package)
    try {
        if ($zip.Entries.Count -ne 3) { throw 'package' }
        foreach ($file in 'node.exe','app.js','dependency.js') {
            $entry = $zip.GetEntry($file)
            if (!$entry -or $entry.Length -lt 1 -or $entry.Length -gt 150MB) { throw 'package' }
        }
    } finally { $zip.Dispose() }
}

function Read-Inventory {
    $script:failure = 'inventory'
    $all = @(Get-VM -ErrorAction Stop)
    # Hyper-V can return an empty or filtered list for an unprivileged account.
    if (![Security.Principal.WindowsIdentity]::GetCurrent().IsSystem) {
        $script:failure = 'denied'
        throw 'denied'
    }
    $all
}

function Write-Marker([string]$Key, [string]$Value = '1') {
    $stream = [IO.File]::Open("$work\$Key", 'CreateNew', 'Write', 'None')
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Value)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
}

function Read-Marker([string]$Key) {
    if (Test-Path -LiteralPath "$work\$Key") {
        $value = [IO.File]::ReadAllText("$work\$Key")
        if (!$value) { throw 'incomplete' }
        return $value
    }
}

function Get-OwnedMachine {
    $all = @(Read-Inventory)
    if ($all -contains $null) { throw 'inventory' }
    $script:failure = 'ownership'
    $byName = @($all | Where-Object Name -eq $name)
    if (!(Test-Path -LiteralPath $work)) {
        if ($byName.Count) { $script:failure = 'conflict'; throw 'conflict' }
        return
    }
    if ((Get-Item -LiteralPath $work).Attributes -band [IO.FileAttributes]::ReparsePoint -or
        (Read-Marker owner) -cne "$($scope.id)/$name") { throw 'owner' }
    $vmId = Read-Marker vm
    if (!$vmId) {
        if ($byName.Count) { throw 'unrecorded' }
        return
    }
    $byId = @($all | Where-Object Id -eq ([guid]$vmId))
    if (!$byId.Count -and !$byName.Count -and (Read-Marker removing)) { return }
    if ($byName.Count -ne 1 -or $byId.Count -ne 1 -or $byName[0].Id -ne $byId[0].Id) { throw 'id' }
    $current = $byId[0]
    if ($current.Generation -ne 2 -or $current.MemoryStartup -ne $memory -or
        $current.DynamicMemoryEnabled -or $current.Path.TrimEnd('\') -ne "$work\$name" -or
        @(Get-VMSnapshot -VM $current).Count -or
        @(Get-VMNetworkAdapter -VM $current | Where-Object { $_.SwitchName }).Count) { throw 'configuration' }
    $drives = @(Get-VMHardDiskDrive -VM $current)
    $dvds = @(Get-VMDvdDrive -VM $current)
    if ($drives.Count -gt 1 -or ($drives.Count -and $drives[0].Path -ne $disk) -or
        $dvds.Count -gt 1 -or ($dvds.Count -and $dvds[0].Path -ne $media)) { throw 'drives' }
    return $current
}

function Assert-Disk {
    $script:failure = 'ownership'
    if ((Get-Item -LiteralPath $disk).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
    $vhd = Get-VHD -Path $disk
    if (!$vhd.DiskIdentifier -or "$($vhd.DiskIdentifier)" -ne (Read-Marker disk) -or
        $vhd.Size -ne $size -or $vhd.VhdType -ne 'Dynamic') { throw 'disk' }
}

function New-IsolatedMachine {
    if (!$vm) {
        if (Test-Path -LiteralPath $work) { throw 'partial' }
        Assert-Current
        $null = New-Item -ItemType Directory -Path $work
        Write-Marker owner "$($scope.id)/$name"
        $vhd = New-VHD -Path $disk -Dynamic -SizeBytes $size
        Write-Marker disk "$($vhd.DiskIdentifier)"
        Assert-Current
        $created = New-VM -Name $name -Generation 2 -Path $work -MemoryStartupBytes $memory -NoVHD
        Write-Marker vm "$($created.Id)"
        $vm = Get-OwnedMachine
    }
    Assert-Disk
    if ((Read-Marker removing) -or $vm.State -ne 'Off') { throw 'state' }
    Assert-Current
    if (!(Read-Marker configured)) {
        Set-VM -VM $vm -AutomaticCheckpointsEnabled $false -AutomaticStartAction Nothing -AutomaticStopAction ShutDown -ProcessorCount 2
        Get-VMNetworkAdapter -VM $vm | Remove-VMNetworkAdapter
        Set-VMFirmware -VM $vm -EnableSecureBoot On -SecureBootTemplate MicrosoftWindows
        Write-Marker configured
    }
    if (!(Get-VMHardDiskDrive -VM $vm)) { Add-VMHardDiskDrive -VM $vm -Path $disk }
}

function Remove-OwnedMachine {
    if (!(Test-Path -LiteralPath $work)) { return }
    if ($vm -and $vm.State -ne 'Off') { throw 'running' }
    if (Test-Path -LiteralPath $disk) { Assert-Disk }
    $script:failure = 'cleanup'
    Assert-Current
    if (!(Read-Marker removing)) { Write-Marker removing }
    if ($vm) {
        Remove-VM -VM $vm -Force
        if (Get-OwnedMachine) { throw 'registered' }
    }
    $script:failure = 'cleanup'
    if ((Read-Marker deploying) -and !(Read-Marker prepared)) {
        if ((Get-DiskImage -ImagePath $media).Attached) { Dismount-DiskImage -ImagePath $media }
        if ((Test-Path -LiteralPath $disk) -and (Get-VHD -Path $disk).Attached) {
            Dismount-VHD -Path $disk
        }
    }
    if (Test-Path -LiteralPath $disk) {
        Assert-Disk
        if ((Get-VHD -Path $disk).Attached) { throw 'attached' }
        foreach ($other in @(Read-Inventory)) {
            if (Get-VMHardDiskDrive -VM $other | Where-Object Path -eq $disk) { throw 'shared' }
        }
        $script:failure = 'cleanup'
        Assert-Current
        Remove-Item -LiteralPath $disk
    }
    # Only remove empty directories, never traverse an unexpected mount or delete unknown files.
    foreach ($folder in 'Windows','Virtual Machines','Snapshots','Virtual Hard Disks','Smart Paging',$null) {
        $path = if ($folder -eq 'Windows') { "$work\Windows" } elseif ($folder) { "$work\$name\$folder" } else { "$work\$name" }
        if (Test-Path -LiteralPath $path) {
            if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
            [IO.Directory]::Delete($path)
        }
    }
    if (Test-Path -LiteralPath "$work\credential") { Remove-Item -LiteralPath "$work\credential" }
    $allowed = 'owner','disk','vm','configured','deploying','prepared','started','restart','removing'
    if (Get-ChildItem -LiteralPath $work -Force | Where-Object { $_.PSIsContainer -or $_.Name -notin $allowed }) {
        throw 'unexpected residual'
    }
    # Keep small non-secret ownership receipts with the service's audit data.
}

function Invoke-Job {
    $root = (Get-Location).ProviderPath
    $scope = Get-Content -LiteralPath "$root\scope.json" -Raw | ConvertFrom-Json
    if ([guid]::ParseExact($scope.id,'D') -eq [guid]::Empty -or
        $scope.names.Count -ne 2 -or $scope.names[0] -cnotmatch '\AHarness-[0-9a-f]{12}-A\z' -or
        $scope.names[1] -cne ($scope.names[0] -replace 'A$','B') -or
        $scope.memoryMiB -notin (4096..8192) -or $scope.diskGiB -notin (64..100) -or
        $scope.mediaSha256 -notmatch '\A[0-9a-f]{64}\z' -or $scope.packageSha256 -notmatch '\A[0-9a-f]{64}\z') { throw 'scope' }
    $expiry = [DateTimeOffset]::Parse($scope.expiresUtc, [Globalization.CultureInfo]::InvariantCulture)
    $name = $scope.names[$Machine]
    $memory = [long]$scope.memoryMiB * 1MB
    $size = [long]$scope.diskGiB * 1GB
    $work = "$root\$Machine"
    $disk = "$work\system.vhdx"
    $media = "$root\media.iso"
    $package = "$root\package.zip"
    if ($Operation -eq 'Recovery') {
        $script:failure = 'cleanup'
        $script:lock = [IO.File]::Open("$root\operation.lock", 'OpenOrCreate', 'ReadWrite', 'None')
        Import-Module Hyper-V
        $all = @(Read-Inventory)
        if ($all -contains $null -or @($all | Where-Object { $_.Name -in $scope.names }).Count) { throw 'inventory' }
        foreach ($work in "$root\0","$root\1") {
            if (!(Test-Path -LiteralPath $work)) { continue }
            if ((Get-Item -LiteralPath $work).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
            $recorded = Read-Marker vm
            if ($recorded -and @($all | Where-Object Id -eq ([guid]$recorded)).Count) { throw 'identity' }
            $allowed = 'owner','disk','vm','configured','deploying','prepared','started','restart','removing'
            if (Get-ChildItem -LiteralPath $work -Force | Where-Object { $_.PSIsContainer -or $_.Name -notin $allowed }) {
                throw 'residual'
            }
        }
        if ((Test-Path -LiteralPath $media) -or (Test-Path -LiteralPath $package)) { throw 'files' }
        return
    }
    Assert-Current
    $script:failure = 'unavailable'
    Import-Module Hyper-V,Storage,Dism
    if ((Get-Service vmms).Status -ne 'Running') { throw 'vmms' }
    if ($Operation -eq 'Preflight') {
        $all = @(Read-Inventory)
        if ($all -contains $null) { throw 'inventory' }
        $script:failure = 'conflict'
        if (@($all | Where-Object { $_.Name -in $scope.names }).Count -or
            (Test-Path -LiteralPath "$root\0") -or (Test-Path -LiteralPath "$root\1")) { throw 'existing' }
        $script:failure = 'capacity'
        $volume = Get-Volume -DriveLetter $root[0]
        if ($volume.FileSystem -ne 'NTFS' -or $volume.SizeRemaining -lt (2*$size + 2*$memory + 2GB) -or
            (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory * 1KB -lt (2*$memory + 2GB)) { throw 'capacity' }
        Assert-Inputs
        return
    }
    if ($scope.licenceAccepted -isnot [bool] -or !$scope.licenceAccepted) { throw 'licence' }
    # A child can briefly outlive a service restart. Never overlap two operations.
    try { $script:lock = [IO.File]::Open("$root\operation.lock", 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { $script:pending = 'starting'; return }
    $vm = Get-OwnedMachine
    Assert-Current
    if ($Operation -eq 'Stop') {
        $script:failure = 'cleanup'
        if ($vm -and $vm.State -ne 'Off') {
            Assert-Disk
            $script:failure = 'cleanup'
            Stop-VM -VM $vm -TurnOff -Force
            if ((Get-OwnedMachine).State -ne 'Off') { throw 'running' }
        }
        return
    }
    if ($Operation -eq 'Remove') { Remove-OwnedMachine; return }
    if ($Operation -eq 'Create') { New-IsolatedMachine; return }
    if (!$vm -or (Read-Marker removing) -or !(Read-Marker configured) -or
        @(Get-VMNetworkAdapter -VM $vm).Count -or @(Get-VMHardDiskDrive -VM $vm).Count -ne 1) { throw 'state' }
    Assert-Disk
    if ($Operation -eq 'Attach') {
        Assert-Inputs
        Assert-Current
        $script:failure = 'media'
        if (!(Get-VMDvdDrive -VM $vm)) { Add-VMDvdDrive -VM $vm -Path $media }
        if ((Get-VMDvdDrive -VM $vm).Path -ne $media) { throw 'attachment' }
        return
    }
    $script:failure = 'setup'
    if ($Operation -eq 'Setup' -and !(Read-Marker prepared)) {
        if ($vm.State -ne 'Off' -or (Get-VMDvdDrive -VM $vm).Path -ne $media -or (Read-Marker deploying)) { throw 'partial' }
        Assert-Inputs
        $script:failure = 'setup'
        Initialize-GuestDisk
    }
    if (!(Read-Marker prepared)) { throw 'setup' }
    if ($vm.State -eq 'Off' -and $Operation -eq 'Setup' -and !(Read-Marker started)) {
        Assert-Current
        Write-Marker started
        Start-VM -VM $vm
        $script:pending = 'booting'
        return
    }
    if (!(Read-Marker started)) { throw 'state' }
    if ($vm.State -in 'Starting','Reset') { $script:pending = 'booting'; return }
    if ($vm.State -ne 'Running') { throw 'state' }
    Invoke-Guest
}

try {
    $lock = $null
    $pending = $null
    . "$PSScriptRoot\Setup.ps1"
    . "$PSScriptRoot\Application.ps1"
    try { $null = Invoke-Job } finally { if ($lock) { $lock.Dispose() } }
    if ($pending) { Write-Output $pending; exit 2 }
    Write-Output 'ok'
    exit 0
} catch {
    if ($_.CategoryInfo.Category -in 'PermissionDenied','SecurityError' -or $_.Exception -is [UnauthorizedAccessException]) {
        $failure = 'denied'
    }
    Write-Output $failure
    exit 1
}
