import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { QueueJobComputer } from '../../../shared/types/plan-queue-computers.types';
import type { WorkerNodeCapabilities } from '../../../shared/types/worker-node.types';
import { getWorkAdmission, WorkAdmission } from '../../work-admission/work-admission';
import { ProviderAccountRoutingService } from '../../providers/account-pool/provider-account-routing-service';
import { ProviderAccountStore } from '../../providers/account-pool/provider-account-store';
import { ChecklistTurns } from '../plan-queue-checklist-turns';
import { newPlanQueueItem } from '../plan-queue-state';
import { pumpPlanQueue } from '../plan-queue-pump';
import { QueueLocalReviews, PlanQueueReviewWait } from '../plan-queue-spawn';
import { queueJobAccounts } from './plan-queue-remote-account';
import { accountsOn, confirmAccount } from './queue-job-sign-ins';
import type { PlanQueueRun, PlanQueueItem } from '../plan-queue.types';
import type { PlanQueueStore } from '../plan-queue-store';
import { QUEUE_LIVE_DOCUMENT } from './queue-live';
import { PlanQueueRemoteTurns, type PlanQueueRemoteDeps } from './plan-queue-remote-turns';

vi.mock('../plan-queue-default-gates', async original => ({
  ...await original<typeof import('../plan-queue-default-gates')>(), findThisRepository: async () => 'harness',
}));

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  WorkAdmission._resetForTesting();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'queue-processor-')));
  roots.push(root);
  const document = join(root, 'ordinary_plan.md');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { 'test:quiet': 'node scripts/run-tests-quiet.js' } }));
  writeFileSync(document, '# Ordinary job\nUpdate the wording of the help page.');
  const runs: PlanQueueRun[] = [];
  const items: PlanQueueItem[] = [];
  const add = (id: string, kind: PlanQueueRun['kind'] = 'plans') => {
    const run: PlanQueueRun = { id, kind, parentInstanceId: 'owner', parentHistoryThreadId: null, workspaceCwd: root,
      config: { ...DEFAULT_PLAN_QUEUE_CONFIG[kind], verifierGates: ['npm run lint'], baseBranch: 'main', maxLoadAverage: 54 },
      startedAt: runs.length + 1, status: 'running', endedAt: null, workerProvider: 'claude', workerModel: null, relaxation: null };
    runs.push(run);
    const job = newPlanQueueItem(id, id, document, 1, { state: 'queued' });
    items.push(job);
    return { run, job };
  };
  const load = { pc: 95, mac: 65, local: 78, at: 1, sustained: false };
  const computers: QueueJobComputer[] = ['pc', 'mac'].map(nodeId => ({ nodeId, label: nodeId, takesJobs: true, paused: false, jobsAtOnce: 5,
    projects: { repo: { ok: true, revision: 'tip', problem: null, checkedAt: 1, summary: 'ready' } } }));
  const deps: PlanQueueRemoteDeps = {
    computers: () => ({ list: () => computers }), loadPair: () => ['pc', 'mac'], sessions: () => 0,
    revision: async () => 'tip', checkProject: vi.fn(async () => undefined), useThisMac: () => false,
    jobs: { projectKey: () => 'repo', send: vi.fn(), prepare: vi.fn() } as unknown as PlanQueueRemoteDeps['jobs'],
    processor: node => ({ at: load.at, intervalMs: 10_000, percent: node === 'mac' ? load.mac : load.pc, sustained: load.sustained }),
    nodes: { isConnected: () => true, capabilities: () => ({ queueJobs: 1, queueProjectCheck: 2, maxConcurrentInstances: 10,
      signIns: [{ provider: 'claude', profileId: 'legacy', state: 'signed-in' }] }) as WorkerNodeCapabilities },
    jobAccounts: () => [{ provider: 'claude', profileId: 'legacy' }],
    testMachines: () => new Map(computers.map(c => [c.nodeId, { nodeName: c.nodeId, label: c.nodeId, host: c.nodeId,
      platform: 'darwin', testRuns: true, checks: true, paused: false, slots: 1 }])),
  };
  const starts: string[] = [];
  const getItem = (id: string) => items.find(i => i.id === id)!;
  const getRun = (id: string) => runs.find(r => r.id === id)!;
  const save = (item: PlanQueueItem) => Object.assign(getItem(item.id), item);
  const store = { listActiveRuns: () => runs, listAutomaticLandingsInEndedRuns: () => [], getItem, getRun, upsertItem: save,
    listItems: (id: string) => items.filter(item => item.runId === id), listItemsWithKeptFolders: () => [],
    waits: { prune: vi.fn(), started: vi.fn(), blocked: vi.fn(), explain: () => false, waitingSince: () => undefined, inLineSince: (item: { updatedAt: number }) => item.updatedAt } } as unknown as PlanQueueStore;
  const remote = new PlanQueueRemoteTurns({ getItem, getRun, save, store, transition: (item, state, patch) => save({ ...item, ...patch, state }),
    history: { recordEvent: vi.fn() } as never }, deps, async () => undefined);
  const checklistTurns = new ChecklistTurns();
  const host: Parameters<typeof pumpPlanQueue>[0] = {
    getRun, getItem, store, remote, loadAverage: () => [load.local, load.local], queueFolderLimit: () => 20, triage: null,
    transition: vi.fn(), followParent: run => run, isShuttingDown: () => false, isControlling: () => false,
    logItemError: (_, error) => { throw error; }, finishRun: vi.fn(), resolveRunParent: () => 'owner', notifyParent: vi.fn(), announceRun: vi.fn(),
    flow: {
      startItem: async (item, places) => {
        const run = getRun(item.runId);
        starts.push(item.id + '-' + remote.computerPlacement(item, run, places).kind);
        item.state = 'preparing';
        remote.reservePlace(item, run, places);
      },
      startVerification: async (item, _resume, turn = { kind: 'default' }) => {
        const route = remote.checkPlacement(item, getRun(item.runId));
        starts.push('check-' + (route.kind === 'there' ? route.nodeName : route.kind));
        checklistTurns.take(item.id, turn);
      },
      computerPlacement: (item, run, places) => remote.computerPlacement(item, run, places),
      checklistTurns, breaker: { canStart: () => true, started: vi.fn() } as never,
      keptFolders: { retryDue: vi.fn() }, discardedRefs: { sweepDue: vi.fn() }, recoveryCopies: { sweepDue: vi.fn() },
      landingRetries: { retryDue: vi.fn() }, finishLandingCleanup: vi.fn(), recheckLandingWait: vi.fn(),
      isWaitingForUsage: () => false, isClaimed: () => false,
    },
  };
  getWorkAdmission().setWorkloadLevel(5);
  return { root, add, host, items, starts, load, remote, deps, computers };
}

