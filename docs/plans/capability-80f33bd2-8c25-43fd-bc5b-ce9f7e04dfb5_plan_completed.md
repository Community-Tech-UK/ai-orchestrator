# Capability repair 80f33bd2-8c25-43fd-bc5b-ce9f7e04dfb5

## Status

On main: yes (this landing commit)
Implemented in the worktree; waiting for the independent runtime probe.
Done: `approve_tools` on `plan_queue_livetest_child_start` (install/restore only), stored on the child, written into the
Codex approval for the orchestrator wrapper, and enforced in `OrchestratorToolsRpcServer` (child may call only the listed
tools). Round 4 fix: a stand-in caller's folder is claimed as an OpenCode-only question folder, so a Codex child sharing
it ended before its first turn; `LivetestChildService.startOne` now gives the child its own plain `child-*` folder inside
the caller's folder when the caller's folder is a question folder (removed with the caller). New specs cover it.
`npm run checks` passes (all 7). Next: the checker probes in a rebuilt copy, then the coordinator reruns the original
check. Decisions and evidence: design below; history file beside this plan.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "second-live-session-orchestrator-tools",
  "check": "Create a second session and call install and restore test extension while another session holds the lease",
  "requiredAction": "Call install_test_browser_extension and restore_test_browser_extension from a second live session while the first holds a lease",
  "platform": "macos",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Hold a 15-minute lease on ct-test-mac, start a hardened codex test child with plan_queue_livetest_child_start and ask it to call install then restore on ct-test-mac",
      "observedAt": 1796636890000,
      "result": "Child found both tools via tool_search/describe but both tool_execute calls failed: 'MCP tool call requires approval, but approval policy is never'. Child removed; lease restored by owner."
    },
    {
      "operation": "Considered subagents and the aio-tool stdio helper",
      "observedAt": 1796636890000,
      "result": "Subagents do not inherit MCP tools; the stdio helper is not present and would run as the same session, so it cannot be a second owner."
    }
  ],
  "alternative": "Unit tests of the lease owner check do not prove the live refusal text or that a different session id reaches the coordinator.",
  "expectedResult": "Second session's install is refused (another session's lease) and its restore is refused (not the installing session); extensionVersion unchanged.",
  "implementation": "Give a test-owned second session a way to run named orchestrator tools without interactive approval, for example a test child option on plan_queue_livetest_child_start that pre-approves a short allowlist (install_test_browser_extension, restore_test_browser_extension), scoped to the child, removed when it ends; test that the child's ownerId differs from the parent's and that cleanup removes the allowlist."
}
</capability_evidence>

## Reproduction and root cause (read from source)

A hardened Codex child runs in exec mode, where the approval policy is `never`: Codex refuses any MCP tool that is not read-only, and `orchestrator.tool_execute` (the stable-mode wrapper every non-core orchestrator tool goes through, including `install_test_browser_extension` and `restore_test_browser_extension`) is a "mutating" tool by name (`tool-annotations.ts`). Only `list_automations` and `update_automation` are pre-approved on the Harness orchestrator bridge (`static-mcp-codex-config.ts`, `ORCHESTRATOR_SELF_MANAGEMENT_TOOL_APPROVALS`). Browser Gateway pre-approves its own wrapper only because the gateway re-checks every call. Subagents do not inherit MCP tools and the child's `ownerId` is its own instance id, so no other route gives a second owner.

## Refined design (smallest bounded interface)

1. `plan_queue_livetest_child_start` gains optional `approve_tools`: a non-empty list drawn only from `install_test_browser_extension` and `restore_test_browser_extension` (Zod enum; anything else is rejected at the schema). Same callers as today (live-test worker/checker, livetests run or running capability repair).
2. The service records the de-duplicated list on the child as metadata `livetestChildApprovedTools`; the child dies with the owner / on remove, which removes the grant (nothing outlives the child).
3. Spawn: `spawn-config-builder.ts` reads that metadata and adds env `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_PREAPPROVED` to the orchestrator bridge (`orchestrator-tools-mcp-config.ts`). `static-mcp-codex-config.ts` turns it into Codex `approval_mode = "approve"` for `orchestrator.tool_execute` (stable mode) or for the named tools (eager mode). Nothing changes for any other session.
4. Enforcement is in the app, not the child: `OrchestratorToolsRpcServer.handleRequest` takes a `restrictedTools(instanceId)` lookup (wired in `orchestrator-tools-step.ts` from the same metadata). A session with a list can call only `orchestrator_tools.<listed name>`; everything else is refused, so the approved wrapper cannot reach `run_on_node`, settings writes, etc. Install/restore still use the caller's own instance id as lease owner, so the child is a genuinely different owner from its parent.
5. Shared constants live in `src/main/mcp/livetest-child-tool-approval.ts` (Electron-free).

Acceptance checks: schema rejects unlisted tool names; service stores the list, de-duplicates, stores nothing when omitted; bridge env and Codex TOML carry the approval only for such a child (wrapper in stable mode, names in eager mode); RPC server allows only the listed methods for a restricted instance and is unchanged for others; ended child leaves no grant; existing tool-schema budget and forwarder specs stay green.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Create a second session and call install and restore test extension while another session holds the lease",
  "expectedResult": "Second session's install is refused (another session's lease) and its restore is refused (not the installing session); extensionVersion unchanged."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-80f33bd2-8c25-43fd-bc5b-ce9f7e04dfb5_plan_history_ac668fba38df9497e1949bc058ddf05380f83e832d6ea44e6a1a207a8beb92ca_completed.md`.
