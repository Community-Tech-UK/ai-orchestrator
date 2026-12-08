# Oct-2 Phase A: safety and truth (small fixes that stop work being lost and numbers being wrong)

## Status

On main: yes (this landing commit)
All eleven close-out boxes are done on the job's branch (8 Dec 2026) and wait for the checker and landing.

- **Met:** Steps 0 to 13 are met on main, most of them another way. Step 14's untracking waits for a commit James asks for; nothing in git's index was touched.
- **Built:** the cost tag for turns the queue starts in the owning chat (Step 5.4; set when the send is committed, so a turn that exits or never completes cannot pass it on, after the second checker's round 1), the 8,000-character cap on the all-helpers prompt (5.2; counts the whole message the chat receives, wrapper and indentation included; a result shown alone also has a very long helper name cut, after verifier round 3), request sizes in Codex usage receipts (Step 6) and a real-git test of a failed work-folder creation (Step 3.4).
- **Dropped:** the branch's rewrites and tooling, one line of reason each, in [the history file](2026-10-20-oct2-phaseA-safety-and-truth_plan_history_2fcf7a46ca2efb34add44ffb4c2dfd1db84369b9bc8c1e93de6b98368a2fc8f1_completed.md) under "Close-out, December 2026".
- **Waits:** [the live-check file](2026-10-20-oct2-phaseA-safety-and-truth_livetest.md) holds every open check with steps. The built code needs a new build from the root checkout (`npm run localbuild`) and a restart when no live session would be lost.

## Links

**Backlog source:** [`claude_oct-2-todo.md`](../../claude_oct-2-todo.md) items K1, K2, L1, L3, T2 (steps 1-3), T3 step 1,
T4, T12, T15.1, H2, U5, U6 step 1, U4's phone label, K7, and from the fact-check (`_scratch/oct2-audit/_verify-3.md` S2)
K3.6's minimal usage line and K3.5's one-off credit check. **Programme:** A (this) ·
[B](2026-10-20-oct2-phaseB-land-built-work_plan.md) · [C](2026-10-20-oct2-phaseC-queue-that-finishes_plan.md) ·
[D](2026-10-20-oct2-phaseD-tokens_plan.md) · [E](2026-10-20-oct2-phaseE-calm-screen_plan.md) ·
[F](2026-10-20-oct2-phaseF-tooltips_plan.md) · [housekeeping](2026-10-20-oct2-housekeeping_plan.md) ·
[later](2026-10-20-oct2-later_plan.md) · [decisions](2026-10-20-oct2-decisions-for-james_completed.md).

## Close-out work (December 2026)

Read the hand merge's message first: `git log -1 --format=%B 1be60be5f`. It lists what was
ported, what main already had and what stayed on the branch. The branch's work is kept to
read at the tags `preserve/oct2-phaseA-branch-tip` (`ce202a983`) and
`preserve/oct2-phaseA-first-attempt` (`22d697446`): use `git show <tag>:<path>` or
`git diff main...<tag> -- <path>`, and never merge, check out or cherry-pick either.

Everything below this section is the plan as the October and November jobs left it. Its
ticks and its "done" and "open" statements describe their branch, not main. Every order in
it to a worker, checker, verifier or coordinator (resume an earlier job, report a pass that
leaves the plan open, run a clean install, build the packaged app, never close the plan) is
history: do not act on it and do not change it. Steps 0 to 14 stay as the description that
box CO1 measures main against. This job's work is the eleven boxes below, done under your
job instructions and `AGENTS.md`. The plan is complete when they are ticked and what they
defer is in the live-check file.

One rule covers every box: main's design wins. Where main meets a step another way, the step
is met. A step's yardstick is what its text says must be true: its numbered items where it
has them, the tests it names, and its "Done when" line where it has one (Steps 1 to 6). Build
only what that yardstick still lacks on main, in main's own style, with tests. Record
everything not built as dropped, with a one-line reason, in the history file under the
heading "Close-out, December 2026". Nothing here undoes a choice main has made.

The six "Done when" lines were written before the restart. James's installed Harness was
rebuilt and restarted with this code on 16 November 2026 (the live-check file's "Evidence
run — 16 November 2026"), so "after the restart" in them means after that day. One part
came later: the one-off cost-setting change reached main on 18 November (`8efaf5b69`), so for
that check it means the first restart on a build from 18 November or later. Where one
names "the new usage log", read main's usage receipts (box CO5).

- [x] **CO1. Measure each of Steps 0 to 14 against main and write one line per step in the history file: met, met another way, or not met.**
  Read the step and its yardstick, find the code on main, and run the tests the step names
  where they exist. Give the file or test that shows it is met, what main does instead, or
  what is missing.
- [x] **CO2. Step 2: confirm on main that the build stamp, the About page and the one-off cost-setting change are wired in, and bring Step 2's open live checks up to date.**
  The three are `src/main/app/build-info.ts`,
  `src/renderer/app/features/settings/about-settings-tab.component.ts` and
  `src/main/core/config/settings-migrations-show-cost.ts`. In the live-check file, say what
  the 16 November restart already showed and what still waits, each open check with exact
  steps and the expected result. Ask for a new rebuild and restart only if this job lands
  code.
- [x] **CO3. Cost records for turns the queue starts (Step 5, item 4): check that main records such a turn with its purpose; record the branch's version as dropped if it does, and add it through main's own hook, with a test, if it does not.**
  The branch rewrote message delivery to do this; main has its own
  `onProviderInputDelivered` hook.
- [x] **CO4. Record as dropped the branch's reorganising of the queue's code, with its Pause and set-aside changes, unless CO1 found a behaviour of Step 3 not met; then build only that behaviour.**
  Main's layout and behaviour stay. Step 0's room-making is met another way where main
  raised the two files' size limits instead.
- [x] **CO5. Record as dropped the branch's Codex usage log, credit-check script and job and run ids, once Step 6's "Done when" line is shown to be measurable from main's usage receipts; build only if it is not.**
  The merge note calls these a duplicate of main's receipts. Put the exact read-only query
  in the live-check file.
- [x] **CO6. Record Step 7's remaining part as handed to the December trials plan, and the branch's trial-report rework, K3.5 credit check and review and loop run ids as dropped.**
  The pass-rate script is on main (`scripts/codex-helper-checker-pass-rates.ts`) and is not
  wired into the trial report. Settling the Codex helper trial now belongs to
  `docs/plans/2026-12-06-dec-02-close-the-trials_plan.md` (item S5).
- [x] **CO7. Check Step 8's numbered items and named tests on main; record the branch's deferred-context rework as dropped if they are met, and otherwise build the missing behaviour only.**
  The rework touched the instance manager, the child-completion summary and the redelivery
  handlers. The merge note says main already skips retrieval for machine-written messages
  and holds late retrieval for the next user turn.
- [x] **CO8. For each of the branch's test and tooling changes, check whether main has it or no longer needs it; port a test only where it covers behaviour on main that has no test, and record the rest as dropped.**
  They are: logger routing in test workers, process fixtures, dependency compatibility, SEA
  repeatability, the build stamp in `sync-dist`, wait budgets in queue specs, model
  constants.
- [x] **CO9. Step 14: change documents only and nothing in git's index; keep the Status line that says the untracking waits for a commit James asks for.**
  The work is carried by the December close-out plan,
  `docs/plans/2026-12-06-dec-03-close-out-october_plan.md` (item M1 of `claude_dec-todo.md`).
- [x] **CO10. Live checks: run now whatever a test, the dev app or a read-only command can show, and write the rest into the live-check file with exact steps, the expected result and why it cannot run now.**
  Go through the six "Done when" lines and the live-check file's open checks. The readings
  due a day and a week after the 16 November restart are overdue: where the file gives a
  read-only query for one, run it and record the result with its date; never write to
  James's real database or settings. What needs James's own action or eyes, or the Windows
  build, stays in the file. The rule is "Live-Test Deferral" in `AGENTS.md`.
- [x] **CO11. Run the targeted tests for whatever changed and the checks your job instructions name, then rewrite the Status block in place, under 1,500 characters.**
  Say what is met, what was built, what was dropped (pointing at the history file) and what
  waits in the live-check file. Keep the `On main:` sentence on one line by itself.

## In plain English

Fourteen fixes, most of them small, plus one tidy-up that makes room in two crowded files. Together they:

- stop the next restart cutting about a fifth off correctly recorded Claude cost figures (Step 1), then prove the October
  fixes are actually running (Step 2);
- stop the plan queue saving files into the main project by mistake, or ever running its "undo" in the main folder
  (Step 3);
- stop Claude checkers being written off for waiting on their own tests (Step 4);
- stop the queue waking the chat that started it after every job, about 5.3 billion Codex tokens in ten days (Step 5);
- keep Harness's own Codex work below the size where OpenAI's published price doubles (Step 6);
- fix five small things that mislead today: memory search on machine messages, an OpenCode row that never finishes, a
  dead tooltip, a close dialog that doesn't mention helper sessions, and "Allow once" lasting an hour (Steps 8-12).

**What James does:** answer the decisions (link above); restart Harness twice, when this plan says so and only when no
live sessions would be lost (after Step 1, then at the end).

## Ground rules

1. **Read first.** Line numbers are from the 20 Oct working tree (main `0190f9133` plus about 180 uncommitted paths from
   other sessions); trust function names. Read the whole file, its callers and specs before editing.
2. **Prove it first.** Write the named failing test, see it fail on today's code, then change code.
3. **Current checkout only.** No branch or worktree. Files already modified when you start belong to other sessions:
   never stage, revert, reformat or `git stash` them. In particular `orchestration-handler.ts` has another session's
   uncommitted child-completion redelivery edit (`trackSuppressedChildCompletion`): Step 5 works around it and never
   rewrites it. Commit only when James asks.
4. **File size** (`npm run check:ts-max-loc`): non-allowlisted files cap at 700 lines with no slack; allowlisted files
   at ceiling + 50. Tight here: `plan-queue-item-flow.ts` 697/700 and `plan-queue-coordinator.ts` 700/700 (Step 0 makes
   room), `orchestration-handler.ts` 1,360/1,361, `instance-lifecycle.ts` 3,641/3,641 and `instance-communication.ts`
   2,545/2,546 (edits must be net zero), `instance-manager.ts` 2,472/2,522, `permission-manager.ts` 1,206/1,260,
   `instance-list.component.ts` 1,483/1,485, `instance-handlers.ts` 1,301/1,301 (Step 11: net zero),
   `adapter-factory.ts` 795/798 and `codex-app-server-adapter.ts` 753/754 (Step 6: a line or two at most, otherwise a new
   module), `settings.types.ts` 885/889 (new settings keys go in a new settings-types module that the main type extends).
   New logic goes in new modules. Never raise a ceiling.
5. **Never restart or reinstall Harness yourself, and never with live sessions.** James normally runs the installed app,
   which does not read `dist/`. So "ready to restart" means: build the packaged app from this (main) checkout with
   `npm run localbuild` (never from a worktree) and tell James it is ready to install. Do not start the packaged app on
   the Mac to check it: a packaged build ignores the dev data-folder override, so it would run the migrations and the cost
   repair on James's real data. Checks before handing over are headless (specs, the build succeeding, migration names
   asserted in tests); a start-up smoke test (`npm run smoke:packaged`) runs only on the Windows PC, or on the Mac with
   James's OK. If he runs a dev checkout instead, `npm run build:main` and `build:renderer` are enough.
   Either build compiles the whole working tree, including other sessions' uncommitted files: say so when asking, and ask
   whether to wait for them.
6. **Never write to James's databases or settings from a script;** read-only queries use `?mode=ro`.
7. **No browser or desktop app on the Mac.** Renderer behaviour is tested headless in Vitest; eyes-on checks go to the
   live-test document and run on the Windows PC. If the Windows PC is down, stop and tell James; never fall back to the Mac.
8. **Words on screen:** plain English, "Harness", `appTooltip` not `title=`. Angular: standalone, `OnPush`, `inject()`,
   signals, `input()`/`output()`.
9. Keep the Status block under about 1,500 characters; rewrite it in place. The history file is guarded by Step 0's rule.

## Order of work

| Step | Item | Size | Waits on | Main files |
|---|---|---|---|---|
| 1 | K1 cost-history repair cutoff | XS-S | nothing; **first** | `cost-entries-a0-repair.ts` |
| 0 | Make room in two queue files; guard `_history` files | S | after Step 1; before Steps 3-5 | `plan-queue-coordinator.ts`, `plan-queue-item-flow.ts`, new modules, `plan-queue-squash.ts` |
| 2 | K2 restart and prove October fixes run | S | Step 1 built, gated and reviewed; James restarts | read-only queries; Settings > About |
| 3 | L1 queue identity guard | S | nothing | *`plan-queue-checkout-guard.ts`*, `plan-queue-worktree.ts`, `plan-queue-git.ts`, `plan-queue-landing.ts`, `plan-queue-run-hold.ts`, `git-env.ts` |
| 4 | L3 checkers wait for their background work | S-M | nothing | `plan-queue-instance-tracker.ts`, `plan-queue-verifier-reminder.ts`, `plan-queue-prompts.ts` |
| 5 | T4 queue stops waking the parent chat | S-M | fix 3: Decision 6 | `instance-child-completion-handler.ts`, `orchestration-handler.ts`, `plan-queue-parent-messenger.ts` |
| 6 | T2 Codex machine work under 272K, plus measurement | S | Decision 3 | `codex-thread-policy.ts`, `codex-thread-requests.ts`, *`codex-ephemeral-usage-log.ts`* |
| 7 | T3 step 1: pass rates in the helper trial | XS | Decision 13; the report part waits for Phase 1 to land (Phase B Step 8) | `codex-helper-trial-report.mjs` (Phase 1 branch only today) |
| 8 | T12 no retrieval for machine messages; drop late blocks | XS | nothing | `instance-manager.ts`, `instance-input-contexts.ts` |
| 9 | T15.1 OpenCode cancelled compaction | XS | nothing | `opencode-acp-updates.ts` |
| 10 | H2 dead tooltip | XS | nothing | `instance-list.component.ts` |
| 11 | U5 closing a session with helpers | S | nothing | `terminate-confirm-dialog.component.ts`, `instance-termination.ts`, IPC schema |
| 12 | U6 step 1: "Allow once" means once | XS-S | Decision 8 | `permission-manager.ts`, `user-action-request.rules.ts`, `tooltip-copy.ts` |
| 13 | U4 phone label (desktop half) | XS | nothing | `mobile-gateway-push.ts` |
| 14 | K7 stop tracking the mistakenly committed plans | XS | Decision 2 | git index only |

Steps 3 and 4 both edit the queue's item-flow and coordinator and share Step 0's room: do 3, then 4. Steps 8 and 11 both
touch `instance-manager.ts`: do 8, then 11. The other steps share no files, so they can run in any order after Steps 1
and 0.

---

## Step 1. K1: give the Claude half of the cost-history repair its own cutoff

**What's wrong.** Migration 077 stamps the cutoff `a0-per-turn-booking-live` as the moment it runs
(`rlm-migrations-076-080.ts:18-35`). The repair (`cost-entries-a0-repair.ts:21-47`) treats every Claude-alias row older
than that as a running total and subtracts the previous value per session. Per-turn booking has run in James's app since
his 17 Oct 08:31:19 restart, so the first start on current `main` would cut those correct rows by about 20% (613 rows,
$2,203 → $1,751 by late on 19 Oct, growing daily). It runs at every start until the `a0-cost-deltas` marker exists
(`cost-handlers.ts:67`). The built files in `dist/main` (last rebuilt 20 Oct 01:08) already contain it, so even a normal reopen from
the project folder would run it. Originals are backed up first, so nothing is lost for good.

**Constraints.** Do not edit migration 077: an applied migration whose text changed stops the app starting
(`rlm-schema.ts` checksum check), and other builds may already have applied it. Do not add migration 078-081: the Phase 1
and follow-ups branches use them. Do not add a column to `cost_entries`: the backup insert is `SELECT *` into a 12-column
snapshot table (`:31`), so a 13th column would make the repair fail and retry on every start.

**Change.**
1. In `repairCostEntriesA0`, compute the cutoff per provider: Copilot and Cursor keep the migration-time marker (their
   rows are still cumulative until A0's Copilot fix runs). Claude uses the earlier of the marker and the first per-turn
   Claude booking time for this install. `cost_entries` rows cannot tell the two booking paths apart, so derive the time
   from what the per-turn build (`06201b4b0`) added: it is the first build whose cost-attribution records carry a
   `purpose` field, and the repair already reads those files (`cost-entries-a0-repair.ts:70-92`). Before relying on it,
   check read-only against James's data that the first such record matches his 17 Oct 08:31:19 start (a dev checkout or
   queue-worktree build sharing the data folder could have written one earlier; if so, take the first `purpose` record at or
   after an `app.log*` start line of the installed app). If neither source is trustworthy, use a documented constant for
   this install as the last resort. Log which source was used. The test fixture pins James's value.
2. A "stop at the first falling pair per session" rule is not enough on its own (a per-turn row that happens to be larger
   than the previous one would still be differenced), so use it only as an extra guard, never as the cutoff.

**Tests (fail today).** `cost-entries-a0-repair.spec.ts`: add Claude rows before and after a Claude cutoff, and Copilot
and Cursor rows after it; assert Claude rows on or after the Claude cutoff are untouched and absent from
`cost_entries_a0_backup`, while the Copilot and Cursor rows are repaired. Keep `cost-purpose-history.spec.ts` passing.

**Done when:** the spec passes; after the rebuild and restart (Step 2), a read-only query shows no row dated on or after
the Claude cutoff in `cost_entries_a0_backup`, those rows' summed cost is unchanged by the restart, and Copilot and Cursor
rows in that window were repaired.

**Before asking for the restart (fact-check of this plan, S1):** run `npx tsc --noEmit`, `npm run lint`, the two cost
specs and the build in rule 5, then a fresh-eyes review of Step 1's diff alone by a new agent using the
`task-completion-gate` skill, repeated until `VERDICT: PASS`. The repair changes real cost history (with a backup), so it
does not wait for the rest of the plan, but it does not skip review either.

## Step 0. Make room in two crowded queue files, and guard `_history` files

Runs right after Step 1, before Steps 3-5.

1. **Make room.** `plan-queue-coordinator.ts` is 700/700 and `plan-queue-item-flow.ts` 697/700, and neither is on the size
   allowlist, so no slack applies. Steps 3-5 here and Phase C Steps 1-4 all add call sites to them. Move cohesive blocks
   into new modules with no behaviour change, for at least 40 lines of room in each: for example the verdict mapping and
   triage wiring out of the coordinator, and the park/resume helpers out of item-flow. Each moved block keeps its spec
   coverage (move or extend the specs); the full queue spec set must pass before and after with the same test count.
2. **Guard history files.** Add `_history` to `ACTIVE_DOCUMENT_RE` (`plan-queue-squash.ts:30`) with a spec, so an active
   `<stem>_history.md` can never be landed by the queue; `_history_completed.md` stays landable. James's global commit
   guard (`~/.config/git/hooks/plan-spec-guard.sh`, called from `.githooks/pre-commit:6-7`, pattern at its line 16) serves
   every project: change it the same way (Decision 18, answered yes on 20 Oct: add `_history` and open
   `-decisions-for-james.md` pages; a `_completed` decisions page stays committable), and keep the "same rule" comment at
   `plan-queue-squash.ts:29` true either way.

## Step 2. K2: restart on current `main`, then prove the October fixes are running

**Why.** James's running app predates the 18 Oct Phase 0 merge, so A0 (purpose recorder, Copilot correction, helper
records, Costs page panel), A10, A14, A1, A2, A3, C3a and D1 are on `main` but not running. Evidence: no
`cross-model-review` or `fresh-eyes-review` purpose in the cost log since 10 Oct, and 2,297 helper fallbacks with no
provider.

