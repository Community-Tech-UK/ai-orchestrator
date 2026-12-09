# Linear tickets on every provider Harness can make safe

Status: completed 9 December 2026 in [2026-12-07-linear-tickets-on-more-providers_plan_completed.md](2026-12-07-linear-tickets-on-more-providers_plan_completed.md): OpenCode, Grok and Copilot (personal accounts only) added; Cursor and Antigravity refused with reasons there; live Plan Queue checks (acceptance 2) deferred to its `_livetest.md`. Asked for by James on 7 December 2026 ("We should be able to use all providers for all
tickets", then "yes" to keeping the no-Linear-tools rule and proving each provider).

Follows [2026-12-05-linear-run-sessions-no-linear-tools_spec_completed.md](2026-12-05-linear-run-sessions-no-linear-tools_spec_completed.md).
That spec's rule stands unchanged: a session working on a Linear ticket gets no Linear tools by any route. Its
acceptance 5 said every other provider is either proven like Claude and Codex or refused. This spec does the proving for
Copilot, Cursor, Grok, OpenCode and Antigravity. Gemini is retired (`gemini-retirement-record.ts`) and stays refused.

## What changes for James

Each provider proven here joins `LINEAR_RUN_PROVIDERS`, so it can be ticked on a team's rules on the Plan Queue page
and used as a worker or checker for Linear tickets. A provider that cannot be proven stays refused with the existing
sentence, and the plan's Status names the route that stopped it.

## Routes per provider (research 7 December 2026, installed versions on this Mac)

Harness's own connectors, browser and desktop control are already removed for every provider (previous spec,
acceptance 1, 2 and 8). What is left is each CLI's own configuration and account.

| Provider | Version | Own routes | Account route |
|---|---|---|---|
| OpenCode | 1.19.6 | global, project and `.opencode` config `mcp` entries; system/managed config; plugins; saved OAuth (`mcp-auth.json` holds one named `linear`) | none found |
| Copilot | 1.0.122 | Harness already pins `--config-dir`/`COPILOT_HOME` to its own home; workspace `.mcp.json` and `.github/mcp.json`; plugins; custom agents; built-in GitHub server | org/enterprise remote agents and policy (unknown) |
| Grok | 1.0.104 | `~/.grok/config.toml`; project `.grok/config.toml`; Claude-compatible (`~/.claude.json`, `.mcp.json`) and Cursor-compatible MCP; plugins, including Claude plugins | xAI "managed gateway" connectors, which can carry Linear |
| Cursor | 2026.10.22 | `~/.cursor/mcp.json`; project `.cursor/mcp.json`; plugins (a Linear plugin is cached on this Mac, not enabled) | Cursor cloud/team MCP and its Linear integration (unknown) |
| Antigravity | 1.5.25 | `~/.gemini/config/mcp_config.json`; workspace `.agents/mcp_config.json`; plugins; possibly `~/.gemini/settings.json` | remote plugins (unknown) |

## Requirements

1. **Per-session only.** Every mechanism acts on the one session. Nothing writes James's own CLI configuration
   (`mcp disable`, `permissions.deny` in a shared file and the like are not used).
2. **Every route closed or refused.** For each route a provider has, Harness either removes Linear for the session
   (flag, environment, or a Harness-written configuration layer) or refuses to start with a plain reason naming the file
   and the server, as `assertNoProjectLinearServers` does for Codex. Detection uses `cliServerReachesLinear`.
3. **Unknown account routes are proven live, per account.** An account-level route Harness cannot read is settled by a
   probe that starts the provider signed in with each account the queue may use and reads the tools the session really
   has. A provider whose account route cannot be read this way stays refused.
4. **A probe per provider.** `scripts/probe-linear-tools.ts` gains each provider: tool or server list without and with
   Harness's mechanism, plus a run in a throwaway folder holding a fake Linear server in each project-level file, to show
   it is removed or refused. Prefer a list that needs no model turn; where only a turn can show the tools
   (Antigravity), one short turn is allowed and the probe says so.
5. **Same coverage as Claude and Codex.** Restarts, revival, children and remote placement keep working as the
   previous spec built them (the mark, `assertLinearRunPlacement`, the provider guard); a provider added here gets the
   same tests those have.
6. **The page follows the list.** The Team rules line that names refused providers is built from
   `LINEAR_RUN_PROVIDERS`, so it updates by itself; its test changes with the list.
7. **Order.** OpenCode, Copilot, Grok, Cursor, Antigravity: most certain first. Each provider lands on its own once its
   probe passes; one that fails does not hold up the others.

## Acceptance

1. For each provider added, the probe passes on this Mac with the installed version and every signed-in account the
   queue may use: zero Linear tools with Harness's mechanism, and the fake project-level Linear server removed or the
   start refused.
2. A live Plan Queue run of a disposable ORC ticket with that provider as worker (and as checker where it can be one)
   shows no Linear tools in the session, as checks 1 and 2 of the previous live test did. The run is cancelled before
   anything lands.
3. Unit tests cover each provider's mechanism and refusals; the guard spec and the refused-provider sentence stay
   correct.
4. A provider not added has a recorded reason in the plan's Status, and stays refused with the existing sentence.

## Open questions settled by experiment, not by James

- OpenCode: does the content layer's `enabled:false` also hold on OpenCode 2, and does `opencode serve` list no Linear
  tools with it?
- Copilot: does `--disable-mcp-server` with `COPILOT_PLUGIN_DIR_ONLY=true` remove a workspace Linear server, and does
  an ACP `session/new` report loaded servers without a prompt, on each Copilot profile the queue may use?
- Grok: do `GROK_MANAGED_MCPS_ENABLED=false` and `GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED=false` remove the managed
  connectors on James's account, and how are plugin servers closed?
- Cursor: does redirecting its config folder (`CURSOR_DATA_DIR` or `HOME`) keep the sign-in and drop servers and
  plugins, and does the ACP session load the same servers `mcp list` shows?
- Antigravity: does a `--settings` permission rule deny a server's tools, and does a session show any account-level
  tools?
