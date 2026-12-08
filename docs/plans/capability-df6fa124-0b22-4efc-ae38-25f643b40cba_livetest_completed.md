# Live test: capability repair df6fa124 (overlay and limits log lines)

Plan: [capability-df6fa124-0b22-4efc-ae38-25f643b40cba_plan_completed.md](capability-df6fa124-0b22-4efc-ae38-25f643b40cba_plan_completed.md)
Prerequisite: an app rebuilt from the reviewed checkpoint, started with `scripts/remote-checks/dev-app.js start` on the Windows PC or test Mac, debug log level on. Remediation flow: reproduced defects go in `livetest-remediation-register.md` per AGENTS.md.

## Overlay and limits lines appear for a spawned queue worker

Steps: in the owned app start a disposable Claude session with machine role plan-queue (or run the Plan Queue live-test fixture with a Claude worker). Read the app log through `logGetLogs`, filter subsystems `ClaudeCliAdapter` and `ClaudeEnvPack`.
Expected: a `claude settings overlay` line with `role: "plan-queue"`, `preCompactRole: "queue-worker"`, `topLevelKeys` including `hooks` and `precomputeCompactionEnabled`, `hookEvents` including `PreCompact`. A Plan Queue worker runs in YOLO mode, where the builder deliberately adds no permission hooks (`claude-cli-argv-builder.ts`, `permissionHookEnabled` is false when `yoloMode`), so `hookEvents` is `{PreCompact: 1}` for it. `PermissionRequest` and `PreToolUse` appear only for an ask-first (non-YOLO) machine session, so do not expect them from a queue worker. Also expect `switches.precomputeCompactionEnabled: false`; and a `claude native limits` line with depth `1`, per-session `60`, concurrent `6`, fork `0`. Neither line contains a hook command or path.
Why deferred: needs a rebuilt app and a real Claude spawn; the unit tests cover only the builders.

## Evidence run — 2026-12-08

Method: a disposable development copy of the queue worktree (tree `98343feb…`, checkout of branch `queue/capability-df6fa124-0b22-4efc-4b2ee6`, which is at main `b7cf39444`) on the test Mac, started with `dev-app.js start --port 9895 --data /tmp/aio-lt-queue-d24b2ee6 --mac --remote-only`, driven over CDP with focus emulation on. Log level set to debug through `logSetLevel('debug')` after start. A disposable Codex parent session in the copy started a Plan Queue fixture (`planQueueLiveTestFixtureStart`, `small` workload, worker `claude` / `claude-haiku-5-5`, verifier Codex). Redacted log slice kept at [app-log-lines.txt](evidence/2026-12-08-capability-df6fa124/app-log-lines.txt).

### Overlay and limits lines appear for a spawned queue worker: PASS (with one caveat below)

Observed in the copy's `app.log` for worker session `5a2d1062…`, the real Claude spawn path (`ClaudeCliAdapter` builds the arguments, `ClaudeEnvPack` builds the environment):
- `claude settings overlay` (subsystem `ClaudeCliAdapter`): `role: "plan-queue"`, `preCompactRole: "queue-worker"`, `overlayPresent: true`, `topLevelKeys: ["enabledPlugins","precomputeCompactionEnabled","hooks","bashOutputMaxChars"]`, `hookEvents: {"PreCompact":1}` (as expected for a YOLO queue worker: no `PermissionRequest` or `PreToolUse`), `numericSettings: {"bashOutputMaxChars":12000}`, `switches: {"precomputeCompactionEnabled":false}`.
- `claude native limits` (subsystem `ClaudeEnvPack`): `role: "plan-queue"`, `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` `"1"`, `CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION` `"60"`, `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` `"6"`, `CLAUDE_CODE_FORK_SUBAGENT` `"0"`.
- Neither line contains a hook command, path or other value; the only non-numeric content is key and event names.
- A second spawn in the same run (a one-off Claude session with no role) logged `role: null`, `topLevelKeys: ["bashOutputMaxChars"]`, `hookEvents: {}`, so the role fields are not hard-wired.

Caveat, stated plainly: the copy on the test Mac reported Claude as not signed in (`listProviderAccounts`: Claude binding `unauthenticated`, `not-logged-in`; Codex and MiMo authenticated). The queue worker started, logged both lines at spawn, and the run ended about two seconds later with no real work done. The lines are written when the spawn is prepared, before the CLI does anything, so they are valid evidence for this check, but this is not a run in which Claude answered a turn. I did not attempt a Claude sign-in (credential entry is outside this task).

Cleanup: both fixtures removed (`planQueueLiveTestFixtureRemove`, list now empty), parent session terminated, copy stopped (`dev-app.js stop --port 9895`, port closed). A first fixture run made before debug logging was switched on (run `e6a8f223…`) produced no debug lines, as expected; it was removed too.

> Closure history: `capability-df6fa124-0b22-4efc-ae38-25f643b40cba_livetest_history_896c406bcb610eacd066973499194a611f83db9b1f7425b3381b83d84f2c2785_completed.md`.
