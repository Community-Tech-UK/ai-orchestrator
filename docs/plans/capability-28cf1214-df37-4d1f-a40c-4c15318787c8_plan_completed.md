# Capability repair 28cf1214-df37-4d1f-a40c-4c15318787c8

## Status

On main: yes (this landing commit). Closed on 26 December 2026.
Built. Round 10 (26 Dec) fixes the verifier's round-2 finding: the fixture's internal serve step now refuses a run number or token that is not exactly the form the script itself makes, before naming any file, and leaves without writing anything when its run is not the current one, so no argument can place a file outside the fixture folder. New test watches every file the serve step opens or renames for seven bad argument pairs (it failed on the old code). Round 9's stale-claim fix stands. Frame-fixture and live-test-copy specs (51) pass on the PC; typecheck, typecheck:spec, lint and ts-max-loc pass. Earlier rounds stand: `stand-in-fill` writes to the frame's origin with loopback guards, the two-origin fixture has a password box in each origin, no link in the data folder's path is followed. Next: independent verification (full `npm run test:quiet`), then the checker runs [the livetest probe](capability-28cf1214-df37-4d1f-a40c-4c15318787c8_plan_livetest.md) on the test Mac and reports it; the coordinator then reruns the originating check. A repaired control never marks that check passed. Round evidence: `_history.md` beside this plan.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "test-browser-frame-stand-in-fill",
  "check": "A test sign-in whose password box is in a frame from another site: fill, then recover. Expected: the card lists every protected site in the tab; after approval the tab is readable.",
  "requiredAction": "Securely fill the fixed test placeholder inside a controlled loopback frame on a different origin from the test page.",
  "platform": "macos",
  "provider": "browser-gateway",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Open a loopback page with a password form served on a second port and run the supported stand-in fill",
      "observedAt": 1797650895000,
      "result": "Snapshot showed the frame form. Fill was refused with credential_selector_outside_authorized_origin. The test control binds the write to the outer page."
    },
    {
      "operation": "Compare a top-level test challenge form on another loopback port",
      "observedAt": 1797650950000,
      "result": "Stand-in fill succeeded there. The challenge page rendered, but the frame case still lacked a protected write."
    }
  ],
  "alternative": "A two-site sample rendered both names but did not exercise secure writing or recovery. No real login was used in the fixture.",
  "expectedResult": "The controlled frame receives only a fixed placeholder through the secure fill path. The review lists the protected sites and waits for approval.",
  "implementation": "Add a test-only frame fixture with two owned loopback origins. Verify the receiving frame and top page with the existing origin checks before the fixed stand-in write. Refuse unrelated or changed origins and normal browsers. Test refusal and cleanup. Leave approval to the user.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives. (Call path traced in source: `fillStandInForLiveTest` used the top page's origin as both the authorised origin and the page origin, so the extension's origin-bound writer, which only injects into frames of the authorised origin, refused a frame on another origin with `credential_selector_outside_authorized_origin`. The recorded evidence above is the live reproduction.)
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. (See "Refined implementation" below.)
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project's required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined implementation

- `src/main/browser-gateway/browser-gateway-service.ts` `fillStandInForLiveTest`: read the top page origin, call `assertOrigin` on it, resolve the field's frame origin with the existing secret-free `probe_field_origin` (falling back to `read_control`, as real fills do), call `assertOrigin` on it when different, then write with `driverTypeForTarget(authorizedOrigin = frame origin, pageOrigin = top origin)`. Ambiguous or unusable probe answers refuse before anything is typed. The extension's own exact-origin checks stay the authority.
- `src/main/browser-gateway/browser-live-test-chrome-control.ts`: no logic change; its loopback `assertOrigin` now sees both origins, so a frame on a real site is refused (`tab_not_loopback_fixture:live_origin`); the node, test-browser and loopback-tab bounds are unchanged. No new IPC action or schema.
- `scripts/remote-checks/frame-fixture.js` (`start`, `status`, `stop`): outer page and sign-in form on two loopback ports, owned-profile only, 127.0.0.1 only, ends when stopped, superseded or its files go, or after one hour, signals no process.
- Acceptance: the credentials spec covers both origins checked, frame-bound write, refusal for a non-loopback frame, ambiguous/unusable probe, and the no-frame case; the control spec covers the second-origin refusal and acceptance; the fixture spec covers pages, ownership refusal, start/second-start/stop cleanup.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "A test sign-in whose password box is in a frame from another site: fill, then recover. Expected: the card lists every protected site in the tab; after approval the tab is readable.",
  "expectedResult": "The controlled frame receives only a fixed placeholder through the secure fill path. The review lists the protected sites and waits for approval."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.

> Closure history: `capability-28cf1214-df37-4d1f-a40c-4c15318787c8_plan_history_6dea6eb675fa12c593330411d4aac7fb88582efe2056e696e6e242046e0d0f4e_completed.md`.
