# Plan Queue MiMo spend: live checks

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation_plan.md`. Per-check evidence
> stays in this file. Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [active implementation plan](2026-10-28-plan-queue-mimo-spend_plan_superseded.md).

Status: pending. These checks are not verified.

Prerequisites: all implementation gates and independent review pass; rebuild main and renderer,
then James restarts Harness when live sessions permit. Use a scratch repository for queue runs.
The code tests cover scheduling, persistence, prompts and fallback; these checks need provider
conversations, an installed/restarted app or a week of observations.

1. **Compaction:** start a new MiMo queue session after the rebuild. Run
   `npm run audit:queue-mimo-spend -- --since YYYY-MM-DD --json` with the rebuild date.
   Query only sessions created after the rebuild, then their assistant messages whose agent is
   `compaction`. Expect the first compaction around 115–125k context with the default output cap.
   Record context before compaction and OpenCode version. Needs a real long provider conversation.
2. **Pause/Resume:** pause a MiMo worker mid-document, then resume on the same provider, model and
   account. Expect the same provider session ID and the short continue prompt, with branch work
   retained. Change routing and repeat: expect a fresh session and full resume prompt. Needs the
   restarted app and live provider session loading.
3. **Capacity:** start more scratch queue documents than free worktrees (set the `maxConcurrentWorktrees`
   setting low in the isolated profile, for example 2; the default is 20, `settings-defaults.ts:146`).
   Expect extras to remain queued with “Waiting for a free work folder (N in use)”, then start when a
   worktree is released; none parks for capacity. Needs real shared app worktree occupancy and a
   machine with a second installed provider besides Claude (the run is refused otherwise).
4. **Spend after one week:** run `npm run audit:queue-mimo-spend -- --since YYYY-MM-DD`
   using the rebuild date. Compare requests and credits per landed document with the baseline in
   the implementation plan. Record dates, landed documents, requests and credits, and explain
   differences in workload. Needs a week of post-rebuild work.
5. **Verifier reasons after one week:** query the queue DB read-only:
   `select detail,count(*) from plan_queue_items where park_reason='verifier-unreliable'
   and updated_at >= <rebuild_epoch_ms> group by detail;`
   Compare no-verdict / verifier-failed counts with the historical 29 / 10 and separately record
   usage-limit and asked-a-question reasons. The `park_reason` and `updated_at` columns are present in the queue schema. Needs post-rebuild observations.
6. **James's worker order:** once Steps 2–6 are installed, James sets Plan Queue worker choice →
   Only these, in this order → MiMo first, then Claude and Codex in his preferred order → save.
   For an existing run use Change. Record the final order after James confirms it. Agents must
   not change the operator-only setting. Review landed-work quality after one week.

## Evidence — 2026-10-30 (partial; no check closed)

Installed app built 2026-10-30 12:13 (bundle contains `MIMO_COMPACTION_INPUT_LIMIT`,
`WorktreeCapacityError`, `continuableWorkerSession`); Harness last quit 12:17 and has run the new build
since. Queue DB has migration 30 (`worker_session_json`; 34 items carry a record). Read-only checks at 17:35:

- **1 and 4 (MiMo compaction, spend): not testable yet.** `~/.local/share/opencode/opencode.db` has no
  session newer than 2026-10-27 14:19, and no queue item has had an OpenCode/MiMo worker since 27 Oct. All
  live runs are routed Codex-only (`gpt-6.1-sol`). `npm run audit:queue-mimo-spend -- --since 2026-10-29`
  returns 0 requests. Needs check 6 (MiMo in the worker order) first.
- **2 (Pause/Resume), Codex only:** after 7 Pauses and 8 Resumes, 14 queue workers were created with
  `resume: true`, their recorded session id and a ~740-780 character continue prompt (fresh workers get
  ~4,170). Zero "could not reopen … starting fresh" and zero "no rollout found" lines. MiMo/OpenCode
  reopening and the routing-change case remain unverified.
- **3 (capacity):** zero `worktree-error` parks since the restart (78 before it). No "Waiting for a free
  worktree" note was observed, so it is not shown that the cap of five was reached; still open.
- **Blocker (James, 2026-10-30):** both MiMo accounts are at 100% of their allowance, so checks 1, 2 (MiMo
  part), 4 and 6 wait for the allowance to reset. The reset date is in the account's plan period
  (`currentPeriodEnd`, read by `mimo-token-plan-probe.ts`).

## Evidence run — 2026-11-12 (partial; no check closed)

Worker `2a56e2` on an isolated dev app (profile under `/tmp`, debug port 9696, built from the worktree at `1e25ac28b`,
focus emulation on). Installed app: `/Applications/Harness.app` built 2026-11-11 08:39Z; its bundle contains
`capacity-wait`, `WorktreeCapacityError`, "Waiting for a free work folder", `continuableWorkerSession` and
`MIMO_COMPACTION_INPUT_LIMIT`. Sources: `~/.local/share/opencode/opencode.db`, the queue DB
(`loop-mode.db`, read-only), `app.log*`. OpenCode on PATH: 1.19.5.

- **Blocker found first:** MiMo allowance is still unavailable. A MiMo prompt from the isolated dev app on
  `xiaomi-token-plan-ams` returned `quota exhausted` (HTTP 429, 06:38Z); both queue MiMo accounts were at 100% on 30 Oct. The
  queue's own routing currently reports `codex (gpt-6.1-sol) has no usage left` for a dozen queued items, and Codex
  as the checker also ended its turn without answering in the dev run below.
- **1 Compaction: partly observed, and it found a defect.** One real post-rebuild MiMo queue session exists
  (`ses_e3814059cffeR84yQacjY7jTxf`, communitytech item, provider `aio-mimo-comtechspare-f7a6`, model `mimo-v2.6-pro`,
  variant `low`, 2026-11-11). First compaction at 00:07:16Z after a call at **120,567** tokens; second at 00:13:39Z
  after **120,153**; both inside the expected 115 to 125k with the 140k input limit. Then Harness reopened the same
  session three times (`resume: true`, 00:19:44Z, 00:30:14Z, 03:14:46Z) and **no further compaction happened**: 441 later
  calls were over 140k, ending at **722,645** tokens (501 calls, 2.89B credits). Filed as **LT-1018** (not reproduced:
  no MiMo allowance to drive a reopen). The "first compaction near 115 to 125k" part passes on this evidence; the check
  as a whole stays open until compaction is shown to survive a reopen. A second long post-rebuild session
  (`ses_e38ae5fcc…`, compacted at 139,947) used `opencode/*`, not MiMo, so it is not evidence for this limit.
  Spend audit since 2026-10-30: 1 document, 501 requests, 2,885,815,120 credits (parked, not landed).
- **2 Pause/Resume: MiMo half observed, routing-change half not.** For the same MiMo item Harness logged three
  `Creating instance … resume: true` lines carrying the same provider session id (`ses_e3814059…`) and the same model
  override; the fresh start carried a 6,864-character prompt and the reopens 3,472 and 4,285 characters. That is
  consistent with a continue prompt, but the length also includes the findings block, so it does not prove the short
  text by itself (the Codex continue prompts measured on 30 Oct were 740 to 780). Not verified: branch work retained,
  and the changed-routing case (fresh session, full resume prompt). The reopen is also where LT-1018 appears.
- **3 Capacity: not exercised live; one useful finding.** No `capacity-wait` event has ever been recorded
  (`plan_queue_item_events`), and the newest queue rows at 06:45Z were verifying or waiting for Codex usage, with no capacity pressure. Between
  2026-11-05 18:39Z and 2026-11-07 17:31Z, 69 items parked as `worktree-error` with "Maximum concurrent worktrees (5)
  reached", before the installed build contained the deferral (commit `4286bca96`, 2026-11-04); none since the 11-11
  build, but there has been no pressure to test it. The live wording is **"Waiting for a free work folder (N in use)"**
  (`plan-queue-error-class.ts`), not "Waiting for a free worktree" as step 3 above says; use the live wording when
  judging the check. A dev-app run was tried: a scratch repository with 8 plan documents, 8 worker slots, workers on
  Claude haiku. It never got past triage: the Codex checker ended without answering and held the run; re-routing the
  checker to OpenCode's free MiMo model was accepted, but its triage turn had not finished after 15 minutes, so no
  worktree was prepared. Run cancelled and cleaned up. Blocked by checker availability, not by the capacity code.
- **4 Spend after one week: not possible yet.** The audit since 2026-10-30 holds one MiMo document (above); the
  baseline's 7.64B credits per landed document has no comparable figure because nothing MiMo has landed.
- **5 Verifier reasons: queried, not comparable yet.** Since the 2026-10-30 12:17Z restart (`updated_at >= 1793362620000`),
  `park_reason='verifier-unreliable'`: no verdict 45; failed 17 (terminated 6, error 5, workspace routing discovery 4,
  removed 2); no usage-limit and no asked-a-question rows. Against the historical 29 / 10 this is a longer window with a
  different mix, and the installed build only dates from 2026-11-11 08:39Z: since then there are **zero**
  `verifier-unreliable` parks, 6 landed items and 40 items touched (33 on Claude Sonnet, 4 on Opus, 3 unrecorded), none on MiMo. A fair comparison needs a week on the current build.
- **6 James's worker order: untouched.** Operator-only setting; MiMo is not in any worker order, which is why 1, 2 and 4
  have so little MiMo data. No agent changed it.

Cleanup: dev app and its static server stopped (ports 9696 and 4567 free), the scratch queue run cancelled and its
instances terminated, `/tmp` profile and scratch repository deleted, `dist/renderer-dev` removed. The only tracked
change is the LT-1018 entry in `docs/plans/livetest-remediation-register.md`. The build also rewrote one generated Codex
version line, which I reverted.

## Evidence run — 2026-11-14 (partial; no check closed)

Worker `2a56e2` (resumed). Read-only sources: `~/.local/share/opencode/opencode.db` (OpenCode 1.19.5), the queue DB
(`~/Library/Application Support/harness/loop-mode/loop-mode.db`), `app.log*`, `npm run audit:queue-mimo-spend -- --since 2026-11-11`.
The installed app was rebuilt again on 2026-11-13 17:25Z (the last build to carry the 11-11 build's compaction code; no commit since 29 Oct touches
`MIMO_COMPACTION_INPUT_LIMIT` or `applyOpenCodeGenerationBudget`). MiMo allowance is back: 14 MiMo sessions ran 12–13 Nov.
Correction to step 3 above: the live cap is the `maxConcurrentWorktrees` setting, default **20** (`settings-defaults.ts:146`) and 20 in James's
`settings.json`, not five; the "five" was the old setting when 69 items parked on 5–7 Nov.

- **1 Compaction: first-compaction part PASSES on 13 sessions; queue-session part still open.** Per MiMo session since the 11-11 08:39Z build
  (assistant message just before the first `agent='compaction'` message): 120,072; 120,898; 123,616; 130,999; 129,360; 122,489; 123,210; 122,898;
  123,308; 124,701; 123,175; 127,809; 122,182 tokens. Later compactions in the same sessions fall at 120–137k, and no call in any session stayed
  over the 140k input limit: only two calls exceeded it (140,773 and 149,902, each a single jump from about 108–118k) and the next message in each was a compaction. OpenCode version 1.19.5 throughout. These
  sessions are not queue workers (their folder is the main checkout or `work-finding`, not a `.worktrees/queue/` folder); the only queue MiMo worker seen
  so far is the 11-11 session already recorded (120,567 / 120,153). Same spawn code path for both, but the check asks for a queue session, so it stays open.
- **LT-1120 (was filed here as LT-1018; renumbered because that number was taken): a reopened session compacted normally.**
  `ses_e2f8ca15…` was reopened (`resume: true`) at 2026-11-13 18:25:34Z and then compacted at 120,279 tokens (18:52:11Z) and 123,751 (18:59:46Z). So
  compaction can survive a reopen; the 11-11 failure is seen once and its trigger is unknown. Register entry updated; still open. Note: the
  three 11-13 reopens in the retained log were history restores after the 17:25 install, not queue Resumes.
- **2 Pause/Resume: nothing new.** No MiMo queue worker has been paused or resumed since 11-11 (no MiMo queue worker exists after it). Of the 65 items landed
  since 11-11 08:39Z, all 65 used Claude workers. The routing-change case and "branch work retained" remain unverified.
- **3 Capacity: not run live; blocked by what the test Mac has.** Since the 11-11 build there is still no `capacity-wait` event and no "Maximum concurrent worktrees"
  park. Seven items parked as `worktree-error`, but all seven are another fault: "The saved queue checkout is invalid or belongs to another branch" (5) or
  "… is not this item's checkout" (2), on 11-13 10:17Z and 19:03–19:04Z. Not capacity. A live attempt: dev app started on the test Mac
  (`dev-app.js start --port 9696`), `maxConcurrentWorktrees` set to 2 in its isolated profile, scratch repo with four plan documents, run config
  `workerSlots 4`, no gates. `planQueueStart` was refused: "no installed provider other than claude is available for verification (installed: claude)"
  (`plan-queue-verifier-select.ts:149`). The copy on the test Mac has only Claude (no Codex, OpenCode or Gemini; `command -v` returned nothing for seven CLIs), and the
  same-provider route needs a different-family model, which Claude alone cannot give. So no queue run, and so no capacity test, can start on the test Mac. Running it
  on this Mac was not done: no one has approved that for this task. Supporting code evidence only: `plan-queue-coordinator-routing.spec.ts`,
  `worktree-manager.spec.ts`, `plan-queue-failure-class.spec.ts`, `plan-queue-safety.spec.ts`: 4 files, 84 tests passed (`npm run test:quiet`, exit 0). Live wording to judge
  by: "Waiting for a free work folder (N in use)".
- **4 Spend after one week: not possible.** Only 3 days of current-build data. Audit since 2026-11-11: 1 queue document (the 11-11 session, parked,
  501 requests, 2.8858B credits, 0 landed). MiMo use since is 1,179 / 899 / 318 requests on 12 / 13 / 14 Nov with queue share 0% on 13 and 14 Nov (12 Nov credits "unknown":
  model `mimo-v2.6-flash-free` is not in the rate table, a gap in the audit rather than a spend finding). No MiMo document has landed, so no per-landed-document figure
  exists to set against the baseline.
- **5 Verifier reasons: queried; too short a window.** Since 2026-11-11 08:39Z (`updated_at >= 1794386340000`): `park_reason='verifier-unreliable'` = 5, all "the verifier failed" (Codex
  turn stalled 900s: 2; Codex silent 900s with network errors: 1; instance exited code 1: 1; workspace routing discovery failed: 1); no-verdict **0**; no usage-limit and no asked-a-question
  rows. Historical 29 no-verdict / 10 failed. Since the 11-13 17:25Z rebuild the counts are identical (all five fell after it). Three days, 65 landed. Other park reasons in the same window:
  needs-james 47, round-limit 18, needs-setup 14, worktree-error 7, no-diverse-verifier 4, missing-document 1. Needs the full week to compare.
- **6 James's worker order: untouched.** MiMo is still not in a worker order for queue runs (65 of 65 landed items on Claude), which is why 1 and 2 have so little queue data. No agent changed it.

Remaining, and why: 1 (needs a MiMo queue worker), 2 (same), 4 and 5 (need the full week, about 18 Nov for 5 and later for 4 once a MiMo document lands), 6 (James's own setting),
3 (needs a queue run with a second provider installed: either approve running it on this Mac, or install OpenCode on the test Mac, then re-run with `maxConcurrentWorktrees` low).

Cleanup: dev app on the test Mac stopped (port 9696 free), its scratch repository and parent session removed, local helper files deleted. The test Mac's `/tmp/aio-lt-queue-462a56e2` data folder
could not be removed after the stop (`dev-app.js shell` needs a running copy); it is under `/tmp` there and is cleared on that Mac's restart. Tracked change: register entry renumbered LT-1018 → LT-1120 and updated.

## Verifier round 1 follow-up — 2026-11-14

Fixed in the documents: step 3 now names the live cap (`maxConcurrentWorktrees`, default 20), the live wording
("Waiting for a free work folder (N in use)") and the second-provider requirement; the LT-1120 index row in the
remediation register now links to its own detail section. Still open and not agent work: check 6 (James must set the
worker order, MiMo first, and confirm it), and check 3 (needs a machine with a second provider installed besides
Claude, or approval to run it on this Mac). Checks 1, 2, 4 and 5 stay open for the reasons recorded above.

## Evidence run — 2026-11-16 (partial; no check closed)

Worker `2a56e2` (resumed after waiting for provider usage). Read-only: saved settings, queue DB, `npm run audit:queue-mimo-spend`, SSH to the test Mac. No dev app was started: both open blockers were re-checked first and neither had moved.

- **6 James's worker order: unchanged.** Saved `planQueueRouting` in `settings.json` at 16:16Z: `workers` = one entry, `claude` / `sonnet`; `verifiers` empty; step-up `claude-opus-5-5`. No MiMo entry and no "Only these, in this order" list. Operator-only; no agent changed it. It stays James's step.
- **3 Capacity: still blocked by the test Mac's providers.** `ssh ct-test-mac` with a widened PATH, `command -v` for claude, codex, opencode, gemini, copilot, cursor-agent, grok: only `claude` (`/Users/suas/.local/bin/claude`) exists. `plan-queue-verifier-select.ts:149` refuses a run with no second installed provider, so a queue run (and the low `maxConcurrentWorktrees` test) cannot start there. This Mac has OpenCode 1.19.5, but running the dev app here needs James's approval for this task, and none was given. Installing OpenCode on the test Mac is a setup change on a shared machine; reported as a capability gap (`setup`) rather than done. Park reasons since 2026-11-11 08:39Z in the queue DB: no capacity park; `worktree-error` 5 (the invalid-checkout fault from 14 Nov, not capacity).
- **1, 2: no new MiMo queue worker.** The worker order above still sends every queue worker to Claude, so there is no new MiMo queue session to measure. First-compaction evidence from the 14 Nov run stands (13 sessions, 120–131k).
- **4 Spend: audit refreshed, still not comparable.** Since 2026-11-11: 1 queue document (parked, 501 requests, 2.8858B credits), 0 landed; MiMo requests per day 501 / 1,179 / 899 / 676 / 176 (11, 12, 13, 14, 16 Nov), queue share 0% since 11 Nov; 12 Nov credits unknown (model not in the rate table). OpenCode 1.19.5 throughout.
- **5 Verifier reasons: queried again.** `updated_at >= 1794386340000`: `verifier-unreliable` = 5, all "the verifier failed" (Codex turn stalled 900s: 2; Codex silent 900s with network errors: 1; instance exited code 1: 1; workspace routing discovery failed: 1); no-verdict 0; no usage-limit or asked-a-question rows. Same five as 14 Nov, so no new data. Other park reasons in the window: needs-james 49, needs-setup 20, round-limit 10, worktree-error 5, no-diverse-verifier 4, land-blocked 1, missing-document 1. The one-week window is not complete until about 18 Nov.

Remaining, and why: 6 needs James to set and confirm the worker order (then 1, 2 and 4 get MiMo queue data); 3 needs a computer with a second provider installed (OpenCode on the test Mac, or approval to run on this Mac); 4 and 5 need the full week on the current build. Nothing to clean up: no dev app, scratch repository or runtime was created this run.

## Evidence run — 2026-11-18 (partial; no check closed)

Worker `2a56e2` (resumed after the capability-repair plan was set aside). Read-only sources: saved `settings.json`, the queue DB
(`loop-mode.db`, `?mode=ro`), `npm run audit:queue-mimo-spend -- --since 2026-11-11`, SSH to the test Mac. Query time 16:05Z.
The one-week window on the current build (installed 2026-11-11 08:39Z, `updated_at >= 1794386340000`) is now complete.

- **Register renumbering (not a new defect).** Merging main into the worktree (needed because the dev-app launcher refuses a checkout without
  `live-test-copy.js`) conflicted: main now uses LT-1120 for two other defects. The MiMo "compaction stopped after a reopen" entry is now
  **LT-1187** (index row and detail section; content unchanged, reserved with `next-lt-id.mjs --reserve`). Earlier text in this document that says
  LT-1120 / LT-1018 for that defect means LT-1187.
- **6 James's worker order: still unchanged.** Saved `planQueueRouting`: `workers` = one entry (`claude` / `sonnet`), `verifiers` empty, step-up
  `claude-opus-5-5`; no MiMo entry. Operator-only; no agent changed it. Landed since the build, by worker: Claude sonnet 153, Claude opus-5-5 5, Claude `opus` 4, Claude haiku 1;
  zero MiMo, zero Codex. The only MiMo queue worker touched since the build is the 11-11 item (parked, `needs-james`, last updated 11-13). Check 6 stays James's step.
- **1 Compaction: unchanged.** No MiMo queue session after 11-11 (audit: queue share 0% from 13 Nov; no MiMo sessions on 17 or 18 Nov). The first-compaction evidence from 14 Nov
  (13 non-queue sessions at 120–131k, queue session 120,567 / 120,153) stands. Open for a queue session under the current build and for LT-1187.
- **2 Pause/Resume: unchanged.** No MiMo queue worker has been paused or resumed since 11-11; the routing-change case and "branch work retained" stay unverified.
- **4 Spend: audit refreshed, still not comparable.** Since 2026-11-11: 1 queue document (parked, 501 requests, 2.8858B credits), **0 landed**, so credits per landed document are unknown.
  MiMo requests per day (all callers): 501 / 1,179 / 899 / 676 / 176 (11, 12, 13, 14, 16 Nov), none on 17 or 18 Nov. 12 Nov credits unknown (model `mimo-v2.6-flash-free` is not in the rate table).
  The week has passed but contains no landed MiMo document, so there is nothing to set against the 7.64B baseline. OpenCode 1.19.5 throughout.
- **5 Verifier reasons after one week: measured.** `park_reason='verifier-unreliable'` since the build = **5**, all "the verifier failed" (Codex turn stalled 900 s: 2; Codex silent 900 s with network errors: 1;
  instance exited code 1: 1; workspace routing discovery failed: 1); **no-verdict 0**; no usage-limit and no asked-a-question rows. Historical: 29 no-verdict, 10 failed. Same five as 14 and 16 Nov, so none
  fell on 17 or 18 Nov. Other park reasons in the window: needs-james 44, needs-setup 24, round-limit 9, worktree-error 5, no-diverse-verifier 4, missing-document 1, land-blocked 1; 222 items with no park reason.
  Workload over the week: 163 items landed (all on Claude workers), 268 Claude-worker items touched, so the no-verdict drop from 29 to 0 and failed 10 to 5 compare a longer older window with a one-week one; the direction is as intended
  (no-verdict gone), but the figures are not a controlled comparison. The check asked for the comparison and the reasons; both are recorded. It can be treated as met on this evidence, pending James's reading of "different workload".
- **3 Capacity: run live on the test Mac; behaviour passes, the expected wording does not appear (LT-1188).**
  Setup: `dev-app.js start --port 9696 --remote-only --mac` waited about 17 minutes for a slot (test Mac load 16 to 24 on 10 processors, another live test waiting for the same slot) and
  started at 16:20Z on the worktree merged with main (receipt tree `c0b16f48…`, `computer: ct-test-mac`). The earlier "only Claude is installed" finding (14 and 16 Nov) was wrong for the copy: its
  own startup capabilities list `claude`, `codex`, `cursor` and `opencode` as available (found through the login shell), so the start preflight passed and the run was not refused.
  This Mac was not used. Steps, through the copy's own interface over CDP with focus emulation on: `setSetting('maxConcurrentWorktrees', 2)` (was 20); one ordinary Claude session as parent;
  three `planQueueLiveTestFixtureStart` runs (one document each, Claude `claude-haiku-5-5` worker, Codex checker, `long` workload; the queue's folder limit is shared across runs, `plan-queue-pump.ts:60`).
  Observed (`planQueueGet`, polled 20 s apart): 16:22:11Z runs 1 and 2 `working` with a folder; run 3 `queued`, no folder, `detail` empty, no park reason, for the 98 s until I freed one;
  16:23:49Z run 1 cancelled and its job discarded; run 3 then went `working` with its own folder without any action (first round activity logged 16:24:32Z). No `worktree-error` park and no
  `capacity-wait` event. So "extras stay queued, none parks, they start when a folder frees" **holds**. The expected text "Waiting for a free work folder (N in use)" was **not** shown: the queued job had no note.
  Cause read from source: the pump holds the job at `plan-queue-pump.ts:154` and writes nothing; that wording is written only by the capacity-error path (`plan-queue-error-class.ts:42`), which queue folders no longer
  reach (`countsTowardLimit: false`, `plan-queue-worktree.ts:164`), and by the held-job `no-free-folder` stage. Filed as **LT-1188** (P3, wording/visibility only). Not checked in the screens: I read the
  item's data, not its row. The typed-error-to-queued-note path stays covered by unit tests (`plan-queue-coordinator-routing`, `worktree-manager`, `plan-queue-failure-class`, `plan-queue-safety` specs, 84 tests passed on 14 Nov; not re-run, no code changed).
  The check stays open on the missing wording; the behaviour half is verified.

Remaining, and why: 6 needs James to set and confirm the worker order (then 1, 2 and 4 get MiMo queue data; so far zero MiMo documents landed); 3 needs LT-1188 fixed or the check reworded to what the queue now does;
1 and 2 need a MiMo queue worker (and LT-1187); 4 needs a landed MiMo document; 5 is measured (0 no-verdict, 5 failed against 29 / 10) and is for James to accept.

Cleanup: both fixtures removed (list empty), parent session terminated, setting restored to 20, dev app stopped (port 9696 closed), `/tmp/aio-lt-queue-462a56e2` removed on the test Mac, local helper files deleted.
Tracked changes in the worktree: main merged in without committing (a conflict in the remediation register was resolved by keeping main's two LT-1120 entries and renumbering the MiMo one to LT-1187), plus the new LT-1188 row and section.

## Evidence run — 2026-11-19 (partial; no check closed)

Worker `2a56e2` (resumed after the capability-repair plan was set aside). Read-only: saved `settings.json`, the queue DB (`loop-mode.db`, `?mode=ro`),
`npm run audit:queue-mimo-spend -- --since 2026-11-11`, source reads in the worktree. Query time 20:07Z. No dev app was started: the 18 Nov run already
drove check 3 live, nothing else needs one, and no code changed.

- **6 James's worker order: still unchanged.** Saved `planQueueRouting`: `workers` = one entry (`claude` / `sonnet`), `verifiers` empty, step-up `claude-opus-5-5`; no MiMo entry.
  Operator-only; no agent changed it. This is the one step that unblocks 1, 2 and 4. Stays James's.
- **1 Compaction, 2 Pause/Resume: unchanged.** Items touched since the build whose saved worker is OpenCode/MiMo: one, the 11-11 item (parked `needs-james`, last updated 11-13). The other
  matches for "mimo" in the queue DB were this job's own plan name in prompt text, not MiMo workers (checked: their workers are Claude or Codex). No new MiMo queue session, so no new compaction or
  reopen data and no routing-change test is possible. LT-1187 stays open.
- **3 Capacity: behaviour verified twice, expected wording still missing (LT-1188).** Source re-read: "Waiting for a free work folder (N in use)" is written only at `plan-queue-error-class.ts:42`
  (a worktree-creation failure) and by the held-job stage `no-free-folder` (`plan-queue-item-stage.ts:23`); a job held against the folder limit in the pump records a `slot-wait` event and no note
  (2,149 `slot-wait` events in the queue history since the build; no `capacity-wait`, no capacity park). A second, independent live run on 19 Nov (capability-repair plan `capability-d7663a38…`, test Mac,
  `maxConcurrentWorktrees` 2, four scratch plans: two worked, two stayed `queued` for 119 s and 124 s with `slot-wait`, started as folders freed, none parked, all four landed) agrees with the 18 Nov run.
  I read that result from its livetest document; I did not re-run it. Behaviour passes; the check as worded stays open until LT-1188 is fixed or the check is reworded to what the queue now shows.
- **4 Spend: audit refreshed, still not comparable.** Since 2026-11-11: 1 queue document (parked, 501 requests, 2.8858B credits), 0 landed MiMo documents, so credits per landed document is unknown.
  MiMo requests per day (all callers): 501 / 1,179 / 899 / 676 / 176 (11, 12, 13, 14, 16 Nov); none after 16 Nov. 12 Nov credits unknown (model `mimo-v2.6-flash-free` not in the rate table). OpenCode 1.19.5.
  Nothing has landed on MiMo, so there is nothing to set against the 7.64B baseline.
- **5 Verifier reasons: unchanged, measured.** `updated_at >= 1794386340000`: `verifier-unreliable` = 5, all "the verifier failed" (Codex turn stalled 900 s: 2; Codex silent 900 s with network errors: 1;
  instance exited code 1: 1; workspace routing discovery failed: 1); no-verdict 0; no usage-limit or asked-a-question rows. Historical 29 / 10. Other park reasons: needs-james 44, needs-setup 19,
  round-limit 9, worktree-error 5, no-diverse-verifier 4, missing-document 1, land-blocked 1; 230 items with no park reason, 182 landed since the build (all Claude or Codex workers). Ready for James to accept
  on the 18 Nov reading (direction as intended, not a controlled comparison).

Remaining, and why: 6 needs James to set and confirm the worker order (then 1, 2 and 4 get MiMo queue data); 3 needs LT-1188 fixed or the check reworded (behaviour is verified);
1 and 2 need a MiMo queue worker (and LT-1187); 4 needs a landed MiMo document; 5 is measured and is for James to accept.

Cleanup: nothing was created this run (no dev app, scratch repository, profile or runtime). Tracked changes in the worktree: none.

## Evidence run — 2026-11-21 (partial; check 3 now passes; no other check closed)

Worker `2a56e2` (resumed after the capability repair `capability-d7663a38…` landed and changed the reviewed runtime snapshot). Query time 11:34Z.
The worktree had none of the repair, so I merged main into it first (31 commits; the only conflict was two sections appended to the end of the remediation register, both kept)
and ran everything below against that merged tree (`d37eec07…`, `computer: ct-test-mac`).

- **3 Capacity: PASSES, wording included (LT-1188 verified fixed).** `dev-app.js start --port 9696 --remote-only --mac` started at once (no wait for a slot). Through the copy's own interface over CDP with focus
  emulation on: `maxConcurrentWorktrees` 2 (was 20); one ordinary Claude parent session; three `planQueueLiveTestFixtureStart` runs (one document each, Claude `claude-haiku-5-5` worker, Codex checker, `long` workload).
  Read with `planQueueGet`, 20 s apart from 11:36:34Z: runs 1 and 2 `working` then `verifying`, each with a work folder; run 3 `queued`, no folder, no park reason, `detail` = **"Waiting for a free work folder (2 in use)"**
  on all six reads (about 2 minutes). At 11:38:39Z I removed run 1's fixture (frees a folder); run 3 went `working` with its own folder, `detail` null (note cleared), on the next read, and stayed so. Nothing parked for capacity.
  Expected result met in full, including the exact text that was missing on 18 and 19 Nov. I read the items' data, not the screen row; the extra's note is the same field the row shows.
  Not checked: a run cancelled by hand rather than landing (the 19 and 20 Nov repair runs covered landing, four of four landed). Cleanup: fixtures removed (list empty), parent session terminated, setting restored to 20,
  dev app stopped (port 9696 closed), `/tmp/aio-lt-queue-462a56e2` removed on the test Mac, helper files deleted.
- **6 James's worker order: still unchanged.** Saved `planQueueRouting`: `workers` = one entry (`claude` / `sonnet`), `verifiers` empty, step-up `claude-opus-5-5`; no MiMo entry. Operator-only; no agent changed it.
  Still the one step that unblocks 1, 2 and 4.
- **1 Compaction, 2 Pause/Resume: unchanged.** Items touched since the 11-11 build by worker provider: Claude 277 (188 landed), Codex 11, 33 unrecorded, OpenCode 1 (the 11-11 item, parked `needs-james`, last updated 13 Nov).
  No new MiMo queue session, so no queue compaction data, no reopen data and no routing-change test. LT-1187 stays open.
- **4 Spend: refreshed, still not comparable.** Since 2026-11-11: 1 queue document (parked, 501 requests, 2.8858B credits), 0 landed MiMo documents, credits per landed document unknown. MiMo requests per day (all callers):
  501 / 1,179 / 899 / 676 / 176 (11, 12, 13, 14, 16 Nov); none after 16 Nov. 12 Nov credits unknown (`mimo-v2.6-flash-free` not in the rate table). OpenCode 1.19.5.
- **5 Verifier reasons: unchanged, measured.** `updated_at >= 1794386340000`: `verifier-unreliable` = 5, all "the verifier failed" (Codex stalled 900 s: 2; Codex silent 900 s with network errors: 1; instance exited code 1: 1;
  workspace routing discovery failed: 1); no-verdict 0; no usage-limit or asked-a-question rows. Historical 29 / 10. 188 landed since the build. Other park reasons: needs-james 43, needs-setup 24, round-limit 10,
  worktree-error 5, no-diverse-verifier 4, missing-document 1, land-blocked 1. Measured; for James to accept on the 18 Nov reading (direction as intended, not a controlled comparison).

Remaining, and why: 6 needs James to set and confirm the worker order (then 1, 2 and 4 get MiMo queue data); 1 and 2 need a MiMo queue worker (and LT-1187); 4 needs a landed MiMo document; 5 is measured and is for James to accept.
Check 3 is complete on this evidence.

Tracked changes in the worktree: main merged in (uncommitted; register conflict resolved by keeping both appended sections) and LT-1188 marked fixed and verified in the register.


> Plan Queue parked work: `queue/2026-10-28-plan-queue-mimo-spe-2a56e2` — 9 commit(s), reason: needs-james.
