/**
 * LT-1293: a helper's `report_result` is stored at once, but reaches the parent once, with the helper's completion,
 * so a group's results are held and capped together. Only a session the completion path skips (an engine session)
 * still has its result forwarded when it reports.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../shared/types/instance.types';
import { InstanceOrchestrationManager } from './instance-orchestration';

const storage = vi.hoisted(() => ({
  storeResult: vi.fn(async () => ({ id: 'result-1', artifactCount: 0 })),
  getChildSummary: vi.fn(async (childId: string) => ({ childId, resultId: 'result-1', summary: 'Done.', success: true })),
}));
vi.mock('../orchestration/child-result-storage', () => ({ getChildResultStorage: () => storage }));
vi.mock('../learning/preference-store', () => ({ getPreferenceStore: () => ({ get: () => undefined }) }));
vi.mock('../learning/strategy-learner', () => ({ StrategyLearner: { getInstance: () => ({ getRecommendation: () => ({ confidence: 0 }) }) } }));

function reportFrom(child: Partial<Instance>): Promise<unknown> {
  const helper = { id: 'helper', parentId: 'parent', displayName: 'Helper', outputBuffer: [], createdAt: 0, ...child } as Instance;
  const manager = new InstanceOrchestrationManager({
    getInstance: (id) => (id === helper.id ? helper : undefined), getInstanceCount: () => 1, getAdapter: () => undefined,
    sendInput: vi.fn(), recordTaskOutcome: vi.fn(), terminateInstance: vi.fn(), createChildInstance: vi.fn(),
  });
  manager.setupOrchestrationHandlers({ maxTotalInstances: 0, maxChildrenPerParent: 0, allowNestedOrchestration: false, maxSpawnDepth: 0 }, vi.fn(), vi.fn());
  const listener = manager.getOrchestrationHandler().listeners('report-result')[0] as (...args: unknown[]) => Promise<void>;
  return new Promise((resolve) => {
    void listener(helper.id, { action: 'report_result', summary: 'Done.', success: true }, resolve);
  });
}

describe('report-result listener', () => {
  it('stores an ordinary helper\'s result and forwards nothing to the parent', async () => {
    await expect(reportFrom({ metadata: {} })).resolves.toBeNull();
    expect(storage.storeResult).toHaveBeenCalledWith('helper', 'parent', expect.any(String), expect.anything(), [], 0);
  });

  it('forwards an engine session\'s result, which its completion never reports', async () => {
    await expect(reportFrom({ metadata: { loopRunId: 'loop-1' } })).resolves.toMatchObject({ childId: 'helper', summary: 'Done.' });
  });
});
