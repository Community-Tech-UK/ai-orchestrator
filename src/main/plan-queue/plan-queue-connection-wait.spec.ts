import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { PlanQueueCoordinator } from './plan-queue-coordinator';
import { _setReportRequiredProvidersForTesting, MAX_WORKER_REMINDERS, recordWorkerReport } from './plan-queue-worker-report';
import { _setConnectionProbeForTesting, CONNECTION_RESEND_DELAY_MS, CONNECTION_WAIT_NOTE, MAX_CONNECTION_FAILURES, PlanQueueConnectionWaits } from './plan-queue-connection-wait';
import { CLAUDE_API_ERROR_REPLY } from '../cli/adapters/claude-api-error-reply';
import { QUEUE_WORKER_RETRY_PROMPT } from './plan-queue-turn-retry';
import { FakeComputer } from './remote/queue-job-fake-computer.test-helpers';
import { QueueJobLinkError } from './remote/queue-job-link';
import { RemoteQueueJobs } from './remote/queue-job-remote';
import type { PlanQueueRemoteJob } from './plan-queue.types';
import {
  store, fake, coordinator, planDoc, implement, itemIdOf, pass, triageAllReady, waitForRun, startCoordinator, setFake, setCoordinator,
  FakeInstances, type FakeInstance,
} from './plan-queue-coordinator.test-helpers';

// The stand-ins every coordinator spec installs, and the shared fixture: see the two modules imported above.
vi.mock('./plan-queue-gate-receipts', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withScriptedGates(await original()));
vi.mock('./plan-queue-landing', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withLandingHooks(await original()));
vi.mock('../workspace/git/worktree-integration', async (original) =>
  (await import('./plan-queue-coordinator.test-mocks')).withPromotionHook(await original()));

// 16 December 2026: two workers started as the Mac went to sleep; each turn during a brief maintenance wake said only this,
// and the queue counted it as a turn that ended without a report, spent both reminders and set the jobs aside.
const CONNECTION_ERROR = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
/** The label Claude's adapter puts on a reply Claude Code wrote itself to report a failed API call. */
const CLAUDE_LABEL = { [CLAUDE_API_ERROR_REPLY]: true };

describe('the count of connection failures in a row', () => {
  const waits = new PlanQueueConnectionWaits({} as never, () => undefined);

  it('gives a wait only to a turn cut off by the connection', () => {
    expect(waits.turnEnded('w', true)).toBeInstanceOf(AbortController);
    expect(waits.turnEnded('w', false)).toBeNull();
  });
});

describe('a wait for the internet when the run stops', () => {
  const outcome = { kind: 'turn-complete', lastAssistantOutput: CONNECTION_ERROR } as const;
  let run: { status: string; config: { scheduledWindow?: { endsAt: number } } };
  let sent: string[];
  let waits: PlanQueueConnectionWaits;
  const recover = (wait = waits.turnEnded('w', true)!) => waits.recover({ itemId: 'item', runId: 'run', instanceId: 'w', outcome, owns: () => true, wait });
  beforeEach(() => {
    run = { status: 'running', config: {} };
    sent = [];
    const item = { id: 'item', detail: null };
    waits = new PlanQueueConnectionWaits({
      instances: { getInstance: () => ({ outputBuffer: [{ type: 'user', content: 'do the work' }] }), sendInput: async (_id: string, message: string) => { sent.push(message); } },
      tracker: { isShuttingDown: () => false, beginTurn: () => undefined, turnPrompt: () => 'do the work' },
      getItem: () => item, getRun: () => run, save: (next: unknown) => next,
    } as never, () => undefined);
  });
  afterEach(() => { _setConnectionProbeForTesting(); });

  it('reports no failure for a third turn when the run was paused while the internet check was out', async () => {
    let finishCheck: (up: boolean) => void = () => undefined;
    let hold = false;
    _setConnectionProbeForTesting({
      isReachable: () => hold ? new Promise<boolean>((resolve) => { finishCheck = resolve; }) : Promise.resolve(true),
      sleep: async () => undefined,
    });
    for (let turn = 1; turn < MAX_CONNECTION_FAILURES; turn += 1) expect(await recover()).toBeNull();
    hold = true;
    const third = recover();
    run.status = 'paused';
    finishCheck(true);
    expect(await third).toBeNull();
  });

  it('sends nothing once the run\'s end time has passed, whether the internet was up or came back', async () => {
    run.config = { scheduledWindow: { endsAt: Date.now() - 1000 } };
    _setConnectionProbeForTesting({ isReachable: async () => true, sleep: async () => undefined });
    expect(await recover()).toBeNull();
    let up = false;
    _setConnectionProbeForTesting({ isReachable: async () => up, sleep: async () => { up = true; } });
    expect(await recover()).toBeNull();
    expect(sent).toEqual([]);
  });

  it('ends the wait when the session ends, and leaves another session\'s wait alone', async () => {
    _setConnectionProbeForTesting({
      isReachable: async () => false,
      sleep: (_ms, signal) => new Promise<void>((resolve) => { signal.addEventListener('abort', () => resolve(), { once: true }); }),
    });
    let settled = false;
    const waiting = recover().then((result) => { settled = true; return result; });
    await vi.waitFor(() => expect(waits['waiting'].size).toBe(1));
    waits.sessionEnded('someone-else');
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    waits.sessionEnded('w');
    expect(await waiting).toBeNull();
    expect(sent).toEqual([]);
  });

  // Verifier round 3: the session closed after its turn ended but before the turn's handler had the item lock, so before
  // the wait began; the wait then ran until the internet came back, holding the lock the close needed.
  it('ends a wait whose session ended before the wait began, without checking the internet or sending', async () => {
    let checks = 0;
    _setConnectionProbeForTesting({ isReachable: async () => { checks += 1; return false; }, sleep: async () => undefined });
    const wait = waits.turnEnded('w', true)!;
    waits.sessionEnded('w');
    expect(await recover(wait)).toBeNull();
    expect(checks).toBe(0);
    expect(sent).toEqual([]);
  });
});

