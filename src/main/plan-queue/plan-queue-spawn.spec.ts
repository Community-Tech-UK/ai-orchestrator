import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG, type PlanQueueAccountRules } from '@contracts/schemas/plan-queue';
import type { InstanceCreateConfig } from '../../shared/types/instance.types';
import { PlanQueueSpawnRoutingChanged } from './plan-queue-checker-routing';
import type { PlanQueueInstancePort } from './plan-queue-host';
import { PlanQueueSpawnRunPaused } from './plan-queue-run-hold';
import { continuableWorkerSession, PlanQueueSpawnOutOfUsage, spawnQueueInstance } from './plan-queue-spawn';
import { newPlanQueueItem } from './plan-queue-state';
import type { PlanQueueRun } from './plan-queue.types';
import { PlanQueueSpawnStoppedByUser } from './plan-queue-user-close';
import { planQueueRouteUsage, type PlanQueueRouteUsageCheck, type PlanQueueRouteUsageDeps } from './plan-queue-route-usage';
import { scriptedCheckerForRun } from './plan-queue-livetest-fixture';
import { startScriptedChecker } from './plan-queue-livetest-scripted-checker';

vi.mock('./plan-queue-livetest-fixture', () => ({ scriptedCheckerForRun: vi.fn(() => null) }));
vi.mock('./plan-queue-livetest-scripted-checker', () => ({ startScriptedChecker: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

let run: PlanQueueRun;
let epoch: number;
let instances: PlanQueueInstancePort;
let config: InstanceCreateConfig;

beforeEach(() => {
  epoch = 0;
  run = {
    id: 'run', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: '/queue-test',
    status: 'running', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, routing: { workers: [{ provider: 'claude' }], verifiers: [{ provider: 'codex' }] } },
    workerProvider: 'claude', workerModel: null, relaxation: null, startedAt: 1, endedAt: null,
  };
  instances = {
    createInstance: vi.fn(async () => ({ id: 'created' })), terminateInstance: vi.fn(async () => undefined),
    restartFreshInstance: vi.fn(async () => undefined),
    sendInput: vi.fn(async () => undefined), getInstance: vi.fn(), getAllInstances: () => [],
  };
  config = { workingDirectory: '/queue-test', provider: 'claude', metadata: { planQueueRunId: run.id, planQueueRole: 'worker' } };
});

function host(ready: Promise<void>) {
  return { ready, instances, getRun: () => run, getItem: () => null, clearWorkerSession: vi.fn(), isShuttingDown: () => false, userCloseEpoch: () => epoch, readAccountRules: () => ({ never: [], last: [] }), isProviderExcluded: () => false,
    routeUsage: async () => ({ usable: true, resumeAt: null }) };
}

it.each(['worker', 'triage', 'verifier'] as const)('refuses frozen excluded providers for a repair %s after global exclusions are cleared', async role => {
  run.config.capabilityRepairExcludedProviders = ['claude'];
  await expect(spawnQueueInstance({ ...config, metadata: { ...config.metadata, planQueueRole: role } }, host(Promise.resolve())))
    .rejects.toThrow(/never auto-pick/);
  expect(instances.createInstance).not.toHaveBeenCalled();
});

it('chooses an allowed worker without probing a frozen excluded provider', async () => {
  run.config.capabilityRepairExcludedProviders = ['claude'];
  run.config.routing = { workers: [{ provider: 'claude' }, { provider: 'codex' }], verifiers: [] };
  const routeUsage = vi.fn(async () => ({ usable: true, resumeAt: null }));
  await spawnQueueInstance(config, { ...host(Promise.resolve()), routeUsage });
  expect(routeUsage).not.toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude' }), expect.anything(), expect.anything());
  expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({ provider: 'codex' }));
});

it('refuses an unresolved automatic worker route rather than losing the repair provider fence', async () => {
  run.config.capabilityRepairExcludedProviders = ['copilot'];
  run.config.routing = { workers: [], verifiers: [] };
  await expect(spawnQueueInstance(config, host(Promise.resolve()))).rejects.toThrow(/fixed provider/);
  expect(instances.createInstance).not.toHaveBeenCalled();
});

it('rechecks the current provider exclusions when checker usage returns', async () => {
  run.config.capabilityRepairExcludedProviders = [];
  let excluded = false;
  await expect(spawnQueueInstance({ ...config, provider: 'codex', metadata: { ...config.metadata, planQueueRole: 'verifier' } }, {
    ...host(Promise.resolve()), isProviderExcluded: () => excluded,
    routeUsage: async () => { excluded = true; return { usable: true, resumeAt: null }; },
  })).rejects.toThrow(/never auto-pick/);
  expect(instances.createInstance).not.toHaveBeenCalled();
});

it.each(['worker', 'triage', 'verifier'] as const)('keeps frozen account restrictions on a repair %s when current rules are loosened', async role => {
  run.config.capabilityRepairAccountRules = {
    never: [{ provider: 'claude', accountId: 'frozen-never' }],
    last: [{ provider: 'claude', accountId: 'frozen-last' }],
  };
  const current: PlanQueueAccountRules = { never: [{ provider: 'claude', accountId: 'new-never' }], last: [] };
  await spawnQueueInstance({ ...config, metadata: { ...config.metadata, planQueueRole: role } },
    { ...host(Promise.resolve()), readAccountRules: () => current });
  expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({
    accountPreferences: { avoid: ['frozen-never', 'new-never'], last: ['frozen-last'] },
  }));
});

