/** The queue's record of landed plan steps (migration 064). Read when a run decides which steps still need a job. */
import type { SqliteDriver } from '../db/sqlite-driver';

export interface StepLanding {
  documentPath: string;
  section: number;
  landedCommit: string;
  landedAt: number;
  /** A fingerprint of the step's words at the landing; null until it is first read from the plan (a seeded row). */
  textCode: string | null;
  /** Unticked boxes in the step at the landing; null together with `textCode`. */
  openBoxes: number | null;
  /** True when the queue wrote the step's own "Landed by the queue" tick, because the step had no boxes. */
  tickWritten: boolean;
}

interface LandingRow {
  document_path: string; section: number; landed_commit: string; landed_at: number;
  text_code: string | null; open_boxes: number | null; tick_written: number;
}

export class PlanQueueStepLandingsStore {
  constructor(private readonly db: SqliteDriver) {}

  /** Each step's newest landing among those recorded under any of these paths of one document, by step. */
  list(documentPaths: readonly string[]): StepLanding[] {
    const rows = this.db.prepare(`SELECT * FROM plan_queue_step_landings WHERE document_path IN (${documentPaths.map(() => '?').join(', ')}) ORDER BY section, landed_at`)
      .all<LandingRow>(...documentPaths);
    return [...new Map(rows.map(row => [row.section, row])).values()].map(row => ({
        documentPath: row.document_path, section: row.section, landedCommit: row.landed_commit, landedAt: row.landed_at,
        textCode: row.text_code, openBoxes: row.open_boxes, tickWritten: row.tick_written === 1,
      }));
  }

  save(row: StepLanding): void {
    this.db.prepare(`INSERT OR REPLACE INTO plan_queue_step_landings
      (document_path, section, landed_commit, landed_at, text_code, open_boxes, tick_written) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(row.documentPath, row.section, row.landedCommit, row.landedAt, row.textCode, row.openBoxes, row.tickWritten ? 1 : 0);
  }

  /** Forgets a step's landings under all of these paths, so an older one does not take the place of the newest. */
  delete(documentPaths: readonly string[], section: number): void {
    this.db.prepare(`DELETE FROM plan_queue_step_landings WHERE document_path IN (${documentPaths.map(() => '?').join(', ')}) AND section = ?`)
      .run(...documentPaths, section);
  }

  /** The newest landed job for a step: the one whose history records what the queue wrote into the plan for it. */
  latestLandedJob(documentPath: string, section: number): { id: string; runId: string } | null {
    return this.db.prepare(`SELECT id, run_id AS runId FROM plan_queue_items WHERE document_path = ? AND section = ? AND state = 'landed'
      ORDER BY created_at DESC, id DESC LIMIT 1`).get<{ id: string; runId: string }>(documentPath, section) ?? null;
  }
}
