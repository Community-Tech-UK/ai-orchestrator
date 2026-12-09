# Linear tickets on more providers: plan

Spec: [2026-12-07-linear-tickets-on-more-providers_spec_completed.md](2026-12-07-linear-tickets-on-more-providers_spec_completed.md)

## Status

Completed 9 December 2026; live checks deferred to
[2026-12-07-linear-tickets-on-more-providers_plan_livetest.md](2026-12-07-linear-tickets-on-more-providers_plan_livetest.md).
- Added to `LINEAR_RUN_PROVIDERS`, each with full suite, checks, probe and fresh-eyes gate passed: OpenCode (8952026db),
  Grok (b1ea9096d), Copilot on personal accounts only (bae7f2353, James 8 December 2026).
- Copilot is on James's "never auto-pick" list and a ticket run cannot relax it, so Copilot ticket runs stay refused
  until he takes it off that list (his setting).
- Cursor: refused. Plugins are switched on from the Cursor account, not a local file, and its ACP session reports no
  tool list, so Harness can't check a session has no Linear tools.
- Antigravity: refused (James, 9 December 2026). `--settings` deny `mcp(*)` closes its servers, but no setting removes
  its browser tools (`--settings` rejects unknown keys; none of `browser`, `browserUse`, `enableBrowser`,
  `disabledTools`, `excludeTools`, `browserControls` exists) and `execute_url(*)` was not tested: it is not signed in
  on the test Mac and a local test could open a browser here. `list_plugin_accounts` unexamined.

Decisions:
- OpenCode Linear runs use OpenCode 1 only. OpenCode 2's config read (`GET /api/config`) folds documents without
  `mcp` and none is installed to prove it, so a Linear run asks for major 1 and refuses a fork or extra folders.
- Plugins are checked by name, like Claude's (`claude-linear-denials.ts`): a plugin whose name or path mentions Linear
  refuses the start. Custom tool files and skills are not checked, as for Claude; the previous spec put a determined
  agent's own scripts out of scope.

## Steps

1. **OpenCode.** For a Linear run: ask for OpenCode 1; project each Linear-reaching `mcp` entry (`cliServerReachesLinear`)
   and Linear-named plugins from the effective config; write `mcp.<name>.enabled=false` into the session's
   `OPENCODE_CONFIG_CONTENT`; after the verify read, refuse if any Linear server is still enabled (a system or managed
   layer outranks the content layer) or a Linear plugin loads. Probe: `opencode serve` in a throwaway folder holding a
   fake Linear server in `opencode.json` and `.opencode/opencode.json`, read `GET /mcp` without and with the mechanism.
   Add `opencode` to `LINEAR_RUN_PROVIDERS`, tests, live ORC run, gate, commit.
2. **Copilot.** Personal accounts only: `assertCopilotLinearAccount` refuses a profile not marked `personal` (the
   EBRD seats are `enterprise`). Before each spawn, `closeCopilotLinearServers` runs `copilot --config-dir <profile home>
   mcp list --json` in the session's folder, adds `--disable-mcp-server <name>` for each Linear-reaching entry, lists
   again with those switches and refuses if any is still on or the list is unreadable. Accepted limits (gate,
   8 December 2026): the migrated "Existing Copilot account" is created as `personal` whatever its login (James's is
   shutupandshave on github.com); the list call does not carry a handed-in key, so a server only an organisation
   sign-in adds is untested; a server added between the second list and the spawn is not seen. Harness's own servers
   (`--additional-mcp-config`) are filtered upstream (`orchestrator-injection-reader.ts`), as for the others.
3. **Grok.** No per-session switch removes a server from Grok's own or a project's configuration, so: turn the
   managed connectors off by environment (`GROK_MANAGED_MCPS_ENABLED=false`,
   `GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED=false`); before start, run `grok inspect --json` and refuse a plugin whose
   `.mcp.json` or manifest (following file references) brings a Linear server or a shape Harness can't read; then
   watch `_x.ai/mcp/servers_updated` and `_x.ai/mcp/server_status` and refuse every prompt if Grok listed no
   servers or any listed server reaches Linear (`cliServerReachesLinear`), naming it. Claude and Cursor compatibility
   sources stay on: they show up in the same list and are checked the same way.
