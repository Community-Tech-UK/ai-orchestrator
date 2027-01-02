/**
 * A disposable Plan Queue run for live tests, in a live-test copy of Harness only.
 *
 * A live test of queue behaviour (a job stopped by a limit, kept parked across a restart, a fresh checker profile) needs a
 * real run: a git repository with a plan in it, a worker and a checker, and a way to take all of it away afterwards. The
 * ordinary start needs a repository chosen by the caller and leaves nothing that says the run was a test. This module
 * makes the repository itself, inside the copy's own profile folder, starts the run through the coordinator's normal
 * start, and records what it made so only that can be removed.
 *
 * Bounds: it refuses outside a verified live-test copy (`live-test-context.ts`); the caller never names a folder, so a
 * run can only be on a repository this module created; at most three fixtures exist at once; and removal accepts only a
 * fixture id this profile recorded, deleting only the folder it derives from that id, never one read from the record.
 * The record lives in the profile folder, so a fixture is still listed, and still removable, after the copy restarts.
 *
 * The `failing-test` workload also makes a test that fails on `main` and checks the job with it through a stand-in test route
 * (`plan-queue-livetest-fixture-route.ts`), so a live test can watch a job's failure being compared with `main`. Its
 * `routeCutOnce` option makes the first comparison with `main` run on another machine than the job's check. The route state
 * is a file in the fixture's own folder; nothing outside that folder is read or changed.
 *
 * `scriptedChecker` replaces the run's checker with a stand-in that reports the supplied verdict (see
 * `plan-queue-livetest-scripted-checker.ts`). The verdict is kept in this fixture's record, which is how the queue finds it:
 * `scriptedCheckerForRun` answers only for the run this record names, on the repository this module made.
 *
 * `maxRounds` sets the run's verification-round limit through the run config every start takes, so a live test can tell a
 * stop made before the limit from one made at it.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { PlanQueueRouteChoiceSchema, PlanQueueRunConfigSchema, type PlanQueueControlPayload, type PlanQueueItemState, type PlanQueueRunStatus } from '@contracts/schemas/plan-queue';
import { HARNESS_OWNER_REFUSED, isHarnessRun } from '../../shared/utils/harness-started-run';
import { harnessLiveTestDataPath } from '../app/live-test-context';
import { releaseScriptedCheckerFolder } from '../cli/adapters/live-test-scripted-checker';
import { getLogger } from '../logging/logger';
import { gitExec } from '../workspace/git/git-exec';
import {
  FAILING_TEST_FILES, FAILING_TEST_PLAN, FIXTURE_GATE_COMMAND, FIXTURE_ROUTE_FILE, fixtureRouteControl, type FixtureRouteControl,
} from './plan-queue-livetest-fixture-route';
import { refuseInconsistentVerdict } from './plan-queue-deferred-checks';
import { ScriptedCheckerVerdictSchema, type ScriptedCheckerSource, type ScriptedCheckerVerdict } from './plan-queue-livetest-scripted-checker';
import type { StartRunInput } from './plan-queue-start.types';

const logger = getLogger('PlanQueueLiveTestFixture');

export const LIVETEST_FIXTURE_LIMIT = 3;
const FIXTURE_FOLDER = 'queue-fixtures';
const REGISTRY_FILE = 'registry.json';
const PLAN_PATHS = { plans: 'docs/plans/queue-fixture_plan.md', livetests: 'docs/plans/queue-fixture_livetest.md' } as const;
const SCRIPTED_CHECKER_FOLDER = 'scripted-checker';
const ID_PATTERN = /^[a-f0-9-]{36}$/;

export const PlanQueueLiveTestFixtureStartSchema = z.object({
  /** An ordinary session in this copy. It becomes the run's parent; the queue refuses one of its own sessions. */
  parentInstanceId: z.string().min(1).max(200),
  /** Named in full: the run never takes the copy's saved routing by accident. A saved list still wins, and the result says so. */
  routing: z.object({
    workers: z.array(PlanQueueRouteChoiceSchema).min(1).max(10),
    verifiers: z.array(PlanQueueRouteChoiceSchema).min(1).max(10),
    stepUp: PlanQueueRouteChoiceSchema.optional(),
  }).strict(),
  /**
   * `small` finishes in a few minutes; `long` keeps a worker busy long enough for a limit or a restart to land mid-job;
   * `failing-test` adds a test that fails on `main` on purpose and checks the job with it, through a stand-in test route.
   */
  workload: z.enum(['small', 'long', 'failing-test']).default('small'),
  /** `livetests` makes a live-check run, the only kind a live-test worker may start hardened children under. */
  kind: z.enum(['plans', 'livetests']).default('plans'),
  /**
   * `failing-test` only. Makes the stand-in route fail for one run: the first comparison with `main` runs on another
   * machine than the job's check, then the route is back. The control lives in this fixture's own folder.
   */
  routeCutOnce: z.boolean().optional(),
  /**
   * Replaces the run's checker with a stand-in that reports this verdict in every round, through the queue's own verdict tool
   * (`verdict`, `findings`, ... exactly as `plan_queue_report_verdict` takes them, without `item_id`). The routing's checker
   * is still used to choose and admit the checker; no model runs.
   */
  scriptedChecker: ScriptedCheckerVerdictSchema.optional(),
  /** The run's verification-round limit, within the bounds every run has; the run kind's own default when left out. */
  maxRounds: PlanQueueRunConfigSchema.shape.maxRounds.optional(),
}).strict().refine(input => !input.routeCutOnce || input.workload === 'failing-test', {
  message: 'routeCutOnce only applies to the failing-test workload',
  path: ['routeCutOnce'],
});
export const PlanQueueLiveTestFixtureRemoveSchema = z.object({ fixtureId: z.string().regex(ID_PATTERN) }).strict();
export type PlanQueueLiveTestFixtureStart = z.infer<typeof PlanQueueLiveTestFixtureStartSchema>;

