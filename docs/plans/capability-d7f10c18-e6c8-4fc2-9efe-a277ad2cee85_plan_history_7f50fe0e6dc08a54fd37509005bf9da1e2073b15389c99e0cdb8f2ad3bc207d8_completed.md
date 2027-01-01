## Snapshot of capability-d7f10c18-e6c8-4fc2-9efe-a277ad2cee85_history.md

# History: capability repair d7f10c18-e6c8-4fc2-9efe-a277ad2cee85

## Round 1 (31 December 2026, worker)

### Missing action
- `docs/plans/2026-10-20-oct2-phaseE-calm-screen_livetest.md:93` and `:409` (19 December): five real Max-effort turns, each row written 17 to 44 ms before the switch to low took effect. The late ordering never occurred. I relied on that record and did not re-run those trials.
- Call path: `InstanceCommunication` complete handler captures identity, then `recordCompletionCost`; only an errored resident turn is deferred (`claude-cli-adapter.ts`, `completeResidentTurn`). No existing live-test control holds usage; the Claude stand-in's results book at once.
- Permissions: the control is registered only in a verified live-test copy, like the other `liveTest*` controls. No approval or production path changed.

### Built (worktree)
- New: `src/main/instance/live-test-usage-hold.ts`, `src/main/ipc/handlers/live-test-usage-hold-handlers.ts`, `src/preload/domains/live-test-usage-hold.preload.ts`, `src/main/app/live-test-profile-folder.ts` (rule moved out of the multi-verify handler and shared), four spec files.
- Changed: `communication-completion-cost.ts`, `instance-communication.ts` (argument only; the file is at its line limit), `instance-handlers.ts`, `preload.ts`, `instance.channels.ts`, `quota.schemas.ts`, generated channels and architecture inventory, runbook row.

### Verification
- Baseline before editing: 11 files, 77 tests passed.
- `npm run test:quiet -- <new specs, multi-verify spec, communication-completion-cost, instance-communication>`: 44 files, 453 tests passed (Windows PC).
- `npm run generate:ipc`, `npm run generate:architecture`: exit 0.
- `npm run checks`: all seven passed (final run on the Windows PC). An earlier attempt was cut off by the tool's 10 minute limit while waiting for a test machine.
- After the two runtime probes, the hold's timer construction was tidied (no behaviour change); the tests and checks above were run again after it.

### Runtime probes (dev copies from tree 5647d71bf3805378c9da49f0c1a24426c928755e)
Test Mac, `--mac --needs claude`, real Claude, one turn (port 9571, copy stopped):
- Arm refused for a session outside the profile; a second arm refused.
- `armed` 20:21:49.848Z, `held` 20:21:51.562Z with `effortAtHold: max`; 0 rows while held; release refused while effort unchanged.
- `changeModel` to low applied in place (session id unchanged); released 20:22:10.035Z, `effortAtSettle: low`.
- Exactly 1 row, written 2 ms after release: `reasoningEffort: max`, session id equal to the held one. Field names: agentId, costKnown, costSource, instanceId, isEstimated, model, modelUsage, origin, parentId, provider, purpose, reasoningEffort, sessionId, sessionKind, source, taskType, ts, turnStart, usage. Counters: input 2, output 4, cache read 12033, cache write 43341, reasoning 0.

Windows PC copy, Claude stand-in in `effort-mismatch` mode (port 9572, overrides removed, copy stopped):
- Same refusals; 0 rows while held. The switch restarted the session from a summary (new provider session id).
- Held turn booked after release with `max` and the original session id. The restart's own turn is a second, earlier-written row (`low`, new session). The probe script's first pass rule expected one row in total and reported `passed: false`; the rule, not the control, was wrong, and the runbook row now says so.

### Left behind
The two copies' data folders (`/tmp/aio-lt-usage-hold-d7f1` on the test Mac, `/tmp/aio-lt-usage-hold-pc-d7f1` on the PC) stay until those computers clear `/tmp`: `dev-app.js` can only reach a folder through a running copy.

## Round 2 (31 December 2026, worker): the two round 1 findings

