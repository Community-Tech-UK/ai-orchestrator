# Sessions working on a Linear ticket get no Linear tools (programme step 7.7) - spec

Plan: [2026-12-05-linear-run-sessions-no-linear-tools_plan_completed.md](2026-12-05-linear-run-sessions-no-linear-tools_plan_completed.md)

## Status

Spec written 5 December 2026. Implements step 7.7 of
[2026-11-03-plan-queue-autonomy-and-linear_plan.md](2026-11-03-plan-queue-autonomy-and-linear_plan.md) under James's
Decision 4 (answer "a", 8 November 2026), widened to cover the spare-time runs built on 4 and 5 December.

Completed 5 December 2026. Acceptance 1 to 11 are built and covered by tests; 3 and 4 were proved with the installed
CLIs (`scripts/probe-linear-tools.ts`). Acceptance 8 and 11 were changed or added while building. The checks that
need a real run are deferred to the plan's live checks
([2026-12-05-linear-run-sessions-no-linear-tools_plan_livetest.md](2026-12-05-linear-run-sessions-no-linear-tools_plan_livetest.md)).

## Why

Since 4 December 2026, moving a ticket in James's private ORC team to "Ready for Harness" approves it for Harness to
build in spare time. Linear does not record who moved a ticket, so Harness trusts any move it sees. Every AI session
that has Linear tools signs in to Linear as James. So a session that works on a ticket could approve another ticket,
or close, edit or comment on any ticket in COM as James, for example because a ticket's text told it to.

The sessions that work on a ticket do not need Linear: Harness gives them the ticket text in a brief and makes every
Linear change itself, from the main process, through its own connection.

## Who loses Linear

Every session a Linear ticket run starts ("a Linear run session"):

- Plan Queue runs of kind `tickets`, whether James started them from the page or spare time started them after a
  ticket reached "Ready for Harness".
- Every role in such a run: the triage session, workers, the step-up worker, checkers, and any other session the
  Plan Queue starts for that run. Every Set aside agent too: it serves a whole folder, and a ticket's work can be set
  aside there after it starts.
- Any session one of those sessions starts (child sessions, at any depth), including every session of a Plan Queue
  run it starts. That run records it, so a session started after the starting session has gone is one too, and the
  run uses only Claude or Codex.
- The same session after a restart, resume, respawn, provider swap or revival. The rule is part of the session's spawn
  options, not a one-off step at creation.

## Who keeps Linear

Every other session, unchanged: James's own chats, automations (several use Linear on purpose, for example the BinsOut
checks that comment on COM tickets and read JAM-146), Plan Queue runs of plan or live-test files, loops, and their
children. This is a decision, not a gap: James chose on 8 November that only Linear run sessions lose Linear. The
remaining exposure (an agent in one of those sessions moving a ticket to "Ready for Harness") is recorded in the
decision document with the reason, and agents are told never to do it in `~/.claude/docs/linear-ticket-writing.md`.

## Routes that must be closed for a Linear run session

1. Harness's own Linear connector (the "linear" connector in Harness's connector list), matched by its address, not
   its name (`isLinearConnectorRecord`). It is left out of the session's connector bundle and its grant, so the
   session can neither see it nor fetch its address and token.
2. Harness's per-folder workspace connectors whose address is Linear's.
3. Claude's own servers: claude.ai account connectors (tools named `mcp__claude_ai_Linear__*`), and Linear servers in
   the user's or the project's Claude configuration.
4. Codex's own servers in the user's `config.toml` and in a project's `.codex/config.toml`, and any account connectors
   Codex offers.
5. Every other provider's own configuration and account connectors.
6. The Browser Gateway, if Linear run sessions get it: Linear's web addresses (`linear.app`) are refused for them.
7. Remote computers (the Windows PC, the test Mac): each rule above applies there too.

A provider for which a route cannot be closed, or not proven closed, is not used for Linear runs. The routing step
refuses it with a plain reason, in the same way a provider the team does not allow is refused today.

## Acceptance

1. **The Harness connector is gone.** Given a Linear run session on any provider, its connector bundle has no Linear
   connector and a call to `connectors.connection` for the Linear connector is refused with the existing "not given to
   this session" error. A session that is not a Linear run session still gets the connector as before.
2. **Workspace connectors.** Given a workspace connector at Linear's address in the run's folder, a Linear run session
   does not get it, and other sessions in that folder still do.
3. **Claude.** Given a Linear run session on Claude, the tools the CLI reports at start (the `system` `init` event's
   tool list) contain no tool from any Linear server, whichever route it came by, and every other tool the session
   would otherwise have is still there.
4. **Codex.** Given a Linear run session on Codex, the configuration Harness builds for it has no Linear server, and
   the session's tool list (as Codex reports it) has no Linear tool.
5. **Other providers.** Each other provider is either proven as in 3 and 4, or refused for Linear runs with the
   sentence: "<Provider> can't be used for Linear tickets: Harness can't take Linear's tools away from its sessions."
   A team's provider list on the Plan Queue page offers only the allowed providers and names the refused ones in one
   line with the same reason ("A, B and C can't be used for Linear tickets: Harness can't take Linear's tools away
   from their sessions.").
6. **Children and restarts.** Given a Linear run session that starts a child session, or is restarted, resumed,
   respawned or revived, the new or restarted session also has no Linear tools.
7. **Remote computers.** Given a Linear run session placed on another computer, acceptance 1 to 6 hold there, or the
   session is kept on a computer where they do.
8. **Browser.** The Browser Gateway cannot refuse one address for one session, so a Linear run session gets no
   browser tools at all (no Browser Gateway, no chrome-devtools attach, no Claude in Chrome) and no desktop control;
   other sessions are unaffected. (Changed while building, as the plan's Step 6 allowed.)
9. **Harness's own Linear calls still work.** Spare time's moves and comments, the ticket list, and the ticket checks
   before each round keep working (they run in the main process, not in a session).
10. **The decision is recorded.** `docs/decisions/rejected/provider-and-account-policy.md`, entry "Strip James's
    plugins and servers from machine-started Codex", notes the Linear run exception and the date, and states which
    sessions still keep Linear and why.
11. **No hand-off to a session that keeps Linear.** A Linear run session cannot create or change a scheduled job, or
    bring one forward; cannot start a session on another computer; and cannot message a session that has Linear's
    tools. Each is refused with a plain reason. (Added while building, after the completion check found them.)

## Not in scope

- Taking Linear away from automations, James's chats or plan-file runs (see "Who keeps Linear").
- Stopping an agent that goes looking for a Linear sign-in on the computer through its command line. This removes
  normal tool use, not a determined agent.
- Recording who moved a ticket in Linear (Linear's tools do not expose it).
