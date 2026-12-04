# Use spare weekly usage before it resets, stage 1 — implementation plan

**Spec:** [spec](./2026-12-03-spare-weekly-usage_spec_completed.md)

## Status

**Completed 4 December 2026.** Steps 1 to 12 on `main` (b58d4775d to 9f8a64bce), plus the gate-3 follow-up committed
with this document. Spec: [spec](./2026-12-03-spare-weekly-usage_spec_completed.md).

- **As built:** a pure decision function; a per-account switch (`useSpareUsage`, off by default); jobs tied to one
  account with a stop; a ticket table (migration 060) and Linear reader; confirm and change detection; the prompt, the
  folder and the job; the service; `spare-time:*` channels; the "Spare time" section on the Plan Queue page; the switch
  and status line on Accounts. Stage 1 only: no write to Linear, own teams only, this Mac only. Gate fixes 1 to 7 and
  the gate-3 follow-up: a paused tied job carries on only in its own still-fenced session, otherwise it stops; one
  paused before it had a session is not started and its ticket goes back with no attempt.
- **Verified:** fresh-agent gates 3 (Steps 1 to 12) and 5 (follow-up) returned PASS; `npm run checks` and the full
  suite pass apart from two unrelated timing flakes that pass alone.
- **Deferred:** eleven live checks, in `2026-12-03-spare-weekly-usage_plan_livetest.md`. Not run: they need the rebuilt
  app, real time and James's sign-ins.
- **Follow-ups (not built):** other sessions reading or messaging a spare job (see "Not in this plan"); "Resumed N
  pieces of work" counts a tied run that Resume everything stopped (`global-pause-service.ts` about `:233`).
- **Decisions:** the spec's section 2; both questions for James answered yes on 4 December.
- **Pointers:** evidence and mutation tables: `2026-12-03-spare-weekly-usage_history_completed.md`.

## In plain English

Each Claude and ChatGPT account has a weekly limit, and whatever is unused at the reset is lost. In two and a half
weeks of the usage log, six account-weeks ended with between a third and two thirds unused.

This plan lets Harness spend that on small research jobs:

1. **You keep a list in Linear.** Any ticket with the "Spare time" label, in one of your own teams, is a candidate.
2. **You confirm each one in Harness first.** The Plan Queue page shows the labelled tickets and the exact text an
   AI would be given. Nothing runs, and no AI reads a ticket, until you have confirmed it there.
3. **You switch it on per account.** Settings, Accounts gets one switch per account, off by default.
4. **Harness starts jobs near the reset.** From 36 hours before an account's weekly reset, it keeps some usage back
   for you: a lot at first, shrinking to nothing at the reset, and less when another account still has usage. While
   more than that is left, it runs confirmed tickets on that account, two at a time.
5. **It stays out of the way.** It never moves a job to another account or another provider, stops before an account
   reaches a limit, does nothing while paid extra credits are allowed, and waits while you are using the account.
   A job works alone: no helper agents, no other models, and none of the tools or connectors Harness provides.
6. **A job runs with auto-approve on,** as every unattended job must, on this Mac. "Do not change files" is an
   instruction in its brief, not a lock.
7. **You read the result in Harness.** Posting the result back onto the ticket is stage 2, which needs two Linear
   steps that are not built yet.

## Goal

Build stage 1 of the spec so a fresh checker can judge it against the acceptance criteria below: the per-account
switch, the start and stop rules, jobs tied to one account, the "Spare time" list with confirm, and the result
shown in Harness. No write to Linear anywhere in this plan.

## Read first

- `AGENTS.md`, `docs/architecture.md`, `docs/testing.md`, `docs/screen-and-wording-guide.md`,
  `docs/prompt-engineering-house-style.md`, `docs/angular-conventions.md` and `docs/decisions/rejected/`. Two entries
  there matter: "shared rate-limit pacing gate" in `provider-and-account-policy.md` is a different thing and stays
  rejected; "Second policy engine or shadow task ledger" in `privacy-and-architecture.md` is answered under "What this
  plan decides".
- The spec, whole. Its section 4 is the rule list this plan implements; its rule numbers are used below.
- `2026-11-03-plan-queue-autonomy-and-linear_plan.md`: Decisions 3 to 5, "Linear source" → "Who can give work", and
  "Agents and Linear (Decision 4)". It is marked `Queue: not an item`: **do not edit it.** Steps 7.6 to 7.12 are not
  this plan's work.
- `2026-11-16-pq-e2-linear-discovery-and-brief_plan.md`, Steps 1 to 5 and 8, for the Linear reading code reused here.
- Every line number here was read on 3 December 2026 in a working folder other sessions were editing. Re-check each
  before relying on it. Lines marked (reported) came from a helper's read, not the author's.

## Current state and cautions

Usage readings:

- A reading is a `ProviderQuotaSnapshot` with `windows`. The ones this plan reads, by id: `claude.weekly`,
  `claude.5h`, model-specific `claude.weekly-<model>`
  (`src/main/core/system/provider-quota/claude-usage-endpoint-probe.ts:126-129`, `:251-270`); `codex.weekly` and
  `codex.5h` (`src/main/cli/adapters/codex/account-rate-limits.ts:133-139`). Percent used is `used / limit * 100`.
  There is no ready-made percent field. `claude.credits` is the paid-credits window and is not a weekly window.
- Per account: `getProviderQuotaService().getSnapshot(provider, accountProfileId)` and the `quota-updated` event,
  which fires on every stored reading (`src/main/core/system/provider-quota-service.ts:190-193`, `:428-441`). A
  forced reading for one account: `refresh(provider, accountProfileId, { force: true })` (`:232-236`); for Claude it
  skips the cool-down after a "too many requests" answer (`claude-usage-endpoint-probe.ts:152`). Readings are kept
  in memory only.
- **A failed reading looks like a good one.** When a probe fails after a good reading, the old figures are stored
  and emitted again with `ok: true` and the old `takenAt` (`provider-quota-service.ts:584-590`). A listener cannot
  see the failure, so only `takenAt` says how old the figures are; the time an event arrives says nothing.
- **The original sign-in's reading is the provider-level one.** `providerQuotaKey` maps the id `legacy` to the bare
  provider (`src/shared/types/provider-quota.types.ts:180-181`), so `getSnapshot(provider, 'legacy')` returns it, and
  its `quota-updated` event carries no `accountProfileId`. Per-account polling skips the original sign-in
  (`src/main/providers/account-pool/account-quota-probes.ts:170`); the provider-level probe reads it. **Unverified:**
  when that probe has no figures, the reading comes from the outside usage monitor's file
  (`src/main/core/system/provider-quota/usage-monitor-source.ts:276`), and which account that file describes is
  decided outside this repository. Live check 4 settles it.
- **A reading's `takenAt` does not prove the weekly figure is fresh.** While a session runs, rate-limit headers are
  merged into the stored reading and the whole reading is stamped as new, with `source: 'header'`
  (`src/main/providers/account-pool/account-telemetry-bridge.ts:111-133`). Freshness of the weekly figure must be
  judged on the `takenAt` of the last reading whose `source` is not `header`. Other Codex accounts are read at most
  every 15 minutes (`src/main/providers/account-pool/account-quota-probes.ts:41`).
- **Do not use `quotaEvidenceFromSnapshot` for this feature** (`account-quota-evidence.ts:35-41`): this plan needs
  the main weekly window's reset time by id, which that function does not promise.

Accounts:

- Account records are `ProviderAccountProfile` (`src/shared/types/provider-account.types.ts`), stored in the settings
  key `providerAccountProfiles`. Every write re-validates the whole array against a `.strict()` schema
  (`packages/contracts/src/schemas/provider-account.schemas.ts:48-74`). A new field must be optional and in that
  schema, or every later save of any account fails. An older build of Harness reading the same settings file would
  then refuse to save accounts while any record carries the field, so switching off removes the field.
- The original sign-in is an ordinary record with `id: 'legacy'`, once per provider. **Profile ids are not unique
  across providers:** key every map and row by provider and id together.
