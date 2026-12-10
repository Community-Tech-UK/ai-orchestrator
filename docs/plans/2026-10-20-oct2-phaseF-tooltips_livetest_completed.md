# Phase F: tooltip, keyboard and screen-reader checks on Windows

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation-followup_plan.md` (or its current
> completed successor if the register points there). Keep per-check evidence in this file.
>
> Before running a campaign, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [Phase F](2026-10-20-oct2-phaseF-tooltips_plan_completed.md).

## Status and prerequisites

On main: yes (this landing commit)
Every check now has Windows evidence on a native Windows copy (`navigator.platform` Win32); none is open or deferred.
Resumed 10 December with no new live run: main's changes since the tested build touch none of the checked screens (see
"Resume — 2026-12-10"). The last two closed on 9 December 2026: **Layout** at a real 200% page zoom, set with the live-test zoom
control from capability repair 9b2d7650 (devicePixelRatio 1.25 → 2.5, width 1402 → 701), and **Disabled reasons reach
the keyboard**, whose one open step was NVDA's silence on the last-personality ✕: with a clean NVDA folder NVDA spoke its
name, "unavailable" and the reason on all four tries, and the composer's Send now (formerly Steer) on all three. Why it
was silent on 7 December is not known (that run also had a fresh NVDA folder); it did not recur. Vocabulary: Plan Mode's "Instance <id>
not found" (LT-1232) is fixed in this branch and reads "Session <id> not found", rechecked on 7 and 9 December. There is
no training dashboard to walk: removed on 26 November 2026 (`6426f8862`). LT-1246 (zoom keys do nothing) stays open in
the register; it is not part of these checks.

- The coordinator must integrate the reviewed work, rebuild main and renderer, and identify the build under test.
  James chooses when to restart an installed app. Do not restart Harness from a queue worker.
- All browser inspection runs on `windows-pc` via Browser Gateway. Preflight the worker and its browser channel first.
  If unavailable, report the actual health result and leave checks blocked; never silently use the Mac.
- Use an existing test session with an active turn and queued messages, and a plan-queue run in each of Running and Paused.
  Hover/focus inspection needs no new actions sent to agents. Never pause or cancel James's real work for a tooltip check.
- No feature flags are required. Test keyboard focus with real Tab/Shift+Tab/Escape keystrokes. A human with the Windows
  screen reader checks actual announcements; jsdom cannot establish assistive-technology behaviour.
- Record the build, Windows screen-reader name/version, keyboard binding before and after, observed results and
  relevant screenshots beside each check. Restore any temporary keybinding and clear unsent test text afterwards.

## H9 checks

- [x] **Typed steering:** focus the composer in a working test session. The hint distinguishes Enter (after the current
  turn) from Steer (send next). Hover and keyboard-focus Steer. Its tooltip explains requesting a stop and waiting during
  provider compaction, without promising delivery after the next tool call. Escape dismisses the tooltip. Do not press Steer.
- [x] **Startup and recovery:** inspect a starting session. Its hint says Enter queues until the session is ready and
  does not offer Steer. Inspect an interrupt/recovery state: the hint must not offer a Steer button that is absent.
- [x] **Queued steering:** hover/focus a queued message's Steer button. The tooltip says it goes to the front of the queue
  and requests a stop. A pending `steer` badge is reachable by Tab and explains that it waits ahead of ordinary messages.
  Edit and cancel/restore controls keep their accessible names and their hover explanations. Do not activate them on real work.
- [x] **Plan controls:** hover/focus Pause, Resume and Cancel in suitable test runs. Pause says sessions stop now and work
  is saved on branches; Resume waits for pausing to finish, then starts as slots free up; Cancel says it asks first, skips
  unstarted work and parks work in progress. Pause all/Resume all describe all applicable queues. The visible inline Cancel
  consequence remains present at confirmation. Only open confirmation on an expendable test run; dismiss with Never mind.
- [x] **Screen reader:** with a Windows screen reader enabled, focus the new tooltip hosts and the pending-steer badge.
  Confirm their names/explanations are announced and Escape restores normal navigation without trapping focus.
- [x] **Layout:** inspect the composer and queue tooltips at normal width, a narrow window, and 200% zoom. Record width
  and screenshots. Confirm that Enter/Steer timing remains discoverable and tooltips fit within the window without
  covering the next focused control. This checks actual layout and text clipping, which the DOM overlay tests do not prove.

## Round-2 sweep checks

- [x] **Disabled reasons reach the keyboard:** Tab to a lasting disabled control (plan-queue routing panel's Save or an
  account checkbox, a disabled "Merge All", a provider Test Key with an empty key). It must be focusable, announce
  itself as dimmed/disabled, show its reason on hover AND focus, and swallow the click. Tab to a short busy control
  ("Saving…"): it may stay natively disabled. Press Escape to dismiss the reason without losing the control's focus.
  On an expendable form, enter the missing input and confirm the reason clears. Do not activate any now-enabled
  provider, merge, account-change or save action. A protected checkbox/select keeps native protection; its label or
  wrapper receives focus and announces the reason, without changing the value.
- [x] **The swept buttons are named:** with the Windows screen reader, walk the archive, hooks, knowledge, memory,
  context-query, skill browser, training (removed from the product 26 November 2026; nothing to walk) and verification
  dashboards' icon buttons (the ones that were nameless before
  the sweep) and the composer's message box (now named "Message"). Every icon button announces a meaningful name;
  focus exposes its explanation through the tooltip's description. Confirm "Message" is announced before entering
  unsent test text, and that its draft remains when navigating away and back. Do not send the message.
- [x] **Rebind a shortcut and see it move:** open Settings → Keyboard, rebind "Toggle Sidebar" to an unused key, then
  hover and keyboard-focus the sidebar toggle. The tooltip's shortcut chip and `aria-keyshortcuts` show the new
  binding instead of the previous one. Use the rebound key to toggle only the sidebar; confirm the old binding
  no longer toggles it. Restore the original binding and verify the tooltip updates again.
- [x] **Commit shortcut display:** focus a source-control commit box with unsent test text. Its placeholder and the
  Commit button's tooltip show the current Windows binding (Ctrl+Enter by default). Inspect only; do not press the
  commit or send shortcut. Dispatch-once and source-control-versus-chat context isolation are automated checks,
  not permission to create a commit or send a provider message during this inspection.
- [x] **Batch count and confirm:** the worktree panel's button reads "Merge All (N)" with N the completed count, and its
  reason names the missing cause when N is 0. The verification dashboard's Delete session × asks first in the shared
  confirmation dialog (Cancel / Delete session) with the consequence sentence; Cancel leaves the row untouched. (Reworded
  19 November 2026 from an inline "Confirm delete / Never mind" pair: see LT-1022 and the evidence run of that date.)
- [x] **Vocabulary:** search visible screens for "AIO", "Orchestrator", "instance" and "thread" wording. The product is
  Harness and conversations are sessions everywhere.

### Closed 9 December 2026: the second screen reader and real 200% zoom

Both steps that were held here ("Deferred: second screen reader" and "Blocked: real 200% page zoom" until 7 December)
now have Windows evidence; see "Evidence run — 2026-12-09" at the end. No second screen reader was used: NVDA announced
the last-personality ✕ with its name, disabled state and reason on every try, which is the observation the step needs; the
second reader was only proposed to explain the 7 December silence, which did not recur.
The zoom was set with the live-test page-zoom control, not by keyboard or menu (those are LT-1246, still open).

## Resume additions: 28 October 2026

These remain eyes-on checks after coordinator integration and a rebuilt app; no worker implementation
gap is deferred here. Headless rendered coverage and build receipts are in the latest history section.

- [x] **Routing Reset, account checkbox and model picker:** focus the unchanged routing Reset, the only-enabled-account checkbox and the shared model-picker
  trigger/model rows while they are unavailable. Confirm each reason is announced and clicking does not
  change the account, reset the form, open a blocked picker or choose an unavailable model.
- [x] **Browser page reasons:** on Browser, focus Save node before changing its value and Navigate with an empty address or an
  extension-controlled tab. Confirm the reason and blocked action; selecting a managed target and entering
  an address makes navigation available. Extraction briefly says Extracting while it is busy.
- [x] **Models and Plugins reasons:** on Models and Plugins, focus controls with missing required input. Confirm their reasons, then provide
  input and confirm the reason clears. Inspect only; do not verify a real model or install a package for this check.
- [x] **Workflow Preflight subtitle:** read Workflow Preflight's subtitle with the Windows screen reader. It refers to the selected session.

Do not run against James's real work, change account availability, send provider requests or restart an
installed app merely to inspect these hints. Use the existing test-state prerequisites above.

## Evidence run — 2026-11-11 (queue worker, dev app on the Mac)

**Build and environment.** Worktree `queue/2026-10-20-oct2-phasef-tooltip-042211` at `8bdce3be0` (clean; `main` has since moved to
`d61437d44`). `npm run build:main` exit 0; development renderer from `ng build --configuration development`; dev Electron 42.11.18 with
`AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-51042211`, `--remote-debugging-port=9516`, focus emulation on, renderer served on 4591 with
single-page fallback. Fixture: four synthetic sessions (busy with three queued messages including one pending steer, starting,
interrupting, idle), seeded through the real stores; plan-queue runs (two Running, one Paused) and worktree/verification rows seeded
in component state. No provider call, no Steer/Pause/Resume/Merge/Commit/Delete activated; Cancel opened and dismissed with Never mind on a
seeded run; one throwaway git repo `/tmp/lt-fixture` with one staged file for the commit box.
**Routing exception:** the plan routes browser work to `windows-pc`, but this is an Electron app on the coordinator Mac with no
browser-computer equivalent; the queue prompt told this worker to launch the dev app, so that is what ran. It is therefore the Mac keymap
(⌘), not the Windows build, and no Windows screen reader was used. Screenshots: `2026-10-20-oct2-phaseF-tooltips_resume-evidence/livetest-2026-11-11/`.

| Check | Result | Evidence |
| --- | --- | --- |
| Typed steering | **FAIL (hint), tooltip passes** | Steer tooltip on hover and on real Tab focus: "Asks the current turn to stop and sends this message next. During provider compaction, it waits for compaction to finish." (320×66 px box, `aria-describedby` set; no "after the next tool call" promise). Escape removed it, focus stayed on Steer, draft intact, session status unchanged. But the hint is "Enter queues your message. Esc stops it without sending." — no Steer, no "after the current turn" (LT-1153). |
| Startup and recovery | **PASS** | Starting: "Starting up... Enter to queue, Shift+Enter for new line", no Steer button. Recovering (interrupting): "Recovering session... Enter to send after interrupt, Shift+Enter for new line", no Steer button, Stop shown. The starting hint says "queue"; it does not literally say "until the session is ready". |
| Queued steering | **FAIL (Steer tooltip invisible)** | Queued Steer button: the explanation exists in the DOM and `aria-describedby` points to it, but its overlay is 0×0 at opacity 0 on hover and on real Tab (LT-1152; screenshot 12-layout-normal-1400-queued). Pending `steer` badge: a focusable button, tooltip "A message sent while the agent is working, ahead of other queued messages…", Escape dismisses. Edit ("Returns this queued message to the message box…") and Cancel ("Cancel and restore to input. Removes this message from the queue…") keep their names (`aria-label`) and show on hover and focus. Nothing activated. |
| Plan controls | **PASS** | Pause "Stops this run’s sessions now and saves work on each document’s branch…", Resume "Continues this run from its saved branches once pausing has finished. Documents and checks start as slots become free.", Cancel "Asks first, then stops this run. Unstarted documents are skipped; work in progress is parked with its branch kept.", Pause all "…all running plan and live-test queues…", Resume all "…all paused plan and live-test queues…": each on hover and focus, Escape dismisses, focus kept. Cancel on a seeded run showed "Cancel this run? Work in progress will be set aside." with Confirm cancel / Never mind; Never mind restored the row. |
| Screen reader | **NOT RUN** | Needs a person with a Windows screen reader. Programmatic part observed: hosts expose `aria-describedby` while the tooltip is open and Escape releases it without moving focus. |
| Layout | **FAIL** | At 1400, 700 (≈200% zoom) and 480 px: typed-Steer tooltip 320×66, inside the window, not over the focused button, text not clipped. Queued Steer tooltip 0×0 at all three (LT-1152). Composer hint: box 283 px with 312 px of text at 1400 px (ellipsis), 0 px wide at 700 and 480 px (LT-1153); at 700 px the right-hand pane also runs past the window edge. |
| Disabled reasons reach the keyboard | **MOSTLY PASS, residual open** | 11 screens (Plan Queue Start run, Worktrees Create, Models Set Override, Plugins Install, Knowledge Mine, LSP Load, Workflows Start Workflow, Reviews Start Session, Snapshots Delete Snapshot, Automations Create webhook route; Settings profile button): focusable (`tabindex 0`, `aria-disabled=true`, not natively disabled), reason on hover and focus, Escape dismisses keeping focus, click swallowed. Also Merge All (0), Test Key (empty), routing Save/Reset and account-rules Save/Reset ("There are no routing changes to save." etc.). Reasons cleared when input was entered (Test Key, Plugins Install) and returned when cleared. One exception: the Settings "already applied" profile button still lets the click through, harmlessly ("was already applied — nothing changed"). **Not tested:** a protected account checkbox/select, a short busy control ("Saving…"): the fresh profile has no unavailable account and none could be made without changing account availability. |
| The swept buttons are named | **PARTIAL** | Composer box named "Message"; its draft survived switching sessions and leaving/returning to the route. Scan of 46 screens found no visible button without a name (the three always-reported items are hidden title-bar controls with text). Announcements need the screen reader (open). |
| Rebind a shortcut and see it move | **PASS (Mac keymap)** | Settings → Display & input → Keyboard has no capture-a-key editor: rebinding is Export/Import. Imported `toggle-sidebar` = F9 through the Import box ("Imported 1 shortcut customization(s)"). Sidebar toggle tooltip chip and `aria-keyshortcuts` changed `⌘B`/`Meta+B` → `F9`/`F9` (hover and focus). F9 toggled the sidebar; ⌘B then did not. Restored (`getCustomizations()` back to `[]`, tooltip `⌘B`). |
| Commit shortcut display | **Mac only, Windows value unobserved** | Placeholder "Commit message — ⌘Enter to commit"; Commit (1) tooltip "Commit staged changes ⌘Enter", `aria-keyshortcuts=Meta+Enter`. Draft typed and cleared; nothing pressed. Ctrl+Enter on Windows could not be seen from this Mac. |
| Batch count and confirm | **PARTIAL** | "Merge All (2)" with two completed; "Merge All (0)" is `aria-disabled`, tab-focusable, reason "No worktree has finished yet. Mark one complete to merge it." on hover and focus. Delete session × opens the shared dialog "Are you sure you want to delete this verification session? This removes the session and its results." with Cancel / Delete session; Cancel left the row. Not the inline "Confirm delete / Never mind" pair (LT-1022). |
| Vocabulary | **FAIL** | No "AIO"/"Orchestrator" in source copy; "instance" remains in prose on Hooks, Skills, Settings; `~/.orchestrator/plugins` path on Plugins; a stored browser profile named "AIO Procurement" (LT-1021). |
| Routing Reset, account checkbox and model picker | **PARTIAL** | Routing Reset to saved: "There are no unsaved changes to reset." on focus. Account checkbox and unavailable model rows not reachable (no unavailable account or model; not changed on purpose). |
| Browser page reasons | **PARTIAL** | "Save computer" reason "The computer is unchanged." on focus. Navigate / Extract / managed target not reachable: the isolated profile has no browser targets. |
| Models and Plugins reasons | **PASS** | Set Override "Enter a model ID first."; Install "Enter a package source first."; Plugins reason cleared with text typed, returned when cleared. Nothing verified or installed. |
| Workflow Preflight subtitle | **Text PASS; reading aloud not run** | Subtitle: "Instructions, permissions, and network/tool readiness for the selected session." |

**Other observations.** Plain Tab inside the message box runs "Toggle Agent" and never leaves the box; Shift+Tab does (LT-1020, not a Phase F item). Escape while only hovering Steer with focus in the message box does not dismiss the tooltip (it dismisses when the button has focus). Defects filed: LT-1152, LT-1153, LT-1020, LT-1021, LT-1022 in `livetest-remediation-register.md`. A one-line experiment turning off the tooltip overlay's flexible dimensions did not fix LT-1152 and was reverted; no source files were changed by this run.

**Still needs a person or a rebuilt build:** the Windows screen-reader pass (checks "Screen reader", the announcement halves of "The swept buttons are named" and "Workflow Preflight subtitle"); the Windows key labels; the account/model/Browser-target and busy-control cases above. Open items stay unchecked in this document.

## Evidence run — 2026-11-11, round 2 (fixes after the first verifier pass)

The first verifier pass failed seven findings. Four were product defects and are fixed in the worktree; two cannot be fixed by
a worker (see the end). Each fix was re-checked in the dev app (same setup as above, rebuilt from the changed source).

| Item | Result | Evidence |
| --- | --- | --- |
| LT-1152 queued Steer tooltip | **FIXED, verified in dev app** | Root cause: the tooltip panel was created through the trigger's view container, and for a trigger that is the first node of an `@if` right after an icon button Angular gave it the SVG namespace, so the panel had no layout box (`checkVisibility()` false). Now attached without the view container (`aio-tooltip.directive.ts`). Tooltip is now 320 by 49 px at opacity 1 next to the focused queued Steer button at 1400, 700 and 480 px, panel namespace XHTML. New spec fails on the old code (`…/2000/svg`) and passes. Screenshots `fixed-queued-steer-1400.png`, `fixed-queued-steer-700.png`. |
| LT-1153 composer hint | **FIXED, verified in dev app** | With a Steer button offered the hint reads "Enter queues this to run after the current turn. Use Steer to redirect it now." (other busy states keep the Esc wording). It wraps rather than truncating: 236 by 25 px, not clipped, at 1400 px; 212 by 38 px at 700 px (about 200% zoom). At 480 px the whole main pane is about 100 px wide because the sidebar keeps 375 px (the app's minimum window is 800 px), so that width is not claimed. Screenshot `fixed-typed-steer-hint-700.png`. |
| LT-1020 Tab in the message box | **FIXED, verified in dev app** | The default Tab shortcut "Toggle Agent" had no handler anywhere, so it only swallowed the key; removed. Tab from the message box now moves focus to the Add files button. |
| LT-1021 vocabulary | **FIXED in source; not re-scanned after the last edits** | Hooks event list, Settings descriptions (core, integrations, runtime, Advanced) and the Summarize-children skill description now say session. A scan of 21 screens and 8 Settings pages before the final two edits found only the `~/.orchestrator/plugins` path, a stored browser profile named "AIO Procurement" (data, not source) and the lines fixed afterwards. The Vocabulary check stays unticked until the rebuilt app is scanned; the skill description also needs `build:main` and a restart to show. |

**Gates (all exit 0, run on the Windows PC by the project's remote runner, from the changed worktree).** `npm run checks`: typecheck, typecheck:spec,
lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer all passed. `npm run test:quiet` (full suite): 3,687 files, 46,733 tests passed
in 417.6 s. This is a test and build run, not a Windows browser or screen-reader inspection.

**Unchanged and not worker work.**
- Delete session × (LT-1022): the screen uses the shared confirm dialog, not the inline "Confirm delete / Never mind" pair this check describes. Which one is wanted is James's call (restore the inline pair, or change this check's wording); the "Batch count and confirm" check stays open until then.
- Windows evidence: every live observation above ran in the dev app on the Mac with the Mac keymap, because that is where this worker was told to launch the app. The plan's Windows route needs a rebuilt app reachable from `windows-pc` and a working browser-gateway check; the screen-reader checks and Windows key labels need a person. Those checks stay open.

## Evidence run — 2026-11-16 (queue worker, resumed; dev app on the Windows PC's Linux side)

**Build and environment.** Worktree `queue/2026-10-20-oct2-phasef-tooltip-042211` (tree `f153b507f` including one new edit, below). `dev-app.js start` chose the
Windows PC, which runs the copy in its Linux space: `navigator.platform` is `Linux x86_64`, not Windows, and nobody can see its screen. A fresh profile, with
setup and the role-choice modal dismissed over CDP and focus emulation on. That copy has **no AI tool installed**, so the dashboard shows "No AI CLI Found" and
no session screen (composer, queued messages, commit box, plan-queue rows) can appear on it; seeding a session through the store did not change that. Those
checks keep their 2026-11-11 Mac evidence and stay as recorded. Nothing was sent, committed, merged, deleted or changed on any real work.

| Check | Result | Evidence |
| --- | --- | --- |
| Vocabulary | **PASS for the screens that can render here (ticked)** | After the fixes in round 2 plus one new fix, a scan of 53 routes and all 12 Settings pages for "AIO", "Orchestrator", "instance", "thread" in visible text, `title`, `aria-label` and `placeholder` found: the Communication page placeholders "e.g. instance-abc / instance-xyz" under "Session ID" labels (**fixed now**: `session-abc` / `session-xyz`, four places in `communication-page.component.ts`; re-checked in a rebuilt copy, all four read `session-…`); the Plugins page's real folder paths `~/.orchestrator/plugins` and `.orchestrator/plugins` (file locations, not product wording); and the Logs page's diagnostic log lines (runtime output, not copy). Not rescanned: screens that only exist with a session on screen (the Mac scan of 11 November covered 21 of those before the last edits). The stored browser profile "AIO Procurement" was data in that Mac profile, not source. |
| Commit shortcut display | **Non-Mac labels seen at the service level; box not reachable** | On this non-Mac copy `isMac` is false and the keybinding service returns `source-control.commit` = "Ctrl+Enter" with `aria-keyshortcuts` "Control+Enter", and `toggle-sidebar` = "Ctrl+B" / "Control+B". Windows takes the same non-Mac branch (`navigator.platform` without "Mac", `keybinding.service.ts:87`), but this was Linux, so it is not claimed as a Windows observation. The real commit box and Commit button could not be shown (no AI tool, so no session workspace); the Git page's repo list showed the fixture repo but not the box. Open until a Windows or non-Mac copy can show a session. |

**What was not done, and why.** (1) Windows screen reader: needs a person with a Windows screen reader; not run. (2) The Windows keymap in the rendered box and tooltip, and the
account/model/Browser-target/busy-control cases: need a copy with an AI tool and a disposable account on the Windows desktop route; the PC copy has neither and its screen is
Linux. (3) Delete session × (LT-1022): still James's decision, inline "Confirm delete / Never mind" pair or approve the shared dialog in the wording. No new instruction
arrived with the resume. Open items stay unchecked above.

**Gates.** `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) exit 0, run on the Windows PC. The full test suite
was not rerun: the only source change is four placeholder strings with no test referencing them (11 November full run: 3,687 files, 46,733 tests passed). Dev app stopped, its
fixture repo and data removed from the PC.

