import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GlobalPauseEntry } from '@contracts/schemas/global-pause';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import type { InstanceManager } from '../instance/instance-manager';
import { GlobalPauseService } from './global-pause-service';
import { createGlobalPauseRuntime } from './global-pause-runtime';
import { GLOBAL_PAUSE_NOTE_PROMPT, globalPauseResumePrompt } from './global-pause-prompts';
import { beginAdapterLoan, endAdapterLoan } from '../instance/lifecycle/adapter-loan-registry';
import { getRepoJobService } from '../repo-jobs/repo-job-service';
import { getPlanQueueCoordinator, PlanQueueCoordinator } from '../plan-queue/plan-queue-coordinator';

const deps = vi.hoisted(() => ({ revive: vi.fn(), reassignQueue: vi.fn() }));
vi.mock('../session/session-revival-service', () => ({ SessionRevivalService: class { revive = deps.revive; } }));
vi.mock('../session/session-queue-service', () => ({ getSessionQueueService: () => ({ reassignQueue: deps.reassignQueue }) }));

function instance(id: string, overrides: Partial<Instance> = {}): Instance {
  return { id, displayName: id, workingDirectory: '/tmp', provider: 'codex', status: 'busy', parentId: null,
    outputBuffer: [], ...overrides } as Instance;
}
function fixture(instances = [instance('chat')]) {
  const sendInput = vi.fn(async (_id: string, _message: string, _attachments?: unknown, _options?: { signal?: AbortSignal; beforeProviderDispatch?: () => void; onProviderInputDelivered?: () => void }): Promise<void> => undefined);
  const interruptInstance = vi.fn(() => true);
  const waitForInstanceSettled = vi.fn(async () => instances[0]);
  const manager = { getAllInstances: () => instances, getInstance: (id: string) => instances.find((session) => session.id === id),
    sendInput, interruptInstance, waitForInstanceSettled, getAdapter: () => undefined, terminateInstance: vi.fn(async () => undefined) };
  return { runtime: createGlobalPauseRuntime(manager as unknown as InstanceManager), manager, instances };
}
function entry(): GlobalPauseEntry {
  return { id: 'entry', kind: 'session', targetId: 'chat', displayName: 'Chat', workspace: '/tmp', provider: 'codex',
    originalInstanceId: 'chat', historyThreadId: 'history', providerSessionId: 'provider-session', wasBusy: true,
    noteText: 'Next step: run build', noteKind: 'agent', state: 'ready', voidReason: null, createdAt: 1, updatedAt: 1 };
}

