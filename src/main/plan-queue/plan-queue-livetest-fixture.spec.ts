import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueControlPayload } from '@contracts/schemas/plan-queue';
import { HARNESS_OWNER_REFUSED, HARNESS_RUN_PARENT_ID } from '../../shared/utils/harness-started-run';
import { gitExec } from '../workspace/git/git-exec';
import { ScriptedCheckerVerdictSchema } from './plan-queue-livetest-scripted-checker';

vi.mock('../app/live-test-context', async (importOriginal) => ({ ...await importOriginal<typeof import('../app/live-test-context')>(), isHarnessLiveTest: () => true }));

import { claimScriptedCheckerFolder, scriptedCheckerReportFor, _resetScriptedCheckerFoldersForTesting } from '../cli/adapters/live-test-scripted-checker';
import { _resetLiveTestQuestionFoldersForTesting, isLiveTestQuestionFolder } from '../cli/adapters/live-test-question-fixtures';
import {
  LIVETEST_FIXTURE_LIMIT,
  scriptedCheckerForRun,
  PlanQueueLiveTestFixtureRemoveSchema,
  PlanQueueLiveTestFixtureStartSchema,
  PlanQueueLiveTestFixtures,
  type LiveTestFixtureCoordinator,
  type LiveTestFixtureRun,
} from './plan-queue-livetest-fixture';

const ROUTING = { workers: [{ provider: 'codex' }], verifiers: [{ provider: 'claude' }] };
const start = { parentInstanceId: 'parent-1', routing: ROUTING, workload: 'small' as const, kind: 'plans' as const };

let dataPath: string | null;
let outside: string;
let runs: Map<string, LiveTestFixtureRun>;
let controls: PlanQueueControlPayload[];
let ids: number;
let coordinator: LiveTestFixtureCoordinator & { startRun: ReturnType<typeof vi.fn> };
let afterCancel: LiveTestFixtureRun['items'] | null;

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const make = (): PlanQueueLiveTestFixtures => new PlanQueueLiveTestFixtures({ coordinator, dataPath: () => dataPath, newId: () => uuid(++ids), now: () => 1_000 + ids });

beforeEach(() => {
  dataPath = realpathSync(mkdtempSync('/tmp/aio-lt-fixture-spec-'));
  outside = realpathSync(mkdtempSync('/tmp/aio-lt-fixture-outside-'));
  runs = new Map();
  controls = [];
  ids = 0;
  afterCancel = null;
  coordinator = {
    startRun: vi.fn(async (input: { workspaceCwd?: string; config?: { maxRounds?: number } }) => {
      const run: LiveTestFixtureRun = { id: `run-${runs.size + 1}`, status: 'running', config: { maxRounds: input.config?.maxRounds ?? 3 },
        items: [{ id: `item-${runs.size + 1}`, state: 'queued' }] };
      runs.set(run.id, run);
      expect(input.workspaceCwd).toBeTruthy();
      return { run, routingSetAside: [] as string[] };
    }),
    getRunDto: (runId: string) => runs.get(runId) ?? null,
    control: async (payload: PlanQueueControlPayload) => {
      controls.push(payload);
      if (payload.action === 'cancel') {
        const run = runs.get(payload.runId)!;
        runs.set(run.id, { ...run, status: 'cancelled', items: afterCancel ?? run.items.map(item => ({ ...item, state: 'parked' as const })) });
      } else if (payload.action === 'discard-item') {
        for (const run of runs.values()) {
          runs.set(run.id, { ...run, items: run.items.map(item => (item.id === payload.itemId ? { ...item, discardedAt: 5 } : item)) });
        }
      }
    },
  };
});

