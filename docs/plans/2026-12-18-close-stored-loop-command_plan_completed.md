# Close a stored loop from the command line

## Status

On main: yes (this landing commit)
Built in the queue worktree; ready for the independent verifier. `aio-mcp loop close <id> [--json]` added (CLI, RPC
route `orchestrator_tools.loop.close`, parent operation, docs). Uses `LoopStore.closeStoredRun` only; refuses a run the app
holds in memory, one being restored, one already ended, and an unknown id. Targeted tests and `npm run checks` pass; the
full `npm run test:quiet` is left to the verifier. Plan Queue rule: `resume` has none (only the spawn-depth limit), so
`close` has none either and is not behind the spawn-depth limit (it starts no work). Verifier round 1 fixed: live-test commands now use `loop list --all --limit 200 --json`. Remaining: the five real closes, in
`2026-12-18-close-stored-loop-command_plan_livetest.md` (needs a rebuilt, restarted Harness). Evidence: `_history.md`.

## Why

Two live-check documents have waited since early December for James to press Close on five paused loops from May to July 2026.
He can't: the Close button sits in the "Past loop prompts" list inside the chat a loop ran in (`loop-past-runs-panel.component.ts`,
keyed by `chatId`), and the chats of all five are gone from the saved conversations (checked 18 December: no entry in the history
index and no archive owns any of the five chat ids). `aio-mcp loop` offers only `list` and `resume`.

## Change

Add `aio-mcp loop close <loop-run-id> [--json]` beside `list` and `resume` (`src/main/mcp/loop-cli.ts`, `loop-cli-contracts.ts`,
`orchestrator-tools-rpc-loop.ts` and its wiring in `src/main/app/orchestrator-tools-step.ts`).

- It closes a stored run the way the app's Close button does, through `LoopStore.closeStoredRun`. No second implementation and no
  direct database writes elsewhere.
- It must never stop a running loop. Refuse a run that is live or being restored in this app, and one that has already ended, each
  with a plain reason. Do not call `cancelLoopOrCloseStoredRun` as it is, because that cancels a live loop first.
- One exact id per call. No "close all".
- It prints the run's start date, its goal (shortened), and that it can no longer be resumed.
- A session the Plan Queue started cannot use it, the same rule `resume` follows if it has one; check and say which applies.
- Update the CLI help, `docs/AIO_MCP_CLI.md` and `docs/llm/AIO_MCP_CLI_REFERENCE.md`.

## Acceptance

- [x] A paused, non-live stored run is closed: status and end time change, its checkpoint can no longer be resumed, and `loop list
      --all` shows it ended.
- [x] A live run, a run mid-restore, an already ended run and an unknown id are each refused and left unchanged (tests for each).
- [ ] Tests cover the CLI, the RPC route and the store call; `npm run checks` and `npm run test:quiet` pass.
- [ ] Deferred live check, in `2026-12-18-close-stored-loop-command_plan_livetest.md` (needs a rebuilt, restarted Harness): run
      `loop close` once for each of the five runs below, then `loop list --all --limit 200 --json` (before and after; the default limit hides four of the five) and confirm each is `cancelled` with a non-null `endedAt`. James has approved
      closing exactly these five, including the two that could still be resumed. Then tick the matching checks in
      `2026-10-20-oct2-later_livetest.md` section 1 and `2026-10-10-oct-phase0-confirmed-fixes_livetest.md`.

| Run | Started | Could be resumed |
|---|---|---|
| `loop-1778363605952-38a768a3` | 9 May 2026 | no |
| `loop-1778974464545-b67e72ab` | 16-17 May 2026 | no |
| `loop-1780928293263-79af2227` | 8 June 2026 | no |
| `loop-1781078465160-f34c04e2` | 10 June 2026 | yes |
| `loop-1783903491071-cf218202` | 13 July 2026 | yes |

> Closure history: `2026-12-18-close-stored-loop-command_plan_history_d8a8f4b01d17f680009df6ba2386340b5314dacfd88bba3ab660b28f56bc5570_completed.md`.
