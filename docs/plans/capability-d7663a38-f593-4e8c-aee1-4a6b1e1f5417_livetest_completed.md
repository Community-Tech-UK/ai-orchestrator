# Live test: queue capacity wait on the test Mac (completed)

Part of [the capability repair plan](capability-d7663a38-f593-4e8c-aee1-4a6b1e1f5417_plan.md). Remediation flow: a reproduced defect goes into `docs/plans/livetest-remediation-register.md` as a new LT item (reserve the id with `node scripts/next-lt-id.mjs --reserve`).

Ran 19 Nov 2026 on the test Mac (`ct-test-mac`, load 4 on 10 processors) in a copy built from tree `030b7e9ccf6028befbf62f5a06e85bebe028f2c9`, isolated profile `/tmp/aio-lt-capacity-d7663a38` (now removed). Full evidence is in [the history file](capability-d7663a38-f593-4e8c-aee1-4a6b1e1f5417_history.md).

## Capacity: more scratch documents than free work folders

1. `dev-app.js start --port 49582 --data /tmp/aio-lt-capacity-d7663a38 --remote-only --mac`: started, ready on port 49582. PASS.
2. Detected providers in the copy: claude, codex, copilot, cursor, opencode; claude and codex ready. PASS.
3. maxConcurrentWorktrees=2, Claude worker, four scratch plans: `planQueueStart` returned a running run (start preflight passed). PASS.
4. Two items worked at once; two stayed `queued` (event `slot-wait`, 119 s and 124 s), then started at 19:58:38 and 19:58:43, right after the first two landed. Codex checked each. None parked; all four landed and the run completed. PASS.
5. `dev-app.js stop --port 49582`, scratch data removed. DONE.

Expected result met in substance. One difference from the wording of the check: the waiting items showed no detail text. The pump holds extra jobs back against the folder limit before any worktree is made, so "Waiting for a free work folder (N in use)" (written only when worktree creation fails, `plan-queue-error-class.ts:42`) did not appear.
