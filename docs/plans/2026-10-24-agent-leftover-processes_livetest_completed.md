# AIO stops programs that agents leave running — Live Test

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. Per-check evidence
> stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [2026-10-24-agent-leftover-processes_plan_completed.md](2026-10-24-agent-leftover-processes_plan_completed.md)

**Prerequisites:**

- Harness rebuilt from this checkout and restarted by James. Never restart Harness while sessions are
  live.
- The setting **Programs agents leave running** (Settings › Memory) is at its default, "Stop runaway
  ones, report the rest", unless a step says otherwise.
- Why these cannot run in-loop: the agent sandbox blocks `ps`, so the real `ps` path of the sweeper
  only runs inside the unsandboxed Harness main process. The same mechanics were proven in-loop with
  real processes and a libproc stand-in for `ps` (`_scratch/proc-cleanup/real-replay.ts`), and
  `leftover-process-sweeper.real.spec.ts` runs them against real `ps` wherever `ps` is usable.
- Never use real CPU stress. CPU-hog checks use a CPU-light stand-in, as described in each step.

Open: 0 of 6. LS-1, LS-2 and LS-5 passed on 2026-11-14 on a dev app on the test Mac; LS-3 (Codex and OpenCode), LS-4 and LS-6 (real Plan Queue runs) passed on 2026-12-07 on a dev app on the test Mac, which now has Codex, OpenCode and Cursor installed (see the 2026-12-07 evidence section).

## LS-1 The real `ps` table parses on macOS

Steps: after the restart, open `~/Library/Application Support/Harness/logs/app.log` and search for
`LeftoverProcessSweeper`. Expected: no "Leftover process check failed" warning in the first 5 minutes.
In particular, there must be no parse failure from the `time` column, whose BSD format (`MMM:SS.ss`)
was implemented from documentation, not seen locally. Also record the `rows` and `costMs` from the
`Leftover process table read` line. Expected: `costMs` well under 500. If it is not, open an LT item
for back-off. Status: PASSED 2026-11-14 on a rebuilt dev app on the test Mac (1,828 of 1,828 `ps` rows parsed, first read `costMs` 86 to 93, no failure warning). The earlier cost failure (LT-1119, busy Mac) has its back-off fix in this worktree. The test Mac was loaded, not quiet, and no read was slow, so the back-off itself was never triggered live (specs only).

## LS-2 Leftovers from earlier sessions are reported, not stopped

Steps: leave Harness running for 65 minutes after the restart. Expected: one notice titled "Leftover
programs from agent sessions" lists programs such as the Java server, Postgres, Node and rtk found on
24 October, if they are still running. It describes them as "started by a session that Harness no
longer has open", with their process numbers and the Activity Monitor hint. None of them is stopped.
A second notice for the same programs does not appear. Status: PASSED 2026-11-14 with a stand-in program (the 24 October programs are gone): one notice at 61 minutes, in the in-app Notifications list with the required title and wording, nothing stopped, no repeat. The on-screen banner itself was not looked at (the list record says `delivery: "desktop"`). Earlier packaged-app log evidence from 2026-11-11 is kept below.

## LS-3 An exited tool command's background `sleep` is attributed on each provider

Steps: in a new session on each of Claude, Codex and OpenCode, ask the agent to run exactly
`sleep 900 > /dev/null 2>&1 & echo $!` and stop. Note the PID. In any session, call
`list_host_processes` with `leftoverOnly: true`. Expected: is the noted PID listed? With today's tool,
which is marker-only, a `sleep` is not listed; that is expected and not a defect. Then wait one
minute and check app.log for no sweeper error. Finally ask an agent to call `stop_leftover_processes`
on those PIDs, or kill them yourself. Status: PASSED 2026-12-07. Claude half done twice (2026-11-11, and 2026-11-14 inside a real Harness session on the test Mac); Codex and OpenCode run on 2026-12-07 on the test Mac (Codex ends the program itself when its command ends, OpenCode leaves it running and it is attributed by recorded process group; neither is listed by the marker-only tool, as expected; no sweeper error).

Note: the lineage attribution itself is not exposed by `list_host_processes`. LS-4 is the observable
check.

## LS-4 Worktree removal stops a leftover

Steps: run a small plan-queue item whose plan asks the agent to run
`sleep 900 > /dev/null 2>&1 & echo $!` inside its worktree and then finish. Let the item land.
Expected: app.log shows "Stopped leftover programs before removing a worktree", and the noted PID is
gone (`kill -0 <pid>` fails). Status: the mechanism passed on real processes on 2026-11-14 (the removal function stopped the `sleep` whose group was recorded, and left the instant one), PASSED 2026-12-07 with a real Plan Queue item on the test Mac (OpenCode worker, Codex checker): `Stopped leftover programs before removing a worktree`, `stopped: 1`, and the `sleep` was gone. The 81757 observation on the installed app was not used.

