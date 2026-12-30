/**
 * Tests for InterruptRespawnHandler — the Phase 1 P0 correctness fixes.
 *
 * Focused scenarios from the plan's PR 1 checklist:
 *   - accepted-without-completion: respawnPromise is created; force-abort net fires
 *   - never-settling completion: A3 deadline fires; instance recovers to idle
 *   - second-interrupt escalation: transitions immediately to cancelled (A1/A4)
 *   - process-exits-after-interrupt: non-interruptible status → interrupt() returns false
 */

import { assert, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { InterruptRespawnDeps } from './interrupt-respawn-handler';
import { _resetForTesting as resetTurnStarts, noteTurnStart, peekTurnStart } from '../turn-start-registry';
import type {
  Instance,
  InstanceStatus,
  OutputMessage,
} from '../../../shared/types/instance.types';
import type { CliAdapter } from '../../cli/adapters/adapter-factory';
import type { InterruptResult } from '../../cli/adapters/base-cli-adapter';

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

const {
  mockSupervisor,
  mockCircuitBreaker,
  mockContinuity,
  mockCreateAdapter,
  mockLogger,
  mockPlanSessionRecovery,
  mockSessionMutex,
  mockEmitInterruptBoundary,
} = vi.hoisted(() => ({
  mockSupervisor: { recordInterrupt: vi.fn(), recordTurnEnd: vi.fn(), recordAdapterSetup: vi.fn() },
  mockCircuitBreaker: { recordAttempt: vi.fn(() => 0), isOpen: vi.fn(() => false) },
  mockContinuity: {
    createSnapshot: vi.fn().mockResolvedValue(null),
    getSessionState: vi.fn(() => null),
    writeThroughIdentityLocked: vi.fn().mockResolvedValue(undefined),
    takeStoppedHelpers: vi.fn(async () => null),
  },
  mockCreateAdapter: vi.fn(),
  mockLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  mockPlanSessionRecovery: vi.fn(() => ({
    kind: 'fresh',
    reason: 'test fresh recovery',
    providerSessionPersisted: false,
  })),
  // getLockInfo defaults to null (uncontended) so no waitReason churn unless a
  // test opts into contention via mockReturnValue.
  mockSessionMutex: {
    acquire: vi.fn().mockResolvedValue(vi.fn()),
    getLockInfo: vi.fn(() => null as null | { source: string; acquiredAt: number; durationMs: number; owner?: { operation?: string } }),
  },
  mockEmitInterruptBoundary: vi.fn(),
}));

vi.mock('../../logging/logger', () => ({
  getLogger: () => mockLogger,
}));

vi.mock('../../../shared/utils/id-generator', () => ({
  generateId: vi.fn(() => 'test-id'),
}));

vi.mock('../../session/session-mutex', () => ({
  getSessionMutex: vi.fn(() => mockSessionMutex),
}));

vi.mock('../../session/session-turn-supervisor', () => ({
  getOrCreateTurnSupervisor: vi.fn(() => mockSupervisor),
}));

vi.mock('./respawn-circuit-breaker', () => ({
  getOrCreateCircuitBreaker: vi.fn(() => mockCircuitBreaker),
  _resetAllCircuitBreakersForTesting: vi.fn(),
}));

vi.mock('../../session/session-continuity', () => ({
  getSessionContinuityManagerIfInitialized: vi.fn(() => mockContinuity),
}));

vi.mock('./session-recovery', () => ({
  computeResumeConfigFingerprint: vi.fn(() => 'test-fingerprint'),
  planSessionRecovery: mockPlanSessionRecovery,
}));

vi.mock('../../display-items/interrupt-boundary-renderer', () => ({
  emitInterruptBoundaryDisplayMarker: mockEmitInterruptBoundary,
}));

vi.mock('../../providers/provider-runtime-service', () => ({
  getProviderRuntimeService: vi.fn(() => ({
    createAdapter: mockCreateAdapter,
  })),
}));

vi.mock('../../runtime/operation-deadline', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../runtime/operation-deadline')>();
  return real; // use real implementation — we test via timer advancement
});

import { InterruptRespawnHandler } from './interrupt-respawn-handler';
import { INTERRUPT_RESTARTED_NOTICE, INTERRUPT_SETTLED_NOTICE } from '../../../shared/copy/interrupt-copy';
import { RuntimeReconciler } from './runtime-reconciler';
import { getSelfWakeupTracker, SelfWakeupTracker } from '../self-wakeup-tracker';
import type { RuntimeReconcilerDeps } from './runtime-reconciler.types';

// ── Fake helpers ──────────────────────────────────────────────────────────────

function makeInstance(overrides: Partial<Instance> = {}): Instance {
  return {
    id: 'inst-1',
    status: 'busy',
    processId: 42,
    contextUsage: { used: 0, total: 100000 },
    adapterGeneration: 1,
    restartEpoch: 0,
    messageGenerationId: 0,
    respawnPromise: undefined,
    activeTurnId: 'turn-1',
    interruptRequestId: undefined,
    interruptRequestedAt: undefined,
    interruptPhase: undefined,
    lastTurnOutcome: undefined,
    lastActivity: Date.now(),
    cancelledForEdit: false,
    provider: 'claude',
    model: 'claude-3-5-sonnet',
    name: 'Test Instance',
    workingDirectory: '/tmp',
    createdAt: Date.now(),
    agentId: 'agent-1',
    ...overrides,
  } as unknown as Instance;
}

function makeAdapter(overrides: Partial<CliAdapter> = {}): CliAdapter {
  return {
    getName: vi.fn(() => 'claude-cli'),
    interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    isRunning: vi.fn(() => false),
    terminate: vi.fn().mockResolvedValue(undefined),
    sendInput: vi.fn().mockResolvedValue(undefined),
    removeAllListeners: vi.fn(),
    spawn: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
    off: vi.fn(),
    ...overrides,
  } as unknown as CliAdapter;
}

interface DiagnosticError extends Error {
  code?: string;
  cause?: unknown;
  metadata?: Record<string, unknown>;
}

function makeDiagnosticError(
  message: string,
  nameAlias: string,
  codeAlias: string,
): DiagnosticError {
  const cause = Object.assign(new Error(`nested failure for ${nameAlias}`), {
    code: `CAUSE_${codeAlias}`,
    metadata: { recoveryRef: nameAlias },
  });
  cause.name = `Cause_${codeAlias}`;
  const error = Object.assign(new Error(message), {
    code: `PROVIDER_${codeAlias}`,
    cause,
    metadata: { sessionRef: nameAlias },
  }) as DiagnosticError;
  error.name = `Provider_${nameAlias}`;
  return error;
}

