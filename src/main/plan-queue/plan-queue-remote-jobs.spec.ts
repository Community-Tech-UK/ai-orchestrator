/**
 * A real Plan Queue coordinator and item flow with a plan job placed on another computer: the computer is the worker's
 * real `QueueJobHost` (real git, real folders) reached through its dispatcher, and the agent is a scripted fake that
 * works in the far folders it is given.
 */
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstanceCreateConfig } from '../../shared/types/instance.types';
import type { QueueJobComputer } from '../../shared/types/plan-queue-computers.types';
import type { WorkerNodeCapabilities } from '../../shared/types/worker-node.types';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations } from '../orchestration/loop-schema';
import { _resetReclaimHoldsForTesting } from '../process/reclaim-holds';
import { runQueueJobCall } from '../../worker-agent/queue-jobs/queue-job-dispatch';
import { makeFixture, type Fixture } from '../../worker-agent/queue-jobs/queue-job-fixture.test-helpers';
import { GitWriteQueue } from '../workspace/git/git-write-queue';
import { WorktreeManager } from '../workspace/git/worktree-manager';
import { InputTurnRegistry } from '../instance/input-turn-registry';
import type { PlanQueueRouting } from '@contracts/schemas/plan-queue';
import type { PlanQueueItem } from './plan-queue.types';
import { PlanQueueCoordinator } from './plan-queue-coordinator';
import { _setPlanQueueDataDirForTesting } from './plan-queue-data-dir';
import type { PlanQueueInstanceRecord } from './plan-queue-host';
import { PlanQueueStore } from './plan-queue-store';
import { _setReportRequiredProvidersForTesting, recordWorkerReport } from './plan-queue-worker-report';
import type { QueueJobAccount } from './remote/plan-queue-remote-account';
import { RpcQueueJobLink } from './remote/queue-job-link';
import { RemoteQueueJobs } from './remote/queue-job-remote';
import { _setConnectionProbeForTesting, CONNECTION_RESEND_DELAY_MS } from './plan-queue-connection-wait';
import { CLAUDE_API_ERROR_REPLY } from '../cli/adapters/claude-api-error-reply';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

vi.mock('./plan-queue-gate-receipts', async original => {
  const actual = await original<typeof import('./plan-queue-gate-receipts')>();
  return { ...actual, PlanQueueGateRunner: class extends actual.PlanQueueGateRunner {
    constructor() { super(async () => ({ exitCode: 0, output: '✓ 1 files · 1 tests passed in 0s', timedOut: false })); }
  } };
});

type Role = 'parent' | 'worker' | 'verifier' | 'triage';
type Script = (instance: FakeInstance, message: string) => void | Promise<void>;
interface FakeInstance extends PlanQueueInstanceRecord { outputBuffer: { type: string; content: string }[]; config: InstanceCreateConfig; role: Role }

let repo: string;
let driver: SqliteDriver;
let store: PlanQueueStore;
let fake: FakeInstances;
let coordinator: PlanQueueCoordinator;
let far: Fixture;
let connected: boolean;
let usePair: boolean;
let pcQuiet: boolean;
/** Whether the other computer's own internet works (its answer to `queue.internet`). */
let farInternet: boolean;
let computers: QueueJobComputer[];
/** The accounts each worker choice would run on, as placement and the session's start see them. */
let accounts: (item: PlanQueueItem) => QueueJobAccount[];
let savedRouting: PlanQueueRouting;
let dataDir: string;
let seq = 0;

const git = (args: string[], cwd = repo): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