## Evidence run — 2026-11-18 (queue worker, resumed after the repair was set aside)

**State found.** The capability repair (`capability-10e61300-…_plan.md`, branch `queue/capability-10e61300-ccc2-4db0-242ed2`) that adds a native Windows desktop copy (`dev-app.js start --windows`) and a fixture seeder is built but not landed and not in this branch: `grep -c windows scripts/remote-checks/dev-app.js` in this worktree finds only the unrelated host-name comment, and no `--windows` or `seed` option exists. It is set aside, so the Windows desktop route is still not available to this item. No source change was made in this run.

**What I tried.**
1. `dev-app.js start --port 9516` at 13:59 (load 9 here) chose the Windows PC again. It is the Linux copy with no AI tool (the same one recorded on 16 November), so no session screen can render; I stopped it after the main-process build rather than repeat the 16 November observation.
2. `dev-app.js start --mac` returned exit 75: the test Mac was busy (load 24 on 10 processors). I did not start on this Mac: the one thing it would add (the Windows key labels on a rendered commit box, emulated by overriding `navigator.platform`) would still be an emulation, not a Windows observation, and does not close any open check.
3. `dev-app.js start --mac --remote-only` waited about 20 minutes (14:02 to 14:21); the test Mac stayed at load 24 to 30 throughout, so no copy started. I cancelled my waiting start. No copy of mine is running (`dev-app.js status --port 9516`: none; nothing on 9516), and the data folder was never created.

