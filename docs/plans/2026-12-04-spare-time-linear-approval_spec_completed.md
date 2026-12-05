# Spare time, stage 2: approve in Linear, Harness builds — spec

## Status

On main: yes (this landing commit)
Spec written 4 December 2026 from James's request. **Plan:** [2026-12-04-spare-time-linear-approval_plan_completed.md](2026-12-04-spare-time-linear-approval_plan_completed.md) (built; the automation account tie of stage 1 is left in place, see the plan Status; live checks in the plan's `_livetest.md`).

- **Asked by James (4 December 2026):** "I dont think it should be in the plan queue page. I think it should be in
  linear... that's where we approve things. That way Jim and I can both see it." And: "Harness goes and checks the
  remaining session usage regularly and when it gets availability it goes off and builds some stuff in priority order
  from the linear queue." He agreed the outline in section 2 ("yeah okay do all the rest of those things").
- **Builds on:** stage 1, `2026-12-03-spare-weekly-usage_spec_completed.md` and its completed plan (the usage
  watcher, the spare-usage decision rules, the ticket store, the Plan Queue page section). Plan Queue Linear runs from
  `2026-11-16-pq-e2-linear-discovery-and-brief_plan.md` (the `tickets` run kind, the brief written from approved
  text, ask-on-change). Team rules and checks from `2026-11-15-pq-e1-linear-connection_plan_completed.md`.
- **Replaces** two stage 1 rules for spare-time tickets only: "James confirms each ticket on the Plan Queue page" and
  "a spare job answers but does not build". Page-started Linear runs (the "Harness" label and the Start preview) are
  not changed.

## 1. What changes, in plain English

1. **You and Jim approve in Linear.** A ticket is approved when one of you moves it to the team's approval status,
   "Ready for Harness". There is no confirm step in Harness any more. The board shows what is approved, what Harness
   is doing and what it has finished.
2. **Only you two can approve, because only you two are in the team.** Linear does not record who moved a ticket's
   status (checked 4 December 2026: `get_issue` state history has times and statuses, no person). So the guard is the
   team: it is private, and its only members are you and people you have named in Harness (Jim). Nobody else can see,
   add, edit or move its tickets. If anyone else joins, or Harness cannot read the member list, Harness stops taking
   that team's tickets and says why.
3. **Harness builds, in priority order.** When the stage 1 rules say an account has spare usage, Harness takes the
   most urgent approved ticket and starts a Plan Queue run for it on that account. The run builds, checks and lands
   the work like any Plan Queue job (landing is a local merge; nothing is pushed).
4. **Harness reports in Linear.** It moves the ticket to In Progress when it starts, comments when it lands and moves
   the ticket to Ready for QA/Test, so one of you can check it and mark it Done. If it cannot finish, it moves the
   ticket back to Todo with a comment saying why.
5. **An edit stops the work.** If a ticket's text changes while Harness is working on it, Harness stops that run,
   moves the ticket back to Todo and comments that it changed. Moving it to "Ready for Harness" again approves the
   new text.

## 2. Rules

### 2.1 Team rules (saved in Harness, `planQueueLinearTeams`)

Two new fields on each team's rules:

- **Ready status** (`readyStatus`): the status that means "approved for Harness". Must be of Linear's `unstarted`
  kind and must differ from the hand-back status. Optional; a team without one has no spare-time queue. The panel
  offers a status named "Ready for Harness" when the team has one.
- **Named members** (`namedMembers`, a list of `{ userId, name }`): people besides James who may be in one of his own
  teams. The name is for display only. Empty by default. Only meaningful for his own teams.

Existing saved rules have neither field; they load as no ready status and no named members (a settings migration or
schema default, whichever the settings layer uses for new optional fields). Both fields are edited on the Plan Queue
page's team rules panel and, when James asks, with `aio-mcp settings set planQueueLinearTeams` (the same checked write
that exists today; the ready status is checked against Linear like the other statuses).

### 2.2 When an own team is ready

As today (team still in Linear, saved statuses still there with the same kind, at least one provider allowed, Linear
says the team is private), with the member rule changed:

- Every member Linear lists is James or one of the named members. A member who is neither: not ready, "1 other
  person is a member of this team and is not on its list" (no name from Linear in the sentence).
- James must be a member.
- **A member list Harness cannot read now blocks** (today it does not). With named members the list is the only guard.
- A named member who has left the team is fine.

### 2.3 The queue

- The queue is every ticket in a ready own team whose status is that team's ready status, in a project linked to a
  folder. No label is needed; the stage 1 "Spare time" label is no longer read. (The label was created in the ORC team
  on 4 December; it is retired in Linear once this ships.)
