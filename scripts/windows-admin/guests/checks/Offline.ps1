# Run as an ordinary user. No Windows modules, service, disks or VMs required.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$base = Split-Path -Parent $PSScriptRoot
foreach ($source in Get-ChildItem -LiteralPath $base -Filter '*.ps1') {
    $errors = $null
    $tree = [Management.Automation.Language.Parser]::ParseFile($source.FullName, [ref]$null, [ref]$errors)
    if ($errors.Count) { throw $errors[0] }
    if ($source.Name -eq 'Job.ps1') {
        # Load just the function definitions, never the service entry point.
        foreach ($node in $tree.EndBlock.Statements) {
            if ($node -is [Management.Automation.Language.FunctionDefinitionAst]) {
                . ([scriptblock]::Create($node.Extent.Text))
            }
        }
    }
}
function Expect-Refusal([scriptblock]$Check, [string]$Reason) {
    try { $null = & $Check }
    catch {
        if ($_.Exception.Message -ne $Reason) { throw }
        return
    }
    throw "Expected $Reason"
}
$revoked = $false
function Test-Path($LiteralPath,$PathType) {
    if ($LiteralPath -like '*\paired') { return $true }
    if ($LiteralPath -like '*\revoked') { return $revoked }
    Microsoft.PowerShell.Management\Test-Path -LiteralPath $LiteralPath
}
$expiry = [DateTimeOffset]::UtcNow.AddMinutes(-1)
Expect-Refusal { Assert-Current } expired
$expiry = [DateTimeOffset]::UtcNow.AddMinutes(2)
Assert-Current
$revoked = $true
Expect-Refusal { Assert-Current } revoked
$revoked = $false
$work = $base
$scope = @{ id = [guid]::NewGuid() }
$name = 'Harness-000000000000-A'
$memory = 4GB
$disk = 'owned'
$media = 'media'
$markers = @{ owner = "$($scope.id)/$name"; vm = [guid]::NewGuid(); configured = '1' }
$inventory = [pscustomobject]@{
    Id = $markers.vm; Name = $name; Generation = 2; MemoryStartup = $memory
    DynamicMemoryEnabled = $false; Path = "$work\$name"; State = 'Off'
}
function Read-Marker($Key) { return $markers[$Key] }
function Read-Inventory { if ($denied) { throw 'denied' }; return $inventory }
function Get-VMSnapshot($VM) {}
function Get-VMNetworkAdapter($VM) { if ($connected) { [pscustomobject]@{ SwitchName = 'external' } } }
function Get-VMHardDiskDrive($VM) { [pscustomobject]@{ Path = $drive } }
function Get-VMDvdDrive($VM) {}
$denied = $true
$connected = $false
$drive = $disk
Expect-Refusal { Get-OwnedMachine } denied
$denied = $false
$connected = $true
Expect-Refusal { Get-OwnedMachine } configuration
$connected = $false
$drive = 'unrelated'
Expect-Refusal { Get-OwnedMachine } drives
$drive = $disk
$inventory.Id = [guid]::NewGuid()
Expect-Refusal { Get-OwnedMachine } id
$inventory.Id = $markers.vm
if ((Get-OwnedMachine).Id -ne $markers.vm) { throw 'wrong guest' }
$vm = Get-OwnedMachine
function Assert-Disk {}
function New-VM { throw 'duplicate creation' }
function Add-VMHardDiskDrive { throw 'duplicate attachment' }
New-IsolatedMachine
$vm = $null
Expect-Refusal { New-IsolatedMachine } partial
$inventory = $null
Expect-Refusal { Get-OwnedMachine } inventory
$inventory = @()
Expect-Refusal { Get-OwnedMachine } id
$markers.removing = '1'
if (Get-OwnedMachine) { throw 'unexpected guest' }

# Simulate the reply being lost after a reboot request, then a second boot.
. (Join-Path $base 'Application.ps1')
$Operation = 'Setup'
$vm = [pscustomobject]@{ Id = $markers.vm }
$pending = $null
$observed = @{ boot = 10; restarts = 0 }
function Write-Marker($Key, $Value) { $markers.Add($Key, $Value) }
function ConvertTo-SecureString { [Security.SecureString]::new() }
function New-PSSession { 'fake' }
function Remove-PSSession {}
function Invoke-Command($Session, $ScriptBlock) {
    if ($Session -ne 'fake') { throw 'session' }
    if ($ScriptBlock.ToString().Contains('LastBootUpTime')) {
        return [pscustomobject]@{ Computer = '000000000000A'; Boot = $observed.boot }
    }
    if ($ScriptBlock.ToString().Contains('shutdown.exe')) { $observed.restarts++ }
}
Invoke-Guest
if ($pending -ne 'booting' -or $observed.restarts -ne 1) { throw 'no restart' }
$pending = $null
Invoke-Guest
if ($pending -ne 'booting' -or $observed.restarts -ne 1) { throw 'duplicate restart' }
$pending = $null
$observed.boot++
Invoke-Guest
if ($pending -or $observed.restarts -ne 1) { throw 'unconfirmed restart' }
Write-Output 'Offline guest checks passed'
