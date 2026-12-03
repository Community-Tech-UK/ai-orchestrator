The fix is small: delete the final workflow step that exits with an error on drift. The step that opens or updates the tracking issue already carries the sync instructions and the snapshot diff, so it stays as it is. Real errors still turn the run red without that step. I couldn't save this to the plan file because file writing is turned off in this session, so the full plan is here.

**Why real failures still go red:** the workflow steps run under bash with "stop on error" switched on. Without `--check`, the sync script exits with an error when models.dev can't be reached or returns bad data (`scripts/sync-model-catalog.ts:151-174`). Any failing `gh issue` command fails the issue step. So nothing extra is needed to keep real failures red.

## 1. Steps
1. In `.github/workflows/model-catalog-watch.yml`, delete the step `Fail until catalog drift is reviewed` (lines 88-90, `if: steps.refresh.outputs.drift == 'true'`, `run: exit 1`). Leave the `Refresh model-catalog snapshot` and `Open or update drift issue` steps unchanged. The issue body already contains:
   - the instruction to run `npm run sync:model-catalog`
   - the review guidance, including updating `PROVIDER_MODEL_REPLACEMENTS`
   - a link to the run
   - the `git diff --unified=2` of the snapshot inside `<details>`
2. In the drift branch of the refresh step, add one line: `echo "::notice title=Model catalog drift::Drift found; the 'Model catalog drift detected' issue was opened or updated."`. This shows drift on the run page without turning it red. Use a notice rather than a warning so it doesn't look like a failure.
3. Update the test `checks model-catalog drift on a schedule and raises one durable issue` in `scripts/__tests__/release-workflow.spec.ts` (lines 74-102):
   - Remove the `fail` lookup and its assertions (lines 87, 100-101).
   - Assert that no `watch` step is named `Fail until catalog drift is reviewed`, and that no step's `run` contains an `exit 1` line.
   - Assert that no `watch` step sets `continue-on-error`, so real failures can't be hidden.
   - Assert that the issue step's `run` still contains `npm run sync:model-catalog`, `PROVIDER_MODEL_REPLACEMENTS`, `git diff --unified=2` and `` ```diff ``.
   - Assert that the refresh step's `run` contains `::notice`.
   - Rename the test, for example to `…raises one durable issue and stays green on drift`.
4. Update `docs/architecture.md:133`. Replace "…and fails on drift so catalogue changes cannot disappear as a transient CI warning" with: the watch opens or updates one durable issue carrying the sync instructions and the exact diff; that issue is the drift signal; the run fails only on real errors (sync or models.dev failure, install failure, issue update failure).
5. Leave alone the completed spec and plan under `docs/superpowers/` (`2026-09-02-actionable-model-catalog-…_completed.md`) that say the watch "deliberately fails". They are historical records, and repo rules forbid adding to `_completed` files. Mention this in the final summary.
6. Leave the warning-only drift step in `.github/workflows/ci.yml` unchanged. It already doesn't fail.

## 2. Files to touch
- `.github/workflows/model-catalog-watch.yml`
- `scripts/__tests__/release-workflow.spec.ts`
- `docs/architecture.md`

## 3. How to test
```bash
npm run test:quiet -- scripts/__tests__/release-workflow.spec.ts
npx tsc --noEmit
npm run typecheck:spec
npm run lint
npm run check:ts-max-loc
npm run build:main
npm run build:renderer
npm run test:quiet
```
- Also run `actionlint .github/workflows/model-catalog-watch.yml` if it's installed.
- A live run (starting the workflow by hand on GitHub while the snapshot has drifted) needs push access and GitHub itself. Unless that is authorised, report it as not run.

## 4. Done-when
- The watch workflow has no step that fails because of drift. A run that finds drift ends green, shows a notice, and creates or updates the `Model catalog drift detected` issue.
- The issue body still has the sync instructions, `PROVIDER_MODEL_REPLACEMENTS`, the run link and the snapshot diff.
- A sync script error (including models.dev being unreachable), an install error or a `gh` error still fails the run. No `continue-on-error` or `|| true` has been added.
- The updated `release-workflow.spec.ts` passes, and would fail if a drift `exit 1` step came back.
- `docs/architecture.md` describes the new behaviour.
- All the checks listed under "How to test" pass.