4. **Cursor.** Refused; see Status.
5. **Antigravity.** Refused; see Status.

## Evidence

- OpenCode 1.19.6, 7 December 2026, throwaway folder with a fake stdio server named `linear` in `opencode.json`:
  `opencode serve` `GET /mcp` gave `connected` without the overlay and `disabled` with
  `OPENCODE_CONFIG_CONTENT={"mcp":{"linear":{"enabled":false}}}`. `opencode debug config` showed the merged entry with
  `enabled:false` and listed a project plugin file. MCP tools are not in `/experimental/tool` or `debug agent`, so the
  server status is the proof that no tools load. A plugin file in the project's `.opencode/plugin` folder is listed in
  `debug config`'s `plugin` array (as a `file://` address), so the Linear-plugin check sees local plugin files too.
- Copilot 1.0.122, 7 December 2026: `copilot --config-dir <home> --disable-mcp-server linear mcp list --json` showed a
  workspace `.mcp.json` server `linear` as `enabled: false` (`enabled` without the flag). Workspace servers load only in
  a trusted folder. Built-in servers: `github-mcp-server` (on), `computer-use` (off). Harness's three Copilot homes have
  no servers or plugins. Held: the `LAWRENCJ` and `LAWRENCJ_PE1` profiles are EBRD work seats licensed for EBRD only, and
  Copilot is in `providersExcludedFromAutomation`; only the legacy profile (`shutupandshave`) could serve Community Tech
  tickets. James chose personal only (8 December 2026). 8 December 2026: an ACP session with a throwaway home started
  stand-in servers from the account's `mcp-config.json`, a trusted folder's `.mcp.json` and a `--plugin-dir` plugin
  exactly when `mcp list` showed them on (the folder's only when trusted), and none once each was named with
  `--disable-mcp-server`; the ACP session sends no server list. `scripts/probe-linear-tools.ts copilot` passes.
- Grok 1.0.104, 7 December 2026: `grok agent stdio` sends `_x.ai/mcp/servers_updated` (name, source, transport,
  command, args, env per server), `_x.ai/mcp/server_status` and `_x.ai/mcp_initialized` (`mcpToolCount`) after
  `session/new`, no turn needed. James's servers there come from `~/.claude.json` (compat); `GROK_CLAUDE_MCPS_ENABLED=false`
  with the Cursor switch took the list from 9 servers / 251 tools to none. `GROK_CONFIG={"disabled_mcp_servers":[…]}`
  and `GROK_CONFIG={"permission":{"deny":[…]}}` left a server loaded; `grok agent` has no `--deny`. A project's
  `.mcp.json` and `.grok/config.toml` servers load only in a trusted folder (`~/.grok/trusted_folders.toml` trusts
  this repository). No managed or hosted connector appeared on James's account.
- Antigravity 1.5.25, 7 December 2026, two short turns in a throwaway folder: a workspace `.agents/mcp_config.json`
  stand-in server `linear` loads (the model listed `linear, save_issue`) although `agy mcp list` does not show it.
  Servers are reached through one generic tool, `call_mcp_tool`; the `init` event lists 60 built-in tools, including
  browser tools (`open_browser_url`, `browser_*`, `browser_subagent`), `list_plugin_accounts` and `search_marketplace`.
  `--settings '{"permissions":{"deny":["mcp(*)"]}}'` with `--dangerously-skip-permissions` refused the stand-in call:
  "Permission denied for mcp(linear/save_issue). Matches user-configured deny rule." Harness passes Antigravity no
  servers, so denying `mcp(*)` costs nothing. Rule kinds found in the binary: `command`, `execute_url(<domain>)`,
  `mcp`, `read_file`, `read_url(<domain>)`, `write_file`. Whether `execute_url(*)` closes the browser tools is untested:
  the session declined to open a browser on this Mac (James's rule), so it must be tested on the test Mac.
- Cursor 2026.10.22 (Pro+ account, no team): ACP `initialize` and `session/new` report no tool servers; no user or
  project servers here; `~/.cursor/plugins/cache/cursor-public` holds downloaded plugins (Linear among them) whose
  switched-on state is not in any local file, so it comes from the account.
