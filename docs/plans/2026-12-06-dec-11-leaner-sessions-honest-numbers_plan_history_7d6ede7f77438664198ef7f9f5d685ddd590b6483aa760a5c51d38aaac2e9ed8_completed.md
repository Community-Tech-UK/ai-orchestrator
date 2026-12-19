## Snapshot of 2026-12-06-dec-11-leaner-sessions-honest-numbers_history.md

# History: leaner sessions and honest numbers

## Step 1 (S2, per-model counting), 8 December 2026

Checks 1 to 3 were written as tests in `claude-session-cost-ledger.spec.ts` and run against the ledger as it was at HEAD
(`git show HEAD:...claude-session-cost-ledger.ts`), then against the repaired ledger.

| Check | Setup | Old ledger returned | Repaired ledger returns |
| --- | --- | --- | --- |
| 1 (test A) | resume, seed has dollars (10) and per-model figures; turn total 10.3, main-thread price 0.5, every per-model figure only rose | booked the whole running total, 10.3 (wrong firing) | 0.3, per-model rows are the differences |
| 2a (test B, first case) | resume, seed 10 with models; turn total 9.8 (lower), every per-model figure higher | booked the whole total, 9.8 | 0.5 (sum of per-model `costUsd` differences); 0 when rows carry no `costUSD` |
| 2b (test B, real restart) | total 0.4, every per-model figure fell | whole total 0.4, whole rows | unchanged: 0.4, whole rows |
| 3 (seed gap) | `onSpawn('resume', 10)`, dollars only; first settle carries a per-model snapshot | dollars 0.5 correct, but the whole snapshot (4,000,000 tokens) booked as per-model rows | dollars 0.5, `byModel` undefined; next turn differences from the stored snapshot |

So both dollar tests misfired when per-model snapshots were known: test A (check 1) and test B's first case (check 2a).
Both are narrowed by one rule: when the previous and new snapshots are both known, a restart is "some figure of a model
fell"; the dollar tests decide only when a snapshot is missing. The seed gap was a real third cause.

Decisions:
- A fresh conversation counts as a known zero snapshot (`startsAtZero`), so its first turn still books whole rows. Without
  it, the seed-gap rule would have removed the per-model rows from every fresh first turn.
- The per-model reset inside `modelDifferences` was dropped: with a whole-turn restart judged first, it can no longer fire
  on its own. A restart books every model row whole.
- Test changed: none of the existing ledger tests changed. No existing expectation encoded the dollar-only reset with
  snapshots present.
- Adapters: `claude-cli-adapter.ts` (2,171 lines) and `cli-adapter-worker-proxy.ts` (700) unchanged; both call `settle` and
  read `byModel` as before. Adapter-level tests (real `ClaudeCliAdapter` over two turns, and the worker proxy) in
  `claude-session-cost-ledger-seed-gap.spec.ts`: a dollar-only seed books the dollar difference and no per-model rows.

Verification: targeted specs (ledger, seed-gap, fork cost, resident cost, transcript cost state, session cost integration)
pass; `npm run typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc` all pass.

## Step 2 (helper finishing more than once)

Built in `src/main/cli/adapters/claude-subagent-usage.ts`: new private `counted` map (agent id to the whole-file
`ClaudeSubagentTranscriptUsage` already counted), written with the existing `remember` helper (`MAX_TRACKED` = 1000).
`enrich` sums the whole file as before (`sumClaudeSubagentTranscriptUsage` untouched), subtracts `counted` through the new
`transcriptUsageSince` (each field clamped at zero, `models` sliced past the earlier count), stores the new whole-file
totals, and prices `transcriptCost` from the difference. Pricing is still gated on the whole file having at least one
assistant line, so a second finish with no new lines gives usage of zero and cost 0 rather than no cost. A first sighting
is counted whole. Comment on the map notes that an app restart counts a continued helper from its start once.

Tests added in `claude-subagent-usage-enrichment.spec.ts` ("finishes more than once"): second finish after 3 appended lines
(new tool-use id, same agent id) holds only those lines' tokens and cost; a different agent id is unaffected; no new lines
gives zero tokens and zero cost; a shrunk file clamps at zero and then counts from the smaller file; the map stays at 1000.

Verification: subagent specs (6 files, 45 tests, including meta, details integration, usage integration) pass; cost and
completion-cost specs pass; `npm run typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc` pass.

## Step 3 (Costs page counts helper tokens; Statistics tile goes)

