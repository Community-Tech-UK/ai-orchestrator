/**
 * Archive page rows.
 */

export interface ArchiveEntry {
  /** The archive's key: the archived session's id. */
  id: string;
  name: string;
  workingDirectory?: string;
  archivedAt: number;
  tags: string[];
  messageCount?: number;
}

/** One row of the main process's archive list (`ArchivedSessionMeta` in `src/main/session/session-archive.ts`). */
export interface ArchivedSessionRow {
  id: string;
  displayName?: string;
  workingDirectory?: string;
  createdAt: number;
  archivedAt?: number;
  messageCount?: number;
  tags?: string[];
}

/**
 * The page's view of a main-process archive row. The rows name the session `displayName` and may carry no tags;
 * reading them as `ArchiveEntry` directly threw on `entry.tags` and the list never drew (LT-1359).
 */
export function toArchiveEntry(row: ArchivedSessionRow): ArchiveEntry {
  return {
    id: row.id,
    name: row.displayName || row.id,
    workingDirectory: row.workingDirectory,
    archivedAt: row.archivedAt ?? row.createdAt,
    tags: row.tags ?? [],
    messageCount: row.messageCount,
  };
}
