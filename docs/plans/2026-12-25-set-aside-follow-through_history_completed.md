# History: Follow Set aside jobs through to an outcome

Evidence for [the plan](2026-12-25-set-aside-follow-through_plan_completed.md). Spec names are under `src/main/plan-queue/` unless a renderer path is given.

## As built, 25 December 2026

- **What a press covered** is kept in `plan_queue_set_aside_requests` and `plan_queue_set_aside_members` (loop schema version 72; 71 was left for another queue job that has not merged). `plan-queue-set-aside-store.ts` owns both tables.
- **Status** comes from one pure function, `projectSetAsideProgress` in `plan-queue-set-aside-progress.ts`. The screen, the agent and the closing rule all read it.
- **Follow-up** is `PlanQueueSetAsideFollowUp` (`plan-queue-set-aside-follow-up.ts`), called from the queue's own pump. It has no timer of its own and starts no agent for an unchanged wait.
- **A repair stuck behind another gap** is linked to one corrective job by `plan-queue-set-aside-prerequisites.ts`; the existing repair service still starts repairs, checks them and retries the originals.
- **Limits**: `plan-queue-set-aside-scope.ts` checks before every effect that the caller is the agent of an open press and that the job is one the press covered, one of its repairs, or another attempt at the same document.
- **Agent's reasons** go through the new tool `plan_queue_set_aside_report` (`plan-queue-set-aside-report.ts`).
- **Screen**: `plan-queue-follow-up.component.*` above the parked list, `plan-queue-followed-job.component.ts` for jobs that have left it, `core/state/plan-queue-set-aside.store.ts`.

### Differs from the plan's wording

- The daily recovery agent the plan refers to has not merged, so there is no background agent for a press to take over from.
- The output schemas live in a new file, `packages/contracts/src/schemas/plan-queue-set-aside.schemas.ts`, because `plan-queue.schemas.ts` is at its size limit.
- Help copy went to `shared/help/content/automation.help.ts`, where the Plan Queue's help already is, not `agents.help.ts`.
- The agent's clear step was narrowed (see the live check).

## Required demonstration

| Row | Evidence |
| --- | --- |
| 1. Press with a project hidden, one agent busy, one start failing | Journey "accounts for all 40 documents…"; follow-up "starts one agent per project, reuses a busy one and reports a failed start…"; follow-up component "sends one press for everything…". Live: two failed starts named, the third project worked on. |
| 2. Eight fixes for five documents, one starts | Progress "counts the shape James saw exactly…" |
| 3. A shared tool, and an original needing two fixes | Prerequisites "builds a prerequisite two repairs share once…" and "gives a job with two repairs a pass from neither until both are proved"; journey "builds one thing two repairs both need once, starts each repair again by itself, and finishes both jobs", through the real start tool, run creation, landing and resume |
| 4. The agent stops after one page, twice | Journey "hands jobs an agent skipped on a long list back by name…"; follow-up "hands jobs it left undone back twice, then to one other session, then stops and says so" |
| 5. Late return, and a restart between launch and acknowledgement | Follow-up "gives a job that comes back hours later one new decision…", "finds the session Harness had started when it stopped before recording it", "counts a resume a crash cut short only if the job really moved"; journey. Live: a restart with the same data kept the same requests; the lost agent was replaced once. |
| 6. Unchanged failure, then new evidence | Scope "accepts two restarts of the same failure across turns, sessions and presses, then only a proved fix"; follow-up "spends no turn, write or full read on an unchanged wait", "asks once more when what a job was waiting for has changed…" |
| 7. One question, one pause, one completed | Progress "asks one shared question once…", "separates jobs paused, held for a question…"; journey. Live: one price question for two jobs, answered once, both then merged. |
| 8. Stop during a delayed start, restored session, replayed action | Journey "stops for good…"; follow-up "gives a delayed start no rights when Stop came first"; scope "refuses a copy of the conversation…" |
| 9. Last check done, last parked row gone | Follow-up "finishes once every job has an outcome…"; progress "never calls a merged job checked unless its reviewer passed everything"; follow-up component "keeps the report…". Live: 4 documents, 3 finished and 1 stopped, report still readable with nothing set aside. |

## Live check, 25 December 2026

A Harness copy on the test Mac (`dev-app.js`, port 9467) with made-up projects only. Real Claude agents; Codex reviewed.