afterEach(() => {
  _resetScriptedCheckerFoldersForTesting();
  _resetLiveTestQuestionFoldersForTesting();
  for (const dir of [dataPath, outside]) if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('test queue runs outside a live-test copy', () => {
  it('refuses to start, list or remove', async () => {
    dataPath = null;
    const fixtures = make();
    await expect(fixtures.start(start)).rejects.toThrow(/live-test copy/);
    expect(() => fixtures.list()).toThrow(/live-test copy/);
    await expect(fixtures.remove(uuid(1))).rejects.toThrow(/live-test copy/);
    expect(coordinator.startRun).not.toHaveBeenCalled();
  });
});

describe('starting a test queue run', () => {
  it('needs a real session: the Harness owner id is refused before a record or folder is made', async () => {
    await expect(make().start({ ...start, parentInstanceId: HARNESS_RUN_PARENT_ID })).rejects.toThrow(HARNESS_OWNER_REFUSED);
    expect(coordinator.startRun).not.toHaveBeenCalled();
    expect(existsSync(join(dataPath!, 'queue-fixtures'))).toBe(false);
  });

  it('makes a repository inside the profile with a clean commit and an untracked plan, and starts the run on it', async () => {
    const summary = await make().start(start);
    const repo = join(dataPath!, 'queue-fixtures', uuid(1), 'repo');
    expect(summary).toMatchObject({ fixtureId: uuid(1), runId: 'run-1', runStatus: 'running', repo, repoExists: true, parentInstanceId: 'parent-1' });
    expect(await gitExec(['rev-parse', '--abbrev-ref', 'HEAD'], repo)).toBe('main');
    expect(await gitExec(['status', '--porcelain'], repo)).toBe('?? docs/');
    expect(readFileSync(summary.planPath, 'utf8')).toContain('queue fixture ok');
    expect(coordinator.startRun).toHaveBeenCalledWith({
      parentInstanceId: 'parent-1', kind: 'plans', workspaceCwd: repo, glob: 'docs/plans/queue-fixture_plan.md', routing: ROUTING,
      config: { keepOnThisMac: true },
    });
  });

  it('makes a live-check run when asked: a _livetest document, started as the livetests kind, listed with its kind', async () => {
    const fixtures = make();
    const summary = await fixtures.start({ ...start, kind: 'livetests' });
    expect(summary).toMatchObject({ kind: 'livetests', planPath: join(dataPath!, 'queue-fixtures', uuid(1), 'repo', 'docs/plans/queue-fixture_livetest.md') });
    expect(readFileSync(summary.planPath, 'utf8')).toContain('queue fixture ok');
    expect(coordinator.startRun).toHaveBeenCalledWith(expect.objectContaining({ kind: 'livetests', glob: 'docs/plans/queue-fixture_livetest.md' }));
    expect(fixtures.list()[0]).toMatchObject({ kind: 'livetests' });
  });

  it('defaults to a plans run, and a record saved before kinds existed reads as plans', () => {
    expect(PlanQueueLiveTestFixtureStartSchema.parse({ parentInstanceId: 'p', routing: ROUTING }).kind).toBe('plans');
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ parentInstanceId: 'p', routing: ROUTING, kind: 'tickets' }).success).toBe(false);
    mkdirSync(join(dataPath!, 'queue-fixtures'), { recursive: true });
    writeFileSync(join(dataPath!, 'queue-fixtures', 'registry.json'), JSON.stringify({ version: 1, fixtures: [{ id: uuid(9), runId: null, parentInstanceId: 'p', workload: 'small', createdAt: 1 }] }));
    expect(make().list()[0]).toMatchObject({ kind: 'plans' });
  });

  it('makes a repository whose one test fails on main for the failing-test workload, and checks the job with it', async () => {
    const summary = await make().start({ ...start, workload: 'failing-test' });
    const repo = join(dataPath!, 'queue-fixtures', uuid(1), 'repo');
    expect(summary).toMatchObject({ workload: 'failing-test', routeCut: null, repoExists: true });
    // Everything but the plan is committed on main, so the comparison copy of main holds the failing test too.
    expect(await gitExec(['status', '--porcelain'], repo)).toBe('?? docs/');
    expect((await gitExec(['ls-tree', '-r', '--name-only', 'main'], repo)).split('\n'))
      .toEqual(['README.md', 'package.json', 'scripts/fixture-test-route.js', 'test/fixture.test.js']);
    expect(JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))).toMatchObject({ scripts: { 'test:quiet': 'node scripts/fixture-test-route.js' } });
    expect(readFileSync(summary.planPath, 'utf8')).toContain('Leave it failing');
    expect(JSON.parse(readFileSync(join(repo, '..', 'route.json'), 'utf8'))).toEqual({ machine: 'the Windows PC', fallback: 'the Mac', cutBaselineOnce: false });
    expect(coordinator.startRun).toHaveBeenCalledWith(expect.objectContaining({
      workspaceCwd: repo, config: { keepOnThisMac: true, verifierGates: ['npm run test:quiet'] },
    }));
  });

  it('arms one route cut for the failing-test workload and says so when listing', async () => {
    const summary = await make().start({ ...start, workload: 'failing-test', routeCutOnce: true });
    expect(summary.routeCut).toBe('armed');
    expect(JSON.parse(readFileSync(join(dataPath!, 'queue-fixtures', uuid(1), 'route.json'), 'utf8'))).toMatchObject({ cutBaselineOnce: true });
    writeFileSync(join(dataPath!, 'queue-fixtures', uuid(1), 'route.json'), JSON.stringify({ machine: 'x', fallback: 'y', cutBaselineOnce: false }));
    expect(make().list()).toEqual([expect.objectContaining({ routeCut: 'used' })]);
  });

  it('gives the other workloads no check list and no route control', async () => {
    const summary = await make().start(start);
    expect(summary.routeCut).toBeNull();
    expect(existsSync(join(dataPath!, 'queue-fixtures', uuid(1), 'route.json'))).toBe(false);
    expect(coordinator.startRun.mock.calls[0][0].config).toEqual({ keepOnThisMac: true });
  });

  it('keeps a scripted checker\'s verdict in the record, lists what it reports without its text, and still has it after a restart', async () => {
    const scriptedChecker = ScriptedCheckerVerdictSchema.parse({
      verdict: 'FAIL', findings: [{ severity: 'high', summary: 'Secret-free but specific wording.', confidence: 90 }, { severity: 'low', summary: 'Nit.', confidence: 50 }],
    });
    const summary = await make().start({ ...start, scriptedChecker });
    expect(summary.scriptedChecker).toEqual({ verdict: 'FAIL', findings: 2 });
    expect(JSON.stringify(summary)).not.toContain('specific wording');
    expect(make().list()).toEqual([expect.objectContaining({ scriptedChecker: { verdict: 'FAIL', findings: 2 } })]);
    // The run itself starts as any run does: the routing still names a checker, and no other option changes.
    expect(coordinator.startRun.mock.calls[0][0]).toMatchObject({ routing: ROUTING, config: { keepOnThisMac: true } });
  });

  it('refuses a scripted verdict the queue would refuse, before it makes anything', async () => {
    const scriptedChecker = ScriptedCheckerVerdictSchema.parse({
      verdict: 'FAIL', findings: [{ severity: 'high', kind: 'environment', summary: 'Needs a thing.', confidence: 80 }],
    });
    await expect(make().start({ ...start, scriptedChecker })).rejects.toThrow(/must name the exact missing thing/);
    expect(coordinator.startRun).not.toHaveBeenCalled();
    expect(existsSync(join(dataPath!, 'queue-fixtures', uuid(1)))).toBe(false);
    expect(make().list()).toEqual([]);
  });

  it('gives a run with no scripted checker no scripted summary', async () => {
    expect((await make().start(start)).scriptedChecker).toBeNull();
  });

  it('makes a longer plan for the long workload', async () => {
    const summary = await make().start({ ...start, workload: 'long' });
    expect(readFileSync(summary.planPath, 'utf8')).toContain('part-30.txt');
  });

  it('forwards a round limit to the queue and reports the run\'s limit, still after the app restarts', async () => {
    const summary = await make().start({ ...start, maxRounds: 4 });
    expect(summary.maxRounds).toBe(4);
    expect(coordinator.startRun.mock.calls[0][0].config).toEqual({ keepOnThisMac: true, maxRounds: 4 });
    expect(make().list()).toEqual([expect.objectContaining({ maxRounds: 4 })]);
  });

  it('keeps the run\'s check command when a failing-test run also sets a round limit', async () => {
    await make().start({ ...start, workload: 'failing-test', maxRounds: 2 });
    expect(coordinator.startRun.mock.calls[0][0].config).toEqual({ keepOnThisMac: true, verifierGates: ['npm run test:quiet'], maxRounds: 2 });
  });

  it('leaves the limit to the queue when none is asked for, and reports what the queue holds', async () => {
    const summary = await make().start(start);
    expect(summary.maxRounds).toBe(3);
    expect(coordinator.startRun.mock.calls[0][0].config).not.toHaveProperty('maxRounds');
  });

  it('reports a saved routing list that took the place of the one asked for', async () => {
    coordinator.startRun.mockResolvedValueOnce({ run: { id: 'run-x', status: 'running', config: { maxRounds: 3 }, items: [] }, routingSetAside: ['workers'] });
    expect(await make().start(start)).toMatchObject({ routingSetAside: ['workers'] });
  });

  it('removes its folder and record when the queue refuses the run, and keeps the other fixtures', async () => {
    const fixtures = make();
    await fixtures.start(start);
    coordinator.startRun.mockRejectedValueOnce(new Error('No checker can check this worker'));
    await expect(fixtures.start(start)).rejects.toThrow(/No checker/);
    expect(existsSync(join(dataPath!, 'queue-fixtures', uuid(2)))).toBe(false);
    expect(fixtures.list().map(entry => entry.fixtureId)).toEqual([uuid(1)]);
  });

  it(`allows only ${LIVETEST_FIXTURE_LIMIT} at once, even when starts overlap`, async () => {
    const fixtures = make();
    await fixtures.start(start);
    await fixtures.start(start);
    const settled = await Promise.allSettled([fixtures.start(start), fixtures.start(start)]);
    expect(settled.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(fixtures.list()).toHaveLength(LIVETEST_FIXTURE_LIMIT);
  });

  it('is still listed, and removable, after the app restarts', async () => {
    await make().start(start);
    const restarted = make();
    expect(restarted.list().map(entry => entry.fixtureId)).toEqual([uuid(1)]);
    await restarted.remove(uuid(1));
    expect(restarted.list()).toEqual([]);
  });

  it('refuses a damaged record without changing it', async () => {
    const fixtures = make();
    await fixtures.start(start);
    const file = join(dataPath!, 'queue-fixtures', 'registry.json');
    writeFileSync(file, '{"nope":true}');
    await expect(fixtures.start(start)).rejects.toThrow(/damaged/);
    expect(readFileSync(file, 'utf8')).toBe('{"nope":true}');
  });
});

