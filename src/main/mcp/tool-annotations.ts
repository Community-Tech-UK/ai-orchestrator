import type { McpServerToolDefinition } from './mcp-server-tools';

/** Tools in any namespace whose names carry no read prefix but that only read. */
const READ_ONLY_LEAVES: ReadonlySet<string> = new Set([
  'snapshot', 'screenshot', 'health', 'status', 'tool_search', 'tool_describe', 'plan_queue_status', 'preflight_target',
]);

/**
 * Browser Gateway tools that only read but carry no read prefix. The gateway classes each as `read`, except
 * `checkpoint_resume`, which has no class and reads a checkpoint file. Its `read` class alone is not enough:
 * `select_target` and `recover_extension` carry it too but change state, so they stay out. Matched by full name so a
 * same-named tool elsewhere (for example `computer.wait_for`) keeps its own classification. A hardened Codex session
 * runs with approval policy "never" and refuses any tool not marked read-only, so a missing entry here makes the tool
 * unusable there (LT-1264).
 */
const BROWSER_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'browser.accessibility_snapshot', 'browser.console_messages', 'browser.network_requests', 'browser.wait_for',
  'browser.assert_persisted', 'browser.write_journal', 'browser.checkpoint_resume',
]);

/** Hints only: original permission checks remain authoritative. Unknowns mutate. */
export function defaultToolAnnotations(name: string): NonNullable<McpServerToolDefinition['annotations']> {
  const leaf = name.split('.').at(-1) ?? name;
  const readOnly = /^(?:list_|get_|read_|search_|describe_|query_|measure_|inspect_|check_)/.test(leaf)
    || READ_ONLY_LEAVES.has(leaf)
    || BROWSER_READ_ONLY_TOOLS.has(name);
  return { readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: true };
}
