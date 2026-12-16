# Plan: live tests run their Harness copy on the test Mac

## Status

Done and verified on 13 November 2026. Four independent reviews: the first two failed and every finding was fixed;
the third passed, and its recommended fixes were made and passed a fourth. James asked for live tests to be the first
thing moved off his Mac ("the livetests are the most important to offload").
Done: steps 1 to 6. Already in use: a real live-test queue job (port 9599) started its copy on the test Mac at 20:31
by following the runbook, before any Harness restart. What still needs the rebuilt app is in the
[live checks](/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-11-13-livetests-on-test-mac_plan_livetest.md).
Decisions: the agent stays here and only the Harness copy moves; the test Mac is the first Mac in the remote checks
config; Harness there is opened through the app launcher so it can read the keychain; a check that needs something
only this Mac has may still start here and says why.
Not covered: work-finding's live tests, and AI tools other than Claude on the test Mac (see "Not in this plan").

## In plain English

A live-test job opens a full copy of Harness to test: it builds the code, starts a web server for the screens and runs
the app, all on this Mac. Several jobs at once put four or five Harness copies in the Dock and kept the Mac at about
30 jobs' worth of load on 18 cores (13 November, 18:55).

Now the job types one command. The command sends the job's code to the test Mac, builds and starts the Harness copy
there, and connects it back so the agent drives it exactly as before, over the same port number. The agent's own
thinking stays here; it is light. The heavy part (install, build, the screens' web server, the app) runs on the test
Mac. Measured: a start takes about 1½ minutes (about 10 the first time after a package change) and uses about 5
seconds of this Mac's processor time; running it again with the same files rejoins the copy in about 8 seconds.

## Why this shape

- **Whole jobs on another computer** is a 9,400-line branch (`queue/2026-11-08-plan-queue-jobs-on-3a27a3`) that has not
  landed, has never run for real, targets the Windows PC, and leaves live-test jobs out on purpose because they run the
  app here. Waiting for it would not help James this week.
- **Only the app moves** needs no Plan Queue change beyond one line of the worker's instructions: the command runs from
  the main checkout's copy, so it works from any worktree, including ones made before it existed.
- **The app launcher, not SSH, opens Harness there.** A program started over SSH can't read the test Mac's login
  keychain, so every AI tool looked signed out. Opened with `open`, the copy saw Claude as ready.

## Steps

- [x] 1. `scripts/remote-checks/remote-run.sh`: `devapp-start`, `devapp-job`, `devapp-install`, `devapp-serve`,
  `devapp-hold`, `devapp-stop`, `devapp-shell`, `devapp-status`. One install per lock file shared by every copy, a
  checkout per copy, `build:main`, the screens built once (development configuration, so `window.ng` is there) and
  served with an `index.html` fallback, Harness opened with the job's data folder and debugging port and the heap flag
  (without it Harness restarts itself under another process id). Ready once the window exists. At most 3 copies;
  each stops after 4 hours.
- [x] 2. `scripts/remote-checks/dev-app.js`: `start --port --data`, `stop --port`, `shell --port`, `status`. Sends the
  code through the existing snapshot route (`sendScript` now shared with `run-remote.js`), joins a copy already
  starting or running from the same files, then holds a tunnel from this Mac's port to the test Mac's that closes when
  the copy stops. Writes a `dev-app` line to the run log. Exits 75 (start here) or 69 (`Not run`) by the config's
  `useThisMac`, as the test runs do.
- [x] 3. The screens' server lives inside `remote-run.sh` (`devapp-serve`), not in a file of its own: an older
  worktree's snapshot didn't have the file, and its first real start failed for that reason.
- [x] 4. Runbook section 3, the live-test worker prompt (`plan-queue-prompts.ts`) and `docs/testing.md` say to use the
  command; the old recipe stays only for checks that need this Mac, with the reason recorded.
- [x] 5. Specs: `scripts/remote-checks/dev-app.spec.ts` (start, join state, busy, unreachable, paused, not set up,
  Linux-only, build failure, tunnel failure, outside Harness, stop, far-side refusals, the screens' server) and the
  prompt text in `plan-queue-prompts.spec.ts`.
- [x] 6. By hand on 13 November: started from the main checkout and from
  `.worktrees/queue/2026-10-27-codex-goal-followin-19d0c0`; drove it over CDP from here (focus emulation, a screenshot,
  `getStartupCapabilities`); rejoined; stopped; no Electron, tunnel or hold process left on either Mac.
  The real queue job: see the live checks.

## Not in this plan

- work-finding's live tests: they run its own apps and a Postgres database, not Harness. A separate step can send its
  integration tests through the same route once a recipe for them exists.
- Moving the agent sessions themselves (the parked branch above).
- Other AI tools on the test Mac: only Claude is installed and signed in there. Installing and signing in Codex and
  the rest is James's call.

## Checks

- `npm run checks`: all seven passed on the Windows PC (last run after the final fixes: lint and `typecheck:spec`).
- `npm run test:quiet`: 47,329 passed (Windows PC, 13 November, before the last small fixes, which the targeted run
  below covers).
- Targeted on the PC: `dev-app.spec.ts`, `plan-queue-prompts.spec.ts`, `prompt-budgets.spec.ts`: 108 passed; the
  queue coordinator specs: 110 passed.
- By hand on the test Mac: start, rejoin (8 s), a port held by another live test refused, the same data folder moved
  to a new port, a job killed outright then tidied, `shell` with a background process returning at once, stop; nothing
  left on either Mac each time.
