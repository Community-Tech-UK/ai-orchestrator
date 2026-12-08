# Let the Microsoft 365 connector reply to emails

## Status

On main: yes (this landing commit)
Built and ready for the independent checker (8 December 2026). Source: [2026-12-07-m365-mail-reply_prompt.md](2026-12-07-m365-mail-reply_prompt.md).
Done: all of Step 1 (`createMailReply`, `graph_mail_create_reply`, send approval card, tests) and the [live-test doc](2026-12-07-m365-mail-reply_livetest.md). Last checker finding fixed: an email deleted between the read and createReply now gives the plain not-found error. Targeted tests, `npm run checks` and oxlint pass; the full suite is left to the checker.
Next: checker, then the four live checks after James restarts Harness.
Decisions: new text goes on the draft by PATCH above Graph's quoted body, not by `comment` (Microsoft does not say if it is text or HTML) or `message.body` on createReply (drops the quote). The send card also names Bcc. Microsoft lists `Mail.ReadWrite` for createReply/createReplyAll, so no new sign-in. The not-found check matches only Graph's own error at the start of the message, so a half-made draft's error keeps its delete instruction.
Open issues: none. Evidence: [history](2026-12-07-m365-mail-reply_plan_history_d71e5deae12f04d6753ba04af9dad5e2ca7b8c054d41d4cbe7d165f578c2e5b5_completed.md).

## In plain English

Agents will be able to reply to an email inside its existing thread, with the earlier messages quoted underneath, instead of sending a separate new email. Every send still asks you first, and the approval card will now show the subject and who the email goes to.

## Why

On 7 December 2026 James asked an agent to reply to Lee at Dingley about trustees landing on the wrong site. The `m365-dingley` connector can only create a brand-new draft (`graph_mail_create_draft`) and send it, so the "reply" went out as a new email with a copied `Re:` subject. It has no In-Reply-To or References headers and isn't in Lee's original conversation, and it doesn't include the earlier messages underneath, so Lee loses the context. Replying to clients is routine on every connected account (Community Tech, Dingley, Fortitude).

## Ground rules

- Read `AGENTS.md` and `CLAUDE.md` first, plus James's global instructions.
- You are a Plan Queue worker: work in the managed worktree you were given; the queue lands your work as one local commit. Do not create another branch or worktree, and do not push.
- Never `git add -A`; stage only the files you change, by path. The prompt file stays untracked and is never committed.
- Checks after each change: `npm run typecheck`, `npm run typecheck:spec`, `npm run check:ts-max-loc`, and `npm run test:quiet -- <changed spec files>`. Lint changed files with `npx oxlint <files>`. Run the full `npm run test:quiet` and `npm run checks` once as the final gate.
- Follow the existing patterns exactly. `graph_mail_create_draft`, `graph_mail_send` and `graph_mail_delete_draft` are the models. Do not invent a new approval mechanism.

## Step 1: Reply tool, send approval card and tests

- [x] Graph client `createMailReply` (createReply / createReplyAll, never /reply or /replyAll)
- [x] `graph_mail_create_reply` tool, in `GRAPH_MUTATION_TOOLS`, with escaping, draft refusal, not-found error and extra Cc
- [x] `graph_mail_send` `describeForApproval` showing subject, To and Cc; refuses a non-draft; failed lookup fails the call with no card
- [x] Tests listed under "What to build" item 4
- [x] Live check recorded in `2026-12-07-m365-mail-reply_livetest.md` (see "Live check" below)

### What exists now (read all of these before editing)
 (read all of these before editing)

- `src/main/mcp/connector-graph-tools.ts`: `mailTools()` and its `tool()`
  helper (the `write`, `approval` and `describeForApproval` arguments),
  `GraphMailClientForTools`, the zod schemas (`MailCreateDraftArgsSchema`,
  `MailSendArgsSchema`), `requireDraft` and the not-found helpers.
- `src/main/graph/graph-client.ts`: `createMailDraft` (POST `/me/messages`),
  `sendMailDraft`, `readMail`, `request()`.
- `src/main/graph/graph-settings-rules.ts`: `GRAPH_MUTATION_TOOLS`, which
  already lists `graph_mail_create_draft` (used for the writable-account check
  in `graph-connector-service.ts` `callTool`).
- `src/main/mcp/connector-rpc.ts`: `buildConnectorMutationApproval`. Note that
  the `graph_mail_send` card today shows only the message id: no subject and
  no recipients, because `graph_mail_send` has no `describeForApproval`. Only
  `graph_mail_delete_draft` shows subject, To and Cc.
- `src/main/graph/graph-auth.ts`: `MAIL_SCOPES` is `Mail.ReadWrite` and
  `Mail.Send`, which should cover `createReply`/`createReplyAll`. Confirm this
  against Microsoft's docs rather than assume it.
