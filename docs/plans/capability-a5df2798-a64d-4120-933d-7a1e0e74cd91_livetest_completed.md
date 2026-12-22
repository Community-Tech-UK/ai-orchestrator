# Live test: close a tab inside Chrome and stop the extension's service worker

> **Found a defect while running these checks?** Record it in `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (run `node scripts/next-lt-id.mjs --reserve` first). Per-check evidence stays in this file. Read `docs/plans/livetest-campaign-runbook.md` first.

Plan: [capability-a5df2798-a64d-4120-933d-7a1e0e74cd91_plan.md](capability-a5df2798-a64d-4120-933d-7a1e0e74cd91_plan.md)

**Prerequisites:** the branch is built into a live-test copy started with `dev-app.js start --mac` (the test Mac; a test browser never runs on Windows). The copy's remote nodes are on, and a disposable worker with a test browser is joined to it (the campaign runbook's test-owned relay recipe; `list_remote_nodes` shows the worker's `extensionRelay.testBrowser.state` as `running`). Two loopback fixture pages are served on that Mac (any static server on `127.0.0.1`), each opened as a tab by `browser.find_or_open`. The test browser is Chrome for Testing, never stable Chrome. Never use the real Browser Gateway profile or the local Mac's browser.

## A tab closed inside Chrome leaves list_targets, including the last web tab

**Steps:** From the copy's page over CDP, with fixture tab A and fixture tab B open on the test worker: call `electronAPI.liveTestBrowserChromeControl({action: 'close-tab', profileId, targetId})` for A. Do not call `browser.close_tab`. Read `browser.list_targets` (no refresh) straight away, then with `refresh: true` again after 35 seconds. Then call `browser.find_or_open` on A's address. Repeat for B (the last web tab; the browser's opening about:blank page keeps it running), without the `find_or_open`.

**Expected result:** The call returns `{success: true, data: {action: 'close-tab', closed: true}}`. Straight after, A's row is still in its open state (not `closed`: the gateway did not mark it, which is what separates this from `browser.close_tab`). After the next inventory A's row shows `status: closed`. The gateway keeps a tab Chrome closed as a `closed` row on purpose (`markClosed`; `browser.close_matching` with `status: 'closed'` sweeps such rows), so "gone" means "no longer an open tab", not "no row". `find_or_open` on A's address opens a new tab and does not match the `closed` row. B shows `status: closed` after the next inventory (the empty-inventory case). Also: a call for a tab on a non-loopback address, or with an unknown `targetId`, returns `CHROME_CONTROL_REFUSED` and closes nothing.

**Why deferred:** needs a rebuilt live-test copy, a disposable worker with a running test browser, and the extension's 30 second inventory.

> Passed (2026-12-22)

## Written-value state survives a real service worker stop

**Steps:** With a fixture tab filled so its origin is protected (any fixture sign-in form filled with a stand-in value through the normal fill route, never a real login), call `electronAPI.liveTestBrowserChromeControl({action: 'stop-service-worker', nodeId})`. Then wait up to 35 seconds, read `browser.health` for fresh extension contact, and read the protected site with `browser.snapshot` (masked read) and, after its release time, `list_targets`.

**Expected result:** The call returns `{success: true, data: {action: 'stop-service-worker', stopped: true, runningStatus: 'stopped'}}`. The extension reconnects by itself within about 35 seconds (the alarm). The site is still protected or releases as it would have, and no `recover_secret_observation` request is raised. A second call made while the worker is already stopped returns `CHROME_CONTROL_REFUSED` with `worker_refused:test_browser_service_worker_not_running`.

**Why deferred:** needs a real browser and extension on a computer with a test browser, which unit tests fake.

> Passed (2026-12-22)

## Refusals against a node with no test-owned browser

**Steps:** Call `stop-service-worker` with the `nodeId` of a browser computer that has no test browser (for example `windows-pc`), and `close-tab` for any tab on it.

**Expected result:** `CHROME_CONTROL_REFUSED` with `browser_not_test_owned`; nothing is sent to that computer (its app log shows no `browser.testBrowser.control`).

**Why deferred:** needs a connected browser computer.

> Passed (2026-12-22)

## Capability probe (for the independent checker)

On the test Mac: confirm `list_remote_nodes` reports the copy's worker with `testBrowser.state` `running`, run checks 1 to 3, and report the durable launch receipt and the observed results through `plan_queue_report_capability_probe`. If `ServiceWorker.stopWorker` returns but the worker never reports `stopped`, or the extension never reconnects, report the exact worker refusal code and stop: that means the DevTools route needs another approach, not that the plan passed.

## Evidence run — 2026-12-22 (Plan Queue worker, checks 1 to 3)

Copy: `dev-app.js start --mac --remote-only` on `ct-test-mac`, port 9739, tree `cbc5104d7770acbe4da3d25fc5245fb06c5f5098`
(base `75e219b7b`, no source change). Worker: `disposable-worker.js ... --test-browser` over verified TLS, extension 0.2.70,
Chrome for Testing 159.0.8154.59, `testBrowser.state` `running`. Gateway calls went through `gateway-balance.js call` as a
Claude session of the copy (the same `browser.*` methods an agent gets); control calls went over CDP from the copy's page.
Fixtures were static pages on test-Mac loopback ports 8765 and 8766. Times are UTC. The probe section below the checks is
the independent checker's own step; no probe report was filed by this worker.

### Check 1: passed

- `browser.find_or_open` matches an open tab on the same website, so B was opened on `http://localhost:8765/b.html` and A on
  `http://127.0.0.1:8765/a.html`. Both are loopback.
