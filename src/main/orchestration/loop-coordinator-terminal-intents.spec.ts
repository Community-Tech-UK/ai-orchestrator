import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoopCoordinator, type LoopChildResult } from './loop-coordinator';
import { failingVerifyCommand, passingVerifyCommand } from './loop-test-commands';
import { defaultLoopConfig, type LoopTerminalIntent } from '../../shared/types/loop.types';
import { runLoopControlCli } from './loop-control-cli';
import { getLessonStore, _resetLessonStoreForTesting } from '../memory/lesson-store';
import {
  getRecallTraceStore,
  _resetRecallTraceStoreForTesting,
} from '../memory/retrieval-eval/recall-trace-store';
import { useRealIterationPause } from './loop-coordinator-test-pause';

vi.mock('./loop-coordinator-utils', async (importOriginal) =>
  (await import('./loop-coordinator-test-pause')).withShortIterationPause(await importOriginal()));

// LT-29x test setup: the real SettingsManager (`conf` under the hood) throws
// "Please specify the `projectName` option" outside a real Electron app
// context, which silently swallows `assemblePlanStageContext` (the PLAN-stage
// lesson-surfacing block) in this bare tmpdir workspace — pre-existing
// environment limitation, unrelated to the LT-29x fix itself. Only the new
// lessons-reinforcement test below exercises `loop-coordinator.ts`'s one
// `getSettingsManager()` call site.
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({
    getAll: () => ({ loopSurfaceLessons: true, codememEnabled: false, loopSurfaceCodemem: true }),
  }),
}));

let workspace: string;
let coordinator: LoopCoordinator;

const LOOP_EVENT_TIMEOUT_MS = 15_000;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'loop-terminal-intents-'));
  // A reviewer-backed loop must live in a git repository — otherwise every
  // review round is handed an empty diff and approves by default, which
  // `blindReviewerWorkspaceStartError` refuses at start. It asks git
  // (`rev-parse --is-inside-work-tree`), so this has to be a real repo.
  execFileSync('git', ['init', '--quiet'], { cwd: workspace, stdio: 'ignore' });
  writeFileSync(join(workspace, 'STAGE.md'), 'IMPLEMENT\n');
  coordinator = new LoopCoordinator();
});

afterEach(async () => {
  for (const loop of coordinator.getActiveLoops()) {
    await coordinator.cancelLoop(loop.id);
  }
  try { rmSync(workspace, { recursive: true, force: true }); } catch { /* noop */ }
});

