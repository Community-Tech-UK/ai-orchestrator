#!/usr/bin/env node
'use strict';
/**
 * A real Windows screen reader (NVDA) for a live-test copy on the PC's Windows desktop (`dev-app.js start --windows`), so
 * what it announces can be read back as text. It runs in Windows' own Node, called by windows-copy.js, and lives and dies
 * with one copy: everything it fetches or makes is inside `<copy folder>\nvda`, each start in a run folder of its own there.
 *
 *   start   fetches the pinned NVDA installer, refuses it unless its SHA-256 matches, makes a portable copy of NVDA in the
 *           folder (nothing is installed), runs it with its settings and log in the folder and the log set to record every
 *           line it speaks, and brings the copy's window to the front
 *   focus   brings the copy's window to the front again (another program may have taken the front)
 *   log     the lines NVDA spoke while the copy's window was in front, as text, with personal paths and token-like strings
 *           blanked
 *   stop    quits NVDA, stops what else runs from that folder, puts the system's screen-reader flag back, and deletes the folder
 *
 * NVDA speaks whatever window is in front, on a PC other work shares. A small program in the folder notes which program is in
 * front, and `log` hands back only speech from while that was the copy; everything NVDA wrote is deleted by `stop`.
 *
 * Every function resolves a result object (`status` is ready, refused, failed, log, focused, stopped or none) rather than
 * throwing for what is expected. `deps` is only ever different in tests: the download, the process list, the installer, the
 * system flag and the window handling are the parts that need a real PC.
 */

const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * The one build this fetches. The hash was computed from the file downloaded from NV Access and matches the SHA-256 their
 * release post for 2025.3.3 publishes. Changing the version means changing all three values together.
 *
 * Why not a newer one: on 26 November 2026 NVDA 2026.2 and 2026.3.1 did not start on the PC (Windows 11 build 26100). Windows
 * ships its own liblouis.dll (version 3.19.0, for Narrator) in System32, NVDA's process loaded that one instead of the 3.39.0
 * beside it, and NVDA stopped at "function 'lou_freeTableFile' not found". 2025.3.3 starts there. When changing the pin, try
 * `sr-start` on the PC again before trusting a newer release.
 */
const PIN = Object.freeze({
  version: '2025.3.3',
  url: 'https://download.nvaccess.org/releases/2025.3.3/nvda_2025.3.3.exe',
  sha256: '15b5e9864032565e7f895e4d80d767f180db0ec264e892240e675c426cfca921',
  bytes: 51_064_264,
});

const FOLDER = 'nvda';
const RECORD = 'screen-reader.json';
const LOG = 'nvda.log';
const FOREGROUND_LOG = 'foreground.log';
const FOREGROUND_SCRIPT = 'foreground.ps1';
/** What each file of the folder holds that came from other windows' speech: the first to go on a stop. */
const SPEECH_FILES = [LOG, FOREGROUND_LOG, 'run.out', 'foreground.out', 'quit.log', 'portable.log'];
const INSTALL_LIMIT_MS = 3 * 60_000;
const READY_LIMIT_MS = 60_000;
const QUIT_LIMIT_MS = 20_000;
const STOP_LIMIT_MS = 15_000;
/** Other programs keep NVDA's helper files open for a while after it quits (see `holders`), so deleting is tried this long. */
const DELETE_LIMIT_MS = 60_000;
const DOWNLOAD_LIMIT_MS = 5 * 60_000;
/** Speech follows the event that caused it by a little: a line counts only if the copy was in front both then and this long before. */
const SPEECH_LAG_MS = 250;
/**
 * Written to NVDA's own settings file: no update checks, no usage statistics, no reading of whole pages when they load (it
 * would read pages of other programs), and eSpeak, which is part of the portable copy.
 */
