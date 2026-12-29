/**
 * Replays the 2026-09-29 incident: a scheduled automation fired the moment the
 * Mac woke from hibernate, before DNS worked, and every Codex attempt failed
 * with "workspace routing discovery failed". The run must now wait for the
 * network instead of spawning into it, without blocking the caller.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import type { InstanceManager } from '../instance/instance-manager';
import type { NetworkReadyResult } from '../runtime/network-readiness';
import { AutomationStore } from './automation-store';
import type { AutomationAttachmentService } from './automation-attachment-service';
import { AutomationRunner } from './automation-runner';
import { AutomationScheduler } from './automation-scheduler';
import { CatchUpCoordinator } from './catch-up-coordinator';
import { getAutomationEvents, resetAutomationEventsForTesting } from './automation-events';
import { createAutomationNetworkGate, isWaitingForNetwork } from './automation-network-gate';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import { MISSED_WHILE_OFFLINE } from '../../shared/copy/automation-failure-copy';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/ai-orchestrator-test') },
  powerMonitor: new EventEmitter(),
}));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
// The account rules read settings; their own spec covers them.
vi.mock('./automation-account-rules', () => ({ automationAccountPreferences: async () => undefined }));
vi.mock('../channels/channel-manager', () => ({
  getChannelManager: () => ({ getAdapter: vi.fn(), emitResponseSent: vi.fn() }),
}));

const rlmTemplate = useSqliteTemplate((db) => {
  db.pragma('foreign_keys = ON');
  createTables(db);
  createMigrationsTable(db);
  runMigrations(db);
});

function createDb(): SqliteDriver {
  const db = rlmTemplate.open();
  db.pragma('foreign_keys = ON');
  return db;
}

function fakeManager() {
  const manager = Object.assign(new EventEmitter(), {
    createInstance: vi.fn(async () => ({ id: 'instance-1', outputBuffer: [], status: 'working' })),
    getInstance: vi.fn(() => undefined),
  });
  return manager as unknown as InstanceManager & { createInstance: ReturnType<typeof vi.fn> };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('automation network gate (integration)', () => {
  let db: SqliteDriver;
  let store: AutomationStore;
  let online: boolean;
  let networkBack: ReturnType<typeof deferred<NetworkReadyResult>>;

  beforeEach(() => {
    resetAutomationEventsForTesting();
    db = createDb();
    store = new AutomationStore(db, {
      prepare: async () => [],
      replacePrepared: () => undefined,
      listForAutomation: async () => [],
    } as unknown as AutomationAttachmentService);
    online = false;
    networkBack = deferred<NetworkReadyResult>();
  });

  afterEach(() => {
    db.close();
  });

  const gate = () => createAutomationNetworkGate({
    resolver: () => () => Promise.resolve({}),
    probe: async () => online,
    wait: () => networkBack.promise,
  });

  function makeRunner(manager: InstanceManager, fireThreadWakeup = vi.fn(), networkGate = gate()): AutomationRunner {
    const runner = new AutomationRunner(
      store,
      getAutomationEvents(),
      () => Date.now(),
      vi.fn().mockReturnValue({ fireThreadWakeup }),
      3,
      100,
      () => ({ automationDefaultCli: 'auto', automationDefaultModel: '', modelPickerFavorites: [] }),
      () => false,
      networkGate,
    );
    runner.setRetryScheduler(() => undefined);
    runner.initialize(manager);
    return runner;
  }

  async function createAutomation(concurrencyPolicy: 'skip' | 'queue' = 'skip'): Promise<string> {
    const automation = await store.create({
      name: 'Process outreach review instructions',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: 'runOnce',
      concurrencyPolicy,
      action: { prompt: 'Do work', workingDirectory: '/tmp', provider: 'codex' },
    }, 1_000, 100);
    return automation.id;
  }

  it('holds a scheduled fire until DNS works, without blocking the caller', async () => {
    const manager = fakeManager();
    const runner = makeRunner(manager);
    const id = await createAutomation();

    const outcome = await runner.fire(id, { trigger: 'scheduled', scheduledAt: 1_000 });

    expect(outcome.status).toBe('started');
    expect(manager.createInstance).not.toHaveBeenCalled();
    // The run row exists and is running, so concurrency and catch-up see it.
    const runId = outcome.status === 'started' ? outcome.run.id : '';
    expect(store.getRun(runId)?.status).toBe('running');

    online = true;
    networkBack.resolve({ ready: true, waitedMs: 240_000 });
    await vi.waitFor(() => expect(manager.createInstance).toHaveBeenCalledOnce());
  });

  it('does not double-fire when a resume catch-up sweep lands during the wait', async () => {
    const manager = fakeManager();
    const runner = makeRunner(manager);
    const id = await createAutomation();

    await runner.fire(id, { trigger: 'scheduled', scheduledAt: 1_000 });
    const second = await runner.fire(id, { trigger: 'catchUp', scheduledAt: 1_000 });

    expect(second.status).toBe('skipped');
    networkBack.resolve({ ready: true, waitedMs: 1 });
    await vi.waitFor(() => expect(manager.createInstance).toHaveBeenCalledOnce());
  });

  it('records a run that never got a network within its time limit as missed, not failed', async () => {
    vi.useFakeTimers();
    try {
      const manager = fakeManager();
      const runner = makeRunner(manager);
      const id = await createAutomation();
      const outcome = await runner.fire(id, { trigger: 'scheduled', scheduledAt: 1_000 });
      if (outcome.status !== 'started') throw new Error('expected a started run');

      await vi.advanceTimersByTimeAsync(90 * 60_000);
      expect(store.getRun(outcome.run.id)).toMatchObject({ status: 'skipped', error: MISSED_WHILE_OFFLINE });
      expect((await store.get(id))?.consecutiveFailures).toBe(0);

      // The job's own limit still holds: a network that returns later does not start it late.
      online = true;
      networkBack.resolve({ ready: true, waitedMs: 95 * 60_000 });
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.createInstance).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['the first check', 'the wait'])('counts a limit that passes during %s as missed when the network answers before the timer fires', async (during) => {
    vi.useFakeTimers();
    try {
      const firstCheck = deferred<boolean>();
      const manager = fakeManager();
      const runner = makeRunner(manager, undefined, createAutomationNetworkGate({
        resolver: () => () => Promise.resolve({}),
        probe: () => (during === 'the first check' ? firstCheck.promise : Promise.resolve(false)),
        wait: () => networkBack.promise,
      }));
      const id = await createAutomation();
      const fired = runner.fire(id, { trigger: 'scheduled', scheduledAt: 1_000 });
      await vi.advanceTimersByTimeAsync(0);

      // Moves the clock as a sleep does: the overdue timer has not run yet.
      vi.setSystemTime(Date.now() + 91 * 60_000);
      firstCheck.resolve(true);
      networkBack.resolve({ ready: true, waitedMs: 91 * 60_000 });
      const outcome = await fired;
      if (outcome.status !== 'started') throw new Error('expected a started run');
      await vi.waitFor(() => expect(store.getRun(outcome.run.id)).toMatchObject({ status: 'skipped', error: MISSED_WHILE_OFFLINE }));
      expect(manager.createInstance).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('records a run that Resume started while still offline as stopped at its limit, not missed', async () => {
    vi.useFakeTimers();
    try {
      const fireThreadWakeup = vi.fn(() => new Promise<never>(() => undefined));
      const runner = makeRunner(fakeManager(), fireThreadWakeup);
      const automation = await store.create({
        name: 'Carry on the chat',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'runOnce',
        concurrencyPolicy: 'skip',
        destination: { kind: 'thread', instanceId: 'chat-1' },
        action: { prompt: 'Do work', workingDirectory: '/tmp', provider: 'codex' },
      } as Parameters<AutomationStore['create']>[0], 1_000, 100);
      const outcome = await runner.fire(automation.id, { trigger: 'scheduled', scheduledAt: 1_000 });
      if (outcome.status !== 'started') throw new Error('expected a started run');
      runner.pauseRunForGlobalPause(outcome.run.id);
      void runner.resumePendingRunForGlobalPause(outcome.run.id);
      await vi.advanceTimersByTimeAsync(0);
      expect(fireThreadWakeup).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(90 * 60_000);
      expect(store.getRun(outcome.run.id)).toMatchObject({ status: 'failed', error: 'Stopped after 90 minutes' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops treating a run as waiting for the network once Resume has opened its new session', async () => {
    const manager = fakeManager();
    const runner = makeRunner(manager);
    const outcome = await runner.fire(await createAutomation(), { trigger: 'scheduled', scheduledAt: 1_000 });
    if (outcome.status !== 'started') throw new Error('expected a started run');
    expect(isWaitingForNetwork(outcome.run)).toBe(true);

    runner.pauseRunForGlobalPause(outcome.run.id);
    await runner.resumePendingRunForGlobalPause(outcome.run.id);

    expect(manager.createInstance).toHaveBeenCalledOnce();
    expect(isWaitingForNetwork(outcome.run)).toBe(false);
  });

  it('keeps a usage-limit resume job that was missed while offline, and tries it again', async () => {
    vi.useFakeTimers();
    try {
      const manager = fakeManager();
      const runner = makeRunner(manager);
      const scheduler = new AutomationScheduler(
        store, runner, new CatchUpCoordinator(store, runner, getAutomationEvents(), () => Date.now()), getAutomationEvents(), () => Date.now(), gate(),
      );
      scheduler.initialize();
      const runAt = Date.now() + 60_000;
      const job = await store.create({
        name: 'Resume after the limit',
        schedule: { type: 'oneTime', runAt },
        missedRunPolicy: 'runOnce',
        concurrencyPolicy: 'skip',
        action: {
          prompt: 'Continue', workingDirectory: '/tmp', provider: 'codex',
          systemAction: { type: 'instanceProviderLimitResume', instanceId: 'chat-1', resumePrompt: 'Continue' },
        },
      }, runAt, Date.now());
      scheduler.schedule(job);

      await vi.advanceTimersByTimeAsync(60_000 + 90 * 60_000 + 1_000);
      const runs = store.listRuns({ automationId: job.id });
      expect(runs.filter(run => run.status === 'skipped')).toEqual([expect.objectContaining({ error: MISSED_WHILE_OFFLINE })]);
      expect(runs.filter(run => run.status === 'running')).toHaveLength(1);
      expect(await store.get(job.id)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('dispatches a manual run immediately even while offline', async () => {
    const manager = fakeManager();
    const runner = makeRunner(manager);
    const id = await createAutomation();

    await runner.fire(id, { trigger: 'manual' });

    expect(manager.createInstance).toHaveBeenCalledOnce();
  });

  it('holds a queued scheduled run promoted after the active run ends', async () => {
    const manager = fakeManager();
    const runner = makeRunner(manager);
    const id = await createAutomation('queue');

    const active = await runner.fire(id, { trigger: 'manual' });
    const queued = await runner.fire(id, { trigger: 'scheduled', scheduledAt: 1_000 });
    expect(queued.status).toBe('queued');
    expect(manager.createInstance).toHaveBeenCalledOnce();

    if (active.status !== 'started') throw new Error('expected the manual run to start');
    store.terminalizeRun(active.run.id, 'succeeded', undefined, 'done', 2_000);
    await runner.promotePendingIfAny(id);
    expect(manager.createInstance).toHaveBeenCalledOnce();

    online = true;
    networkBack.resolve({ ready: true, waitedMs: 30_000 });
    await vi.waitFor(() => expect(manager.createInstance).toHaveBeenCalledTimes(2));
  });

  it('holds a retry fired by the scheduler until DNS works', async () => {
    vi.useFakeTimers();
    try {
      const manager = fakeManager();
      const runner = makeRunner(manager);
      const catchUp = new CatchUpCoordinator(store, runner, getAutomationEvents(), () => Date.now());
      const scheduler = new AutomationScheduler(
        store, runner, catchUp, getAutomationEvents(), () => Date.now(), gate(),
      );
      const id = await createAutomation();
      const automation = await store.get(id);
      const decision = store.decideAndInsertRun(automation, 'scheduled', 1_000, 1_000, { maxAttempts: 3, attempt: 1 });
      if (decision.kind !== 'started') throw new Error('expected a started run');
      const failed = store.terminalizeRun(decision.run.id, 'failed', 'workspace routing discovery failed', undefined, 2_000)!;

      scheduler.scheduleRetry(failed, 2, 3, 500);
      await vi.advanceTimersByTimeAsync(600);
      expect(manager.createInstance).not.toHaveBeenCalled();

      online = true;
      networkBack.resolve({ ready: true, waitedMs: 120_000 });
      await vi.waitFor(() => expect(manager.createInstance).toHaveBeenCalledOnce());
      expect(manager.createInstance).toHaveBeenCalledWith(expect.objectContaining({
        displayName: 'Process outreach review instructions (retry 2)',
      }));
    } finally {
      vi.useRealTimers();
    }
  });
});
