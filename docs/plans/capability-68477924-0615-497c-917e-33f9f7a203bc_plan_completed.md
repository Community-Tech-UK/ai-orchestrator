# Capability repair 68477924-0615-497c-917e-33f9f7a203bc

## Status

On main: yes (this landing commit). Closed on 31 December 2026.
Built and round 1 finding fixed in the queue worktree, awaiting independent review. A repaired control never marks its originating check passed.

Done: `liveTestCodexStandIn({action: 'start', dropStreams: 0, todoList: true})` makes a disposable Codex session record a fixed list through Codex's own `update_plan` and app-server. The session name hover card now reads that list under `providerSessionId` (LT-1593), and was seen showing `Step 2 of 3: Stand-in step two` on a test Mac copy.

Next: the checker probes it (needs a computer with Codex: `dev-app.js start --needs codex`; steps in the runbook row and history).

Open: current Codex offers no to-do tool unless configured, so ordinary Codex sessions still have no list (out of scope).

Evidence: `capability-68477924-0615-497c-917e-33f9f7a203bc_plan_history_5ad0f03f14b835dce24e72ee10e4b4ed76a5baba4c075787282d61510491116e_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "livetest-codex-todo-list",
  "check": "Hover a session row's name block: a small card shows \"Step N of M: \u003cstep>\" when the session has a to-do list (Codex sessions only).",
  "requiredAction": "Make a disposable Codex session record a to-do list on demand, or establish that current Codex no longer offers a to-do tool.",
  "platform": "any",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Asked Codex on the Windows copy (gpt-6.1-sol, gpt-5.6-luna) to use update_plan",
      "observedAt": 1798700700000,
      "result": "Codex said no update_plan tool is available."
    },
    {
      "operation": "Asked Codex 0.178.0 on the test Mac copy, including a search of its tool lists",
      "observedAt": 1798709100000,
      "result": "No update_plan tool found. The campaign runbook lists no control that produces one."
    }
  ],
  "alternative": "Writing the to-do store directly shows the card but skips the path from Codex.",
  "expectedResult": "The hover card reads Step 2 of 3 from a list that arrived through the Codex app-server.",
  "implementation": "First confirm whether the app-server still registers update_plan. If it does, extend the live-test Codex stand-in to answer with that call; if not, record that the card cannot appear with current Codex."
}
</capability_evidence>

## Refined implementation

Finding (Codex 0.180.0, loopback provider, no sign-in): `update_plan` is not offered by default. `-c tools.update_plan={enabled=true}` offers it, and calling it sends `turn/plan/updated` to app-server clients. Without the setting the call is answered `unsupported call: update_plan`. So extend the existing live-test Codex stand-in; add no new channel or control.

Files:

- `src/main/cli/adapters/live-test-codex-stand-in.ts`: a `todoList` choice. The server's first answered (not dropped) request calls `update_plan` once with a fixed three-step list (done, in progress, pending); later requests reply as before. Only such a session gets the `tools.update_plan` override.
- `src/main/ipc/handlers/live-test-codex-stand-in-handlers.ts`, `packages/contracts/src/schemas/instance.schemas.ts`, `src/preload/domains/live-test-codex-stand-in.preload.ts`: `todoList?: boolean` on `start`. The caller supplies no list content.
- The four stand-in specs, and the control's row in `livetest-capability-repair-runbook.md`.

Acceptance checks:

- Unit: one plan call, sent after any cut streams; override present only with `todoList` and only in a live-test copy; gone after release or remove; non-boolean and unknown fields refused; the app-server notification from that call fills the list as 2 of 3.
- Runtime: in a disposable copy, `start({dropStreams: 0, todoList: true})`, send one message, read the list and the hover card `Step 2 of 3`; `remove` leaves no session.

Out of scope: turning the tool on for real Codex sessions (a product change).

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Hover a session row's name block: a small card shows \"Step N of M: \u003cstep>\" when the session has a to-do list (Codex sessions only).",
  "expectedResult": "The hover card reads Step 2 of 3 from a list that arrived through the Codex app-server."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