- Order: Linear priority Urgent, High, Medium, Low, then no priority; within a priority, the ticket that has been in
  the ready status longest first (from the ticket's state history), then ticket number.
- A ticket whose project has no linked folder is skipped and listed with that reason.
- Client teams: never listed, never written to (step 7.12 of the programme plan is unchanged).

### 2.4 Starting work

The stage 1 decision rules choose when and on which account, unchanged (36-hour window, amounts kept back, 70% and
90% of the 5-hour window, 98% of the week, readings under 15 minutes old, 30 minutes quiet after James uses the
account, nothing within 30 minutes of the reset). Then, for the top ticket the account's provider is allowed for:

1. Read the ticket live. Still in the ready status, same team, team ready now, project still linked: otherwise skip
   it this pass.
2. Its text at this moment (title, description, comments as the brief writer reads them) is the approved text. The
   approval was the move by a team member; there is no other confirmation. (`get_issue` with the `stateHistory` field
   returns each status the ticket entered with `startedAt` and `endedAt`; checked through Harness's connector on
   4 December 2026.)
3. Record the claim in Harness first (one active run per ticket, as for page-started runs), then move the ticket to
   the team's started status and post the start comment. A ticket already held by an unfinished run is never claimed
   twice.
4. Start a Plan Queue run of the `tickets` kind for that one ticket, in the linked folder, on that one account. The
   run cannot move to another account or provider. Everything else is a normal Plan Queue run: routing, checks,
   fresh-eyes gate, landing, the brief written from approved text only, the run's sessions counting as automatic work.
5. At most one spare-time run per account at a time (stage 1 allowed two answer jobs; a build is heavier).

Stopping: the stage 1 stop lines still apply to a running spare-time run (90% of the 5-hour window, 98% of the week,
paid extra credits switched on). A stopped run is set aside, not lost, and its ticket is handed back (2.5).

### 2.5 Writing to Linear

Harness writes; the AI does not. The only writes are status moves and comments, on tickets in James's own teams,
through Harness's Linear connection. Each write is recorded in Harness before it is sent, so a restart never posts a
duplicate and a missed write is retried in order. Comments are fixed wording plus fields Harness itself produced (run
outcome, commit id, branch, the run's own summary of what changed, deferred checks). They never contain secrets,
tokens, file paths outside the project, or another ticket's text.

| When | Status | Comment |
| --- | --- | --- |
| Harness claims the ticket | started status (In Progress) | "Harness has started on this using spare usage on <account label>." |
| The run lands | landed status (Ready for QA/Test) | what changed, the commit, and each deferred live check |
| The run is set aside or stopped | hand-back status (Todo) | the reason in plain words; "Move it to Ready for Harness to try again." |
| The text changed while running | hand-back status (Todo) | "This ticket changed while Harness was working on it, so the work stopped. Move it to Ready for Harness to approve the new text." |

- Harness never moves a ticket a person has moved since Harness's last write (it reads the status first; if it is not
  the one Harness last set, Harness comments instead of moving it). Linear has no conditional update, so a change
  inside the same few seconds can still be overwritten; that risk is accepted.
- Done is always a person's move. Harness never closes a ticket.
- **A person's move is an instruction.** If a person moves a running ticket out of the started status (to any other
  status), Harness stops the run (sets it aside, branch kept) and comments that it stopped; it does not move the
  ticket. This is how you or Jim stop work from Linear.
- If Linear cannot be reached, the writes wait and are sent in order when it can; the run itself is not held by them.

### 2.6 The Plan Queue page

- The spare-time section lists the queue and what Harness is doing, read-only: waiting (with position and why it is
  not starting yet, if it is not), running (account, run link), landed, handed back (reason). Plus Stop on a running
  ticket, which sets the run aside and hands the ticket back.
- "Read and confirm", Confirm and Take back are removed, with the token and pending-brief code behind them.
- The team rules panel gains the ready status picker and the named members list (pick from the team's current members
  as Linear lists them).

## 3. Decided while planning (4 December 2026)

- **Checkers use another account.** The Plan Queue needs a checker from a different maker than the worker, so a spare
  build's checker runs on another provider's account under the normal routing, outside the spare-usage rules. The
  one-account pin is for the worker. Decided by the planner on the plan's recommendation.
- **No retry counting.** Every ending that is not a landing hands the ticket back, and only a person's re-approval
  starts it again, so there is no "three tries" rule.
- **Pending James:** any AI session with Harness's Linear connection can move a ticket to "Ready for Harness" as
  James. Harness cannot block that reliably (it hands sessions the connector's address and sign-in; the session calls
  Linear directly). Recommended: accept until programme step 7.7 removes Linear tools from sessions. Needed before the
  plan's cut-over step.

## 4. What is not changed

- Page-started Linear runs: the "Harness" label, the Start preview, James reading each ticket before Start.
- The usage rules, thresholds and account choice from stage 1.
- No Linear tools are taken away from sessions here; that is step 7.7. James accepted that for stage 1 on 4 December
  and it carries over.
- Client teams stay off.
- Nothing is pushed. Landing is the Plan Queue's local merge.

## 5. Acceptance criteria

1. Given ORC is private with members James and Jim, Jim named, and a ticket in "Ready for Harness" with a linked
   project, when an account has spare usage, then Harness moves it to In Progress, comments, and starts one Plan Queue
   run for it on that account.
2. Given a third member joins ORC, when Harness next checks, then ORC is not ready, no new ticket starts, and the page
   says one other person is a member and is not on the list.
3. Given Linear does not list ORC's members, then ORC is not ready.
4. Given two approved tickets, Urgent and Low, then the Urgent one starts first.
5. Given a running ticket whose description is edited, then the run stops, the ticket goes to Todo with the "changed"
   comment, and nothing more is built from the old text.
6. Given a run that lands, then the ticket is in Ready for QA/Test with a comment naming the commit; Harness never moves
   it to Done.
7. Given Harness restarts between recording a write and sending it, then the write is sent once.
8. Given a person moved the ticket after Harness's last write, then Harness comments and does not move it.
9. Given a client team, then none of its tickets is listed or written to.
10. No agent-reachable route (MCP tool, `aio-mcp` command, session RPC) can claim a ticket, start a spare-time run or
    write to Linear.
11. The Plan Queue page has no confirm step for spare-time tickets and shows the queue read-only with Stop.
12. Given a person moves a running ticket out of In Progress, then the run stops, Harness comments, and the ticket is
    not moved by Harness.
