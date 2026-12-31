/**
 * A job's turns on another computer, against the worker's real `QueueJobHost` and real git: arrange, report, save.
 * The item rows are an in-memory map; the queue's own `checkpoint` is stood in for by a commit of everything.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { runQueueJobCall } from '../../../worker-agent/queue-jobs/queue-job-dispatch';
import { BRANCH, JOB, commitAll, makeFixture, runGit, type Fixture } from '../../../worker-agent/queue-jobs/queue-job-fixture.test-helpers';
import type { QueueJobComputer } from '../../../shared/types/plan-queue-computers.types';
import type { WorkerNodeCapabilities, WorkerNodeSignIn } from '../../../shared/types/worker-node.types';
import { _setPlanQueueDataDirForTesting } from '../plan-queue-data-dir';
import { newPlanQueueItem } from '../plan-queue-state';
import { continuableWorkerSession } from '../plan-queue-spawn';
import type { PlanQueueItem, PlanQueueRun } from '../plan-queue.types';
import { queueJobAccounts, type QueueJobAccount } from './plan-queue-remote-account';
import { RpcQueueJobLink } from './queue-job-link';
import { RemoteQueueJobs } from './queue-job-remote';
import { RemoteCollectRefused, PlanQueueRemoteTurns, type PlanQueueRemoteDeps } from './plan-queue-remote-turns';
import { PlanQueueRemoteFlow } from './plan-queue-remote-flow';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const PLAN = 'docs/plans/p_plan.md';
const REPORT = (itemId: string, extra: object = {}) => JSON.stringify({ item_id: itemId, summary: 'done', as_built: 'built', checks_run: [{ command: 'npm test', exitCode: 0 }],
  deferred_checks: [], follow_ups: [], ...extra });
let fx: Fixture;
let root: string;
let jobFolder: string;
let connected = true;
let thisMac = true;
let pair: [string, string] | null = null;
let sampleTime = 1;
let computers: QueueJobComputer[];
let rows: Map<string, PlanQueueItem>;
let events: { reason: string | null; detailHead: string | null }[];
let turns: PlanQueueRemoteTurns;
let run: PlanQueueRun;
let ids: number;
let clock: number;
let checkProject: (nodeId: string, repoRoot: string) => Promise<void>;
let accounts: QueueJobAccount[];
let jobAccounts: PlanQueueRemoteDeps['jobAccounts'];
let signIns: WorkerNodeSignIn[] | undefined;

const write = (base: string, rel: string, text: string): void => { mkdirSync(dirname(join(base, rel)), { recursive: true }); writeFileSync(join(base, rel), text); };
/** The queue's checkpoint: a planning file moves to the root checkout and stays out of the commit, then the rest is committed. */
const checkpoint = async (item: PlanQueueItem, label: string): Promise<PlanQueueItem> => {
  const planning = join(jobFolder, 'docs/plans/q_livetest.md');
  if (existsSync(planning)) { writeFileSync(join(root, 'q_livetest.md'), readFileSync(planning, 'utf8')); rmSync(planning); }
  const head = commitAll(jobFolder, label);
  return { ...item, checkpointCommit: head };
};
const current = (): PlanQueueItem => rows.get(JOB)!;

beforeEach(() => {
  connected = true;
  thisMac = true;
  pair = null;
  sampleTime = 1;
  clock = 5000;
  checkProject = vi.fn(async () => undefined);
  accounts = [{ provider: 'claude', profileId: 'legacy' }];
  jobAccounts = () => accounts;
  signIns = [{ provider: 'claude', profileId: 'legacy', state: 'signed-in' }];
  fx = makeFixture();
  root = realpathSync(fx.mac);
  _setPlanQueueDataDirForTesting(join(fx.dir, 'data'));
  jobFolder = join(fx.dir, 'macjob');
  runGit(['worktree', 'add', '-q', '-b', BRANCH, jobFolder], root);
  write(root, PLAN, '# plan\n');
  const start = runGit(['rev-parse', 'HEAD'], jobFolder);
  run = { id: 'run', parentInstanceId: 'owner', parentHistoryThreadId: null, kind: 'plans', status: 'running', workspaceCwd: root,
    config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, baseBranch: 'main' }, relaxation: null, workerProvider: 'claude', workerModel: null, startedAt: 1, endedAt: null };
  rows = new Map([[JOB, newPlanQueueItem(JOB, 'run', join(root, PLAN), 1, { state: 'working', branchName: BRANCH, worktreePath: jobFolder, baseCommit: start,
    checkpointCommit: start, workerInstanceId: 'worker-1' })]]);
  events = [];
  computers = [{ nodeId: 'pc', label: 'the Windows PC', takesJobs: true, paused: false, jobsAtOnce: 2, projects: {} }];
  const jobs = new RemoteQueueJobs(new RpcQueueJobLink({
    getNode: () => ({ name: 'the Windows PC', status: connected ? 'connected' : 'disconnected', capabilities: { queueJobs: 1 } } as never),
    send: (_nodeId, method, params) => runQueueJobCall(fx.host, method, params),
  }));
  computers[0]!.projects[jobs.projectKey(root)] = { ok: true, checkedAt: 1, problem: null, summary: 'fine' };
  ids = 0;
  turns = new PlanQueueRemoteTurns({
    getItem: id => rows.get(id)!, save: item => { rows.set(item.id, item); return item; }, getRun: () => run,
    transition: (item, to, patch) => { const next = { ...item, ...patch, state: to }; rows.set(item.id, next); return next; },
    store: { listActiveRuns: () => [run], listItems: () => [...rows.values()] } as never,
    history: { recordEvent: (event: { reason: string | null; detailHead: string | null }) => { events.push(event); } } as never,
  }, {
    jobs, computers: () => ({ list: () => computers }),
    nodes: { isConnected: () => connected, capabilities: () => ({ queueJobs: 1, maxConcurrentInstances: 5, signIns }) as WorkerNodeCapabilities },
    loadPair: () => pair, processor: () => ({ percent: 40, sustained: false, at: sampleTime, intervalMs: 10_000 }), sessions: () => 0,
    useThisMac: () => thisMac, checkProject: (nodeId, repoRoot) => checkProject(nodeId, repoRoot), jobAccounts: (item, of, jobFolder) => jobAccounts(item, of, jobFolder), newTurnId: () => `turn-${++ids}`, awayLimitMs: 1000, now: () => clock,
  }, async () => undefined);
});
afterEach(() => { _setPlanQueueDataDirForTesting(null); turns.shutdown(); fx.dispose(); });

