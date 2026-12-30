/**
 * RuntimeReconciler.applyRuntimeChange — session-continuity invariants.
 *
 * Regression coverage for LT-008: a yolo-only toggle on a conversation-bearing
 * Claude session resolves to `native-resume-fork`, and the reconciler used to
 * mint the fork's TARGET id itself and hand it to the adapter as the resume
 * SOURCE. No transcript exists for an id the CLI has never minted, so the
 * adapter silently skipped `--resume`, the health probe found no proof, and a
 * perfectly live session was torn down (`Illegal transition: error → busy`).
 *
 * Also covers the second half of LT-008: the runtime-change path collapsed an
 * `inconclusive` resume-health verdict to "destroy the session", where the
 * recovery path deliberately keeps it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { CliAdapter, UnifiedSpawnOptions } from '../../cli/adapters/adapter-factory';
import type { RtkSpawnConfig } from '../../cli/rtk/rtk-rollout';
import type { DesiredRuntime, Instance } from '../../../shared/types/instance.types';
import type { RuntimeReconcilerDeps } from './runtime-reconciler.types';
import { TestAcpCliAdapter, createInitializedAgentHarness } from '../../cli/adapters/acp-cli-adapter.test-helpers';
import { ProviderAccountBindingService } from '../../providers/account-pool/provider-account-binding-service';
import { ProviderAccountRoutingService, _resetProviderAccountRoutingServiceForTesting } from '../../providers/account-pool/provider-account-routing-service';
import { getCopilotAccountRoutingService } from '../../providers/copilot/copilot-account-routing-service';
import { DesiredRuntimeQueue } from './desired-runtime-queue';
import { InstanceStateManager } from '../instance-state';
import type { BatchUpdatePayload } from '../../../shared/types/ipc.types';

const { mockContinuity, mockSessionMutex, mockProcessKill } = vi.hoisted(() => ({
  mockProcessKill: vi.fn(() => false),
  mockContinuity: {
    writeThroughIdentityLocked: vi.fn().mockResolvedValue(undefined),
    updateState: vi.fn().mockResolvedValue(undefined),
    takeStoppedHelpers: vi.fn(async () => null),
  },
  mockSessionMutex: {
    acquire: vi.fn().mockResolvedValue(() => {}),
    getLockInfo: vi.fn(() => null),
  },
}));

vi.mock('../../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../cli/adapters/base-cli-process-utils', () => ({ killProcessGroup: mockProcessKill }));
vi.mock('../../session/session-mutex', () => ({
  getSessionMutex: vi.fn(() => mockSessionMutex),
}));
vi.mock('../../session/session-continuity', () => ({
  getSessionContinuityManager: vi.fn(() => mockContinuity),
  getSessionContinuityManagerIfInitialized: vi.fn(() => mockContinuity),
}));
vi.mock('./create-validation-helpers', () => ({
  getKnownModelsForCli: vi.fn().mockResolvedValue(['sonnet', 'opus']),
}));
const accountPool = vi.hoisted(() => ({ continuation: 'shared-store' as 'shared-store' | 'replay' }));
vi.mock('../../providers/account-pool/provider-account-store', () => ({
  getProviderAccountStore: () => ({
    getPoolPolicy: () => ({ continuation: accountPool.continuation }),
    getProfile: (provider: string, id: string) => ({
      id, provider, label: id === 'legacy' ? 'Existing Claude account' : `Max ${id}`,
      expectedIdentity: null, expectedAccountKey: null, planLabel: null, priority: 0,
      enabled: true, automationPolicy: 'allow-routed', isLegacy: id === 'legacy',
      ...(provider === 'opencode' ? { region: 'ams' } : {}), createdAt: 1, updatedAt: 1,
    }),
  }),
}));
vi.mock('../../../shared/utils/id-generator', () => ({
  generateId: vi.fn(() => 'minted-fork-id'),
}));

import { RuntimeReconciler } from './runtime-reconciler';
import { applyInstanceSpawnPolicy } from './instance-spawn-policy';
import { getKnownModelsForCli } from './create-validation-helpers';
import * as providerSwap from './model-change-provider-swap';
import {
  AdapterOnLoanError,
  beginAdapterLoan,
  endAdapterLoan,
  isAdapterOnLoan,
  isRuntimeChangeInFlight,
  onAdapterLoanReleased,
  waitForRuntimeChange,
  type AdapterLoan,
  _resetAdapterLoansForTesting,
} from './adapter-loan-registry';

const LIVE_SESSION_ID = 'live-claude-session';

beforeEach(() => _resetProviderAccountRoutingServiceForTesting(new ProviderAccountRoutingService({
  bindingService: new ProviderAccountBindingService({
    readOpenCodeAuthList: async () => '┌  Credentials\n●  aio-mimo-b api\n└  1 credentials\n',
  }),
})));
afterEach(() => _resetProviderAccountRoutingServiceForTesting());

function makeAdapter(spawnResult = 42): CliAdapter {
  const adapter = new EventEmitter() as EventEmitter & Record<string, unknown>;
  adapter['spawn'] = vi.fn().mockResolvedValue(spawnResult);
  adapter['terminate'] = vi.fn().mockResolvedValue(undefined);
  adapter['sendInput'] = vi.fn().mockResolvedValue(undefined);
  adapter['queueNextPromptContext'] = vi.fn();
  return adapter as unknown as CliAdapter;
}

function makeInstance(overrides: Partial<Instance> = {}): Instance {
  return {
    id: 'inst-1',
    status: 'idle',
    provider: 'claude',
    currentModel: 'sonnet',
    sessionId: LIVE_SESSION_ID,
    yoloMode: false,
    workingDirectory: '/tmp/aio-lt',
    executionLocation: { type: 'local' },
    // A real conversation is what makes the fork path reachable at all.
    outputBuffer: [
      { type: 'user', content: 'hello' },
      { type: 'assistant', content: 'hi' },
    ],
    contextUsage: { used: 0, total: 200000, percentage: 0 },
    ...overrides,
  } as unknown as Instance;
}

interface Harness {
  reconciler: RuntimeReconciler;
  instance: Instance;
  createCalls: Array<{ options: Record<string, unknown> }>;
  deleteAdapter: ReturnType<typeof vi.fn>;
  deps: {
    evaluateResumeHealth: ReturnType<typeof vi.fn>;
    transitionState: ReturnType<typeof vi.fn>;
    buildFallbackHistory: ReturnType<typeof vi.fn>;
    holdContinuityUntilAnswered: ReturnType<typeof vi.fn>;
    emitSystemNotice: ReturnType<typeof vi.fn>;
    emitModelSelectionDegradation: ReturnType<typeof vi.fn>;
  };
}

function makeHarness(
  instance: Instance,
  adapters: CliAdapter[],
  opts: {
    noAdapter?: boolean;
    getAdapter?: () => CliAdapter | undefined;
    assertLocalModelRuntimeAvailable?: () => Promise<void>;
  } = {},
): Harness {
  let adapterIndex = 0;
  const deleteAdapter = vi.fn();
  const createCalls: Array<{ options: Record<string, unknown> }> = [];
  const deps = {
    evaluateResumeHealth: vi.fn().mockResolvedValue('healthy'),
    transitionState: vi.fn((inst: Instance, status: string) => {
      (inst as unknown as { status: string }).status = status;
    }),
    buildFallbackHistory: vi.fn().mockResolvedValue('fallback history'),
    holdContinuityUntilAnswered: vi.fn(),
    emitSystemNotice: vi.fn(),
    emitModelSelectionDegradation: vi.fn(),
  };
  const reconciler = new RuntimeReconciler({
    getInstance: () => instance,
    getAdapter: opts.getAdapter ?? (() => (opts.noAdapter ? undefined : makeAdapter())),
    setAdapter: vi.fn(),
    deleteAdapter,
    setupAdapterEvents: vi.fn(),
    transitionState: deps.transitionState,
    resolveCliTypeForInstance: async () => instance.provider,
    // Claude: resumable and forkable — the exact shape that triggered LT-008.
    getAdapterRuntimeCapabilities: () => ({ supportsResume: true, supportsForkSession: true }),
    assertLocalModelRuntimeAvailable: opts.assertLocalModelRuntimeAvailable ?? vi.fn(),
    residentClaudeForSpawn: () => false,
    createRuntimeAdapter: (_cliType: unknown, options: Record<string, unknown>) => {
      createCalls.push({ options });
      const adapter = adapters[Math.min(adapterIndex, adapters.length - 1)];
      adapterIndex += 1;
      return adapter;
    },
    evaluateResumeHealth: deps.evaluateResumeHealth,
    // Kept so the pre-fix source (which collapsed the three-way verdict to a
    // boolean here) is exercised faithfully when this spec is used as a
    // negative control, rather than failing on an undefined dep.
    waitForResumeHealth: vi.fn(async () => (await deps.evaluateResumeHealth()) === 'healthy'),
    waitForInputReadinessBoundary: vi.fn().mockResolvedValue(undefined),
    prepareStatusForAdapterInput: vi.fn(),
    buildReplayContinuityMessage: () => 'replay preamble',
    buildFallbackHistory: deps.buildFallbackHistory,
    swapSystemPrompt: async (_instance: unknown, agent: { systemPrompt: string }) => ({ systemPrompt: agent.systemPrompt }),
    holdContinuityUntilAnswered: deps.holdContinuityUntilAnswered,
    emitModelSelectionDegradation: deps.emitModelSelectionDegradation,
    emitSystemNotice: deps.emitSystemNotice,
    emitRuntimeChanged: vi.fn(),
    emitYoloToggled: vi.fn(),
    getSettings: () => ({ defaultCli: 'claude' }),
    spawnConfigBuilder: {
      getMcpConfig: () => undefined,
      getChromeDevtoolsMcpOptions: () => undefined,
      getBrowserGatewayMcpOptions: () => undefined,
      getPermissionHookPath: () => undefined,
      getRtkSpawnConfig: () => undefined,
    },
    queueUpdate: vi.fn(),
  } as unknown as RuntimeReconcilerDeps);
  return { reconciler, instance, createCalls, deps, deleteAdapter };
}

/** A pure permission-posture flip — the toggleYoloMode path. */
function yoloOnly(yoloMode: boolean): DesiredRuntime {
  return { provider: 'claude', yoloMode } as unknown as DesiredRuntime;
}

/**
 * A harness whose pre-teardown await lets a loop claim the adapter mid-flight —
 * standing in for the real cold-cache CLI probe on a provider swap, which takes
 * seconds and is the window the entry-time loan check cannot cover on its own.
 */
function makeHarnessWithLateLoan(instance: Instance): Harness {
  return makeHarness(instance, [makeAdapter()], {
    assertLocalModelRuntimeAvailable: async () => {
      await Promise.resolve();
      beginAdapterLoan('inst-1', 'loop-late');
    },
  });
}

