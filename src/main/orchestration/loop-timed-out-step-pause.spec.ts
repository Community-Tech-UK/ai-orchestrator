/**
 * LT-1087 (James, 16 December 2026): a loop James started himself pauses when a
 * step keeps timing out, instead of ending with an error. Driven through the
 * real LoopCoordinator and its real child invoker; only the provider callback
 * is scripted.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./loop-coordinator-utils', async (importOriginal) =>
  (await import('./loop-coordinator-test-pause')).withShortIterationPause(await importOriginal()));
vi.mock('./loop-terminal-notification', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./loop-terminal-notification')>()),
  notifyLoopFailedStepPause: vi.fn(),
}));

import { LoopCoordinator, type LoopChildResult } from './loop-coordinator';
import { buildLoopCheckpoint } from './loop-checkpoint';
import { notifyLoopFailedStepPause } from './loop-terminal-notification';
import type { LoopInvocationAttemptEvidence } from './loop-invocation-attempt';
import { defaultLoopConfig, type LoopConfig, type LoopState } from '../../shared/types/loop.types';
import { timedOutStepPauseReason } from './loop-attempt-review-pause';
import * as loopControl from './loop-control';

const TIMEOUT_ERROR = 'Loop iteration timed out after 60000ms';

let cwd: string;
let coordinator: LoopCoordinator;

beforeEach(() => {
  LoopCoordinator._resetForTesting();
  cwd = mkdtempSync(join(tmpdir(), 'loop-timed-out-step-'));
  writeFileSync(join(cwd, 'STAGE.md'), 'IMPLEMENT\n');
  coordinator = new LoopCoordinator();
  vi.mocked(notifyLoopFailedStepPause).mockClear();
});

afterEach(async () => {
  for (const loop of coordinator.getActiveLoops()) await coordinator.cancelLoop(loop.id).catch(() => undefined);
  vi.restoreAllMocks();
  LoopCoordinator._resetForTesting();
  rmSync(cwd, { recursive: true, force: true });
}, 20_000);

function evidence(paths: string[] = []): LoopInvocationAttemptEvidence {
  return {
    outcome: 'failed',
    outputExcerpt: '',
    workspaceEffect: paths.length ? 'writes-observed' : 'none-observed',
    filesChanged: paths.map((path) => ({ path, additions: 1, deletions: 0, contentHash: path })),
    providerThreadReusable: false,
  };
}

/** What the child invoker rejects with when a step times out and the adapter's late callback saw no file changes. */
const timedOut = (paths: string[] = []) => ({ error: TIMEOUT_ERROR, attemptEvidence: evidence(paths) });

const finished = (output = 'Made one small edit.'): LoopChildResult => ({
  childInstanceId: null, output, tokens: 1,
  filesChanged: [{ path: 'src/a.ts', additions: 1, deletions: 0, contentHash: output }],
  toolCalls: [], errors: [], testPassCount: null, testFailCount: null, exitedCleanly: true,
});

type Callback = (value: unknown) => void;
interface Invocation { prompt: string; callback: Callback }

/** Script the provider: `respond(n)` answers the n-th call (1-based). */
function scriptProvider(respond: (call: number) => unknown): { calls: () => number; prompts: string[] } {
  let calls = 0;
  const prompts: string[] = [];
  coordinator.on('loop:invoke-iteration', (payload: Invocation) => {
    calls += 1;
    prompts.push(payload.prompt);
    const answer = respond(calls);
    queueMicrotask(() => payload.callback(answer));
  });
  return { calls: () => calls, prompts };
}

