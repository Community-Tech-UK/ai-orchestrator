/** A finished run waiting for a person's sign-off: the time limit, live and after a restart, and what the screen is told. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultLoopConfig, type LoopState } from '../../shared/types/loop.types';
import { loopActiveElapsedMs } from '../../shared/utils/loop-active-elapsed';
import { buildLoopTerminalChatSummary } from './loop-chat-summary';
import { LoopCoordinator, type LoopChildResult } from './loop-coordinator';
import { cleanupLoopCoordinatorSpec } from './loop-coordinator-test-cleanup';
import { checkLoopHardCaps, reconcileRestoredLoopState } from './loop-coordinator-state-helpers';
import { loopStateFile, resolveLoopArtifactPaths } from './loop-artifact-paths';

const LIMIT_MS = 60_000;

describe('time limit while a finished run waits for sign-off', () => {
  let workspace: string;
  let coordinator: LoopCoordinator;
  let now: number;
  let rounds: number;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'loop-sign-off-clock-'));
    now = 1_000_000;
    rounds = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    coordinator = new LoopCoordinator();
    coordinator.on('loop:invoke-iteration', (payload: { loopRunId: string; workspaceCwd: string; callback: (r: LoopChildResult) => void }) => {
      rounds++;
      now += 10_000;
      const paths = resolveLoopArtifactPaths(payload.workspaceCwd, payload.loopRunId);
      mkdirSync(paths.dir, { recursive: true });
      writeFileSync(loopStateFile(paths, 'DONE.txt'), 'done\n');
      queueMicrotask(() => payload.callback({
        childInstanceId: null, output: `Answer ${rounds}\n<promise>DONE</promise>`, tokens: 1, filesChanged: [], toolCalls: [],
        errors: [], testPassCount: null, testFailCount: null, exitedCleanly: true,
      }));
    });
  });

  afterEach(async () => {
    await cleanupLoopCoordinatorSpec({ coordinator, workspace });
    vi.restoreAllMocks();
  }, 20_000);

  async function finishedLoop(): Promise<string> {
    writeFileSync(join(workspace, 'STAGE.md'), 'IMPLEMENT\n');
    const config = defaultLoopConfig(workspace, 'do the thing');
    config.completion.verifyCommand = '';
    config.audit.preflightMode = 'off';
    config.caps.maxWallTimeMs = LIMIT_MS;
    config.caps.capWrapUpIteration = false;
    const { id } = await coordinator.startLoop('chat-sign-off', config);
    await vi.waitFor(() => expect(coordinator.getLoop(id)?.status).toBe('paused'), { timeout: 10_000 });
    expect(coordinator.getLoop(id)?.lastCompletionOutcome).toBe('unverifiable');
    return id;
  }

  it('does not count the wait, live or in the time shown', async () => {
    const id = await finishedLoop();
    now += 10 * LIMIT_MS;
    expect(loopActiveElapsedMs(coordinator.getLoop(id)!, now)).toBe(10_000);
    expect(checkLoopHardCaps(coordinator.getLoop(id)!)).toBeNull();
  }, 20_000);

  it('runs another round after a long wait, and still counts working time towards the limit', async () => {
    const id = await finishedLoop();
    now += 10 * LIMIT_MS;
    expect(coordinator.intervene(id, 'Also list the smallest file.')).toBe(true);
    expect(coordinator.resumeLoop(id)).toBe(true);
    await vi.waitFor(() => expect(rounds).toBe(2), { timeout: 10_000 });
    await vi.waitFor(() => expect(coordinator.getLoop(id)?.status).toBe('paused'), { timeout: 10_000 });
    expect(loopActiveElapsedMs(coordinator.getLoop(id)!, now)).toBe(20_000);
    const spent = { ...coordinator.getLoop(id)!, status: 'running', globalPauseClock: { pausedMs: 10 * LIMIT_MS } } as LoopState;
    now += LIMIT_MS;
    expect(checkLoopHardCaps(spent)).toBe('wall-time');
  }, 30_000);

  it('reports the pause before the unconfirmed finish, so no screen shows a rejected completion first', async () => {
    const order: string[] = [];
    coordinator.on('loop:state-changed', ({ state }: { state: LoopState }) => { if (state.status === 'paused') order.push('paused'); });
    coordinator.on('loop:claimed-done-but-failed', ({ failure }: { failure: string }) => order.push(failure));
    await finishedLoop();
    await vi.waitFor(() => expect(order).toHaveLength(2));
    expect(order[0]).toBe('paused');
    expect(order[1]).toMatch(/Nothing has checked its work automatically/);
    expect(order[1]).not.toMatch(/verify command|fresh-eyes/i);
  }, 20_000);

  it('records that nothing checked the run when it is accepted, and leaves the wait out of the chat summary', async () => {
    const id = await finishedLoop();
    let ended: LoopState | undefined;
    coordinator.on('loop:state-changed', ({ state }: { state: LoopState }) => { if (state.endedAt !== null) ended = state; });
    now += 10 * LIMIT_MS;
    expect(await coordinator.acceptCompletion(id)).toBe(true);
    const final = ended ?? coordinator.getLoop(id)!;
    expect(final.status).toBe('completed-needs-review');
    expect(final.endEvidence?.['acceptedUnchecked']).toBe(true);
    const summary = buildLoopTerminalChatSummary(final).content;
    expect(summary).toContain('Finished: you accepted it');
    expect(summary).toContain('Nothing checked it automatically');
    expect(summary).toMatch(/Duration: 10s/);
  }, 20_000);
});

describe('runs saved by an older build', () => {
  const saved = (over: Partial<LoopState> = {}): LoopState => ({
    id: 'old', chatId: 'chat', status: 'paused', startedAt: 1_000, endedAt: null, totalIterations: 1,
    manualReviewOnly: true, lastCompletionOutcome: 'unverifiable', config: defaultLoopConfig('/tmp/ws', 'goal'),
    lastIteration: { seq: 0, startedAt: 1_000, endedAt: 37_000, verifyStatus: 'not-run', progressVerdict: 'OK' },
    ...over,
  } as unknown as LoopState);

  it('stops the clock at the end of the last round', () => {
    const state = saved();
    reconcileRestoredLoopState(state);
    expect(loopActiveElapsedMs(state, 9_000_000)).toBe(36_000);
  });

  it('moves a stop recorded by a Harness restart back to when the wait began', () => {
    const state = saved({ globalPauseClock: { pausedMs: 0, pausedAt: 5_000_000 } });
    reconcileRestoredLoopState(state);
    expect(loopActiveElapsedMs(state, 9_000_000)).toBe(36_000);
  });

  it('leaves a run that is not waiting for sign-off alone', () => {
    const byHand = saved({ lastCompletionOutcome: undefined });
    reconcileRestoredLoopState(byHand);
    expect(byHand.globalPauseClock).toBeUndefined();
    const blocked = saved({ pauseSignalId: 'BLOCKED' });
    reconcileRestoredLoopState(blocked);
    expect(blocked.globalPauseClock).toBeUndefined();
  });
});
