/**
 * The usage hold against the real RuntimeReconciler: a restarting effort change shows the new effort while its
 * replacement session is still starting, and the held turn must not be released until the change has finished.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliResponse } from '../cli/adapters/base-cli-adapter.types';
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import { deferUntilResponseUsageSettled } from '../cli/adapters/deferred-response-usage';
import type { Instance } from '../../shared/types/instance.types';
import type { RuntimeReconcilerDeps } from './lifecycle/runtime-reconciler.types';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/synthetic/usage-hold', getAppPath: () => '/synthetic/usage-hold', getVersion: () => '0.0.0' },
}));
vi.mock('../logging/logger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../agents/agent-registry', async () => {
  const { getDefaultAgent } = await import('../../shared/types/agent.types');
  return { getAgentRegistry: () => ({ resolveAgent: async () => getDefaultAgent() }) };
});
vi.mock('../session/session-mutex', () => ({ getSessionMutex: () => ({ acquire: async () => () => undefined }) }));
vi.mock('../session/session-continuity', () => {
  const manager = () => ({
    writeThroughIdentityLocked: async () => undefined, updateState: async () => undefined, takeStoppedHelpers: async () => null,
  });
  return { getSessionContinuityManager: manager, getSessionContinuityManagerIfInitialized: manager };
});
vi.mock('./lifecycle/create-validation-helpers', () => ({ getKnownModelsForCli: async () => ['sonnet'] }));

import { RuntimeReconciler } from './lifecycle/runtime-reconciler';
import { _resetAdapterLoansForTesting } from './lifecycle/adapter-loan-registry';
import {
  _resetForTesting,
  armLiveTestUsageHold,
  offerCompletionToLiveTestUsageHold,
  releaseLiveTestUsageHold,
} from './live-test-usage-hold';

function makeAdapter(): CliAdapter {
  return Object.assign(new EventEmitter(), {
    spawn: vi.fn().mockResolvedValue(42), terminate: vi.fn().mockResolvedValue(undefined),
    sendInput: vi.fn().mockResolvedValue(undefined), queueNextPromptContext: vi.fn(),
  }) as unknown as CliAdapter;
}

/** One idle Claude session with a turn held at Max, and a change to Low that waits for its replacement to be ready. */
function startChangeWithHeldTurn() {
  const instance = {
    id: 'held', status: 'idle', provider: 'claude', currentModel: 'sonnet', reasoningEffort: 'max', sessionId: 'session-original',
    yoloMode: false, workingDirectory: '/synthetic/usage-hold', executionLocation: { type: 'local' },
    outputBuffer: [{ type: 'user', content: 'hello' }, { type: 'assistant', content: 'hi' }],
    contextUsage: { used: 0, total: 200000, percentage: 0 },
  } as unknown as Instance;
  const { holdId } = armLiveTestUsageHold(instance.id, 60_000, () => instance, () => true)!;
  const response: CliResponse = { id: 'turn', role: 'assistant', content: 'ok', usage: { inputTokens: 10 } };
  offerCompletionToLiveTestUsageHold(instance.id, response, {
    provider: 'claude', reasoningEffort: 'max', sessionId: 'session-original', executionLocation: { type: 'local' },
  });
  const booked = vi.fn();
  expect(deferUntilResponseUsageSettled(response, booked)).toBe(true);

  const ready: { resolve(): void; reject(error: Error): void }[] = [];
  const reconciler = new RuntimeReconciler({
    getInstance: () => instance,
    getAdapter: () => makeAdapter(),
    setAdapter: vi.fn(), deleteAdapter: vi.fn(), setupAdapterEvents: vi.fn(), queueUpdate: vi.fn(),
    transitionState: (current: Instance, status: Instance['status']) => { current.status = status; },
    resolveCliTypeForInstance: async () => 'claude',
    getAdapterRuntimeCapabilities: () => ({ supportsResume: true, supportsForkSession: true }),
    residentClaudeForSpawn: () => false,
    createRuntimeAdapter: () => makeAdapter(),
    evaluateResumeHealth: async () => 'healthy',
    waitForInputReadinessBoundary: () => new Promise<void>((resolve, reject) => { ready.push({ resolve, reject }); }),
    prepareStatusForAdapterInput: vi.fn(),
    buildReplayContinuityMessage: () => 'replay preamble',
    buildFallbackHistory: async () => 'fallback history',
    swapSystemPrompt: async () => ({}),
    holdContinuityUntilAnswered: vi.fn(), emitModelSelectionDegradation: vi.fn(), emitSystemNotice: vi.fn(),
    emitRuntimeChanged: vi.fn(), emitYoloToggled: vi.fn(),
    getSettings: () => ({ defaultCli: 'claude' }),
    spawnConfigBuilder: {
      getMcpConfig: () => undefined, getChromeDevtoolsMcpOptions: () => undefined, getBrowserGatewayMcpOptions: () => undefined,
      getPermissionHookPath: () => undefined, getRtkSpawnConfig: () => undefined,
    },
  } as unknown as RuntimeReconcilerDeps);
  const change = reconciler.applyRuntimeChange(instance.id, { provider: 'claude', model: 'sonnet', reasoningEffort: 'low' });
  change.catch(() => undefined);
  return { instance, holdId, booked, ready, change };
}

describe('a usage hold while an effort change restarts the session', () => {
  beforeEach(() => {
    _resetForTesting();
    _resetAdapterLoansForTesting();
  });
  afterEach(() => {
    _resetForTesting();
    _resetAdapterLoansForTesting();
  });

  it('is released only once the replacement session is ready', async () => {
    const h = startChangeWithHeldTurn();
    await vi.waitFor(() => expect(h.ready).toHaveLength(1));
    expect(h.instance).toMatchObject({ status: 'initializing', reasoningEffort: 'low' });

    expect(releaseLiveTestUsageHold(h.holdId)).toBe('change_unfinished');
    expect(h.booked).not.toHaveBeenCalled();

    h.ready[0].resolve();
    await h.change;
    expect(releaseLiveTestUsageHold(h.holdId)).toMatchObject({ state: 'released', effortAtHold: 'max', effortAtSettle: 'low' });
    expect(h.booked).toHaveBeenCalledOnce();
  });

  it('is not released after a change that failed and left the new effort on a dead session', async () => {
    const h = startChangeWithHeldTurn();
    await vi.waitFor(() => expect(h.ready).toHaveLength(1));
    h.ready[0].reject(new Error('not ready'));
    await expect(h.change).rejects.toThrow('not ready');
    expect(h.instance).toMatchObject({ status: 'error', reasoningEffort: 'low' });

    expect(releaseLiveTestUsageHold(h.holdId)).toBe('change_unfinished');
    expect(h.booked).not.toHaveBeenCalled();
  });
});