describe('starting a turn on another computer', () => {
  it('places the job, sends its code and plan, and gives the session the far folders', async () => {
    const placed = await turns.arrange(current(), run);
    expect(placed.remote).toMatchObject({ nodeId: 'pc', label: 'the Windows PC', turnId: 'turn-1' });
    expect(placed.remote!.lastExchangedCommit).toBe(runGit(['rev-parse', 'HEAD'], jobFolder));
    expect(placed.remote!.turnStartCommit).toBe(placed.remote!.lastExchangedCommit);
    const config = turns.spawnConfig(placed, 'claude')!;
    expect(config.forceNodeId).toBe('pc');
    expect(existsSync(config.workingDirectory!)).toBe(true);
    expect(runGit(['rev-parse', 'HEAD'], config.workingDirectory!)).toBe(placed.remote!.turnStartCommit);
    expect(config.additionalDirectories).toBeUndefined();
    const prompt = turns.promptFor(placed, root)!;
    expect(prompt).toMatchObject({ computerLabel: 'the Windows PC', repoRoot: root });
    expect(readFileSync(join(prompt.planningFolder, PLAN), 'utf8')).toBe('# plan\n');
    expect(events.some(event => event.reason === 'job-placement' && event.detailHead!.includes('computer'))).toBe(true);
    expect(turns.jobsOn('pc')).toBe(1);
  });

  it('releases a prepared turn on a pause before creation and allows another approved computer', async () => {
    pair = ['pc', 'mac'];
    rows.set(JOB, { ...current(), state: 'preparing', workerInstanceId: null });
    turns.reservePlace(current(), run);
    const placed = await turns.arrange(current(), run);
    computers.push({ ...computers[0], nodeId: 'mac', label: 'test Mac' });
    computers[0].paused = true;
    expect(() => turns.assertDestination(placed, 'pc')).toThrow();
    turns.waitForComputer({ ...placed, remote: { ...placed.remote!, turnId: 'older' } }, 'Waiting for a computer.');
    expect(turns.jobsOn('pc')).toBe(1);
    turns.waitForComputer(placed, 'Waiting for a computer.');
    expect(turns.jobsOn('pc')).toBe(0);
    expect(current().remote).toMatchObject({ returned: true, turnId: null });
    expect(turns.computerPlacement(current(), run)).toEqual({ kind: 'there' });
  });

  it('releases a refused launch only for its own turn', async () => {
    pair = ['pc', 'mac'];
    rows.set(JOB, { ...current(), state: 'preparing', workerInstanceId: null });
    turns.reservePlace(current(), run);
    const placed = await turns.arrange(current(), run);
    turns.beforeLaunch(placed, { workingDirectory: turns.promptFor(placed, root)!.jobFolder, ...turns.spawnConfig(placed, 'claude'), provider: 'claude' });
    turns.refusedStart({ ...placed, remote: { ...placed.remote!, turnId: 'older' } });
    expect(turns.jobsOn('pc')).toBe(1);
    turns.refusedStart(placed);
    expect(turns.jobsOn('pc')).toBe(0);
    expect(current().remote).toMatchObject({ returned: true, launchPending: false, turnId: null });
  });

  it('waits through a lost launch acknowledgement and reuses the place only after a complete hand-back', async () => {
    pair = ['pc', 'mac'];
    rows.set(JOB, { ...current(), state: 'preparing', workerInstanceId: null });
    turns.reservePlace(current(), run);
    const placed = await turns.arrange(current(), run);
    const paths = turns.promptFor(placed, root)!;
    const config = turns.spawnConfig(placed, 'claude')!;
    turns.beforeLaunch(placed, { workingDirectory: paths.jobFolder, ...config, provider: 'claude' });
    expect(current().remote?.launchPending).toBe(true);
    turns.waitForComputer(placed, 'Waiting for confirmation.');
    expect(turns.jobsOn('pc')).toBe(1);
    expect(current().remote?.turnId).toBe(placed.remote?.turnId);
    sampleTime++;
    expect(turns.computerPlacement(current(), run).kind).toBe('wait');
    write(paths.jobFolder, 'src/pending.txt', 'pending');
    write(paths.jobFolder, 'docs/plans/q_livetest.md', 'keep this plan');
    expect((await turns.release(current(), run)).remote?.launchPending).toBe(true);
    expect(readFileSync(join(paths.jobFolder, 'src/pending.txt'), 'utf8')).toBe('pending');
    turns.noteSession(current(), 'worker-1');
    expect(turns.jobsOn('pc')).toBe(1);
    const saved = await turns.saveRound(current(), run, 'saved round', checkpoint);
    rows.set(JOB, { ...saved.item, state: 'awaiting-slot' });
    expect(turns.jobsOn('pc')).toBe(0);
    expect(readFileSync(join(jobFolder, 'src/pending.txt'), 'utf8')).toBe('pending');
    expect(existsSync(paths.jobFolder)).toBe(true);
    const another = { ...current(), id: 'next', state: 'queued' as const, remote: null };
    expect(turns.computerPlacement(another, run).kind).toBe('wait');
    sampleTime++;
    expect(turns.computerPlacement(another, run).kind).toBe('there');
    expect(runGit(['rev-parse', 'HEAD'], paths.jobFolder)).toBe(placed.remote!.turnStartCommit);
    expect(existsSync(join(paths.jobFolder, 'docs/plans/q_livetest.md'))).toBe(true);
    turns.reservePlace(current(), run);
    const next = await turns.arrange(current(), run);
    expect(next.remote?.turnStartCommit).toBe(saved.item.checkpointCommit);
    expect(existsSync(join(paths.jobFolder, 'docs/plans/q_livetest.md'))).toBe(false);
  });

  it('names the planning and report folders for OpenCode, whose extra folders the tool is told', async () => {
    const placed = await turns.arrange(current(), run);
    const config = turns.spawnConfig(placed, 'opencode')!;
    expect(config.additionalDirectories).toHaveLength(2);
  });

  it('keeps a live-test job, and a run kept on this Mac, here with nothing on the timeline', async () => {
    run = { ...run, kind: 'livetests' };
    expect((await turns.arrange(current(), run)).remote).toBeUndefined();
    run = { ...run, kind: 'plans', config: { ...run.config, keepOnThisMac: true } };
    expect((await turns.arrange(current(), run)).remote).toBeUndefined();
    expect(events).toEqual([]);
  });

  it('keeps a goal’s job on this Mac, without calling it a ticket', async () => {
    run = { ...run, kind: 'goals', config: { ...DEFAULT_PLAN_QUEUE_CONFIG.goals, baseBranch: 'main' } };
    rows.set(JOB, { ...current(), sourceKind: 'goal', sourceRef: 'goal:goal-1#1' });
    expect((await turns.arrange(current(), run)).remote).toBeUndefined();
    expect(events).toEqual([]);
  });

  it('runs a job here and says why on its timeline when no computer can take it', async () => {
    connected = false;
    const placed = await turns.arrange(current(), run);
    expect(placed.remote).toBeUndefined();
    expect(events.at(-1)!.detailHead).toContain('the Windows PC is away');
  });

  it('waits without exposing the error when the Computers settings cannot be read', async () => {
    const broken = new PlanQueueRemoteTurns(
      { getItem: id => rows.get(id)!, save: item => item, getRun: () => run, transition: (item, state, patch) => ({ ...item, ...patch, state }), store: { listActiveRuns: () => [], listItems: () => [] } as never,
        history: { recordEvent: (event: { reason: string | null; detailHead: string | null }) => { events.push(event); } } as never },
      { jobs: {} as never, computers: () => { throw new Error('unreadable'); }, nodes: { isConnected: () => true, capabilities: () => undefined }, useThisMac: () => true,
        checkProject: async () => undefined, jobAccounts: () => [] }, async () => undefined);
    const result = await broken.arrange(current(), run);
    expect(result.remote).toBeUndefined();
    expect(result.state).toBe('queued');
    expect(result.detail).toContain('Waiting for computer settings');
    expect(events.at(-1)!.detailHead).not.toContain('unreadable');
  });

  describe('the accounts the job could run on', () => {
    const claude = (profileId: string | null): QueueJobAccount => ({ provider: 'claude', profileId, pooled: true });

    it('keeps the job here when the computer is signed in only to another account of the same tool', async () => {
      accounts = [claude('work-2')];
      expect((await turns.arrange(current(), run)).remote).toBeUndefined();
      expect(events.at(-1)!.detailHead).toContain("isn't signed in to Claude");
      expect(turns.computerPlacement(current(), run)).toEqual({ kind: 'here' });
    });

    it('sends the job to a computer signed in to that account, whatever other sign-ins it has', async () => {
      accounts = [claude('work-2')];
      signIns = [{ provider: 'claude', profileId: 'legacy', state: 'signed-out' }, { provider: 'claude', profileId: 'work-2', state: 'expiring' }];
      expect((await turns.arrange(current(), run)).remote).toMatchObject({ nodeId: 'pc' });
    });

    it('needs every ranked worker choice signed in there, because which has usage left is settled only at the start', async () => {
      accounts = [claude('legacy'), { provider: 'codex', profileId: 'legacy' }];
      expect((await turns.arrange(current(), run)).remote).toBeUndefined();
      signIns!.push({ provider: 'codex', profileId: 'legacy', state: 'signed-in' });
      const placed = await turns.arrange(current(), run);
      expect(placed.remote).toMatchObject({ nodeId: 'pc' });
      expect(turns.spawnConfig(placed, 'claude')).not.toHaveProperty('accountProfileId');
    });

    it('goes by the tool the job moved to, not the one its run started on', async () => {
      accounts = [{ provider: 'codex', profileId: 'legacy' }];
      expect((await turns.arrange(current(), run)).remote).toBeUndefined();
      expect(events.at(-1)!.detailHead).toContain("isn't signed in to Codex");
      accounts = [claude('legacy'), { provider: 'cursor', profileId: null }];
      await turns.arrange(current(), run);
      expect(events.at(-1)!.detailHead).toContain('only runs Claude and Codex jobs');
    });

    it('keeps the job here when no account can run it, or the computer has not reported its sign-ins', async () => {
      accounts = [claude(null)];
      expect((await turns.arrange(current(), run)).remote).toBeUndefined();
      accounts = [claude('legacy')];
      signIns = undefined;
      expect((await turns.arrange(current(), run)).remote).toBeUndefined();
      expect(events.at(-1)!.detailHead).toContain("hasn't reported its sign-ins yet");
    });

    it('starts the session on the account it checked, and refuses the start when the computer would', async () => {
      accounts = [claude('legacy')];
      const placed = await turns.arrange(current(), run);
      expect(turns.spawnConfig(placed, 'claude')).toMatchObject({ forceNodeId: 'pc', accountProfileId: 'legacy' });
      accounts = [claude('work-2')];
      expect(() => turns.spawnConfig(placed, 'claude')).toThrow("isn't signed in to the Claude account");
      accounts = [{ provider: 'copilot', profileId: null }];
      expect(() => turns.spawnConfig(placed, 'copilot')).toThrow('only runs Claude and Codex jobs');
    });

    it('names no account for a tool with one sign-in, so the next round can reopen the conversation', async () => {
      accounts = [{ provider: 'claude', profileId: 'legacy' }];
      const config = turns.spawnConfig(await turns.arrange(current(), run), 'claude')!;
      expect(config).not.toHaveProperty('accountProfileId');
      const session = { provider: 'claude', model: null, accountProfileId: config.accountProfileId ?? null, providerSessionId: 's', workingDirectory: config.workingDirectory!, recordedAt: 1 };
      expect(continuableWorkerSession({ ...current(), workerSession: session }, { provider: 'claude', workingDirectory: config.workingDirectory! })).toBe(session);
    });

    it('reopens a conversation from before other accounts were added there, on the sign-in it ran on', async () => {
      const placed = await turns.arrange(current(), run);
      const folder = turns.spawnConfig(placed, 'claude')!.workingDirectory!;
      rows.set(JOB, { ...current(), workerSession: { provider: 'claude', model: null, accountProfileId: null, providerSessionId: 's', workingDirectory: folder, recordedAt: 1 } });
      jobAccounts = (item, of, jobFolder) => queueJobAccounts(item, of, { accountRules: () => ({ never: [], last: [] }), peekAccount: () => 'work-2',
        isPoolActive: () => true, isProviderExcluded: () => false }, jobFolder);
      expect(turns.spawnConfig(placed, 'claude')).toMatchObject({ forceNodeId: 'pc', accountProfileId: 'legacy' });
    });

    it('leaves the start to the computer when it cannot say, or while no account can run the job', async () => {
      const placed = await turns.arrange(current(), run);
      signIns = [{ provider: 'claude', profileId: 'legacy', state: 'unknown' }];
      expect(turns.spawnConfig(placed, 'claude')).toMatchObject({ forceNodeId: 'pc' });
      accounts = [claude(null)];
      expect(turns.spawnConfig(placed, 'claude')).not.toHaveProperty('accountProfileId');
    });
  });

  describe('a computer not yet checked for the project', () => {
    const key = (): string => new RemoteQueueJobs().projectKey(root);
    beforeEach(() => { computers[0]!.projects = {}; });

    it('is checked by the queue itself, and takes the jobs placed once it passes', async () => {
      checkProject = vi.fn(async (nodeId: string) => { computers[0]!.projects[key()] = { ok: true, checkedAt: clock, problem: null, summary: `fine on ${nodeId}` }; });
      expect((await turns.arrange(current(), run)).remote).toBeUndefined();
      expect(events.at(-1)!.detailHead).toContain("hasn't been checked for this project yet");
      expect(checkProject).toHaveBeenCalledWith('pc', root);
      await turns.projectChecksSettled();
      expect((await turns.arrange(current(), run)).remote).toMatchObject({ nodeId: 'pc' });
      expect(checkProject).toHaveBeenCalledTimes(1);
    });

    it('is not checked again while its check runs, and is tried again ten minutes after one that could not start', async () => {
      let finish!: () => void;
      checkProject = vi.fn(() => new Promise<void>((_resolve, reject) => { finish = () => reject(new Error('no answer')); }));
      turns.computerPlacement(current(), run);
      turns.computerPlacement(current(), run);
      expect(checkProject).toHaveBeenCalledTimes(1);
      finish();
      await turns.projectChecksSettled();
      clock += 9 * 60_000;
      turns.computerPlacement(current(), run);
      expect(checkProject).toHaveBeenCalledTimes(1);
      clock += 2 * 60_000;
      turns.computerPlacement(current(), run);
      expect(checkProject).toHaveBeenCalledTimes(2);
    });

    it('is checked again an hour after a failed check, not before', () => {
      computers[0]!.projects[key()] = { ok: false, checkedAt: clock, problem: 'npm ci failed', summary: 'failed' };
      clock += 59 * 60_000;
      turns.computerPlacement(current(), run);
      expect(checkProject).not.toHaveBeenCalled();
      clock += 2 * 60_000;
      turns.computerPlacement(current(), run);
      expect(checkProject).toHaveBeenCalledTimes(1);
    });

    it('is left alone when it is paused, away or switched off, and for a live-test run or one kept on this Mac', () => {
      computers[0] = { ...computers[0]!, paused: true };
      turns.computerPlacement(current(), run);
      computers[0] = { ...computers[0]!, paused: false, takesJobs: false };
      turns.computerPlacement(current(), run);
      computers[0] = { ...computers[0]!, takesJobs: true };
      connected = false;
      turns.computerPlacement(current(), run);
      connected = true;
      turns.computerPlacement(current(), { ...run, kind: 'livetests' });
      turns.computerPlacement(current(), { ...run, config: { ...run.config, keepOnThisMac: true } });
      expect(checkProject).not.toHaveBeenCalled();
    });
  });

  it('sends a job that is already there again, with a fresh report file, after a merge of main here', async () => {
    const first = await turns.arrange(current(), run);
    write(root, 'src/b.txt', 'b from main\n');
    runGit(['add', 'src/b.txt'], root); runGit(['commit', '-qm', 'main moves'], root);
    runGit(['merge', '-q', '--no-edit', 'main'], jobFolder);
    rows.set(JOB, first);
    const second = await turns.arrange(first, run);
    expect(second.remote!.turnId).toBe('turn-2');
    expect(second.remote!.lastExchangedCommit).toBe(runGit(['rev-parse', 'HEAD'], jobFolder));
    expect(readFileSync(join(turns.spawnConfig(second, 'claude')!.workingDirectory!, 'src/b.txt'), 'utf8')).toBe('b from main\n');
  });
});