/** A change carrying a local-model target, so the pre-teardown await runs. */
function localModelChange(): DesiredRuntime {
  return {
    provider: 'claude',
    modelRuntimeTarget: {
      kind: 'local-model',
      source: 'this-device',
      endpointProvider: 'ollama',
      endpointId: 'ollama',
      modelId: 'qwen',
      selectorId: 'lm://this-device/ollama/ollama/qwen',
    },
  } as unknown as DesiredRuntime;
}

describe('RuntimeReconciler.applyRuntimeChange — RTK trial attribution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(() => {});
    _resetAdapterLoansForTesting();
  });
  afterEach(() => _resetAdapterLoansForTesting());

  const trialConfig = (arm: 'on' | 'off'): RtkSpawnConfig => ({
    enabled: true,
    binaryPath: '/example/rtk',
    ...(arm === 'on' ? { yoloHookPath: '/example/rtk-hook' } : {}),
    rtkArm: arm,
    rtkTrialEligible: true,
    rtkTrialKey: 'inst-1',
  });

  // The trial key is the instance id (plan 18b item 4), so the stub answers only
  // for that key: a call that passes nothing or another id gets no RTK config.
  function configureTrial(harness: Harness, arm: 'on' | 'off') {
    const deps = (harness.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
    const getRtkSpawnConfig = vi.fn((key?: string) => key === harness.instance.id ? trialConfig(arm) : undefined);
    deps.spawnConfigBuilder.getRtkSpawnConfig = getRtkSpawnConfig;
    return getRtkSpawnConfig;
  }

  it.each(['on', 'off'] as const)('keeps the %s arm on a local Claude auto-approve respawn', async arm => {
    const harness = makeHarness(makeInstance({ yoloMode: true }), [makeAdapter(), makeAdapter()]);
    const getRtkSpawnConfig = configureTrial(harness, arm);

    await harness.reconciler.applyRuntimeChange('inst-1', { provider: 'claude', model: 'opus' });
    expect(getRtkSpawnConfig).toHaveBeenCalledWith('inst-1');
    expect(harness.createCalls[0].options['rtk']).toMatchObject({ rtkArm: arm, rtkTrialKey: 'inst-1' });
    expect(harness.instance.metadata).toMatchObject({ rtkArm: arm, rtkTrialEligible: true, rtkTrialKey: 'inst-1' });

    await harness.reconciler.applyRuntimeChange('inst-1', { provider: 'claude', model: 'sonnet' });
    expect(harness.instance.metadata).toMatchObject({ rtkArm: arm, rtkTrialEligible: true, rtkTrialKey: 'inst-1' });
  });

  it('uses the resolved CLI type and clears stale eligibility when it is not Claude', async () => {
    const harness = makeHarness(makeInstance({ yoloMode: true, metadata: { rtkArm: 'on', rtkTrialEligible: true, rtkTrialKey: 'inst-1' } }), [makeAdapter()]);
    configureTrial(harness, 'on');
    const deps = (harness.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
    deps.resolveCliTypeForInstance = async () => 'codex';

    await harness.reconciler.applyRuntimeChange('inst-1', { provider: 'claude', model: 'opus' });

    expect(harness.instance.metadata?.['rtkArm']).toBeUndefined();
    expect(harness.instance.metadata?.['rtkTrialEligible']).toBeUndefined();
  });

  it('clears the Claude trial stamp on a provider swap', async () => {
    const available = vi.spyOn(providerSwap, 'assertSwapTargetCliAvailable').mockResolvedValue(undefined);
    const harness = makeHarness(makeInstance({
      yoloMode: true,
      metadata: { rtkArm: 'on', rtkTrialEligible: true, rtkTrialKey: 'inst-1' },
    }), [makeAdapter()]);
    configureTrial(harness, 'on');
    try {
      await harness.reconciler.applyRuntimeChange('inst-1', { provider: 'codex' });
      expect(harness.instance.provider).toBe('codex');
      expect(harness.instance.metadata?.['rtkArm']).toBeUndefined();
      expect(harness.instance.metadata?.['rtkTrialEligible']).toBeUndefined();
    } finally {
      available.mockRestore();
    }
  });

  it('clears stale eligibility when permission mode changes or execution is remote', async () => {
    for (const executionLocation of [{ type: 'local' }, { type: 'remote', nodeId: 'example-node' }] as const) {
      const harness = makeHarness(makeInstance({
        yoloMode: true,
        executionLocation,
        metadata: { rtkArm: 'on', rtkTrialEligible: true, rtkTrialKey: 'inst-1' },
      }), [makeAdapter()]);
      configureTrial(harness, 'on');

      await harness.reconciler.applyRuntimeChange('inst-1', executionLocation.type === 'local'
        ? yoloOnly(false) : { provider: 'claude', model: 'opus' });

      expect(harness.instance.metadata?.['rtkArm']).toBeUndefined();
      expect(harness.instance.metadata?.['rtkTrialEligible']).toBeUndefined();
    }
  });
});

describe('RuntimeReconciler.applyRuntimeChange — resident Claude live switch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(() => {});
    _resetAdapterLoansForTesting();
  });
  afterEach(() => _resetAdapterLoansForTesting());

  it.each([
    [{ provider: 'claude', model: 'opus' }, { model: 'opus' }],
    [{ provider: 'claude', reasoningEffort: 'low' }, { effort: 'low' }],
  ] as const)('applies %o in place without respawning or sending a model turn', async (desired, change) => {
    const live = Object.assign(makeAdapter(), {
      applyLiveRuntime: vi.fn().mockResolvedValue({ ok: true }),
      getAdapterCapabilities: () => ({ residentSession: true }),
    });
    const instance = makeInstance({ processId: 41, reasoningEffort: 'high' });
    const harness = makeHarness(instance, [makeAdapter()], { getAdapter: () => live });

    await harness.reconciler.applyRuntimeChange('inst-1', desired);

    expect(live.applyLiveRuntime).toHaveBeenCalledWith(change);
    expect(live.terminate).not.toHaveBeenCalled();
    expect(live.sendInput).not.toHaveBeenCalled();
    expect(harness.deleteAdapter).not.toHaveBeenCalled();
    expect(harness.createCalls).toHaveLength(0);
    expect(instance.sessionId).toBe(LIVE_SESSION_ID);
    expect(instance.processId).toBe(41);
    expect(instance.status).toBe('idle');
    expect(harness.deps.emitSystemNotice).toHaveBeenCalledWith(instance, expect.stringContaining('in place'), expect.anything());
  });

  it('falls back to replay after the live control request refuses the model', async () => {
    const live = Object.assign(makeAdapter(), {
      applyLiveRuntime: vi.fn().mockResolvedValue({ ok: false, reason: 'mismatch' }),
      getAdapterCapabilities: () => ({ residentSession: true }),
    });
    const harness = makeHarness(makeInstance(), [makeAdapter()], { getAdapter: () => live });

    await harness.reconciler.applyRuntimeChange('inst-1', { provider: 'claude', model: 'opus' });

    expect(live.applyLiveRuntime).toHaveBeenCalledWith({ model: 'opus' });
    expect(live.terminate).toHaveBeenCalledWith(true);
    expect(harness.createCalls).toHaveLength(1);
    expect(harness.createCalls[0].options).toMatchObject({ model: 'opus', resume: false });
    expect(harness.instance.sessionId).not.toBe(LIVE_SESSION_ID);
    expect(harness.deps.emitSystemNotice.mock.calls.some(([, text]) => String(text).includes('restarted this session'))).toBe(true);
  });
});

describe('RuntimeReconciler.applyRuntimeChange — fork resume source (LT-008)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(() => {});
    mockContinuity.writeThroughIdentityLocked.mockResolvedValue(undefined);
    mockContinuity.updateState.mockResolvedValue(undefined);
  });

  it('resumes FROM the live session id when forking, not from the newly minted target id', async () => {
    const { reconciler, createCalls } = makeHarness(makeInstance(), [makeAdapter()]);

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(createCalls).toHaveLength(1);
    const spawned = createCalls[0].options;
    expect(spawned['resume']).toBe(true);
    expect(spawned['forkSession']).toBe(true);
    // The regression: this was 'minted-fork-id', an id the CLI has never seen,
    // so the adapter skipped --resume and the session was destroyed.
    expect(spawned['sessionId']).toBe(LIVE_SESSION_ID);
  });

  it('still advances instance.sessionId to the forked id (the CLI re-adopts the authoritative one)', async () => {
    const { reconciler, instance } = makeHarness(makeInstance(), [makeAdapter()]);

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(instance.sessionId).toBe('minted-fork-id');
  });

  it('keeps the live session and never enters error on a yolo toggle', async () => {
    const { reconciler, instance, createCalls } = makeHarness(makeInstance(), [makeAdapter(77)]);

    const result = await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(result.yoloMode).toBe(true);
    expect(result.status).toBe('idle');
    expect(instance.processId).toBe(77);
    // No fresh-fallback adapter was ever needed.
    expect(createCalls).toHaveLength(1);
  });

  it('passes the same id through when resuming without a fork', async () => {
    const { reconciler, createCalls } = makeHarness(makeInstance(), [makeAdapter()]);
    // A provider whose adapter resumes in place rather than forking.
    (reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps.getAdapterRuntimeCapabilities =
      () => ({ supportsResume: true, supportsForkSession: false });

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(createCalls[0].options['forkSession']).toBe(false);
    expect(createCalls[0].options['sessionId']).toBe(LIVE_SESSION_ID);
  });

  it('does not resume a session the provider has not stored yet', async () => {
    const { reconciler, createCalls } = makeHarness(makeInstance({ providerSessionPersisted: false } as Partial<Instance>), [makeAdapter()]);
    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));
    expect(createCalls[0].options).toMatchObject({ resume: false, forkSession: false });
  });
});

