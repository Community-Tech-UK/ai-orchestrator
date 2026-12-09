import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderRuntimeEvent, ProviderRuntimeEventEnvelope } from '@contracts/types/provider-runtime-events';
import { defaultDriverFactory } from '../db/better-sqlite3-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { buildInstanceRecord } from '../instance/lifecycle/instance-create-builder';
import { getDefaultAgent } from '../../shared/types/agent.types';
import type { Instance, InstanceCreateConfig } from '../../shared/types/instance.types';
import type { InstanceManager } from '../instance/instance-manager';
import { createAutomationToolDefinitions } from '../mcp/orchestrator-automation-tools';
import { AutomationStore } from './automation-store';
import { recordMonitorOutcome } from './automation-monitor';
import { AutomationRunner } from './automation-runner';
import { getAutomationEvents, resetAutomationEventsForTesting } from './automation-events';
import type { AutomationAttachmentService } from './automation-attachment-service';

const output = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ app: { getPath: () => output.dir } }));
vi.mock('../session/artifact-attribution-store', () => ({ getArtifactAttributionStore: () => ({ registerArtifact: () => undefined }) }));
vi.mock('../plugins/hook-emitter', () => ({ emitPluginHook: () => undefined }));
vi.mock('../channels/channel-manager', () => ({ getChannelManager: () => ({ getAdapter: () => undefined }) }));

