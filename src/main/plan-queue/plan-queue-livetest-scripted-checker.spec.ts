import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const liveTest = vi.hoisted(() => ({ on: true }));
vi.mock('../app/live-test-context', () => ({ isHarnessLiveTest: () => liveTest.on, harnessLiveTestDataPath: () => null }));
vi.mock('../logging/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }));

import { _resetScriptedCheckerFoldersForTesting, releaseScriptedCheckerFolder, scriptedCheckerReportFor } from '../cli/adapters/live-test-scripted-checker';
import { _resetLiveTestQuestionFoldersForTesting, isLiveTestQuestionFolder, MAX_LIVE_TEST_QUESTION_SESSIONS, claimLiveTestQuestionFolder } from '../cli/adapters/live-test-question-fixtures';
import { ScriptedCheckerVerdictSchema, startScriptedChecker, type ScriptedCheckerDeps, type ScriptedCheckerSource } from './plan-queue-livetest-scripted-checker';

let root: string;
let folder: string;
let created: Array<Record<string, unknown>>;
let reported: Array<{ caller: string; args: Record<string, unknown> }>;

const verdict = ScriptedCheckerVerdictSchema.parse({
  verdict: 'PASS',
  findings: [{ severity: 'low', summary: 'A small suggestion.', confidence: 60 }],
});
const source = (): ScriptedCheckerSource => ({ verdict, folder });
const deps = (overrides: { reportVerdict?: ScriptedCheckerDeps['reportVerdict'] } = {}): ScriptedCheckerDeps => ({
  instances: {
    createInstance: vi.fn(async (config: Record<string, unknown>) => { created.push(config); return { id: 'checker-1' }; }),
    getInstance: vi.fn((id: string) => (id === 'checker-1' ? { id, status: 'idle', outputBuffer: [], metadata: { planQueueItemId: 'item-9' } } : undefined)),
  } as never,
  reportVerdict: overrides.reportVerdict ?? ((caller, args) => { reported.push({ caller, args: { ...args } }); return { accepted: true }; }),
});
const config = { displayName: 'Queue verifier', isRenamed: true, parentId: 'parent', initialPrompt: 'long prompt', provider: 'claude', modelOverride: 'big', reasoningEffort: 'high',
  copilotAccountProfileId: 'acct', allowedAccountProfileIds: ['a'], workingDirectory: '/somewhere/else', yoloMode: true,
  metadata: { planQueueRole: 'verifier', planQueueItemId: 'item-9', planQueueRunId: 'run-1' } };

beforeEach(() => {
  liveTest.on = true;
  root = realpathSync(mkdtempSync('/tmp/aio-lt-scripted-checker-spec-'));
  folder = join(root, 'scripted-checker');
  created = [];
  reported = [];
});
afterEach(() => {
  _resetScriptedCheckerFoldersForTesting();
  _resetLiveTestQuestionFoldersForTesting();
  rmSync(root, { recursive: true, force: true });
});

describe('the scripted verdict a fixture may supply', () => {
  it('is the verdict tool\'s own shape without the item, and fills in what a checker may leave out', () => {
    expect(verdict).toMatchObject({ verdict: 'PASS', not_checked: [], document_complete: true, gates_run: [], need_james: [] });
    expect(ScriptedCheckerVerdictSchema.safeParse({ verdict: 'FAIL', findings: [{ severity: 'high', summary: 'x', confidence: 90 }], not_checked: ['the UI'] }).success).toBe(true);
  });
  it('refuses a named item, a made-up verdict, an unknown field and a malformed finding', () => {
    expect(ScriptedCheckerVerdictSchema.safeParse({ ...verdict, item_id: 'item-1' }).success).toBe(false);
    expect(ScriptedCheckerVerdictSchema.safeParse({ ...verdict, verdict: 'MAYBE' }).success).toBe(false);
    expect(ScriptedCheckerVerdictSchema.safeParse({ ...verdict, extra: 1 }).success).toBe(false);
    expect(ScriptedCheckerVerdictSchema.safeParse({ ...verdict, findings: [{ severity: 'low' }] }).success).toBe(false);
  });
});

describe('starting a scripted checker', () => {
  it('makes a stand-in session in its own folder: no provider, model, account or YOLO of the real checker, but its identity and marks', async () => {
    await expect(startScriptedChecker(deps(), source(), config as never)).resolves.toEqual({ id: 'checker-1' });
    expect(created).toEqual([{
      displayName: 'Queue verifier', isRenamed: true, parentId: 'parent', initialPrompt: 'long prompt',
      metadata: { planQueueRole: 'verifier', planQueueItemId: 'item-9', planQueueRunId: 'run-1', planQueueScriptedChecker: true, spendPurpose: 'plan-queue' },
      workingDirectory: folder, provider: 'opencode', yoloMode: false,
    }]);
    expect(isLiveTestQuestionFolder(folder)).toBe(true);
  });

  it('reports the supplied verdict through the queue\'s verdict tool as the session, naming the item the session was started for', async () => {
    await startScriptedChecker(deps(), source(), config as never);
    const report = scriptedCheckerReportFor(folder)!;
    await expect(report('checker-1')).resolves.toBe('Scripted checker verdict reported: PASS with 1 finding(s).');
    expect(reported).toEqual([{ caller: 'checker-1', args: { ...verdict, item_id: 'item-9' } }]);
  });

  it('does not report for a session that is not a queue checker, or when the queue refuses', async () => {
    await startScriptedChecker(deps({ reportVerdict: () => { throw new Error('Only the verifier currently assigned to this item may report its verdict'); } }), source(), config as never);
    const report = scriptedCheckerReportFor(folder)!;
    await expect(report('someone-else')).rejects.toThrow(/not a queue checker/);
    await expect(report(undefined)).rejects.toThrow(/not a queue checker/);
    await expect(report('checker-1')).rejects.toThrow('Only the verifier currently assigned');
  });

  it('refuses outside a live-test copy and makes nothing', async () => {
    liveTest.on = false;
    await expect(startScriptedChecker(deps(), source(), config as never)).rejects.toThrow(/stand-in session/);
    expect(created).toEqual([]);
    expect(scriptedCheckerReportFor(folder)).toBeNull();
  });

  it('refuses when the stand-in session limit is used up, and makes nothing', async () => {
    for (let n = 0; n < MAX_LIVE_TEST_QUESTION_SESSIONS; n += 1) claimLiveTestQuestionFolder(join(root, `other-${n}`));
    await expect(startScriptedChecker(deps(), source(), config as never)).rejects.toThrow(/at most 8/);
    expect(created).toEqual([]);
  });

  it('is released with the fixture: the folder is no longer a stand-in folder and has no report', async () => {
    await startScriptedChecker(deps(), source(), config as never);
    releaseScriptedCheckerFolder(folder);
    expect(isLiveTestQuestionFolder(folder)).toBe(false);
    expect(scriptedCheckerReportFor(folder)).toBeNull();
  });

  it('gives no report for any folder it did not start one for', async () => {
    await startScriptedChecker(deps(), source(), config as never);
    expect(scriptedCheckerReportFor(join(root, 'repo'))).toBeNull();
    expect(scriptedCheckerReportFor(undefined)).toBeNull();
  });
});
