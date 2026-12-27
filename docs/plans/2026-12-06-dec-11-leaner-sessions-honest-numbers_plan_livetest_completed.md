# Leaner sessions and honest numbers - live checks

Status: all seven checks have passed. LC1, LC3, LC4, LC6 and LC7 on 2026-12-21; LC2 again on 2026-12-26 with a corrected
script (LT-1433), which is on the branch `queue/2026-12-06-dec-11-leaner-sessi-a9f5f3`, not yet on `main`; LC5 on
2026-12-25: the trial found no difference, and the repository map is switched off. Open, outside these checks: some chats
have saved less usage than Claude counted (LT-1434).
Next: independent verification again, after the two faults the second verification found in LC2's script were fixed on
26 December (last section).
Prerequisites: a Harness build containing all ten steps, installed and restarted by James. No test copy of Harness is
needed (see the first paragraph below).
Owner: [2026-12-06-dec-11-leaner-sessions-honest-numbers_plan_completed.md](2026-12-06-dec-11-leaner-sessions-honest-numbers_plan_completed.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced failure there.

Everything provable without the running app is proved in the plan (specs, the repository-map report's own spec, and the
Step 8 probe). These checks read what a rebuilt and restarted Harness has written since.

- No check here needs a test copy of Harness: do not start dev-app.js. Each runs commands from the checkout that read Harness's own data on this Mac read-only: the cost-attribution files, the session-policy log, the app log, the memory database opened read-only, and Claude's transcripts through the report. LC7 runs the installed claude command once in a temporary folder. Only LC5 changes anything: the one setting injectRepoMap, and only on a "no difference" verdict. The December list asks for exactly that (item S4: "If there is no difference, it is switched off for Claude and Codex"), so no check here waits for James and none is marked "Needs you" for saying "this Mac" or for writing that setting.
- A check whose date has not come is left exactly as it is: its box open, with no "> Passed", "> Failed" or "> Needs you" line under it, and one sentence in the job's summary saying it is not yet due. A night on which nothing in this file could run may make the nightly run leave the file out for up to seven days, so a dated check can run up to a week late. That is expected.
- Presence check, before any check: test -d "$HOME/Library/Application Support/harness/cost-attribution" && echo here. If it prints nothing or any command fails with EPERM (the job is on another computer, or the data folder cannot be read), leave every box open with no mark and say so in the summary. The same for LC5's setting when $AIO_MCP is missing, and for LC7 when the claude command is missing or asks to sign in. Do not use the Settings page and do not look for the data elsewhere.
- Results and the dates later checks need are written under the check's own box in this file, never in the plan. Write counts, dates and figures only: never a session, instance or account id, a path inside a project, or an email address. A defect goes in the remediation register (node scripts/next-lt-id.mjs --reserve).

Reading older figures: cost rows from before the build day (LC1) keep their known errors. At least 13 turns of November hold a chat's running total, and helper counts taken from helper transcripts since 13 November count a continued helper from its start each time. After the build day one case remains by design: when Harness restarts, a helper that is then continued is counted from its start once.

A swapped session keeping the full instructions (Step 9) has no live check here: its specs read the real spawn options.

## Live checks

In the commands, `D` is `"$HOME/Library/Application Support/harness"` and "the files since the build day" are
`$D/cost-attribution/cost-attribution-<day>.jsonl` for the build day and every later day.

- [x] **LC1. Build day, and helper tokens on new rows.**
  Find the first day whose file has a row with a turn label:
  `for f in "$D"/cost-attribution/cost-attribution-*.jsonl; do jq -e -s 'any(.[]; .turnStart != null)' "$f" >/dev/null && { basename "$f"; break; }; done`.
  Nothing printed: the running Harness is older than this plan; leave every box in the file open with no mark. Otherwise
  write `build day <date>` under this box. Then, over the files since the build day,
  `jq -s '[.[] | select(.source=="instance-turn" and .modelUsage != null)] | length'`. One or more: passed, with the count.
  None and the build day is two or more days ago: failed. None and it is sooner: leave open.
  > Passed (2026-12-21)

  build day 2026-12-10. Rows with per-model figures since then: 5,804.

- [x] **LC2. No running totals (due 7 days after the build day).**
  Chats Harness ran on the test Mac or the Windows PC have their saved turns here and their transcripts there, so copy
  those first, helpers' included (about 1.3 GB, one to three minutes; `_scratch/` is ignored by git; remove the copy
  afterwards):
  `mkdir -p _scratch/other-projects && rsync -az -m --include='*/' --include='*.jsonl' --exclude='*' ct-test-mac:.claude/projects/ _scratch/other-projects/`
  and, for the PC, over the connection the remote checks use:
  `ssh -F "$(node -p "require('./scripts/remote-checks/route.js').readConfig().machines.find(m => m.host === 'harness-checks').sshConfig")" harness-checks 'cd /mnt/c/Users/shutu/.claude/projects && find . -name "*.jsonl" -print0 | tar czf - --null -T -' | tar xzf - -C _scratch/other-projects`.
  Then `npm run audit:turn-totals -- --from <build day> --to <day of the run, UTC> --also _scratch/other-projects`
  and read its first line. `--to` leaves out the day of the run: the CLI writes a counter record only when a process
  ends, so a chat still running, such as the one running this check, has turns that cannot have one yet. `Verdict: no
  running totals`: passed, with the counts. `Verdict: suspect turns found`: failed, with the counts and days. `Verdict:
  not enough compared` (under 9 Claude turns in 10 are compared: they sit between two counter records whose growth their
  saved turns match to the token, and each turn after a chat's first is smaller than the counter stood at when it was
  saved; 1 in 100 or more are unchecked, or an unchecked turn has no record after it yet): leave open. A turn not
  compared is unchecked unless it is smaller, in dollars and in tokens, than what its chat's cleared turns (compared, or
  passed by this same rule) saved before it and the counter held; or, in a chat with no record yet, is the first turn of
  a chat shown to start at 0 or is smaller than the cleared turn just before it. A turn after a chat's first that saved
  no less than the counter stood at, by its last record and the requests since then in the transcripts, is a finding,
  unless usage missing from the transcripts may explain it, which leaves it not compared. The script's opening comment
  gives its comparisons with Claude's own running counter and what they cannot see. It replaced a flat 300 million limit
  (LT-1433). It can still flag correct turns, for example a turn over 300 million that is not compared and is bigger
  than everything its chat's cleared turns saved before it, or a chat whose CLI counter restarted: look at a finding
  before calling it a fault. Since 25 December each turn is held against the counter in dollars too, and a turn not
  compared is also ruled out when it saved less than the counter stood at. Since 26 December a turn is also not compared, and not ruled out by the counter, when it may be
  an earlier turn's running total saved late beside a turn that was never saved. When the verdict is `not enough compared` only
  because turns are waiting for a record (the count is at the end of the fourth line), run it again with `--to` a day
  earlier: a chat that has run on since the day before has no record for that day yet.
  > Passed (2026-12-26)

  Run on 26 December, 19:29 UTC, with the script corrected after the second verification of this round (last section),
  `--from 2026-12-10 --to 2026-12-24` and both computers' transcripts copied afresh: no running totals. 6,713 Claude turns
  with saved usage, 6,282 of them (93.6%) compared. Not compared: 378 where the counter grew more than was saved
  (LT-1434), 15 with no record after them, 1 before the first record of a chat not shown to start at 0, 27 in a stretch
  with a turn saved without per-model figures, and 10 that may be an earlier turn's running total saved late (new: the
  script counted these as compared before). Of those 431, 415 are ruled out and 16 (0.24%, of 10, 12 and 13 December) are
  unchecked; none is waiting for a record. No finding of any kind. With `--to 2026-12-25` it still reads `not enough
  compared`, only because 22 turns of 24 December wait for a record: 8,005 turns, 7,329 compared, 38 unchecked, no finding.
  Control with `--from 2026-11-01`: the same 7 chats, 165 turns, 26 November to 7 December.

  Run again on 26 December, 12:54 UTC, with the script corrected after verification (last section), the same arguments and
  both computers' transcripts copied afresh: the same figures as the run of 25 December below, and no running totals. The
  November control finds the same 7 chats and 165 turns.

  Run on 26 December, 08:19 UTC, with the script corrected for counter records under a second apart, the same
  arguments and both computers' transcripts copied afresh: the same figures as the run of 25 December below, and no
  running totals.

  Run on 25 December, 14:54 UTC, with the script as corrected that day, `--from 2026-12-10 --to 2026-12-24` and both
  computers' transcripts: no running totals. 6,713 Claude turns with saved usage, 6,292 of them (93.7%) compared. Not
  compared: 378 where the counter grew more than was saved (LT-1434), 15 with no record after them, 1 before the first
  record of a chat not shown to start at 0, 27 in a stretch with a turn saved without per-model figures. Of those 421, 415
  are ruled out and 6 (0.09%, of 10 and 12 December) are unchecked; none is waiting for a record. No finding of any kind.
  With `--to 2026-12-25` it reads `not enough compared`, only because 22 turns of 24 December wait for a record: 8,005
  turns, 7,289 (91.1%) compared, 28 unchecked, no finding. Two chats have run on since that day, and the Windows PC ended
  some sessions without writing a record. The largest turn that day, 1,141,537,369 tokens, is no running total: the
  counter grew 1,143,580,561 around it and would have stood at about 1,749 million.
  Control with `--from 2026-11-01`: the same 7 chats, 165 turns, 26 November to 7 December.

  The run of 24 December, before those corrections:

  Run on 24 December, 10:28 UTC, with the corrected script, `--from 2026-12-10 --to 2026-12-24` and the test Mac's
  transcripts: no running totals. 6,713 Claude turns with saved usage, 6,292 of them (93.7%) compared. Not compared: 378
  where the counter grew more than was saved (LT-1434), 15 with no record after them, 1 before the first record of a
  chat not shown to start at 0, 27 in a stretch with a turn saved without per-model figures, 0 left open by missing
  transcript usage. Of those 421, 405 are ruled out by size or as a fresh chat's first turn; 16 (0.24%) are unchecked
  and none is waiting for a record. Largest turn 398,374,190; 2 over 300 million, neither flagged; 0 stretches where
  saved turns add up to more than the counter grew; 0 turns that saved no less than the counter stood at and more than
  they can have spent. (The 05:50 UTC run, before that last rule, gave the same figures.)
  Without the test Mac's transcripts it reads `not enough compared`: 72 turns in 67 chats have no transcript on this Mac,
  and all 67 are on the test Mac.

  The 16 unchecked, all from 10, 12 and 13 December: 4 turns saved with dollars only; 1 first turn of a chat not shown to
  start at 0; 5 in three chats, in stretches that grew more than was saved, each bigger than what its chat's cleared turns
  had saved before it; and 6 in five chats not shown to start at 0, each 0.1% to 4.4% of the counter at its chat's first
  record.

  Control, the same time, with `--from 2026-11-01`: 7 stretches holding 165 turns in 7 chats, on days from 26 November
  to 7 December, all before the build day. The script as it was on 22 December gives the same 7 on the same data. The 10
  it found then included older chats whose transcripts Claude has since deleted.

  Earlier results, from the script before its correction on 24 December (kept as a record; they are not the pass):

  Run on 22 December, 06:51 UTC, with `--from 2026-12-10 --to 2026-12-22`: no running totals. 5,647 Claude turns with
  saved usage, 5,236 of them (92.7%) compared: each sits between two counter records (or before the first record of a
  chat shown to start at 0) and the turns saved there add up to what the counter grew, to the token. Not compared: 347
  where the counter grew more than was saved (usage never saved, LT-1434), 4 in a stretch that also holds turns from
  other days, 25 with no record after them yet, 9 in chats with no transcript on this Mac, 1 before the first record of
  a chat not shown to start at 0, 25 in a stretch with a turn saved without per-model figures. Of those 411, 391 are
  smaller than what their chat saved before them, or are a fresh chat's first turn; 20 (0.35%) are unchecked and none is
  waiting for a record. Largest turn 398,374,190; 2 over 300 million, both smaller than what their chat had already
  saved; 0 stretches where saved turns add up to more than the counter grew.

  The 20 unchecked: 9 first turns of chats with no transcript here (63 thousand to 2.8 million tokens); 6 in the first
  stretch of 5 forked chats, which saved 0.1% to 4.7% of the counter at their first record (that counter starts from
  the parent's usage, so none of these turns holds it); 3 turns of 19 to 20 million in stretches that grew more than was
  saved, each bigger than everything its chat had saved before; 1 turn saved with dollars only; 1 first turn of a chat
  whose first message is also in a transcript Harness did not run.

  Run again on 22 December, 07:48 UTC, after a fifth review changed three rules in the script, with the same
  arguments: the same figures, line for line, and no running totals. The changes: a stretch that also holds turns from
  other days is now judged when those turns alone fit what the counter grew (a running total handed back into it was
  hidden); a row saved after the last record now goes only to the stretches at the end of its chat, and to an earlier
  stretch only when every later one is then accounted for (it could fill an earlier gap that merely matched its
  amount); and a turn over 300 million that the counter matches exactly is no longer flagged. Each has a spec that
  fails on the earlier script. The `--from 2026-11-01` run below gave the same 10 stretches, 186 turns and 10 chats.

  Run the same morning without `--to` it read `not enough compared`: 2 turns of 22 December, both in one chat still
  running (its last record was written on 21 December), were waiting for a record.

  That the rule sees the fault it is for: run with `--from 2026-11-01` it finds 10 stretches holding 186 turns, one in
  each of 10 chats, on days from 22 November to 7 December only (all before the build day). A stretch that saved more
  than its counter grew hands its earliest turns back, as a late row would be, so each chat's excess gathers in its
  earliest stretch. November rows have dollars but no per-model figures, so they are found by dollars and none of them
  count as compared. The token comparison is shown by the spec.

  The old rule (no turn over 300 million) failed with `over` 2: 15 December, 398,374,190, and 19 December, 332,803,126.
  Neither is a running total:

  - 19 December row: the chat's saved rows, summed from its first turn, equal the CLI's counter at the first record after
    this turn (02:59 UTC) to the token, 1,459,234,561. Nothing in it is unexplained.
  - 15 December row: no record falls next to this turn. Between the records either side (14 December 22:38 and
    15 December 23:58 UTC) the counter rose 1,142,033,154 and the saved rows 1,138,506,274. The counter already stood at
    1,787 million before the turn, so the row does not hold the chat's total.

- [x] **LC3. Turn labels (due 7 days after the build day).**
  Over the same files:
  `jq -r 'select(.source=="instance-turn") | .turnStart // "none"' <files> | sort | uniq -c`. Passed when `person` and
  `first-prompt` both appear and every other value is `none`, `queued`, `carry-on`, `other-session` or a name in
  `InternalInputSource` (`src/shared/types/input-provenance.types.ts`). Write the counts.
  > Passed (2026-12-21)

  first-prompt 3,912; none 3,563; plan-queue 456; person 385; async-work-continuation 303; queued 295;
  provider-limit-resume 175; global-pause-resume 94; waiting-check-in 38; browser-gateway 29; parent-agent-message 12;
  global-pause-note 8; crash-turn-continuation 6; announce-then-halt-continuation 4. Every value is on the allowed list.

- [x] **LC4. Lean starts (due 7 days after the build day).**
  `/usr/bin/grep -rh "Left out browser and desktop instructions" "$D/logs" | /usr/bin/grep -c queue-worker`, and the same
  with `quiet-automation`. Write both counts. `queue-worker` one or more: passed (no scheduled job may have had ten quiet
  runs yet, so a `quiet-automation` count of 0 is not a failure). `queue-worker` 0: leave open; 21 days after the build
  day, failed.
  > Passed (2026-12-21)

  queue-worker 211; quiet-automation 134. The app logs still held go back to 2026-12-16 only; every match is a real
  log entry from those logs.

- [x] **LC5. Repository map trial (every night until it settles).**
  The trial ends on 2027-01-20 (`REPO_MAP_TRIAL_ENDS_AT` in `src/main/memory/repo-map-trial.ts`; 42 days after 9 December
  2026). `npm run audit:repo-map` and read its first line.
  - `Verdict: not yet due` or `Verdict: not enough sessions`: leave the box open with no mark. The trial is still running
    and a later night will have more sessions.
  - `Verdict: helps`: change nothing. Write the two averages and counts. Passed.
  - `Verdict: no difference`: `$AIO_MCP settings set injectRepoMap false`, then `$AIO_MCP settings get injectRepoMap` to
    confirm. Write the two averages and counts and `map switched off on <date>`. Passed.
  - `Verdict: not measurable`: the trial has ended without 100 sessions in each arm. Change nothing; the map stays on.
    Write the counts. Passed.
  > Passed (2026-12-25)

  Run on 25 December, 13:40 UTC: `Verdict: no difference` (first event 2026-12-10, due 2026-12-24, ends 2027-01-20). Arm
  on: 113 sessions, average 0.9% of the first ten file reads listed. Arm off: 102 sessions, average 0.9%.
  `injectRepoMap` was `true`; set to `false` and read back as `false`, no restart needed. Map switched off on 2026-12-25.

- [x] **LC6. Brief and hints (due 7 days after the build day).**
  Count from the moment the old app exited for the rebuilt one, not from midnight: what the old build wrote earlier that
  day is not under test (LT-1438). With `<build day>` from LC1:
  `first=$(jq -s 'map(select(.turnStart != null) | .ts) | min' "$D/cost-attribution/cost-attribution-<build day>.jsonl")`
  `B=$(jq -s --argjson first "$first" 'map(select(.event == "process-exit" and .details.shutdownTrigger.source == "electron-before-quit" and .timestamp < $first) | .timestamp) | max' "$D/logs/shutdown.ndjson")`
  `B` is in milliseconds; `null` means the log no longer holds that exit: leave open. With `N` the start of the day after
  the build day, in milliseconds:
  `sqlite3 -readonly "$D/rlm/rlm.db" "select count(*) from project_memory_startup_briefs where created_at >= $B and rendered_text like '%Code index failed%'"`
  and `sqlite3 -readonly "$D/rlm/rlm.db" "select count(*) from wake_hints where last_used >= $N and created_at < last_used - 2592000000"`.
  (If the largest `created_at` in a table is below 1,000,000,000,000 that table counts in seconds: use seconds, and
  2592000.) Both 0: passed. Otherwise failed, with the two counts.
  > Passed (2026-12-21)

  Run on 22 December, 02:17 UTC: `B` 1796865007371 (2026-12-10 01:10:07 UTC), `N` 1796947200000. Both queries read **0**.
  1,061 briefs had been written since `B` and 865 hints used since `N`. Tables count in milliseconds. Counted from
  midnight, as first written, the first query read 2: briefs written at 00:57:58 and 01:05:56 UTC, before that exit.

- [x] **LC7. Claude loads AGENTS.md by itself (any night).**
  Step 8's probe, run on 10 December 2026 in a temporary folder holding only an `AGENTS.md`, answered `MAPLE-41`, so the
  Claude rule was built; this check repeats it on the installed command in case a later Claude version changes.
  `d=$(mktemp -d) && printf 'The project code word is MAPLE-41.\n' > "$d/AGENTS.md" && (cd "$d" && claude -p 'Reply with the project code word from your instructions, or NONE.')`,
  then remove the folder. The answer contains `MAPLE-41`: passed. `NONE`: failed; Harness is leaving out a file Claude
  does not load, and the repair is to take Step 8's Claude rule out again.
  > Passed (2026-12-21)

  Claude Code 2.1.354 answered `MAPLE-41`, both with the command as written and again with all its tools switched off
  (`--tools ""`), so it was given the file at start and did not open it itself. Both temporary folders were removed.

## Evidence run — 2026-12-21

Run on this Mac against Harness's own data, read-only, between about 21:52 and 21:57 local time (00:52 to 00:57 UTC
on 22 December). No test copy was started and no setting was changed. Figures are under each check above.

