import { createHash } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as agentCli from './agent-cli';
import { buildJudgePrompt, codexJudgeRunner, judgeOneOrder, judgePair, parseJudgeResponse, stripIdentifyingText } from './judge';
import type { JudgeRunner } from './judge';
import type { AgentRunResult, TaskDefinition } from './types';
import { emptyUsage } from './types';

const task: TaskDefinition = {
  id: 'T-1',
  repoId: 'r',
  commitSha: 'c1',
  parentSha: 'p1',
  commitMessage: 'fix: thing',
  size: 'small',
  prompt: 'Fix the thing.',
  hiddenTests: ['t.spec.ts'],
  hiddenTestCommand: ['true'],
  damageCommands: [],
  sourceFiles: ['t.ts'],
  verification: { failOnParent: true, passOnCommit: true, checkedAt: '', evidenceDir: '' },
};

function agentResult(finalText: string): AgentRunResult {
  return {
    finalText,
    usage: emptyUsage(),
    turns: 1,
    toolErrors: [],
    hitTurnCap: false,
    durationMs: 1,
    exitCode: 0,
    timedOut: false,
    rawLogPath: '',
  };
}

function verdictJson(winner: 'x' | 'y', xScore: number, yScore: number): string {
  return JSON.stringify({
    x: { correctBeyondTests: xScore, fitsCodebaseStyle: xScore, noUnrequestedChanges: xScore, wouldMergeAsIs: xScore > 5, notes: '' },
    y: { correctBeyondTests: yScore, fitsCodebaseStyle: yScore, noUnrequestedChanges: yScore, wouldMergeAsIs: yScore > 5, notes: '' },
    winner,
  });
}

function judgePreferring(preferred: 'subject' | 'baseline' | 'first'): JudgeRunner {
  return async (prompt: string): Promise<AgentRunResult> => {
    const xSection = prompt.split('Patch X:')[1]?.split('Patch Y:')[0] ?? '';
    const subjectIsX = xSection.includes('+subject');
    const winner: 'x' | 'y' = preferred === 'first'
      ? 'x'
      : preferred === 'subject'
        ? (subjectIsX ? 'x' : 'y')
        : (subjectIsX ? 'y' : 'x');
    return agentResult(verdictJson(winner, winner === 'x' ? 9 : 3, winner === 'y' ? 9 : 3));
  };
}

afterEach(() => vi.restoreAllMocks());

