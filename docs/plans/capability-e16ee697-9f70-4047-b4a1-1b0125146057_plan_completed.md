# Capability repair e16ee697-9f70-4047-b4a1-1b0125146057

## Status

On main: yes (this landing commit)
Active, round 1 built and handed to the independent checker. Done: reproduced the gap (the stand-in `claude` ignored a `side_question` request); design in "Refined design"; stand-in now replays `synthetic`, `refusal-fallback` or `answer` replies (setting `sideQuestion`), with unit, integration and runbook row. Checks passed: `npm run checks`, the stand-in, Quick ask, live-test-context and remote-checks specs. Own run on a rebuilt test Mac copy showed both shapes in the real panel. Round 4: the settings-reload test now waits for reply a before rewriting the settings and ends input only after reply b, so a slow start cannot fail it (a 450 ms slow-start copy failed the old test and passes the new). Round 3: the stand-in path check now requires the file to sit inside the `live-test-overrides` folder itself (a folder link to a sibling in the profile is refused; test added). Round 2: checker found the stop leaves the stand-in in the kept profile; the runbook row now has an explicit cleanup step and this plan says so. Next: independent review and the checker's own runtime probe (last box), then the coordinator reruns the original check. A repaired control never marks that check passed. Evidence: `capability-e16ee697-..._history.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "claude-quick-ask-fallback-fixture",
  "check": "Quick ask fallbacks (added 20 Oct)",
  "requiredAction": "Exercise both synthetic empty replies and refusal-fallback replies through Quick ask in an owned running app.",
  "platform": "macos",
  "provider": "claude",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Inspect the retained 17 Dec live-check attempt, the repair runbook, and the Quick ask provider-response specs",
      "observedAt": 1797464478062,
      "result": "No live response of either shape was recorded. quick-ask-service.spec.ts can inject both replies in unit tests; the runbook does not describe a test-owned live Quick ask response fixture."
    }
  ],
  "alternative": "Retain unit proof of handling both reply fields. Ordinary Claude chat prompts offer no reliable control over those Quick ask fields.",
  "expectedResult": "The running panel shows No answer came back for a synthetic response, and names both models for a refusal fallback.",
  "implementation": "Provide a bounded, test-owned way to replay the two provider responses through the running app's Quick ask request and renderer. Preserve real-provider evidence as a separate observation if the live check requires it."
}
</capability_evidence>

## Refined design (round 1)

Chosen route: no production code change. A live-test copy already runs a stand-in `claude` placed at `<profile>/live-test-overrides/claude` (guarded by `resolveLiveTestClaudeStandIn`: owned profile, plain file, not group/world writable; a normal app never uses it). Quick ask reaches the provider only through `adapter.requestControl('side_question')`, so the stand-in is the narrowest place to replay the two reply shapes: the real adapter, control channel, `askQuick`, IPC handler and panel all run unchanged. Rejected: an in-app handler that substitutes the reply (a second path to keep honest, and it would skip the adapter and control channel).

Files:
- `scripts/remote-checks/claude-limit-stand-in.js`: answer a `control_request` whose `request.subtype` is `side_question`, only when the sibling `claude-stand-in.json` sets `sideQuestion`. Values: `synthetic` (`{response: "(No answer available ...)", synthetic: true}`), `refusal-fallback` (`{response, synthetic: false, refusal_fallback: {original_model, fallback_model, content}}`, fixed placeholder model names), `answer` (plain reply). The file is re-read per request so one resident session can show both shapes in turn. Any other value or unreadable file exits non-zero (no quiet default). Other control subtypes and every existing mode are unchanged. The reply text is fixed in the script, the caller cannot choose it.
- `scripts/remote-checks/claude-limit-stand-in.spec.ts`: wire replies, per-request re-read, unknown value fails, no setting means no reply, other subtypes ignored.
- `src/main/instance/quick-ask-stand-in.integration.spec.ts` (new): the real stand-in process, real `InputFormatter`, real `ClaudeControlChannel` and real `askQuick`: synthetic gives `no-answer` "No answer came back from this session.", refusal fallback gives an answer plus the notice naming both models, plain answer has no notice.
- `docs/plans/livetest-capability-repair-runbook.md`: one table row (install, settings, steps, what it does not prove).

Acceptance checks: new specs pass; `npm run checks` passes; on a rebuilt copy on the test Mac or PC the Quick ask panel shows "No answer came back from this session." for `synthetic` and "This answer came from <fallback> because <original> declined the question." for `refusal-fallback`; a copy with no `sideQuestion` setting behaves as before; stand-in outside `live-test-overrides` of an owned profile is never used (existing guard, `live-test-context.spec.ts`). Cleanup: `dev-app.js stop` deliberately keeps the copy's profile on that computer (campaign runbook), so the stand-in and `claude-stand-in.json` stay there after a stop. The runbook row therefore has an explicit step, run before `stop`: `dev-app.js shell --port <p> 'rm -rf "$AIO_DEV_USER_DATA_PATH/live-test-overrides"'`, then check the folder is gone. Backstop: the overrides folder is emptied on every start of that profile (`live-test-copy.js`). The fixture holds no secret. Cancellation and recovery: a reply is never queued, so nothing stale survives a restart, a session end or a settings change. Real-provider Quick ask evidence stays a separate observation.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Quick ask fallbacks (added 20 Oct)",
  "expectedResult": "The running panel shows No answer came back for a synthetic response, and names both models for a refusal fallback."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-e16ee697-9f70-4047-b4a1-1b0125146057_plan_history_349184303a030869b36bec99de820aa457a5d93fd0acfeb5a90a66042a32d0e5_completed.md`.
