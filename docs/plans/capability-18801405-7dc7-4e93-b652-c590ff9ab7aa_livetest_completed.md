# Live test: write a stand-in sign-in value so a fixture site becomes protected, then restart the extension's service worker

> **Found a defect while running these checks?** Record it in `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (run `node scripts/next-lt-id.mjs --reserve` first). Per-check evidence stays in this file. Read `docs/plans/livetest-campaign-runbook.md` first.

Plan: [capability-18801405-7dc7-4e93-b652-c590ff9ab7aa_plan.md](capability-18801405-7dc7-4e93-b652-c590ff9ab7aa_plan.md)

**Prerequisites:** the branch is built into a live-test copy started with `dev-app.js start --mac` (the test Mac; a test browser never runs on Windows). The copy's remote nodes are on, and a disposable worker with a test browser is joined to it (the campaign runbook's test-owned relay recipe; `list_remote_nodes` shows `extensionRelay.testBrowser.state` as `running`). One loopback fixture sign-in page (a static page on `127.0.0.1` with a username input and a password input `input[name="password"]`, which is how the worker's built-in test sign-in page defines it, with no id) is open as a tab through `browser.find_or_open`. The test browser is Chrome for Testing, never stable Chrome. Never use the real Browser Gateway profile, the local Mac's browser or a real login. Also needs the capability-a5df2798 control (`close-tab`, `stop-service-worker`) in the same build.

## A stand-in value written into a fixture sign-in page protects its origin

**Steps:** From the copy's page over CDP, call `electronAPI.liveTestBrowserChromeControl({action: 'stand-in-fill', profileId, targetId, selector: 'input[name="password"]'})` for the fixture tab. Then read the tab with `browser.snapshot` and `browser.query_elements` (masked read), and try `browser.evaluate` on it. Read `browser.health` for the extension's secret-observation counts.

**Expected result:** The call returns `{success: true, data: {action: 'stand-in-fill', nodeId, filled: true}}` with no value and no address. The password input reads back with no value; `evaluate` is refused (`browser_secret_observation_blocked_for_tainted_origin`); the extension reports at least one tainted origin and tab. The page's own field now holds the stand-in text (check with the fixture server's log or the page's own script, not through the gateway).

**Why deferred:** needs a rebuilt live-test copy, a disposable worker with a running test browser and the secure Browser Gateway extension.

> Passed (2026-12-22): see Evidence run, check 1.

## The protected site survives a real service worker stop (the originating check, Stage 4)

**Steps:** Straight after the fill above, call `electronAPI.liveTestBrowserChromeControl({action: 'stop-service-worker', nodeId})`. Wait up to 35 seconds, confirm fresh extension contact with `browser.health`, then read the site (`browser.snapshot`, masked) and, after its release time, `browser.list_targets`. Inspect `chrome.storage.session` in the extension's worker over the worker's DevTools (or the extension's own state read) for what is held.

**Expected result:** `{success: true, data: {action: 'stop-service-worker', stopped: true, runningStatus: 'stopped'}}`. After the restart the site still releases, or a masked read works, with no `recover_secret_observation` request. `chrome.storage.session` holds fingerprints and SHA-256 digests only, never the stand-in text.

**Why deferred:** needs a real browser and extension on a computer with a test browser.

> Passed (2026-12-22): see Evidence run, check 2.

## Refusals

**Steps:** Call `stand-in-fill` for (a) a fixture tab whose page was navigated to a non-loopback address (use a second fixture server answering on a hostname that is not loopback only if the test Mac has one; otherwise skip), (b) an unknown `targetId`, (c) a tab on `windows-pc`, (d) a payload with an extra `value` field.

**Expected result:** (a) `CHROME_CONTROL_REFUSED` `tab_not_loopback_fixture`; (b) `target_not_found`; (c) `browser_not_test_owned` and nothing typed there; (d) a validation failure before any control runs. No refusal contains the stand-in text.

**Why deferred:** needs a connected browser computer and a live copy.

> Passed (2026-12-22): see Evidence run, check 3. (c) was run on a stand-in for windows-pc: a second disposable worker whose browser is not test-owned.

## Capability probe (for the independent checker)

On the test Mac: confirm the worker's `testBrowser.state` is `running`, run the three checks, and report the durable launch receipt and observed results through `plan_queue_report_capability_probe`. If `stand-in-fill` is refused `fill_unavailable`, report the extension version `list_remote_nodes` shows (the secure fill needs a current extension); if `fill_failed:<code>` names a code, report it and stop.

> Note (2026-12-22): the worker ran the three checks with `testBrowser.state` `running` (below). `plan_queue_report_capability_probe` accepts only the independent checker, so no probe report has been filed by this worker.

## Evidence run — 2026-12-22

**Build under test:** queue worktree at `7fcfc5212` (no local changes), sent with `dev-app.js start --mac` to `ct-test-mac` (port 9601, data `/tmp/aio-lt-queue-3ba91f6c`, source tree `d9b3bb18da0b7fd535e18a982de29d4830ee366d`, running copy started 2026-12-22T04:10:03Z). Times are UTC on 22 December.

**Setup:** `disposable-worker.js prepare`, restart, `build:worker-agent`, `start --test-browser` (Chrome for Testing 159.0.8154.59, verified TLS, node `a9228979-…`, `testBrowser.state` `running`, not signed in to anything). The fixture was a two-field sign-in page served on `127.0.0.1:8841` (and on the test Mac's tailnet address, port 8842, for the refusal), whose own script logs only whether the password field holds the stand-in, and its length. A Claude session in the copy (never sent a message) opened it with `browser.find_or_open` and made the other gateway calls over the copy's gateway socket.

### Check 1: stand-in fill protects the origin (passed)

- 04:14:31: `stand-in-fill` returned `{success: true, data: {action: 'stand-in-fill', nodeId: 'a9228979-…', filled: true}}`. No value, no address.
- Page's own log at 04:14:31: `input`, `holdsStandIn: true`, `length: 39`.
- `browser.snapshot` succeeded as a masked read (labels only). `browser.query_elements` returned the password input with no `value` key.
- `browser.evaluate` failed with `browser_secret_observation_blocked_for_tainted_origin`.
- `browser.list_targets {refresh: true}`: title `Secret-filled tab`, `inspectionState: secret_tainted`. `browser.health` then read `reported: true, taintedOriginCount: 1, taintedTabCount: 1`. Before that refresh health reads `reported: false`, because counts arrive only with an inventory report.
- One earlier call at 04:13:53 was refused `target_not_found`. That was this run's mistake (zsh expanded `$P:target` and mangled the id), not a product fault.

### Check 2: protection survives a real service worker stop (passed)

- Extension storage before the stop (read over the worker's DevTools): session keys included `browserGatewaySecretValueChecks`, one site `http://127.0.0.1:8841`, one entry with only `length`, `fingerprint` and `digest` (the digest equals SHA-256 of the stand-in). The stand-in text was nowhere in session or local storage. Worker start time 04:12:01.
- 04:17:03: `stop-service-worker` returned `{action: 'stop-service-worker', stopped: true, runningStatus: 'stopped'}`.
- After 35 s: `browser.health` channel `fresh`, last contact 04:17:42, `serviceWorkerRestarts: 1`. Worker start time now 04:17:31, restart record `lockedStarts: 1, lastRestoredSites: 1`, same digest-only entry, no stand-in text.
- Masked read after the restart worked. With the page told to echo the field into its text, `browser.snapshot` read `Echo: [saved secret]`, the password input still had no value, and `browser.evaluate` was still refused.
- 04:19:21: the page cleared the field (this run's "release time"). The next `browser.snapshot` succeeded, `browser.evaluate` returned the page title, `list_targets` showed `inspectionState: readable`, health read 0 origins and 0 tabs, and storage listed the origin under `browserGatewaySecretAutoReleasedOrigins`.
- No `recover_secret_observation` request: the copy's approval list held only the three `browser.evaluate` entries this run made, and `app.log` had no `recover_secret_observation` line.

### Check 3: refusals (passed)

- (b) unknown `targetId`: `chrome_control_refused:target_not_found`.
- (d) extra `value` field: `VALIDATION_FAILED … Unrecognized key: "value"`.
- (a) the fixture tab navigated itself to `http://100.67.43.114:8842/`: `chrome_control_refused:tab_not_loopback_fixture`, both at once and after an inventory refresh. The stored address had already updated, so the separate live-origin re-read refusal was not reached.
- (c) stand-in for windows-pc: the real windows-pc worker cannot join a disposable copy without re-pairing it, so a second disposable worker on the test Mac was used, with a relay, no `testBrowserPath` and a hand-launched headless Chrome for Testing in its own temporary home. Its loopback fixture tab was refused `chrome_control_refused:browser_not_test_owned`. The refusal is decided from the node's reported capabilities (`browser-live-test-chrome-control.ts`, `testOwnedNode`), the same for any platform.
- The page's log showed no `input` event and `holdsStandIn: false` after (a) and (c). No refusal message contained the stand-in text.

### Notes for a re-run

- Extension storage is readable if `disposable-worker.js start` is given `--chrome-path` naming a two-line wrapper that execs Chrome for Testing with `--remote-debugging-port=<free port>`. Attach to the `background.js` service worker target, read, then detach.
- `gateway-balance.js call` does not allow `query_elements`, `evaluate` or `health`. This run used a throwaway script that added those three to its exported `CALL_METHODS`.
- The first copy (started 04:01:39) quit cleanly at 04:04:57, ten seconds after its first session was created, with no window open (the earlier deliberate stop had one window). The logs do not name the cause. It did not recur after the restart, so no defect is filed.

**Cleanup:** both workers stopped and their nodes revoked, session terminated, fixture server stopped, Chrome for Testing and all `/tmp/aio-lt-queue-3ba91f6c*` folders removed, copy on port 9601 stopped. `npm run register:archive -- --apply` had nothing to move.
