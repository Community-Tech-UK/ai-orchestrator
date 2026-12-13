import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { PlanQueueCheckerHealth } from './plan-queue-checker-health';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { REVIEW_MOVED_OFF_REASON, selectCurrentQueueVerifier } from './plan-queue-checker-routing';
import type { PlanQueueFlowHost } from './plan-queue-host';
import { LINEAR_OWNER_LEFT_OUT_REASON, providersWithoutLinearRun } from './plan-queue-linear-providers';
import { canRunLinearTickets } from '../../shared/utils/linear-run-session';
import { newPlanQueueItem } from './plan-queue-state';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

const run: PlanQueueRun = {
  id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo', status: 'running',
  config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, routing: { workers: [{ provider: 'claude', model: 'claude-opus-5' }, { provider: 'codex' }], verifiers: [] } },
  relaxation: null, workerProvider: 'claude', workerModel: 'claude-opus-5', startedAt: 1, endedAt: null,
};

const DAY = 24 * 60 * 60 * 1000;

/** A reviewer health table in memory, on a clock the test moves. */
function healthAt(clock: { now: number }) {
  const db = new Database(':memory:') as unknown as SqliteDriver;
  runLoopMigrations(db);
  return new PlanQueueCheckerHealth(db, () => clock.now);
}

function host(live: { provider?: string; currentModel?: string } | undefined, checkerHealth = healthAt({ now: Date.now() })) {
  const selectVerifier = vi.fn().mockResolvedValue({ ok: true, choice: { provider: 'cursor' } });
  const notifyParent = vi.fn();
  const flowHost = {
    getRun: () => run,
    getItem: () => item,
    instances: { getInstance: () => live },
    liveParentId: () => undefined,
    selectVerifier,
    store: { checkerHealth },
    history: { recordEvent: vi.fn() },
    notifyParent,
  } as unknown as PlanQueueFlowHost;
  return { flowHost, selectVerifier, checkerHealth, notifyParent };
}

const item: PlanQueueItem = { ...newPlanQueueItem('item', 'run', '/repo/a_plan.md', 1, { workerInstanceId: 'gone' }), workerProvider: 'codex', workerModel: 'gpt-6.1-sol' };

