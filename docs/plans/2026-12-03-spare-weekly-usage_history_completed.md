# Spare weekly usage, stage 1: history

Round evidence for `2026-12-03-spare-weekly-usage_plan_completed.md`. Closed 4 December 2026.

## Step 1: the decision function (4 December 2026, queue job)

Files, in the queue worktree: `src/main/spare-usage/spare-usage-constants.ts`, `spare-usage-decision.ts`,
`spare-usage-decision.spec.ts`. The two source files import only the `ProviderQuotaSnapshot` types and each other:
no Electron, database or Linear import.

### Checks

| Command | Result |
| --- | --- |
| `npm run test:quiet -- src/main/spare-usage/spare-usage-decision.spec.ts` | exit 0, 82 tests passed (ran on the Windows PC) |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:spec` | exit 0 |
| `npm run lint` (ng lint) | exit 0 |
| `npx oxlint --config .oxlintrc.json src/main/spare-usage` | exit 0 |
| `npm run check:ts-max-loc` | exit 0 |

No generated files are affected (no channel, schema or alias change).

### Mutation checks

Each: guard removed in `spare-usage-decision.ts`, spec run (`npx vitest run`, local), failures read, file restored
byte for byte (compared with a copy; `cmp` clean after the last one). The `:line` is the first failing assertion in
`spare-usage-decision.spec.ts`.

1. **Drop the switch check** (`if (!input.switchedOn) return 'off'` removed): 3 failed.
   `reason codes, each alone > off: the switch is not on` (:284), `... > off whatever the readings say` (:289),
   `... > reports the first rule that fails when several do` (:418).
2. **Drop the 36-hour bound** (`hoursToReset > SPARE_USAGE_WINDOW_HOURS` made `false`): 3 failed.
   `the start rule (spec rule 4 table) > starts at exactly 36 hours and not a moment before the window opens` (:230),
   `reason codes, each alone > outside-window: more than 36 hours to the reset, with a time estimate` (:324),
   `... > after the reset (resetsAt 167 hours away) is outside-window` (:333).
3. **Start when left equals kept back** (`!(left > keptBack)` made `left < keptBack`): 9 failed. The "not at it or
   below" check of every table row except 1 hour, both columns: no-other-account at :190 and other-account at :203
   (for example `36 hours to reset > no other account: starts above 72% left, not at it or below` :190), plus
   `keeps back exactly what is left: start when left equals kept back is refused` (:211).
4. **Ignore the model-specific weekly windows** (the `claude.weekly-…` branch made `false`): 3 failed.
   `readSpareUsageWindows > weekly 40 used and a model-specific weekly window 95 used gives 5 left` (:76),
   `the stop decision > stops for a model-specific weekly window at 98` (:443),
   `accountHasUsageToFallBackOn > judges the fullest weekly window, as "usage left" does` (:158).
5. **Ignore the paid-credits input** (both reads removed: the start refusal and the stop): 4 failed.
   `reason codes, each alone > paid-credits-on: paid extra credits are allowed in settings` (:297),
   `... > reports the first rule that fails when several do` (:419),
   `paid extra credits > refuses to start whatever the readings say, and running jobs must stop` (:464),
   `paid extra credits > stops running jobs even when there is no reading` (:470).

### Choices and findings for later steps

- **The table's last cell is overruled by rule 7.** At 1 hour to the reset with another account having usage, the
  table says "more than 1% left", but rule 7 (no start at 98% used, so left must exceed 2%) is stricter. The code
  follows rule 7; the 1-hour alone cell (more than 2%) coincides with it. The test for that row uses 2.1% and expects
  `week-full` at 1%.
- **Order of reason codes** when several apply: `off`, `account-not-allowed`, `paid-credits-on`, `no-reading`,
  `stale-reading`, `outside-window`, `too-close-to-reset`, `week-full`, `five-hour-full`, `in-use`, `at-capacity`,
  `kept-back`. Hard limits come before waits, so the Accounts page status line names the most useful cause.
- **Stop decision** is independent of the switch and of reading age: `paid-credits` first, then `week` (98), then
  `five-hour` (90). A week figure whose reset time has passed is ignored for the stop (it describes last week).
  A stale high figure can stop a job early; it never lets one start.
- **Inputs are plain booleans and numbers.** `allowedForAutomaticWork` is one boolean (the service folds enabled,
  "Automatic use" and the never-use list into it); `lastUsedByUserAt` is a number, and the service passes `now` for a
  session of James's that is busy; null means never seen.
- **Boundaries:** a reading is fresh at exactly 15 minutes (30 for the other account's), James's quiet time is over at
  exactly 30 minutes, and a start is allowed with exactly 30 minutes to the reset. Percent used is rounded to six
  decimals so `7 / 100 * 100` cannot move a figure across a line.
- **`estimatedStartAt`** is given for `outside-window`, `in-use` and `kept-back` (and equals `now` when a job may
  start). It is the later of: now, the window opening, the moment the amount kept back has shrunk to what is left, and
  the end of James's quiet time; null if that is within 30 minutes of the reset. Other reasons give null.
- A test file runs in about 0.3 s locally with `npx vitest run`; the `test:quiet` wrapper sent it to the Windows PC
  (about 50 s). Mutation runs used the local call.
- Not checked in this step: nothing here is wired into the app; there is nothing to run live yet.

## Step 2: the per-account switch (4 December 2026, queue job)

Changed, in the queue worktree: `src/shared/types/provider-account.types.ts` (`useSpareUsage?: boolean`),
`packages/contracts/src/schemas/provider-account.schemas.ts` (profile schema field, optional; update payload field and
its "at least one field" check), `src/main/providers/account-pool/provider-account-store.ts` (`UpdateProviderAccountInput`
and `updateProfile`), `src/main/ipc/handlers/provider-account-handlers.ts` (the "anything to update" condition, the
pass-through, `toSafeProfile`, an info log line), `src/preload/domains/provider-account.preload.ts` and
`src/renderer/app/core/services/ipc/provider-account-ipc.service.ts` (view and `update` types).

- **Switching off deletes the key.** `updateProfile` builds the record, then sets `useSpareUsage = true` or runs
  `delete` for false. It does not copy the `signInApprovedAt` pattern, which leaves an own key holding `undefined`.
  `toSafeProfile` returns the field only when true. No settings migration.
- **No provider restriction** on the field (the plan says no refusal); the decision function's `allowedForAutomaticWork`
  input is where an unsuitable account is kept out.
- **Tests added** (3 files): schema spec (record with no field loads, field accepted, non-boolean refused; update with
  only this field passes, wrong type refused); store spec (saves and reads back for a pooled Codex account and for
  Claude `legacy` while Codex `legacy` is untouched, other edits keep it; off leaves no key in the stored record or its
  JSON; an old-style record with no field still saves any account); handler spec (update to list to stored record,
  pooled and `legacy`, off removes it, non-boolean refused). Targeted run: 3 files, 58 tests passed.
- **Mutation checks:** (1) profile schema field made required: 33 of 58 failed, including `ProviderAccountStore still
  saves any account when a stored record has no spare-usage field` and `ProviderAccountProfileSchema loads a stored
  record with no spare-usage field and accepts the field when present`. (2) field left out of the update payload's "at
  least one field" check: 2 of 36 failed, `IPC payloads accepts an update that carries only the spare-usage switch, on
  or off` and the handler spec's round-trip test. Both reverted; the final diff has neither.
- **Gates:** `npm run checks` (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) all
  passed, run on the Windows PC. No generator output changed (no channel or alias added).
- **`git status` for the account-pool files** (worktree, before the job's commit): only
  `src/main/providers/account-pool/provider-account-store.ts` and `provider-account-store.spec.ts` are modified;
  nothing else under `src/main/providers/account-pool/` is changed, staged or untracked. Other modified files are the
  seven listed above outside that folder. No stash, branch or commit made.
- **Not checked:** no Accounts-page control yet (a later step); no run against the real settings file or a running app.

## Step 3: a job tied to one account (built 4 December 2026, queue worktree, nothing committed)

New files: `src/main/automations/automation-account-tied.ts` (the rules: `isAccountTied`, `assertNotAccountTied`,
`tiedJobSkipReason`, `accountTiedSessionConfig`, `tiedProviderRefusal`), `automation-runner-refusals.ts` (the piece moved
out of the runner to make room), `src/main/mcp/orchestrator-tools-rpc-params.ts` (moved out of the tools server).
Specs: `automation-account-tied.integration.spec.ts` (22), `automation-tool-impl.account-tied.spec.ts`,
`ipc/handlers/automation-handlers.account-tied.spec.ts`, `mcp/orchestrator-tools-rpc-server.account-tied.spec.ts`,
`orchestration/orchestration-handler.account-tied.spec.ts`; additions to the specs for computer preference, mobile
gateway handlers, continuity state, revival, the session guard, the reconciler account swap and
`instance-manager.change-model`.

- `AutomationAction.accountProfileId` is in the shared type only; not in the contracts schemas or the tool arguments.
- `assertSessionKeepsRoute` replaces the Linear-only provider guard: a tied session refuses a provider or account change;
  a Plan Queue ticket session still refuses only a provider change. Both callers (`runtime-reconciler.ts`,
  `instance-lifecycle.ts` `requestModelChange`) call it.
- `inferRoleFromContext(parentId, accountTied)` returns `automation_runner` for a marked session; the mark is threaded
  through the command context. Tools server refuses every method for a marked session ("This job cannot use Harness
  tools."), checked in `handleRequest` before the rate limit.
- Mark is saved in the session state and refused by both revival configs.

**Mutation checks** (each applied to the source, the 11 Step 3 specs run, then reverted):

| # | Mutation | Result |
|---|---|---|
| 1 | drop the allowed-accounts line | 1 failed: `is created with exactly that one account, no other provider to fall back to, the automation origin and the mark` |
| 2 | drop the empty other-provider list | the same test |
| 3 | skip the real-provider check | 1 failed: `fails the run, and creates no session, when the provider it would get is not the job's own` |
| 4 | IPC schema accepts the field | 3 failed, e.g. `does not accept the field in the create or update payload schemas either` |
| 5 | drop the restart-retry exclusion | 2 failed: `a restart marks an interrupted tied run failed, and only the ordinary one gets a retry time` and the start-up variant |
| 6 | judge a marked session as `parent_orchestrator` | 4 failed, e.g. `refuses spawn_child, in words that name the role, and does nothing` |
| 7 | drop the tools-server check | 10 failed, e.g. `refuses a loop start, by name, before anything runs` |
| 8 | mark left out of saved state | 2 failed: `records the account-tied mark from the create config…`, `keeps the account-tied mark through being put to sleep and woken…` |
| 9 | revival rebuilds a marked session | 2 failed: `does not recover a crashed session whose saved state is an account-tied job…` and the document-review one |
| 10 | allow deleting a tied automation | via IPC: 1 failed (`refuses to delete a tied automation…`); via the tool: 1 failed (`refuses to delete a tied job`) |