class FakeInstances extends EventEmitter {
  readonly live = new Map<string, FakeInstance>();
  readonly created: FakeInstance[] = [];
  readonly inputs: { instanceId: string; message: string }[] = [];
  readonly scripts: Partial<Record<Role, Script>> = {};
  restartFreshInstance = vi.fn(async () => undefined);
  private make(role: Role, config: InstanceCreateConfig, provider: string): FakeInstance {
    seq += 1;
    const instance: FakeInstance = { id: `${role}-${seq}`, status: 'initializing', outputBuffer: [], provider, sessionId: `session-${seq}`, workingDirectory: config.workingDirectory,
      metadata: config.metadata, parentId: config.parentId ?? null, createdAt: seq, config, role };
    this.live.set(instance.id, instance); this.created.push(instance);
    return instance;
  }
  addParent(): FakeInstance { const parent = this.make('parent', { workingDirectory: repo } as InstanceCreateConfig, 'claude'); parent.status = 'idle'; parent.historyThreadId = `thread-${parent.id}`; return parent; }
  async createInstance(config: InstanceCreateConfig): Promise<{ id: string }> {
    const instance = this.make((config.metadata?.['planQueueRole'] as Role | undefined) ?? 'worker', config, config.provider ?? 'claude');
    setImmediate(() => void this.turn(instance, config.initialPrompt ?? ''));
    return { id: instance.id };
  }
  async sendInput(instanceId: string, message: string): Promise<void> {
    const instance = this.live.get(instanceId);
    if (!instance) throw new Error(`no instance ${instanceId}`);
    this.inputs.push({ instanceId, message });
    if (instance.role !== 'parent') setImmediate(() => void this.turn(instance, message));
  }
  async terminateInstance(instanceId: string): Promise<void> {
    const instance = this.live.get(instanceId);
    if (!instance) return;
    this.setStatus(instance, 'terminated'); this.live.delete(instanceId); this.emit('instance:removed', instanceId);
  }
  getInstance(id: string): FakeInstance | undefined { return this.live.get(id); }
  getAllInstances(): FakeInstance[] { return [...this.live.values()]; }
  adoptOrphanInstance(): boolean { return false; }
  interruptInstance(): boolean { return false; }
  setStatus(instance: FakeInstance, status: FakeInstance['status']): void {
    const previousStatus = instance.status; instance.status = status;
    this.emit('instance:event', { eventId: 'e', seq: 0, timestamp: 0, instanceId: instance.id, event: { kind: 'status_changed', previousStatus, status } });
  }
  private async turn(instance: FakeInstance, message: string): Promise<void> {
    if (!this.live.has(instance.id)) return;
    this.setStatus(instance, 'busy');
    await this.scripts[instance.role]?.(instance, message);
    if (!this.live.has(instance.id) || instance.status !== 'busy') return;
    instance.outputBuffer.push({ type: 'assistant', content: `${instance.role} finished` });
    this.emit('provider:normalized-event', { eventId: 'e', seq: 0, timestamp: 0, provider: 'claude', instanceId: instance.id, event: { kind: 'output', messageType: 'assistant', content: `${instance.role} finished` } });
    this.setStatus(instance, 'idle');
  }
}

const write = (file: string, text: string): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const itemIdOf = (instance: FakeInstance): string => instance.config.metadata?.['planQueueItemId'] as string;
const STEM = '2026-01-01-alpha';
const DEFERRED = { title: 'Run it on the real app', steps: 'Start it.', expectedResult: 'It works.', whyDeferred: 'Needs a rebuilt app.' };

function planDoc(): string {
  write(join(repo, `docs/plans/${STEM}_spec_planned.md`), `# Spec\n\n**Plan:** [plan](./${STEM}_plan.md)\n`);
  const plan = join(repo, `docs/plans/${STEM}_plan.md`);
  write(plan, `# Plan\n\n**Spec:** [spec](./${STEM}_spec_planned.md)\n\n- [ ] build it\n`);
  return plan;
}

