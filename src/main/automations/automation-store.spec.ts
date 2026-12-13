import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import {
  createMigrationsTable,
  createTables,
  runMigrations,
} from '../persistence/rlm/rlm-schema';
import { AutomationStore, DEFAULT_MAX_CONSECUTIVE_FAILURES } from './automation-store';
import type { AutomationAttachmentService } from './automation-attachment-service';
import type { FileAttachment } from '../../shared/types/instance.types';
import type { AutomationRun, AutomationSchedule } from '../../shared/types/automation.types';
import { addNote } from './automation-notes';
import { validateRendererEventPayload } from '../event-bus/renderer-event-validation';
import { IPC_CHANNELS } from '@contracts/channels';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';

/**
 * `AutomationStore.decideAndInsertRun` returns an internal (unexported)
 * discriminated union. These tests already assert the runtime `kind` before
 * reading `run`/`reason`, so this is a type-only shape used to access those
 * fields without re-exporting the private union type from the source module.
 */
interface FireDecisionLike { kind: string; reason?: string; run?: AutomationRun }

function asDecision(decision: { kind: string }): FireDecisionLike {
  return decision as FireDecisionLike;
}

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

function fakeAttachmentService(attachments: FileAttachment[] = []): AutomationAttachmentService {
  return {
    prepare: async () => [],
    replacePrepared: () => undefined,
    listForAutomation: async () => attachments,
  } as unknown as AutomationAttachmentService;
}

