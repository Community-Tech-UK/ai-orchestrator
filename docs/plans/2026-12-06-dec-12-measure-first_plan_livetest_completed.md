# Measure first: settle the output-compression trial and count four possible token leaks: live checks

Status: both checks run and passed on 21 December 2026 (see the notes under each box). The run found two faults in the compression report, LT-1431 and LT-1432, fixed in the same job. Deferred from [2026-12-06-dec-12-measure-first_plan.md](2026-12-06-dec-12-measure-first_plan.md); only the queue coordinator may close it.
Prerequisites: the build from this plan on `main` (`npm run audit:rtk-trial` prints a `Setting to apply:` line and `npm run audit:token-leaks` exists); no test copy of Harness; the checks run on James's Mac from the root checkout because the cost records and Claude transcripts are his.
Remediation flow: [campaign runbook](livetest-campaign-runbook.md), [standing register](livetest-remediation-register.md). A reproduced defect becomes a new LT-NNN row in the register (node scripts/next-lt-id.mjs --reserve); per-check evidence stays here.

Neither check needs a test copy of Harness: do not start dev-app.js. Each runs commands from the root checkout that read Harness's own data and Claude's transcripts on this Mac, read-only. Check 1 also writes one setting, rtkAutoApproveScope, and both may write a follow-up plan file. James has already asked for that setting write (the December list's item S8: the report's answer is applied and he is told afterwards), so no check here waits for him and none is marked "Needs you" for saying "this Mac" or for writing that setting.

A check whose date has not come is left exactly as it is: its box open, with no "> Passed", "> Failed" or "> Needs you" line under it, and one sentence in the job's summary saying it is not yet due. The same goes for a check that wrote a "Wait" or "Run again" note with a later date. A dated check can run up to a week late; that is expected.

Where the presence check fails (the job is on another computer, or the data folder cannot be read), where $AIO_MCP is missing, or where a report says no-data or reads no files, leave the box open with no mark and say so in the summary. That is a failed read, not a result: change no setting and write no follow-up plan on it. Do not use the Settings page and do not look for the data elsewhere.

Results, the dates a later run needs and every "For James:" line are written under the check's own box in this file as dated notes, never in the plan. A box is ticked only when its last point says so.

