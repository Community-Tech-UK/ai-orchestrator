import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueRouteChoice } from '@contracts/schemas/plan-queue';
import { AUTOMATION_PROVIDER_IDS } from '../../shared/types/automation-provider.types';
import type { VerifierSelectInput, VerifierSelection } from './plan-queue-verifier-select';
import { _setLinearProviderPolicyForTesting, LinearProviderPolicy } from './plan-queue-linear-providers';
import type { PlanQueueRouteUsage, PlanQueueRouteUsageCheck } from './plan-queue-route-usage';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueSpawnOutOfUsage } from './plan-queue-spawn';
import { applyUsageMove, chooseUsageMove, type UsageMoveHost, type UsageMoveInput } from './plan-queue-usage-move';
import type { PlanQueueItem, PlanQueueRun } from './plan-queue.types';

const ALL = [...AUTOMATION_PROVIDER_IDS] as string[];
let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'usage-move-')); });
afterEach(() => { rmSync(folder, { recursive: true, force: true }); _setLinearProviderPolicyForTesting(null); });

const makeRun = (config: Partial<PlanQueueRun['config']> = {}, kind: PlanQueueRun['kind'] = 'plans'): PlanQueueRun => ({
  id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind, workspaceCwd: folder, status: 'running',
  config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, routing: { workers: [{ provider: 'claude' }], verifiers: [] }, ...config },
  relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null,
});
const makeItem = (extra: Partial<PlanQueueItem> = {}): PlanQueueItem => newPlanQueueItem('item', 'run', join(folder, 'a_plan.md'), 1, { state: 'queued', worktreePath: folder, ...extra });

/** No reviewer is out of service; the health rule has its own spec. */
const noReviewerOut = { checkerHealth: { outProviders: () => [] } } as never;

interface Setup {
  /** Providers that have usage now, as workers and as reviewers. */
  usable?: string[];
  excluded?: string[];
  installed?: string[];
  /** The order reviewers are tried in; the first not the worker, not left out and in `reviewers` is chosen. */
  reviewers?: string[];
  /** A reviewer to give for one worker provider, ahead of the order above. */
  reviewerOf?: Record<string, string>;
  run?: PlanQueueRun;
  item?: PlanQueueItem;
  exhausted?: string;
  startedByLinearSession?: boolean;
  copilotSeatIsPersonal?: boolean;
}
function choose(setup: Setup = {}) {
  const usable = new Set(setup.usable ?? ALL);
  const reviewers = setup.reviewers ?? ['codex', 'claude', 'copilot'];
  const usage = vi.fn<PlanQueueRouteUsageCheck>(async (choice): Promise<PlanQueueRouteUsage> => ({ usable: usable.has(choice.provider), resumeAt: null }));
  const selectVerifier = vi.fn(async (input: VerifierSelectInput): Promise<VerifierSelection> => {
    const found = setup.reviewerOf?.[input.workerProvider] ?? reviewers.find(provider => provider !== input.workerProvider && !input.excludedProviders?.includes(provider));
    return found ? { ok: true, choice: { provider: found } } : { ok: false, reason: 'no reviewer' };
  });
  const input: UsageMoveInput = {
    host: { instances: { getInstance: () => undefined } as never, selectVerifier, liveParentId: () => undefined, store: noReviewerOut },
    run: setup.run ?? makeRun(), item: setup.item ?? makeItem(), exhausted: setup.exhausted ?? 'claude',
    startedByLinearSession: setup.startedByLinearSession ?? false, usage,
    isExcluded: provider => (setup.excluded ?? []).includes(provider), installed: async () => setup.installed ?? ALL,
    copilotSeatIsPersonal: () => setup.copilotSeatIsPersonal ?? false,
  };
  return { result: chooseUsageMove(input), usage, selectVerifier };
}
const providerOf = async (setup: Setup) => (await choose(setup).result)?.choice.provider ?? null;

