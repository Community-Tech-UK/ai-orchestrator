# Leaner sessions and honest numbers (December plan 11 of 13)

## Status

On main: yes (this landing commit)
All ten steps are built. The Costs page includes helper tokens from per-model figures. Step 1 checks 1 to 3 booked
$0.30 for rising counters, $0.50 for a falling bill with rising counters, the full $0.40 for a real reset and no
per-model rows for a dollar-only seed. Continued helpers count only new usage within an app run. Cost rows label
turn starts and Statistics no longer shows the empty token total.

Scheduled jobs skip lessons, map and wake text. Ordinary queue workers and jobs with ten quiet runs skip browser
and desktop guidance. Maps fit provider budgets, indexing allows 20,000 files and hints expire from prompts after
30 days. Missing-tool rules live in the tool description. Claude and OpenCode avoid duplicate instruction files
where confirmed. Model, provider and agent-mode swaps retain the governing instructions.

Ready for independent verification. See [round evidence](2026-12-06-dec-11-leaner-sessions-honest-numbers_plan_history_7d6ede7f77438664198ef7f9f5d685ddd590b6483aa760a5c51d38aaac2e9ed8_completed.md).
The queue owns closure. [LC1 to LC7](2026-12-06-dec-11-leaner-sessions-honest-numbers_plan_livetest.md) remain open for
the separate live run after closure. The map trial ends on 20 January 2027.

## In plain English

The Costs page will stop under-reporting. Today it leaves out the work your helper agents do, so its token totals are
about two fifths too low and disagree with its own "by model" table. After this, the totals, the per-session column and
the "by purpose" rows include helpers, and two faults that made some turns count a whole chat's running total are
repaired, so the dollar figures stop jumping. The Statistics page's "Total Tokens" box, which always shows 0, goes away.

Scheduled jobs and queue workers start with less text they do not use: no repository map, lessons or saved hints for
scheduled jobs, and no browser instructions for a job that has not touched the browser in its last ten runs. Old saved
hints stop being shown after 30 days (they stay on the Memory page). A map that is trimmed anyway is now built at the
size that is kept, and for at least two weeks (six at most) it is tried on and off to see whether it helps at all. Changing model or account in
the middle of a chat keeps your full instructions.

You have nothing to do. One check, dated, decides whether the repository map stays.

## Goal

Make the token numbers Harness shows add up, and take avoidable text out of sessions nobody is watching, without adding
any question, gate or setting. Every part is small in tokens; the value is honest figures and less clutter.

## Read first

No standalone spec; the source is `claude_dec-todo.md`, items S2, S3, S4, S6, S10 and S11 (read the section opening
`## S. Spend fewer tokens` first: its helper-token figures were corrected several times), linked as
[the list](../../claude_dec-todo.md). Also:

- `AGENTS.md` and `docs/decisions/rejected/` (all files). This plan revives nothing there. In particular
  `context-and-loop-strategies.md` ("Hide fixed context overhead": the context display must keep showing the tax) and
  `provider-and-account-policy.md` (your connectors and plugins stay in machine-started sessions) bound S3.
- `docs/screen-and-wording-guide.md` and `docs/angular-conventions.md` (Steps 3 and 4 touch the Costs and Statistics pages).
- `docs/prompt-engineering-house-style.md` (Steps 5, 7 and 9 change text a model reads).
- `docs/plans/livetest-campaign-runbook.md` (Step 10 writes the live-check file).
- `src/main/cli/adapters/claude-session-cost-ledger.ts` and its spec, `claude-subagent-usage.ts`,
  `claude-subagent-meta.ts`: the two counts S2 repairs.
- `src/main/instance/instance-system-prompt.ts`, `lifecycle/runtime-reconciler.ts`, `lifecycle/agent-mode-change.ts`.
- `src/main/context/prompt-budgets.spec.ts` and `src/main/mcp/tool-schema-budgets.spec.ts`.

## Current state and cautions (read at `ae12bdf31`)

**S2, the two counts.**
- `ClaudeSessionCostLedger.settle` (`claude-session-cost-ledger.ts:29-45`) decides a "reset" with two tests at `:34-35`:
  A) `resumePending && reportedTotalUsd - baseline < 0.8 * mainThreadPricedUsd`, and B) `reportedTotalUsd < baseline`.
  On a reset the turn takes the provider's whole running total as its own, dollars and per-model tokens
  (`:42`, via `modelDifferences(reportedModels, undefined)`). A third check inside `modelDifferences` (`:48-61`) takes one
  model's row whole when any one of its figures is lower than before.
- Caller: `settleResponseUsage` in `claude-cli-adapter.ts:1064`; `buildArgs` seeds the ledger on every spawn from the
  transcript (`:1050-1056`, `readLastClaudeCostState` in `claude-transcript-registry.ts:82-111`). That seed has dollars
  but may have no per-model figures (`:102-104`); the ledger then holds a dollar baseline and no model snapshot, and
  the first turn books the provider's whole per-model row (`:36-40` path with `this.models` undefined). That is a third
  candidate cause the list does not name. The same adapter-proxy code exists at `src/main/cli/spawn-worker/cli-adapter-worker-proxy.ts:362-363,661-665`.
- The price table (`src/shared/data/model-pricing.ts:47,172-179`) has no Fable 5.2 entry, so that model is priced at the
  default $3 and $15. By reading, an under-priced model makes test A fire less often, not more, so a missing price is not
  a likely cause of test A firing. Step 1's test decides. No Fable 5.2 price exists anywhere in the repository, so none is added.
- Helper count: `ClaudeSubagentUsageTracker.enrich` (`claude-subagent-usage.ts:162`) sums the helper's whole
  transcript file each time a run of that helper ends (`sumClaudeSubagentTranscriptUsage`, `claude-subagent-meta.ts:208-256`).
  `finished` (`:85`) stops a repeat of the same tool-use id only; a helper that is continued has a new tool-use id and the
  same agent id (`agentIds`, `:94`), so its file is summed again from the start.
- The Costs page: `buildCostSummary` (`core/system/cost-summary-builder.ts:15-37`) adds `entry.inputTokens` and the other
  main-conversation fields to the headline totals and to `bySession.tokens`, but builds `byModel` from `entry.byModel`
  (`:21`). `CostPurposeSummaryService` (`cost-purpose-summary.ts:22-60`) adds `record.usage` (main conversation) to its rows.
  `recordCompletionCost` (`instance/communication-completion-cost.ts:57-180`) books `response.usage.byModel` to the
  tracker (`:110,140`) but writes only main-conversation tokens to the attribution row (`usage` at `:117,151`).
- Statistics page: the tile reads `stats()?.totalTokens` (`features/stats/stats-page.component.ts:121`, normalised at
  `:815,832`); the main-process `AggregatedStats` has `totalInputTokens` and `totalOutputTokens` and no `totalTokens`
  (`core/system/usage-stats.ts:65-80`), and the only writer of tokens is `STATS_RECORD_MESSAGE` (`ipc/handlers/stats-handlers.ts:85`),
  which nothing in the app sends. Read in the code, not on screen.
- What started a turn: `InternalInputSource` (`shared/types/input-provenance.types.ts`) already names carry-on
  (`async-work-continuation`, `announce-then-halt-continuation`), check-in (`waiting-check-in`) and resume after a limit
  (`provider-limit-resume`). It is known at `InstanceCommunication.sendInput` (`instance-communication.ts:614`, option `internalSource`)
  but not recorded on the cost rows. A send can be automatic without that option: Harness's own test,
  `isAutomaticInstanceInput` (`instance-input-cancellation.ts:62-64`), also counts `autoContinuation`, `automatedInput` and
  `crossSessionSourceId`, and another session's message arrives with the last one only (`cross-session-messaging.ts:110-114`).
