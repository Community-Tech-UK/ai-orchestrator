import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PlanQueueWorkerSessions } from './plan-queue-worker-sessions';
import { newPlanQueueItem } from './plan-queue-state';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

function setup(kind: 'plans' | 'livetests', itemPatch: Partial<PlanQueueItem> = {}) {
  let item = newPlanQueueItem('item-aaaa1111', 'run', '/repo/docs/a_livetest.md', 1, itemPatch);
  const host = {
    getItem: () => item,
    save: vi.fn((next: PlanQueueItem) => (item = next)),
    livetestPortsInUse: vi.fn(() => [] as number[]),
    store: { jamesAnswers: { forItem: () => [] } },
  } as unknown as PlanQueueFlowHost;
  const sessions = new PlanQueueWorkerSessions({ host, lock: vi.fn(), stop: vi.fn(), spawn: vi.fn(), failed: vi.fn() });
  // No base branch, so no direct-change list: that has its own specs (plan-queue-direct-changes*.spec.ts).
  return { sessions, host, run: { id: 'run', kind, config: { baseBranch: null } } as unknown as PlanQueueRun, current: () => item };
}

describe('PlanQueueWorkerSessions.withLivetestPort', () => {
  it('records a free port on a livetest item before its worker is prompted', async () => {
    const { sessions, run, host, current } = setup('livetests');
    const result = await sessions.withLivetestPort(current(), run);
    expect(result.livetestPort).toBeGreaterThanOrEqual(9500);
    expect(host.save).toHaveBeenCalledOnce();
    expect(current().livetestPort).toBe(result.livetestPort);
  });

  it('leaves a plan item alone', async () => {
    const { sessions, run, host, current } = setup('plans');
    expect(await sessions.withLivetestPort(current(), run)).toBe(current());
    expect(host.save).not.toHaveBeenCalled();
  });

  it('after a restart, records a port for an item that never got one but keeps one it already has', async () => {
    const fresh = setup('livetests');
    expect((await fresh.sessions.withLivetestPort(fresh.current(), fresh.run, true)).livetestPort).toBeGreaterThanOrEqual(9500);

    // The dead worker's dev app may still hold the recorded port, so it is not checked or replaced.
    const recorded = setup('livetests', { livetestPort: 9123 });
    const result = await recorded.sessions.withLivetestPort(recorded.current(), recorded.run, true);
    expect(result.livetestPort).toBe(9123);
    expect(recorded.host.save).not.toHaveBeenCalled();
  });

  it('on a normal start, replaces a recorded port that something else now holds', async () => {
    const { sessions, run, host, current } = setup('livetests', { livetestPort: 9123 });
    (host.livetestPortsInUse as ReturnType<typeof vi.fn>).mockReturnValue([9123]);
    const result = await sessions.withLivetestPort(current(), run);
    expect(result.livetestPort).not.toBe(9123);
  });
});

