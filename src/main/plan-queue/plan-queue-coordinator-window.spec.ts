import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createSqliteWasmDatabase, initSqliteWasm } from '../db/sqlite-wasm-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { HARNESS_RUN_PARENT_ID } from '../../shared/utils/harness-started-run';
import { PlanQueueCoordinator } from './plan-queue-coordinator';
import { NIGHTLY_FILE_START } from './plan-queue-nightly-events';
import { NOTHING_NEW_RESULT } from './plan-queue-nightly-selection';
import * as queueGit from './plan-queue-git';
import type { PlanQueueInstanceRecord } from './plan-queue-host';
import type { PlanQueueRun } from './plan-queue.types';
import { PlanQueueStore } from './plan-queue-store';
import { newPlanQueueItem } from './plan-queue-state';

let root: string;
let db: SqliteDriver;
let store: PlanQueueStore;
let coordinator: PlanQueueCoordinator;
let instances: ReturnType<typeof makeInstances>;
let excludedProviders: string[];
let clock: number;
const DAY = 24 * 60 * 60 * 1000;

function git(args: string[]): string { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); }

function makeInstances() {
  const parent: PlanQueueInstanceRecord = { id: 'parent', status: 'idle', provider: 'claude', outputBuffer: [], workingDirectory: root };
  return Object.assign(new EventEmitter(), {
    getInstance: (id: string) => id === parent.id ? parent : undefined,
    getAllInstances: () => [parent],
    createInstance: vi.fn(async () => ({ id: 'unexpected-session' })),
    sendInput: vi.fn(async () => undefined),
    terminateInstance: vi.fn(async () => undefined),
    restartFreshInstance: vi.fn(async () => undefined),
    adoptOrphanInstance: () => false, interruptInstance: () => false,
  });
}

