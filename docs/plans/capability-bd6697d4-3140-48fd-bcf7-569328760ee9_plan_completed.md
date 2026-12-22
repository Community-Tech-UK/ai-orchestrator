# Capability repair bd6697d4-3140-48fd-bcf7-569328760ee9

## Status

On main: yes (this landing commit)
Active. Round 5: the latest verifier finding (the stand-in read a request of any size before checking its token) is fixed. It now refuses a wrong token before reading, and the MCP transport reads the body with a 512 KiB limit; new specs fail without the fix. Earlier rounds fixed the other findings and built `liveTestLinearStandIn` (start, status, edit, clear) with its server, address rule, handler, contracts, preload, generated files and runbook row. Linear folder and handler specs and `npm run checks` pass. A worker smoke of this code in a test Mac copy passed (start, identify, confirm, team listed, unsigned request refused, clear). Decision: the probe must use a test Mac copy (`dev-app.js start --mac`); the PC's Linux copy has no secret storage and `start` refuses there. Next: independent review, the checker's runtime probe (`--mac --checked-tree`), then the originating check. A repaired control never marks its originating check passed. Round evidence: `capability-bd6697d4-3140-48fd-bcf7-569328760ee9_plan_history_cdfc35997a85caf93623d1053b5d7b12d12dd2ccf31b8f3c6572cb87746ef1fb_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "spare-time-connected-test-profile",
  "check": "4. The same for the original sign-in",
  "requiredAction": "Enable the original account in Accounts with automatic use allowed and paid extra usage off. With a real qualifying reading, use a disposable ORC ticket ready for the linked scratch repository. Observe the account, landing, status history and comments.",
  "platform": "macos",
  "provider": "linear",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Read Linear list and refresh, pool and original sign-ins in the owned copy after native quit and reopen",
      "observedAt": 1797657195777,
      "result": "Zero Linear connectors, not-set-up, no ready teams or tickets. Original profiles only. The message and startup holds both expired on time with a test Claude reading."
    },
    {
      "operation": "Read installed claims and usage history by account and verify Linear status history for the two disposable tickets",
      "observedAt": 1797657255000,
      "result": "One cancelled pooled attempt, zero landed jobs. No matching end-of-job reading before reset. Neither original account inside 36 hours. Two in-window pool accounts had stale full readings."
    }
  ],
  "alternative": "Both switches and readings verified. No Linear connector in the copy and neither original account inside 36 hours. Installed app has no original-account claim.",
  "expectedResult": "Switch persists, title and status agree, one run on the original account lands and Linear goes through In Progress to Ready for QA/Test with both comments.",
  "implementation": "Use a test profile provisioned with an approved Linear connector, private scratch project and eligible sign-ins. Recheck the original live behaviour. A normal queue fixture cannot stand in for a Linear claim. Do not copy credentials or change production policies."
}
</capability_evidence>

## Refined design (round 1)

Reproduction (source trace, `linear-connector-address.ts:23-49`, `linear-call.ts:liveRecord`, `connector-remote-client.ts`): Harness reads and writes Linear only through a connector at `https://mcp.linear.app/mcp` carrying a real sign-in. The saved-login search and secure fill cannot move a sign-in into a copy, and the spec forbids copying credentials. So a copy can never have a connector, team rules or tickets; the Linear half of the check is impossible whatever the quota state.

Control: in a live-test copy only, `electronAPI.liveTestLinearStandIn({action})` (no handler in a normal app; the module also refuses outside `isHarnessLiveTest()`):
- `start`: starts a loopback (127.0.0.1, random port) MCP server holding an in-memory scratch workspace: one user, one **private** team ORC with statuses Backlog, Todo, In Progress, Ready for Harness, Ready for QA/Test, Done, one project, and N (default 2, max 5) invented tickets in Ready for Harness with state history and no comments. It serves exactly the tools Harness calls (`whoami`, `list_teams`, `list_issue_statuses`, `list_issue_labels`, `list_projects`, `list_users`, `list_issues`, `get_issue`, `list_comments`) and the two writes (`save_issue` state, `save_comment`), and nothing else. It adds a connector record `live-test-linear` (bearer, `injectInto: []` so no session gets it) with a random per-launch token known only to the copy's own credential store and the stand-in, and registers the stand-in's exact address with the address rule.
- `status`: tickets with current status, full state history (with times) and comments, so In Progress then Ready for QA/Test and both comments can be read, plus counts of tool calls and whether the connector is still saved.
- `edit`: `{ticket, status}` moves a ticket as a person would (e.g. back into Ready for Harness). Strict payload, ids only from the scratch workspace.
- `clear`: stops the server, deletes the connector and its token, forgets the saved Linear connection if it names this connector.
Bounds: one stand-in at a time (start and clear take turns); the address rule accepts only the exact `http://127.0.0.1:<port>/mcp` the stand-in made while it is running, and only on its own `live-test-linear` remote bearer record (every other check, such as `autoConnect`, still applies, and real Linear is judged exactly as before); the token never leaves loopback; no real ticket text, credentials or production policy are read or changed; it dies with the copy.
Files: `src/main/plan-queue/linear/linear-live-test-stand-in.ts` (+ `.spec.ts`), `linear-connector-address.ts` (exact-address allowance), `src/main/ipc/handlers/live-test-linear-stand-in-handlers.ts` (+ spec), contracts channel `LIVE_TEST_LINEAR_STAND_IN` and `LiveTestLinearStandInPayloadSchema`, preload `liveTestLinearStandIn`, handler registration, generated channels and architecture inventory, one runbook row.
Acceptance: unit tests prove the real client and real `callLinearTool`/write path run against it, `checkLinearConnectorRecord` rejects the stand-in address when none is registered, after `clear`, for another port, for `https`, and still rejects every non-Linear address; out-of-scope ticket ids and extra fields are refused; stale/second start is refused; clear removes server, record and connection. Runtime probe: copy on a test computer, `start`, identify and confirm through the ordinary Plan Queue Linear panel, read `status`.
Not provided (stays with the original check): the quota window near reset (existing `liveTestQuotaSnapshot` pins the original Claude sign-in's figures), a signed-in Claude, and the run itself.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "4. The same for the original sign-in",
  "expectedResult": "Switch persists, title and status agree, one run on the original account lands and Linear goes through In Progress to Ready for QA/Test with both comments."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
