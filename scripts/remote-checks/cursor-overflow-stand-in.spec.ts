import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { AcpCliAdapter } from '../../src/main/cli/adapters/acp-cli-adapter';
import { isContextOverflowPhrase } from '../../src/main/context/context-overflow-phrases';
import { classifyContextOverflow } from '../../src/main/context/ptl-retry';

const SOURCE = resolve(__dirname, 'cursor-overflow-stand-in.js');
const MARKER = 'LT-OVERFLOW-1';
const SECRET_WORDS = 'never-log-these-words';

const dirs: string[] = [];
const children: ChildProcessWithoutNullStreams[] = [];
afterEach(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL');
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The stand-in as the runbook installs it: a copy named `cursor-agent`, with its settings file beside it. */
function install(settings: string | null = JSON.stringify({ marker: MARKER, overflowTimes: 1 })) {
  const dir = mkdtempSync(join(tmpdir(), 'cursor-stand-in-'));
  dirs.push(dir);
  const script = join(dir, 'cursor-agent');
  copyFileSync(SOURCE, script);
  chmodSync(script, 0o755);
  if (settings !== null) writeFileSync(join(dir, 'cursor-stand-in.json'), settings);
  return { dir, script, log: join(dir, 'cursor-stand-in.log'), state: join(dir, 'cursor-stand-in.state.json'), lock: join(dir, 'cursor-stand-in.lock') };
}

interface Reply { id?: number; method?: string; result?: Record<string, unknown>; error?: { code: number; message: string }; params?: Record<string, unknown> }

/** Speaks newline-delimited JSON-RPC to one stand-in process, as the ACP adapter does. */
function client(script: string, args: string[] = ['--force', 'acp', '--model', 'composer-2.5']) {
  const child = spawn(process.execPath, [script, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  children.push(child);
  let buffer = '';
  const messages: Reply[] = [];
  const waiters: (() => void)[] = [];
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) if (line.trim()) messages.push(JSON.parse(line) as Reply);
    waiters.splice(0).forEach(wake => wake());
  });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const exited = new Promise<number | null>(done => child.on('close', code => done(code)));
  let nextId = 1;
  async function request(method: string, params: Record<string, unknown> = {}): Promise<Reply> {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    for (;;) {
      const found = messages.find(message => message.id === id);
      if (found) return found;
      await new Promise<void>(wake => { waiters.push(wake); setTimeout(wake, 50); });
      if (child.exitCode !== null && !messages.some(message => message.id === id)) throw new Error(`stand-in exited ${child.exitCode}: ${stderr}`);
    }
  }
  return { child, messages, request, exited, stderr: () => stderr };
}