1. **First copy, three projects, 41 jobs, 40 documents.** One keyboard press covered all 40 documents. Two projects whose folders had been moved away failed to start and were named, each with its own Check again. Restarting the copy with the same data kept the same three requests, and the lost agent was replaced once, by itself. No sideways overflow at 700 px wide or 200% zoom, long names wrapped, tab order and focus outlines were correct.
2. **Faults it found, all fixed, with a regression test for each except the colour:**
   - The gap between sending an agent a message and its turn starting was read as "did nothing", so a second agent started.
   - Jobs waiting for James were shown as his before the agent had looked at them.
   - An agent waiting for a permission looked as if it was working.
   - "Clear" discarded jobs with no saved work even when their document was still waiting to be built. It now keeps a job whose document is open and has no other attempt.
   - The orange trouble text had a contrast of 2.1 on the light theme. It is now 6.3 light and 11.4 dark; nothing on the panel is below 6.3.
3. **Second copy, one project, four jobs, after the fixes.** The agent discarded the plan marked as dropped, kept the unbuilt one, and asked one price question for two jobs. Harness refused to restart them because the test data had Claude checking its own work; the agent reported that as a question too. After one answer all three were built by Claude, checked by Codex and merged, one after another. "Finished" appeared only then. The finished rows, Stop following and both themes were checked on this copy.

Both copies were stopped and their data and projects removed.

## Independent review, round 1, 25 December 2026

Two fresh reviewers, one for the queue and one for the screen, both returned FAIL. All 16 findings were fixed, each with a regression test.

Queue:
1. A repair that could not be started again was retried on every pass. It is now tried every five minutes and the trouble is shown until it works.
2. The agent could bring back a job whose run James cancelled after the press. It is refused until he presses again.
3. A repair could still start if Stop came while it was being prepared. `launchCapabilityRun` asks for the permission again before it creates the run.
4. Stop before a turn had begun did not end that turn. `reconcile` ends it as soon as it begins, and gives up after five refusals.
5. A question about a job whose wait had just ended was recorded but never shown. The reason is now kept under the job as it stands with that reason.
6. A repair that had shared another's corrective run ignored its own later one.
7. One existing spec's fixture had open documents, which the narrower Clear rule rightly keeps. The documents are removed in the fixture; the assertion is unchanged.
8. Stop, then Sort out while the turn was still ending, was taken for a person's interrupt.
9. A message James typed before Stop kept the agent's ordinary rights after it.

Screen:
1. Rows still promised follow-up work after Stop.
2. A question could not be answered once its session had closed. The page reopens it from History, or goes to a copy already open. A question answered through the job says so.
3. Keyboard focus was lost when Stop following or Check again removed its own button.
4. The text beside the button left out that it can fix faults in a project or in Harness itself.
5. No end-to-end test of a repair blocked by another prerequisite (row 3 above).
6. The main process sent progress without checking it against the schema, and the IPC handlers had no spec.
7. A project that failed to load once was not announced again when it recovered.

Found while writing the test for row 3: the queue closes a merged repair as `cancelled` when the job it was for landed on a newer checkpoint than its reviewer saw (`passedAndLanded` in `plan-queue-capability-service.ts`, there since 6 December and left alone). The page repeated that word; it now says the repair is done when its job landed.

## Independent review, round 2, 25 December 2026

Two fresh reviewers again, both FAIL. The screen half had 10 findings, the queue half 5 and some small points, and a live check on a third copy found one more. All are fixed, each with a regression test.

Queue:
1. A merge, retry or discard the agent had asked for still went through when Stop or a cancel came while it was waiting. The right to act is now asked again after each wait, for discards too.
2. A repair James cancelled after the press could be started again by the follow-up, by a new gap report or by the agent starting a fresh run. It stays cancelled until he presses again or tells the agent himself, and the job says so.
3. Corrective runs for one repair were counted only while open, so there was no limit. Three in total now.
4. Stopping one project left another project's request, which shared its jobs, showing old figures.
5. A job whose worker found nothing left to do was shown as merged work. It now says so, and counts as done for a repair.
6. Small: failure causes with different line numbers count as the same failure; a delayed first start no longer interrupts a session a new press took on.

Live check: after an approval the session passes through idle for a few milliseconds, which was read as the end of its turn, so a second message or agent could follow. A respawning session now counts as having a turn due.

Screen:
1. Jobs held in a running run were shown as paused. Only a job held because its plan changed needs James; the rest are queued.
2. That held job had no usable advice. It now says to cancel the run, then Resume.
3. A session reopened from History, or reopened and closed again, was not recognised. It is matched by its conversation, and every button leads to the open copy.
4. A job said what it was waiting for after its repairs were done.
5. What the last press did stayed on the page after it had stopped being true. It also has its own announced line now, apart from progress.
6. A question on a set-aside job was not shown until the agent had had a turn.
7. A request waiting only for James to press Check again did not say so.
8. Keyboard focus was lost when a chosen status button disappeared.
9. The advice after a failed reopen appeared when there was no question to answer.
10. "1 need you" is now "1 needs you" for linked jobs too.

Left alone, there before this change: the queue has no direct Resume for a job held because its plan changed while it was away.