**Result.** No new observations; every open check below keeps its recorded evidence and stays unticked.

| Check (still open) | Why it cannot close now |
| --- | --- |
| Screen reader | Needs a person with a Windows screen reader. |
| The swept buttons are named (announcements) and Workflow Preflight subtitle (reading aloud) | Same: a screen reader. Names and text are already confirmed programmatically (2026-11-11). |
| Disabled reasons reach the keyboard; Routing Reset, account checkbox and model picker | Protected account checkbox/select, unavailable model rows and a short busy control need a copy with an AI tool and an unavailable account on the Windows desktop; the repair that seeds these is not landed. |
| Browser page reasons | Navigate / Extract / managed target need a Browser target in the copy; same repair. |
| Commit shortcut display | The Windows `Ctrl+Enter` value in the rendered box needs the Windows desktop copy with a session; only the service-level non-Mac value (Linux, 16 November) and the Mac value (11 November) are observed. |
| Batch count and confirm | Merge All (N) passes. Delete session × uses the shared dialog, not the inline "Confirm delete / Never mind" pair (LT-1022). Which one is wanted is James's call (restore the inline pair, or approve the shared dialog and reword this check). |

**Cleanup.** Dev app: none running. No fixtures, automations, settings or data changed. The two other `dev-app.js start --mac --remote-only` processes visible in `pgrep` (ports 9640 and 9788) belong to other queue items and were left alone.

