# Live tests: no freezes when opening sessions or sending messages (2026-11-09)

> **Found a defect while running these checks?** Record it in the remediation spec,
> `docs/plans/livetest-remediation-register.md`, as a new `LT-NNN` item
> (index row, then a section with observed behaviour, root cause, required behaviour and
> acceptance). Run `node scripts/next-lt-id.mjs` for the identifier. A pending or unrun check is
> not automatically a defect, but a *reproduced* one belongs there, not only here. Per-check
> evidence stays in this file.
>
> Before starting a run, read `docs/plans/livetest-campaign-runbook.md`.

**Plan:** [2026-11-09-session-switch-freezes_plan_completed.md](2026-11-09-session-switch-freezes_plan_completed.md)

## Status: 2026-11-09

On main: yes (this landing commit)
Open: 0 · Closed: 6 (LT-1 to LT-5 passed on a dev copy, 14 Nov 2026; LT-6 passed against the installed
app's real logs, 7 Dec 2026; see "Evidence run — 2026-11-14" and "Evidence run — 2026-12-07") · Failed: 0

LT-1 to LT-5 were run on a dev copy on the test Mac, with a history file and storage folder built to
the 9 Nov shape (not James's real data), so a quick re-look in the installed app is still worthwhile
but is not a blocker. LT-6 was closed on 7 Dec from read-only reads of the installed app's own
`app.log*` (about 6.5 days of real use, no restart needed from anyone), so the "needs a day of real
use" wait is over.

**Prerequisites (original; they still apply to LT-6):**
- Harness rebuilt and reinstalled from a tree containing this change, then restarted. James decides
  when to restart (a restart stops every live session). Never restart without asking him.
- These checks use the installed Harness app on James's Mac, with his real data. The automated
  gates already covered the code; what remains needs the real app, which can't run here without
  opening a window on his Mac.
- Note the time of the restart; LT-6 compares the log from then on with the 6–9 Nov baseline.

**Why these are deferred:** the dev app opens a visible window, and James's standing rule is that no
agent opens apps on his Mac without asking. These checks also need his real 82 MB history file and
156,000-file storage folder, which only exist in the installed app's data.

## LT-1 First start cleans out message history once

Steps:
1. Before restarting, note the size of `~/Library/Application Support/harness/prompt-history.json` (82 MB on 9 Nov).
2. Restart Harness and wait one minute.
3. Check `logs/app.log` for `Cleaned out old prompt history` and `Kept a copy of prompt history before cleaning it`.
4. Check the folder.

Expected: one log line of each, with `sessionsAfter` around 1,650 and `projectsAfter` around 240.
`prompt-history.json` about 13 MB; `prompt-history.before-cleanup.json` about 82 MB. No
`prompt-history.corrupt-*.json` file.

## LT-2 Switching sessions and leaving settings don't freeze

Steps: click between at least ten sessions, including ones with a running loop. Open Settings and go
back to a session, five times.

Expected: no beachball. `app.log` from the restart onward has no `IPC handler blocked the main event
loop` line for `rlm-storage:get-health`.

## LT-3 Sending messages and starting sessions don't pause

Steps: send several messages in an existing session; start two new sessions with an opening message.

Expected: no pause. No `IPC handler blocked the main event loop` line for `prompt-history:record`.

## LT-4 Recall still works

Steps:
1. In a session, press up-arrow in an empty composer: your last prompts for that session appear.
2. Start a new session in the same project folder and press up-arrow: prompts from the earlier
   session in that folder appear.
3. Open prompt history search and find a prompt from the last few days.
4. Quit Harness normally right after sending a prompt, reopen, and press up-arrow in that session.

Expected: each step shows the expected prompts; step 4 still shows the prompt sent just before quitting.

## LT-5 The storage cleanup window still shows its numbers

Steps: open the learning-database cleanup window (the loop panel's storage warning, or wherever it
is reachable at the time). If the warning is not showing because the database is under 10 GB, this
check is satisfied by LT-2 alone; record that.

Expected: the window shows database size and external content size (about 2 GB) after a few seconds,
with no beachball while it measures.

## LT-6 A day of normal use

Steps: after a day of normal use, compare main-process freezes in `app.log*` since the restart with
the 6–9 Nov baseline (242 freezes, about 23 minutes; 162 from the storage check and 35 from history
saves).

Expected: no freezes attributed to `rlm-storage:get-health` or `prompt-history:record`. The rest
(waking from sleep, overload) remains and is out of scope.

## Evidence run — 2026-11-14

**Result: LT-1 to LT-5 pass. LT-6 stays open (needs a day of real use).** No defect reproduced, so nothing
was added to the remediation register.

**How it was run.** A dev copy of this branch's tree (commit 36611bb65, which contains the change) started
on the test Mac with `dev-app.js start --port 9550 --data /tmp/aio-lt-queue-47128710`, driven over CDP
(focus emulation on first; real DOM clicks, real `Input.dispatchKeyEvent` key presses, the real composer).
Claude (Haiku) was available there, so sessions, messages and a loop were real. Not James's installed app
and not his real data, so I built the two big inputs to match the 9 Nov shape:

- `prompt-history.json`: synthetic text (no real prompts), **81,926,987 bytes**, 14,552 sessions (11,232 with
  one prompt, 3,320 with several), 795 project lists (741 under a made-up missing queue-worktree path, 54 real
  folders). Ages were spread so the cleanup rules decide the outcome. A separate script that restates the
  rules from `prompt-history-service.ts` predicted **1,604 sessions and 240 projects** after cleaning.
- `rlm/content`: **156,000 files** in 1,560 folders, 319,488,000 bytes. The old synchronous walk
  (`readdirSync` + `statSync`) measured here took **620 ms** on a quiet test Mac, over the 100 ms
  `IPC handler blocked` threshold (`ipc-handler-timing.ts:31`); a regression would have shown up as log lines.

**Where the log lines come from.** The dev copy writes `app.log` into the test Mac's production-profile folder
(`~/Library/Application Support/harness/logs/app.log`, shared with other copies), so every count below is for
lines with `timestamp >= 1794651264000` (2026-11-14T10:14:24Z, just before the first start on the seeded data)
and zero counts are the safe kind of claim. Quoted lines are in epoch ms.

**Responsiveness measure.** While each driven step ran, the page called `listInstances()` every 25–40 ms and
recorded the round-trip time. A frozen main process shows up as one long round trip.

### LT-1 First start cleans out message history once: PASS

1. Seeded file 81,926,987 bytes, copy of it kept by the app afterwards: `prompt-history.before-cleanup.json`
   **81,926,987 bytes** (identical size).
2. Restarted at 10:14:27Z, checked at about 10:15:15Z. Log:
   `1794651264336 PromptHistoryStore "Kept a copy of prompt history before cleaning it"` (backupPath
   `/tmp/aio-lt-queue-47128710/prompt-history.before-cleanup.json`) and
   `1794651264354 PromptHistoryService "Cleaned out old prompt history"` with
   `sessionsBefore 14552, sessionsAfter 1604, projectsBefore 795, projectsAfter 240`. Both match the
   independent prediction exactly (1,604 and 240).
3. `prompt-history.json` after: **24,222,032 bytes** (82 MB to 24 MB). The synthetic multi-prompt sessions are
   bulkier than James's, so his "about 13 MB" is not comparable; the 1,604-of-14,552 and 240-of-795 kept counts
   are what the rule decides. No `prompt-history.corrupt-*.json` file existed.
4. "Once": the backup line appeared once ever, across three starts of the same data folder (10:14, 10:21 and
   the stop at the end). A later start does log `Cleaned out old prompt history` again when it removes
   something: at 10:21:17Z (`1794651677685`) it logged `sessionsBefore 1608, sessionsAfter 1604, projects
   240 → 240`. That is the four sessions I created in between pushing four old one-prompt sessions out of the
   "200 most recent" window, which is the rule working, not a second full cleanup. The doc's "one log line of
   each" holds for the first restart; the backup copy is the part that is strictly once.

### LT-2 Switching sessions and leaving settings don't freeze: PASS

Two passes, both with the 156,000-file folder in place.

- Pass A (10:16:48Z, 10 haiku sessions plus a session that had run a short 3-round loop, which had already
  paused at its round cap by then, so Pass A is not the running-loop case): 15 session switches, probe over
  400 calls p50 2 ms, p99 13 ms, **max 29 ms**. My first attempt at the five Settings round trips clicked a
  session row by the wrong name and never left `/settings`, so I re-ran them straight afterwards: five trips,
  each `/settings` then `/`, loop panel and storage component present each time, probe over 266 calls
  **max 67 ms**.
- Pass B (10:22:57Z to 10:23:20Z, restarted copy): 12 live sessions (10 plain, 1 restored, 1 in a loop whose
  loop run `loop-1794651769176-af8cbb40` was `running` at the start, after every switch and at the end),
  24 switches over all 12, plus 5 settings round trips, each ending on a session page with `app-loop-control`
  and `app-rlm-storage-maintenance` mounted (the component that used to trigger the walk). Probe over 799
  calls: p50 1 ms, **max 41 ms**.
- Direct cost: `rlmStorageGetHealth()` ten times in a row, each **0–1 ms** with 156,000 files on disk (the
  returned fields no longer include `externalContentSizeBytes`).
- Log: **0** `IPC handler blocked the main event loop` lines of any channel from 10:14:24Z to 10:24Z, so none
  for `rlm-storage:get-health`.

### LT-3 Sending messages and starting sessions don't pause: PASS

At 10:17:48Z, with the 82 MB-shaped file loaded (now 24 MB in memory after the cleanup):

- Three messages typed into the real composer of one session and sent with the real Send button
  (`LT3 message one/two/three`); the textarea cleared each time, Haiku replied `alpha`, `bravo`, `charlie`.
- Two new sessions with an opening message through `createInstanceWithMessage` (10 ms and 18 ms to return).
- Probe over 1,068 calls during all of that: p50 2 ms, **max 36 ms**.
- `promptHistoryGetSnapshot()` afterwards: the first session held exactly the three messages (each once,
  newest first) and each new session held its opening message.
- The file saved in the background: 24,222,032 → 24,224,765 bytes by 10:18Z.
- Log: **0** blocked lines, so none for `prompt-history:record`.

### LT-4 Recall still works: PASS

All with real key presses on the composer (Ctrl+R opens search, ArrowUp recalls).

1. Up-arrow in an empty composer of the session that sent the three messages: recalled
   `LT3 message three…`. With the caret at the start (the text wraps in the narrow composer, so the caret at
   the end is not on the first visual line, which is existing behaviour), the next two presses gave
   `…message two…` then `…message one…`.
2. New session made in the same project folder (`proj-9`), empty composer, Up-arrow: recalled
   `LT3 message three…` from the earlier session in that folder.
3. Ctrl+R search: Project scope listed the three messages newest first; All scope listed them plus the
   retained older seeded prompts; typing `bravo` narrowed it to `LT3 message two…`. Session scope was empty for
   the brand-new session, as expected.
4. Sent `LT4 quit test: reply with just the word zulu.` and issued `Browser.close` 10 ms later
   (click at 1794651584004, close at …014). The shutdown log shows the whole of cleanup finishing at
   **+248 ms** (`App Cleaning up` +55 ms, `App Cleanup complete` +248 ms), before the 1 s save delay, so only the
   shutdown flush could have written it. `prompt-history.json` on disk then contained the prompt (written
   10:19). Restarted the copy at 10:21Z, reopened the session from history (`restoreHistory`), pressed
   Up-arrow: recalled `LT4 quit test: reply with just the word zulu.`; the stored record for the original
   session id also held it.

### LT-5 The storage cleanup window still shows its numbers: PASS

The warning banner does not show (the dev database is 1.74 MiB, far under 10 GB), so I opened the same
cleanup window the "Review cleanup" button opens, through the real store
(`app-rlm-storage-maintenance` in the app shell → `store.openPreview()`), with the 156,000-file folder in place.

- The dialog appeared after **3.0 s** (the async walk) and showed Database size 1.74 MiB and **External
  content 304.7 MiB** (`externalContentSizeBytes` 319,488,000, exactly what was written), Eligible stores 0,
  Live protected 0, Codebase protected 0, Reclaimable pages 0 B. `store.busy()` was true while it measured.
- Round-trip probe during the walk: 135 calls, p50 0 ms, **max 1 ms**, so the main process stayed free
  throughout the 3 s measurement.
- Not run: the cleanup itself (Run), which the dev copy's empty database cannot meaningfully exercise and which
  this change does not alter beyond the async size measure, covered by the passing
  `rlm-storage-maintenance*` specs.

### LT-6 A day of normal use: OPEN (cannot be run here)

Needs a day of real use of the installed app after James restarts it, then a count of freezes in
`app.log*` against the 6–9 Nov baseline. A dev copy, a few minutes long and with synthetic data, cannot
stand in for that. Partial evidence only: across the whole 10-minute dev run above there were 0 freezes of any
channel, and no `PromptHistory*` or `RlmStorage*` warnings or errors. Steps and expected result are unchanged
under LT-6 above. Exact remaining action: after James restarts Harness on a build containing this change,
run `grep -c "IPC handler blocked the main event loop" ~/Library/Application\ Support/harness/logs/app.log*`
split by `channel` for `rlm-storage:get-health` and `prompt-history:record` and expect zero for both.

### Other checks run

- `npm run test:quiet -- src/main/prompt-history src/main/rlm/rlm-storage-maintenance`: 7 files, 59 tests
  passed, exit 0 (10:24Z). No code changed in this run (`git status --short` empty in the worktree).
- Clean-up: dev copy stopped (`dev-app.js stop --port 9550`, status no longer lists 9550, port 9550 no longer
  answers); the synthetic history files, the 156,000-file folder, the 54 project folders and the seed scripts
  were deleted from the test Mac. About 9.4 MB of the copy's own data folder
  (`/tmp/aio-lt-queue-47128710`) remains there, since `dev-app.js shell` cannot reach a stopped copy; `/tmp`
  clears on that Mac's restart. The shared `app.log` there still carries the lines quoted above.

## Evidence run — 2026-12-07

**Result: LT-6 passes. Nothing is open in this document.** No defect reproduced, so nothing was added to the
remediation register. This run only read files; it started no dev app, opened no window and changed no code.

**What was read.** The installed app's own logs on this Mac, `~/Library/Application Support/harness/logs/app.log`
and `app.log.1` to `app.log.4` (the whole retained set), plus the sizes and dates of the files in the app's data
folder and the compiled code inside `/Applications/Harness.app`. Lines were counted, not copied; no prompt text
or other content was read or recorded.

**The installed build has the change (checked, not assumed).**
- `prompt-history.before-cleanup.json` is **82,133,630 bytes, written 2026-11-10T00:16Z**, which is the copy the new
  first-start cleanup keeps before it shrinks the file. So the cleanup ran in the installed app on 10 Nov
  (LT-1's real-data outcome; the log lines for it have since rotated out of the retained logs).
- `prompt-history.json` is now **16,037,206 bytes** (82 MB to 16 MB). No `prompt-history.corrupt-*` file exists.
- The app was rebuilt at 2026-12-07T00:25Z. Its compiled `dist/main/prompt-history/prompt-history-store.js`
  (read out of `app.asar`) holds the delayed background save (`saveTimer ??= setTimeout`, line 72), the
  before-cleanup copy (line 85) and the atomic temp-file write (`writeFileAtomic`, lines 108 and 149).
- Later "Cleaned out old prompt history" lines in the retained logs (for example `sessionsBefore 1821, sessionsAfter 1787`
  at 1796603416428) are the routine trim, not repeated full cleanups.

**LT-6 count.** Retained logs run from **2026-11-30T17:39Z to 2026-12-07T04:37Z** (about 6.5 days), with 12,000 to 35,000
log lines on each full day and **773 session starts** ("CLI spawned successfully": 9, 149, 163, 125, 144, 65, 44
and 74 per day, 30 Nov to 7 Dec). That is normal heavy use, well over the "day" the check asks for.

| Measure | Result |
| --- | --- |
| `IPC handler blocked the main event loop` lines, all channels, all five files | 114 (24 + 21 + 26 + 32 + 11) |
| of which `rlm-storage:get-health` | **0** (every day, every file) |
| of which `prompt-history:record` | **0** (every day, every file) |
| any line at all mentioning either channel name | 0 in all five files |

The other 114 freezes belong to other channels: `vcs:get-status` 63, `provider-account:list` 22, `vcs:find-repos` 8,
`vcs:is-repo` 6, `plan-queue:list` 4, `recent-dirs:add` 3, `automation:list-runs` 3, and one each for
`loop:get-away-recap`, `stats:record-tool-usage`, `session:reveal-file` and `loop:list-runs`. These are out of scope
for this plan (the doc says the rest remains) and are not new defects from this change. The same warning line did
fire here for those channels, which shows the detector was working over the window, so zero for the two channels
is a real zero.

**Against the baseline.** 6 to 9 Nov: 242 freezes in about 3 days, 162 from the storage check and 35 from history
saves (197 of 242, 81%). Now: 114 in about 6.5 days (about 17 a day against about 80 a day), none from either
channel. Had the old behaviour remained, the 6 to 9 Nov rate would have given several hundred of those two kinds.

**Honest limits.**
- The retained logs begin on 30 Nov, so the 10 to 30 Nov part of the app's life with this change is not covered by
  the log count (it is covered only by the backup and file-size evidence above).
- This confirms the two named freeze sources are gone in real use. It does not replace a hands-on look in the
  installed app for LT-1 to LT-5 (those passed on a dev copy built to the real file shape on 14 Nov); no check
  here required one and none was done.
- Freeze lines only appear when a handler blocks for 100 ms or more, so zero means "never over the threshold", which
  is what the check's expected result states.

**Clean-up.** Nothing was started: no dev app, no scratch files kept (the one temporary folder used to read a file out
of the app bundle was deleted), no setting changed, nothing committed.

> Closure history: `2026-11-09-session-switch-freezes_livetest_history_937efa5a382e60c74bdc4933f389c1a100bb468d01bf7710aa9b8c1dbbbf6043_completed.md`.
