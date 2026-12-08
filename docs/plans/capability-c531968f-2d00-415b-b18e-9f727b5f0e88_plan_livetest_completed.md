# Live test: dev app on a remote computer, then session reload

Plan: [capability-c531968f-2d00-415b-b18e-9f727b5f0e88_plan.md](capability-c531968f-2d00-415b-b18e-9f727b5f0e88_plan.md). Remediation flow: reproduced defects go in `livetest-remediation-register.md` (see AGENTS.md); this one is not a defect in Harness code.

Prerequisites: either the test Mac's 5-minute load is under 15 on its 10 processors, or the Windows PC's SSH relay works (`ssh -F ~/.ai-orchestrator/remote-checks/ssh_config harness-checks 'echo ok'` prints ok). Neither held on 16 Nov 2026; on 18 Nov 2026 both held and the steps below ran once on the test Mac (see the plan's history). The checker still repeats them.

## Dev app starts on a free remote computer and the session reload step runs

Steps: from the reviewed checkout run `node scripts/remote-checks/dev-app.js start --port <p> --data /tmp/aio-lt-<name> --remote-only [--checked-tree <tree>]`; keep the `AIO_DEV_APP_RECEIPT`; read the running app's application, version and isPackaged back over CDP at `http://127.0.0.1:<p>`; then run the originating check's session reload step; finally `dev-app.js stop --port <p>`.
Expected result: start exits 0 with a receipt naming windows-pc or ct-test-mac; the CDP port answers; reload step produces its evidence; stop leaves no copy in `dev-app.js status`.
Why deferred: both computers were unavailable (test Mac overloaded by other jobs; PC's `wslrelay` stuck), and fixing the PC relay needs a change on that computer outside this plan's authority.

## Evidence run — 2026-12-08 (Plan Queue livetest worker, queue worktree at 48a0548a8)

Check: "Dev app starts on a free remote computer and the session reload step runs" — PASS.

- Preflight: this Mac's load was about 5 on `uptime`; `dev-app.js status` showed no copies on the test Mac and the PC's other ports idle or owned by other items.
- Start: `node scripts/remote-checks/dev-app.js start --port 9771 --data /tmp/aio-lt-queue-9c7b1127 --remote-only` exited 0. Receipt: `AIO_DEV_APP_RECEIPT {"tree":"19e3c7d35ab3cb314ff3b6918d830d19c64649f6","startedAt":"2026-12-08T04:10:20.592Z","computer":"ct-test-mac","mode":"dev","needs":[]}`. Built the main process, the tools helper and the screens, then "ready on port 9771" (about 1.5 minutes).
- CDP read-back at `http://127.0.0.1:9771`: `/json/version` answered `Harness(Dev)/0.1.0 ... Chrome/148.0.7778.280 Electron/42.11.18` (application Harness(Dev); not packaged, receipt mode `dev`); `window.electronAPI.getVersion()` returned `0.1.0`; `getStartupCapabilities()` returned status `ready` (Claude signed out on the test Mac, other tools detected).
- Session reload step (focus emulation and `Page.setWebLifecycleState active` sent first): before, page `http://localhost:64398/setup`, title `Harness`, `document.hidden` false, `electronAPI` present, setup screen text. `Page.reload {ignoreCache:true}`, waited 8 s. After: same URL and title, `electronAPI` present, same visible text. `performance.getEntriesByType('navigation')[0].type` was `reload` and the navigation was 14 s old, which proves the page really reloaded. No renderer error.
- Stop: `dev-app.js stop --port 9771` exited 0 ("stopped the Harness copy on port 9771"); `dev-app.js status` then listed no copy on port 9771 and `curl` to the CDP port got no answer.
- Not tested: a reload with a live AI session open (the test Mac copy has Claude signed out and the check's reload step is the renderer reload, matching the 18 Nov 2026 run); the Windows PC route (the test Mac took the copy first).
- Cleanup: scratch scripts and start log in `/tmp/aio-lt-queue-9c7b1127*` on this Mac removed; the copy's data folder on the test Mac is under `/tmp` and clears on restart there. No defects reproduced, so nothing filed in the register.
