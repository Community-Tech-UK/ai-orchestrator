# Central email watching: evidence and decisions

Plan: [2026-12-29-central-mail-watching_plan_completed.md](2026-12-29-central-mail-watching_plan_completed.md)

## What was built, by plan step

| Step | Where | Main tests |
| --- | --- | --- |
| 1 Matches without dispatch | `mail-watch.schemas.ts`, `mail-matcher.ts`, `mail-watch-store.ts`, `mail-watch-vault.ts`, migration `092_mail_watch` | `mail-watch-store.spec.ts` |
| 2 Microsoft 365 | `graph-mail-source.ts`, folder reads in `graph-client.ts`, `mail-watch-runtime.ts`, `mail-watch-step.ts` | `graph-mail-source.spec.ts`, `graph-client.spec.ts` |
| 3 Waking one session | `mail-delivery-store.ts`, `instance-mail-wait.ts`, `orchestrator-mail-tools.ts`, `mail-watch-callers.ts` | `mail-wait.integration.spec.ts`, `instance-waiting-check-in.spec.ts` |
| 4 Two computers | `mail-watch-link.ts`, `mail-device-access.ts`, `mail-remote-store.ts`, gateway handlers | `mail-watch-link.integration.spec.ts` |
| 5 Jobs and reviews | `mail-job-store.ts`, `mail-job-delivery.ts`, `automation-mail-*.ts`, `mail-triage-tools.ts` | `mail-automation.integration.spec.ts` |
| 6 Other mailboxes | `imap-mail-source.ts`; `read_mailbox_page` in the separate mail server | `imap-mail-source.spec.ts`; the server's own suite |
| 7 Sign-in codes | `browser-email-wait.ts` and the existing code reader | `browser-email-wait.spec.ts` |
| 8 Controls and monitoring | `mail-watch-control.ts`, `mail-watch-views.ts`, IPC, Automations page, "Needs you", `/api/mail-watch-health`, `scripts/home-base/monitor-core.js` | `mail-watch-control.spec.ts`, `mail-watch-controls.spec.ts`, `monitor.spec.ts` |

## Decisions made while building

- A session started by an email learns the kind, time, case and reference only, and stays read-only if James continues it,
  including when it is reopened from History, copied, or recovered after a crash.
- Turning a folder off refuses every answer still on its way, so that is how a folder moves to another computer. The plan's separate
  owner number did the same job twice and was removed.
- A session with collected emails always runs on the computer that holds them, whatever the setting for using other computers says.
- When a provider can't say what arrived in between (over 30 days, or too many to list), the waits on that folder end as "not known"
  and the Automations page asks James to look through the folder until he says he has.
- A failed run puts its emails back for the next review. Nothing is marked handled by a run that did not finish.
- A wait made on a laptop looks back at most 24 hours if its request reached the home base late. An unanswered one ends as "not
  known", never as "nothing came", 5 minutes after its deadline.
- During an approved sign-in, and for 10 minutes after, mail from that site stays out of every other route.
- Reading sign-in codes on a home base for a laptop was not built: the gateway that fills the code reads it itself, as section 6D asks.
  Telling the home base about a laptop's sign-in was not built either. So when the home base reads the mailbox a laptop is signing in
  with, only its check of the subject keeps the code email from ordinary rules. One with an unrecognised subject could wake a session or
  start a read-only job there. Neither is shown its subject, text or code, but one that already has that mailbox could open it.
- An agent's wait is validated by the same rules as James's own. Before that check, one with no filter would have woken on any email.
- A quiet day (skipped because nothing arrived) is no longer a problem for the Windows checker, for email jobs or existing pre-checks.
- The phone shows "Starts when a matching email arrives" and offers no Run button for such a job.

## Problems already there before this work

- 15 failing tests on this Mac only (they pass on the Windows PC) in `automation-retry-integration.spec.ts`, `automation-runner.spec.ts` and
  `automation-scheduler-restart-retry.spec.ts`. The same 15 fail in a clean copy of the starting commit.
- `src/main/cli/cli-update-service.ts` is over the file size limit (711 lines).

## Review round 1 (30 December 2026): two independent reviewers, both FAIL

One read the storage, reading and delivery code; the other the jobs and screens. Twenty findings, all accepted and fixed with tests:

- **Could freeze or spin Harness:** sending to a slow session held up every other hand-over; a full disk or unreadable database made the
  reader run without a pause; a deleted job's reserved email was asked for again for ever.
- **Could lose or misplace an email:** emails left in ended rules or closed sessions; a customer's case tied to a cancelled rule; emails
  an ordinary scheduled run could never collect; a gap the provider couldn't fill.
- **Could act when it shouldn't:** hours, a paused folder and a switched-off job were not checked again when a queued run began;
  a trial folder altered a scheduled job; a missed schedule could start an email job; turning a folder on could reach back before it.