- **File length limits.** `npm run check:ts-max-loc` fails a listed file that is longer than its ceiling plus 50
  (`scripts/check-ts-max-loc.ts:42-45,705-708`); the ceilings "must never grow" (`:58-62`). Three files this plan touches are
  at or near that edge: `instance-manager.ts` (2,532 lines, ceiling 2,482: no room), `plan-queue-item-flow.ts` (943, ceiling
  893: no room) and `runtime-reconciler.ts` (904, ceiling 856: two lines). `instance-communication.ts` (2,588, ceiling 2,557)
  has 19. `src/main/cli/spawn-worker/cli-adapter-worker-proxy.ts` (700, not listed, plain limit 700: no room) is named in Step 1, which keeps the repair in the ledger file. Steps 4, 5 and 9 are written so that none of the first three grows; this plan raises no ceiling. Count the file
  before and after (`wc -l`), because `main` moves.

**S3.** `instance-system-prompt.ts` adds the project brief (`:274`), lessons (`:318`), repository map (`:339`) and wake
context (`:368`) for any depth-0 non-member session. `machineSessionReasonOf` (`shared/utils/machine-session.ts:8-16`) returns
`'automation'` for a scheduled job (metadata `automationId` or `spendPurpose` `automation`). Browser and desktop texts are
added in `getAdapterGuidanceBlocks` (`cli/adapters/adapter-spawn-helpers.ts:319-349`) from the spawn options alone; the
tools themselves are attached through `SpawnConfigBuilder`. A precedent for per-session state by instance id is
`lifecycle/linear-run-session-scoping.ts` (set at `instance-lifecycle.ts:1332`, cleared at `:1346` and
`instance-manager.ts:802`, read at `adapter-factory.ts:240`). Browser calls are recorded per instance in
`browser_audit_entries.instance_id`; a scheduled job's runs and their instances are in `automation_runs`
(`instance_id`, `automation_id`) and `automation_run_usage`. No table records desktop-control calls. A queue worker is
spawned at `plan-queue/plan-queue-item-flow.ts:333` with no live-check flag; the checker gets `planQueueLiveChecks` at
`plan-queue-checker-spawn.ts:63` for `run.kind === 'livetests'` or a capability repair. Since commit `435be30b4` Linear
ticket sessions have neither tool (`mcp-role-policy.ts:27-43`); this plan leaves that alone.

**S4.** The map is built to `repoMapTokenBudget` (default 2,000, `settings-defaults.ts:440`; used at
`instance-system-prompt.ts:345`) and then cut by the budgeted composer to 3,200 characters, times 1.5 for Claude
(`context/budgeted-system-prompt.ts:12-19,38-46`); `estimateTokens` is characters divided by 4. The brief's index line
comes from `codeIndexCandidates` (`memory/project-memory-brief-worker.ts:121-149`; `project-memory-brief.ts` has a twin,
`codeIndexStatusToCandidates`, at `:496`), written whenever status is not `never`, including `failed`. The index gives up
above 5,000 files, counted by its own walk of the folder before it starts (`project-code-index-bridge.ts:32,384-388`), and
also has a 250 MB and a 100,000-symbol cap (`:33-34,209-221`). It then copies from the same store the repository map reads
(`:82-98`; `repo-map-service.ts:142-147`), so the list's "two separate stores" is not so: the file count is the only thing
that fails this repository. Wake hints are ranked by importance
then date with no age limit (`memory/wake-context-builder.ts:157-215`, two queries in `generateL1`); the brief also lists
hints through `readModel.wakeHints` (`project-knowledge-read-model.ts:144-166`), a read model the knowledge page also
uses. `memory/memory-removal-suggestions.ts` only suggests. The session-policy log (`core/system/session-policy-log.ts`)
is the existing home for trial records and `readSessionPolicyEvents` reads them.

**S6.** `capabilityRules` (`plan-queue/plan-queue-capability-prompts.ts:13-26`, about 2,400 characters) is added at
`plan-queue-prompts.ts:174` (worker), `:521` (triage), `plan-queue-ticket-prompts.ts:82`, and inside
`capabilityCheckerRules` (`:36`, called at `plan-queue-prompts.ts:476`). The `remote` variant (`:17-19`) is for computers with
no Harness tools and must stay whole. The tool is `plan_queue_report_capability_gap` in `mcp/plan-queue-capability-tools.ts:6-9`.
The core tools always listed are only `automation_result`, the four remote-worker tools, `list_settings` and `get_setting`
(`mcp/orchestrator-mcp-deferral.ts:28-33`), so under deferral (the default, `settings-defaults.ts:228`) a plan-queue tool's
description reaches a session only through tool search and `tool_describe`; Codex gets the "stable" form
(`orchestrator-tools-mcp-config.ts:58-67`), where `tool_describe` returns the full description
(`orchestrator-mcp-stable-tools.ts:29-37`). Claude with its own tool search on is "eager" (same file `:63`), which lists every
description up front, so nothing is saved there.

**S10.** `claudeOwnedPaths` (`core/config/native-instruction-ownership.ts:69-101`) treats only `claude`-kind files and their
`@` imports as loaded by Claude; a project `AGENTS.md` is not. The resolver looks for `CLAUDE.md`, `.claude/CLAUDE.md` and
`AGENTS.md` in the project root only, never `CLAUDE.local.md` or a folder above (`instruction-resolver.ts:224-258`), and for
`~/.claude/CLAUDE.md` but no `~/AGENTS.md` (`:204-218`). OpenCode's native-owned kinds are `agents` only (`:120-121` of the
ownership file) and OpenCode is started with `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT=1` (`cli/adapters/opencode-adapter-factory.ts:149`).
The one caller that removes owned files is `loadPromptHierarchy` (`instance-lifecycle.ts:1222-1239`), which has the working
directory; `context-attribution-service.ts:199` calls the ownership function for display. What Claude Code and OpenCode load
by themselves is written out in Step 8, from two reference clones a queue job cannot reach.

