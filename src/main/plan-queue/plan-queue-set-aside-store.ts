/**
 * What each press of "Go with your recommendations" covered, per project folder (migration 072).
 *
 * Holds only what the queue can't work out for itself: which jobs the press covered, what the agent said about them and
 * how often they were tried. How a job stands always comes from the queue's own records. A job's place is told by the id
 * of its last move (`PlanQueueHistoryStore.lastMoves`), never by a clock.
 */
import { randomUUID } from 'node:crypto';
import type { PlanQueueSetAsideNeed, PlanQueueSourceKind } from '@contracts/schemas/plan-queue';
import type { SqliteDriver } from '../db/sqlite-driver';
import type { PlanQueueItem } from './plan-queue.types';

/** Why a job is still open, as the project's agent reported it. It stands only while `key` is still the job's own. */
export type SetAsideReason = { key: string; at: number; explanation: string; evidence: string | null } & (
  | { outcome: 'waiting-for-job'; waitsFor: string }
  | { outcome: 'cannot-observe'; changesWhen: string }
  | { outcome: 'needs-james'; need: PlanQueueSetAsideNeed; question: string; recommendation: string; tried: string; unlocks: string }
);

export interface SetAsideMemberRecord {
  reason?: SetAsideReason;
  /** How many times an agent has been handed the job as it stands now. */
  asked?: { key: string; times: number };
  /** Accepted restarts by the agent, counted per cause of failure, so a job that fails two ways in turn can't go on for ever. */
  tries?: Record<string, number>;
  /** A resume or merge retry sent to the queue and not yet known to have taken effect. */
  pending?: { cause: string; move: string | null };
  /** Commits on the base branch that fixed what kept this job failing. */
  fixes?: string[];
  /** The job was cleared because git proved it had no work at all, or none the base branch lacked. */
  cleared?: 'nothing' | 'nothing-new';
}

export interface SetAsideMember {
  requestId: string;
  itemId: string;
  runId: string;
  pressId: string;
  /** Never changes, so an agent reading page by page can't miss a job when earlier ones leave. */
  position: number;
  role: 'original' | 'linked';
  sourceRef: string;
  sourceKind: PlanQueueSourceKind;
  section: number | null;
  /** The press that took it on: for linked work the last one before it was linked. A cancellation after this is a person's stop. */
  addedAt: number;
  /** The job's last move when it was added: a later one means something has happened to it since. */
  addedMove: string | null;
  record: SetAsideMemberRecord;
}

/** One turn Harness started in the agent: the jobs it was about, and whether the message is known to have arrived. */
export interface SetAsideTurn { kind: 'start' | 'message'; at: number; itemIds: string[]; delivered: boolean }

export interface SetAsideRequestRecord {
  turn?: SetAsideTurn;
  /**
   * `start` and `interrupted` hold the follow-up until a person presses again, or for `interrupted` sets the agent going
   * again themselves; the others clear by themselves. `repairs`: they could not be allowed. `resume`: one would not start again.
   */
  problem?: { stage: 'start' | 'repairs' | 'resume' | 'message' | 'agent' | 'interrupted'; message: string; at: number };
  /** The agent went away at this time; Harness waits for its session to come back before starting another. */
  ownerGoneAt?: number;
  /** The owner is an ordinary session James told to take the list over, at this time, so it carries no folder marker. */
  takenOver?: number;
  /** Sessions that had the list before its owner, and when each lost it: what they still had under way changes nothing. */
  former?: { instanceId: string; threadId: string | null; at: number }[];
}

/** Earlier owners kept per request; a list changes hands a few times at most. */
const MAX_FORMER = 20;

export interface SetAsideRequest {
  id: string;
  pressId: string;
  folder: string;
  generation: number;
  state: 'open' | 'stopped' | 'finished';
  startedAt: number;
  endedAt: number | null;
  ownerInstanceId: string | null;
  ownerThreadId: string | null;
  revision: number;
  digest: string | null;
  record: SetAsideRequestRecord;
}

interface RequestRow {
  id: string; press_id: string; folder: string; generation: number; state: SetAsideRequest['state']; started_at: number;
  ended_at: number | null; owner_instance_id: string | null; owner_thread_id: string | null; revision: number; digest: string | null; record_json: string;
}
interface MemberRow {
  request_id: string; item_id: string; run_id: string; press_id: string; position: number; role: SetAsideMember['role']; source_ref: string;
  source_kind: PlanQueueSourceKind; section: number | null; added_at: number; added_move: string | null; record_json: string;
}

type NewMember = Pick<PlanQueueItem, 'id' | 'runId' | 'sourceRef' | 'sourceKind' | 'section'> & { move: string | null };

export class PlanQueueSetAsideStore {
  constructor(private readonly db: SqliteDriver) {}

  /** The folder's request that is still being followed, or the last one that ended. */
  latest(folder: string): SetAsideRequest | null {
    return this.request('WHERE folder = ? ORDER BY generation DESC LIMIT 1', folder);
  }

