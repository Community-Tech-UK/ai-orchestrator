import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { acquireSingleInstanceLock, isSingleInstanceLockHeld } from '../single-instance-lock';

interface CommandOutput {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

/**
 * A refusal whose text is written by this file and is safe to show: it never
 * carries the config's contents, a token or a raw library message.
 */
class UpdateRefusal extends Error {}

/** Offline transport migration. Never loads defaults, pairs, starts or registers a worker. */
export function runUpdateConnectionCommand(argv: string[], output: CommandOutput = {}): number {
  const stdout = output.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = output.stderr ?? ((text: string) => process.stderr.write(text));
  try {
    const options = parseArgs(argv);
    updateConnection(options.configPath, options.coordinatorUrl);
  } catch (error) {
    // Parser, JSON, filesystem and subprocess exceptions can include credentials,
    // so only a refusal this file wrote, or a bare error code, is ever printed.
    stderr(`Connection update refused: ${refusalReason(error)}\nUsage: update-connection --config <existing file> --coordinator <wss://address>\n`);
    return 1;
  }
  stdout('Connection settings updated. Saved fallback addresses were removed. Restart through the existing launcher and verify the encrypted connection before use.\n');
  return 0;
}

function refusalReason(error: unknown): string {
  if (error instanceof UpdateRefusal) return error.message;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)
    ? `unexpected file or system error (${code}).`
    : 'unexpected error; nothing was changed.';
}

function parseArgs(argv: string[]): { configPath: string; coordinatorUrl: string } {
  const options = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!['--config', '--coordinator'].includes(flag) || options.has(flag)
      || !value || value.startsWith('--')) throw new UpdateRefusal('the arguments are missing or not valid; give --config and --coordinator once each, with a value.');
    options.set(flag, value);
  }
  const configPath = options.get('--config');
  const address = options.get('--coordinator');
  if (!configPath || !address || !address.startsWith('wss://') || /[\s\\]/.test(address)) throw new UpdateRefusal('--config and --coordinator are both required, and the address must start with wss:// and contain no spaces or backslashes.');
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new UpdateRefusal('the coordinator address is not a valid URL.');
  }
  if (url.protocol !== 'wss:' || !url.hostname || url.username || url.password
    || url.search || url.hash || address.includes('?') || address.includes('#')) {
    throw new UpdateRefusal('the coordinator address must be a wss:// address with a host and no user name, password, query or fragment.');
  }
  return { configPath: path.resolve(configPath), coordinatorUrl: url.pathname === '/' ? `${url.protocol}//${url.host}` : url.toString() };
}

function updateConnection(configPath: string, coordinatorUrl: string): void {
  const stat = readableStat(configPath);
  if (!stat.isFile() || stat.nlink !== 1) {
    throw new UpdateRefusal('the config path is not a plain file with a single link (a symlink, folder or hard-linked file is refused).');
  }
  const original = fs.readFileSync(configPath, 'utf8');
  let config: unknown;
  try {
    config = JSON.parse(original.replace(/^\uFEFF/, ''));
  } catch {
    throw new UpdateRefusal('the config file is not valid JSON.');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new UpdateRefusal('the config file is not a JSON object.');
  }
  const saved = config as Record<string, unknown>;
  const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
  if (['host', 'port', 'requireTls'].some((key) => Object.hasOwn(saved, key))) {
    throw new UpdateRefusal('the config still has legacy host, port or requireTls settings; migrate them before using this command.');
  }
  if (!nonempty(saved['nodeId']) || !nonempty(saved['coordinatorUrl'])
    || (!nonempty(saved['nodeToken']) && !nonempty(saved['authToken']))
    || (saved['namespace'] !== undefined && !nonempty(saved['namespace']))) {
    throw new UpdateRefusal('the config is not a paired worker config (it needs a node id, a coordinator address, a token and, if present, a non-empty namespace).');
  }
  let previous: URL;
  try {
    previous = new URL(saved['coordinatorUrl']);
  } catch {
    throw new UpdateRefusal('the config\'s existing coordinator address is not a valid URL.');
  }
  if (!['ws:', 'wss:'].includes(previous.protocol)) {
    throw new UpdateRefusal('the config\'s existing coordinator address is not a ws:// or wss:// address.');
  }
  const key = `${saved['namespace'] ?? 'default'}:${saved['nodeId']}`;
  const stillRunning = 'a worker with this node id is still running; stop it and its launcher first.';
  // The liveness check also refuses a lock held by this process (useful to callers).
  if (isSingleInstanceLockHeld({ key })) throw new UpdateRefusal(stillRunning);
  const lock = acquireSingleInstanceLock({ key });
  if (!lock) throw new UpdateRefusal(stillRunning);
  try {
    const current = readableStat(configPath);
    if (!current.isFile() || current.nlink !== 1 || current.ino !== stat.ino || current.dev !== stat.dev
      || fs.readFileSync(configPath, 'utf8') !== original) {
      throw new UpdateRefusal('the config file changed while the update was running; nothing was written.');
    }
    saved['coordinatorUrl'] = coordinatorUrl;
    delete saved['coordinatorUrls'];
    delete saved['advertisedCoordinatorUrls'];
    replaceConfig(configPath, JSON.stringify(saved, null, 2) + '\n', stat);
  } finally {
    lock.release();
  }
}

const HELPER_FAILURE_PREFIX = 'AIO_UPDATE_FAILED ';