describe('chooseUsageMove', () => {
  it('moves to the next provider that has usage, Claude then Codex then Copilot', async () => {
    expect(await providerOf({ usable: ['claude', 'codex', 'copilot', 'antigravity'] })).toBe('codex');
    expect(await providerOf({ usable: ['claude', 'copilot', 'antigravity'] })).toBe('copilot');
    expect(await providerOf({ usable: ['antigravity'], reviewers: ['antigravity', 'claude'], exhausted: 'codex' })).toBe('antigravity');
  });

  it('tries the run\'s other named worker choices first, and returns them as the run named them', async () => {
    const named: PlanQueueRouteChoice = { provider: 'cursor', model: 'composer-2', accountProfileIds: ['acct'] };
    const run = makeRun({ routing: { workers: [{ provider: 'claude' }, named], verifiers: [] } });
    expect((await choose({ run, usable: ['cursor', 'codex'] }).result)?.choice).toEqual(named);
  });

  it('never picks the provider that ran out, even when the usage check says it is usable', async () => {
    const { result, usage } = choose({ usable: ['claude'], exhausted: 'claude' });
    expect(await result).toBeNull();
    expect(usage.mock.calls.map(([choice]) => choice.provider)).not.toContain('claude');
  });

  it('skips a provider on the never-auto-pick list, unless the run relaxes that list', async () => {
    expect(await providerOf({ excluded: ['codex'], usable: ['codex', 'copilot'] })).toBe('copilot');
    expect(await providerOf({ excluded: ['codex'], usable: ['codex', 'claude'], run: makeRun({ relaxSettings: true }) })).toBe('codex');
  });

  it('skips a provider that is not installed', async () => {
    expect(await providerOf({ installed: ['claude', 'copilot'], usable: ['codex', 'copilot'] })).toBe('copilot');
  });

  it('skips a provider with no usage now, asking the way the start does (use-last accounts allowed, in the job\'s folder)', async () => {
    const { result, usage } = choose({ usable: ['copilot'] });
    expect(await result).toEqual({ choice: { provider: 'copilot' }, reviewer: 'codex' });
    expect(usage).toHaveBeenCalledWith({ provider: 'codex' }, 'automation', { allowLast: true, workingDirectory: folder });
  });

  it('never moves a spare-time run', async () => {
    const { result, usage } = choose({ run: makeRun({ linear: { spareTime: true } as never }, 'tickets') });
    expect(await result).toBeNull();
    expect(usage).not.toHaveBeenCalled();
  });

  it('does not move a job that takes the run\'s step-up worker, since a saved move would never be read', async () => {
    const run = makeRun({ routing: { workers: [{ provider: 'claude' }], verifiers: [], stepUp: { provider: 'codex' } } });
    expect(await providerOf({ run, item: makeItem({ steppedUpAt: 5 }) })).toBeNull();
    expect(await providerOf({ run, item: makeItem() })).toBe('codex');
  });

  describe('the job must keep a reviewer', () => {
    it('refuses a candidate with no reviewer left, and asks with the candidate as the worker', async () => {
      const { result, selectVerifier } = choose({ usable: ['codex'], reviewers: ['codex'] });
      expect(await result).toBeNull();
      expect(selectVerifier).toHaveBeenCalledWith(expect.objectContaining({ workerProvider: 'codex', workingDirectory: folder }));
    });

    it('prefers a candidate whose reviewer also has usage, over an earlier one whose reviewer has none', async () => {
      // Codex would be reviewed by Claude, which has no usage; Copilot would be reviewed by Codex, which has.
      expect(await providerOf({ usable: ['codex', 'copilot'], reviewerOf: { codex: 'claude', copilot: 'codex' } })).toBe('copilot');
    });

    it('falls back to the first candidate that keeps a reviewer when no reviewer has usage', async () => {
      expect(await providerOf({ usable: ['codex'], reviewers: ['claude'] })).toBe('codex');
    });

    it('returns null when no candidate qualifies', async () => {
      expect(await providerOf({ usable: [] })).toBeNull();
    });
  });

  describe('a run that works on Linear tickets', () => {
    const linearTeam = (providers: string[]) => new LinearProviderPolicy({
      readTeams: () => [{ teamId: 'team', providers } as never],
      teamsOfRun: () => [{ teamId: 'team', teamKey: 'ABC' }],
    });

    it('keeps only the providers every team allows', async () => {
      _setLinearProviderPolicyForTesting(linearTeam(['claude']));
      expect(await providerOf({ run: makeRun({}, 'tickets'), usable: ['codex'] })).toBeNull();
      _setLinearProviderPolicyForTesting(linearTeam(['claude', 'codex']));
      expect(await providerOf({ run: makeRun({}, 'tickets'), usable: ['codex'] })).toBe('codex');
    });

    it('keeps only the providers Harness can take Linear\'s tools away from, for a run a Linear run session started', async () => {
      expect(await providerOf({ run: makeRun({ linearRunSession: true }), usable: ['cursor', 'antigravity'] })).toBeNull();
      expect(await providerOf({ startedByLinearSession: true, usable: ['antigravity', 'cursor'] })).toBeNull();
      expect(await providerOf({ startedByLinearSession: true, usable: ['antigravity', 'opencode'], reviewers: ['claude'] })).toBe('opencode');
    });

    it('allows Copilot only on a personal account', async () => {
      const setup = { startedByLinearSession: true, usable: ['copilot'], reviewers: ['claude'] };
      expect(await providerOf({ ...setup, copilotSeatIsPersonal: false })).toBeNull();
      expect(await providerOf({ ...setup, copilotSeatIsPersonal: true })).toBe('copilot');
    });

    it('leaves Codex out where the folder\'s Codex settings add a Linear server, and takes it where they do not', async () => {
      mkdirSync(join(folder, '.codex'));
      writeFileSync(join(folder, '.codex', 'config.toml'), '[mcp_servers.linear]\ncommand = "npx"\nargs = ["-y", "linear-mcp"]\n');
      const setup = { usable: ['codex'], reviewers: ['claude'] };
      for (const linear of [{ run: makeRun({ linearRunSession: true }) }, { startedByLinearSession: true }]) {
        expect(await providerOf({ ...setup, ...linear })).toBeNull();
      }
      // The same folder without that file takes Codex, and so does an ordinary run in the folder that has it.
      const clean = mkdtempSync(join(tmpdir(), 'usage-move-clean-'));
      try {
        expect(await providerOf({ ...setup, startedByLinearSession: true, item: makeItem({ worktreePath: clean }) })).toBe('codex');
        expect(await providerOf({ ...setup })).toBe('codex');
      } finally { rmSync(clean, { recursive: true, force: true }); }
    });
  });
});

