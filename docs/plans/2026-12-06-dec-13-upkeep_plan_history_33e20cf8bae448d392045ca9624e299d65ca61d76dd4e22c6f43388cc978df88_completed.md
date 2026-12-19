## Snapshot of 2026-12-06-dec-13-upkeep_history.md

# December upkeep plan 13: round evidence

## Step 1 (one job)

Built in the queue worktree (not committed by the worker):

- `src/main/plan-queue/plan-queue-plan-extract.ts`: new private `stepHeadingSections` holds the one heading pattern; `planSteps` and the new exported `stepHeadingProblem` both use it. Repeated number: the first number already seen, in document order, outside code fences. One heading: `it has only one step heading`. No heading, or a splittable plan: `null`.
- `src/main/plan-queue/plan-queue-markdown-source.ts`: `oversizedNote` now reads the file in both branches (unreadable and over 50 KB still gets the note; unreadable and under it still returns null, as before) and appends the cause and fix. With no cause, both wordings are unchanged.
- `scripts/plan-read-count.mjs`, `scripts/plan-read-count.d.mts`, `audit:plan-reads` in `package.json`. A read that is both ranged and errored counts as refused. A Read with no result in the record counts as whole with 0 characters (the plan's rule: whole = no range and no error). The missing-`--since` error goes to stderr, exit code 1.
- Specs: `plan-queue-plan-extract.spec.ts` (5 new cases), `plan-queue-markdown-source.spec.ts` (5 new), `plan-queue-run-start.spec.ts` (2 new: bulk start names `Step 7`; distinct steps still split with no note), `scripts/__tests__/plan-read-count.spec.ts` (new).

Checks run (all on the test machines through `npm run test:quiet` and `npm run checks`):

- the four spec files above: 1 failure on the first run (my own run-start case reused one item id; fixed), then green (run-start 18 of 18; the others passed in the first run, 68 of 69 then).
- `npm run typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc`: all passed.
- Not run: `build:main`, `build:renderer`, the full suite (the verifier's gates). No generator output changes (no IPC, alias or architecture change).

Live check 7 (running the counter on James's real records) is a later dated check in Step 6; nothing deferred by this step.

## Resume after main merge (9 December 2026)

The item was parked because keeping the branch current failed. The branch now contains main (merge-base equals main's tip, no conflicts). Reran on the test machines: the four specs (69 tests) passed; `typecheck`, `typecheck:spec`, `lint` and `check:ts-max-loc` passed. No code change was needed.

## Step 2 (one job, 9 December 2026)

Built in the queue worktree (not committed by the worker):

- `scripts/archive-register.ts` and `"register:archive": "tsx scripts/archive-register.ts"`. Exports `CLOSING_WORDS`, `OUTSTANDING`, `planArchiveMove`, `checkMove` and `archiveRegister`; `main` runs only when called directly. Dry run by default, `--apply` writes the archive first, then the register, each through a temporary file and rename, after re-reading both to confirm neither changed. The rule-6 check is its own exported `checkMove`: heading/anchor lines equal in order, index rows equal, every archive link has its anchor, no id twice in the archive. `archiveRegister` takes an optional `beforeWrite` hook, used only by the spec to prove the changed-while-working refusal.
- Choices: when a closed id has only stub sections it counts as "already a link stub", checked before "more than one section or already in the archive" (otherwise the 36 stubs would be counted under the second reason, since each is already in the archive). A row with more than 5 cells is still read (rows need at least 2 cells), which can only keep more in the register.
- `src/main/plan-queue/plan-queue-prompts.ts`: the 208-character line after the register line of `buildLivetestWorkerPrompt`, with a comment naming the failure it prevents. `plan-queue-prompts.spec.ts` has one new case (livetest worker and livetest step-up carry it; the plans worker does not).
- `src/main/context/prompt-budgets.spec.ts`: both ceilings failed after the edit. Measured: `queueLivetestWorker` 7,661 (was capped 7,500), `queueLivetestStepUp` 9,823 (was capped 9,700). Raised to 7,700 and 9,900 with a dated comment each. No other entry changed.
- `scripts/__tests__/archive-register.spec.ts`: 24 cases (every case in the plan's Tests paragraph, plus the fenced-row case, the two-sided changed-while-working refusal and a move that fails its own check). `scripts/__tests__/livetest-register-archive.spec.ts` is unedited.

The one real run (`npm run register:archive -- --apply` in the queue worktree, then the existing spec):

- Moved 3 entries, 9,113 bytes: LT-724, LT-725, LT-729.
- Closed ids not moved: 36 already link stubs, 4 with more than one section or already in the archive, 1 with no section, 0 for each of the other three reasons. 44 closed in all, exactly the count made for the plan at `b1ea9096d`.
- Register 1,509,973 bytes before, 1,501,792 after (0.54% smaller). Archive 439,132 before, 448,362 after. The register was 1,509,973 here, not 1,493,028, because main moved on since the plan's count.
- A second `--apply` printed `Nothing to move.` and changed nothing (the three moved ids then count as stubs: 39).
- The existing archive spec passed before the run (5 tests) and after it (5 tests, run on the test machine and locally).

Checks run: `npm run test:quiet` on `archive-register.spec.ts`, `livetest-register-archive.spec.ts`, `plan-queue-prompts.spec.ts`, `prompt-budgets.spec.ts` (223 tests, exit 0); `npm run typecheck` (exit 0); `npm run typecheck:spec` (exit 0); `npm run lint` (exit 0); `npm run check:ts-max-loc` (exit 0). `scripts/archive-register.ts` is also typechecked on its own under `--strict`, since the project configs do not include `scripts/`. Not run by the worker: `build:main`, `build:renderer`, the full suite (the verifier's gates). No generator output changes. Nothing deferred to a live check by this step.

### Verification round 1 fix (9 December 2026)

Finding: after the two-file unchanged check, the archive was replaced and only the register was re-read, so an archive edit in between was not caught. Fix in `scripts/archive-register.ts`: after the archive write (new test hook `afterArchiveWrite`) both files are re-read and the register is left alone if the register differs from what was read or the archive differs from what was written; after the register write both files are checked against what was written, with an error naming the check to make. A true two-file atomic write is impossible, so this narrows the window to the single rename; the archive-first order keeps a stop harmless (extra copies only). Two new spec cases (archive edited, register edited after the archive write): 26 tests pass. `typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc` all exit 0.

## Step 3 (one job, 9 December 2026)

Edited five files in `docs/decisions/rejected/` in the step's worktree (`privacy-and-architecture.md` +7 lines, `provider-and-account-policy.md` +19/-1, `ui-and-product-scope.md` +24, `research-savings-claims.md` +7, `context-and-loop-strategies.md` +14/-1). README untouched. Eleven new entries appended at the end of each named file, each Reason ending `(December 2026 list.)`: privacy 1; provider 2, 3, 11; ui 4, 7, 8, 9; savings 5; context 6, 10. Entries 1 and 10 keep their `Not covered` line last, as in the existing files. Titles use the files' curly apostrophe; entry 4's parenthetical about oh-my-codex moved from the title into its Reason. Three changes made as written: heading widened to `...machine-started Claude and Codex`; "unchanged-file stubs" removed from the micro-compaction Reason; the 2.1.317 `Note:` line added after Reason of "File rereads as a major savings lever" (Stance and Reopen when untouched).

Checks by search: `grep "^## "` across the folder shows no repeated title; `Strip James’s plugins` appears once; `(December 2026 list.)` appears 11 times; the diff removes exactly two lines (the old heading and the old micro-compaction Reason) and adds the rest. The old heading is named only as plain text in two completed Linear-run plan documents (`2026-12-05-linear-run-sessions-no-linear-tools_*_completed.md`), never as a link or anchor, so nothing breaks; those closed documents are not edited. No code, tests or generators involved, so no test/typecheck run for this step. Nothing deferred.

## Step 4 (one job, 9 December 2026)

**4a. Codex reviewer value: checked, built.** `codex --version` printed `codex-cli 0.175.0` (the plan names 0.174.0; the nvm install at `~/.nvm/versions/node/v24.22.1/bin/codex`, the bare `codex` in this shell is a function that failed, so the binary was called by path). `codex app-server generate-json-schema --out <new folder under /tmp>` ran and wrote the schema (folder deleted afterwards). In `v2/ThreadStartParams.json`, `v2/ThreadResumeParams.json` and `v2/TurnStartParams.json` the `approvalsReviewer` property refers to `ApprovalsReviewer`, whose allowed values are `user`, `auto_review` and `guardian_subagent` (legacy). `user` is listed, so it was built:
- `app-server-types.ts`: `ThreadStartParams.approvalsReviewer` narrowed from `unknown` to `'user'`; `ThreadResumeParams.approvalsReviewer?: 'user'` added; turn start left as it was. The file is now 698 lines (limit 700).
- `codex-thread-requests.ts`: `approvalsReviewer: 'user'` in the object `startCodexThread` and `resumeCodexThread` send, before the `config` override, so the retry after a rejected override keeps it.
- `codex-native-conversation-adapter.ts`: the field added to the `thread/start` and `thread/resume` requests.
- Search of `src/main` (non-spec, non-generated) for `'thread/start'` and `'thread/resume'`: senders are only `thread-start-retry.ts:91` and `thread-resume-retry.ts:69` (both reached from the two functions above) and the two ledger requests. No other sender.
- Tests: new case in `codex-thread-requests.spec.ts` (first request and the retry after an unsupported override both carry `approvalsReviewer: 'user'`, start and resume); `codex-native-conversation-adapter.spec.ts` start request now matches `approvalsReviewer: 'user'` and a resume assertion was added. Both files: 27 tests passed. Seven neighbouring Codex adapter specs (thread recovery, reopen policy, initializer thread policy, start and resume retry, audit regressions, turn handoff): 90 tests passed.
- Live check 6 (the same schema check on James's Mac) is therefore not needed for the value; Step 6 may still keep a note that a real Codex thread accepts the field.

**4b.** Nothing built, as written.

**4c. MCP comment.** One comment line added above the `try` in `instance-system-prompt.ts` (the text the plan gives). Verified before writing it: `formatRuntimeToolContext` returns null when there are no server summaries and no tools (`mcp-manager.ts:496-499`). Nothing deleted.

**4c. Cursor sender search (read only, nothing changed).** Non-test places under `src/main` that can start a session or call on provider `cursor`, and whether each sends a prompt on a timer or at startup:
- `providers/failover-manager.ts:203-216`: a 30-second timer (`startHealthCheck`, started from `:162`) runs `checkAllProviderHealth`, which calls `checkProviderStatus`. For cursor that is `CursorCliProvider.checkStatus` (`cursor-cli-provider.ts:96-113`), which runs `cursor-agent --version` with a 5-second timeout. No prompt.
- `bootstrap/capability-probe.ts:48-54` and `providers/provider-doctor.ts`: the startup probe asks the doctor, whose cursor probes are `cli_installed` and `cli_shadow_check` (`which`, install scan). The `authenticated`, `reachable` and `account_pool` probes do not apply to cursor (`appliesTo` at `:313`, `:437`). No prompt.
- `ipc/cli-verification-ipc-handler.ts:406-412`: `listAvailableModels` runs `cursor-agent --list-models` when the Settings model list is opened. No prompt.
- `core/system/provider-quota/cursor-usage-summary-probe.ts` and `quota-auto-refresh.ts:52`: reads Cursor's usage summary over HTTP; no session, no prompt.
- Send a first prompt, but only when a person or a configured run asks: `orchestration/consensus-coordinator.ts:56` (default priority list, user-started consensus), `ipc/cli-verification-ipc-handler.ts` and `orchestration/cli-verification-extension.ts:94` (cross-check runs; cursor fourth in preference), `compare/multi-provider-compare-service.ts:34` (compare), `orchestration/scaffolding-local-provider.ts:42` (workflow gates, last in preference), `magic-prompts/magic-prompt-registry.ts:153-203` (a prompt that may name cursor), `mobile-gateway/mobile-gateway-session-plan.ts:34` (read-only preview, no session), Plan Queue workers and automations that pick `cursor` (`plan-queue-worker-report.ts:32`), and ordinary sessions (`instance/lifecycle/create-validation-helpers.ts:62`).
- Result: nothing in this list sends a prompt on a timer or at startup. The only timer touching cursor sends `--version`. The 177 first-turn prompts in one week therefore come from sessions or one-shot calls someone or something configured (an automation, a Plan Queue run, a cross-check or a title/helper fallback list that includes cursor), and the code alone cannot say which. Not identified from code; the dated live check counts again after the next nightly run, and a periodic prompt probe is not proposed.

**4d. Title-generation repeat: not reproduced; nothing changed in the writers.** Read all writers: `live-title-source.ts:96` (one `recordModelCall` per request sent to a resident session, at most two per session, and none when no request reached the CLI), `auto-title-service.ts:556` and `:564` (one success row or one error row per CLI call; the loop `continue` only moves to the next candidate after a real call), `buildAuthorizedAuxiliaryFallback` (one row per helper call that fell back), `recordSuccessfulAuxiliary` (one row), `reserveAuxiliarySpend` (one reservation line, a different shape). Backfill from history is deduplicated (`aiTitleInFlight`, `aiTitleFailures` in `history-manager.ts:129-141,620-660`). Subscribed listeners in `recordCostAttribution` only read. New spec `src/main/instance/auto-title-service.cost-rows.spec.ts` drives real `AutoTitleService`, `AuxiliaryLlmService` and `requestLiveTitle` with fake adapters, subscribes with `subscribeCostAttribution`, and asserts: resident path gives exactly one fallback row plus one `claude` row for instance `i-1`; escalation path gives exactly one row per CLI call, including calls that return nothing or throw. Both pass (2 tests), so the spec is a guard, not a failing regression test. The repeat in the December count is therefore not produced by one title call in this code; it may come from how the count was made (for example reading the same line through two files) or from older code. The dated live check counts repeats in real data.

**Checks run (worktree):** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): all passed, run on the Windows PC. Targeted tests listed above. No generated file changed, so `generate:architecture` was not run.

## Step 5. Delete the rule that can never fire

**Built (worktree):** removed the `Deny Dangerous Bash` object and its comment line from `SYSTEM_RULES` in `src/main/security/permission-manager.ts`. Nothing added in its place. New `src/main/security/permission-manager.system-rules.spec.ts` (3 tests): a fresh manager's system rule set has no `bash_dangerous` rule; `deferredPermissionResource('Bash', ...)` gives `bash_execute` (including for `rm -rf /`); a saved user rule with scope `bash_dangerous` still loads and denies a matching request. Changed test: `permission-manager.never-delegable.spec.ts` `tags decidedBy="rule" for a matched system rule` now sends `git_operation` / `git status` and expects `allow` with `decidedBy` `'rule'` (name kept).

**Search:** `git grep bash_dangerous -- src packages scripts` still finds it in `permission-manager.ts` (type, two regex branches), `shadowed-rule-detector.ts` (two places), `derive-subagent-permission.ts:27`, `security.schemas.ts:76` and tests. `git grep "Deny Dangerous"` finds nothing in src, packages or scripts. No new refuse rule or setting was added; the bash-validation pipeline and the closed 2026-04-05 spec are untouched.

**Checks:** `npm run test:quiet` on `src/main/security`, `src/main/instance` and the derive-subagent spec: 366 files, 5101 tests passed (includes the unchanged shadowed-rule and sub-agent specs). `npm run checks` for typecheck, typecheck:spec and lint: all passed.

## Step 6 (one job, 9 December 2026)

Documents updated in the step's worktree: `AGENTS.md` (Live-Test Deferral: one sentence after the register sentence), the register header (the move is done by `npm run register:archive`, the seven closing words listed exactly, an entry whose row says a check is pending or open never moves), `docs/plans/livetest-campaign-runbook.md` (one line after the register paragraph near the end naming the command; the quoted prompt block near line 24 left alone), `scripts/audit/README.md` (new section naming `npm run audit:plan-reads`). `docs/screen-and-wording-guide.md` needs no change: the only new words are the Step 1 queue note, written to its rules.

Live-check file written at `docs/plans/2026-12-06-dec-13-upkeep_plan_livetest.md` (root checkout, untracked): header, `Built on: 9 December 2026`, four paragraphs, six open tick boxes (checks 1 to 5 and 7), none for the standing trigger. Checks 4 and 5 are due 16 December 2026. Check 6 left out because Step 4 could run `codex` and found `user` allowed; a plain line says so. Under check 4 the cursor senders (file names); under check 5 `Step 4d: not reproduced`; under check 2 that Step 4a built the value.

`npm run check:docs-retire`: `Docs: 41 closed docs are past the 30-day cutoff and can move (0.9 MB). Last batch: 2026-12-09. due. Run npm run docs:retire.` Result is `due`; `docs:retire` was not run, James approves the next batch.

Checks: `npm run test:quiet -- scripts/__tests__/livetest-register-archive.spec.ts scripts/__tests__/archive-register.spec.ts`: 31 tests passed (exit 0), so the register header edit did not break the archive spec. `git status --short docs/plans | grep dec-13`: plan, history and live-check file all `??`.

## Close-out verification (19 December 2026)

The queue checkout and main were both f08c4ea37. No branch diff, no open plan boxes, no standalone spec (plan line 33). All six step commits and every listed direct change are ancestors. Only the root Status and this evidence changed.

- The bulk run still uses oversizedNote and stepHeadingProblem (plan-queue-markdown-source.ts:39-53,113-116 and plan-queue-plan-extract.ts:150-157). The audit recognises the step prompt (plan-queue-prompts.ts:151 and plan-read-count.mjs:22,138-144). Tests used made-up records.
- The archive command remains in the live worker prompt (plan-queue-prompts.ts:289). The dry run found nothing to move (1,970,815 bytes unchanged). The original archive spec is unchanged since before Step 2. Both prompt budgets pass at the later limits set by 4a0687aec (prompt-budgets.spec.ts:133,157). The archive checks and the four documentation updates remain in place.
- Compared the five rejected-idea files to 6afeb4d7e. No difference. Confirmed 11 unique new headings with the required fields and all three revisions.
- The later Codex protocol stamp is 0.177.4 (febe5523d). Start and resume still send user, including retries and the ledger (codex-thread-requests.ts:50,55 and codex-native-conversation-adapter.ts:163-194). The MCP comment remains (instance-system-prompt.ts:447). See Step 4 above for the Cursor search and schema evidence. Kept the newer title routing (451f30594 and 0fb91d975). The resident call is now recorded at live-title-source.ts:154. No duplicate reproduced by the cost tests.
- Step 5 removed only the built-in rule. The saved scope remains (permission-manager.ts:54,1040,1179). The system, user and subagent rule tests passed.
- Verified the live document header, four paragraphs, dated boxes 1–5 and 7, both count commands and the audit command. These checks run after closure as specified at plan line 258. None was marked passed here. No private records read.

Commands exited 0, including the three standard generators (no diff), register dry run, targeted tests (366 plus 37 on the Windows PC), static checks and document assertions.

```text
npm run generate:ipc
npm run generate:aliases
npm run generate:architecture
npm run register:archive
npm run test:quiet -- scripts/__tests__/plan-read-count.spec.ts src/main/plan-queue/plan-queue-plan-extract.spec.ts src/main/plan-queue/plan-queue-markdown-source.spec.ts src/main/plan-queue/plan-queue-run-start.spec.ts scripts/__tests__/archive-register.spec.ts scripts/__tests__/livetest-register-archive.spec.ts src/main/plan-queue/plan-queue-prompts.spec.ts src/main/context/prompt-budgets.spec.ts src/main/cli/adapters/codex/codex-thread-requests.spec.ts src/main/conversation-ledger/__tests__/codex-native-conversation-adapter.spec.ts src/main/instance/auto-title-service.cost-rows.spec.ts src/main/security/permission-manager.system-rules.spec.ts src/main/security/permission-manager.never-delegable.spec.ts src/main/orchestration/__tests__/derive-subagent-permission.spec.ts
npm run test:quiet -- src/main/instance/live-title-source.spec.ts src/main/cli/adapters/codex/app-server-client-protocol.spec.ts src/main/cli/adapters/codex/app-server-client.spawn.spec.ts
npm run checks -- "npm run typecheck" "npm run typecheck:spec" "npm run lint" "npm run check:ts-max-loc" "npm run check:ui-hints"
npm run check:docs-retire
Docs: 65 closed docs are past the 30-day cutoff and can move (1.2 MB). Last batch: 2026-12-15. due. Run npm run docs:retire.
```

No retirement performed. Full suite, builds and independent review remain with the queue verifier. No branch changes, commit or rename by the worker.