// Verifier round 6 (17 December 2026): the internet was up when the turn failed and went during the pause before the resend,
// and the prompt was sent with the internet down.
describe('a resend whose internet goes during the pause before it', () => {
  afterEach(() => { _setConnectionProbeForTesting(); });

  it('checks the internet again after the pause, and waits for it before sending', async () => {
    let up = true;
    const sentWhileUp: boolean[] = [];
    const notes: (string | null)[] = [];
    let item = { id: 'item', detail: null as string | null };
    const waits = new PlanQueueConnectionWaits({
      instances: { getInstance: () => ({ outputBuffer: [{ type: 'user', content: 'do the work' }] }), sendInput: async () => { sentWhileUp.push(up); } },
      tracker: { isShuttingDown: () => false, beginTurn: () => undefined, turnPrompt: () => 'do the work' },
      getItem: () => item, getRun: () => ({ status: 'running', config: {} }),
      save: (next: typeof item) => { notes.push(next.detail); item = next; return next; },
    } as never, () => undefined);
    let polls = 0;
    _setConnectionProbeForTesting({
      isReachable: async () => up,
      // The Mac falls asleep during the pause; the internet is back after two polls.
      sleep: async (ms) => { if (ms === CONNECTION_RESEND_DELAY_MS) up = false; else if (++polls >= 2) up = true; },
    });
    const outcome = { kind: 'turn-complete', lastAssistantOutput: CONNECTION_ERROR } as const;
    expect(await waits.recover({ itemId: 'item', runId: 'run', instanceId: 'w', outcome, owns: () => true, wait: waits.turnEnded('w', true)! })).toBeNull();
    expect(polls).toBe(2);
    expect(notes).toEqual([CONNECTION_WAIT_NOTE, null]);
    expect(sentWhileUp).toEqual([true]);
  });
});