describe('RuntimeReconciler — captured instance ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(vi.fn());
    _resetAdapterLoansForTesting();
    accountPool.continuation = 'shared-store';
  });
  afterEach(() => { _resetAdapterLoansForTesting(); vi.useRealTimers(); });

  it.each([
    ['immediate', 'in-place'], ['deferred', 'in-place'],
    ['immediate', 'respawn'], ['deferred', 'respawn'],
  ] as const)('rejects discarded %s %s completion without publishing over its owner', async (mode, producer) => {
    for (const outcome of ['busy-replacement', 'loan-replacement', 'removed', 'terminated', 'failed', 'superseded', 'success'] as const) {
      vi.useFakeTimers();
      const instance = makeInstance({ accountProfileId: 'a',
        ...(producer === 'in-place' ? { provider: 'opencode', currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro' } : {}),
        status: mode === 'immediate' ? 'idle' : 'busy' });
      let finish!: () => void;
      const held = new Promise<void>(resolve => { finish = resolve; });
      const adapter = makeAdapter();
      if (producer === 'in-place') Object.assign(adapter, { applyLiveSessionConfig: vi.fn(() => held) });
      else vi.mocked(adapter.sendInput).mockReturnValue(held);
      const state = new InstanceStateManager();
      state.setInstance(instance);
      state.setAdapter(instance.id, producer === 'in-place' ? adapter : makeAdapter());
      const h = makeHarness(instance, [adapter]);
      const deps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
      deps.getInstance = id => state.getInstance(id);
      deps.getAdapter = id => state.getAdapter(id);
      deps.setAdapter = state.setAdapter.bind(state);
      deps.deleteAdapter = state.deleteAdapter.bind(state);
      const published: BatchUpdatePayload['updates'] = [];
      state.on('batch-update', (batch: BatchUpdatePayload) => published.push(...structuredClone(batch.updates)));
      deps.queueUpdate = state.queueUpdate.bind(state);
      let loan: AdapterLoan | undefined;
      const applyChange = vi.fn(async (id: string, desired: DesiredRuntime) => {
        try { return await h.reconciler.applyRuntimeChange(id, desired); }
        finally {
          expect(isRuntimeChangeInFlight(id)).toBe(false);
          if (outcome === 'loan-replacement') loan = beginAdapterLoan(id, 'example-replacement-loop');
        }
      });
      const queue = new DesiredRuntimeQueue({ getInstance: id => state.getInstance(id), isAdapterOnLoan, applyChange,
        publishPendingState: current => state.queueUpdate(current.id, current.status, current.contextUsage,
          undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          { desiredRuntime: current.desiredRuntime ?? null }), notifyApplyFailure: vi.fn() });
      deps.transitionState = (current, status) => { current.status = status; queue.onSettled(current); };
      const request = queue.requestChange(instance.id, { provider: instance.provider, accountProfileId: 'b',
        accountHandoffKind: 'explicit', accountHandoffConfirmed: true }).catch(error => error);
      const target: DesiredRuntime = { provider: instance.provider, model: 'example-new-model' };
      let replacement: Instance | undefined;
      const replacementAdapter = makeAdapter();
      try {
        if (mode === 'deferred') { instance.status = 'idle'; queue.onSettled(instance); }
        await vi.advanceTimersByTimeAsync(0);
        expect(applyChange).toHaveBeenCalledOnce();
        if (outcome === 'busy-replacement' || outcome === 'loan-replacement') {
          replacement = makeInstance({ ...instance, status: outcome === 'busy-replacement' ? 'busy' : 'idle',
            accountProfileId: 'example-replacement', desiredRuntime: target });
          state.setInstance(replacement);
          state.setAdapter(instance.id, replacementAdapter);
          state.queueUpdate(instance.id, replacement.status, replacement.contextUsage,
            undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
            { desiredRuntime: target });
          await vi.advanceTimersByTimeAsync(100);
          expect(published.at(-1)?.desiredRuntime).toEqual(target);
        } else if (outcome === 'removed') state.deleteInstance(instance.id);
        else if (outcome !== 'success') { instance.status = outcome; queue.onSettled(instance); }
        finish();
        await vi.advanceTimersByTimeAsync(0);
        const result = await request;
        expect(applyChange).toHaveBeenCalledOnce();
        if (outcome === 'success') {
          expect(result).toBe(instance);
          expect(instance.accountProfileId).toBe('b');
          expect(instance.desiredRuntime).toBeUndefined();
        } else expect(result).toBeInstanceOf(Error);
        if (replacement) {
          if (outcome === 'loan-replacement') expect(isAdapterOnLoan(instance.id)).toBe(true);
          expect(state.getInstance(instance.id)).toBe(replacement);
          expect(state.getAdapter(instance.id)).toBe(replacementAdapter);
          expect(replacement.accountProfileId).toBe('example-replacement');
          expect(replacement.desiredRuntime).toBe(target);
          await vi.advanceTimersByTimeAsync(100);
          expect(published.at(-1)?.desiredRuntime).toEqual(target);
          expect(published.at(-1)?.status).toBe(replacement.status);
        } else if (outcome !== 'success' && outcome !== 'removed') expect(instance.status).toBe(outcome);
        if (producer === 'in-place' && outcome !== 'success') {
          expect(instance.accountProfileId).toBe('a');
          expect(h.deps.emitSystemNotice).not.toHaveBeenCalled();
        }
      } finally {
        const current = state.getInstance(instance.id);
        if (current) { current.status = 'terminated'; queue.onSettled(current); }
        finish(); endAdapterLoan(loan);
        await vi.advanceTimersByTimeAsync(1000);
        await Promise.allSettled([request]);
        state.destroy(); _resetAdapterLoansForTesting(); vi.useRealTimers();
      }
    }
  });

  it.each(['replacement', 'same-owner'] as const)('keeps %s adapter ownership when an old native switch refuses', async owner => {
    const instance = makeInstance({ provider: 'opencode', currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro', accountProfileId: 'a' });
    let refuse!: (error: Error) => void;
    const held = new Promise<void>((_resolve, reject) => { refuse = reject; });
    const oldAdapter = makeAdapter();
    Object.assign(oldAdapter, { applyLiveSessionConfig: vi.fn(() => held) });
    const replacement = makeInstance({ ...instance, status: 'busy', accountProfileId: 'example-replacement' });
    const replacementAdapter = makeAdapter();
    const nextAdapter = makeAdapter();
    const h = makeHarness(instance, [nextAdapter]);
    const deps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
    let current = instance;
    let registered: CliAdapter | undefined = oldAdapter;
    deps.getInstance = () => current;
    deps.getAdapter = () => registered;
    deps.deleteAdapter = vi.fn(() => { registered = undefined; return true; });
    deps.setAdapter = (_id, adapter) => { registered = adapter; };
    const request = h.reconciler.applyRuntimeChange(instance.id, { provider: 'opencode', accountProfileId: 'b', accountHandoffKind: 'failover' }).catch(error => error);
    await vi.waitFor(() => expect((oldAdapter as unknown as { applyLiveSessionConfig: unknown }).applyLiveSessionConfig).toHaveBeenCalledOnce());
    if (owner === 'replacement') { current = replacement; registered = replacementAdapter; }
    refuse(new Error('Synthetic native refusal'));
    const result = await request;
    if (owner === 'replacement') {
      expect(result).toBeInstanceOf(Error);
      expect(registered).toBe(replacementAdapter);
      expect(replacementAdapter.terminate).not.toHaveBeenCalled();
      expect(h.createCalls).toHaveLength(0);
      expect(replacement.accountProfileId).toBe('example-replacement');
    } else {
      expect(result).toBe(instance);
      expect(oldAdapter.terminate).toHaveBeenCalledOnce();
      expect(registered).toBe(nextAdapter);
      expect(instance.accountProfileId).toBe('b');
    }
    expect(isRuntimeChangeInFlight(instance.id)).toBe(false);
  });

  it.each(['current', 'replacement', 'terminal'] as const)(
    'rechecks %s ownership after the in-place helper promise completes', async owner => {
      const instance = makeInstance({ provider: 'opencode', currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro', accountProfileId: 'a' });
      const replacement = makeInstance({ ...instance, accountProfileId: 'example-replacement', status: 'busy' });
      const adapter = makeAdapter();
      Object.assign(adapter, { applyLiveSessionConfig: vi.fn().mockResolvedValue(undefined) });
      const replacementAdapter = makeAdapter();
      let current = instance;
      let registered = adapter;
      const h = makeHarness(instance, [adapter], { getAdapter: () => registered });
      const deps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
      deps.getInstance = () => current;
      deps.emitRuntimeChanged = () => {
        queueMicrotask(() => {
          if (owner === 'replacement') { current = replacement; registered = replacementAdapter; }
          if (owner === 'terminal') instance.status = 'terminated';
        });
      };
      const result = await h.reconciler.applyRuntimeChange(instance.id, {
        provider: 'opencode', accountProfileId: 'b', accountHandoffKind: 'failover',
      }).catch(error => error);
      if (owner === 'current') {
        expect(result).toBe(instance);
        expect(instance.accountProfileId).toBe('b');
      } else expect(result).toBeInstanceOf(Error);
      if (owner === 'replacement') {
        expect(current).toBe(replacement);
        expect(registered).toBe(replacementAdapter);
        expect(replacement.accountProfileId).toBe('example-replacement');
        expect(replacement.status).toBe('busy');
      }
      if (owner === 'terminal') expect(instance.status).toBe('terminated');
      expect(adapter.terminate).not.toHaveBeenCalled();
      expect(replacementAdapter.terminate).not.toHaveBeenCalled();
      expect(h.createCalls).toHaveLength(0);
      expect(isRuntimeChangeInFlight(instance.id)).toBe(false);
    },
  );

  it.each(['current', 'replacement-adopts', 'terminal'] as const)(
    'rechecks %s ownership after native-fallback listener teardown before termination', async owner => {
      const instance = makeInstance();
      const replacement = makeInstance({ ...instance, status: 'busy' });
      const resume = makeAdapter();
      const fresh = makeAdapter();
      let current = instance;
      let registered: CliAdapter | undefined = makeAdapter();
      const h = makeHarness(instance, [resume, fresh], { getAdapter: () => registered });
      const deps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
      deps.getInstance = () => current;
      deps.deleteAdapter = () => { registered = undefined; return true; };
      deps.setAdapter = (_id, adapter) => { registered = adapter; };
      h.deps.evaluateResumeHealth.mockResolvedValue('unrecoverable');
      resume.on('removeListener', () => {
        if (owner === 'replacement-adopts') current = replacement;
        if (owner === 'terminal') instance.status = 'terminated';
      });
      resume.on('example-runtime-output', () => undefined);
      const result = await h.reconciler.applyRuntimeChange(instance.id, yoloOnly(true)).catch(error => error);
      if (owner === 'current') {
        expect(result).toBe(instance);
        expect(resume.terminate).toHaveBeenCalledOnce();
        expect(registered).toBe(fresh);
        expect(fresh.spawn).toHaveBeenCalledOnce();
      } else {
        expect(result).toBeInstanceOf(Error);
        expect(registered).toBe(resume);
        expect(resume.terminate).not.toHaveBeenCalled();
        expect(fresh.spawn).not.toHaveBeenCalled();
        expect(h.createCalls).toHaveLength(1);
      }
      if (owner === 'replacement-adopts') {
        expect(current).toBe(replacement);
        expect(replacement.status).toBe('busy');
      }
      if (owner === 'terminal') expect(instance.status).toBe('terminated');
      expect(isRuntimeChangeInFlight(instance.id)).toBe(false);
    },
  );

  it.each(['spawn-failure', 'notice', 'publication', 'runtime-event', 'yolo-event', 'construction'] as const)(
    'rejects direct stale %s completion before later by-ID effects', async boundary => {
      const instance = makeInstance();
      const replacement = makeInstance({ status: 'busy', currentModel: 'example-replacement-model' });
      const replacementAdapter = makeAdapter();
      const adapter = makeAdapter();
      const h = makeHarness(instance, [adapter]);
      const deps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
      let current = instance;
      let registered: CliAdapter | undefined = makeAdapter();
      deps.getInstance = () => current;
      deps.getAdapter = () => registered;
      deps.setAdapter = (_id, value) => { registered = value; };
      const replace = () => { current = replacement; registered = replacementAdapter; };
      if (boundary === 'spawn-failure') vi.mocked(adapter.spawn).mockImplementation(async () => { replace(); throw new Error('Synthetic startup refusal'); });
      if (boundary === 'notice') h.deps.emitSystemNotice.mockImplementation(replace);
      if (boundary === 'publication') deps.queueUpdate = vi.fn(replace);
      if (boundary === 'runtime-event') deps.emitRuntimeChanged = vi.fn(replace);
      if (boundary === 'yolo-event') deps.emitYoloToggled = vi.fn(replace);
      if (boundary === 'construction') deps.createRuntimeAdapter = async () => { replace(); return adapter; };
      await expect(h.reconciler.applyRuntimeChange(instance.id, { provider: 'claude', model: 'opus', yoloMode: true }))
        .rejects.toThrow('no longer available');
      expect(current).toBe(replacement);
      expect(replacement.status).toBe('busy');
      expect(replacement.currentModel).toBe('example-replacement-model');
      expect(registered).toBe(replacementAdapter);
      expect(replacementAdapter.terminate).not.toHaveBeenCalled();
      if (boundary === 'spawn-failure') expect(h.deps.transitionState).not.toHaveBeenCalledWith(instance, 'error');
      if (boundary === 'notice') expect(adapter.sendInput).not.toHaveBeenCalled();
      if (boundary === 'construction') {
        expect(adapter.spawn).not.toHaveBeenCalled();
        expect(adapter.terminate).toHaveBeenCalledWith(true);
      }
      if (boundary === 'publication' || boundary === 'notice' || boundary === 'spawn-failure' || boundary === 'construction') {
        expect(deps.emitRuntimeChanged).not.toHaveBeenCalled();
      }
      if (boundary !== 'yolo-event') expect(deps.emitYoloToggled).not.toHaveBeenCalled();
      expect(isRuntimeChangeInFlight(instance.id)).toBe(false);
    },
  );

  it.each(['private', 'adopted', 'adopted-during-cleanup', 'listener-failure', 'termination-failure'] as const)(
    'cleans a late %s construction without touching the replacement adapter or masking ownership loss', async mode => {
      const instance = makeInstance();
      const replacement = makeInstance({ status: 'busy' });
      const replacementAdapter = makeAdapter();
      const lateAdapter = makeAdapter();
      const strip = vi.spyOn(lateAdapter, 'removeAllListeners');
      if (mode === 'listener-failure') strip.mockImplementation(() => { throw new Error('Synthetic listener cleanup refusal'); });
      if (mode === 'termination-failure') vi.mocked(lateAdapter.terminate).mockRejectedValue(new Error('Synthetic termination refusal'));
      let finish!: (adapter: CliAdapter) => void;
      const held = new Promise<CliAdapter>(resolve => { finish = resolve; });
      const h = makeHarness(instance, [lateAdapter]);
      const deps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
      let current = instance;
      let registered: CliAdapter = makeAdapter();
      if (mode === 'adopted-during-cleanup') {
        lateAdapter.on('removeListener', () => { registered = lateAdapter; });
        lateAdapter.on('example-private-event', () => undefined);
      }
      deps.getInstance = () => current;
      deps.getAdapter = () => registered;
      deps.createRuntimeAdapter = vi.fn(() => held);
      deps.setAdapter = vi.fn();
      const request = h.reconciler.applyRuntimeChange(instance.id, { provider: 'claude', model: 'opus' });
      const rejection = expect(request).rejects.toThrow('no longer available');
      await vi.waitFor(() => expect(deps.createRuntimeAdapter).toHaveBeenCalledOnce());
      current = replacement;
      registered = mode === 'adopted' ? lateAdapter : replacementAdapter;
      finish(lateAdapter);
      await rejection;
      expect(registered).toBe(mode === 'adopted' || mode === 'adopted-during-cleanup' ? lateAdapter : replacementAdapter);
      expect(deps.setAdapter).not.toHaveBeenCalled();
      expect(lateAdapter.spawn).not.toHaveBeenCalled();
      expect(replacementAdapter.terminate).not.toHaveBeenCalled();
      if (mode === 'adopted' || mode === 'adopted-during-cleanup') {
        if (mode === 'adopted') expect(strip).not.toHaveBeenCalled();
        else expect(strip).toHaveBeenCalledWith();
        expect(lateAdapter.terminate).not.toHaveBeenCalled();
      } else {
        expect(strip).toHaveBeenCalledOnce();
        expect(lateAdapter.terminate).toHaveBeenCalledWith(true);
      }
      expect(isRuntimeChangeInFlight(instance.id)).toBe(false);
    },
  );
});

describe('RuntimeReconciler — pending runtime broadcasts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(vi.fn());
    mockContinuity.writeThroughIdentityLocked.mockResolvedValue(undefined);
    mockContinuity.updateState.mockResolvedValue(undefined);
    _resetAdapterLoansForTesting();
    accountPool.continuation = 'shared-store';
  });
  afterEach(() => { _resetAdapterLoansForTesting(); vi.useRealTimers(); });

  const accountChange = (provider: Instance['provider'], profileId: string): DesiredRuntime => ({
    provider, accountProfileId: profileId, accountHandoffKind: 'explicit', accountHandoffConfirmed: true,
  });
  const targetInstance = (mode: 'respawn' | 'in-place') => makeInstance({
    accountProfileId: 'a',
    ...(mode === 'in-place' ? { provider: 'opencode', currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro' } : {}),
  });

  it.each(['respawn', 'in-place'] as const)('preserves a newer queued account in actual %s broadcasts while its apply is deferred', async mode => {
    vi.useFakeTimers();
    const instance = targetInstance(mode);
    const desiredB = accountChange(instance.provider, 'b');
    const desiredC = accountChange(instance.provider, 'c');
    let finish!: () => void;
    const held = new Promise<void>(resolve => { finish = resolve; });
    const adapter = makeAdapter();
    if (mode === 'in-place') {
      (adapter as unknown as { applyLiveSessionConfig(): Promise<void> }).applyLiveSessionConfig = vi.fn(() => held);
    } else {
      vi.mocked(adapter.sendInput).mockImplementation(() => held);
    }
    const h = makeHarness(instance, [adapter], mode === 'in-place' ? { getAdapter: () => adapter } : {});
    const runtimeDeps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
    const state = new InstanceStateManager();
    state.setInstance(instance);
    const updates: BatchUpdatePayload['updates'] = [];
    state.on('batch-update', (batch: BatchUpdatePayload) => updates.push(...batch.updates));
    runtimeDeps.queueUpdate = state.queueUpdate.bind(state);
    const queue = new DesiredRuntimeQueue({
      getInstance: () => instance, isAdapterOnLoan,
      applyChange: (id, desired) => h.reconciler.applyRuntimeChange(id, desired),
      publishPendingState: current => state.queueUpdate(current.id, current.status, current.contextUsage,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        { desiredRuntime: current.desiredRuntime ?? null }),
      notifyApplyFailure: vi.fn(),
    });
    runtimeDeps.transitionState = (current, status) => { current.status = status; queue.onSettled(current); };
    const unsubscribe = onAdapterLoanReleased(id => queue.onAdapterLoanReleased(id));
    let loan: AdapterLoan | undefined;
    if (mode === 'in-place') {
      runtimeDeps.emitRuntimeChanged = () => { instance.status = 'busy'; queue.onSettled(instance); };
    }
    const first = queue.requestChange(instance.id, desiredB);
    await vi.advanceTimersByTimeAsync(0);
    let newerSettled = false;
    const newer = queue.requestChange(instance.id, desiredC).catch(error => error).then(result => { newerSettled = true; return result; });
    await vi.advanceTimersByTimeAsync(200);
    expect(updates.at(-1)?.desiredRuntime).toEqual(desiredC);
    const loop = mode === 'respawn'
      ? waitForRuntimeChange(instance.id).then(() => { loan = beginAdapterLoan(instance.id, 'example-next-iteration'); })
      : Promise.resolve();
    finish();
    await first;
    await loop;
    await vi.advanceTimersByTimeAsync(200);
    try {
      expect(instance.accountProfileId).toBe('b');
      expect(instance.desiredRuntime).toEqual(desiredC);
      expect(newerSettled).toBe(false);
      expect(mode === 'respawn' ? isAdapterOnLoan(instance.id) : instance.status === 'busy').toBe(true);
      expect(updates.at(-1)?.desiredRuntime).toEqual(desiredC);
      // Status-only updates must preserve the producer's authoritative pending state.
      state.queueUpdate(instance.id, instance.status, instance.contextUsage);
      await vi.advanceTimersByTimeAsync(200);
      expect(updates.at(-1)?.desiredRuntime).toBeUndefined();
      expect(updates.at(-2)?.desiredRuntime).toEqual(desiredC);
    } finally {
      await queue.requestChange(instance.id, desiredB);
      await newer;
      unsubscribe();
      endAdapterLoan(loan);
      state.destroy();
    }
  });

  it.each(['respawn', 'in-place'] as const)('still clears the %s producer broadcast for a direct handoff with no pending runtime', async mode => {
    const instance = targetInstance(mode);
    const adapter = makeAdapter();
    if (mode === 'in-place') {
      (adapter as unknown as { applyLiveSessionConfig(): Promise<void> }).applyLiveSessionConfig = vi.fn().mockResolvedValue(undefined);
    }
    const h = makeHarness(instance, [adapter], mode === 'in-place' ? { getAdapter: () => adapter } : {});
    const runtimeDeps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
    await h.reconciler.applyRuntimeChange(instance.id, accountChange(instance.provider, 'b'));
    expect(instance.accountProfileId).toBe('b');
    expect(instance.desiredRuntime).toBeUndefined();
    expect(vi.mocked(runtimeDeps.queueUpdate).mock.calls.at(-1)?.[11]).toEqual({ provider: instance.provider, desiredRuntime: null });
  });
});

/**
 * LT-018. A cross-provider swap forces `planContinuity` to 'replay', which mints
 * a brand-new session id — so the previous provider's `used` belongs to a
 * session that no longer exists, and its `occupancyReported` is a claim about a
 * runtime being torn down. Spreading them across the swap produced a
 * *confident* percentage computed from the old provider's token count against
 * the new provider's window, broadcast in a visible `idle` state before the new
 * runtime had run a turn. A swap to a smaller window could fake >=95%, which
 * disables the composer.
 */
describe('RuntimeReconciler.applyRuntimeChange — occupancy across a swap (LT-018)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(() => {});
    mockContinuity.writeThroughIdentityLocked.mockResolvedValue(undefined);
    mockContinuity.updateState.mockResolvedValue(undefined);
  });

  it('clears occupancy when the session identity is minted fresh', async () => {
    const reported = makeInstance({
      contextUsage: { used: 124_000, total: 200_000, percentage: 62, occupancyReported: true },
    });
    const { reconciler, instance } = makeHarness(reported, [makeAdapter()]);
    (reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps.getAdapterRuntimeCapabilities =
      () => ({ supportsResume: false, supportsForkSession: false });

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(instance.contextUsage.used).toBe(0);
    expect(instance.contextUsage.percentage).toBe(0);
    expect(instance.contextUsage.occupancyReported).toBeUndefined();
  });

  it('keeps occupancy when the session genuinely resumes', async () => {
    const reported = makeInstance({
      contextUsage: { used: 124_000, total: 200_000, percentage: 62, occupancyReported: true },
    });
    const { reconciler, instance } = makeHarness(reported, [makeAdapter()]);

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(instance.contextUsage.used).toBe(124_000);
    expect(instance.contextUsage.occupancyReported).toBe(true);
  });

  /**
   * The occupancy decision is made BEFORE spawn, assuming the resume succeeds.
   * When the health probe then fails and the method falls back to a brand-new
   * session, that assumption is void — without recomputing, the instance keeps
   * the dead runtime's `used` and flag, rescaled to the new window, for a
   * session that has produced zero turns.
   */
  it('clears occupancy when a planned resume fails and falls back to a fresh session', async () => {
    const reported = makeInstance({
      contextUsage: { used: 124_000, total: 200_000, percentage: 62, occupancyReported: true },
    });
    const { reconciler, instance, deps } = makeHarness(reported, [makeAdapter(), makeAdapter(88)]);
    deps.evaluateResumeHealth.mockResolvedValue('unrecoverable');

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(instance.contextUsage.used).toBe(0);
    expect(instance.contextUsage.occupancyReported).toBeUndefined();
  });

  it('preserves accrued cost across a fresh-session swap', async () => {
    const reported = makeInstance({
      contextUsage: {
        used: 124_000, total: 200_000, percentage: 62, occupancyReported: true, costEstimate: 3.5,
      },
    });
    const { reconciler, instance } = makeHarness(reported, [makeAdapter()]);
    (reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps.getAdapterRuntimeCapabilities =
      () => ({ supportsResume: false, supportsForkSession: false });

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    // Spend already incurred does not become untrue because the runtime changed.
    expect(instance.contextUsage.costEstimate).toBe(3.5);
    expect(instance.contextUsage.occupancyReported).toBeUndefined();
  });
});

describe('RuntimeReconciler.applyRuntimeChange — resume-health policy (LT-008)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(() => {});
  });

  it('keeps the live session when resume health is inconclusive (retries, never destroys)', async () => {
    const { reconciler, instance, createCalls, deps } = makeHarness(
      makeInstance(),
      [makeAdapter(88)],
    );
    deps.evaluateResumeHealth.mockResolvedValue('inconclusive');

    const result = await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(result.status).toBe('idle');
    expect(instance.processId).toBe(88);
    // The regression: an inconclusive verdict used to collapse to false, throw
    // 'Native resume did not stabilize', and fresh-fallback (2nd adapter).
    expect(createCalls).toHaveLength(1);
    // Inconclusive is retried exactly once before being accepted.
    expect(deps.evaluateResumeHealth).toHaveBeenCalledTimes(2);
  });

  it('falls back to a fresh session only when resume is proven unrecoverable', async () => {
    const { reconciler, createCalls, deps } = makeHarness(
      makeInstance(),
      [makeAdapter(88), makeAdapter(99)],
    );
    deps.evaluateResumeHealth.mockResolvedValue('unrecoverable');

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(createCalls).toHaveLength(2);
    expect(createCalls[1].options['resume']).toBe(false);
    expect(createCalls[1].options['forkSession']).toBe(false);
    expect(deps.buildFallbackHistory).toHaveBeenCalled();
  });

  // Session xwgiekaw5: the history turn was interrupted before Codex stored it.
  it('holds the fallback history it sends so a stopped turn cannot lose it', async () => {
    const fresh = makeAdapter(99);
    const { reconciler, deps } = makeHarness(makeInstance(), [makeAdapter(88), fresh]);
    deps.evaluateResumeHealth.mockResolvedValue('unrecoverable');

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(deps.holdContinuityUntilAnswered).toHaveBeenCalledWith('inst-1', 'fallback history', []);
    const sent = (fresh as unknown as { sendInput: ReturnType<typeof vi.fn> }).sendInput.mock.calls;
    expect(sent).toHaveLength(1);
    expect(String(sent[0][0])).toContain('fallback history');
    expect(deps.holdContinuityUntilAnswered.mock.invocationCallOrder[0])
      .toBeLessThan((fresh as unknown as { sendInput: ReturnType<typeof vi.fn> }).sendInput.mock.invocationCallOrder[0]);
  });
});

