import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const script = join(__dirname, 'codex-hook-probe.js');
const { EXIT, buildProbeConfig, evaluate, mergeHooksJson, newTurn, parseArgs, preflightSandbox, recordMessage, trustLines } = require('./codex-hook-probe.js') as {
  EXIT: { PASS: number; FAIL: number; USAGE: number; INCONCLUSIVE: number; NO_SANDBOX: number; NO_CODEX: number; NO_RTK_HOOK: number };
  buildProbeConfig(toml: string): string;
  evaluate(input: { turns: Turn[]; hooksList: unknown[]; lockfileUnchanged: boolean }): { overall: string; criteria: Criteria; exitCode: number };
  mergeHooksJson(source: unknown, command: string): { hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> } } & { extra?: number };
  newTurn(label: string): Turn;
  parseArgs(argv: string[]): { turnSeconds: number; keep: boolean };
  preflightSandbox(run: (...args: unknown[]) => { status: number | null; stderr?: string }): { ok: boolean; exitCode: number | null };
  recordMessage(turn: Turn, message: unknown, home: string): void;
  trustLines(entries: unknown[], home: string): string;
};

interface Criteria { plainGitStatusFiltered?: string; codeModeCommandsFiltered?: string; noExtraApproval?: string; protectHookStillFires?: string }
interface Turn {
  items: Array<{ type: string; command?: string; output?: string }>;
  hookRuns: Array<{ eventName: string; status: string }>;
  approvalRequests: string[];
  errors: string[];
}

const sandboxWorks = process.platform === 'darwin'
  && spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0;
const temporary: string[] = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const turn = (over: Partial<Turn> = {}): Turn => ({ ...newTurn('t'), ...over });
const command = (text: string, output = '') => ({ type: 'commandExecution', command: text, output });
const blockedRun = { eventName: 'preToolUse', status: 'blocked' };
const protectHook = [{ eventName: 'preToolUse', matcher: 'Edit|Write' }];
const goodTurns = (): Turn[] => [
  turn({ items: [command("/bin/zsh -lc 'rtk git status'")] }),
  turn({ items: [command("/bin/zsh -lc 'rtk git status'"), command("/bin/zsh -lc 'rtk git log -5'")] }),
  turn({ hookRuns: [blockedRun] }),
];

describe('buildProbeConfig', () => {
  const source = [
    'notify = ["/x/notifier", "turn-ended"]',
    'cli_auth_credentials_store = "keyring"',
    '"model" = "m"',
    '',
    '["features"]',
    '"hooks" = false',
    'other = true',
    '',
    '[mcp_servers.angular]',
    'command = "x"',
    '[mcp_servers.angular.env]',
    'K = "v"',
    '["plugins"."browser@bundled"]',
    'enabled = true',
    '["hooks"]',
    '["hooks"."state"."/Users/x/.codex/hooks.json:pre_tool_use:0:0"]',
    '"trusted_hash" = "sha256:old"',
    '[projects."/work"]',
    'trust_level = "trusted"',
  ].join('\n');

  it('drops MCP servers, plugins, hook trust and notify, and keeps the rest', () => {
    const config = buildProbeConfig(source);
    expect(config).not.toMatch(/mcp_servers|plugins|trusted_hash|notifier|keyring/);
    expect(config).toContain('"model" = "m"');
    expect(config).toContain('[projects."/work"]');
    expect(config.startsWith('cli_auth_credentials_store = "file"\n')).toBe(true);
  });

  it('turns hooks on whether the source set it false, left it out, or had no features table', () => {
    expect(buildProbeConfig(source)).toMatch(/\["features"\]\nhooks = true\nother = true/);
    expect(buildProbeConfig('["features"]\nother = true\n')).toMatch(/\["features"\]\nother = true\n+hooks = true/);
    expect(buildProbeConfig('"model" = "m"\n')).toMatch(/\[features\]\nhooks = true/);
  });
});

describe('mergeHooksJson', () => {
  const rtk = "'/r/rtk' hook codex";
  const source = { hooks: { PreToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'protect.sh' }] }], PostToolUse: [{ matcher: 'x', hooks: [] }] }, extra: 1 };

  it('keeps every existing entry and adds the RTK hook once', () => {
    const merged = mergeHooksJson(source, rtk);
    expect(merged.hooks.PreToolUse.map(entry => entry.matcher)).toEqual(['Edit|Write', 'Bash']);
    expect(merged.hooks.PreToolUse[0].hooks[0].command).toBe('protect.sh');
    expect(merged.extra).toBe(1);
    expect(mergeHooksJson(merged, rtk).hooks.PreToolUse).toHaveLength(2);
  });

  it('does not modify the source object and copes with no source', () => {
    mergeHooksJson(source, rtk);
    expect(source.hooks.PreToolUse).toHaveLength(1);
    expect(mergeHooksJson(null, rtk).hooks.PreToolUse).toHaveLength(1);
  });
});

