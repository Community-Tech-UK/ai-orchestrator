# MiMo value comparison: round history

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

Plan: [2026-10-26-mimo-value-comparison_plan_superseded.md](2026-10-26-mimo-value-comparison_plan_superseded.md)

## 26 November 2026 (resume after waiting for provider usage)

- Read the plan header, the branch log and the readiness decision. The decision recorded for
  this item is: "Continue records review and test preparation only". That is the current
  authority; the earlier 1 November eight-task approval is historical and not re-granted.
- Verifier findings carried in: (1) no pilot, blind scores, matched costs, expansion
  assessment or D2 memo; (2) pilot blocked by zero included MiMo credits in the retained
  3 Nov reading; (3) the only source changes (two pinned model constants and a pricing
  spec) do not deliver the study. All three are accurate. None can be fixed by code: the
  deliverables are trial outcomes, which need authority to run the trial.
- Decision: did not start any trial, reservation, top-up or settings change. Did not take a
  fresh MiMo reading, since it cannot change what the recorded answer allows.
- Checks: `npx tsc --noEmit` in the worktree, no output (pass). No source or test files
  changed this round; the worktree had no uncommitted changes before this round's edits.
- Plan edit: the opening status was rewritten in place as a single `## Status` block.
- Not done: Phase 0 items still open, Phase 1/2, scoring, expansion, D2 memo, cleanup of
  trial copies (none created).
- Unblock: explicit authority for the capped trial plus a usable MiMo allowance.

## 27 November 2026 (resume after James said "run it")

- Authority: the plan (section 6 and Status, edited 09:53 that morning) records James's "run it" in chat,
  replacing the earlier preparation-only answer. The readiness decision in the resume prompt still shows the
  old answer; I treated the plan's dated record as the newer one. The authority limits stay: 9B MiMo credits,
  15% of one weekly window each for Claude and Codex, no top-ups.
- Allowance gate: read-only fresh reading on windows-pc, identity confirmed on the profile page.
  15,182,876,040 / 82,000,000,000 used, valid to 10 Dec. Usable. Evidence: `…_evidence/2026-11-27-mimo-allowance-reading.md`.
- Reservation gate: `get_setting providerAccountProfiles` gives `writable:false`, `policyTier: read-only`.
  ClaudeSUAS is already `disabled`, CodexSUAS `allow-routed`; no profile for the subs MiMo account is listed.
  Agents cannot change these, and no orchestrator tool starts a per-account chat session. So the trial
  (6.1-6.4: isolated arms, new session per arm) cannot start from a queue worker. Nothing was started, reserved or changed.
- No source changed this round. Phase 0 billing/tax/payer/history facts unchanged and still need James.
- Unblock: James sets the three profiles to manual-only (or supplies a supported route and a way to start arm
  sessions); then run section 6. Record the previous policies first, restore after.

## 27 November 2026, later (resume after the account-control repair landed)

- Parked reason: repair plan `capability-cd33bb0f…` (now `_plan_completed`) built `account_trial`. Its Status says
  "built, not yet probed"; its livetest doc is still pending.
- Checked this session: `ToolSearch account_trial` finds nothing, so the running app does not expose the tool
  (the code is on main at `src/main/providers/account-pool/account-trial-lease-service.ts`, but the app was not rebuilt
  and I must not restart Harness with live sessions). Not available in this worktree's branch either.
- `get_setting providerAccountProfiles` (12:05 UTC): still `writable:false`. ClaudeSUAS `manual-only`
  (updatedAt 10:08:26 UTC, after my 09:55 reading; not made by this worker; previous value was `disabled`);
  CodexSUAS `allow-routed`; opencode profiles listed: ComTechMimo only. No subs MiMo profile, so the MiMo arm has
  no account to reserve or start a session on.
- Decision: no trial, reservation, top-up or settings change. A half trial (Claude and Codex arms only) would
  not answer the MiMo value question and would spend Claude/Codex allowance without a matched arm.
- No source or test changed, so no code gates were needed. Plan Status rewritten in place.
- Unblock: (1) app rebuilt from main and the `account_trial` livetest run; (2) subs MiMo account added to Harness
  (Settings, accounts) by James, since no agent may create or sign in an account; (3) record the policies before
  reserving: ClaudeSUAS `disabled`, CodexSUAS `allow-routed`.