const CONFIG = [
  '[update]', '  autoCheck = False', '  startupNotification = False', '  askedAllowUsageStats = True', '  allowUsageStats = False',
  '[virtualBuffers]', '  autoSayAllOnPageLoad = False',
  '[speech]', '  synth = espeak', '',
].join('\n');

/** Runs beside NVDA: one line, time and process id, each time the program in front changes. Ends when its folder goes. */
const FOREGROUND_PROGRAM = [
  'param([string]$Folder)',
  'Add-Type -Namespace Aio -Name Fg -MemberDefinition \'[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);\'',
  '$out = Join-Path $Folder "foreground.log"',
  '$last = -1',
  'while (Test-Path -LiteralPath $Folder) {',
  '  $owner = [uint32]0',
  '  [void][Aio.Fg]::GetWindowThreadProcessId([Aio.Fg]::GetForegroundWindow(), [ref]$owner)',
  '  if ($owner -ne $last) { Add-Content -LiteralPath $out -Value ((Get-Date).ToString("HH:mm:ss.fff") + " " + $owner); $last = $owner }',
  '  Start-Sleep -Milliseconds 100',
  '}',
  '',
].join('\n');

class Refused extends Error {}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const lower = value => (process.platform === 'win32' ? value.toLowerCase() : value);

/** True when `file` lies inside `folder` (never `folder` itself), by name and without regard to case on Windows. */
function isInside(file, folder) {
  return typeof file === 'string' && file !== '' && lower(path.resolve(file)).startsWith(lower(folder) + path.sep);
}

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The recorder above exactly as `start` launches it (`powershell.exe <RECORDER_SWITCHES> -File <run>\foreground.ps1 <run>`,
 * each path quoted only when it has a space), for a run folder of `root`. Any other PowerShell, including one whose command
 * merely names a path in the folder, is somebody else's and is never stopped.
 */
const RECORDER_SWITCHES = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden'];
function recorderPattern(root) {
  const run = `${escapeRegExp(path.join(root, 'r'))}[0-9a-z]{10}`;
  // Groups: 1 the program's quote, 2 the script's quote, 3 the run folder (which the last argument must repeat), 4 its quote.
  return new RegExp(`^("?)(?:[^"]*[\\\\/])?powershell\\.exe\\1 ${RECORDER_SWITCHES.join(' ')} -File ("?)(${run})${escapeRegExp(path.sep + FOREGROUND_SCRIPT)}\\2 ("?)\\3\\4\\s*$`, 'i');
}

/** A process of this folder's: a program that runs from it, or the recorder above, whose program is System32's PowerShell. */
function isOwnProcess(row, folder) {
  return isInside(row.exe, folder)
    || (/^powershell\.exe$/i.test(row.name) && typeof row.commandLine === 'string' && recorderPattern(folder).test(row.commandLine));
}

/** The NVDA program itself, not its helpers. A second one makes a running one quit. */
const isMainNvda = row => /^nvda(_noUIAccess|_uiAccess)?\.exe$/i.test(row.name);

/**
 * The folder this works in: `<copy>\nvda`, and only for a copy folder that is `<user profile>\.aio-devapps\apps\<port>`
 * exactly as remote-run.sh makes it, with no link anywhere in its path. A folder that is anything else is refused, so a
 * mistaken argument can never point the deletion at something that is not a copy's own.
 */
function ownedFolder(copy, home = os.homedir()) {
  if (typeof copy !== 'string' || !path.isAbsolute(copy)) throw new Refused('the copy folder must be an absolute path');
  const resolved = path.resolve(copy);
  const port = Number(path.basename(resolved));
  const apps = path.dirname(resolved);
  // The apps folder must be this Windows account's own (as live-test-copy.js's isOwnedProfilePath does for the data folder):
  // a folder of the right shape anywhere else is somebody else's.
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || typeof home !== 'string' || !path.isAbsolute(home)
    || lower(apps) !== lower(path.resolve(home, '.aio-devapps', 'apps'))) {
    throw new Refused('that is not a live-test copy folder (<user profile>\\.aio-devapps\\apps\\<port>), so nothing was touched');
  }
  let actual;
  try {
    actual = fs.realpathSync(resolved);
  } catch {
    throw new Refused('the copy folder does not exist');
  }
  if (lower(actual) !== lower(resolved)) throw new Refused('the copy folder is reached through a link, so nothing was touched');
  const folder = path.join(resolved, FOLDER);
  let info = null;
  try {
    info = fs.lstatSync(folder);
  } catch {
    /* none yet */
  }
  if (info && (info.isSymbolicLink() || !info.isDirectory())) throw new Refused('the copy\'s nvda folder is not a plain folder, so nothing was touched');
  return folder;
}