describe('selectCurrentQueueVerifier', () => {

  it('passes the repair run\'s inherited account policy into checker selection', async () => {
    const { flowHost, selectVerifier } = host(undefined);
    const accountRules = { never: [{ provider: 'claude' as const, accountId: 'restricted' }], last: [] };
    flowHost.getRun = () => ({ ...run, config: { ...run.config, capabilityRepairAccountRules: accountRules, capabilityRepairExcludedProviders: ['copilot'] } });
    await selectCurrentQueueVerifier(flowHost, item);
    expect(selectVerifier).toHaveBeenCalledWith(expect.objectContaining({ accountRules, excludedProviders: ['copilot'] }));
  });

  it('leaves out the providers this job\'s review moved off, with the reason, next to what the run already leaves out', async () => {
    const { flowHost, selectVerifier } = host(undefined);
    flowHost.getRun = () => ({ ...run, config: { ...run.config, capabilityRepairExcludedProviders: ['copilot'] } });
    await selectCurrentQueueVerifier(flowHost, { ...item, usageMove: { avoidCheckers: ['claude', 'cursor'] } });
    expect(selectVerifier).toHaveBeenCalledWith(expect.objectContaining({
      excludedProviders: ['copilot', 'claude', 'cursor'],
      excludedBecause: { claude: REVIEW_MOVED_OFF_REASON, cursor: REVIEW_MOVED_OFF_REASON },
    }));
    await selectCurrentQueueVerifier(flowHost, item);
    expect(selectVerifier).toHaveBeenLastCalledWith(expect.not.objectContaining({ excludedBecause: expect.anything() }));
  });

  it('leaves out providers that cannot work on a Linear ticket when a Linear run session owns the run, as its start would refuse them', async () => {
    const { flowHost, selectVerifier } = host(undefined);
    const owner = { metadata: { linearRunSession: true } };
    flowHost.instances.getInstance = (id: string) => (id === 'set-aside-agent' ? owner : undefined) as never;
    flowHost.liveParentId = () => 'set-aside-agent';
    await selectCurrentQueueVerifier(flowHost, item);
    const excluded = selectVerifier.mock.lastCall![0].excludedProviders as string[];
    expect(excluded).toEqual(providersWithoutLinearRun());
    expect(excluded.length).toBeGreaterThan(0);
    expect(excluded.filter(canRunLinearTickets)).toEqual([]);
    expect(selectVerifier.mock.lastCall![0].excludedBecause).toEqual(Object.fromEntries(excluded.map(provider => [provider, LINEAR_OWNER_LEFT_OUT_REASON])));

    flowHost.liveParentId = () => undefined;
    await selectCurrentQueueVerifier(flowHost, item);
    expect(selectVerifier.mock.lastCall![0].excludedProviders).toBeUndefined();
  });

  it('judges the live worker session when it is still there', async () => {
    const { flowHost, selectVerifier } = host({ provider: 'opencode', currentModel: 'openai/gpt-5.5' });
    await selectCurrentQueueVerifier(flowHost, item);
    expect(selectVerifier).toHaveBeenCalledWith(expect.objectContaining({ workerProvider: 'opencode', workerModel: 'openai/gpt-5.5' }));
  });

  it('uses what the item\'s worker ran on once that session is gone, not the run\'s first choice', async () => {
    const { flowHost, selectVerifier } = host(undefined);
    await selectCurrentQueueVerifier(flowHost, item);
    expect(selectVerifier).toHaveBeenCalledWith(expect.objectContaining({ workerProvider: 'codex', workerModel: 'gpt-6.1-sol' }));
  });

  it('never pairs a recorded or live provider with another choice\'s model', async () => {
    const noModel: PlanQueueItem = { ...item, workerModel: undefined };
    let { flowHost, selectVerifier } = host(undefined);
    await selectCurrentQueueVerifier(flowHost, noModel);
    expect(selectVerifier).toHaveBeenCalledWith(expect.objectContaining({ workerProvider: 'codex', workerModel: null }));

    ({ flowHost, selectVerifier } = host({ provider: 'opencode' }));
    await selectCurrentQueueVerifier(flowHost, item);
    expect(selectVerifier).toHaveBeenCalledWith(expect.objectContaining({ workerProvider: 'opencode', workerModel: null }));
  });

  it('turns a failed checker lookup into a refusal with the reason, so the item parks instead of hanging', async () => {
    const { flowHost, selectVerifier } = host(undefined);
    selectVerifier.mockRejectedValueOnce(new Error('database is locked'));
    await expect(selectCurrentQueueVerifier(flowHost, item)).resolves.toMatchObject({
      selection: { ok: false, reason: 'could not choose a reviewer: database is locked' },
    });
  });

  it('falls back to the run\'s worker for an item recorded before workers were ranked', async () => {
    const { flowHost, selectVerifier } = host(undefined);
    await selectCurrentQueueVerifier(flowHost, newPlanQueueItem('old', 'run', '/repo/b_plan.md', 1));
    expect(selectVerifier).toHaveBeenCalledWith(expect.objectContaining({ workerProvider: 'claude', workerModel: 'claude-opus-5' }));
  });

  describe('a reviewer that could not start', () => {
    const outFor = (health: PlanQueueCheckerHealth, provider: string) => { health.recordStartFailed(provider); health.recordStartFailed(provider); };

    it('is left out of the choice, with its reason beside the ones already given, and an ordinary choice names nothing', async () => {
      const { flowHost, selectVerifier, checkerHealth } = host(undefined);
      await selectCurrentQueueVerifier(flowHost, item);
      expect(selectVerifier).toHaveBeenLastCalledWith(expect.not.objectContaining({ excludedProviders: expect.anything() }));
      outFor(checkerHealth, 'antigravity');
      flowHost.getRun = () => ({ ...run, config: { ...run.config, capabilityRepairExcludedProviders: ['copilot'] } });
      await selectCurrentQueueVerifier(flowHost, { ...item, usageMove: { avoidCheckers: ['claude'] } });
      expect(selectVerifier).toHaveBeenLastCalledWith(expect.objectContaining({
        excludedProviders: ['copilot', 'claude', 'antigravity'],
        excludedBecause: { antigravity: 'could not start twice in a row and is left out until it starts again', claude: REVIEW_MOVED_OFF_REASON },
      }));
    });

    it('is let through once a day, and stamped only when the choice picks it', async () => {
      const clock = { now: Date.now() };
      const health = healthAt(clock);
      outFor(health, 'antigravity');
      const { flowHost, selectVerifier } = host(undefined, health);
      // Not due yet: left out.
      await selectCurrentQueueVerifier(flowHost, item);
      expect(selectVerifier).toHaveBeenLastCalledWith(expect.objectContaining({ excludedProviders: ['antigravity'] }));
      // A day on, it is a candidate again. A choice that picks another reviewer does not use up the trial.
      clock.now += DAY;
      vi.useFakeTimers({ now: clock.now, toFake: ['Date'] });
      try {
        await selectCurrentQueueVerifier(flowHost, item);
        expect(selectVerifier).toHaveBeenLastCalledWith(expect.not.objectContaining({ excludedProviders: expect.anything() }));
        expect(health.trialDue('antigravity', clock.now)).toBe(true);
        // Picked this time: stamped, so the next choice leaves it out again until a day more.
        selectVerifier.mockResolvedValueOnce({ ok: true, choice: { provider: 'antigravity' } });
        await selectCurrentQueueVerifier(flowHost, item);
        expect(health.trialDue('antigravity', clock.now)).toBe(false);
        await selectCurrentQueueVerifier(flowHost, item);
        expect(selectVerifier).toHaveBeenLastCalledWith(expect.objectContaining({ excludedProviders: ['antigravity'] }));
      } finally { vi.useRealTimers(); }
    });

    it('lets a due reviewer through to one job at a time, even when two choose while the first is still waiting', async () => {
      const clock = { now: Date.now() };
      const health = healthAt(clock);
      outFor(health, 'antigravity');
      const { flowHost, selectVerifier } = host(undefined, health);
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      selectVerifier.mockImplementationOnce(async () => { await gate; return { ok: true, choice: { provider: 'antigravity' } }; });
      clock.now += DAY;
      vi.useFakeTimers({ now: clock.now, toFake: ['Date'] });
      try {
        const first = selectCurrentQueueVerifier(flowHost, item);
        // The second job chooses while the first is mid-choice: the reviewer is already taken, so it is left out.
        await selectCurrentQueueVerifier(flowHost, item);
        expect(selectVerifier).toHaveBeenLastCalledWith(expect.objectContaining({ excludedProviders: ['antigravity'] }));
        release();
        expect((await first).selection).toEqual({ ok: true, choice: { provider: 'antigravity' } });
        expect(health.trialDue('antigravity', clock.now)).toBe(false);
      } finally { vi.useRealTimers(); }
    });

    it('gives the trial back when the choice fails, so the next job can use it', async () => {
      const clock = { now: Date.now() };
      const health = healthAt(clock);
      outFor(health, 'antigravity');
      const { flowHost, selectVerifier } = host(undefined, health);
      clock.now += DAY;
      vi.useFakeTimers({ now: clock.now, toFake: ['Date'] });
      try {
        selectVerifier.mockRejectedValueOnce(new Error('lookup failed'));
        const failed = await selectCurrentQueueVerifier(flowHost, item);
        expect(failed.selection.ok).toBe(false);
        expect(health.trialDue('antigravity', clock.now)).toBe(true);
      } finally { vi.useRealTimers(); }
    });

    it('is held after 14 days with one notice, then left out with the words for a held reviewer', async () => {
      const clock = { now: Date.now() };
      const health = healthAt(clock);
      outFor(health, 'antigravity');
      const { flowHost, selectVerifier, notifyParent } = host(undefined, health);
      vi.useFakeTimers({ now: clock.now + 14 * DAY, toFake: ['Date'] });
      try {
        await selectCurrentQueueVerifier(flowHost, item);
        await selectCurrentQueueVerifier(flowHost, item);
      } finally { vi.useRealTimers(); }
      expect(notifyParent).toHaveBeenCalledTimes(1);
      expect(selectVerifier).toHaveBeenLastCalledWith(expect.objectContaining({
        excludedProviders: ['antigravity'],
        excludedBecause: { antigravity: 'could not start for 14 days and is held out until you put it back' },
      }));
    });
  });
});
