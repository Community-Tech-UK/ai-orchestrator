# One-click "create a new agent-owned login" approval: live checks

Status: passed 22 Nov 2026 against the rebuilt app (results under each check). Not run: check 2 (optional, the
settings were set first), the in-session card on its own, and filling the new password into a real sign-up form
(that last step is the existing saved-login fill and agent-folder approval, unchanged by this work).
Prerequisites: the change landed, the coordinator app rebuilt and restarted by James (an agent must not restart the
running app), `browserAllowSharedTabCredentialFill` on (it was on 22 Nov 2026), a connected browser computer with a
current extension, and the two new settings set on the coordinator (checks 1 and 2 below).
Why deferred: needs the rebuilt real app, a real shared tab on a browser computer, James's Approve press and the real
Bitwarden organisation. Everything else was verified in-loop on 22 Nov 2026: unit and integration specs, `npm run
checks`, the full suite, and the permission bar and Browser page pending row rendered in a dev copy on ct-test-mac with
a seeded register request (`_scratch/register-card/`).
Owner: [plan](2026-11-22-register-credential-approval_plan_completed.md).
Remediation flow: [campaign runbook](livetest-campaign-runbook.md),
[standing register](livetest-remediation-register.md). Register a reproduced defect there; do not reopen a closed plan.

## 1. Settings for where new logins go

Steps: from an agent session, find the collection id for new agent logins in the Community Tech organisation
(`c97b4c6f-1d9e-4a94-9fd0-b44800f2e459`; `Default collection` unless James names another) using the `bw` route in
`~/.claude/docs/bitwarden-in-harness.md`, then:
`$AIO_MCP settings set browserVaultOrganizationId '"c97b4c6f-1d9e-4a94-9fd0-b44800f2e459"'` and
`$AIO_MCP settings set browserVaultCollectionId '"<collection id>"'` (values are JSON, so strings keep their quotes).
Expected: both read back with `$AIO_MCP settings get`; the Settings > Credential vault section shows them.
Result (passed): set to the Community Tech organisation and `Default collection`
(`93349baf-7fc1-40dc-bcbf-b44800f2e864`); `settings get` read both back. The rebuilt app accepted the new keys.

## 2. Refusal before the settings are set (optional, only if checked before step 1)

Steps: with an approved register permission and the organisation empty, call `browser.create_agent_credential`.
Expected: `vault_organization_not_configured: new logins are never saved to the personal vault. Set ...`; no item is
created in Bitwarden.

## 3. End to end on a shared tab

Steps: open a sign-up page for a throwaway free service on `ct-test-mac` or `windows-pc` through Browser Gateway. Call
`browser.create_agent_credential` (expect `credential_not_authorized:...` naming `browser.request_credential_access`
with `purposes ["register"]`). Call `browser.request_credential_access` with that profileId, targetId,
`purposes: ["register"]` and a reason.
Expected: the permission bar and the session's card show "New login" / "create a new agent-owned login" with the
website, computer and reason. After Approve ("This session"), the agent is woken once, `get_credential_access_status`
says `approved`, and `browser.create_agent_credential` returns a vaultItemRef and username only. In Bitwarden the new
item is in the Community Tech organisation and the chosen collection, in the AIO-Agent folder, and not in the personal
vault. A follow-up `browser.request_credential_access` for the new item is approved by the agent-folder setting, and
`browser.fill_credential` fills the password.
Result (passed, on https://example.com in a windows-pc shared tab): the first `create_agent_credential` was refused
with the new hint naming `browser.request_credential_access` and `purposes ["register"]`; the request was scoped to
the PC's node id; James approved and the session was woken once; `create_agent_credential` returned only a
vaultItemRef and username. Bitwarden showed the item in organisation `c97b4c6f-…`, collection `Default collection`,
the AIO-Agent folder, URI https://example.com, with a password. The test item was then permanently deleted and
confirmed gone. The approval was recorded as "remember for 1 year" (the default is this session; only the "For 1 year"
choice produces that), so the grant was revoked in check 4.

## 4. Revoke ends it

Steps: revoke the session grant from Browser Gateway > Permissions, then call `browser.create_agent_credential` again.
Expected: refused (`authorization_revoked`); `request_credential_access` asks again instead of `existing_permission`.
Result (passed): after `browser.revoke_grant`, `create_agent_credential` was refused with
`credential_not_authorized:authorization_revoked` and the request reads `expired`.

## 5. Outside a session

Steps: in an ordinary terminal run
`"/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp" browser-credentials list`.
Expected: "This command only works inside a Harness agent session. To grant a permission yourself, use Browser
Gateway > Permissions in Harness." and no RPC text.
Result (passed): run with an empty environment against the installed binary, it printed exactly that message, exit 1.
