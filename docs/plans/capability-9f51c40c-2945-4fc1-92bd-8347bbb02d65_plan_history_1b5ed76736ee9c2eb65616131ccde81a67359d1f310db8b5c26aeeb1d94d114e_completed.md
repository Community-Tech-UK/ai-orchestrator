## Snapshot of capability-9f51c40c-2945-4fc1-92bd-8347bbb02d65_history.md

# History: capability 9f51c40c (unshared-tab probe)

## Round 1 (worker, 9 Dec 2026)

Reproduction: `list_remote_nodes` showed `windows-pc` and `ct-test-mac` with extension 0.2.64 and no `testBrowser`; the only
tab routes are shared ones. Source reading: `isGatewayObservedTab` (background.js) gates `recordHttpAuthChallenge`;
`worker-test-browser.ts` is headless, refused on Windows, and started without a debugging port.

Built: `browser.testBrowser.unsharedTabProbe` (worker, service scope) and MCP tool `probe_test_browser_unshared_tab`.
Files: `test-browser-probe-rpc.ts`, `test-browser-probe-service.ts`, `worker-test-browser-probe.ts`,
`worker-test-browser.ts` (`--remote-debugging-port=0`, `probeUnsharedTab`, one probe at a time), `worker-rpc-dispatcher.ts`,
`worker-agent.ts`, `worker-node-rpc.ts`, `orchestrator-node-connection-tools.ts`, `orchestrator-tools-rpc-server.ts`,
`orchestrator-tools-step.ts`, runbook section, schema-budget ceiling 95,232 -> 96,256, rpc-server LOC ceiling 875 -> 885.

Checks: `npm run checks` 7 of 7 passed (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main,
build:renderer). Targeted specs: worker-test-browser-probe (fake CDP server, 17 cases), worker-test-browser,
worker-rpc-dispatcher.node-ops, test-browser-probe-service, test-extension-install-rpc, orchestrator-tools,
orchestrator-tools-mcp-forwarder, tool-schema-budgets: all passed. `generate:architecture` produced no change.

Not done: no real Chrome run (fake CDP server only); the runtime probe is the checker's, recorded in the `_livetest.md`.
No image of Chrome's dialog is produced; stated in the tool description, runbook and livetest.