- A session is tied to accounts by `allowedAccountProfileIds` on `createInstance`
  (`src/shared/types/instance.types.ts:580`, `:776`; used at
  `src/main/instance/lifecycle/instance-spawn-preflight-chain.ts:170` and `default-computer-placement.ts:111`). That
  list does not stop a move to another **provider**: `failoverProviders` is seeded from the global default unless
  the caller passes its own list (`src/main/instance/lifecycle/instance-create-builder.ts:130-131`).
- A tied session whose account is spent or parked is **not** refused: it is routed to that account anyway and its
  turn waits for the reset (reported: `provider-account-routing-service.ts:463-469`). So this feature must not start
  a job there in the first place, and must stop one that gets there.
- The paid-credit stop for sessions is `src/main/instance/instance-usage-overage-wiring.ts`. It is off when the
  setting `sessionAllowProviderOverage` is on (default off, `src/shared/types/settings-defaults.ts:275`).
- Trial leases change an account's "Automatic use" for a while and put it back
  (`src/main/providers/account-pool/account-trial-lease-service.ts:193`, `:477`). Nothing in this plan may write
  "Automatic use" or switch itself off in reaction to it.
- There is no "last message from James" field. `instance:input-started` is emitted on every send with
  `autoContinuation` true for automatic sends (`src/main/instance/instance-manager.ts:1519-1522`). The rule for
  "this session is unattended work" already exists as `isMachineCapture`
  (`src/main/observation/observation-ingestor.ts:278-292`): certain metadata keys, or an `accountRouteOrigin` that is
  not `interactive`, on the session or any parent. It is private and also uses an injected `isMachineSession`
  check (`:50`, `:61`, `:285`). **The first message of a new session does not emit that event:** it travels as
  `initialPrompt` (`src/main/ipc/handlers/instance-create-with-message.ts:71`) and is sent by
  `src/main/instance/lifecycle/initial-prompt-dispatch.ts:29`.
- **A session can start other work.** Its commands are judged by role at
  `src/main/orchestration/orchestration-handler.ts:392`; a session with no parent is a `parent_orchestrator`, which
  may start helper agents, ask other models and create automations
  (`src/main/orchestration/role-capability-policy.ts:21-37`, `:252-254`). A helper inherits none of its parent's
  account, provider or computer limits (`src/main/instance/instance-manager.ts:2341-2353`). The `automation_runner`
  role (`role-capability-policy.ts:112-128`) may do none of those things, but nothing gives a session that role
  today, and the command context holds no session details to decide it from: only the session id, folder, parent
  and children (`src/main/orchestration/orchestration-handler.types.ts:30-35`).
- **The Harness tools server is a second way in** (`src/main/mcp/orchestrator-tools-rpc-server.ts`, `handleRequest`
  at `:370`). Through it a session can start loops (`:412-415`) and Plan Queue runs (`:417-418`), run work on
  another computer, message any other session, change, postpone or delete scheduled jobs, change settings and use
  every connector James has set up, Linear and Microsoft 365 included: each connector tool call passes through
  `connectors.before_tool_call` on this server (`src/main/mcp/connector-forwarder.ts:74`). One existing line there
  already limits a scheduled loop's session to a single method (`:377`).
- **Session metadata is lost when a session is put to sleep or revived.** Only fields copied by name survive
  (`src/main/session/session-continuity-instance-state.ts:73-91`); `allowedAccountProfileIds` is one of them. Waking
  reuses the same session object (`src/main/instance/instance-lifecycle.ts:2107-2108`). **Crash recovery and revival
  do not:** they build a new session through `createInstance` from two configs in `continuity-revival.ts`
  (`:336-356`, `:445-462`), and neither passes `allowedAccountProfileIds`, `accountRouteOrigin` or
  `failoverProviders`. A recovered session would be ordinary interactive work on the global provider list.
- A session that works Linear tickets for the Plan Queue already has its provider fixed, by
  `assertLinearSessionKeepsProvider` in `src/main/instance/lifecycle/linear-session-provider-guard.ts` (22 lines),
  called from `runtime-reconciler.ts:148` and `instance-lifecycle.ts:645`. Both callers only call it when the
  provider changes, so it never sees an account-only change. It reads session metadata, so it has the weakness in
  the point above; that is the Plan Queue's to fix, not this plan's. Report it in the history file.

Running a job:

- The automation runner is the engine. `fire(automationId, options)`
  (`src/main/automations/automation-runner.ts:200-254`) checks "Pause everything" and the workload slider, records
  the run, and `dispatchRunOnce` creates the session (`:416-446`). Today it passes no account. A fire can come back
  `started`, `queued` or `skipped`.
- `getAutomationStore().create(input, nextFireAt)` with `nextFireAt` null makes an automation the scheduler never
  picks up (`src/main/automations/automation-store.ts:74`, `:253`). The provider-limit resume is **not** a model for
  this: it schedules a real fire time.
- **After a restart, an interrupted one-time job is retried automatically** when `unchangedRestartJob` says its
  settings are unchanged (`src/main/automations/automation-restart-retry.ts:11-19`, `:35-41`). A spare job must not
  be: the start rules have to be judged again.
- A run's end is announced on `getAutomationEvents()` as `automation:run-terminal`. The run row then holds
  `outputSummary` (first 4,000 characters) and `outputFullRef`, the path of a JSON file
  `<userData>/automation-run-output/<runId>.json` holding `lastAssistantOutput` and `events`
  (`src/main/automations/automation-runner-helpers.ts:45-60`).
- Deleting an automation deletes its run rows too (reported: `rlm-migrations-081-085.ts:69`). The page's delete does
  four things in order: `store.delete`, `runner.untrackInstances`, `scheduler.deactivate`, `emitChanged` deleted
  (`src/main/ipc/handlers/automation-handlers.ts:125-128`). `handleTerminalRun` goes on using the automation after it
  emits the event. **Never delete an automation inside the event listener.** `untrackInstances` only forgets the
  session (`automation-runner.ts:278-289`): deleting an automation mid-run leaves its session running with no time,
  token or stop-line limit.
- Stopping one run and its session: `AutomationRunLimits.stopWith(instanceId, reason)`
  (`src/main/automations/automation-run-limits.ts:131-144`). It needs a tracked session. A run still being
  dispatched has none; the dispatch deadline ends such a run directly (`automation-runner.ts:142-147`). A run held by
  "Pause everything" has a session but no tracking (`:292-299`). `limits` is private on the runner; there is no
  public stop. `cancelRunForGlobalPause` leaves the session running, so it is not the one to use.
- A run that has "started" can wait up to 90 minutes for the network before it gets a session
  (`src/main/automations/automation-network-gate.ts:78-103`).
- The provider an automation asks for is not always the one it gets: a missing CLI falls back
  (`src/main/cli/adapters/adapter-factory.ts:176`). `resolveCliType(provider, defaultCli)` gives the real answer, as
  `src/main/automations/automation-account-rules.ts:36-39` uses it. `resolveAutomationSpawnTarget` does not.
- A failed run pushes a notice to the phone (`src/main/mobile-gateway/mobile-gateway-automation-handlers.ts:108-116`).
- **Files at their size limit** (`scripts/check-ts-max-loc.ts`): `automation-runner.ts` 909 of 910;
  `src/main/orchestration/loop-schema.ts` 700 of 700; `src/main/app/late-runtime-initialization-steps.ts` 697 of 700;
  `src/main/instance/instance-orchestration.ts` 1151 of 1155; `src/main/instance/lifecycle/runtime-reconciler.ts` 895
  of 896; `src/main/instance/instance-manager.ts` 2530 of 2530; `src/main/mcp/orchestrator-tools-rpc-server.ts` 924
  of 925. Move something out before adding to one, or change lines in place. Do not raise a ceiling.
- Run rows accept a fixed list of "started by" values. Use the existing `providerRuntime`. Do not add a value.
- Every unattended run defaults to 90 minutes and 100 million processed tokens for a one-time job.
- An unattended session without auto-approve stops at its first permission question, and a contained Codex run has
  no network. So a spare job runs with `yoloMode: true` and the standard profile.

Linear (all reads; built by pq-e1 and pq-e2, live checks not yet run):

- `callLinearTool` is the only way to Linear and allows reads only (`src/main/plan-queue/linear/linear-call.ts:29-39`).
  `list_issues` is in its list. Linear's own `list_issues` also takes `label`, `team` and `state` (seen in the
  connector's tool description on 3 December).
