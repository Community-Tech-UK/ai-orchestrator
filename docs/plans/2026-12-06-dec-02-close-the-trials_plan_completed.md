# Close the helper-agent and skills-list trials (December plan 02 of 13)

## Status

On main: yes (073eefab88bfcb8e54e1c5b2187956b2276a86ef)
As built (9 December 2026): all nine steps done. Claude helper model `parent` (8 Dec); Codex Harness work `off`, chats
`economy`, checker skills list `full` (9 Dec), trial code gone; both Codex findings written, LT-1270 filed. No dated check
is owed. Only LC8 (needs a signed-in Codex) is open, in `2026-12-06-dec-02-close-the-trials_plan_livetest.md`. Evidence: history file.
For James: Claude helper agents now start on the session's own model (8 December 2026). Helper spend per session could not be worked out. Could not be measured: helper re-spawn lifecycles (840) and helper outcomes (545).
For James: Codex helper agents are now off in work Harness starts (9 December 2026). Queue jobs that landed: 83% without helpers, 79% with. Could not be measured: 14 queue jobs whose cost could not be worked out.
For James: your Codex chats now use Cheaper helper agents (9 December 2026): too few chats to compare: 1 and 1 chats with three turns or more, where 40 a side were needed. Could not be measured: 16 chats with no usage readings.
For James: Codex checkers now always see the skills list (9 December 2026); that trial had no measure and is closed.
For James: Codex chats told to wrap up at 150 million tokens carry on by design (9 December 2026): 6 of 6 were told. The Cursor reviewer hit its 2-minute limit 230 times and finished 31 (filed as LT-1270). Could not be measured: why 192 reviews, 178 of them on 9 and 12 November, never started a reviewer (logs before 3 December are gone).

## In plain English

Two experiments on helper agents have passed their end dates with the results unread. This plan closes them without
asking you anything.

First the Claude report is put right, then run. If it says yes, helper agents start
on Sonnet, which is cheaper. If it cannot decide, Sonnet is still chosen when it saved at least 30% and nothing it could
measure got worse. Two weeks later the instruction to use the session's own model is narrowed to the final review of
finished work, and Harness checks for two weeks whether that helped; if not, the old wording comes back by itself.

Then the Codex report is run. Helper agents go off for Harness's own work unless fewer jobs land without them. Your own
Codex chats get the cheaper level or the full level by the report's written rules, and Codex helpers in every chat are
asked to start clean. The trial of leaving out the skills list ends with the list shown.

Where a job cannot reach your real data, the step becomes a dated check and runs later. Whatever could not be measured
is told to you once, on the Plan Queue page and at the top of this plan. You do not have to do anything.

## Goal

Every one of the three trials ends with a recorded result and a setting that is no longer "trial", decided by a rule
written down before the numbers are read, with the new Claude wording measured for two weeks, the Codex start-clean
hint in place, and the skills-list trial code gone.

## Read first

- `AGENTS.md`, `docs/architecture.md`, `docs/testing.md`, `docs/decisions/rejected/` (all eight files; this plan revives
  nothing from them: it does not put effort levels on helpers and does not force one model on every helper).
- `docs/prompt-engineering-house-style.md`: Step 3 changes a system-prompt sentence; Step 6 changes a Codex hint.
- `docs/screen-and-wording-guide.md` and `docs/angular-conventions.md`: Step 3 adds one Settings choice label.
- `docs/plans/livetest-campaign-runbook.md` (what a job may do against the real profile; section 3, "Installed
  production app") and `docs/AIO_MCP_CLI.md` ("Settings" and "Settings Safety"); also `docs/llm/AIO_MCP_CLI_REFERENCE.md`
  before any `$AIO_MCP settings` call. Never print the socket, instance id or secret values.
- No standalone spec; the source is `claude_dec-todo.md`, items S1 (lines 538-553) and S5 (579-599), the section opening
  (507-537), Decision 5 (1063) and the order at line 1135: [the list](../../claude_dec-todo.md). Line numbers there are as
  of commit `9901f2de3`; this plan's `path:line` references are as of `ae12bdf31`.
- `docs/plans/2026-12-06-finish-oct2-phaseA_prompt.md` (box CO6) and `docs/plans/2026-10-20-oct2-phaseA-safety-and-truth_plan.md`
  (its "Step 7. T3 step 1" section; find it by heading, the line numbers move): October's pass-rate work, handed to Step 4 here.
- `scripts/claude-cost-audit-report.mjs`, `scripts/lib/claude-transcripts.mjs`, `scripts/codex-helper-trial-report.mjs`,
  `scripts/codex-helper-checker-pass-rates.ts` and their specs under `scripts/__tests__/`.

## Current state and cautions (read at `ae12bdf31`)

**Claude helper trial.**
- `claudeHelperAgentModel` is `'trial'` by default (`src/shared/types/settings-defaults.ts:170`); values `parent`, `sonnet`,
  `trial` (`src/main/core/config/settings-control-policy.ts:240`, `src/shared/types/token-lever-settings.types.ts:25`).
  `resolveClaudeSubagentEnv` sets `CLAUDE_CODE_SUBAGENT_MODEL=sonnet` only for `setting === 'sonnet'` or trial arm
  `sonnet`, and never for a session whose model is Sonnet or Haiku (`src/main/cli/adapters/claude-subagent-policy.ts:94-114`).
  The stored setting is read in one place, `resolveClaudeHelperAgentModelSetting` (`claude-env-pack.ts:87-90`), which
  returns only those three values and turns anything else, a new value included, into `parent`.
- The reviewer sentence is `CLAUDE_HELPER_REVIEWER_RULE` (`claude-subagent-policy.ts:48-49`), added as the
  `claude-helper-rules` block (`src/main/instance/instance-system-prompt.ts:494-502`). `claudePolicyExposure` records
  `setting`, `arm`, `applied` and `reviewerRuleDelivered` (does the process's system prompt contain that exact text) per
  session start (`src/main/cli/adapters/claude-policy-exposure.ts:11-24`).
- The report: `modelFamily` knows only opus, sonnet and haiku (`scripts/lib/claude-transcripts.mjs:578-584`; typed in
  `claude-transcripts.d.mts:97`), so a Fable model is `'other'`, and the reviewer guard treats any `'other'` side as
  unknown (`claude-cost-audit-report.mjs:568-570`), and one unknown holds the verdict at "pending (helper model
  evidence)" (`:947`, in `evaluateSubagentVerdict`). Both halves come from `armMetrics` (`:536-560`):
  the Sonnet half only has sessions Harness set Sonnet for (eligibility needs `applied === (arm === 'sonnet')`,
  `isEligibleClaudeExposure`, `:762-766`), the other half has every session, Sonnet and Haiku sessions included.
  Spend per session is spend divided by the half's session count (`:579`).
- `evaluateSubagentVerdict` (`:875`) returns strings: `adopt-sonnet`, `do-not-adopt (...)`,
  `keep-same-as-session*`, `pending (...)`. There is no rule for "pending" after the 28 days: Decision 5 supplies it.
- Run command: `npm run audit:claude-cost -- --subagents --since <ISO>`. It reads James's data folder (default
  `~/Library/Application Support/harness`, override `--userdata`), the Claude transcript folders, the session-policy log
  and `loop-mode.db` read-only.

