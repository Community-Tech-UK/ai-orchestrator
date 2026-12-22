# Live test: interrupt a press mid-flight (capability 70483d69)

Plan: [capability-70483d69-1c92-4f60-a7f5-0aa35933fdbd_plan.md](capability-70483d69-1c92-4f60-a7f5-0aa35933fdbd_plan.md). Remediation flow: reproduced defects go into `livetest-remediation-register.md` as a new `LT-NNN` (reserve with `node scripts/next-lt-id.mjs --reserve`); read `livetest-campaign-runbook.md` before running.

Prerequisites: a copy of the reviewed checkpoint started with `dev-app.js start --port <p> --data /tmp/aio-lt-<name> [--checked-tree <tree>]` on the test Mac (a test-owned browser relay is refused on Windows), its remote nodes turned on, a disposable worker started from the copy's own build (`npm run build:worker-agent`) with a Chrome for Testing path in its own config (campaign runbook, "A test-owned browser relay on a disposable worker"), and a tiny local web page on that Mac served from `127.0.0.1` with one link and two text fields. The press is made through the copy's Browser Gateway (a session inside the copy, or its Browser Gateway RPC); the control is armed from the copy's page over CDP.

How to make the browser calls (decision recorded 11 December 2026): do not call `aio-mcp` or the browser tools from the checker's own shell. That shell has no Browser Gateway socket, so the forwarder cannot connect, and the copy's preload deliberately has no press, zoom or viewport methods. Instead, over CDP create a session inside the copy with `window.electronAPI.createInstance({ workingDirectory: <scratch folder>, provider: 'claude', yoloMode: true, browserToolsMode: 'eager', displayName: 'lt-press' })`. Claude is signed in on the test Mac, and Copilot is now signed in there as well. A test-Mac copy builds `dist/aio-mcp-cli-sea/aio-mcp` (`remote-run.sh`, LT-1103), so that session receives the copy's own `browser.*` tools. Send it each step's exact browser call with `sendInput`, and read the raw tool results from its output (`read_session` or the copy's own buffer). Record the results verbatim. If the session's spawn log says `Browser Gateway MCP not configured` or `Orchestrator-tools MCP not configured`, that is a defect in the copy: record it and report it as one, not as missing setup.

A busy test Mac is not missing setup (decision recorded 11 December 2026). `dev-app.js start` waits by itself while the test Mac is at its load or three-copy limit, and checks again every 2 minutes. Let it wait, up to two hours, and do not park on "the test Mac is busy". On the evening of 11 December, three copies left behind by crashed jobs in another run held all the slots, and they stop by themselves by 01:10.

#### Interrupt a press mid-flight on a disposable worker

> Passed (2026-12-22)

Steps:
1. Read the node back: `remoteNodeList()` shows `extensionRelay.testBrowser.state` of `running`. Open the fixture page on that node with `browser.find_or_open`; note `profileId` and `targetId`.
2. Confirm the fixture really loaded in that tab (`browser.snapshot` shows its link and two fields, not an error page). Then set `browser.set_viewport` 768×1024 and `browser.set_zoom` factor 2; read both back. (Extension 0.2.65 reads the size through the debugger when the page refuses script injection; before it, an error page or about:blank gave a 0x0 read and `browser_tab_viewport_dimensions_mismatch`.)
3. Over CDP call `electronAPI.liveTestBrowserPressInterruption({action:'arm', profileId, targetId, delayMs: 0})`. Expect `success:true`, `state:'armed'`.
4. Refusals (before step 5, then re-arm): arm a made-up `targetId` (`target_not_found`); arm against a copy whose worker has no test browser if one is available (`relay_not_test_owned`); `delayMs: 2001` (validation failure). None of them changes status.
5. `browser.press_key` Tab with `idempotencyKey: "lt-inflight-1"` on that tab. Expect a failed result with no `applied:true`.
6. `{action:'status'}` shows `state:'finished'`, `relayDropped:true`, `pressOutcome:'failed'`, and `receivedAt <= droppedAt < pressSettledAt`. If `dropNote` is `press_finished_before_drop` or `press_finished_without_receipt`, the press was not interrupted: record it and retry with `delayMs` 0 on a fresh key; do not count it as a pass.
7. Wait for the worker to reconnect and the tab to reappear in `browser.list_targets`. Repeat the press with the SAME key. Expect `deduplicated:true`, `applied:false`, outcome failed, reason `press_key_prior_attempt_outcome_unknown`; the page's key counter must not rise a second time.
8. `browser.set_zoom` reset and `browser.set_viewport` reset both succeed with no `restorationFailed`.
9. A press on a different tab while armed is not interrupted and leaves the plan `armed`; `{action:'disarm'}` then returns `disarmed`.

Expected: every step as written. The origin check (Check 4 of `2026-10-14-browser-gateway-input-controls_livetest.md`) is rerun by the coordinator afterwards; this probe only shows the control works.

Why deferred: needs a copy of this build running on the test Mac with a disposable worker and test browser. Unit tests cover the control's bounds and the gateway's failure handling, not a real relay drop.

Cleanup: `disarm`, stop the worker (`worker-stop`), stop the copy (`stop --port`), delete the Chrome for Testing folder, the fixture page and `/tmp/aio-lt-<name>`.

## Evidence run — 2026-12-22 (Plan Queue livetest worker)

**Result: passed.** All nine steps observed on a running copy. No defect filed.

Setup:
- Copy: `dev-app.js start --mac --remote-only --port 9778 --data /tmp/aio-lt-queue-4bb70917` on the test Mac (`ct-test-mac`), tree `d72f1b9bb2e3aebc6e66fa972409f5e20a43b7ed` (commit `902a901c2`, the reviewed base), extension 0.2.70. It waited about 5 minutes for the test Mac's load to drop.
- Worker: `disposable-worker.js prepare` then `start --port 9778 --coordinator-port 4987 --test-browser` (verified TLS, node `lt-disposable-tls-worker` `3ffd8c19-263a-4b54-9823-c2b0abf46154`, `testBrowser.state: running`, not signed in to anything).
- Fixture: own `node:http` page on `127.0.0.1:48917` (one link, two text fields, a press counter).
- Gateway calls: spoken over the copy's Browser Gateway RPC as a session made in the copy (`createInstance`, Claude, `yoloMode`, `browserToolsMode: 'eager'`, id `c5h1us67r`). The capability was read from that session's own forwarder and never printed. `app.log` had no `MCP not configured` line.
- The fixture's counter is labelled `taps seen N`: a first label `keydowns: 0` came back as `keydowns: [REDACTED]`, which is the gateway's deliberate redaction of any `...key...:` pair, not a defect. The page was renamed, reloaded and step 2 redone.

Per step (times UTC):
1. `remoteNodeList()`: connected, `hasExtensionRelay: true`, `testBrowser.state: running`. `browser.find_or_open` allowed/succeeded; tab `…:947050818:947050820`, title `LT press fixture A`, `inspectionState: readable`.
2. `browser.snapshot`: `Press fixture A / Fixture link / First field / Second field / taps seen 0`. `set_viewport` 768×1024 → `actual 768×1024`; `set_zoom` 2 → `zoomPercent 200`, viewport 384×512; `evaluate` read `w 384, h 512, dpr 2`.
3. `arm` → `success: true`, `state: 'armed'`, `delayMs: 0`.
4. Order used: while armed, a made-up target answers `already_armed` (the armed check comes first), so the plan was disarmed for the refusals and armed again for step 5. While armed: made-up target → `already_armed`; `delayMs: 2001` → `VALIDATION_FAILED … expected number to be <=2000`; status still `armed`. Disarmed: made-up target → `target_not_found`; `delayMs: 2001` → `VALIDATION_FAILED`; an extra tab on the Mac's own Tailscale address → `tab_not_loopback_fixture`; status unchanged (`disarmed`). `relay_not_test_owned` was not run: this copy had no worker without a test browser that could hold a tab (the step says "if one is available"; the module's unit spec covers it).
5. `press_key` Tab, `lt-inflight-1` (05:57:15.196) → `decision: allowed`, `outcome: failed`, `data: null`, reason `press_key result lost: live-test relay drop`.
6. `status` → `finished`, `relayDropped: true`, `pressOutcome: 'failed'`, no `dropNote`, `receivedAt = droppedAt = pressSettledAt = 1797919035195` (all in one millisecond, so the step's strict `<` cannot be seen at this resolution). Five more runs of steps 5 to 7 with fresh keys `lt-inflight-2…6` all gave the same result; in `lt-inflight-2` the strict order shows literally: `receivedAt 1797919088195 <= droppedAt 1797919088195 < pressSettledAt 1797919088196`.
7. The tab stayed listed and `readable`. Same key `lt-inflight-1` → `outcome: failed`, `applied: false`, `deduplicated: true`, reason `press_key_prior_attempt_outcome_unknown`. Counter `taps seen 1` after the interrupted press (the key did reach the page) and still `1` after the retry. All five repeats: retry identical, and the counter rose by exactly one per interrupted press (1 → 7).
8. `set_zoom` reset → `zoomFactor 1` succeeded; `set_viewport` reset → `mode: reset`, succeeded, emulation cleared (756×356, dpr 1 read back). No `restorationFailed`. Repeated after the five repeats with the same result.
9. First attempt was not valid: `find_or_open` for `/other?step9` handed back the armed tab itself (same origin), so that press was correctly interrupted. Redone with a separate tab (`…:947050821`, navigated to `/other`): armed on tab A, `press_key` on the other tab → `outcome: succeeded`, `applied: true`, its counter `taps seen 1`; status still `armed`; `disarm` → `disarmed`; tab A's counter unchanged at 7.

Relay really dropped (copy's `app.log`, first press):
- `1797919035193 BrowserExtensionCommandStore  Browser command dispatched (press_key)`
- `1797919035195 WorkerNodeConnection  Resetting worker node connection (Live-test press interruption)`
- `1797919035196 WorkerNodeConnection  Worker WebSocket closed closeCode 4010`
- `1797919035849 WorkerNodeConnection  Node re-registered within disconnect grace — treating as continuous session`
- Totals for the run: 7 `Resetting worker node connection` and 7 re-registrations for 7 interrupted presses. Because the worker returns inside the grace window, `remoteNodeList()` keeps the same `connectedAt` and never shows it disconnected.

Seen, not filed:
- The first `set_zoom` result of the run reported `viewport 768×1024` while the page read 384×512 just after. Five later `set_zoom` calls reported 384×512, so it was not reproduced.
- For a few seconds after `browser.navigate` moved a shared tab to another origin, `browser.snapshot` answered `existing_tab_origin_not_allowed:host_not_allowed` until the tab inventory caught up. The 16 November 2026 record in `2026-10-27-browser-login-multi-portal-remediation_livetest_completed.md` already judged this access policy, not a finding.

Cleanup: plan disarmed; session terminated; `disposable-worker.js stop` → `processGone`, `browserGone`, `nodeRevoked`, `homeGone` (Chrome for Testing included), `tlsGone` all true; fixture server killed; copy stopped; `/tmp/aio-lt-queue-4bb70917*` deleted on the test Mac; ports 48917 and 4987 closed.

## Verifier round 1 fix — 2026-12-22

The live check above is unchanged (still passed). The verifier's finding was in a test, not in the product: `@electron/asar` `createPackage` resolves with its output stream before the last bytes are written, so `src/tests/fixtures/plugin-provider-compiled.cjs` could load a half-written archive.

- Reproduced with 50 runs each: the stream was unfinished at return in 50/50 (Node and Electron 42.11.18), and the file was short on disk in 17/50 (Node) and 4/50 (Electron). Waiting with `finished()` gave 0/50.
- Fixed by waiting for the stream at all three places that build an archive and read it: that fixture, `scripts/home-base/source-update-verification.spec.ts` and `scripts/asar-integrity-smoke.js`. Not a defect in the shipped app, so no `LT-` entry.
- Results: both specs passed locally (6 tests); the Electron archive fixture passed 25/25; `npm run smoke:asar-integrity` passed; `npm run checks` exit 0; `npm run test:quiet` exit 0 (4336 files, 59009 tests).
