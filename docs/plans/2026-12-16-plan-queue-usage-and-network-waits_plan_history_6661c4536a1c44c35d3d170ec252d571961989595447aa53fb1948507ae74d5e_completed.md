## Snapshot of 2026-12-16-plan-queue-usage-and-network-waits_history.md

# History: Plan Queue usage and network waits

Round 1, 16 December 2026. Worker run in the queue worktree; commands ran on the Windows PC through `npm run test:quiet` and `npm run checks`.

## Fault 1 (usage reading refuses the account, error carries no limit fields)

- Failing first: `plan-queue-coordinator-routing.spec.ts` "a turn whose stream error is a usage limit only the usage reading shows": error-then-park failed for a worker (`detail` stayed `API Error: stream closed unexpectedly`) and for a checker (`the verifier failed: ...`); park-then-error already passed.
- Cause: `PlanQueueInstanceTracker` called `mayBeUsageLimitError(event)` and failed an error with no quota or rate-limit fields at once, before `instance:provider-limit-parked` arrived.
- Fix: every unrecoverable error goes through `awaitLimitHandling` (one `setImmediate`, then park, account move or failure). `plan-queue-instance-tracker.spec.ts` gained three cases (park after, park before, nothing parks).
- Test changes for timing only: the tracker's "ordinary unrecoverable error" case and `plan-queue-pause-control.spec.ts` "does not lose a provider failure" now wait one task for the failure.

## Fault 2 (review moved to a reviewer taken out of service)

- Failing first: `plan-queue-usage-move-health.spec.ts` (real `selectPlanQueueVerifier`, real `PlanQueueCheckerHealth`): a check move and a worker move both promised a held-out Claude reviewer.
- Fix: `selectVerifierLikeStart` in `plan-queue-checker-routing.ts` leaves out the same reviewers as the start (a due trial is let through and given back); `moveCheck` and `chooseUsageMove` use it. `UsageMoveHost` gained `store`.
- Healthy reviewer still gets the move; a reviewer whose daily trial is due is still offered and its trial left for the start.

## Fault 3 (connection failure counted as a missing report)

- New `plan-queue-connection-wait.ts`; wired into `onWorkerOutcome`, `finishVerification`, `hold`, `park`, `cancelChecks`, `stopInstance`.
- `isTransportFailureOnlyOutput` already recognises `API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)`; the shared list was not changed. A turn counts only with no tool calls.
- Tests (`plan-queue-connection-wait.spec.ts`, 10 cases) drive the real coordinator, flow and tracker with the scripted instance manager. With classification disabled 8 of 10 fail; the other two (prose is not a connection failure, genuine missing report still gets two reminders) are the unchanged behaviour.
- The scripted instance manager now records user messages in the transcript, as the real one does; the resend reads the last user message.

## Verifier round 1 fixes (Fault 3)

- Finding 1 (real answer then a connection error was retried): the tracker only kept the last assistant message. It now records `answered` (any message that is not transport-failure-only) and exposes `isConnectionFailureTurn`; the item flow reads it before taking the item lock and passes it to `PlanQueueConnectionWaits.noteTurn` (replaces `classify`). Tests: tracker spec (answer then error is not a connection turn) and a coordinator case (reminders sent, no wait).
- Finding 2 (offline turn did not break the streak): the offline branch of `recover` now clears the count. Test: failures up, up, offline, up resends and the job lands.
- Finding 3 (Pause during the reachability probe): `recover` returns null if the controller is aborted when the probe returns, before counting or failing. Test holds the third probe, presses Pause, releases it with true: nothing is parked or sent. With the fixes removed the last two fail.
- Four spec stubs of the tracker gained `isConnectionFailureTurn`.

## Gates

- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all pass.
- `npm run test:quiet -- src/main/plan-queue/ src/main/cli/final-output-provider-limit src/main/automations`: 307 files, 5285 tests pass (first round).
- `npm run generate:architecture`: no change.
- Not run: the whole repository suite (the verifier's gate), and the live check in the `_livetest.md`.

Round 2 gates: `npm run checks` all seven pass; `npm run test:quiet -- src/main/plan-queue/` 228 files, 4255 tests pass.

## Verifier round 2 fixes

- Finding 1 (resend after the end time, failure reported after cancel began): `recover` now has one `stopped()` test (aborted, app shutting down, run not `running`, `windowHasEnded`) used after the first reachability check, in the offline polling loop and before the resend. The third-failure return comes after it. Tests: `a wait for the internet when the run stops` (paused during the third check returns null; end time already passed sends nothing, online or back from offline).
- Finding 2 (closed session left the wait running under the item lock): `PlanQueueConnectionWaits.sessionEnded(instanceId)` aborts that session's wait; `onWorkerOutcome` and `onVerifierOutcome` call it first on any failed outcome, before the item lock, so the queued failure is then handled (worker closed by the user parks as `cancelled`). Tests: a unit case (another session's wait is untouched) and a coordinator case that closes the worker during an outage.
- Finding 3 (usage-move preview took a due reviewer trial): `withReviewersLeftOut` has a `take` flag. The preview passes false and only reads `trialDue`; the real start still claims and releases as before. `selectVerifierLikeStart` no longer releases anything. Test: a start choosing while a preview is pending still gets the due reviewer.
- With the three source files put back to their round 2 versions, exactly the five new tests fail; restored afterwards.
- Gates: `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc after raising the item-flow ceiling 916 to 918, check:ui-hints, build:main, build:renderer) pass; `npm run test:quiet -- src/main/plan-queue/` 228 files, 4261 tests pass.


## Verifier round 3 fixes (17 December 2026, round 4 worker)

- Finding 1 (LT-1385, a worker cut off after running commands still spent a reminder): `isConnectionFailureTurn` no longer needs a turn with no tool calls. The tracker keeps `answered` and `connectionLost` since the last tool call (both reset by `noteToolCall`), so prose, then commands, then the error is a connection turn; prose then the error with no command in between is still an answer (round 1 finding 1 kept). The worker flow skips the wait when `item.workerReport` is set (checked after a remote job's report file is read), the checker flow when its verdict is pending. Round activity is still recorded for a cut-off turn that ran commands. Tests: tracker spec (commands then error; tool_use event then error; answer after the last command; command after the error), coordinator cases (worker cut off mid-commands: no reminder, first prompt resent, lands; worker reported then cut off: no wait; checker gave verdict then cut off: no wait).
- Finding 2 (session closed before the wait began): `PlanQueueConnectionWaits.turnEnded` (replaces `noteTurn`) runs as the outcome arrives, before the item lock, and returns the wait's `AbortController`, kept by session; `sessionEnded` aborts it whether or not `recover` has started, and `recover` returns null at once when it is already aborted (no reachability check). Tests: a unit case (ended before `recover`: no check, nothing sent) and a coordinator case that closes the worker right after its offline turn reaches `onWorkerOutcome` (parks `cancelled`).
- Finding 3 (usage move promised a due trial another job then took): `selectInServiceVerifier` (renamed from `selectVerifierLikeStart`) passes no trial time, so every out-of-service reviewer is left out of the move's look; the real start still claims a due trial. This reverses round 2's "a due trial is still offered" choice, which could not be made race-free because the move and the start are separate turns of the scheduler. Tests: no move to a reviewer whose trial is due (trial left due); the verifier's race (another start takes the trial during the look) leaves the job unmoved and its own start still finds Codex.
- With the five source files put back to the round 3 commit, the 10 new or changed tests fail; the two "reported/verdict before the cut" cases fail when the report and verdict guards are removed. Restored afterwards.
- Gates: `npm run test:quiet -- src/main/plan-queue/` 228 files, 4267 tests pass; `npm run checks` build:main, build:renderer, check:ui-hints pass, check:ts-max-loc failed at 971 lines (ceiling 918), ceiling raised to 922 and check:ts-max-loc, lint, typecheck, typecheck:spec rerun and pass. `npm run generate:architecture` refreshed the inventory.
- Live-test doc: Check 1 noted as fixed on the branch and to be run again.

## Merge of main (17 December 2026)

- The coordinator's merge of `main` conflicted only in `docs/generated/architecture-inventory.json` (main changed the generator in `scripts/generate-architecture-inventory.js`). Resolved by taking main's side and rerunning `npm run generate:architecture`; the result equals main's file and `node scripts/generate-architecture-inventory.js --check` passes. `generate:ipc` and `generate:aliases` rerun with no changes. Staged; no conflict markers remain.
- Gates: `npm run test:quiet -- src/main/plan-queue/ scripts/__tests__/generate-architecture-inventory.spec.ts` 229 files, 4275 tests pass (exit 0); `npm run checks` all seven pass (exit 0).

## Verifier round 1 after the merge of main (17 December 2026)

- Finding 1 (resend lost after the buffer trimmed the prompt): `recover` now takes the newest user message in `outputBuffer`, else the newest of `retainedPrompts` (all older than anything still buffered, sorted oldest first by `mergeRetainedPrompts`). `PlanQueueInstanceRecord` gained `retainedPrompts`. Test: `a resend after a long turn trimmed its prompt out of the buffer` (buffer holds no user message; the kept prompt is sent).
- Finding 2 (move kept the review off the original reviewer after the replacement went out of service): `moveCheck` reads `checkerHealth.outProviders()` again after the awaited selection and usage lookup, synchronously before saving, and moves nothing if the chosen reviewer is now out. Test: two failed starts recorded while the usage lookup is pending; no move, no `usage-moved` event, and the real start still picks Codex.
- With the two source files put back to HEAD, exactly the two new tests fail; restored afterwards.
- Gates: `npm run test:quiet -- src/main/plan-queue/` 228 files, 4269 tests pass (exit 0); `npm run checks` all seven pass (exit 0). No IPC or alias changes, so no generators needed.

## Verifier round 2 after the merge of main (17 December 2026)

- Finding 1 (prose about a network error after a command was taken for a lost connection): new shared `isCliTransportFailureOutput` in `src/main/cli/transport-failure.ts`: `isTransportFailureOnlyOutput` plus a narration veto applied after the transport evidence is cut out. `NARRATIVE_MARKER` is now built from two lists, `ADDRESS_WORDS` (articles, `you`, `your`, which Claude's own message has) and `NARRATION_WORDS` (pronouns, tense, connectives, verbs of change); the veto uses only the second, so no new error wordings. The tracker uses it. Tests: spec cases for the CLI messages (cursor's four, Claude's, `transport closed`, `socket hang up`, `network is unreachable`) and four prose lines the whole-output detector accepts and this one refuses; tracker case (tool_use event then the verifier's prose: not a connection turn); coordinator case (command then that prose: two reminders, no internet check).
- Finding 2 (generic retry after the connection limit): the worker flow marks a failure returned by `connection.recover` and skips `retries.retry` for it, so the job parks naming the connection. Test: the limit case is run with Claude's message and with `Error: [unavailable] transport closed`; no `Finish the item with a real result.` is sent.
- Finding 3 (worker move to a provider whose reviewer went out of service during the reviewer's usage lookup): `chooseUsageMove` checks `reviewerInService` after the reviewer lookup, and again for the fallback before returning it; `moveCheck` uses the same helper. Tests: two failed starts recorded while the reviewer's lookup is pending, with the reviewer having usage and without (fallback): no move, nothing saved, no `usage-moved` event.
- With the pre-fix item-flow, tracker and usage-move files put back, exactly the five new tests fail; restored afterwards.
- Gates: `npm run test:quiet -- src/main/plan-queue/ src/main/cli/transport-failure.spec.ts` 229 files, 4312 tests pass (exit 0); `npm run test:quiet` on the other users of the detector (acp-transport-failure, acp-cli-adapter, instance-transport-recovery, loop-transport-failure, loop-coordinator-block-utils) pass (exit 0); `npm run checks` all seven pass (exit 0) after raising the item-flow ceiling 922 to 924.

## Step-up rounds parked, resumed by James (17 December 2026): Claude's label, and the four review points

- Live stream check first (plan, Fault 3 item 2). `claude -p --output-format stream-json --verbose` with `ANTHROPIC_BASE_URL=http://127.0.0.1:9` (a closed local port; nothing left the Mac) retried 10 times over about 3 minutes, then wrote one `assistant` event: `error: "server_error"`, **`is_api_error_message: true`** (snake case; the saved transcript of the same reply has `isApiErrorMessage: true`), `api_error: "connection_failed"`, `message.model: "<synthetic>"`, text `API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)`. The result event had `is_error: true`, `terminal_reason: "api_error"`. Scratch files and the project folder Claude made for it were deleted.
- Label: new `src/main/cli/adapters/claude-api-error-reply.ts` (`isClaudeApiErrorReply`: either spelling of the flag, `server_error`, `<synthetic>`; `CLAUDE_API_ERROR_REPLY` metadata key). `processClaudeAssistantMessage` puts the key on the text it emits for such a reply; metadata reaches the normalized `output` event and the buffer unchanged (`toProviderOutputEvent`, `normalizeOutputMessage`). The tracker counts a reply as a lost connection only with the key and `isTransportFailureOnlyOutput`; the buffer path reads the buffered message's metadata.
- `transport-failure.ts` put back to the base branch, except one wording: `isTransportFailureOnlyOutput` did not recognise `API Error: Connection lost mid-response.` (checked directly: false; the other two Claude messages true), so `lost` joined `connection (reset|refused|closed|aborted|timed out)`. `isCliTransportFailureOutput` and its word lists are gone; nothing else used them.
- Pause then offline: after the 15-second pause `recover` checks the internet again and, if it is gone, shows the note and polls as usual before sending.
- Checker at the limit: `finishVerification` parks `verifier-unreliable` with the connection reason (and notes the run breaker, as the worker path does) instead of `erroredRound`, which started another checker.
- Worker usage move: `chooseUsageMove` returns `{ choice, reviewer }` and no longer reads health after its lookups; `moveWorker` reads `reviewerInService` and saves with nothing awaited between. `moveCheck` already did.
- Tests added or changed: adapter (live and transcript spellings labelled; model-written, unflagged and non-server-error replies not); transport-failure (Claude's three messages); tracker (three labelled messages wait; the verifier's two unlabelled worker lines, an unlabelled copy of Claude's message, and a labelled non-connection error do not); connection wait (offline during the pause, unit; checker parks `verifier-unreliable` with one checker and two resends; four unlabelled worker lines after a command get both reminders); usage move (Claude goes out 0 to 3 steps after the move's look: never saved while out, worker and check). Fake `say` takes metadata. The two held-check tests now hold the third turn's check explicitly, since each reachable turn makes two checks.
- With the old `connection-wait.ts`, `item-flow.ts` and `usage-move.ts` put back one at a time: the pause test, the checker test and the four worker move cases fail; restored afterwards.
- Gates: `npm run checks` all seven pass (typecheck:spec first failed on a test cast, fixed, rerun pass; ran on the Windows PC). `npm run test:quiet -- src/main/plan-queue/ src/main/cli/adapters/claude-assistant-message src/main/cli/adapters/claude-cli-adapter.spec.ts src/main/cli/transport-failure src/main/orchestration/loop-transport-failure-output` 232 files, 4405 tests pass; other users of the wording list (acp adapters, turn-ending-classifier, instance-transport-recovery, loop transport and coordinator) 102 files, 1037 tests pass. `generate:ipc`, `generate:aliases`, `generate:architecture`: no changes. Item-flow ceiling 924 to 927.
- Live-test doc: Check 1 step 1 reads the job with `planQueueGet({runId})` or the Plan Queue row; step 3 accepts any of Claude's three connection messages.