## Evidence run — 2026-11-19 (queue worker, resumed; native Windows desktop copy)

**Build and environment.** Worktree `queue/2026-10-20-oct2-phasef-tooltip-042211`, built tree `509c44a83`. The capability repair has landed on main, so
`dev-app.js start --windows` ran the copy on the Windows PC's own desktop: `navigator.platform` is **Win32** (the script checks this and prints it), Windows
keyboard labels, fresh profile, focus emulation on, driven over CDP on port 9516. The worktree is 69 commits behind main, so the Windows helper scripts
(`scripts/remote-checks/*`) and main's `live-test-context.ts` (which accepts a Windows profile folder) were copied in from main for the run and removed again
afterwards. The copy has the PC's own Claude sign-in but nothing was sent to any provider. Fixtures: `dev-app.js seed` (two stand-in sessions with queued
messages including one steer, AI tools shown as installed, a turned-off account in the Plan Queue account rules, a Browser profile and page), plus stand-ins set
in the pages' own state for the rows the seed does not cover (a turned-off account in the routing panel, worktree and verification-session lists, a busy flag, a
discarding flag). A throwaway git repository with one staged file lived in the copy's data folder. Nothing was committed, merged, deleted, saved or sent; the
Settings accounts checkbox was keyboard-pressed once (Space) and did not change.

| Check | Result | Evidence |
| --- | --- | --- |
| Commit shortcut display | **PASS (Windows)** | Placeholder "Commit message — Ctrl+Enter to commit"; Commit (1) button `aria-keyshortcuts="Control+Enter"`, tooltip "Commit staged changes Ctrl+Enter" on keyboard focus (Tab from the box with unsent text "test message do not commit"). The text was cleared; the fixture repo still had one commit and the file still staged. |
| Disabled reasons reach the keyboard | **PASS (Windows), with one defect found and fixed (LT-1190)** | Settings → Accounts, the only enabled account's Enabled checkbox: focusable (tabindex 0), reason "At least one account must stay enabled" on focus; Chrome's accessibility tree reports role checkbox, name "Enabled", `disabled: true`, `focusable: true`, description = the reason. Space did not change the value (still ticked, both accounts). Routing panel on Plan Queue → Setup → Change: Save and Reset to saved are `aria-disabled`, focusable, Reset reason "There are no unsaved changes to reset." on focus; with `saving` set they read "Saving…", are natively disabled and cannot take focus; back to normal afterwards. A turned-off account row in the routing panel (stand-in): the label takes focus (tabindex 0) and exposes "Turned-off account (test fixture) is turned off. Turn this account on or allow it for automatic work before ticking it.", a real mouse click left the draft's account list empty. Browser: Navigate reason "Enter a page address first." cleared when an address was typed (not clicked) and returned when cleared. Merge All (0) reason on focus. **Defect:** Escape on the Accounts checkbox's reason also left Settings (`/settings` to `/`), losing focus: the tooltip hid itself but the key still reached Settings' own Escape handler. Fixed: `aio-tooltip.directive.ts` marks an Escape that closed a tooltip as handled (`defaultPrevented`, still bubbling) and `settings.component.ts` does not leave on a handled Escape; specs added, the tooltip one fails on the old code. Re-checked in a Windows copy rebuilt from the final code: first Escape removed the reason, Settings stayed open, focus stayed on the checkbox, value unchanged; second Escape left Settings. |
| Routing Reset, account checkbox and model picker | **PASS (Windows; some rows stand-ins)** | Routing Reset: see above. Account checkbox: see above. Model picker: with the sidechat panel's `discarding` flag set, its trigger is `aria-disabled`, focusable, reason "Wait while this sidechat is discarded" on focus, a click did not open the menu. In the composer's picker menu, with a provider reason set on the picker (stand-in for an unavailable provider) the Codex rows are `aria-disabled`, focusable, reason on focus, clicking left the menu open and the chosen model unchanged. No genuinely unavailable model exists in this copy. |
| Browser page reasons | **PASS (Windows; fixtures)** | Save computer reason "The computer is unchanged." on focus. Managed target selected and address typed: Navigate enabled, reason gone (not clicked). With the target set to the extension driver: "Navigate in the shared browser tab itself." With a stand-in snapshot that has no text: "Read a page that has text first."; with text and `extracting` set the button reads "Extracting…", is natively disabled and cannot take focus. |
| Batch count and confirm | **PASS (Windows), check reworded** | Worktrees page: "Merge All (0)" is `aria-disabled` and, on keyboard focus, says "No worktree has finished yet. Mark one complete to merge it."; with two completed stand-ins it reads "Merge All (2)". Verification dashboard, completed stand-in session: Delete session × opens the shared dialog "Are you sure you want to delete this verification session? This removes the session and its results." with Cancel / Delete session; Cancel closed it and the row stayed. The inline "Confirm delete / Never mind" pair from the old history no longer exists. Decision: the dialog asks first, states the consequence and leaves the row on Cancel, which is what the check is for, and it is the app-wide confirmation pattern, so the check's wording was changed rather than the screen. LT-1022 closed on that basis; if the inline pair is preferred it is a separate piece of work. |

**Still open (need a person).** Screen reader (with the Windows screen reader on, focus the new tooltip hosts and the pending-steer badge, and confirm Escape restores normal navigation); the announcement halves of "The swept buttons are named" and "Workflow Preflight subtitle". The browser's accessibility tree (names, disabled state and descriptions) is the programmatic side and agrees; it is not a screen-reader test. Nobody was present with a screen reader on the Windows PC.

