# Capability repair 840e42de-a5da-48d5-b098-9f6ba6f8e8e2

## Status

On main: yes (this landing commit)
Implemented in the worktree, awaiting independent review and the checker's runtime probe (item 5 stays open). Done: `liveTestCodexStandIn({action:'start', refuseFirstSend:true})` makes a disposable stand-in Codex session refuse its first typed send once, before admission or dispatch, with a known refusal; the renderer's replay of the same bubble is then accepted natively. Round 2 fix (verifier finding 1): a Codex bubble now turns `accepted` when Codex acknowledges `turn/start` (new `dispatch.inputAccepted` hook, wired in `codex-app-server-turn-adapter.ts` to the send's receipt), not after the whole turn finishes; the receipt is idempotent and a later turn failure no longer marks it failed. Gates green: `npm run checks` (7/7), 5895 tests across instance, session-admission and Codex adapter folders. Round 2 not re-probed on a live copy. Next: checker probe per the steps below (accepted should now appear before the reply), then the coordinator reruns the originating check. Evidence: `capability-840e42de-..._history.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "owned-provider-refusal-then-acceptance",
  "check": "On a disposable session, send a harmless request. Its delivery line follows the native receipt, not merely completion",
  "requiredAction": "Create a disposable provider session that rejects its first send before acceptance and accepts its retry, so the live transcript can show the original bubble updating on the native receipt.",
  "platform": "any",
  "provider": "codex",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Discover owned sessions and provider fault controls",
      "observedAt": 1797473820000,
      "result": "The owned-child tools can create, message, read and remove sessions; none exposes an input refusal followed by acceptance. The queue test controls script verdicts and test workloads, outside the chat delivery path."
    },
    {
      "operation": "Check worker and extension readiness",
      "observedAt": 1797474000000,
      "result": "The test Mac and Windows PC were connected; both extension channels reported ready. The 17 December disposable test Mac copy reached a real signed-in Codex session."
    },
    {
      "operation": "Read redacted 17 December live delivery attempts and automated acceptance tests",
      "observedAt": 1797473880000,
      "result": "The four recorded attempts used compaction, interruption and concurrent sends; the app held and delivered every request without a refusal. The main and renderer specs exercise the retry but do not observe it in the running app."
    }
  ],
  "alternative": "Use an expendable owned session only. A crash or uncertain delivery cannot be replayed for this check. Existing standalone specs cover the transition but cannot substitute for the actual transcript and receipt ordering.",
  "expectedResult": "In a running owned copy the first send is known refused before acceptance. A subsequent retry of that exact send emits a native acceptance receipt and updates the one original bubble. A second identical user send still has its own bubble.",
  "implementation": "Add a bounded, opt-in fixture only for a verified owned live-test copy. Give one disposable provider session a one-shot refusal before acceptance and a subsequent receipt on retry through the ordinary delivery path. Record sanitized message identity and ordering, and remove the fixture with the session."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined implementation (as built)

Reproduction: the owned-child tools and the existing Codex stand-in (`dropStreams`) only fail after Codex has accepted a turn; the refusal Harness replays comes from the adapter's front door (`CodexAppServerRuntimeError: ... is not ready`, `isKnownSendRefusal`), which a Responses-API stand-in cannot reach. Smallest bounded interface: one optional boolean on the existing control.

- `packages/contracts/src/schemas/instance.schemas.ts`: `refuseFirstSend?: boolean` on `start` (strict schema, so other fields stay refused).
- `src/main/cli/adapters/live-test-codex-stand-in.ts`: per-folder claim now holds `refusalArmed`, `sendAttempts`, `refused` (counts only); `noteLiveTestCodexStandInSend(folder, internalSource)` throws `Live-test stand-in refusal: Codex app-server runtime is not ready` once, only for a claimed folder inside a live-test copy and never for Harness-authored (`internalSource`) input; `liveTestCodexStandInSendStatus`.
- `src/main/cli/adapters/codex-cli-adapter.ts`: `sendInput` calls the hook first, before anything is admitted or dispatched.
- `src/main/ipc/handlers/live-test-codex-stand-in-handlers.ts`: passes the flag, merges the counts into `status`. Cleanup is the existing `remove` (folder released, so nothing is left to refuse); the 2-session cap and ownership checks are unchanged.
- Preload type and runbook row updated.

Acceptance: first send gives bubble `sending` then `not-accepted`; the renderer's retry of that bubble id gives `accepted` on the same bubble; `status` shows `refused 1, sendAttempts 2, requests 1, completed 1`; a second identical send is not refused and gets its own bubble id; refusal never fires outside a live-test copy, for an unclaimed folder, after `remove`, or for internal input.

Checker probe: start a copy with `dev-app.js start --port <p> --data /tmp/aio-lt-<name> --needs codex`; over CDP clear first-run setup, `liveTestCodexStandIn({action:'start', dropStreams:0, refuseFirstSend:true})`; select the session, send "Please say hello in one short sentence." through the composer twice; read `listInstances()` user bubbles (`metadata.deliveryState`) and `status`; `remove`; `dev-app.js stop`.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "On a disposable session, send a harmless request. Its delivery line follows the native receipt, not merely completion",
  "expectedResult": "In a running owned copy the first send is known refused before acceptance. A subsequent retry of that exact send emits a native acceptance receipt and updates the one original bubble. A second identical user send still has its own bubble."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-840e42de-a5da-48d5-b098-9f6ba6f8e8e2_plan_history_7a2485db41471f80867b7293622f6598d1ad89d12a1d71cd36cbd651765f5271_completed.md`.
