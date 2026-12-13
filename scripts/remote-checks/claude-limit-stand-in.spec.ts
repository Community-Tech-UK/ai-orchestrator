import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ISOLATED_WORKER_CLI_DIR_ENV } from '../../src/main/cli/cli-environment';
import { ProviderAccountBindingService } from '../../src/main/providers/account-pool/provider-account-binding-service';
import { workerAccountProfile } from '../../src/worker-agent/worker-account-route';
import { applyWorkerProviderStateEnv, isolatedWorkerFolders } from '../../src/worker-agent/worker-home';

const STAND_IN = resolve(__dirname, 'claude-limit-stand-in.js');
const USER_MESSAGE = `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } })}\n`;

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(args: string[], input?: string, script = STAND_IN) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', input, timeout: 20_000 });
}

/** The stand-in as the worker fixture installs it: a copy with its settings file beside it. */
function installedWith(settings: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-stand-in-'));
  dirs.push(dir);
  const script = join(dir, 'claude-stand-in.js');
  copyFileSync(STAND_IN, script);
  writeFileSync(join(dir, 'claude-stand-in.json'), settings);
  return script;
}

describe('the Claude stand-in', () => {
  it('answers `auth status --json` as signed in with a placeholder account, which is what a worker needs to report Claude as signed in', async () => {
    const result = run(['auth', 'status', '--json']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ loggedIn: true, authMethod: 'claude.ai', email: expect.stringMatching(/@example\.invalid$/) });

    // The worker's own sign-in check reads that answer as signed in.
    const service = new ProviderAccountBindingService({
      runClaudeAuthStatus: async () => ({ exitCode: result.status, stdout: result.stdout, timedOut: false }),
    });
    const status = await service.checkBinding(workerAccountProfile('claude', 'legacy', null), 'node-1', { force: true });
    expect(status.state).toBe('authenticated');
  });

  // The round 3 probe: the worker put the stand-in first on its PATH, but Harness looks in the usual install folders
  // before PATH, so the computer's real `claude` answered (signed out, in the isolated config folder).
  it.skipIf(process.platform === 'win32')('is the claude an isolated worker checks, ahead of a real one in the usual install folders', async () => {
    const home = mkdtempSync(join(tmpdir(), 'isolated-worker-'));
    dirs.push(home);
    const usual = join(home, '.local', 'bin');
    mkdirSync(usual, { recursive: true });
    writeFileSync(join(usual, 'claude'), '#!/bin/sh\necho \'{"loggedIn":false}\'\nexit 1\n', { mode: 0o755 });
    const workerHome = join(home, 'worker-home');
    const { cliDir } = isolatedWorkerFolders(workerHome);
    mkdirSync(cliDir, { recursive: true });
    copyFileSync(STAND_IN, join(cliDir, 'claude'));
    chmodSync(join(cliDir, 'claude'), 0o755);
    for (const key of ['AI_ORCHESTRATOR_STATE_ROOT', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', ISOLATED_WORKER_CLI_DIR_ENV]) vi.stubEnv(key, '');
    vi.stubEnv('HOME', home);
    // The worker's own folder first on PATH is not enough on its own: the real one still wins.
    vi.stubEnv('PATH', `${cliDir}:${process.env['PATH']}`);
    const check = () => new ProviderAccountBindingService().checkBinding(workerAccountProfile('claude', 'legacy', null), 'node-1', { force: true });
    applyWorkerProviderStateEnv(workerHome, false, false);
    expect((await check()).state).toBe('unauthenticated');

    // A worker whose config asks for isolation searches its own folder first.
    applyWorkerProviderStateEnv(workerHome, false, true);
    expect(await check()).toMatchObject({ state: 'authenticated', observedIdentity: 'stand-in@example.invalid' });
  });

  it('still reports the usage limit by default', () => {
    const result = run(['-p'], USER_MESSAGE);
    const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(lines.map(line => line.type)).toEqual(['system', 'rate_limit_event', 'result']);
    expect(lines[2]).toMatchObject({ is_error: true, api_error_status: 429 });
  });

  it('works for the set time and then succeeds when its settings file says it is a worker\'s Claude', () => {
    const started = Date.now();
    // No variable is set: on Windows Harness runs the script directly, past any line of the launcher that sets one.
    const result = run(['-p'], USER_MESSAGE, installedWith('{"mode":"work","workSeconds":0.3}'));
    const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    // A real turn says something. Harness counts a turn as finished only once it has seen a reply.
    expect(lines.map(line => line.type)).toEqual(['system', 'assistant', 'result']);
    expect(lines[1].message).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'Stand-in worked and changed nothing.' }] });
    expect(lines[2]).toMatchObject({ subtype: 'success', is_error: false });
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
  });

  it('ends a worker turn without any reply when the settings ask for an empty one', () => {
    const result = run(['-p'], USER_MESSAGE, installedWith('{"mode":"work","workSeconds":0,"emptyReply":true}'));
    const lines = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(lines.map(line => line.type)).toEqual(['system', 'result']);
  });

  it('fails loudly on a broken settings file instead of quietly reporting the limit', () => {
    const broken = run(['-p'], USER_MESSAGE, installedWith('{"mode":'));
    expect(broken.status).not.toBe(0);
    expect(broken.stdout).toBe('');
  });
});