**Change.**
1. After Step 1 has passed its review and the build in rule 5 is ready: ask James to install it (or restart his dev
   checkout) when no live session would be lost, telling him the build also contains other sessions' uncommitted work. Take a read-only snapshot of `cost_entries` totals per provider
   just before.
2. A day later, re-run read-only checks and paste the results into the history file:
   - review purposes appear in the cost-attribution log;
   - helper fallbacks name a provider: `SELECT COUNT(*) FROM local_ai_routing_events WHERE created_at > <restart> AND
     actual_route='frontier' AND provider IS NULL` is 0;
   - Copilot rows are per turn;
   - Step 1's "Done when".
3. Settings > About shows the build commit and the RLM and loop-database migration levels, so "is the fix running?" has a
   one-glance answer. (Read the existing About section first; add two rows.)
4. `showCost`: Decision 15(a) is answered yes. Implemented a one-shot settings migration; subsequent user opt-outs survive. No script writes to the real settings store.

**Done when:** every check in item 2 passes, or each failure is filed as its own defect with evidence.

## Step 3. L1: the queue proves it is in the job's own work folder before any git write

**What's wrong.** Commit `3be08c73a` (15 Oct) put 152 files from the root checkout onto `main`, including 71 active plans
and live-check documents. `parkUnlocked` checkpoints whenever `existsSync(item.worktreePath)`
(`plan-queue-item-flow.ts:591-593`); `checkpoint()` runs `git add -A` with no pathspec when the provisioned-paths file is
missing, then `git commit --no-verify` (`plan-queue-worktree.ts:160-179`, `:299-303`). A plain directory under
`.worktrees/queue/` resolves to the root repository. The same unchecked path feeds boot recovery (item-flow `:147-151`),
Pause (`plan-queue-run-hold.ts:32-33`), landing and base sync (`plan-queue-landing.ts:72-98`,
`plan-queue-item-landing.ts:95-129`), and worst, `restoreCheckpointAfterVerification` → `revertToSnapshot`
(`run-hold.ts:46-55`, `plan-queue-git.ts:56-90`), which in the root would `reset --soft`, `restore` and `clean -f`
James's untracked plans. The only identity check, `assertQueueCheckout` (`plan-queue-orphan-checkout.ts:16`, signature
`(worktreePath, branchName, repoRoot)`), is used only by `reattach` and the reconciler. Neither the checkout-timeout plan
nor the completed orphan-checkout plan covers this.

**Change.**
1. `plan-queue-checkout-guard.ts`:
   - `assertItemCheckout(item, repoRoot)`: the existing four checks (`.git` is a regular file, top level equals the
     worktree, HEAD is the item's branch, common dir equals the root's), throwing a typed `NotQueueCheckoutError` with the
     plain message "The saved work folder isn't this job's own folder; nothing was committed." Keep the existing orphan
     wording for `reattach`.
   - `assertItemCheckoutDetachedOk(item, repoRoot)`: the same without the branch check, for landing, because the squash
     builds on a detached HEAD by design and `restoreItemCheckout` (`plan-queue-squash.ts:56-70`) repairs a crash there.
   - `isItemCheckout(item, repoRoot): Promise<boolean>` to replace each bare `existsSync(worktreePath)`.
2. Call the guard at the top of `checkpoint()`, `restoreCheckpointAfterVerification` (also reached from
   `plan-queue-recovery.ts:82`), every `revertToSnapshot` call (item-flow `:176`, `:442`, `:482`, `:584`),
   `syncItemWithBase` and before spawning a worker, checker or triage session in the worktree. `checkpoint(item, label)`
   and `syncItemWithBase(item, baseBranch)` have no repo root today: add it through `PlanQueueWorktreeDeps` (constructed in
   `plan-queue-bootstrap.ts`) rather than at every call site. On failure, park as `worktree-error` with the plain message.
   Prefer guarding inside the callee (checkpoint, revert, sync) so item-flow call sites do not grow; Step 0 made room for
   the rest.
3. Defence in depth: when a git call's `cwd` contains `/.worktrees/`, set `GIT_CEILING_DIRECTORIES` to the path up to and
   including `.worktrees` for that call only. Git is spawned in four places (`git-exec.ts:12`, `plan-queue-git.ts:30`,
   `plan-queue-doc-merge.ts:33`, `plan-queue-squash.ts:97-99`), all through `hermeticGitEnv` (`git-env.ts:34`), which
   non-queue code also uses: add an optional `cwd` argument to `hermeticGitEnv` that applies the rule, and pass it from
   those four places.
4. When worktree creation fails, remove the half-made directory or its stray `.git` link (only if it holds nothing but
   that link and provisioned files), and record "folder left behind" on the job otherwise. The existing
   `.worktrees/queue/2026-10-10-oct-phase4-tooltips-78d48c` is the safe variant (its `.git` points at a deleted
   registration); list it in the history file and leave it for James or the housekeeping card.

**Tests (fail today).** With a plain directory (no gitfile) at the saved path inside a temporary repo:
`plan-queue-worktree.spec.ts` checkpoint refuses and the temp root's `git status` is unchanged;
`plan-queue-run-hold.spec.ts` revert refuses; `plan-queue-landing.spec.ts` sync refuses; landing on a detached HEAD of the
right worktree still passes. A git spec: with the ceiling set, `git rev-parse` in a plain `.worktrees/x` directory fails
instead of finding the root.

**Done when:** those tests pass, and a forced worktree-creation failure in a temp repo leaves the root's `git status`
unchanged.

## Step 4. L3: checkers that wait for their own background work

**What's wrong.** 39 of 62 Claude checker sessions since 10 Oct never reported a verdict; in 30 the checker had started
a background command and ended its turn to wait. The tracker settles at the first `complete` or `idle` after assistant
output (`plan-queue-instance-tracker.ts:141-142`, `:195-196`); `finishVerification` stops the checker (`:468`) and counts an
errored round; two park the job as `verifier-unreliable` (`MAX_ERRORED_ROUNDS = 2`, `:52`). The async-work registry
already tracks background shells and helper agents (`getInstanceAsyncWorkRegistry().hasInhibitor(id)`,
`instance-async-work-registry.ts:94-97`, `:170`), and the existing 10-minute stalled-work check-in
(`instance-async-work-continuation.ts:22`, `:157-188`) already applies to queue sessions.

**Change.**
1. Inject `isBusyWithBackgroundWork(id)` into the tracker (built in `plan-queue-coordinator.ts:154-157` from the registry).
   While it is true, do not settle on `idle` or `complete`; the provider's next busy → idle after the background work ends
   settles normally, and the existing check-in covers a stall.
2. `plan-queue-verifier-reminder.ts`: the incoming main implementation supersedes the original one-nudge
   policy. `PlanQueueItemFlow.finishVerification` calls `PlanQueueVerifierReminders.remind` before stopping
   the checker. A clean completed turn without a verdict may start up to two reminder turns in the same
   usable session (`MAX_VERIFIER_REMINDERS = 2`), only while the run is unpaused and the checked tree is
   unchanged. Each reminder calls `tracker.beginTurn(id)` and sends the verdict-tool prompt with
   `{ automatedInput: true, internalSource: 'plan-queue' }`. Only a further clean turn without a verdict
   exhausts the reminders and counts as errored; failed outcomes follow the normal failure path.
   `stopInstance` forgets that session's reminder state. Remove the superseded unused
   `PlanQueueVerdictNudge` class; retain the nudge-named regression spec, which exercises the live item flow.
3. One rule line in `buildWorkerPrompt` (rules at `plan-queue-prompts.ts:76-83`) and `buildVerifierPrompt`: "Run checks in
   the foreground. Your turn ending is the signal that you are done, so do not end it while a command is running."
4. For Claude queue roles, set `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` and add `ScheduleWakeup` to the denied tools
   (whole tool names only). Check the env pack's machine-session branch for the right place; confirm the variable name
   against the installed CLI's changelog before relying on it.

**Tests (fail today).** `plan-queue-instance-tracker.spec.ts`: idle with an inhibitor does not settle; settles on the next
idle without one. Flow spec: the first and second empty turns each send a reminder without counting an error; the third counts. Prompts spec: both
prompts contain the foreground rule.

**Done when:** the specs pass; after the restart, a week's read-only count shows under 5% of Claude checker sessions
without a verdict (history file).

## Step 5. T4: stop the plan queue waking the chat that started it

**What's wrong.** Queue sessions are children of the chat that started the run (`parentId` at item-flow `:212`, `:407`,
`plan-queue-triage.ts:133`). When one exits, `instance-child-completion-handler.ts:85-148` calls
`notifyChildTerminated` (`orchestration-handler.ts:1077-1123`), which injects a `child_completed` turn, and, because queue
jobs never enter the handler's own child list (`addChild` only at `:1038`), counts zero remaining children and also sends
"All N child instances have completed … synthesize … a comprehensive report" (`:1129-1156`) listing every child the chat
ever had (`completedChildrenIds` cleared only on unregister, `:96`, `:174`). The queue's own notices go through
`sendInput` too (`plan-queue-parent-messenger.ts:78-97`). Measured: about 5.3B Codex tokens in 9.9 days, against the
queue's design note that the parent "gets one summary when the run ends" (`plan-queue-messages.ts:1-8`).

**Change.**
1. **No child-result turns for queue sessions.** In the child-completion handler, when the child has
   `metadata.planQueueRole` (set at item-flow `:218`, `:422`, triage `:140`), skip `notifyChildTerminated` and
   `notifyAllChildrenCompleted` only. Keep `addParentNotification` (the visible "Child completed" line, which starts no
   turn), result storage, task cleanup, the completion hook and child termination. Do not touch the other session's
   redelivery edit in `orchestration-handler.ts`; the skip lives in the handler file, which has room.
2. **Only what is new for other children.** In `notifyAllChildrenCompleted`, list only children finished since the last
   "all completed" prompt, include each summary once, and cap the prompt at about 8,000 characters with "N more results are
   stored" for the rest. `orchestration-handler.ts` has 1 line of room: put the formatting in a new
   `child-completion-summary.ts` and make the call site net zero or negative.
3. **Queue notices as quiet notes (Decision 6).** Post adoption, routing changes and replays as visible status messages
   that do not start a turn: give `PlanQueueParentMessenger` a second port, `postNote(parentId, text)`, wired in
   `plan-queue-bootstrap.ts` to the same visible-output path the child-completion handler's `addParentNotification` uses
   (`instance-child-completion-handler.ts:195`). The run-end summary stays the one model-visible message per run, as the design note says,
   so the chat can act on the result. Questions keep `sendInput` only when the new setting "Send queue questions to: the
   queue page / the chat that started the run" says so; default the queue page. `notify()` already batches questions
   (`:53-64`). Settings follow the seven-place rule in Phase C's ground rules, plus no migration (a new key takes its
   default).
4. Any turn that still happens is tagged purpose `plan-queue-parent`, with `internalSource` on the cost row.

**Tests (fail today).** `instance-child-completion-handler.spec.ts`: a child with `planQueueRole` produces the visible line
and no injection, and no "all completed" prompt. A new summary spec: the second prompt lists only new children and stays
under 8,000 characters. Messenger spec (create beside it): with the default setting a question is not sent as input.

**Done when:** the specs pass; a day after the restart, read-only counts show zero `child_completed` deliveries for "Queue …"
sessions.

## Step 6. T2: keep Harness-started Codex work under 272K tokens, and make it measurable

**What's wrong.** About 11 Oct, Codex's server-fetched model catalogue raised gpt-6.1-sol's window from 272K to 500K.
AIO sends only percentages (`codex-thread-policy.ts:19-22`: compact after a step at 60% for Harness work, 70% for chats),
which now mean about 285K and 332K. Requests above 272K are billed at a higher rate for the whole request per OpenAI's
published prices (whether plan allowances count it the same way is unverified). Queue, loop and scheduled Codex threads are
ephemeral and leave no record (`adapter-factory.ts:291`; `provider-session-durability.ts:6-12`), so the effect on machine
work cannot be measured today.

**Change.**
1. **Measurement first (K3.6, minimal).** `codex-ephemeral-usage-log.ts`: when an ephemeral Codex thread ends, append one
   JSONL line (thread id, job or run id, session kind, request count, input/cached/output tokens, max request input,
   compactions) to the data folder's existing cost-attribution directory. Numbers only. Phase C Step 13 extends it.
2. **One-off credit check (K3.5).** A read-only script calls Codex's `account/usage/read {threadId}` (present only in the
   generated protocol snapshot today) for about 10 finished threads, half with a request above 272K. Result into the
   history file; it settles whether the premium reaches plan credits and is the input for Decision 3.
