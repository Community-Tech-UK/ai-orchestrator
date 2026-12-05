# Sessions working on a Linear ticket get no Linear tools - history

Owner: [2026-12-05-linear-run-sessions-no-linear-tools_plan_completed.md](2026-12-05-linear-run-sessions-no-linear-tools_plan_completed.md)

## Probes, 5 December 2026 (this Mac)

`npx tsx scripts/probe-linear-tools.ts`, run from a scratch folder with the Harness Claude profile:

- Claude Code 2.1.337, with every tool server connected before start (`MCP_CONNECTION_NONBLOCKING=false`,
  `ENABLE_TOOL_SEARCH=false`): without the rules 372 tools, 84 of them Linear (server "claude.ai Linear"); with
  Harness's deny entries (`mcp__claude_ai_Linear`, `mcp__claude-in-chrome`) 288 tools, 0 Linear. 372 - 84 = 288: every
  other tool stayed. With the CLI's default background connection, account connectors are still "pending" at start
  and their tools are not in the start-up list at all, so the probe has to wait for them.
- Codex 0.174.0 app-server: without the switch 1,145 tools, 91 Linear, all from `codex_apps`; with
  `features.apps=false` 369 tools, 0 Linear and no Linear server. Switching only the Linear app off
  (`apps.<id>.enabled=false`) marks it off in `app/list` but `codex_apps` still lists all 91 Linear tools, so the
  whole app-connector feature is switched off for these sessions (776 app tools in all).
- James's Codex configuration has no Linear MCP server; his Claude profile's `.claude.json`, projects and installed
  plugins have none either. Both are still filtered by name and address in case one is added.

## Decisions taken while building

- The mark is its own key, `linearRunSession`, not `planQueueRunKind`, because children and the Set aside agent carry
  it and they are not queue sessions of that run.
- Browser: the Browser Gateway has no per-session address filter, and the plan says not to build one, so Linear run
  sessions get no browser (`mcp-role-policy.ts`); Claude in Chrome is denied for the same reason.
- No start-up check that stops a session if a Linear server appears anyway: the settings-level rules are proven by the
  probe, which is to be re-run after a CLI update.
- Remote computers: a worker builds its own CLI configuration, so a Linear run session is refused there and stays on
  this Mac (`placeJob` already keeps ticket runs here).
- The Plan Queue page names the refused providers in one sentence rather than one line each.

## First completion check, 5 December 2026: FAIL, and what changed

An independent review found eight gaps. Fixed:

1. A session revived to receive a document review lost the mark (`reviveDocReview` in `continuity-revival.ts`). It
   now carries it, with a test beside the crash-recovery one.
2. `run_on_node` starts a session on another computer with no parent link, so the mark never reached it. It now
   refuses a caller that is a Linear run session before anything starts (`orchestrator-tools-step.ts`), with the same
   sentence `createCliAdapter` uses (`LINEAR_RUN_REMOTE_REFUSAL`).
3. The Set aside agent was marked only when a ticket job was listed when it started; an already-working unmarked agent
   was reused when a ticket was set aside later. Every Set aside agent is now marked, and it runs on the default
   provider only when that is Claude or Codex, otherwise on Claude. Its brief never asks for a browser, so losing the
   browser costs it nothing.
4. A marked session could ask for a live-test child on Copilot, Cursor, Grok, OpenCode or Antigravity, which pass the
   hardened gate but cannot have Linear taken away. That is now refused up front with the provider sentence.
5. and 6. Wrong paths in `docs/architecture.md` and the `claude-linear-denials.ts` header.

Accepted and recorded, not changed:

7. Sessions started before this change carry only `planQueueRunKind`, so a crash revival or History reopen of one
   comes back unmarked. Revival already drops `planQueueRunKind`, the first Linear ticket runs (spare time) began on
   4 December. Before installing the new build, let any Linear ticket run finish or stop it, so none is revived
   unmarked.
8. Claude also reads `.mcp.json` from parent folders and a managed (system-wide) settings file. Neither is read for
   the deny list. On 5 December this Mac had no `.mcp.json` in the repository or any folder above it, and the managed
   folder (`/Library/Application Support/ClaudeCode/`) was empty. A Linear server added there later would show up in a
   re-run of `scripts/probe-linear-tools.ts`.
9. Loops: a session can only resume a loop James already set up (`loop.resume` takes nothing but the loop's id), so no
   text from a ticket reaches a loop's sessions or its ping-pong reviewers (`reviewer-session-spawner.ts`, started
   only by loops). Loops keep Linear, as the spec says.

## Second completion check, 5 December 2026: FAIL, and what changed

The fixes above were confirmed. New findings, all fixed:

1. A Linear run session could create or change a scheduled job, whose sessions keep Linear. `enforceAutomationAuthority`
   (every agent create, update and bring-forward path) now refuses such a caller. Messaging is the same kind of
   hand-off: `cross-session-messaging.ts` lets a Linear run session message only another one (new reason
   `linear-run-session` in both reason lists).
2. A Plan Queue run started by a marked session (the Set aside agent starts repair runs) gave its sessions the mark only
   through the live parent link, and could route them to a provider the adapter then refuses. The run now records
   `linearRunSession` in its config (coordinator-owned; refused from start arguments). Its routing is checked at start
   and on change (`assertLinearRunSessionRouting`), automatic checker choice leaves out every provider but Claude and
   Codex (`excludedProvidersForRun`), and `spawnQueueInstance` marks each session from the run's record and refuses
   any other provider with `PlanQueueProviderNotAllowed`, which every role already turns into "set aside for James".