interface FakeDepsState {
  instance: Instance | undefined;
  adapter: CliAdapter | undefined;
  queueUpdateCalls: unknown[][];
  outputMessages: OutputMessage[];
  transitions: InstanceStatus[];
}

function makeDeps(state: FakeDepsState): InterruptRespawnDeps {
  const deps: InterruptRespawnDeps = {
    getInstance: () => state.instance,
    getAdapter: () => state.adapter,
    setAdapter: (_id, a) => { state.adapter = a; },
    deleteAdapter: () => { state.adapter = undefined; },
    queueUpdate: (...args) => { state.queueUpdateCalls.push(args); },
    markInterrupted: vi.fn(),
    clearInterrupted: vi.fn(),
    addToOutputBuffer: (_inst, msg) => state.outputMessages.push(msg),
    setupAdapterEvents: vi.fn(),
    transitionState: (inst, newState) => {
      inst.status = newState;
      state.transitions.push(newState);
    },
    getAdapterRuntimeCapabilities: vi.fn(() => ({
      supportsResume: false, supportsForkSession: false,
      supportsNativeCompaction: false, supportsPermissionPrompts: false,
      supportsDeferPermission: false, selfManagedAutoCompaction: false,
    })),
    resolveCliTypeForInstance: vi.fn().mockResolvedValue('claude'),
    getMcpConfig: vi.fn(() => []),
    getBrowserGatewayMcpOptions: vi.fn(() => null),
    getPermissionHookPath: vi.fn(() => undefined),
    waitForResumeHealth: vi.fn().mockResolvedValue(true),
    waitForAdapterWritable: vi.fn().mockResolvedValue(true),
    buildReplayContinuityMessage: vi.fn(() => 'replay preamble'),
    buildFallbackHistory: vi.fn().mockResolvedValue('fallback history'),
    applyRecoveryRespawn: undefined as unknown as InterruptRespawnDeps['applyRecoveryRespawn'],
    getRtkSpawnConfig: () => undefined,
    emitOutput: vi.fn(),
  };
  // Real spawn core so the fallback-ordering tests keep exercising the actual
  // logic — a RuntimeReconciler wired to the same fake state, exactly like the
  // lifecycle wiring in production. Only the members applyRecoveryRespawn uses
  // are provided.
  const reconciler = new RuntimeReconciler({
    getInstance: deps.getInstance,
    setAdapter: deps.setAdapter,
    setupAdapterEvents: deps.setupAdapterEvents,
    createRuntimeAdapter: (cliType: unknown, options: unknown, executionLocation: unknown) =>
      mockCreateAdapter(cliType, options, executionLocation),
    waitForResumeHealth: (id: string) => deps.waitForResumeHealth(id),
    buildReplayContinuityMessage: deps.buildReplayContinuityMessage,
    buildFallbackHistory: deps.buildFallbackHistory,
    spawnConfigBuilder: { getMcpConfig: deps.getMcpConfig, getBrowserGatewayMcpOptions: deps.getBrowserGatewayMcpOptions },
  } as unknown as RuntimeReconcilerDeps);
  deps.applyRecoveryRespawn = (instanceId, request, hooks) =>
    reconciler.applyRecoveryRespawn(instanceId, request, hooks);
  return deps;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('InterruptRespawnHandler.interrupt()', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns false when instance is not found', () => {
    const state: FakeDepsState = { instance: undefined, adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));
    expect(handler.interrupt('inst-1')).toBe(false);
  });

  it('returns false when adapter is not found', () => {
    const state: FakeDepsState = { instance: makeInstance(), adapter: undefined, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));
    expect(handler.interrupt('inst-1')).toBe(false);
  });

  it('returns false when instance is in non-interruptible status', () => {
    const state: FakeDepsState = { instance: makeInstance({ status: 'idle' }), adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));
    expect(handler.interrupt('inst-1')).toBe(false);
  });

  it('returns false when adapter.interrupt() returns rejected', () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'rejected', reason: 'not supported' } as InterruptResult)),
    });
    const state: FakeDepsState = { instance: makeInstance({ status: 'busy' }), adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));
    expect(handler.interrupt('inst-1')).toBe(false);
    // No state transition should occur
    expect(state.transitions).toHaveLength(0);
  });

  it('redacts crash-recovery identity from a rejected interrupt completion', async () => {
    const replacementAlias = 'interrupt-completion-replacement-fixture-placeholder';
    const sourceAlias = 'interrupt-completion-source-fixture-placeholder';
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({
        status: 'accepted',
        completion: Promise.reject(makeDiagnosticError(
          `completion failed for ${replacementAlias}`,
          sourceAlias,
          replacementAlias,
        )),
      } as InterruptResult)),
    });
    const instance = makeInstance({
      status: 'busy', sessionId: replacementAlias, providerSessionId: replacementAlias,
      historyThreadId: sourceAlias,
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    const state: FakeDepsState = {
      instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [],
    };
    const handler = new InterruptRespawnHandler(makeDeps(state));
    vi.clearAllMocks();

    handler.interrupt('inst-1');
    await vi.waitFor(() => expect(state.outputMessages).toHaveLength(1));

    expect(JSON.stringify({
      output: state.outputMessages,
      logs: Object.fromEntries(Object.entries(mockLogger).map(
        ([level, log]) => [level, log.mock.calls],
      )),
    })).not.toContain(replacementAlias);
    expect(JSON.stringify({
      output: state.outputMessages,
      logs: Object.fromEntries(Object.entries(mockLogger).map(
        ([level, log]) => [level, log.mock.calls],
      )),
    })).not.toContain(sourceAlias);
  });

  // LT-1228: Codex reports a turn id. The settled update after Stop carried the id still held from the interrupt,
  // and an explicit id outranks the idle status in the window, so Continue was never offered.
  it('a Stop on a provider that reports a turn id settles to idle with no active turn id in the update', async () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted', turnId: 'turn-codex-1', completion: Promise.resolve({ status: 'interrupted', turnId: 'turn-codex-1' }) } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy', provider: 'codex', activeTurnId: 'turn-codex-1' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');
    await vi.waitFor(() => expect(instance.status).toBe('idle'));

    const interrupting = state.queueUpdateCalls.find((call) => call[1] === 'interrupting');
    assert.isDefined(interrupting);
    expect((interrupting[7] as { activeTurnId?: string }).activeTurnId).toBe('turn-codex-1');
    const settled = state.queueUpdateCalls.filter((call) => call[1] === 'idle').at(-1);
    assert.isDefined(settled);
    expect((settled[7] as { activeTurnId?: string }).activeTurnId).toBeUndefined();
    expect(instance.activeTurnId).toBeUndefined();
    expect(instance.lastTurnOutcome).toBe('interrupted');
  });

  it('a force-cancelled Stop reports no active turn id either', async () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted', turnId: 'turn-codex-2' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy', provider: 'codex', activeTurnId: 'turn-codex-2' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');
    vi.advanceTimersByTime(31_000);
    await Promise.resolve();

    const cancelled = state.queueUpdateCalls.filter((call) => call[1] === 'cancelled').at(-1);
    assert.isDefined(cancelled);
    expect((cancelled[7] as { activeTurnId?: string }).activeTurnId).toBeUndefined();
  });

  it('accepted-without-completion: transitions to interrupting and creates respawnPromise', () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    const result = handler.interrupt('inst-1');

    expect(result).toBe(true);
    expect(state.transitions).toContain('interrupting');
    expect(instance.respawnPromise).toBeInstanceOf(Promise);
  });

  it('accepted-without-completion: force-abort net fires and transitions to cancelled', async () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');
    expect(instance.respawnPromise).toBeInstanceOf(Promise);

    // Advance past INTERRUPT_FORCE_ABORT_MS (30_000)
    vi.advanceTimersByTime(31_000);
    await Promise.resolve(); // flush microtasks

    expect(state.transitions).toContain('cancelled');
    expect(instance.respawnPromise).toBeUndefined();
    expect(instance.interruptPhase).toBe('escalated');
  });

  it('force-abort net stands down when a respawn has replaced the adapter', async () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');
    expect(state.transitions).toContain('interrupting');

    // Simulate an in-flight respawn installing a healthy replacement adapter
    // before the force-abort deadline.
    const replacement = makeAdapter();
    state.adapter = replacement;

    vi.advanceTimersByTime(31_000);
    await Promise.resolve();

    // The net must NOT force-cancel the recovered session, tear down the
    // replacement adapter, or emit a contradictory "force-cancelled" banner.
    expect(state.transitions).not.toContain('cancelled');
    expect(replacement.terminate).not.toHaveBeenCalled();
    expect(state.outputMessages.some((m) => /force-cancelled/i.test(m.content))).toBe(false);
  });

  it('user interrupt suppresses unexpected-exit auto-respawn (sets autoRespawnSuppressedUntil past the force-abort window)', () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    const before = Date.now();
    handler.interrupt('inst-1');

    expect(instance.autoRespawnSuppressedUntil).toBeDefined();
    // Must cover at least the 30s force-abort window so a CLI exit during
    // interrupt handling cannot resurrect the session and continue the model.
    expect(instance.autoRespawnSuppressedUntil!).toBeGreaterThan(before + 30_000);
  });

  it('noteInterruptSettled disarms the force-abort net when the CLI settles in place', async () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');
    expect(instance.respawnPromise).toBeInstanceOf(Promise);

    // Simulate the resident CLI settling back to idle (the status handler would
    // have already transitioned the instance) and notify the handler.
    instance.status = 'idle';
    handler.noteInterruptSettled('inst-1');

    // The net is disarmed: respawn promise resolved, interrupt marked completed.
    expect(instance.respawnPromise).toBeUndefined();
    expect(instance.interruptPhase).toBe('completed');

    // Advancing past the 30s deadline must NOT force-cancel the healthy session.
    vi.advanceTimersByTime(31_000);
    await Promise.resolve();

    expect(state.transitions).not.toContain('cancelled');
    expect(adapter.terminate).not.toHaveBeenCalled();
    expect(state.outputMessages.some((m) => /force-cancelled/i.test(m.content))).toBe(false);
  });

  it('records a completed in-place Stop and allows a later resident process exit to recover', () => {
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');
    expect(instance.autoRespawnSuppressedUntil).toBeGreaterThan(Date.now());
    instance.status = 'idle';
    handler.noteInterruptSettled('inst-1');

    expect(instance.autoRespawnSuppressedUntil).toBeUndefined();
    expect(mockEmitInterruptBoundary).toHaveBeenCalledWith(instance, expect.objectContaining({
      phase: 'completed', outcome: 'cancelled', requestId: instance.interruptRequestId,
    }), expect.anything());
    expect(state.outputMessages).toContainEqual(expect.objectContaining({
      content: 'Stopped. Ready for your next message.',
    }));
    expect(state.queueUpdateCalls.at(-1)?.[0]).toBe('inst-1');
    expect(state.queueUpdateCalls.at(-1)?.[1]).toBe('idle');
    expect(state.queueUpdateCalls.at(-1)?.[7]).toMatchObject({
      interruptPhase: 'completed', lastTurnOutcome: 'interrupted',
    });
    expect(state.queueUpdateCalls.at(-1)?.[10]).toBeNull();
  });

  it('noteInterruptSettled is a no-op when no interrupt is in flight', () => {
    const instance = makeInstance({ status: 'idle' });
    const state: FakeDepsState = { instance, adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    // No interrupt armed — must not touch interrupt bookkeeping.
    handler.noteInterruptSettled('inst-1');

    expect(instance.interruptPhase).toBeUndefined();
    expect(state.transitions).toHaveLength(0);
  });

  it('second-interrupt escalation: transitions to cancelled immediately', () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1'); // first — goes to 'interrupting'
    expect(state.transitions).toContain('interrupting');

    handler.interrupt('inst-1'); // second — should escalate immediately

    expect(state.transitions).toContain('interrupt-escalating');
    expect(state.transitions).toContain('cancelled');
    expect(instance.respawnPromise).toBeUndefined(); // resolved by escalation
    expect(instance.interruptPhase).toBe('escalated');
  });

  it('second-interrupt escalation: deletes adapter so no further operations can use it', () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const deps = makeDeps(state);
    const deleteAdapterSpy = vi.spyOn(deps, 'deleteAdapter');
    const handler = new InterruptRespawnHandler(deps);

    handler.interrupt('inst-1'); // accepted → interrupting
    handler.interrupt('inst-1'); // escalation

    expect(deleteAdapterSpy).toHaveBeenCalledWith('inst-1');
    expect(state.adapter).toBeUndefined(); // deleted by escalation path
  });

  it('never-settling completion: A3 deadline fires; force-abort net handles cleanup (NOT idle at 15s)', async () => {
    let completionResolve: (v: { status: 'interrupted' }) => void;
    const neverSettles = new Promise<{ status: 'interrupted' }>((_resolve) => {
      completionResolve = _resolve;
    });
    void completionResolve!; // prevent unused warning

    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted', completion: neverSettles } as unknown as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');
    expect(state.transitions).toContain('interrupting');

    // Advance past INTERRUPT_COMPLETION_DEADLINE_MS (15s) — handleInterruptCompletion
    // returns early (A3 fix). Force-abort net is still armed; instance NOT idle yet.
    vi.advanceTimersByTime(16_000);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(state.transitions).not.toContain('idle');
    expect(instance.respawnPromise).toBeDefined(); // force-abort not yet fired

    // Advance to 31s total — force-abort net fires, terminates adapter, settles to 'cancelled'.
    vi.advanceTimersByTime(15_000);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(adapter.terminate).toHaveBeenCalledWith(true);
    expect(state.transitions).toContain('cancelled');
    expect(instance.respawnPromise).toBeUndefined();
  });

  it('records interrupt in SessionTurnSupervisor when accepted', () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');

    expect(mockSupervisor.recordInterrupt).toHaveBeenCalledOnce();
  });

  it('sets interrupt-ack waitReason when interrupt is accepted', () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');

    // The interrupting queueUpdate (arg index 10) should include interrupt-ack waitReason.
    const interruptingCall = state.queueUpdateCalls.find(args => args[1] === 'interrupting');
    expect(interruptingCall).toBeDefined();
    expect((interruptingCall![10] as { kind?: string } | null | undefined)?.kind).toBe('interrupt-ack');
  });

  it('force-abort net clears waitReason in cancelled queueUpdate', async () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');

    vi.advanceTimersByTime(31_000);
    await Promise.resolve();

    // The force-abort 'cancelled' queueUpdate (arg index 10) should be null (clear).
    const cancelledCall = state.queueUpdateCalls.find(args => args[1] === 'cancelled');
    expect(cancelledCall).toBeDefined();
    expect(cancelledCall![10]).toBeNull();
  });

  it('second-interrupt escalation clears waitReason in cancelled queueUpdate', () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({ status: 'accepted' } as InterruptResult)),
    });
    const instance = makeInstance({ status: 'busy' });
    const state: FakeDepsState = { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1'); // first — goes to 'interrupting'
    handler.interrupt('inst-1'); // second — escalates to cancelled

    const cancelledCall = state.queueUpdateCalls.find(args => args[1] === 'cancelled');
    expect(cancelledCall).toBeDefined();
    expect(cancelledCall![10]).toBeNull();
  });
});

