# Check 2 maintenance window: retire the old launcher's blind pull on windows-pc.
# Runs detached (own one-shot scheduled task) so stopping the worker does not stop it.
$ErrorActionPreference = 'Continue'
$out = 'C:\Users\shutu\.orchestrator\_scratch\aio-transfers'
$log = Join-Path $out 'check2-maintenance.log'
$resultFile = Join-Path $out 'check2-result.json'
$repo = 'C:\Users\shutu\Documents\Work\orchestrat0r\ai-orchestrator'
$root = 'C:\Users\shutu\.orchestrator'
$task = 'AI Orchestrator Worker'
$bat = Join-Path $root 'start-worker-autoupdate.bat'
$r = [ordered]@{}
function L($m) { ('{0} {1}' -f (Get-Date).ToUniversalTime().ToString('HH:mm:ss.fff'), $m) | Add-Content -LiteralPath $log -Encoding ASCII }
function Snap($label) {
  $t = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  $i = if ($t) { $t | Get-ScheduledTaskInfo } else { $null }
  $pull = @(Select-String -LiteralPath $bat -Pattern 'git pull' -SimpleMatch -ErrorAction SilentlyContinue | ForEach-Object { '{0}: {1}' -f $_.LineNumber, $_.Line.Trim() })
  $fi = Get-Item -LiteralPath $bat -ErrorAction SilentlyContinue
  [ordered]@{
    at = (Get-Date).ToUniversalTime().ToString('o')
    taskState = if ($t) { [string]$t.State } else { 'absent' }
    taskEnabled = if ($t) { $t.Settings.Enabled } else { $null }
    runLevel = if ($t) { [string]$t.Principal.RunLevel } else { $null }
    taskUser = if ($t) { $t.Principal.UserId } else { $null }
    nextRun = if ($i) { [string]$i.NextRunTime } else { $null }
    lastRun = if ($i) { [string]$i.LastRunTime } else { $null }
    launcherLines = if ($fi) { @(Get-Content -LiteralPath $bat).Count } else { $null }
    launcherLastWrite = if ($fi) { $fi.LastWriteTimeUtc.ToString('o') } else { $null }
    launcherPullLines = $pull
  }
}
try {
  L 'start'
  $r.whoami = (whoami)
  $r.elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $r.before = Snap 'before'
  L ('before: ' + ($r.before | ConvertTo-Json -Compress))
  Copy-Item -LiteralPath $bat -Destination (Join-Path $out 'start-worker-autoupdate.before.bat') -Force
  # 1. disable + stop
  Disable-ScheduledTask -TaskName $task -ErrorAction Stop | Out-Null
  L 'disabled'
  Stop-ScheduledTask -TaskName $task -ErrorAction Continue
  L 'stop requested'
  for ($k = 0; $k -lt 30; $k++) {
    $s = (Get-ScheduledTask -TaskName $task).State
    if ($s -ne 'Running') { break }
    Start-Sleep -Seconds 2
  }
  $r.afterStop = Snap 'afterStop'
  L ('afterStop: ' + ($r.afterStop | ConvertTo-Json -Compress))
  $left = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'worker-agent|start-worker|run-worker-hidden' -and $_.ProcessId -ne $PID -and $_.CommandLine -notmatch 'check2-maintenance' } | ForEach-Object { '{0} {1}' -f $_.ProcessId, ($_.CommandLine.Substring(0, [Math]::Min(160, $_.CommandLine.Length))) })
  $r.workerProcessesAfterStop = $left
  L ('processes after stop: ' + ($left -join ' | '))
  # 2. installer
  $ps = Join-Path $repo 'scripts\windows\install-worker-launcher.ps1'
  $installOut = & powershell -ExecutionPolicy Bypass -File $ps -RepoPath $repo -InstallRoot $root -WorkerUser '9950X3D\shutu' -RegisterTask 2>&1 | ForEach-Object { [string]$_ }
  $r.installerExit = $LASTEXITCODE
  $r.installerOutput = @($installOut)
  L ('installer exit ' + $LASTEXITCODE)
  $installOut | ForEach-Object { L ('  | ' + $_) }
} catch {
  $r.error = $_.Exception.Message
  L ('ERROR ' + $_.Exception.Message)
} finally {
  # 3. read back, then always bring the worker back
  $r.afterInstall = Snap 'afterInstall'
  L ('afterInstall: ' + ($r.afterInstall | ConvertTo-Json -Compress))
  try { Enable-ScheduledTask -TaskName $task -ErrorAction Stop | Out-Null; L 'enabled' } catch { $r.enableError = $_.Exception.Message; L ('enable failed ' + $_.Exception.Message) }
  try { Start-ScheduledTask -TaskName $task -ErrorAction Stop; L 'started' } catch { $r.startError = $_.Exception.Message; L ('start failed ' + $_.Exception.Message) }
  Start-Sleep -Seconds 10
  $r.final = Snap 'final'
  L ('final: ' + ($r.final | ConvertTo-Json -Compress))
  $r | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $resultFile -Encoding UTF8
  L 'done'
  schtasks /Delete /TN 'AIOLTCheck2Maint' /F 2>&1 | Out-Null
}