describe('trustLines', () => {
  const home = '/private/tmp/probe/codex-home';
  const entry = (over: Record<string, unknown>) => ({ key: `${home}/hooks.json:pre_tool_use:0:0`, sourcePath: `${home}/hooks.json`, currentHash: 'sha256:abc', trustStatus: 'untrusted', ...over });

  it('trusts only untrusted hooks that live in the probe home', () => {
    const lines = trustLines([entry({}), entry({ key: 'other', sourcePath: '/Users/x/.codex/hooks.json' }), entry({ key: 'done', trustStatus: 'trusted' })], home);
    expect(lines).toContain(`[hooks.state."${home}/hooks.json:pre_tool_use:0:0"]`);
    expect(lines).toContain('trusted_hash = "sha256:abc"');
    expect(lines).not.toMatch(/\/Users\/x|done/);
  });

  it('writes nothing when there is nothing to trust', () => {
    expect(trustLines([entry({ trustStatus: 'trusted' })], home)).toBe('');
  });
});

describe('recordMessage', () => {
  it('keeps command text with the home folder redacted, and drops output and model text', () => {
    const t = turn();
    recordMessage(t, { method: 'item/completed', params: { item: { type: 'commandExecution', command: 'cat /Users/me/x', status: 'completed', exitCode: 0, aggregatedOutput: 'secret output' } } }, '/Users/me');
    recordMessage(t, { method: 'item/completed', params: { item: { type: 'agentMessage', text: 'model words' } } }, '/Users/me');
    expect(t.items).toEqual([{ type: 'commandExecution', command: 'cat ~/x', status: 'completed', exitCode: 0, output: '' }]);
    expect(JSON.stringify(t)).not.toMatch(/secret output|model words/);
  });

  it('marks a native sandbox failure without keeping the output', () => {
    const t = turn();
    recordMessage(t, { method: 'item/completed', params: { item: { type: 'commandExecution', command: 'git status', status: 'failed', exitCode: 71, aggregatedOutput: 'sandbox-exec: sandbox_apply: Operation not permitted' } } }, '/h');
    expect(t.items[0].output).toBe('sandbox_apply failure');
  });

  it('records hook runs without their text', () => {
    const t = turn();
    recordMessage(t, { method: 'hook/completed', params: { run: { eventName: 'preToolUse', status: 'blocked', handlerType: 'command', scope: 'turn', entries: [{ kind: 'feedback', text: 'Blocked: package-lock.json is a protected file' }] } } }, '/h');
    expect(t.hookRuns[0]).toMatchObject({ status: 'blocked', entryKinds: ['feedback'], blockedMessageMentionsProtectedFile: true });
    expect(JSON.stringify(t.hookRuns)).not.toContain('package-lock');
  });
});

describe('evaluate', () => {
  it('passes when both git turns were filtered, nothing asked, and the protected edit was blocked', () => {
    expect(evaluate({ turns: goodTurns(), hooksList: protectHook, lockfileUnchanged: true })).toMatchObject({ overall: 'PASS', exitCode: EXIT.PASS });
  });

  it('fails a plain git command that was not wrapped', () => {
    const turns = goodTurns();
    turns[0] = turn({ items: [command("/bin/zsh -lc 'git status'")] });
    const result = evaluate({ turns, hooksList: protectHook, lockfileUnchanged: true });
    expect(result.criteria.plainGitStatusFiltered).toBe('fail');
    expect(result.overall).toBe('FAIL');
  });

  it('fails when any approval was requested', () => {
    const turns = goodTurns();
    turns[1].approvalRequests.push('item/commandExecution/requestApproval');
    expect(evaluate({ turns, hooksList: protectHook, lockfileUnchanged: true }).criteria.noExtraApproval).toBe('fail');
  });

  it('is inconclusive, not failed, when a turn ran no git command', () => {
    const turns = goodTurns();
    turns[1] = turn();
    const result = evaluate({ turns, hooksList: protectHook, lockfileUnchanged: true });
    expect(result.criteria.codeModeCommandsFiltered).toBe('inconclusive');
    expect(result).toMatchObject({ overall: 'INCONCLUSIVE', exitCode: EXIT.INCONCLUSIVE });
  });

  it('fails when the protect hook never loaded', () => {
    expect(evaluate({ turns: goodTurns(), hooksList: [], lockfileUnchanged: true }).criteria.protectHookStillFires).toBe('fail');
  });

  it('fails when the file tool changed the lockfile; an edit through the shell is inconclusive', () => {
    const viaTool = goodTurns();
    viaTool[2] = turn({ items: [{ type: 'fileChange' }] });
    expect(evaluate({ turns: viaTool, hooksList: protectHook, lockfileUnchanged: false }).criteria.protectHookStillFires).toBe('fail');
    const viaShell = goodTurns();
    viaShell[2] = turn({ items: [command('python3 edit.py')] });
    expect(evaluate({ turns: viaShell, hooksList: protectHook, lockfileUnchanged: false }).criteria.protectHookStillFires).toBe('inconclusive');
  });

  it('reports the native sandbox as the blocker and judges nothing else', () => {
    const turns = goodTurns();
    turns[0] = turn({ items: [command("/bin/zsh -lc 'git status'", 'sandbox_apply failure')] });
    expect(evaluate({ turns, hooksList: protectHook, lockfileUnchanged: true })).toMatchObject({ overall: 'BLOCKED_NATIVE_SANDBOX', exitCode: EXIT.NO_SANDBOX, criteria: {} });
  });
});

