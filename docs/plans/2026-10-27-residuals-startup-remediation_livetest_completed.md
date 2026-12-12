# Residual-campaign startup desktop checks

Status: all items now have evidence. Check 1 passed (2026-11-14, Mac). Check 2: lock, failure log and relaunch-after-release passed on the Mac (2026-11-14); the visible dialog, its wording and its dismissal were then read off a real Windows desktop (2026-12-07, Windows PC), so they are proven on Windows only. The macOS dialog has still not been seen by anyone (see the 2026-12-07 evidence run).

Plan: [startup remediation](2026-10-27-residuals-startup-remediation_plan.md).

Prerequisites: rebuild the assigned queue checkout (`npm run build:main` and `npm run build:renderer`), use only an owned disposable user-data directory, and launch the matching app instance. Do not restart the installed daily-use app or lock its database. Use Windows worker desktop/browser routing where applicable; local Mac desktop access requires explicit task permission. Harness remains a hard-denied Computer Use target. No Mac desktop or browser was opened by this worker.

Remediation flow: before executing, read [the campaign runbook](livetest-campaign-runbook.md). Record per-check evidence here. Register a reproduced defect in [the remediation register](livetest-remediation-register.md) and add its implementation status to [the remediation plan](2026-07-19-livetest-failure-remediation_plan.md). The coordinator owns closure and renaming after independent verification.

## 1. Full-desktop cold and warm startup

In the assigned worktree, create an owned directory with `rtk proxy mktemp -d "$PWD/_scratch/residuals-desktop-XXXXXX"`. Use its returned absolute path for `<owned-profile>` below. Launch with `rtk proxy env AIO_DEV_USER_DATA_PATH=<owned-profile> npm run dev` in the supported desktop session. Use the same path on the warm launch. Stop that launch command with Ctrl-C after the app closes so its renderer/watcher also stop. If development ports are occupied, use the project's documented isolated-port launch procedure instead of terminating another instance.

- [x] Launch the rebuilt development app with `AIO_DEV_USER_DATA_PATH` set to a newly created disposable directory. Use the normal supported development renderer, not an installed or stale build. Do not set startup-smoke/self-quitting flags.
- [x] Confirm the main window renders and Work controls initialize without an error. Confirm the context worker is ready and responds to a stats request. Preserve the launch log and migration metadata only.
- [x] Close that owned instance normally, then launch it again on the same directory. Confirm the main window renders and migration history (names, checksums and timestamps) is unchanged.
- [x] Close the owned app and remove only that disposable profile after preserving evidence.

Expected: both launches reach a usable window, with one row per migration and no migration or journal-mode lock failure. The automated native checks already cover database/history/worker behavior; this check establishes the actual desktop launch and renderer result.

## 2. Visible persistent-failure handling

Use a different owned directory. In one terminal, export `AIO_DEV_USER_DATA_PATH` to that path and run this foreground lock helper from the rebuilt worktree; it prints only its readiness marker. Keep it running until the dialog/exit check finishes, then use Ctrl-C to release its lock. In another terminal, launch the same development command above with this exact profile path.

```bash
rtk proxy env ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron -e '
const fs = require("node:fs"), path = require("node:path");
const profile = process.env.AIO_DEV_USER_DATA_PATH;
if (!profile) throw new Error("Set the owned AIO_DEV_USER_DATA_PATH first");
const { defaultDriverFactory } = require("./dist/main/db/better-sqlite3-driver.js");
fs.mkdirSync(path.join(profile, "rlm"), { recursive: true });
const db = defaultDriverFactory(path.join(profile, "rlm/rlm.db"));
db.pragma("journal_mode = DELETE");
db.exec("CREATE TABLE IF NOT EXISTS fixture (id INTEGER); BEGIN EXCLUSIVE");
console.log("Owned fixture lock acquired");
const timer = setInterval(() => {}, 1000);
process.once("SIGINT", () => { db.exec("ROLLBACK"); db.close(); clearInterval(timer); });
'
```

- [x] Create a separate owned disposable profile. Set `AIO_DEV_USER_DATA_PATH` to it for the rebuilt development app. With an Electron-as-Node native helper, open `<profile>/rlm/rlm.db` in rollback-journal mode, create a fixture table and execute `BEGIN EXCLUSIVE`. Keep this helper alive while launching the app. Use only this owned fixture, never a real profile.
- [x] Launch the rebuilt app on that same profile. After the bounded database wait, confirm a native dialog titled **Harness could not start** explains that the app will close and asks the user to try opening it again. Raw SQLite codes/stack text must not appear in the dialog. The application log must retain the original `SQLITE_BUSY` diagnosis.
- [x] Dismiss the dialog. Confirm the owned app exits through normal cleanup and leaves no owned context worker/process running. No blank/background-only app should remain.
- [x] Release the helper transaction (`ROLLBACK`) and close it. Launch the app again on that profile; confirm normal startup and a usable window. Close the app and remove the owned fixture.

