import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agenticPingPongReviewer,
  parseReviewerJson,
  type PingPongReviewerInput,
} from './agentic-pingpong-reviewer';
import { extractThinkingContent } from '../../shared/utils/thinking-extractor';
import { foldPingPongSpend } from './loop-spend-ledger';
import { spendProvenanceOf, type LoopSpendRow } from '../../shared/types/loop-spend.types';
import type { LoopState } from '../../shared/types/loop.types';
import { classifyPingPongSubjectHeuristic } from './pingpong-intent-classifier';

const runReviewSession = vi.hoisted(() => vi.fn());
const detectionTestState = vi.hoisted(() => ({
  availableClis: [
    { name: 'claude', installed: true },
    { name: 'codex', installed: true },
  ],
}));

const logPromptInjection = vi.hoisted(() => vi.fn());
vi.mock('../logging/prompt-injection-log', () => ({ logPromptInjection }));

vi.mock('./reviewer-session-spawner', () => ({
  getReviewerSessionSpawner: () => ({ runReviewSession }),
}));

vi.mock('../cli/cli-detection', () => ({
  detectAvailableClis: vi.fn(async () => detectionTestState.availableClis),
}));

// The reviewer resolves its model through the `reviewer-model-override` LEAF
// module (via `resolveOpenCheckerModel`), not through the review-execution host.
// Mocking the host here intercepted nothing and quietly let the real settings
// manager be reached; mock the module actually imported.
vi.mock('../review/reviewer-model-override', () => ({
  resolveReviewerModelOverride: vi.fn(() => undefined),
}));

function mockApprovedReviewSession(): void {
  runReviewSession.mockResolvedValueOnce({
    outcome: 'settled',
    finalOutput:
      '```json\n' +
      JSON.stringify({
        verdict: 'APPROVED',
        summary: 'No blocking issues remain.',
        completeness: {
          filesInspected: 1,
          commandsRun: 0,
          scopeCovered: 'src/widget.ts',
        },
        findings: [],
        ledger: [],
      }) +
      '\n```',
    instanceId: 'rev-1',
    tokensUsed: 123,
    costCents: 4,
  });
}

describe('parseReviewerJson', () => {
  it('parses a stored Claude reply with its own completeness (LT-1320)', () => {
    // Two code spans in prose and an ". Once " inside the JSON string used to be
    // rewritten by the display tidy-up before the app read the verdict.
    const cliText = [
      'The verdict is below.',
      '```json',
      '{"verdict":"CHANGES_REQUESTED","summary":"Fails because `add` and `subtract` are missing.","findings":[{"id":"f1","severity":"high","body":"Nothing calls it. Once wired, rerun."}],"completeness":{"filesInspected":2,"scopeCovered":"yes"},"ledger":[{"id":"f1","status":"open"}]}',
      '```',
    ].join('\n');
    const stored = extractThinkingContent(cliText, { headerStyle: false }).response;
    expect(stored).toBe(cliText);
    expect(parseReviewerJson(stored)?.['completeness']).toEqual({ filesInspected: 2, scopeCovered: 'yes' });
  });

  it('extracts a fenced ```json block', () => {
    const out = 'Some analysis...\n```json\n{"verdict":"APPROVED","summary":"ok"}\n```\n';
    expect(parseReviewerJson(out)).toEqual({ verdict: 'APPROVED', summary: 'ok' });
  });

  it('prefers the LAST json block when multiple are present', () => {
    const out = '```json\n{"verdict":"CHANGES_REQUESTED"}\n```\nmore\n```json\n{"verdict":"APPROVED"}\n```';
    expect(parseReviewerJson(out)).toEqual({ verdict: 'APPROVED' });
  });

  it('prefers the final structured block over an earlier untagged JSON example', () => {
    const out = [
      'Example only:',
      '```',
      '{"example":true}',
      '```',
      'Final answer:',
      '```',
      '{"verdict":"APPROVED","summary":"checked"}',
      '```',
    ].join('\n');

    expect(parseReviewerJson(out)).toEqual({ verdict: 'APPROVED', summary: 'checked' });
  });

  it('prefers a later bare final answer over an earlier fenced example', () => {
    const out = [
      'Earlier example:',
      '```json',
      '{"verdict":"CHANGES_REQUESTED"}',
      '```',
      'Final answer: {"verdict":"APPROVED"}',
    ].join('\n');

    expect(parseReviewerJson(out)).toEqual({ verdict: 'APPROVED' });
  });

  it('tolerates trailing prose after the JSON object', () => {
    const out = '```json\n{"verdict":"APPROVED","summary":"done"}\n```\nThanks for reading!';
    expect(parseReviewerJson(out)).toMatchObject({ verdict: 'APPROVED' });
  });

  it('falls back to a bare {...} object with no fence', () => {
    const out = 'verdict below\n{"verdict":"CHANGES_REQUESTED","findings":[]}';
    expect(parseReviewerJson(out)).toMatchObject({ verdict: 'CHANGES_REQUESTED' });
  });

  it('returns null for empty or non-JSON output (fail-closed upstream)', () => {
    expect(parseReviewerJson('')).toBeNull();
    expect(parseReviewerJson('no json here, just prose')).toBeNull();
  });
});