- **Could widen permission:** a reopened, copied or recovered email session lost its read-only mark.

Found while fixing: a session with collected emails could be sent to a computer that can't read them.
The first full suite (Windows PC, code before these fixes) had 9 failures out of 62,692, all from this work and all fixed.

## Test copy with invented messages

On a Windows copy, before the round 1 fixes: a trial counted matches and started nothing; previews were right; going live handed the
job to email; one email started one read-only session, which reported back; one mailbox's refused sign-in left the other working and
cleared after 77 seconds; no invented address or subject reached a log.

**Slip.** That one short session ran on the ShutUpAndShave Claude account, which test copies must not use. It read invented mail only.
The copy was stopped as soon as this was noticed, and later copies check the account first.

## Independent review, round 2 (30 December 2026): two reviewers, both FAIL, ten findings, all accepted

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| C1 High | A rule's last day dropped email that had arrived before it but had not been read (home base off, folder paused) | `expireDue` ends a rule only when `covered_through` has passed its end, or the folder is off. The matcher already ignores later email. Store spec "keeps a rule past its last day…", integration "still deals with an email that came before its last day when Harness was off…" |
| C2 High | A match only counted in a trial made the live copy look already handled | `earlierCopy` skips `observed` outside a trial |
| C3 High | A copy taken from another folder could suppress a session's wait, which was then told nothing came | For a wait, only that session's own earlier copy counts |
| C4 Medium | A wait on a paused folder, or under "Pause everything", was reported as `watching` | `register` gives `pending`; tools report `paused` with the reason and `working: false`; the home base tells paired computers too |
| J1 High | `/goal`, loops and campaigns ran with auto-approve from an email session | One start guard on the loop coordinator, which every route passes through |
| J2 High | A sidechat of an email session was not read-only | Refused in the authority resolver. No policy is saved, so it stays refused after the session closes |
| J3 High | A slash command run as a subtask started an unmarked session | `inheritParentMarks` in the create builder, at any depth |
| J4 Medium | Changing provider stopped the session and then failed | Refused by `assertSessionKeepsProvider` before anything stops |
| J5 Medium | Ending a rule did not put back a one-time, end-dated or concurrency setting | `mail_started_jobs`, written on start, restored and deleted on stop |
| J6 Low | An older Harness could run an email job at startup catch-up | Missed-run policy is `skip` while an email starts the job; going back is described in the live-test file |

Also: changing a rule's hours now looks again at email held under the old hours. Not changed: a wait asked for more than 24 hours before the
home base can be reached stays pending and is reported as an incomplete check at its end, which is truthful.

`automations-startup-catch-up.spec.ts` failed because its invented jobs had no `trigger`, a required field that catch-up now reads. The fixture was corrected.

## Independent review, round 3 (30 December 2026): two reviewers, both FAIL, nine findings, all accepted

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| C1 High | A laptop session could never wait on a Microsoft 365 folder the home base reads: its own connectors were checked | `createMailboxPermission` lets a mirrored folder through, and the home base decides. The test harness now uses the real function; link spec "offers a session the home base's Microsoft 365 folder…" |
| C2 Medium | One email could go to a session's look-back and start a job too | `routeOne` drops project rules once a wait has taken the message; store spec "gives an email that a session looked back for…" |
| C3 Medium | `mail_wait_status` said `watching` while the folder was failing | It says `pending` and why; wait spec |
| C4 Medium | A session was told nothing arrived when its email was withheld as possible sign-in mail | `mail_watches.withheld`; the wait ends as `incomplete-check`, on a page or a look-back |
| J1 High | Emails of an ended review rule could be stranded silently: rule paused, job off, or job no longer able to collect | `MailJobDelivery.deliver` checks on each pass and puts them to James; four integration tests |
| J2 High | "Build in a new session" gave an email session's plan to an unrestricted session | Refused in preview and start; hand-off spec |
| J3 Medium | No screen said that such a job can only read, and two lines said it would ask | Rule form, turn-on question, job notice, help and the authority panel |
| J4 Low | The repeated-failure notice spoke of a schedule | Its own words for jobs without one |
| J5 Low | Auto-approve could be shown as on | Refused by `assertSessionMayAutoApprove`; the switch says why |

The reviewers' optional points were done too: errors that aren't refusals are no longer sent to a paired computer; dismissing a match ends
its wait; email sessions get no fallback providers; the mode message no longer says edits are allowed; exported and shared copies stay
read-only when imported; the "can't review" problem keeps one start time.

## Independent review, round 4 (30 December 2026)

