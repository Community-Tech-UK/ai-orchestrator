import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SqliteDriver } from '../db/sqlite-driver';
import { createMigrationsTable, createTables, runMigrations } from '../persistence/rlm/rlm-schema';
import { AutomationStore } from './automation-store';
import type { AutomationAttachmentService } from './automation-attachment-service';
import { writeRunResult } from './automation-run-facts';
import { readMonitorState } from './automation-monitor';
import { useSqliteTemplate } from '../db/sqlite-template.test-helpers';
import type { AutomationAction, AutomationTrigger } from '../../shared/types/automation.types';

const rlmTemplate = useSqliteTemplate((db) => {
  db.pragma('foreign_keys = ON');
  createTables(db); createMigrationsTable(db); runMigrations(db);
});

const MIN = 60_000;
const SMALL = 100_000;
const LARGE = 3_000_000;
const CRON = { type: 'cron', expression: '0 * * * *', timezone: 'UTC' } as const;

describe('a job that keeps finding nothing moves to a cheaper model', () => {
  let db: SqliteDriver;
  let store: AutomationStore;
  let clock: number;
  beforeEach(() => {
    db = rlmTemplate.open(); db.pragma('foreign_keys = ON');
    store = new AutomationStore(db, { prepare: async () => [], replacePrepared: () => undefined,
      listForAutomation: async () => [] } as unknown as AutomationAttachmentService);
    clock = 1_800_000_000_000;
  });
  afterEach(() => db.close());

  const opusAction = (overrides: Partial<AutomationAction> = {}): AutomationAction =>
    ({ prompt: 'Check the leads panel', workingDirectory: '/repo', provider: 'claude', model: 'opus', reasoningEffort: 'high', ...overrides });
  const seed = (action: AutomationAction = opusAction(), schedule: Parameters<AutomationStore['create']>[0]['schedule'] = CRON) =>
    store.create({ name: 'Leads check', schedule, action }, clock + 60 * MIN, clock);

  interface RunOptions { trigger?: AutomationTrigger; tokens?: number | null; quiet?: boolean; reports?: boolean; partial?: boolean; fail?: boolean }
  /** One run from start to finish; a quiet one ends with the quiet line, one that "reports something" files a result with `done`. */
  async function run(id: string, { trigger = 'scheduled', tokens = SMALL, quiet = true, reports = false, partial = false, fail = false }: RunOptions = {}) {
    clock += 60 * MIN;
    const decision = store.decideAndInsertRun(await store.get(id), trigger, clock, clock) as { kind: string; run?: { id: string } };
    expect(decision.kind).toBe('started');
    const runId = decision.run!.id;
    if (tokens !== null) db.prepare('INSERT INTO automation_run_facts(run_id, processed_tokens) VALUES (?, ?)').run(runId, tokens);
    if (reports) writeRunResult(db, runId, { outcome: 'done', notify: false });
    const quietReply = quiet && !reports && !fail && !partial;
    store.terminalizeRun(runId, fail ? 'failed' : 'succeeded', fail ? 'boom' : undefined, undefined, { now: clock, quietReply, partial });
    // The runner files a quiet reply's outcome just after the run is recorded, as it does here.
    if (quietReply) db.prepare("UPDATE automation_runs SET outcome = 'quiet' WHERE id = ?").run(runId);
    return store.getRun(runId)!;
  }
  async function quietRuns(id: string, count: number, options: RunOptions = {}) {
    for (let i = 0; i < count; i++) await run(id, options);
  }
  const model = async (id: string) => { const action = (await store.get(id))!.action; return [action.model, action.reasoningEffort]; };
  const moveRow = (id: string) => db.prepare('SELECT * FROM automation_model_moves WHERE automation_id = ?').get<{ state: string; original_model: string; original_effort: string | null; runs_since: number }>(id);
  const notes = async (id: string) => (await store.get(id))!.notes!;
  const snapshotModel = (runId: string) => [store.getRun(runId)!.configSnapshot!.action.model, store.getRun(runId)!.configSnapshot!.action.reasoningEffort];

  async function movedJob() {
    const job = await seed();
    await quietRuns(job.id, 10);
    expect(moveRow(job.id)?.state).toBe('moved');
    return job;
  }

  describe('moving', () => {
    it('keeps the model and effort approved through an agent on the next scheduled run', async () => {
      const job = await seed(opusAction({ yoloMode: false, executionAuthority: {
        provider: 'claude', model: 'opus', modelTier: 'powerful', reasoningEffort: 'high', yoloMode: false,
      } }));
      await quietRuns(job.id, 10);
      expect(await model(job.id)).toEqual(['opus', 'high']);
      expect(snapshotModel((await run(job.id)).id)).toEqual(['opus', 'high']);
      expect(moveRow(job.id)).toBeUndefined();
    });

    it('moves a pinned Opus job after ten small quiet runs, with one note and a record of what it had', async () => {
      const job = await seed();
      await quietRuns(job.id, 9);
      expect(await model(job.id)).toEqual(['opus', 'high']);
      expect(moveRow(job.id)).toBeUndefined();
      await run(job.id);
      expect(await model(job.id)).toEqual(['sonnet', 'low']);
      expect(moveRow(job.id)).toMatchObject({ state: 'moved', original_model: 'opus', original_effort: 'high', runs_since: 0 });
      expect(await notes(job.id)).toEqual([expect.objectContaining({ kind: 'model-moved',
        text: 'Leads check had nothing to report in its last 10 runs, so Harness moved it from Opus to Sonnet at low effort to save tokens. '
          + 'One run in ten still uses Opus, and the first run that reports something puts it back.' })]);
      expect((await store.get(job.id))!.monitorState).toMatchObject({ modelMove: 'moved', quietRuns: 10 });
    });

    it('moves a job once: later quiet runs add no second note', async () => {
      const job = await movedJob();
      await quietRuns(job.id, 3);
      expect(await notes(job.id)).toHaveLength(1);
      expect(moveRow(job.id)?.runs_since).toBe(3);
    });

    it('keeps a job whose quiet runs are large, and shows the 30-day token figure instead', async () => {
      const job = await seed();
      await quietRuns(job.id, 10, { tokens: LARGE });
      expect(await model(job.id)).toEqual(['opus', 'high']);
      expect(moveRow(job.id)).toBeUndefined();
      expect(await notes(job.id)).toEqual([]);
      expect((await store.get(job.id))!.monitorState).toMatchObject({ quietRuns: 10, quietTokens: 30_000_000 });
      expect((await store.get(job.id))!.monitorState?.modelMove).toBeUndefined();
    });

    it('moves a job whose average is below the line even when one run was large', async () => {
      const job = await seed();
      await quietRuns(job.id, 9, { tokens: 1_000_000 });
      await run(job.id, { tokens: 4_000_000 });
      expect(await model(job.id)).toEqual(['sonnet', 'low']);
    });

    it('leaves runs with no usage record out of the average, and does not move a job none of them have it for', async () => {
      const job = await seed();
      await quietRuns(job.id, 10, { tokens: null });
      expect(moveRow(job.id)).toBeUndefined();
      const other = await seed();
      await quietRuns(other.id, 9, { tokens: null });
      await run(other.id, { tokens: LARGE });
      expect(moveRow(other.id)).toBeUndefined();
    });

    it('sums only quiet runs (not the one that reported something) created in the last 30 days', async () => {
      const job = await seed();
      await quietRuns(job.id, 10, { tokens: LARGE });
      await run(job.id, { tokens: 7_000_000, quiet: false, reports: true });
      await quietRuns(job.id, 10, { tokens: LARGE });
      expect(readMonitorState(db, job.id, clock).quietTokens).toBe(60_000_000);
      expect(readMonitorState(db, job.id, clock + 31 * 24 * 60 * MIN).quietTokens).toBe(0);
    });

    it.each([
      ['a Sonnet job', opusAction({ model: 'sonnet', reasoningEffort: 'low' })],
      ['a Haiku job', opusAction({ model: 'haiku' })],
      ['a job with no pinned model', opusAction({ model: undefined })],
      ['a Codex job', opusAction({ provider: 'codex', model: 'opus-like' })],
      ['a job with an automatic provider', opusAction({ provider: 'auto' })],
      ['a loop', opusAction({ loop: { prompt: 'x' } as never })],
      ['a system-made job', opusAction({ systemAction: { type: 'loopProviderLimitResume', loopRunId: 'x' } })],
    ])('does not move %s', async (_name, action) => {
      const job = await seed(action);
      await quietRuns(job.id, 10);
      expect(moveRow(job.id)).toBeUndefined();
      expect((await store.get(job.id))!.action.model).toBe(action.model);
    });

    it('does not move a job that was switched off while its tenth run was going', async () => {
      const job = await seed();
      await quietRuns(job.id, 9);
      clock += MIN;
      const started = store.decideAndInsertRun(await store.get(job.id), 'scheduled', clock, clock) as { run: { id: string } };
      db.prepare('UPDATE automations SET enabled = 0 WHERE id = ?').run(job.id);
      store.terminalizeRun(started.run.id, 'succeeded', undefined, undefined, { now: clock, quietReply: true });
      expect(moveRow(job.id)).toBeUndefined();
    });

    it('does not move a one-time job', async () => {
      const job = await seed(opusAction(), { type: 'oneTime', runAt: clock + MIN, timezone: 'UTC' });
      db.prepare('INSERT INTO automation_monitor_state(automation_id, quiet_runs) VALUES (?, 9)').run(job.id);
      await run(job.id);
      expect((await store.get(job.id))!.monitorState?.quietRuns).toBe(10);
      expect(moveRow(job.id)).toBeUndefined();
    });

    it('does not move a job whose tenth quiet run was not preceded by nine quiet runs', async () => {
      const job = await seed();
      await quietRuns(job.id, 5);
      await run(job.id, { quiet: false, reports: true });
      await quietRuns(job.id, 9);
      expect(moveRow(job.id)).toBeUndefined();
      await run(job.id);
      expect(moveRow(job.id)?.state).toBe('moved');
    });
  });

  describe('one run in ten keeps the original model', () => {
    it('snapshots the tenth scheduled run after the move with Opus and every other with Sonnet', async () => {
      const job = await movedJob();
      const snapshots: unknown[][] = [];
      for (let i = 0; i < 11; i++) snapshots.push(snapshotModel((await run(job.id)).id));
      expect(snapshots.map(entry => entry[0])).toEqual([...Array(9).fill('sonnet'), 'opus', 'sonnet']);
      expect(snapshots[9]).toEqual(['opus', 'high']);
      expect(snapshots[0]).toEqual(['sonnet', 'low']);
      // The job itself stays on the cheaper model.
      expect(await model(job.id)).toEqual(['sonnet', 'low']);
    });

    it('counts runs when they are created, so ten runs queued behind a running one still include one on Opus', async () => {
      const job = await movedJob();
      db.prepare("UPDATE automations SET concurrency_policy = 'queue' WHERE id = ?").run(job.id);
      const models: unknown[] = [];
      for (let i = 0; i < 10; i++) {
        clock += MIN;
        const decision = store.decideAndInsertRun(await store.get(job.id), 'scheduled', clock, clock) as { kind: string; run: { id: string } };
        expect(decision.kind).toBe(i === 0 ? 'started' : 'queued');
        models.push(snapshotModel(decision.run.id)[0]);
      }
      expect(models).toEqual([...Array(9).fill('sonnet'), 'opus']);
      expect(moveRow(job.id)?.runs_since).toBe(10);
    });

    it('does not count a retry of a run, which keeps its own turn', async () => {
      const job = await movedJob();
      const first = await run(job.id, { fail: true });
      const retry = store.insertRetryRun(first, 2, 3, clock + MIN, clock);
      expect(retry).not.toBeNull();
      expect(moveRow(job.id)?.runs_since).toBe(1);
    });

    it('does not change the snapshot of a manual run, even when it is the tenth', async () => {
      const job = await movedJob();
      await quietRuns(job.id, 9);
      expect(snapshotModel((await run(job.id, { trigger: 'manual' })).id)).toEqual(['sonnet', 'low']);
    });
  });

  describe('going back by itself', () => {
    it('puts the original model and effort back on the first scheduled run that reports something, and never moves the job again', async () => {
      const job = await movedJob();
      await quietRuns(job.id, 2);
      await run(job.id, { quiet: false, reports: true });
      expect(await model(job.id)).toEqual(['opus', 'high']);
      expect(moveRow(job.id)).toMatchObject({ state: 'returned', original_model: 'opus' });
      expect(await notes(job.id)).toEqual([]);
      expect((await store.get(job.id))!.monitorState?.modelMove).toBe('returned');
      await quietRuns(job.id, 12);
      expect(await model(job.id)).toEqual(['opus', 'high']);
      expect(await notes(job.id)).toEqual([]);
    });

    it('also counts a catch-up run that reports something', async () => {
      const job = await movedJob();
      await run(job.id, { trigger: 'catchUp', quiet: false, reports: true });
      expect(await model(job.id)).toEqual(['opus', 'high']);
    });

    it('also counts a succeeded run with no result at all, which said something', async () => {
      const job = await movedJob();
      await run(job.id, { quiet: false });
      expect(await model(job.id)).toEqual(['opus', 'high']);
    });

    it('is not undone by a failed run, a Run now run that reports something, a webhook run or a partial run', async () => {
      const job = await movedJob();
      await run(job.id, { fail: true });
      await run(job.id, { trigger: 'manual', quiet: false, reports: true });
      await run(job.id, { trigger: 'webhook', quiet: false, reports: true });
      await run(job.id, { partial: true, quiet: false, reports: true });
      expect(await model(job.id)).toEqual(['sonnet', 'low']);
      expect(moveRow(job.id)).toMatchObject({ state: 'moved', runs_since: 2 });
      expect(await notes(job.id)).toHaveLength(1);
    });

    it('keeps the job on the cheaper model when the user changed it, and just closes the move', async () => {
      const job = await movedJob();
      db.prepare("UPDATE automations SET action_json = json_set(action_json, '$.model', 'haiku') WHERE id = ?").run(job.id);
      await run(job.id, { quiet: false, reports: true });
      expect(await model(job.id)).toEqual(['haiku', 'low']);
      expect(moveRow(job.id)?.state).toBe('returned');
    });

    it('does not count skipped runs toward the one in ten', async () => {
      const job = await movedJob();
      clock += MIN;
      const decision = store.decideAndInsertRun(await store.get(job.id), 'scheduled', clock, clock, { preflightSkipReason: 'No computer' }) as { kind: string };
      expect(decision.kind).toBe('skipped');
      expect(moveRow(job.id)?.runs_since).toBe(0);
    });
  });

  describe('editing a moved job', () => {
    it('closes an earlier move when an agent pins the cheaper model, so it cannot restore higher limits', async () => {
      const job = await movedJob();
      await quietRuns(job.id, 9);
      const action = (await store.get(job.id))!.action;
      await store.update(job.id, { action: { ...action, yoloMode: false, executionAuthority: {
        provider: 'claude', model: 'sonnet', modelTier: 'balanced', reasoningEffort: 'low', yoloMode: false,
      } } }, undefined, clock);
      expect(snapshotModel((await run(job.id, { reports: true })).id)).toEqual(['sonnet', 'low']);
      expect(await model(job.id)).toEqual(['sonnet', 'low']);
      expect(moveRow(job.id)?.state).toBe('returned');
    });

    it('closes the move without restoring when the user changes the model or the effort', async () => {
      const byModel = await movedJob();
      await store.update(byModel.id, { action: { ...(await store.get(byModel.id))!.action, model: 'haiku' } }, undefined, clock);
      expect(await model(byModel.id)).toEqual(['haiku', 'low']);
      expect(moveRow(byModel.id)?.state).toBe('returned');
      expect(await notes(byModel.id)).toEqual([]);
      const byEffort = await movedJob();
      await store.update(byEffort.id, { action: { ...(await store.get(byEffort.id))!.action, reasoningEffort: 'medium' } }, undefined, clock);
      expect(await model(byEffort.id)).toEqual(['sonnet', 'medium']);
      expect(moveRow(byEffort.id)?.state).toBe('returned');
      await quietRuns(byEffort.id, 12);
      expect(await model(byEffort.id)).toEqual(['sonnet', 'medium']);
    });

    it("leaves a moved job moved when a save carries the whole action with the same model and effort (the page's save)", async () => {
      const job = await movedJob();
      await quietRuns(job.id, 2);
      const stored = (await store.get(job.id))!;
      await store.update(job.id, { name: 'Leads check (renamed)', action: { ...stored.action, executionAuthority: undefined } }, undefined, clock);
      await store.update(job.id, { schedule: { ...CRON, expression: '30 * * * *' }, action: { ...stored.action } }, clock + MIN, clock);
      await store.update(job.id, { enabled: false }, null, clock);
      await store.update(job.id, { enabled: true }, clock + MIN, clock);
      expect(await model(job.id)).toEqual(['sonnet', 'low']);
      expect(moveRow(job.id)).toMatchObject({ state: 'moved', runs_since: 2 });
      expect(await notes(job.id)).toHaveLength(1);
      await run(job.id, { quiet: false, reports: true });
      expect(await model(job.id)).toEqual(['opus', 'high']);
    });

    it('keeps the returned mark when the prompt is edited, so the job is not moved again', async () => {
      const job = await movedJob();
      await run(job.id, { quiet: false, reports: true });
      await store.update(job.id, { action: { ...(await store.get(job.id))!.action, prompt: 'A new prompt' } }, undefined, clock);
      expect((await store.get(job.id))!.monitorState).toMatchObject({ quietRuns: 0, modelMove: 'returned' });
      await quietRuns(job.id, 12);
      expect(await model(job.id)).toEqual(['opus', 'high']);
      expect(moveRow(job.id)?.state).toBe('returned');
    });

    it('removes the move record with the job', async () => {
      const job = await movedJob();
      await store.delete(job.id);
      expect(moveRow(job.id)).toBeUndefined();
    });
  });

  describe('the "Put it back" click', () => {
    it('restores the model and effort, closes the move and resolves the note', async () => {
      const job = await movedJob();
      const [note] = await notes(job.id);
      await store.update(job.id, { resolveNote: { id: note!.id, putBack: true } }, undefined, clock);
      expect(await model(job.id)).toEqual(['opus', 'high']);
      expect(moveRow(job.id)?.state).toBe('returned');
      expect(await notes(job.id)).toEqual([]);
      await quietRuns(job.id, 12);
      expect(await model(job.id)).toEqual(['opus', 'high']);
    });

    it('restores a job that had no effort set to none again', async () => {
      const job = await seed(opusAction({ reasoningEffort: undefined }));
      await quietRuns(job.id, 10);
      expect(await model(job.id)).toEqual(['sonnet', 'low']);
      const [note] = await notes(job.id);
      await store.update(job.id, { resolveNote: { id: note!.id, putBack: true } }, undefined, clock);
      expect(await model(job.id)).toEqual(['opus', undefined]);
    });

    it('"Got it" only dismisses the note: the job stays moved and still goes back by itself', async () => {
      const job = await movedJob();
      const [note] = await notes(job.id);
      await store.update(job.id, { resolveNote: { id: note!.id } }, undefined, clock);
      expect(await notes(job.id)).toEqual([]);
      expect(await model(job.id)).toEqual(['sonnet', 'low']);
      expect(moveRow(job.id)?.state).toBe('moved');
      await run(job.id, { quiet: false, reports: true });
      expect(await model(job.id)).toEqual(['opus', 'high']);
    });

    it('ignores a note id that belongs to another job', async () => {
      const job = await movedJob();
      const other = await seed();
      const [note] = await notes(job.id);
      await store.update(other.id, { resolveNote: { id: note!.id, putBack: true } }, undefined, clock);
      expect(await model(job.id)).toEqual(['sonnet', 'low']);
      expect(await notes(job.id)).toHaveLength(1);
    });
  });
});
