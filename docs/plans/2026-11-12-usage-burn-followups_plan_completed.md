# Usage burn follow-ups (12 November 2026)

## Status

- **State:** all items implemented and verified in-loop: item 1 (live cost updates), item 2 (helper spend in cost breakdowns), 3.0 (resume-behaviour experiment), 3.1 (stopped-helper capture, reporter, persistence), 3.2 (carry-on notice, house-style wording, one-time delivery), 3.3 (account-only handoffs use `native-resume`). Fresh-eyes gate round 1 FAIL findings fixed: the helper figure now accumulates `helperTranscriptCost` (was `usage.cost` → 0) with tests, the missing item-2 unit tests added (transcript sum + summary), unplanned production changes recorded in history. Gates green after the fix: `npm run checks` 7/7, `npm run test:quiet` 3,709 files / 47,049 tests.
- **Next:** fresh-eyes gate round 2 must return `VERDICT: PASS`, then rename this file `2026-11-12-usage-burn-followups_plan_completed.md` (no spec file exists for this plan).
- **Decisions taken:** item 2 is reduced to a helper breakdown; booking "lost" spend is dropped (gap 0–8% a day). 3.0 verdict: `--resume` continues a helper via SendMessage, `--fork-session` loses it → 3.3 goes ahead (account-only handoffs to `native-resume`). 3.1 captures only helpers with non-final usage samples; a helper already flushed by an in-buffer `result` is treated as finished and not captured at exit (accepted: spend is still counted).
- **Open:** none in-loop. Three checks need a rebuilt app and two Claude profiles and are deferred in `2026-11-12-usage-burn-followups_livetest.md` (live cost updates, helper spend line, stopped-helpers carry-on after account switch).
- **Pointers:** Background, Item 1, Item 2, Item 3, Verification, Seen but out of scope; `2026-11-12-usage-burn-followups_history.md` for 3.0 evidence and the verification round (gate round 1 findings, fixes, unplanned production changes).

## Background (investigation on 12 November 2026)

James asked why usage felt so fast on 12 November. Findings, priced at the repo's rates (`src/shared/types/provider.types.ts` `MODEL_PRICING`; `src/shared/data/model-pricing.ts` cache-read multiplier 0.05 for Opus/Sonnet 5.5):

- **Today was not heavy.** Claude, from the session logs in `~/.claude/projects`, priced: 8 Nov $2,100, 9 Nov $1,884, 10 Nov $2,089, 11 Nov $727, 12 Nov $820 to 18:40. The weekly allowances were spent on 8–10 Nov. By midday on the 12th, two of the five Claude profiles had hit their weekly limit (resetting Fri 13 Nov 22:00 and Mon 16 Nov 22:00) and two others were giving weekly warnings, so each five-hour window ran out in one to three hours.
- **Correction to the first answer given to James:** that answer priced cache reads at 10% of input rather than 5%, which roughly doubled every dollar figure. It also said the cost log does not count helper agents at all, which is wrong (see Item 2). Ratios between days were broadly right.
- **Cost log vs logs:** Harness's cost log (`<userData>/cost-attribution/`) Claude totals: 8 Nov $2,098, 9 Nov $1,903, 10 Nov $1,981, 11 Nov $689, 12 Nov $751 to 18:40. That is within 0–8% of the session logs.
- **Waste from restarts:** one chat session in `/Users/suas/work` ran the Desk test clean-up and two Dingley follow-ups through coordinators, workers and reviewers. On the 12th it spent $227 (28% of the day). Each time its program was stopped (limit, hibernation, account switch), the whole set of helpers was started again from scratch: at 00:10, 09:21, 14:39, 15:14 and 18:31. The Desk batches U3b and W4f were each started at 14:43, 15:16 and 18:32. Across all sessions, 37 helpers ($115 of spend) ended cut off by an interrupt or a limit message.
- **Not a fault:** five identical "BE4 worker" helpers at 10:09 were one worker deliberately splitting itself into forks (`subagent_type: fork`). Two Harness sessions did not run the same conversation at once (instance `cra4rtycj` hibernated and was ended before `cjo0irzi8` resumed session `90419e72`).
- Investigation scripts: `_scratch/token-burn/` (disposable).

## Item 1: live cost updates are rejected

**Defect (reproduced from logs):** since commit `3db6563eb` (6 Nov), `CostEntry` carries `origin` (`src/main/core/system/cost-tracker.ts:50-51`, set at `:382`). The renderer event schema `CostEntryEventSchema` is `.strict()` and has no `origin` (`packages/contracts/src/schemas/cost-events.schemas.ts:9-29`). `validateRendererEventPayload` (`src/main/event-bus/renderer-event-validation.ts:206`) therefore drops every `cost:usage-recorded` event: 1,065 drops logged on 12 Nov ("Unrecognized key: \"origin\""). The Costs page live update (`src/renderer/app/features/cost/cost-page.component.ts:382`) and each session's running cost (`src/renderer/app/features/instance-detail/session-status/session-status.service.ts:17`) never receive them. This is the same class of defect as LT-100 (`isEstimated`, `renderer-event-validation.spec.ts:748`).

