# Capability repair 501d3403: deferred live checks

Status: all four checks passed on 18 December 2026 (evidence run below); no defect reproduced. Plan: [capability-501d3403-53b4-4e28-979a-45272c20ec11_plan.md](capability-501d3403-53b4-4e28-979a-45272c20ec11_plan.md).
Prerequisites: a copy built from the reviewed checkpoint (`dev-app.js start`, which sends the checked tree; use `--checked-tree`),
on the test Mac (the shared-tab control is refused on Windows and on a default worker home), a Chrome for Testing or Chromium
build (never stable Chrome), and `npm run build:worker-agent` in that copy. Recipe: the campaign runbook section "A shared
sign-in tab on that browser". Never run any of this on the real `windows-pc` or the real test-Mac worker.
Remediation flow: [campaign runbook](livetest-campaign-runbook.md), [standing register](livetest-remediation-register.md). A reproduced
defect goes into the register as a new `LT-NNN` item (reserve the number with `node scripts/next-lt-id.mjs --reserve`).

1. **Shared sign-in tab on a disposable worker's test browser.** Steps: in the copy enable remote nodes on a free port (not
   4878) before launch, pair a disposable worker from a non-default home whose own config has
   `extensionRelay: { enabled: true, legacyNameRegistration: false, testBrowserPath: <absolute Chrome for Testing path>,
   testBrowserSharedTab: true }`, start it, and read `remoteNodeList()` until `extensionRelay.testBrowser.sharedTab.state` is
   `shared`. List the Browser Gateway targets for that node. Expected: `sharedTab.state` goes `pending` then `shared`; one
   `existing-tab:` target on `http://127.0.0.1:<port>/` titled "Harness test sign-in" is listed for that node only; the
   real `windows-pc` shows no new tab. Why deferred: needs a rebuilt copy, a real Chrome for Testing build and a real
   extension; the unit tests use a scripted stand-in for the browser's end of the pipes, so nothing here proves real Chrome
   accepts `--remote-debugging-pipe` together with `--load-extension` in headless mode, or that a popup page's
   `chrome.runtime.sendMessage` reaches the extension's share handler.
   > Passed (2026-12-18)

2. **Saved-login request on that tab, retryable through a browser-computer outage.** Steps: set
   `browserAllowSharedTabCredentialFill` true in the copy; make a `createLiveTestQuestionSession()` session and, as it, send
   `orchestrator_tools.browser_credentials.request` (`purposes: ["register"]`) for the tab from check 1; confirm the approval card
   appears; `kill -STOP` the worker (after checking its command line names your config) until the node shows disconnected;
   click Approve. Expected: the request stays pending with `computer_offline`. `kill -CONT` the worker, wait for `connected`,
   Approve again: the request is approved. Why deferred: needs the rebuilt copy, the disposable worker and a person-visible
   approval click (driven over CDP on the copy). Open question to record: whether the shared tab survives the node
   disconnect (otherwise the first Approve may give `target_unavailable` instead of `computer_offline`; if so, that is a
   product finding, not a pass).
   > Passed (2026-12-18): the shared tab survives the node disconnect, so the first Approve gave `computer_offline`, not `target_unavailable`.

