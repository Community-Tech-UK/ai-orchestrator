# Spare time, stage 2: approve in Linear, Harness builds — implementation plan

**Spec:** [spec](./2026-12-04-spare-time-linear-approval_spec_completed.md) (the source of truth for behaviour; its section 4 is
the acceptance list used at the end of this plan).

## Status

On main: yes (this landing commit)
**Steps 1 to 8 built and checked; Step 9 deliberately not done; Step 10 documents done, closing left to the gate.** 5 December 2026.

- **Done:** team rules, panel, write call, claims and outbox (migration 061), queue reader, pinned ownerless run, outcome
  settling, cut-over and removal of stage 1 (migration 062). `npm run checks` passes. Mutation tables are in the history file.
- **Step 9 not done:** commit e48f36dba (base branch, 4 Dec) refined the automation account tie that Step 9 removes, and a
  change on the base branch must be kept. The tie code stays, unused. Removal is a follow-up that needs James's say-so.
- **Decisions made:** question 2 was built on its recommendation (accept; 7.7 next). A thrown Linear write counts as "maybe
  applied" and is re-checked. A null ticket status id refuses a claim.
- **Live checks:** `2026-12-04-spare-time-linear-approval_plan_livetest.md`.
- **Left:** the fresh-agent gate, then the `_completed` renames.

## In plain English

Today you confirm each spare-time ticket on the Plan Queue page and Harness only writes an answer in Harness. This plan
moves approval to Linear and makes Harness build.

1. **You or Jim approve by moving a ticket to "Ready for Harness".** There is no confirm button. Only people in the
   private team can move tickets, so Harness checks the team: private, you, plus anyone you have named (Jim). If anyone
   else is in it, or Harness cannot read the member list, it takes nothing from that team and says why.
2. **When an account has spare usage, Harness takes the most urgent ready ticket,** freezes its text, moves it to In
   Progress, comments, and starts one normal Plan Queue run on that one account. The run builds, checks and lands the
   work on the branch checked out in the project's folder (a local merge, nothing is pushed).
3. **Harness reports back in Linear:** Ready for QA/Test with a comment when it lands; back to Todo with the reason if
   it is stopped, set aside or the ticket was edited. Done is always your move.
4. **It never moves a ticket a person has moved since.** Every Linear write is saved in Harness first, so a restart
   never posts twice and a missed write is sent later, in order.
5. **The page shows the queue read-only,** with Stop on a running ticket.

## Goal

Build the spec so a fresh checker can judge it against the acceptance criteria below. Own teams only, this Mac only,
nothing pushed.

## Read first

- `AGENTS.md`, `docs/architecture.md`, `docs/testing.md`, `docs/screen-and-wording-guide.md`,
  `docs/prompt-engineering-house-style.md` (only if a step adds prompt text; none should), `docs/angular-conventions.md`,
  `docs/decisions/rejected/`. The "second policy engine or shadow task ledger" entry: the claim table below does not
  schedule or police anything. The Plan Queue still owns the work, its checks and its landing.
- The spec, whole. Then `2026-12-03-spare-weekly-usage_plan_completed.md` for what stage 1 built, and
  `2026-11-16-pq-e2-linear-discovery-and-brief_plan.md` for the ticket table, guard and brief.
- Line numbers below were read on 4 and 5 December 2026 in a tree other sessions were editing. Re-check each.

## Current state and cautions (verified by reading)

- **Linear calls are read-only by construction.** `LINEAR_TOOLS` has nine read tools and
  `callLinearToolOnConnector` rejects any other (`src/main/plan-queue/linear/linear-call.ts:29-39`, check at about
  `:96`). No Linear write exists in `src/main`. The connection check already demands the read-and-write address (the
  `'read-only'` problem sentence in the same file), so a write needs no new connection setup.
- **The "no agent can reach Linear" rule is a scan test** (`src/main/plan-queue/linear/linear-not-agent-reachable.spec.ts`):
  an allow-list of importers, plus "nothing under `src/main/mcp/` names Linear". New files that touch Linear join that
  list on purpose.
- **A run needs an owner session.** `PlanQueueRun.parentInstanceId` is a required string
  (`src/main/plan-queue/plan-queue.types.ts:28`, `packages/contracts/src/schemas/plan-queue.schemas.ts:489`, `:521`).
  `locateRun` throws when the parent session is missing (`plan-queue-run-create.ts:40-56`). The parent tracker already
  copes with a missing owner: `liveParentId` returns undefined, `notify` returns, sessions are created parentless
  (`plan-queue-parent.ts:98-113`).
