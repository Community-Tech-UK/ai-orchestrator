# Harness on iPhone | Find the work and see who needs you

## Status

All six sections implemented. The phone suite, build, lint, type checks, contrast checks and independent review passed. The built preview passed touch, keyboard, layout and connection checks on the test Mac. Repository checks and the full suite on the Windows test computer passed. Both full runs on the test Mac had one unrelated failure in loop-recipes.spec.ts. Three user packs override the built-ins there. Left those settings intact.

**Decisions**
- Keep desktop folder order and stable live start order so rows stay under your finger. Chronological uses individual activity.
- Group eligible saved records only. The desktop deliberately skips saving ordinary child sessions on close (src/main/instance/lifecycle/instance-termination.ts, archiveRootConversation). A finished helper that stays live remains in the tree. There is no new retention or access.
- Run `npm --prefix apps/mobile run test:layout` after building for the synthetic family preview with a separate finished item.

No installation or release. [Physical iPhone checks](2026-12-21-mobile-ux_plan_livetest.md) remain deferred. The original review and proposed steps below describe the starting point.

## 1. Keep helper agents with their parent

**First release · High impact · Medium effort**

I gave “Improve mobile preview” two helpers. “Review accessibility” looked like another top-level session. “Run regression suite” appeared under a different project. When I opened the accessibility review there was no way to see who asked for the work.

**Change.** In Projects, show one parent row followed by a separate disclosure such as “2 helpers · 1 working”. Start expanded for active work or a request. Let me collapse it without opening the chat. Keep a waiting question or failure visible on the collapsed row, with a direct way to open the affected helper. A finished helper alone should never demand an answer.

- Indent helpers one short step with a connecting line. For deeper levels keep the line and show the immediate parent by name instead of squeezing titles. A helper in another folder sits under its parent with its real project shown. Count it once. Keep its original project available for starting work.
- Tap a name to open that session. In a helper chat show “From [parent name]” as an explicit link. In the parent show a helper list with current status. Back returns to the previous view. Keep the project's scroll position, filters and open branches.
- Search and filters reveal the matching branch and its parents, even beyond the initial five rows. Clearing restores the previous view. Chronological keeps strict time order with a parent label. The separate project Sessions screen uses the same grouping.
- Older paired computers and missing or hidden parents must leave the visible session usable. Never guess a relationship from a similar title or folder.

**Pass when** the two helpers appear once under their parent, either is reachable in one tap when expanded, and a question remains discoverable when collapsed. Check a grandchild, a sixth result, a parent arriving late, a disappearing parent and another computer with identical names.

## 2. Make every menu item readable and reachable

**First release · High impact · Small effort**

In light mode I could barely read the Projects menu. On a short phone Search and New covered Reviews. Turning the phone sideways cut off most of the menu. The current colour check passes because it tests a different background.

**Change.** Use the existing scrollable sheet for More. Keep view choices together, then destinations in a fixed order. Separate “Pause agents” from navigation, name the affected computer and explain what pausing does. Keep one route to computer settings in the header. Match the menu, search field, typed text, folder and compose icons to the chosen theme.

**Pass when** the last item can be reached and activated with a finger or keyboard at 320 × 568 and 812 × 375. No tap reaches Search or New behind the sheet. Closing restores focus. Verify both themes, system appearance and larger text. Aim for 4.5 to 1 for normal text, 3 to 1 for meaningful icons, and at least 44 × 44 points per control.

## 3. Make the first screen about the work

**Next · High impact · Medium effort**

In the 375 × 812 preview the first session title started about 410 pixels down. A usage strip, heading, filters and inbox link came before it. “Needs attention” and “Needs you” sat together but gave different answers. The former filters this computer for requests and errors. The latter also counts unread results across paired computers.

**Change.** Use one Projects heading with the computer name as the switcher. Show a single Inbox link with separate counts such as “1 waiting · 1 finished”. Keep the current total and grouping. Give waiting items the stronger emphasis. Keep Search and New within thumb reach. Move healthy usage into More, keep a visible usage warning when it affects starting work. Keep usage details one selection away from More.

