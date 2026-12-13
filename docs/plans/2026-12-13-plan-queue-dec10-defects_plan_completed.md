# Fix five Plan Queue defects found in the 10 December live checks

## Status

Implemented 13 December 2026 in the root checkout (James asked for it here, so the queue run was cancelled and its partial
work carried over). LT-1287 is out of scope: the Plan Queue live-check job repairs it. Live checks:
[livetest](2026-12-13-plan-queue-dec10-defects_plan_livetest.md).
- LT-1282: fixed on main on 11 Dec (LT-1310, `weeklyWindowAppliesTo`); main's LT-1269 tests cover the figures. Added a Plan Queue
  regression test in `plan-queue-route-usage.spec.ts`.
- LT-1277: `planQueueRouteUsage` asks Copilot routing (`checkRouteForSpawn`, no route event) and returns `blocked`;
  `applyAccountRules` passes a blocked checker over with a logged reason. A checker whose start fails for an account reason
  (not "every account at its limit") goes to the next checker via `moveOffReviewer` in `plan-queue-checker-spawn.ts`, with no
  round. `onVerifierOutcome` holds a checker's `failed` outcome while its start is failing (`failingStart`), because the
  error status arrives before the start rejects; a spawn-rollback test pins that order. The "moved off" reason no longer
  claims no usage.
- LT-1286: `PlanQueueWorkerSessions.watch` ignores a start-up rejection during shutdown.
- LT-1278: the item DTO carries `heldFor`, parsed from the hold note by `usageHoldOf`; row and summary say "Waiting for usage" or
  "Waiting for an account". No stored reason field: the note is written in one place.
- LT-1289: the start record uses `workerModelRoutedTo`, in `queueWorkerChoices` order (step-up, move, ranked workers).
Done: checks clean, full suite 57,711 passed (Windows PC), independent review PASS. Remaining items are live checks only.

## Why

The 10 December Plan Queue live checks reproduced six defects. Each has a full write-up (observed behaviour, root cause, required
behaviour and acceptance) in `docs/plans/livetest-remediation-register.md` in the root checkout, under `## LT-1277` and so on. Read
those sections from the root checkout's copy (`/Users/suas/work/orchestrat0r/ai-orchestrator/docs/plans/livetest-remediation-register.md`):
the entries are not on main yet. The root causes below were confirmed against main on 13 December 2026.

## Work

Treat each item as a bug: reproduce it in a unit test first, then fix it.

1. **LT-1282 (P1). One model's spent weekly allowance blocks all of Claude.** `quotaEvidenceFromSnapshot`
   (`src/main/providers/account-pool/account-quota-evidence.ts`) takes `weeklyPct` as the highest of every window whose id or label
   says weekly, including the per-model windows (`claude.weekly-opus`, `claude.weekly-sonnet`, `claude.weekly-<model>`).
   `usageVetoFor` (`provider-account-selector.ts`) then vetoes the whole provider. Required: the provider-wide decision uses only the
   all-models windows (five-hour and "Weekly (all models)"). A per-model window stops only sessions on that model. Keep the
   per-model check where a model is known, for example the Plan Queue's `signInSpent` (`plan-queue-route-usage.ts`). Its own comment
   already says a model window "never stops a whole provider", so make the code match. Tests: the 10 December figures ("Weekly (all
   models)" 68%, "Weekly (Fable)" 100%) give no provider veto; a Plan Queue job on another Claude model may start; a job on the spent
   model still waits.
2. **LT-1277 (P2). An automatic checker can be a signed-out provider, and the job is set aside.** `selectPlanQueueVerifier`
   (`plan-queue-verifier-select.ts`) never checks a non-pooled provider's sign-in, so a signed-out Copilot looks usable. The spawn
   then fails on the account binding as an ordinary start error, and the job is set aside as `verifier-unreliable`. Required: the
   automatic choice skips a provider whose account cannot start a session, with a logged reason, and takes the next eligible
   checker. Also, a checker that fails to start for an account reason tries the next checker instead of setting the job aside. Use
   the sign-in state Harness already holds (for Copilot, the account binding or startup capability check); don't add a new probe.
   Tests: selection with a signed-out Copilot picks another checker; an account-reason start failure moves on to the next checker.
3. **LT-1286 (P2). A normal quit can set aside a job whose Codex worker is still on its first turn.**
   `PlanQueueWorkerSessions.watch` (`plan-queue-worker-sessions.ts`) treats a `readyPromise` rejection as "worker failed to start"
   without checking `tracker.isShuttingDown()`, unlike `PlanQueueInstanceTracker.fail` and the checker path in
   `plan-queue-checker-spawn.ts`. Required: while the app is shutting down, that rejection leaves the job as it is (`working` or
   `fixing`) for restart recovery. Test: shutting down, then a rejected `readyPromise`, leaves the item `working` with no park.
4. **LT-1278 (P3). A job waiting for usage is labelled "Paused".** The page labels every held job (`heldAt` set) as "Paused"
   (`plan-queue-item-list.component.html`, and `planQueueStateCounts` in `plan-queue-run-list.component.ts`), whatever the hold's
   reason. Required: a job held because its provider has no usage, or because no account can start it, is labelled as waiting for
   usage or for an account, with its next-try time, in both the job row and the run summary. "Paused" stays for James's own pause.
   Find how the hold records its reason (the `usageWaitNote` set by `holdUnlocked` in `plan-queue-item-flow.ts`). Don't match on note
   text if a structured reason exists or can be added cheaply. Read `docs/screen-and-wording-guide.md` before changing any wording.
   Tests: a component or store spec for both labels and the summary count.
5. **LT-1289 (P3). A moved job's start record names the old provider's model.** In `plan-queue-item-flow.ts`, the worker start calls
   `recordSessionStart(..., started?.currentModel ?? run.workerModel)`. A Codex session has no `currentModel` yet, and after a usage
   move `run.workerModel` belongs to the provider the job left. Required: record the model the worker was actually routed to (the
   move's choice, else the run's choice for that provider), or null when it isn't known yet. Never record another provider's model.
   Test: a job with `usageMove.worker` `{ provider: 'codex' }` in a run whose worker model is a Claude model records null or the Codex
   model.

## Limits

- Don't touch `plan-queue-instance-tracker.ts` or its spec. The LT-1287 repair owns them.
- Another session has uncommitted changes in `src/main/instance/instance-provider-limit-detection.ts`,
  `instance-provider-limit-handler.ts`, `instance-lifecycle.ts`, `instance-communication.ts`,
  `lifecycle/initial-prompt-recovery.ts` and `providers/account-pool/account-telemetry-bridge.ts`. Don't change those files. None of
  the five fixes needs them.
- Don't edit `docs/plans/livetest-remediation-register.md` on this branch, because main doesn't have these entries yet. Record each
  fix (what changed, which tests) in this plan's Status block. The session that queued this plan copies that into the register.
- Each fix is the smallest complete change. No new settings.

## Acceptance

- Each of the five items has a unit test that fails before its fix and passes after.
- `npm run checks` and `npm run test:quiet` pass.
- The live parts go into `2026-12-13-plan-queue-dec10-defects_plan_livetest.md`, because they need a rebuilt app: LT-1282 (a job on
  another Claude model starts while one model's weekly window is spent), LT-1277 (a run with a signed-out Copilot and automatic
  checkers lands with another checker), LT-1286 (two Codex workers on their first turn both resume after a quit, three times),
  LT-1278 (the page shows waiting for usage, not Paused), and LT-1289 (a moved job's start record). Use the register's acceptance
  text for each.