describe('PlanQueueWorkerSessions.firstPrompt', () => {
  it('reads a plan\'s Status and open work for its worker, and none for a livetest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'prompt-context-'));
    try {
      const file = join(dir, 'a_plan.md');
      writeFileSync(file, '# A\n\n## Status\nNext: Step 2\n\n## Open\n- [ ] Open item\n');
      const plans = setup('plans', { sourceRef: file });
      const prompt = await plans.sessions.firstPrompt(plans.run, plans.current());
      expect(prompt).toContain('<plan_status>\nNext: Step 2\n</plan_status>');
      expect(prompt).toContain('<plan_acceptance>\n- [ ] Open item\n</plan_acceptance>');
      const livetests = setup('livetests');
      expect(await livetests.sessions.firstPrompt({ ...livetests.run, workspaceCwd: '/repo' }, livetests.current())).not.toContain('<plan_status>');
      expect(plans.sessions.continueContext(plans.run, plans.current())).not.toHaveProperty('brief');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('PlanQueueWorkerSessions nightly result line', () => {
  const FILE_TEXT = '- [x] one\n- [ ] two\n  > Needs you (2026-12-09): a device\n';

  function nightly(windowEndsAt: number | undefined) {
    const dir = mkdtempSync(join(tmpdir(), 'nightly-events-'));
    const file = join(dir, 'a_livetest.md');
    writeFileSync(file, FILE_TEXT);
    const events: { itemId: string; reason: string | null; detailHead: string | null; fromState: string; toState: string; tokens: number }[] = [];
    const base = setup('livetests', { sourceRef: file });
    (base.host as unknown as { store: unknown }).store = {
      history: {
        recordEvent: (event: (typeof events)[number]) => { events.unshift(event); },
        listEvents: (itemId: string) => events.filter(event => event.itemId === itemId),
      },
      listItems: () => [],
      jamesAnswers: { forItem: () => [] },
    };
    const run = { ...base.run, workspaceCwd: '/repo', config: { baseBranch: null, ...(windowEndsAt === undefined ? {} : { scheduledWindow: { endsAt: windowEndsAt } }) } } as unknown as PlanQueueRun;
    return { ...base, run, file, events, dir };
  }

  it('records the root file\'s counts when a nightly job\'s worker first starts, once', async () => {
    const { sessions, run, current, events, dir } = nightly(Date.now() + 1000);
    try {
      await sessions.firstPrompt(run, current());
      await sessions.firstPrompt(run, current());
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ reason: 'nightly-file-start', tokens: 0, detailHead: JSON.stringify({ passed: 1, failed: 0, needsYou: 1 }) });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('records none for an ordinary live-check job', async () => {
    const { sessions, run, current, events, dir } = nightly(undefined);
    try {
      await sessions.firstPrompt(run, current());
      await sessions.recordNightlyResult(run, current());
      expect(events).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('puts the end time in the worker\'s prompt only for a nightly job', async () => {
    const endsAt = new Date(2026, 11, 9, 1, 30).getTime();
    const night = nightly(endsAt);
    const ordinary = nightly(undefined);
    try {
      expect(await night.sessions.firstPrompt(night.run, night.current())).toContain('ends this job at 01:30');
      expect(await ordinary.sessions.firstPrompt(ordinary.run, ordinary.current())).not.toContain('ends this job at');
    } finally { rmSync(night.dir, { recursive: true, force: true }); rmSync(ordinary.dir, { recursive: true, force: true }); }
  });

  it('records what the file gained from the start counts, and nothing for a job with no start row', async () => {
    const { sessions, run, current, events, file, dir } = nightly(Date.now() + 1000);
    try {
      await sessions.recordNightlyResult(run, current());
      expect(events).toEqual([]);
      await sessions.firstPrompt(run, current());
      writeFileSync(file, '- [x] one\n- [x] two\n- [x] three\n> Failed (2026-12-09): LT-5\n- [ ] four\n  > Needs you (2026-12-09): a device\n');
      await sessions.recordNightlyResult(run, current());
      expect(events[0]).toMatchObject({ reason: 'nightly-file-result', tokens: 0, detailHead: 'passed 2; failed 1; needs you 0' });
      writeFileSync(file, '- [x] one\n- [x] two\n- [x] three\n- [x] four\n');
      await sessions.recordNightlyResult(run, current());
      expect(events.filter(event => event.reason === 'nightly-file-result')).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('PlanQueueWorkerSessions.watch', () => {
  function watching(shuttingDown: boolean, resumed = false) {
    const item = newPlanQueueItem('item-aaaa1111', 'run', '/repo/docs/a_plan.md', 1, { state: 'working', workerInstanceId: 'worker' });
    const transition = vi.fn();
    const host = {
      getItem: () => item, save: vi.fn(), transition,
      tracker: { track: vi.fn(), isShuttingDown: () => shuttingDown },
    } as unknown as PlanQueueFlowHost;
    const deps = { host, lock: vi.fn(async () => undefined), stop: vi.fn(), spawn: vi.fn(), failed: vi.fn(async () => undefined) };
    const sessions = new PlanQueueWorkerSessions(deps);
    const instance = { id: 'worker', queueResumed: resumed, readyPromise: Promise.reject(new Error('Codex app-server runtime closed')) };
    sessions.watch(instance as never, item, 'prompt', 'prompt');
    return { deps, transition, settled: () => new Promise<void>(resolve => setImmediate(resolve)) };
  }

  it('leaves the job working when the app is shutting down and the worker\'s start-up then fails (LT-1286)', async () => {
    const { deps, transition, settled } = watching(true);
    await settled();
    expect(deps.failed).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
  });

  it('does not start a fresh worker for a resumed one whose start-up fails during shutdown either', async () => {
    const { deps, settled } = watching(true, true);
    await settled();
    expect(deps.lock).not.toHaveBeenCalled();
    expect(deps.spawn).not.toHaveBeenCalled();
  });

  it('still reports a worker that fails to start when the app is not shutting down', async () => {
    const { deps, settled } = watching(false);
    await settled();
    expect(deps.failed).toHaveBeenCalledWith('worker', 'worker failed to start: Codex app-server runtime closed');
  });
});
