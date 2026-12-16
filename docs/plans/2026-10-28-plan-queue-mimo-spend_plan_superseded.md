# Make the Plan Queue stop burning MiMo allowance — plan

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

On main: test change only (commit `dc4339753`, 6 Nov 2026); the rest of the plan is not on main.

## Status

On main: yes (dafef52e50116afb16ad800ee8eac7947692a8e0)
ACTIVE, untracked. As built: Steps 1-8 are implemented and wired (report script, waiting for a free worktree,
prompt fixes, MiMo condense at 140,000 input, worker session recording with migration 30, reopen-or-fresh on
replacement, clearer verifier stop reasons). Step 9's allowance-skip check is done. Step 10 on 2026-11-26: tsc,
typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all exit 0; 5 focused spec files pass
(149 tests); a fresh reviewer returned VERDICT: PASS (minor notes in history). Open: full suite and formal gate
(queue verifier); James sets the worker order (live check 6 in the
[livetest](2026-10-28-plan-queue-mimo-spend_plan_livetest_superseded.md)); live checks 1-5. Saved routing: one Claude `sonnet`
worker, no MiMo entry. Evidence: [history](2026-10-28-plan-queue-mimo-spend_history_superseded.md); dated sections below are historical.

Written 2026-10-28 from James's request: "make a really thorough plan that a cheap worker can execute". Decisions 1-3 answered by James on 2026-10-29 (see below).

Written for a worker on a cheaper model. Every step names the files, the functions, the exact change, the
tests and the command that proves it. **If something in the code does not match what a step says, stop and
report the difference; do not improvise a different design.**

## For James

Your MiMo subscriptions run out in about a day because the Plan Queue sends MiMo far more work than it
needs to, not because MiMo is expensive. This plan fixes the four biggest leaks and adds a report so we can
see the effect:

1. **A report** that shows, per queue document, how much MiMo allowance it used and whether it landed. Built
   first so we have a "before" picture.
2. **Documents wait for a free working copy instead of being stopped.** All 47 "worktree-error" stops since
   23 October were one thing: Harness allows only 5 working copies at once, and documents that arrived when
   all 5 were busy were stopped instead of waiting.
3. **MiMo condenses its conversation at about 120,000 tokens** instead of about 968,000. Today it almost never
   condenses, so every request re-sends 170,000-300,000 tokens.
4. **A replaced worker carries on its old conversation** instead of starting from nothing, when it runs on
   the same model and account. One document had 27 fresh workers, each re-reading the plan and code.
5. Two small prompt fixes, a look into why MiMo sometimes drops its cache mid-conversation (about 10% of
   spend), and a re-count of checker failures after the checker fixes that already exist go live.

Your decisions are recorded below. The one thing left for you is to set the worker order on the Plan Queue
page once the fixes are in (Step 9), with MiMo first. Agents are not allowed to change that setting.

## Decisions for James

1. **Resume continues the conversation.** Today Pause stops a worker at once (kept as is) and Resume starts a
   brand-new session that rebuilds its picture from the branch. This was an accepted cost in the
   [18 October Pause plan](2026-10-18-plan-queue-pause-and-provider-switch_plan_completed.md) (decision 1).
   Proposed: when the replacement runs on the same provider, model and account, it reopens the stopped
   conversation instead; otherwise it starts fresh as today. Pause still stops spending immediately.
   **Answered 2026-10-29: yes** ("1 and 2 go with your recommendations"). Build Step 6.
2. **MiMo condenses at about 120,000 tokens.** Each condense costs one summary request and summaries can
   lose early instructions; in return every later request is much smaller. **Answered 2026-10-29: 120,000**
   (`MIMO_COMPACTION_INPUT_LIMIT = 140_000` in Step 4).
3. **Worker order on the Plan Queue page.** **Answered 2026-10-29: MiMo first.** James: "If this is the best
   cheapest model we should just be using it." The queue takes the first choice with allowance left, so
   MiMo first uses the MiMo allowance before Claude or Codex allowance; Claude and Codex follow as the next
   choices. Set it once Steps 2-6 are in the installed app, so the allowance is not spent on the waste those
   steps remove. Review after a week with Step 1's report and the MiMo value comparison plan; move MiMo down
   only if its landed work is worse.

## Evidence (measured 2026-10-28, read-only)

Sources: OpenCode's own request records (`~/.local/share/opencode/opencode.db`), the queue database
(`~/Library/Application Support/harness/loop-mode/loop-mode.db`), Harness logs, Xiaomi's Token Plan page.

- Xiaomi charges `mimo-v2.6-pro` plan credits at 2.5 per cached input token, 300 per new input token and 600
  per output or thinking token. Plans: Lite 4.1B, Standard 11B, Pro 38B, Max 82B credits a month. That is
  the same rate as pay-as-you-go.
- 23-27 October: MiMo used 8-31B credits a day; about 90% went to Plan Queue worktrees. Queue requests
  averaged 185k tokens of context; average cost per request about 2.0M credits (0.9M new input, 0.45M cached
  input, 0.65M output and thinking).
- OpenCode version for every queue session in that period: **1.19.4** (`session.version`). MiMo already runs
  at thinking variant `low`.
- OpenCode condensed a queue conversation **once in 8 days** (at 909k). Harness declares MiMo's window as
  1,000,000 and never sets `limit.input` (`src/main/cli/adapters/opencode-generation-budget.ts:73-77`). In the
  installed OpenCode 1.19.5 binary the only behavioural use of `limit.input` is the condense threshold:
  `usable = limit.input ? limit.input - reserved : context - min(output, 32000)`, `reserved =
  compaction.reserved ?? min(20000, output cap)`.
