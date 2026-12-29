# Restart pause repair: installed-app check

**Closed on 18 December 2026.** Every check passed or was closed by James below. Status lines further down are history.

## James's decisions, 18 December 2026

- The confirmation on James's own installed app is **not completed, won't complete**. All four steps ran on a signed package on the test Mac on 17 December; "Skip the rest" has not been tried on his installed app.

These no longer stop this document from closing. Don't ask James for them again, and don't start a repair for them.

> Current capability status: see [14 November reassessment](#capability-reassessment--2026-11-14). Earlier evidence below is historical; no acceptance checkbox has been closed by this reassessment.

Status: partly run. 7 December 2026: all four steps were run on a test-Mac dev copy and found two defects, LT-1242 and LT-1243, now patched in source. 17 December 2026: all four steps were run again on a signed package on the test Mac, with Claude and Codex signed in, and step 3 was then run with the note held in flight and with a stop that fails (see the two 17 December sections). That found LT-1398, repaired the same day. The installed-app confirmation below is still open. Automated regression checks do not establish installed-provider behaviour.
Plan: [Restart pause repair](2026-10-26-restart-pause-stall_plan_completed.md).

Prerequisites: install a build containing the repair; arrange a quiet restart with James. The current Harness has live work and must not be restarted by an agent. Record build, app instance and date. Harness is a denied Computer Use target; James operates its controls. Other browser/desktop work must use windows-pc after preflight, with no automatic Mac fallback.

Remediation flow: read [the campaign runbook](livetest-campaign-runbook.md). Record reproduced defects in [the remediation register](livetest-remediation-register.md), with a matching implementation-status section in `2026-07-19-livetest-failure-remediation-followup_plan.md`. Keep evidence here. Rename this file `_livetest_completed.md` only when every check passes.

Why deferred: the fix is not hot-loaded into the installed Electron main process. Restarting the live app or driving Harness controls is outside agent access. Real subprocess, Git, queue state and seeded renderer behaviour are verified automatically in this task; only this installed-app/provider confirmation remains.

## Check

1. In the repaired build, use disposable sessions and a queue run whose repository check is still running. Open Work and select Pause for restart.
2. Expect Stopping background work while queue checks stop, followed by Writing notes with advancing progress. A cancelled queue check must not become a failed round, lose its saved work or integrate changes after cancellation.
3. During a slow provider note, choose Skip the rest. Expect remaining notes to become basic notes once the active turn has stopped. Safe to restart must never appear while stopping has failed.
4. Resume without quitting. Expect the stopped queue item to be checked again before integration, and recorded ordinary sessions to continue. A session James picked up manually must remain untouched.

Expected time: cancellation should release promptly after child-process and provider interruption cleanup; the existing provider interrupt cleanup budget is 31 seconds. An integration already past its final promotion boundary finishes cleanup before Pause is allowed to finish.

Evidence: pending.


## Capability reassessment — 2026-11-14

All four steps remain open. Actual remote IPC successfully paused/resumed an empty disposable app, including restart-pause reaching ready. This proves the control path is available; it does not prove busy queue cancellation, slow-provider interruption, preserved work, skipped notes or rechecking before integration. Next: run the repaired isolated packaged copy with a scratch queue whose repository check is active and a disposable slow-note session, then execute the existing steps, including resume without quitting and manual-pickup exclusion. No production restart or Computer Use exception is needed to prepare that owned test copy.

Evidence: [bounded remote probe and cleanup](2026-11-14-livetest-capability-repair_evidence/remote-probe.md). Implementation and next checks: [existing-blocker repair plan](2026-11-14-livetest-existing-blockers_plan.md). The probe was an unpackaged development app; packaged, exact-account and UI acceptance requirements above are unchanged.


## Evidence update — 1 December 2026 (existing-blockers Step 5 reconciliation)

None of the four steps ran as written; no box is closed. Context only: restart-pause and Resume were exercised on a Claude session in a packaged copy (14 November) and on a queue run whose worker was busy in a dev copy (30 November), see the [pause-everything evidence update](2026-10-24-pause-everything-and-workload_livetest_completed.md#evidence-update--1-december-2026-existing-blockers-step-5-reconciliation). Neither had a repository check still running, a slow note turn, Skip the rest, or a manually picked-up session, so cancelled-check preservation, rechecking before integration and the never-show-safe-after-failed-stop rule remain unobserved.


## Evidence run — 2026-12-07 restart pause on a test-Mac dev copy

Dev copy on the test Mac (`dev-app.js start --port 9699 --data /tmp/aio-lt-queue-fe053612 --mac`), driven over CDP with focus emulation on, through the real Work control buttons ("Pause for restart", "Skip the rest", "Resume"). Not the installed app, not packaged. The copy cannot use Claude (the test Mac reports "Claude isn't signed in"; a session answered "Signed out of Claude"), so every session, worker and note used Codex (worker) with Cursor as checker. Codex notes take a few seconds, so a note was not made artificially slow (see "Not covered"). Three builds were tested: the one in the repository at the start (tree 2cb0e0bc…), a partial fix (c6fff036…) and the final fix (1df22238…, source diff in this item's worktree).

**Setup.** A scratch git repository with one small plan; a queue run (worker Codex, checker Cursor) whose post-merge check was `sleep 271`. That check runs only when the base branch moved after the checker's pass, so a commit was made on `main` while the checker ran; the item then entered landing and the check ran (`pgrep` showed the `sleep 271` process).

### Check 1 and 2 (final build)

- 16:00:24.1 "Pause for restart" pressed with four busy sessions and the queue check running (the `sleep 271` process was alive at 16:00:23.98 and gone by 16:00:26.6). The Work label read **Stopping background work** from 16:00:24.110, **Writing notes: 0 of 4** from 16:00:24.401, then 1 of 4 (16:00:31.0), 2 (16:00:31.9), 3 (16:00:34.2), 4 (16:00:38.787) and **Safe to restart · Resume** at 16:00:38.788. Four agent notes, 14.7 s end to end.
- The cancelled check was not a failed round: the item read `awaiting-slot`, round 1, `erroredRounds` 0, "Paused before landing."; the run `paused`. The item's own branch held "Plan queue checkpoint: round 1 work" and "Plan queue: merge main"; `main` still ended at the "main moves" commit (nothing integrated after cancellation); no index lock; no process left.
- Same behaviour on the first build (15:13:31 to 15:14:03): queue check gone within a second, item `awaiting-slot` round 1 with 0 errored rounds, work on its branch, `main` unchanged. The Stopping label was too brief to catch there (under 0.5 s with a 0.5 s recorder), which is why the final run used a 100 ms recorder.

### Check 4 (final build, and first build)

- Final build: one session was picked up with Pick up (its entry went `void: picked-up-by-james`), then the real Resume button was pressed without quitting. "Resumed 5 pieces of work." (the parent, three sessions and the queue run). The picked-up session kept exactly the 14 messages it had before and stayed idle; the three others received their continuation. The queue item went `verifying` (round 1, checked again) and landed in round 2 with a new commit on `main`; run `completed`. The post-merge command did not run again because `main` had not moved since the check, so the re-check was the checker round.
- First build: the same sequence, with the same result for the queue item (landed round 2) and the pick-up (untouched), but "Resumed 4 pieces of work; 1 could not resume" and a second run "Resumed 3 pieces of work; 3 could not resume": see LT-1243.

### Check 3 (Skip the rest)

- **First build, defect LT-1242.** Five busy sessions; "Pause for restart" at 15:21:34, "Skip the rest" at 15:21:36.7 with one note in flight. The remaining four notes became basic notes, but the session with the note in flight was force-cancelled ("Interrupt escalated — session cancelled"): the log shows two `Interrupt requested` lines for it 4 ms apart (status `busy`, then `interrupting`, then `Escalating interrupt on second request`). The page stayed on "Writing notes: 4 of 5" with "Pause did not finish: The note turn has not stopped. Check the session before restarting.. Try again before restarting." and **Safe to restart never appeared** (the required guard held). Pressing Pause for restart again reached ready in 12 ms.
- **Partial-fix build.** After the double interrupt was removed, Skip finished the in-flight notes in 0.3 s with the sessions idle, but one session stayed pending: it had stopped ("Stopped. Ready for your next message.") yet the 31 s wait never saw it as stopped (LT-1243's cause), and the new fallback then reported "A session could not be stopped". Pause correctly refused to say Safe to restart.
- **Final build.** Ten recorded entries (five new busy sessions, five left from the earlier batch): three notes in flight at 15:49:37 to 15:49:39; "Skip the rest" at 15:49:39.155; phase `ready` at 15:49:40.358 (1.2 s), every remaining entry a basic note, all five live sessions idle (none cancelled). Then Resume: "Resumed 10 pieces of work." with no failures (about 7 minutes, because each session is resumed in turn and one old revived session was slow).

### Defects

LT-1242 (Skip double interrupt) and LT-1243 (stop wait never sees a text-less stopped turn; fallback leaves an unresumable session): both in [the remediation register](livetest-remediation-register.md#lt-1242), fixed in `global-pause-runtime.ts` and `global-pause-service.ts` with new unit specs that fail on the old code; project checks (typecheck, spec typecheck, lint, size guard, UI hints, both builds) exit 0; independent review pending.

### Not covered

- The installed app, a packaged build, Claude sessions or a Claude checker; a quit and relaunch.
- A genuinely slow provider note (Codex answered in seconds); Skip was pressed 2.7 s into notes that were in flight, which is the same code path, but it was not held open for a long time.
- Failure of the queue's own cleanup (for example a held Git index lock) during Pause: covered only by the existing unit tests.
- The "Pause allowed to finish" case where an integration is already past its final promotion boundary.

### Cleanup

Dev copy stopped (`dev-app.js status` lists no copy on port 9699; nothing listens there); all disposable sessions terminated (0 left), no fixtures or automations created; the scratch repository and its queue branch removed; the copy's routing setting change lived only in its throwaway profile. The profile folder `/tmp/aio-lt-queue-fe053612` on the test Mac was left for the machine's own `/tmp` clean-up because the runner cannot reach it once the copy has stopped.

## Evidence run — 2026-12-17 restart pause on a signed test-Mac package

Signed directory package built by `dev-app.js start --packaged` from the existing-blockers queue worktree (LT-1376 repair included), own throwaway profile, driven over CDP through the real Work control buttons. Not the installed app. Claude and Codex both signed in. Trimmed log: [signed-package-2026-12-17.txt](2026-10-26-restart-pause-stall_livetest_evidence/signed-package-2026-12-17.txt).

- **Checks 1 and 2.** Queue run (worker Claude, checker Codex) with post-merge check `sleep 271` running, plus three busy sessions (two Claude, one Codex). Pause for restart at 07:32:25.3 showed **Stopping background work**, then **Writing notes** 0 to 3 of 3, then **Safe to restart** at 07:32:32.2. The queue item read `awaiting-slot`, round 1, no errored rounds, "Paused before landing."; `main` unchanged; the work was on the item's branch; no index lock and no `sleep` process left.
- **Check 3.** Eight busy sessions (four Claude, four Codex), thirteen recorded entries. Skip the rest at 07:39:06.0, with notes at 0 of 8 and one note turn requested; **Safe to restart** at 07:39:07.9. Every entry that was busy became a basic note and all sessions were idle. The notes were not made artificially slow here; the held-note and failed-stop cases are in the next section. No "Interrupt escalated" line in the app log.
- **Check 4.** One session was picked up (`void: picked-up-by-james`), then Resume without quitting. The queue item was checked again (`verifying`) and landed in round 2; the picked-up session kept its 7 messages and stayed idle; "Resumed 5 pieces of work." The later Resume after check 3 reported "Resumed 13 pieces of work." with no failures.
- **Hand-paused loop (LT-1376).** A loop with a round running `sleep 247` was paused by hand; 8 s later the round was still running. Pause for restart showed **Stopping background work**, then **Safe to restart** at 07:46:02.1 with the round stopped (no in-flight round, no `sleep` process). After Resume, and 30 s later, the loop was still paused and no new round had started.

Cleanup: sessions terminated, scratch repository removed, copy stopped (`dev-app.js status` lists none on the test Mac).

## Evidence run — 2026-12-17 held note and failed stop on a signed test-Mac package

Two more signed directory packages from the same queue worktree, own throwaway profiles, Claude and Codex signed in, driven over CDP through the real Work control buttons. A note was made slow by suspending that disposable session's Claude process the moment its note turn ran, and released by continuing it; Harness itself was not altered. Log, driver and screenshots: [held-note log](2026-10-26-restart-pause-stall_livetest_evidence/held-note-2026-12-17.txt).

- **Skip during a slow note.** Five busy sessions (three Claude held, two Codex). The screen read **Writing notes: 0 of 5** for 45 s ([in flight](2026-10-26-restart-pause-stall_livetest_evidence/held-note-2026-12-17-a1-slow-note-in-flight.png)). After Skip the rest, with the three turns still held, it stayed on 0 of 5 for 6 s; the three sessions read `interrupting`, the other two entries stayed `pending` and there was no Safe to restart ([after Skip](2026-10-26-restart-pause-stall_livetest_evidence/held-note-2026-12-17-a2-skip-while-note-still-running.png)). On release the three held entries became basic notes, then the other two, then **Safe to restart** ([done](2026-10-26-restart-pause-stall_livetest_evidence/held-note-2026-12-17-a3-safe-after-turn-stopped.png)). All five sessions idle, none cancelled. Resume: "Resumed 5 pieces of work."
- **First build, defect LT-1398.** One note held and never released, Skip the rest pressed. 15 s later the window's stuck-session timer closed that session, its pause record turned `void` (`closed-by-james`) and the screen read **Safe to restart** ([screen](2026-10-26-restart-pause-stall_livetest_evidence/held-note-2026-12-17-first-build-b-safe-after-session-closed.png)). Recorded in [the register](livetest-remediation-register.md#lt-1398).
- **Stop fails (build with the LT-1398 repair).** Same steps ([in flight](2026-10-26-restart-pause-stall_livetest_evidence/held-note-2026-12-17-b1-slow-note-in-flight.png)). The session was kept; the main process force-cancelled it 30 s after Skip and the screen read **Pause did not finish: The note turn has not stopped. Check the session before restarting.** ([failed](2026-10-26-restart-pause-stall_livetest_evidence/held-note-2026-12-17-b2-stop-failed.png)). No Safe to restart over the next 30 s ([30 s later](2026-10-26-restart-pause-stall_livetest_evidence/held-note-2026-12-17-b3-30s-after-failure.png)). Pause for restart again reached **Safe to restart** with both entries recorded ([retry](2026-10-26-restart-pause-stall_livetest_evidence/held-note-2026-12-17-b4-retry-safe.png)), and Resume reported "Resumed 2 pieces of work."; the force-cancelled session was busy again.

Seen on the failed screen, not changed: the Work label and panel still read "Writing notes: 1 of 2" with Skip the rest beside the failure message.

Cleanup: sessions terminated, copies stopped (`dev-app.js status` lists none on the test Mac), both copies' data, evidence and scratch-repository folders removed from the test Mac.

## Evidence run — 2026-12-17 LT-1398 recheck after moving the decision into the main process

Review found that the first LT-1398 repair asked the window, so a window that could not read the pause state still closed a held session. The main process now refuses a stuck-session close while the pause owns the stop. Dev copy of the queue worktree on the test Mac, throwaway profile, one real Claude session, its note turn held by suspending that session's own Claude process. Log, driver and screenshots: [recheck log](2026-10-26-restart-pause-stall_livetest_evidence/lt1398-main-refusal-2026-12-17.txt).

- **Close sent straight from the window during collecting** (`automaticRecovery`, as the stuck-session timer sends it, whatever the window believes): refused with `PAUSE_OWNS_STOP`; the pause record stayed `note-requested` and the session stayed listed ([held](2026-10-26-restart-pause-stall_livetest_evidence/lt1398-main-refusal-2026-12-17-c1-held-after-refused-close.png)).
- **Skip the rest with the note still held:** the window's timer fired 15 s later ("Interrupt recovery timeout" in the window's console) and the close was refused; at 25 s the session read `interrupting`, the record was unchanged and there was no Safe to restart ([25 s](2026-10-26-restart-pause-stall_livetest_evidence/lt1398-main-refusal-2026-12-17-c2-25s-after-skip.png)). The main process force-cancelled at 30 s and the screen read **Pause did not finish: The note turn has not stopped.** with the session still recorded ([failed](2026-10-26-restart-pause-stall_livetest_evidence/lt1398-main-refusal-2026-12-17-c3-after-deadline.png)). Pause for restart again reached Safe to restart; Resume reported "Resumed 1 pieces of work." and the session was busy again.

Cleanup: session terminated, copy stopped, its data, evidence, driver and scratch-repository folders removed from the test Mac.

## Deferred installed-app confirmation

Steps: install a build containing the repair and the LT-1242 / LT-1243 / LT-1398 fixes; with James at a quiet moment, run a disposable queue run whose post-merge check is still running, press Pause for restart on the Work control, press Skip the rest during a note, then Resume without quitting (steps 1 to 4 above).

Expected result: Stopping background work, then Writing notes advancing, then Safe to restart; the cancelled check is not a failed round and nothing integrates after it; Skip turns remaining notes into basic notes once the active turn has stopped and every session stays resumable; Resume re-checks the queue item before integration and continues the recorded sessions, leaving a hand-picked session alone.

Why deferred: the installed Harness has live work and is not driven by an agent (Harness is a denied Computer Use target and restarting it is James's decision). The signed-package run of 17 December does not replace it.

