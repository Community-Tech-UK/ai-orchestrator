## Snapshot of capability-5a549a21-4ce6-48d4-85d2-e5469f8d77f3_history.md

# History: capability repair 5a549a21

## Round 1 (9 December 2026)

- Started a disposable copy: `dev-app.js start --port 9433 --data /tmp/aio-lt-cap5a549a21 --mac --needs claude`. It ran on ct-test-mac (receipt computer `ct-test-mac`, tree e06f47322151248269d90db60e180bb898cdefda) and reported ready on port 9433.
- Read `electronAPI.getStartupCapabilities()` over CDP: overall `ready`; `provider.claude` status `ready`, "Claude is ready." (overall healthy, no recommendations). Codex and Cursor also ready; Copilot not signed in; Antigravity not installed (irrelevant here).
- The original blocker (`provider.claude` disabled, problem `not-signed-in`) is gone. No code change was needed or made.
- Did not run the account_trial approval-path check itself: it is the originating check, which the coordinator reruns.
- Cleanup: `dev-app.js stop --port 9433` stopped the copy; `status` shows no copies on the test Mac. Probe script removed. Worktree has no changes.

## Round 2 (9 December 2026, after verifier failure 1 of 3)

Finding: approving the held `account_trial` card on ct-test-mac ended in `INPUT_REQUIRED_RESPOND_FAILED` ("Native resume did not stabilize after deferred permission").

Reproduced: fresh copy (`dev-app.js start --port 9433 --mac --needs claude`), session `createInstance({provider:'claude', yoloMode:false})`, message asking for `account_trial status`, card answered with `respondToInputRequired` the way the card's button does (permissionKey, `{type:'deferred_permission', tool_use_id}`, scope once). Card at 6.2 s, `respawning` at 8.2 s, `error` at 14.0 s. app.log: `Adapter exited during a recovery respawn` (+0.6 s), `Native resume attempted but unconfirmed within probe window; treating as inconclusive` (+5.7 s), then the handler's error. First attempt without the card's metadata took a different path (re-asked), so the metadata matters.

Root cause (two parts):
1. `DeferredPermissionHandler` mapped `inconclusive` (alive, session id not echoed yet) to failure via the boolean `waitForResumeHealth`.
2. After keeping the session, the call still did not run: Claude CLI 2.1.339 resident (stream-json) emits nothing and does not replay the held call until it reads a stdin line. Session transcript on the test Mac: resume spawn 21:37:02, nothing until my `continue` at 21:40:04.778, then the `account_trial` tool_result `{"leases":[],"otherActiveLeases":0}` at 21:40:04.831. (LT-1182 live recheck on 2.1.322 had the call run unprompted, so the CLI behaviour changed.)

Fix: `deferred-permission-handler.ts` ops `waitForResumeHealth` replaced by `evaluateResumeHealth` (wired in `instance-lifecycle.ts`); the normal path fails only on `unrecoverable`, logs a warning on `inconclusive`, then after the `idle` transition sends one adapter-level line (`RESUME_NUDGE`, not in the transcript). The borrowed-request (loop) path keeps its strict `healthy` check: no safe nudge exists for it.

Specs: `deferred-permission-handler.resume-mark.spec.ts` (nudge sent after idle; inconclusive kept; unrecoverable still errors with no nudge), existing handler specs and `claude-resident-request.spec.ts` updated to the new op and a `sendInput` stub.

Live verification on rebuilt copies (tree 0dc40107...): `account_trial status` card, one allow, `respond result success, resumed:true` at +1 s, session `idle`; transcript shows the assistant reporting no trials reserved by anyone; a second short assistant message answers the nudge. Bash control the same (`lt-control-ok`). Copy stopped (`dev-app.js stop`), my scratch scripts and the probe folder on this Mac removed.

Checks: `npm run checks` all 7 exit 0 after fixing one typecheck:spec error (rerun of typecheck:spec exit 0); `test:quiet src/main/instance/lifecycle src/main/instance/__tests__ claude-resident-request.spec.ts`: 135 files, 1,939 tests passed. Register row LT-1139 updated.