Core half: FAIL, three findings, all accepted.

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| R1 Medium | After Harness itself interrupted a turn (pause, usage limit), the wait stayed but its email was never delivered: the dispatcher held every later automatic prompt | `CONTINUATIONS_KEPT_AFTER_INTERRUPT` lets `mail-match` through; a person's Stop, now including stopping a loop, ends the waits themselves. Wait spec for `pause` and `usage-overage`; dispatch spec shows the other kinds stay held |
| R2 Low | A wait that had ended while the session was busy still started a turn after the person had written | `setMovedOn` covers ended waits not yet delivered, so it is shown as a notice; wait spec |
| R3 Low | A laptop wait too old for the home base was offered every 15 seconds for up to 30 days | It answers 410 and the wait ends as `incomplete-check` at once. A full home base or a missing folder is asked again every few minutes and doesn't hold up other waits; link spec |

This replaces the round 2 note that such a wait stays pending until its end.

Left as it is: after the tool-loop guard ends a turn, an email is held until a person writes, then shown as a notice.

Jobs and screens half: FAIL, three findings, all accepted, plus three optional points done.

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| S1 Medium | Ten quiet email runs moved a job to a cheaper model for good, since only scheduled runs move it back | `recordMonitorOutcome` ignores email runs and jobs an email starts; a job moved earlier gets its own model back when an email rule takes over (`endMonitoring`); integration tests |
| S2 Low | "Check less often" gave an email job a next run time | Same guard; same test checks `nextFireAt` stays null |
| S3 Low | Session options said such a session could edit files and use the web, and could show Auto-approve as on after a restore | `postureFromInstance` reads the mark; the create builder never sets Auto-approve for it; posture, menu and builder specs |

Optional points done: a failure while checking the email ends the run at once instead of holding the job for 90 minutes; a warm Claude
process is refused by the session's mark; a scheduled review no longer waits 45 seconds for a paused folder.

Full suite on the round 3 code: 4,464 files, 62,755 tests passed on the Windows PC. It is run again on the round 4 code.

## Independent review, round 5 (30 December 2026): two reviewers, both FAIL, four findings, all accepted

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| R1 High | Editing and resending a message leaves the replaced copy in memory under the same lasting id, and email went to that hidden copy | `findOpenConversation` (`instance-mail-wait.ts`) skips replaced and closed copies and takes the newest; the host and the tests now share it; wait spec "after a message was edited and resent" |
| R2 Medium | After a temporary provider error the email was held, silently, until a person typed | Only `quota`, `auth`, `billing`, `context_overflow` and `doom_loop` hold it (`ENDINGS_THAT_HOLD_EMAIL`). Those show a "Needs you" item after 15 minutes (`session-stuck`). Wait and control specs cover both groups. This replaces the round 4 decision about the tool-loop guard |
| S1 Medium | Removing a folder while its expired rule still had a run left the job set to a deleted rule, with its schedule never restored | `removeFolder` asks which jobs start from any rule of the folder. An expired rule is kept, and handed back however late, while its job is still in `mail_started_jobs`; two integration tests |
| S2 Low | The form, the turn-on question and the preview said a switched-off job would start | Each says it is switched off; the rule-ended message says to switch the job on after adding a rule |

Optional points done: a laptop tells the home base when a wait ended unchecked, so no match stays on its way there; a health report never
exceeds what the Windows checker accepts. Not done: spotting copies of an email across folders for a paired computer's waits. The home base
can't tell its sessions apart, so treating one as a copy could lose an email that another session needs; a second notice is harmless.

## Independent review, round 6 (30 December 2026)

Jobs and screens half: FAIL, one finding, accepted.

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| S1 Medium | After a restart, a copy of an email-started session that had not reached History was filed without its mark, so it reopened without the reading limit | The startup step leaves marked sessions to the autosave archive, which keeps the mark; `session-recovery-initialization.spec.ts` |

Optional point done: emails waiting for a one-time job that has no run to come now show under "Needs you", and go to James once the rule ends
(`hasRunToCome`). Known and unchanged: a session whose saved state can't be read at startup is filed without any mark, for every kind of
session. The same startup step also ignores the older `linearRunSession` mark, which is outside this work.

Core half: FAIL, three findings, all accepted.

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| R1 Medium | After the person wrote, a session that listed its waits or repeated its request was told it could finish its turn, but a match then only showed as a notice. Only asking with the wait's ID re-armed it | `reliedOnAgain` in the service covers all three; `mail-wait.integration.spec.ts` tests each, and that a different new wait does not count |
| R2 Medium | After James dismissed a possible sign-in email, the session was told that nothing arrived | Dismissing any review marks the live waits it fitted as withheld, so they end as "couldn't be fully checked" |
| R3 Low to medium | A handled email moved back into the folder after its records were deleted started its job again | Mail received more than 30 days ago, and before the last complete check, goes to James (`arrived-long-ago`). Mail that came during a long outage still starts its job |