- **An ownerless run can be taken by any session.** Once the parent is gone, "any session the queue did not spawn may
  adopt or cancel the run" and the Set-aside agent may skip, resume, retry or land any run
  (`plan-queue-control-authority.ts` header, `STRANDED_RESCUE_ACTIONS`, `adopt` branch at about `:85`). That would give
  an AI session control of a spare run.
- **Saved routing beats a per-run choice.** `resolveRunRouting` uses `saved.workers` when any are saved and only then
  `override.workers` (`plan-queue-routing.ts:317`, `:328`). A pin cannot be an override.
- **Queue sessions already never change provider:** workers and checkers are created with `failoverProviders: []`
  (`plan-queue-routing.ts:438`, `:453`), and a route choice's `accountProfileIds` fences the pool to those accounts
  (`plan-queue.schemas.ts:252-265`). So one account is expressible; it just cannot come from the saved settings.
- **Checkers must differ in maker from the worker** (`checkersCanDiffer`, `plan-queue-routing.ts:260-288`). A Claude or
  Codex worker therefore has a checker on a different provider, with its own account and its own weekly usage.
- **Run creation guards:** one active run per ticket is read from `plan_queue_linear_tickets` joined to items, where
  `landed`, `parked`, `skipped` count as finished (`plan-queue-linear-ticket-store.ts:136`, `:270-276`).
  `createLinearRun` writes run, items and ticket rows in one `host.store.inTransaction` with no await inside
  (`plan-queue-linear-run-create.ts:179-192`). The claim table can join that transaction: all Plan Queue tables and the
  stage 1 table are in the one loop-store database (`loop-schema.ts`, `LOOP_MIGRATIONS` at the end; next free version 61;
  the file is 684 of 700 lines, so swap an entry in place, do not add a block).
- **The guard asks, never stops:** on a changed ticket `check` opens an ask and refuses
  (`plan-queue-ticket-guard.ts:150-161`; also `gone` `:129-131` and `cleared` `:133-137`). It checks before a session
  is told, not while one runs.
- **Stopping a run and setting its work aside is one existing control:** `control({ action: 'cancel', runId })` parks
  every started item with its branch kept and skips the rest (`cancelRun`, `plan-queue-coordinator.ts:748-765`). The
  coordinator emits `state-changed` with the run's DTO (`:883`). An item has `landedCommit`, `branchName`, `parkReason`,
  `detail` and `workerReport` (`plan-queue.types.ts:134-160`).
- **Team checks:** `checkTeamFacts` counts every member other than James as a problem, and an unreadable member list is
  `cannot-be-checked` and does NOT block (`linear-team-checks.ts`, the `members` branch). `listMembers` returns null on
  `unexpected-result` (`linear-team-rules.ts:240-252`) and keeps only ids. `PlanQueueLinearTeamSchema` is `.strict()`
  (`plan-queue-linear.schemas.ts:89-122`), so a new field must be optional there. The settings command's write path runs the
  same checks through `plan-queue-checked-saves.ts`, so both new fields get the same checks with no second code path.
- **`readLiveTicket` gives no status or priority** (`linear-ticket-live-read.ts:21-42`), and `get_issue` is called with a
  private field list (`linear-tickets.ts:243-249`). `stateHistory` appears nowhere in `src`. Checked through Harness's
  connector on 4 December 2026: `get_issue` with `fields: ["stateHistory"]` returns
  `[{ state: { id, name, type }, startedAt, endedAt }]`, oldest first, with no person. Take the other argument and
  field names from the connector's own tool list, as pq-e1 did, and record them in the history file.
- **Files at their size limit** (`scripts/check-ts-max-loc.ts`): `loop-schema.ts` 684/700; `automation-runner.ts` 909/910;
  `instance-manager.ts` 2530/2530; `orchestrator-tools-rpc-server.ts` 924/925; `plan-queue-coordinator.ts` and
  `plan-queue-routing.ts`: check before editing. Move something out first. Do not raise a ceiling.
- **Dirty tree:** other sessions have uncommitted edits in `docs/runbooks/AUXILIARY_LOCAL_MODELS.md`, `docs/superpowers/`
  and `src/renderer/app/features/instance-detail/output-stream*`. Leave them alone.
- No ticket text, token or secret in any log line, status field or reason sentence.

## What this plan decides

1. **Where a run is made without a preview.** A new `src/main/plan-queue/plan-queue-spare-time-run.ts` holds
   `createSpareTimeRun`, called only by a new `PlanQueueCoordinator.startSpareTimeRun`, called only by the spare-usage
   service. It shares the refusals and the one-transaction write with `createLinearRun` by extracting those two pieces into
   a small helper both call (rewrite, not a second copy), so one-active-run-per-ticket, team ready now, provider allowed,
   folder is a git branch and a client team is refused all still apply. It has no ticket text of its own: the service reads
   the ticket live and hands it over. Reason: a preview is a page object and must stay page-only. Reachability: the
   existing scan test gets the new files added on purpose, plus a new test that nothing under `src/main/mcp/`,
   `plan-queue-tool-operations.ts` or the tools server names them, and that `plan_queue_start` with `kind: 'tickets'` is
   still refused.