Built: `cost-summary-builder.ts` adds an entry's input, output, cache read and cache write from its per-model rows when it
has any (new `sumModelTokens`), for the four headline totals and `bySession[...].tokens`; reasoning stays from the entry;
entries without rows are unchanged. `CostAttributionRecord.modelUsage` (new `CostAttributionModelUsage`) is written by
`recordInstanceTurnAttribution` from `communication-completion-cost.ts` (`modelUsageOf`, both the usage-less and the
measured row) when `response.usage.byModel` is non-empty; `record.usage` is untouched. `cost-purpose-summary.ts` `add()`
takes the four token fields from `modelUsage` when present, else `usage`; reasoning always from `usage`. Statistics page:
"Total Tokens" card, `totalTokens` field and its normaliser lines removed; `.metric-cards` grid is now 3 columns and the
1100px two-column override was dropped (three cards would leave one alone); the 640px single column stays.

Tests: `cost-summary-builder.spec.ts` (first spec now expects 60 input / 25 output, new specs for the by-model sums, cache
and session tokens, and an entry without rows); `cost-purpose-summary.spec.ts` (new and old row);
`communication-completion-cost.model-usage.spec.ts` (new: sums written, none when no rows or empty rows);
`cost-page.component.spec.ts` (headline equals by-model row sums); `stats-page.component.spec.ts` (new: three cards, no
"Total Tokens").

Verification: the five spec groups pass (115 tests including the other completion-cost specs); `npm run checks` (typecheck,
typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) all pass. Docs search found no text saying
the Costs page leaves helpers out (the 2026-06 manual checklist line only lists the metric cards). Not checked: the Costs and
Statistics pages in a running app.

Post-merge fix (Step 3): `npm run test:quiet` after merging main failed two specs in `cost-tracker.spec.ts` that still
asserted the old rule (summary counts the main conversation only: input 100 for entries whose per-model rows held 100 + 200).
Step 3 deliberately changed that, so I updated the expectations to the per-model sums (input 300, output 30, cache read 50,
cache write 11 in the first; input 300 in the second) and renamed both titles. `src/main/core/system/` specs: 730 pass;
eslint and `typecheck:spec` clean.

## Step 4 (turn start labels), built 2026-12-09

Built in the worktree: `src/main/instance/turn-start-registry.ts` (`noteTurnStart`, `peekTurnStart`, `takeTurnStart`,
`removeTurnStart`, `_resetForTesting`, `turnStartLabel`). `instance-communication.ts` gains two lines: the import and
`noteTurnStart(instanceId, turnStartLabel(options))` inside `commitDispatch` beside `setTurnCostTag` (so it is noted at
provider dispatch, once per input). The completion call now uses `captureCompletedTurnIdentity` (replaces the import of
`captureCompletionCostIdentity` in place). `sendInitialPromptToAdapter` notes `first-prompt` inside
`beforeProviderDispatch`. `CompletionCostIdentity.turnStart`; `recordInstanceTurnAttribution` and
`CostAttributionRecord` carry optional `turnStart`. `InputTurnRegistry.forget` calls `removeTurnStart`.

Decision: `captureCompletionCostIdentity` (default argument, used by the mid-turn `usage` event row) only PEEKS the label;
`captureCompletedTurnIdentity` (the `complete` event) TAKES it. Taking on the usage event would have used the label up
before the turn's own completion. Known edge, left as the plan says: a turn that exits without completing leaves its label
until the next send overwrites it; a direct-adapter retry of the same failed turn would book under it.

Checks: new/updated specs (`turn-start-registry`, `communication-completion-cost.turn-start`, `input-turn-registry`) plus
the existing completion-cost, turn-cost-tag, initial-prompt-recovery and cost-attribution specs: 104 + 36 pass.
`npm run checks -- typecheck, typecheck:spec, lint, check:ts-max-loc`: all pass. `instance-manager.ts` unchanged.
Not checked: a running app's cost rows.

