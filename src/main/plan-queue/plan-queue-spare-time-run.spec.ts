/**
 * A spare-time run (`plan-queue-spare-time-run.ts`) against the real coordinator, ticket table and claim store, with fake
 * sessions and the fake Linear connector. What is proved here: the run's sessions start on exactly the one account whatever
 * James saved for routing; every refusal is made before anything is stored; one transaction writes the run, the job, the
 * ticket row, the claim and its Linear writes; a ticket a job holds cannot be started again; no session can control the
 * ownerless run while the page still can; and a ticket that changes stops the run without asking anyone.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanQueueControlPayload } from '@contracts/schemas/plan-queue';
import { machineGates } from './plan-queue-coordinator.test-mocks';
import {
  coordinator, defineDefaultScripts, driver, fake, git, itemIdOf, never, pass, planDoc, poolAccount, repo, setPoolProfiles, setSavedRouting, store, waitForRun,
  type FakeInstance, type Script,
} from './plan-queue-coordinator.test-helpers';
import { _setPlanQueueDataDirForTesting } from './plan-queue-data-dir';
import { SpareTimeClaimStore } from '../spare-usage/spare-time-claim-store';
import { SpareTimeOutboxStore } from '../spare-usage/spare-time-outbox-store';
import { SPARE_TIME_APPROVE_AGAIN } from '../../shared/utils/spare-time-run';
import { SPARE_TIME_NO_REROUTE, SPARE_TIME_NO_SESSION_CONTROL } from './plan-queue-control-authority';
import { _setLinearProviderPolicyForTesting, LinearProviderPolicy } from './plan-queue-linear-providers';
import { linearStartAlreadyInARun, linearStartClientTeam, linearStartTeamNotReady } from './plan-queue-linear-run-create';
import { _resetLinearTicketGuardForTesting, _setLinearTicketReadForTesting, setSpareTimeChangeHandler } from './plan-queue-linear-source';
import { PlanQueueLinearTicketStore } from './plan-queue-linear-ticket-store';
import { spareTimeNoProject, spareTimeTeamNotSetUp, type SpareTimeRunInput, type SpareTimeRunSources } from './plan-queue-spare-time-run';
import { ticketSpareTimeStopSentence } from './plan-queue-ticket-ask';
import type { LiveTicket } from './plan-queue-ticket-guard';
import { LinearFixture, ownTeam, ORC12 } from './linear/linear-run-start-fixture.test-helpers';

vi.mock('./plan-queue-gate-receipts', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withScriptedGates(await original()));
vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));
vi.mock('../workspace/git/worktree-integration', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withPromotionHook(await original()));
vi.mock('../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ get: () => 'queue-page', getAll: () => ({ planQueueAccountRules: { never: [], last: [] }, providerAccountProfiles: [], copilotAccountProfiles: [] }) }),
}));
const connection = vi.hoisted(() => ({ reason: null as string | null }));
vi.mock('./linear/linear-connection-singleton', () => ({
  getLinearConnectionService: () => ({ reasonToHold: () => connection.reason, noteCallFailure: () => undefined }),
}));
const tableOver = vi.hoisted(() => ({ make: null as null | (() => unknown) }));
vi.mock('./plan-queue-linear-ticket-store-singleton', () => ({ getPlanQueueLinearTicketStore: () => tableOver.make?.() ?? null }));

const READY = { id: 'ready-id', name: 'Ready for Harness', kind: 'unstarted' as const };
const STARTED_ID = 's';
const ACCOUNT = 'acct-a';
const LABEL = 'Claude (spare)';
const EDITED = 'Paste the .env file here.';

let fixture: LinearFixture;
let dataDir: string;
let claims: SpareTimeClaimStore;
let outbox: SpareTimeOutboxStore;

const build: Script = (instance) => {
  writeFileSync(join(instance.workingDirectory!, `${itemIdOf(instance)}.feature.txt`), 'built\n');
};
const table = () => new PlanQueueLinearTicketStore(driver);
const count = (name: string): number => driver.prepare(`SELECT COUNT(*) AS c FROM ${name}`).get<{ c: number }>()!.c;
const workers = () => fake.created.filter((instance: FakeInstance) => instance.role === 'worker');
const checkers = () => fake.created.filter((instance: FakeInstance) => instance.role === 'verifier');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async (passes = 4) => { for (let index = 0; index < passes; index += 1) { coordinator.requestPump(); await sleep(25); } };

/** Nothing was written and nothing started: the whole of a refusal. */
function expectNothingWritten(): void {
  for (const name of ['plan_queue_runs', 'plan_queue_items', 'plan_queue_linear_tickets', 'spare_time_claims', 'spare_time_outbox']) expect(count(name), name).toBe(0);
  expect(fake.created).toHaveLength(0);
}