- **163 cache drops** in queue sessions (a request whose cached input fell below half of the previous
  request's while sending ≥20k new tokens): about 170k tokens re-sent at full price each, 8.3B credits.
- One document (`02-modules-campaigns`) had 27 worker sessions over 5 days and is still on round 0. The
  sessions are fresh workers restarted by Pause/Resume, app restarts and the run moving providers, not
  failed checks. About 60 documents got MiMo work over 5 days; about 10 landed.
- Parks since 23 October: worktree-error 47 (**all** "Could not prepare the worktree: Maximum concurrent
  worktrees (5) reached"), verifier-unreliable 39 (29 "ended its turn without reporting a verdict", 10
  "verifier failed"), round-limit 23, worker-error 12, land-blocked 12.

## Related documents — do not duplicate

- [MiMo value comparison](2026-10-26-mimo-value-comparison_plan_superseded.md) (active): measures MiMo against Claude and
  Codex and has an approval gate for routing changes. Step 1's report is a reusable tool for its Phase 0.7;
  link it there, do not rewrite that plan.
- [Haiku/Sonnet coder trial](2026-10-27-haiku-sonnet-coder-trial_plan.md) (active), step 10 wants a read-only
  queue report under `scripts/`. Step 1 is designed so step 10 can extend it; do not build a second one.
- [Phase C, queue that finishes](2026-10-20-oct2-phaseC-queue-that-finishes_plan.md) (active), Step 7:
  in-app queue spend ignores cached input (`src/main/plan-queue/plan-queue-spend.ts:21`). Not this plan.
- [Phase 1 token levers](2026-10-10-oct-phase1-token-levers_plan.md) (active) Step 11 and
  [Oct2 later](2026-10-20-oct2-later_plan.md) Step 5 item 4 describe OpenCode compaction levers. Their modules
  (`opencode-session-levers.ts` and others) are **not in the tree**. Step 4 here is the narrow MiMo threshold
  only; when done, add a one-line pointer in both plans' relevant item ("MiMo threshold built in
  2026-10-28-plan-queue-mimo-spend").
- [Verifier reliability](2026-10-27-plan-queue-verifier-reliability_plan_completed.md) (completed, live checks
  pending): covers the main "no verdict" causes. Step 8 only adds clearer park reasons and a re-count.
- [Stuck-worker step-up](2026-10-27-plan-queue-stuck-worker-step-up_plan_completed.md): step-up moves to a
  different provider, so it always starts fresh. Step 6 does not change step-up.
- Rejected ideas checked (`docs/decisions/rejected/`): per-turn micro-compaction and pre-compaction memory
  turns are rejected (`context-and-loop-strategies.md`); Step 4 is a session threshold and adds no extra
  turns. "Fresh session every loop round" is rejected as a default there, which supports Step 6.

## Rules for the worker

- Work in the checkout you were given. No new branch or worktree. No commits, no pushes.
- The tree is dirty with other sessions' work. Touch only the files a step names. Never `git stash`,
  `git checkout -- <file>` or `git reset`.
- Never print secrets, keys or transcript text. The report prints document paths, counts and credits only.
- No browser and no desktop apps. Everything here is code, tests and read-only database queries.
- Read every file a step names in full before editing it, plus its spec file.
- Tests: `npm run test:quiet -- <spec path>` while working; the full gates only in Step 10.
- Prompt changes follow `docs/prompt-engineering-house-style.md` (data in named blocks, task after data,
  provider-neutral wording, one priority per section).
- Never open `~/.local/share/opencode/opencode.db` for writing, and never run a query on it without a
  `session.time_created` filter first (the file is 88 GB; a full scan takes minutes and loads the machine).
- When a step is done, tick its boxes here and add a short "As built" line under it (what changed, test
  names, command output summary).

## Before starting

- [x] Read this whole plan, then `AGENTS.md`, `docs/architecture.md` (Plan Queue section) and
      `docs/prompt-engineering-house-style.md`.
- [x] Baseline the specs this plan touches and record pass/fail counts here:
      `npm run test:quiet -- src/main/cli/adapters/opencode-generation-budget.spec.ts src/main/plan-queue src/main/workspace/git/worktree-manager.spec.ts scripts/__tests__/claude-cost-audit-report.spec.ts`
      Failures that exist before you
      edit are not yours; list them.
- [x] Check `sqlite3 --version` works (the report uses the CLI, not a native module).
- [x] Check the next free queue database migration number: open `src/main/orchestration/loop-schema.ts` and
      find the highest `version:` in the migrations list (25, `025_plan_queue_item_step_up`, when this was
      written). Also run `git grep -n "version: 26" -- src/main/orchestration/loop-schema.ts` and
      `git branch --list 'queue/*'` and report if another branch adds a migration 26; if so, ask before
      choosing a number.

## Step 1. Report: MiMo credits per queue document (scripts/)

Goal: one read-only command that prints, for a date window, each queue document's MiMo use and outcome.

Files: new `scripts/queue-mimo-spend-report.mjs`, new `scripts/__tests__/queue-mimo-spend-report.spec.ts`,
`package.json` (one script line). Copy the structure of `scripts/claude-cost-audit-report.mjs` and its spec
`scripts/__tests__/claude-cost-audit-report.spec.ts` (temp SQLite fixtures built with the `sqlite3` CLI, script
run as a child process).

- [x] **CLI.** `node scripts/queue-mimo-spend-report.mjs [--since 7d|YYYY-MM-DD] [--json]
      [--opencode-db PATH] [--queue-db PATH]`. Defaults: since 7 days ago; OpenCode DB from `OPENCODE_DB`,
      else `$XDG_DATA_HOME/opencode/opencode.db`, else `~/.local/share/opencode/opencode.db` (same order as
      `src/main/providers/opencode-credential-names.ts:13`); queue DB
      `~/Library/Application Support/harness/loop-mode/loop-mode.db`. Add
      `"audit:queue-mimo-spend": "node scripts/queue-mimo-spend-report.mjs"` to `package.json` next to the
      other `audit:` entries.
- [x] **Reading.** Run `sqlite3 -readonly -json <db> "<sql>"` with `child_process.execFileSync` (pass the SQL
      as an argument, never through a shell). Before any data query, check the schema:
      `select name from sqlite_master where type='table' and name in ('session','message')` must return both
      and `pragma table_info(session)` must include `directory`, `time_created`, `version`. Otherwise print
      `OpenCode database layout not supported (expected tables session and message)` and exit 2. Queue DB:
      `plan_queue_items` must exist, else exit 2 the same way.
- [x] **Query shape (mandatory for speed).** First select sessions:
      `select id, directory, version, time_created from session where time_created >= <ms> and directory like '%/.worktrees/queue/%'`.
      Then select messages per batch of at most 200 session ids:
      `select session_id, time_created, json_extract(data,'$.role') role, json_extract(data,'$.modelID') model, json_extract(data,'$.providerID') provider, json_extract(data,'$.tokens.input') input, json_extract(data,'$.tokens.output') output, json_extract(data,'$.tokens.reasoning') reasoning, json_extract(data,'$.tokens.cache.read') cache_read from message where session_id in (...) order by session_id, time_created`.
      Keep only `role = 'assistant'` and `model like 'mimo%'`. Escape ids properly (they are OpenCode ids;
      still quote with `'` doubled).
- [x] **Credits.** Constant table in the script, with a comment citing Xiaomi's Token Plan page and the date
      2026-10-28: `mimo-v2.6-pro` {cacheHit 2.5, input 300, output 600}, `mimo-v2.6-flash` {2, 100, 200}.
      `credits = input*rate.input + cache_read*rate.cacheHit + (output + reasoning)*rate.output`. OpenCode
      stores reasoning separately from output (`tokens.total = input + output + reasoning + cache.read`), so
      add both. Unknown model: count its requests, credits `null`, and print one warning line naming the
      model. Do not apply the night discount; say so in the output footer.
- [x] **Cache drops.** Within one session, ordered by time: request n (n > 1) is a cache drop when
      `cache_read < 0.5 * previous.cache_read` and `input >= 20000`. Report count and credits of their `input`.
- [x] **Joining to documents.** Document key = last path segment of `session.directory` (the worktree slug,
      e.g. `02-modules-campaigns-14f49a`). Match a queue item whose `worktree_path` ends with `/<slug>` or whose
      `branch_name` ends with `<slug>`; if several, take the latest `updated_at`. If none, match
      `document_path` containing the slug without its last `-xxxxxx` part and `updated_at` within the window;
      mark the row `matched by name`. Otherwise `unmatched`.
- [x] **Output.** Markdown by default, JSON with `--json`:
      1. Per document (sorted by credits, descending): repository (path of `document_path` before `/docs/`),
         document file name, latest state, park reason, sessions, requests, average context in thousands
         (`input + cache_read`), credits in billions split new input / cached input / output, cache drops,
         match type.
      2. Per day: requests, credits (billions), share from queue documents.
      3. Totals: documents, landed documents, credits, credits per landed document.
      4. Footer: window, OpenCode versions seen, "night discount not applied", rates date.
- [x] **Tests** (`scripts/__tests__/queue-mimo-spend-report.spec.ts`), each building small temp databases
      with the `sqlite3` CLI:
      1. credits add output and reasoning separately and use the per-model rates; unknown model gives null
         credits and a warning;
      2. matching by worktree path, by branch name, by document name, and unmatched;
      3. cache-drop detection (a drop, a non-drop with small input, and the first request never counts);
      4. missing `message` table exits 2 with the exact message; missing `plan_queue_items` exits 2;
      5. `--since` excludes older sessions; `--json` output parses and has the three sections.
- [x] **Baseline run.** Run `npm run audit:queue-mimo-spend -- --since 2026-10-21 > _scratch/mimo-spend-baseline.md`
      and copy the totals and the top 10 documents into a new section "Baseline" at the end of this plan.
      Expected order of magnitude (from the evidence above): queue credits roughly 70-80B for 23-27 Oct.
      If the totals differ by more than 20% from that, say so and explain before continuing.
- [x] Add one line to the MiMo value plan's Phase 0.7 and to the coder-trial plan's step 10:
      "Read-only per-document MiMo report: `npm run audit:queue-mimo-spend` (2026-10-28-plan-queue-mimo-spend
      Step 1)." Nothing else in those plans.