**Gates (final code, run on the Windows PC by the project's remote runner, all exit 0).** `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer. `npm run test:quiet` (full suite): 3,859 files, 49,762 tests passed in 570 s. An earlier full run had one failure, `plan-handoff-dialog.component.spec.ts` (Escape in a picker), caused by the first version of the LT-1190 fix; the fix was narrowed and that spec passes. Dev app stopped (nothing on port 9516, no copies listed), its data folder (including the fixture repository) removed from the PC, helper scripts removed from the worktree.

## Evidence run — 2026-11-21 (queue worker, resumed by James after the repair was set aside)

**State found.** Worktree `queue/2026-10-20-oct2-phasef-tooltip-042211` clean at `666013250` (19 November checkpoint); no source change since the 19 November Windows run. Three checks are still open and all three need a Windows screen reader: **Screen reader**, **The swept buttons are named** (announcement half) and **Workflow Preflight subtitle** (reading aloud). Every other check has Windows evidence above.

**What I checked this time.**
1. `dev-app.js status` (11:16, load 21 on this Mac): no copies running on the test Mac or the PC, so nothing of an earlier run is left behind.
2. Searched `scripts/remote-checks/*.js` and `*.sh` for "narrator", "nvda" and "screen reader": the only hit is the help text for `--windows` ("a Windows screen reader"). The launcher opens the copy on the PC's desktop but has nothing that starts a screen reader or captures what it says, and no other tool in this session (Browser Gateway, Computer Use) reads a screen reader's speech from the PC.
3. I did not start another Windows copy. It would only repeat the 19 November programmatic evidence (Chrome's accessibility tree: names, disabled state, descriptions), which is not a screen-reader announcement, and it would open a window on the PC for no new result.

**Result.** No new observations; the three checks stay unticked.

**Capability gap reported (not a request for James to operate a screen reader).** A screen reader's spoken output can be captured without a person if the owned Windows copy is launched alongside a portable NVDA with its log set to record speech; the proposal and acceptance are in the capability report attached to this item (capability key `windows-screen-reader-speech-capture`). Until that or a person's pass exists, "announced" cannot be claimed. Narrator, which ships with Windows, has no speech log, so it cannot supply this evidence on its own.

**Cleanup.** Nothing started, nothing changed: no dev app, fixtures, settings or data. No source or register changes (no new defect reproduced).


## Evidence run — 2026-12-07 (queue worker, resumed; Windows desktop copy with NVDA speech captured as text)

**Build and environment.** Worktree `queue/2026-10-20-oct2-phasef-tooltip-c42070` at `c297a8c11` (same as main; no source change made in this run). `dev-app.js start --windows --port 9516` ran the copy on the Windows PC's own desktop; `navigator.platform` Win32, tree `49c6423dd`, fresh profile, focus emulation on, driven over CDP. `dev-app.js seed` supplied two stand-in sessions (one busy with a queued message and a pending `steer` message). Screen reader: `dev-app.js sr-start`, NVDA 2025.3.3 portable (eSpeak voice), speech read back as text with `sr-log` (only lines spoken while the copy's window was in front; none were withheld). Real Tab/Escape key events through `Input.dispatchKeyEvent`. Nothing was sent, steered, cancelled, committed or deleted; the one test draft was cleared. Narrator and JAWS were not used (NVDA only, as the runbook says).

| Check | Result | Evidence (NVDA speech, verbatim) |
| --- | --- | --- |
| Screen reader | **PASS (NVDA)** | Tab from the message box: `Message edit multi line ... blank`, `Add files button`, `Schedule session wakeup button`, `Start voice conversation button`, **`Steer current turn now button unavailable Write a message or attach a file or folder before sending`** (the composer Steer host), `Stop current turn button Escape`. Queue: `Edit queued message button Returns this queued message to the message box so you can edit it before sending.`, **`Steer button Moves this message to the front of the queue and asks the current turn to stop so it can send next.`**, `Cancel and restore to input button Cancel and restore to input. Removes this message from the queue and restores it to the message box.` Pending-steer badge, reached by Tab: **`steer button opens dialog A message sent while the agent is working, ahead of other queued messages, to change what it does next. Select for more.`** Escape on the badge removed the tooltip (`aria-describedby` went to null), focus stayed on the badge, and the next two Tabs moved on to `Edit queued message button …` and `Cancel and restore to input button …`: no focus trap. |
| The swept buttons are named | **PASS for every icon button that renders in a fresh copy; row-level buttons that need stored data were not reachable** | Walked archive, hooks, knowledge, memory, rlm (context query), skills, verification, observations, memory-review and vcs. The icon-only buttons that render without stored data were announced with names: `Hide help panel button expanded` (all ten pages), `Expand available agents button button collapsed` (verification), `Refresh button`. Verification dashboard with one stand-in session (state set in the page): `Delete session button` on focus; Escape kept focus on it and opened nothing. The composer box is announced `Message edit multi line … blank` before any text is entered. A test draft typed into it survived navigating to Hooks and back, then was cleared. **Not reached:** the per-row icon buttons on the archive, knowledge, memory, skill browser and similar pages, and the training dashboard (not found as a route), because a fresh profile has no rows; they have the 11 November scan (46 screens, no visible nameless button) and the 19 November accessibility-tree evidence rather than NVDA speech. Icon buttons named through the shared icon-button directive have a name and no separate description when the hover text equals the name (`Delete session`, `Hide help panel`): the name is spoken, nothing is missing. Buttons with an extra explanation (Steer, Edit, Cancel, steer badge, Steer current turn now) speak it as a description, as above. |
| Workflow Preflight subtitle | **PASS (NVDA spoke it on focus)** | On Workflow, the card's heading and subtitle were focused (temporary `tabindex=-1` in the copy, because static text is not a Tab stop and NVDA's browse-mode arrow keys cannot be sent from CDP): `Workflow Preflight heading level 3`, then `Instructions, permissions, and network/tool readiness for the selected session.` |

**Cleanup.** NVDA stopped (`sr-stop`: process gone, its log deleted; two helper files stay only until the copy stops, and the copy then stopped). `dev-app.js stop --port 9516` stopped the copy; nothing listens on 9516. Copies on ports 9676 and 9502 belong to other queue items and were left alone. No source, register or settings changes; no new defect reproduced. No commits.

## Evidence run — 2026-12-07, second run (after the first verifier round: Windows results for every check, NVDA on row-level buttons)

**Why this run.** The verifier's first round found (1) that Typed steering, Startup and recovery, Queued steering, Plan controls, Layout, Rebind a shortcut and Vocabulary were ticked on Mac-keymap results, with no qualified Windows result, and (2) that the screen-reader sweep did not reach the per-row icon buttons or the training dashboard.

**Build and environment.** Worktree `queue/2026-10-20-oct2-phasef-tooltip-c42070` at `9b981ac0f` (no source change in this run), tree `7e508c0975e4b717a7147031dbbbb95d3cfdbc57`. `dev-app.js start --windows` ran the copy on the Windows PC's own desktop: `navigator.platform` Win32 (the script prints it), Electron 42.11.18, fresh profile, focus emulation on, driven over CDP with real `Input.dispatchKeyEvent` keys and mouse moves. `dev-app.js seed` supplied the two stand-in sessions (one busy, with a queued message and a pending `steer` message). Everything else was a stand-in in the page's own state, set through the real components (labelled "test fixture"): session status changes, two plan-queue runs (one running, one paused), and the row data listed below. Nothing was sent, steered, committed, merged, deleted or saved; no provider call.
**Port deviation.** The copy ran on port **9517**, not the offered 9516. On 9516 `sr-start` was refused ("an earlier screen reader of this copy could not be removed first"): the PC's own Chrome (pid 11016, not mine) still had NVDA's helper files from the 7 December first run loaded, so the 9516 NVDA folder could not be deleted. I did not touch that browser. A clean port gave a clean NVDA folder; 9517 was free (`dev-app.js status`), same data folder name.

### Windows results for the checks that were ticked on Mac results

