import { describe, expect, it, vi } from 'vitest';
import type { Instance } from '../../../shared/types/instance.types';
import { DeferredPermissionHandler } from './deferred-permission-handler';
import { isResumingAfterDeferredPermission } from './deferred-permission-resume-registry';
import type { ResumeHealthVerdict } from './runtime-readiness';

vi.mock('./session-recovery', () => ({
  planSessionRecovery: () => ({ kind: 'native-resume' }),
  computeResumeConfigFingerprint: () => 'fingerprint',
}));
vi.mock('../../session/session-continuity', () => ({ getSessionContinuityManagerIfInitialized: () => undefined }));
vi.mock('./provider-session-durability', () => ({ applyProviderSessionDurability: (_cli: string, _instance: unknown, options: unknown) => options }));

function setup(options: { spawn: () => Promise<number>; verdict?: ResumeHealthVerdict }) {
  const instance = {
    id: 'held', status: 'waiting_for_permission', provider: 'claude', currentModel: 'opus',
    executionLocation: { type: 'local' }, workingDirectory: '/workspace', yoloMode: false,
    outputBuffer: [], contextUsage: { used: 0, total: 1000, percentage: 0 },
  } as unknown as Instance;
  const oldAdapter = {
    getDeferredToolUse: () => ({ toolUseId: 'held-tool', toolName: 'mcp__orchestrator__account_trial', sessionId: 'native' }),
    getRuntimeCapabilities: () => ({ supportsResume: true }),
    getName: () => 'claude-cli',
    terminate: async () => undefined,
  };
  const seenDuringSpawn: boolean[] = [];
  const sent: string[] = [];
  const newAdapter = {
    config: { env: {} },
    sendInput: async (text: string) => { sent.push(`${instance.status}:${text}`); },
    spawn: async () => { seenDuringSpawn.push(isResumingAfterDeferredPermission('held')); return options.spawn(); },
  };
  const deps = {
    getInstance: () => instance, getAdapter: () => oldAdapter, setAdapter: vi.fn(), deleteAdapter: vi.fn(),
    setupAdapterEvents: vi.fn(), queueUpdate: vi.fn(),
  };
  const ops = {
    transitionState: (target: Instance, status: Instance['status']) => { target.status = status; },
    resolveCliTypeForInstance: async () => 'claude', getMcpConfig: () => [], getPermissionHookPath: () => undefined,
    evaluateResumeHealth: async () => options.verdict ?? 'healthy', createCliAdapter: async () => newAdapter,
    acquireSessionMutex: async () => () => undefined,
  };
  const services = { writeDecision: vi.fn(), getDecisionDir: () => '/disposable-decisions', createDiffTracker: vi.fn() };
  // The test doubles cover only the members this path reads.
  const handler = new DeferredPermissionHandler(deps as never, ops as never, services as never);
  return { handler, instance, seenDuringSpawn, sent };
}

describe('DeferredPermissionHandler resume mark', () => {
  it('marks the instance while the restarted process can replay the approved call, then clears it', async () => {
    const { handler, instance, seenDuringSpawn, sent } = setup({ spawn: async () => 1234 });
    expect(isResumingAfterDeferredPermission('held')).toBe(false);
    await handler.resumeAfterDeferredPermission('held', true);
    // The CLI replays the held call only once it reads a line, sent after the idle transition.
    expect(sent).toEqual([expect.stringMatching(/^idle:.*answered/)]);
    expect(seenDuringSpawn).toEqual([true]);
    expect(instance.status).toBe('idle');
    expect(isResumingAfterDeferredPermission('held')).toBe(false);
  });

  it('clears the mark when the restart fails', async () => {
    const { handler, seenDuringSpawn } = setup({ spawn: async () => { throw new Error('spawn failed'); } });
    await expect(handler.resumeAfterDeferredPermission('held', true)).rejects.toThrow('spawn failed');
    expect(seenDuringSpawn).toEqual([true]);
    expect(isResumingAfterDeferredPermission('held')).toBe(false);
  });

  // LT-1139: the restarted CLI can take longer than the probe window to echo its session id
  // (its MCP servers start first). Alive-but-unconfirmed must not end the session in `error`.
  it('keeps an alive but unconfirmed resume so the approved call can still run', async () => {
    const { handler, instance, sent } = setup({ spawn: async () => 1234, verdict: 'inconclusive' });
    await handler.resumeAfterDeferredPermission('held', true);
    expect(sent).toEqual([expect.stringMatching(/^idle:.*answered/)]);
    expect(instance.status).toBe('idle');
    expect(instance.processId).toBe(1234);
    expect(isResumingAfterDeferredPermission('held')).toBe(false);
  });

  it('still fails the answer when the resume is unrecoverable', async () => {
    const { handler, instance, sent } = setup({ spawn: async () => 1234, verdict: 'unrecoverable' });
    await expect(handler.resumeAfterDeferredPermission('held', true))
      .rejects.toThrow('Native resume did not stabilize after deferred permission');
    expect(sent).toEqual([]);
    expect(instance.status).toBe('error');
    expect(isResumingAfterDeferredPermission('held')).toBe(false);
  });
});