// LT-015: the runtime-change notices were delivered with `adapter.sendInput`,
// which reaches the CLI but produces no visible message. Three live-check
// families asserted on a transcript line that could never appear. They must now
// be both delivered AND recorded.
describe('RuntimeReconciler.applyRuntimeChange — runtime-change notices are visible (LT-015)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(() => {});
    mockContinuity.writeThroughIdentityLocked.mockResolvedValue(undefined);
    mockContinuity.updateState.mockResolvedValue(undefined);
  });

  it('records the YOLO-enabled notice in the transcript, not only to the CLI', async () => {
    const { reconciler, deps } = makeHarness(makeInstance(), [makeAdapter()]);

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(deps.emitSystemNotice).toHaveBeenCalledTimes(1);
    const [, content, metadata] = deps.emitSystemNotice.mock.calls[0];
    expect(content).toBe('Auto-approve is on: the agent now acts without asking.');
    expect(metadata).toMatchObject({ kind: 'yolo-mode-changed' });
  });

  it('records the YOLO-disabled notice too', async () => {
    const instance = makeInstance();
    (instance as unknown as { yoloMode: boolean }).yoloMode = true;
    const { reconciler, deps } = makeHarness(instance, [makeAdapter()]);

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(false));

    expect(deps.emitSystemNotice).toHaveBeenCalledTimes(1);
    expect(deps.emitSystemNotice.mock.calls[0][1]).toBe('Auto-approve is off: the agent asks before acting.');
  });

  it('still delivers the notice to the adapter as well as recording it', async () => {
    const adapter = makeAdapter();
    const { reconciler, deps } = makeHarness(makeInstance(), [adapter]);

    await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    const delivered = (adapter.sendInput as ReturnType<typeof vi.fn>).mock.calls
      .map((call: unknown[]) => String(call[0]));
    expect(delivered.some((text) => text.includes('[System: YOLO mode enabled'))).toBe(true);
    expect(deps.emitSystemNotice).toHaveBeenCalled();
  });

  it('does not abort the runtime change when rendering the notice throws', async () => {
    const { reconciler, deps, instance } = makeHarness(makeInstance(), [makeAdapter(77)]);
    deps.emitSystemNotice.mockImplementation(() => {
      throw new Error('renderer detached');
    });

    // The change has already been applied to the live session by this point;
    // a failed transcript write must not undo it.
    const result = await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));

    expect(result.yoloMode).toBe(true);
    expect(result.status).toBe('idle');
    expect(instance.processId).toBe(77);
  });
});