it('keeps an inherited use-last account behind a later usable provider at actual usage selection', async () => {
  run.config.capabilityRepairAccountRules = { never: [], last: [{ provider: 'copilot', accountId: 'last-seat' }] };
  run.config.routing = { workers: [{ provider: 'copilot', copilotProfileId: 'last-seat' }, { provider: 'cursor' }], verifiers: [] };
  const deps: PlanQueueRouteUsageDeps = {
    previewAccountRoute: vi.fn(), accountRules: () => ({ never: [], last: [] }), copilotProfileFor: () => null, copilotAccountProblem: async () => null,
    ledger: { getActive: () => null, getParkedSince: () => new Map() }, spawnModel: async () => null,
    quotaEvidence: () => null, providerQuota: () => null, now: () => 1,
  };
  const routeUsage: PlanQueueRouteUsageCheck = (choice, origin, options) => planQueueRouteUsage(choice, origin, options, deps);
  await spawnQueueInstance(config, { ...host(Promise.resolve()), routeUsage });
  expect(instances.createInstance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider: 'cursor' }));
});

it('rechecks changed account rules after an asynchronous usage check', async () => {
  run.config.capabilityRepairAccountRules = { never: [{ provider: 'claude', accountId: 'frozen' }], last: [] };
  let current: PlanQueueAccountRules = { never: [], last: [] };
  const first = deferred<{ usable: boolean; resumeAt: null }>();
  const routeUsage = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ usable: true, resumeAt: null });
  const pending = spawnQueueInstance(config, { ...host(Promise.resolve()), readAccountRules: () => current, routeUsage });
  await vi.waitFor(() => expect(routeUsage).toHaveBeenCalledTimes(1));
  current = { never: [{ provider: 'claude', accountId: 'new' }], last: [] };
  first.resolve({ usable: true, resumeAt: null });
  await pending;
  expect(routeUsage).toHaveBeenCalledTimes(2);
  expect(instances.createInstance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    accountPreferences: { avoid: ['frozen', 'new'], last: [] },
  }));
});

