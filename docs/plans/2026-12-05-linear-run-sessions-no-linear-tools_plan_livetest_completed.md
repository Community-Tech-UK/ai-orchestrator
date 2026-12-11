# Sessions working on a Linear ticket get no Linear tools - live checks

Status: all five checks passed. Checks 1 and 2 and the child part of 3 passed on 7 December 2026, and the rest of 3 and
check 5 on 8 December. Check 4 passed on 10 December: a Linear run queue worker was revived after a real quit and reopen
of a dev copy on the test Mac, at James's request.
Prerequisites: a Harness build containing this change, installed and restarted by James, with the ORC team's Linear
settings in place (connection, folder link, team rules allowing Claude and Codex).
Owner: [2026-12-05-linear-run-sessions-no-linear-tools_plan_completed.md](2026-12-05-linear-run-sessions-no-linear-tools_plan_completed.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced failure there.

Everything provable without a real Linear run is proved in the plan (tests and `scripts/probe-linear-tools.ts`). These
checks need a real Plan Queue run of a Linear ticket in the rebuilt app, which only exists after James installs it.

## 1. A real Claude worker has no Linear tools

- [x] Start a Plan Queue run of one ORC ticket on Claude. In the worker's transcript, ask nothing; read its tool list
  from the app log or by asking the session to list tools whose names contain "linear".
- Expected: no `mcp__claude_ai_Linear__*`, no Harness "linear" connector, no browser tools; codemem, orchestrator and
  other tools present.
- Why deferred: needs the rebuilt app and a real ticket run.
- Evidence (2026-12-07, run 9d6e8299, started with `aio-mcp plan-queue start-tickets ORC-2`, worker c600xtrzl on
  Claude Sonnet): app log "Chat helper servers resolved" lists lsp, imap, codemem, m365-communitytech, m365-dingley,
  m365-fortitude and orchestrator, with no browser-gateway, harness-computer-use or linear. The worker's own note listed
  no tool whose name contains "linear" or "codex_apps"; its "browser" matches were only orchestrator tools
  (collect_browser_download, install/restore_test_browser_extension). It saw the claude.ai Linear connector only as
  "needs authentication", with no tools. Passed. Side note: James's user-level chrome-devtools MCP (its own isolated
  Chrome, not attach mode) still loads from his Claude settings; this plan never covered it.

## 2. A real Codex checker has no Linear tools

- [x] In the same run, with Codex as checker, ask the checker session the same question.
- Expected: no `codex_apps` tools, no Linear server, other servers present.
- Why deferred: as above.
- Evidence (2026-12-07, run 9d6e8299, checker x5f16m6ty on Codex gpt-5.6-terra): app log "Plan Queue role skips MCP
  servers" skipped browser, desktop, imap and codemem; "Chat helper servers resolved" lists lsp, m365-communitytech,
  m365-dingley, m365-fortitude and orchestrator, with no linear. For comparison, a checker started in the same second
  for another session's ordinary run (xpkmaintd) got browser-gateway and linear, so the rule is per run, as intended.
  `features.apps=false` (no `codex_apps`) is added in `adapter-factory.ts` on the same `isInstanceLinearRun` answer that
  made the browser skip above, so it applied too; the process's arguments were not read directly (the agent sandbox
  cannot run `ps`). The run was cancelled before the checker finished, so nothing landed and ORC-2 stayed in Todo.
  Passed.

## 3. A child session of a Linear run session

- [x] From the worker, start a child session (orchestrator spawn). Check its tool list as in 1.
- Expected: the child has no Linear tools and the child's provider cannot be changed from the composer
  ("This session works on Linear tickets, so its provider cannot be changed while it runs…").
- Why deferred: needs a live worker.
- Evidence, child part (2026-12-07, run 2780eca8, worker crh7z210l on Claude Sonnet, ORC-2 step 3 asking for a
  `spawn_child` command block): Harness refused it, "worker cannot spawn child instances" (`role-capability-policy.ts`:
  `worker` and `verifier` both have `canSpawnChildren: false`). `plan_queue_livetest_child_start` was refused in run
  9d6e8299 because a ticket run is not a live-test run. So no Harness child of a Linear run worker or checker can
  exist; the mark-inheritance in `instance-create-builder.ts` stays as a second guard, covered by its unit tests. The
  worker's own tool list matched check 1 again (lsp, imap, codemem, three m365 servers, orchestrator). Passed in the
  stronger form. Run cancelled before anything landed; ORC-2 stayed in Todo.