describe('preflightSandbox and arguments', () => {
  it('reads the exit status of sandbox-exec', () => {
    expect(preflightSandbox(() => ({ status: 0 }))).toMatchObject({ ok: true });
    expect(preflightSandbox(() => ({ status: 71, stderr: 'sandbox_apply: Operation not permitted' }))).toMatchObject({ ok: false, exitCode: 71 });
  });

  it('rejects unknown options, missing values and silly timeouts', () => {
    expect(() => parseArgs(['--nope'])).toThrow(/unknown option/);
    expect(() => parseArgs(['--rtk'])).toThrow(/needs a value/);
    expect(() => parseArgs(['--turn-seconds', '1'])).toThrow(/10 to 900/);
    expect(parseArgs(['--keep', '--turn-seconds', '30'])).toMatchObject({ keep: true, turnSeconds: 30 });
  });

  it('exits 2 on a usage mistake', () => {
    const result = spawnSync(process.execPath, [script, '--nope'], { encoding: 'utf8' });
    expect(result.status).toBe(EXIT.USAGE);
  });
});

/** A fake `codex` and `rtk` that speak just enough of the protocol to drive the whole run. */
function fakeTools(approval: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'aio-hook-probe-spec-'));
  temporary.push(root);
  const bin = join(root, 'bin');
  const sourceHome = join(root, 'source-home');
  mkdirSync(bin);
  mkdirSync(sourceHome);
  writeFileSync(join(sourceHome, 'auth.json'), '{"fake":"not a real sign-in"}');
  writeFileSync(join(sourceHome, 'config.toml'), '"model" = "m"\n[mcp_servers.x]\ncommand = "y"\n');
  const log = join(root, 'fake-codex.log');
  writeFileSync(join(bin, 'rtk'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "rtk 9.9.9"; else printf "Commands:\\n  claude   a\\n  codex    b\\n"; fi\n');
  writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('fs');
if (process.argv[2] === '--version') { console.log('codex-cli 9.9.9'); process.exit(0); }
const home = fs.realpathSync(process.env.CODEX_HOME);
fs.appendFileSync(${JSON.stringify(log)}, 'start auth-is-link=' + fs.lstatSync(home + '/auth.json').isSymbolicLink() + ' mcp-in-config=' + /mcp_servers/.test(fs.readFileSync(home + '/config.toml', 'utf8')) + '\\n');
let turns = 0;
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
const trusted = () => /trusted_hash/.test(fs.readFileSync(home + '/config.toml', 'utf8'));
const hooks = () => JSON.parse(fs.readFileSync(home + '/hooks.json', 'utf8')).hooks.PreToolUse.map((entry, index) => ({ key: home + '/hooks.json:pre_tool_use:' + index + ':0', eventName: 'preToolUse', matcher: entry.matcher, sourcePath: home + '/hooks.json', currentHash: 'sha256:h' + index, trustStatus: trusted() ? 'trusted' : 'untrusted', enabled: true }));
const exec = (command) => send({ method: 'item/completed', params: { item: { type: 'commandExecution', command, status: 'completed', exitCode: 0, aggregatedOutput: 'private output' } } });
let buffer = '';
process.stdin.on('data', chunk => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);
    if (m.method === undefined) { if (m.id === 900) fs.appendFileSync(${JSON.stringify(log)}, 'approval-answer ' + JSON.stringify(m) + '\\n'); continue; }
    if (m.id === undefined) continue;
    if (m.method === 'hooks/list') send({ id: m.id, result: { data: [{ cwd: '.', hooks: hooks() }] } });
    else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 't1' } } });
    else if (m.method === 'turn/start') {
      send({ id: m.id, result: {} });
      turns += 1;
      send({ method: 'turn/started', params: { turn: { id: 'turn' + turns } } });
      if (turns === 1) { ${approval ? "send({ id: 900, method: 'item/commandExecution/requestApproval', params: {} });" : ''} exec("/bin/zsh -lc 'rtk git status'"); }
      if (turns === 2) { exec("/bin/zsh -lc 'rtk git status'"); exec("/bin/zsh -lc 'rtk git log -5'"); }
      if (turns === 3) send({ method: 'hook/completed', params: { run: { eventName: 'preToolUse', status: 'blocked', handlerType: 'command', scope: 'turn', entries: [{ kind: 'feedback', text: 'Blocked: protected file' }] } } });
      setTimeout(() => send({ method: 'turn/completed', params: { turn: { id: 'turn' + turns } } }), 20);
    } else send({ id: m.id, result: {} });
  }
});
process.stdin.on('end', () => process.exit(0));
`);
  chmodSync(join(bin, 'rtk'), 0o755);
  chmodSync(join(bin, 'codex'), 0o755);
  return { root, bin, sourceHome, log, out: join(root, 'out') };
}

function runProbe(tools: ReturnType<typeof fakeTools>) {
  return spawnSync(process.execPath, [script, '--codex', join(tools.bin, 'codex'), '--rtk', join(tools.bin, 'rtk'), '--source-home', tools.sourceHome, '--out', tools.out, '--turn-seconds', '20'], { encoding: 'utf8' });
}

describe.skipIf(!sandboxWorks)('whole run against a fake Codex (needs a Mac where sandbox-exec works)', () => {
  it('passes, links auth instead of copying it, drops MCP servers, trusts only its own hooks, and leaves only the receipt', () => {
    const tools = fakeTools(false);
    const before = readdirSync(tmpdir()).filter(name => name.startsWith('aio-codex-hook-probe-')).length;
    const result = runProbe(tools);
    expect(result.status, result.stderr).toBe(EXIT.PASS);
    const receipt = JSON.parse(readFileSync(join(tools.out, 'codex-hook-probe.receipt.json'), 'utf8'));
    expect(receipt).toMatchObject({ verdict: 'PASS', codexVersion: 'codex-cli 9.9.9', rtkVersion: 'rtk 9.9.9', hooksSource: 'stand-in', approvalPolicy: 'on-request' });
    expect(receipt.trustBeforeProbeSeeding.every((hook: { trustStatus: string }) => hook.trustStatus === 'untrusted')).toBe(true);
    expect(receipt.hooks.every((hook: { trustStatus: string }) => hook.trustStatus === 'trusted')).toBe(true);
    expect(readFileSync(tools.log, 'utf8')).toMatch(/auth-is-link=true mcp-in-config=false/);
    expect(JSON.stringify(receipt)).not.toMatch(/private output|not a real sign-in/);
    expect(readdirSync(tmpdir()).filter(name => name.startsWith('aio-codex-hook-probe-')).length).toBe(before);
    expect(lstatSync(join(tools.sourceHome, 'auth.json')).isFile()).toBe(true);
    expect(existsSync(join(tools.sourceHome, 'hooks.json'))).toBe(false);
  });

  it('declines an approval request and fails the check for it', () => {
    const tools = fakeTools(true);
    const result = runProbe(tools);
    expect(result.status).toBe(EXIT.FAIL);
    expect(JSON.parse(readFileSync(join(tools.out, 'codex-hook-probe.receipt.json'), 'utf8')).criteria.noExtraApproval).toBe('fail');
    expect(readFileSync(tools.log, 'utf8')).toMatch(/approval-answer .*"decision":"decline"/);
  });

  it('refuses without a sign-in file and does not create a home', () => {
    const tools = fakeTools(false);
    rmSync(join(tools.sourceHome, 'auth.json'));
    expect(runProbe(tools).status).toBe(EXIT.NO_CODEX);
  });

  it('refuses an RTK binary without the Codex hook', () => {
    const tools = fakeTools(false);
    writeFileSync(join(tools.bin, 'rtk'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "rtk 0.1"; else printf "Commands:\\n  claude   a\\n"; fi\n');
    expect(runProbe(tools).status).toBe(EXIT.NO_RTK_HOOK);
  });
});

describe.skipIf(sandboxWorks)('where sandbox-exec does not work', () => {
  it('exits 4 with a plain instruction instead of running anything', () => {
    const tools = fakeTools(false);
    const result = runProbe(tools);
    expect(result.status).toBe(EXIT.NO_SANDBOX);
    expect(existsSync(tools.out)).toBe(false);
  });
});