describe('InterruptRespawnHandler.respawnAfterInterrupt() — mutex waitReason (C3/§4.G)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCircuitBreaker.recordAttempt.mockReturnValue(0);
    mockSessionMutex.acquire.mockResolvedValue(vi.fn());
    mockSessionMutex.getLockInfo.mockReturnValue(null);
  });

  it('surfaces a `mutex` waitReason when the session lock is contended, then clears it', async () => {
    // status 'cancelled' makes shouldAbortRespawn() return true right after the
    // lock is acquired, so respawn exits before spawning a new adapter.
    const instance = makeInstance({ status: 'cancelled' });
    const state: FakeDepsState = { instance, adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    mockSessionMutex.getLockInfo.mockReturnValue({
      source: 'autosave', acquiredAt: Date.now(), durationMs: 1234, owner: { operation: 'save' },
    });

    await handler.respawnAfterInterrupt('inst-1');

    const mutexCalls = state.queueUpdateCalls.filter(
      (args) => (args[10] as { kind?: string } | null)?.kind === 'mutex',
    );
    expect(mutexCalls).toHaveLength(1);
    expect(mutexCalls[0][10]).toMatchObject({ kind: 'mutex', operation: 'respawn', owner: 'save' });

    // The reason must be cleared (null) after we own the lock.
    const idx = state.queueUpdateCalls.indexOf(mutexCalls[0]);
    const clearedAfter = state.queueUpdateCalls.slice(idx + 1).some((args) => args[10] === null);
    expect(clearedAfter).toBe(true);
  });

  it('does not churn waitReason when the session lock is uncontended', async () => {
    const instance = makeInstance({ status: 'cancelled' });
    const state: FakeDepsState = { instance, adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const handler = new InterruptRespawnHandler(makeDeps(state));

    mockSessionMutex.getLockInfo.mockReturnValue(null);

    await handler.respawnAfterInterrupt('inst-1');

    const mutexCalls = state.queueUpdateCalls.filter(
      (args) => (args[10] as { kind?: string } | null)?.kind === 'mutex',
    );
    expect(mutexCalls).toHaveLength(0);
  });
});

