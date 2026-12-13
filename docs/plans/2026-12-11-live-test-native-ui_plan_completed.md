# Live-test native UI control: menus, Dock menu, message boxes and window state

## Status

- **Done (12 Dec 2026):** built, reviewed (second independent review PASS) and proved live on signed packaged copies on
  the test Mac: it ran the five open window-recovery checks (2, 4, 5 and the click parts of 7 and 9), all passing; see
  `2026-12-10-window-recovery-and-remote-restart_plan_livetest_completed.md`. The live run found two gaps, both fixed
  here: macOS built-in menu roles (Quit) did nothing through their own click, and a dev-app copy ended when Harness
  quit, so a quit-and-reopen check lost it (`dev-app.js reopen`).
- **Decision (11 Dec 2026, James asked "fix Harness so you can do all this yourself"):** a live-test-only control in the
  copy's main process, driven over CDP like `liveTestPageZoom`, and over a socket in the copy's profile for when the page
  is stopped. It needs no macOS permission.
- **Not done, optional:** real screenshots of the whole screen and clicks through Accessibility would need James to
  grant Screen Recording and Accessibility to Harness once on the test Mac (the copy's computer-use health reports both
  `missing_permission`).

## Why

Over SSH an agent cannot press keys, open the Dock menu, see or click a native message box, or minimise or hide a window
on the test Mac: macOS refuses screen capture and synthetic input there, and CDP key events never reach native menus.
So any live check that needs a menu, a Dock item or an answer to a message box was left for James.

## Design

One channel, `LIVE_TEST_NATIVE_UI` (`instance:live-test-native-ui`), registered only when `isHarnessLiveTest()`:

- `list`: the application menu tree and the Dock menu (label, role, accelerator, enabled, visible, type), the open
  message boxes, and the main window's state (exists, visible, minimised, focused).
- `menu-click` (`menu: 'app' | 'dock'`, `path`: labels from the top): runs that item's own click, the same handler the
  menu or Dock runs. A trailing "…" or "..." is optional in the path. Refused for a missing, hidden or disabled item.
  On macOS Electron leaves most built-in roles (Quit, Hide, About, Minimize, Edit items) to Cocoa, so their own click
  does nothing (found in the live run: Quit was reported clicked and nothing happened). Those are sent the Cocoa action
  the real menu sends, through `Menu.sendActionToFirstResponder` (`terminate:` for Quit). Electron runs only reload,
  force reload, the zoom items, developer tools and the spell checker itself; a built-in role in neither list is refused.
- `dialog-answer` (`dialogId`, `button`): answers an open message box as if that button were clicked: the native box is
  closed and the caller receives that button's index.
- `window` (`operation`: minimize, restore, hide, show, close): acts on the main window only.

Message boxes are seen through a live-test-only wrapper around `dialog.showMessageBox`, installed when the handler is
registered. It records each box (title, message, detail, buttons, default and cancel buttons, whether it is attached to
a window) until it closes. A box with no parent window on macOS blocks the main process, so the control cannot answer
it; `attached: false` in `list` is itself the finding.

The same actions are also served on a socket, `live-test-native-ui.sock`, in the copy's own profile folder (owner-only,
one JSON line in and one out, validated with the same schema), so a check can still use the menus and boxes while the
page is stopped or gone (for example a stopped renderer, where CDP cannot reach the page). Its client is
`scripts/remote-checks/native-ui.js '<json>'`, run with `dev-app.js shell`, which supplies the folder.

Quit and reopen: a dev-app copy ends when Harness quits (its job watches Harness's processes), so a quit-then-open
check lost the copy in the live run. `dev-app.js reopen --port <p>` (remote-run.sh `devapp-reopen`, Mac copies only)
marks the copy; the job then opens Harness once more the same way after the next quit (one that is still a quit 3 s
later, so Harness restarting itself is not doubled) and waits for the new runtime receipt before going on.

Not covered: boxes shown with `dialog.showMessageBoxSync` (they block the main process; for example hook approvals),
what the box looks like on screen, and keyboard accelerators as pressed keys (`list` shows each item's
accelerator; `menu-click` runs the item).

## Files

- `packages/contracts/src/channels/instance.channels.ts`, `packages/contracts/src/schemas/instance.schemas.ts`
- `src/main/ipc/handlers/live-test-native-ui-handlers.ts` (+ spec), registered in `instance-handlers.ts`
- `src/main/app/live-test-message-boxes.ts` (+ spec): the recorder
- `src/main/app/live-test-native-ui-socket.ts` (+ spec) and its client `scripts/remote-checks/native-ui.js`
- `scripts/remote-checks/remote-run.sh` (`devapp-reopen`, the job's reopen loop) and `dev-app.js` (`reopen`), tests in
  `dev-app.spec.ts`
- `src/preload/domains/live-test-native-ui.preload.ts`, wired in `src/preload/preload.ts`
- Generated: `npm run generate:ipc`, `npm run generate:architecture`
- Docs: `docs/plans/livetest-capability-repair-runbook.md` and `docs/plans/livetest-campaign-runbook.md`

## Acceptance

- An ordinary app registers nothing and installs no wrapper.
- `list` shows the View menu's Reload (`CmdOrCtrl+R`) and the Dock pause items; `menu-click` on Reload reloads the app
  document; on "Pause for restart…" in the Dock menu it opens the confirmation, which `list` shows as attached, and
  `dialog-answer` with Pause pauses.
- A message box answered with button 0 resolves with response 0; one closed by its own time limit is not reported as
  answered; a box answered after it closed is refused.
- Strict payloads; untrusted senders refused (`validatedHandler`). The socket is 0600, refuses bad JSON and anything
  the schema rejects, and exists only in a live-test copy.
- Runtime proof on the test Mac: the open window-recovery live checks run with it.
