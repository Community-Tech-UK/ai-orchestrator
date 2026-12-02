## Status

On main: yes (this landing commit)
Active, written 2 Dec 2026. No spec; this plan is its own spec.

Built in the queue worktree, ready for the verifier. Done: the six keys left `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS` (dated
comment added); specs prove CLI-writable, closed to `set_setting` / `reset_setting`, refused on proposal cards, logged
`privileged_set` / `privileged_reset`; operator-only count 40 to 34 in both CLI docs and the pinning spec; the six Settings
descriptions no longer say "only you can change this". Checks: focused specs (118 files) and `npm run checks` pass. Not
run by the worker: the full `npm run test:quiet` (verifier's gate). Nothing deferred. Evidence: `_history.md` beside this plan.

# Let the settings command switch on the agent powers (James's request)

## Why

On 2 Dec 2026 James asked his coordinator session to switch on the six agent powers built by the agent-operated setup
plan, and said "on my macbook, you should be able to change those settings via the CLI". `$AIO_MCP settings set` refused
all of them with "Setting is operator-only and cannot be changed by agents", because the setup plan added them to
`PRIVILEGED_CLI_OPERATOR_ONLY_KEYS` in `src/main/core/config/settings-privileged-keys.ts`.

This follows the same pattern as `browserPreApproveAgentFolderLogins`, which left that set on 18 Nov 2026 at James's
request ("use the CLI to change it"), and the 29 Aug 2026 deliberate widening for the vault keys: a key leaves the
operator-only set, stays closed to the safe `set_setting` MCP tool, and every write is logged as `privileged_set`.

## Required behaviour

1. The six keys `agentSafeRestartEnabled`, `agentSettingProposalsEnabled`, `agentAdminActionsEnabled`,
   `agentDeviceSignInGithubAccount`, `homeBasePairingEnabled` and `homeBaseOperatorEnabled` are writable through the
   privileged `aio-mcp settings set` / `reset` command (`cliWritable: true`).
2. They stay closed to the safe `set_setting` / `reset_setting` MCP tools, and they stay in `AGENT_POWER_SWITCH_KEYS`,
   so an agent still cannot put a change to them on a proposal card.
3. Every write through the command is logged as `privileged_set` / `privileged_reset`, as for the other widened keys.
4. A dated comment in `settings-privileged-keys.ts`, in the style of the existing ones, records that James asked for
   this on 2 Dec 2026.
5. `docs/llm/AIO_MCP_CLI_REFERENCE.md` (and `docs/AIO_MCP_CLI.md` if it counts or lists operator-only anchors) stays
   accurate about the number and list of operator-only keys.

## Step 1. Widen the six switches

- [x] Read `settings-privileged-keys.ts`, `settings-control-policy.ts`, the specs that pin the operator-only set and the
  six switches (`settings-control-policy*.spec.ts`, `orchestrator-settings-tools.spec.ts`, the setup-powers specs), and
  the CLI reference docs. Update the specs first to the new behaviour (CLI-writable, still closed to `set_setting`,
  still refused on proposal cards), see them fail, then remove the six keys from `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS`.
- [x] Update the docs that name or count the operator-only keys.
- [x] Focused specs, `npm run checks` (full `npm run test:quiet` left to the verifier).

Done when: the specs prove all three behaviours, the docs match, and the canonical checks pass.

> Closure history: `2026-12-02-agent-power-switches-cli_plan_history_825876777f6b0f7784d8d2f482c943f7a83b75805e4b6d50f4c6e2f6df624f99_completed.md`.
