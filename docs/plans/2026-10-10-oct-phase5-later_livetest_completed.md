# October Phase 5: live validation of the implemented subset

**Closed on 18 December 2026.** Every check passed or was closed by James below. Status lines further down are history.

## James's decisions, 18 December 2026

- Check 1b's Copilot part is **not completed, won't complete**. The Antigravity part passed.
- Check 9's Plan Queue worker step on the Windows PC is **not completed, won't complete**. It passed on the test Mac copy.

These no longer stop this document from closing. Don't ask James for them again, and don't start a repair for them.

**Status:** open. Updated 16 December 2026 (queue item 101178, resumed, next pass, verifier round 2; sixth merge of `main` resolved the same day, see the last merge note). Ticked: 1a, 1c, 3 to 8, 10, 11 to 19. Still open, both needing an account signed in on a test copy (an identity step): 1b's Copilot part (a GitHub Copilot account signed in to Copilot; the Antigravity part passes; the Gemini part was dropped by James on 20 November 2026) and 9's Plan Queue worker case on the Windows PC (a Claude account signed in on the PC copy; the case passed on the test Mac on 10 December). Check 10 item 6 (Cmd+Z on the Mac) was dropped by James on 13 December 2026. This pass fixed the LT-1361 gap the verifier found (an early resume cleared a spent all-models week's saved limit on a reply that showed only the five-hour window) and refreshed the generated architecture inventory; see "Evidence run — 2026-12-16 (queue item 101178, resumed, next pass, verifier round 2)". Earlier rounds are in the dated sections below; the deferred checks are in "Deferred live checks" at the end.

**Implementation plan:** [2026-10-10-oct-phase5-later_plan.md](2026-10-10-oct-phase5-later_plan.md).

**Prerequisites:** coordinator integration of the queue worktree, rebuilt main/preload/renderer and bundled `aio-mcp`, then restart the validation app. Use a disposable validation profile and disposable provider sessions; use the rebuilt Windows instance for screen checks. Restore every changed setting afterwards. Provider checks require the relevant installed/authenticated CLI; use documented credential discovery and secure credential-fill routes if authentication is needed. No secret values belong in evidence.

**Routing:** preflight the AIO Browser Gateway and explicitly target `windows-pc`. Do not launch or drive a Mac browser/desktop window. If Windows preflight fails, record the result and stop that screen check; James must choose Mac, wait or skip. The final Cmd+Z check is Mac-only and remains pending until James explicitly authorises Mac use for that check. No current Mac authorisation exists.

**Remediation flow:** read [the campaign runbook](livetest-campaign-runbook.md) before execution. A reproduced product defect requires a new `LT-NNN` index row and full section in [the remediation register](livetest-remediation-register.md), with a matching implementation-status section in `2026-07-19-livetest-failure-remediation-followup_plan.md` (use the actual current lifecycle filename). Keep dated per-check evidence here. Current browser routing and `npm run typecheck:spec` instructions override older fallback/bare-tsc guidance in that runbook.

**Why these checks remain:** this worker changed and compiled an isolated Mac queue checkout. The existing Windows app has not received this worktree's compiled main/preload/renderer. Browser health preflight was successful, but is not evidence of the changed UI or provider tool behaviour. Agent-runnable logic and component/DOM assertions were exercised in focused tests; this document covers the specified rebuilt-app/provider/real-keyboard observations only. It does not defer missing implementation.

**Implementation update (30 October 2026):** all 17 active steps are now implemented in the assigned queue checkout, including the single status dock and its registry/overflow guard. Phase 3 still owns relocating Workboard snooze state into its eventual root store; this checkout retains the real Workboard store and its public Undo/clear delegates. No parallel root store was invented. The compact-preview tip is gated by the actual preview control. Gemini now receives the orchestrator tool bridge, so a local Gemini restart may carry the recovery pointer; Antigravity and remote sessions must not.

**Current implementation and acceptance:** the assigned base now contains the single status dock and its registry,
overflow and focus rules. Step 16's automated guard and the whole-plan independent review belong to the implementation
plan's verification, not a missing-strip deferral. Step 10's snooze-state relocation remains Phase 3's own migration;
the compact-preview tip is gated by its actual preview control. All checks below remain pending until their rebuilt-app
or provider observations run. The earlier statement that Gemini has no tools is superseded by the current base's
Gemini bridge; Antigravity and remote sessions remain excluded from recovery pointers.

For each numbered check, record the app build/revision, instance/provider, settings before/after, actions, observed result and redacted evidence path. A failed expectation stays unchecked. Do not rename this document `_livetest_completed.md` until every applicable check passes.

## 1a. The `read_session` tool (M)

- [x] Live check 1.

**Live checks:**
- Rebuilt app, with "Cross-session messaging" switched on: in a Claude session and a Codex session in the same folder as
  a third session, ask "what did the session called <its exact title> decide about X?" and confirm each finds
  `read_session` through tool search and reads by title, without a paste. Switch it off and repeat: the reply is refused
  and names the switch. Afterwards read the audit rows (a read-only query, `?mode=ro`) and confirm one per call.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## 1b. After "Compact now", the recovery pointer (XS)

- [x] **Not completed, won't complete (James, 18 December 2026); not a pass.** Live check 1b. (Antigravity part passes on the Windows PC; Gemini part dropped per James, 20 November 2026; Copilot part needs a signed-in Copilot.)

> Settled by James on 18 December 2026 (was asked 2026-12-13): a GitHub Copilot account signed in to Copilot on a test computer's dev copy (the Windows PC copy and the test Mac copy both report "Copilot isn't signed in"). Signing an account in is an identity step, and the owner cancelled the queue's repair for it.

**Live checks:**
- Rebuilt app: run "Compact now" on a real **Copilot** session, then ask for an exact
  detail that the summary dropped, for example an error string from early on. Confirm the agent calls `read_session`
  with `{"session": "self", "from": "before-last-compaction"}` and quotes the dropped detail. Repeat with a local
  Gemini session whose tool bridge is available, including the recovery block and actual read. Confirm an Antigravity
  or remote session's Compact-now package carries no `<context_recovery>` block and no look-up sentence.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## 1c. The `@session` chip (S-M; renderer only, after 1a)

- [x] Live check 2.

**Live checks:**
- Rebuilt app: type `@session:` in the composer, pick a session from another project, send, and confirm the agent can
  now read it.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 3. C13.4: Hide the two scaffolding pages (XS)

- [x] Live check 3.

**Live checks (rebuilt app, Windows PC):**
1. Open the Control Center menu (the 52-link list) and confirm neither "Training Data" nor "Session Messaging" is listed.
2. Open the Tools & Views panel on the dashboard and confirm neither page is listed there either.
3. Go directly to `/training` and then `/communication` (type the address, or use a saved link) and confirm each page
   still opens and shows its normal content.

**Expected observable result:** steps 1 and 2 show no Training Data or Session Messaging entry; step 3 opens both pages. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** no settings change needed. Prerequisite: a rebuilt app on the Windows PC. Not run here because it needs the rebuilt app and a real screen; the registry spec covers only the menu and panel data, not the rendered pages.

## Step 4. C13.1: Honest search wording, then one "Find session" finder (XS for wording; S-M for the finder)

- [x] Live check 4.

**Live checks (Windows PC):**
- Press Ctrl+O, type a word from an old thread's first message, press Enter, and confirm it opens. Click the rail Search
  button and confirm the same finder appears.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 5. C13.9: A placeholder when the model thinks quietly (S)

- [x] Live check 5. (Windows PC, 7 December resume round 4: the 79-second notice arrived and the line stayed "Working quietly". See the last evidence section.)

**Live checks (Windows PC):**
- Rebuild and restart the app first: the 10 Nov run failed because the row showed "Agent active" and the ten-second clock
  counted status updates; both are fixed in the 13 Nov change, and this check has not run against it.
- Ask Claude (Opus, effort max) a question that needs long thought and no tools. Watch the line under the conversation.
  Expected: "Working" for the first ten seconds, then "Working quietly" with the running time beside it, and it stays
  "Working quietly" for the rest of the silent stretch (never "Agent active").
- Hover or Tab onto "Working quietly". Expected: "This provider shares its thinking only when a step finishes. Harness
  shows how long it has been working."
- When the first words or a tool step arrive, the line changes to that text; after the turn ends the row disappears.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 6. C13.8: Tool-server cost hint in the MCP settings (S)

- [x] Live check 6.

**Live checks (Windows PC):**
- Open Settings, MCP servers, with at least two servers connected (one with several tools) and one disconnected.
- Before the tool list loads the chip may briefly read "Tool cost not available yet". After it loads, each connected card
  shows "N tools · up to about X.Xk tokens a message" ("1 tool" for a single tool); the disconnected card shows
  "Connect to see the tool cost".
- Hover or Tab to the chip: the text says providers that send every tool add up to this many tokens, that Claude normally
  loads tools only when needed, and gives a names-only figure ("about N tokens.").

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 7. C12B: One Harness confirm box for the 23 grey pop-ups (M)

- [x] Live check 7. (Windows PC: all 23 boxes and the backdrop, focus-outside, Ctrl+Z, Enter and Escape test on 13 December 2026, verifier round 2.)

**Live checks (Windows PC; Mac items need James's OK first):**
- Open each of the three batches of boxes once. Confirm Esc cancels, Enter works as designed, Tab stays inside the box,
  and focus returns to the button that opened it. Include the YOLO box and "Reset all settings" (cancel only; do not
  confirm destructive steps).
- With a dangerous confirmation open and Cancel focused, click the backdrop, then press Escape. The click must not
  confirm or dismiss it, and Escape must cancel and restore focus. Repeat with focus deliberately moved outside the
  dialog: Enter must not confirm, Ctrl+Z must not undo a background action, and Escape must still cancel. The
  component regressions cover explicit focus loss and backdrop default prevention; they do not reproduce Chromium's
  native pointer-focus behavior. This observation requires the rebuilt Windows renderer and remains unrun.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 8. C13.2: "Ask other models about this reply" (S)

- [x] Live check 8.

**Live checks (Windows PC):**
- Right-click a reply, choose the item, confirm the box content, edit it and send to one provider.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 9. C13.7: Claude's task list in chats, as a setting (S)

- [x] **Not completed, won't complete (James, 18 December 2026); not a pass.** Live check 9. (Chat and loop halves pass on the Windows PC; the plan-queue worker step passes on the test Mac copy after the LT-1247 fix, see resume round 6, but has not run on the Windows PC.)

> Settled by James on 18 December 2026 (was asked 2026-12-13): a Claude account signed in to the Claude CLI on the Windows PC's test copy, so a Plan Queue worker can start there. The copy reports "Claude isn't signed in" and "No enabled Claude account is signed in"; signing an account in is an identity step.

**Live checks (Windows PC):**
- Turn the setting on; start a Claude chat; ask "Plan three small steps, then do them"; confirm the task-tool calls in the
  transcript (the installed Claude CLI uses `TaskCreate`/`TaskUpdate`; older builds use `TodoWrite`) and the task panel above the
  conversation filling ("Tasks 3 of 3 done").
- In a plan-queue worker session, run `echo $CLAUDE_CODE_ENABLE_TODO_TOOLS` through the session's shell tool and confirm
  it is empty. Then start a loop from a chat that was started with the setting on, and confirm the loop's turns can call
  the task tool (expected).

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 10. C12A: Undo instead of "Are you sure?" for things you can take back (M)

- [x] Live check 10. (Items 1 to 5 pass on the Windows PC; item 6 is not completed and won't be: James dropped it on 13 December 2026.)

> Passed (2026-12-14): items 1 to 5 pass on the Windows PC (items 1, 2 and 4 rerun on the current Windows copy on 13 December 2026, verifier round 2; items 3 and 5 in the 7 December Windows run, line "10 | Items 1 to 5 PASS"). Item 6 was dropped by James on 13 December 2026, so nothing in this check is left to run.

**Live checks (Windows PC; Mac items need James's OK first):**
1. Archive a thread from the row button, press Ctrl+Z with the cursor on the thread list, and confirm it returns in place.
   Repeat from the context menu. Remove a project and Undo.
2. Type in the message box, press Ctrl+Z, and confirm only the typing is undone and no toast appears.
3. Snooze a Workboard card, click "Show", and confirm it returns; snooze again and press Undo within 5 s.
4. Discard a new-session draft that has files and a folder, Undo, and confirm all return.
5. Check Ctrl+Z in the terminal drawer: it must still undo typing there.
6. Not completed, won't complete (James, 13 December 2026: "ignore these tests"). Was: Mac only, Cmd+Z with nothing focused reaches the app despite
   the Edit menu; Cmd+Z in the message box still undoes typing.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 11. C13.3: Names and cents; raw values behind "Details" (M)

- [x] Live check 11. (Windows PC, 7 December resume round 4.)

**Live checks (Windows PC):**
- Open a session with a recent reply, the Local AI page and the Browser page. Confirm names and cents, and that Details
  opens with a working Copy.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 12. C13.5: Child sessions say where you are (S-M)

- [x] Live check 12.

**Live checks (Windows PC):**
- Start a session that spawns helpers, open the third helper, use Previous and Next, then Parent.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## 13a. One "New session" button (S)

- [x] Live check 13.

**Live checks (Windows PC):**
- Open the New session menu and start a Quick chat.
- Open the menu with its caret and click the same caret again: it must close. Reopen, press Escape, reopen and click
  outside, then reopen and choose Quick chat. Each close must leave the menu closed; Quick chat must start once.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## 13b. Show the task list once (S)

- [x] Live check 14. (Windows PC, 7 December resume round 4, after the LT-1236 and LT-1241 fixes.)

**Live checks (Windows PC):**
- Start a task list in a Codex session and confirm it appears once. Make it longer than five tasks and confirm the
  running task is visible and "N more" opens the full list.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## 13c. One hint line under the message box (S)

- [x] Live check 15.

**Live checks (Windows PC):**
- Trigger busy, compacting and idle states and read the hint line.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 14. C13.10: The memory page in plain words (S-M)

- [x] Live check 16.

**Live checks (Windows PC):**
- Open the memory page, read every label, hover three controls, remove a note and press Undo.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 15. C13.11: Answer a findings table by ticking rows (M)

- [x] Live check 17.

**Live checks (Windows PC):**
- Ask an agent for findings as a table with a `#` column; tick two rows; add; confirm the text; send it and check the
  agent understands.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.

## Step 17. D11: One quiet tip while you wait (M)

- [x] Live check 18. (Windows PC: item 1 on 7 December and again on 14 December with a 94 s task, see "Evidence run — 2026-12-14 (queue item 101178, verifier round 1)"; items 2 to 5 in resume round 4.)

**Live checks (Windows PC):**
1. Start a session on a task that takes more than a minute. At 30 s confirm a single muted tip, and that its shortcut
   matches Settings, Keyboard.
2. Type a letter in the message box: the tip disappears and does not come back during that turn.
3. Open a side chat using its shortcut, then run another long task: the side-chat tip is not shown.
4. Run three long tasks in a row: at most two tips in total, never the same one twice running.
5. Turn the Settings switch off and confirm no tip appears.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker.


## Status-dock Escape focus after a cold Review (C13.12 strip; verifier finding 23 Oct)

- [x] Live check 19.

**Live checks (Windows PC, real keyboard):**
1. Open a session with no helper agents, no checkpoints and no review results, so the status strip above the
   message box is empty. Press Ctrl+Shift+V to open the Review workbench, then press Escape. Press Tab (and
   Shift+Tab) and confirm keyboard focus continues from the status-strip area above the message box, not from
   the top of the window (which is what happens when focus falls to the document after the strip unmounts).
2. Repeat with the message box disabled (an emergency context warning disables it, or use a respawning
   session): Escape from the cold Review workbench must still keep focus above the message box — never drop
   it. This is the exact scenario a verifier found dropping focus to the page body before the focus-anchor fix.
3. With one Review result present (so a Review chip stays after closing): Escape returns focus to the Review
   chip itself, as before.

**Expected observable result:** every confirmation, wording, state transition and provider action explicitly described above occurs in the rebuilt app. A source file, component unit test or Browser Gateway health result alone does not close this check.

**Flags/settings and deferral:** use the settings stated in this check, retain originals and restore them. The rebuilt app/restarted provider and Windows screen or real-keyboard boundary are prerequisites; no action below has been run against that rebuilt app in this worker. The automated real-browser guard (`session-status-dock-focus.e2e.spec.ts`, slow tier) already pins the stylesheet/focus semantics in Chrome on windows-pc and CI; this check covers the rebuilt Electron app's own renderer and real keyboard only.

## Evidence run — 2026-10-27 (assigned checkout lacks the implementation)

**Outcome: 0 of 20 live checks verified; all remain open.** These are checkout/runtime prerequisites, not twenty reproduced product defects and not twenty requests for James. No provider action or acceptance scenario below ran. This section records the attempted preflight and each check's exact remaining work; it does not convert source inspection into live evidence.

**Checkout and evidence.** Worker checkout: `/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-10-oct-phase5-later-91deee`, branch `queue/2026-10-10-oct-phase5-later-91deee`, HEAD `7c8922a37c5b26d7fe6fa0eefaf00c6f3f241b87`. Evidence directory: `_scratch/phase5-evidence/` in that checkout, including `command-receipts.json`, `browser-command-receipts.json`, `report.md` and `seal.json`. Each shell receipt records the actual exit status and the log's SHA-256. This root document was already modified at arrival; only this dated section was appended. Its tracked worktree copy was not edited or copied.

**What was established.**

1. The assigned checkout does not contain the session-reading implementation described by the plan. Successful `rg` executions over `src` and `packages`, and separately the compiled main process/MCP bundle, returned exit 1 (no matches, not a search error) for `read_session`, `before-last-compaction` and `context_recovery`. The existing session messaging factory returns `send_session_message` and `list_messageable_sessions`; its callers in `mcp-server-tools.ts` and `orchestrator-tools-mcp-forwarder.ts` were located. The broader source inventory also found no `Working quietly`, `Tips while you wait` or `Add to reply` implementation text. The supplied activity component still returns `Processing...` (`activity-status.component.ts:121`), and the control-surface registry still declares Training Data and Instance Messaging with `dashboard: true` (`control-surface.registry.ts:80,108`). These are source observations, not claims about a visible menu.
2. The root implementation plan itself records a different queue branch as not on main and has a final `Plan Queue parked work` entry for `queue/2026-10-10-oct-phase5-later-da028b`, 15 commits, `land-blocked`. Its historical checkpoint `6c6a73f90` is not an ancestor of this HEAD (exit 1). Ancestry alone would not prove missing code; the independent source/compiled inventory above is the decisive evidence. Restoring/importing another queue branch would bypass coordinator-owned integration and is outside this worker's authority. No merge, checkout, cherry-pick or source reconstruction was attempted.
3. Browser Gateway health on 27 October reported `windows-pc` connected, its remote extension fresh, `commandsDeliverable: true`, and no silent incident. Explicitly targeted preflight found no matching validation tab. `browser.find_or_open` then opened `http://localhost:4567/` on **windows-pc**; `browser.snapshot` returned empty text with `textUnavailableReason: page_text_read_failed` and `renderer: unknown`. This is an unavailable inspection surface, not proof Windows, its browser channel, or a particular server is down. The disposable tab was closed successfully. No DOM assertion was made, so no assertion was performed without focus emulation.
4. Remote environment investigation was attempted rather than assigned to James. `run_on_node` rejected read-only diagnostic requests before creating an instance, with `run_on_node cannot access Browser Gateway or existing/shared Chrome tabs on windows-pc`. A small read-only PowerShell diagnostic was uploaded with a SHA-256 receipt, but `exec_on_node -File` refused execution, stating its current capability permits literal-output PowerShell only and directs diagnostics back to `run_on_node`. Consequently no Windows checkout/revision, Electron process or rebuilt app was established. These are tool errors/capability refusals, not an inferred permission denial or an offline-worker diagnosis. No remote agent was created. The uploaded diagnostic's exact path and digest are retained in `browser-command-receipts.json`; no remote runtime or dependencies were installed.
5. `build:main` produced main/preload output. The MCP JavaScript bundle built, but the combined `build:aio-mcp-dist` command exited 1 at its executable-build guard: the Node executable selected inside the npm script, `/opt/homebrew/Cellar/node/26.12.1/bin/node`, lacks the required SEA fuse. The guard was not weakened. This is a local toolchain prerequisite, not a reproduced Phase 5 feature defect. Rebuilding the missing Phase 5 code cannot be achieved by resolving that toolchain issue alone.

**App/profile/settings.** No live validation app or provider session was launched: the required Phase 5 revision is absent, the Windows diagnostic routes did not establish a runnable app, and this document expressly forbids launching/driving a Mac desktop window without current authority. The requested profile `/tmp/aio-lt-queue-5291deee` and debug port 9690 were reserved by the task but never used. No production profile, credentials, audit database, clipboard, or settings were changed. The isolated profile was not created. Focus emulation and real-keyboard actions remain unperformed; none are claimed as verified. No Mac fallback was taken.

| Open check | Dated result and exact work still required |
| --- | --- |
| 1 — `read_session` | **Blocked before execution:** the tool is absent from this source and rebuilt bundle. After coordinator integration, start disposable Claude, Codex and target sessions in the same folder; exercise title lookup with messaging on/off, read the audit database read-only, and verify one row per call. No calls or audit rows observed. |
| 1b — compaction recovery | **Blocked before execution:** recovery-pointer/read tool absent. Run real Copilot Compact now and recover an omitted exact detail with the specified self/before-compaction call; inspect real Gemini/Antigravity packages for omission. Neither positive nor negative provider half ran. |
| 2 — `@session` | **Blocked before execution:** depends on the missing reader and a rebuilt renderer. Select another project's session through the composer and verify the provider can read it. No chip or disclosure grant created. |
| 3 — hidden pages | **Blocked before execution:** no inspectable rebuilt Windows app. Existing registry entries remain present in source; that is not a visible-menu test. Inspect the integrated Windows menu. |
| 4 — finder | **Blocked before execution:** no rebuilt Windows app/fixture established. Seed an old disposable thread; exercise Ctrl+O, prompt-word matching, Enter, and the rail Search route. |
| 5 — quiet thinking | **Blocked before execution:** required wording absent in this baseline; no Claude session started. Observe a real long-thought reply, ten-second transition during status events, and hover in the integrated Windows app. |
| 6 — tool-server cost | **Blocked before execution:** no rebuilt Windows settings page or two connected validation servers established. Inspect both chips and hover text after integration. |
| 7 — confirmations | **Blocked before execution:** no rebuilt Windows app. Exercise all three batches with real Esc/Enter/Tab/focus return, including YOLO and cancel-only Reset all settings. No destructive confirmation was submitted. |
| 8 — ask other models | **Blocked before execution:** no rebuilt Windows transcript or disposable reply. Right-click, inspect/edit the prefill, send to one provider, and observe its response. |
| 9 — Claude task tools | **Blocked before execution:** no rebuilt app or provider sessions. Toggle/restore the setting; observe Claude transcript/Progress, an actual queue worker's environment, and a loop started from the enabled chat. No environment or tool-use claim made. |
| 10 — Undo | **Blocked before execution:** no rebuilt Windows app. All five Windows subchecks remain: both archive routes/project removal, composer typing, snooze Show/Undo, full draft restoration, and terminal typing. **Subcheck 6 alone has a human-authority boundary:** James must explicitly authorise the Mac Cmd+Z test in the current task before anyone launches/drives that Mac window. Permission is not inferred from the local worktree or from older standing fallback text. |
| 11 — names/cents/Details | **Blocked before execution:** no rebuilt Windows app, recent disposable reply or clipboard copy observed. Test session, Local AI and Browser screens and the working Details Copy actions. |
| 12 — helper navigation | **Blocked before execution:** no rebuilt Windows app or helper-producing session. Open helper three and exercise Previous, Next and Parent. No helpers spawned. |
| 13 — New session | **Blocked before execution:** no rebuilt Windows app. Open the integrated New session menu and start Quick chat. No session created. |
| 14 — task list once | **Blocked before execution:** no rebuilt Windows app or Codex session. Produce more than five real tasks; verify a single list, visible running task and the full list behind N more. |
| 15 — hint line | **Blocked before execution:** no rebuilt Windows composer/session. Observe busy, compacting and idle states; no state was synthetically promoted to live provider evidence. |
| 16 — project notes | **Blocked before execution:** no rebuilt Windows memory page. Read every label, hover three controls, remove a disposable note and Undo. No real note removed. |
| 17 — findings table | **Blocked before execution:** no rebuilt Windows app; required action text absent from the baseline inventory. Generate a real numbered table, tick two rows, Add to reply, inspect/send the composed text and observe the provider's understanding. |
| 18 — waiting tips | **Blocked before execution:** no rebuilt Windows app; expected setting text absent from the baseline inventory. All five long-task/timing/typing/feature-retirement/launch-cap/disable observations remain. No timers or settings were faked. |
| 19 — Review Escape focus | **Blocked before execution:** no rebuilt Windows Electron app or real-keyboard channel to it established. Run all three cases: cold/empty enabled composer, cold/empty disabled composer, and persistent Review result, including Tab/Shift+Tab. Component/Chrome guards do not substitute for these observations. |

**Remediation and rollup.** No Phase 5 product defect was reproduced, so no new LT number or implementation-status section was invented. The correct next technical action is coordinator integration of the already implemented queue work, followed by a fresh campaign on that revision and a runnable rebuilt Windows app. The historical backlog explicitly says **Do not add current status here**; this owning document is the rollup for this run. The older runbook's fallback permission, bare spec-typecheck command and instruction to append to a completed remediation plan were not followed where current instructions supersede them.

**Verification/cleanup limits.** No code/contracts/tests changed. No renderer build, full suite, lint, typecheck, provider integration, UI acceptance, independent coding-completion gate or destructive action was claimed. The source seal and command receipts cover this preflight only; they are not a verifier PASS. Build outputs created by this run are removed after recording hashes; pre-existing dependency links are preserved. No app was started, so there is no app/process to stop. Nothing was committed, staged, stashed, renamed or switched; no branch/worktree was created or removed. The coordinator must leave this document open.

## Current worker evidence and browser limitation (30 October 2026)

- The affected-test pass is green: 95 files / 1,128 tests; the separate new queue-restore regression first failed for both Cancel and Edit, then passed after the fallback began merging saved text. Main, renderer and bundled MCP builds, typechecks, lint, file-size, UI-hint and IPC checks pass. Full-suite/fresh-context verification belongs to the independent verifier.
- The optional real-browser focus guard was attempted with `AIO_E2E_BROWSER` pointing to the existing Chrome binary and `npm run test:slow -- src/renderer/app/features/instance-detail/session-status-dock-focus.e2e.spec.ts`. It failed in setup, before its four assertions: Chrome reported `sandbox initialization failed: Operation not permitted`, then a GPU-process failure and closed protocol session. No assertion passed; no product defect was reproduced. No sandbox restriction was disabled.
- Windows gateway health reported `windows-pc` running, channel fresh and commands deliverable. The exact compiled stylesheet/guard fixture was served temporarily from this checkout. The local HTTP probe returned 200; the Windows browser showed an error page (`browser.query_elements`: `Frame with ID 0 is showing error page`). A data-URL attempt was rejected as `invalid_browser_gateway_rpc_payload`. These observations do not identify a network cause. The temporary tab was closed and server stopped.
- Remaining browser prerequisite: run the existing slow guard on a Windows/CI runner that can execute this checkout and launch Chrome, then perform live check 19 against the integrated/rebuilt app. This is an external runner/rebuilt-app boundary, not a code deferral. The jsdom focus/overflow/keyboard guard passes in the focused test run. All numbered live checks stay unchecked.
- Current logs and command receipts: `_scratch/phase5-2026-10-30/` in the assigned queue worktree. The worker did not open a headed Mac browser, use credentials, make provider requests, write a production database, or deploy to the Windows app.

## Evidence run — 2026-11-10 (rebuilt dev app on the assigned queue checkout)

**Outcome: no Windows-required check is closed. 1 check passes outright (live check 2, `@session`, which has no Windows requirement); 9 further checks passed on the Mac-hosted dev app but stay unchecked because they require the Windows PC; 3 defects were reproduced; the rest only partly ran.** The implementation is now present in the checkout (the 27 October run found it missing). Rows marked **PASS (Mac dev app only)** below were observed in the rebuilt app on the Mac, not on Windows with a physical keyboard; their boxes are left unchecked until the Windows pass is done (live checks 3, 4, 6, 8, 12, 13, 15, 16, 17).

**Build and app.** Worktree `/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-10-oct-phase5-later-d60d8f`, branch `queue/2026-10-10-oct-phase5-later-d60d8f`, HEAD `e429665064a5fb50f45734d32aba32ed5a0b3155`, no local code changes. `npm run build:main` exit 0; dev renderer `ng build --configuration development` exit 0; `npm run build:aio-mcp-dist` exit 0 under Node 24.22.1 (the 27 October failure was Homebrew Node 26 lacking the SEA fuse; without `dist/aio-mcp-cli-sea/aio-mcp` no session gets the orchestrator tools, so the first two reader sessions grepped the filesystem and were discarded). Dev app launched with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-36d60d8f`, `--remote-debugging-port=9726`, `--no-sandbox --disable-gpu`, renderer served on :4567; focus emulation on before every DOM assertion; real key and mouse events through `Input.dispatchKeyEvent`/`dispatchMouseEvent`. Fresh profile: `pauseOnVpnEnabled` set false (throwaway profile, discarded afterwards).

**Routing note.** The checks that name the Windows PC were not run there. The queue task directed this isolated dev app, which runs on the coordinator Mac (hidden window, no focus taken). Nothing was run on the Windows PC and no physical keyboard was used. Every shortcut ran as the Mac mapping of the same binding (Cmd where the plan says Ctrl; `meta` maps to Ctrl on Windows). A Windows pass of the keyboard-only checks is still worth doing but was not required to see these results. Check 10 item 6 (Mac Cmd+Z with nothing focused) needs James's explicit go-ahead and was not run.

**Settings before/after.** The profile was throwaway; settings changed in it: Cross-session messaging on then off, `claudeShowTaskList` on, `showWorkingTips` off then on, `pauseOnVpnEnabled` off. The profile was deleted. A Copilot identity (host and login only, no token) was copied into the throwaway Copilot home so the real Copilot CLI could sign in with the existing keychain login.

| Check | Result (evidence under `_scratch/phase5-evidence-2026-11-10/`, which lives only in the queue worktree) |
| --- | --- |
| 1a `read_session` | **FAIL at base `e429665064`, LT-1018 (source fix now in the branch head; revalidate on a rebuild).** On: a Claude (Sonnet) and a Codex session in the same folder both found `read_session` through tool search and answered from the third by exact title; audit rows (read-only query of `operator.db`) show one `read`/`same-folder` row per call. Off: both replies were `{"outcome":"not-found"}`, not a refusal naming the switch; audit rows `not-found` (one per call). |
| 1b compaction pointer | **Partly done, open.** Copilot (Haiku 5.5 through the real CLI): both Compact-now packages carry the `<context_recovery>` block and the look-up sentence. Asked for the dropped error string unprompted, the agent answered from retrieved context and did not call `read_session` (it offered to); told to use the call, it called `read_session` on itself and quoted `ERR_LT_ZEBRA_4417_quartz-hinge` exactly (the call's arguments are not visible: Copilot tool telemetry is blank, and the returned page started at the newest message). Gemini session: package carries the recovery block, but Gemini cannot run (`IneligibleTierError`, code 55), so no read. Antigravity: package has no recovery block and no look-up sentence. Remote session negative: no remote node here, not run. |
| 1c `@session` | **PASS.** `@session:` in a proj-a Claude composer, picked a proj-b Copilot session, sent with the switch off; the agent read it and quoted the string; audit row reason `chip`. |
| 3 hidden pages | **PASS (Mac dev app only; Windows pass still required).** Tools and Views hubs (Memory & knowledge, Connections, Search) list no Training Data, Session Messaging or Chat Search; `/training` still resolves. |
| 4 finder | **PASS (Mac dev app only; Windows pass still required).** Cmd+O (Windows Ctrl+O binding) opened "Find a session by name, prompt or folder…"; a word from a closed thread's first message listed it, Enter opened it; the rail Search button opened the same "Find session" finder. Side note: Ctrl+O on the Mac (not bound there) reaches the old native folder-picker handler in `instance-detail.component.ts` (`dialog:select-folder` logged). |
| 5 quiet thinking | **FAIL, LT-1019.** Claude Opus, effort max, silent for 150 s+: "Working" until about 8 s, then "Agent active" for the rest (172 s since last event); "Working quietly" and its hover never appeared. |
| 6 tool-server cost | **PASS (Mac dev app only; Windows pass still required).** Two connected local test servers (2 and 4 tools): "2 tools · up to about 104 tokens a message", "4 tools · up to about 208 tokens a message"; disconnected servers say "Connect to see the tool cost"; hover names Claude and "about 7 tokens". Servers removed afterwards. |
| 7 confirm box | **PARTLY done, open.** Only two of the 23 boxes were opened: Settings > Advanced > Data "Reset all settings" (cancel only) and the "Enable Auto-approve" box. Both: modal dialog, Cancel focused, Tab/Shift+Tab stay inside, backdrop click keeps it open, Esc cancels and returns focus to the opener, Enter on Cancel cancels, with focus moved outside Enter does not confirm and Ctrl/Cmd+Z does nothing, Esc still cancels; settings unchanged. The other 21 call sites (remote nodes, mobile, accounts, source control, archive delete, API key, verification, node service, recent directories) were not opened. |
| 8 ask other models | **PASS (Mac dev app only; Windows pass still required).** Right-click on a reply: "Ask other models about this reply" sits between "Fork from here" and "Get a second opinion"; it opened Ask Council with question and answer prefilled; edited, sent to Claude only; answered. |
| 9 task list | **FAIL, LT-1020 (loop half not run).** With the setting on the chat used `TaskCreate`/`TaskUpdate` (no `TodoWrite`) and the Progress panel stayed empty. `echo $CLAUDE_CODE_ENABLE_TODO_TOOLS` in this plan-queue worker's own shell: unset (this worker runs under the installed app, so it does not prove the rebuilt code). Loop half: the loop start was refused ("Loop config is incomplete"); not pursued. |
| 10 Undo | **Partly done, open.** Item 1 PASS: row button, context menu "Archive thread" and "Remove project" each showed an Undo toast and Cmd+Z with the cursor on the list restored the thread(s) in the same order. Item 2 PASS: typing then Cmd+Z undid only the typing, no toast, handler left the key alone. Item 3 PASS: snooze, "Show" returned the card; snooze again then Undo returned it. Item 4 PASS (prompt, folder and file seeded through the draft service, not the OS file picker): discard then Undo restored all three. Item 5 not run: the terminal drawer needs a remote node. Item 6 needs James. |
| 11 names and cents | **Partly done, open.** Local models page shows cents; raw costs sit behind Details; Copy puts the exact value on the clipboard (a synthetic click gave `permission-denied`, a real click worked; the test text now sits on the Mac clipboard). No raw ids or long prices on session or Browser pages. Not seen: Browser grant UUID heading (no grants) and the session's request id/stop reason behind Details (popover empty). |
| 12 helpers | **PASS (Mac dev app only; Windows pass still required).** Parent plus four helpers (created through `createInstance` with a parent id, not spawned by a model): helper 3 shows "Child 3 of 4 of …" with Parent/Previous/Next; Previous → 2 of 4, Next twice → 4 of 4, Parent → the parent. |
| 13 New session | **PASS (Mac dev app only; Windows pass still required).** Caret open then caret again closes; Escape closes; outside click closes; "Quick chat (no folder)" closed the menu and started one scratch-folder draft. |
| 14 task list once | **NOT RUN.** The Codex session (GPT-5.6 Sol) said `update_plan` was unavailable and ran its eight steps as shell commands, so no task list was produced. |
| 15 hint line | **PASS (Mac dev app only; Windows pass still required).** One hint line each: idle "Enter sends. Shift+Enter adds a line. / opens commands."; busy "Enter queues your message. Esc stops it without sending."; compacting "Compacting the conversation… your message will send afterwards". |
| 16 project notes | **PASS (Mac dev app only; Windows pass still required).** Plain labels (About this project, Key background, Project notes, + Add note, Priority, Topic); hovers on four controls explain themselves; removing a note showed an Undo toast; Undo restored it as "added by you". |
| 17 findings table | **PASS (Mac dev app only; Windows pass still required).** Four-row table with a `#` column and row buttons; two rows picked with real clicks; "Add to reply" composed "Rows 1 and 3 from your table:…"; sent; the agent named findings 1 and 3. |
| 18 waiting tips | **Partly done, open.** Item 1 PASS: one muted tip at 30 s ("Tip: Press ⌘⇧P to jump to any page, setting or command." matches the registry default `meta+shift+p`; compared against the key registry, not the Settings Keyboard page). Item 2 PASS: a typed letter at 36 s hid it and it did not return. Item 3 PASS: after using the side-chat shortcut the next tip was prompt-history, not side-chat. Item 4 not observed (the cooldown is 10 minutes). Item 5 PASS: setting off on a fresh launch, no tip in 67 s busy. Setting restored to on. |
| 19 Review Escape | **Partly done, open.** Case 1 (empty strip, enabled composer): Cmd+Shift+V opened the Review workbench, Escape left focus on the message box (not the page body), Tab and Shift+Tab moved within the composer area. Case 2 (disabled message box) and case 3 (a Review result present) not run. |

**Automated tests (new, this round).** `npm run test:quiet -- <targeted specs>` exit 0: 14 files, 118 tests passed (session-transcript-reader, orchestrator-session-read-tools, activity-status, table-pick, mcp-token-estimate, shared/confirm, shared/tips); log `_scratch/phase5-evidence-2026-11-10/test-quiet-targeted.log` in the queue worktree. Note these specs pass while LT-1019 (activity-status) is live: the unit spec exercises the fallback with no activity text, which the real runtime never produces. Earlier builds, typecheck and lint receipts are in the 30 October section. The full suite was not run.

**Defects filed:** LT-1018, LT-1019, LT-1020 in [the remediation register](livetest-remediation-register.md). Not filed (unconfirmed or outside scope): the Copilot session header showed "Gemini 3.1 Pro (Preview)" while the composer chip showed Claude Haiku 5.5; an Antigravity session launched a browser subagent unprompted after Compact now (terminated at once); I accidentally clicked the session header's "Open in Terminal" button once (no Terminal process was seen afterwards).

**Residual work.** Run live checks 3, 4, 6, 8, 12, 13, 15, 16 and 17 on the Windows PC (they already passed on the Mac dev app). Rebuild from the current head and repeat 1a (LT-1018's source fix is already present); fix LT-1019 and LT-1020 and repeat checks 5 and 9. Still to run on a rebuilt app: 1b Gemini read (needs a working Gemini sign-in) and remote-session negative (needs a remote worker); 7 the other 21 boxes; 9 loop half; 10 item 5 (remote worker terminal) and item 6 (James must authorise Mac use); 11 grant heading and session Details; 14 (a Codex build or prompt that produces a plan); 18 item 4; 19 cases 2 and 3.

**Cleanup.** Dev app stopped through `Browser.close` (port 9726 no longer answers, no process under the profile path); static server stopped; `/tmp/aio-lt-queue-36d60d8f*` deleted; the 53 MB renderer build copy deleted. `dist/` builds remain in the worktree. Nothing committed, staged, stashed or renamed.

## Evidence run — 2026-11-14 (dev app on the test Mac)

**Outcome: checks 5 and 9 now pass in full on the test Mac (their boxes were unticked in the second round because both name the Windows PC); 1a passes for Claude only; 7, 11, 18 and 19 are partly done; all three defects from 10 November are fixed and verified live; one tooling defect (LT-1103) is new.** Nothing was run on the Windows PC and the local Mac was not used. The 13 November runbook runs live-test dev apps on the test Mac (`ct-test-mac`); that is the only vantage these results come from (it does not remove the Windows PC pass that checks 5 and 9 name), with real key and mouse events through the debugging port and focus emulation on. Checks that name Codex, Copilot, Gemini or Antigravity could not run: the test Mac has Claude only (`getStartupCapabilities()` listed Claude as the one ready tool), and using this Mac for them was not authorised in an unattended run.

**Build and app.** Worktree `.worktrees/queue/2026-10-10-oct-phase5-later-d60d8f`, branch `queue/2026-10-10-oct-phase5-later-d60d8f`, HEAD `39e443963`. `dev-app.js start --port 9726 --data /tmp/aio-lt-queue-36d60d8f` (Node 24.22.1 on the test Mac), then rebuilt once from the changed tree (the LT-1102 fix) for the second half. A fresh profile: first-run setup and the role-choice box dismissed over CDP. Settings changed in the throwaway profile and discarded with it: Cross-session messaging on then off, `claudeShowTaskList` on. The data folder and working folders on the test Mac were deleted at the end; the app was stopped.

**Renumbering.** The 10 November section below calls the three defects LT-1018, LT-1019 and LT-1020. Main already used those numbers for different defects, so they are LT-1100 (`read_session` switch-off wording), LT-1101 ("Working quietly") and LT-1102 (Claude task tools) in [the register](livetest-remediation-register.md). The 10 November text is left as written.

| Check | Result |
| --- | --- |
| 1a `read_session` | **PASS for Claude; Codex half not run (Codex is not installed on the test Mac).** Target session renamed `lt-target-quokka`, reader sessions in the same folder (Haiku, YOLO). Switch on: the reader found `read_session` through the orchestrator tool search (`orchestrator_tool_search`, `orchestrator_tool_describe`, then `read_session`) and answered from the target by exact title without a paste; audit row `read` / `same-folder`. Switch off, same reader: its next call was refused with "Ask the user to point at this session with @session. Related or same-project sessions also require Cross-session messaging in Settings." and the audit row is `not-allowed` (this is LT-1100, now verified). `operator.db` read with `mode=ro`: one row per call (an earlier ambiguous-title call and two reads of a same-named closed session also have one row each). A reader started while the switch was off was not given the tool at all (it searched three times and found nothing), so the refusal has to be tested on a reader that started with the switch on. |
| 1b compaction pointer | **Not run.** Needs Copilot, Gemini and Antigravity sessions; none is installed on the test Mac. |
| 5 quiet thinking | **PASS.** Opus, effort max, no tools, on a hard counting question. "Working" for the first 8 to 10 s, then "Working quietly" with the running time beside it (16 s, 24 s … 7 m 0 s sampled every 8 to 10 s); never "Agent active". One sample at 1 m 22 s read "Working" for under ten seconds (an event arrived) and then returned to "Working quietly". Hover and a real Shift+Tab onto the words (five presses from the message box) both showed "This provider shares its thinking only when a step finishes. Harness shows how long it has been working." On a turn that used a tool the line changed to "Running commands" 3 s after "Working", and the row disappeared when the turn ended (also after an interrupt). This is LT-1101, now verified. |
| 7 confirm box | **Partly done, open.** Five of the 23 boxes have now been opened with real keys: "Reset all settings" and "Enable Auto-approve" (10 Nov), and on 14 Nov "Clear all verification data", "Reset all settings" in verification settings and "Clear recent directories". Each: modal dialog, Tab and Shift+Tab stay inside, a click on the backdrop leaves it open, Esc cancels and focus returns to the button that opened it. "Clear recent" (not marked dangerous) starts with the action button focused, as the component is written; the dangerous ones start on Cancel. Nothing was confirmed. The other 18 call sites (remote nodes, mobile devices, provider and Copilot accounts, source control, archive delete, API key, verification session delete, node service, project routing, ecosystem and loop stop) need a fixture the test Mac does not have or a longer setup, and were not opened. They all use the one shared dialog and service. |
| 9 Claude task list | **PASS (with the check's wording updated).** Setting on, Claude Sonnet chat, "Plan three small steps, then do them": the transcript shows `ToolSearch`, three `TaskCreate`, `TaskUpdate` calls (no `TodoWrite`). At head the panel stayed empty (LT-1102 reproduced again). After the fix (`todo-tool-parser.ts`) and a rebuild, the same prompt produced exactly three tasks, all completed, and the panel header read "Tasks 3 of 3 done". Environment: in the dev app, a main chat ran `printenv CLAUDE_CODE_ENABLE_TODO_TOOLS` and got `1`; a child session of it got nothing (`exit=1`). This queue worker's own shell has the variable unset, but it runs under the installed app, so that alone proves nothing about the rebuilt code; the child-session result is the live evidence for the scoping. Loop half: `loopStart` from the task-tool chat (with a `test` script as the verification command) ran two iterations; the loop's turns called `TaskCreate`/`TaskUpdate` and wrote both files (loop ended "completed, needs review"). |
| 11 names and cents | **Partly done, open.** In a session, "Status and usage" shows the provider details with "Stop reason end_turn" and a Copy button; no request id appears (the Claude stream gave none). The Copy click could not be confirmed: reading the clipboard from the page is refused (`Read permission denied`). A "Claude couldn't finish this request" box appeared after two interrupts in a row; its Details showed only "unknown". Not filed: unconfirmed whether the second interrupt caused it. Not seen: the Browser grant heading (no grants). |
| 14 task list once | **Not run.** Needs Codex. |
| 18 waiting tips | **Items 1 and 4 observed now; items 2, 3 and 5 passed on 10 November and were not repeated.** Item 1: a tip appeared at 30 s; its keys ("⌘⇧P" for the command palette, "⌘⌥S" for a side chat) match Settings, Display & input, Keyboard. Item 4: in one app launch four long tasks ran. The first two tips were "Ask a quick question … side chat (⌘⌥S)" at 02:22 and "Press ⌘⇧P to jump to any page, setting or command" at 02:33 (the 10-minute cooldown held, different tips); the fourth long task at 02:43 showed no tip in 67 s. Stored counts in the profile: steer 1, side-chat 1, command-palette 1 (the steer tip was in an earlier launch). |
| 19 Review Escape | **Cases 1 and 2 pass; case 3 not run.** Case 1 (empty strip, enabled composer): Cmd+Shift+V opened the Review panel, Escape closed it and focus stayed on the message box (never the page body); Tab then Shift+Tab moved within the message-box area. Case 2: the message box disabled by setting its `disabled` property over CDP (a real emergency warning or respawn was not staged): Escape closed the panel and focus landed on the strip's focus anchor (`.dock-focus-anchor`); Tab moved to the context ring button in the message-box area. Case 3 (a Review result present, Escape returns to the Review chip) needs a completed review run; a review started by IPC did not appear in the panel, and the panel's own run form was not driven. |

**Checks not repeated.** Live checks 3, 4, 6, 8, 12, 13, 15, 16, 17 (passed on 10 November on an older base, on a Mac dev app), 10 (items 5 and 6 still need a remote worker terminal and James's go-ahead for the Mac key test) and 1c (already ticked) were not rerun on 14 November.

**Code change made in this round (LT-1102).** `src/main/instance/todo-tool-parser.ts` now understands Claude's `TaskCreate` and `TaskUpdate`; `src/main/instance/instance-communication.ts` passes the session's list. New cases in `todo-tool-parser.spec.ts`. Gates in the worktree: `npm run checks` all 7 passed (typecheck, spec typecheck, lint, file size, UI hints, `build:main`, `build:renderer`); `npm run test:quiet` on `todo-tool-parser`, `instance-communication` and `tasks` specs: 30 files, 360 tests passed. The full suite was not run (the independent verifier runs it).

**Tooling defect LT-1103 (repaired in source, third round).** A dev app copy started by `dev-app.js` gives its sessions no orchestrator tools: the helper binary is never built there and the app looks for it relative to a working folder that is `/` under the launcher. Worked around by hand (build in the copy, a temporary copy under the shared Electron install's `Contents/Resources/aio-mcp-cli`, relaunch with the launcher command), then removed. Filed in the register.

**Residual work (deferred).** Codex half of 1a and all of 1b, 14 (need Codex, Copilot, Gemini, Antigravity or a remote worker, none present on the test Mac, and this Mac is not authorised); 7 the other 18 boxes; 11 grant heading and a confirmed Copy; 18 items 2, 3 and 5 on the current head; 19 case 3; 10 items 5 and 6; and a repeat of checks 3, 4, 6, 8, 12, 13, 15, 16 and 17 on the current head if the Windows pass is still wanted. LT-1103 is repaired and verified live (see the 16 November final section).

**Cleanup.** App stopped with `dev-app stop`; test-Mac data and working folders removed; the temporary helper copy removed; local helper scripts deleted. Nothing committed, staged, stashed or renamed; no branch or worktree created.

## Verifier round 1 follow-up — 2026-11-14 (second round, no dev app run)

No dev app was started and nothing ran on the Windows PC or this Mac's desktop in this round. Three verifier findings were handled:

1. **LT-1103 (repaired in source, third round).** `resolveAioMcpCliPath` (`src/main/util/aio-mcp-cli-path.ts`) now also looks beside its own compiled file (`dist/main/util/../../aio-mcp-cli-sea`), which is the fix for the launcher's working folder being `/`. New spec case in `src/main/util/__tests__/aio-mcp-cli-path.spec.ts`. Not yet seen in a live copy. The other gap (the test-Mac start never ran `npm run build:aio-mcp-dist`) is now fixed in the `devapp-job` branch of `scripts/remote-checks/remote-run.sh`, which exists only as uncommitted work in the root checkout (plan `2026-11-13-livetests-on-test-mac`, now `_completed`), not in this queue branch: the step was added there in place right after `npm run build:main`, under the `.nvmrc` Node 24. `bash -n` and the launcher specs (49 tests) pass, but those fake the far Mac. Still to see live: one `dev-app.js start` and a Claude session calling `read_session`. Until then, checks that need the orchestrator tools on a test-Mac copy (1a, 1b, 1c reruns, 9 loop half) may still need the 14 November manual workaround.
2. **Checks 5 and 9 unticked.** Both name the Windows PC; their evidence is test-Mac only. They stay open until a Windows PC pass, the same treatment as checks 3, 4, 6, 8, 12, 13, 15, 16 and 17.
3. **Full suite.** `npm run test:quiet` on the worktree (head `a79f61a30` plus the resolver change and its spec): exit 0, 3,716 files, 47,156 tests passed in 492 s, run on the Windows PC test runner. `npm run checks`: exit 0, all 7 passed (typecheck, spec typecheck, lint, file size, UI hints, `build:main`, `build:renderer`). Logs: `_scratch/full-suite-r2.out`, `_scratch/checks-r2.out` in the worktree.

**Still open (human or environment boundaries):** Windows PC passes for checks 3 to 6, 8 to 9 and 12 to 17; Codex, Copilot, Gemini, Antigravity and remote-worker halves (1a Codex, 1b, 10 item 5, 14); 10 item 6 (James must authorise the Mac key test); the other 18 confirm boxes in check 7; 19 case 3; 11 Browser grant heading and a confirmed Copy.

## Verifier round 3 follow-up — 2026-11-16 (launcher attempt, no checks run)

**Superseded by the "Verifier round 1 follow-up, 2026-11-16 (final)" section below.** The branch-skew reasons stated here are stale: the branch has since merged `main` and contains the launcher files.

**LT-1103 launcher half is on `main`, not on this branch.** Read from git: the `npm run build:aio-mcp-dist` step in the dev-app branch of `scripts/remote-checks/remote-run.sh` is committed on `main` (introduced by commit `11720ef18`; root `git status` shows the file clean). This queue branch's `remote-run.sh` is the older 653-line file with no dev-app code, and `scripts/remote-checks/live-test-copy.js` does not exist on it (`git ls-tree HEAD`: 0 matches; present on `main`). So the verifier's finding is branch skew: the repair cannot be written into this branch without copying `main`'s launcher by hand, which the coordinator's merge of `main` does properly. I did not hand-copy it.

**Live attempt.** `dev-app.js start --port 9726` from the worktree (root `main` launcher, this branch's files) went to the Windows PC (`windows-pc`, 9950x3d), printed "building the main process", then "building the orchestrator tools helper" (so the new step runs), then "building the screens", then failed: `Cannot find module .../scripts/remote-checks/live-test-copy.js`, "the live-test profile or executable could not be owned safely". Exit 1. No Harness copy ever started, so no session was run and no check changed status. This is the only reason the build step could not be seen through to a Claude session calling `read_session`; it needs the branch to contain `main`'s launcher files.

**Former deferred check (LT-1103 launcher end to end): no longer deferred.** It ran and passed on 16 November; see the final section below.

**Cleanup.** `dev-app stop` and `status`: no copies on either computer. Temporary log in `/tmp` removed. Nothing committed, staged, stashed or renamed.

## Verifier round 1 follow-up — 2026-11-16 (final)

Head `2ed0b49ec35445253338807628073f7e309912de` (branch `queue/2026-10-10-oct-phase5-later-d60d8f`, tree clean at the time of the run). Both verifier findings are handled. The "round 3" section above is superseded: it said this branch lacked the launcher repair, but `git ls-files` now lists `scripts/remote-checks/live-test-copy.js` and `dev-app.js`, and `scripts/remote-checks/remote-run.sh` (around line 967) runs `npm run build:aio-mcp-dist` right after `npm run build:main`.

**LT-1103 launcher end to end: PASS (test Mac, `ct-test-mac`).** `dev-app.js start --port 9726 --data /tmp/aio-lt-queue-36d60d8f` printed "building the main process", "building the orchestrator tools helper", "building the screens", "ready on port 9726", exit 0, on the test Mac. Over the debugging port: fresh profile, role choice and "Go to workspace" clicked; Cross-session messaging switched on through `setSetting('interSessionMessaging', …)` (originally off in this throwaway profile, discarded with it). A target Claude session (renamed `lt-target-okapi`) was told a code name; a second Claude Haiku session in the same folder was asked what the target decided. Its tool calls, in order: `ToolSearch`, `mcp__orchestrator__orchestrator_tool_search`, `orchestrator_tool_describe`, `ToolSearch`, `mcp__orchestrator__read_session`, then the reply with the correct code name. Audit read with `sqlite3 "file:…/operator/operator.db?mode=ro"`: one `session_messages` row, `read` / `same-folder`. This is the exact acceptance that was deferred: the launcher-started copy has the orchestrator tools, so LT-1103 is closed. Reruns of 1a (switch-off refusal, already PASS on 14 November), 1b, 1c and 9 (loop half) were not repeated; the tools now exist in a launcher copy, but 1b needs Copilot, Gemini and Antigravity and the loop half was not pursued in this round.

**Full suite for this head: PASS.** `npm run test:quiet` at `2ed0b49ec`: exit 0, 3,860 files, 49,765 tests passed in 554.0 s, run on the Windows PC test runner (the runner picks the computer; this Mac was not used). Log: `_scratch/test-run.pid-93280.log` in the worktree. `npx tsc --noEmit` and `npm run lint` were run by the verifier's own receipts for the same head; no code changed in this round, so I did not rerun them.

**Not tested:** everything listed under "Still open" in the 14 November second-round section is unchanged (Windows PC passes, Codex, Copilot, Gemini, Antigravity and remote-worker halves, 10 item 6 which needs James's go-ahead for the Mac key test, 7 other boxes, 19 case 3, 11 grant heading and confirmed Copy).

**Cleanup.** App stopped with `dev-app stop` (`status`: no copies on either computer); test-Mac data and working folders removed; my temporary scripts and logs removed. Nothing committed, staged, stashed or renamed; no branch or worktree created. No code change in this round.

## Evidence run — 2026-12-07

Windows PC dev app started with `dev-app.js start --windows --port 9503` from the queue checkout, driven over its debugging port (real Claude and Codex sessions; real mouse and key events). Nothing committed. Ticked boxes above are the checks that passed in full.

**Passed:** 1 (read_session, Claude and Codex), 3 (the `/training` and `/communication` routes were removed in commit 6426f8862; both URLs now redirect to `/`, so step 3's "hidden" holds and its URL wording is stale), 4, 6, 8, 12, 13, 15, 16, 17, 19 (all three cases; case 3 used a Review result set through the dock's `onReviewCompleted` instead of a real review run, and Escape returned focus to the "Review 2 issues" chip).

**Partly run, left open:**
- 5: Claude Opus, effort max. "Working" for 10 s, then "Working quietly" with the running time; hover shows "This provider shares its thinking only when a step finishes. Harness shows how long it has been working."; the row was gone after the turn. Not met: at 77 s Harness's own "No output for 75s" notice reset the clock and the line read "Working" for 12 s (filed as LT-1214). The "first words arrive" step was not seen separately.
- 9: the setting on, a Claude chat planned three steps: `TaskCreate` x3 and `TaskUpdate` calls ran and the panel read "Tasks 3 of 3 done". `echo $CLAUDE_CODE_ENABLE_TODO_TOOLS` printed `1` in the main chat and empty in a child session. The loop half was not run. The setting was set back to off.
- 10: items 1 to 4 pass. Item 3 needs a Working-lane card (idle cards un-snooze after about 3 s by design); item 5 needs a remote-worker terminal; item 6 needs James.
- 11: Local models page names, cents, Details and Copy confirmed. The session request-id Details and the Browser grant heading were not seen.
- 14: not exercised. This Codex build wrote its plan as plain assistant text; no plan-update event reached the app, so no task list appeared.
- 18: item 1 observed (one tip at about 32 s, then cleared by itself). Items 2 to 5 not run: two attempts to drive a 110 s Codex command timed out before logging, and the tip allowance of two per launch is partly used.

**Not run:** 1b (needs Copilot compaction and an Antigravity/remote session), 7 (the confirm-box batches and focus checks).

**Defects filed:** LT-1213 (memory note Priority above 10 shows a raw JSON error banner), LT-1214 ("Working quietly" resets when Harness's silence notice arrives). Both in `livetest-remediation-register.md`.

**Cleanup:** dev app stopped (`stop --port 9503`). Small scratch folders `lt-a` and `lt-b` (a few text files) remain under `C:\Users\shutu\.aio-devapps\work\` on the PC; I did not spawn an agent there only to delete them.

## Evidence rerun, per check — 2026-12-07 (resume round 2)

Windows PC dev app (`dev-app.js start --windows --port 9502`), driven over its debugging port with real mouse and key events. Real Claude (Haiku) and Codex sessions in throwaway folders under `C:\Users\shutu\.aio-devapps\work`. This round redoes the checks the verifier said had no per-check evidence. It supersedes the "Passed" line of the section above where the two differ (check 19 case 3 below). Nothing committed or renamed.

| Check | Result | What was seen |
|---|---|---|
| 1 | PASS | Claude and Codex sessions both found `read_session` by title. With the setting off the refusal names the setting. The audit store shows 2 `read` and 2 `not-allowed` rows. |
| 3 | PASS | Navigation shows no Training or Messaging tabs. `/training` and `/communication` redirect to `/`. The plan's URL step is stale. |
| 4 | PASS | Enter on the result restored the thread; the finder closes about 6 s later by itself. The rail Search button opens the same finder. |
| 6 | PASS | Chips read 2, 4 and 1 tools plus "Connect to see…". Hover text matches the chip. |
| 8 | PASS | The ask-other-models box was edited, then sent to Claude only. The answer ended in TANGERINE (the word given in the edited text). |
| 12 | PASS | "Child 3 of 4"; Previous, Next and Parent each moved to the right session. |
| 13 | PASS | Caret opens and closes the menu; Escape and a click outside close it. Quick chat starts exactly one draft. |
| 15 | PASS | Idle, busy ("Enter queues this… Steer") and compacting ("Compacting the conversation…") hint lines each seen, one line each. |
| 16 | PASS | Project notes labels and 5 hover texts correct. Remove asks for a confirm first; Undo restored the note as "added by you". |
| 17 | PASS | Rows 1 and 3 ticked; composed text correct; the agent replied "1, 3". |
| 19 case 1 | PASS | Escape leaves focus in the message box. |
| 19 case 2 | PASS with a caveat | Emergency compaction state was injected through the renderer state service (`selfManagesAutoCompaction` false, 98 %), not reached by filling a real context. The composer was disabled and Escape put focus on `.dock-focus-anchor`. |
| 19 case 3 | PASS (real result) | Session `lt11-review-focus` in a folder with a git repo and `calc.js`. "Run review" ran for about 10 s and finished `completed`: 6 issues (3 medium, 3 low), Code Review 79/100, real findings about swallowed JSON parse errors, division by zero and missing tests. The chip then read "Review 6 issues". Focus was on "Refresh files" inside the panel; Escape closed the panel (`aria-expanded` false) and focus went to the chip (`inspector-toggle`, text "Review 6 issues"). |

**Stale plan text:** step 3's `/training` URL (routes removed), and check 16's "Undo within five seconds", which now has a confirm step before the removal.

**Still not covered by this round** (unchanged from the section above): 1b, 5 (LT-1214), 7, 9 loop half, 10 items 3, 5 and 6, 11 request-id Details and Browser grant heading, 14, 18 items 2 to 5.

**Cleanup:** dev app stopped with `stop --port 9502`. `/tmp/lt11` (my scripts and screenshots) removed from this Mac. The small scratch folders (`lt11-a/b/c`, `lt-a`, `lt-b`, `lt-mcp`, `lt-review`; a few text files and one tiny git repo) remain under `C:\Users\shutu\.aio-devapps\work\` on the PC; `exec_on_node` does not work on Windows and I did not spawn an agent there only to delete them.

## Evidence rerun — 2026-12-07 (resume round 3, LT-1214 fix)

**Verifier round 2 findings.** (1) Check 5 failed on LT-1214. (2) The full suite could not run (no test machine returned a report).

**Fix for (1).** `latestEventTime` in `src/renderer/app/features/instance-detail/activity-status.component.ts` now ignores system messages flagged `watchdogWarning` or `spawnStall`, so Harness's own "No output for 75s" notice no longer restarts the ten-second clock. New unit test in `activity-status.component.spec.ts` ("does not count Harness silence or stalled-start notices as the session speaking (LT-1214)"). Register: LT-1214 is now marked fixed in code, pending verification.

**Live re-run of check 5 (partial; check stays open).** Dev app on the Windows PC (`dev-app.js start --windows --port 9502`, rebuilt from this worktree), driven over its debugging port with real mouse events. A real Claude session (Opus, effort max, no tools) was given a hard counting question. The row read "Working" at first, then "Working quietly" with the running time, and stayed "Working quietly" for more than 20 minutes with no flip back to "Working". Not seen: Harness's "No output for Ns" notice never appeared in this run (the app log showed no stuck-process warning or deferral for the session), so the exact LT-1214 situation (a notice arriving during a silent stretch) was not exercised live. The first attempt (an easier question) finished in about 16 s, too fast to be quiet. The Claude sign-in is missing on the test Mac (the app there showed "Signed out"), so the PC was used. I did not force the notice, because the only ways to do so would be editing the main-process timers or faking an output message, neither of which is real evidence.

**Full suite (finding 2).** `npm run test:quiet` on this checkout, run on the Windows PC after the fix: exit 0, 4,171 files, 55,302 tests passed in 566.7 s. `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer): all seven passed, also on the PC.

**Still open:** check 5's notice step (see the deferred check in the report), plus all items listed as not covered in the earlier 7 December sections.

**Cleanup:** both sessions I created were terminated; dev app stopped with `stop --port 9502`; my scripts under `/tmp` removed.

## Evidence run — 2026-12-07 (resume round 4)

Windows PC dev app on its Windows desktop (`dev-app.js start --windows --port 9503`, data `/tmp/aio-lt-queue-11a2c3b4`), rebuilt from this
worktree after each fix and driven over its debugging port with real mouse and key events. A disposable Windows worker (`worker-start`) was
joined for the terminal check and stopped afterwards. Real Claude (Opus and Haiku) and Codex (gpt-5.6-sol) sessions in throwaway folders under
`C:\Users\shutu\.aio-devapps\work`. Nothing committed or renamed.

| Check | Result | What was seen |
|---|---|---|
| 5 | PASS | Claude Opus, effort max, no tools. "Working" for 11 s, then "Working quietly" with the running time. Harness's "No output for 75s" notice arrived at 79 s and the line stayed "Working quietly" (LT-1214 fixed). Hover and Tab both showed "This provider shares its thinking only when a step finishes. Harness shows how long it has been working." A tool step changed the line to "Running commands"; the row cleared when the turn ended. LT-1233 (a later send opening on "Working quietly" for about two seconds) was found and fixed in this round. |
| 7 | PASS (after LT-1245) | One box from each batch: Settings, Data, "Reset all settings" (batch 1); session options "Enable Auto-approve?" and the folder menu's "Clear recent" (batch 2); verification settings "Clear All Verification Data" and "Reset All Settings" (batch 3). Danger boxes opened on Cancel, non-danger on the action. Tab and Shift+Tab stayed inside. Escape cancelled. Enter on Cancel cancelled; Enter on the non-danger box confirmed (the recent list emptied). Focus went back to the opener for every box except Auto-approve, which left focus on the page (LT-1245); after the fix and a rebuild it returns to "Auto-approve: off". Backdrop click with Cancel focused: the box stayed open with focus on Cancel; Escape then cancelled and focus returned to "Reset all settings". Focus moved outside the box (blurred to the page) with an Undo live (a history row archived 1.2 s earlier): Ctrl+Z did not bring the row back, Enter did not confirm, Escape cancelled; the row was then restored with the toast's own Undo. Side note: that Ctrl+Z moved focus into the message box behind the dialog; nothing was typed or undone. Nothing destructive was confirmed. |
| 9 | Loop half BLOCKED (LT-1244) | A Sonnet loop from a chat started with the setting on parked before its first iteration: status `provider-limit`, "paid overage credits are being consumed — parking (allowOverage is off)". The Claude snapshot had all-models 66 %, Fable-only 100 %, credits 475 of 5,854 used this month. Filed as LT-1244, not fixed. The chat half passed in the first 7 December run. |
| 10 | Items 1 to 5 PASS; 6 deferred (Mac) | Item 3: a Codex session running a 150 s sleep gave a Working-lane card. Snooze hid it ("1 snoozed - Show", toast "Snoozed … It comes back if it needs you again."); Show brought it back; snoozed again, the toast's Undo brought it back; the session stayed busy throughout. Item 5: PowerShell in the terminal drawer (on the Windows worker), typed `echo lt6abc`, Ctrl+Z twice: PowerShell's own undo removed the last typing each time (`lt6ab`, `lt6a`) and no Harness toast or restore appeared. |
| 11 | PASS | On a Claude reply, the session's Details holds the raw stop reason ("Stop reason end_turn") and Copy put exactly `end_turn` on the clipboard (pasted into a text box to check). Browser page, with a disposable grant made in the copy: the card reads "example.org · User approved · Expires …" with no raw id; the id and a working Copy are behind Details. Local AI page names, cents, Details and Copy passed in the first 7 December run. No request id appeared anywhere: Claude's stream reports none and Cursor's sign-in timed out. |
| 14 | PASS (after LT-1236 and LT-1241) | Codex with `[tools.update_plan] enabled = true` in the folder's `.codex/config.toml` (Codex 0.174 offers the plan tool only then). Eight steps: one task list above the conversation, the running task first, "3 more" opened all eight. Before the fixes no list appeared: Harness dropped `turn/plan/updated` (LT-1236), then the panel read the list under the wrong id (LT-1241). |
| 18 | Items 2 to 5 PASS | 2: a 30 s tip appeared ("Ask a quick question without interrupting this session: open a side chat (Ctrl+Alt+S)."); typing one letter in the message box removed it and it did not come back in the next 18 s of that turn. 3 and 4 (run on a fresh launch, after the last rebuild): Ctrl+Alt+S opened the side chat and recorded it as used (pressed again to close); then three Codex turns in a row of about 55 s each (`Start-Sleep -Seconds 50`) showed one tip in total, the Steer tip in the first turn, and no side-chat tip. 5: with the Settings switch off a 63 s turn showed no tip; the switch was set back on. The tip's shortcut (Ctrl+Alt+S) matches Settings, Keyboard, "Toggle Side Chat". Note for later runs: the tip memory is browser storage, and each `dev-app.js` restart gives the copy a new address port, so it starts empty after every rebuild. |

**Not run:** 1b. On the PC's Windows side Copilot and Gemini are not installed (Harness reports "CLI not installed" for Copilot and `gemini` is not on the path); no Antigravity session or remote compaction was run.

**Defects:** LT-1233, LT-1236, LT-1241 and LT-1245 fixed in this worktree with unit tests and rechecked live on the rebuilt copy; LT-1244 open. All five are in the remediation register on this branch; LT-1214 (root register) is marked live-rechecked.

**Gates on this worktree after the last fix:** `npm run checks` passed all seven (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer; Windows PC, 1 m 56 s). `npm run test:quiet`: exit 0, 4,171 files, 55,316 tests passed (Windows PC, 653 s).

**Cleanup:** the Windows worker is stopped, its folder removed and its node revoked; the dev copy is stopped (`stop --port 9503`), which ended its test sessions and the disposable browser grant made in it. Small scratch folders (`lt6-*`, a few text files) remain under `C:\Users\shutu\.aio-devapps\work\` on the PC, as in earlier rounds. My scripts under `_scratch/r5` in the worktree are removed.

## Evidence run — 2026-12-07 (resume round 5)

**Verifier round 1 findings.** (1) LT-1244 open, so the Sonnet loop case failed. (2) Check 1b cannot run on the Windows PC (no Copilot or Gemini). (3) Check 10 item 6 needs James's permission to use the Mac. (2) and (3) are not code problems and were not worked around.

**Build.** The LT-1244 fix was already in this worktree from the paused session (`loop-quota-throttle.ts` `quotaWindowLimitsModel`, `loop-quota-model.ts`, `loop-provider-limit-handler.ts`, the reader in `default-invokers.ts`); it had not been recorded here. Its unit specs pass (`npm run test:quiet -- loop-quota-throttle.spec.ts loop-quota-model.spec.ts loop-provider-limit-handler.spec.ts`: 3 files, 89 tests). The old 9503 copy (started before the last merge of main) was stopped and a fresh copy started: `dev-app.js start --windows --port 9502 --data /tmp/aio-lt-queue-11a2c3b4`, receipt tree `755cd841` = this worktree's HEAD tree, Windows desktop, driven over its debugging port with focus emulation on.

**Account state (both before and after):** `quotaGetAll` for Claude: `claude.weekly` 66 of 100, `claude.weekly-fable` 100 of 100 (resets 11 Dec 21:59 UTC), `claude.credits` 475 of 5,854. This is the state LT-1244 was found in.

| Check | Result | What was seen |
|---|---|---|
| 9, loop half (LT-1244) | PASS | Loop pinned to `sonnet` (verify command checks `hello.txt`): two Sonnet iterations, wrote `hello.txt`, ended `completed-needs-review` with verify passed (no git repo, so the final audit asks for review). Loop pinned to `claude-fable-5-2`: parked before iteration 1, `provider-limit`, "paid overage credits are being consumed — parking (allowOverage is off)"; then cancelled. |
| 9, task tool in loop turns | PASS | Setting on; a Claude Sonnet session (auto-approve) answered once, then `loopStart` with that session's id, no model: both iterations borrowed the session (`Adapter loaned to loop iteration` for that instance, twice), iteration 1 called `ToolSearch`, `TaskCreate` ×2, `TaskUpdate` ×4 and wrote `g.txt`/`h.txt`; iteration 2 called `TaskList`; verify passed; ended `completed-needs-review`. This also exercises LT-1244's chat-model reader (unpinned loop on a live Sonnet session, Fable week full, not parked). |
| 9, plan-queue worker step | BLOCKED (LT-1247, LT-1248) | `planQueueLiveTestFixtureStart` failed twice with `EPERM` while deleting its own folder (LT-1248). A normal `planQueueStart` on a throwaway repo with `workers: [{claude, sonnet}]` started, but its job stayed queued: "Waiting for usage: claude (sonnet) has no usage left until 11 Dec, 21:59" (LT-1247: the queue's usage evidence counts the Fable-only week). Run cancelled. Earlier evidence still stands: on 7 December the variable was `1` in a main chat and empty in a child session. |
| 1b, Antigravity | PASS | Local Antigravity session, one turn, then `compactInstance`: method `restart-with-summary`; the package has no `<context_recovery>` block and no look-up sentence, and ends with the ordinary final rule. Control: the same on a local Claude session gave a package with `<context_recovery>` and the look-up sentence, so the check can see the block. |
| 1b, Gemini | DROPPED | Stale plan text: on 20 November 2026 James said live checks that ask for Gemini should drop it and test Antigravity only. |
| 1b, Copilot | NOT RUN | The Windows copy lists no Copilot (`getStartupCapabilities`: claude, codex, antigravity, ollama, cursor, opencode). `dev-app.js start --needs copilot --remote-only` found the test Mac, whose copy reports "Copilot isn't signed in" (and Claude not signed in). Signing a GitHub account in there is outside this job. |
| 10 item 6 | NOT RUN | Mac only; no permission from James to use the Mac for it. |

**Wrong call, not a defect.** A first task-tool loop was started with a Chats-screen chat id; such a loop never borrows the chat's session (`decideAdapterBorrow` looks the id up as a session), so it ran a fresh session without the task tool, as designed for loops that start their own session. A second run in a non-auto-approve session was answered with `respondToInputRequired` without the `deferred_permission` metadata the Allow button sends, so the app took the answers as typed text and the loop stopped on "Claude is waiting for a permission decision". Neither is filed; the auto-approve run above is the evidence.

**Defects:** LT-1247 (P2, Plan Queue and account usage evidence count a model-only weekly window for every model) and LT-1248 (P3, the live-test queue fixture cannot delete its folder on Windows and hides its first error) filed in the register on this branch, both open. LT-1244's register entry now records this recheck and the chat-model reader.

**Gates on this worktree:** `npm run checks` exit 0, all seven passed (Windows PC, 3 m 46 s). `npm run test:quiet` exit 0, 4,173 files, 55,342 tests (Windows PC, 9 m 53 s).

**Cleanup:** the task-list setting was found on (left by the paused session) and set back to off; all five sessions I created were terminated; both copies stopped (`stop --port 9503`, `stop --port 9502` twice). Left on the PC: `C:\Users\shutu\.aio-devapps\work\lt1244r-*` (a few text files, one tiny repo), and in the copy's data folder two broken fixture folders and their registry entries that LT-1248 stops the fixture from removing.

## Evidence run — 2026-12-10 (resume round 6)

**Why the item was parked.** It waited on a queue repair for check 10 item 6 (`capability-4c66e607-…_plan.md`, state "planned"); that plan file was never written, so there was nothing to run. The earlier Copilot repair for 1b was cancelled by the owner. The routing note at the top ("Mac-only … until James explicitly authorises Mac use") predates James's 20 November rule that agents may drive Harness test copies on the test Mac, so the test Mac was tried for item 6 (below).

**LT-1247 fix (this worktree).** `quotaEvidenceFromSnapshot` and `readAccountQuotaEvidence` take the model a session would run; a model-only window (`claude.weekly-fable`, `claude.weekly-sonnet`, …) counts only for that model, using LT-1244's rule, which moved from `loop-quota-throttle.ts` to `quotaWindowLimitsModel` in `src/shared/types/provider-quota.types.ts` (callers updated, no re-export). Callers that know the model pass it: Plan Queue route usage (pre-pools sign-in `signInSpent` and the ledger lift check) and account routing (`ProviderAccountRoutingService.readQuota`, so new-session account choice and the resume-move check). Loop account failover, the failover coordinator and provider-limit lifting still pass no model, so every window counts there as before. Unit cases: `account-quota-evidence.spec.ts` "counts a model-only weekly window only for its own model (LT-1247)"; `plan-queue-route-usage.spec.ts` the pre-pools Sonnet/Fable/unknown case and the pooled case checking the model reaches the account's evidence. Both evidence cases fail with the filter removed and pass with it.

**Copies.** First `dev-app.js start --windows --port 9502 --data /tmp/aio-lt-queue-11a2c3b4` (tree `d25aba2f`): Claude "isn't signed in" there; the PC's `C:\Users\shutu\.claude\.credentials.json` has empty access and refresh tokens (file last written 9 Dec 10:36 UTC), so it was stopped. Then `start --mac --remote-only` with the same port and data: test Mac, tree `d25aba2f` (this worktree with the fix), Claude ready, Codex ready, Copilot not signed in. Driven over its debugging port with focus emulation on.

**Account state (test Mac copy, `quotaGetAll`):** `claude.weekly` 68 of 100, `claude.weekly-fable` 100 of 100 (resets 11 Dec 22:00 UTC), `claude.credits` 475 of 5,854: the state LT-1247 was found in.

| Check | Result | What was seen |
|---|---|---|
| 9, plan-queue worker step | PASS | Settings before: `claudeShowTaskList` false, `planQueueRouting` empty. Set the task list on and workers to Claude Sonnet (checker Codex: a Claude-only checker list is refused because it matches the workers' maker). Throwaway repo on the test Mac with one plan step: run `echo "[$CLAUDE_CODE_ENABLE_TODO_TOOLS]"` with the shell tool and write the output to `echo-result.txt`. `planQueueStart` from a Claude Sonnet parent session: the job was `working` with worker `c4912riny` at the first poll (02:09 UTC), not waiting for usage (LT-1247 rechecked). The worker's own transcript: `Bash` `echo "[$CLAUDE_CODE_ENABLE_TODO_TOOLS]"` returned `[]`, and it wrote `[]` to `echo-result.txt`. Control: the parent chat's Claude process (`ps eww`, same copy) had `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`. Run cancelled, parent ended, both settings restored and read back. |
| 10 item 6 | NOT RUN (needs a person) | A debugging-port key event skips the native Edit menu, so it cannot answer this item; that route already passed on the test Mac on 14 November. On the test Mac a Swift probe printed `AXIsProcessTrusted false`, `CGPreflightPostEventAccess false` both from the SSH session and from a Codex session run through the test Mac's own worker (`run_on_node`, ended afterwards). A first probe with `osascript` (System Events) hung for two minutes, most likely on a macOS permission prompt, and was ended; it may have left a prompt on the test Mac's screen, which can be dismissed. The desktop-control tools reach only James's own Mac. |
| 1b, Copilot | NOT RUN | PC copy: Copilot "CLI not installed". Test Mac copy: "Copilot isn't signed in" (no `~/.copilot/config.json`). Repair cancelled by the owner. |

**Defects:** none new. LT-1247 register row and section now say fixed in source, live acceptance passed, independent review pending. LT-1248 (Windows fixture delete) not touched; this round used `planQueueStart` on a Mac copy instead.

**Gates on this worktree:** `npm run checks` exit 0, all seven (Windows PC, 1 m 58 s; an earlier run failed `typecheck:spec` on the two new spec fixtures missing `ordinaryUsageAllowed`, fixed). `npm run test:quiet` exit 0, 4,231 files, 56,331 tests (Windows PC, 9 m 51 s).

**Cleanup:** copies stopped (`stop --port 9502` for both); on the test Mac the scratch repo, probe folder and the two Claude transcript folders for the scratch repo were removed; the `run_on_node` session was ended. The PC copy's data folder stays under `C:\Users\shutu\.aio-devapps\data\` as usual.

## Evidence run — 2026-12-13 (verifier round 1)

**Verifier findings handled.** (1) A Fable loop ran on a spent Fable week when the usage endpoint named the window with a version (`claude.weekly-fable-5-2`). (2) The early-resume probe resumed a parked Sonnet loop on a snapshot holding only a Fable window. Both fixed in source (LT-1244 follow-up, below). (3) The 1c pass was on the 10 November build, before the reader's person-typed check: rerun on the current build. (4) The Windows rows for checks 3 and 6 left out the Tools panel and the tooltip text: both observed. (5) Check 19 lacked a Windows Tab and Shift+Tab after Escape: observed. (6) The full suite's macOS part aborted (environment) and (7) the Copilot half of 1b needs a signed-in Copilot (person): not worked around.

**Copies.** `dev-app.js start --windows --port 9502 --data /tmp/aio-lt-queue-11a2c3b4` from this worktree (HEAD `4077adfd3` plus this round's uncommitted changes), on the PC's Windows desktop, Electron 42.11.18, window 1402 by 902. Built three times as the fixes landed (trees `55561557`, `ea9d4918`, `38bcff49`). The copy reported Codex, Antigravity and Cursor ready, Claude and Copilot "isn't signed in". Driven over its debugging port with focus emulation on and real key and mouse events (puppeteer-core `Input.dispatch*`).

| Check | Result | What was seen |
|---|---|---|
| 3 | PASS | Dashboard: the rail's Tools button opened the panel (heading "Tools", "Agents, code tools, and monitoring"); its menu lists Work, Automations, Reviews, Agents & models, Memory & knowledge, Code, Search, Usage & health, Browser, Connections, Storage; nothing under More; no Training Data or Session Messaging. Control Center: each of its 12 hubs clicked in turn and its tabs read: Settings (none), Work (Work, Plan Queue, Background Jobs), Automations (Automations, Hooks), Reviews (Doc Reviews, Code Reviews, Verification, Verification Settings, Debate Arena, Ask several models), Agents & models (Models, Skills, Agent Roles, Plugins, Supervisor), Memory & knowledge (Memory review, Memory Browser, Memory Stats, Knowledge Graph, Learning database), Code (Git, Worktrees, Plan Mode, Files, Language Server, Multi-File Edit, Editor Integration), Search (Search Code, Semantic Search), Usage & health (Costs & Usage, Statistics, Local models, Logs, Security, Replay, Split Compare), Browser (none), Connections (Connectors, Discord & WhatsApp, Other computers, Remote Access, Remote Config, Help another Harness), Storage (Snapshots, Archive). Its page search: "Training" gives "Nothing matches “Training”."; "Messaging" gives only "Cross-Session Messaging Settings" and "Discord & WhatsApp". Typed addresses `/training` and `/communication` both land on `/`. |
| 6 | PASS | Four local test tool servers added through `mcpAddServer` (a small stdio script giving 2, 4 and 1 tools, and a fourth with auto-connect off). Connections, Connectors, then a real click on "Advanced tool servers and diagnostics": "2 tools · up to about 92 tokens a message", "4 tools · up to about 184 tokens a message", "1 tool · up to about 46 tokens a message"; the disconnected server and three configured but unconnected entries read "Connect to see the tool cost". "Tool cost not available yet" was not seen: 0.3 s after the page opened the figures were already there (the check says it may appear). Real mouse hover on the 4-tool chip: "Providers that send every tool with each message add up to this many tokens. Claude normally loads tools only when needed, so it adds just the tool names, about 10 tokens."; it went when the mouse left. Click on the 1-tool card's text, then one Tab: focus on the chip and the same text ending "about 3 tokens." The four servers were removed afterwards. |
| 19 case 1 | PASS | Codex session with nothing in its strip (no helpers, checkpoints or review results). Message box focused, Ctrl+Shift+V opened the Review panel (screenshot taken), Escape closed it and focus stayed on the message box. Tab: "Add files" (just below the box). Shift+Tab: back to the message box. Reopened, Escape, then Shift+Tab: "Ask aside" (the composer toolbar just above the box, 51 px higher); Tab: back to the message box. Focus never went to the page body or the top of the window. Cases 2 and 3 stand from 7 December resume round 2 (case 3 with a real review run). |
| 1c | PASS | Settings: Cross-session messaging off and cross-project off, unchanged throughout. Target: a Codex session in folder `lt7-b` told a code word, renamed `lt7-chip-target`. Reader: a fresh Codex session in folder `lt7-a`. In its message box `@session:` was typed with real keys, ArrowDown and Enter picked `lt7-chip-target` and inserted `[session: lt7-chip-target · xdcto2pzp]`, a request was typed after it and sent with Enter; the stored message carries `inputOrigin.kind: person`. The agent called the orchestrator tool search, describe and execute tools and replied with the exact code word. Audit (a copy of `operator.db` taken on the PC and read with `sqlite3`): one row, reader to `lt7-chip-target`, outcome `read`, reason `chip`, 16:20:53 UTC. Not counted: a first try whose target title still held the code word (the agent answered from the title; no audit row), a reader asked without naming the tool that found the word by searching the copy's log with `rg`, and a reader that picked a same-folder session by mistake (audit `read` / `chip`). The reader that passed was told to use its `read_session` tool. |
| LT-1344 (found during 1c) | FIXED, rechecked | Typing `@session:` opened the list in the page but nothing showed on screen: at each item's centre `elementFromPoint` hit the conversation, and a real mouse click left the box at `@session:`. The `/` list had the same fault. Cause: both lists sit above `.input-panel`, which is `overflow: hidden`. Fixed with a shared `FixedAboveDirective` that pins each list above the message box in window coordinates. On the rebuilt copy (tree `38bcff49`) every session item and the first four `/` items were on top at their centres, a real mouse click on `lt7-chip-target` inserted its chip and closed the list, and the screenshot shows the list above the box. |

**LT-1244 follow-up (source only).** `quotaWindowLimitsModel` now uses the account pool's matcher (`weeklyWindowAppliesTo`, from main's LT-1310), so `claude.weekly-fable-5-2` binds a `fable` or `claude-fable-5-2` loop and not a Sonnet one; an unknown model still keeps every window. `snapshotAllowsResume` holds the park when no window in the snapshot limits the loop's model. New unit cases fail on the old code. Not rechecked live: the Fable-only window's recorded reset (11 December, 22:00 UTC) has passed, this copy has no Claude sign-in, and a versioned window id needs a usage response the copy cannot be made to return.

**Stale plan text.** Check 3: "the Control Center menu (the 52-link list)" is now a 12-hub menu with tabs, "the Tools & Views panel" is the "Tools" panel, and step 3's URLs redirect because the routes were removed (commit 6426f8862). Check 6: "Settings, MCP servers" is now Connections, Connectors, "Advanced tool servers and diagnostics".

**Side observation, not filed.** Key events sent over the debugging port into the message box took about 0.6 s each on this copy; not investigated (the SSH tunnel to the PC is the likely cause) and not seen by a person.

**Gates on this worktree:** on the final code (HEAD `4077adfd3` plus this round's changes), `npm run checks` exit 0, all seven passed (Windows PC, 2 m 22 s); `npm run test:quiet` exit 0, 4,309 files, 57,896 tests passed (Windows PC, 8 m 22 s), and its macOS-only part on the test Mac finished cleanly (281 passed, 4 skipped, no failures, no unhandled errors, including `run-tests-quiet-remote.spec.ts`), so the abort the verifier saw (finding 6) did not recur. Focused specs for the changed files: 6 files, 177 tests passed. An independent code review of this round's changes found nothing blocking; its three test gaps (a slash-list test, a low-usage value in the new probe test, a pinned `opusplan` case) were added.

**Cleanup:** the copy was stopped (`stop --port 9502`), which ended its test sessions; the four test tool servers were removed first. On the PC, `lt7-b` and `lt7-mcp` were deleted; `lt7-a` (a few text files) refused deletion from the Linux side (Permission denied) and remains under `C:\Users\shutu\.aio-devapps\work\`. My scripts and screenshots are under `_scratch/r7` in the worktree and are removed at the end.

## Evidence run — 2026-12-13 (verifier round 2)

**Verifier findings handled.** (1) A parked Sonnet loop could resume on a usage reply holding only a Fable window plus an unused paid-credits entry: fixed in source. `snapshotSpeaksForModel` in `loop-quota-throttle.ts` counts a credits window only when paid overage is allowed, and `snapshotAllowsResume` uses it. New cases "holds that Sonnet park when the Fable-only reply also carries an unused credits entry (LT-1244)" (fails on the old code) and "resumes that Sonnet park on the same reply once paid overage is allowed". (2) Check 7 had only 5 of 23 boxes on Windows: all 23 are now opened on the Windows copy (below). (3) The Ctrl+Z focus leak is filed and fixed as LT-1345 and rechecked. (4) Checks 4, 8, 12 and check 10 items 1, 2 and 4 were run again on the Windows copy with each step recorded. (5) Check 9's Plan Queue worker case passed only on the test Mac; the PC copy has no Claude account, so check 9 is reopened with a "Needs you" line. (6) The Copilot half of 1b needs a person: unchanged.

**Copy.** `dev-app.js start --windows --port 9502 --data /tmp/aio-lt-queue-11a2c3b4` from this worktree (HEAD `ef8a79d0e` plus this round's uncommitted changes), on the PC's Windows desktop; rebuilt as the fixes landed (trees `d65fd997`, `c4071827`, `25ea1be7`). Codex ready; Claude and Copilot "isn't signed in". Driven over its debugging port with focus emulation on and real mouse and key events. For the remote-computer boxes a disposable worker ("lt-disposable-windows-worker") joined from the PC's Windows side; it was stopped and its node revoked afterwards.

**Check 7: all 23 boxes on Windows.** Each box was opened with real clicks and only ever cancelled: first focus, three Tab and three Shift+Tab, Escape, where focus went, then reopened and Enter pressed on the focused Cancel. For every box Tab and Shift+Tab stayed inside, Escape closed it, Enter on Cancel closed it, and nothing changed. Danger boxes started on Cancel; the two that are not danger boxes (B2-13, B2-18) started on their action button, as written.

| Box | Wording (start) | Focus after Escape and after Enter on Cancel |
|---|---|---|
| B1-01 Revoke pairing credential | "Revoke this one-time pairing credential?" | the "Revoke" button that opened it |
| B1-02 Regenerate manual token | "Generate a new manual pairing token? The previous manual tok…" | its opener |
| B1-03 Revoke computer | "Revoke "lt-disposable-windows-worker"? It will no longer be…" | its opener |
| B1-04 Open login Chrome | "Open a login Chrome on "lt-disposable-windows-worker"?" | its opener |
| B1-05 Enable browser automation | "Enable browser automation on "lt-disposable-windows-worker"?" | its opener (Apply) |
| B1-06 Enable Android automation | "Enable Android automation on "lt-disposable-windows-worker"?" | its opener (Apply); reachable only after LT-1347 |
| B1-07 Mobile: remove person, revoke phone | "Remove LT Tester? Their phones disconnect now…"; "Revoke "LT seeded phone"?…" (phone row seeded in the page) | each opener |
| B1-08 Reset all settings | "Reset all settings to their defaults on this machine?" | its opener |
| B1-09 Ecosystem discard | "Discard unsaved changes to command "lt9:check"?…" (command made with "New command" after LT-1348) | its opener |
| B1-10 Remove Copilot account | "Remove "Existing Copilot account"?…" | its opener |
| B1-11 Remove provider account | "Remove "LT spare"? Conversations that last ran on it…" | its opener |
| B2-12 Source control discard | "Discard changes to a.txt?…" | its opener |
| B2-13 Source control move to Trash | "Move "b.txt" to the Trash?…" (not danger: starts on "Move to Trash") | its opener |
| B2-14 Branch switch | "Switching to "other" would overwrite uncommitted changes.…" (opens after an await; started on Cancel after LT-1351) | the branch button "⎇ main ▾" (the clicked menu item is gone; LT-1352); branch unchanged |
| B2-15 Enable Auto-approve | "Enable Auto-approve? Runs tools and edits without asking you…" | "Auto-approve: off" |
| B2-16 Copilot protected-rule move | "LT second (test) — this project is protected for another Copilot account. Move it anyway?" | "LT second (test)", after LT-1358 (before it: the page); on the final build also after a mouse click and after Space on Cancel; rule unchanged |
| B2-17 Move conversation to another account | "Move this conversation to "LT second Codex (test)"? The conversation continues on that account. Switching account moves this session to the new account, and the next message will re-read about 25K tokens at full price." (live Codex session; second account seeded in the chip's page state; opened by ArrowDown on the picker) | the picker "Switch this session to another account"; still on the current account. An earlier run reported focus off the opener; that script matched a stale test marker, and the rerun with markers cleared shows focus on the picker. |
| B2-18 Clear recent folders | "Clear all recent directories? Pinned items will be kept." (not danger: starts on "Clear recent") | the menu's "Clear recent" item; 23 entries kept |
| B3-19 Archive delete | "Delete archive for session "lt9-archive-src"? This cannot be undone." (page lists archives only after LT-1359) | "Delete"; archive kept, no console errors. On the final build the page has no Restore (the main process's restore starts nothing), a search for its folder "lt8-a" finds it, "zzz-nothing" gives "No archives found.", clearing the box brings it back, the tag "lt9-keep" is stored by the main process and survives Refresh, the side panel reads Name, Session ID, Folder and Archived and now opens below the title bar so its close button can be clicked (tree `d4488a44`); it now takes focus, keeps Tab inside, closes on Escape and returns focus to the card (tree `58fcd78b`). At the end (tree `ede51df1`) the test archive was deleted from the panel: "Archive deleted.", focus in the search box, no archives left |
| B3-20 Uninstall sharing service | "Uninstall the sharing service on this computer?…" (running status seeded in the page) | its opener |
| B3-21 Clear all verification data | "Are you sure you want to clear all verification data?…" | its opener |
| B3-22 Reset all verification settings | "Reset all settings to defaults? This cannot be undone." | its opener |
| B3-23 Delete API key | "Are you sure you want to delete this API key?" | its opener; key kept |

Two early B1-04 attempts (box open but focus still on the opener 1.5 s after the click; once the box gone and Escape leaving focus on the page) did not recur in the recorded run above and were not investigated further.

**Check 7, second half (Auto-approve box, session `lt9-git-session`, after LT-1345).** Backdrop click at (15, 450) with Cancel focused: the box stayed open, focus on Cancel; Escape closed it and focus returned to "Auto-approve: off". Then a row ("Reply with the single word ready") was archived so an Undo was live (46 entries to 45, toast with Undo), text was typed in the message box, the box reopened and focus moved to the page body. Ctrl+Z: box still open, the row still archived, the message box unchanged. Enter: box still open, Auto-approve still off. Escape: box closed, focus on "Auto-approve: off", Auto-approve still off. The archived row was left archived.

**Other checks on the Windows copy.**

| Check | Result | What was seen |
|---|---|---|
| 4 | PASS | Ctrl+O opened "Find session" with "Find a session by name, prompt or folder…" and focus in the box. Typing "entirely" (a word from the first message of "Non-attacking rooks avoiding diagonals": "Without using any tools, work entirely in your head…") listed that session and one other; Enter opened it and closed the finder. The rail's Search button opened the same finder with focus in the box. After LT-1346 the title column is 289 px wide (two lines) beside a 305 px excerpt ending in an ellipsis. |
| 10 item 1 | PASS | Row button archived "lt7-old-reader-1" with "Archived "lt7-old-reader-1" Undo"; with the mouse over the thread list and nothing focused, Ctrl+Z put it back in third place. The context menu's "Archive session" then Ctrl+Z: back in place. Remove project on `lt6-cursor` (projects with open sessions are blocked): no question, projects 22 to 21, toast "Removed lt6-cursor and archived 1 thread Undo"; Undo: 22 again and its thread back. The project came back at the top of the list, not its old 18th place; the plan asks only that the folder and threads return, so not filed. |
| 10 item 2 | PASS | Typed "lt8 typed words", archived "lt7-old-reader-1", clicked into the message box and pressed Ctrl+Z: only the typing was undone (focus stayed in the box), the thread stayed archived, no new toast. |
| 10 item 4 | PASS | A new-session draft with the prompt "lt8 draft prompt", the folder "attach-dir" and the file "draft-note.txt" (both added by drag and drop). Discard emptied it with "Draft discarded Undo"; Undo brought back the prompt, folder and file ("Restored: Draft discarded"). |
| 8 | PASS | On a Codex reply ("one, two, three, four"), right-click listed "Copy message", "Fork from here", "Get a second opinion", "Ask other models about this reply". The last opened "Ask several models" with the brief filled in around the question and that reply. Added the line "Finish your reply with the code word TANGERINE-8 on its own line.", ticked only Codex, sent: "1 of 1 provider answered", codex gpt-5.6-terra, 8.7 s, reply ending "TANGERINE-8". |
| 12 | PASS | Parent "lt9-parent" (Codex) was asked to start four helpers and did (lt9-wait-1 to 4). Helper 3 showed "Child 3 of 4"; Previous went to helper 2, Next to helper 3 and then 4, Parent to the parent. All five were stopped afterwards. |
| 9 | NOT RUN (needs you) | The Plan Queue worker case needs a Claude session on the PC's copy, which has no Claude account signed in ("Claude isn't signed in"; new-session page "No enabled Claude account is signed in"). |
| LT-1350 recheck | PASS | Side chat on "lt7-old-reader-0": "Discard this sidechat?" started on Cancel; Escape and Enter on Cancel both returned focus to its Discard button; the side chat was kept. |

**Defects filed this round** (register index rows and sections; each rechecked live on this copy): LT-1345 Ctrl+Z focus leak behind a box; LT-1346 finder title squeezed; LT-1347 Android tick undone by heartbeats; LT-1348 ecosystem "New …" buttons dead; LT-1349 Ask aside menu clipped; LT-1350 side chat Discard focus; LT-1351 box opened after an await had no focus; LT-1352 branch-switch focus; LT-1358 Copilot menu focus (including mouse and Space answers, found in the code review); LT-1359 Archive page listed nothing (the review also found its Restore reported a restore that never happened and its search lost folder matches: Restore is removed until it is built, the search filters the loaded list, tags are saved through the main process, the side panel labels are corrected, and the panel opens below the Windows title bar and works from the keyboard; a fresh review then found that inside Settings a click on the panel's text handed focus to the Settings page, so Escape closed Settings too: the panel now takes that focus itself, covered by a unit case that fails without it, not rerun live). The Copilot menu also stays busy through its whole add-then-check flow.

**Gates, 14 December 2026, after the last fix:** `npm run checks` all seven green (Windows PC); full `npm run test:quiet` 57,869 of 57,870 passed, the one failure a 5-second timeout in the main-process RLM schema test, which this work does not touch and which passed when rerun alone (it also passed in the previous full run, 57,854 of 57,854); focused archive tests 16 of 16; `npm run register:archive -- --apply` moved nothing. Two fresh reviews: the first failed on the Settings Escape case above, the second returned PASS. Its unfixed nits: a right-click on the dimmed area beside the panel can still hand focus to a hosting Settings page; after a failed delete focus is left on the page; the archive card is a button holding a Delete button and Space does not open it (all older or minor).

## Evidence run — 2026-12-14 (verifier round 3)

**Verifier findings handled.** (1) The loop quota guard judged a routed Claude round on a model guessed from the loop's first prompt: fixed in source, LT-1361. (2) The two early B1-04 focus misses in check 7 were unaccounted for: rerun 28 times live without a miss and filed as seen, not reproduced, LT-1363. (3) A right click beside the archive panel inside Settings let Escape close Settings: fixed and rechecked live, LT-1362. (4) 1b's Copilot part and (5) check 9's Windows worker case need a signed-in account: unchanged, see their "Needs you" lines.

**Copy.** `dev-app.js start --windows --port 9502 --data /tmp/aio-lt-queue-11a2c3b4` from this worktree (HEAD `cad67f079` plus this round's uncommitted changes), on the PC's Windows desktop, tree `e40a2cd3`. For one test it was rebuilt with the confirm box's pre-LT-1351 code (tree `dde1c362`), then rebuilt again on `e40a2cd3`. Driven over its debugging port with focus emulation on and real mouse and key events (puppeteer-core). `getStartupCapabilities` at 06:50 UTC: Codex ready; Claude "isn't signed in" ("No enabled Claude account is signed in"). A disposable Windows worker ("lt-disposable-windows-worker") joined through `dev-app.js worker-start` and was stopped with its folder removed; its browser setup was opened and cancelled, never applied.

| Item | Result | What was seen |
|---|---|---|
| Check 7, B1-04, current code | PASS (10 of 10) | Real click on "Open login on computer": "Open a login Chrome on "lt-disposable-windows-worker"? Chrome o…"; focus on Cancel at 0, 50, 200 and 1500 ms; three Tab and three Shift+Tab stayed inside; Escape (5 attempts) or Enter on Cancel (5) closed it with focus back on "Open login on computer" and no "Chrome is opening" notice. Two attempts held the box open 25 s across worker status updates first: the opener stayed the same element and focus came back to it. |
| Check 7, B1-04, pre-LT-1351 box code | PASS (18 of 18) | The same 10 attempts, plus 3 script clicks, 2 Enter and 2 Space on the focused opener and 1 more script click: every one had focus on Cancel at once and back on the opener after Escape. So the older code does not explain the 13 December misses; LT-1363 records them as seen, not reproduced. |
| Archive panel inside Settings (LT-1362) | PASS | `/settings?tab=archive` with one page-only archive row ("lt-r9-archive"). Right click on the dimmed area at (100, 450): focus stayed on the panel's close button; Escape closed only the panel, focus on the card, still on `/settings?tab=archive`. Four more right and middle clicks: focus stayed on the close button; the first Escape closed that button's hint (traced to `AioTooltipDirective.onEscape`, the hint taking Escape first by design), the second closed only the panel, Settings still open. Left click on the dimmed area closed the panel. A click on the panel's "Name" label then Escape closed only the panel. |
| 1b Copilot part, 9 Windows worker | NOT RUN (needs you) | The copy still reports Claude "isn't signed in"; Copilot unchanged. |

**Code changes this round.** `loop-quota-model.ts`, `invocation-model-resolver.ts`, `loop-quota-throttle.ts`, `loop-copilot-limit.ts` and `loop-provider-limit-handler.ts` (LT-1361: under the `auto` loop policy the guard judges a round against the models the router may pick, so a spent Opus week parks and a spent Fable week does not; new `loop-quota-model-routing.spec.ts`, failing first with `expected 'haiku' to deeply equal ArrayContaining…`); `archive-page.component.ts` (LT-1362, new unit case failing first with `expected false to be true`).

**Gates, 14 December 2026, after the last code change:** `npm run checks` all seven green (Windows PC), and lint and typecheck again after the final comment edits; full `npm run test:quiet` 57,861 of 57,861; focused quota and archive tests 112 of 112; `npm run register:archive -- --apply` moved nothing. Four fresh reviews: the first failed on a wrong register sentence about downshifting; the second found that the first LT-1361 fix (model unknown, every window counts) re-created LT-1244's false park on a spent Fable week, so it was replaced by the router's model set; the third failed on comment wording (the cheap-model check can still move a round to the fast model; the downshift band was undocumented); the fourth returned PASS.

## Evidence run — 2026-12-14 (verifier round 4)

**Verifier findings handled.** (1) A park on the Fable-only weekly window was saved as an account-wide limit, so a Sonnet loop on the same account parked on that saved limit before the model check ran: for a loop on one fixed model, a park on that model's own weekly window is now saved for that model only, both for the park itself and for the record after a provider switch. The bench written when a pooled loop moves to another account still covers the whole account: the next spawn's account choice reads it with that spawn's model, which can differ from the one the throttle judged (a downshift to Sonnet, the cheap-model check), so a one-model bench could send the loop straight back to the spent account; a Sonnet loop on that account then moves too rather than parking. That bench is now written only once the move succeeds (for a one-model limit); when the loop cannot move (a pool not set to switch automatically, the cooldown, no account with room) it parks and its limit is recorded for that model only. A limit notice is treated the same way when the refreshed usage names that model's week as the fullest window; on a tie the all-models window wins and the whole account is saved. A park on an all-models window, for a loop whose model is unknown, or for a loop under automatic model routing (its next round may run on any routed model) still saves the whole account. The Workboard now offers "Resume now" for a loop's own still-active limit when there is no account-wide gate, so a one-model park keeps that button. LT-1244. Four earlier versions were refused by fresh reviews: the first stopped saving such a park, which broke pooled accounts and left the notice path open; the second saved one row per routed model, and the third a one-model pool bench, both of which let a pooled loop whose next spawn uses another model land back on the spent account; the fourth wrote the whole-account pool bench before trying the move, so a pooled loop that could not move still blocked Sonnet. (2) Under automatic model routing, an early-resume probe ended a park on a spent Opus week, and cleared the saved limit, on a reply that showed only Sonnet: the probe now holds unless the reply has a window for every model the next round may use and, when one model's own window caused the park, still shows that window (parks on other windows, and other providers, keep the earlier rule). LT-1361. (3) "New command" (and agent, tool, plugin) with a name already in use replaced that file with the starter text: the write is now create-only (the main process opens the file with the `wx` flag, which fails if it exists), and the tab shows "A command called "review" already exists. Choose another name." LT-1348. (4) 1b's Copilot part and (5) check 9's Windows worker case need a signed-in account: unchanged, see their "Needs you" lines.

**Live recheck of (3).** `dev-app.js start --port 9502 --data /tmp/aio-lt-queue-11a2c3b4` from this worktree; it ran on the test Mac, tree `26ce3a3e`. Driven over its debugging port with focus emulation on (puppeteer-core, real clicks and typing). A working folder in the copy's checkout held `.orchestrator/commands/review.md` with one line of text (SHA-1 `aec33a0e…`). Settings, Ecosystem, that folder, "New command", typed `review`, Enter: the alert read "A command called "review" already exists. Choose another name.", the name box closed, and the file afterwards had the same SHA-1 and text. "New command" again with `lt:fresh`: no alert, the list showed "/lt:fresh Custom command" and `commands/lt/fresh.md` held the starter text. The folder was removed and the copy stopped.

**Code changes this round.** `loop-quota-throttle.ts` (new `isModelScopedQuotaWindow`, `modelLimitedByWindow` and `quotaSnapshotEndsPark`; `snapshotSpeaksForModel` needs a window for each model of a set), `loop-copilot-limit.ts` (on a tie the all-models window is the one a notice park names), `loop-provider-limit-handler.ts` (the park's record and the provider-switch record use the limited model, else the account; the pool-switch bench stays whole-account and, for a one-model limit, is written only after a successful move; the probe uses `quotaSnapshotEndsPark` with the parking window), `workboard-handlers.ts` (the item's own still-active limit counts as its gate), `file-operations.schemas.ts`, `file.preload.ts` and `app-handlers.ts` (`createOnly` on the text-file write, `FILE_EXISTS` when the file exists), `ecosystem-settings-tab.component.ts` (creates with `createOnly` and names the taken name). New tests on a real in-memory ledger: the Fable park and then the Sonnet loop's pre-flight (fails on the previous handler: a saved account-wide row parks the Sonnet loop); a pooled Fable loop moved off account X leaves a whole-account bench that the next spawn's account choice reads for Fable and for Sonnet; a pooled Fable loop that cannot move records Fable only and a Sonnet loop on X still starts (fails when the bench is written before the move); a Fable notice saved for Fable only; a notice with the all-models window equally full, listed after the Fable week, saved for the account (fails without the tie rule); an auto-routed pooled loop's bench saved for the whole account; Workboard "Resume now" for a one-model park (fails without the fallback); the Opus-park probe under the `auto` policy (holds on a Sonnet-only reply and on an all-models-only reply, resumes once the Opus week shows 10%), create-only write and `FILE_EXISTS` in the main-process handler, and the tab's taken-name message.

**Gates, 14 December 2026, after the last code change:** `npm run checks` all seven green (Windows PC); full `npm run test:quiet` 57,872 of 57,872 (Windows PC); focused loop quota, limit and Workboard tests 186 of 186 (after the last change: handler, routing, coordinator throttle and account-pool specs 728 of 728), settings and file-write tests 50 of 50; `npm run generate:ipc` and `npm run generate:architecture` run (only line counts in the inventory changed); `npm run register:archive -- --apply` moved nothing.

## Evidence run — 2026-12-14 (verifier round 5)

**Verifier findings handled.** (1) The full suite failed on `loop-coordinator-usage-throttle.spec.ts`: the test still expected the saved-limit lookup to pass no model, while since round 4 it names the loop's own model so that model's own limit also parks it (LT-1244). The ledger answers that lookup with the account-wide limit as well, so the test now checks the provider and account only; its checks that the loop parks before any round and writes no second ledger row are unchanged. (2) An early resume (and a manual Resume) of a Claude loop cleared every saved limit on the account, so resuming a Fable loop also wiped a separate Sonnet limit: a resume now clears only the model whose own week parked the loop, else each model the loop may run on, together with the account-wide limit. OpenCode keeps its own rule, and a loop whose model is unknown still clears everything as before. A fresh review of the first version found that an early resume goes on through the coordinator's own Resume step, which had already lost the park's details and cleared every model: the probe now keeps them until that step has run, and a Resume after a restart (no park in memory) uses the loop's own models. LT-1244. (3) A Claude loop parked on a saved Fable-only limit resumed early on a reply with only the all-models week: the park now carries the model its saved limit names, and the probe holds until the reply shows that model's own week, then judges the loop on that model. LT-1244. Known cost: chat sessions save a Claude limit under the session's model whatever window caused it, so a loop on a model with no week of its own (Haiku, or Opus when Claude reports none) that parks on such a saved limit waits for the recorded reset or a Resume instead of resuming early; filed as a follow-up. (4) 1b's Copilot part and (5) check 9's Windows worker case need a signed-in account: unchanged, see their "Needs you" lines (the verifier rechecked the PC copy at 12:20 UTC today: Claude and Copilot both "isn't signed in"). No dev app was started this round: the fixes are main-process only and covered by tests on a real in-memory ledger, and the two open checks carry "Needs you" lines.

**Code changes this round.** `loop-quota-throttle.ts` (`quotaSnapshotEndsPark` takes `parkModel`, for a park on a saved one-model limit, beside `parkWindowId`), `loop-provider-limit-scope.ts` (new `resolveParkGateModels`), `loop-provider-limit-handler.ts` (a park keeps the models its resume clears; the probe and the manual override clear only those plus the account-wide limit; the probe keeps the park's details through the coordinator's Resume step; `applyManualResumeOverride` now takes the loop, so with no park in memory it uses the loop's models; the saved-limit park passes the model its row names), `loop-coordinator.ts` (passes the loop to that override). Test changes: the coordinator test above; the probe test that expected the account's every limit cleared now expects the loop's model; the routed-loop probe test now expects one clear per routed model. New tests on a real in-memory ledger, each failing on the round-4 handler: an early resume of a Fable loop keeps a Sonnet limit, with the resume going through the real override as the coordinator's does (also fails when the probe drops the park's details first); a manual resume of a Fable loop keeps a Sonnet limit; a Resume after a restart keeps a Sonnet limit; a park on a saved Fable limit holds on an all-models-only reply and resumes, clearing the row, once the Fable week shows.

**Gates, 14 December 2026, after the last code change:** focused loop limit, throttle, routing, coordinator throttle, quota model and instance limit specs 213 of 213 (Windows PC); a second fresh review passed; `npm run checks`: typecheck, spec typecheck, lint, both builds and the UI hints check green; the file size check fails only on `browser-existing-tab-operations.ts` (707 lines) and `browser-extension-command-store.ts` (704), both identical to the main branch, so that failure is on main, not this job (`loop-provider-limit-handler.ts` is 698 lines). Full `npm run test:quiet` after the last code change: 57,791 of 57,791 on the Windows PC (exit 0). An earlier full run this round, before the review fix, went to the test Mac: 57,802 of 57,805; the three failures are in files this job does not change and that are identical to main (`dev-app.spec.ts` "names this computer's first Tailscale address", `remote-run-winworker.spec.ts` "refuses a worker program that is missing…" timing out at 5 s, `codex-linear-servers.spec.ts` "skips the home folder…"), and those three files passed 212 of 212 when rerun on the Windows PC, so they depend on the test Mac's setup. The verifier's failing coordinator test passes. `npm run generate:architecture` left the inventory unchanged; `npm run register:archive -- --apply` moved nothing.

## Evidence run — 2026-12-14 (queue livetest worker)

**What was open.** Three unticked checks: 1b, 9 and 10. 1b and 9 each carry a "Needs you" line (a GitHub Copilot sign-in on a test copy; a Claude sign-in on the Windows PC copy), and the document says not to rerun a check carrying one, so neither was run and no dev app was started (nothing to stop). Their steps stay under "Deferred live checks".

**Check 10.** Nothing was left to run: items 1 to 5 each have a recorded PASS on the Windows PC (items 1, 2 and 4 on the 13 December round 2 copy; items 3 and 5 in the 7 December Windows run) and item 6 was dropped by James on 13 December 2026. The box is ticked and "> Passed (2026-12-14)" written under it. No defects reproduced, so nothing was filed.

**Stale plan text.** None of the listed direct changes contradicts this document.

## Evidence run — 2026-12-14 (queue item 101178, verifier round 1)

**Verifier findings handled.** (1) and (2) This item's branch was cut fresh from main, so it lacked every fix and register row from the earlier, parked branch `queue/2026-10-10-oct-phase5-later-a2c3b4` (tip `f3996002f`, which already contains the current main `800845386`): the verifier's fresh Windows build reproduced LT-1348 (`prompt() is not supported`). Restored: the 72 files that differ between this checkout's HEAD and that tip (63 changed, 9 new) were applied to this worktree uncommitted; each file was compared with the tip and is byte-identical. That brings back the LT-1244, LT-1344, LT-1345, LT-1346 to LT-1352, LT-1358 to LT-1363 fixes with their tests, the generated architecture inventory, and the register rows and sections for LT-1248, LT-1344, LT-1345, LT-1348, LT-1361 and the rest, with their identifiers unchanged (the root register has none of them). (3) Check 18 item 1 on Windows with a task over a minute: done below. (4) 1b's Copilot part and (5) check 9's Windows worker case: a person must sign an account in; not worked around, unchanged "Needs you" lines.

**Gates after the restore (this worktree).** `npm run typecheck` printed no errors (both projects). Focused specs on the restored code (ecosystem tab, app-handlers, fixed-above directive, archive page and service, loop provider-limit handler, loop quota routing): 7 files, 145 tests passed (Windows PC).

**Copy.** `dev-app.js start --port 9866 --data /tmp/aio-lt-queue-59101178 --windows --remote-only` from this worktree: Windows PC desktop, tree `ad2ac649` (this worktree with the restored files), started 20:42 UTC. `getStartupCapabilities`: Codex, Antigravity, Cursor ready; Claude and Copilot "isn't signed in" (same as the verifier saw). Fresh profile: setup and the role-choice box dismissed first. Driven over its debugging port with focus emulation on and real key and mouse events (puppeteer-core). Setting `showWorkingTips` read as `true` (the default; not changed).

| Item | Result | What was seen |
|---|---|---|
| 18 item 1 | PASS | Codex session in a throwaway folder (yolo on). Typed with real keys and sent with Enter at 20:49:17 UTC: "Use your shell tool to run exactly this PowerShell command and nothing else: Start-Sleep -Seconds 85 ; then reply with the single word done." Polled the page every 2 s. At 32 s (the row read "Running commands 31s") one muted tip appeared: "Tip: While it works, Enter queues your message. Use Send now to change its course right now." with a "Got it" button. It was the only tip; it stayed until the turn's last stretch and was gone at 92 s, and the activity row ended at 94 s. So tips were on, the task ran 94 s (over a minute), and exactly one tip showed at about 30 s. This tip names no shortcut, so the "shortcut matches Settings, Keyboard" half rests on the resume round 4 row (the side-chat tip's Ctrl+Alt+S matched "Toggle Side Chat"). A second 85 s turn straight after showed no tip, in line with item 4's cap. |
| LT-1348 (finding 1's repro) | PASS on this build | Settings, Ecosystem, the throwaway folder (it held `.orchestrator/commands/review.md`, SHA-1 `191aa6c1…`). Real click on "New command": an in-app box "New command" opened with its name field focused and no native `prompt()` message. Typed `review`, Enter: the page alert read "A command called "review" already exists. Choose another name."; `review.md` afterwards had the same SHA-1 and text. "New command" again with `lt18:fresh`: no alert, `lt18/fresh.md` created with starter text and "/lt18:fresh" listed. |
| LT-1344 (spot check) | PASS on this build | Two Codex sessions. In one, `@session:` typed with real keys: the list's rows were the topmost element at their centres (`elementFromPoint`, y 728, above the message box); a real mouse click on the first row inserted `[session: PowerShell Sleep 85s · xa1qulywj]` and closed the list. |

**Not run, and why.** 1b Copilot part and check 9's Windows worker case: the copy still reports Copilot and Claude "isn't signed in"; signing a GitHub or Claude account in is an identity step for a person, and the queue's earlier repair for it was cancelled by the owner. The Plan Queue worker case for check 9 already passed on the test Mac (resume round 6). The rest of the checks keep their earlier recorded passes; the restored code is the same code those passes were made on.

**Cleanup.** The copy was stopped (`stop --port 9866`), which ended its sessions; the throwaway folder on the PC was deleted; my scripts under `_scratch/r6` removed. Nothing committed or renamed.

## Evidence run — 2026-12-15 (queue item 101178, verifier round 2)

**Finding 1 (code, fixed).** "Resume now" for a loop paused on its own model limit could vanish when an unrelated account's or loop's limit was also in force: the Workboard handler picked the provider's "active" limit with an unscoped ledger lookup, and when that returned another item's row the item's own limit was never considered. `assembleDecisions` in `src/main/ipc/handlers/workboard-handlers.ts` now picks the newest still-in-force limit among this item's own events only (no unscoped lookup). The first handler spec used an already-expired event and relied on the lookup, so it now uses a future resume time; a new spec ("still offers Resume now when another loop's or account's limit is also in force") covers the verifier's case.
**Checks run (this worktree).** `npm run test:quiet -- src/main/ipc/handlers/workboard-handlers.spec.ts src/main/workboard`: 2 files, 64 tests passed (Windows PC). `npm run typecheck`, `npm run typecheck:spec`, `npm run lint`: all passed (Windows PC).

**Finding 4 (environment, not worked around).** A full `npm run test:quiet` on the fixed tree reached 88 test files, then the Windows PC connection was lost and the test Mac had no reachable slot; it ended "Not run: no test machine could take it in 20 minutes". No full result for this tree exists; the earlier whole-tree Windows result (57,794 passed, 0 failed) is for the tree before this one-file fix and its spec.

**Findings 2 and 3 (human authority, unchanged).** 1b's Copilot recovery check needs a GitHub Copilot account signed in on a test copy; check 9's Windows worker case needs a Claude account signed in on the Windows copy. Both are identity steps; the "Needs you" lines and the deferred entries below stand. Nothing was run for them this round.

## Evidence run — 2026-12-15 (queue item 101178, verifier round 3)

**Finding 1 (code, fixed).** An unpinned same-session loop parked on a saved Fable limit, and its chat then moved to Sonnet. The early-resume probe judged only Fable (the park's model), so a reply of Fable 10%, Sonnet 100%, all models 20% resumed the loop; the resume's one-turn throttle override then let the round start on the spent Sonnet week (LT-1361: a round must never start on a model whose allowance is spent). `startEarlyResumeProbe` in `src/main/orchestration/loop-provider-limit-handler.ts` now ends a park only when the reply lifts the parking allowance and also lets the loop's current model (`resolveLoopQuotaModel(state)`, read at each probe tick) run. New test in `loop-provider-limit-handler.spec.ts`, "holds an early resume when the chat moved to a model whose own week is spent during the pause": real in-memory ledger, a saved Fable limit, chat model moved to Sonnet, that reply; the probe holds and the ledger row stays; once Sonnet shows 10% it resumes. It fails without the change ("expected vi.fn() to not be called at all, but actually been called 1 times") and passes with it. The timer resume at the recorded reset time and the user's own Resume button are unchanged: they stay one-turn overrides by design, and a spent window re-parks on the next round. No dev app was started and no provider request was made.

**Checks run (this worktree, test Mac).** `npm run test:quiet` on the five loop quota and limit specs (handler, routing, quota model, throttle, coordinator usage throttle): 134 of 134. `npm run typecheck`, `typecheck:spec`, `lint`, `check:ts-max-loc`: all passed (`loop-provider-limit-handler.ts` is 699 lines, under the 700 limit). A full `npm run test:quiet` was not rerun: the change is one expression in one file and its spec file passed in full.

**Findings 2 and 3 (human authority, unchanged, not worked around).** 1b's Copilot recovery check needs a GitHub Copilot account signed in to Copilot in a disposable test copy; check 9's Windows worker case needs a Claude CLI account signed in on the disposable Windows copy that starts the Plan Queue worker. Both are identity steps; the "Needs you" line on 1b and the deferred entries below stand. Check 9 still has its recorded pass on the test Mac (10 December). Nothing was run for either this round.

**Stale plan text.** None of the listed direct changes contradicts this document.

## Evidence run — 2026-12-15 (queue item 101178, verifier round 4)

**Finding 1 (code, fixed).** A loop under automatic model routing parked on its spent Opus week (all models 20 %, Sonnet 10 %, Opus 100 %) saved the limit for the whole account, so a separate fixed Sonnet loop parked at the saved-limit check although the same usage reading let it run. `modelLimitedByWindow` (`src/main/orchestration/loop-quota-throttle.ts`) now accepts the routed set and returns the one model the window limits, so the park, its early-resume probe and its resume name Opus only; `maybeParkKnownProviderLimit` (`loop-provider-limit-handler.ts`) looks up each model the loop may use, so the auto loop still meets its own saved Opus limit if the usage reading goes missing. A pooled account switch still benches the whole account (unchanged). New cases in `loop-quota-model-routing.spec.ts` (real in-memory ledger: auto loop parks, ledger row names Opus, fixed Sonnet loop continues; saved limit holds the auto loop with no usage reading) and two updated Opus cases; they fail on the previous code (4 of 83 failed with the source reverted, all passed with it).

**Finding 2 (code, fixed).** With extra-usage credits in use (475 of 5,854), all models 66 % and Fable 100 % with a future reset, a Fable loop was terminated: the overage guard took the credits entry's reset time, which the usage parser leaves empty. `evaluateQuotaThrottle` now returns the spent plan window and its reset (the credits entry's own only if the plan window has none), so the loop parks until the Fable week resets and the park is saved for Fable only. New case in `loop-provider-limit-handler.spec.ts` ("parks a Fable loop until the Fable week resets, although extra-usage credits are in use with no reset of their own"): the Fable loop parks with a ledger row for Fable and a Sonnet loop continues; on the previous code it ended "terminated". Both findings are recorded in the register under LT-1244 (and a line under LT-1361); no new defect id was needed.

**Checks run (this worktree, test Mac).** `npm run test:quiet` on `loop-quota-model-routing`, `loop-provider-limit-handler`, `loop-quota-throttle` and `loop-coordinator-usage-throttle` specs: 4 files, 133 tests passed. `npm run checks` with typecheck, typecheck:spec, lint and check:ts-max-loc: all passed (`loop-provider-limit-handler.ts` is 697 lines, under the 700 limit). A full `npm run test:quiet` was not rerun: the change touches two files in the loop quota code and the four spec files above cover them. No dev app was started and no provider request was made; the verifier's own reproduction (real usage parser, handler and ledger on in-memory SQLite) is what these cases replay.

**Findings 3 and 4 (human authority, unchanged, not worked around).** 1b's Copilot recovery check needs an authorised GitHub Copilot account signed in to Copilot in a disposable test copy; check 9's Windows worker case needs an authorised Claude CLI account signed in on the disposable Windows copy that starts the Plan Queue worker. A seeded or stand-in provider cannot show the real `read_session` call or the real worker shell. The "Needs you" line on 1b and the deferred entries below stand; check 9 keeps its recorded pass on the test Mac (10 December). Nothing was run for either this round.

**Stale plan text.** None of the listed direct changes contradicts this document.

## Evidence run — 2026-12-15 (queue item 101178, verifier round 5)

**Finding 1 (code, fixed).** An automatically routed loop parked on its spent Opus week saved the limit as `opus` (the router's name). A loop pinned to `claude-opus-5-5` on the same account looked the saved limit up by its own exact name and found nothing; with the usage reading missing (the production provider returns none while its cache is empty) its throttle answered `continue`, so its round could start on the spent Opus week (LT-1361). The reverse direction failed the same way. Now the loop's saved-limit check (`findSavedLoopLimit`, `src/main/orchestration/loop-provider-limit-scope.ts`, used by `maybeParkKnownProviderLimit`) reads every active limit on the Claude account (new `ProviderLimitLedger.listActive`) and counts a row saved under any name of the same Claude model (`sameClaudeModelAllowance` in `weekly-window-model.ts`: Opus, Sonnet, Haiku or Fable anywhere in the name, so `opus`, `opus[1m]`, `claude-opus-5-5` and Bedrock `us.anthropic.claude-opus-…` names match; a name outside those lines matches only itself). Of the rows that hold the round, the one that resets last parks it, and a resume clears the limit under each saved name of that model (`savedLimitModelsFor`), so a second name cannot re-park it and a shorter limit cannot end the park while a longer one is still in force. Rows already saved under either name keep working; nothing stored changes. Other providers keep exact-name matching. Recorded in the register under LT-1361.

**Tests.** New cases in `loop-quota-model-routing.spec.ts` with a real in-memory ledger: an `auto` loop's `opus` limit holds a pinned `claude-opus-5-5` loop with no usage reading while a Sonnet loop continues; a pinned loop's `claude-opus-5-5` limit holds the `auto` loop and a resume clears both names; with `opus` (6 days), `claude-opus-5-5` (1 hour) and account-wide (2 hours) rows the loop parks until the 6-day reset; another account's Opus limit does not hold the loop; plus name-matching cases and a ledger `listActive` case. With the previous handler 2 of 12 routing tests failed; with the previous "newest row wins" choice the 6-day case failed; all pass with the fix. Test stand-in ledgers that the loop handler uses gained `listActive`.

**Review.** A first independent review found a spec type error, the "shorter limit ends the park" case and Bedrock-name false matches; all three were fixed. A second, fresh review returned PASS. Its one low note (a timed resume also clears a later limit saved by a chat under another Opus name just before the resume) and chat sessions' own exact-name lookup are listed as follow-ups, outside this loop finding.

**Checks run (this worktree).** `npm run test:quiet` on the routing, ledger, loop limit handler and coordinator usage-throttle specs: 4 files, 140 tests passed (test Mac); earlier in the round the same set plus the throttle, instance limit handler and loop invoker specs: 7 files, 331 passed. Gate results are in the next paragraph.

**Gates on the final tree (test Mac).** `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main and build:renderer all passed (exit 0; `loop-provider-limit-handler.ts` stays at 697 lines). Final focused run: `npm run test:quiet` on the routing, ledger, loop limit handler, coordinator usage-throttle, throttle, instance limit handler, loop invoker and Plan Queue route-usage specs plus the whole account-pool folder: 49 files, 991 tests passed. A full `npm run test:quiet` was not run: the change is confined to the loop's saved-limit lookup and a new read-only ledger method, every user of that ledger port is in the set above, and the test machines were queueing for over 30 minutes this round. `npm run register:archive -- --apply`: exit 0, nothing moved.

**Findings 2 and 3 (human authority, unchanged, not worked around).** 1b's Copilot recovery check needs an authorised GitHub Copilot account signed in to Copilot in a disposable test copy; check 9's Windows worker case needs an authorised Claude CLI account signed in on the disposable Windows copy that starts the Plan Queue worker. The runbook's remote Claude test child (`plan_queue_livetest_child_start` with a node) has no shell tool, so it cannot run check 9's `echo`, and it runs the installed Harness, not this branch. No dev app was started this round: the only open checks carry "Needs you" lines, and the code fix is proven by the tests above. Check 9 keeps its recorded pass on the test Mac (10 December).

**Stale plan text.** None of the listed direct changes contradicts this document.

## Evidence run — 2026-12-16 (queue item 101178, resumed, verifier round 1)

**Finding 1 (code, fixed).** A loop pinned to `claude-opus-5-5` downshifted to Sonnet at 95 % Opus use. Its next pre-round check looked the saved limit up for Sonnet only (the previous downshift); with the usage reading then missing the throttle answered `continue`, the coordinator dropped the downshift and dispatched `claude-opus-5-5` although another session had saved an `opus` limit (LT-1361). The pre-round block in `loop-coordinator.ts` now checks the loop's own model's saved limit again whenever a round leaves a downshift, before dispatch. Moving the throttle ahead of the saved-limit check was tried first and rejected: for OpenCode the usage read can change which model the next round resolves to, and two MiMo scope tests failed. New test in `loop-coordinator-usage-throttle.spec.ts` ("when a Sonnet downshift ends with no usage reading, the loop meets its own model's saved limit"; real coordinator and in-memory ledger): without the change the dispatched models are `['sonnet', 'claude-opus-5-5']`, with it `['sonnet']` and the loop parks.

**Finding 2 (code, fixed).** The automatic resume at a park's recorded reset ran a person's Resume override, which clears every saved name of the park's model, so it deleted a newer `opus` limit with ten minutes left and gave the round a throttle bypass. A resume now says who started it (`LoopResumeTrigger`, `user` or `limit-wake`, in `loop-coordinator.types.ts`). The handler's in-process timer and early-lift probe, the scheduler's local timer (`default-invokers.ts`) and the durable automation after a restart (`automation-system-action-dispatch.ts` through `resumeLoopRun`) pass `limit-wake`; `applyResumeOverride` (`loop-provider-limit-handler.ts`, renamed from `applyManualResumeOverride`) clears saved limits only for `user`. At the reset the park's own row has expired, and the probe clears the limits it lifted before it resumes, so a wake clears nothing and any row still in force re-parks the loop. Person-started resumes (Workboard, chat banner, mobile, CLI, thin client) keep clearing as before. New coordinator test ("the automatic resume at a park's recorded reset keeps a newer limit on the same model"): without the change an iteration starts after the timer and the `opus` row is gone; with it the loop parks again and the row stays. Also new: a scheduler test that the local timer resumes with `limit-wake` (fails if it passes `user`) and a `resumeLoopRun` test that the trigger reaches both resume calls. Changed expectations: the durable automation now resumes with `limit-wake` (`automation-runner.spec.ts`); the handler's in-process timer test now expects no limit cleared, and two test resume stubs now use `limit-wake` as production does. Recorded in the register under LT-1361.

**Review.** A fresh independent review returned PASS. Of its low notes: the scheduler-timer test gap is closed (test above), a comment that claimed every in-force row at a wake is newer was corrected (for other providers an older account-wide row can outlast the park; the loop then waits for it, which the ledger says is right). Kept as a deliberate choice: a person's Resume on a downshifted loop parked on a saved Sonnet limit can be stopped once more by a saved Opus limit when the round falls back to Opus; a second Resume clears it. Before this change that round started on the spent Opus week. Not changed (outside these findings, follow-up): a round that starts a new downshift in the same pass does not look up the Sonnet saved limit; the live usage reading that chose the downshift shows Sonnet has room.

**Checks run (this worktree, Windows PC).** `npm run test:quiet` on the loop limit handler, routing, coordinator usage-throttle, loop resume and scheduler specs plus the automations folder: 83 files, 1155 passed; then the default-invokers loop and handler specs: 2 files, 161 passed. `npm run checks`: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main and build:renderer all passed; after the last test and comment edits typecheck, typecheck:spec, lint and check:ts-max-loc passed again (`loop-coordinator.ts` 4019 lines, `loop-provider-limit-handler.ts` 700). Full `npm run test:quiet` (Windows PC, 12 m 44 s): 57,948 of 57,950 passed. One failure was this change's: `thin-client-command-executor.spec.ts` expected the thin client's loop resume with no trigger; it now resumes as `user`, the expectation was updated and the file passed (18 of 18). The other, `scripts/__tests__/livetest-register-archive.spec.ts`, fails on base too: the LT-1037 entry, archived to a stub, gained a "Findings, 14 December 2026" section on main (commit 7d4249334), which the stub check rejects; `npm run register:archive -- --apply` moved nothing (exit 0). Listed as a follow-up, not changed here.

**Findings 3 and 4 (human authority, unchanged, not worked around).** 1b's Copilot recovery check needs an authorised GitHub Copilot account signed in to Copilot in a disposable test copy; check 9's Windows worker case needs an authorised Claude CLI account signed in on the disposable Windows copy that starts the Plan Queue worker. A stand-in provider cannot show the real `read_session` call or the real worker shell. The "Needs you" line on 1b and the deferred entries below stand; check 9 keeps its recorded pass on the test Mac (10 December). No dev app was started this round: the only open checks carry "Needs you" lines, and the two code fixes are proven by the tests above.

**Stale plan text.** None of the listed direct changes contradicts this document.

## Evidence run — 2026-12-16 (queue item 101178, resumed, verifier round 2)

**Finding 1 (code, fixed).** A loop pinned to `claude-opus-5-5`, with Opus at 95 % and Sonnet at 7 % and a saved Sonnet limit, started its first round on Sonnet: the pre-round saved-limit check looked at the loop's own model (or the previous downshift), and a new downshift set Sonnet without looking Sonnet's saved limit up. The pre-round block in `loop-coordinator.ts` now checks the downshift model's saved limit before moving to it (skipped only when it is the downshift the first check already covered). New test "a loop does not downshift onto Sonnet while a saved Sonnet limit holds" in `loop-coordinator-usage-throttle.spec.ts`: before the fix the dispatched models were `['sonnet']`, after it `[]` and the loop parks with the Sonnet row kept.

**Finding 2 (code, fixed).** The early-lift probe cleared every saved limit in its park's scope, including a Fable limit saved after the usage reading it acted on. `clearActive` (`provider-limit-ledger.ts`) takes an optional `detectedAtOrBefore`, and the probe passes its reply's `takenAt` (`loop-provider-limit-resume-probe.ts` now hands the reply to `onLifted`; `clearKnownLimitGate` and `clearParkGates` pass the time on). Other callers pass nothing and clear as before. A newer limit survives and re-parks the resumed loop once. New tests: "an early resume keeps a Fable limit saved after the usage reading it acted on" (handler spec; before the fix the ledger was empty) and a ledger test covering all four clear scopes.

**Finding 3 (code, fixed).** A timed wake (`limit-wake`) still got the one-round throttle bypass. `applyResumeOverride` now adds it only for a person's Resume (`user`), so the woken round reads usage like any other. A reading from before the reset has a past reset and is skipped, so a loop is not stranded at its reset. New test "the automatic resume at a recorded reset reads usage first and parks on a spent week": before the fix the timer dispatched a round, after it the loop parks.

**Fresh-review findings (fixed).** Review 1: a failed usage refresh returns the last good reading with its old time (`retainLastKnownQuotaWindows`, confirmed in `provider-quota-service.ts`), so with finding 2's fix the probe would resume and immediately re-park every 3 minutes; the probe now ignores a reply taken before the park began (new test "a reply taken before the park began ... holds the park", which fails with the guard removed). One existing test fixture built its reply when the file loaded; its stub refresher now stamps the reply when fetched, as a real refresh does (`loop-quota-model-routing.spec.ts`). Reviews 2 and 3: when a saved-limit check moved a pooled loop to another account, the round still started (on the new downshift, or on a carried-over Sonnet downshift) without checking the new account; every saved-limit check in the pre-round block now goes round again on any outcome but "nothing found". Switches are capped per round and by a cooldown (`loop-account-failover.ts`), so this ends in a round or a park. New test (two cases, before the first round and after a Sonnet round): before the fixes the models were `['sonnet']` and `['sonnet', 'sonnet']`. Review 4 (fresh context): PASS, no actionable findings.

**Checks run (this worktree; tests and checks ran on the Windows PC).** Baseline before editing: the handler, coordinator usage-throttle and ledger specs, 128 passed. The three new regression tests failed before the fix (3 of 102, exit 1), passed after. `npm run test:quiet` on `src/main/orchestration`, `src/main/automations`, `src/main/core/system`, `src/main/instance`, `src/main/providers/account-pool` and the loop CLI, loop IPC, thin-client and Plan Queue route specs: 833 files, 11,661 passed (exit 0) on the final code. `npm run checks` on the final code: typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main and build:renderer all passed (exit 0); an earlier run failed only on file size (the handler at 704 lines, now 700; the coordinator at 4024, its ceiling). Full `npm run test:quiet` (17 m 37 s, before the last two account-switch edits and the fixture update): 57,998 of 58,000 passed; one failure was the fixture above (fixed, its folder passes), the other is `scripts/__tests__/livetest-register-archive.spec.ts`, the same base-branch failure as last round (all 15 complaints are about the archived LT-1037 stub that gained a section on main in `7d4249334`). A first full run was cut off by the command time limit and gave no result.

**Findings 4 and 5 (human authority, unchanged, not worked around).** 1b's Copilot recovery check needs an authorised GitHub Copilot account signed in to Copilot in a disposable test copy; check 9's Windows worker case needs an authorised Claude CLI account signed in on the disposable Windows copy. No dev app was started: the only open checks carry "Needs you" lines.

**Follow-ups (outside this round).** When the usage throttle itself parks and the account pool moves the loop to another account, the round still starts on the new account without checking that account's saved limits (existing behaviour, `loop-coordinator.ts` comment "'switched-account' (fresh session on the new account) → spawn this iteration"). Regular chat sessions' early-lift probe (`instance-provider-limit-handler.ts`) clears saved limits without a reading time; not checked for the same gap.

**Stale plan text.** None of the listed direct changes contradicts this document.

## Evidence run — 2026-12-16 (queue item 101178, resumed, verifier round 3)

**Finding 1 (code, fixed).** When the usage reading parked a pooled Claude loop and the account pool moved it to another account, the pre-round block in `loop-coordinator.ts` fell through and dispatched on the new account without meeting its saved limits. It now goes round again on every outcome but `skipped`, so the next pass checks the new account's saved limits and usage first. A fresh review found the same gap mid-round: a round that failed with a plan usage-limit error and moved to another account or provider retried at once on it. That retry now goes back to the top of the round loop (`clearInFlightIteration`, `continue iterationLoop`, the pattern the "round not admitted" path already uses); the fresh-session request the switch made stays pending, operator messages are leased again for the same round, and Copilot's recycle still retries at once. Switches stay capped per round and by a cooldown. New tests in `loop-coordinator-usage-throttle.spec.ts` with a real in-memory ledger: "a usage reading that moves a pooled loop to another account checks that account's saved limits first" (before: dispatched `['claude-opus-5-5']`; after: `[]`, parked) and "a usage-limit error that moves a pooled loop to another account checks that account before the retry" (before: two dispatches; after: one, then parked).

**Finding 2 (code, fixed).** The early-resume probe ended a park on a reply that showed only the recovered model's own week, and its clear then also deleted an independent account-wide saved limit. The probe (`startEarlyResumeProbe`, `loop-provider-limit-handler.ts`) now holds while an account-wide limit is saved for the account, unless the reply reports a plan window every model draws on (`snapshotReportsAccountWindow`, `loop-quota-throttle.ts`; paid credits do not count, a fresh review's point). The scheduled wake at the reset still fires, so nothing is stranded. Other providers have no model-scoped windows, so their behaviour is unchanged. New handler test "a reply that shows only the Fable week keeps an account-wide limit and holds the park" (before: the loop resumed and the account row was gone; after: held, both rows kept, and a reply that also shows the all-models week ends the park and both limits) and a unit test for the new check.

**Finding 3 (code, fixed).** `evaluateQuotaThrottle` kept the first equally full window, so a full five-hour window whose reset had passed hid a spent Opus week and the handler dropped the stale decision. The evaluator now (a) counts a window that reset after its reading at 0% with the existing `clearElapsedQuotaWindows` (`provider-quota-service.ts`), and (b) prefers a window still in force over one whose reset has passed. A first version that dropped elapsed windows was rejected after a fresh review showed Claude's monthly paid-credits entry then became the only signal and ended the loop through the overage guard; a unit test now covers that case. New tests: the coordinator test "a timed wake does not let an expired window hide a second spent window" (before: one round dispatched; after: parked) and two throttle unit tests. Two fixtures in `usage-monitor-source.spec.ts` read usage "as of" June 2025 with a Cursor cycle ending 1 July 2026, which has now passed; their cycle end is now 30 days ahead, keeping what each test checks.

**Finding 6 (full suite, passed).** The attachment test that timed out in the verifier's Windows full run passed in two full runs this round: 19.3 s and 27.4 s against its 60 s limit (`bounds reviewed authority across projects while measuring both and offering the next batch`). The final full run is listed below.

**Checks run (this worktree; tests and checks ran on the Windows PC).** The four new regression tests failed before the fixes (4 of 136, exit 1), and the mid-round test failed before its fix (exit 1). `npm run test:quiet` on `src/main/orchestration`, `src/main/automations`, `src/main/core/system`, `src/main/instance`, `src/main/providers/account-pool`, `src/main/mobile-gateway` and the quota IPC spec: 860 files, 11,999 passed (exit 0). Eight focused loop-limit specs after the last edit: 200 passed (exit 0). Full `npm run test:quiet` on intermediate versions: 58,076 of 58,076 twice (exit 0). On the final code: `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer; `loop-coordinator.ts` 4024 lines, `loop-provider-limit-handler.ts` 700); full `npm run test:quiet` 4311 files, 58,079 of 58,079 passed (exit 0, 15 m 52 s; the attachment test 24.1 s); `node scripts/generate-architecture-inventory.js --check` exit 0; `npm run register:archive -- --apply` moved nothing (exit 0).

**Fresh reviews.** Review 1 (FAIL): dropping elapsed windows let paid credits end the loop; fixed as above. Review 2 (FAIL): the mid-round switch, the reset-before-reading tie, and a fixture that no longer tested anything; all fixed. Review 3: PASS, no blocking findings; its note on paid credits counting as an account window was applied.

**Findings 4 and 5 (human authority, unchanged, not worked around).** 1b's Copilot recovery check needs an authorised GitHub Copilot account signed in to Copilot in a disposable test copy; check 9's Windows worker case needs an authorised Claude CLI account signed in on the disposable Windows copy. No dev app was started: the only open checks carry "Needs you" lines, and the code fixes are proven by the tests above.

**Follow-ups (outside this round).** Regular chat sessions' early-lift probe (`instance-provider-limit-handler.ts`, `snapshotShowsLimitLifted`, then `clearKnownLimitGate`) can clear the account-wide saved limit on a reply that shows only one model's week; loops share that ledger. A round that fails on a usage limit after writing to the workspace is replayed on the new account without a workspace check (existing behaviour).

**Stale plan text.** None of the listed direct changes contradicts this document.

## Evidence run — 2026-12-16 (queue item 101178, resumed, next pass, verifier round 1)

**Finding 1 (code, fixed; LT-1361).** Reproduced first: a new handler test with the real `LoopProviderLimitHandler`, its timer and an in-memory ledger (account-wide limit resetting last, a Fable limit resetting sooner, a Fable loop parked on the account's limit, a reply with only `claude.weekly` at 10%) failed on the unchanged code: the loop resumed early (exit 1, 1 of 78). The early-resume probe (`startEarlyResumeProbe`, `loop-provider-limit-handler.ts`) now calls `replyShowsClearedLimitsLifted` (`loop-provider-limit-scope.ts`): every saved limit the resume clears must show lifted in the reply, the account's own through an all-models plan window (the earlier rule) and a Claude model's own through that model's week with room (`quotaSnapshotEndsPark` for that model, every name of the model counted). Other providers have no one-model windows and keep their behaviour. A fresh review (FAIL) found that a presence-only check let a same-session loop whose chat moved to Sonnet clear a Fable limit the reply showed at 100%, because the park's clear list is fixed when it parks; the check now needs room, and a second handler test covers it (it fails with the presence-only check, 1 of 79, and passes now). In both tests a reply that also shows the Fable week with room ends the park and both limits. New unit tests in `loop-provider-limit-scope.spec.ts` (6). The reproduction and fix are recorded under LT-1361 in the register. `loop-provider-limit-handler.ts` is 699 lines (cap 700).

**Findings 2 and 3 (human authority, unchanged, not worked around).** The verifier's fresh Windows and test Mac copies on 16 December (06:25–06:28 UTC) both still report Copilot and Claude not signed in. 1b's Copilot recovery check needs an authorised GitHub Copilot account signed in to Copilot in a disposable test copy; check 9's Windows worker case needs an authorised Claude CLI account signed in on the disposable Windows copy. Both keep their "Needs you" lines and were not rerun; no dev app was started, because no other check is open and the code fix is proven by the tests above.

**Checks run (this worktree; tests and checks ran on the Windows PC).** Handler spec before the fix: exit 1 (1 of 78). Handler, scope and throttle specs after the first fix: 108 passed (exit 0). `src/main/orchestration`, `src/main/providers/account-pool`, `src/main/instance`, `src/main/core/system`: 751 files, 10,508 passed (exit 0). Full `npm run test:quiet` on the first fix: 4312 files, 58,085 passed (exit 0). Mutation check (presence-only rule): the new chat-moved test failed (exit 1), then the final code was restored. Final code: handler and scope specs 85 passed (exit 0); `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer); full `npm run test:quiet` 4312 files, 58,087 of 58,087 passed (exit 0, 9 m 33 s); `node scripts/generate-architecture-inventory.js --check` first reported the inventory out of date (exit 1: file line counts, including a spec a previous round grew), so it was regenerated with `npm run generate:architecture` and the check then passed (exit 0); `npm run register:archive -- --apply` moved nothing (exit 0).

**Fresh reviews.** Review 1: FAIL (the moved-chat case above; fixed). Review 2: PASS, no blocking findings. Its low notes: the hold can give up an early resume in the moved-chat case (safe; the scheduled wake still fires), and regular sessions save a five-hour limit under their model's name, which this probe can now lift early only on that model's own week (bounded by the row's reset).

**Stale plan text.** None of the listed direct changes contradicts this document.

## Evidence run — 2026-12-16 (queue item 101178, resumed, next pass, verifier round 2)

**Finding 1 (code, fixed; LT-1361).** Reproduced first: a new handler test with the real `LoopProviderLimitHandler`, its timer and an in-memory SQLite ledger (`claude.weekly` at 100% parks a first loop, which saves an account-wide limit; a second loop parks on that saved limit; the reply then shows only `claude.5h` at 5%) failed on the unchanged code: both loops resumed (exit 1, 1 of 80). Two rules let it through, both in `loop-quota-throttle.ts`: `snapshotReportsAccountWindow` accepted any all-models window, and `snapshotReportsParkWindow` required the window that parked the loop only when it was one model's own week. Now a Claude reply shows an account-wide limit lifted only when it reports both all-models windows (`CLAUDE_ACCOUNT_WIDE_QUOTA_WINDOW_IDS`, the rule `claudeUsageAccess` already uses), since a saved limit does not say which window set it; other providers keep any all-models window. A park that names its window holds until the reply reports that window. The scheduled wake at the reset still fires. In the new test both loops now hold and the limit is kept, and a reply with both windows with room ends both parks and the limit. Unit tests cover each rule; reverting either half fails its test (exit 1). Claude test replies that end a park now carry the five-hour window, as real replies do. Recorded under LT-1361 in the register.

**Finding 2 (generated inventory, fixed).** The previous round regenerated `docs/generated/architecture-inventory.json` while its edits were unstaged; the generator reads the git index, so the committed inventory kept the old line counts. This round generated it from a temporary index holding exactly the worktree's final content (`GIT_INDEX_FILE=<temp> git read-tree HEAD && git add -A`, then `generate-architecture-inventory.js --write`), leaving the real index untouched; `npm run verify:architecture` against that index: exit 0 (register 20,109 lines, handler spec 1,507).

**Findings 3 and 4 (human authority, unchanged, not worked around).** 1b's Copilot recovery check needs an authorised GitHub Copilot account signed in to Copilot in a disposable test copy; check 9's Windows worker case needs an authorised Claude CLI account signed in on the disposable Windows copy. Both keep their "Needs you" lines and were not rerun; no dev app was started, because no other check is open and the code fix is proven by the tests above.

**Checks run (this worktree; tests and checks ran on the Windows PC).** Reproduction test before the fix: exit 1. Throttle, handler and scope specs after the fix: 116 passed (exit 0); mutation runs for each half: exit 1 each, then restored. `npm run test:quiet` on `src/main/orchestration`, `src/main/providers/account-pool`, `src/main/instance`, `src/main/core/system`: 751 files, 10,512 passed (exit 0). `npm run checks` exit 0 (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer). Full `npm run test:quiet`: 4312 files, 58,089 of 58,089 passed (exit 0). `npm run register:archive -- --apply` moved nothing (exit 0). `npm run verify:architecture` (commit-equivalent index) exit 0.

**Fresh review.** PASS, no blocking findings. Its non-blocking notes: the stricter park-window rule can cost an early resume (never the scheduled wake) when a provider drops the parked window from a later reply, for example Copilot dropping a bucket that became unlimited, Codex publishing only its weekly window, or Cursor/Grok on-demand switched off.

**Stale plan text.** None of the listed direct changes contradicts this document.

## Deferred live checks

### 1b. Copilot: recovery pointer after "Compact now"

- **Steps:** on a computer whose dev copy has Copilot signed in (`getStartupCapabilities` shows `provider.copilot` ready), start a local Copilot session, state an exact detail (for example an error string), have a few more turns, run "Compact now", then ask for that detail.
- **Expected result:** the package carries `<context_recovery>` and the look-up sentence, and the agent calls `read_session` with `{"session": "self", "from": "before-last-compaction"}` and quotes the detail.
- **Why deferred:** on 10 December 2026 the test Mac copy reported "Copilot isn't signed in" (no `~/.copilot/config.json`); on 13 December 2026 the PC's Windows copy, which now has the Copilot CLI installed, also reports "Copilot isn't signed in". Signing a GitHub account into Copilot on a test computer is an identity step, and the owner cancelled the queue's repair for it. The verifier's fresh Windows and test Mac copies on 16 December 2026 (06:25–06:28 UTC) still reported `provider.copilot` disabled, problem not-signed-in.

### 9. Claude task list: the Plan Queue worker case on the Windows PC

- **Steps:** on the Windows PC's dev copy with a Claude account signed in and the setting on, start a Plan Queue job so a worker session starts; through the worker's shell tool run `echo $CLAUDE_CODE_ENABLE_TODO_TOOLS`.
- **Expected result:** the variable is empty in the worker session (chat sessions with the setting on still get the task tool).
- **Why deferred:** the PC copy has no Claude account signed in ("Claude isn't signed in"); signing an account in is an identity step. The same case passed on the test Mac copy on 10 December 2026 (resume round 6). The verifier's fresh Windows copy on 16 December 2026 (06:25 UTC) still reported `provider.claude` disabled, problem not-signed-in.

### 10 item 6. Cmd+Z on the Mac: not completed, won't complete

James dropped this check on 13 December 2026 ("ignore these tests ... mark them as not completed and won't complete"). Do not run it, do not ask for an Accessibility grant or Mac use for it, and do not count it as open. The record below is kept as history.


- **Steps:** on a Mac dev copy, with nothing focused press Cmd+Z on the real keyboard (or a synthetic OS keystroke that goes through the native Edit menu) after archiving a thread; then type in the message box and press Cmd+Z.
- **Expected result:** the first Cmd+Z reaches the app despite the Edit menu (the thread returns); in the message box Cmd+Z undoes only the typing.
- **Why deferred:** a debugging-port key event goes straight to the page and skips the native Edit menu, so it cannot answer this item (that route already passed on the test Mac on 14 November). On the test Mac, both the SSH session and the test Mac's own worker report `AXIsProcessTrusted false` and `CGPreflightPostEventAccess false`, so neither may post a keystroke; granting that is a System Settings (Privacy & Security, Accessibility) change only a person at that Mac can make. The other route is James allowing his own Mac for this one check.


> Plan Queue parked work: `queue/2026-10-10-oct-phase5-later-a2c3b4` — 25 commit(s), reason: round-limit.

## Merge note — 2026-12-15 (queue item 101178, resumed)

Main was merged into the queue branch. The only conflict was the generated architecture inventory; it was regenerated with `npm run generate:architecture` (after `generate:aliases` and `generate:ipc`), not merged by hand. `npm run checks` passed (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer) and the 55 spec files this branch touches passed (2047 tests). Checks 1b and 9 keep their "Needs you" lines and were not rerun. No new defects.

## Resume note — 2026-12-15 (queue item 101178, after the merge-conflict bounce)

The coordinator reported a conflict in `docs/generated/architecture-inventory.json` when merging main. Checked from the worktree: local `main` is still `7d4249334`, the merge base of this branch, so `git log HEAD..main` is empty and nothing is left to merge. `npm run generate:architecture` was rerun on the branch tree and changed nothing, so the committed inventory already matches the branch (it was regenerated, not hand-merged, in the earlier merge). `npm run register:archive -- --apply` ran and changed nothing (register size 1771401 bytes before and after). Checks 1b and 9 keep their "Needs you" lines and were not rerun; no dev app was started and no new defect was found.

## Merge note — 2026-12-16 (queue item 101178, merge-conflict bounce)

The coordinator's merge of `main` left two conflicts. `docs/plans/livetest-remediation-register.md`: both sides only added index rows in the same place (this branch LT-1344 to LT-1352 and LT-1358 to LT-1363; main LT-1356 and LT-1357); all sixteen rows are kept in number order, each with its own section, no duplicates. `docs/generated/architecture-inventory.json`: regenerated with `npm run generate:architecture`, not merged by hand, then regenerated again after staging (the generator reads the git index, so the unmerged register had dropped out of the first run); `generate:ipc` and `generate:aliases` changed nothing. `npm run register:archive -- --apply` changed nothing. Gates on the merged tree: `npm run checks` exit 0 (all seven checks, on the Windows PC); the 36 spec files this branch and the merge touch plus `scripts/__tests__/livetest-register-archive.spec.ts`, 1081 tests, exit 0; full `npm run test:quiet`, 4310 files and 58,067 tests, exit 0. Checks 1b and 9 keep their "Needs you" lines and were not rerun; no dev app was started and no new defect was found.

## Merge note — 2026-12-16 (queue item 101178, second merge-conflict bounce)

The coordinator's merge of `main` (two new commits, including the paused-reviewers Plan Queue fix) left one conflict: `docs/generated/architecture-inventory.json`, where both sides only changed the remediation register's line count. Regenerated with `npm run generate:architecture`, not merged by hand, and staged; `node scripts/generate-architecture-inventory.js --check` then verified it. `generate:ipc` and `generate:aliases` changed nothing, and `npm run register:archive -- --apply` changed nothing (register 1798690 bytes before and after). Gates on the merged tree: `npm run checks` exit 0 (all seven checks, on the Windows PC, 3 m 32 s); full `npm run test:quiet` exit 0, 4311 files and 58,072 tests (Windows PC, 32 m 14 s; the PC was busy, 3 workers), which covers the merged Plan Queue specs. A first targeted run on this Mac was cut off by the command time limit and gave no result. Checks 1b and 9 keep their "Needs you" lines and were not rerun; no dev app was started and no new defect was found.

## Merge note — 2026-12-16 (queue item 101178, third merge-conflict bounce)

The coordinator's merge of `main` (latest commit `2c73b76ca`, the multi-portal browser-login live test) left two conflicts. `docs/plans/livetest-remediation-register.md`: both sides only appended entry sections at the end of the file (this branch the LT-1344 to LT-1363 sections; main the LT-1372 stub that links its archived detail); both are kept, this branch's first, then LT-1372, with no conflict markers left. The index rows had merged on their own. The two duplicate anchors in the file (`lt-1067`, `lt-1120`) are already on `main` and were left alone. `docs/generated/architecture-inventory.json`: regenerated with `npm run generate:architecture` after the register was staged, not merged by hand; `node scripts/generate-architecture-inventory.js --check` verified it. `generate:ipc` and `generate:aliases` changed nothing, and `npm run register:archive -- --apply` moved nothing (register 1800551 bytes before and after). Gates on the merged tree: `npm run checks` exit 0 (all seven checks, on the Windows PC, 3 m 40 s); full `npm run test:quiet` exit 0, 4311 files and 58,072 tests (Windows PC, 16 m 21 s). A first full run was cut off by the 10-minute command limit and gave no result; it was rerun in the background and waited for. Checks 1b and 9 keep their "Needs you" lines and were not rerun; no dev app was started and no new defect was found.

## Merge note — 2026-12-16 (queue item 101178, fourth merge-conflict bounce)

The coordinator's merge of `main` (latest commit `3048e7062`, the keep-this-Mac-as-a-backup live test) left two conflicts. `docs/plans/livetest-remediation-register.md`: both sides only appended entry sections in the same place (this branch the LT-1344 to LT-1363 sections; main the LT-1374 and LT-1380 sections); both are kept, this branch's first, then main's, then the existing LT-1372 stub, with no conflict markers left. The index rows had merged on their own. `docs/generated/architecture-inventory.json`: regenerated with `npm run generate:architecture` after the register was staged, not merged by hand; `node scripts/generate-architecture-inventory.js --check` verified it (exit 0). `generate:ipc` and `generate:aliases` changed nothing, and `npm run register:archive -- --apply` moved nothing (register 1811898 bytes before and after). Gates on the merged tree, all on the Windows PC: the specs for the files main brought in (`run-staged.spec.ts`, `loop-verify-not-run.spec.ts`, `livetest-register-archive.spec.ts`: 48 tests; `remote-run.linux.spec.ts`: 35 tests) exit 0; `npm run checks` exit 0 (all seven checks, 1 m 43 s); full `npm run test:quiet` exit 0, 4312 files and 58,094 tests (8 m 1 s, run detached and waited for). Checks 1b and 9 keep their "Needs you" lines and were not rerun; no dev app was started and no new defect was found.

## Merge note — 2026-12-16 (queue item 101178, fifth merge-conflict bounce)

The coordinator's merge of `main` (six commits, latest `8422f2593`, the Plan Queue live test; also the test Mac restart actions and browser extension 0.2.69) left one conflict: `docs/generated/architecture-inventory.json`. Regenerated with `npm run generate:architecture`, not merged by hand, and staged. The files both sides changed (`provider-limit-ledger.ts`, `plan-queue-route-usage.spec.ts`, the remediation register) merged on their own with no conflict markers. `generate:ipc` and `generate:aliases` changed nothing. `npm run register:archive -- --apply` moved seven closed entries (LT-1277, LT-1278, LT-1282, LT-1286, LT-1287, LT-1289, LT-1314) to the archive (register 1898471 bytes before, 1879057 after); both files were staged and the inventory regenerated again from that index, then `node scripts/generate-architecture-inventory.js --check` verified it (exit 0). Gates on the merged tree, on the Windows PC: `npm run checks` exit 0 (all seven checks, 3 m 53 s); full `npm run test:quiet` exit 0, 4312 files and 58,154 tests (31 m 9 s; the PC was busy, 3 workers). Checks 1b and 9 keep their "Needs you" lines and were not rerun; no dev app was started and no new defect was found.

> Plan Queue parked work: `queue/2026-10-10-oct-phase5-later-101178` — 19 commit(s), reason: round-limit.

## Merge note — 2026-12-16 (queue item 101178, sixth merge-conflict bounce)

The coordinator's merge of `main` (two commits, latest `9a431e37a`, the automation account rules and worker install readiness live tests; documentation only, no code) left one conflict: `docs/generated/architecture-inventory.json`. Regenerated with `npm run generate:architecture`, not merged by hand, and staged; `npm run verify:architecture` then passed (exit 0). The remediation register and its archive merged on their own with no conflict markers. `generate:ipc` and `generate:aliases` changed nothing, and `npm run register:archive -- --apply` moved nothing (register 1879955 bytes before and after). Gates on the merged tree, on the Windows PC: `npm run checks` exit 0 (all seven checks, 1 m 45 s); full `npm run test:quiet` exit 0, 4315 files and 58,235 tests (8 m 35 s, run detached and waited for). Checks 1b and 9 keep their "Needs you" lines and were not rerun; no dev app was started and no new defect was found.
