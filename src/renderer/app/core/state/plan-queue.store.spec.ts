import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueHealth, PlanQueueItemDto, PlanQueueRunDto, PlanQueueStateChangedEvent } from '@contracts/schemas/plan-queue';
import { PlanQueueIpcService } from '../services/ipc/plan-queue-ipc.service';
import { PlanQueueStore } from './plan-queue.store';

function makeRun(overrides: Partial<PlanQueueRunDto> = {}): PlanQueueRunDto {
  return {
    id: 'run-1',
    parentInstanceId: 'inst-1',
    kind: 'plans',
    workspaceCwd: '/repo',
    status: 'running',
    config: {
      workerSlots: 3,
      verificationSlots: 2,
      maxRounds: 3,
      maxLoadAverage: 30,
      postMergeGate: [],
      verifierGates: [],
      relaxSettings: false,
    },
    workerProvider: 'claude',
    relaxedSettings: [],
    startedAt: 1,
    endedAt: null,
    items: [],
    ...overrides,
  };
}

function makeItem(overrides: Partial<PlanQueueRunDto['items'][number]> = {}): PlanQueueRunDto['items'][number] {
  return {
    id: 'item-1',
    runId: 'run-1',
    sourceRef: 'docs/plans/foo_plan.md',
    state: 'working',
    round: 1,
    erroredRounds: 0,
    branchName: null,
    worktreePath: null,
    baseCommit: null,
    checkpointCommit: null,
    landedCommit: null,
    workerInstanceId: null,
    verifierInstanceId: null,
    question: null,
    answer: null,
    parkReason: null,
    detail: null,
    verdict: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('PlanQueueStore', () => {
  let stateChangedCallback: ((event: PlanQueueStateChangedEvent) => void) | null = null;
  const ipc = {
    list: vi.fn(),
    get: vi.fn(),
    alerts: vi.fn(),
    diffstat: vi.fn(),
    start: vi.fn(),
    answer: vi.fn(),
    control: vi.fn(),
    onStateChanged: vi.fn((cb: (event: PlanQueueStateChangedEvent) => void) => {
      stateChangedCallback = cb;
      return () => undefined;
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    stateChangedCallback = null;
    ipc.list.mockResolvedValue({ success: true, data: { runs: [makeRun()], alerts: [], health: null } });
    TestBed.configureTestingModule({
      providers: [PlanQueueStore, { provide: PlanQueueIpcService, useValue: ipc }],
    });
  });

  it('loads once for views that only keep the list current, and not again after any load', async () => {
    const store = TestBed.inject(PlanQueueStore);
    store.ensureLoaded();
    store.ensureLoaded();
    await vi.waitFor(() => expect(store.allRuns()).toHaveLength(1));
    expect(ipc.list).toHaveBeenCalledTimes(1);
    expect(ipc.onStateChanged).toHaveBeenCalledTimes(1);
    await store.load();
    store.ensureLoaded();
    expect(ipc.list).toHaveBeenCalledTimes(2);
  });

  it('tries again on the next ensureLoaded after a failed load', async () => {
    ipc.list.mockResolvedValueOnce({ success: false, error: { message: 'Not ready' } });
    const store = TestBed.inject(PlanQueueStore);
    store.ensureLoaded();
    await vi.waitFor(() => expect(store.lastError()).toBe('Not ready'));
    store.ensureLoaded();
    await vi.waitFor(() => expect(store.allRuns()).toHaveLength(1));
    expect(ipc.list).toHaveBeenCalledTimes(2);
  });

  it('loads runs and alerts', async () => {
    const store = TestBed.inject(PlanQueueStore);
    await store.load();
    expect(store.allRuns()).toHaveLength(1);
    expect(store.isLoading()).toBe(false);
    expect(store.lastError()).toBeNull();
  });

  it('keeps the queue health that came with the list, and replaces it on the next load', async () => {
    const health = { windowDays: 14 } as unknown as PlanQueueHealth;
    ipc.list.mockResolvedValueOnce({ success: true, data: { runs: [makeRun()], alerts: [], health } });
    const store = TestBed.inject(PlanQueueStore);
    expect(store.queueHealth()).toBeNull();
    await store.load();
    expect(store.queueHealth()).toBe(health);
    await store.load();
    expect(store.queueHealth()).toBeNull();
  });

  it('keeps active and parked-work runs returned beyond the requested recent-history limit', async () => {
    const history = Array.from({ length: 50 }, (_, index) => makeRun({ id: `finished-${index}`, status: 'completed', startedAt: 100 + index }));
    const active = [makeRun({ id: 'old-paused', status: 'paused', startedAt: 2 }), makeRun({ id: 'old-running', startedAt: 1 })];
    const parked = [
      makeRun({ id: 'old-completed', status: 'completed', items: [makeItem({ state: 'parked', branchName: 'queue/saved' })] }),
      makeRun({ id: 'old-cancelled', status: 'cancelled', items: [makeItem({ state: 'parked', branchName: null, parkReason: 'triage-failed' })] }),
    ];
    ipc.list.mockResolvedValue({ success: true, data: { runs: [...history, ...active, ...parked], alerts: [], health: null } });
    const store = TestBed.inject(PlanQueueStore);
    await store.load(50);
    expect(ipc.list).toHaveBeenCalledWith(50);
    expect(store.allRuns()).toHaveLength(54);
    expect(store.allRuns().filter(run => run.items.some(item => item.state === 'parked'))).toEqual(parked);
    expect(store.allRuns().filter(run => run.status === 'running' || run.status === 'paused')).toEqual(active);
    ipc.control.mockResolvedValue({ success: true, data: null });
    await store.control({ action: 'pause-all' });
    await store.control({ action: 'resume-all' });
    expect(ipc.control).toHaveBeenCalledWith({ action: 'pause-all' });
    expect(ipc.control).toHaveBeenCalledWith({ action: 'resume-all' });
  });

  it('surfaces an error when the list call fails', async () => {
    ipc.list.mockResolvedValue({ success: false, error: { message: 'boom' } });
    const store = TestBed.inject(PlanQueueStore);
    await store.load();
    expect(store.lastError()).toBe('boom');
    expect(store.allRuns()).toHaveLength(0);
  });

  it('replaces the matching run in place on a state-changed push', async () => {
    const store = TestBed.inject(PlanQueueStore);
    store.ensureWired();
    await store.load();

    stateChangedCallback?.({
      runId: 'run-1',
      run: makeRun({ status: 'paused' }),
    });

    expect(store.allRuns()).toHaveLength(1);
    expect(store.allRuns()[0].status).toBe('paused');
  });

  it('prepends an unknown run id from a state-changed push', async () => {
    const store = TestBed.inject(PlanQueueStore);
    store.ensureWired();
    await store.load();

    stateChangedCallback?.({ runId: 'run-2', run: makeRun({ id: 'run-2' }) });

    expect(store.allRuns().map((r) => r.id)).toEqual(['run-2', 'run-1']);
  });

  it('reloads the list when a state-changed push carries a null run', async () => {
    const store = TestBed.inject(PlanQueueStore);
    store.ensureWired();
    await store.load();
    ipc.list.mockResolvedValue({ success: true, data: { runs: [makeRun({ id: 'run-3' })], alerts: [], health: null } });

    stateChangedCallback?.({ runId: 'run-1', run: null });
    await vi.waitFor(() => expect(store.allRuns().map((r) => r.id)).toEqual(['run-3']));
  });

  it('wires the state-changed listener only once', () => {
    const store = TestBed.inject(PlanQueueStore);
    store.ensureWired();
    store.ensureWired();
    expect(ipc.onStateChanged).toHaveBeenCalledTimes(1);
  });

  it('exposes items awaiting a triage answer across every run', async () => {
    ipc.list.mockResolvedValue({
      success: true,
      data: {
        runs: [
          makeRun({
            items: [
              makeItem({ id: 'item-needs', state: 'needs-answer', question: { question: 'Which?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } }),
              makeItem({ id: 'item-working', state: 'working' }),
              makeItem({ id: 'item-worker-asks', state: 'fixing', question: { question: 'Continue?', options: [{ id: 'continue', label: 'Carry on' }, { id: 'park', label: 'Park' }] } }),
              makeItem({ id: 'item-done', state: 'landed', question: { question: 'Stale', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } }),
            ],
          }),
        ],
        alerts: [],
        health: null,
      },
    });
    const store = TestBed.inject(PlanQueueStore);
    await store.load();

    // A readiness question and a waiting worker's question both need James; a terminal item never does.
    expect(store.needsAnswerItems().map((i) => i.id)).toEqual(['item-needs', 'item-worker-asks']);
  });

  it('groups open questions by run and leaves out runs with none', async () => {
    const question = { question: 'Which?', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] };
    ipc.list.mockResolvedValue({
      success: true,
      data: {
        runs: [
          makeRun({ id: 'run-a', kind: 'plans', workspaceCwd: '/repo-a', items: [
            makeItem({ id: 'a-1', runId: 'run-a', state: 'needs-answer', question }),
            makeItem({ id: 'a-2', runId: 'run-a', state: 'queued' }),
          ] }),
          makeRun({ id: 'run-quiet', items: [makeItem({ id: 'q-1', runId: 'run-quiet', state: 'landed' })] }),
          makeRun({ id: 'run-b', kind: 'livetests', workspaceCwd: '/repo-b', items: [
            makeItem({ id: 'b-1', runId: 'run-b', state: 'needs-answer', question }),
          ] }),
        ],
        alerts: [],
        health: null,
      },
    });
    const store = TestBed.inject(PlanQueueStore);
    await store.load();

    expect(store.questionGroups().map((group) => ({ ...group, items: group.items.map((i) => i.id) }))).toEqual([
      { runId: 'run-a', kind: 'plans', workspaceCwd: '/repo-a', items: ['a-1'] },
      { runId: 'run-b', kind: 'livetests', workspaceCwd: '/repo-b', items: ['b-1'] },
    ]);
  });

  it('keeps branchless readiness failures visible and excludes explicitly discarded work', async () => {
    ipc.list.mockResolvedValue({
      success: true,
      data: {
        runs: [
          makeRun({
            items: [
              makeItem({ id: 'item-parked', state: 'parked', parkReason: 'round-limit', branchName: 'queue/a-1' }),
              makeItem({ id: 'item-discarded', state: 'parked', parkReason: 'round-limit', branchName: null, discardedAt: 1 }),
              makeItem({ id: 'branchless', state: 'parked', parkReason: 'triage-failed' }),
              makeItem({ id: 'item-landed', state: 'landed' }),
            ],
          }),
        ],
        alerts: [],
        health: null,
      },
    });
    const store = TestBed.inject(PlanQueueStore);
    await store.load();

    expect(store.parkedItems().map((i) => i.id)).toEqual(['item-parked', 'branchless']);
  });

  it('collects real need-James entries from livetest runs only, and counts policy-gated ones', async () => {
    ipc.list.mockResolvedValue({
      success: true,
      data: {
        runs: [
          makeRun({
            id: 'run-livetest',
            kind: 'livetests',
            items: [
              makeItem({
                id: 'item-lt',
                runId: 'run-livetest',
                verdict: {
                  verdict: 'PASS',
                  findings: [],
                  gatesRun: [],
                  documentComplete: false,
                  needJames: [
                    { check: 'Manual UI check', classification: 'real', reason: 'Needs a rebuilt app' },
                    { check: 'Old check', classification: 'stale', reason: 'Superseded' },
                    { check: 'Restricted check', classification: 'policy-gated', reason: 'Needs approval' },
                  ],
                },
              }),
            ],
          }),
          makeRun({
            id: 'run-plans',
            kind: 'plans',
            items: [
              makeItem({
                id: 'item-plan',
                runId: 'run-plans',
                verdict: {
                  verdict: 'PASS',
                  findings: [],
                  gatesRun: [],
                  documentComplete: true,
                  needJames: [{ check: 'Should never surface', classification: 'real', reason: 'n/a' }],
                },
              }),
            ],
          }),
        ],
        alerts: [],
        health: null,
      },
    });
    const store = TestBed.inject(PlanQueueStore);
    await store.load();

    expect(store.needJamesReal()).toEqual([
      {
        runId: 'run-livetest',
        itemId: 'item-lt',
        sourceRef: 'docs/plans/foo_plan.md',
        check: 'Manual UI check',
        reason: 'Needs a rebuilt app',
      },
    ]);
    expect(store.policyGatedCount()).toBe(1);
  });

  it('upserts the started run and returns the response', async () => {
    ipc.start.mockResolvedValue({ success: true, data: { run: makeRun({ id: 'run-new' }), excluded: [] } });
    const store = TestBed.inject(PlanQueueStore);
    await store.load();

    const res = await store.startRun({ parentInstanceId: 'inst-1', kind: 'plans', workspaceCwd: '/repo' });

    expect(res.success).toBe(true);
    expect(store.allRuns().map((r) => r.id)).toContain('run-new');
  });

  it('surfaces an error when starting a run fails', async () => {
    ipc.start.mockResolvedValue({ success: false, error: { message: 'no worker slots' } });
    const store = TestBed.inject(PlanQueueStore);

    await store.startRun({ parentInstanceId: 'inst-1', kind: 'plans', workspaceCwd: '/repo' });

    expect(store.lastError()).toBe('no worker slots');
    expect(store.lastErrorNeedsCheckerSetting()).toBe(false);
  });

  it('marks a run refused for want of a checker, and forgets it once another error replaces it (LT-1231)', async () => {
    ipc.start.mockResolvedValue({ success: false, error: { message: 'None of the chosen checkers can check this run.', code: 'PLAN_QUEUE_CHECKER_REFUSED' } });
    const store = TestBed.inject(PlanQueueStore);

    await store.startRun({ parentInstanceId: 'inst-1', kind: 'plans', workspaceCwd: '/repo' });
    expect(store.lastErrorNeedsCheckerSetting()).toBe(true);

    ipc.answer.mockResolvedValue({ success: false, error: { message: 'unknown item' } });
    await store.answer('item-1', { optionId: 'opt-1' });
    expect(store.lastError()).toBe('unknown item');
    expect(store.lastErrorNeedsCheckerSetting()).toBe(false);
  });

  it('surfaces an error when answering fails', async () => {
    ipc.answer.mockResolvedValue({ success: false, error: { message: 'unknown item' } });
    const store = TestBed.inject(PlanQueueStore);

    await store.answer('item-1', { optionId: 'a' });

    expect(ipc.answer).toHaveBeenCalledWith('item-1', { optionId: 'a' });
    expect(store.lastError()).toBe('unknown item');
  });

  it('sends control actions through the ipc service', async () => {
    ipc.control.mockResolvedValue({ success: true, data: null });
    const store = TestBed.inject(PlanQueueStore);

    await store.control({ action: 'cancel', runId: 'run-1' });

    expect(ipc.control).toHaveBeenCalledWith({ action: 'cancel', runId: 'run-1' });
  });

  it('returns control refusals to the inline editor and clears the error after a successful retry', async () => {
    const refusal = { success: false, error: { message: 'Provider is unavailable' } };
    ipc.control.mockResolvedValueOnce(refusal).mockResolvedValueOnce({ success: true, data: null });
    const store = TestBed.inject(PlanQueueStore);
    const payload = { action: 'set-routing' as const, runId: 'run-1', routing: { workers: [{ provider: 'codex' }], verifiers: [] } };
    expect(await store.control(payload)).toEqual(refusal);
    expect(store.lastError()).toBe('Provider is unavailable');
    expect((await store.control(payload)).success).toBe(true);
    expect(store.lastError()).toBeNull();
  });

  it('returns the diffstat text on success', async () => {
    ipc.diffstat.mockResolvedValue({ success: true, data: { diffstat: '3 files changed' } });
    const store = TestBed.inject(PlanQueueStore);

    const result = await store.diffstat('item-1');

    expect(result).toBe('3 files changed');
  });

  describe('trying all merges again', () => {
    const parked = (id: string) => ({ id, runId: 'run-1', sourceRef: `${id}.md`, state: 'parked', updatedAt: 1 }) as PlanQueueItemDto;
    const push = (items: PlanQueueItemDto[], status: PlanQueueRunDto['status'] = 'completed') =>
      stateChangedCallback?.({ runId: 'run-1', run: makeRun({ id: 'run-1', items, status }) });
    async function started(ids: string[]) {
      const store = TestBed.inject(PlanQueueStore);
      store.ensureWired();
      await store.load();
      push(ids.map(parked));
      ipc.control.mockResolvedValue({ success: true });
      const finished = store.retryLandings(ids);
      await Promise.resolve(); await Promise.resolve();
      return { store, finished };
    }

    it('waits for each merge to finish before sending the next', async () => {
      const { store, finished } = await started(['a', 'b']);
      expect(ipc.control).toHaveBeenCalledTimes(1);
      expect(store.retryProgress()).toEqual({ done: 0, total: 2, stopping: false });
      push([{ ...parked('a'), state: 'landing', updatedAt: 2 }, parked('b')]);
      await Promise.resolve();
      expect(ipc.control).toHaveBeenCalledTimes(1);
      push([{ ...parked('a'), state: 'landed', updatedAt: 3 }, parked('b')]);
      await new Promise(resolve => setTimeout(resolve));
      expect(ipc.control.mock.calls.map(([payload]) => payload)).toEqual(['a', 'b'].map(itemId => ({ action: 'retry-landing', itemId })));
      push([{ ...parked('a'), state: 'landed', updatedAt: 3 }, { ...parked('b'), state: 'landed', updatedAt: 3 }]);
      await finished;
      expect(store.retryProgress()).toBeNull();
      expect(store.lastError()).toBeNull();
    });

    it('moves on when a job starts waiting for uncommitted edits, which can take a day', async () => {
      const { finished } = await started(['a', 'b']);
      push([{ ...parked('a'), state: 'landing', updatedAt: 2, stage: { name: 'waiting-for-edits', startedAt: 2 } }, parked('b')]);
      await new Promise(resolve => setTimeout(resolve));
      expect(ipc.control.mock.calls.map(([payload]) => payload)).toEqual(['a', 'b'].map(itemId => ({ action: 'retry-landing', itemId })));
      push([{ ...parked('a'), state: 'landing', updatedAt: 2, stage: { name: 'waiting-for-edits', startedAt: 2 } }, { ...parked('b'), state: 'landed', updatedAt: 3 }]);
      await finished;
    });

    it('says how many merged when one is blocked again', async () => {
      const { store, finished } = await started(['a']);
      push([{ ...parked('a'), updatedAt: 2 }]);
      await finished;
      expect(store.lastError()).toBe('Merged 0 of 1. The rest have not merged; check Set aside and Runs.');
    });

    it('holds the next job while one is back with a worker', async () => {
      const { finished } = await started(['a', 'b']);
      push([{ ...parked('a'), state: 'fixing', updatedAt: 2 }, parked('b')]);
      await new Promise(resolve => setTimeout(resolve));
      expect(ipc.control).toHaveBeenCalledTimes(1);
      push([{ ...parked('a'), updatedAt: 3 }, parked('b')]);
      await new Promise(resolve => setTimeout(resolve));
      expect(ipc.control).toHaveBeenCalledTimes(2);
      push([{ ...parked('a'), updatedAt: 3 }, { ...parked('b'), updatedAt: 3 }]);
      await finished;
    });

    it('lets a merge under way finish after Stop, counts it, and sends no more', async () => {
      const { store, finished } = await started(['a', 'b']);
      push([{ ...parked('a'), state: 'landing', updatedAt: 2 }, parked('b')]);
      store.stopRetrying();
      await Promise.resolve();
      expect(store.retryProgress()).toEqual({ done: 0, total: 2, stopping: true });
      push([{ ...parked('a'), state: 'landed', updatedAt: 3 }, parked('b')]);
      await finished;
      expect(ipc.control).toHaveBeenCalledTimes(1);
      expect(store.lastError()).toBe('Stopped after merging 1 of 2.');
    });

    it('lets a second Stop end the wait on a merge that never reports back', async () => {
      const { store, finished } = await started(['a', 'b']);
      push([{ ...parked('a'), state: 'landing', updatedAt: 2 }, parked('b')]);
      store.stopRetrying();
      store.stopRetrying();
      await finished;
      expect(store.retryProgress()).toBeNull();
      expect(ipc.control).toHaveBeenCalledTimes(1);
    });

    it('keeps waiting if a job drops out of the loaded list', async () => {
      const { store, finished } = await started(['a']);
      push([{ ...parked('a'), state: 'landing', updatedAt: 2 }]);
      stateChangedCallback?.({ runId: 'run-1', run: makeRun({ id: 'run-1', items: [] }) });
      await new Promise(resolve => setTimeout(resolve));
      expect(store.retryProgress()).not.toBeNull();
      store.stopRetrying();
      await finished;
    });

    it('skips a job whose document got a new attempt after the preview', async () => {
      const { finished } = await started(['a', 'b']);
      const rival = { ...parked('rival'), sourceRef: 'b.md', state: 'working' } as PlanQueueItemDto;
      push([{ ...parked('a'), state: 'landed', updatedAt: 2 }, parked('b'), rival], 'running');
      await finished;
      expect(ipc.control).toHaveBeenCalledTimes(1);
    });

    it('does not wait on a worker once stopped', async () => {
      const { store, finished } = await started(['a', 'b']);
      push([{ ...parked('a'), state: 'fixing', updatedAt: 2 }, parked('b')]);
      store.stopRetrying();
      await finished;
      expect(ipc.control).toHaveBeenCalledTimes(1);
      expect(store.retryProgress()).toBeNull();
    });

    it.each(['awaiting-slot', 'queued'] as const)('moves past a paused run, sending nothing more to it, when a job sits in %s', async (state) => {
      const { finished } = await started(['a', 'b']);
      push([{ ...parked('a'), state, updatedAt: 2 }, parked('b')], 'paused');
      await finished;
      expect(ipc.control).toHaveBeenCalledTimes(1);
    });

    it('carries on through a worker fix, its check and its merge before the next job', async () => {
      const { store, finished } = await started(['a', 'b']);
      for (const state of ['fixing', 'awaiting-slot', 'verifying', 'landing'] as const) {
        push([{ ...parked('a'), state, updatedAt: 2 }, parked('b')]);
        await new Promise(resolve => setTimeout(resolve));
        expect(ipc.control).toHaveBeenCalledTimes(1);
      }
      push([{ ...parked('a'), state: 'landed', updatedAt: 3 }, parked('b')]);
      await new Promise(resolve => setTimeout(resolve));
      expect(ipc.control).toHaveBeenCalledTimes(2);
      push([{ ...parked('a'), state: 'landed', updatedAt: 3 }, { ...parked('b'), state: 'landed', updatedAt: 3 }]);
      await finished;
      expect(store.lastError()).toBeNull();
    });

    it('skips a job discarded while the batch ran', async () => {
      const { finished } = await started(['a', 'b']);
      push([{ ...parked('a'), state: 'landed', updatedAt: 2 }, { ...parked('b'), discardedAt: 5 } as PlanQueueItemDto]);
      await finished;
      expect(ipc.control).toHaveBeenCalledTimes(1);
    });

    it('skips a job that was started by hand while the batch ran', async () => {
      const { finished } = await started(['a', 'b']);
      push([{ ...parked('a'), state: 'landed', updatedAt: 2 }, { ...parked('b'), state: 'landing', updatedAt: 2 }]);
      await finished;
      expect(ipc.control).toHaveBeenCalledTimes(1);
    });

    it('carries on past a refused job and reports why', async () => {
      const store = TestBed.inject(PlanQueueStore);
      ipc.control.mockResolvedValue({ success: false, error: { message: 'already merged' } });
      await store.retryLandings(['a', 'b']);
      expect(ipc.control).toHaveBeenCalledTimes(2);
      expect(store.lastError()).toContain('already merged');
    });
  });

  it('keeps a failed job visible when later jobs in a bulk Resume succeed', async () => {
    ipc.control.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false, error: { message: 'already merged' } })
      .mockRejectedValueOnce(new Error('channel closed')).mockResolvedValueOnce({ success: true });
    const store = TestBed.inject(PlanQueueStore);

    await store.resumeItems(['a', 'b', 'c', 'd']);

    expect(ipc.control.mock.calls.map(([payload]) => payload)).toEqual(['a', 'b', 'c', 'd'].map(itemId => ({ action: 'resume-item', itemId })));
    expect(store.lastError()).toBe('2 of 4 could not be resumed. already merged');
  });

  it('clears the error when every job in a bulk Resume succeeds', async () => {
    ipc.control.mockResolvedValue({ success: true });
    const store = TestBed.inject(PlanQueueStore);

    await store.resumeItems(['a']);

    expect(store.lastError()).toBeNull();
  });

  it('reports a diffstat call that throws instead of leaving its caller waiting', async () => {
    ipc.diffstat.mockRejectedValue(new Error('channel closed'));
    const store = TestBed.inject(PlanQueueStore);

    await expect(store.diffstat('item-1')).resolves.toBe('');
    expect(store.lastError()).toBe('channel closed');
  });

  it('returns an empty string and records an error when the diffstat call fails', async () => {
    ipc.diffstat.mockResolvedValue({ success: false, error: { message: 'no such item' } });
    const store = TestBed.inject(PlanQueueStore);

    const result = await store.diffstat('item-1');

    expect(result).toBe('');
    expect(store.lastError()).toBe('no such item');
  });

  it('refreshes reconciler alerts', async () => {
    ipc.alerts.mockResolvedValue({ success: true, data: { alerts: [{ kind: 'unowned-worktree', path: '/tmp/x' }] } });
    const store = TestBed.inject(PlanQueueStore);

    await store.refreshAlerts();

    expect(store.reconcilerAlerts()).toHaveLength(1);
  });

  it('lists a held ticket\'s question in any state until the work is over, and not a finished job\'s', async () => {
    const asked = { question: 'ORC-12 changed in Linear. Answer on the Plan Queue page.', options: [{ id: 'stop', label: 'Stop work on this ticket' }, { id: 'leave-waiting', label: 'Leave it waiting' }], jamesOnly: true };
    ipc.list.mockResolvedValue({
      success: true,
      data: {
        runs: [makeRun({ kind: 'tickets', items: [
          makeItem({ id: 'held-queued', state: 'queued', question: asked }),
          makeItem({ id: 'held-awaiting', state: 'awaiting-slot', question: asked, heldAt: 5 }),
          makeItem({ id: 'held-working', state: 'working', question: asked }),
          makeItem({ id: 'skipped', state: 'skipped', question: asked }),
          makeItem({ id: 'landed', state: 'landed', question: asked }),
        ] })],
        alerts: [], health: null,
      },
    });
    const store = TestBed.inject(PlanQueueStore);
    await store.load();

    expect(store.needsAnswerItems().map((i) => i.id)).toEqual(['held-queued', 'held-awaiting', 'held-working']);
  });
});