/**
 * LT-020. The reconciler is the single choke point for every change-driven
 * respawn, so the loan guard has to live here — not only in the queue.
 */
describe('RuntimeReconciler — adapter loans (LT-020)', () => {
  beforeEach(() => {
    _resetAdapterLoansForTesting();
  });

  it('refuses a change while a loop iteration holds the adapter', async () => {
    const { reconciler } = makeHarness(makeInstance(), [makeAdapter()]);
    const loan = beginAdapterLoan('inst-1', 'loop-a');

    await expect(reconciler.applyRuntimeChange('inst-1', yoloOnly(true)))
      .rejects.toBeInstanceOf(AdapterOnLoanError);

    endAdapterLoan(loan);
  });

  it('re-checks the loan immediately before terminating, closing the await window', async () => {
    // A provider swap awaits CLI availability before teardown. If the loop
    // starts its next iteration during that await, the first check has already
    // passed — and terminating anyway is the original defect.
    const instance = makeInstance();
    const { reconciler, deleteAdapter } = makeHarnessWithLateLoan(instance);

    await expect(reconciler.applyRuntimeChange('inst-1', localModelChange()))
      .rejects.toBeInstanceOf(AdapterOnLoanError);

    // The decisive assertion: the old adapter was never torn down.
    expect(deleteAdapter).not.toHaveBeenCalled();
  });

  it('allows the change when the adapter is already gone (failover must not be blocked)', async () => {
    const instance = makeInstance({ status: 'error' } as Partial<Instance>);
    const { reconciler } = makeHarness(instance, [makeAdapter(99)], { noAdapter: true });
    beginAdapterLoan('inst-1', 'loop-a');

    // A dead CLI has nothing to SIGTERM, and blocking here would strand the
    // instance on a failing provider — the case `error` is an allowed status for.
    const result = await reconciler.applyRuntimeChange('inst-1', yoloOnly(true));
    expect(result.yoloMode).toBe(true);
  });
});

