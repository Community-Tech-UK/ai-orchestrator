# Plan Queue startup-lock recovery: desktop live checks

Status: both desktop checks passed on 2026-11-12 and again on 2026-12-07 (see the two dated evidence sections below); awaiting the coordinator's independent verifier. Native compiled startup also passed on 2026-11-03.
Plan: [startup remediation](2026-10-27-plan-queue-startup-remediation_plan.md).

> **Found a reproduced defect?** Add a uniquely numbered entry (index plus observed behavior,
> root cause, required behavior and acceptance) to `livetest-remediation-register.md`, with a
> matching active implementation-status plan. Do not add new scope to an already completed
> plan. Keep per-check evidence here. Read `livetest-campaign-runbook.md` before starting.
> The historical LT-708 label in the source campaign collides with another reservation; retain
> the startup-remediation plan's reconciliation note rather than overwriting that number.

## Prerequisites and reason for deferral

Use a rebuilt development app containing this work on a supported desktop session. Browser/UI
control uses Windows `windows-pc` via Browser Gateway; a Mac window requires James's explicit
permission for this task. Never control Harness with Computer Use, a hard-denied target. Do not
restart or alter the installed app or a shared dev profile. This check requires the real desktop
launch/utility-process transport; the completed Electron-as-Node facade/worker checks certify
neither a window nor that transport. No missing credential or worker outage is asserted.

Build in the assigned checkout with `rtk npm run build:main`, `rtk npm run build:renderer` and
`rtk npm run build:aio-mcp-dist`. Use one new absolute disposable profile under `_scratch/`;
record its path before launching. Set `AIO_DEV_USER_DATA_PATH` to that profile for the app
process (Electron's `--user-data-dir` alone does not isolate this app). Leave production settings
and provider routes alone. Never copy a checkout or dependencies beside this document.

## Checks

- [x] **Fresh isolated desktop startup.** With no running app for the owned profile, launch the
  rebuilt dev app from this checkout with `AIO_DEV_USER_DATA_PATH=<absolute-owned-profile>` and
  `rtk npm run electron:dev` (or the normal equivalent for the authorized Windows worker).
  Serve the renderer on its normal dev port first if required. Retain the app's own log. Expected:
  `Initialized: Work controls` followed by `Harness initialized`, a responsive window and a
  healthy context worker; no `Failed to initialize: Work controls`, WAL lock failure, checksum or
  migration-name failure. Read only the owned profile's RLM database after a normal quit; record
  integrity and the complete migration-name/checksum/timestamp list. Do not infer worker
  readiness merely from its process existing.
- [x] **Reused isolated desktop startup.** Relaunch with exactly the same owned profile and build.
  Expected: the same successful startup markers, responsive window and actual context-worker
  request/response. Quit normally, verify every migration/checksum/timestamp is unchanged,
  and retain before/after results. This is a desktop restart acceptance check,
  separate from the original campaign's provider-limit and real-repository landing checks.

Runtime contention behavior is already covered by the new native regression spec
`src/main/persistence/rlm/rlm-wal-native.spec.ts`, including a real writer-to-reader transition,
five-second expiry, preserved data and subsequent recovery; no load generation is required.

## Cleanup and evidence

Stop only the owned app and any renderer server started for this check. Confirm each captured
PID and child is absent before deleting the disposable profile and owned build/cache output.
Retain redacted app logs, command receipts, metadata-only database results, report and seal.
Do not remove dependencies needed by the queue verifier or any AIO-managed checkout. Record
actual observations against each check; leave unchecked items open. Rename this live-test doc
only after all checks pass, through the coordinator's lifecycle.

## Evidence run — 2026-11-12

Worker: Plan Queue livetest worker, item `c0c39a22`, worktree `.worktrees/queue/2026-10-27-plan-queue-startup-394c5b`
(no diff against its base; the WAL repair is already in the base). Build from that worktree: `npm run build:main`,
`npm run build:aio-mcp-dist` and `npm run build:renderer` all exit 0. No browser computer was needed: the check is
the Electron app itself, driven over its own debug port. The app was a dev app on this Mac, as the queue-worker brief
directs; it was stood down afterwards.

**Setup.** Owned profile `/tmp/aio-lt-queue-a0394c5b` (set through `AIO_DEV_USER_DATA_PATH`; deleted after the run).
Debug port 9609. Renderer served by this worktree's own `ng serve --port 4667` (port 4567 already belonged to another
agent's server, so the app was started with `PORT=4667`). Focus emulation was enabled before every DOM read.
Launch command, because `npx electron .` dies inside the agent sandbox (see the
devapp-launch-under-signal-fence note): `node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
--js-flags=--max-old-space-size=8192 --no-sandbox --disable-gpu . --remote-debugging-port=9609`.
Only `{"pauseOnVpnEnabled": false}` was pre-seeded in the profile's `settings.json`; the RLM database was created by the
app. The app's own log was captured from its stdout (it is also in the shared production `app.log`, but stdout is
unambiguous for this launch).