3. **The cap (Decision 3).** In `resolveCodexThreadPolicy`, for every non-`chat` kind add
   `model_context_window: 272000` (Codex clamps it to the model's maximum, so a wrong value cannot break a thread). Honour
   `codexContextTuning === 'codex'` (no Harness overrides) the same way the other keys do.
   - Add `model_context_window` to the `unsupportedConfig` key alternation (`codex-thread-requests.ts:10-14`). Today a
     rejection retries with no config at all, silently dropping every override; change the retry to drop only the
     rejected key when the error names it, and log `applied: false` with the key.
   - Exempt jobs whose plan is over about 100 KB until Phase B's one-off diet has run, then only plans over 200 KB, which
     Phase B refuses for new runs anyway (fact-check S2): a worker reading
     a 147K-token plan plus diff would compact over and over at 272K. `resolveCodexThreadPolicy` sees only the session
     kind, so carry the fact: the queue sets `metadata.planQueueLargeDocument = true` when it spawns a worker or checker
     for such a document (the spawn sites in item-flow and triage), the route preflight that already stamps `sessionKind`
     (`provider-route-preflight.ts:23`) also stamps it, `adapter-factory.ts` passes it on `CodexCliConfig`, and the policy
     skips the key when it is set. Log each exempt thread in the usage log.
4. **Own chats keep the larger window** (Decision 3(a)). This deliberately replaces the backlog's T2 item 2 ("500K as an
   opt-in for own chats"), following the fact-check's wording note that the cap was only ever meant for Harness's own
   work. If James chooses 3(c), cap chats too through a settings migration, not a default change.
5. The context diagnostics show the effective window.

**Tests (fail today).** `codex-thread-policy.spec.ts` (uses `toEqual` on the whole config at `:22`, `:38`, `:50`; update on
purpose): non-chat kinds carry the key, chat does not, `codex` tuning carries none. `codex-thread-requests.spec.ts`: a
rejection naming the key retries without that key only.

**Done when:** after the restart, the new usage log shows no request above 272K from a non-exempt machine-started thread,
and average input per request for those threads near the 10 Oct level (about 124K). The price-table premium is Phase D
(K3.4).

## Step 7. T3 step 1: pass rates in the Codex helper trial (Decision 13)

The trial James approved on 10 Oct is running (`codexHelperAgentsHarnessWork: 'trial'`). Its report script
(`scripts/codex-helper-trial-report.mjs`) exists only on the Phase 1 branch, so the report part of this step waits for
Phase 1 to land (Phase B Step 8 item 1); only a 13(b) answer can be acted on before then. Add each arm's checker pass rate
(from Phase C's verdict history once it exists; until then from `loop-mode.db` item outcomes joined to the session-policy
log) to the trial report, and run it about a week. If "off" is no worse, default Harness work to `off` **with a settings
migration** (James's stored value is `trial`). If James answers 13(b), make that migration now without the week; if
13(c), change nothing in the trial settings (the report still gains the pass rates). Steps 2-6 of T3 are Phase D.

## Step 8. T12: machine-written messages skip memory and code search; late results are dropped

**What's wrong.** `instance-manager.ts:1672` calls `buildInputContexts` without options, so every `sendInput`, including
plan-queue fix prompts with `automatedInput: true`, runs retrieval. 96% of injections were code-index blocks of about 950
tokens. Late blocks are parked and attached to whatever message comes next (`instance-input-contexts.ts:166-185`, queued at
`instance-manager.ts:1689`, `:1870`). Keyword reminders (`getLaterTurnReminderIfRelevant`, `:1840-1846`) also run for
internal input.

**Change.**
1. Pass `{ automatedInput, internalSource }` (both in scope at `:1543`, `:1441`) into `buildInputContexts`, and skip
   retrieval and the later-turn reminder when either is set. `instance-manager.ts` has 50 lines of room; keep it to the
   argument plus one condition.
2. Drop a late block instead of parking it, unless the next message is James's own. Update the two specs that assert
   parking (`src/main/instance/__tests__/instance-manager-context-deadline.spec.ts:733`, `:769`) on purpose, with a
   comment saying why.
3. The backlog's third fix (skip the code block for messages under about four words, with an 8K cap and de-duplication)
   is already built on the Phase 3 branch (`turn-injection-policy.ts`) and arrives with Phase B. After that landing, check
   its rules against code-index blocks, which are the real carrier (96% of injections), and record the result here.

**Recorded result (24 October, performed against the Phase 3 branch's `queue/2026-10-10-oct-phase3-calm-scr-a4427f`
implementation before landing; re-confirm here if either file changes at the Phase B landing).** The rules do cover
the code-index carrier:

1. **Under-four-words skip.** `planTurnInjection` (`turn-injection-policy.ts:111-117`) returns `runLookups: false`
   below `MIN_CONTENT_WORDS = 4` (`:29`), and `context-engine.ts:150-160` then runs no lookup at all — including
   `buildIndexedCodebaseContext`, so the code-index block (the 96% carrier) never runs for those messages.
2. **`includeCode` gate.** `shouldIncludeCodeBlock` (`:180-187`) requires a newly named path/symbol or topic-change
   overlap below 0.3; the engine skips the code lookup entirely when it is false (`context-engine.ts:160-162`). When
   included, `filterCode` (`:251`) de-duplicates per entry key `relativePath:startLine` (`codeChunkKey`, `:247-249`)
   within a session boundary.
3. **Pattern vs carrier format.** `CODE_ENTRY_PATTERN` (`:35`) parses the exact entry shape `renderResults` emits
   (`indexed-codebase-context.ts:243-247`: `- path:start-end (matchType, score N.NNN)` heading, ```` ```lang ```` fence,
   content, closing fence; joined with blank lines). The probe in the round's evidence parses 2/2 entries including an
   empty-language fence. De-dup keys drop `endLine` versus `sectionId`, which is coarser and safe.
4. **8K boundary cap.** `SESSION_INJECTED_TOKEN_CAP = 8_000` (`:30`) counts the code entries through
   `estimateTokens` alongside memory and RLM (`applyTurnInjectionPolicy`, `:131-176`).

Caveats recorded, both minor and safe: `formatContextBlock`'s wrapper lines (`indexed-codebase-context.ts:174-188`,
about 70 tokens) sit outside `info.tokens` and are not counted against the 8K cap; and an entry whose closing fence is
lost to the oversized-single-result truncation (`trimText`, `:253`, `:328`) or to triple-backticks inside result content
parses short, in which case `filterCode` falls back to all-or-nothing de-duplication (still capped, never uncapped).
Layering note for the Phase B merge: this tree's earlier rules — machine input runs no retrieval
(`instance-input-contexts.ts:114`) and a late result may serve only the immediately following human input — sit in
`buildInputContexts` before this policy and must both survive the landing.

**Tests (fail today).** A new `instance-input-contexts.spec.ts`: automated input → no retrieval call. The deadline spec:
a late block is not attached to a following automated message.

## Step 9. T15.1: a cancelled OpenCode compaction finishes its row

`opencode-acp-updates.ts:52` allows only `started | in_progress | completed | failed`, so `cancelled` returns
`undefined` and "Compacting the session…" never ends. Add `cancelled` to the allow-list and map it to a finished,
non-streaming row ("Compaction cancelled") at `:57-59`. Test: add `cancelled` to the `it.each` in
`instance-communication.status-merge.spec.ts:47-63`.

## Step 10. H2: the dead tooltip in the session list

`instance-list.component.html:472` uses `appTooltip`, but `InstanceListComponent`'s imports (`instance-list.component.ts:85`)
lack the directive, so the hover never shows. Add `AioTooltipDirective` from `'../../shared/tooltip/aio-tooltip.directive'`.
The file is 1,483 lines against a 1,485 limit: the import line and array entry must fit (merge into the existing import
statement block if needed). Test: a small spec that renders the unread dot and asserts the directive is attached.

## Step 11. U5: closing a session says what happens to its helper sessions

**What's wrong.** New sessions default to `terminationPolicy: 'terminate-children'` (`instance-create-builder.ts:77`), so
closing a parent ends every child (`instance-termination.ts:341-384`). The single-session confirm dialog says nothing about
helpers (`terminate-confirm-dialog.component.ts:47-79`); only Close-all mentions them, and only about history.

**Change.**
1. The dialog shows "This session has N running helper sessions." when `childrenIds` has running children (computed in
   `terminate-confirm.store.ts`).
2. Two buttons: "Close this session and its N helpers" and "Close only this session (helpers keep running)". The second
   passes `childPolicy: 'orphan-children'` through `InstanceTerminatePayloadSchema`
   (`packages/contracts/src/schemas/instance.schemas.ts:313-316`), the handler (`instance-handlers.ts:300-331`),
   `instanceManager.terminateInstance` (`instance-manager.ts:1182`), `instance-lifecycle.ts:1925-1931` and
   `TerminateInstanceOptions` (`instance-termination.ts:39-47`), used in place of `instance.terminationPolicy` at `:351`.
   `instance-lifecycle.ts` has no room (3,641/3,641): its edit must be net zero, for example by collapsing the multi-line
   `terminateInstance` signature onto one line as it gains the options argument.
   Also update `thin-client-instance-commands.ts:75`. Follow the IPC rule (no new channel; schema change only).
3. The close button's tooltip carries the count.
4. Skip the dialog for a session with no messages and no unsent draft.

**Tests (fail today).** Dialog/store spec: with two running children, both buttons show and the second sends
`orphan-children`. Termination spec: the per-call policy overrides the stored one.

## Step 12. U6 step 1: "Allow once" means once (Decision 8)

**What's wrong.** `recordUserDecision` caches a `once` decision under `instanceId:scope:resource` for the manager's one-hour
lifetime (`permission-manager.ts:221`, `:651-668`), served by `checkPermission` (`:587-596`); the card admits "Also allows
the same command for the next hour" (`user-action-request.rules.ts:106`).

**Change (if Decision 8 is (a)).** Make a `once` entry single-use: mark it `consumeOnHit` in `cacheDecision` and delete it
on its first cache hit in `checkPermission`. Bind that entry to the approved request ID as well as instance/scope/resource:
the deferred IPC path has already resumed the held tool call before recording the decision, so a later identical command
must not consume it. Distinct batch entries need separate grants even when their resources match. Do not drop the cache entry outright: the batch and request-id decision paths
(`permission-manager-extensions.ts:183-257`) record through the same function and may rely on one re-check. A once-deny
for Claude-held asks carries no scope and is unaffected. Remove the "next hour" hint and fix `tooltip-copy.ts:304`.
If Decision 8 is (b), relabel the button "Allow for the next hour" instead and keep the cache.

**Tests (fail today).** Permission-manager spec: a `once` decision serves exactly one cache hit for its original request;
distinct identical requests ask again and duplicate-resource batch entries each retain their one recheck. An IPC/flow
regression approves a held command once, then verifies a different tool call for the same command reaches the approval card. Update
`user-action-request.component.spec.ts:384` on purpose.

## Step 13. U4: the phone stops calling "waiting for your answer" "needs approval" (desktop half)

`liveActivityStatusLabel` (`mobile-gateway-push.ts:89-104`) returns "needs approval" for both waiting kinds. Send
"waiting" for `waiting_for_input`; the installed Swift widget already colours "waiting" orange
(`HarnessLiveActivity.swift:98-109`), so this works without a phone build (its compact symbol shows "…" instead of "?",
which is acceptable). The phone app's own copy (`apps/mobile/src/app/core/status.ts:127-132`, pinned by
`status.spec.ts:66`) and the Swift compact text need a phone build: they go to Phase E with U4's shared presenter. Test:
a label spec in `mobile-gateway-push.spec.ts`.

## Step 14. K7: stop tracking the plans the queue committed by mistake (Decision 2)

James answered (a) on 20 Oct. Commit `3be08c73a` added 71 lifecycle documents (14 plans, 57 live-check documents, no specs)
and `claude_oct-todo.md`; 69 of the 71 are still tracked. List them with
`git show --name-only --diff-filter=AM 3be08c73a -- '*_plan.md' '*_livetest.md' claude_oct-todo.md`, keep only paths that
are still tracked, still exist on disk (some have since been renamed `_completed` or deleted by other sessions; leave those
alone) and are still active, and show James the list. Run `git rm --cached` on exactly those paths only at the moment James
asks for the commit, together with that commit, so the staged change never sits in the shared index where another
session's commit could pick it up. The
files stay on disk and history is not rewritten. The rest of that commit (about 45 code files and 35 other documents)
stays. The index change is committed only when James asks for a commit.

---

## As-built checklist (worker handoff)

- [x] Step 1: separate Claude cutoff, provider boundaries and backup exclusion; focused independent safety review PASS. Existing-history damage is LT-707, not claimed restored.
- [x] Step 0 code: cohesive queue extraction, coordinator/flow now at 658/682 lines after the safety follow-ups; active history/decision rules agree across commit hook, queue squash and harvest/auto-integration. Real Git finalization/reconciliation regressions pass.
- [x] Step 2 code: captured build stamp, actual migration rows, one-shot showCost migration. Restart/day observation is in the live-test document.
- [x] Step 3 code: shared identity checks, per-call Git ceiling, conservative failed-folder cleanup and guarded spawn/restore/sync/landing. Operational inspection failure stays distinct from proved mismatch; both refuse writes/spawn. Pause/park/landing cleanup clears stopped roles and pending verdicts. Transient restoration failures retain their snapshot and a persisted retry marker; Resume restores before reattachment can advance the checkpoint.
- [x] Step 4 code: live `PlanQueueVerifierReminders` owns two bounded reminders; superseded unused `PlanQueueVerdictNudge` removed in the 30 October round-2 repair, with live regression tests unchanged. Tool-only/empty turn settlement and request-count ownership fence; nudge delivery releases the item lock and routes failed sends through normal outcomes; inhibitor clearance rechecks a held completion without another idle event. Assigned-verifier full acceptance and live measurement remain pending.
- [x] Step 5 code: quiet notices, queue-page question default, one model-visible run summary, new-only bounded child synthesis including visible SUCCESS/FAILED results. Full encoded envelope stays under 8,000 characters; delivery reserves included IDs while pending, acknowledges only delivered results, and releases permanent failures/expiry. Cost provenance observes actual provider dispatch independently of receipt/context/watchdog commit timing.
- [x] Step 6 code: app-server/exec cap, exemptions, selective retry, effective-window diagnostics for both transports (exec fallback records the spawned cap since the round-9 repair) and attempted read-only credit probe. Real loop/headless job/run IDs reach usage JSONL; persistent loops flush on termination and unavailable native metrics stay null. Separate helper-policy records preserve valid trial exposure. Billing data remains unavailable; live usage comparison and credit-premium conclusion stay open.
> Earlier journal sections moved to `2026-10-20-oct2-phaseA-safety-and-truth_plan_history_2fcf7a46ca2efb34add44ffb4c2dfd1db84369b9bc8c1e93de6b98368a2fc8f1_completed.md`.
## Verifier follow-up repairs (21 October, worker handoff)

- [x] Finding 1: stopped-verifier spawn restoration failures park as `worktree-error` instead of escaping with a reserved verification slot. Parking restores even when no verifier ID was published; roles and pending verdicts are cleared and late outcomes are inert.
- [x] Finding 2: boot recovery logs both the original inspection failure and a subsequent park/save failure, then continues with later items.
- [x] Finding 3: child-summary construction reserves only included IDs before delivery. Overlapping batches omit reserved children; confirmed delivery acknowledges them. Permanent send failure, synchronous initial/redelivery exceptions, and admission expiry/removal release the affected reservation; live suppressed/held redelivery retains it.
- [x] Finding 4: transient inspection failures retain the in-memory baseline and persist a restoration-pending marker in the existing item detail. Resume and landing controls restore before reattachment; after restart the original recorded checkpoint provides the baseline. Real temporary-Git tests preserve checker edits/commits while inspection fails, then remove them before work resumes. Resume rejects non-parked items before touching Git; successful Discard releases retained state.

The first fresh review returned FAIL for synchronous-redelivery and admission-eviction reservation leaks.
Both have RED/GREEN regressions, including the actual admission service with mocked persistence only.
The callback registry was extracted into `session-redelivery-handlers.ts` to keep admission service at
695 lines without raising a ceiling. No schema migration, dependency, manifest, test-runner, or lint-config change.

Current evidence lives under root `_scratch/queue-resume-2026-10-21/phasea-round1-followup-evidence/`.
Final worker domain replay: **49 files / 700 tests**, uncached, exit 0 (88.05 s). Both typechecks, lint, LOC, both builds and generator/IPC/contracts/exports checks exit 0; renderer retains its existing bundle-budget warning. Separate runtime consumer/child replay: **2 files / 11 tests**, exit 0. Second fresh scoped review: **VERDICT PASS**, no unresolved actionable findings, independently **6 files / 88 tests** and **2 files / 30 tests**, exit 0. All 12 reviewed follow-up paths and 167 retained/current seal paths match. Report: `report.md`; review: `fresh-review-final.md`; final receipts: `handoff-targeted-receipt.json`, `frozen-gate-receipts.json`, `handoff-static-receipts.json`; fingerprint evidence: `source-seal.json` and `review-source-match.json`. Historical RED and intermediate failures remain archived. Cleanup is recorded in `cleanup-receipt.json`. The assigned AIO verifier
still owns clean-install/full-suite acceptance; no worker full-suite run or whole-plan completion is claimed.

## Round-2 verifier remediation (21 October, worker handoff)

Scope: all three findings against retained checkpoint `8522d97b8`. No standalone spec is linked.

- [x] Finding 1: plain Git rollback failures retain the baseline and persisted retry marker, invalidate the
  stopped checker verdict, clear stopped IDs/roles and park `worktree-error` without checkpointing. Covers
  completion, Pause, direct parking and cancelled checker spawn. The equivalent boot-recovery bypass also
  parks ordinary rollback failures. Real index-lock tests cover committed/uncommitted checker changes,
  same-process/restarted Resume, continued refusal while locked and restoration once the lock clears.
  Legitimate worker edits without a pending checker rollback remain intact.
- [x] Finding 2: marker/error comes first in bounded parked detail. An oversized-detail regression rebuilds
  the flow and verifies actual restoration before Resume queues the item; the marker survives truncation.
- [x] Finding 3: native meaningful-stop readiness now follows SIGINT-handler installation. Five additional
  complete native-file runs pass 7/7 each; outcome assertions remain and clean exit also requires no signal.
  No adapter runtime, timeout, runner, dependency or suppression change.
- [x] Frozen worker verification: 47 files / 663 tests, uncached, exit 0 (97.04 s). Both typechecks, lint,
  LOC and both builds pass, as do alias/IPC generators and IPC/contracts/exports checks. Generated output
  is unchanged; renderer retains its existing 1.35 MB initial-bundle budget warning. Focused 3-file/81-test
  evidence overlaps the domain replay. Initial RED, Git-backoff fixture timeout, old Pause-state expectation
  failure and boot RED remain archived separately, not counted as passes.
- [x] Fresh-review finding F1: missing checkout no longer means restoration success. Parking/Hold retain
  the baseline/marker. Resume recreates the registered item checkout with `preserveCheckpoint: true`, then
  restores before work queues. Every intermediate persisted row keeps the original checkpoint, including
  after recreation and interrupted restoration. Boot recovery rejects a null saved path as well. Four
  missing-checkout cases and the null-path boot case reproduced before fixes; the original independent
  real-Git probe now passes. Same-process/restarted and interrupted restoration paths are tested.
- [x] Second fresh-review finding F1: missing-registration release is inside the verifier restoration
  error/finally boundary. A locked missing checkout now parks with its baseline/marker and clears stopped
  IDs/verdicts instead of escaping in `verifying`. Git locks are never overridden; Resume remains refused
  until the fixture owner releases its lock. Hold/Park refresh the persisted path after release. Ordinary
  worker release failures park without a false checker marker. Boot recovery and both checkpoint-recreation
  restart paths are covered. Four new locked-release cases reproduced RED before the correction; the focused
  queue replay passes 81 tests. Pause error details are also bounded to the IPC's 8,000-character limit,
  preserving the leading restart marker (separate RED/GREEN regression).
- [x] Third genuinely fresh completion-gate review: PASS for code handoff, no unresolved actionable findings. Independently 60 files / 730 tests, 2 new partial-rollback Git probes, both typechecks/lint/LOC/IPC/contracts/exports and both builds pass. All 168 source hashes match. Report: `handoff-fresh-review.md`. Both original independent probes also pass. Clean-install/full-suite acceptance remains reserved to the assigned AIO verifier and is not claimed by this worker.
- [x] Report/source seal/receipts written before cleanup. Removed 21,768 regenerated output/cache files and 50 already-archived runner originals; supplied dependencies and untouched pre-existing output remain. All 168 source hashes still match and diff-check exits 0. Receipt: `cleanup-receipt.json`.

Current evidence: ROOT `_scratch/queue-resume-2026-10-21/phasea-round2-rollback-evidence/`, including
`worker-report.md`, `source-seal.json`, `handoff-static-build-receipts.json`, `handoff-test-receipts.json`,
raw runner logs/JSON and historical failures. Source seal: 168 retained/current paths, aggregate SHA-256
`44042e2369b5ea86f93a40ab4ad8cde9189cd862c44cf44580c457d1504ed925`.

## Round-7 finding repairs (21 October, current worker handoff)

- [x] Finding 1: real locked missing-registration release reproduced the landed-cleanup throw. Cleanup now
  retains Git ownership and a visible refusal while clearing stopped session IDs; the real pump starts the
  next item. Writer-stop failures still retain live IDs. Fixture-owner unlock permits proof cleanup; the
  queue never overrides Git locks.
- [x] Finding 2: provenance is captured and consumed synchronously at provider completion before evidence
  drains. Delayed booking uses the frozen identity and cannot clear a newer dispatch. Interim usage peeks
  without consuming. Real manager/Codex/native-stdin/communication regressions cover later direct orchestration
  and lifecycle sends, overlapping queue sends and a held old completion crossing a new native write.
  Fresh review also reproduced terminal rejection without completion. The native-send wrapper now releases
  only its dispatched tag on rejection (including swallowed recovery paths), preserving newer tags and
  resident early-return sends. A second fresh review found direct overflow retries bypassing that wrapper;
  the retained dispatch now wraps its existing runInputRetry scope too, preserving guards/retry reasons.
  Third review then reproduced a late original rejection clearing a live event-owned retry's shared token,
  including lost attribution for its real successful usage. AsyncLocalStorage now scopes each attempt's capture;
  original/retry failure orders and actual Gemini success/failure are covered. All independent failures and
  repository REDs are retained. Fourth review found acknowledged Claude exit and ACP event-only failure;
  owned native error and resident exit now retire their token, while generation/restart changes invalidate
  stale tags. Paid failed completion identity and stateless per-turn exit ordering remain covered.
  Fifth review reproduced a lazy channel exit inheriting an earlier completed attempt's context; session
  exit now retires after current-adapter fencing independently of attempt context. Accepted ACP cancellation
  reproduced separately; terminal-idle acknowledgment releases only its own tag. Busy resident sends retain
  attribution. All REDs are preserved. Final worker replay and sixth fresh review PASS; no unresolved actionable finding.
- [x] Finding 3: reserving a verification slot does not itself create a rollback obligation. A new verification
  clears its previous verified-base receipt before guards; rollback still recognizes actual snapshots, checker
  IDs, the persisted pre-create baseline and pending restoration markers. Both pre-spawn refusals preserve
  legitimate worker files without claiming checker edits; real rollback/restart/lock regressions remain green.
- [x] Finding 4: initialization retains a bounded set of valid thread totals, then selects the actual resumed
  thread's baseline. Without a baseline, its first valid snapshot defines an unknown measurement boundary;
  historical tokens/counts/maxima are never booked. Real initializer RPC/notification tests cover reconnect,
  duplicates, unrelated threads, unavailable metrics and post-resume deltas. Fresh-thread/exec behavior remains.
- [x] Finding 5: generic Claude purpose evidence allows a bounded 1,000 ms booking-to-receipt gap (the audited
  first pair was 2 ms apart; DB booking precedes the synchronous attribution append). The fingerprinted start
  cutoff is unchanged. Fixtures protect the first per-turn row, still difference older cumulative rows and
  retain Copilot/Cursor separation, transactional backup and idempotency. No real-data write or checksum change.
- [x] Worker gates after all five fresh-review fixes and accepted-cancellation correction: uncached
  105 files / 1,292 tests, exit 0 (261.84 s); all eight native probe replays pass. Both typechecks, lint, LOC, both builds,
  alias/IPC generators and IPC/contracts/exports checks exit 0. Generated tracked output is unchanged; the
  existing renderer bundle-budget warning remains. First broad replay failed an unchanged retirement test's
  one-second checker-spawn wait before cleanup; its entire isolated file then passed 26/26 and the complete
  final selection passed with the documented two-fork cap and no concurrent builds. No timeout/assertion edit.
- [x] Sixth genuinely fresh retained-diff completion review with broad/security repo-health-audit escalation:
  PASS for code handoff only, no unresolved actionable findings. Independent 105 files / 1,292 tests, all eight
  prior native probes plus a new real busy-resident paid-turn/evidence-drain probe, all 11 gates and both
  post-probe builds exit 0. Every process exited; all 170 source hashes and HEAD/status match before/after.
  The extra probe's initial cumulative-cost fixture error is preserved and dispositioned; no assertion was
  weakened. Report: `fresh-session-review/report.md`. Assigned clean-install/full-suite acceptance remains open.
- [x] Report/seal/receipts finalized before cleanup: 21,775 generated files and 98 archived runner originals
  removed; supplied dependencies and two baseline cache files retained. All 170 source hashes match,
  diff-check exits 0, HEAD/branch unchanged and index empty. Exact paths: `cleanup-receipt.json`.

Evidence is at ROOT `_scratch/queue-resume-2026-10-21/phasea-round3-remediation-evidence/`: `worker-report.md`,
`source-seal.json`, `session-final-static-receipts.json`, `session-final-targeted-receipts.json`, raw logs/JSON and RED evidence.
The current seal covers 170 retained/current paths. No standalone spec exists. This section never closes Step 7's
original-report integration, Step 8's Phase B comparison, Step 14's explicit commit boundary, LT-707 restoration
or the existing live checks. No full worker suite, dependency installation, manual integration or rename.

## Post-merge retirement-control hook repair (21 October, worker handoff)

- [x] Investigated the resumed branch/log and inherited as-built notes; no standalone spec exists.
  Scope is the reported post-merge hook failure, not closure of the original pending requirements.
- [x] Reproduced the exact `entering` assertion failure by holding pre-promotion entry for 1,250 ms.
  The isolated original file passes 26/26, confirming that its default one-second `vi.waitFor` wait
  introduces a load-dependent setup deadline across real checkpoint/checker/landing Git operations.
- [x] Replaced the mock's boolean/poll with the existing deferred-promise pattern. Cancellation still
  begins only after promotion entry, while the promotion-release latch remains held. All assertions
  about paused state, failed worker stop, retained ownership, successful retry and unchanged landed
  commit remain. The diagnostic delay is removed from the handoff; no timeout or runtime change.
- [x] Controlled-delay RED/GREEN, normal focused file 26/26, both typechecks, lint and strict LOC pass.
  Read-only replay uses the existing `runHook('pre-commit')` commands and `runStagedTests` selector
  over `main...HEAD` plus the working repair: 1,037 files / 15,800 tests pass, 3 existing skips,
  exit 0 (220.43 s test duration). Only `git add` is omitted; no staging or commit is performed.
  This is the hook's related selection, not the assigned verifier's clean-install/full-suite gate.
- [x] Required alias/IPC/architecture generators run. Alias/IPC output is unchanged; architecture
  inventory now includes the inherited runtime-info channel and current source line counts.
  Its read-only `--check` passes. No manifest, lockfile, test runner, lint configuration or skip change.
- [x] Genuinely fresh scoped `task-completion-gate`: VERDICT PASS, no actionable findings;
  independently 26/26 affected tests and architecture consistency pass. This covers the repair and
  generated refresh only; it does not certify the inherited branch. Report/seal/receipts were written
  before cleanup; five archived runner originals removed. All 172 fingerprints still match, index
  empty, branch/HEAD unchanged and root plan still untracked. Supplied runtime/dependencies preserved.

Report, independent scoped review, 172-path source seal, raw RED/GREEN/hook logs, exit receipts and
cleanup receipt live at ROOT `_scratch/queue-resume-2026-10-21/phasea-postmerge-retirement-repair/`.
All original open dependencies and deferred live checks remain open. The coordinator owns any commit,
integration and completion rename; the assigned verifier still owns whole-retained-diff acceptance.

## Round-8 verifier remediation (24 October, worker handoff)

Scope: the assigned verifier's three round-8 findings against the retained branch. No standalone
spec is linked. The corrected once semantics (Step 12's "Once: this command once. …" meaning line)
were preserved throughout; only UI surfaces, registry records and the scheduled-usage seam changed.

- [x] Finding 1 (UI hints surfaces and records): reproduced all four check failures first. H2c —
  the Step 2 About card's second `title="…"` on `<app-settings-card>` is gone by renaming
  `SettingsCardComponent`'s `title` input to `heading` (the rule's prescribed remedy; doc comment
  records why it is never `title`) and updating all five call sites. Unreadable — the instance-row
  helper-count close wording is now statically measurable: `closeTooltip(helperCount)` carries only
  literals and its parameter (template `@let helperCount = closeHelperCount();` supplies the live
  count, the alias idiom `composer-toolbar.component.ts` already uses) and the count computation
  moved to `closeHelperCount`; rendered strings and the real-render spec are unchanged and the file
  is back to its recorded 3 unreadable hovers. Registry — `--tighten` dropped the four emptied H2c
  entries (decrease only), `--retire 5efd3e282d9ef9f9` retired the removed hour-allowance copy with
  a unique reason, and `--record-wording` recorded the replacement meaning line and the
  ". Choose whether to close its " helper fragment. `check:ui-hints` exits 0 (204 entries,
  4 retired) and `scripts/__tests__/ui-hints-baseline.spec.ts` passes (2/2; the pinned Close-session
  entries are untouched).
- [x] Finding 2 (scheduled Codex measurement): three probe-shaped tests went RED first —
  `applyInstanceSpawnPolicy` dropped `automationRunId`, and `CodexEphemeralUsageLog.begin()`'s
  `ephemeral || sessionKind === 'loop'` gate rejected durable automation sessions (they become
  `ephemeral: false` via `provider-session-durability.ts`). The policy's `runId` chain now forwards
  `metadata.automationRunId` after queue/loop ids (record "job or run id" requirement met by the run
  id; `jobId` stays the queue item), and the gate is "durable personal chats stay out; every machine
  thread is measured" — the existing `stays silent for durable chats` test is unchanged and passes,
  and loops/scheduled/queue/review threads keep or gain measurement rows with the existing
  resume-baseline handling. GREEN: 19/19 in the two touched specs; 64 files / 729 tests across the
  codex adapter directory, `codex-machine-usage-flow.spec.ts` and `adapter-factory-codex.spec.ts`;
  300 files / 3674 tests in `src/main/orchestration` + `src/main/automations`.
- [x] Finding 3 (architecture inventory): regenerated with `npm run generate:architecture` (the
  verifier's `settings.types.ts` 888→889 and `settings-control-policy.ts` 871→872 drift is exactly
  what the write updates); `npm run verify:architecture` exits 0. Alias/IPC generators leave no
  tracked change.
- [x] Gates: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`,
  `npm run build:main`, `npm run build:renderer`, `check:ui-hints`, `verify:architecture`,
  `verify:ipc`, `check:contracts`, `verify:exports` all exit 0 (renderer keeps its existing 1.47 MB
  initial-bundle budget warning). `build:main` refreshed the committed codex protocol snapshot for
  the installed codex-cli 0.164.0 — the generator's designed behaviour, identical to the round-8
  verifier's own `build-main.log` regeneration. Targeted replays also green: settings + instance-list
  51 files / 552 tests, instance-row + app-update-settings 36, user-action-request 25,
  ui-hints-baseline 2. Full suite and clean lockfile-exact install remain the assigned verifier's
  gates and are not claimed here.
- [x] Dispositioned, not mine: one broad-replay failure (`scripts/__tests__/dependency-compatibility.spec.ts`,
  `extraneous: toml-eslint-parser@1.0.3`) is a pre-existing install-tree artifact — the supplied
  `node_modules` comes from the root checkout whose uncommitted manifests add that package, while
  this branch's committed manifests do not (`npm ls` shows extraneous here, valid there; package
  files predate this session). No manifest, lock or dependency change was made; the assigned clean
  install gate produces a tree without it.

Report, source seal, command receipts and raw logs: ROOT
`_scratch/queue-resume-2026-10-24/phasea-round8-remediation/` (probe analysis in
`_scratch/queue-resume-2026-10-24/phasea-round8-fixes/`). This handoff claims no whole-plan
completion: Step 7's Phase B integration, Step 8's comparison, Step 14's commit boundary, LT-707
restoration and the deferred live checks all remain open.

## Round-9 verifier remediation (24 October, worker handoff)

Scope: the assigned verifier's one round-2 finding — Codex exec fallback published the catalogue
window instead of the configured 272,000-token machine cap (`codex-thread-policy.ts:41` emits the
cap without updating `effectiveContextWindow`, so `resolveContextWindow` at
`codex-cli-adapter.ts:95-98` fell back to the catalogue and `codex-exec-adapter.ts:398-403`
published it). No standalone spec is linked.

- [x] Reproduced first with probe-shaped tests driving a successful synthetic native exec through
  `execSendMessage` — the exact path of the verifier's `exec-window-probe.cjs`. RED: the exec
  `context` event reported `total: 200000` (unmodified registry), `cliConfig.effectiveContextWindow`
  stayed unset and `getCapabilities().contextWindow` showed the catalogue. Both the flow-level and
  the policy-level regressions failed before any source change; logs retained.
- [x] Fix: `codexExecContextWindowArgs` now records the emitted `model_context_window` cap as
  `config.effectiveContextWindow` — the same seam `logPolicy` fills after an accepted app-server
  thread request — and clears it when the session runs uncapped (chat, `planQueueLargeDocument`,
  `codexContextTuning: 'codex'`, or no cap resolved), so `resolveContextWindow` stops falling back
  to the stale catalogue and exec context diagnostics publish the effective machine window. The
  `CodexCliConfig.effectiveContextWindow` doc comment now covers both transports. No resolver,
  argv, policy-key, usage-log or app-server behaviour change.
- [x] Tests: new `codex-exec-context-window.spec.ts` pins argv, exec `context` totals,
  `getCapabilities().contextWindow` and `cliConfig.effectiveContextWindow` to 272,000 for a machine
  exec turn, and keeps a chat control on the catalogue window recording nothing.
  `codex-thread-policy.spec.ts` gains the recording contract for capped, chat, large-document and
  Codex-tuning cases. GREEN: 2 files / 16 tests.
- [x] Targeted replay: 57 files / 710 tests across `src/main/cli/adapters/codex/`,
  `codex-cli-adapter*.spec.ts`, `codex-exec-*.spec.ts`, `adapter-factory-codex.spec.ts` and
  `codex-machine-usage-flow.spec.ts`, exit 0. Gates `npx tsc --noEmit`, `npm run typecheck:spec`,
  `npm run lint`, `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run verify:ipc`,
  `npm run check:contracts`, `npm run verify:exports`, `npm run build:main` and
  `npm run build:renderer` all exit 0. No
  manifest, lockfile, generator, runtime, timeout or suppression change. Full suite and clean
  lockfile-exact install remain the assigned verifier's gates and are not claimed here.
- [x] Compiled verification with the verifier's own probe shape on `dist/main`: the corrected
  equality variant exits 0 reporting
  `{"argv":["-c","model_context_window=272000",...],"capabilities":272000,"contextTotals":[272000],"effectiveContextWindow":272000}`,
  and the verifier's original probe now exits 1 at its `assert.notEqual(contexts.at(-1).total, 272000)`
  bug assertion — the reproduced defect is gone.

Report, RED/GREEN logs, both probe variants with logs and command receipts: ROOT
`_scratch/queue-resume-2026-10-24/phasea-round9-exec-window-repair/`. This handoff claims no
whole-plan completion: Step 7's Phase B integration, Step 8's comparison, Step 14's commit boundary,
LT-707 restoration and the deferred live checks all remain open.

## Verifier round-1 remediation (26 October, worker handoff)

Scope: the independent verifier's four round-1 findings (round 1 of 3) against the retained tree at
`f6179c1b1` (the October base merge). No standalone spec is linked. All fixes are uncommitted in the
worktree for the coordinator's checkpoint; no commit, branch change, install/restart, real-data write
or completion rename.

- [x] Finding 1 — missing `deferredInputContexts` in session-manager fixtures. Reproduced first: the
  clean-tree replay of `instance-cross-session-pause.spec.ts` + `instance-input-provenance-dispatch.spec.ts`
  exited 1 with all five pause tests failing (`TypeError: Cannot read properties of undefined (reading
  'beginInput')` at `instance-manager.ts:1446`) plus the provenance case (`expected two snapshots,
  received one`). Two distinct causes. (a) The pause fixture builds its manager with
  `Object.create(InstanceManager.prototype)` and never initialized the new `deferredInputContexts` field;
  it now assigns a real `DeferredInputContexts` (the seam `instance-input-provenance-dispatch.spec.ts` and
  `opencode-native-command-runtime.spec.ts` already use), every pause/retry assertion unchanged.
  `opencode-command-catalog.spec.ts` and `instance-manager.close-all.spec.ts` never call
  `manager.sendInput` and needed nothing. (b) The provenance expectation predated the October base's
  deferred-commit boundary (`instance-communication.ts`'s `deferredDispatch` now includes
  `isAutomaticInstanceInput`): an automatic turn commits its admission and checkpoint at its own provider
  dispatch, not at enqueue. The test still pins the human turn's ordinary early commit (snapshot/admission
  x1 while the queue notice waits, dispatched array unchanged) and now also pins that the waiting
  automatic turn has admitted/checkpointed nothing until its dispatch, then commits exactly once (x2 after
  release). Pause/retry/provenance assertions preserved or strengthened; GREEN 5/5 pause, 8/8 provenance.

- [x] Finding 2 — foreign active documents blocked landing. The branch's committed diff modified
  `docs/plans/2026-10-14-local-model-plan-execute-ab_plan.md` and `..._plan_livetest.md` (the
  LT-707 to LT-708 renumbering), which `plan-queue-squash.ts`'s `stagedActiveDocuments` refuses (no
  standing-register marker). The July follow-up's 24 Oct landing fix is the precedent: `git checkout
  main --` both paths in this worktree so they are byte-exact `main` text. The needed correction is not
  lost: it lives in the register's LT-708 numbering note (adopted with finding 4 — "the local-model plan
  and its live-test doc are repointed at LT-708 in their root-checkout working copies... any LT-707
  reference still in their committed text means this LT-708 entry") and in the local-model campaign's
  root-checkout working copies, which that campaign lands itself. Confirmed `git diff --name-only main
  -- docs/plans` (worktree and staged index) lists only `livetest-remediation-register.md`
  (standing-register exempt); the committed three-dot form agrees once the coordinator checkpoints the
  revert, exactly as the follow-up plan recorded. The guard was not weakened.

- [x] Finding 3 — delivered cross-session messages consumed late human retrieval. The verifier's runtime
  probe seeded a late human context and called `DeferredInputContexts.beginInput` with
  `{crossSessionSourceId:'helper-fixture'}`: `isAutomaticInstanceInput` classified the options as
  automatic yet the block was attached, because `beginInput`'s own predicate, `buildInputContexts`'s skip
  gate and the later-turn-reminder gate each hand-checked only some flags. All three now apply the
  existing `isAutomaticInstanceInput` classification (the manager passes the full options to retrieval;
  the reminder gate checks the same classification), so a delivered message from another agent never
  reads or retains retrieval and invalidates even unresolved retrieval for the next human input.
  Regressions use the real `CrossSessionMessagingService.sendMessage` option shape: `instance-input-contexts.spec.ts`
  (helper level — no retrieval for the cross-session options; a late human result is never attached to a
  delivered message, before or after it settles; a machine turn retains nothing) and
  `instance-manager-context-deadline.spec.ts` (manager level — the cross-session options join the
  `skips retrieval and reminders for machine input` cases, and both cross-session variants of
  `late retrieval is eligible only for the immediately following human input`). The gates now also skip
  retrieval/reminders for `autoContinuation` turns — the machine-authored class the Step 8 title covers
  and `beginInput` already treated as non-human; no existing test pinned retrieval or reminders for
  continuations. Green: deadline spec 26/26, input-contexts 7/7.

- [x] Finding 4 — LT-707 restoration was an unintegrated code dependency. Not reimplemented here: the
  July follow-up's completed work is integrated verbatim from its owning queue branch
  `queue/2026-07-19-livetest-failure-re-9dc40b` @ `899ca610b` (based on this branch's exact merge-base
  `d21fdce4b`, so its diff is its plan-owned changes and nothing else): `cost-entries-a0-restore.ts` +
  fixture regressions, the `cost:history-restore-*` IPC channels (trusted-sender gated, explicit user
  action only, never at startup), preload domain, shared restore types, the Costs-page restoration card
  with read-only `CostTracker.reloadFromDatabase` and memory-only spend preservation, the LT-707 register
  entry (a superset of this branch's register wording, adopted wholesale — including the LT-708 numbering
  note that clears finding 2), and that plan's test-environment fixes (dependency-resolution manifest
  comparison, SEA capability guard, finality fixture writes, PID-receipt parsing). Overlap handling:
  `packages/contracts/src/channels/infrastructure.channels.ts` takes the union (their three restore
  channels plus this branch's `APP_GET_RUNTIME_INFO`), and `src/preload/generated/channels.ts` +
  `docs/generated/architecture-inventory.json` were regenerated (`generate:ipc` reports 1,216 channels
  including the three restores; `verify:architecture` passes on the staged tree). Re-verified here on
  this tree: the owning work's fixture suites (restore module + handlers + tracker 55/55; cost
  components 57/57; dependency/SEA/process-fixture/worker-diagnostics 94/94;
  `default-loop-native-finality` 8/8 — the verifier's three flaky full-run failures and the round-8
  `dependency-compatibility` install artifact are covered by the adopted fixes) plus the whole cost/IPC
  surface (125 files / 1,639 tests). Landing note (the Step 7 adoption pattern): the owning item lands
  the same content, identical files merge cleanly whichever lands second, the non-overlapping channel
  hunks merge cleanly, and its own independent verification and landing remain owed on its item.

- [x] Gates: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`,
  `npm run check:ui-hints`, `npm run build:main`, `npm run build:renderer`, `generate:aliases`,
  `generate:ipc`, `generate:architecture`, `verify:architecture`, `verify:ipc`, `check:contracts` and
  `verify:exports` all exit 0 (renderer keeps its pre-existing initial-bundle budget warning). Targeted
  replays, uncached: instance domain 209 files / 3,325 tests; core/system + ipc 125 / 1,639; renderer
  cost + preload + scripts + fixtures + worker-agent 150 / 1,542; session 54 / 571; orchestration +
  automations 312 / 3,751; global-pause + renderer-integration 9 / 183 — all exit 0. The full suite and
  the clean lockfile-exact install remain the assigned verifier's gates and are not claimed here.