- Use “All”, “Live” and “Waiting or failed” for this computer. Live includes idle and sleeping sessions. Keep the selected filter clear, give an empty filter a “Show all” action and keep search results in context.
- Show status once alongside time. Keep the blue unread dot and its accessible description. Show model details where they distinguish sessions. Keep pinning, per-project New and the existing project order. Use one heading on History.
- In Inbox, show which session and project need a decision when available, let the request wrap, and keep the computer name. Back from a session opened here should return here. I reproduced the jump to Projects.

**Pass when** at 375 × 812 with the sample data and standard text, the parent title starts within the top third, both helper names fit above the bottom controls and typing a search is readable. One waiting request and one unread finish still total two, with their different meanings clear. Check zero, offline, expired pairing and two computers. Preserve “Mark all read” for finished items only.

## 4. Put the decision before the technical detail

**Next · High impact · Medium effort**

The sample approval said “Needs your OK: Write” and showed a block of technical data containing a path. The inbox had a clearer title. The conversation could say “Working” twice while the request was waiting. A keyboard shortcut stayed on screen above Send.

**Change.** Use the supplied plain question and target first, for example “Allow a file change?” and the file name. Show the actual change inline when supplied. Say “File contents weren’t supplied” for a path-only write. Keep the full supplied information available, including commands, paths and changes. Never imply that a preview is complete when it is shortened.

- Keep Once selected by default for a new request, with the effect of session-wide and permanent choices beside the buttons. Preserve Later, protected actions, computer-only decisions, denial, pending feedback and stale-response handling. Name the computer, project, session and visible parent. Show one decision at a time.
- Use the request as the main status when waiting. Keep actual progress and Stop accurate. Put model and context in a compact line. Show the effective auto-approval state when known, explicitly mark it unknown on older hosts. Keep settings and detailed usage in Session details. Move the keyboard tip to help. Preserve a visible distinction between sending, queuing and steering a running turn.
- On New session use “Folder” and “Computer” in place of “Working directory” and “Host”. Make the selected settings visibly editable. Keep the shortcut that starts in the chosen project and restore drafts only to their own computer and session.

**Pass when** a person can tell what would change, where, and for how long before deciding. Test a path only, a real edit, a long command, a protected request and one answered elsewhere. At large text with the keyboard up, verify the latest reply, draft, Send or Stop, queue, attachments and recovery after reconnecting.

## 5. Keep the tree intact when sessions close

**Follow-up · Medium impact · Medium effort**

A finished turn can still be a live session. Once a session is closed, the phone’s history list lacks the links needed to place it reliably. Grouping only live rows would let a closed helper jump back to the top level.

**Change.** Send optional original session and parent references for eligible history entries. Reuse the same grouping rules for live and saved sessions in Projects. Preserve History as a searchable record with parent context. Keep older records without a link readable on their own. Keep personal, hidden and archived work within the existing visibility rules.

**Pass when** a child closes before its parent, the parent closes first, both close, or a parent resumes. Confirm each visible item opens its own transcript once, hidden work stays hidden, and an older computer still works. If identity cannot be established, keep the item separate.

## 6. Make the other screens consistent

**Follow-up · Medium impact · Small to medium effort**

The computer list repeats the selected computer and its connection state. The Plan queue shows Pause and Resume together. Reviews prints the stored state, while Loops already translates its state into words.

**Change.** Use a single selected computer row and show recovery actions when necessary. Keep pairing, appearance and App Lock easy to find. In Plan queue, Loops, Automations and Reviews, lead with the job or document name where available, a short status and the next valid action. Keep the full folder in details. Offer only actions the current state permits. Retain confirmation for cancelling a run and starting an automation. Reuse the empty, loading, error and retry treatments across these screens.

**Pass when** someone can identify the computer and work, tell a paused job from a running one, and recover from a failed refresh. Verify with the owner and a restricted phone. A restricted phone must gain no new destination, information or action.

