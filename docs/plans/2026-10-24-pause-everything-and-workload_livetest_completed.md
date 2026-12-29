# Pause for restart and workload: live checks

**Closed on 18 December 2026.** Every check passed or was closed by James below. Status lines further down are history.

## James's decisions, 18 December 2026

- The real provider note from a Codex session on another computer is **not completed, won't complete**. The same check passed with Claude. The Codex sign-in approved on 14 December is no longer needed.

These no longer stop this document from closing. Don't ask James for them again, and don't start a repair for them.

## James's decision, 14 December 2026

James approves signing a disposable Windows worker in to his personal Codex account for the "real provider note from a session on another computer" check. Raise the sign-in approval card as normal; he will approve it.


> Current capability status: see [14 November reassessment](#capability-reassessment--2026-11-14). Earlier evidence below is historical; no acceptance checkbox has been closed by this reassessment.

**Status:** sections 1 to 4 pass. Section 1 was repeated after the fixes on a signed packaged copy on 16 December 2026: queued messages arrived once, after the continuation, auto-approve was kept, and the queue saved its work before other sessions were interrupted ([signed package run](#evidence-run--16-december-2026-signed-package)). That run did not try to start new work during the pause; a dev copy the same day did: a new queue job and a new loop waited until Resume ([admission check](#admission-check--16-december-2026)). Sections 2 and 3 were re-checked on a dev copy after the fixes ([13 December recheck](#fix-recheck--13-december-2026)). Open: one deferred check, a real provider note from a session on another computer, which needs James ([what is missing](#real-provider-note-from-a-session-on-another-computer); re-checked first-hand in [the 16 December boundary check](#sign-in-boundary-check--16-december-2026)). New minor defect outside section 1's expected results: LT-1376, "Safe to restart" while a hand-paused loop is still finishing its round (repaired 17 December by the existing-blockers item and rechecked on a signed package; independent review pending, see the register). On 17 December a dev copy showed a real unsaved edit being saved by the pause, and a loop and a queue run submitted while notes were still being collected both waiting until Resume ([17 December run](#evidence-run--17-december-2026-pending-edit-and-new-work-during-note-collection)). Earlier runs: [13 December](#evidence-run--13-december-2026).
**Plan:** [Implementation plan](2026-10-24-pause-everything-and-workload_plan_completed.md).
**Prerequisites:** an installed build containing this implementation, main and renderer rebuilt, plus James's permission
and a quiet moment to quit the running Harness. Never restart an app that still has live sessions without James.
Record the build, app instance and date. Use disposable working folders and sessions.

**Routing:** browser and desktop work use `windows-pc` through the Browser Gateway after worker/channel preflight.
Never fall back to a Mac browser or desktop without task-specific permission. The real Mac restart needs James.

**Remediation flow:** read [the campaign runbook](livetest-campaign-runbook.md). Record reproduced defects in
[the remediation register](livetest-remediation-register.md), with a matching implementation-status section in
`2026-07-19-livetest-failure-remediation-followup_plan.md`. Keep per-check evidence here. Rename this file
`_livetest_completed.md` only when every check passes. Do not add requirements to completed documents.

**Why deferred:** these checks exercise real provider interruption, process exit, relaunch and remote worker continuity
in the installed app. The current Harness contains live sessions and must remain running. Agent-runnable checks of
persisted batches, scripted notes, hold/release, manual pickup, resume, queues and slider decisions run headlessly.

## 1. Real provider pause and restart

1. Leave `pauseFeatureEnabled` off. Set Workload to Balanced. Start disposable Claude and Codex sessions on small tasks,
   one Plan Queue run and one loop. Also leave one previously paused queue run or loop untouched.
2. Open Work and choose Pause for restart. Expect new engine work to wait, notes progress to advance, queue checkpoints
   to finish before workers are otherwise touched, and the loop round to stop. No failed/crashed round is recorded for
   this interruption. Expect one short agent note per reachable busy ordinary session, basic notes for unavailable ones.
3. Confirm that a manually opened new chat still accepts a message, and permission answers remain usable.
4. Only after Safe to restart appears, choose Quit Harness. Relaunch the installed app. Expect the recorded sessions
   to remain waiting, recovery banner to omit duplicates, and no automatic engine restart.
5. Press Resume once. Expect each recorded busy session to continue from its note, idle sessions to reopen without a
   new turn, recorded queue/loop work to continue, and previously paused unrelated work to stay paused. Queued user
   messages must arrive after the continuation turn, once each. Confirm the saved note copies are removed.

Evidence: [13 December run](#evidence-run--13-december-2026).

> Failed (2026-12-13): LT-1240, LT-1331 (first run)
>
> Passed (2026-12-13) after the fix, on a dev copy: queued messages survive the quit and arrive once after the continuation; resumed sessions keep auto-approve. See [the fix recheck](#fix-recheck--13-december-2026), run A.
>
> Passed (2026-12-17), the two parts the signed run could not show: a real unsaved edit in a running queue job's folder was saved by the pause before any session was touched, and a loop and a queue run submitted while notes were still being collected waited until Resume. See [the 17 December run](#evidence-run--17-december-2026-pending-edit-and-new-work-during-note-collection).
>
> Passed (2026-12-16) on a signed packaged copy, steps 1 to 5: see [the signed package run](#evidence-run--16-december-2026-signed-package). That run did not try to start anything new during the pause, so step 2's "new engine work waits" rests on a separate dev-copy run: see [the admission check](#admission-check--16-december-2026).

## Preparation run — 2026-10-24

James approved the Mac quit/relaunch campaign in this session. No installed-app restart or pause has been performed.

- The installed `/Applications/Harness.app/Contents/Resources/app.asar` contained no `global-pause`,
  `work-admission` or `work-control.component` paths. Restarting that installation would not test this implementation.
- `rtk proxy npm run localbuild` exited 0 using Node 24.22.1 and produced
  `release/Harness-0.1.0-mac-arm64.dmg`. Full output: `_scratch/pause-live-localbuild.log`.
  Renderer compilation emitted a nonfatal initial-bundle budget warning.
- The new archive's 17 main-process pause/admission JavaScript modules and bundled preload matched the rebuilt
  files byte for byte. The archive also contains the renderer output. Evidence: `_scratch/pause-live-package-check.json`.
  An initial inspection used a nonexistent guessed admission filename; the corrected check enumerated the actual
  built modules and passed. Neither archive inclusion nor these comparisons establish live runtime behaviour.
- `codesign --verify --deep --strict --verbose=2 release/mac-arm64/Harness.app` exited 0.
  This is a signed local development build; the normal localbuild pipeline explicitly skips notarization.
- `hdiutil verify release/Harness-0.1.0-mac-arm64.dmg` exited 0 and reported a valid disk-image checksum.
- Windows worker roster and Browser Gateway health reported `windows-pc` connected with its extension channel fresh,
  commands deliverable and no active connection storm during this session's preflight. Remote pause/resume is untested.
- Computer Use health reported capture, accessibility and input available. Harness itself is a hard-denied target under
  the session's Computer Use policy. The supported pause CLI exposes only status/hold/release; its help and command
  validation reserve Pause for restart, Resume and Discard for James in Harness. No alternative UI-control route was used.

**Next operator step:** when existing work is safe to stop, quit the old Harness, install the new DMG and reopen Harness.
Then execute the four campaigns above with disposable sessions. Agent-driven Harness UI control remains prohibited;
James must operate its pause/restart/resume controls. All four campaign results remain pending. The running installation,
settings and sessions were left untouched; no commit or push was made.

## 2. Skip notes, manual pickup and interrupted resume

1. Repeat with a slow busy session. During collection choose Skip the rest. Expect the note turn to stop before ready,
   with a basic saved note and no further model calls for sessions not yet asked.
2. Type a new message into a waiting recorded session. Expect its held-session line to disappear, its saved note to be
   voided, the message to go through and a later Resume not to restart that same session again.
3. In a disposable campaign, quit part way through Resume and relaunch. Expect Resume was interrupted and Resume the
   rest. Already resumed entries must not receive a second continuation.

Evidence: [13 December run](#evidence-run--13-december-2026).

> Failed (2026-12-13): LT-1332 (first run)
>
> Passed (2026-12-13) after the fix: an ordinary quit during Resume leaves the rest waiting and no entry gets a second continuation. See [the fix recheck](#fix-recheck--13-december-2026), run B.

## 3. Remote session on windows-pc

Preflight the worker and Browser Gateway channel explicitly. Start a disposable session on `windows-pc` using the normal
remote-session path. Pause, quit/relaunch the coordinator and Resume. Expect remote interruption/note/revival over the
worker connection. Repeat with the worker deliberately disconnected under James's control: expect a basic note explaining
why an agent note was unavailable, a clear failed-resume entry if still unreachable, and local sessions unaffected.

Evidence: [13 December run](#evidence-run--13-december-2026).

> Failed (2026-12-13): LT-1334, LT-1335 (first run)
>
> Passed (2026-12-13) after the fix: the remote session reopens on its worker, a disconnected worker gives a plain failed entry while local work carries on, and an empty session is not recorded. See [the fix recheck](#fix-recheck--13-december-2026), run C. The real-provider half is the deferred check below.

## 4. Workload during real heavy work

While disposable local queue/loop work is running, choose Lightest. Observe local `uptime` before and after with
`rtk proxy uptime`. Expect running work to finish, only one queue job and loop round to be admitted thereafter,
no more than two local helper agents, background indexing waiting, and busy-computer starts waiting. Raising to Balanced
must restore each run's prior limits; Busy/Most must permit at least as much as Balanced. Remote work must not consume
local helper/engine capacity. Do not interpret one load reading as a performance benchmark.

Evidence: [13 December run](#evidence-run--13-december-2026).

> Passed (2026-12-13)


## Capability reassessment — 2026-11-14

All four real-work campaigns remain open. On the empty disposable remote app, actual pause IPC reached holding and resumed; restart-pause without notes reached ready and resumed. A separate hardened Claude session answered, but no busy pause, note-writing, queue/loop cancellation, quit/relaunch, remote disconnect or workload-limit scenario ran. Next: use the isolated packaged runner, permitted providers, scratch queue/loop and test-owned worker to execute each original campaign with before/after work and process evidence. These are test setup and lifecycle capabilities, not a need to restart the production Harness.

Evidence: [bounded remote probe and cleanup](2026-11-14-livetest-capability-repair_evidence/remote-probe.md). Implementation and next checks: [existing-blocker repair plan](2026-11-14-livetest-existing-blockers_plan.md). The probe was an unpackaged development app; packaged, exact-account and UI acceptance requirements above are unchanged.


## Evidence update — 1 December 2026 (existing-blockers Step 5 reconciliation)

Reread against sections 1 to 4. No box is closed; what ran is partial and listed below.

- **Section 1, one Claude session (14 November 2026, signed packaged copy):** a busy hardened Claude turn was in progress when restart-pause began; an agent-written note was kept, the session settled and the page showed Safe to restart; the supported quit exited the first process; relaunching the same bundle and profile kept phase `ready` and the note with no live session; Resume restored one session, sent exactly one internal continuation, the session settled idle, and a second Resume left the continuation count at one. Receipt: [packaged runtime](2026-11-14-livetest-capability-repair_evidence/packaged-runtime.md). Not in that run: Codex, a Plan Queue run, a loop, an untouched previously paused item, a new chat during the pause, queued user messages.
- **Section 1/2, one queue run (30 November 2026, dev copy on the test Mac, not packaged):** with a Claude worker busy, restart-pause without notes reached `ready` within 5 seconds: worker session gone, run `paused`, item `queued`, nothing running, 4 held sessions. Resume ("Resumed 5 pieces of work") brought back a single Codex check, then landing, and the run `completed` with one worker and one check (nothing duplicated). By the real screen: "Pause now without notes" gave phase `ready`, the Resume button and the quit hint appeared, and Resume said "Resumed 4 pieces of work". Pause without notes means the notes-progress, Skip the rest, manual pickup and interrupted-Resume parts were not exercised, and no quit and relaunch was done on this copy.
- **Section 3, not run:** the test-Mac disposable worker was disconnected and recovered on 30 November (a scripted stand-in provider: the session went to error at once, the node read disconnected about 50 seconds later, a restart after reconnect answered `OK`), but no pause, quit or Resume was run with a worker, and nothing involved `windows-pc`.
- **Section 4, not run.** No synthetic load was created.


## Evidence run — 7 December 2026 (Codex, test-Mac dev copy)

No box is closed. Environment: a dev copy (not the signed package) on the test Mac, started with `dev-app.js start --mac --port 9644`, its own data folder, driven over its debugging port with focus emulation on. Claude and Copilot are not signed in on the test Mac (startup capabilities: Claude "isn't signed in", Copilot "isn't signed in"; Codex and Cursor ready), so every session below is a disposable **Codex** session in a scratch folder; no Claude half was possible. Evidence slices: [log and database slices](2026-10-24-pause-everything-and-workload_livetest_evidence/log-and-db-slices.txt) and the dev-app start receipts in the same folder. Two defects were reproduced: [LT-1239](livetest-remediation-register.md#lt-1239) and [LT-1240](livetest-remediation-register.md#lt-1240).

### Section 1 (partly run, one check fails)

- Steps 1 and 2, sessions only. One busy Codex session (`sleep 240`): Pause for restart with notes went `collecting` / `writing-notes` (a basic note at once) and reached `ready` about 10 seconds later with an agent-written note (the note names the running shell session and the next step). A second run with two busy sessions (`sleep 90`) reached `ready` in 6 seconds, both agent notes, both sessions `idle` (not cancelled), `runningWork` 0. Not run: a Plan Queue run or a loop during the pause, the "no failed round" check, and the untouched previously paused item. (The queue-run pause was covered separately on 30 November, below.)
- Step 3: with the pause at `ready`, a brand-new chat accepted a message and answered `PONG`. Permission answers during a pause were not exercised.
- Step 4: `globalPauseQuit()` quit the copy; relaunching the same data folder with `dev-app.js start` showed phase `ready`, all five recorded entries held, both agent notes kept, and **no live session** (no automatic engine restart). The recovery banner on screen and its duplicate handling were not looked at (API only).
- Step 5: Resume ("Resumed 5 pieces of work") reopened the idle sessions without a new turn (their user-turn lists were unchanged) and gave each busy session exactly one continuation (the `prompt_admissions` rows with source `global-pause-resume` count 1 per originating session across all resumes). After Resume the pause state was `none` with no entries, so the saved notes were removed. **Fails:** the two messages queued behind the busy sessions through the renderer's own send path never arrived. They had survived the pause (both `queued`, nothing delivered while paused) but were marked `cancelled` about 390 ms after the quit began. Filed as LT-1240. Resume itself, without a quit in between, was also run on one session with a queue row added straight through the IPC (not the renderer's path): the row stayed `queued` and was never sent, because the renderer decides when to drain; that run says nothing either way and is not counted.

### Section 2 (steps 2 and 3 run; step 1 fails)

- Step 1: three busy Codex sessions plus two idle; Pause with notes, then Skip the rest 1.5 s later. **Fails (LT-1239):** the pause stayed in `collecting` with the three sessions force-stopped (`cancelled`), and 31 seconds later the Pause call returned "The note turn has not stopped. Check the session before restarting." A second press of Pause without notes then reached `ready` with basic notes (338 to 411 characters), so recovery needs a second press. The log shows two interrupts per session 6 ms apart, the second one escalating to a hard stop. "No further model calls for sessions not yet asked" was not separable, because all three notes were requested at once.
- Step 2 passes: typing into a waiting recorded session (a plain send to the held session) removed it from the held list, the entry became `void` with reason `picked-up-by-james` and an empty note, the message went through and was answered `MANUAL`, and the next Resume reported "Resumed 0 pieces of work" with no new turn on that session.
- Step 3 (a harder variant than the check): with 5 idle entries already resumed and 3 busy ones still `ready`, the copy's main process was killed with `kill -9` (pid checked first: its environment named this data folder and its command line the debugging port). After relaunch the state read phase `resuming`, `resumeInterrupted: true`, the same eight entries, no live sessions. The next Resume reported "Resumed 3 pieces of work" and each of the three busy sessions got exactly one continuation. Only idle entries had been resumed before the interruption, so "an already resumed busy entry gets no second continuation" was not directly exercised. This was a crash, not a quit part way through Resume.

### Section 3 (not run)

No remote session was started. `windows-pc` has no AI tool signed in for a disposable copy, and a disposable worker on the test Mac (fresh home) has no provider sign-in either (the 30 November evidence: only a scripted stand-in could answer there). A stand-in reply is not a provider note, so it was not used to claim pause, note or revival over the worker connection. Worker disconnect/recovery without a pause was already shown on 30 November.

### Section 4 (partly run: queue jobs only)

On a 10-core test Mac, with the copy at workload level 1 (Lightest) and three long Plan Queue fixture runs started (Codex workers, Cursor checkers), `runningWork.queueJobs` was exactly 1 and exactly one session was busy in all 22 samples over about 110 seconds; the three runs stayed `running`. Switching to Balanced (level 3) admitted three jobs and three busy sessions within 5 seconds and held them through all 16 samples (about 80 seconds). Test-Mac `uptime` (1, 5, 15 minute) read 1.37 / 3.00 / 3.95 before, 3.97 / 3.59 / 4.06 after the Lightest samples and 4.34 / 3.88 / 4.13 after the Balanced samples; one reading is not a benchmark. Not run: loop rounds, the two-helper cap, background indexing waiting, busy-computer starts waiting, Busy and Most permitting at least Balanced, remote work not consuming local capacity, and each run's prior limits (only the admitted count was observed).

### Cleanup

All sessions terminated (0 left), all three fixtures removed (0 left), workload level back to 3, scratch working folders removed, copy stopped (`dev-app.js stop`). Its data folder `/tmp/aio-lt-queue-06edfd22` is still on the test Mac (it needs a running copy to remove through `shell`); a restart there clears `/tmp`.





## Evidence run — 13 December 2026

A dev copy built from this job's working folder, on the test Mac (10 cores), not the installed packaged app. Port 9644,
own data folder, driven over its debugging port with focus emulation on. Claude and Codex were both signed in this time.
`pauseFeatureEnabled` off. Times are UTC. Evidence: [log and database extracts](2026-10-24-pause-everything-and-workload_livetest_evidence/log-and-db-slices-2026-12-13.txt).

### Section 1 (fails: LT-1240, LT-1331)

Set up: one busy Claude and one busy Codex session, each with a queued message typed through the renderer's send path, a
long Plan Queue fixture run, a running loop and a hand-paused loop.

- Steps 1 and 2 pass. The real "Pause for restart" button showed "Stopping background work", then notes 0/2 to 2/2, and
  Safe to restart about 11 seconds after the press, with an agent note for both busy sessions. The running loop ended
  "Paused by request" with no failed round. The queue run was paused with its item queued, not parked. The hand-paused
  loop was not recorded. Basic notes for unavailable sessions are covered in section 3.
- Step 3 passes. A new chat opened during the pause accepted a message. A Claude permission request was answered with
  "Allow this once" and the turn completed.
- Step 4 passes. The real "Quit Harness" button, then a relaunch: phase `ready`, no live session, "Paused for restart,
  4 sessions waiting · Resume", and nothing in the recovery banner.
- Step 5: Resume said "Resumed 6 pieces of work". Each busy session got one continuation, idle sessions no new turn, the
  loop ran again, the queue run completed and landed, the hand-paused loop stayed paused and the saved notes were
  removed. **Fails:** both queued messages were marked `cancelled` at quit (01:19:50 and 01:19:52) and never sent
  (LT-1240). The revived sessions had auto-approve off although they had it on before, so the Claude one stopped on a
  permission request and the Codex one came back read-only (LT-1331).

### Section 2 (fails: LT-1332)

- Step 1 passes (this was LT-1239, now fixed). Three busy sessions (two Codex, one Claude). Skip the rest was pressed
  1.4 seconds after Pause for restart; the pause was `ready` about 0.1 seconds later, every session `idle`, all three
  notes basic. Only one session had been asked for a note; the other two were never asked.
- Step 2 passed on 7 December and was not run again.
- Step 3 **fails** (LT-1332). An ordinary quit 23 seconds into Resume marked all three entries `failed` and the batch
  `resumed`, leaving nothing to resume after relaunch. A second run that killed the process instead did show "Resume was
  interrupted · Resume the rest". An entry already marked resumed got exactly one continuation; the entry whose turn was
  still running got it twice (01:58:35 and 02:05:18). "Resume the rest" then finished ("Resumed 2 pieces of work").

### Section 3 (fails: LT-1334, LT-1335)

A copy with other computers switched on, and a disposable worker on `windows-pc` whose `claude` was a scripted stand-in
that sends no text. So this run shows the interrupt, note request and revival path over the worker connection, not a
note from a real provider (deferred below).

- Connected: Pause for restart interrupted the remote session and sent the note request over the worker connection. With
  no reply text the pause waited the whole 180 second note limit and saved a basic note. After quit and relaunch the
  worker reconnected, but Resume reopened the remote session on the coordinator, where it failed: "Working directory does
  not exist" (LT-1334). The local Codex session resumed.
- Worker held disconnected: the pause was `ready` in about a second with a basic note saying the session could not be
  asked. After quit and relaunch with the worker still off, the remote entry failed with the same misleading folder
  message (LT-1334). A local session that had never been sent anything was also reported as "Could not resume", with
  nothing in History to reopen (LT-1335).

The test worker was stopped afterwards: its folder was removed and its pairing revoked.

### Section 4 (passes)

- Before: two long queue fixture runs working at Balanced (`workerSlots` 3, `verificationSlots` 2). The slider was moved
  with real arrow key presses on the Work control.
- Lightest: both running jobs carried on. A third run stayed `queued` until both had finished, then started. Two loops:
  40 samples over 160 seconds showed never more than one round running. A Claude session asked for three helpers got
  two; the third was refused with "Harness is set to a light workload (at most 2 helper agents at once)".
- Lightest, background work: a newly added folder's code index, code memory warm-up and project knowledge mirror did not
  start until the slider was raised. The index read `queued` for 60 seconds and started on the move to Balanced.
  (It then failed for a reason unrelated to workload: LT-1338.)
- Lightest, busy computer: with the full test suite running on the test Mac (one minute load 10.6 rising to 18.7,
  limit 7.5) a new loop, with no other loop running, held its first round for about 60 seconds. It started within
  seconds of moving to Balanced while the load was still about 20.
- Balanced, Busy and Most: two loop rounds and two queue jobs ran at once at Balanced and at Busy, a helper started at
  Busy, and at Most a third job started once the load fell to the queue's own limit of 30. The runs' saved settings were
  unchanged throughout.
- Test Mac `uptime` (1, 5, 15 minute): 4.76 / 3.60 / 4.12 before; 4.27 / 3.69 / 4.06 just after moving to Lightest;
  2.12 / 2.95 / 3.52 after the loop samples; 38.53 / 20.94 / 11.25 at Most with the test suite running. These are
  readings, not a benchmark.
- "Remote work must not consume local helper/engine capacity" is out of date and was not tested: the later plan
  `2026-11-08-agent-sessions-on-other-computers`, item B.4, deliberately made work on other computers count against the
  "at once" limits (only this Mac's load is ignored for it).

### Cleanup

Loops cancelled, fixtures removed, copy on port 9644 stopped, and its data and scratch folders removed from the test Mac.

## Fix recheck — 13 December 2026

A second dev copy, built from this job's working folder after the five fixes, on the test Mac (port 9644, own data
folder; Claude and Codex both signed in). Same method as the first run. Section 4 was not run again.

### Run A: queued messages and auto-approve (LT-1240, LT-1331) — passed

- One busy Claude and one busy Codex session, both with auto-approve on, each with a message queued through the
  renderer's send path. "Pause for restart" with notes was ready in 6 seconds; both saved entries recorded auto-approve.
- Quit and relaunch: both queued messages were still `queued`. Resume re-pointed them to the revived sessions; each
  continuation ran once and each revived session stayed on auto-approve and never stopped for permission.
- After the long turns were interrupted, each queued message was delivered exactly once, after its continuation
  (`delivered` at 06:37:48 and 06:37:50, the continuations having run at 06:32:49). A follow-up "create proof.txt" worked
  on both with no permission stop.

### Run B: quit during Resume (LT-1332) — passed

- Three busy sessions (two Codex, one Claude) at workload level 1. After relaunch, Resume was started and an ordinary
  quit was taken from the native menu about 14 seconds in.
- After the next relaunch the batch was `resuming` with "Resume was interrupted". One entry was `resumed`; the other two
  were `ready`, none `failed`. "Resume the rest" said "Resumed 2 pieces of work".
- No second continuation: the session that was mid-resume at the quit got one continuation row (recorded `failed`
  because the quit cut its turn; see follow-ups), and the other two each got one `delivered` (06:45:11, 06:45:12).

### Run C: another computer, and an empty session (LT-1334, LT-1335) — passed

A disposable Windows worker on `windows-pc` with a scripted stand-in `claude` joined the copy over the test Mac's
Tailscale address. Same limit as before: this proves the path, not a real provider's note.

- A remote Claude session and an empty local Codex session were open. Pause without notes recorded only the remote
  entry; the empty session was not recorded (LT-1335).
- After relaunch, Resume said "Resumed 1 pieces of work.". The session reopened on the same worker with the Windows
  working folder and `executionLocation` remote (LT-1334).
- With the worker deliberately held disconnected, the remote entry failed with "This session was running on another
  computer that is not connected right now. Reconnect it, then reopen the session from History."; the local session was
  unaffected.

### What changed

Queued messages are kept while a pause holds automatic input; each saved entry records auto-approve (new column,
migration 090) and Resume applies it; Resume is stopped cleanly by a quit and a delivered continuation is marked so it
is never sent twice; the session's location is saved as soon as it is placed, and a remote entry whose worker is away
fails with a plain reason; sessions with nothing in them are not recorded.

### Cleanup

Sessions ended, workload put back to Balanced, worker stopped (folder removed, pairing revoked), copy on port 9644
stopped, test folders removed.

## Real provider note from a session on another computer

Deferred from section 3.

- **Steps:** on a disposable worker connected to an owned dev copy, sign in a permitted AI tool (James's decision of 11
  December: the throwaway helper may use James's personal Codex account through a sign-in card James approves; never the
  Community Tech OpenAI account). Start a session on that worker, give it a task long enough to still be running, press
  "Pause for restart", quit, relaunch and press Resume.
- **Expected:** the note is written by the remote provider over the worker connection, and Resume reopens the session on
  the same worker and continues from that note.
- **Why deferred:** it needs a provider sign-in that only James can approve. LT-1334 is now fixed, so the resume half can
  pass once the sign-in is approved.

> Settled by James on 18 December 2026 (was asked 2026-12-13): approve a Codex sign-in card for a throwaway test worker.
>
> Settled by James on 18 December 2026 (was asked 2026-12-16): the test copy has no browser signed in to your personal OpenAI account, so the Codex sign-in card cannot be completed for the throwaway Windows worker. Either sign a browser the test copy can use in to that account (then approve the card), or say that the test may instead use a throwaway worker on the test Mac that uses the Codex sign-in already on that Mac. Checked first-hand on 16 December: see [the boundary check](#sign-in-boundary-check--16-december-2026).

## Resume check — 13 December 2026

James resumed this parked item twice on 13 December; the second time the register in the root checkout was read again and
still listed LT-1240, LT-1331, LT-1332, LT-1334 and LT-1335 as OPEN / NOT REPAIRED, no copy was running on either test
computer, and `npm run register:archive -- --apply` again changed nothing. The park reason on the second resume was that no
reviewer outside the worker's own model family could start, which does not touch these checks. First resume: nothing was run, because no check is eligible: sections 1, 2 and 3 each carry a "Failed" line and the register (in this job's branch) still lists LT-1240, LT-1331, LT-1332, LT-1334 and LT-1335 as OPEN and NOT REPAIRED; section 4 is already marked passed; the deferred provider-note check carries a "Needs you" line that also waits on LT-1334. No dev app was started (`dev-app.js status --port 9644` shows no copy on the test Mac or the PC). `npm run register:archive -- --apply` reported "Nothing to move". The reason the item was parked (Antigravity cannot be used for Linear tickets) does not touch these checks.

## Merge resolution — 13 December 2026 (second resume)

The coordinator merged `main` into this branch; the only conflict was `docs/plans/livetest-remediation-register.md`, where both sides appended entries at the end. Resolution: kept main's versions of LT-1239 (now a pointer into the archive) and LT-1240 (fixed), dropped this branch's older copies and old index rows for the same two defects, and kept this branch's LT-1325 entry and index row. The branch now differs from main in that register only by the LT-1325 additions. `docs/generated/architecture-inventory.json` was regenerated with `npm run generate:architecture` (no hand merge; `generate:ipc` produced no change). Gates after the merge: `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer) all passed on the test Mac; `global-pause-messaging.spec.ts` 14 of 14 passed on the Windows PC; `npm run register:archive -- --apply` moved nothing. No dev app was started in this resume and no check was re-run: the open items are unchanged (sections 1 to 3 keep their "Failed" lines, the deferred provider-note check keeps its "Needs you" line).

## Merge resolution — 14 December 2026 (third resume)

The coordinator merged `main` again; conflicts were `docs/plans/livetest-remediation-register.md` and `docs/generated/architecture-inventory.json`. Register: kept main's new LT-1328 entry, and removed this branch's LT-1325 index row and section. LT-1325 described the same restart-resume auto-approve loss as LT-1331 (fixed, live re-checked 13 December; Resume passes the recorded `yoloMode` on revive), so it was a duplicate at a lower priority (verifier finding 3). The section 1 run A/B evidence that cited LT-1325 now belongs to LT-1331. The architecture inventory was regenerated with `npm run generate:architecture` (and `generate:ipc`, no change). Gates after the merge: typecheck, typecheck:spec, lint, check:ui-hints, build:main and build:renderer passed on the Windows PC; `global-pause` renderer and main specs 155 of 155 passed. `check:ts-max-loc` fails on `browser-existing-tab-operations.ts` (707 lines) and `browser-extension-command-store.ts` (704 lines), files this branch does not change (identical to main), so that is a base-branch failure, not caused by this work. Verifier findings 1, 2, 4 and 5 are unchanged by this merge: the signed-build recheck, the checkpoint-ordering evidence, the verified-TLS disposable Windows worker (repair plan `capability-757e8502-f2d4-4957-83b1-340cb21f4221_plan.md`) and James's Codex sign-in approval remain open.

## Merge resolution — 16 December 2026 (fourth resume)

The coordinator merged `main` again; the only conflict was `docs/generated/architecture-inventory.json`. Resolution: took main's copy, then regenerated it with `npm run generate:architecture` (no hand merge); `generate:ipc` and `generate:aliases` produced no change. Gates after the merge, all passed on the Windows PC: `npm run checks` (typecheck, typecheck:spec, lint, check:ts-max-loc, check:ui-hints, build:main, build:renderer), `npm run verify:architecture`, and the `global-pause` renderer and main specs (155 of 155). `check:ts-max-loc` now passes (the 14 December failure on two base-branch browser-gateway files is gone on main). `npm run register:archive -- --apply` moved nothing. No dev app was started and no check was re-run: the deferred provider-note check keeps its "Needs you" line (verified-TLS Windows worker and James's Codex sign-in approval; repair plan `capability-757e8502-f2d4-4957-83b1-340cb21f4221_plan.md`).

## Merge resolution — 16 December 2026 (fifth resume)

The coordinator merged `main` (`55c580da2`) again; the only conflict was `docs/generated/architecture-inventory.json`. Resolution: took main's copy, then regenerated it with `npm run generate:architecture`; `generate:ipc` and `generate:aliases` added no change. Compared with main the branch differs in four files: that inventory, the register (the LT-1376 row and section), `instance-messaging.store.ts` and `global-pause-messaging.spec.ts`. Gates on the merged tree, all on the Windows PC: `npm run checks` (all seven) passed; `npm run test:quiet` passed (4,305 files, 57,975 tests). `npm run verify:architecture` passed. An earlier full run in this resume was cut off by the 10-minute command limit and is not counted. `npm run register:archive -- --apply` moved nothing. No dev app was started and no live check was re-run: the deferred provider-note check keeps its "Needs you" line.

## Merge resolution — 16 December 2026 (sixth resume)

The coordinator merged `main` again; conflicts were `docs/plans/livetest-remediation-register.md` and `docs/generated/architecture-inventory.json`. Register: both sides had appended an entry at the end, so both are kept (main's LT-1372 pointer into the archive, then this branch's LT-1376); the index rows merged cleanly. Inventory: took main's copy, then regenerated it with `npm run generate:ipc`, `generate:aliases` and `generate:architecture` after the register was resolved (a first regeneration made while the register still held conflict markers was stale and `verify:architecture` caught it; it was regenerated again). Gates on the merged tree, all on the Windows PC: `npm run checks` (all seven) passed; `npm run verify:architecture` passed; `global-pause` renderer and main specs 155 of 155; `npm run test:quiet` passed (4,305 files, 57,975 tests; a first full run was cut off by the 10-minute command limit and is not counted). `npm run register:archive -- --apply` moved nothing. No dev app was started and no live check was re-run: sections 1 to 4 already pass (their earlier "Failed" defects are fixed in the register), and the deferred provider-note check keeps its "Needs you" line.

## Evidence run — 16 December 2026 (signed package)

A signed directory package built from this job's working folder (`dev-app.js start --packaged`, tree `c0cf39e0`,
TeamIdentifier `GJL9WJ4S4W`, `codesign --verify --deep --strict` passes), on the test Mac, port 9823, its own data folder,
driven over its debugging port with focus emulation on. It was not installed or notarised. Claude and Codex were both
signed in. The only source difference from the tree after the latest merge of `main` is
`src/main/mcp/tool-annotations.ts` (and its spec), which pause does not use. `pauseFeatureEnabled` was switched off for the
run (it now defaults to on). Times are UTC. Evidence:
[signed package extracts](2026-10-24-pause-everything-and-workload_livetest_evidence/signed-package-2026-12-16.txt).

### Section 1 (passes)

Set up: one busy Claude and one busy Codex session, both with auto-approve on and each with a message queued by typing in
its message box; a Plan Queue fixture run with its job working; a running loop; and a loop paused by hand.

- Steps 1 and 2. The "Pause for restart" button showed "Stopping background work", then notes 0/2 to 2/2 and "Safe to
  restart" 8 seconds after the press, with an agent note for both busy sessions. No session was unavailable, so basic
  notes were not exercised here (section 3 covers them). The queue run was paused with its item queued, not parked, and
  no failed round was recorded for the queue job or either loop.
- Step 3. A chat opened during the pause answered. A permission request in it was answered with "Allow this once" and the
  turn finished.
- Step 4. "Quit Harness", then the same package opened again on the same data (process 88134, then 68775). Phase `ready`,
  no session, no queue job or loop running, "Paused for restart, 4 sessions waiting · Resume", no recovery banner.
- Step 5. Resume was pressed once and ended with "Resumed 6 pieces of work." Each busy session got one continuation and
  the two idle sessions got no new turn. Each queued message was delivered exactly once, after its session's
  continuation turn (Claude 02:32:17, Codex 02:32:45). All four revived sessions kept auto-approve. The queue run and the
  running loop were restarted at 02:32:35, once the continuation turns had ended; the queue job completed and landed. The
  hand-paused loop stayed paused. No saved note text remained.

### Queue checkpoint ordering

| Time | `app.log` |
| --- | --- |
| 02:22:51.232 | `PlanQueueRunControl` "Plan queue run paused" (run `4f888277`) |
| 02:22:51.234 | `LoopCoordinator` pauses the running loop |
| 02:22:51.852 and .855 | `InterruptRespawn` interrupt requested, origin `pause`, for the Claude and Codex sessions |

"Plan queue run paused" is logged only after `holdRun` returns, and `holdItem` stops the job's own writer and then
records its checkpoint (`plan-queue-run-hold.ts`). The restart pause waits for every queue run before touching anything
else (`pauseEngines` in `global-pause-runtime.ts`). The job afterwards held checkpoint `0d0e1b26`, equal to its base
commit because the worker had not changed a file yet, so this shows the order, not the saving of an edit.

The independent reviewer reported the same order from its own 16 December dev-copy run (run paused 01:36:38.627, first
ordinary-session interrupt 01:36:38.630). That is its observation; this worker did not re-run it.

### Seen outside the check (LT-1376)

The hand-paused loop had been paused three seconds into its first round, which was still running when "Safe to restart"
appeared ("0 sessions working, 0 queue jobs, 1 loops"). The round finished by itself before the quit. A loop paused by
hand lets its round finish, and the restart pause only waits for loops still marked running. Filed as
[LT-1376](livetest-remediation-register.md#lt-1376); it does not change the result above.

17 December: repaired and rechecked live on a signed package ([record](2026-10-26-restart-pause-stall_livetest.md#evidence-run--2026-12-17-restart-pause-on-a-signed-test-mac-package)).

### Cleanup

Loops cancelled, fixture and sessions removed, the built package and both job folders deleted from the test Mac, copy on
port 9823 stopped. An earlier set-up on this copy ended before the pause was pressed; it was cleared and is not counted.

## Admission check — 16 December 2026

The "new engine work waits" part of section 1, step 2. This is a separate run from the signed package run above, which
started its queue run and loops before the pause and submitted nothing during it. Here: a dev copy (not the signed
package) of this branch at `695a9162b` (tree `121ebcae`), on the test Mac, port 9822, focus emulation on, workload
Balanced, `pauseFeatureEnabled` off, one idle Codex session and one busy Claude session. Times are UTC. Evidence:
[admission extracts](2026-10-24-pause-everything-and-workload_livetest_evidence/admission-2026-12-16.txt).

- "Pause for restart" button at 04:07:06; `ready` at 04:07:13 with an agent note.
- A new Plan Queue fixture run submitted at 04:07:13 and a new loop submitted at 04:07:29, both while `ready`, were
  accepted.
- From 04:07:29 to 04:09:24 (24 readings) the queue item stayed `queued`, the loop had 0 rounds and none in flight, no
  session was created, and 0 sessions, queue jobs and loops were working.
- Positive control: "Resume" at 04:09:35. By 04:09:37 the queue item was `working` and a loop round was in flight. The
  loop completed after 2 rounds and the queue item landed.
- Both submissions were made after the pause button, not by clicking through the Plan Queue or loop screens. Work already
  queued or submitted while notes are still being written was not separately observed.

The independent reviewer reported the same result for a queue run from its own dev copy on 16 December (submitted
04:02:04 while ready for restart: accepted, item stayed `queued`, 0 sessions and queue jobs, fixture removed). That is
its observation, not re-read by this worker.

Cleanup: fixture removed, sessions ended, copy stopped, this job's scratch and data folders (including leftovers from its
earlier runs) deleted from the test Mac.

## Sign-in boundary check — 16 December 2026

A stronger worker re-checked, first-hand, why the deferred provider-note check still cannot run. No dev app was started
and no live check was run, because every route to a real provider note on another computer stops at the same sign-in.

- **Computers:** the Harness worker list at about 05:11 UTC showed `ct-test-mac` and `windows-pc` connected, both with the
  Browser Gateway extension 0.2.69 and extension contact within the last few seconds.
- **No saved login to fill:** the Community Tech vault (366 items, names and web addresses only, no values read) has no
  OpenAI, ChatGPT or Codex item. A fresh browser therefore cannot be signed in through the secure fill route, and an
  emailed sign-in code is an identity step this worker has no authority to take.
- **No signed-in browser the test copy can reach:** the disposable Windows worker has no browser link by design (Windows
  has one Chrome connection per user, owned by the PC's real worker; `worker-test-browser.ts` refuses a test browser there,
  `test_browser_windows_registry_is_machine_wide`). The test-Mac alternative (`disposable-worker.js start --test-browser`)
  gets its own Chrome for Testing, which starts signed out and runs headless, so nobody can sign it in by hand either.
  Even if James's own Chrome on a browser computer is signed in to OpenAI, it is connected to the real Harness, not to a
  test copy. This worker's session has no Browser Gateway tools, so it could not list those tabs.
- **No shortcut through an existing login:** every disposable worker gets its own empty Codex folder
  (`applyWorkerProviderStateEnv` in `worker-home.ts` sets `CODEX_HOME` inside the worker's home). Pointing it at the test
  Mac's existing Codex sign-in would need a change to the test runner and would bypass the sign-in card route James chose
  on 11 and 14 December, so it was not done without his say-so.

What remains is one of these from James: (a) a browser the test copy can use, signed in to his personal OpenAI account,
then approval of the Codex sign-in card; or (b) permission for this check to use a throwaway worker on the test Mac that
uses the Codex sign-in already on that Mac (no new sign-in, nothing copied to another computer). With either, the steps in
[the deferred check](#real-provider-note-from-a-session-on-another-computer) can run as written.

No code changed in this round. The `global-pause` renderer and main specs passed again (155 of 155, on the Windows PC) and
`npm run register:archive -- --apply` moved nothing.

## Verifier round 1 response — 16 December 2026

The independent verifier's only finding is that the deferred provider-note check still has no real Codex-written note
and continuation from a Windows worker, and it marked that finding as needing James. Nothing in code can close it, so
no code changed and the check was not re-run (it carries a "Needs you" line). One more route was checked first-hand:
the Codex device sign-in that a worker starts also needs a browser tab to enter its code into (the binding in
`codex-device-login-rpc.ts` requires a browser computer, profile and tab, and the code goes only to the browser fill,
never to a person), so it hits the same missing signed-in tab. `dev-app.js status --port 9822` showed no Harness copy
on the test Mac or the Windows PC. The remaining action is unchanged: see the 16 December "Needs you" line under
[the deferred check](#real-provider-note-from-a-session-on-another-computer).

## Verifier round 2 response — 16 December 2026

The verifier's only finding is the same one as round 1, again marked as needing James: no real Codex-written note and
continuation from a Windows worker yet, because no browser tab the test copy can use is signed in to James's personal
OpenAI account, so the Codex sign-in card cannot be completed. The verifier confirmed the Windows route itself works
with a scripted note (pause, quit, relaunch, Resume, exactly one continuation). No code changed and the check was not
re-run (it carries a "Needs you" line). `dev-app.js status --port 9822` showed no Harness copy on the test Mac or the
Windows PC; the `global-pause` renderer and main specs passed again (155 of 155, on the Windows PC); and
`npm run register:archive -- --apply` moved nothing. The remaining action is unchanged: see the 16 December "Needs you"
line under [the deferred check](#real-provider-note-from-a-session-on-another-computer).

## Livetest worker pass — 17 December 2026

Nothing was run. Sections 1 to 4 already carry "Passed" lines with current evidence. The only open check is the deferred
real provider note from a session on another computer, and it carries the "Needs you (2026-12-16)" line, so it was left
alone as the queue rules require (James's 14 December approval covers the sign-in card, but the 16 December boundary
check shows the missing piece is a browser the test copy can use, signed in to his personal OpenAI account, or his
choice of the test-Mac route; neither has been supplied). `dev-app.js status --port 9510` showed no copy on the test Mac
and none on the Windows PC for that port, so no dev app was started and none needed stopping. `npm run register:archive --
--apply` moved nothing (register size unchanged). No code changed. The remaining action is unchanged: see the 16 December
"Needs you" line under [the deferred check](#real-provider-note-from-a-session-on-another-computer).


## Evidence run — 17 December 2026 (pending edit and new work during note collection)

Answers verifier round 1, findings 1 and 2. A dev copy (not the signed package) of this branch (tree `f0e19c9b`) on the test Mac,
port 9510, own data folder, driven over its debugging port with focus emulation on. Three busy Claude
sessions (each running a long `sleep`), an idle Codex session as the queue runs' parent, and queue runs from the copy's own
test fixture (Claude workers, Codex checker). Pause was started with the same call the Work control's button makes
(`globalPauseRestart` with notes), not by clicking the button. Times are UTC. Evidence:
[extracts](2026-10-24-pause-everything-and-workload_livetest_evidence/checkpoint-and-admission-2026-12-17.txt).

- **A real unsaved edit is saved by the pause (finding 2, first half).** A long queue fixture job was working. The first try
  failed to catch an edit: the worker wrote all 30 of its files within a minute and they were already in a round-1 checkpoint, leaving nothing unsaved. So
  the run was repeated with an owned edit: while the next job's worker was working (item `working`, base commit
  `16fd0aef`, no checkpoint yet), `pause-pending-edit.txt` was written into the job's own working folder (04:18:49; `git
  status` showed it untracked). "Pause for restart" followed at about 04:18:49.7. The run was logged "paused" at 04:18:50.739 and
  the first session interrupt came at 04:18:50.742. Afterwards the item was `queued` with checkpoint `fd97b41b`, no longer
  equal to its base, and the job's folder held a new commit `fd97b41` "Plan queue checkpoint: paused" whose only change was
  `pause-pending-edit.txt` (1 line, the text written). After Resume the file was still there and the job was `working`
  again. So the checkpoint saved a pending edit, and did it before other work was touched. (The edit was planted by this
  check, not made by the worker; the worker's own edits were already checkpointed before the pause in the first try.)
- **A loop submitted while notes were being collected waits (finding 2, second half).** 0.2 seconds after the press, with the
  pause at `collecting` / `stopping-work` (notes 0/3, 3 sessions and 2 queue jobs still counted as running), a new loop was
  submitted at 04:19:57.450 and accepted. The pause reached `ready` about 8 seconds later. From 04:20:06 to 04:20:39 the
  loop read `running`, no round in flight, no round started. Resume at 04:20:46; a round was in flight by 04:20:56 (started
  04:20:56.259) and the loop later finished by itself.
- **A queue run submitted while notes were being collected waits.** With the pause again at `collecting` /
  `stopping-work` (notes 0/3), 0.46 seconds after the press (04:21:10.572), a new fixture run was accepted (run `606ffa40`, status
  `running`). Its item stayed `queued` with no working folder, no checkpoint and no worker or checker session through the
  pause becoming `ready` (04:21:16) and 32 more seconds of readings; no new session appeared (all three were idle). Resume at
  04:22:03; by 04:22:12 the item was `working` with a worker session and a working folder. A queue run submitted at `ready`
  in the first round (04:19:04) did the same: `queued` through the pause, `working` after Resume.
- Reading to be aware of: while `ready`, the screen's queue-job count read 1 although the new item held nothing. The counter
  counts queue items that hold a working folder (`plan-queue-coordinator.ts:285`) and a paused run's item held one; the
  count was not tied to a specific item.
- **Seen, not part of the check:** the loop in this copy ran a round to a "clean finish" within about ten seconds, so
  the check does not say what a long round does on a later pause.

Cleanup: all three fixtures removed (their runs cancelled), the four sessions ended, the working folders and data folder
contents deleted from the test Mac, copy on port 9510 stopped (`dev-app.js status` shows no copy).

## Verifier round 1 response — 17 December 2026

1. LT-1376: its index row and full entry were missing from this branch's register (they lived only on the earlier parked
   branch ending `5c2429`). Both are carried into `docs/plans/livetest-remediation-register.md` under the reserved number,
   unchanged in meaning; the section above links to it.
2. Section 1 step 2: the unsaved-edit and during-collection readings are in the 17 December run above.
3. The real Codex-written note on the disposable Windows worker still needs James's personal OpenAI sign-in in a browser the
   test copy can use, then his approval of the worker's Codex sign-in card. Nothing in code can supply it; the check keeps its
   "Needs you" line and was not re-run.


> Plan Queue parked work: `queue/2026-10-24-pause-everything-an-5c2429` — 10 commit(s), reason: round-limit.

## Waiting (added by the queue)

> Settled by James on 18 December 2026 (was asked 2026-12-17): James's personal OpenAI sign-in in a browser the disposable Harness copy can use, followed by his approval of that Windows worker's Codex sign-in card.
