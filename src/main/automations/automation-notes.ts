import type { SqliteDriver } from '../db/sqlite-driver';
import type { AutomationNote, AutomationNoteKind } from '../../shared/types/automation.types';
import { generateId } from '../../shared/utils/id-generator';

interface NoteRow { id: string; kind: AutomationNoteKind; text: string; created_at: number }

/** Adds a note to a job. `previousText` keeps a job's earlier text beside the change; it never leaves main. */
export function addNote(db: SqliteDriver, automationId: string, kind: AutomationNoteKind, text: string,
  now: number, previousText?: string): AutomationNote {
  const id = generateId();
  db.prepare(`INSERT INTO automation_notes(id, automation_id, kind, text, previous_text, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(id, automationId, kind, text, previousText ?? null, now);
  return { id, kind, text, createdAt: now };
}

/** Notes the user has not dismissed yet, oldest first. */
export function openNotes(db: SqliteDriver, automationId: string): AutomationNote[] {
  return db.prepare(`SELECT id, kind, text, created_at FROM automation_notes
    WHERE automation_id = ? AND resolved_at IS NULL ORDER BY created_at ASC, rowid ASC`)
    .all<NoteRow>(automationId).map(row => ({ id: row.id, kind: row.kind, text: row.text, createdAt: row.created_at }));
}

/** Marks a note dismissed, but only a note that belongs to this job and is still open. */
export function resolveNote(db: SqliteDriver, automationId: string, noteId: string, now: number): void {
  db.prepare('UPDATE automation_notes SET resolved_at = ? WHERE id = ? AND automation_id = ? AND resolved_at IS NULL')
    .run(now, noteId, automationId);
}

/** Dismisses every open note of one kind on a job. */
export function resolveOpenNotesOfKind(db: SqliteDriver, automationId: string, kind: AutomationNoteKind, now: number): void {
  db.prepare('UPDATE automation_notes SET resolved_at = ? WHERE automation_id = ? AND kind = ? AND resolved_at IS NULL')
    .run(now, automationId, kind);
}

/** One open note of this job, with the text kept beside it; undefined once it is dismissed or when it belongs to another job. */
export function readOpenNote(db: SqliteDriver, automationId: string, noteId: string): { kind: AutomationNoteKind; previousText: string | null } | undefined {
  const row = db.prepare('SELECT kind, previous_text FROM automation_notes WHERE id = ? AND automation_id = ? AND resolved_at IS NULL')
    .get<{ kind: AutomationNoteKind; previous_text: string | null }>(noteId, automationId);
  return row ? { kind: row.kind, previousText: row.previous_text } : undefined;
}

/** Whole millions with at most one decimal: 8 million, 19.5 million. */
export function formatMillions(tokens: number): string {
  const millions = Math.round(tokens / 100_000) / 10;
  return `${millions} million`;
}

/**
 * Adds one `limit-hit` note when a job's three newest finished runs all stopped at the token limit and the one
 * before them did not. A skipped, pending or running run is not counted, and a failed or ordinary run in between
 * breaks the row, so a longer streak adds nothing more. Returns the note it added, if any.
 */
export function noteRepeatedLimitHits(db: SqliteDriver, automationId: string, limit: number, now: number): AutomationNote | null {
  return db.transaction(() => {
    const newest = db.prepare(`
      SELECT r.outcome, COALESCE(f.processed_tokens, 0) AS processed_tokens FROM automation_runs r
      LEFT JOIN automation_run_facts f ON f.run_id = r.id
      WHERE r.automation_id = ? AND r.status NOT IN ('pending', 'running', 'skipped')
      ORDER BY r.created_at DESC, r.rowid DESC LIMIT 4
    `).all<{ outcome: string | null; processed_tokens: number }>(automationId);
    if (newest.length < 3 || newest.slice(0, 3).some(run => run.outcome !== 'partial') || newest[3]?.outcome === 'partial') return null;
    const name = db.prepare('SELECT name FROM automations WHERE id = ?').get<{ name: string }>(automationId)?.name;
    if (!name) return null;
    const average = newest.slice(0, 3).reduce((sum, run) => sum + run.processed_tokens, 0) / 3;
    return addNote(db, automationId, 'limit-hit',
      `${name} reached its token limit in 3 runs in a row. The limit is ${formatMillions(limit)} and those runs used about `
      + `${formatMillions(average)} each. Harness keeps running it as before; change the limit on the Automations page if you want a different one.`, now);
  })();
}