// Verifier, 17 December 2026: a fix round's instruction lost the connection, and the resend searched the transcript for the
// newest `user` message. The live app records the queue's own inputs as `system` messages, so it found and sent the first prompt.
describe('the prompt a resend sends', () => {
  afterEach(() => { _setConnectionProbeForTesting(); });
  const outcome = { kind: 'turn-complete', lastAssistantOutput: CONNECTION_ERROR } as const;
  const waitsFor = (turnPrompt: string | null, sent: string[]) => {
    const item = { id: 'item', detail: null };
    return new PlanQueueConnectionWaits({
      instances: {
        // The live transcript's shape: the first prompt as `user`, the fix round as Harness's own `system` input.
        getInstance: () => ({ outputBuffer: [
          { type: 'user', content: 'original implementation prompt' },
          { type: 'system', content: 'latest fix-round prompt', metadata: { internalInput: { actor: 'harness', source: 'plan-queue' } } },
          { type: 'assistant', content: CONNECTION_ERROR },
        ] }),
        sendInput: async (_id: string, message: string) => { sent.push(message); },
      },
      tracker: { isShuttingDown: () => false, beginTurn: () => undefined, turnPrompt: () => turnPrompt },
      getItem: () => item, getRun: () => ({ status: 'running', config: {} }), save: (next: unknown) => next,
    } as never, () => undefined);
  };

  it('sends the input that started the lost turn, as the tracker kept it', async () => {
    const sent: string[] = [];
    const waits = waitsFor('latest fix-round prompt', sent);
    let up = false;
    _setConnectionProbeForTesting({ isReachable: async () => up, sleep: async () => { up = true; } });
    expect(await waits.recover({ itemId: 'item', runId: 'run', instanceId: 'w', outcome, owns: () => true, wait: waits.turnEnded('w', true)! })).toBeNull();
    expect(sent).toEqual(['latest fix-round prompt']);
  });

  it('sends nothing, and counts the turn as failed, when the input that started it is not known', async () => {
    const sent: string[] = [];
    const waits = waitsFor(null, sent);
    // Down when the turn fails, back at the next check.
    _setConnectionProbeForTesting({ isReachable: (() => { let checks = 0; return async () => ++checks > 1; })(), sleep: async () => undefined });
    const failed = await waits.recover({ itemId: 'item', runId: 'run', instanceId: 'w', outcome, owns: () => true, wait: waits.turnEnded('w', true)! });
    expect(failed?.reason).toContain('could not be found to send again');
    expect(sent).toEqual([]);
  });
});

// Verifier round 2 (17 December 2026): a worker on another computer whose internet was down, while this Mac's was up, was
// sent its turn again after each 15-second pause and set aside on the third, because only this Mac's internet was checked.
describe('a lost turn on another computer', () => {
  const outcome = { kind: 'turn-complete', lastAssistantOutput: CONNECTION_ERROR } as const;
  const PC = { nodeId: 'node-pc', label: 'the Windows PC', branch: 'queue/job', lastExchangedCommit: null, turnStartCommit: null, turnId: null } as PlanQueueRemoteJob;
  let far: FakeComputer;
  let sent: string[];
  let notes: (string | null)[];
  let waits: PlanQueueConnectionWaits;
  const recover = () => waits.recover({ itemId: 'item', runId: 'run', instanceId: 'w', outcome, owns: () => true, wait: waits.turnEnded('w', true)!, remote: PC });
  beforeEach(() => {
    far = new FakeComputer();
    const jobs = new RemoteQueueJobs(far);
    sent = [];
    notes = [];
    let item = { id: 'item', detail: null as string | null };
    waits = new PlanQueueConnectionWaits({
      instances: { sendInput: async (_id: string, message: string) => { sent.push(message); } },
      tracker: { isShuttingDown: () => false, beginTurn: () => undefined, turnPrompt: () => 'do the work' },
      getItem: () => item, getRun: () => ({ status: 'running', config: {} }),
      save: (next: typeof item) => { notes.push(next.detail); item = next; return next; },
      // As PlanQueueRemoteTurns answers it, through the real job calls to the computer.
      remote: { internetReachable: (job: PlanQueueRemoteJob) => jobs.internetReachable({ nodeId: job.nodeId, label: job.label }) },
    } as never, () => undefined);
  });
  afterEach(() => { _setConnectionProbeForTesting(); far.dispose(); });

  it('waits for that computer\'s internet while this Mac\'s is up, and counts no failures meanwhile', async () => {
    let polls = 0;
    // This Mac is online throughout; the computer's internet comes back after two polls of each wait.
    _setConnectionProbeForTesting({ isReachable: async () => true, sleep: async (ms) => { if (ms !== CONNECTION_RESEND_DELAY_MS && ++polls >= 2) far.internetUp = true; } });
    for (let turn = 1; turn <= MAX_CONNECTION_FAILURES; turn += 1) {
      far.internetUp = false; polls = 0;
      expect(await recover()).toBeNull();
    }
    expect(sent).toEqual(Array(MAX_CONNECTION_FAILURES).fill('do the work'));
    expect(notes).toEqual(Array(MAX_CONNECTION_FAILURES).fill([CONNECTION_WAIT_NOTE, null]).flat());
    expect(far.calls.filter(call => call === 'internet').length).toBeGreaterThanOrEqual(MAX_CONNECTION_FAILURES * 3);
    // With the computer online and its turns still failing this way, the count runs as on this Mac.
    for (let turn = 1; turn < MAX_CONNECTION_FAILURES; turn += 1) expect(await recover()).toBeNull();
    expect((await recover())?.reason).toContain('kept failing although the internet is reachable');
  });

  it('waits while the computer is not answering', async () => {
    far.online = false;
    _setConnectionProbeForTesting({ isReachable: async () => true, sleep: async (ms) => { if (ms !== CONNECTION_RESEND_DELAY_MS) far.online = true; } });
    expect(await recover()).toBeNull();
    expect(notes).toEqual([CONNECTION_WAIT_NOTE, null]);
    expect(sent).toEqual(['do the work']);
  });

  // A check of another computer can take 20 seconds, and Pause needs the item lock the wait holds meanwhile.
  it('ends a paused wait at once, without waiting for a check that is still out', async () => {
    let asked = false;
    let ended = false;
    far.internet = () => { asked = true; return new Promise<never>(() => undefined); };
    const waiting = recover().then((result) => { ended = true; return result; });
    await vi.waitFor(() => expect(asked).toBe(true));
    waits.cancel('item');
    await vi.waitFor(() => expect(ended).toBe(true));
    expect(await waiting).toBeNull();
    expect(sent).toEqual([]);
  });

  it('judges by this Mac\'s internet when the computer is too old to answer', async () => {
    far.internet = async () => { throw new QueueJobLinkError('failed', 'the Windows PC could not do that: Unknown method: queue.internet'); };
    let up = false;
    _setConnectionProbeForTesting({ isReachable: async () => up, sleep: async () => { up = true; } });
    expect(await recover()).toBeNull();
    expect(notes).toEqual([CONNECTION_WAIT_NOTE, null]);
    expect(sent).toEqual(['do the work']);
  });
});

