# Plan: a reviewer the queue stops on purpose is not a failed start

## Status

On main: yes (this landing commit)
Built and checked in the worktree; waiting for the independent verifier. `PlanQueueCheckerStarts` (in `plan-queue-checker-spawn.ts`) remembers, only while a reviewer's start is pending (registered before `track`, so a failure found in the tracker's first status check is remembered too), that the tracker reported it failed. The `readyPromise` rejection handler skips the count when the session has no role (only `stopInstance` unregisters one) and was not reported failed. Provider-limit stops mid-first-turn are now also not counted (a deliberate move). Tests: `plan-queue-checker-spawn.spec.ts` and the new `plan-queue-paused-reviewers-flow.spec.ts` (real `stopInstance`; includes a reviewer already errored at `track`; fails without the fix). Not filed in the register, which was not touched. Evidence: `_history.md`. No live check needed.

## What happened (16 December 2026, installed app)

- At 02:04:24 the Plan Queue was paused shortly before James restarted Harness. The pause stopped every running reviewer. Five Codex reviewers were still in their first turn, which a Codex session's `readyPromise` covers, so each `readyPromise` rejected with "Codex app-server runtime closed" (the log's `textHash` 1705f66373aa5726 is the hash of that text).
- `spawnQueueChecker` (`src/main/plan-queue/plan-queue-checker-spawn.ts`, the `readyPromise` rejection handler) passed each one to `noteCheckerStartFailed`. The second one left Codex out of the reviewer choice for a day. Event: `checker-left-out` at 02:04:24.
- At 02:22:10 another job parked `no-diverse-verifier`, because Codex was its only different-family reviewer. Codex itself was fine.

`failedStartCounts` already ignores app shutdown, a user close and a paused run when the *spawn call* throws those errors. It does not see a stop that comes after the session exists, because the rejection is then an ordinary `Error`.

## Required behaviour

1. When the queue itself stops a reviewer session (pause, cancel, end time, a change of providers with "move in progress", set aside, or any other deliberate stop through `stopInstance`), the later `readyPromise` rejection does not count against the provider.
2. A reviewer that fails by itself still counts, on both existing paths (the spawn call throws, or `readyPromise` rejects). This includes one whose process error or exit is reported by the instance tracker first, so that `finishVerification` stops the session before `readyPromise` rejects. Do not decide from `tracker.isTracked()` or from the registered role alone: `PlanQueueInstanceTracker.fail()` drops tracking for real failures, and `finishVerification` calls `stopInstance` for them as well.
3. Nothing else changes: the errored-round count, the account handling (LT-1277), the Linear-folder rule and the daily trial stay as they are.

Keep it small. One way: the flow remembers sessions that ended by themselves (a `failed` outcome in `finishVerification`), and the rejection handler skips the count when the session was stopped without one.

## Tests

In `plan-queue-checker-spawn.spec.ts`, and in a flow-level spec that uses the real `stopInstance`:

- Pausing a run whose two reviewers are still in their first turn leaves the provider in use. This must fail before the fix.
- A process exit reported by the tracker before `readyPromise` rejects still counts.
- The existing cases stay unchanged and pass.

## Done when

- The behaviour above is in place with those tests.
- The plan-queue specs, type checks and lint pass, then the normal queue checks.

> Closure history: `2026-12-16-paused-reviewers-counted-as-failed-starts_plan_history_25a4eb2471f357221f87037c6d182d05a6171f5ce506620f82ef37ac3632d9ca_completed.md`.
