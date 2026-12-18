# Capability repair a5748b4d-bdd4-4acc-b655-ae3d8088a934

## Status

On main: yes (this landing commit)
Built, awaiting independent review and the runtime probe. Reproduced (this Mac, real OpenCode 2.5.1): the pinned executable already reaches a copy via the existing fixture, but its scripted model answered `/compact` with "OK." (OpenCode: compaction `failed`, template mismatch) and instantly, so nothing could be cancelled. Done: `--hold-compaction-ms`, template summary reply, compaction counts in `status` (`opencode-fixture.js`); specs; runbook text. Real binary: held compaction cancelled gave `stopReason: cancelled`, same session answered, next compaction completed. `npm run checks` and the fixture spec (40, on a machine with `ps`) pass. Not on main: the LT-1178 fix (branch oct2-later); the coordinator reruns the check after it lands. Next: checker probe on the test Mac (`_livetest.md`). Evidence and follow-ups: `_history.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "owned-opencode2-executable",
  "check": "On OpenCode 2, inspect the effective unattended native configuration without exposing credentials: stable Harness",
  "requiredAction": "Make a pinned OpenCode 2 executable available to a disposable remote Harness copy for a live post-fix cancellation check.",
  "platform": "macos",
  "provider": "opencode",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Read live worker inventory and current browser-channel health",
      "observedAt": 1797474000000,
      "result": "Both remote workers and extension channels were ready; both workers reported OpenCode major version 1. The owned dev-app runner accepts the unversioned tool name and has no per-copy option to select a temporary OpenCode binary."
    },
    {
      "operation": "Try a temporary pinned OpenCode 2 CLI with an empty profile on 17 December",
      "observedAt": 1797474120000,
      "result": "The public registry supplied the 2.3.0 package. Its isolated CLI completed a single harmless reply using the free model with no saved credentials. The temporary profile and install were removed."
    },
    {
      "operation": "Review the historical live reproduction and rerun cancellation using the actual adapter and coordinator with a test provider",
      "observedAt": 1797474050000,
      "result": "The historical OpenCode 2 evidence shows the provider returns cancelled. The 17 December fast-response fixture sent that result in reply to the client cancel; the reviewed code still called the fallback once. This is a source fix needed before the live check can pass."
    }
  ],
  "alternative": "The temporary plain CLI confirms a model can reply but does not exercise the rebuilt app. Preserve the production CLI and accounts. The existing adapter fixture covers the protocol but the final observation requires the owned app copy.",
  "expectedResult": "The owned rebuilt app reports selecting OpenCode 2, keeps the same provider session after cancellation, finishes the pending row and sends no continuity package.",
  "implementation": "Provision a pinned provider executable only inside the owned remote test copy and let the runner select it for that copy alone. Report the selected major and remove the temporary install at cleanup. Use the existing free route if still available."
}
</capability_evidence>

## Refined design (round 1)

Reproduction (17 Dec 2026, this Mac, `/tmp/aio-lt-a5748-probe`, since removed): `opencode-fixture.js install` gave 2.5.1; `opencode acp` with the loopback model: two chat turns answered, then `/compact` sent a request whose last user message starts "You MUST summarize the conversation above" (tools present) and wants a markdown template. "OK." gave `opencode/compaction` `started` then `failed`. Call path: `acp-native-compaction.ts` sends `/compact`; the adapter's `cancelCurrentPrompt` finishes pending rows (`OpenCodeAcpUpdates.cancelPending`).

Smallest bounded change, all inside the owned fixture (no app, permission or production change):
- `scripts/remote-checks/opencode-fixture.js`: the scripted model recognises that compaction prompt and replies with a summary in OpenCode's own template, so a compaction completes and Show summary has text. New `start --hold-compaction-ms <1000..900000>` (also passed to `serve`) holds the FIRST compaction request (headers, then silence) so a cancel can be sent; later compactions reply at once (recovery). `status` adds compaction counts only (requests, held, closed by client, ended by server, how long); content is never kept.
- `opencode-fixture.spec.ts`: argument bounds; summary reply carries every template heading; hold applies to a compaction only, once, closes on client cancel, ends by server timer; ordinary and `LT:silent` behaviour unchanged; status shows no content.
- `docs/plans/livetest-capability-repair-runbook.md` row 51 and the campaign runbook: the compaction option and the cancellation recipe.
- Acceptance: specs pass; `npm run checks`; real-binary run on this Mac shows a completed compaction with summary text, and a held compaction ended by `session/cancel` with `cancelled` and the same session id afterwards; checker repeats it on the test Mac through `dev-app.js shell`.

## Implementation and acceptance

- [ ] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [ ] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [ ] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [ ] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "On OpenCode 2, inspect the effective unattended native configuration without exposing credentials: stable Harness",
  "expectedResult": "The owned rebuilt app reports selecting OpenCode 2, keeps the same provider session after cancellation, finishes the pending row and sends no continuity package."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-a5748b4d-bdd4-4acc-b655-ae3d8088a934_plan_history_90643759676ef4afee238f8cc3c9ee2b8746bb533a38cdd873b4c99b30a9cce5_completed.md`.
