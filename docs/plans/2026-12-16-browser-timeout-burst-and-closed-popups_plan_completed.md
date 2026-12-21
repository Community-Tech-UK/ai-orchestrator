# Plan: browser timeouts, closed tabs' pop-ups and uncertain closes are reported truthfully

## Status

On main: yes (this landing commit)
Implemented all three gateway fixes. Pending timeouts now get the full 15 seconds on every computer and profile. Removing a tab clears its pop-up for every session. A refused read after an unacknowledged close tells the caller to check the tab before retrying.

The new real-store tests failed before the fixes and passed afterwards. The focused browser tests, both type checks, lint, size and wording checks and both builds passed. The register contains both LT-1360 reproductions and the LT-1366 refusal. See [round evidence](2026-12-16-browser-timeout-burst-and-closed-popups_plan_history_fb0649c92d90ad69dd3c15c7121033a311e52a35daded555fde2a97d1f92bbad_completed.md).

Next is independent verification, including the full suite. The [browser pop-ups live check](2026-10-28-browser-page-popups_livetest.md) still owns the Windows checks requiring James. No new live checks were deferred.

## Fault 1: a burst of timeouts reports a working computer as not responding (LT-1360)

`givenUp` in `src/main/browser-gateway/browser-extension-delivery-health.ts` holds the ids of timed-out commands so that a late reply can clear them. It is one map of 64 for every computer. Once a burst pushes ids out, their late replies no longer count.

Reproduced with the real `BrowserExtensionCommandStore`: three commands to the Windows PC time out, 64 commands to the Mac time out and push those three out, then all three Windows replies arrive at 7 seconds. After 15 seconds the health still reads `commandsAnswered: false`, `consecutiveUnanswered: 3`, `commands_unanswered`. One profile alone can do it too: 67 misses trigger three counted misses at 670 ms, and the first three real replies at 7 seconds can't clear them.

Required: a reply that arrives within the promised grace period always counts for the computer and profile that sent it, however many other commands timed out meanwhile. Nothing is counted as missed before its grace period ends. Memory stays bounded by the grace period, not by a count that can drop live entries. A computer that really has stopped answering is still reported.

## Fault 2: remembered pop-ups outlive their tabs

`BrowserDialogHeldTabs` (`browser-dialog-held-tabs.ts`) remembers tabs held by a pop-up. When Chrome no longer lists a tab, `browser-extension-tab-store.ts` removes its attachment and `browser-gateway-service.ts` reconciles, but the remembered pop-up stays, because it only clears on a later command to that tab.

Required: removing a tab, for any reason, also forgets its remembered pop-up. A tab still open and still held stays remembered.

## Fault 3: an uncertain close is reported as "almost certainly did not run" (LT-1366)

`BrowserCloseTabOperations.closeTab` (`browser-close-tab-operations.ts`) follows an unacknowledged close with a read of the tab. It handles a confirmed pop-up, a missing tab and a transport timeout. Any other refused read, such as `browser_session_claims_unavailable` from the extension, falls back to the original `receipt_missing` advice, which says the close almost certainly did not run. The read was only refused, so nothing is known.

Required: when the follow-up read proves nothing, the reply says the close may or may not have happened and to check the tab before trying again. A read that does succeed on the tab still says the close did not run.

## Acceptance

- A failing test first for each fault, using the real stores; both reproductions of fault 1 recorded under LT-1360 in the register, and fault 3 under LT-1366.
- The project's checks and full test suite pass.

## Not in scope

The pop-ups checks that need James at the Windows PC; they stay in the live check.