type FixtureWorkload = PlanQueueLiveTestFixtureStart['workload'];
interface FixtureRecord {
  id: string; runId: string | null; parentInstanceId: string; workload: FixtureWorkload; kind?: 'plans' | 'livetests'; routeCutOnce?: boolean;
  scriptedChecker?: ScriptedCheckerVerdict; createdAt: number;
}

const kindOf = (record: FixtureRecord): 'plans' | 'livetests' => record.kind ?? 'plans';

export interface LiveTestFixtureRun {
  id: string;
  status: PlanQueueRunStatus;
  config: { maxRounds: number };
  items: ReadonlyArray<{ id: string; state: PlanQueueItemState; discardedAt?: number | null }>;
}

/** The coordinator calls the fixture uses; the real coordinator satisfies it as it is. */
export interface LiveTestFixtureCoordinator {
  startRun(input: StartRunInput): Promise<{ run: LiveTestFixtureRun; routingSetAside: readonly string[] }>;
  getRunDto(runId: string): LiveTestFixtureRun | null;
  control(payload: PlanQueueControlPayload): Promise<void>;
}

export interface LiveTestFixtureDeps {
  coordinator: LiveTestFixtureCoordinator;
  /** The verified live-test profile folder, or null outside a live-test copy. */
  dataPath: () => string | null;
  newId: () => string;
  now: () => number;
}

export interface LiveTestFixtureSummary {
  fixtureId: string;
  runId: string | null;
  /** null when the run is no longer in this copy's queue (stale record). */
  runStatus: PlanQueueRunStatus | null;
  /** The round limit the queue holds for the run, not the one asked for; null when the run is no longer in the queue. */
  maxRounds: number | null;
  parentInstanceId: string;
  workload: FixtureWorkload;
  kind: 'plans' | 'livetests';
  /** `failing-test` with `routeCutOnce` only: `armed` until the comparison with main has taken the cut, then `used`. */
  routeCut: 'armed' | 'used' | null;
  /** What the scripted checker reports (never its findings' text); null when this run has a real checker. */
  scriptedChecker: { verdict: 'PASS' | 'FAIL'; findings: number } | null;
  repoExists: boolean;
  repo: string;
  planPath: string;
}

const isStillLive = (item: LiveTestFixtureRun['items'][number]): boolean =>
  !(item.state === 'skipped' || item.state === 'landed' || (item.state === 'parked' && item.discardedAt));

