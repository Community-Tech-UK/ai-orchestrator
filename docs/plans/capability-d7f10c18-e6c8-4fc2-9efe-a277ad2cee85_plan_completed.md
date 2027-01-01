# Capability repair d7f10c18-e6c8-4fc2-9efe-a277ad2cee85

## Status

On main: yes (this landing commit). Closed on 1 January 2027.
Verification round 3's finding is fixed in the queue worktree; awaiting re-verification and the checker's runtime probe.

- Done: `electronAPI.liveTestUsageHold` (live-test copies only), tests, runbook row. A held turn is released only once the effort change has finished and the session is ready on another effort. Claude, this computer and folder-inside-profile are checked at arm, hold and release; the folder is compared against the profile path verified at startup, never resolved again, so a profile folder later replaced by a link refuses everything. `npm run checks` and related tests pass; the full suite last passed before the merges.
- Shown 1 January on the PC with the round 2 code and a stand-in given non-zero usage: release refused while the replacement was starting, then released once ready; refused after the folder was relinked outside; a folder relinked before the turn left it unheld. The round 3 fix is covered by unit tests only.
- A real Claude turn has not been rerun on this code (test Mac busy). The round 2 checker's real-turn probe passed on earlier code.
- Next: checker probes the control (runbook row "Change a Claude session's effort while a real finished turn's usage is still not booked"), then the coordinator reruns the originating check, which this plan does not mark passed.
- Decision: the delay is made by the control through the same deferral a late provider result uses; the provider's turn and figures are untouched.
- Details: `## Design` below and the history file.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "claude-late-usage-live-control",
  "check": "Run one disposable Claude turn at Max effort and inspect field names/counters only in the new attribution record. Expect the effort and provider-session identity captured for that turn, even if settings change while late usage arrives. Attribution is enabled by default; an explicit `AIO_COST_ATTRIBUTION=0` or `false` opts out and must produce honest missing-effort coverage rather than guessed data.",
  "requiredAction": "Observe a real Max-effort Claude turn produce usage after the effective effort setting changes in an owned dev copy, with only timing and attribution field names recorded.",
  "platform": "macos",
  "provider": "claude",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Checked the dated live record and connected test worker health",
      "observedAt": 1798733912282,
      "result": "The test Mac is connected and the 19 December record has five real Max-effort trials: all usage records preceded the effective change by 17–44 ms. The 31 December profile proves disposable Claude sign-ins now work."
    },
    {
      "operation": "Discovered live fixture controls and traced the native and worker usage paths",
      "observedAt": 1798733912282,
      "result": "No owned control found that can hold and release a real late usage result. claude-cli-adapter.ts:1302 only defers on a turn error, and the remote settlement forwards already-pending usage. The existing Claude stand-in is synthetic."
    },
    {
      "operation": "Ran the focused deferred-attribution regression",
      "observedAt": 1798733912282,
      "result": "The focused run passed 224 tests across four specs, including communication-completion-cost.effort.spec.ts, which explicitly defers a synthetic response and verifies the captured effort; it does not show a real provider result arriving late."
    }
  ],
  "alternative": "Keep the existing real Max and opt-out evidence and the passing in-process regression. A repeat of an ordinary successful turn cannot predictably invert the recorded order.",
  "expectedResult": "One disposable real turn is recorded as Max under its original provider-session identity even though the app observes the effort setting change before usage settlement. Only timestamps, field names and aggregate counts are retained.",
  "implementation": "For an isolated dev copy only, investigate a bounded, single-turn gate at the existing native or remote usage-settlement boundary that holds an actual provider result until the new effort setting is observed, then releases the result unchanged. Keep normal production paths disabled for the gate, put a timeout on the hold, and clean up the owned profile. If the real provider never yields a turn eligible for deferral, retain the check as open."
}
</capability_evidence>

## Design

Call path: the adapter emits `complete`; `InstanceCommunication` captures the billing identity (effort, provider session) with `captureCompletedTurnIdentity`, then books it with `recordCompletionCost`, which waits if the response's usage is deferred (`deferred-response-usage.ts`). Production defers only errored resident turns, so a successful turn books at once and a later effort change cannot precede it.

Control: in a live-test copy only, `electronAPI.liveTestUsageHold` arms one hold on one owned Claude session on this computer. The next successful completion's usage is deferred through that same production mechanism, with the identity captured at completion, as its booking registers, and released unchanged.

Files:
- `src/main/instance/live-test-usage-hold.ts`: one hold at a time (`armed`, `held`, then `released`, `cancelled` or `expired`), time limit on both waits.
- `communication-completion-cost.ts`: `captureCompletedTurnIdentity` marks the identity, and `recordCompletionCost` offers that completion to the hold once, with no await before the booking registers. Offering earlier (at capture) would hold a turn that a restart during the output drain then drops unbooked.
- `src/main/ipc/handlers/live-test-usage-hold-handlers.ts`, registered by `instance-handlers.ts`; channel in `instance.channels.ts`, schema in `quota.schemas.ts`, preload domain, generated channels.
- `src/main/app/live-test-profile-folder.ts`: the existing multi-verify "inside this copy's profile" rule, shared. The session folder is resolved; the profile path is the one verified at startup and is used as it is, never resolved again.
- Runbook row in `livetest-capability-repair-runbook.md`.

Ownership (Claude, this computer, folder inside the profile) is checked at arm, again as the turn is held and again at release. A change shows its new effort while its replacement session is still starting, so release also needs the change finished: no runtime-change claim, nothing queued, and the session `idle`, `ready` or `waiting_for_input`.

Checks: no handler in a normal app; refused for a missing, non-Claude, remote or outside-profile session, a second hold, a stale hold id, release before a finished change has altered the effort, and release once the session is no longer owned; an errored, compaction, usage-less or provider-deferred completion is left alone; cancel, time limit and session removal book the held turn; a new hold works afterwards; booked row keeps the captured effort and session.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Run one disposable Claude turn at Max effort and inspect field names/counters only in the new attribution record. Expect the effort and provider-session identity captured for that turn, even if settings change while late usage arrives. Attribution is enabled by default; an explicit `AIO_COST_ATTRIBUTION=0` or `false` opts out and must produce honest missing-effort coverage rather than guessed data.",
  "expectedResult": "One disposable real turn is recorded as Max under its original provider-session identity even though the app observes the effort setting change before usage settlement. Only timestamps, field names and aggregate counts are retained."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-d7f10c18-e6c8-4fc2-9efe-a277ad2cee85_plan_history_7f50fe0e6dc08a54fd37509005bf9da1e2073b15389c99e0cdb8f2ad3bc207d8_completed.md`.