**Gates:** `npm run checks` on the Windows PC: typecheck, lint, ts-max-loc, ui-hints, build:main, build:renderer passed;
`typecheck:spec` failed once on loose mock types in my new tool-impl spec, fixed, then typecheck:spec, lint and
ts-max-loc passed again. `npm run lint:fast`: no warnings in the new files. Test run for `src/main/automations`, `mcp`,
`orchestration`, `session`, `instance`, `ipc/handlers`, `mobile-gateway`: 991 files, 13,455 tests passed, so the existing
automation tests are unchanged and green. Line counts: `automation-runner.ts` 909 to 894, `orchestrator-tools-rpc-server.ts`
924 to 906; no ceiling touched. No generator output changed (no channel or alias added).

**Not checked:** no run against a live app (a tied job is not started by anything until Step 5+ exists); the full
repository test suite was not run, only the folders above.

## Step 4: the ticket table and its store (built 4 December 2026, queue worktree, nothing committed)

**Migration number: 60, `060_spare_time_tickets`**, the next free number after 059 (the reserved block 46 to 49 is
untouched). `LOOP_SCHEMA_VERSION` is now 60. Files: `src/main/spare-usage/spare-time-ticket-migration.ts` (the table and
a state index; `state` has a CHECK on the six states), `spare-time-ticket-store.ts`, `spare-time-ticket-store-singleton.ts`;
specs for each; `SPARE_TICKET_MAX_ATTEMPTS` (3) and `SPARE_TICKET_RESULT_MAX_CHARS` (20,000) added to
`spare-usage-constants.ts`.

**Room in `loop-schema.ts`:** migration 040 (livetest port, 19 lines) moved unchanged to
`PLAN_QUEUE_LIVETEST_PORT_MIGRATION` in `plan-queue-migrations.ts`; same version, name and behaviour, same place in the list.
`loop-schema.ts` went 700 to 684 lines with the new import and entry in; `check:ts-max-loc` passes, no ceiling changed.
Three older specs that hard-code "the last migration is 059" now say 060 (`plan-queue-section-migration.spec.ts`,
`plan-queue-linear-ticket-store.spec.ts`, `plan-queue-store.spec.ts`); nothing else in them changed.

**Store rules (decisions, all in the store, each tested):**
- Every write names the state it moves a row out of, so two writers cannot take one ticket. `confirm` refuses (false) a
  running ticket; it accepts any other state, including `done` and `removed`, as James's explicit new choice, and clears
  the attempts, last run and old result. `markRunning` only from `confirmed`. `markChanged` only from `confirmed`.
  `markRemoved` only from `confirmed`, `changed` or `stopped`: a running ticket is left to finish and a `done` one keeps its result.
- `recordResult`, `markRemoved` clear `approved_brief` in the same UPDATE. `recordResult` and a stopped attempt also clear
  `automation_id`, so "every automation in use" lists running rows only and Step 8's startup sweep can tell a leftover apart.
- `recordStoppedAttempt` counts one attempt, goes back to `confirmed`, or to `stopped` at the third (in a transaction).
  `putBack` counts nothing and clears the run fields.
- Order is one exported comparator: priority 1 to 4, then none (0), then the ticket number as a number, then the identifier.
  `nextConfirmed(canRun?)` takes a predicate so Step 8 can pass over tickets a provider's team rules do not allow.
- `list()` and `runningRows()` return a summary with no brief; only `get` and `nextConfirmed` carry it.
- The result is cut to 20,000 characters without ending on half of a two-part character.
- Getter: a stateless wrapper like `plan-queue-linear-ticket-store-singleton.ts` (a new store per call, null when the loop
  database is missing). **It has no `_resetForTesting()`**: there is nothing cached to reset, none of the Linear ticket
  store's wrappers has one, and `singleton-reset.ts` is a register that nothing like this uses. Tests replace the module.

**Targeted tests:** `npm run test:quiet` over `src/main/spare-usage`, the three loop-schema specs, the Plan Queue section,
Linear ticket store, store and identity-migration specs: exit 0 (the last run 5 files, 162 tests, on the Windows PC; the
first run of the wider set 246 tests, two failures that were my own spec mistakes, fixed). New: 22 store tests, 6
migration tests, 2 getter tests.

**Real database copy:** `sqlite3 -readonly <live loop-mode.db> ".backup _scratch/spare-time-real-copy.db"`, then
`PRAGMA journal_mode=DELETE` on the copy only (an in-memory image cannot be WAL). The copy was at migration 59 with 3,032
queue items. With `SPARE_TIME_REAL_DB_COPY` set, `npx vitest run src/main/spare-usage/spare-time-ticket-migration.spec.ts`
on this Mac: 6 of 6 passed. After migrating the copy, every other table kept its row count, the new table is empty with 22
columns, receipt 60 is `060_spare_time_tickets`, and a second run did nothing. The spec skips without that variable
(the remote test machines have no real database), so the verifier sees 5 of 6 run unless it sets it. The copy was deleted
afterwards. The live file was only read through `sqlite3 -readonly`.