describe('agenticPingPongReviewer', () => {
  beforeEach(() => {
    runReviewSession.mockReset();
    logPromptInjection.mockReset();
    detectionTestState.availableClis = [
      { name: 'claude', installed: true },
      { name: 'codex', installed: true },
    ];
  });

  const accountingInput: PingPongReviewerInput = {
    loopRunId: 'loop-1', workspaceCwd: '/repo', goal: 'review widget', subject: 'impl',
    builderProvider: 'claude', reviewerProviderSetting: 'codex', triedReviewerProviders: [],
    ledger: [], roundNumber: 1, maxRounds: 4, blockingSeverities: ['critical', 'high'], timeoutMs: 1000,
  };
  const approvedOutput = JSON.stringify({ verdict: 'APPROVED', completeness: { filesInspected: 1, scopeCovered: 'src/widget.ts' }, findings: [], ledger: [] });

  it('reconstructs exact and zero-cent computed portions for older reviewer results', async () => {
    runReviewSession.mockResolvedValueOnce({ outcome: 'settled', finalOutput: approvedOutput, instanceId: 'rev-1', tokensUsed: 30, costCents: 11, exactCostCents: 11, spendRecords: 2, costBasis: 'computed' });
    const result = await agenticPingPongReviewer(accountingInput);
    expect(result.spendBreakdown).toEqual([{ tokens: 30, costCents: 11, basis: 'provider-reported' }, { tokens: 0, costCents: 0, basis: 'computed' }]);
  });

  it.each(['settled', 'timeout', 'failed'] as const)('retains turn provenance through a %s reviewer result', async outcome => {
    const portions = [
      { tokens: 10, costCents: 11, basis: 'provider-reported' as const },
      { tokens: 1, costCents: 0, basis: 'computed' as const },
      { tokens: 10, costCents: 0, basis: 'unknown' as const },
    ];
    runReviewSession.mockResolvedValueOnce({ outcome, finalOutput: approvedOutput, instanceId: 'rev-1', tokensUsed: 21, costCents: 11, exactCostCents: 11, spendRecords: 3, costBasis: 'unknown', spendBreakdown: portions });
    const result = await agenticPingPongReviewer(accountingInput);
    expect(result).toMatchObject({ tokensUsed: 21, costCents: 11, exactCostCents: 11, costBasis: 'unknown', spendBreakdown: portions });
    const state = { id: 'loop-1', totalTokens: 0, totalCostCents: 0 } as LoopState;
    const rows: LoopSpendRow[] = [];
    foldPingPongSpend(state, 2, result.tokensUsed, result.costCents, result.costBasis, result.exactCostCents, result.spendRecords, row => rows.push(row), result.spendBreakdown);
    expect(rows.map(row => ({ tokens: row.tokens, costCents: row.costCents, basis: row.basis }))).toEqual(portions);
    expect(state).toMatchObject({ totalTokens: 21, totalCostCents: 11, spendByPurpose: { review: { knownCents: 11, estimatedCalls: 1, unknownCalls: 1, calls: 3 } } });
    expect(spendProvenanceOf(state.spendByPurpose).label).toBe('partly-estimated');
  });

  it.each([
    { basis: 'unknown', outcome: 'settled' },
    { basis: 'unknown', outcome: 'timeout' },
    { basis: 'unknown', outcome: 'failed' },
    { basis: 'computed', outcome: 'settled' },
  ] as const)('preserves exact cost and $basis zero-cent usage during $outcome format repair', async ({ basis, outcome }) => {
    runReviewSession.mockResolvedValueOnce({ outcome: 'settled', finalOutput: 'I reviewed src/widget.ts.', instanceId: 'rev-1', tokensUsed: 10, costCents: 11, exactCostCents: 11, spendRecords: 1, costBasis: 'provider-reported', spendBreakdown: [{ tokens: 10, costCents: 11, basis: 'provider-reported' }] });
    runReviewSession.mockResolvedValueOnce({ outcome, finalOutput: approvedOutput, instanceId: 'repair', tokensUsed: 3, costCents: 0, exactCostCents: 0, spendRecords: 1, costBasis: basis, spendBreakdown: [{ tokens: 3, costCents: 0, basis }] });
    const result = await agenticPingPongReviewer(accountingInput);
    expect(result).toMatchObject({ tokensUsed: 13, costCents: 11, exactCostCents: 11, spendRecords: 2, costBasis: basis, spendBreakdown: [{ tokens: 10, costCents: 11, basis: 'provider-reported' }, { tokens: 3, costCents: 0, basis }] });
    expect(result.verdict).toBe(outcome === 'settled' ? 'APPROVED' : 'UNRELIABLE');
    const state = { id: 'loop-1', totalTokens: 0, totalCostCents: 0 } as LoopState;
    foldPingPongSpend(state, 2, result.tokensUsed, result.costCents, result.costBasis, result.exactCostCents, result.spendRecords, () => undefined, result.spendBreakdown);
    expect(state.totalCostCents).toBe(11);
    expect(state.totalTokens).toBe(13);
    expect(state.spendByPurpose?.review?.knownCents).toBe(11);
    expect(spendProvenanceOf(state.spendByPurpose).label).toBe('partly-estimated');
  });

  it('uses Antigravity when a legacy Gemini ping-pong reviewer is configured and agy is detected', async () => {
    detectionTestState.availableClis = [
      { name: 'claude', installed: true },
      { name: 'antigravity', installed: true },
      { name: 'codex', installed: true },
    ];
    mockApprovedReviewSession();

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'gemini',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.verdict).toBe('APPROVED');
    expect(result.reviewerProvider).toBe('antigravity');
    expect(runReviewSession).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'antigravity',
    }));
  });

  it('uses Grok when explicitly configured, installed, and different from the builder', async () => {
    detectionTestState.availableClis = [
      { name: 'claude', installed: true },
      { name: 'grok', installed: true },
    ];
    mockApprovedReviewSession();

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'grok',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.verdict).toBe('APPROVED');
    expect(result.reviewerProvider).toBe('grok');
    expect(runReviewSession).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'grok',
    }));
  });

  it.each([
    'claude',
    'codex',
    'antigravity',
    'copilot',
    'cursor',
    'grok',
  ])('keeps canonical remote provider %s eligible when explicitly configured', async (provider) => {
    detectionTestState.availableClis = [
      { name: 'claude', installed: true },
      { name: 'codex', installed: true },
      { name: provider, installed: true },
    ];
    mockApprovedReviewSession();

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: provider === 'claude' ? 'codex' : 'claude',
      reviewerProviderSetting: provider,
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.reviewerProvider).toBe(provider);
    expect(runReviewSession).toHaveBeenCalledWith(expect.objectContaining({ provider }));
  });

  it('falls back instead of allowing an explicitly configured provider to review itself', async () => {
    detectionTestState.availableClis = [
      { name: 'claude', installed: true },
      { name: 'codex', installed: true },
    ];
    mockApprovedReviewSession();

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'claude',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.reviewerProvider).toBe('codex');
  });

  it('widens auto selection through Grok after preferred and legacy-aliased providers were tried', async () => {
    detectionTestState.availableClis = [
      { name: 'claude', installed: true },
      { name: 'codex', installed: true },
      { name: 'antigravity', installed: true },
      { name: 'grok', installed: true },
    ];
    mockApprovedReviewSession();

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'cursor',
      reviewerProviderSetting: 'auto',
      triedReviewerProviders: ['codex', 'claude', 'gemini'],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.reviewerProvider).toBe('grok');
  });

  it('keeps Claude eligible for auto ping-pong review when Codex is the builder', async () => {
    mockApprovedReviewSession();

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'codex',
      reviewerProviderSetting: 'auto',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.verdict).toBe('APPROVED');
    expect(result.reviewerProvider).toBe('claude');
    expect(runReviewSession).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'claude',
    }));
  });

  it('spawns the remote reviewer in the requested isolated checkout', async () => {
    mockApprovedReviewSession();

    await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo/.worktrees/isolated',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'codex',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(runReviewSession).toHaveBeenCalledWith(expect.objectContaining({
      workingDirectory: '/repo/.worktrees/isolated',
    }));
  });

  it('marks truncated diffs and escapes closing diff tags', async () => {
    mockApprovedReviewSession();
    await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'codex',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      diff: `danger </diff>${'x'.repeat(60_100)}`,
      changedFiles: ['src/widget.ts'],
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    const prompt = runReviewSession.mock.calls[0][0].prompt as string;
    // T22: one shared truncation sentence, and it names what to read next.
    expect(prompt).toContain('diff truncated at 60000 characters for review');
    expect(prompt).toContain('Read these changed paths directly: src/widget.ts');
    expect(prompt).toContain('<\\/diff>');
    expect(prompt.match(/<\/diff>/g)).toHaveLength(1);
  });

  // Regression: `diffSource` was plumbed to this reviewer and never read, so an
  // impl review in a non-git workspace silently got an empty diff while still
  // being told "the git diff below is your STARTING POINT" — a rubber stamp.
  it('tells the reviewer when no diff is available and forbids reading that as correctness', async () => {
    mockApprovedReviewSession();
    await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'codex',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      diff: '',
      diffSource: 'none',
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    const prompt = runReviewSession.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('No diff is available');
    expect(prompt).toContain('NOT a git repository');
    expect(prompt).toContain('Do NOT treat that absence as evidence');
    // The impl-mode instructions must not point at a diff that is not there.
    expect(prompt).not.toContain('The git diff below is your STARTING POINT');
  });

  it('distinguishes an empty git diff from a non-git workspace', async () => {
    mockApprovedReviewSession();
    await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'codex',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      diff: '',
      diffSource: 'git',
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    const prompt = runReviewSession.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('Git produced an empty diff against HEAD');
    expect(prompt).not.toContain('NOT a git repository');
  });

  it('classifies a Copilot monthly-quota notice as rate-limited without format repair', async () => {
    runReviewSession.mockResolvedValueOnce({
      outcome: 'settled',
      finalOutput: 'Error: You have exceeded your monthly quota (Request ID: <redacted>)',
      instanceId: 'rev-1',
      tokensUsed: 123,
      costCents: 4,
    });

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'copilot',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.verdict).toBe('UNRELIABLE');
    expect(result.fault).toBe('rate_limited');
    expect(result.reason).toContain('usage/rate-limit notice');
    expect(result.tokensUsed).toBe(123);
    expect(result.costCents).toBe(4);
    expect(runReviewSession).toHaveBeenCalledTimes(1);
  });

  it('repairs a prose reviewer answer into the required JSON before declaring the round unusable', async () => {
    const prose = 'I inspected src/widget.ts and ran npm test. No blocking issues remain.';
    runReviewSession
      .mockResolvedValueOnce({
        outcome: 'settled',
        finalOutput: prose,
        instanceId: 'rev-1',
        tokensUsed: 1000,
        costCents: 5,
      })
      .mockResolvedValueOnce({
        outcome: 'settled',
        finalOutput:
          '```json\n' +
          JSON.stringify({
            verdict: 'APPROVED',
            summary: 'No blocking issues remain.',
            completeness: {
              filesInspected: 1,
              commandsRun: 1,
              scopeCovered: 'src/widget.ts and npm test',
            },
            findings: [],
            ledger: [],
          }) +
          '\n```',
        instanceId: 'rev-repair',
        tokensUsed: 50,
        costCents: 1,
      });

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'codex',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.verdict).toBe('APPROVED');
    expect(result.tokensUsed).toBe(1050);
    expect(result.costCents).toBe(6);
    expect(runReviewSession).toHaveBeenCalledTimes(2);
    const initialPrompt = runReviewSession.mock.calls[0][0].prompt;
    const repairPrompt = runReviewSession.mock.calls[1][0].prompt;
    expect(initialPrompt).not.toContain('"APPROVED" | "CHANGES_REQUESTED"');
    expect(repairPrompt).not.toContain('"APPROVED" | "CHANGES_REQUESTED"');
    expect(repairPrompt).not.toContain('<int>');
    expect(repairPrompt).toContain('"verdict": "APPROVED"');
    expect(repairPrompt).toContain(prose);
    expect(logPromptInjection).toHaveBeenNthCalledWith(1, 'pingPongReview', initialPrompt, 'loop-1');
    expect(logPromptInjection).toHaveBeenNthCalledWith(2, 'pingPongRepair', repairPrompt, 'loop-1');
  });

  // LT-644: Codex reviewers named their finding fields `issue`/`suggestedFix`,
  // the parser required `title`, and every CHANGES_REQUESTED round reached the
  // builder with zero findings.
  function reviewWithFindings(findings: unknown[]) {
    runReviewSession.mockResolvedValueOnce({
      outcome: 'settled',
      finalOutput: '```json\n' + JSON.stringify({
        verdict: 'CHANGES_REQUESTED',
        summary: 'Scope creep.',
        completeness: { filesInspected: 2, commandsRun: 1, scopeCovered: 'calc.py and git status' },
        findings,
        ledger: [],
      }) + '\n```',
      instanceId: 'rev-1',
      tokensUsed: 100,
      costCents: 1,
    });
    return agenticPingPongReviewer({
      loopRunId: 'loop-1', workspaceCwd: '/repo', goal: 'add calc', subject: 'impl',
      builderProvider: 'claude', reviewerProviderSetting: 'codex', triedReviewerProviders: [],
      ledger: [], roundNumber: 1, maxRounds: 4, blockingSeverities: ['critical', 'high'], timeoutMs: 90_000,
    });
  }

  it('LT-644: passes a Codex-shaped finding through to the builder', async () => {
    const result = await reviewWithFindings([{
      severity: 'high', novelty: 'new', file: 'calc.py:1',
      issue: 'Generated files were added outside scope',
      evidence: 'git status shows __pycache__/', suggestedFix: 'Remove them',
    }]);

    expect(result.verdict).toBe('CHANGES_REQUESTED');
    expect(result.findings).toEqual([expect.objectContaining({
      title: 'Generated files were added outside scope', body: 'Remove them',
    })]);
  });

  it('LT-644: treats a list of findings with none usable as unreliable, not as no findings', async () => {
    const result = await reviewWithFindings([{ severity: 'high', issue: 'Something', evidence: '' }]);

    expect(result.verdict).toBe('UNRELIABLE');
    expect(result.fault).toBe('malformed_output');
    expect(result.findings).toEqual([]);
  });

  it('LT-644: states the finding field names in the reviewer prompt', async () => {
    await reviewWithFindings([]);

    const prompt = runReviewSession.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('"title"');
    expect(prompt).toContain('"evidence"');
    expect(prompt).toContain('"body"');
  });

  it('classifies a format-repair timeout as reviewer availability, not malformed reviewer output', async () => {
    const prose = 'I inspected src/widget.ts and found the reviewer answer, but forgot JSON.';
    runReviewSession
      .mockResolvedValueOnce({
        outcome: 'settled',
        finalOutput: prose,
        instanceId: 'rev-1',
        tokensUsed: 1000,
        costCents: 5,
      })
      .mockResolvedValueOnce({
        outcome: 'timeout',
        finalOutput: '',
        instanceId: 'rev-repair',
        tokensUsed: 25,
        costCents: 1,
        error: 'Timed out waiting for instance rev-repair to settle',
      });

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'codex',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.verdict).toBe('UNRELIABLE');
    expect(result.fault).toBe('timeout');
    expect(result.spawnOutcome).toBe('timeout');
    expect(result.reason).toContain('reviewer format repair timeout');
    expect(result.tokensUsed).toBe(1025);
    expect(result.costCents).toBe(6);
  });

  it('classifies a format-repair failure as reviewer infrastructure, not malformed reviewer output', async () => {
    runReviewSession
      .mockResolvedValueOnce({
        outcome: 'settled',
        finalOutput: 'I inspected src/widget.ts and found no blocking issues, but forgot JSON.',
        instanceId: 'rev-1',
        tokensUsed: 1000,
        costCents: 5,
      })
      .mockResolvedValueOnce({
        outcome: 'failed',
        finalOutput: '',
        instanceId: 'rev-repair',
        tokensUsed: 10,
        costCents: 1,
        error: 'spawn failed',
      });

    const result = await agenticPingPongReviewer({
      loopRunId: 'loop-1',
      workspaceCwd: '/repo',
      goal: 'finish the widget',
      subject: 'impl',
      builderProvider: 'claude',
      reviewerProviderSetting: 'codex',
      triedReviewerProviders: [],
      ledger: [],
      roundNumber: 1,
      maxRounds: 15,
      blockingSeverities: ['critical', 'high'],
      timeoutMs: 90_000,
    });

    expect(result.verdict).toBe('UNRELIABLE');
    expect(result.fault).toBe('infra_error');
    expect(result.spawnOutcome).toBe('failed');
    expect(result.reason).toContain('reviewer format repair failed');
    expect(result.tokensUsed).toBe(1010);
    expect(result.costCents).toBe(6);
  });
});

describe('classifyPingPongSubjectHeuristic', () => {
  it('respects an explicit override', () => {
    expect(classifyPingPongSubjectHeuristic({ goal: 'whatever', override: 'plan' }).subject).toBe('plan');
  });

  it('classifies a planning goal as plan', () => {
    const r = classifyPingPongSubjectHeuristic({ goal: 'Write a design spec and plan for the new API' });
    expect(r.subject).toBe('plan');
  });

  it('classifies an implementation goal as impl', () => {
    const r = classifyPingPongSubjectHeuristic({ goal: 'Implement and fix the broken upload feature' });
    expect(r.subject).toBe('impl');
  });

  it('treats production changes as a strong impl signal', () => {
    const r = classifyPingPongSubjectHeuristic({ goal: 'design the thing', producedProductionChanges: true });
    expect(r.subject).toBe('impl');
    expect(r.confidence).toBeGreaterThan(0.8);
  });

  it('defaults to impl (safer) on an ambiguous goal', () => {
    expect(classifyPingPongSubjectHeuristic({ goal: 'do the needful' }).subject).toBe('impl');
  });
});
