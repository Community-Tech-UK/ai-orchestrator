# Capability repair 3abd62fd-c666-4ba3-9d85-bae4f3fa7982

## Status

On main: yes (this landing commit). Closed on 31 December 2026.
Active. A repaired control never marks its originating check passed.

Done (30 December): cause found, the read-only notice built and tested, project checks passed, worker's runtime probe
passed on the test Mac (items 1-4). The one test that failed after the merge is fixed and the full suite passes.

Next: independent review and the checker's probe (item 5, "Probe recipe"), landing, then the originating check.

Decisions: who gets browser and desktop tools is unchanged (see Design). No command moves or grants anything new.

Open: the originating run `292965c9` still has a marked owner, so a rerun fails the same way until James moves it
(Plan Queue page: pick that live test run, Pause, "Move to another session", an ordinary chat, Move, Resume). That
works without a rebuild; the new notice needs Harness rebuilt and restarted.

History: `capability-3abd62fd-c666-4ba3-9d85-bae4f3fa7982_plan_history_7bc89c6701b3d7ac8126ba8110cfaea91314b62854d4df6002c743aeb6d4b536_completed.md`, not needed to continue.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "live-check-run-with-browser",
  "check": "5. Open checks 2(a) and 3 of the 5 December live test",
  "requiredAction": "Run this live test document from a Plan Queue run owned by an ordinary chat, not one Harness marks as working on Linear tickets, so the worker and its test children have Browser Gateway tools.",
  "platform": "any",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Read this job session's MCP setup line in app.log",
      "observedAt": 1798663344000,
      "result": "Plan Queue role skips MCP servers: browser, desktop."
    },
    {
      "operation": "plan_queue_livetest_child_start with provider claude and five browser approve_tools",
      "observedAt": 1798663344000,
      "result": "Refused: a session working on a Linear ticket has no browser, so its child cannot be given Browser Gateway tools."
    },
    {
      "operation": "Check the run's saved config and the owning chat's MCP setup lines",
      "observedAt": 1798663344000,
      "result": "The run has no Linear flag; the owning chat also has browser and desktop skipped, and sessions take their parent's mark."
    }
  ],
  "alternative": "A test copy with a disposable browser was already used on 11 and 21 December and was not accepted for this check. Creating an automation to get browser tools would go round a deliberate restriction, so it was not tried.",
  "expectedResult": "The job lists Browser Gateway tools, can start a restricted Claude child with browser approve_tools, and runs both remaining parts of check 5.",
  "implementation": "No code change proposed: start the live test run from an ordinary chat, then follow the 30 December evidence steps."
}
</capability_evidence>

## Design (30 December 2026)

**Cause.** The run that holds the originating document (`292965c9`) is owned by chat `c3u24x0yx`, a twice-restored
Set aside agent (`c6uphjwo9`, then `ch6etr5do`), which adopted the run when its first owner had gone. A job session
takes its parent from the run's current owner (`plan-queue-worker-launch.ts`, `plan-queue-checker-spawn.ts`) and its
parent's Linear mark (`instance-create-builder.ts`); a marked session gets no browser or desktop control
(`mcp-role-policy.ts`).

**Not loosened.** This was checked on purpose by the 5 December security review (that plan's history, finding 2): a Set
aside agent may own a stranded run, and its sessions then take its mark. This plan supplies no authority to change it.

**Route that already exists.** A handover to an ordinary session: Move on the Plan Queue page, which is James's action
(a queue session cannot move a run). Sessions started after the move get the browser again.

**Missing control.** Nothing says that a run is in this state or what would end it: the job only finds it has no
browser, and the earlier evidence could not say why. Add one read-only notice. It grants nothing and moves nothing.

- `packages/contracts/src/schemas/plan-queue.schemas.ts`: optional `ownerWithholdsBrowser` on the run DTO.
- `src/main/plan-queue/plan-queue-messages.ts`: set it when the owner carries the mark, the run is not itself Linear
  work (not a ticket run, no `linearRunSession`), and the run still has work for an owner. The coordinator applies it
  to both run reads.
- `plan_queue_status` (`plan-queue-tool-operations.ts`): one `ownerNotice` sentence.
- Plan Queue page, beside Move (`plan-queue-run-owner.component.*`): the same fact and what to do.

Acceptance: the notice appears for a marked owner and for nothing else in the list above; it goes after a move to an
ordinary session, and a job session built under the new owner keeps the browser server while one under the old owner
does not. Out of scope: any change to who gets browser or Linear tools, and moving a run automatically.

## Probe recipe

Start a test copy of the reviewed checkpoint with `dev-app.js start --mac --remote-only --needs claude,codex` (add
`--checked-tree` as the prompt says), click "Use this Mac as the main Harness" if offered, and drive the window's
`electronAPI` over CDP. Codex: never the Community Tech account. Claude: not SUAS.

1. `createInstance`: an ordinary chat. `planQueueLiveTestFixtureStart` under it (`kind: 'livetests'`,
   `workload: 'long'`, Claude workers, Codex verifiers, `scriptedChecker: {verdict: 'PASS', findings: []}`).
2. `planQueueControl` cancel that run to leave a set-aside job, then `planQueueStartSetAsideAgent`
   (`workspaceCwd`: the fixture's repo) to make a Set aside chat.
3. Start a second fixture run under the ordinary chat, pause it, hand it over to the Set aside chat.
   `planQueueGet` shows `ownerWithholdsBrowser: true`.
4. Resume: `app.log` says the new worker "skips MCP servers" browser and desktop; the Plan Queue page shows the warning.
5. Pause, hand back to the ordinary chat: the flag and warning go. Resume: the next worker has no skip line.
6. Remove the fixtures, stop the copy, delete its data folder.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "5. Open checks 2(a) and 3 of the 5 December live test",
  "expectedResult": "The job lists Browser Gateway tools, can start a restricted Claude child with browser approve_tools, and runs both remaining parts of check 5."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
