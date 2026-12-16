# MiMo spend plan: round history

> **Superseded 30 Nov 2026:** James decided to stop using MiMo, so this document is closed without running its remaining work or checks. Nothing in it was verified by this closure; the code already on `main` is unchanged.

## 2026-11-26, Step 9 worker pass

- Step 9 item 1 (James sets worker order: MiMo first) is a human-only, operator-only action. `planQueueRouting` is
  `readOnly(false, ...)` at `src/main/core/config/settings-control-policy.ts:550`. Read via `get_setting`:
  `workers` = [claude/sonnet], `verifiers` = [], stepUp claude-opus-5-5. No MiMo entry. Left unticked; no setting changed.
- Step 9 item 2 (allowance-skip check) was already ticked; the executing path is written up in the plan's
  "As built" section. Not re-derived this round.
- Livetest check 6 already carries the exact steps for James; no change needed. No code changed, no gates run
  (nothing to gate).

## 2026-11-26, Step 10 worker pass

Worktree HEAD equals main (dafef52e5); no code changed in this pass. Gates run separately in the worktree, logs in
`_scratch/g-*.log` there: `npx tsc --noEmit` 0, `npm run typecheck:spec` 0, `npm run lint` 0, `check:ts-max-loc` 0,
`check:ui-hints` 0, `build:main` 0, `build:renderer` 0. Focused specs (report script, opencode-generation-budget,
route-usage, prompts, group-landing): 5 files / 149 tests passed, exit 0. Full suite not run (worker instruction).

Fresh reviewer (separate sonnet agent, read-only, ran 10 targeted spec files / 376 tests, all passed): no actionable
findings across Steps 1-9, `VERDICT: PASS`. It is not recorded as the `task-completion-gate` run (the reviewer was told to
use the skill if available; it did not say it did), so the Step 10 fresh-eyes box stays open for the queue verifier.
Minor notes:
1. Stale line references in the Step 9 As-built text: fixed in the plan (re-read lines).
2. Unverified, outside this plan (Copilot recycle path from another plan, commit 08f011789): `plan-queue-item-flow.ts:402`
   appears to repeat the pending turn text (saved as `pendingInstruction` at :394, then appended again). Not run; follow-up.
3. Reopen is skipped (starts fresh, safe) when a route has no model override but the instance reports a concrete model.
4. A failed turn on a reopened worker after readiness goes through the normal failure path, not the fresh fallback
   (matches the plan's "readyPromise rejects" wording).
Unticked, deliberately: full suite (verifier), fresh-eyes gate (verifier), coordinator rename, Step 9 James item.
Disposable output: worktree `dist/` from the builds and `_scratch/` logs remain inside the worktree.