function config(overrides: Partial<LoopConfig> = {}): LoopConfig {
  const base = defaultLoopConfig(cwd, 'Implement one task');
  return { ...base, caps: { ...base.caps, maxIterations: 20 }, ...overrides };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 12_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for the loop');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('a step that keeps timing out (LT-1087)', () => {
  it('pauses a loop James started once the retries are used up, saying it timed out and how often it was tried', async () => {
    const provider = scriptProvider(() => timedOut());
    const paused: { signal: { id: string } }[] = [];
    coordinator.on('loop:paused-no-progress', (payload: { signal: { id: string } }) => paused.push(payload));
    const state = await coordinator.startLoop('chat-interactive', config({ onFailedStep: 'pause' }));

    await waitUntil(() => coordinator.getLoop(state.id)?.status === 'paused');
    const loop = coordinator.getLoop(state.id)!;
    expect(provider.calls()).toBe(3);
    expect(loop.endedAt).toBeNull();
    expect(loop.totalIterations).toBe(0);
    expect(loop.endReason).toContain('Step 1 stopped without finishing (timed out after 1 m, tried 3 times)');
    expect(loop.endReason).toContain('no file changes were seen');
    expect(loop.endReason).not.toContain("can't tell");
    expect(loop.endEvidence).toMatchObject({ attemptOutcome: 'failed', workspaceEffect: 'none-observed', pausedIterationSeq: 0 });
    expect(paused.map((event) => event.signal.id)).toEqual(['STEP_FAILED']);
    expect(loop.pauseSignalId).toBe('STEP_FAILED');
    expect(notifyLoopFailedStepPause).toHaveBeenCalledOnce();
    const direction = loop.pendingInterventions.find((item) => item.source === 'failed-step');
    expect(direction?.message).toContain('git status');
    expect(direction?.message).toContain('No file changes were seen');
    expect(direction?.message).not.toContain("can't tell");
  }, 20_000);

  it('Resume tries the same step again with a fresh set of retries and the check-files direction', async () => {
    const provider = scriptProvider(() => timedOut());
    const state = await coordinator.startLoop('chat-resume', config({ onFailedStep: 'pause' }));
    await waitUntil(() => coordinator.getLoop(state.id)?.status === 'paused');

    expect(coordinator.resumeLoop(state.id)).toBe(true);
    await waitUntil(() => provider.calls() >= 6 && coordinator.getLoop(state.id)?.status === 'paused');
    expect(provider.calls()).toBe(6);
    expect(provider.prompts[3]).toContain('# Loop Mode — Iteration 0');
    expect(provider.prompts[3]).toContain('git status');
    expect(provider.prompts[3]).toContain('git diff');
    expect(coordinator.getLoop(state.id)?.totalIterations).toBe(0);
  }, 20_000);

  it('Resume clears the failure, so a later ordinary pause is not shown as a failed step (LT-1381)', async () => {
    let quiet = true;
    scriptProvider(() => (quiet ? timedOut() : finished()));
    const state = await coordinator.startLoop('chat-clears', config({ onFailedStep: 'pause' }));
    await waitUntil(() => coordinator.getLoop(state.id)?.status === 'paused');
    expect(coordinator.getLoop(state.id)?.endEvidence).toMatchObject({ attemptOutcome: 'failed' });

    quiet = false;
    expect(coordinator.resumeLoop(state.id)).toBe(true);
    const evidence = coordinator.getLoop(state.id)?.endEvidence ?? {};
    for (const key of ['attemptOutcome', 'workspaceEffect', 'changedPaths', 'pausedIterationSeq']) expect(evidence).not.toHaveProperty(key);
    expect(coordinator.getLoop(state.id)?.pauseSignalId).toBeUndefined();
  }, 20_000);

  it('Stop returns only once the loop has removed its control folder, so the workspace can be deleted', async () => {
    const remove = loopControl.cleanupLoopControl;
    vi.spyOn(loopControl, 'cleanupLoopControl').mockImplementation(async (runtime) => {
      await new Promise((resolve) => setTimeout(resolve, 250)); // a slow disk
      await remove(runtime);
    });
    scriptProvider(() => timedOut());
    const state = await coordinator.startLoop('chat-stop-files', config({ onFailedStep: 'pause' }));
    await waitUntil(() => coordinator.getLoop(state.id)?.status === 'paused');
    const controlDir = join(cwd, loopControl.LOOP_CONTROL_DIR_NAME, state.id);
    expect(existsSync(controlDir)).toBe(true);

    await coordinator.cancelLoop(state.id);

    expect(existsSync(controlDir)).toBe(false);
  }, 20_000);

  it('Stop ends a loop paused on a timed-out step', async () => {
    scriptProvider(() => timedOut());
    const state = await coordinator.startLoop('chat-stop', config({ onFailedStep: 'pause' }));
    await waitUntil(() => coordinator.getLoop(state.id)?.status === 'paused');

    await coordinator.cancelLoop(state.id);
    const loop = coordinator.getLoop(state.id);
    expect(loop?.status).toBe('cancelled');
    expect(loop?.endedAt).not.toBeNull();
  }, 20_000);

  it('the pause survives a restart and resumes the same step', async () => {
    scriptProvider(() => timedOut());
    const started = await coordinator.startLoop('chat-restart', config({ onFailedStep: 'pause' }));
    await waitUntil(() => coordinator.getLoop(started.id)?.status === 'paused');
    const checkpoint = buildLoopCheckpoint({
      state: structuredClone(coordinator.getLoop(started.id)!),
      history: [], convergenceNote: null, planRegenerationCount: 0, pendingContextReset: false, now: Date.now(),
    });
    coordinator.removeAllListeners('loop:invoke-iteration');
    LoopCoordinator._resetForTesting();

    coordinator = new LoopCoordinator();
    const restarted = scriptProvider(() => finished());
    const restored = await coordinator.restoreLoopFromCheckpoint(checkpoint);
    expect(restored.status).toBe('paused');
    expect(restored.endReason).toContain('timed out');
    expect(restored.endEvidence).toMatchObject({ attemptOutcome: 'failed' });
    expect(restored.pauseSignalId).toBe('STEP_FAILED');
    expect(restored.pendingInterventions.some((item) => item.source === 'failed-step')).toBe(true);
    expect(restarted.calls()).toBe(0);

    expect(coordinator.resumeLoop(restored.id)).toBe(true);
    await waitUntil(() => restarted.calls() >= 1);
    expect(restarted.prompts[0]).toContain('# Loop Mode — Iteration 0');
    expect(restarted.prompts[0]).toContain('git status');
  }, 20_000);

  it('an unattended loop still ends with an error', async () => {
    const provider = scriptProvider(() => timedOut());
    const state = await coordinator.startLoop('chat-unattended', config());

    await waitUntil(() => coordinator.getLoop(state.id)?.endedAt != null);
    expect(provider.calls()).toBe(3);
    expect(coordinator.getLoop(state.id)?.status).toBe('error');
    expect(coordinator.getLoop(state.id)?.endReason).toBe(TIMEOUT_ERROR);
    expect(notifyLoopFailedStepPause).not.toHaveBeenCalled();
  }, 20_000);

  it('a timed-out step that changed files still counts as a spent step and the loop carries on', async () => {
    const provider = scriptProvider((call) => (call === 1 ? timedOut(['src/partial.ts']) : finished(`edit ${call}`)));
    const state = await coordinator.startLoop('chat-wrote', config({ onFailedStep: 'pause', caps: { ...config().caps, maxIterations: 2 } }));

    await waitUntil(() => provider.calls() >= 2);
    await waitUntil(() => (coordinator.getLoop(state.id)?.totalIterations ?? 0) >= 1);
    expect(provider.prompts[1]).not.toContain('# Loop Mode — Iteration 0');
    expect(notifyLoopFailedStepPause).not.toHaveBeenCalled();
    expect(coordinator.getLoop(state.id)?.endReason ?? '').not.toContain('timed out');
  }, 20_000);

  it('pauses on a real iteration timeout whose late callback saw no file changes', async () => {
    let calls = 0;
    coordinator.on('loop:invoke-iteration', (payload: Invocation) => {
      calls += 1;
      // The provider stays quiet past the limit; once Harness interrupts it, its late answer reports no file changes.
      coordinator.once('loop:iteration-timeout', () => queueMicrotask(() => payload.callback({ ...finished(), filesChanged: [] })));
    });
    const state = await coordinator.startLoop('chat-real-timeout', config({
      onFailedStep: 'pause', iterationTimeoutMs: 1_000, streamIdleTimeoutMs: 1_000,
      degradedIterationRetry: { enabled: true, maxRetries: 0 },
    }));

    await waitUntil(() => coordinator.getLoop(state.id)?.status === 'paused');
    expect(calls).toBe(1);
    expect(coordinator.getLoop(state.id)?.endReason).toContain('(timed out after 1 s, tried 1 time) and no file changes were seen');
  }, 20_000);

  it('a loop stopped while its timed-out step settles stays stopped', async () => {
    const cancelled: unknown[] = [];
    coordinator.on('loop:cancelled', (payload: unknown) => cancelled.push(payload));
    coordinator.on('loop:invoke-iteration', (payload: Invocation & { loopRunId: string }) => {
      // Stop is pressed inside the settlement window, before the interrupted provider answers.
      coordinator.once('loop:iteration-timeout', () => {
        void coordinator.cancelLoop(payload.loopRunId).then(() => payload.callback({ ...finished(), filesChanged: [] }));
      });
    });
    const state = await coordinator.startLoop('chat-stop-while-settling', config({
      onFailedStep: 'pause', iterationTimeoutMs: 1_000, streamIdleTimeoutMs: 1_000,
      degradedIterationRetry: { enabled: true, maxRetries: 0 },
    }));

    await waitUntil(() => coordinator.getLoop(state.id)?.endedAt != null);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(coordinator.getLoop(state.id)?.status).toBe('cancelled');
    expect(cancelled).toHaveLength(1);
    expect(notifyLoopFailedStepPause).not.toHaveBeenCalled();
  }, 20_000);

  it('a last try that changed files counts as a spent step and the loop carries on, as with retries left', async () => {
    const provider = scriptProvider((call) => (call === 1 ? timedOut(['src/partial.ts']) : finished(`edit ${call}`)));
    const state = await coordinator.startLoop('chat-last-try-wrote', config({
      onFailedStep: 'pause', degradedIterationRetry: { enabled: true, maxRetries: 0 }, caps: { ...config().caps, maxIterations: 2 },
    }));

    await waitUntil(() => provider.calls() >= 2);
    await waitUntil(() => (coordinator.getLoop(state.id)?.totalIterations ?? 0) >= 1);
    const loop = coordinator.getLoop(state.id)!;
    expect(provider.prompts[1]).not.toContain('# Loop Mode — Iteration 0');
    expect(loop.status).not.toBe('error');
    expect(loop.endReason ?? '').not.toContain('timed out');
    expect(loop.pendingInterventions.some((item) => item.source === 'failed-step')).toBe(false);
    expect(notifyLoopFailedStepPause).not.toHaveBeenCalled();
  }, 20_000);

  it('tries a configured switch to another provider before pausing', async () => {
    const provider = scriptProvider((call) => (call <= 3 ? timedOut() : finished()));
    const failover = (coordinator as unknown as {
      loopFailover: { afterInvocationFailure: (...args: unknown[]) => Promise<boolean> };
    }).loopFailover;
    const switched = vi.spyOn(failover, 'afterInvocationFailure').mockResolvedValueOnce(true);
    const state = await coordinator.startLoop('chat-failover', config({ onFailedStep: 'pause' }));

    await waitUntil(() => provider.calls() >= 4);
    expect(switched).toHaveBeenCalledOnce();
    expect(notifyLoopFailedStepPause).not.toHaveBeenCalled();
    expect(coordinator.getLoop(state.id)?.status).not.toBe('paused');
  }, 20_000);
});