describe('PlanQueueCoordinator — a turn that only reports a lost connection', { timeout: 30_000 }, () => {
  const REPORT_ARGS = { summary: 'Built it.', as_built: 'Edited the feature file.', checks_run: [{ command: 'npm run lint', exitCode: 0 }], deferred_checks: [], follow_ups: [] };
  const worker = () => fake.created.filter((i) => i.role === 'worker').at(-1)!;
  const workerInputs = () => fake.inputs.filter((m) => m.instanceId === worker().id).map((m) => m.message);
  const lostConnection = (instance: FakeInstance, _message: string, source: FakeInstances): void => { source.say(instance, CONNECTION_ERROR, CLAUDE_LABEL); source.setStatus(instance, 'idle'); };
  const reportAfter = (instance: FakeInstance, message: string, source: FakeInstances): void => {
    implement(instance, message, source);
    recordWorkerReport(coordinator, instance.id, { item_id: itemIdOf(instance), ...REPORT_ARGS });
  };

  /** The internet: down for `downPolls` checks (a number of polls, however long they took), then up. */
  let reachable: boolean;
  let polls: number;
  let downPolls: number;
  beforeEach(() => {
    reachable = true; polls = 0; downPolls = 0;
    PlanQueueCoordinator._resetForTesting();
    _setReportRequiredProvidersForTesting(new Set(['claude']));
    setFake(new FakeInstances());
    fake.scripts.triage = triageAllReady;
    fake.scripts.worker = implement;
    fake.scripts.verifier = pass;
    setCoordinator(startCoordinator(fake));
    _setConnectionProbeForTesting({
      isReachable: async () => reachable,
      sleep: async () => { polls += 1; if (!reachable && polls >= downPolls) reachable = true; },
    });
  });
  afterEach(() => { _setConnectionProbeForTesting(); });
  const startPlan = async (stem: string) => {
    planDoc(stem);
    const { run } = await coordinator.startRun({ parentInstanceId: fake.addParent().id, kind: 'plans' });
    return run;
  };

  it('waits for the network, then sends the same prompt again without using a reminder', async () => {
    let turns = 0;
    fake.scripts.worker = (instance, message, source) => {
      turns += 1;
      if (turns === 1) { reachable = false; downPolls = 3; lostConnection(instance, message, source); return; }
      reportAfter(instance, message, source);
    };
    const run = await startPlan('2026-01-01-worker-asleep');
    await waitForRun(run.id);
    const first = worker().config.initialPrompt!;
    expect(workerInputs()).toEqual([first]);
    expect(polls).toBeGreaterThanOrEqual(3);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed', erroredRounds: 0 });
    expect(fake.created.filter((i) => i.role === 'worker')).toHaveLength(1);
  });

  it('keeps waiting however long the network is down, and then carries on', async () => {
    let turns = 0;
    fake.scripts.worker = (instance, message, source) => {
      turns += 1;
      if (turns === 1) { reachable = false; downPolls = 500; lostConnection(instance, message, source); return; }
      reportAfter(instance, message, source);
    };
    const run = await startPlan('2026-01-01-worker-long-sleep');
    await waitForRun(run.id);
    expect(polls).toBeGreaterThanOrEqual(500);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed' });
  });

  it('shows the job as waiting for the internet, and Pause ends that wait without sending anything', async () => {
    reachable = false; downPolls = Number.POSITIVE_INFINITY;
    let resolveSleep: () => void = () => undefined;
    _setConnectionProbeForTesting({
      isReachable: async () => reachable,
      sleep: (_ms, signal) => new Promise<void>((resolve) => { resolveSleep = resolve; signal.addEventListener('abort', () => resolve(), { once: true }); }),
    });
    fake.scripts.worker = lostConnection;
    const run = await startPlan('2026-01-01-worker-paused-offline');
    const itemId = store.listItems(run.id)[0].id;
    await vi.waitFor(() => expect(store.getItem(itemId)?.detail).toBe(CONNECTION_WAIT_NOTE), { timeout: 15_000, interval: 25 });
    expect(store.getItem(itemId)).toMatchObject({ state: 'working', parkReason: null });
    const inputsBefore = fake.inputs.length;
    await coordinator.control({ action: 'pause', runId: run.id });
    await coordinator._whenSettledForTesting();
    resolveSleep();
    expect(fake.inputs).toHaveLength(inputsBefore);
    expect(store.getItem(itemId)).toMatchObject({ parkReason: null });
    expect(store.getItem(itemId)!.state).not.toBe('parked');
    expect(store.getItem(itemId)!.detail).not.toBe(CONNECTION_WAIT_NOTE);
  });

  it('ends the wait when the worker session is closed during an outage, so the closed session is handled', async () => {
    reachable = false; downPolls = Number.POSITIVE_INFINITY;
    _setConnectionProbeForTesting({
      isReachable: async () => reachable,
      sleep: (_ms, signal) => new Promise<void>((resolve) => { signal.addEventListener('abort', () => resolve(), { once: true }); }),
    });
    fake.scripts.worker = lostConnection;
    const run = await startPlan('2026-01-01-worker-closed-offline');
    const itemId = store.listItems(run.id)[0].id;
    await vi.waitFor(() => expect(store.getItem(itemId)?.detail).toBe(CONNECTION_WAIT_NOTE), { timeout: 15_000, interval: 25 });
    coordinator.noteUserClosing([worker().id], 'one');
    await fake.terminateInstance(worker().id);
    await vi.waitFor(() => expect(store.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'cancelled' }), { timeout: 15_000, interval: 25 });
    expect(store.getItem(itemId)!.detail).not.toBe(CONNECTION_WAIT_NOTE);
  });

  // Verifier round 3: the same ordering in the running queue. The worker's offline turn has reached its handler, which is
  // waiting for the item lock, when James closes the session.
  it('handles a session closed after its offline turn ended but before that turn\'s wait began', async () => {
    reachable = false; downPolls = Number.POSITIVE_INFINITY;
    _setConnectionProbeForTesting({
      isReachable: async () => reachable,
      sleep: (_ms, signal) => new Promise<void>((resolve) => { signal.addEventListener('abort', () => resolve(), { once: true }); }),
    });
    fake.scripts.worker = lostConnection;
    const flow = coordinator['requireFlow']();
    const handle = flow.onWorkerOutcome.bind(flow);
    let closed = false;
    vi.spyOn(flow, 'onWorkerOutcome').mockImplementation((instanceId, outcome) => {
      const handled = handle(instanceId, outcome);
      if (outcome.kind === 'turn-complete' && !closed) {
        closed = true;
        coordinator.noteUserClosing([instanceId], 'one');
        void fake.terminateInstance(instanceId);
      }
      return handled;
    });
    const run = await startPlan('2026-01-01-worker-closed-before-wait');
    const itemId = store.listItems(run.id)[0].id;
    await vi.waitFor(() => expect(store.getItem(itemId)).toMatchObject({ state: 'parked', parkReason: 'cancelled' }), { timeout: 15_000, interval: 25 });
    expect(closed).toBe(true);
    expect(store.getItem(itemId)!.detail).not.toBe(CONNECTION_WAIT_NOTE);
  });

  // LT-1385 (16 December 2026 live check): the worker had run its first commands when the connection went, and the queue
  // sent reminder 1 of 2 while still offline.
  it('waits for the network when a worker loses it part way through its commands, with no reminder', async () => {
    let turns = 0;
    fake.scripts.worker = (instance, message, source) => {
      turns += 1;
      if (turns === 1) {
        source.say(instance, 'Reading the plan and running the tests.');
        source.useTool(instance, 'bash-1');
        source.useTool(instance, 'bash-2');
        reachable = false; downPolls = 3;
        lostConnection(instance, message, source); return;
      }
      reportAfter(instance, message, source);
    };
    const run = await startPlan('2026-01-01-worker-cut-off-mid-work');
    await waitForRun(run.id);
    expect(workerInputs()).toEqual([worker().config.initialPrompt!]);
    expect(polls).toBeGreaterThanOrEqual(3);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed', erroredRounds: 0 });
  });

  // Verifier, 17 December 2026: the fake recorded every send as `user`, which hid that the live app records the queue's own
  // inputs as `system` messages; a fix round's lost turn was then answered with the first prompt again.
  it('sends a fix round\'s instruction again, not the first prompt, when the fix round loses the connection', async () => {
    let checks = 0;
    fake.scripts.verifier = (instance) => {
      checks += 1;
      if (checks > 1) { pass(instance, '', fake); return; }
      coordinator.reportVerdict(instance.id, {
        item_id: itemIdOf(instance), verdict: 'FAIL', gates_run: [], document_complete: false, need_james: [], not_checked: [],
        findings: [{ severity: 'high', confidence: 90, summary: 'The retry path never resets the attempt counter.' }],
      });
    };
    let turns = 0;
    fake.scripts.worker = (instance, message, source) => {
      turns += 1;
      if (turns === 2) { reachable = false; downPolls = 2; lostConnection(instance, message, source); return; }
      reportAfter(instance, message, source);
    };
    const run = await startPlan('2026-01-01-worker-fix-round-offline');
    await waitForRun(run.id);
    expect(fake.created.filter((i) => i.role === 'worker')).toHaveLength(1);
    const [fixRound, resent, ...rest] = workerInputs();
    expect(fixRound).toContain('The retry path never resets the attempt counter.');
    expect(resent).toBe(fixRound);
    expect(rest).toEqual([]);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed' });
  });

  it('carries on to checking when the worker reported before it lost the connection', async () => {
    fake.scripts.worker = (instance, message, source) => {
      reportAfter(instance, message, source);
      source.useTool(instance, 'report');
      lostConnection(instance, message, source);
    };
    const run = await startPlan('2026-01-01-worker-reported-then-cut-off');
    await waitForRun(run.id);
    expect(workerInputs()).toEqual([]);
    expect(polls).toBe(0);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed' });
  });

  // Verifier round 5: with `transport closed` in the reason, the generic retry for a turn that failed by itself took over at the
  // limit, sent its nudge and kept the job working.
  it.each([
    ['Claude\'s message', CONNECTION_ERROR],
    ['a wording the generic retry also matches', 'Error: [unavailable] transport closed'],
  ])('sets the job aside naming the connection when the internet is reachable and turns still fail this way (%s)', async (_label, said) => {
    fake.scripts.worker = (instance, _message, source) => { source.say(instance, said, CLAUDE_LABEL); source.setStatus(instance, 'idle'); };
    const run = await startPlan('2026-01-01-worker-flaky-provider');
    await waitForRun(run.id);
    const item = store.listItems(run.id)[0];
    expect(item).toMatchObject({ state: 'parked', parkReason: 'worker-error' });
    expect(item.detail).toContain('kept failing although the internet is reachable');
    expect(item.detail).not.toContain('without reporting');
    // The first turn plus one resend for each failure short of the last.
    expect(workerInputs()).toHaveLength(MAX_CONNECTION_FAILURES - 1);
    expect(workerInputs().some((message) => message.startsWith('Plan Queue reminder'))).toBe(false);
    expect(workerInputs()).not.toContain(QUEUE_WORKER_RETRY_PROMPT);
  });

  // Verifier rounds 5 and 6: a worker ran a command and then wrote about the network error it had fixed; the queue waited and
  // resent its prompt instead of reminding it. Only Claude's own label makes a reply a lost connection, whatever it says.
  it.each([
    'Error: connection reset was being swallowed by the retry wrapper, now rethrown.',
    'Error: connection reset. Regression tests pass.',
    'Error: connection reset swallowed by retry wrapper; rethrown.',
    CONNECTION_ERROR,
  ])('reminds a worker that ends on its own words about a network error after a command, as for any missing report (%s)', async (said) => {
    fake.scripts.worker = (instance, _message, source) => {
      source.useTool(instance, `edit-${fake.inputs.length}`);
      source.say(instance, said);
      source.setStatus(instance, 'idle');
    };
    const run = await startPlan('2026-01-01-worker-network-prose');
    await waitForRun(run.id);
    expect(workerInputs().map((message) => message.split(':')[0])).toEqual(['Plan Queue reminder 1 of 2', 'Plan Queue reminder 2 of 2']);
    expect(polls).toBe(0);
    expect(store.listItems(run.id)[0].detail).toContain('without reporting its work ready, after 2 reminders');
  });

  it('counts failures in a row, so an answer in between starts the count again', async () => {
    let turns = 0;
    fake.scripts.worker = (instance, message, source) => {
      turns += 1;
      // Two lost turns, a real turn that ends without its report (a reminder), two more lost turns, then the report.
      if ([1, 2, 4, 5].includes(turns)) { lostConnection(instance, message, source); return; }
      if (turns === 6) { reportAfter(instance, message, source); return; }
    };
    const run = await startPlan('2026-01-01-worker-intermittent');
    await waitForRun(run.id);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed' });
    // One reminder was needed, and sent three times in all: once, and again for each of the two turns that lost the connection.
    expect(workerInputs().filter((message) => message.startsWith('Plan Queue reminder')).map((message) => message.split(':')[0]))
      .toEqual(['Plan Queue reminder 1 of 2', 'Plan Queue reminder 1 of 2', 'Plan Queue reminder 1 of 2']);
  });

  it('treats a turn that gave a real answer and then hit a connection error as an answer, not a lost connection', async () => {
    fake.scripts.worker = (instance, _message, source) => {
      source.say(instance, 'I finished the change and updated the plan, but have not sent the report yet.');
      source.say(instance, CONNECTION_ERROR, CLAUDE_LABEL);
      source.setStatus(instance, 'idle');
    };
    const run = await startPlan('2026-01-01-worker-answer-then-error');
    await waitForRun(run.id);
    expect(workerInputs().map((message) => message.split(':')[0])).toEqual(['Plan Queue reminder 1 of 2', 'Plan Queue reminder 2 of 2']);
    expect(polls).toBe(0);
    expect(store.listItems(run.id)[0].detail).toContain('without reporting its work ready, after 2 reminders');
  });

  it('does not count a turn lost while the internet was down towards the failures with it reachable', async () => {
    let turns = 0;
    fake.scripts.worker = (instance, message, source) => {
      turns += 1;
      // Two failures with the internet up, one while it is down, one more with it up: only one failure in a row by then.
      if (turns === 3) { reachable = false; downPolls = polls + 1; }
      if (turns <= 4) { lostConnection(instance, message, source); return; }
      reportAfter(instance, message, source);
    };
    const run = await startPlan('2026-01-01-worker-offline-between');
    await waitForRun(run.id);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed' });
    expect(turns).toBe(5);
  });

  it('sets nothing aside when Pause arrives while the internet check is still out', async () => {
    let turns = 0;
    let held = false;
    let finishCheck: (up: boolean) => void = () => undefined;
    _setConnectionProbeForTesting({
      // The third failed turn is the one that would use up the patience; its first check is held until Pause has been pressed.
      isReachable: () => {
        if (turns < MAX_CONNECTION_FAILURES || held) return Promise.resolve(true);
        held = true;
        return new Promise<boolean>((resolve) => { finishCheck = resolve; });
      },
      sleep: async () => undefined,
    });
    fake.scripts.worker = (instance, message, source) => { turns += 1; lostConnection(instance, message, source); };
    const run = await startPlan('2026-01-01-worker-paused-mid-check');
    const itemId = store.listItems(run.id)[0].id;
    await vi.waitFor(() => expect(held).toBe(true), { timeout: 15_000, interval: 25 });
    const inputsBefore = fake.inputs.length;
    // Pause waits for the job's turn handler, which is waiting on the check, so the check finishes once Pause has been pressed.
    const paused = coordinator.control({ action: 'pause', runId: run.id });
    await vi.waitFor(() => expect(store.getRun(run.id)?.status).toBe('paused'), { timeout: 15_000, interval: 25 });
    finishCheck(true);
    await paused;
    await coordinator._whenSettledForTesting();
    expect(fake.inputs).toHaveLength(inputsBefore);
    expect(store.getItem(itemId)).toMatchObject({ parkReason: null });
    expect(store.getItem(itemId)!.state).not.toBe('parked');
  });

  // Verifier, 17 December 2026: the run was cancelled while the worker was closing after its third lost connection, and the
  // job was recorded as a worker error.
  it.each([
    ['cancel', { state: 'parked', parkReason: 'cancelled' }],
    ['pause', { state: 'queued', parkReason: null }],
  ] as const)('does not set a job aside as a worker error when %s arrives while its worker is closing at the connection limit', async (action, expected) => {
    fake.scripts.worker = lostConnection;
    let finishClosing: () => void = () => undefined;
    const closingHeld = new Promise<void>((resolve) => { finishClosing = resolve; });
    let closing = false;
    const terminate = fake.terminateInstance.bind(fake);
    vi.spyOn(fake, 'terminateInstance').mockImplementation(async (instanceId) => {
      if (fake.created.some((i) => i.id === instanceId && i.role === 'worker')) { closing = true; await closingHeld; }
      await terminate(instanceId);
    });
    const run = await startPlan(`2026-01-01-worker-${action}-while-closing`);
    const itemId = store.listItems(run.id)[0].id;
    await vi.waitFor(() => expect(closing).toBe(true), { timeout: 15_000, interval: 25 });
    const controlled = coordinator.control({ action, runId: run.id });
    await vi.waitFor(() => expect(store.getRun(run.id)?.status).toBe('paused'), { timeout: 15_000, interval: 25 });
    finishClosing();
    await controlled;
    await coordinator._whenSettledForTesting();
    expect(store.getItem(itemId)).toMatchObject(expected);
  });

  it('still reminds a worker whose turn ends without a report twice, then counts the turn as failed', async () => {
    fake.scripts.worker = (instance, _message, source) => { source.say(instance, 'I read how ENOTFOUND is handled; the plan needs no change there.'); source.setStatus(instance, 'idle'); };
    const run = await startPlan('2026-01-01-worker-no-report');
    await waitForRun(run.id);
    expect(workerInputs().map((message) => message.split(':')[0])).toEqual(['Plan Queue reminder 1 of 2', 'Plan Queue reminder 2 of 2']);
    expect(MAX_WORKER_REMINDERS).toBe(2);
    const item = store.listItems(run.id)[0];
    expect(item).toMatchObject({ state: 'parked', parkReason: 'worker-error' });
    expect(item.detail).toContain('without reporting its work ready, after 2 reminders');
    expect(polls).toBe(0);
  });

  it('waits for the network when a checker\'s turn is only a connection failure, then asks it again', async () => {
    let turns = 0;
    fake.scripts.worker = reportAfter;
    fake.scripts.verifier = (instance, message, source) => {
      turns += 1;
      if (turns === 1) { reachable = false; downPolls = 2; lostConnection(instance, message, source); return; }
      pass(instance, message, source);
    };
    const run = await startPlan('2026-01-01-checker-asleep');
    await waitForRun(run.id);
    const verifier = fake.created.find((i) => i.role === 'verifier')!;
    expect(fake.inputs.filter((m) => m.instanceId === verifier.id).map((m) => m.message)).toEqual([verifier.config.initialPrompt]);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed', erroredRounds: 0 });
    expect(fake.created.filter((i) => i.role === 'verifier')).toHaveLength(1);
  });

  it('takes a checker\'s verdict when it gave one before it lost the connection', async () => {
    fake.scripts.worker = reportAfter;
    fake.scripts.verifier = (instance, message, source) => {
      pass(instance, message, source);
      source.useTool(instance, 'verdict');
      lostConnection(instance, message, source);
    };
    const run = await startPlan('2026-01-01-checker-verdict-then-cut-off');
    await waitForRun(run.id);
    const verifier = fake.created.find((i) => i.role === 'verifier')!;
    expect(fake.inputs.filter((m) => m.instanceId === verifier.id)).toEqual([]);
    expect(polls).toBe(0);
    expect(store.listItems(run.id)[0]).toMatchObject({ state: 'landed' });
  });

  // Verifier round 6 (17 December 2026): at the limit the checker was replaced, and the new one started the count again.
  it('sets a job aside for its checker, naming the connection, when its turns keep failing with the internet reachable', async () => {
    fake.scripts.worker = reportAfter;
    fake.scripts.verifier = lostConnection;
    const run = await startPlan('2026-01-01-checker-flaky-provider');
    await waitForRun(run.id);
    const item = store.listItems(run.id)[0];
    expect(item).toMatchObject({ state: 'parked', parkReason: 'verifier-unreliable', erroredRounds: 0 });
    expect(item.detail).toContain('kept failing although the internet is reachable');
    expect(item.detail).not.toContain('without reporting a verdict');
    expect(fake.created.filter((i) => i.role === 'verifier')).toHaveLength(1);
    const verifier = fake.created.find((i) => i.role === 'verifier')!;
    expect(fake.inputs.filter((m) => m.instanceId === verifier.id)).toHaveLength(MAX_CONNECTION_FAILURES - 1);
  });
});