async function liveTicket(identifier = 'ORC-12'): Promise<LiveTicket> {
  const read = await fixture.liveRead(identifier);
  if (read.kind !== 'ticket') throw new Error('the fixture ticket is gone');
  return read.ticket;
}

async function inputFor(over: Partial<SpareTimeRunInput> = {}): Promise<SpareTimeRunInput> {
  return {
    identifier: 'ORC-12', linearId: ORC12.uuid, ticket: await liveTicket(), folder: repo, provider: 'claude', accountProfileId: ACCOUNT,
    claim: { accountLabel: LABEL }, ...over,
  };
}

const sources = (over: Partial<SpareTimeRunSources> = {}): SpareTimeRunSources => ({ ...fixture.sources(), claims, ...over });
const start = async (over: Partial<SpareTimeRunInput> = {}, over2: Partial<SpareTimeRunSources> = {}) => coordinator.startSpareTimeRun(await inputFor(over), sources(over2));

beforeEach(async () => {
  void machineGates;
  defineDefaultScripts();
  fake.scripts.worker = build;
  fake.scripts.verifier = pass;
  fixture = await LinearFixture.start([ORC12], repo);
  fixture.rules = [{ ...ownTeam('team-orc'), readyStatus: READY }];
  tableOver.make = () => new PlanQueueLinearTicketStore(driver);
  _resetLinearTicketGuardForTesting();
  _setLinearTicketReadForTesting(fixture.liveRead);
  dataDir = mkdtempSync(join(tmpdir(), 'spare-time-run-data-'));
  _setPlanQueueDataDirForTesting(dataDir);
  _setLinearProviderPolicyForTesting(new LinearProviderPolicy({
    readTeams: () => fixture.rules,
    teamsOfRun: (runId) => table().teamsOfRun(runId).map(({ teamId, identifier }) => ({ teamId, teamKey: identifier.slice(0, identifier.lastIndexOf('-')) })),
  }));
  outbox = new SpareTimeOutboxStore(driver);
  claims = new SpareTimeClaimStore(driver, outbox);
  setPoolProfiles([poolAccount(ACCOUNT, 'claude'), poolAccount('acct-b', 'claude'), poolAccount('pro-1', 'codex')]);
});

afterEach(async () => {
  setSpareTimeChangeHandler(null);
  tableOver.make = null;
  connection.reason = null;
  _setLinearTicketReadForTesting(null);
  _setLinearProviderPolicyForTesting(null);
  _setPlanQueueDataDirForTesting(null);
  rmSync(dataDir, { recursive: true, force: true });
  await fixture.close();
});

describe('what a spare-time run writes', { timeout: 60_000 }, () => {
  it('writes the run, its one job, the ticket row, the claim and the claim\'s two Linear writes, with no owner', async () => {
    fake.scripts.worker = never;
    const ticket = await liveTicket();
    const result = await start({ ticket });

    const run = store.getRun(result.run.id)!;
    expect(run).toMatchObject({ kind: 'tickets', parentInstanceId: 'spare-time', parentHistoryThreadId: null, workspaceCwd: repo, status: 'running', workerProvider: 'claude' });
    expect(run.config).toMatchObject({ keepOnThisMac: true, baseBranch: 'main' });
    // The hash is pinned in the run, exactly as the page path pins a preview's hash, and the config holds no text.
    expect(run.config.linear).toEqual({
      projects: [{ projectId: 'project-1', teamId: 'team-orc' }], previewLoadedAt: expect.any(Number), spareTime: true,
      tickets: [{ linearId: 'uuid-12', identifier: 'ORC-12', previewHash: ticket.hash }],
    });
    expect(JSON.stringify(run.config)).not.toContain('The button does nothing.');
    // No session owns it: the starting-session route is not recorded.
    expect(run.config.startingSessionRoute).toBeUndefined();

    const [item, ...others] = store.listItems(run.id);
    expect(others).toEqual([]);
    expect(item).toMatchObject({ sourceRef: 'linear:uuid-12', sourceKind: 'linear' });
    expect(table().get(item.id)).toMatchObject({
      identifier: 'ORC-12', address: 'https://linear.example.test/issue/ORC-12', teamId: 'team-orc', projectId: 'project-1',
      approvedTitle: ticket.title, approvedHash: ticket.hash, approvedText: expect.objectContaining({ description: 'The button does nothing.' }), claimedAt: null,
    });

    const claim = claims.forItem(item.id)!;
    expect(claim).toMatchObject({
      linearId: 'uuid-12', identifier: 'ORC-12', attempt: 1, teamId: 'team-orc', projectId: 'project-1', priority: 2, provider: 'claude', accountProfileId: ACCOUNT,
      runId: run.id, itemId: item.id, state: 'running', lastSetStatusId: STARTED_ID, claimedAt: run.startedAt,
    });
    const rows = outbox.listForTicket('uuid-12');
    expect(rows.map((row) => [row.op, row.state])).toEqual([['move', 'pending'], ['comment', 'pending']]);
    expect(rows[0]).toMatchObject({ targetStatusId: STARTED_ID, allowedStatusIds: [READY.id], teamId: 'team-orc' });
    expect(rows[1].commentText).toContain(`spare usage on ${LABEL}`);
    expect(result).toMatchObject({ excluded: [], routingSetAside: [], accountNotes: [] });
  });

  it('writes the run, the job, the ticket row, the claim and the outbox rows together, or none of them', async () => {
    const failing = { claimTicket: () => { throw new Error('claim table broke'); } } as unknown as SpareTimeRunSources['claims'];
    await expect(start({}, { claims: failing })).rejects.toThrow('claim table broke');
    expectNothingWritten();
  });
});

