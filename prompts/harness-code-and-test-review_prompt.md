# Make Harness easier to change and harder to break

Lead a read-only engineering review of AI Orchestrator (Harness). Find where a developer has to know too much, change the same rule in several places or trust a test that would miss a real mistake. Recommend the smallest changes that would make everyday work safer and simpler. Challenge the architecture where a local fix would leave the same problem elsewhere.

Stop after the review. Follow AGENTS.md and keep the current checkout intact. No product or test edits, branches, worktrees, commits, queue runs, tickets or changes to live data. Use synthetic inputs and disposable copies for experiments. Clean them up.

## Map the work before dividing it

Read the rejected decisions, architecture and testing guides. Check recent direct decisions, previous architecture reviews and active plans, including the December reliability work. Verify what actually landed. Give existing work credit and identify what's still missing.

Map current entry points, dependencies and test suites from the checkout. Separate generated files, fixtures and public contracts. Use recent fixes, files that repeatedly change together, duplicate logic and exceptions to existing checks to choose where to dig. File size, test counts and search matches are leads. Check what the tools skip and what they only warn about.

Divide the review by what someone does in Harness. Give independent read-only agents distinct questions, the project rules and a common evidence format. Work in batches as capacity allows. Coordinate shared test runs yourself. Cover these workflows and account for any major areas the map reveals outside them.

1. **Send a message.** Follow desktop and mobile through shared contracts, session creation, provider selection, streaming, cancellation and restore.
2. **Run a queued job.** Follow local and remote work through disconnect, pause, restart, review and integration. Who can advance the job after it changes hands?
3. **Run unattended.** Compare loops, scheduled jobs and delegated work. Who decides when to retry, stop, deliver a result or mark work complete?
4. **Recover what happened.** Follow saved history, memory, search and notifications back to what James sees after a restart. Where can two views disagree?
5. **Ship a change.** Trace one real recent change through shared types, generated code, builds, packaging and the tests that actually run. Which checks would have caught the original mistake?

## Prove the findings

For each workflow, follow a normal case and an interruption from the real caller through state changes to an observable outcome. Trace who writes, reads and clears the state. Compare similar paths. Look for duplicated decisions, wrappers that only forward calls, old implementations still running, repeated work and errors that look like success. Measure delays before claiming a speed benefit. Check dynamic registration, older saved data, mixed worker versions and external callers before calling anything unused.

For each proposed redesign, replay a recent change on paper. Show which decisions and files it touched, where the rule would live afterwards, what could be removed and what complexity the change adds. Compare with leaving it alone. Prefer removing an unnecessary step over introducing another service. Include useful product improvements when they remove a demonstrated failure or repeated manual step.

Review tests alongside each workflow. Group tests by the failure they catch. Check for repeated scenarios, mocks that supply the very result being tested, unreliable timing, skipped cases and warnings hidden in passing logs. Run a representative suspect test, break one real rule in an isolated copy and rerun the unchanged test. Restore the rule and try a harmless refactor. Record both results. Keep useful structural checks. For any proposed removal, identify the surviving test that catches the same failure or specify the replacement needed first.

Recheck these starting examples against current code, then look for other patterns independently.

- In `chat-components.spec.ts`, would the setup test catch `ChatDetailComponent.setupComplete` accepting a chat without a folder? Would it survive extra whitespace in the template?
- Compare the Save interaction in `automations-page.pre-check-save.spec.ts` with the real page's imports. What does the passing test prove, and what do its warnings tell you?
- Compare `VerificationRunStore.record` and `hasMatchingVerificationExecution`. Do the writer and reader need separate rules for normalising commands? Can a recorded run be read back and judged correctly?
- Compare the worker and reviewer paths in `PlanQueueItemFlow` when the connection drops before or after a report. Which decisions already belong to `PlanQueueConnectionWaits`?

## Report back to James

Recheck agents' evidence, merge findings with the same cause and have a fresh reviewer try to disprove the leading recommendations. Distinguish reproduced failures, traced maintenance problems and untested suspicions. A workflow with no findings is a valid result.

Lead with the three changes worth doing first, or fewer if the evidence is weak. Explain what each would improve in plain English. Include what to leave alone and why.

Give a numbered list of jobs ranked by impact, frequency, effort and risk. Use the same format for the agents' reports and the final list.

1. What goes wrong or makes a change expensive? Cite the files and lines, the evidence and its limits.
2. Where should the rule live? What can disappear, what must keep working and how will we prevent a repeat?
3. What check would prove the improvement? Identify any prerequisite, overlap with existing plans and work safe to do in parallel.

Put detailed evidence, checks run and gaps in an appendix. Stop before implementation.