- Refusals first. Unknown `targetId`: `chrome_control_refused:target_not_found`. A third fixture page that moved itself to
  `https://example.com/`: `chrome_control_refused:tab_not_loopback_fixture`. All three tabs were still open 35 s later
  (09:48). The third was then removed with `browser.close_tab`.
- A: `close-tab` returned `{success: true, data: {action: 'close-tab', closed: true}}` (09:49:16.053). A's row read
  `selected` 7 ms later and still in a gateway `list_targets` without refresh about 10 s later; `list_targets` with refresh
  at 09:50:01 showed `closed`.
- `find_or_open` on A's address opened a new tab (Chrome tab 570941113); the old row (570941108) stayed `closed`.
- That new tab was closed the same way, then B as the last web tab (09:51:29): `selected` 8 ms later, `closed` in a
  `list_targets` without refresh a few seconds later, and still `closed` after a refresh at 09:52:15. The worker stayed `connected`, its test browser `running`.

### Check 2: passed

First worker, sign-in fixture on `http://127.0.0.1:8766`:

- `stand-in-fill` on `#pass` returned `filled: true`. The row became `secret_tainted`, title "Secret-filled tab", address cut
  to the origin.
- `stop-service-worker` returned `{stopped: true, runningStatus: 'stopped'}` (09:54:44). A second call 11 ms later:
  `chrome_control_refused:worker_refused:test_browser_service_worker_not_running`. Health's restart count went 0 to 1.
- 09:55:50: `browser.snapshot` was a live read of the page ("Captured fresh snapshot"), and the row was still protected.
- After the page was reloaded (value gone), the row returned to `readable` with its full address (09:57).

Second worker with a new browser profile, sign-in page changed to copy the password box into page text, on
`http://localhost:8766`:

- After the fill, `browser.snapshot` returned `Mirrored: [saved secret]` (10:06:56).
- Stop at 10:09:27.739, second call refused as above. Extension contact returned 29.5 s after the stop; restart count 0 to 1.
  An earlier stop on this page saw contact after 3.2 s (the 30 s alarm was nearly due).
- The read after the restart was still `Mirrored: [saved secret]` (10:10:42). A restarted worker that had lost the written
  value would have refused the read.
- Reload: released, `Mirrored: (empty)`, row `readable` (10:11:13).
- No approval requests (`browserListApprovalRequests` empty) and no `recover_secret_observation` entry among the copy's
  audit entries (76 read).

Found while doing this, separate from the restart: once a site has been released, the next fill there makes a read of a page
showing the value come back withheld instead of masked. Filed as LT-1462 in the remediation register.

### Check 3: passed

`windows-pc` is paired with the production app and was not used. A second disposable worker stood in for "a browser computer
with no test browser": browser automation and extension relay on, no `testBrowserPath`, with a hand-started headless Chrome
for Testing (its own profile) connected to its relay and one fixture tab open through `find_or_open`. `remoteNodeList()`
showed it `connected` with no `testBrowser`.

- `stop-service-worker` with its `nodeId`: `chrome_control_refused:browser_not_test_owned`.
- `close-tab` on its fixture tab: `chrome_control_refused:browser_not_test_owned`. The tab was still open 35 s later.
- The worker does not log incoming commands, so it ran from a copy of the built bundle with one added line printing each
  command name. It printed `node.ping` (8) and `node.streamResume` (1), and no `browser.testBrowser.control`.

### Clean-up

Both workers, both browsers, the fixture servers, the certificates and the test copy were stopped and removed.