describe('merges and several jobs', () => {
  it('keeps a round with a merge to resolve on this Mac, removes the far copy, and sends the job out again once it is saved', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    const far = turns.promptFor(current(), root)!.jobFolder;
    write(far, 'src/round.txt', 'returned');
    const saved = await turns.saveRound(current(), run, 'first round', checkpoint);
    rows.set(JOB, { ...saved.item, workerInstanceId: null });
    expect(turns.jobsOn('pc')).toBe(0);
    expect(existsSync(far)).toBe(true);
    write(jobFolder, 'src/a.txt', 'job side\n'); runGit(['add', '-A'], jobFolder); runGit(['commit', '-qn', '-m', 'job edit'], jobFolder);
    write(root, 'src/a.txt', 'main side\n'); runGit(['add', '-A'], root); runGit(['commit', '-qn', '-m', 'main edit'], root);
    expect(() => runGit(['merge', '--no-edit', 'main'], jobFolder)).toThrow();
    const kept = await turns.arrange(current(), run);
    expect(kept.remote).toBeNull();
    expect(turns.promptFor(kept, root)).toBeUndefined();
    expect(existsSync(far)).toBe(false);
    expect(events.at(-1)!.detailHead).toContain('merge has to be resolved');
    runGit(['merge', '--abort'], jobFolder);
    rows.set(JOB, kept);
    expect((await turns.arrange(kept, run)).remote).toMatchObject({ nodeId: 'pc' });
  });

  it('preserves the uncollected copy if a local merge is already in conflict', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    turns.noteSession(current(), 'worker-1');
    const far = turns.promptFor(current(), root)!.jobFolder;
    write(far, 'src/unfinished.txt', 'not yet returned');
    write(jobFolder, 'src/a.txt', 'local'); commitAll(jobFolder, 'local change');
    write(root, 'src/a.txt', 'other'); runGit(['commit', '-qm', 'other change', '--', 'src/a.txt'], root);
    expect(() => runGit(['merge', '--no-edit', 'main'], jobFolder)).toThrow();
    expect((await turns.arrange(current(), run)).state).toBe('queued');
    expect(turns.jobsOn('pc')).toBe(1);
    expect(readFileSync(join(far, 'src/unfinished.txt'), 'utf8')).toBe('not yet returned');
  });

  it('does not let two jobs started together take a computer\'s last place', async () => {
    computers[0]!.jobsAtOnce = 1;
    const second = join(fx.dir, 'macjob2');
    runGit(['worktree', 'add', '-q', '-b', 'queue/job-two-def456', second], root);
    const start = runGit(['rev-parse', 'HEAD'], second);
    rows.set('job-two', newPlanQueueItem('job-two', 'run', join(root, PLAN), 2, { state: 'working', branchName: 'queue/job-two-def456', worktreePath: second, baseCommit: start, workerInstanceId: 'worker-2' }));
    const [one, two] = await Promise.all([turns.arrange(current(), run), turns.arrange(rows.get('job-two')!, run)]);
    expect([one.remote, two.remote].filter(Boolean)).toHaveLength(1);
    expect(events.some(event => event.detailHead?.includes('already has 1 job (its limit)'))).toBe(true);
  });

  it('is idle between turns after a save, and remembers the session so it can be stopped there', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    turns.noteSession(current(), 'worker-1', 'session-there');
    expect(current().remote).toMatchObject({ instanceId: 'worker-1', sessionId: 'session-there' });
    write(jobFolder, 'src/here.txt', 'x\n');
    const saved = await turns.saveRound(current(), run, 'round 1 work', checkpoint);
    expect(saved.item.remote!.turnId).toBeNull();
    expect(saved.item.remote!.sessionId).toBeNull();
    expect(saved.item.remote!.lastExchangedCommit).toBe(runGit(['rev-parse', 'HEAD'], jobFolder));
  });

  it('forgets a removal queued when the job last left a computer, once the job is placed there again', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    const far = turns.promptFor(current(), root)!.jobFolder;
    rows.set(JOB, await turns.fallBackHere(current(), 'the Windows PC was away for ten minutes'));
    rows.set(JOB, await turns.arrange(current(), run));
    await turns.retryRemovals();
    expect(existsSync(far)).toBe(true);
    expect(current().remote).toMatchObject({ nodeId: 'pc' });
  });
});