Step 4, verification round 1 fix: `InstanceCommunicationOverflowPolicy.recoverSendInputOverflow` now calls
`removeTurnStart(instanceId)` inside `sendRetry`, just before `retryAdapter.sendInput`. A normal dispatch notes its label at
commit before the provider send; if that send rejects with an overflow, the direct-adapter retry would otherwise have its
completion taken under the abandoned dispatch's label. This also closes the "known edge" noted above for the overflow path.
New spec in `instance-communication-overflow-policy.spec.ts` (label seen by the retry's `sendInput` is undefined).
Checks: overflow-policy, turn-start and turn-start-registry specs 37 pass; typecheck, typecheck:spec, lint,
check:ts-max-loc pass.

Step 4, verification round 2 fix: both `deliverContinuity` callbacks in `interrupt-respawn-handler.ts` (respawn after an
interrupt, respawn after an unexpected exit) call `removeTurnStart(instanceId)` just before `deliveryAdapter.sendInput(preamble)`.
An interrupted turn never completes, so its label stayed in the registry and the recovery turn's completion took it. Two
cases added in `interrupt-respawn-handler.spec.ts` (a `person` label noted, respawn run, preamble sent, label gone); both fail
without the fix and pass with it. Other direct adapter sends (history replay, mode change, runtime-change notices,
orchestrator response) are not covered: they follow a completed turn or a fresh adapter, and the plan says to add no notes there.
Checks: interrupt-respawn-handler spec 42 pass; typecheck, typecheck:spec, lint, check:ts-max-loc pass.

Step 4, verification round 3 fix (resumed job, 9 December 2026): the recovery nudge in
`InstanceLifecycleManager.dispatchRecoveryActions` (interrupt, wait for the respawn, then `freshAdapter.sendInput(message)`)
now calls `removeTurnStart(instanceId)` just before that send; the interrupted turn never completes, so its label had
stayed and the nudge turn's completion took it. Round 2's note that the other direct sends were safe was wrong: each can
follow a turn whose process was replaced before it completed. So the same one-line removal now also runs in
`sendHeldHistory` (wake and restart history replays), in `changeAgentModeImpl` right after the old adapter is deleted
(covers its replay, fallback-history and mode-message sends), and in `sendInputWithoutWedging` (the runtime-change notice
send; `next-prompt`, `with-next-input` and `transcript-only` deliveries start no turn and are untouched). Left alone:
`instance-orchestration.ts` orchestrator response, which writes to the live adapter, where a still-running turn's own
completion takes its label. The registry's header comment lists the covered sends.
New specs: nudge and wake replay (`instance-lifecycle-source-diagnostics.spec.ts`), mode change with replay
(`agent-mode-change.spec.ts`), runtime-change notice (`runtime-change-notices.spec.ts`). Each notes `person`, runs the path
and checks the label seen at the send is undefined; each fails with its removal disabled and passes with it.
Checks: the 8 Step 4 spec files, 165 tests pass; `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc,
check:ui-hints, build:main, build:renderer) all pass. Not checked: a running app's cost rows.

Step 5 (9 December 2026): built in the queue worktree.
- `instance-system-prompt.ts`: `scheduledJob = machineSessionReasonOf(config) === 'automation'`; lessons, repository map and
  wake context each gained `&& !scheduledJob`. The project brief is untouched. Spec: a job gets the brief only; a chat and a
  queue worker still get all four (the spec's settings, lessons, brief, map and context-worker mocks are now hoisted so a
  describe can set them).
- `lifecycle/lean-tool-guidance-scoping.ts`: set/is/remove/reset, plus `leaveOutToolGuidance(metadata, now)`: a queue worker
  (`planQueueRole === 'worker'`) without `planQueueLiveChecks === true` gives `queue-worker`; a scheduled job asks
  `automationBrowserQuiet` and gives `quiet-automation`; else null. A history read that throws keeps the text and logs a
  warning (the registry is set during session creation; a broken read must not stop a session). The set call writes
  `Left out browser and desktop instructions { instanceId, reason }` once. Set in `instance-lifecycle.ts` next to
  `setInstanceLinearRun` (one comment line + one call + one import); cleared by `removeInstanceComputerUseMode`.
- `automations/automation-browser-use.ts`: `automationBrowserQuiet(db, automationId, currentRunId, now)`. Latest ten runs with
  an `instance_id` and `started_at` inside `BROWSER_AUDIT_READ_RETENTION_DAYS` (90, imported from the retention file), not
  the current run; fewer than ten gives false; otherwise true when `browser_audit_entries` has no row for those instance ids
  plus helper instance ids from `automation_run_usage`. Uses `json_each` so the id list has no variable limit.
- `adapter-spawn-helpers.ts`: `getAdapterGuidanceBlocks` skips the browser-gateway and computer-use blocks when
  `isInstanceLeanToolGuidance(options.instanceId)`.
- `plan-queue-item-flow.ts`: the checker's spread added inside the existing one-line worker `metadata`; 943 lines before and after.
  `instance-manager.ts` untouched (2,532).
Specs added: `automation-browser-use.spec.ts` (first run, nine runs, ten quiet, one browser row, helper browser row, a session with
no row, no-session runs not counted, tenth run older than 90 days, older run outside the ten, current run excluded, other
automation); `lean-tool-guidance-scoping.spec.ts`; `computer-use-scoping.spec.ts` (removal clears flag);
`adapter-spawn-helpers.chrome-devtools.spec.ts` (lean vs other); `plan-queue-capability-service.spec.ts` (worker flag for a
livetests run, none for plans).
Checks: `npm run checks` all 7 pass (on the Windows PC); `npm run test:quiet -- src/main/instance src/main/plan-queue
src/main/cli/adapters/adapter-spawn-helpers src/main/automations`: 607 files, 8,986 tests pass. `generate:architecture`: no change.
Not checked: a running app (the log line count is live check LC4, a later step). Desktop control leaves no record, so a
quiet job's desktop text follows the browser answer. Not covered: a restored session after an app restart does not get the
flag back (process-local, same as the Linear flag), so its respawns carry the text.

Step 6 (9 December 2026): built in the queue worktree.
- `context/budgeted-system-prompt.ts`: exported `advisoryCharBudget(kind, provider)` (base budget times 1 for codex, opencode,
  copilot, cursor, grok, else 1.5); the composer's `add` calls it, so there is one rule. `instance-system-prompt.ts` asks
  `buildRepoMap` for `min(repoMapTokenBudget, floor(advisoryCharBudget('repo-map', provider) / 4))`: 1,200 tokens (4,800
  characters) for Claude, 800 (3,200) for Codex. The provider is `resolvedProvider ?? config.provider`, the same value the
  composer gets (now one local, `promptProvider`). The map's text is at most 4 characters a token, so the composer no longer
  cuts it; the spec checks the manifest length equals the budget and the context-manifest note has no `repo-map`.
  Default `repoMapTokenBudget` stays 2,000; its comment (and the `injectRepoMap` one) now says it is an upper bound.
- Briefs: both `codeIndexCandidates` (worker) and `codeIndexStatusToCandidates` produce the line only for `ready`. Specs for
  six non-ready states in each builder, and a ready one.
- Index limit: `PROJECT_CODE_INDEX_MAX_FILES` 20,000; spec asserts the four constants and that a bridge with no limits given
  takes 5,001 files (which the old default refused). Existing `maxFiles: 1` case passes.
  Which limit still stops this repository (counted the way `ProjectCodeIndexBridge.preflight` walks: DEFAULT_IGNORES plus the
  root `.gitignore`, `stat` on regular files only, same directory order, stopping at the first limit): the MAIN checkout
  (`/Users/suas/work/orchestrat0r/ai-orchestrator`) is stopped by the 250 MB size limit (262,150,730 bytes) at 13,629 files,
  before it reaches 20,000 files. Over the whole walk it has 69,355 files and 1.53 GB, mostly untracked folders
  (`benchmarks` 51,082 files, `apps` 6,672). A clean checkout (this worktree, tracked files) has 12,663 files and
  243,727,248 bytes (limit 262,144,000): it passes both limits, with about 18 MB of size left. Old limit (5,000 files) stopped
  both. The size limit was not raised.
- Hints: `WAKE_HINT_MAX_AGE_MS` (30 days) and `isWakeHintFresh` in `shared/types/wake-context.types.ts`. `generateL1` adds
  `created_at >= now - 30 days` to both queries; no young hint gives an empty L1 (no placeholder). `getWakeUpText` joins only
  non-empty parts, so with no young hint it returns the identity line alone (the identity block is still injected, as it was
  with the placeholder; the plan asked for the L1 text only). Both brief builders filter hints with `isWakeHintFresh` (the read
  model's hint item already had `createdAt`). `listHints` and the Memory page's data are untouched. One renderer line: the
  Memory page's "Key background" box shows "No notes from the last 30 days." instead of an empty box (spec added). Worker spec
  fixture hint was dated 10 ms after the epoch; it is now recent. Specs in `wake-hint-age.spec.ts` (real in-memory database): 31
  days not shown, 29 shown, with and without a project, no placeholder, old hints kept and still listed, no showing counted
  for a left-out hint.
- Trial: `memory/repo-map-trial.ts` (`REPO_MAP_TRIAL_ENDS_AT = 2027-01-20T00:00:00.000Z`, which is 42 days after 9 December
  2026; `repoMapArmFor` by the parity of the last character's code, which splits hexadecimal ids 8 and 8; `repoMapTrialActive`).
  `recordRepoMapArm` in `session-policy-log.ts` writes `{ event: 'repo-map-arm', instanceId, sessionId, provider, arm, paths,
  trialEndsAt }`. `RepoMapResult` gained `paths` (the listed files, relative to the project). In the composer: the map is
  built whenever it would be injected; while the trial is active and the map is non-empty one event is written and only the
  'on' arm injects it; after the date nothing is written. Setting off, or an empty map: no event.
  Session id confirmed: `instance.sessionId` is set at creation (`instance-create-builder.ts:37`, `config.sessionId ||
  generateId()`), passed as the spawn `sessionId` (`instance-lifecycle.ts:1720`) and `claude-cli-argv-builder.ts:274-296` gives
  Claude `--session-id <that id>` for a fresh session, so it is the transcript file's name. Only fresh root sessions reach the
  trial (restores and replays are excluded by `isRestoreOrReplayContinuity`). If Claude refuses the id because a transcript
  already uses it, the adapter adopts another id and that session finds no transcript, so it drops out of the count.
- Counter: `scripts/repo-map-trial-report.mjs`, `npm run audit:repo-map` (`--userdata`, `--policy-dir`, `--projects`, `--now`).
  `scripts/lib/claude-transcripts.mjs` is unchanged; the script reads the `Read` tool calls itself. Claude events only,
  transcripts found with `transcriptProjectsDirs` and `listTranscripts` (main kind), first ten distinct reads, at least three
  needed, a read is listed when its path ends with `/` plus a listed path. First line `Verdict: ...`; then first event day,
  due day, end day (taken from the events' `trialEndsAt`), and each arm's session count and average. A day is a UTC day; the
  end day itself counts as passed. Spec (`scripts/__tests__/repo-map-trial-report.spec.ts`, 8 tests) runs the script on
  fixture policy files and transcripts for all five verdicts, plus the dates, the 100-session and 5-point edges, the filters
  and the first-ten and path-suffix rules.
Checks: `npm run checks` all 7 pass (on the Windows PC; typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints,
build:main, build:renderer). `npm run test:quiet -- src/main/memory src/main/context src/main/instance src/main/core/system
src/tests/unit/memory src/tests/integration/memory src/main/app src/main/ipc src/renderer/app/features/knowledge
scripts/__tests__/repo-map-trial-report.spec.ts`: 687 files, 10,199 tests pass. `generate:architecture`: no change.
`project-memory-brief.ts` is 998 lines against a ceiling of 997 (inside the check's slack; ceiling not touched).
Not checked: a running app's real map, wake block or brief, and the dated trial run (live check LC5, written up by Step 10).
Docs and code agree on every point checked here. No mismatch to report.

## Step 7 (9 December 2026)

Codex-reviewer check (read, then tested): the Codex reviewer runs the stable form (`orchestrator-tools-mcp-config.spec.ts:125`
expects `AI_ORCHESTRATOR_ORCHESTRATOR_TOOL_STABLE=1` for Codex). In `orchestrator-mcp-stable-tools.ts` `describe()` returns
`tool.description` unshortened for any tool, and the listed tools are only the core set (`orchestrator-mcp-deferral.ts:28-33`:
`automation_result`, the four remote-worker tools, `list_settings`, `get_setting`), so `plan_queue_report_capability_gap` is
reached by `tool_search` (name and first sentence) and `tool_describe` (full text), and run through `tool_execute`. New spec in
`orchestrator-mcp-stable-tools.spec.ts` builds the stable form over the real tool catalog and asserts exactly that. Both held,
so the step went ahead.
Build: `capabilityRules` (`plan-queue-capability-prompts.ts`) keeps the first rule and, for a local job, one pointer line naming
`plan_queue_report_capability_gap` ("investigate first, then read its description, find it with tool search if not listed").
The remote variant keeps all of its original bullets (the example still prints `Date.now()`). The runbook line is unchanged. The
checker/probe/check rules in `capabilityCheckerRules` name a run or item, so they stay in the prompt. Description
(`plan-queue-capability-tools.ts`, `GAP_REPORT_DESCRIPTION`): 1,801 characters before, about 470. The full example fits (all
its fields are required), so nothing was left in the prompt. Dropped as repeats: who may call it, "coordinator derives authority",
the long field list of the schema; the authority rule and cross-project rule are kept whole. A `plan-queue-tools.spec.ts` block
asserts every capability description is at most 2,048, that the pointer names the tool and carries no schema text, that the
description holds the report, schema, example, authority and cross-project rules, and that the remote text is whole.
Ceilings (`prompt-budgets.spec.ts`, measured then rounded up to 100): worker 6,826 (6,900) / ordinary 6,066 (6,100), livetest
worker 6,354 (6,400), resume 7,268 (7,300) / 6,508 (6,600), resume + conflicts 8,290 (8,300) / 7,530 (7,600), step-up 8,988
(9,000) / 8,228 (8,300), livetest step-up 8,516 (8,600), verifier 8,815 (8,900) / 8,480 (8,500), livetest verifier 6,811
(6,900), triage 6,365 (6,400), ticket worker 4,760 (4,800), ticket resume 5,121 (5,200), ticket step-up 6,783 (6,800). The ticket
checker (6,100) and ticket fix (2,006) do not carry the rules and are unchanged. Tool list (`tool-schema-budgets.spec.ts`):
`orchestratorFull` 94,494 to 96,244 bytes (+1,750), ceiling 95,232 to 96,256; the deferred and stable ceilings did not move
(9,147 / 3,196 / 9,457 / 3,506 measured).
Checks: `npm run typecheck` and `typecheck:spec` exit 0; eslint on the changed files clean apart from three `Array<T>` errors that
were already in `orchestrator-mcp-stable-tools.spec.ts` (lines 78, 105, 126); `check:ts-max-loc` passed; `npx vitest run
src/main/plan-queue src/main/mcp`: 300 files, 4,754 tests pass (3 skipped); both budget specs pass. Not run: `build:main`,
`build:renderer` (type check clean, no template or tsconfig.electron change), the full suite, and a real queue job reading the
description (no live app).

## Step 8 (10 December 2026)

Probe (plan command, run on James's Mac in a fresh temporary folder with only an `AGENTS.md` holding the code word, the
folder removed afterwards): answer **`MAPLE-41`**. Claude loads a project `AGENTS.md` by itself, so the Claude half was
built. (`claude` here is a shell function wrapping `_ccusage_run`, which was not defined in the non-interactive shell, but the
CLI itself ran and answered; the version print afterwards failed for the same reason, which does not affect the answer.)
So live check LC7 does not need to run the probe again.

Build (`native-instruction-ownership.ts`):
- `NativeInstructionOwnershipOptions` gains optional `workingDirectory` and `remote`; `omitNativeOwnedInstructionStack`'s
  options gain `workingDirectory` (it already had `remote`) and pass both down.
- Claude: a loaded project-scope `agents` source is also owned when a working directory is given, the session is not remote,
  the file's folder is the working directory or a folder above it, and no Claude instruction file exists in the working
  directory or any folder above (`CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, read through `readFile`;
  `<home>/.claude/CLAUDE.md` does not count). One addition beyond the plan text: a loaded non-user `claude` source in the
  resolved stack whose folder is in that chain also blocks it. Reason: an existing contract spec fabricates a stack listing
  `/tmp/project/CLAUDE.md` with no such file on disk; trusting the stack as well as the disk is the more cautious reading of
  "a file Harness cannot be sure of is still sent".
