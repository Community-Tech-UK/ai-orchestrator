## Snapshot of 2026-12-21-rtk-trial-code-removal_history.md

# Output-compression trial removal: round evidence

## Round 1, 25 December 2026 (ct-test-mac)

**Dependency.** LT-1431 and LT-1432 are marked fixed in `docs/plans/livetest-remediation-register.md`, and the job's base
holds the landed December 12 work that carries them.

**Before editing.** Targeted run over RTK, instance, core, orchestration, IPC handlers and settings specs: 897 files,
12,224 tests passed.

**Built.** All of Steps 1 and 2. A stored `trial` is migrated to `off` in `settings-migrations.ts`, covered by
`settings-migrations.rtk-trial-ended.spec.ts` and by a real `SettingsManager` case in `settings-manager.spec.ts`.

**Beyond the plan's file list.**
- `rememberRtkAdapterConfig` / `rtkAdapterConfig` removed. Their only reader was the trial attribution: a reused loop
  adapter is never re-created from `spawnOptions`, so its `rtk` option is not read (`default-invokers.ts`).
- `src/main/ipc/handlers/__tests__/rtk-handlers.spec.ts` expected `trial: null`; the search patterns did not find it.
- `rtk-savings-tab.component.spec.ts` now asserts the coverage table cells, which only the deleted trial spec did before.
- `runtime-reconciler.runtime-change.spec.ts` and `default-invokers.loop.spec.ts`: the trial cases are replaced by one
  case each that the RTK config still reaches the spawned CLI.
- Wording ledger: the "harm check" tooltip entry is retired and the new sentence recorded.

**Checks on the finished code.**
- `npm run checks`: exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer).
- `npm run check:dead`, `npm run verify:exports`, `npm run verify:architecture`: exit 0. `generate:architecture` and
  `generate:ipc` changed nothing.
- Every changed spec, `src/main/cli/rtk`, `claude-env-pack.spec.ts` and `dependency-compatibility.spec.ts`: 30 files,
  453 tests passed.
- Wider run after the edits (RTK, instance, core, orchestration, IPC, settings): 12,765 of 12,766 passed; the one
  failure was the `trial: null` expectation above, fixed and re-run.
- Plan search `rg -n "rtkArm|rtkTrial|rtk-trial|'trial'" src scripts`: what remains belongs to the helper-agent and
  skills-list trials, plus the new migration and its two specs, and a retired line in the wording ledger.

**Test setup notes.**
- `claude-env-pack.spec.ts` fails 3 cases in a shell that sets `CLAUDE_CODE_MAX_*` or `CLAUDE_CODE_FORK_SUBAGENT`, as
  this Claude worker's does. It passes with those four unset. The file is not changed by this job.
- `dependency-compatibility.spec.ts` failed once `package.json` changed, because `node_modules` was linked from the
  queue's shared install. The links were removed and `npm ci` run in the worktree; the shared copy was not changed.
- A combined run of the wider folders passed the 10-minute command limit twice while the machine's load was high
  (57 at one point), so the last run was limited to the changed specs.

**Not checked.** The Settings and Savings screens were not opened in a running app; the component specs render them and
the renderer build passes. The full suite is the verifier's.

**Independent review.** Left to the queue's verifier.

## Round 2, 25 December 2026 (ct-test-mac): the post-merge test failure

**Input.** `npm run test:quiet` on the Windows PC after `Plan queue: merge main`: 6 of 59,738 failed. The message was
truncated to 2 failures, both under "the authority check under the real PowerShell" in
`scripts/remote-checks/remote-run-winworker.spec.ts`, where PowerShell returned no output. The other 4 are unknown.

**Merge.** It brought account-pool and live-test child work, nothing about RTK. The trial search finds nothing new.
`generate:ipc`, `generate:architecture`, `generate:aliases` changed nothing; `verify:architecture`, `verify:exports`,
`verify:ipc` exit 0.

