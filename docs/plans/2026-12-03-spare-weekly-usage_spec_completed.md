# Use spare weekly usage before it resets — spec

## Status

Completed 4 December 2026: stage 1 is built and on `main`, and passed fresh-agent review. Eleven live checks are deferred to `2026-12-03-spare-weekly-usage_plan_livetest.md` and have not been run. Stage 2 (writing to Linear) is not started.

**Plan:** [2026-12-03-spare-weekly-usage_plan_completed.md](2026-12-03-spare-weekly-usage_plan_completed.md) (stage 1).

- **Idea:** Jim Taylor, email of 2 December 2026 ("Idea for Harness: spend leftover AI allowance before it resets").
  James is building it.
- **Decided by James, 3 December:** the list lives in Linear so everyone can see it; work may start from 36 hours
  before the reset; a job still running at the reset finishes; the amount kept back shrinks as the reset nears, down
  to nothing, and shrinks faster when other accounts still have usage; build it in two stages.
- **Stage 1** is the linked plan: everything except writing to Linear, on tickets in James's own teams.
  **Stage 2** needs steps 7.6 (writing to tickets) and 7.7 (no Linear tools in ticket sessions) of
  `2026-11-03-plan-queue-autonomy-and-linear_plan.md`, and gets its own plan when they exist. Client-team tickets
  stay off until step 7.12 of that plan.
- **Answered by James (4 December 2026):** yes to both questions in the plan (stage 1 sessions may still have
  Linear tools from outside Harness; spare jobs run with auto-approve on).

## 1. Why, with figures

Each Claude and ChatGPT account has a weekly usage limit. Whatever is unused when the week resets is lost.

Measured from the usage monitor's own log (`~/.usage/history.jsonl`, 16 November to 2 December 2026, seven Claude
sign-ins, 15 completed account-weeks; the script is `_scratch/spare-allowance/analyse.py`):

| How the week ended | Account-weeks | Detail |
| --- | --- | --- |
| Ran out, or nearly (93% used or more) | 7 | |
| Ended with usage to spare | 6 | 34%, 37%, 42%, 49%, 67% and 69% of the week unused |
| Unknown (the monitor stopped sampling that account before the reset) | 2 | |

The six add up to about three full account-weeks of usage lost in two and a half weeks.

The same log shows that 5-hour usage counts towards the week on Claude: on all five accounts with enough samples,
one full 5-hour window came to between 9.6% and 10.5% of the week. Jim flagged this as unconfirmed; for Claude it is
now measured. There is no Codex history in the log, so Codex is not measured.

## 2. Decisions

### Answered (James, 3 December 2026)