const PLANS: Record<FixtureWorkload, string> = {
  'failing-test': FAILING_TEST_PLAN,
  small: [
    '# Queue fixture plan',
    '',
    '## Status',
    '',
    'Active. A disposable plan made by a live test of Plan Queue; nothing here is real work.',
    '',
    '## Acceptance',
    '',
    '- [ ] Create `fixture-output.txt` in the repository root containing exactly one line: `queue fixture ok`.',
    '',
  ].join('\n'),
  long: [
    '# Queue fixture plan (long)',
    '',
    '## Status',
    '',
    'Active. A disposable plan made by a live test of Plan Queue; nothing here is real work. It is long on purpose, so a limit or a restart can land while the job runs.',
    '',
    '## Acceptance',
    '',
    ...Array.from({ length: 30 }, (_, index) => {
      const number = String(index + 1).padStart(2, '0');
      return `- [ ] Create \`part-${number}.txt\` containing the line \`part ${number}\`, then run \`ls | wc -l\` and note the count before starting the next item. Do them one at a time, in order.`;
    }),
    '',
  ].join('\n'),
};

export class PlanQueueLiveTestFixtures {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: LiveTestFixtureDeps) {}

  /** Start and remove take turns, so two calls never read and write the record at once. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private base(): string {
    const dataPath = this.deps.dataPath();
    if (!dataPath) throw new Error('Test queue runs can only be made in a live-test copy of Harness. This is not one.');
    return join(dataPath, FIXTURE_FOLDER);
  }

  private registryPath(): string { return join(this.base(), REGISTRY_FILE); }
  private folderOf(id: string): string { return join(this.base(), id); }
  private repoOf(id: string): string { return join(this.folderOf(id), 'repo'); }
  private routeFileOf(id: string): string { return join(this.folderOf(id), FIXTURE_ROUTE_FILE); }

  private routeCutOf(record: FixtureRecord): LiveTestFixtureSummary['routeCut'] {
    if (!record.routeCutOnce) return null;
    try {
      return (JSON.parse(readFileSync(this.routeFileOf(record.id), 'utf8')) as FixtureRouteControl).cutBaselineOnce ? 'armed' : 'used';
    } catch {
      // The control is gone with the folder; there is nothing left to arm.
      return null;
    }
  }

  private scriptedFolderOf(id: string): string { return join(this.folderOf(id), SCRIPTED_CHECKER_FOLDER); }

  private readRecords(): FixtureRecord[] { return readFixtureRecords(this.base()); }

  private writeRecords(records: FixtureRecord[]): void {
    mkdirSync(this.base(), { recursive: true, mode: 0o700 });
    const file = this.registryPath();
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ version: 1, fixtures: records })}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  private summarise(record: FixtureRecord): LiveTestFixtureSummary {
    const repo = this.repoOf(record.id);
    const run = record.runId ? this.deps.coordinator.getRunDto(record.runId) : null;
    return {
      fixtureId: record.id, runId: record.runId, parentInstanceId: record.parentInstanceId, workload: record.workload,
      routeCut: this.routeCutOf(record),
      scriptedChecker: record.scriptedChecker ? { verdict: record.scriptedChecker.verdict, findings: record.scriptedChecker.findings.length } : null,
      runStatus: run?.status ?? null, maxRounds: run?.config.maxRounds ?? null,
      kind: kindOf(record), repoExists: existsSync(repo), repo, planPath: join(repo, PLAN_PATHS[kindOf(record)]),
    };
  }

  list(): LiveTestFixtureSummary[] {
    return this.readRecords().map(record => this.summarise(record));
  }

  start(input: PlanQueueLiveTestFixtureStart): Promise<LiveTestFixtureSummary & { routingSetAside: readonly string[] }> {
    return this.serial(async () => {
      this.base();
      if (isHarnessRun(input)) throw new Error(HARNESS_OWNER_REFUSED);
      const existing = this.readRecords();
      if (existing.length >= LIVETEST_FIXTURE_LIMIT) {
        throw new Error(`This copy already has ${existing.length} test queue runs. Remove one first (fixtureId: ${existing.map(r => r.id).join(', ')}).`);
      }
      // A verdict the queue would refuse is refused here, before anything is made, rather than in every round.
      if (input.scriptedChecker) refuseInconsistentVerdict({ findings: input.scriptedChecker.findings, deferredChecks: input.scriptedChecker.deferred_checks, criteriaTotal: input.scriptedChecker.criteria_total });
      const id = this.deps.newId();
      if (!ID_PATTERN.test(id)) throw new Error('A test fixture id must be a UUID.');
      const record: FixtureRecord = { id, runId: null, parentInstanceId: input.parentInstanceId, workload: input.workload, kind: input.kind,
        ...(input.routeCutOnce ? { routeCutOnce: true } : {}), ...(input.scriptedChecker ? { scriptedChecker: input.scriptedChecker } : {}), createdAt: this.deps.now() };
      // Recorded before anything is made, so a crash part-way still leaves a fixture that can be removed.
      this.writeRecords([...existing, record]);
      const repo = this.repoOf(id);
      let started: Awaited<ReturnType<LiveTestFixtureCoordinator['startRun']>>;
      try {
        mkdirSync(repo, { recursive: true, mode: 0o700 });
        await this.makeRepository(repo, input.workload, input.kind);
        if (input.workload === 'failing-test') this.writeRouteControl(id, input.routeCutOnce === true);
        started = await this.deps.coordinator.startRun({
          parentInstanceId: input.parentInstanceId, kind: input.kind, workspaceCwd: repo, glob: PLAN_PATHS[input.kind], routing: input.routing,
          // The repository exists only in this copy's profile, so no job may be sent to another computer.
          config: {
            keepOnThisMac: true,
            ...(input.workload === 'failing-test' ? { verifierGates: [FIXTURE_GATE_COMMAND] } : {}),
            ...(input.maxRounds === undefined ? {} : { maxRounds: input.maxRounds }),
          },
        });
      } catch (error) {
        // The run was refused or never began, so nothing but this folder and its record exists.
        this.discardFolder(id);
        this.writeRecords(existing);
        throw error;
      }
      record.runId = started.run.id;
      this.writeRecords([...existing, record]);
      logger.info('Test queue run made', { fixtureId: id, runId: record.runId, workload: input.workload, kind: input.kind });
      return { ...this.summarise(record), routingSetAside: started.routingSetAside };
    });
  }

  /** Cancels the run, discards its jobs through the queue's own controls, then deletes the repository this module made. */
  remove(fixtureId: string): Promise<{ fixtureId: string; cancelledRun: boolean; discardedJobs: number }> {
    return this.serial(async () => {
      const records = this.readRecords();
      const record = records.find(candidate => candidate.id === fixtureId);
      if (!record) throw new Error(`This copy made no test queue run ${fixtureId}, so it will not remove one.`);
      let cancelledRun = false;
      let discardedJobs = 0;
      const run = record.runId ? this.deps.coordinator.getRunDto(record.runId) : null;
      if (record.runId && run) {
        if (run.status === 'running' || run.status === 'paused') {
          await this.deps.coordinator.control({ action: 'cancel', runId: record.runId });
          cancelledRun = true;
        }
        // A discarded job stays `parked` with a discard time; it is the discard that stops its sessions and clears its folder.
        for (const item of this.deps.coordinator.getRunDto(record.runId)?.items ?? []) {
          if (item.state !== 'parked' || item.discardedAt) continue;
          await this.deps.coordinator.control({ action: 'discard-item', itemId: item.id });
          discardedJobs += 1;
        }
        const left = (this.deps.coordinator.getRunDto(record.runId)?.items ?? []).filter(isStillLive);
        if (left.length > 0) {
          throw new Error(`The test queue run still has ${left.length} job(s) that are not stopped, so its folder was kept. Try again.`);
        }
      }
      releaseScriptedCheckerFolder(this.scriptedFolderOf(fixtureId));
      this.discardFolder(fixtureId);
      this.writeRecords(records.filter(candidate => candidate.id !== fixtureId));
      logger.info('Test queue run removed', { fixtureId, cancelledRun, discardedJobs });
      return { fixtureId, cancelledRun, discardedJobs };
    });
  }

  /** Beside the repository, never in it: a job's folder and the comparison copy of main must both see the same state. */
  private writeRouteControl(id: string, cutBaselineOnce: boolean): void {
    writeFileSync(this.routeFileOf(id), `${JSON.stringify(fixtureRouteControl(cutBaselineOnce))}\n`, { mode: 0o600 });
  }

  private async makeRepository(repo: string, workload: FixtureWorkload, kind: 'plans' | 'livetests'): Promise<void> {
    await gitExec(['init', '--quiet', '--initial-branch=main'], repo);
    const files = workload === 'failing-test'
      ? FAILING_TEST_FILES
      : { 'README.md': '# Queue fixture\n\nA disposable repository made by a live test of Plan Queue.\n' };
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      writeFileSync(join(repo, name), text);
    }
    await gitExec(['add', ...Object.keys(files)], repo);
    await gitExec(['-c', 'user.name=Queue fixture', '-c', 'user.email=queue-fixture@invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Queue fixture'], repo);
    // Left uncommitted, like a real plan: planning documents are never part of the work's commits.
    mkdirSync(join(repo, 'docs', 'plans'), { recursive: true });
    writeFileSync(join(repo, PLAN_PATHS[kind]), PLANS[workload]);
  }

  /** Deletes the folder derived from the id, and only when it is a real folder inside the fixture folder. */
  private discardFolder(id: string): void {
    const folder = this.folderOf(id);
    if (!existsSync(folder)) return;
    const stat = lstatSync(folder);
    const plain = !stat.isSymbolicLink() && stat.isDirectory();
    if (!plain || !realpathSync(folder).startsWith(`${realpathSync(this.base())}${sep}`)) throw new Error(`The test fixture folder ${folder} is not a plain folder inside the fixture folder, so it was left alone.`);
    rmSync(folder, { recursive: true, force: true });
  }
}

