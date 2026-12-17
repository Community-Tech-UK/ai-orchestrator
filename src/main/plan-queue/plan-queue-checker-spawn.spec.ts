import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { PlanQueueCheckerStarts, spawnQueueChecker } from './plan-queue-checker-spawn';
import { PlanQueueSpawnRoutingChanged } from './plan-queue-checker-routing';
import { InvalidQueueCheckoutError } from './plan-queue-orphan-checkout';
import { PlanQueueProviderNotAllowed } from './plan-queue-linear-providers';
import { PlanQueueSpawnRunPaused } from './plan-queue-run-hold';
import { PlanQueueSpawnOutOfUsage } from './plan-queue-spawn';
import { AccountRoutingError } from '../instance/lifecycle/account-routing-error';
import { CopilotRoutingError } from '../instance/lifecycle/copilot-route-preflight';
import { PlanQueueTicketHeld } from './plan-queue-ticket-ask';
import { PlanQueueSpawnStoppedByUser } from './plan-queue-user-close';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import type { PlanQueueRun } from './plan-queue.types';

const linear = vi.hoisted(() => ({ blocked: false }));
vi.mock('../cli/adapters/codex/codex-linear-servers', () => ({
  assertNoProjectLinearServers: () => { if (linear.blocked) throw new Error('a Linear server is named in .codex/config.toml'); },
}));
vi.mock('./plan-queue-spawn-guard', () => ({ requireOwnWorkFolder: async () => '/repo/.worktrees/queue/job' }));
vi.mock('./plan-queue-git', () => ({ snapshotTree: async () => ({}) }));

const run: PlanQueueRun = { id: 'run', parentInstanceId: 'chat', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo', status: 'running',
  config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null };

let store: PlanQueueStore;
let shuttingDown: boolean;
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

/** The checker spawn over a real health table, with every other part of the queue faked. */
function setup(createInstance: (config: unknown) => Promise<unknown>, prompt: () => Promise<string> = async () => 'review it') {
  const db = new Database(':memory:') as unknown as SqliteDriver;
  runLoopMigrations(db);
  store = new PlanQueueStore(db);
  store.upsertRun(run);
  const item = newPlanQueueItem('item', 'run', '/repo/a_plan.md', 1, { state: 'verifying' });
  store.upsertItem(item);
  const notifyParent = vi.fn();
  const host = {
    store, history: store.history, notifyParent,
    getItem: (id: string) => store.getItem(id)!, getRun: () => run, save: (saved: typeof item) => { store.upsertItem(saved); return saved; },
    liveParentId: () => 'chat', registerRole: vi.fn(),
    instances: { createInstance: vi.fn(createInstance), getInstance: () => ({ currentModel: 'm' }) },
    tracker: { track: vi.fn(), isShuttingDown: () => shuttingDown },
    transition: vi.fn(), requestPump: vi.fn(),
  };
  const deps = {
    host: host as never, snapshots: new Map(), checkedBase: () => 'main-tip', usageWaits: { holdOrMove: vi.fn() } as never, prompt,
    hold: vi.fn(async () => undefined), select: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), forgetCheck: vi.fn(), erroredRound: vi.fn(async () => undefined),
    park: vi.fn(async () => undefined), ticketHeld: vi.fn(async () => undefined), onVerifierOutcome: vi.fn(async () => undefined),
    starts: new PlanQueueCheckerStarts(() => true), lock: vi.fn(async (_id: string, action: () => Promise<void>) => action()),
  };
  const start = (provider: string) => spawnQueueChecker(deps, store.getItem('item')!, run, 'main', { provider });
  const failures = () => db.prepare('SELECT failed_starts AS n FROM plan_queue_checker_health').all<{ n: number }>().map(row => row.n);
  return { host, deps, start, failures, notifyParent };
}

beforeEach(() => { shuttingDown = false; linear.blocked = false; });

