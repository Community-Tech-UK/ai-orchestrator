import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueRouting } from '@contracts/schemas/plan-queue';
import { changeRunRouting } from './plan-queue-run-routing-change';
import type { PlanQueueRoutingDeps } from './plan-queue-routing';
import type { PlanQueueRun } from './plan-queue.types';

function fixture(options: { scope?: string; excluded?: string[]; installed?: string[] } = {}) {
  const run: PlanQueueRun = { id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/repo',
    status: 'running', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, routing: { workers: [{ provider: 'codex' }], verifiers: [] } },
    relaxation: null, workerProvider: 'codex', workerModel: null, startedAt: 1, endedAt: null };
  const host = { preflightRun: vi.fn(async () => undefined), getRun: () => run, hasParkedWork: () => true, parentRoute: () => ({ provider: 'claude', currentModel: 'parent-model' }), upsertRun: vi.fn(), holdRun: vi.fn().mockResolvedValue(undefined), requestPump: vi.fn(), notifyParent: vi.fn() };
  const deps: PlanQueueRoutingDeps = { readSaved: () => ({ workers: [{ provider: 'codex' }], verifiers: [] }), readAccountRules: () => ({ never: [], last: [] }), copilotProfileFor: () => null, poolProfiles: () => [], copilotProfiles: () => [],
    isProviderExcluded: (p) => options.excluded?.includes(p) ?? false, defaultProvider: () => null,
    checkerScopeKind: () => options.scope ?? 'none', listInstalledProviders: async () => options.installed ?? ['codex', 'claude', 'copilot'] };
  return { host, run, deps };
}
const choice: PlanQueueRouting = { workers: [{ provider: 'claude' }], verifiers: [{ provider: 'codex' }] };

describe('changing a run route', () => {
  it('persists provider, model and routing in one save and notifies the parent', async () => {
    const { host, run, deps } = fixture();
    await changeRunRouting(host, run, { ...choice, workers: [{ provider: 'claude', model: 'new-model' }] }, 'panel', false, deps);
    expect(host.upsertRun).toHaveBeenCalledTimes(1);
    expect(host.upsertRun).toHaveBeenCalledWith(expect.objectContaining({ workerProvider: 'claude', workerModel: 'new-model', config: expect.objectContaining({ routing: { ...choice, workers: [{ provider: 'claude', model: 'new-model' }], checkersChosenBy: 'saved' } }) }));
    expect(host.notifyParent).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('James changed this run'));
    expect(host.holdRun).not.toHaveBeenCalled();
  });
  it('inherits the starting session instead of the current saved workers when the list is empty', async () => {
    const { host, run, deps } = fixture();
    await changeRunRouting(host, run, { workers: [], verifiers: [] }, 'panel', false, deps);
    expect(host.upsertRun).toHaveBeenCalledWith(expect.objectContaining({ workerProvider: 'claude', workerModel: 'parent-model' }));
  });
  it('moves in-progress documents only when asked on a running run', async () => {
    const { host, run, deps } = fixture();
    await changeRunRouting(host, run, choice, 'panel', true, deps);
    expect(host.holdRun).toHaveBeenCalledWith(expect.objectContaining({ id: run.id }));
    expect(host.requestPump).toHaveBeenCalledTimes(1);
    run.status = 'paused';
    await changeRunRouting(host, run, choice, 'panel', true, deps);
    expect(host.holdRun).toHaveBeenCalledTimes(1);
  });
  it('keeps a parent\'s checkers a per-run list and the page\'s James\'s choice', async () => {
    const { host, run, deps } = fixture();
    await changeRunRouting(host, run, choice, 'parent', false, deps);
    expect(host.upsertRun).toHaveBeenLastCalledWith(expect.objectContaining({ config: expect.objectContaining({ routing: { ...choice, checkersChosenBy: 'run' } }) }));
    await changeRunRouting(host, run, choice, 'panel', false, deps);
    expect(host.upsertRun).toHaveBeenLastCalledWith(expect.objectContaining({ config: expect.objectContaining({ routing: { ...choice, checkersChosenBy: 'saved' } }) }));
  });
  it('saves a ranked worker list with its first choice as the run\'s worker', async () => {
    const { host, run, deps } = fixture();
    await changeRunRouting(host, run, { workers: [{ provider: 'claude', model: 'opus' }, { provider: 'codex' }], verifiers: [] }, 'panel', false, deps);
    expect(host.upsertRun).toHaveBeenCalledWith(expect.objectContaining({
      workerProvider: 'claude', workerModel: 'opus',
      config: expect.objectContaining({ routing: { workers: [{ provider: 'claude', model: 'opus' }, { provider: 'codex' }], verifiers: [] } }),
    }));
    expect(host.notifyParent).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('to claude / opus, then codex'));
  });
  it('refuses parent checker overrides in protected scopes while allowing the page', async () => {
    const { host, run, deps } = fixture({ scope: 'protected' });
    await expect(changeRunRouting(host, run, choice, 'parent', false, deps)).rejects.toThrow('protected work Copilot rule');
    expect(host.upsertRun).not.toHaveBeenCalled();
    await changeRunRouting(host, run, choice, 'panel', false, deps);
    expect(host.upsertRun).toHaveBeenCalledTimes(1);
  });
  it.each([
    [{ excluded: ['claude'] }, choice, 'never auto-pick'],
    [{ installed: ['codex'] }, choice, 'claude is not installed'],
    [{}, { workers: [{ provider: 'claude' }], verifiers: [{ provider: 'claude' }] }, 'None of the chosen reviewers'],
    [{}, { workers: [{ provider: 'codex', accountProfileIds: ['missing'] }], verifiers: [] }, 'there is no codex account'],
  ])('refuses invalid routing without saving or stopping sessions %#', async (options, routing, reason) => {
    const { host, run, deps } = fixture(options);
    await expect(changeRunRouting(host, run, routing, 'panel', true, deps)).rejects.toThrow(reason);
    expect(host.upsertRun).not.toHaveBeenCalled();
    expect(host.holdRun).not.toHaveBeenCalled();
  });
  it('honours relaxed exclusions and permits a completed run with parked work', async () => {
    const { host, run, deps } = fixture({ excluded: ['claude'] });
    run.status = 'completed'; run.config = { ...run.config, relaxSettings: true };
    await changeRunRouting(host, run, choice, 'parent', false, deps);
    expect(host.upsertRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
  });
});


