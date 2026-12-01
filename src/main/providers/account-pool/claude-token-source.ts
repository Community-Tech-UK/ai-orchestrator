/**
 * Where a session start gets an account's one-year Claude token from.
 *
 * The adapter runs both on the controller and inside a worker agent, and in neither case may it import the vault or the
 * account store (a worker bundle has no Electron and no Bitwarden). So the process that has a source installs it here
 * at start: the controller reads Bitwarden, a worker reads the token the controller handed it for this session.
 * With nothing installed, or a source that has no token, a session signs in the way it always did.
 */

export type ClaudeTokenSource = (profileId: string) => Promise<string | null>;

let source: ClaudeTokenSource | null = null;

export function setClaudeTokenSource(next: ClaudeTokenSource | null): void {
  source = next;
}

/** The token a session for this account should use, or null. Never throws: a session must still start. */
export async function resolveClaudeOneYearToken(profileId: string | undefined): Promise<string | null> {
  if (!profileId || !source) return null;
  try {
    return await source(profileId);
  } catch {
    return null;
  }
}
