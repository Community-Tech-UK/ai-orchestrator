## Snapshot of capability-daac41c2-9838-4ae7-b24a-b8fac0bd611d_history.md

# History: capability repair daac41c2 (account_trial long first turn, read, stop)

## Round 1 (worker, 2026-11-29)

Reproduction. The queue worker has no `account_trial` tool (it is excluded for leaf sessions), so the reproduction is
the source trace plus a failing test. Trace: `confirmSessionStarted` (src/main/app/account-trial-wiring.ts) raced
`instance.readyPromise` against 120 s. In `instance-lifecycle.ts` Phase 2 (`backgroundInit`, about lines 1859-1904) the
status goes `initializing` -> `idle` right after `adapter.spawn()`, then `deliverInitialPromptAfterSpawn` awaits
`adapter.sendInput`, which for Codex and OpenCode returns when the first turn ends; `readyPromise` is that whole async
function. So a first turn over 120 s hit the timeout and `terminateInstance` killed a healthy busy session.
A new test (a session that leaves `initializing` at 1 s while `readyPromise` settles after 200 s) failed on the old code:
`start_session` was still pending 2 s after the CLI was up.

Chosen design (details in the plan). "Started" = status has left `initializing` (CLI up, account route accepted).
Failure = `readyPromise` rejection (keeps its message), a failed/error/terminated status, or the instance vanishing.
Only a session still `initializing` at 120 s is stopped. `read` reuses `projectSessionTranscript` (same redaction and size
caps as `read_session`) without the cross-session switch, but only for session ids recorded on the caller's own lease;
after a stop it falls back to the history entry whose `originalInstanceId` matches. `stop` terminates one lease session
and leaves it on the lease (so `read` still works, release is a no-op for it).

Checks (worktree, run on the Windows PC by the repo's runner):
- `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer).
- `npm run test:quiet -- <account_trial specs, mcp, providers/account-pool, session>`: 96 files, 3077 tests passed.
- Tool schema byte ceiling for the full orchestrator set raised 90,624 -> 91,136 (measured 90,901; +511 bytes for the two actions).

Not done in this round: the runtime probe (needs a rebuilt app and signed-in Codex/MiMo CLIs); recorded in the livetest doc.
Noted, not edited: `docs/plans/livetest-capability-repair-runbook.md` (untracked in the root) row for `account_trial`
should mention `read` and `stop` and that `start_session` no longer waits for the first turn.

## Round 2 (worker, 2026-11-29, resumed after park)

Park reason: the checker's remote dev copy on ct-test-mac exited before its debug connection worked (not a code finding).
No code changed this round. Retried: `dev-app.js start --port 9461 --data /tmp/aio-lt-trial-w --remote-only --mac` on the
unchanged checkpoint (tree 36c14064a3f7c013811ec19c3d34d605b1106017) built and reported ready on ct-test-mac; `dev-app.js status`
listed port 9461 ready; `curl http://127.0.0.1:9461/json/version` returned Harness(Dev)/0.1.0 on Electron 42.11.18. The
app therefore starts from this checkpoint (no startup crash from the change). Copy stopped with `dev-app.js stop`.
Cause of the earlier exit not identified (the checker saw a tunnel bind clash on port 19555); it did not recur.
Runtime probe of account_trial read/stop is still the independent checker's job (needs signed-in Codex/MiMo).

## Round 3 (verifier round 1 finding)
Finding: livetest headings did not match the reported deferred-check titles. Fixed by making the three `##` headings in the
livetest document exactly "account_trial start_session returns while a long first turn is still running",
"account_trial read returns the transcript, tool activity and tokens" and
"account_trial stop ends one session and the transcript stays readable until release" (numeric prefixes removed). No code change.

## Round 4 (worker, 2026-11-29, resumed: previous session ended)
No finding text came with the resume ("nothing changed since the last check failed"). Re-read the checkpoint
(aeead1144) and the livetest headings (they match the reported titles). No code change. Re-ran: 4 account_trial specs
(69 tests) pass; `npm run typecheck` and `npm run lint` exit 0 (Windows PC). Runtime probe still the checker's job.

## Round 5 (worker, 2026-11-29, resumed again: "nothing changed since the last check failed")
No finding text and no code change. Checkpoint aeead1144 unchanged. Re-ran: 4 account_trial specs (69 tests) pass,
`npm run typecheck` exit 0, `npm run lint` exit 0. Runtime probe remains the independent checker's job (needs signed-in
Codex/MiMo CLIs on a copy of this checkpoint); steps are in the livetest document.

## Round 6 (worker, 2026-11-29, resumed: probe blocked, test Mac Codex trial sessions refuse shell commands)
Finding: the checker's probe child could not run `sleep 170` (sandbox refused shell), so the 120 s observation never happened.
Not a code defect. The livetest document (check 1) now carries the coordinator's fallback: a no-tools long turn (write 1 to
20000 in words, then DONE), with the same expected results; `read` activity view should show the streaming reply instead of
the `sleep` call. Checkpoint 1bcef16a3 unchanged. Re-ran: account-trial-wiring, orchestrator-account-trial-tools,
tool-schema-budgets (27 tests), account-trial-lease-service (42), tool-rw-lock (4) pass; `npm run typecheck` exit 0.
Runtime probe remains the checker's job.

## Round 7 (worker, 2026-11-29, resumed: probe fixture)
Park: the test-Mac Codex child refused the 20,000-number no-tools prompt and went idle, so the 150 s observation never happened.
Not a code finding: `start_session` returned as designed; read, stop, saved-transcript read and release passed in that probe.
The livetest doc's check 1 now carries the coordinator's decision: turn `defaultYoloMode` on in the dev copy (a fresh profile has
it off, so Codex cannot run shell commands, LT-1200), then use the `sleep 170` prompt. Plan Status rewritten to match; no code change.
Re-ran in the worktree (checkpoint 1bcef16a3, tree unchanged): account-trial-wiring, orchestrator-account-trial-tools,
account-trial-lease-service specs, 3 files, 60 tests pass; `npm run typecheck` exit 0.
Runtime probe remains the independent checker's job.