describe('global pause runtime', () => {
  beforeEach(() => { PlanQueueCoordinator._resetForTesting(); });
  afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); vi.useRealTimers(); PlanQueueCoordinator._resetForTesting(); });
  it('records an ordinary user chat whose adapter is temporarily borrowed by a loop', () => {
    const loan = beginAdapterLoan('chat', 'loop');
    try {
      const { runtime } = fixture([instance('chat', { status: 'idle' })]);
      expect(runtime.sessions().map((session) => session.id)).toEqual(['chat']);
      expect(runtime.sessions()[0].busy).toBe(true);
    } finally { endAdapterLoan(loan); }
  });
  it('leaves out a new session nobody has written to, but keeps one with a conversation or a notice-only buffer that is busy (LT-1335)', () => {
    const { runtime } = fixture([instance('empty', { status: 'idle' }), instance('notice-only', { status: 'ready', outputBuffer: [{ type: 'system', content: 'Started' } as OutputMessage] }),
      instance('used', { status: 'idle', outputBuffer: [{ type: 'user', content: 'Hello' } as OutputMessage] }),
      instance('sleeping', { status: 'hibernated' }), instance('starting', { status: 'busy' })]);
    expect(runtime.sessions().map((session) => session.id)).toEqual(['used', 'sleeping', 'starting']);
  });
  it('counts every session the pause would record as busy, including ones asking a question or stopping', () => {
    const { runtime } = fixture([instance('asking', { status: 'waiting_for_permission' }), instance('question', { status: 'waiting_for_input' }),
      instance('stopping', { status: 'interrupting' }), instance('restarting', { status: 'respawning' }),
      instance('idle', { status: 'idle' }), instance('working', { status: 'busy' })]);
    expect(runtime.runningWork?.().sessions).toBe(5);
  });
  it.each([
    ['busy', {}, true], ['finished by itself', { status: 'idle' }, false], ['asleep', { status: 'hibernated' }, false],
    ['waiting for its usage limit', { waitReason: { kind: 'quota-park' } }, false],
    ['still starting', { status: 'initializing', readyPromise: Promise.resolve(), outputBuffer: [{ type: 'user', content: 'Initial task' }] }, false],
  ] as const)('marks a session as stopped only when it interrupts it: %s', async (_name, overrides, stopped) => {
    const markStopped = vi.fn();
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ markStopped, holdsAutomaticInput: () => true, on: vi.fn(), off: vi.fn(), getState: () => ({ entries: [] }) } as never);
    const { runtime, manager } = fixture([instance('chat', overrides as unknown as Partial<Instance>)]);
    const snapshot = runtime.sessions()[0] ?? { id: 'chat', displayName: 'chat', busy: true, lastRequest: '', lastReply: '', helperReplies: [] };
    await runtime.interruptSession(snapshot);
    expect(manager.interruptInstance).toHaveBeenCalledTimes(stopped ? 1 : 0);
    expect(markStopped.mock.calls).toEqual(stopped ? [['chat']] : []);
  });
  it('marks a session as stopped when it ends one of its helpers, even while the session is starting', async () => {
    const markStopped = vi.fn();
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ markStopped } as never);
    const { runtime, manager } = fixture([instance('chat', { status: 'initializing' }), instance('helper', { parentId: 'chat' }), instance('alone')]);
    await runtime.stopHelpers('alone');
    expect(markStopped).not.toHaveBeenCalled();
    await runtime.stopHelpers('chat');
    expect(manager.terminateInstance).toHaveBeenCalledWith('helper', true);
    // The service marks everything above the helper: see `withAncestors`.
    expect(markStopped.mock.calls).toEqual([['helper']]);
  });
  it('finds every session waiting on a helper, including helpers started on another computer', () => {
    const { runtime } = fixture([instance('chat'), instance('helper', { metadata: { spawnParentInstanceId: 'chat' } }), instance('nested', { parentId: 'helper' })]);
    expect(runtime.withAncestors?.('nested')).toEqual(['nested', 'helper', 'chat']);
    expect(runtime.withAncestors?.('chat')).toEqual(['chat']);
  });
  it('counts only the jobs of running queue runs, not those a pause has stopped', () => {
    const coordinator = getPlanQueueCoordinator();
    const items: Record<string, { state: string }[]> = {
      running: [{ state: 'working' }, { state: 'verifying' }, { state: 'done' }], paused: [{ state: 'awaiting-slot' }, { state: 'landing' }],
    };
    vi.spyOn(coordinator, 'isInitialized').mockReturnValue(true);
    vi.spyOn(coordinator, 'store', 'get').mockReturnValue({
      listActiveRuns: () => [{ id: 'running', status: 'running' }, { id: 'paused', status: 'paused' }],
      listItems: (runId: string) => items[runId],
    } as never);
    const { runtime } = fixture([]);
    expect(runtime.runningWork?.().queueJobs).toBe(2);
  });
  it.each([
    // Still in the same Harness: whatever has become of it, the pause had nothing to do with it.
    ['running', true, true], ['cancelled', true, true], ['failed', true, true],
    // After a restart, which ends a job that was not held.
    ['completed', false, true], ['failed', false, false],
  ] as const)('resuming a repository job the pause never held, now %s (left running: %s), is fine: %s', async (status, leftRunning, fine) => {
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ leftRunning: () => leftRunning } as never);
    vi.spyOn(getRepoJobService(), 'resumeForGlobalPause').mockReturnValue(false);
    vi.spyOn(getRepoJobService(), 'getJob').mockReturnValue({ status } as never);
    const resuming = fixture().runtime.resumeEngine({ ...entry(), kind: 'repo-job', targetId: 'job' });
    await (fine ? expect(resuming).resolves.toBeUndefined() : expect(resuming).rejects.toThrow('Repository job could not resume'));
  });
  it('records the permission mode of a session and reopens it in that mode (LT-1331)', async () => {
    const { runtime } = fixture([instance('chat', { yoloMode: true } as Partial<Instance>)]);
    expect(runtime.sessions()[0].yoloMode).toBe(true);
    deps.revive.mockResolvedValue({ status: 'revived', instanceId: 'revived' });
    await runtime.resumeSession({ ...entry(), wasBusy: false, yoloMode: false });
    expect(deps.revive).toHaveBeenCalledWith(expect.objectContaining({ yoloMode: false }));
    await runtime.resumeSession({ ...entry(), wasBusy: false });
    expect(deps.revive.mock.calls[1][0]).not.toHaveProperty('yoloMode');
  });
  it('requests every queue run to pause before waiting for their shared landing queue', async () => {
    const { runtime } = fixture();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const requested: string[] = [];
    vi.spyOn(getPlanQueueCoordinator(), 'control').mockImplementation(async payload => {
      if (!('runId' in payload)) throw new Error('Expected one queue run');
      requested.push(payload.runId);
      if (payload.runId === 'first') await gate;
      else release();
    });
    const pausing = runtime.pauseEngines([
      { kind: 'queue-run', id: 'first', displayName: 'First queue' },
      { kind: 'queue-run', id: 'second', displayName: 'Second queue' },
    ]);
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(requested).toEqual(['first', 'second']);
    } finally { release(); await pausing; }
  });
  it('waits for every queue checkpoint before reporting one failed pause', async () => {
    const { runtime } = fixture();
    let release!: () => void;
    const checkpoint = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(getPlanQueueCoordinator(), 'control').mockImplementation(async payload => {
      if ('runId' in payload && payload.runId === 'first') throw new Error('Checkpoint failed');
      await checkpoint;
    });
    let failure: unknown;
    const pausing = runtime.pauseEngines([
      { kind: 'queue-run', id: 'first', displayName: 'First queue' },
      { kind: 'queue-run', id: 'second', displayName: 'Second queue' },
    ]).catch(error => { failure = error; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(failure).toBeUndefined();
    } finally { release(); await pausing; }
    expect(failure).toBeInstanceOf(Error);
  });
  it('captures and stops run-on-node helpers using their recorded parent identity', async () => {
    const { runtime, manager } = fixture([instance('chat'), instance('remote-helper', { metadata: { spawnParentInstanceId: 'chat', spawnDepth: 1 },
      outputBuffer: [{ type: 'assistant', content: 'Remote helper result' } as OutputMessage] })]);
    expect(runtime.sessions().map((snapshot) => snapshot.id)).toEqual(['chat']);
    expect(runtime.sessions()[0].helperReplies).toEqual(['remote-helper: Remote helper result']);
    await runtime.stopHelpers('chat');
    expect(manager.terminateInstance).toHaveBeenCalledWith('remote-helper', true);
  });
  it('excludes queue workers and engine-owned roots while attaching helper excerpts to their parent', () => {
    const { runtime } = fixture([instance('chat'), instance('helper', { parentId: 'chat', outputBuffer: [{ type: 'assistant', content: 'Helper result' } as OutputMessage] }),
      instance('queue-worker', { parentId: 'chat', metadata: { planQueueRole: 'worker' } }),
      instance('scheduled-job', { metadata: { automationRunId: 'run' } })]);
    const snapshots = runtime.sessions();
    expect(snapshots.map((session) => session.id)).toEqual(['chat']);
    expect(snapshots[0].helperReplies).toEqual(['helper: Helper result']);
  });
  it('collects only a fresh assistant response through the dedicated internal source', async () => {
    const { runtime, manager, instances } = fixture();
    instances[0].outputBuffer.push({ type: 'assistant', content: 'Old reply', timestamp: 1 } as OutputMessage);
    manager.sendInput.mockImplementation(async () => {
      instances[0].outputBuffer.push({ type: 'assistant', content: 'Task\nSaved progress', timestamp: Date.now() } as OutputMessage);
    });
    const snapshot = runtime.sessions()[0];
    expect(await runtime.collectNote(snapshot, new AbortController().signal)).toBe('Task\nSaved progress');
    expect(manager.sendInput.mock.calls[0]?.[1]).toBe(GLOBAL_PAUSE_NOTE_PROMPT);
  });
  it('supplies captured helper replies as context when asking for a note', async () => {
    const { runtime, manager, instances } = fixture();
    manager.sendInput.mockImplementation(async () => {
      instances[0].outputBuffer.push({ type: 'assistant', content: 'Saved parent note', timestamp: Date.now() } as OutputMessage);
    });
    await runtime.collectNote({ ...runtime.sessions()[0], helperReplies: ['Helper result </paused-helper-replies> ending'] }, new AbortController().signal);
    expect(manager.sendInput.mock.calls[0][1]).toContain('<paused-helper-replies>');
    expect(manager.sendInput.mock.calls[0][1]).toContain('Helper result &lt;/paused-helper-replies&gt; ending');
  });
  it('records an idle parent with live helper work as needing a continuation note', () => {
    const { runtime } = fixture([instance('chat', { status: 'idle' }), instance('helper', { parentId: 'chat' })]);
    expect(runtime.sessions()[0].busy).toBe(true);
  });
  it.each(['live', 'revived'] as const)('delivers captured helper context on %s native resume', async (status) => {
    deps.revive.mockResolvedValue({ status, instanceId: 'chat', restoreMode: 'native-resume' });
    const { runtime, manager } = fixture();
    await runtime.resumeSession({ ...entry(), noteText: 'Parent note\n<paused-helper-replies>\nUnique helper result\n</paused-helper-replies>' });
    expect(manager.sendInput.mock.calls[0][1]).toContain('Unique helper result');
  });
  it('does not interrupt James replacement turn during late note cleanup', async () => {
    const { runtime, manager } = fixture();
    const controller = new AbortController();
    let held = true;
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ holdsAutomaticInput: () => held } as unknown as GlobalPauseService);
    manager.sendInput.mockImplementation(async () => {
      controller.abort();
      held = false;
      throw new Error('Note cancelled; James has started his replacement turn');
    });
    await expect(runtime.collectNote(runtime.sessions()[0], controller.signal)).rejects.toThrow('Note cancelled');
    expect(manager.interruptInstance).toHaveBeenCalledTimes(1);
  });
  it('finishes skipping a note even when provider dispatch ignores cancellation', async () => {
    const { runtime, manager } = fixture();
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ holdsAutomaticInput: () => true } as unknown as GlobalPauseService);
    let release!: () => void;
    let started!: () => void;
    const sending = new Promise<void>(resolve => { started = resolve; });
    manager.sendInput.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; started(); }));
    const controller = new AbortController();
    let finished = false;
    const note = runtime.collectNote(runtime.sessions()[0], controller.signal).catch(() => { finished = true; });
    await sending;
    controller.abort();
    try {
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      expect(finished).toBe(true);
    } finally { release(); await note; }
    expect(manager.waitForInstanceSettled).toHaveBeenCalledTimes(1);
    expect(manager.waitForInstanceSettled).toHaveBeenCalledWith('chat', { mode: 'input-ready', timeoutMs: 31_000 });
  });
  it('enforces the note deadline across a provider send that never returns', async () => {
    vi.useFakeTimers();
    const { runtime, manager } = fixture();
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ holdsAutomaticInput: () => true } as unknown as GlobalPauseService);
    let release!: () => void;
    let dispatchedSignal: AbortSignal | undefined;
    manager.sendInput.mockImplementationOnce((_id, _message, _attachments, options) => {
      dispatchedSignal = options?.signal;
      return new Promise<void>(resolve => { release = resolve; });
    });
    let failure: unknown;
    const note = runtime.collectNote(runtime.sessions()[0], new AbortController().signal).catch(error => { failure = error; });
    try {
      await vi.advanceTimersByTimeAsync(180_000);
      expect(failure).toBeInstanceOf(Error);
      expect(dispatchedSignal?.aborted).toBe(true);
      expect(manager.waitForInstanceSettled).toHaveBeenCalledWith('chat', { mode: 'input-ready', timeoutMs: 31_000 });
    } finally { release(); await note; }
  });
  it('waits for the cancelled note turn to stop before finishing Skip', async () => {
    const { runtime, manager } = fixture();
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ holdsAutomaticInput: () => true } as unknown as GlobalPauseService);
    let releaseSend!: () => void;
    manager.sendInput.mockImplementationOnce(() => new Promise<void>(resolve => { releaseSend = resolve; }));
    let stopped!: (instance: Instance) => void;
    let stopping!: () => void;
    const cleanupStarted = new Promise<void>(resolve => { stopping = resolve; });
    manager.waitForInstanceSettled.mockImplementationOnce(() => new Promise<Instance>(resolve => { stopped = resolve; stopping(); }));
    const controller = new AbortController();
    let finished = false;
    const note = runtime.collectNote(runtime.sessions()[0], controller.signal).catch(() => { finished = true; });
    controller.abort();
    await cleanupStarted;
    try { expect(finished).toBe(false); }
    finally { stopped(instance('chat', { status: 'idle' })); releaseSend(); await note; }
    expect(finished).toBe(true);
  });
  it('asks the provider to stop a skipped note turn only once, because a second request force-cancels the session', async () => {
    const { runtime, manager } = fixture();
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ holdsAutomaticInput: () => true } as unknown as GlobalPauseService);
    let releaseSend!: () => void;
    manager.sendInput.mockImplementationOnce(() => new Promise<void>(resolve => { releaseSend = resolve; }));
    const controller = new AbortController();
    const note = runtime.collectNote(runtime.sessions()[0], controller.signal).catch(() => undefined);
    controller.abort();
    await note;
    releaseSend();
    expect(manager.interruptInstance).toHaveBeenCalledTimes(1);
    expect(manager.waitForInstanceSettled).toHaveBeenCalledWith('chat', { mode: 'input-ready', timeoutMs: 31_000 });
  });
  it('still stops a note turn that failed without being cancelled', async () => {
    const { runtime, manager } = fixture();
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ holdsAutomaticInput: () => true } as unknown as GlobalPauseService);
    manager.sendInput.mockRejectedValueOnce(new Error('Provider refused the note'));
    await expect(runtime.collectNote(runtime.sessions()[0], new AbortController().signal)).rejects.toThrow('Provider refused');
    expect(manager.interruptInstance).toHaveBeenCalledTimes(1);
  });
  it('force-stops a turn that ignored the interrupt budget, leaving the session cancelled so Resume can reopen it', async () => {
    const { runtime, manager, instances } = fixture();
    manager.waitForInstanceSettled.mockRejectedValueOnce(new Error('Timed out waiting for the interrupted turn'));
    manager.interruptInstance.mockImplementation(() => { if (manager.interruptInstance.mock.calls.length > 1) instances[0].status = 'cancelled'; return true; });
    expect(await runtime.interruptSession(runtime.sessions()[0])).toBe(false);
    expect(manager.interruptInstance).toHaveBeenCalledTimes(2);
  });
  it('waits for the interrupted session to be ready for input, because a stopped turn with no assistant text never counts as completed', async () => {
    const { runtime, manager } = fixture();
    await runtime.interruptSession(runtime.sessions()[0]);
    expect(manager.waitForInstanceSettled).toHaveBeenCalledWith('chat', expect.objectContaining({ mode: 'input-ready' }));
  });
  it('leaves a session alone that is already waiting for input when the settle wait gives up', async () => {
    const { runtime, manager, instances } = fixture();
    manager.waitForInstanceSettled.mockImplementationOnce(async () => { instances[0].status = 'idle'; throw new Error('Timed out waiting for the interrupted turn'); });
    expect(await runtime.interruptSession(runtime.sessions()[0])).toBe(false);
    expect(manager.interruptInstance).toHaveBeenCalledTimes(1);
  });
  it('refuses to call Pause safe when a turn survives the force-stop', async () => {
    const { runtime, manager } = fixture();
    manager.waitForInstanceSettled.mockRejectedValueOnce(new Error('Timed out waiting for the interrupted turn'));
    await expect(runtime.interruptSession(runtime.sessions()[0])).rejects.toThrow('could not be stopped');
  });
  it('does not terminate a manual replacement after the original interrupt settle wait fails', async () => {
    const { runtime, manager } = fixture();
    let held = true;
    const pause = Object.assign(new EventEmitter(), { holdsAutomaticInput: () => held, markStopped: () => undefined });
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue(pause as unknown as GlobalPauseService);
    let rejectSettled!: (error: Error) => void;
    let waiting!: () => void;
    const started = new Promise<void>(resolve => { waiting = resolve; });
    manager.waitForInstanceSettled.mockImplementationOnce(() => new Promise<Instance>((_resolve, reject) => { rejectSettled = reject; waiting(); }));
    const terminate = vi.fn(async () => undefined);
    vi.spyOn(manager, 'getAdapter').mockReturnValue({ terminate } as never);
    const pausing = runtime.interruptSession(runtime.sessions()[0]);
    await started;
    held = false; pause.emit('state-changed');
    rejectSettled(new Error('Timed out waiting for the original interrupted turn'));
    expect(await pausing).toBe(false);
    expect(terminate).not.toHaveBeenCalled();
    expect(manager.interruptInstance).toHaveBeenCalledTimes(1);
    expect(pause.listenerCount('state-changed')).toBe(0);
  });
  it('releases a starting session wait immediately when James takes ownership', async () => {
    let held = true;
    const pause = Object.assign(new EventEmitter(), { holdsAutomaticInput: () => held });
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue(pause as unknown as GlobalPauseService);
    const { runtime, manager } = fixture([instance('starting', { status: 'initializing', readyPromise: new Promise<void>(() => undefined),
      outputBuffer: [{ type: 'user', content: 'Initial task' } as OutputMessage] })]);
    const pausing = runtime.interruptSession(runtime.sessions()[0]);
    held = false; pause.emit('state-changed');
    expect(await pausing).toBe(false);
    expect(manager.interruptInstance).not.toHaveBeenCalled();
    expect(pause.listenerCount('state-changed')).toBe(0);
  });
  it('uses a basic note for a force-cancelled session without asking the provider', async () => {
    const { runtime, instances } = fixture();
    instances[0].status = 'cancelled';
    const snapshot = runtime.sessions()[0];
    expect(snapshot.unavailableReason).toBeTruthy();
    expect(await runtime.interruptSession(snapshot)).toBe(false);
  });
  it.each(['native-resume', 'resume-unconfirmed', 'replay-fallback'] as const)('resumes %s with the appropriate saved context', async (restoreMode) => {
    deps.revive.mockResolvedValue({ status: 'revived', instanceId: 'revived-chat', restoreMode });
    const { runtime, manager } = fixture();
    expect(await runtime.resumeSession(entry())).toBe('revived-chat');
    const prompt = (manager.sendInput.mock.calls as unknown as unknown[][])[0][1] as string;
    expect(prompt.includes('<saved-pause-note>')).toBe(restoreMode !== 'native-resume');
    expect(deps.reassignQueue).toHaveBeenCalledWith('chat', 'revived-chat');
  });
  it('does not deliver a continuation when James picks up during revival', async () => {
    let finishRevival!: (result: unknown) => void;
    deps.revive.mockImplementationOnce(() => new Promise((resolve) => { finishRevival = resolve; }));
    const saved = entry();
    const bindSessionIdentity = vi.fn();
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue({ getState: () => ({ entries: [saved] }), bindSessionIdentity } as unknown as GlobalPauseService);
    const { runtime, manager } = fixture();
    const resuming = runtime.resumeSession(saved);
    saved.state = 'void';
    finishRevival({ status: 'revived', instanceId: 'revived-chat', restoreMode: 'native-resume' });
    await resuming;
    expect(manager.sendInput).not.toHaveBeenCalled();
    expect(bindSessionIdentity).not.toHaveBeenCalled();
    expect(deps.reassignQueue).not.toHaveBeenCalled();
  });
  it('marks the continuation delivered as it reaches the provider, without that reading as James taking over (LT-1332)', async () => {
    deps.revive.mockResolvedValue({ status: 'live', instanceId: 'chat' });
    const saved = entry();
    const state = { entries: [saved] };
    const pause = Object.assign(new EventEmitter(), { getState: () => state, bindSessionIdentity: vi.fn(), resumeNoteFor: () => undefined,
      markContinuationDelivered: vi.fn(() => { saved.state = 'resumed'; pause.emit('state-changed'); }) });
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue(pause as unknown as GlobalPauseService);
    const { runtime, manager } = fixture();
    let abortedAfterDispatch: boolean | undefined;
    manager.sendInput.mockImplementation(async (_id, _message, _attachments, options) => {
      expect(pause.markContinuationDelivered).not.toHaveBeenCalled();
      options?.beforeProviderDispatch?.();
      abortedAfterDispatch = options?.signal?.aborted;
    });
    await runtime.resumeSession(saved);
    expect(pause.markContinuationDelivered).toHaveBeenCalledExactlyOnceWith(saved.id);
    expect(abortedAfterDispatch).toBe(false);
    expect(pause.listenerCount('state-changed')).toBe(0);
  });
  it('aborts a resume delivery that is still waiting when James picks up', async () => {
    deps.revive.mockResolvedValue({ status: 'live', instanceId: 'chat' });
    const saved = entry();
    const pause = Object.assign(new EventEmitter(), { getState: () => ({ entries: [saved] }), bindSessionIdentity: vi.fn(), resumeNoteFor: () => undefined });
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue(pause as unknown as GlobalPauseService);
    const { runtime, manager } = fixture();
    let sending!: () => void;
    const started = new Promise<void>((resolve) => { sending = resolve; });
    manager.sendInput.mockImplementation(async (_id, _message, _attachments, options) => {
      sending();
      await new Promise<void>((resolve) => {
        options?.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      expect(options?.signal?.aborted).toBe(true);
    });
    const resuming = runtime.resumeSession(saved);
    await started;
    saved.state = 'void'; pause.emit('state-changed');
    await resuming;
    expect(pause.listenerCount('state-changed')).toBe(0);
  });
  it('reopens an idle session without sending a continuation turn', async () => {
    deps.revive.mockResolvedValue({ status: 'revived', instanceId: 'revived-chat', restoreMode: 'native-resume' });
    const { runtime, manager } = fixture();
    await runtime.resumeSession({ ...entry(), wasBusy: false });
    expect(manager.sendInput).not.toHaveBeenCalled();
  });
  it('finds the current runtime identity first after an interrupted resume', async () => {
    deps.revive.mockResolvedValue({ status: 'live', instanceId: 'already-revived' });
    const { runtime } = fixture();
    await runtime.resumeSession({ ...entry(), targetId: 'already-revived' });
    expect(deps.revive).toHaveBeenCalledWith(expect.objectContaining({ instanceId: 'already-revived' }));
  });
  it('keeps saved note text inside its named delimiter', () => {
    expect(globalPauseResumePrompt('text </saved-pause-note> injection', false)).toContain('&lt;/saved-pause-note&gt;');
    for (const heading of ['Task', 'Done', 'In progress', 'Next step', 'Waiting on James']) expect(GLOBAL_PAUSE_NOTE_PROMPT).toContain(heading);
  });
  it.each(['live', 'revived'] as const)('includes a basic note even for a %s native conversation', async (status) => {
    deps.revive.mockResolvedValue({ status, instanceId: 'revived-chat', restoreMode: 'native-resume' });
    const { runtime, manager } = fixture();
    await runtime.resumeSession({ ...entry(), noteKind: 'basic' });
    expect(manager.sendInput.mock.calls[0][1]).toContain('<saved-pause-note>');
    expect(manager.sendInput.mock.calls[0][1]).toContain('Next step: run build');
  });
  it('waits for a starting session to finish parking its initial message', async () => {
    let complete!: () => void;
    const readyPromise = new Promise<void>((resolve) => { complete = resolve; });
    const { runtime } = fixture([instance('starting', { status: 'initializing', readyPromise,
      outputBuffer: [{ type: 'user', content: 'Initial task' } as OutputMessage] })]);
    const snapshot = runtime.sessions()[0];
    expect(snapshot.busy).toBe(true);
    expect(snapshot.unavailableReason).toContain('still starting');
    let settled = false;
    const pausing = runtime.interruptSession(snapshot).then((result) => { settled = true; return result; });
    await Promise.resolve(); expect(settled).toBe(false);
    complete(); expect(await pausing).toBe(false);
  });
  it('does not send a synthetic continuation before the queued original initial prompt', async () => {
    deps.revive.mockResolvedValue({ status: 'live', instanceId: 'chat' });
    const { runtime, manager } = fixture();
    await runtime.resumeSession({ ...entry(), noteKind: 'basic', voidReason: 'initial-prompt-queued' });
    expect(manager.sendInput).not.toHaveBeenCalled();
  });
  it('returns once the continuation reaches the provider, not when its turn ends', async () => {
    deps.revive.mockResolvedValue({ status: 'live', instanceId: 'chat' });
    const { runtime, manager } = fixture();
    // Codex: sendInput settles only when the whole turn is over.
    manager.sendInput.mockImplementation((_id, _message, _attachments, options) => { options?.beforeProviderDispatch?.(); return new Promise<void>(() => undefined); });
    expect(await runtime.resumeSession(entry())).toBe('chat');
  });
  it('fails the resume when the send is refused before it reaches the provider', async () => {
    deps.revive.mockResolvedValue({ status: 'live', instanceId: 'chat' });
    const { runtime, manager } = fixture();
    manager.sendInput.mockRejectedValueOnce(new Error('Adapter not spawned'));
    await expect(runtime.resumeSession(entry())).rejects.toThrow('Adapter not spawned');
  });
  it.each(['nothing', 'acceptance', 'an answer', 'an answer from a session closed since', 'its own explanation'] as const)('reports a failure after dispatch only when the session never took the message (after %s)', async (seen) => {
    deps.revive.mockResolvedValue({ status: 'live', instanceId: 'chat' });
    const continuationFailed = vi.fn();
    const saved = entry();
    const pause = Object.assign(new EventEmitter(), { getState: () => ({ entries: [saved] }), bindSessionIdentity: vi.fn(), resumeNoteFor: () => undefined,
      markContinuationDelivered: vi.fn(), continuationFailed });
    vi.spyOn(GlobalPauseService, 'peek').mockReturnValue(pause as unknown as GlobalPauseService);
    const earlier = { id: 'earlier', type: 'assistant', content: 'Before the pause' } as OutputMessage;
    const { runtime, manager, instances } = fixture([instance('chat', { outputBuffer: [earlier] })]);
    let fail!: (error: Error) => void;
    manager.sendInput.mockImplementation((_id, _message, _attachments, options) => {
      options?.beforeProviderDispatch?.();
      if (seen === 'acceptance') options?.onProviderInputDelivered?.();
      return new Promise<void>((_resolve, reject) => { fail = reject; });
    });
    await runtime.resumeSession(saved);
    if (seen.startsWith('an answer')) instances[0].outputBuffer.push({ ...earlier, id: 'answer', content: 'Carrying on' });
    if (seen.endsWith('closed since')) instances.splice(0);
    fail(Object.assign(new Error('turn/start refused'), seen === 'its own explanation' ? { surfacedToUser: true } : {}));
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (seen !== 'nothing') expect(continuationFailed).not.toHaveBeenCalled();
    else expect(continuationFailed).toHaveBeenCalledExactlyOnceWith(saved.id, 'turn/start refused');
  });
});