- OpenCode: with a working directory inside the home folder (not remote), a loaded user-scope source is owned when its
  `realpathSync` (falling back to the path) equals that of an existing `AGENTS.md` in the working directory or a folder up to
  and including home. A different real file is kept. Third case (Claude, no `CLAUDE.md` up to home, global `AGENTS.md`) not
  touched: the new Claude rule only covers project-scope `agents` sources.
- Callers: `loadPromptHierarchy` (`instance-lifecycle.ts`) passes `workingDirectory: workDir` with the `remote` flag it already
  passed; `context-attribution-service.ts` passes `instance.workingDirectory` and `remote` from `instance.executionLocation`
  (the input type gained an optional `executionLocation`; the diagnostics caller already passes a whole instance).

Specs: `native-instruction-ownership.spec.ts` (real temporary home/project folders): Claude owned with project `AGENTS.md`
only, from a nested working directory, and with only `~/.claude/CLAUDE.md`; not owned with a project `CLAUDE.md`, only
`.claude/CLAUDE.md`, only `CLAUDE.local.md`, one above the project, one in home itself, one between project root and working
directory, one listed in the stack but unreadable, no working directory, remote, a nested or user-scope or path-specific file;
dropped from the sent stack and kept once a `CLAUDE.md` appears. OpenCode: links to one file (owned), a different file,
no `AGENTS.md` at all, a working directory outside home, none, remote (all kept), and a link to a project `AGENTS.md` above
the working directory (owned). Third case unchanged. `context-attribution-service.spec.ts`: leaves out a Claude-loaded
`AGENTS.md`, keeps it for a remote session. `instance-lifecycle-system-prompt-contract.spec.ts`: `loadPromptHierarchy` hands
`{ remote: false, workingDirectory: '/tmp/project' }` to the ownership function.