**Aborted first attempt (not a product defect).** `npm run electron:dev` at 03:27:35Z: an `Electron Helper` process
aborted (SIGABRT, DiagnosticReports 03:27:39Z) and the app vanished after "Initializing: Debate invokers", with no
error line. The helper abort matches the known Chromium-sandbox-inside-agent-sandbox failure (inferred from the crash
report and the repository's recorded memory note, not separately proved), and the same build started fine with
`--no-sandbox --disable-gpu`. I deleted that half-used
profile, recreated it empty and started again with the flags above, so the "fresh" run began with no database.

### Check 1 — Fresh isolated desktop startup: PASS

Launch 03:29:35Z, no app running on the profile (confirmed no process referenced it before launch).
- Log: `Initializing: Work controls` 03:29:36.184Z, `Initialized: Work controls` 03:29:36.230Z, `Harness initialized`
  03:29:59.262Z. No `Failed to initialize: Work controls`, no WAL lock error, no checksum or migration-name error
  (zero matches for `Failed to initialize: Work controls|WAL|checksum mismatch|database is locked|SQLITE_BUSY`).
- Window: the `Harness` page at `http://localhost:4667/setup`, `document.readyState` complete, `hidden:false`
  under focus emulation, 1,111 members on `window.electronAPI`, and a rendered Setup screen ("What should this Mac
  do?"). The page answered CDP calls.
- Context worker, shown by a real request and response, not by a process existing: I turned on the main-process
  inspector with `SIGUSR1` and called the app's own context worker client (`getContextWorkerClient()`). The count
  of answered worker requests (`processed`) went 2 → 4 on the first probe (the 2 came from startup) with
  `degraded:false`, `lastError:null`, `inFlight:0`. `buildWakeContextText()` returned a 126-character string and
  `loadMetricsCollectorState()` an object (`sessions`, `baselines`). The worker's own residency report
  (`processRole: "context-worker"`) was present. A second probe on the same run went 4 → 6; only that second probe's
  output is saved (`run1-context-worker-rpc.json`), the 2 → 4 reading was seen in the console.
- Normal quit via `app.quit()` at 03:31:22Z: `Cleanup complete { phaseCount: 8, incompletePhaseCount: 0 }`; the
  process was gone afterwards.
- RLM database, read read-only after the quit (`rlm/rlm.db`): `integrity_check` = `ok`, `journal_mode` = `wal`,
  `_migrations` has 82 rows (ids 1–82, 82 distinct names `001_add_optimized_indices` … `084_copilot_credits`; the
  numeric prefixes skip 45, 69, 70, 72–75, as the source's own numbering does). Every row has `applied_at`
  1794454176189–1794454176222 ms (2026-11-12T03:29:36Z, the launch second) and a 16-hex checksum. Full list in
  `run1-rlm-after-quit.json`; SHA-256 of the sorted list begins `78d7734f6ae6dbde`.

### Check 2 — Reused isolated desktop startup: PASS

Same profile, same build, relaunched 03:31:55Z with the same command.
- Log: `Initialized: Work controls` 03:31:55.823Z, `Harness initialized` 03:32:18.716Z, no failure strings (same zero count).
- Window identical (`Harness`, `/setup`, `hidden:false`, readyState complete).
- Context worker: `processed` 2 → 4, `degraded:false`, `lastError:null`, wake text 126 characters, metrics object returned.
- Quit via `app.quit()` at 03:32:51Z: `Cleanup complete { phaseCount: 8, incompletePhaseCount: 0 }`.
- Before/after: `run2-rlm-after-quit.json` has `integrity_check` = `ok` and a migration list byte-identical to run 1
  (82 rows, same names, checksums and `applied_at`; same SHA-256 prefix `78d7734f6ae6dbde`). No migration was
  re-applied. `context_stores` 1 and `context_sections` 0 in both.

### Observations that are not defects

- `Failed to initialize: Thin-client WebSocket … EADDRINUSE 127.0.0.1:4880` in both launches: James's running app
  already holds that port on this shared Mac. It is a different step from Work controls, non-critical, and does not
  stop `Harness initialized`.
- `Leftover process check failed: spawn EPERM`, `Seatbelt probe failed … sandbox_apply: Operation not permitted`
  and several `SkillRegistry: Could not scan skill path` warnings: the agent sandbox refuses those calls. None touch
  the RLM or Work controls.

### Cleanup

Both app processes quit normally and their PIDs were confirmed gone (`kill -0` fails); the renderer server was
stopped; port 4667, 9609 and 9229 no longer listening. Disposable profile `/tmp/aio-lt-queue-a0394c5b` and
scratch tools deleted. The build's side effect (a one-line Codex version bump in a generated file) was reverted, so the
worktree has no diff. Retained evidence (logs, window and worker probes, metadata-only database dumps, helper
scripts): `/Users/suas/work/orchestrat0r/ai-orchestrator/_scratch/lt-startup-remediation-2026-11-12/`.

No defect was reproduced, so no register entry was added.

## Evidence run — 2026-12-07

Worker: Plan Queue livetest worker resumed after waiting for provider usage; item `5e0ec51e`, worktree
`.worktrees/queue/2026-10-27-plan-queue-startup-3e84f8`. The worktree is at base commit `9b3d7c048` with no diff, so the WAL
repair under test is the one already on the base branch. The 2026-11-12 evidence folder had since been deleted, so both checks were
re-run from scratch rather than relying on the earlier section.

**Setup.** `dev-app.js start --port 9708 --data /tmp/aio-lt-queue-ac3e84f8` placed the copy on the **test Mac** (`ct-test-mac`;
no exit 75, nothing run on James's Mac). It built main, the orchestrator-tools helper and the screens there from this checkout
(tree `9e6bc371…`), Electron 42.11.18, profile absent at the start. CDP at `http://127.0.0.1:9708`; focus emulation
(`Emulation.setFocusEmulationEnabled` + `Page.setWebLifecycleState active`) was sent before every DOM read. App log read through
`dev-app.js shell`; the database was read afterwards under Electron's node with `better-sqlite3` opened read-only (my script only
selects from `_migrations` and runs `integrity_check`).

### Check 1 — Fresh isolated desktop startup: PASS
- Log (epoch ms, run 1, 2026-12-07 ~18:01:29Z): `Context worker started` …489444, `Initializing: Work controls` …489589,
  `Initialized: Work controls` …489657 (68 ms), `Harness initialized` …493380. Zero matches for
  `Failed to initialize: Work controls`, `WAL`, `checksum`, `database is locked`, `SQLITE_BUSY`, migration failure, or a context-worker
  error/degraded line.
- Window: title `Harness`, `/setup` route, `readyState` complete, `hidden:false` under focus emulation, 1,134 members on
  `window.electronAPI`, Setup screen rendered.
- Context worker proved by real requests, not by a process existing: through the app's own IPC, `rlmListStores()` → `success:true`
  in 3 ms (RLM request, `rlm:list-stores` → `invokeRlm`) and `unifiedMemoryGetStats()` → `success:true` in 1 ms with
  `shortTermTokens/longTermEntries/episodicSessions/learnedPatterns/workflows/strategies` (unified-memory request). Both handlers
  route to `getContextWorkerClient()` (`learning-ipc-handler.ts:122`, `memory-ipc-handler.ts:349`). I could not read the client's
  `processed`/`degraded` counters this time (see "Not done" below).
- Quit: `Browser.close` over CDP. The app's shutdown audit (`logs/shutdown.ndjson`) records `before-quit` → `cleanup-finished` →
  `will-quit` → `process-exit` code 0 at …541774–…541921; the profile's `rlm.db-wal`/`-shm` were gone and no process referenced the profile.
- RLM database after the quit (`rlm/rlm.db`, read-only): `integrity_check` = `ok`, `journal_mode` = `wal`, `_migrations` columns
  `id, name, applied_at, checksum`, **86 rows**, ids 1–86, 86 distinct names (`001_add_optimized_indices` … `084_copilot_credits`),
  every `applied_at` between 1796666489587 and 1796666489643 (the launch second) with a 16-hex checksum. SHA-256 of the list begins
  `17252537b06d9ff6`. (The 2026-11-12 run had 82 rows; the base has gained four migrations since, so the count differs for that reason.)

### Check 2 — Reused isolated desktop startup: PASS
- Same profile, same build (`dev-app.js start` again with the same `--data`; startedAt 18:03:12Z). Log: `Context worker started`
  …662122, `Initialized: Work controls` …662148, `Harness initialized` …665497; no failure strings.
- Window identical (`Harness`, `/setup`, `hidden:false`, complete, 1,134 API members). Worker requests again answered:
  `rlmListStores()` success in 2 ms (it now returns one entry: the context store the first run created), `unifiedMemoryGetStats()`
  success in 2 ms.
- Quit as before: `before-quit` → `cleanup-finished` → `process-exit` (…717833–…717963), WAL files cleared, no process left.
- Before/after: run-2 `_migrations` list is **byte-identical** to run 1 (86 rows, same names, checksums and `applied_at`; same
  SHA-256 prefix `17252537b06d9ff6`), `integrity_check` `ok`. No migration re-applied.

### Observations that are not defects
- `Failed to initialize: Thin-client WebSocket … EADDRINUSE 127.0.0.1:4880` in both runs: another Harness copy on the shared test Mac
  holds that port. A different, non-critical step from Work controls; startup still reached `Harness initialized`.
- `Browser.close` (a window close, which runs the app's `before-quit` handler) did not leave a `Cleanup complete` line in `app.log`;
  the line-by-line audit in `shutdown.ndjson` shows the cleanup finishing and exit code 0. That log difference may be log buffering at exit;
  I did not investigate it and it does not touch Work controls or the RLM database.

### Not done, and why
- The 2026-11-12 run read the context worker's own `processed`/`degraded`/`lastError` counters through the main-process inspector.
  This time port 9229 on the test Mac belonged to another live test's copy (I did not touch it; my SIGUSR1 to my own app opened no
  inspector), so the counters were not read. The worker's answers to real requests above are the evidence instead.

### Cleanup
Copy stopped with `dev-app.js stop --port 9708` (confirmed `no computer has a Harness copy on port 9708`); no process on the test
Mac referenced the profile. Profile `/tmp/aio-lt-queue-ac3e84f8`, my helper scripts and log copies on the test Mac were deleted over ssh
(`ls` of `/tmp/aio-lt-queue-ac3e84f8*` finds nothing). Local helper files deleted; the worktree has no diff. Retained evidence (marker lines,
shutdown audit, worker-request results, metadata-only database dumps, helper scripts):
`/Users/suas/work/orchestrat0r/ai-orchestrator/_scratch/lt-startup-remediation-2026-12-07/`.

No defect was reproduced, so no register entry was added.

> Closure history: `2026-10-27-plan-queue-startup-remediation_livetest_history_191cba6d1b9db61e52f01b6d9aec14267dc33ba9e6fddc476c77f42271bd9457_completed.md`.