- `src/main/automations/automation-settlement.integration.spec.ts`: the list
  of Microsoft 365 changes marked before the connector call.
- Run `rg -n "graph_mail_create_draft|graph_mail_send" src` and check every
  hit, so no list of tools, settings comment or UI list is missed.

### What to build

1. **Graph client:** `createMailReply(accountKey, messageId, input)` using
   `POST /me/messages/{id}/createReply`, or `/createReplyAll` when reply-all
   is asked for. This creates a draft in the original conversation with the
   proper reply headers and the earlier messages quoted underneath, the same
   as pressing Reply in Outlook. Check Microsoft's Graph docs for how the new
   text should be supplied (`comment` versus `message.body`; they can't both
   be sent) and choose the option that keeps the quoted earlier messages.
   Do not use the one-step `/reply` or `/replyAll` endpoints, because they
   send straight away and would skip the send approval.
2. **Tool:** `graph_mail_create_reply`, args `{ messageId, body: { contentType,
   content }, replyAll?: boolean, ccRecipients?: [...] }` (strict; reuse the
   existing id, body and recipient schemas). It returns the new draft's id,
   subject, To, Cc and conversation id. Description in plain words, for
   example "Create an unsent reply draft to one email in this agent-writable
   Microsoft 365 account, in the same thread with the earlier messages quoted
   underneath. Send it with graph_mail_send."
   - Writable account required, no approval, the same as
     `graph_mail_create_draft` (creating a draft sends nothing). Add it to
     `GRAPH_MUTATION_TOOLS` beside `graph_mail_create_draft`.
   - The new text must keep its line breaks and links. If the agent sends
     plain text and Graph needs HTML, escape it and turn line breaks into
     `<br>` yourself; never pass agent text into HTML unescaped.
   - Refuse a reply to a draft ("That email is an unsent draft, so it can't be
     replied to.") and give a plain not-found error for a missing message,
     using the existing helpers.
   - Extra `ccRecipients` are added to the reply draft after it is created
     (PATCH the draft). Don't drop the people Graph already put on it.
3. **Send approval card:** James approves every send, and for a reply he must
   be able to see who it goes to. Give `graph_mail_send` a
   `describeForApproval` like `graph_mail_delete_draft`'s: read the draft,
   refuse unless `isDraft` is true, and show subject, To and Cc on the card
   (extend the `who` line in `buildConnectorMutationApproval` to cover
   `graph_mail_send`). If the lookup fails, fail the call and raise no card.
   This improves every send, not only replies.
4. **Tests** (beside the existing ones, same style): the client calls
   `createReply` or `createReplyAll` on the right path for the right account,
   and never `/reply` or `/replyAll`; plain text is escaped and its line breaks
   kept; extra Cc is added without losing existing recipients; the tool
   refuses a read-only account, a draft and a missing message; the send card
   shows subject, To and Cc; send refuses a message that isn't a draft. Never
   weaken an existing test to make it pass.

### Out of scope

- Forwarding (`createForward`) and adding attachments to drafts. Note either as
  a follow-up if you think it is worth doing, but do not build it.
- Email signatures: Graph doesn't add the Outlook signature. Mention this in
  the report and don't try to copy one in.
- The IMAP connector.

## Live check (deferred: needs a Harness restart)

The new tool only appears after Harness restarts, which a worker can't do. Do not run these steps. Create `docs/plans/2026-12-07-m365-mail-reply_livetest.md` beside this plan, following the Live-Test Deferral rules in `AGENTS.md` (header with prerequisites, link back to this plan, remediation-flow header), containing exactly these checks. After James restarts Harness, the live check uses the **Community Tech** account only, and every email goes only to `james@communitytech.co.uk`:

1. Create and send (approving the card) an email to
   `james@communitytech.co.uk`, subject "Reply test", with a two-line body.
   Confirm the send card now shows the subject and recipient.
2. Find it in the inbox, create a reply with the new tool (a two-line body with
   a link in it), and send it, approving the card.
3. Read the received reply and confirm: same conversation id as the original,
   subject "RE: Reply test", the original message quoted underneath, and the
   new text's line breaks and link intact. If you can read the message headers
   (`internetMessageHeaders`), confirm In-Reply-To points at the original.
4. Confirm the tool refuses to reply to a draft (create one to James, try, then
   delete it with `graph_mail_delete_draft`).

Do not reply to or send anything to anyone else, and do not use the Dingley or
Fortitude accounts for testing.

## Finishing

- All code, tests and gates pass; the livetest document exists; the Status block is rewritten in place; then rename this plan `_completed` (last).
- The queue's independent checker is the fresh-eyes review for this job.
- Report in plain English: what the tool does, that replies stay in the thread and still ask before sending, that the live check is waiting for a restart, and anything not tested and why. Note that Graph doesn't add the Outlook signature.