**Codex helper trials.**
- `codexHelperAgentsHarnessWork` and `codexHelperAgentsChats` default to `'trial'` (`settings-defaults.ts:167-168`);
  the code also falls back to `'trial'` (`src/main/cli/adapters/codex/codex-thread-policy.ts:91,192-193; line 105 is the skills-list fallback, Step 7's`).
- The report (`codex-helper-trial-report.mjs`) prints `verdict.harnessWork` (`off-justified`, `split`,
  `full-keeps-plan-queue`, `pending`, `no-data`, `apply-defaults`) and `verdict.chats` (`cheaper-justified`,
  `full-stays`, `pending`, `no-data`, `apply-defaults`) from `computeVerdict` (`:1283-1435`). Its harness-work rule also
  wants 25% fewer tokens per landed job and a wall-clock ratio of 1.5 (`VERDICT_RULES`, `:1197-1209`), stricter than
  James's answer of 20 October (Decision 13): "off" unless landing drops by more than 10 points. It holds back on
  unreadable or damaged records, unknown jobs and a helper seen on the "off" side (`:1306-1318,1336-1350`).
  `--json` output carries `verdict`, `trialAgeDays`, `planQueueArms[arm].landedShare`, `chats[arm].meanInputPerTurn` and
  `medianWallClockMs`, `unknownItems`, `unknownRollouts`, `policyRecords`, `offGraphBreaches`, `loopDbReadable`,
  `unknownChatThreads` (`:1895-1950`).
- The Settings descriptions of both keys say a trial is the default: `Trial is the default: half of your Codex sessions
  run Cheaper and half run Full, so Harness can compare the two.` and `Trial is the default: half of this work runs
  with Harness's own helpers and half lets Codex decide, so Harness can compare the two.`
  (`src/shared/types/settings-metadata-runtime.ts:40,52`). No test pins either sentence. The Claude entry's description
  (`:73`) does not mention the trial, so Step 2 has no such sentence to correct.
- Each half's 35-day stop counts from its own first eligible session: 8 November 09:50 UTC (Harness work, so
  13 December 09:50 UTC) and 7 November 21:18 UTC (chats, so 12 December 21:18 UTC), per the list.
- The start-clean hint exists only for chat threads at level `economy` (`codex-thread-policy.ts:65-76`): two sentences, the
  second being `Pass fork_turns="none" and put everything the helper needs in the message.` The remote-worker path rebuilds
  the config from the level alone (`noPerThreadConfigPolicy`, `:139-152`).
- The skills-list trial: `codexCheckerSkillCatalog` (`'trial'|'full'|'omit'`) with a salted half
  (`codexCheckerArm`, `:44-51`) and `omitCatalog` at `:104-107`. The setting is read in `codexThreadPolicyForConfig`
  (`:196-201`) and validated in `settings-validators.ts:155` and `settings-control-policy.ts:241`. The log field
  `checkerArm` and `CHECKER_CATALOG_TRIAL` belong to it. `skillCatalogOmitted` and the required-skills delivery
  (`codex-required-skills.ts`) serve the `omit` value too and stay.
- `scripts/codex-helper-checker-pass-rates.ts` (exports `summarizeCheckerPassRates`) is on main, imports `parsePolicyLog`
  from the report, reads `plan_queue_items.verdict_json` through `sqlite3 -readonly`, and says itself that it has no
  per-round history. It is not wired to the report, and a `.mjs` report cannot import a `.ts` file.
- Nothing in the 22-turn nudge path stops a chat by design: `codexTurnCeilingChatsStopTokens: 0`, wrap-up at 150 million
  (`settings-defaults.ts:414-417`, Decision 16). The turn-share rows record `wrapUpDelivered` per round
  (`codex-turn-ceiling-controller.ts:62-70`, `:256-285`).

**Traps.**
- A queue job in a hardened session may get `EPERM` on `~/Library/...`, may run on another computer than James's Mac, and
  may have no `$AIO_MCP`. Every "run and act" box therefore starts with a presence check and falls back to the live-check
  file. Do not search for the data elsewhere and never open session folders, accounts or credentials.
- Reports print counts and dates. Copy figures and the verdict lines into the history file; never copy a session,
  thread, item or account id, and never an email address.
- Other December plans touch nearby files (plan 08 renames words on screen; plan 11 changes session contents). Do not edit
  their plans. Keep each edit here to the lines named.

## What this plan decides

- James's 6 December answer to Decision 5 is option (a). Running the reports and writing these four settings
  (`claudeHelperAgentModel`, `codexHelperAgentsHarnessWork`, `codexHelperAgentsChats`, `codexCheckerSkillCatalog`) is the work
  he asked for in these plans, so `$AIO_MCP settings set` may be used for exactly those keys and no others.
- Neither trial result is a question for James. Each rule below turns every possible report result into a setting, and the
  figures are recorded, not asked about.
- What the list says James is shown once (S1: what was missing; S5: what was missing, a helper seen on the "off" side,
  and the chat figures with the 14-day date) is told to him in two places he reads without opening a file, and asks
  nothing. The list names no place, so this plan uses the two a queue job already has: one line in this plan's Status
  beginning `For James:`, and the same sentence in the `summary` of the job's report, which the Plan Queue page shows
  as "Worker's summary" (`src/renderer/app/features/plan-queue/components/plan-queue-item-list.component.html:79`; the
  report fields are in `src/main/plan-queue/plan-queue-report-prompts.ts:25`). Each line is written once, when its
  setting is settled, is at most 300 characters, is plain English with the Settings page's own names and no ids, and
  is kept word for word by Step 9's as-built Status. The history file keeps the full figures. That holds for a trial
  settled while the plan is open (Steps 2 and 5). A trial settled later by a live check has its line in that check's
  report summary and under its box in the live-check file, because a closed plan is not written to.
