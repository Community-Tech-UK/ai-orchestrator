# Browser sign in recovery without extension setup: implementation plan

Spec: [2026-11-17-browser-secret-protection-recovery_spec_completed.md](../specs/2026-11-17-browser-secret-protection-recovery_spec_completed.md)

## Status

Completed 18 Nov 2026 (code side). Stage 1 is implemented: the feature was committed in `90c7dda64` with the saved-login plan's automatic release; the round 7 to 13 fixes are uncommitted on top, partly inside the other session's uncommitted extension 0.2.56. Fresh-eyes gate: rounds 1 to 10 FAIL (all findings fixed or recorded, sections 5 to 14), round 11 PASS, delta rounds 12 and 13 PASS. Final gates: `npm run checks` 7/7 and full suite 50,903/50,903 (round 11 tree); last delta re-checked with typecheck, lint, renderer build and focused tests. Live checks deferred to [2026-11-17-browser-secret-protection-recovery_livetest.md](2026-11-17-browser-secret-protection-recovery_livetest.md) (need a rebuilt Harness, extension 0.2.56 on both browser computers, and James's clicks). Open for James: section 13 item 3 (one protected site per tab). Advisory, not changed: the deeper-reads-only card's Risk line says "The site" even in the rare case it covers two sites. Stage 2 (Harness pressing sign-in) not built (decision 3).

## 1. Design summary

One agent tool, `browser.recover_secret_observation`, drives a transaction over two extension commands. The extension stays the only authority on protection; Harness's approval store carries the one consent as a third special approval kind beside `credentialAccess` and `deviceLogin`.

1. **Review** (`secret_protection_review`). Inside the secret-observation boundary the extension classifies the tab: `protection_off`, `not_protected`, `inspection_unavailable` (isolation cannot be established) or `protected`. For `protected` it returns the exact protected origin set present in the tab (its mark plus any protected frame origin, all from the trusted protected-origin set), the tracked-tab count for those origins, the current write generation and a one-use review token (2 minutes, bound to tab, origins and generation; at most 8 outstanding). Nothing page-derived leaves.
2. **Consent**. Harness creates or reuses one approval with `secretRecovery` metadata bound to session, computer, extension install, profile, target, origins, generation, operation id and expiry (30 minutes). It never creates a grant, is never auto-approved (any mode, phone included), and can only be approved with the exact `{ secretRecovery: { permission: 'operation' } }` choice and unchanged proposal. The review token is discarded, never stored or returned.
3. **Execute** (starts on approval, single flight per request). Re-review; any change of tab, computer, install, origins or generation gives `stale_review`. Approval status is rechecked immediately before release (deny, expiry, Stop, discarded session).
4. **Release** (`release_secret_observation`). Receipt replay by operation id first; otherwise token, expiry, tab, origins, generation and protection-on must match. The narrowed state (reviewed origins and their tab marks removed, all else kept, receipt appended, last 20 kept) is persisted before memory changes. Operator setting and sharing state untouched; popup review invalidated.
5. **Verify**. A fresh review must say the tab is no longer protected; `loginVerified` comes separately from the remembered sign-in fingerprint (`check_session` without re-login). A lost release reply is reconciled from the receipt; transport trouble during that check is `indeterminate`, never "changed". On finish the agent is woken with a fixed message to call the tool again.

Write generation: a random id regenerated on every protected secret write and persisted with the taint state; lineage marks do not change it. Legacy state (pre-0.2.55) gets one at its first review.

## 2. Outcomes returned to the agent

`approval_pending`, `approved`, `running`, `recovered`, `stale_review`, `manual_security_review_required`, `not_protected`, `denied`, `unsupported_extension`, `failed`, `indeterminate`, each with `loginVerified`, a fixed `reasonCode`, `requestId`/`receiptId` where they exist and one `nextAction` line. No page content.

## 3. Decisions

1. Origins (not page text) are shown to the user and recorded in the approval. They come only from the credential origins Harness supplied to the extension.
2. Protection is per Chrome profile (that is how the extension tracks where a secret went), so a release ends protection for the reviewed sites in that profile, for every session and Harness sharing it; each still needs its own read grant. The card says this plainly ("stops protecting this site in this Chrome profile (N tabs now). Agents still need their usual permission"). A per-session release would need a different protection model; not built. Flagged to James.
3. Harness does not click the sign-in button itself. A saved recipe's submit selector is written by agents, and on a protected tab the guarded click is refused (the tab address is hidden), so the only way to click would bypass the action guard. After release the agent finishes sign-in through the ordinary guarded tools. A safe in-transaction version needs an extension command that only presses a submit control inside the form holding the filled password box; recorded as Stage 2 below.
4. No new standing prompt text: the blocked-read message names the tool and how to load it (`docs/prompt-engineering-house-style.md` rules 1 and 4).
5. Migration is `083_browser_secret_recovery_approvals`: the Copilot credit migration must stay last and highest-numbered.
6. The browser tool schema budget rises to 76,800 bytes, with this tool measured under its own 1,536-byte ceiling (precedent: `handle_dialog`, device sign-in).
7. Closing a session, or a person pressing Stop or Pause on it (window, phone, chat channel, thin client), expires its pending or unfinished recoveries (`cancelSecretRecoveriesWhenStopped`). Automatic interrupts (main-side steering, tool-loop, usage limit) do not. A steering message typed in the window reaches main as the same interrupt as Stop, so it cancels too: safe (nothing released), and the agent asks again. Spec section 6.
8. Once the extension confirms a release (or holds its receipt), every later outcome carries the receipt and none says protection is unchanged, including after Stop or expiry; the card and the agent's next step say protection was lifted. A receipt-bearing result is recorded even if Stop expired the approval during the release, a stored receipt is never overwritten by a result without one, and a recovery holding a receipt is never run again. A retry after an unknown release outcome first asks the extension for its receipt: found means released (reported with the receipt), unreachable means "couldn't confirm", and only a confirmed missing receipt lets the attempt judge the tab afresh. The session page also shows a recovery that Stop ended after its release, when Harness already holds its receipt (a lost reply followed by Stop is reconciled only on the agent's next call).

## 4. Stages and acceptance

Stage 1, scoped release
- [x] Extension 0.2.55: review and release commands, write generation, receipts, boundary serialisation, persist-first, fixed results and errors, blocked-read wording; asset hash row.
- [x] Extension tests (`browser-secret-harness-recovery.spec.ts`): consent isolation (unknown/reused/expired token, wrong tab, wrong or extra origins, changed generation, new fill, protection off, popup reset), scope (other origins and tabs keep marks; setting and sharing unchanged), storage failure keeps protection, receipt survives restart, lineage and protected frames in one review, page marker never in results or errors.
- [x] Main: contracts, migration, store, approval branches, operations, wiring, RPC routing and validation, MCP tool, search/describe agreement, computer routing, older-extension refusal, single flight, restart and lost-reply reconciliation, agent wake-up on finish.
- [x] Main tests (`browser-secret-recovery-operations.spec.ts`, real store plus real extension code): every outcome above, generic/device/saved-login/altered-grant approvals refused, never auto-approved, deny, other session/profile/tab refused, stale review, stopped session, lost reply, not protected, unsupported.
- [x] Renderer: card ("Resume browser access for … on …", Recover access / Keep protected, risk stated), progress line with code under Details, approvals bar never quick-approves and opens the session. Rules and component tests.
- [x] Settings description mentions the Harness approval path.
- [x] Fresh-eyes completion gate PASS (round 11, deltas 12 and 13).

Stage 2, Harness finishes an already-filled sign-in (not started; see decision 3)

Stage 3, live: moved to [2026-11-17-browser-secret-protection-recovery_livetest.md](2026-11-17-browser-secret-protection-recovery_livetest.md).

Gates: `npm run checks` passed (7/7, Windows PC, 17 Nov). Full suite: see Status.

## 5. Review round 1 (fresh gate, FAIL) and fixes

1. Approved work ran without the session's browser owner, so the extension's tab claim refused it in production (tests had skipped the claims path). Fixed: approved work runs via `withBrowserSessionOfInstance` (owner provider set at startup to the RPC server's user-data path); the test harness now goes through `runSessionScopedBrowserCommand` with real session storage, with one test reproducing the refusal and one proving the fix.
2. Card claimed "this session ... these tabs" while release is profile-wide. Fixed wording; see decision 2.
3. Stop/close did not cancel recoveries. Fixed for session removal; see decision 7.
4. Tabs inheriting protection after review were released silently. Fixed: the extension binds the exact affected tab set into the review token and refuses release if it changed; main compares the approved tab count and does not reuse an approval whose count differs.
5. Generic `resolveRequest` could in theory approve a recovery row. Fixed in SQL. Also added the missing `.catch` on the wake-up chain.
Not changed: the phone lists the request but cannot approve it (approval needs the exact choice; credential class stays on the Mac); four type aliases collapsed to keep `browser.schemas.ts` under its size ceiling.

## 6. Review round 2 (fresh gate, FAIL) and fixes

1. A confirmed release followed by a failed check was recorded as `failed` / "stays protected". Fixed: decision 8.
2. A recovery that stopped instantly (tab gone) never woke the agent, because the wake-up looked for running work after it had finished. Fixed: `completion()` also returns a finished recovery from the store.
3. Production wiring was untested. Added tests for the IPC wake-up (after finish only, instant stop, refused approval), the session-owner helper (same owner as RPC, kept across awaits) and the Stop/close cancellation.
4. Card said "this site" for several sites and counted marked tabs only. Now "these sites" and "N tracked tabs".
5. Stop did not cancel (spec 6). Fixed: decision 7.
Not changed (existing pattern, approval safely refused): the Browser page and the phone show generic approve controls for this kind; the session panel makes one extra approved-list read per 3-second poll.
Product points for James: release is profile-wide (decision 2) where the spec asks for task-bound access; the extension trusts any Harness connected to it to send a reviewed release (consent is checked in Harness, the extension checks its own one-use review).

## 7. Review round 3 (fresh gate, FAIL) and fixes

1. After Stop or expiry, a receipt-bearing recovery was reported as `stale_review` without the receipt. Fixed: receipt is checked first in `outcomeForApproval`; decision 8.
2. The card said "stays protected" for `protection_protection_off` / `protection_not_protected` / closed tab. Fixed with specific wording for those codes.
3. Window steering cancels like Stop (same interrupt). Kept (fail-safe), comment and decision 7 corrected.
4. Low: Stop landing during the release dropped the receipt (now recorded, decision 8); "What happened" and the allow hint now say "these sites" for several.
Not changed: after a Harness restart mid-recovery the row stays `running` until the agent calls again (calling reconciles from the receipt); an older pending card stays until it expires if a newer request replaces it (approving it gives `stale_review`); phone shows the raw refusal code (existing device-login pattern); main compares the tab count, the extension the exact tab ids.

## 8. Review round 4 (fresh gate, FAIL) and fixes

1. The agent's call-back re-ran a receipt-bearing recovery and could overwrite the receipt with `failed` ("unchanged"). Fixed: no re-run with a receipt; SQL keeps a stored receipt (decision 8).
2. A retry after a lost release reply could say "unchanged" or "stays protected" when the review failed or the tab closed. Fixed: such retries stay `indeterminate` unless the site is seen still protected (decision 8).
3. A session stopped during the run was still woken. Fixed: no wake unless the approval is still approved.
4. The background run is now audited on finish, and a receipt counts as `succeeded` in the audit.
5. First-call review failure no longer tells the agent to use a requestId it does not have.
6. Progress text names "these sites" when several, says "Protection … was lifted. Agents with permission can read it again", and the card says "N tabs" (no unexplained "tracked").
Gate note: round 4's `npm run checks` saw `check:ts-max-loc` fail on `src/main/plan-queue/plan-queue-item-flow.ts` (another session's work, not in scope).

## 9. Review round 5 (fresh gate, FAIL) and fixes

1. After a lost reply, a retry that found the tab protected by another site reported "stays on" though the release had happened. Fixed: retries settle the receipt first (decision 8).
2. A recovery Stop ended after its release was hidden from the session page. Fixed: the panel reads recent decisions of any status and shows expired ones that carry a receipt.
3. Extension: the release replaced live taint state with its pre-write snapshot, so a mark inherited during the write could be lost. Fixed: only the reviewed origins and tabs are removed from the live state, and a mark added meanwhile is stored again. Tested.
4. A release refused because protection was switched off (or the service worker restarted) just before it was reported as "state changed / stays on". Fixed: the refusal reason comes from a fresh look at the tab.
5. A failure after a confirmed release is now recorded as `indeterminate` with the receipt; a reply that does not confirm is never treated as confirmed.
6. "can read it again" now agrees with "these sites"; the budget comment and the settings type comment no longer describe a popup-only reset.
Commit note: `src/main/mcp/tool-schema-budgets.spec.ts` also holds another session's `orchestratorFull` raise; stage only this work's hunk.

## 10. Review round 6 (fresh gate, FAIL) and fixes

1. After a confirmed release, the same site protected again by a new password entry was reported as "another protected site" and the agent was told not to ask again. Fixed: `released_then_protected_again`, with a next step allowing a fresh request, and matching card text.
2. Two `stale_review` codes (`approval_no_longer_current`, `protection_inspection_unavailable`) fell to the "password was entered again" text. Fixed with their own wording.
3. Audit rows for failed or indeterminate results now say `failed`, not `not_run`.
Not changed: a lost release reply followed by Stop is reconciled only when the agent next calls (decision 8 wording corrected); the extension releases every mark carrying a reviewed origin, including one added during the storage write (milliseconds; the origin is released anyway); the card's tab count covers tracked tabs only.
Escalated: the combined 0.2.55 bundle now includes another plan's unreviewed automatic release (see Status).

## 11. Review round 7 (fresh gate on the committed combined code, FAIL) and fixes

1. A consented release on a site that had been released automatically before was undone by the first read while the page still showed the value (the automatic-release result check kept running), and deep reads stayed refused with advice to use the popup. Fixed in the extension: the consented release also removes its sites from automatic-release tracking and their value checks, in the same persisted write (like the popup reset).
2. An automatic release on one site cleared every outstanding Harness review, turning an approved recovery for another site into a request to approve again. Fixed: only reviews that include the released site are dropped.
3. When one of several reviewed sites was released meanwhile, the card said all stay protected. Fixed: `protected_sites_changed`, with wording that some may already be readable.
4. Plan status was out of date (now rewritten).
Not changed (B2 design notes, not this plan's): automatic release cannot see a value stored transformed or in IndexedDB/cookies; protected frames inside another site's tab are not scanned; the popup reset rewrites stored state without receipts or write generation until the next write.
The two extension fixes sit in the 0.2.56 bundle the other session started; its hash row is updated with a note.

## 12. Review round 8 (fresh gate, FAIL) and fixes

1. A release refused because one reviewed site had just been released automatically was still reported as "state changed / stays on". Fixed: the refusal reason compares the protected sites with the approved ones (`protected_sites_changed`).
2. The whole class of "stays on" messages: the card and the agent now only claim what a fresh look at the tab showed, otherwise what Harness did ("Harness did not lift protection for …"). A test checks no result text claims a site stays protected.
3. 0.2.56 (other session's kept-tab change): after a worker restart, a tab kept locked on its own re-protected its whole site from storage. Fixed in `loadSecretTaints`: version-2 storage takes the protected sites from its own list; tab marks no longer add sites (legacy format unchanged). Tested, including failing without the fix.
4. "protection for this site was already cleared" now says "this tab is no longer protected" (a kept tab can still carry the site).
Out of scope, reported to James: an existing gap (also in 0.2.55) where a fill on a tab that cannot be inspected overwrites its earlier mark; another session's credential-access change that loosens a denial guard needs its own gate.

## 13. Review round 9 (fresh gate, FAIL) and fixes

1. After a confirmed release, a tab that could not be checked was described as "still holds another protected site". Fixed: its own wording ("couldn't check this tab safely yet").
2. A site only added after approval (a new password entry) was reported as "some may already be readable". Fixed: `protected_sites_changed` only when an approved site is missing; added sites give `protected_state_changed`. Tested.
3. Known limit, decision for James. The overwrite itself is older (in the extension since 29 Aug 2026, e29b41baa); it became reachable through the per-site releases added in 0.2.55, both automatic release and this recovery: the extension keeps one protected site per tab, and each new secret write overwrites a tab's earlier mark. In a cross-origin sign-in (site P filled, tab moves to site Q, Q filled), the tab then carries only Q, so approving recovery for Q makes that tab readable without P being named on the card. P stays protected as a site elsewhere. Keeping the first mark instead only moves the loss to the other site, so the real fix is several marks per tab, a change to the stored protection format that every check reads. Not done here; recommended as its own follow-up. A cheaper fail-closed alternative: on an overwrite, give the tab a marker no scoped release can clear, so that case goes to the popup or a manual review; it costs cross-origin recovery, so it is a product choice. The popup reset, which existed before, clears everything anyway.
Not changed: after a worker restart between the approved check and the release the card says "for example a password was entered again" though the review was merely lost (softened by "for example"; the agent can ask again). The kept-tab blocked-read wording and a click reported as succeeded on a protected page belong to the other session's work.

## 14. Review round 10 (fresh gate, FAIL) and fixes

1. After an automatic release and a worker restart, deep reads (scripts, logs, traffic, downloads) on that site stayed refused with advice to use the popup, and the recovery tool answered "not protected". Fixed in the extension: the review counts that remaining deep-read refusal as protection the user can release (no tab marks needed), the release accepts it and removes the site from automatic-release tracking, and the refusal message now names `browser.recover_secret_observation`. The card says "lifts the last protection … so downloads and other deeper reads work again" when no tab is locked. Tested end to end in the harness.
2. "protected_sites_changed" now says only what was seen: "the protected sites on this tab changed after you approved".
3. Spec section 4's description of automatic release matches 0.2.56; section 13 item 3's history corrected and a fail-closed alternative added.

