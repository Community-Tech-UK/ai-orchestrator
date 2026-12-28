import { EventEmitter } from 'events';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import { createTables, createMigrationsTable, runMigrations } from '../persistence/rlm/rlm-schema';
import { AutomationStore } from './automation-store';
import { AutomationRunner } from './automation-runner';
import * as monitor from './automation-monitor';
import { recordCostAttribution } from '../core/system/cost-attribution';
import type { InstanceManager } from '../instance/instance-manager';
import type { AutomationAttachmentService } from './automation-attachment-service';
import type { InstanceCreateConfig } from '../../shared/types/instance.types';
import type { Automation, AutomationRun } from '../../shared/types/automation.types';

const output = vi.hoisted(() => ({ dir: '' }));
// The real check store reads the app's own database; this one writes the run's outcome to the test database.
const checks = vi.hoisted(() => ({ setOutcome: (_runId: string, _outcome: string) => undefined as void }));
vi.mock('./automation-check-store', () => ({
  getAutomationCheckStore: () => ({ setRunOutcome: checks.setOutcome, promotePending: vi.fn(), clearPending: vi.fn() }),
}));
vi.mock('electron', () => ({ app: { getPath: () => output.dir } }));
vi.mock('../session/artifact-attribution-store', () => ({ getArtifactAttributionStore: () => ({ registerArtifact: vi.fn() }) }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: vi.fn() }));
vi.mock('./automation-account-rules', () => ({ automationAccountPreferences: async () => undefined }));
vi.mock('../channels/channel-manager', () => ({ getChannelManager: () => ({ getAdapter: () => undefined }) }));
vi.mock('./automation-monitor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./automation-monitor')>();
  return { ...actual, recordMonitorOutcome: vi.fn(actual.recordMonitorOutcome) };
});

const CAP = 30_000_000;

