import { expect, it } from 'vitest';
import { getDefaultAgent } from '../../shared/types/agent.types';
import { getMocks, makeFakeAdapter, makeHarness } from './__tests__/instance-lifecycle-source-diagnostics.fixture';
import { InstanceStateManager } from './instance-state';
import { sessionOwnerId } from './session-ownership';

it.each(['pending', 'published', 'failed', 'terminated'] as const)('reserves the original identity when the first restore is %s', async first => {
  const mocks = getMocks();
  mocks.resolveAgent.mockResolvedValue(getDefaultAgent());
  mocks.resolveCliType.mockResolvedValue('claude');
  mocks.resolveExecutionLocation.mockReturnValue({ type: 'local' });
  mocks.createAdapter.mockImplementation(() => makeFakeAdapter());
  mocks.getKnownModelsForCli.mockResolvedValue([]);
  const { manager, deps } = makeHarness();
  const state = new InstanceStateManager();
  deps.forEachInstance = callback => state.forEachRuntimeInstance(callback);
  deps.setInstance = instance => state.setInstance(instance);
  deps.setPendingInstance = instance => state.setPendingInstance(instance);
  deps.getInstance = id => state.getRuntimeInstance(id);
  const saved = { workingDirectory: '/tmp/project', provider: 'claude' as const, sessionOriginId: 'original',
    agentOpenedBy: { kind: 'project' as const, ownerId: 'opener' } };
  const recover = async () => (await manager.createUnpublishedInstance(saved)).instance;
  const reopen = () => manager.createInstance(saved);
  try {
    const original = await (first === 'pending' ? recover() : reopen());
    if (first === 'failed' || first === 'terminated') {
      await original.readyPromise;
      original.status = first;
    }
    const duplicate = await (first === 'pending' ? reopen() : recover());
    await Promise.all([original.readyPromise, duplicate.readyPromise]);
    expect(sessionOwnerId(original)).toBe('original');
    expect(original.agentOpenedBy).toEqual(saved.agentOpenedBy);
    expect(sessionOwnerId(duplicate)).toBe(duplicate.id);
    expect(duplicate.agentOpenedBy).toBeUndefined();
    // History removes a failed native attempt before creating the replacement.
    expect(state.deleteRuntimeInstance(original.id)).toBe(true);
    const replacement = await reopen();
    await replacement.readyPromise;
    expect(sessionOwnerId(replacement)).toBe('original');
    expect(replacement.agentOpenedBy).toEqual(saved.agentOpenedBy);
  } finally {
    manager.destroy();
    state.destroy();
  }
});
