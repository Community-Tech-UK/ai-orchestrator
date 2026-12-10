## Snapshot of capability-80f33bd2-8c25-43fd-bc5b-ce9f7e04dfb5_history.md

# History: capability repair 80f33bd2 (round 1)

Reproduction (from source, no live app was disturbed): a hardened Codex child runs in exec mode (policy `never`). Codex
refuses MCP tools that are not read-only; `orchestrator.tool_execute` is the stable-mode wrapper for every non-core
orchestrator tool and `defaultToolAnnotations` marks it mutating. Only `list_automations` and `update_automation` were
pre-approved (`static-mcp-codex-config.ts`). This matches the recorded failure ("requires approval, but approval policy is
never"). Subagents do not inherit MCP tools; the child's lease owner id is its own instance id.

Built: `src/main/mcp/livetest-child-tool-approval.ts` (constants, `approvedToolsOf`, `assertToolAllowed`);
`approve_tools` in `plan-queue-livetest-child-tools.ts`; stored in `plan-queue-livetest-child.ts`; bridge env in
`orchestrator-tools-mcp-config.ts`; read in `spawn-config-builder.ts`; Codex approval in `static-mcp-codex-config.ts`;
enforcement through `restrictedTools` in `orchestrator-tools-rpc-server.ts` wired in `orchestrator-tools-step.ts`.
The server file hit its line ratchet, so install/restore cases now use the existing `dispatchValidatedTool` helper
(same behaviour, 923 lines against 925).

Choice: approve the wrapper in stable mode, because Codex can only approve a tool by its MCP name; the app-side allowlist
keeps this from widening. Tool names in the bridge env are filtered again to the two approvable names at TOML time.

Checks (worktree): `npm run checks` all green after the ratchet fix and a spec type fix (typecheck, typecheck:spec, lint,
check:ts-max-loc, check:ui-hints, build:main, build:renderer). Focused vitest: 10 files, 194 tests passed (new:
livetest-child-tool-approval, spawn-config-builder.livetest-child-approval, additions to test-extension-install-rpc,
plan-queue-livetest-child, static-mcp-codex-config, orchestrator-tools-mcp-config). Not run: full suite (verifier does),
any live app (needs rebuild).

## Round 2 (resume after the checker could not run the probe)

Checker finding: two test-Mac fixture workers never reached `plan_queue_livetest_child_start`; no child-start record or
grant in the log. Root cause found in source: the tool is refused unless the caller is a queue worker or checker in a
run that is `livetests` kind or a still-running capability repair (`plan-queue-livetest-child.ts:189-197`).
`planQueueLiveTestFixtureStart` in main only makes ordinary plans runs, so those fixture workers are refused by design.
The `kind: 'livetests'` fixture plus `planQueueLiveTestChildCallerCreate/Call` (runbook row 33) exist only in repair
bb30c7f6 (branch queue/capability-bb30c7f6-3e06-43d3-3144d0, not on main). Not duplicated here: no second repair.
Re-verified after the main merge: 6 focused spec files (72 tests) pass; `npm run typecheck` and `npm run lint` exit 0.
No code change this round.

## Round 3 (resume after bb30c7f6 landed)

bb30c7f6 is on main (bc8cc5828) and merged into this branch (90aea9b84); the stand-in caller files
`plan-queue-livetest-child-call.ts` and `live-test-child-call-handlers.ts` are present. No code change. Re-ran: 5 focused
spec files (58 tests) pass; `npm run checks` all 7 pass (typecheck, typecheck:spec, lint, check:ts-max-loc,
check:ui-hints, build:main, build:renderer). Live probe left to the independent checker per the acceptance item (needs a
real hardened Codex child and a connected browser computer).

## Round 4 (verifier round 2 finding)

Finding: on the test-Mac probe the hardened Codex child was created with both tools approved but ended before its turn
with "A live-test question session runs locally as an OpenCode session." Root cause: the stand-in caller's folder is
claimed with `claimLiveTestQuestionFolder` (`plan-queue-livetest-child-call.ts`), and the child inherited that folder
(`plan-queue-livetest-child.ts` startOne), so `createLiveTestQuestionAdapter` refused Codex.
Fix: when the caller's folder is a question folder, the child gets `mkdtempSync(<caller folder>/child-)` (unclaimed, so
a normal adapter is used); it is removed if the create fails and with the caller's folder otherwise. The returned
`workingDirectory` is the child's folder. Spec `plan-queue-livetest-child-call.spec.ts` now mocks `isHarnessLiveTest`
so the real folder check runs; new tests: own unclaimed folder and its removal; no leftover folder on create failure.
Ran: the two child specs (53 tests) pass; `npm run checks` all 7 pass. Live probe still left to the checker.