/** The agent on the other computer: works in the folders its prompt names, and writes its report file. */
function farWorker(options: { deferred?: boolean; report?: boolean } = {}): Script {
  return instance => {
    const prompt = instance.config.initialPrompt ?? '';
    const document = /Your document is `([^`]+)`/.exec(prompt)?.[1];
    const reportFile = /JSON file at `([^`]+)`/.exec(prompt)?.[1];
    write(join(instance.workingDirectory!, 'alpha.feature.txt'), 'built alpha\n');
    if (document) write(document, `${readFileSync(document, 'utf8')}\nAs built: done on the PC.\n`);
    if (options.deferred && document) write(join(dirname(document), `${STEM}_plan_livetest.md`), `# Live checks\n\n## ${DEFERRED.title}\n\nSteps: ${DEFERRED.steps}\n`);
    if (options.report !== false && reportFile) {
      write(reportFile, JSON.stringify({ item_id: itemIdOf(instance), summary: 'Built it on the PC.', as_built: 'Done.', checks_run: [{ command: 'npm run lint', exitCode: 0 }],
        deferred_checks: options.deferred ? [DEFERRED] : [], follow_ups: [] }));
    }
  };
}
const pass: Script = instance => {
  coordinator.reportVerdict(instance.id, { item_id: itemIdOf(instance), verdict: 'PASS', findings: [], gates_run: [], document_complete: true, need_james: [], not_checked: [] });
};
const passDeferring: Script = instance => {
  coordinator.reportVerdict(instance.id, { item_id: itemIdOf(instance), verdict: 'PASS', findings: [], gates_run: [], document_complete: true, need_james: [], not_checked: [],
    deferred_checks: [{ title: DEFERRED.title, whyDeferred: DEFERRED.whyDeferred }], criteria_total: 4 } as Parameters<typeof coordinator.reportVerdict>[1]);
};
const triageReady: Script = instance => {
  const runId = instance.config.metadata?.['planQueueRunId'] as string;
  const documents = instance.config.initialPrompt!.match(/<documents>\n([\s\S]*?)\n<\/documents>/)![1].split('\n');
  coordinator.reportTriage(instance.id, { run_id: runId, records: coordinator.getRunDto(runId)!.items.filter(i => i.state === 'discovered' && documents.includes(i.sourceRef))
    .map(i => ({ documentPath: i.sourceRef, disposition: 'ready' as const })) } as Parameters<typeof coordinator.reportTriage>[1]);
};
const waitForRun = (runId: string): Promise<void> => vi.waitFor(() => {
  const status = coordinator.getRunDto(runId)?.status;
  if (status !== 'completed' && status !== 'cancelled') throw new Error(`run is ${status}`);
}, { timeout: 40_000, interval: 50 });