Checks: `npm run typecheck` and `typecheck:spec` exit 0; eslint on the six changed files clean; `check:ts-max-loc` passed;
`npx vitest run src/main/core src/main/context src/main/instance src/main/ipc/handlers`: 7,945 pass, 2 skipped. Not run:
`build:main`, `build:renderer` (type check clean, no template or tsconfig change), the full suite, a real session on a
machine with a symlinked global file (that is LC7's job).

## Step 9 (10 December 2026)

Reproduced. With the two `systemPrompt:` lines in `runtime-reconciler.ts` put back to `agent.systemPrompt` (old code, restored
afterwards) all five new specs in `runtime-reconciler.swap-system-prompt.spec.ts` fail: the spawn options held only the agent's
own text ("You are in BUILD MODE...") and none of the rest. Missing from a swapped session's prompt: the instruction files
(`CLAUDE.md` / `AGENTS.md` hierarchy), output style, the Harness guide, the permission note, the Claude helper rule, the project
brief, authored lessons, the repository map, the wake block and the MCP tool context. `agent-mode-change.ts` had the same
single `systemPrompt: newAgent.systemPrompt` line and the same gap. So the gap was real.

Built:
- `src/main/instance/lifecycle/swap-system-prompt.ts`: `buildSwapSystemPrompt(deps, instance, agent, cliType, resumed)` loads the
  instruction hierarchy as `createInstance` does (root sessions only, with the `remote` flag; a local model is prompted for its
  endpoint provider), calls `assembleInstanceSystemPrompt` with `config.resume = resumed` (so a resumed swap is a continuation:
  no brief, lessons or map; wake block shown without counting a new showing) and returns BOTH `systemPrompt` and
  `systemPromptAfterFirstTurn` so a fresh fallback replaces the resumed prompt's tail too.
- `instance-lifecycle.ts`: one `swapSystemPrompt` builder bound to the lifecycle's dependencies, passed into both
  `RuntimeReconcilerDeps` (new field in `runtime-reconciler.types.ts`) and `AgentModeChangeDeps`.
- `runtime-reconciler.ts`: the two `systemPrompt` lines replaced in place (initial spawn with `shouldResume`; fresh fallback
  with `false`). File is 904 lines before and after, so no ceiling change. `agent-mode-change.ts`: same two places.
- The helper's assembler is not changed; its gating is untouched.

Specs: `runtime-reconciler.swap-system-prompt.spec.ts` (model swap resumed, Claude model swap as a new session, provider swap,
Auto-approve toggle, fresh fallback) and `agent-mode-change.system-prompt.spec.ts` (resumed, new session, fresh fallback). Each
compares the spawn prompt to the assembler's own output for the same instance. Seven existing specs that build the reconciler's
or agent-mode change's dependencies gained a plain `swapSystemPrompt` stub (the agent's own text, as before).

