# Connector setup UX

## Status
Completed and independently verified. The dedicated account form, consistent navigation/search labels, safe account-result response and simplified connection rows are implemented. Independent focused tests, all seven canonical checks and the full suite pass; the second fresh gate returned PASS with no unresolved findings. Evidence: [history](2026-11-12-connector-setup-ux_history_completed.md). Prior remote keyboard/zoom checks passed; the reviewer's extra axe scan could not reach its temporary preview. Real Microsoft consent and the installed app were not repeated/restarted. No commits or real account changes.

## Goal and design
James could not find connector setup from the session screen. The current Microsoft flow is hidden under MCP Servers, defaults to a local program, requires an internal connector name, and provides generic saving/sign-in feedback. Make Connectors the page/menu label and include connectors, Microsoft, Outlook and email in Settings search. Keep the existing route and saved records.

Provide a prominent Add Microsoft 365 button and a short, separate form: optional account nickname; explicit mail choice; normal provider defaults under optional settings; a Microsoft sign-in button. Generate a unique valid connector name when none is supplied. Show the signed-in email and the instruction to start a new local session after saving. Preserve read-only defaults and all existing backend approval rules. Technical remote/local setup remains available separately.

## Implementation
- [x] Rename the connector entry consistently in Settings and the shared page registry, retaining legacy search words and routes.
- [x] Add a standalone, OnPush Microsoft 365 form with semantic labels, native keyboard submission, unique naming, progress, duplicate-submit protection and recoverable errors.
- [x] Integrate it into the existing page, remove the old duplicate Microsoft creation path, and make advanced server diagnostics secondary.
- [x] Verify rendered success, failure, pending, keyboard, narrow and zoomed layouts using synthetic IPC responses on a remote browser computer. Do not open a real sign-in or alter real accounts.
- [x] Add behaviour tests for naming collisions, mail and provider choices, repeat submission, failures and success; update existing expectations only after runtime verification.
- [x] Run focused tests, npm run checks and npm run test:quiet. Review the diff and obtain a fresh task-completion-gate PASS.
- [x] Close this plan only after all required checks pass, with evidence in the companion history.

## Files and boundaries
Renderer: features/mcp/microsoft365-connector-form.component.{ts,html,scss,spec.ts}; mcp-page.component.{ts,html,scss,spec.ts}; settings navigation/page definitions and shared control-surface registry; focused navigation tests. Reuse McpIpcService.connectorAddMicrosoft365 and the existing main-process account/connector path without changing consent, persistence or approval interfaces.

Review corrections also touch src/main/ipc/handlers/mcp-handlers.ts (return the existing safe add result as IPC data), its handler spec, a renderer integration spec executing the actual IPC handler through McpIpcService, and control-surface-search.{ts,spec.ts} (deduplicate sections against matching pages only). No authentication, consent, persistence, or approval rules change.

## Review focus
No nested/invalid forms; focus and labels remain usable by keyboard; a pending sign-in cannot be submitted again or hidden via in-page tab switching; a failure retains the nickname and choices; blank/duplicate nicknames produce safe unique names; mail scope is chosen visibly; saved does not claim that a live mailbox test ran; existing server creation/editing still works. Browser fixtures must have no bridge into the real app.

## Constraints and decisions
Use the current checkout, preserve unrelated changes, do not commit/push. Existing Angular signals and design tokens apply. The user authorised the UX fix; workflow-only design questions are unnecessary. Tests use repository Vitest conventions, overriding the old ng-component skill's Jasmine wording. No new dependencies, browser windows on the local Mac, authentication changes, new registrations or Microsoft consent actions.