beforeEach(() => {
  WorktreeManager._resetForTesting(); GitWriteQueue._resetForTesting(); PlanQueueCoordinator._resetForTesting(); _resetReclaimHoldsForTesting();
  // These agents end their turn instead of calling the report tool; the report file is what is under test here.
  _setReportRequiredProvidersForTesting(new Set());
  connected = true;
  usePair = false;
  pcQuiet = false;
  farInternet = true;
  accounts = () => [{ provider: 'claude', profileId: 'legacy' }];
  savedRouting = { workers: [], verifiers: [] };
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'plan-queue-remote-')));
  git(['init', '-q', '-b', 'main']); git(['config', 'user.name', 'Plan Queue Test']); git(['config', 'user.email', 'plan-queue@example.invalid']); git(['config', 'commit.gpgsign', 'false']);
  write(join(repo, '.gitignore'), '.worktrees/\n'); write(join(repo, 'a.txt'), 'base\n');
  git(['add', '-A']); git(['commit', '-q', '-m', 'base']);
  // The far side's own folder maker, so this test process's one WorktreeManager stays the Mac's alone.
  far = makeFixture({ internetReachable: async () => farInternet, createWorktree: async request => {
    const folder = join(request.installedPath, '..', '..', 'queue-worktrees', ...request.branch.split('/'));
    mkdirSync(dirname(folder), { recursive: true });
    git(['worktree', 'add', '-q', '-b', request.branch, folder, request.commit], request.installedPath);
    return folder;
  } });
  dataDir = join(far.dir, 'data');
  _setPlanQueueDataDirForTesting(dataDir);
  driver = new Database(':memory:') as unknown as SqliteDriver;
  driver.exec('PRAGMA foreign_keys = ON');
  runLoopMigrations(driver);
  store = new PlanQueueStore(driver);
  fake = new FakeInstances();
  fake.scripts.triage = triageReady; fake.scripts.worker = farWorker(); fake.scripts.verifier = pass;
  const jobs = new RemoteQueueJobs(new RpcQueueJobLink({
    getNode: () => ({ name: 'the Windows PC', status: connected ? 'connected' : 'disconnected', capabilities: { queueJobs: 1 } } as never),
    send: (_nodeId, method, params) => runQueueJobCall(far.host, method, params),
  }));
  computers = [{ nodeId: 'pc', label: 'the Windows PC', takesJobs: true, paused: false, jobsAtOnce: 2, projects: { [jobs.projectKey(repo)]: { ok: true, checkedAt: 1, problem: null, summary: 'fine' } } }];
  coordinator = PlanQueueCoordinator.getInstance();
  coordinator.initialize({
    store, instances: fake, worktreeCreator: WorktreeManager.getInstance(), skipInstall: true,
    selectVerifier: async () => ({ ok: true, choice: { provider: 'codex' } }),
    routing: { readSaved: () => savedRouting, readAccountRules: () => ({ never: [], last: [] }), copilotProfileFor: () => null, poolProfiles: () => [],
      copilotProfiles: () => [], isProviderExcluded: () => false, defaultProvider: () => null, checkerScopeKind: () => 'none', listInstalledProviders: async () => ['claude', 'codex'],
      routeUsage: async () => ({ usable: true, resumeAt: null }) },
    folderChecklists: () => [], thisRepositoryRootCommit: 'not-a-real-commit', loadAverage: () => [0, 0, 0], personTurns: new InputTurnRegistry(), relaxation: null, pumpIntervalMs: null,
    remote: {
      jobs, computers: () => ({ list: () => computers }),
      loadPair: () => usePair ? ['pc', 'mac'] : null, sessions: () => 0,
      processor: node => ({ at: pcQuiet ? 2 : 1, intervalMs: 10_000, percent: pcQuiet && node === 'pc' ? 60 : 90,
        sustained: !pcQuiet || node !== 'pc' }),
      nodes: { isConnected: () => connected, capabilities: () => ({ queueJobs: 1, maxConcurrentInstances: 5, signIns: [{ provider: 'claude', profileId: 'legacy', state: 'signed-in' }] }) as WorkerNodeCapabilities },
      useThisMac: () => true, checkProject: async () => undefined, jobAccounts: item => accounts(item), removalsFile: join(dataDir, 'removals.json'), awayLimitMs: 200, awayCheckMs: 20,
    },
  });
});
afterEach(() => { _setReportRequiredProvidersForTesting(); _setConnectionProbeForTesting(); coordinator.shutdown(); _setPlanQueueDataDirForTesting(null); far.dispose(); rmSync(repo, { recursive: true, force: true }); });

const start = async (config: object = {}) => (await coordinator.startRun({ parentInstanceId: fake.addParent().id, kind: 'plans', config } as never)).run;
const workers = (): FakeInstance[] => fake.created.filter(i => i.role === 'worker');