## Merge of main, 10 Dec 2026
Conflicts: `docs/plans/livetest-campaign-runbook.md` (kept both sections: unshared-tab probe and main's shared sign-in tab) and the generated architecture inventory (regenerated with `npm run generate:architecture`, `generate:ipc` clean). Interaction found: main's shared-tab mode starts the test browser with `--remote-debugging-pipe` and a spec that forbids any debugging port, while the probe needs `--remote-debugging-port=0`. Resolved in `worker-test-browser.ts`: pipe when `testBrowserSharedTab` is on, port otherwise; the probe already refuses with `test_browser_devtools_unavailable` when no port file exists. Runbook note updated. Checks: `npm run checks` 7 of 7; 8 targeted spec files, 149 tests passed.

## Round 3, 10 Dec 2026 (verifier finding: live probe returned navigation:{})
Cause: with Chrome's real HTTP-auth flow the main document never emits `Network.responseReceived` while the sign-in prompt waits; the status and `www-authenticate` arrive only on `Network.responseReceivedExtraInfo` (no resource type, may arrive before or after `requestWillBeSent`). The round 1 fake server injected `responseReceived` directly, so it hid this. Fix in `worker-test-browser-probe.ts`: track Document request ids from `requestWillBeSent`, accept extra info for them in either order, skip 301/302/303/307/308 hops, keep `responseReceived` for pages that load. Spec: fake server gained delivery modes (extraInfo, extraInfoFirst, redirectThenExtraInfo, subresourceOnly); 4 new cases, 21 tests pass. `npm run checks` 7 of 7. Not run: real Chrome by me; the checker's runtime probe on the test Mac remains the proof.

## Round 4 (10 Dec 2026): merge of main

Merged main into the branch; three conflicts resolved keeping both sides: `scripts/check-ts-max-loc.ts` (rpc-server ceiling 946 covers send_node_input and the probe wiring), `orchestrator-tools-mcp-forwarder.spec.ts` (both tool names, probe then send_node_input), `tool-schema-budgets.spec.ts` (full-set ceiling measured 98,288 bytes, raised to 98,304). Regenerated IPC channels and architecture inventory. `npm run checks` 7 of 7 pass; `src/main/mcp` 1125 tests and `src/main/remote-node` 813 tests pass.

## Round 5 (10 Dec 2026): verifier finding, deferred-check report incomplete

Finding: the worker report listed only the runtime probe as deferred, while the livetest doc also defers "Image of Chrome's own sign-in dialog". No code change needed; this round's report lists both deferred checks under the same titles as the livetest doc. Re-run on the merged branch: 6 targeted spec files, 92 tests pass (worker-test-browser-probe, test-browser-probe-service, worker-rpc-dispatcher.node-ops, test-extension-install-rpc, tool-schema-budgets, worker-test-browser); `npm run checks` 7 of 7; `generate:ipc`, `generate:aliases`, `generate:architecture` produced no change.

## Round 6 (10 Dec 2026): merge of main, probe moved onto the DevTools pipe

Conflicts: `worker-node-rpc.ts`, `worker-rpc-dispatcher.ts`, `worker-rpc-dispatcher.node-ops.spec.ts` (main added `browser.testBrowser.control` beside this branch's `browser.testBrowser.unsharedTabProbe`; kept both constants, imports, cases and describe blocks; dispatcher dep is now `Pick<WorkerTestBrowser, 'probeUnsharedTab' | 'control'>`), `worker-test-browser.ts` and the generated architecture inventory (regenerated).

Behaviour clash: main (capability a5df2798, Landed by Plan Queue) launches the test browser with `--remote-debugging-pipe` always ("never a port: only this worker can drive the browser"), while this branch used `--remote-debugging-port=0` when the shared tab was off. Took main's pipe-only launch and rewrote `worker-test-browser-probe.ts` to take main's `TestBrowserCdpConnection` instead of reading `DevToolsActivePort` and opening a WebSocket: same commands, events and fixed expression; it removes its event listener and never closes the shared pipe. `WorkerTestBrowser.probeUnsharedTab` refuses `test_browser_devtools_unavailable` when the pipe is missing or closed. Removed this branch's `--remote-debugging-port=0` expectation from `worker-test-browser.spec.ts`. Runbook and livetest prerequisite text updated (the shared-tab limit is gone).

Spec: `worker-test-browser-probe.spec.ts` now runs the probe through the real `TestBrowserCdp` against a fake browser on PassThrough streams (NUL-ended JSON); new cases: pipe left open and listener removed, tab closed when a command fails part-way, no pipe, closed pipe; busy test uses a short command deadline. 23 tests pass.

Checks: `npm run test:quiet` on 10 targeted files (probe, test-browser, dispatcher node-ops, control, cdp, probe-service, test-extension-install-rpc, orchestrator-tools, mcp-forwarder, tool-schema-budgets): 218 passed (exit 0). `npm run checks` 7 of 7 (exit 0). `generate:architecture` rewrote the inventory; `generate:ipc` and `generate:aliases` no change. Not run: real Chrome; the checker's runtime probe on the test Mac remains the proof.

## Round 7 (10 Dec 2026): merge of main

Conflict: `src/main/mcp/tool-schema-budgets.spec.ts` only. HEAD had raised the orchestratorFull note for `send_node_input` (98,288 bytes, ceiling 98,304); main (capability repair, `approve_tools` on plan_queue_livetest_child_start) added 321 bytes on a smaller base. Kept both notes; measured the merged full set at 98,609 bytes (the two additions combined) and raised the ceiling to the next 1 KiB, 99,328, per the file's convention. Generators: `generate:ipc` and `generate:aliases` no change; `generate:architecture` rewrote the line-count list for the merged `orchestrator-tools-rpc-server.ts` (staged).

Checks: `npm run test:quiet` on 13 targeted files (the 10 from round 6 plus worker-test-browser-shared-tab, livetest-child-tool-approval, orchestrator-tools-mcp-config): 246 passed (exit 0, Windows PC). `npm run checks` 7 of 7 (exit 0, Windows PC). Not run: real Chrome; the checker's runtime probe on the test Mac remains the proof.

## Round 8 (10 Dec 2026): verifier finding, live probe returned navigation:{} with tabHeldOnPromptPage:true

Finding (verifier round 1 of 3): on ct-test-mac the reviewed tree (ef827cf4, the same tree as this branch's HEAD 6111f0566) returned `navigation:{}` for a loopback 401 Basic fixture, with `extension.reached:true`, `tabHeldOnPromptPage:true`, everything else false, `tabClosed:true`.

Reproduced on ct-test-mac with Chrome for Testing 159.0.8154.59 (the version gateway-balance pins), headless, same flags, over `--remote-debugging-pipe`, with the repository's extension:
- Raw CDP log for a 401 Basic navigation: `requestWillBeSent` (Document), `responseReceivedExtraInfo` 401 + `Basic realm`, `responseReceived` (Document, 401), `loadingFailed net::ERR_INVALID_AUTH_CREDENTIALS`, `Page.navigate` answers `errorText net::ERR_INVALID_AUTH_CREDENTIALS`. So round 3's claim (no `responseReceived` for a 401) was never measured and is wrong for this Chrome; comments corrected.
- The real `WorkerTestBrowser` class + real `probeUnsharedTab` against that 401 fixture: status 401, scheme Basic (after the fix below).
- The same against a CLOSED loopback port: `navigation:{}`, `extension.reached:true`, `tabHeldOnPromptPage:true`, all others false, `tabClosed:true`: exactly the verifier's result. Chrome's network error page passes the extension's prompt-page test. Most likely cause of the finding: the fixture was not listening when the checker probed (not proven: the checker's copy and logs were already gone).

Defects fixed:
1. The probe reported nothing that separates "never reached" from "no status". It now reports `navigation.errorText` (Chrome's `net::ERR_*` code from the `Page.navigate` answer, pattern-checked, nothing else echoed) and stops waiting once the navigation fails.
2. Chrome 159 runs three `chrome-extension://<id>/background.js` service workers (two are component extensions, e.g. one with only `glicPrivate`); the probe took the first, so it could read the wrong extension (seen locally: `extension_state_unreadable`). The fixed expression now first checks for the Harness extension's state and answers `{ ours: false }` otherwise; the probe tries each worker once.

Files: `src/worker-agent/worker-test-browser-probe.ts`, `src/main/remote-node/test-browser-probe-rpc.ts` (schema `errorText`, `NET_ERROR_PATTERN`), `src/main/mcp/orchestrator-node-connection-tools.ts` (description), spec (fake gains `chrome401` delivery, `navigateError`, `componentWorkers`; 5 new tests), runbook probe section, livetest Check 1 (fixture `curl` check before probing; expected `errorText`).

Real Chrome, final code (ct-test-mac, `_scratch/probe-repro/real-chrome-final.txt` in the worktree): 401 fixture → `{"status":401,"challengeScheme":"Basic","errorText":"net::ERR_INVALID_AUTH_CREDENTIALS"}`, reached true, tabId set, held true, shared/controlled/observed/recorded/reported false, recordedChallengeCount 0, tabClosed true. Closed port → `{"errorText":"net::ERR_CONNECTION_REFUSED"}`.

Checks: `npm run test:quiet` on 9 files (probe, probe-service, tool-schema-budgets, orchestrator-tools, test-extension-install-rpc, mcp-forwarder, dispatcher node-ops, worker-test-browser, shared-tab): 214 passed, exit 0. `npm run checks` 7 of 7, exit 0 (Windows PC). `generate:ipc`, `generate:aliases`, `generate:architecture`: exit 0, no change.
Not run by me: the full path through a Harness copy with the relay connected (coordinator tool → RPC → worker); the checker's runtime probe remains that proof.

## Round 9 (10 Dec 2026): merge of main

The coordinator merged `main`; one conflict in `src/main/mcp/tool-schema-budgets.spec.ts` (the `orchestratorFull` budget comment and ceiling). Branch side: `approve_tools` plus `probe_test_browser_unshared_tab` plus `send_node_input`, 98,609 bytes, ceiling 99,328. Main side (Plan Queue commit f2cbaa8f3, queue keeps going Step 11): `put-checker-back` on plan_queue_control, +232 bytes, ceiling 98,304. Resolved by keeping both comments and the larger ceiling 99,328 (computed total 98,841 bytes; the budget test passes against it).

Checks: `npm run test:quiet` on 8 files (tool-schema-budgets, orchestrator-tools, mcp-forwarder, test-extension-install-rpc, test-browser-probe-service, dispatcher node-ops, worker-test-browser-probe, plan-queue-tool-operations): 203 passed, exit 0 (Windows PC). `generate:ipc`, `generate:aliases`, `generate:architecture`: exit 0, no change. `npm run checks` 7 of 7, exit 0 (Windows PC). Deferred live checks unchanged.

## Round 10 (10 Dec 2026): second merge of main

The coordinator merged `main` again; one conflict in `src/main/mcp/tool-schema-budgets.spec.ts` (the `orchestratorFull` budget comment and ceiling). Main side (Plan Queue commit ffa565965, scheduled jobs Step 7): `until` on create_automation and update_automation (+about 250 bytes) and a rewritten summary of the `send_node_input`, `approve_tools` and `put-checker-back` lines, ceiling 98,304. Branch side: the same lines plus `probe_test_browser_unshared_tab`, ceiling 99,328. Resolved by keeping main's comment text, adding one line for this branch's tool, and keeping the 99,328 ceiling. Measured the merged full orchestrator surface with a throwaway spec (deleted afterwards): 99,131 bytes.

Checks: `npm run test:quiet` on 10 files (tool-schema-budgets, orchestrator-tools, mcp-forwarder, test-extension-install-rpc, test-browser-probe-service, dispatcher node-ops, worker-test-browser-probe, prompt-budgets, context-worker-import-isolation, codebase-indexing-lane-main-import-isolation): 323 passed, exit 0 (Windows PC). `generate:ipc`, `generate:aliases`, `generate:architecture`: exit 0, no change. `npm run checks` 7 of 7, exit 0 (Windows PC). Deferred live checks unchanged.

## Round 11 (10 Dec 2026): third merge of main

The coordinator merged `main` again; the only conflict was `docs/generated/architecture-inventory.json` (file line counts). Resolved by regenerating it with `npm run generate:architecture` (no hand merge); the result differs from main only in this branch's own file sizes. Main's direct changes to `scripts/check-ts-max-loc.ts`, `src/main/mcp/orchestrator-tools-rpc-server.ts` and `src/main/app/orchestrator-tools-step.ts` are all kept; the branch only adds its own lines.

Checks: `npm run test:quiet` on 10 files (orchestrator-tools, mcp-forwarder, test-extension-install-rpc, tool-schema-budgets, test-browser-probe-service, dispatcher node-ops, worker-test-browser-probe, orchestrator-tools-step, orchestrator-tools-rpc-server, worker-test-browser): 1,820 passed, exit 0 (Windows PC). `generate:ipc`, `generate:aliases`: exit 0, no change. `npm run checks` 7 of 7, exit 0 (Windows PC). Deferred live checks unchanged.

## Round 12 (10 Dec 2026): resume after a park

Parked because the checker's runtime probe needs the test Mac and its launcher exited 75 twice ("the test Mac is busy", loads 22 and 21 on 10 cores). James resumed the item. `main` has not moved since the round 11 merge (`git rev-list HEAD..main` is 0) and the worktree was clean, so no code changed this round.

Checks: `npm run checks` 7 of 7, exit 0 (Windows PC). `npm run test:quiet` on the branch's 7 spec files (orchestrator-tools, mcp-forwarder, test-extension-install-rpc, tool-schema-budgets, test-browser-probe-service, dispatcher node-ops, worker-test-browser-probe): 172 passed, exit 0 (Windows PC). `generate:ipc`, `generate:aliases`, `generate:architecture`: exit 0, no change. `ssh ct-test-mac uptime` at 18:38: load averages 34.67 24.31 32.54 on 10 cores, so the test Mac was still busy; the checker's launcher waits or exits 75 on its own. Deferred live checks unchanged.

## Round 13 (11 Dec 2026): fourth merge of main

The coordinator merged `main` again; conflicts in `src/main/mcp/tool-schema-budgets.spec.ts` and `docs/generated/architecture-inventory.json`.

- Budget spec: kept main's comment text (Plan Queue commits de54ddd73 Step 15 `window_ends_at` and f10268eb6 Step 9 `decisionNote`, ceiling 99,328) and added one Dec-11 merge line for this branch's `probe_test_browser_unshared_tab`. The merged full orchestrator surface measured 99,738 bytes (test failure output), over 99,328, so the ceiling moved to the next 1 KiB step, 100,352, as the file's convention says.
- Inventory: took main's copy and regenerated with `npm run generate:architecture` (no hand merge).
- `npm run checks` then failed only `check:ts-max-loc`: main grew `src/main/app/orchestrator-tools-step.ts` to 699 lines and this branch's two wiring lines made 701 (limit 700, not on the allowlist). Fixed by passing `sendServiceRpc` straight to `testExtensionDeps().sendRpc` instead of an arrow wrapper with the same parameters (same behaviour; `sendServiceRpc(nodeId, method, params?, timeoutMs = 15_000)` is assignable to the deps type). File is now 700 lines.

Checks: `npm run checks` 7 of 7, exit 0 (Windows PC). `npm run test:quiet` on 12 files (the branch's 7 spec files plus orchestrator-tools-output, run-on-node-startup-pause, orchestrator-tools-step, its spend-purpose and automation-wiring specs): 1,732 passed, exit 0 (Windows PC). `generate:ipc`, `generate:aliases`, `generate:architecture`: exit 0, no unstaged change after staging. Deferred live checks unchanged.

## Round 14 (11 Dec 2026): resume after a park

Parked because the checker's disposable-copy Codex session (`xjotcw6k1`) called `probe_test_browser_unshared_tab` and stayed in `waiting_for_permission` while `permissionGetPendingBatch()` was empty, so no result came back. James resumed the item. The livetest doc already records the 11 December decision: the checker makes the call from an auto-approved (`yoloMode`) Claude session it creates inside the copy, and a hidden prompt in a non-auto-approved session is a separate defect, not a reason to park. Nothing in the finding is a code change to this tool. `main` has not moved (`git rev-list HEAD..main` is 0) and the worktree was clean, so no code changed this round.

Checks: `npm run checks` 7 of 7, exit 0 (Windows PC). `npm run test:quiet` on the branch's 7 spec files (orchestrator-tools, mcp-forwarder, test-extension-install-rpc, tool-schema-budgets, test-browser-probe-service, dispatcher node-ops, worker-test-browser-probe): 172 passed, exit 0 (Windows PC). `generate:ipc`, `generate:aliases`, `generate:architecture`: exit 0, no change. Deferred live checks unchanged.