Expected: one visible explanation before quitting, orderly shutdown, and successful startup after the lock is released. The compiled entrypoint check already proves the real native error reaches the dialog API and normal quit/cleanup path with Electron UI/service boundaries isolated; it does not prove a human saw the native dialog.

Why deferred: the worker has no authority to open/control a local Mac desktop, and Harness cannot be controlled with Computer Use. This is a visual/full-desktop acceptance boundary, not a database, unit-test or CLI blocker. No Windows health/outage claim is made. The queue's full suite and independent review are separate verifier-owned checks, not live-test deferrals.

## Evidence run — 2026-11-14 (Plan Queue worker, this Mac, James approved the launch)

Setup: built `dist/main` in the queue worktree (`npm run build:main`, exit 0); own renderer `ng serve --port 4577` (port 4567 was held by another checkout's server, left alone); app started as the Electron binary with `--no-sandbox --disable-gpu --remote-debugging-port=9634`, `PORT=4577`, `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-17d86f4d`, no smoke flags. (The plain `npm run dev` / `npx electron .` route was not used: the dev server on 4567 is not ours and `npx electron` dies inside the Harness signal fence.) Focus emulation was on before every DOM read (`document.hidden=false`).

### Check 1 — PASS (all four items)
- Cold launch: window `Harness` at `/setup` (fresh-profile first-run screen "What should this Mac do?", the Work pill and usage chips render). No startup error. Only log ERROR: `Thin-client WebSocket … EADDRINUSE 127.0.0.1:4880` — port held by James's installed Harness (pid 32446); non-fatal optional step, environmental, not a defect.
- Context worker: `Context worker started`; `rlmGetStorageStats` over the real IPC returned `success: true` with `residency.processRole: "context-worker"` (the answer came from the worker process).
- Migration metadata read read-only from the profile: conversation-ledger 8 rows, loop-mode 39 rows, rlm `_migrations` 82 rows (names, checksums, timestamps), all one row per migration. Cold-launch dump sha256 `f05962135354ee6feba660796ff5a5545ba0e52ce361b44065f587cb4325a969`.
- Closed with CDP `Browser.close`; log `Cleanup complete { phaseCount: 8, incompletePhaseCount: 0 }`, no leftover process. Warm launch on the same profile: same window, worker answers again, migration dump sha256 identical to cold (`diff` empty); no `SQLITE_BUSY`/migration/journal messages in either log. Closed the same way (`Cleanup complete`), profile deleted.

### Check 2 — PARTIAL (visible dialog and dismissal NOT proven)
- Done: fresh profile, helper (copied verbatim from the steps above) printed `Owned fixture lock acquired` holding `BEGIN EXCLUSIVE` on `rlm/rlm.db` in DELETE journal mode. App launched on that profile.
- Done: the app log keeps the original diagnosis: `Failed to initialize: Work controls … SqliteError: database is locked`, `code: 'SQLITE_BUSY'` (from `enableRlmWal`), then `Harness startup failed … database is locked` and `Shutdown trigger observed { source: 'startup-failed' }` at 08:03:28Z (4 `SQLITE_BUSY` occurrences, context worker also crashed on it and ended `staying degraded`). No window was ever created.
- Observed, not a dialog sighting: the process stayed alive and ignored SIGTERM for over a minute after the failure while its event loop kept running timers, which is how a blocking native message box behaves. Computer Use listed one 4x4 window for that pid. `screencapture` returns a black image here (no screen-recording permission for the shell), and the Computer Use grant for the app (requests grant_baudkne4nj, grant_rodu8to4xa, grant_fvpfbha69b, each 60 s) stayed `pending` with nobody to approve. I did not send keystrokes around the grant system.
- Not done: seeing the title/wording **Harness could not start** (and absence of SQLite text) on screen; clicking it away and watching the app quit through normal cleanup. I released the helper (SIGINT, exited) and force-killed the blocked process (SIGKILL, so no `Cleanup complete` for that run; this is not evidence of orderly shutdown). No owned process remained.
- Done: relaunch on the same profile with the lock released: window rendered, `rlmGetStorageStats` success, no `SQLITE_BUSY`/`startup failed`; closed normally (`Cleanup complete`); profile and fixture deleted, `ng serve` on 4577 stopped.

Remaining action for check 2 (needs a person or an approved Computer Use grant): rerun steps 2 and 3 with someone at the screen, or approve the Computer Use grant for the throwaway Electron process when the request appears, then read the dialog text and click OK. Expected: dialog titled/worded as above with no SQLite text, app then exits with `Cleanup complete`, no context worker left. Why only a human/approval: native OS dialog not visible to the worker without that grant.

## Evidence run — 2026-12-07 (Plan Queue worker; Windows PC desktop, not this Mac)

Why Windows: the Mac run could not see the native dialog (no screen permission, Computer Use grant never approved), and this Mac is off-limits to this worker without a fresh yes. The Windows PC copy (`dev-app.js start --windows`) runs on a real interactive Windows desktop where the dialog can be read without a grant. No Mac desktop or browser was opened.

Setup: `dev-app.js start --windows --port 9729` built this queue worktree on the PC. In a separate owned folder (`…\.aio-devapps\lt-134b3891\profile`, not the copy's own data) I ran the lock helper from check 2 unchanged apart from reading the repo path from an environment variable (Electron-as-Node, `journal_mode = DELETE`, `BEGIN EXCLUSIVE` on `rlm/rlm.db`; it printed `Owned fixture lock acquired`), then launched the copy's `electron.exe` on that profile with `AIO_DEV_USER_DATA_PATH` only (no smoke or live-test flags, no debugging port).

### Check 2, item "Launch … confirm a native dialog" — PASS on Windows
- About 35 s after launch the app process (pid 27932) had one visible top-level window, class `#32770` (the Windows task dialog), no Harness main window. Read through Windows UI Automation (`System.Windows.Automation`, the accessibility tree, no keystrokes): window name `Error`, main instruction text `Harness could not start`, body text `Harness could not finish starting and will close. Try opening Harness again. If it still will not open, check the application logs for details.`, one `OK` button. That matches `handleStartupFailure` in `src/main/index.ts`. No SQLite code or stack text is in the dialog. (`Error` is the window frame title Electron gives every `dialog.showErrorBox` on Windows; the heading is the title argument.) The process answered as responding and was blocked in the dialog until dismissed.
- `app.log` (copied here redacted): `Failed to initialize: Work controls` → `SqliteError: database is locked` (stack via `Database.pragma`), then `Harness startup failed` with the same error, then `Shutdown trigger observed { source: 'startup-failed' }`. Difference from the Mac run: on Windows the structured JSON log has the message `database is locked` but no `SQLITE_BUSY` string anywhere (0 matches); the Mac log showed `code: 'SQLITE_BUSY'`. The diagnosis is retained, the code field is not in this log format. Not filed as a defect: the check's intent (original lock error retained for diagnosis) holds, but a reader should know the literal string is missing on Windows.

### Check 2, item "Dismiss the dialog" — PASS on Windows
- Before the click the process tree was the app plus one child (pid 604); the context worker had not been started (it was the first thing to fail). I sent a click to the `OK` button at 19:48:53Z. The process was gone within 3 s, exit code 0.
- `shutdown.ndjson` in the profile: `shutdown-trigger` (startup-failed) 19:48:03Z → `before-quit` 19:48:53Z (the click; the 50 s gap is the dialog waiting) with `windowCount: 0` → `cleanup-finished` → `will-quit` → `process-exit { code: 0 }` → `quit`. That is the normal quit/cleanup path. After exit no process had that pid as its parent and none named the owned profile; no blank window remained.
- There is no `Cleanup complete` line in the Windows `app.log` (0 matches); the shutdown record above is the evidence of cleanup, not that line.

### Cleanup
Helper killed after checking its command line named my folder (gone confirmed); my profile folder, helper files and scripts deleted from the PC; the 9729 copy stopped (`dev-app.js stop`, confirmed). Not repeated: the relaunch-after-release item already passed on the Mac and was not re-run here.

### What is still not proven
The macOS native alert (the platform the check text assumed) has still not been seen by a person or by Computer Use. The code path is the same `dialog.showErrorBox` call, so the Windows result is strong evidence of behaviour, not of macOS rendering. A person at a Mac can close this last gap in about a minute by following check 2 on a Mac and reading the alert.

## Evidence run — 2026-12-12 (Plan Queue worker, no app started)

Every box in this file was already ticked, so there was no open check to run and no dev app was started (nothing to stop). Re-read the code instead of re-running the desktop checks:

- `handleStartupFailure` in `src/main/index.ts` still calls `dialog.showErrorBox('Harness could not start', 'Harness could not finish starting and will close. Try opening Harness again. If it still will not open, check the application logs for details.')` and then `app.quit()` from a `finally`. The wording is identical to what was read off the Windows desktop on 2026-12-07. `npx vitest run src/main/app/initialization-failure.spec.ts`: 5 of 5 pass (exit 0).
- The remaining gap (the macOS alert seen on screen) still cannot be closed by an agent. `showErrorBox` is not one of the message boxes the live-test copy wraps (`src/main/app/live-test-message-boxes.ts` wraps only `dialog.showMessageBox`), and it blocks the main process, so `liveTestNativeUi` cannot list or read it. The capability-repair runbook records that Screen Recording and Accessibility are not granted on the test Mac (11 Dec 2026), and this Mac is off-limits to this worker without a fresh yes. Nothing was attempted on this Mac.
- Not a defect and not a failed check: the check's wording is met on Windows and the code path is the same call on macOS. A person at a Mac can still confirm the macOS alert in about a minute by following check 2 there.
