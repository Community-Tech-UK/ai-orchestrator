import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * The far script's disposable Windows worker commands (devapp-worker-start, -hold, -resume), run for real with a stand-in
 * for powershell.exe: it records what the Windows side was asked and was given, and answers the way the real script's
 * actions do. What the real PowerShell then does is checked on the PC, not here.
 */
const SCRIPT = resolve(__dirname, 'remote-run.sh');
const dirs: string[] = [];
afterAll(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

const NODE_ID = '11111111-2222-4333-8444-555555555555';
const FAKE_POWERSHELL = `#!/usr/bin/env bash
# Stands in for Windows PowerShell: the temp folder question, then one action of the worker script.
case "$*" in *GetTempPath*) printf 'C:\\\\Temp\\\\\\r\\n'; exit 0 ;; esac
action=""
bundle=""
while [ $# -gt 0 ]; do [ "$1" = -Action ] && action="$2"; [ "$1" = -Bundle ] && bundle="$2"; shift; done
{
  printf 'action=%s\\n' "$action"
  # The Windows path of the worker program, and what is in the file it names (the temp folder C:\\Temp\\ is $AIO_WINDOWS_MOUNT/c/Temp here).
  printf 'bundle=%s\\n' "$bundle"
  if [ -n "$bundle" ]; then printf 'bundle-text=%s\\n' "$(gzip -dc "$AIO_WINDOWS_MOUNT/c/Temp/\${bundle##*\\\\}" 2>&1 | tr '\\n' ' ')"; fi
  printf 'stand-in=%s\\n' "$AIO_WORKER_CLAUDE_STAND_IN"
  printf 'seconds=%s\\n' "$AIO_WORKER_CLAUDE_STAND_IN_SECONDS"
  printf 'wslenv=%s\\n' "$WSLENV"
  printf 'token-present=%s\\n' "$([ -n "$AIO_WORKER_TOKEN" ] && echo yes || echo no)"
} >> "$FAKE_LOG"
case "$action" in
  start) echo 'AIO_WINWORKER_RESULT {"status":"ready","joined":false,"nodeId":"${NODE_ID}","name":"lt-disposable-windows-worker","claudeStandIn":'"$([ -n "$AIO_WORKER_CLAUDE_STAND_IN" ] && echo true || echo false)"'}' ;;
  hold) echo 'AIO_WINWORKER_RESULT {"status":"held","processGone":true,"nodeId":"${NODE_ID}"}' ;;
  resume) echo 'AIO_WINWORKER_RESULT {"status":"resumed","joined":false,"nodeId":"${NODE_ID}"}' ;;
  *) echo 'AIO_WINWORKER_RESULT {"status":"stopped","processGone":true,"folderGone":true,"nodeId":null}' ;;
esac
`;

function machine(withWindows = true) {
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
  const run = (args: string[], input = '') => spawnSync('bash', [join(base, 'remote-run.sh'), ...args], {
    encoding: 'utf8', input, timeout: 60_000,
    env: { ...process.env, AIO_WINDOWS_MOUNT: mount, FAKE_LOG: log, AIO_WINWORKER_START_SECONDS: '30', WSLENV: '' },
  });
  return { run, root, calls: () => readFileSync(log, 'utf8') };
}

const resultOf = (stdout: string) => JSON.parse(stdout.split('\n').filter(line => line.startsWith('AIO_REMOTE_RESULT ')).pop()!.slice('AIO_REMOTE_RESULT '.length));
const STAND_IN_B64 = Buffer.from('#!/usr/bin/env node\nconsole.log("stand-in");\n').toString('base64');
const PROGRAM = 'worker program built from the checkout';
const BUNDLE_B64 = gzipSync(Buffer.from(PROGRAM)).toString('base64');

describe('remote-run.sh devapp-worker-start with a stand-in Claude', () => {
  it('hands the stand-in and its work time to the Windows side by environment, beside the token, never as an argument', () => {
    const { run, calls, root } = machine();
    const ran = run(['devapp-worker-start', '9500', '49791', '-', '100.64.0.7', '45'], `placeholder-token\n${STAND_IN_B64}\n${BUNDLE_B64}\n`);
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
    expect(calls()).toMatch(/wslenv=AIO_WORKER_TOKEN:AIO_WORKER_CODEX_IDENTITY:AIO_WORKER_CLAUDE_STAND_IN:AIO_WORKER_CLAUDE_STAND_IN_SECONDS\n/);
    expect(ran.stdout + ran.stderr).not.toContain('placeholder-token');
    expect(ran.stdout + ran.stderr).not.toContain(STAND_IN_B64);
  });

  it('gives the Windows side no stand-in when no work time is given, and then reads only the token', () => {
    const { run, calls } = machine();
    const ran = run(['devapp-worker-start', '9500', '49791', '-', '100.64.0.7'], 'placeholder-token\n');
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
      const ran = run(['devapp-worker-start', '9500', '49791', '-', '100.64.0.7', '30'], input);
      expect(ran.status === 4 || /"status":"failed"/.test(ran.stdout), input.slice(-30)).toBe(true);
      expect(ran.stderr + ran.stdout).toMatch(/worker program/);
      expect(calls()).toBe('');
    }
  });

  it('refuses a work time that is not a whole number of seconds from 1 to 3600, before the Windows side is asked anything', () => {
    for (const bad of ['0', '3601', '07', 'abc', '1.5', '-5', '99999']) {
      const { run, calls } = machine();
      const ran = run(['devapp-worker-start', '9500', '49791', '-', '100.64.0.7', bad], `placeholder-token\n${STAND_IN_B64}\n${BUNDLE_B64}\n`);
      expect(ran.status, bad).toBe(4);
      expect(ran.stderr, bad).toContain('stand-in work time');
      expect(calls(), bad).toBe('');
    }
  });

  it('refuses a stand-in that is missing or not one line of base64', () => {
    for (const input of ['placeholder-token\n', 'placeholder-token\n\n', 'placeholder-token\nnot base64!\n', `placeholder-token\n${'A'.repeat(200_001)}\n`]) {
      const { run, calls } = machine();
      const ran = run(['devapp-worker-start', '9500', '49791', '-', '100.64.0.7', '30'], input);
      expect(ran.status, input.slice(0, 40)).toBe(4);
      expect(ran.stderr).toMatch(/stand-in Claude/);
      expect(calls()).toBe('');
    }
  });

  it('still refuses the installed Harness\'s coordinator port, with a stand-in', () => {
    const { run, calls } = machine();
    const ran = run(['devapp-worker-start', '9500', '4878', '-', '100.64.0.7', '30'], `placeholder-token\n${STAND_IN_B64}\n${BUNDLE_B64}\n`);
    expect(ran.status).toBe(4);
    expect(calls()).toBe('');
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
      expect(run([action]).status).toBe(4);
    }
    expect(calls()).toBe('');
    const none = machine(false);
    expect(resultOf(none.run(['devapp-worker-hold', '9500']).stdout)).toMatchObject({ status: 'failed', reason: expect.stringContaining('no Windows side') });
    expect(resultOf(none.run(['devapp-worker-resume', '9500']).stdout)).toMatchObject({ status: 'failed' });
  });
});

