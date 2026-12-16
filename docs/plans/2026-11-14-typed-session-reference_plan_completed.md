# Typed session references

## Status
Completed and independently verified: VERDICT: PASS, no actionable findings. Real tool-handler reproduction rejected the request before the change and returned the transcript afterwards. Exact person-typed IDs now grant reads with messaging off; provenance, implicit scope, redaction and budgets remain. Our canonical checks/full suite passed; reviewer repeated all seven checks and the full suite in an isolated task snapshot: 48,102 passed, zero failures, including all 63 scoped tests. Evidence: `_scratch/session-reference-gate-verdict.md`, `_scratch/session-reference-isolated-summary.json`. Isolation excluded nine failing expectations from concurrent queue migration work, which is outside this verdict. One empty header-comment line was removed from the concurrent loop-schema.ts file to satisfy its size limit; migration logic was preserved. Temporary review clone removed. No commits, feature branches or worktrees; installed app not restarted/deployed. Runtime verified directly, with no browser/UI test required for this backend-only change.

## Design
Treat a complete session ID in a person-authored message as an explicit read reference, just like an existing session chip. Preserve provenance checks, implicit project/relationship settings, redaction, paging and budgets. Match whole ID tokens (including legacy hyphenated IDs), never prefixes or substrings. Support archived history IDs and original instance IDs. Keep chip audit reasons and add an ID-reference reason.

The alternative of enabling all cross-session access would change unrelated policy. Requiring a special `sessionID =` phrase would repeat the syntax problem. Exact IDs already identify the intended conversation.

## Work
- [x] Reproduce the screenshot-shaped request through createSessionReadToolDefinitions and the real reader before editing.
- [x] Update session-transcript-reader.ts, shared tool wording in orchestrator-tool-copy.ts and docs/AIO_MCP_CLI.md.
- [x] Verify the same runtime reproduction succeeds before updating tests; add coverage for live/closed IDs, boundaries, untrusted sources, wake restoration and tool dispatch.
- [x] Run focused tests, npm run checks and npm run test:quiet.
- [x] Independent task-completion-gate review; fix findings, then close this plan.

## Review focus
Ordinary typed IDs work with the messaging switch off, including other folders and scratch sessions. Agent text, relays, inherited text and unmarked messages cannot grant access. Exact matching must reject ID prefixes and larger tokens. Chip behavior and audit provenance remain stable. No running app restart or deployment is authorised by this fix.
