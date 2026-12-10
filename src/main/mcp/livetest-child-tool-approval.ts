/**
 * Orchestrator tools a Plan Queue live-test child may run without an interactive approval.
 *
 * A hardened Codex child cannot ask for approval (exec mode, policy `never`), so any orchestrator tool that is not
 * read-only fails for it. A live check that needs a second session to call one of these tools (for example the
 * extension lease owner check: a different session must be refused) names them when it starts the child. The grant:
 * - is limited to the tools below, never a free-form list;
 * - lives on the child's own metadata, so it ends with the child;
 * - is enforced by the app (`OrchestratorToolsRpcServer`): the child can call only the listed tools, so the approved
 *   Codex wrapper cannot reach anything else.
 *
 * Electron-free: imported by the spawn, Codex config and RPC code alike.
 */
export const LIVETEST_CHILD_APPROVABLE_TOOLS = ['install_test_browser_extension', 'restore_test_browser_extension'] as const;
export type LivetestChildApprovableTool = typeof LIVETEST_CHILD_APPROVABLE_TOOLS[number];

/** Metadata on a child: the tools it was started with an approval for. */
export const LIVETEST_CHILD_APPROVED_TOOLS_KEY = 'livetestChildApprovedTools';

/** Bridge environment: comma-separated tool names, read when the Codex configuration is written. */
export const ORCHESTRATOR_TOOLS_PREAPPROVED_ENV = 'AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_PREAPPROVED';

/** The names in a list that are approvable, in the list's order, once each; anything else is dropped. */
export function approvableToolsIn(value: unknown): LivetestChildApprovableTool[] {
  if (!Array.isArray(value)) return [];
  const known: readonly unknown[] = LIVETEST_CHILD_APPROVABLE_TOOLS;
  return [...new Set(value.filter((name): name is LivetestChildApprovableTool => known.includes(name)))];
}

/** The tools a session was started with an approval for; empty for every ordinary session. */
export function approvedToolsOf(metadata: Record<string, unknown> | undefined): LivetestChildApprovableTool[] {
  return approvableToolsIn(metadata?.[LIVETEST_CHILD_APPROVED_TOOLS_KEY]);
}

/** A session started with a limited set of tools reaches nothing else through any RPC method, read-only ones included. */
export function assertToolAllowed(allowed: readonly string[] | undefined, method: string): void {
  if (allowed && !allowed.some((name) => method === `orchestrator_tools.${name}`)) {
    throw new Error(`This session may call only ${allowed.join(', ')}.`);
  }
}