**Full suite here** (`AIO_TEST_MIN_FORKS=3`, as `remote-run.sh` sets for a whole suite; the session's `CLAUDE*`,
`ANTHROPIC*` and `AIO_*` variables unset): 97 of 59,738 failed. A first attempt chose 1 worker and was stopped.
- 89: `dev-app.spec.ts` (29), `disposable-worker.spec.ts` (9), `opencode-fixture.spec.ts` (51). This worker cannot run
  `ps` ("operation not permitted"), which the code under test uses to identify processes. The cause is inferred from
  that and from those three files; they were not run with `ps` allowed. This branch changes none of them.
- 8: `plan-queue-connection-wait`, `plan-queue-coordinator-landing`, `-operator`, `-recovery` and
  `loop-timed-out-step-pause` (timeouts, "run is running", ENOTEMPTY). Run alone: 5 files, 168 tests passed.
- The 21 spec files this branch changes: 337 tests passed, none skipped.

**Real-PowerShell tests.** The 5 of them are skipped here (no PowerShell), so the reported failures could not be
reproduced. Not diagnosed.

**Checks.** `npm run checks` exit 0.

**Cleanup.** Three stand-in workers left by this run's `disposable-worker.spec.ts` (started 14:22:11 to 14:22:15 UTC)
were stopped. 39 older or other-run ones were left. Build output and JSON results removed. Full log:
`_scratch/test-run.pid-86496.log.gz` in the job folder.

## Round 3, 29 December 2026 (James's Mac): merge of main at 0f7234707

**Conflict.** `scripts/ui-hints/wording-ledger.json` only: both sides appended entries. All of main's entries and this
job's new sentence are kept. Compared with the merge base: no change from either side is missing and no entry is new.

**Merge check.** In each of the 11 files both sides changed, this job's added and removed lines are the same before and
after the merge. The trial search finds only other trials, the new migration and its specs. `generate:ipc`,
`generate:aliases` and `generate:architecture` changed nothing.

**Checks.**
- `npm run checks`: exit 0, on the test Mac.
- The 21 changed spec files and `src/main/cli/rtk`: exit 0, 28 files, 434 tests, on the Windows PC.
- `npm run test:quiet`: exit 0, 4,426 files, 61,836 passed, 15 skipped, on the Windows PC (15m 43s including the wait
  for a slot). Its Mac-only run: 13 files, 395 passed, 4 skipped.

**The earlier 6 failures.** None recurred, and the five real-PowerShell tests ran and passed. Main has since changed how
those tests start PowerShell (when WSL has lost its hook); that this caused the two failures shown is inferred, not
reproduced. The other 4 were never seen.

**Capability repair 85b13373.** Not needed for this check now: from this computer a plain full run reaches the Windows PC.

## Round 4, 1 January 2027 (ct-test-mac): merge of main at dc2c5d009

**No code change.** In the 9 files both this job and main changed since `0f7234707`, this job's added and removed lines
are identical before and after the merge. The trial search finds only other trials, mail watching's own `trial` mode,
the new migration and its spec. Main's new tidy-up of the `rtk` spread in `remote-cli-spawn-params.ts` fits this job.

**Checks on the merged code.**
- `npm run checks`: exit 0 (all seven, run on this Mac).
- `npm run check:dead`, `verify:ipc`, `verify:exports`, `verify:architecture`: exit 0.
- The changed specs, `src/main/cli/rtk`, `claude-env-pack.spec.ts` and `remote-cli-spawn-params.spec.ts`: exit 0,
  26 files, 402 tests.
- The plan's `npm run test:quiet -- src/main/cli/rtk src/main/instance/lifecycle src/main/core/config`: exit 1, 1 of
  1,928 failed. `restart-fresh-queue-history.spec.ts` passed its 20-second limit at load averages of 80 to 170. Run
  alone it passed in 8.9s (exit 0). This job does not change it.

The full suite was not run (the verifier's). This Mac has no remote-checks setup, so tests ran locally.
