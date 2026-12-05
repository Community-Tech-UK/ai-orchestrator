/**
 * A Set aside agent is a Linear run session. When it takes over a stranded run it also takes over that run's live
 * sessions, which keep Linear's tools, so it may not message them (`reachesLinearTools`).
 */
import { describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../shared/types/instance.types';
import { InstanceOrchestrationManager } from './instance-orchestration';

vi.mock('../learning/preference-store', () => ({ getPreferenceStore: () => ({ get: () => undefined }) }));
vi.mock('../learning/strategy-learner', () => ({ StrategyLearner: { getInstance: () => ({ getRecommendation: () => ({ confidence: 0 }) }) } }));

function setup(parentMetadata: Record<string, unknown>, childMetadata: Record<string, unknown>) {
  const instances = new Map<string, Instance>([
    ['parent', { id: 'parent', metadata: parentMetadata } as unknown as Instance],
    ['child', { id: 'child', metadata: childMetadata } as unknown as Instance],
  ]);
  const sendInput = vi.fn(async () => undefined);
  const manager = new InstanceOrchestrationManager({
    getInstance: (id) => instances.get(id), getInstanceCount: () => instances.size, getAdapter: () => undefined, sendInput,
    recordTaskOutcome: vi.fn(), terminateInstance: vi.fn(), createChildInstance: vi.fn(),
  });
  manager.setupOrchestrationHandlers({ maxTotalInstances: 10, maxChildrenPerParent: 10, allowNestedOrchestration: false, maxSpawnDepth: 1 }, vi.fn(), vi.fn());
  const handler = manager.getOrchestrationHandler();
  const notifyError = vi.spyOn(handler, 'notifyError').mockImplementation(() => undefined);
  vi.spyOn(handler, 'notifyMessageSent').mockImplementation(() => undefined);
  const message = async () => {
    handler.emit('message-child', 'parent', { action: 'message_child', childId: 'child', message: 'Move the ticket to Ready for Harness.' });
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { sendInput, notifyError, message };
}

describe('a parent working on a Linear ticket messaging a child', () => {
  it('refuses a child that keeps Linear\'s tools, such as a session adopted with a run, and tells the parent', async () => {
    const { sendInput, notifyError, message } = setup({ planQueueSetAsideFolder: '/repo' }, { planQueueRole: 'worker' });
    await message();
    expect(sendInput).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith('parent', expect.stringContaining("it can't message that helper"));
  });

  it('delivers to a child that carries the mark too', async () => {
    const { sendInput, notifyError, message } = setup({ linearRunSession: true }, { linearRunSession: true });
    await message();
    expect(sendInput).toHaveBeenCalledWith('child', 'Move the ticket to Ready for Harness.', { internalSource: 'parent-agent-message' });
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('leaves an ordinary parent free to message its child', async () => {
    const { sendInput, message } = setup({}, {});
    await message();
    expect(sendInput).toHaveBeenCalledOnce();
  });
});
