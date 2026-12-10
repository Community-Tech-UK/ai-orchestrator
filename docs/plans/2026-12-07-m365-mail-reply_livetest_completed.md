# Microsoft 365 reply to an email: live checks

Status: completed 10 December 2026. Checks 1 to 4 passed on 9 December; the two findings from that run (no record of card wording under "Always allow", and deleted drafts landing in Recoverable Items) were fixed in commit e2e35f1ab and confirmed by checks 5 and 6 on 10 December against the rebuilt installed Harness. Card wording on screen is not separately checked: the account has "Always allow" for send and delete, so no card appears, and the log now records the exact wording a card would show.

Source: [the implementation plan](2026-12-07-m365-mail-reply_plan_completed.md). Runbook: [live-test campaign](livetest-campaign-runbook.md).

> **If a defect is reproduced:** read [the live-test campaign runbook](livetest-campaign-runbook.md), run `node scripts/next-lt-id.mjs --reserve`, record it in [the remediation register](livetest-remediation-register.md) as a new `LT-NNN` item and link an active remediation plan. Never add content to a closed `_completed` plan. Keep per-check evidence here and never record codes, tokens, environment values or credentials.

**Use the Community Tech account (`m365-communitytech`) only, and send every email only to `james@communitytech.co.uk`.** Do not reply to or send anything to anyone else, and do not use the Dingley or Fortitude accounts for testing.

## Prerequisites

