# Live checks: live tests run their Harness copy on the test Mac

Plan: [2026-11-13-livetests-on-test-mac_plan_completed.md](/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-11-13-livetests-on-test-mac_plan_completed.md)
(completed).

**Before you start:** Harness must be rebuilt and restarted with this change, because the live-test worker's
instructions are compiled into the app. Don't restart Harness while James has live sessions; ask him for a moment.
The test Mac (`ct-test-mac`) must be connected and not paused on the Computers page.

**If a check fails:** a reproduced defect goes into `docs/plans/livetest-remediation-register.md` as a new `LT-NNN`
item (run `node scripts/next-lt-id.mjs`, recheck before adding the row). Read
`docs/plans/livetest-campaign-runbook.md` before running a campaign.

## 1. A real live-test queue job runs its Harness copy on the test Mac

- **Why deferred:** the worker prompt change only reaches queue jobs from a rebuilt, restarted Harness.
- **Steps:** start a Plan Queue run with one `*_livetest.md` document whose checks need the dev app and only Claude.
  While its worker runs, check the Dock on this Mac and `node scripts/remote-checks/dev-app.js status` here.
- **Expected:** no extra Harness icon appears in this Mac's Dock; `status` lists the job's port as `ready` on the
  test Mac; `~/.ai-orchestrator/remote-checks/runs.jsonl` has a `"kind":"dev-app"` line with `"ranOn":"ct-test-mac"`;
  the job's evidence was taken against `http://127.0.0.1:<its port>`; when the job finishes, `status` shows no copy
  and nothing answers on its port here.

## 2. This Mac's load stays down with several live-test jobs

- **Why deferred:** needs real queue jobs running at once after the restart.
- **Steps:** with two or three live-test jobs running, sample this Mac with `list_host_processes` a few times over 10
  minutes.
- **Expected:** no `Electron` copies of Harness or `ng` processes started by queue workers on this Mac (except a job
  whose evidence says it needed this Mac, with the reason), and the test Mac holds at most three copies.

## Evidence run — 2026-12-07 (queue job 73c76356, started 23:47 UTC, sampled to 00:01 UTC on 8 December)

**Vehicle.** This run is itself a real live-test queue job: one `*_livetest.md`, a worker started by the installed Harness
whose prompt already carried the `dev-app.js start --port 9577 --data /tmp/aio-lt-queue-73c76356` instruction (so the
installed Harness has the change). Its checks need only the dev app, not a signed-in AI tool.

### 1. A real live-test queue job runs its Harness copy on the test Mac: PASS (Dock read from the process list)

- `dev-app.js start` printed `computer":"ct-test-mac"`, `[dev app] ready on port 9577` and
  `Harness is running on the test Mac, reached here at http://127.0.0.1:9577`.
- `dev-app.js status` at 23:48 listed `port 9577: ready, data in /tmp/aio-lt-queue-73c76356` under "On the test Mac".
- `~/.ai-orchestrator/remote-checks/runs.jsonl` gained `{"at":"2026-12-07T23:47:52.393Z","project":"ai-orchestrator","kind":"dev-app",...,"ranOn":"ct-test-mac","waitedMs":0,"tookMs":103424,"exitCode":0,"fellBackBecause":null}`.
- Evidence was taken against `http://127.0.0.1:9577`: `/json/version` answered `Chrome/148... Harness(Dev)/0.1.0`, `/json/list`
  gave a `Harness` page at `localhost:59127/setup`; `dev-app.js shell --port 9577 'hostname'` returned
  `CTs-MacBook-Pro.local` and `$AIO_DEV_USER_DATA_PATH` was `/tmp/aio-lt-queue-73c76356`. Here, the port was an `ssh`
  listener (`lsof -iTCP:9577`: command `ssh`, `127.0.0.1:9577 LISTEN`), i.e. a tunnel, not a local Electron.
- No extra Harness icon on this Mac: a Dock can't be read from a sandboxed worker, so I used `list_host_processes`
  (`nameFilter` Electron) at 23:48 right after the copy was ready. Every Electron on this Mac was older than this job
  (22 h, 14 h, 4 to 5 days; none started by my worker) and none had a working folder in this job's worktree.
- After `stop --port 9577` ("stopped the Harness copy on port 9577"): `status` no longer listed 9577; `curl
  http://127.0.0.1:9577/json/version` returned nothing; `lsof -iTCP:9577 -sTCP:LISTEN` returned nothing.

### 2. This Mac's load stays down with several live-test jobs: PASS, with one explained exception

Samples (`list_host_processes`, filters Electron and `ng`, plus `dev-app.js status`) at about 23:48, 23:52, 23:54, 23:58
and 00:01, so over 13 minutes. At 23:48 three live-test copies were on the test Mac at once (mine 9577, 9644, 9792),
which is the limit and was never exceeded; at 23:58 two (9644, 9792 rebuilding); at 00:01 one.

- This Mac, 23:48: no queue-started Electron. An `ng` (pids 86563 and its parents) was present, but its working folder
  was `/private/tmp/app-studio-fresh-eyes-.../recipe-box-meal-planner`, an app-studio job, not a live-test worker.
- This Mac, 23:52 and 23:54: an `ng` (pid 8927) and, by 23:54, an Electron (pid 28255 with children, listening on 9509,
  profile `/tmp/aio-lt-queue-01214a4e`), both with their working folder in the worktree of another live-test job,
  `.worktrees/queue/2026-11-12-usage-burn-followup-214a4e`. This is the exception the expectation allows: that job's
  own evidence (`2026-11-12-usage-burn-followups_livetest.md`, "Evidence run — 2026-12-07", Vehicle) says the test Mac
  copy reported "Claude isn't signed in", so it was stopped and a local dev app was used, with the reason given.
- This Mac, 23:58 and 00:01: that Electron and the `ng` were gone; only the long-running non-queue Electrons remained.
- Load on this Mac was 45 to 119 (5-minute average) during the window, from many unrelated jobs and checks
  (headless Chrome, test runs), not from live-test Electron/`ng` copies; it fell to 15 (1-minute) by 00:01.

**Limits of this evidence (not hidden):** the Dock was inferred from processes, not seen; only three live-test jobs
overlapped and for part of the window; no defect was reproduced, so nothing was added to the remediation register.
Cleanup: the dev app was stopped; its data folder `/tmp/aio-lt-queue-73c76356` stays on the test Mac under `/tmp`
(cleared on that Mac's restart; the same `--data` can't be removed through `shell` once the copy is stopped).
