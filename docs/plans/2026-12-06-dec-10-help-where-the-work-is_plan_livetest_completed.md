# Help where the work is - live checks

Status: the one check passed on 22 December 2026 (evidence below). Nothing is left to run.
Prerequisites: a Harness build containing Step 2, rebuilt and started as a dev copy with `dev-app.js` (see AGENTS.md,
"Development Commands") on a test computer with a signed-in provider.
Owner: [2026-12-06-dec-10-help-where-the-work-is_plan.md](2026-12-06-dec-10-help-where-the-work-is_plan.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced failure there.

## A queue landing lowers the recorded count by itself

- [x] Make a throwaway local clone of this repository that contains Step 2, run `npm ci` in it (this installs its Git
  hooks) and add a one-step plan: replace one raw error message recorded in `scripts/visible-error-baseline.json` with
  `presentError`, and do not run `npm run tighten:records` or edit any record file. Run that plan through the Plan Queue
  in the dev copy until it lands. Then read `git show --stat` for the landing commit, the job branch's earlier commits
  and `git status` in the clone's main folder.
- Expected: the landing succeeds; its commit holds the source change and a `scripts/visible-error-baseline.json` whose
  total is lower by the one site removed; none of the job branch's own commits touched the record; the main folder has
  no changed record file.
- Why deferred: the landing's environment variable comes from the app's main process, so it needs a rebuilt app, and
  the job needs a real provider session.

### Evidence, 22 December 2026: PASS

Setup:

- Dev copy built by `dev-app.js` from the job checkout (tree `6385644d`, base `fe6f908cf`, which contains Step 2) and run
  on the test Mac (`CTs-MacBook-Pro`), port 9551. A development build, not a packaged one.
- Throwaway clone on the test Mac, `npm ci` run in it; `core.hooksPath` is `.githooks`.
- One-step plan: in `leftover-worktrees-card.component.ts`, store `presentError(error).headline` instead of the raw
  message when copying to the clipboard fails. It forbade `tighten:records` and record edits.
- Worker Claude Sonnet, checker Antigravity. Run `111122d3`, one round, verdict PASS, run status `completed`.

Observed:

- Landing commit `36219d82e` (parent `fe6f908cf`), "Landed by Plan Queue". `git show --stat`: the source file (+2 -1),
  `scripts/visible-error-baseline.json` (-1 line) and the queue's three closing documents.
- Record total 673 before the landing, 672 after. The only entry removed is
  `leftover-worktrees-card.component.ts:91a8a5077a068dce`, the site the step removed.
- The job branch's one earlier commit (`0ab96ff81`, "round 1 work") changed the source file only. No commit on the
  branch that was not already on the base touched a record file.
- Clone's main folder after landing: no changed files (`git status` empty), still on `main`.
- Cleanup: copy stopped (port closed); its data folder, the clone and the install log removed from the test Mac.

Noted, not part of this check: the worker pointed out that the new message reads "AI couldn't finish this request." for
a failed copy. That came from the wording of the throwaway plan (no `action` given to `presentError`), and the change
existed only in the deleted clone. `memory-review.store.ts` calls `presentError(error).headline` the same way; that was
read in the code, not reproduced.
