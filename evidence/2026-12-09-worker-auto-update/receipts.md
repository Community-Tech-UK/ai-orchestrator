# Worker auto-update live test, 2026-12-09 (UTC)

## Check 2: maintenance window on windows-pc (approved by James)

- Script `pc-check2-maintenance.ps1` ran from its own one-shot scheduled task (outside the worker's process tree, so stopping the worker could not stop it). Log: `pc-check2-maintenance.log`.
- 20:16:33 before: task `AI Orchestrator Worker` Running, Enabled, RunLevel Limited, user `shutu`; deployed launcher 41 lines, last written 2026-09-06 10:04:17, line 37 `git pull --ff-only`.
- 20:16:33.758 `Disable-ScheduledTask` failed: `Access is denied.` Nothing after it changed: task still Running/Enabled, launcher unchanged, worker never stopped (heartbeat `startedAt` unchanged). The script's `finally` block tried Enable (also `Access is denied`, harmless) and Start (no effect on an already-running task), then deleted its own temporary task (confirmed: `schtasks /Query` says the file cannot be found).
- Why: read-only diagnostic: `whoami` is `9950x3d\shutu`, Medium integrity, not in Administrators; the local Administrators group is `Administrator` and `CTAdmin`; the task exports as Author-less, UserId `shutu`, RunLevel `LeastPrivilege`. A standard user cannot change a task that an administrator registered. This is an elevation/identity step, not a missing installer: the PC checkout has the installer and a template with no `git pull`.
- The installer was not run. Its own guard refuses to run while the keep-alive task is running or enabled.

## Check 5: broken commit, on a disposable real worker (not the PC)

Scratch only, inside this worktree's ignored `_scratch/`, all deleted afterwards: a bare git repository standing in for the remote, a clone of this repo as the worker's checkout (shared `node_modules` linked in), the production worker bundle (`npm run build:worker-agent`) started as `node dist/worker-agent/index.js --supervise` with its own home. No real remote, branch or live node was touched. The worker could not reach any coordinator (none exists), so "node still connected" was not tested.

- Baseline `863aa0fb`, "Automatic updates are on" 20:30:00.
- A commit adding a syntax error to `src/worker-agent/worker-config.ts` was pushed to the scratch remote (`ba29b706`).
- Run 1 (`run1-*`): update tried at 20:28:30, build failed, HEAD rolled back, marker written. The recorded reason was `node:net:2368`. Cause (`run1-cause-long-tmpdir.log`): my scratch `TMPDIR` made a socket path too long for macOS, so the build died before reaching the error. A harness fault, not an updater fault.
- Run 2 (`run2-*`), short `TMPDIR`, same commit: 20:37:30.671 `Updating worker {from 863aa0fb to ba29b706}`; 20:37:31.097 `Update failed; the running worker is unchanged ... reason: build failed (exit 1): ✘ [ERROR] Unexpected ";"`. Afterwards: checkout HEAD back at `863aa0fb`; `.auto-update-failed` = `{"commit":"ba29b706...","reason":"build failed (exit 1): ✘ [ERROR] Unexpected \";\"","retryAfter":...}`; live bundle file unchanged since its 20:20:34 build; supervisor and worker processes both alive with the same pids; zero supervisor restarts.
- Step 3 (push a fix, marker disappears, update proceeds) was NOT run: the push command was refused by the permission layer and I did not re-word it to get around that.
