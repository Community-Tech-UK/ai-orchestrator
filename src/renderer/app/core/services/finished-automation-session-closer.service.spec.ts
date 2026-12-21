import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTHING_TO_DO_SENTINEL, QUIET_RUN_SENTINEL } from '../../../../shared/automations/run-reply-ending';
import type { AutomationRun, AutomationRunChangedEvent } from '../../../../shared/types/automation.types';
import type { OutputMessage } from '../../../../shared/types/instance.types';
import { InstanceStore } from '../state/instance.store';
import type { Instance } from '../state/instance/instance.types';
import { DraftService } from './draft.service';
import { CATCH_UP_LIMIT_MS, FinishedAutomationSessionCloser, mayCloseAfter } from './finished-automation-session-closer.service';
import { AutomationIpcService } from './ipc/automation-ipc.service';
import { BrowserGatewayIpcService } from './ipc/browser-gateway-ipc.service';
import { InstanceIpcService } from './ipc/instance-ipc.service';
import { MobileGatewayIpcService } from './ipc/mobile-gateway-ipc.service';

const JOB_PROMPT: OutputMessage = { id: 'm1', timestamp: 1, type: 'user', content: 'Check the councils' };
const REPLY: OutputMessage = { id: 'm2', timestamp: 2, type: 'assistant', content: `Two councils changed; both entered.\n${NOTHING_TO_DO_SENTINEL}` };
const PLAIN_REPLY: OutputMessage = { ...REPLY, content: 'Two councils changed. Shall I enter them?' };

function run(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1', automationId: 'a-1', status: 'succeeded', trigger: 'scheduled', scheduledAt: 1, startedAt: 1, finishedAt: 2,
    instanceId: 'job', loopRunId: null, error: null, outputSummary: 'Two councils changed.', outputFullRef: null,
    idempotencyKey: null, triggerSource: null, deliveryMode: 'notify', seenAt: null, createdAt: 1, updatedAt: 2,
    configSnapshot: {
      name: 'Councils', schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' }, trigger: { kind: 'schedule' },
      missedRunPolicy: 'notify', concurrencyPolicy: 'skip', destination: { kind: 'newInstance' },
      action: { prompt: 'Check the councils', workingDirectory: '/repo' },
    },
    result: null, attempt: 1, maxAttempts: 1,
    ...overrides,
  };
}

function session(overrides: Partial<Instance> = {}): Instance {
  return {
    id: 'job', status: 'idle', parentId: null, hasLoadedTranscript: true, outputBuffer: [JOB_PROMPT, REPLY],
    ...overrides,
  } as Instance;
}

/** Runs effects, then lets the main-process check before a close finish. */
async function tick(): Promise<void> {
  TestBed.tick();
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function setup(initial: Instance[] = [session()]) {
  const instances = signal<Instance[]>(initial);
  const selectedInstanceId = signal<string | null>(null);
  let runChanged: ((event: unknown) => void) | null = null;
  let phoneViewed: ((instanceId: string) => void) | null = null;
  const stopPhone = vi.fn();
  const unsubscribe = vi.fn();
  const store = {
    instances,
    selectedInstanceId,
    terminateInstance: vi.fn().mockResolvedValue(undefined),
    getQueuedMessageCount: vi.fn((_id: string) => 0),
  };
  const main = {
    listUserActionRequestsForInstance: vi.fn(async (_id: string) => ({ success: true, data: [] as unknown[] })),
    listApprovalRequests: vi.fn(async (_payload: { instanceId?: string }) => ({ success: true, data: { data: [] as unknown[] } })),
  };
  const drafts = { hasDraft: vi.fn((_id: string) => false), hasPendingFiles: vi.fn(() => false), getPendingFolders: vi.fn(() => [] as string[]) };
  TestBed.configureTestingModule({ providers: [
    { provide: InstanceStore, useValue: store },
    { provide: DraftService, useValue: drafts },
    { provide: AutomationIpcService, useValue: { onRunChanged: (callback: (event: unknown) => void) => { runChanged = callback; return unsubscribe; } } },
    { provide: InstanceIpcService, useValue: { listUserActionRequestsForInstance: main.listUserActionRequestsForInstance } },
    { provide: BrowserGatewayIpcService, useValue: { listApprovalRequests: main.listApprovalRequests } },
    { provide: MobileGatewayIpcService, useValue: { onCompletionViewed: (callback: (instanceId: string) => void) => { phoneViewed = callback; return stopPhone; } } },
  ] });
  TestBed.inject(FinishedAutomationSessionCloser);
  TestBed.tick();
  const finish = async (finished: AutomationRun = run(), extra: Partial<AutomationRunChangedEvent> = {}) => {
    runChanged?.({ automationId: finished.automationId, run: finished, ...extra });
    await tick();
  };
  const viewOnPhone = async (id: string) => { phoneViewed?.(id); await tick(); };
  return { instances, selectedInstanceId, store, drafts, main, unsubscribe, stopPhone, finish, viewOnPhone };
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.useRealTimers();
});