Report, source seal, command receipts and raw logs: ROOT
`_scratch/queue-resume-2026-10-26/phasea-round1-verifier-remediation/`. This handoff claims no
whole-plan completion: Step 7's week-long comparison and Phase B reconciliation, Step 8's post-landing
re-confirmation, Step 14's commit boundary, LT-707's live restoration run by James, the owning July
item's landing reconciliation and the deferred live checks all remain open.

## Final verification

```bash
npx tsc --noEmit
npm run typecheck:spec
npm run lint
npm run check:ts-max-loc
npm run build:main
npm run build:renderer
# Full repository suite: independent verifier only under queue-worker instructions
npm run test:quiet
```

Historical round-4 frozen worker results: uncached **65 files / 816 tests**, exit 0, 125.16 seconds, zero failed/pending/todo.
Separate queue-domain replay: **41 files / 596 tests**, exit 0; selections overlap and are not added together.
Both typechecks, lint, LOC, both builds, generators and IPC/contracts/exports checks all exit 0. Renderer
retains the existing bundle-budget warning. Earlier type-only and pre-freeze landing-regression failures,
plus an evidence-archival parser error, are preserved separately rather than represented as passing gates.

Historical round-4 independent `task-completion-gate` review, including broad/security `repo-health-audit` escalation:
**VERDICT: PASS for code handoff only**, no unresolved actionable findings. Independently replayed **57 files /
658 tests**, both typechecks, lint, LOC and both builds, all exit 0. All **163** retained/working/new-source
fingerprints match aggregate SHA-256 `424ea9585d913898ca6642d193473b44d3f5b4f34c06ada77643b7ff203facdb`.
Exact report, raw logs/JSON, exit receipts and seals are archived under root
`_scratch/queue-resume-2026-10-21/phasea-round4-remediation-evidence/` and described in
[history](2026-10-20-oct2-phaseA-safety-and-truth_plan_history_2fcf7a46ca2efb34add44ffb4c2dfd1db84369b9bc8c1e93de6b98368a2fc8f1_completed.md).

This scoped PASS does not certify clean installation, full-suite/current assigned-verifier acceptance,
installed behavior, LT-707 restoration or whole-plan completion. No restart requested. The assigned verifier
must perform the current canonical/full/clean-install gates in this exact registered checkout as instructed above.

## Live checks

Pending checks and exact steps are in [the live-test document](2026-10-20-oct2-phaseA-safety-and-truth_livetest.md):
installed build and LT-707 recovery; one-day accounting/parent delivery; one-week checker/trial outcomes; provider usage
and billing availability; Windows close-dialog verification. None is claimed passed by headless builds.

## Finishing

Queue-worker instruction overrides the original finish procedure: leave this plan and history under their active names,
untracked in the root checkout. Do not commit, stage, install/restart, manually integrate branches, or rename `_completed`.
AIO's independent verifier owns the full repository suite and final completion gate; the coordinator owns integration and
completion renames. Step 7's Phase B dependency and LT-707 existing-history recovery remain explicit open requirements.