- Empty usage accepted: the hold tested only that a usage object existed, and Claude's parser gives `{}` for a turn with no counts or cost. It now needs a token count or cost above zero, the same measure booking uses (a total alone is never booked).
- Stale provider scope: provider was checked at arm time only. It is now checked again as the turn completes, from the identity captured for that turn; a turn of another provider books at once and leaves the hold armed. No code path reassigns a session's working folder, so the profile-folder check made at arm time needs no repeat.
- Reproduced first: the new unit and completion-path tests failed on the checkpoint (empty, all-zero and total-only usage; switched provider; a real `ClaudeCliAdapter` success result with no usage). The first draft of the real-adapter test did not mark the turn as started, so it failed for the wrong reason; it was corrected and both completion-path tests rerun against the unfixed file (2 failed) and the fixed one (3 passed).
- `npm run checks`: all seven passed (Windows PC). `npm run test:quiet`: 4486 files, 63934 tests passed (Windows PC).
- The runtime probes above were not rerun after this fix; the checker's probe runs on the new checkpoint.

## Merge of `main` at 4cad90643 (31 December 2026, worker)

- Conflicts were only in the two generated files; both were regenerated (`generate:ipc`, `generate:architecture`), not merged by hand. All other files equal their one changed side.
- 4cad90643's generated files had dropped `INSTANCE_TOGGLE_ALLOW_INCOMING_SESSION_MESSAGES`, which its own source still defines and `instance.preload.ts` still uses. The regenerated files keep it (1281 channels). `main` has since fixed this itself in 26980d9c2, which is not part of this merge.
- The branch's own inventory had also omitted `live-test-usage-hold.preload.ts` (generated while the file was untracked); it is now listed.
- `verify:architecture`, `verify:ipc`, `check:contracts`: passed. `npm run test:quiet -- <four hold specs, communication-completion-cost, cross-session messaging handlers, src/main/plan-queue>`: 274 files, 5400 tests passed. `npm run checks`: all seven passed (Windows PC).

## Merge of `main` at 26980d9c2 (31 December 2026, worker)

- Conflicts again only in the two generated files; rebuilt with `generate:ipc` and `generate:architecture` (`generate:aliases` also run, no change). Both results are identical to the branch's previous versions, and differ from `main` only by `LIVE_TEST_USAGE_HOLD` and `live-test-usage-hold.preload.ts` (1281 channels against 1280).
- `npm run checks`: all seven passed (Windows PC). `npm run test:quiet -- <four hold specs, communication-completion-cost, instance-communication, multi-verify, instance-handlers>`: 45 files, 463 tests passed (Windows PC). `verify:architecture`, `verify:ipc`: passed. The runtime probes were not rerun.

## Merge of `main` at ff5ffd390 (31 December 2026, worker)

- Conflicts again only in the two generated files; rebuilt with `generate:ipc` and `generate:architecture` (`generate:aliases` also run, no change). Both results are identical to the branch's previous versions and differ from `main` only by `LIVE_TEST_USAGE_HOLD` and `live-test-usage-hold.preload.ts` (1281 channels against 1280).
- `verify:architecture`, `verify:ipc`, `check:contracts`: exit 0.
- `npm run test:quiet -- <four hold specs, communication-completion-cost, instance-communication, multi-verify, instance-handlers, src/main/plan-queue>`: 305 files, 5766 tests passed (Windows PC). A first foreground attempt hit the tool's 10 minute limit and was rerun in the background and waited for.
- `npm run checks`: all seven passed (Windows PC). The runtime probes were not rerun.

## Merge of `main` at bed8e0358 (31 December 2026, worker)

- bed8e0358 is a direct change and is kept whole. Conflicts were only in the two generated files; rebuilt with `generate:ipc` and `generate:architecture` (`generate:aliases` also run, no change). The staged tree differs from `main` only by this job's files: 1280 channels against `main`'s 1279, because `main` removed `INSTANCE_TOGGLE_ALLOW_INCOMING_SESSION_MESSAGES` and the branch adds `LIVE_TEST_USAGE_HOLD`. No plan sentence is overtaken.
- `verify:architecture`, `verify:ipc`, `verify:ipc-usage`, `verify:exports`, `check:contracts`: exit 0.
- `npm run test:quiet -- <four hold specs, communication-completion-cost.effort, multi-verify, instance-handlers, instance-handlers-utils, cross-session messaging handlers>`: 9 files, 150 tests passed (Windows PC).
- `npm run checks`: all seven passed (test Mac). The runtime probes were not rerun.

## Verification round 1 findings (1 January 2027, worker)