2. **Freezing the text and ask-on-change.** At claim the service reads the ticket with `readLiveTicket`; `createSpareTimeRun`
   inserts that text into `plan_queue_linear_tickets` (`approvedText`, `approvedHash`) and pins the hash in
   `run.config.linear.tickets[].previewHash`, exactly as the page path does, so the brief writer and guard need no new input.
   The run's config gets `linear.spareTime: true` (optional, so old runs load). For a spare run the guard does not open an
   ask: on changed, gone or cleared it calls an injected `onSpareTimeChange(itemId, kind)`, refuses with a fixed sentence and
   opens nothing. The service turns that into cancel plus hand-back with the "changed" comment. The guard only runs before a
   session is told, so the service also re-reads each running ticket on every pass and compares hashes: an edit during a long
   turn is caught within about five minutes (the acceptance needs "the run stops").
3. **The outbox.** Migration 061 creates `spare_time_claims` and `spare_time_outbox`. A claim row (one per Linear id and
   attempt) holds: ids, team, project, priority, provider, account, run and item ids, `state`
   (`running | landed | handed-back`), reason, `last_set_status_id`, times. An outbox row holds: a per-ticket sequence number,
   `op` (`move | comment`), target status id, the status ids the ticket may be in for the move to be allowed, the finished
   comment text (redacted, with a visible `Harness ref: <short id>` line), a fixed fallback comment, `state`
   (`pending | sending | sent | dropped`), attempts, `next_try_at`. Rows are written in the same transaction as the event they
   describe (claim with run creation; landing or hand-back with the claim's new state). A sender sends a ticket's rows in order,
   marks `sending` before the call and `sent` after. Restart: a `sending` move is re-checked against Linear's current status; a
   `sending` comment is looked for by its marker with `list_comments` and only resent when absent. A move runs only when the
   ticket's current status (read just before) is one of the allowed ones; otherwise the sender posts the fallback comment and
   never moves it. Linear unreachable: backoff, later rows for that ticket wait. Comment marker is visible text, not an HTML
   comment, because whether Linear keeps HTML comments is unchecked (programme 7.6 allows this). Reason: the spec records
   before sending; the marker is the only way to make a comment idempotent.
4. **Own teams only, and never Done.** The sender re-reads the saved teams at send time and refuses a row whose team is not
   `own`, and any move whose target is not that team's started, landed or hand-back status id. There is no code path to the
   done status. A client team is therefore never written even if a row were wrongly queued (test).
5. **Account pinning.** A pinned run's routing is built by `resolveRunRouting` from a new `pinned: { provider, accountProfileId }`
   option that replaces saved and per-run workers with one choice `{ provider, accountProfileIds: [id] }` and drops any
   step-up worker (a step-up goes to another provider). `parent` becomes optional in `prepareRunConfig` and `StartingPlace`
   (the pin supplies the worker; `startingSessionRoute` is left unset). `set-routing` is refused for a spare run. Stage 1's stop
   lines stop a running run with `cancel` (set aside, branch kept) and the claim is handed back. The one-account limit applies to
   the worker and its triage, not to checkers (see "Questions for James", 1).
6. **Ownerless run.** The run's `parentInstanceId` is the constant `spare-time` (no such session ever exists), so every
   existing parent code path already treats it as parentless. `authorizePlanQueueControl` refuses every action with a caller
   session id for a run whose config has `linear.spareTime`, adopt, cancel and the Set-aside-agent actions included; only the
   panel (no caller) and the service act. Reason: otherwise a stranded spare run could be adopted by any AI session.
7. **Removing stage 1.** In Step 8, in the same change as the switch-over: delete `spare-time-confirm*`, the token and pending
   map, `spare-time-job*`, the label reader, `spare-time-list*`, `spare-usage-settle*`, `spare-time-ticket-store*`; remove the
   channels, schemas, handlers, preload and renderer for show, confirm and unconfirm; migration 062 drops `spare_time_tickets`
   (it held only James's stage 1 confirmations and answers; stage 1's live checks were never run, so any rows are test rows,
   recorded in the history file). A startup sweep deletes any leftover automation whose action has `accountProfileId` and stops
   its session. Step 9 then removes the automation account tie (`accountTied`, `AutomationAction.accountProfileId`, `stopRun`,
   the tools-server refusal, revival refusals): about 30 files, a pure removal, because nothing sets the tie any more and
   leaving a guard with no user is dead code.
8. **Saved settings.** `readyStatus` and `namedMembers` are optional in the strict schema; absent means none, and they are
   omitted when empty (never stored as `null` or `[]`), so an older Harness reading the same file still accepts it. A test
   loads a fixture saved before the fields existed. No migration. **The spec says `namedMemberIds` "saved with each person's
   name"; an id list cannot hold names, so the field is `namedMembers: { userId, name }[]` (max 10).**
9. **Order of steps:** each step adds code nothing calls yet (or changes a rule in place) until Step 8 switches the app over,
   so the build is green after each. Step 8 is the one large cut-over; its internal order is written out.

## Step 1. Team rules: ready status and named members (M)

**Build** (`packages/contracts/src/schemas/plan-queue-linear.schemas.ts`, `src/main/plan-queue/linear/linear-team-checks.ts`,
`linear-team-rules.ts`, `linear-result-schemas.ts`, `docs/llm/AIO_MCP_CLI_REFERENCE.md`)

- `PlanQueueLinearTeamSchema`: `readyStatus?: PlanQueueLinearStatusSchema`, `namedMembers?: {userId, name}[]` (max 10, unique
  ids, own teams only). `superRefine`: `readyStatus.kind` is `unstarted`, its id differs from `handBackStatus.id`, and a client
  team has neither field.
- `offerTeamStatuses`: also offers `readyStatus` when the team has an unstarted status named "Ready for Harness".
- `checkTeamFacts` (own teams): members other than James and the named ids are a problem, with the sentence
  "1 other person is a member of this team and is not on its list" (or "N other people are ... not on its list"); James must be
  a member; **`facts.members === null` is now a problem** ("Linear did not list this team's members, so it cannot be checked
  who can approve tickets."); a named member who has left is fine. A `ready` check line for the saved ready status, in the
  same style as the other status lines (add the id to `PlanQueueLinearTeamCheckLine`).
- `confirmEntry` confirms the ready status against Linear like the others. `listMembers` keeps each user's name for the panel
  (new `list` result for the renderer in Step 2; no name in any sentence).
- The unreadable-list rule also applies to page-started runs of an own team (the team is simply not ready); say so in the
  history file and the live-test file.

**Tests:** `linear-team-checks.spec.ts`, `linear-team-rules.spec.ts`, schema spec: the spec's acceptance 2 and 3 as checks (a
third member not on the list; `members: null`); named member present, absent, left; ready status wrong kind, same as hand-back,
deleted in Linear, kind changed; a fixture saved before these fields loads and re-saves unchanged; empty fields are omitted on
save; the settings command writes both fields through the same checks (`plan-queue-checked-saves.spec.ts`); client team rejects
both fields.

**Mutation checks:** treat `members: null` as ok; count named members as outsiders; drop the unstarted-kind rule; drop the
differs-from-hand-back rule; store `[]` for empty. A named test fails each time.

Done when: the tests pass; `npm run checks` passes; the history file records the mutation checks and the unreadable-list effect.

## Step 2. Team rules panel: ready status picker and named members (S)

**Build** (`src/renderer/app/features/plan-queue/components/plan-queue-linear-teams-panel.component.{ts,html}`, the IPC
service and preload types for team choices)

- A "Ready for Harness status" picker, defaulting to the offered one; blank means "no spare-time queue for this team".
- A "People who may approve" list: the team's current members as Linear lists them, minus James, each ticked to name them.
  Names are plain interpolated text. Own teams only. Wording per `docs/screen-and-wording-guide.md`.
- A refused save shows the refusal reasons as it does today.

**Tests:** component spec: picker offered and saved; a ticked member is saved with their name; client team shows neither; the
panel's own-teams list; names with markup render as typed. `npm run check:ui-hints`.

Done when: the component tests pass and `npm run checks` passes.

## Step 3. A Linear write call, used only for tickets in own teams (S)

**Build** (`src/main/plan-queue/linear/linear-write.ts`, `linear-call.ts`, `src/main/spare-usage/spare-time-comments.ts`)

- `LINEAR_WRITE_TOOLS = ['save_issue', 'save_comment']` and `callLinearWriteTool`, separate from `LINEAR_TOOLS`, through the
  same connector and address checks, with its own allow-list check. `LINEAR_TOOLS` stays read-only (add `list_comments` use
  only). Update the comment at `linear-call.ts:28`.
- `moveLinearTicket(identifier, statusId)` and `postLinearComment(identifier, body)` over it, with argument names taken from
  the connector's tool list and recorded in the history file. Nothing else calls the write tool.
- `spare-time-comments.ts`: the fixed sentences from the spec's table as functions of Harness-produced fields (account label,
  outcome, commit, branch, the run's own summary, deferred checks, reason), each passed through `secret-redaction.ts`, capped in
  length, with the `Harness ref:` line. No ticket text, no path outside the project.

**Tests (fake connector):** only the two write tools can be called, and only through this file; a read tool cannot be sent
through the write call and a write tool cannot be sent through `callLinearTool`; arguments sent are exactly status id or body;
each comment's wording for each row of the spec's table; a secret-shaped string in a summary is redacted; a long summary is cut.

**Mutation checks:** add a third tool to the write list; let `callLinearTool` accept `save_issue`; skip redaction. A named test
fails each time.

Done when: tests pass; `npm run checks` passes; the scan test lists `linear-write.ts` as an importer on purpose.

## Step 4. Claims and the outbox (M)

**Build** (`src/main/spare-usage/spare-time-claim-migration.ts` for migration 061, `spare-time-claim-store.ts`,
`spare-time-outbox-store.ts`, `spare-time-outbox-sender.ts`, singletons with `_resetForTesting()`; register the migration in
`loop-schema.ts` by adding one entry and moving another migration out if the file would pass 700)

- Tables and rules as in decision 3. Store methods: enqueue rows for the claim, landing and hand-back events (called inside a
  caller's transaction); next sendable row per ticket; mark sending, sent, dropped, backoff.
- The sender takes injected `readTicketStatus`, `moveTicket`, `postComment`, `listComments`, `readTeams`, `now`. It enforces
  decision 4 and the read-before-move rule, and resolves a `sending` row after a restart as in decision 3.

**Tests:** rows come out in order per ticket and tickets do not block each other; crash after `sending` and before `sent`: a
move already applied is not repeated, a comment found by its marker is not repeated, an absent one is sent once (acceptance 7);
a person moved the ticket: the fallback comment is posted and no move is made (acceptance 8); Linear down for an hour: nothing
is lost and rows post in order afterwards; a client team row and a done-status target are refused; a deleted ticket drops the
row; the migration runs on a copy of a real loop-store database in `_scratch/` (read-only source).

**Mutation checks:** send without marking `sending` first; skip the status read; skip the marker search; ignore the team
ownership check; allow any target status. A named test fails each time.

Done when: tests pass; `npm run checks` passes; the migration number is in the history file.

## Step 5. Reading the queue from the ready status (M)

**Build** (`src/main/spare-usage/spare-time-queue.ts`; one new list function and the status fields in
`src/main/plan-queue/linear/linear-tickets.ts` and `linear-ticket-live-read.ts`)

- `listLinearTicketsByTeamStatus(teamId, statusId)`: every page, reusing the file's private field list, page size and counter.
  `LiveTicket` gains `statusId` and `priority`; the guard's fixtures change in the same step.
- Ready-since from `get_issue` `stateHistory` (the latest entry into the ready status), read only for tickets that tie on
  priority. A ticket whose history cannot be read sorts last within its priority, then by number.
- `readSpareQueue()`: own teams with a `readyStatus` that `isTeamReady` says are ready now, the tickets in that status, each
  with its linked folder from `getLinearFolderLinkService().readAll()`. Verdicts: queued, or skipped with a plain reason
  (no linked folder; team not ready, with that team's reasons; client team never listed). Held 15 minutes, `refresh` forces a
  read, refuses with the connection's reason while `reasonToHold()` is not null (as stage 1's reader did).
- Order: Urgent, High, Medium, Low, none; then longest in ready status; then number.

**Tests (fake connector):** the status and team arguments are sent; two pages join; each skip reason; a client team's ticket is
never returned; order for the spec's Urgent-and-Low case (acceptance 4) and a tie broken by ready-since; a third member makes
the team's tickets disappear (acceptance 2); no ticket text in any log line.

**Mutation checks:** include a client team; ignore the ready check; reverse the priority order; ignore ready-since. A named test
fails each time.

Done when: tests pass; `npm run checks` passes.

## Step 6. A spare-time run, pinned to one account and with no owner (M)

**Build** (`src/main/plan-queue/plan-queue-spare-time-run.ts`, `plan-queue-run-create.ts`, `plan-queue-linear-run-create.ts`,
`plan-queue-routing.ts`, `plan-queue-control-authority.ts`, `plan-queue-ticket-guard.ts`, the run-config schema
`packages/contracts/src/schemas/plan-queue-linear-run.schemas.ts`, `plan-queue-coordinator.ts`)

- Extract the shared refusals and the one-transaction write out of `createLinearRun` into a helper both call.
- `createSpareTimeRun({ identifier, linearId, ticket, folder, provider, accountProfileId, claim })`: refuses a client team, a team
  not ready now, an unusable connection, a provider the team does not allow, a folder that is not a git branch, and a ticket an
  unfinished item holds; then, in one transaction with no await, writes the run (`parentInstanceId: 'spare-time'`,
  `config.linear.spareTime: true`, `keepOnThisMac: true`), the one queued item, the ticket row (frozen text and hash), the claim
  row and the claim's outbox rows (Step 4's store; same database, nested transaction).
- `resolveRunRouting`, `prepareRunConfig`, `StartingPlace`: the optional `pinned` and optional `parent` of decision 5.
  `set-routing` refused for a spare run.
- `authorizePlanQueueControl`: decision 6. `createTicketGuard`: the `onSpareTimeChange` path of decision 2; page-started runs keep
  asking.
- `PlanQueueCoordinator.startSpareTimeRun(input)` and `stopSpareTimeRun(runId, reason)` (`control cancel`, actor `spare-time`).
  Make room in the coordinator first if it is at its limit.

**Tests:** a spare run's items start on exactly the one account and provider whatever `planQueueRouting` holds (assert the config
passed to `createInstance`, as stage 1 did, including `failoverProviders: []` and the fence); a saved worker choice and a saved
step-up do not move it; every refusal above, written before anything is stored; a second start for a ticket an unfinished item
holds is refused; a run with no live owner: an agent caller's adopt, cancel, skip, resume, land-anyway, set-routing and
handover are each refused, the panel's still work; on a changed ticket the guard refuses, opens no ask and calls the hook once;
a page-started run's guard still opens its ask; the scan test additions of decision 1; old runs without `spareTime` still load.