describe('a run a session working on a Linear ticket started', () => {
  it('marks each session from the run\'s own record, without the ticket-run kind', async () => {
    run.config.linearRunSession = true;
    await spawnQueueInstance(config, host(Promise.resolve()));
    const created = vi.mocked(instances.createInstance).mock.calls[0]![0];
    expect(created.metadata).toMatchObject({ linearRunSession: true });
    expect(created.metadata).not.toHaveProperty('planQueueRunKind');
  });

  it('refuses a session on a provider Linear\'s tools cannot be taken from, and starts nothing', async () => {
    run.config.linearRunSession = true;
    run.config.routing = { workers: [{ provider: 'cursor' }], verifiers: [] };
    await expect(spawnQueueInstance(config, host(Promise.resolve())))
      .rejects.toThrow("Cursor can't be used for Linear tickets");
    expect(instances.createInstance).not.toHaveBeenCalled();
  });

  it('refuses the same provider on an ordinary run a Set aside agent owns, whose sessions take its mark', async () => {
    run.config.routing = { workers: [{ provider: 'cursor' }], verifiers: [] };
    vi.mocked(instances.getInstance).mockReturnValue({ id: 'parent', metadata: { planQueueSetAsideFolder: '/queue-test' } } as never);
    await expect(spawnQueueInstance({ ...config, parentId: 'parent' }, host(Promise.resolve())))
      .rejects.toThrow("Cursor can't be used for Linear tickets");
    expect(instances.createInstance).not.toHaveBeenCalled();
  });

  it('starts Claude on an ordinary run a Set aside agent owns', async () => {
    vi.mocked(instances.getInstance).mockReturnValue({ id: 'parent', metadata: { planQueueSetAsideFolder: '/queue-test' } } as never);
    await spawnQueueInstance({ ...config, parentId: 'parent' }, host(Promise.resolve()));
    expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude', parentId: 'parent' }));
  });

  it('marks nothing on an ordinary run', async () => {
    await spawnQueueInstance(config, host(Promise.resolve()));
    expect(vi.mocked(instances.createInstance).mock.calls[0]![0].metadata).not.toHaveProperty('linearRunSession');
  });
});

describe('Plan Queue asynchronous spawn fences', () => {
  it('marks every queue role as unattended without changing its prompt or authority', async () => {
    await spawnQueueInstance(config, host(Promise.resolve()));
    expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ unattended: true, planQueueRole: 'worker' }),
    }));
  });
  it('refuses a run paused while waiting for readiness with the distinct pause error', async () => {
    const ready = deferred<void>();
    const pending = spawnQueueInstance(config, host(ready.promise));
    run = { ...run, status: 'paused' };
    const rejected = expect(pending).rejects.toBeInstanceOf(PlanQueueSpawnRunPaused);
    ready.resolve();
    await rejected;
    expect(instances.createInstance).not.toHaveBeenCalled();
    expect(instances.terminateInstance).not.toHaveBeenCalled();
  });

  it('terminates a session created while Pause was in flight and refuses to publish it', async () => {
    const created = deferred<{ id: string; readyPromise: Promise<void> }>();
    vi.mocked(instances.createInstance).mockReturnValue(created.promise);
    const pending = spawnQueueInstance(config, host(Promise.resolve()));
    await vi.waitFor(() => expect(instances.createInstance).toHaveBeenCalledTimes(1));
    run = { ...run, status: 'paused' };
    const rejected = expect(pending).rejects.toBeInstanceOf(PlanQueueSpawnRunPaused);
    created.resolve({ id: 'late-session', readyPromise: Promise.reject(new Error('adapter stopped')) });
    await rejected;
    expect(instances.terminateInstance).toHaveBeenCalledExactlyOnceWith('late-session', true);
  });

  it('retains the distinct Close all error when its epoch changes before readiness', async () => {
    const ready = deferred<void>();
    const pending = spawnQueueInstance(config, host(ready.promise));
    epoch += 1;
    const rejected = expect(pending).rejects.toBeInstanceOf(PlanQueueSpawnStoppedByUser);
    ready.resolve();
    await rejected;
    expect(instances.createInstance).not.toHaveBeenCalled();
  });

  it('retains the late session ID on a failed pause cleanup so the hold can retry stopping it', async () => {
    const created = deferred<{ id: string }>();
    vi.mocked(instances.createInstance).mockReturnValue(created.promise);
    vi.mocked(instances.terminateInstance).mockRejectedValueOnce(new Error('stop unavailable'));
    const pending = spawnQueueInstance(config, host(Promise.resolve()));
    await vi.waitFor(() => expect(instances.createInstance).toHaveBeenCalledTimes(1));
    run = { ...run, status: 'paused' };
    const rejected = expect(pending).rejects.toMatchObject({ instanceId: 'late-session' });
    created.resolve({ id: 'late-session' });
    await rejected;
    await expect(pending).rejects.toBeInstanceOf(PlanQueueSpawnRunPaused);
    expect(instances.terminateInstance).toHaveBeenCalledExactlyOnceWith('late-session', true);
  });

  it('refuses a checker whose routing signature changed while waiting for readiness', async () => {
    const ready = deferred<void>();
    config = { ...config, provider: 'codex', metadata: { ...config.metadata, planQueueRole: 'verifier', planQueueRouting: JSON.stringify(run.config.routing) } };
    const pending = spawnQueueInstance(config, host(ready.promise));
    run = { ...run, config: { ...run.config, routing: { workers: [{ provider: 'claude' }], verifiers: [{ provider: 'cursor' }] } } };
    const rejected = expect(pending).rejects.toBeInstanceOf(PlanQueueSpawnRoutingChanged);
    ready.resolve();
    await rejected;
    expect(instances.createInstance).not.toHaveBeenCalled();
  });
});