describe('judge', () => {
  it('requests read-only execution for every Codex judge order in the real checkout', async () => {
    const run = vi.spyOn(agentCli, 'runCodexAgent').mockResolvedValue(agentResult(verdictJson('x', 9, 3)));
    const judge = codexJudgeRunner((order) => `/fixture/${order}.log`, 1234);
    await judge('first order');
    await judge('second order');
    expect(run).toHaveBeenCalledTimes(2);
    for (const [index, prompt] of ['first order', 'second order'].entries()) {
      expect(run).toHaveBeenNthCalledWith(index + 1, {
        prompt, cwd: process.cwd(), logPath: `/fixture/codex-${index + 1}.log`,
        timeoutMs: 1234, readOnly: true,
      });
    }
  });

  it('strips co-author trailers and model-identifying comments but keeps code', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '-old line',
      '+new line',
      '+// Generated with Claude Code',
      '+Co-Authored-By: Claude <noreply@anthropic.com>',
      '+// written by codex',
      '+const value = compute();',
    ].join('\n');
    const stripped = stripIdentifyingText(diff);
    expect(stripped).toContain('+new line');
    expect(stripped).toContain('+const value = compute();');
    expect(stripped).not.toContain('Claude');
    expect(stripped).not.toContain('codex');
  });

  it('asks both rubric questions and an explicit winner', () => {
    const prompt = buildJudgePrompt('fix it', '+x', '+y');
    expect(prompt).toContain('correctBeyondTests');
    expect(prompt).toContain('wouldMergeAsIs');
    expect(prompt).toContain('"winner"');
  });

  it('parses a verdict and rejects malformed judge output', () => {
    const parsed = parseJudgeResponse(verdictJson('x', 9, 3));
    expect(parsed?.winner).toBe('x');
    expect(parsed?.scores.x.correctBeyondTests).toBe(9);
    expect(parseJudgeResponse('not json at all')).toBeNull();
    expect(parseJudgeResponse('{"x": {"correctBeyondTests": 1}, "y": null, "winner": "x"}')).toBeNull();
  });

  it.each<[string, Record<string, unknown>]>([
    ['missing winner', { winner: undefined }],
    ['unknown winner', { winner: 'both' }],
    ['null score', { x: { correctBeyondTests: null } }],
    ['string score', { x: { correctBeyondTests: '9' } }],
    ['boolean score', { x: { correctBeyondTests: true } }],
    ['score above rubric', { x: { fitsCodebaseStyle: 11 } }],
    ['score below rubric', { y: { noUnrequestedChanges: -1 } }],
    ['missing merge answer', { x: { wouldMergeAsIs: undefined } }],
    ['null merge answer', { x: { wouldMergeAsIs: null } }],
    ['string merge answer', { y: { wouldMergeAsIs: 'yes' } }],
    ['non-text notes', { y: { notes: {} } }],
  ])('withholds an unavailable judge after %s instead of inventing a vote', async (_label, changes) => {
    const good = JSON.parse(verdictJson('x', 9, 3)) as Record<string, unknown>;
    const invalid = { ...good, ...changes };
    for (const side of ['x', 'y'] as const) {
      if (side in changes) invalid[side] = {
        ...(good[side] as Record<string, unknown>),
        ...(changes[side] as Record<string, unknown>),
      };
    }
    const text = JSON.stringify(invalid);
    expect(parseJudgeResponse(text)).toBeNull();
    const run = vi.fn(async () => agentResult(text));
    const pair = await judgePair('codex', run, task, 'D', '+subject', '+baseline');
    expect(pair.verdict).toBe('judge-unavailable');
    expect(pair.orders).toEqual([]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('preserves an explicit tie and genuine numeric zero/false answers', () => {
    const value = JSON.parse(verdictJson('x', 0, 0));
    value.winner = 'tie';
    const parsed = parseJudgeResponse(JSON.stringify(value));
    expect(parsed?.winner).toBe('tie');
    expect(parsed?.scores.x.correctBeyondTests).toBe(0);
    expect(parsed?.scores.y.wouldMergeAsIs).toBe(false);
  });

  it('records which side the subject occupied in each order', async () => {
    const subjectFirst = await judgeOneOrder(judgePreferring('first'), task, '+subject', '+baseline', 'x');
    expect(subjectFirst.subjectSide).toBe('x');
    expect(subjectFirst.winner).toBe('x');
    const subjectSecond = await judgeOneOrder(judgePreferring('first'), task, '+subject', '+baseline', 'y');
    expect(subjectSecond.subjectSide).toBe('y');
    expect(subjectSecond.winner).toBe('x');
  });

  it('counts a win only when the subject wins in both orders', async () => {
    const firstPositionBias = judgePreferring('first');
    const pair = await judgePair('claude', firstPositionBias, task, 'D', '+subject', '+baseline');
    expect(pair.verdict).toBe('tie');
    expect(pair.orders).toHaveLength(2);
  });

  it('returns arm-win when the subject wins both orders', async () => {
    const pair = await judgePair('claude', judgePreferring('subject'), task, 'D', '+subject', '+baseline');
    expect(pair.verdict).toBe('arm-win');
  });

  it('persists the numbered repeats and exact stripped patch identities for both sides', async () => {
    const pair = await judgePair('claude', judgePreferring('subject'), task, 'D', '+subject', '+baseline', {
      subjectRunNumber: 2, baselineRunNumber: 3,
    });
    expect(pair.subjectRunNumber).toBe(2);
    expect(pair.baselineRunNumber).toBe(3);
    expect(pair.subjectPatchSha256).toBe(createHash('sha256').update('+subject').digest('hex'));
    expect(pair.baselinePatchSha256).toBe(createHash('sha256').update('+baseline').digest('hex'));
  });

  it('returns baseline-win when the baseline wins both orders', async () => {
    const pair = await judgePair('claude', judgePreferring('baseline'), task, 'D', '+subject', '+baseline');
    expect(pair.verdict).toBe('baseline-win');
  });

  it('collapses a split decision to a tie', async () => {
    let call = 0;
    const split: JudgeRunner = async (prompt) => {
      const runner = judgePreferring(call === 0 ? 'subject' : 'baseline');
      call += 1;
      return runner(prompt);
    };
    const pair = await judgePair('claude', split, task, 'D', '+subject', '+baseline');
    expect(pair.verdict).toBe('tie');
  });

  it('records an unavailable judge instead of silently substituting another model', async () => {
    const broken = async (): Promise<AgentRunResult> => {
      throw new Error('codex CLI missing');
    };
    const pair = await judgePair('codex', broken, task, 'G', '+subject', '+baseline');
    expect(pair.verdict).toBe('judge-unavailable');
    expect(pair.error).toContain('codex CLI missing');
  });

  it.each([
    ['reported error', { error: 'fixture failure', exitCode: 0 }, 'fixture failure'],
    ['error and failed exit', { error: 'fixture failure', exitCode: 1 }, 'fixture failure'],
    ['timeout', { timedOut: true }, 'timed out'],
    ['turn cap', { hitTurnCap: true }, 'turn cap'],
    ['failed exit without error', { exitCode: 1 }, 'exit 1'],
    ['no completed exit', { exitCode: null }, 'exit null'],
  ] satisfies [string, Partial<AgentRunResult>, string][])(
    'rejects valid verdict JSON after %s and retains earlier completed orders and patch identities',
    async (_label, failure, reason) => {
      for (const failedOrder of [1, 2]) {
        const successfulJudge = judgePreferring('subject');
        let calls = 0;
        const runJudge = vi.fn(async (prompt: string): Promise<AgentRunResult> => {
          calls += 1;
          const result = await successfulJudge(prompt);
          return calls === failedOrder ? { ...result, ...failure } : result;
        });
        const pair = await judgePair('codex', runJudge, task, 'D', '+subject', '+baseline', {
          subjectRunNumber: 2, baselineRunNumber: 3,
        });
        expect(pair.verdict).toBe('judge-unavailable');
        expect(pair.error).toContain(reason);
        expect(pair.orders).toHaveLength(failedOrder - 1);
        expect(runJudge).toHaveBeenCalledTimes(failedOrder);
        if (failedOrder === 2) {
          expect(pair.orders[0]?.subjectSide).toBe('x');
          expect(pair.orders[0]?.winner).toBe('x');
        }
        expect(pair.subjectRunNumber).toBe(2);
        expect(pair.baselineRunNumber).toBe(3);
        expect(pair.subjectPatchSha256).toBe(createHash('sha256').update('+subject').digest('hex'));
        expect(pair.baselinePatchSha256).toBe(createHash('sha256').update('+baseline').digest('hex'));
      }
    },
  );
});