**Mutation checks:** let the saved workers win; keep the step-up; drop the account fence; allow an agent's adopt; open an ask for
a spare run; skip the one-active-run check; skip the provider check. A named test fails each time.

Done when: tests pass; `npm run checks` passes; the existing Plan Queue and Linear run specs pass unchanged.

## Step 7. What a run's end means for the ticket (S)

**Build** (`src/main/spare-usage/spare-time-outcome.ts`)

- `outcomeOfSpareRun(run, items)`, pure: `landed` (commit, branch, the worker's own summary and each deferred check from
  `workerReport`; read the type and use what it holds), `set-aside` (reason from `parkReason` and `detail`, in plain words),
  `cancelled`, or still running.
- `settleSpareClaims(deps)`: for each `running` claim, read its run and item; on an outcome, in one transaction set the claim
  `landed` or `handed-back` and enqueue the outbox rows of the spec's table (landed status plus comment; or hand-back status
  plus the reason; or hand-back plus the "changed" comment). A claim whose run has vanished is handed back with a fixed reason.
  Idempotent: a settled claim is never settled again.

**Tests:** each outcome gives exactly the spec's rows (acceptance 6: landed goes to the landed status, never done); settle twice
writes once; vanished run; an item parked by "Pause everything" is not an outcome; no Linear call here (rows only).

