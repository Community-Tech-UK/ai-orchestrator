# Upkeep (December plan 13): live checks

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance). Run `node scripts/next-lt-id.mjs --reserve`
> first to get the number. Per-check evidence stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: 2026-12-06-dec-13-upkeep_plan.md
Built on: 9 December 2026

Checks 3 to 7 need no test copy of Harness: do not start dev-app.js for them. They run commands from the checkout. Checks 4, 5, 6 and 7 read Harness's own data, Claude's session records or the installed Codex on this Mac, read-only, and print counts only. Checks 1 and 2 use the test copy the runbook describes. What a check here may write is already asked for by the December list (items M3 and M6, James's answers of 6 December 2026): a new register item for a defect it finds, the register mover's own change to the register and its archive (check 3), the one code change check 6 names, and one untracked follow-up plan file (check 7). No check changes a setting. So no check here waits for James, and none is marked "Needs you" for saying "this Mac" or for one of those writes.

A check whose date has not come is left exactly as it is: its box open, with no "> Passed", "> Failed" or "> Needs you" line under it, and one sentence in the job's summary saying it is not yet due. The same goes for a check that wrote a "Run again" or "Still repeating" note with a later date. A dated check can run up to a week late; that is expected.

Where a presence check prints nothing or fails with EPERM (the job is on another computer, or the data folder cannot be read), where a command says it read no files, or where $AIO_MCP is missing for a step that names it, leave the box open with no mark and say so in the summary. That is a failed read, not a result: file nothing and write no follow-up plan on it. Do not look for the data elsewhere.

Results and the dates a later run needs are written under the check's own box in this file as dated notes, never in the plan. A box is ticked only when its check says so.

- [x] **Check 1. A big plan with a repeated step number is left out with the new note. Due: any run after 9 December 2026.**
  - Needs a test copy of Harness built from `main` with Step 1 (the runbook says how to start one). In a scratch repository make a plan over 50 KB with two `## Step 7` headings and start a bulk Plan Queue run of plans on the test copy.
  - Expected: the plan is left out with the Step 1 sentence that names `Step 7 appears more than once` and ends `Give each step its own number, or pick it by name to start it anyway.`; picking it by name still starts it.
  - Pass: tick the box. Anything else: file a register item and mark the check failed.
  - Why it cannot run in a job: needs a running app.
  - 2026-12-22 (21 December local evening run), test copy on the test Mac, built from `39246fa11` (contains Step 1). Scratch repository, one untracked plan of 57,147 bytes with two `## Step 7` headings. Bulk start (no `glob`): the item was `skipped`, detail exactly `Left out of this run: at 57 KB it is likely too big for one job, and it cannot be split by step because Step 7 appears more than once. Give each step its own number, or pick it by name to start it anyway.` The same sentence showed on the Plan Queue page (History, the document's Details). Start with `glob: docs/plans/big_plan.md`: `queued`, then `working` with a worker session on branch `queue/big-88776b`; the run was then cancelled. Passed.

- [x] **Check 2. A Codex session still starts and resumes. Due: any run after 9 December 2026.**
  - Step 4a built the value: Codex's own schema (codex-cli 0.175.0) lists `user` for `approvalsReviewer`, and the job sent `approvalsReviewer: 'user'` from `startCodexThread`, `resumeCodexThread` and the conversation ledger's Codex adapter. Check 6 is not in this file because the job could run `codex`.
  - On a test copy built from `main` with a signed-in Codex: start one Codex chat, send a short message, stop and start the test copy, send another in the same chat.
  - Expected: both replies arrive and no start or resume error mentions `approvalsReviewer`.
  - Pass: tick. An error that names `approvalsReviewer`: file a register item and mark the check failed. No signed-in Codex on the computer the test copy runs on: leave the box open with no mark.
  - Why it cannot run in a job: needs a running app and a real Codex sign-in.
  - 2026-12-22, same test copy (test Mac, Codex signed in there; app-server mode in `app.log`). One Codex chat: `ALPHA` came back. Harness was quit and reopened on the same data (`dev-app.js reopen`), the chat was restored from history (`native-resume`, log `App-server thread resumed from persisted cursor`, same thread as `App-server thread started fresh`) and `BRAVO` came back. `app.log` held 0 lines naming `approvalsReviewer`. An unrelated notice said the `stripe` tool server in that computer's Codex setup did not start. Passed.

- [x] **Check 3. The register mover in a real live-test job. Due: any run after 9 December 2026.**
  - The job running this check is itself a live-test job. If your own instructions do not hold a line naming `npm run register:archive -- --apply`, the running Harness is older than Step 2: leave the box open with no mark and say so in the summary.
  - If they do: first run `npm run register:archive` (no flag, read-only) and write its count lines under this box; at the end of your work run the `--apply` form as instructed; then run `npm run test:quiet -- scripts/__tests__/livetest-register-archive.spec.ts scripts/__tests__/archive-register.spec.ts`.
  - Pass, when both specs pass and the count lines of the two runs agree (what the dry run said would move is what moved): tick.
  - A spec fails, or an entry moved whose row does not begin with a closing word: undo the mover's change to the two files, file a register item with the entry's id and the spec's message, and mark the check failed.
  - Why it cannot run in a job: it needs the rebuilt app's own live-test instructions.
  - Dry run, 2026-12-21 (`npm run register:archive`, this job's instructions do name the `--apply` form): `Nothing to move.` `Closed entries already link stubs: 61.` Left where they are: more than one section or already in the archive 4, no section 1, anchor 0, fenced line 0, followed by an index table 0. `Register size: 1978905 bytes before, 1978905 bytes after.`
  - `--apply` run at the end of the job: the same lines word for word (`Nothing to move.`, 61 / 4 / 1 / 0 / 0 / 0, size unchanged), and neither register file changed. `npm run test:quiet -- scripts/__tests__/livetest-register-archive.spec.ts scripts/__tests__/archive-register.spec.ts`: 2 files, 31 tests passed, exit 0 (ran on the Windows PC). Passed.

- [x] **Check 4. Who sends prompts to cursor. Due: 16 December 2026 (7 days after 9 December 2026).**
  - Presence check, in the root checkout: `test -d "$HOME/Library/Application Support/harness/cost-attribution" && echo here`. Then this command, which prints the number of files read and a count of cost rows per kind of sender for the last 7 days, and no row contents:

    ```
    node -e 'const fs=require("fs"),path=require("path");const dir=path.join(process.env.HOME,"Library/Application Support/harness/cost-attribution");const since=Date.now()-7*864e5;const counts={};let files=0;for(const name of fs.readdirSync(dir)){const file=path.join(dir,name);if(!/^cost-attribution-.*\.jsonl$/.test(name)||fs.statSync(file).mtimeMs<since)continue;files++;for(const line of fs.readFileSync(file,"utf8").split("\n")){if(!line)continue;let row;try{row=JSON.parse(line)}catch{continue}if(!(row.ts>=since)||!/^cursor/.test(String(row.provider)))continue;const task=String(row.taskType);const key=row.source+" "+(row.source==="instance-turn"?task.split(":")[0]:task);counts[key]=(counts[key]||0)+1}}console.log("files read: "+files);console.log(JSON.stringify(counts))'
    ```

  - Rule. `files read: 0`: a failed read, leave the box open. An empty count: write `no cost rows for cursor in 7 days` under the box, with the sentence that the list's 177 came from a prompt log, so this does not show that nothing was sent; tick. Otherwise: match the largest count against the senders listed below, write the counts and which sender it is under the box, put one sentence starting `For James:` in the job's summary saying what sends prompts to cursor and how many in a week, and tick. Build nothing: a change to a sender is a cost decision and needs its number first.
  - Senders found by Step 4's search (file names only). None sends a prompt on a timer or at startup; the only timer that touches cursor sends `--version`. Send a first prompt only when a person or a configured run asks: `consensus-coordinator.ts`, `cli-verification-ipc-handler.ts`, `cli-verification-extension.ts`, `multi-provider-compare-service.ts`, `scaffolding-local-provider.ts`, `magic-prompt-registry.ts`, `plan-queue-worker-report.ts`, `create-validation-helpers.ts`. Run no prompt at all: `failover-manager.ts` (30-second `--version` health check), `capability-probe.ts` and `provider-doctor.ts` (install checks), `cursor-usage-summary-probe.ts` (usage summary over HTTP), `mobile-gateway-session-plan.ts` (read-only preview). Also possible: an automation or Plan Queue run that picks `cursor`, which the code alone cannot name.
  - Why it cannot run in a job: reads James's real cost files.
  - 2026-12-21, on this Mac: presence check printed `here`; `files read: 8`; `{"one-shot cross-model-review:automatic":267}`.
  - Sender: Harness's automatic second-opinion review (`cross-model-review-service.ts`, `onInstanceIdle`), which runs by itself when a chat finishes a turn that changed files; Cursor is first in the default reviewer list (`settings-defaults.ts`, `crossModelReviewProviders`). It is not among the files Step 4 listed. 267 cost rows in 7 days. Nothing was changed.

- [x] **Check 5. Duplicate title rows. Due: 16 December 2026 (7 days after 9 December 2026).**
  - Step 4d: not reproduced
  - Same presence check as check 4. Then this command, which prints the number of files read and, for each of the last 7 days, how many title calls were recorded and how many extra rows repeated one of them in the same millisecond; no row contents:

    ```
    node -e 'const fs=require("fs"),path=require("path");const dir=path.join(process.env.HOME,"Library/Application Support/harness/cost-attribution");const since=Date.now()-7*864e5;const days={};let files=0;for(const name of fs.readdirSync(dir)){const file=path.join(dir,name);if(!/^cost-attribution-.*\.jsonl$/.test(name)||fs.statSync(file).mtimeMs<since)continue;files++;const seen={};for(const line of fs.readFileSync(file,"utf8").split("\n")){if(!line)continue;let row;try{row=JSON.parse(line)}catch{continue}if(!(row.ts>=since)||row.taskType!=="aux:titleGeneration"||row.auxiliarySpendReservationUsd!==undefined)continue;const key=row.ts+"|"+(row.instanceId||"")+"|"+(row.provider||"")+"|"+(row.outcome||"");seen[key]=(seen[key]||0)+1}for(const key in seen){const day=new Date(Number(key.split("|")[0])).toISOString().slice(0,10);days[day]=days[day]||{calls:0,extraRows:0};days[day].calls++;days[day].extraRows+=seen[key]-1}}console.log("files read: "+files);console.log(JSON.stringify(days))'
    ```

  - Rule. `files read: 0`: a failed read, leave the box open. Look only at days later than 9 December 2026. No such day has any calls: leave the box open with no mark. The most recent such day has `extraRows` 0: write the counts under the box and tick. It has extra rows and the Step 4d line under this box says `Step 4d: not reproduced`: this is how the repeat is found; file a register item (`node scripts/next-lt-id.mjs --reserve`) with the counts per day, no ids, and mark the check failed. It has extra rows and the line says `Step 4d: fixed at ...`: the running Harness may be older than the fix, and restarting it is James's; write `Still repeating (<today>): <extraRows> extra rows on <day>` under the box and leave it open with no mark; when three such notes are there, file a register item with the counts and mark the check failed.
  - Why it cannot run in a job: reads James's real cost files.
  - 2026-12-21, on this Mac: presence check printed `here`; `files read: 8`; days are UTC: `{"2026-12-15":{"calls":277,"extraRows":57},"2026-12-16":{"calls":45,"extraRows":1},"2026-12-17":{"calls":51,"extraRows":0},"2026-12-18":{"calls":43,"extraRows":0},"2026-12-19":{"calls":24,"extraRows":0},"2026-12-20":{"calls":7,"extraRows":5},"2026-12-21":{"calls":46,"extraRows":1},"2026-12-22":{"calls":11,"extraRows":0}}`.
  - Passed by the rule: the most recent day with calls (2026-12-22, a part day when run) has `extraRows` 0.
  - Earlier days do show repeats, so they were checked further (read-only, counts only). All 64 repeated groups are `local-fallback` helper rows, which carry no session or call id. Per day, the number of those rows equals the number of title fallbacks in Harness's routing log (`local_ai_routing_events`): 15th 136, 16th 5, 17th 1, 18th 1, 20th 12, 21st 7. So each row has its own call: the "repeats" are separate calls written in the same millisecond, not one call written twice. No register item.

**Check 6 is not in this file.** Step 4 could run `codex` and found `user` among the allowed values, so Step 4a built the value and check 2 carries the running check.

- [x] **Check 7. How much of a plan a step job reads. Due: the first run after 9 December 2026; it measures jobs that have already run.**
  - Presence check, in the root checkout: `test -d "$HOME/Library/Application Support/harness" && echo here`. Then `npm run audit:plan-reads -- --since 2026-11-09` (the date 30 days before 9 December 2026; on a later night use the date 30 days before that night, as YYYY-MM-DD). It reads Claude's session records on this Mac read-only and prints counts and one verdict line, never a path, an id or any text from a record. Copy its lines under the box as a dated note.
  - Rule. `Session records read: 0`: a failed read, leave the box open. `Verdict: not-enough-data`: add `Run again on or after <today + 14 days>` and leave the box open with no mark; when two such notes are there, write `not measurable` and tick. `Verdict: reads-by-range`: write `step jobs read their plan by range; nothing to change` and tick. `Verdict: reads-whole-plan`: write an untracked follow-up plan `docs/plans/<today as YYYY-MM-DD>-step-jobs-read-whole-plans_plan.md` in the repository's plan layout and stop there; this check builds nothing. The plan states the counts; names the first cause to test, that every worker is told to read every file it changes before editing (`src/main/plan-queue/plan-queue-prompts.ts:196`) and a step worker changes the plan to tick its boxes and rewrite Status (the line `Step jobs with a whole plan read that also edited a plan` says how many fit); has one step that confirms or rules out that cause by count, and one step for the smallest change that removes the cause found; and says that the wording of what a step worker is told to read is changed only if the count shows the wording is the cause. Then put one sentence starting `For James:` in the job's summary with the share of step jobs that read a whole plan and the plan file's name, and tick.
  - Why it cannot run in a job: reads real session records on James's Mac.
  - 2026-12-21, on this Mac: presence check printed `here`; `npm run audit:plan-reads -- --since 2026-11-21`:
    `Session records read: 29754 (step jobs: 1938)`; `Step jobs with a whole plan read: 42 of 1938 (2%)`; `Plan reads in step jobs: 54 whole, 1314 by range, 6 refused`; `Characters of plan text returned per step job: median 0, largest 117771`; `Step jobs with a whole plan read that also edited a plan: 6 of 42`; `Other providers: not counted`; `Verdict: reads-by-range`.
  - step jobs read their plan by range; nothing to change

Standing trigger (no tick box, never run). If a session ever fails to start in the seconds around an automatic tool update, file it in the register and build the wait described in Step 4b of the plan then.

## Evidence run — 2026-12-21 to 22 (Plan Queue live-check job)

Checks 1, 2, 3, 4, 5 and 7 passed; the notes under each box hold the evidence. No defect was reproduced, so no register item was filed, and no code changed. The test copy (port 9761) ran on the test Mac, was stopped afterwards, and its scratch repository was deleted. An earlier attempt on the Windows PC copy was refused at run start (`claude is not installed`), which is that computer having no AI tool, not a result.