// ---- What needs a real PC -----------------------------------------------------------------------------------------

function powershell(script) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
}

/** A string as a PowerShell single-quoted literal. */
const quoted = value => `'${String(value).replace(/'/g, '\'\'')}'`;

function listProcesses() {
  const out = powershell('@(Get-CimInstance Win32_Process | Select-Object ProcessId, Name, ExecutablePath, CommandLine) | ConvertTo-Json -Compress').trim();
  const rows = out ? [].concat(JSON.parse(out)) : [];
  return rows.map(row => ({ pid: row.ProcessId, name: row.Name ?? '', exe: row.ExecutablePath ?? '', commandLine: row.CommandLine ?? '' }));
}

function killTree(pid) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 20_000 });
  } catch {
    /* it may have exited meanwhile; the process list says whether anything is left */
  }
}

const FLAG_TYPE = 'Add-Type -Namespace Aio -Name Sr -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint a, uint b, ref int c, uint d); '
  + '[DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint a, uint b, IntPtr c, uint d);\';';

/** The system's "a screen reader is running" flag, which Chromium reads to switch its accessibility on. */
function getScreenReaderFlag() {
  return powershell(`${FLAG_TYPE} $v = 0; [void][Aio.Sr]::SystemParametersInfo(0x46, 0, [ref]$v, 0); $v`).trim() === '1';
}

function setScreenReaderFlag(on) {
  powershell(`${FLAG_TYPE} [void][Aio.Sr]::SystemParametersInfo(0x47, ${on ? 1 : 0}, [IntPtr]::Zero, 2)`);
}

/**
 * Brings the window of process `pid` to the front; whether that process then owns the window in front. Windows keeps a
 * program that is not in front from taking the front, so it is tried the plain way, then by joining the input of the window
 * that has it, and last by the Alt key press that lifts the restriction.
 */
function activate(pid) {
  const id = Number(pid);
  const answer = powershell('Add-Type -Namespace Aio -Name Win -MemberDefinition \'[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); '
    + '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); '
    + '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h); '
    + '[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool f); [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId(); '
    + '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);\'; '
    + '$front = { $o = [uint32]0; [void][Aio.Win]::GetWindowThreadProcessId([Aio.Win]::GetForegroundWindow(), [ref]$o); $o }; '
    + `$h = (Get-Process -Id ${id} -ErrorAction Stop).MainWindowHandle; if ($h -eq [IntPtr]::Zero) { 0; exit }; `
    + 'if ([Aio.Win]::IsIconic($h)) { [void][Aio.Win]::ShowWindow($h, 9) }; '
    + `[void][Aio.Win]::SetForegroundWindow($h); Start-Sleep -Milliseconds 250; if ((& $front) -eq ${id}) { 1; exit }; `
    + '$owner = [uint32]0; $theirs = [Aio.Win]::GetWindowThreadProcessId([Aio.Win]::GetForegroundWindow(), [ref]$owner); $mine = [Aio.Win]::GetCurrentThreadId(); '
    + '[void][Aio.Win]::AttachThreadInput($mine, $theirs, $true); [void][Aio.Win]::BringWindowToTop($h); [void][Aio.Win]::SetForegroundWindow($h); [void][Aio.Win]::AttachThreadInput($mine, $theirs, $false); '
    + `Start-Sleep -Milliseconds 250; if ((& $front) -eq ${id}) { 1; exit }; `
    + '[Aio.Win]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [Aio.Win]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero); [void][Aio.Win]::SetForegroundWindow($h); Start-Sleep -Milliseconds 250; '
    + `if ((& $front) -eq ${id}) { 1 } else { 0 }`);
  return answer.trim() === '1';
}

