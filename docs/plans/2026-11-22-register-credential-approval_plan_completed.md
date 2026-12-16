# One-click approval for "create a new agent-owned login" (register)

## Status

- Completed 22 Nov 2026. Source brief: `/Users/suas/work/Fortitude/_scratch/aio-fix-register-credential-approval_prompt.md` (UptimeRobot sign-up).
- Done: items 1–8 below, tests, `npm run checks` and full `test:quiet` green (3,985 files, 51,911 tests). Fresh-eyes gate: FAIL (revoke cascade, double wake, aria label, settings wording) → fixed → FAIL (Browser page row label, expiry wake wording) → fixed → PASS.
- Live in a dev copy on ct-test-mac (seeded register request): permission bar and Browser page pending row. The in-session card loads from the main process and is covered by component specs only.
- Deferred: real end-to-end with a real tab, Approve and Bitwarden, see [livetest](2026-11-22-register-credential-approval_livetest_completed.md).
- Decisions:
  - A register request has no saved login: `item` is absent, `purposes` is exactly `['register']`, `origin` optional (defaults to the live tab's origin). Scope from the same `readTarget` as saved-login requests (`credentialScopeForProfile`), which is what `create_agent_credential` checks.
  - Never pre-approved by the agent-folder setting.
  - `create_agent_credential` passes task and computer to the authorization check, or a task grant could never match.
  - Session CLI refusal of `enrol` / `authorize` (4ca6ef366) stays; `secret_fill` stays unrequestable; expiry cap and audit unchanged.
  - New items go to the organisation and collection in `browserVaultOrganizationId` / `browserVaultCollectionId`; creation refused while either is empty (`vault_organization_not_configured`). Privileged settings CLI only.
  - Grants minted by the credential service are recognised by `isCredentialAccessGrantReason` (revoke cascade, single wake).
  - Vault helpers moved to `browser-credential-secret-utils.ts` and `browser-credential-vault-organization.ts` (size ceiling). Browser tool schema budget raised to 77,824 bytes with a dated note.

## Items

1. Contracts: request schema accepts `register` + optional `origin`, `item` optional (exactly one of item / register). Metadata: `register` purpose, `vaultItemRef` / `itemTitle` optional.
2. `BrowserCredentialAccessService`: register branch in request (lookup, denial memory, standing-consent shortcut) and approval (no vault inspect/enrol; authorization has purpose register, agent folder, no item).
3. Approval store lookups compare `vaultItemRef` with `IS` so an absent item matches.
4. `create_agent_credential`: check with taskScope + computerId; denial hint points at `browser.request_credential_access` with purpose register.
5. Denial copy (`browser-credential-authorization-denial.ts`): drop the `aio-mcp ... authorize` hint.
6. `aio-mcp browser-credentials request`: `--purpose register --origin <url>` without `--item`; plain message outside a Harness session; help text.
7. MCP tool schema/description; renderer approval card and permission bar wording for a new login.
8. Vault organisation placement + settings; docs (`docs/AIO_MCP_CLI.md`, `docs/llm/AIO_MCP_CLI_REFERENCE.md`).

## Tests

- register request on a shared tab resolves to the node scope
- approval grants a working `create_agent_credential` (task-scoped, computer-bound)
- denial and expiry
- new denial hints and CLI messages
- vault: organisation/collection on create; refusal when not configured