**Mutation checks** (applied to `spare-time-ticket-store.ts`, store spec run with `npx vitest run`, reverted; `diff` clean):

| # | Mutation | Result |
|---|---|---|
| 1 | confirm leaves attempts as they were | 1 failed: `re-confirms a stopped ticket: new text, attempts back to zero…` |
| 2 | confirm allowed while running | 1 failed: `refuses to re-confirm a running ticket and changes nothing` |
| 3 | result leaves the brief | 1 failed: `records the result: done, brief cleared in the same write…` |
| 4 | removal leaves the brief | 1 failed: `removes a confirmed, changed or stopped ticket and clears its brief…` |
| 5 | "no priority" sorts first | 1 failed: `runs priority 1 to 4 first, then no priority…` |
| 6 | ticket number ignored | 2 failed, including `compares ticket numbers as numbers, so ORC-9 comes before ORC-10` |
| 7 | stops at the fourth attempt | 3 failed, including `counts a stopped attempt and goes back to confirmed until the third, then stops` |
| 8 | markRunning from any state | 2 failed, including `marks a confirmed ticket running… and only a confirmed one` |
| 9 | no result cap | 1 failed: `keeps no more than the result limit…` |
| 10 | list carries the brief | 1 failed: `lists without any brief…` |

**Gates:** `npm run checks` (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) all exit 0,
run on the Windows PC. `npm run verify:architecture` passed (inventory unchanged). No channel or alias was added.

**Not checked:** the full repository test suite (the verifier runs it); nothing calls the store yet (Steps 5 to 8).

## Step 5: reading "Spare time" tickets (4 December 2026, queue job)

Changed, in the queue worktree: `src/main/plan-queue/linear/linear-tickets.ts` (new `listLinearTicketsByLabel` and
`countLinearLabelsNamed`; the page loop of `listLinearTickets` moved into one private `readListPages` that both lists use),
`linear-ticket-reader.ts` (`readHarnessLabel` now calls `countLinearLabelsNamed`, no behaviour change),
`linear-not-agent-reachable.spec.ts` (guard). New: `src/main/spare-usage/spare-time-reader.ts`,
`spare-time-reader-singleton.ts`, `spare-time-reader.spec.ts`.

**Connector arguments (read from this session's own Linear tool list, `list_issues` schema, 4 December 2026).**
`label` (label name or id), `state` (one value: a state type, name or id), `project`, `team`, `limit` (max 250), `cursor`,
`fields` (enum; includes `uuid`, `labels`, `status`, `statusType`, `project`, `projectId`, `team`, `teamId`, `priority`,
`parentId`; `description` is not asked for). `includeArchived` defaults to false. `state` takes **one** value, so "not
started" and "backlog" are two reads, with Linear's own kind words `unstarted` and `backlog`, each read to its last page,
not-started tickets first. A ticket whose `statusType` is not the kind asked for is dropped (connector ignored the
filter), and a ticket seen in both reads is kept once. So the connector can filter by backlog and the "read by label
alone" fallback was not needed. Nothing was called on Linear for this: schema read only.

**Built.** `SPARE_TIME_LABEL_NAME`, `spareTimeCandidates(tickets, teams, readyTeamIds)` (reason order: not set up, client,
not ready; the client reason is the exact sentence "Client-team tickets are switched on later."),
`ticketMayRunOnProvider(team, provider)` (false for no saved team), `spareTimeFolders(readAll())` (broken links skipped;
a project linked twice keeps the first folder), `SpareTimeReader` (15-minute list with its age, `refresh`, one shared
in-flight read, refuses with `reasonToHold()` before anything, even with a kept list; a missing or doubled label returns
a note and drops the kept list). Call limit for one read: 60 (`SPARE_TIME_CALL_LIMIT`). A Linear failure is thrown, never
an empty list. Log lines hold counts only. The singleton is `getSpareTimeReader()` with
`_resetSpareTimeReaderForTesting()` (the Linear singletons are not in `singleton-reset.ts`, so this one is not either).
Nothing calls the reader yet (Steps 6 to 8). `linear-not-agent-reachable.spec.ts` lists the two new files as allowed
importers of the Linear folder, and a new test there fails if anything under `src/main/mcp/` or the Plan Queue tool
operations names the reader.

### Checks

| Command | Result |
| --- | --- |
| `npx vitest run src/main/spare-usage src/main/plan-queue/linear` | exit 0, 21 files, 419 passed, 1 skipped (the skip is the existing real-database copy test) |
| `npm run typecheck` / `typecheck:spec` | exit 0 / exit 0 |
| `npm run lint` | exit 0 |
| `npx oxlint --config .oxlintrc.json src/main/spare-usage src/main/plan-queue/linear` | 2 warnings, both in files this step did not touch (`linear-discovery.ts:128`, `linear-preview.ts:135`) |
| `npm run check:ts-max-loc` | exit 0 (`linear-tickets.ts` 332 lines) |
| `npm run build:main` | exit 0 (it rewrote `codex/generated/app-server-protocol.gen.ts` for the installed Codex version; reverted, not part of this step) |
| `npm run verify:architecture` | exit 0, inventory unchanged |

Not run: `npm run build:renderer` (no renderer file changed), the full test suite (the verifier runs it).

### Mutation checks

Each applied to `spare-time-reader.ts`, `npx vitest run src/main/spare-usage/spare-time-reader.spec.ts`, file restored
(`cmp` clean).

| # | Mutation | Result |
|---|---|---|
| 1 | client team treated as own (the client branch made `false`) | 3 failed: `never lets a client-team ticket be confirmed, even when the team is ready`, `keeps the order of the list and gives each ticket its own verdict`, `lists not-started and backlog tickets with a verdict and a folder each` |
| 2 | `ticketMayRunOnProvider` returns true | 2 failed: `a team that allows only Claude: Claude yes, Codex no`, `a team with no providers, or no saved rules, allows none; provider spellings are the routing's` |

### Step 5, verifier round 1 fix (4 December 2026)

Finding: the 60-call limit did not cover the team-ready checks. `SpareTimeReader.read()` made one `LinearCallCounter(60)`
for the label check and ticket reads, then called `deps.isTeamReady` per team, which made `list_teams`,
`list_issue_statuses` and (own teams) `list_users` calls the counter never saw.

Fix: `LinearTeamRuleService.isTeamReady(teamId, counter?)` threads an optional counter through `stableCheck`,
`runChecks`, `listTeams`, `listStatuses` and `listMembers`; each calls `counter?.beforeCall()` before its connector call
(per page for the paged reads). `isLinearTeamReady(teamId, counter?)` passes it on; the reader's dependency is now
`isTeamReady(teamId, counter)` and passes its own counter. A limit hit throws `LinearCallLimitError` (not a
`LinearCallError`, so `isTeamReady` does not turn it into "not ready"), as for the ticket reads. Other callers (the
editor's `choices`/`check`) pass no counter and are unchanged.

New tests: `linear-team-rules.spec.ts` "counts every connector call of a check against a shared counter, and stops at
its limit" (an own team costs 3 calls; a limit of 2 rejects with `LinearCallLimitError` and makes at most 2 calls);
`spare-time-reader.spec.ts` "counts the team checks against the same call limit as the ticket reads" (a stub that spends
the whole limit makes `list()` reject with `LinearCallLimitError`, having been given less than the limit).

| Command | Result |
| --- | --- |
| `npx vitest run src/main/spare-usage src/main/plan-queue/linear` | exit 0, 21 files, 421 passed, 1 skipped |
| `npm run typecheck` / `typecheck:spec` | exit 0 / exit 0 |
| `npx eslint` on the touched folders | 3 `array-type` errors, all on lines this fix did not touch (`linear-team-rules.spec.ts:51,100`, `spare-usage-decision.spec.ts:174`); none in changed lines |
| `npm run check:ts-max-loc` | exit 0 |

Not run: `npm run lint` in full, `build:main`/`build:renderer` (no build input changed beyond two typed parameters), the
full test suite (the verifier runs it).

## Step 6: confirming a ticket, and noticing a change (4 December 2026, queue job)

Files, in the queue worktree: `src/main/spare-usage/spare-time-confirm.ts` (+ `.spec.ts`), `spare-time-confirm-singleton.ts`,
a new `unconfirm(linearId)` on `spare-time-ticket-store.ts` (+ two store tests), and `linear-not-agent-reachable.spec.ts`
(the singleton is an allowed importer of the Linear folder; two new reach tests).

### What was built

- `SpareTimeConfirmService` with injected reader, store getter, one-ticket read, team rules, clock and token maker.
  `showTicket(linearId)`: the reader's list (held or label problem refuses with the reader's own words), the row must have
  `canConfirm`, then `readLiveTicket(identifier)`; the live team must equal the list row's team and the live labels must
  still hold "Spare time" (else "changed since the list was read, refresh"); the brief is `buildTicketBrief`. Over the limit
  (`isBriefOverLimit`): returns `too-long` with the brief and the plan's sentence, no token. Otherwise a one-use token
  (`randomUUID` in the app), ten minutes, holding brief, hash, live title, live team and project, and the **list row's
  priority**. Showing a ticket again replaces its earlier token.
- `confirmTicket(token)` is synchronous and reads nothing: it deletes the token first (one try, whatever the outcome),
  refuses unknown/used/expired (`now >= expiresAt`), then `store.confirm(...)` with exactly the held values. A running
  ticket is refused ("This ticket is running now").
- `unconfirmTicket(linearId)`: **decision**: the store has no "waiting for an OK" state, and the page's "Waiting for your
  OK" is a list ticket with no row, so taking back deletes the row (new `SpareTimeTicketStore.unconfirm`, only from
  `confirmed`, `changed`, `stopped`, `removed`). Refused for `running`, for `done` (its result stays) and for no row. Any
  token held for that ticket is dropped.