## LS-5 A CPU hog from an ended session is stopped (stand-in, no stress)

Steps: this needs a temporary threshold, so do it only in a dev build. Set
`CPU_HOG_CORES = 0.0001` and `CPU_WINDOW_SEC = 120` in `leftover-process-sweeper.ts`, rebuild, and
start a session. Ask it to run `sh -c 'while sleep 0.01; do :; done' > /dev/null 2>&1 & echo $!`,
then close the session. Expected: within about 3 minutes a notice says it stopped one program, and the
PID is gone. Revert the constants afterwards. Status: PASSED 2026-11-14 on the test Mac with the two constants lowered in a dev build, then reverted.

## LS-6 Settings control

Steps: in Settings › Memory, find **Programs agents leave running**. Switch it to "Do nothing" and
repeat LS-4. Expected: no "Stopped leftover programs" line, and the `sleep` survives (kill it by hand
afterwards). Switch it back to the default. Also confirm
`$AIO_MCP settings set leftoverProcessCleanup notify` is accepted. Status: control, options and CLI passed 2026-11-11; "Do nothing" with the removal function passed 2026-11-14 (nothing stopped, where the default stopped two in the same folder). PASSED 2026-12-07: the same check through a real Plan Queue removal with "Do nothing" printed no stop line and the `sleep` survived the landing (killed by hand); the setting was put back to the default.

## Evidence run — 2026-11-11 (Plan Queue livetest worker, item 66d7a685)

**How this run was done, and its limit.** The agent sandbox blocks `ps` (`spawn EPERM`), so the dev app built from this
worktree (isolated profile `/tmp/aio-lt-queue-a4ff3794`, port 9648, focus emulation on) could not run the sweeper: it logged
`Leftover process check failed: spawn EPERM` on every tick. Launching it through `open` from the sandbox did nothing. The dev
app was therefore used only for the Settings screen (LS-6). The sweeper's real behaviour was read from the **installed
Harness** (`/Applications/Harness.app`, installed 2026-11-11 08:39; its app bundle contains the strings "Stopped leftover
programs before removing a worktree" and "Stopped leftovers in a folder being removed"), which has run the sweeper on the real
`ps` since 10 November. Its logs are the production `app.log` series. Packaged-app runs, from `shutdown.ndjson` (all
`isPackaged: true`): quit 10 Nov 18:50:34Z, quit 10 Nov 20:11:37Z, quit 11 Nov 08:51:07Z; the current run started 08:51Z. Log lines
carry no app identity, so a line is attributed to the installed app only where the run window and the real-`ps` result make
that sure (a sandboxed dev app can only produce `spawn EPERM`). Host load during the run: 22 to 348 on 18 cores.

### LS-1 — real `ps` table on macOS: parse passes, cost criterion fails

- No parse failure. `parseProcessTable` skips a row it cannot parse instead of throwing, so the absence of an error proves
  little by itself. The better evidence is that the sweeper's `rows` track the real table: the table read at 22:30:48Z logged
  `rows: 1691`; `list_host_processes` (a separate parser) counted 1,668 to 1,712 programs in the same ten minutes. Row counts
  across all 720 logged reads ran 1,093 to 2,487, consistent with the machine's process count.
- Non-parse failures: 16 warnings `Command failed: ps -A -ww -o pid=,ppid=,pgid=,uid=,etime=,time=,command=`, 10 Nov
  21:19Z to 11 Nov 05:47Z. None names a parse problem. The reason for the failure is not logged. `PS_TIMEOUT_MS` is 10 s
  (`host-process-inspector.ts:26`) and the slowest logged read was 8.3 s, so a timeout fits; this was not tested.
- `costMs` (logged only for a run's first read or one over 500 ms): 720 lines, min 255, median 1,229, p90 3,043, max 8,318,
  and a 9,134 ms read at 22:48Z during this run. Only 3 of 720 were under 500 ms. The criterion ("well under 500") is not met on
  this machine, though it was heavily loaded; a quiet-machine figure is still missing. Filed as **LT-1119** (first filed as LT-1018; renumbered 2026-11-14 because main used LT-1018 for an unrelated cost-event defect) (no back-off on
  slow or failing reads; also 4,012 identical `spawn EPERM` warnings).

### LS-2 — leftovers from earlier sessions are reported, not stopped: open (log evidence only; the desktop notice was not observed)

- Run started 11 Nov 08:51Z. At 10:18:52Z (87 minutes in) one `Leftover programs` entry listed 15 programs in
  `reportedUnknown` (mcp-atlassian x11, static-server, serve, adb), i.e. "started by a session that Harness no longer has
  open". Nothing was stopped: `stoppedHogs` and `stoppedEnded` were empty, and at 22:2xZ those leftovers (for example
  pids 299, 16410, 20342, 43052, 68085) were still running and listed as `stoppable: true` by `list_host_processes`.
- No repeat notice in any packaged-app run. Across the four run windows, 8, 1, 8 and 5 notices covered 47, 26, 9 and 20 distinct
  programs with 0 repeated pids in a window. The same programs reappear only in a later run (a restart resets the
  per-run "already reported" memory), for example about 25 programs reported at 18:25Z and again at 19:52Z on 10 Nov, with a restart
  at 18:50Z between them.
- **Still required:** observe the on-screen desktop notice (or its record in the in-app Notifications list), titled "Leftover programs from agent sessions", with the Activity Monitor sentence. Not observed: the on-screen desktop notice, its title and the Activity Monitor sentence. `NotificationService.notify`
  can also retain a record as `quiet-hours`, `cooldown-suppressed` or `fingerprint-suppressed` instead of showing it
  (`notification-service.ts`). The wording is read from `report()` in `leftover-process-sweeper.ts`. The programs found on
  24 October (Java, Postgres, Node, rtk) were not in the list: they are no longer running.
- The `app.log` text says "reportedUnknown", not the quoted notice words; the doc's "such as the Java server, Postgres" was
  the 24 October set, not today's.

### LS-3 — a `sleep` left by an exited tool command (Claude only)

- Exact command run from this Claude session's tool, 22:45Z: `sleep 900 > /dev/null 2>&1 & echo $!` gave pid 59510 (tool
  shell 59486). `list_host_processes` (22:46Z) showed it as `parentPid 1`, `leftover: false`, "was not started by a Harness
  session": not listed as a leftover, which is the expected marker-only result. No sweeper error other than the
  sandboxed dev app's `spawn EPERM` appeared in `app.log` 22:44Z to 22:50Z. Killed with `kill`; `kill -0` then reported no such process.
