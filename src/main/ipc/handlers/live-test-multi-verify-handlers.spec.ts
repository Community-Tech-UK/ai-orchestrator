import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@contracts/channels';

type Response = { success: boolean; data?: unknown; error?: { code: string; message: string } };
type Handler = (event: unknown, payload: unknown) => Promise<Response>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const liveTest = vi.hoisted(() => ({ on: false, dataPath: '' as string | null }));
const coordinator = vi.hoisted(() => {
  const listeners = new Map<string, (arg: unknown) => void>();
  return {
    listeners,
    on: vi.fn((event: string, fn: (arg: unknown) => void) => { listeners.set(event, fn); }),
    startVerification: vi.fn(),
    cancelVerification: vi.fn(),
    getResult: vi.fn(),
    isVerificationRunning: vi.fn(),
    forgetResult: vi.fn(),
  };
});

vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) } }));
vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../app/live-test-context', () => ({
  isHarnessLiveTest: () => liveTest.on,
  harnessLiveTestDataPath: () => liveTest.dataPath,
}));
vi.mock('../../orchestration/multi-verify-coordinator', () => ({ getMultiVerifyCoordinator: () => coordinator }));

import { _resetForTesting, registerLiveTestMultiVerifyHandler } from './live-test-multi-verify-handlers';

