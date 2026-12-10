# Capability repair e6639333-0316-4308-a6a2-6a08d7e2477f

## Status

On main: yes (this landing commit)
Implemented in the worktree: `send_node_input {instanceId, message}` (owner-only, idle-only, in-flight guard), wired through RPC server, forwarder, deferral list, docs; specs added. `npm run checks` (typecheck, spec typecheck, lint, LOC, UI hints, both builds) and 11 related spec files pass. Not yet done: independent review, and the runtime probe on the Windows PC or test Mac (needs the rebuilt app; steps in the `_plan_livetest.md` beside this plan). A repaired control never marks its originating check passed. Round evidence: `capability-e6639333-0316-4308-a6a2-6a08d7e2477f_plan_history_8b37d8e9da1a34f30bea06e37aaa2a69bdabd9d7746603b8503d60e3c16463c6_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "send-prompt-to-remote-instance",
  "check": "A second Codex turn on the same remote instance still works.",
  "requiredAction": "Send a second short prompt to an existing run_on_node Codex instance on windows-pc, from an agent session, before terminating it.",
  "platform": "windows",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Review agent tools that act on a run_on_node instance",
      "observedAt": 1796628771000,
      "result": "Only run_on_node, read_node_output and terminate_node_instance exist; none sends a follow-up prompt."
    },
    {
      "operation": "Search docs/AIO_MCP_CLI.md for a per-instance send command",
      "observedAt": 1796628771000,
      "result": "No send-to-instance command documented; plan_queue_livetest_child_message is limited to Plan Queue fixture sessions."
    },
    {
      "operation": "Consider driving the packaged Harness UI",
      "observedAt": 1796628771000,
      "result": "Packaged app has no debug port and Harness itself is a hard-denied Computer Use target."
    },
    {
      "operation": "Consider a Windows-hosted disposable worker via dev-app.js worker-start",
      "observedAt": 1796628771000,
      "result": "Fresh home has no Codex sign-in and copying a login is not permitted, so a real Codex turn cannot run there."
    }
  ],
  "alternative": "2026-11-11 substitute: disposable local worker with Codex, sendInput second prompt gave one reply and no restart. This exercises the same RemoteCliAdapter and worker Codex exec path but is not the windows-pc run.",
  "expectedResult": "Second prompt gets exactly one reply, instance returns to idle, no 'Session restarted automatically' message and no Adapter exit event with previousStatus busy in coordinator app.log.",
  "implementation": "Add an orchestrator tool (for example send_node_input {instanceId, message}) next to read_node_output that only accepts instances spawned by run_on_node from the calling session, routes to the existing instance sendInput path, and refuses other instances. Test ownership checks, the busy/idle result and that interactive user sessions are refused. Document it in docs/AIO_MCP_CLI.md."
}
</capability_evidence>

## Refined design (concrete files)

New tool `send_node_input {instanceId, message}` (message 1-20000 chars, strict schema). It sends one follow-up prompt to an existing `run_on_node` instance and returns once the turn has started (it never waits out the turn; use `read_node_output waitMs` for the reply).

- `src/main/mcp/orchestrator-node-input-tools.ts` (new): args schema, result type, `SendNodeInputFn`, `NodeInputToolContext`, tool definition (needs the calling session id; refuses without it) and forwarder tool.
- `src/main/app/send-node-input.ts` (new): `createSendNodeInput(manager)`. Refuses: unknown instance; any instance that is not remote, has no `spawnDepth`, or whose `spawnParentInstanceId` is not the caller (interactive sessions, other sessions' children, stale/orphaned ownership); any status other than `idle`/`ready` (working, waiting for input/permission, terminated, failed...); a second send while the first is still being dispatched (per-instance in-flight guard). Then calls `instanceManager.sendInput`, not awaiting the whole turn, and waits (max 15 s) for the instance to turn busy or the send to fail; a failed send is thrown, a slow start returns `started: false`.
- Wiring: `orchestrator-tools.ts` (context + tool list), `orchestrator-tools-rpc-server.ts` (option, dispatch case, toolset name, both factory contexts), `orchestrator-tools-mcp-forwarder.ts`, `orchestrator-tools-step.ts` (inject), `orchestrator-mcp-deferral.ts` (remote-worker core list), `docs/AIO_MCP_CLI.md`. Not added to the ask-first allowlist (it acts, so stays held for approval).
- Acceptance: specs for schema, ownership refusals (interactive, other parent, local, terminated), busy/in-flight refusal, success path, failed send, forwarder/dispatch/deferral lists; typecheck, lint, build, loc check pass; checker probe on a windows-pc `run_on_node` Codex instance: second prompt gets one reply, no restart.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "A second Codex turn on the same remote instance still works.",
  "expectedResult": "Second prompt gets exactly one reply, instance returns to idle, no 'Session restarted automatically' message and no Adapter exit event with previousStatus busy in coordinator app.log."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
