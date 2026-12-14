## Snapshot of capability-4eef3455-ba41-4a94-ac65-672933ae7e7c_history.md

# History: capability repair 4eef3455 (round 4 onward)

Rounds 1 to 3 and the runtime probe steps for the independent checker are in
`capability-4eef3455-ba41-4a94-ac65-672933ae7e7c_plan_history.md` beside this file.

## Round 4 (fix for verifier round 3)

Finding: a Claude refresh already waiting on CLI detection returned its local `cliNotInstalled` marker (empty windows)
after a live-test pin was set during the await; `storeSnapshot` refused the write, so the IPC answer and the stored
snapshot disagreed.

- Reproduced: new spec `a refresh already waiting on CLI detection answers with a pin set meanwhile` (starts
  `refreshProviderFamily('claude')` with an unresolved detection promise, pins 68%, resolves `false`) failed against the
  round 3 code with `expected true to be undefined` on `answer.cliNotInstalled`.
- Fix (`provider-quota-service.ts`, missing-CLI branch of `refresh`): after `storeSnapshot`, return
  `this.getSnapshot(provider, accountProfileId)`, the same as the success and failure paths already do. Unpinned
  behaviour is unchanged for the provider-level key (the marker passes `retainLastKnownQuotaWindows` and
  `clearElapsedQuotaWindows` untouched); for a pool account the answer now also carries `accountProfileId`, matching
  the stored and emitted snapshot.
- Added spec `a probe already in flight answers with a pin set meanwhile, whether it succeeds or fails` covering the
  other two await points; both already returned the pinned figures.

Checks (exit codes): `npm run test:quiet` on the 7 quota/live-test/route-usage specs 0 (164 passed); same spec with
the fix reverted 1 (the new test failed as expected), restored; `npm run checks` 0 (typecheck, typecheck:spec, lint,
ts-max-loc, ui-hints, build:main, build:renderer); `npm run verify:architecture` 0. No IPC or export changes, so no
generators needed re-running.

## Round 5 (fix for verifier round 1 of 3, after resume)

1. Stale inventory: `docs/generated/architecture-inventory.json` recorded 841 lines for
   `provider-quota-service.spec.ts`. The generator reads the git index, so it was regenerated with a temporary
   `GIT_INDEX_FILE` copy holding this round's edits (the real index is untouched; the coordinator commits). With that
   copy, `generate-architecture-inventory.js --check` and `npm run verify:architecture` exit 0. Against the real index
   (edits unstaged) `verify:architecture` exits 1 by construction; that clears when the coordinator commits.
2. Pin set while a refresh waits on detection that answers "installed": `refresh` now has a `pinned()` recheck after
   the CLI-detection await, after the probe resolves (before the `result == null` return) and in the catch path. The
   detection spec now runs for `installed` false and true and asserts the probe is never called; the in-flight spec
   adds a probe returning null. Both failed against the round 4 code (`installed: true: expected 1 to be +0`;
   `no reading: expected undefined to be 68`).
3. Spent window with unknown reset: `quotaEvidenceFromSnapshot` tracks spent weekly resets as undefined (none spent),
   null (a spent window has no reset) or the latest known spent reset; once any spent window is unknown,
   `weeklyResetsAt` is null, so `signInSpent` gives `resumeAt: null`. New specs: evidence (Fable spent, no reset ->
   null; Opus -> 9_000) and route usage via `liveTestClaudeSnapshot` with Fable's `resets_at` omitted
   (`{ usable: false, resumeAt: null }`; Opus usable). Both failed against the round 4 code.

Checks (exit codes): fixes reverted, the 3 specs: 1 (4 new tests failed as expected), restored; `npm run test:quiet`
on provider-quota-service, account-pool/, provider-quota/, route-usage, live-test handler and spare-usage specs: 0
(86 files, 1438 passed, Windows PC); `npm run checks`: 0; `npm run verify:architecture` with the staging copy: 0.
`generate:ipc` and `generate:aliases` re-run: no changes.

## Round 6 (fix for verifier round 2 of 3, after resume)

1. Retry after a pin: `refresh`'s `retryWithBackoff` attempt is now `async () => (pinned() ? null : probe.probe(...))`,
   so a transient failure (status 503) on the first call, with a pin set meanwhile, makes no second real probe call;
   the post-retry `pinned()` check then answers with the pinned figures. New spec: "a transient probe failure after a
   pin is set meanwhile does not retry the real probe" (asserts 1 probe call, answer 68).
2. Probe re-registered while waiting: the three post-wait guards (after CLI detection, after the probe, in the catch
   path) now test `pinned()` before `this.probes.get(probeKey) !== probe`. New spec: pin set and the Claude probe
   replaced through `registerProbe` while waiting on detection and while the probe is in flight, via
   `refreshProviderFamily`; answer 68, replacement probe never called.

Both new specs failed against the round 5 code (`expected 2 to be 1`; `detection: expected undefined to be 68`) and
pass with the fix.

Checks (exit codes): `npm run test:quiet -- src/main/core/system/provider-quota-service.spec.ts`: 0 (62 passed);
same with the round 5 service restored: 1 (the 2 new tests), fix put back; `npm run test:quiet` on provider-quota/,
provider-quota-service, live-test handler, route-usage and account-quota-evidence specs: 0 (32 files, 503 passed,
Windows PC); `npm run checks`: 0 (Windows PC); `generate:architecture` with a temporary `GIT_INDEX_FILE` copy holding
the edits, then `verify:architecture` with it: 0 (spec line count updated in the inventory). No IPC or export change.