**Mutation checks:** settle a still-running claim; enqueue a done-status target; settle twice. A named test fails each time.

Done when: tests pass; `npm run checks` passes.

## Step 8. Cut-over: the service, the page and the removal of stage 1 (L)

One change, in this order inside it: service, singleton and startup sweep; contracts, handlers, preload; renderer; deletions and
migration 062.

**Build**

- `spare-usage-service.ts` and `spare-usage-service-types.ts`: keep the usage readings, James's-own-use stamps and the decision
  pass. Replace the ticket side: the queue is `readSpareQueue`; `MAX_SPARE_JOBS_PER_ACCOUNT` becomes 1; remove
  `MAX_ATTEMPTS_PER_TICKET` and `SPARE_TICKET_MAX_ATTEMPTS` (a hand-back needs a person to approve again, so attempts cannot
  accumulate; the spec's "fails three times" row is folded into the hand-back row). For the top ticket the account's provider
  is allowed for: live read; still ready status, same team, team ready now, project linked, brief not over the limit; otherwise
  skip this pass. Then `startSpareTimeRun`; a refusal is a skip with its reason, nothing written. Each pass also: settles claims
  (Step 7), re-reads running tickets for edits and for a person's move out of the started status (spec 2.5: stop the run,
  set it aside, post the "stopped" comment, never move the ticket), stops claims on an account the decision says to stop (`stopSpareTimeRun`), and
  drains the outbox. A five-minute timer and the existing events drive it; Linear unreachable never holds a run.
