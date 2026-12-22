# Close a stored loop from the command line: installed-app check

Status: both checks passed 21 December. Verification round 1 asked for check 1's resume refusals and a smaller evidence
record; both are in the last section. Awaiting re-verification.
Root-owned active live-test document; only the queue coordinator may close it.
Prerequisites: coordinator integration, then a rebuilt and restarted Harness containing `aio-mcp loop close`, and a
session launched by that restarted app (an older session has the old `aio-mcp` and no `close` command).
Owner: [close-stored-loop-command plan](2026-12-18-close-stored-loop-command_plan.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced failure there as a new `LT-NNN` item.

James approved on 18 December 2026 closing exactly the five runs below, including the two that could still be resumed.
Closing cannot be undone. Close no other run. Restarting the running app is not authorised for a queue worker.

## 1. Close the five old paused loops

- [x] (Passed 21 December 2026 (Set aside agent, session launched by the rebuilt app): before, all five were `paused`, `endedAt` null, not live (two resumable). `$AIO_MCP loop close <id>` once per run: each exited 0 with `Closed <id> (was paused).`, start date, goal and `It can no longer be resumed.` After: all five `cancelled` with an end time, none in `loop list`, and `loop resume` is refused for all five. No other run was touched. Record: "Evidence record for check 1" below.) Run `$AIO_MCP loop list --all --limit 200 --json` (the default limit of 50 hides four of the five; 200 is the
  maximum and showed all five when checked read-only on 18 December) and note, for each of the five runs below, its
  `status` (all five should be `paused`, or `provider-limit`) and that `endedAt` is null, and that it is not live. If a
  target id is missing from the output, stop and record it; do not close anything. Then run
  `$AIO_MCP loop close <loop-run-id>` once for each, one id per call:

  | Run | Started |
  |---|---|
  | `loop-1778363605952-38a768a3` | 9 May 2026 |
  | `loop-1778974464545-b67e72ab` | 16-17 May 2026 |
  | `loop-1780928293263-79af2227` | 8 June 2026 |
  | `loop-1781078465160-f34c04e2` | 10 June 2026 |
  | `loop-1783903491071-cf218202` | 13 July 2026 |

- Expected: each call exits zero and prints `Closed <id> (was <status>).`, the run's start date, its goal (shortened) and
  `It can no longer be resumed.` Then run `$AIO_MCP loop list --all --limit 200 --json` again and confirm that each of
  the five has `status` `cancelled` and a non-null `endedAt`. (The plain-text list omits end times, so use `--json` for
  this.) Then `$AIO_MCP loop list` (without `--all`) shows none of them, and `$AIO_MCP loop resume <id>` for any of them
  is refused. Keep only the ids, statuses, end times and exit codes.
- If a run is refused as "held by this app", the app has it in memory (for example someone opened it). Do not stop it.
  Record the refusal and the reason; that is a finding for James, not something to work around.
- Why deferred: it needs the rebuilt, restarted Harness (the running one has no `close` command) and it changes James's
  real stored loops, which only the installed app's own database holds.

## 2. Tick the two older live-test documents

- [x] (Done 21 December 2026: both documents ticked, citing check 1.) After check 1 passes, tick the matching checks in `2026-10-20-oct2-later_livetest.md` section 1 and in
  `2026-10-10-oct-phase0-confirmed-fixes_livetest.md` (the line that says nothing closes the five paused runs but the
  Close action), citing check 1's evidence.
- Expected: both documents record the five runs as closed, with no paused loop left.
- Why deferred: depends on check 1, which cannot run before the rebuild and restart.

## Evidence run — 21 December 2026 (queue live-test worker)

Both checks already carried a passed mark, so neither was run again (no close and no resume was sent). No dev app was
started: nothing was open to drive, and these checks need the installed app's own database. Read-only confirmation:

- Check 1, saved close output and before/after listings (since replaced by the record below): all five close calls
  exited 0; of 141 runs exactly those five changed, from `paused` with no end time to `cancelled` with one.
- Check 1, fresh listing from the installed app (`loop list --all --limit 200 --json`, exit 0): 141 runs; all five are
  `cancelled`, `live: false`, `resumable: false`; no `paused` or `provider-limit` run lacks an end time. The default
  `loop list --json` contains none of the five.
- Check 2: both older documents have the box ticked and cite check 1
  (`2026-10-20-oct2-later_livetest.md` section 1 and `2026-10-10-oct-phase0-confirmed-fixes_livetest.md`, "Historical
  stranded runs"). Their earlier dated evidence sections still describe the runs as open and are left as history.
- No new defect reproduced.

## Evidence record for check 1 — 21 December 2026 (after verification round 1)

This is the whole retained record. Every run was `paused` with no end time before closing. Close exit codes come from
the 21 December close output. The resume attempts were made on the installed app at 2026-12-22 01:00:48 UTC (21
December local), one `$AIO_MCP loop resume <id>` per run.

| Run | Close exit | Status now | Ended (UTC) | Resume exit | Refusal |
|---|---|---|---|---|---|
| `loop-1778363605952-38a768a3` | 0 | `cancelled` | 2026-05-09 22:31:08 | 1 | no stored checkpoint |
| `loop-1778974464545-b67e72ab` | 0 | `cancelled` | 2026-05-17 00:11:38 | 1 | no stored checkpoint |
| `loop-1780928293263-79af2227` | 0 | `cancelled` | 2026-06-08 21:42:14 | 1 | no stored checkpoint |
| `loop-1781078465160-f34c04e2` | 0 | `cancelled` | 2026-06-10 15:02:45 | 1 | `cancelled, which is terminal` |
| `loop-1783903491071-cf218202` | 0 | `cancelled` | 2026-07-13 00:59:39 | 1 | `cancelled, which is terminal` |

- The two refused as terminal are the two that were resumable before closing. The other three were not.
- Listings immediately before and after the five attempts showed the same statuses and end times, none live or
  resumable (exit 0).
- The full listings and command output that had been saved under root `_scratch/` held other runs' goals and folder
  paths, more than the check allows, so they were deleted once this table was written.
