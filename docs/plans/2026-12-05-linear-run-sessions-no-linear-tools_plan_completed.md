# Sessions working on a Linear ticket get no Linear tools (programme step 7.7) - plan

Spec: [2026-12-05-linear-run-sessions-no-linear-tools_spec_completed.md](2026-12-05-linear-run-sessions-no-linear-tools_spec_completed.md)

## Status

Completed 5 December 2026: steps 1 to 7 built and verified. `npm run checks` and the full suite (55,105 tests) pass;
the fourth fresh-eyes check passed after three rounds of fixes, all recorded with the probes and decisions in
[the history file](2026-12-05-linear-run-sessions-no-linear-tools_plan_history_completed.md).
- The mark is `metadata.linearRunSession` (`src/shared/utils/linear-run-session.ts`): ticket runs, runs a marked
  session started (recorded on the run), every Set aside agent (its folder marker), children, live-test children,
  forks, revival, History. A per-instance registry carries it to every spawn.
- Such a session has no Linear tools: Claude deny rules, Codex with app connectors off and Linear servers dropped,
  Harness and workspace connectors filtered by address, no browser or desktop control, Claude or Codex only, this Mac
  only. It cannot hand work on: `run_on_node`, scheduled jobs and messages to unmarked sessions are refused.
- Accepted limits (history file): sessions saved before this build come back unmarked unless they are Set aside
  agents; Claude's parent-folder and managed settings are not read; a repair run such a session starts has no browser.
Deferred real-app checks: [the live checks](2026-12-05-linear-run-sessions-no-linear-tools_plan_livetest.md).

## What is there today

- **Marker.** `plan-queue-spawn.ts:97-103` adds `planQueueRunKind: 'tickets'` to sessions it spawns for a `tickets`
  run; `linear-session-provider-guard.ts:33` reads it. The triage session (`plan-queue-triage.ts:168`) does not get
  it; check the checker (`plan-queue-checker-spawn.ts`), step-up (`plan-queue-item-flow.ts`), set-aside agent
  (`plan-queue-set-aside.ts:209-213`) and livetest-child paths too. Child sessions do not inherit it. Whether
  metadata survives history restore, continuity revival and persistence (`history-restore-coordinator.ts`,
  `continuity-revival.ts`, `instance-persistence.ts`) is not confirmed.
- **Harness connectors.** The grant is rebuilt at every spawn (`src/main/mcp/connector-access.ts`); a call without a
  grant fails "not given to this session"; the token is issued only after the check (`connector-rpc.ts`). Injection
  per provider: `orchestrator-injection-reader.ts`, `spawn-config-builder.ts` `getMcpConfig` (remote spawns get `[]`).
  `isLinearConnectorRecord` (`src/main/plan-queue/linear/linear-connector-address.ts`) matches Linear's address and
  has no callers yet.
- **Workspace connectors** (`spawn-config-builder.ts:292-326`, `workspace-mcp-connector-materialize.ts`) bypass the
  grant.
- **Claude.** Per-spawn `--disallowedTools` (`claude-cli-argv-builder.ts:356-368`) reaches remote workers
  (`remote-cli-spawn-params.ts`, `worker-agent/local-instance-manager.ts`). User and claude.ai servers are not
  filtered. Whether a server-level entry (`mcp__<server>`) denies every tool of that server in the installed CLI is
  not confirmed.
- **Codex.** Harness builds a per-spawn `CODEX_HOME` and merges the user's `config.toml` servers in app-server mode
  (`codex/codex-home-manager.ts`, `codex/codex-mcp-config-merge.ts`); `codex/codex-claude-mcp-policy.ts` already
  writes `disabled_tools` for one named server, a precedent.
- **Others** (Gemini/Antigravity, Copilot, Cursor, Grok, OpenCode): no per-session removal of their own servers.
- **Provider policy for Linear runs:** `plan-queue-linear-providers.ts` (`getLinearProviderPolicy`), used at
  `plan-queue-spawn.ts:96-100` and `plan-queue-run-routing-change.ts:51`.
- **Browser:** role policy `src/main/instance/lifecycle/mcp-role-policy.ts` already leaves the browser out of plan
  checkers and triage; workers get it.

## Steps

### Step 1. One marker for a Linear run session (S)

- Add `src/main/instance/lifecycle/linear-run-session.ts` with `isLinearRunSession(subject)` reading
  `metadata.planQueueRunKind === 'tickets'`, and make `linear-session-provider-guard.ts` use it.
- Every session the Plan Queue starts for a `tickets` run carries the mark: triage, worker, step-up, checker,
  set-aside agent, and any other Plan Queue spawn. Put the mark where all of them pass, if there is one place;
  otherwise at each site, with one test per role.
