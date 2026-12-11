/**
 * LT-1293, with the real result storage and completion handler. A helper's report_result is stored, not sent to the
 * parent on its own: the parent hears it once, with the helper's completion, so a group's results are held and capped
 * together. A report still being written when the turn ends is waited for, so the parent never gets the
 * "Ended without a report" fallback instead.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InstanceChildCompletionHandler } from './instance-child-completion-handler';
import { ChildResultStorage } from '../orchestration/child-result-storage';
import { createInstance, type Instance } from '../../shared/types/instance.types';
import { InstanceOrchestrationManager } from './instance-orchestration';
import { handleReportResult, type OrchestrationChildOpsHost } from '../orchestration/orchestration-handler-child-ops';
import { formatAllChildrenCompleted } from '../orchestration/all-children-completed-message';
import { ALL_CHILDREN_PROMPT_CHAR_CAP } from './child-completion-summary';

vi.mock('../rlm/llm-service', () => ({ LLMService: { getInstance: () => ({ countTokens: (s: string) => s.length }) } }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
vi.mock('../session/artifact-attribution-store', () => ({ getArtifactAttributionStore: () => ({ registerArtifact: vi.fn() }) }));
vi.mock('../learning/preference-store', () => ({ getPreferenceStore: () => ({ get: () => undefined }) }));
vi.mock('../learning/strategy-learner', () => ({ StrategyLearner: { getInstance: () => ({ getRecommendation: () => ({ confidence: 0 }) }) } }));

const dirs: string[] = [];
afterEach(() => {
  ChildResultStorage._resetForTesting();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('a completion that starts while the report is being stored delivers the reported result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aio-report-race-'));
  dirs.push(dir);
  ChildResultStorage._resetForTesting();
  const storage = ChildResultStorage.getInstance({ storagePath: dir });
  const make = (id: string, parentId: string | null): Instance => ({
    ...createInstance({ workingDirectory: '/tmp', provider: 'claude' }), id, parentId, displayName: id, status: 'idle',
    createdAt: 100, outputBuffer: [{ id: `${id}-out`, timestamp: 100, type: 'assistant', content: 'Last words' }],
  });
  const parent = make('parent', null);
  const child = make('helper', 'parent');
  const orchestration = {
    notifyChildTerminated: vi.fn(() => ({ remainingChildren: 0 })),
    deliverChildCompleted: vi.fn(),
    getCompletedChildIds: vi.fn(() => ['helper']),
    getActiveChildCount: vi.fn(() => 0),
    notifyAllChildrenCompleted: vi.fn(),
  };
  const handler = new InstanceChildCompletionHandler({
    getInstance: (id) => (id === 'parent' ? parent : id === 'helper' ? child : undefined),
    addToOutputBuffer: vi.fn(), publishOutput: vi.fn(), terminateInstance: vi.fn(async () => undefined),
    getOrchestrationHandler: () => orchestration, storage,
    taskManager: { getTaskByChildId: () => null, cleanupChildTasks: () => undefined },
  });

  // Not awaited: the turn ends while the report is still being written.
  const reporting = storage.storeResult('helper', 'parent', 'Task', { action: 'report_result', summary: 'The real result.', success: true }, child.outputBuffer, 100);
  expect(storage.hasResult('helper')).toBe(false);
  await handler.handleChildExit('helper', child, 0);
  await reporting;
  handler.dispose();

  const [, summaries] = orchestration.notifyAllChildrenCompleted.mock.calls[0];
  expect(summaries).toMatchObject([{ childId: 'helper', summary: 'The real result.', success: true }]);
  expect((await storage.getChildSummary('helper'))?.summary).toBe('The real result.');
});

it('seven helpers that each report about 2,000 characters wake the parent once, within the cap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aio-report-seven-'));
  dirs.push(dir);
  ChildResultStorage._resetForTesting();
  const storage = ChildResultStorage.getInstance({ storagePath: dir });
  const ids = Array.from({ length: 7 }, (_, i) => `helper-${i + 1}`);
  const instances = new Map<string, Instance>(['parent', ...ids].map((id, i) => [id, {
    ...createInstance({ workingDirectory: '/tmp', provider: 'claude' }), id, parentId: id === 'parent' ? null : 'parent',
    displayName: id === 'parent' ? 'Parent' : `Helper ${i}`, status: 'idle', createdAt: 100, outputBuffer: [],
  }]));
  const getInstance = (id: string): Instance | undefined => instances.get(id);

  // The real report_result command and the real listener that stores the result.
  const manager = new InstanceOrchestrationManager({
    getInstance, getInstanceCount: () => instances.size, getAdapter: () => undefined,
    sendInput: vi.fn(), recordTaskOutcome: vi.fn(), terminateInstance: vi.fn(), createChildInstance: vi.fn(),
  });
  manager.setupOrchestrationHandlers({ maxTotalInstances: 0, maxChildrenPerParent: 0, allowNestedOrchestration: false, maxSpawnDepth: 0 }, vi.fn(), vi.fn());
  const listener = manager.getOrchestrationHandler().listeners('report-result')[0] as (...args: unknown[]) => Promise<void>;
  const listening: Promise<void>[] = [];
  const injectResponse = vi.fn();
  const host: OrchestrationChildOpsHost = {
    getContext: (id) => ({ instanceId: id, workingDirectory: '/tmp', parentId: getInstance(id)?.parentId ?? null, childrenIds: [] }),
    isChildOfParent: () => true,
    injectResponse,
    emit: ((_event: string, ...args: unknown[]) => { listening.push(listener(...args)); return true; }) as OrchestrationChildOpsHost['emit'],
  };

  // The completion handler, with a parent whose helpers were all started together.
  let active = ids.length;
  const messages: string[] = [];
  const orchestration = {
    notifyChildTerminated: vi.fn(() => ({ remainingChildren: --active })),
    deliverChildCompleted: vi.fn(),
    getCompletedChildIds: vi.fn(() => ids),
    getActiveChildCount: vi.fn(() => active),
    notifyAllChildrenCompleted: vi.fn((_parentId: string, summaries: Parameters<typeof formatAllChildrenCompleted>[0], options?: Parameters<typeof formatAllChildrenCompleted>[1]) => {
      messages.push(formatAllChildrenCompleted(summaries, options));
    }),
  };
  const handler = new InstanceChildCompletionHandler({
    getInstance, addToOutputBuffer: vi.fn(), publishOutput: vi.fn(), terminateInstance: vi.fn(async () => undefined),
    getOrchestrationHandler: () => orchestration, storage,
    taskManager: { getTaskByChildId: () => null, cleanupChildTasks: () => undefined },
  });
  ids.forEach((id, i) => handler.noteSpawn('parent', id, i));

  for (const id of ids) {
    handleReportResult(host, id, { action: 'report_result', summary: `${id}: ${'finding '.repeat(250)}`, success: true });
    await handler.handleChildExit(id, getInstance(id)!, 0);
  }
  await Promise.all(listening);
  handler.dispose();

  expect(injectResponse).not.toHaveBeenCalled();
  expect(orchestration.deliverChildCompleted).not.toHaveBeenCalled();
  expect(messages).toHaveLength(1);
  expect(messages[0].length).toBeLessThanOrEqual(ALL_CHILDREN_PROMPT_CHAR_CAP);
  expect(messages[0]).toContain('more results are stored and not listed here');
  expect(messages[0]).toContain('"name": "Helper 1"');
  expect(messages[0]).not.toContain('Ended without a report');
  for (const id of ids) expect((await storage.getChildSummary(id))?.summary).toMatch(new RegExp(`^${id}: finding`));
});