describe('a plan job that runs on another computer', { timeout: 60_000 }, () => {
  it('returns coordinator-reserved IDs to the same worker before accepting its subsequent completion report', async () => {
    mkdirSync(join(repo, 'scripts/lib'), { recursive: true });
    cpSync(resolve('scripts/next-lt-id.mjs'), join(repo, 'scripts/next-lt-id.mjs'));
    cpSync(resolve('scripts/lib/lt-id-reservation.mjs'), join(repo, 'scripts/lib/lt-id-reservation.mjs'));
    write(join(repo, 'docs/plans/livetest-remediation-register.md'), '## Remediation Index\n| ID | Status |\n| --- | --- |\n| LT-050 | root-only finding |\n');
    planDoc();
    let requestingWorker: string | undefined;
    fake.scripts.worker = (instance, message) => {
      if (!requestingWorker) {
        requestingWorker = instance.id;
        const reportFile = /JSON file at `([^`]+)`/.exec(instance.config.initialPrompt!)![1];
        write(reportFile, JSON.stringify({ item_id: itemIdOf(instance), reserve_defect_ids: 2 }));
        return;
      }
      expect(instance.id).toBe(requestingWorker);
      expect(message).toContain('LT-051, LT-052');
      expect(fake.created.some(candidate => candidate.role === 'verifier')).toBe(false);
      expect(store.getItem(itemIdOf(instance))!.workerReport ?? null).toBeNull();
      return farWorker()(instance, message);
    };
    const run = await start();
    await waitForRun(run.id);
    expect(workers()).toHaveLength(1);
    expect(store.listItems(run.id)[0]!.state).toBe('landed');
    expect(readdirSync(join(repo, '.git/aio-lt-reservations')).sort()).toEqual(['LT-051', 'LT-052']);
    expect(fake.inputs.filter(input => input.instanceId === requestingWorker)).toHaveLength(1);
  });

  it('parks a malformed reservation request without running a checker or creating a ledger', async () => {
    planDoc();
    fake.scripts.worker = instance => {
      const reportFile = /JSON file at `([^`]+)`/.exec(instance.config.initialPrompt!)![1];
      write(reportFile, JSON.stringify({ item_id: itemIdOf(instance), reserve_defect_ids: 99 }));
    };
    const run = await start();
    await waitForRun(run.id);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'parked', parkReason: 'worker-error' });
    expect(fake.created.some(candidate => candidate.role === 'verifier')).toBe(false);
    expect(existsSync(join(repo, '.git/aio-lt-reservations'))).toBe(false);
  });

  it('works there, comes back, is checked and lands on main here, and the computer is cleaned up', async () => {
    planDoc();
    const build = farWorker();
    let kept: PlanQueueItem['remote'];
    fake.scripts.worker = (instance, message) => { kept = store.getItem(itemIdOf(instance))!.remote; return build(instance, message); };
    const run = await start();
    await waitForRun(run.id);
    // The run is done when the job lands; taking its copy off the computer follows straight after.
    await vi.waitFor(() => expect(store.listItems(run.id)[0]!.remote ?? null).toBeNull(), { timeout: 10_000, interval: 25 });
    const item = store.listItems(run.id)[0]!;
    expect(item).toMatchObject({ state: 'landed' });
    const worker = workers()[0]!;
    expect(worker.config.forceNodeId).toBe('pc');
    // A restart in mid-turn has to be able to stop the session by the id the computer gave it.
    expect(kept).toMatchObject({ instanceId: worker.id, sessionId: worker.sessionId });
    expect(worker.config.metadata?.['planQueueWorkspace']).toBe(repo);
    expect(worker.config.workingDirectory).toContain(far.root);
    expect(worker.config.initialPrompt).toContain('This job runs on the Windows PC');
    expect(worker.config.initialPrompt).not.toContain('ROOT checkout');
    expect(git(['show', 'main:alpha.feature.txt'])).toBe('built alpha');
    expect(existsSync(join(repo, `docs/plans/${STEM}_plan_completed.md`))).toBe(true);
    expect(readFileSync(join(repo, `docs/plans/${STEM}_plan_completed.md`), 'utf8')).toContain('As built: done on the PC.');
    expect(item.workerReport).toMatchObject({ summary: 'Built it on the PC.' });
    expect(existsSync(worker.config.workingDirectory!)).toBe(false);
    expect(git(['status', '--porcelain', '--untracked-files=all', '--', 'docs'])).not.toContain('.from-queue');
  });

  it('lands a plan with a deferred check reported in the file and written down beside the plan', async () => {
    fake.scripts.worker = farWorker({ deferred: true });
    fake.scripts.verifier = passDeferring;
    planDoc();
    const run = await start();
    await waitForRun(run.id);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed', verdict: { verdict: 'PASS', deferredChecks: [{ title: DEFERRED.title }] } });
  });

  it('turns a PASS into a FAIL when the file does not list the deferred check, naming the file, and the next round lands it', async () => {
    let turn = 0;
    fake.scripts.worker = (instance, message) => { turn += 1; return farWorker({ deferred: true, report: turn > 1 })(instance, message); };
    fake.scripts.verifier = passDeferring;
    planDoc();
    const run = await start();
    await waitForRun(run.id);
    expect(store.listItems(run.id)[0]!.state).toBe('landed');
    const fix = [...fake.inputs, ...workers().map(w => ({ instanceId: w.id, message: w.config.initialPrompt ?? '' }))].map(m => m.message).find(m => m.includes('An independent verifier failed your work'))!;
    expect(fix).toContain('does not list');
    expect(fix).toContain('your report file');
    expect(fix).not.toContain('plan_queue_report_ready under deferred_checks');
    expect(fix).toContain('handed over when your turn ends');
  });

  it('keeps a live-test run, and a run kept on this Mac, on this Mac', async () => {
    planDoc();
    const run = await start({ keepOnThisMac: true });
    await waitForRun(run.id);
    expect(workers()[0]!.config.forceNodeId).toBeUndefined();
    expect(workers()[0]!.config.workingDirectory).toContain('.worktrees');
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed' });
  });

  it('runs a job here, with the reason on its timeline, when the computer has not passed the project check', async () => {
    computers[0]!.projects = {};
    planDoc();
    const run = await start();
    await waitForRun(run.id);
    expect(workers()[0]!.config.forceNodeId).toBeUndefined();
    const note = store.history.listRunEvents(run.id, 100).find(event => event.reason === 'job-placement');
    expect(note?.detailHead).toContain("hasn't been checked for this project yet");
    expect(store.listItems(run.id)[0]!.state).toBe('landed');
  });

  it('starts on the account it checked, and carries on here when that account changes before the worker starts', async () => {
    accounts = item => [{ provider: 'claude', profileId: item.remote ? 'work-2' : 'legacy' }];
    planDoc();
    const run = await start();
    await waitForRun(run.id);
    expect(workers()).toHaveLength(1);
    expect(workers()[0]!.config.forceNodeId).toBeUndefined();
    expect(workers()[0]!.config.initialPrompt).not.toContain('This job runs on the Windows PC');
    expect(store.listItems(run.id)[0]!.state).toBe('landed');
    const notes = store.history.listRunEvents(run.id, 100).filter(event => event.reason === 'job-placement').map(event => event.detailHead);
    expect(notes.some(note => note?.includes("it isn't signed in to the Claude account this job would use"))).toBe(true);
  });

  it.each(['checkpoint', 'review'])('places a fix afresh when the 80% option is enabled at %s', async enableAt => {
    planDoc();
    computers[0].takesJobs = false;
    let retainedAtReview: boolean | undefined;
    fake.scripts.worker = (instance, message) => {
      if (instance.config.forceNodeId) {
        pcQuiet = false;
        return farWorker()(instance, message);
      }
      write(join(instance.workingDirectory!, 'alpha.feature.txt'), 'first draft\n');
      computers[0].takesJobs = true;
      computers.push({ ...computers[0], nodeId: 'mac', label: 'test Mac' });
      usePair = enableAt === 'checkpoint';
    };
    fake.scripts.verifier = instance => {
      if (retainedAtReview !== undefined) return pass(instance, '');
      retainedAtReview = fake.live.has(workers()[0].id);
      usePair = true;
      pcQuiet = true;
      coordinator.reportVerdict(instance.id, { item_id: itemIdOf(instance), verdict: 'FAIL', gates_run: [], document_complete: true, need_james: [], not_checked: [],
        findings: [{ severity: 'high', confidence: 100, summary: 'Replace the first draft', evidence: 'alpha.feature.txt:1' }] } as Parameters<typeof coordinator.reportVerdict>[1]);
    };
    const run = await start({ verifierGates: [] });
    await waitForRun(run.id);
    expect(retainedAtReview).toBe(enableAt === 'review');
    expect(fake.inputs.filter(input => input.instanceId === workers()[0].id)).toEqual([]);
    expect(workers().map(worker => worker.config.forceNodeId)).toEqual([undefined, 'pc']);
    expect(workers()[1].config.initialPrompt).toContain('Replace the first draft');
    expect(git(['show', 'main:alpha.feature.txt'])).toBe('built alpha');
    expect(store.listItems(run.id)[0].state).toBe('landed');
  });

  it('hands a failing job to a stronger worker here when its computer lacks that worker\'s sign-in', async () => {
    savedRouting = { workers: [{ provider: 'claude' }], verifiers: [], stepUp: { provider: 'codex' } };
    accounts = item => [{ provider: item.steppedUpAt ? 'codex' : 'claude', profileId: 'legacy', pooled: true }];
    fake.scripts.verifier = instance => {
      if (workers().length > 1) return pass(instance, '');
      coordinator.reportVerdict(instance.id, { item_id: itemIdOf(instance), verdict: 'FAIL', gates_run: [], document_complete: true, need_james: [], not_checked: [],
        findings: [{ severity: 'high', confidence: 100, summary: 'Not right yet', evidence: 'a.txt:1' }] } as unknown as Parameters<typeof coordinator.reportVerdict>[1]);
    };
    planDoc();
    const run = await start({ maxRounds: 1 });
    await waitForRun(run.id);
    expect(workers().map(worker => [worker.provider, worker.config.forceNodeId])).toEqual([['claude', 'pc'], ['codex', undefined]]);
    expect(workers()[0]!.config.accountProfileId).toBe('legacy');
    expect(store.listItems(run.id)[0]!.state).toBe('landed');
  });

  it('keeps a plan James changed here while the job was away, beside the job\'s copy, and holds the job', async () => {
    const plan = planDoc();
    fake.scripts.worker = instance => {
      farWorker()(instance, '');
      writeFileSync(plan, `${readFileSync(plan, 'utf8')}\nJames edited this here.\n`);
    };
    const run = await start();
    await vi.waitFor(() => expect(store.listItems(run.id)[0]!.heldAt).toBeTruthy(), { timeout: 30_000, interval: 50 });
    // It stays held: the scheduler starts no checker for it and nothing lands, however long it waits.
    await new Promise(resolve => setTimeout(resolve, 1_500));
    const held = store.listItems(run.id)[0]!;
    expect(held).toMatchObject({ state: 'awaiting-slot' });
    expect(held.heldAt).toBeTruthy();
    expect(fake.created.some(instance => instance.role === 'verifier')).toBe(false);
    expect(held.detail).toBe('the plan changed here while the job was on the Windows PC');
    expect(readFileSync(plan, 'utf8')).toContain('James edited this here.');
    expect(readFileSync(plan, 'utf8')).not.toContain('done on the PC');
    expect(git(['status', '--porcelain', '--untracked-files=all', '--', 'docs'])).toContain('.from-queue-');
  });

  it('holds a job whose computer is cut off mid-turn, when the cut turn ends as complete, then carries on here', async () => {
    // Seen live (10 Dec 2026, a worker that must report): the cut work call is aborted and the session settles to idle, so the
    // turn looks finished with no report; the reminder cannot be sent, and stopping the session on the lost computer fails too.
    // Neither may stop the job being held as away.
    _setReportRequiredProvidersForTesting(new Set(['claude']));
    planDoc();
    const lost = (id: string): boolean => !connected && Boolean(fake.live.get(id)?.config.forceNodeId);
    const sendInput = fake.sendInput.bind(fake);
    const terminateInstance = fake.terminateInstance.bind(fake);
    fake.sendInput = async (id, message) => { if (lost(id)) throw new Error('Node not connected'); return sendInput(id, message); };
    fake.terminateInstance = async id => { if (lost(id)) throw new Error('Node not connected'); return terminateInstance(id); };
    fake.scripts.worker = async instance => {
      if (instance.config.forceNodeId) { connected = false; return; }
      farWorker()(instance, '');
      recordWorkerReport(coordinator, instance.id, { item_id: itemIdOf(instance), summary: 'Built it here.', as_built: 'Done.', checks_run: [], deferred_checks: [], follow_ups: [] });
    };
    const run = await start();
    await waitForRun(run.id);
    expect(store.listItems(run.id)[0]!.state).toBe('landed');
    expect(workers().filter(w => w.config.forceNodeId)).toHaveLength(1);
    expect(workers().some(w => !w.config.forceNodeId)).toBe(true);
    expect(git(['show', 'main:alpha.feature.txt'])).toBe('built alpha');
  });

  // Verifier round 2 (17 December 2026): only this Mac's internet was checked, so a worker on a computer whose internet was
  // down was sent its turn again after each 15-second pause, and the job was set aside on the third.
  it('waits for the computer\'s own internet, not this Mac\'s, before sending a turn that lost its connection there again', async () => {
    planDoc();
    let polls = 0;
    // This Mac is online throughout; the computer's internet is back after two polls.
    _setConnectionProbeForTesting({ isReachable: async () => true, sleep: async ms => { if (ms !== CONNECTION_RESEND_DELAY_MS && ++polls >= 2) farInternet = true; } });
    const lost = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
    let turns = 0;
    const sentWhileDown: boolean[] = [];
    fake.scripts.worker = (instance, message) => {
      turns += 1;
      sentWhileDown.push(!farInternet);
      if (turns > 1) return farWorker()(instance, message);
      farInternet = false;
      instance.outputBuffer.push({ type: 'assistant', content: lost });
      fake.emit('provider:normalized-event', { eventId: 'e', seq: 0, timestamp: 0, provider: 'claude', instanceId: instance.id,
        event: { kind: 'output', messageType: 'assistant', content: lost, metadata: { [CLAUDE_API_ERROR_REPLY]: true } } });
      fake.setStatus(instance, 'idle');
    };
    const run = await start();
    await waitForRun(run.id);
    expect(store.listItems(run.id)[0]!.state).toBe('landed');
    const worker = workers()[0]!;
    expect(workers()).toHaveLength(1);
    expect(fake.inputs.filter(input => input.instanceId === worker.id).map(input => input.message)).toEqual([worker.config.initialPrompt]);
    expect(polls).toBe(2);
    expect(sentWhileDown).toEqual([false, false]);
  });

  it('carries on here from the last checkpoint when the computer goes away and stays away', async () => {
    planDoc();
    fake.scripts.worker = async instance => {
      if (instance.config.forceNodeId) {
        connected = false;
        instance.status = 'error';
        fake.emit('instance:event', { eventId: 'e', seq: 0, timestamp: 0, instanceId: instance.id, event: { kind: 'status_changed', previousStatus: 'busy', status: 'error' } });
        return;
      }
      farWorker()(instance, '');
    };
    const run = await start();
    await waitForRun(run.id);
    const item = store.listItems(run.id)[0]!;
    expect(item.state).toBe('landed');
    expect(workers().some(w => !w.config.forceNodeId)).toBe(true);
    expect(git(['show', 'main:alpha.feature.txt'])).toBe('built alpha');
  });
});