describe('removing a test queue run', () => {
  it('cancels a running run, discards its parked jobs, then deletes only that fixture', async () => {
    const fixtures = make();
    await fixtures.start(start);
    await fixtures.start(start);
    const result = await fixtures.remove(uuid(1));
    expect(result).toEqual({ fixtureId: uuid(1), cancelledRun: true, discardedJobs: 1 });
    expect(controls).toEqual([{ action: 'cancel', runId: 'run-1' }, { action: 'discard-item', itemId: 'item-1' }]);
    expect(existsSync(join(dataPath!, 'queue-fixtures', uuid(1)))).toBe(false);
    expect(existsSync(join(dataPath!, 'queue-fixtures', uuid(2), 'repo'))).toBe(true);
    expect(fixtures.list().map(entry => entry.fixtureId)).toEqual([uuid(2)]);
  });

  it('does not cancel a finished run again, and does not discard a job twice', async () => {
    const fixtures = make();
    await fixtures.start(start);
    runs.set('run-1', { id: 'run-1', status: 'cancelled', config: { maxRounds: 3 }, items: [{ id: 'item-1', state: 'parked', discardedAt: 3 }] });
    expect(await fixtures.remove(uuid(1))).toEqual({ fixtureId: uuid(1), cancelledRun: false, discardedJobs: 0 });
    expect(controls).toEqual([]);
  });

  it('lets go of a scripted checker\'s stand-in folder with the fixture', async () => {
    const fixtures = make();
    await fixtures.start({ ...start, scriptedChecker: ScriptedCheckerVerdictSchema.parse({ verdict: 'PASS' }) });
    const folder = join(dataPath!, 'queue-fixtures', uuid(1), 'scripted-checker');
    mkdirSync(folder, { recursive: true });
    expect(claimScriptedCheckerFolder(folder, async () => 'x')).toBe(true);
    expect(isLiveTestQuestionFolder(folder)).toBe(true);
    await fixtures.remove(uuid(1));
    expect(isLiveTestQuestionFolder(folder)).toBe(false);
    expect(scriptedCheckerReportFor(folder)).toBeNull();
    expect(existsSync(folder)).toBe(false);
  });

  it('refuses an id this copy never made and touches nothing', async () => {
    const fixtures = make();
    await fixtures.start(start);
    mkdirSync(join(dataPath!, 'queue-fixtures', uuid(9), 'repo'), { recursive: true });
    await expect(fixtures.remove(uuid(9))).rejects.toThrow(/made no test queue run/);
    expect(existsSync(join(dataPath!, 'queue-fixtures', uuid(9), 'repo'))).toBe(true);
    expect(controls).toEqual([]);
  });

  it('clears a stale record whose run and folder are already gone', async () => {
    const fixtures = make();
    await fixtures.start(start);
    runs.clear();
    rmSync(join(dataPath!, 'queue-fixtures', uuid(1)), { recursive: true });
    expect(fixtures.list()).toEqual([expect.objectContaining({ runStatus: null, maxRounds: null, repoExists: false })]);
    await fixtures.remove(uuid(1));
    expect(fixtures.list()).toEqual([]);
    expect(controls).toEqual([]);
  });

  it('keeps the folder and the record when a job is still running after the cancel', async () => {
    const fixtures = make();
    await fixtures.start(start);
    afterCancel = [{ id: 'item-1', state: 'working' }];
    await expect(fixtures.remove(uuid(1))).rejects.toThrow(/not stopped/);
    expect(existsSync(join(dataPath!, 'queue-fixtures', uuid(1), 'repo'))).toBe(true);
    expect(fixtures.list()).toHaveLength(1);
    afterCancel = null;
    runs.set('run-1', { ...runs.get('run-1')!, items: [{ id: 'item-1', state: 'parked' }] });
    await fixtures.remove(uuid(1));
    expect(fixtures.list()).toEqual([]);
  });

  it('will not delete a folder that has been replaced by a link elsewhere', async () => {
    const fixtures = make();
    await fixtures.start(start);
    writeFileSync(join(outside, 'precious.txt'), 'keep');
    const folder = join(dataPath!, 'queue-fixtures', uuid(1));
    rmSync(folder, { recursive: true });
    symlinkSync(outside, folder);
    runs.clear();
    await expect(fixtures.remove(uuid(1))).rejects.toThrow(/left alone/);
    expect(readFileSync(join(outside, 'precious.txt'), 'utf8')).toBe('keep');
    expect(fixtures.list()).toHaveLength(1);
  });
});

