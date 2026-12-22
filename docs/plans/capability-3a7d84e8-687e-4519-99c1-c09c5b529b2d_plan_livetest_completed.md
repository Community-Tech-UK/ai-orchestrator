# Capability repair 3a7d84e8: deferred live checks

Status: all four checks passed on 22 December 2026 (evidence run below). The checker's own capability probe and the originating pause/relaunch/resume check (which needs a real sign-in) are separate and not shown here. Plan: [capability-3a7d84e8-687e-4519-99c1-c09c5b529b2d_plan_completed.md](capability-3a7d84e8-687e-4519-99c1-c09c5b529b2d_plan_completed.md).
Prerequisites: a copy built from the reviewed checkpoint (`dev-app.js start --mac`, sending the checked tree; use `--checked-tree`), on the test Mac. Recipe: [the campaign runbook](livetest-campaign-runbook.md), section "A disposable worker, and a session's Plan Queue tools, in a copy on the test Mac". Never run any of this against the real test-Mac worker, the real `windows-pc` worker or the installed Harness. Never sign anything in during these checks and never copy a login between homes.
Remediation flow: [campaign runbook](livetest-campaign-runbook.md), [standing register](livetest-remediation-register.md). A reproduced defect goes into the register as a new `LT-NNN` item (reserve the number with `node scripts/next-lt-id.mjs --reserve`).

