# Capability repair 96284332: deferred live checks

Plan: [capability-96284332-45d1-4d46-945a-cec50de8f416_plan.md](capability-96284332-45d1-4d46-945a-cec50de8f416_plan.md). Build-side run on the test Mac passed on 11 December 2026 (see the history file); the checker's probe is still to do.
Prerequisites: a copy built from the reviewed checkpoint on the test Mac (`dev-app.js start --port <p> --data /tmp/aio-lt-<short name> --mac --checked-tree <tree>`); a short data folder name. Recipe: [campaign runbook](livetest-campaign-runbook.md), section "A disposable worker, and a session's Plan Queue tools, in a copy on the test Mac". Never use the real test-Mac or `windows-pc` worker. Never type, read or copy a credential in these checks.
Remediation flow: [campaign runbook](livetest-campaign-runbook.md), [standing register](livetest-remediation-register.md). A reproduced defect goes into the register as a new `LT-NNN` item (reserve the number with `node scripts/next-lt-id.mjs --reserve`).

1. **A worker over verified TLS with its own running test browser.** Steps: `dev-app.js shell --port <p> 'node scripts/remote-checks/disposable-worker.js prepare --port <p> --coordinator-port <n>'`; `dev-app.js stop`, same `start`; `dev-app.js shell --port <p> 'npm run build:worker-agent'`; `dev-app.js shell --port <p> 'node scripts/remote-checks/disposable-worker.js start --port <p> --coordinator-port <n> --codex-login-identity probe@example.org --test-browser'` (fetches Chrome for Testing). Read `electronAPI.remoteNodeList()` over CDP. Expected: receipt has `verifiedTls: true`, `browserComputer: true`, `hasExtensionRelay: true`, `testBrowser.state: "running"`, `signedIn: false`; the node is `connected` with `codexDeviceLogin` 1 and `extensionRelay.testBrowser.state` `running`; `openssl s_client -connect 127.0.0.1:<n> -CAfile /tmp/aio-lt-<name>-tls/ca.pem` says `Verify return code: 0 (ok)`. Why deferred: needs a rebuilt copy on the test Mac and a download; unit tests use stand-ins.

> Passed (2026-12-22)

2. **Refusals.** Steps: `start` again while it runs; `start --chrome-path /x` without `--test-browser`; `start --test-browser --chrome-path "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"` after `stop` and a fresh `prepare`. Expected: the first two refuse with exit 2 and change nothing; the third fails with the worker's reason `test_browser_must_not_be_stable_chrome` and leaves no worker folder. Why deferred: same copy as check 1.

> Passed (2026-12-22)