- **Finding (not a filed defect; the spec chose it, `..._spec_completed.md` line 24):** the 10-second lineage tick does not
  see a tool shell that exits at once. Measured twice with `process-lineage.json` (the file the sweeper writes): a shell that
  stayed alive 25 s (`sleep 901 ... & echo $!; sleep 25`) had its process group recorded under this session within 75 s
  (key 60366, then 91036); the instant command's group was not recorded (59486, then 90561 absent after 80 s). So the
  literal LS-3/LS-4 command is not attributed on Claude, for an Apple binary such as `sleep` whose environment macOS hides.
  Programs whose environment is visible (node, java, postgres, mcp-atlassian) are attributed by the marker either way.
- Not done: Codex and OpenCode. `create_automation` refused both ("Cannot raise scheduled job model ... above the calling
  session"), and starting them by another route would have meant going around that limit. A Claude automation session (id
  `c2qoady1u`) ran but ended its turn in 14 s (status `busy` at 22:36:34Z, `idle` 22:36:48Z) and left no `sleep`; its
  conversation could not be read (`read_session` not allowed), so why is unknown. The automation was deleted; its idle session
  is still open in the installed app (see "Left behind").

### LS-4 — worktree removal stops a leftover: mechanism passed on real removals; `sleep` form pending

- `Stopped leftover programs before removing a worktree` appears for 12 real Plan Queue removals (14 programs stopped in all) between 10 Nov 17:53Z and 11 Nov
  21:39Z (item ids in `app.log`; for example `cb8d502b...` stopped 1, `c016c329...` stopped 2, `be7eb420...` stopped 1), each paired with
  `Stopped leftovers in a folder being removed` and `Stopping a leftover program`. The stopped programs were all
  `mcp-atlassian`. All 14 pids (22429, 14906, 62703, 90605, 97590, 11460, 77610, 6572, 3830, 43171, 19352, 62527, 55193,
  40746) now report no such process (`kill -0`, ESRCH, distinguished from EPERM); a reused pid cannot be ruled out.
- No `sleep` or other Apple binary appears in any of those lines, so the lineage route in a real removal is unproven.
- **Pending observation, for whoever reads this after the item ends.** Two `sleep` programs were started with the worktree
  as their folder, from this session: pid 90573 (instant command, `sleep 5400`) and pid 91047 (shell kept alive 25 s,
  `sleep 5401`, group recorded as 91036). When this queue item's worktree
  `.worktrees/queue/2026-10-24-agent-leftover-proc-ff3794` is removed, `app.log` should show `Stopped leftover programs before
  removing a worktree` for item `66d7a685-72c9-4bde-9589-3692a4ff3794` with `stopped` of at least 1, and 91047 should be
  gone. By the lineage result above, 90573 is expected to survive (it dies by itself after 90 minutes). If 91047 is
  also still there, that is a defect to file.

### LS-5 — CPU hog stand-in: not run