describe('Resume after a pause or park while the computer was away', () => {
  it('takes back what the agent did there once the computer is back, instead of overwriting it when the job is sent out again', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    const far = turns.promptFor(current(), root)!.jobFolder;
    write(far, 'src/made-there.txt', 'agent work on the computer\n');
    const flow = new PlanQueueRemoteFlow({
      host: { getItem: (id: string) => rows.get(id)!, getRun: () => run, save: (item: PlanQueueItem) => { rows.set(item.id, item); return item; }, requestPump: () => undefined,
        worktrees: { checkpoint } } as never,
      turns, lock: (_id, action) => action(), hold: async () => undefined, park: async () => undefined });
    // Paused while the computer was away: the work is kept there, and the turn stays open.
    connected = false;
    const stopped = await flow.copyBackForStop(current(), run);
    expect(stopped.keepThere).toBe(true);
    expect(current().remote!.turnId).toBe('turn-1');
    // Back before Resume: the work comes here first, then the job is sent out with it.
    connected = true;
    const resumed = await flow.arrange(current(), run);
    expect(readFileSync(join(jobFolder, 'src/made-there.txt'), 'utf8')).toBe('agent work on the computer\n');
    expect(resumed!.remote!.turnId).toBe('turn-3');
    expect(readFileSync(join(turns.promptFor(resumed!, root)!.jobFolder, 'src/made-there.txt'), 'utf8')).toBe('agent work on the computer\n');
  });
});