3. **Cleanup and stale ownership.** Steps: `kill -9` the worker (after checking its command line names `/tmp/aio-lt-<name>-worker/worker-node.json`), then `disposable-worker.js stop --port <p>`, then `stop` again; list `/tmp/aio-lt-<name>*` and processes naming it. Expected: receipt `processGone`, `browserGone`, `nodeRevoked`, `homeGone`, `tlsGone` all true; no process or folder remains (apart from the copy's own data folder); the second `stop` says there is nothing to stop; also a normal `stop` without a kill gives the same receipt. Why deferred: same copy.

> Passed (2026-12-22)

4. **Copy cleanup.** `dev-app.js stop --port <p>`; delete the copy's data folder. Expected: no `/tmp/aio-lt-<name>*` left. Runs after 1 to 3.

> Passed (2026-12-22)

Not part of this probe (needs account approval, not provided): signing the worker's browser in to OpenAI as the test identity and the Route B pass opening auth.openai.com on it.
Decision (James, 11 December 2026): the throwaway test helper on the test Mac may be signed in to James's personal Codex account for these checks, through the secure sign-in route that James approves on a card. The sign-in is removed with the helper afterwards. Never use the Community Tech OpenAI account.

## Evidence run — 22 December 2026 (Plan Queue live-test worker)

All four checks passed. One defect was found outside their expected results, fixed and re-run live (LT-1453).

**Copy.** `dev-app.js start --port 9734 --data /tmp/aio-lt-queue-5813f245 --mac --remote-only --checked-tree 634f258d27c6f443cd4576928ab9ed206636f160` (the base commit `301d79a94`), on `ct-test-mac` (macOS 27.2.1, Electron 42.11.18). Worker port 4983, free before use. `ct-test-mac`'s own worker was not used or changed. No account was signed in and no credential was read; `probe@example.org` is a placeholder.

**1. Passed.** `disposable-worker.js prepare`, copy stop and start, `npm run build:worker-agent`, then `start --codex-login-identity probe@example.org --test-browser` at 07:48 UTC (exit 0). Receipt: `verifiedTls true`, `coordinatorUrl wss://127.0.0.1:4983`, `browserComputer true`, `hasExtensionRelay true`, `testBrowser {state: running}`, `signedIn false`. `electronAPI.remoteNodeList()` over CDP: node `ad0aa512-4ab7-4e0e-b308-8c023483830d` `connected`, `codexDeviceLogin 1`, `extensionRelay.testBrowser.state running`, extension 0.2.70 with a `lastExtensionContactAt`. `openssl s_client -connect 127.0.0.1:4983 -CAfile …-tls/ca.pem`: `Verify return code: 0 (ok)`, issuer `aio-lt-disposable-ca`; without the CA file the code was 21, so the 0 comes from that certificate.

**2. Passed.** While the worker ran: a second `start` answered `…-worker is already there: run stop first` (exit 2), and `start --chrome-path /x` without `--test-browser` answered `--chrome-path only goes with --test-browser` (exit 2). After each, the worker pid (61114), the SHA-256 of the worker config, owner record and both certificates, and the folder listing were unchanged, and the node stayed `connected`. After `stop` and a fresh `prepare` and copy restart, `start --test-browser --chrome-path "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"` (Chrome 157.0.8103.39 is installed there) failed with `the worker's test browser is refused: test_browser_must_not_be_stable_chrome` (exit 1); no `-worker` folder, no process naming it, `remoteNodeList()` empty.

**3. Passed.** Worker 61114's command line named `/tmp/aio-lt-queue-5813f245-worker/worker-node.json`; `kill -9` at 07:49:31 UTC. 12 processes named the worker or TLS folders before, none 3 s after: the test browser ends by itself when the worker's private DevTools pipe closes. So this run did not exercise `stop` ending a leftover browser (`disposable-worker.spec.ts` covers that path). `stop`: `processGone`, `browserGone`, `nodeRevoked`, `homeGone`, `tlsGone` all true (note: `the worker was not running`), exit 0. Second `stop`: `there is no worker or certificate for this copy`. Only the copy's data folder remained. Without a kill: a second worker (pid 73776, started with the same options) stopped at 07:53:43 UTC with the same five values true, a second `stop` had nothing to do, no folder or process remained and `remoteNodeList()` was empty.

**4. Passed.** `dev-app.js stop --port 9734`. The data folder stays on the test Mac after a stop and `dev-app.js shell` needs a running copy, so it was removed over `ssh ct-test-mac` after checking it held `.aio-livetest-profile.json`, was not a link and no process named it. 08:02 UTC: nothing named `/tmp/aio-lt-queue-5813f245*` on the test Mac or this Mac, no process naming it, port 4983 free, no copy on port 9734.

**Defect LT-1453 (fixed).** After the refused start in check 2, the clean-up receipt said `tlsGone: true` and "its folders removed" while `/tmp/aio-lt-queue-5813f245-tls` was still there (it is kept on purpose for a retry). A test assertion failed first; `scripts/remote-checks/disposable-worker.js` now reports `tlsGone: false, tlsKept: true` and says the certificates are kept. `npm run test:quiet -- scripts/remote-checks/disposable-worker.spec.ts`: 77 pass (Windows PC). Re-run live at 08:00 UTC on a copy built from the worktree with the fix (tree `3df925f63d8c86ac18918153dac761a69dbf9dd6`): same refusal, receipt `tlsGone false`, `tlsKept true`, folder present; then `stop` removed it (`tlsGone true`). This was before the final copy stop in check 4.

The pass marks for checks 1 to 3 are from the base commit's code. The LT-1453 change touches only what a failed start reports, not what any check does or removes.