function logLines(file: string): Record<string, unknown>[] {
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

async function openSession(c: ReturnType<typeof client>): Promise<string> {
  await c.request('initialize', { protocolVersion: 1 });
  await c.request('authenticate', { methodId: 'cursor_login' });
  return (await c.request('session/new', { cwd: '/tmp', mcpServers: [] })).result!['sessionId'] as string;
}

function promptParams(sessionId: string, text: string) {
  return { sessionId, prompt: [{ type: 'text', text }] };
}

describe.skipIf(process.platform === 'win32')('the Cursor overflow stand-in script', () => {
  it('answers --version without any settings, so Harness sees cursor-agent as available', () => {
    const { script } = install(null);
    const result = spawnSync(process.execPath, [script, '--version'], { encoding: 'utf8', timeout: 20_000 });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^cursor-agent /);
  });

  it('does the ACP handshake Harness needs: protocol 1, the cursor_login method, and a fresh session id per session', async () => {
    const { script } = install();
    const c = client(script);
    const init = await c.request('initialize', { protocolVersion: 1 });
    expect(init.result).toMatchObject({ protocolVersion: 1, authMethods: [{ id: 'cursor_login' }] });
    expect((await c.request('authenticate', { methodId: 'cursor_login' })).result).toEqual({});
    const first = (await c.request('session/new', {})).result!['sessionId'];
    const second = (await c.request('session/new', {})).result!['sessionId'];
    expect(first).toMatch(/^lt-cursor-/);
    expect(second).not.toBe(first);
    expect((await c.request('session/set_config_option', { sessionId: first, configId: 'model', value: 'x' })).result).toEqual({});
    expect((await c.request('session/load', { sessionId: first })).error?.code).toBe(-32601);
  });

  it('answers a plain prompt with one reply chunk then end_turn', async () => {
    const { script } = install();
    const c = client(script);
    const sessionId = await openSession(c);
    const done = await c.request('session/prompt', promptParams(sessionId, 'hello'));
    expect(done.result).toMatchObject({ stopReason: 'end_turn' });
    const chunk = c.messages.find(message => message.method === 'session/update');
    expect(chunk?.params).toMatchObject({ sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Stand-in reply for call 1.' } } });
  });

  it('gives an over-long-prompt error for the first marker prompt only, then replies to the same prompt', async () => {
    const { script, log } = install();
    const c = client(script);
    const sessionId = await openSession(c);
    const first = await c.request('session/prompt', promptParams(sessionId, `${SECRET_WORDS} ${MARKER}`));
    expect(first.result).toBeUndefined();
    expect(first.error?.code).toBe(-32603);
    expect(isContextOverflowPhrase(first.error!.message)).toBe(true);
    expect(classifyContextOverflow({ errorText: `ACP session/prompt failed: ${first.error!.message} (-32603)` }).matched).toBe(true);
    expect(c.messages.some(message => message.method === 'session/update')).toBe(false);

    const second = await c.request('session/prompt', promptParams(sessionId, `${SECRET_WORDS} ${MARKER}`));
    expect(second.result).toMatchObject({ stopReason: 'end_turn' });
    expect(logLines(log).map(line => line['outcome'])).toEqual(['overflow', 'reply']);
  });

  it('never overflows a prompt without the marker, nor any prompt when overflowTimes is 0; overflowTimes 2 overflows the retry too', async () => {
    const quiet = client(install().script);
    const quietSession = await openSession(quiet);
    expect((await quiet.request('session/prompt', promptParams(quietSession, 'no marker here'))).result).toBeDefined();

    const zero = client(install(JSON.stringify({ marker: MARKER, overflowTimes: 0 })).script);
    expect((await zero.request('session/prompt', promptParams(await openSession(zero), MARKER))).result).toBeDefined();

    const twice = client(install(JSON.stringify({ marker: MARKER, overflowTimes: 2 })).script);
    const twiceSession = await openSession(twice);
    const outcomes: string[] = [];
    for (let i = 0; i < 3; i++) outcomes.push((await twice.request('session/prompt', promptParams(twiceSession, MARKER))).error ? 'error' : 'ok');
    expect(outcomes).toEqual(['error', 'error', 'ok']);
  });

  it('reads the marker from any text block and ignores blocks that are not text', async () => {
    const { script } = install();
    const c = client(script);
    const sessionId = await openSession(c);
    const ignored = await c.request('session/prompt', { sessionId, prompt: [{ type: 'image', data: MARKER }, { type: 'text', text: 'plain' }] });
    expect(ignored.result).toBeDefined();
    const second = await c.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'context' }, { type: 'text', text: `tail ${MARKER}` }] });
    expect(second.error?.code).toBe(-32603);
  });

  it('counts overflows across processes, and every process reports its own session id', async () => {
    const { script, state, log } = install();
    for (const text of ['one', MARKER, MARKER]) {
      const c = client(script);
      const sessionId = await openSession(c);
      await c.request('session/prompt', promptParams(sessionId, text));
      c.child.stdin.end();
      await c.exited;
    }
    expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual({ calls: 3, overflows: 1 });
    const lines = logLines(log);
    expect(new Set(lines.map(line => line['sessionId'])).size).toBe(3);
    expect(new Set(lines.map(line => line['pid'])).size).toBe(3);
  });

  // Several chats in one copy, or a restart that starts before the old process has gone, share one folder.
  it('answers every prompt from stand-ins sharing the folder at once, with unique call numbers and no extra overflow', async () => {
    const { script, state, log, lock } = install(JSON.stringify({ marker: MARKER, overflowTimes: 3 }));
    const processes = Array.from({ length: 5 }, () => client(script));
    const sessions = await Promise.all(processes.map(openSession));
    const answers = await Promise.all(processes.flatMap((c, i) =>
      Array.from({ length: 4 }, () => c.request('session/prompt', promptParams(sessions[i], MARKER)))));
    expect(processes.map(c => c.child.exitCode)).toEqual(processes.map(() => null));
    expect(answers.filter(answer => answer.error).length).toBe(3);
    expect(answers.filter(answer => answer.result?.['stopReason'] === 'end_turn').length).toBe(17);
    expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual({ calls: 20, overflows: 3 });
    const lines = logLines(log);
    expect(lines.map(line => line['call'])).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(lines.filter(line => line['outcome'] === 'overflow').length).toBe(3);
    expect(existsSync(lock)).toBe(false);
  });

  it('refuses, with exit 2 and the count unchanged, when the count lock stays held, and never takes it over', async () => {
    const { script, state, log, lock } = install();
    writeFileSync(state, JSON.stringify({ calls: 4, overflows: 0 }));
    writeFileSync(lock, '');
    const c = client(script);
    const sessionId = await openSession(c);
    await expect(c.request('session/prompt', promptParams(sessionId, MARKER))).rejects.toThrow();
    expect(await c.exited).toBe(2);
    expect(c.stderr()).toContain('cursor-stand-in.lock');
    expect(c.messages.some(message => message.method === 'session/update')).toBe(false);
    expect(existsSync(lock)).toBe(true);
    expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual({ calls: 4, overflows: 0 });
    expect(existsSync(log)).toBe(false);
  }, 20_000);

  it('records counts and flags about each prompt and never its text', async () => {
    const { script, log } = install();
    const c = client(script);
    const sessionId = await openSession(c);
    const resumed = `<summary>\nearlier work\n</summary>\n<interrupted_request>\n${SECRET_WORDS} ${MARKER}\n</interrupted_request>`;
    await c.request('session/prompt', promptParams(sessionId, resumed));
    await c.request('session/prompt', promptParams(sessionId, 'plain'));
    const [marked, plain] = logLines(log);
    expect(marked).toMatchObject({ call: 1, sessionId, hasSummary: true, hasInterruptedRequest: true, markerCount: 1, promptChars: resumed.length, outcome: 'overflow' });
    expect(plain).toMatchObject({ call: 2, hasSummary: false, hasInterruptedRequest: false, markerCount: 0, outcome: 'reply' });
    expect(readFileSync(log, 'utf8')).not.toContain(SECRET_WORDS);
  });

  it('ends when its input closes, and ignores a notification such as session/cancel', async () => {
    const { script } = install();
    const c = client(script);
    const sessionId = await openSession(c);
    c.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })}\n`);
    expect((await c.request('session/prompt', promptParams(sessionId, 'after cancel'))).result).toBeDefined();
    c.child.stdin.end();
    expect(await c.exited).toBe(0);
  });

  it.each([
    ['a missing settings file', null],
    ['text that is not JSON', 'not json'],
    ['an array', '[]'],
    ['an unknown setting', JSON.stringify({ marker: MARKER, overflowTimes: 1, mode: 'work' })],
    ['a marker with spaces', JSON.stringify({ marker: 'two words', overflowTimes: 1 })],
    ['a marker that is too short', JSON.stringify({ marker: 'abc', overflowTimes: 1 })],
    ['no overflowTimes', JSON.stringify({ marker: MARKER })],
    ['overflowTimes above 3', JSON.stringify({ marker: MARKER, overflowTimes: 4 })],
    ['a fractional overflowTimes', JSON.stringify({ marker: MARKER, overflowTimes: 1.5 })],
    ['a negative overflowTimes', JSON.stringify({ marker: MARKER, overflowTimes: -1 })],
  ])('refuses to start the protocol with %s: exit 2 and nothing answered', async (_name, settings) => {
    const { script, log, state } = install(settings);
    const c = client(script);
    c.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    expect(await c.exited).toBe(2);
    expect(c.stderr()).toContain('cursor-stand-in');
    expect(c.messages).toEqual([]);
    expect(existsSync(log)).toBe(false);
    expect(existsSync(state)).toBe(false);
  });

  it('refuses a call that is neither --version nor an acp call', () => {
    const { script } = install();
    for (const args of [[], ['--print', 'hello'], ['models']]) {
      expect(spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 20_000 }).status).toBe(2);
    }
  });

  it.each([
    ['a link', symlinkSync],
    ['a second name for a file elsewhere', linkSync],
  ])('refuses a log that is %s without writing through it or counting the prompt', async (_name, makeLink) => {
    const { dir, script, log, state } = install();
    const target = join(dir, 'target.txt');
    writeFileSync(target, 'untouched');
    makeLink(target, log);
    const blocked = client(script);
    const blockedSession = await openSession(blocked);
    await expect(blocked.request('session/prompt', promptParams(blockedSession, 'x'))).rejects.toThrow();
    expect(await blocked.exited).toBe(2);
    expect(blocked.stderr()).toContain('cursor-stand-in.log');
    expect(readFileSync(target, 'utf8')).toBe('untouched');
    expect(existsSync(state)).toBe(false);
  });

  it('does not use up the overflow when the log is refused, so the retry after fixing the log still gets the error', async () => {
    const { script, log, state, lock } = install();
    mkdirSync(log);
    const blocked = client(script);
    await expect(blocked.request('session/prompt', promptParams(await openSession(blocked), MARKER))).rejects.toThrow();
    expect(await blocked.exited).toBe(2);
    expect(blocked.stderr()).toContain('cursor-stand-in.log');
    expect(blocked.messages.some(message => message.method === 'session/update')).toBe(false);
    expect(existsSync(state)).toBe(false);
    expect(existsSync(lock)).toBe(false); // a refusal while holding the lock releases it

    rmSync(log, { recursive: true });
    const retry = client(script);
    const retried = await retry.request('session/prompt', promptParams(await openSession(retry), MARKER));
    expect(retried.error?.code).toBe(-32603);
    expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual({ calls: 1, overflows: 1 });
    expect(logLines(log)).toMatchObject([{ call: 1, outcome: 'overflow' }]);
  });

  it('does not follow a link at the count file\'s temporary name', async () => {
    const { dir, script, state } = install();
    const target = join(dir, 'target.txt');
    writeFileSync(target, 'untouched');
    symlinkSync(target, `${state}.tmp`);
    const ok = client(script);
    expect((await ok.request('session/prompt', promptParams(await openSession(ok), 'x'))).result).toBeDefined();
    expect(readFileSync(target, 'utf8')).toBe('untouched');
    expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual({ calls: 1, overflows: 0 });
  });

  it.each([
    ['a link', symlinkSync],
    ['a second name for a file elsewhere', linkSync],
  ])('refuses a settings file that is %s: exit 2 and nothing answered', async (_name, makeLink) => {
    const { dir, script, log, state } = install(null);
    const elsewhere = mkdtempSync(join(tmpdir(), 'cursor-stand-in-elsewhere-'));
    dirs.push(elsewhere);
    const target = join(elsewhere, 'settings.json');
    writeFileSync(target, JSON.stringify({ marker: MARKER, overflowTimes: 1 }));
    makeLink(target, join(dir, 'cursor-stand-in.json'));
    const c = client(script);
    c.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    expect(await c.exited).toBe(2);
    expect(c.stderr()).toContain('cursor-stand-in.json');
    expect(c.messages).toEqual([]);
    expect(existsSync(log)).toBe(false);
    expect(existsSync(state)).toBe(false);
  });

  it.each([
    ['a link', symlinkSync],
    ['a second name for a file elsewhere', linkSync],
  ])('refuses a count file that is %s, so a count kept elsewhere is never used', async (_name, makeLink) => {
    const { script, log, state } = install();
    const elsewhere = mkdtempSync(join(tmpdir(), 'cursor-stand-in-elsewhere-'));
    dirs.push(elsewhere);
    const target = join(elsewhere, 'state.json');
    const original = JSON.stringify({ calls: 21, overflows: 1 });
    writeFileSync(target, original);
    makeLink(target, state);
    const c = client(script);
    const sessionId = await openSession(c);
    await expect(c.request('session/prompt', promptParams(sessionId, MARKER))).rejects.toThrow();
    expect(await c.exited).toBe(2);
    expect(c.stderr()).toContain('cursor-stand-in.state.json');
    expect(c.messages.some(message => message.method === 'session/update')).toBe(false);
    expect(existsSync(log)).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe(original);
  });

  // A named pipe would block a waiting open until something opened its other end; the stand-in must refuse it at once.
  it.each([
    ['settings', 'cursor-stand-in.json', false],
    ['count', 'cursor-stand-in.state.json', true],
    ['log', 'cursor-stand-in.log', true],
  ])('refuses a named pipe in place of its %s file at once, with exit 2, instead of waiting on it', async (_kind, name, settingsBeside) => {
    const { dir, script } = install(settingsBeside ? undefined : null);
    expect(spawnSync('mkfifo', ['-m', '600', join(dir, name)]).status).toBe(0);
    const c = client(script);
    const started = Date.now();
    if (settingsBeside) {
      const sessionId = await openSession(c);
      await expect(c.request('session/prompt', promptParams(sessionId, MARKER))).rejects.toThrow();
    } else {
      c.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    }
    expect(await c.exited).toBe(2);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(c.stderr()).toContain(name);
    expect(c.messages.some(message => message.method === 'session/update' || message.id === (settingsBeside ? 4 : 1))).toBe(false);
  });

  it('refuses a damaged count file instead of guessing', async () => {
    const { script, state } = install();
    writeFileSync(state, '{broken');
    const c = client(script);
    const sessionId = await openSession(c);
    await expect(c.request('session/prompt', promptParams(sessionId, 'x'))).rejects.toThrow();
    expect(await c.exited).toBe(2);
  });
});

// The stand-in is a shebang script, which Windows cannot run directly; copies on the PC's Windows desktop are not supported.
describe.skipIf(process.platform === 'win32')('the real ACP adapter against the stand-in', () => {
  function adapterFor(script: string): AcpCliAdapter {
    // The command and arguments Harness's createCursorAdapter builds, with the owned stand-in as the command.
    return new AcpCliAdapter({
      adapterName: 'cursor-acp', authMethodId: 'cursor_login', command: script, args: ['acp'], workingDirectory: tmpdir(),
    });
  }

  it('sees the overflow as a failed prompt Harness classifies as context overflow, then a reply from a new session', async () => {
    const { script, log } = install();
    const first = adapterFor(script);
    const errors: Error[] = [];
    first.on('error', error => errors.push(error));
    await first.spawn();
    const firstSession = first.getSessionId();
    try {
      const ordinary = await first.sendMessage({ role: 'user', content: 'hello' });
      expect(ordinary.content).toBe('Stand-in reply for call 1.');

      const failure = await first.sendMessage({ role: 'user', content: `${SECRET_WORDS} ${MARKER}` }).then(() => null, (error: unknown) => error as Error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure!.message).toContain('ACP session/prompt failed');
      expect(classifyContextOverflow({ errorText: failure!.message }).matched).toBe(true);
    } finally {
      await first.terminate(false);
    }

    // Harness's recovery starts a new adapter process from a summary and delivers the cut-off request once.
    const second = adapterFor(script);
    await second.spawn();
    try {
      expect(second.getSessionId()).not.toBe(firstSession);
      const retried = await second.sendMessage({ role: 'user', content: `<summary>\nx\n</summary>\n<interrupted_request>\n${MARKER}\n</interrupted_request>` });
      expect(retried.content).toBe('Stand-in reply for call 3.');
    } finally {
      await second.terminate(false);
    }
    const lines = logLines(log);
    expect(lines.map(line => line['outcome'])).toEqual(['reply', 'overflow', 'reply']);
    expect(new Set(lines.map(line => line['sessionId'])).size).toBe(2);
    expect(lines[2]).toMatchObject({ hasSummary: true, hasInterruptedRequest: true, markerCount: 1 });
    expect(readFileSync(log, 'utf8')).not.toContain(SECRET_WORDS);
  });
});