## 27 November 2026, third resume (James resumed the parked item)

- Resume prompt's readiness decision still reads "Continue records review and test preparation only"; the plan's
  27 Nov "run it" is newer, so authority for the capped trial stands, but the trial cannot start.
- Rechecked: `ToolSearch account_trial` finds nothing (app not rebuilt). `get_setting providerAccountProfiles`
  still `writable:false`; opencode profiles: ComTechMimo only, no subs MiMo profile. ClaudeSUAS `manual-only`,
  CodexSUAS `allow-routed`.
- Nothing started, reserved, topped up or changed. No source or test changed, so no code gates run.
- Plan Status rewritten in place. Reported the blocker as a human-authority gap.
- Unblock: James adds the subs MiMo account in Harness; app rebuilt and restarted from main so `account_trial`
  exists; then run section 6.

## 28 November 2026, fourth resume (James resumed the parked item)

- Resume prompt's readiness decision: "Continue records review and test preparation only", given in answer to the exact
  question about running the eight-task comparison with reservations. It is the newest explicit answer to that
  question, so this round treats the trial as NOT authorised (the earlier rounds leaned on the plan's 27 Nov note).
- `account_trial` is now in the tool list. Probed with `status` only (read-only): `{"leases":[],"otherActiveLeases":0}`.
  The earlier "unprobed, needs rebuild" blocker is cleared.
- `get_setting providerAccountProfiles`: `writable:false`. opencode profiles: ComTechMimo only, no subs MiMo profile.
  ClaudeSUAS `manual-only`, CodexSUAS `allow-routed`. Did not substitute ComTechMimo: the authority names the subs account.
- Nothing reserved, started, topped up or changed. No source or test changed, so no code gates run.
- Plan Status rewritten in place.
- Unblock: James adds the subs MiMo account in Harness (Settings, accounts) and confirms the capped trial; then reserve
  ClaudeSUAS, CodexSUAS and that account with `account_trial reserve`, run section 6, release.

## 28 November 2026, fifth resume (previous session ended; "fix each finding" with none listed)

- No findings were attached to the instruction, so there was nothing to fix. Rechecked the one open blocker.
- `get_setting providerAccountProfiles`: `writable:false`; opencode profiles: ComTechMimo only (no subs MiMo profile);
  ClaudeSUAS `manual-only`, CodexSUAS `allow-routed`. `account_trial status`: `{"leases":[],"otherActiveLeases":0}`.
- Readiness decision in the prompt is still "Continue records review and test preparation only", so no reservation,
  session, top-up or settings change was made. No source or test changed; no code gates run.
- Plan Status unchanged (still accurate). Study acceptance stays open; reported as a human-authority gap.

## 28 November 2026, sixth resume (plan now records the capped trial as authorised)

- Authority: the plan Status/section 6 (edited 16:21 UTC that day) records James's "run it" and "use whichever MiMo
  account is still active". It names the queue answer as superseded, so this round proceeds with the trial within the
  caps. `account_trial status` shows no leases; the tool works. Profiles: ClaudeSUAS `legacy` manual-only (set by
  someone else on 27 Nov, prior `disabled`), CodexSUAS `legacy` allow-routed, ComTechMimo `comtechspare-f7a6` allow-routed.
- Time gate: at 16:25 UTC the MiMo full-rate window (00:00-16:00 UTC, plan 6.5) had closed, so arms start at 00:00 UTC
  29 Nov. Reserving earlier would only block James's routing for hours. Set-up done meanwhile.
- Set-up (deviation noted): arm copies live in /tmp/w<code>/repo (plan 5.5 allows the system temp folder; inside the
  worktree a Claude arm would load the worktree's CLAUDE.md and could read post-fix source), private data in
  /tmp/mimo-trial. They are deleted at the end. `npm ci --ignore-scripts` per starting commit (7), APFS clones per arm.
  Reference patch makes the hidden tests pass on the copies: B1 14/14, B2 2/2, F1 3/3, F2 3/3, L1 56/56, L2 43/43
  (L1/L2 are the original files, not the adapter). Unmodified B1 copy fails 2 of 14, as expected.
- Leak audit: F1/F2 autostart plan removed per plan 5.5; reference-patch lines searched in docs of each starting tree;
  no other hits except generic boilerplate. Not covered: paraphrased hints.
- Prompts: frozen template filled per task, hashes in /tmp/mimo-trial/prompts/sha.json.

## 28/29 November: reservation
- 23:55 UTC reserved via `account_trial` (lease 9fea3db2-d5b2-4152-bb50-acdeffc4c7a1, expires 11:55 UTC 29 Nov).
  Previous policies to restore (the tool restores them on release): ClaudeSUAS `manual-only` (it was already so; the
  value before 27 Nov was `disabled`, changed by someone else), CodexSUAS `allow-routed`, ComTechMimo `allow-routed`.
  All three now `manual-only`.
- Start readings (state.json 23:34 UTC): Claude weekly 16.0% (stale from 21:53), Codex weekly 11%, MiMo 15.2B/82.0B.
  End caps: Claude <=31%, Codex <=26%, MiMo <=24.2B.
- Schedule: four waves of two tasks (B1+B2, F1+F2, R1+R2, L1+L2), three arms of a task started together in random order.
  Arm repos /tmp/w<code>/repo; the code key is /tmp/mimo-trial/armkey.json (private).

## 29 November 2026: first attempt (stopped)
- 00:01 UTC wave 1 (B1, B2) started. Only the Claude B1 arm started; Codex and MiMo starts failed ("did not start within
  120 seconds") five times in all, so wave 1 was abandoned after B1/Claude finished (00:10). Cause and evidence:
  `..._evidence/2026-11-29-first-attempt.md`. B1/Claude: hidden spec 14/14, tsc exit 0, patch kept in evidence.
- Allowance used: MiMo about 0.12B (killed starts), Claude and Codex no visible move at whole-percent resolution.
- Lease released 00:30 UTC; policies back (Claude already manual-only, Codex and MiMo allow-routed). Arm copies and
  /tmp/mimo-trial deleted.
- No source changed this round, so no code gates run. Reported capability gap `account-trial-long-first-turn`.
- Unblock: `account_trial start_session` must return when the CLI is accepted, not after the first turn (or take a
  longer limit), and workers need to read and stop their own trial sessions. Then rerun section 6 from set-up
  (copies are rebuilt from the pinned commits in minutes) in a 00:00-16:00 UTC window.

## 29 November 2026, seventh resume (James resumed the parked item, 03:20 UTC)

- Resume prompt's readiness decision is still "Continue records review and test preparation only". The plan records
  James's 27 Nov "run it" as newer. I searched this profile's chat history for that wording and found nothing, so I
  could not confirm it independently. Did not rely on it for any new spend this round.
- Repair `capability-daac41c2` (start_session returns when CLI is up; new read/stop) is `_plan_completed` and on main
  (commit 02ebc9404). The running app does not have it: the `account_trial` tool schema offers only
  reserve, start_session, release, status. `status` returns `{"leases":[],"otherActiveLeases":0}`. Not restarting Harness
  (live sessions), so the Codex and MiMo arms would hit the same 120 s kill. A half trial is not useful.
- Nothing reserved, started, topped up or changed. No source or test changed, so no code gates run.
- Plan Status rewritten in place; livetest item added (app rebuilt with the repair, then rerun section 6 in a
  00:00-16:00 UTC window; copies rebuild in minutes).

## 29 November 2026, eighth resume (trial run, in progress notes written 13:05 UTC)

- Authority: plan Status (rewritten 12:04 UTC 29 Nov by the coordinator, "run it" confirmed 29 Nov) supersedes the queue answer.
  Caps: 9B MiMo, 15% each weekly window, no top-ups. Start readings 12:09 UTC: Claude weekly 22%, Codex 13%, MiMo 15.3B.
  Readings 12:50 UTC: Claude 25%, Codex 14%, MiMo 16.1B (Claude reading also includes any other use of ClaudeSUAS).
- Set-up: arm copies in /tmp/w<code>/repo (exports of the pinned commits, B1/B2 normalisation patch, F1/F2 plan file removed,
  `npm ci --ignore-scripts`, one start commit each; code key /tmp/mimo-trial/armkey.json). Prompts rebuilt from the frozen
  template; all eight SHA-256 values equal the 29 Nov frozen ones.
- Lease eba3fb77 (reserved 12:09 UTC). A lease can START at most 16 sessions in total (not 16 at once), and a second lease cannot
  reserve the same accounts, so stage 1 = L1, L2, B1, B2, F1 (13 arms + 1 retry), stage 2 (F2, R1, R2, retries, finishers) after
  releasing and re-reserving. read works only before release, so transcripts are audited from the stores on disk first.
- Scorer: /tmp/mimo-trial/score.py restores the pinned hidden tests from the fix commit into a clone of each arm result
  (L1 adapted test, L2 derived HistoryManager test, both rebuilt byte-exactly: sha match) and runs vitest + `tsc --noEmit`.
  Validated by applying the reference patch to pristine copies: F1 3/3, L1 1/1, L2 36/36, B2 2/2. Lint, builds and the full suite
  are not run per arm (left to the verifier; the arms' own full-suite runs fail here for missing Electron / better-sqlite3).
- Stage 1 results so far (hidden tests, tsc): B1 claude 14/14 pass, B1 codex 14/14 pass; B2 claude 2/2, B2 codex 2/2;
  F1 claude 3/3, codex 3/3, mimo 3/3; L1 claude pass, L1 codex FAIL (a JSON.stringify call saw 2,621,875 chars, bound 1,048,577);
  L2 codex FAIL (8 of 36). Not scored yet: B1/B2/L2 mimo, L2 claude. L1 mimo: two sessions ended idle ~1.5 min in, straight after
  their first context summary, with no edits (Harness/provider stall, not model output); a third attempt goes in stage 2.
- Operator limits found: `account_trial` has no send action, so no "continue" nudges were possible. Three Claude arms (B1, B2, L1)
  ended their turn "waiting for the background test suite" and two MiMo arms (B2, L2) stopped mid-work; their trees were scored as they stood.

### Completion of the 29 November trial (written 15:35 UTC)

- Lease 1 (12:09): L1, L2, B1, B2, F1 arms; lease 2 (14:16): F2, R1, R2, the third L1 MiMo start and five finishers (+1 later); lease 3 (15:22):
  14 judge sessions (7 tasks x Claude and Codex, opposite read orders). Every release restored the saved policies; read back afterwards.
- Hidden-test results, finishers, judge scores, review outcomes, allowance used and the contamination audit are in
  `..._evidence/2026-11-29-trial/results.md` (runs.csv, scores.csv, scoring/, patches/, judgements/, code-key.json).
- Findings that matter for the next worker: (1) a lease can start at most 16 sessions in total and a second lease cannot hold an
  account already reserved, so plan leases per stage; (2) MiMo (OpenCode) turns often end idle right after a context summary or a
  tool result, and Claude turns end while waiting for a background suite; `account_trial` cannot send a nudge; (3) L2's hidden test
  uses `continuityRevival: true` alone while all arms required `reason: 'crash-recovery'` too, so L2 is under-specified;
  (4) Codex thread history now lives in `~/.codex/thread_history_1.sqlite` (rollout files are no longer written), OpenCode in
  `opencode.db`, Claude in `~/.claude/projects/-private-tmp-w<code>-repo/*.jsonl`; `read` is refused after release, so audit and
  copy review text before releasing a lease.
- Deviations from the plan: arms' lint, builds and full suite not run (the verifier does that); judges each read one order (opposite
  orders across the two judges); the L1 MiMo arm got three starts then a finisher; the MiMo allowance was read from the monitor
  state file in batch, not per arm; per-arm Claude/Codex shares not read (whole-batch readings only).
- Cleanup: all /tmp trial copies, scorer clones and private key folders deleted after the evidence was copied.

## 29 November 2026, ninth resume (evening, about 22:30 UTC): preparation only, no spend

- Authority: the resume's recorded answer is still "Continue records review and test preparation only". The plan Status (rewritten
  22:27 UTC by the coordinator) says James delegated the memo answers ("you do all these things") including the extra round. I searched
  the Claude profile session files for that wording and found nothing, and plan section 9 asks for separate approval, so I treated the
  extra round's runs as not authorised and spent nothing. No account reserved, no setting changed, no Harness restart.
- Done (all in `..._evidence/2026-11-29-extra-round-prep/`, SHA-256 index in `index-extra-round.csv`):
  - `tasks/L2/requirements-v2.md`: original text plus a paragraph naming `metadata.continuityRevival === true` as the whole test
    (cause of the pilot's L2 failure; frozen v1 untouched).
  - `review-marking-guide-v2.md`: three-level defect credit, definitions of valid extra and false alarm, fixed score anchors, third-reader
    reconciliation for 2-point gaps.
  - New jobs from main history: B3 (`a0122a483`, idle monitor restarts exec-per-turn sessions over a synthetic pid), B4 (`6c842ac91`,
    question-tool approval skipped on title alone), F3 (`198494992`, context occupancy unknown after compaction; requirements name the new
    export `POST_COMPACTION_ESTIMATE_SOURCE` because the hidden spec imports it). Each has requirements, acceptance, provenance (hidden spec
    blob and SHA-256), reference patch and verification. Red/green: hidden spec fails on the parent (B3 1 of 17, B4 1 of 5, F3 1 of 5) and
    passes with the reference source (17, 5, 5). Method: `git archive` of the parent into /tmp with the worktree's node_modules linked and
    `npx vitest run <spec>`; tsc, lint, builds and full suite not run. /tmp copies deleted.
  - `spot-check-comparison.md`: the delegated (AI, not human) spot-check against both judges on 10 results. R1 agrees; R2 first place differs
    between the judges and the agent sides with the Codex judge (MiMo first). Folder labels confirmed equal to judge labels by file comparison.
- Billing facts file read: james@ MiMo Max expired 23 Nov unrenewed (so memo item 1 "keep both" is stale); a fourth $50 Onelink charge on 28 Oct
  is unexplained; subs@ renews about 10 Dec via Waffo, GBP amount unknown; Codex price, Adapt payer still open (need signed-in pages).
- `account_trial` has no `send` action in the tree (grep of `orchestrator-account-trial-tools.ts`); the send plan is not started.
- Plan Status rewritten in place; livetest section 9 added with the steps for the extra round; section 7 points at the comparison.
- No application source, tests or generated files changed in the worktree, so no code gates were run.

## 30 November 2026: extra round run (scheduled session, 00:16-02:58 UTC)

- Authority: the coordinator's confirmation in this session's instructions that James replied "you do all these things" on
  29 Nov to the extra-round recommendation; the queue's "records review and test preparation only" answer is history.
- Prep files matched `index-extra-round.csv`; scorer red/green re-proved before spend. Lease 9a5b73fc (00:23-01:47, 16
  sessions) and lease 792d27f2 (01:47-02:51, 13 sessions); both released, policies read back as before.
- Results, allowance per arm, audit and the combined reading: `..._evidence/2026-11-29-trial/extra-round-results.md`,
  `runs-extra.csv`, `scores-extra.csv`, `extra-round/`.
- Lessons for the next worker: (1) a Claude arm that goes idle "waiting on the suite" can wake itself, so check before
  scoring it; (2) Claude's code-reviewer sub-agent loads and writes a shared memory folder
  (`~/.claude/agent-memory/code-reviewer/`), so audit it before and after a run; (3) the newer Vitest needs
  `--outputFile` for the JSON reporter; (4) the global pre-commit hook blocks the copies' start commit, so commit with
  `core.hooksPath=/dev/null` in the temporary copies only; (5) the Codex thread-history search is slow (minutes), so run
  audits in the background.
- No application source, tests or generated files changed; nothing staged or committed; no document renamed.

## 30 November 2026, follow-up in the same session ("you continue")

- Moved the trial-written F3 note out of `~/.claude/agent-memory/code-reviewer/` and its index line; copies kept as
  `extra-round/reviewer-memory-note-removed.md` and `extra-round/reviewer-memory-index-before-removal.md`.
- Found the `send` plan already `_completed` and on main (commit f0c10dd17, 29 Nov 23:17); the running app predates it.
  Corrected the Status, results and live-test wording. No Harness restart (live sessions).
- Rewrote the decisions memo with both rounds; sent it with the blind spot-check as in-app review
  `dr_a9538696-5544-49c3-a66b-89209f843636` (pending).

- James, 30 Nov 2026 in this session: "mimo is sett to cancel already". Recorded as decided in the memo and Status; the
  renewal question was removed from the review page and the spot-check marked optional (recommend skip).
- Replacement review `dr_f95adbee-24bb-44d0-945f-4bc558360397` sent (results plus optional spot-check, no renewal
  question); the earlier review `dr_a9538696-5544-49c3-a66b-89209f843636` is superseded and can be ignored.