describe('a scheduling pass across runs', () => {
  it('never treats a parked alternative as free capacity or widens an account restriction', () => {
    const f = fixture();
    const { job, run } = f.add('limited');
    const store = new ProviderAccountStore({ read: () => ({
      pools: {}, profiles: ['mac', 'legacy'].map((id, priority) => ({
        id, priority, label: id, provider: 'claude', isLegacy: id === 'legacy', enabled: true,
        expectedIdentity: null, expectedAccountKey: null, planLabel: null, automationPolicy: 'allow-routed', createdAt: 1, updatedAt: 1,
      })),
    }) });
    let parked = ['legacy'];
    const pool = new ProviderAccountRoutingService({ store, getParkedProfileIds: () => parked, getQuotaEvidence: () => null });
    const lookup = () => queueJobAccounts(job, run, {
      accountRules: () => ({ never: [], last: [] }), peekAccount: request => pool.peekNewSessionProfileId(request),
      isPoolActive: provider => pool.isPoolActive(provider), isProviderExcluded: () => false,
    });
    expect(lookup()[0].profileId).toBe('mac');
    expect(lookup()[0].chooseSignedIn?.(['legacy'])).toBeNull();
    parked = [];
    expect(lookup()[0].chooseSignedIn?.(['legacy'])).toBe('legacy');
    run.config.routing = { workers: [{ provider: 'claude', accountProfileIds: ['mac'] }], verifiers: [] };
    expect(lookup()[0].chooseSignedIn?.(['legacy'])).toBeNull();
  });

  it('uses a quieter PC with a different approved sign-in, then rechecks it at launch', async () => {
    const f = fixture();
    f.deps.loadPair = () => null;
    f.computers.reverse();
    Object.assign(f.load, { pc: 10, mac: 60 });
    const { job, run } = f.add('first');
    const caps = f.deps.nodes.capabilities;
    f.deps.nodes.capabilities = id => ({ ...caps(id)!, signIns: [
      { provider: 'claude', profileId: id, state: 'signed-in' },
      { provider: 'claude', profileId: 'never', state: 'signed-in' },
      { provider: 'claude', profileId: 'last', state: 'signed-in' },
    ] });
    const peek = vi.fn((request: { restrictTo?: readonly string[] }) => request.restrictTo?.[0] ?? 'mac');
    f.deps.jobAccounts = (item, owner, folder) => queueJobAccounts(item, owner, {
      accountRules: () => ({ never: [{ provider: 'claude', accountId: 'never' }], last: [{ provider: 'claude', accountId: 'last' }] }),
      peekAccount: peek, isPoolActive: () => true, isProviderExcluded: () => false,
    }, folder);
    await pumpPlanQueue(f.host);
    expect(f.remote.jobsOn('pc')).toBe(1);
    expect(peek).toHaveBeenCalledWith(expect.objectContaining({ restrictTo: ['pc'], requireUsage: true }));
    const accounts = f.deps.jobAccounts(job, run);
    expect(accountsOn(f.deps.nodes, 'pc', accounts)[0].profileId).toBe('pc');
    const route = { workingDirectory: f.root, provider: 'claude' as const, accountProfileId: 'pc' };
    expect(confirmAccount(f.deps.nodes, 'pc', accounts, route)).toBe(true);
    expect(confirmAccount(f.deps.nodes, 'pc', accounts, { ...route, allowedAccountProfileIds: ['mac'] })).toBe(false);
    f.deps.nodes.capabilities = caps;
    expect(confirmAccount(f.deps.nodes, 'pc', accounts, route)).toBe(false);
  });

  it('spreads a burst across the eligible computers without turning on local backup', async () => {
    const f = fixture();
    f.deps.loadPair = () => null;
    Object.assign(f.load, { pc: 30, mac: 20 });
    f.add('first');
    await pumpPlanQueue(f.host);
    expect(f.remote.jobsOn('mac')).toBe(1);
    f.add('second');
    await pumpPlanQueue(f.host);
    expect(f.remote.jobsOn('pc')).toBe(1);
    f.add('third');
    f.computers[0].paused = true;
    await pumpPlanQueue(f.host);
    expect(f.remote.jobsOn('mac')).toBe(2);
    expect(f.remote.jobsOn('pc')).toBe(1);
  });

  it.each([false, true])('skips repeated merge preparation but rechecks a retained copy (load rule %s)', async strict => {
    const f = fixture();
    if (!strict) f.deps.loadPair = () => null;
    const { job, run } = f.add('merge');
    job.worktreePath = f.root;
    job.remote = { nodeId: 'mac', label: 'mac', branch: 'job', turnId: null, instanceId: 'old',
      lastExchangedCommit: 'saved', turnStartCommit: 'saved' };
    job.detail = 'Waiting for the previous copy before resolving a merge.';
    f.deps.now = () => job.updatedAt + 59_999;
    await pumpPlanQueue(f.host);
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual([]);
    expect(f.remote.jobsOn('mac')).toBe(1);
    expect(f.deps.jobs.send).not.toHaveBeenCalled();
    expect(f.remote.computerPlacement({ ...job, remote: { ...job.remote, returned: true } }, run).kind).toBe('there');
    expect(f.remote.computerPlacement({ ...job, remote: { ...job.remote, turnId: 'collect' } }, run).kind).toBe('there');
    f.deps.now = () => job.updatedAt + 60_000;
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['merge-there']);
  });

  it('keeps a resumed job’s reservation across passes even if the saved copy names the previous session', async () => {
    const f = fixture();
    f.deps.loadPair = () => null;
    f.deps.sessions = () => 9;
    const { job } = f.add('resumed');
    job.remote = { nodeId: 'pc', label: 'pc', branch: 'job', turnId: null, instanceId: 'previous',
      lastExchangedCommit: 'saved', turnStartCommit: 'saved', returned: true };
    await pumpPlanQueue(f.host);
    f.add('new');
    await pumpPlanQueue(f.host);
    expect(f.remote.jobsOn('pc')).toBe(1);
    expect(f.remote.jobsOn('mac')).toBe(1);
  });

  it('uses the next approved computer when active sessions and pending starts fill earlier ones', async () => {
    const f = fixture();
    f.deps.loadPair = () => null;
    f.computers.push({ ...f.computers[0], nodeId: 'extra', label: 'extra' });
    f.deps.sessions = node => node === 'pc' ? 10 : 9;
    f.add('first'); f.add('second');
    const waiting = f.add('third');
    await pumpPlanQueue(f.host);
    expect(f.remote.jobsOn('pc')).toBe(0);
    expect(f.remote.jobsOn('mac')).toBe(1);
    expect(f.remote.jobsOn('extra')).toBe(1);
    expect(waiting.job.state).toBe('queued');
    expect(waiting.job.detail).toContain('no free session');

    f.deps.sessions = () => 9;
    await pumpPlanQueue(f.host);
    expect(f.remote.jobsOn('pc')).toBe(1);
    expect(waiting.job.state).toBe('preparing');
  });

  it('reads shared settings once while comparing a backlog, then sees newly available computers', async () => {
    const f = fixture();
    f.deps.loadPair = () => null;
    const { run, job } = f.add('ordinary');
    for (let i = 1; i < 40; i++) f.items.push(newPlanQueueItem('job' + i, run.id, job.sourceRef, i, { state: 'queued' }));
    for (const computer of f.computers) computer.paused = true;
    const list = vi.fn(() => structuredClone(f.computers));
    f.deps.computers = () => ({ list });
    const accounts = vi.spyOn(f.deps, 'jobAccounts');
    const runs = vi.spyOn(f.host.store, 'listActiveRuns');
    const scans = vi.spyOn(f.host.store, 'listItems');
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual([]);
    expect(f.items.every(item => item.detail?.includes('paused'))).toBe(true);
    expect(runs).toHaveBeenCalledOnce();
    expect(scans.mock.calls.length).toBeLessThanOrEqual(4);
    expect(list).toHaveBeenCalledOnce();
    expect(accounts).toHaveBeenCalledOnce();

    f.computers[1].paused = false;
    f.computers[1].jobsAtOnce = 1;
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['ordinary-there']);
    expect(f.items[1].detail).toContain('its limit');
  });

  it('keeps special worker choices separate and refreshes a preview after yielding and before reserving', async () => {
    const f = fixture();
    f.deps.loadPair = () => null;
    const { run, job } = f.add('ordinary');
    const other = f.add('other');
    const places = f.remote.places();
    let eligible = true;
    f.deps.jobAccounts = (item, owner) => [{
      provider: 'claude', profileId: eligible && owner === run && !item.steppedUpAt && !item.usageMove?.worker ? 'legacy' : 'other',
    }];
    const predict = (item: PlanQueueItem) => f.remote.computerPlacement(item, run, places).kind;
    expect(predict(job)).toBe('there');
    expect(predict({ ...job, steppedUpAt: 1 })).toBe('here');
    expect(predict({ ...job, usageMove: { worker: { provider: 'claude' } } })).toBe('here');
    expect(f.remote.computerPlacement(other.job, other.run, places).kind).toBe('here');
    expect(predict(job)).toBe('there');
    eligible = false;
    await Promise.resolve();
    expect(predict(job)).toBe('here');
    eligible = true;
    f.remote.reservePlace(job, run, places);
    expect(places.jobs('mac')).toBe(1);
    expect(predict(job)).toBe('there');
  });

  it('reads the queue again when a landing recheck allowed a waiting job to change', async () => {
    const f = fixture();
    f.deps.loadPair = () => null;
    const { run, job } = f.add('ordinary');
    f.items.push(newPlanQueueItem('landing', run.id, job.sourceRef, 2, { state: 'landing', landingWaitPaths: ['file'] }));
    f.host.flow.recheckLandingWait = vi.fn(async () => {
      f.items[0] = { ...job, state: 'skipped' };
    });
    await pumpPlanQueue(f.host);
    expect(f.host.flow.recheckLandingWait).toHaveBeenCalledWith('landing');
    expect(f.starts).toEqual([]);
  });

  it('starts a worker and one checklist on the test Mac above local load 54 with five copies waiting for review', async () => {
    const f = fixture();
    const { run } = f.add('ordinary');
    for (let i = 0; i < 5; ++i) f.items.push(newPlanQueueItem('saved' + i, run.id, f.items[0].sourceRef, i, {
      state: 'awaiting-slot', checkpointCommit: 'tip', remote: { nodeId: 'mac', label: 'test Mac', branch: 'job',
        lastExchangedCommit: 'tip', turnStartCommit: 'tip', turnId: null },
    }));
    getWorkAdmission().setGlobalPhase('holding');
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual([]);
    getWorkAdmission().setGlobalPhase('none');
    await pumpPlanQueue(f.host);
    // Finishing the waiting work has priority. The worker still starts in this same pass.
    expect(f.starts).toEqual(['check-mac', 'ordinary-there']);
    expect(f.remote.jobsOn('mac')).toBe(1);
    expect(f.remote.mayReview(f.items[1], run)).toBe(false);
  });

  it('starts once per reading across runs and moves immediately to the quieter machine', async () => {
    const f = fixture();
    f.add('first'); f.add('second'); f.add('third');
    await pumpPlanQueue(f.host);
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['first-there']);
    Object.assign(f.load, { pc: 40, mac: 60, at: 2 });
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['first-there', 'second-there', 'third-there']);
    expect(f.remote.jobsOn('pc')).toBe(1);
    expect(f.remote.jobsOn('mac')).toBe(2);
  });

  it('shares a single local place across five live runs and stops granting it after a drop', async () => {
    const f = fixture();
    for (let i = 0; i < 5; ++i) f.add('live' + i, 'livetests');
    Object.assign(f.load, { local: 0, pc: 82, mac: 80 });
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual([]);
    Object.assign(f.load, { at: 2, sustained: true });
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['live0-here']);
    Object.assign(f.load, { at: 3, pc: 70, sustained: false });
    f.add('portable');
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['live0-here', 'portable-there']);
  });

  it('keeps a waiting fix within a one-folder budget and lets it reuse its own folder', async () => {
    const f = fixture();
    f.host.queueFolderLimit = () => 1;
    const { job } = f.add('fix');
    Object.assign(job, { worktreePath: f.root, branchName: 'fix-branch', pendingInstruction: 'Resolve the finding' });
    f.add('new');
    f.host.flow.isWaitingForUsage = id => id === job.id;
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual([]);
    f.host.flow.isWaitingForUsage = () => false;
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['fix-there']);
    expect(job.pendingInstruction).toBe('Resolve the finding');
  });

  it('lets a later connection repair use the shared place before ordinary work in either run', async () => {
    const f = fixture();
    Object.assign(f.load, { local: 0, pc: 90, mac: 90, sustained: true });
    f.add('old');
    const { run } = f.add('ordinary');
    const path = join(f.root, 'repair_plan.md');
    writeFileSync(path, '# Repair\nReplace the worker transport.');
    const repair = newPlanQueueItem('repair', run.id, path, 2, { state: 'queued' });
    f.items.push(repair);
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['repair-here']);
    repair.state = 'landed';
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['repair-here', 'old-here']);
  });

  it('gives finishing reviews priority over triage from an older run', async () => {
    const f = fixture();
    Object.assign(f.load, { local: 0, pc: 90, mac: 90, sustained: true });
    f.add('old').job.state = 'discovered';
    const { job, run } = f.add('review');
    job.state = 'awaiting-slot';
    run.config.verifierGates = [];
    const maybeStart = vi.fn();
    f.host.triage = { maybeStart, isStopping: () => false, hasActiveWork: () => maybeStart.mock.calls.length > 0 };
    await pumpPlanQueue(f.host);
    expect(f.starts).toHaveLength(1);
    expect(maybeStart).not.toHaveBeenCalled();
    job.state = 'landed';
    await pumpPlanQueue(f.host);
    expect(maybeStart).toHaveBeenCalledOnce();
  });

  it.each([
    'Fix pairing between this Mac and the Windows worker.',
    'Restart the remote worker and reconnect it to the coordinator.',
    'Re-pair the test Mac.',
    'Replace the update process on the remote worker.',
    'Repair the connection between the Windows PC and the coordinator.',
  ])('never probes, transfers or starts elsewhere for %s', async instruction => {
    const f = fixture();
    Object.assign(f.load, { local: 0, pc: 40, mac: 60 });
    const { job, run } = f.add('repair');
    writeFileSync(job.sourceRef, '# Ordinary title\n- [ ] ' + instruction);
    expect(f.remote.computerPlacement(job, run)).toEqual({ kind: 'here' });
    for (const computer of f.computers) computer.projects = {};
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['repair-here']);
    expect(f.deps.checkProject).not.toHaveBeenCalled();
    expect(f.deps.jobs.send).not.toHaveBeenCalled();
    expect(f.deps.jobs.prepare).not.toHaveBeenCalled();
  });

  it('keeps a link repair and its derived job here without probes or copies', async () => {
    const f = fixture();
    f.load.local = 0;
    const { job } = f.add('repair');
    job.sourceRef = join(f.root, 'repair_plan.md');
    writeFileSync(job.sourceRef, '# Repair\nReplace the worker transport.');
    const child = f.add('child');
    child.run.config.capabilityRepairId = 'repair-id';
    Object.assign(f.host.store, { capabilities: { origins: () => [{ itemId: job.id }] } });
    for (const computer of f.computers) computer.projects = {};
    await pumpPlanQueue(f.host);
    // The derived job is in a repair run, so it goes first.
    expect(f.starts).toEqual(['child-here']);
    child.job.state = 'awaiting-slot';
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['child-here', 'repair-here']);
    expect(f.deps.checkProject).not.toHaveBeenCalled();
    expect(f.deps.jobs.send).not.toHaveBeenCalled();
  });
});