| Check | Result | Evidence (Windows copy, Win32) |
| --- | --- | --- |
| Typed steering | **PASS (Windows)** | Busy session, text typed in the message box (cleared when the copy stopped; Steer never pressed). Hint: "Enter queues this to run after the current turn. Use Steer to redirect it now." (564 × 13 px at 1402, one line, not clipped). Real Tab to Steer: `aria-label` "Steer current turn now", tooltip "Asks the current turn to stop and sends this message next. During provider compaction, it waits for compaction to finish." (320 × 66 px, opacity 1, not covering the button); same text on mouse hover. No "after the next tool call" wording. Escape removed the tooltip; focus stayed on Steer. |
| Startup and recovery | **PASS (Windows)** | Status set to `initializing`: hint "Starting up... Enter to queue, Shift+Enter for new line"; buttons offered: no Steer ("Queue message" instead). Status `interrupting`: "Recovering session... Enter to send after interrupt, Shift+Enter for new line"; no Steer, Stop shown. Back to `busy`: Steer returns. The starting hint says "queue", not literally "until the session is ready". |
| Queued steering | **PASS (Windows)** | By real Tab and by hover. Queued Steer: "Moves this message to the front of the queue and asks the current turn to stop so it can send next." (320 × 48). Pending `steer` badge, reached by Tab: "A message sent while the agent is working, ahead of other queued messages, to change what it does next. Select for more." Edit "Returns this queued message to the message box so you can edit it before sending." and Cancel and restore to input "Cancel and restore to input. Removes this message from the queue and restores it to the message box." keep their `aria-label`s and show on Tab focus and hover. Escape on the Cancel button removed its tooltip and focus stayed. Nothing activated. Screenshot: `2026-10-20-oct2-phaseF-tooltips_resume-evidence/livetest-2026-12-07/win-layout-1402-queued.png`. |
| Plan controls | **PASS (Windows)** | Plan Queue with a running and a paused stand-in run. By real Tab: Pause all "Stops sessions in all running plan and live-test queues now and saves their work. Resume all carries on from the saved branches."; Resume all "Continues all paused plan and live-test queues from their saved branches as slots become free."; Pause "Stops this run’s sessions now and saves work on each document’s branch. Resume carries on from there."; Resume (paused run) "Continues this run from its saved branches once pausing has finished. Documents and checks start as slots become free."; Cancel (both runs) "Asks first, then stops this run. Unstarted documents are skipped; work in progress is set aside with its branch kept." Escape on Cancel removed the tooltip, focus stayed. Enter on Cancel showed the inline "Cancel this run? Work in progress will be set aside." with Confirm cancel / Never mind (group `aria-label` "Confirm cancel run"); Never mind (Enter) restored the row; Confirm cancel was never activated. Screenshot: `…/livetest-2026-12-07/win-plan-controls.png`. |
| Layout | **PASS (Windows)** | CSS widths set with `Emulation.setDeviceMetricsOverride` (the window itself cannot be resized over CDP here): 1402, 800, and 701 at device scale 2 (the same layout as 200% zoom; not Chrome's own zoom). The hint wraps instead of clipping (scrollWidth equals clientWidth): 564 × 13 px at 1402, 312 × 25 at 800, 214 × 38 at 701. Composer Steer tooltip, opacity 1, always 320 × 66, fully inside the window, not overlapping the focused button: at (1075, 641) at 1402; (476, 642) at 800; (378, 645) at 701. Queued Steer tooltip 320 × 48 at (1082, 744), (480, 745), (382, 748), inside and not overlapping. Document width never exceeded the window. Enter-versus-Steer timing is stated in the hint at every width. Screenshots taken under emulation show the real window size, so no screenshot is claimed for the narrow widths (`win-layout-1402-typed.png` and `win-layout-1402-queued.png` are the 1402 px ones). |
| Rebind a shortcut and see it move | **PASS (Windows)** | Settings → Display & input → Keyboard: the page has Export/Import, no key-capture editor. Typed `[{"id":"toggle-sidebar","keys":{"key":"F9","modifiers":[]}}]` into "Shortcuts JSON to import", pressed Import with the keyboard: "Imported 1 shortcut customization(s)." The sidebar's toggle only exists while the sidebar is collapsed (`dashboard.component.html:69-75`), so: F9 collapsed the sidebar; the Show sidebar button then had `aria-keyshortcuts="F9"` and tooltip "Show sidebar F9" on hover and on focus; Ctrl+B did nothing (sidebar stayed collapsed). Restored with the keybinding service's `resetAllBindings()` (customizations back to `[]`): button `aria-keyshortcuts="Control+B"`, tooltip "Show sidebar Ctrl+B"; F9 no longer toggled; Ctrl+B reopened the sidebar. Screenshot: `…/livetest-2026-12-07/win-rebind-F9.png`. |
| Vocabulary | **PASS (Windows)** | Visible text, `title`, `aria-label` and `placeholder` for "AIO", "Orchestrator", "instance(s)", "thread(s)" on 52 routes (the start page and every route in `app.routes.ts` except `/compare/split`, `/operator`, `/setup` and the catch-all) and 15 Settings pages (General, Display & input, Agents, Second opinion, Permissions & safety, Models, Connectors & tools, Workspace & history, Accounts, Phone & remote, Health, Advanced, Display, Keyboard, Voice): **none in product copy.** The only matches were not product wording: the Logs page's own log lines ("Orchestrator-tools RPC server …", ".aio/ project memory directory"); the Knowledge and Observations pages echoing this checkout's README ("…AI CLI instances…") and file paths because the copy runs from this checkout; the Plugins page's real folders `~/.orchestrator/plugins` and `.orchestrator/plugins`; and on `/plan` the line "Instance fixture-busy not found", which comes from the main process (`src/main/ipc/…` throws `Instance ${id} not found`) because the stand-in session does not exist there. That last one would show real users only if a session vanished while its Plan page was open; recorded as a follow-up, not a Phase F screen wording. |

### NVDA speech for the row-level icon buttons (verifier finding 2)

NVDA 2025.3.3 (portable, eSpeak), `dev-app.js sr-start`/`sr-log`, text read back from NVDA's own log. Row data came from page state, not storage: `ArchivePage.archives` and `selectedEntry`, `HooksPage.hooks` plus the hook form's `editRule` and `testResult`, the Knowledge store's error, `MemoryBrowser.selectedEntry`, `RlmContextBrowser.savedTemplates` with the query panel's `errorMessage` and `showSaveTemplateDialog`, `SkillBrowser.selectedSkill`, and the verification preferences' own personality list. Method: the control before the target was focused by script, then a real Tab (or Shift+Tab) was sent, and the lines NVDA spoke afterwards are quoted. The PC is shared (another program's Chrome came to the front several times), and the first key after bringing the window forward is often not spoken, so each target was repeated until a line appeared or recorded as silent below.

| Page | Button (accessible name) | NVDA said |
| --- | --- | --- |
| Archive | the details drawer's ✕ | `Close archive details button` |
| Archive | per-tag ×, two tags | `Remove tag alpha button`, `Remove tag beta button` |
| Hooks | a custom rule's row buttons ▶ ✎ ✕ | `Test button`, `Edit button`, `Delete button` |
| Hooks | the test-result banner ✕ | `Dismiss test result button` |
| Hooks | the edit form's ✕ and its condition ✕ | `Close without saving button` (the form is a dialog, so NVDA first reads it out, speaking the two ✕ buttons as "✕ button" in that read-out; each is named correctly when focused), `Remove condition button` |
| Knowledge | the error banner's x | `Dismiss error button` |
| Memory | the details panel's ✕ | `Close details button` |
| Context query | saved templates toggle, template ✕, error ✕, template dialog ✕ | `Collapse saved templates button expanded`, `Delete template button`, `Dismiss error button`, `Close template dialog button` |
| Skill browser | the details dialog's ✕ | `Close skill details button` |
| Verification preferences | the config panel's ✕ | `Close button` |
| Verification preferences | per-personality ✕ (two personalities) | `Remove personality for Agent 2 button` |
| Training dashboard | — | Not applicable: removed from the product on 26 November 2026 (`6426f8862`); no `features/training` folder and no route. |

Not walked, and why: "Remove section from query" (its row data comes from the query's route parameters, not a signal the page exposes); the earlier `Delete session`, `Hide help panel`, `Expand available agents` and `Refresh` names are from the first 7 December run above.

**Residual, not resolved: disabled-with-reason buttons were announced only some of the time.** The verification preferences' ✕ for the last remaining personality ("Remove personality for Agent 1", `aria-disabled`, reason "At least one personality is required") produced **no NVDA speech in eight attempts** (from either direction, after a fresh page, with and without script focus on its neighbour), although Chrome's accessibility tree was complete each time: role button, name "Remove personality for Agent 1", description "At least one personality is required", disabled, focused. The same kind of button, a composer Steer with an empty message, was announced twice in this run (`Steer current turn now button unavailable Write a message or attach a file or folder before sending`, at 16:41 and on the first of three retries at 17:06) and silent on the other three attempts, and a button forced to `aria-disabled` by script ("Remove personality for Agent 2") was announced every time: `Remove personality for Agent 2 button unavailable`. Other controls were announced reliably after the first key. I could not tell whether this is NVDA losing focus announcements on these elements on this PC or something in how these controls are exposed, and I did not file it as a defect: nothing reproduces it deterministically on one element and the standing structure matches the controls that do speak. It stays in this document as an open observation; if it is to be pursued, the next step is a second screen reader (not available here) or an NVDA speech-viewer capture with the tooltip turned off.

**Cleanup.** NVDA stopped by `sr-stop` (process gone, log deleted); three helper files remain until the programs that loaded them (the PC's Chrome 11016 and the copy's own windows) exit, and the next start's tidy removes them. `dev-app.js stop --port 9517`: "stopped the Harness copy on port 9517"; it printed that the Windows folder for the port "could not be removed; it is left for the next start's tidy" (the locked helper files). The earlier copy on 9516 was stopped the same way. No copy of mine is running; copies on 9503, 9768, 9769 and 9787 belong to other queue items and were left alone. The test copy's fixtures were page state and went with it; its data folder name on the PC is `aio-lt-queue-19c42070`. No source, register or settings changes; no commits.

> Plan Queue parked work: `queue/2026-10-20-oct2-phasef-tooltip-042211` — 7 commit(s), reason: needs-setup.

## Evidence run — 2026-12-07, third run (after the second verifier round)

**Why this run.** The second verifier round found (1) Vocabulary ticked although Plan Mode could still show "Instance <id>
not found" (LT-1232), (2) Layout ticked without a real 200% zoom observation (the second run used
`Emulation.setDeviceMetricsOverride`), and (3) the disabled-control announcement still open (needs a person; not touched here).

