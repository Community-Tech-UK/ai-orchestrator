# Capability repair d7f1f0ee-cfe1-43e2-94bb-98fc001d5861

## Status

On main: yes (this landing commit)
Built and checked in the worktree; open until the independent checker probes it. Done: owned `agy` stand-in (`scripts/remote-checks/antigravity-overflow-stand-in.js`), its resolver and adapter wiring, specs, runbook rows, and a hand run on the test Mac (overflow, one summary restart, one delivery, new session id, no retry notice; `overflowTimes: 2` stops after one recovery). Round 1 fixes: acceptance no longer expects a retry notice; the stand-in reads only a final `--print <prompt>` and a lone `--version` as switches, so prompts such as `--print` work. Next: checker probe on the reviewed checkpoint (steps in `capability-d7f1f0ee-..._livetest.md`), then the coordinator reruns the originating check. Decisions: stand-in not real agy, so protocol-level proof only; Cursor not covered. Evidence: `..._history.md` (read only if needed). A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "livetest-frontier-context-overflow",
  "check": "Overflow recovery: reproduce an overflow on Gemini or Antigravity (and Cursor if available) in the rebuilt app: one summary, one continued request (no silent drop), the provider session id changed.",
  "requiredAction": "Trigger a repeatable overflow in an owned Antigravity session and observe the summary restart and single delivery. Verify Cursor when a qualifying setup is available.",
  "platform": "macos",
  "provider": "antigravity",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Inspect the owned test Mac app's startup capability report and the repair runbook",
      "observedAt": 1797547449000,
      "result": "The app reports Antigravity and Cursor ready. Existing scripted controls cover Ollama overflow and OpenCode timeout. No owned Antigravity or Cursor overflow trigger is documented."
    },
    {
      "operation": "Run the supported loopback overflow route through the reviewed app",
      "observedAt": 1797547063245,
      "result": "Fake Ollama generated two actual overflow responses, both recovered with one retry. This exercises the local-model path and cannot prove the named frontier adapters or their new provider session identity."
    }
  ],
  "alternative": "The retired Gemini CLI is out of scope. A real Antigravity provider run that naturally hits its context window can qualify; a repeatable owned trigger lets the original application flow run without sending a full unbounded context solely to cause an error.",
  "expectedResult": "A provider-owned overflow marker leads to one usable summary, one retry delivered to a fresh provider session, and no duplicate or silently dropped request.",
  "implementation": "Investigate a safe, bounded provider-specific way to induce an actual context overflow in a disposable session. If only protocol replay is available, keep that proof separate from the real-provider check. Keep normal sessions and provider settings outside the fixture."
}
</capability_evidence>

## Refined proposal (written before code, 18 Dec 2026)

Reproduction (read from source, no owned route exists): `resolveLiveTest*` in `src/main/app/live-test-context.ts` covers only Claude, Bitwarden and OpenCode; the Antigravity adapter always spawns the computer's real `agy` (`antigravity-cli-adapter.ts` constructor, `command: 'agy'`). The only overflow route, `fake-ollama.js --overflow-on`, feeds the local-model adapter and never reaches `AntigravityCliAdapter`, `restartFreshInstance` for an `antigravity-*` session id, or agy's stream-json error shape. Real agy cannot be made to overflow on demand without sending ~1M tokens.

Smallest bounded control: an owned stand-in `agy`, the same pattern as the Claude stand-in.

- `scripts/remote-checks/antigravity-overflow-stand-in.js`, installed as `<owned profile>/live-test-overrides/agy`. Answers `--version`; for `--print` speaks agy's stream-json (`init` with a fresh `conversation_id` per process, an `agent_response` step, `result`). Settings file `antigravity-stand-in.json` beside it: `{"marker":"LT-OVERFLOW-1","overflowTimes":1}`. A prompt containing the marker gets agy-shaped overflow `result` (`status: ERROR`, Google's "input token count ... exceeds the maximum number of tokens" text) for its first `overflowTimes` (0 to 3) occurrences; later ones and every prompt without the marker get a short reply. A count file records how many overflows were given (survives the restart, which is a new process). Log `antigravity-stand-in.log` holds counts only: `call`, `pid`, `conversationId`, `outcome`, `promptChars`, `hasSummary`, `hasInterruptedRequest`, `markerCount`; never prompt text. A missing or invalid settings file or an unknown key ends the stand-in with exit 2 (no quiet default).
- `resolveLiveTestAntigravityStandIn()` in `live-test-context.ts` (shared `resolveStandIn`: owned live-test profile only, plain private executable file inside `live-test-overrides`, marker re-checked, unsafe = throw, never a fall back to the real `agy`).
- `AntigravityCliAdapter` constructor calls `setSpawnCommand` with it (as the Claude adapter does).
- Rejected or out of scope: any other provider, a normal app (resolver returns null and no stand-in file is read), a path outside the profile, a link, a file writable by others, a changed profile marker, a settings value outside range. Cleanup: `live-test-copy.js` already empties `live-test-overrides` on every start; `rm -rf` of the folder plus the check's session removal at the end.
- Cursor: no stand-in; a qualifying Cursor setup is not available, so the Cursor half of the check stays a separate item (Cursor has its own ACP adapter). Antigravity-only proof is what the check text allows.
- Tests: `antigravity-overflow-stand-in.spec.ts` (real script, real `AntigravityCliAdapter` against it: overflow error text classified by the overflow phrase list, one-shot count, reply afterwards, fresh conversation id per process, no prompt text in the log, bad settings refused); `live-test-context.spec.ts` (resolver cases); `antigravity-cli-adapter.live-test-stand-in.spec.ts` (constructor wiring).
- Runtime acceptance (independent checker, test Mac copy): install the stand-in and settings, send one ordinary message, then one containing the marker; expect one "Compacting" notice, one continuity package, no "Retrying the original request once" notice (the summary restart delivers the request itself, so there is exactly one delivery), `instance.sessionId` changed, stand-in log shows exactly one overflow then one reply with `hasSummary` and `hasInterruptedRequest` true and `markerCount` 1.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Overflow recovery: reproduce an overflow on Gemini or Antigravity (and Cursor if available) in the rebuilt app: one summary, one continued request (no silent drop), the provider session id changed.",
  "expectedResult": "A provider-owned overflow marker leads to one usable summary, one retry delivered to a fresh provider session, and no duplicate or silently dropped request."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-d7f1f0ee-cfe1-43e2-94bb-98fc001d5861_plan_history_2d345a9767e2c3c3152974bba92cd8e09fee0e54c0afaf60466a4f1446c56580_completed.md`.