> Plan Queue history: `queue/2026-10-20-oct2-phasea-safety-d0099e` — retained checkpoint `2300ada43`, previously parked as verifier-unreliable; resumed 21 October without a new branch or worktree.



## Coordinator: verified checkpoint blocked by overlapping root edits (21 October)

The actual assigned Cursor checker recorded **PASS**, no findings, `documentComplete: false`,
for retained checkpoint `bc8c0f40431014cc95d7c7db3afadda601b02034` after the hook-test synchronization repair.
Its tool verdict records exit 0 for lockfile-exact clean installation, native initialization and
all seven canonical gates. Full suite: **2,724 files / 34,621 passed / 0 failed / 8 unchanged skips**.
Current full raw runner output/JSON and native terminal exit 0 are retained separately from the old
`a656f3b58` evidence. Separate current install/static raw logs were not located; the actual assigned
verdict retains their exit receipts. Do not substitute the older archive for current raw evidence.

AIO subsequently parked the item as **land-blocked**, retaining the PASS. Its exact refusal:
`Couldn't merge src/main/instance/instance-manager.ts: only Markdown documents can be merged with your edits. Overlapping paths: docs/plans/livetest-remediation-register.md, src/main/instance/instance-manager.ts.`
Main remains `86970a6b97c11fe0b9aeb462fa18063c0332cd01`; nothing landed. The seven concurrent
account-handoff source/test files match the original custody hashes. Their ownership/scope remains
with James to resolve; no stash, reset, manual commit/merge, force landing or unchanged retry.
The supported control inventory includes retry-landing but provides no safe overlap-resolution action.

Evidence: root `_scratch/queue-resume-2026-10-21/phasea-hookrepair-cursor-full-verdict.json`,
`phasea-bc8-final-landing-status.json`, `phasea-cursor-bc8c0f404-verifier-evidence/`, and
`coordinator-current-state.json`. The queue run ended with 0 landed, 15 parked and 5 skipped;
that run status does not complete the plans. Phase B integration, packaging/restart and dependent
original work remain pending. Keep this plan/history active and untracked.

## Coordinator merge conflict resolution (23 October, worker handoff)

- [x] Read the retained as-built notes, branch history, base diff and both parent inventories.
  No standalone spec is linked. Scope is the reported inventory conflict only.
- [x] Reproduced the failing inventory consistency check. Regenerated the inventory with the
  existing generator against the merged index and staged only that resolved artifact. Both
  conflict regions and duplicate rows from the text merge are gone. All 1,203 parent channels
  survive; an independent calculation over 7,621 indexed files matches all 331 large-file rows.
- [x] Alias/IPC regeneration produces no further tracked changes. Three focused files / 39 tests,
  architecture verification, application/Electron typechecks, lint and strict LOC exit 0.
  Both working/index diff checks pass; no unmerged entries remain. HEAD and MERGE_HEAD are
  unchanged, and every index entry outside the inventory matches the pre-resolution snapshot.