- `spare-usage-service-singleton.ts`: real dependencies. Startup sweep as in decision 7; a `running` claim after a restart is left
  alone (the Plan Queue recovers its run); the 30-minute quiet after start already applies.
- `spare-time.channels.ts`, `spare-time.schemas.ts`, `spare-time-handlers.ts`, preload: list (queue, running, landed,
  handed back with reasons), refresh, stop, accounts, changed. Remove show, confirm, unconfirm. Results carry titles only (plain
  text), never the brief.
- Renderer: `spare-time.store.ts` and `plan-queue-spare-time-panel.component.*` rewritten read-only: waiting (position, and why not
  yet), running (account, run link), landed, handed back (reason), Stop on a running row. Accounts page lines: "No approved
  tickets waiting" replaces "No confirmed tickets waiting". No link, image or markup from ticket text.
- Delete the stage 1 files named in decision 7 and their specs; migration 062 drops `spare_time_tickets` (swap the 060 entry's
  slot; keep `loop-schema.ts` within 700).

**Tests:** acceptance 1 end to end with fakes (Linear, usage, coordinator): claim, one run on that account, In Progress and the
start comment queued in the claim's transaction; two ready tickets, Urgent first; one run per account; a third member stops all
new starts; an edit while running stops the run and hands the ticket back with the "changed" comment (acceptance 5); each stop
line cancels and hands back with its reason; a person moving the running ticket to Todo stops the run with a comment and
no Harness move (spec acceptance 12); "Stop" does the same with "Stopped by you"; with every switch off nothing is ever
claimed; paid extra credits on: nothing starts; a ticket whose project has no linked folder is listed with that reason and
skipped; a restart with a running claim starts nothing twice; a leftover tied automation is deleted and its session stopped; the
page has no confirm and no Take back and its Stop sends one channel call; Linear down: no start, status says why; stage 1's
decision, memory and usage specs pass unchanged. The scan test: no agent-reachable route can claim, start or write (acceptance 10).

