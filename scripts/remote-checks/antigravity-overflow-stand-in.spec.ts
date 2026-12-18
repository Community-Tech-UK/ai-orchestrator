import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ standIn: null as string | null }));
vi.mock('../../src/main/app/live-test-context', () => ({
  resolveLiveTestAntigravityStandIn: () => mocks.standIn,
}));

import { AntigravityCliAdapter, AntigravityTurnError } from '../../src/main/cli/adapters/antigravity-cli-adapter';
import { isSurfacedToUserError } from '../../src/main/cli/adapters/surfaced-error';
import { isContextOverflowPhrase } from '../../src/main/context/context-overflow-phrases';
import { classifyContextOverflow } from '../../src/main/context/ptl-retry';

const SOURCE = resolve(__dirname, 'antigravity-overflow-stand-in.js');
const MARKER = 'LT-OVERFLOW-1';
const SECRET_WORDS = 'never-log-these-words';

const dirs: string[] = [];
afterEach(() => {
  mocks.standIn = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The stand-in as the runbook installs it: a copy named `agy`, with its settings file beside it. */
function install(settings: string | null = JSON.stringify({ marker: MARKER, overflowTimes: 1 })) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-stand-in-'));
  dirs.push(dir);
  const script = join(dir, 'agy');
  copyFileSync(SOURCE, script);
  chmodSync(script, 0o755);
  if (settings !== null) writeFileSync(join(dir, 'antigravity-stand-in.json'), settings);
  return { dir, script, log: join(dir, 'antigravity-stand-in.log'), state: join(dir, 'antigravity-stand-in.state.json') };
}

function print(script: string, prompt: string) {
  const result = spawnSync(process.execPath, [script, '--model', 'Gemini 3.8 Flash (Medium)', '--output-format', 'stream-json', '--print', prompt], { encoding: 'utf8', timeout: 20_000 });
  const events = result.stdout.split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
  return { status: result.status, stderr: result.stderr, events, result: events.find(event => event['event'] === 'result')?.['result'] as { status: string; response: string; error?: string } | undefined };
}

function logLines(file: string): Record<string, unknown>[] {
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

describe('the Antigravity overflow stand-in script', () => {
  it('answers --version without any settings, so Harness sees agy as available', () => {
    const { script } = install(null);
    const result = spawnSync(process.execPath, [script, '--version'], { encoding: 'utf8', timeout: 20_000 });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^agy /);
  });

  it('answers a plain prompt with agy-shaped events: init, a reply step and a success result', () => {
    const { script } = install();
    const { status, events, result } = print(script, 'hello');
    expect(status).toBe(0);
    expect(events.map(event => event['event'])).toEqual(['init', 'step_update', 'result']);
    expect(events[0]).toMatchObject({ conversation_id: expect.stringMatching(/^lt-stand-in-/) });
    expect(result).toMatchObject({ status: 'SUCCESS', response: 'Stand-in reply for call 1.' });
  });

  it('gives agy\'s overflow error for the first marker prompt only, then replies to the same prompt', () => {
    const { script, log } = install();
    const first = print(script, `${SECRET_WORDS} ${MARKER}`);
    expect(first.status).toBe(0); // agy exits 0 even when the turn failed
    expect(first.result).toMatchObject({ status: 'ERROR', response: '' });
    expect(first.events.map(event => event['event'])).toEqual(['init', 'result']);
    expect(isContextOverflowPhrase(first.result!.error!)).toBe(true);
    expect(classifyContextOverflow({ errorText: first.result!.error }).matched).toBe(true);

    const second = print(script, `${SECRET_WORDS} ${MARKER}`);
    expect(second.result).toMatchObject({ status: 'SUCCESS' });
    expect(logLines(log).map(line => line['outcome'])).toEqual(['overflow', 'reply']);
  });

  it('never overflows a prompt without the marker, and never when overflowTimes is 0', () => {
    const quiet = install(JSON.stringify({ marker: MARKER, overflowTimes: 1 }));
    expect(print(quiet.script, 'no marker here').result).toMatchObject({ status: 'SUCCESS' });
    const zero = install(JSON.stringify({ marker: MARKER, overflowTimes: 0 }));
    expect(print(zero.script, MARKER).result).toMatchObject({ status: 'SUCCESS' });
  });

  it('treats a prompt that looks like a switch (--version, --print) as prompt text, as agy does', () => {
    for (const switchLike of ['--version', '--print']) {
      const { script, log } = install(JSON.stringify({ marker: switchLike, overflowTimes: 1 }));
      const first = print(script, switchLike);
      expect(first.status).toBe(0);
      expect(first.result).toMatchObject({ status: 'ERROR' });
      expect(logLines(log).map(line => line['outcome'])).toEqual(['overflow']);
    }
  });

  it('refuses a call that does not end in --print <prompt>', () => {
    const { script } = install();
    const result = spawnSync(process.execPath, [script, '--print', 'hello', '--version'], { encoding: 'utf8', timeout: 20_000 });
    expect(result.status).toBe(2);
  });

  it('can overflow the same request again after recovery, to show the stop path (overflowTimes 2)', () => {
    const { script } = install(JSON.stringify({ marker: MARKER, overflowTimes: 2 }));
    expect([1, 2, 3].map(() => print(script, MARKER).result!.status)).toEqual(['ERROR', 'ERROR', 'SUCCESS']);
  });

  it('counts overflows across processes, and every process reports its own conversation id', () => {
    const { script, state, log } = install();
    print(script, 'one');
    print(script, MARKER);
    print(script, MARKER);
    expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual({ calls: 3, overflows: 1 });
    const lines = logLines(log);
    expect(new Set(lines.map(line => line['conversationId'])).size).toBe(3);
    expect(new Set(lines.map(line => line['pid'])).size).toBe(3);
  });

  it('records counts and flags about each prompt and never its text', () => {
    const { script, log } = install();
    const resumed = `<summary>\nearlier work\n</summary>\n<interrupted_request>\n${SECRET_WORDS} ${MARKER}\n</interrupted_request>`;
    print(script, resumed);
    print(script, 'plain');
    const [marked, plain] = logLines(log);
    expect(marked).toMatchObject({ call: 1, hasSummary: true, hasInterruptedRequest: true, markerCount: 1, promptChars: resumed.length, outcome: 'overflow' });
    expect(plain).toMatchObject({ call: 2, hasSummary: false, hasInterruptedRequest: false, markerCount: 0, outcome: 'reply' });
    expect(readFileSync(log, 'utf8')).not.toContain(SECRET_WORDS);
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
  ])('refuses a prompt with %s, with exit 2 and no reply', (_name, settings) => {
    const { script, log, state } = install(settings);
    const { status, stderr, events } = print(script, MARKER);
    expect(status).toBe(2);
    expect(stderr).toContain('antigravity-stand-in');
    expect(events).toEqual([]);
    expect(existsSync(log)).toBe(false);
    expect(existsSync(state)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('refuses a log that is a link, and a link at the count file\'s temporary name, without writing through either', () => {
    const { dir, script, log, state } = install();
    const target = join(dir, 'target.txt');
    writeFileSync(target, 'untouched');
    symlinkSync(target, log);
    const blocked = print(script, 'x');
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain('antigravity-stand-in.log');
    expect(readFileSync(target, 'utf8')).toBe('untouched');
    expect(existsSync(state)).toBe(false);

    rmSync(log);
    symlinkSync(target, `${state}.tmp`);
    expect(print(script, 'x').status).toBe(0);
    expect(readFileSync(target, 'utf8')).toBe('untouched');
    expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual({ calls: 1, overflows: 0 });
  });

  it('refuses a damaged count file instead of guessing, and a call that carries no prompt', () => {
    const { script, state } = install();
    writeFileSync(state, '{broken');
    expect(print(script, 'x').status).toBe(2);
    const bare = spawnSync(process.execPath, [script, 'models'], { encoding: 'utf8', timeout: 20_000 });
    expect(bare.status).toBe(2);
  });
});

// The stand-in is a shebang script, which Windows cannot run directly; copies on the PC's Windows desktop are not supported.
describe.skipIf(process.platform === 'win32')('the real Antigravity adapter against the stand-in', () => {
  it('sees the overflow as a failed turn Harness classifies as context overflow, then a reply from a new conversation', async () => {
    const { script, log } = install();
    mocks.standIn = script;
    const adapter = new AntigravityCliAdapter();
    expect(adapter.getConfig().command).toBe(script);
    await adapter.spawn();
    try {
      const first = await adapter.sendMessage({ role: 'user', content: 'hello' });
      expect(first.content).toBe('Stand-in reply for call 1.');

      const failure = await adapter.sendMessage({ role: 'user', content: `${SECRET_WORDS} ${MARKER}` }).then(() => null, (error: unknown) => error);
      expect(failure).toBeInstanceOf(AntigravityTurnError);
      expect(isSurfacedToUserError(failure)).toBe(true);
      expect(classifyContextOverflow({ errorText: (failure as Error).message }).matched).toBe(true);

      const retried = await adapter.sendMessage({ role: 'user', content: `<summary>\nx\n</summary>\n<interrupted_request>\n${MARKER}\n</interrupted_request>` });
      expect(retried.content).toBe('Stand-in reply for call 3.');
      const ids = logLines(log).map(line => line['conversationId']);
      expect(new Set(ids).size).toBe(3);
      expect(retried.metadata?.['conversationId']).toBe(ids[2]);
      expect(logLines(log)[2]).toMatchObject({ hasSummary: true, hasInterruptedRequest: true, markerCount: 1, outcome: 'reply' });
    } finally {
      await adapter.terminate(false);
    }
  });
});
