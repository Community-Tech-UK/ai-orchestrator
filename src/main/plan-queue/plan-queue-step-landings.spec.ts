import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_QUEUE_CONFIG } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import { runLoopMigrations, runLoopMigrationsUpTo } from '../orchestration/loop-schema';
import { withStepLandedTick } from './plan-queue-document-status';
import { planSteps, stepTextCode } from './plan-queue-plan-extract';
import { recordStepLanding, settleLandedSteps, stepsToRun } from './plan-queue-sections';
import { newPlanQueueItem } from './plan-queue-state';
import { PlanQueueStore } from './plan-queue-store';
import type { StepLanding } from './plan-queue-step-landings-store';
import type { PlanQueueRun } from './plan-queue.types';

let db: SqliteDriver;
let folder: string;
let file: string;
let store: PlanQueueStore;
beforeEach(() => {
  db = new Database(':memory:') as unknown as SqliteDriver;
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'queue-step-landings-')));
  file = join(folder, 'big_plan.md');
});
afterEach(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });

function openStore(): void {
  runLoopMigrations(db);
  store = new PlanQueueStore(db);
  const run: PlanQueueRun = { id: 'run', parentInstanceId: 'chat', parentHistoryThreadId: null, kind: 'plans', workspaceCwd: folder, status: 'running',
    config: DEFAULT_PLAN_QUEUE_CONFIG.plans, relaxation: null, workerProvider: null, workerModel: null, startedAt: 1, endedAt: null };
  store.upsertRun(run);
}

/** A landed job for a step of the plan, saved as the queue saves one. */
function landedJob(id: string, section: number, createdAt = 10, commit = 'abc123456789') {
  const job = newPlanQueueItem(id, 'run', file, createdAt, { state: 'landed', section, landedCommit: commit });
  store.upsertItem(job);
  return job;
}

const PLAN = ['# Plan', '', '## Status', '', 'Under way.', '', '## Step 1. One', '', 'Words about one.', '', '## Step 2. Two', '', '- [ ] first', '- [x] second', '',
  '## Step 3. Three', '', '- [ ] only', ''].join('\n');
const write = (content: string) => writeFileSync(file, content);
const read = () => readFileSync(file, 'utf8');
const stepOf = (content: string, number: number) => planSteps(content)!.find(step => step.number === number)!;
const landing = (patch: Partial<StepLanding> & { section: number }): StepLanding =>
  ({ documentPath: file, landedCommit: 'abc123456789', landedAt: 5, textCode: null, openBoxes: null, tickWritten: false, ...patch });
/** A record as a landing writes it: the step's own code and open boxes from the plan as it is now. */
const recordOf = (content: string, section: number, tickWritten = false): StepLanding =>
  landing({ section, textCode: stepTextCode(content, stepOf(content, section)), openBoxes: stepOf(content, section).open, tickWritten });

