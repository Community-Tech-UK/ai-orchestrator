import type { SqliteDriver } from '../db/sqlite-driver';
import type { Automation, AutomationAction, UpdateAutomationInput } from '../../shared/types/automation.types';
import { addNote, readOpenNote, resolveNote, resolveOpenNotesOfKind } from './automation-notes';
import { closeModelMove, readModelMove, returnToOriginalModel } from './automation-model-move';

/** The fields an agent's edit of a job's instructions can change; "Put it back" sets exactly these back. */
const AGENT_EDITABLE_FIELDS = ['prompt', 'provider', 'model', 'reasoningEffort', 'yoloMode', 'executionAuthority'] as const;

/** The job's whole action as stored, before an update; kept beside a note so the note can undo the change. */
export function readActionJson(db: SqliteDriver, automationId: string): string {
  return db.prepare('SELECT action_json FROM automations WHERE id = ?').get<{ action_json: string }>(automationId)?.action_json ?? '{}';
}

/** Sets the six fields back to what the kept action had (a field the kept action lacks is removed) and clears the monitor state. */
function restoreKeptInstructions(db: SqliteDriver, automationId: string, previousActionJson: string, now: number): void {
  const kept = JSON.parse(previousActionJson) as Record<string, unknown>;
  const current = JSON.parse(readActionJson(db, automationId)) as Record<string, unknown>;
  for (const field of AGENT_EDITABLE_FIELDS) {
    if (kept[field] === undefined) delete current[field];
    else current[field] = kept[field];
  }
  db.prepare('UPDATE automations SET action_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(current), now, automationId);
  db.prepare('DELETE FROM automation_monitor_state WHERE automation_id = ?').run(automationId);
}

/**
 * What an update of a job does to its notes and its model move, inside the update's transaction:
 * - a change of model or effort, or pinning the current settings under an agent's limits, closes a move
 *   without restoring. An unchanged save from the Automations page leaves the move alone.
 * - an agent's change of the instructions with a `decisionNote` keeps the job as it was and adds one note;
 * - switching a job on answers the note that its email rule had ended;
 * - "Got it" dismisses a note, and "Put it back" first undoes what the note says Harness changed.
 */
export function applyUpdateEffects(db: SqliteDriver, input: {
  existing: Automation;
  updates: UpdateAutomationInput & { decisionNote?: string };
  mergedAction: AutomationAction;
  previousActionJson: string;
  now: number;
}): void {
  const { existing, updates, mergedAction, previousActionJson, now } = input;
  const id = existing.id;
  if (readModelMove(db, id)?.state === 'moved'
    && (updates.action?.executionAuthority || mergedAction.model !== existing.action.model
      || mergedAction.reasoningEffort !== existing.action.reasoningEffort)) {
    closeModelMove(db, id, now);
  }
  if (updates.decisionNote && mergedAction.prompt !== existing.action.prompt
    && !db.prepare("SELECT 1 FROM automation_notes WHERE automation_id = ? AND kind = 'instructions-changed' AND resolved_at IS NULL").get(id)) {
    const sentence = /[.!?]$/.test(updates.decisionNote) ? updates.decisionNote : `${updates.decisionNote}.`;
    addNote(db, id, 'instructions-changed', `Harness changed the instructions of ${existing.name}: ${sentence} `
      + 'Because an agent made the change, the job now runs within that session\'s limits (provider, model, effort and auto-approval). '
      + '"Put it back" restores the old instructions and settings.', now, previousActionJson);
  }
  if (updates.enabled) resolveOpenNotesOfKind(db, id, 'email-rule-ended', now);
  const resolving = updates.resolveNote;
  if (!resolving) return;
  if (resolving.putBack) {
    const note = readOpenNote(db, id, resolving.id);
    if (note?.kind === 'model-moved') returnToOriginalModel(db, id, now);
    else if (note?.kind === 'instructions-changed' && note.previousText) restoreKeptInstructions(db, id, note.previousText, now);
  }
  resolveNote(db, id, resolving.id, now);
}