describe('timedOutStepPauseReason', () => {
  const loop = (onFailedStep?: 'pause' | 'stop') => ({ status: 'running', config: { ...defaultLoopConfig('/tmp', 'goal'), onFailedStep } }) as LoopState;
  it('names the limit and the number of tries for a loop James started', () => {
    expect(timedOutStepPauseReason(loop('pause'), `${TIMEOUT_ERROR}: interrupted`, 3)).toBe('timed out after 1 m, tried 3 times');
    expect(timedOutStepPauseReason(loop('pause'), 'Loop iteration timed out after 500ms', 1)).toBe('timed out after 500 ms, tried 1 time');
  });
  it('leaves unattended loops, stopped loops and other failures to end as before', () => {
    expect(timedOutStepPauseReason({ ...loop('pause'), status: 'cancelled' }, TIMEOUT_ERROR, 3)).toBeNull();
    expect(timedOutStepPauseReason(loop(), TIMEOUT_ERROR, 3)).toBeNull();
    expect(timedOutStepPauseReason(loop('stop'), TIMEOUT_ERROR, 3)).toBeNull();
    expect(timedOutStepPauseReason(loop('pause'), 'spawn ENOENT', 3)).toBeNull();
    expect(timedOutStepPauseReason(loop('pause'), null, 3)).toBeNull();
  });
});