describe('which run a scripted checker answers for', () => {
  const verdict = ScriptedCheckerVerdictSchema.parse({ verdict: 'PASS', findings: [{ severity: 'low', summary: 'Suggestion.', confidence: 50 }] });
  const repoOf = (n: number): string => join(dataPath!, 'queue-fixtures', uuid(n), 'repo');

  it('answers for the fixture run on the repository the fixture made, with the verdict and the stand-in folder inside the fixture', async () => {
    await make().start({ ...start, scriptedChecker: verdict });
    expect(scriptedCheckerForRun({ id: 'run-1', workspaceCwd: repoOf(1) }, dataPath)).toEqual({
      verdict, folder: join(dataPath!, 'queue-fixtures', uuid(1), 'scripted-checker'),
    });
  });

  it('answers for nothing outside a live-test copy, whatever the record holds', async () => {
    await make().start({ ...start, scriptedChecker: verdict });
    expect(scriptedCheckerForRun({ id: 'run-1', workspaceCwd: repoOf(1) }, null)).toBeNull();
    expect(scriptedCheckerForRun(null, dataPath)).toBeNull();
  });

  it('answers for no other run: not a run this copy made, not another fixture\'s run, not the same run on another repository', async () => {
    await make().start({ ...start, scriptedChecker: verdict });
    await make().start(start);
    expect(scriptedCheckerForRun({ id: 'real-run', workspaceCwd: repoOf(1) }, dataPath)).toBeNull();
    expect(scriptedCheckerForRun({ id: 'run-1', workspaceCwd: outside }, dataPath)).toBeNull();
    expect(scriptedCheckerForRun({ id: 'run-1', workspaceCwd: repoOf(2) }, dataPath)).toBeNull();
    // A fixture made without a scripted checker has a real one.
    expect(scriptedCheckerForRun({ id: 'run-2', workspaceCwd: repoOf(2) }, dataPath)).toBeNull();
  });

  it('answers for nothing when there are no fixtures, and does not guess when the record is damaged', async () => {
    expect(scriptedCheckerForRun({ id: 'run-1', workspaceCwd: repoOf(1) }, dataPath)).toBeNull();
    mkdirSync(join(dataPath!, 'queue-fixtures'), { recursive: true });
    writeFileSync(join(dataPath!, 'queue-fixtures', 'registry.json'), '{"nope":true}');
    expect(() => scriptedCheckerForRun({ id: 'run-1', workspaceCwd: repoOf(1) }, dataPath)).toThrow(/damaged/);
  });

  it('answers for nothing once the fixture is removed', async () => {
    const fixtures = make();
    await fixtures.start({ ...start, scriptedChecker: verdict });
    await fixtures.remove(uuid(1));
    expect(scriptedCheckerForRun({ id: 'run-1', workspaceCwd: repoOf(1) }, dataPath)).toBeNull();
  });

  it('re-checks a record\'s verdict instead of trusting the file', async () => {
    await make().start({ ...start, scriptedChecker: verdict });
    const file = join(dataPath!, 'queue-fixtures', 'registry.json');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { fixtures: Array<Record<string, unknown>> };
    saved.fixtures[0]!['scriptedChecker'] = { verdict: 'MAYBE' };
    writeFileSync(file, JSON.stringify(saved));
    expect(() => scriptedCheckerForRun({ id: 'run-1', workspaceCwd: repoOf(1) }, dataPath)).toThrow();
  });
});