describe('a reviewer that fails to start (the checker spawn)', () => {
  it('counts a session that never became ready', async () => {
    const { start, failures, deps } = setup(async () => ({ id: 'v1', readyPromise: Promise.reject(new Error('stalled')) }));
    await start('antigravity');
    await flush();
    expect(failures()).toEqual([1]);
    expect(deps.onVerifierOutcome).toHaveBeenCalledWith('v1', { kind: 'failed', reason: 'verifier failed to start: stalled' });
  });

  it('does not count a session the queue stopped on purpose while its first turn ran, but still lets the outcome go on', async () => {
    const { start, failures, deps } = setup(async () => ({ id: 'v1', readyPromise: Promise.reject(new Error('Codex app-server runtime closed')) }));
    deps.starts = new PlanQueueCheckerStarts(() => false);
    await start('codex');
    await flush();
    expect(failures()).toEqual([]);
    expect(deps.onVerifierOutcome).toHaveBeenCalledWith('v1', { kind: 'failed', reason: 'verifier failed to start: Codex app-server runtime closed' });
  });

  it('counts a session the tracker reported failed before the queue stopped it, as a process exit does', async () => {
    // The stop (`finishVerification` runs it for a failure too) has already removed the session's role when its start rejects.
    const starts = new PlanQueueCheckerStarts(() => false);
    const { start, failures, deps } = setup(async () => {
      starts.begin('v1');
      starts.reportFailed('v1', undefined, 'instance exited with code 1');
      return { id: 'v1', readyPromise: Promise.reject(new Error('codex exited')) };
    });
    deps.starts = starts;
    await start('codex');
    await flush();
    expect(failures()).toEqual([1]);
  });

  it.each([
    ['Codex cyber policy', 'This content was flagged for possible cybersecurity risk. - [codex_error_info: cyberPolicy]'],
    ['a content filter', 'ContentFilterError: the response was blocked'],
  ])('counts a reviewer refused by %s mid-review, which the queue then stopped, as started', async (_name, reason) => {
    // Codex's start covers its first turn: the refusal is reported failed, the queue stops the session, and the start rejects.
    const starts = new PlanQueueCheckerStarts(() => false);
    const { start, failures, notifyParent, deps } = setup(async () => {
      starts.begin('v1');
      starts.reportFailed('v1', undefined, reason);
      return { id: 'v1', readyPromise: Promise.reject(new Error('The operation was aborted')) };
    });
    deps.starts = starts;
    store.checkerHealth.recordStartFailed('codex');
    await start('codex');
    await flush();
    // Counted as a start: the earlier failure no longer leads, so a second refusal cannot leave Codex out.
    expect(failures()).toEqual([]);
    await start('codex');
    await flush();
    expect(failures()).toEqual([]);
    expect(notifyParent).not.toHaveBeenCalled();
  });

  it('counts a refused review as a start, which ends a run of failures and puts a left-out reviewer back', async () => {
    const { start, host, failures } = setup(async () => { throw new Error('spawn ENOENT'); });
    await start('codex');
    await start('codex');
    expect(store.checkerHealth.isOut('codex', Date.now())).toBe(true);
    // The start rejects with the refusal itself, before the queue has stopped the session.
    host.instances.createInstance.mockResolvedValueOnce({ id: 'v3',
      readyPromise: Promise.reject(new Error('This content was flagged for possible cybersecurity risk. - [codex_error_info: cyberPolicy]')) });
    await start('codex');
    await flush();
    expect(store.checkerHealth.isOut('codex', Date.now())).toBe(false);
    expect(failures()).toEqual([]);
  });

  it('counts the session being refused outright, and still lets the error go on', async () => {
    const { start, failures, deps } = setup(async () => { throw new Error('spawn ENOENT'); });
    await start('antigravity');
    expect(failures()).toEqual([1]);
    expect(deps.erroredRound).toHaveBeenCalledWith(expect.anything(), 'Could not start the verifier: spawn ENOENT');
  });

  it('leaves the provider out at the second failure, with one notice, and puts it back at its first start', async () => {
    const { start, host, notifyParent } = setup(async () => { throw new Error('spawn ENOENT'); });
    await start('antigravity');
    expect(notifyParent).not.toHaveBeenCalled();
    await start('antigravity');
    expect(notifyParent).toHaveBeenCalledTimes(1);
    expect(store.checkerHealth.isOut('antigravity', Date.now())).toBe(true);
    host.instances.createInstance.mockResolvedValueOnce({ id: 'v2', readyPromise: Promise.resolve() });
    await start('antigravity');
    await flush();
    expect(store.checkerHealth.isOut('antigravity', Date.now())).toBe(false);
    expect(notifyParent).toHaveBeenCalledTimes(1);
  });

  it('counts a start as a session that became ready, which ends the run of failures', async () => {
    const { start, failures, host } = setup(async () => { throw new Error('spawn ENOENT'); });
    await start('antigravity');
    expect(failures()).toEqual([1]);
    host.instances.createInstance.mockResolvedValueOnce({ id: 'v2', readyPromise: Promise.resolve() });
    await start('antigravity');
    await flush();
    expect(failures()).toEqual([]);
  });

  it('counts a session returned with no ready promise as started, and puts a left-out reviewer back', async () => {
    const { start, host, notifyParent } = setup(async () => { throw new Error('spawn ENOENT'); });
    await start('antigravity');
    await start('antigravity');
    expect(store.checkerHealth.isOut('antigravity', Date.now())).toBe(true);
    host.instances.createInstance.mockResolvedValueOnce({ id: 'v2' });
    await start('antigravity');
    await flush();
    expect(store.checkerHealth.isOut('antigravity', Date.now())).toBe(false);
    expect(notifyParent).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a user close', () => new PlanQueueSpawnStoppedByUser()],
    ['a paused run', () => new PlanQueueSpawnRunPaused()],
    ['a wrong work folder', () => new InvalidQueueCheckoutError()],
    ['a held ticket', () => new PlanQueueTicketHeld('held', 'ORC-1', null)],
    ['a refused provider', () => new PlanQueueProviderNotAllowed('not allowed for this team')],
    ['a usage wait', () => new PlanQueueSpawnOutOfUsage(null, 'antigravity')],
    ['a routing change', () => new PlanQueueSpawnRoutingChanged()],
  ])('does not count %s', async (_name, makeError) => {
    const { start, failures } = setup(async () => { throw makeError(); });
    await start('antigravity');
    expect(failures()).toEqual([]);
  });

  describe('a reviewer whose account cannot start a session (LT-1277)', () => {
    const signedOut = () => new CopilotRoutingError({ ok: false, code: 'profile-unauthenticated', detail: 'Copilot account "work" is not signed in on this device.', profileId: 'work' });

    it('moves the review to the next reviewer when the session fails to start for an account reason, and counts nothing against the provider', async () => {
      const { start, failures, deps, host } = setup(async () => ({ id: 'v1', readyPromise: Promise.reject(signedOut()) }));
      await start('copilot');
      await flush();
      expect(deps.lock).toHaveBeenCalledWith('item', expect.any(Function));
      expect(deps.stop).toHaveBeenCalledWith('v1');
      expect(host.transition).toHaveBeenCalledWith(expect.anything(), 'awaiting-slot', expect.objectContaining({ verifierInstanceId: null,
        usageMove: expect.objectContaining({ avoidCheckers: ['copilot'] }), detail: expect.stringContaining('(Copilot account "work" is not signed in on this device). Another') }));
      expect(host.requestPump).toHaveBeenCalled();
      expect(deps.onVerifierOutcome).not.toHaveBeenCalled();
      expect(failures()).toEqual([]);
    });

    it('does the same when the session is refused outright, for a Claude or Codex account too', async () => {
      const { start, failures, deps, host } = setup(async () => { throw new AccountRoutingError({ ok: false, code: 'profile-unauthenticated', detail: 'No enabled Codex account is signed in.' }); });
      await start('codex');
      // No session exists, so the check's own lock already covers the move.
      expect(deps.lock).not.toHaveBeenCalled();
      expect(host.transition).toHaveBeenCalledWith(expect.anything(), 'awaiting-slot', expect.objectContaining({
        usageMove: expect.objectContaining({ avoidCheckers: ['codex'] }) }));
      expect(deps.erroredRound).not.toHaveBeenCalled();
      expect(failures()).toEqual([]);
    });

    it('leaves an ordinary start failure as an errored round', async () => {
      const { start, deps, host } = setup(async () => ({ id: 'v1', readyPromise: Promise.reject(new Error('stalled')) }));
      await start('copilot');
      await flush();
      expect(host.transition).not.toHaveBeenCalled();
      expect(deps.onVerifierOutcome).toHaveBeenCalled();
    });
  });

  it('does not count an error thrown while the prompt is built', async () => {
    const { start, failures, host } = setup(async () => ({ id: 'v1' }), async () => { throw new Error('the document changed before its checker started'); });
    await start('antigravity');
    expect(failures()).toEqual([]);
    expect(host.instances.createInstance).not.toHaveBeenCalled();
  });

  it('does not count a failure while Harness is shutting down, on either path', async () => {
    const { start, failures } = setup(async () => { shuttingDown = true; throw new Error('closing'); });
    await start('antigravity');
    const second = setup(async () => ({ id: 'v1', readyPromise: Promise.reject(new Error('closing')) }));
    shuttingDown = true;
    await second.start('antigravity');
    await flush();
    expect(failures()).toEqual([]);
    expect(second.failures()).toEqual([]);
  });

  it('does not count Codex failing in a folder whose own Codex settings name a Linear server, on either path', async () => {
    linear.blocked = true;
    const refused = setup(async () => { throw new Error('a Linear server is named in .codex/config.toml'); });
    await refused.start('codex');
    const notReady = setup(async () => ({ id: 'v1', readyPromise: Promise.reject(new Error('codex exited')) }));
    await notReady.start('codex');
    await flush();
    expect(refused.failures()).toEqual([]);
    expect(notReady.failures()).toEqual([]);
    // The same failures in a folder with no such server do count; and the folder rule is Codex's alone.
    linear.blocked = false;
    await refused.start('codex');
    expect(refused.failures()).toEqual([1]);
    linear.blocked = true;
    await refused.start('antigravity');
    expect(refused.failures()).toEqual([1, 1]);
  });
});