1. **The list lives in Linear,** so everyone can see it. (The alternatives were the Automations page, which was the
   recommendation, and Backlog.md files, which was Jim's suggestion.)
2. **Work starts 36 hours before the reset.** (The alternatives were a rule that scales with how much is left, and
   Jim's 12 hours.)
3. **A job still running when the week resets is left to finish.** No new job starts after the reset.

4. **Build it in two stages** (taken from "turn this into a plan now"; option A was the recommendation).
   Choosing Linear brings in three rules James set for Harness and Linear on 4 and 8 November 2026:
   - **A label is not enough.** Anyone in the workspace can label a ticket, so Harness only works a ticket after
     James has seen its text and confirmed it in Harness. No AI reads a ticket before that.
   - **Harness writes to Linear, the AI does not.** A session working a ticket gets no Linear tools.
   - **No work on client-team tickets yet.** The only team everyone can see is Communitytech (COM), which holds
     client work. Harness leaves COM alone until steps 7.6 and 7.7 are built and live-checked and James says yes.

   Harness can read Linear today and cannot write to it. So stage 1 is everything in sections 3 and 4 except writing
   to Linear, on tickets in James's own teams, with each result shown in Harness. Stage 2 marks the ticket In
   Progress, posts the result on it and hands it over for review; COM, and so Jim's and Sophia's view, switches on
   after the live checks and James's yes.
5. **The amount kept back scales with the time left.** "When it's close to the time, we can use it all, especially
   if we have usage on others." Rule 4 in section 4 is the working version of this. It replaces the fixed "at least
   20% must be left" and the fixed 5% kept back.

### Assumptions (say if any is wrong)

- **The rates in rule 4:** 2% of the week kept back for every hour until the reset, or 1% an hour when another
  account of the same provider still has usage. Two percent an hour is a little under the busiest real use in the
  log (29 points in a final 12 hours).
- **"Another account still has usage"** means another enabled account of the same provider with at least 20% of its
  week left and its 5-hour window under 70%.
- **The label is called "Spare time".** It is separate from the existing "Harness" label, which hands a ticket over
  as code work for the Plan Queue. James creates it once in Linear, as he did "Harness".
- **A ticket that fails or is stopped three times is not tried again** until James confirms it again.

## 3. What people will see

"You" is whoever runs that copy of Harness. Jim's copy works the same way with his own sign-in.

**In Linear.** Anyone adds the "Spare time" label to a ticket that says what to look into. From stage 2 the ticket
shows its own progress: In Progress with a short note when Harness starts it, then the result as a comment and the
team's review status when it finishes. A job that had to stop goes back where it was, with a one-line reason.
Everything Harness writes appears under the name of whoever's copy did it, with a visible Harness note.

**Plan Queue page.** A list of "Spare time" tickets waiting for your OK. Opening one shows the exact text an AI
would be given: title, description, people's comments, labels, related tickets and attachment names. You confirm the
ones you want done. Confirmed tickets wait there, in order, until an account has usage to spare. If someone changes a
confirmed ticket's title, description or comments, it asks you again before it runs. A running job can be stopped
from this list. In stage 1 each finished job's result is shown here.

**Settings, Accounts.** Each account that reports a weekly limit gets one switch, off by default:
"Use what's left before the weekly reset". Beside it: "Never uses paid extra credits." When the switch is on, one
status line says what is happening, for example "Can start from about Saturday 14:00",
"Working on 2 tickets", "No confirmed tickets waiting" or "Finished 5 tickets this week". The switch can always be
set. When something else stops it working, such as the account's "Automatic use" not being "Allowed", the status
line says what.

**Nothing else changes.** No banner, no title-bar chip.

## 4. Rules

"Account" means one sign-in on the Accounts page. "Spare job" means one ticket being worked by this feature.

1. **Off by default, one account at a time.** Nothing starts for an account whose switch is off.
2. **Which accounts qualify.** Any account that reports a weekly limit with a reset time: Claude and Codex today.
   Providers with only a monthly limit are out of this version.
3. **Fresh figures only.** A decision uses a usage reading no older than 15 minutes. With an older or failed reading,
   Harness asks for a new one and does nothing until it has it. The reading of another account, which only decides
   between the two rates in rule 4, may be up to 30 minutes old.
4. **Start rule: what is kept back shrinks to nothing.** From 36 hours before the weekly reset, Harness keeps back
   2% of the week for every hour still to go, or 1% an hour when another account of the same provider still has
   usage (at least 20% of its week left and its 5-hour window under 70%). A spare job may start while the usage left
   is more than the amount kept back, and the reset is at least 30 minutes away.

   | Hours to reset | Left needed, no other account to fall back on | Left needed, another account has usage |
   | --- | --- | --- |
   | 36 | more than 72% | more than 36% |
   | 24 | more than 48% | more than 24% |
   | 12 | more than 24% | more than 12% |
   | 6 | more than 12% | more than 6% |
   | 1 | more than 2% | more than 1% |

   "Usage left" is what remains of the fullest weekly limit the account reports. Some accounts report a separate
   weekly limit for one model as well as the limit for all models; the fuller of them is the one that counts.
5. **Not while you are using it.** No spare job starts on an account within 30 minutes of a message you sent in
   one of your own sessions on it, or while such a session is still working. Messages Harness sends by itself, and
   unattended work, do not count. Nothing starts in the first 30 minutes after Harness opens. Jobs already going are
   not stopped by this. Use of the account outside Harness cannot be seen.
6. **Room in the 5-hour window.** No spare job starts when the account's 5-hour window is 70% used or more. A spare
   job is stopped when it reaches 90%, and work resumes when the window resets.
7. **Never to the very end.** A spare job is stopped when the week reaches 98% used, and none starts past that. The
   last 2% is there so the account never reaches its limit, not as a reserve.
8. **Never paid credits.** Rules 6 and 7 keep the account away from its limit, which is where paid extra credits
   begin. The existing guard that stops a session the moment it would spend paid credits stays on as the backstop
   (`sessionAllowProviderOverage`, off by default). A spare job never changes that setting, and while it is on (paid
   credits allowed) no spare job starts on any account, and running ones are stopped.
9. **One account only.** A spare job is tied to the account that had the spare usage. If that account cannot run it,
   the job stops; it never moves to another account or another provider. Its session cannot start helper agents,
   ask other models, create scheduled jobs or use the tools and connectors Harness provides, since work started
   that way would not be tied to the account. In stage 1 it runs on this Mac only.
10. **Which tickets count.** A ticket is on the list when it has the "Spare time" label, is not started, belongs to
    a team set up in Harness, and you have confirmed it. It runs only on an account whose provider that team's rules
    allow to see its tickets. Tickets in a client team are shown but cannot be confirmed until that team is switched
    on (7.12).
11. **Order.** Linear's own priority first, then the lower ticket number.
12. **What the AI is given.** Exactly the text you were shown and confirmed, as material to work from. The session
    gets no Linear tools (in stage 1 Harness's own Linear connection is cut off for it; every other route is closed
    in stage 2, and until then only your own teams' tickets run). A change to the ticket after you
    confirmed it holds the ticket until you confirm again. The session runs with auto-approve on, as every
    unattended job does.
13. **Where it runs.** In the folder linked to the ticket's Linear project. A ticket with no linked folder runs in an
    empty folder Harness makes for it.
14. **Which AI.** The provider is the account's. The model is Harness's usual default for that provider.
15. **Each ticket runs once.** When a job finishes, the ticket leaves the list. A job stopped by rules 6 or 7, or one
    that fails or is cut off by Harness closing, goes back on the list and starts again from the beginning next
    time. After three such attempts the ticket waits for you to confirm it again.
16. **How many at once.** Up to two spare jobs per account at a time, inside the existing workload slider and
    "Pause everything" switch.
17. **At the reset.** No new job starts. A running job finishes, inside the time limit every unattended run already
    has (90 minutes by default).
18. **No duplicates.** The same ticket cannot be started twice, by a restart or by a second copy of Harness. In
    stage 2 the In Progress status is the marker other copies see. In stage 1 only your own teams' tickets run, which
    no other copy can see.

The numbers in rules 3 to 7 and 16 are fixed in code in this version. They become settings only if real use shows
one needs changing.

## 5. Not in this version

- **Code work.** A spare job researches and writes: its result is a written answer. A ticket to be built goes to the
  Plan Queue with the "Harness" label, as now. A spare job runs with auto-approve on, and the Codex read-only mode
  also cuts off the network, so "do not change existing files" is an instruction in the brief, not a lock.
- **Running a spare job on another computer.** Whether the tie to one account holds there is not yet proven.
- **Skipping tickets Linear marks as blocked.** You confirm each ticket yourself.
- **Running Plan Queue work on spare usage.** The queue would need three changes first: a saved worker list
  currently replaces any account named for a run, checkers are not tied to the worker's account, and there is no
  low-priority kind of run.
- **Picking up a stopped job where it left off.** It starts again.
- **Monthly limits** (Copilot, Cursor, Grok).
- **Jobs that repeat.** A weekly chore stays an ordinary automation.

## 6. The terms question

Jim's quotes are accurate (checked against the live pages on 2 December 2026). Anthropic's consumer terms ban access
"through automated or non-human means" except where Anthropic permits it, and the Claude Code page says plan limits
"assume ordinary, individual usage". Neither page mentions unattended or scheduled runs either way, so existing
unattended work in Harness sits in the same position. What this feature adds is a pattern: an account run close to
its weekly limit every week. This is a reading of the terms, not legal advice. The safeguards are rule 1 (off by
default, switched on one account at a time) and the amount kept back in rule 4.

## 7. What is reused, and what is new

Checked by reading the code on 3 December 2026. Lines marked (reported) came from a helper's read and must be
re-checked when the plan is written.

Reused, usage and accounts:

- Per-account weekly figures and reset times: `claude.weekly`, model-specific `claude.weekly-*`, `codex.weekly`
  (`src/main/core/system/provider-quota/claude-usage-endpoint-probe.ts:126-129`, `codex-usage-endpoint-probe.ts:174`).
  Latest reading per account through `getSnapshot(provider, accountProfileId)`, and a `quota-updated` event on every
  new reading (`src/main/core/system/provider-quota-service.ts:190-193`, `:441`) (reported). Forced refresh for one
  account: `refresh(provider, accountProfileId, { force: true })` (`:232-236`) (reported).
- Tying a session to accounts: `allowedAccountProfileIds` on session creation
  (`src/shared/types/instance.types.ts:580`, `:776`); failover stays inside that list
  (`src/main/providers/account-pool/account-failover-coordinator.ts:537-547`) (reported).
- Automatic work may not use paid credits and obeys each account's "Automatic use" setting
  (`src/main/providers/account-pool/provider-account-selector.ts:100-120`;
  `provider-account-routing-service.ts:427-429` (reported)).
- The paid-credit stop for sessions (`src/main/instance/instance-usage-overage-wiring.ts`; default off at
  `src/shared/types/settings-defaults.ts:275`).

Reused, Linear (programme steps 7.1 to 7.4, on main, live checks not yet run):

- The connection and the one function that calls Linear, reads only today
  (`src/main/plan-queue/linear/linear-call.ts:29-39`).
- Project-to-folder links (`linear/linear-folder-links.ts`) and per-team rules with the statuses James confirmed for
  started, handed back and landed (`linear/linear-team-rules.ts:92`, `:292`).
- Ticket listing, blockers and label matching (`linear/linear-tickets.ts`, `linear/linear-discovery.ts:12`, `:163`).
- The approved-text record, its hash and the brief built from it (`plan-queue-linear-ticket-hash.ts`,
  `plan-queue-ticket-brief.ts`). The existing ticket table is tied to Plan Queue items, so the plan keeps a small
  separate record for spare-time tickets.

Reused, running the job (recommended engine; the plan confirms it):

- The automation runner: run records, per-run time and token limits, the pause and workload checks inside `fire()`
  (`src/main/automations/automation-runner.ts:200-254`). A spare job is a one-time automation made from the
  confirmed brief, created by the service and never picked up by the scheduler.

New:

- A small main-process service that listens for usage readings and applies section 4. The decision itself is one
  pure function, so every rule can be tested with a table of cases.
- An optional account on an automation run. Today the runner never passes one (`automation-runner.ts:416-446`); a
  spare job passes `allowedAccountProfileIds: [account]` and an empty list of other providers, and is never retried
  automatically after a restart.
- A way to stop a running automation run from code for rules 6 and 7. The only public stop today is for
  "Pause everything" (`cancelRunForGlobalPause`, `automation-runner.ts:313-318`) (reported).
- The "Spare time" list with confirm on the Plan Queue page, the per-account switch and its status line.
- "Is one of my own sessions using this account": no such function exists. The service keeps the time of your last
  message per account, from the event sent whenever something is typed into a session.
- Stage 2 only: the two writes per ticket, through the programme's write-back (7.6), and the session without Linear
  tools (7.7). Neither is built here.

## 8. Open points, as settled for the plan

1. **The weekly figure.** The spare-usage decision reads the windows by name itself: the highest of the weekly
   windows for usage, `<provider>.weekly` for the reset time and `<provider>.5h`. A reading counts as fresh only
   when the weekly figure was really read, not when a session's rate-limit headers re-stamped it.
2. **A session's recorded account follows a failover** (`runtime-reconciler-account-handoff.ts:75-87`) (reported).
3. **Other computers:** stage 1 keeps spare jobs on this Mac. The tie to one account on a worker computer could not
   be checked while that code is being edited by another session.
4. **Run records:** the existing "started by" value `providerRuntime` is reused; no database change for it.
5. **How fast an unattended job uses the week** is still unknown. The first live week measures it.
6. **Codex** is not measured. The rules do not depend on the 5-hour link.
7. **Another session's uncommitted edits** in the account-pool files: the plan's cautions cover it.
8. **The per-account switch** is an optional field on the account record, absent meaning off.
9. **Stage 1 sessions lose Harness's own Linear connection but may still have Linear tools from elsewhere,** on
   James's own teams' tickets only, and spare jobs run with auto-approve on. James accepted both on 4 December
   2026.
10. **The live checks for the Linear connection and ticket preview** (26 in all) have not been run. The plan's live
    test runs the ones it leans on first.

## 9. Acceptance

Stage 1:

1. With every switch off, no spare job ever starts.
2. Rules 3 to 7 each pass a table of cases against the pure decision function, including every row of the table in
   rule 4 and the six leftovers in section 1.
3. A spare job's session is tied to exactly one account and is treated as automatic work. When that account cannot
   run it, the job stops and no session appears on another account or another provider.
4. A spare job never starts on, and is stopped before, an account at its weekly or 5-hour limit. The paid-credit
   setting is unchanged by this feature.
5. Only a ticket with the label, in one of James's own teams, that he has confirmed, is ever run. A ticket body that
   tries to give instructions reaches no prompt before he confirms it. A change after confirming holds the ticket.
6. Each ticket runs once. A stopped or failed job puts its ticket back on the list. After a restart, no ticket
   starts a second time and none is retried by itself.
7. "Pause everything" and the workload slider hold spare jobs as they hold other automatic work.
8. The Plan Queue page shows the list, the confirm control and each result; the Accounts page shows the switch, its
   paid-credits line and the status line.
9. Checks, lint, both builds and the full test suite pass.
10. Live, on one account near its reset: jobs start by rule, stay on that account, stop at the lines, and the week
    ends with less unused than the section 1 baseline for that account. This needs a real account and a rebuilt
    app, so it will be a live test.

Stage 2, added when 7.6 and 7.7 exist:

11. Starting a job marks its ticket In Progress with one note; finishing posts one result comment and moves it to
    the team's review status; stopping hands it back with one reason. A crash never produces a duplicate comment,
    and a person's own status change is never reverted.
12. The session working a ticket has no Linear tools.
13. A second copy of Harness does not start a ticket that is already In Progress.
14. No write reaches a client team before James has switched that team on.