describe('the report', () => {
  const reportFile = (): string => turns.promptFor(current(), root)!.reportFile;

  it('reserves only for its assigned worker and refuses replay without allocating again', async () => {
    mkdirSync(join(root, 'scripts/lib'), { recursive: true });
    cpSync(resolve('scripts/next-lt-id.mjs'), join(root, 'scripts/next-lt-id.mjs'));
    cpSync(resolve('scripts/lib/lt-id-reservation.mjs'), join(root, 'scripts/lib/lt-id-reservation.mjs'));
    write(root, 'docs/plans/livetest-remediation-register.md', '## Remediation Index\n| ID | Status |\n| --- | --- |\n| LT-050 | root-only evidence |\n');
    rows.set(JOB, await turns.arrange(current(), run));
    writeFileSync(reportFile(), JSON.stringify({ item_id: JOB, reserve_defect_ids: 2 }));
    await expect(turns.storeReport(current(), 'other-worker', run)).rejects.toThrow('Only the worker currently assigned');
    expect(existsSync(join(root, '.git/aio-lt-reservations'))).toBe(false);
    const response = await turns.storeReport(current(), 'worker-1', run);
    expect(response.reservationResponse).toContain('LT-051, LT-052');
    expect(response.item.workerReport).toBeUndefined();
    await expect(turns.storeReport(current(), 'worker-1', run)).rejects.toThrow('repeated');
    expect(readdirSync(join(root, '.git/aio-lt-reservations')).sort()).toEqual(['LT-051', 'LT-052']);
    writeFileSync(reportFile(), REPORT(JOB));
    expect((await turns.storeReport(current(), 'worker-1', run)).item.workerReport?.summary).toBe('done');
  });

  it('is read from this turn\'s file and stored as the worker\'s tool report', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    writeFileSync(reportFile(), REPORT(JOB, { deferred_checks: [{ title: 'Live check', steps: 's', expectedResult: 'e', whyDeferred: 'w' }] }));
    const { item: stored } = await turns.storeReport(current(), 'worker-1', run);
    expect(stored.workerReport).toMatchObject({ summary: 'done', asBuilt: 'built', checksRun: [{ command: 'npm test', exitCode: 0 }], deferredChecks: [{ title: 'Live check' }] });
  });

  it('counts a missing file as no report', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    expect((await turns.storeReport(current(), 'worker-1', run)).item.workerReport).toBeUndefined();
  });

  it('counts a malformed file, or one naming another job, as no report and says so in words', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    writeFileSync(reportFile(), '{ not json');
    let { item: stored } = await turns.storeReport(current(), 'worker-1', run);
    expect(stored.workerReport).toBeUndefined();
    expect(stored.detail).toContain('could not be used');
    writeFileSync(reportFile(), REPORT('another-job'));
    ({ item: stored } = await turns.storeReport(current(), 'worker-1', run));
    expect(stored.workerReport).toBeUndefined();
    expect(stored.detail).toContain('names another job');
  });

  it('keeps why a report file was refused for the reminder, and forgets it once a good report arrives', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    writeFileSync(reportFile(), JSON.stringify({ item_id: JOB, summary: 'done', as_built: ['built'], checks_run: [], deferred_checks: [], follow_ups: [] }));
    await turns.storeReport(current(), 'worker-1', run);
    expect(turns.promptFor(current(), root)?.reportProblem).toContain('as_built: Invalid input: expected string, received array');
    writeFileSync(reportFile(), '{ not json');
    await turns.storeReport(current(), 'worker-1', run);
    expect(turns.promptFor(current(), root)?.reportProblem).toBe('it is not valid JSON');
    writeFileSync(reportFile(), REPORT(JOB));
    await turns.storeReport(current(), 'worker-1', run);
    expect(turns.promptFor(current(), root)?.reportProblem).toBeUndefined();
  });

  it('never reads an earlier turn\'s file, and a new turn deletes it', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    const oldFile = reportFile();
    writeFileSync(oldFile, REPORT(JOB));
    rows.set(JOB, { ...current(), workerReport: null });
    rows.set(JOB, await turns.arrange(current(), run));
    expect(reportFile()).not.toBe(oldFile);
    expect((await turns.storeReport(current(), 'worker-1', run)).item.workerReport).toBeFalsy();
    expect(existsSync(oldFile)).toBe(false);
  });

  it('only the job\'s current worker may have its report stored', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    writeFileSync(reportFile(), REPORT(JOB));
    await expect(turns.storeReport(current(), 'someone-else', run)).rejects.toThrow('Only the worker currently assigned');
  });
});

