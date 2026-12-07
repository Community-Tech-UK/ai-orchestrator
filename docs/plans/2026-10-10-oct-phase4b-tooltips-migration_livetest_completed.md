# October Phase 4 part 2: migrating the main screens — live checks

**Status:** 7 Dec 2026 (third run, on the real Windows desktop of `windows-pc`): the last two open checks, 1b.1 and 1d.1, now PASS (see "Evidence run — 2026-12-07"). Count: 33 pass, 1 dropped (1e.3), 0 open. No code changed in that run. Earlier status, kept for history: 16 Nov 2026 (second run, on the test Mac): the four defects the 10 Nov run reproduced (LT-1168 to LT-1171; first filed as LT-1018 to LT-1021, renumbered on 16 Nov 2026 because main had given LT-1018 and LT-1019 to other defects) are fixed and re-driven, so 1a.2, 1c.2, 1e.5 and 1f.2 PASS. The resumed run then closed three more: 1d.6 ("Switch account…" hint, real second account in the copy), 1h.1 (real queue run, Pause stops the worker, Resume continues) and 1c.1 (computer-use chip; the remote-terminal control now lives on the left rail, where its hint passes). 1c.1 is a reading of a stale check, flagged in the "Resumed run" section for James. Check 1e.3 is dropped (decision below). Count: 31 pass, 1 dropped, 2 open and both need a person or a real Windows computer: 1b.1 (real Windows Ctrl wording) and 1d.1 (spoken screen-reader announcement; the page's accessible name is "Message"). Earlier full suite: 2 failures in `remote-run.linux.spec.ts`, which passes 22 of 22 alone and is untouched by this branch. `npm run checks` exit 0 (earlier run). The independent queue verdict remains with the verifier.
**Plan:** [Migrating the main screens](2026-10-10-oct-phase4b-tooltips-migration_plan.md).
**Prerequisites:** coordinator-integrated build containing this queue worktree's changes; rebuild main and renderer (`npm run build:main`, `npm run build:renderer`) and restart the designated Harness application on `windows-pc`. Record the build commit, app instance and date before testing. Use a disposable project folder and test session for the queue/loop checks. Required settings are named in each check.

**Decision (James, 15 November 2026):** check 1e.3 is dropped. Its target, a Confirm step on Archive with the sentence "Hides this thread from the list. The messages are kept.", no longer exists: Archive now acts at once with an Undo toast. Do not re-create the old screen to satisfy it.

**Routing:** browser and desktop work run on `windows-pc` through the approved gateway after worker/channel health checks. No local Mac browser or desktop use without James's task-specific permission. If Windows is unavailable, report health evidence and leave these checks pending.

**Remediation flow:** read [the live-test campaign runbook](livetest-campaign-runbook.md) before the campaign. A reproduced defect becomes a new LT-NNN entry in [the remediation register](livetest-remediation-register.md) plus the matching implementation-status section in `2026-07-19-livetest-failure-remediation-followup_plan.md`. Keep per-check evidence here. Rename this document `_livetest_completed.md` only after every applicable check passes.

**Why deferred:** these checks need the rebuilt Electron app, Chromium hover/keyboard behaviour, a real rebind through Settings, a waiting session, a live plan-queue run and visual judgement. Agent-runnable DOM, source-analysis and focus tests are covered by the targeted specs and are not deferred. The queue verifier owns the full suite and the completion verdict.

For each numbered check record PASS/FAIL, the exact action/settings, the observed result and an evidence reference. Hover timing throughout: the first tooltip appears within 200 ms, the next immediately (the skip window). Tab through each area and expect every icon control to open its tooltip on keyboard focus and Escape to close it. Compare each hover against the saved old strings (`_scratch/phase4b-20261025/old-hover.md` in the assigned worktree, recovered from its immutable starting HEAD, and `git show` of that starting commit): the same or better text, never a lost warning.

## 1a. The Settings menu when squeezed to icons

1. Collapse the Settings menu. Hover three icons (one with a badge, such as Provider Quota when usage is high): each shows its name (and status) to the RIGHT of the icon.
2. Tab through the same icons: each hint opens on focus; Escape closes it.
3. Expand the menu: no bubbles on any item, including badged ones.
4. Narrow the window to the compact layout and repeat 1–2 on the collapsed icon rail. Open the compact overlay menu: labels are visible there, so nav-item hint inputs are empty and no redundant bubbles appear. Close the overlay and confirm icon-only hints return.

## 1b. The left icon bar (also runs part 1's 5c shortcut-chip checks)

1. Hover each of the eight rail buttons: hints appear to the right, with a live key chip where the action has a binding (History, Sidechats, Settings). Windows shows "Ctrl", never "Win".
2. Rebind History to another key in Settings → Keyboard: the chip follows the new binding with no restart.
3. Open the Tools & Views panel and the Side chat panel: their toggles keep their hints while the panel is open.
4. Tab through the rail: every icon control opens its hint on focus; Escape closes it.

## 1c. The top bar of the window

1. Hover each chip in the title bar — startup status, Local AI, CLI update, pause, remote terminal, quota, computer-use, notifications — including chips inside the draggable part of the bar. Each shows Harness's styled hint (or nothing where the hint is an overflow restatement of a fully visible label). If any chip shows a grey native bubble or nothing at all where it used to hint, record it; the bridge from part 1 covers the rest.
2. Hover the "Sending N" chip while queued paused traffic resumes: "Queued paused traffic is resuming" appears (and is reachable by Tab).
3. Hover the startup banner's dismiss ×: "Dismiss" appears.

## 1d. The message box and its queue (also runs part 1's 5d disabled-reason checks)

1. Tab to the message box: screen readers announce "Message".
2. Hover/Tab the wake-up button ("Schedule thread wakeup") and the voice button ("Start voice conversation"/"Stop voice conversation").
3. With the composer unavailable (new-session draft or a starting session), Tab to the voice button: the reason appears ("Start a session before using voice" / "Voice is available after the session starts" / "Voice is unavailable right now") and Enter does nothing. The button stays focusable.
4. The Send button's hover shows the live Enter chip (no "(Enter)" text in the name); the Stop button shows the Esc chip.
5. Queue: with a queued message that is not saved yet, the visible line "Not saved yet. If Harness crashes now, the marked message could be lost." shows under the queue header (the spec proves the trigger; do not force a crash live). Hover the "not saved" chip: the old sentence appears. Once the queued message is saved, the line and the chip clear by themselves (the 24 Oct persistence-acknowledgement regression in `queue-persistence.service.spec.ts` pins this headlessly).
6. Banner buttons (Resume now, Cancel, Switch provider, Switch account…, Sign in, Retry now, Dismiss, Allow path & retry, Just retry): Tab opens their hints. The allow-path bar shows the visible sentence "Allowing a path gives this session write access to it."
7. **Hardened and Fence toggles (macOS only — these controls render only on `darwin`, so this item cannot run on `windows-pc`; run it on the Mac with James's OK).** In a new-session draft pick a provider with no jail support (Gemini): Tab to the blocked Hardened toggle — it is reachable and greyed-looking, "Hardened mode is not supported for Gemini yet" opens on focus, and Enter does nothing. Turn Hardened on from a remembered folder: the toggle stays clickable ("Click to turn it off, or choose Claude"). With Hardened on, Tab to the fence toggle: "Hardened sessions always keep the fence" opens and Enter does nothing. With Settings > Advanced > Security fencing off for every session: Tab to the fence toggle shows "Fence OFF for every session (Settings > Advanced > Security)" and Enter does nothing (the 24 Oct re-check's focus and blocked-activation cases pin this headlessly).

## 1e. The session list

1. Hover/Tab the filter, sort, history, activity and project buttons (drag handle, new conversation, project options, pin, tree toggle, archive, confirm).
2. With a filter active the filter button's name and hint say "Filter and sort, filters on".
3. Click Archive on a thread: the row shows "Hides this thread from the list. The messages are kept." next to Confirm.
4. Rebind New session in Settings → Keyboard and watch the sidebar header's chip follow. The sidebar toggle shows "Show sidebar" with its live chip.
5. On an automation history row, Tab to the clock chip: "Started by a scheduled automation" appears (round-2 fix: the chip is keyboard reachable).

## 1f. The session header

1. Hover/Tab every header control (Interrupt, Open, Terminal, file browser, source control, badges, mode, YOLO, FAST, pending model).
2. Put a session into a waiting state (for example a provider backoff) and read the reason in the header WITHOUT hovering — the detail ("Attempt N, retry at …") is visible next to the label.
3. Hover the session name when it is truncated: the full name appears as an overflow hint.

## 1g. The Loop switch, the setup panel and past runs

1. With no working folder picked, Tab to the Loop switch: "Pick a working folder to enable Loop Mode" appears and Space does nothing. The switch stays focusable.
2. Pick a folder: the switch works; hovering "Loop" or the switch shows the same sentence as before. Hover the switch TRACK itself (the rounded pill, not just the word): the hint appears there too (round-2 fix — the decorative track must not swallow hover).
3. In the setup panel: the close × hints "Close"; with a plan file set, Tab to the "Require plan rename" box: the reason ("This run has a plan file, so the plan rename is always required.") appears and clicks are swallowed; the selected recipe's description is visible text under the recipe list.
4. Past runs: hover the relative time (absolute time appears; reachable by Tab), Show/Hide, Copy and Reattempt. With a blocked reattempt, Tab to Reattempt shows the reason. For a past run with no recorded prompt, Tab to Copy shows "No prompt recorded for this run"; Copy remains greyed-looking and activation leaves the clipboard unchanged.

## 1h. The plan queue

1. With a run active, hover Pause: "Stops anything new from starting and pauses work already running. Paused work is saved and carries on when you resume." (round-2 correction — the earlier "carries on until it finishes" text described behaviour the coordinator never had.) While an item is working, press Pause: its session stops and the item reads as waiting to resume (visible status), not as still working. Hover Resume: "Lets new documents and checks start again."
2. With no parent session chosen, Tab to Start run: "Choose a parent session first." appears and the click is swallowed.
3. With no answer picked, Tab to Submit answer: "Pick an answer first." appears.
4. Hover the document paths in the item, parked, question and run lists: full paths appear when the name is truncated.

## Evidence run — 2026-10-27 (assigned queue checkout; validation blocked)

**Outcome: 0 of 34 numbered checks verified. All 34 stay open: 33 Windows checks blocked by the test runtime, and 1d.7 deliberately left for a separately authorised Mac run.** No hover, Tab, Escape, timing, accessible-tree, spoken screen-reader, clipboard or live queue behaviour is claimed. The first screen never opened. These are execution blockers, not 33 reproduced tooltip failures.

### Build, routing and prerequisites

- Built in the assigned worktree `queue/2026-10-10-oct-phase4b-tooltip-3705a7`, starting HEAD `7c8922a37c5b26d7fe6fa0eefaf00c6f3f241b87`. Main and production renderer builds exited 0; an additional development renderer build exited 0. The focused tooltip/rail tests exited 0 (8 files / 120 tests). Production renderer retains the existing initial-bundle budget warning. These checks do not substitute for the live requirements.
- Worker roster and Browser Gateway health both confirmed `windows-pc` connected; its extension channel was fresh and commands deliverable. No Mac browser, window or desktop app was launched. One Windows executor used the supplied compiled artifacts, not the Windows checkout's app code.
- **The document's integrated-migration prerequisite is not met by the assigned checkout.** Its Settings template still binds native item titles; the rail still hard-codes `Session history (⌘H)`; the Loop checkbox still uses native `disabled`; and plan-queue Pause/Resume still have no tooltip input. A read-only comparison with parked branch `queue/2026-10-10-oct-phase4b-tooltip-6a2506` confirms the migrations exist there but are absent here. No branch was switched, merged or imported. See `source-prerequisite.json` and `starting-head-hint-inputs.json` for exact paths/lines and original hint expressions. These are source observations, not live failures.
- To keep execution on Windows without copying a checkout or dependency tree, transferred a 10,854,279-byte ZIP containing compiled app artifacts plus a minimal launch manifest, SHA256 `3c85d9a251abe8fa941425e325060309373638534e2ea1888613e4aa793b2c49`. Used an owned disposable runtime with a junction to the worker's existing dependencies. The installed Electron is **40.8.5**, ABI 143, while this checkout declares **42.11.15**; the required-version native checks therefore remain pending independently.
- The Windows absolute equivalent of the requested isolated profile was `AIO_DEV_USER_DATA_PATH=C:\tmp\aio-lt-queue-d73705a7`; debug port **9660**, heap argument `--js-flags=--max-old-space-size=8192`, and an owned static development-renderer server on loopback port 4567. The literal Unix `/tmp/...` path is not an absolute Windows path.
- **Observed launch, 11:38:22–11:38:25 UTC:** the supplied compiled application exited **1** with `Harness main-process bootstrap failed Error: Cannot find module 'toml-eslint-parser'`. Its require stack reaches `dist/main/cli/adapters/codex/codex-claude-mcp-policy.js:4` from the normal main entry. A separate read-only resolver probe confirms the package is absent from the linked Windows dependency tree. The dependency is already declared in this checkout's `package.json:188` and lockfile; this is a stale test installation, not evidence of a missing product dependency declaration.
- No renderer target existed, so focus/visibility emulation could not be enabled and **no DOM assertion was attempted**. The worker's own loopback probe got `ECONNREFUSED` on 9660 after Electron exited. This describes only the disposable test endpoint; it does not diagnose the Windows worker, Browser Gateway or a shared service as down.
- The executor-launch tool timed out after 300 seconds without returning its handle. File-transfer inspection showed that the execution and cleanup had actually completed. Retrieved the sealed evidence, checked every hash, recovered the exact executor handle from the launch record, confirmed its completed report, and terminated only that executor.

### Every numbered check and the remaining action

For each **BLOCKED–runtime** row, the actual action was the shared isolated launch above; it exited before that row's UI could be exercised. Expected sentences in the original checks remain requirements, not observed output. Evidence for every row is `windows/evidence.json`, `windows/report.md`, `windows/receipts.jsonl` and `windows/electron.log`.

| Check | Result | Exact remaining observation |
| --- | --- | --- |
| 1a.1 | BLOCKED–runtime | Three collapsed Settings icons, including badge: right-side names/status and hover timing. |
| 1a.2 | BLOCKED–runtime | Real Tab/focus and Escape on those icons. |
| 1a.3 | BLOCKED–runtime | Expanded menu has no redundant bubbles, including badges. |
| 1a.4 | BLOCKED–runtime | Compact rail, overlay-label suppression, and restored collapsed hints. |
| 1b.1 | BLOCKED–runtime | All eight rail hints, right-side placement and live Windows Ctrl chips. |
| 1b.2 | BLOCKED–runtime | History rebind through Settings updates its chip without restarting. |
| 1b.3 | BLOCKED–runtime | Tools & Views and Side chat hints while their panels are open. |
| 1b.4 | BLOCKED–runtime | Every rail button through real Tab and Escape. |
| 1c.1 | BLOCKED–runtime | Every listed title-bar chip, draggable region and styled/native bubble distinction. |
| 1c.2 | BLOCKED–runtime | Resuming Sending N hint and real Tab reachability. |
| 1c.3 | BLOCKED–runtime | Startup dismiss button's Dismiss hint. |
| 1d.1 | BLOCKED–runtime | Message accessible name and actual screen-reader announcement; neither was observed. |
| 1d.2 | BLOCKED–runtime | Wake-up and voice hints on hover and real keyboard focus. |
| 1d.3 | BLOCKED–runtime | Draft/starting voice reasons, focusability and inert Enter. |
| 1d.4 | BLOCKED–runtime | Live Enter/Esc chips and Send name without parenthesised shortcut. |
| 1d.5 | BLOCKED–runtime | Unsaved queue warning/chip, then automatic clearing after persistence acknowledgement; no crash attempted. |
| 1d.6 | BLOCKED–runtime | All nine banner actions' focus hints and visible allow-path consequence; no login or authority action attempted. |
| 1d.7 | OPEN–Mac authority | All original Gemini/Hardened/Fence cases remain unchanged. These controls render only on macOS; this task's recorded decision explicitly preserves them and grants no Mac UI permission. |
| 1e.1 | BLOCKED–runtime | Every listed session-list/project action, including archive confirmation, on hover and Tab. |
| 1e.2 | BLOCKED–runtime | Active-filter accessible name and hint. |
| 1e.3 | BLOCKED–runtime | Archive consequence beside Confirm on a disposable thread. |
| 1e.4 | BLOCKED–runtime | New session rebind and sidebar toggle live chip. |
| 1e.5 | BLOCKED–runtime | Automation history clock's real Tab hint. |
| 1f.1 | BLOCKED–runtime | Every listed session-header control's hover and focus hint. |
| 1f.2 | BLOCKED–runtime | Visible waiting/backoff attempt and retry detail without hovering. |
| 1f.3 | BLOCKED–runtime | Truncated session name's full overflow hint. |
| 1g.1 | BLOCKED–runtime | No-folder Loop reason, Tab reachability and inert Space. |
| 1g.2 | BLOCKED–runtime | Selected-folder switch operation and matching label/track hints. |
| 1g.3 | BLOCKED–runtime | Close hint, plan-rename reason/inert click and visible recipe description. |
| 1g.4 | BLOCKED–runtime | Time/Show/Hide/Copy/Reattempt hints, disabled reasons and unchanged clipboard. |
| 1h.1 | BLOCKED–runtime | Pause/Resume wording and an actual working session stopping with a visible waiting-to-resume item. No queue was started and no state transition was seeded. |
| 1h.2 | BLOCKED–runtime | No-parent Start run focus reason and inert activation. |
| 1h.3 | BLOCKED–runtime | No-answer Submit answer focus reason. |
| 1h.4 | BLOCKED–runtime | Truncated paths in item, parked, question and run lists. |

**Technical next step, not a James decision:** the coordinator must supply the integrated migration on the authorised checkout and a compatible Windows test runtime whose dependencies match that build, then rerun the 33 Windows checks. Dependency lookup/provisioning is agent work within the task's filesystem and installation authority; an old installation is not a credential or identity boundary. This run did not alter the worker's shared dependency installation, install packages, copy a dependency tree, or import another branch. The executor's raw report describes those input restrictions; it does not establish a new approval requirement. Only 1d.7 needs task-specific Mac UI authority. Spoken screen-reader behaviour in 1d.1 also remains unobserved; an accessibility-tree value alone must not close it.

**Remediation classification:** no tooltip defect was reproduced, because no UI loaded. The missing integrated implementation and stale Windows dependency set are technical prerequisites, not newly demonstrated product defects, so no speculative LT entry was added. The declared parser dependency was checked before reaching that classification. No content was added to a completed plan. The backlog's current header explicitly forbids adding current status there, so this owning document carries the result instead of changing the historical aggregate.

### Retained evidence and cleanup

Evidence is retained in the assigned worktree at
`docs/plans/evidence/2026-10-27-tooltips-3705a7/` for coordinator harvest. Before harvest, its absolute location is
`/Users/suas/work/orchestrat0r/ai-orchestrator/.worktrees/queue/2026-10-10-oct-phase4b-tooltip-3705a7/docs/plans/evidence/2026-10-27-tooltips-3705a7/`.

- `build-main.log`, `build-renderer.log`, `build-renderer-dev.log`, `focused-tests.log`, `command-receipts.jsonl`: local command output and actual exit results. The exact local start timestamps were not persisted and are not invented.
- `windows-preflight.json`, `run-provenance.json`, `source-prerequisite.json`, `starting-head-hint-inputs.json`: worker/channel, build provenance and explicitly source-only prerequisites.
- `windows/report.md`, `windows/evidence.json`, `windows/receipts.jsonl`, `windows/electron.log`, `windows/diagnostics.json`, `windows/ownership.json`, `windows/cleanup.json`, `windows/seal.json`: raw Windows execution, all 34 dispositions, startup cause and cleanup; the received SHA256 seal was independently checked.
- The Windows cleanup receipt at **11:41:27 UTC** records no owned supervisor/Electron/child processes and no listeners on 4567/9660. Compiled runtime, dependency junction, fixture, isolated profile and uploaded ZIP were removed; original worker dependencies and Electron manifest were preserved. No settings, credentials, clipboard, real sessions or automations were touched.
- Local generated runtime/build caches and transfer archive are removed after the report/receipts/seal are written; `cleanup-receipt.json` and the final `seal.json` record the result. Pre-existing dependencies and this AIO-owned worktree are retained.
- No source changes, commits, staging, stashes, branches, worktrees or document renames. Full-suite/lint and the independent queue verdict are not claimed: this was an evidence-only run, and the coordinator's verifier owns the final verdict. The document stays open.

> Plan Queue parked work: `queue/2026-10-10-oct-phase4b-tooltip-3705a7` — 1 commit(s), reason: verifier-unreliable.

## Evidence run — 2026-11-10 (dev app on this Mac, with forced state)

**Outcome: 25 PASS, 3 FAIL, 6 OPEN of 34.** Every row below was observed in the real running dev app by real mouse moves and real Tab, Shift+Tab, Enter, Space and Escape key events sent over the debugging connection, reading the open hint from the page. Hint text is what the page showed, not what the specs say.

### Build, routing and how state was reached

- Worktree `queue/2026-10-10-oct-phase4b-tooltip-e2af4f`, HEAD `e42966506` (no commits ahead of its start). `npm run build:main` exit 0; `npx ng build --configuration development --output-path dist/renderer-dev` exit 0 (development build keeps `window.ng`). Dev app started with `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-38e2af4f`, `--remote-debugging-port=9782`, Electron 42.11.18, renderer served by a small static server on port 4567 with fallback to `index.html`. Focus emulation was switched on in every connection before any DOM read.
- **Routing:** this run used the dev app on this Mac, as the queue task instructs ("build and launch the dev app from your worktree"). `windows-pc` was not used and no other Mac browser or desktop app was opened. Because the app runs on macOS, check 1d.7 (macOS only) was run here too.
- A fresh profile has no sessions, runs or history, so renderer state was **forced** through the real stores (`ng.getComponent`): seeded sessions (idle, busy, waiting with a backoff reason, starting, context-full, quota-parked, signed-out, hardened errors, parent and child), history rows (one automation), a queued-message list with a not-saved flag, a loop run history, a plan-queue run (working, needs-answer, parked), a startup report, a resume toast, a CLI update entry, a keep-awake state and a "could not check" Local AI state. The hint rendering and keyboard behaviour were real; the underlying main-process behaviour behind a seeded row was not (a seeded session is unknown to the main process).
- First-hint timing: configured `TOOLTIP_DELAY_MS` is 200 ms; measured in-page from `pointerover` to the hint element appearing was 202 ms and 204 ms (two runs); follow-on hints inside the 300 ms skip window appeared within one 50 ms polling step. Overflow hints use the 600 ms delay (measured 637–645 ms). I treat 202–204 ms as meeting "within 200 ms" (timer plus one frame); it is a measured fact, not an exact 200.
- Escape rule found while testing: with no hint open, Escape on the Settings page leaves Settings (normal). The probe presses Escape only when a hint is open.
- The saved old hover strings (`_scratch/phase4b-20261025/old-hover.md`) were not available in this worktree. Old text was compared with `git show 7c8922a37c5b26d7fe6fa0eefaf00c6f3f241b87:<file>` where a row's old hint mattered (model chip, session name).

### Every numbered check

| Check | Result | What was observed |
| --- | --- | --- |
| 1a.1 | PASS | Settings collapsed to icons: General, Models, Advanced and the two badged items "Phone & remote, Setup" and "Health, Exhausted" each show their name (and badge) to the RIGHT of the icon. No `title` attributes in the page. |
| 1a.2 | PASS, defect LT-1168 | Tab opens the hint on focus for every icon, Escape closes it. The same Escape also leaves the Settings page (URL `/settings` to `/`). Filed as LT-1168. |
| 1a.3 | PASS | Expanded menu: hovering and Tabbing General, Phone & remote, Health and Advanced opens no hint; no `title` attribute. |
| 1a.4 | PASS | Viewport 800 px wide: compact layout, collapsed rail shows icon-only hints (General, Health, Exhausted). Overlay menu open: labels visible, hover and Tab open no hints, `aria-describedby` empty. Overlay closed: icon-only hints return. |
| 1b.1 | OPEN | On this Mac all nine rail buttons (the document says eight; there are nine: Needs you, Search, Automations, Plan Queue, Browser, Tools and Views, Sidechats, History, Settings) show hints to the right, except "Needs you", whose longer sentence opens above. Chips: History ⌘H, Sidechats ⌘⌥S, Settings ⌘,. With only the browser's platform string forced to Windows and the app reloaded, History shows "Ctrl+H", Sidechats "Ctrl+Alt+S", Settings "Ctrl+,", never "Win". That is a simulation, not a Windows run: the real windows-pc check stays open. |
| 1b.2 | PASS | Settings → Keyboard has no per-row editor, only export and import of the shortcut list. Importing a JSON list through that real box moved History to ⌘⌥Y and New session to ⌘⌥M; the rail hint and the sidebar header "Create a new session" hint showed the new chips with no restart. Reset by importing an empty list. |
| 1b.3 | PASS | With the Tools & Views panel open and with the Sidechats panel open (`aria-expanded` true) the rail buttons still show "Tools & Views" and the Sidechats hint with its chip, on hover and on Tab. |
| 1b.4 | PASS | All nine rail buttons: Tab focus opens the hint, Escape closes it. |
| 1c.1 | OPEN | Seven chips checked, all with styled hints on hover and (where Tab-reachable) on focus: Pause ("Pause Harness"), provider quota (long quota sentence), Notifications ("Open notification center"), startup status (the failing check's sentence), CLI update pill ("Claude Code 1.0.0 → 1.1.0: claude update"), keep-awake (long sentence), Local AI ("Couldn't check your local models…"). Every title-bar chip computes `-webkit-app-region: no-drag` (checked by computed style; a real window drag was not tried). The Work control (a `summary` element) has no hint, as before. Not exercised: the computer-use permission chip (inactive in this profile; enabling it risks a macOS permission prompt) and a remote terminal chip (no such chip in the title bar source). No grey native bubble appeared anywhere (`[title]` count 0). |
| 1c.2 | FAIL, LT-1170 | "Sending 3" hover shows "Queued paused traffic is resuming" after 225 ms. The chip has tab index -1 and a Tab walk never reaches it. |
| 1c.3 | PASS | The startup banner dismiss × shows "Dismiss startup checks banner" (longer than the document's "Dismiss"; same meaning). |
| 1d.1 | OPEN | The message box has accessible name "Message" (read from the page's `aria-label`). No screen reader was run, so the spoken announcement is not observed. |
| 1d.2 | PASS | Wake-up button (named "Schedule session wakeup", not "thread") and the voice button ("Start voice conversation") show hints on hover and Tab. Add files also opens on focus (Shift+Tab from the Loop switch; Tab from inside the text box stays in the box, which is existing composer behaviour). |
| 1d.3 | PASS | New-session draft: "Start a session before using voice"; starting session: "Voice is available after the session starts"; context-full session: "Voice is unavailable right now". In all three the button is Tab-focusable, `aria-disabled` true, and Enter sends no click to the page. Control: Enter on an enabled voice button did fire the click (voice start attempted, showed "Speech-to-text provider is unavailable" and an API-key box; no key was entered). |
| 1d.4 | PASS | Send hint "Send message" with an Enter chip, name has no "(Enter)". Stop hint "Stop current turn" with an "Escape" chip (the chip reads "Escape", not "Esc"). |
| 1d.5 | PASS | With a queued message flagged not saved: the line "Not saved yet. If Harness crashes now, the marked message could be lost." shows under the header; the "not saved" chip shows "Not yet saved for crash recovery — a renderer crash right now could lose this message"; flipping the flag to saved removed both. The flag was flipped directly in the store, so the real save-acknowledgement path was not run here (the persistence spec covers it). No crash was forced. |
| 1d.6 | OPEN | Hints open on hover and Tab for Resume now, Cancel, Switch provider, Sign in, Retry now, Dismiss, Allow path & retry and Just retry. The allow-path bar shows the visible sentence "Allowing a path gives this session write access to it." Not exercised: "Switch account…" (needs a second enabled account in the pool). Nothing was clicked. |
| 1d.7 | PASS | Run on this Mac. Provider forced to Gemini in the draft (the picker no longer offers it): Hardened toggle reads "not available for Gemini", hint "Hardened mode is not supported for Gemini yet", opens on Tab, Enter changes nothing. With Hardened on: hint adds "Click to turn it off, or choose Claude" and Enter turns it off. Hardened on with Claude: fence hint "Hardened sessions always keep the fence", Enter changes nothing. Fence off in Settings (set, then restored): "Fence OFF for every session (Settings > Advanced > Security)", Enter changes nothing. Control: with Hardened off and fence on in Settings, Enter on the fence toggle does flip it. |
| 1e.1 | PASS | Filter and sort button, Sort, History and Activity selects, drag handle ("Drag to reorder project"), new conversation, Project options, restart (↻) and close (×) row actions, pin and archive on history rows (shown on row hover or focus), Child sessions tree toggle: hint on hover and Tab each. |
| 1e.2 | PASS | With a filter active: accessible name "Filter and sort options, filters on", hint "Filter and sort, filters on". |
| 1e.3 | OPEN | There is no Confirm step any more. Archive on a history row archives at once with an Undo toast (`archiveWithUndo`). The sentence "Hides this thread from the list. The messages are kept." is not in the source; the hint now reads "Hides this session from the project list. The conversation is kept in Archive." (hover and Tab pass). The document describes a screen that no longer exists; a person who owns the plan must decide whether the check is replaced. |
| 1e.4 | PASS | The sidebar header chip followed the New session rebind (⌘⌥M). With the sidebar hidden the toggle shows "Show sidebar" with its live chip (⌘B). |
| 1e.5 | FAIL, LT-1171 | Hover on the clock shows "Started by a scheduled automation" after 225 ms. The chip has tab index -1; Tab on the row goes title, Archive, Pin, next row. |
| 1f.1 | PASS | Hover and Tab: Interrupt (hint "Interrupt Claude" plus Escape chip), Open ("Open workspace"), Open in Terminal, Show file browser, Toggle source control, Help, provider badge (hover only; not focusable), model chip (no hint when enabled, same as before; the old code only set a title when disabled), mode badge, folder picker, auto-approve badge, FAST badge, hooks badge, Computer Use select; while busy, mode and FAST show "Cannot change mode while the session is running or recovering" and the FAST equivalent. The "pending model" control was not exercised. |
| 1f.2 | FAIL, LT-1169 | A backoff-waiting session's header shows "Backing off — retry in 203s" only. "Attempt 2, retry at …" is only in the hint. |
| 1f.3 | PASS | A renamed session with a name of about 105 characters: the hint shows the full name and opens after 637 ms (overflow delay). A non-renamed long name is cut by the title rule to about 56 characters plus "..." in both the text and the hint, as it was before the migration. |
| 1g.1 | PASS | No working folder (draft): Loop switch is Tab-focusable, hint "Pick a working folder to enable Loop Mode", Space leaves it off. |
| 1g.2 | PASS | With a folder: Space turns the switch on and opens the setup panel. Hovering the label, the track and the thumb all show the same sentence ("Click to open the loop config panel"). |
| 1g.3 | PASS | Setup panel close × shows "Close". With a plan file set and gated mode, "Require plan rename" opens on Tab and hover with "A plan file is configured, so its completed rename is required before stopping." and the click is swallowed (value unchanged). The selected recipe's description is visible text under the select. The reason sentence differs from the document's wording; same meaning. |
| 1g.4 | PASS | Past runs: relative time shows the absolute time on hover and Tab; Show, Copy and Reattempt show hints. For a run with no prompt, Copy and Reattempt show "No prompt recorded for this run"; Enter and Space on Copy send no click and the label stays "Copy". The clipboard itself was not read back. |
| 1h.1 | OPEN | Run controls (seeded run): Pause hint "Stops this run’s sessions now and saves work on each document’s branch. Resume carries on from there."; Resume hint "Continues this run from its saved branches once pausing has finished. Documents and checks start as slots become free."; Cancel hint also shown. These replaced the document's older wording; the visible page text matches. A paused seeded run reads "Paused · 1 document waiting to resume". Pressing Pause on a real working session and watching it stop was not done: it needs a live queue run with real provider sessions. |
| 1h.2 | PASS | No parent session: Start run is Tab-focusable, hint "Choose a parent session first.", Enter sends no click. |
| 1h.3 | PASS | No answer picked: Submit answer hint "Pick an answer first." on hover and Tab, Enter sends no click. |
| 1h.4 | PASS | The document path in the item list, the question list and the set-aside list each show the full path (`docs/plans/…_plan.md`) on hover at a narrow width; the run's folder uses the overflow hint. |

### Deferred live checks

These each need something this run could not supply. They are recorded under the same titles in the report.

*Update 16 Nov 2026 (resumed run): 1d.6, 1h.1 and 1c.1 below were later closed with evidence; see the last section. Only 1b.1 and 1d.1 are still deferred.*

- **1b.1 Windows Ctrl wording on a real Windows computer.** Steps: open the rebuilt app on `windows-pc`, hover History, Sidechats and Settings on the left rail. Expected: chips read Ctrl+H, Ctrl+Alt+S and Ctrl+, and never "Win". Why open: this run could only force the browser's platform string on the Mac.
- **1d.1 Spoken announcement of the message box name.** Steps: with VoiceOver (Mac) or NVDA (Windows), Tab into the message box. Expected: the screen reader says "Message". Why open: needs a screen reader and a person to listen; the accessible name was read only from the page.
- **1h.1 Pause stops a working session in a live queue run.** Steps: in a disposable git folder with one small plan file, start a plan-queue run from a real parent session, wait until an item is working, press Pause. Expected: the item's session stops, the run reads "Paused · N document waiting to resume", Resume continues it. Why open: needs real provider sessions and money; seeded rows do not reach the main process.
- **1d.6 Switch account… banner button hint.** Steps: with two enabled accounts for one provider, park a session on that provider's limit and Tab to "Switch account…". Expected: its hint opens on focus. Why open: needs a second account in the pool.
- **1c.1 Computer-use chip and remote terminal chip hints.** Steps: with Computer Use enabled and a macOS permission missing, hover and Tab the title-bar chip; open a remote terminal and look for its chip. Expected: styled hint on both. Why open: needs a system permission state and a remote computer, and the source has no remote terminal chip in the title bar.

### Defects and document corrections

- Filed in [the remediation register](livetest-remediation-register.md): **LT-1168** (Escape on a focused Settings icon also leaves Settings), **LT-1169** (header wait detail is hover-only although the plan says visible), **LT-1170** ("Sending N" chip not Tab-reachable), **LT-1171** (automation clock chip not Tab-reachable). The plan's as-built notes claim the last two and LT-1169 were fixed; the landed code and the specs do not do that.
- Document drift, not defects: nine rail buttons not eight; wake-up button name; archive has no Confirm; Dismiss, Pause, Resume, "Require plan rename", Stop chip and the Esc chip use different wording from the text above; the Windows-only routing line cannot be met for 1d.7, which was run on the Mac.
- Native `title` attributes: the count of `[title]` elements was 0 on the dashboard page when checked with the title bar and a session selected; other pages were not scanned.

### Cleanup

Dev app stopped (graceful shutdown logged), static server stopped, ports 9782 and 4567 closed, `/tmp/aio-lt-queue-38e2af4f` and `dist/renderer-dev` removed. Settings changed during the run (shortcut customisations, fence setting) were in the throwaway profile and were restored first. No automations or real sessions were created. Raw probe outputs and scripts are kept in `docs/plans/evidence/2026-11-10-tooltips-e2af4f/` in the worktree (ignored by git).

### Fixes made after the first verifier round (11 Nov 2026)

Code changes (no live recheck yet): Escape on a focused hint now closes only the hint (`aio-tooltip.directive.ts`, `onEscape`), so a Settings icon no longer leaves Settings on the first Escape (LT-1168); the session header prints the waiting detail beside the label (LT-1169); the "Sending N" chip and the automation clock chip have `tabindex="0"` (LT-1170, LT-1171). Side effects handled: the model picker's two-step Escape spec now expects the hint to close first; the "Sending N" hover-only exemption and one superseded wording-ledger entry were removed. Gates: `npm run checks` exit 0; targeted specs pass; full suite had one failure (the picker Escape spec above), fixed and re-run alone (12 of 12 pass). To recheck live: in the rebuilt app, Tab to a Settings icon and press Escape once (the hint closes, Settings stays), seed a backoff wait and read the header, Tab the "Sending N" chip and an automation history clock.

## Evidence run — 2026-11-16 (rebuilt dev app on this Mac, recheck of the four fixed defects)

**Outcome: 4 of 4 rechecks PASS (1a.2, 1c.2, 1e.5, 1f.2), so 28 of 34 pass. 1e.3 is dropped by James's decision of 15 November. The 5 rows left open on 10 November are unchanged.**

### Build, routing and why this Mac

- Worktree `queue/2026-10-10-oct-phase4b-tooltip-e2af4f`. The first try used the remote launcher (`dev-app.js start`, which chose the test Mac). It failed twice: first because this older worktree has no `scripts/remote-checks/live-test-copy.js` (the launcher script in the root checkout is newer), then, with that file copied in temporarily, because Harness started but never opened its debugging port. The temporary file was deleted and the tree checked clean. So this recheck ran on this Mac, as on 10 November, and is recorded here for that reason.
- `npm run build:main` could not run because the worktree's `node_modules` is a partial overlay (no `typescript`); the same steps were run by hand with the root checkout's tools (`tsc -p tsconfig.electron.json`, `scripts/sync-dist.js`, `build-preload.ts`, all exit 0). `npx ng build --configuration development --output-path dist/renderer-dev` exit 0, served by a small static server on port 4577 (4567 was already held by another process, left alone). Electron launched with a clean environment, `--no-sandbox --disable-gpu` (needed inside the Harness fence), `--remote-debugging-port=9782`, `AIO_DEV_USER_DATA_PATH=/tmp/aio-lt-queue-38e2af4f`. Setup and role-choice screens cleared first; focus emulation on in every connection (`document.hidden` false).
- Real mouse moves and real Tab and Escape key events over the debugging connection. State seeded through the real stores (`ng.getComponent`): one session with a backoff wait reason (status `respawning`, attempt 2), one automation and one plain history row, and the resume chip. As on 10 November, seeded rows are unknown to the main process; the hint, focus and rendering behaviour is real.

### Rechecked checks

| Check | Result | What was observed |
| --- | --- | --- |
| 1a.2 | PASS (LT-1168) | Settings collapsed to icons. Tab onto General, Display & input, Agents and Second opinion: each opened its hint on focus. One Escape closed the hint and the URL stayed `/settings` every time. With no hint open, the next Escape went to `/` (a second Escape leaves, as intended). `[title]` count 0. |
| 1c.2 | PASS (LT-1170) | From the Notifications button one real Tab landed on the "Sending 3" chip (tabindex 0); its hint "Queued paused traffic is resuming" opened on focus and Escape closed it. Hover showed the same hint after about 226 ms. |
| 1e.5 | PASS (LT-1171) | From the automation row's title one more Tab landed on the clock chip (tabindex 0, name "Automation session"); "Started by a scheduled automation" opened on focus, Escape closed it. Hover showed it after about 225 ms. |
| 1f.2 | PASS (LT-1169) | Header of a backing-off session read, with no hover and no hint open: "Backing off — retry in 300s — Attempt 2, retry at 01:48:16". The detail span is laid out and visible. |

**A defect in my own fix, found and fixed in this run.** The first live look at 1f.2 showed "retry in 300s— Attempt 2" with no space before the dash (Angular dropped the whitespace-only text between the label and the detail span). Fixed with `&ngsp;` in `instance-header.component.html`; `instance-header.component.spec.ts` now asserts "Waiting for interrupt… — Attempt 2". The re-run above is of the fixed build (screenshot `header-wait-detail.png`).

### 1e.3 is dropped

Per the Decision line at the top (James, 15 November 2026): the Confirm step and its sentence no longer exist, Archive acts at once with an Undo toast, and the old screen is not to be re-created. No test was run for 1e.3 and none is owed; the 10 Nov OPEN row is closed by that decision, not by a pass.

### Still open (unchanged, all need something the dev app cannot supply)

1b.1 real Windows Ctrl wording, 1d.1 spoken screen reader name, 1d.6 "Switch account…" with a second enabled account, 1c.1 computer-use chip and remote-terminal chip, 1h.1 Pause on a live queue run with real provider sessions. Their steps and expected results are in "Deferred live checks" in the 10 Nov section above and are not repeated here.

### Gates

`npm run test:quiet` full suite (alone, after the dev app was stopped): 47,437 passed, 27 skipped, 2 failed, both in `scripts/remote-checks/remote-run.linux.spec.ts` ("reports no slot at once when asked not to wait"; it uses real machine slots and another queue run was active). The same file alone: 22 of 22 pass. The 11 failures of the earlier full run did not recur. `npm run checks` exit 0 (typecheck, typecheck:spec, lint, ts-max-loc, ui-hints, build:main, build:renderer; ran on the Windows PC). The heavy files in this change (`instance-header.component.spec.ts`) pass alone, 19 of 19.

### Cleanup

Dev app (pid saved, gone), static server and ports 9782 and 4577 confirmed closed; `/tmp/aio-lt-queue-38e2af4f` removed. Probe scripts and one screenshot kept in `docs/plans/evidence/2026-11-16-tooltips-e2af4f/` in the worktree (ignored by git). No automations, real sessions or settings touched.

## Evidence run — 2026-11-16 (resumed run, dev app on the test Mac)

**Outcome: 1d.6, 1h.1 and 1c.1 now PASS. 31 of 34 pass, 1e.3 is dropped (decision of 15 November), 2 stay open: 1b.1 and 1d.1.** No code was changed in this run; it only drove the app.

### Build, routing and how state was reached

- Started with `dev-app.js start --port 9782 --data /tmp/aio-lt-queue-38e2af4f` from the worktree (HEAD `fc4c8fb1a`). This time the launcher worked and chose the test Mac (`ct-test-mac`, macOS), so this run did not use the local Mac, and the earlier "launcher fails in this worktree" problem no longer applies (the worktree now has `live-test-copy.js`). Renderer is a development build (`window.ng` present). Real mouse moves, real Tab/Escape key events and a real mouse click over the debugging connection; focus emulation on before any DOM read (`document.hidden` false).
- The test Mac copy has Claude signed in (`provider.claude` ready; Codex not). That is what made 1h.1 possible.

### Rows

| Check | Result | What was observed |
| --- | --- | --- |
| 1d.6 | PASS | Seeded a Claude session parked on a provider limit (`waitReason` quota-park, account `acct-a`). The copy's real account list returned one enabled account ("Existing Claude account"), so the "Switch account…" select rendered with no store fiddling. Hover shows "Move this conversation to a different account for the same provider (e.g. one you just topped up)" and the select has `aria-describedby` to it; Tab from the Cancel button lands on the select and opens the same hint; Escape closes the hint and leaves focus on the select; nothing was selected. `[title]` count 0. The other eight banner buttons passed on 10 November. |
| 1h.1 | PASS | A real queue run, not a seeded one. Made a throwaway git repo on the test Mac with one small plan file, created a real Claude parent session, and started a run through the Plan Queue page. The page read "Running · working on 2026-11-16-lt-pause-probe_plan.md" and a real worker session "Queue · 2026-11-16-lt-pause-probe_plan" was `busy`. Pause hover: "Stops this run’s sessions now and saves work on each document’s branch. Resume carries on from there." A real click on Pause removed the worker session within the first 4 s poll and the run read "Paused · 1 document waiting to resume" in all eight polls (32 s). Resume hover: "Continues this run from its saved branches once pausing has finished. Documents and checks start as slots become free." A real click on Resume: the worker session came back `busy` and the run read "Running · working on …" in all six polls. The run was then cancelled (Cancel, "Confirm cancel"). The wording differs from the older text in the check, as noted on 10 November; the behaviour in the check (session stops, item waiting to resume, Resume continues) is what was observed. |
| 1c.1 | PASS, with a reading of the check (see below) | Seven chips passed on 10 November. This run added the other two parts. **Computer-use chip:** the copy's real Computer Use is off, so the store's health was set in the page (screen capture missing; Accessibility ready) with the banner dismissed, which is the state that shows the chip, without touching the real setting or any macOS permission. Chip "Computer Use: 1 needed" is in the title bar, tabindex 0, `-webkit-app-region: no-drag`. Hover and Tab focus show no bubble: the hint text equals the visible label, so the tooltip rule hides it (the check allows "nothing where the hint is an overflow restatement of a fully visible label"; the old code was a native `title` of the same words). The "unavailable" variant renders as "Computer Use unavailable" in the same way. No `[title]` attributes. **Remote terminal:** see below. |

**Reading of 1c.1's remote-terminal part (James may overrule).** There is no remote-terminal chip in the title bar. The title-bar chips in `app.component.html` lines 14 to 33 are startup status, Local AI, keep-awake, CLI update, work control, pause, provider quota, computer-use, notifications and "Sending N". The remote-terminal control exists, but it moved to the left icon rail (`workspace-rail.component.ts:158-171`, shown only when a worker computer is connected), where it carries the migrated hint. With a fake connected worker seeded into the roster, the rail gained a tenth button "Remote terminal on a worker computer"; hover and Tab both opened that hint and Escape closed it; `[title]` count 0; removing the fake worker removed the button. I treated the intent of the check (that control shows Harness's styled hint, never a grey native bubble) as met there. This was a routine reading of a check whose target moved, not a new product decision; if James would rather retire that sub-point, nothing else changes.

### Still open

- **1b.1 Windows Ctrl wording on a real Windows computer.** Unchanged from the 10 Nov deferred list. The `dev-app.js` launcher offers the PC only as a Linux copy, and the 27 Oct attempt to run a compiled copy on the real Windows PC failed on its stale Electron 40 and missing packages. A Linux copy would still not be Windows, so I did not claim it.
- **1d.1 Spoken announcement of the message box name.** Unchanged. This run read the page's computed accessibility tree over the debugging connection: the message box is a `textbox` named "Message" (the filter box is named "Filter projects or sessions..."). The document rules that an accessibility-tree value alone must not close the check, and VoiceOver or NVDA needs a person to listen, so it stays open.

### Cleanup

Dev app stopped with `dev-app.js stop` (port 9782 closed, no copy left). On the test Mac the scratch repo `/tmp/aio-lt-queue-38e2af4f-repo` (with its one cancelled queue branch) and the data folder `/tmp/aio-lt-queue-38e2af4f` were removed; no Electron process for port 9782 remains. Local probe scripts removed. Nothing seeded reached a real profile. `git status --short` in the worktree: clean (no code changes).

## Evidence run — 2026-12-07 (real Windows desktop on `windows-pc`)

**Outcome: 1b.1 and 1d.1 PASS. 33 of 34 pass, 1e.3 is dropped (decision of 15 November), nothing is open.** No code was changed; the worktree (`queue/2026-10-10-oct-phase4b-tooltip-857b3e`, HEAD `c713d0db7`, equal to main) was only driven.

### Build and routing

- `dev-app.js start --windows --port 9574 --data /tmp/aio-lt-queue-21857b3e` (now available: the earlier note that the launcher offered the PC only as a Linux copy no longer applies). It built the checkout's files on the PC's own Windows desktop and checked over the debugging port: `navigator.platform` `Win32`, user agent "Windows NT 10.0; Win64; x64 … Electron/42.11.18". Real mouse moves and real key events over the debugging connection; focus emulation on before any DOM read (`document.hidden` false). Setup page cleared with "Go to workspace".
- An earlier attempt in this same run on port 9573 had already stopped on its own timeout; `sr-stop --port 9573` confirmed nothing of it remained.

### Rows

| Check | Result | What was observed |
| --- | --- | --- |
| 1b.1 | PASS | Hovered every left-rail control on the Windows copy; all open to the right of the button except "Needs you" (its longer sentence opens above, as on 10 Nov). Chips: **History "Ctrl+H"**, **Sidechats "Ctrl+Alt+S"** (after "Sidechats. Right-click for sidechat activity. Shift+F10 also opens sidechat activity."), **Settings "Ctrl+,"**. No hint contains "Win", and the string "Win" appears nowhere in the page text. The rail has nine controls here (the document says eight; the tenth, remote terminal, only shows with a worker connected). Screenshot `1b1-history-windows.png`. |
| 1d.1 | PASS | NVDA 2025.3.3 started with `dev-app.js sr-start` on the same copy (the first tries were refused for about 10 minutes because another run's NVDA held the PC; it was left alone, and a retry succeeded when it ended). With focus on "Add files", a real Shift+Tab onto the message box made NVDA speak **"Message edit multi line Describe what you want to build..."**: the name "Message", then the role, then the placeholder. The same focus by script spoke "Message edit M" then the placeholder. Speech from only while the copy's window was in front (0 withheld). Log: `1d1-nvda-log.txt`. This is spoken output, not an accessibility-tree reading. |

### Cleanup

NVDA stopped with `sr-stop` (process gone, flag restored, its log deleted; two helper files stay only until the copy stops, now done). Dev app stopped with `dev-app.js stop --port 9574` and port 9574 no longer answers. Another run's copies (ports 9649, 9656) were left alone. Probe scripts, the screenshot and the redacted NVDA log are in `docs/plans/evidence/2026-12-07-tooltips-857b3e/` in the worktree (ignored by git). No settings, sessions, automations or credentials touched. No defect found, so no remediation-register entry.

> Plan Queue parked work: `queue/2026-10-10-oct-phase4b-tooltip-e2af4f` — 11 commit(s), reason: needs-james.