/**
 * The programs that still have a file of `folder` loaded, `[{ name, pid }]`. NVDA's accessibility helper files get loaded
 * into the programs it watches, and a program keeps them until it exits, whether or not NVDA is still running.
 */
function holders(folder) {
  const out = powershell(`$mark = ${quoted(folder + path.sep)}; Get-Process | ForEach-Object { $p = $_; try { foreach ($m in $p.Modules) { if ($m.FileName.StartsWith($mark, [StringComparison]::OrdinalIgnoreCase)) { '{0}|{1}' -f $p.Name, $p.Id; break } } } catch { } }`);
  return out.split(/\r?\n/).map(line => /^(.+)\|(\d+)$/.exec(line.trim())).filter(Boolean).map(match => ({ name: match[1], pid: Number(match[2]) }));
}

/** Resolves with the whole file once it has arrived, never more than `maxBytes` of it. */
async function download(url, maxBytes) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_LIMIT_MS) });
  const final = new URL(response.url || url);
  if (final.protocol !== 'https:' || final.hostname !== new URL(url).hostname) throw new Error(`the download was sent to ${final.hostname}`);
  if (!response.ok || !response.body) throw new Error(`the download answered ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('the download is larger than expected');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** Runs a program to its end, its output going to `log`. Resolves with its exit code, or null when it overran. */
function runToEnd(file, args, { cwd, env, log, limitMs }) {
  return new Promise((resolve) => {
    const out = fs.openSync(log, 'a');
    const child = spawn(file, args, { cwd, env, stdio: ['ignore', out, out], windowsHide: true });
    let overran = false;
    const timer = setTimeout(() => { overran = true; killTree(child.pid); }, limitMs);
    child.on('error', () => { clearTimeout(timer); fs.closeSync(out); resolve(1); });
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.closeSync(out);
      resolve(overran ? null : code);
    });
  });
}

/**
 * Opens a program apart from this command. Resolves with its process id. A console program (PowerShell) is given a hidden
 * console of its own: detached from every console it does not start.
 */
function launch(file, args, { cwd, env, out, console = false }) {
  const fd = fs.openSync(out, 'a');
  const child = spawn(file, args, { cwd, env, detached: !console, stdio: ['ignore', fd, fd], windowsHide: true });
  child.unref();
  fs.closeSync(fd);
  return child.pid;
}

function isRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function defaultDeps(copy) {
  return {
    pin: PIN, readyLimitMs: READY_LIMIT_MS, stopLimitMs: STOP_LIMIT_MS, installLimitMs: INSTALL_LIMIT_MS, quitLimitMs: QUIT_LIMIT_MS,
    deleteLimitMs: DELETE_LIMIT_MS,
    download, runToEnd, launch, listProcesses, killTree, isRunning, sleep, getScreenReaderFlag, setScreenReaderFlag, activate, holders,
    readRuntime: () => require(path.join(copy, 'repo', 'scripts', 'remote-checks', 'live-test-copy.js')).readRuntime(copy),
    readCopyRecord: () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(copy, 'windows-copy.json'), 'utf8'));
      } catch {
        return null;
      }
    },
  };
}

// ---- Reading the logs ---------------------------------------------------------------------------------------------

const HEADER = /^[A-Z]+ - [\w.]+ \((\d\d:\d\d:\d\d(?:\.\d+)?)\) - .* \(\d+\):$/;
const COMMAND = /\b[A-Za-z]*Command\s*\([^)]*\)/g;
const PYTHON_STRING = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;

/** One Python string literal's text, with the escapes NVDA's log can contain turned back into characters. */
function unescapeText(text) {
  // One pass, so the backslash of an escaped backslash is never read as the start of another escape (`C:\\new`).
  return text.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[nrt'"\\])/g, (_, code) => {
    if (code.length > 1) return String.fromCharCode(parseInt(code.slice(1), 16));
    return { n: ' ', r: ' ', t: ' ' }[code] ?? code;
  });
}

/** `HH:MM:SS.mmm` as milliseconds into the day. */
function clockMs(time) {
  const [hours, minutes, seconds] = time.split(':');
  return ((Number(hours) * 60 + Number(minutes)) * 60 + parseFloat(seconds)) * 1000;
}

/**
 * What NVDA spoke, from its log: `[{ time, text }]`. NVDA logs each utterance at its input/output level as a header line
 * and then `Speaking [<commands and strings>]`; the strings are what a person hears, the commands (language, pauses,
 * beeps) are dropped.
 */
function speechEntries(logText) {
  const lines = String(logText).split(/\r?\n/);
  const entries = [];
  for (let at = 0; at < lines.length; at += 1) {
    const header = HEADER.exec(lines[at]);
    if (!header) continue;
    let body = '';
    for (at += 1; at < lines.length && !HEADER.test(lines[at]); at += 1) body += `${lines[at]}\n`;
    at -= 1;
    if (!/^Speaking \[/.test(body)) continue;
    const spoken = [];
    for (const match of body.replace(COMMAND, '').matchAll(PYTHON_STRING)) spoken.push(unescapeText(match[1] ?? match[2]));
    const text = spoken.join(' ').replace(/\uFFFC/g, ' ').replace(/\s+/g, ' ').trim();
    if (text) entries.push({ time: header[1], text });
  }
  return entries;
}

/** The program-in-front file as `[{ at, pid }]` in time order. */
function foregroundChanges(text) {
  const changes = [];
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^(\d\d:\d\d:\d\d\.\d+) (\d+)$/.exec(line.trim());
    if (match) changes.push({ at: clockMs(match[1]), pid: Number(match[2]) });
  }
  return changes;
}

/** Which program was in front at `ms`: the last change at or before it, or null before any was seen. */
function frontAt(changes, ms) {
  let pid = null;
  for (const change of changes) {
    if (change.at > ms) break;
    pid = change.pid;
  }
  return pid;
}

/**
 * Splits the speech by what was in front: `{ kept, withheld }`. A line is kept only when one of `pids` was in front both at
 * its time and a little before it, so speech about the program that was in front a moment earlier is withheld too.
 */
function speechFromWindow(entries, changes, pids) {
  const kept = [];
  let withheld = 0;
  for (const entry of entries) {
    const at = clockMs(entry.time);
    if (pids.includes(frontAt(changes, at)) && pids.includes(frontAt(changes, at - SPEECH_LAG_MS))) kept.push(entry);
    else withheld += 1;
  }
  return { kept, withheld };
}

/** Blanks what should not travel in a retained log: a user's profile name, an email address, a long token-like string. */
function redact(text) {
  return text
    .replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\s]+/gi, 'C:\\Users\\<user>')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/\b[A-Za-z0-9+/_=-]{40,}\b/g, '<redacted>');
}

// ---- The actions --------------------------------------------------------------------------------------------------

/** The record a start leaves in its run folder; null when there is none. */
function readRecord(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, RECORD), 'utf8'));
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function ownProcesses(deps, folder) {
  return deps.listProcesses().filter(row => isOwnProcess(row, folder));
}

/** The run folders under `<copy>\nvda`, oldest first (their names sort by the time they were made). */
function runFolders(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => path.join(root, entry.name)).sort();
  } catch {
    return [];
  }
}

/** Everything NVDA and its installer make while running goes beside it, not into the user's own temp folder. */
const privateEnv = folder => ({ ...process.env, TEMP: path.join(folder, 'tmp'), TMP: path.join(folder, 'tmp') });

/**
 * Asks NVDA to quit, so it takes its helper out of the programs it watches, as it does on any normal exit. `-q` quits the
 * NVDA that is running, whoever's, so it is only asked when the only NVDA running is this folder's.
 */
async function quitNvda(root, deps) {
  const rows = deps.listProcesses();
  const mine = rows.filter(row => isMainNvda(row) && isOwnProcess(row, root));
  if (!mine.length || rows.some(row => isMainNvda(row) && !isOwnProcess(row, root))) return;
  const run = path.dirname(path.dirname(mine[0].exe));
  await deps.runToEnd(mine[0].exe, ['-q', '-c', path.join(run, 'config')], {
    cwd: path.dirname(mine[0].exe), env: privateEnv(run), log: path.join(run, 'quit.log'), limitMs: deps.quitLimitMs,
  });
  for (const until = Date.now() + deps.quitLimitMs; ownProcesses(deps, root).some(isMainNvda) && Date.now() < until;) await deps.sleep(300);
}

/**
 * Quits NVDA and stops what else runs from `root` (`<copy>\nvda`), undoes the flag if this changed it, deletes the folder.
 * A program that has NVDA's helper files loaded keeps them from being deleted until it exits: `heldBy` names those, and
 * `leftUntilCopyStops` says they are all the copy's own, which go when the copy stops.
 */
async function takeDown(root, deps, livePids = []) {
  // What runs from the folder holds its files open, so no folder means nothing of it is running.
  if (!fs.existsSync(root)) return { processGone: true, folderGone: true, flagRestored: null };
  const records = runFolders(root).map(readRecord).filter(Boolean);
  await quitNvda(root, deps);
  for (const row of ownProcesses(deps, root)) deps.killTree(row.pid);
  for (const until = Date.now() + deps.stopLimitMs; ownProcesses(deps, root).length && Date.now() < until;) await deps.sleep(300);
  const processGone = ownProcesses(deps, root).length === 0;
  let flagRestored = null;
  // A killed NVDA cannot clear the flag it set. Only a flag a start found off is put back.
  if (records.some(record => record.flagWasOn === false)) {
    try {
      if (deps.getScreenReaderFlag()) deps.setScreenReaderFlag(false);
      flagRestored = !deps.getScreenReaderFlag();
    } catch {
      flagRestored = false;
    }
  }
  // The copy's own programs: as a start recorded them, and as the copy reports them now (a partly deleted record is gone).
  const copyPids = [...records.flatMap(record => record.copyPids ?? []), ...livePids];
  let heldBy = [];
  if (processGone) {
    // What was heard from other windows goes first, whatever happens to the rest.
    for (const run of runFolders(root)) for (const name of SPEECH_FILES) fs.rmSync(path.join(run, name), { force: true });
    for (const until = Date.now() + deps.deleteLimitMs; ;) {
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {
        /* a file another program still holds; tried again below */
      }
      if (!fs.existsSync(root)) break;
      try {
        heldBy = deps.holders(root);
      } catch {
        heldBy = [];
      }
      // Only the copy's own window holding files: nothing else will let go before it does, so there is no point in waiting.
      if (Date.now() >= until || (heldBy.length && heldBy.every(held => copyPids.includes(held.pid)))) break;
      await deps.sleep(1000);
    }
    if (!fs.existsSync(root)) heldBy = [];
  }
  return {
    processGone, folderGone: !fs.existsSync(root), flagRestored,
    ...(heldBy.length ? { heldBy: heldBy.map(held => `${held.name} (${held.pid})`), leftUntilCopyStops: heldBy.every(held => copyPids.includes(held.pid)) } : {}),
  };
}

function guarded(action) {
  return async (copy, ...rest) => {
    try {
      return await action(copy, ...rest);
    } catch (err) {
      if (err instanceof Refused) return { status: 'refused', reason: err.message };
      throw err;
    }
  };
}

/** The live, owned copy this works for: its folder, and the runtime Harness reported. Anything else is refused. */
function requireLiveCopy(copy, deps) {
  const folder = ownedFolder(copy);
  let runtime;
  // The copy must be running, and be the one Harness itself reported as the owned live-test copy: a leftover folder is not.
  try {
    runtime = deps.readRuntime(copy);
  } catch (err) {
    throw new Refused(`the copy has not reported itself ready as the owned live-test copy (${err.message})`);
  }
  const record = deps.readCopyRecord(copy);
  if (!record || !deps.isRunning(record.electron)) throw new Refused('the copy is not running, so there is nothing to listen to');
  return { folder, pids: [...new Set([runtime?.pid, record.electron].filter(Number.isInteger))] };
}

async function startAction(copy, deps = defaultDeps(copy)) {
  const { folder: root, pids } = requireLiveCopy(copy, deps);
  // A second NVDA makes a running one quit. One that is not this copy's is somebody's, and is left alone.
  if (deps.listProcesses().some(row => isMainNvda(row) && !isOwnProcess(row, root))) {
    throw new Refused('an NVDA is already running on this computer and was left alone: starting another would make it quit');
  }

  const earlier = await takeDown(root, deps, pids);
  // Helper files the copy's own window still has loaded stay where they are; this start works beside them.
  if (!earlier.processGone || (!earlier.folderGone && !earlier.leftUntilCopyStops)) throw new Refused('an earlier screen reader of this copy could not be removed first');
  const fail = async (reason) => ({ status: 'failed', reason, ...(await takeDown(root, deps, pids)) });
  try {
    return await bringUp(root, pids, deps, fail);
  } catch (err) {
    // Anything else that goes wrong once the run folder exists (the recorder or NVDA cannot be launched, a file cannot be
    // written) removes everything it made too.
    return fail(`the start stopped unexpectedly (${err instanceof Error ? err.message : String(err)})`);
  }
}

/** Fetches, unpacks and runs NVDA in a new run folder under `root`; every expected failure returns through `fail`. */
async function bringUp(root, pids, deps, fail) {
  const pin = deps.pin;
  const flagWasOn = deps.getScreenReaderFlag();
  const folder = path.join(root, `r${Date.now().toString(36).padStart(10, '0')}`);
  fs.mkdirSync(folder, { recursive: true });
  const dirs = Object.fromEntries(['download', 'portable', 'config', 'tmp', 'work'].map(name => [name, path.join(folder, name)]));
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir);
  const remember = extra => fs.writeFileSync(path.join(folder, RECORD), JSON.stringify({
    version: pin.version, sha256: pin.sha256, flagWasOn, copyPids: pids, startedAt: new Date().toISOString(), ...extra,
  }));
  remember({});
  const env = privateEnv(folder);

  let body;
  try {
    body = await deps.download(pin.url, pin.bytes);
  } catch (err) {
    return fail(`the NVDA download failed (${err.message})`);
  }
  const actual = crypto.createHash('sha256').update(body).digest('hex');
  if (actual !== pin.sha256) return fail(`the downloaded file's SHA-256 is ${actual}, not the pinned ${pin.sha256}; it was deleted unrun`);
  const installer = path.join(dirs.download, 'nvda-installer.exe');
  fs.writeFileSync(installer, body);

  const code = await deps.runToEnd(installer, ['--create-portable-silent', `--portable-path=${dirs.portable}`], {
    cwd: dirs.work, env, log: path.join(folder, 'portable.log'), limitMs: deps.installLimitMs,
  });
  const exe = path.join(dirs.portable, 'nvda.exe');
  if (code !== 0 || !fs.existsSync(exe)) {
    const why = code === null ? 'took over 3 minutes' : `failed (exit ${code})`;
    return fail(`making the portable copy ${why}${/lou_freeTableFile/.test(readText(path.join(dirs.tmp, 'nvda.log'))) ? ' (NVDA stopped on the liblouis.dll Windows keeps in System32: pin an NVDA that starts)' : ''}`);
  }
  fs.rmSync(dirs.download, { recursive: true, force: true });
  fs.writeFileSync(path.join(dirs.config, 'nvda.ini'), CONFIG);

  // The copy's window goes to the front before NVDA starts: NVDA puts its helper into the program it first finds in front, and
  // a program that got it keeps NVDA's files open after NVDA has quit (see `takeDown`).
  deps.activate(pids[0]);
  // Noting what is in front starts first, so nothing NVDA says goes unaccounted for.
  const script = path.join(folder, FOREGROUND_SCRIPT);
  fs.writeFileSync(script, FOREGROUND_PROGRAM);
  deps.launch('powershell.exe', [...RECORDER_SWITCHES, '-File', script, folder], { cwd: dirs.work, env, out: path.join(folder, 'foreground.out'), console: true });

  const log = path.join(folder, LOG);
  const pid = deps.launch(exe, ['--minimal', '--disable-addons', '-c', dirs.config, '-f', log, '-l', '12'], { cwd: dirs.portable, env, out: path.join(folder, 'run.out') });
  for (const until = Date.now() + deps.readyLimitMs; ;) {
    if (/NVDA initialized/.test(readText(log))) break;
    if (!deps.isRunning(pid)) return fail('NVDA exited while starting');
    if (Date.now() > until) return fail('NVDA did not report itself ready within a minute');
    await deps.sleep(500);
  }
  remember({ pid });
  const windowInFront = deps.activate(pids[0]);
  return { status: 'ready', version: pin.version, sha256: pin.sha256, pid, folder, log, windowInFront };
}