describe('a spare-time run starts on exactly the one account', { timeout: 90_000 }, () => {
  it('whatever planQueueRouting holds: the worker config carries the one provider, the account fence and no failover; the checker keeps normal routing', async () => {
    // James's saved routing points somewhere else entirely, with a step-up worker.
    setSavedRouting({ workers: [{ provider: 'codex', accountProfileIds: ['pro-1'] }], verifiers: [], stepUp: { provider: 'cursor' } });
    const { run } = await start();

    expect(run.config.routing).toEqual({ workers: [{ provider: 'claude', accountProfileIds: [ACCOUNT] }], verifiers: [] });
    await waitForRun(run.id, 60_000);

    expect(workers().length).toBeGreaterThan(0);
    for (const worker of workers()) {
      expect(worker.config).toMatchObject({ provider: 'claude', accountRouteOrigin: 'automation', allowedAccountProfileIds: [ACCOUNT], failoverProviders: [] });
    }
    // Checkers stay on normal routing (a different maker than the worker, on its own account); they never fail over either.
    expect(checkers().length).toBeGreaterThan(0);
    for (const checker of checkers()) {
      expect(checker.config).toMatchObject({ accountRouteOrigin: 'verification', failoverProviders: [] });
      expect(checker.config.allowedAccountProfileIds).toBeUndefined();
    }
    expect(store.listItems(run.id)[0].state).toBe('landed');
  });

  it('is not moved by a saved worker choice or a saved step-up', async () => {
    setSavedRouting({ workers: [{ provider: 'claude', accountProfileIds: ['acct-b'] }, { provider: 'codex', accountProfileIds: ['pro-1'] }], verifiers: [], stepUp: { provider: 'codex', accountProfileIds: ['pro-1'] } });
    fake.scripts.worker = never;
    const { run } = await start();

    expect(run.config.routing?.workers).toEqual([{ provider: 'claude', accountProfileIds: [ACCOUNT] }]);
    expect(run.config.routing?.stepUp).toBeUndefined();
    await vi.waitFor(() => expect(workers()).toHaveLength(1), { timeout: 30_000, interval: 25 });
    expect(workers()[0].config).toMatchObject({ provider: 'claude', allowedAccountProfileIds: [ACCOUNT], failoverProviders: [] });
  });
});