- [x] **Check 1. The RTK trial settles its setting. Due: on or after 21 December 2026.** Why it cannot run in a job: it reads James's real cost records and Claude transcripts on his Mac, and the trial's 28 days end on 20 December. It is read-only apart from one setting write.
  1. Presence check, in the root checkout: `test -d "$HOME/Library/Application Support/harness/cost-attribution" && echo here` and `echo "${AIO_MCP:+cli}"`. If either prints nothing, or a command fails with `EPERM`, leave the box open with no mark, say so in the job's summary and stop this check. Do not look for the data elsewhere.
  2. Run `npm run audit:rtk-trial -- --since 2026-11-22` and find the line that begins `Setting to apply:` (it comes after the verdict lines, before the closing note), and the line that begins `Sessions:`. Copy the counts and verdict lines (no ids) under this check's box as a dated note.
  3. If the value is `no-data`, or the command fails: this is a failed read, not a result. Change no setting, write no removal plan, do not count it as a `wait`. Write a dated note under the box (`Not read (<date>): <the Sessions line or the error's last line>`), leave the box open with no mark and stop. A later night runs it again.
  4. If the value is `wait`: write `Wait (<date>): run again on or after <date plus 7 days>` under the box, with the `Sessions:` and `Sample ready:` lines, leave the box open with no mark and stop. On a run on or after that date, a second `wait` means `off`: carry on at point 5 with `off`. Only a `Wait` note already in this file counts as the first one; a `Not read` note never does.
  5. Otherwise apply the value: `$AIO_MCP settings set rtkAutoApproveScope '"<value>"'`, then `$AIO_MCP settings get rtkAutoApproveScope` must print the same value. (The report never answers plain `on`; October's rule is that a failing test gives `off`, all passing gives `sessions-only`, and an undecided report is settled by shell calls per session alone: `sessions-only` at 1.05 or less, `off` above it or when it cannot be counted.)
  6. Write the follow-up plan `docs/plans/2026-12-21-rtk-trial-code-removal_plan.md` (use the day you run it in the name; untracked; the repository's plan layout) and stop there: this check does not build it. It removes the trial and keeps the setting: the `trial` value and its migration (a stored `trial` becomes the value just applied), arm assignment and stamping, the trial fields on cost rows (rows already written keep theirs), `rtk-trial-attribution.ts`, `rtk-trial-info.ts` and its handler, the trial panel on the Savings tab, `scripts/rtk-trial-report.mjs` with its specs and `audit:rtk-trial`, and the setting's description. List the files from `rg -l "rtkArm|rtkTrial|rtk-trial|'trial'" src scripts` and name which stay (the `sessions-only` hook path stays when the answer is `sessions-only`).
  7. Record under this check's box: the date, the six test lines, the value applied, and a plain line of the form `For James: Output compression in auto-approve sessions is now "<Off | On for sessions, off for loops>" (<date>): <one sentence of the numbers>. The plan to take the trial out is <link to the follow-up plan>.` Use the names the Settings page shows (`src/shared/types/settings-metadata-integrations.ts:138,141`), not the stored value, and do not write the compression tool's own name. Put the same line in the job's summary, which is where James is shown it. Tick the box. This is told afterwards, never asked.

  > Passed (2026-12-21)

  **Result, 2026-12-21.** Presence check printed `here` and `cli`. `npm run audit:rtk-trial -- --since 2026-11-22`:

  - `Sessions: 1966 with RTK, 1930 without.` Sample ready: yes. Recommendation: off. `Setting to apply: off.`
  - `FAIL — G1 rewritten-call failures: rewritten 4.1% vs other 2.0% (Δ 2.1pp; limit 1pp)`
  - `PASS — G2 Bash calls per session: 24.6 vs 25.4 per session (ratio 0.97; limit 1.05)`
  - `PASS — G3 turns per session: 1.1 vs 1.1 per session (ratio 0.99; limit 1.05)`
  - `NOT MEASURED — G4 loop verify/stuck signals: needs Phase 2 B6 loop telemetry`
  - `NOT MEASURED — G5 retry-after-rewrite: not measured: 13 on-arm Bash calls lack hook decisions`
  - `FAIL — Benefit: shorter tool results: median 563 vs 604 chars (6.9% shorter; need 30%)`
  - `PASS — Cost per turn: $1.2681 vs $1.2968 (-2.2%; ceiling +2%)`
  - Applied: `settings set rtkAutoApproveScope '"off"'` (old value `trial`); `settings get` then printed `off`. These lines come from the report with the LT-1431 and LT-1432 fixes. The unfixed report on `main` also answered `off`, but only because it could not read some transcript lines.

  For James: Output compression in auto-approve sessions is now "Off" (21 December 2026): shortened commands failed 4.1% of the time against 2.0% for the others, and their output was only 7% shorter where 30% was needed. The plan to take the trial out is [the removal plan](/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/2026-12-21-rtk-trial-code-removal_plan.md).

- [x] **Check 2. The four S9 counts. Due: the first live-check run after this plan lands.** Why it cannot run in a job: it reads James's real transcripts and cost records. First the presence check, in the root checkout: `test -d "$HOME/Library/Application Support/harness/cost-attribution" && echo here`; if it prints nothing or fails with `EPERM`, leave the box open with no mark, say so in the summary and stop. Then `mkdir -p _scratch/measure-first` (ignored by git), run each count from the root checkout with `--since` set to 30 days before the run (for example `2026-11-06` for a run on 6 December), and keep each output in `_scratch/measure-first/<mode>-<run date>.txt`. If a count's coverage says it read no files or no cost rows (the coverage line says `read nothing`), that is a failed read: write `Not read (<date>)` under the box, leave it open with no mark and stop.
  1. `npm run audit:token-leaks -- repeat-reads --since <date>`. First read the coverage lines: if no entry had a `version`, or every one was excluded, record "version not visible in transcripts" and treat the verdict as `not-enough-data`. `not-enough-data`: record the numbers and "not measurable in this window"; nothing is built and it is not run again (the list: one count, run once). Verdict `follow-up-plan`: write `docs/plans/<run date>-repeat-reads_plan.md` (one step: a short instruction line for machine-started sessions not to re-read an unchanged file, following `docs/prompt-engineering-house-style.md`; one step recording that the register entry "File rereads as a major savings lever" has met its reopen condition; its own measurement of the same count afterwards) and stop. `build-nothing`: record the numbers; nothing else.
  2. `npm run audit:token-leaks -- skill-list --since <date>`. Read the list of attachment types and confirm which one is the skill list. Record the numbers and the reason. Nothing is built whatever the number.
  3. `npm run audit:token-leaks -- first-request --since <date>`. Verdict `follow-up-plan`: write `docs/plans/<run date>-first-request-cache-misses_plan.md` (one step: compare the opening text of two first requests of a named group to find what differs, using the session's saved prompt; one step to fix what differs; measured again by this same command) naming the groups, and stop. `not-enough-data`: write `Run again (<date>): first-request on or after <date plus 14 days>` under the box and leave the box open with no mark once points 1, 2 and 4 are recorded; on that later run do this point only, and if still short record "not measurable" and tick. `cannot-tell`: record the bounds and the groups and the sentence "the first request could not be seen for these groups, so nothing is concluded"; nothing is built and it is not run again. `build-nothing`: record the numbers. In every case record how many first requests carried a different model from their row (the "first request model differs from its row" figures and the last line of the counts); if that is more than half of the Claude first turns, add "the first request may be a side request: the Claude figures are unconfirmed" and treat a `build-nothing` as `cannot-tell`.
  4. `npm run audit:token-leaks -- tool-output --since <date>`. Record the Bash share, the helper and main split and the compression ceiling. Nothing is built whatever the number; Codex's kept tool output is "not counted" and is recorded so.
  5. Write the four verdicts, numbers and dates under this check's box as a dated note and tick it, unless point 3 left a `Run again` note, in which case the box stays open until that run. Evidence is the numbers; none of it is a question.

  > Passed (2026-12-21)

  **Result, 2026-12-21.** Presence check printed `here`. All four counts ran with `--since 2026-11-21` (30 days); every one read its files (7,750 transcripts, or 187,594 cost rows) and none says `read nothing`. Outputs: `_scratch/measure-first/<mode>-2026-12-21.txt` in the root checkout.

  1. `repeat-reads`: **build-nothing**. Versions visible (2.1.330 to 2.1.354). 26,915 Read calls, 389 repeats (1.45% of reads); 93.7 million tokens re-read (modelled), 0.16% of 60.2 billion input tokens. Under the 3% line.
  2. `skill-list`: **build-nothing**. The skill list is the attachment type `skill_listing`: 608 resends across 619 shortenings (17,369,688 characters). The tool's skill total also counts `invoked_skills` (36, 283,745 characters): 644 resends, 4.41 million tokens resent, 371.7 million re-read, 0.62% of input tokens (modelled). Nothing is built (declined 10 October).
  3. `first-request`: **cannot-tell** for `claude/unknown`, `codex/child` and `codex/plan-queue`; the first request could not be seen for these groups, so nothing is concluded. Bounds (miss share among first turns with a warm peer): claude/unknown 0% to 100% of 55; codex/child 1.43% to 100% of 70; codex/plan-queue 0% to 100% of 713. Proved under 25%: claude/automation 1.13% of 177; claude/chat 7.46% to 10.53% of 228; claude/plan-queue 5.08% to 6.72% of 1,339. All other groups had fewer than 30. First requests with a different model from their row: 0 of 1,714 read, so the side-request warning does not apply. Not run again.
  4. `tool-output`: **build-nothing**. Bash share of result text: main sessions 60.2%, helpers 55.5%. All tool results re-read: 21.55% of input tokens in main sessions, 28.87% in helpers (Bash alone 12.72% and 15.17%). Compression ceiling: 3.81% main, 4.55% helpers (modelled). Codex's kept tool output: not counted.

  No count asked for a follow-up plan. The unfixed scripts on `main` gave the same four verdicts (they skipped 521 lines, LT-1431).

## Evidence run — 2026-12-21

Run on James's Mac by the Plan Queue live-check job; no dev app (the checks say not to start one). The fixed scripts were run from the job's worktree, the unfixed ones from the root checkout; both read the same data under the home folder, read-only. The one write was the setting in check 1.

**LT-1431 (transcript lines split in the wrong place).** First run of check 1 printed `Setting to apply: off` with every test `NOT MEASURED` because of 242 unparsable transcript lines. Across 4,951 main transcripts, splitting at newlines only left 0 unparsable lines; Node's `readline` left 415 broken pieces, all in the 25 files holding U+2028 or U+2029. With only this fixed the report answered `sessions-only`.

**LT-1432 (gaps hid failed tests).** That `sessions-only` came from G1 being voided by 1 call with no result, and G1 and Benefit by 13 calls with no hook record, out of 48,415. The observed results failed both. A failed test now stands despite a gap; a gap still withholds a pass.

**Is the failure gap real?** Comparing identical command text in both groups: shortened runs failed 31 of 396 (7.8%); the same commands unshortened failed 3 of 400 (0.8%; 1.0% when weighted to the same mix). So the higher failure rate is not only down to which commands get shortened.

**Excluded entries checked.** The counts exclude about 234,000 entries with no timestamp. All are `api-request-blob` copies; none comes before its original (0 of 374,884 tool calls, 374,840 results and 347,374 messages), so nothing is undercounted. Seven results exist only as copies.

**Code checks after the fixes.** `npm run checks` passed all seven (test Mac). `npm run test:quiet` passed: 4,336 files, 59,007 tests (Windows PC).

## After the independent check — 2026-12-21

**Calls with no hook record.** The first LT-1432 fix counted such a call as not rewritten, so one could decide G1. It now counts in neither group. Two specs failed on the old code and pass now. The five trial-report and transcript spec files pass (102 tests).

**Check 1 re-run with that change** (real records, `--since 2026-11-22`): `Sessions: 1966 with RTK, 1933 without.` `FAIL — G1: rewritten 4.1% vs other 2.0% (Δ 2.1pp; limit 1pp)`, `FAIL — Benefit: 6.9% shorter; need 30%`, `Setting to apply: off.` `settings get` printed `off`, so nothing was written. The result and the "For James:" line above stand.

**Removal plan.** It now places every file that `rg -l "rtkArm|rtkTrial|rtk-trial|'trial'" src scripts` finds (68) into delete, edit or leave alone, plus the files the search misses.

**Code checks after this change.** `npm run checks` passed all seven. `npm run test:quiet` passed: 4,336 files, 59,009 tests (Windows PC).
