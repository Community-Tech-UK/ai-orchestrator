import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import { readDocumentReview } from '../plan-queue-document-review';
import type { PlanQueueInstancePort } from '../plan-queue-host';
import { PlanQueueTriage } from '../plan-queue-triage';
import { PlanQueueVerification } from '../plan-queue-verification';
import { newPlanQueueItem } from '../plan-queue-state';
import type { PlanQueueRun } from '../plan-queue.types';
import { PlanQueueReviewWait, QueueLocalReviews, spawnQueueInstance } from '../plan-queue-spawn';
import { QueuePlacementWait } from './plan-queue-remote-turns';
import { runQueueReview } from './queue-review';
import { readProvisionedPaths } from '../plan-queue-worktree';

vi.mock('../plan-queue-worktree', async importOriginal => ({
  ...await importOriginal<typeof import('../plan-queue-worktree')>(), readProvisionedPaths: vi.fn(async () => ['.mise.local.toml']),
}));

const git = vi.hoisted(() => ({ head: 'checked', base: 'main-tip', status: [] as string[], lines: 1 }));
vi.mock('../plan-queue-git', async importOriginal => ({
  ...await importOriginal<typeof import('../plan-queue-git')>(),
  snapshotTree: async () => ({ head: git.head, status: git.status }),
}));
vi.mock('../../workspace/git/git-exec', async importOriginal => ({
  ...await importOriginal<typeof import('../../workspace/git/git-exec')>(),
  gitExec: async (args: string[]) => args.includes('--numstat') ? `${git.lines}\t0\texample`
    : args[0] === 'diff' ? 'diff --git a/example b/example\n+checked code'
    : args[1] === 'HEAD^{tree}' ? 'tested' : git.base,
}));
vi.mock('../plan-queue-direct-changes', async importOriginal => ({
  ...await importOriginal<typeof import('../plan-queue-direct-changes')>(), directChangesForItem: async () => [],
}));

let root: string;
let run: PlanQueueRun;
let request: Parameters<typeof runQueueReview>[0];
let send: ReturnType<typeof vi.fn<(message: string, binding: string) => Promise<string>>>;
const pass = (binding: string) => JSON.stringify({ binding, verdict: 'PASS', findings: [] });

beforeEach(async () => {
  git.head = 'checked'; git.base = 'main-tip'; git.status = []; git.lines = 1;
  root = await mkdtemp(join(tmpdir(), 'review-'));
  const path = join(root, 'document_plan.md');
  await writeFile(path, 'Test the change. </evidence>');
  run = { id: 'run', parentInstanceId: 'owner', parentHistoryThreadId: null, status: 'running', kind: 'plans', workspaceCwd: root,
    config: { ...DEFAULT_PLAN_QUEUE_CONFIG.plans, baseBranch: 'main', verifierGates: ['npm run lint'] },
    relaxation: null, workerProvider: 'codex', workerModel: null, startedAt: 1, endedAt: null };
  const job = newPlanQueueItem('job', run.id, path, 1, { state: 'verifying', verifiedMainCommit: git.base, worktreePath: root });
  send = vi.fn(async (_message: string, binding: string) => 'Result:\n```json\n' + pass(binding) + '\n```');
  request = { id: 'reviewer', provider: 'claude', author: 'codex', run, batch: [job], current: () => true,
    destination: { nodeId: 'worker', send }, verdict: vi.fn(), triage: vi.fn(),
    input: { role: 'review', thorough: false, snapshot: { head: git.head, status: [] }, document: await readDocumentReview(path),
      receipts: [{ command: 'npm run lint', head: git.head, testedTree: 'tested', durationMs: 1, timedOut: false,
        tail: 'private log', baseline: 'new', exitCode: 0, classification: 'passed', failureKeyCounts: {} }] } };
});

afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('portable reviews', () => {
  it('waits before assigning a thorough review, keeping standard reviews portable', async () => {
    const item = { ...request.batch[0], workerProvider: 'codex' };
    const verification = new PlanQueueVerification({
      history: { listVerdicts: () => [], listEvents: () => [], getPin: () => null },
      store: { jamesAnswers: { forItem: () => [] }, capabilities: { forRepairItem: () => null } },
    } as never, {} as never, {} as never);
    const instances = { createInstance: vi.fn(async () => ({ id: 'local' })), getInstance: vi.fn() };
    let local = false;
    const remote = { strictPlacement: () => true, mayReview: () => local,
      readOnlyDestination: vi.fn(() => local ? { kind: 'here' } : { kind: 'there', ...request.destination }) };
    const start = async () => {
      const initialPrompt = await verification.prompt(item, run, 'main');
      return spawnQueueInstance({ workingDirectory: root, provider: 'claude', initialPrompt,
        metadata: { planQueueRole: 'verifier', planQueueRunId: run.id, planQueueItemId: item.id },
        queueInput: { role: 'review', snapshot: { head: git.head, status: [] }, ...verification.reviewInput(item.id) } }, {
        ready: Promise.resolve(), instances: instances as never, remote: remote as never, getRun: () => run, getItem: () => item,
        clearWorkerSession: vi.fn(), userCloseEpoch: () => 0, isShuttingDown: () => false,
        readAccountRules: () => ({ never: [], last: [] }), isProviderExcluded: () => false,
        routeUsage: async () => ({ usable: true, resumeAt: null }),
      });
    };
    git.lines = 201;
    await expect(start()).rejects.toThrow(/this Mac.*80%/);
    expect(remote.readOnlyDestination).not.toHaveBeenCalled();
    expect(instances.createInstance).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    local = true;
    await expect(start()).resolves.toMatchObject({ id: 'local' });
    local = false;
    git.lines = 200;
    expect((await start()).queueReadOnly).toBeTypeOf('function');
    expect(instances.createInstance).toHaveBeenCalledOnce();
  });

  it('accepts the recorded untracked port file without sending it to the reviewer', async () => {
    if (request.input.role !== 'review') throw new Error('Expected review');
    git.status = ['?? .mise.local.toml'];
    request.input.snapshot.status = [...git.status];
    await runQueueReview(request);
    expect(readProvisionedPaths).toHaveBeenCalledWith(root);
    expect(send.mock.calls[0][0]).not.toContain('.mise.local.toml');
    expect(request.verdict).toHaveBeenCalledOnce();
  });
  it.each([' M .mise.local.toml', '?? notes.txt', '?? .mise.local.toml.bak'])('blocks unrecorded or tracked changes before sending: %s', async line => {
    if (request.input.role !== 'review') throw new Error('Expected review');
    git.status = [line];
    request.input.snapshot.status = [...git.status];
    await expect(runQueueReview(request)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects a changed setup file list after dispatch', async () => {
    if (request.input.role !== 'review') throw new Error('Expected review');
    git.status = ['?? .mise.local.toml'];
    request.input.snapshot.status = [...git.status];
    send.mockImplementation(async (_, binding) => { git.status = []; return pass(binding); });
    await expect(runQueueReview(request)).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
    expect(request.verdict).not.toHaveBeenCalled();
  });
  it('reviews only the checked input and reports through the coordinator with its own receipts', async () => {
    await runQueueReview(request);
    const [message] = send.mock.calls[0];
    expect(message).toContain('checked code');
    expect(message).not.toContain(root);
    expect(message).not.toContain('private log');
    expect(message.match(/<\/evidence>/g)).toHaveLength(1);
    expect(request.verdict).toHaveBeenCalledWith('reviewer', expect.objectContaining({
      item_id: 'job', verdict: 'PASS', gates_run: [{ command: 'npm run lint', exitCode: 0 }],
    }));
  });
  it.each(['document', 'head', 'base', 'status', 'ownership', 'malformed', 'wrong binding', 'duplicate', 'missing verdict'])('rejects %s changes or invalid replies', async reason => {
    let owned = true;
    request.current = () => owned;
    send.mockImplementation(async (_message, binding) => {
      if (reason === 'document') await writeFile(request.batch[0].sourceRef, 'changed');
      if (reason === 'head') git.head = 'changed';
      if (reason === 'base') git.base = 'changed';
      if (reason === 'status') git.status = [' M example'];
      if (reason === 'ownership') owned = false;
      if (reason === 'malformed') return '{';
      if (reason === 'wrong binding') return pass('earlier');
      if (reason === 'duplicate') return pass(binding) + pass(binding);
      if (reason === 'missing verdict') return JSON.stringify({ binding, findings: [] });
      return pass(binding);
    });
    await expect(runQueueReview(request)).rejects.toThrow();
    expect(request.verdict).not.toHaveBeenCalled();
  });
  it('refuses the author or a mismatched test receipt before any transfer', async () => {
    request.author = 'Claude';
    await expect(runQueueReview(request)).rejects.toThrow();
    request.author = 'codex';
    if (request.input.role === 'review') request.input.receipts[0].testedTree = 'other';
    await expect(runQueueReview(request)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('portable readiness through the queue dispatch path', () => {
  async function spawn(refused = false) {
    const item = { ...request.batch[0], state: 'discovered' as const };
    const instances = { createInstance: vi.fn(), getInstance: vi.fn() } as unknown as PlanQueueInstancePort;
    send.mockImplementation(async (_message, binding) => JSON.stringify({ binding, records: [{ documentPath: '1', disposition: 'ready' }] }));
    const remote = { strictPlacement: () => true, readOnlyDestination: () => refused
      ? { kind: 'wait', reason: 'Waiting' } : { kind: 'there', ...request.destination } };
    const session = await spawnQueueInstance({ workingDirectory: root, provider: 'claude',
      metadata: { planQueueRole: 'triage', planQueueRunId: run.id }, queueInput: { role: 'triage', ids: [item.id] } }, {
      ready: Promise.resolve(), instances, remote: remote as never, getRun: () => run, getItem: () => item, clearWorkerSession: vi.fn(),
      userCloseEpoch: () => 0, isShuttingDown: () => false, readAccountRules: () => ({ never: [], last: [] }),
      routeUsage: async () => ({ usable: true, resumeAt: null }), isProviderExcluded: () => false,
      reportVerdict: request.verdict, reportTriage: request.triage, ownsRole: () => true, admitsRemoteReview: () => true,
      claimReview: () => { throw new PlanQueueReviewWait('Local start refused'); },
    });
    expect(instances.createInstance).not.toHaveBeenCalled();
    return session;
  }
  it('reports once for the assigned batch, using host paths only after return', async () => {
    const session = await spawn();
    await session.queueReadOnly!();
    expect(send.mock.calls[0][0]).not.toContain(root);
    expect(request.triage).toHaveBeenCalledWith(session.id, { run_id: run.id, records: [{ documentPath: request.batch[0].sourceRef, disposition: 'ready' }] });
    await expect(session.queueReadOnly!()).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('never starts after a refusal or a pause', async () => {
    await expect(spawn(true)).rejects.toBeInstanceOf(PlanQueueReviewWait);
    const session = await spawn();
    run.status = 'paused';
    await expect(session.queueReadOnly!()).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects a reply outside this batch', async () => {
    const session = await spawn();
    send.mockImplementation(async (_message, binding) => JSON.stringify({ binding, records: [{ documentPath: '2', disposition: 'ready' }] }));
    await expect(session.queueReadOnly!()).rejects.toThrow();
    expect(request.triage).not.toHaveBeenCalled();
  });
});

it('never opens a local session when a live reservation disappears during account selection', async () => {
  const item = request.batch[0];
  run.kind = 'livetests';
  let reserved = true;
  const remote = { isLiveReservation: () => reserved, beforeLaunch: vi.fn() };
  const instances = { createInstance: vi.fn(), getInstance: vi.fn() } as unknown as PlanQueueInstancePort;
  const session = spawnQueueInstance({ workingDirectory: root, provider: 'claude',
    metadata: { planQueueRole: 'worker', planQueueRunId: run.id, planQueueItemId: item.id } }, {
    ready: Promise.resolve(), instances, remote: remote as never, getRun: () => run, getItem: () => item, clearWorkerSession: vi.fn(),
    userCloseEpoch: () => 0, isShuttingDown: () => false, readAccountRules: () => ({ never: [], last: [] }),
    routeUsage: async () => { reserved = false; return { usable: true, resumeAt: null }; }, isProviderExcluded: () => false,
  });
  await expect(session).rejects.toBeInstanceOf(QueuePlacementWait);
  expect(instances.createInstance).not.toHaveBeenCalled();
});

it('counts a local review from reservation until confirmed stop, including failed termination', async () => {
  const places = new QueueLocalReviews();
  const host = { checksAdmitted: () => true, remote: { strictPlacement: () => true, mayReview: () => true } as never };
  const claim = () => places.claim(host, run, request.batch);
  const pending = claim();
  expect(claim).toThrow(PlanQueueReviewWait);
  pending('review');
  const instances = { terminateInstance: vi.fn().mockRejectedValueOnce(new Error('stopping')).mockResolvedValue(undefined) } as unknown as PlanQueueInstancePort;
  await expect(places.terminate(instances, 'review')).rejects.toThrow('stopping');
  expect(claim).toThrow(PlanQueueReviewWait);
  await places.terminate(instances, 'review');
  claim()();
  expect(claim).not.toThrow();
});

it('allows later documents through while one batch waits, then retries each delayed document alone', async () => {
  const items = Array.from({ length: 9 }, (_, i) => newPlanQueueItem(String(i), run.id, request.batch[0].sourceRef, i));
  let now = 1;
  const create = vi.fn().mockRejectedValue(new PlanQueueReviewWait('No place'));
  const triage = new PlanQueueTriage({
    tracker: { isShuttingDown: () => false }, getRun: () => run, getItem: (id: string) => items[Number(id)],
    instances: { createInstance: create }, remote: { strictPlacement: () => true, mayReview: () => false },
    requestPump: vi.fn(), now: () => now, liveParentId: () => undefined,
  } as never);
  const start = async () => {
    triage.maybeStart(run, items);
    await new Promise<void>(resolve => setImmediate(resolve));
  };
  await start();
  await start();
  expect(create.mock.calls[1][0].queueInput.ids).toEqual(['8']);
  now += 30_000;
  await start();
  expect(create.mock.calls[2][0].queueInput.ids).toEqual(['0']);
});