/** The helper's own failure line, with file paths removed; never file contents. */
function windowsHelperReason(error: unknown, paths: string[]): string {
  const { code, stderr } = error as { code?: unknown; stderr?: unknown };
  if (code === 'ETIMEDOUT') return 'the Windows replace step did not finish within 15 seconds and was stopped; nothing was written.';
  const line = String(stderr ?? '').split(/\r?\n/).find((text) => text.startsWith(HELPER_FAILURE_PREFIX));
  if (!line) return 'the Windows replace step failed without a reason; nothing was written.';
  let detail = line.slice(HELPER_FAILURE_PREFIX.length);
  for (const filePath of paths) detail = detail.split(filePath).join('<config folder>');
  // eslint-disable-next-line no-control-regex
  detail = detail.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300);
  return `the Windows replace step failed (${detail}); nothing was written.`;
}

function readableStat(configPath: string): fs.Stats {
  try {
    return fs.lstatSync(configPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new UpdateRefusal(`the config file could not be found or read${typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? ` (${code})` : ''}.`);
  }
}

function replaceConfig(configPath: string, content: string, stat: fs.Stats): void {
  const temporaryPath = `${configPath}.${randomUUID()}.tmp`;
  if (process.platform === 'win32') {
    // FileStream applies the existing ACL at creation, before any secret bytes
    // are written. File.Replace retains the destination ACL and attributes.
    // Paths travel as environment values, content on stdin, never shell text.
    // The backup argument must be [NullString]::Value: Windows PowerShell 5.1
    // turns a plain $null into "" for a .NET string parameter, and Replace then
    // fails with "The path is not of a legal form" (2 Dec 2026).
    // On failure the helper prints one line naming the step and the .NET error
    // type, HResult and message (no file contents); the caller shows it.
    const script = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
$stream = $null
$created = $false
$step = 'read the existing access rules'
$failure = $null
try {
  $acl = [System.IO.File]::GetAccessControl($env:AIO_CONNECTION_CONFIG)
  $step = 'create the temporary file'
  $stream = [System.IO.FileStream]::new($env:AIO_CONNECTION_TEMP, [System.IO.FileMode]::CreateNew, [System.Security.AccessControl.FileSystemRights]::Write, [System.IO.FileShare]::None, 4096, [System.IO.FileOptions]::WriteThrough, $acl)
  $created = $true
  $step = 'write the temporary file'
  $bytes = [System.Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd())
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Flush($true)
  $stream.Dispose()
  $stream = $null
  $step = 'replace the config file'
  [System.IO.File]::Replace($env:AIO_CONNECTION_TEMP, $env:AIO_CONNECTION_CONFIG, [NullString]::Value)
} catch {
  $failure = '${HELPER_FAILURE_PREFIX}step=' + $step + '; type=' + $_.Exception.GetType().FullName + '; hresult=' + ('0x{0:X8}' -f $_.Exception.HResult) + '; message=' + $_.Exception.Message
} finally {
  if ($null -ne $stream) { $stream.Dispose() }
  if ($created -and [System.IO.File]::Exists($env:AIO_CONNECTION_TEMP)) { [System.IO.File]::Delete($env:AIO_CONNECTION_TEMP) }
}
if ($null -ne $failure) {
  [Console]::Error.WriteLine($failure)
  exit 1
}`;
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        input: content, encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 15_000, killSignal: 'SIGKILL',
        env: { ...process.env, AIO_CONNECTION_CONFIG: configPath, AIO_CONNECTION_TEMP: temporaryPath },
      });
    } catch (error) {
      throw new UpdateRefusal(windowsHelperReason(error, [temporaryPath, configPath]));
    } finally {
      // A terminated helper cannot run its PowerShell finally block. Its temp
      // file already has the original ACL; remove it before releasing the lock.
      fs.rmSync(temporaryPath, { force: true });
    }
    return;
  }
  assertNoExtendedAcl(configPath, 'config file');
  assertNoExtendedAcl(path.dirname(configPath), 'config folder');
  const fd = fs.openSync(temporaryPath, 'wx', 0o600);
  try {
    // Inspect the new inode too, before writing bytes, including inherited ACLs.
    assertNoExtendedAcl(temporaryPath, 'new temporary file');
    fs.fchownSync(fd, stat.uid, stat.gid);
    fs.fchmodSync(fd, stat.mode & 0o777);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    fs.unlinkSync(temporaryPath);
    throw error;
  }
  fs.closeSync(fd);
  try {
    fs.renameSync(temporaryPath, configPath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
}

/** Mode bits alone cannot preserve an extended access policy on a new inode. */
function assertNoExtendedAcl(filePath: string, what: string): void {
  const cannotPreserve = new UpdateRefusal(`the ${what} has extra access rules (an ACL) that a replacement file cannot keep; nothing was written.`);
  const options = { encoding: 'utf8' as const, timeout: 5_000, killSignal: 'SIGKILL' as const, env: { ...process.env, LC_ALL: 'C' } };
  if (process.platform === 'darwin') {
    const listing = execFileSync('/bin/ls', ['-lde', filePath], options);
    if (!/^[-d][rwxStTs-]{9}[@ ]/.test(listing) || /^\s*\d+: /m.test(listing)) throw cannotPreserve;
    return;
  }
  if (process.platform === 'linux') {
    // Missing getfacl or an unrecognised response must refuse the update, rather
    // than assume this filesystem has no access rules beyond its mode bits.
    let acl: string;
    try {
      acl = execFileSync('getfacl', ['-cp', '--', filePath], options);
    } catch {
      throw new UpdateRefusal(`the access rules of the ${what} could not be checked (is getfacl installed?); nothing was written.`);
    }
    const entries = acl.trim().split('\n');
    if (entries.length !== 3 || !['user', 'group', 'other'].every((name, index) =>
      new RegExp(`^${name}::[r-][w-][x-]$`).test(entries[index]))) {
      throw cannotPreserve;
    }
    return;
  }
  throw new UpdateRefusal('this system cannot check the config file\'s access rules, so it is refused.');
}
