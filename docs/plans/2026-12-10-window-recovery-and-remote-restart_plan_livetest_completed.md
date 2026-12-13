# Window recovery and menu pause controls: packaged-app live checks

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance). Run `node scripts/next-lt-id.mjs --reserve`
> for the identifier. Per-check evidence stays in this file.
>
> Before starting, read `docs/plans/livetest-campaign-runbook.md`.

**Plan:** [2026-12-10-window-recovery-and-remote-restart_plan_completed.md](2026-12-10-window-recovery-and-remote-restart_plan_completed.md).

## Status

Open: 0 · Closed: 9 · Failed: 0. All run on 11 Dec 2026 on signed packaged copies on the test Mac (`dev-app.js start
--packaged`, data `/tmp/aio-lt-winrec`), driven from James's Mac over CDP and `dev-app shell`. Checks 1, 3, 6, 8 and the
no-click parts of 7 and 9 ran on tree ed2162a6. Checks 2, 4, 5 and the click parts of 7 and 9 ran later with the new
live-test native UI control (`2026-12-11-live-test-native-ui_plan_completed.md`): it runs the real menu and Dock items and answers
the real message boxes in the copy's main process, because macOS accepts no keys, clicks or screen capture over SSH.
What it cannot show is the dialog drawn on screen or a key physically pressed; the box contents, buttons, defaults,
attachment to the window and the window state were all read back. The copies had no sessions, so pauses had nothing to
wait for and no wake-up notes could be added.

**Why these cannot run in the build loop.** The bad URL only exists in a packaged build (`file://` plus Angular path
routing); the dev app loads from a dev server, where any path reloads. The only packaged Harness on James's Mac is his
live one, which must not be killed or restarted with live sessions. The state machine, wiring and menus are covered by
unit tests (`window-recovery.spec.ts`, `window-manager.spec.ts`, `owner-pause-controls.spec.ts`, `safe-restart.spec.ts`,
`owner-control.spec.ts`, `pause-cli.spec.ts`). Checks 6 to 9 need a packaged app that may be restarted and an answer (or
none) to a native dialog on the Mac, which the build loop has neither of.

## Prerequisites

- A packaged build of this change (`npm run localbuild`) installed on the test Mac (`ct-test-mac`), with a throwaway
  data folder and at least two sessions, one of them busy (a long generation).
- Find the renderer: `pgrep -fl 'Harness Helper (Renderer)'`.
- Evidence comes from `~/Library/Application Support/<data folder>/logs/app.log` (subsystems `WindowRecovery`,
  `WindowManager`) and the newest `diagnostics-bundles/*.zip` (`window-recovery.json`).

## Checks

1. **Renderer killed once.** Navigate to Settings, then Plan Queue, then back to a session. `kill -TERM <renderer pid>`.
   Expected: the window comes back on its own within about 5 seconds, sessions still running; `app.log` shows
   `Scheduling window reload` attempt 1, `Loading the app document into the main window` with
   `previousUrl` ending `browser/` or `browser/<route>`, then `Window recovered`; no `ERR_FILE_NOT_FOUND`. A new
   diagnostics bundle has `window-recovery.json` with `outcome: "recovered"`.
2. **Cmd+R and View > Force Reload** after navigating to a route. Expected: the window reloads to the app each time; no
   `ERR_FILE_NOT_FOUND` and no crash bundle.
3. **Renderer killed twice in a row.** Kill it, wait for it to come back, kill the new renderer at once. Expected: both
   times the window comes back; the log shows the budget continuing (attempt 2) or starting over (attempt 1 after
   `Window recovered`), never `gave up`.
4. **Menu pause controls with a dead window.** Stop the renderer with `kill -STOP <renderer pid>` (window frozen, main
   process fine). From the Dock icon menu choose "Pause for restart…": a native confirmation shows the pause state;
   confirm; a second dialog says Harness is paused. Then choose "Restart Harness safely…" and confirm. Expected: Harness
   relaunches, and after start-up the work resumes by itself (`Safe restart finished`, `requesterId: owner:menu`), with
   no wake-up note added to any session. Both dialogs are sheets on the Harness window (drawn by the main process, so
   they show even with the renderer stopped). Resume the stopped renderer first if the relaunch waits on it (`kill -CONT`).