it.each(['triage', 'verifier'] as const)('refuses a legacy %s selection when explicit routing is installed during readiness', async (role) => {
  run = { ...run, config: { ...run.config, routing: undefined } };
  const ready = deferred<void>();
  config = { ...config, provider: 'codex', allowedAccountProfileIds: ['old-account'], metadata: {
    ...config.metadata, planQueueRole: role, planQueueRouting: JSON.stringify(run.config.routing),
    ...(role === 'triage' ? { planQueueTriageRetry: true } : {}),
  } };
  const pending = spawnQueueInstance(config, host(ready.promise));
  run = { ...run, config: { ...run.config, routing: { workers: [{ provider: 'claude' }], verifiers: [{ provider: 'cursor' }] } } };
  const rejected = expect(pending).rejects.toBeInstanceOf(PlanQueueSpawnRoutingChanged);
  ready.resolve();
  await rejected;
  expect(instances.createInstance).not.toHaveBeenCalled();
});


it('retains Close all identity and cleanup ownership when it overtakes Pause during creation', async () => {
  const created = deferred<{ id: string }>();
  vi.mocked(instances.createInstance).mockReturnValue(created.promise);
  const stopError = new Error('Close all cleanup failed');
  vi.mocked(instances.terminateInstance).mockRejectedValueOnce(stopError);
  const pending = spawnQueueInstance(config, host(Promise.resolve()));
  await vi.waitFor(() => expect(instances.createInstance).toHaveBeenCalledTimes(1));
  run = { ...run, status: 'paused' };
  epoch += 1;
  const rejected = expect(pending).rejects.toMatchObject({ instanceId: 'late-close-session', cause: stopError });
  created.resolve({ id: 'late-close-session' });
  await rejected;
  await expect(pending).rejects.toBeInstanceOf(PlanQueueSpawnStoppedByUser);
  expect(instances.terminateInstance).toHaveBeenCalledExactlyOnceWith('late-close-session', true);
});