Needs a dev build with `CPU_HOG_CORES` and `CPU_WINDOW_SEC` lowered and a `ps` that works. The sandbox that this worker runs in blocks `ps` for every
program it starts, including a dev app, so the sweeper cannot run there (shown above). Nothing was changed in
`leftover-process-sweeper.ts`. Left for a run from an unsandboxed shell or by James.

### LS-6 — Settings control: partly passed

- Screen: with the dev app (focus emulation on), the control is under **Settings › Advanced › Storage & buffers**, not under a
  tab called Memory (its category name). Label "Programs agents leave running", default "Stop runaway ones, report the rest"; options
  Stop runaway ones, report the rest / Stop runaway ones and those from finished sessions / Only report them / Do nothing
  (`off`). Setting each value through the select was read back by the app (`getSettings`) as `off`, `notify`,
  `stop-cpu-hogs`. Screenshot kept at `_scratch/lt-evidence/ls6-settings-final.png` in the queue worktree.
- Live app: `$AIO_MCP settings set leftoverProcessCleanup notify` returned `ok` (old `stop-cpu-hogs`, new `notify`), and so did
  `off`; each was read back, and the setting was put back to `stop-cpu-hogs` and read back (the installed app's value at start
  was `stop-cpu-hogs`).
- Not done: with "Do nothing", repeat LS-4 and see the `sleep` survive. That needs a Plan Queue item to be removed in that
  mode, which was not done here (it would land a commit on the base branch).

### Left behind in the installed app, for James

- One idle Claude session from the failed probe (id `c2qoady1u`, working folder `_scratch/lt-leftover-a4ff3794` in the root
  checkout). An agent cannot close a session in the installed app. Close it from the list; the folder is empty and can be deleted.
- Two `sleep` programs (pids 90573 and 91047), both ending by themselves about 90 minutes after they started (around 22:47Z, so about 00:17Z), unless the pending
  observation above stops 91047 first.
- LT-1119 in the remediation register (this worktree).

## Evidence run — 2026-11-12 (second round, same Plan Queue item)

**LT-1119 fixed in source (round 2 finding).** `leftover-process-sweeper.ts` now skips ticks after a slow (over 500 ms) or
failed table read (1 tick, doubling to at most 6) and logs a repeating failure once, then every 30th repeat, or at once when the
message changes. New specs in `leftover-process-sweeper.spec.ts`: slow reads (31 table reads in 5 minutes with the skip
disabled, under 10 with it, back to every tick afterwards) and a repeating failure (3 warnings with the skip disabled; 1, then 2
after the message changes). Both fail with the skip disabled. Checks on this tree: `npm run test:quiet -- src/main/process`
(15 files, 230 tests), `npm run typecheck`, `npm run typecheck:spec`, `npm run lint`, `npx oxlint` on both files and
`npm run check:ts-max-loc`, all exit 0. Not run: `npm run build:main`, `npm run build:renderer` and the full suite (the Mac was at a load of 20 to 350 and the change is
confined to one main-process file and its spec). The installed app does not have this change, so LS-1's
rebuilt-app check is still open. Detail in the register's LT-1119 "As built".

**LS-4 / LS-6 pending observation, refreshed.** The 11 November pids (90573, 91047) have ended (`kill -0`: no such process, at 02:01Z on 12 Nov),
so they can no longer prove anything. New probes, started with this worktree as their folder from this session
(instance `co8xf9jym`), at 02:03Z: pid 89476 (instant command, `sleep 14400`) and pid 89483 (shell kept alive 25 s,
`sleep 14401`; its group 89481 is in `process-lineage.json` under `co8xf9jym`, start 1794448972, read at 02:04Z). The instant
command's group number 89473 appears in the file only under an unrelated older session (`c0s7o21j3`, start 1794443757, about
an hour earlier), a reused number the sweeper's start-time check refuses, so 89476 is expected not to be attributed. Both
sleeps end by themselves at about 06:03Z.
When this queue item's worktree is removed, `app.log` should show `Stopped leftover programs before removing a worktree` for
item `66d7a685-72c9-4bde-9589-3692a4ff3794` with `stopped` of at least 1, and 89483 should be gone while 89476 survives. This
cannot be observed before the item ends, so LS-4 stays open, and LS-6's "Do nothing" half still needs a removal in that mode.

**LS-5** is unchanged: the sandbox blocks `ps` for every program started from this worker, so it needs an unsandboxed shell.

## Evidence run — 2026-11-14 (fourth round, same Plan Queue item)