describe('the Windows worker script text', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  const script = /^WINWORKER_PS='\n([\s\S]*?)\n'$/m.exec(text)![1]!;

  it('holds no single quote, which would end the string it is sent in', () => {
    expect(script).not.toContain("'");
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
    expect(script).toContain('the stand-in worker needs the worker program built from the checkout');
    // With the stand-in the worker keeps its sign-ins in its own home (never this computer's real Claude or Codex accounts).
    expect(script).toContain('if ($wantStandIn -ne "") { $settings["isolatedProviderState"] = $true }');
    expect(script).toMatch(/standInSeconds -notmatch "\^\[1-9\]\[0-9\]\{0,3\}\$"/);
  });

  const REAL_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
  // Only where there is a real Windows side (the PC's Linux space): a syntax-only parse, which runs nothing.
  it.skipIf(!existsSync(REAL_POWERSHELL))('parses with the real PowerShell parser, with no errors', () => {
    const dir = mkdtempSync(join(tmpdir(), 'winworker-parse-'));
    dirs.push(dir);
    // A file in Windows's own temp folder is the one place both sides can read.
    const temp = spawnSync(REAL_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', '[IO.Path]::GetTempPath()'], { encoding: 'utf8', input: '' }).stdout.trim();
    const here = `/mnt/${temp[0]!.toLowerCase()}/${temp.slice(3).replace(/\\/g, '/')}`;
    const name = `aio-parse-${process.pid}.ps1`;
    writeFileSync(join(here, name), script);
    try {
      const parsed = spawnSync(REAL_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command',
        `$e = $null; $t = $null; [void][Management.Automation.Language.Parser]::ParseFile('${temp}${name}', [ref]$t, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message + ' at line ' + $_.Extent.StartLineNumber }; exit 1 }; 'parsed ok'`,
      ], { encoding: 'utf8', input: '' });
      expect(parsed.stdout.trim()).toBe('parsed ok');
    } finally {
      rmSync(join(here, name), { force: true });
    }
  });
});