- `checkBeforeStart(row, provider)`: not `confirmed` or no brief gives `not-confirmed`. **Decision**: the provider rule is
  checked first (a team that does not allow the provider gives `not-on-this-account`, no Linear read and no change),
  then `reader.list({ refresh: true })` (held or label problem gives `unavailable`, no change). Off the list gives
  `removed` (label off, started by someone else, or deleted: the list reads only not-started and backlog tickets). On the
  list in a different team than confirmed gives `changed` (**decision**: a ticket moved to a client team, or to another
  team, no longer is what James confirmed; `changed` makes him look again, and re-confirming a client ticket is refused by
  the reader). Same team but the reader says it cannot be confirmed (team not ready, or the team became client) gives
  `not-allowed`, no change. Then `readLiveTicket`: `gone` gives `removed`; a different hash, team or project gives
  `changed`; else `ok`. A Linear read that throws calls `noteReadFailure` and rethrows; nothing changes.
- Agent reach: no file outside `src/main/spare-usage/` may import `spare-time-confirm` except
  `src/main/ipc/handlers/spare-time-handlers.ts` (Step 9); nothing under `src/main/mcp/` or in
  `plan-queue-tool-operations.ts` names the service, the table or the three call names or imports the spare-usage folder;
  the listed tool names (`PLAN_QUEUE_TOOL_NAMES`, `ORCHESTRATOR_CORE_TOOL_NAMES`) and every `orchestrator_tools.*` method
  string written under `src/main/mcp/` contain no "spare" or "confirm". Nothing is wired to IPC yet (Step 9).
- Not done on purpose: the service is not started by anything; the passed-in row's state is the snapshot the service
  took, and the later `markRunning` (Step 8) is state-guarded, so a row taken back between the check and the start does
  not run.

### Checks

| Command | Result |
| --- | --- |
| `npm run test:quiet -- src/main/spare-usage src/main/plan-queue/linear/linear-not-agent-reachable.spec.ts` | exit 0, 7 files, 168 tests (ran on the Windows PC) |
| `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) | all seven passed |
| `npx oxlint --config .oxlintrc.json src/main/spare-usage src/main/plan-queue/linear/linear-not-agent-reachable.spec.ts` | no output |

No generated file is affected (no channel, schema or alias change). Not run: the full test suite (the verifier runs it).

### Mutation checks

Each applied to `spare-time-confirm.ts`, `npm run test:quiet -- src/main/spare-usage/spare-time-confirm.spec.ts`, file
restored (`diff` clean).

| # | Mutation | Result |
|---|---|---|
| 1 | `confirmTicket` also reads the ticket again (a fire-and-forget `readTicket`, before the store write) | 4 failed: `stores what was shown even when the ticket changes in Linear between show and confirm, and reads nothing`; `stores a ticket body that gives instructions as data, and sends nothing anywhere`; `marks the ticket removed when someone else started it ...`; `marks the ticket changed when it moved to a client team, and starts nothing` (the last two count reads) |
| 2 | `checkBeforeStart` skips the hash comparison | 2 failed: `stops a changed description and marks the ticket changed`; `stops a changed title and a new comment` |
| 3 | `checkBeforeStart` skips the provider check | 1 failed: `does not change the row when the team's rules do not let this provider see the ticket, and reads nothing` |

## Step 7: the prompt, the folder and the job (4 December 2026, queue job)

Files, in the queue worktree: `src/main/spare-usage/spare-time-job.ts`, `spare-time-job.spec.ts` (20 tests), and a
`spareTimeJob` entry in `src/main/context/prompt-budgets.spec.ts`. No Electron or database import in the new module;
it uses `node:fs/promises`, `spareTimeFolders` (reader) and `briefAsBlockText`.

### What was built

- `SPARE_TIME_INSTRUCTIONS` and `SPARE_TIME_TASK` (fixed wording, house style: role and goal first, brief as data in
  `<ticket_brief>` with the closing tag escaped by `briefAsBlockText`, task and the three-heading answer after it).
  `buildSpareTimePrompt(brief)` joins them. Each rule's failure is named in the comment above the constant.
- `resolveSpareJobFolder(ticket, deps)`: the linked folder (via `spareTimeFolders`, which already skips a broken link)
  when it is still a directory; otherwise `<userData>/spare-time-jobs/<identifier>/`, made with a recursive mkdir. The
  folder name keeps only letters, digits, dot, dash and underscore and drops leading dots, so an identifier cannot
  leave its parent; an empty result falls back to `ticket-<linearId>`. `realSpareJobFolderOperations` is the disk pair.
- `spareJobName`: `Spare time: <identifier> <title>`, one line, cut to 100 whole characters with a closing `…`.
- `buildSpareTimeAutomation(row, account, folder)`: one-time schedule at 1 January 2099, `missedRunPolicy: 'skip'`,
  new-session destination, the account's provider, no model, `yoloMode: true`, `executionProfile: 'standard'`,
  `accountProfileId`, the prompt, the folder. Not hidden, enabled. Throws for a row with no stored brief.

### Choices

- **The plan's signature has two arguments; this has three.** The folder is made (a disk write) before the input is
  built, so it is resolved first with `resolveSpareJobFolder` and passed in, which keeps the builder pure. Step 8 calls
  both.
- **A retried ticket reuses its folder** (a recursive mkdir changes nothing that is there), so notes from an earlier
  attempt are still in it. Nothing is deleted: a delete is hard to undo and the notes may be wanted. The prompt says new
  notes are new files, so a second attempt does not overwrite them.
- **`enabled` and `hidden` are left to the store's defaults** (enabled, visible), as the plan says "Not hidden".
- **The far-future `runAt`** is never reached: `tiedJobSkipReason` skips any fire whose trigger is not `providerRuntime`,
  and the scheduler caps its timers (`MAX_TIMEOUT_MS`).
- **The brief is not re-checked for length here.** `confirmTicket` gives no token to an over-limit brief, and
  `briefAsBlockText` does not cut, so a stored brief always arrives whole.
- Budget: the rendered prompt with a 27-character fixture brief is 817 characters; ceiling 900.

### Checks