describe('mayCloseAfter', () => {
  it.each([
    ['a scheduled run', run(), true],
    ['a catch-up run', run({ trigger: 'catchUp' }), true],
    ['a run that reported done', run({ result: { outcome: 'done', notify: true } }), true],
    ['a run that reported it needs attention', run({ result: { outcome: 'needs_attention', notify: true } }), false],
    ['a run stopped at its token limit', run({ outcome: 'partial' }), false],
    ['a failed run', run({ status: 'failed' }), false],
    ['a Run now run, never taught the closing lines', run({ trigger: 'manual' }), false],
    ['a webhook run', run({ trigger: 'webhook' }), false],
    ['a run that woke an existing conversation', run({ configSnapshot: { ...run().configSnapshot!, destination: { kind: 'thread', instanceId: 'job', reviveIfArchived: false } } }), false],
    ['a loop run', run({ loopRunId: 'loop-1' }), false],
    ['a run with no session', run({ instanceId: null }), false],
  ])('%s: %s', (_label, candidate, expected) => {
    expect(mayCloseAfter(candidate)).toBe(expected);
  });
});

describe('FinishedAutomationSessionCloser', () => {
  it.each([
    ['nothing to do', REPLY],
    ['quiet', { ...REPLY, content: `Nothing new.\n${QUIET_RUN_SENTINEL}` }],
  ])('closes the session whose reply ended %s', async (_label, reply) => {
    const { store, finish } = setup([session({ outputBuffer: [JOB_PROMPT, reply] })]);
    await finish();
    expect(store.terminateInstance).toHaveBeenCalledExactlyOnceWith('job');
  });

  it.each([
    ['ends with a question', PLAIN_REPLY],
    ['only quotes a closing line', { ...REPLY, content: `I will not end with ${NOTHING_TO_DO_SENTINEL}.\nPlease check the councils.` }],
  ])('leaves the session open when the reply %s', async (_label, reply) => {
    const { store, finish } = setup([session({ outputBuffer: [JOB_PROMPT, reply] })]);
    await finish();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('ignores late delivery evidence for an already finished run', async () => {
    const { store, finish } = setup();
    await finish(run(), { updateKind: 'delivery-evidence' });
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('waits for the reply to reach the window, then closes the session once', async () => {
    const { instances, store, finish } = setup([session({ status: 'busy', outputBuffer: [JOB_PROMPT] })]);
    await finish();
    expect(store.terminateInstance).not.toHaveBeenCalled();

    instances.set([session()]);
    await tick();
    instances.set([session({ displayName: 'renamed' })]);
    await tick();
    expect(store.terminateInstance).toHaveBeenCalledExactlyOnceWith('job');
  });

  it('gives up on a reply that never reaches the window in time', async () => {
    vi.useFakeTimers();
    const { instances, store, finish } = setup([session({ status: 'busy', outputBuffer: [JOB_PROMPT] })]);
    await finish();
    vi.advanceTimersByTime(CATCH_UP_LIMIT_MS);
    instances.set([session()]);
    await tick();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('keeps a session that is open on screen, even after James moves away', async () => {
    const { selectedInstanceId, store, finish } = setup();
    selectedInstanceId.set('job');
    await tick();
    await finish();
    selectedInstanceId.set(null);
    await tick();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('keeps a session James opened on his phone, before or after its run ends', async () => {
    const before = setup();
    await before.viewOnPhone('job');
    await before.finish();
    expect(before.store.terminateInstance).not.toHaveBeenCalled();
    TestBed.resetTestingModule();

    const after = setup([session({ status: 'busy' })]);
    await after.finish();
    await after.viewOnPhone('job');
    after.instances.set([session()]);
    await tick();
    expect(after.store.terminateInstance).not.toHaveBeenCalled();
  });

  it.each([
    ['James typed into it', session({ outputBuffer: [JOB_PROMPT, { id: 'm3', timestamp: 1.5, type: 'user', content: 'and Leeds?', metadata: { inputOrigin: { kind: 'person', typedAt: 1.5 } } }, REPLY] })],
    ['a steer was sent into it', session({ outputBuffer: [JOB_PROMPT, { id: 'm3', timestamp: 1.5, type: 'user', content: 'also Leeds' }, REPLY] })],
    ['an earlier message James typed is kept beside the buffer', session({
      outputBuffer: [REPLY],
      retainedPrompts: [JOB_PROMPT, { id: 'r2', timestamp: 2, type: 'user', content: 'and Leeds?', metadata: { inputOrigin: { kind: 'person', typedAt: 2 } } }],
    })],
    ['it is waiting for a permission answer', session({ pendingApprovalCount: 1 })],
    ['background work is still running', session({ backgroundWork: { count: 1, since: 2 } })],
    ['it is waiting to wake itself up later', session({ wakeupDueAt: 10_000 })],
    ['its transcript has not loaded', session({ hasLoadedTranscript: false })],
    ['it failed', session({ status: 'error' })],
  ])('keeps the session when %s', async (_label, instance) => {
    const { store, finish } = setup([instance]);
    await finish();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('keeps a session that carried on after its closing reply, even once it is idle again', async () => {
    const { instances, store, finish } = setup([session({ status: 'busy' })]);
    await finish();
    instances.set([session({ outputBuffer: [JOB_PROMPT, REPLY, { id: 'm3', timestamp: 0, type: 'assistant', content: 'The upload finished. Shall I send it?' }] })]);
    await tick();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it.each([
    ['a Harness note', { id: 'n1', timestamp: 0, type: 'system', content: 'Carry on', metadata: { internalInput: { actor: 'harness', source: 'async-work-continuation' } } }],
    ['a helper\'s report', { id: 'orch-1', timestamp: 0, type: 'system', content: 'Helper finished', metadata: { source: 'orchestration', action: 'child_completed', status: 'SUCCESS' } }],
  ] as [string, OutputMessage][])('keeps a session that %s woke after the closing reply, whatever the clocks say', async (_label, notice) => {
    const { instances, store, finish } = setup([session({ status: 'busy', outputBuffer: [JOB_PROMPT, REPLY, notice] })]);
    await finish();
    instances.set([session({ outputBuffer: [JOB_PROMPT, REPLY, notice] })]);
    await tick();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('closes a session whose closing reply is followed only by an ordinary system line', async () => {
    const { store, finish } = setup([session({ outputBuffer: [JOB_PROMPT, REPLY, { id: 's1', timestamp: 3, type: 'system', content: 'Context compacted' }] })]);
    await finish();
    expect(store.terminateInstance).toHaveBeenCalledExactlyOnceWith('job');
  });

  it('counts the job prompt once when it is both retained and still in the buffer', async () => {
    const { store, finish } = setup([session({ retainedPrompts: [{ ...JOB_PROMPT, id: 'msg-0' }] })]);
    await finish();
    expect(store.terminateInstance).toHaveBeenCalledExactlyOnceWith('job');
  });

  it('ignores Harness notices sent before the closing reply', async () => {
    const notice: OutputMessage = { id: 'n1', timestamp: 1.5, type: 'system', content: 'Carry on', metadata: { internalInput: { actor: 'harness', source: 'async-work-continuation' } } };
    const { store, finish } = setup([session({ outputBuffer: [JOB_PROMPT, notice, REPLY] })]);
    await finish();
    expect(store.terminateInstance).toHaveBeenCalledExactlyOnceWith('job');
  });

  it.each([
    ['a draft', (d: ReturnType<typeof setup>) => d.drafts.hasDraft.mockReturnValue(true)],
    ['attached files', (d: ReturnType<typeof setup>) => d.drafts.hasPendingFiles.mockReturnValue(true)],
    ['attached folders', (d: ReturnType<typeof setup>) => d.drafts.getPendingFolders.mockReturnValue(['/repo'])],
    ['queued messages', (d: ReturnType<typeof setup>) => d.store.getQueuedMessageCount.mockReturnValue(1)],
  ])('keeps a session with %s waiting to send', async (_label, arrange) => {
    const harness = setup();
    await arrange(harness);
    await harness.finish();
    expect(harness.store.terminateInstance).not.toHaveBeenCalled();
  });

  it('keeps the job open while a helper at any depth has not ended, even once it is idle', async () => {
    const child = { id: 'helper', status: 'terminated', parentId: 'job', outputBuffer: [] } as unknown as Instance;
    const grandchild = { id: 'sub', status: 'busy', parentId: 'helper', outputBuffer: [] } as unknown as Instance;
    const { instances, store, finish } = setup([session(), child, grandchild]);
    await finish();
    instances.set([session(), child, { ...grandchild, status: 'idle' }]);
    await tick();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('keeps a session whose helper\'s own helper needs James', async () => {
    const { store, finish } = setup([session(),
      { id: 'helper', status: 'terminated', parentId: 'job', outputBuffer: [] } as unknown as Instance,
      { id: 'sub', status: 'waiting_for_input', parentId: 'helper', outputBuffer: [] } as unknown as Instance]);
    await finish();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('closes a session whose closing reply is followed only by an empty reply', async () => {
    const { store, finish } = setup([session({ outputBuffer: [JOB_PROMPT, REPLY, { id: 'm3', timestamp: 3, type: 'assistant', content: '  ' }] })]);
    await finish();
    expect(store.terminateInstance).toHaveBeenCalledExactlyOnceWith('job');
  });

  describe('a helper, which closing the job would close too', () => {
    // Ended unless a case says otherwise, so each case shows what alone keeps the job open.
    const helper = (overrides: Partial<Instance> = {}) =>
      ({ id: 'helper', status: 'terminated', parentId: 'job', outputBuffer: [], ...overrides }) as unknown as Instance;

    it.each(['terminated', 'cancelled', 'superseded'] as const)('lets the job close when it was %s and is untouched', async status => {
      const { store, finish } = setup([session(), helper({ status })]);
      await finish();
      expect(store.terminateInstance).toHaveBeenCalledExactlyOnceWith('job');
    });

    it.each(['idle', 'hibernated', 'busy', 'error'] as const)('keeps the job open when the helper is %s', async status => {
      const { store, finish } = setup([session(), helper({ status })]);
      await finish();
      expect(store.terminateInstance).not.toHaveBeenCalled();
    });

    it.each([
      ['is open on screen', (h: ReturnType<typeof setup>) => h.selectedInstanceId.set('helper')],
      ['was opened on the phone', async (h: ReturnType<typeof setup>) => h.viewOnPhone('helper')],
      ['has a draft', (h: ReturnType<typeof setup>) => h.drafts.hasDraft.mockImplementation((id: string) => id === 'helper')],
      ['has queued messages', (h: ReturnType<typeof setup>) => h.store.getQueuedMessageCount.mockImplementation((id: string) => (id === 'helper' ? 1 : 0))],
    ])('keeps the job open when the helper %s', async (_label, arrange) => {
      const harness = setup([session(), helper()]);
      await arrange(harness);
      await tick();
      await harness.finish();
      expect(harness.store.terminateInstance).not.toHaveBeenCalled();
    });

    it.each([
      ['was typed into', helper({ outputBuffer: [{ id: 'h1', timestamp: 3, type: 'user', content: 'why?', metadata: { inputOrigin: { kind: 'person', typedAt: 3 } } }] })],
      ['has background work running', helper({ backgroundWork: { count: 1, since: 2 } })],
      ['is waiting to wake itself up', helper({ wakeupDueAt: 10_000 })],
      ['is waiting for a permission answer', helper({ pendingApprovalCount: 1 })],
    ])('keeps the job open when the helper %s', async (_label, child) => {
      const { store, finish } = setup([session(), child]);
      await finish();
      expect(store.terminateInstance).not.toHaveBeenCalled();
    });
  });

  describe('the last check with the main process', () => {
    it('asks about the job and every helper before closing', async () => {
      const { main, store, finish } = setup([session(), { id: 'helper', status: 'terminated', parentId: 'job', outputBuffer: [] } as unknown as Instance]);
      await finish();
      expect(main.listUserActionRequestsForInstance.mock.calls.map(([id]) => id).sort()).toEqual(['helper', 'job']);
      expect(main.listApprovalRequests.mock.calls.map(([payload]) => payload.instanceId).sort()).toEqual(['helper', 'job']);
      expect(store.terminateInstance).toHaveBeenCalledExactlyOnceWith('job');
    });

    it.each([
      ['the job has a question card open', (m: ReturnType<typeof setup>['main']) => m.listUserActionRequestsForInstance.mockImplementation(async (id: string) => ({ success: true, data: id === 'job' ? [{ id: 'card' }] : [] }))],
      ['a helper has a question card open', (m: ReturnType<typeof setup>['main']) => m.listUserActionRequestsForInstance.mockImplementation(async (id: string) => ({ success: true, data: id === 'helper' ? [{ id: 'card' }] : [] }))],
      ['a helper waits on a browser approval', (m: ReturnType<typeof setup>['main']) => m.listApprovalRequests.mockImplementation(async (payload: { instanceId?: string }) => ({ success: true, data: { data: payload.instanceId === 'helper' ? [{ id: 'approval' }] : [] } }))],
      ['the question cards could not be read', (m: ReturnType<typeof setup>['main']) => m.listUserActionRequestsForInstance.mockResolvedValue({ success: false, data: [] })],
      ['the browser approvals could not be read', (m: ReturnType<typeof setup>['main']) => m.listApprovalRequests.mockResolvedValue({ success: false, data: { data: [] } })],
    ])('keeps the session when %s', async (_label, arrange) => {
      const harness = setup([session(), { id: 'helper', status: 'terminated', parentId: 'job', outputBuffer: [] } as unknown as Instance]);
      arrange(harness.main);
      await harness.finish();
      expect(harness.store.terminateInstance).not.toHaveBeenCalled();
    });
  });

  it('keeps a session James opens while the main process is being asked', async () => {
    const { main, selectedInstanceId, store, finish } = setup();
    let answer: (value: { success: boolean; data: unknown[] }) => void = () => undefined;
    main.listUserActionRequestsForInstance.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    await finish();
    selectedInstanceId.set('job');
    answer({ success: true, data: [] });
    await tick();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it.each([
    ['paused at its usage limit', { kind: 'quota-park', provider: 'claude', resumeAt: 10_000 }],
    ['backing off before a retry', { kind: 'backoff', attempt: 1, retryAt: 10_000 }],
  ])('keeps the job open while a helper is %s', async (_label, waitReason) => {
    const paused = { id: 'helper', status: 'idle', parentId: 'job', outputBuffer: [], waitReason } as unknown as Instance;
    const { store, finish } = setup([session(), paused]);
    await finish();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('forgets a session that has gone', async () => {
    const { instances, store, finish } = setup([session({ status: 'busy' })]);
    await finish();
    instances.set([]);
    await tick();
    instances.set([session()]);
    await tick();
    expect(store.terminateInstance).not.toHaveBeenCalled();
  });

  it('clears the catch-up timer of a session it has settled', async () => {
    vi.useFakeTimers();
    const { store, finish } = setup();
    await finish();
    expect(store.terminateInstance).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops listening and clears its timers when torn down', async () => {
    vi.useFakeTimers();
    const { unsubscribe, stopPhone, finish } = setup([session({ status: 'busy' })]);
    await finish();
    TestBed.resetTestingModule();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(stopPhone).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