Optional points done: tests for the seen-identity check, the sign-in refusal when a match is read, and a message with no received date
(each fails when its guard is removed). If email watching fails to start, `/api/mail-watch-health` now says so, so the Windows checker
warns once instead of ignoring the missing answer.

## Independent review, round 7 (30 December 2026)

Both halves: FAIL, four findings between them, all accepted.

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| T1 Medium | A wait was told nothing arrived when an email that fitted it had gone to a narrower wait, to another wait of the same session, or to the one James chose | Matching returns every wait an email may have been for. Those not given it are marked `withheld` when the email is routed, which replaces the dismissal fix from round 6. The wording now says it may have been held back or gone to something else |
| T2 Medium | Mail that only looked like a sign-in message, or came from a site being signed in to, vanished from project rules and daily reviews | A daily review gets an entry with the time and mailbox only, which can't be opened, so the day isn't skipped as empty (`keptBack`). A project's email goes to James. The code itself, from the site being signed in to and with a recognisable subject, still leaves nothing. An email whose sender a review's rule can't check gets the same entry |
| T3 Low | Giving James's undecided email to another wait left the old wait "matched" for ever | The old wait is ended |
| U1 Medium | Emails held by a scheduled review stayed hidden when that run failed for good, until something else woke the hand-over | `beginReview` wakes it, so it looks again each minute until the run ends. The new test does not wake it by hand and fails without the fix |

Optional point done: removing a folder now says how many emails waiting to be handed over will be dropped. Known and unchanged: a review takes
at most 200 emails a run and the rest join the next one.

## Independent review, round 8 (30 December 2026)

Core half: FAIL, three findings, all accepted.

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| V1 Medium | A build that partly succeeded, or completed with errors, was reported to the session as succeeded | Any qualified or mixed wording is "unknown", which tells the session to check the build service; seven subjects added to `mail-matcher.spec.ts` |
| V2 Low | A live check expected a recovery email that is never sent | The live check now says so |
| V3 Low | A gap in section 6D for two computers was not recorded | Recorded above and in the plan's step 7 |

Jobs and screens half: FAIL, two findings, both accepted.

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| W1 High | An email moved out of its folder before a scheduled review came back in every later one, because the review was told to defer it. The oldest 200 are taken first, so enough of them would have kept new email out for good | A review is told to report such an email as handled. Whatever three finished reviews leave undone goes to James; a failed run does not count |
| W2 Low | "A job was given it several times and didn't finish" was untrue after one deferral or a cancelled run | It now says that the job it was for didn't deal with it |

Optional point done: `mail_matches` says how many emails did not fit in a review and join the next one. Known and unchanged: while Claude is
excluded from automations, a waiting case records a skipped run every 15 minutes.

## Independent review, round 9 (30 December 2026)

Both halves: FAIL, three findings between them, all accepted.

| Finding | What was wrong | Fix and test |
| --- | --- | --- |
| X1 Medium | A session that asked while still working was told to call `mail_matches`, which was empty until its turn ended | Both answers now say that the match comes once the turn has finished |
| X2 Medium-low | A found email stayed hidden, and check-ins stayed off, when its connection was removed before the session was free | The wait ends as "stopped" and the session is told (`endLostMatches`) |
| X3 Medium | A rule could not be saved or moved while its folder was off, although every new folder starts off and the screen offers it | The operator may add rules to an off folder; sessions still may not wait on one |

Optional point done: the job form no longer says that reading is limited to the project's files. Also done: an
ordinary email from a site being signed in to, held back from a session's own wait, now goes to James like one held back from a job.

## Independent review, round 10 (30 December 2026): two reviewers, both FAIL, four findings, all accepted

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Y1 High | A session at 90% or more of its context never got its email: the runaway-loop gate in `instance-communication.ts` refused it silently, and the update that gate sends made Harness try again many times a second | An arrived email passes that gate like typed input. A refused hand-over is tried again after a minute, or at once when the session's status, turn or agent process has changed (`refused` in `instance-mail-wait.ts`) |
| Y2 Medium | When another session had used up the shared account, the limit handler kept the email's prompt and sent it later with a batch that no longer existed, then email watching sent a second one | `holdAutomatedTurn(id, 'look')` holds the email without parking the session or waking it. `'send'` moves the session to another account when the pool allows it. The limit handler never keeps the prompt. After 15 minutes "Needs you" says that the account has reached its limit (`session-limited`, not sent to the Windows checker) |
| Medium | The lost sign-in warning told James to turn the folder on again, which skips what arrived meanwhile | It says to put the connection right and leave the folder alone. Turning a folder with rules off, or back to Trial, now says that emails are skipped and that pausing keeps them |
| Low | Live check 5 asked for a job that starts from an email, which no step makes | The step makes one, and removes it afterwards |