## Step 2. Documents wait for a free worktree instead of parking

Cause (verified): `WorktreeManager.createWorktree` throws "Maximum concurrent worktrees (5) reached"
(`src/main/workspace/git/worktree-manager.ts:111-121`, cap from `createDefaultWorktreeConfig().maxConcurrent = 5`
in `src/shared/types/worktree.types.ts:181`). The queue's `startItem` (`src/main/plan-queue/plan-queue-item-flow.ts`
~130-151) catches every prepare error and parks the item `worktree-error`. The pump
(`src/main/plan-queue/plan-queue-pump.ts`) counts only queue items holding worktrees, not other users of the
cap (loops, other runs), and runs every 30 s (`DEFAULT_PUMP_INTERVAL_MS`, `plan-queue-coordinator.ts:66`).
`preparing -> queued` is an allowed transition (`plan-queue-state.ts`).

- [x] In `worktree-manager.ts`, add and export `class WorktreeCapacityError extends Error` (keep the exact
      current message text) and throw it in place of the plain `Error` at the cap check. Nothing else changes
      there. Add a test in `src/main/workspace/git/worktree-manager.spec.ts` (singleton rule:
      `WorktreeManager._resetForTesting()` in `beforeEach`) that the sixth concurrent
      `createWorktree` rejects with `WorktreeCapacityError`. Mock git calls the way existing worktree tests do;
      find them with `rg -l "WorktreeManager" src --glob '*.spec.ts'`.
- [x] In `plan-queue-item-flow.ts` `startItem`, in the `catch`: if `error instanceof WorktreeCapacityError`
      (also accept an error whose `cause` is one, since `PlanQueueWorktreeService` may wrap it — check
      `plan-queue-worktree.ts` `prepare`/`reattach` and report what you find), transition the item
      `preparing -> queued` with `detail: 'Waiting for a free worktree (Harness allows 5 at once).'` and
      return. Do not park, do not count a round, do not log at warn level more than once per item per minute
      (use `logger.info`). Every other error still parks as today.
- [x] Make sure that hold note does not stick: `spawnWorker` clears `detail` only for `isHoldNote(...)`
      details. Find `isHoldNote` and either make the new note one of its notes or clear it in `startItem` on
      success. Say which you did.
- [x] Tests in `src/main/plan-queue/plan-queue-coordinator.spec.ts` (no spec asserted the "Could not prepare
      the worktree" park when this was written; add both tests there, using its existing fake worktree
      service):
      1. a prepare that throws `WorktreeCapacityError` leaves the item `queued` with the waiting note, not
         `parked`, and a later pump with capacity starts it;
      2. any other prepare error still parks `worktree-error` (keep the existing test passing unchanged).
- [x] Do **not** change the cap of 5 and do **not** resume the 47 already-parked items. Under "As built",
      list how many are parked with this reason (query below) so James can resume them:
      `sqlite3 -readonly "$HOME/Library/Application Support/harness/loop-mode/loop-mode.db" "select count(*) from plan_queue_items where state='parked' and detail like '%Maximum concurrent worktrees%'"`.

## Step 3. Two small prompt fixes in the worker resume path

Both in `src/main/plan-queue/plan-queue-item-flow.ts` and `plan-queue-prompts.ts`; tests in
`plan-queue-prompts.spec.ts` and the coordinator spec.

- [x] **Duplicated turn text.** `runWorkerTurn` saves the new turn as `pendingInstruction`, then on respawn
      builds `buildResumePrompt(...)` (which already includes `pendingInstruction` as a data block) and appends
      the same `prompt` again. Fix: when respawning there, pass only the resume prompt (it already carries the
      turn as pending work). Test: after a failed send, the spawned worker's `initialPrompt` contains the turn
      text exactly once.
- [x] **Findings lost when no pending instruction survives.** `buildWorkerPrompt` never reads `item.verdict`,
      so a replacement worker after a crash mid-fix may not see the last checker's findings. In
      `buildResumePrompt`, when `ctx.item.pendingInstruction` is empty and `ctx.item.verdict` has findings,
      add the findings with the existing `findingsBlock(...)` helper under one line: "The last verifier's
      findings (data):". Check first how `verdict` is typed on the item (`PlanQueueItem`) and use the same
      shape `buildStepUpInstruction` uses. Test: resume prompt with a verdict and no pending instruction
      includes the findings block; with a pending instruction it does not add them twice.

## Step 4. MiMo condenses at about 120,000 tokens (Decision 2)

- [x] In `src/main/cli/adapters/opencode-generation-budget.ts` add, next to `MIMO_COMBINED_OUTPUT_TOKEN_CAP`:
      `export const MIMO_COMPACTION_INPUT_LIMIT = 140_000;` with a comment: OpenCode 1.x condenses when a
      request reaches `limit.input - reserved`, reserved = `min(20000, output cap)`, so 140,000 condenses at
      about 120,000; OpenCode 2.x uses `limit.input` minus a buffer of max(15%, 16k), also about 119,000;
      `limit.context` stays the real 1M window. (If James picks a different number N in Decision 2, use
      N + 20,000.)
- [x] In `applyOpenCodeGenerationBudget`, set `limit.input` on the scoped model: the smaller of
      `MIMO_COMPACTION_INPUT_LIMIT` and any positive `input` already in the overlay `limit` or the effective
      `limit` (use `openCodePositive` like the other fields). Keep `context` and `output` exactly as now.
- [x] The effective-config probe must see it: `projectOpenCodeConfig` in `opencode-config-shapes.ts` keeps
      only `limit.context` and `limit.output` (around line 68). Add `input` to that projection, and make
      `assertOpenCodeGenerationBudget` fail when the effective model's `limit.input` differs from the expected
      value, with the message pattern the function already uses. Read `opencode-adapter-factory.ts` (~148,
      ~214-219) to see where apply and assert run; do not change the call sites.
- [x] Check `src/main/cli/adapters/opencode-v2-config.ts` (~69-81) passes the whole `limit` object through. If
      it rebuilds `limit` field by field, add `input`. Report which.
- [x] Tests (`opencode-generation-budget.spec.ts`): every existing `toEqual` on a scoped model's `limit`
      gains `input: MIMO_COMPACTION_INPUT_LIMIT` (or the tighter configured value); new tests: (1) no overlay
      → `limit.input` 140,000; (2) a tighter configured `limit.input` of 90,000 is kept; (3) unscoped models
      get no `input`; (4) `assertOpenCodeGenerationBudget` throws when the effective `limit.input` is
      missing or different. Also run `opencode-config-shapes` and `opencode-adapter-factory` specs if they
      exist.