describe('migration 064, the record of landed steps', () => {
  it('seeds one row per document and step from the newest landed job, with no code, no open count and no tick', () => {
    runLoopMigrationsUpTo(db, 63);
    db.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
      VALUES ('run', 'chat', 'plans', '/repo', 'running', '{}', 1, 1)`).run();
    db.prepare(`INSERT INTO plan_queue_runs (id, parent_instance_id, kind, workspace_cwd, status, config_json, started_at, updated_at)
      VALUES ('earlier', 'chat', 'plans', '/repo', 'completed', '{}', 1, 1)`).run();
    const insert = db.prepare(`INSERT INTO plan_queue_items (id, run_id, document_path, state, created_at, updated_at, section, landed_commit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    insert.run('old', 'earlier', '/repo/a_plan.md', 'landed', 1, 2, 1, 'older');
    insert.run('new', 'run', '/repo/a_plan.md', 'landed', 5, 6, 1, 'newer');
    insert.run('other', 'run', '/repo/a_plan.md', 'landed', 3, 4, 2, 'second');
    insert.run('open', 'run', '/repo/a_plan.md', 'queued', 7, 7, 3, null);
    insert.run('whole', 'run', '/repo/a_plan.md', 'landed', 8, 8, null, 'whole');
    insert.run('elsewhere', 'run', '/repo/b_plan.md', 'landed', 9, 9, 1, 'b');
    db.prepare(`INSERT INTO plan_queue_item_events (id, item_id, run_id, at, to_state, round, tokens) VALUES ('event', 'new', 'run', 5500, 'landed', 0, 0)`).run();
    runLoopMigrations(db);
    expect(db.prepare('SELECT * FROM plan_queue_step_landings ORDER BY document_path, section').all()).toEqual([
      { document_path: '/repo/a_plan.md', section: 1, landed_commit: 'newer', landed_at: 5500, text_code: null, open_boxes: null, tick_written: 0 },
      { document_path: '/repo/a_plan.md', section: 2, landed_commit: 'second', landed_at: 4, text_code: null, open_boxes: null, tick_written: 0 },
      { document_path: '/repo/b_plan.md', section: 1, landed_commit: 'b', landed_at: 9, text_code: null, open_boxes: null, tick_written: 0 },
    ]);
  });

  it('gives the store a table it can save to, read back and delete from', () => {
    openStore();
    const row = landing({ section: 2, textCode: 'abcdef0123456789', openBoxes: 1, tickWritten: true });
    store.stepLandings.save(row);
    store.stepLandings.save(landing({ section: 1 }));
    expect(store.stepLandings.list([file])).toEqual([landing({ section: 1 }), row]);
    store.stepLandings.save({ ...row, openBoxes: 0 });
    expect(store.stepLandings.list([file])[1]).toMatchObject({ openBoxes: 0 });
    store.stepLandings.delete([file], 2);
    expect(store.stepLandings.list([file]).map(entry => entry.section)).toEqual([1]);
    expect(store.stepLandings.list(['/elsewhere.md'])).toEqual([]);
  });
});

describe('stepTextCode', () => {
  const code = (content: string, number = 2) => stepTextCode(content, stepOf(content, number));

  it('is a 16-character hex code that ticking a box, the queue tick line and a stale-text note do not change', () => {
    expect(code(PLAN)).toMatch(/^[0-9a-f]{16}$/);
    expect(code(PLAN.replace('- [ ] first', '- [x] first'))).toBe(code(PLAN));
    expect(code(PLAN.replace('- [x] second', '- [X] second'))).toBe(code(PLAN));
    expect(code(PLAN.replace('## Step 2. Two\n', '## Step 2. Two\n\n- [x] Landed by the queue on 12 December 2026 (commit abc123456).\n'))).toBe(code(PLAN));
    expect(code(PLAN.replace('## Step 2. Two\n', '## Step 2. Two\n\n> Overridden by abc123456, 7 Dec 2026: "Old words." no longer applies; keep that change.\n'))).toBe(code(PLAN));
    expect(code(PLAN.replace('\n\n', '\n\n\n'))).toBe(code(PLAN));
  });

  it('changes when a word of the step changes, and ignores what lies in the other steps', () => {
    expect(code(PLAN.replace('- [ ] first', '- [ ] first, then more'))).not.toBe(code(PLAN));
    expect(code(PLAN.replace('## Step 2. Two', '## Step 2. Second'))).not.toBe(code(PLAN));
    expect(code(PLAN.replace('Words about one.', 'Other words.'))).toBe(code(PLAN));
    expect(code(PLAN.replace('- [ ] only', '- [ ] something else'))).toBe(code(PLAN));
  });

  it('does not read a fenced example as part of the step', () => {
    const fenced = PLAN.replace('- [ ] first', '- [ ] first\n```\n## Step 9. Not a step\n```');
    expect(code(fenced)).toBe(code(PLAN.replace('- [ ] first', '- [ ] first\n```\n```')));
  });
});

describe('withStepLandedTick', () => {
  it('puts the tick under a step with no boxes after one blank line, once, and leaves a step that has boxes alone', () => {
    const at = new Date(2026, 11, 12, 12).getTime();
    const ticked = withStepLandedTick(PLAN, 1, 'abc1234567890', at)!;
    expect(ticked).toContain('## Step 1. One\n\n- [x] Landed by the queue on 12 December 2026 (commit abc123456).\n\nWords about one.');
    expect(withStepLandedTick(PLAN, 2, 'abc1234567890', at)).toBeNull();
    expect(withStepLandedTick(PLAN, 9, 'abc1234567890', at)).toBeNull();
    // The tick is the queue's own: it is replaced by a newer one, never added beside it.
    const later = withStepLandedTick(ticked, 1, 'def4567890123', new Date(2026, 11, 20, 12).getTime())!;
    expect(later.match(/Landed by the queue/g)).toHaveLength(1);
    expect(later).toContain('20 December 2026 (commit def456789)');
  });

  it('keeps a blank line after the tick when the heading was followed straight by text', () => {
    const plain = PLAN.replace('## Step 1. One\n\nWords', '## Step 1. One\nWords');
    expect(withStepLandedTick(plain, 1, 'abc1234567890', 0)).toMatch(/## Step 1\. One\n\n- \[x\] Landed by the queue.*\n\nWords about one\./);
  });
});

describe('landing a step', () => {
  beforeEach(openStore);
  const job = (section: number) => ({ sourceRef: file, section, landedCommit: 'abc123456789' });

  it('writes the record and the tick for a step with no boxes', async () => {
    write(PLAN);
    expect(await recordStepLanding(store, job(1), new Date(2026, 11, 12, 12).getTime())).toEqual([]);
    expect(read()).toContain('## Step 1. One\n\n- [x] Landed by the queue on 12 December 2026 (commit abc123456).\n');
    expect(store.stepLandings.list([file])).toEqual([expect.objectContaining({ section: 1, landedCommit: 'abc123456789', openBoxes: 0, tickWritten: true,
      textCode: stepTextCode(read(), stepOf(read(), 1)) })]);
  });

  it('writes only the record for a step that has boxes, with its open count', async () => {
    write(PLAN);
    await recordStepLanding(store, job(2), 5);
    expect(read()).toBe(PLAN);
    expect(store.stepLandings.list([file])).toEqual([expect.objectContaining({ section: 2, openBoxes: 1, tickWritten: false, textCode: stepTextCode(PLAN, stepOf(PLAN, 2)) })]);
  });

  it('saves a record with no code, and says so, when the plan cannot be read', async () => {
    expect(await recordStepLanding(store, job(1), 5)).toEqual([expect.stringContaining('tick could not be written')]);
    expect(store.stepLandings.list([file])).toEqual([landing({ section: 1, landedAt: 5 })]);
  });
});

describe('which steps get a job', () => {
  it('goes by the boxes alone for a plan with no records, as before', () => {
    write(PLAN);
    expect(stepsToRun(file, [])).toEqual([1, 2, 3]);
    write(PLAN.replace('- [ ] only', '- [x] only'));
    expect(stepsToRun(file, [])).toEqual([1, 2]);
    expect(stepsToRun(join(folder, 'missing_plan.md'), [])).toBeNull();
    write('# One step\n\n## Step 1. Only\n');
    expect(stepsToRun(file, [])).toBeNull();
  });

  it('gives no job to a step with a record and unchanged words, though its boxes are open', () => {
    write(PLAN);
    expect(stepsToRun(file, [recordOf(PLAN, 1), recordOf(PLAN, 2), recordOf(PLAN, 3)])).toEqual([]);
  });

  it('gives a job to a step whose box was opened again after its landing', () => {
    const landed = PLAN.replace('- [ ] first', '- [x] first');
    write(PLAN);
    const rows = [recordOf(landed, 2)];
    expect(rows[0].openBoxes).toBe(0);
    expect(stepsToRun(file, rows)).toEqual([1, 2, 3]);
  });

  it('gives a job to an edited step even when every box in it is ticked', () => {
    const edited = PLAN.replace('- [ ] first', '- [x] first, with a new demand').replace('- [ ] only', '- [x] only');
    write(edited);
    expect(stepsToRun(file, [recordOf(PLAN, 2), recordOf(PLAN, 3)])).toEqual([1, 2]);
  });

  it('gives a job to a step whose queue tick was taken out by hand', () => {
    const ticked = withStepLandedTick(PLAN, 1, 'abc1234567890', 0)!;
    write(ticked);
    const row = recordOf(ticked, 1, true);
    expect(stepsToRun(file, [row])).toEqual([2, 3]);
    write(PLAN);
    expect(stepsToRun(file, [{ ...row, textCode: stepTextCode(PLAN, stepOf(PLAN, 1)) }])).toEqual([1, 2, 3]);
  });

  it('counts a record with no code yet as no record', () => {
    write(PLAN);
    expect(stepsToRun(file, [landing({ section: 1 }), landing({ section: 2 })])).toEqual([1, 2, 3]);
  });
});

describe('settling old records', () => {
  beforeEach(openStore);
  const events = (id: string) => db.prepare('SELECT reason, tokens FROM plan_queue_item_events WHERE item_id = ? AND reason = ?').all(id, 'step-tick-written');

  it('fills a seeded record from the plan, writes the queue tick once for a step with no boxes, and a second call changes nothing', async () => {
    write(PLAN);
    landedJob('job-1', 1);
    landedJob('job-2', 2);
    store.stepLandings.save(landing({ section: 1, landedAt: new Date(2026, 10, 12, 12).getTime() }));
    store.stepLandings.save(landing({ section: 2 }));
    await settleLandedSteps(store, { ref: file });
    expect(read()).toContain('## Step 1. One\n\n- [x] Landed by the queue on 12 November 2026 (commit abc123456).\n');
    expect(read().match(/Landed by the queue/g)).toHaveLength(1);
    const [one, two] = store.stepLandings.list([file]);
    expect(one).toMatchObject({ section: 1, openBoxes: 0, tickWritten: true, textCode: stepTextCode(read(), stepOf(read(), 1)) });
    expect(two).toMatchObject({ section: 2, openBoxes: 1, tickWritten: false, textCode: stepTextCode(PLAN, stepOf(PLAN, 2)) });
    expect(events('job-1')).toEqual([{ reason: 'step-tick-written', tokens: 0 }]);
    expect(events('job-2')).toEqual([]);
    const settled = read();
    await settleLandedSteps(store, { ref: file });
    expect(read()).toBe(settled);
    expect(store.stepLandings.list([file])).toEqual([one, two]);
    expect(events('job-1')).toHaveLength(1);
    // Nothing in those rows makes a landed step run again.
    expect(stepsToRun(file, store.stepLandings.list([file]))).toEqual([3]);
  });

  it('deletes a record whose written tick is gone from the file, so the step runs again', async () => {
    const ticked = withStepLandedTick(PLAN, 1, 'abc1234567890', 0)!;
    write(ticked);
    store.stepLandings.save(recordOf(ticked, 1, true));
    store.stepLandings.save(recordOf(ticked, 2));
    write(PLAN);
    await settleLandedSteps(store, { ref: file });
    expect(store.stepLandings.list([file]).map(row => row.section)).toEqual([2]);
    expect(stepsToRun(file, store.stepLandings.list([file]))).toEqual([1, 3]);
  });

  describe('for a plan earlier jobs recorded under two paths', () => {
    // Only records are looked up by the other path; the plan itself is read and written at its own.
    const plan = () => ({ ref: file, recordedAs: [file, join(folder, 'BIG_plan.md')] });
    /** An old record with no code yet, under the other path, older than the one under the plan's own. */
    const saveBoth = (ticked: string) => {
      store.stepLandings.save(landing({ documentPath: join(folder, 'BIG_plan.md'), section: 1, landedCommit: 'older', landedAt: 1 }));
      store.stepLandings.save(recordOf(ticked, 1, true));
    };

    it('keeps the newest landing and its tick', async () => {
      const ticked = withStepLandedTick(PLAN, 1, 'abc1234567890', 0)!;
      write(ticked);
      saveBoth(ticked);
      await settleLandedSteps(store, plan());
      expect(read()).toBe(ticked);
      expect(stepsToRun(file, store.stepLandings.list(plan().recordedAs))).not.toContain(1);
    });

    it('runs the step again when the newest tick is gone, whatever the older record says', async () => {
      saveBoth(withStepLandedTick(PLAN, 1, 'abc1234567890', 0)!);
      write(PLAN);
      await settleLandedSteps(store, plan());
      expect(read()).toBe(PLAN);
      expect(store.stepLandings.list(plan().recordedAs)).toEqual([]);
      expect(stepsToRun(file, [])).toContain(1);
    });
  });

  it('leaves closed and missing plans alone', async () => {
    write(PLAN);
    store.stepLandings.save(landing({ section: 1 }));
    writeFileSync(join(folder, 'big_plan_completed.md'), PLAN);
    await settleLandedSteps(store, { ref: file });
    expect(read()).toBe(PLAN);
    expect(store.stepLandings.list([file])[0].textCode).toBeNull();
    store.stepLandings.save(landing({ documentPath: join(folder, 'gone_plan.md'), section: 1 }));
    await expect(settleLandedSteps(store, { ref: join(folder, 'gone_plan.md') })).resolves.toBeUndefined();
  });

  it('leaves a plan with no records untouched', async () => {
    write(PLAN);
    await settleLandedSteps(store, { ref: file });
    expect(read()).toBe(PLAN);
  });
});