- [x] Spec typecheck TS2493 (fixed 24 October, see the repair section below): the mocks in
  `src/main/storage/low-disk-space-watcher.spec.ts` and `src/main/storage/scratch-sweep-scheduler.spec.ts`
  now declare typed `NotificationInput` parameters (the same fix main carries via oct2-housekeeping;
  both files are byte-identical to main's tip blobs) and `npm run typecheck:spec` exits 0.
- [x] Report, semantic seal, raw logs/JSON and actual exit receipts retained at ROOT
  `_scratch/queue-resume-2026-10-23/phasea-inventory-merge-resolution/` before cleanup.
  Removed the two archived runner originals. No runtime/dependency install, compile tree,
  source copy, full-suite run or browser step was created. Supplied dependencies and the
  pre-existing Vitest cache remain. No fresh whole-branch independent acceptance is claimed.

The merge remains open for the coordinator. This handoff neither commits/aborts it nor closes
the plan, Phase B dependencies, LT-707 restoration or existing deferred live checks.

## Spec-typecheck and flaky-wait repair (24 October, worker handoff)

The coordinator's merge is now finished on the branch as merge commit `599719575`
("Plan queue checkpoint: round 3 work", parents `bc8c0f404` + `1ee52cbd8`); the 23 October
"merge remains open" note above is the historical record of that handoff.

- [x] Reproduced the three TS2493 sites first (`npm run typecheck:spec` exit 2:
  `low-disk-space-watcher.spec.ts:64`, `:70`, `scratch-sweep-scheduler.spec.ts:111`), root cause
  zero-parameter `vi.fn` mocks indexed as `mock.calls[n]![0]`. The mocks now declare typed
  `NotificationInput` parameters — the same fix the aio-tidies plan records and main carries via
  oct2-housekeeping; both files are byte-identical to main's tip blobs. No assertion changed and
  `npm run typecheck:spec` exits 0.
- [x] Reproduced the round-3 flaky wait's source and repaired it the same way as the sibling wait
  at `plan-queue-retirement-control.spec.ts:506-524`: `normalPassLanding` no longer polls
  `verifierInstanceId` through `vi.waitFor`'s default one-second deadline across real Git
  checkpoint/spawn work. A passthrough `store.upsertItem` spy releases a deferred at the verifier
  publication write (the save at `plan-queue-item-flow.ts:431`, synchronously visible to
  `store.getItem`), then the original assertion runs unconditionally. No production timing,
  assertion semantics or test timeout changed; the shared helper's six call sites (nine tests) all pass.
- [x] Targeted tests and fast static checks: storage specs 13/13, retirement-control 26/26 twice
  (64.8 s and 26.1 s — the spread shows the load sensitivity the one-second deadline was exposed
  to), `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint` and `npm run check:ts-max-loc`
  exit 0; alias/IPC/architecture generators leave no tracked change. Full suite, clean-install
  and build gates remain the assigned verifier's acceptance and are not claimed here. No commit,
  staging, branch change, install/restart or completion rename.

Evidence: ROOT `_scratch/queue-resume-2026-10-24/phasea-ts2493-flake-repair/` — `worker-report.md`,
`command-receipts.json`, raw gate/test logs, `source-seal.txt` and `blob-match-vs-main.txt`.
No standalone spec is linked. Steps 7/8's Phase B dependencies, Step 14's commit boundary,
LT-707 restoration and the deferred live checks remain open.

## Step 7/8 integration checks (24 October, worker handoff)

Scope: the 23 Oct coordinator handoff's finding 2 ("finish those integration checks"), finding 1's
disposition, and a Step 14 revalidation. No standalone spec is linked. Worktree HEAD `8bf43b574`;
one file changed (`scripts/__tests__/codex-helper-checker-pass-rates.spec.ts`, +60 lines).

- [x] **Step 7 integration check.** Four contract tests pin `summarizeCheckerPassRates` to the rows
  `codex-helper-trial-report.mjs` actually produces and consumes: `parsePolicyLog` rows from both
  writer eras (pre-rebuild numeric `at`/hashed `armKey`/`control`↔`full` and `candidate`↔`off`;
  rebuilt string `at`/raw `armKey`/`off`↔`full`) and `plan_queue_items` rows with the `verdict_json`
  blob. They pin era-verbatim joins, exclusion of an item spanning both eras (the rebuild flips
  which hash parity gets which arm name, so names must never be mapped — level is the ground truth),
  verdict-only counting (`documentComplete: false` code-integration PASS counts), and non-policy
  record rows ignored. Teeth shown: a wrong-polarity arm-name bucketing mutation fails 5/7; after
  reverting, 7/7 green and the companion is byte-identical. No companion change was needed.
- [x] **Step 7 remaining seam, recorded.** The only Step 7 work left is one call inside
  `scripts/codex-helper-trial-report.mjs`, which exists only on the Phase 1 queue branch (still in
  verifier remediation at `4a3cd3`); it is absent from this tree, main `2b949b0df` and the Phase B
  branch (`dependency-receipt.json`). Transplanting it would collide with Phase B Step 8 item 1's
  landing. At that landing: add `verdict_json` to the report's
  `SELECT id, state, round, created_at, updated_at FROM plan_queue_items` (`:1620`), call
  `summarizeCheckerPassRates(items, logEntries)` with the same window slice the comparison uses,
  and publish the two arm rates beside the per-arm plan-queue aggregate (import the companion via
  the report's own `.mjs` + `.d.mts` convention, or port the ~30-line summarizer into the report).
  Note for the integrator: the report's own arm aggregates deliberately exclude pre-rebuild-arm
  threads as legacy, while the companion's level bucketing counts them — the pass-rate section
  covers more items than the arm aggregates by design and should say so.
- [x] **Step 8 check** recorded in Step 8 item 3 above, against the Phase 3 branch's implementation;
  the four rules cover the code-index carrier with two minor caveats (wrapper tokens outside the
  cap; unparseable entries fall back to all-or-nothing de-dup). Layering with this tree's machine
  input and late-result rules must survive the merge.
- [x] **LT-707 (finding 1) referenced, not reimplemented.** Read-only against the July follow-up's
  `cost-entries-a0-restore.ts` (uncommitted in `queue/2026-07-19-livetest-failure-re-ffb4df`): it
  resolves the same install boundary `1792222279000` from the first purpose receipt and reads the
  12-column `cost_entries_a0_backup` this branch's repair writes — compatible per source. Re-verify
  after that item lands.
- [x] **Step 14 revalidated read-only:** 69 of the recorded 70 paths remain tracked, on disk and
  active; `docs/plans/2026-10-10-oct-phase0-confirmed-fixes_plan.md` is untracked and gone from disk
  and is dropped from the list. No index writes; `git rm --cached` still waits for James's commit
  request.
- [x] **Gates:** `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`,
  `npm run check:ts-max-loc`, `npm run verify:architecture` and the targeted companion spec
  (7/7, twice) all exit 0. Full suite, clean install and builds remain the assigned verifier's
  gates (no main/renderer source changed). Read-only data access only
  (`sqlite3 -readonly`, file reads): the 24 Oct companion run shows off 25/18/8 (58.1%) vs full
  20/15/12 (57.1%), 382 unassigned — evidence gathering, not the required week.

Evidence: ROOT `_scratch/queue-resume-2026-10-24/phasea-step7-8-integration-checks/` —
`worker-report.md`, `command-receipts.json`, `dependency-receipt.json`, `source-seal.txt`,
`policy-log-arm-level-distribution.json`, `companion-cli-output.json`,
`code-entry-pattern-probe.txt`, `step14-revalidated-69-paths.txt` and RED/GREEN test logs.
This handoff claims no whole-plan completion: the Step 7 report wiring, Step 7's week-long
comparison, Step 8's post-landing re-confirmation, Step 14's commit boundary, LT-707 restoration
and the deferred live checks remain open. Custody note: these documents became tracked on main at
coordinator checkpoint `2b949b0df` although the Finishing section asks for their active names to
stay untracked — flagged for the coordinator, not altered here; this round's document edits are
left uncommitted in the root checkout.

## Round-1 verifier remediation (25 October, worker handoff)

Scope: the assigned verifier's four round-1 findings against the retained branch. No standalone
spec is linked. All work is in the worktree, staged for the coordinator (staging only: the
architecture generator reads git index blobs, so generated sizes must come from staged content —
the Phase 1 branch's own round-7 note documents the same requirement); no commit, branch change,
install/restart or completion rename.

- [x] **Finding 1 (architecture inventory out of date).** Reproduced: `npm run verify:architecture`
  exited 1 ("Architecture inventory is out of date") on a clean tree — the committed inventory was
  generated from an earlier index state (332 large-file rows vs 339 indexed; `settings.types.ts`
  889 vs 890, `settings-control-policy.ts` 872 vs 873, `instance-communication.ts` 2546 vs 2543).
  Regenerated with `npm run generate:architecture` against the staged index after the other fixes;
  the diff now records the indexed counts and the seven additional large files that had crossed the
  800-line threshold. `npm run verify:architecture` exits 0. `generate:ipc` is idempotent
  (no tracked change).
- [x] **Finding 2 (ceiling raise reverted; wiring extracted).** The round's merge had raised
  `codex-app-server-adapter.ts`'s allowlist 704 → 759 to cover the merged ephemeral-usage binding
  lines (759 > 704+50). The allowlist is back at **704, never raised**, and the file is down to
  **730 lines**: idle native usage notification accounting (`seedIdleUsage` + `handleIdleUsage`,
  verbatim) moved to the new `src/main/cli/adapters/codex/codex-idle-usage-tracking.ts`
  (`CodexIdleUsageTracker`, the `CodexEphemeralUsageLog` collaborator idiom, host-config
  constructor like `sendCodexAppServerMessage`). Call sites in `codex-app-server-adapter.ts` and
  `codex-app-server-notification-adapter.ts` now use the tracker; behaviour unchanged. Targeted
  tests: `src/main/cli` + both scripts specs **288 files / 3,376 tests**, exit 0, including every
  `handleIdleAppServerNotification` usage/app-server/background-work/provider-turns suite.
- [x] **Finding 3 (checker pass rates wired into the helper-trial report).** `summarizeCheckerPassRates`
  is now called from the trial report: `scripts/codex-helper-trial-report.mjs` and its `.d.mts` are
  adopted **verbatim** from the Phase 1 queue branch tip `6af92678b`
  (`queue/2026-10-10-oct-phase1-token-le-4a3cd3`, in verifier remediation), plus the recorded seam:
  `verdict_json` added to the report's `SELECT id, state, round, created_at, updated_at,
  verdict_json FROM plan_queue_items`; `summarizeCheckerPassRates(items, logEntries)` called in
  `runReport` on the comparison's own window slice; `checkerPassRates` published in the JSON data
  beside `planQueueArms` and rendered as "Checker pass rates (off vs full), latest verdict per
  item" after the plan-queue table, with the required coverage note (level bucketing counts
  pre-rebuild-arm threads the arm aggregates exclude as legacy, so the pass-rate view covers more
  items by design). The report is plain-node ESM (node builtins only), so the ~30-line summarizer
  is ported into it (the seam's second option) and parity with the companion is pinned by
  `scripts/__tests__/codex-helper-trial-report-pass-rates.spec.ts`: three parity cases run both
  implementations over identical writer-era/mixed/verdict-only/non-policy fixtures and an
  end-to-end CLI case builds a real policy log + `loop-mode.db`/`state_5.sqlite` fixture and
  asserts the rendered and JSON arm rates. Teeth: a wrong-polarity mutation of the port fails 4/4
  (RED `pass-rates-red-mutation.log`, GREEN `pass-rates-green.log`). **Phase 1 landing
  reconciliation:** at Phase B Step 8 item 1 the base sync will surface an add/add on this path;
  the landing worker must keep the pass-rate section (the base-branch behaviour) when reconciling
  with Phase 1's own copy. Adoption rationale: the verifier classified the wiring as implementation
  work that cannot defer, the file exists nowhere else in the repository, and Decision 13(a) needs
  the integrated report for the week-long comparison.
- [x] **Finding 4 (LT-707 register link).** The register's LT-707 detail linked
  `2026-07-19-livetest-failure-remediation_plan.md#lt-707`, which exists in no checkout (the July
  campaign closed as `..._plan_completed.md` and has no LT-707 section). The entry now points at
  its actual owning implementation-status section: the active
  [remediation follow-up plan](2026-07-19-livetest-failure-remediation-followup_plan.md)'s `## LT-707`.
- [x] Gates: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`,
  `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run build:main`,
  `npm run build:renderer`, `npm run verify:architecture`, `npm run verify:ipc`,
  `npm run check:contracts`, `npm run verify:exports` all exit 0. Full suite and
  clean lockfile-exact install remain the assigned verifier's gates and are not claimed here.

Report, RED/GREEN logs, command receipts and source seal: ROOT
`_scratch/queue-resume-2026-10-25/phasea-round1-fixes/`. This handoff claims no whole-plan
completion: Step 7's week-long comparison and Decision 13(a) migration, Step 8's post-landing
re-confirmation, Step 14's commit boundary, LT-707 restoration, the report's Phase 1 landing
reconciliation and the deferred live checks all remain open.

## Round-1 follow-up (25 October, worker resume): A1 window-boundary fix

Scope: post-checkpoint verification of the round-1 fixes and the fresh-review advisory they drew.
No standalone spec is linked. Three files changed in the worktree (uncommitted, for the coordinator):
`scripts/codex-helper-trial-report.mjs`, `scripts/codex-helper-trial-report.d.mts`,
`scripts/__tests__/codex-helper-trial-report-pass-rates.spec.ts`.

- [x] **Round-1 claims re-verified against source before anything else.** The adopted report differs
  from Phase 1 tip `6af92678b` only by the recorded seam (62 diff lines); the `.d.mts` likewise; the
  companion is unchanged; the LT-707 link target exists; the LOC entry is 704 with the adapter at
  730 lines. Targeted tests and all eleven static/build gates re-run green on the checkpointed tree.
- [x] **A1 (fresh-review advisory, treated as actionable) fixed.** The pass-rate call site summarised
  the raw `plan_queue_items` slice, so with a past `--until` an item settled AFTER `--until` still
  counted its verdict — contradicting `aggregatePlanQueue` (it reports those as `settledAfterWindow`,
  neither decided nor unknown) and the recorded seam ("the comparison's window slice"); the e2e
  fixture had pinned the wrong behaviour. The call site now drops an item only under exactly the
  aggregate's skip rule (`FINISHED_STATES.has(state) && nonNegative(updated_at) && updated_at >=
  options.untilMs`); rows without usable timestamps are never dropped and bucket by verdict. The
  exported `summarizeCheckerPassRates` body is byte-unchanged (companion parity preserved). The e2e
  moves its counted items inside the window and adds a `late-settled` boundary case (in-window
  exposure, PASS, settled after `--until`) asserting the exclusion and the cross-table match with
  `settledAfterWindowItems`. RED (`expected { passed: 2 } to deeply equal { passed: 1 }`) then GREEN.
- [x] **Fresh completion-gate cycle closed.** Review 1 (whole round-1 fix diff): PASS with advisory A1.
  Review 2 (the A1 delta): PASS with one low doc-wording nit ("stay visible as unknown" overstated the
  verdict bucketing) — wording corrected in the `.d.mts` field doc and the call-site comment. Review 3:
  **PASS, no unresolved actionable findings**. Reports verbatim in `phasea-a1-window-fix/`.
- [x] **Safe partial revalidations of the open items.** Step 14 read-only: 66 active tracked paths now
  (69 on 24 Oct; three renamed `_completed` elsewhere since) — list in the round's evidence; no index
  writes. Step 8: no Phase 3 drift in `turn-injection-policy.ts`/`context-engine.ts` since 24 Oct, so
  the recorded pre-landing comparison stands. LT-707: `cost-entries-a0-restore.ts` still only on
  `queue/2026-07-19-livetest-failure-re-ffb4df`; the post-landing re-verify is not yet owed.
- [x] Gates after the fix: both scripts specs (2 files / 11 tests), `npx tsc --noEmit`,
  `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`, `npm run check:ui-hints`,
  `npm run verify:architecture`, `npm run verify:ipc`, `npm run check:contracts`,
  `npm run verify:exports`, `npm run build:main`, `npm run build:renderer` all exit 0 (renderer keeps
  its pre-existing 1.48 MB initial-bundle budget warning). Full suite and clean lockfile-exact install
  remain the assigned verifier's gates and are not claimed here.

Report, command receipts, source seal, RED/GREEN logs and the three review reports: ROOT
`_scratch/queue-resume-2026-10-25/phasea-a1-window-fix/`. This handoff claims no whole-plan
completion: Step 7's week-long comparison and Decision 13(a) migration, Step 8's post-landing
re-confirmation, Step 14's commit boundary, LT-707 restoration, the report's Phase 1 landing
reconciliation and the deferred live checks all remain open.

## Round-2 verifier remediation (25 October): checker pass-rate writer-era population

Scope: the assigned verifier's one round-2 finding (high, confidence 100) against the integrated
checker pass-rate report. No standalone spec is linked. Three files changed in the worktree
(uncommitted, for the coordinator): `scripts/codex-helper-trial-report.mjs`,
`scripts/codex-helper-trial-report.d.mts`, `scripts/__tests__/codex-helper-trial-report-pass-rates.spec.ts`.

- [x] **Finding reproduced first.** `summarizeCheckerPassRates` received the `logEntries` slice
  after `runReport`'s pre-existing-thread filter, which drops every `legacyFormat` thread — and
  `parsePolicyLog` marks a row legacy for a numeric `at` OR `control`/`candidate` arm, while the
  production writer (`session-policy-log.ts:27`) always emits `at: Date.now()` and a sha256-hashed
  `armKey`. Every production row was therefore removed before the calculation; real data showed
  everything unassigned, and a mixed-era item lost its legacy-side exposure so the mixed guard
  never fired. A new real-CLI e2e (production-shaped rows: numeric `at`, `arm:'candidate'|'control'`,
  hashed keys, plus a mixed-era pair) went RED exactly as the verifier's fixtures predicted
  (`expected { passed: +0 } to deeply equal { passed: 1 }`).
- [x] **Fix.** The call site now feeds the calculation `policyHistory.filter((entry) => entry.atMs >=
  options.sinceMs)` — every in-window policy row of BOTH writer eras, matching the companion CLI's
  policy population. The arm aggregates keep `logEntries` (their pre-existing-thread exclusion is
  deliberate and documented); the settled-after-window item exclusion (A1) is preserved; the
  exported `summarizeCheckerPassRates` body is byte-identical to HEAD (companion parity intact).
  GREEN: 2 files / 12 tests. The verifier's own reproduction script, run from a temp copy so its
  evidence stays untouched, now reports `reproducedBug: false` with its expected values
  (current-writer off PASS → `off.passed=1/unassigned=0`; mixed-era → `excludedMixed=1`).
- [x] **Fresh completion-gate review: PASS.** One low advisory (two unreachable reader edge
  divergences vs the companion: any `*.jsonl` vs the writer's date-named files, and explicit
  `recordType: null`) and two doc nuances — all resolved as prescribed: `parsePolicyLog` now reads
  only date-named `YYYY-MM-DD.jsonl` files and treats explicit `recordType: null` as non-policy
  (exact companion parity; no fixture writes non-date policy files), and the `.d.mts` wording cites
  `aggregatePlanQueue`'s `settledAfterWindow` rule rather than the attribution-filtered array.
  Re-verified after those edits; the verifier's probes still show the bug gone.
- [x] Gates: both scripts specs (2 files / 12 tests), `npx tsc --noEmit`, `npm run typecheck:spec`,
  `npm run lint`, `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run verify:architecture`,
  `npm run verify:ipc`, `npm run check:contracts`, `npm run verify:exports`, `npm run build:main`,
  `npm run build:renderer` all exit 0 (renderer keeps its pre-existing 1.48 MB initial-bundle budget
  warning). Full suite and clean lockfile-exact install remain the assigned verifier's gates and are
  not claimed here.

Report, command receipts, source seal, RED/GREEN logs, the verifier's probe re-runs and the fresh
review: ROOT `_scratch/queue-resume-2026-10-25/phasea-round2-era-population-fix/`. This handoff
claims no whole-plan completion: Step 7's week-long comparison and Decision 13(a) migration, Step
8's post-landing re-confirmation, Step 14's commit boundary, LT-707 restoration, the report's Phase
1 landing reconciliation and the deferred live checks all remain open.

> Plan Queue parked work: `queue/2026-10-20-oct2-phasea-safety-d0099e` — 12 commit(s), reason: round-limit.

## Round-3 verifier remediation (25 October): post-cutoff verdicts on still-active rows

Scope: the assigned verifier's round-3 review (independent, `phasea-independent-round3-review/`)
returned FAIL with one finding (medium, confidence 100) after its Gate 0 executed the
lockfile-exact clean install and full suite (2,777 files / 35,271 tests, exit 0) against the
retained tree. No standalone spec is linked. Three files changed in the worktree (uncommitted,
for the coordinator): `scripts/codex-helper-trial-report.mjs`,
`scripts/codex-helper-trial-report.d.mts`,
`scripts/__tests__/codex-helper-trial-report-pass-rates.spec.ts`.

- [x] **Finding reproduced first.** The pass-rate call site time-fenced only FINISHED rows, so a
  verdict written after `--until` on a still-`fixing`/`landing` row counted — although
  `finishVerification` (`plan-queue-item-flow.ts:525,535-553`) stores the verdict as the write
  that moves the item to `landing`/`fixing`, making the post-cutoff write potentially BE the
  post-cutoff verdict, and `aggregatePlanQueue` simultaneously lists the item as in flight. The
  verifier's own probe (run from a /tmp copy so its evidence stays untouched) exits 1 on this
  tree with `off.failed=1` for the `fixing` fixture; a new real-CLI boundary case fails RED
  (`expected { passed: +0, failed: 2 } to deeply equal { passed: +0, failed: 1 }`).
- [x] **Fix.** A still-active row last written at/after `--until` keeps its place but withholds
  its verdict: the row buckets as **unknown — never a pass** (the reviewer's "conservatively
  exclude or mark unverifiable future active-row verdicts"; unknown outcomes stay visible per
  arm as the live-test document requires). Rows last written before the cutoff bucket by their
  as-of-cutoff verdict (an in-window FAIL on a `fixing` item and an in-window PASS on a
  `landing` item count exactly as before — both pinned). The A1 settled-after-window exclusion,
  the never-drop unusable-timestamp seam and the `summarizeCheckerPassRates` body (companion
  parity) are all unchanged. The `.d.mts` field docs and the rendered note describe the rule.
  Trade-off recorded: without decision timestamps (a production schema change whose old rows
  would still need this fallback) an active row whose verdict predates the cutoff but which was
  touched afterwards is under-counted, in the same conservative direction the reviewer
  prescribed.
- [x] **Teeth and probes.** GREEN: 2 files / 13 tests; the verifier's probe now exits 0
  (`off.failed=0`, `off.unknown=1`, item still in `inFlightItems`). A mutation disabling the
  withholding fails the new case again (exit 1), reverted; the revert that removed the mutation
  also restored the pre-fix file, so the fix was re-applied identically and the full gate
  battery re-run on the final state.
- [x] Gates (final state): `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`,
  `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run verify:architecture`,
  `npm run verify:ipc`, `npm run check:contracts`, `npm run verify:exports`,
  `npm run build:main`, `npm run build:renderer` all exit 0; `generate:aliases`/`generate:ipc`
  idempotent. Full suite and clean-install acceptance of the changed delta remain the assigned
  verifier's gates (its round-3 Gate 0 covers the pre-fix tree) and are not claimed here.
- [x] **Dependency-tree anomaly (environmental, flagged).** The worktree's supplied
  `node_modules` had been replaced (~20:11–20:14 UTC 25 Oct) by the ROOT checkout's tree (vitest
  4.1.12 and 236 lock-entry drifts vs this branch's lockfile 3.2.7), crashing
  `npm run test:quiet`. Restored a lockfile-exact tree with the reviewer-accepted
  dependency-init route (`npm ci --ignore-scripts`, `rebuild:native`, `verify-native-abi`,
  explicit `npm rebuild` of script-needing packages); the ROOT dependency tree was not touched
  and the restored tree is retained as the worktree's working dependencies.

Report, command receipts, source seal, RED/GREEN logs and probe re-runs: ROOT
`_scratch/queue-resume-2026-10-25/phasea-round3-active-verdict-fix/`. This handoff claims no
whole-plan completion: Step 7's week-long comparison and Decision 13(a) migration, Step 8's
post-landing re-confirmation, Step 14's commit boundary, LT-707 restoration, the report's Phase
1 landing reconciliation and the deferred live checks all remain open.

## Verifier round-2 remediation (26 October, worker handoff)

Scope: the independent verifier's two round-2 findings (round 2 of 3) against the retained tree
at `08c94216d`. No standalone spec is linked. Three files changed in the worktree (staged for
the coordinator — staging only, since the architecture generator reads git index blobs): `src/main/logging/logger.ts`, `src/main/orchestration/cli-verification-extension.spec.ts`,
`docs/generated/architecture-inventory.json`. No commit, branch change, install/restart or
completion rename.

- [x] **Finding 1 (full-suite gate exits 1 on a worker teardown rejection).** Root cause
  established with deterministic targeted evidence before any change. The LogManager console
  sink calls `console.*`; Vitest replaces `globalThis.console` with a buffered console that
  forwards every flush to the parent over a fire-and-forget `onUserConsoleLog` RPC (vitest
  `console.3WNpx0tS.js` `sendLog` drops the promise; `init.k9zZ9sLh.js` rejects pending calls at
  worker teardown with `EnvironmentTeardownError: Closing rpc while "onUserConsoleLog" was
  pending`). Detached async work logs after a file's tests finish — the reproduced site is
  `loop-convergence-cost-safety.integration.spec.ts`, whose fire-and-forget `runLoop` drain logs
  `[LoopStageMachine] Failed to append iteration log` + `[LoopCoordinator] Loop terminated by
  iteration hook` after the file summary in a flush attributed "unknown test": reproduced on
  demand in a targeted run before the fix (`red-before-fix-boundary-flush.log`), matching the
  flush that failed BOTH independent full runs (`phasea-independent-verifier-f6179c1b1`
  pid-36760 and `phasea-independent-08c94216d-82617` pid-82617, whose undelivered pending content
  is exactly those two lines). The full-run corpus carries 8–10 no-task boundary flushes per run
  (loop-coordinator*, doc-review-service, settings migrations) — a class, not a one-file quirk.
- [x] **Fix at the sink, not the test runner.** `LogManager.writeToConsole` now routes to raw
  `process.stderr.write` when `process.env['VITEST'] === 'true'` (the repo's existing test-detect
  idiom): raw stderr is never proxied through the console channel, so the breadcrumbs stay in the
  run log with no forwarding RPC to race teardown; non-Vitest behaviour is unchanged. A
  sink-level fix is required (not a test-setup-level config) because specs using
  `vi.resetModules()` + dynamic import (`doc-review-service.spec.ts`) get fresh `LogManager`
  singletons with default config — verified after the fix: those entries too moved to raw stderr.
  The change stays inside the 700-line LOC ceiling (logger.ts 699; no allowlist change). One test
  pinned the logger's console rendering (`cli-verification-extension.spec.ts` "should handle
  provider termination errors gracefully" asserted `console.error` called by `logger.error('Failed
  to terminate agent')`): its assertion is re-anchored to the log stream with equal strength
  (level `error`, subsystem `CliVerification`, exact message, via the `log` event). All other
  console-spy specs assert their code under test's own direct `console.*` calls or negative
  quietness and are unaffected; `logger.spec.ts`'s exact-once `process.stderr.write` assertion
  still passes (its managers run `enableConsole: false`).
- [x] **Mechanism RED → GREEN.** GREEN on the same targeted command: zero "unknown test" flushes;
  the identical drain lines appear as raw single-line stderr (`green-after-fix-boundary-flush.log`,
  `green-final-recheck.log`); an awk sweep finds no logger-format line inside any console-channel
  block. The exit-1 itself is a load-dependent race (parent RPC latency) and is the assigned
  verifier's full-run gate to re-execute. Recorded residual class, not asserted fixed: zone.js
  transient-unhandled-rejection prints (`api.onUnhandledError` → `console.error`) for
  synchronously-rejected invoke callbacks in loop specs still use the console channel mid-test
  (traced empirically with a throwaway interceptor, removed); no observed failure traced to them
  and suite-wide mock-scheduling changes are out of scope.
- [x] **Finding 2 (stale architecture inventory).** Reproduced first: `npm run verify:architecture`
  exited 1 ("Architecture inventory is out of date") on the clean retained tree — exactly the
  verifier's drifts (instance-manager.ts 2481→2483, instance-manager-context-deadline.spec.ts
  983→1000). Regenerated with `npm run generate:architecture` against the staged index; the
  output is byte-identical to the verifier's own read-only `expected-architecture-inventory.json`
  including 2483/1000. `verify:architecture` exits 0; `generate:aliases` / `generate:ipc`
  idempotent (no tracked change).
- [x] **Gates (final state).** Targeted: core 11 files / 129 tests; console-spy + boundary specs
  14 files / 123 tests. Final-tree broad replay (`src/main/orchestration` + logging +
  cli-verification + doc-review + mcp-dispatcher) **289 files / 3,532 tests** (62.3 s), exit 0,
  zero "unknown test" flushes. `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`,
  `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run verify:architecture`,
  `npm run verify:ipc`, `npm run check:contracts`, `npm run verify:exports`,
  `npm run build:main` and `npm run build:renderer` all exit 0 (renderer keeps its pre-existing
  1.63 MB initial-bundle budget warning). Full suite and clean lockfile-exact install remain the
  assigned verifier's gates and are not claimed here.

Report, command receipts, source seal, RED/GREEN logs and gate logs: ROOT
`_scratch/queue-resume-2026-10-26/phasea-round2-teardown-flake-fix/`. No runtime was created
(a throwaway mechanism probe and printer-trace patch were removed). This handoff claims no
whole-plan completion: Step 7's week-long comparison and Decision 13(a) migration, Step 8's
post-landing re-confirmation, Step 14's commit boundary, LT-707's live restoration run by James,
the owning July item's landing reconciliation and its own independent verification, the report's
Phase 1 landing reconciliation and the deferred live checks all remain open.

## F1 test-worker isolation (26 October, worker handoff)

Scope: the 26 Oct independent review's single finding F1 (high, confidence 100) against the
retained tree at `e5bab71bc` — the round-2 teardown fix's sink routed every level to raw stderr
when `process.env['VITEST'] === 'true'`, and native production-bundle children spawned from
specs inherit that flag. No standalone spec is linked. Three files changed in the worktree
(staged for the coordinator — staging only, since the architecture generator reads git index
blobs): `src/main/logging/logger.ts`,
`src/main/logging/vitest-worker-detection.ts` (new),
`src/main/logging/__tests__/logger.spec.ts`. No commit, branch change, install/restart or
completion rename.

- [x] **Finding reproduced first (RED).** The uncached focused replay of
  `plan-queue-doc-merge-streaming.spec.ts` exited 1 with both promotion cases failing on
  `stderr: ''` — the child's stderr carried
  `[INFO] [WorktreeIntegration] WorktreeIntegration: promoted integration branch at root {...}`
  from `worktree-integration.ts:498`, exactly the reviewer's signature
  (`red-before-fix-streaming-focused.log`).
- [x] **Fix at the sink predicate, not the test environment** (the reviewer's env-deletion
  control probe was diagnostic evidence, not a passing replacement). New
  `src/main/logging/vitest-worker-detection.ts` exports `isVitestTestWorkerProcess()`: true
  only when vitest's `__vitest_worker__` worker-state global is present on `globalThis` —
  vitest's own proof of a test worker (`provideWorkerState(globalThis, state)` in the worker
  runtime before test modules load; verified in the installed vitest 3.2.7
  `chunks/base.B6Opl8PE.js:180` and `chunks/vm.CXMd5FHa.js:727`), absent from plain children,
  Electron and production. An inherited `VITEST=true` is not proof: ordinary children and
  production keep the console path exactly as before; real test workers keep the raw-stderr
  route that bypasses vitest's fire-and-forget `onUserConsoleLog` RPC, so the round-2
  teardown-RPC fix is preserved unchanged. The predicate is evaluated per write (fresh
  `vi.resetModules()` LogManager singletons keep working); a future vitest renaming the global
  falls back to the production console path (tests catch the returning race; production never
  changes with the fallback). `logger.ts`'s `writeToConsole` gate is the only behaviour change;
  file stays 699 LOC (comment recompressed 8→7, +1 import), no LOC allowlist change.
- [x] **Tests.** Three new pins in `logger.spec.ts` (`console sink isolates the Vitest test
  worker (F1)`): (1) the worker route writes raw stderr once and never touches `console.info`
  (teardown fix preserved); (2) with the worker-state global removed and `VITEST=true`
  explicitly inherited — the exact F1 child scenario — the sink uses `console.info` and never
  writes stderr; (3) with no test marks at all the production console path is unchanged. A
  shared `outsideVitestWorkerRuntime` helper restores the global/env before any assertion
  (vitest matchers read the worker state). Every existing assertion unchanged; the streaming
  spec's three tests pass on the real production bundle in a real inherited-env child (3/3,
  GREEN). Mechanism checks: the round-2 boundary-flush site
  (`loop-convergence-cost-safety.integration.spec.ts`) and its console-spy batch stay green
  (8 files / 163 tests, zero unknown-test boundary flushes).
- [x] **Gates (final state).** `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`,
  `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run generate:architecture`,
  `npm run verify:architecture` (inventory tracks only ≥800-line files; regenerated output
  byte-identical), `generate:aliases`/`generate:ipc` idempotent, `npm run verify:ipc`,
  `npm run check:contracts`, `npm run verify:exports`, `npm run build:main`,
  `npm run build:renderer` all exit 0 (renderer keeps its pre-existing initial-bundle budget
  warning). Targeted replays, uncached: logger 13/13 (3 new); streaming 3/3 RED→GREEN;
  boundary + console-spy 8 / 163; plan-queue + logging + worker-agent 116 / 1,611;
  cli-adapters native 29 / 500; orchestration + doc-review + mcp 345 / 4,195 — selections
  overlap and are not added together. Full suite and clean lockfile-exact install remain the
  assigned verifier's gates and are not claimed here.

Report, command receipts, source seal, RED/GREEN logs and gate logs: ROOT
`_scratch/queue-resume-2026-10-26/phasea-f1-testworker-isolation/`. No runtime was created and
no dependency install or data write occurred. This handoff claims no whole-plan completion:
fresh clean-install/full-suite independent acceptance of this delta, Step 7's week-long
comparison and Decision 13(a) migration, Step 8's post-landing re-confirmation, Step 14's
commit boundary, LT-707's live restoration run by James, the owning July item's landing
reconciliation and its own independent verification, the report's Phase 1 landing
reconciliation and the deferred live checks all remain open.

## Worker import-closure ceiling reconciliation (26 October, worker handoff)

Scope: the 26 Oct independent verification (round 2 of 3)'s single finding against the
retained tree at `32f4884eb` — the F1 fix's value import of
`src/main/logging/vitest-worker-detection.ts` grew the context worker's value-import closure
from 155 to 156 modules and failed `context-worker-import-isolation.spec.ts`'s audited
ceiling (`modules.size < 156`), failing the required full test gate with that single
failure (35,580 passed / 1 failed / 11 skipped). No standalone spec is linked. One file
changed in the worktree (staged for the coordinator — staging only):
`src/main/instance/__tests__/context-worker-import-isolation.spec.ts`. No commit, branch
change, install/restart or completion rename.

- [x] **Finding reproduced first (RED).** The focused replay of the isolation spec exited 1:
  `expected 156 to be less than 156` at line 235, exactly the verifier's signature (its own
  uncached replay failed identically) (`red-before-fix-closure-ceiling.log`); the
  Electron-isolation `offenders` assertion in the same test body already passed
  (`offenders = []`), so the failure is purely the audited size expectation.