describe('RuntimeReconciler.applyRuntimeChange — account-pool handoff', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(() => {});
    _resetAdapterLoansForTesting();
    accountPool.continuation = 'shared-store';
  });

  function handoff(kind: 'explicit' | 'failover' | 'preemptive', confirmed = false): DesiredRuntime {
    return {
      provider: 'claude',
      accountProfileId: 'b',
      accountHandoffKind: kind,
      ...(confirmed ? { accountHandoffConfirmed: true } : {}),
    } as unknown as DesiredRuntime;
  }

  it('requires confirmation only for an explicit switch', async () => {
    const explicit = makeHarness(makeInstance(), [makeAdapter()]);
    await expect(explicit.reconciler.applyRuntimeChange('inst-1', handoff('explicit'))).rejects.toThrow(/confirmation/);
    expect(explicit.instance.accountProfileId).toBeUndefined();

    const failover = makeHarness(makeInstance(), [makeAdapter()]);
    await failover.reconciler.applyRuntimeChange('inst-1', handoff('failover'));
    expect(failover.instance).toMatchObject({ accountProfileId: 'b', accountRoutingSource: 'failover', accountSwitches: 1 });
  });

  it('natively resumes a Claude conversation across accounts under a shared store', async () => {
    const { reconciler, createCalls } = makeHarness(makeInstance(), [makeAdapter()]);
    await reconciler.applyRuntimeChange('inst-1', handoff('failover'));
    expect(createCalls[0].options['resume']).toBe(true);
    expect(createCalls[0].options['sessionId']).toBe(LIVE_SESSION_ID);
    // Usage-burn 3.3: an account-only handoff resumes in place — forking would
    // mint an id the stopped-helper transcripts are not filed under.
    expect(createCalls[0].options['forkSession']).toBe(false);
  });

  it.each(['claude', 'codex'] as const)('starts a fresh %s session when the provider never stored the held first turn', async (provider) => {
    // A known limit held the create-time prompt before it was sent: the
    // transcript shows it, but the provider has no session to resume.
    const adapter = makeAdapter();
    const { reconciler, createCalls, instance, deps } = makeHarness(makeInstance({
      provider,
      providerSessionPersisted: false,
      outputBuffer: [{ type: 'user', content: 'held first turn' }],
    } as Partial<Instance>), [adapter]);
    await reconciler.applyRuntimeChange('inst-1', { ...handoff('failover'), provider, accountHandoffReason: 'usage limit' } as DesiredRuntime);
    expect(createCalls).toHaveLength(1);
    expect(createCalls[0].options).toMatchObject({ resume: false, sessionId: 'minted-fork-id' });
    expect(deps.evaluateResumeHealth).not.toHaveBeenCalled();
    expect(instance).toMatchObject({ accountProfileId: 'b', recoveryMethod: 'fresh', sessionId: 'minted-fork-id' });
    // The user still sees the switch; the model is not handed a notice-only turn.
    expect(deps.emitSystemNotice).toHaveBeenCalledWith(instance, expect.stringContaining('Account switched'), { kind: 'account-changed' });
    expect(adapter.sendInput).not.toHaveBeenCalled();
  });

  it('still delivers replay context when an unstored session already shows a reply', async () => {
    const adapter = makeAdapter();
    const { reconciler, createCalls } = makeHarness(makeInstance({ provider: 'codex', providerSessionPersisted: false } as Partial<Instance>), [adapter]);
    await reconciler.applyRuntimeChange('inst-1', { ...handoff('failover'), provider: 'codex' } as DesiredRuntime);
    expect(createCalls[0].options).toMatchObject({ resume: false });
    expect(adapter.sendInput).toHaveBeenCalledWith(expect.stringContaining('replay preamble'));
  });

  it('still natively resumes once the provider has stored the session', async () => {
    const adapter = makeAdapter();
    const { reconciler, createCalls } = makeHarness(makeInstance({ provider: 'codex', providerSessionPersisted: true } as Partial<Instance>), [adapter]);
    await reconciler.applyRuntimeChange('inst-1', { ...handoff('failover'), provider: 'codex' } as DesiredRuntime);
    expect(createCalls[0].options).toMatchObject({ resume: true, sessionId: LIVE_SESSION_ID });
    expect(adapter.sendInput).toHaveBeenCalledWith(expect.stringContaining('Account switched'));
  });

  it('replays under the replay continuation policy', async () => {
    accountPool.continuation = 'replay';
    const { reconciler, createCalls } = makeHarness(makeInstance(), [makeAdapter()]);
    await reconciler.applyRuntimeChange('inst-1', handoff('preemptive'));
    expect(createCalls[0].options['resume']).toBe(false);
  });

  it('emits the "Account switched" transcript note with labels and reason', async () => {
    const { reconciler, deps } = makeHarness(makeInstance(), [makeAdapter()]);
    await reconciler.applyRuntimeChange('inst-1', {
      ...handoff('failover'),
      accountHandoffReason: 'usage limit; resets 18:30',
    } as DesiredRuntime);
    const notices = deps.emitSystemNotice.mock.calls.map((call) => String(call[1]));
    expect(notices.some((text) => text.includes('Account switched: Existing Claude account → Max b (usage limit; resets 18:30)'))).toBe(true);
  });

  it('rolls the account back when the handoff spawn fails', async () => {
    const failing = makeAdapter();
    (failing as unknown as { spawn: ReturnType<typeof vi.fn> }).spawn = vi.fn().mockRejectedValue(new Error('boom'));
    const { reconciler, instance } = makeHarness(makeInstance({ accountProfileId: 'legacy', accountSwitches: 2 }), [failing]);
    accountPool.continuation = 'replay';
    await expect(reconciler.applyRuntimeChange('inst-1', handoff('failover'))).rejects.toThrow('boom');
    expect(instance).toMatchObject({ accountProfileId: 'legacy', accountSwitches: 2 });
  });

  it.each(['claude', 'codex'] as const)('restores the %s account when construction rejects before spawn', async (provider) => {
    const original = makeAdapter();
    const adapter = makeAdapter();
    const h = makeHarness(makeInstance({ provider, accountProfileId: 'legacy', accountRoutingSource: 'persisted', accountSwitches: 2 }), [adapter], { getAdapter: () => original });
    const runtimeDeps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
    runtimeDeps.createRuntimeAdapter = async () => { throw new Error('Synthetic account admission refusal'); };
    await expect(h.reconciler.applyRuntimeChange('inst-1', { ...handoff('failover'), provider })).rejects.toThrow('Synthetic account admission refusal');
    expect(original.terminate).toHaveBeenCalledWith(true);
    expect(h.instance).toMatchObject({ provider, accountProfileId: 'legacy', accountRoutingSource: 'persisted', accountSwitches: 2, status: 'error' });
    expect(adapter.spawn).not.toHaveBeenCalled();
    expect(adapter.sendInput).not.toHaveBeenCalled();
    expect(h.deps.emitSystemNotice).not.toHaveBeenCalled();
    expect(runtimeDeps.emitRuntimeChanged).not.toHaveBeenCalled();
  });

  it('retains provider rollback when adapter construction rejects before spawn', async () => {
    const available = vi.spyOn(providerSwap, 'assertSwapTargetCliAvailable').mockResolvedValue(undefined);
    const adapter = makeAdapter();
    const h = makeHarness(makeInstance({ fastMode: true, reasoningEffort: 'high' }), [adapter]);
    const runtimeDeps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
    runtimeDeps.createRuntimeAdapter = async () => { throw new Error('Synthetic provider construction refusal'); };
    try {
      await expect(h.reconciler.applyRuntimeChange('inst-1', {
        provider: 'opencode', model: 'xiaomi-token-plan-ams/mimo-v2.6-pro',
      })).rejects.toThrow('Synthetic provider construction refusal');
      expect(h.instance).toMatchObject({ provider: 'claude', currentModel: 'sonnet', fastMode: true, reasoningEffort: 'high', status: 'error' });
      expect(adapter.spawn).not.toHaveBeenCalled();
      expect(adapter.sendInput).not.toHaveBeenCalled();
      expect(h.deps.emitSystemNotice).not.toHaveBeenCalled();
      expect(runtimeDeps.emitRuntimeChanged).not.toHaveBeenCalled();
    } finally { available.mockRestore(); }
  });

  it('retains Copilot account rollback when admission rejects before spawn', async () => {
    const route = vi.spyOn(getCopilotAccountRoutingService(), 'resolveRouteForSpawn').mockResolvedValue({
      ok: true, route: { profileId: 'enterprise', source: 'persisted', executionNodeId: 'local' },
    });
    try {
      const adapter = makeAdapter();
      const h = makeHarness(makeInstance({ provider: 'copilot', copilotAccountProfileId: 'personal' }), [adapter]);
      const runtimeDeps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
      runtimeDeps.createRuntimeAdapter = async () => { throw new Error('Synthetic Copilot admission refusal'); };
      await expect(h.reconciler.applyRuntimeChange('inst-1', {
        provider: 'copilot', copilotAccountProfileId: 'enterprise', copilotAccountHandoffConfirmed: true,
      })).rejects.toThrow('Synthetic Copilot admission refusal');
      expect(h.instance).toMatchObject({ provider: 'copilot', copilotAccountProfileId: 'personal', status: 'error' });
      expect(adapter.spawn).not.toHaveBeenCalled();
      expect(adapter.sendInput).not.toHaveBeenCalled();
      expect(h.deps.emitSystemNotice).not.toHaveBeenCalled();
      expect(runtimeDeps.emitRuntimeChanged).not.toHaveBeenCalled();
      expect(route).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ persistedProfileId: 'enterprise' }));
    } finally { route.mockRestore(); }
  });

  /** MiMo multi-account (plan 2026-10-10 phase 4, Decision 6). */
  function mimoHandoff(): DesiredRuntime {
    return {
      provider: 'opencode',
      accountProfileId: 'b',
      accountHandoffKind: 'failover',
      accountHandoffReason: 'usage limit',
    } as unknown as DesiredRuntime;
  }

  function mimoInstance(): Instance {
    return makeInstance({
      provider: 'opencode',
      currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro',
      accountProfileId: 'a',
    });
  }

  it.each(['cli-resolution', 'model-validation', 'spawn-config', 'adapter-construction', 'event-registration', 'adapter-registration'] as const)(
    'restores a MiMo handoff when %s fails after teardown and before spawn', async (stage) => {
      const original = makeAdapter();
      const adapter = makeAdapter();
      const h = makeHarness(makeInstance({ ...mimoInstance(), accountRoutingSource: 'persisted', accountSwitches: 2 }), [adapter], { getAdapter: () => original });
      const runtimeDeps = (h.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
      const failure = new Error(`Synthetic ${stage} refusal`);
      const reject = () => { throw failure; };
      switch (stage) {
        case 'cli-resolution': runtimeDeps.resolveCliTypeForInstance = async () => reject(); break;
        case 'model-validation': vi.mocked(getKnownModelsForCli).mockRejectedValueOnce(failure); break;
        case 'spawn-config': runtimeDeps.spawnConfigBuilder.getMcpConfig = reject; break;
        case 'adapter-construction': runtimeDeps.createRuntimeAdapter = async () => reject(); break;
        case 'event-registration': runtimeDeps.setupAdapterEvents = reject; break;
        case 'adapter-registration': runtimeDeps.setAdapter = reject; break;
      }
      await expect(h.reconciler.applyRuntimeChange('inst-1', mimoHandoff())).rejects.toThrow(failure.message);
      expect(original.terminate).toHaveBeenCalledWith(true);
      expect(h.instance).toMatchObject({
        provider: 'opencode', currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro',
        accountProfileId: 'a', accountRoutingSource: 'persisted', accountSwitches: 2, status: 'error',
      });
      expect(h.instance.recoveryMethod).toBeUndefined();
      expect(adapter.spawn).not.toHaveBeenCalled();
      expect(adapter.sendInput).not.toHaveBeenCalled();
      expect((adapter as unknown as { queueNextPromptContext: ReturnType<typeof vi.fn> }).queueNextPromptContext).not.toHaveBeenCalled();
      expect(h.deps.emitSystemNotice).not.toHaveBeenCalled();
      expect(runtimeDeps.emitRuntimeChanged).not.toHaveBeenCalled();
      expect(runtimeDeps.queueUpdate).not.toHaveBeenCalled();
    },
  );

  it('switches a running OpenCode session between MiMo accounts in place — no new process', async () => {
    const live = makeAdapter() as unknown as Record<string, unknown>;
    live['applyLiveSessionConfig'] = vi.fn().mockResolvedValue(undefined);
    const { reconciler, instance, createCalls, deleteAdapter } = makeHarness(mimoInstance(), [makeAdapter()], {
      getAdapter: () => live as unknown as CliAdapter,
    });

    await reconciler.applyRuntimeChange('inst-1', mimoHandoff());

    // The live session re-binds to the next account's provider prefix; the
    // logical model on the instance is untouched (Decision 4).
    expect(live['applyLiveSessionConfig']).toHaveBeenCalledWith({ model: 'aio-mimo-b/mimo-v2.6-pro' });
    expect(createCalls).toHaveLength(0);
    expect(deleteAdapter).not.toHaveBeenCalled();
    expect(live['terminate']).not.toHaveBeenCalled();
    expect(instance).toMatchObject({
      accountProfileId: 'b',
      accountRoutingSource: 'failover',
      accountSwitches: 1,
      currentModel: 'xiaomi-token-plan-ams/mimo-v2.6-pro',
    });
  });

  it('rejects a MiMo account switch on another backend before terminating its adapter', async () => {
    const original = makeAdapter();
    const { reconciler, instance, deleteAdapter } = makeHarness(makeInstance({ provider: 'opencode', currentModel: 'opencode/big-pickle' }), [makeAdapter()], { getAdapter: () => original });
    await expect(reconciler.applyRuntimeChange('inst-1', mimoHandoff())).rejects.toThrow(/MiMo Token Plan model/);
    expect(deleteAdapter).not.toHaveBeenCalled();
    expect(original.terminate).not.toHaveBeenCalled();
    expect(instance.accountProfileId).toBeUndefined();
  });

  it('respawns a preparing MiMo session without writing its model or dispatching its retired prompt', async () => {
    const modelA = 'aio-mimo-a/mimo-v2.6-pro';
    const modelB = 'aio-mimo-b/mimo-v2.6-pro';
    const options = (currentValue: string) => [{ id: 'model', category: 'model', currentValue,
      options: [{ value: modelA }, { value: modelB }] }];
    const liveProc = createInitializedAgentHarness();
    liveProc.onRequest('session/new', (request) => liveProc.respond(request.id, {
      sessionId: LIVE_SESSION_ID, configOptions: options(modelA),
    }));
    liveProc.onRequest('session/set_config_option', (request) => liveProc.respond(request.id, { configOptions: options(modelB) }));
    liveProc.onRequest('session/prompt', (request) => liveProc.respond(request.id, { stopReason: 'end_turn' }));
    let release: () => void = () => undefined;
    const preparation = new Promise<void>((resolve) => { release = resolve; });
    const live = new TestAcpCliAdapter(liveProc, { workingDirectory: '/tmp', beforeProviderPrompt: () => preparation });
    const replacementProc = createInitializedAgentHarness();
    replacementProc.onRequest('session/load', (request) => replacementProc.respond(request.id, { configOptions: options(modelB) }));
    replacementProc.onRequest('session/prompt', (request) => replacementProc.respond(request.id, { stopReason: 'end_turn' }));
    const replacement = new TestAcpCliAdapter(replacementProc, { workingDirectory: '/tmp',
      resume: true, sessionId: LIVE_SESSION_ID, sessionConfig: { model: modelB }, requireSessionModelConfirmation: true });
    const { reconciler, instance, createCalls, deleteAdapter, deps } = makeHarness(mimoInstance(), [replacement], { getAdapter: () => live });
    const terminate = vi.spyOn(live, 'terminate');
    await live.spawn();
    const retiredTurn = live.sendMessage({ role: 'user', content: 'retired work' });
    void retiredTurn.catch(() => undefined);
    mockProcessKill.mockImplementationOnce(() => { queueMicrotask(() => liveProc.exit()); return true; });
    try {
      await reconciler.applyRuntimeChange(instance.id, mimoHandoff());
      expect(terminate).toHaveBeenCalledWith(true);
      expect(deleteAdapter).toHaveBeenCalledOnce();
      expect(createCalls).toHaveLength(1);
      expect(createCalls[0].options).toMatchObject({ resume: true, sessionId: LIVE_SESSION_ID });
      expect(instance).toMatchObject({ accountProfileId: 'b', accountSwitches: 1, status: 'idle' });
      release();
      await expect(retiredTurn).rejects.toMatchObject({ name: 'AbortError' });
      expect(liveProc.receivedMessages.filter((message) => 'method' in message
        && ['session/set_config_option', 'session/prompt'].includes(message.method))).toEqual([]);
      expect(replacementProc.receivedMessages.filter((message) => 'method' in message && message.method === 'session/prompt')).toEqual([]);
      await replacement.sendMessage({ role: 'user', content: 'replacement work' });
      const prompts = replacementProc.receivedMessages.filter((message) => 'method' in message && message.method === 'session/prompt');
      expect(prompts).toHaveLength(1);
      expect(JSON.stringify(prompts[0])).toContain('replacement work');
      expect(JSON.stringify(prompts[0])).not.toContain('retired work');
      expect(deps.emitSystemNotice.mock.calls.filter((call) => String(call[1]).includes('Account switched'))).toHaveLength(1);
    } finally {
      release();
      await retiredTurn.catch(() => undefined);
      liveProc.exit(); replacementProc.exit();
    }
  });

  it.each(['accepted', 'refused', 'unsupported', 'mismatched', 'superseded'] as const)(
    'confirms real live MiMo effort or respawns with the visible startup default warning when %s', async (mode) => {
      const modelA = 'aio-mimo-a/mimo-v2.5';
      const modelB = 'aio-mimo-b/mimo-v2.5';
      let model = modelA;
      let effort = 'high';
      const options = (selectedModel: string, selectedEffort: string, offerEffort = true) => [
        { id: 'model', category: 'model', currentValue: selectedModel, options: [{ value: modelA }, { value: modelB }] },
        ...(offerEffort ? [{ id: 'effort', category: 'thought_level', currentValue: selectedEffort, options: [{ value: 'low' }, { value: 'high' }] }] : []),
      ];
      const liveProc = createInitializedAgentHarness();
      liveProc.onRequest('session/new', (request) => liveProc.respond(request.id, {
        sessionId: LIVE_SESSION_ID, configOptions: options(model, effort),
      }));
      liveProc.onRequest('session/set_config_option', (request) => {
        const params = request.params as { configId: string; value: string };
        if (params.configId === 'model') { model = params.value; effort = 'low'; }
        else if (mode === 'refused') {
          liveProc.respondError(request.id, -32602, 'Synthetic effort refusal');
          return;
        } else effort = mode === 'mismatched' ? 'low' : params.value;
        liveProc.respond(request.id, { configOptions: options(model, effort, mode !== 'unsupported') });
        if (params.configId === 'effort' && mode === 'superseded') {
          effort = 'low';
          liveProc.notify('session/update', { sessionId: LIVE_SESSION_ID, update: {
            sessionUpdate: 'config_option_update', configOptions: options(model, effort),
          } });
        }
      });
      const live = new TestAcpCliAdapter(liveProc, { workingDirectory: '/tmp' });
      const startupProc = createInitializedAgentHarness();
      startupProc.onRequest('session/load', (request) => startupProc.respond(request.id, { configOptions: options(modelB, 'low') }));
      startupProc.onRequest('session/set_config_option', (request) => startupProc.respondError(request.id, -32602, 'Synthetic startup effort refusal'));
      const startup = new TestAcpCliAdapter(startupProc, {
        workingDirectory: '/tmp', resume: true, sessionId: LIVE_SESSION_ID,
        sessionConfig: { model: modelB, effort: 'high' }, requireSessionModelConfirmation: true,
      });
      const startupWarnings: string[] = [];
      startup.on('output', (message) => { if (message.type === 'system') startupWarnings.push(message.content); });
      const { reconciler, instance, createCalls, deleteAdapter, deps } = makeHarness(
        makeInstance({ ...mimoInstance(), currentModel: 'xiaomi-token-plan-ams/mimo-v2.5', reasoningEffort: 'high' }),
        [startup], { getAdapter: () => live },
      );
      const terminate = vi.spyOn(live, 'terminate');
      try {
        await live.spawn();
        if (mode !== 'accepted') {
          // Simulate the native process exiting after the real graceful terminate
          // requests SIGTERM; no OS signal or shutdown timeout is needed.
          mockProcessKill.mockImplementationOnce(() => { queueMicrotask(() => liveProc.exit()); return true; });
        }
        await reconciler.applyRuntimeChange('inst-1', mimoHandoff());
        expect(model).toBe(modelB);
        expect(instance).toMatchObject({ accountProfileId: 'b', reasoningEffort: 'high', accountSwitches: 1, status: 'idle' });
        if (mode === 'accepted') {
          expect(effort).toBe('high');
          expect(createCalls).toHaveLength(0);
          expect(terminate).not.toHaveBeenCalled();
          expect(deleteAdapter).not.toHaveBeenCalled();
          expect(startupWarnings).toEqual([]);
        } else {
          expect(createCalls).toHaveLength(1);
          expect(createCalls[0].options).toMatchObject({ reasoningEffort: 'high', resume: true });
          expect(terminate).toHaveBeenCalledWith(true);
          expect(deleteAdapter).toHaveBeenCalledOnce();
          expect(startupWarnings).toHaveLength(1);
          expect(startupWarnings[0]).toContain('Could not set effort "high"');
          expect(startupWarnings[0]).toContain("The agent's own default is used instead.");
        }
        expect(deps.emitSystemNotice.mock.calls.filter((call) => String(call[1]).includes('Account switched'))).toHaveLength(1);
        for (const proc of [liveProc, startupProc]) {
          expect(proc.receivedMessages.filter((message) => 'method' in message && message.method === 'session/prompt')).toHaveLength(0);
        }
      } finally { liveProc.exit(); startupProc.exit(); }
    },
  );

  it.each(['native', 'replay', 'failed-resume'] as const)('defers account notice and continuity on an OpenCode %s respawn until real input', async (mode) => {
    const adapters = [makeAdapter(), makeAdapter()];
    if (mode === 'replay') accountPool.continuation = 'replay';
    const { reconciler, instance, createCalls, deps } = makeHarness(mimoInstance(), adapters);
    if (mode === 'failed-resume') deps.evaluateResumeHealth.mockResolvedValue('unrecoverable');
    await reconciler.applyRuntimeChange('inst-1', { ...mimoHandoff(), accountHandoffKind: 'explicit', accountHandoffConfirmed: true });
    expect(createCalls).toHaveLength(mode === 'failed-resume' ? 2 : 1);
    const selected = adapters[mode === 'failed-resume' ? 1 : 0] as unknown as { sendInput: ReturnType<typeof vi.fn>; queueNextPromptContext: ReturnType<typeof vi.fn> };
    expect(selected.sendInput).not.toHaveBeenCalled();
    const context = String(selected.queueNextPromptContext.mock.calls[0]?.[0]);
    expect(context).toContain('Account switched');
    if (mode === 'replay') expect(context).toContain('replay preamble');
    if (mode === 'failed-resume') expect(context).toContain('fallback history');
    expect(instance.recoveryMethod).toBe(mode === 'native' ? 'native' : 'replay');
    expect(deps.emitSystemNotice.mock.calls.some((call) => String(call[1]).includes('Account switched'))).toBe(true);
  });

  it.each(['shared-store', 'replay'] as const)('rolls back a refused MiMo account startup under %s without announcing success or delivering work', async (continuation) => {
    accountPool.continuation = continuation;
    const previousModel = 'aio-mimo-a/mimo-v2.5';
    const targetModel = 'aio-mimo-b/mimo-v2.5';
    const processes = [createInitializedAgentHarness(), createInitializedAgentHarness()];
    const adapters = processes.map((proc, index) => {
      const options = [{ id: 'model', category: 'model', currentValue: previousModel, options: [{ value: previousModel }, { value: targetModel }] }];
      proc.onRequest('session/new', (request) => proc.respond(request.id, { sessionId: 'refused-account-session', configOptions: options }));
      proc.onRequest('session/load', (request) => proc.respond(request.id, { configOptions: options }));
      proc.onRequest('session/set_config_option', (request) => proc.respondError(request.id, -32602, 'Synthetic rejected account model'));
      const adapter = new TestAcpCliAdapter(proc, {
        workingDirectory: '/tmp',
        sessionId: LIVE_SESSION_ID,
        resume: continuation === 'shared-store' && index === 0,
        sessionConfig: { model: targetModel },
        requireSessionModelConfirmation: true,
      });
      vi.spyOn(adapter, 'sendInput');
      vi.spyOn(adapter, 'queueNextPromptContext');
      return adapter;
    });
    const original = makeAdapter();
    const { reconciler, instance, createCalls, deps } = makeHarness(
      makeInstance({ ...mimoInstance(), currentModel: 'xiaomi-token-plan-ams/mimo-v2.5', accountRoutingSource: 'persisted', accountSwitches: 2 }),
      adapters,
      { getAdapter: () => original },
    );
    const runtimeDeps = (reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
    const buildReplay = vi.spyOn(runtimeDeps, 'buildReplayContinuityMessage');

    try {
      await expect(reconciler.applyRuntimeChange('inst-1', mimoHandoff())).rejects.toThrow('Unable to confirm the selected model');

      expect(original.terminate).toHaveBeenCalledWith(true);
      expect(createCalls).toHaveLength(continuation === 'shared-store' ? 2 : 1);
      expect(instance).toMatchObject({
        status: 'error',
        provider: 'opencode',
        currentModel: 'xiaomi-token-plan-ams/mimo-v2.5',
        accountProfileId: 'a',
        accountRoutingSource: 'persisted',
        accountSwitches: 2,
      });
      expect(instance.recoveryMethod).toBeUndefined();
      expect(deps.emitSystemNotice).not.toHaveBeenCalled();
      expect(runtimeDeps.emitRuntimeChanged).not.toHaveBeenCalled();
      expect(runtimeDeps.queueUpdate).not.toHaveBeenCalled();
      expect(deps.buildFallbackHistory).not.toHaveBeenCalled();
      expect(buildReplay).not.toHaveBeenCalled();
      for (const adapter of adapters) {
        expect(adapter.sendInput).not.toHaveBeenCalled();
        expect(adapter.queueNextPromptContext).not.toHaveBeenCalled();
      }
      for (const proc of processes) {
        expect(proc.receivedMessages.filter((message) => 'method' in message && message.method === 'session/prompt')).toHaveLength(0);
      }
    } finally {
      for (const proc of processes) proc.exit();
    }
  });

  it.each(['claude', 'codex'] as const)('preserves immediate account announcement delivery for %s', async (provider) => {
    const adapter = makeAdapter();
    const { reconciler } = makeHarness(makeInstance({ provider }), [adapter]);
    await reconciler.applyRuntimeChange('inst-1', { ...handoff('failover'), provider });
    expect(adapter.sendInput).toHaveBeenCalledWith(expect.stringContaining('Account switched'));
    expect((adapter as unknown as { queueNextPromptContext: ReturnType<typeof vi.fn> }).queueNextPromptContext).not.toHaveBeenCalled();
  });

  it('falls back to the respawn handoff when no live-switchable adapter is running', async () => {
    const { reconciler, instance, createCalls } = makeHarness(mimoInstance(), [makeAdapter()]);

    await reconciler.applyRuntimeChange('inst-1', mimoHandoff());

    expect(createCalls).toHaveLength(1);
    expect(instance).toMatchObject({ accountProfileId: 'b', accountSwitches: 1 });
  });
});