**Mutation checks:** start without the live re-read; claim a ticket not in the ready status; ignore the stop decision; skip the
edit re-read; ignore a person's move out of In Progress; run two per account; leave the confirm channel registered. A named test fails each time.

Done when: tests pass; `npm run checks`, `npm run test:quiet`, `npm run generate:ipc`, `generate:architecture` (and
`generate:aliases` if a subpath changed), `verify:ipc`, `verify:exports`, `check:contracts`, `verify:architecture` pass.

## Step 9. Remove the automation account tie (M)

**Build:** remove what only stage 1's spare job used: `AutomationAction.accountProfileId`, `accountTied` on `Instance`,
`InstanceCreateConfig` and the saved session state, `automation-account-tied.ts`, `stopRun` on the runner, the restart-retry
and fire exclusions, the IPC and tool refusals, the phone-notice exclusion, `account-tied-revival-refusal.ts` and the
revival, global-pause and provider-limit refusals, the `automation_runner` role for a marked session, the tools-server refusal
and its handed-in check, and the account-change branch of `linear-session-provider-guard.ts` that stage 1 added. Find every
file with `rg -l "accountTied|AccountTied|accountProfileId" src packages` limited to those areas and read each whole. Keep the
Step 8 sweep (it deletes old tied automations once and never needs the type).

**Tests:** every existing automation, orchestration, revival, global-pause and provider-limit spec passes with the tie
tests deleted; an old stored automation action carrying `accountProfileId` still loads (the key is ignored).

**Mutation checks:** none (pure removal); the full suite is the check.

Done when: `npm run checks` and `npm run test:quiet` pass; the files named under "Files at their size limit" are within limit
(the runner and `instance-manager.ts` gain room).

## Step 10. Documents, live-test file and closing (S)

- `docs/architecture.md`: spare-usage section updated in a few lines (queue from Linear, outbox, pinned run).
- Create `2026-12-04-spare-time-linear-approval_plan_livetest.md` with the repository's header block and the checks below.
- Rewrite this Status block and the spec's. A fresh agent that did not write the code reviews the whole change with the
  `task-completion-gate` skill. Only after `VERDICT: PASS`: rename the plan `_completed` and the spec `_spec_completed`, run
  `npm run check:docs-retire`.

Done when: the gate passes and both documents are renamed.

## Questions for James

1. **Checkers use another account's usage. Settled 4 December 2026: accepted as recommended.** The Plan Queue needs a checker from a different maker than the worker, so a spare
   build on a Claude account is checked by Codex or another provider on its own account, outside the spare-usage rules. The
   spec's "stays on exactly one account and provider" holds for the worker only. **Recommended:** accept, with the team's
   provider list (and your never-use list) still limiting where ticket text can go; the alternative is to give checkers the same
   spare-usage rules, which is a bigger change.
2. **An AI session can approve tickets.** The team guard stops other people, not AI sessions: any session with the Linear
   connector can move a ticket to "Ready for Harness" as you (programme step 7.7 is not built). In stage 1 you confirmed in Harness,
   so this is new. **Recommended:** accept for now and build 7.7 next; the alternative is to hold this plan until 7.7. Needed
   before Step 8.

