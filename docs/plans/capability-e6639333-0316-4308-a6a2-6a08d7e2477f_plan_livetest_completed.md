# send_node_input: runtime probe on a remote Windows instance

Status: pending. Active live-test document; only the queue coordinator may close it.
Prerequisites: coordinator integration, a Harness app rebuilt from the verified change (so `send_node_input` appears in the orchestrator tools), and a connected `windows-pc` worker with Codex signed in. No restart of a production app is authorised by the worker task.
Owner: [capability repair plan](capability-e6639333-0316-4308-a6a2-6a08d7e2477f_plan.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md), [standing register](livetest-remediation-register.md). Register a reproduced failure there as a new LT item.

The unit and wiring specs, typecheck, lint, both builds and the LOC check pass in-loop. Only the real remote run below needs the rebuilt app and a signed-in Codex on the PC.

## 1. Second Codex turn on the same remote instance

- [x] From an agent session in the rebuilt app: `run_on_node` {node: "windows-pc", provider: "codex", prompt: a short prompt}; wait with `read_node_output` `waitMs` until `done`; call `send_node_input` {instanceId, message: a second short prompt}; wait with `read_node_output` `waitMs`; then `terminate_node_instance` {instanceId}.
- Expected: `send_node_input` returns `started: true`; the second prompt gets exactly one reply; the instance returns to idle; coordinator `app.log` shows no "Session restarted automatically" message and no Adapter exit event with previousStatus busy. Also expect refusals: `send_node_input` on an interactive session id, on another session's run_on_node instance, and while the instance is busy, each with a plain error and no prompt delivered.
- Why deferred: needs the rebuilt app containing this change plus a real Codex sign-in on the Windows PC; the worker cannot run either.

> Passed (2026-12-22): see the evidence run below.

## Evidence run — 2026-12-22

**Target.** The installed Harness app on this Mac (its `app.asar` rebuilt 08:02 local that day and containing
`send_node_input`; the queue worker's own tools included it) and the connected `windows-pc` worker (build
`f23ef176`), using the Codex sign-in already on the PC. No dev-app copy was started: the check needs the rebuilt app
and the PC's signed-in Codex, which a copy does not have. Times are local (UTC-3).

**Second turn (session `xsfltl06c`).**

1. 08:48:49 `run_on_node` {node `windows-pc`, provider `codex`} returned `xsfltl06c`, status `busy`.
2. `read_node_output` with `waitMs` 120000: `done: true`, `idle`, one reply `ALPHA-ONE` to the first prompt.
3. 08:49:00 `send_node_input` returned `{status: "busy", started: true}`.
4. `read_node_output`: `done: true`, `idle`, 5 messages in total. The second prompt has exactly one reply, `BRAVO-TWO`.
5. `app.log` from the run start until after termination: no `Session restarted automatically` and no
   `Adapter exit event`; the session's own messages show no restart notice.
6. `terminate_node_instance` listed `xsfltl06c` as terminated; a later read answered `Instance not found`.

**Refusals.**

| Case | Exact answer | Delivered? |
| --- | --- | --- |
| While busy (during turn 1) | `Instance xsfltl06c is still working (busy); wait for done with read_node_output waitMs, then send again` | No: the text is not in the PC session's messages |
| A session not started with `run_on_node` (the worker's own top-level session `c54jvp9zx`) | `Refusing to send input to c54jvp9zx: only instances this session started with run_on_node can receive input via MCP` | No: no new user message in that session |
| Another session calling on this `run_on_node` session (one-off job session `cgmwog9yf`, 09:03:45) | `Refusing to send input to xsfltl06c: only instances this session started with run_on_node can receive input via MCP` | No: the PC session still had its 5 messages |

The "interactive session" case used the worker's own session, so that a failed guard could not have put a prompt into
one of James's chats. The guard reads only the target's run_on_node lineage (`src/main/app/send-node-input.ts`).

**Getting the other-session refusal.** The job session's first call was refused with
`Orchestrator-tools RPC rate limit exceeded`, not by the guard. The same happened in two earlier job sessions (07:57
and 08:50). After a wait the identical call reached the guard. That is a separate defect, filed as LT-1463.

**Cleanup.** The three one-off automations named "One-off live check: send_node_input refusal (delete me)" were
deleted (one was left by an earlier worker that stopped part way through this check). The scratch folder
`/tmp/aio-lt-queue-bdb22240-owner` was removed. The finished job sessions remain in Harness's session history, which
an agent has no tool to delete.
