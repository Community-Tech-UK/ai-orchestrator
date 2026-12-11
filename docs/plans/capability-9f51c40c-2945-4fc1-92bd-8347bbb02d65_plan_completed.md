# Capability repair 9f51c40c-2945-4fc1-92bd-8347bbb02d65

## Status

On main: yes (this landing commit)
Implemented (rounds 1-13, 9-11 Dec 2026): MCP tool `probe_test_browser_unshared_tab` and worker RPC `browser.testBrowser.unsharedTabProbe` open a URL in a new, unshared tab of a disposable worker's test-owned browser over its private DevTools pipe and report page status, challenge scheme, Chrome's network error (`navigation.errorText`) and what the extension holds for the tab; the tab is always closed. Real Chrome, final code: 401 fixture gives status 401, Basic, `net::ERR_INVALID_AUTH_CREDENTIALS`, nothing shared or recorded, tab closed. Latest (round 14, 11 Dec, resume after a park): the checker's Codex session in the disposable copy sat in `waiting_for_permission` with no visible approval; no code change follows from that. The livetest doc now says to make the call from an auto-approved Claude session inside the copy. Branch is level with main; `npm run checks` 7 of 7 and the 7 branch spec files (172 tests) pass; generators leave no change. Remaining (deferred, [livetest](capability-9f51c40c-2945-4fc1-92bd-8347bbb02d65_plan_livetest.md)): 1. the checker's runtime probe on the test Mac (auto-approved session; confirm the fixture answers 401 with curl first); 2. an image of Chrome's own sign-in dialog, or James accepting the probe's evidence instead. Evidence: [history](capability-9f51c40c-2945-4fc1-92bd-8347bbb02d65_plan_history_1b5ed76736ee9c2eb65616131ccde81a67359d1f310db8b5c26aeeb1d94d114e_completed.md).

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "unshared-tab-native-dialog",
  "check": "Check 4: open the fixture URL in a NEW tab on windows-pc that is NOT shared with the Browser Gateway and confirm Chrome's own dialog appears and the extension never records or answers it",
  "requiredAction": "Open an unshared tab in the real Chrome on windows-pc and observe Chrome's native sign-in dialog plus the extension's per-tab state",
  "platform": "windows",
  "provider": "chrome",
  "classification": "capability",
  "attempts": [
    {
      "operation": "browser.find_or_open on windows-pc",
      "observedAt": 1796646959000,
      "result": "Opens or selects only shared tabs; every tab it returns is shared and controlled by the gateway."
    },
    {
      "operation": "exec_on_node / run_on_node routes",
      "observedAt": 1796647010000,
      "result": "exec_on_node states it never launches or drives the operator's shared Chrome; run_on_node browser work uses a separate worker-managed profile without the extension, which cannot test this extension's behaviour."
    },
    {
      "operation": "browser.screenshot on a tab behind the prompt",
      "observedAt": 1796646961000,
      "result": "Refused with browser_secret_inspection_unavailable; Chrome's native dialog is not capturable through the gateway."
    }
  ],
  "alternative": "Code reading shows unshared tabs are never recorded (isGatewayObservedTab in background.js), but that is not live evidence. A test-owned Chrome for Testing browser with the unpacked extension on a disposable worker could host an unshared tab, but its dialog would still need a capture route.",
  "expectedResult": "An unshared fixture tab on windows-pc shows Chrome's own username/password dialog (captured as an image or accessibility text), and a gateway tab inventory read shows no httpAuthChallenge for it.",
  "implementation": "Add a test-owned control that opens a URL in an unshared tab of the disposable test browser and exposes the extension's recorded-challenge state and a screenshot of the native dialog (for example through the test browser's debugging port and a window capture). Keep it limited to the test-owned browser profile; test that the tab is absent from the shared inventory and that no challenge is recorded."
}
</capability_evidence>

## Design (refined from the proposal)

New MCP tool `probe_test_browser_unshared_tab {node, url}` (coordinator) calling worker RPC `browser.testBrowser.unsharedTabProbe`.

- Worker (`src/worker-agent/worker-test-browser.ts` + new `worker-test-browser-probe.ts`): the probe drives the test-owned browser over the worker's private DevTools pipe (`--remote-debugging-pipe`, no port; the same connection the control action uses), opens a NEW tab with `Target.createTarget` (never shared: the test browser's extension has no gateway session), navigates it to the URL, records the main document's HTTP status and challenge scheme via Network events, then reads the extension's own state through its service worker with ONE fixed expression (no caller-supplied script): the tab's id, `isGatewayObservedTab`, whether it is in `sharedTabs` (the extension's own tab inventory) or `controlledTabLeases`, whether `httpAuthChallenges` holds it, and whether `pendingHttpAuthChallenge` would report it. It reports whether the tab's top frame is Chrome's blocked-on-prompt page (`errorOccurred` at the challenged origin). The tab is always closed afterwards.
- Refusals (stable codes): no running test-owned browser (also covers Windows and the default home), probe already running, URL not plain http(s) or carrying a user name/password, DevTools pipe missing or closed (`test_browser_devtools_unavailable`), extension service worker not found.
- Coordinator (`extension-test-install-service.ts` neighbour: `test-browser-probe-service.ts`): node must be connected and report `extensionRelay.testBrowser.state === 'running'`; exact name or id; one RPC with a 60 s timeout.
- Result carries no page text, cookies, headers beyond the scheme, or credentials.

Files: `src/main/remote-node/test-browser-probe-rpc.ts` (schemas), `worker-node-rpc.ts` (method), `worker-rpc-dispatcher.ts`, `worker-agent.ts`, `worker-test-browser.ts`, `worker-test-browser-probe.ts`, `test-browser-probe-service.ts`, `orchestrator-node-connection-tools.ts`, `orchestrator-tools-rpc-server.ts`, `orchestrator-tools-step.ts`, specs beside each, runbook section, `check-ts-max-loc.ts` ceilings if needed.

Acceptance: unit tests for URL refusal, not-running refusal, busy refusal, tab closed on every exit (success, extension missing, timeout), result shape from a fake CDP server, extension expression is fixed; `npm run checks`; runtime probe by the checker on the test Mac against a disposable worker with a test-owned browser and a local 401 fixture: result shows tab not shared, not controlled, `challengeRecorded:false`, and `ct-test-mac` real Chrome untouched.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Check 4: open the fixture URL in a NEW tab on windows-pc that is NOT shared with the Browser Gateway and confirm Chrome's own dialog appears and the extension never records or answers it",
  "expectedResult": "An unshared fixture tab on windows-pc shows Chrome's own username/password dialog (captured as an image or accessibility text), and a gateway tab inventory read shows no httpAuthChallenge for it."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
