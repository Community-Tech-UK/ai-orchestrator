# Sidechats: keep them out of the session list and tidy the panel

## Status

- **Complete:** all three phases implemented and verified; fresh independent gate 4 returned **PASS**, with no unresolved task findings or deferred live checks.
- All seven project gates and the full normal suite passed: 49,454 tests, zero failures, 11 existing conditional skips. Results describe their immutable snapshots; later unrelated shared-checkout work is excluded. Narrow startup repair uses the existing contracts entrypoint.
- Remote live checks passed: real Claude answers, hidden rows/counts, busy close/switch/badge reopen, retained answer/draft, model lock, legacy restart/History exclusion and compiled wide/narrow layout. Other providers were unavailable for live use.
- Actual Mac Discard preserved its sibling; deleting the parent removed the sibling. Chats, links, context snapshots and policies reached zero. Both app copies stopped and all owned test-profile/staging paths were independently confirmed absent. No local browser used.
- Existing shared accessibility defects remain separately tracked: LT-1135 (minimap targets), LT-1136 (Escape focus), LT-1137 (missing controlled-panel identifier). Changed header/composer axe scan has no violations; no blanket accessibility pass claimed.
- Evidence and as-built decisions: [completed history](2026-11-15-sidechat-throwaway-cleanup_history_completed.md); `_scratch/sidechat-cleanup/completion-gate-4.md` and `task-files.txt`.

## 1. What is wrong

### 1.1 A sidechat shows up as a session (confirmed)

- James's sidechat "is 1.4.5 released?" (chat `166ef574…`) runs on runtime `cfr3vqfpt`. The app log shows auto-title renaming that runtime to "Is 1.4.5 released?" and then "Release 1.4.5 status inquiry", which is the row in the 12steps project in the screenshot, with the folder's change count (+925 −13).
- Cause: `ChatService.ensureRuntime` (`src/main/chats/chat-service.ts:652`) creates the sidechat's runtime as an ordinary session. It passes the parent's permissions but no "keep out of lists" marker, so every place that lists sessions shows it.
- Harness already has that marker: `metadata.hideFromProjectRail` (`src/shared/utils/project-rail-hidden-session.ts`). It is honoured by the desktop list (`project-rail-builder.service.ts:71`), history archiving (`history-manager.ts:325`), the session-restore state (`session-continuity-instance-state.ts:25`), crash-restore offers (`session-recovery-initialization.ts:117`) and the phone app (`mobile-gateway-session-visibility.ts:16`). Ping-pong reviewers and node workers use it today (`reviewer-session-spawner.ts:182`).
- Side effects of the same cause: an AI title call is spent on each sidechat (`instance-manager.ts:1825`, `instance-lifecycle.ts:934`), and a restore state is saved for the runtime (`session-continuity/states/cfr3vqfpt.json` exists), so after a crash it could be offered back as a session.
- Only one sidechat exists in James's data today, none archived, and no history entries yet, so there's no old data to clean up beyond that one runtime.

### 1.2 The panel is clunky (from the screenshot and `side-chat-panel.component.html`)

1. Five rows of controls sit above the answer: header, a "Permissions: same as parent" pill, the sidechat list, a model row with an "Idle" pill, and an archive button.
2. "◻ Archive this sidechat (keeps history, removes it from the list)" looks like a checkbox with a sentence after it.
3. Stop is "■ Stop this sidechat's answer (the main session is not affected)" inside the composer row, which squeezes the text box.
4. Healthy states are shown all the time ("Permissions: same as parent", "Idle"), against the screen guide's "healthy is invisible" rule (`docs/screen-and-wording-guide.md` §2).
5. The model picker sits in its own row instead of in the composer, unlike the main session (§3 of the guide).
6. "Open in main view" (⇱), the "Archived (n)" list (which also opens in the main view) and "attach an existing chat" turn a quick side question into a full chat, which goes against it being throwaway.
7. The right edge looks clipped (header close button, picker and text cut off). The app's top banner is clipped in the same place, so this may just be how the screenshot was cropped. Check it at a 1,400 px wide window before changing any layout code.

## 2. Decisions implemented

James's implementation request authorised the plan's recommendations.

1. **Discard replaces Archive.** It stops a running answer and permanently deletes the sidechat after confirmation. The archived-sidechat list is removed. Closing the panel or switching sessions preserves the answer and draft until discard.
2. **"Open in main view" and "attach an existing chat" are removed.** Ordinary chats remain ordinary chats. The archived-parent resolver is retained so a parent's saved sidechats can still be opened from History.
3. **Deleting a session deletes its sidechats.** Archiving the parent preserves them; permanent parent deletion cascades to their data and explains that consequence before confirmation.

Kept as decided on 2 October 2026 and not asked again: several sidechats per session, any provider, and the same edit permissions as the main session.

## 3. Work

### Phase 1 — Keep sidechats out of every session list (no decision needed)

