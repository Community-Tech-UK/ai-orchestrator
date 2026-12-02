<#
.SYNOPSIS
  One-time setup on the Windows PC for Harness administrator actions.

.DESCRIPTION
  Run this once from an elevated PowerShell (right-click PowerShell, Run as administrator, then approve the
  Windows prompt). That prompt is the one approval; after it Harness can only ask Windows to start the two tasks
  below, and every request first needs James's tap in Harness and is logged there.

  It creates C:\ProgramData\HarnessAdmin, locked so only administrators and SYSTEM can change it, holding one fixed
  script. It registers two on-demand tasks that run as SYSTEM, one per action, with the action name written into the
  task itself (CreateHarnessMonitor, RemoveHarnessMonitor). Neither takes input at run time. Only the Windows login
  named in -AllowedUser may start them. The script creates or removes the standard local account HarnessMonitor
  (never an administrator) and writes one line saying how it went to C:\ProgramData\HarnessAdmin\result.txt.

  The new account gets a random password that nothing records. Set one yourself if the account will ever sign in.

.PARAMETER AllowedUser
  The Windows login that Harness's remote commands run as, for example PCNAME\james.

.PARAMETER Uninstall
  Remove the tasks and the folder instead.
#>
#Requires -Version 5.1
#Requires -RunAsAdministrator
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$AllowedUser,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$folder = 'HarnessAdmin'
$taskActions = @('CreateHarnessMonitor', 'RemoveHarnessMonitor')
$dir = Join-Path $env:ProgramData $folder
$scriptPath = Join-Path $dir 'harness-admin-action.ps1'

foreach ($name in $taskActions) {
    Unregister-ScheduledTask -TaskName $name -TaskPath "\$folder\" -Confirm:$false -ErrorAction SilentlyContinue
}
if ($Uninstall) {
    Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue
    Write-Output 'Harness administrator actions removed.'
    return
}

$sid = (New-Object System.Security.Principal.NTAccount($AllowedUser)).Translate([System.Security.Principal.SecurityIdentifier]).Value

# The script that administrator tasks run. Nobody but administrators and SYSTEM may change it; everyone may read it
# and the result file (S-1-5-18 SYSTEM, S-1-5-32-544 Administrators, S-1-5-32-545 Users).
New-Item -ItemType Directory -Path $dir -Force | Out-Null
& icacls.exe $dir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not lock the HarnessAdmin folder.' }

$actionScript = @'
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('CreateHarnessMonitor', 'RemoveHarnessMonitor')]
    [string]$Action
)
$ErrorActionPreference = 'Stop'
$account = 'HarnessMonitor'
$resultFile = Join-Path $env:ProgramData 'HarnessAdmin\result.txt'

function Write-Result([string]$Status, [string]$Message) {
    $text = ($Message -replace '[\r\n|]', ' ')
    $line = '{0}|{1}|{2}|{3}' -f (Get-Date).ToUniversalTime().ToString('o'), $Action, $Status, $text
    [System.IO.File]::WriteAllText($resultFile, $line + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
}

try {
    $existing = Get-LocalUser -Name $account -ErrorAction SilentlyContinue
    $isAdmin = $false
    if ($existing) {
        $isAdmin = [bool](Get-LocalGroupMember -SID 'S-1-5-32-544' | Where-Object { $_.Name -like "*\$account" })
    }
    switch ($Action) {
        'CreateHarnessMonitor' {
            if ($existing -and $isAdmin) { Write-Result 'FAILED' "$account already exists and is an administrator, so it was left alone."; break }
            if ($existing) { Write-Result 'OK' "$account already exists."; break }
            $bytes = New-Object byte[] 24
            $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
            $rng.GetBytes($bytes)
            $rng.Dispose()
            $secret = ConvertTo-SecureString -String ([Convert]::ToBase64String($bytes) + 'aA1!') -AsPlainText -Force
            New-LocalUser -Name $account -Password $secret -PasswordNeverExpires -UserMayNotChangePassword -Description 'Standard account for Harness monitoring' | Out-Null
            Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $account
            Write-Result 'OK' "$account created as a standard account."
        }
        'RemoveHarnessMonitor' {
            if (-not $existing) { Write-Result 'OK' "$account does not exist."; break }
            if ($isAdmin) { Write-Result 'FAILED' "$account is an administrator, so it was left alone."; break }
            Remove-LocalUser -Name $account
            Write-Result 'OK' "$account removed."
        }
    }
} catch {
    Write-Result 'FAILED' $_.Exception.Message
}
'@
[System.IO.File]::WriteAllText($scriptPath, $actionScript, [System.Text.Encoding]::ASCII)

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
foreach ($name in $taskActions) {
    $arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -Action {1}' -f $scriptPath, $name
    $taskAction = New-ScheduledTaskAction -Execute $powershell -Argument $arguments
    Register-ScheduledTask -TaskName $name -TaskPath "\$folder\" -Action $taskAction -Principal $principal -Settings $settings -Force | Out-Null
    # Administrators and SYSTEM keep full control; the allowed login may read and start the task, nothing more.
    $service = New-Object -ComObject 'Schedule.Service'
    $service.Connect()
    $service.GetFolder("\$folder").GetTask($name).SetSecurityDescriptor("D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;$sid)", 0)
}
Write-Output "Installed. $AllowedUser may now start the HarnessAdmin tasks; administrators approve nothing further."
