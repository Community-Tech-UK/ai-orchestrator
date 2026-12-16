# Saved-login sign-in on the browser computers: implementation plan

Brief: `/Users/suas/work/12steps/_scratch/harness-saved-login-fix-prompt.md` (17 Nov 2026).

## Status

18 Nov 2026. Completed. A, B and C, the brief's three 18 Nov follow-ups and extension 0.2.56 are committed (`90c7dda64`, `4b4a440ce`), pushed and installed; both browser computers run 0.2.56. Live on both computers: approval, fill, submit, automatic release and sign-out pass with no recovery prompt; the 17 Nov windows-pc tab was unlocked. Remaining live checks (pre-approval setting switched on by James, a windows-pc Approve press) are in [the livetest doc](2026-11-17-saved-login-sign-in-fixes_livetest.md). Round evidence: [history](2026-11-17-saved-login-sign-in-fixes_history_completed.md). Open question for James: should his own Deny on a request showing an error count as a no (today it does not, per brief item 3)?

## 1. Evidence

A (ct-test-mac, requests `ef856a94`, `f3430776`, `e90e6b36`). Every Approve press wrote a `browser.snapshot` audit row with `browser_tab_held_by_another_session` at the same second as the `target_unavailable` decision row. The approval's live check (`readCredentialTarget`) runs from the renderer's IPC call, outside any session, so its command carries no session owner; the extension's tab claims (`browser-session-claims.js`) refuse an owner-less command on a tab the agent's session holds. The requests stayed pending after each failure (existing behaviour); each ended `denied` from a Deny press in the window afterwards. windows-pc never hit this because its requests were approved from standing consent inside the agent's own call.

B (windows-pc, 19:44:54 to 19:45:01). `fill_credential` succeeded, `query_elements` was refused (expected), then `browser.click` with `expectUrlChange: true` failed: the click's "before" effect capture sends a `snapshot`, which protection blocks, so the click never ran. The extension itself allows clicks on protected tabs.

B3: `browser.recover_secret_observation` exists only in today's uncommitted recovery work, not in the running build.

## 2. Changes

A
1. The approval's live tab check runs as the requesting session's browser owner (`withBrowserSessionOfInstance`).
2. Specific codes instead of `target_unavailable`: `target_held_by_another_session`, `computer_offline`; an outdated extension maps to the existing `shared_tab_secure_credential_fill_unavailable`. The underlying reason is logged (codes only, no page content).
3. A transient failure leaves the request pending (existing, kept with a test).
4. A request that failed and was then denied no longer blocks a new request; a plain denial still does (so an agent cannot re-prompt after a real no).
5. Panel text for the new codes.

B
1. A click whose "before" check is refused by protection runs without effect verification instead of failing.
2. Extension: before a page read, protection on a site releases by itself when no field value, page text, title, address or site storage entry on any tab carrying that site contains a value written there (as typed, URL-encoded, form-encoded with or without `URLSearchParams` escaping, or JSON-escaped). The check keeps a SHA-256 and a rolling fingerprint of each value in extension memory only. A value written on a site protected before the extension worker started, an unreadable or oversized page, or a probe timeout keeps protection. After release, every command result, error and tab report is checked for remembered values on released sites; a hit withholds it (or sends the protected placeholder) and re-arms protection. A site released before a worker restart can release again after a fresh fill, but `evaluate`, `console_messages`, `network_requests` and `download_file` stay refused there until the popup reset, because older values are unknown. Out of scope: an agent deliberately transforming a value in `evaluate` (it could read cookies and session tokens anyway); the protection keeps the value out of results by accident, not against a hostile agent.
3. Recovery tool: covered by the recovery plan; this plan confirms it is listed.
4. Fill result and blocked-read text name the next allowed call.

C
1. Operator-only setting `browserPreApproveAgentFolderLogins` (off by default). When on, a saved-login request for an item already in the agent vault folder, for an origin exactly equal to one of the item's saved URLs, for sign-in or authenticator codes only, is approved without a prompt, recorded as decided by the setting. Everything else still asks.

## 3. Decisions

1. A plain denial by James blocks re-asking until it expires. A request that failed, or that its agent cancelled (`operationError` set, `cancelled_by_agent` for a cancel), is not his no: the next call gets a fresh request.
2. Once James denies a login and site in a task (any purposes, any computer), the setting never answers it again in that task. A denial that only followed a failed approval, and an agent's own cancel, do not count (brief 18 Nov, item 3; James confirmed 18 Nov: Deny is the only way to clear a request showing an error, so it is not a no). Revoking a pre-approved permission does not stop the setting; turning it off does.
3. Automatic release looks for the written values themselves rather than only "new address or password box gone", which also covers a show-password toggle and echoed values. A tab on another site that cannot be read keeps its own mark and stays locked without holding the whole site (0.2.56, from the 18 Nov live check).
4. Pre-approval grants keep `decidedBy: 'user'` (the setting is James's decision) with reason `saved_login_preapproved_by_setting` and `preApproved: true` on the request.
5. A click whose "before" reading is refused because the page is locked after a fill is sent and reported as succeeded with reason `browser_click_sent_page_protected`. Any other failed "before" reading on a shared tab (except a page outside the allowed sites) still sends the click once, reported as `browser_effect_observation_unverified`.
6. Out of scope: an agent deliberately transforming a value inside `evaluate` (it can read cookies and session tokens anyway).

## 4. Acceptance

- [x] Unit tests for A, B, C (brief "Done when").
- [x] `npm run checks`, `npm run test:quiet`.
- [x] Live checks on ct-test-mac and windows-pc: passed 18 Nov (see the livetest doc; the pre-approval setting check stays deferred until James switches it on).
- [x] windows-pc tab locked on 17 Nov unlocked (18 Nov, recovery approved by James).
- [x] Fresh-eyes gate PASS (round 5).