Also taken from the optional points: a failed start now shows on the Email page and in "Needs you"; messages say "delete" a rule, as the button does; one failed
listing by the local mail server is no longer remembered; `1.2.3` isn't found in `3.1.2.3`. Left: if the automations service itself fails to start, no email is
handed over until the next start. No job runs in that state either.

Limit: if a move to another account fails, the existing fallback parks the session, so it gets one "continue" message when the limit lifts, before its email.

## Independent review, round 11 (30 December 2026)

Jobs and screens: FAIL, one finding. The form offered hours for a rule that collects emails for a review, and nothing used them. A review hands over when its own
job runs, so the choice is now shown, sent and accepted only for a rule that starts a job. Live check 4 also says to use a quiet folder that isn't a trial Inbox.

Storage, reading and waiting sessions: FAIL, two findings, both accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| High | Compacting by restarting gives a chat a new lasting id, and its waits stayed with the old one. The email never reached it, and "nothing came" was never said | `restartCompact` moves the waits to the new id before it sends the summary, also when the restart fails after the change (`conversationMoved`). A fresh start chosen by a person ends the waits instead, so an email already found goes to James at once (`conversationEnded`) |
| Medium | A session in `error`, `failed` or `cancelled` kept its email for ever and "Needs you" said nothing | `needsPerson` covers those states, so the item shows after 15 minutes. The email is handed over once the session runs again |

Also taken from the optional points: a hand-over on a laptop that may not have arrived can be repeated, because the home base keeps the email; updates from a
busy session no longer cause a look each; folder labels have one length limit everywhere. While fixing these: a turn that compaction or a repair repeats is still
kept by the limit handler, because only email watching's own send is offered again.

Limit: a folder already watched on the laptop before it was paired keeps being read there as well as on the home base, until it is turned off on one of them.

## Independent review, round 12 (30 December 2026)

Checks before this round's fixes: full suite on the round 10 code, 4,465 files and 62,828 tests passed on the Windows PC. `npm run checks` on the round 11 code: all pass
except the size check, for another session's `cli-update-service.ts`.

Storage, reading and waiting sessions: FAIL, three findings, all accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| High | If anything woke the hand-over while a send was under way and that send was then refused, the email went back to pending with nothing set to try again | `deliver` looks again after a minute while any send is under way |
| Low to medium | The notice for a person who has written since said "ended without one" even when the mailbox couldn't be read, and left out waits that ended alongside a match | It uses the same groups as the agent's message (`sorted` in `mail-wait-prompts.ts`) |
| Low | A fresh start that failed after the new lasting id was set left the old waits for a day | The waits end whenever the id has changed |

Also taken: while a paused folder holds an email back, the session's ordinary check-ins carry on.

Jobs and screens: FAIL, two findings, both accepted. No route was found from a session an email started to anything but reading.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium | "Waiting for over two hours" was raised, also to the Windows checker, for emails held by the rule's own hours or by a paused folder | A paused folder raises no such item for its rules, and hours are allowed for: the rule must be open now and two hours ago, or the email must have been able to start for a day (`heldUp`) |
| Low | The check of an invented email said "It would start" for a paused rule or folder, and a paused rule in a folder that is off said its emails are kept | The first says what has to be resumed; the second says only "Paused." |

Also taken: turning a folder off counts waits and not sessions, because one session can have two.

## Independent review, round 13 (30 December 2026)

Storage, reading and waiting sessions: FAIL, one finding, accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium to high | A session stays `idle` while the summary for a restart is written. An email, or the news that none came, handed over in that time went to a process about to be stopped, was recorded as received and was not in the summary | Nothing is handed over while `CompactionCoordinator.isCompacting` says so, checked again just before the send. It follows within a minute of the end (`isCompacting` on the port) |

Jobs and screens: FAIL, two findings, both accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium | Changing a paused rule's job, folder or kind made a new rule that wasn't paused, so the next email started the job | The new rule is paused too, and the form says that it stays paused |
| Low | Changing the hours of a paused rule left the emails it held on the old hours | `updateRule` also brings held emails forward; the hand-over checks the new hours |

Also taken: the check of an invented email says when a rule has to wait for its hours. Not taken: an edit to a job made within milliseconds of saving its email rule
could write the older schedule back. That is how every job edit already works, and it was not reproduced.

## Independent review, round 14 (30 December 2026)

Storage, reading and waiting sessions: FAIL, one finding, accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium | "Send now" on a queued message reached the main process as the same interrupt as Stop, so it ended every email wait of that conversation, and an email already found for it was dropped without a word | The window says when it only makes way for a queued message, and that has its own origin, `queued-send`. Everything else that counted it as a person's action still does; email waits don't end for it |