describe('InterruptRespawnHandler recovery replay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTurnStarts();
    mockCircuitBreaker.recordAttempt.mockReturnValue(0);
    mockPlanSessionRecovery.mockReturnValue({
      kind: 'fresh',
      reason: 'test fresh recovery',
      providerSessionPersisted: false,
    });
    mockSessionMutex.getLockInfo.mockReturnValue(null);
  });

  it('queues fresh-session continuity for the next user turn instead of running replay under the session lock', async () => {
    const release = vi.fn();
    // Mirror the real mutex: after acquire, getLockInfo reports a holder —
    // applyRecoveryRespawn asserts the caller holds the session lock.
    mockSessionMutex.acquire.mockImplementation(async () => {
      mockSessionMutex.getLockInfo.mockReturnValue({
        source: 'respawn-unexpected', acquiredAt: Date.now(), durationMs: 0,
      });
      return release;
    });
    const previousAdapter = makeAdapter();
    const replacementAdapter = makeAdapter({
      spawn: vi.fn().mockResolvedValue(84),
    });
    mockCreateAdapter.mockReturnValue(replacementAdapter);
    const instance = makeInstance({
      status: 'respawning',
      executionLocation: { type: 'local' },
      outputBuffer: [{
        id: 'user-1',
        type: 'user',
        content: 'Keep this context',
        timestamp: Date.now(),
      }],
      sessionId: 'old-session',
    });
    const state: FakeDepsState = {
      instance,
      adapter: previousAdapter,
      queueUpdateCalls: [],
      outputMessages: [],
      transitions: [],
    };
    const deps = makeDeps(state);
    deps.queueContinuityPreamble = vi.fn();
    const handler = new InterruptRespawnHandler(deps);

    await handler.respawnAfterUnexpectedExit('inst-1');

    expect(deps.queueContinuityPreamble).toHaveBeenCalledWith('inst-1', 'replay preamble');
    expect(replacementAdapter.sendInput).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(instance.status).toBe('idle');
  });

  it.each([
    ['interrupt', (handler: InterruptRespawnHandler) => handler.respawnAfterInterrupt('inst-1')],
    ['automatic', (handler: InterruptRespawnHandler) => handler.respawnAfterUnexpectedExit('inst-1')],
  ])('sends the %s respawn recovery turn with no start label left by the unfinished turn', async (_kind, runRespawn) => {
    mockSessionMutex.acquire.mockImplementation(async () => {
      mockSessionMutex.getLockInfo.mockReturnValue({
        source: 'respawn', acquiredAt: Date.now(), durationMs: 0,
      });
      return vi.fn();
    });
    const replacementAdapter = makeAdapter({ spawn: vi.fn().mockResolvedValue(84) });
    mockCreateAdapter.mockReturnValue(replacementAdapter);
    const instance = makeInstance({
      status: 'respawning',
      executionLocation: { type: 'local' },
      outputBuffer: [{ id: 'user-1', type: 'user', content: 'Keep this context', timestamp: Date.now() }],
      sessionId: 'old-session',
    });
    const state: FakeDepsState = {
      instance, adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [],
    };
    const handler = new InterruptRespawnHandler(makeDeps(state));
    // The turn being interrupted was started by a person and never reached a completion.
    noteTurnStart('inst-1', 'person');

    await runRespawn(handler);

    expect(replacementAdapter.sendInput).toHaveBeenCalledWith('replay preamble');
    expect(peekTurnStart('inst-1')).toBeUndefined();
  });

  it('terminates a still-running previous CLI process before spawning the replacement', async () => {
    // The self-permission-grant restart invokes respawnAfterUnexpectedExit on a
    // LIVE instance. The old process must be torn down (listeners off, waited
    // exit) before a new process resumes the same session id, or two writers
    // race on one session transcript.
    const release = vi.fn();
    mockSessionMutex.acquire.mockImplementation(async () => {
      mockSessionMutex.getLockInfo.mockReturnValue({
        source: 'respawn-unexpected', acquiredAt: Date.now(), durationMs: 0,
      });
      return release;
    });
    const previousAdapter = makeAdapter({
      isRunning: vi.fn(() => true),
    });
    const replacementAdapter = makeAdapter({
      spawn: vi.fn().mockResolvedValue(85),
    });
    mockCreateAdapter.mockReturnValue(replacementAdapter);
    const instance = makeInstance({
      status: 'respawning',
      executionLocation: { type: 'local' },
      sessionId: 'live-session',
      outputBuffer: [],
    });
    const state: FakeDepsState = {
      instance,
      adapter: previousAdapter,
      queueUpdateCalls: [],
      outputMessages: [],
      transitions: [],
    };
    const handler = new InterruptRespawnHandler(makeDeps(state));
    const now = Date.now();
    getSelfWakeupTracker().observe('inst-1', { kind: 'requested', toolUseId: 'live-wake', requestedAt: now, delaySeconds: 600, dueAt: now + 600_000, reason: '' });

    try {
      await handler.respawnAfterUnexpectedExit('inst-1');
    } finally {
      SelfWakeupTracker._resetForTesting();
    }

    expect(previousAdapter.removeAllListeners).toHaveBeenCalled();
    expect(previousAdapter.terminate).toHaveBeenCalledWith(true);
    expect(release).toHaveBeenCalledOnce();
    // The killed process took Claude's wake-up timer with it, and its exit no longer reaches the exit handler.
    expect(instance.outputBuffer.map((message) => message.content))
      .toContain('Claude stopped running before its wake-up was due, so the wake-up will not happen.');
  });

  it.each([
    { label: 'stuck-detector respawn of a busy instance', status: 'busy' as const, torn: true },
    { label: 'interrupt respawn (the CLI already exited)', status: 'respawning' as const, torn: false },
  ])('respawnAfterInterrupt: $label → previous adapter torn down: $torn', async ({ status, torn }) => {
    // The stuck detector respawns a LIVE process. Before the fix the old
    // OpenCode process kept running beside its replacement (it4rjmax0,
    // ix8csfgps) and its orphaned prompt later surfaced a phantom failure.
    const release = vi.fn();
    mockSessionMutex.acquire.mockImplementation(async () => {
      mockSessionMutex.getLockInfo.mockReturnValue({
        source: 'respawn-interrupt', acquiredAt: Date.now(), durationMs: 0,
      });
      return release;
    });
    const calls: string[] = [];
    const previousAdapter = makeAdapter({
      isRunning: vi.fn(() => true),
      terminate: vi.fn(async () => { calls.push('terminate'); }),
    });
    Object.assign(previousAdapter, { removeAllListeners: vi.fn(() => { calls.push('removeAllListeners'); }) });
    const replacementAdapter = makeAdapter({
      spawn: vi.fn(async () => { calls.push('spawn'); return 86; }),
    });
    mockCreateAdapter.mockReturnValue(replacementAdapter);
    const instance = makeInstance({
      status,
      executionLocation: { type: 'local' },
      sessionId: 'live-session',
      outputBuffer: [],
    });
    const state: FakeDepsState = {
      instance,
      adapter: previousAdapter,
      queueUpdateCalls: [],
      outputMessages: [],
      transitions: [],
    };
    const handler = new InterruptRespawnHandler(makeDeps(state));
    const now = Date.now();
    getSelfWakeupTracker().observe('inst-1', { kind: 'requested', toolUseId: 'live-wake', requestedAt: now, delaySeconds: 600, dueAt: now + 600_000, reason: '' });

    try {
      await handler.respawnAfterInterrupt('inst-1');
      // Only the live-process teardown loses the wake-up here; an exited CLI already went through the exit handler.
      expect(getSelfWakeupTracker().hasPending('inst-1')).toBe(!torn);
    } finally {
      SelfWakeupTracker._resetForTesting();
    }

    expect(calls).toEqual(torn ? ['removeAllListeners', 'terminate', 'spawn'] : ['spawn']);
    if (torn) expect(previousAdapter.terminate).toHaveBeenCalledWith(true);
    expect(state.adapter).toBe(replacementAdapter);
    expect(release).toHaveBeenCalledOnce();
  });

  it('queues transcript fallback after native resume fails instead of replaying it under the session lock', async () => {
    const release = vi.fn();
    // Mirror the real mutex: after acquire, getLockInfo reports a holder —
    // applyRecoveryRespawn asserts the caller holds the session lock.
    mockSessionMutex.acquire.mockImplementation(async () => {
      mockSessionMutex.getLockInfo.mockReturnValue({
        source: 'respawn-interrupt', acquiredAt: Date.now(), durationMs: 0,
      });
      return release;
    });
    mockPlanSessionRecovery.mockReturnValue({
      kind: 'native-resume',
      reason: 'persisted provider session is resumable',
      providerSessionPersisted: true,
    });
    const previousAdapter = makeAdapter();
    const resumeAdapter = makeAdapter({
      spawn: vi.fn().mockResolvedValue(81),
    });
    const fallbackAdapter = makeAdapter({
      spawn: vi.fn().mockResolvedValue(82),
    });
    mockCreateAdapter
      .mockReturnValueOnce(resumeAdapter)
      .mockReturnValueOnce(fallbackAdapter);
    const instance = makeInstance({
      status: 'busy',
      executionLocation: { type: 'local' },
      outputBuffer: [{
        id: 'user-1',
        type: 'user',
        content: 'Keep this context',
        timestamp: Date.now(),
      }],
      providerSessionPersisted: true,
      sessionId: 'old-session',
    });
    const state: FakeDepsState = {
      instance,
      adapter: previousAdapter,
      queueUpdateCalls: [],
      outputMessages: [],
      transitions: [],
    };
    const deps = makeDeps(state);
    deps.getAdapterRuntimeCapabilities = vi.fn(() => ({
      supportsResume: true,
      supportsForkSession: false,
      supportsNativeCompaction: false,
      supportsPermissionPrompts: false,
      supportsDeferPermission: false,
      selfManagedAutoCompaction: false,
    }));
    deps.waitForResumeHealth = vi.fn().mockResolvedValue(false);
    deps.queueContinuityPreamble = vi.fn();
    const handler = new InterruptRespawnHandler(deps);

    await handler.respawnAfterInterrupt('inst-1');

    expect(resumeAdapter.terminate).toHaveBeenCalledWith(true);
    expect(deps.getMcpConfig).toHaveBeenCalledTimes(2);
    expect(deps.getMcpConfig).toHaveBeenLastCalledWith(instance.executionLocation, instance.id, 'claude', instance.workingDirectory);
    expect(deps.getBrowserGatewayMcpOptions).toHaveBeenCalledTimes(2);
    expect(deps.queueContinuityPreamble).toHaveBeenCalledWith('inst-1', 'fallback history');
    expect(fallbackAdapter.sendInput).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(instance.status).toBe('idle');
  });
});

