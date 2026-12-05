## Snapshot of 2026-12-04-spare-time-linear-approval_history.md

# Spare time stage 2: evidence history

Active history file (uncommitted). Round evidence only; the plan's Status block points here.

## Linear connector tool and argument names (read from the tool list on 5 December 2026; nothing was called)

- `save_issue`: update with `{ id: <identifier>, state: <status id | name | type> }`. Other arguments exist; Harness sends only `id` and `state`.
- `save_comment`: create with `{ issueId: <identifier>, body: <markdown> }`. Harness sends only those two.
- `list_comments`: `{ issueId, limit (max 250), cursor, orderBy: createdAt | updatedAt }`.
- `get_issue`: `{ id, fields: [...] }`. `fields` accepts `status`, `statusType`, `priority`, `stateHistory`, `team`, `project`, `updatedAt` among others.
- `list_issues`: `{ team, state (type, name or id), fields, limit (max 250), cursor, orderBy }`.

## Direct changes kept (commit e48f36dba and others)

See the report's `stale_plan_text`: Step 9 (remove the automation account tie) contradicts e48f36dba, which refined that tie
code on the base branch a few hours before this plan. The tie code is therefore left in place.

## Step evidence

(filled in below as steps finish)

### Step 1 (team rules)

Mutation checks (weaken, run, see fail, restore):

| Mutation | Failing test | Line |
|---|---|---|
| `members: null` treated as ok | linear-team-checks.spec "is not ready when the connector lists no members" | linear-team-checks.spec.ts:138 |
| named members counted as outsiders | linear-team-checks.spec "does not count a named member as an outsider" | linear-team-checks.spec.ts:179 |
| unstarted-kind rule dropped | plan-queue-linear.schemas.spec "refuses a ready status that is not of the unstarted kind" | plan-queue-linear.schemas.spec.ts:129 |
| differs-from-hand-back rule dropped | plan-queue-linear.schemas.spec "refuses a ready status that is the hand-back status" | plan-queue-linear.schemas.spec.ts:134 |
| `[]` stored for empty namedMembers | linear-team-rules.spec "leaves both fields out when they are empty" | linear-team-rules.spec.ts:331 |

Unreadable-list effect: a team whose member list Linear does not return is now NOT ready, for page-started runs of an own
team as well as spare-time (`isTeamReady`). Existing own teams with a second member are not ready until that person is named.

### Step 3 (Linear write call)

| Mutation | Failing test | Assertion |
|---|---|---|
| third tool added to LINEAR_WRITE_TOOLS | linear-write.spec "the Linear write list holds exactly the two writes" | deep-equal on the list |
| callLinearTool accepts save_issue | linear-write.spec "...refused by the read call"; linear-call.spec "refuses a tool that is not on the closed list" | promise resolved instead of rejecting |
| redaction skipped | spare-time-comments.spec "masks a secret-shaped string in every field that takes text" | not.toContain secret |

Open point: the write result is not parsed, but the shared parser needs structured JSON; a thrown write is treated as
"maybe applied" by the outbox (read-before-move and marker search).

### Step 2 (panel)

No mutation checks named. Component spec 14 tests, handler spec 3 tests; `build:renderer`, `check:ui-hints`, `verify:ipc`, `verify:exports`,
`check:contracts` all exit 0. New channel `plan-queue:linear-team-members`.

### Step 4 (claims and outbox)

Migration number: **061** (`061_spare_time_claims_and_outbox`); `LOOP_SCHEMA_VERSION` is 61. `loop-schema.ts` is 686/700. Migration run on a read-only
copy of the real loop-store database (version 60, 3049 plan-queue items) in `_scratch/`: all 7 migration tests passed with the real copy.

| Mutation | Failing test | Line (spare-time-outbox-sender.spec.ts) |
|---|---|---|
| no markSending before the call | "is marked sending before the Linear call is made" | :92 |
| status read skipped | "a person moved the ticket posts the fallback comment and does not move it" | :185 |
| marker search skipped | "is not repeated when a restart finds a comment marked sending ..." | :123 |
| team ownership ignored | "writes nothing for a client team's ticket" | :283 |
| any target status allowed | "refuses a move to the done status, and to any status that is not ..." | :315 |

### Step 5 (queue from ready status)

Linear's `list_issues` and `get_issue` send no status id; `LiveTicket.statusId` comes from the open entry of `stateHistory` and is null when unreadable
(a null id means "cannot confirm still ready", so no claim).

| Mutation | Failing test | Line (spare-time-queue.spec.ts) |
|---|---|---|
| client teams included | "never returns a client team's ticket ..." | :244 |
| ready check ignored | "does not read the tickets of a team that is not ready ..." | :220 |
| priority reversed | "starts an Urgent ticket before a Low one ..." | :271 |
| ready-since ignored | "puts the ticket that has been ready longest first ..." | :291 |

### Step 6 (pinned, ownerless run)

| Mutation | Failing test (line) |
|---|---|
| saved workers win | plan-queue-routing.spec "keeps the pin over James's saved workers" :247 |
| step-up kept | plan-queue-routing.spec "drops a saved step-up worker" :252 |
| account fence dropped | plan-queue-routing.spec "is exactly the one provider and account" :241 |
| agent's adopt allowed | plan-queue-control-authority.spec "refuses every action that carries a caller session id" :95 |
| ask opened for a spare run | plan-queue-ticket-guard.spec "on a changed ticket refuses with a fixed sentence" :436 |
| one-active-run check skipped | plan-queue-spare-time-run.spec "a ticket an unfinished job already holds" :264 |
| provider check skipped | plan-queue-spare-time-run.spec "a provider the team does not allow" :230 |

Open: a spare run's worker asking a question has no owner to answer it (not changed; follow-up).

### Step 7 (outcome to ticket)

| Mutation | Failing test (line, spare-time-outcome.spec.ts) |
|---|---|
| settle a still-running claim | "leaves a claim whose run is still going alone" :176 |
| done-status target allowed | "never targets the done status" :247 |
| settle twice | "settling twice writes once" :163 |