describe('fixture payloads', () => {
  it('takes a scripted checker only in the verdict tool\'s own shape, with no item, and nothing else', () => {
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, scriptedChecker: { verdict: 'PASS' } }).success).toBe(true);
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, scriptedChecker: { verdict: 'PASS', item_id: 'item-1' } }).success).toBe(false);
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, scriptedChecker: { verdict: 'PASS', provider: 'claude' } }).success).toBe(false);
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, scriptedChecker: { verdict: 'ok' } }).success).toBe(false);
  });

  it('needs workers and checkers named, and refuses a folder, a path or an unknown field', () => {
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse(start).success).toBe(true);
    expect(PlanQueueLiveTestFixtureStartSchema.parse({ ...start, workload: undefined }).workload).toBe('small');
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, routing: { workers: [], verifiers: [{ provider: 'claude' }] } }).success).toBe(false);
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, routing: { workers: [{ provider: 'codex' }], verifiers: [] } }).success).toBe(false);
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, workspaceCwd: '/Users/someone/real-project' }).success).toBe(false);
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, workload: 'huge' }).success).toBe(false);
  });

  it('takes a round limit only as a whole number within the bounds every run has', () => {
    for (const maxRounds of [1, 4, 10]) {
      expect(PlanQueueLiveTestFixtureStartSchema.parse({ ...start, maxRounds }).maxRounds).toBe(maxRounds);
    }
    expect(PlanQueueLiveTestFixtureStartSchema.parse(start)).not.toHaveProperty('maxRounds');
    for (const maxRounds of [0, 11, -1, 2.5, '4', null]) {
      expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, maxRounds }).success).toBe(false);
    }
    // No other way in: not the agent tool's spelling, and not a run config of the caller's own.
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, max_rounds: 4 }).success).toBe(false);
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, config: { maxRounds: 4 } }).success).toBe(false);
  });

  it('takes a route cut only with the failing-test workload', () => {
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, workload: 'failing-test', routeCutOnce: true }).success).toBe(true);
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, workload: 'failing-test', routeCutOnce: false }).success).toBe(true);
    for (const workload of ['small', 'long'] as const) {
      expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, workload, routeCutOnce: true }).success).toBe(false);
    }
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, routeCutOnce: true }).success).toBe(false);
    expect(PlanQueueLiveTestFixtureStartSchema.safeParse({ ...start, workload: 'failing-test', routeCutOnce: 'yes' }).success).toBe(false);
  });

  it('accepts only a fixture id of the form this module makes', () => {
    expect(PlanQueueLiveTestFixtureRemoveSchema.safeParse({ fixtureId: uuid(1) }).success).toBe(true);
    for (const fixtureId of ['../../etc', '/tmp/x', 'run-1', `${uuid(1)}/..`]) {
      expect(PlanQueueLiveTestFixtureRemoveSchema.safeParse({ fixtureId }).success).toBe(false);
    }
  });
});