- Provider part (open on 7 December, run on 8 December, evidence below): the refusal text is now `LINEAR_SESSION_PROVIDER_FIXED` in
  `linear-session-provider-guard.ts` ("This session works on a Linear ticket, so its provider can't be changed while it
  runs. …"), and it applies to the queue's own worker and checker. With a build containing
  `aio-mcp session set-provider` (added 7 December 2026 at James's request), the run's owner runs
  `$AIO_MCP session set-provider <worker id> codex` while a Linear run worker is open: expected, that message, and the
  worker's provider unchanged in the app log. The composer's own picker (James) should show the same message.
- Evidence, provider part (2026-12-08, dev copy on the test Mac, port 9639, fresh data folder, no Linear connection; a
  disposable queue row parked in the copy's own database made `planQueueStartSetAsideAgent` start a Set aside agent,
  which is a Linear run session by its folder marker, `isLinearRunSession`). The picker's own route
  (`electronAPI.changeModel`, the call the composer makes) to codex and to grok on that agent: both refused with
  `CHANGE_MODEL_FAILED` and exactly the `LINEAR_SESSION_PROVIDER_FIXED` text; provider still claude in `listInstances`; a
  same-provider call succeeded. `aio-mcp session set-provider <child> codex`, run as the agent (its own tool socket and
  capability read from its process, never printed) for a child it started: "aio-mcp session failed: This session works
  on a Linear ticket, so its provider can't be changed while it runs. For a Plan Queue run, change the run's provider on
  the Plan Queue page; its next session uses it." Exit 1; child still claude. Control: the same command run as an
  ordinary session for its ordinary child printed "Session cie5h1tut now runs on codex." and the child went to codex.
  The child took the mark from its parent, and its log line "Plan Queue role skips MCP servers" (browser, desktop)
  with servers lsp, imap, codemem, orchestrator; the ordinary pair got browser-gateway too. Not driven live: the
  refusal for a real queue worker or checker (the `plan-queue` branch of `session-cli-operations.ts`), which returns
  the same text through the same guard; it is covered by `session-cli-operations.spec.ts`
  (4 files, 70 tests passed on 8 December, including `linear-session-provider-guard.spec.ts`). Passed.

## 4. Revival keeps the rule

- [x] Quit and reopen Harness (James) while a Linear run worker is open; let it revive; check its tool list.
- Expected: still no Linear tools.
- Why deferred: needs an app restart, which only James does.
- Partial evidence (2026-12-08, dev copy on the test Mac, port 9639, a Set aside agent as the Linear run session): the
  copy was stopped and started on the same data folder. Revival is not automatic there: the stopped agent shows in
  History, and `restoreHistory` brought it back as a new session (`cubvcb489`). It still refused a change to codex with
  the `LINEAR_SESSION_PROVIDER_FIXED` text, stayed on claude, and its log lines were "Plan Queue role skips MCP servers"
  (browser, desktop) and "Chat helper servers resolved" lsp, imap, codemem, orchestrator, so the mark survives a
  restart.
- Tries in James's Harness (10 December 2026, ORC-2 runs 4d76b14e, c0137112, 63f956c0): Linear run workers opened with
  no Linear server (cw2af3a4k, cgy8ug3sl, cd5oosrwe: lsp, imap, codemem, the m365 connectors, orchestrator), but each
  finished before a restart could land. All three were cancelled and discarded; nothing landed; ORC-2 is in Todo.
  James then asked for the check to be done without him, on the test Mac.
- Evidence (2026-12-10, dev copy on the test Mac, port 9655, data `/tmp/aio-lt-linrestart`; a real Plan Queue worker
  and a real quit and reopen of the copy). Setup: a connector named `linear` at `https://mcp.linear.app/mcp` injected into
  claude and codex, so there was a Linear server to withhold. Control session `ctgvgs4a7`: "Chat helper servers resolved"
  lsp, imap, codemem, browser-gateway, linear, orchestrator. A Set aside agent (`cay60fq38`, on a cancelled fixture run)
  started child `cz7edferj`, which took the mark (`linearRunSession: true`) and had lsp, imap, codemem, orchestrator. A
  `long` live-test fixture run started by that child (run 4d190532) recorded `config.linearRunSession: true`. Its worker
  moved to Codex because the copy's Claude had no usage until 11 December; Codex there is James's personal OpenAI
  account. Worker `xpdemhbd9` (codex), working: "Plan Queue role skips MCP servers" browser, desktop; servers lsp, imap,
  codemem, orchestrator. The copy was stopped with the job still `working` and started on the same data folder. Queue
  recovery started worker `x2p1qavvy` (codex) for the same job: skips browser, desktop; servers lsp, imap, codemem,
  orchestrator; no linear. Control after the restart, `c1n7r2nux`: lsp, imap, codemem, browser-gateway, linear,
  orchestrator. Difference from a ticket run: the mark came from `config.linearRunSession` rather than `kind ===
  'tickets'`. Both set it on the same line of `plan-queue-spawn.ts`, and boot recovery (`resumeAfterRestart` then
  `spawnWorker`) is the same for both. The run was cancelled, both fixtures removed and the copy stopped. Passed.

## 5. Plan Queue page

- [x] Open the Plan Queue page, Linear tab, Team rules for ORC.
- Expected (updated 8 December 2026; the first text said only Claude and Codex, which the later OpenCode, Grok and
  Copilot changes overtook): Claude Code, OpenAI Codex, GitHub Copilot, Grok Build and OpenCode can be ticked; one line
  names the other providers with "can't be used for Linear tickets: Harness can't take Linear's tools away from their
  sessions."
- Why deferred: needs the rebuilt app with a working Linear connection.
- Evidence (2026-12-08, dev copy on the test Mac, port 9639, Setup tab of the Plan Queue page; the copy has no Linear
  connection, so the panel's connection state was set to usable and one ORC row added through its signals; the provider
  list is the real answer of `planQueueLinearTeamChoices`). The row's ticks, read from the page: Claude Code (ticked),
  OpenAI Codex (ticked), GitHub Copilot, Grok Build, OpenCode (unticked); no tick for Gemini, Antigravity, Cursor or
  Ollama; the one line read: "Google Gemini, Antigravity, Cursor and Ollama can't be used for Linear tickets: Harness
  can't take Linear's tools away from their sessions." A real Linear connection was not needed for what the check
  asserts. Passed.
