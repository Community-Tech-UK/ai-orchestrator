/**
 * Where a session start gets an account's Copilot or Cursor key from.
 *
 * The adapter runs both on the controller and inside a worker agent, and in neither case may it import the vault (a
 * worker bundle has no Electron and no Bitwarden). So the process that has a source installs it here at start: the
 * controller reads Bitwarden, a worker reads the key the controller handed it. With nothing installed, or a source that
 * has no key, a session signs in the way it always did.
 */

import type { ProviderKeyTool } from '../../../shared/types/provider-key.types';

export type ProviderKeySource = (tool: ProviderKeyTool, accountId: string) => Promise<string | null>;

let source: ProviderKeySource | null = null;

export function setProviderKeySource(next: ProviderKeySource | null): void {
  source = next;
}

/** The key a session for this account should use, or null. Never throws: a session must still start. */
export async function resolveProviderKey(tool: ProviderKeyTool, accountId: string | undefined): Promise<string | null> {
  if (!accountId || !source) return null;
  try {
    return await source(tool, accountId);
  } catch {
    return null;
  }
}