**Change:**
1. Add `origin: z.string().min(1).max(100).optional()` to `CostEntryEventSchema`, matching how `cost-attribution.ts` treats `origin` as an open tag.
2. Stop the next field from slipping through the same way: add a compile-time assertion beside the schema that every key of the main-process `CostEntry` is a key of `z.infer<typeof CostEntryEventSchema>`. The check must fail `npm run typecheck` when a field is added to one but not the other. If `CostEntry` cannot be imported into `packages/contracts` without a layering break, put the assertion in a main-process file that imports both (for example beside `cost-handlers.ts`).
3. Tests: a `renderer-event-validation.spec.ts` case that a payload with `origin: 'user'` is accepted. Update `cost-tracker.spec.ts:312`-style checks so an entry recorded with `origin` still parses with `CostEntryEventSchema`. Run it before the fix to confirm it fails, then after.

**Checks:** targeted specs; typecheck. The dev-app confirmation (a turn's cost appears on the Costs page and in the session status without a reload) is deferred to [the livetest doc](2026-11-12-usage-burn-followups_livetest.md) check 1.

## Item 2: show helper-agent spend in the breakdown

**What is true today:** a Claude turn's cost is the change in the Claude program's running session total (`src/main/cli/adapters/claude-session-cost-ledger.ts` `settle`; `claude-cli-adapter.ts:1049-1056`). That total already includes helper spend made before the turn's `result`, so helper money is counted inside the parent's turn. Each finished helper also gets its own row (`src/main/instance/instance-communication-provider-events.ts:56-73`: `purpose: 'subagent'`, `costKnown: false`, no usage). `CostPurposeSummaryService` skips those rows (`src/main/core/system/cost-purpose-summary.ts:16-20`). So the "Where your usage went" view cannot say how much of a session's spend was helpers. Measured on the 12th, helpers were 41% of Claude spend ($337 of $820).

**Change:**
1. When a helper finishes, or is flushed because its process ended (`ClaudeSubagentUsageTracker.flush`), sum the usage in its own transcript and attach it to the existing helper row. `enrich()` in `src/main/cli/adapters/claude-subagent-usage.ts` already locates `agent-<id>.jsonl` through `locateClaudeSubagent`.
   - Fields: input, output, cache read, cache write (5-minute and 1-hour split from `usage.cache_creation`), the model per message, and a cost from `computeProviderTokenCost`.
   - Read the file line by line, with a size ceiling and fail-soft handling. Do not block the turn: do the read after the finish event, off the stream handler.
   - Deduplicate by message id, because one response can be written as several lines.
   - Read no model-written text; keep the module's existing rule that only scalar fields leave it.
2. Mark these rows as a breakdown of spend already inside the parent turn (for example `includedInParentTurn: true`). Keep them out of totals so nothing is counted twice; `isCall` already excludes `subagentUsage` rows, so leave that.
3. `CostPurposeSummaryService`: add a helper figure to the totals and to each purpose row ("of which helper agents: $X"), computed from these rows. Add the field to `CostPurposeSummary` in `src/shared/types/cost-purpose.types.ts` and to any IPC schema that carries it.
4. Costs page: show that figure as one plain line under each row and the total. Read `docs/screen-and-wording-guide.md` first and apply its section 6. No new page or chart.

**Dropped (with reason):** booking helper spend that happened after the parent's last report and was never counted. The measured gap between the cost log and the full logs is 0–8% a day. Reopen if the helper figure from step 1 shows helpers' own totals exceeding the parent turns' totals by more than 10% on a normal day.

**Checks:** unit tests for the transcript sum (deduplication, a missing file, an oversize file, the 5m/1h split, a mixed-model transcript, `<synthetic>` records ignored). Summary tests showing helper money appears in the breakdown but not in totals. The dev-app confirmation of the helper line is deferred to [the livetest doc](2026-11-12-usage-burn-followups_livetest.md) check 2.

## Item 3: carry on stopped helpers instead of restarting them

**What happens today:**
- An account-only switch resumes the Claude conversation with `--fork-session`, so it gets a new session id (`src/main/instance/lifecycle/runtime-reconciler-plan.ts:97-104`; `runtime-reconciler.ts:353`). The same applies after a usage-limit park and when a hibernated session wakes.
- Background helpers run inside the old Claude process and die with it. No completion message ever reaches the resumed conversation.
- The model is told only "Account switched: … The same conversation continues on the new account." (`src/main/instance/lifecycle/runtime-change-notices.ts:139-150`). It cannot tell which helpers were stopped or how far they got, so it starts them again.
- Harness already knows which helpers are live: `InstanceAsyncWorkRegistry` tracks `subagent` work from `task_started` and `task_notification` frames. `ClaudeSubagentUsageTracker` maps each tool-use id to the helper's agent id. But `bindBackgroundWorkTerminationReporter` clears that registry when a new runtime binds (`src/main/instance/instance-background-work-runtime.ts:16-17`), and the Claude adapter has no stop reporter; only Codex has one (`codex-app-server-adapter.ts:472`, `codex/codex-background-work-termination.ts`).
- Claude Code 2.1.322 can resume a helper from its saved record. Its binary has `subagent_resume_*` refusals, including "it never ran here, or they did not survive a restart of the server that runs the session". Whether that works after a process restart, after `--fork-session`, or under another `CLAUDE_CONFIG_DIR` is unverified.

### 3.0 Test what the Claude program can resume (do first)

In a scratch folder outside the repo, using the installed Claude program on a cheap model:
1. Start a session in print mode with stream-json. Have it start a background helper that does a slow, countable task (for example writes `step-1` … `step-20` files, one every few seconds). Kill the process at about step 8.
2. Resume with `--resume <id>` (same session id) and ask it to continue that helper by its agent id with SendMessage. Record whether the helper continues from step 9 with its context, refuses, or starts over.
3. Repeat with `--resume <id> --fork-session`.
4. Repeat 2 under a different `CLAUDE_CONFIG_DIR` whose `projects` points at the same store (the account-switch shape here).
5. Repeat 2 with a helper that started its own helper, to see whether the nested one can be continued.

Record the commands, outputs and verdicts in `2026-11-12-usage-burn-followups_history.md` beside this plan, and rewrite the Status block.

### 3.1 Keep the list of stopped helpers

When a Claude runtime is torn down (account handoff, limit park, hibernation, crash recovery, app shutdown):
- Before the registry is cleared, take the instance's live `subagent` work.
- For each item, record the tool-use id, the agent id (from `ClaudeSubagentUsageTracker`, or `locateClaudeSubagent` by tool-use id), the old CLI session id, the helper's transcript path, its last tool-use count and its last activity time.
- Implement this as a Claude stop reporter, following the Codex `setBackgroundWorkTerminationReporter` pattern so `bindBackgroundWorkTerminationReporter` handles it the same way. Persist the list in session continuity state, as `persistHibernationStopNotice` does, so it survives an app restart.
- Do not read the helper's description or other model-written text from its files. The resumed model already has its own Agent call for each helper and can match by tool-use id.

### 3.2 Tell the resumed conversation

Deliver one notice with the next prompt after resume (the same `next-prompt` delivery the account-change notice uses, or the continuity preamble queue for wakes and limit resumes):
- It names each stopped helper by its Agent call (tool-use id) and agent id.
- It says the helper did not finish, gives its last activity, and points to its saved transcript.
- It tells the model to continue each one rather than start a fresh copy. Use the method 3.0 proved: SendMessage to the agent id if resume works; otherwise start one replacement that first reads the stopped helper's transcript and checks the files it changed.
- It tells the model to start nothing again for helpers that already finished.
- Write the wording to `docs/prompt-engineering-house-style.md`.
- Show James a short visible line too: "N helper agents were stopped by the account switch; the session was told to carry them on."
- Remove the stored list once delivered.

### 3.3 Only if 3.0 shows forking blocks resume

If helpers resume after `--resume` but not after `--fork-session`, change account-only handoffs on a shared session store from `native-resume-fork` to `native-resume`. Do this in `planContinuity`, `runtime-reconciler-plan.ts:97-104`. Check before changing:
- The reconciler terminates the old process before spawning the new one, so two processes never write one session file.
- `ClaudeSessionCostLedger.onSpawn('resume')` still seeds correctly.
- The account-pools rule in `2026-09-13-provider-account-pools_plan_completed.md` item 22 is still met: a fork starts a new session, and this would not be a fork.

Update the reconciler-plan tests. If resume fails in both cases, skip 3.3 and rely on the "replacement reads the old transcript" route in 3.2.

**Checks:** unit tests for capture before clearing, persistence across a simulated restart, notice wording and one-time delivery, and no notice when nothing was running. The live check with two Claude profiles (background helper, forced account switch, resumed session carries the helper on) is deferred to [the livetest doc](2026-11-12-usage-burn-followups_livetest.md) check 3 under the Live-Test Deferral rules.

## Verification (all items)

- Targeted specs while working: `npm run test:quiet -- <spec>`.
- Final gates: `npm run checks` and `npm run test:quiet`.
- Completion fresh-eyes gate with a separate reviewer using `task-completion-gate`; fix and re-run until `VERDICT: PASS`.
- Then rename to `_completed` per the plan lifecycle.

## Seen during the investigation, not in this plan

- 18:26–18:30 on 12 Nov: for instance `cjo0irzi8`, "Sibling pool account became available while parked" fired every minute and was refused as `busy` four times. The instance had been left in `interrupting` since 15:32 ("Illegal lifecycle transition blocked"). At 18:30:51 a runtime change was applied (new pid) while the same pass reported `apply-failed`. It cost no tokens and delayed the switch by about four minutes. Reproduce before filing it as an `LT-` item.