- [x] Do not touch Harness's own compaction policy, the context meter or `limit.context`.
- [x] Add the one-line pointer to the Phase 1 token-levers plan (Step 11) and the Oct2-later plan (Step 5
      item 4) as described under Related documents.

## Step 5. Record each worker's provider conversation (needed by Step 6)

Build this even if Decision 1 is undecided: it is cheap, stores no transcript text, and Step 6 needs it.

- [x] Migration: in `src/main/orchestration/loop-schema.ts` add the next migration (26 unless Before-starting
      found otherwise), name `026_plan_queue_item_worker_session`, with
      `ALTER TABLE plan_queue_items ADD COLUMN worker_session_json TEXT;`. Comment above it in the style of
      migration 25: "Plan Queue: the provider conversation a worker last ran in, so a replacement on the same
      route can continue it."
- [x] Type: in the Plan Queue item type (`PlanQueueItem`, which has `steppedUpAt?`, in
      `src/main/plan-queue/plan-queue.types.ts`) add `workerSession?: PlanQueueWorkerSession` with
      `interface PlanQueueWorkerSession { provider: string; model: string | null; accountProfileId: string | null; providerSessionId: string; workingDirectory: string; recordedAt: number }`.
      If items are validated with Zod, add the matching optional schema.
- [x] Store (`plan-queue-store.ts`): add `worker_session_json` to the row type, the insert/upsert column
      lists and `excluded.` update list (follow `stepped_up_at` exactly, ~lines 63, 224, 248, 385), and map it
      with `JSON.parse` guarded by try/catch (invalid JSON → `undefined`, `logger.warn` once).
- [x] Recording, in `plan-queue-item-flow.ts`: add a private helper `recordWorkerSession(itemId, instanceId)`
      that reads `this.host.instances.getInstance(instanceId)` and, when it has a non-empty
      `providerSessionId`, saves `workerSession` = { provider: instance.provider, model: `instance.currentModel ?? null`
      (`Instance.currentModel` in `src/shared/types/instance.types.ts`; if the routed model is held elsewhere,
      report it),
      accountProfileId: instance.accountProfileId ?? null, providerSessionId, workingDirectory:
      instance.workingDirectory, recordedAt: Date.now() }. Call it:
      1. when the worker's `readyPromise` resolves in `spawnWorker` (add a `.then` beside the existing
         `.catch`);
      2. whenever the instance tracker reports a worker turn outcome (`onWorkerOutcome`, at its start);
      3. immediately before the worker is stopped in `holdItem` (`plan-queue-run-hold.ts` ~52) and in
         `runWorkerTurn`'s `stopInstance`, because both null `workerInstanceId` afterwards.
      Check `PlanQueueInstancePort` exposes `getInstance` with these fields; if it only exposes a narrower type,
      widen the port type and its test doubles minimally and say so.
- [x] Never clear `workerSession` on Pause, hold or restart. Clear it on step-up (`plan-queue-step-up.ts`, where
      `round: 0` is set) and when the item lands or is skipped.
- [x] Tests: store round-trip (with and without the column value, plus invalid JSON); recording on ready, on
      turn outcome and before a Pause hold; cleared on step-up. Use the existing coordinator/pause-control
      spec doubles; give the fake instance a `providerSessionId`.

## Step 6. A replaced worker continues its conversation (only if Decision 1 = yes)

Harness already supports reopening a provider conversation: `createInstance({ sessionId, resume: true })`
(`src/shared/types/instance.types.ts:697-698`), used by crash revival in
`src/main/session/continuity-revival.ts` (~316-336). Claude, Codex, Copilot and Cursor support it; OpenCode
supports it when the agent advertises `loadSession`, which the installed OpenCode 1.19.5 does
(`acp-cli-adapter.ts:476`, `:1168-1187`). The Plan Queue never uses it today.

- [x] In `spawnQueueInstance` (`src/main/plan-queue/plan-queue-spawn.ts`), after the worker route is chosen
      (`worker`, `route`), add: if `config.metadata.planQueueRole === 'worker'`, the item (look it up via the
      `planQueueItemId` metadata and a new host callback `getItem`) has `workerSession`, and the chosen route
      has the same provider and model, and its allowed accounts include `workerSession.accountProfileId` (or
      both are null), then create the instance with `sessionId: workerSession.providerSessionId`,
      `resume: true`, and `allowedAccountProfileIds: [workerSession.accountProfileId]` when not null. Put the
      decision in a small pure exported function `continuableWorkerSession(item, route)` returning the
      session or null, so it can be unit-tested alone.
- [x] The prompt: in `plan-queue-prompts.ts` add `buildContinuePrompt(ctx, reason)`: one short paragraph —
      "Your session was stopped and has now been reopened. Reason: {reason}. Your earlier work is committed on
      your branch. Continue where you left off." — then the pending instruction data block if any (same as
      `buildResumePrompt`), then the findings rule from Step 3. It must not repeat `buildWorkerPrompt`. Since
      the prompt is chosen before the spawn knows whether it will continue, pass both prompts: add an optional
      `metadata.planQueueContinuePrompt` string that `spawnQueueInstance` uses as `initialPrompt` only when it
      decides to continue. Set it in `startItem` (resume branch), `resumeAfterRestart` and `runWorkerTurn`.
- [x] Fallback: if `createInstance` with `resume: true` rejects, or the instance's `readyPromise` rejects
      within its normal start, log `logger.info('Plan queue: could not reopen the worker conversation; starting fresh', { itemId, provider })`,
      clear `workerSession` on the item, and spawn again exactly as today (fresh session, full resume prompt).
      This must not count as a worker failure or park the item. Check how `readyPromise` failure is handled in
      `spawnWorker` (`onWorkerOutcome` with `failed`) and route the resume case before that.
- [x] Not changed: step-up (different provider), verifiers (always fresh), James's Resume of a parked item
      (keeps resetting `round` to 0 as today, but may continue the conversation like any other replacement).
- [x] Tests (`plan-queue-spawn` spec or coordinator spec, plus `plan-queue-prompts.spec.ts`):
      1. `continuableWorkerSession`: same provider+model+account → session; different provider, model or
         account → null; no record → null;
      2. Pause then Resume on the same route creates the worker with `sessionId` and `resume: true` and the
         continue prompt; after a routing change to another provider it creates a fresh worker with the full
         resume prompt;
      3. a rejected resume falls back to one fresh worker, the item is not parked, `workerSession` is cleared;
      4. restart recovery (`resumeAfterRestart`) continues when a record exists;
      5. `buildContinuePrompt` contains the reason and pending instruction once and not the full worker prompt.
