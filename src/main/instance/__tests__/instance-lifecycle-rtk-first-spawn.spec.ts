/**
 * The FIRST spawn of an interactive Claude session must carry the RTK spawn
 * config, or a new auto-approve session starts without its rewrite-only hook.
 * The respawn and reconciler call sites are covered in
 * `interrupt-respawn-handler.rtk-config.spec.ts` and
 * `runtime-reconciler.runtime-change.spec.ts`; this drives the real
 * `createInstance` path. The real manager runs against the shared lifecycle
 * fixture; only `getRtkSpawnConfig` is replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstanceCreateConfig } from '../../../shared/types/instance.types';
import { getDefaultAgent } from '../../../shared/types/agent.types';
import { getMocks, makeFakeAdapter, makeHarness } from './instance-lifecycle-source-diagnostics.fixture';

const mocks = getMocks();
type Harness = ReturnType<typeof makeHarness>;

const hooked = {
  enabled: true,
  binaryPath: '/placeholder/rtk',
  yoloHookPath: '/placeholder/rtk-defer-hook.mjs',
};

describe('InstanceLifecycleManager.createInstance passes the RTK config on the first spawn', () => {
  let harness: Harness;
  let adapter: ReturnType<typeof makeFakeAdapter>;
  const createConfig: InstanceCreateConfig = {
    workingDirectory: '/tmp/project',
    provider: 'claude',
    initialPrompt: 'hello',
    yoloMode: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAdapter.mockReset();
    mocks.resolveCliType.mockResolvedValue('claude');
    mocks.resolveAgent.mockResolvedValue(getDefaultAgent());
    mocks.supervisorRegister.mockReturnValue({ supervisorNodeId: 'sup-1', workerNodeId: 'worker-1' });
    mocks.maybeGenerateTitle.mockResolvedValue(undefined);
    mocks.localModelInventory.length = 0;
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
    adapter = makeFakeAdapter();
    mocks.createAdapter.mockReturnValue(adapter);
  });
  afterEach(() => harness.manager.destroy());

  it('hands the adapter the config from getRtkSpawnConfig', async () => {
    const builder = (harness.manager as unknown as {
      spawnConfigBuilder: { getRtkSpawnConfig(): unknown };
    }).spawnConfigBuilder;
    vi.spyOn(builder, 'getRtkSpawnConfig').mockReturnValue(hooked);

    const instance = await harness.manager.createInstance(createConfig);
    await instance.readyPromise;

    expect(mocks.createAdapter).toHaveBeenCalledTimes(1);
    expect(mocks.createAdapter).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({ rtk: hooked }),
    }));
  });
});