describe('ranked worker choices at spawn', () => {
  const twoChoices = { workers: [{ provider: 'claude', model: 'claude-opus-5' }, { provider: 'codex', model: 'gpt-6.1-sol', accountProfileIds: ['pro-2'] }], verifiers: [] };

  it('starts the worker on the first choice with usage left', async () => {
    run = { ...run, config: { ...run.config, routing: twoChoices } };
    const routeUsage = vi.fn(async (choice: { provider: string }) => ({ usable: choice.provider !== 'claude', resumeAt: null }));
    await spawnQueueInstance(config, { ...host(Promise.resolve()), routeUsage });
    // Two to rank the choices, then the chosen route's own check before it starts.
    expect(routeUsage).toHaveBeenCalledTimes(3);
    expect(routeUsage).toHaveBeenLastCalledWith({ provider: 'codex', model: 'gpt-6.1-sol', accountProfileIds: ['pro-2'] }, 'automation', { allowLast: true, workingDirectory: '/queue-test' });
    expect(instances.createInstance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      provider: 'codex', modelOverride: 'gpt-6.1-sol', allowedAccountProfileIds: ['pro-2'], accountRouteOrigin: 'automation',
    }));
  });

  it('never starts a worker whose only choice has no usage left', async () => {
    const resumeAt = Date.UTC(2026, 10, 2, 6, 7);
    const routeUsage = vi.fn(async () => ({ usable: false, resumeAt }));
    const refused = await spawnQueueInstance(config, { ...host(Promise.resolve()), routeUsage }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PlanQueueSpawnOutOfUsage);
    expect((refused as PlanQueueSpawnOutOfUsage).resumeAt).toBe(resumeAt);
    expect((refused as PlanQueueSpawnOutOfUsage).noAccount).toBe(false);
    expect((refused as Error).message).toMatch(/^claude has no usage left until /);
    expect(routeUsage).toHaveBeenCalledExactlyOnceWith({ provider: 'claude' }, 'automation', { allowLast: true, workingDirectory: '/queue-test' });
    expect(instances.createInstance).not.toHaveBeenCalled();
  });

  it('says why when no account can start the worker, without calling it a usage limit', async () => {
    const blocked = 'None of the Claude accounts this session is limited to exist any more. Start it again with accounts that exist.';
    const refused = await spawnQueueInstance(config, { ...host(Promise.resolve()), routeUsage: async () => ({ usable: false, resumeAt: null, blocked }) })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PlanQueueSpawnOutOfUsage);
    expect(refused).toMatchObject({ noAccount: true, resumeAt: null, message: `claude cannot start. ${blocked}` });
    expect(instances.createInstance).not.toHaveBeenCalled();
  });

  it('never starts a worker when no choice has usage left', async () => {
    run = { ...run, config: { ...run.config, routing: twoChoices } };
    await expect(spawnQueueInstance(config, { ...host(Promise.resolve()), routeUsage: async () => ({ usable: false, resumeAt: null }) }))
      .rejects.toThrow('claude (claude-opus-5) has no usage left');
    expect(instances.createInstance).not.toHaveBeenCalled();
  });

  it('never starts a checker on a route with no usage left', async () => {
    const checker: InstanceCreateConfig = { workingDirectory: '/queue-test', provider: 'codex', modelOverride: 'gpt-6.1-sol',
      metadata: { planQueueRunId: run.id, planQueueRole: 'verifier', planQueueRouting: JSON.stringify(run.config.routing) } };
    const routeUsage = vi.fn(async () => ({ usable: false, resumeAt: null }));
    await expect(spawnQueueInstance(checker, { ...host(Promise.resolve()), routeUsage })).rejects.toBeInstanceOf(PlanQueueSpawnOutOfUsage);
    expect(routeUsage).toHaveBeenCalledExactlyOnceWith({ provider: 'codex', model: 'gpt-6.1-sol' }, 'verification', { allowLast: true, workingDirectory: '/queue-test' });
    expect(instances.createInstance).not.toHaveBeenCalled();
  });

  it('chooses again from the new list when James changes routing during the usage check', async () => {
    run = { ...run, config: { ...run.config, routing: twoChoices } };
    const first = deferred<{ usable: boolean; resumeAt: number | null }>();
    const routeUsage = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({ usable: true, resumeAt: null });
    const pending = spawnQueueInstance(config, { ...host(Promise.resolve()), routeUsage });
    await vi.waitFor(() => expect(routeUsage).toHaveBeenCalledTimes(1));
    run = { ...run, config: { ...run.config, routing: { workers: [{ provider: 'cursor' }, { provider: 'claude' }], verifiers: [] } } };
    first.resolve({ usable: true, resumeAt: null });
    await pending;
    expect(instances.createInstance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider: 'cursor' }));
  });

  it('refuses the spawn when the run is paused during the usage check', async () => {
    run = { ...run, config: { ...run.config, routing: twoChoices } };
    const check = deferred<{ usable: boolean; resumeAt: number | null }>();
    const pending = spawnQueueInstance(config, { ...host(Promise.resolve()), routeUsage: () => check.promise });
    run = { ...run, status: 'paused' };
    const rejected = expect(pending).rejects.toBeInstanceOf(PlanQueueSpawnRunPaused);
    check.resolve({ usable: true, resumeAt: null });
    await rejected;
    expect(instances.createInstance).not.toHaveBeenCalled();
  });

  it('skips a worker choice since added to the never-auto-pick list without checking its usage', async () => {
    run = { ...run, config: { ...run.config, routing: { workers: [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'cursor' }], verifiers: [] } } };
    const routeUsage = vi.fn(async () => ({ usable: true, resumeAt: null }));
    await spawnQueueInstance(config, { ...host(Promise.resolve()), readAccountRules: () => ({ never: [], last: [] }), isProviderExcluded: (provider: string) => provider === 'claude', routeUsage });
    expect(routeUsage).toHaveBeenCalledTimes(2);
    expect(routeUsage).toHaveBeenNthCalledWith(1, { provider: 'codex' }, 'automation', { allowLast: false, workingDirectory: '/queue-test' });
    expect(routeUsage).not.toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude' }), expect.anything(), expect.anything());
    expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({ provider: 'codex' }));
  });
});

