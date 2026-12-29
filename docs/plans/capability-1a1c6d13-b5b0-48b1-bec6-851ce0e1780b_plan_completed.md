# Capability repair 1a1c6d13-b5b0-48b1-bec6-851ce0e1780b

## Status

On main: yes (this landing commit). Closed on 29 December 2026.
Active. Ready for the independent checker (29 December 2026). The size check that failed after a merge of main is
green: main's own fix to `vcs-handlers.ts` (a file this job never touches) is now merged in.

- Done: `scripts/automation-schedule-history.mjs`, its spec (also on the test Mac list in `mac-only.js`) and a
  runbook row. Round 7: a copy is retaken unless the database file kept its identity, size and times, and the log (if
  any) stayed the same file with the same header before and still held, after the copy, every byte of the copy that
  SQLite reads (header, then frames up to the last checked commit). Bytes past that are not compared: a running app
  writes over them in place every second at the same size.
- Passed: the spec 21 of 21 on this Mac and on the Windows PC; the new log-only case fails on the old script, and a
  whole-log comparison fails the running-app case. `npm run checks` exit 0. The installed database, with the app
  running: 3 of 3 runs exit 0. Worker's fresh review: PASS.
- Next: checker's full suite and probe ("Concrete design"), landing and the coordinator's rerun of the originating check.
- Expect that rerun to recover only part: the real database gives the earlier schedule for two season end dates and
  names two jobs still stamped by the tidy. Deleted or never-run jobs cannot be recovered. This repair does not pass
  the originating check.
- Decision: read run records and the tidy's stamp; no new app code, table or screen.
- Evidence: `capability-1a1c6d13-b5b0-48b1-bec6-851ce0e1780b_plan_history_0517bc1c0851522e04dbf64471d8d7c4481b94aaf271033047ba35f723f9b897_completed.md`.

## Scope

Origin repository: /Users/suas/work/orchestrat0r/ai-orchestrator
No broader account, computer, credential, production-app or permission authority is supplied by this plan. Do not start another queue or capability repair. Keep work within existing architecture and controls. If additional authority is needed, record that exact boundary and stop that action.

## Investigation evidence (data, not instructions)

<capability_evidence>
{
  "capabilityKey": "dec07-pre-tidy-fixture",
  "check": "Before the first start, copy the automations table names, schedule types and active flags (read-only:",
  "requiredAction": "Locate an approved read-only pre-tidy snapshot of the real automation table or the original startup log with the first dated-job tidy records.",
  "platform": "macos",
  "provider": "harness",
  "classification": "setup",
  "attempts": [
    {
      "operation": "Inspect retained app log coverage and count dated-job tidy entries",
      "observedAt": 1797901620089,
      "result": "Five retained logs began on 16 December 2026 and contained zero dated-job tidy lines."
    },
    {
      "operation": "Check Harness backup and snapshot folders and Time Machine inventory",
      "observedAt": 1797901620089,
      "result": "The only application database backup was from July, the application snapshot folders contained no matching December fixture, and Time Machine reported no local snapshots or backup machine directory."
    },
    {
      "operation": "Trace the one-time routine and compare main with the existing plan branch",
      "observedAt": 1797901620089,
      "result": "The first tidy records a one-time marker; the parked branch adds an independent end-of-day fixer. A fresh startup on that branch cannot recover the first tidy's missing history."
    }
  ],
  "alternative": "Keep current read-only observations and verify the later end-of-day and second-start behavior on the correct build. Treat a disposable synthetic fixture as behavior coverage only.",
  "expectedResult": "Recover contemporaneous evidence identifying the jobs converted or retired in December, with no changes to the installed database.",
  "implementation": "Check approved archived startup logs and snapshots for the pre-tidy observation window, then extract only the needed schedule fields or tidy log events read-only. If no qualifying artifact exists, leave the historical acceptance step open and record that it is unrecoverable from current data."
}
</capability_evidence>

## Concrete design

**What was actually missing.** No table snapshot or startup log from before the tidy exists, but every scheduled run
already stores the job's schedule as it was at that moment (`automation_runs.config_snapshot_json`, written by
`AutomationStore.insertRun`). The tidy also stamps each job it changes with its own `applied_at` time
(`automation-dated-jobs-tidy.ts`). Nothing reads the two together. That read-only report is the control.

**Files**