- [x] Update `pause-control.spec.ts:275-283` ("resumes from the same branch and pending findings with no
      reinstallation") only where its expectation legitimately changes (it may now assert a resumed session).
      Do not weaken any other assertion.
- [x] Do not edit the 18 October Pause plan (it is `_completed`, and completed documents never get new
      content). Record the changed Resume behaviour under "As built" here and in Step 10's livetest doc.

## Step 7. Why MiMo drops its cache mid-conversation (investigation, max half a day)

No code change unless the cause is in Harness. Output is a short findings section in this plan.

- [x] Use Step 1's report (`--json`) to list the cache-drop requests: session id, time, seconds since the
      previous request, previous cached input, new input.
- [x] For 10 drops, check:
      1. **Time gap:** is the gap over 5 minutes (server cache expiry) or under 1 minute?
      2. **Condensing or pruning:** was the previous assistant message in that session a `compaction` agent
         message (`json_extract(data,'$.agent')='compaction'`) or does the session have part records showing a
         prune? (Read-only; filter by that session id only.)
      3. **OpenCode log:** `~/.local/share/opencode/log/` — find lines for that session around that time
         (grep the session id); note anything about retries, provider switches or errors.
      4. **What changed early in the prompt:** if the prompt prefix changed, look for Harness-injected text that
         varies between requests (e.g. a date or status line in instructions). Search
         `src/main/cli/adapters/opencode*` and `src/main/providers/opencode*` for anything added to
         `instructions`, `system` or the first message per turn.
- [x] Write "Cache drops — findings" at the end of this plan: the share in each class with counts. If a
      Harness-side cause is found, describe the smallest fix and stop for James's go-ahead before building it.
      If the cause is on Xiaomi's side (expiry or eviction), say so and stop.

## Step 8. Checker failures: clearer reasons, then re-count

The main causes are already fixed in the
[verifier reliability plan](2026-10-27-plan-queue-verifier-reliability_plan_completed.md) (live checks pending).
This step only makes the remaining causes countable.

- [x] In `plan-queue-item-flow.ts` `finishVerification` (~511-556), the catch-all "the verifier ended its turn
      without reporting a verdict" also covers `provider-limit` and `needs-input` outcomes. Give each its own
      text: "the verifier stopped at a usage limit before reporting a verdict" and "the verifier asked a
      question instead of reporting a verdict". Keep the behaviour (still an errored round) unchanged.
      Test: each outcome produces its own detail text.
- [x] Do not change `MAX_ERRORED_ROUNDS`, the reminder logic or verdict handling.
- [x] Add a livetest item (Step 10) to re-count `verifier-unreliable` details one week after the rebuilt app
      runs, with the query from the Evidence section, and compare with 29 / 10.

## Step 9. Worker order (James, in the app)

`planQueueRouting` is operator-only (`src/main/core/config/settings-control-policy.ts`); agents must not change
it, including through `$AIO_MCP settings`.

- [ ] For James, once the rebuilt app with Steps 2-6 is installed: Plan Queue page → worker choice → "Only
      these, in this order" → MiMo (OpenCode, `xiaomi-token-plan-ams/mimo-v2.6-pro`) first, then Claude and
      Codex in the order you prefer → save. New runs use it; for a run already going, use Change on that run.
      Record the final order here when James tells you.
- [x] Check before James sets it: confirm the queue can see when MiMo's allowance is used up, so it moves to
      the next choice instead of failing. Read `src/main/plan-queue/plan-queue-route-usage.ts` (~77-136, the
      OpenCode account pool preview for MiMo models) and the MiMo allowance probe
      (`src/main/core/system/provider-quota/mimo-token-plan-probe.ts`); write down whether an exhausted MiMo
      account makes `pickRouteChoice` skip to the next choice, with file:line. If it does not, stop and
      report; do not build a fix in this plan.

## Step 10. Verification and close-out

- [x] Focused tests: every spec named in Steps 1-8.
- [x] Worker gates, each run separately and recorded in the 2026-11-03 handover:
      `npx tsc --noEmit`, `npm run typecheck:spec`, `npm run lint`, `npm run check:ts-max-loc`,
      `npm run check:ui-hints`, `npm run build:main`, `npm run build:renderer`.
      Do not pipe a gate into `tail`/`head` (it hides the exit code).
- [ ] Full suite: `npm run test:quiet`, owned by the independent queue verifier. The current worker instruction explicitly prohibits a worker full-suite run; no current full-suite pass is claimed.
- [ ] Fresh-eyes review: a fresh agent that did not do the work runs the `task-completion-gate` skill on this
      plan's diff. Fix every actionable finding and repeat until `VERDICT: PASS`.
- [x] Create `2026-10-28-plan-queue-mimo-spend_plan_livetest_superseded.md` with the standard livetest header (see
      `2026-10-27-plan-queue-stuck-worker-step-up_plan_livetest.md`) and these checks, each with steps,
      expected result and why it needs the rebuilt app:
      1. A new MiMo queue session condenses near 120k: after the rebuild, run the report and query
         `compaction` agent messages for sessions started after the rebuild; expected first condense when
         context reaches roughly 115-125k.
      2. Pause then Resume a run with a MiMo worker mid-document: the new worker reopens the same OpenCode
         session (same OpenCode session id in `opencode.db`, prompt is the short continue prompt) — only if
         Decision 1 = yes.
      3. Start a run with more documents than free worktrees: extra documents show "Waiting for a free
         worktree" and start later; none park `worktree-error`.
      4. One week later: `npm run audit:queue-mimo-spend -- --since <rebuild date>` compared with the Baseline
         section: requests per landed document and credits per landed document should both fall; record the
         numbers.
      5. Re-count verifier-unreliable details (Step 8).
- [ ] Coordinator only: rename this plan `_completed` only when every step above is done or explicitly skipped by James's
      decision, all gates pass and the fresh-eyes gate passed. Do not commit unless James asks.

## Risks

- **Condensing too often** could cost more than it saves on short documents (each condense is one summary
  request and one full-price re-send of the summary). Livetest 4 measures it; Decision 2 can move the number.
- **Summaries forget instructions.** The worker's own rules come from the first prompt. If livetest shows
  workers forgetting rules after a condense, raise the threshold rather than adding extra turns (extra memory
  turns are a rejected idea).
- **Reopened conversations carry a stale picture** if someone changed the branch while the worker was stopped
  (for example a merge from the base branch). The continue prompt tells the worker its work is on the branch;
  the existing conflict addendum still applies in `startItem`.
- **Account mismatch:** reopening must use the same account, or the provider will not find the conversation.
  Step 6 pins the account; the fallback covers the rest.
- **Migration number clash** with another session's branch: checked in Before starting.

## Implementation evidence — 2026-10-29

- Active plan remains untracked at `docs/plans/2026-10-28-plan-queue-mimo-spend_plan_superseded.md`.
- SQLite CLI available (3.54.0).
- Current checkout highest migration was 25. Checked all 131 local `queue/*` branches with `git show`: the Phase C branch already contains migrations 26–29. Next free number across those branches is 30. Asked James before selecting a number, as required by Before starting; migration work pending his answer.
- Implementation split into independent report, queue runtime and OpenCode budget tasks; no branch/worktree created, no commits or settings edits.

## Baseline

Read-only report, sessions created since 2026-10-21: 57 documents, 10 landed, 38776 requests, 76.4284B credits; 7.6428B credits per landed document. This matches the expected 70–80B range. Raw reports: `_scratch/mimo-spend-baseline.md` and `.json` (ignored). Night discount not applied.

| Document | Sessions | Requests | Credits (B) |
|---|---:|---:|---:|
| 02-modules-campaigns_plan.md | 27 | 3383 | 6.0414 |
| crm-go-live_plan.md | 32 | 3608 | 5.9021 |
| 04-inbox-channels_plan.md | 18 | 2107 | 3.9655 |
| 2026-10-20-oct2-phaseF-tooltips_plan.md | 9 | 1111 | 3.7848 |
| 2026-10-10-oct-phase4c-tooltips-finish_plan.md | 16 | 1778 | 3.5828 |
| 2026-10-20-oct2-phaseA-safety-and-truth_plan.md | 20 | 1614 | 3.3769 |
| colleague-m365-followup_plan.md | 14 | 1896 | 3.0933 |
| work-finding_plan.md | 16 | 1579 | 2.7718 |
| 2026-10-10-oct-phase1-token-levers_plan.md | 13 | 1396 | 2.5569 |
| 2026-10-20-oct2-phaseC-queue-that-finishes_plan.md | 8 | 1449 | 2.5539 |

## As built — OpenCode threshold and route exhaustion

Step 4: scoped model overlays now carry input 140,000 (or a tighter positive configured value).
The effective probe projects input and validates against the originally selected input bound using
`OpenCodeScopedGenerationBudget.inputLimit`. Context/output behavior and factory call sites are retained.
OpenCode v2 already passes the whole limit through. Focused checks: 103 tests across four specs, then
34 v2 tests after fixture refinement. Real compaction timing remains a live check.

Step 9: known exhausted MiMo quota makes route selection skip to the next usable choice. Executing
path (lines re-read 2026-11-26): `mimo-token-plan-probe.ts:98-99` buckets → `account-pool/account-quota-evidence.ts:53-68`
usable evidence → `account-pool/provider-account-selector.ts:102-104` exhausted veto → routing service keeps the vetoed
account out of `considered` (fallback comment `provider-account-routing-service.ts:427`) →
`plan-queue-route-usage.ts:135-140` unusable route → `pickRouteChoice` `:221-224` next ranked choice.
Unknown quota remains unknown until a provider-limit record supplies evidence. Operator-only worker
order remains for James after installation; no settings changed.

## Verification progress

- `npx tsc --noEmit`: exit 2, unrelated existing evidence file
  `docs/plans/2026-10-20-oct2-phaseD-tokens_evidence/audit-repairs-oct28/final-independent-collector-perf.ts`:
  missing relative imports lines 3–4 and implicit-any parameters lines 8–9. No task-file errors reported.
- Independent task-completion review started; final verdict pending queue implementation and full gates.
- Pending rebuilt-app checks recorded in `2026-10-28-plan-queue-mimo-spend_plan_livetest_superseded.md`.

## Cache drops — findings

163 drops: 122 under one minute (74.85%), 27 between one and five minutes (16.56%),
14 after five minutes (8.59%). In ten sampled drops, one coincided with compaction (a part
182ms before the drop at about 909k context), two followed gaps longer than five minutes,
and seven remain unexplained. Previous assistant agents were build/general, not compaction;
no pruning markers appeared in the other nine sampled sessions. Nearby session logs within
five minutes each side had no retry/error markers or provider/model switches.

Executing ACP prompt assembly adds system/RTK only on the first turn
(`src/main/cli/adapters/acp-cli-adapter.ts:2242-2251`). This investigation did not read transcript
prefix text, so it cannot establish actual provider prefix mutation, expiry or eviction. Neither
a Harness-side nor Xiaomi-side cause is proven; no speculative cache fix was added.
Numeric evidence: `_scratch/mimo-cache-drop-samples.json`, `_scratch/mimo-cache-drop-nearby-logs.json`.

## As built — report

Step 1: CLI supports date window/database overrides, readonly schema validation, batches of at most
200 session IDs, model-specific credits including reasoning, unknown-model nulls, matching, latest
per-document outcomes, daily totals, cache drops and Markdown/JSON. Six new SQLite fixture tests
and four existing audit tests pass. A fresh-review finding about stale outcome aggregation was fixed
with a two-worktree regression; baseline totals stayed unchanged. Related value/trial links added.

## As built — queue progress (not completion)

- Capacity now has a typed WorktreeCapacityError; prepare propagates it unchanged. Capacity waits
  return preparing → queued with an info-level waiting note, recognized by isHoldNote so it clears
  on successful spawn. Other prepare errors still park. Existing cap five is retained. Read-only
  count found 69 currently parked capacity items; none were resumed by this task.
- Resume prompts retain findings when there is no pending instruction; failed-send respawn no
  longer appends the instruction twice. Continue prompts are short and carry pending work/findings.
- Session records include provider/model/account/session ID/directory/time. The instance port was
  widened minimally. Records survive holds and restart, and clear on step-up, landed and skipped.
- Spawn reopening fences provider/model/account and working directory; accounts are pinned.
  Failed reopening retries fresh once. Startup failure ordering, fulfilled readiness after an
  error, and explicit user-close handling received independent review and regression work.
- Session helper extracted to `plan-queue-worker-sessions.ts` to meet the file-size ratchet.
- Verifier limit/question outcomes have distinct detail text; reliability limits remain unchanged.
- Migration remains pending James's numbering decision. This implementation is not runnable as a
  complete feature until its column migration is added. Scratch-only fixture setup tested seven
  store/capacity/pause cases; that is not a substitute for normal migration-backed verification.
- Queue implementer baseline: 45 files / 758 tests passed (`_scratch/test-run.pid-6906.log`).

Additional gate results so far: lint PASS; UI hints PASS; build:main PASS; build:renderer PASS.
Initial spec typecheck found private-pump test call (being fixed). Initial LOC check failed item-flow
size (helper extraction fixes it; final rerun pending). Final gates must run on settled code.

Root's initial selected-spec run overlapped implementation and produced a mixed-source result
(12 failures / 808 tests, `_scratch/test-run.pid-29656.log`). Several specs imported old code while
new tests were already on disk (missing new exports). This is not a valid clean baseline or final
result and is not counted as passing evidence. The separate implementer baseline above completed
before that task's edits. Final settled-source tests remain required.

## Current item status — awaiting migration decision

1. Report implemented; focused tests and production baseline pass; fresh report review finding fixed.
2. Capacity waiting implemented and targeted tests pass; live occupancy check pending restart.
3. Prompt fixes implemented and targeted tests pass.
4. Compaction input limit implemented and focused tests pass; live timing check pending restart.
5. Session storage/runtime recording implemented and isolated-fixture tests pass; production column migration pending approval to use number 30 (26–29 already used elsewhere).
6. Continuation/fallback implemented and targeted/reviewer tests pass; normal migration-backed full verification and live restart/provider checks pending.
7. Cache investigation completed; most sampled drops remain unexplained, no speculative change added.
8. Distinct verifier reasons implemented and tested; one-week recount deferred to live checklist.
9. Allowance skip path traced; James's operator-only ordering remains pending installation.
10. Fresh independent review found and verified fixes; final verdict FAIL/incomplete due absent migration and canonical verification prerequisites. Plan remains active/untracked; no commits.

Latest settled-source gate results: lint PASS, LOC PASS, UI hints PASS. Root spec typecheck began
before the final test-helper fix and saw the old failThenPass reference; queue implementer is
rerunning against current source. Root source typecheck still fails only the unrelated evidence
file listed above. Earlier main and renderer builds passed; final rebuilt outputs pending.
Full normal test suite has not run because the required production schema migration is absent.
Independent review record: `_scratch/mimo-gates/fresh-review.md` (ignored).

Current-source `npm run typecheck:spec`: PASS exit 0 (implementer session 7445, after helper-reference fix). Final `build:main`: PASS exit 0.

Final `build:renderer`: PASS exit 0. Both final application builds passed. Work stops at the explicit migration-number approval gate; no full-suite success or completion is claimed.

James approved using the next free migration number on 2026-10-29. Rechecking the checkout and queue branches before adding it; the earlier numbering blocker is resolved.

## Approved migration — 2026-10-29

James approved next free numbering. Rechecked all 131 queue branches plus current checkout:
26–29 occupied; migration 30 is free. Added `030_plan_queue_item_worker_session` and raised
LOOP_SCHEMA_VERSION to 30. The migration adds only nullable `worker_session_json`; it does not
alter existing rows or remove data. Normal (unmocked) store/schema tests PASS: 45 tests,
`_scratch/test-run.pid-75378.log`. Explicit v25 upgrade verifies run/item preservation, new
conversation round-trip, and repeat migration idempotency. This supersedes the earlier migration
blocker and scratch-fixture limitations; final normal queue/full-suite checks are now running.

## Post-migration verification and cleanup-failure fix

Normal queue/worktree suite: PASS 45 files / 778 tests (`_scratch/test-run.pid-75962.log`).
A subsequent fresh review reproduced a stop-failure hang in conversation-reopen fallback. Fixed:
failed termination now visibly parks worker-error, retains the worker/session/pending instruction,
and does no checkpoint or replacement spawn. Resume retries termination before requeuing and
cannot start a second writer while cleanup fails. Normal full pause-control file after fix:
PASS 41 tests (`_scratch/test-run.pid-67154.log`). A new independent context reproduced real
migration/control/report/budget checks: PASS 196 tests and seven selected integration/real-git/AST
checks (`_scratch/test-run.pid-90572.log`, `_scratch/test-run.pid-78234.log`), without schema mocks.

Post-fix canonical spec typecheck, lint and LOC: PASS exit 0. UI hints also PASS. General tsc still
fails only the pre-existing unrelated evidence collector imports and consequent implicit-any types.
This file is outside the plan's allowed edit scope and was preserved. The independent review cannot
give an overall PASS while that canonical gate is red; the plan therefore remains active regardless
of successful focused tests. Full-suite and final main-build results are still pending.

## Current authoritative status after approval and final fix

Steps 1–8: implementation/investigation complete, including real migration 30. Step 9 allowance
routing verified; operator-only saved worker ordering and one-week review remain in the live checklist.
Step 10: targeted verification complete; full suite failed nine tests outside the Plan Queue specs. Fresh closing review
found no unresolved actionable task-code findings but withheld overall PASS because the source
TypeScript gate remains red outside this plan's permitted files. Plan stays ACTIVE and untracked.

| Gate | Current result | Evidence |
|---|---|---|
| Source TypeScript | FAIL, unrelated existing collector imports/types | `_scratch/mimo-gates/approved-tsc.log` |
| Spec TypeScript after final fix | PASS | `_scratch/mimo-gates/fixed-spec.log` |
| Lint after final fix | PASS | `_scratch/mimo-gates/fixed-lint.log` |
| TypeScript file sizes after final fix | PASS | `_scratch/mimo-gates/fixed-loc.log` |
| UI hints | PASS | `_scratch/mimo-gates/approved-hints.log` |
| Main build after final fix | PASS | `_scratch/mimo-gates/fixed-main.log` |
| Renderer build | PASS | `_scratch/mimo-gates/approved-renderer.log` |
| Full suite | FAIL: 9 of 35,822 tests | `_scratch/mimo-gates/approved-full-tests.log` |
| Independent closing review | No open task-code findings; overall FAIL due canonical gate | `_scratch/mimo-gates/closing-review.md` |

No live app was restarted, no settings changed, no parked items resumed, no production database
written, no branch/worktree created, nothing staged or committed by this task. Live checks are
explicitly pending in `2026-10-28-plan-queue-mimo-spend_plan_livetest_superseded.md`.

## Final full-suite result

`npm run test:quiet`: exit 1, nine of 35,822 tests failed; raw summary
`_scratch/mimo-gates/approved-full-tests.log`, full log `_scratch/test-run.pid-64632.log`.
Failures are in browser close/mutation/error classification/target-persistence specs, native loop
finality (three cases), and remote worker health (two cases). No Plan Queue spec failed. A focused
reproduction and independent trace of these paths is in progress; do not call them established
pre-existing failures because this task did not run a pre-edit full-suite baseline.

Final main build passed after the stop-failure correction. No test commands remain running from
the full canonical sequence. Only the focused follow-up reproduction is in progress. The plan
must remain ACTIVE: the general TypeScript gate and full suite are red, and the independent gate
cannot return overall PASS. Installed-provider checks, one-week measurements and James's saved
worker order remain explicitly pending in the live checklist. No commit or push was made.

## Focused reproduction of full-run failures

Reran all six failing files together under normal configuration: PASS, 59 tests, exit 0 in 9s
(`_scratch/test-run.pid-88066.log`). Thus the nine failures did not reproduce in the focused run.
Independent trace places their executing paths outside this task (browser gateway, Claude native
finality and remote-node health). Current source already contains guards matching several failed
assertions, which is compatible with source changes elsewhere in this shared checkout during the
long full run; that cause is not established. Do not call the full suite green, and do not call
these established pre-existing defects. No tests were weakened or unrelated code altered to hide
these failures. Full run took 3088.9s. All commands started by this task have now finished.

Current final status: all requested code and read-only investigations are implemented; saved
routing/manual/live observations are deferred as recorded. Canonical completion remains blocked
by source TypeScript errors outside scope and a full-suite failure not reproduced by the focused
rerun. Plan remains untracked/ACTIVE and no completed rename was performed.

## Worker handover — 2026-11-03 (current)

**Ready for the independent queue verifier, not a full completion verdict.** The worktree supplied for this pass is
`/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-28-plan-queue-mimo-spe-3a164e`.
This plan and its existing live checklist remain untracked in the root checkout at their original absolute paths.
There is no linked spec. No commit, branch change, worktree creation, installed-app restart, production database
write, provider request, saved routing edit or parked-item resume was performed.

### Scope and implementation status

1. Steps 1–8 were already implemented in the supplied checkout, including nullable migration 30. Traced the
   report CLI, capacity error → queued waiting note → later pump, resume/findings prompts, scoped input limit
   → effective projection/assertion at the adapter factory, session recording/storage/clearing, reopen/fresh
   fallback, and verifier stop-reason execution paths. The original baseline and cache investigation are
   retained as historical measurements; this pass did not rescan the large production OpenCode database.
2. The only tracked change in this pass is in `src/main/plan-queue/plan-queue-pause-control.spec.ts:718`.
   The first broad focused run failed the startup-error/readiness test because it still asserted during
   real Git parking cleanup. It resumed at 22:42:06.316 UTC and logged removal cleanup at 22:42:07.339,
   beyond Vitest's default one-second `vi.waitFor` deadline. The unchanged isolated test and unchanged
   full pause-control file both passed on reproduction. Independent diagnosis traced error retention
   and replay through the item lock to the eventual parked transition.
3. The test now creates its readiness promise before scheduling Resume, awaits that actual promise and
   the existing coordinator settling helper, then makes the same exact parked/worker-error and single
   worker assertions. An additional assertion checks the original provider error text. No timeout,
   expected outcome, skip, configuration or production behavior changed. The edited test and full
   pause-control file pass. A separate scoped review found no actionable findings; it did not certify
   the whole task or independently rerun tests.
4. Step 9 remains operator-only in current `settings-control-policy.ts:501`. Saved MiMo-first ordering,
   provider/installed-app observations and week-later measurements remain open in
   [the live checklist](2026-10-28-plan-queue-mimo-spend_plan_livetest_superseded.md), checks 1–6. These are not inferred
   from unit tests. The Step 9 allowance-skip runtime path was re-read; no routing settings changed.
5. Step 10's full suite, formal fresh-eyes verdict and completed rename belong to the queue verifier and
   coordinator under the current worker instructions. They are deliberately unchecked above. Earlier
   full-suite failures are not relabeled as passing or as established pre-existing defects.

### Current checks and evidence

All paths below are relative to this pass's worktree, not the root checkout. The evidence directory is
`_scratch/mimo-worker-20261103/`; it contains `report.md`, `seal.json`, command receipts and full command logs.
Node v26.12.1 and SQLite CLI 3.54.0 were used. Test result caching and auxiliary failure summaries were disabled.

| Check | Result | Evidence |
|---|---|---|
| Broad focused queue/worktree/budget/report baseline | 48 files pass; pause-control file has one timing failure (859/860 tests pass); failed run retained | `focused.log`, `_scratch/test-run.pid-22769.log` |
| OpenCode factory/budget/account startup specs | PASS, 5 files / 150 tests | `opencode-startup.log` |
| Original startup-race test, isolated reproduction | PASS | `reproduce-readiness.log` |
| Original full pause-control file, before edit | PASS, 41 tests | `reproduce-pause-file.log` |
| Corrected startup-race test | PASS | `settled-readiness.log` |
| Corrected full pause-control file | PASS, 41 tests | `settled-pause-file.log` |
| Source TypeScript (`npx tsc --noEmit`) | PASS; historical collector errors do not occur in this checkout | `source-types.log` |
| Spec TypeScript after test correction | PASS | `settled-spec-types.log` |
| Lint after test correction | PASS | `settled-lint.log` |
| File-size check after test correction | PASS | `settled-loc.log` |
| UI hints | PASS | `ui-hints.log` |
| Alias and IPC generators | PASS; generated tracked files unchanged | `aliases.log`, `ipc.log` |
| Main and renderer builds | PASS; production source unchanged by the later test-only correction | `main-build.log`, `renderer-build.log` |
| Scoped independent test-change review | PASS for this test change only; full task gate pending | `independent-test-review.md` |
| Full suite / formal queue-verifier verdict | NOT RUN by this worker, per current instructions | verifier's next step |

The broad command was not repeated after the isolated test correction; its failed result remains explicit.
All other selected files passed in that run, and the entire changed file passed after correction. Full logs
and actual exit codes are preserved in `receipts.json`, `extra-receipt.json` and `followup-receipts.json`.
Generated `dist/` is disposable and removed after evidence sealing; `cleanup.json` records removal and
dependency retention. No live browser or desktop application was launched. The plan has not been renamed.

## Recovery remediation — 2026-11-05

Resumed in the same AIO-managed worktree after the previous worker ended. No branch, worktree,
commit, push, routing change, production database write, application restart or completed rename
was performed. This plan remains untracked in the root checkout; there is no linked spec.

### Recovered finding and reproduction

Read the latest stored queue verdict for this exact item using a read-only SQLite connection.
Round 2 failed because `npm run test:quiet` exceeded 2,700,000 ms. It also recorded
`typecheck:spec` failing with TS2683 in `plan-queue-group-landing.spec.ts:340`, classified by the
queue as also failing on its base. The full-run log (`_scratch/test-run.pid-26292.log`) spans
21:40–22:24 UTC, contains 124 completed spec files, and includes a real hook-test timeout in
`plan-queue-pause-control.spec.ts`. The timeout finding is real and is **not resolved** by the
focused passes below. No full-suite PASS is claimed.

Reproduced before editing:

- `npm run typecheck:spec`: exit 2, TS2683 on the mock callback's untyped `this`.
  Evidence: `_scratch/mimo-recovery-spec-baseline.log`.
- Complete pause-control file: exit 1, 39/41 passing. The real Git hook/rollback/resume test
  exceeded its five-second total deadline (6,562 ms); the successful late-worker Close all
  case missed the default one-second `vi.waitFor` deadline.
  Evidence: `_scratch/test-run.pid-87836.log`, `_scratch/test-results.pid-87836.json`.
- The same two unchanged tests passed in isolation. The hook test alone took 4,730 ms, close
  to its default five-second limit. Evidence: `_scratch/test-results.pid-83441.json`.
- A current CPU sample reported all 18 cores busy and load average about 33. This supports
  investigating shared-host scheduling; it does not establish the sole cause of the earlier
  full-suite timeout. No stress test, forced concurrency increase or global setting change
  was used.

### Changes and current evidence

1. `plan-queue-group-landing.spec.ts:339`: explicitly typed the existing callback receiver
   `this: PlanQueueCheckGroups`. The callback and its assertions retain the same runtime behavior.
2. `plan-queue-pause-control.spec.ts:449`, `:601`, `:651`: the delayed triage/worker/checker
   fixtures now signal when their creation callback reaches the deliberately blocked point.
   The tests await that signal, then retain the defined-ID assertion and every existing
   Close all/Pause/Resume state, error, work-preservation and session-count assertion.
3. The real hook/rollback/resume test uses a bounded 30-second integration-test budget at
   `plan-queue-pause-control.spec.ts:365`, matching the existing real-Git group-landing suite's
   budget. Its behavior assertions and real hook remain unchanged. Other test deadlines,
   production behavior and queue gate budgets are unchanged.

After editing, ran both **complete** changed spec files together with cache and auxiliary
failure summaries disabled: exit 0, 70/70 tests passed, zero skipped/pending/todo tests,
416.0 seconds. Evidence: `_scratch/test-run.pid-85626.log` and
`_scratch/test-results.pid-85626.json`.

All seven worker gates passed separately: source TypeScript, `typecheck:spec`, lint,
TypeScript file sizes, UI hints, main build and renderer build. Exact commands, actual
exit codes, durations and full log locations are in
`_scratch/mimo-recovery-20261105/receipts.json` in this worktree. `git diff --check` passed.

The full suite remains assigned to the independent queue verifier under Step 10. It was not
rerun by this worker and must not be inferred from the focused pass. Native fresh-agent startup
failed twice because the recovered parent thread's rollout could not be loaded. A separate
Codex review process then failed before reviewing because its local account had no allowance.
A fresh read-only review through the other installed CLI returned no review output after about
ten minutes, including a final bounded wait. Stopped only that task-owned reviewer process
with SIGTERM; its shell returned exit 143 and `kill -0` confirmed it no longer existed.
Evidence: `_scratch/mimo-recovery-20261105/independent-review-claude.log` (startup warning only,
no findings or verdict). This is not a completed independent review. No fresh PASS is claimed.

Self-review of the final diff found no additional issue: no assertions removed, no tests
skipped/deleted, no suppressions, no production/configuration/dependency changes. Both full
changed spec files passed with all assertions enabled. Only the two named spec files are
modified in this checkout. The root plan is still `??` (untracked). All commands started by
this recovery pass have ended; no task-owned agent or test process was left running.

**Remaining:** the original full-suite timeout is a valid unresolved finding, and formal
fresh-eyes verification remains unavailable in this recovered worker session. The coordinator
must obtain a complete full-suite run and an independent verdict in a separate review session
before treating the plan as complete. No completed rename was performed. The plan remains ACTIVE.

> Plan Queue parked work: `queue/2026-10-28-plan-queue-mimo-spe-3a164e` — 4 commit(s), reason: worktree-error.