describe('worker conversation continuity', () => {
  const session = { provider: 'claude', model: 'model', accountProfileId: 'account', providerSessionId: 'conversation', workingDirectory: '/queue-test', recordedAt: 1 };
  const item = () => newPlanQueueItem('item', 'run', '/repo/plan.md', 1, { workerSession: session });
  const route = { workingDirectory: '/queue-test', provider: 'claude' as const, modelOverride: 'model', allowedAccountProfileIds: ['account'] };
  it('requires provider, model, account and checkout to match', () => {
    expect(continuableWorkerSession(item(), route)).toEqual(session);
    expect(continuableWorkerSession(item(), { ...route, provider: 'codex' })).toBeNull();
    expect(continuableWorkerSession(item(), { ...route, modelOverride: 'other' })).toBeNull();
    expect(continuableWorkerSession(item(), { ...route, allowedAccountProfileIds: ['other'] })).toBeNull();
    expect(continuableWorkerSession(item(), { ...route, workingDirectory: '/other' })).toBeNull();
    expect(continuableWorkerSession(null, route)).toBeNull();
    expect(continuableWorkerSession({ ...item(), workerSession: { ...session, accountProfileId: null } }, { ...route, allowedAccountProfileIds: undefined })).not.toBeNull();
  });
  it('pins a matching session and uses its short continuation prompt', async () => {
    run.config.routing = { workers: [{ provider: 'claude', model: 'model', accountProfileIds: ['account', 'other'] }], verifiers: [] };
    const result = await spawnQueueInstance({ ...config, initialPrompt: 'full resume', metadata: { ...config.metadata, planQueueItemId: 'item', planQueueContinuePrompt: 'short continue' } },
      { ...host(Promise.resolve()), getItem: item });
    expect(result.queueResumed).toBe(true);
    expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'conversation', resume: true, initialPrompt: 'short continue', allowedAccountProfileIds: ['account'] }));
  });
  it('reopens the conversation on the account it ran on, so account routing checks that account (LT-1316)', async () => {
    run.config.routing = { workers: [{ provider: 'claude', model: 'model', accountProfileIds: ['account', 'other'] }], verifiers: [] };
    await spawnQueueInstance({ ...config, metadata: { ...config.metadata, planQueueItemId: 'item' } }, { ...host(Promise.resolve()), getItem: item });
    expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({ resume: true, accountProfileId: 'account' }));
  });
  it('does not name a pool account for a resumed worker with no recorded account', async () => {
    run.config.routing = { workers: [{ provider: 'claude', model: 'model' }], verifiers: [] };
    await spawnQueueInstance({ ...config, metadata: { ...config.metadata, planQueueItemId: 'item' } },
      { ...host(Promise.resolve()), getItem: () => newPlanQueueItem('item', 'run', '/repo/plan.md', 1, { workerSession: { ...session, accountProfileId: null } }) });
    const resumed = vi.mocked(instances.createInstance).mock.calls[0]?.[0];
    expect(resumed).toEqual(expect.objectContaining({ resume: true }));
    expect(resumed).not.toHaveProperty('accountProfileId');
  });
  it('clears a rejected conversation and retries exactly once with the full prompt', async () => {
    run.config.routing = { workers: [{ provider: 'claude', model: 'model', accountProfileIds: ['account'] }], verifiers: [] };
    vi.mocked(instances.createInstance).mockRejectedValueOnce(new Error('conversation missing'));
    const clearWorkerSession = vi.fn();
    await spawnQueueInstance({ ...config, initialPrompt: 'full resume', metadata: { ...config.metadata, planQueueItemId: 'item', planQueueContinuePrompt: 'short continue' } },
      { ...host(Promise.resolve()), getItem: item, clearWorkerSession });
    expect(clearWorkerSession).toHaveBeenCalledWith('item');
    expect(instances.createInstance).toHaveBeenCalledTimes(2);
    expect(vi.mocked(instances.createInstance).mock.calls[1][0]).toMatchObject({ initialPrompt: 'full resume' });
    expect(vi.mocked(instances.createInstance).mock.calls[1][0].sessionId).toBeUndefined();
  });

  it('refreshes account restrictions before retrying a conversation that failed to reopen', async () => {
    run.config.routing = { workers: [{ provider: 'claude', model: 'model', accountProfileIds: ['account'] }], verifiers: [] };
    run.config.capabilityRepairAccountRules = { never: [{ provider: 'claude', accountId: 'frozen' }], last: [] };
    let current: PlanQueueAccountRules = { never: [], last: [] };
    vi.mocked(instances.createInstance).mockImplementationOnce(async () => {
      current = { never: [{ provider: 'claude', accountId: 'account' }], last: [] };
      throw new Error('conversation missing');
    });
    await spawnQueueInstance({ ...config, metadata: { ...config.metadata, planQueueItemId: 'item' } },
      { ...host(Promise.resolve()), getItem: item, readAccountRules: () => current });
    expect(vi.mocked(instances.createInstance).mock.calls[1][0].accountPreferences).toEqual({ avoid: ['frozen', 'account'], last: [] });
  });
});