describe('quiet streak and slow-down through typed provider events and the real runner/store', () => {
  let db: ReturnType<typeof defaultDriverFactory>;
  let store: AutomationStore;
  let runner: AutomationRunner;
  let clock: number;
  let instances: Map<string, Instance>;
  let manager: EventEmitter & Pick<InstanceManager, 'createInstance' | 'getInstance' | 'getAllInstances' | 'terminateInstance' | 'queueInstanceUpdate'>;
  let sequence: number;
  beforeEach(() => {
    vi.useFakeTimers();
    clock = Date.UTC(2026, 9, 31, 12);
    vi.setSystemTime(clock);
    sequence = 0;
    output.dir = mkdtempSync(join(process.cwd(), '_scratch', 'authority-monitor-output-'));
    db = defaultDriverFactory(':memory:');
    createTables(db); createMigrationsTable(db); runMigrations(db);
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined,
      listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
    resetAutomationEventsForTesting();
    instances = new Map();
    manager = Object.assign(new EventEmitter(), {
      createInstance: async (config: InstanceCreateConfig): Promise<Instance> => {
        const instance = buildInstanceRecord(config, getDefaultAgent(), { defaultYoloMode: false,
          getParent: id => instances.get(id), now: () => clock });
        instance.status = 'busy';
        instance.requestCount = 1;
        instance.adapterGeneration = 7;
        instances.set(instance.id, instance);
        return instance;
      },
      getInstance: (id: string) => instances.get(id), getAllInstances: () => [...instances.values()],
      terminateInstance: async (id: string) => { instances.delete(id); }, queueInstanceUpdate: () => undefined,
    });
    runner = new AutomationRunner(store, getAutomationEvents(), () => clock, undefined, undefined, undefined,
      () => ({ automationDefaultCli: 'claude', automationDefaultModel: 'sonnet', modelPickerFavorites: [] }),
      () => false, async (_run, _store, dispatch) => { await dispatch(); }, async () => undefined);
    runner.initialize(manager as InstanceManager);
  });
  afterEach(() => {
    for (const instance of instances.values()) runner.untrackInstances([instance.id]);
    manager.removeAllListeners();
    resetAutomationEventsForTesting();
    vi.clearAllTimers(); vi.useRealTimers(); db.close();
    rmSync(output.dir, { recursive: true, force: true });
  });
  function emit(instance: Instance, event: ProviderRuntimeEvent) {
    const envelope: ProviderRuntimeEventEnvelope = { eventId: `fixture-event-${++sequence}`, seq: sequence,
      timestamp: clock, provider: 'claude', instanceId: instance.id, adapterGeneration: instance.adapterGeneration, event };
    manager.emit('provider:normalized-event', envelope);
  }
  async function seed(slowWhenUnchanged = true) {
    return store.create({ name: 'Server check', schedule: { type: 'cron', expression: '*/10 * * * *', timezone: 'UTC' },
      action: { prompt: 'Check server', workingDirectory: '/repo', slowWhenUnchanged } }, clock + 600_000, clock);
  }
  async function run(id: string, messages: string[], quiet = false) {
    const fired = await runner.fire(id, { trigger: 'manual', deliveryMode: 'silent' });
    expect(fired.status).toBe('started');
    if (fired.status !== 'started') throw new Error('Expected a started run');
    const attached = store.getRun(fired.run.id)!;
    const instance = instances.get(attached.instanceId!)!;
    expect(attached.status).toBe('running');
    for (const content of messages) emit(instance, { kind: 'output', messageType: 'assistant', content });
    emit(instance, { kind: 'output', messageType: 'tool', content: `Raw tool diagnostic ${sequence}` });
    emit(instance, { kind: 'output', messageType: 'system', content: `Debug trace ${sequence}` });
    if (quiet) await createAutomationToolDefinitions({ instanceId: instance.id,
      automationResult: (result, meta) => runner.recordResult(meta.callerInstanceId, result) })
      .find(tool => tool.name === 'automation_result')!.handler({ outcome: 'no_change', notify: false });
    emit(instance, { kind: 'complete', requestCountAtCompletion: instance.requestCount });
    expect(store.getRun(fired.run.id)).toMatchObject({ status: 'succeeded', finishedAt: clock, outputSummary: messages.at(-1) ?? null });
    clock += 600_000;
    return store.get(id);
  }

  const QUIET_LINE = '[[HARNESS:QUIET_RUN]]';
  const quietRuns = async (id: string) => (await store.get(id))?.monitorState?.quietRuns;
  /** A scheduled run, which is taught the quiet line; `reply` is the model's final message. */
  async function scheduledRun(id: string, reply: string, end: 'complete' | 'fail' = 'complete') {
    const fired = await runner.fire(id, { trigger: 'scheduled', deliveryMode: 'silent' });
    expect(fired.status).toBe('started');
    if (fired.status !== 'started') throw new Error('Expected a started run');
    const instance = instances.get(store.getRun(fired.run.id)!.instanceId!)!;
    emit(instance, { kind: 'output', messageType: 'assistant', content: reply });
    if (end === 'complete') emit(instance, { kind: 'complete', requestCountAtCompletion: instance.requestCount });
    else emit(instance, { kind: 'error', message: 'The provider failed', recoverable: false } as ProviderRuntimeEvent);
    clock += 600_000;
    return { run: store.getRun(fired.run.id)!, quietRuns: await quietRuns(id) };
  }

  describe('the slow-down follows the quiet streak, whatever the wording', () => {
    const nextFireAt = async (id: string) => (await store.get(id))?.nextFireAt;
    const multiplier = async (id: string) => (await store.get(id))?.monitorState?.intervalMultiplier;
    const TEN_MINUTES = 600_000;

    it('reaches 2 after two quiet runs and 4 after three, with a different sentence each time, and pushes the next check', async () => {
      const job = await seed(true);
      const start = clock;
      await scheduledRun(job.id, `Nothing new since Monday.\n${QUIET_LINE}`);
      expect(await multiplier(job.id)).toBe(1);
      expect(await nextFireAt(job.id)).toBe(start + TEN_MINUTES);
      await scheduledRun(job.id, `All 14 inboxes are clear at 09:41.\n${QUIET_LINE}`);
      expect(await multiplier(job.id)).toBe(2);
      expect(await nextFireAt(job.id)).toBe(start + 3 * TEN_MINUTES);
      await scheduledRun(job.id, `Checked again, no activity.\n${QUIET_LINE}`);
      expect(await multiplier(job.id)).toBe(4);
      expect(await nextFireAt(job.id)).toBe(start + 2 * TEN_MINUTES + 4 * TEN_MINUTES);
      await scheduledRun(job.id, `Still quiet.\n${QUIET_LINE}`);
      expect(await multiplier(job.id)).toBe(4);
    });

    it('counts a structured no_change result the same way', async () => {
      const job = await seed(true);
      await run(job.id, ['Server healthy'], true);
      expect(await run(job.id, ['Server warning'], true)).toMatchObject({ monitorState: { quietRuns: 2, intervalMultiplier: 2 } });
    });

    it('goes straight back to the job\'s own timing when a run is not quiet', async () => {
      const job = await seed(true);
      await scheduledRun(job.id, `Nothing new.\n${QUIET_LINE}`);
      await scheduledRun(job.id, `Nothing new today.\n${QUIET_LINE}`);
      await scheduledRun(job.id, `Nothing at all.\n${QUIET_LINE}`);
      expect(await multiplier(job.id)).toBe(4);
      const before = clock;
      await scheduledRun(job.id, 'Three new leads arrived.');
      expect(await multiplier(job.id)).toBe(1);
      expect(await quietRuns(job.id)).toBe(0);
      expect(await nextFireAt(job.id)).toBe(before + TEN_MINUTES);
    });

    it('never leaves 1 for a job that did not opt in', async () => {
      const job = await seed(false);
      for (let i = 0; i < 4; i++) await scheduledRun(job.id, `Nothing new (${i}).\n${QUIET_LINE}`);
      expect(await multiplier(job.id)).toBe(1);
      expect(await quietRuns(job.id)).toBe(4);
    });
  });

  describe('the quiet line counts as a quiet run', () => {
    it('raises the count from 0 to 1 for a run that ends with the quiet line', async () => {
      const job = await seed(false);
      expect(await quietRuns(job.id)).toBe(0);
      const { run, quietRuns: after } = await scheduledRun(job.id, `Nothing new.\n${QUIET_LINE}`);
      // The 'quiet' outcome mark goes through the process-wide check store, not this spec's database, so only the status is read here.
      expect(run.status).toBe('succeeded');
      expect(after).toBe(1);
    });

    it('reads 10 after ten quiet runs in a row', async () => {
      const job = await seed(false);
      let latest: number | undefined;
      for (let i = 0; i < 10; i++) latest = (await scheduledRun(job.id, `Nothing new.\n${QUIET_LINE}`)).quietRuns;
      expect(latest).toBe(10);
    });

    it('resets to 0 when a run reports something instead of the quiet line', async () => {
      const job = await seed(false);
      await scheduledRun(job.id, `Nothing new.\n${QUIET_LINE}`);
      await scheduledRun(job.id, `Nothing new.\n${QUIET_LINE}`);
      const { quietRuns: after } = await scheduledRun(job.id, 'Three new leads arrived.');
      expect(after).toBe(0);
    });

    it('resets to 0 when a run fails', async () => {
      const job = await seed(false);
      await scheduledRun(job.id, `Nothing new.\n${QUIET_LINE}`);
      const { run, quietRuns: after } = await scheduledRun(job.id, `Looking.\n${QUIET_LINE}`, 'fail');
      expect(run.status).toBe('failed');
      expect(after).toBe(0);
    });

    it('leaves the count alone for a skipped run between two quiet runs', async () => {
      const job = await seed(false);
      await scheduledRun(job.id, `Nothing new.\n${QUIET_LINE}`);
      // A fire while the job is already running is recorded as skipped, with no session and no model.
      const busy = await runner.fire(job.id, { trigger: 'scheduled', deliveryMode: 'silent' });
      if (busy.status !== 'started') throw new Error('Expected a started run');
      const overlap = await runner.fire(job.id, { trigger: 'scheduled', deliveryMode: 'silent', scheduledAt: clock + 1 });
      expect(overlap).toMatchObject({ status: 'skipped' });
      // Terminalizing a skipped run (a built-in test that found nothing) must not touch the streak either way.
      const skippedRun = { ...store.getRun(busy.run.id)!, status: 'skipped' as const };
      recordMonitorOutcome(db, skippedRun, clock);
      expect(await quietRuns(job.id)).toBe(1);
      const instance = instances.get(store.getRun(busy.run.id)!.instanceId!)!;
      emit(instance, { kind: 'output', messageType: 'assistant', content: `Nothing new.\n${QUIET_LINE}` });
      emit(instance, { kind: 'complete', requestCountAtCompletion: instance.requestCount });
      expect(await quietRuns(job.id)).toBe(2);
    });

    it('does not count the quiet line from a manual run, which is never taught it', async () => {
      const job = await seed(false);
      const manual = await run(job.id, [`Nothing new.\n${QUIET_LINE}`]);
      expect(manual?.monitorState?.quietRuns).toBe(0);
    });
  });
});
