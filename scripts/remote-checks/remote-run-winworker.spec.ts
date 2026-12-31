import { spawn, spawnSync } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import type { AddressInfo } from 'node:net';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { REAL_POWERSHELL, realPowerShell } from './real-powershell.testing';

/**
 * The far script's disposable Windows worker commands (devapp-worker-start, -hold, -resume), run for real with a stand-in
 * for powershell.exe: it records what the Windows side was asked and was given, and answers the way the real script's
 * actions do. What the real PowerShell then does is checked on the PC, not here.
 */
const SCRIPT = resolve(__dirname, 'remote-run.sh');
const { decideRoute, machinesFor, readConfig } = createRequire(__filename)('./route.js') as {
  readConfig: (env: Record<string, string>) => unknown;
  decideRoute: (input: { args: string[]; env: Record<string, string>; root: string; config: unknown; platform: string }) => { kind: string; reason?: string };
  machinesFor: (config: unknown, work: 'testRuns' | 'checks') => unknown[];
};
const dirs: string[] = [];
afterAll(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

const NODE_ID = '11111111-2222-4333-8444-555555555555';
/** The id dev-app.js makes for each worker-start; it goes after the coordinator port. */
const WORKER_START_ID = 'abcdef0123456789'.repeat(2);
const FAKE_POWERSHELL = `#!/usr/bin/env bash
# Stands in for Windows PowerShell: the temp folder question, then one action of the worker script.
case "$*" in *GetTempPath*) printf 'C:\\\\Temp\\\\\\r\\n'; exit 0 ;; esac
action=""
bundle=""
extension=""
extension_hash=""
file=""
while [ $# -gt 0 ]; do
  [ "$1" = -Action ] && action="$2"; [ "$1" = -Bundle ] && bundle="$2"; [ "$1" = -Extension ] && extension="$2"; [ "$1" = -ExtensionHash ] && extension_hash="$2"; [ "$1" = -File ] && file="$2"; shift
done
# Like the real PowerShell, it runs nothing when the script file it was given is not there.
if [ -n "$file" ] && [ ! -f "$AIO_WINDOWS_MOUNT/c/Temp/\${file##*\\\\}" ]; then echo "The argument '$file' to the -File parameter does not exist."; exit 1; fi
{
  printf 'action=%s\\n' "$action"
  # The Windows path of the worker program, and what is in the file it names (the temp folder C:\\Temp\\ is $AIO_WINDOWS_MOUNT/c/Temp here).
  printf 'bundle=%s\\n' "$bundle"
  if [ -n "$bundle" ]; then printf 'bundle-text=%s\\n' "$(gzip -dc "$AIO_WINDOWS_MOUNT/c/Temp/\${bundle##*\\\\}" 2>&1 | tr '\\n' ' ')"; fi
  # The unpacked browser extension folder (its files and what manifest.json holds) and the hash given with it.
  printf 'extension=%s\\n' "$extension"
  if [ -n "$extension" ]; then
    printf 'extension-files=%s\\n' "$(cd "$AIO_WINDOWS_MOUNT/c/Temp/\${extension##*\\\\}" && find . -type f | LC_ALL=C sort | tr '\\n' ' ')"
    printf 'extension-manifest=%s\\n' "$(cat "$AIO_WINDOWS_MOUNT/c/Temp/\${extension##*\\\\}/manifest.json")"
  fi
  printf 'extension-hash=%s\\n' "$extension_hash"
  printf 'stand-in=%s\\n' "$AIO_WORKER_CLAUDE_STAND_IN"
  printf 'checkout-program=%s\\n' "$AIO_WORKER_CHECKOUT_PROGRAM"
  printf 'seconds=%s\\n' "$AIO_WORKER_CLAUDE_STAND_IN_SECONDS"
  printf 'wslenv=%s\\n' "$WSLENV"
  printf 'tls-ca=%s\\n' "$AIO_WORKER_TLS_CA"
  printf 'test-browser=%s\\n' "$AIO_WORKER_TEST_BROWSER"
  printf 'token-present=%s\\n' "$([ -n "$AIO_WORKER_TOKEN" ] && echo yes || echo no)"
  printf 'checks-key=%s\\n' "$AIO_WORKER_CHECKS_KEY"
  printf 'checks-hostkey=%s\\n' "$AIO_WORKER_CHECKS_HOSTKEY"
  printf 'checks-user=%s\\n' "$AIO_WORKER_CHECKS_USER"
  printf 'checks-port=%s\\n' "$AIO_WORKER_CHECKS_PORT"
} >> "$FAKE_LOG"
if [ "$action" = start ] && [ -n "$FAKE_START_SILENT" ]; then exit 0; fi
if [ "$action" = start ] && [ -n "$FAKE_START_RESULT" ]; then echo "AIO_WINWORKER_RESULT $FAKE_START_RESULT"; exit 0; fi
if [ "$action" = stop ] && [ -n "$FAKE_STOP_RESULT" ]; then echo "AIO_WINWORKER_RESULT $FAKE_STOP_RESULT"; exit 0; fi
case "$action" in
  start) echo 'AIO_WINWORKER_RESULT {"status":"ready","joined":false,"nodeId":"${NODE_ID}","name":"lt-disposable-windows-worker","claudeStandIn":'"$([ -n "$AIO_WORKER_CLAUDE_STAND_IN" ] && echo true || echo false)"'}' ;;
  hold) echo 'AIO_WINWORKER_RESULT {"status":"held","processGone":true,"nodeId":"${NODE_ID}"}' ;;
  resume) echo 'AIO_WINWORKER_RESULT {"status":"resumed","joined":false,"nodeId":"${NODE_ID}"}' ;;
  linux-space-off) echo 'AIO_WINWORKER_RESULT {"status":"linux-space","testRuns":false}' ;;
  linux-space-*) echo 'AIO_WINWORKER_RESULT {"status":"linux-space","testRuns":true}' ;;
  *) echo 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":null}' ;;
esac
`;

const HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPlaceholderHostKeyForTestsOnly000000000000';

function machine(withWindows = true, withSshd = true) {
  const root = mkdtempSync(join(tmpdir(), 'winworker-spec-'));
  dirs.push(root);
  const base = join(root, 'machine');
  mkdirSync(base);
  copyFileSync(SCRIPT, join(base, 'remote-run.sh'));
  const mount = join(root, 'mnt');
  mkdirSync(join(mount, 'c', 'Temp'), { recursive: true });
  if (withWindows) {
    const shellDir = join(mount, 'c', 'Windows', 'System32', 'WindowsPowerShell', 'v1.0');
    mkdirSync(shellDir, { recursive: true });
    writeFileSync(join(shellDir, 'powershell.exe'), FAKE_POWERSHELL.replace(/\$\{NODE_ID\}/g, NODE_ID));
    chmodSync(join(shellDir, 'powershell.exe'), 0o755);
  }
  const log = join(root, 'powershell.log');
  writeFileSync(log, '');
  // The Linux space's own ssh set-up, and its authorized_keys, stood in for by folders here.
  const sshd = join(root, 'sshd');
  mkdirSync(join(sshd, 'sshd_config.d'), { recursive: true });
  if (withSshd) {
    writeFileSync(join(sshd, 'ssh_host_ed25519_key.pub'), `${HOST_KEY} root@host\n`);
    writeFileSync(join(sshd, 'sshd_config.d', '10-harness-checks.conf'), 'Port 2222\nPasswordAuthentication no\n');
  }
  const authorized = join(root, 'authorized_keys');
  const run = (args: string[], input = '', extraEnv: Record<string, string> = {}) => spawnSync('bash', [join(base, 'remote-run.sh'), ...args], {
    encoding: 'utf8', input, timeout: 60_000,
    env: { ...process.env, AIO_WINDOWS_MOUNT: mount, FAKE_LOG: log, AIO_WINWORKER_START_SECONDS: '30', WSLENV: '', AIO_SSHD_DIR: sshd, AIO_WINWORKER_AUTHORIZED_KEYS: authorized, ...extraEnv },
  });
  return { run, root, base, authorized, calls: () => readFileSync(log, 'utf8') };
}

const resultOf = (stdout: string) => JSON.parse(stdout.split('\n').filter(line => line.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
const STAND_IN_B64 = Buffer.from('#!/usr/bin/env node\nconsole.log("stand-in");\n').toString('base64');
const PROGRAM = 'worker program built from the checkout';
const BUNDLE_B64 = gzipSync(Buffer.from(PROGRAM)).toString('base64');

/**
 * A gzipped ustar archive of `entries`, written here byte by byte so a test can hold what no tar tool would make on request
 * (a name that climbs out, a link): `type` '0' is a file, '5' a folder and '2' a symbolic link to `link`.
 */
function ustarGz(entries: { name: string; body?: string; type?: '0' | '2' | '5'; link?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const { name, body = '', type = '0', link = '' } of entries) {
    const data = Buffer.from(type === '0' ? body : '');
    const header = Buffer.alloc(512);
    const put = (text: string, at: number, size: number) => header.write(text.slice(0, size), at, size, 'utf8');
    const octal = (value: number, at: number, size: number) => put(`${value.toString(8).padStart(size - 1, '0')}\0`, at, size);
    put(name, 0, 100);
    octal(type === '5' ? 0o755 : 0o644, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(data.length, 124, 12);
    octal(1_700_000_000, 136, 12);
    header.fill(' ', 148, 156);
    put(type, 156, 1);
    put(link, 157, 100);
    put('ustar\0', 257, 6);
    put('00', 263, 2);
    let sum = 0;
    for (const byte of header) sum += byte;
    put(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}
const MANIFEST = '{"manifest_version":3,"name":"checkout extension"}';
const EXTENSION = ustarGz([{ name: 'manifest.json', body: MANIFEST }, { name: 'background.js', body: '// checkout background\n' }, { name: 'icons/', type: '5' }, { name: 'icons/a.png', body: 'png' }]);
const EXTENSION_B64 = EXTENSION.toString('base64');
const EXTENSION_SHA256 = createHash('sha256').update(EXTENSION).digest('hex');

describe('starting Windows programs when WSL has lost its hook for them', () => {
  /** PowerShell as a real program file (MZ), which only the stand-in launcher can start; it notes each program it was given. */
  function withoutDirectStart(hookThere: boolean) {
    const made = machine();
    const shell = join(made.root, 'mnt', 'c', 'Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const answers = join(made.root, 'answers.sh');
    copyFileSync(shell, answers);
    writeFileSync(shell, 'MZ\0\0not a Linux program');
    const launched = join(made.root, 'launched.log');
    const launcher = join(made.root, 'init');
    writeFileSync(launcher, `#!/usr/bin/env bash\nprintf '%s|%s\\n' "$1" "$2" >> '${launched}'\nshift 2\nexec bash '${answers}' "$@"\n`);
    chmodSync(launcher, 0o755);
    const hooks = join(made.root, 'binfmt');
    mkdirSync(hooks);
    if (hookThere) writeFileSync(join(hooks, 'WSLInterop-late'), 'enabled\n');
    const start = () => made.run(['devapp-worker-start', '9500', '49791', WORKER_START_ID, '-', '100.64.0.7'], 'placeholder-token\n', { AIO_WSL_LAUNCHER: launcher, AIO_WSL_HOOKS: hooks });
    return { ...made, shell, start, launched: () => (existsSync(launched) ? readFileSync(launched, 'utf8') : '') };
  }

  it('starts them through the launcher the hook would have called, with the same arguments and environment', () => {
    const { start, launched, calls, shell } = withoutDirectStart(false);
    expect(resultOf(start().stdout)).toMatchObject({ status: 'ready', nodeId: NODE_ID });
    // The temp folder question, then the worker script: the program's path, then its own name, then its arguments.
    expect(launched()).toBe(`${shell}|${shell}\n`.repeat(2));
    expect(calls()).toContain('action=start\n');
    expect(calls()).toContain('token-present=yes\n');
  });

  it('leaves the launcher alone while the hook is there', () => {
    const { start, launched } = withoutDirectStart(true);
    expect(resultOf(start().stdout)).toMatchObject({ status: 'failed' });
    expect(launched()).toBe('');
  });
});

describe('remote-run.sh devapp-worker-start with a stand-in Claude', () => {
  it('hands the stand-in and its work time to the Windows side by environment, beside the token, never as an argument', () => {
    const { run, calls, root } = machine();
    const ran = run(['devapp-worker-start', '9500', '49791', WORKER_START_ID, '-', '100.64.0.7', '45'], `placeholder-token\n${STAND_IN_B64}\n${BUNDLE_B64}\n`);
    expect(ran.status).toBe(0);
    expect(resultOf(ran.stdout)).toMatchObject({ status: 'ready', claudeStandIn: true, nodeId: NODE_ID });
    expect(calls()).toContain(`stand-in=${STAND_IN_B64}\n`);
    expect(calls()).toContain('seconds=45\n');
    expect(calls()).toContain('token-present=yes\n');
    // The worker program built from the caller's checkout reaches Windows as a gzip file in its temp folder (never in the environment), and is gone again after.
    expect(calls()).toContain('bundle=C:\\Temp\\aio-lt-winworker-9500.bundle.gz\n');
    expect(calls()).toContain(`bundle-text=${PROGRAM}\n`);
    expect(calls()).not.toContain(BUNDLE_B64);
    expect(readdirSync(join(root, 'mnt', 'c', 'Temp'))).toEqual([]);
    expect(calls()).toMatch(/wslenv=AIO_WORKER_TOKEN:AIO_WORKER_CODEX_IDENTITY:AIO_WORKER_CLAUDE_STAND_IN:AIO_WORKER_CLAUDE_STAND_IN_SECONDS:AIO_WORKER_CHECKOUT_PROGRAM:AIO_WORKER_TLS_CA:AIO_WORKER_TEST_BROWSER\n/);
    expect(ran.stdout + ran.stderr).not.toContain('placeholder-token');
    expect(ran.stdout + ran.stderr).not.toContain(STAND_IN_B64);
  });

  it('gives the Windows side no stand-in when no work time is given, and then reads only the token', () => {
    const { run, calls } = machine();
    const ran = run(['devapp-worker-start', '9500', '49791', WORKER_START_ID, '-', '100.64.0.7'], 'placeholder-token\n');
    expect(ran.status).toBe(0);
    expect(resultOf(ran.stdout)).toMatchObject({ status: 'ready', claudeStandIn: false });
    expect(calls()).toContain('stand-in=\n');
    expect(calls()).toContain('seconds=\n');
    // No stand-in, no sent worker program: the installed one is copied as it is.
    expect(calls()).toContain('bundle=\n');
  });

  it('refuses a worker program that is missing, not one line of base64, or not a gzip file, before the Windows side is asked anything', () => {
    const notGzip = Buffer.from('plain text, not gzip').toString('base64');
    for (const input of [`placeholder-token\n${STAND_IN_B64}\n`, `placeholder-token\n${STAND_IN_B64}\n\n`, `placeholder-token\n${STAND_IN_B64}\nnot base64!\n`,
      `placeholder-token\n${STAND_IN_B64}\n${'A'.repeat(16_000_001)}\n`, `placeholder-token\n${STAND_IN_B64}\n${notGzip}\n`]) {
      const { run, calls } = machine();
      const ran = run(['devapp-worker-start', '9500', '49791', WORKER_START_ID, '-', '100.64.0.7', '30'], input);
      expect(ran.status === 4 || /"status":"failed"/.test(ran.stdout), input.slice(-30)).toBe(true);
      expect(ran.stderr + ran.stdout).toMatch(/worker program/);
      expect(calls()).toBe('');
    }
  }, 60_000);

  it('refuses a work time that is not a whole number of seconds from 1 to 3600, before the Windows side is asked anything', () => {
    for (const bad of ['0', '3601', '07', 'abc', '1.5', '-5', '99999']) {
      const { run, calls } = machine();
      const ran = run(['devapp-worker-start', '9500', '49791', WORKER_START_ID, '-', '100.64.0.7', bad], `placeholder-token\n${STAND_IN_B64}\n${BUNDLE_B64}\n`);
      expect(ran.status, bad).toBe(4);
      expect(ran.stderr, bad).toContain('stand-in work time');
      expect(calls(), bad).toBe('');
    }
  });

  it('refuses a stand-in that is missing or not one line of base64', () => {
    for (const input of ['placeholder-token\n', 'placeholder-token\n\n', 'placeholder-token\nnot base64!\n', `placeholder-token\n${'A'.repeat(200_001)}\n`]) {
      const { run, calls } = machine();
      const ran = run(['devapp-worker-start', '9500', '49791', WORKER_START_ID, '-', '100.64.0.7', '30'], input);
      expect(ran.status, input.slice(0, 40)).toBe(4);
      expect(ran.stderr).toMatch(/stand-in Claude/);
      expect(calls()).toBe('');
    }
  });

  it('still refuses the installed Harness\'s coordinator port, with a stand-in', () => {
    const { run, calls } = machine();
    const ran = run(['devapp-worker-start', '9500', '4878', WORKER_START_ID, '-', '100.64.0.7', '30'], `placeholder-token\n${STAND_IN_B64}\n${BUNDLE_B64}\n`);
    expect(ran.status).toBe(4);
    expect(calls()).toBe('');
  });
});

const CERTIFICATE_PEM = `-----BEGIN CERTIFICATE-----\n${'MIIBplaceholderplaceholderplaceholderplaceholderplaceholderplaceholder'}\n${'MIIBplaceholderplaceholderplaceholderplaceholderplaceholderplaceholder'}\n-----END CERTIFICATE-----\n`;
const CA_B64 = Buffer.from(CERTIFICATE_PEM).toString('base64');
const b64 = (text: string) => Buffer.from(text).toString('base64');

describe('remote-run.sh devapp-worker-start with a verified link (tls)', () => {
  const start = (m: ReturnType<typeof machine>, input: string, args = ['9500', '49791', '-', '100.64.0.7', '-', '-', 'tls'], extraEnv: Record<string, string> = {}) =>
    m.run(['devapp-worker-start', ...args.slice(0, 2), WORKER_START_ID, ...args.slice(2)], input, extraEnv);

  it('hands the authority\'s public certificate to the Windows side by environment, beside the token, never as an argument', () => {
    const m = machine();
    const ran = start(m, `placeholder-token\n${CA_B64}\n`);
    expect(ran.status).toBe(0);
    expect(resultOf(ran.stdout)).toMatchObject({ status: 'ready', nodeId: NODE_ID });
    expect(m.calls()).toContain(`tls-ca=${CA_B64}\n`);
    expect(m.calls()).toContain('token-present=yes\n');
    expect(m.calls()).toMatch(/wslenv=AIO_WORKER_TOKEN:[A-Z_:]*:AIO_WORKER_TLS_CA:AIO_WORKER_TEST_BROWSER\n/);
    // The certificate is public, but it still never reaches a command line or the answer.
    expect(readdirSync(join(m.root, 'mnt', 'c', 'Temp'))).toEqual([]);
    expect(ran.stdout + ran.stderr).not.toContain(CA_B64);
    expect(ran.stdout + ran.stderr).not.toContain('placeholder-token');
  });

  it('reads the certificate after the stand-in lines when there is a stand-in, and as the second line when there is none', () => {
    const withStandIn = machine();
    const ranStandIn = start(withStandIn, `placeholder-token\n${STAND_IN_B64}\n${BUNDLE_B64}\n${CA_B64}\n`, ['9500', '49791', '-', '100.64.0.7', '45', '-', 'tls']);
    expect(ranStandIn.status).toBe(0);
    expect(withStandIn.calls()).toContain(`tls-ca=${CA_B64}\n`);
    expect(withStandIn.calls()).toContain(`stand-in=${STAND_IN_B64}\n`);
    expect(withStandIn.calls()).toContain('seconds=45\n');
  });

  it('gives the Windows side no certificate without tls, whatever the environment of the caller holds', () => {
    const m = machine();
    const ran = start(m, 'placeholder-token\n', ['9500', '49791', '-', '100.64.0.7'], { AIO_WORKER_TLS_CA: CA_B64 });
    expect(ran.status).toBe(0);
    expect(m.calls()).toContain('tls-ca=\n');
    const dash = machine();
    start(dash, 'placeholder-token\n', ['9500', '49791', '-', '100.64.0.7', '-', '-', '-'], { AIO_WORKER_TLS_CA: CA_B64 });
    expect(dash.calls()).toContain('tls-ca=\n');
  });

  it('refuses, before the Windows side is asked anything, a link for a copy on this computer, an unknown option, or a certificate that is missing or not exactly one certificate', () => {
    const cases: [string, string, string[]?][] = [
      ['no address', `placeholder-token\n${CA_B64}\n`, ['9500', '49791', '-', '-', '-', '-', 'tls']],
      ['unknown option', `placeholder-token\n${CA_B64}\n`, ['9500', '49791', '-', '100.64.0.7', '-', '-', 'yes']],
      ['no line', 'placeholder-token\n'],
      ['empty line', 'placeholder-token\n\n'],
      ['not base64', 'placeholder-token\nnot base64!\n'],
      ['too short', `placeholder-token\n${b64('-----BEGIN CERTIFICATE-----\n')}\n`],
      ['too long', `placeholder-token\n${'A'.repeat(12_001)}\n`],
      ['a private key', `placeholder-token\n${b64(CERTIFICATE_PEM.replace(/CERTIFICATE/g, 'PRIVATE KEY'))}\n`],
      ['a key after the certificate', `placeholder-token\n${b64(`${CERTIFICATE_PEM}-----BEGIN PRIVATE KEY-----\n${'A'.repeat(80)}\n-----END PRIVATE KEY-----\n`)}\n`],
      ['two certificates', `placeholder-token\n${b64(CERTIFICATE_PEM + CERTIFICATE_PEM)}\n`],
      ['text before the certificate', `placeholder-token\n${b64(`junk\n${CERTIFICATE_PEM}`)}\n`],
    ];
    for (const [name, input, args] of cases) {
      const m = machine();
      const ran = start(m, input, args);
      expect(ran.status, name).toBe(4);
      expect(ran.stderr, name).toMatch(/certificate authority|verified link/);
      expect(m.calls(), name).toBe('');
    }
  });

  it('still refuses the installed Harness\'s coordinator port with a verified link', () => {
    const m = machine();
    const ran = start(m, `placeholder-token\n${CA_B64}\n`, ['9500', '4878', '-', '100.64.0.7', '-', '-', 'tls']);
    expect(ran.status).toBe(4);
    expect(m.calls()).toBe('');
  });
});

const lastOf = (text: string, name: string) => text.split('\n').filter(line => line.startsWith(`${name}=`)).pop()?.slice(name.length + 1) ?? '';
const keyLines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter(line => line.includes('aio-lt-winworker-'));
const OTHER_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOtherPlaceholderKeyForTests00000000000000 someone@else';

describe('remote-run.sh devapp-worker-start --remote-checks (linux-space)', () => {
  const start = (m: ReturnType<typeof machine>, port = '4500', extraEnv: Record<string, string> = {}) =>
    m.run(['devapp-worker-start', port, '49791', WORKER_START_ID, '-', '100.64.0.7', '-', 'linux-space'], 'placeholder-token\n', extraEnv);

  it('makes a key for this worker, authorizes only its public half, and gives Windows the private half through the environment', () => {
    const m = machine();
    // An authorized_keys that already holds another key, with no newline at the end, keeps it intact.
    writeFileSync(m.authorized, OTHER_KEY);
    const ran = start(m);
    expect(ran.status).toBe(0);
    expect(resultOf(ran.stdout)).toMatchObject({ status: 'ready', joined: false, nodeId: NODE_ID });
    const lines = readFileSync(m.authorized, 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(OTHER_KEY);
    expect(lines[1]).toMatch(/^restrict,from="127\.0\.0\.1,172\.16\.0\.0\/12" ssh-ed25519 [A-Za-z0-9+/=]+ aio-lt-winworker-4500-[0-9a-f]{12}$/);
    // What Windows got: the private key (that matches the authorized public half), the host key to pin, the user and sshd's port.
    const privateKey = Buffer.from(lastOf(m.calls(), 'checks-key'), 'base64').toString();
    expect(privateKey).toContain('BEGIN OPENSSH PRIVATE KEY');
    const keyFile = join(m.root, 'received-key');
    writeFileSync(keyFile, privateKey, { mode: 0o600 });
    const derived = spawnSync('ssh-keygen', ['-y', '-f', keyFile], { encoding: 'utf8' }).stdout.trim().split(' ');
    expect(lines[1]).toContain(`${derived[0]} ${derived[1]} `);
    expect(lastOf(m.calls(), 'checks-hostkey')).toBe(HOST_KEY);
    expect(lastOf(m.calls(), 'checks-user')).toMatch(/^[a-z_][a-z0-9_-]*$/);
    expect(lastOf(m.calls(), 'checks-port')).toBe('2222');
    expect(m.calls()).toMatch(/wslenv=AIO_WORKER_CHECKS_KEY:AIO_WORKER_CHECKS_HOSTKEY:AIO_WORKER_CHECKS_USER:AIO_WORKER_CHECKS_PORT:AIO_WORKER_TOKEN:/);
    // The private half is never printed, and no copy of the pair stays on this computer.
    expect(ran.stdout + ran.stderr).not.toContain(lastOf(m.calls(), 'checks-key'));
    expect(ran.stdout + ran.stderr).not.toContain('placeholder-token');
    expect(readdirSync(join(m.base, 'devapps')).filter(name => name.startsWith('winkey.'))).toEqual([]);
  });

  it('removes that port\'s key, and only that port\'s, when the worker is stopped (and for a port that merely starts with the same digits)', () => {
    const m = machine();
    writeFileSync(m.authorized, `${OTHER_KEY}\n`);
    expect(start(m, '4500').status).toBe(0);
    expect(start(m, '45000').status).toBe(0);
    expect(keyLines(m.authorized)).toHaveLength(2);
    const stopped = m.run(['devapp-worker-stop', '4500']);
    expect(resultOf(stopped.stdout)).toMatchObject({ status: 'stopped', processGone: true, folderGone: true });
    const left = keyLines(m.authorized);
    expect(left).toHaveLength(1);
    expect(left[0]).toContain('aio-lt-winworker-45000-');
    expect(readFileSync(m.authorized, 'utf8')).toContain(OTHER_KEY);
    // A stop with nothing to remove is harmless, and a second stop of the other port clears the rest.
    expect(m.run(['devapp-worker-stop', '4500']).status).toBe(0);
    expect(m.run(['devapp-worker-stop', '45000']).status).toBe(0);
    expect(keyLines(m.authorized)).toEqual([]);
    expect(readFileSync(m.authorized, 'utf8')).toBe(`${OTHER_KEY}\n`);
  });

  it('never writes over the list of logins in place: untouched with no key to remove, replaced in one step with its mode kept otherwise', () => {
    const m = machine();
    writeFileSync(m.authorized, `${OTHER_KEY}\n`);
    chmodSync(m.authorized, 0o600);
    const before = statSync(m.authorized);
    expect(m.run(['devapp-worker-stop', '4500']).status).toBe(0);
    const untouched = statSync(m.authorized);
    expect([untouched.ino, untouched.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    expect(start(m, '4500').status).toBe(0);
    expect(m.run(['devapp-worker-stop', '4500']).status).toBe(0);
    const replaced = statSync(m.authorized);
    expect(replaced.ino).not.toBe(before.ino);
    expect(replaced.mode & 0o777).toBe(0o600);
    expect(readFileSync(m.authorized, 'utf8')).toBe(`${OTHER_KEY}\n`);
    expect(readdirSync(m.root).filter(name => name.startsWith('authorized_keys.'))).toEqual([]);
  });

  it('gives the key back when the Windows side fails, and when it only joined a worker that already holds its own', () => {
    for (const result of ['{"status":"failed","reason":"Windows cannot reach ssh on the Linux space","processGone":true,"folderGone":true,"nodeId":null}',
      '{"status":"ready","joined":true,"nodeId":"11111111-2222-4333-8444-555555555555","name":"w","remoteChecks":true}']) {
      const m = machine();
      const ran = start(m, '4500', { FAKE_START_RESULT: result });
      expect(ran.status).toBe(0);
      expect(keyLines(m.authorized), result).toEqual([]);
    }
    // A worker that joined keeps the key of its first start.
    const m = machine();
    expect(start(m).status).toBe(0);
    const first = keyLines(m.authorized);
    start(m, '4500', { FAKE_START_RESULT: '{"status":"ready","joined":true,"nodeId":"11111111-2222-4333-8444-555555555555","name":"w","remoteChecks":true}' });
    expect(keyLines(m.authorized)).toEqual(first);
  });

  it('refuses, naming why and authorizing nothing, when this Linux space is not set up as a test machine', () => {
    const noSshd = machine(true, false);
    const ran = start(noSshd);
    expect(resultOf(ran.stdout)).toMatchObject({ status: 'failed', reason: expect.stringMatching(/host key/) });
    expect(keyLines(noSshd.authorized)).toEqual([]);
    expect(noSshd.calls()).not.toContain('action=start');
    const noPort = machine();
    writeFileSync(join(noPort.root, 'sshd', 'sshd_config.d', '10-harness-checks.conf'), 'PasswordAuthentication no\n');
    expect(resultOf(start(noPort).stdout)).toMatchObject({ status: 'failed', reason: expect.stringMatching(/ssh port/) });
    expect(keyLines(noPort.authorized)).toEqual([]);
  });

  it('refuses any option but linux-space before anything happens, and without it makes no key and passes no remote-checks settings', () => {
    const m = machine();
    const bad = m.run(['devapp-worker-start', '4500', '49791', WORKER_START_ID, '-', '100.64.0.7', '-', 'anywhere'], 'placeholder-token\n');
    expect(bad.status).toBe(4);
    expect(bad.stderr).toContain('linux-space');
    expect(m.calls()).toBe('');
    const plain = m.run(['devapp-worker-start', '4500', '49791', WORKER_START_ID, '-', '100.64.0.7'], 'placeholder-token\n');
    expect(plain.status).toBe(0);
    expect(existsSync(m.authorized)).toBe(false);
    expect(lastOf(m.calls(), 'checks-key')).toBe('');
    expect(m.calls()).not.toContain('AIO_WORKER_CHECKS');
  });

  it('is not turned on by an AIO_WORKER_CHECKS left in the environment', () => {
    const m = machine();
    const ran = m.run(['devapp-worker-start', '4500', '49791', WORKER_START_ID, '-', '100.64.0.7'], 'placeholder-token\n', { AIO_WORKER_CHECKS: 'linux-space' });
    expect(ran.status).toBe(0);
    expect(existsSync(m.authorized)).toBe(false);
  });
});

describe('remote-run.sh devapp-worker-start --test-browser (test-browser)', () => {
  const start = (m: ReturnType<typeof machine>, input: string, args = ['9500', '49791', '-', '100.64.0.7', '-', '-', '-', 'test-browser'], extraEnv: Record<string, string> = {}) =>
    m.run(['devapp-worker-start', ...args.slice(0, 2), WORKER_START_ID, ...args.slice(2)], input, extraEnv);

  it('reads the worker program as the line after the token, and tells the Windows side by environment, never by argument', () => {
    const m = machine();
    const ran = start(m, `placeholder-token\n${BUNDLE_B64}\n${EXTENSION_B64}\n`);
    expect(ran.status).toBe(0);
    expect(resultOf(ran.stdout)).toMatchObject({ status: 'ready', nodeId: NODE_ID });
    expect(m.calls()).toContain('test-browser=1\n');
    expect(m.calls()).toContain('bundle=C:\\Temp\\aio-lt-winworker-9500.bundle.gz\n');
    expect(m.calls()).toContain(`bundle-text=${PROGRAM}\n`);
    // The extension sent from the checkout, unpacked into the temp folder for the Windows side, with the hash of what was sent.
    expect(m.calls()).toContain('extension=C:\\Temp\\aio-lt-winworker-9500.extension\n');
    expect(m.calls()).toContain('extension-files=./background.js ./icons/a.png ./manifest.json \n');
    expect(m.calls()).toContain(`extension-manifest=${MANIFEST}\n`);
    expect(m.calls()).toContain(`extension-hash=${EXTENSION_SHA256}\n`);
    expect(m.calls()).toContain('stand-in=\n');
    expect(m.calls()).toMatch(/wslenv=[A-Z_:]*:AIO_WORKER_TEST_BROWSER\n/);
    expect(readdirSync(join(m.root, 'mnt', 'c', 'Temp'))).toEqual([]);
    expect(ran.stdout + ran.stderr).not.toContain('placeholder-token');
  });

  it('reads the stand-in first and the program second when there is both, and the certificate last', () => {
    const m = machine();
    const ran = start(m, `placeholder-token\n${STAND_IN_B64}\n${BUNDLE_B64}\n${EXTENSION_B64}\n${CA_B64}\n`, ['9500', '49791', '-', '100.64.0.7', '30', '-', 'tls', 'test-browser']);
    expect(ran.status).toBe(0);
    expect(m.calls()).toContain(`stand-in=${STAND_IN_B64}\n`);
    expect(m.calls()).toContain(`tls-ca=${CA_B64}\n`);
    expect(m.calls()).toContain('test-browser=1\n');
    expect(m.calls()).toContain(`bundle-text=${PROGRAM}\n`);
    expect(m.calls()).toContain(`extension-hash=${EXTENSION_SHA256}\n`);
  });

  it('asks for no test browser without the option, whatever the caller\'s environment holds', () => {
    const plain = machine();
    expect(start(plain, 'placeholder-token\n', ['9500', '49791', '-', '100.64.0.7'], { AIO_WORKER_TEST_BROWSER: '1' }).status).toBe(0);
    expect(plain.calls()).toContain('test-browser=\n');
    expect(plain.calls()).toContain('extension=\n');
    const dash = machine();
    start(dash, 'placeholder-token\n', ['9500', '49791', '-', '100.64.0.7', '-', '-', '-', '-'], { AIO_WORKER_TEST_BROWSER: '1' });
    expect(dash.calls()).toContain('test-browser=\n');
  });

  it('refuses another option, or a missing or damaged worker program, before the Windows side is asked anything', () => {
    const notGzip = Buffer.from('plain text, not gzip').toString('base64');
    const bad = machine();
    const ranBad = start(bad, `placeholder-token\n${BUNDLE_B64}\n`, ['9500', '49791', '-', '100.64.0.7', '-', '-', '-', 'browser']);
    expect(ranBad.status).toBe(4);
    expect(ranBad.stderr).toContain('test browser option');
    expect(bad.calls()).toBe('');
    for (const input of ['placeholder-token\n', 'placeholder-token\n\n', 'placeholder-token\nnot base64!\n', `placeholder-token\n${notGzip}\n${EXTENSION_B64}\n`]) {
      const m = machine();
      const ran = start(m, input);
      expect(ran.status === 4 || /"status":"failed"/.test(ran.stdout), input.slice(-20)).toBe(true);
      expect(ran.stderr + ran.stdout).toMatch(/worker program/);
      expect(m.calls()).toBe('');
    }
  }, 60_000);

  it('refuses a browser extension that is missing, damaged or not safe to unpack, before the Windows side is asked anything', () => {
    const archives: Record<string, string> = {
      missing: '',
      'not base64': 'not base64!',
      'not gzip': Buffer.from('plain text, not gzip').toString('base64'),
      'no manifest at the top': ustarGz([{ name: 'background.js', body: 'x' }, { name: 'sub/', type: '5' }, { name: 'sub/manifest.json', body: '{}' }]).toString('base64'),
      'a name that climbs out': ustarGz([{ name: 'manifest.json', body: '{}' }, { name: '../evil.js', body: 'x' }]).toString('base64'),
      'an absolute name': ustarGz([{ name: 'manifest.json', body: '{}' }, { name: '/tmp/evil.js', body: 'x' }]).toString('base64'),
      'a hidden name': ustarGz([{ name: 'manifest.json', body: '{}' }, { name: '.hidden', body: 'x' }]).toString('base64'),
      'a link': ustarGz([{ name: 'manifest.json', body: '{}' }, { name: 'out', type: '2', link: '/etc' }]).toString('base64'),
    };
    for (const [what, line] of Object.entries(archives)) {
      const m = machine();
      const ran = start(m, `placeholder-token\n${BUNDLE_B64}\n${line}\n`);
      expect(ran.status === 4 || /"status":"failed"/.test(ran.stdout), what).toBe(true);
      expect(ran.stderr + ran.stdout, what).toMatch(/browser extension/);
      expect(m.calls(), what).toBe('');
      expect(readdirSync(join(m.root, 'mnt', 'c', 'Temp')), what).toEqual([]);
      const devapps = join(m.base, 'devapps');
      expect(existsSync(devapps) ? readdirSync(devapps).filter(name => /bundle|extension/.test(name)) : [], what).toEqual([]);
    }
  }, 60_000);
});

describe('remote-run.sh devapp-worker-start with the checkout\'s program on the PC\'s own sign-ins (checkout-program)', () => {
  const ARGS = ['9500', '49791', '-', '100.64.0.7', '-', '-', '-', '-', 'checkout-program'];
  const start = (m: ReturnType<typeof machine>, input: string, args = ARGS, extraEnv: Record<string, string> = {}) =>
    m.run(['devapp-worker-start', ...args.slice(0, 2), WORKER_START_ID, ...args.slice(2)], input, extraEnv);

  it('reads the worker program as the line after the token, and tells the Windows side by environment, never by argument', () => {
    const m = machine();
    const ran = start(m, `placeholder-token\n${BUNDLE_B64}\n`);
    expect(ran.status).toBe(0);
    expect(resultOf(ran.stdout)).toMatchObject({ status: 'ready', nodeId: NODE_ID });
    expect(m.calls()).toContain('checkout-program=1\n');
    expect(m.calls()).toContain(`bundle-text=${PROGRAM}\n`);
    // Nothing that would give the worker sign-ins of its own.
    expect(m.calls()).toContain('stand-in=\n');
    expect(m.calls()).toContain('test-browser=\n');
    expect(m.calls()).toMatch(/wslenv=[A-Z_:]*:AIO_WORKER_CHECKOUT_PROGRAM:[A-Z_:]*\n/);
    expect(readdirSync(join(m.root, 'mnt', 'c', 'Temp'))).toEqual([]);
    expect(ran.stdout + ran.stderr).not.toContain('placeholder-token');
  });

  it('runs the installed program without the option, whatever the caller\'s environment holds', () => {
    const m = machine();
    expect(start(m, 'placeholder-token\n', ['9500', '49791', '-', '100.64.0.7'], { AIO_WORKER_CHECKOUT_PROGRAM: '1' }).status).toBe(0);
    expect(m.calls()).toContain('checkout-program=\n');
    expect(m.calls()).toContain('bundle=\n');
  });

  it('refuses another option, a stand-in, a test browser, a Codex account, or a missing or damaged program, before the Windows side is asked', () => {
    const input = `placeholder-token\n${STAND_IN_B64}\n${BUNDLE_B64}\n`;
    for (const [args, said] of [
      [['9500', '49791', '-', '100.64.0.7', '-', '-', '-', '-', 'checkout'], 'checkout program option'],
      [['9500', '49791', '-', '100.64.0.7', '30', '-', '-', '-', 'checkout-program'], 'sign-ins'],
      [['9500', '49791', '-', '100.64.0.7', '-', '-', '-', 'test-browser', 'checkout-program'], 'sign-ins'],
      [['9500', '49791', 'someone@example.org', '100.64.0.7', '-', '-', '-', '-', 'checkout-program'], 'sign-ins'],
    ] as const) {
      const m = machine();
      const ran = start(m, input, [...args]);
      expect(ran.status, args.join(' ')).toBe(4);
      expect(ran.stderr).toContain(said);
      expect(m.calls()).toBe('');
    }
    const notGzip = Buffer.from('plain text, not gzip').toString('base64');
    for (const bad of ['placeholder-token\n', 'placeholder-token\n\n', 'placeholder-token\nnot base64!\n', `placeholder-token\n${notGzip}\n`]) {
      const m = machine();
      const ran = start(m, bad);
      expect(ran.status === 4 || /"status":"failed"/.test(ran.stdout), bad.slice(-20)).toBe(true);
      expect(ran.stderr + ran.stdout).toMatch(/worker program/);
      expect(m.calls()).toBe('');
    }
  }, 60_000);
});

describe('remote-run.sh devapp-worker-start: which start the worker on the port is recorded as', () => {
  const REPLACEMENT_ID = '0123456789abcdef'.repeat(2);
  const start = (m: ReturnType<typeof machine>, id: string, extra: string[] = [], extraEnv: Record<string, string> = {}) =>
    m.run(['devapp-worker-start', '4500', '49791', id, '-', '100.64.0.7', ...extra], 'placeholder-token\n', extraEnv);
  const mark = (m: ReturnType<typeof machine>) => {
    const file = join(m.base, 'devapps', 'winworker-4500.worker');
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  };
  const stops = (m: ReturnType<typeof machine>) => m.calls().split('\n').filter(line => line === 'action=stop').length;

  it('keeps the running worker recorded as its own start\'s when a replacement\'s remote-checks set-up fails, so a stop naming the replacement leaves it', () => {
    // No ssh set-up here, so the replacement's remote-checks key cannot be made.
    const m = machine(true, false);
    expect(resultOf(start(m, WORKER_START_ID).stdout)).toMatchObject({ status: 'ready' });
    const refused = start(m, REPLACEMENT_ID, ['-', 'linux-space']);
    expect(resultOf(refused.stdout)).toMatchObject({ status: 'failed', reason: expect.stringMatching(/host key/) });
    expect(mark(m)).toBe(`${WORKER_START_ID}\n`);
    const left = m.run(['devapp-worker-stop', '4500', REPLACEMENT_ID]);
    expect(resultOf(left.stdout)).toMatchObject({ status: 'left', worker: WORKER_START_ID });
    expect(stops(m)).toBe(0);
    expect(resultOf(m.run(['devapp-worker-stop', '4500', WORKER_START_ID]).stdout)).toMatchObject({ status: 'stopped', processGone: true, folderGone: true });
    expect(stops(m)).toBe(1);
  });

  it('puts the earlier start\'s id back, or none, when the Windows side refuses a start before it reaches the worker on the port', () => {
    const refusal = '{"status":"failed","reason":"no pairing token reached Windows"}';
    const m = machine();
    expect(resultOf(start(m, WORKER_START_ID).stdout)).toMatchObject({ status: 'ready' });
    expect(resultOf(start(m, REPLACEMENT_ID, [], { FAKE_START_RESULT: refusal }).stdout)).toMatchObject({ status: 'failed' });
    expect(mark(m)).toBe(`${WORKER_START_ID}\n`);
    expect(resultOf(m.run(['devapp-worker-stop', '4500', REPLACEMENT_ID]).stdout)).toMatchObject({ status: 'left', worker: WORKER_START_ID });
    expect(stops(m)).toBe(0);
    // With no earlier start recorded, a refused start leaves none.
    const fresh = machine();
    start(fresh, REPLACEMENT_ID, [], { FAKE_START_RESULT: refusal });
    expect(mark(fresh)).toBeNull();
    // A refused replacement that made a remote-checks key gives it back, and the running worker's own key stays.
    const keyed = machine();
    expect(resultOf(start(keyed, WORKER_START_ID, ['-', 'linux-space']).stdout)).toMatchObject({ status: 'ready' });
    const first = keyLines(keyed.authorized);
    start(keyed, REPLACEMENT_ID, ['-', 'linux-space'], { FAKE_START_RESULT: refusal });
    expect(keyLines(keyed.authorized)).toEqual(first);
    expect(mark(keyed)).toBe(`${WORKER_START_ID}\n`);
  });

  it('records the replacement once the Windows side went through its clean-up, or gave no answer, as either may have replaced the worker', () => {
    const cleaned = machine();
    start(cleaned, WORKER_START_ID);
    start(cleaned, REPLACEMENT_ID, [], { FAKE_START_RESULT: '{"status":"failed","reason":"Node is not installed on Windows","processGone":true,"folderGone":true,"nodeId":null}' });
    expect(mark(cleaned)).toBe(`${REPLACEMENT_ID}\n`);
    const silent = machine();
    start(silent, WORKER_START_ID);
    const ran = start(silent, REPLACEMENT_ID, [], { FAKE_START_SILENT: '1' });
    expect(resultOf(ran.stdout)).toMatchObject({ status: 'failed', reason: 'the Windows side gave no answer', processGone: null });
    expect(mark(silent)).toBe(`${REPLACEMENT_ID}\n`);
  });

  it('keeps the running worker recorded as its own start\'s when a replacement\'s Windows script cannot be written, so a stop naming the replacement leaves it', () => {
    const m = machine();
    expect(resultOf(start(m, WORKER_START_ID).stdout)).toMatchObject({ status: 'ready' });
    // A folder where the script file would go, so it cannot be created.
    const blocked = join(m.root, 'mnt', 'c', 'Temp', 'aio-lt-winworker-4500.ps1');
    mkdirSync(blocked);
    const refused = start(m, REPLACEMENT_ID);
    expect(resultOf(refused.stdout)).toMatchObject({ status: 'failed', reason: 'the worker script could not be put in the Windows temp folder' });
    expect(resultOf(refused.stdout).processGone).toBeUndefined();
    expect(m.calls().split('\n').filter(line => line === 'action=start')).toHaveLength(1);
    expect(mark(m)).toBe(`${WORKER_START_ID}\n`);
    expect(resultOf(m.run(['devapp-worker-stop', '4500', REPLACEMENT_ID]).stdout)).toMatchObject({ status: 'left', worker: WORKER_START_ID });
    expect(stops(m)).toBe(0);
    rmSync(blocked, { recursive: true });
    expect(resultOf(m.run(['devapp-worker-stop', '4500', WORKER_START_ID]).stdout)).toMatchObject({ status: 'stopped', processGone: true, folderGone: true });
    expect(stops(m)).toBe(1);
  });

  it('writes the copy\'s mark under the lock with the id, and refuses a start whose copy here went while it waited, putting both marks back', () => {
    const m = machine();
    expect(resultOf(start(m, WORKER_START_ID).stdout)).toMatchObject({ status: 'ready' });
    const marker = join(m.base, 'devapps', 'winworker-4500.remote');
    const before = readFileSync(marker, 'utf8');
    expect(before.trim().split(' ').slice(1)).toEqual(['100.64.0.7', WORKER_START_ID]);
    // What devapp-worker-start runs under the lock for a copy here, with no copy folder left on the port.
    const refused = m.run(['devapp-worker-do', 'start', '4500', REPLACEMENT_ID, '49791']);
    expect(resultOf(refused.stdout)).toMatchObject({ status: 'failed', reason: 'there is no running Harness copy on that debugging port here' });
    expect(m.calls().split('\n').filter(line => line === 'action=start')).toHaveLength(1);
    expect(mark(m)).toBe(`${WORKER_START_ID}\n`);
    expect(readFileSync(marker, 'utf8')).toBe(before);
    expect(existsSync(join(m.base, 'devapps', 'apps', '4500'))).toBe(false);
  });

  it('writes and removes the worker\'s marks only in devapp-worker-do, which runs under the worker\'s lock', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    const start = text.indexOf('\ncmd_devapp_worker_do() {\n');
    const end = text.indexOf('\n}\n', start);
    expect(start).toBeGreaterThan(0);
    const outside = `${text.slice(0, start)}${text.slice(end)}`;
    // A write (`>` into a mark) or a removal (`rm` naming one); reading a mark, and removing a whole copy folder, are fine.
    const touches = outside.split('\n').filter(line => !/^\s*#/.test(line)
      && /winworker-[^"\s]*\.(remote|worker|node)|\/winworker"/.test(line) && /(\brm\b|>\s*"[^"]*winworker)/.test(line));
    expect(touches).toEqual([]);
    // Which start a mark names is read there too: an id read before the lock may name a start that has gone since.
    expect(outside.split('\n').filter(line => !/^\s*#/.test(line) && /winworker_mark_owner\b/.test(line) && !/^winworker_mark_owner\(\)/.test(line))).toEqual([]);
  });
});

describe('remote-run.sh devapp-worker-hold and devapp-worker-resume', () => {
  it('asks the Windows side to hold and to resume, for that port only, and passes its answer on', () => {
    const { run, calls } = machine();
    const held = run(['devapp-worker-hold', '9500']);
    expect(held.status).toBe(0);
    expect(resultOf(held.stdout)).toMatchObject({ status: 'held', processGone: true, nodeId: NODE_ID });
    const back = run(['devapp-worker-resume', '9500']);
    expect(back.status).toBe(0);
    expect(resultOf(back.stdout)).toMatchObject({ status: 'resumed', nodeId: NODE_ID });
    expect(calls()).toMatch(/action=hold\n[\s\S]*action=resume\n/);
    // Neither needs the token, and neither ever asks for a stop (which would remove the folder).
    expect(calls()).not.toContain('action=stop');
    expect(calls()).not.toContain('token-present=yes');
  });

  it('refuses a port that is not a debugging port, and says so plainly when this computer has no Windows side', () => {
    const { run, calls } = machine();
    for (const action of ['devapp-worker-hold', 'devapp-worker-resume']) {
      expect(run([action, 'abc']).status).toBe(4);
      expect(run([action, '80']).status).toBe(4);
      // Written with a leading zero it would name a different lock from 9500 for the same worker.
      expect(run([action, '09500']).status).toBe(4);
      expect(run([action]).status).toBe(4);
    }
    expect(calls()).toBe('');
    const none = machine(false);
    expect(resultOf(none.run(['devapp-worker-hold', '9500']).stdout)).toMatchObject({ status: 'failed', reason: expect.stringContaining('no Windows side') });
    expect(resultOf(none.run(['devapp-worker-resume', '9500']).stdout)).toMatchObject({ status: 'failed' });
  });

  it('does not call a stop done when PowerShell cannot be reached and this computer has a mark of a worker for the port', () => {
    const none = machine(false);
    expect(resultOf(none.run(['devapp-worker-stop', '9500']).stdout)).toMatchObject({ status: 'none', reason: expect.stringContaining('nothing to stop') });
    // A copy elsewhere's worker (the .remote mark), then this computer's own copy's (the winworker mark in its folder).
    const devapps = join(none.base, 'devapps');
    mkdirSync(join(devapps, 'apps', '9501'), { recursive: true });
    writeFileSync(join(devapps, 'winworker-9500.remote'), `${Math.floor(Date.now() / 1000)}\n`);
    writeFileSync(join(devapps, 'apps', '9501', 'winworker'), '');
    for (const port of ['9500', '9501']) {
      const stopped = none.run(['devapp-worker-stop', port]);
      expect(stopped.status).toBe(0);
      expect(resultOf(stopped.stdout)).toMatchObject({ status: 'failed', reason: expect.stringContaining('could not be stopped') });
    }
    expect(existsSync(join(devapps, 'winworker-9500.remote'))).toBe(true);
    expect(existsSync(join(devapps, 'apps', '9501', 'winworker'))).toBe(true);
  });

  it('gives back the saved node id when PowerShell cannot be reached after an earlier stop confirmed the worker gone, so its node is still revoked', () => {
    const none = machine(false);
    const devapps = join(none.base, 'devapps');
    mkdirSync(devapps, { recursive: true });
    // An earlier stop removed the marks once it confirmed the worker gone; the node id stays until the node is revoked.
    writeFileSync(join(devapps, 'winworker-9502.node'), '11111111-2222-4333-8444-555555555555\n');
    const stopped = none.run(['devapp-worker-stop', '9502']);
    expect(stopped.status).toBe(0);
    expect(resultOf(stopped.stdout)).toEqual({ status: 'stopped', processGone: true, folderGone: true, nodeId: '11111111-2222-4333-8444-555555555555', installedRelayUnchanged: null });
    expect(existsSync(join(devapps, 'winworker-9502.node'))).toBe(true);
    // A saved "registrations changed" verdict nobody has heard yet is given with it, once; one saved for another node is not.
    writeFileSync(join(devapps, 'winworker-9502.relay-changed'), 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb\n');
    expect(resultOf(none.run(['devapp-worker-stop', '9502']).stdout)).toMatchObject({ installedRelayUnchanged: null });
    writeFileSync(join(devapps, 'winworker-9502.relay-changed'), '11111111-2222-4333-8444-555555555555\n');
    expect(resultOf(none.run(['devapp-worker-stop', '9502']).stdout)).toMatchObject({ nodeId: '11111111-2222-4333-8444-555555555555', installedRelayUnchanged: false });
    expect(existsSync(join(devapps, 'winworker-9502.relay-changed'))).toBe(false);
    // A saved id that cannot be read is not taken as nothing to stop either.
    writeFileSync(join(devapps, 'winworker-9502.node'), 'not a node id\n');
    expect(resultOf(none.run(['devapp-worker-stop', '9502']).stdout)).toMatchObject({ status: 'failed', reason: expect.stringContaining('cannot be read') });
  });

  it('refuses a port with a leading zero for a start and a stop too, so every action on one worker takes the same lock', () => {
    const { run, calls } = machine();
    expect(run(['devapp-worker-start', '09500', '49791', '-', '100.64.0.7'], 'placeholder-token\n').status).toBe(4);
    expect(run(['devapp-worker-stop', '09500']).status).toBe(4);
    expect(calls()).toBe('');
  });
});

describe('remote-run.sh devapp-worker-stop and a change to the real workers\' registrations', () => {
  const CHANGED = `{"status":"stopped","processGone":true,"folderGone":true,"nodeId":"${NODE_ID}","registryGone":true,"installedRelayUnchanged":false}`;
  const UNKNOWN = '{"status":"stopped","processGone":true,"folderGone":true,"nodeId":null,"registryGone":true,"installedRelayUnchanged":null}';
  const verdict = (m: ReturnType<typeof machine>) => join(m.base, 'devapps', 'winworker-9500.relay-changed');

  it('says the change once when the caller hears it, and "unknown" after, as before', () => {
    const m = machine();
    expect(resultOf(m.run(['devapp-worker-stop', '9500'], '', { FAKE_STOP_RESULT: CHANGED }).stdout)).toMatchObject({ installedRelayUnchanged: false });
    expect(existsSync(verdict(m))).toBe(false);
    expect(resultOf(m.run(['devapp-worker-stop', '9500'], '', { FAKE_STOP_RESULT: UNKNOWN }).stdout)).toMatchObject({ nodeId: NODE_ID, installedRelayUnchanged: null });
  });

  it('says it again at the next stop when the answer could not reach the caller, whose record of the entries went with the folder', () => {
    const m = machine();
    // stdout closed: the answer cannot be written, as when the connection has dropped.
    const lost = spawnSync('bash', ['-c', `bash "$1" devapp-worker-stop 9500 >&-`, 'stop', join(m.base, 'remote-run.sh')], {
      encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: join(m.root, 'mnt'), FAKE_LOG: join(m.root, 'powershell.log'), WSLENV: '', FAKE_STOP_RESULT: CHANGED },
    });
    expect(m.calls(), lost.stderr).toContain('action=stop');
    expect(existsSync(verdict(m))).toBe(true);
    expect(resultOf(m.run(['devapp-worker-stop', '9500'], '', { FAKE_STOP_RESULT: UNKNOWN }).stdout)).toMatchObject({ nodeId: NODE_ID, installedRelayUnchanged: false });
    expect(existsSync(verdict(m))).toBe(false);
    expect(resultOf(m.run(['devapp-worker-stop', '9500'], '', { FAKE_STOP_RESULT: UNKNOWN }).stdout)).toMatchObject({ installedRelayUnchanged: null });
  });

  it('says it at the next stop when a failed start found the change and nobody heard that answer', () => {
    const m = machine();
    // The start fails after it had made the fixture: its own clean-up compared the entries, then removed the folder with the record.
    const failed = `{"status":"failed","reason":"Chrome for Testing could not be fetched into the fixture","processGone":true,"folderGone":true,"nodeId":"${NODE_ID}","installedRelayUnchanged":false}`;
    spawnSync('bash', ['-c', `printf 'placeholder-token\\n' | bash "$1" devapp-worker-start 9500 49791 ${WORKER_START_ID} - 100.64.0.7 >&-`, 'start', join(m.base, 'remote-run.sh')], {
      encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: join(m.root, 'mnt'), FAKE_LOG: join(m.root, 'powershell.log'), WSLENV: '', AIO_WINWORKER_START_SECONDS: '30', FAKE_START_RESULT: failed },
    });
    expect(m.calls()).toContain('action=start');
    expect(existsSync(verdict(m))).toBe(true);
    expect(resultOf(m.run(['devapp-worker-stop', '9500'], '', { FAKE_STOP_RESULT: UNKNOWN }).stdout)).toMatchObject({ nodeId: NODE_ID, installedRelayUnchanged: false });
    expect(existsSync(verdict(m))).toBe(false);
    // Heard, the failed start's answer is not repeated by the next stop.
    const heard = m.run(['devapp-worker-start', '9500', '49791', WORKER_START_ID, '-', '100.64.0.7'], 'placeholder-token\n', { FAKE_START_RESULT: failed });
    expect(resultOf(heard.stdout)).toMatchObject({ status: 'failed', installedRelayUnchanged: false });
    expect(existsSync(verdict(m))).toBe(false);
    expect(resultOf(m.run(['devapp-worker-stop', '9500'], '', { FAKE_STOP_RESULT: UNKNOWN }).stdout)).toMatchObject({ installedRelayUnchanged: null });
  });

  it('never blames a later worker on the port for an earlier one\'s change that nobody heard', () => {
    const m = machine();
    const later = 'cccccccc-1111-4222-8333-dddddddddddd';
    spawnSync('bash', ['-c', `bash "$1" devapp-worker-stop 9500 >&-`, 'stop', join(m.base, 'remote-run.sh')], {
      encoding: 'utf8', env: { ...process.env, AIO_WINDOWS_MOUNT: join(m.root, 'mnt'), FAKE_LOG: join(m.root, 'powershell.log'), WSLENV: '', FAKE_STOP_RESULT: CHANGED },
    });
    expect(existsSync(verdict(m))).toBe(true);
    const started = m.run(['devapp-worker-start', '9500', '49791', WORKER_START_ID, '-', '100.64.0.7'], 'placeholder-token\n', { FAKE_START_RESULT: `{"status":"ready","joined":false,"nodeId":"${later}"}` });
    expect(resultOf(started.stdout)).toMatchObject({ status: 'ready', nodeId: later });
    expect(resultOf(m.run(['devapp-worker-stop', '9500'], '', { FAKE_STOP_RESULT: UNKNOWN }).stdout)).toMatchObject({ nodeId: later, installedRelayUnchanged: null });
  });
});

describe('remote-run.sh devapp-worker-linux-space', () => {
  it('asks the Windows side to read or set the switch for that port only, and passes its answer on', () => {
    const { run, calls } = machine();
    for (const wanted of ['status', 'off', 'on']) {
      const ran = run(['devapp-worker-linux-space', '9500', wanted]);
      expect(ran.status, wanted).toBe(0);
      expect(resultOf(ran.stdout)).toMatchObject({ status: 'linux-space', testRuns: wanted !== 'off' });
      expect(calls()).toContain(`action=linux-space-${wanted}\n`);
    }
    // No token or key goes with it, and it never asks for a stop (which would remove the folder).
    expect(calls()).not.toContain('token-present=yes');
    expect(calls()).not.toContain('action=stop');
    expect(lastOf(calls(), 'checks-key')).toBe('');
  });

  it('refuses another switch or a port that is not a debugging port, and says so when this computer has no Windows side', () => {
    const { run, calls } = machine();
    for (const args of [['9500'], ['9500', 'paused'], ['9500', 'OFF'], ['9500', 'off on'], ['abc', 'off'], ['80', 'off'], ['09500', 'off']]) {
      expect(run(['devapp-worker-linux-space', ...args]).status, args.join(' ')).toBe(4);
    }
    expect(calls()).toBe('');
    expect(resultOf(machine(false).run(['devapp-worker-linux-space', '9500', 'off']).stdout)).toMatchObject({ status: 'failed', reason: expect.stringContaining('no Windows side') });
  });
});

/** The part of the Windows script that reads and sets the switch, and the lines that write the config it edits. */
function linuxSpaceParts() {
  const text = readFileSync(SCRIPT, 'utf8');
  const block = text.slice(text.indexOf('if ($Action -cmatch "^linux-space-'), text.indexOf('# A held worker is only its processes ended'));
  const writer = text.split('\n').filter(line => line.startsWith('  $machine = [ordered]@{') || line.startsWith('  [IO.File]::WriteAllText("$checksDir\\config.json"'));
  return { block, writer };
}

/** What a job on the worker would do with that config: a full run, and whether checks still have a machine. */
function jobRoute(dir: string) {
  const env = { AIO_REMOTE_CHECKS_DIR: dir };
  const config = readConfig(env);
  const full = decideRoute({ args: [], env, root: 'C:\\Temp\\home\\queue-worktrees\\queue\\job', config, platform: 'win32' });
  return { full, checkMachines: machinesFor(config, 'checks').length };
}

describe('what the switch does to a job on that worker (the real route.js, as Windows)', () => {
  // The fields the Windows script writes; the real-PowerShell test below checks the file it actually writes.
  const written = { host: 'aio-lt-linux-space', label: "the Windows PC's Linux space", sshConfig: 'C:\\Temp\\ssh_config', ssh: 'C:\\ssh.exe', queueChecks: true };
  const folderWith = (config: object) => {
    const dir = mkdtempSync(join(tmpdir(), 'winworker-route-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
    return dir;
  };

  it('stops a full run with a plain reason when switched off, while checks still have the Linux space', () => {
    expect(jobRoute(folderWith({ ...written, testRuns: false }))).toEqual({
      full: { kind: 'stop', reason: "test runs are turned off for the Windows PC's Linux space" }, checkMachines: 1,
    });
  });

  it('sends a full run to the Linux space when switched on', () => {
    expect(jobRoute(folderWith({ ...written, testRuns: true }))).toMatchObject({ full: { kind: 'remote' }, checkMachines: 1 });
  });
});

// Only where there is a real Windows side (the PC's Linux space): the new block, run by the real PowerShell on a folder
// standing in for a worker's, holding the config the script's own lines write.
describe.skipIf(!existsSync(REAL_POWERSHELL))('the Linux space switch under the real PowerShell', () => {
  const temp = existsSync(REAL_POWERSHELL) ? spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-Command', '[IO.Path]::GetTempPath()'), { encoding: 'utf8', input: '' }).stdout.trim() : '';
  const here = temp ? `/mnt/${temp[0]!.toLowerCase()}/${temp.slice(3).replace(/\\/g, '/')}` : '';

  function fixture(parts: { worker: boolean; checks: boolean }) {
    const folder = `aio-linux-space-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
    const root = join(here, folder);
    dirs.push(root);
    mkdirSync(join(root, 'home'), { recursive: true });
    mkdirSync(join(root, 'remote-checks'));
    if (parts.worker) writeFileSync(join(root, 'home', 'worker-node.json'), '{}');
    const ps = (name: string, body: string) => {
      const file = join(here, `${folder}-${name}.ps1`);
      writeFileSync(file, `$ErrorActionPreference = "Stop"\n$root = "${temp}${folder}"\n${body}\n`);
      try {
        return spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', `${temp}${folder}-${name}.ps1`), { encoding: 'utf8', input: '' }).stdout.replace(/\r/g, '').trim();
      } finally {
        rmSync(file, { force: true });
      }
    };
    if (parts.checks) {
      ps('write', ['$checksDir = "$root\\remote-checks"', '$sshProgram = "C:\\ssh.exe"', '$utf8 = New-Object Text.UTF8Encoding $false', ...linuxSpaceParts().writer].join('\n'));
    }
    const ask = (wanted: string) => JSON.parse(ps(wanted, `$Action = "linux-space-${wanted}"\nfunction Say($result) { Write-Output ($result | ConvertTo-Json -Compress) }\n${linuxSpaceParts().block}`)) as Record<string, unknown>;
    const config = () => JSON.parse(readFileSync(join(root, 'remote-checks', 'config.json'), 'utf8')) as Record<string, unknown>;
    return { root, ask, config, ps };
  }

  // Junctions and hard links need no administrator rights, so both can be planted for real.
  it.each([['the worker folder', ''], ['its home', '\\home'], ['its test-machine folder', '\\remote-checks']])(
    'refuses, writing nothing, when %s is a junction leading elsewhere',
    (_name, linked) => {
      const worker = fixture({ worker: true, checks: true });
      const outside = `${worker.root}-outside`;
      dirs.push(outside);
      worker.ps('link', [`Move-Item -LiteralPath "$root${linked}" -Destination "$root-outside"`, `$null = New-Item -ItemType Junction -Path "$root${linked}" -Target "$root-outside"`].join('\n'));
      const moved = linked === '\\home' ? join(worker.root, 'remote-checks') : join(outside, linked ? '' : 'remote-checks');
      const before = readFileSync(join(moved, 'config.json'), 'utf8');
      for (const wanted of ['status', 'off']) {
        expect(worker.ask(wanted), wanted).toEqual({ status: 'failed', reason: expect.stringContaining('link that leads elsewhere') });
      }
      expect(readFileSync(join(moved, 'config.json'), 'utf8')).toBe(before);
      expect(readdirSync(moved)).toEqual(['config.json']);
    },
    120_000,
  );

  it('refuses, reading and writing nothing, when the config is a hard link to a file elsewhere', () => {
    const worker = fixture({ worker: true, checks: true });
    const outside = `${worker.root}-outside.json`;
    dirs.push(outside);
    worker.ps('link', [
      'Move-Item -LiteralPath "$root\\remote-checks\\config.json" -Destination "$root-outside.json"',
      '$null = New-Item -ItemType HardLink -Path "$root\\remote-checks\\config.json" -Target "$root-outside.json"',
    ].join('\n'));
    const before = readFileSync(outside, 'utf8');
    for (const wanted of ['status', 'off', 'on']) {
      expect(worker.ask(wanted), wanted).toEqual({ status: 'failed', reason: expect.stringContaining('link that leads elsewhere') });
    }
    expect(readFileSync(outside, 'utf8')).toBe(before);
    expect(readdirSync(join(worker.root, 'remote-checks'))).toEqual(['config.json']);
  }, 120_000);

  it('does not write through a part-written file that is really another file', () => {
    const worker = fixture({ worker: true, checks: true });
    const outside = `${worker.root}-outside.json`;
    dirs.push(outside);
    writeFileSync(outside, 'keep me');
    worker.ps('link', '$null = New-Item -ItemType HardLink -Path "$root\\remote-checks\\config.json.next" -Target "$root-outside.json"');
    expect(worker.ask('off')).toMatchObject({ status: 'linux-space', testRuns: false });
    expect(readFileSync(outside, 'utf8')).toBe('keep me');
    expect(readdirSync(join(worker.root, 'remote-checks'))).toEqual(['config.json']);
  }, 120_000);

  it('leaves no part-written file behind when the config cannot be replaced', () => {
    const worker = fixture({ worker: true, checks: true });
    const before = readFileSync(join(worker.root, 'remote-checks', 'config.json'), 'utf8');
    // Held open for reading and writing but not deleting, as another program might, so the replace fails.
    const held = JSON.parse(worker.ps('held', [
      '$held = [IO.File]::Open("$root\\remote-checks\\config.json", [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)',
      'function Say($result) { Write-Output ($result | ConvertTo-Json -Compress) }',
      '$Action = "linux-space-off"',
      `try { ${linuxSpaceParts().block} } finally { $held.Dispose() }`,
    ].join('\n'))) as Record<string, unknown>;
    expect(held).toEqual({ status: 'failed', reason: expect.stringContaining('could not be read or written') });
    expect(readFileSync(join(worker.root, 'remote-checks', 'config.json'), 'utf8')).toBe(before);
    expect(readdirSync(join(worker.root, 'remote-checks'))).toEqual(['config.json']);
    // Released, the same action works.
    expect(worker.ask('off')).toMatchObject({ status: 'linux-space', testRuns: false });
  }, 120_000);

  it('switches only the test runs off and back on, in the file the job reads', () => {
    const worker = fixture({ worker: true, checks: true });
    const fresh = worker.config();
    expect(worker.ask('status')).toMatchObject({ status: 'linux-space', testRuns: true, label: "the Windows PC's Linux space" });
    expect(worker.config()).toEqual(fresh);
    expect(worker.ask('off')).toMatchObject({ status: 'linux-space', testRuns: false });
    expect(worker.config()).toEqual({ ...fresh, testRuns: false });
    expect(jobRoute(join(worker.root, 'remote-checks')).full).toEqual({ kind: 'stop', reason: "test runs are turned off for the Windows PC's Linux space" });
    // A second off is harmless, and no part-written file is left behind.
    expect(worker.ask('off')).toMatchObject({ testRuns: false });
    expect(readdirSync(join(worker.root, 'remote-checks'))).toEqual(['config.json']);
    expect(worker.ask('on')).toMatchObject({ status: 'linux-space', testRuns: true });
    expect(worker.config()).toEqual({ ...fresh, testRuns: true });
    expect(jobRoute(join(worker.root, 'remote-checks')).full.kind).toBe('remote');
  }, 120_000);

  it('refuses, writing nothing, with no worker on the port or a worker made without remote checks', () => {
    const gone = fixture({ worker: false, checks: false });
    expect(gone.ask('off')).toEqual({ status: 'failed', reason: 'there is no worker here for that port' });
    const plain = fixture({ worker: true, checks: false });
    expect(plain.ask('off')).toMatchObject({ status: 'failed', reason: expect.stringContaining('not started with --remote-checks') });
    expect(readdirSync(join(plain.root, 'remote-checks'))).toEqual([]);
  }, 120_000);
});

describe('the Windows worker script text', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  const script = /^WINWORKER_PS='\n([\s\S]*?)\n'$/m.exec(text)![1]!;

  it('holds no single quote, which would end the string it is sent in', () => {
    expect(script).not.toContain("'");
  });

  it('writes the remote-checks config in the worker\'s own folder, proves the key, and points only the worker at it', () => {
    // Everything it reads from the Linux side is checked again here, before it reaches a file.
    expect(script).toContain('$checksKey -notmatch "^[A-Za-z0-9+/=]{1,4000}$"');
    expect(script).toContain('$checksHostKey -notmatch "^ssh-ed25519 [A-Za-z0-9+/=]{1,200}$"');
    expect(script).toContain('$checksUser -notmatch "^[a-z_][a-z0-9_-]{0,31}$"');
    // Every file is under the worker's folder, which the stop removes; the PC user's real profile is never written.
    expect(script).toContain('$checksDir = "$root\\remote-checks"');
    expect(script).not.toMatch(/USERPROFILE|\.ai-orchestrator|\$HOME/);
    expect(script).toContain('$env:AIO_REMOTE_CHECKS_DIR = "$root\\remote-checks"');
    // The key is for its owner alone and is proved before the worker starts.
    expect(script).toContain('icacls.exe $keyFile /inheritance:r /grant:r');
    expect(script).toContain('echo aio-remote-checks-ok');
    expect(script).toContain('StrictHostKeyChecking yes');
    // A running worker is only joined when it has (or lacks) a config as this start wants.
    expect(script).toContain('$haveChecks -eq $wantChecks');
    // The label a run prints (the originating check expects "the Windows PC's Linux space").
    expect(script).toContain('label = ("the Windows PC" + [char]39 + "s Linux space")');
  });

  it('has a hold and a resume that keep the folder, and a start that installs the stand-in in the worker\'s own command folder only', () => {
    expect(script).toContain('$Action -eq "hold" -or $Action -eq "resume"');
    // Hold and resume never call Stop-Fixture, the only thing that removes the folder.
    const holdResume = script.slice(script.indexOf('if ($Action -eq "hold" -or'), script.indexOf('if ($Action -ne "start")'));
    expect(holdResume).not.toContain('Stop-Fixture');
    expect(holdResume).toContain('Stop-OwnProcesses');
    // The isolated worker searches home\bin before every installed CLI itself; the PATH is not changed (Harness looks in
    // the usual install folders before PATH, so a PATH entry lost to the real claude in the round 3 probe).
    expect(script).toContain('$bin = "$root\\home\\bin"');
    expect(script).not.toMatch(/\$env:Path\s*=/);
    // Harness runs the script a .cmd names directly, so the launcher sets nothing; the settings file beside it does.
    expect(script).toContain('[IO.File]::WriteAllText("$bin\\claude.cmd", "@echo off`r`n`"$node`" `"$bin\\claude-stand-in.js`" %*`r`n", $utf8)');
    expect(script).toContain('"$bin\\claude-stand-in.json", ([ordered]@{ mode = "work"; workSeconds = [int]$standInSeconds }');
    expect(script).not.toContain('AIO_STAND_IN_MODE');
    // The stand-in is checked again on the Windows side before it reaches a file.
    expect(script).toContain('[Convert]::FromBase64String($standIn)');
    // A stand-in worker runs the worker program built from the caller's checkout, put over the installed one; the installed one is not trusted to have the isolation.
    expect(script).toContain('[string]$Bundle = ""');
    expect(script).toContain('$program = [IO.File]::Create("$root\\dist\\worker-agent\\index.js")');
    expect(script).toContain('$haveBundle -ceq $bundleHash');
    expect(script).toContain('a stand-in worker, a test browser and a checkout program need the worker program built from the checkout');
    // With the stand-in the worker keeps its sign-ins in its own home (never this computer's real Claude or Codex accounts).
    // A test-browser-only worker is isolated too: its start-up capability and sign-in checks must not read the PC's real accounts.
    expect(script).toContain('if ($wantStandIn -ne "" -or $wantBrowser) { $settings["isolatedProviderState"] = $true }');
    // A running worker is only joined when its isolation matches what was asked for.
    expect(script).toContain('$haveIsolated -eq ($wantStandIn -ne "" -or $wantBrowser)');
    expect(script).toMatch(/standInSeconds -notmatch "\^\[1-9\]\[0-9\]\{0,3\}\$"/);
  });

  it('gives a test browser its own registry entry and removes only that', () => {
    // The real workers' names are read (before and after) and never written or removed.
    expect(script).toContain('function Read-RealRelay');
    // A refused read is never "absent": only a missing entry or manifest is, so two refused reads cannot compare equal.
    // The same holds for the comparison over it and the read of the saved copy (Read-RelayBaseline), which only a missing file empties.
    const relayReads = script.slice(script.indexOf('function Read-RealRelay'), script.indexOf('function Own-HostKeys'));
    expect(relayReads).not.toContain('SilentlyContinue');
    expect(relayReads).not.toContain('Test-Path');
    const readRealRelay = script.slice(script.indexOf('function Read-RealRelay'), script.indexOf('function Test-RealRelayUnchanged'));
    expect(readRealRelay.match(/catch \[System\.Management\.Automation\.ItemNotFoundException\]/g)).toHaveLength(2);
    const readBaseline = script.slice(script.indexOf('function Read-RelayBaseline'), script.indexOf('function Own-HostKeys'));
    expect(readBaseline).toContain('-ErrorAction Stop');
    // Every comparison goes through the check that says $null, never true, when a read was refused; a start that needs the
    // baseline fails when it cannot be read.
    expect(script.match(/\[string\]::Equals\(\(Read-RealRelay\), \[string\]\$baseline, \[StringComparison\]::Ordinal\)/g)).toHaveLength(1);
    expect(script).not.toMatch(/\(Read-RealRelay\) -c?eq/);
    expect(script).toContain('installedRelayUnchanged = (Test-RealRelayUnchanged $realRelayBefore)');
    expect(script).toContain('try { $realRelayBefore = Read-RealRelay } catch { if ($wantBrowser -or $wantCheckout) { Fail (');
    expect(script).toContain('$realHostNames = @("com.ai_orchestrator.browser_gateway", "com.ai_orchestrator.browser_gateway_relay", "com.ai_orchestrator.browser_gateway_relay_home_base")');
    expect(script).not.toMatch(/Remove-Item[^\n]*\$realHostNames/);
    expect(script).not.toMatch(/(?:New-Item|Set-Item|New-ItemProperty|Set-ItemProperty|reg(?:\.exe)? )[^\n]*\$nativeHosts/);
    // The one removal of registry entries goes through Own-HostKeys (tested below under the real PowerShell).
    const removals = script.split('\n').filter(line => /Remove-Item -LiteralPath \$key\.PSPath/.test(line));
    expect(removals).toHaveLength(1);
    expect(script).toContain('foreach ($key in (Own-HostKeys))');
    // A failed read is never "none left": only a missing NativeMessagingHosts folder is empty, other read errors are thrown,
    // and the stop counts the entry gone only when the read after the removal succeeded.
    const ownHostKeys = script.slice(script.indexOf('function Own-HostKeys'), script.indexOf('function OwnProcesses'));
    const namedHostKeys = script.slice(script.indexOf('function Named-HostKeys'), script.indexOf('function Own-HostKeys'));
    expect(ownHostKeys).not.toContain('SilentlyContinue');
    expect(namedHostKeys).not.toContain('SilentlyContinue');
    expect(ownHostKeys).toContain('@(Named-HostKeys $name | Where-Object {');
    expect(namedHostKeys).toContain('catch [System.Management.Automation.ItemNotFoundException] { return @() }');
    // The value is read as the worker reads it: unexpanded, and only a plain-text (REG_SZ) one can be its own. Get-ItemProperty
    // would hand back an expandable value already expanded, with no word of its type.
    expect(ownHostKeys).not.toContain('Get-ItemProperty');
    expect(ownHostKeys).toContain('$value = $_.GetValue("", $null, "DoNotExpandEnvironmentNames")');
    expect(ownHostKeys).toContain('if ($null -eq $value -or $_.GetValueKind("").ToString() -ne "String") { return $false }');
    // Gone means no entry at all under its name is left, one it did not take as its own included.
    expect(script).toMatch(/\$registryGone = \$false\n  try \{\n    foreach \(\$key in \(Own-HostKeys\)\)[^\n]*\n    \$registryGone = \(\(Named-HostKeys \(Own-HostName\)\)\.Count -eq 0\)\n  \} catch \{ \$null = \$_ \}/);
    // Names and values are compared character for character: PowerShell -eq ignores a soft hyphen or a zero-width joiner, and a
    // path made full loses trailing dots, so either would take an entry the worker calls another one.
    expect(ownHostKeys).not.toMatch(/(?:PSChildName|\$value|\$manifest|\$resolved|\$own)\s+-(?:i|c)?(?:eq|ne)\b|GetFullPath|Trim\(/);
    expect(ownHostKeys).toContain('if (-not [string]::Equals([string]$_.PSChildName, $name, [StringComparison]::Ordinal)) { return $false }');
    expect(ownHostKeys).toContain('[string]::Equals([string]$value, $own, [StringComparison]::Ordinal) })');
    // A ready answer names the entries; a test-browser start that cannot read them fails (and is undone) instead.
    expect(script).toContain('catch { if ($wantBrowser) { Fail ("the test browser registry entry could not be read: " + $_.Exception.Message) }; return @() }');
    expect(script.match(/hostKeys = @\(Own-HostKeyNames\)/g)).toHaveLength(2);
    // The entry belongs to the folder: a stop is not clean while it is there, and says whether the real entries changed.
    expect(script).toContain('folderGone = ((-not (Test-Path -LiteralPath $root)) -and $registryGone)');
    expect(script).toContain('installedRelayUnchanged = $unchanged');
    // The folder holds the node id and the real workers' baseline a retry needs, so it is removed only once the processes and the
    // entry are confirmed gone; a start never makes a worker over a folder that is still there.
    const stopFixture = script.slice(script.indexOf('function Stop-Fixture'), script.indexOf('function Start-Worker'));
    expect(stopFixture).toMatch(/if \(\$processGone -and \$registryGone -and -not \$relayUnread\) \{\n {4}for \(\$try = 0; [^\n]*\n {6}try \{ Remove-Item -LiteralPath \$root -Recurse -Force/);
    // The real workers' entries are read before the folder goes, and a read Windows refused keeps the folder and its baseline.
    expect(stopFixture.indexOf('$unchanged = Test-RealRelayUnchanged $before')).toBeLessThan(stopFixture.indexOf('Remove-Item -LiteralPath $root'));
    expect(stopFixture).toContain('$relayUnread = $baselineUnread -or ($before -and ($null -eq $unchanged))');
    // The saved copy is read in one place, where only a missing file is "none": a refused read is never taken for no baseline.
    expect(script.match(/real-relay\.before"/g)).toHaveLength(2);
    expect(script.slice(script.indexOf('function Read-RelayBaseline'), script.indexOf('function Own-HostKeys'))).toContain('catch [System.Management.Automation.ItemNotFoundException] { return "" }');
    expect(stopFixture).toContain('try { $before = Read-RelayBaseline } catch { $baselineUnread = $true }');
    expect(script).toContain('if ($gone.relayUnread) { $answer["reason"] = "Windows refused reading the browser registrations of the real workers');
    expect(stopFixture.match(/Remove-Item -LiteralPath \$root/g)).toHaveLength(1);
    expect(script).toMatch(/\$replaced = Stop-Fixture\n(?:#[^\n]*\n)*if \(Test-Path -LiteralPath \$root\) \{ Fail "an earlier worker for this port could not be confirmed removed[^\n]*\n\$replacedNodeId = \$replaced\.nodeId\n/);
    // The node of the worker a start ended is named in every answer after that, failed or ready, for the caller to revoke.
    expect(script).toContain('$replacedNodeId = $null\nfunction Fail($reason) {');
    expect(script.match(/replacedNodeId = \$replacedNodeId/g)).toHaveLength(2);
    // Hold and resume never touch the registry.
    const holdResume = script.slice(script.indexOf('if ($Action -eq "hold" -or'), script.indexOf('if ($Action -ne "start")'));
    expect(holdResume).not.toMatch(/Own-HostKeys|nativeHosts/);
  });

  // Runs only the rule for whose registry entry it is, on stand-in entries: no real registry entry is read.
  it.skipIf(!existsSync(REAL_POWERSHELL))('takes as its own only the entry exactly as its worker registers it: that name, a plain-text value naming that manifest file', async () => {
    // Both come from the worker's own code, with Windows paths.
    vi.resetModules();
    vi.doMock('node:path', () => ({ ...win32, default: win32 }));
    const { workerTestBrowserNativeMessagingDir, workerTestBrowserRelayHostName } = await import('../../src/worker-agent/worker-home');
    const { browserExtensionNativeHostPaths } = await import('../../src/main/browser-gateway/browser-extension-native-runtime');
    vi.doUnmock('node:path');
    vi.resetModules();
    const root = 'C:\\Users\\Some PC\\AppData\\Local\\Temp\\aio-lt-winworker-8443';
    // The worker's home is the marker's text made absolute (resolveWorkerHome), and the marker holds "$root\\home".
    const home = win32.resolve(`${root}\\home`);
    const hostName = workerTestBrowserRelayHostName(home);
    const { manifestPath } = browserExtensionNativeHostPaths({ userDataPath: home, chromeNativeMessagingDir: workerTestBrowserNativeMessagingDir(home), hostName });
    const otherName = `${hostName.slice(0, -12)}${'0'.repeat(12)}`;
    // Each stand-in is a registry key as Get-ChildItem gives it: its default value (null when it has none, as Windows says) and
    // that value's type. The worker reads any type but REG_SZ ("String") as someone else's entry, an expandable one included.
    // A soft hyphen or a zero-width joiner in the folder or the name, a trailing dot on a folder and spaces around the path are
    // all another entry to the worker (verification round 2 found the first two taken here).
    const softHyphen = manifestPath.replace('\\home\\', '\\ho\u00adme\\');
    const joiner = manifestPath.replace('\\test-browser\\', '\\test-\u200dbrowser\\');
    const entries: [name: string, manifest: string | null, kind: string][] = [
      [hostName, manifestPath, 'String'], [hostName, manifestPath.toUpperCase(), 'String'],
      [hostName, `${root}\\foreign-manifest.json`, 'String'], [hostName, `${manifestPath}\\..\\other.json`, 'String'],
      [hostName, 'D:\\elsewhere\\host.json', 'String'], [hostName, '', 'String'], [hostName, null, 'String'],
      [hostName, manifestPath, 'ExpandString'], [hostName, manifestPath, 'MultiString'],
      [otherName, manifestPath, 'String'], ['com.ai_orchestrator.browser_gateway_relay', manifestPath, 'String'],
      [hostName, softHyphen, 'String'], [hostName, joiner, 'String'], [hostName, manifestPath.replace('\\home\\', '\\home.\\'), 'String'],
      [hostName, ` ${manifestPath} `, 'String'], [hostName.replace('_test_', '_te\u00adst_'), manifestPath, 'String'],
      [hostName.toUpperCase(), manifestPath, 'String'],
    ];
    const rule = script.slice(script.indexOf('function Own-HostName'), script.indexOf('# Only processes that run something in this fixture'));
    const list = entries.map(([name, manifest, kind], at) => `@{ PSChildName = "${name}"; PSPath = "${at}"; Manifest = ${manifest === null ? '$null' : `"${manifest}"`}; Kind = "${kind}" }`).join(', ');
    // Only the unexpanded read is answered, and the type of a value that is not there cannot be asked, as on Windows.
    const key = '$entries = @(' + list + ') | ForEach-Object { $entry = [pscustomobject]$_\n'
      + '  $entry | Add-Member ScriptMethod GetValue { param($name, $default, $options) if ($name -ne "" -or $options -ne "DoNotExpandEnvironmentNames") { throw "not the default value, unexpanded" }; $this.Manifest }\n'
      + '  $entry | Add-Member ScriptMethod GetValueKind { param($name) if ($null -eq $this.Manifest) { throw "no value" }; $this.Kind }\n'
      + '  $entry }\n';
    const program = `$ErrorActionPreference = "Stop"\n$root = "${root}"\n$nativeHosts = "none"\n${key}`
      + 'function Get-ChildItem { $entries }\n'
      + `${rule}\nWrite-Output ("OWN " + ((Own-HostKeys | ForEach-Object { $_.PSPath }) -join ","))\n`
      + 'Write-Output ("NAMED " + ((Named-HostKeys (Own-HostName) | ForEach-Object { $_.PSPath }) -join ","))\n';

    const ran = spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')), { encoding: 'utf8', input: '' });

    // Only the entry exactly as the worker writes it, which is also the only one the worker's own clean-up takes as its own.
    expect(ran.stdout).toMatch(/^OWN 0\r?$/m);
    for (const taken of /^OWN (.*?)\r?$/m.exec(ran.stdout)![1]!.split(',').map(Number)) {
      const [name, manifest, kind] = entries[taken]!;
      expect(name === hostName && kind === 'String' && manifest !== null && manifest === manifestPath, String(taken)).toBe(true);
    }
    // Whether any entry is left goes by the name alone, as Windows finds keys (case aside), so one not taken still keeps the stop unclean.
    expect(ran.stdout).toMatch(/^NAMED 0,1,2,3,4,5,6,7,8,11,12,13,14,16\r?$/m);
  });

  it('joins a repeated browser-only start instead of replacing it, and answers a join with the same facts as a fresh start', () => {
    // The build hash is recorded for every start that was sent a build, not only the stand-in one, so the join test can match it.
    expect(script).toContain('if ($bundleHash -ne "") { [IO.File]::WriteAllText("$root\\bundle.sha256", $bundleHash, $utf8) }');
    const standIn = script.slice(script.indexOf('if ($standIn -ne "") {\n  # The own command folder'), script.indexOf('# Whatever the build was sent for'));
    expect(standIn).not.toContain('bundle.sha256');
    // The joined answer carries the host entries and the real-entries check that a browser start requires.
    const joined = script.slice(script.indexOf('$joinUnchanged = $null'), script.indexOf('$replaced = Stop-Fixture'));
    expect(joined).toContain('hostKeys = @(Own-HostKeyNames)');
    expect(joined).toContain('try { $joinUnchanged = Test-RealRelayUnchanged (Read-RelayBaseline) } catch { $null = $_ }');
    expect(joined).toContain('installedRelayUnchanged = $joinUnchanged');
  });

  it('ends the test browser with the fixture\'s other processes, and fetches only the pinned Chrome for Testing into the fixture', () => {
    expect(script).toContain('$_.Name -eq "chrome.exe"');
    expect(script).toContain('"@puppeteer/browsers@3.3.2" install "chrome@159.0.8154.59" --path "$root\\cft"');
    // A browser anywhere else (the PC user\'s own Chrome included) is refused, not used.
    expect(script).toContain('$chromeExe.StartsWith("$root\\cft\\", [StringComparison]::OrdinalIgnoreCase)');
    // The extension is the one sent from the checkout, never the installed worker one, and it is part of the build a join must match.
    expect(script).toContain('Copy-Tree $Extension "$root\\resources\\browser-extension" @()');
    expect(script).not.toContain('$installed\\resources\\browser-extension');
    expect(script).toContain('[string]$Extension = "", [string]$ExtensionHash = ""');
    expect(script).toContain('$ExtensionHash -cnotmatch "^[0-9a-f]{64}$"');
    expect(script).toContain('$bundleHash = "$bundleHash $ExtensionHash"');
    expect(script.match(/extensionSha256 = \$ExtensionHash/g)).toHaveLength(2);
    // The config switches on the worker\'s own browser and relay, with no legacy-name registration, and is written to the file only.
    expect(script).toContain('$settings["extensionRelay"] = [ordered]@{ enabled = $true; legacyNameRegistration = $false; testBrowserPath = $chromeExe; testBrowserSharedTab = $true }');
    expect(script).toContain('$haveBrowser -eq $wantBrowser');
    // Only the exact option value turns it on.
    expect(script).toContain('$browserFlag -ne "" -and $browserFlag -ne "1"');
  });

  it('joins over wss with the copy\'s authority kept in the worker\'s own folder and trusted by its process only, changing no store of the computer', () => {
    // Everything it reads from the Linux side is checked again here: one valid authority certificate, base64, for a copy on another computer.
    expect(script).toContain('$tlsCa -notmatch "^[A-Za-z0-9+/=]{100,12000}$"');
    expect(script).toContain('$tlsText -notmatch "^-----BEGIN CERTIFICATE-----"');
    expect(script).toContain('([regex]::Matches($tlsText, "-----BEGIN ")).Count -ne 1');
    expect(script).toContain('X509BasicConstraintsExtension');
    expect(script).toContain('a verified link is only for a copy on another computer');
    // The scheme follows the request, and the config and the answer say what was joined.
    expect(script).toContain('$scheme = if ($wantTls) { "wss" } else { "ws" }');
    expect(script).toContain('coordinatorUrl = "${scheme}://${coordinatorHost}:$CoordinatorPort"');
    expect(script).toContain('tls = $wantTls; tlsEnforced = $wantTls; coordinatorUrl = $settings.coordinatorUrl');
    // The authority sits under the worker folder (every removal route takes it) and is trusted through the worker process environment alone.
    expect(script).toContain('[IO.File]::WriteAllBytes("$root\\tls\\ca.pem", $tlsBytes)');
    expect(script.match(/\$env:NODE_EXTRA_CA_CERTS = "\$root\\tls\\ca\.pem"/g)).toHaveLength(3);
    // The worker never inherits a setting that turns the certificate check off, and the start proves the check holds before it starts the worker.
    expect(script).toContain('Remove-Item -LiteralPath Env:NODE_TLS_REJECT_UNAUTHORIZED');
    expect(script).toContain('$linkProblem = Test-VerifiedLink $coordinatorHost $CoordinatorPort');
    expect(script).toContain('a connection without the authority was not refused, so this computer does not enforce the certificate check');
    // A worker already running is joined only when that proof holds again now.
    expect(script).toContain('-not (Test-VerifiedLink $CoordinatorHost $CoordinatorPort)');
    // A running worker is joined only when its scheme and its authority are the ones asked for.
    expect(script).toContain('"${scheme}://${CoordinatorHost}:$CoordinatorPort"');
    expect(script).toContain('$haveTlsHash -ieq $tlsHash');
    // No certificate store of this computer, and no machine-wide setting, is ever touched.
    expect(script).not.toMatch(/Import-Certificate|certutil|X509Store|Cert:\\|LocalMachine|SetEnvironmentVariable|\[Environment\]::Set/i);
  });

  it('finds the installed worker under either task name Harness gives it, never an update task', () => {
    // scripts/windows/worker-home.ps1: the default home keeps the plain name, any other home adds 8 hex digits.
    const pattern = /\$_\.TaskName -cmatch "([^"]+)"/.exec(script)![1]!;
    const names = new RegExp(pattern);
    expect(names.test('AI Orchestrator Worker')).toBe(true);
    expect(names.test('AI Orchestrator Worker cf69a5d1')).toBe(true);
    expect(names.test('AI Orchestrator Worker Update')).toBe(false);
    expect(names.test('AI Orchestrator Worker cf69a5d1 Update')).toBe(false);
    expect(names.test('AI Orchestrator Remote Worker')).toBe(false);
  });

  // The Node program the certificate proof runs on Windows and the errors it accepts as "the certificate was refused": run here with
  // this computer's Node, so a dropped connection is shown not to count as proof (it once did, and passed a worker that skips the check).
  const hasLocalOpenssl = spawnSync('openssl', ['version'], { stdio: 'ignore' }).status === 0;
  describe.skipIf(!hasLocalOpenssl)('the certificate proof without the authority', () => {
    const probeJs = /\$probeText = @"\n([\s\S]*?)\n"@/.exec(script)![1]!;
    const accepted = new RegExp(/\$withoutResult\.error -notmatch "([^"]+)"/.exec(script)![1]!);

    async function answerOf(onConnection: 'untrusted-certificate' | 'drop'): Promise<{ error?: string; connected?: boolean }> {
      const dir = mkdtempSync(join(tmpdir(), 'winworker-probe-'));
      dirs.push(dir);
      spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'k.pem', '-out', 'c.pem', '-days', '1', '-subj', '/CN=localhost'], { cwd: dir, stdio: 'ignore' });
      writeFileSync(join(dir, 'probe.js'), probeJs);
      const server = onConnection === 'drop'
        ? createNetServer(socket => socket.destroy())
        : createTlsServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, socket => socket.end());
      server.on('tlsClientError', () => undefined);
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const env = { ...process.env };
        delete env['NODE_EXTRA_CA_CERTS'];
        delete env['NODE_TLS_REJECT_UNAUTHORIZED'];
        // Asynchronous: this process is the server, and a blocking spawn would leave it unable to answer.
        const child = spawn(process.execPath, [join(dir, 'probe.js'), '127.0.0.1', String((server.address() as AddressInfo).port)], { env, stdio: ['ignore', 'pipe', 'ignore'] });
        let text = '';
        child.stdout.on('data', chunk => { text += String(chunk); });
        await new Promise(done => child.on('close', done));
        return JSON.parse(text.trim());
      } finally {
        server.close();
      }
    }

    it('counts a certificate the computer does not trust as proof the check is on', async () => {
      const answer = await answerOf('untrusted-certificate');
      expect(answer.connected).toBeUndefined();
      expect(answer.error).toMatch(accepted);
    });

    it('does not count a dropped connection as proof, and says so', async () => {
      const answer = await answerOf('drop');
      expect(answer.connected).toBeUndefined();
      expect(answer.error).toBeTruthy();
      expect(answer.error).not.toMatch(accepted);
      expect(script).toContain('failed for a reason other than an untrusted certificate, so the certificate check is not proved');
    });
  });

  it('runs a checkout program only with the program, never joins another, and can say the real workers were left alone', () => {
    expect(script).toContain('$wantCheckout = $checkoutFlag -eq "1"');
    // The program must have arrived, and its hash is what stops a start joining a worker that runs something else.
    expect(script).toContain('if ($wantStandIn -ne "" -or $wantBrowser -or $wantCheckout) {');
    // It keeps the sign-ins of this computer: only a stand-in or a test browser isolates them.
    expect(script).toContain('if ($wantStandIn -ne "" -or $wantBrowser) { $settings["isolatedProviderState"] = $true }');
    expect(script).toContain('if ($wantBrowser -or $wantCheckout) { [IO.File]::WriteAllText("$root\\real-relay.before"');
    // Both answers, a fresh start and a joined one, say which it is.
    expect(script.match(/checkoutProgram = \$wantCheckout/g)).toHaveLength(2);
    // The installed program's commit stamp does not stay beside another program.
    expect(script.indexOf('Remove-Item -LiteralPath "$root\\dist\\worker-agent\\.source-commit"')).toBeGreaterThan(script.indexOf('[IO.File]::Create("$root\\dist\\worker-agent\\index.js")'));
  });

  // Only where there is a real Windows side (the PC's Linux space): a syntax-only parse, which runs nothing.
  it.skipIf(!existsSync(REAL_POWERSHELL))('parses with the real PowerShell parser, with no errors', () => {
    const dir = mkdtempSync(join(tmpdir(), 'winworker-parse-'));
    dirs.push(dir);
    // A file in Windows's own temp folder is the one place both sides can read.
    const temp = spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-Command', '[IO.Path]::GetTempPath()'), { encoding: 'utf8', input: '' }).stdout.trim();
    const here = `/mnt/${temp[0]!.toLowerCase()}/${temp.slice(3).replace(/\\/g, '/')}`;
    const name = `aio-parse-${process.pid}.ps1`;
    writeFileSync(join(here, name), script);
    try {
      const parsed = spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-Command',
        `$e = $null; $t = $null; [void][Management.Automation.Language.Parser]::ParseFile('${temp}${name}', [ref]$t, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message + ' at line ' + $_.Extent.StartLineNumber }; exit 1 }; 'parsed ok'`,
      ), { encoding: 'utf8', input: '' });
      expect(parsed.stdout.trim()).toBe('parsed ok');
    } finally {
      rmSync(join(here, name), { force: true });
    }
  });

  // Runs only the real-entries read of the worker script under the real PowerShell, with the registry read replaced by a
  // stand-in, so nothing of this computer's registry is read or written.
  it.skipIf(!existsSync(REAL_POWERSHELL))('never takes a read Windows refused for an absent entry, so refused reads never compare as unchanged', () => {
    const temp = spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-Command', '[IO.Path]::GetTempPath()'), { encoding: 'utf8', input: '' }).stdout.trim();
    const here = `/mnt/${temp[0]!.toLowerCase()}/${temp.slice(3).replace(/\\/g, '/')}`;
    const functions = script.slice(script.indexOf('function Read-RealRelay'), script.indexOf('function Own-HostKeys'));
    const manifest = `aio-relayread-${process.pid}.json`;
    writeFileSync(join(here, manifest), '{}');
    const name = `aio-relayread-${process.pid}.ps1`;
    // $mode picks what the stand-in registry answers: every entry missing, every read refused, or one entry naming a manifest
    // (present, then gone). "real" uses the real registry read on a key no one has, so only its own missing-key error is seen.
    writeFileSync(join(here, name), `param([string]$mode)
$ErrorActionPreference = "Stop"
$nativeHosts = "HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts"
if ($mode -eq "real") { $nativeHosts = "HKCU:\\Software\\aio-spec-absent-${process.pid}" }
$realHostNames = @("com.ai_orchestrator.browser_gateway", "com.ai_orchestrator.browser_gateway_relay", "com.ai_orchestrator.browser_gateway_relay_home_base")
if ($mode -ne "real") {
  function Get-ItemProperty([string]$LiteralPath, $ErrorAction) {
    if ($mode -eq "denied") { throw (New-Object System.Security.SecurityException "Requested registry access is not allowed.") }
    if ($mode -ne "missing" -and $LiteralPath.EndsWith("_relay")) { return [pscustomobject]@{ "(default)" = $(if ($mode -eq "gone") { "${temp}nothing-${manifest}" } else { "${temp}${manifest}" }) } }
    throw (New-Object System.Management.Automation.ItemNotFoundException "Cannot find path because it does not exist.")
  }
}
${functions}
try { $read = Read-RealRelay; Write-Output ("READ " + $read) } catch { Write-Output ("THROWN " + $_.Exception.GetType().Name) }
$baseline = "{}"
if ($mode -ne "denied") { $baseline = Read-RealRelay }
Write-Output ("UNCHANGED " + $(if ($null -eq (Test-RealRelayUnchanged $baseline)) { "null" } else { Test-RealRelayUnchanged $baseline }))
# A baseline that differs only by a soft hyphen, which PowerShell -ceq would call equal.
if ($mode -eq "missing") { Write-Output ("SOFT " + (Test-RealRelayUnchanged $baseline.Replace("absent", "ab$([char]0xAD)sent"))) }
`);
    const run = (mode: string) => spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', `${temp}${name}`, mode), { encoding: 'utf8', input: '' }).stdout;
    try {
      const allAbsent = '{"com.ai_orchestrator.browser_gateway":"absent","com.ai_orchestrator.browser_gateway_relay":"absent","com.ai_orchestrator.browser_gateway_relay_home_base":"absent"}';
      expect(run('real')).toContain(`READ ${allAbsent}`);
      const missing = run('missing');
      expect(missing).toContain('READ {"com.ai_orchestrator.browser_gateway":"absent","com.ai_orchestrator.browser_gateway_relay":"absent","com.ai_orchestrator.browser_gateway_relay_home_base":"absent"}');
      expect(missing).toContain('UNCHANGED True');
      expect(missing).toContain('SOFT False');
      const denied = run('denied');
      expect(denied).toContain('THROWN SecurityException');
      // A refused read against any baseline says nothing, which a start (requiring true) refuses and a stop keeps its folder for.
      expect(denied).toContain('UNCHANGED null');
      expect(run('present')).toMatch(/"com\.ai_orchestrator\.browser_gateway_relay":"[^"|]+\|[0-9A-F]{64}"/);
      expect(run('gone')).toMatch(/"com\.ai_orchestrator\.browser_gateway_relay":"[^"|]+\|"/);
    } finally {
      rmSync(join(here, name), { force: true });
      rmSync(join(here, manifest), { force: true });
    }
  });

  // Runs the stop of the worker script under the real PowerShell on a throwaway folder, with its process, registry and real-entries
  // reads replaced by stand-ins, so nothing of this computer is touched. Only the saved copy of the real entries is read for real.
  it.skipIf(!existsSync(REAL_POWERSHELL))('keeps the folder and its saved copy when Windows refuses reading that copy, and removes it otherwise', () => {
    const temp = spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-Command', '[IO.Path]::GetTempPath()'), { encoding: 'utf8', input: '' }).stdout.trim();
    const here = `/mnt/${temp[0]!.toLowerCase()}/${temp.slice(3).replace(/\\/g, '/')}`;
    const relay = script.slice(script.indexOf('function Read-RealRelay'), script.indexOf('function Own-HostKeys'));
    const stop = script.slice(script.indexOf('function Stop-Fixture'), script.indexOf('function Start-Worker'));
    const name = `aio-stopbaseline-${process.pid}.ps1`;
    const folder = `aio-stopbaseline-${process.pid}`;
    // $mode: "saved" has a readable copy that matches, "none" has no copy (a worker without a test browser), "denied" has a copy
    // that this script holds open with no sharing, so Windows itself refuses the read (a sharing violation, as when another program
    // holds the file).
    writeFileSync(join(here, name), `param([string]$mode)
$ErrorActionPreference = "Stop"
$root = "${temp}${folder}"
$null = New-Item -ItemType Directory -Force -Path $root
if ($mode -ne "none") { [IO.File]::WriteAllText("$root\\real-relay.before", "{}") }
${relay}
${stop}
function Read-RealRelay { return "{}" }
function Read-NodeId { return "node-1" }
function Stop-OwnProcesses { return $true }
function Own-HostKeys { return @() }
function Named-HostKeys($name) { return @() }
$held = $null
if ($mode -eq "denied") { $held = [IO.File]::Open("$root\\real-relay.before", "Open", "Read", "None") }
$gone = Stop-Fixture
if ($held) { $held.Close() }
Write-Output ("RESULT relayUnread=" + $gone.relayUnread + " folderGone=" + $gone.folderGone + " unchanged=" + $(if ($null -eq $gone.installedRelayUnchanged) { "null" } else { $gone.installedRelayUnchanged }) + " savedLeft=" + (Test-Path -LiteralPath "$root\\real-relay.before"))
Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
`);
    const run = (mode: string) => spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', `${temp}${name}`, mode), { encoding: 'utf8', input: '' });
    try {
      expect(run('saved').stdout).toContain('RESULT relayUnread=False folderGone=True unchanged=True savedLeft=False');
      // No copy at all is the real missing-file error, which is the only one read as no baseline.
      expect(run('none').stdout).toContain('RESULT relayUnread=False folderGone=True unchanged=null savedLeft=False');
      // A refused read keeps the folder, so the stop is not clean (folderGone false) and a later stop still has the copy.
      expect(run('denied').stdout).toContain('RESULT relayUnread=True folderGone=False unchanged=null savedLeft=True');
    } finally {
      rmSync(join(here, name), { force: true });
      rmSync(join(here, folder), { recursive: true, force: true });
    }
  });

  // Runs the wait of the worker script under the real PowerShell and Windows's own Node, with a stand-in worker program in a throwaway
  // folder: the real cmd.exe launch, its output file read while the stand-in writes it, both ways the wait can end, and a resume
  // after a hold, whose folder still holds the output of the earlier run. Each case has a folder of its own and they run side by
  // side: one after another they took 80 to 186 seconds on the PC, most of it listing Windows processes (about 4 seconds a time).
  it.skipIf(!existsSync(REAL_POWERSHELL))('waits out a slow registration, says whether the worker stopped or only took too long, and never takes an earlier run\'s registration', async () => {
    const temp = spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-Command', '[IO.Path]::GetTempPath()'), { encoding: 'utf8', input: '' }).stdout.trim();
    const here = `/mnt/${temp[0]!.toLowerCase()}/${temp.slice(3).replace(/\\/g, '/')}`;
    const start = script.slice(script.indexOf('function Start-Worker'), script.indexOf('# Proof that the worker program'));
    // The real hold: it ends the processes of the fixture and waits until Windows has them gone, so their output files are free.
    const stop = script.slice(script.indexOf('function OwnProcesses'), script.indexOf('function Stop-Fixture'));
    expect(stop).toContain('function Stop-OwnProcesses');
    expect(script).toContain('$registerSeconds = 150');
    const name = `aio-startwait-${process.pid}.ps1`;
    const folders: string[] = [];
    // $lateOpen: the launcher opens its output file about 2 seconds after it starts, as cmd.exe can on a busy PC. On an idle one
    // it opens it before the first look, and an earlier run's registration would go unnoticed by this test.
    writeFileSync(join(here, name), `param([string]$folder, [string]$mode, [int]$seconds, [string]$lateOpen)
$ErrorActionPreference = "Stop"
$root = "${temp}" + $folder
$env:AIO_SPEC_MODE = $mode
${start}
${stop}
if ($lateOpen -eq "yes") {
  function Start-Process($FilePath, $ArgumentList, $WorkingDirectory, $WindowStyle, [switch]$PassThru) {
    $line = $ArgumentList[3].Substring(1, $ArgumentList[3].Length - 2)
    Microsoft.PowerShell.Management\\Start-Process -FilePath $FilePath -ArgumentList @("/d", "/s", "/c", "\`"ping -n 3 127.0.0.1 >nul & $line\`"") -WorkingDirectory $WorkingDirectory -WindowStyle $WindowStyle -PassThru
  }
}
$result = Start-Worker $seconds
$gone = Stop-OwnProcesses
Write-Output ("RESULT ok=" + $result.ok + " reason=" + $result.reason)
Write-Output ("GONE " + $gone)
`);
    // $mode: "slow" registers after 3 seconds of output, "silent" never does, "crash" exits 3 first. $earlier: the folder holds
    // what a held worker leaves behind, the output of its own run, registration included.
    const run = (label: string, mode: string, seconds: number, lateOpen = false, earlier = false) => {
      const folder = `aio-startwait-${process.pid}-${label}`;
      folders.push(folder);
      mkdirSync(join(here, folder, 'dist', 'worker-agent'), { recursive: true });
      writeFileSync(join(here, folder, 'dist', 'worker-agent', 'index.js'), `const mode = process.env.AIO_SPEC_MODE;
console.log('Connecting to coordinator...');
if (mode === 'crash') { console.error('boom'); process.exit(3); }
if (mode === 'slow') setTimeout(() => console.log('[WorkerAgent] Registration accepted { nodeId: 1 }'), 3000);
setTimeout(() => process.exit(0), 20000);
`);
      if (earlier) {
        writeFileSync(join(here, folder, 'worker.out'), 'Connecting to coordinator...\r\n[WorkerAgent] Registration accepted { nodeId: 0 }\r\n');
        writeFileSync(join(here, folder, 'worker.err'), 'earlier error\r\n');
      }
      return new Promise<{ text: string; out: () => string }>((done) => {
        const [command, args] = realPowerShell('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', `${temp}${name}`, folder, mode, String(seconds), lateOpen ? 'yes' : 'no');
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let text = '';
        child.stdout.on('data', (chunk: Buffer) => { text += chunk.toString(); });
        child.stderr.on('data', (chunk: Buffer) => { text += chunk.toString(); });
        child.on('close', () => done({ text, out: () => readFileSync(join(here, folder, 'worker.out'), 'utf8') }));
      });
    };
    try {
      const [slow, silent, crash, resumedSilent, resumedSlow] = await Promise.all([
        run('slow', 'slow', 15), run('silent', 'silent', 4), run('crash', 'crash', 15),
        run('resumed-silent', 'silent', 6, true, true), run('resumed-slow', 'slow', 15, true, true),
      ]);
      // Each run ends held, its stand-in gone.
      for (const [label, ran] of Object.entries({ slow, silent, crash, resumedSilent, resumedSlow })) expect(ran.text, label).toContain('GONE True');
      expect(slow.text).toContain('RESULT ok=True reason=');
      expect(silent.text).toContain('RESULT ok=False reason=the worker did not register with the coordinator within 4 seconds: Connecting to coordinator...');
      expect(crash.text).toMatch(/RESULT ok=False reason=the worker stopped \(exit code 3\) before it registered with the coordinator: Connecting to coordinator\.\.\. \| boom/);
      // A resume after a hold, with a launcher slow to open its output: the earlier registration is never taken for this
      // worker's, and none of the earlier output is reported as this one's.
      expect(resumedSilent.text).toContain('RESULT ok=False reason=the worker did not register with the coordinator within 6 seconds: Connecting to coordinator...');
      expect(resumedSilent.text).not.toContain('earlier error');
      expect(resumedSilent.text).not.toContain('nodeId: 0');
      expect(resumedSlow.text).toContain('RESULT ok=True reason=');
      expect(resumedSlow.out()).toContain('nodeId: 1');
      expect(resumedSlow.out()).not.toContain('nodeId: 0');
    } finally {
      rmSync(join(here, name), { force: true });
      for (const folder of folders) rmSync(join(here, folder), { recursive: true, force: true });
    }
  }, 360_000);

  // Runs the join test of a start and then the resume under the real PowerShell and Windows's own Node, each state in a throwaway
  // folder of its own, with what a held or broken worker can leave there: its test browser (a copy of node.exe named chrome.exe) or a
  // cmd.exe, each beside an earlier run's output saying it registered; a worker that never registered; and a registered worker.
  // The start's join test only reads, so the resume after it finds the same state. A listing of Windows processes takes about 4
  // seconds on the PC, so the states run side by side.
  it.skipIf(!existsSync(REAL_POWERSHELL))('keeps or joins only a running, registered worker, and replaces leftover browsers, cmd.exe and unregistered workers', async () => {
    const temp = spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-Command', '[IO.Path]::GetTempPath()'), { encoding: 'utf8', input: '' }).stdout.trim();
    const here = `/mnt/${temp[0]!.toLowerCase()}/${temp.slice(3).replace(/\\/g, '/')}`;
    const functions = script.slice(script.indexOf('function OwnProcesses'), script.indexOf('function Stop-Fixture'));
    expect(functions).toContain('function Find-Worker');
    expect(functions).toContain('function Test-WorkerRegistered');
    const relay = script.slice(script.indexOf('function Read-RealRelay'), script.indexOf('function Own-HostKeys'));
    const start = script.slice(script.indexOf('function Start-Worker'), script.indexOf('# Proof that the worker program'));
    const holdResume = script.slice(script.indexOf('if ($Action -eq "hold" -or'), script.indexOf('if ($Action -ne "start")'));
    const joinFrom = script.indexOf('$config = Join-Path $root "home\\worker-node.json"');
    const joinBlock = script.slice(joinFrom, script.indexOf('$replaced = Stop-Fixture', joinFrom));
    // Neither decision may rest on OwnProcesses, which finds leftover browsers and cmd.exe too.
    expect(holdResume).toContain('if (Test-WorkerRegistered)');
    expect(joinBlock).toContain('if ((Test-WorkerRegistered) -and');
    expect(`${holdResume}${joinBlock}`).not.toMatch(/\(OwnProcesses\)\.Count -gt 0/);
    const name = `aio-workerjoin-${process.pid}.ps1`;
    const folders: string[] = [];
    // $state is what is left in the folder; $mode is how the worker the resume starts behaves.
    writeFileSync(join(here, name), `param([string]$folder, [string]$state, [string]$mode)
$ErrorActionPreference = "Stop"
$root = "${temp}" + $folder
$prefix = "AIO_WINWORKER_RESULT "
function Say($result) { Write-Output ($prefix + ($result | ConvertTo-Json -Compress)) }
$registerSeconds = 15
${functions}
${relay}
${start}
function Own-HostKeyNames { return @() }
function Describe-Left {
  $own = @(OwnProcesses)
  return ("chrome=" + @($own | Where-Object { $_.Name -eq "chrome.exe" }).Count + " cmd=" + @($own | Where-Object { $_.Name -eq "cmd.exe" }).Count + " worker=" + [bool](Find-Worker))
}
$earlier = "Connecting to coordinator...\`r\`n[WorkerAgent] Registration accepted { nodeId: 0 }\`r\`n"
if ($state -eq "chrome") {
  $null = New-Item -ItemType Directory -Force -Path "$root\\cft"
  Copy-Item -LiteralPath (Get-Command node.exe).Source -Destination "$root\\cft\\chrome.exe"
  foreach ($i in 1, 2) { $null = Start-Process -FilePath "$root\\cft\\chrome.exe" -ArgumentList @("-e", "setTimeout(Object,90000)", "--", "\`"$root\\home\\test-browser\\profile\`"") -WindowStyle Hidden -PassThru }
  [IO.File]::WriteAllText("$root\\worker.out", $earlier)
}
if ($state -eq "cmd") {
  $null = Start-Process -FilePath "cmd.exe" -ArgumentList @("/d", "/c", "ping -n 90 127.0.0.1 >nul & rem $root\\leftover") -WindowStyle Hidden -PassThru
  [IO.File]::WriteAllText("$root\\worker.out", $earlier)
}
if ($state -eq "unregistered") { $env:AIO_SPEC_MODE = "silent"; $null = Start-Worker 3 }
if ($state -eq "registered") { $env:AIO_SPEC_MODE = "slow"; if (-not (Start-Worker 15).ok) { Write-Output "SETUP FAILED" } }
Start-Sleep -Milliseconds 800
Write-Output ("BEFORE " + (Describe-Left))
$env:AIO_SPEC_MODE = $mode
$remoteHost = $false; $CoordinatorHost = "none"; $CoordinatorPort = 49791; $scheme = "ws"; $wantPolicy = ""; $wantStandIn = ""; $bundleHash = ""
$wantChecks = $false; $wantBrowser = $false; $wantTls = $false; $tlsHash = ""; $wantCheckout = $false; $ExtensionHash = ""
& { ${joinBlock.replace(/exit 0/g, 'return')}
  Write-Output "START NOT JOINED" }
$Action = "resume"
& { ${holdResume.replace(/exit 0/g, 'return')} }
Write-Output ("AFTER " + (Describe-Left))
Write-Output ("GONE " + (Stop-OwnProcesses))
`);
    const run = (state: string, mode = 'slow') => {
      const folder = `aio-workerjoin-${process.pid}-${state}-${mode}`;
      folders.push(folder);
      mkdirSync(join(here, folder, 'dist', 'worker-agent'), { recursive: true });
      mkdirSync(join(here, folder, 'home'), { recursive: true });
      writeFileSync(join(here, folder, 'home', 'worker-node.json'), JSON.stringify({ nodeId: 'node-1', name: 'spec-worker', coordinatorUrl: 'ws://127.0.0.1:49791' }));
      writeFileSync(join(here, folder, 'dist', 'worker-agent', 'index.js'), `const mode = process.env.AIO_SPEC_MODE;
console.log('Connecting to coordinator...');
if (mode === 'crash') { console.error('boom'); process.exit(3); }
if (mode === 'slow') setTimeout(() => console.log('[WorkerAgent] Registration accepted { nodeId: 1 }'), 1000);
setTimeout(() => process.exit(0), 90000);
`);
      return new Promise<string>((done) => {
        const [command, args] = realPowerShell('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', `${temp}${name}`, folder, state, mode);
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let text = '';
        child.stdout.on('data', (chunk: Buffer) => { text += chunk.toString(); });
        child.stderr.on('data', (chunk: Buffer) => { text += chunk.toString(); });
        child.on('close', () => done(text.replace(/\r/g, '')));
      });
    };
    try {
      const [chrome, cmd, unregistered, registered, crashed] = await Promise.all([
        run('chrome'), run('cmd'), run('unregistered'), run('registered'), run('chrome', 'crash'),
      ]);
      for (const [state, text] of Object.entries({ chrome, cmd, unregistered, registered, crashed })) {
        expect(text, state).toContain('GONE True');
        expect(text, state).not.toContain('SETUP FAILED');
      }
      // What each state left.
      expect(chrome).toContain('BEFORE chrome=2 cmd=0 worker=False');
      expect(cmd).toContain('BEFORE chrome=0 cmd=1 worker=False');
      expect(unregistered).toContain('BEFORE chrome=0 cmd=1 worker=True');
      expect(registered).toContain('BEFORE chrome=0 cmd=1 worker=True');
      // A start joins only the registered worker; anything else it replaces.
      for (const [state, text] of Object.entries({ chrome, cmd, unregistered })) {
        expect(text, state).toContain('START NOT JOINED');
        expect(text, state).not.toContain('"status":"ready"');
      }
      expect(registered).toContain('AIO_WINWORKER_RESULT {"status":"ready","joined":true,"nodeId":"node-1"');
      expect(registered).not.toContain('START NOT JOINED');
      // A resume keeps only the registered worker; anything else is ended, and a worker of its own is started and registers.
      for (const [state, text] of Object.entries({ chrome, cmd, unregistered })) {
        expect(text, state).toContain('AIO_WINWORKER_RESULT {"status":"resumed","joined":false,"nodeId":"node-1"');
        expect(text, state).toContain('AFTER chrome=0 cmd=1 worker=True');
      }
      expect(registered).toContain('AIO_WINWORKER_RESULT {"status":"resumed","joined":true,"nodeId":"node-1"');
      // Leftover browsers and an earlier run's registration, with a worker that will not start: a failure, never "resumed".
      expect(crashed).toContain('AIO_WINWORKER_RESULT {"status":"failed","reason":"the worker stopped (exit code 3) before it registered');
      expect(crashed).not.toContain('"status":"resumed"');
      expect(crashed).toContain('AFTER chrome=0 cmd=0 worker=False');
    } finally {
      rmSync(join(here, name), { force: true });
      for (const folder of folders) rmSync(join(here, folder), { recursive: true, force: true });
    }
  }, 360_000);

  // Runs only the authority check of the worker script under the real PowerShell, where there is one (the PC's Linux space).
  const hasOpenssl = spawnSync('openssl', ['version'], { stdio: 'ignore' }).status === 0;
  describe.skipIf(!existsSync(REAL_POWERSHELL) || !hasOpenssl)('the authority check under the real PowerShell', () => {
    const temp = existsSync(REAL_POWERSHELL) ? spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-Command', '[IO.Path]::GetTempPath()'), { encoding: 'utf8', input: '' }).stdout.trim() : '';
    const here = temp ? `/mnt/${temp[0]!.toLowerCase()}/${temp.slice(3).replace(/\\/g, '/')}` : '';
    const from = script.indexOf('$tlsCa = "$($env:AIO_WORKER_TLS_CA)"');
    const to = script.indexOf('\n', script.indexOf('$scheme = if ($wantTls)'));
    const block = script.slice(from, to);

    function certificates() {
      const dir = mkdtempSync(join(tmpdir(), 'winworker-ca-'));
      dirs.push(dir);
      const openssl = (...args: string[]) => spawnSync('openssl', args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
      writeFileSync(join(dir, 'ca.cnf'), '[req]\ndistinguished_name = dn\nprompt = no\nx509_extensions = ext\n[dn]\nCN = spec-authority\n[ext]\nbasicConstraints = critical,CA:TRUE\nkeyUsage = critical,keyCertSign\n');
      writeFileSync(join(dir, 'leaf.cnf'), '[req]\ndistinguished_name = dn\nprompt = no\n[dn]\nCN = spec-leaf\n[ext]\nbasicConstraints = CA:FALSE\nsubjectAltName = DNS:localhost,IP:127.0.0.1\n');
      openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '1', '-config', 'ca.cnf');
      openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-config', 'leaf.cnf');
      openssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'leaf.pem', '-days', '1', '-extfile', 'leaf.cnf', '-extensions', 'ext');
      return { authority: readFileSync(join(dir, 'ca.pem'), 'utf8'), leaf: readFileSync(join(dir, 'leaf.pem'), 'utf8'), key: readFileSync(join(dir, 'leaf.key'), 'utf8') };
    }

    function check(ca: string): string {
      const name = `aio-tlscheck-${process.pid}.ps1`;
      writeFileSync(join(here, name), `$ErrorActionPreference = "Stop"\nfunction Say($result) { Write-Output ("RESULT " + ($result | ConvertTo-Json -Compress)) }\n$remoteHost = $true\n${block}\nWrite-Output ("OK " + $wantTls + " " + $scheme + " " + $tlsHash)\n`);
      try {
        const ran = spawnSync(...realPowerShell('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', `${temp}${name}`), {
          encoding: 'utf8', input: '', env: { ...process.env, AIO_WORKER_TLS_CA: ca, WSLENV: 'AIO_WORKER_TLS_CA' },
        });
        return ran.stdout.replace(/\r/g, '').trim();
      } finally {
        rmSync(join(here, name), { force: true });
      }
    }

    it('accepts one authority certificate and hashes it, and asks for nothing without one', () => {
      const { authority } = certificates();
      const hash = createHash('sha256').update(authority).digest('hex').toUpperCase();
      expect(check(Buffer.from(authority).toString('base64'))).toBe(`OK True wss ${hash}`);
      expect(check('')).toBe('OK False ws');
    });

    it('refuses a certificate that is not an authority, two certificates, and anything with a key in it', () => {
      const { authority, leaf } = certificates();
      const failed = 'RESULT {"status":"failed","reason":"the certificate authority sent is not one valid authority certificate"}';
      expect(check(Buffer.from(leaf).toString('base64'))).toBe(failed);
      expect(check(Buffer.from(authority + authority).toString('base64'))).toBe(failed);
      expect(check(Buffer.from(`${authority}-----BEGIN PRIVATE KEY-----\n${'A'.repeat(80)}\n-----END PRIVATE KEY-----\n`).toString('base64'))).toBe(failed);
      expect(check(Buffer.from(`junk\n${authority}`).toString('base64'))).toBe(failed);
      expect(check(Buffer.from('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n'.repeat(3)).toString('base64'))).toMatch(/^RESULT \{"status":"failed"/);
    });

    // The proof that the worker's environment really enforces the certificate check, against a TLS server of this space that the PC's Node dials.
    const probeFrom = script.indexOf('function Test-VerifiedLink');
    const probeBlock = script.slice(probeFrom, script.indexOf('function Fail($reason)'));

    async function probe(serverCert: { leaf: string; key: string }, trusted: string, env: Record<string, string> = {}): Promise<string> {
      const server = createTlsServer({ key: serverCert.key, cert: serverCert.leaf });
      server.on('tlsClientError', () => undefined);
      server.on('secureConnection', socket => socket.end());
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const folder = `aio-tlsprobe-${process.pid}`;
      mkdirSync(join(here, folder, 'tls'), { recursive: true });
      writeFileSync(join(here, folder, 'tls', 'ca.pem'), trusted);
      const name = `aio-tlsprobe-${process.pid}.ps1`;
      writeFileSync(join(here, name), `$ErrorActionPreference = "Stop"\n$root = "${temp}${folder}"\n${probeBlock}\n$problem = Test-VerifiedLink "127.0.0.1" ${(server.address() as AddressInfo).port}\nWrite-Output ("PROBLEM " + $problem)\nWrite-Output ("REJECT " + $env:NODE_TLS_REJECT_UNAUTHORIZED)\n`);
      const dial = () => new Promise<string>((done) => {
        const child = spawn(...realPowerShell('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', `${temp}${name}`), {
          env: { ...process.env, ...env, WSLENV: Object.keys(env).join(':') }, stdio: ['ignore', 'pipe', 'ignore'],
        });
        let text = '';
        child.stdout.on('data', chunk => { text += String(chunk); });
        child.on('close', () => done(text.replace(/\r/g, '').trim()));
      });
      try {
        // Windows reaches a port this space has only just opened through a relay that can lag behind: a refused
        // connection says nothing about the certificate check, so dial again until the server is reachable.
        let out = await dial();
        for (let attempt = 0; attempt < 8 && out.includes('ECONNREFUSED'); attempt++) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          out = await dial();
        }
        return out;
      } finally {
        server.close();
        rmSync(join(here, name), { force: true });
        rmSync(join(here, folder), { recursive: true, force: true });
      }
    }

    it('proves the check is enforced: the authority verifies the server, the same connection without it is refused, even when the computer says to skip checks', async () => {
      const made = certificates();
      // The setting that turns checks off is on in the environment this runs in: the start must still prove the worker is not under it.
      const out = await probe(made, made.authority, { NODE_TLS_REJECT_UNAUTHORIZED: '0' });
      expect(out).toBe('PROBLEM \nREJECT 0');
    }, 60_000);

    it('says so when the authority does not verify the server, and when it was another authority', async () => {
      const made = certificates();
      const other = certificates();
      const out = await probe(made, other.authority);
      expect(out).toMatch(/^PROBLEM the certificate of the copy is not verified by its authority from this computer \(/);
      expect(out).not.toContain('ECONNREFUSED');
    }, 60_000);
  });
});
