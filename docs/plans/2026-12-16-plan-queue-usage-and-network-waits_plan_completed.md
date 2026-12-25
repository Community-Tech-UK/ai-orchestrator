# Plan: Plan Queue jobs wait for usage and for the internet instead of being set aside

## Status

On main: yes (this landing commit). Closed on 25 December 2026.
Done:
- Cancel or Pause arriving while a failed worker is closing now holds the job (Cancel then records it as cancelled), not `worker-error`. This covers any failed worker turn, as the checker path already did.
- Pause no longer waits for an internet check already in flight.
- Check 3 of [the live check](2026-12-16-plan-queue-usage-and-network-waits_livetest.md) has a recipe that changes no computer's network, and it passed on the test Mac on 25 December. New test tooling for it: `disposable-worker.js start --claude-stand-in`.

Decisions: the throwaway worker's `claude` is a stand-in that copies Claude's labelled connection error; a real Claude's error is Check 1's job.

Open: Check 1 of the live check (real Claude, cut under a busy turn) on a copy built from this code. Evidence: `_history.md`.

## Fault 1: a Claude refusal seen only in the usage reading sets the job aside

When a Claude stream error carries no quota or rate-limit fields, but the live usage reading shows the account is refused, `handleInstanceAdapterError` recognises the limit (`src/main/instance/instance-provider-limit-detection.ts`) and `tryParkOnProviderLimit` parks the instance with a known reset. The queue's tracker (`plan-queue-instance-tracker.ts`) has already reported a failed turn and dropped its entry before that park event arrives, so `plan-queue-item-flow.ts` parks the job as `worker-error`.

Required: the job enters its ordinary usage wait, whichever of the two events arrives first. A stream error that is not a usage limit still counts as a failed turn. Workers and checkers both.

## Fault 2: a review can be moved to a reviewer already taken out of service

After a two-hour usage wait, `applyUsageMove` (`plan-queue-usage-move.ts`) chooses the next provider without looking at checker health. Only the real start selection (`plan-queue-checker-routing.ts`) does. With Codex out of usage and Claude held out after failed starts, the move promises Claude, excludes Codex, and the next selection then finds nobody, so the job parks.

Required: the move uses the same health rule as the real selection. If no healthy reviewer has usage, nothing is moved or excluded and the job keeps waiting.

## Fault 3: a Mac asleep or offline sets jobs aside as "did not report"

On 16 December two workers (`917843c1`, `297c81a4`) started as the Mac went to sleep. Each turn during a brief maintenance wake replied only `API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)`. `PlanQueueWorkerReports.afterTurn` counted each as a turn that ended without a report, spent both reminders, and parked the jobs as `worker-error`. No worker had read its task.

Required:

1. A worker or checker turn whose whole output is a connection failure does not use up a reminder and does not park the job as a worker or checker fault. The job waits for the network, then the same prompt that went unanswered is sent again.
2. Recognise it by Claude's own label, never by reading prose. Claude marks an error reply it wrote itself with `isApiErrorMessage: true`, `error: "server_error"` and model `<synthetic>`; all 17 connection failures in this project's transcripts of 13 to 17 December carry all three, and nothing a worker writes does. Carry that label on the output from `processClaudeAssistantMessage` (`src/main/cli/adapters/claude-assistant-message.ts`) to the tracker. A labelled reply that the existing `isTransportFailureOnlyOutput` also recognises is a connection failure; an unlabelled one never is, whatever it says. Confirm the label on Claude's live stream, not only in its saved transcript, before relying on it. Undo this branch's changes to `transport-failure.ts` unless a labelled connection message isn't recognised by the shared list. Other tools' turns are treated as they are on main. Use `src/main/runtime/network-readiness.ts` to wait.
3. Pause, cancel and end time still work during the wait. A wait survives the Mac sleeping, and time asleep does not use it up.
4. It can't repeat for ever: if the network is reachable and turns still fail this way several times running, the job parks with a reason that names the connection, not a missing report.

## Fixed from the review of 17 December

- After the 15-second retry pause, check the network once more before sending; if it has gone, wait as usual.
- A checker that reaches the limit of three parks the job naming the connection. It is not replaced by another checker first.
- A usage move reads the reviewer's health once, with nothing awaited between that reading and saving the move. A reviewer going out of service after the save is accepted and needs no further handling.
- The live check's step 1 must use something the tester can see: the fixture listing has no worker state, so use `planQueueGet` with the run id or the Plan Queue row.

## Acceptance

- A test that an unlabelled worker reply such as `Error: connection reset. Regression tests pass.` still gets the ordinary reminder, and that labelled `Connection refused ... (ECONNREFUSED)`, `Connection lost mid-response.` and `Can't reach the API server ... (ENOTFOUND)` replies wait.

- A failing test first for each fault, driving the real tracker, flow and selection code rather than stubs of them.
- Fault 1 covered in both event orders. Fault 2 covered with a held-out provider, and with a healthy one that still gets the move. Fault 3 covered for a worker and a checker, a real answer after the network returns, a genuine missing report (two reminders, unchanged), and pausing during the wait.
- The project's checks and full test suite pass.

## Not in scope

Connection failures in tools other than Claude. Keeping the Mac awake while jobs run, and any change to how usage limits are detected outside the queue.


> Plan Queue parked work: `queue/2026-12-16-plan-queue-usage-an-921fd2` — 24 commit(s), reason: round-limit.

> Closure history: `2026-12-16-plan-queue-usage-and-network-waits_plan_history_6661c4536a1c44c35d3d170ec252d571961989595447aa53fb1948507ae74d5e_completed.md`.