describe('AutomationStore', () => {
  let db: SqliteDriver;
  let store: AutomationStore;
  const attachment: FileAttachment = {
    name: 'brief.txt',
    type: 'text/plain',
    size: 24,
    data: 'data:text/plain;base64,YnJpZWY=',
  };

  beforeEach(() => {
    db = createDb();
    store = new AutomationStore(db, fakeAttachmentService([attachment]));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  it('bounds automation rows before hydration while desktop list remains unbounded', async () => {
    const attachments = fakeAttachmentService();
    const boundedStore = new AutomationStore(db, attachments);
    const ids: string[] = [];
    for (let index = 0; index < 5; index++) {
      const item = await boundedStore.create({ name: `Job ${index}`, schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' }, action: { prompt: 'Check', workingDirectory: '/tmp' } }, 100 + index);
      ids.push(item.id);
    }
    const hydrate = vi.spyOn(attachments, 'listForAutomation');
    expect((await boundedStore.list({ limit: 2 })).map(item => item.id)).toEqual(ids.slice(0, 2));
    expect(hydrate).toHaveBeenCalledTimes(2);
    expect(await boundedStore.list()).toHaveLength(5);
    expect(await boundedStore.list({ limit: 0 })).toEqual([]);
  });

  it('loads a job saved by spare time\'s first version, whose action still carries the old account key', async () => {
    const saved = await store.create({ name: 'Spare time: ORC-9', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' }, action: { prompt: 'Check', workingDirectory: '/tmp' } }, 100);
    db.prepare("UPDATE automations SET action_json=json_set(action_json,'$.accountProfileId','acct-1') WHERE id=?").run(saved.id);
    const loaded = await store.get(saved.id);
    expect(loaded).toMatchObject({ id: saved.id, action: { prompt: 'Check', workingDirectory: '/tmp' } });
    // The key is kept as stored, so the one-time clear-up (`spare-usage-service-singleton.ts`) can still find the job.
    expect((loaded!.action as unknown as Record<string, unknown>)['accountProfileId']).toBe('acct-1');
    expect((await store.list()).map(item => item.id)).toEqual([saved.id]);
  });

  it('joins one latest run per requested automation in a single SQL query', async () => {
    const items = [];
    for (const name of ['A', 'B', 'No runs']) items.push(await store.create({ name, schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' }, action: { prompt: 'Check', workingDirectory: '/tmp' } }, 100));
    store.recordSkipped(items[0], 'manual', 100, 'old', 100);
    const latestA = store.recordSkipped(items[0], 'manual', 200, 'latest A', 200);
    const latestB = store.recordSkipped(items[1], 'manual', 150, 'latest B', 150);
    const prepare = vi.spyOn(db, 'prepare');
    const latest = store.listLatestRuns([items[0].id, items[1].id, items[2].id, items[0].id]);
    expect(latest).toEqual(new Map([[items[0].id, latestA], [items[1].id, latestB]]));
    expect(prepare).toHaveBeenCalledTimes(1);
    prepare.mockClear();
    expect(store.listLatestRuns([])).toEqual(new Map());
    expect(prepare).not.toHaveBeenCalled();
  });

  it('keeps scheduled baseline separate from manual runs', async () => {
    const automation = await store.create({
      name: 'Daily check',
      schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'skip',
      action: {
        prompt: 'Check status',
        workingDirectory: '/tmp',
        attachments: [attachment],
      },
    }, 1_000, 100);

    const manual = store.decideAndInsertRun(automation, 'manual', 2_000, 2_000);
    expect(manual.kind).toBe('started');

    const afterManual = await store.get(automation.id);
    expect(afterManual?.lastFiredAt).toBeNull();
    expect(afterManual?.lastRunId).toBe(asDecision(manual).run!.id);

    const scheduled = store.decideAndInsertRun(afterManual, 'scheduled', 3_000, 3_000);
    expect(scheduled.kind).toBe('skipped');
    expect(asDecision(scheduled).reason).toBe('Previous automation run is still active');

    const afterScheduled = await store.get(automation.id);
    expect(afterScheduled?.lastFiredAt).toBe(3_000);
    expect(afterScheduled?.lastRunId).toBe(asDecision(scheduled).run?.id);
  });

  describe('hidden automations', () => {
    async function createAutomation(hidden?: boolean) {
      return store.create({
        name: 'Uptime check',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Check', workingDirectory: '/tmp' },
        ...(hidden === undefined ? {} : { hidden }),
      }, 1_000, 100);
    }

    it('defaults new automations to visible', async () => {
      const automation = await createAutomation();
      expect(automation.hidden).toBe(false);
      expect((await store.get(automation.id))?.hidden).toBe(false);
    });

    it('round-trips hidden on create', async () => {
      const automation = await createAutomation(true);
      expect(automation.hidden).toBe(true);
      expect((await store.get(automation.id))?.hidden).toBe(true);
    });

    it('toggles hidden on update in both directions', async () => {
      const automation = await createAutomation(true);

      const shown = await store.update(automation.id, { hidden: false }, null, 2_000);
      expect(shown.hidden).toBe(false);
      expect((await store.get(automation.id))?.hidden).toBe(false);

      const rehidden = await store.update(automation.id, { hidden: true }, null, 3_000);
      expect(rehidden.hidden).toBe(true);
    });

    it('preserves hidden across an unrelated update', async () => {
      const automation = await createAutomation(true);
      const updated = await store.update(automation.id, { name: 'Renamed' }, null, 2_000);
      expect(updated.name).toBe('Renamed');
      expect(updated.hidden).toBe(true);
    });

    it('snapshots hidden onto the run so later edits do not retroactively change it', async () => {
      const automation = await createAutomation(true);
      const started = store.decideAndInsertRun(automation, 'scheduled', 1_000, 1_000);
      expect(asDecision(started).run!.configSnapshot?.hidden).toBe(true);

      await store.update(automation.id, { hidden: false }, null, 2_000);
      expect(asDecision(started).run!.configSnapshot?.hidden).toBe(true);
    });

    it('omits hidden from the snapshot of a visible automation', async () => {
      const automation = await createAutomation(false);
      const started = store.decideAndInsertRun(automation, 'scheduled', 1_000, 1_000);
      expect(asDecision(started).run!.configSnapshot?.hidden).toBeUndefined();
    });
  });

  it('stores queued run snapshots and dispatches the claimed pending run', async () => {
    const automation = await store.create({
      name: 'Queued check',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'queue',
      action: {
        prompt: 'Original prompt',
        workingDirectory: '/tmp/original',
        attachments: [attachment],
      },
    }, 1_000, 100);

    const first = store.decideAndInsertRun(automation, 'scheduled', 1_000, 1_000);
    expect(first.kind).toBe('started');

    const queued = store.decideAndInsertRun(automation, 'scheduled', 2_000, 2_000);
    expect(queued.kind).toBe('queued');
    expect(asDecision(queued).run!.configSnapshot?.action.prompt).toBe('Original prompt');
    expect(asDecision(queued).run!.configSnapshot?.action.attachments?.[0]?.name).toBe('brief.txt');

    await store.update(automation.id, {
      action: {
        prompt: 'Edited prompt',
        workingDirectory: '/tmp/edited',
        attachments: [],
      },
    }, 5_000, 2_500);

    store.terminalizeRun(asDecision(first).run!.id, 'succeeded', undefined, 'done', 3_000);
    const claimed = store.claimNextPending(automation.id, 3_100);

    expect(claimed?.run.status).toBe('running');
    expect(claimed?.snapshot.action.prompt).toBe('Original prompt');
    expect(claimed?.snapshot.action.workingDirectory).toBe('/tmp/original');
    expect(claimed?.snapshot.action.attachments?.[0]?.data).toBe(attachment.data);
  });

  it('persists a webhook-rendered prompt only on that delivery snapshot', async () => {
    const automation = await store.create({
      name: 'Webhook issue triage',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      trigger: { kind: 'webhook', routeId: 'route-1', filters: [] },
      missedRunPolicy: 'skip',
      concurrencyPolicy: 'skip',
      action: {
        prompt: 'Investigate {{payload.issue.title}}',
        workingDirectory: '/tmp',
      },
    }, null, 100);

    const renderedPrompt = 'Investigate <untrusted-webhook-payload path="issue.title">\nBug\n</untrusted-webhook-payload>';
    const decision = store.decideAndInsertRun(automation, 'webhook', 1_000, 1_000, {
      promptOverride: renderedPrompt,
    });

    expect(decision.kind).toBe('started');
    expect(asDecision(decision).run!.configSnapshot?.action.prompt).toBe(renderedPrompt);
    expect((await store.get(automation.id))?.action.prompt).toBe('Investigate {{payload.issue.title}}');
  });

  it('defaults automations to new-instance delivery when no destination is supplied', async () => {
    const automation = await store.create({
      name: 'Default destination check',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'skip',
      action: {
        prompt: 'Run elsewhere',
        workingDirectory: '/tmp',
      },
    }, 1_000, 100);

    const hydrated = await store.get(automation.id);

    expect(automation.destination).toEqual({ kind: 'newInstance' });
    expect(hydrated?.destination).toEqual({ kind: 'newInstance' });
  });

  it('persists thread destinations and includes them in queued run snapshots', async () => {
    const automation = await store.create({
      name: 'Thread destination check',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'queue',
      destination: {
        kind: 'thread',
        instanceId: 'instance-1',
        sessionId: 'session-1',
        historyEntryId: 'history-1',
        reviveIfArchived: true,
      },
      action: {
        prompt: 'Wake the thread',
        workingDirectory: '/tmp',
      },
    }, 1_000, 100);

    const hydrated = await store.get(automation.id);
    const first = store.decideAndInsertRun(automation, 'scheduled', 1_000, 1_000);
    const queued = store.decideAndInsertRun(automation, 'scheduled', 2_000, 2_000);

    expect(hydrated?.destination).toEqual({
      kind: 'thread',
      instanceId: 'instance-1',
      sessionId: 'session-1',
      historyEntryId: 'history-1',
      reviveIfArchived: true,
    });
    expect(first.kind).toBe('started');
    expect(queued.kind).toBe('queued');
    expect(asDecision(queued).run!.configSnapshot?.destination).toEqual(hydrated?.destination);
  });

  it('removes companion thread destination rows when updated back to a new instance', async () => {
    const automation = await store.create({
      name: 'Destination update check',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'skip',
      destination: {
        kind: 'thread',
        instanceId: 'instance-1',
        reviveIfArchived: false,
      },
      action: {
        prompt: 'Wake the thread',
        workingDirectory: '/tmp',
      },
    }, 1_000, 100);

    await store.update(automation.id, {
      destination: { kind: 'newInstance' },
    }, 2_000, 1_500);

    const hydrated = await store.get(automation.id);
    const companionRows = db
      .prepare('SELECT * FROM automation_thread_destinations WHERE automation_id = ?')
      .all(automation.id);

    expect(hydrated?.destination).toEqual({ kind: 'newInstance' });
    expect(companionRows).toEqual([]);
  });

  it('does not insert a skipped row when the automation is missing', () => {
    const outcome = store.decideAndInsertRun(null, 'scheduled', 1_000, 1_000);
    expect(outcome.kind).toBe('missing');
    expect(store.listRuns()).toEqual([]);
  });

  it('lists active runs independently of recent terminal history', async () => {
    const automation = await store.create({
      name: 'Active run lookup',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'skip',
      action: {
        prompt: 'Keep running',
        workingDirectory: '/tmp',
      },
    }, 1_000, 100);

    const active = store.decideAndInsertRun(automation, 'manual', 1_000, 1_000);
    expect(active.kind).toBe('started');

    for (let i = 0; i < 250; i += 1) {
      const skipped = store.recordSkipped(automation, 'webhook', 2_000 + i, `terminal ${i}`, 2_000 + i);
      expect(skipped.status).toBe('skipped');
    }

    expect(store.listRuns({ limit: 200 }).some((run) => run.id === asDecision(active).run!.id)).toBe(false);
    expect(store.listActiveRuns()).toEqual([asDecision(active).run]);
  });

  it('clears one-time schedule state on failure without deactivating the automation', async () => {
    const automation = await store.create({
      name: 'One-time check',
      schedule: { type: 'oneTime', runAt: 1_000, timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'skip',
      action: {
        prompt: 'Run once',
        workingDirectory: '/tmp',
      },
    }, 1_000, 100);

    const decision = store.decideAndInsertRun(automation, 'scheduled', 1_000, 1_000);
    expect(decision.kind).toBe('started');

    store.terminalizeRun(asDecision(decision).run!.id, 'failed', 'adapter failed', undefined, 2_000);

    const afterFailure = await store.get(automation.id);
    expect(afterFailure?.active).toBe(true);
    expect(afterFailure?.nextFireAt).toBeNull();
  });

  it('completes one-time automations skipped by missed-run policy', async () => {
    const automation = await store.create({
      name: 'Past one-time check',
      schedule: { type: 'oneTime', runAt: 1_000, timezone: 'UTC' },
      missedRunPolicy: 'skip',
      concurrencyPolicy: 'skip',
      action: {
        prompt: 'Run once',
        workingDirectory: '/tmp',
      },
    }, null, 2_000);

    const skipped = store.recordSkipped(automation, 'catchUp', 1_000, 'missed', 2_000);
    store.completeOneTime(automation.id, 2_000);

    const afterSkip = await store.get(automation.id);
    expect(skipped.status).toBe('skipped');
    expect(afterSkip?.active).toBe(false);
    expect(afterSkip?.nextFireAt).toBeNull();
  });

	  it('fails running one-time runs on startup without re-arming stale next fire time', async () => {
    const automation = await store.create({
      name: 'Restarted one-time check',
      schedule: { type: 'oneTime', runAt: 1_000, timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'skip',
      action: {
        prompt: 'Run once',
        workingDirectory: '/tmp',
      },
    }, 1_000, 100);

    const decision = store.decideAndInsertRun(automation, 'scheduled', 1_000, 1_000);
    expect(decision.kind).toBe('started');

    const failed = store.failRunningRuns('App restarted', 2_000);
    const afterRestart = await store.get(automation.id);

    expect(failed).toHaveLength(1);
    expect(failed[0]?.status).toBe('failed');
    expect(afterRestart?.active).toBe(true);
    expect(afterRestart?.nextFireAt).toBeNull();
	  });

  it('deduplicates external trigger runs by idempotency key', async () => {
    const automation = await store.create({
      name: 'Webhook check',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'queue',
      action: {
        prompt: 'Handle webhook',
        workingDirectory: '/tmp',
      },
    }, 1_000, 100);

    const first = store.decideAndInsertRun(automation, 'webhook', 2_000, 2_000, {
      idempotencyKey: 'delivery-1',
      triggerSource: { type: 'webhook', id: 'route-1', deliveryId: 'delivery-1' },
      deliveryMode: 'localOnly',
    });
    expect(first.kind).toBe('started');

    const duplicate = store.decideAndInsertRun(automation, 'webhook', 3_000, 3_000, {
      idempotencyKey: 'delivery-1',
      triggerSource: { type: 'webhook', id: 'route-1', deliveryId: 'delivery-1' },
    });
    expect(duplicate.kind).toBe('skipped');
    expect(asDecision(duplicate).run?.id).toBe(asDecision(first).run!.id);
    expect(asDecision(duplicate).run?.triggerSource?.deliveryId).toBe('delivery-1');
    expect(asDecision(duplicate).run?.deliveryMode).toBe('localOnly');
  });

  it('records an idempotent preflight policy refusal as a skipped run', async () => {
    const automation = await store.create({
      name: 'Automatic provider check',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: 'notify', concurrencyPolicy: 'queue',
      action: { prompt: 'Check', workingDirectory: '/tmp', provider: 'auto' },
    }, 1_000, 100);

    const first = store.decideAndInsertRun(automation, 'manual', 2_000, 2_000, {
      idempotencyKey: 'mobile-run-1',
      preflightSkipReason: 'Resolved provider codex is excluded from automation',
    });
    expect(first.kind).toBe('skipped');
    expect(asDecision(first).run).toMatchObject({
      status: 'skipped', error: 'Resolved provider codex is excluded from automation',
      idempotencyKey: 'mobile-run-1',
    });

    const duplicate = store.decideAndInsertRun(automation, 'manual', 3_000, 3_000, {
      idempotencyKey: 'mobile-run-1',
      preflightSkipReason: 'Resolved provider codex is excluded from automation',
    });
    expect(duplicate.kind).toBe('skipped');
    expect(asDecision(duplicate).run?.id).toBe(asDecision(first).run?.id);
    expect(store.listRuns({ automationId: automation.id })).toHaveLength(1);
  });

  it('persists a webhook trigger configuration with its route and declarative filters', async () => {
    const automation = await store.create({
      name: 'Handle opened issue',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      trigger: {
        kind: 'webhook',
        routeId: 'route-issues',
        filters: [
          { path: 'issue.state', operator: 'equals', value: 'opened' },
          { path: 'repository.name', operator: 'contains', value: 'orchestrator' },
        ],
      },
      action: {
        prompt: 'Handle the issue',
        workingDirectory: '/tmp',
      },
    }, null, 100);

    expect(automation.trigger).toEqual({
      kind: 'webhook',
      routeId: 'route-issues',
      filters: [
        { path: 'issue.state', operator: 'equals', value: 'opened' },
        { path: 'repository.name', operator: 'contains', value: 'orchestrator' },
      ],
    });

    expect(await store.get(automation.id)).toMatchObject({
      trigger: automation.trigger,
    });
  });

  it('persists full output references when terminalizing runs', async () => {
    const automation = await store.create({
      name: 'Output check',
      schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
      missedRunPolicy: 'notify',
      concurrencyPolicy: 'skip',
      action: {
        prompt: 'Write output',
        workingDirectory: '/tmp',
      },
    }, 1_000, 100);

    const decision = store.decideAndInsertRun(automation, 'manual', 2_000, 2_000);
    expect(decision.kind).toBe('started');

    const completed = store.terminalizeRun(asDecision(decision).run!.id, 'succeeded', undefined, 'summary', {
      now: 3_000,
      outputFullRef: '/tmp/automation-output.json',
    });

    expect(completed?.outputFullRef).toBe('/tmp/automation-output.json');
    expect(completed?.outputSummary).toBe('summary');
  });

  describe('WS5 loop-linked runs', () => {
    async function startRunningRun(): Promise<{ automationId: string; runId: string }> {
      const automation = await store.create({
        name: 'Webhook loop',
        schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: {
          prompt: 'Fix the reported issue',
          workingDirectory: '/tmp',
          loop: { verifyCommand: 'npm test' },
        },
      }, 1_000, 100);
      const decision = store.decideAndInsertRun(automation, 'webhook', 2_000, 2_000);
      if (decision.kind !== 'started') throw new Error(`expected started, got ${decision.kind}`);
      return { automationId: automation.id, runId: decision.run.id };
    }

    it('attachLoopRun round-trips loopRunId and preserves the loop action in the snapshot', async () => {
      const { runId } = await startRunningRun();
      const attached = store.attachLoopRun(runId, 'loop-run-42', 3_000);
      expect(attached?.loopRunId).toBe('loop-run-42');
      expect(attached?.configSnapshot?.action.loop?.verifyCommand).toBe('npm test');
      expect(store.getRun(runId)?.loopRunId).toBe('loop-run-42');
    });

    it.each(['get', 'list'] as const)('%s counts a paused loop run as unread', async (read) => {
      const { automationId, runId } = await startRunningRun();
      store.attachLoopRun(runId, 'loop-run-42', 3_000);
      store.terminalizeRun(runId, 'needs-attention', 'Loop paused for sign-off', undefined, 4_000);

      const automation = read === 'get'
        ? await store.get(automationId)
        : (await store.list()).find(item => item.id === automationId);

      expect(automation?.unreadRunCount).toBe(1);
      expect(store.getRun(runId)).toMatchObject({ status: 'needs-attention', seenAt: null });
    });

    it('markSeen all durably clears a paused loop run while leaving a later run unseen', async () => {
      const { automationId, runId } = await startRunningRun();
      store.attachLoopRun(runId, 'loop-run-42', 3_000);
      store.terminalizeRun(runId, 'needs-attention', 'Loop paused for sign-off', undefined, 4_000);
      const next = store.decideAndInsertRun(await store.get(automationId), 'manual', 5_000, 5_000);
      expect(next.kind).toBe('started');
      if (next.kind !== 'started') throw new Error(`expected started, got ${next.kind}`);

      store.markSeen({ all: true }, 6_000);

      expect(store.getRun(runId)?.seenAt).toBe(6_000);
      expect((await store.get(automationId))?.unreadRunCount).toBe(0);
      expect((await store.list()).find(item => item.id === automationId)?.unreadRunCount).toBe(0);
      expect(store.getRun(next.run.id)?.seenAt).toBeNull();
    });

    it('failRunningRuns skips loop-linked runs (loops recover across restarts) and lists them for re-tracking', async () => {
      const { runId } = await startRunningRun();
      store.attachLoopRun(runId, 'loop-run-42', 3_000);

      const failed = store.failRunningRuns('App restarted', 4_000);
      expect(failed.map((run) => run.id)).not.toContain(runId);
      expect(store.getRun(runId)?.status).toBe('running');

      const linked = store.listRunningLoopLinkedRuns();
      expect(linked.map((run) => run.id)).toContain(runId);
    });
  });

  describe('recordRunOutcome (failure tracking + auto-disable)', () => {
    const oneTime: AutomationSchedule = { type: 'oneTime', runAt: 1_000 };
    async function makeAutomation(
      target: AutomationStore = store,
      schedule: AutomationSchedule = { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
    ): Promise<string> {
      const automation = await target.create({
        name: 'Flaky job',
        schedule,
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Do thing', workingDirectory: '/tmp' },
      }, 1_000, 100);
      return automation.id;
    }

    it('increments the streak and records the failure summary, staying enabled below threshold', async () => {
      const id = await makeAutomation();

      const first = store.recordRunOutcome(id, 'failed', 'boom', 5_000);
      expect(first.autoDisabled).toBe(false);
      expect(first.automation?.consecutiveFailures).toBe(1);
      expect(first.automation?.lastFailureReason).toBe('boom');
      expect(first.automation?.lastFailureAt).toBe(5_000);
      expect(first.automation?.enabled).toBe(true);

      const second = store.recordRunOutcome(id, 'failed', 'boom again', 6_000);
      expect(second.autoDisabled).toBe(false);
      expect(second.automation?.consecutiveFailures).toBe(2);
      expect(second.automation?.lastFailureReason).toBe('boom again');
    });

    it('resets the streak and clears the failure summary on success', async () => {
      const id = await makeAutomation();
      store.recordRunOutcome(id, 'failed', 'boom', 5_000);
      store.recordRunOutcome(id, 'failed', 'boom', 6_000);

      const ok = store.recordRunOutcome(id, 'succeeded', undefined, 7_000);
      expect(ok.autoDisabled).toBe(false);
      expect(ok.automation?.consecutiveFailures).toBe(0);
      expect(ok.automation?.lastFailureAt).toBeNull();
      expect(ok.automation?.lastFailureReason).toBeNull();
    });

    it('auto-disables a one-time job once the consecutive-failure threshold is reached', async () => {
      const lowThresholdStore = new AutomationStore(db, fakeAttachmentService(), 3);
      const id = await makeAutomation(lowThresholdStore, oneTime);

      expect(lowThresholdStore.recordRunOutcome(id, 'failed', 'e', 1).autoDisabled).toBe(false);
      expect(lowThresholdStore.recordRunOutcome(id, 'failed', 'e', 2).autoDisabled).toBe(false);
      const third = lowThresholdStore.recordRunOutcome(id, 'failed', 'e', 3);
      expect(third.autoDisabled).toBe(true);
      expect(third.automation?.enabled).toBe(false);
      expect(third.automation?.consecutiveFailures).toBe(3);

      // Already disabled — does not re-report autoDisabled on the next failure.
      const fourth = lowThresholdStore.recordRunOutcome(id, 'failed', 'e', 4);
      expect(fourth.autoDisabled).toBe(false);
      expect(fourth.automation?.enabled).toBe(false);
      expect(fourth.automation?.consecutiveFailures).toBe(4);
    });

    it('ignores skipped and cancelled outcomes (they do not break the streak)', async () => {
      const id = await makeAutomation();
      store.recordRunOutcome(id, 'failed', 'boom', 5_000);

      const skipped = store.recordRunOutcome(id, 'skipped', 'concurrency', 6_000);
      expect(skipped.automation).toBeNull();
      expect(skipped.autoDisabled).toBe(false);

      const after = await store.get(id);
      expect(after?.consecutiveFailures).toBe(1);
      expect(after?.lastFailureReason).toBe('boom');
    });

    it('clears the failure streak when a disabled automation is re-enabled', async () => {
      const lowThresholdStore = new AutomationStore(db, fakeAttachmentService(), 2);
      const id = await makeAutomation(lowThresholdStore, oneTime);
      lowThresholdStore.recordRunOutcome(id, 'failed', 'e', 1);
      const disabled = lowThresholdStore.recordRunOutcome(id, 'failed', 'e', 2);
      expect(disabled.autoDisabled).toBe(true);

      const reEnabled = await lowThresholdStore.update(id, { enabled: true }, undefined, 9_000);
      expect(reEnabled.enabled).toBe(true);
      expect(reEnabled.consecutiveFailures).toBe(0);
      expect(reEnabled.lastFailureAt).toBeNull();
      expect(reEnabled.lastFailureReason).toBeNull();
    });

    it('uses a sane default threshold', () => {
      expect(DEFAULT_MAX_CONSECUTIVE_FAILURES).toBeGreaterThan(0);
    });
  });

  describe('insertRetryRun (B10b retry tracking)', () => {
    async function makeAutomation(): Promise<ReturnType<AutomationStore['decideAndInsertRun']> & { kind: 'started'; automationId: string }> {
      const automation = await store.create({
        name: 'Retry job',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Do thing', workingDirectory: '/tmp' },
      }, 1_000, 100);
      const decision = store.decideAndInsertRun(automation, 'scheduled', 1_000, 1_000, { maxAttempts: 3, attempt: 1 });
      return { ...decision, automationId: automation.id } as ReturnType<AutomationStore['decideAndInsertRun']> & { kind: 'started'; automationId: string };
    }

    it('creates a new run record with incremented attempt number', async () => {
      const decision = await makeAutomation();
      expect(decision.kind).toBe('started');
      if (decision.kind !== 'started') return;
      const original = decision.run;
      expect(original.attempt).toBe(1);
      expect(original.maxAttempts).toBe(3);

      // Terminalize as failed
      store.terminalizeRun(original.id, 'failed', 'transient error', undefined, 2_000);

      const retryRun = store.insertRetryRun(original, 2, 3, 3_000, 3_000);
      expect(retryRun).not.toBeNull();
      expect(retryRun?.attempt).toBe(2);
      expect(retryRun?.maxAttempts).toBe(3);
      expect(retryRun?.automationId).toBe(original.automationId);
      expect(retryRun?.status).toBe('running');
      expect(retryRun?.trigger).toBe('scheduled');
    });

    it('preserves the original config snapshot in the retry run', async () => {
      const decision = await makeAutomation();
      if (decision.kind !== 'started') return;
      const original = decision.run;
      store.terminalizeRun(original.id, 'failed', 'boom', undefined, 2_000);

      const retryRun = store.insertRetryRun(original, 2, 3, 3_000, 3_000);
      expect(retryRun?.configSnapshot?.action.prompt).toBe('Do thing');
      expect(retryRun?.configSnapshot?.action.workingDirectory).toBe('/tmp');
    });

    it('returns null when the automation no longer exists', async () => {
      const decision = await makeAutomation();
      if (decision.kind !== 'started') return;
      const original = decision.run;
      store.terminalizeRun(original.id, 'failed', 'boom', undefined, 2_000);
      db.prepare('DELETE FROM automations WHERE id = ?').run(original.automationId);

      const retryRun = store.insertRetryRun(original, 2, 3, 3_000, 3_000);
      expect(retryRun).toBeNull();
    });
  });

  describe('attempt and maxAttempts columns on runs', () => {
    it('defaults to attempt=1 maxAttempts=1 when not specified', async () => {
      const automation = await store.create({
        name: 'Default run',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Go', workingDirectory: '/tmp' },
      }, 1_000, 100);
      const decision = store.decideAndInsertRun(automation, 'scheduled', 1_000, 1_000);
      expect(decision.kind).toBe('started');
      if (decision.kind !== 'started') return;
      expect(decision.run.attempt).toBe(1);
      expect(decision.run.maxAttempts).toBe(1);
    });

    it('persists custom attempt and maxAttempts values', async () => {
      const automation = await store.create({
        name: 'Custom attempt',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Go', workingDirectory: '/tmp' },
      }, 1_000, 100);
      const decision = store.decideAndInsertRun(automation, 'manual', 1_000, 1_000, {
        attempt: 2,
        maxAttempts: 5,
      });
      expect(decision.kind).toBe('started');
      if (decision.kind !== 'started') return;
      expect(decision.run.attempt).toBe(2);
      expect(decision.run.maxAttempts).toBe(5);
    });
  });

  describe('workspace id', () => {
    it('derives a normalized workspace id from the working directory', async () => {
      const automation = await store.create({
        name: 'Cased dir',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Go', workingDirectory: '/Users/James/Repo' },
      }, 1_000, 100);
      expect(automation.workspaceId).toBe('/users/james/repo');

      const reread = await store.get(automation.id);
      expect(reread?.workspaceId).toBe('/users/james/repo');
    });

    it('uses the no-workspace sentinel when the directory is blank', async () => {
      const automation = await store.create({
        name: 'No dir',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Go', workingDirectory: '   ' },
      }, 1_000, 100);
      expect(automation.workspaceId).toBe('__no_workspace__');
    });

    it('re-syncs the workspace id when the working directory changes', async () => {
      const automation = await store.create({
        name: 'Movable',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Go', workingDirectory: '/tmp/a' },
      }, 1_000, 100);
      expect(automation.workspaceId).toBe('/tmp/a');

      const updated = await store.update(automation.id, {
        action: { prompt: 'Go', workingDirectory: '/tmp/B' },
      }, 1_000);
      expect(updated.workspaceId).toBe('/tmp/b');
    });
  });

  describe('markSeen', () => {
    it('clears unread terminal runs across automations without touching in-flight ones', async () => {
      const first = await store.create({
        name: 'First',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Go', workingDirectory: '/tmp' },
      }, 1_000, 100);
      const second = await store.create({
        name: 'Second',
        schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' },
        missedRunPolicy: 'notify',
        concurrencyPolicy: 'skip',
        action: { prompt: 'Go', workingDirectory: '/tmp' },
      }, 1_000, 100);

      const firstDecision = store.decideAndInsertRun(first, 'manual', 1_000, 1_000);
      const secondDecision = store.decideAndInsertRun(second, 'manual', 1_000, 1_000);
      expect(firstDecision.kind).toBe('started');
      expect(secondDecision.kind).toBe('started');
      if (firstDecision.kind !== 'started' || secondDecision.kind !== 'started') {
        return;
      }

      store.terminalizeRun(firstDecision.run.id, 'succeeded', undefined, 'done', 1_500);
      store.terminalizeRun(secondDecision.run.id, 'failed', 'boom', undefined, 1_500);

      const inflightDecision = store.decideAndInsertRun(first, 'manual', 2_000, 2_000);
      expect(inflightDecision.kind).toBe('started');
      if (inflightDecision.kind !== 'started') {
        return;
      }

      expect((await store.get(first.id))?.unreadRunCount).toBe(1);
      expect((await store.get(second.id))?.unreadRunCount).toBe(1);

      store.markSeen({ all: true }, 3_000);

      expect((await store.get(first.id))?.unreadRunCount).toBe(0);
      expect((await store.get(second.id))?.unreadRunCount).toBe(0);
      expect(store.getRun(firstDecision.run.id)?.seenAt).toBe(3_000);
      expect(store.getRun(secondDecision.run.id)?.seenAt).toBe(3_000);
      expect(store.getRun(inflightDecision.run.id)?.seenAt).toBeNull();
    });
  });

  describe('notes on a job', () => {
    const base = { name: 'Notes job', schedule: { type: 'cron' as const, expression: '*/5 * * * *', timezone: 'UTC' },
      action: { prompt: 'Check', workingDirectory: '/repo' } };

    it('attaches open notes, oldest first, to the job from get, list and the schedulable list', async () => {
      const job = await store.create(base, 1_000, 1);
      expect(job.notes).toEqual([]);
      const first = addNote(db, job.id, 'limit-hit', 'First note', 10);
      const second = addNote(db, job.id, 'limit-hit', 'Second note', 20);
      const expected = [{ id: first.id, kind: 'limit-hit', text: 'First note', createdAt: 10 },
        { id: second.id, kind: 'limit-hit', text: 'Second note', createdAt: 20 }];
      expect((await store.get(job.id))?.notes).toEqual(expected);
      expect((await store.list())[0]?.notes).toEqual(expected);
      expect(store.listSchedulable()[0]?.notes).toEqual(expected);
    });

    it('resolveNote on update dismisses only that note and keeps the rest of the job as it was', async () => {
      const job = await store.create(base, 1_000, 1);
      const first = addNote(db, job.id, 'limit-hit', 'First note', 10);
      const second = addNote(db, job.id, 'limit-hit', 'Second note', 20);
      const updated = await store.update(job.id, { resolveNote: { id: first.id } }, undefined, 30);
      expect(updated.notes?.map(note => note.id)).toEqual([second.id]);
      expect(updated).toMatchObject({ name: 'Notes job', enabled: true, nextFireAt: 1_000 });
      expect(db.prepare('SELECT resolved_at FROM automation_notes WHERE id = ?').get(first.id)).toEqual({ resolved_at: 30 });
    });

    it("does not let one job dismiss another job's note, and ignores an unknown note", async () => {
      const job = await store.create(base, 1_000, 1);
      const other = await store.create({ ...base, name: 'Other' }, 1_000, 1);
      const note = addNote(db, job.id, 'limit-hit', 'Mine', 10);
      expect((await store.update(other.id, { resolveNote: { id: note.id } }, undefined, 30)).notes).toEqual([]);
      expect((await store.get(job.id))?.notes).toHaveLength(1);
      expect((await store.update(job.id, { resolveNote: { id: 'missing' } }, undefined, 31)).notes).toHaveLength(1);
    });

    it('removes a job\'s notes with the job', async () => {
      const job = await store.create(base, 1_000, 1);
      addNote(db, job.id, 'limit-hit', 'Gone soon', 10);
      await store.delete(job.id);
      expect(db.prepare('SELECT COUNT(*) AS n FROM automation_notes').get()).toEqual({ n: 0 });
    });
  });
});

describe('AutomationStore actions saved with the removed Gemini CLI', () => {
  it('reads the automation and its runs as Antigravity', async () => {
    const db = createDb();
    const store = new AutomationStore(db, fakeAttachmentService());
    const action = { prompt: 'Check', workingDirectory: '/tmp', provider: 'gemini' as never, model: 'gemini-3-flash-preview' };
    const saved = await store.create(
      { name: 'Old', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' }, action }, 100,
    );
    const started = asDecision(store.decideAndInsertRun(saved, 'manual', 2_000, 2_000));
    const runId = started.run!.id;

    const read = await store.get(saved.id);
    expect(read?.action).toMatchObject({ provider: 'antigravity', prompt: 'Check' });
    expect(read?.action.model).toBeUndefined();
    db.prepare('UPDATE automation_runs SET config_snapshot_json = ? WHERE id = ?')
      .run(JSON.stringify({ name: 'Old', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' }, action }), runId);
    expect(store.getRun(runId)?.configSnapshot?.action.provider).toBe('antigravity');

    db.prepare("UPDATE automation_runs SET status = 'succeeded' WHERE id = ?").run(runId);
    expect(store.getRun(runId)?.configSnapshot?.action.provider).toBe('antigravity');
    expect(store.getRun(runId)?.configSnapshot?.action.model).toBeUndefined();
    db.close();
  });

  it('sends a finished Gemini run to the screen and retries it on Antigravity', async () => {
    const db = createDb();
    const store = new AutomationStore(db, fakeAttachmentService());
    const action = { prompt: 'Check', workingDirectory: '/tmp', provider: 'gemini' as never, model: 'gemini-3-flash-preview' };
    const saved = await store.create(
      { name: 'Old', schedule: { type: 'cron', expression: '0 * * * *', timezone: 'UTC' }, action }, 100,
    );
    const started = asDecision(store.decideAndInsertRun(saved, 'manual', 2_000, 2_000, { maxAttempts: 3, attempt: 1 }));
    const original = started.run!;
    // A run saved before the update: its snapshot still names the Gemini CLI.
    const row = db.prepare('SELECT config_snapshot_json FROM automation_runs WHERE id = ?')
      .get(original.id) as { config_snapshot_json: string };
    const snapshot = JSON.parse(row.config_snapshot_json) as { action: Record<string, unknown> };
    db.prepare('UPDATE automation_runs SET config_snapshot_json = ? WHERE id = ?')
      .run(JSON.stringify({ ...snapshot, action: { ...snapshot.action, provider: 'gemini', model: 'gemini-3-flash-preview' } }), original.id);

    const finished = store.terminalizeRun(original.id, 'failed', 'boom', undefined, 3_000);
    expect(finished?.configSnapshot?.action.provider).toBe('antigravity');
    expect(validateRendererEventPayload(
      IPC_CHANNELS.AUTOMATION_RUN_CHANGED, { run: finished, automationId: saved.id },
    )).toBe(true);

    const retry = store.insertRetryRun(finished!, 2, 3, 4_000, 4_000);
    const stored = db.prepare('SELECT config_snapshot_json FROM automation_runs WHERE id = ?')
      .get(retry!.id) as { config_snapshot_json: string };
    const storedAction = (JSON.parse(stored.config_snapshot_json) as { action: Record<string, unknown> }).action;
    expect(storedAction['provider']).toBe('antigravity');
    expect(storedAction['model']).toBeUndefined();
    db.close();
  });
});