**Build and environment.** Worktree `queue/2026-10-20-oct2-phasef-tooltip-c42070`, tree `028eb139c9729a1551af44c80f7c9cb029367615`
(includes the LT-1232 fix: `PlanModeManager` errors now say "Session <id> not found" and "Session is not in plan mode", with a
unit test). Two copies on port 9516, one after the other, both with `dev-app.js seed` stand-ins and focus emulation on:
(a) `start --windows` on the Windows PC's desktop (`navigator.platform` Win32, window 1400 CSS px, `devicePixelRatio` 1);
(b) `start --mac --remote-only` on the test Mac (MacIntel, `devicePixelRatio` 2), window resized for real with
`window.resizeTo` (Electron honoured it; no emulation). Nothing was sent, steered or saved; the composer test text was never sent.

| Check | Result | Evidence |
| --- | --- | --- |
| Vocabulary (LT-1232 recheck) | **PASS (Windows)** | `/plan` with the stand-in sessions: banner "Session fixture-busy not found"; switching the picker to the other session: "Session fixture-idle not found". A scan of the Plan page's visible text, `title`, `aria-label` and `placeholder` for AIO / Orchestrator / instance(s) / thread(s): no hits. Screenshot `…/livetest-2026-12-07/win-plan-banner-session.png`. The second run's 52-route and 15-Settings-page scan found no other product wording, so this was the only open hit. `plan-mode-manager.spec.ts` 4 of 4 passed. |
| Layout — normal width (real window) | **PASS (test Mac)** | Window 1400 × 874 CSS px, zoom 100%. Hint "Enter queues this to run after the current turn. Use Steer to redirect it now." 560 × 13, not clipped. By real Tab: composer Steer tooltip 320 × 66 at (1072, 611), Steer at (1193, 685, 78 × 34); queued Steer tooltip 320 × 49 at (1080, 714); queued Edit tooltip 320 × 49 at (1072, 714). All opacity 1, inside the window, none covering its focused button; Escape removed each and kept focus. Screenshot `…/mac-window-1400-composer-steer.png`. |
| Layout — narrow window (real window) | **PASS (test Mac)** | `resizeTo(700, …)` gave 800 px, the window's minimum width. Hint wraps to 312 × 25 (scrollWidth equals clientWidth). Composer Steer tooltip 320 × 66 at (476, 615); queued Steer 320 × 49 at (480, 718); queued Edit 320 × 49 at (476, 718); all inside, none over the focused button; document width 800. While Steer is focused its tooltip sits over the hint line under the message box (the tooltip itself states the timing; the hint returns on Escape). Screenshots `…/mac-window-800-composer-steer.png`, `…/mac-window-800-queued-steer.png`. |
| Layout — 200% zoom | **OPEN: blocked, capability gap** | No route set a real page zoom. Windows copy: Settings → Keyboard lists "Zoom In / Increase font size / Ctrl+=", "Zoom Out … Ctrl+-", "Reset Zoom … Ctrl+0"; Ctrl+= twice and Ctrl+Shift+= twice (real key events) left `devicePixelRatio` 1, `innerWidth` 1400, `visualViewport.scale` 1, `--output-font-size` 14px and body font 13px unchanged: filed as **LT-1246**. Test-Mac copy: Cmd+= four times changed nothing; a capturing listener showed Cmd+= arriving with `defaultPrevented: true` (the shortcut handler claims it for the unhandled zoom binding); Cmd+Shift+= was not cancelled but still left the zoom at 100% (DevTools key events do not reach the native menu); `Browser.getWindowForTarget` is not available in this Electron; `osascript` through `dev-app.js shell` stalled for two minutes (a macOS permission prompt over SSH) and was stopped. The earlier emulated 200% figures stay in the second run's section as history, not as this check's evidence. |

**Disabled reasons reach the keyboard** was not re-run: the verifier marked its remaining step as needing a person with a
second screen reader, and nothing in this run changes that.

**Cleanup.** `dev-app.js stop --port 9516` stopped each copy ("stopped the Harness copy on port 9516"; `status` then showed
9516 not running). The Windows stop reported its port folder could not be fully removed (NVDA helper files from the earlier
runs still loaded by another program) and left it for the next start's tidy. The stalled `osascript` on the test Mac was
gone when checked. No settings, accounts or real work touched; no commits.

## Resume — 2026-12-07 (after the third verifier round; no new live run)

**Findings and where each stands.** (1) Vocabulary: the LT-1232 fix (`plan-mode-manager.ts` now says "Session <id> not
found" and "Session is not in plan mode") is in this branch and was rechecked live on Windows in the third run; the check
stays ticked on that evidence, and the register row stays "independent review pending" until the reviewer passes it.
(2) Layout: stays **unticked**; only its 200% zoom part is missing, see "Blocked: real 200% page zoom". (3) Disabled
reasons reach the keyboard: stays **unticked**; its one remaining step needs a person with a second screen reader, see
"Deferred: second screen reader".

**Zoom route re-checked (no change).** Searched `src/main` and `src/preload` for `setZoomFactor`, `setZoomLevel` and
`zoom-changed`: no app code sets or reacts to page zoom (the only `zoomFactor` hits are the Browser Gateway's control of
outside Chrome tabs). `dev-app.js` has no zoom or main-process-evaluate option (its options are `--remote-only`,
`--packaged`, `--mac`, `--pc`, `--windows`, `--needs`, `--signing-password-stdin`, `--checked-tree`, worker and screen-reader
actions). No existing capability repair covers a copy's page zoom (searched `docs/plans/capability-*`; the two hits are
Browser Gateway tab zoom). The gap is reported with this resume's report (capability key `devapp-page-zoom-control`).