describe('saving a turn', () => {
  async function farTurn(): Promise<{ far: string; planning: string }> {
    rows.set(JOB, await turns.arrange(current(), run));
    const prompt = turns.promptFor(current(), root)!;
    write(prompt.jobFolder, 'src/a.txt', 'edited on the PC\n');
    write(prompt.jobFolder, 'src/new.txt', 'new\n');
    write(prompt.jobFolder, 'docs/plans/q_livetest.md', 'a deferred check\n');
    write(prompt.planningFolder, PLAN, '# plan\nticked on the PC\n');
    return { far: prompt.jobFolder, planning: prompt.planningFolder };
  }

  it('collects the far folder, saves it here with the usual checkpoint, and moves the far folder to the commit', async () => {
    const { far } = await farTurn();
    const saved = await turns.saveRound(current(), run, 'round 1 work', async (item, label) => {
      // The queue's checkpoint moves a planning file out of the folder and commits the rest.
      expect(readFileSync(join(jobFolder, 'src/a.txt'), 'utf8')).toBe('edited on the PC\n');
      expect(readFileSync(join(root, PLAN), 'utf8')).toBe('# plan\nticked on the PC\n');
      return checkpoint(item, label);
    });
    expect(saved.hold).toBeNull();
    const head = runGit(['rev-parse', 'HEAD'], jobFolder);
    expect(saved.item.remote!.lastExchangedCommit).toBe(head);
    expect(runGit(['rev-parse', 'HEAD'], far)).toBe(head);
  });

  it('deletes the files the save left out of the far folder', async () => {
    const { far } = await farTurn();
    await turns.saveRound(current(), run, 'round 1 work', async (item, label) => {
      return checkpoint(item, label);
    });
    expect(existsSync(join(far, 'docs/plans/q_livetest.md'))).toBe(false);
  });

  it('holds the job, naming the computer, when the plan changed here while it was away', async () => {
    await farTurn();
    writeFileSync(join(root, PLAN), '# plan\nJames edited this\n');
    const saved = await turns.saveRound(current(), run, 'round 1 work', checkpoint);
    expect(saved.hold).toBe('the plan changed here while the job was on the Windows PC');
    expect(readFileSync(join(root, PLAN), 'utf8')).toBe('# plan\nJames edited this\n');
  });

  it('refuses a collect, with a plain reason, when this Mac\'s folder moved since the turn started', async () => {
    await farTurn();
    write(jobFolder, 'src/c.txt', 'c\n');
    commitAll(jobFolder, 'someone moved the folder');
    await expect(turns.collect(current(), run)).rejects.toThrow(RemoteCollectRefused);
    await expect(turns.collect(current(), run)).rejects.toThrow('moved while the Windows PC was working');
    expect(readFileSync(join(jobFolder, 'src/a.txt'), 'utf8')).toBe('one\n');
  });

  it('refuses a commit the agent made itself, and a session still running, and keeps its work there', async () => {
    const { far } = await farTurn();
    runGit(['add', '-A'], far); runGit(['commit', '-qn', '-m', 'the agent committed'], far);
    await expect(turns.collect(current(), run)).rejects.toMatchObject({ reason: 'agent-committed', message: expect.stringContaining('kept on the Windows PC') });
    fx.folders.busy = true;
    await expect(turns.collect(current(), run)).rejects.toMatchObject({ reason: 'session-running' });
  });

  it('refuses when nothing was ever sent', async () => {
    rows.set(JOB, { ...current(), remote: { nodeId: 'pc', label: 'the Windows PC', branch: BRANCH, lastExchangedCommit: null, turnStartCommit: null, turnId: null } });
    await expect(turns.collect(current(), run)).rejects.toMatchObject({ reason: 'nothing-sent' });
  });

  it('a job with no computer is simply saved by the usual checkpoint', async () => {
    write(jobFolder, 'src/here.txt', 'made here\n');
    const saved = await turns.saveRound(current(), run, 'round 1 work', checkpoint);
    expect(saved.hold).toBeNull();
    expect(saved.item.remote).toBeUndefined();
    expect(saved.item.checkpointCommit).toBe(runGit(['rev-parse', 'HEAD'], jobFolder));
  });
});