describe('live-test multi-verify handler', () => {
  let root: string;
  let dataPath: string;
  let inside: string;
  let outside: string;
  let escape: string;
  const instances = new Map<string, { workingDirectory: string }>();
  const instanceManager = { getInstance: (id: string) => instances.get(id) } as never;
  const call = (payload: unknown) => handlers.get(IPC_CHANNELS.LIVE_TEST_MULTI_VERIFY)!(null, payload);
  let nextId = 0;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'aio-mv-spec-')));
    dataPath = join(root, 'data');
    inside = join(dataPath, 'work');
    outside = join(root, 'elsewhere');
    escape = join(dataPath, 'escape');
    mkdirSync(inside, { recursive: true });
    mkdirSync(outside);
    symlinkSync(outside, escape);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  beforeEach(() => {
    handlers.clear();
    coordinator.listeners.clear();
    _resetForTesting();
    vi.clearAllMocks();
    nextId = 0;
    coordinator.startVerification.mockImplementation(async () => `verify-${++nextId}`);
    coordinator.isVerificationRunning.mockReturnValue(false);
    coordinator.getResult.mockReturnValue(undefined);
    coordinator.cancelVerification.mockReturnValue(true);
    instances.clear();
    instances.set('inst-in', { workingDirectory: inside });
    instances.set('inst-out', { workingDirectory: outside });
    instances.set('inst-link', { workingDirectory: escape });
    instances.set('inst-data', { workingDirectory: dataPath });
    liveTest.on = true;
    liveTest.dataPath = dataPath;
    registerLiveTestMultiVerifyHandler({ instanceManager });
  });

  it('registers nothing in an ordinary app', () => {
    handlers.clear();
    coordinator.on.mockClear();
    liveTest.on = false;
    registerLiveTestMultiVerifyHandler({ instanceManager });
    expect(handlers.size).toBe(0);
    expect(coordinator.on).not.toHaveBeenCalled();
  });

  it('starts only the merge panel, with the narrow config it supplies itself', async () => {
    const response = await call({ action: 'start', instanceId: 'inst-in', prompt: 'Compare A and B', agents: 3, timeoutMs: 5000 });
    expect(response).toMatchObject({ success: true, data: { verificationId: 'verify-1' } });
    expect(coordinator.startVerification).toHaveBeenCalledWith(
      'inst-in', 'Compare A and B', { agentCount: 3, synthesisStrategy: 'merge', timeout: 5000, confidenceThreshold: 0 },
      undefined, undefined, inside, true,
    );
  });

  it('defaults to two agents so a synthesis step has something to merge', async () => {
    await call({ action: 'start', instanceId: 'inst-data', prompt: 'x' });
    expect(coordinator.startVerification).toHaveBeenCalledWith(
      'inst-data', 'x', { agentCount: 2, synthesisStrategy: 'merge', timeout: 120000, confidenceThreshold: 0 },
      undefined, undefined, dataPath, true,
    );
  });

  it('refuses a payload that tries to widen the run', async () => {
    for (const extra of [
      { context: 'secret' }, { taskType: 'security' }, { personalities: ['skeptic'] },
      { synthesisStrategy: 'debate' }, { config: { minAgents: 5 } }, { workingDirectory: '/' },
    ]) {
      const response = await call({ action: 'start', instanceId: 'inst-in', prompt: 'x', ...extra });
      expect(response.error?.code).toBe('VALIDATION_FAILED');
    }
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'x', agents: 4 })).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    // One agent leaves nothing to merge: the coordinator would return its answer without a synthesis.
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'x', agents: 1 })).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'x', timeoutMs: 900000 })).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'x'.repeat(4001) })).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    expect(await call({ action: 'unknown' })).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    expect(coordinator.startVerification).not.toHaveBeenCalled();
  });

  it('refuses a session that does not exist, rather than letting the panel fall back to the app folder', async () => {
    const response = await call({ action: 'start', instanceId: 'no-such-session', prompt: 'x' });
    expect(response).toMatchObject({ success: false, error: { code: 'LIVE_TEST_MULTI_VERIFY_REFUSED' } });
    expect(coordinator.startVerification).not.toHaveBeenCalled();
  });

  it('refuses a session whose folder is outside the copy profile, including through a link', async () => {
    for (const id of ['inst-out', 'inst-link']) {
      const response = await call({ action: 'start', instanceId: id, prompt: 'x' });
      expect(response).toMatchObject({ success: false, error: { code: 'LIVE_TEST_MULTI_VERIFY_REFUSED' } });
    }
    instances.set('inst-gone', { workingDirectory: join(dataPath, 'missing-folder') });
    expect(await call({ action: 'start', instanceId: 'inst-gone', prompt: 'x' })).toMatchObject({ success: false });
    expect(coordinator.startVerification).not.toHaveBeenCalled();
  });

  it('refuses everything when the copy has no profile folder', async () => {
    liveTest.dataPath = null;
    const response = await call({ action: 'start', instanceId: 'inst-in', prompt: 'x' });
    expect(response).toMatchObject({ success: false, error: { code: 'LIVE_TEST_MULTI_VERIFY_FAILED' } });
    expect(coordinator.startVerification).not.toHaveBeenCalled();
  });

  it('allows two runs in flight and refuses a third until one ends', async () => {
    const active = new Set<string>();
    coordinator.startVerification.mockImplementation(async () => { const id = `verify-${++nextId}`; active.add(id); return id; });
    coordinator.isVerificationRunning.mockImplementation((id: string) => active.has(id));

    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'a' })).toMatchObject({ success: true });
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'b' })).toMatchObject({ success: true });
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'c' })).toMatchObject({
      success: false, error: { code: 'LIVE_TEST_MULTI_VERIFY_REFUSED' },
    });
    active.delete('verify-1');
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'c' })).toMatchObject({ success: true, data: { verificationId: 'verify-3' } });
  });

  it('keeps a cancelled run in the count until the coordinator says its work has stopped', async () => {
    const running = new Set<string>();
    coordinator.startVerification.mockImplementation(async () => { const id = `verify-${++nextId}`; running.add(id); return id; });
    coordinator.isVerificationRunning.mockImplementation((id: string) => running.has(id));

    await call({ action: 'start', instanceId: 'inst-in', prompt: 'a' });
    await call({ action: 'start', instanceId: 'inst-in', prompt: 'b' });
    // Cancel does not release the slot: the model work behind verify-1 is still going.
    expect(await call({ action: 'cancel', verificationId: 'verify-1' })).toMatchObject({ data: { cancelled: true } });
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'c' })).toMatchObject({
      success: false, error: { code: 'LIVE_TEST_MULTI_VERIFY_REFUSED' },
    });
    expect(await call({ action: 'result', verificationId: 'verify-1' })).toMatchObject({ data: { status: 'running' } });
    running.delete('verify-1');
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'c' })).toMatchObject({ success: true });
  });

  it('keeps only the last 20 runs: starting another forgets the oldest finished one and its result, never a running one', async () => {
    const running = new Set(['verify-1']);
    coordinator.isVerificationRunning.mockImplementation((id: string) => running.has(id));
    for (let i = 0; i < 20; i += 1) {
      expect((await call({ action: 'start', instanceId: 'inst-in', prompt: 'x' })).success).toBe(true);
    }
    expect(coordinator.forgetResult).not.toHaveBeenCalled();

    // verify-1 is still running, so verify-2 is the oldest finished run.
    expect((await call({ action: 'start', instanceId: 'inst-in', prompt: 'x' })).data).toEqual({ verificationId: 'verify-21' });
    expect(coordinator.forgetResult.mock.calls).toEqual([['verify-2']]);
    expect((await call({ action: 'result', verificationId: 'verify-2' })).error?.code).toBe('NOT_A_LIVE_TEST_VERIFICATION');
    expect((await call({ action: 'result', verificationId: 'verify-1' })).data).toEqual({ status: 'running' });
    expect((await call({ action: 'result', verificationId: 'verify-3' })).success).toBe(true);
  });

  it('answers result and cancel only for ids it started', async () => {
    for (const action of ['result', 'cancel']) {
      const response = await call({ action, verificationId: 'verify-from-a-real-session' });
      expect(response).toMatchObject({ success: false, error: { code: 'NOT_A_LIVE_TEST_VERIFICATION' } });
    }
    expect(coordinator.getResult).not.toHaveBeenCalled();
    expect(coordinator.cancelVerification).not.toHaveBeenCalled();

    // An id from before a restart is just as foreign: the record of ownership lives in this process only.
    await call({ action: 'start', instanceId: 'inst-in', prompt: 'x' });
    _resetForTesting();
    expect(await call({ action: 'cancel', verificationId: 'verify-1' })).toMatchObject({ error: { code: 'NOT_A_LIVE_TEST_VERIFICATION' } });
  });

  it('cancels its own run', async () => {
    await call({ action: 'start', instanceId: 'inst-in', prompt: 'x' });
    expect(await call({ action: 'cancel', verificationId: 'verify-1' })).toMatchObject({ success: true, data: { cancelled: true } });
    expect(coordinator.cancelVerification).toHaveBeenCalledWith('verify-1');
    coordinator.cancelVerification.mockReturnValue(false);
    expect(await call({ action: 'cancel', verificationId: 'verify-1' })).toMatchObject({ success: true, data: { cancelled: false } });
  });

  it('reports running, then a bounded summary of the finished result', async () => {
    await call({ action: 'start', instanceId: 'inst-in', prompt: 'x' });
    coordinator.isVerificationRunning.mockReturnValue(true);
    expect(await call({ action: 'result', verificationId: 'verify-1' })).toMatchObject({ success: true, data: { status: 'running' } });

    coordinator.isVerificationRunning.mockReturnValue(false);
    coordinator.getResult.mockReturnValue({
      id: 'verify-1', request: { context: 'must not be echoed' },
      responses: [
        { agentId: 'a0', model: 'default', tokens: 10, cost: 0.01, response: 'full answer, not echoed', keyPoints: [] },
        { agentId: 'a1', model: 'default', tokens: 12, cost: 0.02, response: '', error: 'Agent timed out' },
      ],
      synthesisMethod: 'merge', synthesisConfidence: 0.8, synthesizedResponse: 's'.repeat(5000),
      totalTokens: 22, totalCost: { total: 0.03 }, completedAt: 1,
    });
    const done = await call({ action: 'result', verificationId: 'verify-1' });
    const data = done.data as { status: string; result: { synthesizedResponse: string; agents: unknown[] } };
    expect(data.status).toBe('complete');
    expect(data.result).toMatchObject({ synthesisMethod: 'merge', totalTokens: 22, totalCost: { total: 0.03 } });
    expect(data.result.synthesizedResponse).toHaveLength(2000);
    expect(data.result.agents).toEqual([
      { agentId: 'a0', model: 'default', tokens: 10, cost: 0.01 },
      { agentId: 'a1', model: 'default', tokens: 12, cost: 0.02, error: 'Agent timed out' },
    ]);
    expect(JSON.stringify(done)).not.toContain('must not be echoed');
    expect(JSON.stringify(done)).not.toContain('full answer, not echoed');
  });

  it('says why a run ended without a result, and says nothing when it was simply cancelled', async () => {
    await call({ action: 'start', instanceId: 'inst-in', prompt: 'x' });
    await call({ action: 'start', instanceId: 'inst-in', prompt: 'y' });
    coordinator.listeners.get('verification:error')!({ request: { id: 'verify-1' }, error: new Error('No handler registered') });
    // An error for a run the app started for a real session is not recorded here.
    coordinator.listeners.get('verification:error')!({ request: { id: 'verify-other' }, error: new Error('other') });

    expect(await call({ action: 'result', verificationId: 'verify-1' })).toMatchObject({
      success: true, data: { status: 'ended', error: 'No handler registered' },
    });
    expect(await call({ action: 'result', verificationId: 'verify-2' })).toEqual({ success: true, data: { status: 'ended' } });
  });

  it('applies the trusted-sender check before anything else', async () => {
    handlers.clear();
    const ensureTrustedSender = vi.fn(() => ({
      success: false, error: { code: 'UNTRUSTED', message: 'no', timestamp: 0 },
    }));
    registerLiveTestMultiVerifyHandler({ instanceManager, ensureTrustedSender });
    expect(await call({ action: 'start', instanceId: 'inst-in', prompt: 'x' })).toMatchObject({ error: { code: 'UNTRUSTED' } });
    expect(coordinator.startVerification).not.toHaveBeenCalled();
  });
});
