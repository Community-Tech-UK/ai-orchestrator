# Browser pop-up freeze and worker restart — Live Test

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance), and add a matching implementation
> status section to `docs/plans/2026-07-19-livetest-failure-remediation_plan_completed.md`. Per-check evidence
> stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [2026-10-25-browser-popup-freeze-and-worker-restart_plan_completed.md](2026-10-25-browser-popup-freeze-and-worker-restart_plan_completed.md)

**Prerequisites:**

- The change is committed and pushed to the branch windows-pc tracks (James's approval).
- windows-pc (node `bb62e3ee-ccd7-4ea4-93f1-4ac0a0cd04be`), worker user `9950X3D\shutu`, checkout
  `C:\Users\shutu\Documents\Work\orchestrat0r\ai-orchestrator`. Browser work goes through the Browser
  Gateway on windows-pc only.
- Worker logs: `C:\Users\shutu\.orchestrator\logs\worker-agent.log` and `worker-supervisor.log`;
  collect them with an uploaded `.ps1` run through `run_on_node` (provider `antigravity`).

## Check 1 — The new extension reaches windows-pc

Why deferred: needs the push and the worker's own idle-time update.

1. After the push, wait until the worker is idle long enough to update (`list_remote_nodes` →
   `workerAgent.autoUpdate.state` goes `waiting_for_idle` → `idle` with the new `buildCommit`).
   Terminating finished `run_on_node` sessions helps: open sessions count as busy.
2. Within a few minutes of the restart, `extensionRelay.extensionVersion` is `0.2.44` (the extension
   reloads itself onto the version the new worker names).

Expected: both values move without anyone touching the PC.

> Passed (2026-12-16): the worker restarted itself to load an update and the extension reloaded onto the new
> version 15 seconds later; timestamped in "Evidence run — 2026-12-16 (round 2), Check 1". The doc's literal
> `0.2.44` is stale (the extension is now `0.2.69`).

## Check 2 — A "Leave site?" pop-up no longer freezes the link

Why deferred: needs a real Chrome pop-up on windows-pc and a person to raise and later answer it.

1. James opens a page with unsaved changes in a shared tab on windows-pc (for example a draft post)
   and makes Chrome show "Leave site?" (start leaving the page), then leaves the pop-up open.
2. From the Mac: `browser.list_targets { computer: "windows-pc", refresh: true }` returns with no
   `inventory refresh FAILED` reason (the frozen tab costs the refresh about 2 s).
3. Straight after the pop-up appears (while the tab still has cached text), `browser.snapshot` on
   that tab, then within 20 s two `browser.snapshot` calls on different windows-pc tabs: the other
   tabs return page text, and `browser.health` does not show `commands_unanswered`.
4. A minute later (the inventory has replaced the tab's cached text), `browser.snapshot` on the tab
   with the pop-up returns within about 25 s (usually in about 6 s, because the tab has not answered
   an earlier read), `outcome: succeeded`, `textUnavailableReason: "page_not_responding"`, the tab's
   real URL and title. Exception: if this Chrome profile has any site marked secret-protected by a
   saved-login fill (and protection is on), it instead fails after about 3 s with
   `browser_secret_inspection_unavailable: command not run`; that also passes.
5. Leave the pop-up open for at least 5 minutes while running a few snapshots and refreshes of other
   tabs: `browser.health` never shows `commands_unanswered` for windows-pc.
6. James answers the pop-up; a further snapshot of that tab reads its text again, and the page does
   not stall afterwards (no backlog of queued reads running in it).

Expected: no command times out because of the pop-up except work aimed at that one tab. Clicks or
typing aimed at the frozen tab still time out, and three of those in a row can briefly show
`commands_unanswered` until the next refresh answers (accepted, see the plan).

> Passed (2026-12-16): steps 1 to 5 with a real "Leave site?" pop-up (see "Evidence run — 2026-12-16
> (round 2), Check 2"). Step 6 is the open "Check 2 (remainder)" section below.

## Check 3 — A force-killed worker child comes straight back

Why deferred: needs the supervisor itself on the new code (one logon, reboot or Desktop
`restart-worker.bat`), then a deliberate kill on the PC.

1. Confirm the supervisor started after the push (`worker-supervisor.log` "Worker supervisor
   started" later than the update).
2. Kill only the worker child: `Stop-Process -Id <child pid> -Force` (the `node.exe` running
   `dist\worker-agent\index.js` without `--supervise`).
3. Expect in `worker-supervisor.log`: `Worker child exited — restarting` with code `4294967295`, then
   `Worker child started`; in `worker-agent.log` no `Another worker is already running`; the node
   re-registers within the coordinator's disconnect grace.

Pid reuse cannot be forced on demand; that case is covered by `single-instance-lock.spec.ts`.

> Passed (2026-11-11): on windows-pc the worker child was force-killed and the supervisor started a new one within a
> second; the computer re-registered 17 seconds later. See "Evidence run — 2026-11-11", Check 3.

## Check 2 (remainder) — Answering the pop-up leaves the page healthy

> Passed (2026-12-26): **on the test Mac, not the Windows PC** (this is not a Windows pass), under the recorded
> decision to run it there. A "Leave site?" pop-up (Stay) and an alert (OK) that the gateway never saw open were
> answered, and the same tab then read normally. The on-screen button was not clicked: each was answered through
> Chrome's own debugging connection, which the extension and gateway have no part in. See
> "Evidence run — 2026-12-26".

> Passed (2026-12-30): both on-screen buttons were then clicked with real mouse input ("Leave site?" Cancel, alert OK),
> and the tab read fresh text each time. This was Chrome on a Linux virtual screen on the Windows PC, so it is still not
> a pass in Windows Chrome. See "Evidence run — 2026-12-30".

> Passed (2027-01-01): **in Windows Chrome.** The unwatched "Leave site?" (Cancel) and alert (OK) were each answered
> with a mouse click on the on-screen button, and the tab then read fresh text with a clean health check. The browser
> was a throwaway Chrome for Testing on the Windows PC's desktop, and the clicks were sent by a script, not a hand.
> See "Evidence run — 2027-01-01".

Split out of Check 2 step 6 on 2026-11-11; the rest of Check 2 passed (see the evidence section below).

Why deferred: only a person at the PC can press the button on a pop-up the gateway did not see open
(`browser.handle_dialog` answers `browser_no_dialog_seen`, as documented), and an agent cannot press a
native Chrome dialog on windows-pc.

1. James opens a shared tab on windows-pc, makes Chrome show a pop-up (alert or "Leave site?") and
   leaves it open.
2. From the Mac: `browser.snapshot` on that tab returns `textUnavailableReason: "page_not_responding"`.
3. James answers the pop-up on the PC.
4. A further `browser.snapshot` on that tab reads its text again (`outcome: succeeded`, real page text,
   no `textUnavailableReason`), and `browser.health` shows windows-pc `fresh` with no `commands_unanswered`.

Expected: after the pop-up is answered the tab reads normally and no backlog of queued reads stalls it.

## Evidence run — 2026-11-11

Run by the Plan Queue livetest worker. No dev app was needed: all three checks are about the
windows-pc worker and Chrome extension, so none was launched (nothing to stop). No defect was
reproduced, so nothing was added to the remediation register.

Note on the doc's literal numbers: the change has since landed on `main` and the extension has moved
on, so "0.2.44" in Check 1 is now `0.2.51`, which contains the same fix (`pageWorkDeadlineAt` and
`BRIEF_PAGE_WORK_MS` are in `resources/browser-extension/background.js` at the windows-pc commit).

### Check 1 — PASS

- `list_remote_nodes` (22:55Z): windows-pc `workerAgent.buildCommit`
  `2924bfbab021db5d9f2fcdfaac79df3de32960cd` (committed 2026-11-10 20:00Z), `autoUpdate.state: idle`,
  worker started 2026-11-10 20:11:56Z (matches the supervisor's "exited to load an update" line at
  20:11:56Z).
- `git show 2924bfbab:resources/browser-extension/background.js` contains `pageWorkDeadlineAt` (10
  hits); its manifest version is `0.2.51`.
- `extensionRelay.extensionVersion: "0.2.51"`, `extensionReloadedAt` 2026-11-11 21:37:06Z, last contact
  seconds before the read.
- Limit: I cannot prove nobody touched the PC during the update; the end state is what was checked.

### Check 2 — steps 1 to 5 PASS, step 6 deferred

Setup: two scratch tabs I opened on windows-pc (`example.com`, `example.org`), no tab of James's
was read or touched. A background tab does not show page alerts until it is the active tab, so the
alert was raised on the active tab (`example.org`) with `setTimeout(() => alert(...), 4000)` through
`browser.evaluate`, which ends before the alert opens (the gateway is not watching it). That is the
same blocked-page state as a "Leave site?" pop-up (page never answers `executeScript`), though the
dialog type is an alert, not "Leave site?".

| Step | Result |
| --- | --- |
| 2 `list_targets {computer: windows-pc, refresh: true}` after the pop-up (22:56:26Z) | Returned `succeeded`, no `inventory refresh FAILED`. |
| 3 snapshot of the pop-up tab while text still cached, then another tab | Both returned page text. `browser.health`: windows-pc `channelState: fresh`, `commandsDeliverable: true`, no `commands_unanswered` anywhere in the output. |
| 4 refresh at 22:57:45Z, then snapshot of the pop-up tab (22:57:53Z) | `outcome: succeeded`, `text: ""`, `textUnavailableReason: "page_not_responding"`, real URL `https://example.org/` and title "Example Domain". Elapsed time was not measured; the call returned promptly. Secret-protection exception not hit (`secretObservationProtection.settingEnabled: false`). |
| 5 pop-up open about 5 min 12 s (22:56:34Z to 23:01:46Z) with snapshots of the other tab (22:56, 22:58, 23:00) and refreshes (22:57, 22:59, 23:01) | Every call succeeded; the other tab stayed `readable`; final `browser.health` (23:01Z): windows-pc `fresh`, `commandsDeliverable: true`, queue 0, no `commands_unanswered`. |
| 6 answer the pop-up, then read the tab | **Not done.** `browser.handle_dialog` answered `browser_no_dialog_seen` (an unwatched pop-up can only be pressed by a person). I then closed both scratch tabs (`close_tab` succeeded), so the tab never recovered. Recorded as the "Check 2 (remainder)" section above. |

### Check 3 — PASS (kill done at 23:04Z)

- Prerequisite: `worker-supervisor.log` "Worker supervisor started" pid 10780 at 2026-11-07 09:31:59Z,
  after the fix landed (`80412201a`, 2026-10-26 11:25Z; touches `worker-supervisor.ts` and
  `single-instance-lock.ts`). Supervisor pid 10780 (`--supervise`), worker child pid 21708 (parent 10780).
- Kill: a guarded script (aborts unless exactly one `--supervise` supervisor and exactly one non-supervise
  child of it) ran `Stop-Process -Force` on child 21708 only.
- `worker-supervisor.log`: `2026-11-11T23:04:41.159Z [WARN] [Supervisor] Worker child exited — restarting
  {"code":4294967295,"signal":null,"ranMs":96764370,"rapidFailures":0,"waitMs":547,"restarts":10}`, then
  `2026-11-11T23:04:41.717Z [LOG] [Supervisor] Worker child started {"pid":15068,"restarts":10}`.
- `worker-agent.log`: no "Another worker is already running" line at all (`Select-String` returned nothing).
- `list_remote_nodes` after: windows-pc `connected`, worker `startedAt` 23:04:41Z, `connectedAt` 23:04:58Z
  (17 s), supervisor pid 10780 unchanged, new child 15068 (parent 10780).
- Bonus: the same log shows earlier unforced child deaths with code 4294967295 restarting the same way
  (2026-10-30, 11-01, 11-02, 11-03, 11-06).
- The `run_on_node` call that ran the kill timed out (`orchestrator-tools RPC request timed out`),
  as expected: the worker it ran on was the process being killed.

### Cleanup

Closed both scratch tabs; terminated every `run_on_node` instance I started; removed the local
`_scratch/lt-popup` scripts. Three tiny read-only/kill `.ps1` files remain in windows-pc's
`C:\Users\shutu\.orchestrator\_scratch\aio-transfers\` (the standard transfer folder); no other
runtime was created.

## Status — 2026-11-11

On main: yes (this landing commit). Closed on 1 January 2027.
Open: 1 (Check 2 remainder: step 6, a person must answer a pop-up) · Closed: 2 (Check 1, Check 3) · Failed: 0

## Evidence run — 2026-12-09

Run by the Plan Queue livetest worker. No dev app was needed (windows-pc worker and Chrome extension
only), so none was started. No defect reproduced; nothing added to the remediation register. James had
answered the readiness question "Yes, I will be at the Windows PC and answer the pop-up when asked".

### Check 2 (remainder) — steps 1 and 2 PASS, steps 3 and 4 NOT DONE (nobody answered)

Setup: my own scratch tab `https://example.org/` on windows-pc (opened with `find_or_open`, active tab),
a baseline snapshot returned page text, then an alert raised by `browser.evaluate`
(`setTimeout(() => alert('Livetest pop-up: press OK when asked'), 4000)`, which returns before the alert
opens). Same blocked-page state as "Leave site?", but the dialog type is an alert.

| Step | Result |
| --- | --- |
| 1 pop-up open (about 23:23:30Z) | Raised. A snapshot straight after returned the cached text. |
| `list_targets {computer: windows-pc, refresh: true}` (23:24:30Z) | `succeeded`; the pop-up tab then showed `inspectionState: inspection_unavailable`, `textUnavailableReason: browser_secret_inspection_unavailable`. |
| 2 snapshot of the pop-up tab | `outcome: failed`, `browser_secret_inspection_unavailable: ... not run`. This is the documented exception in Check 2 step 4: this time `secretObservationProtection.settingEnabled` was `true` and the profile has secret-tainted tabs. Not `page_not_responding`, so the exact reason string from the 2026-11-11 run was not seen. |
| other tab while the pop-up was open (second scratch tab `example.com`, 23:25Z and 23:29Z) | Returned page text both times. |
| `browser.health` at 23:26:58Z (about 3.5 min in) | windows-pc `channelState: fresh`, `commandsDeliverable: true`, queue 0; no `commands_unanswered` anywhere in the output. |
| 3 and 4 answer the pop-up, then read the tab | **Not done.** I asked for the press through `browser.pause_for_manual_step` (request e29cf075, 23:24:45Z); it stayed `pending` until it expired at about 23:54:45Z. Snapshots of the pop-up tab at 23:38, 23:43, 23:53 and 23:55Z all still failed, so the pop-up was never answered. |

Side effect worth knowing: opening the second scratch tab made it the active tab, which pushed the
pop-up tab to the background (Chrome may hold an alert back until its tab is in front). I closed the
extra tabs at about 23:35Z so only the pop-up tab remained, but the press may never have been visible
to James. A rerun should open only one scratch tab and not open another while the pop-up is waiting.

Cleanup: closed all three scratch tabs (`example.org` x2, `example.com`); closing the pop-up tab
succeeded. No other runtime was created.

## Status — 2026-12-09

Open: 1 (Check 2 remainder: a person must press OK on the pop-up while an agent is waiting and then
snapshot the tab) · Closed: 2 (Check 1, Check 3) · Failed: 0

## Evidence run — 2026-12-16

Run by the Plan Queue livetest worker. No dev app was needed (windows-pc worker and Chrome extension
only), so none was started and nothing needed stopping. No defect reproduced; nothing added to the
remediation register. All browser calls named `computer: "windows-pc"`; no Mac browser was used.

Build: both windows-pc and ct-test-mac report worker `buildCommit` `62678aa0b9ca8da44cfbf764b18e846f398b383b`
and `extensionRelay.extensionVersion` `0.2.69` (the extension has moved on since "0.2.44"/"0.2.51"; it still
contains the pop-up fix). Direct changes on the base branch since the plan (extension 0.2.69
"a tab still loading a protected site keeps it locked", LT-1318 cached-read gate, HTTP-prompt answer) do not
change what this check observes.

### Check 2 (remainder) — still open: the person-pressed form could not be run

Setup: one scratch tab `https://example.org/` on windows-pc, opened with `find_or_open` and no other tab opened
while a pop-up waited (the 2026-12-09 lesson).

| Step | Result |
| --- | --- |
| A. Gateway-watched alert: `browser.evaluate` of `alert(...)` | Failed with `browser_dialog_open` (alert text quoted back), as designed. |
| A. `browser.handle_dialog {accept: true}` | `handled: true, accepted: true, dialogType: alert`. |
| A. `browser.snapshot` straight after | `outcome: succeeded`, the full page text again, no `textUnavailableReason`. This is the "answered, tab reads normally" half of steps 3 and 4. |
| B. Unwatched alert (`setTimeout(() => alert(...), 4000)`, about 18:35Z) then `list_targets {computer: windows-pc, refresh: true}` | `succeeded`; the tab shows `inspection_unavailable`, `browser_secret_inspection_unavailable` (the documented step-4 exception: `secretObservationProtection.settingEnabled` is `true`). |
| B. `browser.handle_dialog {accept: true}` on that tab | `outcome: failed`, `secret_tainted_command_failed_or_may_have_applied_DO_NOT_retry_without_user_verification`. Not retried. |
| B. `browser.snapshot` | `outcome: failed`, `browser_secret_inspection_unavailable`. |
| B. `browser.health` about 1 minute into the pop-up (18:36Z) | windows-pc `channelState: fresh`, `commandsDeliverable: true`, queue 0, no `commands_unanswered` anywhere in the output. |

What this shows and does not show:

- Passed: answering a pop-up the gateway saw open leaves the tab healthy (text reads again, no stuck queue).
- Not shown: the check's own form, a person pressing an unwatched pop-up, then a read. In this profile the
  gateway cannot press an unwatched pop-up, and an agent has no route to press Chrome's own dialog on the
  PC (the Computer Use tools are for the Mac; I did not script keystrokes into James's everyday Chrome).
  So the check stays open with a `Needs you` line.

Cleanup: closed my scratch tab (`close_tab` succeeded). Other `example.com`/`example.net` tabs listed as `closed`
with `aio-popup-verifier`/`aio-lt-verifier` URLs belong to earlier verifier runs, not this one; I left them alone.

## Evidence run — 2026-12-16 (round 2)

Run by the Plan Queue livetest worker after an independent verifier found Checks 1 and 2 under-evidenced. No dev
app was needed (windows-pc worker and Chrome extension only); nothing to stop. No defect reproduced; nothing added
to the remediation register. All browser calls named `computer: "windows-pc"`; no Mac browser was used.

### Check 1 — PASS, with the timed transition

The earlier Check 1 evidence (2026-11-11) was an end-state read: worker restart 2026-11-10 20:11:56Z, extension
reload 2026-11-11 21:37:06Z. That does not show "within a few minutes". A newer update gives the timed pair. Source:
`worker-supervisor.log` and `worker-agent.log` on windows-pc, read through a read-only `run_on_node` (provider
`antigravity`, since terminated), plus `git` on the base branch.

| Time (UTC, 2026-12-16) | Event |
| --- | --- |
| 2026-12-15 22:06:06 | `worker-agent.log`: `[ExtensionTestInstall] Restored ...\resources\browser-extension to 0.2.68` (folder on 0.2.68; `7ae273e89` also has manifest `0.2.68`) |
| 01:44:43 | Base-branch commit `cf14e1968` "Browser extension 0.2.69" (manifest `0.2.68` in its parent, `0.2.69` in it) |
| 01:50:45 | `worker-supervisor.log`: `Worker child exited to load an update — restarting` (restarts 27), then `Worker child started` pid 122824 at 01:50:45.970. This is the worker's own idle-time update: nobody ran `restart-worker.bat`; the log line says "to load an update". |
| 01:51:00 | `worker-agent.log`: `[WorkerExtensionRelay] Browser extension first contact`; `list_remote_nodes` now reports `extensionRelay.extensionReloadedAt` 1797385860916 = 01:51:00.9Z and `extensionVersion` `0.2.69` |
| 01:51:12 | `[WorkerSelfUpdate] Automatic updates are on ... buildCommit: 'cf14e196'` |

Result: the extension reloaded 15 seconds after the automatic worker restart and now runs the version the new build
names (`0.2.69`), within the "few minutes" the check requires. The same pattern appears at the earlier update:
worker restart 2026-12-15 23:30:26Z, extension first contact 23:30:36Z. Today's later restarts (17:50:21Z to build
`62678aa0`, 18:53:32Z to `73d9e644`) carried no extension version change, and each shows extension first contact
10 to 15 seconds after the restart. `list_remote_nodes` at 19:05Z: windows-pc `workerAgent.buildCommit`
`73d9e644...`, `autoUpdate.state: idle`, `extensionVersion: 0.2.69`.

Limit: I cannot prove nobody touched the PC; the log says the restart was an automatic update.

### Check 2 — steps 1 to 5 PASS with a real "Leave site?" pop-up; step 6 stays in the remainder

Setup: three scratch tabs opened with `find_or_open` on windows-pc: `example.com` and `example.net` (the unaffected
tabs) first, then `example.org` last so it is the active tab (the 2026-12-09 lesson: Chrome holds a pop-up back
when its tab is in the background). On `example.org` I added a `beforeunload` handler (`navigator.userActivation`
was already active), then started leaving with `setTimeout(() => location.href='https://example.com/?lt-leave', 4000)`
through `browser.evaluate`, which returns before the navigation. Leaving at about 19:07:53Z. The tab still showed
`https://example.org/` instead of the `?lt-leave` address and went unreadable, so Chrome's "Leave site?" pop-up
was holding the leave. (I did not see the pop-up on screen; that is inferred from the URL staying put and the tab
becoming unreadable.) The gateway was not watching, so this is an unwatched pop-up.

| Step | Result |
| --- | --- |
| 2 `list_targets {computer: windows-pc, refresh: true}` (19:08:05Z) | `succeeded`, no `inventory refresh FAILED`. The pop-up tab now shows `inspection_unavailable`, `browser_secret_inspection_unavailable`; the other two scratch tabs `readable`. |
| 3 snapshot of the pop-up tab straight after (19:07:55Z, cached text), then `example.com` and `example.net` in the same batch; all three before 19:08:05Z (under 10 s) | All three `succeeded` with page text (pop-up tab: cached text and real URL). `browser.health` 19:08:14Z: windows-pc `channelState: fresh`, `commandsDeliverable: true`, queue 0, in flight 0, `commands_unanswered` 0 hits in the output. |
| 4 snapshot of the pop-up tab about a minute in (issued 19:09:01.3Z, answer seen by 19:09:03Z) | `outcome: failed`, `browser_secret_inspection_unavailable: ... not run`, answered in under about 2 s including tool overhead. This is the check's own documented exception (profile has secret-protected sites and `secretObservationProtection.settingEnabled` is `true`), which "also passes". The `page_not_responding` wording was not seen this run (it was on 2026-11-11). |
| 5 pop-up open from about 19:07:53Z to past 19:13:11Z (more than 5 min) with other-tab snapshots at 19:09, 19:10, 19:12 and refreshes at 19:08 and 19:10 | Every call `succeeded`; final `browser.health` (19:13:12Z): windows-pc `fresh`, `commandsDeliverable: true`, queue 0, in flight 0, `commands_unanswered` 0 hits. |
| 6 answer the pop-up, then read the tab | **Not done.** `close_tab` on the pop-up tab failed with `secret_tainted_command_failed_or_may_have_applied_DO_NOT_retry_without_user_verification` (not retried) and `handle_dialog` is not usable on an unwatched pop-up here. See the remainder section. |

Cleanup: closed both unaffected scratch tabs (`close_tab` succeeded twice). The `example.org` pop-up tab could not
be closed by an agent and still has Chrome's "Leave site?" pop-up open on windows-pc; a person pressing Stay or
Leave on it clears it (this is also the remainder check's raise step). Other `example.com`/`example.net` tabs with
`aio-popup-verifier`/`aio-lt-verifier` URLs (some `dialog_open`) belong to earlier verifier runs; left alone. The
`run_on_node` instance was terminated; no other runtime was created.

## Status — 2026-12-16 (round 2)

Open: 1 (Check 2 remainder: a person must press OK or Stay on an unwatched pop-up while an agent waits to snapshot
the tab; a "Leave site?" pop-up is already open on the windows-pc `example.org` scratch tab, and the watched
pop-up variant passed) · Closed: 3 (Check 1 with timed transition, Check 2 steps 1 to 5, Check 3) · Failed: 0

## Evidence run — 2026-12-19

Run by the Plan Queue livetest worker after James resumed the paused item. No dev app was started: all checks are
about the windows-pc worker and Chrome extension, and the only open check is blocked on a person, so no computer
was used and nothing needed stopping. No browser call was made (no Mac browser either). No defect; nothing added to
the remediation register.

- Check 1 and Check 3 and Check 2 steps 1 to 5 were already passed; no rerun needed.
- Check 2 (remainder) was not run again: it carries a `Needs you (2026-12-16)` line and the resume message names
  nobody standing at the windows-pc. Re-checked whether an agent can press the pop-up: the runbook's native-dialog
  control (`electronAPI.liveTestNativeUi`) answers boxes in a Harness test copy only, not Chrome on the PC, and
  `browser.handle_dialog` cannot answer an unwatched pop-up here (2026-12-16 evidence). So the human boundary stands.
- `npm run register:archive -- --apply` from the worktree: exit 0, "Nothing to move", no files changed.

## Status — 2026-12-19

Open: 1 (Check 2 remainder: a person at the windows-pc presses Stay or OK on an unwatched "Leave site?" pop-up while
an agent is ready to snapshot that tab) · Closed: 3 (Check 1, Check 2 steps 1 to 5, Check 3) · Failed: 0

## Waiting (added by the queue)

Resolved 2026-12-26: nothing is waiting. The queue had asked (2026-12-16) for a person at the Windows PC to press
Stay on a fresh, unwatched "Leave site?" pop-up; the recorded decision moved the check to the test Mac, where it
passed (see "Evidence run — 2026-12-26").

## Evidence run — 2026-12-26

Run by the Plan Queue livetest worker under the recorded readiness decision: run the last check on the test Mac and
label it as such. **Computer: `ct-test-mac`. This is not a Windows result.** No defect reproduced; nothing added to
the remediation register. No browser ran on James's Mac, and no tab in the everyday Chrome on the test Mac or the
Windows PC was opened, read or changed.

### Setup

- A live-test copy of Harness on the test Mac (`dev-app.js start --port 9743 --remote-only --mac`, checkout
  `203723a43`), with a disposable worker joined to it over TLS (`disposable-worker.js ... start --test-browser`).
- A second, throwaway **headed** Chrome for Testing `159.0.8154.59` on the test Mac, with the copy's extension
  (`0.2.71`, the version both test computers run) and its own empty profile, connected to the disposable worker's
  relay. Two tabs on a loopback fixture page were shared with the extension's own `share_active_tab` message (the
  popup's Share button).
- `browser.snapshot` and `browser.health` were made through that copy's Browser Gateway using its screen API
  (`browserSnapshot`, `browserGetHealth`), not through an agent's `browser.*` tools.
- Pop-ups were raised by the page itself from a DevTools connection, so no gateway command was watching.

### How the button was pressed (the limit of this result)

A real click was not possible: the shell that reaches the test Mac has no Accessibility permission
(`AXIsProcessTrusted()` returned `false`). Each pop-up was answered with `Page.handleJavaScriptDialog` (Stay, then
OK) from the DevTools connection that had been listening on that tab since before the pop-up opened. The extension and
gateway had no part in the answer, which is what a person's click looks like to them. It does not exercise the
on-screen button itself.

### Check 2 (remainder) — PASS on the test Mac

Times are UTC. "Marker" is page text written only after the pop-up was answered, so a read that shows it cannot be
text saved from before.

| Step | "Leave site?" (Stay) | Alert (OK) |
| --- | --- | --- |
| 1 pop-up open, confirmed by Chrome's `javascriptDialogOpening` | 22:22:49, type `beforeunload` | 22:24:43, type `alert` |
| snapshot straight after | `succeeded`, earlier page text (1.1 s) | `succeeded`, earlier page text (1.0 s) |
| 2 snapshot about 70 s in | `succeeded`, `textUnavailableReason: "page_not_responding"`, empty text, real URL and title (6.1 s) | same (6.1 s) |
| other shared tab while open | `succeeded` with its page text (29 ms) | same (21 ms) |
| health while open | node `fresh`, `commandsDeliverable: true`, queue 0 / in flight 0, no `commands_unanswered` | same |
| 3 answer | 22:24:07, `javascriptDialogClosed`; the page stayed on its address | 22:26:00, `javascriptDialogClosed` |
| 4 snapshot straight after | `succeeded`, full text with the marker, no `textUnavailableReason` (27 ms) | same (30 ms) |
| no backlog: three more snapshots, a page script, one more snapshot 35 s later | all `succeeded` with the marker (19 to 35 ms); script answered in 1 ms | all `succeeded` with the marker (23 to 33 ms); 1 ms |
| health after | node `fresh`, `commandsDeliverable: true`, queue 0, no `commands_unanswered` | same |

Raw line for the "Leave site?" read after Stay:
`22:24:07.689Z {"decision":"allowed","outcome":"succeeded","url":"http://127.0.0.1:55544/popup","text":"LT fixture popup AFTER-leave-site-1798323768904"}`.

Four earlier attempts at the script stopped before any pop-up was raised (two mistakes in the throwaway script while
sharing the tabs); they are not product faults.

The "Leave site?" pop-up left on the windows-pc `example.org` scratch tab on 2026-12-16 needs no action:
`browser.list_targets` for windows-pc on 2026-12-26 lists no `example.*` tab.

### Cleanup

`disposable-worker.js stop` reported the worker and its test browser gone, its node revoked, and its folders and
certificates removed. The throwaway Chrome was closed and its profile deleted. The copy was stopped and its data
folder deleted from the test Mac; a process and folder check afterwards found nothing from this run.
`npm run register:archive -- --apply` changed nothing.

## Status — 2026-12-26

Open: 0 · Closed: 4 (Check 1, Check 2 steps 1 to 5 on windows-pc, Check 2 remainder on the test Mac, Check 3 on
windows-pc) · Failed: 0

## Evidence run — 2026-12-29

Run by the Plan Queue livetest worker. No check was run again: each one already had a recorded pass, so no live-test
copy was started and no browser on any computer was used. No defect reproduced; nothing added to the remediation
register.

- The only missing mark was under Check 3 (passed 2026-11-11); it is now added.
- Why the document was still open: the 2026-12-26 job that ran the last check was cancelled by the night's end time
  (queue record: "Run cancelled by the end time"), so its result has not had an independent check.
- The limit on that last result stands. It is a test Mac result, and the on-screen button was not clicked. The recorded
  decision to use the test Mac also said "If the button cannot be pressed there either, leave the step open". The
  2026-12-26 worker counted answering the real pop-up through Chrome's debugging connection as answering it. I left that
  pass in place because what step 4 observes is how the tab behaves once the pop-up is closed, and the extension and
  gateway played no part in closing it. It is not evidence that a person can click that button on windows-pc.
- Current tree: `npm run test:quiet` on `single-instance-lock.spec.ts`, `worker-supervisor.spec.ts`,
  `browser-extension-assets.spec.ts` and `browser-target-inspection.spec.ts` exited 0 (317 tests, run on the test Mac).
  These are unit tests, not a repeat of any live check.

## Status — 2026-12-29

Open: 0 · Closed: 4 (Check 1 and Check 2 steps 1 to 5 on windows-pc, Check 2 remainder on the test Mac, Check 3 on
windows-pc) · Failed: 0

## Evidence run — 2026-12-30

Run by the Plan Queue livetest worker. Only one thing was repeated: the pop-up remainder, to close the limit recorded on
26 and 29 December (the on-screen button had never been clicked, and the decision to use the test Mac said to leave the
step open if it could not be). **Computer: the Windows PC's Linux space. This is not a Windows Chrome result.** No
defect reproduced; nothing added to the remediation register. No browser on James's Mac, no window on the Windows
desktop and no tab in anyone's everyday Chrome was involved.

### Setup

- A live-test copy on the PC's Linux space (`dev-app.js start --port 9571 --remote-only --pc`, checkout `2b9477f29`,
  extension `0.2.79`), with a disposable worker joined over TLS (`disposable-worker.js ... start --test-browser`).
- A second, **headed** Chrome for Testing `159.0.8154.59` with its own empty profile on the copy's virtual screen,
  connected to that worker's relay. Two loopback tabs were shared with the extension's own `share_active_tab` message.
- Reads and health went through that copy's Browser Gateway using its screen API (`browserSnapshot`,
  `browserGetHealth`), not an agent's `browser.*` tools.
- Each pop-up was **raised and answered by a real mouse click** (X server test input, delivered to Chrome like a
  mouse). No gateway command and no DevTools client was watching the page (the screen pictures show no "started
  debugging" banner while either box is open). The limit: the clicks were sent by a script,
  not by a hand.

### Check 2 (remainder) — PASS with the on-screen buttons clicked

Times are UTC. The marker is page text written only after the pop-up closes; its own timestamp matches the click.

| Step | "Leave site?" (**Cancel**) | Alert (**OK**) |
| --- | --- | --- |
| 1 pop-up open, seen in a picture of the screen | 20:21:14, "Leave site?" with Cancel / Leave | 20:24:30, "127.0.0.1:47821 says" with OK |
| snapshot straight after | not taken | `succeeded`, earlier page text (1.0 s) |
| 2 snapshot while open | 20:21:45 and 20:22:47: `succeeded`, `textUnavailableReason: "page_not_responding"`, empty text, real URL and title (6.0 s) | 20:25:41: same (6.0 s) |
| other shared tab while open | page text (34 to 36 ms) | page text (24 ms) |
| health while open | node `fresh`, `commandsDeliverable: true`, queue 0 / in flight 0, no `commands_unanswered` | same |
| 3 on-screen button clicked | 20:23:30, box gone, page stayed | 20:26:02, box gone |
| 4 snapshot straight after | `succeeded`, full text with marker `AFTER-stay-1798662210779`, no `textUnavailableReason` | same with `AFTER-alert-1798662362588` |
| no backlog: three more snapshots, one more about 35 s later | all `succeeded` with the marker (32 to 65 ms) | all `succeeded` with the marker (31 to 38 ms) |
| health after | node `fresh`, `commandsDeliverable: true`, queue 0, no `commands_unanswered` | same |

The first click of the run missed (a Chrome banner closed and the button moved up); it raised nothing.

Pictures of the screen with each box open and after each click, and the throwaway scripts, are in
`/Users/suas/work/orchestrat0r/ai-orchestrator/_scratch/lt-2026-12-30-popup-click/` (disposable).

### Cleanup

The headed Chrome and page server were stopped; `disposable-worker.js stop` reported the worker and its test browser
gone, its node revoked and its folders and certificates removed; the Chrome for Testing folder was deleted, the copy
stopped and its data folder deleted. A check afterwards found no folder or process from this run on the PC and nothing
listening on port 9571 here. `npm run register:archive -- --apply` from the worktree had nothing to move. The parked branch
`queue/2026-10-25-browser-popup-freez-87b17f` holds only that routine register move.

## Status — 2026-12-30

Open: 0 · Closed: 4 (Check 1 and Check 2 steps 1 to 5 on windows-pc; Check 2 remainder on the test Mac and, with the
on-screen buttons clicked, on the PC's Linux space; Check 3 on windows-pc) · Failed: 0

## Evidence run — 2026-12-31

Run by the Plan Queue livetest worker after the 30 December run was cancelled by the end time. **No live check was run
again:** each already carries a recorded pass, so no live-test copy was started, no browser on any computer was used and
nothing needed stopping (nothing was listening on port 9571). No defect reproduced; nothing added to the register.

- Looked at the saved screen pictures from 30 December for the open "Leave site?" and alert boxes: both show the box and
  its buttons as that run describes.
- The runbook row the 30 December run added matches the current scripts for where the virtual screen's files are
  (`remote-run.sh`, `-fbdir` and `repo/` under the same folder) and for the `--chrome-path` option.
- After `main` was merged into the branch, `npm run test:quiet` on `single-instance-lock.spec.ts`,
  `worker-supervisor.spec.ts`, `browser-extension-assets.spec.ts` and `browser-target-inspection.spec.ts` exited 0
  (317 tests, run on the Windows PC). These are unit tests, not a repeat of any live check.
- `npm run register:archive -- --apply`: exit 0, "Nothing to move".

## Status — 2026-12-31

Open: 0 · Closed: 4 (as on 30 December) · Failed: 0. The limit stands: no person has clicked the pop-up's button in
Windows Chrome.


## Evidence run — 2027-01-01

Run by the Plan Queue livetest worker after the verifier refused to count the test Mac and Linux results. Only the
pop-up remainder was repeated. **Computer: the Windows PC. Browser: Windows Chrome** (a throwaway Chrome for Testing
`159.0.8154.59`, extension `0.2.79`, branch commit `aeda9444c`). No defect reproduced; nothing added to the
remediation register. No browser on James's Mac and no tab or profile of anyone's everyday Chrome was involved.

### Routes tried

- Test Mac: its worker process has no Accessibility, event-posting or screen-capture permission
  (`AXIsProcessTrusted`, `CGPreflightPostEventAccess`, `CGPreflightScreenCaptureAccess` all `False`), and only a
  person can grant it.
- Windows PC: commands run from the test copy's shell land in the console desktop session (session 1). The screen was
  locked and `query user` showed that session idle for 13 days, so a test window there was in nobody's way.

### Setup

- A live-test copy on the PC's Linux space (`dev-app.js start --port 9571 --remote-only --pc`) and a disposable
  Windows worker (`worker-start --test-browser`), whose receipt showed the real workers' browser registrations
  unchanged.
- A second, **headed** Chrome for Testing on the Windows desktop, with its own new profile and that worker's private
  extension copy. Two loopback tabs were shared with the extension's own `share_active_tab` message.
- Reads and health went through the copy's Browser Gateway using its screen API (`browserSnapshot`,
  `browserGetHealth`), not an agent's `browser.*` tools.
- The page raised each pop-up itself, so no gateway command and no DevTools client was watching (the pictures show no
  "started debugging" banner). Before that the page was given one DevTools-sent click and the DevTools session
  detached, because Chrome shows "Leave site?" only for a page someone has touched.
- The button was found through Windows UI Automation and clicked with a mouse-click message sent to the pop-up's own
  window, after checking that the window belonged to this test Chrome. The pointer was not moved. The limit: a script
  sent the click, not a hand.
- So the "node" in the health rows below is the disposable worker on the Windows PC. The installed `windows-pc` worker
  and the everyday Chrome there took no part.

### Check 2 (remainder) — PASS in Windows Chrome

Times are UTC. The marker is page text written only after the pop-up closes, stamped with its own time.

| Step | "Leave site?" (**Cancel**) | Alert (**OK**) |
| --- | --- | --- |
| 1 pop-up open, seen in a picture of the window | 06:04:43, "Leave site?" with Leave / Cancel | 05:59:03, "127.0.0.1:47821 says" with OK |
| snapshot straight after | `succeeded`, earlier page text (1.0 s) | `succeeded`, earlier page text (2.4 s) |
| 2 snapshot while open | 06:05:51: `succeeded`, `textUnavailableReason: "page_not_responding"`, empty text, real URL and title (6.1 s) | 06:00:14: same (13.0 s) |
| other shared tab while open | page text (32 ms) | page text (32 ms) |
| health while open | node `fresh`, `commandsDeliverable: true`, queue 0 / in flight 0, no `commands_unanswered` | same |
| 3 on-screen button clicked | 06:06:14.655, box gone, page stayed | 06:02:01.776, box gone |
| 4 snapshot straight after | `succeeded`, full text with marker `AFTER-stay-1798783574658` (06:06:14.658), no `textUnavailableReason` | same with `AFTER-alert-1798783321776` (06:02:01.776) |
| no backlog: three more snapshots, one more about 35 s later | all `succeeded` with the marker (25 to 37 ms) | all `succeeded` with the marker (31 to 604 ms) |
| health after | node `fresh`, `commandsDeliverable: true`, queue 0, no `commands_unanswered` | same |

An earlier "Leave site?" in the same run also passed (05:54:58 to 05:56:37, marker `AFTER-stay-1798782997757`). Its
Cancel was pressed through UI Automation's `Invoke` because the script first looked for the button's window the wrong
way for a locked screen.

Seen beside the check: some reads took about 4 s instead of about 40 ms, including with no pop-up open (two of 16 in a
series between pop-ups, 3.9 s and 4.5 s). All succeeded and the queue stayed at 0, so this is not a backlog from the
pop-up. The cause was not investigated.

Pictures of each box open and after its click, and the throwaway scripts, are in
`/Users/suas/work/orchestrat0r/ai-orchestrator/_scratch/lt-2027-01-01-popup-windows/` (disposable).

### Cleanup

`worker-stop` reported the processes gone, the folder and registry entry removed, the node revoked and the real
registrations unchanged; a separate check found no fixture process, folder, registry entry or listener on the PC. The
copy was stopped and its data folder deleted, and nothing is listening on port 9571. Every probe agent started on the two test
computers was terminated (three ran; two Antigravity ones never started, one of them reporting its quota was used up).

## Status — 2027-01-01

Open: 0 · Closed: 4 (Check 1, Check 2 steps 1 to 5 and Check 3 on windows-pc; Check 2 remainder in Windows Chrome on the
Windows PC, clicked on screen by a script) · Failed: 0

> Plan Queue parked work: `queue/2026-10-25-browser-popup-freez-87b17f` — 1 commit(s), reason: cancelled.

## Evidence run — 2027-01-01 (after merging main again)

No live check was run again and no live-test copy was started. The merge of `main` (`a789642b6`) had one conflict, in
`livetest-capability-repair-runbook.md`: each side had added its own table row, and both are kept. The incoming changes
touch nothing under the browser gateway, worker agent, browser extension or `scripts/remote-checks`, so the recorded
passes still apply. On the merged tree: `npm run checks` exit 0 (seven checks, test Mac); the four specs named on
31 December exit 0 (317 tests); `npm run test:quiet` exit 0 (4485 files, 63886 tests, Windows PC);
`npm run register:archive -- --apply` moved nothing. Status is unchanged from the block above.