describe('leaving the computer', () => {
  it('removes the far copy and the job\'s computer, and keeps the bare repository for the next job', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    const far = turns.promptFor(current(), root)!.jobFolder;
    const released = await turns.release(current(), run);
    expect(released.remote).toBeNull();
    expect(existsSync(far)).toBe(false);
    expect(existsSync(join(fx.root, 'queue-repos'))).toBe(true);
    expect(turns.jobsOn('pc')).toBe(0);
  });

  it('queues the removal of a computer that is away, and does it when it is back', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    const far = turns.promptFor(current(), root)!.jobFolder;
    connected = false;
    const released = await turns.release(current(), run);
    expect(released.remote).toBeNull();
    expect(existsSync(far)).toBe(true);
    await turns.retryRemovals();
    expect(existsSync(far)).toBe(true);
    connected = true;
    await turns.retryRemovals();
    expect(existsSync(far)).toBe(false);
  });

  it('carries on here from the last checkpoint, with the removal queued, when the computer has gone', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    const here = await turns.fallBackHere(current(), 'the Windows PC was away for ten minutes');
    expect(here.remote).toBeNull();
    expect(here.detail).toContain('Carrying on here from the last saved point');
    expect(turns.promptFor(here, root)).toBeUndefined();
  });

  it('does not let the scheduler start a job that is held for its away computer while that is being checked', async () => {
    // Seen live (11 Dec 2026): the scheduler started the held job every 5 s; each start found the computer away and held it
    // again, which restarted the 15-second away check each time, so the ten minutes never ended.
    rows.set(JOB, await turns.arrange(current(), run));
    connected = false;
    expect(turns.computerPlacement(current(), run)).toEqual({ kind: 'here' });
    turns.markAway(current(), async () => 'again');
    expect(turns.computerPlacement(current(), run)).toEqual({ kind: 'wait', reason: 'the Windows PC went away; waiting for it' });
    // The check is gone (an app restart): one start sets it up again.
    turns.stopWatching(JOB);
    expect(turns.computerPlacement(current(), run)).toEqual({ kind: 'here' });
  });

  it('counts ten minutes away from when it was found away', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    const marked = turns.markAway(current(), async () => 'done');
    expect(marked.remote!.awaySince).toBe(5000);
    expect(turns.awayExpired(marked)).toBe(false);
    expect(turns.awayExpired({ ...marked, remote: { ...marked.remote!, awaySince: 3000 } })).toBe(true);
    turns.stopWatching(JOB);
  });
});