## Acceptance criteria (spec section 4)

1. Steps 5, 6, 8: a ready ticket in a private team of James and a named member is claimed, moved to In Progress with the start
   comment, and one run starts on that account.
2. Steps 1, 5: a third member makes the team not ready; no start; the sentence is the spec's.
3. Step 1: an unreadable member list makes the team not ready.
4. Step 5: Urgent before Low; tie by ready-since.
5. Steps 6, 8: an edit during a run stops it, hands back with the "changed" comment, builds nothing more.
6. Steps 7, 4: a landed run goes to the landed status with a comment naming the commit; never to done.
7. Step 4: a restart between recording and sending sends once.
8. Step 4: a person's move since Harness's last write gives a comment and no move.
9. Steps 4, 5: a client team is never listed or written to.
10. Steps 3, 6, 8: no MCP tool, `aio-mcp` command or session RPC can claim, start or write (scan tests, plus the control
    refusals for agent callers).
11. Step 8: the page has no confirm and shows the queue read-only with Stop.
12. Step 8 (spec acceptance 12): a person moving a running ticket out of In Progress stops the run with a comment and
    no Harness move.
12. Every mutation check named above is recorded with its failing test; no ceiling raised; `npm run checks` and
    `npm run test:quiet` pass.

## Live checks (deferred to the `_livetest.md`; each needs the rebuilt app and real sign-ins)

1. Linear's connector accepts the write tool names and arguments recorded in Step 3; a move and a comment on a test ticket in
   ORC land as expected, and the visible `Harness ref` line is acceptable to read.
2. The `stateHistory` field exists as read in Step 5 and ready-since orders two tickets correctly.
3. Create the "Ready for Harness" status in ORC; the panel offers it; Jim is named; a third member (a test user) turns the team off.
4. A ready ORC ticket with a linked project starts by rule on a switched-on account, runs on that account, lands on a scratch
   repository, and Linear shows In Progress, the start comment, Ready for QA/Test and the landed comment.
5. Edit the ticket mid-run: the run stops within about five minutes, Todo plus the "changed" comment.
6. Move the ticket by hand mid-run: Harness comments and does not move it.
7. Quit Harness mid-write and reopen: one comment, not two. Linear unreachable (network off) then restored: writes arrive in order.
8. A stop line (5-hour window near 90%) and the Stop button each set the run aside and hand the ticket back.
9. Stage 1's own live checks 4, 7, 8 and 9 (original sign-in, own-use hold, restart, a real reset) still hold.
10. The page shows the queue, a running ticket with its account, and no confirm control.

## Not in this plan

- Client-team tickets (7.12); removing Linear tools from sessions (7.7); the `Refs` trailer; running on another computer; a
  retry limit across approvals; resuming a handed-back run from Set aside (it stays an ordinary parked job; resuming it does not
  write to Linear).
- Closing a ticket (Done is a person's move).

## Verification

Targeted tests with `npm run test:quiet -- path/to/file.spec.ts`; then `npm run checks` and `npm run test:quiet`. After channel
changes: `npm run generate:ipc`, `npm run generate:architecture`, then `npm run verify:ipc`, `npm run verify:exports`,
`npm run check:contracts`, `npm run verify:architecture`. A mutation check is: weaken the guard, run the named test, see it
fail, put the guard back, record the test name and failing line.

## Rules for each step job

- Do only the step you were given. Read every file you change whole, with callers and tests, and run the area's tests once first.
- No commit, push, branch, worktree, package install, browser or desktop app. **Do not write to Linear or any outside service**;
  read-only calls to learn tool and argument names, in ORC only, names recorded, never ticket text.
- Never print or store a token. Ticket text in fixtures is invented. Text a user sees follows `docs/screen-and-wording-guide.md`.
- Evidence goes in `2026-12-04-spare-time-linear-approval_plan_history_7f8b16b7853abdd10b99cdd44c6deef22aee01aa689c18b27a20750ffec81baf_completed.md` in the root checkout, not in a managed worktree.

## Checklist

- [x] Step 1: team rules, ready status and named members
- [x] Step 2: team rules panel
- [x] Step 3: Linear write call and comment wording
- [x] Step 4: claims and the outbox
- [x] Step 5: reading the queue from the ready status
- [x] Step 6: a pinned, ownerless spare-time run
- [x] Step 7: what a run's end means for the ticket
- [x] Step 8: cut-over and removal of stage 1
- [ ] Step 9: remove the automation account tie (not done: would undo base-branch commit e48f36dba; see Status)
- [ ] Step 10: documents, live-test file (written), closing (gate and renames are the coordinator's)