**Environment.** The dev app was built from this queue worktree and started on the **test Mac** with `dev-app.js start --port 9648
--data /tmp/aio-lt-queue-a4ff3794` (the runbook's route), where `ps` works; this worker's own sandbox still blocks it
(`operation not permitted: ps`). It was started at 05:18:23Z, restarted at 05:28:30Z (LS-2), and rebuilt at 06:36Z with two constants
lowered (LS-5, reverted afterwards; `git diff` on `leftover-process-sweeper.ts` is empty). Focus emulation was on for every CDP call.
The copy can use Claude only (`getStartupCapabilities`: Claude ready; Codex, Antigravity, Cursor not installed; Copilot not signed
in). Test Mac load average 24 to 36 on 10 cores. Its main log is the test Mac's shared `app.log`, which other live tests' copies
also write to, so a line is attributed to this copy by timestamp and instance id; the slice quoted here is kept at
`_scratch/lt-evidence/2026-11-14-test-mac-log-slice.ndjson` in the queue worktree (238 lines).

**Defect found in the setup, filed as LT-1118.** A copy started by `dev-app.js` runs with working folder `/`, so it cannot find
`dist/aio-mcp-cli-sea/aio-mcp`: its sessions have no `AI_ORCHESTRATOR_INSTANCE_ID` marker, no `AIO_MCP` and no orchestrator tools
(`list_host_processes` is not available to them). In this copy the sweeper could therefore attribute leftovers only through recorded
process groups, which is why the staged programs below keep a shell alive for 25 s. Marker attribution was not exercised here (it was
exercised by the installed app: see 2026-11-11).

### LS-1 — PASSED

- First table read of this copy, 05:18:23Z: `Leftover process table read`, `rows` 1,823, `costMs` 93. Restarted copies: `rows` 1,845 /
  `costMs` 86 (05:28:35Z) and `rows` 1,820 / `costMs` 86 (06:36:36Z). No `Leftover process check failed` warning in the first 5
  minutes, nor anywhere in the test Mac's log (count 0).
- Parse: the compiled `parseProcessTable` on a real `ps -A -ww -o pid=,ppid=,pgid=,uid=,etime=,time=,command=` read: 1,828 lines, 1,828
  rows parsed, 0 unparsed. The `time` column took the shapes `9:99.99`, `99:99.99`, `999:99.99` and `9999:99.99`.
- Cost: eight direct `ps` reads in a row took 74 to 76 ms each (load average 28.7). The criterion ("well under 500") is met; the machine
  was loaded, not quiet. No read was slow and none failed, so the LT-1119 back-off was not triggered live (two specs cover it).

### LS-2 — PASSED (stand-in program, in-app record)

- Staging: a Claude session in the copy ran `node -e 'setTimeout(()=>{},14400001)' > /dev/null 2>&1 & echo $!; /bin/sleep 25`
  (pid 89422, process group 89421). `process-lineage.json` held `[89421, {instanceId c1u0mib0i, earliestStartSec 1794633918}]`.
  The app was then stopped and started again (05:28:30Z), so the session was unknown to the new run, as for a program left from before
  Harness restarted. 89422 survived the restart with parent 1.
- Result: at 06:29:26Z (61 minutes after the restart) one line `Leftover programs` with `reportedUnknown: [{pid 89422, label node,
  instanceId c1u0mib0i}]`; `stoppedHogs`, `stoppedEnded`, `reportedHogs` and `reportedEnded` empty. The in-app Notifications list
  (`notificationList` over CDP) then held one record, kind `leftover-processes`, title "Leftover programs from agent sessions", body "One
  program (node) started by a session that Harness no longer has open is still running, possibly from before Harness restarted. If you
  do not need it, quit it in Activity Monitor (process 89422).", `delivery: "desktop"`.
- Not stopped, no repeat: the pid was still running at 06:35:09Z, and a second look 6 minutes later (about 6 sweeps) found one `Leftover
  programs` line and one record (count 1). I killed 89422 afterwards, after checking its parent was 1 and its command matched.
- Not observed: the banner on the test Mac's screen. The record's `delivery: "desktop"` means the desktop port was asked to show it.
- Not the same programs as the check names (Java, Postgres, node, rtk of 24 October); those are gone. The earlier packaged-app log
  evidence (2026-11-11 section) stands.

### LS-3 — Claude half repeated; Codex and OpenCode open

- The command as written was refused by Claude's own shell tool ("treats `sleep 900` as a wait"), so no process started. Re-run as
  `/bin/sleep 903 > /dev/null 2>&1 & echo $!` in a Claude session in the copy: pid 82745, parent 1, group 82744.
- `list_host_processes` was not callable from that session (LT-1118). The same inspector code was called against the real `ps` on
  the test Mac instead (`listHostProcesses` from the compiled `host-process-inspector.js`): with `leftoverOnly: true` it returned 0
  programs (1,814 in the table); a name filter `sleep` showed pid 82745 as `parentPid 1`, `leftover: false`, "was not started by a
  Harness session". That is the expected marker-only result, not a defect.
- No sweeper error in the next 2 minutes (and none in the log at all). Killed 82745 afterwards (parent and command checked).
- Open: Codex and OpenCode are not installed on the test Mac, and signing them in is an identity step an agent cannot do. A dev app on
  this Mac is not allowed here (no permission given for this task, and its sandbox blocks `ps`).

### LS-4 — mechanism passed on real processes; real Plan Queue removal not run

- A real Plan Queue run could not start in the copy: `planQueueStart` answered `PLAN_QUEUE_START_FAILED`, "no installed provider other
  than claude is available for verification (installed: claude)". The Plan Queue needs a checker from a different provider than the
  worker, and the test Mac has Claude only.
- Instead the function the queue calls before it removes a worktree, `stopAttributedLeftoversIn(folder)`, was run from a small script
  against real processes started by a real Claude session in the copy (compiled sweeper, real `ps`, real `lsof`, the copy's own recorded
  `process-lineage.json`). Four programs, all with the folder as their working folder: A `/bin/sleep 905` and C `/bin/sleep 907`
  (instant command, group not recorded), B `/bin/sleep 906` and D `/bin/sleep 908` (shell kept alive 30 s, groups 98681 and 99376
  recorded under the session).
- Default setting ("Stop runaway ones, report the rest"): `stopped: 2`. B and D were gone within 3 s; A and C survived, as the
  2026-11-11 finding predicts for an instant command. A and C were killed afterwards.
- Setup trap, not a product finding to file: the first run passed `/tmp/...` and stopped 0, because `lsof` reports `/private/tmp/...` and
  `isInsideOrEqual` does not resolve symlinks. A worktree under a symlinked folder would be missed the same way; this Mac's
  worktrees are not (see Follow-ups in the report).
- Still pending: this queue item's own worktree removal. A new `sleep` was started from this session with the worktree as its folder and
  its shell kept alive 25 s: pid 81757, group 81756, recorded under session `ckvsppirt` in the installed app's `process-lineage.json`
  (read at 06:44Z). It ends by itself after 8 hours (about 14:43Z). When the worktree
  `.worktrees/queue/2026-10-24-agent-leftover-proc-ff3794` is removed, the installed app's `app.log` should show `Stopped leftover programs
  before removing a worktree` for item `66d7a685-72c9-4bde-9589-3692a4ff3794` with `stopped` of at least 1, and 81757 should be gone.

### LS-5 — PASSED

- Dev build with `CPU_WINDOW_SEC = 120` and `CPU_HOG_CORES = 0.0001` (confirmed in `dist/main/process/leftover-process-sweeper.js`).
  Claude session `clg27b4za` ran `sh -c 'while sleep 0.01; do :; done' > /dev/null 2>&1 & echo $!; /bin/sleep 25`: pid 14380, group 14379
  recorded under the session, about 5% of one core.
- Session closed (`terminateInstance`) at 06:38:15Z. At 06:40:26Z (2 min 11 s later): `Stopping a leftover program` (pid 14380, label "a
  shell command", 2 members) and `Leftover programs` with `stoppedHogs: [{pid 14380 ...}]`. The in-app record reads "Stopped one program
  (a shell command) from session "Background busy loop PID check". A command left it running and it kept using CPU." `kill -0 14380`
  then reported no such process, and the group was empty.
- Constants reverted; `git diff` for the file is empty.

### LS-6 — "Do nothing" half passed with the removal function; real queue removal open

- In the LS-4 folder, with the four programs running: mode `off` returned `stopped: 0`, mode `notify` returned `stopped: 0`, all four
  alive after each; the default mode then stopped the two attributed ones. That is the same four programs under three settings.
- This is the removal function, not a real queue removal (see LS-4). The screen, options and CLI parts are from 2026-11-11.

### Cleanup

Dev app stopped (`dev-app.js stop`; `status` lists no copies; port 9648 no longer answers). The probes, hog, stand-in and sleeps from
the test Mac copy are gone (checked by command line); its work folder and my scripts were removed. The copy's data folder
`/tmp/aio-lt-queue-a4ff3794` stays on the test Mac (the tool keeps it after a stop; it is under `/tmp`). One deliberate leftover is
still running on this Mac, in the installed app: pid 81757, ending by itself at about 14:43Z. LT-1118 is in the register (this
worktree).

## Evidence run — 2026-12-07 (fifth round, same Plan Queue item, resumed after a usage wait)

**Environment.** The dev app was built from this queue worktree and started on the **test Mac** with `dev-app.js start --port 9830
--data /tmp/aio-lt-queue-3e3aab8a --needs codex,opencode` (it picked the test Mac, so nothing ran on this Mac and no exit 75).
`--needs codex,opencode` is accepted now, which it was not on 2026-11-14: the test Mac has Codex, OpenCode and Cursor installed. The copy's
`getStartupCapabilities` read: Codex ready, Cursor ready, OpenCode available, Copilot not signed in, **Claude not signed in** (its login
had reached its time limit, which is why Claude was not used for any step this round). Focus emulation was on for every CDP call. Sessions
were created from the renderer with `createInstance` (`provider: 'codex'` / `'opencode'`, `yoloMode: true`) in a disposable folder on
the test Mac. A copy's `ps` works there (this worker's own sandbox still blocks it). Log slice kept at
`_scratch/lt-evidence/2026-12-07-test-mac-sweeper-log.ndjson` in the queue worktree (9 lines).

### LS-3 — PASSED on Codex and OpenCode

- Command as written, but with `/bin/sleep` and a 25 s tail (`/bin/sleep 90N > /dev/null 2>&1 & echo $!; /bin/sleep 25`, so the shell stays alive
  long enough for the 10 s lineage tick; the same form as the 2026-11-14 rounds).
- **Codex** (session `xn1gtqyqq`, model default): printed pid 63972 (`sleep 900`), then pid 66425 (`sleep 901`) and pid 70489 (`sleep 902`). A one-second poll
  of `ps` around the third run saw `70489` (parent 70488 = the tool's shell, group 70488) for exactly the 25 s the shell lived, then it was
  **gone at the moment the shell exited, never seen with parent 1**. The first two were also gone within a minute. `app.log` has no
  `Stopping a leftover program` line and no `Leftover process check failed` line, so Harness's sweeper did not remove them: the Codex
  tool ends the whole process group of a command when the command ends. So on Codex this command leaves nothing behind; there is no
  leftover to attribute or stop (not a defect; Codex's own behaviour).
- **OpenCode** (session `i5ehegfen`): printed pid 75841 (`sleep 903`). It survived the shell exiting: parent 1, group 75840, running 1 min
  32 s when read. The real inspector code (`listHostProcesses` from the compiled `host-process-inspector.js`, on the test Mac's real `ps`) with
  `leftoverOnly: true` returned 0 of 1,461 programs and no `sleep`; with a name filter `sleep` it showed pid 75841 as `parentPid 1`,
  `leftover: false`, "was not started by a Harness session". That is the expected marker-only result, not a defect. The copy's
  `process-lineage.json` held `[75840, {instanceId i5ehegfen, earliestStartSec 1796662050, lastSeenSec 1796662053}]`: the group was
  attributed to the OpenCode session, the route LS-4 uses.
- One minute and more after the OpenCode command (to 16:49Z): `Leftover process check failed` count 0, `Stopping a leftover program` count 0.
  Killed 75841 by hand after checking its command line (`/bin/sleep 903`, parent 1); `kill -0` then reported no such process.

### LS-4 — PASSED (real Plan Queue run, OpenCode worker, Codex checker)

- Setup: a disposable git repository on the test Mac (`/private/tmp/aio-lt-3e3aab8a-repo`; `/private/tmp` because the sweeper compares real
  paths, see the 2026-11-14 setup trap) holding one untracked plan asking the worker to run `/bin/sleep 905 > /dev/null 2>&1 & echo $!;
  /bin/sleep 30`, write the printed number to `fixture-output.txt`, and **leave the program running**. Started with `planQueueStart`
  (`keepOnThisMac`), then `planQueueControl set-routing` straight away to worker `opencode`, checker `codex`. The setting
  **Programs agents leave running** was at its default (`leftoverProcessCleanup` = `stop-cpu-hogs`, "Stop runaway ones, report the rest").
- What the Plan Queue can do here now: it starts on the test Mac. The 2026-11-14 refusal (no second provider for the checker) is gone because
  Codex is installed. Its default checker was still Claude, whose login in the copy is expired: the first run (Codex worker, default checker)
  parked with `verifier-unreliable` ("this login reached its time limit"). That is the test Mac's Claude sign-in, not this work; routing
  the checker to Codex avoided it.
- Two earlier attempts did not leave a program, so they prove nothing about removal and are recorded only so nobody repeats them:
  (1) Codex as the worker: the `sleep` was reaped by Codex when the command ended (see LS-3); the item parked; discarding it removed the
  worktree and branch with no stop line (nothing to stop). (2) OpenCode worker with a plan that did not say "leave it": the worker and the
  Codex checker each killed their own `sleep` (`/bin/kill "$out"`), the item landed, no stop line. The plan wording above fixes that.
- Result (item `c098dd7c-8da1-4e62-85ae-c4e89315cddd`, run `8f973a4d-1b05-48d6-bc2c-6d7c150ecc05`): the worker's `sleep` was pid 35854, group
  35853, parent 1 from 17:01Z, still running at 17:03:42Z while the item was `verifying` (3 min). The item landed (commit `6b4222e`,
  `fixture-output.txt` = `35854`). `app.log`, 17:03:48Z:
  `Stopping a leftover program {pid: 35854, label: "sleep", instanceId: "iuw876g83", members: 1}`,
  `Stopped leftovers in a folder being removed {programs: [{pid 35854, sleep}]}`,
  `Stopped leftover programs before removing a worktree {itemId: "c098dd7c-...", stopped: 1}`. `kill -0 35854`: no such process. The recorded
  group `[35853, {instanceId iuw876g83, earliestStartSec 1796662841}]` was in the copy's `process-lineage.json`. So the lineage route works in a
  real removal, for an Apple binary (`sleep`) started by OpenCode, which the 2026-11-11 and 2026-11-14 rounds could only show with the
  removal function.

### LS-6 — PASSED ("Do nothing" through a real Plan Queue removal)

- Setting changed with `setSetting('leftoverProcessCleanup', 'off')` and read back as `off`. The repository was recreated and the same item run again
  (run `d3d9efb6-3795-464a-86ae-f0b27024c78e`, item `d859aa03-9dcd-435b-91a7-c5baa569d947`, same routing).
- Result: the `sleep` (pid 44585, group 44584, parent 1 from 17:05:43Z) was still running at 17:08:11Z when the item landed (commit `bb41137`) and at
  17:08:19Z, 3 min 8 s old. `app.log` has no line mentioning the item or the pid after its `Queue round activity` lines, and the whole log
  still has exactly one `Stopped leftover programs before removing a worktree` line (the LS-4 one). The worktree and branch were removed.
  I killed 44585 by hand after checking its command line (`/bin/sleep 905`, parent 1); gone afterwards.
- The setting was put back to `stop-cpu-hogs` and read back. The screen, options and CLI parts of LS-6 are from 2026-11-11.

### Other observations

- Claude half of LS-3 and LS-1, LS-2 and LS-5 are unchanged (earlier sections); nothing in this round contradicts them. In this round `Leftover process
  check failed` count in the copy's log was 0.
- The pending observation about pids 81757 (installed app) is not needed any more and was not read.
- No new defect was reproduced, so nothing was added to the remediation register. Claude's expired sign-in on the test Mac copy is an
  environment gap, not a product defect.

### Cleanup

Dev app stopped (`dev-app.js stop --port 9830`; `status` no longer lists it; port 9830 does not answer). Probes and sleeps are gone (checked
by command line); the disposable repository and work folder on the test Mac were deleted. The copy's data folder
`/tmp/aio-lt-queue-3e3aab8a` stays on the test Mac (the tool keeps it after a stop; it is under `/tmp`), and three small scripts from an earlier
round of this item (`/private/tmp/aio-lt-3e3aab8a-insp.cjs`, `-insp2.cjs`, `-mk.sh`) could not be removed because no copy of mine
was running to reach the test Mac with. Nothing is left running on this Mac.

## Deferred checks (closed 2026-12-07, kept for history)

None remain: every deferred check below was run on 2026-12-07 (section above).

### LS-3 Codex and OpenCode: an exited tool command's background `sleep`

Steps: on a Mac running a Harness dev app, with Codex and OpenCode installed and signed in, start a new session on each and ask it to
run `/bin/sleep 900 > /dev/null 2>&1 & echo $!; /bin/sleep 25` (the shell kept alive so the group is recorded) and stop. Note the PID. Call
`list_host_processes` with `leftoverOnly: true` in any session. Wait one minute and check `app.log` for no sweeper error. Stop the
program (`stop_leftover_processes` or `kill`).
Expected: the program is not listed (marker-only tool; expected); no sweeper error; the program is gone after the stop.
Why deferred: neither CLI is installed on the test Mac and signing them in is an identity step; the dev app on this Mac is not
permitted for this task and its sandbox blocks `ps`.

### LS-4 Worktree removal in a real Plan Queue run stops a leftover `sleep`, and "Do nothing" leaves it

Steps: where the Plan Queue can start (a checker from a second provider is installed), run a small item whose plan asks the worker to run
`/bin/sleep 905 > /dev/null 2>&1 & echo $!; /bin/sleep 30` inside its worktree and finish; let it land (or discard it). Expected:
`app.log` shows `Stopped leftover programs before removing a worktree` with `stopped` of at least 1 and the noted PID is gone. Then set
**Programs agents leave running** to "Do nothing", repeat with a new item: no such line, and the `sleep` survives (kill it by hand);
set the setting back. Pending observation for this queue item itself: pid 81757 (see the LS-4 section above).
Why deferred: the test Mac copy has Claude only, so the Plan Queue refuses to start there; this Mac's dev app is not permitted and its
sandbox blocks `ps`; a real run on the installed app needs a rebuilt installed app and lands a commit.