| Command | Result |
| --- | --- |
| `npx vitest run src/main/spare-usage src/main/context/prompt-budgets.spec.ts` | exit 0, 8 files, 322 passed, 1 skipped (the skip is not in the new files) |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:spec` | exit 0 |
| `npm run lint` | exit 0 |
| `npx oxlint --config .oxlintrc.json src/main/spare-usage src/main/context/prompt-budgets.spec.ts` | exit 0 |
| `npm run check:ts-max-loc` | exit 0 |
| `npm run generate:architecture` | no diff (files are not listed in the inventory) |

Not run: `build:main`, `build:renderer` and the full suite (the verifier runs them); nothing here is wired into the app
yet, so there is nothing to run live.

### Mutation checks

Each applied to `spare-time-job.ts`, the spec run, then restored (`cmp` clean at the end).

| # | Mutation | Result |
|---|---|---|
| 1 | brief placed in the block without `briefAsBlockText` | 2 failed: `keeps a brief that contains the closing tag, in any case, inside its block`, `keeps a ticket that tries to give orders inside the data block` |
| 2 | drop `yoloMode: true` | 1 failed: `carries the account, the provider, auto-approve and the folder` |
| 3 | drop `accountProfileId` | 2 failed: the same test and `is a one-time schedule far in the future...` |
| 4 | ignore the linked folder | 1 failed: `is the folder linked to the ticket's project, when it is still a folder` |
| 5 | `missedRunPolicy: 'notify'` | 1 failed: `is a one-time schedule far in the future, skipped if missed...` |

## Step 8: the service (4 December 2026, queue job)

### What was built

All in `src/main/spare-usage/` unless noted.

- `spare-usage-service.ts`: `SpareUsageService`, an EventEmitter. It gathers the facts for each account and asks the pure
  `decideSpareUsage`. One pass runs at a time, debounced by 1 s, plus a 5-minute unref'd timer. Stops running jobs on a
  `stop` decision; starts a ticket only after `checkBeforeStart` (Linear), a re-read of the row and a hash compare, then
  `markRunning`, then the automation runner's `fire`.
- `spare-usage-service-types.ts` (dependencies and status types), `spare-usage-memory.ts` (readAt, forcedAt, usedAt per
  account), `spare-usage-settle.ts` (`settleRunningRows`, `findRunOf`, `NO_SESSION_REASON`).
- `spare-usage-service-singleton.ts`: the real wiring, `startSpareUsageService`, `stopSpareUsageService`,
  `getSpareUsageService`, `_resetSpareUsageServiceForTesting`. Added to the Linear guard's allowed importers.
- `src/main/observation/unattended-session.ts` (shared `isUnattendedSession`) and `active-loop-chat.ts`
  (`isActiveLoopChat`); the observation ingestor and runtime now use them, so James's own use is told apart from machine
  sends by one rule.
- `late-runtime-initialization-steps.ts` (699 of 700 lines): `Spare usage service` step after `Plan queue coordinator`.
  `index.ts`: `stopSpareUsageService()` at both places the Plan Queue's shutdown is called.

### Choices

- A skipped fire ends starting for that pass, so one attempt is burned per pass. A fire that throws after a run exists
  leaves the row for settling.
- Freshness is judged on the `takenAt` of the last non-header, ok reading, never on when the event arrived.
- `askForReadings` forces a reading only when the account is inside its 36-hour window or has no reading.
- James's use is stamped from `instance:input-started` with autoContinuation false, from `instance:created` with a first
  message, and from busy sessions. Stamping at `instance:created` may land on `legacy` because the account is routed later;
  the busy-session stamp covers that.
- Settle rule: a running row with no stored run or session id means the job never started, so the ticket goes back with no
  attempt. A row with those ids and a vanished automation or run gets one stopped attempt and its session stopped.
- Startup sweep: settle the running rows, then delete every tied automation that no row names.
- The runner's admission check for a tied job uses an empty context, so the wiring calls `check('automation-run', {})`.
- `readAnswer` reads only files inside `<userData>/automation-run-output/`.

### Checks

| Command | Result |
| --- | --- |
| `npx vitest run src/main/spare-usage` | 10 files, 260 passed, 1 skipped (the existing real-database copy test) |
| `npm run test:quiet` (full suite) | 4142 files, 54606 passed, on the Windows PC |
| `npm run checks` | all seven pass (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) |
| `check:dead`, `verify:exports`, `verify:architecture` | exit 0 |

