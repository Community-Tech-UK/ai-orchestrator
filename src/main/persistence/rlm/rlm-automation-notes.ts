import type { Migration } from './rlm-types';

/** Short messages about a scheduled job, shown on the needs-you list until the user taps "Got it". */
export const AUTOMATION_NOTES_MIGRATION: Migration = {
  name: '086_automation_notes',
  up: `
    CREATE TABLE automation_notes (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      previous_text TEXT,
      created_at INTEGER NOT NULL,
      resolved_at INTEGER
    );
    CREATE INDEX idx_automation_notes_open ON automation_notes(automation_id, resolved_at);
  `,
  down: 'DROP INDEX idx_automation_notes_open; DROP TABLE automation_notes;',
};