// 3 December 2026: an automation session's saved limits forbade Auto-approve. The refusal was only found while
// building the replacement, after the running CLI had been stopped, and Auto-approve stayed recorded as on, so the
// session was left with no CLI and every later restart was refused too.
describe('RuntimeReconciler.applyRuntimeChange — an automation\'s saved limits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionMutex.acquire.mockResolvedValue(vi.fn());
    _resetAdapterLoansForTesting();
  });
  afterEach(() => _resetAdapterLoansForTesting());

  const limits = { provider: 'claude', model: 'sonnet', modelTier: 'balanced', reasoningEffort: 'high', yoloMode: false } as const;

  /** The real adapter construction runs the spawn policy, which enforces the limits. */
  function limitedHarness(adapters: CliAdapter[]) {
    const oldAdapter = makeAdapter();
    const instance = makeInstance({ reasoningEffort: 'high', automationAuthority: limits });
    const harness = makeHarness(instance, adapters, { getAdapter: () => oldAdapter });
    const deps = (harness.reconciler as unknown as { deps: RuntimeReconcilerDeps }).deps;
    const build = deps.createRuntimeAdapter;
    deps.createRuntimeAdapter = (async (cliType: string, options: UnifiedSpawnOptions, location?: unknown) =>
      build(cliType as never, applyInstanceSpawnPolicy(cliType, instance, options), location as never)) as never;
    return { ...harness, oldAdapter };
  }

  it.each([
    ['Auto-approve', yoloOnly(true), 'auto-approval'],
    ['a more capable model', { provider: 'claude', model: 'opus' } as DesiredRuntime, 'model tier'],
  ])('refuses %s before the running CLI is stopped', async (_label, desired, reason) => {
    const { reconciler, instance, oldAdapter, createCalls, deleteAdapter, deps } = limitedHarness([makeAdapter()]);

    await expect(reconciler.applyRuntimeChange('inst-1', desired)).rejects.toThrow(reason);

    expect(oldAdapter.terminate).not.toHaveBeenCalled();
    expect(deleteAdapter).not.toHaveBeenCalled();
    expect(createCalls).toHaveLength(0);
    expect(deps.transitionState).not.toHaveBeenCalled();
    expect(instance).toMatchObject({ status: 'idle', yoloMode: false, currentModel: 'sonnet', sessionId: LIVE_SESSION_ID });
  });

  it('refuses Auto-approve for a session an email started, and still lets it be turned off', async () => {
    const { reconciler, instance, oldAdapter } = limitedHarness([makeAdapter()]);
    Object.assign(instance, { automationAuthority: undefined, metadata: { mailTriage: true } });

    await expect(reconciler.applyRuntimeChange('inst-1', yoloOnly(true))).rejects.toThrow('it can only read');
    expect(oldAdapter.terminate).not.toHaveBeenCalled();
    expect(instance).toMatchObject({ status: 'idle', yoloMode: false });

    instance.yoloMode = true;
    await reconciler.applyRuntimeChange('inst-1', yoloOnly(false));
    expect(instance.yoloMode).toBe(false);
  });

  it('refuses a more capable model on a running session that could switch live', async () => {
    const { reconciler, instance, oldAdapter, createCalls } = limitedHarness([makeAdapter()]);
    const live = oldAdapter as unknown as Record<string, unknown>;
    live['applyLiveRuntime'] = vi.fn().mockResolvedValue(undefined);
    live['getAdapterCapabilities'] = () => ({ residentSession: true });

    await expect(reconciler.applyRuntimeChange('inst-1', { provider: 'claude', model: 'opus' } as DesiredRuntime)).rejects.toThrow('model tier');

    expect(live['applyLiveRuntime']).not.toHaveBeenCalled();
    expect(oldAdapter.terminate).not.toHaveBeenCalled();
    expect(createCalls).toHaveLength(0);
    expect(instance).toMatchObject({ status: 'idle', currentModel: 'sonnet' });
  });

  it('still allows a change within the limits', async () => {
    const { reconciler, instance, oldAdapter, createCalls } = limitedHarness([makeAdapter()]);

    await reconciler.applyRuntimeChange('inst-1', { provider: 'claude', reasoningEffort: 'medium' } as DesiredRuntime);

    expect(oldAdapter.terminate).toHaveBeenCalled();
    expect(createCalls).toHaveLength(1);
    expect(instance).toMatchObject({ status: 'idle', reasoningEffort: 'medium' });
  });

  it('still allows an automatic move to another account', async () => {
    const { reconciler, instance, createCalls } = limitedHarness([makeAdapter()]);

    await reconciler.applyRuntimeChange('inst-1', { provider: 'claude', accountProfileId: 'b', accountHandoffKind: 'failover' } as unknown as DesiredRuntime);

    expect(createCalls).toHaveLength(1);
    expect(instance).toMatchObject({ status: 'idle', accountProfileId: 'b' });
  });

  it('puts Auto-approve back when the change fails after the CLI was stopped', async () => {
    const failing = makeAdapter();
    (failing.spawn as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('spawn failed'));
    const { reconciler, instance } = makeHarness(makeInstance({ outputBuffer: [] }), [failing]);

    await expect(reconciler.applyRuntimeChange('inst-1', yoloOnly(true))).rejects.toThrow('spawn failed');

    expect(instance.status).toBe('error');
    expect(instance.yoloMode).toBe(false);
  });
});