One defect found by the full run: `linear-not-agent-reachable.spec.ts` failed because the new singleton imports the Linear
folder. It is a legitimate importer (the app's own timer asks Linear if a ticket is still wanted), so it was added to the
allow-list with a reason. The same spec's check that nothing under `src/main/mcp/` imports the spare-usage folder still holds.

Not run: the service against the live app. The live-test document is created in Step 12.

### Mutation checks

Each applied to `spare-usage-service.ts`, the spec run, then restored (`cmp` clean at the end).

| # | Mutation | Result |
|---|---|---|
| 1 | start without `checkBeforeStart` | 5 failed |
| 2 | ignore the stop decision | 4 failed |
| 3 | delete the automation inside the listener | 11 failed; key: `stores the final answer ... never inside the listener` |
| 4 | ignore the `markRunning` result | 1 failed: `does not run a ticket that another writer started while it was being checked` |
| 5 | count a header reading as fresh | 1 failed: `does not treat a header reading as a fresh weekly figure...` |
| 6 | use the event's arrival time for freshness | 4 failed |
| 7 | count automatic sends as James's use | 1 failed: `does not count an automatic send...` |
| 8 | ignore a first message | 1 failed: `holds new starts after the first message of a new session of his` |

## Step 9: channels for the pages (4 December 2026, queue job)

### What was built

- `packages/contracts/src/channels/spare-time.channels.ts` (`SPARE_TIME_CHANNELS`, merged in `channels/index.ts`): `spare-time:list`,
  `:refresh`, `:show`, `:confirm`, `:unconfirm`, `:stop`, `:accounts`, and the event `:changed`.
- `packages/contracts/src/schemas/spare-time.schemas.ts`, new subpath `@contracts/schemas/spare-time` (added to `tsconfig.json`,
  `tsconfig.electron.json`, `vitest.aliases.ts`; `npm run generate:aliases` wrote `register-aliases.ts`). Payload schemas are
  strict; result schemas are strict too and the handlers parse every result with them.
- `src/main/spare-usage/spare-time-list.ts`: pure merge of Linear's listing and the table's summaries into one row per ticket
  (`waiting`, `cannot-confirm`, or the table's own state). `spare-time-changes.ts`: a small announcer the service singleton
  forwards its `changed` to (`instance.on('changed', announceSpareTimeChanged)`), because the handlers register at start-up,
  before the service exists, and the service is rebuilt on a restart.
- `src/main/ipc/handlers/spare-time-handlers.ts`, registered in `ipc-main-handler.ts` after the Plan Queue handlers, each call
  behind `ensureTrustedSender`. `src/preload/domains/spare-time.preload.ts`, spread into `preload.ts`.
- `linear-not-agent-reachable.spec.ts`: the handler file added to the allow-list of Linear importers, with its reason (it passes
  a Linear failure on in Harness's own words and tells the connection to check itself, as the Plan Queue handlers do).

### Choices

- No ticket text in any result but `show` (the brief), a row's title (plain text), and a done row's result (copied only when the
  state is `done`). The store's summary type has no brief, and the view schema is strict, so a brief cannot be added by accident.
- `show` refuses a `running` or `done` ticket in the handler. The table would let a done ticket be confirmed again and clear its
  result; stage 1 does not offer that. The row's `canRead` is false for both states.
- A held or label-problem list still returns the tickets Harness holds, so a running ticket can be stopped while Linear is held.
- Linear failures come back as the error's fixed message (never its `detail`); `not-set-up` does not ask the connection to recheck.

### Checks

| Command | Result |
| --- | --- |
| `npm run test:quiet -- src/main/spare-usage src/main/ipc/handlers/spare-time-handlers.spec.ts src/preload/domains/spare-time.preload.spec.ts src/main/plan-queue/linear/linear-not-agent-reachable.spec.ts src/main/app` | 69 files, 2242 passed (Windows PC) |
| `npm run checks` | all seven pass (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) |
| `npm run verify:ipc` (1252 channels), `verify:exports`, `check:contracts` (40 subpaths), `verify:architecture` | exit 0 each, after `generate:ipc` and `generate:architecture` |

One failure on the way: `linear-not-agent-reachable.spec.ts` "is imported by nothing outside its own folder" named the new handler;
fixed with the allow-list entry above.

Not run: the handlers in the live app (Step 12), and the full suite (the verifier runs it).

### Mutation checks

Each applied, the named spec run, then restored (`cmp` clean).

| # | Mutation | Result |
|---|---|---|
| 1 | copy `resultText` for a row that is not done (`spare-time-list.ts`) | 1 failed: `carries a result only on a done ticket, which cannot be read again` |
| 2 | drop the running/done refusal in `showSpareTime` | 1 failed: `does not show a ticket that is running or finished` |
| 3 | ignore the trusted-sender refusal | 1 failed: `registers the seven calls, each behind the trusted-sender check` |
| 4 | skip payload validation in `confirmSpareTime` | 1 failed: `refuses a payload that is not exactly the call's own fields` |

### Verification round 1 fix (4 December 2026)

Finding: `npm run verify:architecture` failed, "Architecture inventory is out of date" (inventory listed 49 preload
domains, omitting `spare-time.preload.ts`). Fix: `npm run generate:architecture`; the diff is only `domainCount` 49 to 50
and the new `spare-time.preload.ts` line. Re-run: `npm run verify:architecture` exit 0 (import boundaries, loop cwd
discipline, inventory check all pass).

## Step 10: the "Spare time" section (4 December 2026)

Built in the queue worktree. New: `core/services/ipc/spare-time-ipc.service.ts` (seven wrappers and `onChanged`),
`core/state/spare-time.store.ts` (list, loading, error; newest request wins; the `changed` push reloads; a refused take-back
or stop reloads), `plan-queue-spare-time-panel.component.{ts,html,scss}` with specs. Changed: `plan-queue-page.component.{ts,html}`
(new "Spare time" heading and the panel after "Start a run") and its spec (heading list, store stub).

Choices: the brief lives only in the component's `reading` signal; "Read and confirm" appears when `canRead`; Confirm sends the
token of the text on screen, and a refusal replaces the reading with the reason and no Confirm; a too-long ticket shows its text
and no Confirm. "Take back" is on `confirmed` rows only, "Stop" on `running` rows, with the consequence beside each. The result of a
done row sits in a scrolling plain-text block. `address` is never rendered, so no link is made from Linear data. Label problems and
"held" show the main process's note as one line above any held rows.

### Checks

| Command | Result |
| --- | --- |
| `npm run test:quiet -- spare-time.store.spec.ts plan-queue-spare-time-panel.component.spec.ts plan-queue-page.component.spec.ts` | 74 tests; 1 failure fixed (row text assertion), then the panel spec 28 passed (Windows PC) |
| `npm run checks` | all seven pass (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) |
| `npm run verify:architecture` | exit 0 |

### Mutation checks

| # | Mutation | Result |
|---|---|---|
| 1 | Confirm sends `'stale'` instead of the shown token | 1 failed: `opens the brief as plain text, and Confirm sends the token it was shown with` |
| 2 | remove "with auto-approve on" from the line beside Confirm | 1 failed: `puts the auto-approve line beside the Confirm button` |

Both restored (`cmp` clean). Not run: the section in the live app (Step 12); the full suite (the verifier runs it).

## Step 10, post-merge fix (4 December 2026)

After the base branch was merged, `scripts/visible-error-ratchet.spec.ts` failed: `spare-time.store.ts` had two raw `res.error?.message` reads (new sites above the baseline). Both now go through `presentError(res.error).rawDetail` (as `mobile-gateway-ipc.service.ts` does), with the fallback copy kept. Ratchet spec and store spec pass; `npm run checks` all seven pass; `npm run test:quiet` 4147 files, 54724 tests passed.

## Step 11: the switch and its status line (4 December 2026, queue job)

### What was built (worktree, nothing committed)

- `provider-accounts-tab.component.html`: a `.spare-usage` block after the sign-in approval one, outside its
  `@if (!account.isLegacy)`, for every provider except `opencode` (MiMo has no weekly reset). Switch "Use what's left
  before the weekly reset", hint "Never uses paid extra credits.", and, only while `account.useSpareUsage === true`,
  one `.spare-usage-line`. `.ts`: `setSpareUsage` (the `setEnabled` pattern: a refused change puts the box back; then
  reads the statuses again), `spareUsageLine`, `ensureAccountsLoaded()` in `ngOnInit`. The component grew 560 to 584
  lines, so no child component.
- `spare-usage-status-line.ts` (new, pure): status to words, `Date.now()` passed in. Times read "Thursday 14:00".
- `SpareTimeIpcService.accounts()` and `SpareTimeStore` (`accounts`, `accountsError`, `ensureAccountsLoaded`,
  `loadAccounts`); the one `spare-time:changed` push now reloads whichever of the list and the statuses is on screen.
- Matching: a status belongs to an account by provider plus profile id (`legacy` for the original sign-in).

### Choices

- Order of the line: not allowed, paid credits, running jobs, no or old reading, no ticket store, in use; then (may
  start) a Linear problem, held, no confirmed tickets, "Can start from about ..." (or "Can start now"); then the
  reasons that block it. Lines beyond the plan's list, so no account shows a blank: "Can start now", "Too close to the
  reset to start anything", "This week's usage is all used", "Waiting for the 5-hour limit to ease", "Not running:
  Harness could not open its list of tickets", the Linear problem in Harness's own words, "Already working on as many
  tickets as it may" (cannot happen with nothing running), and "Harness could not read this account's status just now."
- "Paused with everything else" is the status's `held` (the queue-wide start gate); "Finished N tickets" shows only
  when the week is full or too near the reset.
- No status for an account that is on shows nothing until one arrives.

### Checks

| Command | Result |
| --- | --- |
| `npm run test:quiet -- src/renderer/app/features/settings src/renderer/app/core/state/spare-time.store.spec.ts` | 57 files, 736 passed (Windows PC) |
| `npm run test:quiet -- ...provider-accounts-tab.component.spec.ts src/renderer/app/core/state src/renderer/app/features/plan-queue` | 110 files, 1489 passed |
| `npm run checks` | all seven pass (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) |
| `npm run verify:architecture` | exit 0; no generated file changed |

One existing test (`locks the Enabled toggle ...`) counted every checkbox; its filter now also skips `.spare-usage`.

### Mutation checks

Each applied, the spec run, then restored (`cmp` clean).

| # | Mutation | Result |
|---|---|---|
| 1 | switch hidden for the original sign-in (`&& !account.isLegacy`) | 24 of 82 failed, including `saves for the original sign-in` and `puts the switch ... on every Claude and ChatGPT account, the original sign-in included` |
| 2 | running-jobs line skipped in `spare-usage-status-line.ts` | 2 failed: the one-ticket and two-tickets lines |

Not run: the page in the live app (Step 12).


### Step 11 verifier round 1 (4 December 2026)

Finding: `SpareTimeStore.loadAccounts` set `accountsReading` then awaited `ipc.accounts()` with no catch or finally, so a
rejected request left it true and `ensureAccountsLoaded` never retried, with no error shown. Fix: wrapped in
try/catch/finally (the catch publishes `presentError(error).rawDetail`; the finally clears `accountsReading` for the
newest request only, as `load` does). New spec `says why and allows a retry when the request itself is rejected`.

Checks: `spare-time.store.spec.ts` plus `src/renderer/app/features`: 472 files, 5783 tests passed. `npm run checks`: all
seven passed.

## Step 12: architecture note, live-test file, closing (4 December 2026, queue job)

What was done (worktree, nothing committed):

- `docs/architecture.md`: one line for `spare-usage/` in the main-process tree, and a "Spare weekly usage" section of
  four bullets (decision, service, tickets, surfaces) placed before "Session-Linked Sidechats". Facts checked against
  the code: `useSpareUsage` on `ProviderAccountProfile` (`provider-account.types.ts:104`), migration
  `060_spare_time_tickets` (`spare-time-ticket-migration.ts:12`), the 36-hour window and other numbers in
  `spare-usage-constants.ts`, IPC-only confirm in `spare-time-handlers.ts`.
- `2026-12-03-spare-weekly-usage_plan_livetest.md` (root checkout): header block with the remediation pointer and the
  campaign-runbook line, prerequisites, and the ten deferred checks from the plan's "Deferred live checks", each with
  steps, expected result and why deferred. Titles are the ones given to `plan_queue_report_ready`.
- Status blocks of the plan and the spec rewritten in place; Step 12's first "Done when" item ticked.

Not done by this job, on purpose: the fresh-eyes gate, the `_completed` renames and `npm run check:docs-retire`. A
queue step job must never rename its document, and the gate is the verifier's. They remain for the verifier and the
closing session.

Checks: `npm run verify:architecture` passed (import boundaries, loop cwd discipline, inventory current). Only
documents changed in this step, so no other gate was re-run.

### Step 12, fixes from the fresh-eyes gate (4 December 2026, FAIL round, queue job)

Two notes the plan asked for, recorded here:

- **Step 3: the Plan Queue ticket-session guard reads session metadata that revival drops.** `assertLinearSessionKeepsProvider`
  (`linear-session-provider-guard.ts`) decides from session metadata. Crash recovery and revival build a new session from
  two configs in `continuity-revival.ts` that do not pass `allowedAccountProfileIds`, `accountRouteOrigin` or
  `failoverProviders`, so a revived Plan Queue ticket session can lose the very fields the guard reads. Spare time
  sessions are protected separately (revival refuses a session whose saved state has `accountTied`). Fixing the Plan
  Queue's own guard is the Plan Queue's work, not this plan's; it is noted here so it can be ticketed.
- **Step 8: use of an account outside Harness cannot be seen.** The service only knows James's use from sessions Harness
  runs (`instance:input-started`, first messages, busy sessions) and from the 30 quiet minutes after Harness opens. A chat
  in the vendor's own app or website, or the CLI run in a terminal, on the same account is invisible, so a spare job can
  start while he is using it elsewhere. It is accepted for stage 1 and is why a job stops at the 5-hour line.

The four fixes:

1. **First-message hold on the wrong account.** `instance:created` fires before the pool picks the account, so stamping
   there landed on `legacy` (or the account chosen by hand). Now `onCreated` only remembers a session created with a first
   message (`awaitingAccount`); `noteFirstMessageUse` records the use when the session leaves `initializing` (a new
   `onStateChanged` dependency, wired to `instance:state-changed` in `spare-usage-service-singleton.ts`), under the
   account the session then carries, and not for a session that went to `error`, `failed`, `terminated`, `cancelled` or
   `superseded`. Each pass also settles any session whose change was missed. Unattended sessions are still skipped by
   `noteUseBy`. Confirmed in the lifecycle code: the account is stamped in `createRuntimeAdapter`
   (`instance-lifecycle.ts:883`) before the adapter exists, and a warm adapter is refused for a pooled provider
   (`instance-spawn-preflight-chain.ts`), so by the first status change after `initializing` the account is known.
   - Tests (`spare-usage-service.spec.ts`): "holds new starts after the first message of a new session of his"; "holds the
     account the pool picked after the session was created, not the one it was created with" (account unknown at
     creation, `acct-2` later; no job on `acct-2` for 29 minutes, one at 31); "records the first message when a pass finds
     the session already started, and none for one that failed to start"; "does not count a new session that was created
     with no first message"; the unattended-session test now also changes state; the listener counts include the new one.
   - Mutation check: `onCreated` stamped at `instance:created` again (`noteUseBy` there). The test "holds the account the
     pool picked after the session was created, not the one it was created with" failed at `spare-usage-service.spec.ts:457`
     (a job was created on `acct-2`). Put back; passes.
2. **A finished ticket could be confirmed again.** `SpareTimeTicketStore.confirm` now leaves a `done` row alone (WHERE state
   NOT IN ('running', 'done')), and `confirmTicket` says "This ticket is finished. Its result stays." for it. A `stopped`,
   `changed` or `removed` row is still re-confirmed.
   - Tests: `spare-time-ticket-store.spec.ts` "refuses to re-confirm a done ticket and keeps its result";
     `spare-time-confirm.spec.ts` "refuses a token shown before the run once the ticket is done, and keeps the result"
     (show, run to done, confirm with the earlier token).
   - Mutation check: WHERE clause back to `state <> 'running'`. Both failed: `spare-time-ticket-store.spec.ts:86` (expected
     true to be false) and `spare-time-confirm.spec.ts:316` (confirmed instead of refused). Put back; pass.
3. **History notes:** the two notes above.
4. **Bookkeeping:** checklist ticked for Steps 1 to 11 (Step 12 stays open until the gate passes and the documents are
   renamed); live check 11 (first-message hold) added to the live-test file; the plan's wording about `instance:created`
   rewritten.

Checks run (all exit 0): `npm run test:quiet -- src/main/spare-usage` (11 files, 274 tests); `npm run typecheck`; `npm run typecheck:spec`; `npm run lint`; `npm run check:ts-max-loc`; `npm run build:main`. `npm run check:docs-retire` reports due (48 closed docs past the cutoff): James to approve the next archive batch.

### Step 12, fixes 5 to 7 from the second fresh-eyes gate (4 December 2026, queue job, resumed)

**5. A tied job's conversation reopened from History without its fence.** `SessionRevivalService.revive` is the one place
every automatic caller goes through (global-pause resume, thread wake-up, so the provider-limit durable resume that falls
through to it, and source update); James's hand reopen is the only caller with `reason: 'history-restore'`. The phone and
the History/resume IPC handlers call the restore coordinator directly and stay ordinary.

- The mark: `ConversationHistoryEntry.accountTied` (`history.types.ts`), set in `HistoryManager.archiveInstance` from
  `instance.accountTied` and, for a crash-recovered session, in `buildArchiveInstanceFromRecovery` from the saved state.
  Deliberately not carried from previous entries: a re-archive of the same thread replaces its entry, so a job reopened by
  hand and archived again is ordinary afterwards.
- The refusal: `revive` returns `failed / resume_failed` with `ACCOUNT_TIED_REVIVAL_REFUSAL` (new
  `session/account-tied-revival-refusal.ts`, also used by `refuseAccountTiedRevival`, so the sentence is the same) for any
  reason other than `history-restore` when the open copy (or, with none, the history entry) is tied. An open tied copy in
  `error` or `cancelled` is not restarted in place either.
- "Resume everything", run path: in `global-pause-runtime.ts` `resumeEngine` (case `automation-run`), a run whose action is
  tied is ended with `getAutomationRunner().stopRun(run.id, ACCOUNT_TIED_REVIVAL_REFUSAL)` before any revive or brief. It
  fails without retry; the spare settle then records one attempt and the ticket goes back on the list. The session entry's
  own resume is refused by `revive` and the existing error ("could not be reopened, reopen it from History by hand") shows.
- Provider-limit resume: no resume is created for a tied session. The handler's `park` and its failover note read
  `getProviderModel(id).accountTied` (new field, filled in `instance-manager.ts`), so `autoResume` is false for it and a
  limit ends the job (`maybePark` returns `skipped`; a forced hold is hold-only, no timer resume and no durable automation).
  Carried on the existing dependency rather than a new one because `instance-manager.ts` and the handler sit at their
  size ceilings (`check:ts-max-loc`); the handler grew by one line.
- Tests: `session-revival-service.spec.ts` (each automatic reason refused with nothing restored or restarted; open tied
  copy not restarted; hand reopen allowed; ordinary session still revived); new `global-pause-runtime.tied-run.spec.ts`
  (tied run stopped with the reason, no revive, no brief; ordinary run still reopened and re-briefed);
  `instance-provider-limit-handler.spec.ts` ("never schedules a resume for a job tied to one account", an ordinary session
  beside it still parks); `history-manager.spec.ts` (entry marked, a hand-reopened re-archive unmarked, ordinary entry
  unmarked); `archive-recoverable-sessions.spec.ts` (crash-recovered tied session marked).
- Mutation checks, each put back afterwards (all fail a named test):
  - `revive` refusal replaced by `if (false)`: 4 tests in `session-revival-service.spec.ts` fail (the three automatic
    reasons and "not restarted in place").
  - global-pause tied check replaced by `if (false)`: "ends a tied run as failed with the plain reason, and reopens no
    session" fails.
  - provider-limit `accountTied` test removed from `autoResume`: "never schedules a resume for a job tied to one account"
    fails (`expected 'parked' to be 'skipped'`).
  - `accountTied` removed from `archiveInstance`: "marks the entry of a job Harness runs on one account..." fails.

**6. The test half that could not fail.** "records the first message when a pass finds the session already started, and
none for one that failed to start" now has an `acct-b` profile with its own reading and asserts that account's reason is not
`in-use` while the started session's account is. Mutation: `noteFirstMessageUse` records any session, not only one that ran
(`NEVER_RAN_STATUSES` test removed): the test fails at `spare-usage-service.spec.ts:484` (`expected 'in-use' not to be
'in-use'`). Put back; passes.

**7. Small gap recorded.** Between a new session's creation and its leaving `initializing`, a pass can still start a job on
the account the pool is about to give James: the use is recorded only once the session has left `initializing`
(`noteFirstMessageUse` returns while it is still starting). Accepted for stage 1; the next pass after it started holds the
account. Also written in the first-message check (11) of the live-test file.

Checks run (all exit 0): `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main,
build:renderer); `npm run verify:architecture` after `npm run generate:architecture` (the inventory's line count for
`spare-usage-service.spec.ts` was stale); `npm run test:quiet` on `src/main/session`, `global-pause`, `history`,
`spare-usage`, `automations`, `instance/instance-provider-limit*`, `instance/__tests__` and
`instance/lifecycle/continuity-revival.spec.ts` (230 files, 3477 tests). The full suite and the fresh-eyes gate are the
verifier's.


## Verification round 1 fix (4 Dec 2026)

Verifier found the architecture inventory stale (spec line count). Ran `npm run generate:architecture`; `npm run verify:architecture` now exits 0. Only line counts and sort order changed in `docs/generated/architecture-inventory.json`.

## Resume round (4 Dec 2026, worker session ended)

No code change needed: the worktree was clean at `216dc47c0` (main merged in). Re-ran after the merge, all exit 0:
`npm run checks` (7 checks, on the Windows PC), `npm run verify:architecture`, and `npm run test:quiet` on
`src/main/spare-usage`, `session-revival-service.spec.ts`, `src/main/global-pause`, `src/main/history` (46 files, 704
tests). The one open box, "fresh-eyes check passed and both documents renamed", is for a closing session after a new
fresh-agent gate: a queue job may not rename.

## Fresh-eyes gates (4 Dec 2026, run by the parent session with fresh agents)

- Gate 1: FAIL. First-message hold stamped the wrong account; a `done` ticket could be re-confirmed. Became fixes 1-4.
- Gate 2: FAIL. Fixes 1 and 2 verified (mutations reproduced). A tied session could be revived unfenced through
  "Resume everything" after a restart and through the provider-limit resume. Became fixes 5-7.
- Queue checker, round 2: FAIL only because the worker report listed no deferred checks (they are in the live-test
  file); item parked `no-progress` with no code left to change.
- Gate 3 (branch head 216dc47c0): **PASS.** Traced every revive/restore caller; mutation-checked each fix 5 guard
  (one more than the worker recorded: the crash-recovery archive mark). `npm run checks` 7/7, verify:architecture,
  verify:ipc, verify:exports, check:contracts exit 0; full `npm run test:quiet` 4149 files, 54,786 tests passed.
  Non-blocking notes kept for follow-up:
  1. Medium: `instance-manager.ts:541` is the only line telling the provider-limit handler a session is tied, and no
     test covers that wiring (removing it fails nothing; the `revive` refusal still holds the fence). Follow-up: one
     test through `InstanceManager`'s configured handler asserting `getProviderModel(id).accountTied === true`.
  2. Low: "Pause for restart" then Resume without a restart still ends a live, fenced spare job (counted as one
     attempt, with a "not rebuilt" reason). Matches fix 5's wording.
  3. Low: a tied run paused before it had a session, resumed after a restart of under five minutes, starts a fresh
     (fenced) session without the start rules being judged again.

## Follow-up to gate 3's notes (4 Dec 2026, parent session, after Step 12 landed as 9f8a64bce)

James asked to fix everything and finish. All three non-blocking notes were fixed:

1. **Untested wiring.** New `src/main/instance/__tests__/instance-manager.provider-limit-account-tied.spec.ts` spies
   on the real handler's `configure` while constructing `InstanceManager` and asserts `getProviderModel` gives
   `accountTied: true` for a tied session, `false` for an ordinary one, `null` for an unknown id.
2. **Pause then Resume without a restart.** `global-pause-runtime.ts` (`resumeEngine`, `automation-run`): a tied run
   now calls `revive` with `reviveIfArchived: false` and carries on only when the result is `live` (its own open,
   fenced session); anything else stops it with `ACCOUNT_TIED_REVIVAL_REFUSAL`. Nothing is restored from History.
3. **Tied run with no session at resume.** Stopped with the new `TIED_JOB_NOT_STARTED_REASON`
   (`automation-account-tied.ts`) instead of being started; `spare-usage-settle.ts` puts that ticket back with no
   attempt, like `NO_SESSION_REASON`, so the start rules are judged again.

Mutation checks (each put back; local `npx vitest run`):

| # | Mutation | Failing test |
|---|---|---|
| M1 | drop `accountTied` from `getProviderModel` in `instance-manager.ts` | `passes accountTied for a spare job's session and not for an ordinary one` |
| M2 | `reviveIfArchived: true` for tied | `ends a tied run whose session is gone ...`, `lets a tied run carry on in its own session ...` |
| M3 | drop the not-live stop | `ends a tied run whose session is gone as failed with the plain reason, and rebuilds nothing from History` |
| M4 | drop the not-started stop | `stops a tied run that never got a session instead of starting it, so its start rules are judged again` |
| M5 | drop the new reason from the settle put-back | `puts the ticket back with no attempt when Resume everything stopped its job before it got a session` |

Checks: `npm run checks` 7/7 after one spec type fix (Windows PC); `npm run test:quiet` 54,803 passed, 2 failed with
5-second timeouts in `scripts/__tests__/claude-cost-audit-report.subagents.spec.ts` and
`src/main/session/session-continuity.spec.ts`, both passing alone (50 and 64 tests), unrelated to this change.

Gate 4 (fresh agent, on the follow-up): FAIL, one finding. A `live` answer from `revive` could be another open copy
of the same conversation (for example one James reopened from History by hand), and the tied run would then be
attached to it. Fixed: the run carries on only when `restored.instanceId === run.instanceId` and that session still has
`accountTied === true`; otherwise it is stopped. New parametrised test "stops a tied run instead of carrying it on in
…" (another open copy; its own session without the mark). Mutations: M7 drop the id compare, fails "…another open copy
of the conversation"; M8 drop the mark check, fails "…its own session after it lost the mark". Typecheck, spec
typecheck and lint pass.

Gate 5 (fresh agent, on the follow-up with the gate-4 fix): **PASS.** Mutations reproduced; `npm run checks` passes.
Notes: the `restored.status !== 'live'` check is redundant with the id check (kept, harmless); "Resumed N pieces of
work" can count a tied run that Resume everything stopped (pre-existing, recorded as a follow-up in the plan). The
reviewer saw two `automation-runner.spec.ts` failures on this Mac only; the same spec passes on the test machine
(44 tests).
