## Snapshot of 2026-12-07-m365-mail-reply_history.md

# Microsoft 365 mail reply: round history

## Round 1 (7 December 2026)

Start: branch matched `main` with a clean tree, so nothing had been built before the usage wait.
Baseline before edits: 7 related spec files, 97 tests passed.

### Built

- `src/main/graph/graph-mail-reply.ts` (new): composes the PATCH for a reply draft.
- `src/main/graph/graph-client.ts`: `createMailReply` (POST createReply or createReplyAll, then PATCH).
- `src/main/mcp/connector-graph-tools.ts`: `graph_mail_create_reply`; `graph_mail_send` `describeForApproval`.
- `src/main/graph/graph-settings-rules.ts`: added to `GRAPH_MUTATION_TOOLS`.
- `src/main/mcp/connector-rpc.ts`: send card names To, Cc and Bcc.

### Choices and evidence

- Docs read from `microsoftgraph/microsoft-graph-docs-contrib`, v1.0 `message-createreply`, `message-createreplyall`,
  `message-update`, `message-reply` and the two permission includes. createReply/createReplyAll: `Mail.ReadWrite`.
  `comment` and `message.body` cannot both be sent. A draft's `body` is updatable by PATCH.
- The docs do not say whether `comment` is read as text or HTML, so neither request parameter is used: the
  draft's returned body is written back with the new text inside `<body>`. If createReply returns no body,
  nothing is overwritten. A failed PATCH names the unfinished draft's id.
- Plain text is escaped and line breaks become `<br>`. Bare URLs stay as text (no anchor is added).
- Bcc on the send card is one step past "subject, To and Cc": a draft from `graph_mail_create_draft` can carry
  Bcc, and the card is where James sees who receives it.

### Existing tests changed because sending now reads the draft first

- `connector-graph-tools.spec.ts`, `graph-connector-service.spec.ts`: fixtures return a draft.
- `connector-rpc-races.spec.ts`: asserts no non-GET request (was no request at all); the token-retrieval hook
  is installed after the card is up so it still runs during the send.
- `graph-connector-service.spec.ts` "policy changes during token retrieval": revocation moved to after
  approval, otherwise it would only have exercised the new read.

### Checks

- `npm run test:quiet -- src/main/graph` plus the connector, calendar, settings, automation-settlement and
  MCP page specs: 19 files, 267 tests passed.
- `npm run checks`: all seven passed. After the last spec edit, typecheck, typecheck:spec, lint and
  check:ts-max-loc passed again.
- `npx oxlint` on changed files, `npm run verify:architecture`, `npm run check:dead` (exit 0, nothing listed
  for these files): passed.
- Not run: full suite (queue rule: the verifier runs it). Not tested against real Microsoft 365: deferred to
  the live-test doc.

## Post-merge test failure (full suite)

After main was merged, `npm run test:quiet` failed 1 of 55395: `browser-extension-assets.spec.ts` "lets the saved-login write itself through on a tab that is protected only because of the site lock". Unrelated to this plan (no browser-gateway files changed on the branch). It passed 3 of 3 alone; the wait loop was a fixed 40 event-loop turns while Web Crypto runs off-thread, so a loaded host ran out of turns. Changed it to wait up to 10 s. Re-run: file alone 271 passed; full `npm run test:quiet` 4176 files, 55381 tests passed (exit 0).

## Round 4 (8 December 2026): checker finding on a late 404

- Finding: `graph_mail_create_reply` mapped a 404 to the plain not-found error only on the first read; a 404 from createReply itself (email deleted in between) came back raw.
- Fix: `createMailReply` is wrapped in `withMessageNotFound`. `isNotFound` is now anchored (`^graph_api_error:`), because the half-made-draft error from `GraphClient.createMailReply` quotes the PATCH's Graph error inside it; unanchored, a 404 on the PATCH would have been rewritten to "email not found" and lost the delete-the-draft instruction. Every raw Graph error starts with `graph_api_error:` (`graph-client.ts` `throwGraphError`).
- Tests added in `connector-graph-tools.spec.ts`: 404 from createMailReply gives the plain error; a half-made-draft error quoting a 404 passes through unchanged.
- Checks: `npm run test:quiet --` connector-graph-tools, graph-connector-service, graph-mail-reply and connector-rpc specs: 4 files, 64 tests passed (exit 0). `npm run checks`: all seven passed on the Windows PC (exit 0). `npx oxlint` on both changed files: exit 0. Full suite not run (verifier's job).

