# Phase B: follow-ups landing and installed Codex backup retention

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour and acceptance), and add a matching implementation
> status to that register entry. Keep per-check evidence in this file. LT-1402's status is in its register entry.
>
> Before running a campaign, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [Phase B](2026-10-20-oct2-phaseB-land-built-work_plan_completed.md).

## Status

On main: yes (this landing commit). Closed on 1 January 2027.
Every check is closed; none is left to run. Three rest on James's decisions, not on an installed-app sighting:
- Turn-off persistence: isolated-copy evidence only (18 Dec).
- Keep-three switch: read through the command line, which answers `true` (31 Dec). Nobody looked at the window.
- First installed keep-three run: the 24 Dec installed restart stands in for it (31 Dec). The first run itself was never matched
  to a listing.
LT-1402 is fixed in this job's worktree and re-checked live; it is not on main until this job lands. Its register entry no longer
credits the live reproduction with links and unrelated files staying; that rests on the automated tests.
All seven Step 8 plans say "On main: yes" with their real landing commit (Phase 3 and Phase 5 corrected 29 Dec). Phase 1's and
Phase 3's lines also name later work that is not on main.
Next: independent check, then land.

## Prerequisites

- AIO's owning coordinator integrates Phase A's safety fixes and this change through the queue, runs the
  full canonical verification and obtains its independent PASS. Use a packaged build from the root
  checkout if James uses the installed app. Do not install, launch or restart Harness from this worker.
- James chooses when to restart his existing installed Harness without losing live sessions. Record the
  running build identity from Settings > Health > About after that restart. Branch presence or local `dist/` is
  insufficient evidence.
- Browser/desktop inspection runs on `windows-pc` through the Browser Gateway after worker and channel
  preflight. If unavailable, report that health result and leave the browser check blocked. No Mac fallback.
- Decision 19(a), answered on 20 October, already authorises keep-three for the existing backlog. This is
  not a new approval request. No settings/database write from an ad-hoc script is part of this check.

## Land the follow-ups job (Phase B Step 8.4)

- [x] (7 Dec 2026, see "Evidence run, 7 Dec 2026") Land the follow-ups job (Phase B Step 8.4): `2026-10-11-oct-followups_plan.md` goes through the queue, then the final verification runs on `main`.
  Steps: (1) confirm Step 6's keep-3 is on `main` (it is, `93f0c9298`); (2) the owning coordinator resumes the follow-ups job,
  so the queue's base sync, checker and landing apply (no hand merge; ground rules 3 and 8); (3) keep its configured policy and
  migration, and its RLM migration 081 after Phase 1's 080; (4) on `main` after landing run `npx tsc --noEmit`,
  `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`, `npm run build:main`, `npm run build:renderer`
  and `npm run test:quiet`, paste summaries into the Phase B history file; (5) a fresh agent using `task-completion-gate`
  reviews the landing; (6) set the follow-ups plan's "On main" line to yes.
  Expected: `git log main --grep` shows the landing; every October plan's "On main" says yes, or says why its branch was closed.
  Why deferred: it needs the queue coordinator to resume and land an item owned by another job (as of 10 Nov the follow-ups plan
  says "On main: no", with two queued branches unmerged); a worker in this job may not merge, resume or commit.
  Migration numbers, corrected 26 Dec 2026: the job's migrations landed as 082 and 083, after Phase 1's `080_helper_budget_notice_day`; 081 had been taken by browser work already on main.
  The landing itself is proven (see "Evidence run, 7 Dec 2026"). The "every October plan" clause is checked separately below.
- [x] (26 Dec 2026) Every plan in the seven Step 8 landings says "On main: yes" or why its branch was closed.
  - 18 Dec 2026 audit, details in "Evidence run, 18 Dec 2026 (second pass)": follow-ups, Phase 3 and Phase 5 do; Phase 1 says "As built, confirmed 18 Dec 2026
  against main" but has no literal line and is being edited by another session today; Phase 4 part 1 and part 3 (both
  `_completed`) carry no line and part 1's top status still says verification and integration are pending, though both landed
  (0c4b7de7a, 0389bf165); the Phase 4 part 2 plan is archived and has no line.
  - 24 Dec 2026: James approved correcting the three closed Phase 4 plans. Each now says "On main: yes" with its landing commit (0c4b7de7a, 0389bf165, 561c34cba; all three confirmed ancestors of main that day). Nothing more is needed from James for this box; only the Phase 1 line below is left.
  - 24 Dec 2026: the active Phase 1 plan now says "On main: code only (last landing 3b8ae6ce0, 1 Dec 2026)" and names the queue branch that still holds its later Step 4 audit. It is not a plain "yes" because that audit's code is not on main (checked with `git diff main...`). Its own queue job changes the line when it lands.

  - 26 Dec 2026 (eleventh pass): the checker did not accept "code only", because this check asks for a "yes". Phase 1's line now says "yes" for its Step 8 landing (1fd4e5b95, 6 Nov 2026) and the queue landings after it, and lists the Step 4 audit separately as not on main. This replaces the 24 Dec wording above.

  - 29 Dec 2026 (fourteenth pass): the 26 Dec pass cited the wrong commits for two plans. Phase 3 and Phase 5 named 113b16290 and 9a431e37a, which are other jobs' landings. Their lines now name ab5a879db (7 Nov) and eb75475f4 (6 Nov). Phase 3's line also says its December fixes are not on main.

  > Passed (29 Dec 2026, replaces the 26 Dec pass): all seven plans say "On main: yes" with a commit or "this landing commit", each commit's own message names that plan's job, and all seven are ancestors of main.

## Open installed check: first keep-three run

- [x] Before James's restart (done 9 Nov 21:30, see evidence below and the 11 Nov run), use read-only filesystem inspection of
  `~/.ai-orchestrator/codex/backups`: list recognised automatic reconcile copies and record their count,
  timestamps and sizes; separately identify cleanup/archive copies that must remain. Do not inspect
  database content or delete files manually. Record the running build identity and current Storage toggle.
  - Evidence, 9 Nov 2026 21:30 (read-only `ls -lT`, no deletion): 32 files in `~/.ai-orchestrator/codex/backups`,
    6.0 GB (5.6 GiB), all recognised automatic reconcile copies (`state_5-before-rollout-reconcile-<stamp>.sqlite`), about
    185-189 MB each, oldest 2 Nov 09:48, newest 8 Nov 20:52. No `before-aio-cleanup` or `before-aio-archive` copies
    present. The older backlog (443 copies in October, 425 on 7 Nov) is already gone, so main's older keep-5/week-age net
    appears to have pruned it; the first keep-three run should therefore remove about 29 files, not hundreds.
    Running build: `/Applications/Harness.app` app.asar dated 8 Nov 20:50; it contains no `codexBackupKeepThree`
    string, so the Storage toggle does not exist in the running app yet. Re-take this listing just before the
    restart, because new copies keep arriving.