describe('LoopCoordinator terminal intents', () => {
  it('pauses instead of continuing when a complete intent has no configured verify command', async () => {
    const claimedFailed = waitForEvent<{ signal: string; failure: string }>(
      coordinator,
      'loop:claimed-done-but-failed',
    );
    let invokeCount = 0;
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      invokeCount += 1;
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'complete', '--summary', 'verified manually'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback(iterationResult('declared complete after manual checks'));
    });

    let state: Awaited<ReturnType<LoopCoordinator['startLoop']>> | undefined;
    try {
      state = await coordinator.startLoop('chat-complete-no-verify', {
        initialPrompt: 'do thing',
        workspaceCwd: workspace,
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 5 },
        completion: {
          ...defaultLoopConfig(workspace, 'x').completion,
          verifyCommand: '',
          runVerifyTwice: false,
          requireCompletedFileRename: false,
          crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
        },
      });

      await expect(claimedFailed).resolves.toMatchObject({
        signal: 'declared-complete',
        failure: expect.stringContaining('Nothing has checked its work automatically, because this run has no check command'),
      });
      await waitForCondition(() => coordinator.getLoop(state!.id)?.status === 'paused');
      expect(coordinator.getLoop(state.id)?.terminalIntentHistory).toEqual([
        expect.objectContaining({
          kind: 'complete',
          status: 'rejected',
          statusReason: 'completion not verified — no verify command configured and fresh-eyes review is not enabled',
        }),
      ]);
      expect(invokeCount).toBe(1);
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
    }
  });

  it('rejects a complete intent with the REVIEW-failed reason (not "no verify command") when the fresh-eyes review produced no verdict', async () => {
    // Reproduces the reported scenario: a no-verify loop whose completion
    // authority is the fresh-eyes review. The review RAN but every reviewer
    // returned unparseable output (empty reviewersUsed). The operator-facing
    // rejection must blame the failed review, NOT a missing verify command.
    coordinator.setFreshEyesReviewer(async () => ({
      findings: [],
      reviewersUsed: [],
      summary: 'No reviewers available for headless review.',
      infrastructureError: 'cursor: Reviewer returned unparseable output; antigravity: Reviewer returned unparseable output',
    }));

    const claimedFailed = waitForEvent<{ signal: string; failure: string }>(
      coordinator,
      'loop:claimed-done-but-failed',
    );
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'complete', '--summary', 'implemented everything'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback(iterationResult('declared complete'));
    });

    let state: Awaited<ReturnType<LoopCoordinator['startLoop']>> | undefined;
    try {
      state = await coordinator.startLoop('chat-complete-review-errored', {
        initialPrompt: 'do thing',
        workspaceCwd: workspace,
        caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 5 },
        completion: {
          ...defaultLoopConfig(workspace, 'x').completion,
          verifyCommand: '',
          runVerifyTwice: false,
          requireCompletedFileRename: false,
          crossModelReview: { enabled: true, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
        },
      });

      const failed = await claimedFailed;
      expect(failed.signal).toBe('declared-complete');
      expect(failed.failure).toContain('fresh-eyes review');
      expect(failed.failure).not.toContain('fresh-eyes review is not enabled');

      await waitForCondition(() => coordinator.getLoop(state!.id)?.status === 'paused');
      expect(coordinator.getLoop(state.id)?.terminalIntentHistory).toEqual([
        expect.objectContaining({
          kind: 'complete',
          status: 'rejected',
          statusReason: expect.stringContaining('could not produce a verdict'),
        }),
      ]);
    } finally {
      if (state) await coordinator.cancelLoop(state.id);
    }
  }, 20_000);

  it('accepts a complete intent even when the provider callback reports an error, then still runs verify', async () => {
    const completed = waitForEvent<{ signal: string }>(coordinator, 'loop:completed');
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'complete', '--summary', 'all implementation work is complete'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback({ error: 'Claude CLI exited with code 1' });
    });

    await coordinator.startLoop('chat-complete-intent', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: passingVerifyCommand(),
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    await expect(completed).resolves.toMatchObject({ signal: 'declared-complete' });
  }, 20_000);

  it('marks the loop failed from a fail intent without mapping it to provider error', async () => {
    const failed = waitForEvent<{ reason: string }>(coordinator, 'loop:failed');
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'fail', '--summary', 'cannot satisfy acceptance criteria'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback({ error: 'provider exited after failure declaration' });
    });

    const state = await coordinator.startLoop('chat-fail-intent', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: failingVerifyCommand(),
        runVerifyTwice: false,
      },
    });

    await expect(failed).resolves.toMatchObject({ reason: 'cannot satisfy acceptance criteria' });
    expect(coordinator.getLoop(state.id)?.status).toBe('failed');
  }, 20_000);

  it('imports a fail intent at the next pre-iteration boundary before spawning again', async () => {
    // Writes the intent between iterations, which needs the real gap.
    useRealIterationPause();
    const failed = waitForEvent<{ reason: string }>(coordinator, 'loop:failed');
    let loopControlEnv: NodeJS.ProcessEnv | undefined;
    let invokeCount = 0;
    const intentWritten = new Promise<void>((resolve, reject) => {
      coordinator.on('loop:iteration-complete', ({ seq }: { seq: number }) => {
        if (seq !== 0 || !loopControlEnv) return;
        void runLoopControlCli(
          ['node', 'aio-loop-control', 'fail', '--summary', 'preflight failure declaration'],
          loopControlEnv,
          silentIo(),
        ).then((code) => {
          expect(code).toBe(0);
          resolve();
        }).catch(reject);
      });
    });

    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      loopControlEnv = p.loopControlEnv;
      invokeCount += 1;
      p.callback(iterationResult('first iteration completed'));
    });

    const state = await coordinator.startLoop('chat-preflight-fail-intent', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
    });

    await intentWritten;
    await expect(failed).resolves.toMatchObject({ reason: 'preflight failure declaration' });
    expect(coordinator.getLoop(state.id)?.status).toBe('failed');
    expect(invokeCount).toBe(1);
  });

  it('schedules a wakeup intent, pauses, and injects wakeup context when resumed', async () => {
    const scheduler = vi.fn(() => () => { /* noop */ });
    const persisted: LoopTerminalIntent[] = [];
    coordinator.setProviderLimitResumeScheduler(scheduler);
    coordinator.setIntentPersistHook((intent) => {
      persisted.push(intent);
    });
    let invokeCount = 0;
    let secondPrompt = '';

    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        prompt: string;
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      invokeCount += 1;
      if (invokeCount === 1) {
        const code = await runLoopControlCli(
          ['node', 'aio-loop-control', 'wakeup', '--summary', 'wait for external CI to finish', '--resume-in', '60'],
          p.loopControlEnv,
          silentIo(),
        );
        expect(code).toBe(0);
        p.callback(iterationResult('scheduled delayed follow-up'));
        return;
      }
      secondPrompt = p.prompt;
      p.callback(iterationResult('resumed after wakeup'));
    });

    const state = await coordinator.startLoop('chat-wakeup-intent', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'paused');
      expect(invokeCount).toBe(1);
      expect(scheduler).toHaveBeenCalledWith(expect.objectContaining({
        loopRunId: state.id,
        source: 'wakeup',
        action: 'wakeup',
        reason: 'wait for external CI to finish',
      }));
      expect(coordinator.getLoop(state.id)?.terminalIntentHistory).toEqual([
        expect.objectContaining({
          kind: 'wakeup',
          status: 'accepted',
          statusReason: expect.stringContaining('scheduled wakeup'),
        }),
      ]);
      expect(persisted).toEqual([
        expect.objectContaining({
          kind: 'wakeup',
          status: 'accepted',
          resumeAt: expect.any(Number),
        }),
      ]);

      // The wake-up's own timer may wake this loop: it is sleeping until that time.
      expect(coordinator.resumeLoop(state.id, 'limit-wake')).toBe(true);
      await waitForCondition(() => invokeCount >= 2);
      expect(secondPrompt).toContain('Wakeup resumed');
      expect(secondPrompt).toContain('wait for external CI to finish');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  }, 20_000);

  it('keeps a pause pressed mid-turn, whatever wake-up that turn asked for (LT-1370)', async () => {
    const scheduler = vi.fn(() => () => { /* noop */ });
    coordinator.setProviderLimitResumeScheduler(scheduler);
    let loopRunId = '';
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as { loopControlEnv: NodeJS.ProcessEnv; callback: (result: LoopChildResult) => void };
      expect(coordinator.pauseLoop(loopRunId)).toBe(true);
      await runLoopControlCli(['node', 'aio-loop-control', 'wakeup', '--summary', 'next step', '--resume-in', '60'], p.loopControlEnv, silentIo());
      p.callback(iterationResult('one step done'));
    });
    coordinator.on('loop:started', (started: { loopRunId: string }) => { loopRunId = started.loopRunId; });
    // The intent enters history as accepted and is only rejected after its file is archived, so wait for the
    // recorded event rather than for history to have an entry.
    const recorded = waitForEvent<{ intent: { kind: string; status: string } }>(coordinator, 'loop:terminal-intent-recorded', LOOP_EVENT_TIMEOUT_MS);
    const state = await coordinator.startLoop('chat-paused-wakeup', {
      initialPrompt: 'do thing', workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 3 },
    });

    try {
      expect((await recorded).intent).toMatchObject({ kind: 'wakeup', status: 'rejected' });
      expect(coordinator.getLoop(state.id)?.terminalIntentHistory).toHaveLength(1);
      expect(coordinator.getLoop(state.id)).toMatchObject({ status: 'paused', endReason: 'Paused by request' });
      expect(coordinator.getLoop(state.id)?.terminalIntentHistory?.[0]).toMatchObject({ kind: 'wakeup', status: 'rejected' });
      expect(scheduler).not.toHaveBeenCalled();
      // A timer left over from an earlier wake-up, or a restored one, does not override the pause either.
      expect(coordinator.resumeLoop(state.id, 'limit-wake')).toBe(false);
      expect(coordinator.getLoop(state.id)?.status).toBe('paused');
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  }, 20_000);

  it('accepts a complete intent from an intervention-consuming iteration when verify passes', async () => {
    const completed = waitForEvent<{ signal: string }>(coordinator, 'loop:completed', LOOP_EVENT_TIMEOUT_MS);
    coordinator.on('loop:started', ({ loopRunId }: { loopRunId: string }) => {
      expect(coordinator.intervene(loopRunId, 'operator correction')).toBe(true);
    });
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'complete', '--summary', 'complete after intervention'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback(iterationResult('declared complete after applying intervention'));
    });

    const state = await coordinator.startLoop('chat-deferred-complete-intent', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 2 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: passingVerifyCommand(),
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    await expect(completed).resolves.toMatchObject({ signal: 'declared-complete' });
    await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'completed');
    expect(coordinator.getLoop(state.id)?.terminalIntentHistory).toEqual([
      expect.objectContaining({
        kind: 'complete',
        status: 'accepted',
        statusReason: 'completion accepted via declared-complete',
      }),
    ]);
  });

  // LT-29x (fable-ws16 livetest, check 6): before this fix, a clean
  // successful `terminate(state, 'completed', …)` NEVER populated the
  // convergence note (`evidence-resolver.ts`'s accepted-completion branch
  // returns `convergenceNote: null` by design, and nothing else sets it on
  // this path), so `creditSurfacedLessonUse`'s `outcomeText` argument was
  // always `undefined` and it no-opped on every genuinely successful loop —
  // contrary to `loop-lesson-use-credit.ts`'s own "always-present" doc
  // comment. The fix falls back to the accepted terminal intent's own
  // `summary`, which IS present on this path.
  it('LT-29x: reinforces a surfaced lesson on use when the declared-complete summary echoes it, on a clean successful completion', async () => {
    _resetLessonStoreForTesting();
    _resetRecallTraceStoreForTesting();
    const lessonText = 'Always pass the --port flag to set a custom Electron remote debugging port.';
    const { lesson } = getLessonStore().capture(lessonText);

    const completed = waitForEvent<{ signal: string }>(coordinator, 'loop:completed', LOOP_EVENT_TIMEOUT_MS);
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        [
          'node', 'aio-loop-control', 'complete', '--summary',
          'Applied the surfaced lesson: always pass the --port flag to set a custom Electron remote debugging port.',
        ],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback(iterationResult('declared complete, applying surfaced lesson'));
    });

    const state = await coordinator.startLoop('chat-lesson-reinforce', {
      initialPrompt: 'do the thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 2 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: passingVerifyCommand(),
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    await expect(completed).resolves.toMatchObject({ signal: 'declared-complete' });
    await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'completed');

    expect(getLessonStore().get(lesson.id)?.uses).toBe(1);
    const traces = getRecallTraceStore().bySurface('lessons');
    expect(traces.some((t) => t.usedIds.includes(lesson.id))).toBe(true);

    _resetLessonStoreForTesting();
    _resetRecallTraceStoreForTesting();
  });

  it('pushes verify failure output into the next pending intervention', async () => {
    const claimedFailed = waitForEvent<{ failure: string }>(
      coordinator,
      'loop:claimed-done-but-failed',
      LOOP_EVENT_TIMEOUT_MS,
    );
    const iterationComplete = waitForEvent(coordinator, 'loop:iteration-complete', LOOP_EVENT_TIMEOUT_MS);
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'complete', '--summary', 'all done'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback(iterationResult('declared complete'));
    });

    const state = await coordinator.startLoop('chat-verify-failed-feedback', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: `"${process.execPath}" -e "console.error('first verify failed'); process.exit(1)"`,
        runVerifyTwice: false,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await expect(claimedFailed).resolves.toMatchObject({
        failure: expect.stringContaining('first verify failed'),
      });
      await iterationComplete;
      expect(coordinator.getLoop(state.id)?.pendingInterventions.map((item) => item.message)).toEqual([
        expect.stringContaining('first verify failed'),
      ]);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  }, 20_000);

  it('pushes second verify failure output into the next pending intervention', async () => {
    writeFileSync(
      join(workspace, 'verify-second.js'),
      [
        "const fs = require('node:fs');",
        "const p = 'verify-count.txt';",
        "const n = fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0;",
        "fs.writeFileSync(p, String(n + 1));",
        'if (n === 0) process.exit(0);',
        "console.error('second verify failed');",
        'process.exit(1);',
      ].join('\n'),
    );
    const claimedFailed = waitForEvent<{ failure: string }>(
      coordinator,
      'loop:claimed-done-but-failed',
      LOOP_EVENT_TIMEOUT_MS,
    );
    const iterationComplete = waitForEvent(coordinator, 'loop:iteration-complete', LOOP_EVENT_TIMEOUT_MS);
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'complete', '--summary', 'all done'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback(iterationResult('declared complete'));
    });

    const state = await coordinator.startLoop('chat-second-verify-failed-feedback', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: `"${process.execPath}" verify-second.js`,
        runVerifyTwice: true,
        requireCompletedFileRename: false,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await expect(claimedFailed).resolves.toMatchObject({
        failure: expect.stringContaining('second verify failed'),
      });
      await iterationComplete;
      expect(coordinator.getLoop(state.id)?.pendingInterventions.map((item) => item.message)).toEqual([
        expect.stringContaining('second verify failed'),
      ]);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('pushes completed-file rename gate failure into the next pending intervention', async () => {
    const claimedFailed = waitForEvent<{ failure: string }>(
      coordinator,
      'loop:claimed-done-but-failed',
      LOOP_EVENT_TIMEOUT_MS,
    );
    const iterationComplete = waitForEvent(coordinator, 'loop:iteration-complete', LOOP_EVENT_TIMEOUT_MS);
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'complete', '--summary', 'all done'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback(iterationResult('declared complete'));
    });

    const state = await coordinator.startLoop('chat-rename-gate-feedback', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: passingVerifyCommand(),
        runVerifyTwice: false,
        requireCompletedFileRename: true,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await expect(claimedFailed).resolves.toMatchObject({
        failure: expect.stringContaining('no *_Completed.md rename observed'),
      });
      await iterationComplete;
      expect(coordinator.getLoop(state.id)?.pendingInterventions.map((item) => item.message)).toEqual([
        expect.stringContaining('*_Completed.md rename'),
      ]);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  }, 20_000);

  it('uses iterationTimeoutMs for the child invocation backstop', async () => {
    // WS5: a timed-out attempt bypassed the invoker's workspace observers, so
    // its effect is UNKNOWN — the loop stops as a failed attempt,
    // preserving the files for review. An automatic replay over unprovable
    // side effects is unsafe. The subject here is unchanged: the backstop
    // fires at the PER-ITERATION timeout (25ms), not the total wall cap.
    const completedNeedsReview = vi.fn();
    coordinator.on('loop:completed-needs-review', completedNeedsReview);
    const completed = vi.fn();
    coordinator.on('loop:completed', completed);
    let invokeCount = 0;
    let callback: ((result: LoopChildResult | { error: string }) => void) | undefined;
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      invokeCount += 1;
      callback = (payload as {
        callback: (result: LoopChildResult | { error: string }) => void;
      }).callback;
    });
    coordinator.on('loop:iteration-timeout', () => {
      // Production interrupts the active adapter at this boundary. Model the
      // adapter's resulting callback so timeout settlement can retain any
      // workspace observation instead of waiting for its 30-second backstop.
      callback?.({ error: 'interrupted at deadline' });
    });

    const state = await coordinator.startLoop('chat-iteration-timeout', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1, maxWallTimeMs: 250 },
      iterationTimeoutMs: 25,
    });

    await waitForCondition(() => coordinator.getLoop(state.id)?.status === 'attempt-failed', LOOP_EVENT_TIMEOUT_MS);
    expect(coordinator.getLoop(state.id)?.endReason).toContain('timed out after 25ms');
    expect(invokeCount).toBe(1);
    expect(completedNeedsReview).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
  }, 20_000);

  it('extends the child invocation backstop while matching loop activity is recent', async () => {
    const errors: string[] = [];
    const iterationComplete = waitForEvent<{ seq: number }>(coordinator, 'loop:iteration-complete', LOOP_EVENT_TIMEOUT_MS);
    coordinator.on('loop:error', ({ error }: { error: string }) => errors.push(error));
    coordinator.on('loop:invoke-iteration', (payload: unknown) => {
      const p = payload as {
        loopRunId: string;
        seq: number;
        stage: string;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      setTimeout(() => {
        coordinator.emit('loop:activity', {
          loopRunId: p.loopRunId,
          seq: p.seq,
          stage: p.stage,
          timestamp: Date.now(),
          kind: 'status',
          message: 'CLI status: busy',
        });
      }, 15);
      setTimeout(() => {
        p.callback(iterationResult('finished after active timeout checkpoint'));
      }, 45);
    });

    const state = await coordinator.startLoop('chat-active-timeout-extension', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1, maxWallTimeMs: 250 },
      iterationTimeoutMs: 25,
      streamIdleTimeoutMs: 100,
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    try {
      await expect(iterationComplete).resolves.toMatchObject({ seq: 0 });
      expect(errors).toEqual([]);
      expect(coordinator.getLoop(state.id)?.totalIterations).toBe(1);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  }, 20_000);

  it('prefers a structured block intent over a simultaneous BLOCKED.md file and archives the file', async () => {
    const paused = waitForEvent(coordinator, 'loop:paused-no-progress');
    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      writeFileSync(join(workspace, 'BLOCKED.md'), 'raw blocker\n');
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'block', '--summary', 'need operator decision'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback({
        childInstanceId: null,
        output: 'blocked',
        tokens: 1,
        filesChanged: [],
        toolCalls: [],
        errors: [],
        testPassCount: null,
        testFailCount: null,
        exitedCleanly: true,
      });
    });

    const state = await coordinator.startLoop('chat-block-intent', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      blockSanityProbe: { enabled: false },
    });

    await paused;
    expect(coordinator.getLoop(state.id)?.status).toBe('paused');
    expect(existsSync(join(workspace, 'BLOCKED.md'))).toBe(false);
  }, 20_000);

  it('FU-2: marks the loop manual-review-only when no verifyCommand is configured', async () => {
    const state = await coordinator.startLoop('chat-manual-review', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: '',
        // crossModelReview off so no plan-file workspace state interferes.
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });
    try {
      expect(state.manualReviewOnly).toBe(true);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('FU-2: does NOT mark manual-review-only when a verifyCommand is configured', async () => {
    const state = await coordinator.startLoop('chat-not-manual-review', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: passingVerifyCommand(),
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });
    try {
      expect(state.manualReviewOnly).toBe(false);
    } finally {
      await coordinator.cancelLoop(state.id);
    }
  });

  it('FU-8: cancelLoop awaits the registered adapter-cleanup hook', async () => {
    let resolveCleanup: (() => void) | undefined;
    const cleanupStarted = new Promise<string>((resolve) => {
      coordinator.setAdapterCleanupHook(async (loopRunId: string) => {
        resolve(loopRunId);
        await new Promise<void>((r) => { resolveCleanup = r; });
      });
    });
    coordinator.on('loop:invoke-iteration', () => {
      // Never callback — hold the iteration so cancellation is mid-flight.
    });

    const state = await coordinator.startLoop('chat-cleanup-hook', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1, maxWallTimeMs: 60_000 },
      iterationTimeoutMs: 60_000,
      completion: {
        ...defaultLoopConfig(workspace, 'x').completion,
        verifyCommand: passingVerifyCommand(),
        crossModelReview: { enabled: false, blockingSeverities: ['critical'], timeoutSeconds: 10, reviewDepth: 'structured' },
      },
    });

    let cancelDone = false;
    const cancelPromise = coordinator.cancelLoop(state.id).then((ok) => {
      cancelDone = true;
      return ok;
    });

    // The hook must be entered (cancelLoop has called terminate, which
    // invoked the hook), but cancelLoop must NOT have resolved yet — it's
    // awaiting our hook's still-unresolved promise.
    await expect(cleanupStarted).resolves.toBe(state.id);
    expect(cancelDone).toBe(false);

    // Resolve the hook; cancelLoop should now resolve.
    resolveCleanup!();
    await expect(cancelPromise).resolves.toBe(true);
  });

  it('treats a missing BLOCKED.md at archive time as benign (operator deleted manually) — no error event', async () => {
    const paused = waitForEvent(coordinator, 'loop:paused-no-progress');
    const archiveFailures: unknown[] = [];
    coordinator.on('loop:claimed-done-but-failed', (data) => archiveFailures.push(data));

    coordinator.on('loop:invoke-iteration', async (payload: unknown) => {
      const p = payload as {
        loopControlEnv: NodeJS.ProcessEnv;
        callback: (result: LoopChildResult | { error: string }) => void;
      };
      // Note: this iteration does NOT write BLOCKED.md before declaring
      // the block intent. The structured block intent path runs, the
      // archive helper finds no BLOCKED.md to move (ENOENT), and the
      // coordinator must treat that as a debug-level no-op — not a
      // claimed-done-but-failed event.
      const code = await runLoopControlCli(
        ['node', 'aio-loop-control', 'block', '--summary', 'need operator decision'],
        p.loopControlEnv,
        silentIo(),
      );
      expect(code).toBe(0);
      p.callback({
        childInstanceId: null,
        output: 'blocked',
        tokens: 1,
        filesChanged: [],
        toolCalls: [],
        errors: [],
        testPassCount: null,
        testFailCount: null,
        exitedCleanly: true,
      });
    });

    const state = await coordinator.startLoop('chat-block-no-file', {
      initialPrompt: 'do thing',
      workspaceCwd: workspace,
      caps: { ...defaultLoopConfig(workspace, 'x').caps, maxIterations: 1 },
      blockSanityProbe: { enabled: false },
    });

    await paused;
    expect(coordinator.getLoop(state.id)?.status).toBe('paused');
    expect(archiveFailures).toEqual([]);
  }, 20_000);
});

function waitForEvent<T = unknown>(
  coordinator: LoopCoordinator,
  eventName: string,
  timeoutMs?: number,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let timeout: NodeJS.Timeout | undefined;
    const onEvent = (payload: unknown) => {
      if (timeout) clearTimeout(timeout);
      resolve(payload as T);
    };
    if (timeoutMs !== undefined) {
      timeout = setTimeout(() => {
        coordinator.off(eventName, onEvent);
        reject(new Error(`Timed out waiting for ${eventName}`));
      }, timeoutMs);
    }
    coordinator.once(eventName, onEvent);
  });
}

/** Waits as long as a slow test computer may need: a shorter wait would fail a healthy test before its own limit does. */
async function waitForCondition(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('condition was not met before timeout');
}

function silentIo() {
  return {
    stdout: { write: () => true },
    stderr: { write: () => true },
  };
}

function iterationResult(output: string): LoopChildResult {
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
  };
}