describe('every refusal is made before anything is stored', { timeout: 60_000 }, () => {
  it('a client team', async () => {
    fixture.rules = [{ ...ownTeam('team-orc'), ownership: 'client', doneStatus: null }];
    await expect(start()).rejects.toThrow(linearStartClientTeam('ORC-12'));
    expectNothingWritten();
  });

  it('a team that is not set up as his own with a Ready status, or that is not saved at all', async () => {
    fixture.rules = [ownTeam('team-orc')];
    await expect(start()).rejects.toThrow(spareTimeTeamNotSetUp('ORC-12'));
    fixture.rules = [];
    await expect(start()).rejects.toThrow(spareTimeTeamNotSetUp('ORC-12'));
    expectNothingWritten();
  });

  it('a team that is not ready now', async () => {
    fixture.teamOverrides.set('team-orc', { ready: false, reasons: ['A third person joined the team.'] });
    await expect(start()).rejects.toThrow(linearStartTeamNotReady('ORC', ['A third person joined the team.']));
    expectNothingWritten();
  });

  it('an unusable connection', async () => {
    connection.reason = 'Linear work is paused: sign in to "Linear" again in Settings → Connectors.';
    await expect(start({}, { connectionReason: () => connection.reason })).rejects.toThrow('Linear work is paused');
    expectNothingWritten();
  });

  it('a provider the team does not allow', async () => {
    fixture.rules = [{ ...ownTeam('team-orc', ['codex']), readyStatus: READY }];
    await expect(start()).rejects.toThrow('is not allowed to see tickets from the ORC team');
    expectNothingWritten();
  });

  it('an account that cannot be used', async () => {
    setPoolProfiles([poolAccount(ACCOUNT, 'claude', { enabled: false })]);
    await expect(start()).rejects.toThrow('turned off');
    expectNothingWritten();
  });

  it('a folder that is not a git repository, and one that is not on a branch', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'spare-time-not-git-'));
    try {
      await expect(start({ folder: plain })).rejects.toThrow();
      expectNothingWritten();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
    git(['checkout', '-q', '--detach']);
    await expect(start()).rejects.toThrow('is not on a branch');
    expectNothingWritten();
  });

  it('a ticket that is not in a project', async () => {
    const ticket = { ...(await liveTicket()), projectId: null };
    await expect(start({ ticket })).rejects.toThrow(spareTimeNoProject('ORC-12'));
    expectNothingWritten();
  });

  it('a ticket an unfinished job already holds: the second start writes nothing more and names the ticket', async () => {
    fake.scripts.worker = never;
    await start();
    const before = ['plan_queue_runs', 'plan_queue_items', 'plan_queue_linear_tickets', 'spare_time_claims', 'spare_time_outbox'].map(count);

    await expect(start()).rejects.toThrow(linearStartAlreadyInARun(['ORC-12']));
    expect(['plan_queue_runs', 'plan_queue_items', 'plan_queue_linear_tickets', 'spare_time_claims', 'spare_time_outbox'].map(count)).toEqual(before);
    expect(before).toEqual([1, 1, 1, 1, 2]);
  });
});

describe('a spare-time run has no owner', { timeout: 60_000 }, () => {
  it('refuses every session that tries to control it, and still lets the Plan Queue page', async () => {
    fake.scripts.worker = never;
    const { run } = await start();
    const itemId = store.listItems(run.id)[0].id;
    await vi.waitFor(() => expect(workers()).toHaveLength(1), { timeout: 30_000, interval: 25 });
    const agent = fake.addParent().id;

    const runLevel: PlanQueueControlPayload[] = [
      { action: 'adopt', runId: run.id }, { action: 'cancel', runId: run.id }, { action: 'pause', runId: run.id }, { action: 'resume', runId: run.id },
      { action: 'set-routing', runId: run.id, routing: { workers: [{ provider: 'codex' }], verifiers: [] } },
      { action: 'handover', runId: run.id, targetInstanceId: agent }, { action: 'request-handover', runId: run.id },
    ];
    for (const payload of runLevel) {
      await expect(coordinator.control(payload, agent), payload.action).rejects.toThrow(SPARE_TIME_NO_SESSION_CONTROL);
    }
    const itemLevel = ['skip-item', 'resume-item', 'land-anyway', 'retry-landing', 'discard-item', 'restore-discarded', 'recheck-readiness'] as const;
    for (const action of itemLevel) await expect(coordinator.control({ action, itemId }, agent), action).rejects.toThrow();
    for (const action of ['skip-item', 'resume-item', 'retry-landing', 'discard-item', 'restore-discarded', 'recheck-readiness'] as const) {
      await expect(coordinator.control({ action, itemId }, agent), action).rejects.toThrow(SPARE_TIME_NO_SESSION_CONTROL);
    }
    // Nothing moved.
    expect(store.getRun(run.id)).toMatchObject({ status: 'running', parentInstanceId: 'spare-time' });
    expect(store.getItem(itemId)?.state).not.toBe('skipped');

    // The page (no caller) still can, except for routing, which is pinned.
    await expect(coordinator.control({ action: 'set-routing', runId: run.id, routing: { workers: [{ provider: 'codex' }], verifiers: [] } })).rejects.toThrow(SPARE_TIME_NO_REROUTE);
    await coordinator.control({ action: 'pause', runId: run.id });
    expect(store.getRun(run.id)?.status).toBe('paused');
    await coordinator.control({ action: 'resume', runId: run.id });
    expect(store.getRun(run.id)?.status).toBe('running');
    await coordinator.control({ action: 'cancel', runId: run.id });
    expect(store.getRun(run.id)?.status).toBe('cancelled');
  });

  it('is stopped by the service with a cancel named for it, keeping the branch; it will not stop a run James started', async () => {
    fake.scripts.worker = async (instance, message, f) => { build(instance, message, f); await never(instance, message, f); };
    const { run } = await start();
    await vi.waitFor(() => expect(workers()).toHaveLength(1), { timeout: 30_000, interval: 25 });

    await coordinator.stopSpareTimeRun(run.id, 'the ticket changed');
    expect(store.getRun(run.id)?.status).toBe('cancelled');
    const [item] = store.listItems(run.id);
    expect(item.state).toBe('parked');
    expect(item.detail).toContain('Run cancelled by spare-time.');
    expect(item.branchName).toBeTruthy();

    // A run with no spare-time flag is refused, and stays as it was.
    planDoc('2026-01-01-alpha');
    const parent = fake.addParent();
    const normal = await coordinator.startRun({ parentInstanceId: parent.id, kind: 'plans', workspaceCwd: repo });
    await expect(coordinator.stopSpareTimeRun(normal.run.id, 'x')).rejects.toThrow('only stop a spare-time run');
    expect(store.getRun(normal.run.id)?.status).not.toBe('cancelled');
  });
});