5. **Resume from the menu after a manual pause and relaunch.** "Pause for restart…" from the Harness menu, quit
   Harness normally (Cmd+Q), open it again. Expected: the Work panel still offers Resume; "Resume paused work…" from the
   Dock menu confirms and resumes everything; a dialog shows the resume summary.

**Command-line checks.** Run these in a plain Terminal on the test Mac (not inside a Harness session), as the user who runs
Harness, with `AIO=/Applications/Harness.app/Contents/Resources/aio-mcp-cli/aio-mcp` and `--data <data folder>` when the
data folder is not the default. Keep "Let agents restart Harness when it is safe" off unless a check says otherwise.

6. **Free commands.** `$AIO pause status`, then `$AIO pause reload-window`, then `$AIO pause pause-for-restart`, then
   `$AIO pause status --json`. Expected: status prints a one-line phase with no session names or notes; reload-window
   reloads the window with no dialog (`Loading the app document` in `app.log`); pause-for-restart pauses with no dialog
   and status then reports `ready` (or `collecting` first). `ls -l <data folder>/owner-control.sock` shows `srw-------`.
7. **Restart refused, and Harness not frozen while asking.** With the pause from check 6 still in place, run
   `$AIO pause restart`. Expected: a warning sheet appears on the Harness window (the window is brought forward) with
   Allow and Don't allow, Don't allow the default. While it is open, click around another Harness page and confirm the
   window responds (the main process is not blocked). Click Don't allow: the command prints a "Not allowed" message and
   exits non-zero; Harness does not restart. Run it again and leave the sheet unanswered: after 60 seconds the command
   prints "Not allowed ... (the question closes after 60 seconds)", the sheet closes on its own, and clicking where Allow was does nothing.
   Then repeat once each with the window closed (Cmd+W), minimised and hidden (Cmd+H): the window comes back to the front
   with the sheet on it, and Don't allow is refused as before.
8. **One question at a time.** Run `$AIO pause restart` in one Terminal tab and, while its sheet is open, the same in a
   second tab. Expected: the second prints "A question is already waiting on the Mac" at once and no second sheet
   appears. Answer the first with Don't allow.
9. **Restart, then resume, with Allow.** Run `$AIO pause restart` and click Allow. Expected: Harness relaunches, the
   work resumes by itself, and `app.log` shows `requesterId: owner:cli` with no wake-up note added to any session. Then
   `$AIO pause pause-for-restart`, quit Harness with Cmd+Q, reopen it, run `$AIO pause resume` and click Allow:
   everything resumes. Finally turn the setting on and run `$AIO pause pause-for-restart` then `$AIO pause resume`:
   it resumes with no sheet.

## Evidence (11 Dec 2026, packaged copy on the test Mac)

- **1. Closed.** URL before: `.../dist/renderer/browser/setup` (the route form that used to break reloads). `kill -TERM`
  on the copy's renderer at 21:30:52: `Scheduling window reload` attempt 1 of 3, `Loading the app document` with that
  `previousUrl`, `Window recovered` 3.2 s after the kill; page back on the same URL. No `ERR_FILE_NOT_FOUND` in
  `app.log` (count 0). Bundle `diagnostics-bundles/2026-12-11T21-30-57-919Z.zip` has `window-recovery.json` with
  `outcome: "recovered"`.
- **2. Closed** (11 Dec, later run, with the live-test native UI control; see
  `2026-12-11-live-test-native-ui_plan_completed.md`). On a route URL (`.../browser/setup`), View > Reload (`CmdOrCtrl+R`) and
  View > Force Reload (`Shift+CmdOrCtrl+R`) each run through their own menu click: `Reloading window at James's
  request` (`menu:reload`, then `menu:force-reload`) and `Loading the app document`; the page came back on the same
  URL; no `ERR_FILE_NOT_FOUND` and no crash bundle. The key press itself is not exercised (the control runs the item
  the key is bound to; the accelerators are as listed).
- **3. Closed.** Two kills 7.6 s apart, within 60 s of check 1's, so the budget carried on: the first got attempt 2
  (3 s delay) then `Window recovered`; the second, 2.4 s after that recovery, got attempt 3 (10 s delay) then
  `Window recovered`. Never `gave up`.