function restrictedFixture() {
  const f = fixture();
  const caps = f.deps.nodes.capabilities;
  f.deps.nodes.capabilities = id => ({ ...caps(id)!, queueReadOnly: 1 });
  Object.assign(f.deps.jobs, { queueReadOnly: vi.fn(async () => 'answer') });
  f.deps.readOnlyProfile = () => 'legacy';
  return f;
}

describe('a session without coordinator tools', () => {
  const route = { provider: 'claude', workingDirectory: '/job' } as const;
  const codex = { ...route, provider: 'codex' } as const;

  it.each([[40, 60, 'pc'], [95, 65, 'mac']] as const)('keeps work remote at %i/%i but admits one independent review here on Balanced', async (pc, mac, node) => {
    const f = restrictedFixture();
    getWorkAdmission().setWorkloadLevel(3);
    Object.assign(f.load, { pc, mac, local: 0 });
    const { run, job } = f.add('first');
    const second = f.add('second');
    for (const entry of [job, second.job]) {
      entry.state = 'awaiting-slot';
      entry.workerProvider = 'claude';
    }
    f.host.flow.hasSavedChecks = () => true;
    const reviews: string[] = [];
    f.host.flow.startVerification = async item => {
      item.state = 'verifying';
      const destination = f.remote.readOnlyDestination([item], f.host.getRun(item.runId), codex, 'review');
      reviews.push(item.id + '-' + destination.kind);
    };
    await pumpPlanQueue(f.host);
    expect(reviews).toEqual(['first-here']);
    expect(f.remote.checkPlacement(job, run)).toEqual({ kind: 'there', nodeName: node });
    const worker = f.add('worker');
    await f.remote.refreshProject(worker.run);
    expect(f.remote.computerPlacement(worker.job, worker.run).kind).toBe('there');
    await pumpPlanQueue(f.host);
    expect(reviews).toEqual(['first-here']);
    job.state = 'landed';
    await pumpPlanQueue(f.host);
    expect(reviews).toEqual(['first-here', 'second-here']);
  });

  it.each([[4, 3], [5, 4]] as const)('admits parallel independent reviews within workload %i and reserves before creation', async (level, limit) => {
    const f = restrictedFixture();
    getWorkAdmission().setWorkloadLevel(level);
    f.load.local = 0;
    const slots = new QueueLocalReviews();
    const host = { remote: f.remote, checksAdmitted: () => true };
    const jobs = Array.from({ length: limit + 1 }, (_, i) => f.add(String(i)));
    for (const { job, run } of jobs) {
      job.state = 'awaiting-slot';
      job.workerProvider = 'claude';
      run.config.verifierGates = [];
    }
    const started: string[] = [];
    f.host.flow.startVerification = async job => {
      const run = f.host.getRun(job.runId);
      job.state = 'verifying';
      slots.claim(host, run, [job]);
      started.push(job.id);
    };
    await pumpPlanQueue(f.host);
    expect(started).toEqual(jobs.slice(0, limit).map(({ job }) => job.id));
    expect(() => slots.claim(host, jobs[limit].run, [jobs[limit].job])).toThrow(PlanQueueReviewWait);
  });

  it('keeps the local load limit, Hold and Pause for saved independent reviews', async () => {
    const f = restrictedFixture();
    getWorkAdmission().setWorkloadLevel(3); // Keep the run's limit of 54 regardless of the test host's CPU count.
    const { run, job } = f.add('saved');
    job.state = 'awaiting-slot';
    job.workerProvider = 'claude';
    f.host.flow.hasSavedChecks = () => true;
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual([]);
    f.load.local = 0;
    getWorkAdmission().setGlobalPhase('holding');
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual([]);
    getWorkAdmission().setGlobalPhase('none');
    run.status = 'paused';
    Object.assign(f.host.store.waits, { paused: vi.fn() });
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual([]);
    run.status = 'running';
    await pumpPlanQueue(f.host);
    expect(f.starts).toHaveLength(1);
  });

  it('uses the recorded plan author and never grants triage, live checks or unclear work the exception', async () => {
    const f = restrictedFixture();
    const { run, job } = f.add('review');
    job.state = 'verifying';
    await f.remote.refreshProject(run);
    expect(f.remote.mayReview(job, run)).toBe(false);
    job.workerProvider = 'codex';
    expect(f.remote.readOnlyDestination([job], run, route, 'review').kind).toBe('there');
    f.deps.sessions = () => 10;
    expect(f.remote.readOnlyDestination([job], run, route, 'review').kind).toBe('wait');
    job.workerProvider = 'claude';
    expect(f.remote.readOnlyDestination([job], run, codex, 'review').kind).toBe('here');
    expect(f.remote.readOnlyDestination([job], run, route, 'review').kind).toBe('wait');
    expect(f.remote.mayReview({ ...job, state: 'discovered' }, run)).toBe(false);
    expect(f.remote.mayReview(job, { ...run, kind: 'livetests' })).toBe(false);
    expect(f.remote.mayReview({ ...job, sourceRef: join(f.root, 'missing') }, run)).toBe(false);
  });

  it('rechecks the sign-in, pause and place before sending and consumes one report for all roles', async () => {
    const f = restrictedFixture();
    const { run, job } = f.add('review');
    job.state = 'verifying';
    await f.remote.refreshProject(run);
    const choose = () => f.remote.readOnlyDestination([job], run, route, 'review');
    const selected = choose();
    if (selected.kind !== 'there') throw new Error('No computer selected');
    expect(selected.nodeId).toBe('mac');
    f.computers[1].paused = true;
    await expect(selected.send('input', 'binding')).rejects.toThrow();
    f.computers[1].paused = false;
    f.deps.sessions = () => 10;
    expect(choose().kind).toBe('wait');
    f.deps.sessions = () => 0;
    f.deps.readOnlyProfile = () => 'other';
    expect(choose().kind).toBe('wait');
    f.deps.readOnlyProfile = () => 'legacy';
    const pending = selected.send('input', 'binding');
    expect(f.remote.jobsOn('mac')).toBe(1);
    job.verifierInstanceId = 'queue-readonly-checker';
    expect(f.remote.activity().find(row => row.nodeId === 'mac')).toMatchObject({ reviews: 1, workers: 0, checks: 0, percent: 65 });
    expect(choose().kind).toBe('wait');
    expect(f.remote.places().pending('mac')).toBe(1);
    ++f.load.at;
    f.deps.sessions = () => 1;
    expect(f.remote.places().pending('mac')).toBe(0);
    expect(f.remote.jobsOn('mac')).toBe(1);
    expect(await pending).toBe('answer');
    expect(f.remote.jobsOn('mac')).toBe(0);
    expect(choose().kind).toBe('there');
    await expect(selected.send('again', 'binding')).rejects.toThrow();
    expect(f.deps.jobs.queueReadOnly).toHaveBeenCalledTimes(1);
  });

  describe('one limit for each computer, without the 80% option', () => {
    /** Jobs in one project whose work became ready in the order given. Their checks start as the real flow starts them. */
    function waitingJobs(names: string[], change: Partial<PlanQueueRemoteDeps> = {}) {
      const f = fixture();
      Object.assign(f.deps, { loadPair: () => null, useThisMac: () => true, queueChecksElsewhere: () => true,
        testMachines: () => new Map((['pc', 'mac'] as const).map(nodeName => [nodeName, { nodeName, label: nodeName, host: nodeName,
          platform: nodeName === 'pc' ? 'linux' : 'darwin', testRuns: true, checks: true, paused: false, slots: 3 }])), ...change });
      const jobs = names.map((name, index) => {
        const { run, job } = f.add(name);
        run.config.verificationSlots = 1;
        return Object.assign(job, { state: 'awaiting-slot', updatedAt: index + 1 });
      });
      f.load.local = 0; // the fixture's figure is over the limit on a computer with few processors
      const startVerification = f.host.flow.startVerification;
      f.host.flow.startVerification = (item, resume, turn) => {
        const started = startVerification(item, resume, turn);
        f.items.find(other => other.id === item.id)!.state = 'verifying';
        return started;
      };
      const on = () => Object.fromEntries(jobs.map(({ id }) => {
        const turn = f.host.flow.checklistTurns.placement(id);
        return [id, turn?.kind === 'there' ? turn.nodeName : turn?.kind ?? null];
      }));
      return { ...f, jobs, on, pass: () => pumpPlanQueue(f.host) };
    }

    it('runs three on the PC, one on the test Mac and one here at once, longest wait first, then fills a place as it frees', async () => {
      const f = waitingJobs(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
      f.jobs.reverse().forEach((job, index) => { job.updatedAt = 10 - index; }); // still a, b, c... however they are listed
      await f.pass();
      expect(f.on()).toEqual({ a: 'pc', b: 'pc', c: 'pc', d: 'mac', e: 'here', f: null, g: null });
      await f.pass();
      expect(f.host.flow.checklistTurns.size).toBe(5);
      f.host.flow.checklistTurns.end('b', f.host.flow.checklistTurns.start('b')); // its commands are done and its review has begun here
      f.items.find(item => item.id === 'b')!.state = 'landed';
      await f.pass();
      expect(f.on()).toMatchObject({ b: null, f: 'pc', g: null });
    });

    it('never uses this Mac when it is switched off, and tries the next computer after one said it was full', async () => {
      const f = waitingJobs(['a', 'b', 'c'], { useThisMac: () => false });
      const { checklistTurns } = f.host.flow;
      const earlier = checklistTurns.start('earlier', { kind: 'there', nodeName: 'pc' });
      checklistTurns.restComputerOf('earlier', 'no-place');
      checklistTurns.end('earlier', earlier);
      await f.pass();
      expect(f.on()).toEqual({ a: 'mac', b: null, c: null });
    });

    it('says a test computer was not working, not that another job has its place, while all of them rest', async () => {
      const f = waitingJobs(['a'], { useThisMac: () => false });
      const explain = vi.spyOn(f.host.store.waits, 'explain');
      const { checklistTurns } = f.host.flow;
      for (const nodeName of ['pc', 'mac']) {
        const earlier = checklistTurns.start(nodeName, { kind: 'there', nodeName });
        checklistTurns.restComputerOf(nodeName, 'fault');
        checklistTurns.end(nodeName, earlier);
      }
      await f.pass();
      expect(f.on()).toEqual({ a: null });
      expect(explain).toHaveBeenLastCalledWith('a', { routeWait: expect.stringContaining('just full or not working') });
    });

    it.each([
      ['the test machines may not take the queue\'s checks', { queueChecksElsewhere: () => false }],
      ['no test machine is linked', { testMachines: () => new Map() }],
    ])('runs one at a time, wherever the scripts choose, when %s', async (_why, change) => {
      const f = waitingJobs(['a', 'b'], change);
      await f.pass();
      expect(f.on()).toEqual({ a: 'default', b: null });
    });

    it('runs a checklist the test machines have no recipe for here, one at a time', async () => {
      const f = waitingJobs(['a', 'b']);
      for (const run of [f.host.getRun('a'), f.host.getRun('b')]) run.config.verifierGates = ['npm run check'];
      await f.pass();
      expect(f.on()).toEqual({ a: 'default', b: null });
    });

    describe('Lantern HQ\'s whole checklist', () => {
      const lantern = (names: string[], change: Partial<PlanQueueRemoteDeps> = {}, folder = 'work/lanternhq') => {
        const f = waitingJobs(names, change);
        const root = f.host.getRun(names[0]!)!.workspaceCwd;
        const home = realpathSync(mkdtempSync(join(tmpdir(), 'queue-home-')));
        roots.push(home);
        mkdirSync(join(home, 'work'));
        symlinkSync(root, join(home, folder));
        vi.stubEnv('HOME', home);
        // It has no Harness test command, and its history is not Harness's.
        writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { check: 'true' } }));
        for (const name of names) f.host.getRun(name)!.config.verifierGates = ['npm run install:all', 'npm run check'];
        return f;
      };

      it('goes to the test Mac, never the PC, then here, and the rest wait', async () => {
        const f = lantern(['a', 'b', 'c']);
        await f.pass();
        expect(f.on()).toEqual({ a: 'mac', b: 'here', c: null });
      });

      it('waits when the test Mac is full and this Mac is switched off, without holding up a Harness job behind it', async () => {
        const f = lantern(['a', 'b', 'c'], { useThisMac: () => false });
        const harness = realpathSync(mkdtempSync(join(tmpdir(), 'queue-harness-')));
        roots.push(harness);
        writeFileSync(join(harness, 'package.json'), JSON.stringify({ scripts: { 'test:quiet': 'node scripts/run-tests-quiet.js' } }));
        Object.assign(f.host.getRun('c'), { workspaceCwd: harness });
        f.host.getRun('c').config.verifierGates = ['npm run lint'];
        await f.pass();
        expect(f.on()).toEqual({ a: 'mac', b: null, c: 'pc' });
      });

      it('needs only the Tests switch', async () => {
        const machine = (testRuns: boolean, checks: boolean) => () => new Map([['mac', { nodeName: 'mac', label: 'mac', host: 'mac',
          platform: 'darwin' as const, testRuns, checks, paused: false, slots: 3 }]]);
        const tests = lantern(['a'], { testMachines: machine(true, false) });
        await tests.pass();
        expect(tests.on()).toEqual({ a: 'mac' });
        const checks = lantern(['a'], { testMachines: machine(false, true) });
        await checks.pass();
        expect(checks.on()).toEqual({ a: 'default' });
      });

      it.each([
        ['the test Mac is paused', { testMachines: () => new Map([['mac', { nodeName: 'mac', label: 'mac', host: 'mac', platform: 'darwin' as const, testRuns: true, checks: true, paused: true, slots: 3 }]]) }],
        ['no computer is linked', { testMachines: () => new Map() }],
        ['the test machines may not take the queue\'s checks', { queueChecksElsewhere: () => false }],
      ])('waits, saying why, rather than use a Mac that is switched off, when %s', async (_why, change) => {
        const f = lantern(['a'], { useThisMac: () => false, ...change });
        const explain = vi.spyOn(f.host.store.waits, 'explain');
        await f.pass();
        expect(f.on()).toEqual({ a: null });
        expect(explain).toHaveBeenLastCalledWith('a', { routeWait: expect.stringContaining('Check Tests and Pause in Settings') });
      });

      it('stays here for another folder with the same commands', async () => {
        const f = lantern(['a', 'b'], {}, 'work/something-else');
        await f.pass();
        expect(f.on()).toEqual({ a: 'default', b: null });
      });
    });

    it('fills the other computers but starts nothing here while this Mac is over its load limit', async () => {
      const f = waitingJobs(['a', 'b', 'c', 'd', 'e']);
      f.load.local = 1_000;
      await f.pass();
      expect(f.on()).toEqual({ a: 'pc', b: 'pc', c: 'pc', d: 'mac', e: null });
      f.load.local = 0;
      await f.pass();
      expect(f.on()).toMatchObject({ e: 'here' });
    });

    it('starts a checklist only this Mac can run once it is under its load limit', async () => {
      const f = waitingJobs(['a']);
      f.host.getRun('a').config.verifierGates = ['npm run check'];
      f.load.local = 1_000;
      await f.pass();
      expect(f.on()).toEqual({ a: null });
      f.load.local = 0;
      await f.pass();
      expect(f.on()).toEqual({ a: 'default' });
    });

    it('starts nothing anywhere while Harness is held', async () => {
      const f = waitingJobs(['a']);
      getWorkAdmission().setGlobalPhase('holding');
      await f.pass();
      expect(f.on()).toEqual({ a: null });
    });
  });

  it('keeps the checklist limit while saved checks await validation against a moved base', async () => {
    const f = restrictedFixture();
    const { job } = f.add('stale');
    job.state = 'awaiting-slot';
    job.verifiedMainCommit = 'old';
    f.host.flow.hasSavedChecks = () => true;
    const active = new ChecklistTurns();
    const other = active.start('other', { kind: 'default' });
    Object.assign(f.host.flow, { checklistTurns: active });
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual([]);
    active.release('other', other);
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['check-mac']);
  });

  it('refreshes a missing project check for a review without waiting for another worker job', async () => {
    const f = restrictedFixture();
    const { run, job } = f.add('review');
    job.state = 'awaiting-slot';
    await f.remote.refreshProject(run);
    for (const computer of f.computers) computer.projects['repo'].revision = 'old';
    expect(f.remote.mayStartReview(job, run)).toBe(false);
    await f.remote.projectChecksSettled();
    expect(f.deps.checkProject).toHaveBeenCalledTimes(2);
  });

  it('keeps the disposable worker and copy on one approved machine and sends no project folder', async () => {
    const f = restrictedFixture();
    const { run, job } = f.add('live', 'livetests');
    job.sourceRef = join(f.root, 'fresh_livetest.md');
    writeFileSync(job.sourceRef, QUEUE_LIVE_DOCUMENT);
    await pumpPlanQueue(f.host);
    expect(f.starts).toEqual(['live-there']);
    expect(f.remote.isLiveReservation(job.id)).toBe(true);
    const chosen = f.remote.readOnlyDestination([job], run, route, 'live');
    expect(chosen).toMatchObject({ kind: 'there', nodeId: 'mac', nodeName: 'mac' });
    if (chosen.kind !== 'there') throw new Error('No live destination');
    writeFileSync(job.sourceRef, QUEUE_LIVE_DOCUMENT + 'Requires human sign-in.');
    await expect(chosen.send('input', 'binding')).rejects.toThrow();
    expect(f.deps.jobs.send).not.toHaveBeenCalled();
    expect(f.deps.jobs.queueReadOnly).not.toHaveBeenCalled();
  });

  it('keeps a live review waiting for coordinator controls even when a remote reader is free', async () => {
    const f = restrictedFixture();
    const { run, job } = f.add('review-live', 'livetests');
    job.state = 'awaiting-slot';
    await f.remote.refreshProject(run);
    expect(f.remote.mayStartReview(job, run)).toBe(false);
    expect(f.remote.readOnlyDestination([job], run, route, 'review').kind).toBe('wait');
    Object.assign(f.load, { pc: 90, mac: 90, sustained: true });
    expect(f.remote.mayStartReview(job, run)).toBe(true);
    expect(f.remote.readOnlyDestination([job], run, route, 'review').kind).toBe('here');
  });

  it('does not send a protected batch and never infers a sign-in from an installed tool', async () => {
    const f = restrictedFixture();
    const { run, job } = f.add('mixed');
    await f.remote.refreshProject(run);
    const repair = newPlanQueueItem('repair', run.id, join(f.root, 'repair_plan.md'), 2);
    writeFileSync(repair.sourceRef, 'Fix the worker link.');
    f.items.push(repair);
    expect(f.remote.readOnlyDestination([job, repair], run, route, 'triage').kind).toBe('wait');
    expect(f.remote.readOnlyDestination([repair], run, route, 'triage').kind).toBe('here');
    expect(f.remote.readOnlyDestination([job], run, { ...route, accountPreferences: { avoid: ['legacy'], last: [] } }, 'triage').kind).toBe('wait');
    f.deps.readOnlyProfile = () => null;
    expect(f.remote.readOnlyDestination([job], run, route, 'triage').kind).toBe('wait');
    expect(f.deps.jobs.queueReadOnly).not.toHaveBeenCalled();
  });
});