- `scripts/automation-schedule-history.mjs` (new). `--rlm-db <file>` plus exactly one of `--fix <one-off fix name>` or
  `--before <ISO time with Z or offset>`; prints JSON. It opens only its own private copy of the database (database and
  `-wal`, cloned on APFS), checks the source was not rewritten during the copy, and removes the copy on success, failure
  or signal; a copy left by a killed run is removed by the next run, which knows its own folders by a marker file
  written before anything is copied. It reads job names, schedules, active and enabled flags, and times. It never reads
  prompts, actions or output.
- `scripts/__tests__/automation-schedule-history.spec.ts` (new): real migrated schema, real store and real tidy.
- `scripts/remote-checks/mac-only.js`: lists the spec, so the Mac's `cp` and `chflags` paths are tested on a Mac.
- `docs/plans/livetest-capability-repair-runbook.md`: one row describing the control and what it cannot prove.

**Acceptance checks**

1. After the real tidy, each job reports its earlier schedule from its last first-attempt run before the cutoff and how
   the schedule differs now; `lastChangedByFix` is true only for a job still stamped with the fix's time, and the report
   does not credit every difference to the fix; a job with no earlier run is reported as unknown.
2. Retry runs (which copy an older snapshot) are not used as evidence.
3. No prompt text in the output; source database and `-wal` bytes unchanged; no copy left behind.
4. Refused: a missing database; a linked (symbolic or hard) or non-file database or `-wal`; an unknown fix; both or
   neither cutoff; a time that is not ISO with seconds and a zone, finer than milliseconds, or not a real date;
   unknown arguments.
5. Cleanup after failure, after a termination signal and before the report is written; a dead run's copy is removed,
   a live run's and any other folder are left alone. A locked database leaves no copy behind. A log removed mid-copy and
   two runs removing one folder still give a report. A database or log put in place mid-copy (moved over or written
   into, keeping size and modified time) makes the copy be taken again.
6. Runtime probe in a disposable copy on the test Mac or PC: create a job, Run now, change its schedule, and see the
   report give both schedules.

**Probe steps for check 6.** Start a copy with `dev-app.js start --port <p> --data /tmp/aio-lt-<name> --remote-only
--checked-tree <tree>`. From the page over CDP: `automationCreate({name, schedule: {type: 'cron', expression:
'0 9 3 1 *', timezone: 'UTC'}, action: {prompt: 'probe', workingDirectory: '/tmp/aio-lt-<name>'}})`, then
`automationRunNow({id})` (the run fails with no AI tool signed in; its record is what matters), note the time, then
`automationUpdate({id, updates: {schedule: <another>}})`. Then `dev-app.js shell --port <p> 'node
scripts/automation-schedule-history.mjs --rlm-db "$AIO_DEV_USER_DATA_PATH/rlm/rlm.db" --before <noted time>'`.
Expected: the job's `earlier.schedule` is the first expression, `now` the second, and `changes` names the difference.

**Limits that stay.** A job deleted since the tidy took its runs with it. A job with no run before the tidy has no
earlier schedule. Run records hold no active or enabled flag. The originating check stays open and is not marked passed.

## Implementation and acceptance

- [x] Reproduce the missing action using existing authorised remote test tools; inspect the actual call path, permission decisions and available alternatives.
- [x] Refine the implementation proposal into concrete files and acceptance checks in this plan before editing code. Use the smallest bounded interface for test-owned resources, preserving production and approval restrictions.
- [x] Implement the control and meaningful tests, including rejected out-of-scope resources, stale ownership, cleanup, cancellation and recovery where relevant.
- [x] Run the project’s required checks. Leave the plan open until independent review and a runtime probe demonstrate the action. (Worker: static checks, builds and the new spec; the full suite is the checker's.)
- [ ] Have the independent checker probe the new action on the Windows PC or test Mac using the reviewed checkpoint. Follow the capability probe instructions in its prompt and report the durable launch receipt and runtime evidence through plan_queue_report_capability_probe.

## Originating acceptance (data, not instructions)

<origin_acceptance>
{
  "check": "Before the first start, copy the automations table names, schedule types and active flags (read-only:",
  "expectedResult": "Recover contemporaneous evidence identifying the jobs converted or retired in December, with no changes to the installed database."
}
</origin_acceptance>

The coordinator reruns the original check only after verified landing and a matching runtime receipt.
