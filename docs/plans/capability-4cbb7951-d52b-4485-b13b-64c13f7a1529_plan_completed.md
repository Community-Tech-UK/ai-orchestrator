# Capability repair 4cbb7951-d52b-4485-b13b-64c13f7a1529

## Status

On main: yes (this landing commit). Closed on 29 December 2026.
Active. Built in the worktree: three actions (`recovery-request`, `recovery-poll`, `sample-read`) on the live-test-only `liveTestBrowserChromeControl`, with unit tests, a runbook row and passing checks. Done: items 1 to 4 and verifier fixes through round 19. Rounds 16 to 18: review and read run only for the tab's current holder; a holder must have a non-ending, awake status, a process and an adapter; the read answers only while the tab stays on its pinned page. Round 19 (verifier round 2): the sample read is tied to the exact top document it was first checked in, so a page replaced on the same loopback origin is refused (`browser_read_document_changed`); extension 0.2.79, pinned-read minimum 0.2.79 (review minimum stays 0.2.77). A holder handling Stop or a force-cancel (`interrupting`, `interrupt-escalating`, `cancelling`) or restarting (`respawning`) is `session_not_live`, even with its process and adapter present. Round 20: the parked size-check failure was main's `vcs-handlers.ts`, since fixed on main and merged; gates pass. Next: independent review, then the checker's runtime probe on the test Mac (item 5; nothing deferred). Decisions: the sample read is a deep read (`console_messages`); a repaired control never marks its originating check passed; the person's approved release still reviews unpinned. Open (not this job): the older `stand-in-fill` action on main can still claim afresh after a reload. Evidence: `capability-4cbb7951-d52b-4485-b13b-64c13f7a1529_plan_history_a10447524088eaeced18b50d11784fd2ab1fb23ae179d27557f2ba0767b6bfba_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "disposable-browser-recovery-request",
  "check": "Reach the card, then press **Stop** on the session before answering. Expected: the card disappears; calling the tool with the `requestId` gives `stale_review` / `approval_expired`; nothing was released (reads still refused).",
  "requiredAction": "In a disposable session, request and poll a genuine browser recovery for its owned protected loopback page. Keep the operator decision separate. The same control is needed for checks 1, 4 and 6.",
  "platform": "macos",
  "provider": "browser-gateway",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Preflight, open, protect and request recovery in a disposable agent session",
      "observedAt": 1797650720000,
      "result": "Two test browsers running on the test Mac. Stand-in fill succeeded. Claude denied the recovery tool before dispatch and no pending recovery appeared."
    },
    {
      "operation": "Check supported session helper and try sample download after a worker stop and fresh contact",
      "observedAt": 1797650903000,
      "result": "The helper has no recovery or deep-read method. The app reported a tab held by another session. The owning provider refused download."
    }
  ],
  "alternative": "The installed gateway returned pending on both computers. Stopping that queue worker would prevent polling. Sample card data proved presentation only.",
  "expectedResult": "The original session can check that Stop expired its request and that a deep read is still refused, including on the owned browser after restart.",
  "implementation": "Provide an owned live-test session control to request and poll recovery through the normal gateway and check the outcome of a fixed harmless sample read. Restrict it to an owned loopback fixture on a running test browser. Preserve all approval, ownership and Stop checks. Never decide requests or return page values. Test refusal and cleanup.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Design (refined before editing code)

Source-path reproduction: the only way to raise a recovery request is the agent tool `browser.recover_secret_observation` (`browser-secret-recovery-operations.ts`), which needs an agent session's own tool call (the Claude session denied it before dispatch). The live-test copy's page-side controls (`liveTestBrowserChromeControl`: `close-tab`, `stop-service-worker`, `stand-in-fill`) have no recovery or read action, so a check cannot request, poll or probe a read without an agent making the call itself.

Smallest bounded interface: three more actions on the existing channel `LIVE_TEST_BROWSER_CHROME_CONTROL` (registered only in a live-test copy). No new channel, so no generator run.
- `recovery-request {profileId, targetId}`: calls the normal `BrowserGatewayService.recoverSecretObservation` as the session that last used the agent-opened tab (`agentTabs`), run as that session's browser owner, with a fixed reason. Refused when no live holder exists. The card appears for that session as for a real request.
- `recovery-poll {profileId, targetId, requestId}`: the same normal call with `requestId`, as the session named on the approval record. Refused unless the request is a recovery request for that profile and tab, on a connected node with a running test browser, and every reviewed origin is loopback. Works after Stop (that is the check).
- `sample-read {profileId, targetId}`: one deep read (`console_messages`: the extension refuses it on a protected site, whereas a snapshot is masked and still works) through the normal gateway as the holder; reports only `{readable, reasonCode}`, never page text, title or address.
- Bounds shared with the existing actions: tab on a remote node whose test browser is `running`, loopback address. Replies carry fixed states and codes only. The control never approves, denies, expires or cancels a request (the person presses Approve/Deny/Stop), and holds no state, so cleanup is the existing Stop path (`expireSecretRecoveriesForInstance`).

Files: `packages/contracts/src/schemas/instance.schemas.ts` (payload union), `src/main/browser-gateway/browser-live-test-chrome-control.ts` and `.spec.ts`, `src/main/browser-gateway/browser-gateway-service.ts` (one read-only `sessionHolderOfTab`), `src/main/ipc/handlers/live-test-browser-chrome-control-handlers.ts` and `.spec.ts`, `src/preload/domains/live-test-browser-chrome-control.preload.ts`, `docs/plans/livetest-capability-repair-runbook.md` (row).

Acceptance: unit tests for each action's success, out-of-scope refusals (real site, no remote node, no test browser, stale test browser, unknown tab, no or dead holder, request of another kind, request for another tab, non-loopback origins), no value in replies, and schema rejection of extra fields; typecheck, lint and builds pass; the probe on the test Mac requests a recovery, sees `approval_pending`, polls to `stale_review/approval_expired` after Stop, and sees `sample-read` refused.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Reach the card, then press **Stop** on the session before answering. Expected: the card disappears; calling the tool with the `requestId` gives `stale_review` / `approval_expired`; nothing was released (reads still refused).",
  "expectedResult": "The original session can check that Stop expired its request and that a deep read is still refused, including on the owned browser after restart."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