- LC1, LC3, LC4, LC7: passed as written.
- LC6: passed on further evidence, although the written count was not 0. The check text is left as it was. LC2 was first
  recorded the same way, which was wrong; see the next section.
- LC5: the report said `Verdict: not yet due` (first event 2026-12-10, due 2026-12-24, ends 2027-01-20; arm on 46
  sessions at 1.8%, arm off 49 sessions at 0.4%). The box is left as it was. Because the averages are low, the count
  was spot-checked: of 500 first reads in 95 counted sessions, 5 were listed exactly and 6 shared a file name with a
  listed file, so the low figure is not a path-matching fault.
- Defects filed in this run: none.
- To run `claude` from an agent shell, call the installed program by its full path: the shell's `claude` function
  fails there with `command not found: _ccusage_run`.

## Evidence run — 2026-12-21, after verification

Run on this Mac against the same data, read-only, about 01:20 to 01:45 UTC on 22 December (late on 21 December local
time). No test copy was started and no setting was changed. The verifier rejected LC2's pass.

- LC2: recorded as failed (LT-1433). Figures are under the check.
- LC2, wider comparison: for the 2,496 Claude chats whose counter started on or after the build day, saved usage was
  never above the CLI's counter at any record. So no running total shows in any of them.
- The same comparison found the opposite fault: 70 of the chats compared that had saved nothing for a day end short of
  the counter, by 1,019.7 million tokens in all (LT-1434, cause not established).