## Evidence and implementation notes

**What was checked.** On 21 December 2026 I ran the mobile Angular preview on the test Mac’s browser using the repository fixture with two added parent links in a disposable copy. I inspected the unpaired and paired computer screens, Projects, More, Inbox, an approval, a helper and parent conversation, New session and History. I checked 375 × 812, 320 × 568, 812 × 375 and 390 × 844 across the walkthrough. The screenshots in the review are browser previews. The blue border is from the capture. Old dates, example models, session states and the unread flag are fixture data. The test shows how the app displays supplied relationships. It does not establish which helpers were sent to James’s installed phone. I inspected the supporting tools in section 6 in source only, apart from Hosts. No physical phone, real approval or live work was used.

**Paths below** are relative to `apps/mobile/src/app/` unless they start with `src/`, `apps/`, `packages/` or `docs/` at the repository root.

1. **Live tree.** The desktop builds child maps in `src/renderer/app/features/instance-list/project-rail-builder.service.ts:84-93`. The mobile gateway filters by profile and visibility, then serialises the parent link (`src/main/mobile-gateway/mobile-gateway-snapshot.ts:60-94,184-191`, `src/main/mobile-gateway/mobile-gateway-serializers.ts:101-122`, `packages/contracts/src/types/mobile-gateway.types.ts:46-62`). `core/gateway-client.service.ts:164-165,271-272` keeps that snapshot. `features/projects/projects.component.ts:404-415,658-668` uses `features/projects/project-list.view-model.ts:118-145,289-306`, which groups by folder, sorts flat and discards parentId. The nested flag on every project row only adds padding (`features/projects/projects.component.ts:291-303`, `shared/mobile-session-row.component.ts:4-17,84-94`). `features/sessions/sessions.component.ts:145-205` builds another flat list.
   - Build a shared, pure index keyed by visible live identity within one host and profile before grouping by root project. Use children by parent and an iterative walk with cycle detection, stable order and a unique row key per source. Avoid rescanning every row per parent. Preserve the existing live/history deduplication, worktree normalisation, pins and row-press protection. Route via the child's own project key. Compute summaries from visible members before collapse. Page by roots, with the existing five-root project preview and ten-root Sessions page. Keep each branch together. Rank by most recent visible family activity, with stable ties. Keep individual chronology independent of expansion.
   - Store expanded helper branches alongside project keys in `core/mobile-browse-state.store.ts:4-60`. Use native disclosure buttons beside session buttons with expanded state and an accessible count. Keep a visible textual parent for screen readers. Test duplicate titles, cycles, filtering, focus, out-of-order updates and reset on host change. Retain the host's visibility policy including prompt exceptions, internal workers and side chats (`src/shared/utils/project-rail-hidden-session.ts:6-10`). Never infer inaccessible names or count hidden siblings. The sample's unread helper is synthetic. Real completion alerts deliberately exclude children (`src/main/mobile-gateway/mobile-gateway-events.ts:245-267`, `src/main/mobile-gateway/mobile-gateway-session-visibility.ts:31-37`).