- [x] **Independent closure audit.** A merge-base (`d21fdce4b`)-to-working-tree walk with an
  exact replica of the test's own `parseModule`/`walkWorkerClosure` parser found HEAD 155,
  working tree 156: `logging/vitest-worker-detection.ts` the sole addition, no removals,
  zero Electron value-importers in both closures (`closure-audit.json`) — matching the
  verifier's independent traversal. The helper is a leaf with no imports at all (the
  `__vitest_worker__` worker-state global check), the same audited shape as
  `app/fatal-trap-signal-guard.ts` (the file's 2026-09-30 entry); the sole new import edge
  is `logger.ts` -> `./vitest-worker-detection`. Alternatives rejected: inlining the
  predicate into `logger.ts` is blocked by the 700-line hard cap (699 after F1; no slack
  for non-allowlisted files), and relocating it into an existing closure leaf gives a
  wrong-domain home with no benefit — the logic genuinely belongs in the worker's runtime
  graph either way.
- [x] **Reconciliation, Electron assertion preserved.** `CLOSURE_SIZE_CEILING` 156 -> 157
  with the same one-module margin as the audited 151-module baseline and a diff-verified
  history entry, following the file's established audited-growth convention (its
  149/150/151/155 entries). The `offenders` Electron-isolation assertion and the
  compaction-module guard are unchanged; the size tripwire still fires on the next
  un-audited module (any addition fails at 157 — the same detection latency as at 156).
- [x] **Targeted checks, final state.** Isolation spec 3/3 (RED -> GREEN; final replay
  uncached); `logger.spec.ts` 13/13 unchanged (the three F1 pins intact);
  `plan-queue-doc-merge-streaming.spec.ts` 3/3 unchanged (the F1 reproduction pins intact);
  final uncached replay of all three together: 3 files / 19 tests, exit 0. Gates:
  `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`,
  `npm run check:ui-hints`, `npm run build:main`, `npm run verify:architecture` all exit 0.
  The worktree's dependencies are lockfile-consistent (vitest 4.1.12 = committed lockfile;
  `npm ls --depth=0` clean); no install was performed. Full suite and clean lockfile-exact
  install remain the assigned verifier's gates and are not claimed here.

Report, command receipts, source seal, RED/GREEN logs and the closure audit: ROOT
`_scratch/queue-resume-2026-10-26/phasea-closure-ceiling-remediation/`. No runtime was
created: the merge-base tree extraction and closure probe script used for the audit were
removed after the evidence was captured. This handoff claims no whole-plan completion:
fresh clean-install/full-suite independent acceptance of the retained tree, Step 7's
week-long comparison and Decision 13(a) migration, Step 8's post-landing re-confirmation,
Step 14's commit boundary, LT-707's live restoration run by James, the owning July item's
landing reconciliation and its own independent verification, the report's Phase 1 landing
reconciliation and the deferred live checks all remain open.

## Rejected cost-history IPC repair (26 October, worker handoff)

Scope: the 26 Oct assigned review's single finding (medium, confidence 100) against the
retained tree at `59fcbaa90` — rejected cost-history IPC promises escape the LT-707
maintenance card without an error and leave a stale preview actionable. No standalone spec
is linked. Two files changed in the worktree (uncommitted, for the coordinator):
`src/renderer/app/features/cost/cost-history-restore.component.ts`,
`src/renderer/app/features/cost/cost-history-restore.component.spec.ts`.

- [x] Finding reproduced first (RED). `refresh()` and `run()` used `try/finally` without
  `catch`, so a rejected `ipcRenderer.invoke` promise escaped `ngOnInit`'s
  `void this.refresh()` and the template click handlers: `message=null`, `messageIsError=false`,
  `stalePreviewRetained=true`, `canRestore=true` (the reviewer's probe log). Six new rejection
  regressions failed 6/6 on today's code before any change, and Vitest itself caught the
  escaped unhandled rejection from the initial-check path (`red-before-fix.log`).
- [x] Fix in the card (the layer that owns the wording and the preview state):
  `refresh()` catches a rejected status call, drops any stale preview (`status.set(null)`,
  so nothing stays actionable) and shows the honest failure "Could not read cost history.".
  `run()` (shared by apply and rollback) catches a rejected invoke and states an **unknown
  outcome** — "Restoration could not be confirmed; it may or may not have run. Check again to
  see the recorded history." / "The undo could not be confirmed; …" — never the resolved-summary
  wording "was rolled back; recorded history is unchanged", because a rejected transport call
  proves nothing about the write. The state re-check now runs **before** the outcome message is
  published, so a failed re-check cannot hide the unknown-outcome message (the reviewer's
  all-rejected fixture) and the preview shows the post-action state when the re-check succeeds;
  `busy` spans the re-check. The preload/service layers still return raw invoke promises like
  every other IPC domain; the card no longer lets them escape.
- [x] Regressions (6 new; the file's 24 pre-existing tests and assertions are untouched and
  pass unchanged): status rejection drops the stale preview and announces the error in the
  alert region; apply/rollback rejections show the unknown outcome with and without a
  successful re-check (message survives a failed re-check; preview is cleared or fresh, never
  stale); the real `ngOnInit` path surfaces the error instead of an unhandled rejection.
  GREEN 30/30 in the file, cost feature 2 files / 63 tests, untouched main-side restore and
  handler specs 2 files / 22 tests.
- [x] Probe evidence in the reviewer's own shape (production component methods, transpiled TS,
  real Angular signals/injection, mock IPC port; no database or real maintenance action):
  `probe-rejected-ipc-fixed.mjs` exits 0 asserting no escape, `stalePreviewRetained:false`,
  `canRestore:false` and the unknown-outcome wording; a verbatim copy of the reviewer's
  original probe now exits 1 at its first bug assertion — the reproduced defect is gone.
  The reviewer's evidence directory was not touched.
- [x] Gates: `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`,
  `npm run check:ts-max-loc`, `npm run check:ui-hints`, `npm run verify:architecture`,
  `npm run build:main`, `npm run build:renderer` all exit 0. Full suite and clean
  lockfile-exact install remain the assigned verifier's gates and are not claimed here.

Report, command receipts, source seal and RED/GREEN/probe logs: ROOT
`_scratch/queue-resume-2026-10-26/phasea-rejected-ipc-repair/`. This handoff claims no
whole-plan completion: fresh clean-install/full-suite independent acceptance of this delta,
Step 7's week-long comparison and Decision 13(a) migration, Step 8's post-landing
re-confirmation, Step 14's commit boundary, LT-707's live restoration run by James, the owning
July item's verification/landing, the report's Phase 1 landing reconciliation and the deferred
live checks all remain open.


## Coordinator main-merge resolution (28 October, worker handoff)

Scope: resolve the coordinator's in-progress merge of main into this original item, stage the
resolutions, rerun targeted/static checks and leave the merge for the coordinator. No standalone
spec is linked. Code changes remain in the existing AIO-managed checkout; this plan is edited only
at its root-checkout path and retains its active filename. It was already tracked and dirty on entry
and remains unstaged; no lifecycle document was added to the queue worktree or staged by this worker.

- [x] Read retained as-built notes, history/base diff and both merge parents; all 13 reported
  conflicts resolved with no remaining markers/unmerged entries. Unrelated index entries match the
  initial merge index; HEAD, MERGE_HEAD and the branch remain unchanged. No commit or merge abort.
- [x] Preserve both implementations: typed checkout identity and pending verifier restoration,
  quiet parent notices, machine/large-document metadata; main's protected account rules, ranked
  workers, one-time step-up, pause cancellation and two bounded verifier reminder turns. The newer
  main reminder policy supersedes the original one-nudge implementation; empty/tool-only turn,
  request-count ownership and background-inhibitor regressions remain intact. Both settings
  migrations and both question/account settings remain wired.
- [x] Repair automatic-merge interference: remove the weaker duplicate local checkpoint guard and
  run the shared stronger guard before preparation and inside the queued Git mutation. Carry
  pending-retirement ownership and required-checkpoint failure propagation through the extracted
  stop/parking helpers. Update all affected internal callers and test fixtures.
- [x] Fresh review's cancellation-order finding reproduced RED with a real Git checkout and the
  real WorktreeService checkpoint: a paused detached landing incorrectly parked. Guard and restore
  the unpromoted item checkout before checking cancellation; the already-promoted shortcut is
  preserved. GREEN includes the complete pause-landing file and the final combined replay.
- [x] Reconcile incoming test expectations against the executing behavior: handover notes stay
  visible without starting model turns; question replay tests cover the queue-page default and
  explicit chat destination; parked-transfer tests cover cleared stopped IDs and historical
  persisted IDs; the stronger guard diagnostic replaces the weaker diagnostic while every root
  preservation assertion remains. No timeout, suppression, skip, dependency or manifest change.
- [x] Regenerate IPC and architecture from resolved sources/staged index. All 1,197 main channels
  plus the four runtime-info/cost-history additions survive (1,201 total); 18 obsolete HEAD-only
  aliases are confirmed main removals. Main build's normal prebuild regenerates the committed Codex
  protocol snapshot for installed CLI 0.165.0; the snapshot check and protocol tests pass. Alias/IPC
  regeneration is idempotent. Final source/index seal covers 24 resolution/repair/generated paths.
- [x] Final frozen targeted replay: **58 files / 842 passed / 0 failed / 0 pending**, actual exit 0,
  two test forks and no concurrent build. This includes the complete queue domain, settings and
  migration/surfacing checks, architecture generator and protocol checks. Earlier six stale
  test-interface failures and concurrent restoration timeouts remain separately archived, not
  represented as passes. Application/spec typechecks, lint, LOC/hints, architecture/IPC,
  contracts/exports, protocol verification and both main/renderer builds all exit 0. Renderer
  retains the existing initial-bundle budget warning. Scoped diff checks pass; whole-index
  whitespace warnings are unchanged imported main evidence, documented in the integrity receipt.
- [x] A second genuinely fresh `task-completion-gate` source/test-integrity review returns
  **VERDICT: PASS**, no unresolved actionable findings, with matching source/index seal. The
  reviewer inspected worker command receipts and did not independently rerun the final gates;
  the worker separately awaited the final targeted command's actual exit. This scoped review
  does not replace the assigned verifier's whole-retained-diff/clean-install/full-suite gate.
- [x] Report, seal, raw logs and command receipts saved before cleanup. Removed this worker's
  compiled output, new cache files, archived runner originals and helper directory; supplied
  dependencies and both baseline Vitest cache files remain. A remaining `.DS_Store` stopped the
  first deletion; it was observed/removed and the retry succeeded. `dist` and the Angular cache
  are absent, and all 24 source/index fingerprints still match. No application/browser start,
  real-data/settings write, dependency install or restart.

Evidence: ROOT
[`_scratch/queue-resume-2026-10-28/phasea-main-merge-resolution/worker-report.md`](../../_scratch/queue-resume-2026-10-28/phasea-main-merge-resolution/worker-report.md),
including `receipts.jsonl`, `final-checks.json`, `source-seal.json`, `merge-integrity-final.json`,
`fresh-review-final.md`, raw runner logs/JSON and `cleanup-receipt.json`. After cleanup, rebuild
main before native queue tests, as the existing verifier setup notes require.

The merge is deliberately still open for the coordinator. Full-suite/clean-install acceptance,
whole-plan independent verification and every open dependency/live check in Status remain open.
No completion rename or commit was made.


## Resumed worker revalidation (30 October, verification handoff)

Scope: resume the retained original item after the coordinator's merge checkpoint. No new
standalone spec or implementation finding is linked. The entire plan and retained notes were
read; the clean worktree's log and merge-base diff were checked first. All existing as-built
implementation boxes were already checked. Their remaining conditions are preserved, not
converted into passes by this resume.

- [x] Confirm the prior resolution's 24 saved fingerprints on entry, no unmerged entries,
  clean index/worktree and unchanged branch. The coordinator's merge is committed. Current
  main has advanced beyond the merge base; synchronization/integration remains AIO-owned.
- [x] Run the normal main build before native queue tests. It regenerates the committed
  protocol snapshot from installed `codex-cli 0.166.0` (previously 0.165.0): three additional
  upstream method names and the corresponding source hash/version, with all existing methods,
  notifications and request/response validation contracts unchanged. This is the only code
  delta. No handwritten implementation, test, manifest, lockfile or configuration change.
- [x] Current verification: uncached focused queue/settings/protocol/report/cost/retrieval/
  permission/logger replay **66 files / 942 passed / 0 failed / 0 pending**, exit 0, 258.03 s,
  two forks. Application/spec typechecks, lint, LOC/hints, architecture/IPC/contracts/exports,
  all three relevant generators and both builds exit 0. Alias/IPC/architecture output is
  unchanged. Renderer retains the existing 1.63 MB initial-bundle budget warning.
- [x] Genuinely fresh scoped `task-completion-gate` review of the generated delta: **VERDICT:
  PASS**, no actionable findings; independent real-CLI generation check and **5 files / 46
  tests**, exit 0. This does not accept the retained 218-file diff, clean installation, full
  suite, installed behavior or the whole plan; those remain assigned-verifier/live gates.
- [x] Safe dependency recheck: main still lacks the adopted trial report, restoration module
  and turn-injection policy. Step 14 still has 66 eligible active tracked files in this
  checkout; the saved list is read-only and no untracking/staging occurred. The existing live
  document now describes the retained two-reminder policy (real flow call at
  `plan-queue-item-flow.ts:495`, `MAX_VERIFIER_REMINDERS = 2`), replacing its stale one-nudge
  wording; its live checkbox remains open.
- [x] Report, final 218-path source seal, raw logs/JSON and actual command receipts written
  before removing this worker's generated build/cache output and helper. Supplied dependencies
  and pre-existing cache files remain; exact removals/source invariance are recorded in
  `cleanup-receipt.json`. No application/browser start, dependency install, real-data/settings
  write, branch/worktree creation, staging, commit, manual merge or completion rename.

Evidence: ROOT
[`_scratch/queue-resume-2026-10-30/phasea-resumed-worker/worker-report.md`](../../_scratch/queue-resume-2026-10-30/phasea-resumed-worker/worker-report.md),
`receipts.jsonl`, `final-source-seal.json`, `targeted-summary.json`, the raw runner log/JSON,
`fresh-protocol-review/report.md` and `cleanup-receipt.json`. Native queue tests need a fresh
`build:main` after cleanup. The source plan/live document remain active at their root paths;
their already-tracked custody is unchanged. Full suite and lockfile-exact installation were
intentionally not run by this worker under the current queue instructions.


## Coordinator main-merge resolution (30 October, second merge)

Scope: resolve the coordinator's new in-progress main merge after checkpoint `6592a8bfc`,
stage the resolutions, rerun focused/static/build checks and stop for independent queue
verification. No standalone spec is linked. This plan stays at its original root-checkout
path and active name. Its pre-existing tracked custody is unchanged; the worker does not
stage the root plan or copy it into the AIO-managed worktree.

- [x] Resolve all twelve original conflicts and repair four adjacent files. Both parents'
  intent survives: common-directory identity proof, pending checker rollback/checkpoint
  retention, quiet parent notices and large-document metadata; main's usage waits, worker
  conversation continuation, safe interrupted-landing rescue and tooltip migration.
  Architecture is regenerated from the resolved real index; alias/IPC generation is
  idempotent (1,201 channels). Both cost-restoration and tooltip imports remain wired.
- [x] Reproduce and fix the first fresh review's counter-loss defect: recording a worker
  conversation then reloading the persisted row dropped caller-supplied round, verdict,
  errored-round and landing-refusal updates. Merge only `workerSession` into the incoming
  item. The seven original counter assertions remain unchanged and pass in the final replay.
- [x] Reproduce and fix the second fresh review's promoted-work defect: checkout recovery
  must stay inside `!alreadyLanded`, before cancellation. Two real-Git RED cases cover
  already-promoted work with existing foreign/half-removed folders; GREEN completes cleanup
  without changing either folder or the promoted commit. Pause/landing tests remain green.
- [x] Preserve orphan-specific refusal guidance around the stronger detached guard. New
  real-Git checkpoint/reattach cases refuse another repository before any recovery writes.
  Update the incoming required-dependency fixture and scheduler stub. The central hold
  diagnostic replaces the old path-bearing diagnostic with every custody assertion retained.
  Native-finality uses main's acknowledged-write fake-clock ordering; clarify its retained
  comment without changing code/assertions. Keep branch deferred retirement latches and
  incoming main wait budgets; no new worker timeout, skip, suppression or runner change.
- [x] Final uncached focused replay: **67 files / 1118 passed / 0 failed /
  0 pending**, actual exit 0, two forks, after builds with no concurrent build. Both
  typechecks, lint, LOC/hints, architecture/IPC/contracts/exports, generators/protocol and
  both builds exit 0. Renderer retains the incoming 1.64 MB initial-bundle warning.
  Earlier RED/integration failures and two intermediate one-second fixture setup timeouts
  remain archived; the latter pass isolated without assertion/timeout changes.
- [x] Genuinely fresh third `task-completion-gate` scoped source review: **VERDICT: PASS**,
  no unresolved actionable findings, independent source/index/receipt inspection. It does
  not claim to rerun the worker gates or accept clean installation, the full suite or the
  whole retained diff. The first two fresh FAIL reviews and their repairs are retained.
- [x] Stage all resolutions; no unmerged entries, unstaged worktree paths or conflict markers.
  All 619 changed/resolution paths are sealed and unrelated index entries match entry state.
  Scoped diff check passes; the one incoming EOF-blank-line warning remains unchanged.
  Report, seal and raw receipts precede cleanup; see `cleanup-receipt.json` for exact removals
  and source invariance. Supplied dependencies and existing caches remain. Native queue
  tests need `build:main` after cleanup. No commit, abort, branch/worktree creation, manual
  integration, application/browser start, dependency install or real-data/settings write.

Evidence: ROOT
[`_scratch/queue-resume-2026-10-30/phasea-second-main-merge/worker-report.md`](../../_scratch/queue-resume-2026-10-30/phasea-second-main-merge/worker-report.md),
`receipts.jsonl`, `source-seal.json`, `merge-integrity.json`, `final-checks.json`,
`test-index.json`, canonical raw runner logs/JSON in `raw-runner/`, `review-1.md`,
`review-2.md`, `review-final.md` and `cleanup-receipt.json`.

The merge remains open for the coordinator. Assigned clean-install/full-suite and
whole-retained-diff acceptance, all original conditional dependencies and existing live
checks remain open. No completion rename is made and `document_complete` remains false.


## Round-2 verifier remediation (30 October): remove the superseded verdict nudge

Scope: the assigned verifier's two findings against `accc6a26c`. No standalone spec is linked.
Code changes are confined to the existing managed worktree; this plan stays at its root path.

- [x] Finding 1 reproduced by source inspection: `PlanQueueVerdictNudge` had no callers in
  `src/` or `scripts/`; its 21-line module was a branch-only addition. Removed the module.
  The running flow still constructs `PlanQueueVerifierReminders`, calls `remind` before
  checker retirement and calls `forget` on retirement. No live implementation or test changed.
- [x] Finding 2: Step 4's table, change item 2, test description and as-built checklist now
  name the live reminder module and the incoming main policy of two bounded reminders.
  Earlier one-nudge incident descriptions remain historical evidence.
- [x] Before editing, uncached focused nudge/lifecycle/completion-boundary/tracker selection
  passed: 4 files / 29 tests, actual exit 0. This proves the retained tests exercise the live flow.
- [x] Final uncached focused replay: 4 files / 29 passed, zero failed/pending, exit 0.
  Application/Electron and spec typechecks, lint, LOC, UI hints, architecture verification,
  alias/IPC generators and diff-check all exit 0. Generated tracked files are unchanged.
