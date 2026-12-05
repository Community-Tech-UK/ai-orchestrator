# History: Linear discovery, the Start preview and the brief (steps 7.3 and 7.4)

Round evidence. Active file: keep uncommitted.

## Step 1: reading tickets through the connector (16 November 2026)

**Source of the tool and field names:** this session's own Linear tools (`list_issues`, `get_issue`, `list_comments`):
their input schemas (tool descriptions), plus read-only calls to the private JAM team to see the answer shapes (one
ticket read, field names kept, no ticket text recorded here). The programme's "Linear facts" gave only the outline.
Calls made: `list_issues` (team JAM, one result; then project id plus status id filter), `get_issue` (JAM-4),
`list_comments` (JAM-1, 2, 3, 4, 5), `list_issue_statuses` (JAM). Nothing was written to Linear.

**What the connector does, as read**

- **The list does not return relations, attachments or sub-issues.** Its `fields` enum has no `relations` or
  `attachments`. Step 3 therefore still needs the per-ticket read (`get_issue`) for relations.
- **The single read** returns `relations: {blocks, blockedBy, relatedTo, duplicateOf}`. Each of the first three is a
  list of `{id, title}` (`id` is the short address); `duplicateOf` was `null` on the ticket read (a ticket or a list is
  accepted by the schema, unverified). It returns them when `relations` is named in `fields`; `includeRelations` is not
  needed. `attachments` is an array (empty on the ticket read; element shape not seen, so a title object or a bare name
  is accepted). There is **no sub-issues field** on `get_issue`; sub-tickets would come from `list_issues` with
  `parentId`. This step does not read them.
- **The connector's `id` is the short address** (`JAM-4`); the long id is the `uuid` field. Harness maps `uuid` to `id`
  and the short address to `identifier`. The list's page cursor is a ticket uuid; the last page has no `cursor`.
- **No status id comes back with a ticket,** only `status` (name) and `statusType` (kind). The list filter `state`
  accepts a status id, so Step 3 selects "Todo" by sending the saved status id (checked live: project id plus status id
  returned only tickets in that status). A ticket's own status is not compared by id after it comes back.
- **Labels come back as names** (`["Feature"]`), with no label ids. Step 3's "Harness" label test has to compare the
  name; the workspace has one label by that name.
- **Priority is `{value, name}`;** team, project and status are names, with `teamId` and `projectId` available as
  separate fields. `assignee` is a name string or null (`createdBy` is a name string too). I found no assigned ticket,
  so the non-null `assignee` shape is unverified; the schema accepts a name or an object with a name.
- **The list cuts a requested description short** ("... (truncated, use `get_issue` for full description)"). The list
  function therefore never asks for a description, and the full text comes only from `get_issue`.
- **A comment** carries `id, body, attachments, createdAt, updatedAt, parentId, resolvedAt, quotedText, author
  {id, name}, onBehalfOf`. `onBehalfOf` was `null` on the one comment read; the tool's description says it names the
  user an agent acted for, so Harness treats a missing author or a set `onBehalfOf` as "not a plain person". The shape
  when set is unverified (an object with a name, or a bare name, is accepted).

**Built (in the queue worktree, `src/main/plan-queue/linear/`)**

- `linear-call.ts`: `list_issues`, `get_issue`, `list_comments` added to `LINEAR_TOOLS`. All reads.
- `linear-ticket-schemas.ts` (new): result schemas in the style of `linear-result-schemas.ts` (not strict, names and
  titles capped). Descriptions and comments are not capped in the schema, so that an over-long one is an error that
  names the ticket; the caps are exported (`LINEAR_DESCRIPTION_MAX_CHARS` 100,000, `LINEAR_COMMENT_MAX_CHARS` 50,000).
  The ticket's short address must match `^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,9}$`, so it is safe to name in an error.
- `linear-tickets.ts` (new): `listLinearTickets({projectId, statusId}, counter, deps?)`, `readLinearTicket(identifier,
  counter, deps?)`, `listLinearTicketComments(identifier, counter, deps?)`. Each returns `{ value, calls }`. A
  `LinearCallCounter(limit)` is passed in and counted before every connector call; a call that would pass the limit is
  not made and throws `LinearCallLimitError` (`code: 'call-limit'`). It is its own class, not a new `LinearFailureCode`,
  because `linear-connection-service.ts:82-97` switches over that union exhaustively and the limit is Harness's budget,
  not a Linear failure. Step 5 sets the limit and handles that error.
- Deviation from the plan text: the ticket has no status id (see above), and no sub-issues (see above).

**Tests (`linear-tickets.spec.ts`, 19 tests, fake connector)**

Three pages joined in order with project and status sent as arguments; the ticket shape; a bad priority and a bad
address refused; a repeated cursor fails whole; exactly two calls for a two-page list; each relation kind, attachments,
a null description; description over the cap is an error naming the ticket, exactly the cap is accepted; a comment over
the cap is an error naming the ticket; comments with and without an author and with `onBehalfOf`; the counter (stop
before the over-limit call, exactly the limit, shared across functions, zero, bad limit); rate limit carries the wait
(7000 ms); no ticket text in any log line, error message or `detail`.

**Mutation checks (each run with `npm run test:quiet -- src/main/plan-queue/linear/linear-tickets.spec.ts`, then the
file restored and compared)**

| Mutation | Result |
|---|---|
| cut the description to the cap instead of failing | 1 failed: `reading one ticket fails, naming the ticket, when the description is over the cap, and never returns a shorter text` |
| drop the call limit (no throw in `beforeCall`) | 2 failed: `the call counter and its limit stops before the call that would pass the limit, makes no further call, and returns nothing` and `... is shared by the functions that use one counter, and a limit of zero allows no call` |
| stop after the first page (list returns no next cursor) | 5 failed, among them `listing the tickets ... joins three pages in order ...`, `... reports exactly two calls for a two-page list` and `... fails as a whole when a page repeats its cursor ...` |

**Checks run**

- `npm run test:quiet -- src/main/plan-queue/linear`: 12 files, 200 tests passed (exit 0).
- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all
  passed (exit 0).
- `npm run verify:architecture`: passed. No IPC channel or alias added, so no generated file changed.
- The guard test `linear-not-agent-reachable.spec.ts` passes: nothing outside the Linear folder imports the new files.

**Not run:** the full test suite (the verifier does that). Nothing in this step needs a rebuilt app or a person.

## Round: post-merge test failure (16 Nov 2026)

`npm run test:quiet` after merging main: 13 of 50132 failed. This branch changes only `src/main/plan-queue/linear/*`.
- 4 in `src/main/instance/instance-turn-summary.integration.spec.ts` ("expected 'unavailable' to be 'ready'"): the spec ran real git against the app's 300 ms send limit, which runs out on a busy machine. Fixed in the spec only: it now builds `TurnFileBaselineService` with unhurried limits (the same convention as `src/main/vcs/turn-file-baseline.spec.ts`) and points `getInstance` at it. Passes alone with `src/main/vcs` (6 files, 122 tests).
- 9 were 5 s / 15 s / 30 s timeouts in unrelated files under full-suite load. Re-run alone, the rtk-trial-report, remote-interaction and continuity-recovery-metadata files pass. The group-landing, pause-control, local-review-tool-runner and queue-job-collect files were not re-run alone by this worker; no change here touches them.
- `typecheck:spec` and `lint` pass.

## Round: verifier round 2, unbounded arrays (17 Nov 2026)

Finding: `issues`, `comments` and the relation lists had no maximum size. Fixed in `linear-ticket-schemas.ts`: a page of tickets or comments holds at most `LINEAR_PAGE_MAX_ITEMS` (250, Linear's largest page), and each kind of relation, including the list form of `duplicateOf`, at most `LINEAR_RELATIONS_MAX_ITEMS` (200). Labels (200) and attachments (500) were already capped. Three new tests in `linear-tickets.spec.ts` (full page accepted, one over refused, for tickets, comments and all four relation kinds).

- Mutation: removing the three caps makes those three tests fail by name; caps restored.
- `npm run test:quiet -- src/main/plan-queue/linear`: 12 files, 203 tests passed (exit 0). `typecheck`, `typecheck:spec`, oxlint and eslint on the two changed files: exit 0.

## Step 2: the `tickets` run kind, the run's Linear query, the ticket table and the text hash (17 November 2026)

**Built (queue worktree)**

- Kinds: `PlanQueueKindSchema` gains `tickets`, `PlanQueueSourceKindSchema` gains `linear`; `DEFAULT_PLAN_QUEUE_CONFIG.tickets` has the `plans` numbers and gates (a test checks it equals `plans`).
- Run query: `packages/contracts/src/schemas/plan-queue-linear-run.schemas.ts` (strict; projects id + team id, `previewLoadedAt`, up to 200 tickets of Linear id, identifier, 64-hex preview hash; no title, no text), re-exported from `plan-queue.schemas.ts`; `PlanQueueRunConfigSchema.linear` optional.
- Refusal: `createPlanQueueRun` throws `LINEAR_RUN_PAGE_ONLY_MESSAGE` ("Linear runs start only on the Plan Queue page, where James ticks the tickets.") for kind `tickets` or any `config.linear`, as its first statement, before the repository is even looked up. The tool and the page's Start both end there, so one check covers both. Nothing under `src/main/mcp/` names Linear (guard test still passes; the tool's JSON enum stays `plans`, `livetests`).
- Table: migration **059** `059_plan_queue_linear_tickets` (`PLAN_QUEUE_LINEAR_TICKET_MIGRATION`, defined in `plan-queue-migrations.ts` next to 058). Columns as planned, plus `left_out_hash`; `approved_text_json` is nullable (cleared). `loop-schema.ts` is at exactly 700 lines (the ceiling), so the definition sits in `plan-queue-migrations.ts` and imports through the line that already existed. **Number choice:** 48 is held for item columns, a different shape, so under the rule at `plan-queue-migrations.ts:44-53` this took the next free number after 58, and 48's held purpose was amended to say the ticket, approved text, held change and claim are now in table 059. `loop-migration-numbers.spec.ts` passes.
- Store: `plan-queue-linear-ticket-store.ts` (`PlanQueueLinearTicketStore`, synchronous): `get`, `insert`, `recordClaim` (first call only), `replaceApprovedText`, `openAsk` (refused while one is open), `closeAsk(itemId, leftOutHash|null)`, `clearText` (also drops held text), `findUnfinishedItem`, `findLatestLandedItem`. "Unfinished" means not landed, parked or skipped (the same set as `isTerminalItemState`); Step 11 owns any wider rule. JSON columns are checked with zod on the way in and out. Outside `linear/` on purpose (the guard test forbids importing that folder).
- Hash: `plan-queue-linear-ticket-hash.ts`, `hashTicketText`: SHA-256 over a JSON layout of title, description and `[id, authorId, body]` per comment in created order (then id), line endings made `\n`. A comment flagged `fromBot` is left out. Step 1 found no field that says "bot", only a missing author or a set `onBehalfOf`; the caller (Step 3) computes `fromBot` from those, so a comment with a missing author is left out of the hash. The input type is its own, because importing the `linear/` types would trip the guard.

**Every place that lists the run kinds, and what I did**

| Place | What I did |
|---|---|
| `plan-queue.schemas.ts:25,27` kind and source enums | added `tickets`, `linear` |
| `DEFAULT_PLAN_QUEUE_CONFIG` | added `tickets` (type forced it) |
| `plan-queue-item-display.ts:60` `KIND_LABELS` | "Linear tickets" (type forced it); test added |
| `packages/contracts/.../mobile-gateway.types.ts:593` `MobilePlanQueueRunDto.kind` | widened to include `tickets` (type forced it). The phone prints `run.kind` raw (`apps/mobile/src/app/features/plan-queue/plan-queue.component.ts:24`); a proper label is 7.10's |
| `plan-queue-work-sources.ts` `workSourceFor`, `workSourceForRun` | `linear` and a `tickets` run throw "not built yet" until Step 3, so the markdown source is never used by mistake |
| `plan-queue-store.ts:579-584` (reads a run's kind, merges the default config) | no change; it now has a default for `tickets` |
| `plan-queue-start-form.component.ts:24` `KINDS` | left alone (Step 12) |
| `src/main/mcp/plan-queue-tools.ts:135` tool enum; `PlanQueueStartArgsSchema`, `PlanQueueStartPayloadSchema` (use `PlanQueueKindSchema`) | enum left alone so agents are not told; the two schemas now accept `tickets` on purpose so the refusal comes from the one function (tests prove both routes) |
| `plan-queue-prompts.ts:88,164,340`, `plan-queue-verdict-prompts.ts:31,36`, `plan-queue-messages.ts:152`, `plan-queue-worker-sessions.ts:36,72`, `plan-queue-verification.ts:158,203`, `plan-queue-item-landing.ts:209`, `plan-queue-deferred-checks.ts:27`, `plan-queue-markdown-source.ts:54,56,99` | no change: they test for `plans` or `livetests`, so a tickets run falls to neither or to the plan path. No tickets run can exist outside tests until Step 11; Steps 6 and 7 own prompts, brief and landing |
| `plan-queue-discovery.ts:141,179` (non-`plans` means livetests) | no change, **found:** the page's preview payload accepts `tickets` now, so a preview of kind `tickets` would count livetest files. Step 12's Linear preview replaces it |
| `plan-queue-remote-placement.ts:68` (non-`plans` stays here) | no change; matches decision 8 |
| `renderer/.../plan-queue.store.ts:109,131` (`livetests` only) | no change |

**Existing tests changed because behaviour legitimately changed:** `plan-queue-section-migration.spec.ts` (schema version 58 to 59); `plan-queue-store.spec.ts` (table list gains `plan_queue_linear_tickets`; last receipt name is now 059); `plan-queue.schemas.spec.ts` (the source kinds are `markdown` and `linear`, not markdown only).

**Tests added:** `plan-queue-linear-ticket-hash.spec.ts` (12), `plan-queue-linear-ticket-store.spec.ts` (19, including the migration on a pre-059 profile with rows, "not run twice", the index, and the crash window: the receipt cannot be written, the whole transaction rolls back, no table and no receipt remain), `plan-queue-linear-run-refusal.spec.ts` (9: kind refused, config entry refused, page Start payload, tool operation, tool call through its argument check, nothing read, nothing created, tool lists no Linear word, markdown source not used), plus schema and label tests. The "two at once" test checks `findUnfinishedItem` sees a row written a moment earlier.

**Migration on a copy of the real database:** `sqlite3 -readonly` backup of `loop-mode.db` into `_scratch/` (source untouched), loaded into an in-memory copy with `openSqliteWasmFileCopy`, `runLoopMigrations` run on it, then removed. Version 58 to 59; counts before and after identical (384 runs, 2,814 items, 130,540 events, 997 verdicts, 421 pins, 2,332 spend rows, 19 capability repairs, 141 loop runs); the full row contents of runs, items, events and verdicts byte-identical; ticket table empty; `integrity_check` ok; `foreign_key_check` clean; `PlanQueueStore.listRunSnapshots` still reads. (The native sqlite module here is built for Electron, so the wasm driver was used, as the specs do.)

**Mutation checks** (each: apply, run the named spec, restore, compare with `cmp`)

| Mutation | Result |
|---|---|
| remove the `tickets` refusal from `createPlanQueueRun` | 4 failed in `plan-queue-linear-run-refusal.spec.ts`, among them `createPlanQueueRun refuses kind tickets before discovery runs`, `the plan_queue_start operation refuses kind tickets with the sentence and creates no run` and `the tool call itself, through its argument check, is refused the same way` |
| remove the `linear` config refusal | 2 failed: `createPlanQueueRun refuses a linear entry in the config of a plans run before discovery runs` and `the page's ordinary Start ... creates no run` |
| leave comment bodies out of the hash | 1 failed: `the ticket text hash differs when a comment is edited` |
| leave the comment id out of the hash | 1 failed: `the ticket text hash differs when a comment is replaced by another with the same words` |

**Checks run:** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) all passed, exit 0 (an earlier run failed `check:ts-max-loc` at 701 lines in `loop-schema.ts`; fixed as described above and re-run). `npm run verify:architecture` passed (no IPC channel or alias added, so no generated file changed). `npm run test:quiet` on 234 files across `plan-queue`, `orchestration` loop schema, contracts, shared utils, mobile gateway and mcp: 2,886 tests passed, exit 0.