describe('a run stopped at its token limit is partial, not failed', () => {
  let db: ReturnType<typeof defaultDriverFactory>;
  let store: AutomationStore;
  let clock: number;
  interface TestInstance { id: string; parentId: string | null; childrenIds: string[]; status?: string; outputBuffer?: { type: string; content: string; timestamp: number }[]; metadata?: Record<string, unknown> }
  let manager: EventEmitter & { createInstance: ReturnType<typeof vi.fn>; getInstance: (id: string) => TestInstance | undefined; getAllInstances: () => TestInstance[]; terminateInstance: ReturnType<typeof vi.fn>; queueInstanceUpdate: ReturnType<typeof vi.fn> };
  let runner: AutomationRunner;
  let instances: Map<string, TestInstance>;
  beforeEach(() => {
    vi.useFakeTimers();
    clock = 10_000;
    output.dir = mkdtempSync(join(process.cwd(), '_scratch', 'automation-token-cap-'));
    db = defaultDriverFactory(':memory:');
    createTables(db); createMigrationsTable(db); runMigrations(db);
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined,
      listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
    instances = new Map();
    manager = Object.assign(new EventEmitter(), {
      createInstance: vi.fn(async (config: InstanceCreateConfig) => {
        const instance = { id: 'root', parentId: null, childrenIds: [], status: 'busy', outputBuffer: [], metadata: config.metadata };
        instances.set(instance.id, instance);
        return instance;
      }),
      getInstance: (id: string) => instances.get(id), getAllInstances: () => [...instances.values()],
      terminateInstance: vi.fn(async (id: string) => { instances.delete(id); }), queueInstanceUpdate: vi.fn(),
    });
    runner = new AutomationRunner(store, undefined, () => clock, (() => ({})) as never,
      undefined, undefined, () => ({ automationDefaultCli: 'claude', automationDefaultModel: 'sonnet', modelPickerFavorites: [] }));
    runner.initialize(manager as unknown as InstanceManager);
    checks.setOutcome = (runId, outcome) => { db.prepare('UPDATE automation_runs SET outcome = ? WHERE id = ?').run(outcome, runId); };
    vi.mocked(monitor.recordMonitorOutcome).mockClear();
  });
  afterEach(() => { vi.useRealTimers(); db.close(); rmSync(output.dir, { recursive: true, force: true }); });

  function event(kind: string, extra = {}, id = 'root') {
    manager.emit('provider:normalized-event', { instanceId: id, event: { kind, ...extra } });
  }
  async function seed(): Promise<Automation> {
    return store.create({ name: 'Research worker', schedule: { type: 'cron', expression: '*/10 * * * *', timezone: 'UTC' },
      action: { prompt: 'Research', workingDirectory: '/repo', maxProcessedTokens: CAP } }, 600_000, clock);
  }
  const latest = (id: string): AutomationRun => store.listRuns({ automationId: id })[0]!;
  /** One run whose turn ended with `reply` after going over the token limit by `tokens` (a child session's usage). */
  async function cappedRun(id: string, reply: string | null, tokens = CAP + 1_000_000, trigger: 'manual' | 'scheduled' = 'manual'): Promise<void> {
    clock += 1_000;
    await runner.fire(id, { trigger, scheduledAt: clock });
    instances.set('child', { id: 'child', parentId: 'root', childrenIds: [] });
    if (reply !== null) event('output', { messageType: 'assistant', content: reply });
    event('complete', { inputTokens: tokens }, 'child');
    event('complete');
    instances.delete('child');
  }
  async function quietRun(id: string, trigger: 'manual' | 'scheduled' = 'manual'): Promise<void> {
    clock += 1_000;
    await runner.fire(id, { trigger, scheduledAt: clock });
    runner.recordResult('root', { outcome: 'no_change', notify: false });
    event('complete');
  }
  /** A run that ends with an empty turn, which fails. */
  async function failedRun(id: string): Promise<void> {
    clock += 1_000;
    await runner.fire(id, { trigger: 'manual' });
    event('complete');
  }

  it('files a capped run with a reply as succeeded and partial, keeps its reply, and counts no failure', async () => {
    const job = await seed();
    await cappedRun(job.id, 'Found three leads so far');
    expect(latest(job.id)).toMatchObject({ status: 'succeeded', outcome: 'partial', error: null,
      outputSummary: 'Found three leads so far', seenAt: null });
    expect(await store.get(job.id)).toMatchObject({ enabled: true, consecutiveFailures: 0 });
  });

  it('hands partial: true to the monitor count and sets the quiet count to 0', async () => {
    const job = await seed();
    await quietRun(job.id);
    expect((await store.get(job.id))?.monitorState?.quietRuns).toBe(1);
    await cappedRun(job.id, 'Nothing new this time, but I ran out of room');
    expect(vi.mocked(monitor.recordMonitorOutcome).mock.calls.at(-1)?.[3]).toMatchObject({ partial: true, quietReply: false });
    expect((await store.get(job.id))?.monitorState?.quietRuns).toBe(0);
  });

  it('is never quiet, even when the reply ends with the quiet line', async () => {
    const job = await seed();
    await cappedRun(job.id, 'Nothing new\n[[HARNESS:QUIET_RUN]]');
    expect(latest(job.id)).toMatchObject({ status: 'succeeded', outcome: 'partial', seenAt: null });
  });

  it('keeps a capped run with no reply as failed', async () => {
    const job = await seed();
    await cappedRun(job.id, null);
    expect(latest(job.id)).toMatchObject({ status: 'failed', error: 'Stopped: token cap' });
    expect(latest(job.id).outcome ?? null).toBeNull();
    expect(vi.mocked(monitor.recordMonitorOutcome).mock.calls.at(-1)?.[3]).toMatchObject({ partial: false });
    expect(db.prepare('SELECT COUNT(*) AS n FROM automation_notes').get()).toEqual({ n: 0 });
  });

  it('leaves the job enabled after five partial runs in a row', async () => {
    const job = await seed();
    for (let i = 0; i < 5; i++) await cappedRun(job.id, `Partial result ${i}`);
    expect(store.listRuns({ automationId: job.id }).map(run => run.outcome)).toEqual(Array(5).fill('partial'));
    expect(await store.get(job.id)).toMatchObject({ enabled: true, active: true, consecutiveFailures: 0 });
  });

  it('adds one limit-hit note with the numbers after the third partial run, and none after the fourth', async () => {
    const job = await seed();
    await cappedRun(job.id, 'one');
    await cappedRun(job.id, 'two');
    expect((await store.get(job.id))?.notes).toEqual([]);
    await cappedRun(job.id, 'three', 31_000_000);
    const notes = (await store.get(job.id))?.notes ?? [];
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'limit-hit' });
    expect(notes[0]!.text).toBe('Research worker reached its token limit in 3 runs in a row. The limit is 30 million and those runs used about '
      + '31 million each. Harness keeps running it as before; change the limit on the Automations page if you want a different one.');
    await cappedRun(job.id, 'four');
    expect((await store.get(job.id))?.notes).toHaveLength(1);
  });

  it('does not count a row broken by a failed run, and starts a new streak after it', async () => {
    const job = await seed();
    await cappedRun(job.id, 'one');
    await cappedRun(job.id, 'two');
    await failedRun(job.id);
    await cappedRun(job.id, 'three');
    expect((await store.get(job.id))?.notes).toEqual([]);
    await cappedRun(job.id, 'four');
    await cappedRun(job.id, 'five');
    expect((await store.get(job.id))?.notes).toHaveLength(1);
  });

  it('keeps a run that passes its time limit failed', async () => {
    const job = await store.create({ name: 'Slow', schedule: { type: 'cron', expression: '*/10 * * * *', timezone: 'UTC' },
      action: { prompt: 'Slow', workingDirectory: '/repo', maxRunMinutes: 1 } }, 600_000, clock);
    await runner.fire(job.id, { trigger: 'manual' });
    event('output', { messageType: 'assistant', content: 'Partial work' });
    clock += 60_000; await vi.advanceTimersByTimeAsync(60_000);
    event('complete');
    expect(latest(job.id)).toMatchObject({ status: 'failed', error: 'Stopped after 1 minutes' });
  });

  // The nightly live-check job only starts a Plan Queue run. Its time limit stopped the run's worker 90 minutes later.
  it('ends when its own turn ends and leaves the Plan Queue sessions it started running', async () => {
    const job = await seed();
    clock += 1_000;
    await runner.fire(job.id, { trigger: 'manual' });
    instances.set('worker', { id: 'worker', parentId: 'root', childrenIds: [], status: 'busy', metadata: { planQueueRunId: 'queue-run', planQueueRole: 'worker' } });
    instances.set('helper', { id: 'helper', parentId: 'worker', childrenIds: [], status: 'busy' });
    event('output', { messageType: 'assistant', content: 'Started the live checks' });
    event('complete', { inputTokens: CAP + 1_000_000 }, 'worker');
    event('complete', { inputTokens: CAP + 1_000_000 }, 'helper');
    // Usage that settles after a worker has gone names its parent, so it must not count against the job either.
    recordCostAttribution({ source: 'instance-turn', taskType: 'child', instanceId: 'gone', parentId: 'root',
      usage: { inputTokens: CAP + 1_000_000 }, planQueue: { runId: 'queue-run', itemId: null, role: 'worker', round: null } });
    expect(latest(job.id).status).toBe('running');
    event('complete');
    expect(latest(job.id)).toMatchObject({ status: 'succeeded', error: null });
    clock += 24 * 60 * 60_000; await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(manager.terminateInstance).not.toHaveBeenCalled();
  });

  it('stops only itself and its helpers when its own turn is still going at the time limit', async () => {
    const job = await store.create({ name: 'Slow', schedule: { type: 'cron', expression: '*/10 * * * *', timezone: 'UTC' },
      action: { prompt: 'Slow', workingDirectory: '/repo', maxRunMinutes: 1 } }, 600_000, clock);
    await runner.fire(job.id, { trigger: 'manual' });
    instances.set('helper', { id: 'helper', parentId: 'root', childrenIds: [], status: 'busy' });
    instances.set('worker', { id: 'worker', parentId: 'root', childrenIds: [], status: 'busy', metadata: { planQueueRunId: 'queue-run', planQueueRole: 'worker' } });
    clock += 60_000; await vi.advanceTimersByTimeAsync(60_000);
    expect(latest(job.id).status).toBe('failed');
    expect(manager.terminateInstance.mock.calls.map(([id]) => id).sort()).toEqual(['helper', 'root']);
  });

  it('keeps a moved job on the cheaper model when a scheduled run is stopped at its token limit after a reply', async () => {
    const job = await store.create({ name: 'Leads check', schedule: { type: 'cron', expression: '*/10 * * * *', timezone: 'UTC' },
      action: { prompt: 'Check', workingDirectory: '/repo', provider: 'claude', model: 'opus', reasoningEffort: 'high', maxProcessedTokens: CAP } }, 600_000, clock);
    for (let i = 0; i < 10; i++) await quietRun(job.id, 'scheduled');
    const stored = async () => (await store.get(job.id))!;
    expect((await stored()).action).toMatchObject({ model: 'sonnet', reasoningEffort: 'low' });
    expect((await stored()).notes).toEqual([expect.objectContaining({ kind: 'model-moved' })]);

    await cappedRun(job.id, 'Found something, but I ran out of room', CAP + 1_000_000, 'scheduled');
    expect(latest(job.id)).toMatchObject({ status: 'succeeded', outcome: 'partial', trigger: 'scheduled' });
    expect(vi.mocked(monitor.recordMonitorOutcome).mock.calls.at(-1)?.[3]).toMatchObject({ partial: true });
    expect((await stored()).action).toMatchObject({ model: 'sonnet', reasoningEffort: 'low' });
    expect((await stored()).monitorState?.modelMove).toBe('moved');
    expect((await stored()).notes).toHaveLength(1);

    // The same job, when a scheduled run finishes and reports something, does go back.
    clock += 1_000;
    await runner.fire(job.id, { trigger: 'scheduled', scheduledAt: clock });
    runner.recordResult('root', { outcome: 'done', notify: true });
    event('complete');
    expect((await stored()).action).toMatchObject({ model: 'opus', reasoningEffort: 'high' });
    expect((await stored()).monitorState?.modelMove).toBe('returned');
    expect((await stored()).notes).toEqual([]);
  });
});