- The list says a helper that got through the "off" switch is named. The report knows it only by an internal session id
  (`observedOffBreaches`, `scripts/codex-helper-trial-report.mjs:814-819`), which this plan never copies, so the line
  gives the count and the report line that lists them ("Off helper spawn breaches", `:1509-1510`).
- Claude rule (Decision 5 (a)): report says yes, then `sonnet`. Report says a firm no (including the reviewer share above
  2%), then `parent`. Report cannot decide (any "pending ..."), then `sonnet` if spend per session is known and at least
  30% lower and no quality sign it could measure is worse than the report's own allowance (re-spawn rise at most 5 points,
  partial-or-error rise at most 3, landed-share drop at most 10 by its guaranteed-loss figure, reviewer guard at most 2%);
  otherwise `parent` and the trial is closed as not adopted. Missing evidence is listed, never treated as a pass or a fail.
- Narrower wording (Decision 5 (a)): only when the settled value is `sonnet`. It is a fourth value of the same setting,
  `sonnet-final-review`, switched on by a dated check two weeks after the default became `sonnet`, so no date lives in
  code and the old wording returns by setting `sonnet` again. Chosen over a hidden date setting because it adds no key.
- Codex Harness work (James, 20 October, Decision 13): `off` unless the share of queue jobs that land is more than 10
  points lower without helpers, then `full`. If the report cannot decide for any reason except a too-short sample before
  the 35 days, `off`. A too-short sample before the 35 days waits for the dated run of 13 December. The report's own,
  stricter verdict is shown beside the result and decides nothing.
- Codex chats (list S5): cheaper level (`economy`) saves under 15% a turn or is over 25% slower, then `full`. Passes both,
  then `economy` 14 days after the result is recorded unless James has by then moved the chat setting off Trial in
  Settings (the "For James:" line tells him how to keep Full). Too few
  chats at the 35 days (the report's `apply-defaults`), or any other reason the report cannot decide, then `economy` (the
  default James approved on 10 October); the two tests are applied only when the report itself reached a verdict on them. A too-short sample before 12 December 21:18 UTC waits.