- A child session started by a Linear run session (any `parentId` whose parent is marked) gets the mark at creation.
- The mark survives restart, resume, respawn, provider swap, history restore, continuity revival and persistence.
  Read each path and add a test for each that copies metadata; fix any that drop it.

### Step 2. Harness connectors and workspace connectors (M)

- For a Linear run session, leave every connector that `isLinearConnectorRecord` accepts out of the grant and out of
  the injected bundle, on every provider. Other sessions are unchanged.
- Leave workspace connectors at Linear's address out of a Linear run session. Match by address with the same helper
  or a shared address check; do not match by name.
- Tests: acceptance 1 and 2 of the spec, for at least Claude and Codex injection paths, and a non-Linear-run session
  that still gets both.

### Step 3. Claude's own and account servers (M)

1. Prove the mechanism first with the installed `claude` CLI on this Mac. Start it in print mode with
   `--output-format stream-json --verbose` and read the first `system` `init` event (its `tools` and `mcp_servers`),
   then stop the process before any turn is sent, so no usage is spent. Compare a run without and with
   `--disallowedTools mcp__<server>` (server-level) for one Linear server the CLI reports. Record the CLI version and
   the result in the history file. If the server-level form does not remove every tool, use the exact tool names from
   the init event instead and say so.
2. For a Linear run session, add a deny entry for every Linear server the session would get from Claude itself:
   claude.ai account connectors (server names the CLI reports, for example "claude.ai Linear", whose tools start
   `mcp__claude_ai_Linear__`), and servers in the user's and the project's Claude configuration whose address is
   Linear's. Address match where an address is available; account connectors have none, so match their reported
   server name containing "Linear" (case-insensitive) and say so in a comment.
3. Make the deny list part of the spawn options, so it reaches remote workers by the existing path and applies again
   on every respawn.
4. Add a repeatable probe script under `scripts/` that runs step 1's check for a built argv and prints only server
   and tool names (never tokens or addresses with secrets). Use it in-loop for acceptance 3 on this Mac.

### Step 4. Codex (M)

- For a Linear run session, drop every server at Linear's address (and any named "linear", case-insensitive, with no
  address) from the `CODEX_HOME` configuration Harness builds, in both app-server and exec modes.
- Check whether the installed Codex has account connectors ("apps") that could provide Linear, and switch them off for
  the session if so; if they cannot be switched off, Codex is refused for Linear runs (Step 5).
- Prove acceptance 4 in-loop without spending usage: list the session's servers with the installed `codex` CLI
  against the built `CODEX_HOME` (for example `codex mcp list`), and record it.
- Remote computers: confirm whether a remote Codex session's configuration is built by the same code on the worker.
  If yes, add the test there; if not, keep Linear run Codex sessions off remote computers with a plain reason.

### Step 5. Providers that can't be proven (S)

- In `plan-queue-linear-providers.ts`, a provider may be used for a Linear run only when Linear's tools are proven
  removable for it: Claude and Codex after Steps 3 and 4, and any other provider for which the same proof is done in
  this plan. Every other provider is refused, at start, at every spawn and at a routing change, with: "<Provider>
  can't be used for Linear tickets: Harness can't take Linear's tools away from its sessions."
- The team's provider list on the Plan Queue page shows that reason beside a refused provider (read
  `docs/screen-and-wording-guide.md` first).
- The provider ids come from the routing code, not a hand-written list (for example `gemini` maps to Antigravity).

### Step 6. Browser (S)

- If the Browser Gateway can refuse an address for one session, refuse `linear.app` and its subdomains for Linear run
  sessions. If it cannot, leave the browser server out of Linear run sessions in `mcp-role-policy.ts` and change the
  spec's acceptance 8 to say so. Do not build a new per-session address filter for this.

### Step 7. Record the decision and the docs (S)

- `docs/decisions/rejected/provider-and-account-policy.md`, entry "Strip James's plugins and servers from
  machine-started Codex": add the Linear run exception (Decision 4, 8 November 2026; built 5 December 2026), and
  that every other session, automations included, keeps Linear because several automations use it on purpose.
- `docs/architecture.md`: one short paragraph where Plan Queue Linear runs are described.
- Programme plan `2026-11-03-plan-queue-autonomy-and-linear_plan.md`: tick 7.7 with a pointer to this plan.

## Live checks to defer

Create `2026-12-05-linear-run-sessions-no-linear-tools_plan_livetest.md` (with the standard header) only for what
cannot run in-loop: a real Linear run session on the rebuilt app (tool list shows no Linear tool, every other tool
present), the same on a remote computer, and a real child session. Everything provable with unit tests or the probe
scripts is proved here.

## Done when

- Spec acceptance 1 to 10 each have a test or an in-loop probe result recorded in the history file, or a live check
  with the reason it cannot run here.
- `npm run generate:ipc` and `npm run generate:architecture` re-run if their inputs changed.
- `npm run checks` and `npm run test:quiet` pass.