Jobs and screens: FAIL, three findings, all accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium | Two sessions that tied for an email were both offered as "a waiting session" | Each button names the session or the paired computer, what it waits for and until when |
| Low to medium | A rule or wait that had ended was still offered, always refused, and the rule set up in its place never appeared | `reviewChoices` is the one list, used by the page and by the decision: what still stands, and any other rule on the folder once one of the originals has gone |
| Low | "Passed its last day" was worked out from the job being off, so it came back when James switched the job off himself, and he couldn't dismiss it | It is one note on the job, with "Got it". Switching the job on, or giving it another rule, answers it |

Also taken: "Cancel wait" buttons are named with the words they show.

## Independent review, round 15 (30 December 2026)

`npm run checks` on the round 14 fixes: all pass except the size check, for another session's `cli-update-service.ts`.

Storage, reading and waiting sessions: FAIL, two findings, both accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium | A hand-over that failed after it was committed is put to James. Any later answer in that conversation, to a different message, was taken as proof that it had arrived, so his item vanished and the session never knew | Only an answer that comes before the next message counts |
| Low to medium | A session on the laptop closed after the home base had found its email and before the laptop had collected it. The home base was told only "cancel", and dropped the email | The ending says whether the session closed. If it did, the home base puts the email to James, as it does for its own sessions |

Jobs and screens: FAIL, two findings, both low and both accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Low | An email James dismissed was shown as "dealt with by" the job it had matched | The folder says "dismissed by you" |
| Low | Turning a folder on, or adding a rule, promised that the job would start although the rule or folder was paused | Both say what has to be resumed. Turning a folder off now ends its pause, because nothing showed it while the folder was off |

Live check 1 now says which kind of rule to add when an existing job can't be started by an email.

## Independent review, round 16 (30 December 2026)

Full suite on the round 14 fixes: 4,465 files and 62,858 tests passed on the Windows PC.

Jobs and screens: **PASS**, no findings. One optional point taken: live check 1 says what to do when a job is refused both kinds of rule. Left as they are: the rule's own
row doesn't repeat that its folder is paused; an end date is shown in the computer's time zone; "Send to" doesn't say that a rule is paused (the email is kept).

Storage, reading and waiting sessions: FAIL, one low finding, accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Low, rare | Two waits tied for an email in a page that was already being read when the second of them asked to look back. The look back then gave that wait the same email, which could not be saved twice, so it counted as matched with nothing to hand over and its session was never told | A look back leaves alone an email that has already been put to a person for that wait. The session is told at its end time that the check wasn't complete |

## Independent review, round 17 (30 December 2026)

Storage, reading and waiting sessions only (jobs and screens passed round 16): FAIL, one finding, accepted.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium, unlikely | A folder kept the connection name it was added under. After one Microsoft 365 connection was renamed and another account took the old name, a session asking for that name waited on the wrong account and was told that nothing came. The Email page showed the old names too | A folder's name is made from its connection's name today, wherever it is shown or asked for. The saved name is used only once the connection has gone. If two folders still share a name, a session's request is refused with the reason |

Left as they are: a mailbox on the local mail server is known by its id there, so giving that id to another address in the server's own settings carries the folder over;
an email whose last check fails after it was marked as sent is put to James, although it was not sent.

After these fixes, on the same code: the full suite passed on the Windows PC (4,465 files, 62,873 tests). `npm run checks` passed except the size check, which
fails on `src/main/cli/cli-update-service.ts`, another session's uncommitted change.

## Independent review, round 18 (30 December 2026)

Storage, reading, waiting sessions, sign-in codes, two computers, and how folders are named on the Email page: **PASS**, no findings. The reviewer also ran
770 randomised cases against the real code with invented mail: no wait was left silent, delivered twice or sent to the wrong session. With round 16 on jobs and screens, both halves have passed.

Optional points, left as they are: a session closed twice within a minute may have its wait ended slightly early; an oddly spaced subject can match and then have its
build result reported as unknown; a sign-in asks for a second try when the site's "new sign-in" notice arrives before its code.

## Test copy on the reviewed code (30 December 2026)

A Windows copy with two invented mailboxes, both folders on trial and both jobs switched off, so nothing could start a session on that computer's account.

- Each mailbox counted its own matching email and ignored a stranger's. No session started.
- A refused sign-in on one mailbox was named on the page and left the other working. After it was put right, the email that had come meanwhile was counted.
- A paused folder counted nothing. After a restart it was still paused, with its rules and counts kept. Resuming it counted the email that had come during the pause, once.
- Six log files were searched for the invented addresses and subjects: none found. The databases still need this search on the next copy:
  the search here left out files ending `.sqlite`, and the copy had been removed before that was noticed.
