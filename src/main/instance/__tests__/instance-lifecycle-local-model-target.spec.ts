/**
 * A local-model chat stays on its local model whenever its session is rebuilt. The adapter factory picks the local adapter
 * only from `modelRuntimeTarget`; without it the rebuild falls back to the session's nominal provider (Claude), which then
 * reports the local model as unknown. The live overflow check of 14 December 2026 hit exactly that on the fresh restart that
 * overflow compaction uses. Every rebuild path is covered: wake, native resume and replay after a restart, fresh restart and
 * agent-mode change.
 *
 * The real manager runs against the shared lifecycle fixture; only the adapter factory is a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelRuntimeTarget } from '../../../shared/types/local-model-runtime.types';
import { encodeLocalModelSelector } from '../../../shared/utils/local-model-selector';
import { getDefaultAgent } from '../../../shared/types/agent.types';
import { getMocks, makeFakeAdapter, makeHarness } from './instance-lifecycle-source-diagnostics.fixture';

const mocks = getMocks();
type Harness = ReturnType<typeof makeHarness>;

const target: Extract<ModelRuntimeTarget, { kind: 'local-model' }> = {
  kind: 'local-model', source: 'this-device', endpointProvider: 'ollama', endpointId: 'ollama', modelId: 'livetest-local:latest',
  selectorId: encodeLocalModelSelector({ source: 'this-device', endpointProvider: 'ollama', endpointId: 'ollama', modelId: 'livetest-local:latest' }),
};

function lastSpawnTarget(): unknown {
  return (mocks.createAdapter.mock.lastCall?.[0] as { options?: { modelRuntimeTarget?: unknown } } | undefined)?.options?.modelRuntimeTarget;
}

describe('a local-model chat keeps its local model when its session is rebuilt', () => {
  let harness: Harness;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAdapter.mockReset();
    mocks.resolveCliType.mockResolvedValue('claude');
    mocks.resolveAgent.mockResolvedValue(getDefaultAgent());
    mocks.supervisorRegister.mockReturnValue({ supervisorNodeId: 'sup-1', workerNodeId: 'worker-1' });
    mocks.maybeGenerateTitle.mockResolvedValue(undefined);
    mocks.localModelInventory.length = 0;
    mocks.localModelInventory.push({ ...target, healthy: true });
    mocks.localModelRefresh.mockResolvedValue(mocks.localModelInventory);
    mocks.getProviderCapabilities.mockReturnValue({
      supportsResume: true,
      supportsForkSession: false,
      supportsNativeCompaction: false,
      supportsPermissionPrompts: false,
      supportsDeferPermission: false,
      selfManagedAutoCompaction: false,
    });
    mocks.continuityStartTracking.mockResolvedValue(undefined);
    mocks.continuityStopTracking.mockResolvedValue(undefined);
    mocks.continuityResumeSession.mockResolvedValue(null);
    mocks.continuityMarkNativeResumeFailed.mockResolvedValue(undefined);
    mocks.continuityUpdateState.mockResolvedValue(undefined);
    mocks.evaluateResumeHealth.mockResolvedValue('healthy');
    mocks.resolveExecutionLocation.mockReturnValue({ type: 'local' });
    mocks.getKnownModelsForCli.mockResolvedValue([]);
    mocks.settings.defaultModel = undefined;
    mocks.settings.defaultModelByProvider = {};
    harness = makeHarness();
    mocks.createAdapter.mockImplementation(() => makeFakeAdapter());
  });
  afterEach(() => harness.manager.destroy());

  async function localChat() {
    const instance = await harness.manager.createInstance({ workingDirectory: '/tmp/project', provider: 'auto', modelRuntimeTarget: target, initialPrompt: 'hello' });
    await instance.readyPromise;
    expect(lastSpawnTarget()).toEqual(target);
    mocks.createAdapter.mockClear();
    return instance;
  }

  it('on a fresh restart (what overflow compaction uses)', async () => {
    const instance = await localChat();
    await harness.manager.restartFreshInstance(instance.id);
    expect(mocks.createAdapter).toHaveBeenCalledOnce();
    expect(lastSpawnTarget()).toEqual(target);
  });

  it('on wake', async () => {
    const instance = await localChat();
    await harness.manager.hibernateInstance(instance.id);
    await harness.manager.wakeInstance(instance.id);
    expect(mocks.createAdapter).toHaveBeenCalled();
    expect(lastSpawnTarget()).toEqual(target);
  });

  it('on a restart that resumes natively', async () => {
    const instance = await localChat();
    instance.providerSessionId = 'provider-session-1';
    harness.adapters.delete(instance.id);
    await harness.manager.restartInstance(instance.id);
    expect(instance.recoveryMethod).toBe('native');
    expect(lastSpawnTarget()).toEqual(target);
  });

  it('on a restart that replays the conversation', async () => {
    const instance = await localChat();
    instance.sessionResumeBlacklisted = true;
    await harness.manager.restartInstance(instance.id);
    expect(instance.recoveryMethod).toBe('replay');
    expect(lastSpawnTarget()).toEqual(target);
  });

  it('on an agent-mode change', async () => {
    const instance = await localChat();
    await harness.manager.changeAgentMode(instance.id, 'plan');
    expect(instance.agentId).toBe('plan');
    expect(lastSpawnTarget()).toEqual(target);
  });

  it('and a CLI chat still gets no local-model target', async () => {
    const instance = await harness.manager.createInstance({ workingDirectory: '/tmp/project', provider: 'claude', initialPrompt: 'hello' });
    await instance.readyPromise;
    await harness.manager.restartFreshInstance(instance.id);
    expect(lastSpawnTarget()).toBeUndefined();
  });
});