- [x] Fresh scoped `task-completion-gate` review: **VERDICT: PASS**, no unresolved actionable
  findings in this deletion/documentation repair. The reviewer independently traced runtime
  wiring and unchanged tests and inspected the worker's raw logs/receipts; it did not rerun
  the focused/static gates or certify the inherited diff. Report: `fresh-review.md`.
- [x] Report, 215-path source seal and actual command receipts written before cleanup.
  Only this repair's archived runner originals removed; pre-existing runtime, dependency
  installs and caches preserved. Source invariance and exact cleanup are in `cleanup-receipt.json`.
  No builds, full suite or clean installation rerun; those remain assigned-verifier gates.

Evidence directory: ROOT `_scratch/queue-resume-2026-10-30/phasea-round2-dead-code-repair/`.
Assigned clean-install/full-suite and whole-retained-diff acceptance remain pending. The separate
unreadable-cost-evidence finding added concurrently to the shared integration checkpoint is outside
this two-finding handoff and remains open for the report owner. All original conditional dependencies
and deferred live checks remain open; `document_complete` is false.
No commit, staging, branch change, application/browser start, install/restart, real-data write or
completion rename is authorized or performed by this repair.

## Resumed worker safety remediation (30 October, final scoped handoff)

Scope: the latest queued-rollback and damaged-cost/rollout findings on this original item.
Entry HEAD `a1e59d685` already contained the paused checkpoints' torn-record guards,
actual-CLI fixtures and persisted-event pause-control repair; these were retained and
reverified. No standalone spec is linked. All code remains in the supplied managed
checkout; this plan stays at its exact root-checkout path and active filename.

- [x] Reproduce six late-ownership failures before fixing queued rollback/base sync.
  Both now repeat the full item branch/common-directory proof inside the queued callback.
  A fresh review additionally reproduced foreign writes during queued interrupted-landing
  recovery; required `repoRoot` now reaches every recovery/landing caller and the queued
  recovery repeats the detached-allowed strong proof before writes. Eight durable actual-Git
  event-barrier cases preserve foreign committed/unsaved work and the original worker
  checkpoint, including refusal and restoration before same-process/restarted Resume.
- [x] Reverify inherited torn cost/rollout fixes, then repair actual-CLI evidence-loss
  boundaries: unknown cost source/identity, invalid input/time and running-only defaults;
  non-record/untyped rollout JSON, malformed containers/discriminators, missing counters,
  unplaceable timestamps, native counters lost through marker dispatch, malformed `info`
  hiding recognized totals and contradictory counter locations/scalar aliases. Unknown
  evidence withholds favorable/default recommendations. Restoring records recovers the
  correct expensive comparison. Matching duplicate totals count once; known zero,
  optional metrics, native/legacy formats, metadata/extensions, rate-only notices,
  independent negative child outcomes, chat/queue separation and all original thresholds,
  checker rates and cutoff rules remain covered.
- [x] Final current worker replay: 4 files / 116 passed / zero failed/pending, exit 0.
  Earlier settled-source broad queue/report replay: 55 files / 910 passed, exit 0; queue
  source is unchanged since that replay. Final application/spec typechecks, lint,
  LOC/hints, both builds, alias/IPC/architecture generation and architecture/IPC/contracts/
  exports/protocol checks all exit 0. The inventory corrects the inherited pause-control
  test entry from 820 to 829 lines; other generated files are unchanged. Renderer retains
  the existing 1.64 MB initial-bundle warning. No timeout/assertion weakening, skip,
  suppression, runner, dependency or manifest change. All RED/intermediate failures remain
  archived, including the initial fixture-barrier/type errors and intermediate queue replay.
- [x] Genuinely fresh final `task-completion-gate` review with scoped security/broad-change
  `repo-health-audit` escalation: **VERDICT: PASS**, no unresolved actionable findings.
  Independent uncached queued-checkout/report-integrity/full-pause-control replay:
  3 files / 144 passed / zero pending, actual exit 0; secrets/diff/integrity checks pass
  and all twelve reviewed paths remain unchanged. Four prior fresh FAIL passes and their
  concrete repairs remain separate evidence. This review does not certify the entire
  retained diff, clean installation, full repository suite, integration or whole-plan closure.
- [x] Safe dependency/commit-boundary recheck: main still lacks the adopted report,
  cost-restoration module and turn-injection policy. There are 63 currently eligible active
  tracked paths in the saved Step 14 list; no untracking or index write occurred. Phase 1/
  Phase B and July-owner reconciliation, the conditional trial migration, James's live
  restoration and every existing live check remain open.

Evidence: ROOT
[`_scratch/queue-resume-2026-10-30/phasea-final-safety-repair/worker-report.md`](../../_scratch/queue-resume-2026-10-30/phasea-final-safety-repair/worker-report.md),
`receipts.jsonl`, `final-source-seal.json` (216 retained/current paths), `raw-runner/`,
`report-integrity/extraction-final-*`, `fresh-completed-repair-review/report.md`,
`dependency-recheck.json`, `step14-eligible-paths.txt` and `cleanup-receipt.json`.
Report, seal and receipts precede removal of this worker's generated runtime/cache/helper
files; supplied worktree dependencies and baseline caches remain. Rebuild main before
native queue tests after cleanup. No full suite or clean installation was run by this
worker under the current queue instructions; assigned current whole-retained-diff and
all-eight-gate acceptance remain mandatory. No commit, staging, branch/worktree change,
manual integration, application/browser start, real-data write or completion rename.
`document_complete` remains false.

## Resumed verifier remediation and queued-cleanup repair (31 October)

Scope: the assigned pause-control timing failure and clean-install limitation, plus the
newer High queued-cleanup finding atop this original plan. Code remains in the managed
checkout and this active document remains only at its root-checkout path. No standalone
spec is linked. The full detail is in the report below.

- [x] Reproduce the exact late-worker failure with a temporary 1,200 ms idle delay,
  without CPU stress: old wait RED, same delayed case with the fix GREEN. Remove the
  injection. All fourteen waits now allow 10 seconds with file-local 30-second test/hook
  budgets, matching the adjacent pause-landing suite. Every assertion/fixture statement
  is unchanged, independently checked. Final ordinary pause-control replay passes all
  41 tests against the fresh install and again after the cleanup repair.
- [x] Actually run lockfile-exact `npm ci --ignore-scripts` inside this exact checkout,
  after preserving its supplied install locally. Selected allowed dependency lifecycle
  initialization, explicit native preparation, Electron/SQLite ABI 146 checks and the
  production dependency tree all pass. Manifests/lock and root dependency fingerprints
  remain unchanged. Shared Git-hook/global-ignore installers are disabled; required native
  initialization runs explicitly. The verifier requirement now expressly applies even
  with dependencies present; worker receipts do not replace independent clean-state gates.
- [x] Reproduce the queued-cleanup loss using the retained actual-source probe and durable
  real-Git barriers. Full branch/common-directory, provision-aware clean-tree and exact
  checkpoint proof now runs inside each queued removal, ordinary/Git-lock retry and
  recursive fallback. Registered manager and post-restart row-only routes carry the same
  proof. Refusal retains files, registration, saved path/restoration detail and session/
  port custody. Proof errors, locked registrations and persistent contention cannot fall
  through to recursive deletion; missing metadata fails closed.
- [x] New matrix: 38 actual-Git tests across four registered/row-only/recursive routes,
  including clean provisioned-file/early-refusal controls, late branch/common-directory/
  dirty-tree/HEAD/lock/disappearance changes and retry/contention. Final affected replay:
  6 files/117 passed, exit 0. Worktree integration: 21 passed, exit 0. Original actual-source
  probe now exits 0 with both late-work markers preserved. Owned fixtures are removed.
- [x] Application/spec typechecks, lint, LOC/hints, alias/IPC/architecture generators,
  architecture/IPC/contracts/exports checks, both builds and native ABI check all exit 0.
  Generated tracked output is unchanged; inventory-listed edited files retain their line
  counts. Renderer retains its existing 1.64 MB warning. Final post-build pause/hold/
  retirement/missing-checkout replay: 4 files/130 passed, exit 0.
- [x] Fresh independent scoped `task-completion-gate` review with destructive-flow/security
  inspection: PASS, no unresolved actionable findings. Independent uncached cleanup/pause
  replay: 2 files/79 passed, exit 0. Assertion-integrity and secret scans pass. This does
  not accept all retained paths, the full suite, integration or whole-plan closure.
- [x] Report, source seals, raw logs/JSON and actual command receipts precede disposable
  runtime/cache cleanup. Keep the fresh dependency install for the verifier; remove the
  duplicate supplied backup, task-owned install/compile caches and helpers. Preserve
  supplied runtime files; exact removals/source invariance are in `cleanup-receipt.json`.

Evidence: ROOT
[`_scratch/queue-resume-2026-10-31/phasea-wait-remediation/worker-report.md`](../../_scratch/queue-resume-2026-10-31/phasea-wait-remediation/worker-report.md),
`receipts.jsonl`, `final-source-seal.json`, `raw-runner/`, `queued-cleanup/`, `fresh-review/`
and `cleanup-receipt.json`. No full suite was run by this worker, as instructed; the
earlier failed full run is not converted into a pass by focused reruns. Assigned exact
clean-state/full-suite/all-eight-gate and whole-retained-diff acceptance remain mandatory.
All conditional integrations, measurements and existing live checks remain open. No new
live deferral, application/browser start, real-data write, staging/commit, branch/worktree
change, manual integration or completion rename. `document_complete` remains false.


## Resumed post-hook restore and truthful cleanup repair (31 October)

Scope: repair the assigned post-hook restore findings from checkpoint `fd47cc133`, then
resolve new actionable findings from genuinely fresh whole-retained-diff reviews. All
implementation stays in the supplied managed checkout; this active root plan is not
copied, staged or renamed. No standalone spec is linked. Its legacy tracked custody is
preserved; this worker does not claim that it is untracked.

- [x] Reproduce the post-hook identity gap with actual Git and a real bounded commit hook.
  Re-prove intended repository/common directory, item branch or allowed detached state,
  and original linked metadata identity before every destructive restore, copied-document
  removal and marker deletion. Hook success also re-proves identity before reading the
  commit intended for promotion. Refusals retain files and the landing marker.
- [x] Cover Git's reuse of a metadata pathname with bigint device/inode proof serialized
  as decimal strings. Twenty-five durable hook/boundary/proof controls cover success,
  failure, cancellation, foreign branch/detached replacement, same-repository registration
  reuse, individual restore/deletion boundaries, damaged/bounded persisted proof and
  large filesystem identities. Existing normal/recovery/provisioned-path controls remain.
- [x] Reproduce the real caller's post-refusal parking bypass. Explicit preserve parking
  skips missing-registration release, checkpoint and removal while clearing stopped IDs.
  Saved path/checkpoint and leading identity proof survive JSON persistence. Resume,
  retry landing and Land anyway check that proof before reattachment. Two actual-service
  same/fresh-flow regressions preserve replacement files, refuse Resume and allow original
  owned recovery after the fixture owner restores it. Full missing-checkout file passes.
- [x] Resolve fresh report findings: unproved cumulative counter decreases now stay unknown;
  matching native/event copies and same-record aliases retain optional evidence without
  double counting or rejecting genuine omissions. Thirty-five new actual-CLI controls
  preserve zero/cutoff/negative-outcome/chat/queue/pass-rate behavior. Final report suites:
  136 passed, actual exit 0. Original REDs and both intermediate regressions remain evidence.
- [x] Resolve the next fresh gate's actual-Git permission-boundary finding. Cleanup now
  establishes absence only from lstat ENOENT/ENOTDIR, propagates inspection errors and
  immediately refuses surviving non-directory entries before retry/fallback can delete
  them. Manager session custody is retained. Seven new actual-Git controls and affected
  manager/leftover suites pass: 40 tests, none skipped on this Mac, exit 0. POSIX traversal
  and symlink controls have explicit unsupported-platform/capability guards.
- [x] Simplify restoration-card missing-evidence wording without changing its flow. Thirty
  rendered component tests pass; the only changed assertions pin the new copy. Fresh
  headless accessibility/contrast evidence is preserved in the review report.
- [x] Persist landing refusal proof before a retained-worker stop can fail, and check it
  at direct landing entry before document recovery/detail rewriting. Actual-Git RED
  showed a failed stop followed by retry adopting replacement work, moving the fixture
  base and deleting its checkout. Same/fresh-flow/damaged-proof controls now pass with
  retained checkpoint, files and proof (three affected files/76 tests, exit 0).
- [x] Close the separately reproduced operator Park/Cancel bypass in shared parking.
  Every parking caller validates saved refusal proof and persists it before writer-stop
  awaits; a refusal bypasses checkpoint, registration release and folder removal. Actual
  operator Park, direct retry and same/fresh-flow controls preserve the replacement.
- [x] Close the reproduced failed-checkout ENOENT-then-EACCES false-success path.
  A follow-up inspection proves absence only through ENOENT; EACCES/EIO retains custody.
  Ten focused cases cover genuine absence, surviving stubs and inspection failures.
- [x] Keep optional usage baselines across missing records, detecting later decreases
  and subtracting resumed growth once. Intermediate report replay passed 156 tests.
- [x] Repair the next fresh gate's torn-policy-record counterexample. Policy history and
  typed follow-ups are read once with mandatory coverage; unreadable, damaged, invalid
  and inconsistent evidence withholds affected recommendations and defaults. Shared
  identities propagate uncertainty across comparisons. Diagnostics expose only safe
  date-file/line/category locations. Final sealed report replay: 194 passed, no failures
  or pending cases, exit 0; original actual-CLI torn-record probe now exits 0. Both writer
  eras, legitimate rejection receipts, cutoff rules and independent comparisons remain.
- [x] Keep persisted landing identity proof out of public item/run replies and the parent
  summary. The panel explains that the folder could not be verified and cleanup stopped;
  raw proof remains available to backend recovery. Ordinary details remain unchanged.
- [x] Repair the reproduced missing automation-outcomes evidence path. Nullable DB
  coverage and per-exposed-instance joins distinguish missing/unusable receipts from
  real empty and typed unfinished results. Existing child/review unknown outcomes also
  withhold encompassing Harness-work recommendations and defaults, at complete samples
  and the 35-day fallback; chats remain independent. Known negatives, legitimate pending,
  running/skipped/cancelled and post-cutoff outcomes retain their semantics. Actual CLI
  paired probe now passes; sealed intermediate two-report replay: 223 passed, exit 0,
  with source fingerprints unchanged. The final exposure scan is linear via a Set;
  real automation schemas enforce unique run IDs with primary keys.
- [x] Repair the standalone checker companion's separately reproduced torn-policy
  gap. It now reuses canonical policy coverage and withholds definitive output when
  queue evidence is damaged or unavailable. Raw/hashed uncertainty follows both alias
  directions without suppressing unrelated chat-only damage. Final settled checker and
  report-parity replay: 29 passed, no skipped/pending/todo, exit 0. Actual CLI controls
  retain valid rates and mixed exclusion; torn evidence exits 1 with empty stdout and
  the existing generic unavailable message. Every original assertion remains.
- [x] Repair the canonical checker subtable counterexample with its own mandatory
  availability contract. Unknown Harness policy coverage or unreadable queue rows now
  yields available:false with null arm attribution, rates and exclusion counts. Text
  replaces the table with an unavailable explanation. Healthy summaries add
  available:true; pure parity arithmetic is unchanged. Real empty databases remain
  available and independent chat results remain intact. Both writer-era JSON/text
  mixed/torn, missing/restored/empty and chat-independence controls pass.
- [x] Replace repeated whole-history scans in child/review outcome joins and measured
  membership with Maps/Sets. Nested exact-pair receipt maps preserve delimiter-bearing
  identities, duplicate/conflicting receipts and shared/missing instance behavior.
  The final frozen two-report replay passes 229 tests, zero failed/pending, exit 0;
  all four source/declaration/spec fingerprints are unchanged. Earlier failed and
  stale-epoch runs remain historical evidence, never relabelled as final acceptance.
- [x] Finish current worker-runnable static/build and affected verification. Final
  application/spec typechecks, lint, LOC/hints, all generators/extras and both production
  builds exit 0 on the frozen source. Final unchanged queue/UI replay: 11 files/183
  passed; final report replay: 229 passed; companion/parity replay: 29 passed on the
  unchanged reader/companion contract. Raw logs, JSON and actual exits are retained.
- [x] Obtain genuinely fresh whole-retained-source handoff **VERDICT: PASS**, with no
  unresolved actionable source finding. Independent actual-Git boundary replay: 4 files/
  46 passed, exit 0; selected report controls: 6 passed, exit 0 (223 explicitly filtered);
  independent 10-case/20-invocation JSON/text CLI probe passes. All 224 source hashes,
  branch and HEAD match. The source verdict explicitly reserves clean/full integration acceptance and all original live/conditional obligations to the assigned verifier.
- [x] Final report/seal/receipts preceded runtime cleanup. Remove 70 newly emitted runtime
  files, 42 archived root reporter duplicates and four task-owned helpers; keep supplied
  dependencies and runtime files still present in the entry inventory. Cleanup verifies
  all 224 source hashes unchanged, same branch/HEAD, empty index and diff-check exit 0.
  No fixture databases, browser binaries, copied checkout or task helper runtime remains.
  Rebuild main before native queue tests after cleanup; exact manifests are preserved.

Evidence: ROOT
[`_scratch/queue-resume-2026-10-31/phasea-posthook-restore-repair/worker-report.md`](../../_scratch/queue-resume-2026-10-31/phasea-posthook-restore-repair/worker-report.md),
`receipts.jsonl`, `final-source-seal.json`, `cleanup-receipt.json`, `raw-runner/`,
`report-outcome-coverage-repair/`, `checker-policy-coverage-repair/` and
`fresh-checker-availability-gate/report.md`. Earlier source epochs and all seven fresh
FAIL reports remain historical evidence; the second is at ROOT
[`_scratch/queue-resume-2026-10-31/final-fresh-gate/report.md`](../../_scratch/queue-resume-2026-10-31/final-fresh-gate/report.md).
The pre-permission broad replay of 59 files/1,106 tests is not relabelled as validating
later script/helper bytes. Final current checks are listed above and in the final report.
The one-line LOC overflow was fixed by deleting a redundant heading comment, without
changing a ceiling or behavior. A command-name typo and a new overly broad percentage
assertion remain preserved failure evidence; corrected final commands/assertions pass.

The assigned AIO verifier still owns exact clean installation, uncached full suite and
all-eight-canonical acceptance. Every original conditional integration, measurement,
explicit commit boundary and existing live check remains open. No new live deferral,
real-data/settings write, app/browser start, dependency install, managed branch/worktree
lifecycle change, staging/commit, manual integration or completion rename.
`document_complete` remains false.


## Plan Queue document-location repair (3 November)

The coordinator requested removal of the active plan from the managed worktree.
The ROOT plan already held newer notes, so they remain unchanged. The missing
round-2 handoff from checkpoint `25dbba585` is retained verbatim below as historical
evidence, not renewed verification or whole-plan acceptance. The duplicate active
plan is removed from the worktree; code is unchanged. No staging, commit, rename,
branch/worktree lifecycle action or test run is part of this document-only repair.
The assigned coordinator/verifier still owns acceptance and document closure.

## 2 November round-2 findings: as-built repair handoff

This section addresses the six findings supplied on reopening retained checkpoint `152ace9a7`.
It does not close the inherited plan or certify the retained branch. No standalone spec was added.

1. **Fixed: exact hold refusal assertions.** Both queued/working cases reproduce RED before the
   correction. The expected detail now includes the exact original registration captured before
> Earlier journal sections moved to `2026-10-20-oct2-phaseA-safety-and-truth_plan_history_2fcf7a46ca2efb34add44ffb4c2dfd1db84369b9bc8c1e93de6b98368a2fc8f1_completed.md`.
