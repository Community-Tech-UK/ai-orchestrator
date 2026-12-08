# Live check: Codex checker skill record (capability 713b20a8)

Plan: [capability-713b20a8-163a-4f9a-a877-1dfbf70cfc53_plan_completed.md](capability-713b20a8-163a-4f9a-a877-1dfbf70cfc53_plan_completed.md)
Remediation flow: a reproduced defect goes into `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (run `node scripts/next-lt-id.mjs --reserve` first). Read `docs/plans/livetest-campaign-runbook.md` before running.
Prerequisites: a rebuilt dev app containing the reviewed checkpoint (`dev-app.js start --port <p> --data /tmp/aio-lt-skillrecord`, with `--checked-tree <checkpoint-tree>`), on the Windows PC or test Mac; a signed-in Codex there.

## Checker turns leave a `required-skills` record

- Steps: in the owned app, run a plan-queue checker on Codex with the checker skills catalog set to "omit" (setting `codexCheckerSkillCatalog`). Let it take one turn. Read `<data>/session-policy/<today>.jsonl` with `dev-app.js shell --port <p>` and filter rows with `"event":"required-skills"`.
- Expected: one row per checker turn with `queueRole:"verifier"`, `catalogOmitted:true`, `skills` containing `task-completion-gate`, `governingSkillNamed:true`, and the checker's `threadId`/`instanceId`. The row holds names only (no prompt text, no paths). Worker and chat sessions in the same app write no such row.
- Why deferred: needs a rebuilt app and a signed-in Codex on a remote test computer; unit tests cannot show the shipped build writes the row.

## Evidence run — 2026-12-08

Build: owned dev copy of this checkout (tree `3ea6dc05ed034d6768c9abd0a8fcbde401feecfa`, the landed change), started with `dev-app.js start --port 9770 --data /tmp/aio-lt-queue-2565b766 --needs codex`. It ran on the test Mac (`ct-test-mac`). The copy reported Codex ready and Cursor ready (Claude and Copilot not signed in), read with `getStartupCapabilities()`. Focus emulation was enabled before every CDP call.

### Checker turns leave a `required-skills` record — PASS

- Setup: `setSetting('codexCheckerSkillCatalog','omit')` (was `trial`); an ordinary Codex chat session as the run's parent; `planQueueLiveTestFixtureStart` with workers `cursor` and verifiers `codex` (a Codex checker must differ from the worker's provider, and Claude and Copilot were not signed in, so Cursor was the worker). The fixture run reached `completed` after one Codex checker session (instance `x4ag6zqyi`).
- Read `<data>/session-policy/2026-12-08.jsonl` through `dev-app.js shell`. The file held 3 rows: one `required-skills`, two `turn-share`. The `required-skills` row (the only one):
  `{"at":"2026-12-08T03:40:08.723Z","event":"required-skills","provider":"codex","sessionKind":"plan-queue","queueRole":"verifier","threadId":"01a253bc-bf6e-7ee3-86fe-61be92cbe91e","instanceId":"x4ag6zqyi","skills":["task-completion-gate"],"via":"mention","catalogOmitted":true,"governingSkillNamed":true}`
- Matches the expected result: `queueRole:"verifier"`, `catalogOmitted:true`, `skills` contains `task-completion-gate`, `governingSkillNamed:true`, `threadId` and `instanceId` present, names only (no prompt text, no paths). The `threadId` equals the checker's `turn-share` row thread id (`01a253bc-bf6e-7ee3-86fe-61be92cbe91e`, instance `x4ag6zqyi`), so the row belongs to the real Codex thread, not a placeholder.
- One row per checker turn: the checker had one counted turn (one `turn-share` row, `sessionKind:"plan-queue"`) and one `required-skills` row.
- Negative control: the parent Codex chat session (`xhz2o46j1`, `sessionKind:"chat"`) took a turn (its own `turn-share` row at 03:42:15Z) and wrote no `required-skills` row. The Cursor worker wrote none either.
- Not tested: a rejected or stale send writing no row (covered by unit specs, `codex-cli-adapter.required-skills.spec.ts` and `codex-exec-skills.spec.ts`); the exec (command-mode) path (the checker ran on the app-server path, `via:"mention"`); remote-worker checkers (known follow-up, not covered by the change).

### Cleanup

Fixture removed (`fixtures: []` after), parent session terminated, `codexCheckerSkillCatalog` restored to `trial`, dev copy stopped (`stopped the Harness copy on port 9770`). Scratch helper files deleted. `git status --short` in the worktree is clean.

> Closure history: `capability-713b20a8-163a-4f9a-a877-1dfbf70cfc53_livetest_history_4b03786c920799d20f845eaf322285b7a8fd096e5846cd88c27349abc1fea4c0_completed.md`.
