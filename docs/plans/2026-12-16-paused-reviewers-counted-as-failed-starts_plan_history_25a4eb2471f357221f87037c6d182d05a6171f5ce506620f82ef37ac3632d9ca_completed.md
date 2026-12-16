## Snapshot of 2026-12-16-paused-reviewers-counted-as-failed-starts_history.md

# History: paused reviewers counted as failed starts

## Round 1 (16 December 2026)

- Root cause confirmed in `spawnQueueChecker`: the `readyPromise` rejection handler counted every error that was not one of the spawn-call errors. `stopInstance` (pause, cancel, move, set-aside) terminates the session and the first turn rejects with an ordinary `Error`.
- Fix: `PlanQueueCheckerStarts` in `plan-queue-checker-spawn.ts`; the flow owns one instance (`checkerStarts`) and passes it as `deps.starts`. `begin` after the session is tracked, `settle` when the start resolves or rejects, `reportFailed` from `onVerifierOutcome` for a `failed` outcome (replaces the direct `failingStart` call, same return), `stoppedByQueue` = no registered role and not reported failed. `stopInstance` is the only caller of `unregisterRole`, so no role means the queue stopped it.
- `plan-queue-item-flow.ts` stays at 948 lines (ratchet ceiling 898 + 50): two short dependency lines were joined.
- New spec `plan-queue-paused-reviewers-flow.spec.ts`: two reviewers stuck in their first turn. Pause leaves Codex in use (without the fix: `outProviders()` = codex, as in the 02:04 incident). Two reviewers set to `error` status still leave Codex out.
- Unit cases added to `plan-queue-checker-spawn.spec.ts`; hand-built deps in `plan-queue-run-hold.spec.ts` and `plan-queue-usage-wait-flow.spec.ts` gained `starts`.
- Mutation check: forcing `stoppedByQueue` to false fails the new pause test and the new unit test.
- Runs: `npm run test:quiet -- src/main/plan-queue` 226 files, 4174 tests passed; `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) all passed.
- Behaviour note: a provider-limit stop during the first turn is also a deliberate queue stop, so it no longer counts either.

## Round 2 (16 December 2026): verifier finding 1

- Finding: `track()` runs its first status check synchronously and can report an already-errored reviewer through `onVerifierOutcome` -> `reportFailed` before `begin()` had registered the start, so the failure was dropped and the later rejection looked deliberate (role gone after `finishVerification`).
- Fix: `deps.starts.begin(instance.id)` now runs before `deps.host.tracker.track(instance.id)` in `spawnQueueChecker`.
- New test in `plan-queue-paused-reviewers-flow.spec.ts`: reviewers created already in `error` status; Codex must still be counted out. With the old order it fails (`expected false to be true`); with the fix it passes.
- Runs: paused-reviewers-flow + checker-spawn specs 23 tests passed; `typecheck`, `typecheck:spec`, `lint` passed.