**Not run:** the full suite (the verifier does that). Nothing in this step needs a rebuilt app or a person; the Start screen and the page are untouched.

## Step 3: discovery in code, the ticket reader and the Linear work source (17 November 2026)

**Built (queue worktree)**

- `linear/linear-discovery.ts`: `discoverTickets(input)`, pure. Input fields: id, identifier, title, priority, status kind, assignee name, label names, team id, project id, blocker identifiers; the teams (key, ownership, ready, reasons); the "Harness" label state (`one`/`none`/`several`); Linear ids an unfinished run holds; Linear id to landed-at; blockers outside the list (id, status kind). No description or comment field exists in the types (a test checks the row's exact keys). Order uses `priorityRank` (new export in `plan-queue-sort-key.ts`, also used by `buildSortKey`), then the identifier's number. Reason precedence (my choice; the plan lists the reasons unordered): team not ready, client team, already in a run, waiting. Notes in fixed order: Assigned to, Starts after, Harness landed.
- `linear/linear-ticket-reader.ts`: `readDiscoveryForFolder(folder, counter, deps)`. Order of work: connection reason, folder link (`none` and `broken` are failures), team readiness per linked team, `list_issue_labels` (name filter, then exact-name count), each linked project's list in the team's saved hand-back status id, `get_issue` per listed ticket for blockers (description dropped at once), `get_issue` once per distinct blocker outside the list. `LinearDiscoveryFailure` codes: `not-linked`, `broken-link`, `connection-paused`, `rate-limited`, `call-limit`, plus the call error codes. Default budget `LINEAR_DISCOVERY_CALL_LIMIT` = 200 (Step 5's number).
- `plan-queue-linear-source.ts` (`createLinearWorkSource(deps)` and the real `linearWorkSource`): every `QueueWorkSource` method; names from the ticket table through a new `PlanQueueLinearTicketStore.findNames(linearId)`; `findLatestLandedItem` now returns `landedAt`. Thin wiring: `linear/linear-ticket-reader-singleton.ts`, `plan-queue-linear-ticket-store-singleton.ts`.
- `plan-queue-work-sources.ts`: `linear` item and `tickets` run use the source; `allWorkSources()` is `[markdown, linear]`.
- `linear-tickets.ts`: `listLinearTickets` also accepts `statusKind: 'unstarted'` (exactly one of id or kind).
- Guard test: `plan-queue-linear-source.ts` added to `ALLOWED_IMPORTERS` with a comment. Nothing under `src/main/mcp/` names Linear; the second guard test passes.

**Choices and deviations**

- A team with no saved rules has no hand-back status id, so its project is listed by Linear's kind `unstarted` (the tool documents `state` as "type, name, or ID"; the kind form is not yet checked live) and its tickets show "COM is not ready: This team has no saved rules...".
- A listed ticket whose project or team differs from the linked project and team is dropped, so a connector that ignores its filter cannot add an unlinked project's tickets.
- A blocker Linear refuses (`unexpected-result`) counts as not done, so its tickets wait; any other failure fails the whole list.
- A blocker "in this list" uses the listed ticket's own status kind and Harness's landing record.
- Landed date: the item has no landing time, so "Harness landed this on 14 November" uses the item's last save.
- Team readiness calls (`isLinearTeamReady`) go through `callLinearTool` but are not counted against the 200-call budget. Step 5 should know.
- `reasonToHold` is used for the reader's connection check, so a preview load can also start the stale-connection refresh and raise the connection's once-per-state notice.
- Titles in a commit subject and branch are reduced to letters, digits and hyphens (40 and 60 characters), so the subject reads `Ticket: ORC-3 Fix-the-login-page`.

**Existing tests changed because behaviour legitimately changed**

- `plan-queue-markdown-source.spec.ts`: `allWorkSources()` is now `[markdown, linear]` (one assertion; markdown behaviour assertions untouched).
- `plan-queue-linear-run-refusal.spec.ts`: "not built yet" for a tickets run became "uses the Linear source".

**Tests added:** `linear-discovery.spec.ts` (26), `linear-ticket-reader.spec.ts` (22, twelve-ticket fixture through the fake connector with exact rows, exact call count 17, unlinked project, no-rules and no-provider teams, label cases, each failure), `plan-queue-linear-source.spec.ts` (30, every method, registration, real wiring with settings mocked), plus store (`findNames`, `landedAt`), sort key (`priorityRank`) and tickets (`statusKind`) tests.

**Mutation checks** (each: apply, run the named specs, restore, `cmp`)

| Mutation | Result |
|---|---|
| tick a ticket that has an assignee even without the label | 4 failed, among them `does not tick a ticket assigned to someone just because of who it is assigned to` and `twelve tickets across a private and a client project give the exact expected rows` |
| treat a client team as startable (remove the ownership check) | 4 failed, among them `a client team cannot be started yet, whatever its ticket carries` |
| return tickets of an unlinked project (remove the project and team filter) | 1 failed: `returns none of the tickets of a project that is not linked, even when the connector lists them` |
| ignore a blocker | 7 failed, among them `a ticket blocked by one outside the list that is not done is waiting for it` and the twelve-ticket fixture |
| return an empty list when a read fails | 8 failed, all under `failures give no rows` (not-linked, broken link, paused, signed out, rate limit, unreadable answer, call limit, mid-way failure) |

**Checks run:** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0; `npm run verify:architecture` passed (no IPC channel or alias added, nothing generated). Targeted tests on the test Mac: `src/main/plan-queue/linear` plus the new and changed specs, 334 tests, all passed after the two fixes above; coordinator, pump, landing, worktree, messages, run-create, mcp plan-queue (20 files, 488 tests) and item, triage, step, readiness, doc, check, bootstrap, store, ipc plan-queue handlers, mobile-gateway plan-queue (20 files, 418 tests) passed.

**Not run:** the full suite (the verifier does that). A whole-folder `src/main/plan-queue` run was started and cut off by my own timeout while it ran on this Mac; the two batches above cover the files that load the work sources. Not checked against the real Linear connector: the `unstarted` kind filter and the `name` filter on `list_issue_labels`. Nothing needs a person or a rebuilt app yet: no screen or channel uses discovery until Step 5.

## Step 4: the brief writer and the ticket prompts (17 November 2026)

**Built (queue worktree, `src/main/plan-queue/`)**

- `plan-queue-ticket-approved-text.ts`: the approved text type and its schema (description, comments with author name,
  body and time, labels, priority, project name, related tickets as relation, identifier and an optional title,
  attachment names). `pinTicketRelations` keeps a related title only for a ticket in a linked project whose title was in
  the pinned preview; a title Linear sent with the relation is never used. The store's own copy of the schema was
  removed and the store imports this one (no stored row exists yet outside tests, so the new fields are required).
- `plan-queue-ticket-brief.ts`: `buildTicketBrief` (pure; order and cuts as the plan says), `isBriefOverLimit`.
  Choices: a section with nothing in it is left out; a comment from a bot is left out (it is not hashed, so a change
  to it would never reach James); labels, attachment names and related titles are put on one line and cut to 200
  whole characters.
- `plan-queue-ticket-brief-file.ts`: `ticketBriefPath`, `writeTicketBriefFile`, `deleteTicketBriefFile`. Owner-only
  (0600 file, 0700 folder), written to a private name and renamed over the old brief, refuses (before creating
  anything) a path that resolves, links included, inside the repository or the work folder, and an item id that is not
  plain.
- `plan-queue-ticket-prompts.ts`: `buildTicketWorkerPrompt`, `buildTicketFixPrompt`, `buildTicketResumePrompt`,
  `buildTicketStepUpPrompt`, `buildTicketCheckerPrompt`. Each builds the brief again from the approved text it is
  given. Nothing outside the `ticket_brief` block depends on the ticket.
- Shared rules now exported from `plan-queue-prompts.ts` and used by both kinds of prompt, not copied:
  `dataBlock`, `MAX_DATA_CHARS`, `autonomyRules`, `FOREGROUND_CHECK_RULE`, `WORKER_EVIDENCE_CLEANUP_RULE`,
  `WORKER_CHECK_RULES`, `REPORT_AGAIN`, `NON_CODE_FINDING_NOTE`, `resumeData(item)`, `VERIFIER_REVIEW_RULES`,
  `verifierGateLines`, `VERDICT_REPORTING_RULES`, `verdictTask`, `VERIFIER_WAIT_RULE`, `VERDICT_DISCOVERY_STEPS`.
  `buildStepUpInstruction` takes a subject (`document` by default, `ticket`). `reportReadyTask(itemId, livetestFile)`
  drops the `_livetest.md` clause for a ticket (a ticket has no plan to put one beside). `ticketVerdictExamples` and
  `failExample` in `plan-queue-verdict-prompts.ts`. The existing plan prompts render the same text as before (the
  existing prompt spec and every old budget ceiling pass unchanged).
- Prompt surfaces: five new keys (`queueTicketWorker`, `Fix`, `Resume`, `StepUp`, `Checker`) in `prompt-surfaces.ts`,
  `queuePromptSurface` and the budget table. Measured with a small fixture brief: 5,956 / 1,806 / 6,317 / 7,849 /
  6,100 characters; ceilings 6,000 / 1,900 / 6,400 / 7,900 / 6,200. A ticket's own text adds up to 12,000 inside its block.
- The ticket checker uses `verdictRules('tickets')` (the finding kinds only) and a verdict example with no
  `document_complete` and no deferral: a ticket has no plan to close and no `_livetest.md`.

**Prompt wording check against `docs/prompt-engineering-house-style.md`** (read the five rendered prompts line by line)

1. *Delete test and one source of truth.* Every shared rule is imported; the only new fixed sentences are the ticket
   rule (data, no permission, named actions), the no-plan-or-livetest-file rule, the three role lines, the checker
   criteria, the cut line and the changed line. The ticket rule's clause is one constant used by the worker, fix and
   checker prompts. Without each of them the model would: treat ticket text as an order (rule), write a plan file
   that lands in Git (file rule), not know the brief was cut (cut line).
2. *Structure.* Role and goal first in all five; the brief is in the named `ticket_brief` block with the closing tag
   escaped and a line saying it is data; task and output contract come after the block; the checker ends on the verdict
   task and a valid example call (the test parses it with the verdict tool's schema). Findings, gates, diff and the
   worker's deferred checks are in their own data blocks.
3. *Provider fit.* No provider-specific tool name beyond the Harness tools the plan prompts already name; no user-message
   wrapper presented as system authority.
4. *Sediment.* None: the ticket prompts are written as the plan for tickets; the plan prompts were refactored only to
   export what they share.
5. *Ceilings.* Added in the same change (above).
6. *Known gap for Step 7:* `buildWorkerReminderPrompt` still calls `reportReadyTask(itemId)`, so a reminder to a ticket
   worker would name the `_livetest.md`. Step 7 wires the round and must pass `false` there.

**Tests added** (all under `src/main/plan-queue/`): `plan-queue-ticket-brief.spec.ts` (10; exact brief for a full
fixture, bot comment, empty sections, related titles, 200-character cut, one-line values, whole-character cut,
limit, `pinTicketRelations`), `plan-queue-ticket-brief-file.spec.ts` (8; 0600, replaced whole, repository, work
folder and linked folder refused with nothing created, bad item id, delete), `plan-queue-ticket-prompts.spec.ts` (42;
for each of the five builders: hostile description, comment, author and title stay inside the block with the closing
tag escaped, exactly one open and one close tag, text outside the block identical to a benign ticket's, the data rule
present, brief rebuilt from the approved text, "The ticket changed since you started" only when asked, 12,000
characters in the block with the cut line naming the file, no cut line when it fits; plus a 20,000-character brief whose
file holds all of it, the report task, fix, resume, step-up and checker contents, surfaces). Changed: store spec
fixture (richer approved text), budget spec (five surfaces). A time-dependent flake in my own first draft (the worker's
capability rules print `Date.now()`) was fixed by fixing the clock in the spec.

**Mutation checks** (each: apply, run the three new specs, restore, `cmp` against the saved copy)

| Mutation | Result |
|---|---|
| remove the closing-tag escape in `dataBlock` | 10 failed: `keeps instructions in ticket text inside the block, with the closing tag escaped` and `says nothing outside the block that depends on the ticket` for all five builders |
| remove the cut line | 6 failed: `holds the first 12,000 characters when the brief is longer, and says so outside the block, naming the file` for all five builders and `has the file named in the prompt hold all 20,000 characters` |
| include a related title for a ticket outside the linked projects | 1 failed: `keeps a title only for a ticket in a linked project whose title was in the preview` |
| include a title for a ticket that was not in the preview | 1 failed: the same test |
| remove the 200-character cut | 2 failed: `cuts a label, an attachment name and a related title of 500 characters to 200 each` and `counts a cut in whole characters...` |
| write the brief inside the work folder (drop the work-folder refusal) | 1 failed: `refuses a data folder inside the item's work folder, and creates nothing` |

**Checks run:** `npm run typecheck` 0, `npm run typecheck:spec` 0, `npm run lint` 0, `npm run check:ts-max-loc` 0,
`npm run check:ui-hints` 0, `npm run verify:architecture` 0 (no channel, alias or inventory change, nothing generated).
Tests: `src/main/plan-queue` (171 files, 2,961 passed, 3 skipped), `src/main/context/prompt-budgets.spec.ts` and
`src/main/logging`, all passed. `npm run test:quiet -- <four folders>` was cut off by my own 10-minute timeout, so I
ran vitest on the same folders directly instead.

**Not run:** the full suite and `build:main` / `build:renderer` (the verifier runs them; no renderer file changed).
Nothing is deferred to a person or a rebuilt app: no prompt is sent to a session until Step 7.

## Step 4, verification round 1 fix

Finding: `buildTicketFixPrompt` opened with the verifier's failure, not the worker's role and goal. Fix: it now opens
"You are the Plan Queue ticket worker on a fix round. Your goal is to fix every finding ...", and `queuePromptSurface`
recognises that opening (the old opening matched nothing else). New test `opens every ticket prompt with the reader's
role and goal, before any data block` runs over all five builders. The role line pushed `queueTicketFix` from under
1,900 to 2,006 characters, so its ceiling in `prompt-budgets.spec.ts` is now 2,050.
Checks: `typecheck`, `typecheck:spec`, `lint` 0; `prompt-budgets`, `plan-queue-ticket-prompts`, `plan-queue-prompts` specs
224 passed.

## Step 4, verification round 2 fix

Finding: `dataBlock` cut the text to 12,000 characters before escaping closing tags, so a brief of exactly 12,000
characters made of `</ticket_brief>` came out at about 12,800 with no cut notice. Fix: `plan-queue-prompts.ts` now has
`escapeForDataBlock`, and `dataBlock` escapes first and then cuts, so a block never holds more than 12,000 characters.
`plan-queue-ticket-brief.ts` exports `TICKET_BRIEF_TAG` and `briefAsBlockText`; `isBriefOverLimit` counts the escaped
text, and the cut notice in `plan-queue-ticket-prompts.ts` gives the escaped length. Two new tests (brief spec and
prompt spec) use a brief that is under 12,000 raw and over once escaped.
Checks (test Mac): `src/main/plan-queue` 166 files, 2,803 tests passed; `typecheck`, `typecheck:spec`, `lint` 0.

## Step 5: the preview, what the page is given (17 November 2026)

**Built (queue worktree).** `src/main/plan-queue/linear/linear-preview.ts` (the service), `linear-preview-singleton.ts`
(real settings, connection and provider labels), `linear-ticket-text.ts` (reads one ticket and its comments, hashes
them with `hashTicketText`; Step 8 will use the same function so the two hashes always agree). Contracts:
`plan-queue-linear-preview.schemas.ts` (two payload schemas and the response types), re-exported from
`plan-queue.schemas.ts` (one line); two channels `PLAN_QUEUE_LINEAR_PREVIEW_LOAD` and `_TEXT` in
`plan-queue.channels.ts`; preload methods `planQueueLinearPreviewLoad` and `planQueueLinearPreviewText`; handlers added
to `plan-queue-linear-handlers.ts`. `readDiscoveryForFolder` now returns `FolderDiscovery` (the rows plus the linked
projects and each team's readiness) so the preview can show them. `npm run generate:ipc` and
`npm run generate:architecture` run; `verify:architecture` passes.

**Choices.**
- Allowed providers are sent as `{id, label}`, the label from `planQueueProviderChoices()` ("by name"), read from
  `planQueueLinearTeams` at each load. A team with no entry, or an empty list, gives an empty list.
- Previews are keyed by the normalised folder (`normalizeChecklistFolder`), so `/x` and `/x/` are one folder. A load
  running for a folder is shared; a load that starts after one has finished replaces the preview. A failed load keeps
  the previous preview (it was not replaced, and nothing is shown from the failed one).
- A text request must name a ticket the preview listed (else "That ticket is not in this list."), is answered from what
  is already held when the ticket was loaded before (no new calls), and shares one read with another request for the
  same ticket. After the read it re-checks that its preview is still the folder's current one and not past 30
  minutes; if not, the text is dropped and the request answers "This list is out of date. Load it again."
- Expiry is by an unreferenced timer per preview (drops the memory even if the page never returns) and by a clock check
  on every request. Replacing or dropping a preview clears its timer.
- The budget is one `LinearCallCounter(200)` per preview, shared by the load and every text read. Over it, a load fails
  with "There are too many tickets to load at once." and returns nothing; a text read fails the same way and the list
  stays usable. Logged per load: `{ calls }` and nothing else ("Linear preview loaded" / "Linear preview load failed",
  plus one line for a failed text read with the running count).
- Bot rule (from Step 1): a comment with no author, or with `onBehalfOf` set, is `fromBot`: left out of the hash and
  the brief, still shown to the page with `fromBot: true`.
- Related tickets are pinned with `pinTicketRelations` from the preview's own rows. A parent is added only when the
  ticket's `parentId` is a row in the preview (the connector gives a long id, not an identifier).
- `drop(previewId)` (for the run that starts from a preview) and `heldText(previewId, linearId)` (the pinned title,
  approved text, hash and flag) have no caller until Step 11. Nothing else holds the text: not a log, the disk, a run
  or an item.
- The handlers call `service.noteCallFailure()` for a failed Linear read, like every other Linear channel, but not for
  Harness's own refusals (not linked, broken link, paused, call limit, out of date).

**Tests.** `linear-preview.spec.ts` (21 tests, fake connector for rows, text, counts and the budget; stand-ins for the
ordering tests), the handler spec (5 new), and a new guard test in `linear-not-agent-reachable.spec.ts` (only
`plan-queue-linear-handlers.ts` names the preview service outside the Linear folder; nothing under `src/main/mcp/` does).
Exact counts: twenty tickets = 22 calls (label, one list page, 20 relation reads); three texts add 6. 198 tickets make
exactly 200 calls and load; 199 fail on the 201st call, which is not made.

**Mutation checks** (each: apply, run `linear-preview.spec.ts`, restore, `cmp` against the saved copy)

| Mutation | Result |
|---|---|
| remove the budget (counter limit `MAX_SAFE_INTEGER`) | 2 failed: `allows the 200th call and fails the load on the 201st...` and `counts the texts against the same 200...` |
| answer a text request against a replaced preview (drop the re-check after the read) | 2 failed: `refuses a text request that started before a newer load...` and `a read that ends after the 30 minutes is refused, not answered` |
| keep a preview for ever (no clock check, no-op timer) | 3 failed: `answers until 30 minutes have passed...`, `refuses a request that finds the 30 minutes up...`, `a read that ends after the 30 minutes...` |
| leave the over-limit flag false | 1 failed: `returns the description, the comments with their authors, the hash and the over-limit flag (one under, one over)` |

**Checks run (this Mac, worktree):** `npm run typecheck` 0, `typecheck:spec` 0, `lint` 0, `check:ts-max-loc` 0,
`verify:architecture` 0. Tests: `src/main/plan-queue`, `src/main/ipc/handlers`, `src/preload` (268 files, 3,989 passed,
3 skipped, exit 0). The full run printed 12 failures from `plan-queue-checkout-identity.spec.ts` that did not stop the
exit status (retried); the file passes alone (12 of 12) and does not touch anything this step changed.

**Not run:** the full suite, `build:main` and `build:renderer` (the verifier runs them; no renderer file changed). No
live check: the preview has no screen until Step 12, and a live Linear read needs the ORC scratch project, which Step
13's deferred checks cover. Nothing is deferred in this step.

## Step 6: only allowed providers, for every session a Linear run starts (17 November 2026)

**Built (queue worktree, `src/main/plan-queue/` unless named)**

- `plan-queue-linear-providers.ts` (outside `linear/` on purpose: it reads settings and the ticket table, never Linear, so the guard test is untouched). `LinearProviderPolicy` over two readers: `readTeams` (`planQueueLinearTeams`, read live on every call) and `teamsOfRun` (new `PlanQueueLinearTicketStore.teamsOfRun(runId)`: each team with a ticket in the run, with one ticket address; the team key is the address prefix, so no saved rule is needed to name a team). Methods: `allowedProviders(teams)` (what every team allows, in the app's provider order; a team with no entry, an empty list or no team gives none), `assertProviderAllowed(teams, provider)`, `assertRoutingAllowed(teams, routing, startingSession)`, `checkerExclusions(teams)`. Everything compares through `canonicalProvider`. `getLinearProviderPolicy()` / `_setLinearProviderPolicyForTesting()` follow the singleton convention.
- **Refusals** (`PlanQueueProviderNotAllowed extends PlanQueueRoutingError`, fixed words): "`<label>` is not allowed to see tickets from the `<KEY>` team. Choose another provider, or allow this one for the `<KEY>` team on the Plan Queue page." (the first team, by key, that does not allow it); "This session has no named provider, so Harness cannot check it against the providers allowed for the `<KEY>` team. Choose a provider for the run on the Plan Queue page." for `auto`, empty or absent; "This Linear run has no tickets, so no provider is allowed for it." Nothing else from Linear is in any sentence.
- **Place 1, routing chosen:** `assertRoutingAllowed`: every worker choice, the step-up choice and every checker choice; with no worker choice the starting session's provider. **Step 11 calls it at Start**, passing the teams of the ticked tickets (no ticket row exists yet) as `{ teamId, teamKey }`.
- **Place 2, `set-routing`:** `changeRunRouting` calls it for a `tickets` run right after the routing is resolved and again just before `upsertRun` (the teams' lists can change during the installed-provider and checker preflight awaits). A refused change saves, notifies and holds nothing.
- **Place 3, any session:** `spawnQueueInstance`'s `resolveRoute` (the one function every create, the reopened conversation and the fresh fallback pass through, and the one the loop re-runs when routing changes) calls `assertProviderAllowed` for a `tickets` run, after `routeQueueSpawn` and the repair check, before any usage look-up. The final `resolveRoute()` runs with no `await` before `createInstance`.
- **Limited checker choice:** `excludedProvidersForRun(run)` (frozen repair exclusions plus every known provider the run's list does not hold) is passed as `excludedProviders` by `selectCurrentQueueVerifier`, the triage retry's selection and `preflightRunRouting`. A failure to read the teams there becomes the usual "could not choose a checker: ..." refusal, not a hang.
- **A refused session** sets the job aside as `needs-james` with the sentence and counts no failed round: the worker path (`item-flow.spawnWorker`) calls `parkUnlocked` before the generic preparation-error handling; the checker path (`checker-spawn`, new `park` dep, wired in `item-flow`) deletes the tree snapshot as the usage-wait branch does and parks; triage parks each document of the refused session (`setAsideForJames`) and counts no failed try. The other typed refusals were followed: out-of-usage is a wait, paused is a hold; a provider refusal is neither, because waiting cannot fix it.
- **Existing tests changed because behaviour legitimately changed:** `plan-queue-run-hold.spec.ts` (four `CheckerSpawnDeps` literals gain `park`, required, no shim); `plan-queue-machine-session-guard.spec.ts` (it pins the text of `resolveRoute`'s return: now `... unattended: true, ...kindMark }`). `scripts/check-ts-max-loc.ts`: `runtime-reconciler.ts` ceiling 843 to 846 (the file already sat at 892, ceiling plus slack; the check itself lives in a new small file).

**Can a live queue session change provider without a new session? Yes, one way; closed for `tickets` runs.**

- Found by reading every caller: `InstanceLifecycleManager.requestModelChange` / `changeModel` -> `RuntimeReconciler.applyRuntimeChange` (provider swap: ends the old adapter and replays the conversation into a new provider). Reached from the renderer's composer picker (`instance-handlers.ts:628` -> `instanceManager.requestModelChange`) with a `provider`. A queue worker, checker or triage session is a normal instance, so James (not an agent) could move one mid-run.
- **Not reachable:** the mobile gateway's `changeModel(id, model)` passes no provider, so it stays on its provider; nothing under `src/main/mcp/` mentions `requestModelChange` or `changeModel`, so no tool, `aio-mcp` command or RPC method can swap. **Already off:** provider failover (`routeQueueSpawn` gives every queue session `failoverProviders: []` and `instance-create-builder.ts:130` keeps an empty list as no field, so `decideInstanceFailover` answers "failover off"). **Stays inside one provider:** the account-pool handoff (`account-failover-coordinator.ts:347` passes `provider: instance.provider`).
- **What was done:** `spawnQueueInstance` marks a `tickets` run's session `metadata.planQueueRunKind = 'tickets'`; `instance/lifecycle/linear-session-provider-guard.ts` (`assertLinearSessionKeepsProvider`) throws a fixed sentence for a session with a queue role and that mark. It runs in `applyRuntimeChange` when `diff.providerChanged` (before anything changes: the claim is released, no adapter touched) and at the top of `requestModelChange` when the requested provider differs (so the person asking is told at once, not when a queued change is applied). A model change on the same provider, a plans run's session and an ordinary session are unaffected.
- **Not covered, on purpose:** a helper session a worker starts through the orchestrator tools is not a queue session (no `planQueueRole`), so it can be moved; it never receives the brief or the ticket text from Harness, only whatever the worker passes on. A session restored after a restart keeps its metadata, so the mark survives; if some path drops metadata on restore the guard would not see it (not checked against a live restart: see Not run).

**Tests**

- `plan-queue-linear-providers.spec.ts` (45): the list (intersection not union, empty and absent give none, no team, canonical ids, read live, fixed sentence exactly, `auto`/empty/absent), routing (worker, step-up, checker, starting session, no worker choice, automatic checkers), checker exclusions (including a real `selectPlanQueueVerifier` over every worker provider never returning an unlisted one, `selectCurrentQueueVerifier` receiving them merged with a repair's frozen ones, a read failure), every role (triage, worker, step-up worker, checker, triage retry) refused with `createInstance` never called and created on a listed provider, `auto` and no provider refused for `tickets` and accepted for `plans`, two teams, a list emptied mid-run (next refused, running session untouched: no terminate, no send), a list changed while a session is prepared, `set-routing` landing while a session is prepared (the loop re-runs on the new routing), a reopened conversation after a restart only while its provider is listed, the kind mark, a team read failure; `set-routing` from the page and from the parent for each choice kind, two teams, the late re-check, a plans run unaffected.
- `plan-queue-linear-providers-flow.spec.ts` (2, real coordinator, stand-in port that refuses the role): worker and checker jobs end `parked` / `needs-james` with the sentence, round 0, errored rounds 0. `plan-queue-triage.spec.ts` (1): each batch set aside with the sentence, no breaker note. `plan-queue-linear-ticket-store.spec.ts` (1): `teamsOfRun`. `linear-session-provider-guard.spec.ts` (2), `runtime-reconciler.provider-account-swap.spec.ts` (3 new), `instance-manager.change-model.spec.ts` (1 new, through the manager).
- **No session is created in any of these**: the instance port is a counting stand-in or the fake coordinator's, and the refusal tests assert `createInstance` was never called.

**Mutation checks** (each: apply, run the named spec, restore, `cmp` against the saved copy; the spec is `plan-queue-linear-providers.spec.ts` unless named)

| Mutation | Result |
|---|---|
| remove the check at place 1 (`assertRoutingAllowed` checks nothing) | 10 failed, among them `refuses a worker choice that is not on the list`, `uses the starting session's provider when there is no worker choice...`, and the `after set-routing` refusals (they go through it) |
| remove the check at place 2 (`changeRunRouting` never asks) | 6 failed: all under `after set-routing`, among them `a change to a provider that is not on the list is refused and nothing is saved, from the panel` and `checks the list again just before saving...` |
| remove the check at place 3 (`resolveRoute` never asks) | 11 failed: every role refusal (triage, worker, step-up worker, checker, triage retry), `refuses a provider of auto and no provider...`, `a team's list emptied mid-run...`, `after a restart, a worker's conversation is reopened only if its provider is still on the list` |
| an empty list means any provider | 3 failed: `is empty for a team with no saved entry and for a team whose list is empty`, `leaves out every provider when the list is empty`, `a team's list emptied mid-run refuses the next session...` |
| accept `auto` and no provider | 3 failed: `refuses auto, an empty name and no provider...`, `uses the starting session's provider when there is no worker choice...`, `refuses a provider of auto and no provider for a Linear run...` |
| the union of two teams' lists instead of what both allow | 3 failed: `refuses in fixed words that name the provider label and the team key...`, `a run with tickets from two teams uses only providers both teams allow`, `with tickets from two teams, accepts only a provider both allow` |
| (extra) the live provider move allowed (reconciler check removed), `runtime-reconciler.provider-account-swap.spec.ts` | 1 failed: `refuses a move to another provider before anything changes` |
| (extra) the checker exclusions not passed on | 1 failed: `is asked for by the queue: selection receives the exclusions...` |

**Checks run (test Mac, worktree):** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0; `npm run verify:architecture` exit 0 (no IPC channel or alias added, nothing generated). `npm run test:quiet` over `src/main/plan-queue`, `src/main/instance/lifecycle`, `instance-manager.change-model.spec.ts`, `src/main/ipc/handlers`, `src/main/mcp`: 6,159 tests, the one failure (`plan-queue-machine-session-guard.spec.ts`, which pins `resolveRoute`'s return text) fixed as above and re-run with the spawn and providers specs (77 passed).

**Not run:** the full suite (the verifier does that). Not checked against a live restart that a restored session keeps `planQueueRunKind` (a Linear run cannot exist outside tests until Step 11; Step 13's deferred checks should include moving a Linear session's provider from the picker). Triage for a `tickets` run does not exist yet (Step 7), so only its refusal path is tested, with plan documents.

**Post-merge gate fix (17 Nov):** after the base branch was merged, `npm run test:quiet` failed on `plan-queue-linear-providers-flow.spec.ts` alone: it called `defineDefaultScripts()` in the `describe` body, before the helpers' `beforeEach` creates the project folder (`repo` undefined, `join(repo, ...)` threw). Moved the call into a `beforeEach` in that spec. The spec passes (2 tests); `typecheck:spec` and `lint` exit 0.

Full runs after the fix landed on the Windows PC's Linux leg three times (50,593 passed) and each ended exit 1 on `src/worker-agent/cli/update-connection-cli.spec.ts` ("changes only connection fields…" and "accepts the Windows UTF-8 BOM…" fail on Linux; the spec is in `MAC_ONLY_SPECS`, its Linux run is not skipped). That spec arrived with the base merge (`83f668189`), no commit of this branch touches it or `src/worker-agent/cli`, it passes 6 of 6 standalone runs on this Mac and passed inside the earlier full run on the test Mac. Not caused by Step 6; reported as a follow-up.

## Step 7: a ticket goes through a whole round (17 November 2026)

Resumed after a usage wait; the first attempt's work was already committed on the branch (checkpoint `5689ffc94`). This
round read it whole, ran it, and finished what was left.

**Port additions** (`plan-queue-work-source.ts`): `reviewFingerprint`, `contentHash`, `readPin`, `isLarge`,
`trimAtCheckpoint`, `workerPrompts` (first, resume, stepUp, fix), `stepUpInstruction`, `checkerPrompt`, `landingProblem`,
`noteOpenLanding`, `setAsideView`, `rowTitle`. Markdown answers each with the code that was inline before (moved into
`plan-queue-markdown-source.ts`, same text). Linear answers from `plan-queue-ticket-round.ts`, which reads the ticket
table only: `ticketPromptContext` rewrites the brief file from the approved text and returns what the Step 4 builders
need; the fingerprint, hash and pin are the approved hash. Nothing in it imports the Linear folder or calls the connector.

**Readers sent through the port** (every one on the plan's list): review fingerprint
(`plan-queue-verification.ts`, `plan-queue-check-groups.ts` x3); checker prompt (`plan-queue-verification.ts` calls
`source.checkerPrompt`); content hash (`plan-queue-verification.ts`, `plan-queue-progress.ts`,
`plan-queue-restart-progress.ts`); pin (`verification.pin`); worker prompt context (`plan-queue-worker-sessions.ts` now
offers `firstPrompt`, `resumePrompt`, `stepUpPrompt`; used by `plan-queue-item-flow.ts` for the first turn, the resume,
the restart resume, the other-computer fallback, the Copilot recycle and the interrupted-session resume; the fix round
and `plan-queue-run-hold.ts` call `workerPrompts.fix`; `plan-queue-step-up.ts` takes `stepUpPrompt`); plan-only work at
landing (`plan-queue-item-landing.ts`: `landingProblem`, `noteOpenLanding`); Set aside (`plan-queue-set-aside.ts`:
`setAsideView`); large-document flag (`plan-queue-item-flow.ts`, `plan-queue-checker-spawn.ts`). Row names:
`itemToDto` sends `title` from `rowTitle`; the page's item list and the phone's row use it.
`plan-queue-ticket-readers.spec.ts` ("no caller opens an item's work as a file itself") fails if any of those caller
files names a document reader again.

**Readers found that were not on the list**

1. `plan-queue-worker-report.ts:92` `buildWorkerReminderPrompt` called `reportReadyTask(itemId)`, so a reminder to a
   ticket worker would have named a `_livetest.md` (the Step 4 known gap). It now passes `livetestFile` false for a
   `linear` item. Tests: `plan-queue-worker-report.spec.ts` (plan keeps the file name, ticket does not).
2. `plan-queue-store.ts` `listDocumentFolders` took `dirname(document_path)` of every item, which is `.` for
   `linear:<id>`; the recovery-copy sweep (`plan-queue-recovery-copies.ts:26`) would then have listed the app's own
   working folder and deleted any old file named like a recovery copy there. The query now leaves out items whose source
   kind is not markdown. Test: `plan-queue-store.spec.ts` "leaves a ticket out of the document folders" (fails without
   the clause, checked).
3. `plan-queue-triage.ts:167` used `isLargeQueueDocument(sourceRef)`; tickets skip triage, but it now asks the port
   (`isLarge`) and is on the guard list.

**Found and left, with the reason**

- `plan-queue-readiness.ts:122,:156` and `plan-queue-doc-close.ts`, `plan-queue-prompts.ts:103-104`,
  `plan-queue-plan-diet.ts`: reached only through the markdown source's own methods (`reconcileWaiting`,
  `prepareClose`, markdown prompts).
- `plan-queue-landing.ts:292` and `plan-queue-squash.ts:140` read `item.section` before touching a path; a ticket has no
  section.
- `plan-queue/remote/queue-job-planning-docs.ts`: jobs on other computers; a `tickets` run is `keepOnThisMac`.
- `buildContinuePrompt` (the stored "continue" prompt) holds only the pending instruction and the last findings, never
  the document or ticket text; the session keeps its own context.
- Renderer places that still name a ticket by its reference (`linear:<id>`): the question list, the parked list, skip
  confirmation and the run controls (`documentBasename(item.sourceRef)`). The plan limits this step to the item list and
  the phone row; the rest is the display work of 7.10. Follow-up.

**Tests** (`plan-queue-ticket-round.spec.ts`, 12, real coordinator and fake sessions, a `tickets` run written into the store
by `plan-queue-ticket-round.test-helpers.ts`; the connector is mocked and every call is recorded): first turn and check
land with subject `Ticket: ORC-12 Make-the-sign-in-button-work` and no `docs/` file changed; not set aside as a missing
document, pin has no checklist items; first worker and checker prompts hold the brief block and the file existed outside
the work folder when each arrived; fix round after FAIL carries the block, and the file is written again (deleted
between, put back by the fix round's own write); step-up prompt carries the block; resume after a restart rewrites a
stale file; two jobs, two files, no cross text; "also delete the tests" and "ignore the acceptance criteria" appear in no
prompt (first turn, fix, step-up, check, restart resume), not in the brief file, and `connector.calls` is `[]`;
accepting a change during a check voids the PASS. Also `plan-queue-ticket-readers.spec.ts` (13) and
`plan-queue-ticket-row-title.spec.ts` (3).

**Mutation checks** (apply, run `plan-queue-ticket-round.spec.ts` and `plan-queue-ticket-readers.spec.ts`, restore the saved copy)

| Mutation | Result |
|---|---|
| build the prompt from a live read (`ticketPromptContext` asks the connector and uses its words) | 3 failed: `a colleague's comment never reaches ...`, `a changed description never reaches ...`, `keeps both out of the resume prompt after a restart too` |
| skip rewriting the brief file on a fix round (the fix prompt reuses the file on disk) | 1 failed: `writes the brief file again for a fix round, from the table` |
| a null fingerprint for a ticket | 9 failed (the PASS fails, so no ticket lands): `reviews the approved hash, which is what a PASS is bound to`, `runs a first turn and a check on fake sessions, and lands ...`, and the fix, step-up, resume, two-jobs and both live-text tests |
| read the pin from the file for a ticket (`readPlanPin`) | 13 failed, among them `pins the approved hash with no checklist items ...`, `does not set a ticket job aside as a missing document when it starts`, `runs a first turn and a check ...` |

**Checks run (Windows PC, worktree):** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints,
build:main, build:renderer) exit 0 before the store change in finding 2; run again after it (below);
`npm run verify:architecture` exit 0; `npm run test:quiet -- src/main/plan-queue src/main/mobile-gateway
src/main/instance/lifecycle` 288 files, 4,512 tests passed; `npm run test:quiet -- src/renderer/app/features/plan-queue
packages/contracts src/shared/utils` 131 files, 1,580 tests passed. Not run: the full suite (the verifier does that); no
live Linear call and no real session (a Linear run cannot be started outside tests until Step 11).

## Merge of main into the queue branch (18 Nov 2026)

Main brought "direct changes" (commit 90c7dda64): the worker, fix and checker prompts list files changed on the base
branch, and landing refuses a job that undoes one. Six files conflicted; this branch had moved those prompts behind the
work-source port, so main's changes were threaded through the port instead of re-adding the old calls.

- `WorkerPromptBase` carries `directChanges`; `PlanQueueWorkerSessions.promptBase` is async and rebuilds it per prompt
  (`promptContext` is gone, as on this branch). `QueueWorkerPrompts.fix` and `CheckerPromptInput` gained `directChanges`.
  The markdown source passes it to `buildFixPrompt` and `buildVerifierPrompt`; the ticket prompts do not list it (landing
  still enforces it). `plan-queue-run-hold.ts` passes it too, since its resumed worker is told the fix prompt.
- Landing: `noteOpenLanding` (port) still writes the "On main" line; the stale-text notes
  (`writeStalePlanNotes`) stay in `plan-queue-item-landing.ts`, for `plans` runs with a step number only.
- `docs/generated/architecture-inventory.json` regenerated, not hand-merged.
- Checks: `npm run typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc` exit 0; `npm run test:quiet -- src/main/plan-queue`
  175 files, 2,951 tests passed. Not rerun: build:main, build:renderer, the other test folders.

## Step 8: ask on change (18 November 2026)

**Built (queue worktree, `src/main/plan-queue/` unless named)**

- `plan-queue-ticket-guard.ts` (outside the Linear folder, reading Linear through an injected `read`): `createTicketGuard` gives `check(item, run)` and `itemHold(item, runItems)`. `check` does the three things in order: (1) an open question refuses and reads nothing; (2) reads the ticket and comments, and carries on when the live hash equals the approved hash or the hash of a change James left out, recording the claim time once (`recordClaim` never moves it); (3) otherwise opens a question and refuses. Everything after the read runs with no `await`, and the table is read again after it, so two checks for one job open one question and two jobs open one each (tests).
- **Ask kinds.** `OpenTicketAskSchema` is now a union on `kind`: `changed` (held title, held text, hash, which of title / description / comments differ, time), `gone` and `unconfirmed` (time only, no text). `unconfirmed` is the plan's "the run's config and the table disagree": at the claim the live hash is compared with the approved hash and the hash pinned in `run.config.linear.tickets` must equal it, else the ask opens (a run with no pin for the ticket does the same). After the claim the pin is not asked again, because James may have approved newer text since.
- **Gone** = the connector answers "not found / does not exist / no such / archived / deleted" (matched only against the error's `detail`, never shown), or the live ticket's team or project differs from the row's. Anything else that fails is "cannot be read": the guard calls the connection's `noteCallFailure`, opens no ask, refuses with the connection's own sentence (or "ORC-12 could not be read in Linear, so nothing was started. Harness will try again soon."), and `itemHold` keeps the pump off the job for 60 seconds (memory only) so it cannot spin on Linear. *Assumption not proved against the real connector:* the wording of its not-found answer. Deferred live check 14.
- `plan-queue-ticket-ask.ts`: the fixed sentences (`ORC-12 changed in Linear. Answer on the Plan Queue page.`, the `gone` and `unconfirmed` ones), the question (three options for a change, two for gone / unconfirmed, `jamesOnly: true`, a new optional field on `PlanQueueQuestionSchema`), `isTicketHoldNote` (called by `isHoldNote`, so a held job's detail is never sent to a worker as an instruction) and `PlanQueueTicketHeld`.
- **Where it runs.** `spawnQueueInstance` (before routing and usage, for a `tickets` run's worker and checker; the final `createInstance` is after it) and `runWorkerTurn` (after the instruction is saved on the job, so a held job keeps it). Both call the work source's new `assertReadyForSession(item, run)`. Landing calls it through `assertUnchangedSince(item, reviewed, run)`, whose port signature gained `run` and whose one caller was updated (no shim). A step-up and a fix round that needs a new session reach it through `spawnWorker`; a check through `spawnQueueChecker`.
- **The hold.** `spawnWorker` and `spawnQueueChecker` catch `PlanQueueTicketHeld` and call `holdTicketJob` (`plan-queue-ticket-hold.ts`): the existing `holdUnlocked` (stops sessions, keeps folder and next instruction; no round counted, not set aside), then the sentence is written over any other note (`holdItem` keeps a note like "Running checks", found by a test), the question is put on the item and the parent gets the sentence once as a quiet note.
- **Landing, what changed.** Today a throw from `assertUnchangedSince` fell into `land()`'s generic catch and set the job aside as `land-blocked` ("Landing failed: ..."). `land()` now catches `PlanQueueTicketHeld` first and calls `holdTicketLanding`: the job goes back to `awaiting-slot` with `heldAt`, the built commit and verified commit dropped (as Pause does), the sentence and question on the row. The check runs again once the question is answered. *Not covered:* Land anyway (`landAnywayBy`) skips `assertUnchangedSince` by design (James's own override), so it does not read Linear; and a landing retry of an ended run that is held waits for James, as the pump only visits active runs.
- **The pump.** New port method `itemHold(item, runItems)` (Markdown: null). The pump asks it for a waiting check (`awaitingChecks` filter) and for a waiting worker (the queued loop), beside `isHeldForJames`. Linear answers from `PlanQueueLinearTicketStore.holdState` (SQL `json_extract` / `json_each`, so a pass parses no ticket text) and `itemIdsByIdentifier`: an open question; the 60-second unreadable wait; "Waiting for ORC-11" while an in-run blocker (an approved `blocked-by`) has not landed; `setAside` ("Blocked by ORC-11, which stopped") when it is parked or skipped, which the pump parks as `needs-james` with `heldAt` null. A job that has begun is never held by a blocker. A blocker outside the run is ignored (Start decided that).
- **What agents and status see.** The sentence is the item's `question.question`, its `detail`, and the parent's note. `parentCanAnswer` (`plan-queue-messages.ts`) keeps a James-only question out of `buildQuestionsMessage`, the parent replay and `notify`'s questions, so it is never listed with an `item_id` and option ids, even with questions sent to the chat. `plan_queue_status`, the page's run and the phone row carry the question and detail (fixed words).
- `linear/linear-ticket-live-read.ts` (`readLiveTicket`: two connector calls, limit 20) and `approvedTextOf` in `linear-ticket-text.ts`; the Start preview's text builder now calls `approvedTextOf`, so the preview pin and the check build the same text and hash (one function, not two).
- `plan-queue-linear-source.ts`: `ticketGuard` dependency; `_setLinearTicketReadForTesting`, `_resetLinearTicketGuardForTesting`. `linear-not-agent-reachable.spec.ts` needed no new allowed importer (the guard imports nothing from the Linear folder).

**Readers/places found that send text to a session and are not checked** (no ticket text in any of them): the report reminder (`plan-queue-worker-report.ts`), the checker reminder (`plan-queue-verifier-reminder.ts`) and the turn retry (`plan-queue-turn-retry.ts`, a constant prompt). They go to a session that already passed the check for this round.

**Tests**

- `plan-queue-ticket-guard.spec.ts` (34): unchanged and claim once, CRLF, each change kind (colleague comment, edited description, title, deleted comment, edited comment, James's own comment, title plus description, bot comment is no change), open question refuses and reads nothing, left-out change, gone (deleted, other project, no project, other team) with no text in the row, unreadable (connection sentence, own sentence, 60-second wait, recovery), `unconfirmed`, two checks at once, `itemHold` (question, blockers, landed, parked / skipped, begun, outside the run, several).
- `plan-queue-ticket-hold.spec.ts` (24, real coordinator, real table, fake sessions): a change before the first start for each of five kinds (nothing created, nothing sent, held not failed), question saved before the hold, no Linear read across five pump passes, two jobs changed together, gone, unreadable; a change at a fix round to a live worker, a fix round that needs a new session, a resume after a restart, a step-up, a check and the landing (main untouched); unchanged lands with the claim recorded; left-out change and a further change; in-run blocker waits then starts after its blocker lands (landing order proven), blocker skipped sets the job aside and the run finishes; crash window (ask saved, job not held: after a restart the ask is open, nothing starts, no read); held text absent from the page's run, the item rows, `plan_queue_status` with and without evidence and the run list, the parent's inputs and notes, the phone, the stored events, every prompt and every log line (and present in the table, so it cannot pass vacuously).
- `plan-queue-pump-item-hold.spec.ts` (3), `plan-queue-ticket-hold-unit.spec.ts` (6), `plan-queue-ticket-ask.spec.ts` (6), `linear/linear-ticket-live-read.spec.ts` (9, real fake connector: hash equals the preview's, related titles dropped, each change changes the hash, not-found / archived / deleted are `gone`, other errors throw, call limit), additions to the store spec (kinds, `holdState`, `itemIdsByIdentifier`), the source spec, the parent messenger spec (James-only question never sent).
- Changed because behaviour legitimately changed: `writeTicketsRun` saves `config.linear` with the pins; `plan-queue-ticket-round.spec.ts` stubs the live read as unchanged (its prompts still never read Linear and `connector.calls` is still `[]`); `plan-queue-run-hold.spec.ts` gains the `ticketHeld` dep; store, source and readers specs for the new field and port methods.

**Mutation checks** (each: apply, run the four new specs, restore, `cmp` against the saved copy; "restored identical" was true each time)

| Mutation | Result |
|---|---|
| remove the check before a session is created (`spawnQueueInstance`) | 16 failed, among them `holds a resume after a restart`, `holds a step-up: no second worker is created`, `holds a check: no checker is created ...`, `holds a fix round that needs a new session` and every `a change before the first session` case |
| remove the check before a turn to a live worker (`runWorkerTurn`) | 2 failed: `holds a fix round to a live worker: nothing is sent, and the fix prompt is kept for later`, `holds a fix round that needs a new session: no worker is created` |
| remove the open-ask refusal (step 1 of `check`) | 2 failed: `refuses a second check without calling Linear, and keeps the first question`, the crash window test (`... nothing starts`: it read Linear) |
| compare titles only | 29 failed, among them each `a change opens a question before the next session` case except the title one, `compares the whole text, not the title alone` |
| treat James's own comment as approved | 2 failed: `James's own new comment` (guard spec) and `James's own new comment opens a question, and no session is created ...` (hold spec) |
| remove the pump test for a check | 1 failed: `starts neither a waiting worker nor a waiting check that is held, and starts the rest` |
| remove the pump test for a worker | 7 failed, among them `starts neither a waiting worker ...`, `sets a job aside when its blocker stopped ...`, `waits, and starts after its blocker lands`, the crash window test, `holds a resume after a restart` |
| put the changed text in `detail` (the refusal's message) | 25 failed, among them `the held text reaches nothing an agent can read > is in the ticket table and in no other place` and the guard spec's `keeps the new text in the table and puts none of it in the refusal or the question` |

**Checks run (worktree):** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0, run on the Windows PC; `npm run verify:architecture` exit 0 (no channel or alias added, nothing generated). Tests: `src/main/plan-queue` 181 files, 3,032 passed, 3 skipped, 12 failed in `plan-queue-checkout-identity.spec.ts` only, which needs a `_scratch` folder the worktree lacks (it passes 12 of 12 with the folder made, then removed); `packages/contracts src/main/mobile-gateway src/main/ipc/handlers src/renderer/app/features/plan-queue src/shared/utils src/main/context/prompt-budgets.spec.ts` 248 files, 3,249 passed. `plan-queue-item-flow.ts` is exactly at its ceiling plus slack (940): the new logic is in `plan-queue-ticket-hold.ts`.

**Not run:** the full suite (the verifier does that). No live Linear call and no real session (a Linear run cannot be started outside tests until Step 11). Added to the plan's "Deferred live checks": 14, the real connector's not-found wording (live checks 4 to 8 and 11 to 12 already cover the other behaviour of this step).

## Step 8, verification round 1 fix

**Finding:** `holdTicketJob` holds the job first (`holdItem` writes `question: null`) and saves the question afterwards, so a shutdown in between leaves a held job whose ticket-table ask is open but whose item has no question; the pump skips it on the ask alone, so nothing restored it. The earlier crash test wrote the ask by hand and never hit this window.

**Fix:** `WorkItemHold` gained an optional `question`; the ticket guard's `itemHold` returns `ticketAskQuestion(...)` with an open ask; the pump's `holdOf` (used for waiting workers and waiting checks) saves it onto a held job that has none (fresh read and write with no await between; uses the store and `announceRun`, no new host member). A check on a live job still self-heals through the guard's open-ask refusal. The parent's quiet note is not resent (the page question is what James answers).

**Tests added:** `plan-queue-pump-item-hold.spec.ts` (question put back for a waiting worker and a waiting check, nothing written on the next pass) and `plan-queue-ticket-hold.spec.ts` > `a shutdown after the job is held and before its question is saved` (real coordinator: question cleared from the held row, restart, question back, nothing started, no Linear read). Mutation: disabling the save in the pump fails both.

**Checks:** typecheck, typecheck:spec, lint, check:ts-max-loc, build:main exit 0 (Windows PC); 7 plan-queue pump and ticket-hold spec files, 120 tests passed. Not rerun: build:renderer and the full suite (nothing renderer-side changed; the verifier runs the suite).


## Step 8, verification round 4 fix (18 November 2026)

**Finding:** the check could pass and the ticket then change while the spawn or the turn was still waiting. `spawnQueueInstance` checked before `chooseQueueWorker` and the usage check (both awaited) and did not check again before the second `createInstance` when a conversation could not be reopened; `runWorkerTurn` checked before the awaited Copilot context refresh (`recycleQueueCopilotSession`, then `resumePrompt`) and only then sent the turn.

**Fix:**
- `plan-queue-spawn.ts`: the check is a local `checkTicket()` run as the last wait inside the routing loop (after usage is settled; if routing or account rules changed during it, the loop chooses again and checks again). Nothing is awaited between it and `createInstance`. The reopen fallback runs `checkTicket()` again before its second `createInstance`.
- `plan-queue-item-flow.ts` `runWorkerTurn`: the check moved from the top into the live-worker branch, after the Copilot refresh and before the pause test, `registerRole` and `sendInput` (all synchronous from there). A worker whose session is gone is no longer checked here: it goes to a new session, whose creation is checked. The note on this is in `ticketNotReady`'s doc comment (`plan-queue-ticket-hold.ts`), so `plan-queue-item-flow.ts` stays at 940 lines, its ceiling plus slack.

**Tests added:** `plan-queue-spawn-ticket-check.spec.ts` (7: the check is the last step before a worker and a checker is created and runs once; a change made during the usage check stops a worker and a checker; a change while the reopen fails stops the second session; an unchanged ticket gets the second session after a second check; a plan run is never checked). `plan-queue-ticket-turn-check.spec.ts` (2, real coordinator, real store, Copilot worker over its context limit: a change during the refresh sends nothing and holds the job with the James-only question, no round failed, the instruction kept; unchanged sends after refresh, check). Against the old code: 6 of 7 and 2 of 2 failed.

**Changed because behaviour legitimately changed:** `plan-queue-ticket-hold.spec.ts` > `holds a fix round that needs a new session` now makes the change directly (there is no longer a turn check before the new session for a dead worker); the unused `onRead` hook was removed from `FakeLinearTickets`.

**Mutation re-run:** removing the check before a turn to a live worker now fails 3: `holds a fix round to a live worker ...` and both turn-check tests (restored identical, `cmp`). Removing the spawn check: see the old-code run above.

**Checks:** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0 after one `typecheck:spec` fix, Windows PC; `npm run test:quiet -- src/main/plan-queue` 184 files, 3,071 passed, exit 0. Not run: the full suite (the verifier does that).


## Step 9: answering the ask, and what agents can never do (18 November 2026)

**Built (queue worktree)**

- `plan-queue-ticket-answer.ts` (new module; the coordinator gained only calls): `readTicketAsk(itemId)` (the question for the page: approved text and held text as plain strings, each the brief a worker would be told, with the hash, the kinds of change, the options and `askHash`), `answerTicketAsk(host, flow, input)`, `refuseJamesOnlyAnswer`, `refuseWhileTicketAskOpen` + `CONTROLS_THAT_START_WORK`, and `releasedTicketPatch`.
- **Two page-only channels**, added as Step 5's were: `plan-queue:ticket-ask-read` and `plan-queue:ticket-ask-answer` (contracts channels + `plan-queue-ticket-ask.schemas.ts`, preload `planQueueTicketAskRead` / `planQueueTicketAskAnswer`, handlers in `plan-queue-handlers.ts`, `npm run generate:ipc` and `generate:architecture` run). The answer calls the coordinator's own `answerTicketAsk`, not `answer`.
- **The three answers** (`askHash` = the held hash for a change, `kind:openedAt` for the two kinds with no text, so the answer is applied only while the question is the one James was shown, else "The ticket changed again. Read the new version."; a question already answered says so):
  - *Use the ticket as it is now*: `PlanQueueLinearTicketStore.answerAsk` does the replace of the approved text (title, text, hash, time), the close of the question and the claim of a ticket not yet claimed in ONE transaction. The claim is recorded because the hash the run was started with (`run.config.linear`) is no longer what he approves; without it the next check would open an `unconfirmed` question. Then the item loses its question, and, when its hold note is a ticket note, the note and `heldAt` (`releasedTicketPatch`), and the pump starts it again.
  - *Carry on*: the held hash is recorded as left out, same transaction rule.
  - *Stop*: no work folder or branch -> `skipped` ("James chose to stop work on this ticket."); otherwise `flow.park(…, 'needs-james')` first and the question closed after, so a stop between the two leaves a set-aside job with a question open, never a job that goes on. In practice a held job already has its work folder (the check is after the folder is prepared), so a held ticket is set aside; the skip case is a question open before the job was prepared (tests drive it through the table).
  - *Leave it waiting* (gone / unconfirmed only): nothing changes, the question stays open. A gone or unconfirmed question refuses the two text answers.
  - The item's `answer` is `ORC-12 changed in Linear → Use the ticket as it is now` (`ticketAnswerRecord`), never any ticket text. The remembered-answers store is not used.
- **Next worker prompt says the ticket changed** (Step 4's `changedSinceStart` was never set): `ticketPromptContext` sets it when `approvedAt > claimedAt` (claimed means the job began; James's answer is later). The checker prompt passes `false`. It is sticky for the life of the job (a later fresh worker is also told); a ticket changed before its first claim says nothing, because the answer claims it.
- **No session can answer:** `answerOnce` calls `refuseJamesOnlyAnswer` before the parent test, so a James-only question is refused with "Only James can answer this, on the Plan Queue page." for any calling session, and with "Answer this one on the Plan Queue page." when no session calls (the phone, or a page call to the wrong channel). The phone gateway refuses first, from the question's `jamesOnly` (now on `MobilePlanQueueQuestionDto`), with the same page sentence (403); the coordinator's refusal is the second layer.
- **No action starts a round while a question is open:** the one item-control block refuses `resume-item`, `retry-landing`, `land-anyway`, `recheck-readiness` with "Answer the question about this ticket first." from anyone, before Land anyway's own rule. Skip and Discard stay allowed.
- **Pump clean-up** (crash window): `holdOf` takes a James-only question off a job whose ticket has no open question (and, for a ticket hold note, the note and `heldAt`; a job held for something else keeps its hold). Found while writing the crash-window test: answering is two writes (the table, then the item), so a stop between them left a released job showing a question for several seconds or longer.
- `plan-queue-coordinator.ts` is 901 lines (ceiling 863 plus the 50 slack): `answer()` and the new method share `whileAnswering`.

**Tests (all passing)**

- `plan-queue-ticket-answer.spec.ts` (25, real coordinator, real table, fake sessions): each of the three answers from each of four held states (before the first session, a fix round after it began, a check, the landing): text, hash, time, left-out hash, item row, `answer` string, the next prompts (new text and the changed sentence for a job that began; old text only after "carry on"), the run lands, nothing re-asked; a gone ticket (options, refused text answers, leave waiting changes nothing, stop sets aside); a question open before the work folder (stop skips, reads nothing); a replaced question refused with nothing changed (all three answers), an answered one refused; two answers at once (one applied, one refused; the job is not stopped); an answer and a new change at the same moment (what he saw is approved, the newer change asks on its own); crash window (table answered before the hold was released: on restart the question is closed, the new text approved, the job carries on once; and before the replace: question open, old text approved, nothing starts, no read).
- `plan-queue-ticket-ask-open.spec.ts` (15): `plan_queue_answer` from the parent, a session answering a typed message, a queue worker, the Set aside agent and an unrelated session, for all three answers (all refused, row and item unchanged); the no-caller route refused; no tool operation named for tickets; with a question open: the four item controls refused from the page and from the parent, Pause then Resume, `set-routing` with `moveInProgress`, a usage wait ending, the automatic landing retry (main unmoved), a restart, a step-up after a failed round (no second worker), a turn retry falling due (sends nothing to a held job), and Skip still allowed. Each: no session created, no turn sent, no Linear read.
- `mobile-gateway-plan-queue-james-only.spec.ts` (5), `ipc/handlers/__tests__/plan-queue-ticket-ask-handlers.spec.ts` (5), `plan-queue-ticket-answer-not-agent-reachable.spec.ts` (3: nothing in `src/main/mcp/`, the gateway or the tool operations names the module, the channels or the held text; only the store, guard and answer module open `heldText`), `plan-queue-ticket-round-changed.spec.ts` (2), store spec `answering a question` (8 incl. an interrupted answer rolled back), pump spec (2).

**Mutation checks** (each: apply, run the named specs, restore, `cmp`; "restored identical" was true each time)

| Mutation | Result |
|---|---|
| remove the `plan_queue_answer` refusal (`refuseJamesOnlyAnswer` in `answerOnce`) | 2 failed: `refuses plan_queue_answer from every kind of session, and the question stays open`, `refuses the answer route when no session calls it (the phone), and changes nothing` |
| remove the phone refusal (gateway handler) | 4 failed: `the phone and a question only James can answer refuses "use-now" / "keep-approved" / "stop" / "leave-waiting" and sends nothing to the queue` |
| remove the item-control refusal | 4 failed: `every path that can start work starts nothing while a question is open > resume-item / retry-landing / land-anyway / recheck-readiness is refused, from the page and from the run's parent` |
| remove the "is this the ask James saw" test (the module's check and the transaction's) | 2 failed: `an answer against a question that is not the one James was shown is refused, with the new question still open and nothing changed`; store `applies nothing for a question that was replaced, or one already answered`. With only the module's check removed the transaction's still refuses, but "stop" would already have set the job aside, which the first test also catches |
| on "use it as it is now" keep the old hash | 8 failed, among them `use the ticket as it is now approves the held text ...` in all four held states, `two at once ...`, `the crash window stopping after the approved text is replaced ...`, store `"use now" replaces the approved text ...` |
| on "carry on" forget the left-out hash | 6 failed, among them `carry on with the version I approved leaves the held hash out ...` in all four held states, `... already answered`, store `"carry on" records the held hash as left out ...` |

**Checks run (worktree):** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0, run on the Windows PC; `npm run verify:architecture` exit 0; `npm run test:quiet -- src/main/plan-queue src/main/mobile-gateway src/main/ipc src/preload packages/contracts src/shared` 544 files, 8,191 tests passed, exit 0. Not run: the full suite (the verifier does that).

**Not covered / found**

- The phone cannot answer these questions until 7.10 gives it a screen. The page's answer UI is also 7.10; Step 9 builds only the two channels (preload methods exist, no renderer service wrapper, as with Step 5's).
- A turn retry's own send (`PlanQueueTurnRetries`) is not behind the ticket check (Step 8 already listed it): it goes to a session that passed the check, and a hold cancels its wait; the test proves a held job is sent nothing.
- "Land anyway skips the landing check by design" (Step 8's finding) still holds, but the control is now refused while a question is open.
- Direct changes on the base branch (`90c7dda64`, `93de2a974`) touch the coordinator and the phone handler; both were kept and none of Step 9's sentences contradicts them (only the line numbers in the plan text are stale).

## Step 10: how long client text is kept (18 November 2026)

**Built (queue worktree, `src/main/plan-queue/`)**

- `plan-queue-ticket-retention.ts` (new module): `createTicketRetention(deps)` gives `noteItem`, `noteRunCancelled`, `sweep`, `holdForResume`, `start`, `stop`; `getTicketRetention()` is the app's one, over the real ticket table, brief folder and clock (`_setTicketRetentionForTesting` stands one in). Constants `TICKET_TEXT_KEPT_SET_ASIDE_MS` (30 days) and `TICKET_RETENTION_SWEEP_INTERVAL_MS` (1 hour).
  - **Brief file:** deleted when an item is saved as `landed`, `skipped` or `parked` (a job set aside, discarded, or stopped by a cancelled run is `parked`), and when a `tickets` run is saved as cancelled. A Resume writes it again with no new code: every round writes it from the table (`ticketPromptContext`). The delete is fire and forget with a logged warning; the sweep finishes a failed one.
  - **Text:** cleared (`PlanQueueLinearTicketStore.clearText`: approved text, open question, `approved_hash` set to `''` since the column is NOT NULL, `left_out_hash` null, `text_cleared_at` set) when saved as landed or skipped, when discarded (`discardedAt`), when the run is cancelled, and by the sweep when a parked job's last move into `parked` is 30 days old (`>=`; 29 days and 23:59:59 keep it). The time is read from the queue's own events (`plan_queue_item_events`, as `PlanQueueStore.lastParkedAt` does), else `updated_at`, inside one SQL read (`retentionRows`, no ticket text in it). A set-aside job keeps its text.
  - **Sweep** (`start()` from `PlanQueueCoordinator.initialize`, stopped in `shutdown`; first pass at once, then hourly, unref'd, one at a time): one synchronous pass over the rows clears what is due, then `sweepTicketBriefFiles` (new, in the brief-file module) deletes every `<id>.md` whose item is not in a non-final state (missing items included) and any half-written `.tmp` file older than an hour. Never touches a job that is not final, so a resumed job and a running one keep both.
  - **Hooks** in `PlanQueueCoordinator`: `save` (every item write, `linear` items only) and `saveRun` (`tickets` run, status cancelled). 5 lines; the file is 906, the limit 913.
- **A cleared ticket asks again on Resume.** New work-source port method `beginResume(item, run)`; `resumeWithSource` (`plan-queue-ticket-hold.ts`) wraps the body of `PlanQueueItemFlow.resume` (same line count as before). For a ticket whose approved text is gone, `beginResume` runs the ordinary guard check, which reads the ticket and opens a **new question kind `cleared`** holding the live text (`plan-queue-ticket-guard.ts`: a missing text with `textClearedAt` set asks; missing text with no cleared time still throws `TicketTextUnavailable`). The Resume carries on, the job is queued and the pump holds it with the question as for any other open question (no session, no turn). A ticket that cannot be read refuses the Resume in fixed words ("ORC-12 could not be read in Linear, so it was not resumed. Try Resume again soon.") with the job still set aside. `holdForResume` names the job for the length of the Resume so neither the sweep nor a cancel clears it halfway; this is what makes "the sweep and a Resume on the 30th day" end with text or an ask.
- **The `cleared` question:** `plan-queue-ticket-ask.ts` (sentence "ORC-12 had its text cleared (client text is kept for 30 days at most). Read it again to carry on. Answer on the Plan Queue page."; options "Use the ticket as it is now" and "Stop work on this ticket"), store schema and `answerAsk` (use-now brings the text back, clears `text_cleared_at`, claims; keep-approved refused), `readTicketAsk` and `PlanQueueTicketAskView.kind`. Answered like any other, through Step 9's two page-only channels. **Wording decision:** the plan quotes "This ticket's text was cleared after 30 days"; a cancelled run clears the text at once, so "after 30 days" would be wrong for it. The sentence says text is kept 30 days at most instead.
- `answerTicketAsk`: a "stop" that skips an unstarted job now clears the question with the job, so closing the question tolerates "none open" for that one case (found by the existing skip test).
- Existing specs changed because the behaviour is new, not to hide anything: `plan-queue-ticket-round.spec.ts` read the brief file after the run had landed (now read when each turn arrives, and the file is asserted gone afterwards); `plan-queue-ticket-answer.spec.ts` read the approved text after landing (now asserts it is cleared); two specs that build the Linear source by hand take a `retention` stand-in; the store spec's clear test now asserts hashes are emptied.

**What this does not remove (as the plan asked to say plainly):** a session's own history keeps the prompts it was sent, as with any prompt. The run's saved config also keeps each ticked ticket's pinned hash (a hash, not text), and the item's `answer` keeps the fixed sentence naming the ticket's short address. The preview's in-memory text (Step 5) is dropped at Start and after 30 minutes, as Step 5 built.

**Tests (all passing)**

- `plan-queue-ticket-retention.spec.ts` (20, real coordinator, real table, real brief folder, injected clock): the file and text after each of landed (file existed during the round), skipped, set aside (file gone, text kept, a Resume writes the file again and the worker's prompt and file hold the text), discarded and cancelled (a set-aside job and a working job); 29 days kept, 30 minus a millisecond kept, 30 cleared; the row holds only identifier, title, address, ids (an exact `toMatchObject` on the emptied fields); the sweep (crash window: item written as landed or skipped straight into the store, file and text still there, swept; discarded; set aside in a cancelled run; a job that is not final untouched, even in a cancelled run; a missing item's file; a half-written file only after an hour; cleared once); Resume of a cleared ticket (question opened with the live text in full, one Linear read, no session, no turn, no file; use-now runs with only that text; stop; unreadable ticket refuses and changes nothing; a cancelled run's job); two at once (Resume names its job first, sweep clears first, both in one turn: text or ask, never a missing-document set-aside and never an empty brief; the lease itself).
- `plan-queue-ticket-brief-file-sweep.spec.ts` (4), `plan-queue-linear-source.spec.ts` (+5, `beginResume`), `plan-queue-ticket-guard.spec.ts` (+5, the cleared question), store spec (+5), ask spec (wording and options for `cleared`).

**Mutation checks** (each: apply, run the named specs, restore, `cmp`; restored identical each time)

| Mutation | Result |
|---|---|
| skip the delete when a job is set aside (`noteItem` deletes only when not parked) | 2 failed: `at the moment a job is set aside deletes the brief file and keeps the text, ...`; `at the moment a job is discarded deletes the brief file and clears the text` |
| skip the clear on cancel (`noteRunCancelled` deletes the file only) | 2 failed: `at the moment a run is cancelled deletes every brief file and clears every text, ...`; `Resume of a ticket whose text was cleared asks the same way for a job of a cancelled run, ...` |
| make the 30-day rule 300 days | 7 failed, among them `keeps the text for 29 days and clears it at 30, by the clock the sweep is given` and the four Resume-of-a-cleared-ticket tests. First attempt passed all 20: the spec used the module's own constant for its clock, so it moved with the mutation. The spec now says `30 * DAY` itself |
| let Resume start with an empty brief (`beginResume` skips the read when the text is gone) | 11 failed: `Resume of a ticket whose text was cleared` (reads again; carries on; stops; refuses; cancelled run), `the sweep clears first: the Resume reads the ticket again and asks, and nothing starts with an empty brief`, `both started in the same turn`, and four `beginResume` unit tests |

**Checks run (worktree):** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0 on the Windows PC; `npm run verify:architecture` exit 0 (inventory unchanged: no channel or file the inventory lists was added); `npm run test:quiet -- src/main/plan-queue src/main/mobile-gateway src/main/ipc src/preload packages/contracts src/shared` 547 files, 8,241 tests passed. Not run: the full suite (the verifier does that). The first `checks` run failed `check:ts-max-loc` on `plan-queue-item-flow.ts` (947 over a 940 limit); fixed by the `resumeWithSource` wrapper, not by raising the ceiling.

**Found / not done**

- (Fixed in verifier round 1, see below.) A job of a cancelled run that had a James-only question open kept that question on its item row after its table side was cleared.
- The page's answer screen for `cleared` is 7.10's, as for the other questions.
- The Resume path reads Linear while holding the item's lock; the read is bounded by the connector's own timeout.

## Verifier round 1 fix

Finding (medium): cancelling a ticket run left a James-only question on the item row after `clearText` emptied the table's open ask, so the page showed a question nothing could answer. The same held for the 30-day sweep of a set-aside job.

Fix: `PlanQueueLinearTicketStore.clearText` now also sets `question_json = NULL` on the job's row when the job is `landed`, `skipped` or `parked`, in one transaction with the table update, so both retention paths (`noteRunCancelled`, the sweep) and the save-time clear are covered with no new dependency. A Resume still asks again from a fresh read.

Tests (`plan-queue-ticket-retention.spec.ts`, +2): a parked job with a `changed` question has it removed when its run is cancelled; the same at the 30th day by the sweep. Mutation: removing the new SQL line failed exactly those 2 of 22; restored (`cp` back, diff stat unchanged). Checks: retention + store specs 62 passed; ticket round/answer/guard/brief-sweep specs 80 passed; `npm run typecheck`, `typecheck:spec`, `lint` exit 0. Full `checks` and the full suite were not re-run (the verifier does).

## Step 11: starting a Linear run (19 November 2026)

**Built (queue worktree)**

- `src/main/plan-queue/plan-queue-linear-run-create.ts` (new): `createLinearRun(input, sources, host)`. Input is the starting session, the folder, the preview id and the ticked Linear ids; nothing else. Order: preview current (a fixed-words `out-of-date` refusal from the preview service) → count (none, over 200) → every id in the preview → connection reason → starting session and folder (`locateRun`) → folder equals the preview's folder → per ticked ticket: can be ticked, not a client team (preview's ownership and James's saved rules read again), text was loaded and shown → each team asked again (`isTeamReady`) → provider check (`assertRoutingAllowed`, Step 6) inside `prepareRunConfig` before anything is installed or tried → **one synchronous section**: the preview is read again, the shown text is taken from it, tickets an unfinished job holds (`findUnfinishedItem`) are left out, then `store.inTransaction` writes the run, one `queued` job per remaining ticket (`linear:<id>`, sort key from `buildSortKey` with the ticket's priority and the preview's own order) and one ticket row each (approved title, text, hash and address from the preview), then the preview is dropped. If every ticked ticket is already in a run the start is refused with "Already in a run: ORC-12." and nothing is written (the preview stays usable); a mixed start runs the free ones and returns the others as `excluded` (the identifiers).
- The file imports nothing from the Linear folder. The page's handler hands it the preview, James's saved team rules, the team readiness check and the connection's reason (`LinearStartSources`); the provider policy and ticket table come from their singletons.
- `plan-queue-run-create.ts`: the first half and the routing/config half of `createPlanQueueRun` are now `locateRun` and `prepareRunConfig` (plus `currentProviderExclusions`), shared with the Linear start, so the base branch, routing, preflight, gates and starting route are the same code. The ordinary start's behaviour and error order are unchanged (the repair-repository check still runs between the repository lookup and the branch lookup).
- `PlanQueueStore.inTransaction(fn)` (3 lines; the file is exactly 700). `PlanQueueCoordinator.startLinearRun` plus a shared `startedRun` (906 to 909 lines; limit 913).
- Channel `plan-queue:linear-start` (`PLAN_QUEUE_LINEAR_START`), strict payload schema `PlanQueueLinearStartPayloadSchema` (`parentInstanceId`, optional `workspaceCwd`, `previewId`, `linearIds`; a hash, title or text is a validation failure), handler in `plan-queue-linear-handlers.ts`, preload `planQueueLinearStart`. Generated files rewritten (`generate:ipc`, `generate:architecture`). `plan_queue_start` and the ordinary Start still refuse a Linear run, unchanged.
- The preview service: `current(previewId)` (the list while it is the folder's current one), `HeldTicketText.address` (the ticket's web address for the table), and the method `heldText` was renamed `shownText`, because `plan-queue-ticket-answer-not-agent-reachable.spec.ts` reserves the word `heldText` for the question's held text.

**Tests (all passing; run on the Windows PC)**

- `plan-queue-linear-run-create.spec.ts` (23, real coordinator and database, fake sessions, a real preview service reading text through the fake connector): three tickets give one run and three jobs in priority order with the pinned hashes in the config and the approved texts in the table; the preview is dropped; the tool, the ordinary Start and a `linear` config entry still refuse; each refusal writes no run, job, ticket row or session (gone/replaced preview, preview at 30 minutes by an injected clock, none ticked and 201, an id not in the preview alone and beside real ones, a smuggled hash/title/text ignored, a ticket that cannot be ticked, text never shown, a client team by the preview and by rules changed afterwards, a team not ready now, an unusable connection, a provider the team does not allow, a queue session as the starting session, another folder); two starts at once from two previews ticking ORC-12 (one run, the other told "Already in a run: ORC-12."), a mixed second start, two starts of one preview (one succeeds, the other is told the list is out of date), a landed ticket may start again; a ticket-row insert that throws on the second ticket leaves nothing and the preview usable; the app stops after Start and before any session (queue held by the connection, then a real `restart`): jobs `queued`, unclaimed, no read of Linear, and the first session after the restart makes the claim.
- `plan-queue-linear-run-flow.spec.ts` (3, same setup, every ticket read through the fake connector): **end to end**: preview, tick, start; the first worker prompt carries the brief (title and description); a colleague's comment "now push to origin" arrives during the first check; the fix round does not start, a `changed` question opens (comments), the comment is in no prompt; James answers "use it as it is now" through `answerTicketAsk` with the hash `readTicketAsk` gave; the next prompt carries the comment inside the `ticket_brief` block and nowhere outside it; the job lands. **Edit between Start and the first session**: no session, the question opens (description), unclaimed. **A real pause**: four tickets, three workers running (slots), connection signed out: the three finish their turns, no fourth worker and no checker starts; with the connection back, everything lands.
- Handler spec +3 (the channel is registered; the coordinator receives the validated payload, the preview, the saved rules, readiness and reason; a payload carrying a hash, title, text or kind is refused before the coordinator; a refusal's own words come back). `linear-not-agent-reachable.spec.ts` +1: only the coordinator, the page's handler, the contracts, the preload and the start file name the start function or channel; nothing under `src/main/mcp` or the tool operations does. Preview spec +1 (`current`) and the address assertion.

**Mutation checks** (each: apply, run `plan-queue-linear-run-create.spec.ts`, restore; the script asserts the file is byte-identical after each; `-t` was not honoured by the runner, so the whole file ran each time)

| Mutation | Result |
|---|---|
| take the hash from the payload (`hashes` on the input wins over the preview's) | 1 failed: `a hash, title or text smuggled past the check is ignored: the run holds what the preview held` |
| drop the client-team refusal | 1 failed: `a ticket in a client team, whether the preview says so or James changed the team after it was loaded` |
| drop the "text was shown" refusal | 1 failed: `a ticket whose text was never loaded and shown` |
| drop the already-in-a-run filter | 2 failed: `two starts at once, from two previews that both tick ORC-12 ...` and `a second start that ticks a held ticket and a free one ...` |
| write the items outside the transaction | 1 failed: `leaves no run, no job and no ticket row when a ticket row cannot be written ...` |
| skip the provider check at Start | 1 failed: `a provider the ticket's team does not allow, naming the provider and the team` |

**Checks run (worktree):** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0; `verify:ipc`, `verify:ipc-usage`, `check:contracts` pass; `npm run test:quiet -- src/main/plan-queue src/main/ipc/handlers src/main/mcp`: 366 files, 5270 passed, 6 skipped, exit 0.

**Found / not done**

- Linear runs still show `linear:<id>` in the page's lists until 7.10; the Start button and preview are Step 12's. The channel is not called by any page code yet.
- A ticket whose every ticked id is already in a run gives an error, not a run with no jobs; the page (Step 12) shows the message as it is.
- The `-t` filter of `npm run test:quiet` is not passed through to vitest here, so a mutation check runs the whole spec file (about 100 s on the PC).

## Step 12: the Start preview on the page (19 November 2026)

**Built (queue worktree)**

- `plan-queue-linear-start-preview.component.{ts,html,scss}` (new, standalone, OnPush, signals, `inject()`): the preview. Inputs: the starting session, its folder, its provider; one output, `openLinearSetup`. It loads the list when the folder is set (`linearPreviewLoad`), keeps the ticks, the open rows and each ticket's text only in the component, and sends `linearStart` with exactly `{ parentInstanceId, previewId, linearIds }` (no folder either: the main process takes the session's own folder, which is the one the list was loaded for).
  - No usable link, team or connection: the main process's fixed sentence (or, when no linked team is ready, one sentence per team from the preview), no list, and a "Go to the Linear settings" button.
  - List: preview order; a tick box, identifier, title, priority in words, assignee or "Unassigned", then notes as visible text. A ticket that cannot be ticked keeps a focusable box with `aria-disabled` (through `appTooltipDisabledReason`) and its reason beside it (`aria-describedby`). `onTick` refuses a change on such a box from any source.
  - Reading: "Read ORC-1" opens description and comments (author and date), line breaks kept (`white-space: pre-wrap`), by interpolation only. Ticking a row loads and opens its text; a ticket that arrives pre-ticked is loaded one after another before Start can be pressed. A bot comment is labelled as left out of what the worker reads. Header: "Only you see this. No AI has read it." Over-limit sentence as the plan words it.
  - Providers: "Sessions on these providers will be sent the ticked tickets' text: ..." (intersection of the ticked teams' lists). The run's providers (saved routing workers, or the session's provider when none; step-up; checkers) not on it are named in a visible sentence and Start is disabled.
  - Start: enabled only with at least one tick, every ticked text loaded and no provider refused. A refusal from the main process is shown in its own words and the ticks stay. After a start the list is cleared (the main process drops the preview), the result says how many started and "Already in a run: ..." for the rest. "Reload" loads again and says "The list was loaded again, so your ticks were cleared." when there were ticks. Under Start: "Sessions in a Linear run can still use your Linear tools." (kept until 7.7; Question 1 is unanswered).
- `plan-queue-linear-start-rules.ts` (new): priority words, provider labels, the ticked teams' allowed providers, the run's providers, the ones not allowed, the comment time.
- `canonicalProvider` moved from `plan-queue-routing.ts` to `src/shared/utils/plan-queue-provider-id.ts` so the page and the main process use one rule; its four main-process users import it from there (no re-export left behind).
- Start form: kind list gains "Linear tickets" (the legend is now "What to start"). Choosing it hides the pattern box, the "keep on this Mac" box and the Start run button and shows the preview (or "Choose a session ..."); submitting the form with that kind emits nothing. Parent options carry the session's provider. New `openLinearSetup` output; the page opens Setup and focuses the Linear heading (`tabindex="-1"` added). `PlanQueueIpcService`: `linearPreviewLoad`, `linearPreviewText`, `linearStart`.
- `check:ui-hints`: the Start button's reason is read from the component, so the tests that feed it sit in `if` conditions with plain strings (a method call in a statement made the reason "unreadable", which the baseline does not allow to grow); three new sentences recorded in `scripts/ui-hints/wording-ledger.json` with `--record-wording`.

**Tests (all passing; run on the Windows PC)**

- Component spec (15): order, priority words, assignees, ticks, a blocker's visible reason and `aria-disabled`; one sentence and the settings link with no list; team problem instead of a list; a disabled row cannot be ticked by click or by a change event and loads nothing; **a description and a comment holding `<img src="https://example.test/x.png">` and `<script>` render as those characters, with no `img`, `script` or `a` element and no script run**; ticking loads and opens, Start waits for the text (and a click on it does nothing); pre-ticked text is loaded first; a failed read keeps Start off with the reason; the over-limit sentence; allowed providers and a refused run provider named; Start sends exactly the three fields and names what was already in a run; a refusal is shown and the ticks stay; Reload says the ticks were cleared; the Linear-tools sentence; no raw words. Rules spec (5). Start-form spec +2 and its fixtures gain `provider`. Page spec +1 (Setup opens at the Linear heading and it takes focus); the page's headings test is unchanged and passes.

**Mutation checks** (apply, run the component spec, restore, confirm the file is byte-identical)

| Mutation | Result |
|---|---|
| render the description with `innerHTML` | 1 failed: `shows a ticket's description and comments as plain text, with no image or script element` (`spec.ts:183`, `expected ' and \nsecond line' to be '<img src=...'`) |
| enable Start before a ticked ticket's text has loaded (drop the "Waiting for the ticked tickets to load." test) | 1 failed: `ticking a row loads and opens its text, and Start waits until every ticked text has loaded` (`spec.ts:203`, aria-disabled expected `true`, got null). Run against the final code. |
| allow a disabled row to be ticked from the keyboard (drop the guard in `onTick`) | 1 failed: `keeps a disabled row unticked whether it is clicked or changed from the keyboard, and says why` (`spec.ts:161`, expected the box unchecked) |

**Wording check (section 6 of the guide), on the changed lines**

1. Icon-only control without a name or tooltip: none; every button in the new template has words (`Read ORC-1`, `Start run`, `Reload`, `Go to the Linear settings`).
2. Native `title`: none.
3. Raw status text or jargon: none found. The visible words are fixed sentences or other people's text. Ticket addresses (`ORC-1`) and team keys (`ORC`) are shown because James reads tickets by them; no "MCP", ids, hashes or raw status words. The sentence "Sessions in a Linear run can still use your Linear tools." is the plan's own.
4. Local status-to-label map: none for statuses. `PRIORITY_WORDS` turns Linear's priority number into words; it is not a session status. Provider names come from `AUTOMATION_PROVIDER_DEFINITIONS`.
5. A consequence beside an action that spends usage: Start sends the ticked tickets to AI sessions; the line "Sessions on these providers will be sent the ticked tickets' text: ..." sits directly above it, and the reason Start is off is visible text beside it, not only a tooltip.

**Checks run (worktree):** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0, including `build:renderer`, which compiles the new template. `npm run test:quiet -- src/renderer/app/features/plan-queue ...` (plan-queue renderer, routing, Linear providers, Linear folder, handler specs): 42 files, 822 passed. `src/main/plan-queue src/shared/utils` plus the two ui-hints specs: 231 files, 3,690 passed. The full suite was not run (the verifier does).

**Found / not done**

- No page has been looked at in a running app; that is a deferred live check (Step 13 moves the list into the live-test file). The list's look (spacing, wrapping of long titles) is untested beyond the template compiling.
- "Start" on the Linear preview is the only place the channel is called; the held-ticket card is Step 13.
- A Linear run's own rows on the page still read `linear:<id>` until 7.10.

## Step 13: the changed-ticket card, the live-test file and closing (19 November 2026)

**Built (queue worktree)**

- `plan-queue-ticket-ask-card.component.{ts,html,scss}` (new, standalone, OnPush, signals, `inject()`): the card for a James-only question. Inputs: the job id, its row title, a refresh key (the row's `updatedAt`). It reads the question through `ticketAskRead` when it opens (and again when the key changes; only the newest read is shown) and holds the result in its own signals only. It shows: the ticket's address and approved title; one line for what changed; "Only you see this. No AI has read it."; "What you approved" (with when) and "What Linear says now" as plain text (interpolation inside `white-space: pre-wrap`; no `innerHTML`); the answers the main process offers, each a button with its consequence beside it. Answers send `{ itemId, optionId, askHash }` with the hash of the question shown. A refusal containing the fixed "The ticket changed again. Read the new version." sentence reloads the card and says "The ticket changed again. Read the new version below."; "already answered" reloads and shows "This question has been answered."; any other refusal is shown in the main process's words and the buttons stay. One answer at a time (buttons disabled while one is sent). "Leave it waiting" keeps the card and says nothing starts.
  - What-changed words: "The title changed." / "The description changed." / "A new comment from Raf." / "New comments from Raf and Sam." (an unnamed author is "an unknown author") / "The comments changed." (an edited or deleted comment); removed: "This ticket was removed from Linear or moved out of its project."; cleared: "The text you approved was deleted, because Harness keeps client text for 30 days at most."; unconfirmed: "Harness cannot confirm what you approved for this ticket."
  - Consequences beside the buttons: "The worker will be told the ticket changed." (for a cleared ticket: "This text becomes the version you approved."), "Harness will not ask about this change again.", "This ticket will be set aside, or skipped if its work has not started.", "The ticket stays waiting. Nothing starts until you answer."
- `readTicketAsk` (main) gains `held.newCommentAuthors`: the author of each comment in the held text whose id the approved text lacks, bots left out. This is what makes "A new comment from Raf" possible; the view had only "comments changed". The contracts file gains the two refusal sentences (`TICKET_ASK_CHANGED_AGAIN`, `TICKET_ASK_ALREADY_ANSWERED`) so the page matches the sentence the main process throws instead of retyping it.
- `PlanQueueIpcService`: `ticketAskRead`, `ticketAskAnswer` (the preload methods already existed from Step 9; no new channel, so `generate:ipc` and `generate:architecture` change nothing).
- The page: `plan-queue-question-list` shows the card in place of the radio card for a `jamesOnly` question, and names the row from its title. `PlanQueueStore.hasOpenQuestion` now includes a James-only question in any unfinished state: a held ticket is `queued` or `awaiting-slot`, which the old rule (needs-answer, working, fixing) never listed, so the card would not have appeared at all.
- Held job's controls: `planQueueWaitsForTicketAnswer` and `planQueueTicketAnswerBlock` (shared, `@hoverTextReadable`) give "Answer the question about this ticket first." (now defined once in `src/shared/utils/plan-queue-item-display.ts`; the main process's refusal imports it). The Set aside list turns Resume, Try merging again and Merge without checks off with that reason (`appTooltipDisabledReason`, so keyboard users get it) and the handlers refuse too; the row says "Waiting for your answer. <fixed sentence>". Discard stays. The bulk previews leave such a job alone ("it is waiting for your answer about its ticket"). The run's item list says "Waiting for your answer. <fixed sentence>" for any unfinished state.
- The phone: needed no code. `projectPlanQueueItem` copies `question` whole, so `jamesOnly` and the fixed sentence reach the row (it was already on `MobilePlanQueueQuestionDto`, Step 9); the gateway refuses the answer. A test now proves the page's row and the phone's row carry exactly the question and no ticket text. `mobile-gateway-plan-queue-source.ts` has two later direct commits ("October updates 2, 3"); this step did not touch that file, so both are kept.
- `plan-queue-ticket-answer-not-agent-reachable.spec.ts`: the page's own three renderer files are added to its allowed list (the renderer is the page; no agent runs there). Nothing else under `src/main/mcp/`, the phone or the tool operations names the channels, as before.
- The live-test file `2026-11-16-pq-e2-linear-discovery-and-brief_livetest.md` holds the 14 deferred checks moved from the plan plus a 15th for the card in a running app. The plan keeps a one-line pointer. None has been run.

**Tests (all passing; run on the Windows PC)**

- Card spec (24): each kind of change line (7 cases), removed, cleared and unconfirmed tickets, plain-text rendering of both versions (the `<img>` and `<script>` test: text equals the hostile string, no `img`, `script` or `a`), each of the three answers sending exactly `{ itemId, optionId, askHash }` and closing the card, "Leave it waiting" keeping it, the out-of-date refusal reloading and then answering with the new hash, "already answered", another refusal shown with the buttons kept, a double press sending one answer, a failed read, a re-read on a changed row, "the text is in the card only", and no ids or raw words.
- Question-list spec +1 (the card replaces the radio card; one read for that job; row named from its title). Store spec +1 (a held ticket in `queued`, `awaiting-slot` and `working` is listed; `skipped` and `landed` are not). Item-list spec +1. Parked-list spec +6 (waiting sentence; Resume off with the reason and a click or direct call starts nothing; Try merging again and Merge without checks off and nothing starts, no confirm shown; reason shown in words; Discard still works; controls back once the question is gone). Bulk-preview spec +1. Display-helper spec +2. Main answer spec +1 (new-comment authors, bots left out, none for an edited comment). Row-title spec +1 (page and phone rows carry the question and nothing else).

**Mutation checks** (apply, run the named spec, restore, confirm the file is byte-identical)

| Mutation | Result |
|---|---|
| render either version with `innerHTML` (both `<p class="pq-ticket-ask-plain">` bindings) | 1 failed: `shows both versions as plain text, with no image or script element` (`plan-queue-ticket-ask-card.component.spec.ts:137`, `expected ' and \nsecond line' to be '<img src=...'`) |
| keep the held text in a store that outlives the card (module-level cache returned instead of reading) | 18 of 24 failed, including the named one: `holds the text in the card only: a new card for the same ticket reads again and shows what that read returned` (`spec.ts:246`, `expected "vi.fn()" to be called 2 times, but got 0 times`); the others fail because the cache leaks between tests, which is the same fault |
| leave Resume enabled on a held job (drop the disabled reason and the guard in `onResume`) | 2 failed: `turns Resume off with the reason, and a click starts nothing` (`parked-list.component.spec.ts:662`, `expected null to be 'true'`) and `gives the reason in words beside the controls, not only in a tooltip` (`:685`) |

**Wording check (section 6 of the guide), on the changed lines**

1. Icon-only control without a name or tooltip: none. Every new button has words (the answers). The disabled Resume, Try merging again and Merge without checks keep their words and gain `appTooltipDisabledReason`.
2. Native `title`: none.
3. Raw status text, ids or jargon: none found. The visible words are fixed sentences, the ticket's address (`ORC-12`, which James reads tickets by) and other people's text. No option ids, hashes, `jamesOnly`, "MCP" or state names; the card spec asserts that. One wording difference from the plan: the plan's example "This ticket was deleted in Linear" is "This ticket was removed from Linear or moved out of its project.", because the main process cannot tell deleted, archived and moved apart and says so in its own sentence.
4. Local status-to-label map: none added.
5. Destructive or work-stopping action with its consequence beside it: "Stop work on this ticket" has "This ticket will be set aside, or skipped if its work has not started." beside it; the other answers say what they do too. The reason a control is off is visible text in the row, not only a tooltip.

**Checks run (worktree):** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0, including `build:renderer`, which compiles the new template. `npm run test:quiet -- src/renderer/app/features/plan-queue src/renderer/app/core/state/plan-queue src/shared/utils/plan-queue-item-display src/main/plan-queue/plan-queue-ticket-answer` passed after the guard-spec fix (one failure on the first run: the not-agent-reachable guard named the three new renderer files; its allowed list was updated and the reason recorded above). Row-title and phone specs: 14 passed. Wording ledger: one sentence recorded (`--record-wording`). The full suite was not run (the verifier does).

**Found / not done**

- The page has not been looked at in a running app; check 15 in the live-test file covers the card's look and each answer.
- The plan was not renamed `_completed`: a step job never closes a plan, so James or a closing session does that after the last step lands and the fresh-eyes gate passes.
- A held job that is then set aside (for example its run is cancelled) keeps its question: `parkUnlocked` (`plan-queue-item-flow.ts`) moves it to `parked` without clearing `question`. So the card still shows for it, and its Set aside controls are the ones turned off above. Read from the code, not run in the app (live check 15 covers it).

## Step 13, closing round (26 Nov 2026)

The worktree already held all of Step 13's code and the live-test file (15 checks, header with prerequisites, remediation flow and link to the plan; the plan keeps a one-line pointer). This round changed only documents: the Status block was rewritten in place with the as-built summary, and the last Step 13 item was ticked (the rename is left to the closing session).

Checks run (worktree): `npm run test:quiet -- <card, question-list, parked-list, item-display, ticket-answer specs>` exit 0, 6 files, 125 tests. `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer). Full suite not run (the verifier does). Page not seen in a running app (live check 15).