- [x] (31 Dec 2026: closed by James's decision to read it through the command line, see below) After James restarts the integrated, packaged build, open Settings's Storage/Disk space card.
  Expected: “Keep only the newest 3 Codex backups” is on for the existing legacy backlog. A fresh isolated
  install remains off. Record the actual visible value, not an inferred migration result.
  > Closed 31 Dec 2026. Asked whether the box is ticked, James typed "yes to 1-8, check via the CLI for box 9, if you cant - update the CLI so you can". `aio-mcp settings get codexBackupKeepThree` on the running installed app answered `true` that evening, and the box is drawn straight from that setting (`storage-usage-card.component.html:5`). Nobody looked at the window itself.
  > Before that (11 Dec 2026): someone at the installed Harness window must open Settings > Doctor > Disk space and read whether "Keep only the newest 3 Codex backups" is ticked (the running app answers `true` for it, 24 Dec 13:41Z). About does not need reading: the running app reported its own build, see the next line. Only James can do this: the installed app has no debug port, Computer Use hard-denies Harness itself, the browser computers cannot see it, and the Mac desktop is off limits unless he asks.
  > 18 Dec 2026: James's recorded answer is that he will check the switch himself. Still open until he reports what the installed card shows. 26 Dec 2026: he has been asked again in chat and has not answered (chat read again at 06:35Z); his "1 no. 2 yes" of 25 Dec 22:02Z answers two other questions. 27 Dec 2026: asked again on 26 Dec 09:24Z, still no answer. 28, 29 and 30 Dec 2026: still no answer recorded in the queue.
  - Running build identity, newest: 30 Dec 2026, about 08:35Z, `aio-mcp about`: version 0.1.0, built 2026-12-29T14:12:48.088Z, branch main, commit acf2ad7fcdfea5a48737a8b26809fe6844e4d20b, local changes at build Yes. `aio-mcp settings get codexBackupKeepThree`: `true`. Read again at 11:20Z: same build, same answer.
  - Running build identity, before that: 29 Dec 2026, 16:21Z, `aio-mcp about`: version 0.1.0, built 2026-12-28T22:04:12.706Z, branch main, commit be54dfebeb8b9da16f597f78997eb14cbe44279f, local changes at build Yes. `get_setting codexBackupKeepThree`: `true`.
  - Running build identity, earlier: 28 Dec 2026, 01:01Z, `aio-mcp about`: version 0.1.0, built 2026-12-27T23:15:23.946Z, branch main, commit cd6d6612f3f5bd335df476e392e8be9a1221e947, local changes at build Yes. `aio-mcp settings get codexBackupKeepThree`: `true`.
  - Running build identity, earlier: 27 Dec 2026, about 10:20Z, `aio-mcp about`: version 0.1.0, built 2026-12-26T07:15:20.245Z, branch main, commit 06506c12cebf0943fc250f618f3f3aee972bcfe5, local changes at build Yes. `aio-mcp settings get codexBackupKeepThree`: `true`.
  - Running build identity, earlier: 26 Dec 2026 01:51Z, `aio-mcp about`: version 0.1.0, built 2026-12-24T18:06:28.141Z, branch main, commit 5876b9915a5317c1cbd55d66a7038b556dda6223, local changes at build Yes. 93f0c9298 and 6426f8862 are ancestors of it. `aio-mcp settings get codexBackupKeepThree`: `true`.
  - Running build identity, earlier: RECORDED 24 Dec 2026 13:41Z from the running installed app with `aio-mcp about`, which uses the same reader as Settings > Health > About (`running-build-info.ts:10`, called at `app-handlers.ts:115` and `orchestrator-tools-rpc-app-maintenance.ts:21`). Version 0.1.0, built 2026-12-24T02:21:51.800Z, branch main, commit 4c874827d5fa192eadd2d2b56169433f74b2668a, local changes at build Yes. This is what the running app reports, not a sighting of the page.
  - "A fresh isolated install remains off" half: PASSED on 24 Dec 2026 after a fix (eighth pass). It failed on 18 Dec (LT-1402: a new profile found six copies in the shared `~/.ai-orchestrator/codex/backups`, turned the switch on for itself and deleted three). With the fix, a new profile beside six copies drew the switch unticked, saved `false`, and the folder listing was identical before and after. The box stays unticked only for the installed-window half above.
- [x] (31 Dec 2026: closed by James, who accepted the 24 Dec clean-up in its place; the first run itself was never matched to a listing) Read the app log's `Codex backup keep-3 run` entry for the installed app's first run (11 Nov reading kept in the evidence run below). Record selected, removed, failed and bytesFreed.
  Expected: at most the newest three recognised reconcile backups remain; the removal count and bytes
  agree with the before/after filesystem observation of that same run. Cleanup/archive/unrelated files and links remain.
  - Unticked 18 Dec 2026 after verifier round 1: the 10 Nov 00:16 run (30 removed) was before the installed file changed and no listing was taken just before it, and no later installed run has a listing immediately before and after it. The 9 Nov and 11 Nov listings bracket that run only loosely. The 16 Dec 03:07 run (selected 1, removed 1, 221,896,704 bytes) cannot be paired with a listing either, and the folder holds fewer copies than that one run explains (two more were made at 06:05 and 07:40 and two older ones are gone with no log line), so the installed log is not a full account of what leaves the folder.
  - What is proven: the same code path on a copy (18 Dec, test Mac, before and after listings): log `selected 3, removed 3, failed 0, bytesFreed 6000` against three files of 1,000, 2,000 and 3,000 bytes gone and everything else, including the clean-up and archive copies, kept. See "Evidence run, 18 Dec 2026 (second pass)".
  - Time zones, so the numbers stay comparable: log timestamps and `ls` output are +03 local, file-name stamps are UTC. The 16 Dec run is `1797379635817` ms = 00:07:15.817Z = 03:07:15 +03. The first folder file is stamped `...T000715506Z`, 311 ms before that log line, so it was made at the start of the same run; the other two (03:05Z, 04:40Z) came 3 and 4.5 hours after it. The listing therefore cannot show what that run removed.
  > Accepted by James, 31 Dec 2026: asked to accept the 24 December backup clean-up as proof that the clean-up works, he typed "yes to 1-8, check via the CLI for box 9, if you cant - update the CLI so you can"; this was question 2.
  > Before that (26 Dec 2026): James's decision whether to accept the verified 24 Dec 18:12Z installed restart in place of the first installed run. This check asks for the first run, and no listing exists from just before it, so it cannot be recovered. His 18 Dec decision to accept substitute evidence covers turning the setting off, not this check.
  - Evidence offered in its place (not a pass of the first run): matched by file name and size for one later installed start, 24 Dec 18:12:19Z. Log: selected 6, removed 6, failed 0, bytesFreed 1,470,406,656. The six files missing afterwards were listed at 13:36:55Z with sizes adding up to exactly 1,470,406,656. Table in "Evidence run, 26 Dec 2026 (tenth pass)". The installed folder held no clean-up or archive copies, links or unrelated files, so that part rests on the test Mac copy (clean-up and archive copies) and the unit tests (links and unrelated files). No further restart is needed.
  - A second later start also matches (26 Dec 07:22:18Z, removed 1, 246,161,408 bytes), with the listing before it taken 47 minutes earlier. See the twelfth pass. Two more (27 Dec 16:43Z and 28 Dec 00:53Z, 1 removed each) are in the thirteenth pass, three more (28 Dec 09:55Z, 10:37Z and 22:08Z, 1 removed each) in the fourteenth, and one more (29 Dec 16:59Z, 1 removed) in the fifteenth. None of them is the first run.
  How the comparison is made, by file name, not by count alone. A start runs `Private Codex rollout-path reconcile` just before `Codex backup pruning` (`late-runtime-initialization-steps.ts:354-355`), and the reconcile can write a new reconcile copy first (`codex-private-rollout-reconcile.ts:106-108`). The 16 Dec start did exactly that: `Reconciled private Codex rollout paths` at ts 1797379635814, file `...T000715506Z` (00:07:15.506Z) made 311 ms before its keep-3 line, then one removed. So: (1) from the log, find the new `Initializing Harness` line, any `Reconciled private Codex rollout paths` line before its keep-3 line, and the keep-3 line itself; (2) list "created in this start" = files in the after listing that are not in the before listing and whose name stamp (UTC) falls between that start line and the keep-3 line; (3) ignore files stamped after the keep-3 line (later starts of other processes); (4) expected after = the newest three, by name stamp, of before plus created-in-start; expected `removed` = before reconcile copies + created-in-start − 3 (never below 0), and those must be exactly the oldest before files now missing; `bytesFreed` = the sum of those missing files' before sizes; (5) a before file missing with no matching keep-3 line is an outside removal (LT-1402), not this run's. With the 24 Dec 10:00Z listing of eight, if nothing else arrives first: no in-start copy means 5 removed, one in-start copy means 6.
- [x] (18 Dec 2026, accepted on isolated evidence by James's decision) Ask the owning coordinator to inspect the next normal start when James chooses to restart again.
  Expected: the setting remains as chosen, and pruning removes only copies beyond the newest three.
  Turning the setting off in Storage persists and disables the next startup run. Never restart solely
  to satisfy this checkbox while live work would be lost.
  > Passed (18 Dec 2026): scoped to the turn-off half. James's recorded decision is to accept the isolated-copy restart evidence for turning the setting off, so no installed-app turn-off or restart is needed. Turn-off half: live test-Mac copy (7 Dec steps 3 and 4: saved as `false`, restart keeps `false`, no keep-three run line). The pruning half is not claimed as installed-app evidence here: the installed 16 Dec 03:07 run (selected 1, removed 1, bytesFreed 221,896,704, setting still on) has no matching before-and-after listing, and the pruning behaviour is proven by an exact before/after on a copy (second pass). Installed-app proof of pruning is tracked only by the unticked first-run check above. (Replaces the 11 Dec "Needs you" line, which asked for an installed-app turn-off.)

Why deferred: this check is specifically the one-shot settings migration and first deletion run in James's
installed Harness. A worktree build or a test fixture cannot prove that installed event. Automated code,
filesystem safety and renderer checks must remain in-loop and are not deferred here.

## Evidence run, 11 Nov 2026 (queue livetest worker, about 08:30-08:50)

Read-only inspection only. No dev app was launched (reason under "Not run"). Nothing was deleted, written or restarted.

**Installed build and setting**
- `/Applications/Harness.app/Contents/Resources/app.asar` is dated 10 Nov 20:04 and `strings` finds `codexBackupKeepThree` in it (24 hits). The 9 Nov file (8 Nov 20:50) had none. The Mac last booted 10 Nov 20:14, so any installed-app run since then used the new file.
- Orchestrator `get_setting codexBackupKeepThree` returned `value: true, restartRequired: true, writable: false` (read-only tier).
- Installed profile `~/Library/Application Support/harness/settings.json` (changed 11 Nov 03:42) has `"codexBackupKeepThree": true` and `"__migration_codex_backup_keep_three_20261020": true`. The older `harness-dev` profile has neither.
- Not confirmed: Settings > Health > About build identity and the visible Storage toggle. Process listing (`ps`/`pgrep`) is refused in this sandbox, so I could not read the running app's start time either.

**Filesystem now** (`ls -lT ~/.ai-orchestrator/codex/backups`): exactly 3 files, 550 MB, all `state_5-before-rollout-reconcile-<stamp>.sqlite`, 192-192.3 MB each, stamped 11 Nov 07:40:57, 07:41:24 and 08:02:13. These are the newest three. No clean-up/archive copies, links or unrelated files exist there (none existed on 9 Nov either).

**App log** (`~/Library/Application Support/harness/logs/app.log*`): 27 `Codex backup keep-3 run` entries between 10 Nov 00:16 and 11 Nov 08:30, every one `failed: 0`.
- First entry, 10 Nov 00:16:03: `selected 30, removed 30, failed 0, bytesFreed 5,624,197,120` (5.24 GiB). The same line group shows `CodexStateBackupRetention ... selected 30, removed 30, failed 0`, so the two counts agree.
- Agreement with the 9 Nov 21:30 listing: 32 files of about 185-189 MB then; 30 removed averages 187.5 MB per file (5,624,197,120 / 30), inside that range; a couple of new copies arrived overnight, leaving 3. This is consistent, not an exact before/after match: no listing was taken immediately before the run.
- Later entries remove 0-9 files each, 1 or 2 typically (about 190-192 MB each), as new copies arrive. Largest later one: 11 Nov 01:54:37, 9 files, 1,725,231,104 bytes. Latest: 11 Nov 08:30:29, 0 removed.
- **Caveat that matters:** the 10 Nov 00:16 run happened about 20 hours before the new app file was installed, so it did not come from the installed app. The log is shared by every Harness process (dev apps write to the production log; lines also carry `isPackaged:false`) and has no process id, so the log cannot say which entries are installed-app runs. The first run that is certainly installed-app code is after the 10 Nov 20:14 boot.
- Likely cause of the early run: the migration looks at `~/.ai-orchestrator/codex/backups` through the real `HOME` (`getAioCodexStateDir`, `codex-home-manager.ts:49`), not the dev profile path. A dev app with an isolated profile therefore sees the same backlog, turns keep-three on for its own settings and prunes the real folder. I have not reproduced this in a running app (it would delete real safety copies once 4 or more exist); it is read from `codex-backup-retention-policy.ts:19-44`. Recorded as a follow-up, not as a register item, because it is unreproduced. (Reproduced on 18 Dec and filed as LT-1402; see the 18 Dec second-pass evidence.)

**Targeted automated checks** (worktree): `npm run test:quiet -- codex-backup-retention-policy.spec.ts late-runtime-codex-backup-step.spec.ts storage-usage-card.component.spec.ts settings-migrations.spec.ts` gave 3 files, 19 tests passed, exit 0 (the migrations path matched no file; the policy spec covers the migration).

**Follow-ups landing (Phase B Step 8.4):** `git log main --grep` finds `Plan: 2026-10-13-oct-parked-followups (code only)` and `Plan: 2026-10-24-oct-remaining-followups (code only)` but no landing for `2026-10-11-oct-followups_plan.md`, whose "On main" line still reads `no`. Unchanged and still needs the queue coordinator to resume and land it; a worker here may not merge or commit.

### Result per check
- Pre-restart listing: PASS (9 Nov listing plus the 11 Nov listing above).
- Visible Storage toggle on the installed app: OPEN. Setting value is `true` in the installed store; the card's visible state is unobserved. Fresh isolated install staying off is covered by the passing specs only, not by a live app. (18 Dec: that half failed in a live copy with a shared backlog, LT-1402.)
- Log entry: recorded as PASS on 11 Nov, **withdrawn 18 Dec**: that run was not the installed app's and had no listing just before it (caveat above); the check is open again under "Open installed check". The numbers only agreed loosely with the 9 Nov listing.
- Next normal start / turn-off persistence: OPEN. Needs James's next restart; turning the toggle off needs the installed Settings window.
- Follow-ups landing: OPEN (coordinator).

### Not run, and why
- No dev app was launched. The checks are about the installed app's own first run, which a dev build cannot prove, and an isolated dev app reads the real backups folder through `HOME` (see above), so a launch could delete James's real safety copies if 4 or more appeared meanwhile.
- No installed-app window inspection: the packaged app has no debug port, the browser computers cannot see it, and the local Mac desktop is off limits unless James asks for it.

## Evidence run, 7 Dec 2026 (queue livetest worker, about 13:05-13:30)

Nothing in James's real data was written, deleted or restarted. The only deletions were in a disposable copy on the test Mac (below).

**Follow-ups landing (Phase B Step 8.4): PASS**
- Step 2: `git log main --grep` finds `6426f8862 Plan: 2026-10-11-oct-followups_plan`, body "Landed by Plan Queue after 2 verification round(s)" (item 24a54744-563b-4d9d-8cd1-0e85268ca926; corrected 26 Dec 2026, this said 7ca19609, which is the housekeeping live test landed as ddb656157). `docs/plans/2026-10-11-oct-followups_plan_completed.md` Status reads "On main: yes (this landing commit)" (step 6). The landing went through the queue's checker rounds (step 5, independent verifier), not a hand merge.
- Step 1/3: keep-3 is in main (`codex-backup-retention-policy.ts`, `late-runtime-initialization-steps.ts:355`); the follow-ups landing registers `082_wake_hint_showings_and_source_snapshots` (`rlm-wake-hint-history.ts`) and `083_automation_run_needs_attention_status` (`rlm-migrations-081-085.ts`), both listed in `rlm-schema.ts` after the 076-080 group that holds Phase 1's `080_helper_budget_notice_day`. (Corrected 26 Dec 2026: this cited the 081 migrations, which are browser changes already in the landing's parent.)
- Step 4, run in this worktree, whose HEAD `ddb656157` equals `main`: `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed, run on the Windows PC, 2m10s). `npm run test:quiet` exit 0: 4171 files, 55302 tests passed (8m4s, Windows PC). `npx tsc --noEmit` is covered by `npm run typecheck`, which runs the same compiler (TypeScript 7) over the same projects.
- Summaries recorded in the Phase B history file, "Round 5".

**Installed app, 7 Dec (read-only)**
- `/Applications/Harness.app/Contents/Resources/app.asar` is dated 7 Dec 10:12:58 and contains `codexBackupKeepThree` (22 hits).
- Installed profile `settings.json` (changed 7 Dec 12:33): `"codexBackupKeepThree": true` and `"__migration_codex_backup_keep_three_20261020": true`. Orchestrator `get_setting codexBackupKeepThree` at 13:2x: `value: true, restartRequired: true, writable: false`.
- `~/.ai-orchestrator/codex/backups`: exactly 3 files (`state_5-before-rollout-reconcile-…`, 214 MB each, 05:19, 09:37, 09:48), all recognised reconcile copies, nothing else. (A later `ls -lT | wc -l` of 4 is the 3 files plus the "total" line.)
- Log: 7 `Codex backup keep-3 run` entries are in the current log files (the older ones rotated out). Latest runs: 6 Dec 20:00Z 1 removed (212,373,504 bytes), 7 Dec 00:30Z 1 removed (212,545,536), **7 Dec 10:14:40Z selected 0, removed 0, failed 0**. The 10:14:40 run is about 100 seconds after the app file was replaced at 10:12:58, so it is a start-up run of a normal restart. The setting was still on and nothing beyond the newest three was left to remove.
- This supports "next normal start: setting stays as chosen, pruning removes only copies beyond the newest three". It does not prove the process identity (the log has no process id) or the turn-off half.

**Isolated copy on the test Mac (`dev-app.js start --remote-only`, port 9672, receipt computer `ct-test-mac`, tree d394ba68). Focus emulation was enabled; `document.hidden` was false.** The copy uses the test Mac's own HOME, so it never saw James's backups.
1. Card rendered: Settings > Doctor shows the Disk space card with a checkbox labelled "Keep only the newest 3 Codex backups" and the line "At the next start, Harness removes older automatic Codex backups. Clean-up and archive backups stay."
2. Existing backlog turns it on: the first fresh profile found more than 3 reconcile copies in the test Mac's folder at start, so the migration wrote `codexBackupKeepThree: true` and the migration key, and the card read checked. The start-up run logged `selected 1, removed 1, failed 0, bytesFreed 4,710,400`, and `CodexStateBackupRetention` logged the same 1 removed; the folder then held 3 files. (This deleted one 4.7 MB automatic Codex copy from the test Mac's folder, which is exactly what the feature is for. No listing was taken just before, so the byte figure is the log's own.) Corrected 18 Dec: this was a fresh profile, so turning on here is the LT-1402 defect, not the intended legacy-backlog migration; it read the test Mac's shared folder, not a backlog of its own.
3. Turn-off persists: clicking the checkbox set it unchecked with no error; `settings.json` then read `codexBackupKeepThree: false`.
4. Restart with the same data folder: `settings.json` still `false`, migration key `true`, the card unchecked, and the count of `Codex backup keep-3 run` lines stayed at 1 (no keep-three run at that start). The folder stayed at 3.
5. Fresh isolated install stays off: a new data folder on the same computer with the folder at exactly 3 copies gave `codexBackupKeepThree: false`, the migration key `true`, 0 keep-three run lines, and the card unchecked.

**Result per check**
- Follow-ups landing: PASS.
- Visible Storage toggle on the installed app: OPEN. Installed store value is `true` and the identical card was observed in a copy, but the installed window itself has not been looked at. The packaged app has no debug port, the browser computers cannot see it, and the Mac desktop is off limits without James's say-so. Fresh isolated install staying off: PASS only for a shared folder of exactly 3 copies (step 5 above). Corrected 18 Dec: step 2 here and the 18 Dec second pass show a fresh profile turning keep-three on and deleting shared copies when the folder holds more than 3, so this half FAILED overall (LT-1402; "Failed" line under the open check).
- Next normal start / turn-off persistence: start-up half supported by the installed log (10:14:40Z run, 0 removed, setting on, 3 left); turn-off half PASS in a live copy (steps 3 and 4) but OPEN on the installed app. Remaining action: someone at the installed Settings > Doctor window, with live work safe, untick the box, restart, and confirm no keep-three run line follows. Needs a person at the installed window; not run by an agent because turning off a real setting and restarting Harness would affect live sessions.

**Cleanup:** the copy was stopped (`stop --port 9672`; port no longer answers). Its data folder `/tmp/aio-lt-queue-79f011a5` was removed on the test Mac; `/tmp/aio-lt-queue-79f011a5-fresh` was scheduled for deletion by a detached command after the stop, which I could not confirm afterwards because `shell` needs a running copy (it sits under `/tmp`, which clears on that Mac's restart). Helper scripts were in `/tmp/aio-lt-phaseb-tools` on this Mac.

## Evidence run, 11 Dec 2026 (queue livetest worker, about 23:55)

Read-only. No dev app, package or browser was started, because the two open checks are about the installed app's own window and restart, which no copy can prove. Nothing in James's data was written, deleted or restarted.

**Installed build and setting (read at 23:55 CET)**
- `/Applications/Harness.app/Contents/Resources/app.asar` is dated 11 Dec 18:00:37 and contains `codexBackupKeepThree` (21 hits). It has been replaced again since the 7 Dec run.
- Installed profile `settings.json` (changed 11 Dec 23:31): `"codexBackupKeepThree": true` and `"__migration_codex_backup_keep_three_20261020": true`.
- `~/.ai-orchestrator/codex/backups`: exactly 3 files, all `state_5-before-rollout-reconcile-<stamp>.sqlite`, about 217-219 MB each (10 Dec 17:38, 10 Dec 23:06, 11 Dec 18:07). No other files.

**App log, start-up run after the 11 Dec 18:00 replacement**
- 11 Dec 18:07:46 `Initializing Harness`, then 18:07:49 `Initializing: Codex backup pruning` and `Codex backup keep-3 run` with `selected 1, removed 1, failed 0, bytesFreed 217,042,944`. That is one copy beyond the newest three, and it matches the folder: 3 remain, the newest stamped 18:07:49. The setting stayed on.
- Earlier runs still in the log: 10 Dec 23:06 (4 removed, 865,107,968 bytes), 10 Dec 02:11 (2 removed), 9 Dec (1 removed). All `failed: 0`.
- Limit as before: the log has no process id, so it cannot prove which process wrote an entry. The timing (start-up lines, 7 minutes after the app file changed) fits a normal start of the installed app.

**Result per check**
- Visible Storage toggle on the installed app: OPEN, needs James (line under the check). The store value is `true`; the same card was observed in an isolated copy on 7 Dec.
- Next normal start / turn-off persistence: the installed log shows a start-up run (1 removed, setting still on) but no before listing, so it is a record, not proof (see 18 Dec third pass); turn-off half still OPEN on the installed app (needs James; line under the check). Turn-off persistence is PASS in a live copy (7 Dec, steps 3 and 4).

**Capability gap:** not filed. The blocker is a person-at-the-window boundary on a hard-denied app, not a missing agent tool; a repair that let an agent operate the installed Harness window would work around that boundary.

**Cleanup:** nothing was started, so nothing to stop or delete.

## Evidence run, 18 Dec 2026 (queue livetest worker, about 02:20)

Read-only. No dev app, package or browser was started: the one check still open is about the installed app's own window, which no copy can show, and an isolated copy reads the real backups folder through `HOME` (see 11 Nov "Not run"). Nothing in James's data was written, deleted or restarted.

**James's recorded decision (data from the queue):** asked whether he would check "Keep only the newest 3 Codex backups" under Settings > Doctor > Disk space and whether to test turning it off at the next safe restart, he answered that he will check the switch himself and accepts the isolated restart evidence for turning it off.

**Installed build and setting (read 18 Dec 02:21, +03)**
- `/Applications/Harness.app/Contents/Resources/app.asar` is dated 16 Dec 02:28:06 and contains `codexBackupKeepThree` (22 hits). Replaced again since 11 Dec.
- Installed profile `settings.json` (changed 18 Dec 02:20): `"codexBackupKeepThree": true` and `"__migration_codex_backup_keep_three_20261020": true`.
- `~/.ai-orchestrator/codex/backups`: exactly 3 files, all `state_5-before-rollout-reconcile-<stamp>.sqlite`, 227-229 MB each (stamps 16 Dec 00:07Z, 03:05Z, 04:40Z). Nothing else in the folder.

**App log, start-up run after the 16 Dec 02:28 replacement**
- 16 Dec 03:07:14 `Initializing Harness`; 03:07:15 `Codex backup keep-3 run` with `selected 1, removed 1, failed 0, bytesFreed 221,896,704`. The log says one copy beyond the newest three was removed. (Corrected 18 Dec: the 3 files seen later are not that run's result, because two of them were made 3 and 4.5 hours after it; no listing was taken just before or after the run.) Setting stayed on. This is the only keep-three line in the five current log files (older ones rotated out), and there was no later start, so no further run is expected.
- Same limit as before: the log has no process id. The timing (39 minutes after the app file changed, under a start-up line) fits a normal start of the installed app.

**Targeted automated checks (worktree):** `npm run test:quiet -- codex-backup-retention-policy.spec.ts late-runtime-codex-backup-step.spec.ts storage-usage-card.component.spec.ts` gave 3 files, 51 tests passed, exit 0 (ran on the Windows PC).

**Result per check**
- Next normal start / turn-off persistence: turn-off half PASS by James's decision: the live test-Mac copy of 7 Dec (steps 3 and 4: save persists as `false`, restart keeps `false`, no keep-three run line). The installed-app turn-off itself was not run, by his choice. The installed start-up pruning is only a log record here (corrected 18 Dec: no matching before/after), not a pass.
- Visible Storage toggle on the installed app: OPEN, waiting on James reading the card himself. Store value is `true`. Not marked passed: the visible state is unobserved by any agent.
- Pre-restart listing and follow-ups landing: already PASS (11 Nov, 7 Dec), unchanged. The 11 Nov "log entry PASS" was withdrawn on 18 Dec; the first-run check is open.

**Capability gap:** not filed. Reading the installed window is a person-at-the-window boundary on a hard-denied app, not a missing tool.

**Cleanup:** nothing was started, so nothing to stop or delete.

## Evidence run, 18 Dec 2026 (second pass, queue livetest worker, about 04:50-05:10)

Answers the four findings of verifier round 1. Nothing in James's real data was written, deleted or restarted. The only deletions were three tiny files this run created in the test Mac's backup folder, removed by the copy itself (below).

**1. First installed run: not recoverable, and now unticked.** The 10 Nov 00:16 run (30 removed) predates the installed file by about 20 hours and has no listing just before it; the 16 Dec 03:07:15 run (`selected 1, removed 1, failed 0, bytesFreed 221,896,704`) has none either. Re-read at 04:58 (+03) with `ls -lT`: three files, stamps 16 Dec 00:07:15Z, 03:05:55Z and 04:40:16Z (227,086,336, 228,433,920 and 228,855,808 bytes). The 03:05Z and 04:40Z copies were made after that run, so the listing says nothing about its delta. The log also does not explain the folder: the policy leaves 3 after the 03:07 run, two more arrived, yet 3 remain and no later `keep-3 run` line exists (the only start in the five current log files is 16 Dec 03:07). Two older copies left with no installed-app log line. I did not find the cause. One candidate is LT-1402 below (a throwaway profile on this Mac deleting from the shared folder and logging only in its own folder), but that is a guess, not tested. The baseline for the next installed restart is under the check.

**Before-and-after proof on a copy (test Mac `ct-test-mac`, `dev-app.js start --mac --remote-only`, tree a60d274a, port 9792).** The copy runs this worktree's retention code, which main shares (the retention files are unchanged between them).
- Before: `ls -l ~/.ai-orchestrator/codex/backups` on that Mac, taken after seeding and before the second start: 3 real reconcile copies (17,653,760, 17,686,528 and 17,752,064 bytes), 3 seeded reconcile-named files (`...20261101T000000001Z`, `...20261102T...`, `...20261103T...`, 1,000, 2,000 and 3,000 bytes), one `before-aio-cleanup` and one `before-aio-archive` copy (10 bytes each). The seeds were written by `dev-app.js shell` from a first copy that was then stopped.
- Start: a new data folder `/tmp/aio-lt-queue-ec8ee8bf-b`. Redacted slice of that copy's `app.log`, copied before cleanup: `Initializing: Codex backup pruning` (ts 1797559022593, 18 Dec 01:57:02Z), `CodexStateBackupRetention` `Pruned automatic Codex safety copies` `{selected:3, removed:3, failed:0}`, `CodexBackupRetentionPolicy` `Codex backup keep-3 run` `{selected:3, removed:3, failed:0, bytesFreed:6000}`.
- After: the 3 real reconcile copies, the clean-up copy and the archive copy; the three seeds gone. 1,000 + 2,000 + 3,000 = 6,000 equals `bytesFreed`, and `selected`/`removed` equal the files missing from the listing. Clean-up and archive copies stayed.
- Result: log and filesystem delta agree exactly for one start-up run of this code. This is a copy, not the installed app's first run, so the check above stays open.

**2. Defect reproduced and filed: LT-1402.** The same run is the reproduction. The new profile found 6 reconcile copies in the Mac's shared folder, its own `settings.json` read `codexBackupKeepThree: true` and `__migration_codex_backup_keep_three_20261020: true` although a fresh profile should stay off, and it then deleted three files from `$HOME`, outside its data folder (`/tmp/aio-lt-queue-ec8ee8bf-b`). With exactly 3 copies the 7 Dec fresh profile stayed off. Cause (read from `codex-backup-retention-policy.ts` and `late-runtime-initialization-steps.ts:355`, both using `getAioCodexStateDir()` = `$HOME`): neither the migration nor the pruner looks at the profile folder. Same root as LT-1208. This also corrects the 11 Nov "unreproduced, not registered" note and the 7 Dec side remark. Reserved with `next-lt-id.mjs --reserve`; the register row and detail are in `livetest-remediation-register.md`. Not fixed here: the livetest worker files, it does not change product code.

**3. October plan status lines (audit of the seven Step 8 landings, read 18 Dec).** Landing commits (all ancestors of main): Phase 1 per-step commits to 3b8ae6ce0 (1 Dec); Phase 3 f0142b85a (26 Nov); Phase 4 part 1 0c4b7de7a (23 Oct); part 2 561c34cba (30 Oct); part 3 0389bf165 (29 Oct); Phase 5 aa7e688f3 (1 Dec); follow-ups 6426f8862 (26 Nov).
- Says "On main: yes": follow-ups (this landing commit), Phase 3 (113b16290...), Phase 5 (9a431e37...). (Corrected 29 Dec 2026: those two commits are other jobs' landings; see the fourteenth pass.)
- Phase 1 (`_plan.md`, active, edited by another session at 04:40 today): "As built, confirmed 18 Dec 2026 against main: all 18 steps built", gated steps unbuilt on purpose; no literal "On main" line. Not touched, so as not to collide with that session.
- Phase 4 part 1 (`_completed`): no "On main" line; its first status paragraph (23 Oct) says the work is "ready for independent queue verification", which is out of date because the queue landed it as 0c4b7de7a after 3 verification rounds.
- Phase 4 part 3 (`_completed`): no "On main" line; its top status (29 Oct) says independent verification and integration are pending, out of date because the queue landed it as 0389bf165 after 4 rounds.
- Phase 4 part 2: plan retired to `docs/_archive/plans/`; its first section is a verifier finding, no line; landed 561c34cba after 1 round.
- Not corrected: the two `_completed` files may not be edited by a worker (global rule, AGENTS.md and the runbook), and I did not rename them back since no new work is being added. Recorded as an unticked check with a "Needs you" line.

**4. Visible toggle on the installed window:** unchanged, James reads it. Installed store: `codexBackupKeepThree: true` (read 04:58 +03). No agent can see the window (no debug port, Computer Use hard-denies Harness, browser computers cannot reach it, Mac desktop is off limits).

**Targeted automated checks (worktree):** `npm run test:quiet -- codex-backup-retention-policy.spec.ts late-runtime-codex-backup-step.spec.ts storage-usage-card.component.spec.ts` gave 3 files, 51 tests passed, exit 0 (ran on the Windows PC). No product code changed this pass, so these are unchanged from 18 Dec 02:20; the new defect (LT-1402) has no test yet.

**Result per check**
- Follow-ups landing: PASS (7 Dec), unchanged.
- Every plan's "On main" line: OPEN, needs James (two closed plans).
- First installed keep-three run before/after: OPEN, needs the next normal restart; copy shows exact agreement.
- Visible toggle on installed window: OPEN, James.
- Turn-off persistence: PASS by James's decision, unchanged.

**Capability gap:** not filed. The remaining blockers are people (James's reading, his restart timing, his say-so on closed plans), not missing tools.

**Cleanup:** both copies stopped (`stop --port 9792`; the port no longer answers). `/tmp/aio-lt-queue-ec8ee8bf-seed` and `/tmp/aio-lt-queue-ec8ee8bf-b` were removed on the test Mac and `ls -d /tmp/aio-lt-queue-ec8ee8bf*` there found nothing. The test Mac's backup folder holds its own 3 reconcile copies and the clean-up and archive copies; the three seeded files were deleted by the copy.

## Evidence run, 18 Dec 2026 (third pass, queue livetest worker, about 07:10-07:25 +03)

Answers the four findings of verifier round 2. Read-only. No dev app, package or browser was started, and nothing in James's data was written, deleted or restarted.

**Re-read now (07:1x +03).** `~/.ai-orchestrator/codex/backups` still has exactly the three baseline files (`...T000715506Z` 227,086,336 bytes, `...T030555608Z` 228,433,920, `...T044016715Z` 228,855,808; modified 16 Dec 03:07:15, 06:05:56, 07:40:16 +03). `app.asar` still dated 16 Dec 02:28. The only keep-three line in the current log is the 16 Dec one (`selected 1, removed 1, failed 0, bytesFreed 221896704`, timestamp 1797379635817 ms = 00:07:15.817Z = 03:07:15 +03). Nothing has changed since the second pass, so the open baseline still stands.

**Finding 1 (installed pruning claim): fixed in the document.** The ticked turn-off item is now scoped to what James accepted (turn-off on the isolated copy). The installed 16 Dec run is reported everywhere as a log record with no matching before/after listing; the older "PASS" lines for the 11 Nov log entry, the 11 Dec "supported again" line and the 18 Dec "start-up half is shown" line were corrected or withdrawn. Time zones are now spelled out under the first-run check: the 00:07:15.506Z file was made 311 ms before the log line, and the other two files are 3 and 4.5 hours later, so the listing cannot show that run's delta.

**Finding 2 (first installed run, same-run record): still open, needs James.** The check stays unticked. Either the next normal restart (his timing) with a fresh before-and-after capture, or his decision to accept the test Mac copy's exact before/after (log `selected 3, removed 3, failed 0, bytesFreed 6000` against three files of 1,000, 2,000 and 3,000 bytes gone) as the proof. A worker cannot create a same-run record for a run that has already happened.

**Finding 3 (installed checkbox): still open, needs James.** Installed store is `true`. No agent can read the native window (no debug port, Computer Use hard-denies Harness, the browser computers cannot reach it). Unchanged line under the check.

**Finding 4 (landing statements): still open, needs James.** The Needs-you line now names all three closed Phase 4 plans, including the archived part 2 (`On main: yes (561c34cba)`), and offers the alternative of accepting the landing audit above. Phase 1's active plan has no literal line (its history still reads "On main: no."); left for its owning worker.

**Targeted automated checks (worktree):** `npm run test:quiet -- codex-backup-retention-policy.spec.ts late-runtime-codex-backup-step.spec.ts storage-usage-card.component.spec.ts` gave 3 files, 51 tests passed, exit 0 (ran on the Windows PC). No product code changed. LT-1402 is still filed in the register and has no fix or test yet.

**Result per check**
- Follow-ups landing: PASS (7 Dec), unchanged.
- Every plan's "On main" line: OPEN, needs James (approval or acceptance of the audit).
- First installed keep-three run before/after: OPEN, needs James (restart timing or acceptance of the copy).
- Visible toggle on installed window: OPEN, James reads it.
- Turn-off persistence: PASS by James's decision, turn-off half only.

**Capability gap:** not filed. Every blocker is a person (James's reading, restart timing, approval on closed plans), not a missing tool.

**Cleanup:** nothing was started, so nothing to stop or delete.

## Evidence run, 18 Dec 2026 (fourth pass, queue livetest worker, about 09:25-09:35 +03)

Answers the three findings of verifier round 3. Read-only. No dev app, package or browser was started (each open check is about the installed app or a closed plan, which no copy can show, and an isolated copy prunes the real folder, LT-1402). Nothing in James's data was written, deleted or restarted. Each open check already carries a "Needs you" line, so none was re-run; this pass only refreshes the facts behind them.

**Installed app, read 09:26 (+03)**
- `~/.ai-orchestrator/codex/backups`: four reconcile copies, nothing else: `...20261216T000715506Z` 227,086,336 bytes (16 Dec 03:07:15), `...20261216T030555608Z` 228,433,920 (06:05:56), `...20261216T044016715Z` 228,855,808 (07:40:16), `...20261218T043446818Z` 231,768,064 (18 Dec 07:34:47). The fourth copy arrived after the third pass's 07:1x read, which is why the three-file baseline under the first-run check was replaced by this listing and by the rule "take the before listing immediately before the restart".
- `app.asar` dated 16 Dec 02:28:06; `settings.json` (changed 18 Dec 02:20:10) has `"codexBackupKeepThree": true` and `"__migration_codex_backup_keep_three_20261020": true`.
- App log, five current files: one `Initializing Harness` line (in `app.log.2`, ts 1797379634257 = 16 Dec 03:07:14 +03) and one `Codex backup keep-3 run` line (ts 1797379635817, `selected 1, removed 1, failed 0, bytesFreed 221896704`). So there has been no installed start since 16 Dec, and four copies is what the policy expects between starts (pruning runs only at start-up).

**Landing audit, re-run 09:3x:** `git merge-base --is-ancestor <commit> main` returned 0 for all seven Step 8 landings (3b8ae6ce0, f0142b85a, 0c4b7de7a, 561c34cba, 0389bf165, aa7e688f3, 6426f8862). The three closed Phase 4 plans were not edited (rule against changing `_completed` or archived files).

**Finding 1 (visible checkbox and About build identity): still open, needs James.** No agent route reaches the installed window: it has no debug port, Computer Use hard-denies Harness itself, the browser computers reach their own browsers, and a dev or packaged copy is a different app. James's recorded answer is that he checks the switch himself. Line under the check unchanged.

**Finding 2 (first installed run, same-run record): still open, needs James.** Baseline line updated (above). Either his next normal restart with a listing just before and after, or his decision to accept the test Mac copy's exact match.

**Finding 3 (Phase 4 landing statements): still open, needs James.** His approval to add the three "On main: yes" lines, or his decision to accept the audit above.

**Targeted automated checks (worktree):** `npm run test:quiet -- codex-backup-retention-policy.spec.ts late-runtime-codex-backup-step.spec.ts storage-usage-card.component.spec.ts` gave 3 files, 51 tests passed, exit 0 (ran on the Windows PC). No product code changed. LT-1402 stays REPRODUCED, NOT FIXED.

**Result per check**
- Follow-ups landing: PASS (7 Dec), unchanged.
- Pre-restart listing: PASS (9 and 11 Nov), unchanged.
- Turn-off persistence: PASS by James's decision, turn-off half only, unchanged.
- Every plan's "On main" line: OPEN, needs James.
- Visible toggle on installed window: OPEN, James reads it.
- First installed keep-three run before/after: OPEN, needs James.

**Capability gap:** not filed. Every blocker is a person (his reading of his own window, his restart timing, his say-so on closed plans), not a missing tool.

**Cleanup:** nothing was started, so nothing to stop or delete.

## Evidence run, 18 Dec 2026 (fifth pass, queue livetest worker, about 11:15-11:20 +03)

Answers the three findings of the next verifier round, all marked as needing James. Read-only. No dev app, package or browser was started (the same reasons as the fourth pass), and nothing in James's data was written, deleted or restarted. No check was re-run: each open one carries a "Needs you" line.

**Facts re-read 11:15 (+03), unchanged from 09:26:** the backups folder holds the same four reconcile copies (227,086,336, 228,433,920, 228,855,808 and 231,768,064 bytes), nothing else; `app.asar` dated 16 Dec 02:28:06; installed `settings.json` has `"codexBackupKeepThree": true`; the five current log files still hold one `Initializing Harness` line and one `Codex backup keep-3 run` line (ts 1797379635817, `selected 1, removed 1, failed 0, bytesFreed 221896704`), so there has been no installed start since 16 Dec 03:07.

**Landing audit:** `git merge-base --is-ancestor <commit> main` returned 0 for all seven Step 8 landings again. The Phase 1 plan was not edited: its livetest document was changed at 11:15:00 by another session, so its owner adds the "On main" line.

**Targeted automated checks (worktree):** the three retention/card specs gave 3 files, 51 tests passed, exit 0 (Windows PC). `npm run register:archive -- --apply` exit 0, nothing moved.

**Result per check:** unchanged from the fourth pass. Three checks open, each needing James: the visible checkbox and About build identity on his installed window; his restart timing for a same-run before/after (or accepting the test Mac copy's exact match); his approval to add "On main: yes" to the three closed Phase 4 plans (or accepting the landing audit).

**Capability gap:** not filed; every blocker is a person, not a missing tool.

**Cleanup:** nothing was started, so nothing to stop or delete.

## Evidence run, 18 Dec 2026 (sixth pass, queue livetest worker, about 12:50-13:05 +03)

Answers verifier round 2's five findings. Read-only. No dev app, package or browser was started (each open check is about the installed app or a closed plan, and an isolated copy on this Mac would prune the real folder, LT-1402). Nothing in James's data was written, deleted or restarted.

**Finding 4 (restart recipe ignored copies made during the start): fixed.** The recipe under the first-run check now compares by file name and counts any reconcile copy the same start writes before pruning. Evidence from the code and the installed log: `late-runtime-initialization-steps.ts:354-355` runs the rollout-path reconcile right before `Codex backup pruning`, and `codex-private-rollout-reconcile.ts:102-104` writes a `state_5-before-rollout-reconcile-<stamp>` copy when it has rows to rewrite; the reconcile is called only from that start-up step. The installed log's 16 Dec start shows it happening: `Reconciled private Codex rollout paths` (ts 1797379635814, rewritten 38) then `Codex backup keep-3 run` (ts 1797379635817, removed 1); the file `...T000715506Z` was written in between. Selection is by name stamp (`codex-state-backup-retention.ts:38-41`), so a copy made in the start is always among the newest three and never counted as removed.

**Finding 5 (blanket fresh-profile pass): fixed.** The "a fresh isolated install remains off" half of the open checkbox check now carries "Failed (18 Dec 2026): LT-1402". The 7 Dec pass is narrowed to a shared folder of exactly 3 copies, and its step 2 is marked as the defect itself (a fresh profile turning on from the shared folder). LT-1402 is in the register as REPRODUCED, NOT FIXED.

**Findings 1-3: still need James** (installed window reading, restart timing or acceptance of the copy, approval or acceptance on the closed Phase 4 plans). Their "Needs you" lines are unchanged.

**Installed app re-read 12:53 (+03).** `app.asar` 16 Dec 02:28:06; `settings.json` has `"codexBackupKeepThree": true`; the five installed log files (earliest ts 1797345595133) hold one keep-three line (16 Dec 03:07:15) and no later start. The backups folder changed since the 11:15 read with no installed log line: `...T000715506Z` and `...T030555608Z` are gone, and `...20261218T083632971Z` (11:36:34) and `...20261218T090245747Z` (12:02:46) arrived; four copies remain (listed under the first-run check). Because the reconcile runs only at a Harness start, the two new copies mean two starts of some other Harness process using this Mac's real `HOME`. That pattern fits a non-installed process with keep-three on at 11:36 (4 + 1 made = 5, removed 2) and one with it off at 12:02, which is LT-1402's behaviour, but I could not find that process's log: no `app.log` under `/private/tmp` or `~/Library/Application Support` other than the installed one was written after 11:30. Unproven; recorded so the next "before" listing is not mistaken for a stable baseline.

**Targeted automated checks (worktree):** `npm run test:quiet -- codex-backup-retention-policy.spec.ts late-runtime-codex-backup-step.spec.ts storage-usage-card.component.spec.ts` gave 3 files, 51 tests passed, exit 0 (Windows PC). `npm run register:archive -- --apply` exit 0, nothing moved. No product code changed.

**Result per check**
- Follow-ups landing: PASS (7 Dec), unchanged.
- Pre-restart listing: PASS (9 and 11 Nov), unchanged.
- Turn-off persistence: PASS by James's decision, turn-off half only, unchanged.
- Visible toggle on installed window: OPEN, James reads it. Fresh-install-stays-off half: FAILED, LT-1402.
- First installed keep-three run before/after: OPEN, needs James; recipe corrected.
- Every plan's "On main" line: OPEN, needs James.

**Capability gap:** not filed; every remaining blocker is a person or the open defect LT-1402, not a missing tool.

**Cleanup:** nothing was started, so nothing to stop or delete.

## Evidence run, 24 Dec 2026 (seventh pass, queue livetest worker, about 03:10-03:25 -03)

Resumed by James. The recorded answer is unchanged: he will check the switch himself and accepts the isolated evidence for turning it off. Every open check carries a "Needs you" line, and the failed half's defect (LT-1402) is still REPRODUCED, NOT FIXED, so none was re-run. No dev app was started: no copy can show the installed window, a past installed run or a closed plan. Nothing in James's data was written, deleted or restarted. This Mac's clock is now -03, where the 18 Dec passes were +03; times below are UTC unless marked.

**Installed app has restarted since the sixth pass.** `shutdown.ndjson` (which carries pid and `isPackaged:true`) shows installed quits on 21 Dec 10:39, 10:52, 10:54 and 20:16, 22 Dec 11:06 and 24 Dec 02:21. The current logs hold three starts, each soon after one of those quits. The earlier 21 Dec starts have rotated out.

| Start | Keep-3 line | Selected / removed / failed | bytesFreed |
| --- | --- | --- | --- |
| 21 Dec 20:25:44 | 20:25:46 | 1 / 1 / 0 | 231,821,312 |
| 22 Dec 11:08:35 | 11:08:36 | 1 / 1 / 0 | 231,821,312 |
| 24 Dec 02:27:52 | 02:27:54 | 2 / 2 / 0 | 467,652,608 |

**After state of the 24 Dec start.** The folder holds exactly three reconcile copies (listed under the first-run check). The newest is stamped 02:27:53.631, between that start's first line and its keep-3 line, so the start made it. Another queue session's `ls` at 04:30:12 shows the same three names and sizes. Three left, all newest, agrees with the expected "at most the newest three remain".

**Still not a before-and-after match.** I looked for a listing taken just before any of the three starts: session transcripts (Claude and Codex, changed since 18 Dec), Harness's stored session records, the plans folder, and macOS local snapshots (none exist, and no Time Machine disk is set up). The only listings found were taken after the 24 Dec start. The names and sizes of the removed files therefore cannot be checked against the log, and the check stays open.

**Setting:** installed `settings.json` has `"codexBackupKeepThree": true` and the migration key `true`; app.asar is dated 23 Dec 23:22:56 (-03) and contains `codexBackupKeepThree` (22 hits). The visible switch is unobserved.

**Landing audit:** `git merge-base --is-ancestor <commit> main` returned 0 for all seven Step 8 landings. The three closed Phase 4 plans still have no "On main" line and were not edited. Phase 1's active plan has none either.

**Automated checks (worktree):** the three retention and card specs gave 3 files, 51 tests passed, exit 0 (Windows PC). `npm run register:archive -- --apply` exit 0, nothing moved. No product code changed.

**Result per check**
- Follow-ups landing, pre-restart listing, turn-off persistence: PASS, unchanged.
- Visible switch on the installed window: OPEN, James reads it. Fresh-install-stays-off half: FAILED, LT-1402.
- First installed keep-three run before and after: OPEN, needs James.
- Every plan's "On main" line: OPEN, needs James.

**Capability gap:** not filed; the blockers are James's reading, timing and approval, plus the open defect LT-1402.

**Cleanup:** nothing was started, so nothing to stop or delete.

## Evidence run, 24 Dec 2026 (eighth pass, queue livetest worker, about 09:35-10:30 UTC)

Answers the verifier's five findings. Nothing in James's data was written, deleted or restarted. All live copies ran on other computers.

**Finding 1 (LT-1402): reproduced, cause found, fixed.**
- Cause: the setting migration and the start-up clean-up both use `$HOME/.ai-orchestrator/codex/backups`, and nothing told them the launch was on a throwaway profile. Earlier passes filed this and left it unfixed, which is why the finding came back.
- Reproduced first in a new spec, `codex-isolated-profile.spec.ts`, with six copies in a stand-in `HOME`: 4 of 5 cases failed (switch turned on; three copies removed with it on, one with it off; shared Codex database opened). The fifth, the installed app still migrating and cleaning up, passed.
- Fix: `isIsolatedHarnessProfile()` in `src/main/app/user-data-path.ts`, set where the profile is chosen. On such a profile the migration, both clean-up modes and the rollout-path reconcile do nothing. The reconcile is included because it writes a new backup into the same folder. The installed app is unchanged.

**Live, tree d24f24bc on the Windows PC's Linux space (its own `HOME`, which had no backups folder).** Before: six seeded reconcile copies of 1,000 to 6,000 bytes, one clean-up and one archive copy of 10 bytes each. A new data folder (`/tmp/aio-lt-queue-ec8ee8bf-d`) was then started. Its `Codex backup pruning` step ended at ts 1798107562100 (10:19:22Z); at 10:19:55Z the full listing, with sizes and times, was identical (`cmp`). `settings.json`: `codexBackupKeepThree: false`. Its log has no `Codex backup keep-3 run` line. In Settings > Health > Doctor (focus emulation on, `document.hidden` false) "Keep only the newest 3 Codex backups" was drawn and unticked.

**Live, tree 9dc8f356 on the test Mac (same code; only the register differs).** Three copies seeded beside the Mac's three real ones at 09:50:45Z. The copy was quit and reopened on a profile that still had no migration marker; its clean-up step ran at 09:50:56Z. All six, and the clean-up and archive copies, were still there at 09:51:10Z, the switch was `false`, and there was no keep-three line.

**Two attempts that do not count.** (a) The first fresh start on the test Mac: the seeds had gone before it started. Another session's copy, on older code, logged `selected 3, removed 3, bytesFreed 6000` at 09:48:41Z, 45 seconds before this copy's clean-up step. That is LT-1402 happening again on unfixed code. (b) A listing on the PC at 10:18:18Z, taken before Harness had started.

**Finding 5 (Phase 1 line): added, and it is not a plain "yes".** The plan now has an "On main" line under its Status heading. Its landed work is on main up to 3b8ae6ce0 (1 Dec), but the Step 4 audit its Status describes is only on `queue/2026-10-10-oct-phase1-token-le-41ec3e` (13 files differ from main), so the line says "code only" and names that branch.

**Findings 2, 3 and 4: still need James.** Their "Needs you" lines stand. All seven Step 8 landing commits are still ancestors of main (`git merge-base --is-ancestor`, all 0). The three closed Phase 4 plans were not edited. Read at 10:00Z, the installed app's setting is `true`, its app file is unchanged, and its backups folder holds eight copies. Five arrived after its last start. Test copies running on this Mac would do that, but I did not trace which process wrote them.

**Automated checks (worktree)**
- Targeted: 27 files, 246 tests passed, exit 0 (Windows PC), covering the new spec, the profile, retention, reconcile, start-up step, settings migration and card specs.
- `npm run checks`: exit 0, all seven passed (Windows PC).
- Full suite: `npm run test:quiet` exit 0, 4354 files, 59496 tests passed (Windows PC, 20m 29s). Earlier attempts were stopped by me, not failed: one hit a 10-minute tool limit and three landed on the overloaded test Mac.
- `npm run register:archive -- --apply`: nothing moved.

**Result per check**
- Follow-ups landing, pre-restart listing, turn-off persistence: PASS, unchanged.
- Fresh isolated install stays off: PASS on this branch (was FAILED, LT-1402).
- Visible switch and About build on the installed window: OPEN, James reads it.
- First installed keep-three run before and after: OPEN, needs James.
- Every plan's "On main" line: OPEN. Phase 1 done; the three closed Phase 4 plans need James.

**Capability gap:** not filed; the remaining blockers are James's reading, timing and approval, not missing tools.

**Cleanup:** the copies were stopped (port 9792 closed). Their data folders, the seeded files on both computers and the backups folder made on the PC were removed. The test Mac's own three reconcile, one clean-up and one archive copies remain.

## Evidence run, 24 Dec 2026 (ninth pass, queue livetest worker, about 13:35-13:50 UTC)

Answers the three findings of verification round 2, all marked as needing James. One half of the first could be settled without him. Nothing in his data was written, deleted or restarted, and no dev app was started: no copy can show the installed window, an installed restart or a closed plan.

**Finding 1: the build half is settled, the visible switch is not.** Earlier passes took the build from the app file on disk. The installed app has a command that asks the running app directly, and they missed it. `aio-mcp about` (exit 0, 13:41:01Z) returned version 0.1.0, built 2026-12-24T02:21:51.800Z, branch main, commit 4c874827d5fa192eadd2d2b56169433f74b2668a, local changes at build Yes, data folder `~/Library/Application Support/harness`, memory database `090_global_pause_entry_yolo`, loops and queue 69. The page and the command call the same function. The build came before the last installed start (02:27:52Z), and 93f0c9298 and 6426f8862 are both ancestors of its commit. "Local changes at build: Yes" means the build held uncommitted changes to tracked files, so the commit alone does not describe it fully. `aio-mcp settings get codexBackupKeepThree` returned `true` from the running app. How the switch is drawn is still unobserved.

**Finding 2: still open.** Read at 13:36:54Z: the same eight copies as at 10:00Z, and no installed start since 02:27:52Z, so there is no new run to match. The check now carries the two exact capture commands.

**Finding 3: still open.** The three closed Phase 4 plans still have no "On main" line and were not edited. Their landing commits 0c4b7de7a, 561c34cba and 0389bf165 are still ancestors of main.

**Automated checks (worktree, after main was merged in):** six specs covering the LT-1402 fix, profile, retention, reconcile, start-up step and card: 6 files, 88 tests passed, exit 0 (Windows PC). `npm run register:archive -- --apply` exit 0, nothing moved. `npm run checks` exit 0, all seven passed (Windows PC). No product code changed in this pass, so the full test suite was not repeated on the merged tree; its last pass is in the eighth pass, before that merge.

**Result per check**
- Follow-ups landing, pre-restart listing, turn-off persistence: PASS, unchanged.
- Fresh isolated install stays off: PASS on this branch, unchanged.
- Running build identity: RECORDED from the running app.
- Visible switch on the installed window: OPEN, needs James.
- First installed keep-three run before and after: OPEN, needs James.
- Every plan's "On main" line: OPEN, the three closed Phase 4 plans need James.

**Capability gap:** not filed; what remains is James's reading, timing and approval, not a missing tool.

**Cleanup:** nothing was started, so nothing to stop or delete.

## Evidence run, 26 Dec 2026 (tenth pass, queue livetest worker, from 01:50 UTC)

Answers the four findings left when the job was parked. Read-only on James's Mac: nothing was written, deleted or restarted, and no dev app was started, because the one check still open is about the installed window.

**Finding 2 (installed clean-up, before and after): closed for a later start; the first-run check is open again, see the eleventh pass.** The pieces already existed. The ninth pass listed the folder with sizes at 13:36:55Z on 24 Dec, and the installed app was next started at 18:12:19Z. The ninth pass's document kept only the count, so the later checker could not match it. The full listing is in that worker's own session record (`~/.claude/projects/-Users-suas-work-orchestrat0r-ai-orchestrator--worktrees-queue-2026-10-20-oct2-phaseb-land-bu-8ee8bf/256c4c27-c3f7-4a42-8c68-13538d0c0788.jsonl`, line 80). The eighth pass's listing at 10:00:03Z (`a7bde77d-0ca9-49f7-9989-5a097d26b3cf.jsonl`, line 354) is identical.

| File stamp (UTC) | Bytes | Before, 24 Dec 13:36:55Z | After, 26 Dec 01:51:40Z |
| --- | --- | --- | --- |
| 20261222T110836448Z | 241,664,000 | there | gone |
| 20261223T210733859Z | 245,014,528 | there | gone |
| 20261224T022753631Z | 245,379,072 | there | gone |
| 20261224T063126583Z | 246,087,680 | there | gone |
| 20261224T064748772Z | 246,099,968 | there | gone |
| 20261224T070956072Z | 246,161,408 | there | gone |
| 20261224T072239285Z | 246,161,408 | there | there |
| 20261224T074114139Z | 246,161,408 | there | there |
| 20261224T181221329Z | 246,628,352 | not yet made | there |

- Log for that start: `Initializing Harness` 18:12:19.400Z; `Reconciled private Codex rollout paths` 18:12:22.243Z (rewritten 48), which wrote the ninth file at 18:12:21.329Z; `Pruned automatic Codex safety copies` and `Codex backup keep-3 run`, both 18:12:22.309Z, `selected 6, removed 6, failed 0, bytesFreed 1470406656`.
- Match: 8 before + 1 made in the start - 3 kept = 6 removed. The six missing files add up to 1,470,406,656, equal to the log to the byte. The three left are the newest three by name.
- It was the installed app: `shutdown.ndjson` has the installed app (`isPackaged:true`, `/Applications/Harness.app`) quitting at 18:06:15Z (pid 62268) and again at 18:12:31Z (pid 86607), with this start between them, 4 min 44 s after `app.asar` was replaced (18:07:35Z).
- The next start, 18:13:51Z, logged 0 removed. There has been no start since, so the listing taken now still shows the result.
- Limits: the "before" listing is 4 h 35 min before the start, not seconds. The exact byte total leaves no room for a different set having been removed, apart from the three files of equal size, and the after listing settles which of those went. This is a later installed run, not the first one in November, for which no listing exists. The log line carries no process id; the timing above is what ties it to the installed app.

**Finding 3 (three closed tooltip plans): closed.** Each has an "On main: yes" line: `2026-10-10-oct-phase4-tooltips_plan_completed.md` (0c4b7de7a), `2026-10-10-oct-phase4c-tooltips-finish_plan_completed.md` (0389bf165) and the archived `2026-10-10-oct-phase4b-tooltips-migration_plan_completed.md` (561c34cba). James's approval is in the session record: "correct them", 24 Dec 20:50:14Z, replying to a list that asked about these three plans. Another session made the edits; this pass only read them. `git merge-base --is-ancestor <commit> main` returned 0 for all seven landings.

**Finding 4 (wrong job and migrations cited): corrected in place** in the 7 Dec evidence and in the Step 8.4 check. `git log -1 --format=%B 6426f8862` gives item 24a54744-563b-4d9d-8cd1-0e85268ca926. `git show 6426f8862` adds migrations 082 and 083, placed after the 076-080 group. Phase 1's 080 came from 1fd4e5b95.

**Finding 1 (visible switch): still open, needs James.** The running app answers `true` and its build is recorded under the check. No agent can see that window. I looked for an answer in his chats: the question was put to him on 24 and 25 Dec and no reply to it was found. "1 no. 2 yes" (25 Dec 22:02Z) follows a message asking about a loop notification and two Copilot checks, so it is not used here.

**Automated checks (worktree, up to date with main, no code changed this pass)**
- Eight targeted spec files (profile, retention, reconcile, start-up step, card and migrations): 121 tests passed, exit 0 (Windows PC).
- `npm run checks`: exit 0, all seven passed (Windows PC).
- `npm run test:quiet`, full suite: exit 0, 4378 files, 59929 tests passed (test Mac, 14m 12s).
- `npm run register:archive -- --apply`: exit 0, nothing moved.

**Result per check**
- Follow-ups landing, pre-restart listing, turn-off persistence: PASS, unchanged (evidence for the first corrected).
- Every plan's "On main" line: PASS; Phase 1 reads "code only", explained under the check. (Superseded by the eleventh pass: the line now says "yes".)
- Installed keep-three run before and after: PASS on the 24 Dec 18:12Z start. (Withdrawn in the eleventh pass: that is a later start, and the check asks for the first. Open again.)
- Fresh isolated install stays off: PASS on this branch, unchanged.
- Visible switch on the installed window: OPEN, needs James.

**Capability gap:** not filed; what remains is James looking at his own window, not a missing tool.

**Cleanup:** no app copy was started. Small helper scripts in `/tmp` were deleted.

## Evidence run, 26 Dec 2026 (eleventh pass, queue livetest worker, from 06:30 UTC)

Answers the three findings of verification round 1. Read-only on James's Mac apart from the planning documents. No dev app was started: neither open check can be settled by a copy.

**Finding 3 (Phase 1 landing line): fixed.** The Phase 1 plan's line now reads "On main: yes for the Phase B Step 8 landing (1fd4e5b95) and queue landings up to 3b8ae6ce0 (1 Dec 2026)", and then says the later Step 4 audit is not on main and names its branch. 1fd4e5b95 ("Plan: 2026-10-10-oct-phase1-token-levers (code only)", 6 Nov) is the commit that merged the Phase 1 job during Step 8. `git merge-base --is-ancestor <commit> main` returned 0 for it, for 3b8ae6ce0 and for the other six landings (6426f8862, ab5a879db, eb75475f4, 0c4b7de7a, 561c34cba, 0389bf165), and 1 for the audit branch. (Corrected 29 Dec 2026: this list first gave 113b16290 and 9a431e37a for Phase 3 and Phase 5. The two right commits were checked on 29 Dec.)

**Finding 2 (first installed keep-three run): the pass is withdrawn.** The box is unticked and has a "Needs you" line. The 24 Dec 18:12Z evidence stands, but it is for a later start. Whether it may replace the first run is James's decision, and he has not made it.

**Finding 1 (visible switch): still open, needs James.** At 06:35Z the running app still answered `true` for `codexBackupKeepThree`, and `aio-mcp about` still gave the build of 2026-12-24T18:06:28.141Z, commit 5876b9915. The backups folder holds the same three files as at 01:51Z. In the chat where both questions are outstanding, James's only later message (02:35Z) was a screenshot about a different check, so neither question is answered.

**Capability gap:** not filed; what remains is James looking at his own window and making a decision, not a missing tool.

**Automated checks (worktree with main at 06506c12c merged in; no code changed this pass)**
- Eight targeted spec files (backup start-up step, profile path, retention policy, isolated profile, reconcile, backup retention, Disk space card, queue status line): 146 tests passed, exit 0 (Windows PC).
- `npm run checks`: exit 0, all seven passed (Windows PC).
- `npm run test:quiet`, full suite: exit 0, 4379 files, 59948 tests passed (Windows PC, 13m 24s).
- `npm run register:archive -- --apply`: exit 0, nothing moved.

**Result per check**
- Follow-ups landing, pre-restart listing, turn-off persistence: PASS, unchanged.
- Every plan's "On main" line: PASS, all seven say "yes".
- Fresh isolated install stays off: PASS on this branch, unchanged.
- Visible switch on the installed window: OPEN, needs James.
- First installed keep-three run: OPEN, needs James's decision.

**Cleanup:** no app copy was started, and no command is still running.

## Evidence run, 27 Dec 2026 (twelfth pass, queue livetest worker, from 10:18 UTC)

Answers the two findings of verification round 2. Both need James, and neither can be closed by a worker. Read-only on James's Mac apart from this document. No dev app was started: a copy cannot settle either check.

**Finding 1 (visible switch): still open, needs James.** The running app answers `true` for `codexBackupKeepThree` through both `aio-mcp settings get` and `get_setting`. That is the stored value, not a sighting of the switch.

**Finding 2 (first installed keep-three run): still open, needs James's decision.** The first run's missing listing cannot be recovered. One more later start now has a matching before and after:

| File stamp (UTC) | Bytes | Before, 26 Dec about 06:35Z | After, 27 Dec 10:18Z |
| --- | --- | --- | --- |
| 20261224T072239285Z | 246,161,408 | there | gone |
| 20261224T074114139Z | 246,161,408 | there | there |
| 20261224T181221329Z | 246,628,352 | there | there |
| 20261226T072220097Z | 257,454,080 | not yet made | there |

- Before: the eleventh pass recorded the same three files as the tenth pass's listing, whose sizes are used here.
- Log: `Initializing Harness` 07:22:18.465Z; `Reconciled private Codex rollout paths` 07:22:21.089Z (rewritten 164); `Codex backup keep-3 run` 07:22:21.100Z, `selected 1, removed 1, failed 0, bytesFreed 246161408`.
- Match: 3 before + 1 made in the start - 3 kept = 1 removed, the oldest, and its size equals the log.
- It fits the installed app: `/Applications/Harness.app` quit at 07:20:25Z (`shutdown.ndjson`, pid 88898), 1 min 53 s before this start, and the running build is the one made at 07:15:20Z. The log line carries no process id.

**James's answer:** looked for in the Claude session records changed since 26 Dec 06:30Z. Both questions were put to him in chat on 26 Dec at 09:24Z. No reply to either was found, so none is assumed. That chat asked whether the test Mac's result is enough for the clean-up; the evidence offered here is stronger, because it comes from the installed app.

**Capability gap:** not filed; what remains is James looking at his own window and making a decision, not a missing tool.

**Automated checks (worktree at d379c91a1, main merged in; no code changed this pass)**
- Seven targeted spec files (retention policy, start-up step, Disk space card, isolated profile, profile path, reconcile, backup retention): 107 tests passed, exit 0 (Windows PC).
- `npm run checks`: exit 0, all seven passed (test Mac).
- `npm run register:archive -- --apply`: exit 0, nothing moved.
- Full suite: not run by this pass. The log already in the worktree from 10:03Z today, after the last merge, shows 4397 files and 60601 tests passed.

**Result per check**
- Follow-ups landing, "On main" lines, pre-restart listing, turn-off persistence, fresh isolated install stays off: PASS, unchanged.
- Visible switch on the installed window: OPEN, needs James.
- First installed keep-three run: OPEN, needs James's decision.

**Cleanup:** no app copy was started, and no command is still running.

## Evidence run, 28 Dec 2026 (thirteenth pass, queue livetest worker, from 01:00 UTC)

Takes up the same two findings of verification round 2 after the job was paused and resumed. Both need James and neither can be closed by a worker. Read-only on the installed app and its backups folder. No dev app was started: a copy cannot settle either check.

**Finding 1 (visible switch): still open, needs James.** The installed app was rebuilt and restarted since the last pass. The new build (recorded under the check) still answers `true`. That is the stored value, not a sighting of the switch.

**Finding 2 (first installed keep-three run): still open, needs James's decision.** The first run's missing listing cannot be recovered. Two more later starts agree with the listings either side of them:

| Start (UTC) | Log | File gone | Its size in the earlier listing |
| --- | --- | --- | --- |
| 27 Dec 16:43:29Z | selected 1, removed 1, failed 0, bytesFreed 246,161,408 | 20261224T074114139Z | 246,161,408 |
| 28 Dec 00:53:56Z | selected 1, removed 1, failed 0, bytesFreed 246,628,352 | 20261224T181221329Z | 246,628,352 |

- Before: the twelfth pass's listing, 27 Dec 10:18Z (three files). After: 28 Dec 01:01Z, three files: 20261226T072220097Z (257,454,080), 20261227T164330949Z (261,898,240) and 20261228T005358345Z (263,192,576).
- Each start made one new copy, then removed the oldest. No listing was taken between the two starts, so the pair is matched as a sequence: 3 before + 2 made - 3 kept = 2 removed, and each size equals its own log line.
- The second start is the installed app: it quit at 00:53:13Z (`shutdown.ndjson`, pid 9087, `/Applications/Harness.app`), 43 seconds earlier. The first start was not tied to a process in this pass.

**James's answer:** the queue's status shows no answer to either question, and the readiness decision passed to this job is the 18 Dec one, which covers only turning the setting off. Reading the parent chat was refused (cross-session messaging is off in Settings), so no chat was read. In the same step as that request, a text search of the Claude session records was run; it returned no messages, only the names of files mentioning the setting, and none was opened after the refusal. A reply given only in chat would therefore not be seen here.

**Capability gap:** not filed; what remains is James looking at his own window and making a decision, not a missing tool.

**Automated checks (worktree at 495424bc9, main merged in; no code changed this pass)**
- Seven targeted spec files (the same list as the twelfth pass): 107 tests passed, exit 0 (Windows PC).
- `npm run checks`: exit 0, all seven passed (test Mac).
- `npm run register:archive -- --apply`: exit 0; moved the closed entries LT-1546 and LT-1548 to the archive. Neither belongs to this document.
- `npm run test:quiet`, full suite: exit 0, 4406 files, 60918 tests passed (Windows PC, 25m 10s). An earlier start of the same suite on a busy test Mac was stopped by this worker after 19 files and is not counted.

**Result per check**
- Follow-ups landing, "On main" lines, pre-restart listing, turn-off persistence, fresh isolated install stays off: PASS, unchanged.
- Visible switch on the installed window: OPEN, needs James.
- First installed keep-three run: OPEN, needs James's decision.

**Cleanup:** no app copy was started, and no command is still running.

## Evidence run, 29 Dec 2026 (fourteenth pass, queue livetest worker, from 16:20 UTC)

Answers the three findings of verification round 1. Read-only on the installed app and its backups folder. No dev app was started: a copy cannot settle either open check.

**Finding 3 (wrong landing commits): fixed.** 113b16290 is the landing of a capability repair and 9a431e37a is the automation account rules live test. Corrected in the Phase 3 plan's line, the Phase 5 plan's line, and the 18 and 26 Dec passages here that repeated them.

| Plan | Commit its line names | Committed (UTC) | On main |
| --- | --- | --- | --- |
| Phase 1 | 1fd4e5b95 | 6 Nov 15:19 | yes |
| Phase 3 | ab5a879db | 7 Nov 00:31 | yes |
| Phase 4 part 1 | 0c4b7de7a | 23 Oct 03:31 | yes |
| Phase 4 part 2 | 561c34cba | 30 Oct 10:17 | yes |
| Phase 4 part 3 | 0389bf165 | 29 Oct 15:00 | yes |
| Phase 5 | eb75475f4 | 6 Nov 03:07 | yes |
| Follow-ups | 6426f8862 ("this landing commit") | 26 Nov 22:39 | yes |

- Each commit's subject names that plan (`git log -1`), and `git merge-base --is-ancestor <commit> main` returned 0 for each. The later landings named in three lines were checked the same way: 3b8ae6ce0 (Phase 1), f0142b85a (Phase 3) and 97c0b0573 (Phase 5).
- Phase 3's plain "yes" also claimed too much. Its 16 to 22 Dec Copilot credit fixes are only on `queue/2026-10-10-oct-phase3-calm-scr-83467f`, and its live-check fixes only on `queue/2026-10-10-oct-phase3-calm-scr-2f3ec0` (neither is an ancestor of main). The line now says so.
- Likely source of the wrong commits: when a job has nothing to land, the queue records main's latest commit as its landing (`plan-queue-landing.ts:339`), and that commit goes into the plan's line. Read from the code, not reproduced. Not changed here; reported as a follow-up.

**Finding 1 (visible switch): still open, needs James.** The running app's build is recorded under the check and it still answers `true`. That is the stored value, not a sighting of the switch.

**Finding 2 (first installed keep-three run): still open, needs James's decision.** The first run's missing listing cannot be recovered. Three more later starts agree with the listings either side of them:

| Clean-up log line (UTC) | Log | Size in the 28 Dec 01:01Z listing | File |
| --- | --- | --- | --- |
| 28 Dec 09:55:07Z | selected 1, removed 1, failed 0, bytesFreed 257,454,080 | 257,454,080 | 20261226T072220097Z |
| 28 Dec 10:37:28Z | selected 1, removed 1, failed 0, bytesFreed 261,898,240 | 261,898,240 | 20261227T164330949Z |
| 28 Dec 22:08:12Z | selected 1, removed 1, failed 0, bytesFreed 263,192,576 | 263,192,576 | 20261228T005358345Z |

- After, 29 Dec 16:21Z: three files, 20261228T095505288Z (264,548,352), 20261228T103726894Z (264,552,448) and 20261228T220811166Z (265,637,888). No listing was taken between the starts, so they are matched as a sequence: 3 before + 3 made - 3 kept = 3 removed. These starts were not tied to a process in this pass.

**James's answer:** the queue's status for this item, read today, shows no answer to either question. No chat was read.

**Capability gap:** not filed; what remains is James looking at his own window and making a decision, not a missing tool.

**Automated checks (worktree at 3c77117bd, main at 6338cecf4 merged in; no code changed this pass)**
- Seven targeted spec files (the same list as the twelfth pass): 107 tests passed, exit 0 (Windows PC).
- `npm run test:quiet`, full suite: exit 0, 4426 files, 61747 tests passed (Windows PC, 18m 21s; its Mac-only tests ran on this Mac).
- `npm run checks`: the first try did not run (exit 69, no test machine free for 20 minutes). Run again as two halves: typecheck, typecheck:spec, lint and check:ts-max-loc, exit 0; check:ui-hints, build:main and build:renderer, exit 0 (both Windows PC).
- `npm run register:archive -- --apply`: exit 0; moved the closed entries LT-1549, LT-1552, LT-1553, LT-1556 and LT-1558 to the archive. None belongs to this document.

**Result per check**
- Every plan's "On main" line: PASS after the correction above.
- Follow-ups landing, pre-restart listing, turn-off persistence, fresh isolated install stays off: PASS, unchanged.
- Visible switch on the installed window: OPEN, needs James.
- First installed keep-three run: OPEN, needs James's decision.

**Cleanup:** no app copy was started, and no command is still running.

## Evidence run, 30 Dec 2026 (fifteenth pass, queue livetest worker, from 08:25 UTC)

Resumed to resolve a merge conflict with main (08a577544). Read-only on the installed app and its backups folder. No dev app was started: a copy cannot settle either open check.

**Merge:** one conflicted file, the defect register's archive. Both sides had archived LT-1553, at different places, with identical text (compared by script). Main's place was kept, so the archive now equals main's. No entry from either side is missing and none is doubled. Main changed none of this job's five code files.

**Finding 1 (visible switch): still open, needs James.** The installed app was rebuilt and restarted since the last pass. The new build (recorded under the check) still answers `true`. That is the stored value, not a sighting of the switch.

**Finding 2 (first installed keep-three run): still open, needs James's decision.** The first run's missing listing cannot be recovered. One more later start agrees with the listings either side of it:

- Before: the fourteenth pass's listing, 29 Dec 16:21Z, 38 minutes earlier (three files).
- Log: `Initializing Harness` 16:59:30.959Z; `Reconciled private Codex rollout paths` 16:59:35.114Z (rewritten 56); `Codex backup keep-3 run` 16:59:35.121Z, `selected 1, removed 1, failed 0, bytesFreed 264548352`.
- After, 30 Dec 08:28Z: three files, 20261228T103726894Z (264,552,448), 20261228T220811166Z (265,637,888) and 20261229T165933959Z (270,577,664, made in this start).
- Match: 3 before + 1 made - 3 kept = 1 removed. The file gone is the oldest, 20261228T095505288Z, and its listed size, 264,548,352, equals the log.
- This start was not tied to a process in this pass.

**"On main" lines:** the seven commits in the fourteenth pass's table are still ancestors of main (`git merge-base --is-ancestor`, each 0).

**James's answer:** the queue's status for this item, read today, shows no answer to either question. No chat was read.

**Capability gap:** not filed; what remains is James looking at his own window and making a decision, not a missing tool.

**Automated checks (worktree with main at 08a577544 merged in; no code changed this pass)**
- Nine targeted spec files (retention policy, isolated profile, profile path, reconcile, backup retention, both start-up step files, live-test context, live-test copy): 128 tests passed, exit 0 (Windows PC).
- Full suite, run as two halves at the same time: `npm run test:quiet -- --shard=1/2`, exit 0, 2221 files, 30174 tests; `--shard=2/2`, exit 0, 2220 files, 32041 tests (both Windows PC). Together 4441 files, 62215 tests passed.
- The 13 Mac-only spec files, named in a run of their own because a half does not start them on a Mac: exit 0. 395 tests passed on the test Mac, 4 skipped.
- `npm run checks`, as two halves: typecheck, typecheck:spec, lint and check:ts-max-loc, exit 0; check:ui-hints, build:main and build:renderer, exit 0 (both test Mac).
- `npm run register:archive -- --apply`: exit 0, nothing to move.

**Result per check**
- Every plan's "On main" line, follow-ups landing, pre-restart listing, turn-off persistence, fresh isolated install stays off: PASS, unchanged.
- Visible switch on the installed window: OPEN, needs James.
- First installed keep-three run: OPEN, needs James's decision.

**Cleanup:** no app copy was started, and no command is still running.

## Evidence run, 30 Dec 2026 (sixteenth pass, queue livetest worker, from 11:20 UTC)

Answers the two high findings of verification round 2. Both are marked as needing James, and neither can be closed by a worker. Read-only on the installed app and its backups folder. No dev app was started: a copy cannot settle either check.

**Finding 1 (visible switch): still open, needs James.** At 11:20Z the running app gave the same build as the fifteenth pass and still answered `true`. That is the stored value, not a sighting of the switch.

**Finding 2 (first installed keep-three run): still open, needs James's decision.** The first run's missing listing cannot be recovered. There is nothing new to match: the newest `Initializing Harness` and `Codex backup keep-3 run` log lines are still the 29 Dec 16:59Z ones, and at 11:58Z the folder held the same three files, with the same sizes, as the fifteenth pass listed.

**James's answer:** the queue's status for this item, read at 11:20Z, shows no answer to either question. No chat was read.

**"On main" lines:** the seven landing commits are still ancestors of main (`git merge-base --is-ancestor`, each 0).

**Capability gap:** not filed; what remains is James looking at his own window and making a decision, not a missing tool.

**Automated checks (worktree at b682b725d, main at 058957bbf merged in; no code changed this pass)**
- Seven targeted spec files (retention policy, isolated profile, profile path, reconcile, backup retention, both start-up step files): 68 tests passed, exit 0 (Windows PC).
- Disk space card spec, plus the two spec files the latest merge from main changed (`dev-app.spec.ts`, `remote-run-winworker.spec.ts`): 3 files, 321 tests passed, exit 0 (Windows PC).
- `npm run checks`, in parts: typecheck, typecheck:spec, lint and check:ts-max-loc, exit 0 (test Mac); check:ui-hints, build:main and build:renderer, each exit 0 (Windows PC). A first try at those last three together was cut off by this worker's 10-minute command limit (exit 143) and is not counted.
- `npm run register:archive -- --apply`: exit 0, nothing to move.
- Full suite: not run by this pass. Its last pass is in the fifteenth pass, before the latest merge, which changed only test-machine scripts, their specs and documents.

**Result per check**
- Every plan's "On main" line, follow-ups landing, pre-restart listing, turn-off persistence, fresh isolated install stays off: PASS, unchanged.
- Visible switch on the installed window: OPEN, needs James.
- First installed keep-three run: OPEN, needs James's decision.

**Cleanup:** no app copy was started, and no command is still running.

## Evidence run, 31 Dec 2026 (seventeenth pass, queue livetest worker, from 20:50 UTC)

Resumed after James settled the two open checks. Read-only on the installed app and its backups folder. No dev app was started: no check was left to run.

**Finding 1 (visible switch): closed by James's decision.** His words were checked in the chat they were typed in (31 Dec, 20:08:44Z). Question 9 was "Is "Keep only the newest 3 Codex backups" ticked in Settings → Doctor → Disk space?" and he answered "check via the CLI for box 9, if you cant - update the CLI so you can". Read again in this pass: `codexBackupKeepThree` is `true` in the running installed app (version 0.1.0, built 2026-12-30T17:00:48.854Z, branch main, commit 058957bbff576d4578887262f16e41897b0f1698, local changes at build Yes). `storage-usage-card.component.html:5` binds the box to that setting. This is the stored value, not a sighting of the window.

**Finding 2 (first installed keep-three run): closed by James's decision.** Same message: question 2 was "Accept the 24 December backup clean-up as proof that the clean-up works?" and he answered "yes to 1-8". The first run itself is still unmatched to a listing. At 20:54Z the folder held three automatic copies: 20261228T220811166Z (265,637,888), 20261229T165933959Z (270,577,664) and 20261230T170544699Z (281,309,184).

**LT-1402's register entry corrected.** Its root-cause section said links and unrelated files stay "(verified above)", but the 18 Dec live run had neither in the folder. It now credits the live listing with the clean-up and archive copies only, and the automated tests with links and unrelated files.

**"On main" lines:** the eight landing commits this document cites (93f0c9298, 6426f8862, 1fd4e5b95, ab5a879db, eb75475f4, 0c4b7de7a, 0389bf165, 561c34cba) are ancestors of main (each 0).

**Automated checks (worktree at dab8de2c0, main merged in; only the register entry changed)**
- Five targeted spec files (retention policy, backup retention, isolated profile, profile path, disk space card): 86 tests passed, exit 0 (Windows PC).
- Full suite, as two halves. Second half: exit 0, 2241 files, 32861 tests passed. First half: exit 1, 30971 tests passed, none failed, but `context-evidence-incident-replay.spec.ts` ran out of its 30-second setup limit while the PC was full. That file run alone: exit 0, 10 tests passed. This job does not touch it. The first half was not run again (all Windows PC).
- The 13 Mac-only spec files, named in a run of their own: exit 0, 412 passed, 4 skipped (Windows PC, with the parts Linux skips run on a Mac).
- `npm run checks`, as two halves: typecheck, typecheck:spec, lint and check:ts-max-loc, exit 0 (Windows PC); check:ui-hints, build:main and build:renderer, exit 0 (test Mac).
- `npm run register:archive -- --apply`: exit 0, nothing to move.

**Result per check**
- Every plan's "On main" line, follow-ups landing, pre-restart listing, fresh isolated install stays off: PASS, unchanged.
- Turn-off persistence, visible switch, first installed keep-three run: closed on James's decisions, as the Status block says.

**Cleanup:** no app copy was started, and no command is still running.

> Closure history: `2026-10-20-oct2-phaseB-land-built-work_livetest_history_e14be1e59a613c4a50e26499020d49b54f84e22180c3c7d9594994b6c46b59a5_completed.md`.