  get(id: string): SetAsideRequest | null { return this.request('WHERE id = ?', id); }

  listOpen(): SetAsideRequest[] { return this.requests("WHERE state = 'open' ORDER BY folder"); }

  /** One per folder: what is being followed, else the last report. */
  listLatest(): SetAsideRequest[] {
    return this.requests(`request WHERE generation = (SELECT MAX(other.generation) FROM plan_queue_set_aside_requests other
      WHERE other.folder = request.folder) ORDER BY folder`);
  }

  /** The latest request of every folder that follows one of these jobs, or any job of one of these runs. */
  listFollowing(runIds: readonly string[], itemIds: readonly string[]): SetAsideRequest[] {
    if (!runIds.length && !itemIds.length) return [];
    const ids = new Set(this.db.prepare(`SELECT DISTINCT request_id FROM plan_queue_set_aside_members
      WHERE run_id IN (SELECT value FROM json_each(?)) OR item_id IN (SELECT value FROM json_each(?))
        OR source_ref IN (SELECT document_path FROM plan_queue_items WHERE run_id IN (SELECT value FROM json_each(?)))`)
      .all<{ request_id: string }>(JSON.stringify(runIds), JSON.stringify(itemIds), JSON.stringify(runIds)).map((row) => row.request_id));
    return ids.size ? this.listLatest().filter((request) => ids.has(request.id)) : [];
  }

  /**
   * A new request for a folder with none open. Older ended ones go once a newer one replaces them, except the last, whose
   * report stays readable. The revision carries on from it. So do the sessions that had a list James stopped: his Stop
   * still holds for them on the next one.
   */
  open(folder: string, pressId: string, now: number): SetAsideRequest {
    const previous = this.latest(folder), stopped = previous?.state === 'stopped' ? previous : null;
    const former = stopped?.record.former ?? [];
    const left = stopped?.ownerInstanceId ? [...former, { instanceId: stopped.ownerInstanceId, threadId: stopped.ownerThreadId, at: stopped.endedAt ?? now }].slice(-MAX_FORMER) : former;
    const id = randomUUID();
    this.db.prepare(`INSERT INTO plan_queue_set_aside_requests
      (id, press_id, folder, generation, state, started_at, revision, record_json) VALUES (?, ?, ?, ?, 'open', ?, ?, ?)`)
      .run(id, pressId, folder, (previous?.generation ?? 0) + 1, now, (previous?.revision ?? 0) + 1, JSON.stringify(left.length ? { former: left } : {}));
    if (previous) {
      const older = this.requests("WHERE folder = ? AND state != 'open' AND id != ?", folder, previous.id);
      for (const request of older) {
        this.db.prepare('DELETE FROM plan_queue_set_aside_members WHERE request_id = ?').run(request.id);
        this.db.prepare('DELETE FROM plan_queue_set_aside_requests WHERE id = ?').run(request.id);
      }
    }
    return this.get(id)!;
  }

  /** Adds jobs that are not members yet and returns how many were added. One already followed as linked work stays so. */
  addMembers(requestId: string, pressId: string, role: SetAsideMember['role'], items: readonly NewMember[], now: number): number {
    const add = this.db.prepare(`INSERT OR IGNORE INTO plan_queue_set_aside_members
      (request_id, item_id, run_id, press_id, position, role, source_ref, source_kind, section, added_at, added_move, record_json)
      SELECT ?, ?, ?, ?, COALESCE(MAX(position) + 1, 0), ?, ?, ?, ?, ?, ?, '{}' FROM plan_queue_set_aside_members WHERE request_id = ?`);
    let added = 0;
    for (const item of items) {
      if (this.db.prepare('SELECT 1 FROM plan_queue_set_aside_members WHERE request_id = ? AND item_id = ?').get(requestId, item.id)) continue;
      add.run(requestId, item.id, item.runId, pressId, role, item.sourceRef, item.sourceKind ?? 'markdown', item.section ?? null, now, item.move, requestId);
      added += 1;
    }
    return added;
  }

  members(requestId: string): SetAsideMember[] {
    return this.db.prepare('SELECT * FROM plan_queue_set_aside_members WHERE request_id = ? ORDER BY position')
      .all<MemberRow>(requestId).map(rowToMember);
  }

  member(requestId: string, itemId: string): SetAsideMember | null {
    const row = this.db.prepare('SELECT * FROM plan_queue_set_aside_members WHERE request_id = ? AND item_id = ?').get<MemberRow>(requestId, itemId);
    return row ? rowToMember(row) : null;
  }