it('starts a job that has a saved move on its saved worker, and the usage check and the start both use it', async () => {
  run.config.routing = { workers: [{ provider: 'claude' }], verifiers: [] };
  const moved = { ...newPlanQueueItem('item', run.id, '/queue-test/a_plan.md', 1), usageMove: { worker: { provider: 'codex', model: 'gpt-6.1-sol' } } };
  const routeUsage = vi.fn(async () => ({ usable: true, resumeAt: null }));
  const movedHost = { ...host(Promise.resolve()), getItem: () => moved, routeUsage };
  await spawnQueueInstance({ ...config, metadata: { ...config.metadata, planQueueItemId: 'item' } }, movedHost);
  expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({ provider: 'codex', modelOverride: 'gpt-6.1-sol' }));
  expect(routeUsage).toHaveBeenCalledWith(expect.objectContaining({ provider: 'codex' }), 'automation', expect.anything());
  expect(routeUsage).not.toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude' }), expect.anything(), expect.anything());
  // Out of usage on the new provider: the wait names that provider, so the next move leaves it.
  routeUsage.mockResolvedValue({ usable: false, resumeAt: null });
  await expect(spawnQueueInstance({ ...config, metadata: { ...config.metadata, planQueueItemId: 'item' } }, movedHost)).rejects.toMatchObject({ provider: 'codex' });
});

