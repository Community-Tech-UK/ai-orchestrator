# Open the selected Plan Queue question

## Status
Complete. Exact-document links now show the selected questions expanded and focused, with Show all and clear loading/error/answered-link states. Final focused suite, all seven canonical checks and the independent final full suite pass. Fresh task-completion-gate verdict: PASS, no findings. Reviewer and parent confirmed the nine source/test files match the tested copy. Real-renderer smoke covers Workboard Open, large backlog, encoded paths, same-run switching after folding, A→B→A during loading, refresh stability and answer identity; accessibility scan found no violations. Evidence: `_scratch/question-navigation-final-evidence/result-summary.json`, raw full log and captured checks/smoke output beside it. Review findings were reproduced and regression-covered before correction. Temporary clone and dev server removed; affected test-slot dependency setup restored. Browser Gateway read/health timed out, so automated headless project testing used synthetic data only. Packaged Electron and slow suites were not exercised for this renderer-navigation change; the installed app was not restarted and needs the new build to pick up the fix. No commits, pushes or branch changes.

## Goal and design
Opening a Plan Queue question from Needs you must display that document's questions expanded, with keyboard focus on the question section and a link back to all questions. Use the existing route, with an encoded `document` query parameter containing the exact source reference. Preserve grouping across runs and answer submission by item id. An old link must explain when no questions remain. Ordinary queue visits retain their existing folding behavior.

## Work
- [x] Trace source projection, Open navigation, page, question grouping and answer submission; run existing focused tests.
- [x] Carry document identity in Needs you links; react to query changes on the mounted queue page; filter the selected document's questions and expand them.
- [x] Verify the renderer behavior before updating tests, then cover encoded paths, large backlogs, repeated navigation, loading, answered links, keyboard focus, and answer identity.
- [x] Run focused tests, `npm run checks`, `npm run test:quiet`; independently review the task diff with task-completion-gate and fix actionable findings.

## Scope and risks
Only the Needs you projection, queue page and question-list input/template plus their tests, including router setup in the cancellation integration test. No persisted format or main-process changes. Preserve unrelated dirty-tree edits. Avoid refreshes resetting radio selections, keyboard focus or manual folding. The document can occur in several runs; show each matching question and retain its own item id. Browser work uses Browser Gateway on a browser computer only; automated headless project test tooling is allowed by the global exception. Use synthetic renderer data, never submit a real queued decision.