  /** True when an open request follows this job. */
  followed(itemId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM plan_queue_set_aside_members member JOIN plan_queue_set_aside_requests request
      ON request.id = member.request_id WHERE member.item_id = ? AND request.state = 'open' LIMIT 1`).get(itemId) !== undefined;
  }

  /** When a press last took this job on, for an open request that follows it; null when none does. */
  includedAt(itemId: string): number | null {
    return this.db.prepare(`SELECT MAX(member.added_at) AS at FROM plan_queue_set_aside_members member JOIN plan_queue_set_aside_requests request
      ON request.id = member.request_id WHERE member.item_id = ? AND request.state = 'open'`).get<{ at: number | null }>(itemId)?.at ?? null;
  }

  /** Changes one job's notes, reading them first so two changes in a row don't undo each other. */
  patchMember(requestId: string, itemId: string, change: (record: SetAsideMemberRecord) => SetAsideMemberRecord): void {
    this.db.transaction(() => {
      const member = this.member(requestId, itemId);
      if (!member) return;
      this.db.prepare('UPDATE plan_queue_set_aside_members SET record_json = ? WHERE request_id = ? AND item_id = ?')
        .run(JSON.stringify(change(member.record)), requestId, itemId);
    })();
  }

  /** Another press takes on a job a person had stopped: what has happened to it so far no longer counts. */
  restartMember(requestId: string, itemId: string, move: string | null, now: number): void {
    this.db.prepare('UPDATE plan_queue_set_aside_members SET added_move = ?, added_at = ? WHERE request_id = ? AND item_id = ?').run(move, now, requestId, itemId);
  }

  patchRecord(requestId: string, change: (record: SetAsideRequestRecord) => SetAsideRequestRecord): void {
    this.db.transaction(() => {
      const request = this.get(requestId);
      if (!request) return;
      this.db.prepare('UPDATE plan_queue_set_aside_requests SET record_json = ? WHERE id = ?').run(JSON.stringify(change(request.record)), requestId);
    })();
  }

  /** The owner's own session came back under a new id. */
  followOwner(requestId: string, instanceId: string, threadId: string | null): void {
    this.db.prepare('UPDATE plan_queue_set_aside_requests SET owner_instance_id = ?, owner_thread_id = COALESCE(?, owner_thread_id) WHERE id = ?')
      .run(instanceId, threadId, requestId);
  }

  /** Another session has the list from now on; the one before it is remembered as a former owner. */
  setOwner(requestId: string, instanceId: string, threadId: string | null, takenOver: boolean, now: number): void {
    this.db.transaction(() => {
      const request = this.get(requestId);
      if (!request) return;
      const { takenOver: _before, former = [], ...record } = request.record, previous = request.ownerInstanceId;
      const kept = former.filter((entry) => entry.instanceId !== instanceId && (threadId === null || entry.threadId !== threadId));
      const left = previous && previous !== instanceId ? [...kept, { instanceId: previous, threadId: request.ownerThreadId, at: now }].slice(-MAX_FORMER) : kept;
      this.db.prepare('UPDATE plan_queue_set_aside_requests SET owner_instance_id = ?, owner_thread_id = ?, record_json = ? WHERE id = ?')
        .run(instanceId, threadId, JSON.stringify({ ...record, ...(takenOver ? { takenOver: now } : {}), ...(left.length ? { former: left } : {}) }), requestId);
    })();
  }

  /** Ends an open request; false when it had already ended. */
  end(requestId: string, state: 'stopped' | 'finished', now: number): boolean {
    return this.db.prepare("UPDATE plan_queue_set_aside_requests SET state = ?, ended_at = ? WHERE id = ? AND state = 'open'")
      .run(state, now, requestId).changes > 0;
  }

  /** Raises the revision only when what the page shows has changed; returns the revision now in force. */
  noteDigest(requestId: string, digest: string): { revision: number; changed: boolean } {
    const changed = this.db.prepare('UPDATE plan_queue_set_aside_requests SET digest = ?, revision = revision + 1 WHERE id = ? AND digest IS NOT ?')
      .run(digest, requestId, digest).changes > 0;
    return { changed, revision: this.get(requestId)?.revision ?? 0 };
  }

  private request(where: string, ...values: unknown[]): SetAsideRequest | null { return this.requests(where, ...values)[0] ?? null; }

  private requests(where: string, ...values: unknown[]): SetAsideRequest[] {
    return this.db.prepare(`SELECT * FROM plan_queue_set_aside_requests ${where}`).all<RequestRow>(...values).map((row) => ({
      id: row.id, pressId: row.press_id, folder: row.folder, generation: row.generation, state: row.state, startedAt: row.started_at,
      endedAt: row.ended_at, ownerInstanceId: row.owner_instance_id, ownerThreadId: row.owner_thread_id, revision: row.revision,
      digest: row.digest, record: JSON.parse(row.record_json) as SetAsideRequestRecord,
    }));
  }
}

function rowToMember(row: MemberRow): SetAsideMember {
  return {
    requestId: row.request_id, itemId: row.item_id, runId: row.run_id, pressId: row.press_id, position: row.position, role: row.role,
    sourceRef: row.source_ref, sourceKind: row.source_kind, section: row.section, addedAt: row.added_at, addedMove: row.added_move,
    record: JSON.parse(row.record_json) as SetAsideMemberRecord,
  };
}
