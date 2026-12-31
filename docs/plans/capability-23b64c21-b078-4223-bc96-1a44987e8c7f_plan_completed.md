# Capability repair 23b64c21-b078-4223-bc96-1a44987e8c7f

## Status

On main: yes (this landing commit). Closed on 31 December 2026.
Active: built and demonstrated, awaiting the independent verifier.

- Done (28 Dec 2026): `liveTestNativeUi` lists desktop notifications and taskbar overlay changes and clicks a
  notification. Gap reproduced and the control demonstrated on the Windows PC; targeted tests, static checks and both
  builds pass. Evidence: `capability-23b64c21-b078-4223-bc96-1a44987e8c7f_plan_history_8e522a526227378a47762e78380a3d1010273cc25df88bee21811c3633311154_completed.md`.
- 31 Dec: after main was merged, one test expected the old click target; updated. Full suite and checks pass.
- Next: verifier runs the capability probe (last item), then the originating check is rerun. The 28 Dec demonstration
  predates main's new click delivery (`NotificationOpenTarget`), so the probe should confirm a click opens the session.
- For that check: hide the window (minimise leaves it focused on the PC) and use a permission request for the overlay.
  The scripted permission alert names no tool; the "names the tool" step needs a real provider.
- Open, outside this job: an elicitation question raises an alert but is not counted in Needs you.

A repaired control never marks its originating check passed.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "windows-desktop-alert-observation",
  "check": "Calm-screen live checks 11 and 6 (Windows notification and taskbar overlay)",
  "requiredAction": "Provide a way to read a Windows test copy's taskbar overlay description and notifications, and to click a notification.",
  "platform": "windows",
  "provider": "harness",
  "classification": "capability",
  "attempts": [
    {
      "operation": "Looked for a read-back of the taskbar overlay and notifications in the app code and the dev copy tools",
      "observedAt": 1798432080000,
      "result": "The app sets the overlay and notification but nothing reads either back; the dev copy tools drive only the app page. Time recorded is the report time."
    }
  ],
  "alternative": "A person watches the Windows PC while the steps run.",
  "expectedResult": "An agent can record the overlay text and notification wording and confirm that clicking opens the right session.",
  "implementation": "Add a dev-app command for Windows copies that records overlay and notification calls made by the app and can trigger a recorded notification's click handler."
}
</capability_evidence>

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action.
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Refined design (28 December 2026, before code)

Call path: `NotificationService` → `electronDesktopNotificationPort.show` (`new Notification`, the only alert
constructor in the app) → Windows toast; `AttentionBadge.apply` → `BrowserWindow.setOverlayIcon`. Neither is
recorded. The click handler is `notification.on('click')`, which calls the open-target handler in `window-manager.ts`.

Choice: extend the existing live-test-only control `electronAPI.liveTestNativeUi` instead of adding a `dev-app.js`
command. It is already registered only in a verified live-test copy, already works on a `--windows` copy over CDP and
already owns menus, message boxes and the window (which a check needs to minimise before an alert can be raised).

Files:

- `src/main/app/live-test-desktop-alerts.ts` (new): wraps `Notification.prototype.show` and
  `BrowserWindow.prototype.setOverlayIcon` once; keeps the last 50 alerts and overlay changes in memory only.
- `src/main/ipc/handlers/live-test-native-ui-handlers.ts`: installs it; `list` adds `notifications` and
  `taskbarOverlay`; new action `notification-click` emits that alert's own `click` event.
- `packages/contracts/src/schemas/instance.schemas.ts`, `src/preload/domains/live-test-native-ui.preload.ts`: the action.
- `docs/plans/livetest-capability-repair-runbook.md`, `docs/plans/livetest-campaign-runbook.md`: how to use it.
- No change to `notification-service.ts` or `attention-badge.ts`.

Acceptance checks:

1. An ordinary app registers no handler and wraps nothing.
2. `list` returns each alert's title, body, silent flag, whether it can be clicked and whether the operating system
   took it (`shown`) or refused it (`failed` with the reason); and each overlay change with its description.
3. `notification-click` runs the app's own click handler. An unknown id (including one dropped by the 50 limit) and an
   alert with no click action are refused and run nothing; extra fields are rejected.
4. On a Windows copy: a permission request raises a recorded alert and overlay text with the window hidden, the click
   brings the window back and opens that session, and focus clears the overlay.
5. Nothing is written to disk; stopping the copy ends all of it.

Limits: it records what Harness asked Windows to show, and `shown` means Windows accepted the toast. It does not see
the taskbar or toast pixels, and the click is emitted in Electron rather than made on the toast.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Calm-screen live checks 11 and 6 (Windows notification and taskbar overlay)",
  "expectedResult": "An agent can record the overlay text and notification wording and confirm that clicking opens the right session."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
