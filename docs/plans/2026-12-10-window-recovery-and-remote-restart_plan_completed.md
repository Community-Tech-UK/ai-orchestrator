# Window recovery after a renderer crash, and pause/restart without the window

Source brief: `window-recovery-and-remote-restart_prompt.md` (repo root, untracked).

## Status

- **Done (11 Dec 2026):** Part 1 (window always comes back) and Part 2 items 1, 3, 4 (menu and Dock pause controls, shared pause logic with owner requesters, resume without the window). Reviewed to `VERDICT: PASS`.
- **Done (11 Dec 2026):** Part 2 item 2 to option 2 (the plan's recommendation; James asked to implement the plan). See "Part 2 item 2 as built". Five more review rounds; the code passed, the last round's only finding was plan wording, now fixed. Main fix: every native dialog attaches to the Harness window, because a parentless one blocks the main process on macOS.
- **Done (11 Dec 2026, James asked):** a page that does not load when the window first opens (start-up or Dock reopen) goes to window recovery instead of quitting Harness; a Dock reopen that fails outright is logged and Harness keeps running. The self-quitting packaged smoke run still fails on it. Reviewed to `VERDICT: PASS`; full suite and `npm run checks` green.
- **Completed 11 Dec 2026** with live checks deferred under the Live-Test Deferral rule. **Deferred live checks:** nine, in the livetest doc (need a packaged build that may be restarted and a person to answer the Allow sheet).
- **Known nits, not fixed:** heartbeat `forget()` listener pile-up; a quit mid-recovery writes no crash artefact; a load that never finishes is not caught; no back-off after a refused command-line request; dialog wording says "Mac" on Linux.
- **Out of scope, noted:** who sent the SIGTERM at 22:55:22; `CliAutoUpdateService` log spam.

## Root cause of the bad URL (confirmed)

1. `src/renderer/index.html` has `<base href="./">` and the app uses Angular's default path location strategy.
2. Angular resolves the base href to a pathname (`relativePath()` in `@angular/platform-browser`: `new URL(href, document.baseURI).pathname`), so the base becomes `/Applications/Harness.app/.../dist/renderer/browser/`.
3. On the router's initial navigation the current path (`.../browser/index.html`, with `index.html` stripped by `Location._stripIndexHtml`) equals the target `''`, so the router *replaces* history state (`StateManager`: `isCurrentPathEqualTo(path) ? replaceState : go`) with `prepareExternalUrl('')` = the base directory. The document URL becomes `file:///.../browser/`. Any in-app route navigation makes it `file:///.../browser/<route>`.
4. `webContents.reload()` reloads that directory URL: `ERR_FILE_NOT_FOUND` (-6). Evidence: the 2026-12-10 22:55:22 `Renderer process exited unexpectedly` log line already records `url: file:///.../browser/` *before* the reload ran, and both WindowManager URL entries in the last five logs are the directory URL.

Same bug for View > Reload, Force Reload and Cmd+R (`role: 'reload'`/`'forceReload'`).

## Part 1 design

- `WindowManager` resolves the app document once in its constructor (`loadFile(indexPath)` packaged, `loadURL(devServerUrl)` dev) and `reloadAppDocument(reason)` always loads that, never `getURL()`. If there is no main window it creates one.
- `src/main/window-recovery.ts` `WindowRecoveryController` owns the retry budget, shared by every automatic trigger: unclean `render-process-gone` (anything but `clean-exit`), main-frame `did-fail-load` (not `-3 ERR_ABORTED`), and the boot check. Attempts at 1s, 3s, 10s; then destroy and recreate the window once; then a native dialog saying work is still running and how to get the window back. Triggers that arrive while an attempt is scheduled are folded into it.
- Boot check: after each main-frame `did-finish-load` it polls `RendererHeartbeatMonitor.hasBeatSince()` for 30s (150s if the window is hidden). A renderer that checked in once is healthy, however slow later, so a busy renderer is never reloaded. A healthy check resets the budget.
- Each automatic episode is logged step by step and, when it ends (recovered / gave up), the crash artefact is written with a `window-recovery.json` entry. That replaces the write that used to happen at the moment of the crash, so the artefact records what recovery did.
- The View menu Reload and Force Reload items are custom items calling `reloadNow()` (accelerators kept); a user reload resets the budget and does not open an episode.
- The `closed` handler only clears `mainWindow` if it is still the same window (recreation would otherwise null the new one). Window handlers are attached before the first load, so a window whose first load fails still has them.

## Part 2 design (items 1, 3, 4)

- `src/main/global-pause/owner-pause-controls.ts`: actions for "Pause for restart…", "Restart Harness safely…", "Resume paused work…", "Reload window". The pause, restart and resume actions show a native confirmation with the current pause state first (Reload window does not: it is not destructive); all of them call `GlobalPauseService` / `SafeRestartService` (no copied logic). Items go in the macOS app menu and the Dock menu (`app.dock.setMenu`).
- Windows/Linux: there is no tray and the menu bar is removed, so nothing is added there. Recorded, not built.
- `SafeRestartService.request()` takes a requester: a session id (agent path, still gated by `agentSafeRestartEnabled`) or an owner (`owner:menu`, later `owner:cli`), which skips the agent setting. The record stores `owner:menu` as `requesterId` (schema unchanged); `completeAfterRestart()` resumes but adds no wake-up note for an owner requester. An owner restart while already paused and ready (for example after "Pause for restart…" from the Dock) writes the record and relaunches straight away, so the work resumes after the restart.
- Resume across a relaunch (item 4, confirmed by reading `GlobalPauseService.bootstrap()`): an open `ready` batch is reloaded as `ready` and admission stays held; a `collecting` batch is closed off to `ready` with basic notes; a `resuming` batch is kept and flagged `resumeInterrupted`. Nothing resumes on its own unless a fresh safe-restart record exists. The window still offers Resume, and the new menu item does the same through `GlobalPauseService.resume()`.

## Decision for James (Part 2 item 2)

Every Harness session runs as James's macOS user, so any agent can open an "owner-only" socket that is protected only by file permissions, and so get round the "Let agents restart Harness" switch.

1. **Accept it.** The socket allows everything; document that the agent switch only stops honest agents. Cheapest. Protects nothing against an agent that goes looking.
2. **Split by risk.** The socket allows status, pause for restart and reload window freely; restart and resume need either the agent switch turned on or a fresh "Allow?" dialog on the Mac. Small cost. Pausing is safe to leave open (it stops work and keeps notes); restarts and resumes stay with James at the Mac, so this does not help from SSH when he is away unless the switch is on.
3. **Check who is calling.** Read the caller's process id from the socket (Node does not expose it; would need a native add-on or a `lsof` lookup, which is slow and racy) and refuse if it descends from a Harness session. Most work, most fragile; a session can still start a detached process that escapes the family tree.
4. **Confirm on the phone.** Each restart/resume asks for approval through the existing phone pairing. Works when away, but depends on the phone gateway being up, and is the largest piece of work.

Recommendation: **2**, adding 4 later only if James wants to restart from away. Built as option 2 on 11 Dec 2026. Limit of option 2: an agent could click Allow with synthetic input (System Events through osascript) if it runs under an app that has the macOS Accessibility permission; option 4 closes that gap; option 3 only narrows it. Simpler still, an agent can turn the switch on itself with `aio-mcp settings set agentSafeRestartEnabled true` (the repair command writes any setting; James decided that on 4 Dec 2026), after which restart and resume skip the question; only a log line records it. No option here closes that route.

## Part 2 item 2 as built

- A sibling socket, not an extension of `home-base-control.ts`: that socket is only for pairing codes, answers at once and refuses unless the home base setting is on, while restart and resume here must wait up to 60s for James's answer. Same pattern: `owner-control.sock` in the data folder, mode 0600, one line of JSON each way, strict Zod schemas, refused on Windows.
- `src/main/global-pause/owner-control.ts`: socket server, client and the request handler. `status`, `pause-for-restart` and `reload-window` run freely; `restart` and `resume` need `agentSafeRestartEnabled` on or James clicking Allow in a native dialog (`confirmOwnerCommandOnMac`, closes as "no" after 60s). Restart goes through `SafeRestartService.request({ kind: 'owner', via: 'cli' })`; pause and resume through `GlobalPauseService`. Replies carry phase, since, reason and a message only.
- `owner-control-runtime.ts` starts it at boot (init step "Pause controls on the command line").
- `aio-mcp pause`: with the full session environment (socket, instance id, capability) it is unchanged; otherwise it uses the owner socket (`--data <folder>`, `--json`). A partial session environment counts as the owner, so stripping a variable only reaches the gated path.
- The setting description now says that while it is on, anything on this Mac, agents included, can restart or resume from the command line without the Allow question.
- Every native dialog (Allow question, menu confirmations, the recovery give-up message) is attached to the Harness window via `WindowManager.windowForDialog()`, which opens, restores and shows the window first. On macOS a dialog with no parent runs modally: it blocks the main process and ignores its abort signal, so the 60s limit would not work. With no window at all the menu dialogs are skipped and logged, and the command-line question refuses, saying there is no window yet.
- `WindowManager.openMainWindow()` (start-up and Dock reopen) catches a failed page load (an Electron load error, which carries a numeric `errno`) and hands it to window recovery; if James closed the window during that load it only logs. Any other error (the window could not be made or set up) still fails start-up. Before, start-up's `handleStartupFailure` quit Harness over a page that did not load, and a Dock reopen did the same with sessions running. A Dock reopen failure is now logged, not fatal. The packaged smoke run (`startupSmokeDirectory`) keeps calling `createMainWindow`, so a broken page still fails it.
- A reload asked for while the first page is still loading cuts that load short (`ERR_ABORTED`); `createMainWindow` ignores that error, so start-up does not treat it as a failed start and quit.
- `createOwnerControlHandler` allows one Allow question at a time; a second restart or resume while one is open is refused at once. The 60s limit starts before the window is opened, so a window that never loads cannot hold the slot.
- Before start-up opens the first window (it does so after every other start-up step), `reloadMainWindow` refuses with "Harness is still starting" and `windowForDialog` returns null (the Allow question then refuses with "no window to ask you in yet"), so neither opens a window: a window opened then would be orphaned and would call IPC handlers not yet registered.

## Not in scope

- Finding the SIGTERM sender. No forensics added in this change.
- `CliAutoUpdateService` "Waiting for sessions to finish" log spam.

## Live test

Deferred to `2026-12-10-window-recovery-and-remote-restart_plan_livetest_completed.md` (written; nine checks, including four for the command line, not yet run).