- Checker pass rates (October's Phase A step 7): shown beside the Codex result, never part of the rule. The rule already
  measures what James chose on 20 October (jobs that land); the pass-rate script has no per-round history, so making it a
  gate would add a stricter test than the one he approved. Adding it to the printed result closes the hand-over.
- The skills-list trial ends at `full` ("Always show the list"), the way Codex reviewers ran before it. `omit` stays a choice.
- Defaults: when a trial's setting is written, the code default and the code's own `'trial'` fallbacks for that key move to
  the same value in the same step, with the pinned tests, so a fresh install does not restart a trial.
- No new approval, gate or question is added anywhere.

## Step 1. Put the Claude helper report right and write its rule (M; list item S1)

As built, the report cannot give a yes (Fable is an unknown family) and its two halves are unlike (the Sonnet half leaves
out Sonnet and Haiku sessions, the other half does not). The rule for an undecided report must also be code, so a job
does not interpret prose.

**Build:**
- `scripts/lib/claude-transcripts.mjs:578-584`: add `'fable'` to the families `modelFamily` returns; update
  `claude-transcripts.d.mts:97` and the `modelFamily` cases in `scripts/__tests__/claude-transcripts-shared.spec.ts`.
  Check the other caller of the 'other' result (`claude-cost-audit-report.mjs:568-570`) still reads correctly: after the
  change a Fable reviewer under an Opus session is a family difference, which is the intended finding.
- `claude-cost-audit-report.mjs` `armMetrics` (`:536`): leave a session out of the `same-as-session` half when
  `modelFamily(parentModel)` is `sonnet` or `haiku` (same rule `isCheapSessionModel` applies in
  `claude-subagent-policy.ts:70-75`). The Sonnet half is unchanged. Sessions with an unknown model stay in both halves,
  as the policy treats them as expensive. The report's heading text and the plan-queue landing table are unchanged.
- Extract the figures that `evaluateSubagentVerdict` computes inline (spend drop, re-spawn rise, partial-or-error rise,
  landed drops, reviewer share) into one function used by it and by the new rule, so the two cannot drift.
- Add exported `settleClaudeHelperTrial(metrics, verdict)` returning `{ setting: 'sonnet' | 'parent', route, spendDrop,
  missing }` exactly as "What this plan decides" says (route is `report-yes`, `report-no`, `sonnet-anyway` or
  `not-adopted`; `missing` lists unknown counts: re-spawn lifecycles, outcomes, reviewer models, landing evidence, damaged
  policy records). Print it under "### Verdict" as `- Settled by the written rule (December plan 02): **<setting>**
  (<route>). Missing: <list or none>.` and declare it in `scripts/claude-cost-audit-report.d.mts`.

- **October's four trial boxes (documents only).** In October's open Phase 1 live-check file, `docs/plans/2026-10-10-oct-phase1-token-levers_livetest.md` (untracked; edit
  it in the root checkout at its absolute path, as the job prompt does for `_plan.md` files), four open boxes still
  ask for these same trials to be run and applied by the reports' own verdicts, one with "James answers one question".
  This plan settles them by its own rules instead, so a nightly worker must not run or apply them; this is done first, before any night can reach them. Find them by search,
  not line number (on 7 December lines 196, 245, 632 and 635): `ROOT="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"` then `rg -n '^- \[ \] \*\*(Trial verdict \(James\)|Claude helper trial verdict|Codex helpers \(Step 1d report\)|Claude helpers \(Step 2 report\))' "$ROOT/docs/plans/2026-10-10-oct-phase1-token-levers_livetest.md"` (the file is untracked, so it exists only in the root checkout on this Mac, never in the job's folder). If it is missing there, because the job runs on another computer whose clone has no untracked files, or because the file has since been closed (only its `_completed` name exists; then never edit it), do not stop the step: tick the box as `deferred to LC9 (<reason>)` and write LC9 into the live-check file as "not run in a job, reason" (Step 9 collects it, as with LC1). The other boxes of this step do not depend on it.
  For each box still `- [ ]`, change it to `- [x]`, wrap its first line's text in `~~ ~~`, and put first: `Struck out on
  <today's date, written as 12 December 2026> (December plan 02): this trial is settled by December plan 02's written rule (its Steps 2 and 5, or its dated live checks),
  not by this report's verdict, and James is not asked; the waiting rule this report once decided stays as it is; the result is recorded in December plan 02's live-check file.`
  Leave a box already ticked, the box's continuation lines and the rest of that file as they are. Every other October
  plan's live-check file is left as it is.

**Tests:** extend `scripts/__tests__/claude-cost-audit-report.subagents.spec.ts` (or the closest existing spec): a Fable
reviewer on Opus is a violation, a Fable-on-Fable reviewer is compliant; the other half leaves out Sonnet and Haiku
sessions and keeps Opus, Fable and unknown ones; `settleClaudeHelperTrial` for each route, including a "pending" with spend
down 31% and a measured re-spawn rise of 6 points (gives `parent`), spend down 29% (`parent`), spend unknown (`parent`),
and every "pending ..." variant with good figures (`sonnet`).

**Done when:** `npm run audit:claude-cost -- --subagents` prints a line "Settled by the written rule" and the reviewer
guard counts Fable.
- [x] `modelFamily` knows `fable`, with typed declaration and tests.
- [x] The other half leaves out sessions whose own model is Sonnet or Haiku, with a test of both halves.
- [x] One shared function computes the signs; `evaluateSubagentVerdict` and `settleClaudeHelperTrial` both use it.
- [x] `settleClaudeHelperTrial` is exported, declared, printed under Verdict, and tested for every route.
- [x] The four trial boxes in October's Phase 1 live-check file are ticked and struck with the dated sentence (the `rg`
  above finds none still `- [ ]`).

## Step 2. Run the Claude report and apply the rule (S; list item S1)

This step reads James's live data and writes one setting. A job that cannot do that records it as a live check and stops.

**Build (no code, except the default in the last box):**
1. Presence check. In the checkout root: `test -d "$HOME/Library/Application Support/harness/session-policy" && echo here`
   and `echo "${AIO_MCP:+cli}"`. If the first prints nothing or any command fails with `EPERM`, or the second prints
   nothing, write live check LC1 into the live-check file (Step 9 collects it) as "not run in a job, reason", tick the
   boxes below as "deferred to LC1" and stop. Do not look elsewhere.
2. Run (read-only, long), after `mkdir -p _scratch` (a job's checkout has no `_scratch/` folder; it is ignored by git): `npm run audit:claude-cost -- --subagents --since 2026-11-07T21:16:00Z > _scratch/claude-trial-run.log 2>&1`
   then `/usr/bin/sed -n '/^## A18 subagent trial/,$p' _scratch/claude-trial-run.log`. Expect the two arm tables, the
   landing table and `### Verdict` with the settled line. If the command exits non-zero or prints no Verdict, record the
   last 20 lines of the log (no ids) in the history file, write LC1, and stop. If either arm table counts fewer than 300
   helpers (the list says both halves hold more than 300), treat it as a failed read, not a result: record the two counts
   in the history file, write LC1, change no setting, and stop.
3. Act on the settled line, and nothing else: `**sonnet**` then `$AIO_MCP settings set claudeHelperAgentModel '"sonnet"'`;
   `**parent**` then `$AIO_MCP settings set claudeHelperAgentModel '"parent"'`. Confirm with
   `$AIO_MCP settings get claudeHelperAgentModel`. The rule decides; there is no other input.
4. Record: in the history file, the arm tables' spend per session, the helper counts, the guard line, every Verdict note
   and the settled line (no ids). In Status: "Claude helper default set to <value> on <date>". If the value is `sonnet`,
   also write "wording due <date + 14 days>" in Status (Step 3 uses it; Step 9 copies it into the live-check file for LC2). Then the line James is shown once, in
   Status and as the `summary` of this job's report, filled in from the settled line and its `Missing:` list:
   `For James: Claude helper agents now start on <Sonnet | the session's own model> (<date>). Helper spend per session was <N>% <lower | higher> on Sonnet. Could not be measured: <each missing kind in plain words with its count, or "nothing">.`
   Where the report gave no spend figure, the second sentence is `Helper spend per session could not be worked out.`
5. In code, set `claudeHelperAgentModel` in `settings-defaults.ts:170` to the same value, change the pinned expectation in
   `src/main/core/config/settings-control-policy.machine-session.spec.ts:55`, and check
   `claude-cli-adapter.policy-exposure.spec.ts:120` and `claude-env-pack.spec.ts:178` still say what they mean. The
   `'trial'` value and its report stay (the report reads the log). This key's Settings description does not say a trial
   is the default (`settings-metadata-runtime.ts:73`), so no on-screen sentence changes here.

**Tests:** `npm run test:quiet -- src/main/core/config/settings-control-policy.machine-session.spec.ts src/main/cli/adapters/claude-env-pack.spec.ts src/main/cli/adapters/claude-cli-adapter.policy-exposure.spec.ts`.

**Done when:** Status names the date and value the Claude setting was set to, carries the "For James:" line with what
could not be measured, and the code default equals the value; or LC1 exists with the reason it could not run.
- [x] Presence check done; result written to history.
- [x] Report run; figures and settled line recorded in history, or LC1 written.
- [x] Setting written exactly as the settled line says and read back, or deferred to LC1.
- [x] The "For James:" line, with what could not be measured, is in Status and in the job's summary (only when the setting was written).
- [x] Code default and its pinned test changed to the same value (only when the setting was written).

## Step 3. Narrower final-review wording, built and measurable (M; list item S1, Decision 5)

Skip this step if Status says the Claude setting is `parent`: tick the boxes with "skipped: not adopted". If Step 2 was
deferred (value unknown), build it anyway: it does nothing until the setting is switched.

**Build:**
- `claude-subagent-policy.ts`: add the setting value `'sonnet-final-review'` to `ClaudeHelperAgentModelSetting` (`:51`)
  and treat it as Sonnet in `resolveClaudeSubagentEnv` (`wantsSonnet`, `:110-112`). Add
  `CLAUDE_HELPER_FINAL_REVIEW_RULE` and `claudeHelperReviewerRule(setting)` (the narrow text for the new value, the
  existing `CLAUDE_HELPER_REVIEWER_RULE` for every other value). Text, per the house style (a rule, no reasons):
  `Start the final independent review of finished work as a helper agent whose description begins "Final review", and give it the same model family you are running on, for example "opus". Give other helpers no model.`
- `claude-env-pack.ts:87-90`, `resolveClaudeHelperAgentModelSetting`: add `'sonnet-final-review'` to the values it returns
  unchanged. Today it returns only `parent`, `sonnet` and `trial` and turns anything else into `parent`, and it is the one
  reader of the stored setting in the main process: the helper model (`applyClaudeHygieneEnv`, `:102-105`), the policy
  record (`claude-policy-exposure.ts:16`) and the system-prompt call added below all go through it. Without this line
  the new value silently puts every helper back on the session's model and the narrow sentence is never sent; the type
  checker does not catch it.
- Add the value to `token-lever-settings.types.ts:25`, `settings-control-policy.ts:240`, the policy record's type
  (`ClaudeSessionPolicyRecord.setting`, `src/main/core/system/session-policy-log.ts:26`, which lists the three values
  itself), the Settings choice list in
  `settings-metadata-runtime.ts:71-81` (label `Sonnet, with only the final review on the session's model`; update that
  entry's description to mention it) and `settings-validators.ts` if it validates this key. No migration: it is a new value.
- `instance-system-prompt.ts:494-502`: add `claudeHelperReviewerRule(resolveClaudeHelperAgentModelSetting())` in place of the
  constant. `claude-policy-exposure.ts:20`: `reviewerRuleDelivered` tests for the same chosen text (the log's `setting`
  field already tells the two wordings apart).
- Report, `scripts/claude-cost-audit-report.mjs`: add `--final-review-compare`, run as
  `npm run audit:claude-cost -- --final-review-compare --since <default date> --until <wording date + 14 days>`. It
  reuses `armMetrics` with two groups taken from the policy log. `armMetrics` keeps only sessions whose own half equals the
  name passed (`s.arm === arm`, `:540`), and under `sonnet` and `sonnet-final-review` every session gets Sonnet whatever
  its half, so give `armMetrics` a session test in place of the half name (the trial report passes the equality it uses
  today; the comparison passes one that accepts every session) and change every caller. The two groups: group `sonnet` (eligible records: `setting 'sonnet'`,
  `applied`, `reviewerRuleDelivered`) measured over `[since, first group-two record)`, and group `final-review` (same,
  `setting 'sonnet-final-review'`) over `[that record, until)`. Give `eligibleClaudeExposures` an eligibility argument
  instead of copying it, and `planQueueShare` an arm-names argument (default unchanged) together with a group-by argument, so the final-review comparison groups queue items by each record's `setting` (`sonnet` against `sonnet-final-review`), not by `arm` (the session-id half, which both settings share), and change every caller; test it with records of both settings in one arm. Count
  final reviews as built-in helpers (`policyMovedAgentType`) whose description matches `/^\s*final review\b/i`; the share
  on a different known family from the session is the guard figure (unknown family is listed, not counted).
  `evaluateFinalReviewVerdict` returns `pending (under 14 days of the new wording)`, `revert` or `keep`:
  `revert` when helper spend per session is not lower, re-spawn rise over 5 points, partial-or-error rise over 3, landed
  drop over 10 (guaranteed-loss figure), or more than 2% of final reviews on a different family. Unknown or missing
  evidence never reverts. Print `- Final-review wording: **keep|revert|pending**`.

**Tests:** `claude-env-pack.spec.ts` (with the stored setting `'sonnet-final-review'`, `resolveClaudeHelperAgentModelSetting()`
returns it unchanged and `applyClaudeHygieneEnv` sets `CLAUDE_CODE_SUBAGENT_MODEL=sonnet` for an Opus session; an unknown
value still gives `parent`; use the spec's `withSetting` helper, `:177-179`);
`claude-subagent-policy` spec (new value is Sonnet; rule text per setting; other values unchanged);
`instance-system-prompt.spec.ts:428-480` (the block carries the narrow text only for the new value, once, with the manifest
length); `claude-policy-exposure.spec.ts` (delivered true for each value's own text); `settings-control-policy.machine-session.spec.ts`
(new value accepted, `'opus'` still refused); a spec for `--final-review-compare` with a fixture of two groups: `keep`,
each `revert` trigger, `pending`, and unknown evidence not reverting.

**Done when:** setting `sonnet-final-review` changes the delivered sentence and the report can compare the two wordings.
- [x] The new value is accepted by every place that lists the setting's values, comes back unchanged from
  `resolveClaudeHelperAgentModelSetting` (with a test in `claude-env-pack.spec.ts`) and is treated as Sonnet. (skipped: not adopted)
- [x] The system prompt and the policy record use the chosen wording, with tests for each value. (skipped: not adopted)
- [x] `--final-review-compare` and its verdict exist, share code with the trial report, and are tested for each trigger. (skipped: not adopted)
- [x] Settings label is plain English and the prompt text follows the house style (`npm run test:quiet` on the prompt specs). (skipped: not adopted)

## Step 4. The Codex rule, with checker pass rates shown beside it (M; list item S5, hand-over from October's Phase A)

**Build:**
- `scripts/codex-helper-trial-report.mjs`: add exported `settleCodexHelperTrial(data)` over the `--json` data and print it
  after the verdict as `### Settled by the written rule (December plan 02)` with `- Harness work: **off|full|wait**` and
  `- Chats: **economy|full|economy-in-14-days|wait**`, each followed by its reason and what was missing. Declare it in
  `codex-helper-trial-report.d.mts`; include it in `--json` as `settlement`, and add to `--json` the per-side count the chats test actually uses, `counts.chatThreads` (chats with at least three turns, `codex-helper-trial-report.mjs:1868-1871`), as `chatThreadsTested`; Step 5 quotes that figure, never the count of every chat.
  - Harness work: a blocker (`unknownRollouts.unreadable > 0`, `policyRecords.unparsableLines > 0`, `unknownItems.length > 0`,
    `offGraphBreaches.length > 0`, `loopDbReadable === false`; the three lists are arrays in `--json`, `:1930-1939`, and an
    empty array is truthy, so test the length) gives `off`. Otherwise, when the report's verdict is `pending` or `no-data` and
    `trialAgeDays.harnessWork < 35` give `wait`; when it is `pending`, `no-data` or `apply-defaults` at 35 days or more,
    give `off`. When it is `off-justified`, `split` or `full-keeps-plan-queue`: both `planQueueArms.off.landedShare` and
    `.full.landedShare` known, and `(full - off) * 100 > 10`, gives `full`, else `off`. Round with `atRulePrecision`.
  - Chats: blockers (`unknownRollouts.unreadable > 0`, `policyRecords.unparsableLines > 0`, `unknownChatThreads.length > 0`)
    give `economy`. A `pending` or `no-data` verdict with `trialAgeDays.chats < 35` gives `wait`; at 35 days or more it
    gives `economy`. `apply-defaults` gives `economy` at any age: it is the report's own answer when the counts are still
    short at 35 days (`decideChats`, `:1403-1406`), which is the expected answer on the list's counts (34 and 29 chats
    against 40 a side), and the 15% and 25% tests are never applied to a sample the report calls too small. Only for
    `cheaper-justified` and `full-stays`, with both sides' figures known (any figure `null` gives `economy`): token drop
    under 15% (credits when `units.chats === 'credits'`, as the report does) or wall-clock ratio over 1.25 gives `full`;
    both met gives `economy-in-14-days`.
- Pass rates beside it: keep `scripts/codex-helper-checker-pass-rates.ts` as it is, add a package script
  `audit:codex-checker-pass-rates` (`tsx scripts/codex-helper-checker-pass-rates.ts`) next to the other `audit:*` scripts,
  and have the report's footer line name the command: `Checker pass rates (shown beside, decide nothing): npm run
  audit:codex-checker-pass-rates -- --since <same date>`. Remove its limitation line "It is not yet part of the helper trial
  report" now untrue; keep the other two limitations. Its spec exists (`scripts/__tests__/codex-helper-checker-pass-rates.spec.ts`): add
  to it any of these cases it lacks (mixed arms excluded, missing verdict counted unknown, never a pass).

**Tests:** extend the report's existing spec files for `settleCodexHelperTrial`: every row above, including the edge
(landing drop exactly 10 points gives `off`, 10.1 gives `full`), blockers before 35 days giving `off`, short sample
before and after 35 days, chats passing both, failing each, and unknown receipts; a chats verdict of `apply-defaults`
gives `economy` even when the two sides' figures would fail the 15% test or the 25% test; an empty `unknownItems`,
`offGraphBreaches` or `unknownChatThreads` list is not a blocker.

**Done when:** the report prints the settled lines and `--json` carries `settlement`.
- [x] `settleCodexHelperTrial` implements the Harness-work rule and is tested at its edges.
- [x] It implements the chats rule, including `wait`, `apply-defaults` giving `economy` and the 35-day fall-backs, and is tested.
- [x] The report prints and exports the result and names the pass-rate command; the package script exists.
- [x] The pass-rate script's out-of-date limitation is removed and its summary function has tests.

## Step 5. Run the Codex report and settle both halves (S; list item S5)

Same shape as Step 2, run once now and again on the dated run if either half says `wait`.

**Build (no code, except defaults in the last box):**
1. Presence check as in Step 2 box 1; on failure write LC4 and stop.
2. Run, after `mkdir -p _scratch` (a job's checkout has no `_scratch/` folder): `npm run --silent audit:codex-helpers -- --since 2026-11-07T00:00:00Z --json > _scratch/codex-trial-run.json 2> _scratch/codex-trial-run.err`
   and `npm run audit:codex-helpers -- --since 2026-11-07T00:00:00Z > _scratch/codex-trial-run.txt 2>&1`
   (read-only; the second is the printed report). Then `npm run --silent audit:codex-checker-pass-rates -- --since 2026-11-08 > _scratch/codex-pass-rates.json`
   (if it exits 1 write "pass rates unavailable" in history; it never blocks). Print the settled lines:
   `/usr/bin/sed -n '/^### Settled by the written rule/,$p' _scratch/codex-trial-run.txt`.
3. Act on each line: Harness work `off` or `full`: `$AIO_MCP settings set codexHelperAgentsHarnessWork '"off"'` (or
   `'"full"'`); Chats `economy` or `full`: `$AIO_MCP settings set codexHelperAgentsChats '"economy"'` (or `'"full"'`);
   `economy-in-14-days`: change nothing, write LC5 dated 14 days on; `wait`: change nothing, write LC4 for
   13 December 2026 after 12:00 UTC (both halves are past 35 days by then). Read back each with `settings get`.
4. Record in history: the settled lines, the report's own verdict beside each, figures (landed share per side, token drop,
   wall-clock ratio, jobs and chats counted, days elapsed), what was missing, and the pass-rate summary (both sides'
   pass, fail, unknown). In Status: one line per half as in the Status template. No ids. Then, for each half that was
   settled, the line James is shown once, in Status and in the `summary` of this job's report (a half that said `wait`
   gets none until LC4 settles it):
   - Harness work: `For James: Codex helper agents are now <off | allowed> in work Harness starts (<date>). Queue jobs that landed: <N>% without helpers, <N>% with. Could not be measured: <each missing kind in plain words with its count, or "nothing">.`
     When `offGraphBreaches.length > 0` add: `<N> Codex session(s) on the side with helpers off still started a helper; the report lists them under "Off helper spawn breaches".`
   - Chats set to `full`: `For James: your Codex chats now use Full helper agents (<date>). Cheaper saved <N>% of tokens a turn and took <ratio> times as long; it needed 15% saved and at most 1.25 times.`
   - Chats set to `economy`: `For James: your Codex chats now use Cheaper helper agents (<date>): <too few chats to compare: <n> and <n> chats with three turns or more, where 40 a side were needed | the reason in plain words>. Could not be measured: <list or "nothing">.` The two `<n>` figures are `chatThreadsTested` for Cheaper and Full; the code name never appears in the line.
   - Chats `economy-in-14-days` (the one answer the list gives back to James; it tells him and does not wait for him):
     `For James: in your Codex chats, Cheaper saved <N>% of tokens a turn and took <ratio> times as long as Full, over <n> and <n> chats. Cheaper becomes the default for your chats on <date + 14 days>. If the answers were worse, choose Full under "Codex helper agents in your chats" in Settings before then.`
5. For each key written, set its code default and the `?? 'trial'` fallbacks (`codex-thread-policy.ts:91,192-193; line 105 is the skills-list fallback, Step 7's`
   as they apply) to the same value, and fix the pinned tests (`codex-thread-policy.spec.ts`, and
   `settings-control-policy.machine-session.spec.ts:40-41`, which pins both defaults at `'trial'`). In the same change
   correct that key's Settings description (`settings-metadata-runtime.ts:40` for chats, `:52` for Harness work), which
   would otherwise still say a trial is the default. Replace only the sentence that begins "Trial is the default":
   chats, `Trial runs half of your Codex sessions on Cheaper and half on Full, so Harness can compare the two.`;
   Harness work, `Trial runs half of this work with Harness's own helpers and lets Codex decide in the other half, so Harness can compare the two.`
   Leave a `wait` key at `'trial'` with its description as it is. A setting is written only from a line printed under
   `### Settled by the written rule`. If the report exited 1 and printed that section (unreadable Codex records,
   `codex-helper-trial-report.mjs:1954-1956`, where the rule has already answered `off` and `economy`), act on its lines
   as above; if it printed no such section (a crash, or the output file could not be written), change nothing, keep the
   last 20 lines of the `.err` and `.txt` files (no ids) in history, and write LC4 with that reason.

**Tests:** `npm run test:quiet -- src/main/cli/adapters/codex/codex-thread-policy.spec.ts src/main/core/config/settings-control-policy.machine-session.spec.ts src/main/core/config/settings-control-policy.keys.spec.ts`.

**Done when:** each half is written in Status as set, with its "For James:" line, or as a dated live check; code defaults
match what was set.
- [x] Presence check done and result in history.
- [x] Report, JSON and pass rates run; settled lines, figures and pass rates recorded, or LC4 written.
- [x] Each half acted on exactly as its settled line says and read back; `wait` and `economy-in-14-days` written as dated checks.
- [x] Each settled half has its "For James:" line in Status and in the job's summary: what was missing, any helper seen on
  the "off" side, and for `economy-in-14-days` the chat figures and the date.
- [x] Code defaults changed for each key that was set, with pinned tests, and that key's Settings description no longer
  says a trial is the default.

## Step 6. Start-clean hint for every Codex chat that starts helpers (S; list item S5)

The hint is the second sentence only for full-level chats, because the first sentence would make full-level chats start
fewer helpers. Full-level chats in a running trial must not get it: the chat half compares it.

**Build:** in `codex-thread-policy.ts` split the hint text into its two sentences. `helperAgentConfig(level, chat)` (`:65-76`)
takes whether the chat setting has left `'trial'` (`resolveCodexThreadPolicy` knows `selected`, `:91`) and sets: level
`economy` (any setting): both sentences, as now; level `full` in a chat with the setting not `'trial'`: the second
sentence only; level `off`: none; non-chat: none. The remote-worker path (`noPerThreadConfigPolicy`, `:139-152`) has no
settings store, so it applies the same text for the level it was sent; note in the code comment that the trial is the one
case it cannot see. Update the comment above `:71` and the settings label text in `settings-metadata-runtime.ts` for
`codexHelperAgentsChats` if it describes the hint. Do not touch Harness work or the skills cap.

**Tests:** `codex-thread-policy.spec.ts` (lines 39-41, 126, 173-178 pin today's behaviour): economy chat both sentences;
full chat with setting `'full'` second sentence only; full chat with setting `'trial'` none; off none; plan-queue none;
worker path per level. `codex-thread-requests.spec.ts:129-134` still passes.

**Done when:** a full-level chat outside a trial carries `fork_turns="none"` guidance and one inside a trial does not.
- [x] Hint text is two sentences used by level as above, with the comment updated.
- [x] `resolveCodexThreadPolicy` passes whether the chat setting is `'trial'`; the worker path is covered.
- [x] Tests pin each case and the settings label is accurate.

## Step 7. End the skills-list trial (S; list item S5)

It has no measure and no end date (October's T5 said only "try"). It ends with the list shown.

**Build:**
- Live setting: presence check as Step 2 box 1; then `$AIO_MCP settings set codexCheckerSkillCatalog '"full"'` and read it
  back. If it cannot run, write LC6 (same command).
- Remove the trial: delete the `'trial'` value, `codexCheckerArm`, `CHECKER_CATALOG_TRIAL`, `CodexCheckerArm`, the
  `checkerArm` field and its uses in `codex-thread-policy.ts`, and the log field wherever it is written
  (`rg checkerArm src scripts`; update the report's readers). `codexCheckerCatalogSetting` returns `'full'` for anything
  that is not `'omit'`, so a stored `'trial'` reads as `full`. Change the default (`settings-defaults.ts:172`), the types
  (`token-trial-settings.types.ts:10`), `settings-control-policy.ts:241`, `settings-validators.ts:155` and the metadata
  entry (`settings-metadata-runtime.ts:82-91`: two options, description without "Trial is the default"; December plan 08 changes "checkers" to "reviewers" in the same entry, so keep whichever of the two words the entry has when this step runs). Check what the
  settings store does with a stored value the validator no longer accepts; if it would reset to the default that is fine
  (`full`), otherwise normalise `'trial'` to `'full'` on load, with a test.
- Keep `omit`, `skillCatalogOmitted` and the required-skills delivery.

**Tests:** `codex-thread-policy.spec.ts:98-101,200-205,277-301`, `settings-control-policy.keys.spec.ts:99-100`,
`codex-exec-skills.spec.ts`, `remote-cli-spawn-params.spec.ts:29`; add: a stored `'trial'` resolves to a shown list; `omit`
still omits for verifiers only.

**Done when:** no `trial` value or checker-half code remains for this setting and the live setting is `full` or LC6 exists.
- [x] Live setting written and read back, or LC6 written.
- [x] Trial value, half-selection and the `checkerArm` field removed with every caller changed.
- [x] Stored `'trial'` handled with a test; `omit` unchanged and tested.

## Step 8. Two read-only findings on Codex (S; list item S5)

Both are "find out why" items. Output is a written finding; a fix is built only where the cause is a small defect in
Harness's own code. Run on this Mac only (presence check as before); otherwise write LC7.

**Build:**
- Turns that carried on after the nudge: from the session-policy log's `turn-share` rows (written by
  `codex-turn-ceiling-controller.ts:256-285`), take the chat rounds between 15 and 18 November 2026 above 150 million tokens
  (the list counted 22) and count how many have `wrapUpDelivered` true. Rule: if most were delivered, the finding is "by
  design: Decision 16 nudges and never stops a chat" and nothing is built; if most were not delivered, that is a defect in
  delivery: find why in `deliverWrapUp` and its caller and fix it if the fix is within one function, otherwise file it
  (`node scripts/next-lt-id.mjs --reserve`, then an index row in `docs/plans/livetest-remediation-register.md`).
- Review runs that fail to execute (the list: 262 of about 1,320): start from the cost-attribution rows,
  `reviewDispatch` against `reviewLifecycle` per `correlationId` (`src/main/orchestration/review-dispatch-ledger.ts`,
  `cost-attribution.ts:99`); this is a guess at where the list's count came from, so say in the finding if it matches
  1,320 and 262 or not. Group the dispatches with no lifecycle row by the error in the app log's review lines (counts
  only), and apply the same rule: a defect with a one-function fix is fixed with a test, anything larger is registered.
- Write both findings in the history file (counts, cause, action) and one line each in the live-check file's closing note.

**Tests:** only if a fix is made, in the spec beside the changed function.

**Done when:** each finding has a counted cause and an outcome (by design, fixed, or registered), or LC7 exists.
- [x] Nudge finding written with the delivered count and outcome, or LC7.
- [x] Review-failure finding written with counts, cause and outcome, or LC7.
- [x] Any fix has a test; any defect too large is in the register with a reserved id.

## Step 9. Documents, live-check file and closing (S)

**Build:**
- Update what the work made untrue: `docs/AIO_MCP_CLI.md` and `docs/llm/AIO_MCP_CLI_REFERENCE.md` if they list
  `claudeHelperAgentModel` values or the trial keys (`rg -n "claudeHelperAgentModel|codexCheckerSkillCatalog|codexHelperAgents" docs/*.md docs/llm`);
  the in-app text of the Settings entries touched (Steps 3, 5, 6, 7; after Step 5 no description may say "Trial is the
  default" for a key whose default is no longer `trial`: `rg -n "Trial is the default" src`). The four trial boxes in October's Phase 1 live-check file are struck in Step 1, not here. In
  `docs/plans/2026-12-06-finish-oct2-phaseA_prompt.md` nothing is edited either: box CO6 already points here.
- Write `docs/plans/2026-12-06-dec-02-close-the-trials_plan_livetest.md` with the header block copied from
  `2026-12-03-spare-weekly-usage_plan_livetest.md` (defect box, "Before continuing, read
  `docs/plans/livetest-campaign-runbook.md`") the four paragraphs "Live checks" gives for the top of the file, and each item in "Live checks" below as a `- [ ]` box.
  Under the paragraphs copy from Status every line a later check reads, since the plan is closed by then: each
  "<trial> set to <value> on <date>" line, "wording due <date>", every "For James:" line, and for an
  `economy-in-14-days` answer `chats due <date>`.
- Rewrite Status as built: what ran, each setting's value and date, which checks are open, nothing appended. Keep every
  "For James:" line already in Status word for word (they are how James is shown what was missing, a helper seen on the
  "off" side, and the chat figures with their date); shorten the other text to fit. Do not rename the plan; the queue
  closes it.

**Tests:** none beyond the final gate.

**Done when:** the live-check file lists every deferred or dated item with exact commands, opens with the four paragraphs
and the result and date lines copied from Status, and Status is rewritten.
- [x] Documents that name changed settings or values are updated, and `rg` finds no stale trial wording.
- [x] The live-check file exists with the remediation header, the four paragraphs, the result and date lines copied from
  Status, and every item below that applies.
- [x] Status is rewritten as built, within 1,500 characters, one block, with every "For James:" line kept.

## Acceptance criteria

- The Claude report knows Fable, compares like halves, and prints a settled line; each of the four routes has a test.
- `claudeHelperAgentModel` is no longer `trial` in James's settings and in code, or LC1 is open with its reason.
- `sonnet-final-review` exists, survives `resolveClaudeHelperAgentModelSetting`, changes only the delivered sentence, and
  `--final-review-compare` decides keep or revert.
- The Codex report prints a settled line for each half, with the report's own verdict and pass rates beside it.
- Harness work is `off` or `full` and chats `economy` or `full`, or dated checks LC4/LC5 are open.
- For every trial settled while the plan is open, Status and the settling job's summary carry one "For James:" line (a
  trial settled later by a live check has it in that check's summary and in the live-check file; no live check writes
  the plan): what could not be
  measured, any helper seen on the "off" side, and, where chats passed both tests, the figures and the 14-day date.
- Full-level Codex chats outside a trial get the second sentence; the trial's own chats do not.
- No `trial` value or checker-half code remains for the skills list; stored `trial` shows the list.
- No Settings description says a trial is the default for a key whose default has moved.
- Both Codex findings are written down with counts and an outcome.

## Live checks

Moved to [2026-12-06-dec-02-close-the-trials_plan_livetest.md](2026-12-06-dec-02-close-the-trials_plan_livetest.md).

## Not in this plan

- Q3's scheduled live-check run and the "needs you" list: December plan 05. The nightly run of live-check files these
  items use comes from plan 01; until it exists they are run by hand or by the next campaign.
- Cutting what a session is given at its start (S2 to S4, S6, S10, S11): plan 11. Scheduled jobs' model changes (Q4 to Q6,
  S7): plan 07. The output-compression (RTK) trial's dated run (S8) and S9: plan 12.
- A lower thinking level for helpers, one model forced on every helper (`CLAUDE_CODE_SUBAGENT_MODEL_FORCE`), a Codex
  272,000-token limit on James's own chats: the rejected register and James's earlier decisions stand.
- A pass-rate gate for the Codex trial, per-round checker history, and any change to the Codex nudge's behaviour (Decision 16).
- This plan stays on plan files and live-check files as they are today; when the autonomy plan's later phase moves
  outstanding work into Linear (M2), the dated checks above become tickets with the same dates and commands.

## Verification

Per step, `npm run test:quiet -- <the specs named in the step>`. Then `npm run checks` and `npm run test:quiet` as the
final gate. Steps 2, 5, 7 and 8 also record the exact commands they ran and their outputs (without ids) in the history file.

## Rules for each step job

- Read `AGENTS.md` and this plan's "Read first" before editing; only edit the files a step names.
- Do every open box in your step and tick only those; keep one Status block, rewritten in place; write round notes to
  `<plan-stem>_history.md` at the absolute path the job prompt gives, in the root checkout.
- Never rename the plan `_completed`. A live check never writes this plan or its history file. Defer any check that needs the app, a restart, a sign-in or a date to the live-check
  file, and write its exact command there.
- Commands that read James's data are read-only and run only as written. Writing a setting is limited to the four keys in
  "What this plan decides". Never print ids, socket values or secrets, and do not start, stop or change any queue or job.
- Generated files (`npm run generate:ipc`, `generate:aliases`, `generate:architecture`) are only needed if a step adds a
  channel or alias; none should.
