import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import type { Instance } from '../../shared/types/instance.types';
import { clearWatcherNoticeSource, setWatcherNoticeSource, type WatcherNoticeSource } from '../session-watcher/watcher-notices';
import { sessionHostsActiveLoop } from '../orchestration/session-hosts-active-loop';
import { GovernedProposalStore } from '../memory/governed-proposal-store';

// ── Hoisted mocks (vi.mock factories are hoisted above const declarations) ────

const {
  mockTraceSink,
  mockRecordSpan,
  mockContinuity,
  mockRecordProviderThreadCompactionMarker,
  mockRecordLifecycleTrace,
  mockCrossModelReview,
} = vi.hoisted(() => ({
  mockTraceSink: { enqueue: vi.fn() },
  mockRecordSpan: vi.fn(),
  mockContinuity: {
    startTracking: vi.fn(),
    markConversationIncomplete: vi.fn(),
    captureConversationCheckpoint: vi.fn(() => 7),
    checkpointCompleteConversation: vi.fn(async () => undefined),
    stopTracking: vi.fn(),
    updateState: vi.fn(),
    addConversationEntry: vi.fn(),
    patchConversationEntry: vi.fn(async () => true),
  },
  mockRecordProviderThreadCompactionMarker: vi.fn(),
  mockRecordLifecycleTrace: vi.fn(),
  mockCrossModelReview: {
    bufferMessage: vi.fn(),
    onInstanceIdle: vi.fn().mockResolvedValue(undefined),
    cancelPendingReviews: vi.fn(),
    abortSupersededReviews: vi.fn(),
    on: vi.fn(),
  },
}));

vi.mock('../observability/provider-runtime-trace-sink', () => ({
  getProviderRuntimeTraceSink: vi.fn(() => mockTraceSink),
}));

vi.mock('../observability/otel-spans', () => ({
  recordProviderRuntimeEventSpan: mockRecordSpan,
}));

vi.mock('../observability/lifecycle-trace', () => ({
  recordLifecycleTrace: mockRecordLifecycleTrace,
}));

vi.mock('../session/session-continuity', () => ({
  getSessionContinuityManager: vi.fn(() => mockContinuity),
}));

vi.mock('./compaction-runtime', () => ({
  recordProviderThreadCompactionMarker: mockRecordProviderThreadCompactionMarker,
}));

vi.mock('../observability', () => ({}));
vi.mock('../observability/otel-setup', () => ({ getOrchestratorTracer: vi.fn(() => ({ startSpan: vi.fn(() => ({ end: vi.fn() })) })) }));
vi.mock('../context/compaction-coordinator', () => ({
  getCompactionCoordinator: vi.fn(() => ({ cleanupInstance: vi.fn(), onContextUpdate: vi.fn(), isCompacting: () => false })),
}));
vi.mock('../context/context-window-guard', () => ({ evaluateContextWindowGuard: vi.fn(() => ({ shouldWarn: false, allowed: true })) }));
vi.mock('../orchestration/cross-model-review-service', () => ({
  getCrossModelReviewService: vi.fn(() => mockCrossModelReview),
}));
vi.mock('../orchestration/debate-coordinator', () => ({ getDebateCoordinator: vi.fn(() => ({})) }));
vi.mock('../orchestration/doom-loop-detector', () => ({ getDoomLoopDetector: vi.fn(() => ({ cleanupInstance: vi.fn(), on: vi.fn() })) }));
vi.mock('../orchestration/orchestration-activity-bridge', () => ({ getOrchestrationActivityBridge: vi.fn(() => ({ initialize: vi.fn() })) }));
vi.mock('../orchestration/multi-verify-coordinator', () => ({ getMultiVerifyCoordinator: vi.fn(() => ({})) }));
vi.mock('../memory/memory-monitor', () => ({ getMemoryMonitor: vi.fn(() => ({ on: vi.fn() })) }));
const mockObserverClearPrompt = vi.hoisted(() => vi.fn());
vi.mock('../remote/observer-server', () => ({ getRemoteObserverServer: vi.fn(() => ({ publishInstanceState: vi.fn(), publishInstanceOutput: vi.fn(), recordPrompt: vi.fn(), clearPrompt: mockObserverClearPrompt })) }));
vi.mock('../repo-jobs', () => ({ getRepoJobService: vi.fn(() => ({ on: vi.fn() })) }));
vi.mock('../process/load-balancer', () => ({ getLoadBalancer: vi.fn(() => ({ removeMetrics: vi.fn(), updateMetrics: vi.fn() })) }));
vi.mock('../workflows/workflow-manager', () => ({ getWorkflowManager: vi.fn(() => ({ cleanupInstance: vi.fn() })) }));
vi.mock('../orchestration/session-hosts-active-loop', () => ({ sessionHostsActiveLoop: vi.fn(() => false) }));
vi.mock('../state', () => ({ getAppStore: vi.fn(), setGlobalState: vi.fn() }));