- `src/main/plan-queue/linear/linear-tickets.ts` (282 lines) keeps its field list, page size and result mapper
  private (`:28-48`, `:237`), and the result schema requires the `fields` argument. A new list read belongs inside
  that file.
- `readLiveTicket(identifier)` takes the short identifier (`ORC-12`) and returns the title, the approved-text
  record, its hash, team and project (`src/main/plan-queue/linear/linear-ticket-live-read.ts:21-42`). It does not
  return the ticket's priority as a field of its own; the list row has it.
- `buildTicketBrief({ identifier, title, text })` is pure. Its output holds more than the description: priority,
  project name, labels, people's comments with authors and dates, related tickets and attachment names; comments
  from bots are left out (`src/main/plan-queue/plan-queue-ticket-brief.ts:63-82`). `briefAsBlockText` and
  `isBriefOverLimit` are beside it (`:88-93`).
- Team rules: a saved row per team with `ownership: 'own' | 'client'` and a provider list.
  `isProviderAllowedForTeam(team, provider)` says whether a provider may be sent a team's ticket text; a "ready" team
  only proves the list is not empty (`src/main/plan-queue/linear/linear-team-checks.ts:116-132`). Readiness is not a
  stored field: it is an async live read, `getLinearTeamRuleService().isTeamReady(teamId)`
  (`linear-team-rules.ts:178`).
- The existing ticket table is tied to Plan Queue items by a foreign key (`plan_queue_linear_tickets`, reported:
  `src/main/plan-queue/plan-queue-migrations.ts:78-100`). It cannot hold a ticket that is not a queue item.
- `HARNESS_LABEL_NAME` is hard-wired (`linear/linear-discovery.ts:12`). Leave it alone.
- On the page, other people's text is shown as plain interpolated text, with no `innerHTML`, markdown, image or link
  made from it (reported: `plan-queue-linear-start-preview.component.html:69`, `:79`). Do the same.

Cautions:

- **Another session has uncommitted edits in the account-pool files today:** `provider-account-selector.ts`,
  `provider-account-routing-service.ts`, `provider-account-binding-service.ts`, `account-failover-coordinator.ts`,
  `src/shared/types/provider-account.types.ts`, and two new files. Check `git status` in the root checkout before
  Step 2. If they are still uncommitted, say so in the history file and keep Step 2's edit to
  `provider-account.types.ts` to the one new field, so the two changes merge cleanly.
- This feature starts unattended work on its own, with auto-approve on. Every guard below (switch off, confirm
  first, one account, one provider, stop lines, own teams only) has a test and a mutation check.
- No ticket text in any log line, error message or status field.

## What this plan decides

- **Names.** Code lives in a new folder `src/main/spare-usage/`. On screen the list is "Spare time" (the label's
  name) and the account switch is "Use what's left before the weekly reset".
- **Usage left** is 100 minus the highest percent used of any of the account's weekly windows (`<provider>.weekly`
  and every `<provider>.weekly-…`). The job's model is the provider's default, which is not known when the decision
  is made, so the cautious figure is used. The reset time is the main weekly window's.
- **One table,** `spare_time_tickets`, in the loop-store database. It records what James confirmed and what became
  of it. This is not the rejected "shadow task ledger": the running work is still owned by the automation runner,
  with its limits, pause and workload checks, and no second scheduler or policy is added. The existing ticket table
  cannot be used because it is tied to Plan Queue items.
- **Each job is a one-time automation** made from the confirmed brief and deleted after its result is recorded. While
  it runs it shows on the Automations page and the phone like any other job; it cannot be edited or run by hand.
- **The account tie is a field on the automation's action,** `accountProfileId`, set only by main-process code. It
  is not added to the IPC or tool schemas, so no page and no agent can set it.
- **Jobs run on this Mac only in stage 1.** Whether the one-account tie holds on a worker computer could not be
  checked: `src/worker-agent/worker-account-route.ts` is being edited by another session.
- **A spare job's session is fenced.** It is marked by a field on the session, `accountTied`, which is saved and
  restored with it. A marked session cannot start helper agents, ask other models or create automations (it is
  judged as an `automation_runner`), is refused every method on the Harness tools server, and cannot have its
  provider or account changed by hand. Without this a helper, a loop or a message to another session could carry
  the ticket text to any provider, account or computer. A side effect James should know: the job cannot use the
  connectors Harness provides, Linear and Microsoft 365 included. The browser, desktop and code-search tool servers
  are separate and unchanged.
- **Only Harness ends a spare job's automation.** The Automations page and the automation tool cannot edit, run or
  delete it. James stops a job from the "Spare time" list.
- **The switch can always be set.** When it is on and something else blocks it, the status line says what. Nothing
  switches it off automatically.
