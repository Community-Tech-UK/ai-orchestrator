import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isClaudeApiErrorReply, isClaudeConnectionFailureReply } from '../../src/main/cli/adapters/claude-api-error-reply';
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

  it('while its offline file is there, ends a worker turn with the report Harness reads as a lost connection', () => {
    const script = installedWith('{"mode":"work","workSeconds":0}');
    const offline = join(dirname(script), 'claude-stand-in.offline');
    writeFileSync(offline, '');
    const lines = run(['-p'], USER_MESSAGE, script).stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(lines.map(line => line.type)).toEqual(['system', 'assistant', 'result']);
    expect(isClaudeApiErrorReply(lines[1])).toBe(true);
    expect(isClaudeConnectionFailureReply(lines[1].message.content[0].text)).toBe(true);
    expect(lines[2]).toMatchObject({ is_error: true, terminal_reason: 'api_error' });

    rmSync(offline);
    const back = run(['-p'], USER_MESSAGE, script).stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(isClaudeApiErrorReply(back[1])).toBe(false);
    expect(back[2]).toMatchObject({ is_error: false });
  });

  describe('side questions (Quick ask)', () => {
    const SIDE_QUESTION = `${JSON.stringify({ type: 'control_request', request_id: 'ctl_1', request: { subtype: 'side_question', question: 'secret question text' } })}\n`;
    const work = (extra = ''): string => `{"mode":"work","workSeconds":0${extra}}`;
    const replies = (stdout: string) => stdout.trim().split('\n').map(line => JSON.parse(line)).filter(line => line.type === 'control_response');

    it('answers a synthetic reply with the CLI placeholder flagged synthetic, on the wire shape Harness reads', () => {
      const result = run(['-p'], USER_MESSAGE + SIDE_QUESTION, installedWith(work(',"sideQuestion":"synthetic"')));
      expect(replies(result.stdout)).toEqual([{
        type: 'control_response',
        response: { subtype: 'success', request_id: 'ctl_1', response: { response: expect.stringMatching(/^\(No answer available/), synthetic: true } },
      }]);
    });

    it('answers a refusal fallback that names both models', () => {
      const result = run(['-p'], USER_MESSAGE + SIDE_QUESTION, installedWith(work(',"sideQuestion":"refusal-fallback"')));
      const [reply] = replies(result.stdout);
      expect(reply.response.response).toMatchObject({
        synthetic: false,
        refusal_fallback: { original_model: 'live-test-original-model', fallback_model: 'live-test-fallback-model' },
      });
      expect(reply.response.response.response).toEqual(expect.any(String));
    });

    it('answers plainly, and never echoes the question', () => {
      const result = run(['-p'], USER_MESSAGE + SIDE_QUESTION, installedWith(work(',"sideQuestion":"answer"')));
      const [reply] = replies(result.stdout);
      expect(reply.response.response).toEqual({ response: 'Stand-in answer.', synthetic: false });
      expect(result.stdout).not.toContain('secret question text');
    });

    it('reads the setting again for every question, so one session can show each shape', () => {
      const dir = mkdtempSync(join(tmpdir(), 'claude-stand-in-'));
      dirs.push(dir);
      const script = join(dir, 'claude-stand-in.js');
      copyFileSync(STAND_IN, script);
      const settings = join(dir, 'claude-stand-in.json');
      writeFileSync(settings, work(',"sideQuestion":"synthetic"'));
      const child = spawnSync(process.execPath, ['-e', `
        const { spawn } = require('node:child_process');
        const fs = require('node:fs');
        const child = spawn(process.execPath, [${JSON.stringify(script)}, '-p']);
        let out = '';
        let pending = '';
        const ask = id => child.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'side_question', question: 'q' } }) + '\\n');
        // Rewrite the settings only once reply a is out, and end input only once reply b is,
        // so a slow start cannot let both questions see the same setting.
        child.stdout.on('data', chunk => {
          out += chunk;
          pending += chunk;
          const lines = pending.split('\\n');
          pending = lines.pop();
          for (const line of lines) {
            if (!line.trim()) continue;
            const message = JSON.parse(line);
            if (message.type !== 'control_response') continue;
            if (message.response.request_id === 'a') {
              fs.writeFileSync(${JSON.stringify(settings)}, ${JSON.stringify(work(',"sideQuestion":"refusal-fallback"'))});
              ask('b');
            } else if (message.response.request_id === 'b') {
              child.stdin.end();
            }
          }
        });
        child.stdin.write(${JSON.stringify(USER_MESSAGE)});
        ask('a');
        child.on('close', () => { process.stdout.write(out); });
      `], { encoding: 'utf8', timeout: 20_000 });
      const shapes = replies(child.stdout).map(reply => ({ id: reply.response.request_id, synthetic: reply.response.response.synthetic, fallback: 'refusal_fallback' in reply.response.response }));
      expect(shapes).toEqual([{ id: 'a', synthetic: true, fallback: false }, { id: 'b', synthetic: false, fallback: true }]);
    });

    it('does not answer a side question when the settings do not ask for one, as before', () => {
      const result = run(['-p'], USER_MESSAGE + SIDE_QUESTION, installedWith(work()));
      expect(replies(result.stdout)).toEqual([]);
      expect(result.status).toBe(0);
    });

    it('leaves other control requests alone', () => {
      const other = `${JSON.stringify({ type: 'control_request', request_id: 'ctl_2', request: { subtype: 'get_context_usage' } })}\n`;
      const result = run(['-p'], USER_MESSAGE + other, installedWith(work(',"sideQuestion":"synthetic"')));
      expect(replies(result.stdout)).toEqual([]);
    });

    it('refuses an unknown value at start, instead of choosing a reply', () => {
      const atStart = run(['-p'], USER_MESSAGE, installedWith(work(',"sideQuestion":"nonsense"')));
      expect(atStart.status).not.toBe(0);
      expect(atStart.stderr).toContain('sideQuestion must be');
      expect(atStart.stdout).toBe('');
    });
  });

  it('refuses an unknown mode instead of quietly reporting the limit', () => {
    const result = run(['-p'], USER_MESSAGE, installedWith('{"mode":"effort-mismach"}'));
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('unknown mode "effort-mismach"');
  });

  describe('effort-mismatch mode', () => {
    const control = (id: string, request: Record<string, unknown>) => `${JSON.stringify({ type: 'control_request', request_id: id, request })}\n`;
    const replies = (stdout: string) => stdout.trim().split('\n').map(line => JSON.parse(line));
    const readLog = (script: string) => readFileSync(join(dirname(script), 'claude-stand-in.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

    it('acknowledges an effort switch, keeps reporting the effort it started with, and logs both for the probe', () => {
      const script = installedWith('{"mode":"effort-mismatch"}');
      const input = USER_MESSAGE
        + control('a', { subtype: 'apply_flag_settings', settings: { effortLevel: 'low' } })
        + control('b', { subtype: 'get_settings' })
        + control('c', { subtype: 'set_model', model: 'claude-opus-4-8' })
        + control('d', { subtype: 'get_settings' })
        + control('e', { subtype: 'interrupt' });
      const result = run(['-p', '--session-id', 'sess-1', '--effort', 'high'], input, script);
      expect(result.status).toBe(0);
      const lines = replies(result.stdout);
      expect(lines.map(line => line.type)).toEqual(['system', 'assistant', 'result', 'control_response', 'control_response', 'control_response', 'control_response', 'control_response']);
      expect(lines[2]).toMatchObject({ subtype: 'success', is_error: false, session_id: 'sess-1' });
      expect(lines.slice(3).map(line => line.response.request_id)).toEqual(['a', 'b', 'c', 'd', 'e']);
      expect(lines[3].response).toEqual({ subtype: 'success', request_id: 'a' });
      // The effort asked for never shows; the model switch does.
      expect(lines[4].response.response).toEqual({ applied: { model: 'live-test-stand-in', effort: 'high' } });
      expect(lines[6].response.response).toEqual({ applied: { model: 'claude-opus-4-8', effort: 'high' } });

      const events = readLog(script);
      expect(events.map(event => event.event)).toEqual(['start', 'answered', 'effort-requested', 'settings-read', 'settings-read', 'exit']);
      expect(events[0]).toMatchObject({ sessionId: 'sess-1', startedEffort: 'high', pid: expect.any(Number) });
      expect(events[2]).toMatchObject({ requested: 'low', applied: 'high' });
      expect(events[3]).toMatchObject({ sessionId: 'sess-1', appliedEffort: 'high' });
    });

    it('reports no effort when it was started without one, and refuses a control request it does not know', () => {
      const script = installedWith('{"mode":"effort-mismatch"}');
      const result = run(['-p'], control('a', { subtype: 'get_settings' }) + control('b', { subtype: 'rewind_files' }), script);
      const [settings, refused] = replies(result.stdout);
      expect(settings.response.response).toEqual({ applied: { model: 'live-test-stand-in' } });
      expect(refused.response).toMatchObject({ subtype: 'error', request_id: 'b', error: expect.stringContaining('rewind_files') });
      expect(readLog(script).map(event => event.event)).toEqual(['start', 'settings-read', 'control-refused', 'exit']);
    });

    it('lets AIO_STAND_IN_LOG choose the log, and writes nothing beside the script then', () => {
      const script = installedWith('{"mode":"effort-mismatch"}');
      const log = join(dirname(script), 'chosen.log');
      spawnSync(process.execPath, [script, '-p'], { encoding: 'utf8', input: USER_MESSAGE, env: { ...process.env, AIO_STAND_IN_LOG: log } });
      expect(readFileSync(log, 'utf8')).toContain('"event":"answered"');
      expect(existsSync(join(dirname(script), 'claude-stand-in.log'))).toBe(false);
    });

    it('answers control requests with nothing in the other modes', () => {
      const result = run(['-p'], control('a', { subtype: 'get_settings' }), installedWith('{"mode":"work","workSeconds":0}'));
      expect(result.stdout).toBe('');
    });
  });

  it('fails loudly on a broken settings file instead of quietly reporting the limit', () => {
    const broken = run(['-p'], USER_MESSAGE, installedWith('{"mode":'));
    expect(broken.status).not.toBe(0);
    expect(broken.stdout).toBe('');
  });
});