Checks: `npm run test:quiet -- src/main/instance/lifecycle/ ...send-input.spec.ts` 100 files / 1,389 tests pass;
`...account-failover-coordinator.worker.spec.ts` + `runtime-reconciler*` 265 pass. `npm run checks`: typecheck, lint,
`check:ts-max-loc`, `check:ui-hints`, `build:main`, `build:renderer` pass; `typecheck:spec` failed once on the new stubs'
implicit types (fixed, re-run exit 0). Not run: the full suite, a real model swap in a running app.

### Step 9, round 2 (10 December 2026): post-merge full-suite failures

`npm run test:quiet` after merging main failed 11 of 56,381 tests, all old specs that assumed the old swap behaviour:
- `instance-lifecycle-system-prompt-contract.spec.ts` (8, Gemini and Antigravity): after `changeAgentMode` it asserted the new
  adapter's `systemPromptAfterFirstTurn` was `undefined`. That was the old gap (only the agent's text was sent). Now it carries
  the agent's text and the permission note, so the assertion checks that instead.
- `instance-manager.change-model.spec.ts` (1) and `instance-manager.yolo-mode.spec.ts` (2): each waited until `provider` or
  `yoloMode` changed, then checked `desiredRuntime` was cleared at once. Both are set early in the apply; the queue clears only
  after the spawn. The swap now reads the instruction files (real I/O) so it no longer finishes inside the one wait. The specs
  now wait for `desiredRuntime` to clear too (no assertion removed or loosened).