function write(relative: string, content = '# Plan\n'): string {
  const file = join(root, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

beforeAll(() => initSqliteWasm());
beforeEach(() => {
  PlanQueueCoordinator._resetForTesting();
  root = realpathSync(mkdtempSync(join(tmpdir(), 'queue-start-discovery-')));
  db = createSqliteWasmDatabase(':memory:');
  runLoopMigrations(db);
  store = new PlanQueueStore(db);
  instances = makeInstances();
  excludedProviders = [];
  clock = Date.parse('2026-12-09T21:00:00Z');
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Window Test']);
  git(['config', 'user.email', 'window@example.invalid']);
  git(['config', 'commit.gpgsign', 'false']);
  write('a.txt', 'base\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
  vi.spyOn(queueGit, 'repositoryRoot').mockResolvedValue(root);
  vi.spyOn(queueGit, 'currentBranch').mockResolvedValue('main');
  coordinator = PlanQueueCoordinator.getInstance();
  coordinator.initialize({
    store, instances, skipInstall: true, pumpIntervalMs: null, now: () => clock,
    // Synthetic admission input holds worker dispatch, without loading the host.
    loadAverage: () => [9999, 9999, 9999],
    worktreeCreator: { createWorktree: vi.fn(), cleanupWorktree: vi.fn(), getAllSessions: () => [] },
    selectVerifier: async () => ({ ok: true, choice: { provider: 'codex' } }),
    folderChecklists: () => [],
    routing: {
      readSaved: () => ({ workers: [], verifiers: [] }), readAccountRules: () => ({ never: [], last: [] }),
      poolProfiles: () => [], copilotProfiles: () => [], copilotProfileFor: () => null,
      defaultProvider: () => null, checkerScopeKind: () => 'none', isProviderExcluded: provider => excludedProviders.includes(provider),
      listInstalledProviders: async () => ['claude', 'codex'],
    },
  });
});
afterEach(async () => {
  coordinator.shutdown();
  await coordinator._whenSettledForTesting();
  PlanQueueCoordinator._resetForTesting();
  vi.restoreAllMocks();
  db.close();
  rmSync(root, { recursive: true, force: true });
});


const FILE = (name: string): string => join(root, `docs/plans/${name}_livetest.md`);

function startNightly(glob: string, endsAt = clock + 4.5 * 60 * 60 * 1000) {
  return coordinator.startRun({ parentInstanceId: 'parent', kind: 'livetests', glob, config: { scheduledWindow: { endsAt } } });
}

/** An earlier nightly run, ended, with one job on the file that stopped the way the test says. */
function earlierNightlyJob(file: string, stop: { state: 'parked'; parkReason: 'needs-setup' | 'needs-james' | 'cancelled'; daysAgo: number } | { state: 'verifying'; resultDaysAgo: number; result: string }): void {
  const run: PlanQueueRun = { id: 'earlier', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'livetests', workspaceCwd: root, status: 'cancelled',
    config: { ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, baseBranch: 'main', scheduledWindow: { endsAt: clock - 20 * DAY } }, relaxation: null,
    workerProvider: 'claude', workerModel: null, startedAt: clock - 21 * DAY, endedAt: clock - 20 * DAY };
  store.upsertRun(run);
  const job = newPlanQueueItem('earlier-job', run.id, file, clock - 21 * DAY, 'parkReason' in stop ? { state: 'parked', parkReason: stop.parkReason } : { state: 'landed' });
  store.upsertItem(job);
  // Saving the job wrote a state-change row stamped with the real clock; the test wants its own times.
  db.exec(`DELETE FROM plan_queue_item_events WHERE item_id = '${job.id}'`);
  if ('parkReason' in stop) store.history.recordEvent({ itemId: job.id, runId: run.id, at: clock - stop.daysAgo * DAY, fromState: 'working', toState: 'parked', reason: null, detailHead: null, round: 0, tokens: 0 });
  else store.history.recordEvent({ itemId: job.id, runId: run.id, at: clock - stop.resultDaysAgo * DAY, fromState: 'verifying', toState: 'verifying', reason: 'nightly-file-result', detailHead: stop.result, round: 0, tokens: 0 });
}

describe('a nightly live-check run: which files it takes', () => {
  beforeEach(() => { vi.spyOn(coordinator, 'requestPump').mockImplementation(() => undefined); });

  it('leaves out a file whose open checks all wait for James, claims the others, and names what it left out', async () => {
    const waiting = write('docs/plans/waiting_livetest.md', '# W\n\n- [ ] one\n  > Needs you (2026-12-08): a device\n');
    const open = write('docs/plans/open_livetest.md', '# O\n\n- [ ] one\n');
    const result = await startNightly('docs/plans/*_livetest.md');
    expect(store.listItems(result.run.id).map(item => item.sourceRef)).toEqual([open]);
    expect(result.leftOut).toEqual([{ path: waiting, reason: expect.stringContaining('waits for James') }]);
  });

  it.skipIf(!existsSync(tmpdir().toUpperCase()))('counts, for a run Harness owns, an attempt recorded under another letter case', async () => {
    const file = write('docs/plans/setup_livetest.md', '# S\n\n- [ ] one\n');
    earlierNightlyJob(join(root, 'docs/Plans/SETUP_livetest.md'), { state: 'parked', parkReason: 'needs-setup', daysAgo: 1 });
    const result = await coordinator.startRun({ parentInstanceId: HARNESS_RUN_PARENT_ID, kind: 'livetests', workspaceCwd: root,
      documents: ['docs/plans/setup_livetest.md'], config: { scheduledWindow: { endsAt: clock + DAY / 6 } } });
    expect(store.listItems(result.run.id)).toEqual([]);
    expect(result.leftOut).toEqual([{ path: file, reason: expect.any(String) }]);
  });

  it('keeps every file in a run with no end time', async () => {
    write('docs/plans/waiting_livetest.md', '# W\n\n- [ ] one\n  > Needs you (2026-12-08): a device\n');
    const result = await coordinator.startRun({ parentInstanceId: 'parent', kind: 'livetests', glob: 'docs/plans/*_livetest.md' });
    expect(store.listItems(result.run.id)).toHaveLength(1);
    expect(result).not.toHaveProperty('leftOut');
  });

  it('reads the register in the root checkout: a Failed line whose defect is open leaves the file out, a closed one does not', async () => {
    write('docs/plans/livetest-remediation-register.md', '| ID | Priority | Current status |\n| --- | --- | --- |\n| LT-1 | P2 | **OPEN — reproduced.** |\n| LT-2 | P2 | **FIXED ON MAIN.** |\n');
    write('docs/plans/open-defect_livetest.md', '# A\n\n- [ ] one\n  > Failed (2026-12-09): LT-1\n');
    const fixed = write('docs/plans/fixed-defect_livetest.md', '# B\n\n- [ ] one\n  > Failed (2026-12-09): LT-2\n');
    const result = await startNightly('docs/plans/*-defect_livetest.md');
    expect(store.listItems(result.run.id).map(item => item.sourceRef)).toEqual([fixed]);
    expect(result.leftOut).toHaveLength(1);
  });

  it.each([
    ['set aside for setup three days ago', { state: 'parked', parkReason: 'needs-setup', daysAgo: 3 } as const, true],
    ['set aside for James eight days ago', { state: 'parked', parkReason: 'needs-james', daysAgo: 8 } as const, false],
    ['cut off by the end time last night', { state: 'parked', parkReason: 'cancelled', daysAgo: 1 } as const, false],
    ['a job that found nothing new three days ago', { state: 'verifying', result: NOTHING_NEW_RESULT, resultDaysAgo: 3 } as const, true],
    ['a job that found nothing new eight days ago', { state: 'verifying', result: NOTHING_NEW_RESULT, resultDaysAgo: 8 } as const, false],
    ['a job that passed one check three days ago', { state: 'verifying', result: 'passed 1; failed 0; needs you 0', resultDaysAgo: 3 } as const, false],
  ])('for a file whose last nightly job was %s: left out is %s', async (_name, stop, leftOut) => {
    const file = write('docs/plans/earlier_livetest.md', '# E\n\nNo tick boxes here.\n');
    earlierNightlyJob(file, stop);
    const result = await startNightly('docs/plans/earlier_livetest.md');
    expect(store.listItems(result.run.id).map(item => item.sourceRef)).toEqual(leftOut ? [] : [file]);
  });
});

describe('a nightly live-check run: the end time', () => {
  const HOURS = 60 * 60 * 1000;

  it('ends the run at its end time, discards a cut-off job that holds nothing and keeps every other job', async () => {
    write('docs/plans/queued_livetest.md', '# Q\n\n- [ ] one\n');
    vi.spyOn(coordinator, 'requestPump').mockImplementation(() => undefined);
    const endsAt = clock + 4.5 * HOURS;
    const { run } = await startNightly('docs/plans/queued_livetest.md', endsAt);
    const ordinary = await coordinator.startRun({ parentInstanceId: 'parent', kind: 'livetests', glob: 'docs/plans/none_livetest.md' });

    git(['checkout', '-q', '-b', 'queue/change']);
    write('change.txt', 'a change\n');
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'a change']);
    git(['checkout', '-q', 'main']);
    const jobs = {
      empty: newPlanQueueItem('empty', run.id, FILE('empty'), 2, { state: 'working' }),
      change: newPlanQueueItem('change', run.id, FILE('change'), 3, { state: 'working', branchName: 'queue/change' }),
      setup: newPlanQueueItem('setup', run.id, FILE('setup'), 4, { state: 'parked', parkReason: 'needs-setup' }),
    };
    for (const job of Object.values(jobs)) store.upsertItem(job);

    // Before the end time: nothing happens.
    clock = endsAt - 1;
    vi.mocked(coordinator.requestPump).mockRestore();
    coordinator.requestPump();
    await coordinator._whenSettledForTesting();
    expect(store.getRun(run.id)?.status).toBe('running');

    clock = endsAt;
    coordinator.requestPump();
    await coordinator._whenSettledForTesting();

    expect(store.getRun(run.id)?.status).toBe('cancelled');
    expect(store.getItem('empty')).toMatchObject({ state: 'parked', parkReason: 'cancelled', discardedBy: 'the end time' });
    expect(store.getItem('empty')?.discardedAt).toBeGreaterThan(0);
    expect(store.getItem('change')).toMatchObject({ state: 'parked', parkReason: 'cancelled', branchName: 'queue/change' });
    expect(store.getItem('change')?.discardedAt ?? null).toBeNull();
    expect(git(['rev-parse', '--verify', 'queue/change'])).toBeTruthy();
    expect(store.getItem('setup')).toMatchObject({ state: 'parked', parkReason: 'needs-setup' });
    expect(store.getItem('setup')?.discardedAt ?? null).toBeNull();
    // A run with no end time is untouched.
    expect(store.getRun(ordinary.run.id)?.status).not.toBe('cancelled');
  });

  it('keeps every cut-off job Harness follows for James, one not yet started included, without taking it for his stop', async () => {
    write('docs/plans/first_livetest.md', '# Q\n\n- [ ] one\n');
    vi.spyOn(coordinator, 'requestPump').mockImplementation(() => undefined);
    const endsAt = clock + HOURS;
    const { run } = await startNightly('docs/plans/first_livetest.md', endsAt);
    for (const id of ['followed-queued', 'followed-working', 'queued', 'working']) store.upsertItem(newPlanQueueItem(id, run.id, FILE(id), 2, { state: 'parked', parkReason: 'round-limit', ...(id.startsWith('followed') ? {} : { discardedAt: 1 }) }));
    coordinator.setAside.followUp.begin([root], clock);
    for (const id of ['followed-queued', 'followed-working', 'queued', 'working']) store.upsertItem({ ...store.getItem(id)!, state: id.endsWith('queued') ? 'queued' : 'working', parkReason: null, discardedAt: null });
    vi.mocked(coordinator.requestPump).mockRestore();
    clock = endsAt;
    coordinator.requestPump();
    await coordinator._whenSettledForTesting();

    expect(store.getRun(run.id)).toMatchObject({ status: 'cancelled', config: { cancelledByHarness: true } });
    for (const id of ['followed-queued', 'followed-working']) {
      expect(store.getItem(id)).toMatchObject({ state: 'parked', parkReason: 'cancelled' });
      expect(store.getItem(id)?.discardedAt ?? null).toBeNull();
    }
    expect(store.getItem('queued')?.state).toBe('skipped');
    expect(store.getItem('working')?.discardedBy).toBe('the end time');
    const [project] = coordinator.setAside.followUp.list();
    expect(project.ok && project.progress.jobs.map((job) => [job.itemId, job.status, job.actor])).toEqual(expect.arrayContaining([['followed-queued', 'held-up', 'agent'], ['followed-working', 'held-up', 'agent']]));
  });

  it('a job resumed after the end time runs: the reopened run drops its end time instead of being cancelled again', async () => {
    write('docs/plans/cut_livetest.md', '# C\n\n- [ ] one\n');
    vi.spyOn(coordinator, 'requestPump').mockImplementation(() => undefined);
    const endsAt = clock + HOURS;
    const { run } = await startNightly('docs/plans/cut_livetest.md', endsAt);
    git(['checkout', '-q', '-b', 'queue/cut']);
    write('cut.txt', 'a change\n');
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'a change']);
    git(['checkout', '-q', 'main']);
    store.upsertItem(newPlanQueueItem('cut', run.id, FILE('resumed'), 2, { state: 'working', branchName: 'queue/cut' }));
    vi.mocked(coordinator.requestPump).mockRestore();
    clock = endsAt + HOURS;
    coordinator.requestPump();
    await coordinator._whenSettledForTesting();
    expect(store.getRun(run.id)?.status).toBe('cancelled');
    expect(store.getItem('cut')).toMatchObject({ state: 'parked', parkReason: 'cancelled' });

    await coordinator.control({ action: 'resume-item', itemId: 'cut' });
    coordinator.requestPump();
    await coordinator._whenSettledForTesting();

    expect(store.getRun(run.id)?.status).toBe('running');
    expect(store.getRun(run.id)?.config.scheduledWindow).toBeUndefined();
    expect(store.getItem('cut')?.state).not.toBe('parked');
  });

  it('still counts a job from a run resumed after its end time as nightly when choosing files', async () => {
    vi.spyOn(coordinator, 'requestPump').mockImplementation(() => undefined);
    const file = write('docs/plans/earlier_livetest.md', '# E\n\nNo tick boxes here.\n');
    // The run lost its end time when the job was resumed; the job's worker had started while the run still had one.
    const run: PlanQueueRun = { id: 'earlier', parentInstanceId: 'parent', parentHistoryThreadId: null, kind: 'livetests', workspaceCwd: root, status: 'completed',
      config: { ...DEFAULT_PLAN_QUEUE_CONFIG.livetests, baseBranch: 'main' }, relaxation: null,
      workerProvider: 'claude', workerModel: null, startedAt: clock - 4 * DAY, endedAt: clock - 3 * DAY };
    store.upsertRun(run);
    store.upsertItem(newPlanQueueItem('earlier-job', run.id, file, clock - 4 * DAY, { state: 'parked', parkReason: 'needs-setup' }));
    db.exec(`DELETE FROM plan_queue_item_events WHERE item_id = 'earlier-job'`);
    store.history.recordEvent({ itemId: 'earlier-job', runId: run.id, at: clock - 4 * DAY, fromState: 'working', toState: 'working', reason: NIGHTLY_FILE_START, detailHead: '{}', round: 0, tokens: 0 });
    store.history.recordEvent({ itemId: 'earlier-job', runId: run.id, at: clock - 3 * DAY, fromState: 'working', toState: 'parked', reason: null, detailHead: null, round: 0, tokens: 0 });

    const result = await startNightly('docs/plans/earlier_livetest.md');

    expect(store.listItems(result.run.id)).toEqual([]);
    expect(result.leftOut).toHaveLength(1);
  });
});
