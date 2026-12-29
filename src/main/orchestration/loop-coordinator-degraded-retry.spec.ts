import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoopCoordinator, type LoopChildResult } from './loop-coordinator';
import type { ProviderLimitResumeScheduler } from './loop-coordinator.types';
import { runLoopControlCli } from './loop-control-cli';
import { CompletedFileWatcher } from './loop-completion-detector';
import { classifyDegradedIteration } from './loop-coordinator-block-utils';
import { pauseStoppedLoop } from './loop-borrowed-turn';
import type { LoopStageMachine } from './loop-stage-machine';
import { defaultLoopConfig, type LoopState } from '../../shared/types/loop.types';

type LoopExecution = (state: LoopState, stageMachine: LoopStageMachine) => Promise<void>;

let workspace: string;
let coordinator: LoopCoordinator;
let execution: MockInstance<LoopExecution>;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'loop-degraded-retry-'));
  writeFileSync(join(workspace, 'STAGE.md'), 'IMPLEMENT\n');
  writeFileSync(join(workspace, 'package.json'), '{"name":"loop-degraded-retry"}\n');
  vi.spyOn(CompletedFileWatcher.prototype, 'start').mockImplementation(() => undefined);
  vi.spyOn(CompletedFileWatcher.prototype, 'stop').mockResolvedValue();
  vi.spyOn(CompletedFileWatcher.prototype, 'scanOnce').mockReturnValue(null);
  coordinator = new LoopCoordinator();
  execution = vi.spyOn(coordinator as unknown as { runLoop: LoopExecution }, 'runLoop');
});

afterEach(async () => {
  for (const loop of coordinator.getActiveLoops()) {
    try { await coordinator.cancelLoop(loop.id); } catch { /* noop */ }
  }
  // Cancellation publishes terminal state before the iteration finishes its writes.
  for (const result of execution.mock.results) {
    if (result.type === 'return') await result.value;
  }
  vi.restoreAllMocks();
  try { rmSync(workspace, { recursive: true, force: true }); } catch { /* noop */ }
});


/** WS5: evidence the REAL invoker attaches when its workspace observers
 * completed and saw no delta — the only state that permits an automatic replay. */
const noneObservedEvidence = {
  outcome: 'failed' as const,
  outputExcerpt: 'boom',
  workspaceEffect: 'none-observed' as const,
  filesChanged: [],
  providerThreadReusable: false,
};