describe('InterruptRespawnHandler recovery-ladder exhaustion (WS7 Phase B)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCircuitBreaker.recordAttempt.mockReturnValue(0);
    mockPlanSessionRecovery.mockReturnValue({ kind: 'fresh', reason: 'fresh', providerSessionPersisted: false });
    mockSessionMutex.acquire.mockImplementation(async () => {
      mockSessionMutex.getLockInfo.mockReturnValue({ source: 'respawn', acquiredAt: Date.now(), durationMs: 0 });
      return vi.fn();
    });
  });

  it('fires onRecoveryLadderExhausted when the fresh spawn fails terminally', async () => {
    // Fresh (non-resume) plan whose only spawn rejects → no fallback → error catch.
    const rawAlias = 'ordinary-respawn-error-alias-placeholder';
    const rawError = makeDiagnosticError(
      `provider auth 401 for ${rawAlias}`,
      rawAlias,
      rawAlias,
    );
    const deadAdapter = makeAdapter({ spawn: vi.fn().mockRejectedValue(rawError) });
    mockCreateAdapter.mockReturnValue(deadAdapter);
    const instance = makeInstance({ status: 'respawning', executionLocation: { type: 'local' }, outputBuffer: [] });
    const state: FakeDepsState = { instance, adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const deps = makeDeps(state);
    const onRecoveryLadderExhausted = vi.fn();
    deps.onRecoveryLadderExhausted = onRecoveryLadderExhausted;
    const handler = new InterruptRespawnHandler(deps);

    const propagated = await handler.respawnAfterInterrupt('inst-1')
      .catch((caught: unknown) => caught);

    expect(propagated).toBe(rawError);
    expect(instance.status).toBe('error');
    expect(onRecoveryLadderExhausted).toHaveBeenCalledWith(instance.id, rawError);
    expect(rawError.name).toBe(`Provider_${rawAlias}`);
    expect(rawError.code).toBe(`PROVIDER_${rawAlias}`);
    expect(rawError.cause).toBeDefined();
    expect(rawError.metadata).toEqual({ sessionRef: rawAlias });
  });

  it('does not fire the callback on a successful respawn', async () => {
    const okAdapter = makeAdapter({ spawn: vi.fn().mockResolvedValue(99) });
    mockCreateAdapter.mockReturnValue(okAdapter);
    const instance = makeInstance({ status: 'respawning', executionLocation: { type: 'local' }, outputBuffer: [] });
    const state: FakeDepsState = { instance, adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [] };
    const deps = makeDeps(state);
    const onRecoveryLadderExhausted = vi.fn();
    deps.onRecoveryLadderExhausted = onRecoveryLadderExhausted;
    const handler = new InterruptRespawnHandler(deps);

    await handler.respawnAfterInterrupt('inst-1');

    expect(instance.status).toBe('idle');
    expect(onRecoveryLadderExhausted).not.toHaveBeenCalled();
  });

  it.each([
    ['interrupt', (handler: InterruptRespawnHandler) => handler.respawnAfterInterrupt('inst-1')],
    ['automatic', (handler: InterruptRespawnHandler) => handler.respawnAfterUnexpectedExit('inst-1')],
  ])('redacts crash-recovery identity from %s respawn diagnostics and propagated errors', async (
    _kind,
    runRespawn,
  ) => {
    const replacementAlias = 'respawn-replacement-fixture-placeholder';
    const sourceAlias = 'respawn-source-fixture-placeholder';
    const deadAdapter = makeAdapter({
      spawn: vi.fn().mockRejectedValue(makeDiagnosticError(
        `provider failed for ${replacementAlias}`,
        sourceAlias,
        replacementAlias,
      )),
    });
    mockCreateAdapter.mockReturnValue(deadAdapter);
    const instance = makeInstance({
      status: 'respawning', executionLocation: { type: 'local' }, outputBuffer: [],
      sessionId: replacementAlias,
      providerSessionId: replacementAlias,
      historyThreadId: sourceAlias,
      metadata: { continuityRevival: true, reason: 'crash-recovery' },
    });
    const state: FakeDepsState = {
      instance, adapter: makeAdapter(), queueUpdateCalls: [], outputMessages: [], transitions: [],
    };
    const deps = makeDeps(state);
    const onRecoveryLadderExhausted = vi.fn();
    deps.onRecoveryLadderExhausted = onRecoveryLadderExhausted;
    const handler = new InterruptRespawnHandler(deps);

    const error = await runRespawn(handler).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    const propagated = error as DiagnosticError;
    expect(propagated.message).not.toContain(replacementAlias);
    expect(propagated.name).not.toContain(sourceAlias);
    expect(propagated.code ?? '').not.toContain(replacementAlias);
    expect(JSON.stringify(propagated.cause)).not.toContain(sourceAlias);
    expect(JSON.stringify(propagated.metadata)).not.toContain(sourceAlias);
    const observable = JSON.stringify({
      logs: Object.fromEntries(Object.entries(mockLogger).map(
        ([level, log]) => [level, log.mock.calls],
      )),
      ladder: onRecoveryLadderExhausted.mock.calls,
      updates: state.queueUpdateCalls,
    });
    expect(observable).not.toContain(replacementAlias);
    expect(observable).not.toContain(sourceAlias);
  });
});

