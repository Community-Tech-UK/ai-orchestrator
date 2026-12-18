## Snapshot of capability-a5748b4d-bdd4-4acc-b655-ae3d8088a934_history.md

# Capability repair a5748b4d history

## Round 1 (worker, 17 Dec 2026)

Reproduction: the pinned OpenCode 2.5.1 fixture from repair 05202e42 is on main (`opencode-fixture.js`, `resolveLiveTestOpenCodeFixture`), so "a pinned OpenCode 2 executable for a disposable copy" already exists. What the check cannot do with it: the scripted model answered any request with "OK." Throwaway profile `/tmp/aio-lt-a5748-probe` on this Mac, real `opencode acp` 2.5.1, small ACP client (two chat turns, then `/compact`):
- the compaction request is a tool-carrying chat request whose last user message starts "You MUST summarize the conversation above" and asks for a markdown template (Objective, Requirements, Decisions, Work State/Completed/Active/Blocked, Next Move, Relevant Files, Important Context);
- "OK." gave `opencode/compaction` `started`, then `failed` ("Compaction summary did not match the required template"), after one retry request;
- the answer was instant, so no window to cancel.

Built: `--hold-compaction-ms` and a template-conforming summary reply in `opencode-fixture.js`; compaction counts in `status`; 6 new specs and 3 extended ones in `opencode-fixture.spec.ts`; campaign and capability runbook text.

Real-binary result with `--hold-compaction-ms 120000`: held compaction cancelled by `session/cancel` after 3 s gave `status: failed`, `error.type: aborted` ("Compaction cancelled"), prompt result `stopReason: cancelled`; the same session then answered a chat turn and the next `/compact` completed. Fixture status: `compactions 2, compactionHeld 1, compactionHeldClosedByClient 1, compactionHeldForMs [2989]`.

Findings outside this job: (1) 2.5.1 reports a cancelled compaction as `failed`/`aborted`, not `cancelled` (2.3.0 did); `OpenCodeAcpUpdates.compaction` calls `onCompactionFailed()` for any `failed`, so with the LT-1178 fix the recheck should confirm a client-cancelled compaction is still not restarted from a summary on 2.5.1. (2) 2.5.1 sends no summary text over ACP (no `summary` on the completed marker, no `compaction_summary_chunk`), so "Show summary reveals recorded text" has nothing to show on this version. (3) The LT-1178 source fix (commit 436c9215c) is on branch `queue/2026-10-20-oct2-later-652acf`, not main.

Gates: `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) all pass, run on the Windows PC. `npm run test:quiet -- scripts/remote-checks/opencode-fixture.spec.ts`: 40 pass (run on the PC's Linux space; on this Mac's sandbox `ps` is refused, so the 3 older specs that find the server with `ps` fail here, unchanged by this work). `remote-checks.spec.ts`, `live-test-context.spec.ts`, `opencode-cli-launch.spec.ts`: 120 pass.

Cleanup: probe profile, scripts and server removed; no process left.
Not run: a Harness session through the fixture, the dev-app launch on the test Mac, the Windows PC (launcher is a shell script).