## Round 7 (fix for the parked verifier finding)

Finding: `set` with `seven_day_opus` 10% plus a `weekly_scoped` limit for "Opus" at 100% returned success with
`claude.weekly-opus` at 10% and no reset; `parseUsagePayload` keeps the first figure for a window id and drops later
ones.

- Fix (`live-test-claude-snapshot.ts`): after parsing, the number of windows must equal the number of figures given
  (defined buckets plus limits); otherwise throw "Two figures name the same weekly allowance; give each model once".
  The handler already turns that throw into `LIVE_TEST_QUOTA_SNAPSHOT_REFUSED` before `pinLiveTestSnapshot`, so an
  existing pin is kept. Using the real parser's output avoids copying its id rules into the contract schema.
- Tests: `live-test-claude-snapshot.spec.ts` refuses legacy Opus + scoped Opus, legacy Sonnet + scoped "sonnet", one
  model listed twice, and "Fable 5" / "fable-5"; accepts the legacy buckets beside a different model's limit. Handler
  spec reproduces the verifier's exact payload after a Fable pin: refused, pinned windows unchanged.
- Checks: `npm run test:quiet --` the four affected spec files (127 passed, exit 0, Windows PC); `npm run checks`
  (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer all pass, exit 0, Windows PC).
- Not touched: the low-severity runbook link suggestion went to James.

## Round 8 (fix for verifier round 1 of 3, after resume)

Finding: pinning the 68% all-models / 100% Fable fixture emitted `quota-exhausted` and `quota-pacing-warning` for
`claude.weekly-fable` (the pacing one reaches the desktop notification service via `quota-handlers.ts`), and after
`clear` the same figures as real telemetry raised nothing, because `pinLiveTestSnapshot` went through `storeSnapshot`,
whose threshold/pacing checks and `lastUsed` memo kept the fixture's alert keys.

- Fix (`provider-quota-service.ts`): `pinLiveTestSnapshot` adds the pin, sets the provider snapshot and emits
  `quota-updated` only. No `checkThresholds` / `checkPacing`, no `detectWindowResets`, so `alertedKeys`,
  `pacingAlertedKeys` and `lastUsed` keep their pre-pin real values. `storeSnapshot`'s normalisation is not needed:
  the fixture always has windows and every reset is validated to be in the next 8 days. Release is unchanged (its
  marker has no windows and `ok: false`, so it never touched alert state). Stale comment on release removed.
- Test (`provider-quota-service.spec.ts`): pins the verifier's fixture via `liveTestClaudeSnapshot`, expects the
  windows published and no alert; after release, ingesting the same figures raises the weekly warning, the Fable
  exhausted and the Fable pacing alerts. Confirmed it fails against the previous service code (3 alerts on pin) and
  passes with the fix.
- Checks: `npm run test:quiet --` the five quota/live-test spec files (150 passed, exit 0, Windows PC);
  `npm run checks` (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer, exit 0,
  Windows PC). No IPC or alias change, so no generators needed.

## Round 9 (fix for verifier round 2 of 3)

Findings: (1) `docs/generated/architecture-inventory.json` recorded 946 lines for `provider-quota-service.spec.ts`
(checkpoint index gives 975), so `npm run verify:architecture` failed. (2) Setting and clearing the fixture while the
Claude login stayed expired produced a second reauth notification: the pin and the "cleared" marker emitted
`quota-updated` without `needsReauth`, which cleared the transition latch in `quota-handlers.ts`.

- Fix 2 (`provider-quota-service.ts`): `releaseLiveTestSnapshot` sets and emits the cleared marker while the pin is
  still held, then drops the pin and refreshes. Same snapshot as before (the marker has no windows and `ok: false`, so
  `storeSnapshot`'s normalisation, reset detection and alerts were no-ops for it). `isLiveTestPinned` documents the
  rule: while true, every provider-level `quota-updated` is fixture data. `quota-handlers.ts` forwards it to the
  renderer as before but returns before the reauth latch for provider-level events while pinned.
- Test: new `src/main/ipc/handlers/__tests__/quota-handlers-live-test-reauth.spec.ts` wires the real
  `ProviderQuotaService` to `registerQuotaHandlers` (Electron and notifications mocked), reproducing the verifier's
  sequence: two expired refreshes, pin, clear, real refresh still expired, expects one notification; second case
  checks a real recovery after the fixture still lets a new expiry notify. With the handler line removed the first case
  fails (expected 1, got 2); with it, both pass. Existing handler spec mock gained `isLiveTestPinned`.
- Fix 1: `generate:architecture` run against a temporary index copy with all working changes added (the generator
  reads the git index), then `verify:architecture` against it: exit 0. The real index was left untouched.
- Checks: `npm run test:quiet --` quota-handlers-live-test-reauth, quota-handlers, provider-quota-service,
  live-test-quota-snapshot-handlers specs (91 passed, exit 0, Windows PC); `generate:ipc`, `generate:aliases` (no
  change); `npm run checks` (all 7, exit 0, Windows PC).