describe('a scripted checker of a test queue run', () => {
  const scripted = { verdict: { verdict: 'PASS' }, folder: '/profile/queue-fixtures/f/scripted-checker' };
  const verifier = (): InstanceCreateConfig => ({ ...config, metadata: { ...config.metadata, planQueueRole: 'verifier', planQueueItemId: 'item', planQueueRouting: JSON.stringify(run.config.routing) } });
  const reportVerdict = vi.fn();

  beforeEach(() => {
    vi.mocked(scriptedCheckerForRun).mockReset().mockReturnValue(null);
    vi.mocked(startScriptedChecker).mockReset().mockResolvedValue({ id: 'stand-in' });
    reportVerdict.mockReset();
  });

  it('starts the stand-in in place of the real checker, choosing and checking no provider', async () => {
    vi.mocked(scriptedCheckerForRun).mockReturnValue(scripted as never);
    const routeUsage = vi.fn(async () => ({ usable: true, resumeAt: null }));
    const result = await spawnQueueInstance(verifier(), { ...host(Promise.resolve()), routeUsage, reportVerdict });
    expect(result).toEqual({ id: 'stand-in' });
    expect(scriptedCheckerForRun).toHaveBeenCalledWith(run);
    expect(startScriptedChecker).toHaveBeenCalledWith({ instances, reportVerdict }, scripted, verifier());
    expect(routeUsage).not.toHaveBeenCalled();
    expect(instances.createInstance).not.toHaveBeenCalled();
  });

  it('is asked about only for a checker: a worker, or a triage session, of the same run takes the ordinary path', async () => {
    vi.mocked(scriptedCheckerForRun).mockReturnValue(scripted as never);
    run.config.routing = { workers: [{ provider: 'claude' }], verifiers: [{ provider: 'codex' }] };
    await spawnQueueInstance(config, { ...host(Promise.resolve()), reportVerdict });
    expect(scriptedCheckerForRun).not.toHaveBeenCalled();
    expect(startScriptedChecker).not.toHaveBeenCalled();
    expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude' }));
  });

  it('leaves a checker of any other run on the real path', async () => {
    run.config.routing = { workers: [{ provider: 'claude' }], verifiers: [{ provider: 'codex' }] };
    await spawnQueueInstance(verifier(), { ...host(Promise.resolve()), reportVerdict });
    expect(startScriptedChecker).not.toHaveBeenCalled();
    expect(instances.createInstance).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ planQueueRole: 'verifier' }) }));
  });

  it('stops the stand-in and says so when the run is paused while it is being made, like any session', async () => {
    vi.mocked(scriptedCheckerForRun).mockReturnValue(scripted as never);
    vi.mocked(startScriptedChecker).mockImplementationOnce(async () => { run = { ...run, status: 'paused' }; return { id: 'stand-in' }; });
    await expect(spawnQueueInstance(verifier(), { ...host(Promise.resolve()), reportVerdict })).rejects.toBeInstanceOf(PlanQueueSpawnRunPaused);
    expect(instances.terminateInstance).toHaveBeenCalledWith('stand-in', true);
  });

  it('refuses to start one when the host has no verdict tool to give it', async () => {
    vi.mocked(scriptedCheckerForRun).mockReturnValue(scripted as never);
    await expect(spawnQueueInstance(verifier(), host(Promise.resolve()))).rejects.toThrow(/verdict tool/);
    expect(startScriptedChecker).not.toHaveBeenCalled();
    expect(instances.createInstance).not.toHaveBeenCalled();
  });
});