function readFixtureRecords(base: string): FixtureRecord[] {
  const file = join(base, REGISTRY_FILE);
  if (!existsSync(file)) return [];
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const records = (parsed as { fixtures?: unknown } | null)?.fixtures;
  if (!Array.isArray(records)) throw new Error('The test fixture record is damaged; it was not changed.');
  return records as FixtureRecord[];
}

/** The queue records the repository's top folder as git reports it, which can differ from the one made here only in spelling. */
function samePlace(left: string, right: string): boolean {
  const canonical = (place: string): string => {
    let real: string;
    try { real = realpathSync(place); } catch { real = resolve(place); }
    return process.platform === 'win32' ? real.toLowerCase() : real;
  };
  return canonical(left) === canonical(right);
}

/**
 * The scripted checker of a run, or null when the run is not a test queue run of this copy that was started with one.
 * Answers only for the run the record names and only when the run is on the repository this module made for that record, so
 * no other run, in a live-test copy or not, can be given a scripted verdict. Null outside a live-test copy.
 */
export function scriptedCheckerForRun(
  run: { id: string; workspaceCwd: string } | null, dataPath: string | null = harnessLiveTestDataPath(),
): ScriptedCheckerSource | null {
  if (!run || !dataPath) return null;
  const base = join(dataPath, FIXTURE_FOLDER);
  const record = readFixtureRecords(base).find(candidate => candidate.runId === run.id && candidate.scriptedChecker);
  if (!record?.scriptedChecker || !ID_PATTERN.test(record.id) || !samePlace(run.workspaceCwd, join(base, record.id, 'repo'))) return null;
  return { verdict: ScriptedCheckerVerdictSchema.parse(record.scriptedChecker), folder: join(base, record.id, SCRIPTED_CHECKER_FOLDER) };
}

let instance: PlanQueueLiveTestFixtures | null = null;

export function getPlanQueueLiveTestFixtures(coordinator: LiveTestFixtureCoordinator): PlanQueueLiveTestFixtures {
  instance ??= new PlanQueueLiveTestFixtures({ coordinator, dataPath: harnessLiveTestDataPath, newId: randomUUID, now: Date.now });
  return instance;
}

export function _resetForTesting(): void { instance = null; }
