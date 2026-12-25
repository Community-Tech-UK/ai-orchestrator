/**
 * Tools a Plan Queue live-test child may run without an interactive approval.
 *
 * A hardened child cannot ask for approval (Codex: exec mode, policy `never`; Claude: print mode refuses at once), so
 * any tool that is not read-only fails for it. A live check that needs a second session to call one of these tools (for
 * example the extension lease owner check: a different session must be refused; or the Browser Gateway sign-in that
 * a session-end clean-up check needs) names them when it starts the child. The grant:
 * - is limited to the tools below, never a free-form list;
 * - lives on the child's own metadata, so it ends with the child;
 * - is enforced by the app, not by the model: the orchestrator tools by `OrchestratorToolsRpcServer`, the browser tools by
 *   the Browser Gateway (`browser-livetest-child-scope.ts`), which also keeps the child to the test computers.
 *
 * Electron-free: imported by the spawn, Codex config, adapter and RPC code alike.
 */
export const LIVETEST_CHILD_ORCHESTRATOR_TOOLS = ['install_test_browser_extension', 'restore_test_browser_extension'] as const;
export type LivetestChildOrchestratorTool = typeof LIVETEST_CHILD_ORCHESTRATOR_TOOLS[number];

/** Browser Gateway tools (names as the gateway's own method names) a child may be given: sign in to a test site and look. */
export const LIVETEST_CHILD_BROWSER_TOOLS = [
  'browser.find_or_open', 'browser.list_targets', 'browser.query_elements', 'browser.request_credential_access', 'browser.fill_credential',
] as const;
export type LivetestChildBrowserTool = typeof LIVETEST_CHILD_BROWSER_TOOLS[number];

/** Everything `approve_tools` accepts. */
export const LIVETEST_CHILD_APPROVABLE_TOOLS = [...LIVETEST_CHILD_ORCHESTRATOR_TOOLS, ...LIVETEST_CHILD_BROWSER_TOOLS] as const;
export type LivetestChildApprovableTool = typeof LIVETEST_CHILD_APPROVABLE_TOOLS[number];

/** The computers a child's browser tools may reach: the queue's two test computers, never the Mac the app runs on. */
export const LIVETEST_CHILD_BROWSER_COMPUTERS = ['windows-pc', 'ct-test-mac'] as const;

/** Metadata on a child: the orchestrator tools it was started with an approval for. */
export const LIVETEST_CHILD_APPROVED_TOOLS_KEY = 'livetestChildApprovedTools';
/** Metadata on a child: the browser tools it was started with an approval for. */
export const LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY = 'livetestChildApprovedBrowserTools';

/** Bridge environment: comma-separated tool names, read when the Codex configuration is written. */
export const ORCHESTRATOR_TOOLS_PREAPPROVED_ENV = 'AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_PREAPPROVED';

function knownIn<T extends string>(known: readonly T[], value: unknown): T[] {
  if (!Array.isArray(value)) return [];
  const names: readonly unknown[] = known;
  return [...new Set(value.filter((name): name is T => names.includes(name)))];
}

/** The orchestrator tools in a list, in the list's order, once each; anything else (browser tools included) is dropped. */
export function approvableToolsIn(value: unknown): LivetestChildOrchestratorTool[] {
  return knownIn(LIVETEST_CHILD_ORCHESTRATOR_TOOLS, value);
}

/** The browser tools in a list, in the list's order, once each; anything else is dropped. */
export function approvableBrowserToolsIn(value: unknown): LivetestChildBrowserTool[] {
  return knownIn(LIVETEST_CHILD_BROWSER_TOOLS, value);
}

/** The orchestrator tools a session was started with an approval for; empty for every ordinary session. */
export function approvedToolsOf(metadata: Record<string, unknown> | undefined): LivetestChildOrchestratorTool[] {
  return approvableToolsIn(metadata?.[LIVETEST_CHILD_APPROVED_TOOLS_KEY]);
}

/** The browser tools a session was started with an approval for; empty for every ordinary session. */
export function approvedBrowserToolsOf(metadata: Record<string, unknown> | undefined): LivetestChildBrowserTool[] {
  return approvableBrowserToolsIn(metadata?.[LIVETEST_CHILD_APPROVED_BROWSER_TOOLS_KEY]);
}

/** Claude's name for a gateway tool: `browser.find_or_open` on the `browser-gateway` server. */
export function claudeBrowserToolName(tool: LivetestChildBrowserTool): string {
  return `mcp__browser-gateway__${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

/** A session started with a limited set of tools reaches nothing else through any RPC method, read-only ones included. */
export function assertToolAllowed(allowed: readonly string[] | undefined, method: string): void {
  if (allowed && !allowed.some((name) => method === `orchestrator_tools.${name}`)) {
    throw new Error(`This session may call only ${allowed.join(', ')}.`);
  }
}