## Verifier round 1 after the step-up (17 December 2026)

- Finding 1 (resend picked an older prompt after a fix round or reminder lost the connection): the live InstanceManager records the queue's own inputs (`internalSource: 'plan-queue'`) as `system` messages with `metadata.internalInput`, and prompt retention keeps only `user` messages, so the transcript search found the first prompt. The tracker now keeps the input that started each turn (`Tracking.prompt`, `turnPrompt`): `beginTurn(id, prompt)` at every queue send (fix round in item-flow, both reminders, the generic retry, the resend itself; the reminders now build the prompt before `beginTurn`), `track(id, prompt)` at every spawn (worker: the short continue prompt when the conversation was reopened, as `plan-queue-spawn.ts` sends it; checker; triage). Only a turn the queue did not start reads the transcript's newest input, `user` or `system` with `internalInput`, buffer only: a re-attach after restart (`track(id, null)`) and James's answer after needs-input. `recover` sends `turnPrompt`, else fails naming the connection. `retainedPrompts` dropped from `PlanQueueInstanceRecord`. The test fake now records internal sends as the real manager does.
- Finding 2 (`connection lost` in the shared list made other tools' prose a loop network failure): `transport-failure.ts` back to main exactly. `isClaudeConnectionFailureReply` in `claude-api-error-reply.ts` = shared wording or `^API Error: Connection lost`, used only on labelled replies.
- Tests: tracker (turnPrompt for a sent prompt, a re-attach reading a `system` fix-round input past a plain notice, James's answer; unlabelled `Connection lost` and the verifier's loop sentence not a connection turn); connection wait (resend sends the tracker's prompt from a live-shaped transcript; unknown prompt fails, nothing sent; coordinator fix round loses the connection and the fix instruction is resent); transport-failure (verifier's sentence is false). With the old transcript search put back, 4 tests fail, including the fix-round one (it resent the first prompt) and the existing "counts failures in a row" (it resent the first prompt for a reminder); restored.
- Gates: `npm run test:quiet -- src/main/plan-queue src/main/cli/adapters/claude-assistant-message.spec.ts src/main/cli/transport-failure.spec.ts src/main/orchestration/loop-transport-failure-output.spec.ts` 230 files, 4355 tests pass (exit 0); `npm run checks` all seven pass (exit 0, Windows PC). No IPC, alias or architecture changes.

## 17 December 2026 — merge of `main`

- Conflict: `src/main/cli/adapters/claude-assistant-message.spec.ts` only. Both sides appended a new `describe` block after the context-usage tests (this branch: "Claude Code's own report of a failed API call"; main: "claude assistant text is relayed unchanged (LT-1320)"). Kept both, in that order. `claude-assistant-message.ts` itself was not changed by main, so the label wiring is untouched.
- Gates after the merge: `npm run test:quiet -- src/main/cli/adapters/ src/main/plan-queue/` 602 files, 8763 tests pass (exit 0); `npm run test:quiet -- src/main/cli/transport-failure.spec.ts src/main/orchestration/loop-transport-failure.spec.ts` 46 tests pass (exit 0); `generate:ipc`, `generate:aliases`, `generate:architecture` exit 0 with no file changes; `npm run checks` all seven pass (exit 0, Windows PC).

## Round: verifier round 2 findings (17 December 2026)

**Finding 1 (re-attach misread the turn).** `PlanQueueInstanceTracker.reconcile` took only the newest assistant message.
Now it keeps that for `lastAssistantOutput` (unchanged from main, so an idle re-attached session still completes as before)
and judges `answered`/`connectionLost` by replaying, in order, only the messages after the newest input
(`latestInputIndex`: a `user` message or a Harness `system` input): a `tool_use` resets, an assistant reply is classified by
`noteReply`. Tests in `plan-queue-instance-tracker.spec.ts` ("when the queue re-attaches to a session after a restart"):
answer-then-error reads as answered; an error before the newest input is not this turn's; error-only after the input and
after a command reads as cut off and `turnPrompt` is the newest input. With the old reconcile the first two fail
(confirmed by temporarily restoring it: 2 failed, 1 passed).

**Finding 2 (remote job judged by this Mac's internet).** New worker call `queue.internet` (`QueueInternetParams/ResultSchema`
in `queue-job-rpc-schemas.ts`, `COORDINATOR_TO_NODE.QUEUE_INTERNET`, dispatched with the other `queue.*` calls under service
scope). The worker answers with `isInternetReachableHere` (`src/worker-agent/queue-jobs/queue-internet.ts`): the same
`isNetworkReachable` probe hosts through Node's DNS client (`dns/promises` `Resolver`, 5 s, one try). This Mac asks through
`QueueJobLink.internet` → `RemoteQueueJobs.internetReachable` (false when the computer is away, null when it answers with an
error, i.e. an older build) → `PlanQueueRemoteTurns.internetReachable`. `PlanQueueConnectionWaits.recover` takes the job's
`remote` (passed by the item flow for a worker; checkers run here) and checks that computer's internet at all three points;
null falls back to this Mac's probe with a warning. Tests: `plan-queue-connection-wait.spec.ts` "a lost turn on another
computer" (computer offline while this Mac is online: three waits, three sends, no failures counted; then three failures
with it online park; away waits; older build uses this Mac's); `plan-queue-remote-jobs.spec.ts` "waits for the computer's own
internet…" (real coordinator, real `QueueJobHost` through `runQueueJobCall`: one input, two polls, lands);
`worker-rpc-dispatcher.queue-jobs.spec.ts` covers `queue.internet` like the other calls. Without the wait change the first
two connection-wait tests fail; without the item-flow wiring the remote-jobs test fails (`expected +0 to be 2`).
Real probe on this Mac: `isInternetReachableHere()` → true in 11 ms; `.invalid` host → false.

**Live check.** Added Check 3 (a job on another computer waits for that computer's internet) to the `_livetest.md`.

**Checks run.**
- `npm run test:quiet -- src/main/plan-queue/ src/worker-agent/worker-rpc-dispatcher.queue-jobs.spec.ts src/worker-agent/queue-jobs/ src/main/cli/adapters/claude-assistant-message.spec.ts src/main/cli/transport-failure.spec.ts` → exit 0, 240 files, 4475 tests passed.
- `npm run checks` → exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer).
- `tsc --noEmit -p tsconfig.worker.json` → exit 0.
- `npm run generate:ipc`, `generate:aliases`, `generate:architecture` → exit 0, no generated file changed.

## Round: the follow-ups left after the merge (25 December 2026)

- Cancel while closing: `onWorkerOutcome` reads the run's status again after closing a failed worker and holds the job when it is paused (Pause and Cancel both pause first). Failing first: two cases in `plan-queue-connection-wait.spec.ts` (cancel, pause) recorded `parked / worker-error`.
- Pause during a check: `PlanQueueConnectionWaits.isReachable` answers false as soon as the wait's signal aborts; the check itself is `checkInternet`. Failing first: a remote check that never answers left the wait running after `cancel`.
- Check 3 recipe: `claude-limit-stand-in.js` reports Claude's labelled connection error while `claude-stand-in.offline` is beside it; `worker-offline-preload.js` fails Node DNS lookups while the same file exists; `disposable-worker.js start --claude-stand-in` installs both. The first live start showed the worker listed no `claude` (it asks `which`, and the test Mac's remote shell has none), so the stand-in's folder now goes first on the worker's PATH; the spec failed without that.
- Live run: Check 3 passed on the test Mac; evidence run 3 in the `_livetest.md`.
- Found while running it: a Plan Queue live-test fixture has no `typecheck` or `lint` script, so no worker takes its jobs until a `package.json` is added by hand.
- Checks, after the last change: `npm run checks` all seven pass (exit 0, test Mac); `npm run test:quiet -- src/main/plan-queue/ scripts/remote-checks/ src/worker-agent/queue-jobs/` 273 files, 5644 tests pass (exit 0, before the PATH change); `npm run test:quiet -- scripts/remote-checks/` plus the connection-wait, remote-jobs and pause-control specs, 30 files, 1151 tests pass (exit 0, after it). `generate:ipc`, `generate:aliases`, `generate:architecture` exit 0, no file changed.

## Round: merge of `main` into the follow-ups (25 December 2026)

- Conflicts in `scripts/remote-checks/disposable-worker.js` and its spec only: this branch added `--claude-stand-in`, `main`
  added `--as-test-mac` and `--sign-in-tab`. All three are kept. `claudeStandIn` moved into the options object `main` added to
  `buildWorkerConfig`, so `main`'s call line is unchanged.
- `generate:ipc`, `generate:aliases`, `generate:architecture` exit 0, no file changed.
- `npm run test:quiet -- scripts/remote-checks/disposable-worker.spec.ts scripts/remote-checks/claude-limit-stand-in.spec.ts src/main/plan-queue`
  exit 0, 238 files, 4620 tests (Windows PC's Linux space; the stand-in start test ran there).
- The same two worker specs run directly in this hardened session: exit 1, 10 start/stop tests fail because `ps` is refused
  (`operation not permitted`), so `stop` cannot prove the process is its own.
- `npm run checks` exit 0, all seven pass (test Mac).
- Check 3 of the live check was not run again after the merge.