async function focusAction(copy, deps = defaultDeps(copy)) {
  const { pids } = requireLiveCopy(copy, deps);
  return { status: 'focused', windowInFront: deps.activate(pids[0]) };
}

async function logAction(copy, after = 0, deps = defaultDeps(copy)) {
  const root = ownedFolder(copy);
  // The latest start's run folder: an earlier one may still be there for files the copy's window has loaded.
  const run = runFolders(root).reverse().find(folder => readRecord(folder));
  if (!run) return { status: 'none', reason: 'no screen reader has been started for this copy' };
  const record = readRecord(run);
  const { kept, withheld } = speechFromWindow(
    speechEntries(readText(path.join(run, LOG))), foregroundChanges(readText(path.join(run, FOREGROUND_LOG))), record.copyPids ?? [],
  );
  const skip = Number.isInteger(after) && after > 0 ? after : 0;
  return {
    status: 'log', running: deps.isRunning(record.pid), total: kept.length, withheld, after: skip,
    lines: kept.slice(skip).map(entry => redact(`${entry.time} ${entry.text}`)),
  };
}

/** The process ids the copy's Harness has now, as it reports them; none when it is not running. */
function copyPidsOf(copy, deps) {
  const pids = [];
  try {
    pids.push(deps.readRuntime(copy)?.pid);
  } catch {
    /* not running, or not ready */
  }
  pids.push(deps.readCopyRecord(copy)?.electron);
  return pids.filter(Number.isInteger);
}

async function stopAction(copy, deps = defaultDeps(copy)) {
  const folder = ownedFolder(copy);
  const present = fs.existsSync(folder);
  const result = await takeDown(folder, deps, copyPidsOf(copy, deps));
  return { status: present ? 'stopped' : 'none', ...result };
}

module.exports = {
  PIN,
  foregroundChanges,
  isInside,
  ownedFolder,
  redact,
  speechEntries,
  speechFromWindow,
  start: guarded(startAction),
  focus: guarded(focusAction),
  log: guarded(logAction),
  stop: guarded(stopAction),
};