- Restart during the drain: the turn was offered to the hold at identity capture, before the awaited output and context drains. A restart there dropped the completion, yet the hold read `held` and released it. The offer is now made inside `recordCompletionCost`, synchronously before the booking callback registers. `instance-communication.ts` is back to identical with `main`.
- Remote session: arming now refuses any session whose `executionLocation` is not local, and the offer checks it again (a session can move after arming).
- Reproduced first: three new tests failed on the checkpoint (drain restart, remote arm, remote completion).
- `npm run test:quiet -- <four hold specs, instance-communication, communication-completion-cost, multi-verify>`: 44 files, 464 tests passed (Windows PC). `npm run checks`: all seven passed (Windows PC).
- Found, not changed (outside this job): the same restart during the drain loses that turn's cost row in a normal app too; the early return predates this branch.
- Runtime: `--mac --needs claude` waited about 30 minutes on a busy test Mac (5-minute load 33 to 49) and was stopped. Ran on a `--pc` copy (tree c65abf66213a68709037aa5b40ac4e5479c42241) with the Claude stand-in in `effort-mismatch` mode. Unmodified, it reports zero tokens and cost: the hold stayed armed and the turn booked at once as `max`. With only the disposable profile's copy edited to report 3 input and 2 output tokens: held at `max`, early release refused, switch to low restarted the session, released; the held session's row was written 2 ms after release with `max` (the restart's own `low` row, new session, 453 ms before). Copy stopped; its data folder stays in the PC's `/tmp`.

## Verification round 2 findings (1 January 2027, worker)

- Early release: `release` compared only the stamped effort, which `RuntimeReconciler` sets before the replacement session is ready. It now also needs no runtime-change claim, no queued change, and status `idle`, `ready` or `waiting_for_input`. A change that ended in `error` keeps the new effort and is never released.
- Folder ownership: the handler's arm-time rule (session, Claude, this computer, folder resolving inside the profile) is now one function, also run as the turn is held (an unowned turn books as usual, hold stays armed) and at release (refused; cancel or the time limit books the turn). This corrects the round 2 note that the folder needed no repeat check: the same path can come to resolve elsewhere.
- Reproduced first: new spec `live-test-usage-hold.runtime-change.spec.ts` (real `RuntimeReconciler`) and new handler tests; 10 of 21 failed on the checkpoint.
- `npm run test:quiet -- <hold specs, instance-communication, communication-completion-cost, multi-verify, instance-handlers, runtime-reconciler specs>`: 57 files, 730 tests passed (Windows PC). `npm run checks`: all seven passed (Windows PC). `verify:architecture`, `verify:ipc`: passed. Full suite not run.
- Runtime, Windows PC copy (tree cddbc26942c54b5f96c6f997be2904a32b4ef735, port 9573, stand-in in `effort-mismatch` mode with the disposable copy edited to report 3 input and 2 output tokens):
  - Effort change restarted the session. While `initializing` with effort `low` and a change queued, release was refused; once `idle` it released. One instance-turn row under the held session (`max`), one for the restart (`low`, new session). The only other row per session is the title helper's.
  - Folder replaced by a link out of the profile while held: release refused, hold stayed `held`, cancel booked the `max` row.
  - Folder replaced after arming, before the turn: booked at once, hold stayed `armed`.
  - Copy stopped. Its data folder and an empty `/tmp/aio-lt-usage-hold-outside` stay in the PC's `/tmp`.
- Real Claude (`--mac --needs claude`, port 9574) not run: the test Mac was busy for about 25 minutes (5-minute load 16 to 34 on 10 processors); the waiting start was stopped, no copy was made.

## Verification round 3 finding (1 January 2027, worker)

- Profile root relinked: `isInsideLiveTestProfile` resolved the profile path again before comparing, so once the profile folder itself became a link, a session resolving beneath the link's target passed at arm, hold and release (and in the multi-verify control, which shares the helper). It now resolves only the session folder and compares it with the startup-verified canonical profile path as given; a real path can never lie beneath a path that is now a link, so everything is refused.
- Reproduced first: new `live-test-profile-folder.spec.ts` (1 of 3 failed on the checkpoint) and three handler tests (arm, hold, release with the profile folder relinked; all 3 failed with the checkpoint's helper, pass with the fix).
- `npm run test:quiet -- <profile-folder, hold handler, multi-verify handler, three hold specs, live-test-context, hold preload>`: 8 files, 150 tests passed (Windows PC). `npm run checks`: all seven passed (test Mac). No IPC or alias change, so no generator rerun. Full suite not run.
- No runtime rerun: the change is path comparison only, and relinking a running copy's profile folder would break the copy itself.