Verification: touched specs plus `src/main/instance/lifecycle` 103 files / 1,412 tests pass; `typecheck`, `typecheck:spec`,
`lint`, `check:ts-max-loc` exit 0; full `npm run test:quiet` 4,236 files / 56,366 tests pass.

### Step 9, round 3 (10 December 2026): verifier finding, project-defined agents

Finding: the model and provider swap looked the agent up with `getAgentById`, which knows only the built-in agents, so a session
using a project-defined agent was rebuilt with the default Build agent's text (and its permissions). Fresh creation uses
`getAgentRegistry().resolveAgent(workingDirectory, agentId)`.
Fix: `runtime-reconciler.ts` now resolves the agent through the registry (same call as creation and `agent-mode-change.ts`),
re-checking ownership after the await. Still 904 lines.
Specs: new case in `runtime-reconciler.swap-system-prompt.spec.ts` (a project-defined agent's own text is in the swapped
prompt and the default agent's is not). `runtime-reconciler.readiness-ownership.spec.ts` runs under fake timers and the real
registry reads agent folders from disk, so it now mocks the registry (13 of its tests failed otherwise; no assertion changed).
Verification: `src/main/instance`, `providers`, `agents` 452 files / 6,065 tests pass; `typecheck`, `typecheck:spec`, `lint`,
`check:ts-max-loc` exit 0. Not run: full suite, a real swap in a running app.

## Step 10 (10 December 2026)

Docs search (`repoMapTokenBudget`, `injectRepoMap`, "Wake", "helper agent tokens", `capabilityRules`, "Total Tokens", "repo map")
over `docs/` outside plans, archive and generated: nothing said the old behaviour. `docs/architecture.md` had no text on session
start-up or the Costs page's counting, so it gained one subsection (Instance Lifecycle: "What a new session starts with, and how
its tokens are counted"), checked against the code names and constants. The `repoMapTokenBudget` and `injectRepoMap` comments in
`settings.types.ts` were already rewritten by Step 6. `docs/2026-06-03-manual-verification-checklist.md` only lists the Costs
page's metric cards and E14's log line, both still true. `npm run generate:architecture`: no change to the inventory (no module
added since Step 9's helper, which Step 9 already covered).
Live-check file written at the plan's folder (root checkout): header and remediation block copied from the December 5 Linear
live-check file, link to the plan, the four paragraphs and the note on older figures word for word, LC1 to LC7 as one open box
each. Trial end date 2027-01-20 written beside LC5, the `MAPLE-41` probe answer beside LC7. One line added that the plan did not
specify: Step 9 has no live check.
Checks: `npm run generate:architecture` exit 0 (no diff). Documents only; no code changed, so no tests run.

## Step 10, verification round 1 fix (10 December 2026)

Verifier: LC7 not found under the reported title. Cause: the livetest heading had backticks around `AGENTS.md`, the report title did
not. Removed the backticks from the LC7 heading so it reads "LC7. Claude loads AGENTS.md by itself (any night)". No other change.

## Step 10, verification round 2 fix, 10 December 2026

Finding: `docs/architecture.md` said the repository-map trial picks the arm "by its session id". The executing path is
`repoMapArmFor(instance.id)` (`instance-system-prompt.ts:358`, `repo-map-trial.ts:15-17`): the instance ID's last
character. Fixed the sentence to "by its instance ID (the last character)". `npm run generate:architecture` re-run: no
change to the inventory. Prose checked: no other file in this step says "session id" about the map trial.

## Step 10, verification round 3 fix, 10 December 2026

Finding: the live-check file had no check titled "LC1 to LC7 live checks". Cause: the round-3 report bundled the seven checks
into one deferred check under that title, which the file never uses. The file itself was already complete (header, link,
four paragraphs, older-figures note, LC1 to LC7 one open box each). Fix: the report now lists seven deferred checks, each
under its exact heading in the file ("LC1. Build day, and helper tokens on new rows" to "LC7. Claude loads AGENTS.md by
itself (any night)"). No document or code change. Re-checked that every file and name the new architecture subsection cites
exists (`WAKE_HINT_MAX_AGE_MS`, the `Left out browser and desktop instructions` log line, `REPO_MAP_TRIAL_ENDS_AT`
2027-01-20, `audit:repo-map`). Checks: `npm run generate:architecture` exit 0 (no diff), `npm run typecheck` exit 0,
`npm run lint` exit 0.

## Close-out verification, 19 December 2026

The queue checkout and main both pointed at f08c4ea37. All ten step commits and all sixteen supplied direct changes
were ancestors. No tracked changes, no open implementation boxes and no standalone spec (plan lines 40 to 43).
Only the root plan Status and this history were updated. The coordinator owns independent review and renaming.

- Checked the current cost path from claude-cli-adapter.ts:1068 to claude-session-cost-ledger.ts:31-47,
  claude-subagent-usage.ts:257-260 and cost-summary-builder.ts:31-56. Direct change 5cd731442 removed the
  spawn-worker proxy and its test. The two-adapter references at plan lines 69, 96, 218-222, 233 and 235
  describe the earlier tree. The remaining adapter test still checks the dollar-only seed over two turns.
- Checked turn labels at instance-communication.ts:911, initial-prompt-dispatch.ts:28 and
  communication-completion-cost.ts:48-58,122. Checked startup, map and wake filtering at
  instance-system-prompt.ts:324,345-367,387 and the guidance decision at instance-lifecycle.ts:1356.
  Native file handling and swap wiring are at instance-lifecycle.ts:1240,1278,3132,3386,
  runtime-reconciler.ts:445,510 and agent-mode-change.ts:140,188.
- The missing-tool description was discoverable in Harness. Step 7's budget change is recorded at
  tool-schema-budgets.spec.ts:60-63. Later budgets including the connector tools at lines 91-93 are intact.
  No step commit modified scripts/check-ts-max-loc.ts. Architecture notes checked at docs/architecture.md:346-354.
- Generation (ipc, aliases, architecture) exited 0 with no diff. The focused test:quiet run covered the 51 test
  files touched by the ten commits plus the helper unit and integration specs, queue prompts and completion cost.
  All 1,302 tests across 55 files passed, exit 0. The Windows PC ran typecheck, typecheck:spec, lint and
  check:ts-max-loc via npm run checks, all exit 0. Full suite and builds left to the queue verifier.
- Checked one Status, 41 checked plan boxes, the four live instructions and older-figures note verbatim,
  remediation links, trial date, original probe answer and seven separate open titles. The plan assigns the
  live run to the period after closure (lines 635-641). No live verdict or settings change in this round.
