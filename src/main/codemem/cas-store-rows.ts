/** How Codemem's per-file tables look in SQLite, and as the records the rest of the app uses. */
import type { WorkspaceManifestRow, WorkspaceSymbolKind, WorkspaceSymbolRecord } from './types';

export interface WorkspaceManifestRowRecord {
  workspace_hash: string;
  path_from_root: string;
  content_hash: string;
  merkle_leaf_hash: string;
  mtime: number;
}

export interface WorkspaceSymbolRow {
  workspace_hash: string;
  symbol_id: string;
  path_from_root: string;
  name: string;
  kind: WorkspaceSymbolKind;
  container_name: string | null;
  start_line: number;
  start_character: number;
  end_line: number | null;
  end_character: number | null;
  signature: string | null;
  doc_comment: string | null;
}

export function mapManifestEntry(row: WorkspaceManifestRowRecord): WorkspaceManifestRow {
  return {
    workspaceHash: row.workspace_hash,
    pathFromRoot: row.path_from_root,
    contentHash: row.content_hash,
    merkleLeafHash: row.merkle_leaf_hash,
    mtime: row.mtime,
  };
}

export function mapWorkspaceSymbol(row: WorkspaceSymbolRow): WorkspaceSymbolRecord {
  return {
    workspaceHash: row.workspace_hash,
    symbolId: row.symbol_id,
    pathFromRoot: row.path_from_root,
    name: row.name,
    kind: row.kind,
    containerName: row.container_name,
    startLine: row.start_line,
    startCharacter: row.start_character,
    endLine: row.end_line,
    endCharacter: row.end_character,
    signature: row.signature,
    docComment: row.doc_comment,
  };
}
