# Let a Set aside agent use the worker computers when its folder has no Linear tickets

## Status

On main: yes (this landing commit)
Implemented and verified in the queue worktree on 12 December 2026; two live checks remain in [the livetest document](2026-12-12-set-aside-agent-pc-access_plan_livetest.md). Built: `mayHoldLinearTicketText` beside `isLinearRunSession`; metadata key `planQueueSetAsideTicketFree`, set in `startOnce` when no job is a ticket (item `sourceKind: 'linear'` or run `kind: 'tickets'`) and removed by `clearTicketFreeMark` before `review` (page), `clear` (failure text) and `plan_queue_status` (a ticket run) hand over ticket details; the `run_on_node` guard uses the predicate. `adapter-factory` needed no change (the child has no parent link, so is no Linear run session). Evidence: the history file.

## Why

Every Set aside agent counts as a session working on a Linear ticket (`isLinearRunSession` in `src/shared/utils/linear-run-session.ts` treats the `planQueueSetAsideFolder` marker as the mark). Such a session may not start a session on another computer, because a session there keeps whatever Linear tools that computer has, and ticket text could ask it to act in Linear as James (spec: 2026-12-05 sessions working on a Linear ticket get no Linear tools). The rule is right for sessions that hold ticket text. But a Set aside agent in a folder whose set-aside jobs are all plan files has never seen ticket text, and the rule still blocked it. On 12 December 2026 the ai-orchestrator Set aside agent could not copy a script onto windows-pc (`run_on_node blocked: This session works on a Linear ticket, so it can only run on this Mac ...`, from `orchestrator-tools-step.ts`), and James had to do the step by hand.

## Design

Split "this session gets no Linear tools" from "this session may hold ticket text".

1. A Set aside agent keeps getting no Linear tools of its own. Tools are fixed when its CLI starts and a ticket can be set aside later, so this part does not change.
2. A new Set aside agent records whether it has seen a Linear ticket job. When `startOnce` in `src/main/plan-queue/plan-queue-set-aside.ts` starts an agent and none of the folder's set-aside jobs comes from a Linear ticket, its metadata records that it is ticket-free. A job comes from a Linear ticket when its item has `sourceKind: 'linear'` or its run has `kind: 'tickets'`; check which signal is reliable for older items and use both if needed.
3. The record is one-way. When `review` (the agent's `plan_queue_set_aside` call) or any other route that hands the agent a job's details is about to return a job from a Linear ticket, the agent stops being ticket-free first, before the details are returned, and never becomes ticket-free again. Check every route that hands the agent job details, such as `clear`, not only `review`.
4. A session without the new record is treated exactly as today. That covers agents saved before this change, which session continuity and History may revive.
5. The "may not start a session on another computer" refusals ask the new question: does this session work on a Linear ticket, or is it a Set aside agent that is not ticket-free? Today they are the `run_on_node` guard in `src/main/app/orchestrator-tools-step.ts` and `assertLinearRunPlacement` in `src/main/cli/adapters/adapter-factory.ts`. A child takes its parent's mark (`instance-create-builder.ts`), so trace how a `run_on_node` child is created and make sure a ticket-free agent's child on another computer is not refused there, while a ticket-exposed agent's child still is. A child started on another computer is not a Linear run session, because it never sees ticket text through this agent.
6. Leave cross-session messaging (`reachesLinearTools`) as it is. James asked only about the worker computers.

Keep the change small: one predicate in `linear-run-session.ts` beside `isLinearRunSession`, one metadata key, the start and review changes, and the two guards. Note that another session had uncommitted edits in `plan-queue-set-aside.ts` and its spec on 12 December; work from main as it is when you start.

## Acceptance

- A Set aside agent started in a folder whose set-aside jobs are all plan or live-test documents can call `run_on_node`, and the child session on the other computer is created. Unit tests prove the guard and the child-creation path.
- A Set aside agent started in a folder with a Linear-ticket job is refused exactly as today.
- A ticket-free agent whose folder later gets a Linear-ticket job is marked before that job's details reach it, and its next `run_on_node` is refused. A unit test covers the order.
- An agent with no record (saved before this change) is refused as today.
- The agent itself still gets no Linear tools in every case. Existing tests for that still pass unchanged.
- A session working on a Linear ticket (a ticket run's sessions and their children) is refused as today.
- `npm run checks` and `npm run test:quiet` pass.

## Live check

Defer to a `_livetest.md` (it needs the rebuilt app): in the rebuilt app, press Sort out on a folder whose set-aside jobs are all plan files, ask the agent to run a harmless read-only command on windows-pc with `run_on_node` (for example list a folder), and check it starts. Then check that a folder with a set-aside Linear-ticket job still gets the refusal.

> Closure history: `2026-12-12-set-aside-agent-pc-access_plan_history_cb355fe0862c2aae5d546fb2f38d3eee92df6a464f7946af4a839f76794f19a5_completed.md`.