- LC5: the report again said `Verdict: not yet due` (due 2026-12-24; arm on 49 sessions at 1.7%, arm off 51 sessions at
  0.4%). The box is left as it was.
- Defects filed: LT-1433, LT-1434.

## Evidence run — 2026-12-21, after the second verification

Run on this Mac against the same data, read-only, about 02:05 to 02:30 UTC on 22 December (late on 21 December local
time). No test copy was started and no setting was changed. The verifier rejected the failed LC2 and LC6's unchanged
startup command.

- LC2: rule replaced by `scripts/turn-total-audit.mjs` (LT-1433) and passed. Figures and the November control are under
  the check. A sentence there comparing the two long turns with the request logs was removed: a fresh review could not
  reproduce its figures without knowing which span had been summed, and the counter figures do not need it.
- LC6: cutoff command added (LT-1438), run as written, passed. Figures are under the check.
- LC5: the report said `Verdict: not yet due` (due 2026-12-24; arm on 50 sessions at 1.7%, arm off 52 sessions at 0.4%).
  The box is left as it was.
- Defects filed: LT-1438.

## Evidence run — 2026-12-22, after the third verification

Run on this Mac against the same data, read-only, about 03:10 to 04:10 UTC on 22 December. No test copy was started and
no setting was changed. The verifier showed two faults in LC2's script on made-up data:

- Two correct turns saved two seconds apart were reported as an over-count: the script gave a record every turn saved up
  to five seconds after it, so the next turn was added too.
- A turn that saved the running total passed when usage after it was never saved: the script counted a turn as compared
  whenever any record came after it, however far, so the unsaved usage hid the over-count.

On the real data, only 2,988 of 5,714 Claude turns had a record within a second before them: the CLI writes one when a
process ends, not after every turn. So the old count of 5,621 "compared" overstated what the counter could check.

- LC2: the script was rewritten (LT-1433). A turn now goes to the first record dated no earlier than a second before it
  was saved, and is compared only when the turns between two records add up to the counter's growth to the token. The
  verifier's two cases are in its spec. On real data the first version of the rewrite flagged 4 stretches; each was the
  same event, 22 rows saved in two seconds on 13 December about 20:20 UTC, 10 to 45 minutes after the CLI counted them,
  and in each the late rows equal to the token what the stretch before them was short. The script now moves such rows
  back only when that makes the earlier stretch match exactly. A fresh reviewer then tried to break it on made-up data:
  both earlier cases were fixed, and three more shapes were found. Late rows behind an empty stretch or spread over two
  records were flagged, and a stretch starting before `--from` could blame an old over-count on a new turn. All three
  were fixed and added to the spec. Two shapes it can still flag are written in the script's opening comment: a row
  saved late after the chat's next row, and a CLI process killed before writing its record. Passed again; figures are
  under the check.