1. In `ChatService.ensureRuntime`, when `sideChats.runtimeConfigFor` returns a config, create the runtime with `metadata: { hideFromProjectRail: true, sideChatId: chat.id }`, merged with any metadata the policy config already carries. Do this in one place so every provider and the warm-start path get it.
2. Skip AI auto-title at all three runtime entrypoints and the archived-history backfill. The sidechat already has its own name.
3. Trace each `hideFromProjectRail` consumer listed in 1.1 with a real sidechat runtime, not just the flag. Existence is not proof each path sees the runtime's metadata. Add a regression test per path: desktop list, history archive, restore state and crash-restore offer, phone app.
4. Search for any other place that lists sessions from `instances()` or history (session switcher, command palette, project counts, the "Working / Idle / All" tab counts) and confirm the runtime is excluded or add the shared check.
5. Approvals and questions from a sidechat must still reach Needs-you and open the sidechat panel, not the hidden runtime. `needs-you-sources.ts:98` already groups by parent; add a test that a hidden runtime's approval still appears.
6. The one runtime already running without the marker (`cfr3vqfpt`): reproduce in the dev app whether a sidechat runtime made before the fix is offered back after a restart. If it is, have crash-restore also skip any runtime that is a sidechat's `currentInstanceId`. If it isn't, nothing more is needed; it goes when that sidechat's runtime is next replaced.

### Phase 2 — Make it throwaway (decisions 1–3)

1. Discard: a sidechat delete over IPC (Zod schema in `ipc-schemas`/contracts, handler in `chat-handlers.ts`, preload), reusing `ChatService.deleteChat` (`chat-service.ts:313`), which already calls `sideChats.onChatDeleting`. Confirm it removes the link, context snapshots, saved policy, read state and pending approvals, and stops a running answer first.
2. Remove Open in main view, the archived list and attach-existing: template, component, `SideChatStore`, `dashboard.component.ts:632` (`openSideChatInMain`), `dashboard-archived-side-chat.ts`, and the main-process attach/archive-list code and channels if nothing else uses them. Delete rather than hide. Run `npm run generate:ipc` and `generate:architecture`.
3. Session deletion deletes its sidechats: find the session delete path(s), call the sidechat delete for every sidechat whose parent key matches, and update the delete confirmation to say so.

### Phase 3 — Tidy the panel

Target layout, top to bottom:

- **Header (one row):** "Sidechat · *session title*", then a switcher shown only when the session has two or more sidechats (a menu listing each name with its state in words: Running, New answer, Needs you), then New (+), Discard and Close (×). The ⁂ glyph and ⇱ go. Discard says what it does in its confirmation.
- **Notice line, only when something is wrong:** "Permissions unavailable" with the reason, or the existing error/last-context retry. Nothing when healthy.
- **Transcript:** unchanged (same rendering as the main session, following the user's thinking/tool display settings).
- **Composer:** text box; under it the model chip (the same compact picker, locked while an answer runs) and Send, or "Stop sidechat" while running. The Stop label is short and still says only the sidechat stops.
- **Empty state:** one line, "Ask about *session title*. Uses the same permissions as the session.", and focus goes to the text box.

Also: drop the "Idle" pill and the duplicate status; keep the parent-row badge and rail badge as they are. Put new tooltip and consequence text in `TOOLTIP_COPY` (`tooltip-copy-side-chat.ts`). Follow `docs/screen-and-wording-guide.md` §5 and run its §6 check on the changed lines. If item 7 in 1.2 reproduces, fix the overflow in the same phase.

## 4. Checks

- Before editing, run the current sidechat specs once so later failures can be told apart: `npm run test:quiet -- src/main/chats src/renderer/app/features/side-chat src/renderer/app/core/state/side-chat.store`.
- Focused while working: the specs above plus `project-rail-builder`, `history-manager`, session continuity/recovery, mobile visibility, auto-title and needs-you specs.
- Gates: `npm run checks` and `npm run test:quiet`.
- Live check with `scripts/remote-checks/dev-app.js` on a test computer, using a throwaway data folder:
  1. Open a session, start a sidechat, ask a question: no new row in the session list, tab counts unchanged, no rename in the log.
  2. Close the panel while it runs, switch session, come back via the badge: the answer is there.
  3. Restart the dev app: no restore offer and no history row for the sidechat; the sidechat is still in its session's panel.
  4. Discard, and delete a parent session with a sidechat: both gone from the database tables `chats` and `side_chat_links`.
  5. Screenshots of the panel at about 1,400 px and at a narrow width.
- Fresh-eyes completion gate by an independent agent until it returns PASS.

## 5. What could break

- Hiding the runtime could also hide a sidechat that needs approval. Phase 1 step 5 covers this.
- Removing attach/open-in-main deletes IPC channels. The phone app shares the contracts, so check `apps/mobile` doesn't call them.
- Older sidechat records with an archived date would no longer be reachable once the archived list goes. There are none in James's data. Leave any others untouched rather than migrating them.