Live check of these fixes, fourth copy on the test Mac, one made-up project: five permissions were given one at a time. The session log shows `respawning`, `idle`, `ready`, `busy` within 2 ms after the first; one agent ran throughout and no reminder was sent. Its one question reached the page. Its session was closed and reopened from the page three times, twice after Stop following, and each time the row went on to the copy that was open. After Stop, focus moved to the project's next button. The copy, its data and its projects were removed.

## Independent review, round 3, 25 December 2026

Two fresh reviewers, both FAIL: 7 findings on the screen half, 6 on the queue half. All are fixed, each with a regression test unless noted.

Screen:
1. An ordinary question a job was set aside with had nobody to answer it. It goes to the agent; only a question marked for James alone is his.
2. A job merged without the final checks, holding an older PASS, read as merged and checked. It now says it was merged without them.
3. What the last press did stayed as old news on a later visit. It is worded as something that happened, and opening the tab clears it.
4. A cancelled repair, closed, was labelled Done.
5. A finished report still said every job had an outcome after some had moved. It says so now.
6. "Could not be reopened" stayed after the session had opened.
7. A job whose newer attempt had merged told James to resume it, which the queue refuses.

Queue:
1. and 2. Runs Harness ended itself (a nightly end time, spare time, a repair no longer needed) read as James's stop, and a repair for a nightly run took on an end time that had already passed. The run now records `cancelledByHarness`; only a person's cancel counts as a stop. A followed job the end time cuts off stays set aside, one not yet started included (that last part was found while writing its test).
3. A repair ready to start again in a paused run made the scheduler ask for pass after pass, and an unchanged set-aside repair was saved on every pass.
4. Reading a project's progress took several database reads per waiting repair. It is now a fixed number.
5. Clear could discard a job while Stop was being pressed; and stopping a press that had joined a running turn left the turn going.
6. "A repair could not be started again" stayed after James had started it himself.

Not changed: a background program the agent leaves running shows as "working" until Stop. The app cannot tell it from work the agent still waits for.

## Independent review, round 4, 25 December 2026

Two fresh reviewers, both FAIL: 5 findings on the screen half, 6 on the queue half. All are fixed, each with a regression test.

Screen:
1. After James gave a sign-in and resumed the job, the page went on asking and no agent took the job if it failed. A resume since the report now counts as given; a new report asks again.
2. A repair that needs James named the job, not the repair, as the thing to resume, and showed the wrong need.
3. A job that needs James whose newer attempt had merged told him to resume it. The agent deals with it.
4. A queued step behind an earlier step said it waited for a worker. It names the step.
5. Another step of the same plan was labelled "Another try".

Queue:
1. Any interruption of the agent counted as a person stopping it, Harness's own (network pause, restart, tool loop, usage) included, and following then held for good. Only a Stop from the app, phone, a channel or the thin client counts, and setting the agent going again lifts it.
2. After Harness cancelled a run and one of its jobs was resumed, James closing that job's session did not count as his stop. Whether a stop was Harness's is now read from each job's own move, not from its run.
3. Two starts at once for two repairs that need the same thing both went ahead. The second is refused and its repair waits for the first run.
4. "Repairs could not be allowed yet" was cleared by the next pass although nothing had changed.
5. A failed repair restart replaced the note that holds a stopped or failed agent, and so lifted the hold.
6. A job James stopped by closing its session said its run was cancelled.

## Independent review, round 5, 25 December 2026

Two fresh reviewers, both FAIL: 3 findings on the screen half, 2 on the queue half. All are fixed, each with a regression test.

Screen:
1. A plan run one job per step was reported as merged with checks still open even when every step had passed, because a step never closes its plan. Only named checks count for a step now.
2. A queued job that no computer could take said only that it was in the queue. It gives the queue's own reason.
3. A repair Harness had paused with the runs that need it told James to resume the repair, which would be paused again. It names those runs.

Queue:
1. When James closed the session building a repair, or building what a repair needed, the job waiting for it promised the agent for good and nothing moved. It now says he stopped what it was waiting for, as it already did for a cancelled run.
2. A job the project agent parked at a worker's question was recorded as James's stop. It is set aside with that question instead.

Also changed from the reviewers' smaller notes: a Stop pressed while Harness is already interrupting the agent counts, a fresh run is checked against James's stops once more just before it starts, and a repair not yet allowed says so in plain words.

## Independent review, round 6

Two fresh reviewers, both FAIL: 2 findings on the screen half, 1 on the queue half. All are fixed, each with a regression test.

Screen:
1. A spare-time ticket approved again still asked for approval, although the newer attempt was under way or had merged. The page says which.
2. After James stopped the follow-up while the agent's turn was running, the page wasn't told when that turn ended. An ended request's owner is watched until its turn is over.

