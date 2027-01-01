import { describe, expect, it, vi } from 'vitest';
import { getDefaultAgent } from '../../shared/types/agent.types';
import { buildInstanceRecord } from './lifecycle/instance-create-builder';
import type { Instance } from '../../shared/types/instance.types';
import { getMocks, makeHarness } from './__tests__/instance-lifecycle-source-diagnostics.fixture';
import { InstanceStateManager } from './instance-state';
import { ResourceGovernor } from '../process/resource-governor';

describe('Maximum agents running at once', () => {
  it('counts every published session except sleepers for project, helper and governor admission', () => {
    const state = new InstanceStateManager();
    try {
      for (let i = 0; i < 50; i++) {
        state.setInstance({ id: String(i), status: i < 23 ? 'idle' : 'hibernated' } as Instance);
      }
      const governor = new ResourceGovernor({
        getInstanceManager: () => ({
          getInstanceCount: () => state.getInstanceCount(), on: vi.fn(), getIdleInstances: () => [], terminateInstance: vi.fn(),
        }),
      }, { maxTotalInstances: 24 });
      expect(state.getAllInstances()).toHaveLength(50);
      expect(state.getInstanceCount()).toBe(23);
      expect(governor.getCreationBlockReason()).toBeNull();
      state.getInstance('23')!.status = 'waking';
      expect(governor.getCreationBlockReason()).toBe('instance-limit');
      state.getInstance('23')!.status = 'hibernating';
      expect(state.getInstanceCount()).toBe(24);
      state.setPendingInstance({ id: 'pending', status: 'initializing' } as Instance);
      expect(state.getInstanceCount()).toBe(24);
      expect(state.getRuntimeInstanceCount()).toBe(25);
    } finally { state.destroy(); }
  });

  it('leaves the sleeper intact at the limit and reserves the last slot before the first await', async () => {
    const mocks = getMocks();
    const { manager, deps, instances } = makeHarness();
    const state = new InstanceStateManager();
    const sleeping = (id: string) => {
      const session = buildInstanceRecord({ workingDirectory: '/tmp/project', provider: 'claude' }, getDefaultAgent(),
        { defaultYoloMode: false, getParent: () => undefined });
      session.id = id;
      session.status = 'hibernated';
      state.setInstance(session);
      instances.set(id, session);
      return session;
    };
    const first = sleeping('first');
    const second = sleeping('second');
    deps.getInstanceCount = () => state.getRuntimeInstanceCount();
    Object.assign(mocks.settings, { maxTotalInstances: 1 });
    try {
      state.setInstance({ id: 'busy', status: 'busy' } as Instance);
      await expect(manager.wakeInstance(first.id)).rejects.toThrow(/session limit/);
      expect(first.status).toBe('hibernated');
      expect(mocks.continuityResumeSession).not.toHaveBeenCalled();
      state.deleteInstance('busy');
      let release!: () => void;
      const resume = new Promise<null>(resolve => { release = () => resolve(null); });
      mocks.continuityResumeSession.mockReturnValueOnce(resume);
      const wake = manager.wakeInstance(first.id);
      expect(first.status).toBe('waking');
      await expect(manager.wakeInstance(second.id)).rejects.toThrow(/session limit/);
      expect(second.status).toBe('hibernated');
      first.abortController!.abort();
      release();
      await wake;
    } finally {
      Object.assign(mocks.settings, { maxTotalInstances: 0 });
      manager.destroy();
      state.destroy();
    }
  });
});