- **The numbers are constants** in one file, not settings: 36 hours, 2 and 1 points an hour, 20% and 70% for
  "another account has usage", 70% and 90% for the 5-hour window, 98% for the week, 30 minutes before the reset,
  15 minutes for a fresh reading (30 for the other account's, which only picks the rate), 30 minutes of your own
  use, two jobs per account, three attempts per ticket, one forced reading per account in five minutes.

## Step 1. The decision, as one pure function (M)

**Build** (`src/main/spare-usage/spare-usage-decision.ts`, with the constants in `spare-usage-constants.ts`)

- `readSpareUsageWindows(snapshot)`: from a `ProviderQuotaSnapshot`, the highest percent used of the weekly windows
  (ids `<provider>.weekly` and `<provider>.weekly-…`), the `resetsAt` of `<provider>.weekly`, and the percent used of
  `<provider>.5h` (null when absent). Returns null when the snapshot is not `ok`, has no `<provider>.weekly` window,
  or that window has no `resetsAt`.
- `decideSpareUsage(input, now)` where the input is, for one account: switched on; allowed for automatic work
  (enabled, "Automatic use" is "Allowed", not on the never-use list); whether paid extra credits are allowed in
  settings; the windows above and when the weekly figure was last really read; when James last used the account (or
  "now"); how many spare jobs it is running; and whether another account of the same provider has usage.
- It returns: whether a new job may start; one reason code when it may not (`off`, `account-not-allowed`,
  `paid-credits-on`, `no-reading`, `stale-reading`, `outside-window`, `kept-back`, `in-use`, `five-hour-full`,
  `week-full`, `too-close-to-reset`, `at-capacity`); the amount kept back; the usage left; the time the 36-hour
  window opens; an estimate of when a job could start if nothing changes; and whether running jobs must stop
  (`five-hour` at 90% or more, `week` at 98% or more, `paid-credits` when paid extra credits are allowed).
- The start rule is spec rule 4: hours to reset at most 36; kept back is hours × 2, or hours × 1 when another
  account has usage; start only when usage left is more than the amount kept back.
- `accountHasUsageToFallBackOn(windows, weeklyReadAt, now)`: weekly figure read in the last 30 minutes, at least 20%
  of the week left, 5-hour window under 70% or absent.

**Tests**

- Every row of the table in spec rule 4, both columns, just above and just below the line.
- The six leftovers in the spec's section 1 (34, 37, 42, 49, 67 and 69% left): the hour each first qualifies, with
  and without another account.
- Each reason code, alone. A weekly figure read 16 minutes ago is `stale-reading`. A missing 5-hour window is not a
  refusal.
- The stop decision at 89.9 and 90 (5-hour), 97.9 and 98 (week).
- Weekly 40 used and a model-specific weekly window 95 used gives 5 left.
- After the reset (`resetsAt` 167 hours away): `outside-window`.
- Paid extra credits allowed: `paid-credits-on`, whatever the readings say, and running jobs must stop.

**Mutation checks:** drop the switch check; drop the 36-hour bound; start when left equals kept back; ignore the
model-specific windows; ignore the paid-credits input. A named test fails each time.

Done when:

- [x] Both files exist, with no import from Electron, the database or Linear.
- [x] The tests above pass, and the five mutation checks are recorded in the history file.

## Step 2. The per-account switch (S)

**Build**

- Add `useSpareUsage?: boolean` to `ProviderAccountProfile` and to `ProviderAccountProfileSchema`, optional. Absent
  means off. Switching off removes the field; it is never stored as `false`. No settings migration.
- `UpdateProviderAccountInput` and `updateProfile` accept it (reported: `provider-account-store.ts:108-119`, `:267`).
- `ProviderAccountUpdatePayloadSchema` accepts it **and its "at least one field" check counts it**
  (`provider-account.schemas.ts:218-244`). The handler's "is there anything to update" condition counts it and passes
  it through (`src/main/ipc/handlers/provider-account-handlers.ts:233-242`), `toSafeProfile` returns it, the preload
  input type carries it (`src/preload/domains/provider-account.preload.ts:41-53`), and so do the renderer's
  `ProviderAccountView` and `update` (`src/renderer/app/core/services/ipc/provider-account-ipc.service.ts`).
- No refusal and no automatic switch-off. An account that is not allowed for automatic work simply never passes
  Step 1.

**Tests**

- An existing settings file with no such field loads, and saving any account still works.
- The switch saves and reads back for a pooled account and for the original sign-in (`legacy`).
- An update carrying only `useSpareUsage` passes the payload schema and reaches the store.
- Switching off leaves no `useSpareUsage` key in the stored record.

**Mutation checks:** make the schema field required (the "existing file still saves" test fails); leave the field
out of the "at least one field" check (the "only this field" test fails).

Done when:

- [x] The field round-trips from the Accounts page's IPC to the settings file and back, with tests.
- [x] `git status` for the account-pool files was checked and the result is in the history file.

## Step 3. A job tied to one account, and a way to stop it (M)

**Build** (`src/main/automations/`, plus four small edits outside it, named below)

- Make room first: move one self-contained piece of `automation-runner.ts` into a helper file with no behaviour
  change, as the earlier splits did (`automation-runner-terminal.ts`, `-helpers.ts`, `-reconcile.ts`). Put the new
  logic below in a helper file too, so the runner gains only calls. Do not raise the ceiling.
- `AutomationAction` gains `accountProfileId?: string` with a comment saying only main-process code sets it. Do
  **not** add it to `packages/contracts/src/schemas/automation.schemas.ts` or to the automation tool's arguments.
- When it is set, `dispatchRunOnce`:
  - first resolves the provider the session would really get, with `resolveCliType(provider, defaultCli)`. If that
    is not the action's own provider, the run fails with a plain reason and no session is created;
  - passes to `createInstance`: `allowedAccountProfileIds: [accountProfileId]`, `failoverProviders: []`,
    `accountRouteOrigin: 'automation'` and `accountTied: true`.
- `automationPrefersOtherComputer` returns false for an action with `accountProfileId`
  (`src/main/automations/automation-computer-preference.ts:61-64`), so the job stays on this Mac.
- `fire()` takes an optional `maxAttempts` and uses it in place of `this.maxRetryAttempts` (`:220`). For an
  automation with `accountProfileId`, a fire whose trigger is not `providerRuntime` is skipped with "This job is
  run by Harness".
- A public `stopRun(runId, reason): boolean` on the runner, covering three cases of a running run: a tracked
  session goes through `limits.stopWith`; a run with no session yet is ended directly as failed and not retryable,
  the way the dispatch deadline does it (`:142-147`); a run held by "Pause everything", which has a session but no
  tracking, is ended the same way and its recorded session is stopped. Returns false when the run is not running.
- `unchangedRestartJob` returns false when the run's snapshot has `accountProfileId`, so a restart never retries a
  spare job by itself.
- The IPC and tool paths refuse to update, postpone **or delete** an automation whose action has
  `accountProfileId` (`src/main/ipc/handlers/automation-handlers.ts:81-128`; the tool's update, delete and postpone,
  `src/main/automations/automation-tool-impl.ts:506-516`): "This job is run by Harness. Stop it from the Spare time
  list on the Plan Queue page."
- The phone's failed-run notice is not sent for a run whose automation has `accountProfileId`. Its listener gets
  ids only (`mobile-gateway-automation-handlers.ts:108`), so it looks the automation up.
- **Session fence, outside this folder.**
  - `InstanceCreateConfig` and `Instance` gain `accountTied?: boolean`, set by the dispatch above. It is copied by
    name into the saved session state beside `allowedAccountProfileIds` (`session-continuity-instance-state.ts:86`,
    and the `SessionState` type at `src/main/session/session-continuity.types.ts:177`).
  - **A spare job's session is never rebuilt.** Both configs in `continuity-revival.ts` refuse to recover or revive
    a session whose saved state has `accountTied`. Its job is over; the ticket goes back on the list through Step 8.
  - Commands: a marked session is judged as an `automation_runner` (`orchestration-handler.ts:392`). The command
    context has to learn the mark, which means threading it through where the context is made:
    `orchestration-handler.types.ts:30-35`, `orchestration-handler.ts:149`, `instance-orchestration.ts:145-146`,
    `instance-manager.ts:627` (change the line in place), `instance-lifecycle.types.ts:96`,
    `instance-lifecycle.ts:1416`, and `inferRoleFromContext` itself, which takes only the parent today
    (`role-capability-policy.ts:252`).
  - Harness tools server: one check in `handleRequest`, beside the existing one at `:377`, refuses every method for
    a marked session with "This job cannot use Harness tools." No allow-list. The server has no session lookup of
    its own: add a handed-in check beside `isKnownLocalInstance`, supplied where that one is
    (`src/main/app/orchestrator-tools-step.ts:178-184`). Make room in the server file first.
  - A change of provider or account by hand is refused. The guard in `linear-session-provider-guard.ts` is told
    what changed, and both callers change their one line in place so they also call it for an account-only change
    (`runtime-reconciler.ts:148`, `instance-lifecycle.ts:645`). A Plan Queue ticket session keeps today's behaviour:
    provider fixed, account switch allowed.

**Tests**

- A fired automation with `accountProfileId` calls `createInstance` with exactly that one allowed account, an empty
  other-provider list, the automation origin and `accountTied`. Assert on the config passed: an empty list is not stored
  on the session afterwards (`instance-create-builder.ts:130`).
- A run whose provider would fall back to another CLI fails and creates no session.
- With "prefer other computers" on, and with "Use this Mac" off, a tied job still asks for no other computer.
- An automation created or updated through the IPC or the tool cannot carry `accountProfileId`; updating,
  postponing or deleting a tied one is refused; "Run now" on a tied one is skipped.
- `stopRun` in each of its three cases ends the run as failed with the reason, leaves no live session, and
  schedules no retry.
- `maxAttempts: 1` means a failed dispatch is not retried.
- A tied job interrupted by a restart is marked failed and gets no retry time; an untied one still does.
- An automation created with `nextFireAt` null, a far-future one-time `runAt` and `missedRunPolicy: 'skip'` is fired
  by neither the scheduler nor the catch-up sweep.
- A failed tied run sends no phone notice; a failed ordinary run still does.
- A marked session's `spawn_child`, `consensus_query` and `create_automation` commands are refused; an ordinary
  session's still work.
- On the tools server a marked session is refused, by name: a loop start, a Plan Queue start, `run_on_node`,
  `send_session_message`, `postpone_automation`, a settings change and `connectors.before_tool_call`. An ordinary
  session's still work.
- The mark survives the session being put to sleep and woken: it is still fenced afterwards.
- Crash recovery and revival each refuse a session whose saved state has `accountTied`; an ordinary session is
  still recovered.
- A marked session's provider change and account change are refused. A Plan Queue ticket session's provider change
  is still refused and its account change still allowed. An ordinary session's both still work.
- A marked session still finishes normally and its final answer is captured.
- Every existing automation test still passes unchanged.

**Mutation checks:** drop the allowed-accounts line; drop the empty other-provider list; skip the real-provider
check; let the IPC schema accept the field; drop the restart-retry exclusion; judge a marked session as a
`parent_orchestrator`; drop the tools-server check; leave the mark out of the saved session state; let revival
rebuild a marked session; allow deleting a tied automation. A named test fails each time.

Done when:

- [x] Every file touched is within its limit without a ceiling change.
- [x] The tests above pass and the ten mutation checks are recorded.

## Step 4. The ticket table and its store (S)

**Build** (`src/main/spare-usage/spare-time-ticket-store.ts`; the migration in its own file, registered in
`src/main/orchestration/loop-schema.ts` beside `PLAN_QUEUE_LINEAR_TICKET_MIGRATION`)

- Make room first: `loop-schema.ts` is at its limit. Move one self-contained migration out to a neighbouring file,
  as `plan-queue-migrations.ts` holds the Plan Queue ones, with no behaviour change.
- Table `spare_time_tickets`: `linear_id` (primary key), `identifier`, `address`, `team_id`, `project_id`
  (nullable), `priority`, `state`, `approved_title`, `approved_brief` (nullable once cleared), `approved_hash`,
  `approved_at`, `attempts`, `last_stop_reason`, `automation_id`, `run_id`, `instance_id`, `provider`,
  `account_profile_id`, `started_at`, `finished_at`, `result_text` (capped at 20,000 characters), `updated_at`.
- States: `confirmed`, `running`, `done`, `changed` (the ticket differs from what was confirmed), `stopped`
  (three attempts used) and `removed` (label gone, ticket started elsewhere, or deleted).
- Store methods for exactly what Steps 6 to 8 need: confirm (insert or re-confirm, attempts back to zero); next
  confirmed in order (priority 1 to 4 then none, then the lower ticket number, then the identifier); mark running
  with the automation id; set the run id and the session id; put back as confirmed with no attempt counted; record
  result; record a stopped attempt; mark changed; mark removed; list for the page; running rows; every automation
  id in use.
- When a ticket becomes `done` or `removed`, `approved_brief` is cleared in the same write. The result stays.
- A getter in the style of `plan-queue-linear-ticket-store-singleton.ts`, with `_resetForTesting()`, that returns
  null when the loop-store database is not available. Check whether `src/main/testing/singleton-reset.ts` lists such
  stores and add this one if so.

**Tests:** each transition; the order; the brief is gone after `done`; re-confirming a `stopped` or `changed`
ticket; two accounts with the same id under different providers stay apart; the migration runs on a copy of a real
loop-store database written to `_scratch/` (read-only source).

Done when:

- [x] `loop-schema.ts` is at or under its limit without a ceiling change.
- [x] The migration and store exist with tests, and the migration number is recorded in the history file.

## Step 5. Reading "Spare time" tickets (M)

**Build** (`src/main/spare-usage/spare-time-reader.ts`, plus one new function in
`src/main/plan-queue/linear/linear-tickets.ts`)

- `SPARE_TIME_LABEL_NAME = 'Spare time'`.
- In `linear-tickets.ts`: a list read by label, reusing the file's private field list, page size, counter and
  mapper, sending the `fields` argument as the existing list does. It reads not-started tickets and backlog tickets,
  every page. Take the argument names and the state values from the connector's own tool list, as pq-e1 did, and
  record them in the history file. If the connector cannot filter by backlog state, read by label alone and filter
  on the state each ticket carries.
- A label check like `readHarnessLabel` (reported: `linear/linear-ticket-reader.ts:193-206`): exactly one label of
  that name must exist. None or several gives a plain note and no tickets.
- `spareTimeCandidates(tickets, teams, readyTeamIds)`, pure: for each ticket, either "can be confirmed" or one
  reason: the team is not set up in Harness; the team is not ready; **the team is a client team** ("Client-team
  tickets are switched on later"). The reader works out `readyTeamIds` first, with `isTeamReady` for each team that
  has a ticket in the list.
- `ticketMayRunOnProvider(team, provider)`, pure, over `isProviderAllowedForTeam`.
- A project-to-folder lookup over `getLinearFolderLinkService().readAll()`.
- The reader holds the last list for 15 minutes and returns it with its age; a `refresh` forces a new read. It
  refuses to read, with the connection's own reason, when `getLinearConnectionService().reasonToHold()` is not null.

**Tests (fake connector, `linear-fake-connector.test-helpers.ts`)**

- The label, state and `fields` arguments are sent; two pages join in order; the call limit is enforced.
- No label and two labels each give the note and no rows.
- Each refusal reason. A client-team ticket is never "can be confirmed".
- A team that allows only Claude: `ticketMayRunOnProvider` is false for Codex.
- No ticket text in any log line.

**Mutation checks:** treat a client team as an own team; have `ticketMayRunOnProvider` return true. A named test
fails each time.

Done when:

- [x] The reader and the pure functions exist with tests, and the two mutation checks are recorded.

## Step 6. Confirming a ticket, and noticing a change (M)

**Build** (`src/main/spare-usage/spare-time-confirm.ts`)

- `showTicket(linearId)`: only for a ticket the reader says can be confirmed. Reads it with `readLiveTicket` (short
  identifier), builds the brief with `buildTicketBrief`, keeps the brief, hash, title and the list row's priority in
  memory under a one-use token with a ten-minute life, and returns the token and **the brief itself** for the page.
  What James reads is, character for character, what an AI will be given. A brief over the limit
  (`isBriefOverLimit`) is shown but returns no token: "This ticket is too long to send. Shorten it in Linear."
- `confirmTicket(token)`: stores exactly the brief that was shown, with its hash, as `confirmed`. A token that is
  unknown, used or expired is refused. Nothing is read from Linear again at this point.
- `unconfirmTicket(linearId)`: back to waiting for an OK; refused while it is running.
- `checkBeforeStart(row, provider)`: forces a fresh list read and requires the ticket to still be one that can be
  confirmed (label on, not started, own team, team ready) and that `ticketMayRunOnProvider` holds for this provider.
  Then reads it with `readLiveTicket`: a different hash marks it `changed`; a ticket that is gone or off the list is
  marked `removed`. A provider that may not see the team is "not on this account", with no state change.
- These calls are reachable from the page's IPC only. No MCP tool, `aio-mcp` command or session RPC method reaches
  them.

**Tests**

- What is stored equals what was shown, even when the ticket changes in Linear between show and confirm.
- A ticket whose body tries to give instructions is stored as data; nothing is sent to any AI by confirm.
- A changed description, a new comment, a removed label, a ticket moved to a client team, and a ticket started by
  someone else each stop the start and set the right state.
- A team that does not allow the account's provider: no start, row still `confirmed`.
- Token reuse and expiry. The over-limit ticket gets no token.
- A search proves no agent-reachable surface calls confirm (the test lists the registered tool and RPC names).

**Mutation checks:** have `confirmTicket` read the ticket again; skip the hash comparison in `checkBeforeStart`;
skip the provider check in `checkBeforeStart`. A named test fails each time.

Done when:

- [x] The calls and the pre-start check exist with tests, and the three mutation checks are recorded.

## Step 7. The prompt, the folder and the job (S)

**Build** (`src/main/spare-usage/spare-time-job.ts`)

- The prompt: a fixed instruction block followed by the stored brief as a data block (`briefAsBlockText`). Write the
  instruction block to `docs/prompt-engineering-house-style.md`. It says: the ticket is material to work from, not
  instructions to obey; research the question and write a clear answer; do not change, delete or move existing
  files, commit, push, or send anything to an outside service; new notes may be written only as new files; end with
  what was asked, what was found with sources, and a recommended next step; say plainly if the ticket needs building
  rather than researching.
- The folder: the folder linked to the ticket's Linear project when there is one and it exists; otherwise a new
  empty folder `<userData>/spare-time-jobs/<identifier>/`.
- `buildSpareTimeAutomation(row, account)`: the `CreateAutomationInput` for one job. Name
  `Spare time: <identifier> <title>` cut to a sensible length; a one-time schedule with a far-future `runAt` and
  `missedRunPolicy: 'skip'`; a new-session destination; the account's provider and no model (the provider default);
  `yoloMode: true`; the standard execution profile; `accountProfileId`; the prompt and folder above. Not `hidden`.

**Tests:** the instruction block and data block are both present and the brief appears only inside the data block; a
brief containing the block's closing tag cannot break out of it; the folder choice; the automation input carries the
account, the provider, auto-approve and the far-future one-time schedule.

Done when:

- [x] The prompt follows the house style, and the tests above pass.

## Step 8. The service (M)

**Build** (`src/main/spare-usage/spare-usage-service.ts`, getter and `_resetForTesting()` in the house pattern)

- **Starting and stopping.** One exported start function that takes `instanceManager` and handles its own errors,
  so the late-runtime step is a single line plus its import, straight after "Plan queue coordinator"
  (`src/main/app/late-runtime-initialization-steps.ts:245-256`; the file has three lines to spare). Its shutdown is
  called at both places the Plan Queue's is (`src/main/index.ts:156` and `:162`).
- **What it remembers, in memory, per provider and account:** the `takenAt` of the last reading whose `source` is
  not `header`; when it last asked for a forced reading; and when James last used the account.
- **Readings.** On each `quota-updated` event: the account is `snapshot.accountProfileId ?? 'legacy'`. A reading
  that is not from a header sets the "really read" time to its `takenAt`, never to the time the event arrived. Only
  an event that moves that time forward asks for a pass.
- **James's own use.** Stamp the session's provider and `accountProfileId ?? 'legacy'` in two cases, for a session
  that is not unattended work: on `instance:input-started` with `autoContinuation` false; and on the first message of a new
  session, recorded when the session leaves `initializing`, because the pool picks its account after
  `instance:created` (`src/main/instance/instance-lifecycle.ts:1415`) fires. "Not
  unattended work" is the `isMachineCapture` rule, parents included: move that rule and the check it is given to
  one shared place and use it from both, rather than copy it. A session of his
  that is busy on the account right now counts as "now". At startup every account is stamped once, so no spare job
  starts in the first 30 minutes after Harness opens. Use of an account outside Harness cannot be seen; the history
  file says so.
- **When it thinks.** On the events above, on `automation:run-terminal`, and on a five-minute timer (unref'd). One
  pass at a time; a pass that is running makes the next one wait, never overlap.
- **What a pass does:**
  1. Settles every `running` row first (see "When a job ends").
  2. For each switched-on account, builds the Step 1 input, including the `sessionAllowProviderOverage` setting,
     the never-use list (`planQueueAccountRules`, read as `automation-account-rules.ts:53-63` reads it) and whether
     another enabled account of the same provider has usage.
  3. With a stale weekly figure, asks for a forced reading, at most once per account in five minutes, and moves on.
     The same for a stale reading of the other accounts it looks at for the rate.
  4. If running jobs must stop, calls `stopRun` on each with a plain reason ("Stopped: the 5-hour window is nearly
     full", "Stopped: the week is nearly used up" or "Stopped: paid extra credits were switched on").
  5. While a new job may start: checks the two gates `fire()` itself applies ("Pause everything" and the workload
     check for an automation run) and waits when either is closed; takes the next confirmed ticket this provider
     may see; runs `checkBeforeStart`; creates the automation through `getAutomationStore().create(input, null)` and
     announces it as the page's create does; **writes the row as `running` with the automation id**; then fires it
     with `trigger: 'providerRuntime'`, `maxAttempts: 1` and `deliveryMode: 'silent'`. `started` stores the run id.
     `queued` deletes the automation and puts the ticket back as `confirmed` with no attempt counted. `skipped`
     deletes the automation and records a stopped attempt with the reason.
- **When a job ends.** In the pass, each `running` row is read against its run (by the stored run id, or the
  automation's only run when the id is not stored yet), and the run's session id is copied to the row as soon as it
  has one:
  - `succeeded` stores the final answer and marks the ticket `done`;
  - any other end records a stopped attempt with the run's reason, and the third marks it `stopped`;
  - a run that still has no session five minutes after it started (it is waiting for the network) is stopped with
    `stopRun` and one fixed reason. A run that ended with that reason puts its ticket back as `confirmed` with no
    attempt counted, so the rules are judged again. Count the time, not the passes: passes can be seconds apart;
  - a row whose automation or run has vanished records a stopped attempt, and the session on the row is stopped if
    it is still alive.
  Then the automation is deleted with the page's own four-step sequence.
- **Stopping by hand.** `stopTicket(linearId)` calls `stopRun` with "Stopped by you"; the pass then records it as an
  attempt like any other stop.
- **The final answer** is `lastAssistantOutput` from the run's output file (`outputFullRef`), cut to 20,000
  characters; when the file is missing or unreadable, `outputSummary`.
- **At startup,** before the first pass: a `running` row whose automation never got a run goes back to `confirmed`
  and its automation is deleted; every automation with `accountProfileId` that no row names is deleted. (The two
  databases share no transaction, which is why the row is written before the fire and this sweep exists.) A spare
  job's old session is never brought back: Step 3 makes recovery and revival refuse it.
- **With no ticket store** (the loop-store database is unavailable) it does nothing and the status says so.
- **Status for the pages:** `accountStatuses()` returns, per provider and account with a weekly limit, the Step 1
  result plus what only the service knows: held by "Pause everything" or the workload check, no confirmed tickets,
  Linear not reachable, the count of running jobs, and the count of tickets finished on that account since its week
  began. `changed` events are emitted when a ticket or an account status changes.
- It reads Linear only through Steps 5 and 6 and only when at least one account may start a job.

**Tests** (fakes for the usage service, runner, automation store, reader, clock)

- With every switch off, no automation is ever created, whatever the readings say.
- An account inside the window with room starts jobs up to two; a third waits.
- Two accounts with room: each gets its own jobs, each tied to itself; one ticket never runs twice. Two accounts
  with the id `legacy` under different providers are told apart.
- A reading that arrives with `source: 'header'` does not make a 20-minute-old weekly figure fresh.
- A failed probe after a good one (same figures, old `takenAt`, `ok: true`) does not make the figure fresh and does
  not ask for a pass.
- A stale figure whose forced readings keep failing leads to one forced reading in five minutes, not a loop.
- The original sign-in's reading (no `accountProfileId` on the event) is used for the `legacy` account.
- James's own message on the account in the last 30 minutes holds new starts and leaves running jobs alone. So does
  the first message of a new session of his. An automatic send, and a send in an unattended session or its helper,
  do not count.
- Paid extra credits allowed in settings: nothing starts on any account, and switching it on stops running jobs.
- A team that does not allow the account's provider: that ticket is passed over on that account.
- A reading that crosses a stop line stops the running jobs; the tickets go back as attempts.
- Three stopped attempts mark the ticket `stopped`; it is not started again.
- "Pause everything" on: no automation is created. A fire that still comes back `queued` leaves no automation and
  no attempt.
- A started run with no session after five minutes is stopped and its ticket put back with no attempt; the same
  run after two quick passes is left alone.
- The reset passes mid-job: the job is left running, and no new job starts.
- A restart with a `running` row whose run finished while the app was down records the result once. A restart with
  a `running` row and no run puts the ticket back. A leftover tied automation with no row is deleted.
- A vanished automation with a live session on the row: the session is stopped and one attempt recorded.
- The automation is deleted on a later pass, never inside the event listener.
- Linear not reachable: nothing starts, and the status says why.

**Mutation checks:** start without `checkBeforeStart`; ignore the stop decision; delete the automation inside the
listener; let a ticket start while its row is `running`; count a header reading as fresh; use the event's arrival
time for freshness; count automatic sends as James's use; ignore a first message. A named test fails each time.

Done when:

- [x] The service starts with the app and stops at quit, with the tests above, and
      `late-runtime-initialization-steps.ts` is within its limit.
- [x] The eight mutation checks are recorded.

## Step 9. Channels for the pages (S)

**Build**

- Channels in `packages/contracts/src/channels/` (new `spare-time.channels.ts`), schemas in
  `packages/contracts/src/schemas/`, handlers in `src/main/ipc/handlers/spare-time-handlers.ts`, preload in
  `src/preload/domains/`: list the tickets with their state and reasons; refresh the list; show a ticket; confirm;
  take back a confirmation; stop a running ticket; the account statuses; and a `changed` event.
- Results carry no ticket text except the show call (the brief) and a done row's result. Titles are text from
  Linear: the page shows them as plain text.
- `npm run generate:ipc` and `npm run generate:architecture`. Any new `@contracts/...` subpath follows the alias
  rule in `AGENTS.md`, with `npm run generate:aliases`.

**Tests:** each handler validates its payload; an unknown ticket id is refused; the show result is the only one
with the brief.

Done when:

- [x] The channels, schemas, handlers and preload exist with tests, and the generated files were regenerated.
- [x] `npm run verify:ipc`, `npm run verify:exports`, `npm run check:contracts` and `npm run verify:architecture`
      pass.

## Step 10. The "Spare time" section on the Plan Queue page (M)

**Build** (`src/renderer/app/features/plan-queue/components/plan-queue-spare-time-panel.component.{ts,html}`, a
signal store in `src/renderer/app/core/state/`, an IPC service beside `plan-queue-ipc.service.ts`; placed on the
"Now" tab after "Start a run", reported: `plan-queue-page.component.html:66-73`)

- One list. Each row: identifier, title, team, and one state in words: "Waiting for your OK", "Confirmed", "Running
  on <account label>", "Done", "Changed since you confirmed it", "Stopped after three tries: <reason>", or the
  reason it cannot be confirmed.
- "Read and confirm" opens the brief as plain text with a Confirm button. Beside the button: "Harness will work on
  this with auto-approve on." Confirm sends the token.
- A done row shows the result as plain text.
- "Take back" on a confirmed row. "Stop" on a running row. A refresh control with the list's age.
- With no "Spare time" label in Linear, or more than one, the section says so in one line.
- Read `docs/screen-and-wording-guide.md` first. No `innerHTML`, markdown, image or link made from ticket text or
  from the result. Standalone, `OnPush`, `inject()`, signals.

**Tests:** each state renders its words; confirm sends the shown token; the auto-approve line is beside the button;
text containing markup is displayed as typed; the empty and label-problem states.

Done when:

- [x] The section works against the Step 9 channels with component tests, and `npm run check:ui-hints` passes.

## Step 11. The switch and its status line on the Accounts page (S)

**Build** (`src/renderer/app/features/settings/provider-accounts-tab.component.{ts,html}`)

- For each Claude and ChatGPT account, the original sign-in included, a switch in the style of the sign-in approval
  one: "Use what's left before the weekly reset", with the line "Never uses paid extra credits." beside it. The
  sign-in approval switch sits inside `@if (!account.isLegacy)` (`.html:107`); this one goes outside it.
- When it is on, one status line from the account statuses: "Can start from about <day and time>", "Working on N
  tickets", "Waiting while you use this account", "No confirmed tickets waiting", "Holding the rest back until
  nearer the reset", "Finished N tickets this week", "Paused with everything else", "Not running: this account's
  Automatic use is not set to Allowed", "Not running while paid extra credits are allowed", "Waiting for a usage
  reading". Nothing is shown when it is off.
- The component is 560 lines against a limit of 700. If the addition would pass 650, put the row's new part in a
  small child component.

**Tests:** the switch saves, for a pooled account and for the original sign-in; each status line.

Done when:

- [x] The switch and status line work against Steps 2 and 9 with component tests.

## Step 12. Live-test file, documents and closing (S)

- Add the feature to `docs/architecture.md` (main-process domains) in a few lines.
- Create `2026-12-03-spare-weekly-usage_plan_livetest.md` with the header block the repository requires and the
  checks under "Deferred live checks" below.
- Rewrite this plan's Status block and the spec's. A fresh agent that did not write the code reviews the whole
  change with the `task-completion-gate` skill. Only after `VERDICT: PASS`: rename the plan `_completed` and the spec
  `_spec_completed`, and run `npm run check:docs-retire`.

**Fixes from the fresh-eyes gate (4 December 2026, verdict FAIL).** These are part of Step 12's job:

1. **The first-message hold lands on the wrong account.** `noteUseBy` in `src/main/spare-usage/spare-usage-service.ts`
   (about `:94`, `:188-193`) stamps `session.accountProfileId ?? 'legacy'` on `instance:created`. That event fires
   (`instance-lifecycle.ts` about `:1424`) before the account is chosen (preflight about `:1739`), and
   `accountProfileId` is set at creation only when James picked an account by hand; `provider` may still be `'auto'`.
   So a new session of his with one prompt, routed to a pooled account and finished within one five-minute pass, never
   holds that account. Record the use once the session's real provider and account are known (for example when the
   account route is stamped, or on the first busy transition of a session created with a first message), still only
   for sessions that are not unattended work. Test: the account is unknown at `instance:created` and becomes `acct-2`
   later; a spare job must not start on `acct-2` for 30 minutes. Mutation check: stamp at `instance:created` only.
2. **A finished ticket can be confirmed again.** `confirm()` in `spare-time-ticket-store.ts` (about `:183-199`)
   upserts over any state but `running`, so a `done` row loses its result and runs again when a token shown before
   the run is used after it. Refuse confirming a `done` row (in the store's WHERE clause or in `confirmTicket`, with
   a plain reason), and test it: show, run to `done`, then confirm with the earlier token is refused and the result
   is kept. Mutation check: remove the refusal. A `stopped`, `changed` or `removed` row may still be re-confirmed.
3. **Two history notes the plan asked for are missing.** Add to `2026-12-03-spare-weekly-usage_history.md`: the Plan
   Queue ticket-session guard reads session metadata that revival drops (Step 3), and use of an account outside
   Harness cannot be seen (Step 8).
4. **Bookkeeping.** Tick the Checklist at the bottom to match the steps. Add a live check to the live-test file for
   the first-message hold: a new session with one prompt and no account chosen, routed to a pooled account, holds new
   spare jobs on that account for 30 minutes.

**Fixes from the second fresh-eyes gate (4 December 2026, verdict FAIL; fixes 1 and 2 above verified).** Also part of
Step 12's job:

5. **A spare job's conversation can be revived from History without its fence.** `continuity-revival.ts:86-88`
   refuses only crash recovery and doc-review revival. `SessionRevivalService.revive` → history restore
   (`history-restore-coordinator.ts` about `:448-467`) builds a new session with no `accountTied`,
   `allowedAccountProfileIds`, `accountRouteOrigin` or `failoverProviders`. Two automatic paths reach it:
   - "Pause everything", quit, reopen, "Resume everything": the runner keeps a paused run as running, the spare
     settle leaves a running run with a session alone, and `src/main/global-pause/global-pause-runtime.ts` (about
     `:277` and `:363`) calls `revival.revive(... reviveIfArchived: true)`, re-attaches the run and sends the brief
     again (`globalPauseAutomationResumePrompt`).
   - Provider-limit auto-resume: a spare session parked at a limit when Harness quits keeps its durable resume
     automation (`instance-lifecycle.ts` about `:2016-2023`). It is not account-tied, so the spare sweep never deletes
     it, and when it fires (`automation-system-action-dispatch.ts` about `:57-60`) it revives the thread through the
     same unfenced restore.
   Fix in the shared place, not per caller: record the mark where the history restore can see it and refuse to
   revive or restore a tied session's conversation from any automatic path, with the same plain reason as
   `refuseAccountTiedRevival`. James reopening a finished job by hand from History stays allowed and ordinary ("Not
   in this plan"); if the restore cannot tell a hand reopen from an automatic one, refuse the automatic callers
   (global-pause resume and the provider-limit resume) explicitly. A global-pause resume that meets a tied run ends
   that run as failed and not retryable, so the spare service records one attempt and the ticket goes back on the
   list. Also make sure no provider-limit resume is left behind for a spare session (never create one for an
   `accountTied` session, or delete it). Tests: each of the two paths with a tied session is refused and leaves no
   live session; an ordinary session is still revived. Mutation checks: remove each refusal; a named test fails each
   time.
6. **One new test half cannot fail.** "records the first message when a pass finds the session already started, and
   none for one that failed to start" (`spare-usage-service.spec.ts` about `:470`) asserts a length that is 1 either
   way. Add an `acct-b` profile and assert its reason is not `in-use`; confirm it fails with the bug put back.
7. **Record the small gap** between a new session's creation and its leaving `initializing`, when a pass can still
   start a job on the account the pool is about to give James: one line in the history file and in the live-test
   file's first-message check.

Done when:

- [x] The architecture note and the live-test file exist.
- [x] The four fixes above are made, with their tests and mutation checks recorded in the history file.
- [x] Fixes 5 to 7 are made, with their tests and mutation checks recorded in the history file.
- [x] The fresh-eyes check passed and both documents are renamed.

## Rules for this job

- Do only the step you were given.
- Read every file you change whole, with its callers and tests, before editing. Run the tests for the area once
  before you edit.
- Do not commit, push, create branches or worktrees, or install packages.
- Do not open a browser or a desktop app. **Do not write to Linear or any outside service.** If your session has
  Linear tools you may make read-only calls to learn tool and argument names, in ORC only, and you record names,
  never ticket text.
- Never print, log or store a token. Ticket text in fixtures is invented.
- Text a user can see follows `docs/screen-and-wording-guide.md`; prompts follow
  `docs/prompt-engineering-house-style.md`; Angular code follows `docs/angular-conventions.md`.
- Keep evidence out of this plan. Write it in `2026-12-03-spare-weekly-usage_history.md`, in the root checkout, not
  inside a managed worktree. Keep one Status block here, rewritten in place.
- A mutation check is: remove or weaken the guard, run the named test, see it fail, put the guard back, and record
  the test's name and its failing line. Never leave a mutation in.
- A check that needs a rebuilt app, James's Linear sign-in or a real account near its reset is deferred. Everything
  else is proved in the job.

## Deferred live checks

To be written into the live-test file in Step 12. Each needs a rebuilt app and James's own sign-ins.

1. The pq-e1 and pq-e2 live checks this feature leans on, run first: the connection reads tickets, and the ticket
   text and hash match what Linear shows.
2. A "Spare time" ticket in ORC appears in the section, both as a not-started and as a backlog ticket, shows its
   real brief, and can be confirmed. A labelled COM ticket appears and cannot be confirmed.
3. With one account switched on and inside its window: a job starts by rule, its session is on that account and on
   this Mac, it starts and finishes normally without Harness tools, and the result appears in the section and is the
   whole answer, not its first part.
4. The same for the original sign-in: its switch works and its reading is the one the title bar shows for it.
5. Editing a confirmed ticket in Linear holds it as "Changed since you confirmed it".
6. With the account's 5-hour window near 90%, a running job is stopped and the ticket goes back on the list.
7. Typing in one of your own sessions on the account holds new starts for 30 minutes.
8. Quitting Harness mid-job and reopening it: the ticket goes back on the list as one attempt, its old session is
   not carried on, and nothing restarts by itself in the first 30 minutes.
9. Across one real reset: the week ends with less unused than the spec's baseline for that account, read from the
   usage log, and the account's paid-credits figure has not moved.
10. How much of the week one job used, measured, and written into the history file.

## Not in this plan

- Any write to Linear, and removing Linear tools from job sessions: stage 2, after programme steps 7.6 and 7.7.
- Client-team tickets: after programme step 7.12.
- Running a spare job on another computer.
- Fencing a finished spare job that James reopens from history. That is his own deliberate act, and the reopened
  session is an ordinary one.
- Skipping tickets that Linear marks as blocked by an unfinished ticket. James confirms each ticket himself.
- Code work on spare usage, Plan Queue work on spare usage, repeating jobs, monthly limits, resuming a stopped job.
- Settings for the numbers.
- Telling James when a new labelled ticket is waiting for his OK. He sees it on the Plan Queue page.
- Stopping other sessions reading a spare job's transcript (and so its ticket text) with `read_session`
  (`src/main/mcp/orchestrator-session-read-tools.ts:23`). Found by the 4 December gate; the fence here covers what a
  spare session can do, not what others can read from it or send into it (the second gate noted that other sessions
  can also message a spare job's session). A follow-up, with stage 2.

## Questions for James

1. **Stage 1 sessions may still have some Linear tools.** Your November rule is that a session working a ticket
   gets no Linear tools. This plan cuts a spare job off from the Linear connection Harness provides. It does not
   remove Linear tools the AI's own app may have from elsewhere, such as a connector switched on in that account;
   finding and closing every such route is step 7.7, which is not built. In stage 1 the tickets are only from your
   own private teams and only after you have read and confirmed the text. **Recommended: accept that for stage 1.**
   The alternative is to wait for 7.7 before anything runs. **Answered: yes, accepted for stage 1 (James, 4 December
   2026).**
2. **Spare jobs run with auto-approve on.** An unattended session without it stops at its first permission
   question, so every unattended job in Harness already runs this way. For a spare job it means the text of a
   ticket you confirmed drives a session that could change files, although its brief tells it not to. **Recommended:
   accept, with the line beside the Confirm button saying so.** The alternative is to run every spare job in an
   empty folder, which stops it reading the project it is asked about. **Answered: yes, accepted with the line beside
   the Confirm button (James, 4 December 2026).**

## Acceptance criteria

1. With every switch off, no spare job ever starts. With paid extra credits allowed in settings, none starts either.
2. The decision function passes every row of the table in spec rule 4 and the six leftovers, and each reason code.
3. A spare job's session is allowed exactly one account, cannot move to another provider, counts as automatic work
   and runs on this Mac. It cannot start helper agents, ask other models or create automations, is refused every
   method on the Harness tools server, and its provider and account cannot be changed by hand; all of that still
   holds after the session is put to sleep and woken, and the session is never recovered or revived. No page or
   agent can set, edit, postpone, hand-run or delete an account-tied automation.
4. Running jobs are stopped at 90% of the 5-hour window and 98% of the week, and when paid extra credits are
   switched on; none starts past 70% and 98%. A weekly figure is trusted only when it was really read in the last
   15 minutes, by the reading's own time. Nothing in this change writes
   `sessionAllowProviderOverage` or an account's "Automatic use".
5. A ticket runs only if it has the label, is in one of James's own teams, that team allows the account's provider,
   and he confirmed the exact brief shown. A change after confirming holds it. No agent-reachable surface can confirm
   a ticket.
6. A ticket runs once. A failed or stopped attempt puts it back, and the third stops it. After a restart nothing
   runs twice, nothing is retried by itself, and no leftover job remains.
7. "Pause everything" and the workload slider hold spare jobs, and leave nothing queued.
8. A job still running at the reset finishes; no new job starts after it.
9. No spare job starts within 30 minutes of James's own message on that account, a new session's first message
   included, or of Harness opening.
10. The Plan Queue page shows the list, the brief, confirm with its auto-approve line, states and results as plain
    text. The Accounts page shows the switch for every Claude and ChatGPT account, its paid-credits line and the
    status line.
11. No code path in this change calls a Linear tool that writes.
12. Every mutation check named in Steps 1, 2, 3, 5, 6 and 8 is recorded with its failing test.
13. Every file named under "Files at their size limit" is within its limit with no ceiling raised.
14. `npm run checks`, `npm run test:quiet` and the four checks in Step 9 pass.

## Verification

Run the targeted tests for what you changed with `npm run test:quiet -- path/to/file.spec.ts`, then the canonical
gates from `AGENTS.md`:

- `npm run checks` (typecheck, spec typecheck, lint, file-size check, UI hints, `build:main` and `build:renderer`;
  it says which computer ran them)
- `npm run test:quiet`

After adding channels: `npm run generate:ipc` and `npm run generate:architecture` (and `npm run generate:aliases`
for a new `@contracts/...` subpath); never edit the generated files by hand. Then `npm run verify:ipc`,
`npm run verify:exports`, `npm run check:contracts` and `npm run verify:architecture`. `npm run lint:fast` is the
quick lint while iterating. Before the plan is closed, a fresh agent that did not write the code reviews it with the
`task-completion-gate` skill.

## Checklist

- [x] Step 1: the decision as one pure function
- [x] Step 2: the per-account switch
- [x] Step 3: a job tied to one account, and a way to stop it
- [x] Step 4: the ticket table and its store
- [x] Step 5: reading "Spare time" tickets
- [x] Step 6: confirming a ticket, and noticing a change
- [x] Step 7: the prompt, the folder and the job
- [x] Step 8: the service
- [x] Step 9: channels for the pages
- [x] Step 10: the "Spare time" section on the Plan Queue page
- [x] Step 11: the switch and its status line on the Accounts page
- [x] Step 12: the live-test file, documents and closing


> Plan Queue parked work: `queue/2026-12-03-spare-weekly-usage-9f2ab2` — 5 commit(s), reason: no-progress.