/**
 * U10: the renderer used to hide these two notices by matching their exact
 * wording. The emit sites now say they are routine (`metadata.audience`), so the
 * renderer can fold them into an inspectable "N system events" row and a
 * rewording can no longer make them reappear.
 */
describe('InterruptRespawnHandler routine interrupt notices (U10)', () => {
  const WAITING = INTERRUPT_SETTLED_NOTICE;
  const RESTARTED = INTERRUPT_RESTARTED_NOTICE;

  function notice(state: FakeDepsState, content: string): OutputMessage | undefined {
    return state.outputMessages.find((message) => message.content === content);
  }

  function emptyState(instance: Instance, adapter: CliAdapter): FakeDepsState {
    return { instance, adapter, queueUpdateCalls: [], outputMessages: [], transitions: [] };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockCircuitBreaker.recordAttempt.mockReturnValue(0);
    mockPlanSessionRecovery.mockReturnValue({
      kind: 'fresh',
      reason: 'test fresh recovery',
      providerSessionPersisted: false,
    });
    mockSessionMutex.acquire.mockImplementation(async () => {
      mockSessionMutex.getLockInfo.mockReturnValue({
        source: 'respawn-interrupt', acquiredAt: Date.now(), durationMs: 0,
      });
      return vi.fn();
    });
  });

  it('flags the in-place settle notice routine and keeps the metadata it already carried', () => {
    vi.useFakeTimers();
    try {
      const state = emptyState(makeInstance({ status: 'busy' }), makeAdapter());
      const handler = new InterruptRespawnHandler(makeDeps(state));

      handler.interrupt('inst-1');
      state.instance!.status = 'idle';
      handler.noteInterruptSettled('inst-1');

      const settled = notice(state, WAITING);
      expect(settled?.metadata).toMatchObject({ audience: 'routine', interruptStatus: 'interrupted', turnId: 'turn-1' });
      expect(settled?.metadata?.['severity']).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('flags the completion-proof notice routine', async () => {
    const adapter = makeAdapter({
      interrupt: vi.fn(() => ({
        status: 'accepted',
        turnId: 'turn-1',
        completion: Promise.resolve({ status: 'interrupted', turnId: 'turn-1' }),
      } as InterruptResult)),
    });
    const state = emptyState(makeInstance({ status: 'busy' }), adapter);
    const handler = new InterruptRespawnHandler(makeDeps(state));

    handler.interrupt('inst-1');
    await vi.waitFor(() => expect(notice(state, WAITING)).toBeDefined());

    expect(notice(state, WAITING)?.metadata).toMatchObject({
      audience: 'routine', interruptStatus: 'interrupted', turnId: 'turn-1',
    });
  });

  function respawnState(): FakeDepsState {
    return emptyState(
      makeInstance({
        status: 'respawning',
        executionLocation: { type: 'local' },
        sessionId: 'old-session',
        providerSessionPersisted: true,
        outputBuffer: [{ id: 'user-1', type: 'user', content: 'Keep this context', timestamp: Date.now() }],
      }),
      makeAdapter(),
    );
  }

  /**
   * A native-resume plan whose resume health verdict is chosen by the test. The
   * shared `makeDeps` reconciler has no `evaluateResumeHealth`, so a native
   * resume can never succeed through it; this one can, and so can its failure.
   */
  function nativeResumeDeps(state: FakeDepsState, resumeHealthy: boolean): InterruptRespawnDeps {
    mockPlanSessionRecovery.mockReturnValue({
      kind: 'native-resume',
      reason: 'persisted provider session is resumable',
      providerSessionPersisted: true,
    });
    mockCreateAdapter.mockReturnValue(makeAdapter({ spawn: vi.fn().mockResolvedValue(81) }));
    const deps = makeDeps(state);
    deps.getAdapterRuntimeCapabilities = vi.fn(() => ({
      supportsResume: true,
      supportsForkSession: false,
      supportsNativeCompaction: false,
      supportsPermissionPrompts: false,
      supportsDeferPermission: false,
      selfManagedAutoCompaction: false,
    }));
    deps.queueContinuityPreamble = vi.fn();
    const reconciler = new RuntimeReconciler({
      getInstance: deps.getInstance,
      setAdapter: deps.setAdapter,
      setupAdapterEvents: deps.setupAdapterEvents,
      createRuntimeAdapter: (cliType: unknown, options: unknown, executionLocation: unknown) =>
        mockCreateAdapter(cliType, options, executionLocation),
      evaluateResumeHealth: async () => (resumeHealthy ? 'healthy' : 'unrecoverable'),
      buildReplayContinuityMessage: deps.buildReplayContinuityMessage,
      buildFallbackHistory: deps.buildFallbackHistory,
      spawnConfigBuilder: { getMcpConfig: deps.getMcpConfig, getBrowserGatewayMcpOptions: deps.getBrowserGatewayMcpOptions },
    } as unknown as RuntimeReconcilerDeps);
    deps.applyRecoveryRespawn = (instanceId, request, hooks) =>
      reconciler.applyRecoveryRespawn(instanceId, request, hooks);
    return deps;
  }

  it('flags the respawn notice routine when native resume worked', async () => {
    const state = respawnState();
    await new InterruptRespawnHandler(nativeResumeDeps(state, true)).respawnAfterInterrupt('inst-1');

    expect(notice(state, WAITING)?.metadata).toMatchObject({ audience: 'routine' });
    expect(notice(state, WAITING)?.metadata?.['severity']).toBeUndefined();
    expect(notice(state, WAITING)?.metadata?.['resumeFailed']).toBeUndefined();
    expect(notice(state, RESTARTED)).toBeUndefined();
  });

  it('flags the "resume failed" respawn notice routine, with a warning severity', async () => {
    const state = respawnState();
    await new InterruptRespawnHandler(nativeResumeDeps(state, false)).respawnAfterInterrupt('inst-1');

    expect(notice(state, RESTARTED)?.metadata).toMatchObject({ audience: 'routine', severity: 'warning', resumeFailed: true });
    expect(notice(state, WAITING)).toBeUndefined();
  });

  it('flags the respawn notice routine when there was no native resume to attempt', async () => {
    const state = respawnState();
    mockCreateAdapter.mockReturnValue(makeAdapter({ spawn: vi.fn().mockResolvedValue(82) }));
    await new InterruptRespawnHandler(makeDeps(state)).respawnAfterInterrupt('inst-1');

    expect(notice(state, WAITING)?.metadata).toMatchObject({ audience: 'routine' });
    // Nothing was tried, so nothing failed.
    expect(notice(state, WAITING)?.metadata?.['resumeFailed']).toBeUndefined();
  });

  const RESUME_FAILED_AUTO = 'Session restarted automatically (resume failed)';

  async function stuckRespawn(): Promise<FakeDepsState> {
    // A busy session with no interrupt in flight is the stuck-detector path: not an interrupt notice.
    const stuck = emptyState(
      makeInstance({ status: 'busy', executionLocation: { type: 'local' }, sessionId: 'old-session', outputBuffer: [] }),
      makeAdapter(),
    );
    mockCreateAdapter.mockReturnValue(makeAdapter({ spawn: vi.fn().mockResolvedValue(83) }));
    await new InterruptRespawnHandler(makeDeps(stuck)).respawnAfterInterrupt('inst-1');
    return stuck;
  }

  async function exitedRespawn(): Promise<FakeDepsState> {
    const exited = emptyState(
      makeInstance({ status: 'respawning', executionLocation: { type: 'local' }, sessionId: 'old-session', outputBuffer: [] }),
      makeAdapter(),
    );
    mockCreateAdapter.mockReturnValue(makeAdapter({ spawn: vi.fn().mockResolvedValue(84) }));
    await new InterruptRespawnHandler(makeDeps(exited)).respawnAfterUnexpectedExit('inst-1');
    return exited;
  }

  it('leaves the automatic-recovery notices as attention messages', async () => {
    const stuck = await stuckRespawn();
    const reconnected = notice(stuck, RESUME_FAILED_AUTO) ?? notice(stuck, 'Session reconnected automatically');
    expect(reconnected?.metadata).toMatchObject({ autoRespawn: true, recoveryCause: 'stuck' });
    expect(reconnected?.metadata?.['audience']).toBeUndefined();

    const exited = await exitedRespawn();
    const afterExit = notice(exited, RESUME_FAILED_AUTO) ?? notice(exited, 'Session reconnected automatically');
    expect(afterExit?.metadata).toMatchObject({ autoRespawn: true });
    expect(afterExit?.metadata?.['audience']).toBeUndefined();
  });

  it('marks every "(resume failed)" notice with resumeFailed, and no other notice', async () => {
    mockPlanSessionRecovery.mockReturnValue({ kind: 'fresh', reason: 'test fresh recovery', providerSessionPersisted: false });
    const interruptFailed = respawnState();
    await new InterruptRespawnHandler(nativeResumeDeps(interruptFailed, false)).respawnAfterInterrupt('inst-1');
    const interruptWorked = respawnState();
    await new InterruptRespawnHandler(nativeResumeDeps(interruptWorked, true)).respawnAfterInterrupt('inst-1');
    const stuck = await stuckRespawn();
    const exited = await exitedRespawn();

    // The scenarios must really produce the notices this test is about.
    expect(notice(interruptFailed, RESTARTED)?.metadata?.['resumeFailed']).toBe(true);
    expect(notice(stuck, RESUME_FAILED_AUTO)?.metadata).toMatchObject({ autoRespawn: true, recoveryCause: 'stuck', resumeFailed: true });
    expect(notice(exited, RESUME_FAILED_AUTO)?.metadata).toMatchObject({ autoRespawn: true, resumeFailed: true });

    const notices = [interruptFailed, interruptWorked, stuck, exited]
      .flatMap((state) => state.outputMessages)
      .filter((message) => message.type === 'system');
    expect(notices.length).toBeGreaterThanOrEqual(4);
    for (const message of notices) {
      const saysResumeFailed = message.content.endsWith('(resume failed)') || message.content === INTERRUPT_RESTARTED_NOTICE;
      expect(message.metadata?.['resumeFailed'] === true, message.content).toBe(saysResumeFailed);
    }
  });

  it('keeps the cancel notices that need the user as attention messages', () => {
    vi.useFakeTimers();
    try {
      const escalated = emptyState(makeInstance({ status: 'busy' }), makeAdapter());
      const handler = new InterruptRespawnHandler(makeDeps(escalated));
      handler.interrupt('inst-1');
      handler.interrupt('inst-1'); // second request escalates
      const cancelled = escalated.outputMessages.find((m) => /session cancelled/i.test(m.content));
      expect(cancelled).toBeDefined();
      expect(cancelled?.metadata?.['audience']).toBeUndefined();

      const forced = emptyState(makeInstance({ status: 'busy' }), makeAdapter());
      new InterruptRespawnHandler(makeDeps(forced)).interrupt('inst-1');
      vi.advanceTimersByTime(31_000);
      const timedOut = forced.outputMessages.find((m) => /force-cancelled/i.test(m.content));
      expect(timedOut).toBeDefined();
      expect(timedOut?.metadata?.['audience']).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
