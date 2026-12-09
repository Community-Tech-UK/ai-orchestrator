# Capability repair 9b2d7650-c76b-4838-902f-be08204757fa

## Status

On main: yes (this landing commit)
Built and self-probed (test Mac: set 2 gave dpr 2 to 4, innerWidth 800 to 400; reset restored both). `electronAPI.liveTestPageZoom({action, factor?})` exists in live-test copies only; checks and `npm run checks` pass. Next: independent review, then the checker's own runtime probe via plan_queue_report_capability_probe, then the coordinator reruns the originating check. A repaired control never marks that check passed. Evidence: capability-9b2d7650-c76b-4838-902f-be08204757fa_plan_history_7b8e6cfc8a1719700c0cff1df24192cb1c92096f87c93907b629dc1b7836bf26_completed.md. LT-1246 (keyboard/menu zoom) is separate and untouched.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "devapp-page-zoom-control",
  "check": "Layout: inspect the composer and queue tooltips at normal width, a narrow window, and 200% zoom",
  "requiredAction": "Set a live-test copy's real page zoom to 200% and back (Electron webContents zoom factor), then read devicePixelRatio and innerWidth back.",
  "platform": "any",
  "provider": "harness",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Windows desktop copy: real Ctrl+= and Ctrl+Shift+= key events (Settings → Keyboard lists Zoom In Ctrl+=)",
      "observedAt": 1796665000000,
      "result": "devicePixelRatio 1, innerWidth 1400, visualViewport.scale 1 unchanged; no handler exists and Windows has no app menu (filed LT-1246)."
    },
    {
      "operation": "Test-Mac copy: Cmd+= and Cmd+Shift+= via CDP key events; capturing keydown listener",
      "observedAt": 1796665600000,
      "result": "Cmd+= arrives with defaultPrevented true (shortcut handler claims it); Cmd+Shift+= not cancelled but zoom stays 100% because CDP key events do not reach the native View menu."
    },
    {
      "operation": "CDP Browser.getWindowForTarget / zoom commands; osascript menu click via dev-app.js shell on the test Mac",
      "observedAt": 1796666200000,
      "result": "No CDP zoom command for an Electron window; osascript stalled two minutes on a macOS permission prompt over SSH and was stopped."
    },
    {
      "operation": "Search src/main, src/preload and scripts/remote-checks/dev-app.js for a zoom or main-process evaluate control; search docs/plans/capability-* for an existing repair",
      "observedAt": 1796674450965,
      "result": "No setZoomFactor/setZoomLevel/zoom-changed in app code; dev-app.js has no zoom option; no existing repair covers a copy's page zoom."
    }
  ],
  "alternative": "Emulation.setDeviceMetricsOverride at 701 CSS px with device scale 2 and a real 800 px window both pass, but the verifier ruled emulation is not the required real 200% zoom.",
  "expectedResult": "After the control sets 200%, the copy reads devicePixelRatio doubled and innerWidth halved; the tooltip layout check can then be run and reset to 100%.",
  "implementation": "Add a live-test-only control (refused outside AIO_LIVETEST copies) that sets and resets the main window's webContents zoom factor, exposed either as a preload method for live-test copies or as a dev-app.js 'zoom --port \u003cp> --factor \u003cn>' action; test the refusal outside live-test and the read-back. Alternatively fixing LT-1246 (wire the zoom shortcuts to webContents zoom on all platforms) gives a real user route that CDP key events can drive.",
  "repairRepository": "/Users/suas/work/orchestrat0r/ai-orchestrator"
}
</capability_evidence>

## Design (refined proposal)

Smallest bounded interface: one preload method, `electronAPI.liveTestPageZoom({action, factor?})`, driven over CDP like the other live-test controls (no dev-app.js change). Chosen over fixing LT-1246 because that is a user-facing change with its own ticket.

- Channel `LIVE_TEST_PAGE_ZOOM` (`instance:live-test-page-zoom`) in `packages/contracts/src/channels/instance.channels.ts`; schema `LiveTestPageZoomPayloadSchema` in `instance.schemas.ts`: strict, `action` = `get` | `set` | `reset`, `factor` (number 0.25 to 5, Chromium's own range) required for `set` and refused for the others.
- Handler `src/main/ipc/handlers/live-test-page-zoom-handlers.ts`, registered from `registerInstanceHandlers` (it already holds `windowManager`). Registers nothing unless `isHarnessLiveTest()`, so a normal app has no handler. Acts only on the main window's `webContents` (`windowManager.getMainWindow()`); no window or a destroyed one gives a plain refusal. Returns `{zoomFactor, zoomLevel}` read back from `webContents`.
- Preload `src/preload/domains/live-test-page-zoom.preload.ts`, wired in `preload.ts`; `npm run generate:ipc` and `generate:architecture` refresh generated files.
- Tests: handler spec (not registered outside live-test, set/get/reset read-back, out-of-range and wrong-shape payloads refused, extra fields refused, no window, destroyed window, untrusted sender refused); schema cases.
- Runbook row added to `livetest-capability-repair-runbook.md` (and so the campaign runbook if it lists controls).
- Probe (independent checker, test Mac): start a copy, read dpr/innerWidth, `set` 2, read dpr doubled and innerWidth halved, `reset`, read the originals back.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Layout: inspect the composer and queue tooltips at normal width, a narrow window, and 200% zoom",
  "expectedResult": "After the control sets 200%, the copy reads devicePixelRatio doubled and innerWidth halved; the tooltip layout check can then be run and reset to 100%."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