describe('with "Use this Mac when the others are busy or away" off', () => {
  beforeEach(() => { thisMac = false; });
  const waitReason = (item: PlanQueueItem, forRun: PlanQueueRun): string | null => {
    const placement = turns.computerPlacement(item, forRun);
    return placement.kind === 'wait' ? placement.reason : null;
  };

  it('holds a job whose only computer is away, with the reason, instead of running it here', () => {
    connected = false;
    expect(waitReason(current(), run)).toContain('Waiting for a computer: the Windows PC is away. This Mac is switched off for jobs.');
  });

  it('reports where a job goes: there, here when the computer is away, or nowhere yet', async () => {
    expect(turns.computerPlacement(current(), run)).toEqual({ kind: 'there' });
    connected = false;
    expect(turns.computerPlacement(current(), run)).toMatchObject({ kind: 'wait' });
    thisMac = true;
    expect(turns.computerPlacement(current(), run)).toEqual({ kind: 'here' });
    connected = true;
    thisMac = false;
    rows.set(JOB, await turns.arrange(current(), run));
    connected = false;
    expect(turns.computerPlacement(current(), run)).toEqual({ kind: 'here' });
    turns.stopWatching(JOB);
  });

  it('holds nothing when the switch is on, or a computer can take the job, or the job is already on one', async () => {
    connected = false;
    thisMac = true;
    expect(waitReason(current(), run)).toBeNull();
    thisMac = false;
    connected = true;
    expect(waitReason(current(), run)).toBeNull();
    rows.set(JOB, await turns.arrange(current(), run));
    connected = false;
    expect(waitReason(current(), run)).toBeNull();
    turns.stopWatching(JOB);
  });

  it('counts a place the scheduler reserved, so the next job decided in the same pass waits', () => {
    computers[0]!.jobsAtOnce = 1;
    const second = newPlanQueueItem('job-two', 'run', join(root, PLAN), 2, { state: 'queued' });
    rows.set('job-two', second);
    turns.reservePlace(current(), run);
    // The first job is still being prepared, so its place counts against the next.
    rows.set(JOB, { ...current(), state: 'preparing' });
    expect(waitReason(second, run)).toContain('already has 1 job (its limit)');
    // Its own reservation never counts against itself when it is placed.
    expect(waitReason(rows.get(JOB)!, run)).toBeNull();
  });

  it('forgets a reservation once its job is no longer being prepared', () => {
    computers[0]!.jobsAtOnce = 1;
    const second = newPlanQueueItem('job-two', 'run', join(root, PLAN), 2, { state: 'queued' });
    turns.reservePlace(current(), run);
    rows.set(JOB, { ...current(), state: 'queued' });
    expect(waitReason(second, run)).toBeNull();
  });

  it('keeps waiting for a computer that stays away, instead of carrying on here after ten minutes', async () => {
    rows.set(JOB, await turns.arrange(current(), run));
    const away = { ...current(), remote: { ...current().remote!, awaySince: 3000 } };
    expect(turns.awayExpired(away)).toBe(false);
    thisMac = true;
    expect(turns.awayExpired(away)).toBe(true);
    turns.stopWatching(JOB);
  });

  it('puts a job being started back to waiting, with the reason, when its computer goes away after the scheduler chose it', async () => {
    rows.set(JOB, { ...current(), state: 'preparing' });
    connected = false;
    const result = await turns.arrange(current(), run);
    expect(result.state).toBe('queued');
    expect(result.remote).toBeUndefined();
    expect(result.detail).toContain('Waiting for a computer: the Windows PC is away');
    expect(rows.get(JOB)!.state).toBe('queued');
  });

  it('keeps a later turn waiting when the computer becomes unavailable', async () => {
    connected = false;
    const result = await turns.arrange(current(), run);
    expect(result.state).toBe('queued');
    expect(result.remote).toBeUndefined();
    expect(result.workerInstanceId).toBeNull();
    expect(events.at(-1)!.detailHead).toContain('This Mac is switched off for jobs');
  });

  it('says on the timeline that it runs here when no computer is set to take jobs', async () => {
    computers[0]!.takesJobs = false;
    expect((await turns.arrange(current(), run)).remote).toBeUndefined();
    expect(events.at(-1)!.detailHead).toContain('no other computer is set to take Plan Queue jobs');
  });
});