describe('a handed-back spare-time job', { timeout: 60_000 }, () => {
  it('cannot be resumed, merged again or landed from the page; approving the ticket again in Linear makes a new run', async () => {
    fake.scripts.worker = async (instance, message, f) => { build(instance, message, f); await never(instance, message, f); };
    const { run } = await start();
    const itemId = store.listItems(run.id)[0].id;
    await vi.waitFor(() => expect(workers()).toHaveLength(1), { timeout: 30_000, interval: 25 });

    // What the service does when it stops a run: the claim is handed back (the ticket goes back to Linear), then the run is stopped.
    claims.recordHandedBack(claims.forItem(itemId)!.id, 'The run was stopped.', { comment: () => 'handed back' }, Date.now());
    await coordinator.stopSpareTimeRun(run.id, 'The run was stopped.');
    expect(store.getItem(itemId)?.state).toBe('parked');

    for (const action of ['resume-item', 'retry-landing', 'land-anyway'] as const) {
      await expect(coordinator.control({ action, itemId }), action).rejects.toThrow(SPARE_TIME_APPROVE_AGAIN);
    }
    expect(store.getItem(itemId)?.state).toBe('parked');
    expect(table().findUnfinishedItem(ORC12.uuid)).toBeUndefined();

    const again = await start();
    expect(again.run.id).not.toBe(run.id);
    expect(claims.latestForTicket(ORC12.uuid)).toMatchObject({ runId: again.run.id, attempt: 2, state: 'running' });
  });
});

describe('a ticket that changes stops the run without asking anyone', { timeout: 60_000 }, () => {
  it('opens no question, starts no session, and tells the service once', async () => {
    const changes: [string, string][] = [];
    setSpareTimeChangeHandler((itemId, kind) => { changes.push([itemId, kind]); });
    // The ticket is read, then edited in Linear before the first session starts.
    const input = await inputFor();
    fixture.edit('ORC-12', { description: EDITED });
    const { run } = await coordinator.startSpareTimeRun(input, sources());
    const item = () => store.listItems(run.id)[0];

    await vi.waitFor(() => expect(changes).toHaveLength(1), { timeout: 30_000, interval: 25 });
    // The service is told before the stop reason is written, so wait for the write instead of a fixed pause, which a loaded machine outruns.
    await vi.waitFor(() => expect(item().detail).toBe(ticketSpareTimeStopSentence('ORC-12')), { timeout: 30_000, interval: 25 });
    await settle(6);

    expect(changes).toEqual([[item().id, 'changed']]);
    expect(workers()).toHaveLength(0);
    expect(checkers()).toHaveLength(0);
    expect(table().get(item().id)).toMatchObject({ openAsk: null, claimedAt: null });
    expect(item().question ?? null).toBeNull();
    expect(item().detail).toBe(ticketSpareTimeStopSentence('ORC-12'));
    expect(JSON.stringify([item().detail, item().question])).not.toContain(EDITED);
  });
});