What this repair does and does not give: a disposable worker that joins a copy over a certificate-verified encrypted link, the link every worker sign-in route (Codex device login, Claude token, key hand-in) requires and a plain `ws://` copy never has. It signs nothing in. A real provider session on that worker, and so the original pause/relaunch/resume check, still needs a sign-in through those routes with their own approvals (a person's approval of the exact account); that is not part of this probe.

1. **A disposable worker joins over verified TLS and reports the sign-in route.** Steps: `dev-app.js start --port <p> --data /tmp/aio-lt-<name> --mac`; `dev-app.js shell --port <p> 'node scripts/remote-checks/disposable-worker.js prepare --port <p> --coordinator-port <n>'` (n free, not 4878); `dev-app.js stop --port <p>`, then the same `start`, then `dev-app.js shell --port <p> 'npm run build:worker-agent'`; `dev-app.js shell --port <p> 'node scripts/remote-checks/disposable-worker.js start --port <p> --coordinator-port <n> --codex-login-identity probe@example.org'`. Then read `electronAPI.remoteNodeList()` in the copy over CDP. Expected: the `start` receipt has `verifiedTls: true`, `codexLoginPolicy: true`, a node id and `codexDeviceLogin` among the capability names; `remoteNodeList()` shows that node `connected`; the copy's server answers a plain HTTP probe with a refusal and a TLS probe with the disposable certificate (checked with `openssl s_client -connect 127.0.0.1:<n> -CAfile /tmp/aio-lt-<name>-tls/ca.pem`, expect `Verify return code: 0 (ok)`). Why deferred: needs a rebuilt copy on the test Mac; the unit tests use a stand-in worker and a stand-in page.

   > Passed (2026-12-22)

2. **Refusals.** Steps: (a) run `start` again while the worker runs; (b) run `prepare` again; (c) from a folder that is not an owned copy's data folder (`AIO_DEV_USER_DATA_PATH=/Users/x node scripts/remote-checks/disposable-worker.js stop --port <p>`); (d) `start` with `--codex-login-identity 'a@example.org;id'`. Expected: (a) and (b) refuse with "already there: run stop first" and leave the running worker and the certificates untouched; (c) refuses naming an owned copy's data folder; (d) refuses with a plain-email message. Why deferred: same copy as check 1.

   > Passed (2026-12-22)

3. **Cleanup and stale ownership.** Steps: `disposable-worker.js stop --port <p>`; then list `/tmp/aio-lt-<name>*` and `ps` for the worker's config path; run `stop` again. Expected: the receipt shows `processGone`, `browserGone`, `nodeRevoked`, `homeGone`, `tlsGone` all true; `remoteNodeList()` no longer lists the node; the worker folder and certificate folder are gone and no process names the worker config; the second `stop` says there is nothing to stop. Also kill the worker by hand (`kill <pid>` after checking its command line), then `stop`: expected the same clean receipt. Why deferred: same copy as check 1.

   > Passed (2026-12-22)

4. **Copy cleanup.** Steps: `dev-app.js stop --port <p>`, then delete the copy's data folder on the test Mac. Expected: no `/tmp/aio-lt-<name>*` remains and no process names the copy. Why deferred: runs after checks 1 to 3.

   > Passed (2026-12-22)

## Evidence run — 2026-12-22

Copy: `dev-app.js start --port 9817 --data /tmp/aio-lt-queue-bcc4ec0f --mac --remote-only --checked-tree a2febbf352a2…` (the tree of queue branch commit `f7c400427`, which has no changes of its own), running on the test Mac `CTs-MacBook-Pro.local`. `--remote-only` because the first try found the test Mac busy and said to use this Mac instead, which these checks exclude. Coordinator port 4983 (free beforehand). No sign-in was attempted and nothing touched the real workers or the installed Harness. Times are UTC.

**Check 1: passed (05:11 to 05:20).** `prepare` exit 0; `stop`, then the same `start` (05:17); `npm run build:worker-agent` exit 0; `start --codex-login-identity probe@example.org` exit 0. Receipt: node `7ead2c2a-708b-47c1-869b-2d6dc4c24ea1`, `coordinatorUrl wss://127.0.0.1:4983`, `verifiedTls true`, `codexLoginPolicy true`, capability names include `codexDeviceLogin`. `remoteNodeList()` over CDP: that node `connected`, `codexDeviceLogin 1`. Plain HTTP to the port: `curl: (52) Empty reply from server`. `openssl s_client` with `<data>-tls/ca.pem`: TLSv1.3, subject `aio-lt-disposable-coordinator`, `Verify return code: 0 (ok)`; without it: `21 (unable to verify the first certificate)`. `<data>-tls` is mode 700, `server.key` 600, no authority key present.

**Check 2: passed (05:20).** All exit 2: (a) second `start`: `/tmp/aio-lt-queue-bcc4ec0f-worker is already there: run stop first`; (b) second `prepare`: `/tmp/aio-lt-queue-bcc4ec0f-tls is already there: run stop first`; (c) `stop` with `AIO_DEV_USER_DATA_PATH=/Users/x`: `AIO_DEV_USER_DATA_PATH must be an owned copy's data folder (/tmp/aio-lt-<name>); run this through dev-app.js shell`; (d) `--codex-login-identity 'a@example.org;id'`: `--codex-login-identity takes one plain email address`. Afterwards the hashes of `ca.pem`, `server.key`, `server.pem` and `worker-node.json` were unchanged, the same worker pid 69504 was running and the node still `connected`.

**Check 3: passed (05:20 to 05:24).**
- Running worker: `stop` exit 0, `processGone`, `browserGone`, `nodeRevoked`, `homeGone`, `tlsGone` all true; `remoteNodeList()` empty; only the copy's data folder left; no process naming the worker folder. Second `stop` exit 0: `there is no worker or certificate for this copy.`
- Killed worker: fresh `prepare`, restart of the copy by `dev-app.js reopen` plus CDP `Browser.close` (the new certificate then verified), worker rebuilt and started (node `8dd9e739-433c-43cb-a797-7c9f5c54b8ee`, pid 95610). Its command line named `--config /tmp/aio-lt-queue-bcc4ec0f-worker/worker-node.json`; `kill -9 95610`, pid gone. `stop` exit 0 with all five fields true and `note: the worker was not running`; folders gone, no process left, `remoteNodeList()` empty; second `stop` again had nothing to stop.
- Copy log (`app.log`, epoch ms): `1797916806371 WorkerNodeRegistry "Node registered" lt-disposable-tls-worker 127.0.0.1`; `1797916863832 WorkerNodeConnection "Worker WebSocket closed" closeCode 1000 "Worker shutting down"`; `1797916863957 NodeIdentityStore "Node identity removed"`.

**Check 4: passed (05:24).** `dev-app.js stop --port 9817` exit 0, then over SSH `rm -rf /tmp/aio-lt-queue-bcc4ec0f` on the test Mac. Read back there: 0 entries matching `aio-lt-queue-bcc4ec0f*` in `/tmp`, 0 processes naming the copy, its port or its app folder, nothing listening on 4983; the runner had already removed `devapps/apps/9817`. Nothing listens on 9817 on this Mac.

**Also run.** `npm run test:quiet -- scripts/remote-checks/disposable-worker.spec.ts scripts/remote-checks/dev-app.spec.ts`: 2 files, 285 tests passed (Windows PC).

**Defects.** None reproduced.

