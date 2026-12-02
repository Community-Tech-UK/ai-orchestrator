## Snapshot of 2026-12-02-agent-power-switches-cli_history.md

# Agent power switches via CLI: round 1 evidence (2 Dec 2026)

Changes (worktree `queue/2026-12-02-agent-power-switche-c4f7aa`):
- `settings-privileged-keys.ts`: removed the six keys from `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS`, added the dated comment;
  `AGENT_POWER_SWITCH_KEYS` unchanged (proposal path refuses them before the operator-only check).
- `settings-agent-setup-policy.ts`: comment only. Policy stays `readOnly()`, so `set_setting` / `reset_setting` refuse.
- Settings descriptions for the six keys reworded to match the `browserPreApproveAgentFolderLogins` precedent
  (`browserLocalComputerEnabled` keeps "only you can change this": still operator-only).
- Specs: setup-powers (all six keys), home-base, admin-actions, device-sign-in, `orchestrator-settings-tools.spec.ts`
  (count 40 to 34; new per-key test for CLI set/reset, closed safe tools, `privileged_set`/`privileged_reset` log lines),
  proposal spec (all six refused before any card).
- Docs: `docs/AIO_MCP_CLI.md`, `docs/llm/AIO_MCP_CLI_REFERENCE.md` (34 anchors, six switches described as CLI-writable).

Evidence:
- Specs updated first: 20 of 217 failed against the old set (as expected).
- After the change: `npm run test:quiet -- src/main/core/config src/main/mcp/orchestrator-settings-tools.spec.ts
  .../orchestrator-tools-rpc-settings-proposal.spec.ts .../settings-cli.spec.ts .../orchestrator-tools-rpc-settings.spec.ts
  src/shared/types src/main/home-base src/main/admin-actions src/main/global-pause`: 118 files, 1734 tests passed, exit 0.
- `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed, exit 0.
- Not run: full `npm run test:quiet` (queue rule: verifier runs it).
