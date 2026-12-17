import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';

vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    getAll: () => ({ planQueueAccountRules: { never: [], last: [] }, providerAccountProfiles: [], copilotAccountProfiles: [], copilotAccountRoutingRules: [] }),
  }),
}));
vi.mock('../providers/automation-provider-exclusions', () => ({
  filterProvidersForAutomation: (providers: string[]) => providers,
  isProviderExcludedFromAutomation: () => false,
}));

import { PlanQueueCheckerHealth } from './plan-queue-checker-health';
import { selectCurrentQueueVerifier } from './plan-queue-checker-routing';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueSpawnOutOfUsage } from './plan-queue-spawn';
import { applyUsageMove, type UsageMoveHost } from './plan-queue-usage-move';
import { selectPlanQueueVerifier, type VerifierSelectInput } from './plan-queue-verifier-select';
import type { PlanQueueFlowHost } from './plan-queue-host';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

// 16 December 2026 (Plan Queue live check): a move promised a reviewer that the real selection then refused, because only the
// real selection looks at which reviewers have been taken out of service. These tests drive the real selection and the real
// health table for both, so the two cannot drift apart again.

const run: PlanQueueRun = {
  id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo', status: 'running',
  config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, routing: { workers: [{ provider: 'claude' }], verifiers: [] } },
  relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
};

let health: PlanQueueCheckerHealth;
let saved: PlanQueueItem[];
let events: { reason: string }[];
beforeEach(() => {
  const db = new Database(':memory:') as unknown as SqliteDriver;
  runLoopMigrations(db);
  health = new PlanQueueCheckerHealth(db);
  saved = [];
  events = [];
});

const leaveOut = (provider: string): void => { health.recordStartFailed(provider); health.recordStartFailed(provider); };

/** A host whose reviewer selection is the real one; usage and installed providers are the only things stood in. */
function hostWith(item: PlanQueueItem, installed: string[], usable: string[]) {
  const routeUsage = async (choice: { provider: string }) => ({ usable: usable.includes(choice.provider), resumeAt: null });
  const deps = {
    listInstalledProviders: async () => installed, isProviderExcluded: () => false, routeUsage,
    classifyScope: () => ({ kind: 'open' }) as never, resolveProviderModel: () => undefined,
    accountRules: { readAccountRules: () => ({ never: [], last: [] }), poolProfiles: () => [], copilotProfiles: () => [], copilotProfileFor: () => null },
  };
  const flowHost = {
    getRun: () => run, getItem: () => item, save: (next: PlanQueueItem) => { saved.push(next); return next; },
    history: { recordEvent: (event: { reason: string }) => { events.push(event); }, usageStretchHas: () => false },
    instances: { getInstance: () => undefined }, liveParentId: () => undefined, notifyParent: () => undefined, store: { checkerHealth: health },
    selectVerifier: (input: VerifierSelectInput) => selectPlanQueueVerifier(input, deps),
    routing: { listInstalledProviders: async () => installed, routeUsage, isProviderExcluded: () => false },
  };
  return flowHost as unknown as UsageMoveHost & PlanQueueFlowHost;
}

