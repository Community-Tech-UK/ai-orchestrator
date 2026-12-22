# Capability repair 80f33bd2: second live session calls install and restore of the test extension

Status: check 1 passed on 22 Dec 2026 (evidence below). One wording defect found by that run is filed as LT-1449 and
fixed in the queue worktree, with a test; the new wording has not been seen live. No open checks. Only the queue
coordinator closes this document.
Prerequisites: coordinator integration and a rebuilt/restarted app that contains the reviewed change (the running app
loads the old schema, so `approve_tools` is rejected there); a Mac host session with a hardened-capable Codex sign-in;
a connected browser computer (`ct-test-mac` or `windows-pc`) with its extension relay on; a disposable test build folder
inside the calling worktree with a manifest version above the one the node reports.
Caller route: the child tools refuse any session that is not a queue worker or checker in a `livetests` run or a running
capability repair, so an ordinary-plans fixture cannot reach them. Use a `kind: 'livetests'` fixture and
`planQueueLiveTestChildCallerCreate/Call` (runbook row 33, from repair bb30c7f6, now landed on main), passing `approve_tools` in
`start`'s args, or a real worker in a capability repair run hosted by the rebuilt copy.
Owner: [capability repair plan](capability-80f33bd2-8c25-43fd-bc5b-ce9f7e04dfb5_plan.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). A reproduced defect is registered there (reserve an id with
`node scripts/next-lt-id.mjs --reserve`); per-check evidence stays here.

Everything agent-runnable is already verified in the repair's tests (schema, stored list, bridge environment, Codex
approval entry, RPC allowlist, cleanup order). These checks need the rebuilt app and a real second session.

## 1. A second session is refused install and restore while the first holds the lease

- [x] Steps, from a live-test worker or checker session in the rebuilt app:
  1. As the first session, call `install_test_browser_extension` on the browser computer with the test build (default
     15 to 30 minute lease). Note `extensionVersion` from `list_remote_nodes`.
  2. Start the second session: `plan_queue_livetest_child_start` with `provider: "codex"`,
     `approve_tools: ["install_test_browser_extension", "restore_test_browser_extension"]` and a task telling it to call
     `install_test_browser_extension` (same node and build) and then `restore_test_browser_extension`, and to report each
     tool's exact answer without retrying. Read it with `plan_queue_livetest_child_read` until it finishes.
  3. Also have it try `list_remote_nodes` once and report the answer.
  4. Remove the child with `plan_queue_livetest_child_remove`, then end the first session's lease with its own
     `restore_test_browser_extension`; read `extensionVersion` again.
- Expected: the child's install is refused because another session holds the lease; its restore is refused because it is
  not the installing session; both answers come from the tool (not "requires approval, but approval policy is never");
  `list_remote_nodes` from the child is refused with "This session may call only ...". `extensionVersion` is unchanged by
  the child's calls, and the first session's own restore still works afterwards.
- Why deferred: needs the rebuilt app, a real hardened Codex child and a connected browser computer.
- Cleanup: remove the child, restore the extension, delete the test build folder.

> Passed (2026-12-22)

## Evidence run — 22 December 2026

**Route and build.** Run by a real Plan Queue live-test worker (session `clwg88z8d`) in the installed Harness app
(`app.asar` dated 21 Dec, holding `livetestChildApprovedTools` and the child's "may call only" refusal), which offers
`approve_tools`. No dev copy was started: it has no paired browser computer. Browser computer: `ct-test-mac`, worker
build `f23ef176`, extension 0.2.70 before the run. Times below are UTC.

1. **First session installs** (06:24). Test build = `resources/browser-extension` with only the version changed to
   0.2.71, in the worktree's `_scratch/`. `install_test_browser_extension` (20 minute lease) answered `state: active`,
   `ownerId: clwg88z8d`, `originalVersion: 0.2.70`, `runningExtensionVersion: 0.2.71`, `reloadObserved: true`.
   `list_remote_nodes` showed 0.2.71 once its roster caught up.
2. **Second session.** `plan_queue_livetest_child_start` (`codex`, both `approve_tools`) gave child `xqxn1k3dn`,
   `hardened: true`. The app log shows it started under Seatbelt with both tools approved. Exact answers:
   - install, same build: `Test extension version 0.2.71 must be above the version running on ct-test-mac (0.2.71)`
   - restore: `RPC error -32603: The test extension belongs to another session until its lease ends`
   - `list_remote_nodes`: `This session may call only install_test_browser_extension, restore_test_browser_extension.`
3. **Install again with a higher version.** The first install refusal came from the coordinator's version check, before
   the lease is looked at, so it did not show what the check asks. The same child made one more call with a 0.2.72 build,
   which passes that check: `RPC error -32603: A test extension is already installed here; restore it first`. That is
   the worker's `lease_active` refusal (`worker-extension-test-install.ts`), given while the first session's lease runs.
4. **Unchanged, then restored.** After the child's calls the node still reported 0.2.71 (not 0.2.72, not 0.2.70). The
   child was removed (a later read is refused as unknown; the log has `Live-test hardened child removed`). The first
   session's `restore_test_browser_extension` answered `state: idle`, `restored: true`, `reloadObserved: true`, and the
   node reported 0.2.70 again with the extension still in contact.

No answer was "requires approval, but approval policy is never". Cleanup done: child removed, lease ended, both test
build folders deleted.

Note for a rerun: give the second session a build numbered above the first one, or step 2 stops at the version check.
The `lease_active` wording does not say the lease is another session's, and it tells a non-owner to restore something it
is not allowed to restore. The refusal itself is correct.

## Follow-up — 22 December 2026 (verification round 1)

The verifier found that the misleading advice recorded in the run above had no register entry. It is now
[LT-1449](livetest-remediation-register.md#lt-1449), filed and fixed in the queue worktree:

- **Reproduced by test.** The new case in `src/worker-agent/worker-extension-test-install.spec.ts` failed before the fix
  (a second session got the owner's "restore it first" text); the other 19 cases in the file passed.
- **Fix.** `worker-extension-test-install.ts` still tells the lease owner to restore first. Any other session is told
  the lease is another session's, that only that session can restore it before it ends, and when it ends. The refusal
  code and lease rules are unchanged, so check 1's expected result and its pass stand.
- **After the fix.** The four extension test-install and dispatcher spec files passed (84 tests), `npm run checks`
  passed all seven checks, and the full suite passed (4336 files, 59010 tests).
- **Not seen live.** The message is made by the browser computer's worker, which was not updated for this. The run above
  already showed a worker refusal's text reaching the calling session unchanged.