// ── Non-hoisted mocks (not used inside vi.mock factories) ─────────────────────

const mockSendToRenderer = vi.fn();

import { setupInstanceEventForwarding } from './instance-event-forwarding';
import { _resetContextEngineForTesting, getContextEngine } from '../context/context-engine';

function buildManager(instances: Record<string, unknown> = {}): import('../instance/instance-manager').InstanceManager {
  const emitter = new EventEmitter();
  const mgr = Object.assign(emitter, {
    getInstance: (id: string) => instances[id] ?? null,
    getOrchestrationHandler: () => Object.assign(new EventEmitter(), {}),
  });
  return mgr as unknown as import('../instance/instance-manager').InstanceManager;
}

afterEach(() => GovernedProposalStore._resetForTesting());

describe('desktop completion notices', () => {
  const notifyAgentCompleted = vi.fn();
  const notifySessionNeedsYou = vi.fn();
  const watcher: WatcherNoticeSource = { outcomeForIdle: vi.fn() };

  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    clearWatcherNoticeSource(watcher);
    _resetContextEngineForTesting();
  });

  function finishTurn(overrides: Partial<Instance> | null) {
    const session = { id: 'session', displayName: 'Check reports', parentId: null, ...overrides };
    const manager = buildManager(overrides === null ? {} : { session });
    setupInstanceEventForwarding({ instanceManager: manager,
      windowManager: { sendToRenderer: mockSendToRenderer, notifyAgentCompleted, notifySessionNeedsYou } as never,
      isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
    for (const status of ['busy', 'idle', 'idle']) {
      manager.emit('instance:batch-update', { updates: [{ instanceId: 'session', status }] });
    }
  }

  it.each([{ type: 'local' }, { type: 'remote', nodeId: 'other' }] as const)('notifies once for a $type main session', executionLocation => {
    finishTurn({ executionLocation });
    expect(notifyAgentCompleted).toHaveBeenCalledExactlyOnceWith('session', 'Check reports');
  });

  it.each([
    ['child', { parentId: 'lead' }],
    ['remote helper without a parent', { metadata: { spawnDepth: 1, hideFromProjectRail: true, spendPurpose: 'remote-node' } }],
    ['hidden session', { metadata: { hideFromProjectRail: true } }],
    ['reviewer', { metadata: { spendPurpose: 'review' } }],
    ['queue worker', { metadata: { planQueueRole: 'worker' } }],
    ['queue check', { metadata: { spendPurpose: 'plan-queue' } }],
    ['hidden automation', { metadata: { automationId: 'job', automationHidden: true } }],
    ['temporary chat', { metadata: { automationHidden: true } }],
    ['another phone user', { metadata: { mobileProfileId: 'member' } }],
    ['replaced session', { cancelledForEdit: true, supersededBy: 'new' }],
    ['removed session', null],
  ] as const)('skips a %s without skipping turn bookkeeping', (_label, overrides) => {
    finishTurn(overrides);
    expect(notifyAgentCompleted).not.toHaveBeenCalled();
    if (overrides) expect(getContextEngine().getStatus('session').lastTurnStatus).toBe('idle');
  });

  it('leaves loop updates to the separate loop notices', () => {
    vi.mocked(sessionHostsActiveLoop).mockReturnValueOnce(true);
    finishTurn({});
    expect(notifyAgentCompleted).not.toHaveBeenCalled();
  });

  it('still delivers a question in place of a completion', async () => {
    const flag = { instanceId: 'session', requestCount: 2, question: 'Which report?', closing: 'Which report?',
      acceptsYes: false, since: 1, stop: 'asked_for_information' as const };
    vi.mocked(watcher.outcomeForIdle).mockResolvedValueOnce({ instanceId: 'session', requestCount: 2, outcome: 'needs_you', flag });
    setWatcherNoticeSource(watcher);
    finishTurn({});
    await vi.waitFor(() => expect(notifySessionNeedsYou).toHaveBeenCalledExactlyOnceWith('session', 'Check reports', 'Which report?', 2));
    expect(notifyAgentCompleted).not.toHaveBeenCalled();
  });
});

