import { z } from 'zod';

/** The Microsoft 365 change tools: the only ones "Always allow" can be given for. */
export const GRAPH_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  'graph_calendar_create_event', 'graph_calendar_update_event', 'graph_calendar_delete_event',
  'graph_mail_create_draft', 'graph_mail_create_reply', 'graph_mail_send', 'graph_mail_delete_draft',
]);

/** Account email (lower case) to the change tools James chose "Always allow" for. */
export type AlwaysAllowedChanges = Record<string, string[]>;
export const AlwaysAllowedChangesSchema = z.record(z.string(), z.array(z.string()));

/**
 * The "Always allow" card and the connector row's "Ask every time" button change this setting one account at a time.
 * They refuse a tool that is not a Microsoft 365 change and an account that is not connected, and store the account's
 * email trimmed and in lower case, which is how it is looked up later. The privileged settings command writes the whole
 * map, so the same rules are applied to it here: a key typed in another case would never match (and would silently ask
 * every time), and a new approval for an account that is not connected would stand ready for whoever signs in as it
 * later. Approvals the map already holds stay writable when their account has since been removed, so the rest of the
 * map can still be edited. One plain reason per problem; empty when the page would have stored the same map.
 */
export function alwaysAllowedChangesRefusals(
  changes: AlwaysAllowedChanges,
  current: AlwaysAllowedChanges,
  connectedEmails: readonly string[],
): string[] {
  const reasons = new Set<string>();
  const connected = new Set(connectedEmails.map((email) => email.trim().toLowerCase()));
  for (const [email, tools] of Object.entries(changes)) {
    if (email !== email.trim().toLowerCase() || email.length === 0) {
      reasons.add(`"${email}" is not a trimmed, lower-case account email, so it would never match the connected account.`);
    }
    for (const tool of tools) {
      if (!GRAPH_MUTATION_TOOLS.has(tool)) reasons.add(`Not a Microsoft 365 change: ${tool}`);
    }
    const added = tools.some((tool) => !current[email]?.includes(tool));
    if (added && !connected.has(email)) {
      reasons.add(`${email} is not a connected Microsoft 365 account. Sign in again in Settings → Connectors first.`);
    }
  }
  return [...reasons];
}