it('does not resurrect a run completed while CLI detection was pending', async () => {
  const { host, run, deps } = fixture();
  deps.listInstalledProviders = async () => { run.status = 'completed'; run.endedAt = 42; return ['codex', 'claude']; };
  await changeRunRouting(host, { ...run }, choice, 'panel', true, deps);
  expect(host.upsertRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed', endedAt: 42 }));
  expect(host.holdRun).not.toHaveBeenCalled();
});


it.each(['completed', 'cancelled'] as const)('refuses a %s run without parked documents', async (status) => {
  const { host, run, deps } = fixture();
  run.status = status; host.hasParkedWork = () => false;
  await expect(changeRunRouting(host, run, choice, 'panel', false, deps)).rejects.toThrow('no parked documents');
  expect(host.upsertRun).not.toHaveBeenCalled();
});

describe('changing a run\'s step-up choice', () => {
  const opus = { provider: 'claude', model: 'opus' };
  it('sets, reports and then clears it, from the page or the parent', async () => {
    const { host, run, deps } = fixture();
    await changeRunRouting(host, run, { ...choice, stepUp: opus }, 'parent', false, deps);
    expect(host.upsertRun).toHaveBeenLastCalledWith(expect.objectContaining({ config: expect.objectContaining({ routing: { ...choice, stepUp: opus, checkersChosenBy: 'run' } }) }));
    expect(host.notifyParent).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining('if a worker gets stuck, from stop and wait to claude / opus.'));
    run.config = { ...run.config, routing: { ...choice, stepUp: opus } };
    // A full edit without it clears it.
    await changeRunRouting(host, run, choice, 'panel', false, deps);
    expect(host.upsertRun).toHaveBeenLastCalledWith(expect.objectContaining({ config: expect.objectContaining({ routing: { ...choice, checkersChosenBy: 'saved' } }) }));
    expect(host.notifyParent).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining('if a worker gets stuck, from claude / opus to stop and wait.'));
  });
  it.each([
    [{ installed: ['codex', 'copilot'] }, { workers: [{ provider: 'codex' }], verifiers: [], stepUp: opus }, 'claude is not installed'],
    [{ excluded: ['claude'] }, { workers: [{ provider: 'codex' }], verifiers: [], stepUp: opus }, 'Plan Queue step-up worker: claude is on the "never auto-pick'],
    [{}, { workers: [{ provider: 'codex' }], verifiers: [{ provider: 'claude' }], stepUp: opus }, 'None of the chosen reviewers can check the step-up worker'],
  ])('refuses a step-up the run could not use, without saving %#', async (options, routing, reason) => {
    const { host, run, deps } = fixture(options);
    await expect(changeRunRouting(host, run, routing, 'panel', false, deps)).rejects.toThrow(reason);
    expect(host.upsertRun).not.toHaveBeenCalled();
  });
});

describe('changing a run\'s thinking levels', () => {
  const low = { provider: 'claude', model: 'sonnet', reasoningEffort: 'low' as const };
  const opusHigh = { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'high' as const };
  it('saves the worker and step-up levels for this run only and says so to the parent', async () => {
    const { host, run, deps } = fixture();
    await changeRunRouting(host, run, { workers: [low], verifiers: [{ provider: 'codex' }], stepUp: opusHigh }, 'parent', false, deps);
    expect(host.upsertRun).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({ routing: { workers: [low], verifiers: [{ provider: 'codex' }], stepUp: opusHigh, checkersChosenBy: 'run' } }),
    }));
    expect(host.notifyParent).toHaveBeenCalledWith(expect.anything(),
      expect.stringContaining('to claude / sonnet (thinking: low)'));
    expect(host.notifyParent).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('claude / claude-opus-5-5 (thinking: high)'));
  });
  it('keeps "provider default" (null) distinct from "unset" when saving', async () => {
    const { host, run, deps } = fixture();
    await changeRunRouting(host, run, { workers: [{ provider: 'claude', reasoningEffort: null }], verifiers: [{ provider: 'codex' }] }, 'parent', false, deps);
    expect(host.upsertRun).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({ routing: expect.objectContaining({ workers: [{ provider: 'claude', reasoningEffort: null }] }) }),
    }));
  });
  it.each([
    ['worker', { workers: [{ provider: 'claude', reasoningEffort: 'none' as const }], verifiers: [{ provider: 'codex' }] }],
    ['step-up', { workers: [{ provider: 'claude' }], verifiers: [{ provider: 'codex' }], stepUp: { provider: 'claude', reasoningEffort: 'ultra' as const } }],
  ])('refuses a %s level its provider does not support, without saving', async (_role, routing) => {
    const { host, run, deps } = fixture();
    await expect(changeRunRouting(host, run, routing, 'parent', false, deps)).rejects.toThrow('thinking level');
    expect(host.upsertRun).not.toHaveBeenCalled();
  });
});
