# Capability repair 52cb2cc9-083b-42fc-8030-1c0724776446

## Status

On main: yes (this landing commit)
Implemented in the worktree: receipt written when `plan_queue_report_verdict` is accepted, and `plan_queue_status` with `evidence:true` now shows per item `verdictRounds` (receipt beside stored verdict, with a comparison). Targeted and plan-queue tests, typecheck, lint, line ratchet and both builds pass. Left for the independent checker: review and the runtime probe on the Windows PC or test Mac (read a finished checker's receipt through `plan_queue_status`). Round evidence: capability-52cb2cc9-083b-42fc-8030-1c0724776446_plan_history_2bd4c8288b49c597eacc054c14110456c42cdb69d6011ace40416bd009ca8c4e_completed.md. The originating check is not marked passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "verifier-receipt-readback",
  "check": "Have the newly assigned verifier submit its own result via plan_queue_report_verdict, retain the accepted: true response, then read back the stored verdict through supported Queue status and compare findings/round/state with the receipt",
  "requiredAction": "Read a finished verifier's accepted receipt (and the route it used to discover plan_queue_report_verdict) alongside the item's stored verdict",
  "platform": "macos",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "plan_queue_status with run_id and evidence:true for the previous run of this document",
      "observedAt": 1796672443881,
      "result": "Stored verdict, round, state and findings are shown for the parked item, but no verifier receipt (accepted:true) and no verdict-tool discovery route."
    },
    {
      "operation": "read_session for finished checker sessions (earlier runs recorded not-found for xto0i5ebw, x3t5jg2yf, x800qkx7p)",
      "observedAt": 1796672443882,
      "result": "Finished checker sessions are not readable, so the receipt cannot be recovered from the transcript."
    }
  ],
  "alternative": "Compare only the stored verdict with the findings the worker received; this does not prove the verifier held an accepted response.",
  "expectedResult": "Status evidence lists, per checker session, the verdict tool call's accepted response and the stored verdict fields, so a worker or coordinator can compare them.",
  "implementation": "When plan_queue_report_verdict is accepted, persist a small receipt record (item id, checker session id, accepted flag, verdict, finding count, timestamp) with the item's timeline, and expose it in plan_queue_status with evidence:true. Test that the receipt matches the stored verdict and survives checker session cleanup."
}
</capability_evidence>

## Design (refined before coding)

Reproduction: `plan_queue_status` (no run_id) shows each item's `verdict`/`findings` but nothing that records what the verifier's `plan_queue_report_verdict` call was told; with `run_id`+`evidence:true`, `describeRunEvidence` (src/main/plan-queue/plan-queue-run-evidence.ts) lists gate receipts and a timeline only. The coordinator's `reportVerdict` (plan-queue-coordinator.ts) only parks the verdict in memory (`PlanQueueItemFlow.pendingVerdicts`); the stored row is written later by `PlanQueueVerification.record` when the checker's turn ends, and it can differ (a PASS is downgraded to FAIL on machine problems). Checker sessions are deleted afterwards, so the call cannot be re-read.

Changes:
1. New `src/main/plan-queue/plan-queue-verdict-receipts.ts`: reason `verifier-verdict-receipt`; `recordVerdictReceipt` writes an item event (from = to = `verifying`, so it is a decision note, not a state change) with JSON `{checkerSessionId, accepted:true, verdict, findingCount, round}` where `round` is `item.round + 1`, the round number the stored verdict will carry. `describeVerdictRounds` pairs each receipt with the stored verdict of the same item and round (first unpaired, in saved order) and labels it `matches`, `differs` (names the fields), `awaiting-stored-verdict`, or `no-checker-receipt` (Harness's own gate failures and rounds before this change).
2. `PlanQueueHistoryStore.listVerdictReceipts(runId)`: all receipts of a run, oldest first, not subject to the 500-event timeline cap.
3. `PlanQueueCoordinator.reportVerdict` records the receipt only after the existing owner check and `recordVerdict` succeeded, so a rejected call (wrong or stale verifier, inconsistent verdict, closed round) leaves none. A failed receipt write is logged and does not undo the accepted verdict; the gap then shows as `no-checker-receipt`.
4. `plan_queue_status` with `run_id` and `evidence:true`: each item gains `verdictRounds` (via new coordinator `listVerdictEvidence`, wired in plan-queue-tool-operations.ts). Tool description and docs/AIO_MCP_CLI.md, docs/llm/AIO_MCP_CLI_REFERENCE.md updated.
5. Discovery route: the checker prompt names the tool (`VERDICT_TOOL`, plan-queue-prompts.ts:24); nothing new is added for it.

Acceptance: unit tests for receipt record/pairing/mismatch/unpaired; coordinator spec: accepted verdict leaves a receipt matching the stored verdict, rejected stale/other-session call leaves none, receipt survives the checker session being removed; tool-operations spec carries `verdictRounds` into evidence; typecheck, lint and build gates.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Have the newly assigned verifier submit its own result via plan_queue_report_verdict, retain the accepted: true response, then read back the stored verdict through supported Queue status and compare findings/round/state with the receipt",
  "expectedResult": "Status evidence lists, per checker session, the verdict tool call's accepted response and the stored verdict fields, so a worker or coordinator can compare them."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
