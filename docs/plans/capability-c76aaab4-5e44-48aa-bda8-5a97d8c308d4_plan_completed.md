# Capability repair c76aaab4-5e44-48aa-bda8-5a97d8c308d4

## Status

On main: yes (this landing commit)
Built; verification round 2 finding fixed and reproduced first; waiting for the checker's review and probe. The background service is ended only by signalling the process its record named when read, after proving it is the fixture's. Every action is bound to the very folder and lock file it locked (by inode), so a marked copy put in its place is never changed, deleted or unlocked. `acp-check` ends OpenCode when its timer sees the folder swapped, and now also asks once more after its last wait, with nothing awaited before the receipt, so a swap between two timer looks gets no receipt.

Verified: 109 specs pass on the Windows PC and the test Mac; the new between-looks spec resolves 0 (a passing receipt) on the previous script. Earlier round: real 2.0.18 in a test-Mac copy (install, `stop`, `remove` each ended a real service, `acp-check` ok twice). `npm run checks` passed. Fresh review of this round: PASS. The app still refuses 2.0.18 by design (minimum 2.0.30).

Next: checker runs `install --opencode-version 2.0.18`, `start`, `acp-check`, `remove` via `dev-app.js shell` (Mac or Linux copy, not `--windows`). Evidence: `_history.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "opencode-2-0-18-isolated-compaction",
  "check": "Compact now right after a switch (added 20 Oct, round-6 fix)",
  "requiredAction": "Use an owned Harness test copy with OpenCode 2.0.18 and two loopback models; switch models, compact, and observe the actual ACP reply and delivery of the queued notice.",
  "platform": "macos",
  "provider": "opencode",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Check official package metadata and exact version",
      "observedAt": 1797651600000,
      "result": "The official @opencode/cli-darwin-arm64@2.0.18 package exists. Verified its registry checksum, extracted it inside the owned fixture, and read back opencode v2.0.18."
    },
    {
      "operation": "Try exact version in the rebuilt copy and a standalone model-list diagnostic",
      "observedAt": 1797651992000,
      "result": "The exact ACP client started, but did not offer the fixture model ltlocal/scripted. The first harmless turn errored before sending a request to the scripted server (requests 0). The standalone diagnostic exposed zero fixture models. Removed both test sessions and fixture and stopped the copy."
    }
  ],
  "alternative": "The 2.5.1 fixture demonstrates part of the behavior but does not meet the explicit 2.0.18 criterion. James's desktop app and background service were not used.",
  "expectedResult": "The exact client completes a native compaction after a switch with no ACP assistant-answer chunk, then delivers the queued runtime-change notice once in the next real turn.",
  "implementation": "Adapt the owned fixture to the configuration and private service controls supported by official OpenCode 2.0.18, using two local scripted models, with the same ownership and cleanup checks. Keep the existing 2.5.1 timeout fixture working."
}
</capability_evidence>

## Refined design (round 1)

Reproduction (19 Dec 2026, this Mac, `/tmp/aio-c76-probe`, then removed): official `@opencode/cli-darwin-arm64@2.0.18` (registry sha512 matched). `models` leaves a background service running (`service.json` under the XDG state folder); `acp` uses a private server. `models` listed `ltlocal/scripted` while the ACP `session/new` in the same folder offered only the built-in free models. Controlled runs from a stopped service: project config (`work/opencode.json`) failed 1 of 3 (and flaky when combined with a global one); global config (`<fixture>/home/config/opencode/opencode.json`) 3 of 3, including through the `/tmp` path form. 2.5.1 with a global config: 3 of 3. 2.5.1's `acp` leaves no service; 2.0.18's service outlives the client, so `remove` would delete its folder under a running daemon.

Smallest bounded change, all inside the owned fixture (no app, permission or production change; the app's 2.0.30 minimum stays):
- `scripts/remote-checks/opencode-fixture.js`: (1) pins for two versions, `install --opencode-version 2.0.18|2.5.1` (default stays 2.5.1), each with the registry's sha512 per platform; (2) `start` writes the provider config to the fixture's global config folder, with two models `ltlocal/scripted` and `ltlocal/scripted-b`, and nothing in `work/`; (3) `start`, `stop` and `remove` end the fixture's own background service first (record in `home/state/opencode/service.json`, signalled only when its command line and its running program are the fixture's); (4) an `acp-check` action drives the exact client over ACP: both models offered, a turn on each, `/compact`, one more turn that must carry the summary; (5) an empty model catalogue (`OPENCODE_MODELS_PATH`), so `acp` offers only the configured models.
- `opencode-fixture.spec.ts`: version option bounds and pins; global config content, two models, none in `work/`; linked folders refused; service ended by start, stop and remove; a record naming a foreign process is never signalled; `acp-check` passes and fails correctly; 2.5.1 behaviour unchanged.
- `docs/plans/livetest-capability-repair-runbook.md` row and campaign runbook: the version option, the `acp-check` proof and the 2.0.18 ACP recipe.
- Acceptance: specs pass; `npm run checks`; real-binary run through the fixture on this Mac: install 2.0.18, start, ACP offers both models, two turns on different models, `/compact` ends `end_turn` with no update, next turn answers, remove leaves no process and no folder; checker repeats it on the test Mac through `dev-app.js shell`.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Compact now right after a switch (added 20 Oct, round-6 fix)",
  "expectedResult": "The exact client completes a native compaction after a switch with no ACP assistant-answer chunk, then delivers the queued runtime-change notice once in the next real turn."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-c76aaab4-5e44-48aa-bda8-5a97d8c308d4_plan_history_2ee94d05809e199ab23161316057e40e0277baf99cc948c3c67325b1145e8a9d_completed.md`.
