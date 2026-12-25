/**
 * Per-instance registry of the Browser Gateway tools a live-test child was started with an approval for.
 *
 * Same shape and reasoning as `linear-run-session-scoping.ts`: the adapter factory holds no instance state, so
 * `createInstance` writes the grant here, every spawn and respawn reads it back by instance id, and `InstanceManager`
 * clears it on removal. The registry only decides what Claude may call without asking; the Browser Gateway refuses
 * everything outside the grant (and every computer but the test computers) itself.
 */
import { approvedBrowserToolsOf, type LivetestChildBrowserTool } from '../../mcp/livetest-child-tool-approval';

const grants = new Map<string, readonly LivetestChildBrowserTool[]>();

/** Records the grant on the session's metadata, or clears it when there is none. */
export function setInstanceLivetestBrowserTools(instanceId: string, metadata: Record<string, unknown> | undefined): void {
  const tools = approvedBrowserToolsOf(metadata);
  if (tools.length > 0) grants.set(instanceId, tools);
  else grants.delete(instanceId);
}

export function getInstanceLivetestBrowserTools(instanceId: string | undefined): readonly LivetestChildBrowserTool[] {
  return (instanceId !== undefined && grants.get(instanceId)) || [];
}

export function removeInstanceLivetestBrowserTools(instanceId: string): void {
  grants.delete(instanceId);
}

export function _resetLivetestBrowserToolsScopingForTesting(): void {
  grants.clear();
}
