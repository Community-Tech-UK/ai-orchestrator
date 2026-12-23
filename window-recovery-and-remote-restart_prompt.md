# Fix: dead window after renderer crash, and no way to pause for restart without the UI

Follow AGENTS.md in full (read before editing, reproduce before fixing, plan/spec filename states, no commits unless James asks). Read `docs/decisions/rejected/` before designing anything.

There are two linked problems. Fix both in one plan, but land Part 1 first: it is small, high value and must not wait on the design questions in Part 2.

## What happened (evidence, 2026-12-10)

At 22:55:22 local, something sent SIGTERM to every Electron child of Harness (renderer, GPU, Network Service, context worker, index worker) and to three of the seven Claude CLI sessions (exit 143). The main process survived and auto-respawned the sessions within a second. Nothing in Harness asked for it, no agent ran kill/pkill/killall in the preceding minute, and it was not jetsam (that is SIGKILL). The sender is still unknown and is out of scope here, see "Not in scope".

Harness then tried to recover the window and failed:

- `WindowManager`: "Attempting renderer reload after unclean renderer exit" (reason `killed`)
- `WindowManager`: "Window failed to load content", `errorCode -6 ERR_FILE_NOT_FOUND`, `validatedURL file:///Applications/Harness.app/Contents/Resources/app.asar/dist/renderer/browser/`
- `RendererHeartbeat`: "Renderer heartbeat stalled" with `lastSeq 9860` (the old renderer's sequence; the new one never booted)
- Nothing after that. The window stayed blank while all work carried on underneath.

James recovered by closing the window (Cmd+W) and clicking the Dock icon, which runs `HarnessApp.initialize()` again; `handlersRegistered` makes that just `createMainWindow()` -> `loadFile(index.html)`.

Logs: `~/Library/Application Support/harness/logs/app.log` (search the messages above), crash bundle `diagnostics-bundles/2026-12-10T21-55-26-309Z.zip`.

## Part 1: the window must always come back

### Root cause to confirm (reproduce first)

`src/main/window-manager.ts`, `render-process-gone` handler, calls `window.webContents.reload()`. `reload()` reloads the *current* URL. With `<base href="./">` in `src/renderer/index.html` and path-based routing, the current URL had become the `dist/renderer/browser/` directory rather than `.../browser/index.html`, so the reload asks for a directory and fails. Confirm by logging `webContents.getURL()` after normal boot and after a few in-app navigations in a packaged build (`npm run localbuild`), and find exactly what rewrites it (router initial navigation, `history.replaceState`, something else). Do not assume.

The same bug affects the View menu: `{ role: 'reload' }` and `{ role: 'forceReload' }` in `createMacMenu()` reload the same bad URL. So does Cmd+R.

`src/main/window-navigation-policy.ts` already documents that "a reload cannot recover" from a bad URL; it guards `will-navigate` but nothing guards the reload paths.

### Required behaviour

1. One recovery function in `WindowManager` (for example `reloadAppDocument(window)`) that loads the app document the same way `createMainWindow()` does: `loadFile(indexPath)` in production, `loadURL(devServerUrl)` in dev. Store the resolved `appUrl`/`indexPath` on the instance at creation so recovery never re-derives it from `getURL()`.
2. Use it from: the `render-process-gone` handler, the View menu Reload and Force Reload items (custom `click` handlers instead of roles, keep the accelerators), and anything else that calls `webContents.reload()` on the main window (grep for it).
3. `did-fail-load` on the main frame of the main window triggers recovery with bounded retries and backoff (say 3 attempts: 1s, 3s, 10s). Ignore `ERR_ABORTED (-3)`, which fires on legitimate superseded loads. Log every attempt.
4. Heartbeat backstop: `src/main/logging/renderer-heartbeat-monitor.ts` already detects "heartbeat stalled". If the stall started after a recovery attempt, or no heartbeat has arrived N seconds after a (re)load finished, run the same recovery. Do not reload a renderer that is merely busy and still heartbeating late; read the monitor carefully and only act when the renderer never checked in after a load. Avoid a reload loop: share the retry budget with item 3.
5. If every attempt fails, do not leave a silent blank window. Destroy and recreate the main window through the same path as Dock activation (`createMainWindow()`), and if that also fails, show a native notification or `dialog` telling James that work is still running and how to recover. Main process only; the renderer is dead at that point.
6. Make the crash path visible: whatever recovery did (reloaded, recreated, gave up) goes to `app.log` and into the auto-written crash artefact.

### Tests (Vitest)

- Unit tests for the recovery function: production uses `loadFile` with the stored index path even when `getURL()` returns the directory URL; dev uses the dev server URL.
- `render-process-gone` with reasons `killed`, `crashed`, `oom` triggers recovery; `clean-exit` does not.
- `did-fail-load` retry budget, backoff, the `-3` exclusion, and recreate-after-exhaustion.
- Menu Reload/Force Reload call the recovery function, not `webContents.reload()`.
- The heartbeat backstop does not fire for a slow-but-alive renderer.

### Live test (defer to a `_livetest.md` per AGENTS.md if you cannot run a packaged app)

Packaged build, navigate around, then `kill -TERM <renderer helper pid>`. Window must come back on its own within a few seconds with sessions intact. Repeat with Cmd+R. Repeat with the renderer killed twice in a row.

## Part 2: pause for restart without the window

James needs to be able to "Pause for restart" when the window is dead or he is not at it, without losing work. Today that is impossible:

- The window button goes through `IPC_CHANNELS.GLOBAL_PAUSE_RESTART` -> `GlobalPauseService.pauseForRestart()` (`src/main/ipc/handlers/global-pause-handlers.ts`). Needs a working renderer.
- `aio-mcp pause restart` (`src/main/mcp/pause-cli.ts`) -> orchestrator-tools RPC -> `SafeRestartService.request()` (`src/main/global-pause/safe-restart.ts`). Only works from *inside* a Harness session (needs `AI_ORCHESTRATOR_ORCHESTRATOR_TOOLS_SOCKET`, `AI_ORCHESTRATOR_INSTANCE_ID` and the capability token), and is gated by `agentSafeRestartEnabled`, which is off and read-only to agents.
- Resume and Discard "stay with James in Harness", so a pause taken while the window is dead cannot be finished without the window either.

### Required behaviour

1. **Native menu entries (no renderer needed).** Add to the macOS app menu and the Dock menu (`app.dock.setMenu`): "Pause for restart…", "Restart Harness safely" (pause, relaunch, resume: the `SafeRestartService` flow) and "Reload window" (Part 1's recovery). These run in the main process. Before acting, show a native `dialog.showMessageBox` confirmation with the current pause state. This is James at his own Mac, so it does not need `agentSafeRestartEnabled`. Windows/Linux: put the same items in the tray menu if there is one; check before adding a tray.
2. **Owner command-line channel.** A local, owner-only way to run `status`, `pause-for-restart`, `restart` (safe restart), `resume` and `reload-window` from a plain terminal, SSH or an outside tool, with no Harness session env. Model it on `src/main/home-base/home-base-control.ts` (Unix socket in the data folder, mode 0600, line-delimited JSON, strict Zod schemas, short timeouts, no secrets in replies) and its CLI in `src/main/mcp/home-base-cli.ts`. Either extend that socket with new methods or add a sibling; justify the choice. Wire a CLI verb in `aio-mcp` that uses this channel when no session env is present, and keeps today's agent RPC path when it is.
3. **Reuse, do not fork, the pause logic.** Every entry point must go through `GlobalPauseService` / `SafeRestartService` so notes, refusal-and-resume when a session will not stop, the restart record and `completeAfterRestart()` all behave the same. Add a requester identity for these paths (for example `owner:menu`, `owner:cli`) so the resume note and logs say who asked; check `RecordSchema.requesterId` and `completeAfterRestart()` handle a requester that is not a session.
4. **Resume after a pause taken without the window** must work through the same channels, and a normal relaunch after a manual pause must still offer resume as it does today. Read `global-pause-service.ts` end to end first and confirm what happens to a `ready` pause across a quit and relaunch.

### Decision James must make: do not choose this silently

The owner socket is protected only by file permissions. Every Harness session runs as the same macOS user with `--dangerously-skip-permissions`, so any agent can connect to an owner-only socket and bypass the `agentSafeRestartEnabled` gate. `home-base-control.ts` accepted the same trade-off for pairing codes; restart and resume are more consequential. Before building item 2, write the options into the plan's Status block and stop for James's decision. Options to lay out (with cost and what each actually protects):

- (a) Accept it: owner socket allows everything, document that the agent gate is advisory.
- (b) Owner socket allows `status`, `pause-for-restart`, `reload-window` freely, but `restart` and `resume` still require `agentSafeRestartEnabled` or a fresh native confirmation dialog on the Mac.
- (c) Identify the caller: get the peer pid (macOS `LOCAL_PEERPID`; Node does not expose it, so check what is practical) and refuse if it descends from a Harness-spawned session (`process-lineage.json`).
- (d) Per-call confirmation through the existing mobile gateway / home base pairing, for when James is away from the Mac.

Items 1, 3 and 4 do not depend on this and can proceed.

### Tests

- Each new entry point calls the same `GlobalPauseService` / `SafeRestartService` methods (spy, do not duplicate logic).
- Socket: 0600 permissions, rejects unknown methods and extra fields, timeouts, refuses on Windows the same way home base does, never returns notes or session identities.
- CLI picks the owner channel without session env and the agent RPC path with it; the agent path is still gated by `agentSafeRestartEnabled`.
- Restart record round-trips with an owner requester and `completeAfterRestart()` resumes without trying to wake a session that does not exist.
- Menu items are built on macOS and do nothing destructive without confirmation.

## Not in scope (note in the plan, do not fix here)

- Finding who sent the SIGTERM at 22:55:22. If cheap, add forensics so next time we know: log `process.getgid`/`getpgid` for children at spawn, and record which instances' CLIs died with 143 versus survived, so the pattern can be compared. Do not go further without James.
- The `CliAutoUpdateService` "Waiting for sessions to finish" log spam visible around the incident.

## Done means

- Part 1 merged-ready with tests green (`npm run test`, `tsc` for main and renderer) and the live test passed or deferred per AGENTS.md.
- Part 2 items 1, 3, 4 done and tested; item 2 built to James's chosen option.
- `docs/` updated where pause, restart or recovery is described, plus the Settings copy for "Let agents restart Harness when it is safe" if its meaning changes.
- Report back: the confirmed root cause of the bad URL, what changed, what was deferred, and anything you found that contradicts this prompt.