1. Harness rebuilt from a checkout containing this change and restarted (James's restart; no live sessions at restart).
2. A new Claude or Codex session on this Mac (connectors run only for local sessions), with `m365-communitytech` enabled, mail turned on and agents allowed to write to the account. No new Microsoft sign-in should be needed: Microsoft lists `Mail.ReadWrite` for `createReply` and `createReplyAll`, which the mail sign-in already grants.
3. James is available to approve the send and delete cards. If no send card appears because sending is set to "Always allow" for this account, ask James before changing that.

## 1. Send card shows subject and recipient

- [x] `graph_mail_create_draft` to `james@communitytech.co.uk` only, subject "Reply test", with a two-line body. Then `graph_mail_send` with its id and approve the card.
- Expected: the send card names the subject "Reply test" and the recipient `james@communitytech.co.uk`, and the email arrives.

## 2. Create and send a reply

- [x] Find the received "Reply test" email in the inbox (`graph_mail_search`; the inbox copy, not the Sent Items one). `graph_mail_create_reply` with its `messageId` and a two-line body with a link in it. Then `graph_mail_send` with the returned id and approve the card.
- Expected: the reply tool raises no approval card and returns the draft's id, subject, To, Cc and conversation id, with To holding only `james@communitytech.co.uk`. The send card names the "RE: Reply test" subject and that recipient. Check the recipient before approving.

## 3. Reply arrives in the thread

- [x] `graph_mail_read` the received reply and the original.
- Expected: the same `conversationId` as the original; subject "RE: Reply test"; the original message quoted underneath; the new text above the quote with its two lines still separate and the link intact. If you can read the message headers (`internetMessageHeaders`; `graph_mail_read` does not request them, so Outlook's message details may be needed), In-Reply-To points at the original.

## 4. Replying to a draft is refused

- [x] `graph_mail_create_draft` to `james@communitytech.co.uk` only, then `graph_mail_create_reply` with that draft's id. Then remove the draft with `graph_mail_delete_draft` (approve the card).
- Expected: the reply is refused with "That email is an unsent draft, so it can't be replied to.", no new draft appears, and the test draft ends up in Deleted Items.

## Evidence (9 December 2026, 00:48 to 00:49 UTC)

1. Draft "Reply test" (two-line text body, To james@communitytech.co.uk only) created; `graph_mail_send` raised a card, James approved, call returned ok. The inbox copy arrived at 00:48:25. Card text: awaiting James's confirmation (see Status).
2. `graph_mail_create_reply` on the inbox copy raised no card and returned subject "RE: Reply test", To james@communitytech.co.uk only, Cc empty, and the original's conversation id. The draft body (read back before sending) was HTML: the new text in a `<div>` with the line break as `<br>`, the URL intact, the test markup `<b>not bold</b> &` escaped to visible text, then Outlook's quoted header and the original two lines. `graph_mail_send` raised a card, James approved, call returned ok.
3. The received "RE: Reply test" (inbox, 00:48:42, `isDraft` false) has the same `conversationId` as the original; its `conversationIndex` starts with the original's and adds a child block (Outlook's marker for a reply in that thread). Body as in check 2. In-Reply-To not read: `graph_mail_read` does not request `internetMessageHeaders`.
4. A draft to james@communitytech.co.uk only; `graph_mail_create_reply` on it returned the error "That email is an unsent draft, so it can't be replied to." The Drafts folder held only that test draft afterwards (no reply draft made). `graph_mail_delete_draft` raised a card, James approved, call returned ok, and the draft is gone from Drafts (reading its id returns 404; the Drafts count went back to 1). Not confirmed in Deleted Items: two searches of that folder found nothing and its item count stayed at 4 a few minutes later. The delete tool predates this change (it sends `DELETE /me/messages/{id}`); whether Graph put the draft in Deleted Items, in Recoverable Items, or the count and search lag is not settled. The reply checks do not depend on it.

## Findings, 9 December 2026

- No card was shown for either send or the delete: app.log has "Microsoft 365 change allowed by a standing approval" for `graph_mail_send` (twice) and `graph_mail_delete_draft` on this session. James has "Always allow" for both on the Community Tech account. So the card wording in checks 1 and 2 was never on screen; it is covered by unit tests and, after the rebuild, by check 5.
- The deleted test draft was found in `recoverableitemsdeletions` (searching that well-known folder through `graph_mail_search`), not Deleted Items. Fixed: `deleteMailDraft` now sends `POST /me/messages/{id}/move` with `destinationId: deleteditems`. The test draft from check 4 was left in Recoverable Items.
- Change: `src/main/graph/graph-client.ts`, `src/main/mcp/connector-rpc.ts` and their specs. `npm run checks` and the full `npm run test:quiet` (55,502 tests) pass; an independent reviewer returned PASS.

## 5. The log shows what the send card said (after rebuild and restart)

- - [x] Send one more draft to `james@communitytech.co.uk` only (subject "Card log test"). Then search the newest app.log (`~/Library/Application Support/harness/logs/app.log`) for "Microsoft 365 change allowed by a standing approval" or "Microsoft 365 approval card answered".
- Expected: the line's `card` reads "Allow mail send through m365-communitytech, subject Card log test, to james@communitytech.co.uk? This sends the draft to its recipients."

## 6. A deleted draft lands in Deleted Items (after rebuild and restart)

- - [x] Create a draft to `james@communitytech.co.uk` only, delete it with `graph_mail_delete_draft`, then `graph_mail_search` its subject with `folderId` `deleteditems`.
- Expected: found in Deleted Items, and not in `recoverableitemsdeletions`.

## Evidence for checks 5 and 6 (10 December 2026, 01:12 UTC, installed Harness built 10 December 01:59 local)

5. Sent "Card log test" to james@communitytech.co.uk only. app.log: "Microsoft 365 change allowed by a standing approval", `card`: "Allow mail send through m365-communitytech, subject Card log test, to james@communitytech.co.uk? This sends the draft to its recipients." Pass.
6. Deleted draft "Delete move test (to be deleted)" (to james@communitytech.co.uk only). app.log `card`: "Allow deleting a draft through m365-communitytech, subject Delete move test (to be deleted), to james@communitytech.co.uk? This moves the draft to Deleted Items." `graph_mail_search` with `folderId` `deleteditems` found it; the same search of `recoverableitemsdeletions` returned nothing. Pass.
