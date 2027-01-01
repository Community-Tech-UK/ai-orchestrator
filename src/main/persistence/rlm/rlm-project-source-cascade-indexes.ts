import type { Migration } from './rlm-types';

/**
 * Indexes the columns that link project files' symbols and links to their file (LT-1415).
 *
 * Deleting a file's row makes SQLite look up its children by `source_id` alone. The old indexes started with
 * `project_key`, so each deleted file read the whole symbols index: up to 10 s from a cold disk, on the main thread.
 */
export const PROJECT_SOURCE_CASCADE_INDEXES_MIGRATION: Migration = {
  name: '093_project_source_cascade_indexes',
  up: `
    DROP INDEX IF EXISTS idx_project_code_symbols_source;
    DROP INDEX IF EXISTS idx_project_knowledge_kg_links_project_source;
    DROP INDEX IF EXISTS idx_project_knowledge_wake_links_project_source;
    CREATE INDEX idx_project_code_symbols_source_id ON project_code_symbols(source_id);
    CREATE INDEX idx_project_knowledge_kg_links_source_id ON project_knowledge_kg_links(source_id);
    CREATE INDEX idx_project_knowledge_wake_links_source_id ON project_knowledge_wake_links(source_id);
  `,
  down: `
    DROP INDEX idx_project_code_symbols_source_id;
    DROP INDEX idx_project_knowledge_kg_links_source_id;
    DROP INDEX idx_project_knowledge_wake_links_source_id;
    CREATE INDEX idx_project_code_symbols_source ON project_code_symbols(project_key, source_id);
    CREATE INDEX idx_project_knowledge_kg_links_project_source ON project_knowledge_kg_links(project_key, source_id);
    CREATE INDEX idx_project_knowledge_wake_links_project_source ON project_knowledge_wake_links(project_key, source_id);
  `,
};