3. The provider-change refusal no longer tells a session that is not a queue session to use the Plan Queue page.
4. A Set aside agent saved before this change carried only its folder marker. `isLinearRunSession` now treats that
   marker as the mark, so such an agent is one wherever it comes back from; the explicit mark on new agents was
   dropped as redundant.
5. Desktop control (Computer Use) is also left out for Linear run sessions; it can drive any signed-in app.
6. The per-instance registry no longer drops entries past 1,000, which would have given a long-lived session Linear's
   tools at its next respawn. Entries are removed when the session is removed.

Left as they are: resuming an existing loop (above); the Plan Queue page keeping a team's saved non-Claude/Codex
entries in the draft it saves (they are filtered out wherever the list is read).

## Third completion check, 5 December 2026: PASS, with minor notes acted on

1. A fork started over on default settings (`preserveRuntimeSettings: false`, reachable only through IPC) dropped all
   metadata and so the mark. It now keeps the mark (`instance-persistence.ts`).
2. A Codex adapter skipped the home Harness prepares when `CODEX_HOME` was already in its environment. A Linear run
   session now always gets the prepared home (`codex-app-server-adapter.ts`); nothing set one for it before either.
3. Accepted: the sessions of a run a Linear run session starts (a Set aside agent's repair run) get no browser, so a
   repair whose checks need the Browser Gateway sets those jobs aside for James. That follows from the browser rule.
4. The Plan Queue page showed a team saved with only refused providers as ticked nowhere but counted them as chosen.
   The draft now leaves them out when it loads, so the row shows the team as having no provider.

## Fourth completion check, 5 December 2026: PASS

No actionable findings. Its nits: the spec's acceptance order (fixed), and the Build hand-off from a plan, which James
starts from the page, not an agent (left as it is).

## Automatic security review of the commit, 5 December 2026

Three findings, fixed in a follow-up commit (the second in a narrower form than first reported):

1. Codex 0.174.0 also reads `.codex/config.toml` in a trusted project's folders (the binary says so, and
   `config/read` with `includeLayers` showed a project layer). A session flag cannot simply switch a project server
   off: `-c mcp_servers.<name>.enabled=false` alone makes Codex refuse to start ("invalid transport") when the project
   layer is not loaded, and a placeholder of the wrong kind fails too ("url is not supported for stdio"). So a Codex
   Linear run session now refuses to start when its working folder or any folder above it has a project
   configuration naming a Linear server, or one Harness cannot read (`assertNoProjectLinearServers`). Both the folder
   as given and its real path (through any link) are walked. The home folder is skipped unless it is the working
   folder or has a `.git`: its `.codex` is James's own configuration, which reaches the session through its private
   Codex home without Linear servers, and Codex 0.174.0 reads project folders only from the nearest `.git` folder down
   (`project_root_markers = [".git"]` in the binary). A project configuration that switches on a plugin named for
   Linear is refused too (third fresh review): James's own `linear@openai-curated` plugin gives no tools with app
   connectors off, as the probe shows, but a plugin a project switches on is not proved.
2. A Linear run session could take over (adopt, or be handed) an ordinary run. A first fix refused that, but it undid
   James's direct decision of 21 November (commit 70b9fdd2a) that a Set aside agent, always a Linear run session, may
   own a stranded run, and on a closer look ownership opens no route for its text: an owner sends the run only ids
   and picks among fixed answer choices. The run's sessions start under their live owner and take its mark
   (`instance-create-builder.ts`), so under a Set aside agent they have no Linear tools either. The real gap was that
   one on another provider then failed at the adapter with a plain error. `spawnQueueInstance` now applies the
   Claude-or-Codex check when the live owner is a Linear run session too, so such a job stops with the usual
   `PlanQueueProviderNotAllowed` question for James instead. Once the owner has gone, later sessions are ordinary
   again, as the run itself is. The next fresh review found one text route after all: taking over a run also adopts
   its live sessions as the owner's helpers, unmarked, and `message_child` reached them. A parent working on a Linear
   ticket may no longer message a helper that keeps Linear's tools (`reachesLinearTools`, shared with
   cross-session messaging), and is told why.
3. Detection in a CLI's own configuration matched only a Linear name or address. It now counts any mention of Linear,
   or the start of a Linear key or token, anywhere in the entry, environment and headers included, so a local Linear
   server under another name is found. A Codex entry is matched on its decoded values as well as its source, so a TOML
   escape (`lin\u0065ar`) hides nothing (found by the second fresh review). The probe re-run afterwards still passes
   with the same two Claude deny entries.

Checked and left alone: `codex-cli-provider.ts` and `claude-cli-provider.ts` build an adapter without
`createCliAdapter`. Their only callers are the CLI verification panel (`cli-verification-extension.ts`, working folder
`process.cwd()`, no instance id) and the one-message IPC (`runtime-provider-session-handlers.ts`, a fresh random
instance id). Both start only from the app's own screens, never from a session's tools, so no Linear run session
reaches them.

Not fixed, and outside what tool settings can do: an agent can write files, so it could leave instructions in a file
a later session reads. The spec's "Not in scope" covers a determined agent using the computer directly.