- `npm run test:quiet -- scripts/__tests__/turn-total-audit.spec.ts`: 18 tests passed. `npm run checks` and the full
  `npm run test:quiet` passed.
- LC5: the report said `Verdict: not yet due` (due 2026-12-24; arm on 51 sessions at 1.6%, arm off 54 sessions at 0.4%).
  The box is left as it was.
- Defects filed: none. Why rows were saved late on 13 December is not known: the app logs from that day are gone, and
  the shutdown log has no exit then.

## Evidence run — 2026-12-22, after the fourth verification

Run on this Mac against the same data, read-only, about 05:00 to 07:00 UTC on 22 December. No test copy was started and
no setting was changed. The verifier showed four more faults in LC2's script, three on made-up data:

- A chat's first stretch was counted from 0, so a forked chat's first turn that took its parent's usage would balance.
  Checked with one tiny real fork (two one-word `claude -p` calls in a temporary folder, removed afterwards): the fork's
  transcript starts with a copy of its parent's messages, ids and all, has no `derived-from` line, and its first record
  holds the parent's usage plus its own. The script now counts a first stretch from 0 only when the transcript shows a
  fresh chat: no `derived-from` line naming another chat, and its first message in no other transcript except its own
  forks'. On real data, from 10 to 21 December, 8 chats are not shown to start at 0: 7 forks (6 with a `derived-from`
  line, 1 found only by the copy) and 1 whose first message is also in a transcript Harness did not run. Of the 7
  forks, 5 saved 0.1% to 4.7% of the counter at their first record before it and 2 saved nothing before it, so none
  took its parent's usage.
- A row that matched its own record could be moved to fill an earlier gap. Rows now move back only out of a stretch
  that saved more than its counter grew.
- A correct row saved late with dollars but no per-model figures was flagged. Such rows now move back by dollars, and a
  stretch holding one is never counted as matched to the token.
- A turn with no record after it was only counted. Every turn not compared is now checked by size, and a clean result
  needs every unchecked turn whose transcript is here to have a record after it, and under 1 in 100 unchecked. This
  made the run from inside a running chat wait on that chat's own turns, so LC2 now passes `--to` the day of the run.