describe('a check that waits for its reviewer\'s usage', () => {
  // Copilot did the work; Codex reviewed it and is out of usage; Claude is the only other reviewer.
  const item = newPlanQueueItem('item', 'run', '/repo/a_plan.md', 1, { state: 'awaiting-slot', workerProvider: 'copilot' });
  const outOfUsage = () => new PlanQueueSpawnOutOfUsage(null, "this reviewer's provider", undefined, 'codex');

  it('moves to a healthy reviewer that has usage, and the real selection then agrees', async () => {
    const host = hostWith(item, ['claude', 'codex', 'copilot'], ['claude', 'copilot']);
    const note = await applyUsageMove(host, item, outOfUsage(), 'check');
    expect(note).toEqual(expect.stringContaining('claude'));
    expect(saved.at(-1)?.usageMove?.avoidCheckers).toEqual(['codex']);
    const moved = { ...item, usageMove: saved.at(-1)!.usageMove };
    expect((await selectCurrentQueueVerifier({ ...host, getItem: () => moved } as PlanQueueFlowHost, moved)).selection).toMatchObject({ ok: true, choice: { provider: 'claude' } });
  });

  it('moves nothing and excludes nothing when the only reviewer with usage was taken out of service', async () => {
    leaveOut('claude');
    const host = hostWith(item, ['claude', 'codex', 'copilot'], ['claude', 'copilot']);
    expect(await applyUsageMove(host, item, outOfUsage(), 'check')).toBeNull();
    expect(saved).toEqual([]);
    expect(events.map((event) => event.reason)).not.toContain('usage-moved');
  });

  it('does not move to a reviewer taken out of service whose once-a-day trial is due, and leaves the trial for a starting job', async () => {
    leaveOut('claude');
    const later = Date.now() + 2 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers({ now: later, toFake: ['Date'] });
    try {
      const host = hostWith(item, ['claude', 'codex', 'copilot'], ['claude', 'copilot']);
      expect(await applyUsageMove(host, item, outOfUsage(), 'check')).toBeNull();
      expect(saved).toEqual([]);
      expect(health.trialDue('claude', later)).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  // Verifier round 3: the move looked while the trial was due, another job's start took the trial before the move saved, and
  // the move still kept this job's review off Codex; its own start then found no reviewer at all and the job was parked.
  it('leaves the job a reviewer when another job takes the due trial while the move is looking', async () => {
    leaveOut('claude');
    const later = Date.now() + 2 * 24 * 60 * 60 * 1000;
    vi.useFakeTimers({ now: later, toFake: ['Date'] });
    try {
      const base = hostWith(item, ['claude', 'codex', 'copilot'], ['claude', 'copilot']);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let looks = 0;
      const host = { ...base, selectVerifier: async (input: VerifierSelectInput) => { looks += 1; if (looks === 1) await gate; return base.selectVerifier(input); } } as typeof base;
      const moving = applyUsageMove(host, item, outOfUsage(), 'check');
      await vi.waitFor(() => expect(looks).toBe(1));
      const other = { ...item, id: 'other', usageMove: { avoidCheckers: ['codex'] } } as PlanQueueItem;
      expect((await selectCurrentQueueVerifier({ ...host, getItem: () => other } as PlanQueueFlowHost, other)).selection).toMatchObject({ ok: true, choice: { provider: 'claude' } });
      expect(health.trialDue('claude', later)).toBe(false);
      release();
      expect(await moving).toBeNull();
      expect(saved).toEqual([]);
      expect((await selectCurrentQueueVerifier(host as PlanQueueFlowHost, item)).selection).toMatchObject({ ok: true, choice: { provider: 'codex' } });
    } finally { vi.useRealTimers(); }
  });

  // Verifier round 4: two failed starts while the move's usage lookup was out took Claude out of service; the move still kept
  // this job's review off Codex, and its next start found no reviewer at all.
  it('keeps the original reviewer when the replacement goes out of service while its usage is being checked', async () => {
    const base = hostWith(item, ['claude', 'codex', 'copilot'], ['claude', 'copilot']);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let lookups = 0;
    const routeUsage = async (choice: { provider: string }) => { lookups += 1; await gate; return { usable: choice.provider === 'claude', resumeAt: null }; };
    const host = { ...base, routing: { ...base.routing!, routeUsage } } as typeof base;
    const moving = applyUsageMove(host, item, outOfUsage(), 'check');
    await vi.waitFor(() => expect(lookups).toBe(1));
    leaveOut('claude');
    release();
    expect(await moving).toBeNull();
    expect(saved).toEqual([]);
    expect(events.map((event) => event.reason)).not.toContain('usage-moved');
    expect((await selectCurrentQueueVerifier(base as PlanQueueFlowHost, item)).selection).toMatchObject({ ok: true, choice: { provider: 'codex' } });
  });
});

describe('a worker that waits for usage', () => {
  // Claude ran out. Codex is the next worker, and its only reviewer would be Claude.
  const item = newPlanQueueItem('item', 'run', '/repo/a_plan.md', 1, { state: 'queued' });
  const outOfUsage = () => new PlanQueueSpawnOutOfUsage(null, "this worker's provider", undefined, 'claude');

  it('moves to a worker whose reviewer is healthy', async () => {
    const host = hostWith(item, ['claude', 'codex'], ['codex', 'claude']);
    expect(await applyUsageMove(host, item, outOfUsage(), 'worker')).toEqual(expect.stringContaining('codex'));
    expect(saved.at(-1)?.usageMove?.worker).toEqual({ provider: 'codex' });
  });

  it('does not move to a worker that would have no reviewer, because its reviewer was taken out of service', async () => {
    leaveOut('claude');
    const host = hostWith(item, ['claude', 'codex'], ['codex', 'claude']);
    expect(await applyUsageMove(host, item, outOfUsage(), 'worker')).toBeNull();
    expect(saved).toEqual([]);
  });

  // Verifier round 5: two failed starts while the replacement reviewer's usage lookup was out took Claude out of service; the
  // move still saved Codex as the worker, and its check then found no reviewer at all.
  it.each([
    ['has usage', ['codex', 'claude']],
    ['has no usage, so the move would fall back to it', ['codex']],
  ])('does not move a worker when its reviewer goes out of service while the reviewer\'s usage is being checked (reviewer %s)', async (_label, usable) => {
    const base = hostWith(item, ['claude', 'codex'], usable);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let reviewerLookups = 0;
    const routeUsage = async (choice: { provider: string }, purpose: string) => {
      if (purpose === 'verification') { reviewerLookups += 1; await gate; }
      return { usable: usable.includes(choice.provider), resumeAt: null };
    };
    const host = { ...base, routing: { ...base.routing!, routeUsage } } as typeof base;
    const moving = applyUsageMove(host, item, outOfUsage(), 'worker');
    await vi.waitFor(() => expect(reviewerLookups).toBe(1));
    leaveOut('claude');
    release();
    expect(await moving).toBeNull();
    expect(saved).toEqual([]);
    expect(events.map((event) => event.reason)).not.toContain('usage-moved');
  });
});

// Verifier round 6 (17 December 2026): Claude went out of service after the worker move's last look at its health but before
// the move was saved, and the move was saved anyway. Here Claude goes out a few steps after each look the move takes once
// Claude's usage has answered; a move is never saved while it is out.
describe('a move saved as its reviewer goes out of service', () => {
  const cases = [
    ['worker', newPlanQueueItem('item', 'run', '/repo/a_plan.md', 1, { state: 'queued' }), 'claude', ['claude', 'codex'], ['codex', 'claude']],
    ['check', newPlanQueueItem('item', 'run', '/repo/a_plan.md', 1, { state: 'awaiting-slot', workerProvider: 'copilot' }), 'codex', ['claude', 'codex', 'copilot'], ['claude', 'copilot']],
  ] as const;

  it.each(cases.flatMap(([kind, item, from, installed, usable]) => [0, 1, 2, 3].map(step => [kind, step, item, from, installed, usable] as const)))(
    'a %s move, Claude going out %i steps after the move looks at it', async (kind, step, item, from, installed, usable) => {
      const base = hostWith(item, [...installed], [...usable]);
      let answered = false;
      const routeUsage = async (choice: { provider: string }, purpose: string) => {
        if (purpose === 'verification' && choice.provider === 'claude') answered = true;
        return { usable: usable.includes(choice.provider as never), resumeAt: null };
      };
      const watched: PlanQueueCheckerHealth = Object.assign(Object.create(health) as PlanQueueCheckerHealth, {
        outProviders: () => {
          const out = health.outProviders();
          if (answered) {
            answered = false;
            let later = Promise.resolve();
            for (let hop = 0; hop < step; hop += 1) later = later.then(() => undefined);
            void later.then(() => leaveOut('claude'));
          }
          return out;
        },
      });
      const savedWhileOut: boolean[] = [];
      const host = { ...base, store: { checkerHealth: watched }, routing: { ...base.routing!, routeUsage },
        save: (next: PlanQueueItem) => { savedWhileOut.push(health.outProviders().some(out => out.provider === 'claude')); return base.save(next); } } as unknown as typeof base;
      await applyUsageMove(host, item, new PlanQueueSpawnOutOfUsage(null, 'its provider', undefined, from), kind);
      await new Promise((resolve) => setImmediate(resolve));
      expect(health.outProviders().map(out => out.provider)).toContain('claude');
      expect(savedWhileOut).not.toContain(true);
    });
});