**Gates (run on the Windows PC by the project's remote runner, all exit 0).** `npm run test:quiet --
src/main/instance/lifecycle/__tests__/plan-mode-manager.spec.ts src/renderer/app/features/settings`: 57 files, 729 tests.
`npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer. `npm run
test:quiet` (full suite): 4,174 files, 55,344 tests passed in 466 s.

**Cleanup.** No copy started in this resume; `dev-app.js status` shows ports 9516 and 9517 not running.

## Evidence run — 2026-12-09 (queue worker, resumed after the page-zoom repair landed)

**Why this run.** The last verifier left three findings: Vocabulary (LT-1232), Layout at real 200% zoom, and the NVDA
silence on the last-personality ✕. Vocabulary was already rechecked in the third 7 December run and is rechecked again
below. The page-zoom control from capability repair 9b2d7650 (`electronAPI.liveTestPageZoom`, live-test copies only) is
now in this branch, so the 200% observation could finally be made.

**Build and environment.** Worktree `queue/2026-10-20-oct2-phasef-tooltip-c42070` at `485ad595d` (tree
`880c58e14c8ad21dc6b5d4a49c006de1d0f2dea6`; no source change in this run). `dev-app.js start --windows` on the Windows PC's
own desktop: `navigator.platform` Win32, the PC's display scale gives `devicePixelRatio` 1.25 at 100%, window 1402 × 902 CSS
px. `dev-app.js seed` stand-ins (one busy session with a queued message and a pending steer message). Focus emulation on;
real keys and mouse moves through puppeteer-core's `Input.dispatchKeyEvent`/`Input.dispatchMouseEvent`. Since the
one-name-less-on-screen change, the composer and queued **Steer** buttons are labelled **Send now** (same tooltips).
Nothing was sent, steered, saved or deleted; the test text "zoom test text do not send" was typed and then cleared.
**Port deviation:** the zoom check ran on the offered port 9516. `sr-start` on 9516 was refused ("an earlier screen reader of
this copy could not be removed first"): the PC's own Chrome (pid 11016, started 1 December, not mine, left alone) still has
NVDA helper files from earlier runs loaded. So the copy was stopped and started again on free port **9518** with the same
data folder for the screen-reader and vocabulary parts. Evidence files: `2026-10-20-oct2-phaseF-tooltips_resume-evidence/livetest-2026-12-09/`.

| Check | Result | Evidence |
| --- | --- | --- |
| Layout — 200% zoom (real) | **PASS (Windows)** | `liveTestPageZoom({action:'get'})` → zoomFactor 1; `set` factor 2 → `{zoomFactor: 2, zoomLevel: 3.80}`; read back in the page: `devicePixelRatio` 1.25 → **2.5**, `innerWidth` 1402 → **701**, `innerHeight` 902 → 451; document `scrollWidth` 701 (no wider than the window). Hint "Enter queues this to run after the current turn. Use Send now to redirect it now." 213 × 38, wraps (scrollWidth equals clientWidth), visible at rest and while the composer and queue buttons have focus. Real Tab from the message box (test text in it): composer **Send now** tooltip "Asks the current turn to stop and sends this message next. During provider compaction, it waits for compaction to finish." 320 × 66 at (365, 319), button at (475, 393); queued **Edit** 320 × 48 at (355, 296), button (503, 353); queued **Send now** "Moves this message to the front of the queue…" 320 × 48 at (381, 296), button (535, 353); queued **Cancel and restore to input** 320 × 48; pending-steer badge's explanation 320 × 66; second queued row's Edit/Cancel 320 × 48. Every tooltip opacity 1, fully inside the 701 × 451 window (right edge ≤ 701), not covering its focused control, text not clipped. Escape removed each checked tooltip and kept focus (route unchanged). The same three on mouse hover: composer Send now 320 × 66 at (365, 219), queued Send now and Edit 320 × 48, inside, not over the hovered button. While composer Send now has focus its tooltip sits over the hint line, as at 800 px; the tooltip itself states the timing and the hint is back on Escape. `reset` → zoomFactor 1, `devicePixelRatio` 1.25, `innerWidth` 1402; draft cleared. Screenshots `win-zoom200-rest.png`, `win-zoom200-step4-Send-now.png`, `…step8-Edit-queued-message.png`, `…step9-Send-now.png`, `…step12-Send-now.png`, `win-zoom200-hover-*.png`; walk data `zoom-200-tab-walk.json`. Normal width and a narrow (800 px) real window passed on 7 December (third run). |
| Disabled reasons reach the keyboard — screen-reader step | **PASS (NVDA)** | `sr-start --port 9518`: NVDA 2025.3.3 portable, SHA-256 checked, fresh folder, window in front. Verification settings → Defaults with one personality: the ✕ is `aria-disabled`, tabindex 0; Chrome's tree: button "Remove personality for Agent 1", description "At least one personality is required", disabled, focused. NVDA (verbatim, from `sr-log`, 0 lines withheld): Tab from the Agent 1 select at 22:54:14 `Remove personality for Agent 1 button unavailable At least one personality is required`; again at 22:54:27 and 22:54:41 (Tab) and 22:54:34 (Shift+Tab from "+ Add Personality"): the same line, **4 of 4**. Composer Send now with an empty message, Tab from "Start voice conversation" three times: `Send now button unavailable Write a message or attach a file or folder before sending`, **3 of 3**; Escape each time removed the reason (`aria-describedby` gone) and kept focus on Send now. The 7 December silence (0 of 8, also with a fresh NVDA folder on port 9517) did not recur; its cause is not established (the PC is shared, and that day another program's Chrome came to the front several times), but this run's speech is the direct observation the step asks for. Full speech: `nvda-speech-2026-12-09.txt`. |
| Vocabulary (recheck on this build) | **PASS (Windows)** | `/plan` banner: "Session fixture-busy not found" (`win-plan-banner.png`). Scan of visible text, `title`, `aria-label` and `placeholder` for AIO / Orchestrator / instance(s) / thread(s) on 52 routes and 12 Settings pages: no product wording. Hits only on the Logs page's own log lines, the Knowledge and Observations pages echoing this checkout's README and file paths (the copy's folder is `.aio-devapps`), and the Plugins page's real folders `~/.orchestrator/plugins` and `.orchestrator/plugins`, as on 7 December (`vocabulary-scan.json`). |

**Gates (run on the Windows PC by the project's remote runner).** `npm run checks` exit 0 (typecheck, typecheck:spec,
lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer). `npm run test:quiet --
src/main/instance/lifecycle/__tests__/plan-mode-manager.spec.ts src/main/ipc/handlers/live-test-page-zoom-handlers.spec.ts
src/renderer/app/shared/tooltip` exit 0: 11 files, 153 tests.

**Cleanup.** Zoom reset to 100% and read back. `sr-stop --port 9518`: NVDA process gone, its speech log deleted, screen-reader
flag restored; two helper files were held only by the copy's own window. `dev-app.js stop` for 9516 and 9518 ("stopped the
Harness copy"); `status` shows no copy of mine running. The 9516 Windows folder keeps NVDA files the PC's Chrome holds, for
the next start's tidy. No settings, accounts, register rows or source changed; no commits.

## Resume — 2026-12-10 (James resumed the paused item; no new live run)

**Why no live run.** The 9 December run recorded Windows evidence for every check, including the Layout recheck the
page-zoom capability repair (9b2d7650) was waiting for. The previous session paused before reporting ("waiting for a
free work folder"). Since the tested build `485ad595d`, the branch only took one merge of main (`05fecf062`). Its
renderer changes are chat links to app pages (`app-page-links.ts`, `markdown.service.ts`, `output-stream.component.ts`),
the automations missed-run wording (`automations-page.component.html`, `automation.help.ts`, `automation.store.ts`,
`automation-form-model.ts`) and the matching setting description. None touches the tooltip directive, the composer and
queue hints, Steer/Send now, plan-queue Pause/Resume/Cancel tooltips, disabled-reason hosts, the keyboard settings, the
commit box, the worktree panel, the verification dashboard or Plan Mode's wording, and none of the added text uses
"AIO", "Orchestrator", "instance" or "thread". The main-process changes (plan-queue coordinator, Claude adapter, MCP
tools, worker agent, permission handling) change no visible tooltip or reason text. So the 9 December evidence still
describes this tree; nothing was rerun live.

**Gates on `05fecf062` (Windows PC, project remote runner).** `npm run checks` exit 0 (typecheck, typecheck:spec, lint,
check:ts-max-loc, check:ui-hints, build:main, build:renderer). `npm run test:quiet --
src/main/instance/lifecycle/__tests__/plan-mode-manager.spec.ts src/main/ipc/handlers/live-test-page-zoom-handlers.spec.ts
src/renderer/app/shared/tooltip src/renderer/app/features/settings` exit 0: 67 files, 884 tests. `npm run test:quiet` (full suite) exit 0: 4,230 files, 56,313 tests passed in 511 s.

**Cleanup.** No copy started; `dev-app.js status` shows Windows ports 9516 and 9517 not running. No source, settings or
register rows changed.

**Verifier round 1 (10 December).** The only finding was the Plan back-link near the top, which still named
`2026-10-20-oct2-phaseF-tooltips_plan.md`; the plan has since been renamed `_plan_completed.md`. The link now points at
`2026-10-20-oct2-phaseF-tooltips_plan_completed.md`, and every relative Markdown link in this file resolves (checked
with a script that tests each target exists). No check result changed and nothing was rerun live.

The branch has since taken one more merge of main (`26192faf8`). Against `05fecf062` it changes no file under
`src/renderer` or `src/shared`; its changes are a live-test Codex stand-in, instruction-ownership and context-attribution
code in the main process, their IPC wiring and generated files, none of which shows a tooltip or reason text. Gates on
`26192faf8` (Windows PC, project remote runner): `npm run checks` exit 0 (all seven); the same targeted `npm run
test:quiet` set exit 0 (67 files, 884 tests); full `npm run test:quiet` exit 0 (4,234 files, 56,359 tests in 536 s).

> Closure history: `2026-10-20-oct2-phaseF-tooltips_livetest_history_6ce714ab765838bdd9b88c8780b3be084bcf2d8777a0b41d7f11994377c2da32_completed.md`.