A fresh reviewer then tried to break the rewrite on made-up data over five rounds. It found a first-turn rule that
ignored a record before the turn; size bounds taken from records, which a late row can pass; a chat with no transcript
not described in the verdict text; and four shapes of correct late rows flagged as findings. All were fixed: size is
now judged only against what the chat saved before the turn, and a stretch that saved too much hands its earliest turns
back one stretch at a time. What it still cannot see is listed in the script's opening comment (for example a first
saved turn that also holds usage of earlier turns that were never saved, where nothing is counted twice). The last
round ended `VERDICT: PASS`.

- `npm run test:quiet -- scripts/__tests__/turn-total-audit.spec.ts`: 33 tests passed, including each fault above.
  `npm run checks` passed. LC2: passed again; figures are under the check. The November control still finds the same
  10 chats.
- LC5: the report said `Verdict: not yet due` (due 2026-12-24; arm on 57 sessions at 1.5%, arm off 61 sessions at
  0.3%). The box is left as it was.
- Defects filed: none (the faults were in this check's own script, LT-1433).

## Evidence run — 2026-12-23

Run on this Mac against Harness's own data, read-only, about 04:13 UTC on 23 December. No test copy was started and no
setting was changed.

- LC5: not yet due, so its box is left open with no mark. `npm run audit:repo-map` said `Verdict: not yet due` (first
  event 2026-12-10, due 2026-12-24, ends 2027-01-20; arm on 79 sessions at 1.1%, arm off 89 sessions at 0.3%). From
  24 December, an early verdict also needs 100 sessions in each arm; with fewer it reads `not enough sessions`.
- LC2: not run again. `npm run audit:turn-totals` exits 1 on this checkout (no such script). The note under the check
  says why its recorded pass is unconfirmed.
- Register: LT-1433, LT-1434 and LT-1438 had been written only on the parked branch, so the entries this file names were
  missing from `main`. They are now in the register with their current status (LT-1433 as open, not fixed). None of the
  three was reproduced again in this run.
- Defects newly filed: none.

## Evidence run — 2026-12-24

Run on this Mac against Harness's own data, read-only, between about 04:27 and 06:00 UTC on 24 December. The test Mac's
transcripts were copied here to be read and the copy was removed. No test copy was started and no setting was changed.
The last verifier had shown two faults in LC2's script on made-up data; both were reproduced on the old script first:

- A new running total was cleared when its chat had already saved too much before the build day: it was moved into the
  older stretch, which was not judged, and then measured against a sum that held the older over-count. A stretch that an
  audited turn was moved back into is now judged. A turn is now measured only against turns that were themselves cleared,
  and so is a turn over 300 million.
- A transcript holding only a line about the chat counted as proof that the chat started at 0. It now takes a transcript
  that begins with a line with no parent and holds a reply with usage from before the chat's first saved turn.
- Two fresh reviewers then found close variants on made-up data, all fixed: a running total after a counter record of no
  usage equalled the growth from it and counted as compared (such records are now left out); a transcript beginning
  where the chat was compacted counted as its beginning; a turn was measured against turns the counter had lost to a
  killed process; a turn was measured in tokens but not in dollars; and a second, partial copy of a fork's transcript
  could hide that it was a fork.
- One real turn then had nothing to be measured against: the second turn of a chat of 13 December that never got a
  counter record, 77,469 tokens after a first turn of 144,933. A rule for chats with no record was added for it: a turn
  smaller than the cleared turn just before it holds no running total, because a counter that held that turn would stand
  higher and one that lost it started again from 0. The figures on the real data are the same as before these fixes.
- New: `--also <dir>` reads transcripts copied from another computer.
- `scripts/__tests__/turn-total-audit.spec.ts`: 49 tests passed. Run against the old script, the ten tests for the faults and
  rules above fail.
- A third fresh reviewer ended `VERDICT: PASS`; two test cases and a comment were tidied after it. The full
  `npm run test:quiet` (59,486 tests) and `npm run checks` passed on the Windows PC.
- LC2: passed; figures are under the check.
- LC5: due, but `npm run audit:repo-map` said `Verdict: not enough sessions` at 04:46 UTC (first event 2026-12-10, due
  2026-12-24, ends 2027-01-20; arm on 96 sessions at 1.0%, arm off 93 sessions at 0.9%; 100 needed in each). The box is
  left open with no mark.
- Register: the 23 December entry above says LT-1433, LT-1434 and LT-1438 were put in the register on `main`. They are
  not there; that work was on a cancelled branch. They are on this file's own branch and reach `main` when it lands.
- Defects newly filed: none.

## Evidence run — 2026-12-24, after verification

Run on this Mac against Harness's own data, read-only, between about 09:20 and 10:30 UTC on 24 December. No test copy was
started and no setting was changed. The test Mac's transcripts were copied here to be read and the copy was removed.
The verifier showed two more faults in LC2's script on made-up data; both were
reproduced first and give the right verdict now:

- A running total counted as compared when the same amount was never saved after it, because only the sum of a stretch
  was matched. Each turn after a chat's first is now also held against what the counter stood at when it was saved: the
  last record plus the requests since then in the transcripts, helpers' included. One that saved no less than that is a
  finding when it is also more than the chat can have spent by then. On the real data none of the compared turns is. To
  see how much this catches, a hidden running total was planted, one at a time, in each of the 3,386 compared turns
  after a chat's first: the rule found 3,308 (97.7%) and left 3 not compared. It misses one when requests the turn did
  not count, such as a helper's still running, were made before its row was saved; the script's opening comment says so.
- Two rows saved after both of their records were only half placed: the last stretch took the first row and the search
  stopped. It now starts from the earliest stretch, so as many stretches as possible are filled.
- Three fresh reviewers then found three false alarms in the new rule on made-up data, all fixed: a workflow's helpers
  write their transcripts one folder deeper, which was not read; a chat's first turn saved a few seconds late was
  flagged when the next turn spent the same amount; and a long turn after a very short one was flagged when the chat was
  compacted, because the counter holds that request and no transcript line shows it. The last kind is now left not
  compared, also when the row before it was saved late.
- `scripts/__tests__/turn-total-audit.spec.ts`: 55 tests passed, including both faults and the three false alarms.
  A fourth fresh reviewer ended `VERDICT: PASS`. The full `npm run test:quiet` (59,546 tests) and `npm run checks` passed
  on the Windows PC, on the final code.
- LC2: passed again; figures are under the check. The November control finds the same 7 chats.
- LC5: `npm run audit:repo-map` said `Verdict: not enough sessions` at 09:41 and 10:39 UTC (arm on 96 sessions at 1.0%, arm off 93
  sessions at 0.9%; 100 needed in each). The box is left open with no mark. Only more real sessions, or the trial's end on
  2027-01-20, can settle it.
- Defects newly filed: none (the faults were in this check's own script, LT-1433).

## Evidence run — 2026-12-25, after the second verification of this round

Run on this Mac against Harness's own data, read-only, between about 13:40 and 15:30 UTC on 25 December. No test copy was
started. The test Mac's and the Windows PC's transcripts were copied here to be read; the copies were removed. One setting
was changed, by LC5's own instruction.

- LC5: passed. The report gave its first verdict, `no difference`, and the map was switched off. Figures are under the
  check.
- LC2: the verifier showed three faults in its script on made-up data. All three are in the spec and give the right
  verdict now:
  - A running total in dollars was hidden when a later turn was saved without the same dollars, because single turns were
    checked in tokens only. A turn is now also a finding when it saved no less than the counter's dollars and over 1.25
    times the most its own tokens can have cost, at the price the counter grew at. The transcripts show no dollars, and
    Claude Opus 5.6 charges cached reads at a different share from older models, so the price is taken from the counter.
  - A new running total was only "unchecked" when it shared its record with a row that was over before the build day.
    Single turns are now checked whatever their stretch adds up to.
  - A correct turn failed because of a running total saved after `--to`. The stretches are now
    judged with the audited turns placed on their own.
- Two real cases of 24 December then came up. A correct turn of 1.14 billion tokens was flagged by size alone; a turn that
  saved less than the counter stood at is now ruled out by that. And 64 turns had no transcript here: the sessions ran on
  the Windows PC, whose transcripts are now copied too.
- Three fresh reviewers then found more on made-up data, all fixed and in the spec: correct turns blamed for one outside
  the audited days when usage was also never saved, not shown, or over in dollars only; a correct turn blamed after a row
  saved late; a correct fast reply, which costs twice the usual price; and a dollar total ruled out by prices averaged
  over two models (each model is now priced from its own figures in the counter). Two rare false alarms they named, many
  web searches and another computer's clock, are listed in the script's opening comment.
- How much the turn-by-turn check catches: a running total was planted, one at a time, in each of 4,652 real turns after
  a chat's first (10 to 24 December), with as much never saved. Planted in tokens and dollars, 4,651 were found; in tokens
  alone, 4,527 (97.3%), with 7 left not compared; in dollars alone, 4,618 (99.3%). No real turn is a finding.
- `scripts/__tests__/turn-total-audit.spec.ts`: 65 tests passed. A fourth fresh reviewer ended `VERDICT: PASS`.
  `npm run checks` passed. The full `npm run test:quiet` ran on the Windows PC on the final code: 59,935 of 59,941 tests
  passed and it exited 1. The six that failed (one in `dev-app.spec.ts`, five in `remote-run-winworker.spec.ts`) start
  Windows PowerShell from the PC's Linux side, which cannot start Windows programs at present: its `WSLInterop`
  registration is missing. The verifier saw the same six fail on the base branch. Nothing here touches those files.
- Defects newly filed: none (the faults were in this check's own script, LT-1433).

## Evidence run — 2026-12-26, after the verification that parked this job

Run on this Mac against Harness's own data, read-only, between about 07:30 and 08:40 UTC on 26 December. No test copy was
started and no setting was changed. Only LC2 was run again; the other checks stand.

- The verifier showed one fault in LC2's script: two correct turns were reported as an over-count when their counter
  records were half a second apart. A turn was placed at the first record it was within a second of, so the second turn
  went to the first turn's record. It now goes to the last record dated in the second before it was saved, or else to the
  first one after. A turn saved between two records and within a second of both moves to the later one when the earlier
  one's stretch is over. Reproduced first: the new spec test fails on the earlier script with `suspect turns found`.
- It is not only a made-up case: the test Mac's and the Windows PC's transcripts hold one pair of counter records under a
  second apart, of 157 pairs.
- Made-up chats with records 50 ms to 3 s apart, rows saved before, just after or up to 6 seconds after their record, and
  some usage never saved: of 10,000 correct chats the earlier script reported 4,561 and this one none. No chat with a
  planted running total had all its turns compared.
- A fresh reviewer compared the two scripts on their own made-up chats and ended `VERDICT: PASS`. They found one more
  false alarm, now fixed and in the spec: a correct turn on a dearer model, saved within a second of two records, was
  priced at the earlier one's rate. Two small limits are in the script's comments: when a chat's last row is also over a
  second late, two correct turns can be left not compared until the chat's next turn; and a total saved in dollars alone
  can be hidden by a dearer model at the next record when that record is within a second of the row.
- On real data the figures are unchanged (under LC2). The control with `--from 2026-11-01` still finds the same 7 chats and
  165 turns, 26 November to 7 December. The transcript copies were removed.
- On the final code: `scripts/__tests__/turn-total-audit.spec.ts`, 68 tests passed; `npm run checks`, all seven passed; the
  full `npm run test:quiet`, 60,456 tests passed on the Windows PC. The six tests that failed there on 25 December pass.
- Defects newly filed: none (the fault was in this check's own script, LT-1433).

## Evidence run — 2026-12-26, after the first verification of this round

Run on this Mac against Harness's own data, read-only, between about 11:30 and 13:10 UTC on 26 December. No test copy was
started and no setting was changed. Only LC2 was run again; the other checks stand.

- The verifier showed two faults in LC2's script on made-up data. Both are in the spec, whose new tests fail on the earlier
  script, and both give the right verdict now:
  - A correct fast reply was reported when a later transcript line of the same reply did not say it was fast. One line that
    says so is now enough.
  - Two correct turns were reported when the second was saved within a second of the first one's counter record and its own
    record came more than a second later. A turn saved just after a record now moves on to the next one when its tokens can
    have been spent since that record (by the requests in the transcripts, and usage they do not show), or when the turns
    before it already match the record exactly. It stays when leaving it fits as well.
- The same false alarm was found and fixed for a turn whose own record is not written yet. Until it is, turns that only
  that record can place count as waiting, so the verdict is `not enough compared`, never clean.
- Six fresh reviews tried to break it on made-up chats. Four found ways the new rule could hide a running total or leave a
  correct chat waiting; all are fixed, with the main cases in the spec. The last, on the final rules, ended `VERDICT: PASS`.
  What remains is in the script's opening comment, or needs a repeated counter record under a second after its twin with
  two late rows in the same chat, which then waits; none of this Mac's transcripts under 20 MB has such a repeat.
- Made-up chats, old script against new: of 800 to 1,200 correct chats a run, the old one reported a quarter to a half and
  the new one none, when the transcripts show every request. With every row saved on time, no chat
  with a planted running total was cleared either.
- Real turns: a running total planted in one real turn in ten (10 to 23 December) is found or missed by both scripts alike.
- On real data the figures are unchanged (under LC2). The transcript copies were removed.
- On the final code: `scripts/__tests__/turn-total-audit.spec.ts`, 74 tests passed; `npm run checks`, all seven passed; the full
  `npm run test:quiet` in two halves, 60,449 tests passed, all on the Windows PC (one line was wrapped after the full run; the
  spec and lint were run again on it).
- Defects newly filed: none (the faults were in this check's own script, LT-1433).

> Plan Queue parked work: `queue/2026-12-06-dec-11-leaner-sessi-832c5d` — 1 commit(s), reason: cancelled.

## Evidence run — 2026-12-26, after the second verification of this round

Run on this Mac against Harness's own data, read-only, between 14:15 and 19:35 UTC on 26 December. No test copy was started
and no setting was changed. Only LC2 was run again; the other checks stand.

- The verifier showed two faults in LC2's script on made-up data. Both cases are in the spec, fail on the earlier script and
  give the right verdict now:
  - A running total saved late was counted as compared, because its amount matched a later turn that was never saved. Such a
    turn is now left unchecked when an earlier stretch is short, or a turn is missing from its own, and the counter may
    have stood at that amount. When the transcripts show every request, it must have stood at exactly that amount.
  - Two correct turns were left unchecked when the first was saved within a second of two records. It now goes back to the
    earlier record when it matches that one, and the turns at the end of a chat are shared out again in the order saved.
- Six fresh reviews each found something in the drafts of this correction, all fixed and in the spec: correct turns doubted
  without reason after a lost turn (in tokens, and in dollars on a dearer model), and a finding that sharing out could hide.
  The seventh, on the final code, ended `VERDICT: PASS`.
- Made-up chats, old script against new. With rows saved in order and every request in the transcript, the new one counted
  no running total in tokens as compared or cleared (the old one about 1 in 80), reported no correct chat, and compared
  every correct turn when all were saved, except where round amounts fit both readings.
- What remains is in the script's comments: totals wrong in dollars only and close to the turn's own cost, usage missing
  from the transcripts, and rows saved out of turn order. A late row saved after a later turn's row is now left waiting for
  a record in one case the old script compared, because a late running total can look the same.
- On real data 10 turns moved from compared to unchecked; the verdict is the same (under LC2). The transcript copies were
  removed.
- On the final code: `scripts/__tests__/turn-total-audit.spec.ts`, 88 tests passed (removing any one of the new conditions
  fails at least one); `npm run checks`, all seven passed; the full `npm run test:quiet` in four quarters, 60,536 tests
  passed, all on the Windows PC. On an earlier draft one quarter failed once, when an unrelated spec's 30-second setup
  timed out (`context-evidence-incident-replay`); it passed alone and in both later runs.
- Defects newly filed: none (the faults were in this check's own script, LT-1433).
