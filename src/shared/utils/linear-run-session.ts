/**
 * Marks a session that works on a Linear ticket: every session of a Plan Queue run of Linear tickets (started from the
 * page, the `aio-mcp plan-queue start-tickets` command or spare time), and every session one of those starts. Such a session gets no Linear tools by any route,
 * because Linear signs every call in as James and moving a ticket to the team's ready status approves it for Harness
 * to build (spec: 2026-12-05 sessions working on a Linear ticket get no Linear tools).
 *
 * The queue sets it (`plan-queue-spawn.ts`), for a ticket run and for a run a Linear run session started, which records
 * that in its config (`plan-queue-run-create.ts`). Every Set aside agent counts as one by its folder marker. A child
 * gets it from its parent (`instance-create-builder.ts`, `plan-queue-livetest-child.ts`), and session continuity and
 * History carry it, because a revived or reopened session gets new metadata.
 */
import { isSetAsideTicketFree, setAsideFolderOf } from './plan-queue-set-aside-agent';

export const LINEAR_RUN_SESSION_METADATA = 'linearRunSession';

/**
 * A Set aside agent is always one (`plan-queue-set-aside.ts`), including one started or saved before the mark existed,
 * whose folder marker is all it carries.
 */
export function isLinearRunSession(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.[LINEAR_RUN_SESSION_METADATA] === true || setAsideFolderOf(metadata) !== undefined;
}

/**
 * Whether the session may hold text from a Linear ticket, which could ask it to act in Linear as James. Every Linear run
 * session may, except a Set aside agent that was started with no ticket job in its folder and has not been handed one
 * since (`isSetAsideTicketFree`). That agent still gets no Linear tools (`isLinearRunSession`); only the rule against
 * starting sessions on other computers asks this. An explicit `linearRunSession` mark always wins.
 */
export function mayHoldLinearTicketText(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  if (metadata?.[LINEAR_RUN_SESSION_METADATA] === true) return true;
  return setAsideFolderOf(metadata) !== undefined && !isSetAsideTicketFree(metadata);
}

/**
 * Whether text from `sender` would reach a session that keeps Linear's tools. A Linear run session may not send text
 * there: a ticket's text could ask that session to make a Linear change as James. Cross-session messages
 * (`cross-session-messaging.ts`) and a parent's messages to its children (`instance-orchestration.ts`) check it; a
 * child normally takes its parent's mark, but a session adopted from a run its owner took over keeps its own.
 */
export function reachesLinearTools(
  sender: Readonly<Record<string, unknown>> | undefined,
  recipient: Readonly<Record<string, unknown>> | undefined,
): boolean {
  return isLinearRunSession(sender) && !isLinearRunSession(recipient);
}

/** A Set aside agent that takes over a run also takes over its live sessions, which keep Linear's tools. */
export const LINEAR_HELPER_MESSAGE_REFUSAL =
  "This session works on a Linear ticket, so it can't message that helper: the helper has Linear's tools.";

/** The metadata entry that marks a session, to spread into a create config's metadata. */
export function linearRunSessionMark(marked: boolean): Record<string, true> {
  return marked ? { [LINEAR_RUN_SESSION_METADATA]: true } : {};
}

/**
 * The providers whose sessions Harness can take every Linear tool away from. Claude by denying each Linear server
 * (`claude-linear-denials.ts`) and Codex by switching its app connectors off and leaving Linear servers out of the
 * configuration Harness builds for it, both proved on 5 December 2026; OpenCode by switching each Linear server off in
 * the session's own configuration layer (`opencode-linear-run.ts`), and Grok by switching its managed connectors off and
 * refusing every prompt once it reports a server that reaches Linear (`grok-linear-run.ts`), both proved on 7 December
 * 2026; Copilot, on a personal account only, by switching each Linear server off for the run and checking Copilot's own
 * server list agrees (`copilot-linear-run.ts`), proved on 8 December 2026. No other provider may work on a Linear ticket.
 *
 * Only these can run on this computer. On a worker computer only Claude can, and only one that advertises
 * `claudeLinearRun`, because its own Claude files decide the denials (`remote-linear-run.ts`).
 */
export const LINEAR_RUN_PROVIDERS = ['claude', 'codex', 'opencode', 'grok', 'copilot'] as const;

export function canRunLinearTickets(provider: string): provider is (typeof LINEAR_RUN_PROVIDERS)[number] {
  return (LINEAR_RUN_PROVIDERS as readonly string[]).includes(provider);
}

/** The refusal for any other provider, or several at once (the Plan Queue page), with names as the app shows them. */
export function linearRunProviderRefusal(providerLabels: readonly string[]): string {
  const last = providerLabels[providerLabels.length - 1] ?? '';
  const names = providerLabels.length > 1 ? `${providerLabels.slice(0, -1).join(', ')} and ${last}` : last;
  return `${names} can't be used for Linear tickets: Harness can't take Linear's tools away from ${providerLabels.length > 1 ? 'their' : 'its'} sessions.`;
}

/** The refusal for a Linear run session placed on another computer, where Harness can't take Linear's tools away (any provider but Claude, and `run_on_node`). */
export const LINEAR_RUN_REMOTE_REFUSAL =
  'This session works on a Linear ticket, so it can only run on this Mac, where Harness can take Linear\'s tools away from it.';