- The Email section was looked at in dark and light, at 1,402 and 760 pixels wide, with nothing cut off. By keyboard alone: every control was reached with a visible focus ring,
  "Turn on" said what would change, and Escape returned to the button it came from.

Restarting from inside a Windows copy (`desktopRelaunchApplication`) detaches it from `dev-app.js`, so it was closed by its own process number and started again with the same data.

## Whole sessions in a test copy on the test Mac (30 December 2026)

The test Mac's copy defaults to the ShutUpAndShave Claude account, which test copies must not use. So every session ran on a scripted stand-in for the Claude program,
through the runbook's `live-test-overrides` route. It holds no account and contacts nobody, but Harness started real sessions, and the stand-in called the real mail
tools through each session's own connection. **This proves what Harness does. It does not show how a real Claude model reads the messages.**

| Check | What happened |
| --- | --- |
| Two sessions, each waiting for its own build | Another build's email woke neither. The failed build woke only the session waiting for it, once, and was read as `failed`. |
| An email while Harness was closed | It came 2.8 seconds before Harness started watching again. The conversation is not reopened by itself after a restart; once it was restored from history it got the email, once. |
| Pause everything | Mailbox reads stayed at 16 for 75 seconds although an email had come. After resuming, the session got it once. |
| No wait, no reading | The second mailbox was on but nobody needed it: 0 reads. |
| A rule added while its folder was off | The job kept its schedule. Turning the folder on changed it to start from email. |
| Follow-ups | A reply that came during a run waited for that run to end, then had its own run with the same case. Another customer's email had its own case. Never two runs at once. |
| Read-only session | Started with read, search and tool-search tools only. Harness refused each of four other Harness tools it tried. |
| Deleting the rule | The job's 03:00 London schedule came back, switched off. |
| Saved data | 217 files including the databases were searched for the invented support addresses and subjects. Only the invented mail server's own file has them. |

### Two copies linked as a laptop and a home base

Both on the test Mac, paired over its Tailscale address, with the same stand-in.

- Before anything was allowed, the laptop saw no mailbox. Allowed the first, it saw only that one.
- Two laptop sessions waited. The matching email woke only its own session, once.
- With the home base out of reach for a minute, the folder showed as retrying. The email that came meanwhile reached the right session once, after it was back.
- Permission withdrawn: both waiting sessions were told that their waits had stopped.

**Two faults found, both fixed.**

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium | A laptop with no home base when Harness started never looked again, so one paired later was not used for email until a restart or a sleep. The tests always paired first and started second | The loop now looks at least once a minute. Test "starts using a home base paired while Harness is running, without a restart", which fails without the change |
| Low | After a mailbox was allowed on the home base, a laptop session asking for it could be told for up to five minutes that there was none | Asking makes the laptop ask the home base again at once, and the answer says to try once more in a minute. Test "asks the home base again when a session wants a mailbox it has only just been allowed to use" |

The checks above were made by restarting the laptop copy to get past the first fault, on the code before these two fixes.

## Independent review, round 19 (30 December 2026)

Storage, reading, waiting sessions, sign-in codes and two computers, after the two fixes above: **FAIL**, three findings, all accepted and fixed.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| High | If the saved link to a home base couldn't be read, email watching stopped part-way through starting. No email was handed over, and the health report said all was well | Asking which home bases are linked never fails now: it returns the names, a fault or a note. Waits are kept meanwhile, deadlines still pass, and the fault shows on the Email page, in "Needs you" and to the Windows checker. If a later part of starting fails, what had started is stopped and "could not start" is reported. One unreadable sign-in no longer blocks the other links, or removing and pairing again, and the saved list is replaced in one step |
| Medium | A password corrected for a mailbox on the local mail server was not used until Harness restarted, and an added mailbox was not listed | After any failed read, the next one uses a new server, once reads of other mailboxes have finished. Listing mailboxes uses its own short-lived server. The sign-in code reader had the same fault and has the same fix |
| Low to medium | A home base paired over an unprotected address was said to read email for this computer, which it never could | The Email page and the session tool say why, and what to do. Folders can still be added on this computer |

The tests for the start-up, unreadable-list and password fixes were checked by removing the fix. Two lines whose removal changed nothing were deleted.

## Independent review, round 20 (30 December 2026)

Same half: **FAIL**, three findings, all accepted and fixed. Each has a test that fails without its fix.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium | If the saved list of home bases became unreadable while Harness was running, the link looked at it about 100 times a second | It looks about once a minute, and carries on within a minute once the list can be read |
| Low to medium | The sign-in code reader never noticed a mailbox added to the local mail server | An unknown mailbox makes the next try start a new server |
| Low | With secure storage locked, a code fill that should have said "no code yet" gave a vague error | A fill no longer depends on email watching being able to answer |

