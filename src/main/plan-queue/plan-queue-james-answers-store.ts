/**
 * What James answered when a set-aside job was waiting for his approval or for something only he knows, in his own words.
 *
 * Kept apart from the jobs: a job's row is saved whole by whatever is working on it, which could write an answer away. One
 * answer can cover several jobs, such as every job waiting for one repair, and has a row for each.
 */
import { randomUUID } from 'node:crypto';
import type { SqliteDriver } from '../db/sqlite-driver';

/** Migration 073. Additive. `ask` names what was asked: a repair, the project agent's reason, or the job's own note. */
export const PLAN_QUEUE_JAMES_ANSWERS_MIGRATION = {
  version: 73,
  name: '073_plan_queue_james_answers',
  up: (db: SqliteDriver): void => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS plan_queue_james_answers (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL,
        ask TEXT NOT NULL,
        question TEXT NOT NULL,
        words TEXT NOT NULL,
        typed_at INTEGER NOT NULL,
        recorded_at INTEGER NOT NULL,
        message_id TEXT NOT NULL,
        instance_id TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_queue_james_answers_item ON plan_queue_james_answers(item_id, recorded_at);
    `);
  },
};

export interface JamesAnswer {
  id: string;
  itemId: string;
  ask: string;
  question: string;
  words: string;
  typedAt: number;
  recordedAt: number;
  /** The message he typed it in, and the session he typed it to. */
  messageId: string;
  instanceId: string;
}

interface AnswerRow { id: string; item_id: string; ask: string; question: string; words: string; typed_at: number; recorded_at: number; message_id: string; instance_id: string }

export const repairAsk = (repairId: string): string => `repair:${repairId}`;

export class PlanQueueJamesAnswersStore {
  constructor(private readonly db: SqliteDriver) {}

  record(itemIds: readonly string[], answer: Omit<JamesAnswer, 'id' | 'itemId'>): void {
    const add = this.db.prepare(`INSERT INTO plan_queue_james_answers
      (id, item_id, ask, question, words, typed_at, recorded_at, message_id, instance_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    this.db.transaction(() => {
      for (const itemId of itemIds) add.run(randomUUID(), itemId, answer.ask, answer.question, answer.words, answer.typedAt, answer.recordedAt, answer.messageId, answer.instanceId);
    })();
  }

  /** Each job's answers, oldest first. Jobs with none are left out. */
  forItems(itemIds: readonly string[]): Map<string, JamesAnswer[]> {
    const found = new Map<string, JamesAnswer[]>();
    if (!itemIds.length) return found;
    for (const row of this.db.prepare('SELECT * FROM plan_queue_james_answers WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY recorded_at, rowid').all<AnswerRow>(JSON.stringify(itemIds))) {
      found.set(row.item_id, [...found.get(row.item_id) ?? [], { id: row.id, itemId: row.item_id, ask: row.ask, question: row.question, words: row.words,
        typedAt: row.typed_at, recordedAt: row.recorded_at, messageId: row.message_id, instanceId: row.instance_id }]);
    }
    return found;
  }

  forItem(itemId: string): JamesAnswer[] { return this.forItems([itemId]).get(itemId) ?? []; }
}