- **4. Closed** (tree b0e92bde, driven through the copy's native UI socket because the page was stopped). Renderer
  `kill -STOP` (state `T`; CDP to the page timed out). Dock "Pause for restart…" opened an attached box "Pause all work
  for a restart?" (Pause for restart / Cancel); confirmed; a second attached box "Harness is paused and safe to
  restart"; status "Paused and safe to restart.". Dock "Restart Harness safely…" opened an attached "Restart Harness
  safely?"; confirmed at 22:22:46: `Safe restart requested while already paused; restarting` (`requesterId:
  owner:menu`), the stopped renderer's process gone, a new renderer 8 s later, `Safe restart finished` (`owner:menu`),
  status then "Nothing is paused.". No `kill -CONT` was needed. The copy had no sessions, so no wake-up notes could be
  added. (The data folder carried a pause from the earlier run; the Dock showed "Harness is already paused" and
  "Resume paused work…" cleared it first, with "Paused work resumed".)
- **5. Closed** (tree 28776c28). Harness menu "Pause for restart…" → "Pause all work for a restart?" (attached;
  Pause for restart / Cancel) → confirmed → "Harness is paused and safe to restart"; status "Paused and safe to
  restart.". Harness menu "Quit Harness (Live Test)" (Cocoa `terminate:`, the action Cmd+Q sends): `Shutdown trigger
  observed` (`electron-before-quit`), Harness exited, and the copy (asked with `dev-app.js reopen`) opened it again 4 s
  later. After the reopen status was still "Paused and safe to restart." and the page's top bar read "Safe to restart ·
  Resume". Dock "Resume paused work…" → "Resume paused work?" (Resume / Cancel) → confirmed → "Paused work resumed",
  "Resumed 0 pieces of work."; `Resume requested` (`owner:menu`); status "Nothing is paused."; the top bar back to
  "Pause".
- **6. Closed.** Outside a session: `status` → "Nothing is paused."; `reload-window` → "The window was reloaded." with
  `Loading the app document ... reason owner-cli:reload-window`; `pause-for-restart` → pausing message; `status --json`
  → `{"phase":"ready","since":...,"reason":null,"message":"Paused and safe to restart."}` (no notes or ids). All exit 0,
  no dialog. `owner-control.sock` is `srw-------`.
- **7. Closed.** Earlier run: with the switch off and the pause in place, `pause restart` left unanswered exited 1
  after exactly 60 s with "Not allowed: Allow was not clicked on the Mac (the question closes after 60 seconds)...",
  Harness did not restart and stayed `ready`; while it waited, six renderer-to-main IPC round trips 8 s apart all
  answered within 5 s (main process not blocked). Later run (tree 28776c28), `pause restart` answered Don't allow, four
  times: with the window normal, minimised, hidden and closed. Each time the box was "A command on this Mac asked to
  restart Harness." with Allow / Don't allow, default and cancel both Don't allow, attached to the window; before
  asking the window was minimised (`visible:false, minimized:true`), hidden (`visible:false`) or gone
  (`exists:false`), and while asking it was back (`exists:true, visible:true, minimized:false`). Don't allow → the
  command printed the same "Not allowed" message and exited 1; no restart (status stayed "Paused and safe to
  restart."). An answer after a box has closed is refused (`live-test-message-boxes.spec.ts`); a box closed by its
  60 s limit is not reported as answered.
- **8. Closed.** A second `pause restart` 3 s after the first exited 1 at once with "A question is already waiting on the
  Mac. Answer it first."; the first went on to its 60 s refusal.
- **9. Closed.** With the switch off (tree 28776c28): `pause restart` while paused → the Allow box ("A command on this
  Mac asked to restart Harness.", default Don't allow, attached) → Allow at 22:46:50 → "Harness is already paused, so
  it is restarting now. The paused work resumes when it is back." exit 0; Harness relaunched 2 s later; `Safe restart
  finished` (`requesterId: owner:cli`); status "Nothing is paused.". Then `pause pause-for-restart`, Harness menu Quit,
  the copy reopened it 2 s later still "Paused and safe to restart."; `pause resume` → "A command on this Mac asked to
  resume paused work." (Allow / Don't allow, default Don't allow, attached) → Allow → "Resuming every paused session and
  queue run." exit 0; status "Nothing is paused.". Earlier run with the switch on: `pause restart` while paused
  restarted with no box ("Safe restart requested while already paused; restarting", the copy back about 8 s later,
  `Safe restart finished`, `owner:cli`); `pause-for-restart` then `pause resume` resumed with no box; a second
  `resume` → "Nothing is waiting to be resumed." exit 1. The switch was set back off.
