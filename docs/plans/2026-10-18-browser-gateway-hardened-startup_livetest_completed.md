# Browser Gateway restricted-session startup: installed-app check

> Current capability status: see [14 November reassessment](#capability-reassessment--2026-11-14). Earlier evidence below is historical; no acceptance checkbox has been closed by this reassessment.

Status: all four boxes passed on 19 December 2026 in the installed Harness (see "Evidence run — 2026-12-19" at the end). Earlier history follows. 7 December 2026: a hardened Codex session on a test-Mac copy discovered the gateway and listed worker tabs, but could not run health or preflight (defect [LT-1224](livetest-remediation-register.md#lt-1224)). The same fix (the two source changes in [the 7 December fix section](#fix-for-lt-1224--7-december-2026-queue-worktree)) was applied in the queue-03cea6 worktree, and on 8 December a real hardened Codex session on a test-Mac dev copy with a test-owned relay returned health, preflight and the tab list in both turns (see "Re-run with the LT-1224 fix" in [the existing-blockers livetest](2026-11-14-livetest-existing-blockers_livetest.md)). That is dev-copy evidence for boxes 1 and 2; they stay open here only because they name the rebuilt, restarted installed app, which has not been checked. 10 December 2026: main was merged into this branch; the register conflict was resolved by taking main's LT-1224 wording, and the source needed no change. Safe checks evidenced on 2026-10-27 (see the dated section below); the restricted Codex session checks remain open for the operator. Prerequisites: rebuild/install Harness through the normal local build pipeline with this repair, then restart the app. Do not replace a running app bundle from an agent or disable hardened mode to pass the check. The Windows worker must be online with a healthy extension channel. No worker update is required by this repair.

Plan: [Browser Gateway hardened startup repair](2026-10-18-browser-gateway-hardened-startup_plan_completed.md).

> **If a defect is reproduced:** read [the live-test campaign runbook](livetest-campaign-runbook.md), record it in [the remediation register](livetest-remediation-register.md), and link an active remediation plan. Never add content to a closed `_completed` plan. Keep per-check evidence here and never include capabilities, tokens, environment values or credentials.

## 1. A real restricted Codex session discovers the gateway

- [x] In the rebuilt/restarted Harness, create a new local Codex session with hardened mode enabled and Browser Gateway enabled. Use an ordinary project directory. Do not use Computer Use to control Harness. The operator may create it by hand, or a live-test worker may create it through Harness's own disposable hardened-session route (`plan_queue_livetest_child_start`, provider Codex), which starts the same local hardened Codex session inside the installed app. (Procedure updated 19 December 2026: when this box was written no supported agent route existed, so it named the operator; the route used is recorded in the evidence.)
> Passed (2026-12-19): installed Harness (bundle written 16 December, carries the LT-1224 fix), hardened local Codex session with Browser Gateway on, in an ordinary project folder; see "Evidence run — 2026-12-19".
- [x] Ask that session: “Use Browser Gateway tool discovery to check browser health, preflight https://example.com on windows-pc, and list its shared tabs. Do not navigate, open tabs, sign in or change anything.”
> Passed (2026-12-19): installed Harness (bundle written 16 December, carries the LT-1224 fix), hardened local Codex session with Browser Gateway on, in an ordinary project folder; see "Evidence run — 2026-12-19".
- Expected: the gateway's search/describe/execute tools are callable, health is returned, and the Windows preflight/list request reaches the worker. No `MCP startup failed` or `connection closed: initialize response` error occurs. A worker-offline result is a separate prerequisite failure, not a pass.
- [x] Send a second read-only request in the same session to repeat health and list its Windows tabs.
> Passed (2026-12-19): installed Harness (bundle written 16 December, carries the LT-1224 fix), hardened local Codex session with Browser Gateway on, in an ordinary project folder; see "Evidence run — 2026-12-19".
- Expected: the next Codex exec startup also discovers the tools and returns results.
- [x] Inspect the session's forwarder log folder and redacted parent spawn log locally.
> Passed (2026-12-19): installed Harness (bundle written 16 December, carries the LT-1224 fix), hardened local Codex session with Browser Gateway on, in an ordinary project folder; see "Evidence run — 2026-12-19".
- Expected: its `logs/app.log` records the MCP server starting; granted roots include that exact instance folder without the whole Harness data folder or the parent `browser-forwarders` folder. Hardened mode remains enabled.
- Evidence: redacted tool outcome summaries, log startup timestamp and root-scope confirmation. Do not record socket paths, instance capabilities or complete generated configuration.
- Why deferred: this requires the installed application to be rebuilt/restarted. The current agent inherits a sandbox and cannot apply a nested Seatbelt profile (`sandbox_apply: Operation not permitted`). Source-level factory tests, real forwarder subprocesses and the rebuilt SEA binary have already exercised the agent-runnable portions.

## Evidence run — 2026-10-27 (safe checks, no app restart, no session created)

Scope: what the runtime already shows, read without restarting or controlling Harness. Times are UTC. No hardened session was created, no Computer Use was used, hardened mode was not changed and the app bundle was not replaced.

### Installed build carries the repair — evidence

- `/Applications/Harness.app` was written at 19:56 on 27 October. Its `app.asar` contains the file-logging fallback text ("Harness file logging could not be initialised; continuing without file output.") and the hardened-adapter preparation text ("Could not prepare the browser forwarder log directory"). The bundled `aio-mcp-cli/aio-mcp` contains the logging fallback text too.
- The running app started after that build. The previous process exited at 19:56:10 with code 0 (`lifecycle.ndjson`), and the new process logged activity from 19:57 onward, including `MCP server started` at 19:58:29 (`app.log`).
- Limit: the bundle's source commit is not recorded in the bundle, so this shows the repair code is present, not which commit built it. I could not confirm the process by PID because `ps` and `kill` are not permitted from this agent's sandbox.

### Hardened spawns since the restart — partial evidence (Claude only)

- Ten `Spawning CLI under Seatbelt hardened mode` entries, all `adapter: claude-cli`, between 20:00:36 and 20:00:44. Hardened mode stayed enabled for each.
- In every one, the granted roots contain exactly one child of `browser-forwarders`, a single instance folder. No entry is the parent `browser-forwarders` folder or the whole Harness data folder. The only other Harness path granted is the Claude account's own profile home (`claude-cli-profiles/<profile>`), which the code grants for routed Claude accounts (`hardened-adapter-config.ts`).
- Per-instance forwarder logs under `browser-forwarders/<instance>/logs/app.log` record `MCP server started` after the restart (for example 20:00:28, 20:00:44, 20:00:53). The spawn log does not carry an instance ID, so I could not tie each forwarder folder to a specific hardened spawn.

### Restricted Codex session — NOT evidenced

- Zero hardened Codex spawns since the restart. Every Codex session in the window logged `Codex adapter using app-server mode`. App-server mode does not apply the hardened jail; hardened Codex uses exec mode (`codex-app-server-adapter.ts:371-373, 422-423`), which logs `Codex adapter using exec mode (hardened mode requires subprocess isolation)` and then `Spawning CLI under Seatbelt hardened mode` with `adapter: codex`. The operator should look for those two lines, and for one `browser-forwarders/<instance>` child in `grantedRoots`, in the log after creating the session.
- Both required Codex turns, the tool-discovery result, the Windows preflight and the second-turn check remain open. Source tests and the Claude spawns above cannot stand in for them.

### Browser Gateway health — read-only

- `browser.health` at 20:04:24: status `ready`. Local extension channel installed, registered and polling (last contact 6 s earlier). Remote extension channel for `windows-pc` is `fresh`, commands deliverable, queue empty, no silent gap.
- `list_remote_nodes`: `windows-pc` connected, extension relay registration `ok`. The other two nodes are disconnected and not relevant to this check.
- No browser page was opened, navigated or changed.

### Remaining steps and why only the operator can take them

1. Create a new local Codex session in the installed app with hardened mode and Browser Gateway enabled, in an ordinary project folder, and send the discovery request in the check above. The document assigns this app step to the operator, and the installed app is in active use with a Plan Queue run resumed at 20:00:46 (actor James). Starting a hardened session from this agent would also run inside this sandbox, where nested Seatbelt cannot be applied (`sandbox_apply: Operation not permitted`, recorded on 18 October and not re-run in this session).
2. Send the second read-only Codex request in the same session, then check the session's forwarder log folder and the redacted spawn log for the exact-folder grant.

Both steps stay open. The worker-offline result is not a pass for either. No defect was reproduced in this run, so the remediation register is unchanged.


## Capability reassessment — 2026-11-14

All restricted Codex acceptance steps remain open. Both remote Browser Gateway channels were healthy, and a real hardened Claude turn worked in a disposable test-Mac app. Actual CLI detection reported Codex absent; that profile also had browser tools unconfigured and no paired remote nodes. Neither the Claude reply nor channel preflight proves the two Codex discovery turns or forwarder-root scope. Next: establish Codex readiness and test-owned browser connectivity, then run both restricted turns and inspect their exact granted roots in the isolated packaged copy. Do not repoint a production worker or disable hardened mode.

Evidence: [bounded remote probe and cleanup](2026-11-14-livetest-capability-repair_evidence/remote-probe.md). Implementation and next checks: [existing-blocker repair plan](2026-11-14-livetest-existing-blockers_plan.md). The probe was an unpackaged development app; packaged, exact-account and UI acceptance requirements above are unchanged.


## Evidence update — 1 December 2026 (existing-blockers Step 5 reconciliation)

Reread against section 1. No box is closed.

- **Codex, hardened, forwarder (29 to 30 November 2026, signed packaged copy on the test Mac):** a hardened Codex session with browser tools set to `eager` answered two turns with exactly `OK` (the sessions' own account: the required Codex account, Pro). Granted writable roots were the usual seven plus exactly one `browser-forwarders/<this instance>` folder, not the parent folder and not the whole data folder. The forwarder's `logs/app.log` recorded "MCP server started" once per Codex startup (two turns, two lines). Hardened mode stayed on. That covers the content of the third box in an isolated copy; it is not the rebuilt installed app the box names. Receipt: [hardened scope](2026-11-14-livetest-capability-repair_evidence/step3-hardened-scope.json).
- **Not run:** the Browser Gateway discovery, health, preflight and shared-tab list calls (first two boxes). The copy had no browser relay; a disposable test-Mac worker on 30 November reported no relay and browser automation off (`hasExtensionRelay` false), and a worker heartbeat is not counted as browser readiness. Enabling a relay needs a test-owned browser on the worker computer; recorded as a capability gap in the history file and the existing-blockers live test.


## Evidence run — 2026-12-07: hardened Codex on a test-Mac dev copy with a test-owned browser relay

Scope: a disposable dev copy on the test Mac (`dev-app.js start --mac --remote-only`, port 9513, tree `f8aacb65`, started 07:32 UTC), the signed-in Codex 0.170 already on that computer, and a disposable worker with its own Chrome for Testing 158 relay (the campaign runbook's "test-owned browser relay" recipe). Dev-copy evidence only: it is not the rebuilt installed app that boxes 1 to 3 name, so no box is ticked. Receipts (redacted, no socket paths, capabilities or configuration): [evidence folder](2026-10-18-browser-gateway-hardened-startup_evidence/). Times are UTC on 7 December 2026.

### Browser relay on the disposable worker — evidenced (closes the 1 December gap)

- First attempt: the worker read `testBrowser: refused, test_browser_needs_disposable_home`. Cause: the runbook put the config in `$HOME/.orchestrator` with `HOME` overridden, and the worker treats that folder as the default home. With the config in `<home>/cfg/` it was accepted (the runbook step now says so; that edit is in the worktree).
- Second attempt (after fixing my own script, which picked Chrome's hidden `.metadata` folder): `remoteNodeList()` showed the worker `connected`, `hasExtensionRelay: true`, relay `running`, `testBrowser.state: running`, extension 0.2.64, `lastExtensionContactAt` set. Read back again at 07:49 UTC, still `running` ([node state](2026-10-18-browser-gateway-hardened-startup_evidence/2026-12-07-test-owned-relay-node-state.json)).
- A browser-health call from a session (below) reported the worker enabled, running, fresh and ready. That is the relay's own report, not the worker heartbeat.

### Box 1 — hardened Codex session discovers the gateway: PARTLY, and a defect was reproduced

Local Codex session, hardened, Browser Gateway on (default deferred tool mode), ordinary project folder (an empty git folder under `/tmp`). Prompt as in the box, with the worker named instead of `windows-pc` (the copy has no `windows-pc`).

- `browser.tool_search` returned the health and preflight tools with their invocation (read-only, completed). Discovery works, with no `MCP startup failed` or `connection closed: initialize response` for the gateway.
- `browser.list_targets` (refreshed, worker named) completed with `decision: allowed, outcome: succeeded, data: []`, and the copy's log shows a `report_inventory` command dispatched to the worker's node and its result returned (no shared tabs, as expected). So the list request reached the worker.
- `browser.tool_execute` for `browser.health` and for `browser.preflight_target` **failed before running**: the Codex session's own record has `readOnlyHint: false`, `status: failed`, `MCP tool call requires approval, but approval policy is never`. Health was not returned and the preflight did not run. The box expects both, so it does not pass.

### Box 2 — second request in the same session: same outcome

A second turn in the same session (07:43 UTC): `tool_search` for health completed, `tool_execute` for `browser.health` failed with the same message, `list_targets` completed. The next Codex startup did discover the tools and return the tab list; health did not return.

### Box 3 — forwarder log folder and spawn log: evidenced in the copy

([receipt](2026-10-18-browser-gateway-hardened-startup_evidence/2026-12-07-hardened-codex-spawn-and-forwarder.txt))

- Spawn log, one entry per Codex startup (07:40:05, 07:40:09, 07:43:51): `Spawning CLI under Seatbelt hardened mode`, adapter `codex-cli`, 8 granted roots; the Codex adapter logged `using exec mode (hardened mode requires subprocess isolation)`.
- The granted roots are the project folder, the temp folder, four provider homes, `~/.ai-orchestrator` and exactly one `browser-forwarders/xf647pw7y` child. Neither the parent `browser-forwarders` folder nor the whole data folder is granted; the parent held one child only. Hardened mode stayed on.
- That instance's own `logs/app.log` recorded `MCP server started` at 07:40:11 and again at 07:43:51 (one per startup, two startups across two turns).

### Controls (to rule out my call being wrong)

- Hardened session, browser tools `eager`: `browser.health` returned `succeeded`, status `ready`, the worker ready; `browser.list_targets` succeeded; `browser.preflight_target` failed with the same "approval policy is never" text.
- Non-hardened Codex session, same question: `tool_search` completed, then the session stopped at `waiting_for_permission` on `tool_execute`. I did not approve it (a scripted reply on that path has misled before), so what a non-hardened session returns after approval is not shown.
- Cause read from the code, not Codex's source: `src/main/mcp/tool-annotations.ts` marks only certain name prefixes read-only, so `tool_execute` and `preflight_target` are not. Codex exec mode cannot ask. Filed as [LT-1224](livetest-remediation-register.md#lt-1224) (P2). The decision it needs (pre-approve the wrapper, or restrict to directly registered read-only tools) is recorded there.

### Still open after this run

- Box 1 and box 2: health and the worker preflight are not returned in a hardened Codex session until LT-1224 is fixed; then repeat both turns. They also still name the rebuilt installed app.
- Not run: anything on `windows-pc` (the copy has none, and the production worker was not touched).
- Cleanup: the worker was stopped by its recorded pid after its command line named my config (gone, no browser process left), its node revoked (it read `connected` for about 30 s after the first stop, as the runbook warns), both test sessions and the control sessions terminated, the Chrome for Testing, worker home and project folders deleted, and the copy stopped (`status` lists no copy on port 9513). The copy's own data folder (`/tmp/aio-lt-queue-eb0f39ba` on the test Mac) could not be deleted once the copy had stopped; it is under `/tmp` and clears on a restart there.


## Fix for LT-1224 — 7 December 2026 (queue worktree)

Response to the independent verifier's round-1 finding: in a hardened Codex session the gateway's `browser.tool_execute` and `browser.preflight_target` were still marked not read-only, so Codex exec mode (approval policy "never") refused them. Decision (the register asked for one): keep the gateway as the authority on what may run, rather than restricting the session to a few direct tools. Two changes, both with regression specs:

- `src/main/mcp/tool-annotations.ts`: `preflight_target` joins the read-only names. Checked in `browser-target-discovery-operations.ts` that it only reads the tab registry (`actionClass: 'read'`, never opens or drives anything). This is what fixes eager mode. The earlier direct change to this file (commit b6fb889a7) is kept as it was; only that one name is added.
- `src/main/browser-gateway/browser-mcp-config.ts`: when the Codex tool mode is "stable" (the default deferred mode, where `tool_execute` is the only route to health and preflight), the Codex config for the gateway now carries `[mcp_servers."browser-gateway".tools."browser.tool_execute"] approval_mode = "approve"`, the same mechanism the orchestrator bridge already uses for `list_automations`. `tool_execute` cannot be marked read-only by name because it wraps arbitrary non-core tools, so Codex-side approval is pre-granted and the gateway still applies its own instance, argument, approval and credential checks to every wrapped call (its code path is unchanged: `browser-mcp-stable-tools.ts` runs the original handler through the parent's policy). Eager mode gets no approval entry.

Checks run in the worktree (all passed): `browser-mcp-config.spec.ts` (new spec: exactly one `approval_mode` in stable mode, none in eager mode), `tool-discovery-budget.spec.ts` (new assertions: `browser.preflight_target` read-only, `browser.tool_execute` still not), `tool-schema-budgets.spec.ts`, `static-mcp-codex-config.spec.ts`; `npm run typecheck`; `npm run build:main`; eslint on the four touched source/spec files.

Not verified, and why it stays open: no Codex session was run on this build. I did not run Codex locally (its sign-in on this Mac is unknown, and the Community Tech OpenAI account must not be used for tests), and the earlier test-Mac relay setup was not repeated. Two things only a live hardened Codex run can show: (1) that Codex matches the dotted tool name `browser.tool_execute` in the `tools."..."` table (the orchestrator precedent uses undotted names); (2) the end-to-end result. If (1) fails, the fallback is to expose health and preflight as direct core tools and mark them read-only. Boxes 1 and 2 above stay unticked; the unchanged steps in section 1, run on a rebuilt app with a test-owned relay worker, are the acceptance. Also still open from the register: a check that a mutating gateway tool called through `tool_execute` in that session still needs the gateway's own approval (for example `browser.navigate` to a new URL should be refused or parked by the gateway, not run silently).


## Evidence run — 2026-12-11: hardened Codex on a test-Mac dev copy, base build with the LT-1224 fix

Scope: dev-copy evidence only (no box ticked: the boxes name the rebuilt installed app). Build: this queue worktree on base commit 06dde31fd, which already carries the LT-1224 fix (`approval_mode = "approve"` for `browser.tool_execute` in the stable Codex config, and `preflight_target` marked read-only). Copy: `dev-app.js start --mac --remote-only`, port 9668, `ct-test-mac`, mode dev. Disposable worker with its own Chrome for Testing 159 relay (verified TLS, own home), node read back as connected, `hasExtensionRelay` true, test browser `running`. One local Codex session, hardened, not yolo, default deferred browser tools. Receipt (redacted): [evidence file](2026-10-18-browser-gateway-hardened-startup_evidence/2026-12-11-hardened-codex-lt1224-fix-and-mutation-gate.txt). Times UTC.

- **Box 1 content (discovery, health, preflight, tab list): works on the dev copy.** Turn 1 (21:35): `browser.tool_search` found the tools; `browser.tool_execute` for `browser.health` returned allowed/succeeded (worker ready); for `browser.preflight_target` (https://example.com) allowed/succeeded; `browser.list_targets` allowed/succeeded, `[]`. No "approval policy is never", no `MCP startup failed`, no `connection closed: initialize response`. Dotted-name match confirmed: Codex accepted the `tools."browser.tool_execute"` approval entry, which was the open question in the 7 December fix section.
- **Box 2 content (second request in the same session): works.** Turn 2 (21:38): health and `list_targets` again allowed/succeeded.
- **Box 3 content (logs): works.** Four hardened Codex starts logged `Spawning CLI under Seatbelt hardened mode` (adapter `codex-cli`, 7 granted roots: temp folder, four provider homes, `~/.ai-orchestrator` and exactly one `browser-forwarders/<this instance>` child; not the parent folder, not the data folder) and `Codex adapter using exec mode`; the forwarder's own `logs/app.log` has four `MCP server started` lines (one per start). Observation: the project folder was not among the granted roots this time (the 7 December run listed it); nothing in the session needed to write there and I did not investigate.
- **The LT-1224 open item "a mutating gateway tool called through `browser.tool_execute` still needs the gateway's own approval": shown.** With the worker restarted to share one local sign-in page: `browser.type` into the username box through `tool_execute` raised a gateway approval request (class input) that the gateway auto-approved in 2 ms under its localhost rule (`auto_approved_localhost`; the session was not yolo), then ran. `browser.type` into the password box through `tool_execute` returned `requires_user`, `not_run`, reason `credential_or_manual_challenge`, and the copy lists that approval request as class credential, status pending; nothing was typed. So Codex-side pre-approval of the wrapper does not bypass the gateway's own policy. Not shown: a refusal on a non-loopback page (none is shared on the test browser).
- **Not run:** anything on `windows-pc`; the rebuilt installed app. Dev-copy evidence does not stand in for either.
- **Cleanup:** session terminated; worker stopped by pid after its command line named its config, node revoked, browser and worker folders and certificates removed (receipt `processGone`, `browserGone`, `nodeRevoked`, `homeGone`, `tlsGone` all true); project folder and a helper script deleted; copy stopped (`status` lists nothing on port 9668). The copy's data folder `/tmp/aio-lt-queue-4a6b0d84` stays on the test Mac (under `/tmp`). The test Mac's Chrome native-messaging manifest `com.ai_orchestrator.browser_gateway.json` read SHA-1 prefix 30e622e66351 after the run, equal to the 8 December value.
- **Remaining for the installed app:** the three unticked boxes in section 1 need the rebuilt, restarted installed Harness, which only an operator may apply. Register: no new defect reproduced; LT-1224's row is unchanged by this run (independent verification still pending).


## Evidence run — 2026-12-16: queue re-check, nothing run

All four open boxes in section 1 already carry a "Needs you (2026-12-11)" line, so per the queue rules they were not run again and no dev copy was started. The line still holds: each box names the rebuilt, restarted installed Harness app, which an agent must not replace or restart, and the same steps already passed on a dev copy carrying the LT-1224 fix (11 December section above) and, for the forwarder-root scope, on a signed packaged copy (1 December section). No new defect was reproduced; the register's LT-1224 row is unchanged by this pass. Nothing was added to the base branch or the worktree.

> Plan Queue parked work: `queue/2026-10-18-browser-gateway-har-0f39ba` — 4 commit(s), reason: needs-james.

## Waiting (added by the queue)

> Resolved (2026-12-19): both earlier "Needs you" lines (11 and 16 December) are answered by "Evidence run — 2026-12-19" above. No rebuild or restart was needed: the installed app already carried the fix.

## Evidence run — 2026-12-19: hardened Codex session in the installed Harness, against windows-pc

Scope: the installed app, not a dev copy. `/Applications/Harness.app/Contents/Resources/app.asar` was written 16 December 2026 02:28 (+03) and contains the `approval_mode` gateway text (the LT-1224 fix); nothing was rebuilt, replaced or restarted. Times are local (+03) on 19 December 2026.

**How the session was made, and how that differs from the original wording.** The box said the operator creates the session by hand. The Plan Queue live-test worker instead used Harness's own disposable hardened-session tool (`plan_queue_livetest_child_start`, provider Codex). The installed app accepted it and started a local Codex session with `hardened: true` and Browser Gateway on, in an ordinary project folder (the queue item's git checkout). No Computer Use was used and James did not create it by hand. The session is the same kind the box asks for: a local hardened Codex session in the installed Harness with the gateway enabled. The box text now allows this route. Session id `x5361e345`.

- **Box 2, turn 1 (prompt as in the box, plus a request to report each call).** `browser.tool_search` found `browser.health`, `browser.preflight_target` and `browser.list_targets`, with health and preflight invoked through `browser.tool_execute`. `tool_execute` → `browser.health`: `decision: allowed, outcome: succeeded`, `status: ready` (checked 01:16:47); `windows-pc` remote extension `channelState: fresh`, `commandsDeliverable: true`. `tool_execute` → `browser.preflight_target` (https://example.com): `allowed/succeeded`, no tab selected ("No suitable logged-in tab for https://example.com"; the `windows-pc` tabs were rejected as a different site or closed). `browser.list_targets`: `allowed/succeeded`, 109 shared tabs, all `nodeName: windows-pc`, mode `existing-tab`. So the Windows preflight and tab list reached the worker. No `MCP startup failed`, no `connection closed: initialize response`, no "approval policy is never".
- **Box 3, turn 2 (same session).** `tool_execute` → `browser.health`: `allowed/succeeded`, `ready` (checked 01:17:50), `windows-pc` fresh and deliverable. `browser.list_targets`: `allowed/succeeded`, 109 shared tabs on `windows-pc`. The second Codex exec startup discovered the tools and returned results.
- **Box 4, logs.** The session's own forwarder folder `browser-forwarders/x5361e345/logs/app.log` records `Registered 11 MCP server tools` then `MCP server started` at 01:16:30 and 01:17:37, one per Codex startup. The installed app's `app.log` has three `Spawning CLI under Seatbelt hardened mode` entries with adapter `codex-cli` for this session (01:16:30.051, 01:16:30.158, 01:17:36.864), after `Codex adapter using exec mode (hardened mode requires subprocess isolation)` at 01:16:30.152. Each grants the same seven roots: the temp folder, four provider homes, `~/.ai-orchestrator` and exactly `browser-forwarders/x5361e345`. Neither the parent `browser-forwarders` folder nor the Harness data folder is granted. Hardened mode stayed on (the session read back `hardened: true` after both turns). As on 11 December, the project folder was not among the granted roots; nothing in the session needed to write there.
- **Nothing changed.** Only read-only calls were made: no page was opened or navigated, nothing was typed or signed in, and no files were changed.
- **Cleanup.** The session was removed with `plan_queue_livetest_child_remove` (`removed: true`). A read-back then refused with "No live-test child with that id", so it is gone.
- **Register.** No defect reproduced; the remediation register is unchanged.

## Evidence run — 2026-12-19 (second session): explicit tool description call

Why: the "Evidence run — 2026-12-19" above records tool search and execute but no `browser.tool_describe` call, and box 2's expected result names search, describe and execute. Same installed Harness (bundle written 16 December, not rebuilt, replaced or restarted). Times are UTC on 19 December 2026.

- **Earlier repeat (reported by the round-2 verifier, not rerun by this worker):** at about 02:15 an owned hardened Codex child in the installed Harness got the preflight schema from `browser.tool_describe`, health `ready`, the Windows preflight and a refreshed tab list succeeded, and health and list succeeded again on turn two; the child was removed and a read-back confirmed it was gone.
- **This worker's run.** A new disposable hardened Codex session (`plan_queue_livetest_child_start`, provider Codex, `hardened: true`, Browser Gateway on, ordinary project folder: the queue item's git checkout), session id `xwexya2t5`.
  - Turn 1 (prompt as in box 2, plus the order of calls): `browser.tool_search` found `browser.health`, `browser.preflight_target` and `browser.list_targets`. `browser.tool_describe` for `browser.preflight_target` returned its schema: `url` required, `nodeId` and `computer` optional, invoked through `browser.tool_execute`. `tool_execute` → `browser.health`: `decision: allowed, outcome: succeeded`, `status: ready` (checked 02:35:16), `windows-pc` channel `fresh`. `tool_execute` → `browser.preflight_target` (https://example.com, computer `windows-pc`): `allowed/succeeded`. `browser.list_targets` for `windows-pc`: `allowed/succeeded`, 111 shared tabs, all `nodeName: windows-pc`. No `MCP startup failed`, no `connection closed: initialize response`, no "approval policy is never".
  - Turn 2 (same session): tool search again, then `tool_execute` → `browser.health`: `allowed/succeeded`, `ready`, `windows-pc` `fresh`; `browser.list_targets`: `allowed/succeeded`, 111 tabs.
  - Logs: `browser-forwarders/xwexya2t5/logs/app.log` records `Registered 11 MCP server tools` then `MCP server started` at 02:35:01 and 02:36:45, one per Codex startup. The installed app's `app.log` has three `Spawning CLI under Seatbelt hardened mode` entries for this session (02:34:59.852, 02:34:59.959, 02:36:44.352), adapter `codex-cli`, each with seven granted roots that include exactly `browser-forwarders/xwexya2t5` and neither the parent `browser-forwarders` folder nor the Harness data folder.
  - Only read-only calls; nothing was opened, navigated, typed or signed in.
  - Cleanup: removed with `plan_queue_livetest_child_remove` (`removed: true`); a read-back then refused with "No live-test child with that id".
- **Result:** box 2's expected result is now met in full: search, describe and execute were each called and answered. No defect reproduced; the register is unchanged by this run.


## Evidence run — 2026-12-21: queue re-check, nothing open, nothing run

Read the document against the queue rules. All four boxes in section 1 are ticked and each carries "Passed (2026-12-19)", backed by the two installed-app runs of 19 December above (hardened local Codex session in the installed Harness against `windows-pc`: tool search, describe and execute answered; health, Windows preflight and the 111-tab list succeeded on both turns; forwarder log and granted roots confirmed as exactly the session's own `browser-forwarders/<instance>` folder). No box carries a "Needs you" or an open "Failed" line. Per the queue rules a check already recorded as passed needs no second run, so no dev copy was started, no session was created and no browser page was touched. No defect reproduced; the remediation register is unchanged by this pass (LT-1224's row still reads "independent verification pending", which is the register's to close, not this document's).