Queue:
1. When James skipped or discarded a repair, or what a repair needed, the agent had it built again. A skip, a discard and "leave this for now" by a person now count as his stop, like a cancelled run. The project agent's own skip or discard doesn't, because it discards a repair to have a fresh one built.

Also changed: a project whose agent has gone and where nothing needs one is no longer read again on every pass; "It came back to Set aside" shows only for a job that moved; the wording for a job held during "Check again"; and a test, through a real start, that a run is checked once more just before it is saved.

## Independent review, round 7

Two fresh reviewers, both FAIL: 3 findings on the screen half, 2 on the queue half. All are fixed, each with a regression test. The round 6 code had passed all seven project checks and the full suite (60,155 tests).

Screen:
1. A job sent to merge without its checks, sent back to be fixed, then reviewed and merged, still read "It was merged without the final checks". Only the last merge counts now.
2. A repair that was itself set aside gave "The repair is itself set aside" in its own row, and to the agent, instead of its own reason.
3. A followed ticket Linear kept from starting said only that it was in the queue. It gives Linear's reason, counts as needing James when only he can clear it, and the page hears when that changes.

Queue:
1. Clearing away the leftover job of a repair cancelled before the press counted as stopping the job that had waited for it. A stop counts only if the repair was still live then.
2. A job shared by two projects, which James stopped, stayed with the first project after he pressed the button for the other, so nobody acted on it. A project in which he stopped the job no longer leads on it.

## Independent review, round 8

Two fresh reviewers, both FAIL: 1 finding on the screen half, 2 on the queue half. All are fixed, each with a regression test.

Screen:
1. A followed ticket with an older "Waiting for..." note kept showing it when Linear then needed James to sign in. Linear's reason comes first now.

Queue:
1. James's answer "Stop work on this ticket" wasn't taken as his stop, so the project agent was sent the job and could resume it. It now counts, for a job under way and for one already set aside; the second makes no move, so his answer is recorded in the job's history.
2. The round 7 fix for clearing away an already cancelled repair missed one that had reported needing something else first, because the discard saved the repair again. That save no longer happens for a cancelled repair.

Also changed: a paused job says to resume its run, which is the button there is, and a repair that needs something else first says the project agent has that built.

## Independent review, round 9

Two fresh reviewers, both FAIL: 1 finding on the screen half; 3 on the queue half, one of them the same. All three are fixed, each with regression tests. The round 8 code had passed all seven project checks and the full suite (60,167 tests).

1. A job waiting for what its repair needs first said "waiting for a worker" while that was paused, had a question, was held or had uncommitted changes in its way. It says which.
2. James's answer "Stop work on this ticket" was read from the wording of the job's note, which gains extra text when its folder can't be cleared away. The stop now has its own line in the job's history.
3. When James cancelled a run and then resumed one of its jobs, the others stopped counting as stopped, because the run was open again. Cancelling a run now records his stop on each job that was already set aside.

## Independent review, round 10

The screen half returned PASS. The queue half returned FAIL with 1 finding, now fixed with regression tests. The round 9 code had passed all seven project checks and the full suite.

Queue:
1. A job building what a repair needs could report that it needed the control that repair builds, so each waited for the other and nobody was asked. The report is refused with the reason, for the repair the run was started for, one that shares the run, and one further up.

Also changed from the reviewers' smaller notes: a job that parks for another reason while James cancels its run still counts as stopped; part of what a repair needs being built is said before another part that waits; and the Sort out tooltip says what it does without referring to another button.

## Independent review, round 11

Two fresh reviewers, both PASS. The round 10 code had passed all seven project checks; its full suite was stopped part way, because two of the smaller notes were fixed:

1. With an agent whose send is settled only when its turn ends (Codex, and probably others, not Claude), a second press during a message Harness had sent waited for that whole turn. It now answers at once and allows repairs for the jobs just added. Regression test added.
2. A job skipped or discarded by a session showed that session's id in its reason. It says "another session" or "the Set aside agent". Regression test added.

## Final gate

- `npm run checks` passed all seven checks and `npm run test:quiet` passed in full on the final code, both after the round 11 fixes.
- Live check, fifth copy on the test Mac, final code, one made-up project: one press started one agent; a second press while it waited for permission answered at once and joined it; five permissions were given one at a time; its question about the price reached the page with a recommendation, what was tried and what it unlocks; Stop following kept the report. One agent was started throughout. The copy, its data and its project were removed.
- Independent review, round 12, one fresh reviewer on the final code: PASS, no actionable findings, 37 spec files and 987 tests run. Smaller points left: a press in the moment a session is being replaced can name the old session until the next pass; a cancelled run's text can still show a session id; "by session ..." in a skipped job's free text can be reworded.