describe('applyUsageMove, a wait for an account', () => {
  function hostWith(routing: { listInstalledProviders: () => Promise<string[]>; routeUsage: PlanQueueRouteUsageCheck }) {
    const item = makeItem();
    const run = makeRun();
    const recordEvent = vi.fn();
    const notifyParent = vi.fn();
    const host = {
      history: { recordEvent, usageStretchHas: () => false }, getRun: () => run, getItem: () => item, save: vi.fn(), instances: { getInstance: () => undefined },
      selectVerifier: vi.fn(async (): Promise<VerifierSelection> => ({ ok: false, reason: 'no reviewer' })), notifyParent, liveParentId: () => null, routing, store: noReviewerOut,
    } as unknown as UsageMoveHost;
    return { host, item, recordEvent, notifyParent };
  }
  const error = () => new PlanQueueSpawnOutOfUsage(null, 'Claude', 'No signed-in account.', 'claude');

  it('names the wait once when the search finished and nothing could take the job over', async () => {
    const { host, item, notifyParent, recordEvent } = hostWith({ listInstalledProviders: async () => ['claude'], routeUsage: async () => ({ usable: true, resumeAt: null }) });
    expect(await applyUsageMove(host, item, error(), 'worker')).toBeNull();
    expect(notifyParent).toHaveBeenCalledTimes(1);
    expect(recordEvent).toHaveBeenCalledTimes(1);
  });

  it('names nothing when the search itself failed, since no provider was ruled out', async () => {
    const { host, item, notifyParent, recordEvent } = hostWith({ listInstalledProviders: async () => { throw new Error('discovery failed'); }, routeUsage: async () => ({ usable: true, resumeAt: null }) });
    expect(await applyUsageMove(host, item, error(), 'worker')).toBeNull();
    expect(notifyParent).not.toHaveBeenCalled();
    expect(recordEvent).not.toHaveBeenCalled();
  });
});