describe('LoopCoordinator degraded iteration retry', () => {
  it('retries transient invocation errors for the same seq and proceeds without terminating as error', async () => {
    let invokeCount = 0;
    const seqs: number[] = [];
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as {
        seq: number;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      invokeCount += 1;
      seqs.push(p.seq);
      if (invokeCount === 1) {
        // WS5: the real invoker attaches workspace-effect evidence; a proven
        // no-write failure is the retryable case.
        p.callback({ error: 'boom', attemptEvidence: noneObservedEvidence } as never);
        return;
      }
      p.callback(iterationResult(`recovered-attempt-${invokeCount}`));
    });

    const state = await coordinator.startLoop('chat-degraded-invocation-error', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => invokeCount >= 2, 5000);
      await waitForCondition(() => coordinator.getLoop(state.id)?.status !== 'running', 5000);
      expect(invokeCount).toBeGreaterThanOrEqual(2);
      expect(seqs[0]).toBe(0);
      expect(seqs[1]).toBe(0);
      expect(coordinator.getLoop(state.id)?.status).not.toBe('error');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('waits paused, without retrying, when the person stopped the step and it ended as an error (LT-1552)', async () => {
    const seqs: number[] = [];
    const prompts: string[] = [];
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { loopRunId: string; seq: number; prompt: string; callback: (result: unknown) => void };
      seqs.push(p.seq);
      prompts.push(p.prompt);
      if (seqs.length > 1) { p.callback(iterationResult('carried on')); return; }
      pauseStoppedLoop(coordinator, p.loopRunId);
      pauseStoppedLoop(coordinator, p.loopRunId);
      p.callback({ error: '[ede_diagnostic] stop_reason=tool_use', attemptEvidence: noneObservedEvidence });
    });
    const state = await coordinator.startLoop('chat-person-stop', { initialPrompt: 'keep going', workspaceCwd: workspace });

    await waitForCondition(() => seqs.length === 1 && !coordinator.getLoop(state.id)?.inFlightIteration, 5000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(coordinator.getLoop(state.id)?.status).toBe('paused');
    expect(seqs).toEqual([0]);

    expect(coordinator.resumeLoop(state.id)).toBe(true);
    await waitForCondition(() => seqs.length >= 2, 5000);
    expect(seqs.slice(0, 2)).toEqual([0, 0]);
    expect(prompts[0]).not.toContain('Resuming is the go-ahead');
    expect(prompts[1]).toContain('1. [queue/person-stop] A person stopped');
    expect(prompts[1]).not.toContain('2. [queue/person-stop]');
  });

  it('retries a void iteration before seq advances', async () => {
    let invokeCount = 0;
    const seqs: number[] = [];
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as {
        seq: number;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      invokeCount += 1;
      seqs.push(p.seq);
      if (invokeCount === 1) {
        p.callback(iterationResult(''));
        return;
      }
      p.callback(iterationResult('real work happened'));
    });

    const state = await coordinator.startLoop('chat-degraded-void-iteration', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      // Longer waits: this test ran past 5 s on a busy Windows PC (the final wrap-up round was slow), not a loop fault.
      await waitForCondition(() => invokeCount >= 2, 9000);
      await waitForCondition(() => coordinator.getLoop(state.id)?.status !== 'running', 9000);
      expect(seqs[0]).toBe(0);
      expect(seqs[1]).toBe(0);
      expect(invokeCount).toBeGreaterThanOrEqual(2);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('does not retry when degraded-iteration retry is disabled', async () => {
    let invokeCount = 0;
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (result: LoopChildResult | { error: string }) => void };
      invokeCount += 1;
      p.callback({ error: 'boom' });
    });

    const state = await coordinator.startLoop('chat-degraded-disabled', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      degradedIterationRetry: { enabled: false, maxRetries: 2 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'error', 5000);
      expect(invokeCount).toBe(1);
      expect(coordinator.getLoop(state.id)?.status).toBe('error');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('parks structured rate-limit invocation errors before degraded retry', async () => {
    let invokeCount = 0;
    const scheduler = vi.fn<ProviderLimitResumeScheduler>(() => () => { /* noop */ });
    const providerLimitEvents: unknown[] = [];
    coordinator.setProviderLimitResumeScheduler(scheduler);
    coordinator.on('loop:provider-limit', (event) => providerLimitEvents.push(event));
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (result: LoopChildResult | { error: string }) => void };
      invokeCount += 1;
      p.callback({
        error: 'Too many requests',
        status: 429,
        headers: { 'retry-after': '60' },
        body: { error: { message: 'Rate limit exceeded; retry later.' } },
      } as never);
    });

    const startedAt = Date.now();
    const state = await coordinator.startLoop('chat-structured-rate-limit', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      provider: 'claude',
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
      degradedIterationRetry: { enabled: true, maxRetries: 2 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'provider-limit', 5000);
      const parked = coordinator.getLoop(state.id);
      expect(invokeCount).toBe(1);
      expect(parked).toMatchObject({
        status: 'provider-limit',
        endedAt: null,
      });
      expect(parked?.endReason).toContain('rate_limit');
      expect(providerLimitEvents[0]).toMatchObject({
        source: 'quota',
        action: 'throttle',
        willResume: true,
      });
      expect(scheduler).toHaveBeenCalledWith(expect.objectContaining({
        loopRunId: state.id,
        provider: 'claude',
        source: 'quota',
        action: 'throttle',
        resumeAt: expect.any(Number),
      }));
      expect(scheduler.mock.calls[0]?.[0].resumeAt).toBeGreaterThanOrEqual(startedAt + 60_000);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('uses classification to run one fresh-context retry for context overflow even when degraded retry is disabled', async () => {
    let invokeCount = 0;
    const forceContextResets: boolean[] = [];
    const contextWindowTokens: (number | undefined)[] = [];
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as {
        forceContextReset?: boolean;
        contextWindowTokens?: number;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      invokeCount += 1;
      forceContextResets.push(p.forceContextReset === true);
      contextWindowTokens.push(p.contextWindowTokens);
      if (invokeCount === 1) {
        p.callback({
          error: 'Request too large',
          status: 400,
          attemptEvidence: noneObservedEvidence,
          model: 'claude-default-current',
          body: {
            error: {
              message: "This model's maximum context length is 1000000 tokens. Your request used 1100001 tokens.",
            },
          },
        } as never);
        return;
      }
      p.callback(iterationResult('recovered after context reset'));
    });

    const state = await coordinator.startLoop('chat-context-overflow-routing', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      degradedIterationRetry: { enabled: false, maxRetries: 0 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => invokeCount >= 2, 5000);
      expect(forceContextResets).toEqual([false, true]);
      expect(contextWindowTokens).toEqual([undefined, 1_000_000]);
      const calibration = (coordinator.getLoop(state.id) as {
        contextWindowCalibration?: { model?: string; windowTokens: number };
      } | undefined)?.contextWindowCalibration;
      expect(calibration).toMatchObject({
        model: 'claude-default-current',
        windowTokens: 1_000_000,
      });
      expect(coordinator.getLoop(state.id)?.status).not.toBe('error');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('does not fall back to degraded retry when context-overflow recovery also fails', async () => {
    let invokeCount = 0;
    const forceContextResets: boolean[] = [];
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as {
        forceContextReset?: boolean;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      invokeCount += 1;
      forceContextResets.push(p.forceContextReset === true);
      p.callback({
        error: 'Request too large',
        status: 400,
        attemptEvidence: noneObservedEvidence,
        body: {
          error: {
            message: "This model's maximum context length is 200000 tokens. Your request used 220001 tokens.",
          },
        },
      } as never);
    });

    const state = await coordinator.startLoop('chat-context-overflow-no-generic-retry', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
      degradedIterationRetry: { enabled: true, maxRetries: 2 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'error', 5000);
      expect(invokeCount).toBe(2);
      expect(forceContextResets).toEqual([false, true]);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('does not retry over a pending terminal intent and pauses on block intent', async () => {
    let invokeCount = 0;
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      invokeCount += 1;
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'block', '--summary', 'operator intervention required'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback({ error: 'boom' });
    });

    const state = await coordinator.startLoop('chat-degraded-terminal-intent', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 2 },
      blockSanityProbe: { enabled: false },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'paused', 5000);
      expect(invokeCount).toBe(1);
      expect(coordinator.getLoop(state.id)?.status).toBe('paused');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('classifies degraded iterations correctly', () => {
    expect(classifyDegradedIteration(null, 'boom')).toBe('invocation-error');
    expect(classifyDegradedIteration(null, null)).toBeNull();
    expect(classifyDegradedIteration(iterationResult(''), null)).toBe('void-iteration');
    expect(classifyDegradedIteration(iterationResult('output'), null)).toBeNull();
    expect(
      classifyDegradedIteration(
        iterationResult('', {
          toolCalls: [{ toolName: 'Read', argsHash: 'abc', success: true, durationMs: 1 }],
        }),
        null,
      ),
    ).toBeNull();
  });

  it('WS5: a degraded attempt that WROTE into the workspace is never replayed, but the run survives it', async () => {
    // The observer diffs the whole execution cwd, so `writes-observed` can be a
    // concurrent writer rather than this attempt. Ending the run on that
    // evidence is what killed every loop between 2026-07-01 and 2026-09-04, so
    // the spent attempt is now booked as an iteration and the loop moves on.
    // The WS5 invariant that remains: the SAME seq is never invoked twice.
    const seqs: number[] = [];
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { seq: number; callback: (result: LoopChildResult | { error: string }) => void };
      seqs.push(p.seq);
      p.callback({
        error: 'stream cut mid-write',
        attemptEvidence: {
          outcome: 'failed',
          outputExcerpt: 'partial',
          workspaceEffect: 'writes-observed',
          filesChanged: [{ path: 'src/half-written.ts', additions: 12, deletions: 0, contentHash: 'h1' }],
          providerThreadReusable: false,
        },
      } as never);
    });

    const state = await coordinator.startLoop('chat-ws5-writes-observed', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
      degradedIterationRetry: { enabled: true, maxRetries: 2 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      // It gets past iteration 1 instead of being sealed there.
      await waitForCondition(() => seqs.length >= 2, 5000);
      const final = coordinator.getLoop(state.id);
      // No seq is ever invoked twice — the failed attempt was booked, not replayed.
      expect(new Set(seqs).size).toBe(seqs.length);
      expect(final?.endReason ?? '').not.toContain('paused for review');
      expect(final?.status).not.toBe('completed-needs-review');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('a child that never calls back times out and stops as attempt-failed with UNKNOWN workspace effects', async () => {
    vi.useFakeTimers();
    const success = vi.fn();
    coordinator.on('loop:completed-needs-review', success);
    coordinator.on('loop:completed', success);
    let invokeCount = 0;
    coordinator.on('loop:invoke-iteration', () => {
      invokeCount += 1;
    });

    const state = await coordinator.startLoop('chat-ws5-unknown-effect', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      iterationTimeoutMs: 1000,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
      degradedIterationRetry: { enabled: true, maxRetries: 2 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await vi.waitFor(() => expect(invokeCount).toBe(1));
      await vi.advanceTimersByTimeAsync(33_001);
      await vi.waitFor(() => expect(coordinator.getLoop(state.id)?.status).not.toBe('running'));
      expect(invokeCount).toBe(1);
      const final = coordinator.getLoop(state.id);
      expect(final?.status).toBe('attempt-failed');
      expect(final?.endReason).toContain('timed out');
      expect(final?.endEvidence?.['workspaceEffect']).toBe('unknown');
      expect(success).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await coordinator.cancelLoop(state.id);
    }
  });

  it('WS5: an unattended evidence-less failure has UNKNOWN workspace state and stops as failed', async () => {
    let invokeCount = 0;
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as { callback: (result: LoopChildResult | { error: string }) => void };
      invokeCount += 1;
      // Bare error without attemptEvidence — the shape of a throw that
      // bypassed the invoker's observers entirely.
      p.callback({ error: 'boom' });
    });

    const state = await coordinator.startLoop('chat-ws5-bare-error', {
      initialPrompt: 'keep going',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
      degradedIterationRetry: { enabled: true, maxRetries: 2 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: 'false',
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'attempt-failed', 5000);
      expect(invokeCount).toBe(1);
      const final = coordinator.getLoop(state.id);
      expect(final?.endReason).toContain('UNPROVABLE');
      expect(final?.endEvidence?.['workspaceEffect']).toBe('unknown');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('re-sends the parent-chat replay when a retry forces a fresh session on a later iteration', async () => {
    // T15 sends the replay on iteration 0 and post-recycle only. A degraded
    // retry that cannot preserve the thread IS a recycle — the retried child is
    // a brand-new session — so it must get the replay back even though the
    // first attempt at that seq deliberately went without it.
    const marker = 'parent-chat-replay-marker-xyz';
    const promptsBySeq = new Map<number, string[]>();
    let invokeCount = 0;
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as {
        seq: number;
        prompt: string;
        forceContextReset?: boolean;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      invokeCount += 1;
      const seen = promptsBySeq.get(p.seq) ?? [];
      seen.push(p.prompt);
      promptsBySeq.set(p.seq, seen);
      // seq 0 succeeds; the FIRST attempt at seq 1 fails retryably, which
      // forces a fresh session for the second attempt at seq 1.
      if (p.seq === 1 && seen.length === 1) {
        p.callback({ error: 'boom', attemptEvidence: noneObservedEvidence } as never);
        return;
      }
      p.callback(iterationResult(`attempt-${invokeCount}`));
    });

    const state = await coordinator.startLoop(
      'chat-replay-on-forced-reset',
      {
        initialPrompt: 'keep going',
        workspaceCwd: workspace,
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 2 },
        degradedIterationRetry: { enabled: true, maxRetries: 2 },
        completion: {
          ...defaultLoopConfig(workspace, 'x').completion,
          verifyCommand: 'false',
          runVerifyTwice: false,
          requireCompletedFileRename: false,
          crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
        },
      },
      undefined,
      { existingSessionContext: marker },
    );

    try {
      await waitForCondition(() => (promptsBySeq.get(1)?.length ?? 0) >= 2, 8000);
      const seq0 = promptsBySeq.get(0) ?? [];
      const seq1 = promptsBySeq.get(1) ?? [];
      expect(seq0[0]).toContain(marker);
      // First attempt at seq 1: no recycle yet, so no replay.
      expect(seq1[0]).not.toContain(marker);
      // Retry after the forced reset: replay AND goal are back.
      expect(seq1[1]).toContain(marker);
      expect(seq1[1]).toContain('keep going');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  }, 15_000);
});

async function waitForCondition(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('condition was not met before timeout');
}

function silentIo() {
  return {
    stdout: { write: () => true },
    stderr: { write: () => true },
  };
}

function iterationResult(output: string, overrides?: Partial<LoopChildResult>): LoopChildResult {
  return {
    childInstanceId: null,
    output,
    tokens: 1,
    filesChanged: [],
    toolCalls: [],
    errors: [],
    testPassCount: null,
    testFailCount: null,
    exitedCleanly: true,
    ...overrides,
  };
}