describe('user-action notification forwarding', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => _resetContextEngineForTesting());
  it('passes the request and the actual session display name to the window manager', () => {
    const orchestration = new EventEmitter();
    const manager = buildManager({ 'inst-1': { displayName: 'Fix login' } });
    vi.spyOn(manager, 'getOrchestrationHandler').mockReturnValue(orchestration as never);
    const notifyUserActionRequest = vi.fn();
    setupInstanceEventForwarding({ instanceManager: manager,
      windowManager: { sendToRenderer: mockSendToRenderer, notifyUserActionRequest } as never,
      isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
    const request = { id: 'request-1', instanceId: 'inst-1', requestType: 'ask_questions',
      title: 'Question', message: 'Choose a mode', createdAt: 1 };
    orchestration.emit('user-action-request', request);
    expect(notifyUserActionRequest).toHaveBeenCalledWith(request, 'Fix login');
  });
});

describe('temporary chat recovery', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => _resetContextEngineForTesting());
  it('saves attention changes once and clears the request when the agent resumes', async () => {
    const manager = buildManager({
      temp: { metadata: { automationHidden: true } },
      own: {},
      run: { metadata: { automationHidden: true, automationId: 'scheduled' } },
    });
    setupInstanceEventForwarding({ instanceManager: manager,
      windowManager: { sendToRenderer: mockSendToRenderer } as never,
      isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
    for (const status of ['waiting_for_permission', 'waiting_for_permission', 'busy', 'failed']) {
      manager.emit('instance:batch-update', {
        updates: ['temp', 'own', 'run'].map(instanceId => ({ instanceId, status })),
      });
    }
    await vi.waitFor(() => expect(mockContinuity.updateState).toHaveBeenCalledTimes(3));
    expect(mockContinuity.updateState.mock.calls).toStrictEqual([
      ['temp', { throwawayAttentionStatus: 'waiting_for_permission' }],
      ['temp', { throwawayAttentionStatus: undefined }],
      ['temp', { throwawayAttentionStatus: 'failed' }],
    ]);
  });
});

describe('saved model setting forwarding', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => _resetContextEngineForTesting());
  it('tells open windows when a session start moved a saved model setting', () => {
    const manager = buildManager();
    setupInstanceEventForwarding({ instanceManager: manager,
      windowManager: { sendToRenderer: mockSendToRenderer, notifyUserActionRequest: vi.fn() } as never,
      isStatelessExecProvider: () => false, getNodeLatencyForInstance: () => undefined });
    const change = { key: 'crossModelReviewModelByProvider', value: { antigravity: 'Gemini 4 Neon (Medium)' } };
    manager.emit('instance:saved-setting-changed', change);
    expect(mockSendToRenderer).toHaveBeenCalledWith('settings:changed', change);
  });
});
