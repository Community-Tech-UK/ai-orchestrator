import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const liveTest = vi.hoisted(() => ({ on: false }));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.on,
  harnessLiveTestDataPath: () => null,
}));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

import { createCliAdapter } from './adapter-factory';
import { LiveTestQuestionAdapter } from './live-test-question-adapter';
import {
  _resetLiveTestQuestionFoldersForTesting,
  claimLiveTestQuestionFolder,
  isLiveTestRemoteStandInFolder,
  releaseLiveTestQuestionFolder,
} from './live-test-question-fixtures';
import { _resetScriptedCheckerFoldersForTesting, claimScriptedCheckerFolder } from './live-test-scripted-checker';
import type { LiveTestQuestionPeer } from './live-test-question-peer';

const FOLDER = '/tmp/aio-lt-question-factory-spec/question-session-a';

describe('createCliAdapter for a live-test question session', () => {
  beforeEach(() => {
    _resetLiveTestQuestionFoldersForTesting();
    liveTest.on = true;
    claimLiveTestQuestionFolder(FOLDER);
  });
  afterEach(() => {
    liveTest.on = false;
    _resetLiveTestQuestionFoldersForTesting();
  });

  it('gives the scripted adapter for the folder it was made for, on every spawn', () => {
    const options = { workingDirectory: FOLDER, instanceId: 'inst-1' };
    expect(createCliAdapter('opencode', options)).toBeInstanceOf(LiveTestQuestionAdapter);
    expect(createCliAdapter('opencode', options)).toBeInstanceOf(LiveTestQuestionAdapter);
  });

  it('refuses any other provider or a remote placement rather than starting a real one', () => {
    const options = { workingDirectory: FOLDER, instanceId: 'inst-1' };
    expect(() => createCliAdapter('claude', options)).toThrow('runs locally as an OpenCode session');
    expect(() => createCliAdapter('opencode', options, { type: 'remote', nodeId: 'node-1' })).toThrow('runs locally');
  });

  it('gives the scripted adapter a remote placement only for a folder claimed as a remote stand-in', () => {
    const standIn = '/tmp/aio-lt-question-factory-spec/remote-stand-in';
    expect(claimLiveTestQuestionFolder(standIn, { remoteStandIn: true })).toBe(true);
    const remote = { type: 'remote' as const, nodeId: 'node-1' };
    expect(createCliAdapter('opencode', { workingDirectory: standIn, instanceId: 'inst-3' }, remote)).toBeInstanceOf(LiveTestQuestionAdapter);
    expect(() => createCliAdapter('claude', { workingDirectory: standIn, instanceId: 'inst-3' }, remote)).toThrow('runs locally as an OpenCode session');
    expect(() => createCliAdapter('opencode', { workingDirectory: FOLDER, instanceId: 'inst-1' }, remote)).toThrow('runs locally');
    releaseLiveTestQuestionFolder(standIn);
    expect(isLiveTestRemoteStandInFolder(standIn)).toBe(false);
  });

  it('is not used in an app that is not a live-test copy, even for a claimed folder', () => {
    liveTest.on = false;
    let adapter: unknown;
    try { adapter = createCliAdapter('opencode', { workingDirectory: FOLDER, instanceId: 'inst-1' }); } catch { /* a real OpenCode may be absent */ }
    expect(adapter).not.toBeInstanceOf(LiveTestQuestionAdapter);
  });

  it('is not used for a folder that was never claimed', () => {
    let adapter: unknown;
    try { adapter = createCliAdapter('opencode', { workingDirectory: '/tmp/somewhere-else', instanceId: 'inst-2' }); } catch { /* a real OpenCode may be absent */ }
    expect(adapter).not.toBeInstanceOf(LiveTestQuestionAdapter);
  });
});

describe('createCliAdapter for a scripted Plan Queue checker', () => {
  const CHECKER_FOLDER = '/tmp/aio-lt-question-factory-spec/scripted-checker';
  const wait = () => new Promise((resolve) => setTimeout(resolve, 80));
  const peerOf = (adapter: unknown): LiveTestQuestionPeer => (adapter as { spawnProcess(args: string[]): LiveTestQuestionPeer }).spawnProcess([]);
  const prompt = (peer: LiveTestQuestionPeer) => {
    const lines: Array<Record<string, unknown>> = [];
    peer.stdout.setEncoding('utf8');
    peer.stdout.on('data', (chunk: string) => { for (const line of chunk.split('\n').filter(Boolean)) lines.push(JSON.parse(line) as Record<string, unknown>); });
    peer.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { prompt: [{ type: 'text', text: 'check this' }] } })}\n`);
    return lines;
  };

  beforeEach(() => {
    _resetLiveTestQuestionFoldersForTesting();
    _resetScriptedCheckerFoldersForTesting();
    liveTest.on = true;
  });
  afterEach(() => {
    liveTest.on = false;
    _resetLiveTestQuestionFoldersForTesting();
    _resetScriptedCheckerFoldersForTesting();
  });

  it('reports the scripted verdict for the session it was made for, instead of asking a question', async () => {
    const report = vi.fn(async () => 'Scripted checker verdict reported: PASS with 0 finding(s).');
    expect(claimScriptedCheckerFolder(CHECKER_FOLDER, report)).toBe(true);
    const adapter = createCliAdapter('opencode', { workingDirectory: CHECKER_FOLDER, instanceId: 'inst-7' });
    expect(adapter).toBeInstanceOf(LiveTestQuestionAdapter);
    const lines = prompt(peerOf(adapter));
    await wait();
    expect(report).toHaveBeenCalledWith('inst-7');
    expect(lines.some((line) => line['method'] === 'elicitation/create')).toBe(false);
    expect(lines.at(-1)).toEqual({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } });
  });

  it('keeps an ordinary question session asking its question', async () => {
    claimLiveTestQuestionFolder(FOLDER);
    const lines = prompt(peerOf(createCliAdapter('opencode', { workingDirectory: FOLDER, instanceId: 'inst-8' })));
    await wait();
    expect(lines.some((line) => line['method'] === 'elicitation/create')).toBe(true);
  });

  it('gives no scripted behaviour in an app that is not a live-test copy', () => {
    claimScriptedCheckerFolder(CHECKER_FOLDER, async () => 'x');
    liveTest.on = false;
    let adapter: unknown;
    try { adapter = createCliAdapter('opencode', { workingDirectory: CHECKER_FOLDER, instanceId: 'inst-9' }); } catch { /* a real OpenCode may be absent */ }
    expect(adapter).not.toBeInstanceOf(LiveTestQuestionAdapter);
  });
});