3. **Closed tab expires the request, notifies the owner and clears the panel.** Steps: file a second request as in check 2,
   close the shared tab (the gateway's close-tab tool on that target), click Approve. Expected: the request is `expired`, the
   owner session receives the expiry message, and the pending-approvals panel no longer lists it. Why deferred: same
   prerequisites as check 2.
   > Passed (2026-12-18)

4. **Cleanup.** Steps: stop the worker by its recorded pid after checking its command line, revoke its node with
   `remoteNodeRevokeNode`, stop the copy, delete the worker home, the Chrome for Testing folder and the copy's data folder.
   Expected: nothing of `<home>/test-browser` remains; the loopback page server is gone (its port refuses connections); no
   Chrome process names the test profile. Why deferred: runs after checks 1 to 3.
   > Passed (2026-12-18)

## Evidence run: 18 December 2026

Run by a Plan Queue livetest worker. Copy: `dev-app.js start --mac --remote-only --port 9628 --data /tmp/aio-lt-queue-b9ce5b47` on the test Mac (`ct-test-mac`), tree `2a073376fe2e`, built from the queue worktree (it contains `worker-test-browser-shared-tab.ts`). Nothing touched the installed Harness, the real test-Mac worker or any vault; no secret was read or printed. Chrome for Testing 159.0.8154.59 (fetched by the runner into the worker's own folder).

Setup: `disposable-worker.js prepare/start --test-browser` (verified TLS, port 4979, fresh home `/tmp/aio-lt-queue-b9ce5b47-worker`), `npm run build:worker-agent` in the copy. That script has no shared-tab option, so I stopped its worker (SIGTERM, command line checked; `test-browser` folder gone, no Chrome left), added `"testBrowserSharedTab": true` to that worker's own config file and started the same config again from the copy's build (no token: it reconnected with its stored credentials). `browserAllowSharedTabCredentialFill` set true in the copy over CDP. Owner session: a real Claude session of the copy (`lt-owner-session`, `c4khku6m5`, haiku, `browserToolsMode: eager`), because `createLiveTestQuestionSession` is synthetic with no tools socket. Requests were filed by speaking `orchestrator_tools.browser_credentials.request` over that session's own socket (read from its process environment; never printed), `purposes: ["register"]`.

| Check | Result | Evidence |
| --- | --- | --- |
| 1. Shared tab on the test browser | PASS | `remoteNodeList()` showed `extensionRelay.testBrowser.state: running` with `sharedTab.state` `pending` (00:20:58 local) then `shared` (00:21:07), extension in contact. `browserListTargets` returned exactly one target: `existing-tab:n.9fc3b229…`, `driver: extension`, title "Harness test sign-in", `http://127.0.0.1:58594/`, `nodeName: lt-disposable-tls-worker`. A read-only `browser.list_targets` on the real `windows-pc` (78 rows) held no "Harness test sign-in" tab and nothing on port 58594. |
| 2. Saved-login request through an outage | PASS | Request `b16b61ae` returned `requires_user` / `awaiting_approval`, status `pending`; the "Browser permission requested" banner showed it with Approve and Deny. Worker paused with `kill -STOP` (pid 22566, command line named our config) at 21:23:54 UTC: node `connected`, `degraded` (about 70 s), `disconnected` (about 90 s). Approve clicked at 21:25:36: request stayed `pending`, `operationError: computer_offline`, 0 grants; banner said "The browser computer for this tab is offline. Approve again once it has reconnected." `kill -CONT` at 21:25:44: `connected` within a second, `sharedTab` still `shared`. Approve again at 21:25:51: `status: approved`, 1 grant, banner emptied. Answer to the open question: the shared tab survives the disconnect, so the first Approve gives `computer_offline`. |
| 3. Closed tab expires the request | PASS | The first permission and authorization were revoked in the copy first (a repeat request would otherwise be allowed straight away); request `b16b61ae` then read `expired`. Second request `09c79460` returned `pending`. `browser.close_tab` as the owner session was first refused with `browser_close_last_tab_in_window_refused` (the gateway guards a window's last shared tab), then succeeded with `allowCloseLastInWindow: true` on this throwaway browser. Approve at 21:26:34: `status: expired`, `operationError: target_closed`, 0 grants; the banner showed "The sign-in tab has closed. The requesting session needs to open a fresh sign-in tab and request saved-login access again." 16 s later `browserListApprovalRequests({status:'pending'})` was empty and no banner remained. The owner session (idle) received a `system` message at `1797542790624`, 2 ms after `decidedAt 1797542790622`: "Browser Gateway approval request 09c79460-... expired or its permission was revoked. It no longer grants permission. Request access again with browser.request_credential_access ..."; it replied to it. |
| 4. Cleanup | PASS | Owner session terminated. Worker stopped with SIGTERM after the command-line check: pid gone, `<home>/test-browser` absent, Chrome processes naming the test profile 9 before and 0 after, page server on 58594 answered 200 before and refused (000) after. `disposable-worker.js stop`: `processGone`, `browserGone`, `nodeRevoked`, `homeGone`, `tlsGone` all true; the roster was empty. Temporary owner and tools folders deleted; `ps` shows no process naming the worker folder; the copy was stopped (port 9628 free, `dev-app.js status` lists no copy). The copy's data folder `/tmp/aio-lt-queue-b9ce5b47` could not be deleted by the runner once the copy was stopped; it was removed in the follow-up below. |

Differences from the written steps: the worker came from the TLS runner script with the shared-tab flag added by restarting it; the owner is a real Claude session; the close needed `allowCloseLastInWindow: true`; Approve was `button.click()` on the real banner over CDP (focus emulation on); the first permission had to be revoked before the second request. Defects: none reproduced, so nothing was added to the remediation register. No source file changed.

## Cleanup follow-up: 17 December 2026 (23:37 UTC, 18 December local)

A verifier found the copy's data folder still on the test Mac. Over the existing SSH route to `ct-test-mac` I checked that `/tmp/aio-lt-queue-b9ce5b47` was a regular directory (not a symlink) holding the copy's own `.aio-livetest-profile.json` marker, that no process named it and no file in it was open, then deleted it. Afterwards at 2026-12-17T23:37:08Z: the path is absent, no `/tmp/aio-lt-queue-b9ce5b47*` entry exists, no process names it, and port 9628 has no listener. Check 4's expected result (nothing of the copy's data left) now holds in full.

> Closure history: `capability-501d3403-53b4-4e28-979a-45272c20ec11_plan_livetest_history_d5300a4e2e2c6ee43519a8153ca6c22863e90b4262382c5b490f0471f9ce4641_completed.md`.