2. **Menu.** `features/projects/projects.component.scss:82-131,194,224,250-280` fixes the menu in place with no height limit or internal scrolling. The dock shares its layer and comes later (`apps/mobile/src/styles.scss:238-253`). The menu and search hard-code a near-black surface while light mode supplies near-black text (`apps/mobile/src/styles.scss:79-113`). Estimated contrast is about 1.1 to 1 over the light page. Reuse `shared/mobile-sheet.component.ts:13-65`. Add rendered checks for search input, menu and icons alongside `apps/mobile/scripts/check-appearance-contrast.mjs:13-31`. Preserve the owner/member checks in `features/projects/projects.behavior.spec.ts:235`.
3. **Navigation.** `features/projects/projects.component.ts:176-218,430`, `features/projects/project-list.view-model.ts:147-180`, `core/status.ts:27-63`, `features/inbox/needs-you.store.ts:198-205,362-385` explain the differing counts and lost return route. Add Inbox as a validated origin scoped to the selected computer. Use the same guard for parent links and restore focus only if the row still exists. Fall back to Projects after an invalid origin or host switch. Remove repeated labels in `shared/mobile-session-row.component.ts:36-63` and the repeated visual History title in `features/history/history.component.ts:47-64`, retaining a semantic heading.
4. **Decisions.** `features/approval/approval-sheet.component.ts:72-119,299-365` handles recognised edits, then command or raw data. Preserve the existing diff and full-content paths, with an explicit incomplete preview. `features/conversation/conversation.component.ts:103-106`, `features/conversation/conversation.component.html:51-87,125-134` and `features/conversation/conversation-composer.component.html:36-92` split status across three places. Use the shared presenter and pending requests. The live contract carries model and context but no effective auto-approval flag. Trace the host authority and expose a read-only optional value where supported, never infer it from a missing request. Review `features/new-session/new-session.component.html:18-64,129-165,204-253` for terminology and setting selection.
5. **History.** `src/main/history/history-manager.ts:268-272` records original and parent IDs. `src/main/mobile-gateway/mobile-gateway-serializers.ts:237-283` omits them from the archived instance response. `src/main/mobile-gateway/mobile-gateway-history-handlers.ts:39-73` combines two sources and prefixes navigation keys. Preserve those keys. Resolve original live identities separately, only among allowed records, with no changes to history access. Add optional fields to `MobileHistorySessionDto` (`packages/contracts/src/types/mobile-gateway.types.ts:429-449`), keeping the file within its line budget. Cover absent identifiers, an unavailable parent outside the history limit, restored sessions, mixed versions and profile isolation in gateway and phone tests.
6. **Other pages.** See `features/hosts/hosts.component.ts:51-110`, `features/plan-queue/plan-queue.component.ts:20-54`, `features/doc-review/doc-reviews.component.ts:19-26`, `features/loops/loops.component.ts:21-35` and `features/automations/automations.component.html:10-65`. Derive allowed actions from actual gateway states. Retain errors, pending locks and confirmation wording.

## Sequencing and verification

- Keep the phone Inbox separate from the connected computer's “Since you last looked” summary in [December plan 02](2026-12-21-newdec-02-seeing-what-finished_plan.md), steps 16–19. Preserve the four-hour start rule, notification destinations and “First message” wording when [December plan 09](2026-12-21-newdec-09-reach_plan.md) lands. Neither plan needs to ship before the tree. Recheck overlapping files before implementation.
- **Baseline passed** for the current Projects, Inbox and browse-state tests and the existing appearance script. Reproduce using the built-in preview with an isolated fixture. Set the parent of the accessibility review and regression run to the mobile preview session. Choose Later on the sample request, inspect Projects, open the finished inbox item and press Back. Switch to Light under Hosts and reopen More. Restore System and repeat in landscape. Add a permanent synthetic family scenario for implementation tests, including a separate top-level unread completion and a helper question.
- **Before shipping each release**, run focused rendered tests for the touched flows, then `npm --prefix apps/mobile run test:quiet`, `npm --prefix apps/mobile run typecheck`, `npm --prefix apps/mobile run lint`, `npm --prefix apps/mobile run build`, `node apps/mobile/scripts/check-appearance-contrast.mjs`, `npm run checks` and `npm run test:quiet`. Exercise the preview matrix above, including a large transcript, disconnect, reconnect and expired pairing. Inspect large type, reduced motion, both themes, long names, keyboard focus and touch targets. Run the independent completion review.
- **On a rebuilt iPhone** check real parent and helper creation, end and resume, safe areas, keyboard, VoiceOver, background recovery and notification entry. Reuse [existing phone checks](2026-09-25-mobile-app-improvement_plan_livetest.md) and [restricted profile checks](2026-11-05-cyntia-mobile-profile_plan_livetest.md). These native checks remain unverified. The preview has no native keyboard, push delivery or biometric lock.