**S11.** `runtime-reconciler.ts:445` passes `systemPrompt: agent.systemPrompt` (the agent's basic text) and
`agent-mode-change.ts:134` passes `newAgent.systemPrompt`; the fresh-start path passes the full composed prompt from
`assembleInstanceSystemPrompt` (`instance-lifecycle.ts:1578-1597,1717`). The assembler adds the guide, permission notes,
helper rules, (for fresh sessions only, `isRestoreOrReplayContinuity` false) the brief, lessons and map, and the wake text
for every top-level session that is not a team member (`instance-system-prompt.ts:367`; continuity only decides whether its
showing is recorded, `:371-372`).
`runtime-reconciler.ts:477-490` has a fresh-start fallback that also uses the basic text. Read in the code, not reproduced.

**Not in the way.** December plans 02, 06 and 13 edit other blocks of `instance-system-prompt.ts`; make this plan's edits on
whatever is on `main`. Plan 02 changes `scripts/claude-cost-audit-report.mjs` and `scripts/lib/claude-transcripts*.mjs`; this
plan changes neither and only imports from the library (Step 6). `dec-08` edits screens, names and the loop switch. Open
October plans mention some of the files only in prose. Citations in the S2 to S10 paragraphs were read again at `b1ea9096d`
on 7 December; lines drift, so find each function by name. The tool-list test `orchestratorFull` ceiling is 94,208 bytes
(`tool-schema-budgets.spec.ts:62`).

## What this plan decides

- James's December decisions 1 to 10 do not apply to S2, S3, S4, S6, S10 or S11.
- S2: repair the counts going forward; stored rows are not rewritten (that changes recorded cost data). Figures already
  stored keep their known errors; the live-check file's note "Reading older figures" says how to read them.
- S2: where per-model rows exist they replace the main-conversation figures in headline totals and the per-session column.
  The "by purpose" rows get the all-models figure only for turns booked after this lands (a new field on the turn row);
  earlier rows stay main-conversation only. No new words on screen.
- S2: the Statistics "Total Tokens" tile is removed, not repaired: the Costs page now has the real total.
- S3 assumption: a "scheduled job" is a session whose machine reason is `automation`. A queue worker "has live checks"
  when its run is a live-test run or a capability repair (the existing rule the checker already uses). The desktop text
  follows the browser decision because no table records desktop calls; the tools stay attached either way.
- S3: the project brief stays for scheduled jobs (the list does not remove it).
- S4: the list says "raise the limit, or read from the index the repository map already uses". The code index already
  copies from that store, so the second is what happens today once the file count lets it start; the file limit is raised
  from 5,000 to 20,000 (the list counts 13,405 files of this repository in the map's index). The size, symbol and time
  limits stay, so a project too big for them still fails, and its line is left out. Not measured: the extra indexing work
  on James's Mac for projects between the two limits.
- S4: the map's default budget setting is not lowered; a cap in code builds the map at what each provider keeps. The trial
  assigns arms until a date 42 days after Step 6 is built, so a count that is short at 14 days can grow; it decides at a 5
  point margin, the same margin the other trials use. The ended trial's code is left in place: it does nothing after its date.
- S4: the trial measures Claude sessions only (Codex reads files by shell commands); a "no difference" result switches the
  map off for both, as the list says.
- S6: `capabilityRules(..., remote = true)` is left whole. Item-specific checker lines (they name the run and item) stay in the prompt.
- S10: the Claude case follows what the clone's code does, for the project root file only, and only when Harness can see
  that no Claude instruction file is on the path; nested files stay. The OpenCode case compares against the `AGENTS.md`
  files on the path to the home folder, which is the case the list measured, not against OpenCode's own settings folder.
- S11: a swap rebuilds the prompt with the assembler instead of copying a stored one, because the right text depends on the
  new provider and agent.

## Step 1. Check both cost tests, then repair the per-model counting (M; list item S2)

Why: 13 turns in 6 chats booked a chat's running total (about 4.3 billion tokens, about $2,800 twice). The list says
which test is suspected but not that either misfires, and says to check both before changing either.

**Build:** First, in `claude-session-cost-ledger.spec.ts`, write the checks as tests with their results in the names and
record the results in the history file and in Status:
1. Test A: resume with a seed holding dollars and per-model figures; settle a turn whose every per-model figure is at
   least the seed's and whose dollar rise is under 0.8 times the main-thread price. Expected today: books the whole
   running total (a wrong firing).
2. Test B: settle a turn whose total is lower than the baseline while every per-model figure is higher than before, and one
   where both fall (a real restart).
3. Seed gap: `onSpawn('resume', 10)` with dollars and no models, then settle with a per-model snapshot. Expected today: the
   whole snapshot is booked.

Rule for what follows from each result:
- A restart is judged from the per-model snapshots when both the previous and the new one are known: restarted if any
  figure of a model fell (the existing third check). The two dollar tests decide only when a snapshot is missing.
  When the snapshots say there was no restart, the turn's dollars are the reported total less the baseline and never below
  zero: if that is negative, book the sum of the per-model `costUsd` differences (`:55-60`), or 0 when a model's row has no
  `costUSD`.
- If check 1 books the whole total (it will, by reading), narrow test A as above. If check 2's first case books the whole
  total, narrow test B the same way; if it only fires where per-model figures also fall, or with no snapshots, leave
  test B exactly as it is and say so in Status.
- Seed gap: when the dollar baseline is known but the previous snapshot is not, book the turn's dollars as now and set no
  per-model rows for that turn (`byModel` stays undefined, so the page falls back to the turn's own figures); the next turn
  differences from the snapshot just stored. A genuinely fresh conversation still starts from zero.
- The repair lives wholly in the ledger file (`claude-session-cost-ledger.ts`, 61 lines). The two adapters that own a ledger
  (`claude-cli-adapter.ts:1050-1076` and `src/main/cli/spawn-worker/cli-adapter-worker-proxy.ts:362-363,659-666`) already call
  `settle` and read `byModel` in the way the repaired ledger serves, so neither gains a line; nothing else calls `settle`.
  `cli-adapter-worker-proxy.ts` is exactly 700 lines with no allowlist entry, so its limit is the plain 700
  (`scripts/check-ts-max-loc.ts:34,719`): one added line fails `npm run checks`. If an adapter must change after all, replace
  lines in place so neither file grows.

**Tests:** the three checks above (kept as regression tests with the new expected results); the existing ledger tests
still pass unchanged except where they encoded the dollar-only reset with snapshots present (change those with a reason);
one adapter-level test that a resumed turn with a dollar-only seed does not book a running total.

**Done when:** a resumed turn whose provider counters only rose is booked as the difference, and the history file records
what checks 1 to 3 returned and which test was changed.
- [x] Checks 1 to 3 exist as tests and their results are written in the history file and Status
- [x] `settle` judges a restart from per-model snapshots when both are known, and the seed-gap turn books no per-model rows
- [x] Both adapters use the repaired ledger and an adapter-level test covers the dollar-only seed
- [x] Existing ledger specs pass, any changed expectation carries a reason in the test name
- [x] Every file this step changes stays within `check:ts-max-loc` (`cli-adapter-worker-proxy.ts` and `claude-cli-adapter.ts` gain no line)

## Step 2. A helper that finishes more than once is counted from where its last count ended (S; list item S2)

Why: 124 of the 2,022 helper rows since 13 November repeat an earlier row of the same chat; 8.2 of 21.2 billion tokens
were already counted.

**Build:** in `claude-subagent-usage.ts` keep, per tracker, the totals already counted for each helper agent id (a bounded
map using the existing `remember` helper, `MAX_TRACKED`). In `enrich` subtract that from the new whole-file sum (each field
clamped at zero; `models` keeps only the entries after the earlier count), store the new whole-file totals, and price
`transcriptCost` from the difference. The difference goes into `transcriptUsage` and `transcriptCost` as today, so every
reader of those fields (`subagentAttributionDetails`, `cost-purpose-summary.ts:86`, `scripts/claude-cost-audit-report.mjs`)
is unchanged. A helper seen for the first time is counted whole. The map lives in the tracker, so an app restart counts a
continued helper from its start once; say so in a comment (the live-check file's note on older figures says it too).

**Tests:** extend `claude-subagent-usage.spec.ts` (or the integration spec beside it): a helper file with N lines, a first
finish, 3 more lines appended with the same agent id and a new tool-use id, a second finish: the second sample holds only
the 3 new lines' tokens and cost; a different agent id is unaffected; two finishes with no new lines count zero.

**Done when:** the second finish of a continued helper reports only its new tokens.
- [x] `enrich` subtracts what the same agent id already counted, with a bounded map
- [x] Test: first finish, append, second finish gives the difference only; unrelated agent unaffected; no new lines gives zero
- [x] `sumClaudeSubagentTranscriptUsage` and every reader of `transcriptUsage` are unchanged and their specs pass

## Step 3. The Costs page counts helper tokens; the Statistics tile goes (M; list item S2)

Why: the page's totals, session column and purpose rows count the main conversation only (35.2 billion against 63.4 billion
in the per-model rows), so it disagrees with its own "by model" table.

**Build:**
- `cost-summary-builder.ts`: for an entry with a non-empty `byModel`, add that entry's tokens to `totalInputTokens`,
  `totalOutputTokens`, `totalCacheReadTokens`, `totalCacheWriteTokens` and `bySession[...].tokens` from the per-model rows
  (input, output, cache read, cache write); reasoning stays from the entry. Entries without per-model rows (other providers)
  are added as now. The existing comment "never add the parent a second time" stays true: per-model rows already include the
  main model.
- `communication-completion-cost.ts`: when `response.usage.byModel` is non-empty, write the all-models sums on the turn's
  attribution row as a new optional field `modelUsage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }`
  (`CostAttributionRecord` in `core/system/cost-attribution.ts`). `cost-purpose-summary.ts` `add()` uses it for the four
  token fields when present and `record.usage` otherwise. Do not change `record.usage`: the audit scripts read it as the
  main conversation.
- Statistics: remove the "Total Tokens" card (`stats-page.component.ts:119-122`) and the unused `totalTokens` field from
  `StatsData` and its normaliser (`:27,815,832`). Check the card row still lays out (four cards become three).
- Update `docs/` text that says the Costs page leaves helpers out, if any (search `docs/` for "helper" near "Costs").

**Tests:** `cost-summary-builder` spec: an entry with `byModel` for two models gives headline input and output totals, and
session tokens, equal to the sums of those rows' input and output (so the page's "Input Tokens" and "Output Tokens" figures
agree with the same two columns of its "by model" table), and headline cache-read and cache-write totals equal to the sums of
the entry's per-model cache figures; an entry without `byModel` is unchanged. Compare like with like: the summary's `byModel`
rows hold input, output and reasoning only (`cost-tracker.ts:102-112`) and the table shows only the first two
(`cost-page.component.html:255-256`), while the page's "Total Tokens" also adds cache and reasoning
(`cost-page.component.ts:298-300`), so that one figure never equals a sum of the table; do not add cache columns to the
summary rows or the table. `cost-purpose-summary` spec: a row with `modelUsage` counts it, an older row does not.
`cost-page.component.spec.ts`: the headline figures read the summary. A stats page spec (new `stats-page.component.spec.ts`
if none exists) asserts there is no "Total Tokens" label and the other three cards render.

**Done when:** for a summary built from entries with per-model rows, the headline Input and Output token totals equal the
sums of the "by model" table's Input and Output columns, the cache totals equal the sums of the entries' per-model cache
figures, and the Statistics page has no token tile.
- [x] Headline totals and the per-session column read per-model rows where they exist, with a spec showing Input and Output match "by model"
- [x] Turn rows carry `modelUsage` and the purpose summary uses it when present, with a spec for old and new rows
- [x] The Statistics "Total Tokens" card and its dead field are removed, with a spec
- [x] `npm run build:renderer` passes (template change)

## Step 4. Record what started each turn (S; list item S2)

Why: so the next review can count what each automatic feature costs. Today a turn is only labelled "you" or "machine".

**Build:** new `src/main/instance/turn-start-registry.ts` (a Map keyed by instance id, with `noteTurnStart`,
`takeTurnStart`, `removeTurnStart`, `_resetForTesting`, and `turnStartLabel(options)`). `turnStartLabel` takes the send
options (`InstanceSendInputOptions`, `instance-input-cancellation.ts`) and returns, first match wins: the `internalSource`
name when there is one; `other-session` when `crossSessionSourceId` is set; `carry-on` when `autoContinuation` is set;
`queued` when `automatedInput` is set; otherwise `person`. So `person` is returned only when `isAutomaticInstanceInput(options)`
is false, and the spec asserts exactly that for every combination of the four options.

Note the start in two places. In `InstanceCommunication.sendInput`, just before the provider dispatch:
`noteTurnStart(instanceId, turnStartLabel(options))`. And in `sendInitialPromptToAdapter`
(`src/main/instance/lifecycle/initial-prompt-dispatch.ts:19-34`), with the value `first-prompt`: a create-time first turn
never goes through `sendInput` (the comment at `instance-lifecycle.ts:1431` says so), and it is the first turn of every queue
worker, scheduled job and helper, most of which have only one turn. Add `turnStart` to `CompletionCostIdentity`, read with
`takeTurnStart` in `captureCompletionCostIdentity` (`communication-completion-cost.ts:31`; so a deferred booking keeps its own
turn's label, and the label is gone once its turn's identity is captured), and write it on the attribution row as a new
optional field `turnStart` (`CostAttributionRecord`). Taking it matters: a few turns start by calling the adapter directly
(list them with `rg -n "\.sendInput\(" src/main/instance --glob '!*.spec.ts'`; the overflow retry and the respawn after an
interrupt are two), and a label left in the registry would book such a turn under the label of the turn before it. Those
turns are booked with no label; add no notes to them here. `captureCompletionCostIdentity` has two callers
(`instance-communication.ts:1816` and a default argument at `communication-completion-cost.ts:62`): make sure one turn's
label is taken once and reaches its booking.

Clear the entry when the instance is removed without touching `instance-manager.ts`, which has no line to spare:
`InputTurnRegistry.forget` (`src/main/instance/input-turn-registry.ts:151-153`) also calls `removeTurnStart(instanceId)`.
The manager already calls `forget` on removal (`instance-manager.ts:803`). Values are the existing `InternalInputSource`
names plus `person`, `queued`, `carry-on`, `other-session` and `first-prompt`. No screen change.

**Tests:** registry spec, including `turnStartLabel`: `person` for no options and for `watcherApproval` alone;
`other-session` for `crossSessionSourceId` alone; `carry-on` for `autoContinuation` alone; `queued` for `automatedInput`
alone; the source name whenever `internalSource` is set; and never `person` when `isAutomaticInstanceInput` is true. A
`communication-completion-cost` spec that a turn started by `waiting-check-in` is booked with that label, another session's
message with `other-session` and a person's turn with `person`; a session's create-time first turn is booked with
`first-prompt`; a turn started on a path that notes nothing is booked with no label even when the turn before it had one; a
deferred booking keeps the label of its own turn. `input-turn-registry` spec: `forget` removes the label.

**Done when:** cost rows for turns started through `sendInput` or as a session's first prompt carry `turnStart`, `person`
appears only on a turn no automatic option started, and a turn started any other way carries none, never the label of the
turn before it.
- [x] `turn-start-registry.ts` exists with `turnStartLabel`; `sendInput` (at most two added lines in `instance-communication.ts`) and the first-prompt path note the start
- [x] `person` is booked only when `isAutomaticInstanceInput` is false; another session's message is `other-session` and a bare carry-on is `carry-on`, with specs
- [x] The attribution row carries `turnStart`, taken with the completion identity, with specs for the first prompt and for an unlabelled turn
- [x] `InputTurnRegistry.forget` clears the label; `instance-manager.ts` is unchanged and `npm run check:ts-max-loc` passes

## Step 5. A lean start for sessions nobody is watching (M; list item S3)

Why: scheduled jobs start with the same extras as a chat, and queue workers carry about 7,000 characters of browser and
desktop text they rarely use. Well under 1% of tokens; the gain is less noise.

**Build:**
- `instance-system-prompt.ts`: skip lessons (`:318`), the repository map (`:339`) and wake context (`:368`) when
  `machineSessionReasonOf(config) === 'automation'`. The project brief stays.
- New `src/main/instance/lifecycle/lean-tool-guidance-scoping.ts`, shaped like `linear-run-session-scoping.ts`
  (`setInstanceLeanToolGuidance`, `isInstanceLeanToolGuidance`, `removeInstanceLeanToolGuidance`, reset for tests). Set it
  next to `setInstanceLinearRun` (`instance-lifecycle.ts:1332`) from `leaveOutToolGuidance(metadata)`. Clear it without
  adding a line to `instance-manager.ts` (no room, see "File length limits"): `removeInstanceComputerUseMode`
  (`lifecycle/computer-use-scoping.ts:45-47`) also calls `removeInstanceLeanToolGuidance`. The create rollback
  (`instance-lifecycle.ts:1343`) and removal (`instance-manager.ts:798`) already call it, and the flag governs the desktop
  text that registry's mode belongs to. Where the flag is set to leave the text out, write one line with the existing
  logger: `logger.info('Left out browser and desktop instructions', { instanceId, reason })`, reason `queue-worker` or
  `quiet-automation` (live check LC4 counts these lines).
  - queue worker (`planQueueRole === 'worker'`): leave out unless `planQueueLiveChecks === true`. Set that flag on the worker
    under the checker's own condition (`run.kind === 'livetests' || run.config.capabilityRepairId`,
    `plan-queue-checker-spawn.ts:63`) by adding the same spread to the existing one-line `metadata` object at
    `plan-queue-item-flow.ts:333`. That file has no line to spare: add no line and no import.
  - scheduled job (`automationId`): a new read-only `automation-browser-use.ts` in `src/main/automations/` answers "did any
    of this automation's last ten runs use the browser?": take the latest ten runs of that automation that have an
    `instance_id` and started in the last 90 days, excluding the one starting now; fewer than ten means the text stays (first
    runs, and jobs that run rarely: browser records of read-only calls are deleted after 90 days,
    `browser-gateway/browser-audit-retention-maintenance.ts:17`, so an older run cannot be judged); otherwise the text stays if
    `browser_audit_entries` has any row for those instance ids (and for instance ids in `automation_run_usage` for the same runs).
  - everything else: unchanged.
- `getAdapterGuidanceBlocks` (`adapter-spawn-helpers.ts:319-349`): skip the `adapter-browser-gateway` and
  `adapter-computer-use` blocks when `isInstanceLeanToolGuidance(options.instanceId)`. The tools stay attached; the next run
  decides again from its own history, so a run that uses the browser brings the text back.

**Tests:** `instance-system-prompt.spec.ts`: an automation session gets no lessons, map or wake blocks, a chat and a queue
worker still do. A spec for `automation-browser-use` over an in-memory database: nine runs, ten quiet runs, ten runs with one
browser row, a run in the ten with an instance that has none, ten quiet runs of which one is older than 90 days (text
stays). `adapter-spawn-helpers` spec: a lean instance gets neither block, others both. A `plan-queue-item-flow` spec that a
live-test run's worker carries the flag and a normal run's does not. `computer-use-scoping` spec: removal clears the lean flag.

**Done when:** an automation with ten quiet runs starts with neither the browser nor the desktop text and no lessons, map
or wake blocks; a first-run automation and a live-test worker keep the text.
- [x] Scheduled jobs skip lessons, repository map and wake context; the brief stays
- [x] `lean-tool-guidance-scoping.ts` is set (with its one log line), read by `getAdapterGuidanceBlocks` and cleared through `removeInstanceComputerUseMode`
- [x] `automation-browser-use.ts` answers from the last ten runs inside 90 days, with the first-runs rule, and specs cover its cases
- [x] Queue workers get the flag only for live-test runs and capability repairs
- [x] `instance-manager.ts` and `plan-queue-item-flow.ts` are no longer than before and `npm run check:ts-max-loc` passes

## Step 6. The repository map, the brief and the wake-up hints must earn their place (M; list item S4)

Why: the map is built at 2,000 tokens and then cut by about half; one brief in five says only "Code index failed: 0 files,
0 symbols"; hints are shown for ever.

**Build:**
- **Map at the kept size.** The composer keeps 3,200 characters of map for Codex, OpenCode, Copilot, Cursor and Grok and
  1.5 times that, 4,800, for every other provider, Claude among them (`context/budgeted-system-prompt.ts:16,32,39`). Export
  that rule as `advisoryCharBudget(kind, provider)` from the same file and have the composer call it, so there is one rule.
  In `instance-system-prompt.ts:345` pass
  `tokenBudget: Math.min(settings.getAll().repoMapTokenBudget, Math.floor(advisoryCharBudget('repo-map', provider) / 4))`,
  with the provider the composer was given at `:178`. That is 1,200 tokens for Claude and 800 for Codex. The default
  `repoMapTokenBudget` stays 2,000 (`src/shared/types/settings-defaults.ts:440`): it is now only an upper bound, so say that
  in its comment (`src/shared/types/settings.types.ts:606-609`). Do not lower the default: 800 would cut Claude's map from
  4,800 characters to 3,200.
- **Index line.** In both `codeIndexCandidates` (`project-memory-brief-worker.ts:121`) and its twin
  `codeIndexStatusToCandidates` (`project-memory-brief.ts:496`), produce the line only when `status === 'ready'`. A brief
  with nothing else is empty and the existing `projectBrief.text.trim()` check skips the block.
- **Index limit.** Raise `PROJECT_CODE_INDEX_MAX_FILES` from 5,000 to 20,000 (`project-code-index-bridge.ts:32`). Leave the
  250 MB, 100,000-symbol and 120-second limits as they are (`:33-34`, `rlm-project-code-index.ts:14`); they are what bounds
  the work. Change nothing else in the bridge. This repository may still be stopped by the size limit after the raise (a
  git count of its tracked files gives about 262.75 million bytes against the 250 MB cap of 262.14 million, before the
  bridge's own exclusions): count it the way the bridge does (read `project-code-index-bridge.ts` for which files it skips)
  and write in the history file and Status which limit, if any, still stops this repository's index. Do not raise the size limit.
- **Hints age out.** In `wake-context-builder.ts` `generateL1` (`:180`) add `created_at >= now - 30 days` to both queries
  (constant `WAKE_HINT_MAX_AGE_MS` in `shared/types/wake-context.types.ts`). When no young hint remains, return no L1 text at
  all (drop the "No knowledge stored yet." placeholder, which would also be untrue). In the two brief builders
  (`project-memory-brief-worker.ts:68`, `project-memory-brief.ts:246`) drop hints whose created time is older (add
  `createdAt` to the read model's hint item if it lacks it). Do not delete anything and do not change `listHints` or the
  Memory page's data.
- **On/off trial for the map.** New `memory/repo-map-trial.ts`: `REPO_MAP_TRIAL_ENDS_AT`, an ISO date you set to 42 days
  after the day you build this step (write it in the history file and Status); `repoMapArmFor(instanceId)` ('on' or 'off' by
  the parity of the last character); `repoMapTrialActive(now)` (true before that date). A date in the code, not a start read
  from the log: the session-policy log deletes day files after 60 days (`core/system/session-policy-log.ts:97-100`), so a
  start read from it would begin the trial again. In `instance-system-prompt.ts`, when the map would be injected and the
  trial is active, still build it; inject it only for the 'on' arm; write one session-policy event
  `{ event: 'repo-map-arm', instanceId, sessionId, provider, arm, paths, trialEndsAt }` (`paths` are the listed file paths
  relative to the project, no contents) through a new `recordRepoMapArm` in `session-policy-log.ts`. After the date every
  session gets the map again and no event is written. Confirm `instance.sessionId` is the id Claude names its transcript
  file by before relying on it; if not, record the id that is.
- **The counter.** New `scripts/repo-map-trial-report.mjs` with an `npm run audit:repo-map` script. It takes `--userdata`
  (default `~/Library/Application Support/harness`, as `scripts/claude-cost-audit-report.mjs:58-61` does), `--policy-dir`,
  `--projects` and `--now`, reads the `repo-map-arm` events from `<userdata>/session-policy/*.jsonl` and finds transcripts
  with `transcriptProjectsDirs` and `listTranscripts`, imported from `scripts/lib/claude-transcripts.mjs`. Do not change that
  library (December plan 02 does); its `parseTranscript` returns no file reads (`:195`), so this script reads the `Read`
  tool-use blocks' `file_path` itself. A read counts as listed when its path ends with `/` plus a listed path. Per arm, for
  Claude sessions with at least three file reads: the share of each session's first ten distinct file reads that are listed;
  print both arms' averages and session counts, the first event's day, the due day (first day plus 14) and the end day. The
  first line is `Verdict: <one of five>`:
  - `not yet due`: no event yet, or today is before the due day;
  - `helps`: at least 100 sessions in each arm and the 'on' average at least 5 points above the 'off' average;
  - `no difference`: at least 100 in each arm and not that;
  - `not enough sessions`: due, fewer than 100 in an arm, and today is before the end day;
  - `not measurable`: fewer than 100 in an arm and the end day has passed.

**Tests:** `instance-system-prompt.spec.ts` (a Claude map is asked for at 1,200 tokens and a Codex map at 800, neither is
cut by the composer, and the composer's budget note names no `repo-map` reduction; off-arm session gets none but the event
is written; setting off means no trial event; after the end date no event and the map is back); a `budgeted-system-prompt`
spec for `advisoryCharBudget`; brief specs (failed index leaves no line; ready index keeps it);
`src/tests/unit/memory/project-code-index-bridge.test.ts` (the default file limit is 20,000 and the byte and symbol
defaults are unchanged; the injected-limit cases at `:127` still pass); wake-builder spec (31-day-old hint not shown,
29-day-old shown, none young gives no L1, hint still returned by `listHints`); trial spec (arm parity, active before the
date and not after); a report spec over fixture transcripts and policy files for the five verdicts, with `--now`.

**Done when:** a map is built at the size its provider keeps (4,800 characters for Claude, 3,200 for Codex) and is not cut
again, the default setting is still 2,000, a failed index adds no line, the index takes projects of up to 20,000 files, a
31-day-old hint is not shown and the report prints each of the five verdicts from fixture data.
- [x] The map is built at the size the composer keeps for the session's provider, through one exported rule, with the default left at 2,000
- [x] A non-ready code index adds no brief line, in both brief builders, with specs
- [x] The code index file limit is 20,000 and its other three limits are unchanged, with a spec
- [x] Hints older than 30 days are not shown in the wake block or the brief, are not deleted, and the placeholder is gone
- [x] The dated map trial and `npm run audit:repo-map` exist with specs for all five verdicts; the dated run is live check LC5

## Step 7. Queue instructions on a diet (S; list item S6)

Why: the reviewer's instructions grew from 3,790 to about 10,000 characters and the worker's from 3,368 to 7,400, mostly the
rules for reporting a missing tool, which every job receives and few use. The size tests record growth but never lowered it.

**Build:** first check the claim for the Codex reviewer, by reading and with a test: in the stable form
(`orchestrator-mcp-stable-tools.ts`) a non-core tool's full description is returned by `tool_describe`, and
`plan_queue_report_capability_gap` is not among the core tools (`orchestrator-mcp-deferral.ts:28-33`). If both hold,
proceed; if the Codex reviewer would never see the description, stop this step, write that in Status and the history file,
and change nothing (the prompt keeps its rules).
- In `plan-queue-capability-prompts.ts` keep the first rule and replace the second to sixth static bullets of
  `capabilityRules` (the report, schema, example, authority and cross-project text) by one line: when a check cannot run
  because a tool, fixture or setup is missing, investigate it first, then read the description of
  `plan_queue_report_capability_gap` (find it with tool search if it is not listed) and follow it. The `remote` variant keeps
  the whole text. Keep the runbook line.
- Move the removed static text into the `description` of `plan_queue_report_capability_gap`
  (`plan-queue-capability-tools.ts:6-9`), trimming repeats. The finished description must be at most 2,048 characters:
  the repository's own comments say Claude Code cuts a tool description there (`mcp/mcp-manager.ts:880-884`,
  `mcp-tool-search.ts:133-150`; not checked against the installed version), and a cut would drop the last rules without a
  sign. Today's description is about 470 characters and the five bullets about 1,790, so they do not fit as they are. Fit
  them in this order: drop what the description already says (who may call it, redacted and recent evidence, that a report
  grants nothing, no nested repairs) and field names the input schema already carries; shorten the example to its required
  fields; never drop the authority rule or the cross-project rule. If it still does not fit, the example stays in the
  prompt as one line; say so in the history file. Keep the probe and check rules that name a run or item in the
  prompt (`capabilityCheckerRules`) unless they are static, in which case move them to their own tools' descriptions.
- `prompt-budgets.spec.ts`: measure every key that carries the rules (`queueWorker`, `queueLivetestWorker`, `queueResume`,
  `queueResumeConflict`, `queueStepUp`, `queueLivetestStepUp`, `queueVerifier`, `queueLivetestVerifier`, the ticket worker,
  resume, step-up and checker keys, `queueTriage`) and lower each ceiling to the new size rounded up to 100, with one
  comment line giving the date and the reason.
- `tool-schema-budgets.spec.ts`: raise `orchestratorFull` once, by the measured bytes moved, to the next 1 KiB, with a reason
  comment. Check the deferred and stable ceilings did not move; if one did, treat it the same way.

**Tests:** the two existing budget specs are the tests (no new test file); one assertion that the pointer line names
`plan_queue_report_capability_gap` and that its description contains the gap-report rules, the authority rule and the
cross-project rule; one assertion that every description in `CAPABILITY_TOOL_SPECS` is at most 2,048 characters; the prompt specs for the queue
(`plan-queue-prompts.spec.ts` and the ticket spec) updated for the shorter text.

**Done when:** the worker and reviewer prompts are shorter by the moved text, the ceilings say so, and the tool description
holds the rules in at most 2,048 characters.
- [x] The Codex-reviewer check is written down and passes (or the step stops with that recorded)
- [x] The static missing-tool rules live in the tool's description, which is at most 2,048 characters with an assertion, and the prompt keeps a one-line pointer; remote keeps the full text
- [x] Every queue prompt ceiling that carried the rules is lowered to its new size with a reason line
- [x] The tool-list ceiling is raised once with a reason, and `prompt-budgets.spec.ts` and `tool-schema-budgets.spec.ts` pass

## Step 8. The same instruction file is not sent twice (S; list item S10)

Why: three real cases, all small; two are Harness's.

**Build:** the facts below were read on 7 December 2026 in two reference clones that sit beside this repository on James's
Mac (`claude-code` at `b7726e0`, `opencode` at `185232200c`). A job's checkout cannot reach them and does not need to: build
from what is written here.

What Claude Code loads by itself (its built-in `agents-md` module, default option `claude-md-or-agents-md`,
`mods/agents-md/README.md:6-19`, decided in `hooks/register.ts:108-131`):
- If a `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` (`hooks/names/claude-names.ts`) is in the working directory or
  in any folder above it, Claude loads no `AGENTS.md` at all. The person's own `~/.claude/CLAUDE.md` does not count
  (`README.md:13-15`).
- Otherwise it loads every `AGENTS.md` and `.claude/AGENTS.md` (`hooks/names/agents-names.ts`) from the top folder down to
  the working directory.
- The list's own count agrees for the installed version: 171 Claude sessions in the month loaded `~/AGENTS.md` this way
  (S10, third case). The module can be switched to another option or off in Claude's settings; Harness does not read that.

What OpenCode loads by itself when Harness starts it (`packages/core/src/config/plugin/instruction.ts:42-58,64-75`;
`packages/core/src/session/instructions.ts:43-54`): `AGENTS.md` in the working directory and in every folder above it, up
to and including the home folder when the working directory is inside it, otherwise up to the project root. So
`~/AGENTS.md` is loaded for every project under the home folder. It reads `CLAUDE.md` files only when Claude prompts are
allowed, which Harness turns off (`packages/cli/src/server-process.ts:135-140`). It also loads an `AGENTS.md` from its own
settings folder; where that folder is was not traced, so this step does not compare against it.

- **Probe first.** If the `claude` command is there: `d=$(mktemp -d) && printf 'The project code word is MAPLE-41.\n' > "$d/AGENTS.md" && (cd "$d" && claude -p 'Reply with the project code word from your instructions, or NONE.')`,
  then remove the folder. Write the answer in the history file: the word (Claude loads the file), `NONE`, or `not run` with
  the reason. On `NONE` do not build the Claude half; say so in Status. On `not run` build it; live check LC7 runs the probe.
- **Claude, project `AGENTS.md`, no `CLAUDE.md`.** Add an optional `workingDirectory` to
  `NativeInstructionOwnershipOptions` and to the options of `omitNativeOwnedInstructionStack`; pass it from
  `loadPromptHierarchy` (`workDir`) and from `context-attribution-service.ts:199` (`instance.workingDirectory`). In
  `claudeOwnedPaths` (`native-instruction-ownership.ts:69-101`) a loaded project-scope `agents` source is also owned when
  all of these hold: the working directory is given and the session is not on another computer (`options.remote`); the
  file's folder is the working directory or a folder above it; and `readFile` returns null for `CLAUDE.md`,
  `.claude/CLAUDE.md` and `CLAUDE.local.md` in the working directory and in every folder above it up to the top, not
  counting `<homeDir>/.claude/CLAUDE.md`. Anything else stays as it is, so a file Harness cannot be sure of is still sent.
- **OpenCode, the global file twice.** In `nativeOwnedInstructionPaths` for provider `opencode`, with the working directory
  given, inside the home folder and not on another computer: a loaded user-scope source is owned when its real path
  (`realpathSync`, falling back to the path when the file is missing) equals the real path of an existing `AGENTS.md` in
  the working directory or a folder above it up to and including the home folder. A different real file is kept.
- **Third case (Claude started in a folder with no `CLAUDE.md` up to the home folder): leave alone**, as the list says.

**Tests:** `native-instruction-ownership.spec.ts`, in a temporary folder: Claude with project `AGENTS.md` only (owned); with
`CLAUDE.md` too, with `.claude/CLAUDE.md` only, with `CLAUDE.local.md` only, with a `CLAUDE.md` in a folder above the
project, and with one in a folder between the project root and the working directory (each not owned); with only
`<home>/.claude/CLAUDE.md` above (owned); with no working directory, and with `remote` (not owned). OpenCode with
`~/.claude/CLAUDE.md` and `~/AGENTS.md` as links to one file (owned), a different file (kept), and a working directory
outside the home folder (kept). A spec that `loadPromptHierarchy` passes the working directory.

**Done when:** each case sends the file once, a file Harness cannot be sure of is still sent, and the probe's answer is on
record.
- [x] The probe's answer (the word, `NONE` or `not run`) is in the history file, and the Claude half is built unless it was `NONE`
- [x] Claude treats a project `AGENTS.md` as already loaded only when no Claude instruction file is in the working directory or any folder above it
- [x] OpenCode compares real files, so a link to an `AGENTS.md` it loads itself is not added again
- [x] Specs for both pass, the working directory reaches the ownership function from both callers, and the third case is untouched

## Step 9. Changing model or account keeps the full instructions (S; list item S11)

Why: read in the code, not reproduced. A swap appears to restart with only the agent's basic instructions, leaving out the
guide, permission notes and memory blocks and changing the opening that the provider re-reads cheaply.

**Build:** first reproduce it in a test. In a new spec for `runtime-reconciler.ts` (and one for `agent-mode-change.ts`) swap
a Claude chat's model with stubbed dependencies, capture the `UnifiedSpawnOptions` handed to `createOwnedRuntimeAdapter`, and
compare its `systemPrompt` with what `assembleInstanceSystemPrompt` produces for the same instance. List in the history file
which blocks are missing. If the swap already carries them, drop the rest of this step, say so in Status, and keep the test.
If not, rebuild: add one helper in a new file, `src/main/instance/lifecycle/swap-system-prompt.ts`, that calls `assembleInstanceSystemPrompt` for an
existing instance with the new provider and agent, loading the instruction hierarchy as `instance-lifecycle.ts:1563-1567`
does, and with a config that marks it as a continuation when the swap resumes the conversation (so the fresh-only brief,
lessons and map are not repeated; the wake block comes as it does for any restored session) and as fresh when it falls back to a fresh start
(`runtime-reconciler.ts:477-490`). Use it at `runtime-reconciler.ts:445`, its fresh fallback, and
`agent-mode-change.ts:134`. Both new system prompts also carry `systemPromptAfterFirstTurn` where the assembler returns one.
The agent's own text is still included (the assembler adds `resolvedAgent.systemPrompt`).
`runtime-reconciler.ts` is 904 lines and fails the length check above 906 (see "File length limits"): replace the
`systemPrompt:` lines in place with a spread of the helper's result, so the import is the only added line, and keep
everything else in the new file. If the file is already at its limit when you start, join two short lines in code you are
changing anyway; do not raise the ceiling.

**Tests:** the reproduction becomes the regression test: after a model swap, a provider swap and an agent-mode change the
spawn options contain the guide, permission notes and helper rules (Claude only) and the new agent's text; a resumed swap has
no brief, lessons or map, and has the wake block exactly as a restored session gets it (shown, not recorded); a fresh
fallback has all four. Do not change the assembler's gating.

**Done when:** a swapped session's spawn options carry the same governing blocks as a freshly created one.
- [x] A test reproduces (or disproves) the missing blocks and lists them in the history file
- [x] If real, one helper rebuilds the prompt and `runtime-reconciler.ts` (both paths) and `agent-mode-change.ts` use it
- [x] Specs cover model swap, provider swap, agent-mode change, resume and fresh fallback
- [x] `runtime-reconciler.ts` is at most one line longer than before and `npm run check:ts-max-loc` passes (or nothing was changed there)

## Step 10. Documents, live-check file and closing (S)

**Build:**
- Update what the work makes untrue: `docs/architecture.md` or the memory and cost docs if they describe the repository map
  budget, wake hints, the Costs page tokens or the capability rules in prompts (search `docs/` for `repoMapTokenBudget`,
  "Wake", "helper agent tokens", `capabilityRules`); the comment on `repoMapTokenBudget`; regenerate
  `npm run generate:architecture` if modules were added.
- Write `docs/plans/2026-12-06-dec-11-leaner-sessions-honest-numbers_plan_livetest.md`: the header and remediation block
  copied from `2026-12-05-linear-run-sessions-no-linear-tools_plan_livetest.md` (untracked, so a job's checkout may not have
  it; then copy them from the tracked `2026-11-21-http-auth-prompt-on-protected-computer_plan_livetest_completed.md`), a link
  back to this plan, then the four paragraphs and the "Reading older figures" note given under "Live checks" below, word for
  word, then LC1 to LC7, each as one open tick box with its text beneath it. If Step 6's trial end date or Step 8's probe
  answer is in the history file, write it beside LC5 and LC7.
- Rewrite Status as built (one block, about 1,500 characters at most). Do not rename the plan `_completed`.

**Tests:** none new; run `npm run check:docs-retire` is not needed (the plan is not closed here); the full gate runs in Verification.
**Done when:** the live-check file exists with the four paragraphs and LC1 to LC7 under "Live checks", one open tick box
each, and Status describes what was built.

- [x] Documents that describe the changed behaviour are updated and `npm run generate:architecture` is current
- [x] The live-check file exists with the header, the four paragraphs, the note on older figures and LC1 to LC7, one open tick box each
- [x] Status is rewritten as built, one block

## Acceptance criteria

- Headline Input and Output token totals, the per-session column and the "by model" table agree for Claude; cache totals come
  from the same per-model figures; no "Total Tokens" tile on Statistics.
- A resumed turn whose provider counters only rose is booked as the difference; a continued helper is counted from where it ended.
- Cost rows carry `turnStart` for turns started through `sendInput` or as a first prompt, never another turn's label, and
  `person` only on a turn that no automatic option started.
- Scheduled jobs start without lessons, map and wake text; the browser text is left out only for a job with ten quiet runs and
  never for a first run or a live-test worker.
- The map is built at the size each provider keeps (the default setting unchanged) and is on trial until a date in the
  code; a failed index adds no line and the index takes projects of up to 20,000 files; hints over 30 days are not shown.
- Queue prompts are shorter and their ceilings lower; the tool-list ceiling rose once, with a reason.
- Each instruction file is sent once in the Claude and OpenCode cases, and is still sent wherever Harness cannot see that
  the tool loads it; a swap keeps the full instructions.
- The moved tool description is at most 2,048 characters. No file-length ceiling is raised.
- No new setting, question, gate or approval step.

## Live checks (to be written into the live-check file by the last step)

These run after the ten steps have landed and the queue has closed this plan, most likely in a run nobody watches (the
nightly live-check run of December plan 01). Nothing is added to a closed plan, so a check writes its results under its own
box in the live-check file, never in this plan's Status or history. That run reads open tick boxes and the three mark lines
and no due date, so an unmarked open box is the only way to leave a check for a later night. A swap keeping the full
instructions (Step 9) has no live check: its specs read the real spawn options.

Step 10 writes these four paragraphs at the top of the live-check file, under the header:
- `No check here needs a test copy of Harness: do not start dev-app.js. Each runs commands from the checkout that read Harness's own data on this Mac read-only: the cost-attribution files, the session-policy log, the app log, the memory database opened read-only, and Claude's transcripts through the report. LC7 runs the installed claude command once in a temporary folder. Only LC5 changes anything: the one setting injectRepoMap, and only on a "no difference" verdict. The December list asks for exactly that (item S4: "If there is no difference, it is switched off for Claude and Codex"), so no check here waits for James and none is marked "Needs you" for saying "this Mac" or for writing that setting.`
- `A check whose date has not come is left exactly as it is: its box open, with no "> Passed", "> Failed" or "> Needs you" line under it, and one sentence in the job's summary saying it is not yet due. A night on which nothing in this file could run may make the nightly run leave the file out for up to seven days, so a dated check can run up to a week late. That is expected.`
- `Presence check, before any check: test -d "$HOME/Library/Application Support/harness/cost-attribution" && echo here. If it prints nothing or any command fails with EPERM (the job is on another computer, or the data folder cannot be read), leave every box open with no mark and say so in the summary. The same for LC5's setting when $AIO_MCP is missing, and for LC7 when the claude command is missing or asks to sign in. Do not use the Settings page and do not look for the data elsewhere.`
- `Results and the dates later checks need are written under the check's own box in this file, never in the plan. Write counts, dates and figures only: never a session, instance or account id, a path inside a project, or an email address. A defect goes in the remediation register (node scripts/next-lt-id.mjs --reserve).`

And this note, under them: `Reading older figures: cost rows from before the build day (LC1) keep their known errors. At least 13 turns of November hold a chat's running total, and helper counts taken from helper transcripts since 13 November count a continued helper from its start each time. After the build day one case remains by design: when Harness restarts, a helper that is then continued is counted from its start once.`

In the commands, `D` is `"$HOME/Library/Application Support/harness"` and "the files since the build day" are
`$D/cost-attribution/cost-attribution-<day>.jsonl` for the build day and every later day.

1. **LC1. Build day, and helper tokens on new rows.** Find the first day whose file has a row with a turn label:
   `for f in "$D"/cost-attribution/cost-attribution-*.jsonl; do jq -e -s 'any(.[]; .turnStart != null)' "$f" >/dev/null && { basename "$f"; break; }; done`.
   Nothing printed: the running Harness is older than this plan; leave every box in the file open with no mark. Otherwise
   write `build day <date>` under this box. Then, over the files since the build day,
   `jq -s '[.[] | select(.source=="instance-turn" and .modelUsage != null)] | length'`. One or more: passed, with the count.
   None and the build day is two or more days ago: failed. None and it is sooner: leave open.
2. **LC2. No running totals (due 7 days after the build day).** Over the files since the build day:
   `jq -s '[.[] | select(.source=="instance-turn" and .modelUsage != null) | .modelUsage | (.inputTokens + .outputTokens + .cacheReadTokens + .cacheWriteTokens)] | {turns: length, largest: (max // 0), over: (map(select(. > 300000000)) | length)}'`.
   `over` is 0: passed, with the three figures. Otherwise failed, with the figures and the days. The line is 300 million
   because the smallest of the six running totals in November's largest case was 380 million; it is a coarse check and will
   not see a small one.
3. **LC3. Turn labels (due 7 days after the build day).** Over the same files:
   `jq -r 'select(.source=="instance-turn") | .turnStart // "none"' <files> | sort | uniq -c`. Passed when `person` and
   `first-prompt` both appear and every other value is `none`, `queued`, `carry-on`, `other-session` or a name in
   `InternalInputSource` (`src/shared/types/input-provenance.types.ts`). Write the counts.
4. **LC4. Lean starts (due 7 days after the build day).**
   `/usr/bin/grep -rh "Left out browser and desktop instructions" "$D/logs" | /usr/bin/grep -c queue-worker`, and the same
   with `quiet-automation`. Write both counts. `queue-worker` one or more: passed (no scheduled job may have had ten quiet
   runs yet, so a `quiet-automation` count of 0 is not a failure). `queue-worker` 0: leave open; 21 days after the build
   day, failed.
5. **LC5. Repository map trial (every night until it settles).** `npm run audit:repo-map` and read its first line.
   - `Verdict: not yet due` or `Verdict: not enough sessions`: leave the box open with no mark. The trial is still running
     and a later night will have more sessions.
   - `Verdict: helps`: change nothing. Write the two averages and counts. Passed.
   - `Verdict: no difference`: `$AIO_MCP settings set injectRepoMap false`, then `$AIO_MCP settings get injectRepoMap` to
     confirm. Write the two averages and counts and `map switched off on <date>`. Passed.
   - `Verdict: not measurable`: the trial has ended without 100 sessions in each arm. Change nothing; the map stays on.
     Write the counts. Passed.
6. **LC6. Brief and hints (due 7 days after the build day).** With `B` the build day's start and `N` the next day's start,
   both in milliseconds:
   `sqlite3 -readonly "$D/rlm/rlm.db" "select count(*) from project_memory_startup_briefs where created_at >= B and rendered_text like '%Code index failed%'"`
   and `sqlite3 -readonly "$D/rlm/rlm.db" "select count(*) from wake_hints where last_used >= N and created_at < last_used - 2592000000"`.
   (If the largest `created_at` in a table is below 1,000,000,000,000 that table counts in seconds: use seconds, and
   2592000.) Both 0: passed. Otherwise failed, with the two counts.
7. **LC7. Claude loads `AGENTS.md` by itself (any night).**
   `d=$(mktemp -d) && printf 'The project code word is MAPLE-41.\n' > "$d/AGENTS.md" && (cd "$d" && claude -p 'Reply with the project code word from your instructions, or NONE.')`,
   then remove the folder. The answer contains `MAPLE-41`: passed. `NONE`: failed; Harness is leaving out a file Claude
   does not load, and the repair is to take Step 8's Claude rule out again.

## Not in this plan

- S1 and S5 (helper-agent trials): December plan 02. S8 and S9: December plan 12. S7: plan 07.
- The main conversation's size, and the Codex 272,000-token working memory (S section opening; S12 builds nothing).
- Removing the user's own connectors and plugins from machine-started sessions (rejected register; decided on 10 October).
- Raising the code index's size, symbol or time limits (only its file count is raised); rewriting stored cost rows; a
  Fable 5.2 price (none in the repository).
- Removing the map trial's code once it has ended: it stops by its own date and does nothing after it.
- A gate that stops queue instruction growth (S6 says it would be a gate).
- The third S10 case (Claude started under a folder with no `CLAUDE.md`): the list says leave it.
- Linear: this plan works on plan files as they are today; when the autonomy plan moves them into Linear (M2) the dated
  check LC5 becomes a ticket.

## Verification

Per step: `npm run test:quiet -- <spec paths>` for the specs named in that step (Step 1
`src/main/cli/adapters/claude-session-cost-ledger.spec.ts`; Step 2 `claude-subagent-usage*.spec.ts`; Step 3 the cost summary,
purpose summary, `cost-page.component.spec.ts` and stats page specs; Step 4 the registry and completion-cost specs; Step 5
`instance-system-prompt.spec.ts`, `adapter-spawn-helpers` and automation specs; Step 6 the memory specs and the report spec;
Step 7 `src/main/context/prompt-budgets.spec.ts`, `src/main/mcp/tool-schema-budgets.spec.ts`, queue prompt specs; Step 8
`native-instruction-ownership.spec.ts`; Step 9 the reconciler and agent-mode specs). Steps 3 and 6 also run
`npm run build:renderer`; Steps 4, 5 and 9 also run `npm run check:ts-max-loc`. Final gate: `npm run checks` and `npm run test:quiet`.

## Rules for each step job

- Do every open box in your step and tick only the boxes in your step. Keep one Status block, rewritten in place.
- Write round notes in `2026-12-06-dec-11-leaner-sessions-honest-numbers_plan_history_7d6ede7f77438664198ef7f9f5d685ddd590b6483aa760a5c51d38aaac2e9ed8_completed.md` at the absolute path the job prompt
  gives (the root checkout, never the managed worktree). Never rename the plan `_completed`.
- Defer real live checks to the `_livetest.md` file; the last step writes it and the as-built Status.
- Read `AGENTS.md`, the rejected register and the documents under "Read first" that your step names. No new setting, question or gate.
- Change every caller in the same step when an internal interface changes; no compatibility shims.


> Plan Queue parked work: `queue/2026-12-06-dec-11-leaner-sessi-750865` — 6 commit(s), reason: needs-james.