Two of the optional points were taken too. When the key to the saved email data is lost, Harness says what to do, and makes a new key once every folder has been removed.
A folder that a home base no longer lets this computer use is no longer listed on the Email page, where nothing could be done with it.

Left as they are: a local mail server that hangs can hold up the Email page for up to 40 seconds; after a laptop unpairs, the home base shows its wait until it expires.

## Independent review, round 21 (30 December 2026)

Same half: **FAIL**, three findings, all accepted and fixed. Each has a test that fails without its fix.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium | A laptop that lost its key could never wait for email again. The copies of the home base's folders, which nobody can remove, stopped a new key from being made | Only folders read on this computer count. A wait saved with the lost key no longer holds up the others; its session is told when its time runs out |
| Medium | With saved email data unreadable and an email waiting for over two hours, the Email page, "Needs you" and the Windows checker's answer all failed. Before that, the message didn't say what to do | One fault says what is wrong and what to do, and the page keeps working, so the folders can be removed |
| Low | Faults on folders that a home base reads told James to check this computer | They name the home base, and say where to put it right |

## Linking confirmed in the real app (30 December 2026)

Two fresh copies on the test Mac with the scripted stand-in and invented mail, on the code as it was between rounds 20 and 21. The laptop copy had no home base when it started.

- Paired while both were running. No restart afterwards.
- A session asking for a mailbox before it was allowed was told that there was none and to try once more in a minute. After it was allowed, asking again showed the folder half a second later, and the next try was accepted.
- The matching email woke that session once. An email whose subject held the reference only inside a longer word (`Build_LINK-1_failed`) woke nobody.
- An older pairing on the same home base saw nothing change for the new one, and allowing the older one gave the new one nothing.

Found and fixed: the laptop showed the home base's name in lower case.

Both copies were stopped afterwards.

## Independent review, round 22 (30 December 2026)

Same half, plus what people are told when something is wrong: **FAIL**, four findings, all accepted and fixed. No email was lost, duplicated, misdirected or leaked in any probe. Each fix has a test that fails without it.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Medium | A folder nobody needed goes unchecked on purpose. When a session began to wait on it, "not fully checked for over ten minutes" showed until the first read ended. The same could happen after a pause, sleep or restart | Only time when the folder was needed, and could be read, counts as late |
| Medium | After a mail connection was deleted, the advice was to leave the folder alone and sign in again. A new connection never matches the old folder | It says to remove the folder and add it again. The old advice stays for a connection that still exists |
| Low to medium | The laptop said it couldn't reach a home base that was on and had answered | A refusal or an answer not understood has its own message. With an unusable link, only the link is reported |
| Low | With saved data unreadable, handing over was tried every 5 seconds for ever | It backs off like reading does |

Also taken: a report to the Windows checker cuts any message at the 500 characters it accepts, since it refuses the whole report otherwise.

## Independent review, round 23 (30 December 2026)

Same scope: **FAIL**, one finding, accepted and fixed. No email was lost, duplicated, misdirected or leaked.

| Finding | What was wrong | What changed |
| --- | --- | --- |
| Low to medium | When a mailbox on the local mail server refused its saved password, James was sent to Settings, which has nothing for that mailbox | It says that the saved password was refused and that a session on this computer can correct it. When the server can't read the mailbox, it also says to remove the folder if the mailbox has been taken off the server |

Also taken: a new wait is tried at once after a long outage. Before, a five-minute wait could end before the next try, up to 15 minutes later. A pause that the provider asked for still stands.

Left as they are: waits of a few minutes one after another on an unreachable folder raise no alarm for James, though each session is told that its check was incomplete; "can't reach" can show for a few seconds after a pause that began during an outage; the Email page asks a failing local mail server again on each refresh; setting up the local mail server for the first time needs a Harness restart.

## Independent review, round 24 (30 December 2026)

Same scope, on the final code: **PASS**, no actionable findings. The reviewer undid each of the round 23 fixes in memory and saw its test fail.

Left as they are:

- On a laptop whose home base was away for a long time, a new short wait can still end before the next try. The session is told that its check was incomplete.
- "Saved password" is not quite right for a mailbox on the local mail server that signs in with a certificate. The advice still works.
- A read already under way when a wait is made can record the old, longer delay. After a restart, a new wait can make one request during a pause the provider asked for.
- With two home bases, an unreadable pairing for one hides "can't reach" for the other.

## Final verification (30 December 2026)

On the code that round 24 passed: full suite, 4,465 files and 62,914 tests, all passed on the test Mac. Project checks: all passed except the file-size check, for `src/main/cli/cli-update-service.ts` (711 lines, another session's uncommitted change). No test copy or background program of this work is left running.
