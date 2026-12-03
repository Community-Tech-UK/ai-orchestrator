/**
 * Jobs tied to one account (spare-usage plan, Step 3), through the real store, runner, scheduler and catch-up sweep.
 * Only the session manager, the provider look-up and the account rules are doubles.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import type { InstanceManager } from '../instance/instance-manager';
import type { Instance, InstanceCreateConfig } from '../../shared/types/instance.types';
import type { Automation, AutomationAction } from '../../shared/types/automation.types';
import { WorkAdmission } from '../work-admission/work-admission';
import { AutomationStore } from './automation-store';
import { AutomationRunner } from './automation-runner';
import { AutomationScheduler } from './automation-scheduler';
import { CatchUpCoordinator } from './catch-up-coordinator';
import { resetAutomationEventsForTesting } from './automation-events';
import { RESTART_INTERRUPTION } from './automation-restart-retry';
import { TIED_JOB_RUN_BY_HARNESS } from './automation-account-tied';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/automation-account-tied' }, powerMonitor: new EventEmitter() }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
vi.mock('./automation-account-rules', () => ({ automationAccountPreferences: async () => undefined }));
vi.mock('../channels/channel-manager', () => ({ getChannelManager: () => ({ getAdapter: vi.fn(), emitResponseSent: vi.fn() }) }));
// What the session would really get. A test that wants a fallback makes this answer another provider.
const cli = vi.hoisted(() => ({ resolveCliType: vi.fn(async (requested?: string) => requested ?? 'claude') }));
vi.mock('../cli/adapters/adapter-factory', () => cli);

async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }

const TIED: Partial<AutomationAction> = { accountProfileId: 'acct-1', provider: 'claude', model: 'sonnet' };

describe('jobs tied to one account', () => {
  const rlmTemplate = useSqliteTemplate((db) => {
    db.pragma('foreign_keys = ON');
    createTables(db);
    createMigrationsTable(db);
    runMigrations(db);
  });
  let db: ReturnType<typeof defaultDriverFactory>;
  let store: AutomationStore;
  let runner: AutomationRunner;
  let scheduler: AutomationScheduler;
  let catchUp: CatchUpCoordinator;
  let instances: Map<string, Instance>;
  let manager: EventEmitter & { createInstance: ReturnType<typeof vi.fn>; terminateInstance: ReturnType<typeof vi.fn> };
  let holdPreferences: Promise<undefined> | undefined;

  function buildRunner(): AutomationRunner {
    return new AutomationRunner(store, undefined, Date.now, (() => ({})) as never, 4, 100,
      () => ({ automationDefaultCli: 'claude', automationDefaultModel: 'sonnet', modelPickerFavorites: [] }), () => false, undefined,
      async () => holdPreferences);
  }

  beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-04T10:00:00Z'));
    WorkAdmission._resetForTesting(); resetAutomationEventsForTesting();
    cli.resolveCliType.mockImplementation(async (requested?: string) => requested ?? 'claude');
    db = rlmTemplate.open(); db.pragma('foreign_keys = ON');
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined, listForAutomation: async () => [] } as never);
    instances = new Map(); holdPreferences = undefined;
    manager = Object.assign(new EventEmitter(), {
      createInstance: vi.fn(async (config: InstanceCreateConfig) => {
        const instance = { id: `instance-${instances.size}`, parentId: null, childrenIds: [], status: 'busy', outputBuffer: [], metadata: config.metadata } as unknown as Instance;
        instances.set(instance.id, instance); return instance;
      }),
      getInstance: (id: string) => instances.get(id), getAllInstances: () => [...instances.values()],
      terminateInstance: vi.fn(async (id: string) => { instances.delete(id); }), queueInstanceUpdate: vi.fn(),
    });
    runner = buildRunner();
    runner.initialize(manager as unknown as InstanceManager);
    catchUp = new CatchUpCoordinator(store, runner);
    scheduler = new AutomationScheduler(store, runner, catchUp, undefined, Date.now);
  });
  afterEach(() => {
    for (const job of store.listSchedulable()) scheduler.deactivate(job.id);
    vi.clearAllTimers(); WorkAdmission._resetForTesting(); resetAutomationEventsForTesting(); vi.restoreAllMocks(); vi.useRealTimers(); db.close();
  });

  function createJob(extra: Partial<AutomationAction> = {}, name = 'Spare job'): Promise<Automation> {
    return store.create({ name, schedule: { type: 'oneTime', runAt: Date.now() + 365 * 86_400_000, timezone: 'UTC' }, missedRunPolicy: 'skip',
      action: { prompt: 'Research this', workingDirectory: '/fixture', maxRunMinutes: 30, ...extra } }, null, Date.now());
  }
  const tied = (extra: Partial<AutomationAction> = {}) => createJob({ ...TIED, ...extra });
  const startedRun = async (job: Automation, options: { maxAttempts?: number } = {}) => {
    const outcome = await runner.fire(job.id, { trigger: 'providerRuntime', ...options });
    if (outcome.status !== 'started') throw new Error(`Expected a started run, got ${JSON.stringify(outcome)}`);
    await flush();
    return outcome.run;
  };

  describe('the session it gets', () => {
    it('is created with exactly that one account, no other provider to fall back to, the automation origin and the mark', async () => {
      const run = await startedRun(await tied());
      expect(manager.createInstance).toHaveBeenCalledOnce();
      const config = manager.createInstance.mock.calls[0][0] as InstanceCreateConfig;
      expect(config.allowedAccountProfileIds).toEqual(['acct-1']);
      // An empty list, not an absent one: the builder keeps a missing list open to the global fallback providers.
      expect(config.failoverProviders).toEqual([]);
      expect(config.accountRouteOrigin).toBe('automation');
      expect(config.accountTied).toBe(true);
      expect(config).not.toHaveProperty('preferOtherComputer');
      expect(store.getRun(run.id)).toMatchObject({ status: 'running' });
    });

    it('leaves an ordinary job with none of those settings', async () => {
      const job = await createJob({ provider: 'claude', model: 'sonnet' }, 'Ordinary');
      await runner.fire(job.id, { trigger: 'manual' });
      await flush();
      const config = manager.createInstance.mock.calls[0][0] as InstanceCreateConfig;
      for (const key of ['allowedAccountProfileIds', 'failoverProviders', 'accountRouteOrigin', 'accountTied']) expect(config).not.toHaveProperty(key);
    });

    it('fails the run, and creates no session, when the provider it would get is not the job\'s own', async () => {
      cli.resolveCliType.mockResolvedValue('gemini');
      const run = await startedRun(await tied());
      expect(manager.createInstance).not.toHaveBeenCalled();
      expect(store.getRun(run.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/can only run on claude.*not start it on gemini/) });
      expect(store.listPendingRetries()).toHaveLength(0);
    });

    it('fails a tied job that names no provider rather than guess one', async () => {
      const run = await startedRun(await createJob({ accountProfileId: 'acct-1' }));
      expect(manager.createInstance).not.toHaveBeenCalled();
      expect(store.getRun(run.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/has to name its provider/) });
    });
  });

  describe('who may start it', () => {
    it.each(['manual', 'scheduled', 'catchUp', 'webhook', 'channel', 'orchestrationEvent'] as const)('skips a %s fire, with no run started', async trigger => {
      const job = await tied();
      const outcome = await runner.fire(job.id, { trigger });
      expect(outcome).toMatchObject({ status: 'skipped', reason: TIED_JOB_RUN_BY_HARNESS });
      expect(manager.createInstance).not.toHaveBeenCalled();
    });

    it('starts the same job from "Run now" when it is not tied (control)', async () => {
      const job = await createJob({ provider: 'claude', model: 'sonnet' }, 'Ordinary');
      expect(await runner.fire(job.id, { trigger: 'manual' })).toMatchObject({ status: 'started' });
    });

    it('is fired by neither the scheduler nor the catch-up sweep when it has no next time, a far-future time and the skip policy', async () => {
      const job = await tied();
      expect(job.nextFireAt).toBeNull();
      const fire = vi.spyOn(runner, 'fire');
      scheduler.initialize();
      await vi.advanceTimersByTimeAsync(30 * 86_400_000);
      await catchUp.runStartupSweep(Date.now());
      await catchUp.runResumeSweep({ suspendedAt: Date.now() - 60_000, resumedAt: Date.now() });
      expect(fire).not.toHaveBeenCalled();
      expect(store.listRuns({ automationId: job.id })).toHaveLength(0);
      expect(manager.createInstance).not.toHaveBeenCalled();
    });
  });

  describe('retries', () => {
    it('is not retried when its dispatch fails and it was started with one attempt', async () => {
      manager.createInstance.mockRejectedValueOnce(new Error('spawn failed'));
      const run = await startedRun(await tied(), { maxAttempts: 1 });
      expect(store.getRun(run.id)).toMatchObject({ status: 'failed', error: 'spawn failed', maxAttempts: 1 });
      expect(store.listPendingRetries()).toHaveLength(0);
    });

    it('does get a retry when an ordinary job\'s dispatch fails (control)', async () => {
      manager.createInstance.mockRejectedValueOnce(new Error('spawn failed'));
      const job = await createJob({ provider: 'claude', model: 'sonnet' }, 'Ordinary');
      await runner.fire(job.id, { trigger: 'manual' });
      await flush();
      expect(store.listRuns({ automationId: job.id })[0]).toMatchObject({ status: 'failed', maxAttempts: 4 });
      expect(store.listPendingRetries()).toHaveLength(1);
    });
  });

  describe('a restart', () => {
    it.each([['tied', true], ['ordinary', false]] as const)('marks an interrupted %s run failed, and only the ordinary one gets a retry time', async (_label, isTied) => {
      const job = isTied ? await tied() : await createJob({ provider: 'claude', model: 'sonnet' }, 'Ordinary');
      const decision = store.decideAndInsertRun(job, 'providerRuntime', Date.now(), Date.now(), { maxAttempts: 4 });
      if (decision.kind !== 'started') throw new Error('Expected a running run');
      const [interrupted] = store.failRunningRuns(RESTART_INTERRUPTION, Date.now());
      expect(interrupted).toMatchObject({ id: decision.run.id, status: 'failed', error: RESTART_INTERRUPTION });
      expect(store.getRun(decision.run.id)).toMatchObject({ status: 'failed' });
      if (isTied) {
        expect(interrupted.nextRetryAt).toBeNull();
        expect(store.listPendingRetries()).toHaveLength(0);
      } else {
        expect(interrupted.nextRetryAt).not.toBeNull();
        expect(store.listPendingRetries()).toHaveLength(1);
      }
    });

    it('does the same when a new runner starts up over a run the old one left running', async () => {
      const run = await startedRun(await tied());
      const restarted = buildRunner();
      restarted.initialize(manager as unknown as InstanceManager);
      expect(store.getRun(run.id)).toMatchObject({ status: 'failed', error: RESTART_INTERRUPTION });
      expect(store.listPendingRetries()).toHaveLength(0);
    });
  });

  describe('stopRun', () => {
    const REASON = 'Stopped by Harness: the week reset';

    it('stops a run whose session is tracked, leaving no live session and no retry', async () => {
      const run = await startedRun(await tied(), { maxAttempts: 4 });
      expect(instances.size).toBe(1);
      expect(runner.stopRun(run.id, REASON)).toBe(true);
      await flush();
      expect(store.getRun(run.id)).toMatchObject({ status: 'failed', error: REASON });
      expect(manager.terminateInstance).toHaveBeenCalledWith('instance-0', false);
      expect(instances.size).toBe(0);
      expect(store.listPendingRetries()).toHaveLength(0);
      expect(runner.stopRun(run.id, REASON)).toBe(false);
    });

    it('ends a run that has no session yet, and the session it was about to create is never made', async () => {
      let release!: (value: undefined) => void;
      holdPreferences = new Promise(resolve => { release = resolve; });
      const job = await tied();
      const firing = runner.fire(job.id, { trigger: 'providerRuntime', maxAttempts: 4 });
      await flush();
      const [run] = store.listRuns({ automationId: job.id });
      expect(run).toMatchObject({ status: 'running', instanceId: null });
      expect(runner.stopRun(run.id, REASON)).toBe(true);
      release(undefined);
      await firing; await flush();
      expect(store.getRun(run.id)).toMatchObject({ status: 'failed', error: REASON });
      expect(manager.createInstance).not.toHaveBeenCalled();
      expect(instances.size).toBe(0);
      expect(store.listPendingRetries()).toHaveLength(0);
    });

    it('ends a run held by "Pause everything" (a session recorded, none tracked) and stops its recorded session', async () => {
      const run = await startedRun(await tied(), { maxAttempts: 4 });
      runner.pauseRunForGlobalPause(run.id);
      expect(store.getRun(run.id)).toMatchObject({ status: 'running', instanceId: 'instance-0' });
      expect(runner.stopRun(run.id, REASON)).toBe(true);
      await flush();
      expect(store.getRun(run.id)).toMatchObject({ status: 'failed', error: REASON });
      expect(manager.terminateInstance).toHaveBeenCalledWith('instance-0', false);
      expect(instances.size).toBe(0);
      expect(store.listPendingRetries()).toHaveLength(0);
    });

    it('returns false for a run that is not running', async () => {
      expect(runner.stopRun('no-such-run', REASON)).toBe(false);
    });
  });

  describe('finishing', () => {
    it('finishes normally and captures the final answer', async () => {
      const job = await tied();
      manager.createInstance.mockImplementationOnce(async (config: InstanceCreateConfig) => {
        const instance = { id: 'instance-final', parentId: null, childrenIds: [], status: 'busy', metadata: config.metadata,
          outputBuffer: [{ id: 'o1', type: 'assistant', content: 'Here is what I found.', timestamp: 1 }] } as unknown as Instance;
        instances.set(instance.id, instance); return instance;
      });
      const run = await startedRun(job, { maxAttempts: 1 });
      manager.emit('instance:event', { instanceId: 'instance-final', event: { kind: 'status_changed', status: 'idle' } });
      manager.emit('provider:normalized-event', { instanceId: 'instance-final', event: { kind: 'complete' } });
      await flush();
      expect(store.getRun(run.id)).toMatchObject({ status: 'succeeded', outputSummary: 'Here is what I found.' });
    });
  });
});
