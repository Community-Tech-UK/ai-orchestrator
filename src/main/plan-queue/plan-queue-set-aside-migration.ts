import type { SqliteDriver } from '../db/sqlite-driver';
import { PLAN_QUEUE_JAMES_ANSWERS_MIGRATION } from './plan-queue-james-answers-store';

/**
 * Migration 072: the jobs each press of "Go with your recommendations" covered, so they can be followed after they leave
 * the Set aside list. Additive: it starts nothing and infers no press from older rows. A member has no foreign key to its
 * job, so a job whose row has gone is still reported.
 */
const FOLLOW_UP_MIGRATION = {
  version: 72,
  name: '072_plan_queue_set_aside_follow_up',
  up: (db: SqliteDriver): void => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS plan_queue_set_aside_requests (
        id TEXT PRIMARY KEY,
        press_id TEXT NOT NULL,
        folder TEXT NOT NULL,
        generation INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open', 'stopped', 'finished')),
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        owner_instance_id TEXT,
        owner_thread_id TEXT,
        revision INTEGER NOT NULL,
        digest TEXT,
        record_json TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_queue_set_aside_open ON plan_queue_set_aside_requests(folder) WHERE state = 'open';
      CREATE UNIQUE INDEX IF NOT EXISTS idx_queue_set_aside_generation ON plan_queue_set_aside_requests(folder, generation);
      CREATE TABLE IF NOT EXISTS plan_queue_set_aside_members (
        request_id TEXT NOT NULL REFERENCES plan_queue_set_aside_requests(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        press_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('original', 'linked')),
        source_ref TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        section INTEGER,
        added_at INTEGER NOT NULL,
        added_move TEXT,
        record_json TEXT NOT NULL,
        PRIMARY KEY (request_id, item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_queue_set_aside_member_item ON plan_queue_set_aside_members(item_id);
      CREATE INDEX IF NOT EXISTS idx_queue_set_aside_member_run ON plan_queue_set_aside_members(run_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_queue_set_aside_member_position ON plan_queue_set_aside_members(request_id, position);
    `);
  },
};

export const PLAN_QUEUE_SET_ASIDE_MIGRATIONS = [FOLLOW_UP_MIGRATION, PLAN_QUEUE_JAMES_ANSWERS_MIGRATION] as const;
